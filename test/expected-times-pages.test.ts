import { afterEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/**
 * Expected times on the pages: the public plan, the embed, the print view, the helper page and
 * the organiser overview, each with a late tournament on one field and on four tables. The
 * device's clock is a fake one: Vienna wall-clock time is UTC + 1 in January.
 */

vi.mock("../public/js/live.js", () => ({
  connectLive: () => ({ close: () => {}, connected: true }),
}));

const ui = () => ({ locale: "de", ui: JSON.parse(uiCatalogJson("de")) });
/** The device's clock at a Vienna wall-clock time of the tournament day. */
const viennaAt = (time: string) => new Date(`2027-01-09T${time}:00+01:00`);
const at = (time: string) => `2027-01-09T${time}`;

interface Match {
  id: string;
  number: number;
  stageId: string;
  groupId: string | null;
  round: number;
  field: number;
  scheduledAt: string;
  status: "scheduled" | "live" | "final";
  startedAt: string | null;
  finishedAt: string | null;
  expectedAt: string | null;
  expectedNotBefore: boolean;
  home: { kind: "team"; teamId: string };
  away: { kind: "team"; teamId: string };
  score: { home: number; away: number } | null;
  penalties: null;
  needsPenalties: boolean;
  decides: null;
}

function match(number: number, time: string, field: number, progress: Partial<Match> = {}): Match {
  const status = progress.status ?? "scheduled";
  return {
    id: `m${number}`,
    number,
    stageId: "groups",
    groupId: "ga",
    round: 1,
    field,
    scheduledAt: at(time),
    status,
    startedAt: null,
    finishedAt: null,
    // What the room sent: stale on purpose, the page computes its own.
    expectedAt: status === "scheduled" ? at(time) : null,
    expectedNotBefore: false,
    home: { kind: "team", teamId: `t${2 * number - 1}` },
    away: { kind: "team", teamId: `t${2 * number}` },
    score: status === "scheduled" ? null : { home: 1, away: 0 },
    penalties: null,
    needsPenalties: false,
    decides: null,
    ...progress,
  };
}

/** One field: match 1 kicked off at 09:15 instead of 09:00, so the field is 15 minutes behind. */
const oneField = () => [
  match(1, "09:00", 1, { status: "live", startedAt: at("09:15") }),
  match(2, "09:12", 1),
  match(3, "09:24", 1),
];

/** Four tables: table 3 kicked off at 09:15, the others finished on time at 09:10. */
const fourTables = () => [
  ...[1, 2, 4].map((table) =>
    match(table, "09:00", table, {
      status: "final",
      startedAt: at("09:00"),
      finishedAt: at("09:10"),
    }),
  ),
  match(3, "09:00", 3, { status: "live", startedAt: at("09:15") }),
  ...[1, 2, 3, 4].map((table) => match(4 + table, "09:12", table)),
];

function snapshotOf(
  matches: Match[],
  options: { fieldNoun?: string; showExpectedTimes?: boolean } = {},
) {
  const fields = new Set(matches.map((m) => m.field)).size;
  return {
    apiVersion: "v1",
    version: 7,
    updatedAt: "2027-01-09T08:16:00Z",
    tournament: {
      slug: "example-cup",
      name: "Example Cup",
      date: "2027-01-09",
      venue: null,
      timezone: "Europe/Vienna",
      startAt: at("09:00"),
      sponsor: null,
      hideRanking: true,
      fieldNoun: options.fieldNoun ?? "field",
      showExpectedTimes: options.showExpectedTimes ?? true,
    },
    teams: Array.from({ length: 16 }, (_, i) => ({
      id: `t${i + 1}`,
      name: `FC Example ${i + 1}`,
      shortName: null,
    })),
    stages: [
      {
        id: "groups",
        kind: "group",
        order: 1,
        matchMinutes: 10,
        pauseMinutes: 2,
        fields,
        legs: 1,
      },
    ],
    groups: [
      {
        id: "ga",
        stageId: "groups",
        name: "Gruppe A",
        placesFrom: null,
        entrants: [],
        table: { complete: false, rows: [] },
        liveTable: null,
        shootout: null,
      },
    ],
    matches,
    live: matches.filter((m) => m.status === "live").map((m) => m.id),
    next: matches.filter((m) => m.status === "scheduled").map((m) => m.id),
    recent: matches.filter((m) => m.status === "final").map((m) => m.id),
    finalRanking: { complete: false, rows: [] },
  };
}

type Snapshot = ReturnType<typeof snapshotOf>;

const texts = (root: FakeNode, className: string) =>
  root.find((n) => n.classList.contains(className)).map((n) => n.text());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Loads a page module on a fresh fake page at a Vienna wall-clock time. */
async function openPage(
  module: string,
  snapshot: Snapshot,
  time: string,
  extra: Record<string, unknown> = {},
  /** Entries that wait in the helper's queue and cannot leave: the network never answers. */
  queue: object[] = [],
) {
  vi.useFakeTimers({ now: viennaAt(time) });
  vi.resetModules();
  const page = new FakeDocument({
    ui: ui(),
    data: { "turnierwand-snapshot": snapshot, ...extra },
    slotChildren: { "field-filter": [Object.assign(new FakeNode("option"), { value: "" })] },
  });
  const filters = page.slot("filters");
  for (const name of ["group", "team"]) {
    const select = new FakeNode("select");
    select.append(new FakeNode("option"));
    filters.elements[name] = select;
  }
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("location", {
    pathname: module === "helper" ? "/h/token-123456" : "/t/example-cup",
    search: "",
    origin: "https://hall.example",
  });
  vi.stubGlobal("history", { replaceState: () => {} });
  vi.stubGlobal("document", page);
  if (module === "helper" || module === "embed") {
    // The embed tells its parent page its height; here it is its own parent, so it says nothing.
    const win: Record<string, unknown> = { addEventListener: () => {} };
    win.parent = win;
    vi.stubGlobal("window", win);
  }
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key.startsWith("turnierwand-queue-") && queue.length > 0 ? JSON.stringify(queue) : null,
    setItem: () => {},
    removeItem: () => {},
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    queue.length > 0
      ? () => new Promise(() => {})
      : async () => ({ status: 200, json: async () => ({}) }),
  );
  await import(`../public/js/${module}.js`);
  return page;
}

