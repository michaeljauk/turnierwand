import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { PANEL_MS } from "../public/js/tv-panels.js";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

// createHall runs against a fake page. A panel "overflows" when the test says so: that is the
// measurement the browser would give for a tournament that does not fit one screen.

type Score = { home: number; away: number } | null;

function snapshot(
  options: {
    goals?: number;
    /** Only the live match on this field scores the goals. */
    goalField?: number;
    groups?: number;
    fields?: number;
    /** How many fields have a live match, from the first. */
    live?: number;
    /** Teams have a short name: "distinct" gives each its own, "same" repeats the name. */
    shortNames?: "distinct" | "same";
  } = {},
) {
  const groups = Array.from({ length: options.groups ?? 2 }, (_, i) => ({
    id: `g${i}`,
    name: `Gruppe ${String.fromCharCode(65 + i)}`,
    table: {
      complete: false,
      rows: [
        {
          teamId: `a${i}`,
          rank: 1,
          played: 0,
          won: 0,
          drawn: 0,
          lost: 0,
          goalsFor: 0,
          goalsAgainst: 0,
          goalDifference: 0,
          points: 0,
        },
      ],
    },
    liveTable: null,
  }));
  const score = (home: number): Score => ({ home, away: 0 });
  const fields = options.fields ?? 2;
  const live = options.live ?? fields;
  return {
    version: 1,
    tournament: { name: "Example Cup" },
    teams: groups.flatMap((g, i) =>
      [`Team A${i}`, `Team B${i}`].map((name, side) => ({
        id: `${side === 0 ? "a" : "b"}${i}`,
        name,
        shortName:
          options.shortNames === "distinct"
            ? `S-${name.slice(-2)}`
            : options.shortNames === "same"
              ? name
              : null,
      })),
    ),
    groups,
    stages: [],
    matches: Array.from({ length: fields * 2 }, (_, i) => ({
      id: `m${i}`,
      number: i + 1,
      groupId: "g0",
      field: (i % fields) + 1,
      scheduledAt: "2027-01-09T09:00",
      status: i < live ? "live" : "scheduled",
      home: { kind: "team", teamId: "a0" },
      away: { kind: "team", teamId: "b0" },
      score:
        i < live
          ? score(
              !options.goalField || options.goalField === (i % fields) + 1
                ? (options.goals ?? 0)
                : 0,
            )
          : null,
      penalties: null,
    })),
  };
}

type Setup = {
  /** The ranking is hidden: the page has no table panel. */
  noTables?: boolean;
  /** The page is a phone: it scrolls. */
  phone?: boolean;
  /** How many group tables fit the table panel when it is shown alone. */
  tablesFit?: number;
  /** Whether live matches and tables fit side by side. */
  sideBySideFits?: boolean;
  /** How many lanes fit the live panel when it is shown alone. */
  lanesFit?: number;
  /** The ticker is narrow: a team name shows this many characters, then an ellipsis. */
  tickerNameChars?: number;
  /** Every item of the ticker is wider than the room it has, whatever its names show. */
  tickerItemsOverflow?: boolean;
};

/** Width of one character in the fake measurement of the ticker. */
const CHAR_PX = 10;

/** Gives the nodes of the ticker a width, as a browser would measure it. */
function narrowTicker(page: FakeDocument, nameChars: number, itemsOverflow: boolean) {
  const create = page.createElement;
  page.createElement = (tag) => {
    const node = create(tag);
    if (tag === "canvas") {
      Object.assign(node, {
        getContext: () => ({
          font: "",
          measureText: (text: string) => ({ width: text.length * CHAR_PX }),
        }),
      });
    }
    if (tag === "li" && itemsOverflow) {
      Object.defineProperties(node, {
        scrollWidth: { value: 20 * CHAR_PX },
        clientWidth: { value: 10 * CHAR_PX },
      });
    }
    if (tag === "span") {
      Object.defineProperties(node, {
        scrollWidth: { get: () => node.textContent.length * CHAR_PX },
        clientWidth: { value: (nameChars + 1) * CHAR_PX },
      });
    }
    return node;
  };
  vi.stubGlobal("getComputedStyle", () => ({
    fontWeight: "400",
    fontSize: "26px",
    fontFamily: "x",
  }));
}

