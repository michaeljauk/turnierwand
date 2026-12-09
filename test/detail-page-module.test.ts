import { afterEach, describe, expect, it, vi } from "vitest";
import { uiCatalogJson } from "../src/i18n";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/**
 * The organiser page module against a small fake page with the network in the test's hands.
 * Each test drives the page like a person and reads what it drew.
 */

const live = vi.hoisted(() => ({}) as { onSnapshot?: (snapshot: unknown) => void });
vi.mock("../public/js/live.js", () => ({
  connectLive: (options: { onSnapshot: (snapshot: unknown) => void }) => {
    live.onSnapshot = options.onSnapshot;
    return live;
  },
}));

// Page changes without reload are not under test here, and nav.js reads browser classes that the
// fake page does not have.
vi.mock("../public/js/nav.js", () => ({ navigate: vi.fn() }));

const vitals = vi.hoisted(() => ({ start: vi.fn(), ready: vi.fn() }));
vi.mock("../public/js/vitals.js", () => ({
  markRouteStart: vitals.start,
  markDataReady: vitals.ready,
}));

const SLUG = "cup";

/** One entry of the audit log, so that the audit step has something to show. */
const AUDIT_ENTRY = {
  seq: 1,
  at: "2027-01-09T09:00:00Z",
  actor: { kind: "admin" },
  type: "setVisibility",
  subject: null,
  command: { type: "setVisibility", visibility: "public" },
  after: {},
};

interface HelperLink {
  id: string;
  label: string;
  createdAt: string;
  revokedAt: string | null;
}

function snapshotOf(teams: number) {
  const list = Array.from({ length: teams }, (_, i) => ({
    id: `t${i + 1}`,
    name: `FC Team ${i + 1}`,
  }));
  return {
    version: 10,
    updatedAt: "2027-01-09T09:00:00Z",
    tournament: {
      slug: SLUG,
      name: "FC Example Cup",
      date: "2027-01-09",
      venue: null,
      timezone: "Europe/Vienna",
      sponsor: null,
      hideRanking: false,
    },
    teams: list,
    stages: [],
    groups: [],
    matches: [],
    visibility: "draft",
    state: {
      teams: list,
      stages: [],
      groups: [],
      matches: [],
      settings: {
        points: { win: 3, draw: 1, loss: 0 },
        tiebreakOrder: ["points", "goalDifference", "lots"],
        timezone: "Europe/Vienna",
        startAt: "2027-01-09T09:00",
      },
    },
    issues: [],
    conflicts: [],
    helperLinks: [] as HelperLink[],
    publishMissing: [],
  };
}

/**
 * A public tournament on its day: four teams in one group on two fields, match 1 played,
 * match 2 running at 1:0 on field 2, match 3 next on the free field 1, match 4 waits behind match 2.
 */
function daySnapshot() {
  const base = snapshotOf(4);
  const team = (n: number) => ({ kind: "team", teamId: `t${n}` });
  const match = (number: number, status: string, home: number, away: number) => ({
    id: `m${number}`,
    number,
    stageId: "groups",
    groupId: "ga",
    round: 1,
    field: 2 - (number % 2),
    scheduledAt: `2027-01-09T${number <= 2 ? "09:00" : "09:15"}`,
    status,
    home: team(home),
    away: team(away),
    score: status === "scheduled" ? null : { home: status === "final" ? 2 : 1, away: 0 },
    penalties: null,
    needsPenalties: false,
    decides: null,
  });
  const matches = [
    match(1, "final", 1, 2),
    match(2, "live", 3, 4),
    match(3, "scheduled", 1, 3),
    match(4, "scheduled", 2, 4),
  ];
  const group = { id: "ga", name: "Gruppe A", table: { rows: [] }, shootout: null };
  return {
    ...base,
    visibility: "public",
    groups: [group],
    matches,
    state: { ...base.state, groups: [group], matches },
  };
}

class FakeFormData {
  private readonly values = new Map<string, string>();
  constructor(form: FakeNode) {
    for (const node of form.find((n) => n.attrs.name !== undefined)) {
      const name = node.attrs.name as string;
      if (node.attrs.type === "checkbox") {
        if (node.checked) this.values.set(name, "on");
      } else this.values.set(name, node.value);
    }
  }
  get(name: string): string | null {
    return this.values.get(name) ?? null;
  }
}

/** The id that the fake room gives to a helper link that the page creates. */
const FRESH_LINK_ID = "link-fresh";

type Sent = Record<string, unknown> & { type: string };

async function openAdmin(options: {
  step?: string;
  match?: string;
  teams?: number;
  day?: boolean;
  /** What the audit log answers; one entry when absent. */
  auditEntries?: unknown[];
  /** Changes the day snapshot before the page opens, for example to make the tournament a draft. */
  change?: (snapshot: ReturnType<typeof daySnapshot>) => void;
}) {
  vi.resetModules();
  let version = 10;
  const sent: Sent[] = [];
  const snapshot = options.day ? daySnapshot() : snapshotOf(options.teams ?? 0);
  if (options.day) options.change?.(snapshot as ReturnType<typeof daySnapshot>);
  FakeNode.focused = null;
  const requests: string[] = [];
  const server = {
    beforeAnswer: undefined as (() => void) | undefined,
    /** What the room holds now: the opening snapshot until a test changes it. */
    current: snapshot as ReturnType<typeof daySnapshot>,
    withoutSnapshot: false,
  };
  vi.stubGlobal("fetch", async (path: string, init: { body?: string }) => {
    requests.push(path);
    const reply = (status: number, body: unknown) => ({ status, json: async () => body });
    if (path.includes("/commands")) {
      sent.push(JSON.parse(init.body ?? "{}") as Sent);
      version += 1;
      server.beforeAnswer?.();
      const answer: Record<string, unknown> = { ok: true, version };
      if (sent.at(-1)?.type === "rotateHelperLink") {
        answer.data = { linkId: FRESH_LINK_ID, token: "fresh-token" };
      }
      // Like the real route: the answer carries the admin snapshot when the page asks for it.
      if (path.includes("include=adminSnapshot") && !server.withoutSnapshot) {
        answer.adminSnapshot = { ...server.current, version };
      }
      return reply(200, answer);
    }
    if (path.includes("/audit")) {
      return reply(200, { entries: options.auditEntries ?? [AUDIT_ENTRY] });
    }
    return reply(200, { ...server.current, version });
  });
  const page = new FakeDocument({
    ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
    data: {
      "turnierwand-snapshot": snapshot,
      "turnierwand-page": { slug: SLUG, role: "admin" },
    },
  });
  const search = new URLSearchParams();
  if (options.step) search.set("step", options.step);
  if (options.match) search.set("match", options.match);
  const pushed: string[] = [];
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("Element", FakeNode);
  vi.stubGlobal("HTMLElement", FakeNode);
  vi.stubGlobal("FormData", FakeFormData);
  // The organiser bar, which the palette needs to act on this page.
  const bar = new FakeNode("header");
  bar.setAttribute("class", "topbar");
  bar.setAttribute("data-role", "admin");
  page.body.append(bar);
  const where = { pathname: `/admin/t/${SLUG}`, search: `?${search.toString()}` };
  const listeners: Record<string, () => void> = {};
  vi.stubGlobal("location", where);
  vi.stubGlobal("history", {
    pushState: (_: unknown, __: string, url: string) => pushed.push(url),
  });
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: () => void) => {
      listeners[type] = listener;
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (listeners[type] === listener) delete listeners[type];
    },
  });
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("document", page);
  await import("../public/js/admin.js");
  const step = page.slot("step");
  const nav = page.slot("detail-nav");
  const linkIn = (root: FakeNode, text: string) =>
    root.find((n) => n.tag === "a" && n.text() === text)[0];
  return {
    sent,
    pushed,
    requests,
    document: page,
    step,
    nav,
    status: page.slot("visibility"),
    notice: page.slot("notice"),
    linkIn,
    focused: () => FakeNode.focused,
    /** Runs while a command is on its way: the room sends its frames before it answers. */
    duringCommand: (run: () => void) => {
      server.beforeAnswer = run;
    },
    /** A change from another device: the next version of the snapshot, edited by the test. */
    liveChange: (edit: (next: ReturnType<typeof daySnapshot>) => void) => {
      const next = structuredClone(snapshot) as ReturnType<typeof daySnapshot>;
      next.version += 1;
      edit(next);
      server.current = next;
      live.onSnapshot?.(next);
    },
    /** The room changes without a frame: the next answer and the next reload show it. */
    changeOnServer: (edit: (next: ReturnType<typeof daySnapshot>) => void) => {
      const next = structuredClone(snapshot) as ReturnType<typeof daySnapshot>;
      edit(next);
      server.current = next;
    },
    /** The next answers carry no snapshot: the page reloads the state. */
    answerWithoutSnapshot: () => {
      server.withoutSnapshot = true;
    },
    /** nav.js leaves the page for the next one without a reload. */
    leave: async () => (await import("../public/js/page.js")).leave(),
    /** The browser's back or forward button: the address changes, then popstate fires. */
    goToAddress: (query: string) => {
      where.search = query;
      listeners.popstate?.();
    },
  };
}