/** Moves the device's clock to `time` and lets the minute tick run. */
async function tickAt(time: string) {
  vi.setSystemTime(new Date(viennaAt(time).getTime() - 60_000));
  await vi.advanceTimersByTimeAsync(60_000);
}

describe("public plan of a late tournament", () => {
  it("shows the expected time next to the planned one, and how far the plan is behind", async () => {
    const page = await openPage("public", snapshotOf(oneField()), "09:16");
    const next = page.slot("next");
    expect(texts(next, "planned")).toEqual(["09:12", "09:24"]);
    expect(texts(next, "expected")).toEqual(["voraussichtlich 09:30", "voraussichtlich 09:40"]);
    expect(texts(page.slot("live"), "expected")).toEqual([]);
    expect(texts(page.slot("schedule"), "expected")).toEqual([
      "voraussichtlich 09:30",
      "voraussichtlich 09:40",
    ]);
    const behind = page.slot("behind");
    expect(behind.hidden).toBe(false);
    expect(behind.text()).toBe("ca. 15 Min. hinter dem Plan");
  });

  it("moves the expected times once a minute while the late match runs on", async () => {
    const page = await openPage("public", snapshotOf(oneField()), "09:16");
    await tickAt("09:26");
    expect(texts(page.slot("next"), "expected")[0]).toBe("voraussichtlich 09:30");
    // Match 1 runs past its 10 minutes: the field is ready only after now plus the break.
    await tickAt("09:30");
    expect(texts(page.slot("next"), "expected")[0]).toBe("voraussichtlich 09:35");
    expect(page.slot("behind").text()).toBe("ca. 20 Min. hinter dem Plan");
  });

  it("names no field in the expected time with one field, and only the late table with four", async () => {
    const one = await openPage("public", snapshotOf(oneField()), "09:16");
    for (const time of one.slot("next").find((n) => n.classList.contains("match-time"))) {
      expect(time.text()).not.toMatch(/Feld|Tisch/);
    }
    const four = await openPage(
      "public",
      snapshotOf(fourTables(), { fieldNoun: "table" }),
      "09:16",
    );
    const lines = four.slot("next").find((n) => n.classList.contains("match"));
    const late = lines.filter((line) => texts(line, "expected").length > 0);
    expect(late.map((line) => texts(line, "match-field"))).toEqual([["Tisch 3"]]);
    expect(texts(late[0]!, "expected")).toEqual(["voraussichtlich 09:30"]);
  });

  it("shows only planned times when the organiser switched expected times off", async () => {
    const page = await openPage(
      "public",
      snapshotOf(oneField(), { showExpectedTimes: false }),
      "09:16",
    );
    expect(texts(page.slot("next"), "expected")).toEqual([]);
    expect(texts(page.slot("schedule"), "expected")).toEqual([]);
    expect(page.slot("behind").hidden).toBe(true);
    await tickAt("09:30");
    expect(texts(page.slot("next"), "expected")).toEqual([]);
  });
});

