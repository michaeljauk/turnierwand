import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { call, command, json, setUpCup, signInAs } from "./helpers/api";
import { adminState, helperCommand } from "./helpers/cup";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/**
 * A tournament that calls its playing areas fields reads football words (Tor, Anpfiff, Abpfiff,
 * Neunmeterschießen). One that calls them tables or courts reads neutral words (Punkt, Start,
 * Schluss, Entscheidung). An older snapshot without a word reads as a field. Each page takes the
 * words from the snapshot it draws: the server pages, the helper page, the public plan and the
 * hall TV.
 */

vi.mock("../public/js/live.js", () => ({
  connectLive: () => ({ close: () => {}, connected: true }),
}));
vi.mock("../public/js/live-pool.js", () => ({ connectShared: () => ({}) }));

/** What a tournament calls its playing areas, and the words it then reads. */
const NOUNS = [
  ["field", "football"],
  ["table", "neutral"],
  ["court", "neutral"],
  [undefined, "football"],
] as const;

const WORDS = {
  football: {
    title: "Tore eintragen",
    goal: "Tor Heim",
    start: "Anpfiff",
    finish: "Abpfiff",
    results: "Abgepfiffen",
    goals: "Tore",
  },
  neutral: {
    title: "Punkte eintragen",
    goal: "Punkt Heim",
    start: "Start",
    finish: "Schluss",
    results: "Beendet",
    goals: "Erzielt",
  },
} as const;

let cups = 0;

/** A cup with the word set, the first match on the first field live, and a public plan. */
async function cup(noun: string | undefined) {
  const { cookie } = await signInAs();
  const slug = `match-words-${++cups}`;
  const { token } = await setUpCup(cookie, slug);
  let { version } = await adminState(cookie, slug);
  const send = async (cmd: Record<string, unknown>) => {
    const res = await command(cookie, slug, { ...cmd, expectedVersion: version });
    expect(res.status).toBe(200);
    version = (await json<{ version: number }>(res)).version;
  };
  if (noun) {
    await send({
      type: "updateDetails",
      name: "Example Cup",
      date: "2027-01-09",
      venue: null,
      sponsor: null,
      hideRanking: false,
      fieldNoun: noun,
    });
  }
  await send({ type: "setVisibility", visibility: "public" });
  const { matches } = await json<{ matches: { id: string; field: number }[] }>(
    await call(`/api/v1/helper/${token}/state`),
  );
  const first = matches.find((m) => m.field === 1);
  expect((await helperCommand(token, { type: "startMatch", matchId: first?.id })).status).toBe(200);
  return { slug, token };
}

const publicSnapshot = async (slug: string, noun: string | undefined) => {
  const snapshot = await json<{ tournament: { fieldNoun?: string } }>(
    await call(`/api/v1/tournaments/${slug}`),
  );
  // A room that predates the word sends none.
  if (!noun) delete snapshot.tournament.fieldNoun;
  return snapshot;
};

type SnapshotWithTables = {
  groups: { table: { rows: object[] }; liveTable: { rows: object[] } | null }[];
};

/** The texts and the labels of a node and everything below it. */
const wordsOf = (node: FakeNode) =>
  [
    node.text(),
    ...node.find((n) => "aria-label" in n.attrs).map((n) => n.attrs["aria-label"]),
  ].join("\n");

const uiOf = () => ({ locale: "de", ui: JSON.parse(uiCatalogJson("de")) });

