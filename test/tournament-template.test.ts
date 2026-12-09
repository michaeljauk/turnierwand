import { describe, expect, it } from "vitest";
import { semifinalBracket } from "../src/core/bracket";
import { scheduleGroupStage, scheduleSpecs } from "../src/core/schedule";
import type { Stage, TournamentState } from "../src/core/types";
import { validateTournament } from "../src/core/validate";
import { applyAdminCommand } from "../src/room/commands";
import { copyStartAt, copyTournament } from "../src/room/template";
import { freeSlug, slugCandidates } from "../public/js/slug.js";
import { call, command, json, setUpCup, signInAs } from "./helpers/api";
import { adminState, helperCommand, playGroups } from "./helpers/cup";
import { group, groupStage, settings, state, team } from "./core/fixtures";

/** A tournament used as the template for a new one ("Als Vorlage verwenden"). */

const finals: Stage = {
  id: "finals",
  kind: "bracket",
  order: 2,
  matchMinutes: 12,
  pauseMinutes: 5,
  fields: 1,
};

/** Two groups of three on two fields and a semifinal bracket, every group match played 1:0. */
function playedCup(): TournamentState {
  const stage = groupStage({ fields: 2 });
  const groups = [group("A", ["a1", "a2", "a3"]), group("B", ["b1", "b2", "b3"])];
  const groupMatches = scheduleGroupStage(stage, groups, { start: "2027-01-09T09:00" });
  const ko = scheduleSpecs(finals, semifinalBracket("finals", [groups[0], groups[1]] as never), {
    start: "2027-01-09T10:00",
    firstNumber: groupMatches.length + 1,
  });
  return state({
    settings: settings({ points: { win: 2, draw: 1, loss: 0 }, tiebreakOrder: ["headToHead"] }),
    teams: ["a1", "a2", "a3", "b1", "b2", "b3"].map(team),
    stages: [stage, finals],
    groups,
    matches: [
      ...groupMatches.map((m) => ({
        ...m,
        status: "final" as const,
        score: { home: 1, away: 0 },
        startedAt: m.scheduledAt,
        finishedAt: m.scheduledAt,
      })),
      ...ko,
    ],
    overrides: [{ stageId: "groups", groupId: "A", teamId: "a1", rank: 1, reason: "Los" }],
    shootouts: [{ groupId: "B", teamIds: ["b1", "b2"] }],
  });
}

const errorsOf = (s: TournamentState) =>
  validateTournament(s).filter((i) => i.severity === "error");