async function openHall(setup: Setup = {}) {
  vi.resetModules();
  const page = new FakeDocument({
    ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
  });
  const panels = Object.fromEntries(
    ["now", "tables", "plan"].map((kind) => [kind, page.slot(`panel-${kind}`)]),
  ) as Record<"now" | "tables" | "plan", FakeNode>;
  const rotating = () => page.slot("hall").dataset.rotation === "on";
  const shownGroups = () => page.slot("tables").find((n) => n.tag === "h3").length;
  const shownLanes = () => page.slot("lanes").find((n) => n.tag === "section").length;
  /** How often the page code asked a panel for its size: the layout work. */
  const reads = { count: 0 };
  const overflow = (node: FakeNode) => {
    Object.defineProperty(node, "clientHeight", { get: () => 100 });
    Object.defineProperty(node, "scrollHeight", {
      get: () => {
        reads.count++;
        if (node === panels.tables && rotating()) {
          return shownGroups() > (setup.tablesFit ?? 99) ? 200 : 100;
        }
        if (node === panels.now && rotating()) {
          return shownLanes() > (setup.lanesFit ?? 99) ? 200 : 100;
        }
        return rotating() || setup.sideBySideFits !== false ? 100 : 200;
      },
    });
  };
  overflow(panels.now);
  overflow(panels.tables);
  const query = page.querySelector;
  page.querySelector = (selector) =>
    setup.noTables && selector === '[data-slot="panel-tables"]' ? null : query(selector);
  page.slot("qr").dataset.url = "https://hall.example/t/example-cup";
  page.slot("foot-name");
  if (setup.tickerNameChars !== undefined) {
    narrowTicker(page, setup.tickerNameChars, setup.tickerItemsOverflow ?? false);
  }
  const drawn: object[] = [];
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("document", page);
  const { createHall } = await import("../public/js/tv-hall.js");
  const hall = createHall({
    plan: { render: (next) => void drawn.push(next) },
    scrolls: () => setup.phone ?? false,
  });
  return {
    hall,
    drawn,
    panels,
    page,
    /** The panels on screen. */
    visible: () =>
      Object.entries(panels)
        .filter(([, node]) => !node.hidden)
        .map(([kind]) => kind),
    rotating,
    reads,
    /** The live matches in the ticker, as text. */
    ticker: () =>
      page
        .slot("ticker")
        .find((n) => n.tag === "li")
        .map((n) => n.children.map((part) => part.text()).join(" ")),
    lanes: () => page.slot("lanes").find((n) => n.tag === "section"),
    progress: () => page.slot("progress").children,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hall view that fits", () => {
  it("shows live matches and tables side by side and does not rotate", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot());
    expect(hall.visible()).toEqual(["now", "tables"]);
    expect(hall.rotating()).toBe(false);
    expect(hall.progress()).toEqual([]);
    vi.advanceTimersByTime(PANEL_MS * 3);
    expect(hall.visible()).toEqual(["now", "tables"]);
  });

  it("draws one lane per field with the live and the next match", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 2 }));
    const lanes = hall.lanes();
    expect(lanes).toHaveLength(2);
    expect(lanes[0]?.text()).toContain("Feld 1");
    expect(
      lanes[0]?.find((n) => n.attrs.class === "lane-live")[0]?.find((n) => n.tag === "li"),
    ).toHaveLength(1);
    expect(lanes[1]?.text()).toContain("Feld 2");
  });

  it("draws the QR code of the plan address from the page", async () => {
    const hall = await openHall();
    expect(hall.page.slot("qr").find((n) => n.tag === "svg")).toHaveLength(1);
    expect(hall.page.slot("qr").find((n) => n.tag === "svg")[0]?.attrs["aria-label"]).toContain(
      "https://hall.example/t/example-cup",
    );
  });

  it("shows live matches and plan below each other on a phone, without a table panel", async () => {
    const hall = await openHall({ phone: true, noTables: true });
    hall.hall.render(snapshot());
    expect(hall.visible()).toEqual(["now", "plan"]);
    expect(hall.rotating()).toBe(false);
    expect(hall.drawn).toHaveLength(1);
  });

  it("does not rotate on a phone even when the panels are tall", async () => {
    const hall = await openHall({ phone: true, sideBySideFits: false });
    hall.hall.render(snapshot());
    expect(hall.rotating()).toBe(false);
    expect(hall.visible()).toEqual(["now", "tables"]);
  });
});