describe("embed of a late tournament", () => {
  it("shows the expected time in the next matches", async () => {
    const page = await openPage("embed", snapshotOf(oneField()), "09:16", {
      "turnierwand-page": { view: "next", group: "" },
    });
    expect(texts(page.slot("embed"), "expected")).toEqual([
      "voraussichtlich 09:30",
      "voraussichtlich 09:40",
    ]);
    await tickAt("09:30");
    expect(texts(page.slot("embed"), "expected")[0]).toBe("voraussichtlich 09:35");
  });
});

describe("print view of a late tournament", () => {
  it("keeps the planned times, also where the room sent expected ones", async () => {
    const late = oneField().map((m) =>
      m.status === "scheduled" ? { ...m, expectedAt: at("09:45") } : m,
    );
    const page = await openPage("print", snapshotOf(late), "09:16");
    const schedule = page.slot("schedule");
    expect(texts(schedule, "expected")).toEqual([]);
    expect(schedule.text()).toContain("09:12");
    expect(schedule.text()).not.toContain("09:45");
  });
});

describe("helper page of a late tournament", () => {
  const helperSnapshot = (matches: Match[], options = {}) => ({
    ...snapshotOf(matches, options),
    storedClientIds: [],
  });
  const cardHeads = (page: FakeDocument) => texts(page.slot("matches"), "card-head");
  const hints = (page: FakeDocument) =>
    page
      .slot("matches")
      .find((n) => n.classList.contains("overdue"))
      .map((n) => [n.attrs.class, n.text()]);

  it("shows the expected time in the head of the next match", async () => {
    const page = await openPage("helper", helperSnapshot(oneField()), "09:16");
    expect(cardHeads(page).join("\n")).toContain("09:12 voraussichtlich 09:30");
  });

  it("shows the planned time only for a match the helper started without network", async () => {
    const idle = [match(1, "09:00", 1), match(2, "09:12", 1)];
    const waiting = await openPage("helper", helperSnapshot(idle), "09:16");
    expect(cardHeads(waiting).join("\n")).toContain("09:00 voraussichtlich 09:20");
    const started = await openPage("helper", helperSnapshot(idle), "09:16", {}, [
      { clientId: "c1", command: { type: "startMatch", matchId: "m1" } },
    ]);
    const heads = cardHeads(started);
    expect(heads[0]).toContain("09:00");
    expect(heads[0]).not.toContain("voraussichtlich");
    expect(heads.join("\n")).toContain("09:12 voraussichtlich");
  });

  it("asks softly from 5 minutes past the match's time, clearly from 10, above Abpfiff", async () => {
    const page = await openPage("helper", helperSnapshot(oneField()), "09:29");
    expect(hints(page)).toEqual([]);
    await tickAt("09:30");
    expect(hints(page)).toEqual([["overdue soft", "Spiel 1 läuft seit 15 Min."]]);
    await tickAt("09:35");
    expect(hints(page)).toEqual([
      ["overdue clear", "Spiel 1 läuft seit 20 Min. Abpfiff vergessen?"],
    ]);
    const card = page.slot("matches").find((n) => n.attrs["data-match"] === "m1")[0]!;
    const parts = card.children.map((n) => n.attrs.class ?? "");
    expect(parts.indexOf("overdue clear")).toBe(parts.indexOf("finish-row") - 1);
  });

  it("names the table in the hint with four tables", async () => {
    const page = await openPage(
      "helper",
      helperSnapshot(fourTables(), { fieldNoun: "table" }),
      "09:40",
    );
    expect(hints(page)).toEqual([
      ["overdue clear", "Spiel 3 auf Tisch 3 läuft seit 25 Min. Schluss vergessen?"],
    ]);
  });
});