type Page = Awaited<ReturnType<typeof openAdmin>>;
type Day = ReturnType<typeof daySnapshot>;

const rowOf = (page: Page, id: string) =>
  page.step.find((n) => n.tag === "tr" && n.attrs["data-match"] === id)[0];

function scoreField(page: Page, id: string, name: string): FakeNode {
  const field = rowOf(page, id)?.find((n) => n.attrs.name === name)[0];
  if (!field) throw new Error(`no field ${name} in ${id}`);
  return field;
}

const buttonIn = (page: Page, id: string, label: string) =>
  rowOf(page, id)?.find((n) => n.tag === "button" && n.text() === label)[0];

/** Another device starts match 4. */
const startMatchFour = (next: Day) => {
  next.matches[3] = { ...next.matches[3], status: "live", score: { home: 1, away: 0 } } as never;
};

/** Another device records the away goal of the running match 2: 1:0 becomes 1:1. */
const awayGoalInMatchTwo = (next: Day) => {
  next.matches[1] = { ...next.matches[1], score: { home: 1, away: 1 } } as never;
};

/**
 * Puts the matches of the day snapshot on these fields. Entries after the fourth add matches
 * that wait on their field, so that a field has more than one match to wait for.
 */
const onFields = (fields: number[]) => (snapshot: Day) => {
  snapshot.matches.forEach((m, i) => {
    (m as { field: number }).field = fields[i] as number;
  });
  for (const [i, field] of fields.slice(4).entries()) {
    const number = 5 + i;
    snapshot.matches.push({
      ...snapshot.matches[3],
      id: `m${number}`,
      number,
      field,
      scheduledAt: "2027-01-09T09:30",
    } as never);
  }
};

/** The group stage that the schedule step lists the matches under. */
const withGroupStage = (snapshot: Day) => {
  snapshot.state.stages = [
    { id: "groups", kind: "group", order: 1, matchMinutes: 10, pauseMinutes: 2, fields: 2 },
  ] as never;
};

const makeDraft = (snapshot: Day) => {
  snapshot.visibility = "draft";
};