describe("field labels", () => {
  /** Every match of `fieldNumber` is final: its lane is gone, the field still belongs to the plan. */
  const finished = (fieldNumber: number, base = snapshot({ fields: 2, live: 1 })) => ({
    ...base,
    matches: base.matches.map((m) =>
      m.field === fieldNumber ? { ...m, status: "final", score: { home: 1, away: 0 } } : m,
    ),
  });
  const matchFields = (hall: Awaited<ReturnType<typeof openHall>>) =>
    hall.page.slot("lanes").find((n) => n.attrs.class === "match-field");
  const headings = (hall: Awaited<ReturnType<typeof openHall>>) =>
    hall.lanes().flatMap((lane) => lane.find((n) => n.tag === "h3").map((n) => n.text()));

  it("names no field anywhere when the tournament has one field", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 1, live: 1, goals: 1 }));
    expect(headings(hall)).toEqual([]);
    expect(matchFields(hall)).toEqual([]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker()).toEqual(["Team A0 1:0 Team B0"]);
    expect(hall.page.slot("ticker").find((n) => n.attrs.class === "tick-field")).toEqual([]);
  });

  it("counts a second field without matches as no second field", async () => {
    const base = snapshot({ fields: 2, live: 1 });
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render({ ...base, matches: base.matches.filter((m) => m.field === 1) });
    expect(headings(hall)).toEqual([]);
  });

  it("names the field in the lane heading only, with several fields", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 2 }));
    expect(headings(hall)).toEqual(["Feld 1", "Feld 2"]);
    expect(matchFields(hall)).toEqual([]);
  });

  it("keeps the lane heading when only one field has matches left", async () => {
    const hall = await openHall();
    hall.hall.render(finished(2));
    expect(hall.lanes()).toHaveLength(1);
    expect(headings(hall)).toEqual(["Feld 1"]);
  });

  it("keeps the ticker prefix with several fields", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 2, goals: 1 }));
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker()).toEqual(["F1 Team A0 1:0 Team B0", "F2 Team A0 1:0 Team B0"]);
  });
});

describe("hall of a tournament with four tables", () => {
  const tables = (options: Parameters<typeof snapshot>[0]) => {
    const base = snapshot(options);
    return { ...base, tournament: { ...base.tournament, fieldNoun: "table" } };
  };
  const headings = (hall: Awaited<ReturnType<typeof openHall>>) =>
    hall.lanes().flatMap((lane) => lane.find((n) => n.tag === "h3").map((n) => n.text()));

  it("heads each lane Tisch and starts each ticker item with T", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(tables({ fields: 4, goals: 1 }));
    expect(headings(hall)).toEqual(["Tisch 1", "Tisch 2", "Tisch 3", "Tisch 4"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker().map((item) => item.split(" ")[0])).toEqual(["T1", "T2", "T3", "T4"]);
  });

  it("draws again when a live snapshot changes only the word for a playing area", async () => {
    const hall = await openHall({ sideBySideFits: false });
    const fields = { ...snapshot({ fields: 4, goals: 1 }), version: 1 };
    hall.hall.render(fields, { skipIfUnchanged: true });
    expect(headings(hall)).toEqual(["Feld 1", "Feld 2", "Feld 3", "Feld 4"]);
    hall.hall.render(
      { ...fields, version: 2, tournament: { ...fields.tournament, fieldNoun: "table" } },
      { skipIfUnchanged: true },
    );
    expect(headings(hall)).toEqual(["Tisch 1", "Tisch 2", "Tisch 3", "Tisch 4"]);
  });

  it("names no table with one table", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(tables({ fields: 1, live: 1, goals: 1 }));
    expect(headings(hall)).toEqual([]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker()).toEqual(["Team A0 1:0 Team B0"]);
  });
});

describe("hall body marked by its fields", () => {
  const body = (hall: Awaited<ReturnType<typeof openHall>>) =>
    hall.page.slot("hall").dataset.fields;

  it("says one for a tournament with one field", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 1 }));
    expect(body(hall)).toBe("one");
  });

  it("says several for a tournament with several fields, also when one lane is left", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 2 }));
    expect(body(hall)).toBe("several");
  });
});

