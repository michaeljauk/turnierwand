import { afterEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/**
 * A helper whose entry the room refused reads the reason in the word of the tournament for a
 * playing area: "Tisch" for a tournament of tables, not "Feld".
 */

vi.mock("../public/js/live.js", () => ({ connectLive: () => ({ close: () => {} }) }));

const QUEUE_KEY = "turnierwand-queue-AAAAAAAA";
const team = (id: string) => ({ kind: "team", teamId: id });
const match = (n: number, status: string) => ({
  id: `m${n}`,
  number: n,
  stageId: "groups",
  groupId: "A",
  round: 1,
  field: 1,
  scheduledAt: `2027-01-09T09:${10 + n}`,
  status,
  home: team("a"),
  away: team("b"),
  score: status === "scheduled" ? null : { home: 0, away: 0 },
  penalties: null,
});

const snapshotOf = (fieldNoun: string) => ({
  version: 3,
  updatedAt: "2027-01-09T09:00:00Z",
  tournament: { name: "FC Example Cup", timezone: "Europe/Vienna", fieldNoun },
  teams: [
    { id: "a", name: "FC Alpha" },
    { id: "b", name: "FC Beta" },
  ],
  groups: [{ id: "A", name: "Gruppe A" }],
  stages: [],
  matches: [match(1, "live"), match(2, "scheduled")],
  live: ["m1"],
  next: ["m2"],
  recent: [],
});

const goal = {
  clientId: "c1",
  command: { type: "goal", matchId: "m1", side: "home", delta: 1 },
  after: [],
};

/** A shoot-out and the Abpfiff after it, queued for the live match. */
const finish = [
  {
    clientId: "c1",
    command: { type: "setPenalties", matchId: "m1", penalties: { home: 4, away: 3 } },
    after: [],
  },
  { clientId: "c2", command: { type: "finishMatch", matchId: "m1" }, after: [] },
];

/** Opens the helper page with `queue` (one goal by default) that the room refuses with `body`. */
async function openRefused(
  fieldNoun: string,
  body: object,
  queue: object[] = [goal],
): Promise<FakeDocument> {
  vi.resetModules();
  const storage = new Map([[QUEUE_KEY, JSON.stringify(queue)]]);
  const page = new FakeDocument({
    ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
    data: { "turnierwand-snapshot": snapshotOf(fieldNoun) },
    slotChildren: { "field-filter": [Object.assign(new FakeNode("option"), { value: "" })] },
  });
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("location", { pathname: "/h/AAAAAAAAAAAAAAAAAAAAAA", search: "" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ status: 422, json: async () => body })),
  );
  await import("../public/js/helper.js");
  await vi.advanceTimersByTimeAsync(0);
  return page;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a helper entry that the room refused", () => {
  const body = { ok: false, code: "invalidState", issues: [{ code: "fieldOutOfRange" }] };

  it.each([
    ["field", "eine Feld-Nummer, die es nicht gibt. Lege mehr Felder an"],
    ["table", "eine Tisch-Nummer, die es nicht gibt. Lege mehr Tische an"],
    ["court", "eine Platz-Nummer, die es nicht gibt. Lege mehr Plätze an"],
  ])("names the playing areas of a tournament of %s", async (noun, sentence) => {
    vi.useFakeTimers();
    const page = await openRefused(noun, body);
    expect(page.slot("notice").text()).toContain(sentence);
  });

  it.each([
    ["field", "Abpfiff", "Lege mehr Felder an"],
    ["table", "Schluss", "Lege mehr Tische an"],
    ["court", "Schluss", "Lege mehr Plätze an"],
  ])(
    "names the playing areas in the end toast of a tournament of %s",
    async (noun, end, sentence) => {
      vi.useFakeTimers();
      const page = await openRefused(noun, body, finish);
      const toast = page.body.find((n) => n.classList.contains("toast"))[0];
      expect(toast?.text()).toContain(`${end} nicht gesendet: `);
      expect(toast?.text()).toContain(sentence);
    },
  );
});