afterEach(() => {
  vitals.start.mockClear();
  vitals.ready.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("settings step", () => {
  it("shows the tournament state as one badge without the date", async () => {
    const page = await openAdmin({ step: "settings" });
    expect(page.status.text()).toBe("Entwurf, noch nicht öffentlich");
  });

  it("folds the rarely changed settings into a plain fold, not a box in the card", async () => {
    const page = await openAdmin({ step: "settings" });
    const fold = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    expect(fold).toHaveLength(1);
    expect(fold[0]?.text()).toContain("Mehr Einstellungen");
  });

  it("moves a criterion through its row menu and leaves impossible moves out", async () => {
    const page = await openAdmin({ step: "settings" });
    const menuItems = (id: string) =>
      page.step
        .find((n) => n.attrs["data-criterion"] === id)[0]
        ?.find((n) => n.attrs.class === "row-menu-item")
        .map((n) => n.text());
    expect(menuItems("points")).toEqual(["Nach unten", "Entfernen"]);
    const down = page.step
      .find((n) => n.attrs["data-criterion"] === "points")[0]
      ?.find((n) => n.text() === "Nach unten")[0];
    await down?.fire("click");
    const order = page.step
      .find((n) => n.attrs["data-criterion"] !== undefined)
      .map((n) => n.attrs["data-criterion"]);
    expect(order).toEqual(["goalDifference", "points", "lots"]);
  });
});

describe("overview first", () => {
  it("opens on the overview with the next step as the main action", async () => {
    const page = await openAdmin({});
    expect(page.step.text()).toContain("Als Nächstes");
    expect(page.step.text()).toContain("Teams eintragen");
    expect(page.nav.children).toHaveLength(0);
  });

  it("names the share step Teilen and its active links", async () => {
    const page = await openAdmin({});
    const share = page.linkIn(page.step, "Teilen");
    expect(share?.attrs["data-step"]).toBe("helpers");
    expect(page.step.text()).toContain("Links aktiv: 0");
    expect(page.step.text()).not.toContain("Helferlinks");
  });

  it("opens the share step under its new name, headed Teilen", async () => {
    const page = await openAdmin({ step: "share" });
    expect(page.step.find((n) => n.tag === "h2")[0]?.text()).toBe("Teilen");
    expect(page.linkIn(page.nav, "Übersicht")).toBeDefined();
  });

  it("opens a step from the overview and offers the way back", async () => {
    const page = await openAdmin({});
    const action = page.step.find((n) => n.tag === "a" && n.text() === "Teams eintragen")[0];
    await action?.fire("click");
    expect(page.pushed.at(-1)).toBe("/admin/t/cup?step=teams");
    expect(page.step.text()).toContain("Teams");
    expect(page.linkIn(page.nav, "Übersicht")?.attrs.href).toBe("/admin/t/cup");
  });
});

describe("overview on the tournament day", () => {
  it("leads with the running match and the next one on the free field, each a link to its result entry", async () => {
    const page = await openAdmin({ day: true });
    const links = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] !== undefined);
    expect(links.map((a) => a.attrs.href)).toEqual([
      "/admin/t/cup?step=results&match=m2",
      "/admin/t/cup?step=results&match=m3",
    ]);
    expect(links[0]?.text()).toContain("FC Team 31:0FC Team 4");
    expect(page.linkIn(page.step, "Ergebnisse eintragen")).toBeUndefined();
  });

  it("opens the result entry of the tapped match: its row marked and its score field focused", async () => {
    const page = await openAdmin({ day: true });
    const running = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] === "m2")[0];
    await running?.fire("click");
    expect(page.pushed.at(-1)).toBe("/admin/t/cup?step=results&match=m2");
    const row = page.step.find((n) => n.tag === "tr" && n.attrs["data-match"] === "m2")[0];
    expect(row?.attrs.class).toBe("live focus");
    expect(page.focused()?.attrs.name).toBe("s-home");
    expect(page.focused()?.parent?.parent?.parent).toBe(row);
  });

  it("opens the results on the match of the address", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    expect(page.focused()?.attrs.name).toBe("s-home");
  });

  it("keeps a running match of a draft tournament and offers publishing next to it", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        snapshot.visibility = "draft";
      },
    });
    const matchLinks = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] !== undefined);
    expect(matchLinks.map((a) => a.attrs["data-match"])).toEqual(["m2", "m3"]);
    const publish = page.step.find((n) => n.tag === "a" && n.attrs["data-step"] === "publish")[0];
    expect(publish?.text()).toContain("Veröffentlichen");
    expect(publish?.classes()).toContain("next-match");
    expect(publish?.classes()).not.toContain("next-decision");
    await publish?.fire("click");
    expect(page.pushed.at(-1)).toBe("/admin/t/cup?step=publish");
  });

  const queuedRows = (page: Page) => page.step.find((n) => n.attrs.class === "next-queued");

  it("lists the match behind a running match as a Danach row without a link, before the next match to start", async () => {
    const page = await openAdmin({ day: true });
    const rows = queuedRows(page);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text()).toContain("Danach");
    expect(rows[0]?.text()).toContain("FC Team 2");
    expect(rows[0]?.find((n) => n.tag === "a")).toHaveLength(0);
    const order = page.step
      .find((n) => n.attrs["data-match"] !== undefined || n.attrs.class === "next-queued")
      .map((n) => n.attrs["data-match"] ?? "queued");
    expect(order).toEqual(["m2", "queued", "m3"]);
  });

  it("reads as one queue with one field: the running match, two Danach rows, no field label", async () => {
    const page = await openAdmin({ day: true, change: onFields([1, 1, 1, 1, 1, 1]) });
    expect(queuedRows(page).map((row) => row.text())).toEqual([
      expect.stringContaining("FC Team 1"),
      expect.stringContaining("FC Team 2"),
    ]);
    expect(queuedRows(page).every((row) => row.text().includes("Danach"))).toBe(true);
    const links = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] !== undefined);
    expect(links.map((a) => a.attrs["data-match"])).toEqual(["m2"]);
    expect(page.step.text()).not.toContain("Feld");
  });

  it("lists the next match of a free field with its Danach row, also when nothing is live", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        onFields([1, 1, 1, 1, 1, 1])(snapshot);
        snapshot.matches[1] = { ...snapshot.matches[1], status: "scheduled" } as never;
      },
    });
    const order = page.step
      .find((n) => n.attrs["data-match"] !== undefined || n.attrs.class === "next-queued")
      .map((n) => n.attrs["data-match"] ?? `queued ${/Spiel (\d+)/.exec(n.text())?.[1]}`);
    expect(order).toEqual(["m2", "queued 3", "queued 4"]);
    expect(queuedRows(page).every((row) => row.text().includes("Danach"))).toBe(true);
    expect(page.step.text()).not.toContain("Feld");
  });

  it("queues one match behind each running match of three fields, and names the field", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        onFields([1, 2, 3, 2, 3, 3])(snapshot);
        snapshot.matches[2] = {
          ...snapshot.matches[2],
          status: "live",
          score: { home: 0, away: 0 },
        } as never;
      },
    });
    const sequence = page.step
      .find((n) => n.attrs["data-match"] !== undefined || n.attrs.class === "next-queued")
      .map((n) => n.attrs["data-match"] ?? `queued ${/Spiel (\d+)/.exec(n.text())?.[1]}`);
    expect(sequence).toEqual(["m2", "queued 4", "m3", "queued 5"]);
    expect(queuedRows(page)[0]?.text()).toContain("Feld 2");
    expect(queuedRows(page)[1]?.text()).toContain("Feld 3");
    expect(queuedRows(page)).toHaveLength(2);
  });

  it("shows a match whose teams are not decided as waiting, without a link", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        snapshot.matches[2] = { ...snapshot.matches[2], home: { kind: "matchWinner" } } as never;
      },
    });
    const links = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] !== undefined);
    expect(links.map((a) => a.attrs["data-match"])).toEqual(["m2"]);
    const [waiting] = page.step.find((n) => n.attrs.class === "next-waiting");
    expect(waiting?.text()).toContain("Wartet auf die Teams");
    expect(waiting?.find((n) => n.tag === "a")).toHaveLength(0);
  });

  it("puts the focus on the step when the match of the address cannot start yet", async () => {
    const page = await openAdmin({
      day: true,
      step: "results",
      match: "m3",
      change: (snapshot) => {
        snapshot.matches[2] = { ...snapshot.matches[2], home: { kind: "matchWinner" } } as never;
      },
    });
    expect(page.focused()).toBe(page.step);
  });

  it("opens the match that the browser's back button returns to: row marked and control focused", async () => {
    const page = await openAdmin({ day: true });
    page.goToAddress("?step=results&match=m3");
    const row = page.step.find((n) => n.tag === "tr" && n.attrs["data-match"] === "m3")[0];
    expect(row?.attrs.class).toBe("scheduled focus");
    expect(page.focused()?.text()).toBe("Anpfiff");
    expect(page.focused()?.parent?.parent).toBe(row);
  });

  it("does not draw into the next page when the back button fires after the page was left", async () => {
    const page = await openAdmin({ day: true });
    const shown = page.step.text();
    await page.leave();
    page.goToAddress("?step=results&match=m3");
    expect(page.step.text()).toBe(shown);
    expect(page.focused()).toBeNull();
  });

  it("finds the row of a match id with a quote in it", async () => {
    const id = 'm"3';
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        snapshot.matches[2] = { ...snapshot.matches[2], id } as never;
      },
    });
    const link = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] === id)[0];
    await link?.fire("click");
    const row = page.step.find((n) => n.tag === "tr" && n.attrs["data-match"] === id)[0];
    expect(page.focused()?.text()).toBe("Anpfiff");
    expect(page.focused()?.parent?.parent).toBe(row);
  });

  it("keeps a typed score and the focus in a match that another device did not change", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    const home = scoreField(page, "m2", "s-home");
    home.type("3");
    home.focus();
    page.liveChange(startMatchFour);
    expect(rowOf(page, "m4")?.attrs.class).toBe("live");
    const fresh = scoreField(page, "m2", "s-home");
    expect(fresh).not.toBe(home);
    expect(fresh.value).toBe("3");
    expect(page.focused()).toBe(fresh);
  });

  it("keeps a typed score in a row that does not have the focus", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("3");
    FakeNode.focused = null;
    page.liveChange(startMatchFour);
    expect(scoreField(page, "m2", "s-home").value).toBe("3");
  });

  it("puts the focus back on a row that holds the focus and nothing typed", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    const home = scoreField(page, "m2", "s-home");
    home.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(scoreField(page, "m2", "s-home"));
    expect(page.focused()).not.toBe(home);
  });

  it("shows the helper's goal in the row that has the focus", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").focus();
    page.liveChange(awayGoalInMatchTwo);
    expect(scoreField(page, "m2", "s-away").value).toBe("1");
    expect(page.focused()).toBe(scoreField(page, "m2", "s-home"));
  });

  it("sends the score that is shown after the helper's goal, not the score from before", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").focus();
    page.liveChange(awayGoalInMatchTwo);
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.sent.at(-1)).toMatchObject({
      type: "setScore",
      matchId: "m2",
      score: { home: 1, away: 1 },
    });
  });

  it("shows a match that finished on another device as final and drops a typed score with a notice", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    const home = scoreField(page, "m2", "s-home");
    home.type("3");
    home.focus();
    page.liveChange((next) => {
      next.matches[1] = {
        ...next.matches[1],
        status: "final",
        score: { home: 2, away: 1 },
      } as never;
    });
    const row = rowOf(page, "m2");
    expect(row?.attrs.class).toBe("final focus");
    expect(scoreField(page, "m2", "s-home").value).toBe("2");
    expect(buttonIn(page, "m2", "Abpfiff")).toBeUndefined();
    const notice = page.notice;
    expect(notice.hidden).toBe(false);
    expect(notice.text()).toBe("Spiel 2 wurde geändert. Deine Eingabe dort wurde zurückgesetzt.");
  });

  it("shows no notice for the organiser's own save that comes back before the answer", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("3");
    page.duringCommand(() => {
      page.liveChange((next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 3, away: 0 } } as never;
      });
      expect(page.notice.hidden).toBe(true);
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.sent.at(-1)).toMatchObject({ type: "setScore", score: { home: 3, away: 0 } });
    expect(page.notice.text()).toBe("Gespeichert.");
  });

  it("tells a typed score that another device replaced while its typed half happens to match", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("2");
    page.liveChange((next) => {
      next.matches[1] = { ...next.matches[1], score: { home: 2, away: 1 } } as never;
    });
    expect(page.notice.hidden).toBe(false);
    expect(page.notice.text()).toBe(
      "Spiel 2 wurde geändert. Deine Eingabe dort wurde zurückgesetzt.",
    );
  });

  it("shows no notice for the own save of a score typed with a leading zero", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("03");
    page.duringCommand(() => {
      page.liveChange((next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 3, away: 0 } } as never;
      });
      expect(page.notice.hidden).toBe(true);
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.notice.text()).toBe("Gespeichert.");
  });

  it("names the matches of several dropped entries in the plural", async () => {
    const page = await openAdmin({ day: true, step: "results", change: startMatchFour });
    scoreField(page, "m2", "s-home").type("5");
    scoreField(page, "m4", "s-home").type("6");
    page.liveChange((next) => {
      for (const index of [1, 3]) {
        next.matches[index] = {
          ...next.matches[index],
          status: "final",
          score: { home: 2, away: 1 },
        } as never;
      }
    });
    expect(page.notice.text()).toBe(
      "Spiele 2 und 4 wurden geändert. Deine Eingaben dort wurden zurückgesetzt.",
    );
  });

  it("tells a typed shoot-out result that vanished with the shoot-out field", async () => {
    const withShootouts = (snapshot: Day) => {
      snapshot.matches[1] = { ...snapshot.matches[1], score: { home: 1, away: 1 } } as never;
      snapshot.state.settings.tiebreakOrder = ["points", "penalties", "lots"];
    };
    const page = await openAdmin({
      day: true,
      step: "results",
      match: "m2",
      change: withShootouts,
    });
    scoreField(page, "m2", "p-home").type("4");
    page.liveChange((next) => {
      next.state.settings.tiebreakOrder = ["points", "goalDifference", "lots"];
    });
    expect(rowOf(page, "m2")?.find((n) => n.attrs.name === "p-home")).toHaveLength(0);
    expect(page.notice.text()).toBe(
      "Spiel 2 wurde geändert. Deine Eingabe dort wurde zurückgesetzt.",
    );
  });

  it("shows no notice when nothing typed was dropped", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").focus();
    page.liveChange(awayGoalInMatchTwo);
    expect(page.notice.hidden).toBe(true);
  });

  it("keeps the focus on a next-match link of the overview when another device changes a match", async () => {
    const page = await openAdmin({ day: true });
    const linkTo = (id: string) =>
      page.step.find((n) => n.tag === "a" && n.attrs["data-match"] === id)[0];
    linkTo("m3")?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(linkTo("m3"));
    expect(page.focused()?.attrs["data-match"]).toBe("m3");
  });

  it("keeps the focus on the publish link of the overview when another device changes a match", async () => {
    const page = await openAdmin({ day: true, change: makeDraft });
    const publishLink = () =>
      page.step.find((n) => n.tag === "a" && n.attrs["data-step"] === "publish")[0];
    const before = publishLink();
    before?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(publishLink());
    expect(page.focused()).not.toBe(before);
  });

  it("keeps the focus on a decision link of the overview when another device changes a match", async () => {
    const needsLots = (snapshot: ReturnType<typeof daySnapshot>) => {
      const group = snapshot.groups[0] as { table: { rows: unknown[] } };
      group.table.rows = [{ needsDecider: "lots" }];
    };
    const page = await openAdmin({ day: true, change: needsLots });
    const decisionLink = () =>
      page.step.find((n) => n.tag === "a" && n.attrs["data-step"] === "decisions")[0];
    const before = decisionLink();
    before?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(decisionLink());
    expect(page.focused()).not.toBe(before);
  });

  it("keeps the focus on the second of two links that lead to the same step", async () => {
    const page = await openAdmin({ day: true });
    const toResults = () =>
      page.step.find(
        (n) => n.tag === "a" && n.attrs["data-step"] === "results" && !n.attrs["data-match"],
      );
    const [first, second] = toResults();
    expect(first?.attrs["data-place"]).not.toBe(second?.attrs["data-place"]);
    second?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(toResults()[1]);
  });

  it("keeps the focus on the decision row of the second group", async () => {
    const needsLots = (snapshot: Day) => {
      const first = snapshot.groups[0] as { id: string; table: { rows: unknown[] } };
      first.table.rows = [{ needsDecider: "lots" }];
      snapshot.groups.push({ ...structuredClone(first), id: "gb", name: "Gruppe B" } as never);
    };
    const page = await openAdmin({ day: true, change: needsLots });
    const decisionLinks = () =>
      page.step.find(
        (n) =>
          n.tag === "a" &&
          n.attrs["data-step"] === "decisions" &&
          n.classes().includes("next-decision"),
      );
    expect(decisionLinks()).toHaveLength(2);
    decisionLinks()[1]?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(decisionLinks()[1]);
  });

  it("leaves the focus alone in a step that is not the overview", async () => {
    const page = await openAdmin({ day: true, step: "publish" });
    const makeDraft = page.step.find((n) => n.tag === "button")[0];
    makeDraft?.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(makeDraft);
  });

  it("leaves the focus alone when it is on a link outside the list that shares a link's name", async () => {
    const page = await openAdmin({ day: true });
    const outside = new FakeNode("a");
    outside.setAttribute("data-step", "results");
    outside.setAttribute("data-place", "all");
    outside.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(outside);
  });

  it("opens a scheduled match on its kick-off button", async () => {
    const page = await openAdmin({ day: true });
    const next = page.step.find((n) => n.tag === "a" && n.attrs["data-match"] === "m3")[0];
    await next?.fire("click");
    expect(page.focused()?.text()).toBe("Anpfiff");
  });
});