describe("copyTournament", () => {
  const source = playedCup();
  const copy = copyTournament(source, { startAt: "2028-01-15T09:00", teams: true });

  it("takes the rules, stages, groups and teams, and no lot seed", () => {
    expect(copy.settings).toEqual({
      points: { win: 2, draw: 1, loss: 0 },
      tiebreakOrder: ["headToHead"],
      timezone: "Europe/Vienna",
      startAt: "2028-01-15T09:00",
    });
    expect(copy.stages).toEqual(source.stages);
    expect(copy.groups).toEqual(source.groups);
    expect(copy.teams).toEqual(source.teams);
  });

  it("plans the same matches on the new day and takes no result, kick-off or decision", () => {
    expect(copy.matches.map((m) => [m.id, m.number, m.field])).toEqual(
      source.matches.map((m) => [m.id, m.number, m.field]),
    );
    expect(copy.matches.map((m) => m.scheduledAt.slice(11))).toEqual(
      source.matches.map((m) => m.scheduledAt.slice(11)),
    );
    expect(new Set(copy.matches.map((m) => m.scheduledAt.slice(0, 10)))).toEqual(
      new Set(["2028-01-15"]),
    );
    for (const m of copy.matches) {
      expect({ status: m.status, score: m.score, penalties: m.penalties }).toEqual({
        status: "scheduled",
        score: null,
        penalties: null,
      });
      expect(m.startedAt).toBeUndefined();
      expect(m.finishedAt).toBeUndefined();
    }
    expect(copy.overrides).toEqual([]);
    expect(copy.shootouts).toBeUndefined();
  });

  it("passes the validation of a new tournament", () => {
    expect(errorsOf(copy)).toEqual([]);
  });

  it("does not change the source", () => {
    expect(source).toEqual(playedCup());
  });

  it("keeps a play order the organiser set by hand", () => {
    const planned = {
      ...playedCup(),
      matches: playedCup().matches.map((m) => ({
        ...m,
        status: "scheduled" as const,
        score: null,
      })),
    };
    const groupIds = planned.matches.filter((m) => m.stageId === "groups").map((m) => m.id);
    const moved = [...groupIds.slice(1), groupIds[0] as string];
    const reordered = applyAdminCommand(planned, {
      type: "reorderMatches",
      expectedVersion: 0,
      stageId: "groups",
      order: moved,
    }).state;
    const copied = copyTournament(reordered, { startAt: "2028-01-15T09:00", teams: true });
    const order = (s: TournamentState) =>
      s.matches
        .filter((m) => m.stageId === "groups")
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.field - b.field)
        .map((m) => m.id);
    expect(order(copied)).toEqual(moved);
    expect(order(copied)).not.toEqual(groupIds);
  });

  it("plans a stage again when the source plan lacks a match of its groups, instead of reordering", () => {
    const partial = playedCup();
    const dropped = partial.matches.find((m) => m.stageId === "groups") as { id: string };
    const withGap = {
      ...partial,
      matches: partial.matches.filter((m) => m.id !== dropped.id),
    };
    const copied = copyTournament(withGap, { startAt: "2028-01-15T09:00", teams: true });
    const ids = (s: TournamentState) =>
      s.matches.filter((m) => m.stageId === "groups").map((m) => m.id);
    expect(ids(copied)).toContain(dropped.id);
    expect(ids(copied)).toHaveLength(ids(source).length);
  });

  it("copies a group stage that has no groups and no matches", () => {
    const bare = state({
      stages: [groupStage({ fields: 1 })],
      settings: settings({ startAt: "2027-01-09T09:00" }),
    });
    const copied = copyTournament(bare, { startAt: "2028-01-15T09:00", teams: true });
    expect(copied.stages).toEqual(bare.stages);
    expect(copied.groups).toEqual([]);
    expect(copied.matches).toEqual([]);
  });

  it("without the teams keeps the groups of the first stage empty and leaves the later stages out", () => {
    const empty = copyTournament(source, { startAt: "2028-01-15T09:00", teams: false });
    expect(empty.teams).toEqual([]);
    expect(empty.stages.map((s) => s.id)).toEqual(["groups"]);
    expect(empty.groups.map((g) => [g.id, g.name, g.entrants])).toEqual([
      ["A", "Gruppe A", []],
      ["B", "Gruppe B", []],
    ]);
    expect(empty.matches).toEqual([]);
    expect(errorsOf(empty)).toEqual([]);
  });

  it("starts at the time of day of the source on the new date", () => {
    const late = state({ settings: settings({ startAt: "2027-01-09T13:30" }) });
    expect(copyStartAt(late, "2028-02-01")).toBe("2028-02-01T13:30");
  });
});

