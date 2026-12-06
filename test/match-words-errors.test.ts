import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { call, command, json, setUpCup, signInAs } from "./helpers/api";
import { adminState, helperCommand, levelKnockout, playGroups } from "./helpers/cup";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/**
 * A helper entry that the room refuses reads its reason, and the name of the entry, in the match
 * words of the tournament. The room answers with a code; the page picks the text. These tests run
 * the real room: a shoot-out in a group match and an end of a level knockout match, as a phone
 * sends them from its queue.
 */

vi.mock("../public/js/live.js", () => ({
  connectLive: () => ({ close: () => {}, connected: true }),
}));

let cups = 0;

/** A cup of two groups whose tournament calls its playing areas `noun`. Answers its helper token. */
async function cupWith(noun: string) {
  const { cookie } = await signInAs();
  const slug = `match-words-errors-${++cups}`;
  const { token } = await setUpCup(cookie, slug);
  const { version } = await adminState(cookie, slug);
  const details = await command(cookie, slug, {
    type: "updateDetails",
    name: "Example Cup",
    date: "2027-01-09",
    venue: null,
    sponsor: null,
    hideRanking: false,
    fieldNoun: noun,
    expectedVersion: version,
  });
  expect(details.status).toBe(200);
  return { cookie, slug, token };
}

/** The first group match (`A-r1-1`) is live. */
async function liveGroupMatchCup(noun: string) {
  const { token } = await cupWith(noun);
  expect((await helperCommand(token, { type: "startMatch", matchId: "A-r1-1" })).status).toBe(200);
  return token;
}

/** The groups are played and the semifinal (match number 7) is live and level. */
async function levelSemifinalCup(noun: string) {
  const { cookie, slug, token } = await cupWith(noun);
  await playGroups(cookie, slug, token);
  await levelKnockout(token, "finals-sf1");
  return token;
}

/** Opens the helper page with one queued entry; the page sends it to the real room. */
async function openWithQueued(token: string, entry: (version: number) => Record<string, unknown>) {
  const snapshot = await json<{ version: number }>(await call(`/api/v1/helper/${token}/state`));
  const storage = new Map([
    [
      `turnierwand-queue-${token.slice(0, 8)}`,
      JSON.stringify([{ clientId: "client-1", ...entry(snapshot.version) }]),
    ],
  ]);
  const page = new FakeDocument({
    ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
    data: { "turnierwand-snapshot": snapshot },
    slotChildren: { "field-filter": [Object.assign(new FakeNode("option"), { value: "" })] },
  });
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("location", { pathname: `/h/${token}`, search: "" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    call(path, { method: init.method, body: init.body as string }),
  );
  await import("../public/js/helper.js");
  await vi.waitFor(() => expect(page.slot("notice").text()).toContain("Nicht angenommen"));
  return page.slot("notice").text();
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const penalties = (matchId: string) => (version: number) => ({
  command: {
    type: "setPenalties",
    matchId,
    penalties: { home: 4, away: 3 },
    expectedVersion: version,
  },
  after: [],
});
const finish = (matchId: string) => () => ({
  command: { type: "finishMatch", matchId },
  after: [],
});

describe.each([
  [
    "table",
    "Nicht angenommen (Spiel 1: Entscheidung 4:3): In einem Gruppenspiel gibt es keine Entscheidung. Trage nur den Spielstand ein.",
    "Nicht angenommen (Spiel 7: Schluss): Das Spiel steht unentschieden. Trage zuerst die Entscheidung ein.",
  ],
  [
    "field",
    "Nicht angenommen (Spiel 1: Neunmeter 4:3): In einem Gruppenspiel gibt es kein Neunmeterschießen. Trage nur den Spielstand ein.",
    "Nicht angenommen (Spiel 7: Abpfiff): Das Spiel steht unentschieden. Trage zuerst das Neunmeterschießen ein.",
  ],
])("a refused entry of a tournament with the word %s", (noun, inGroup, level) => {
  it("names a shoot-out in a group match in its words", async () => {
    const token = await liveGroupMatchCup(noun);
    expect(await openWithQueued(token, penalties("A-r1-1"))).toContain(inGroup);
  });

  it("names the end of a level knockout match in its words", async () => {
    const token = await levelSemifinalCup(noun);
    expect(await openWithQueued(token, finish("finals-sf1"))).toContain(level);
  });
});