const auditLink = (page: Page) =>
  page.step.find((n) => n.tag === "a" && n.attrs["data-step"] === "audit")[0] as FakeNode;

const auditRequests = (page: Page) => page.requests.filter((path) => path.includes("/audit"));

const reloads = (page: Page) => page.requests.filter((path) => path.endsWith("/state"));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("final round that is played as a follow-up group", () => {
  /** One group of four teams in the group stage, and the final as a group of its own. */
  const withFollowUpFinal = (snapshot: Day) => {
    withGroupStage(snapshot);
    snapshot.state.stages.push({
      id: "final",
      kind: "group",
      order: 2,
      matchMinutes: 10,
      pauseMinutes: 2,
      fields: 1,
    } as never);
    snapshot.state.groups = [
      { ...snapshot.state.groups[0], stageId: "groups" },
      { ...snapshot.state.groups[0], id: "gf", name: "Finale", stageId: "final" },
    ] as never;
    snapshot.matches.push({
      ...snapshot.matches[3],
      id: "m5",
      number: 5,
      stageId: "final",
      groupId: "gf",
    } as never);
  };

  const lineOf = (page: Page, label: string) =>
    page.step.find((n) => n.tag === "li" && n.find((a) => a.text() === label).length > 0)[0];

  it("counts one group and a final round that is set up", async () => {
    const page = await openAdmin({ day: true, change: withFollowUpFinal });
    expect(lineOf(page, "Gruppen")?.text()).toContain("1 Gruppe");
    const finals = lineOf(page, "Finalrunde");
    expect(finals?.text()).not.toContain("optional");
    expect(finals?.attrs.class).toContain("done");
  });

  it("names one match of the final round in the singular", async () => {
    const page = await openAdmin({ day: true, change: withFollowUpFinal });
    expect(lineOf(page, "Finalrunde")?.text()).toContain("1 Spiel");
    expect(lineOf(page, "Finalrunde")?.text()).not.toContain("1 Spiele");
  });

  it("names two matches of the final round in the plural", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        withFollowUpFinal(snapshot);
        snapshot.matches.push({ ...snapshot.matches[4], id: "m6", number: 6 } as never);
      },
    });
    expect(lineOf(page, "Finalrunde")?.text()).toContain("2 Spiele");
  });

  it("names one scheduled match in the singular", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        snapshot.matches.length = 1;
      },
    });
    expect(lineOf(page, "Spielplan")?.text()).toContain("1 Spiel");
    expect(lineOf(page, "Spielplan")?.text()).not.toContain("1 Spiele");
  });

  it("names one team in the singular on the overview and on the teams step", async () => {
    const overview = await openAdmin({ teams: 1 });
    expect(lineOf(overview, "Teams")?.text()).toContain("1 Team");
    expect(lineOf(overview, "Teams")?.text()).not.toContain("1 Teams");
    const teams = await openAdmin({ step: "teams", teams: 1 });
    expect(teams.step.text()).toContain("1 Team");
    expect(teams.step.text()).not.toContain("1 Teams");
  });

  it("counts the played matches of a one-match tournament in the singular", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        snapshot.matches.length = 1;
      },
    });
    expect(lineOf(page, "Ergebnisse")?.text()).toContain("1 von 1 Spiel gespielt");
  });

  it("counts the played matches of several matches in the plural", async () => {
    const page = await openAdmin({ day: true });
    expect(lineOf(page, "Ergebnisse")?.text()).toContain("von 4 Spielen gespielt");
  });

  it("names one match of the current final round in the singular on the finals step", async () => {
    const page = await openAdmin({ day: true, step: "finals", change: withFollowUpFinal });
    expect(page.step.text()).toContain("Aktuelle Finalrunde: 1 Spiel.");
  });

  it("names two matches of the current final round in the plural on the finals step", async () => {
    const page = await openAdmin({
      day: true,
      step: "finals",
      change: (snapshot) => {
        withFollowUpFinal(snapshot);
        snapshot.matches.push({ ...snapshot.matches[4], id: "m6", number: 6 } as never);
      },
    });
    expect(page.step.text()).toContain("Aktuelle Finalrunde: 2 Spiele.");
  });

  it("still counts every group of a tournament without a later stage", async () => {
    const page = await openAdmin({
      day: true,
      change: (snapshot) => {
        withGroupStage(snapshot);
        snapshot.state.groups = [
          { ...snapshot.state.groups[0], stageId: "groups" },
          { ...snapshot.state.groups[0], id: "gb", name: "Gruppe B", stageId: "groups" },
        ] as never;
      },
    });
    expect(lineOf(page, "Gruppen")?.text()).toContain("2 Gruppen");
    expect(lineOf(page, "Finalrunde")?.text()).toContain("optional");
  });
});