describe("idle lane", () => {
  it("says only that the field rests, without the heading for a running match", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 2, live: 1 }));
    const [running, idle] = hall.lanes();
    expect(running?.text()).toContain("Läuft gerade");
    expect(idle?.text()).toContain("Gerade ist Pause.");
    expect(idle?.text()).not.toContain("Läuft gerade");
  });
});

describe("live ticker", () => {
  it("names a live match on a panel that does not show its lane, with field, names and score", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 2, goals: 1 }));
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["tables"]);
    expect(hall.ticker()).toEqual(["F1 Team A0 1:0 Team B0", "F2 Team A0 1:0 Team B0"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["plan"]);
    expect(hall.ticker()).toHaveLength(2);
  });

  it("keeps one line while every name shows at least 10 characters", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 3 }));
    expect(hall.page.slot("ticker").dataset.wrap).toBe("off");
  });

  it("uses two lines from three live matches when one line cuts a name short", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 3 }));
    expect(hall.page.slot("ticker").dataset.wrap).toBe("on");
    expect(hall.page.slot("ticker").styleProperties["--tick-cols"]).toBe("2");
    const wraps = new Set<string | undefined>();
    for (let panel = 0; panel < 3; panel++) {
      wraps.add(hall.page.slot("ticker").dataset.wrap);
      vi.advanceTimersByTime(PANEL_MS);
    }
    expect([...wraps]).toEqual(["on"]);
  });

  it("uses two lines when every name shows whole but an item is wider than its room", async () => {
    const hall = await openHall({
      sideBySideFits: false,
      tickerNameChars: 20,
      tickerItemsOverflow: true,
    });
    hall.hall.render(snapshot({ fields: 3 }));
    expect(hall.page.slot("ticker").dataset.wrap).toBe("on");
  });

  it("keeps one line below three live matches, however short the names show", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 2 }));
    expect(hall.page.slot("ticker").dataset.wrap).toBe("off");
  });

  it("shows the short name of a team whose name would show fewer than 10 characters", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 1, goals: 1, shortNames: "distinct" }));
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker()).toEqual(["S-A0 1:0 S-B0"]);
    const names = hall.page.slot("ticker").find((n) => n.tag === "span" && Boolean(n.attrs.title));
    expect(names.map((n) => n.attrs.title)).toEqual(["Team A0", "Team B0"]);
  });

  it("stays on one line when the short names make every name fit", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 3, shortNames: "distinct" }));
    expect(hall.page.slot("ticker").dataset.wrap).toBe("off");
  });

  it("keeps the name, cut by an ellipsis, for a team without a short name", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 1, goals: 1 }));
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker()).toEqual(["Team A0 1:0 Team B0"]);
  });

  it("keeps the name for a team whose short name is the name", async () => {
    const hall = await openHall({ sideBySideFits: false, tickerNameChars: 4 });
    hall.hall.render(snapshot({ fields: 3, goals: 1, shortNames: "same" }));
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.page.slot("ticker").dataset.wrap).toBe("on");
    expect(hall.ticker()[0]).toBe("F1 Team A0 1:0 Team B0");
  });

  it("has no line while every lane is on screen", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 2 }));
    expect(hall.visible()).toEqual(["now"]);
    expect(hall.ticker()).toEqual([]);
  });

  it("has no line side by side with the live panel", async () => {
    const hall = await openHall();
    hall.hall.render(snapshot({ fields: 2 }));
    expect(hall.ticker()).toEqual([]);
  });

  it("keeps the score out of the shortened part: names carry the whole name in a title", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ fields: 1 }));
    vi.advanceTimersByTime(PANEL_MS);
    const names = hall.page.slot("ticker").find((n) => n.tag === "span" && Boolean(n.attrs.title));
    expect(names.map((n) => n.attrs.title)).toEqual(["Team A0", "Team B0"]);
  });

  it("names only the matches of the lanes that are not on the live page", async () => {
    const hall = await openHall({ sideBySideFits: false, lanesFit: 2 });
    hall.hall.render(snapshot({ fields: 4 }));
    expect(hall.lanes()).toHaveLength(2);
    expect(hall.ticker().map((line) => line.slice(0, 2))).toEqual(["F3", "F4"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.ticker().map((line) => line.slice(0, 2))).toEqual(["F1", "F2"]);
  });
});