describe("freeSlug", () => {
  it("adds the first free number, and keeps the address at 64 characters", () => {
    expect(freeSlug("cup", new Set())).toBe("cup");
    expect(freeSlug("cup", new Set(["cup", "cup-2"]))).toBe("cup-3");
    const long = "a".repeat(64);
    expect(freeSlug(long, new Set([long]))).toBe(`${"a".repeat(62)}-2`);
  });

  it("lists 99 candidates, each within 64 characters and without a hyphen at the end", () => {
    const candidates = slugCandidates(`${"a".repeat(61)}-b`);
    expect(candidates).toHaveLength(99);
    expect(new Set(candidates).size).toBe(99);
    expect(candidates.every((c) => c.length <= 64 && !c.endsWith("-"))).toBe(true);
    expect(candidates[1]).toBe(`${"a".repeat(61)}-2`);
  });

  it("answers null when all 99 candidates are taken", () => {
    expect(freeSlug("cup", new Set(slugCandidates("cup")))).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// The API

const copy = (cookie: string, slug: string, body: Record<string, unknown>) =>
  call(`/api/v1/admin/tournaments/${slug}/copy`, { cookie, body });

type CopyAnswer = { ok: boolean; version: number; data: { slug: string } };

/** What a copy must not change in its source: everything the admin snapshot shows. */
const comparable = (snapshot: Record<string, unknown>) => {
  const { updatedAt: _u, ...rest } = snapshot;
  return rest;
};

describe("POST /admin/tournaments/:slug/copy", () => {
  it("creates a draft copy without results, helper links or history, and leaves the source as it was", async () => {
    const { cookie } = await signInAs("organiser");
    const { token } = await setUpCup(cookie, "tpl-source");
    await playGroups(cookie, "tpl-source", token);
    const before = await adminState(cookie, "tpl-source");
    const res = await copy(cookie, "tpl-source", {
      name: "FC Example Cup (Kopie)",
      date: "2028-01-15",
      teams: true,
    });
    expect(res.status).toBe(200);
    const answer = await json<CopyAnswer>(res);
    expect(answer.data.slug).toBe("fc-example-cup-kopie");
    const made = await adminState(cookie, answer.data.slug);
    expect(made.visibility).toBe("draft");
    expect(made.tournament.name).toBe("FC Example Cup (Kopie)");
    expect(made.tournament.date).toBe("2028-01-15");
    expect(made.helperLinks).toEqual([]);
    expect(made.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(made.state.teams).toEqual(before.state.teams);
    expect(made.state.matches.map((m) => m.id)).toEqual(before.state.matches.map((m) => m.id));
    expect(made.state.matches.every((m) => m.status === "scheduled" && m.score === null)).toBe(
      true,
    );
    const audit = await json<{ entries: { type: string }[] }>(
      await call(`/api/v1/admin/tournaments/${answer.data.slug}/audit`, { cookie }),
    );
    expect(audit.entries.map((e) => e.type)).toEqual(["create"]);
    const after = await adminState(cookie, "tpl-source");
    expect(comparable(after as never)).toEqual(comparable(before as never));
    // Control: the source had results, so "no results" in the copy means something.
    expect(before.state.matches.some((m) => m.status === "final")).toBe(true);
  });

  it("lists the copy for the organisers of the org", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "tpl-listed");
    const res = await copy(cookie, "tpl-listed", {
      name: "Listed Cup",
      date: "2028-01-15",
      teams: true,
    });
    expect(res.status).toBe(200);
    const list = await json<{ tournaments: { slug: string; visibility: string }[] }>(
      await call("/api/v1/admin/tournaments", { cookie }),
    );
    expect(list.tournaments).toContainEqual(
      expect.objectContaining({ slug: "listed-cup", visibility: "draft" }),
    );
  });

  it("takes the next free address when the name's address is taken", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "tpl-twice");
    const body = { name: "Twice Cup", date: "2028-01-15", teams: true };
    const first = await json<CopyAnswer>(await copy(cookie, "tpl-twice", body));
    const second = await json<CopyAnswer>(await copy(cookie, "tpl-twice", body));
    expect([first.data.slug, second.data.slug]).toEqual(["twice-cup", "twice-cup-2"]);
  });

  it("starts with empty groups when the teams stay behind", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "tpl-empty");
    const answer = await json<CopyAnswer>(
      await copy(cookie, "tpl-empty", { name: "Empty Cup", date: "2028-01-15", teams: false }),
    );
    const made = await adminState(cookie, answer.data.slug);
    expect(made.state.teams).toEqual([]);
    expect(made.state.groups.map((g) => g.entrants)).toEqual([[], []]);
    expect(made.state.matches).toEqual([]);
    expect(made.publishMissing).toEqual(["teams", "plan"]);
  });

  it("takes the word for a playing area, the hidden ranking and the venue, not the sponsor", async () => {
    const { cookie } = await signInAs("organiser");
    const { version } = await setUpCup(cookie, "tpl-details");
    const details = await command(cookie, "tpl-details", {
      type: "updateDetails",
      expectedVersion: version,
      name: "Details Cup",
      date: "2027-01-09",
      venue: "Sporthalle Example",
      sponsor: { name: "Example Bank", logoUrl: null },
      hideRanking: true,
      fieldNoun: "table",
      showExpectedTimes: false,
    });
    expect(details.status).toBe(200);
    const answer = await json<CopyAnswer>(
      await copy(cookie, "tpl-details", { name: "Details Copy", date: "2028-01-15", teams: true }),
    );
    const made = await adminState(cookie, answer.data.slug);
    expect(made.tournament).toMatchObject({
      venue: "Sporthalle Example",
      hideRanking: true,
      fieldNoun: "table",
      showExpectedTimes: false,
      sponsor: null,
    });
  });

  it("refuses a missing name or date and stores nothing", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "tpl-refused");
    for (const body of [
      { name: " ", date: "2028-01-15", teams: true },
      { name: "Refused Cup", date: "", teams: true },
      { name: "Refused Cup", date: "2028-01-15" },
    ]) {
      const res = await copy(cookie, "tpl-refused", body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    const list = await json<{ tournaments: unknown[] }>(
      await call("/api/v1/admin/tournaments", { cookie }),
    );
    expect(list.tournaments).toHaveLength(1);
  });

  it("lets only the organisers of the source's org copy it, not a helper or another org", async () => {
    const { cookie } = await signInAs("organiser");
    const { token } = await setUpCup(cookie, "tpl-guard");
    const body = { name: "Guard Cup", date: "2028-01-15", teams: true };
    // A helper has the link token and no session.
    expect((await copy("", "tpl-guard", body)).status).toBe(401);
    expect((await helperCommand(token, { type: "copy", ...body })).status).toBe(400);
    expect((await call(`/api/v1/helper/${token}/copy`, { body })).status).toBe(404);
    const other = await signInAs("organiser");
    expect((await copy(other.cookie, "tpl-guard", body)).status).toBe(404);
    // Control: the organiser of the org can.
    expect((await copy(cookie, "tpl-guard", body)).status).toBe(200);
  });
});