describe("schedule step", () => {
  const headers = (page: Page) =>
    page.step.find((n) => n.tag === "th" && !n.hidden).map((n) => n.text());
  const hiddenCells = (page: Page) =>
    page.step.find((n) => (n.tag === "th" || n.tag === "td") && n.hidden);

  it("shows no field column with one field", async () => {
    const page = await openAdmin({
      day: true,
      step: "schedule",
      change: (snapshot) => {
        withGroupStage(snapshot);
        onFields([1, 1, 1, 1])(snapshot);
      },
    });
    expect(headers(page)).not.toContain("Feld");
    expect(hiddenCells(page)).toHaveLength(5);
  });

  it("shows the field column with several fields", async () => {
    const page = await openAdmin({ day: true, step: "schedule", change: withGroupStage });
    expect(headers(page)).toContain("Feld");
    expect(hiddenCells(page)).toHaveLength(0);
  });
});

describe("helper links step", () => {
  const fieldSelect = (page: Page) => page.step.find((n) => n.tag === "select");

  it("offers the choice of a field and names a field in its example with several fields", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    expect(fieldSelect(page)).toHaveLength(1);
    expect(page.step.text()).toContain("Gilt für");
    expect(page.step.text()).toContain("Bezeichnung (z. B. Feld 1)");
    expect(page.step.text()).toContain("Erstelle oben einen Link pro Feld.");
  });

  it("asks for a name only, with one field", async () => {
    const page = await openAdmin({
      day: true,
      step: "helpers",
      change: onFields([1, 1, 1, 1]),
    });
    expect(fieldSelect(page)).toHaveLength(0);
    expect(page.step.text()).toContain("Bezeichnung (z. B. Anna)");
    expect(page.step.text()).toContain("gib ihn deinem Helfer");
    expect(page.step.text()).not.toContain("Feld");
  });
});

describe("speed measurement of a step change", () => {
  it("times a step from the click to the drawn step", async () => {
    const page = await openAdmin({});
    await page.linkIn(page.step, "Teams eintragen")?.fire("click");
    expect(vitals.start).toHaveBeenCalledTimes(1);
    expect(vitals.ready).toHaveBeenCalledTimes(1);
    expect(vitals.start.mock.invocationCallOrder[0]).toBeLessThan(
      vitals.ready.mock.invocationCallOrder[0] as number,
    );
  });

  it("times the way back to the overview too", async () => {
    const page = await openAdmin({ step: "teams", teams: 2 });
    await page.linkIn(page.nav, "Übersicht")?.fire("click");
    expect(vitals.start).toHaveBeenCalledTimes(1);
    expect(vitals.ready).toHaveBeenCalledTimes(1);
  });

  it("times the audit step until its log is drawn, not before", async () => {
    const page = await openAdmin({ day: true });
    await auditLink(page).fire("click");
    expect(vitals.start).toHaveBeenCalledTimes(1);
    expect(vitals.ready).not.toHaveBeenCalled();
    await flush();
    expect(page.step.find((n) => n.tag === "li")).toHaveLength(1);
    expect(vitals.ready).toHaveBeenCalledTimes(1);
  });

  it("times the audit step at once when its log was loaded ahead", async () => {
    const page = await openAdmin({ day: true });
    await page.document.fire("pointerover", auditLink(page));
    await flush();
    await auditLink(page).fire("click");
    expect(vitals.start).toHaveBeenCalledTimes(1);
    expect(vitals.ready).toHaveBeenCalledTimes(1);
  });
});

