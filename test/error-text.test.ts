import { describe, expect, it } from "vitest";
import { conflictNotice, errorMessage } from "../public/js/error-text.js";
import { nounSlots } from "../public/js/fields.js";
import { messagesFor } from "../src/i18n";
import type { AdminSnapshot } from "../src/room/snapshot";
import { call, command, json, setUpCup, signInAs } from "./helpers/api";

/**
 * A volunteer reads every refused request through `errorMessage`, the function the pages use.
 * It must say in German what happened, and show no internal id, no command name and no English
 * developer text from the server.
 */
const de = messagesFor("de").ui;
const en = messagesFor("en").ui;

/** Command names and words of the server's developer messages. */
const ENGLISH = [
  "startMatch",
  "finishMatch",
  "goal",
  "setScore",
  "setTeams",
  "renameTeam",
  "revokeHelperLink",
  "unknown",
  "match",
  "group",
  "stage",
  "invalid",
  "expected",
  "the",
];

function expectPlainGerman(text: string, ids: readonly string[]): void {
  expect(text.length).toBeGreaterThan(0);
  for (const word of ENGLISH) expect(text).not.toMatch(new RegExp(`\\b${word}\\b`, "i"));
  for (const id of ids) expect(text).not.toMatch(new RegExp(`\\b${id}\\b`));
}

describe("refused requests in plain German", () => {
  it("a rejected command renders no internal id and no English command word", async () => {
    const slug = "error-text";
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, slug);
    const snap = await json<AdminSnapshot>(
      await call(`/api/v1/admin/tournaments/${slug}/state`, { cookie }),
    );
    const ids = [
      ...snap.state.teams.map((t) => t.id),
      ...snap.state.groups.map((g) => g.id),
      ...snap.state.matches.map((m) => m.id),
      ...snap.state.stages.map((s) => s.id),
    ];
    const scheduled = snap.state.matches[0] as { id: string };

    const refused = [
      // The organiser drops a team that has matches (the old rename path).
      await command(cookie, slug, {
        type: "setTeams",
        expectedVersion: snap.version,
        teams: snap.state.teams.slice(1),
      }),
      // A helper ends a match that never started.
      await call(`/api/v1/helper/${token}/commands`, {
        body: { type: "finishMatch", matchId: scheduled.id },
      }),
      // A helper sends a command the room does not know.
      await call(`/api/v1/helper/${token}/commands`, {
        body: { type: "revokeHelperLink", linkId: "x" },
      }),
    ];
    const bodies = await Promise.all(refused.map((res) => res.json()));
    expect(refused.map((res) => res.status)).toEqual([422, 409, 400]);
    expect((bodies[0] as { issues: unknown[] }).issues.length).toBeGreaterThan(0);

    for (const body of bodies) {
      const text = errorMessage(body as never, de);
      expectPlainGerman(text, ids);
    }
    expect(errorMessage(bodies[0] as never, de)).toBe(
      `${de.errors.invalidState} ${de.issueTexts.unknownTeam}`,
    );
  });

  it("names the team of an issue by its name, never by its id", () => {
    const body = {
      code: "invalidState",
      message: "group B: unknown team fc-nordhang",
      issues: [{ code: "teamInTwoGroups", subject: "fc-nordhang", message: "team:fc-nordhang" }],
    };
    const text = errorMessage(body, de, {
      label: (s) => (s === "fc-nordhang" ? "FC Nordhang" : null),
    });
    expect(text).toBe(`${de.errors.invalidState} ${de.issueTexts.teamInTwoGroups} (FC Nordhang)`);
  });

  it("shows the generic sentence for a code it does not know, without the server's message", () => {
    const text = errorMessage({ code: "somethingNew", message: "no match B-r1-2" } as never, de);
    expect(text).toBe(de.common.errorGeneric);
  });
});

describe("refused request about the playing areas", () => {
  const body = {
    code: "invalidState",
    issues: [{ code: "fieldOutOfRange" }, { code: "scheduleConflict" }],
  };

  it("names them by the word of the tournament", () => {
    expect(
      errorMessage({ code: "cannotSchedule" }, de, { slots: nounSlots(de, "table") }),
    ).toContain("Ändere die Zahl der Tische,");
    const text = errorMessage(body, de, { slots: nounSlots(de, "court") });
    expect(text).toContain(
      "Ein Spiel hat eine Platz-Nummer, die es nicht gibt. Lege mehr Plätze an",
    );
    expect(text).toContain("(gleiche Platz-Nummer oder gleiches Team)");
    expect(text).not.toMatch(/\{\w+\}/);
  });

  it("refuses to show a slot that no words fill", () => {
    expect(() => errorMessage({ code: "cannotSchedule" }, de)).toThrow(/words of a playing area/);
  });
});

describe("the notice after a conflict on the organiser page", () => {
  const notice = (type: string, undo?: boolean) =>
    conflictNotice({ command: { type }, ...(undo === undefined ? {} : { undo }) }, de);

  it.each([
    ["a move", "reorderMatches", false, de.schedule.moveConflict],
    ["the undo of a move", "reorderMatches", true, de.schedule.undoConflict],
    ["the undo of a results row", "undo", undefined, de.results.undoConflict],
    ["a score", "setScore", undefined, de.errors.versionConflict],
  ])("words %s", (_, type, undo, text) => {
    expect(notice(type, undo)).toBe(text);
  });

  it("says that a refused undo of a move did not work, and never that the move stays", () => {
    const text = notice("reorderMatches", true);
    expect(text).toMatch(/^Rückgängig ging nicht: /);
    expect(text).toMatch(/jemand hat das Turnier inzwischen geändert/);
    expect(text).toMatch(/aktuellen Plan/);
    expect(text).not.toMatch(/bleibt/);
  });

  it("names both reasons of a refused undo of a row and warns that another undo takes back a helper's entry", () => {
    const text = notice("undo");
    expect(text).toMatch(/neueren Eintrag/);
    expect(text).toMatch(/schon angekommen/);
    expect(text).toMatch(/aktuellen Stand/);
    expect(text).toMatch(/weiteres Rückgängig nimmt den neuesten Eintrag zurück/);
    expect(text).toMatch(/Helfers/);
  });

  it("warns in English too that another undo takes back a helper's entry", () => {
    const text = conflictNotice({ command: { type: "undo" } }, en);
    expect(text).toMatch(/newer entry/);
    expect(text).toMatch(/already arrived/);
    expect(text).toMatch(/Another undo takes back the newest entry, also a helper's/);
  });

  it("never asks to save again or to count with +1 and -1 after a refused undo of a row", () => {
    const text = notice("undo");
    expect(text).not.toMatch(/\+1|-1|speichere/i);
    expect(text).not.toBe(de.errors.undoStale);
  });
});