describe("the address of a copy", () => {
  // A letter of its own per row, because the rows share one database.
  const word = (n: number, letter = "a") => letter.repeat(n);
  // The name of a copy and the addresses of the copies made from it one after the other.
  // Case table: name length, letters or none, base free (first copy) or taken (later copies).
  const cases: { row: string; name: string; slugs: string[] }[] = [
    { row: "short name", name: "Cup", slugs: ["cup", "cup-2"] },
    {
      row: "default name of a 41-character source",
      name: `${word(41)} (Kopie)`,
      slugs: [`${word(41)}-kopie`, `${word(41)}-kopie-2`],
    },
    { row: "48 characters", name: word(48, "b"), slugs: [word(48, "b"), `${word(48, "b")}-2`] },
    { row: "49 characters", name: word(49, "c"), slugs: [word(49, "c"), `${word(49, "c")}-2`] },
    {
      row: "63 characters: the number cuts the base",
      name: word(63, "d"),
      slugs: [word(63, "d"), `${word(62, "d")}-2`, `${word(62, "d")}-3`],
    },
    {
      row: "64 characters: the number cuts the base",
      name: word(64, "e"),
      slugs: [word(64, "e"), `${word(62, "e")}-2`, `${word(62, "e")}-3`],
    },
    {
      row: "80 characters: cut to 64",
      name: word(80, "f"),
      slugs: [word(64, "f"), `${word(62, "f")}-2`, `${word(62, "f")}-3`],
    },
  ];

  it.each(cases)("$row", async ({ name, slugs }) => {
    const { cookie } = await signInAs("organiser");
    const source = `adr-${slugs[0]?.slice(0, 8)}`;
    await setUpCup(cookie, source);
    const made: string[] = [];
    for (const _ of slugs) {
      const res = await copy(cookie, source, { name, date: "2028-01-15", teams: true });
      expect(res.status).toBe(200);
      made.push((await json<CopyAnswer>(res)).data.slug);
    }
    expect(made).toEqual(slugs);
  });

  it("falls back to the address of the source when the name has no letters or digits", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "adr-nolet");
    const made: string[] = [];
    for (const name of ["!!!", "???"]) {
      const res = await copy(cookie, "adr-nolet", { name, date: "2028-01-15", teams: true });
      expect(res.status).toBe(200);
      made.push((await json<CopyAnswer>(res)).data.slug);
    }
    expect(made).toEqual(["adr-nolet-2", "adr-nolet-3"]);
  });

  it("skips an address that another org holds", async () => {
    const mine = await signInAs("organiser");
    await setUpCup(mine.cookie, "adr-mine");
    const other = await signInAs("organiser");
    await setUpCup(other.cookie, "shared-name");
    const res = await copy(mine.cookie, "adr-mine", {
      name: "Shared Name",
      date: "2028-01-15",
      teams: true,
    });
    expect((await json<CopyAnswer>(res)).data.slug).toBe("shared-name-2");
  });
});

describe("POST /admin/tournaments/:slug/copy with a date that does not exist", () => {
  it.each(["2028-02-30", "2027-02-29", "2028-13-01", "2028-00-10"])(
    "answers 400 for %s like for other bad input, and stores nothing",
    async (date) => {
      const { cookie } = await signInAs("organiser");
      const source = `date-${date}`;
      await setUpCup(cookie, source);
      const bad = await copy(cookie, source, { name: "Date Cup", date, teams: true });
      const ref = await copy(cookie, source, { name: "Date Cup", date: "", teams: true });
      expect(bad.status).toBe(400);
      expect(Object.keys(await json<object>(bad)).sort()).toEqual(
        Object.keys(await json<object>(ref)).sort(),
      );
      const list = await json<{ tournaments: unknown[] }>(
        await call("/api/v1/admin/tournaments", { cookie }),
      );
      expect(list.tournaments).toHaveLength(1);
    },
  );

  it("accepts the leap day of a leap year", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "leap-source");
    const res = await copy(cookie, "leap-source", {
      name: "Leap Cup",
      date: "2028-02-29",
      teams: true,
    });
    expect(res.status).toBe(200);
  });
});