describe("audit log ahead of the click", () => {
  it("loads the log when the pointer or the focus reaches the link to its step", async () => {
    for (const type of ["pointerover", "pointerdown", "focusin"]) {
      const page = await openAdmin({ day: true });
      expect(auditRequests(page)).toHaveLength(0);
      await page.document.fire(type, auditLink(page));
      expect({ type, requests: auditRequests(page).length }).toEqual({ type, requests: 1 });
    }
  });

  it("loads the log once while it is on its way", async () => {
    const page = await openAdmin({ day: true });
    await page.document.fire("pointerover", auditLink(page));
    await page.document.fire("focusin", auditLink(page));
    expect(auditRequests(page)).toHaveLength(1);
  });

  it("loads nothing for the link to another step", async () => {
    const page = await openAdmin({ day: true });
    const results = page.step.find((n) => n.tag === "a" && n.attrs["data-step"] === "publish")[0];
    await page.document.fire("pointerover", results as FakeNode);
    expect(auditRequests(page)).toHaveLength(0);
  });

  it("reaches a link that was drawn after the page opened", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    await page.linkIn(page.nav, "Übersicht")?.fire("click");
    await page.document.fire("pointerover", auditLink(page));
    expect(auditRequests(page)).toHaveLength(1);
  });
});

describe("audit log that is already loaded", () => {
  const entry = (seq: number) => ({ ...AUDIT_ENTRY, seq });

  it("loads an empty log once, not again on every redraw", async () => {
    const page = await openAdmin({ day: true, auditEntries: [] });
    await auditLink(page).fire("click");
    await flush();
    expect(auditRequests(page)).toHaveLength(1);
    page.liveChange(() => {});
    page.liveChange(() => {});
    await flush();
    expect(auditRequests(page)).toHaveLength(1);
  });

  it("times a step at once when the first page of the log is full and more may follow", async () => {
    const page = await openAdmin({
      day: true,
      auditEntries: Array.from({ length: 50 }, (_, i) => entry(i + 1)),
    });
    await page.document.fire("pointerover", auditLink(page));
    await flush();
    await auditLink(page).fire("click");
    expect(vitals.ready).toHaveBeenCalledTimes(1);
    page.liveChange(() => {});
    await flush();
    expect(auditRequests(page)).toHaveLength(1);
  });
});

describe("leaving the organiser page", () => {
  it("stops answering the step event and the audit hover of the page that was left", async () => {
    const page = await openAdmin({ day: true });
    await page.leave();
    page.document.dispatchEvent(
      new CustomEvent("turnierwand:open-step", { detail: { step: "audit" } }),
    );
    await page.document.fire("pointerover", auditLink(page));
    expect(page.pushed).toHaveLength(0);
    expect(auditRequests(page)).toHaveLength(0);
  });

  it("leaves no listener of the audit hover and no step event on the document", async () => {
    const types = ["pointerover", "pointerdown", "focusin", "turnierwand:open-step"];
    const page = await openAdmin({ day: true });
    expect(types.map((type) => page.document.listenerCount(type))).toEqual([1, 1, 1, 1]);
    await page.leave();
    expect(types.map((type) => page.document.listenerCount(type))).toEqual([0, 0, 0, 0]);
  });
});

describe("palette and shortcuts on the organiser page", () => {
  const STEP_LABELS = [
    "Übersicht",
    "Einstellungen",
    "Teams",
    "Gruppen",
    "Spielplan",
    "Finalrunde",
    "Teilen",
    "Ergebnisse",
    "Entscheidungen",
    "Veröffentlichen",
    "Protokoll",
  ];

  async function openPalette(page: Page) {
    const button = new FakeNode("button");
    button.setAttribute("data-action", "palette");
    await page.document.fire("click", button);
    return page.document.body.find((n) => n.attrs.role === "option");
  }

  it("lists every step on the overview, and no match link", async () => {
    const page = await openAdmin({ day: true });
    const labels = (await openPalette(page)).map((n) => n.text());
    expect(labels).toEqual(expect.arrayContaining(STEP_LABELS));
    expect(labels.filter((label) => label.includes("FC Team"))).toEqual([]);
    expect(labels.filter((label) => label === "Protokoll")).toHaveLength(1);
  });

  it("lists every step on a step page", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    const labels = (await openPalette(page)).map((n) => n.text());
    expect(labels).toEqual(expect.arrayContaining(STEP_LABELS));
    expect(labels.filter((label) => label === "Ergebnisse")).toHaveLength(1);
  });

  it("opens the chosen step inside the page", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    const entry = (await openPalette(page)).find((n) => n.text() === "Protokoll");
    await entry?.fire("click");
    expect(page.pushed.at(-1)).toBe("/admin/t/cup?step=audit");
    expect(page.step.find((n) => n.tag === "h2")[0]?.text()).toBe("Protokoll");
  });

  it("opens the audit log with g a on the overview and on a step", async () => {
    for (const options of [{ day: true }, { day: true, step: "results", match: "m2" }]) {
      const page = await openAdmin(options);
      await page.document.fire("keydown", null, { key: "g", timeStamp: 100 });
      await page.document.fire("keydown", null, { key: "a", timeStamp: 200 });
      expect({ options, pushed: page.pushed.at(-1) }).toEqual({
        options,
        pushed: "/admin/t/cup?step=audit",
      });
    }
  });
});