describe("two live matches on one field", () => {
  /** Field 1 runs match 1 and, started later, match 3 (a helper forgot the end of match 1). */
  const doubleLive = () => {
    const base = snapshot({ fields: 2, goals: 1 });
    return {
      ...base,
      matches: base.matches.map((m) =>
        m.id === "m2" ? { ...m, status: "live", score: { home: 2, away: 0 } } : m,
      ),
    };
  };

  it("shows the newest live match in the lane and the older one in the ticker", async () => {
    const hall = await openHall();
    hall.hall.render(doubleLive());
    const [fieldOne] = hall.lanes();
    expect(
      fieldOne?.find((n) => n.attrs.class === "lane-live")[0]?.find((n) => n.tag === "li"),
    ).toHaveLength(1);
    expect(fieldOne?.text()).toContain("2:0");
    expect(hall.ticker()).toEqual(["F1 Team A0 1:0 Team B0"]);
  });
});

describe("progress marks", () => {
  it("start part way when the count of panels changes under the panel on screen", async () => {
    const hall = await openHall({ sideBySideFits: false, tablesFit: 1 });
    hall.hall.render(snapshot({ fields: 1, groups: 2 }));
    vi.advanceTimersByTime(PANEL_MS);
    vi.advanceTimersByTime(5000);
    const marks = hall.progress().length;
    hall.hall.render(snapshot({ fields: 1, groups: 3 }));
    expect(hall.progress().length).toBe(marks + 1);
    expect(hall.page.slot("progress").styleProperties["--panel-elapsed"]).toBe("-5000ms");
  });
});

describe("live panel that does not fit alone", () => {
  it("splits the lanes into the fewest pages that each fit, ahead of tables and plan", async () => {
    const hall = await openHall({ sideBySideFits: false, lanesFit: 2 });
    hall.hall.render(snapshot({ fields: 4 }));
    expect(hall.progress()).toHaveLength(4);
    expect(hall.lanes().map((lane) => lane.find((n) => n.tag === "h3")[0]?.text())).toEqual([
      "Feld 1",
      "Feld 2",
    ]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["now"]);
    expect(hall.lanes().map((lane) => lane.find((n) => n.tag === "h3")[0]?.text())).toEqual([
      "Feld 3",
      "Feld 4",
    ]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["tables"]);
  });

  it("names the field on a page that holds a single lane", async () => {
    const hall = await openHall({ sideBySideFits: false, lanesFit: 1 });
    hall.hall.render(snapshot({ fields: 3 }));
    expect(hall.lanes()).toHaveLength(1);
    expect(hall.lanes()[0]?.text()).toContain("Feld 1");
  });

  it("keeps one page when all lanes fit the live panel alone", async () => {
    const hall = await openHall({ sideBySideFits: false, lanesFit: 4 });
    hall.hall.render(snapshot({ fields: 4 }));
    expect(hall.progress()).toHaveLength(3);
    expect(hall.lanes()).toHaveLength(4);
  });

  it("holds the page of the field that scored, from any panel", async () => {
    const hall = await openHall({ sideBySideFits: false, lanesFit: 2 });
    hall.hall.render(snapshot({ fields: 4 }));
    vi.advanceTimersByTime(PANEL_MS * 3);
    expect(hall.visible()).toEqual(["plan"]);
    hall.hall.render(snapshot({ fields: 4, goals: 1, goalField: 4 }));
    expect(hall.visible()).toEqual(["now"]);
    expect(hall.lanes()[0]?.text()).toContain("Feld 3");
    vi.advanceTimersByTime(PANEL_MS - 1);
    expect(hall.lanes()[0]?.text()).toContain("Feld 3");
  });
});

describe("hall view without groups", () => {
  it("rotates live matches and plan, with no empty table page", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot({ groups: 0 }));
    expect(hall.rotating()).toBe(true);
    expect(hall.progress()).toHaveLength(2);
    expect(hall.visible()).toEqual(["now"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["plan"]);
  });
});