function stubPage(page: FakeDocument, path: string) {
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("location", { pathname: path, search: "", origin: "https://turnierwand.example" });
  vi.stubGlobal("history", { replaceState: () => {} });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  // The embed reports its height to a parent window; a page that is its own parent reports to none.
  const win: Record<string, unknown> = {
    addEventListener: () => {},
    innerWidth: 1920,
    innerHeight: 1080,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  };
  win.parent = win;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  vi.stubGlobal("fetch", () => new Promise(() => {}));
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe.each(NOUNS)("a tournament with the word %s", (noun, vocabulary) => {
  const words = WORDS[vocabulary];

  it("arrives with the helper title and intro in its words", async () => {
    const { token } = await cup(noun);
    const html = await (await call(`/h/${token}`)).text();
    expect(html).toContain(`<h1>${words.title}</h1>`);
  });

  it("arrives with the heading of the results in its words on the public plan", async () => {
    const { slug } = await cup(noun);
    const html = await (await call(`/t/${slug}`)).text();
    expect(html).toContain(`<h2 id="results-title">${words.results}</h2>`);
  });

  it("names goal, start and end on the helper page", async () => {
    const { token } = await cup(noun);
    const snapshot = await json<{ tournament: { fieldNoun?: string } }>(
      await call(`/api/v1/helper/${token}/state`),
    );
    if (!noun) delete snapshot.tournament.fieldNoun;
    const page = new FakeDocument({
      ui: uiOf(),
      data: { "turnierwand-snapshot": snapshot },
      slotChildren: { "field-filter": [Object.assign(new FakeNode("option"), { value: "" })] },
    });
    stubPage(page, `/h/${token}`);
    await import("../public/js/helper.js");
    const text = wordsOf(page.slot("matches"));
    // The live match on field 1 has goal and end; the idle field 2 offers the start.
    expect(text).toContain(words.goal);
    expect(text).toContain(words.finish);
    expect(text).toContain(words.start);
    const other = WORDS[vocabulary === "football" ? "neutral" : "football"];
    for (const word of [other.goal, other.finish, other.start]) expect(text).not.toContain(word);
  });

  /** Draws a page of the tournament from its public snapshot. */
  async function drawn(
    page: string,
    path: string,
    data: Record<string, unknown> = {},
    edit: (snapshot: SnapshotWithTables) => void = () => {},
  ) {
    const { slug } = await cup(noun);
    const snapshot = await publicSnapshot(slug, noun);
    edit(snapshot as unknown as SnapshotWithTables);
    const doc = new FakeDocument({
      ui: uiOf(),
      data: { "turnierwand-snapshot": snapshot, ...data },
    });
    const select = () => Object.assign(new FakeNode("select"), { value: "" });
    doc.slot("filters").elements = { group: select(), team: select() };
    for (const control of Object.values(doc.slot("filters").elements)) {
      control.append(new FakeNode("option"));
    }
    // Everything fits on one screen: the hall shows live matches and tables side by side.
    for (const kind of ["now", "tables"]) {
      const panel = doc.slot(`panel-${kind}`);
      Object.defineProperty(panel, "clientHeight", { value: 100 });
      Object.defineProperty(panel, "scrollHeight", { value: 100 });
    }
    doc.slot("qr").dataset.url = "https://hall.example/t/example-cup";
    stubPage(doc, `/t/${slug}${path}`);
    await import(`../public/js/${page}.js`);
    return doc;
  }

  /** The column heads of the group tables in a slot. */
  const heads = (node: FakeNode) =>
    node.find((n) => n.tag === "th" && n.attrs.scope === "col").map((n) => n.text());

  const expectGoalsHead = (columns: string[]) => {
    expect(columns).toContain(words.goals);
    expect(columns).not.toContain(WORDS[vocabulary === "football" ? "neutral" : "football"].goals);
    // The match points keep their short form in both vocabularies.
    expect(columns).toContain("Pkt");
  };

  it("names the goals in the head of the group tables of the public plan", async () => {
    expectGoalsHead(heads((await drawn("public", "")).slot("tables")));
  });

  it("names the goals in the head of the group tables of the hall TV", async () => {
    expectGoalsHead(heads((await drawn("tv", "/tv")).slot("tables")));
  });

  it("names the goals in the head of the group tables of the print view", async () => {
    expectGoalsHead(heads((await drawn("print", "/print")).slot("tables")));
  });

  it("names the goals in the head of the group tables of the embed", async () => {
    const page = await drawn("embed", "/embed", {
      "turnierwand-page": { view: "table", group: "" },
    });
    expectGoalsHead(heads(page.slot("embed")));
  });

  /** How a tie that a criterion decided reads in the table of the public plan and of the hall TV. */
  const CRITERIA = {
    football: {
      goalsFor: "entschieden durch Erzielte Tore",
      goalDifference: "entschieden durch Tordifferenz",
      penalties: "entschieden durch Neunmeterschießen im Spiel",
      shootout: "entschieden durch Neunmeterschießen nach der Gruppe",
    },
    neutral: {
      goalsFor: "Kriterium: Erzielte Punkte",
      goalDifference: "Kriterium: Differenz (erzielt)",
      penalties: "Kriterium: Entscheidung im Spiel",
      shootout: "Kriterium: Entscheidung nach der Gruppe",
    },
  } as const;

  const tieCases = Object.keys(CRITERIA.football).flatMap((key) => [
    [key, "public", ""],
    [key, "tv", "/tv"],
  ]);

  it.each(tieCases)(
    "names the criterion %s of a tie in its words on the %s page",
    async (key, page, path) => {
      const decidedBy = (snapshot: SnapshotWithTables) => {
        for (const group of snapshot.groups) {
          for (const row of [...group.table.rows, ...(group.liveTable?.rows ?? [])]) {
            Object.assign(row, { decidedBy: key });
          }
        }
      };
      const doc = await drawn(page as string, path as string, {}, decidedBy);
      const hints = doc
        .slot("tables")
        .find((n) => n.classList.contains("row-hint"))
        .map((n) => n.text());
      expect(hints).toContain(CRITERIA[vocabulary][key as keyof typeof CRITERIA.football]);
    },
  );
});