describe("a command in one results row", () => {
  const savedMatchTwo = (next: Day) => {
    next.matches[1] = { ...next.matches[1], score: { home: 3, away: 0 } } as never;
  };

  async function typeInMatchFour() {
    const page = await openAdmin({
      day: true,
      step: "results",
      match: "m2",
      change: startMatchFour,
    });
    scoreField(page, "m4", "s-home").type("2");
    scoreField(page, "m4", "s-away").type("1");
    scoreField(page, "m4", "s-home").focus();
    scoreField(page, "m2", "s-home").type("3");
    return page;
  }

  function expectMatchFourKept(page: Page) {
    expect(scoreField(page, "m4", "s-home").value).toBe("2");
    expect(scoreField(page, "m4", "s-away").value).toBe("1");
    expect(page.focused()).toBe(scoreField(page, "m4", "s-home"));
    expect(scoreField(page, "m2", "s-home").value).toBe("3");
    expect(page.notice.text()).toBe("Gespeichert.");
  }

  it("keeps a score typed in another row when the frame comes before the answer", async () => {
    const page = await typeInMatchFour();
    page.duringCommand(() => page.liveChange(savedMatchTwo));
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expectMatchFourKept(page);
    expect(reloads(page)).toEqual([]);
  });

  it("keeps a score typed in another row when the answer comes before the frame", async () => {
    const page = await typeInMatchFour();
    page.duringCommand(() => page.changeOnServer(savedMatchTwo));
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    page.liveChange(savedMatchTwo);
    expectMatchFourKept(page);
    expect(reloads(page)).toEqual([]);
  });

  it("reloads the state when the answer carries no snapshot, and keeps the typed score too", async () => {
    const page = await typeInMatchFour();
    page.answerWithoutSnapshot();
    page.duringCommand(() => page.changeOnServer(savedMatchTwo));
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(reloads(page)).toHaveLength(1);
    expectMatchFourKept(page);
  });

  const ownEffects: [string, string, string, (next: Day) => void, (page: Page) => void][] = [
    [
      "starts a match",
      "m3",
      "Anpfiff",
      (next) => {
        next.matches[2] = {
          ...next.matches[2],
          status: "live",
          score: { home: 0, away: 0 },
        } as never;
      },
      (page) => {
        expect(rowOf(page, "m3")?.attrs.class).toBe("live");
        expect(buttonIn(page, "m3", "Anpfiff")).toBeUndefined();
        expect(buttonIn(page, "m3", "Abpfiff")).toBeDefined();
        expect(scoreField(page, "m3", "s-home").value).toBe("0");
      },
    ],
    [
      "finishes a match",
      "m2",
      "Abpfiff",
      (next) => {
        next.matches[1] = { ...next.matches[1], status: "final" } as never;
      },
      (page) => {
        expect(rowOf(page, "m2")?.attrs.class).toBe("final focus");
        expect(buttonIn(page, "m2", "Abpfiff")).toBeUndefined();
      },
    ],
    [
      "undoes an entry",
      "m2",
      "Rückgängig",
      (next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 1, away: 0 } } as never;
      },
      (page) => expect(scoreField(page, "m2", "s-away").value).toBe("0"),
    ],
    [
      "saves a shoot-out",
      "m2",
      "Neunmeter speichern",
      (next) => {
        next.matches[1] = { ...next.matches[1], penalties: { home: 4, away: 3 } } as never;
      },
      (page) => expect(scoreField(page, "m2", "p-home").value).toBe("4"),
    ],
    [
      "saves a score",
      "m2",
      "Ergebnis setzen",
      (next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 3, away: 1 } } as never;
      },
      (page) => expect(scoreField(page, "m2", "s-home").value).toBe("3"),
    ],
  ];

  it.each(ownEffects)(
    "draws its own result and keeps a score typed in another row when the organiser %s",
    async (_name, id, label, effect, expectOwnRow) => {
      const page = await openAdmin({
        day: true,
        step: "results",
        match: "m2",
        change: (next) => {
          startMatchFour(next);
          next.matches[1] = { ...next.matches[1], score: { home: 1, away: 1 } } as never;
          next.state.settings.tiebreakOrder.push("penalties");
        },
      });
      scoreField(page, "m4", "s-home").type("2");
      scoreField(page, "m4", "s-away").type("1");
      scoreField(page, "m4", "s-home").focus();
      // The answer carries the change; no frame arrives.
      page.duringCommand(() =>
        page.changeOnServer((next) => {
          startMatchFour(next);
          next.matches[1] = { ...next.matches[1], score: { home: 1, away: 1 } } as never;
          next.state.settings.tiebreakOrder.push("penalties");
          effect(next);
        }),
      );
      await buttonIn(page, id, label)?.fire("click");
      expect(page.sent).toHaveLength(1);
      expectOwnRow(page);
      expect(scoreField(page, "m4", "s-home").value).toBe("2");
      expect(scoreField(page, "m4", "s-away").value).toBe("1");
      expect(page.focused()).toBe(scoreField(page, "m4", "s-home"));
      expect(page.notice.text()).toBe("Gespeichert.");
    },
  );

  const helperChangesMatchFour = (next: Day) => {
    next.matches[3] = {
      ...next.matches[3],
      status: "live",
      score: { home: 3, away: 0 },
    } as never;
  };

  async function typeInMatchFourDuringOwnSave() {
    const page = await openAdmin({
      day: true,
      step: "results",
      match: "m2",
      change: startMatchFour,
    });
    scoreField(page, "m4", "s-home").type("2");
    scoreField(page, "m4", "s-away").type("1");
    return page;
  }

  const DROPPED = "Spiel 4 wurde geändert. Deine Eingabe dort wurde zurückgesetzt.";

  it("keeps the notice about a dropped entry when a frame brings it during the own save", async () => {
    const page = await typeInMatchFourDuringOwnSave();
    page.duringCommand(() => {
      page.liveChange(helperChangesMatchFour);
      expect(page.notice.text()).toBe(DROPPED);
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.notice.text()).toBe(DROPPED);
    expect(scoreField(page, "m4", "s-home").value).toBe("3");
  });

  it("keeps the notice about a dropped entry when the answer brings the change", async () => {
    const page = await typeInMatchFourDuringOwnSave();
    page.duringCommand(() => page.changeOnServer(helperChangesMatchFour));
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.notice.text()).toBe(DROPPED);
    expect(scoreField(page, "m4", "s-home").value).toBe("3");
  });

  it("leaves a form that the organiser opened while the command was on its way", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("3");
    let typed: FakeNode | undefined;
    page.duringCommand(() => {
      page.document.dispatchEvent(
        new CustomEvent("turnierwand:open-step", { detail: { step: "settings" } }),
      );
      typed = page.step.find(
        (n) => n.tag === "input" && n.attrs.type !== "checkbox" && n.attrs.type !== "hidden",
      )[0];
      if (typed) typed.value = "Typed by the organiser";
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(typed).toBeDefined();
    expect(page.step.find((n) => n === typed)).toHaveLength(1);
    expect(typed?.value).toBe("Typed by the organiser");
    expect(page.notice.text()).toBe("Gespeichert.");
  });

  it("shows the change that came only in the answer on an overview opened during the command", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("3");
    page.duringCommand(() => {
      page.document.dispatchEvent(
        new CustomEvent("turnierwand:open-step", { detail: { step: "home" } }),
      );
      page.changeOnServer(startMatchFour);
    });
    const liveLinkTo = (id: string) =>
      page.step.find(
        (n) => n.tag === "a" && n.attrs["data-match"] === id && n.classes().includes("live"),
      );
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(liveLinkTo("m4")).toHaveLength(1);
  });

  it("keeps a helper label that the organiser typed when another device changes a match", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    const label = () => page.step.find((n) => n.attrs.name === "label")[0];
    const typed = label();
    if (typed) typed.value = "Anna";
    page.liveChange(startMatchFour);
    expect(label()?.value).toBe("Anna");
  });

  it("keeps a helper label that the organiser typed while a results command was on its way", async () => {
    const page = await openAdmin({ day: true, step: "results", match: "m2" });
    scoreField(page, "m2", "s-home").type("3");
    page.duringCommand(() => {
      page.document.dispatchEvent(
        new CustomEvent("turnierwand:open-step", { detail: { step: "helpers" } }),
      );
      const typed = page.step.find((n) => n.attrs.name === "label")[0];
      if (typed) typed.value = "Anna";
      page.changeOnServer(startMatchFour);
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    const label = page.step.find((n) => n.attrs.name === "label");
    expect(label).toHaveLength(1);
    expect(label[0]?.value).toBe("Anna");
  });

  it("shows no notice for the own save of a cleared field, which saves as 0", async () => {
    const page = await openAdmin({
      day: true,
      step: "results",
      match: "m2",
      change: (next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 1, away: 1 } } as never;
      },
    });
    scoreField(page, "m2", "s-away").type("");
    page.duringCommand(() => {
      page.liveChange((next) => {
        next.matches[1] = { ...next.matches[1], score: { home: 1, away: 0 } } as never;
      });
      expect(page.notice.hidden).toBe(true);
    });
    await buttonIn(page, "m2", "Ergebnis setzen")?.fire("click");
    expect(page.sent.at(-1)).toMatchObject({ type: "setScore", score: { home: 1, away: 0 } });
    expect(page.notice.text()).toBe("Gespeichert.");
  });
});