describe("repeated snapshot", () => {
  it("does no layout work for a snapshot that repeats what is on screen", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    const reads = hall.reads.count;
    expect(reads).toBeGreaterThan(0);
    hall.hall.render(snapshot(), { skipIfUnchanged: true });
    expect(hall.reads.count).toBe(reads);
  });

  it("lays out again for a snapshot with a new score", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    const reads = hall.reads.count;
    hall.hall.render(snapshot({ goals: 1 }), { skipIfUnchanged: true });
    expect(hall.reads.count).toBeGreaterThan(reads);
  });

  it("lays out again for a snapshot with a renamed team", async () => {
    const hall = await openHall({ sideBySideFits: false });
    const base = snapshot();
    hall.hall.render(base);
    const reads = hall.reads.count;
    const renamed = {
      ...base,
      teams: base.teams.map((t) => (t.id === "a0" ? { ...t, name: "Renamed FC" } : t)),
    };
    hall.hall.render(renamed, { skipIfUnchanged: true });
    expect(hall.reads.count).toBeGreaterThan(reads);
  });

  it("lays out again after a resize, which repeats the snapshot", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    const reads = hall.reads.count;
    hall.hall.render(snapshot());
    expect(hall.reads.count).toBeGreaterThan(reads);
  });
});

describe("hall view that does not fit", () => {
  it("rotates live matches, tables and plan, one panel at a time", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    expect(hall.rotating()).toBe(true);
    expect(hall.visible()).toEqual(["now"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["tables"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["plan"]);
    expect(hall.drawn).toHaveLength(1);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["now"]);
  });

  it("shows one progress mark per panel and marks the one on screen", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    expect(hall.progress().map((li) => li.attrs.class)).toEqual(["on", undefined, undefined]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.progress().map((li) => li.attrs.class)).toEqual([undefined, "on", undefined]);
  });

  it("draws the progress marks again when the page count changes under the panel on screen", async () => {
    const setup: Setup = { sideBySideFits: false };
    const hall = await openHall(setup);
    hall.hall.render(snapshot({ groups: 2 }));
    expect(hall.progress()).toHaveLength(3);
    setup.tablesFit = 2;
    hall.hall.render(snapshot({ groups: 5 }));
    expect(hall.visible()).toEqual(["now"]);
    expect(hall.progress().map((li) => li.attrs.class)).toEqual([
      "on",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("splits the tables into the fewest pages that each fit", async () => {
    const hall = await openHall({ sideBySideFits: false, tablesFit: 2 });
    hall.hall.render(snapshot({ groups: 5 }));
    expect(hall.progress()).toHaveLength(5);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.page.slot("tables").find((n) => n.tag === "h3")).toHaveLength(2);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.page.slot("tables").find((n) => n.tag === "h3")).toHaveLength(2);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.page.slot("tables").find((n) => n.tag === "h3")).toHaveLength(1);
  });

  it("rotates live matches and plan when the ranking is hidden", async () => {
    const hall = await openHall({ noTables: true });
    hall.hall.render(snapshot());
    expect(hall.rotating()).toBe(true);
    expect(hall.visible()).toEqual(["now"]);
    vi.advanceTimersByTime(PANEL_MS);
    expect(hall.visible()).toEqual(["plan"]);
  });

  it("keeps the live panel on screen for a full cycle after a goal, from any panel", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    vi.advanceTimersByTime(PANEL_MS * 2);
    expect(hall.visible()).toEqual(["plan"]);
    vi.advanceTimersByTime(PANEL_MS / 2);
    hall.hall.render(snapshot({ goals: 1 }));
    expect(hall.visible()).toEqual(["now"]);
    vi.advanceTimersByTime(PANEL_MS - 1);
    expect(hall.visible()).toEqual(["now"]);
    vi.advanceTimersByTime(1);
    expect(hall.visible()).toEqual(["tables"]);
  });

  it("does not hold the panel for a new snapshot without a goal", async () => {
    const hall = await openHall({ sideBySideFits: false });
    hall.hall.render(snapshot());
    vi.advanceTimersByTime(PANEL_MS - 1);
    hall.hall.render(snapshot());
    vi.advanceTimersByTime(1);
    expect(hall.visible()).toEqual(["tables"]);
  });

  it("goes back to the side-by-side view when the content fits again", async () => {
    const setup: Setup = { sideBySideFits: false };
    const hall = await openHall(setup);
    hall.hall.render(snapshot());
    expect(hall.rotating()).toBe(true);
    setup.sideBySideFits = true;
    hall.hall.render(snapshot());
    expect(hall.rotating()).toBe(false);
    expect(hall.visible()).toEqual(["now", "tables"]);
    vi.advanceTimersByTime(PANEL_MS * 2);
    expect(hall.visible()).toEqual(["now", "tables"]);
  });
});