/** A module of the page code without a `.d.ts`: a typed import would type-check the whole page. */
const pageModule = (name: string) => import(`../public/js/${name}.js`);

describe("organiser overview of a late tournament", () => {
  /** The overview of the tournament day, drawn for the device's clock at `time`. */
  async function overview(matches: Match[], time: string, fieldNoun = "field") {
    vi.useFakeTimers({ now: viennaAt(time) });
    vi.resetModules();
    const page = new FakeDocument({ ui: ui() });
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("document", page);
    vi.stubGlobal("location", { pathname: "/admin/t/example-cup", search: "" });
    const { renderOverview } = await import("../public/js/detail/overview.js");
    const { timingOf } = await import("../public/js/forecast.js");
    const { useMatchWords } = await pageModule("core");
    const base = snapshotOf(matches, { fieldNoun });
    // The organiser page sets the words of its snapshot before it draws the overview.
    useMatchWords(fieldNoun);
    const snap = {
      ...base,
      visibility: "public",
      helperLinks: [],
      state: { teams: base.teams, groups: base.groups, matches, stages: base.stages },
    };
    const { shown, now } = timingOf(snap);
    const goTo = vi.fn();
    const root = renderOverview(shown, { goTo }, now) as unknown as FakeNode;
    return { root, goTo };
  }
  const nextList = (root: FakeNode) =>
    root.find((n) => n.classList.contains("next-list"))[0] as FakeNode;

  it("shows the expected time of the next match on the field", async () => {
    const { root } = await overview(oneField(), "09:16");
    expect(texts(nextList(root), "expected")).toEqual([
      "voraussichtlich 09:30",
      "voraussichtlich 09:40",
    ]);
    expect(texts(nextList(root), "planned")).toEqual(["09:12", "09:24"]);
  });

  it("lists the live match, its hint, then the matches that follow", async () => {
    const { root } = await overview(oneField(), "09:30");
    const rows = nextList(root).find((n) =>
      ["next-match", "next-overdue", "next-queued"].some((name) => n.classList.contains(name)),
    );
    expect(rows.map((n) => n.attrs.class)).toEqual([
      "next-match live",
      "next-overdue soft",
      "next-queued",
      "next-queued",
    ]);
  });

  it("says nothing within 5 minutes past the match's time", async () => {
    const { root } = await overview(oneField(), "09:29");
    expect(texts(root, "next-overdue")).toEqual([]);
  });

  it("asks softly from 5 minutes past the match's time and clearly from 10", async () => {
    const soft = await overview(oneField(), "09:30");
    expect(texts(soft.root, "next-overdue")).toEqual(["Spiel 1 läuft seit 15 Min.Zum Abpfiff"]);
    const clear = await overview(oneField(), "09:35");
    const [row] = clear.root.find((n) => n.classList.contains("next-overdue"));
    expect(row?.attrs.class).toBe("next-overdue clear");
    expect(row?.text()).toBe("Spiel 1 läuft seit 20 Min. Abpfiff vergessen?Zum Abpfiff");
    // The hint opens the result entry of the match, where Abpfiff is.
    expect(row?.attrs["data-step"]).toBe("results");
    expect(row?.attrs["data-match"]).toBe("m1");
  });

  it("names the table with four tables and asks only for the late one", async () => {
    const { root } = await overview(fourTables(), "09:40", "table");
    expect(texts(root, "next-problem")).toEqual([
      "Spiel 3 auf Tisch 3 läuft seit 25 Min. Schluss vergessen?",
    ]);
  });

  it("never guesses an end: a live match without a recorded kick-off gets no hint", async () => {
    const old = oneField().map((m) => (m.status === "live" ? { ...m, startedAt: null } : m));
    const { root } = await overview(old, "10:30");
    expect(texts(root, "next-overdue")).toEqual([]);
  });
});