describe("the helper links step on a change from another device", () => {
  const anna: HelperLink = {
    id: "link-a",
    label: "Anna",
    createdAt: "2027-01-09T08:00:00Z",
    revokedAt: null,
  };
  const fieldChoice = (page: Awaited<ReturnType<typeof openAdmin>>) =>
    page.step.find((n) => n.attrs.name === "field");

  it("shows a link that another device revoked as revoked", async () => {
    const page = await openAdmin({
      day: true,
      step: "helpers",
      change: (s) => {
        s.helperLinks = [anna];
      },
    });
    expect(page.step.text()).toContain("aktiv");
    page.liveChange((next) => {
      next.helperLinks = [{ ...anna, revokedAt: "2027-01-09T09:00:00Z" }];
    });
    expect(page.step.text()).toContain("widerrufen");
  });

  it("lists a link that another device created", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    page.liveChange((next) => {
      next.helperLinks = [anna];
    });
    expect(page.step.text()).toContain("Anna");
  });

  it("offers the field choice once a second field gets a match", async () => {
    const page = await openAdmin({ day: true, step: "helpers", change: onFields([1, 1, 1, 1]) });
    expect(fieldChoice(page)).toHaveLength(0);
    page.liveChange(onFields([1, 2, 1, 2]));
    expect(fieldChoice(page)).toHaveLength(1);
  });

  it("keeps the chosen field of the create form across such a change", async () => {
    const page = await openAdmin({ day: true, step: "helpers", change: onFields([1, 2, 1, 2]) });
    const chosen = fieldChoice(page)[0];
    if (chosen) chosen.value = "2";
    page.liveChange(startMatchFour);
    expect(fieldChoice(page)[0]?.value).toBe("2");
  });

  it("keeps the focus and the caret of the label that the organiser is typing in", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    const label = () => page.step.find((n) => n.attrs.name === "label")[0];
    const typing = label();
    if (!typing) throw new Error("no label field");
    typing.value = "An";
    typing.focus();
    typing.setSelectionRange(2, 2);
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(label());
    expect(page.focused()).not.toBe(typing);
    expect([label()?.selectionStart, label()?.selectionEnd]).toEqual([2, 2]);
  });

  it("keeps the focus of the field choice", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    const chosen = fieldChoice(page)[0];
    if (!chosen) throw new Error("no field choice");
    chosen.value = "2";
    chosen.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(fieldChoice(page)[0]);
    expect(page.focused()).not.toBe(chosen);
  });

  it("moves the focus to the label when the field choice is gone after the change", async () => {
    const page = await openAdmin({ day: true, step: "helpers", change: onFields([1, 2, 1, 2]) });
    const chosen = fieldChoice(page)[0];
    if (!chosen) throw new Error("no field choice");
    chosen.focus();
    page.liveChange(onFields([1, 1, 1, 1]));
    expect(fieldChoice(page)).toHaveLength(0);
    expect(page.focused()).toBe(page.step.find((n) => n.attrs.name === "label")[0]);
  });

  describe("revoking a link", () => {
    const revokeAnna = (page: Awaited<ReturnType<typeof openAdmin>>) =>
      page.step.find((n) => n.tag === "button" && n.text() === "Widerrufen")[0]?.fire("click");

    it("keeps the label and the field that the organiser typed in the create form", async () => {
      const page = await openAdmin({
        day: true,
        step: "helpers",
        change: (s) => {
          onFields([1, 2, 1, 2])(s);
          s.helperLinks = [anna];
        },
      });
      const label = () => page.step.find((n) => n.attrs.name === "label")[0];
      const typed = label();
      const chosen = fieldChoice(page)[0];
      if (!typed || !chosen) throw new Error("no create form");
      typed.value = "Tisch 3";
      chosen.value = "2";
      page.duringCommand(() =>
        page.changeOnServer((next) => {
          next.helperLinks = [{ ...anna, revokedAt: "2027-01-09T09:00:00Z" }];
        }),
      );
      await revokeAnna(page);
      expect(page.sent.at(-1)).toMatchObject({ type: "revokeHelperLink", linkId: "link-a" });
      expect(page.step.text()).toContain("widerrufen");
      expect(label()?.value).toBe("Tisch 3");
      expect(fieldChoice(page)[0]?.value).toBe("2");
    });
  });

  it("leaves the focus outside the step where it was", async () => {
    const page = await openAdmin({ day: true, step: "helpers" });
    const outside = new FakeNode("button");
    page.document.body.append(outside);
    outside.focus();
    page.liveChange(startMatchFour);
    expect(page.focused()).toBe(outside);
  });

  describe("the address of a link that was just created", () => {
    const fresh: HelperLink = {
      id: FRESH_LINK_ID,
      label: "Feld 1",
      createdAt: "2027-01-09T08:00:00Z",
      revokedAt: null,
    };
    /** The snapshot that the room holds once the link exists; later frames are newer. */
    const NEWER_THAN_CREATE = 100;
    const addressBox = (page: Awaited<ReturnType<typeof openAdmin>>) =>
      page.step.find((n) => n.attrs.class === "fresh-link");

    async function createLink() {
      const page = await openAdmin({ day: true, step: "helpers" });
      page.duringCommand(() =>
        page.changeOnServer((next) => {
          next.helperLinks = [fresh];
        }),
      );
      const form = page.step.find((n) => n.tag === "form")[0];
      const typed = page.step.find((n) => n.attrs.name === "label")[0];
      if (!form || !typed) throw new Error("no create form");
      typed.value = "Feld 1";
      await form.fire("submit");
      return page;
    }

    it("shows the address until the link is revoked on another device", async () => {
      const page = await createLink();
      expect(addressBox(page).length).toBe(1);
      page.liveChange((next) => {
        next.version = NEWER_THAN_CREATE;
        next.helperLinks = [fresh];
        startMatchFour(next);
      });
      expect(addressBox(page).length).toBe(1);
      page.liveChange((next) => {
        next.version = NEWER_THAN_CREATE + 1;
        next.helperLinks = [{ ...fresh, revokedAt: "2027-01-09T09:00:00Z" }];
      });
      expect(addressBox(page).length).toBe(0);
    });

    it("drops the address when the organiser revokes that link", async () => {
      const page = await createLink();
      page.duringCommand(() =>
        page.changeOnServer((next) => {
          next.helperLinks = [{ ...fresh, revokedAt: "2027-01-09T09:00:00Z" }];
        }),
      );
      await page.step
        .find((n) => n.tag === "button" && n.text() === "Widerrufen")[0]
        ?.fire("click");
      expect(addressBox(page).length).toBe(0);
    });

    it("drops the address when the plan no longer lists the link", async () => {
      const page = await createLink();
      page.liveChange((next) => {
        next.version = NEWER_THAN_CREATE;
        next.helperLinks = [];
      });
      expect(addressBox(page).length).toBe(0);
    });
  });
});
