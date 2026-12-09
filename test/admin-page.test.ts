import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { problemsState } from "../public/js/publish-problems.js";
import { issueItems } from "../public/js/error-text.js";
import { logoValidity, revealInvalid } from "../public/js/settings-form.js";
import { timingChanged } from "../public/js/groups-plan.js";
import { messagesFor, uiCatalogJson } from "../src/i18n";
import {
  PARTICIPANT_COMMANDS,
  UNDOABLE,
  applyAdminCommand,
  resultCommandSchema,
} from "../src/room/commands";
import { OPEN_STEP_EVENT } from "../public/js/detail/structure.js";
import { needsWinner } from "../public/js/match-rules.js";
import {
  baseSettings,
  call,
  command,
  createTournament,
  json,
  signInAs,
  setUpCup,
} from "./helpers/api";
import { adminState, helperCommand, levelKnockout, playGroups } from "./helpers/cup";
import { FAKE_ROW_PX, FakeDocument, FakeNode, FakeResizeObserver } from "./helpers/fake-dom";
import { SEED } from "./property/support";
import type { TournamentState } from "../src/core/types";

/**
 * The organiser page runs as a module against a small fake page, with the network in the test's
 * hands. Each test opens one step and drives it like a person: it reads the nodes the page drew
 * and fires their events.
 */

/** The live connection of the page: a test hands it a state that another device made. */
const live = vi.hoisted(() => ({}) as { onSnapshot?: (snapshot: unknown) => void });
vi.mock("../public/js/live.js", () => ({
  connectLive: (options: { onSnapshot: (snapshot: unknown) => void }) => {
    live.onSnapshot = options.onSnapshot;
    return live;
  },
}));

const SLUG = "cup";
const team = (n: number) => ({ id: `t${n}`, name: `FC Team ${n}` });

interface Options {
  step: string;
  teams?: number;
  stages?: object[];
  groups?: object[];
  matches?: object[];
  publishMissing?: string[];
  issues?: object[];
  auditEntries?: object[];
  helperLinks?: object[];
  conflicts?: object[];
  /** The word of the tournament for a playing area; absent like in a room before it existed. */
  fieldNoun?: string;
}

function snapshotOf(o: Options, version = 10) {
  const teams = Array.from({ length: o.teams ?? 0 }, (_, i) => team(i + 1));
  const matches = o.matches ?? [];
  return {
    version,
    updatedAt: "2027-01-09T09:00:00Z",
    tournament: {
      slug: SLUG,
      name: "FC Example Cup",
      date: "2027-01-09",
      venue: null,
      timezone: "Europe/Vienna",
      sponsor: null,
      hideRanking: false,
      ...(o.fieldNoun ? { fieldNoun: o.fieldNoun } : {}),
    },
    teams,
    stages: o.stages ?? [],
    groups: o.groups ?? [],
    matches,
    visibility: "draft",
    state: {
      teams,
      stages: o.stages ?? [],
      groups: o.groups ?? [],
      matches,
      settings: {
        points: { win: 3, draw: 1, loss: 0 },
        tiebreakOrder: ["points", "goalDifference", "lots"],
        timezone: "Europe/Vienna",
        startAt: "2027-01-09T09:00",
      },
    },
    issues: o.issues ?? [],
    conflicts: o.conflicts ?? [],
    helperLinks: o.helperLinks ?? [],
    publishMissing: o.publishMissing ?? [],
  };
}

class FakeFormData {
  private readonly values = new Map<string, string>();
  constructor(form: FakeNode) {
    for (const node of form.find((n) => n.attrs.name !== undefined)) {
      const name = node.attrs.name as string;
      if (node.attrs.type === "checkbox") {
        if (node.checked) this.values.set(name, "on");
      } else if (node.attrs.type === "radio") {
        if (node.checked) this.values.set(name, node.value);
      } else this.values.set(name, node.value);
    }
  }
  get(name: string): string | null {
    return this.values.get(name) ?? null;
  }
}

type Sent = Record<string, unknown> & { type: string };
type Score = { home: number; away: number };

/** Result commands without a version, as the room takes them: a goal is a delta, not a state. */
const UNVERSIONED: ReadonlySet<string> = new Set(
  resultCommandSchema.options
    .filter((option) => !("expectedVersion" in option.shape))
    .map((option) => option.shape.type.value),
);

/** Absolute result corrections: the room checks only their own match for a change. */
const PER_MATCH: ReadonlySet<string> = new Set(["setScore", "setPenalties"]);

/**
 * A room that keeps what the page saves: stages, groups and results, one version per stored
 * command. A command with a version is refused as a conflict when the version is stale, as in the
 * room: a score or shoot-out correction only when its match changed since that version, every
 * other versioned command when the tournament changed at all. The room's `after` list of own
 * entries is not modelled, because the organiser page sends none. A command type can be set to be
 * refused once. A level knockout match needs a shoot-out before it ends, as in the room. An undo
 * takes back the newest entry of its match; with `entryVersion` it is refused as stale when that
 * entry is another one and the match changed after `entryVersion`, as in the room.
 * `meanwhile` runs while a command of the page is on its way, before the room takes it: what
 * another device or the organiser does in that moment.
 */
class StoredRoom {
  version = 10;
  stages: object[];
  groups: object[];
  matches: Record<string, unknown>[];
  readonly refuseOnce = new Map<string, string>();
  meanwhile: ((command: Sent) => void) | null = null;
  /** The next answer is lost on the way back, after the room stored the command. */
  loseAnswer = false;
  /** The version of the newest stored command on each match. */
  private readonly matchChangedAt = new Map<unknown, number>();
  /** The version of the newest stored command that can change who plays a match. */
  private participantsChangedAt = 0;
  /** The entries undo can take back on each match, oldest first, with the match before each. */
  private readonly entries = new Map<
    unknown,
    { version: number; before: Record<string, unknown> }[]
  >();

  constructor(private readonly options: Options) {
    this.stages = options.stages ?? [];
    this.groups = options.groups ?? [];
    this.matches = (options.matches ?? []) as Record<string, unknown>[];
  }

  snapshot() {
    return snapshotOf(
      { ...this.options, stages: this.stages, groups: this.groups, matches: this.matches },
      this.version,
    );
  }

  apply(command: Sent & { expectedVersion?: number }) {
    if (!UNVERSIONED.has(command.type) && this.stale(command)) {
      return { status: 409, body: { ok: false, code: "versionConflict", version: this.version } };
    }
    const code = this.refuseOnce.get(command.type) ?? this.refusal(command);
    if (code) {
      this.refuseOnce.delete(command.type);
      return { status: code === "needsPenalties" ? 409 : 422, body: { ok: false, code } };
    }
    if (command.type === "undo") return this.undo(command);
    const before = this.matches.find((m) => m.id === command.matchId);
    if (command.type === "setStages") this.stages = command.stages as object[];
    if (command.type === "setGroups") this.groups = command.groups as object[];
    if (command.type === "setScore") this.change(command.matchId, { score: command.score });
    if (command.type === "goal") {
      const { score } = this.match(command.matchId);
      const side = command.side as keyof Score;
      this.change(command.matchId, { score: { ...score, [side]: score[side] + 1 } });
    }
    if (command.type === "finishMatch") this.change(command.matchId, { status: "final" });
    if (command.type === "reorderMatches") {
      this.reorder(command.stageId as string, command.order as string[]);
    }
    this.version += 1;
    if (command.matchId !== undefined) this.matchChangedAt.set(command.matchId, this.version);
    if (PARTICIPANT_COMMANDS.has(command.type)) this.participantsChangedAt = this.version;
    if (UNDOABLE.has(command.type) && before) {
      this.entries.set(command.matchId, [
        ...(this.entries.get(command.matchId) ?? []),
        { version: this.version, before },
      ]);
    }
    return { status: 200, body: { ok: true, version: this.version } };
  }

  /** As the room takes back an entry (src/tournament-room.ts, case "undo"). */
  private undo({ matchId, entryVersion }: Sent & { entryVersion?: number }) {
    const refuse = (code: string) => ({
      status: 409,
      body: { ok: false, code, version: this.version },
    });
    if (entryVersion !== undefined && entryVersion > this.version) return refuse("versionConflict");
    const entries = this.entries.get(matchId) ?? [];
    const target = entries.at(-1);
    if (!target) return refuse("nothingToUndo");
    if (
      entryVersion !== undefined &&
      target.version !== entryVersion &&
      this.changedAt(matchId) > entryVersion
    ) {
      return refuse("undoStale");
    }
    entries.pop();
    this.matches = this.matches.map((m) => (m.id === matchId ? target.before : m));
    this.version += 1;
    this.matchChangedAt.set(matchId, this.version);
    return { status: 200, body: { ok: true, version: this.version } };
  }

  /** As the room reorders a stage: the room's own `reorderMatches` on the stored tournament. */
  private reorder(stageId: string, order: string[]) {
    const { state } = applyAdminCommand(
      { ...this.snapshot().state, overrides: [] } as unknown as TournamentState,
      { type: "reorderMatches", expectedVersion: this.version, stageId, order },
    );
    this.matches = state.matches as unknown as Record<string, unknown>[];
  }

  /** A goal that a helper enters on another device. */
  helperGoal(matchId: string, side: keyof Score) {
    this.apply({ type: "goal", matchId, side, delta: 1 });
  }

  /** As the room decides a version conflict (src/tournament-room.ts versionConflict). */
  private stale({ type, matchId, expectedVersion }: Sent & { expectedVersion?: number }) {
    if (expectedVersion === undefined || expectedVersion > this.version) return true;
    if (!PER_MATCH.has(type)) return expectedVersion !== this.version;
    return this.changedAt(matchId) > expectedVersion;
  }

  /** The version of the newest stored command that changed the match or who plays it. */
  private changedAt(matchId: unknown) {
    return Math.max(this.matchChangedAt.get(matchId) ?? 0, this.participantsChangedAt);
  }

  private match(matchId: unknown) {
    return this.matches.find((m) => m.id === matchId) as { score: Score; needsPenalties: boolean };
  }

  private refusal(command: Sent) {
    return command.type === "finishMatch" && this.match(command.matchId).needsPenalties
      ? "needsPenalties"
      : undefined;
  }

  private change(matchId: unknown, patch: object) {
    this.matches = this.matches.map((m) => {
      if (m.id !== matchId) return m;
      const next = { ...m, ...patch } as Record<string, unknown> & {
        groupId: string | null;
        score: Score | null;
        penalties: Score | null;
      };
      const level =
        next.score !== null &&
        next.score.home === next.score.away &&
        (next.penalties === null || next.penalties.home === next.penalties.away);
      return { ...next, needsPenalties: needsWinner(next) && next.status !== "scheduled" && level };
    });
  }
}

async function openAdmin(options: Options, room = new StoredRoom(options)) {
  vi.resetModules();
  const snapshot = room.snapshot();
  const sent: Sent[] = [];
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string }) => {
    const reply = (status: number, body: unknown) => ({ status, json: async () => body });
    requests.push(`${init?.method ?? "GET"} ${path}`);
    if (path.split("?")[0]?.endsWith("/commands")) {
      const command = JSON.parse(init.body ?? "{}") as Sent & { expectedVersion: number };
      sent.push(command);
      room.meanwhile?.(command);
      const answer = room.apply(command);
      // The room stored the command, but its answer never reaches the page.
      if (room.loseAnswer) {
        room.loseAnswer = false;
        throw new TypeError("network");
      }
      // As the server does: the admin snapshot after the command, only when the page asks for it.
      const adminSnapshot = path.includes("include=adminSnapshot")
        ? { adminSnapshot: room.snapshot() }
        : {};
      return reply(answer.status, { ...answer.body, ...adminSnapshot });
    }
    if (path.includes("/audit")) return reply(200, { entries: options.auditEntries ?? [] });
    return reply(200, room.snapshot());
  });
  const page = new FakeDocument({
    ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
    data: {
      "turnierwand-snapshot": snapshot,
      "turnierwand-page": { slug: SLUG, role: "admin" },
    },
  });
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("FormData", FakeFormData);
  vi.stubGlobal("location", { pathname: `/admin/t/${SLUG}`, search: `?step=${options.step}` });
  vi.stubGlobal("history", { pushState: () => {} });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("document", page);
  await import("../public/js/admin.js");
  const step = page.slot("step");
  return {
    sent,
    requests,
    room,
    step,
    /** The page body: dialogs and toasts live here, outside the step. */
    body: page.body,
    button: (text: string) => step.find((n) => n.tag === "button" && n.text() === text)[0],
    control: (name: string) => step.find((n) => n.attrs.name === name),
    text: () => step.text(),
    notice: () => page.slot("notice").text(),
    /** The organiser opens another step, as through the command palette. */
    openStep: (next: string) =>
      page.dispatchEvent({ type: OPEN_STEP_EVENT, detail: { step: next } } as { type: string }),
    /** The page gets a state from the live connection. */
    liveUpdate: () => live.onSnapshot?.(room.snapshot()),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("groups step", () => {
  it("shows the group count and the distribution before anything is saved", async () => {
    const page = await openAdmin({ step: "groups", teams: 10 });
    const [count] = page.control("count");
    expect(count?.value).toBe("2");
    expect(page.text()).toContain("Wie viele Gruppen?");
    expect(page.text()).toContain("10 Teams in 2 Gruppen: 5, 5.");
    const boxes = page.step.find((n) => n.attrs.class === "group-box");
    expect(boxes.map((b) => b.find((n) => n.attrs.class === "chip").length)).toEqual([5, 5, 0]);
  });

  it("names one team and one group in the singular in the summary", async () => {
    const page = await openAdmin({ step: "groups", teams: 1 });
    expect(page.text()).toContain("1 Team in 1 Gruppe: 1.");
  });

  it("changes the summary and the boxes when the count changes", async () => {
    const page = await openAdmin({ step: "groups", teams: 10 });
    const [count] = page.control("count");
    if (!count) throw new Error("no count field");
    count.value = "3";
    await count.fire("change");
    expect(page.text()).toContain("Gruppen: ");
    expect(page.step.find((n) => n.attrs.class === "group-box")).toHaveLength(4);
  });

  it("saves the stage with the form's timing and then the groups when no stage exists yet", async () => {
    const page = await openAdmin({ step: "groups", teams: 4 });
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent.map((c) => c.type)).toEqual(["setStages", "setGroups"]);
    expect(page.sent[0]).toMatchObject({
      stages: [{ id: "groups", kind: "group", matchMinutes: 12, pauseMinutes: 2, fields: 2 }],
    });
    const groups = page.sent[1]?.groups as { entrants: unknown[] }[];
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entrants).toHaveLength(4);
  });
});

describe("groups step against a room that keeps what it is sent", () => {
  /** The chips in each group box of the step, in order. */
  const chipCounts = (page: Awaited<ReturnType<typeof openAdmin>>) =>
    page.step
      .find((n) => n.attrs.class === "group-box")
      .map((box) => box.find((n) => n.attrs.class === "chip").length);
  const roomCounts = (room: StoredRoom) =>
    (room.groups as { entrants: unknown[] }[]).map((g) => g.entrants.length);

  it("saves the stage first and the groups second, and the page shows what the room holds", async () => {
    const page = await openAdmin({ step: "groups", teams: 4 });
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent.map((c) => c.type)).toEqual(["setStages", "setGroups"]);
    expect(page.room.stages).toHaveLength(1);
    expect(chipCounts(page).slice(0, roomCounts(page.room).length)).toEqual(roomCounts(page.room));
  });

  it("takes the snapshot of each answer and reads no state after a command that succeeded", async () => {
    const page = await openAdmin({ step: "groups", teams: 4 });
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent).toHaveLength(2);
    expect(page.requests.filter((r) => r.includes("/commands"))).toEqual([
      `POST /api/v1/admin/tournaments/${SLUG}/commands?include=adminSnapshot`,
      `POST /api/v1/admin/tournaments/${SLUG}/commands?include=adminSnapshot`,
    ]);
    expect(page.requests.filter((r) => r.startsWith("GET") && r.includes("/state"))).toEqual([]);
  });

  it("keeps one stage when the groups are refused, and the retry ends with the room's groups", async () => {
    const page = await openAdmin({ step: "groups", teams: 4 });
    page.room.refuseOnce.set("setGroups", "invalidState");
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent.map((c) => c.type)).toEqual(["setStages", "setGroups"]);
    expect(page.room.stages).toHaveLength(1);
    expect(page.room.groups).toHaveLength(0);

    await page.button("Gruppen speichern")?.fire("click");
    // The stage is saved again with the same id: the room still holds one stage.
    expect(page.sent.map((c) => c.type)).toEqual([
      "setStages",
      "setGroups",
      "setStages",
      "setGroups",
    ]);
    expect(page.room.stages).toHaveLength(1);
    // Every command named the version the room held then: the page took each answer over.
    expect(page.sent.map((c) => c.expectedVersion)).toEqual([10, 11, 11, 12]);
    expect(page.room.groups).toHaveLength(1);
    expect(chipCounts(page).slice(0, roomCounts(page.room).length)).toEqual(roomCounts(page.room));
  });
});

describe("groups step with a stage that exists", () => {
  const stage = {
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 12,
    pauseMinutes: 2,
    fields: 2,
    legs: 1,
  };

  it("saves a timing edited in the form together with the groups", async () => {
    const page = await openAdmin({ step: "groups", teams: 4, stages: [stage] });
    const [minutes] = page.control("matchMinutes");
    if (!minutes) throw new Error("no timing field");
    minutes.value = "15";
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent.map((c) => c.type)).toEqual(["setStages", "setGroups"]);
    expect(page.sent[0]).toMatchObject({
      stages: [{ id: "groups", matchMinutes: 15 }],
    });
    expect(page.room.stages).toMatchObject([{ matchMinutes: 15 }]);
  });

  it("saves only the groups when the timing is as stored", async () => {
    const page = await openAdmin({ step: "groups", teams: 4, stages: [stage] });
    await page.button("Gruppen speichern")?.fire("click");
    expect(page.sent.map((c) => c.type)).toEqual(["setGroups"]);
  });
});

describe("timingChanged", () => {
  const stored = { matchMinutes: 12, pauseMinutes: 2, fields: 2, legs: 1 };

  it.each([
    ["nothing differs", stored, false],
    ["the match length differs", { ...stored, matchMinutes: 10 }, true],
    ["the pause differs", { ...stored, pauseMinutes: 0 }, true],
    ["the field count differs", { ...stored, fields: 3 }, true],
    ["the legs differ", { ...stored, legs: 2 }, true],
  ])("answers for the case: %s", (_case, typed, expected) => {
    expect(timingChanged(stored, typed)).toBe(expected);
  });

  it("reads a stage without legs as one leg", () => {
    expect(timingChanged({ matchMinutes: 12, pauseMinutes: 2, fields: 2 }, stored)).toBe(false);
  });
});

describe("final round step", () => {
  const groups = ["A", "B"].map((id) => ({
    id,
    stageId: "groups",
    name: `Gruppe ${id}`,
    entrants: [],
  }));
  const stage = {
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 12,
    pauseMinutes: 2,
    fields: 2,
  };
  const open = () => openAdmin({ step: "finals", teams: 6, stages: [stage], groups });

  /** The nodes that carry a field of the form, by the name of the control inside. */
  const shown = (page: Awaited<ReturnType<typeof open>>, name: string) => {
    const control = page.control(name)[0];
    if (!control) throw new Error(`no control ${name}`);
    // A field is hidden when the node that holds it or the control itself is hidden.
    const holders = page.step.find((n) => n.find((c) => c === control).length > 0 || n === control);
    return !holders.some((n) => n.hidden);
  };

  const choose = async (page: Awaited<ReturnType<typeof open>>, kind: string) => {
    for (const radio of page.control("kind")) radio.checked = radio.value === kind;
    await page.step.find((n) => n.tag === "form")[0]?.fire("change");
  };

  it("shows no field and the plain sentence for no final round", async () => {
    const page = await open();
    await choose(page, "none");
    for (const name of ["thirdPlace", "placementsBelow", "ranks", "groupCount", "matchMinutes"]) {
      expect(shown(page, name), name).toBe(false);
    }
    expect(page.text()).toContain("Nach der Gruppenphase folgen keine weiteren Spiele.");
  });

  it("shows the fields of the semifinals and the matches they make", async () => {
    const page = await open();
    await choose(page, "semifinal");
    expect(shown(page, "thirdPlace")).toBe(true);
    expect(shown(page, "placementsBelow")).toBe(true);
    expect(shown(page, "matchMinutes")).toBe(true);
    expect(shown(page, "ranks")).toBe(false);
    expect(page.text()).toContain("Halbfinale: 1. Gruppe A gegen 2. Gruppe B");
    expect(page.text()).toContain("Spiel um Platz 3.");
  });
});

describe("organiser overview as the clock moves", () => {
  afterEach(() => vi.useRealTimers());

  const stage = {
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 10,
    pauseMinutes: 2,
    fields: 1,
    legs: 1,
  };
  const match = (number: number, time: string, progress: object) => ({
    id: `m${number}`,
    number,
    stageId: "groups",
    groupId: null,
    round: 1,
    field: 1,
    scheduledAt: `2027-01-09T${time}`,
    status: "scheduled",
    startedAt: null,
    finishedAt: null,
    expectedAt: null,
    expectedNotBefore: false,
    home: { kind: "team", teamId: `t${2 * number - 1}` },
    away: { kind: "team", teamId: `t${2 * number}` },
    score: null,
    penalties: null,
    needsPenalties: false,
    decides: null,
    ...progress,
  });

  it("shows the hint for a live match past its time without a new event", async () => {
    // 09:29 in Vienna: match 1 runs 14 minutes, within its 10 minutes plus 5.
    vi.useFakeTimers({ now: new Date("2027-01-09T09:29:00+01:00") });
    const page = await openAdmin({
      step: "overview",
      teams: 4,
      stages: [stage],
      matches: [
        match(1, "09:00", {
          status: "live",
          startedAt: "2027-01-09T09:15",
          score: { home: 0, away: 0 },
        }),
        match(2, "09:12", {}),
      ],
    });
    const hints = () =>
      page.step.find((n) => n.classList.contains("next-overdue")).map((n) => n.text());
    expect(hints()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hints()).toEqual(["Spiel 1 läuft seit 15 Min.Zum Abpfiff"]);
  });
});

describe("expected times setting", () => {
  const checkbox = (page: Awaited<ReturnType<typeof openAdmin>>) => {
    const [box] = page.control("showExpectedTimes");
    if (!box) throw new Error("no expected times checkbox");
    return box;
  };
  const submit = (page: Awaited<ReturnType<typeof openAdmin>>) =>
    page.step.find((n) => n.tag === "form")[0]?.fire("submit");

  it("sits in the Mehr Einstellungen fold, on for a tournament that never chose", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [advanced] = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    expect(advanced?.find((n) => n.attrs.name === "showExpectedTimes")).toHaveLength(1);
    expect(advanced?.text()).toContain("Voraussichtliche Zeiten zeigen");
    expect(checkbox(page).checked).toBe(true);
  });

  it("saves the switch with the details", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    checkbox(page).checked = false;
    await submit(page);
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toMatchObject({ type: "updateDetails", showExpectedTimes: false });
  });
});

describe("settings step", () => {
  it("folds the rare settings into the Mehr Einstellungen fold, closed, and offers the time zone as a select", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [advanced] = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    expect(advanced?.open).toBe(false);
    expect(advanced?.text()).toContain("Mehr Einstellungen");
    const inside = (name: string) => (advanced?.find((n) => n.attrs.name === name).length ?? 0) > 0;
    for (const name of ["timezone", "sponsorName", "sponsorLogo", "hideRanking"]) {
      expect(inside(name), name).toBe(true);
    }
    for (const name of ["name", "date", "time", "venue", "win", "draw", "loss"]) {
      expect(inside(name), name).toBe(false);
    }
    const zone = page.control("timezone")[0];
    expect(zone?.tag).toBe("select");
    expect(zone?.value).toBe("Europe/Vienna");
    expect(zone?.options.map((o) => o.attrs.value)).toContain("Europe/Berlin");
  });

  it("opens the Mehr Einstellungen fold when a field inside it is wrong, and leaves it closed for any other", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [advanced] = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    const [form] = page.step.find((n) => n.tag === "form");
    await form?.fire("invalid", { target: page.control("name")[0] });
    expect(advanced?.open).toBe(false);
    await form?.fire("invalid", { target: page.control("sponsorLogo")[0] });
    expect(advanced?.open).toBe(true);
  });

  it("says in German that the logo address must start with https, and takes it back when it does", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [logo] = page.control("sponsorLogo");
    if (!logo) throw new Error("no logo field");
    expect(logo.validationMessage).toBe("");
    logo.value = "http://example.org/logo.png";
    await logo.fire("input");
    expect(logo.validationMessage).toBe(
      "Die Logo-Adresse muss mit https:// beginnen, zum Beispiel https://example.org/logo.png.",
    );
    logo.value = "https://example.org/logo.png";
    await logo.fire("input");
    expect(logo.validationMessage).toBe("");
  });

  it("says the ranking hint in one short sentence", async () => {
    const page = await openAdmin({ step: "settings" });
    const hint = page.step.find(
      (n) => n.attrs.class === "hint" && n.text().startsWith("Für Nachwuchs"),
    )[0];
    expect(hint?.text().split(/[.!?]/).filter(Boolean)).toHaveLength(1);
  });
});

describe("publish step", () => {
  it("lists what is missing and keeps the publish button off", async () => {
    const page = await openAdmin({ step: "publish", publishMissing: ["teams", "plan"] });
    expect(page.text()).toContain("Vor dem Veröffentlichen fehlt noch:");
    expect(page.text()).toContain("Teams: Lege im Schritt Teams die Mannschaften an.");
    expect(page.text()).toContain("Spielplan: Lege im Schritt Gruppen");
    expect(page.button("Veröffentlichen")?.disabled).toBe(true);
  });

  it("does not claim that there are no problems while teams or the plan are missing", async () => {
    const page = await openAdmin({ step: "publish", publishMissing: ["teams", "plan"] });
    expect(page.text()).toContain("Noch nicht geprüft: Lege erst Teams und Spielplan an.");
    expect(page.text()).not.toContain("Keine Probleme gefunden.");
  });

  it("says that the check found nothing once the plan is there", async () => {
    const page = await openAdmin({ step: "publish", teams: 4 });
    expect(page.text()).toContain("Keine Probleme gefunden.");
    expect(page.text()).not.toContain("Noch nicht geprüft");
  });

  it("says that there are problems when none of them has a text", async () => {
    const page = await openAdmin({
      step: "publish",
      teams: 4,
      issues: [{ code: "codeOfANewerServer", severity: "error" }],
    });
    expect(page.text()).toContain("Es gibt Probleme, die sich hier nicht beschreiben lassen.");
    expect(page.text()).not.toContain("Keine Probleme gefunden.");
  });

  it("shows the known problems and says that there are more when one has no text", async () => {
    const page = await openAdmin({
      step: "publish",
      teams: 4,
      issues: [
        { code: "duplicateMatchNumber", severity: "error" },
        { code: "codeOfANewerServer", severity: "error" },
      ],
    });
    expect(page.text()).toContain("Zwei Spiele haben dieselbe Nummer.");
    expect(page.text()).toContain("Es gibt Probleme, die sich hier nicht beschreiben lassen.");
  });

  it("offers the publish button when nothing is missing", async () => {
    const page = await openAdmin({ step: "publish", teams: 4 });
    expect(page.text()).not.toContain("fehlt noch");
    expect(page.button("Veröffentlichen")?.disabled).toBe(false);
  });
});

describe("problemsState", () => {
  const ui = messagesFor("de").ui;
  const known = { code: "duplicateMatchNumber", severity: "error" };
  const unknown = { code: "codeOfANewerServer", severity: "error" };

  it.each([
    ["teams or plan are missing", { publishMissing: ["plan"], issues: [] }, "notChecked"],
    ["missing wins over issues", { publishMissing: ["teams"], issues: [known] }, "notChecked"],
    ["nothing is wrong", { publishMissing: [], issues: [] }, "none"],
    ["an issue has a text", { publishMissing: [], issues: [unknown, known] }, "list"],
    ["no issue has a text", { publishMissing: [], issues: [unknown] }, "unknown"],
  ])("answers for the case: %s", (_case, snapshot, expected) => {
    expect(problemsState(snapshot, ui)).toBe(expected);
  });
});

describe("issueItems", () => {
  const ui = messagesFor("de").ui;
  const known = { code: "duplicateMatchNumber", severity: "error" };
  const unknown = { code: "codeOfANewerServer", severity: "warning" };

  it("lists a known issue by its text", () => {
    expect(issueItems([known], ui)).toEqual([
      { severity: "error", line: ui.issueTexts.duplicateMatchNumber },
    ]);
  });

  it("adds the generic sentence once, last, for issues without a text", () => {
    const items = issueItems([unknown, known, unknown], ui);
    expect(items.map((i) => i.line)).toEqual([
      ui.issueTexts.duplicateMatchNumber,
      ui.issues.unknown,
    ]);
    expect(items[1]?.severity).toBe("warning");
  });

  it("lists nothing for no issues", () => {
    expect(issueItems([], ui)).toEqual([]);
  });
});

describe("logoValidity", () => {
  it.each([
    ["an empty field", "", ""],
    ["an https address", "https://example.org/logo.png", ""],
    ["an http address", "http://example.org/logo.png", "wrong"],
    ["no scheme", "example.org/logo.png", "wrong"],
    ["only the scheme", "https://", "wrong"],
  ])("answers for %s", (_case, value, expected) => {
    expect(logoValidity(value, "wrong")).toBe(expected);
  });
});

describe("revealInvalid", () => {
  const box = () => {
    const details = new FakeNode("details");
    const inside = new FakeNode("input");
    details.append(inside);
    return { details, inside };
  };

  it("opens the closed box that holds the control", () => {
    const { details, inside } = box();
    revealInvalid(inside);
    expect(details.open).toBe(true);
  });

  it("does nothing for a control outside a box", () => {
    const { details } = box();
    revealInvalid(new FakeNode("input"));
    expect(details.open).toBe(false);
  });
});

describe("activity step", () => {
  it("writes each entry as a sentence", async () => {
    const entry = {
      seq: 2,
      at: "2027-01-09T09:30:00Z",
      actor: { kind: "helper", linkId: "link-1" },
      type: "goal",
      subject: "m1",
      command: { type: "goal", matchId: "m1", side: "home", delta: 1 },
      after: { status: "live", score: { home: 1, away: 0 }, penalties: null },
    };
    const match = {
      id: "m1",
      number: 16,
      field: 1,
      home: { kind: "team", teamId: "t1" },
      away: { kind: "team", teamId: "t2" },
    };
    const page = await openAdmin({
      step: "audit",
      teams: 2,
      matches: [match],
      auditEntries: [entry],
      helperLinks: [
        { id: "link-1", label: "Feld 1", createdAt: "2027-01-09T08:00:00Z", revokedAt: null },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.step.text()).toContain("Helfer Feld 1: Tor für FC Team 1, Spiel 16, jetzt 1:0");
    expect(page.step.text()).not.toContain("goal");
  });
});

describe("word for a playing area", () => {
  const GROUP_STAGE = {
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 12,
    pauseMinutes: 2,
    fields: 4,
  };
  const onFields = (fields: number[]) =>
    fields.map((field, i) => ({
      id: `m${i + 1}`,
      number: i + 1,
      stageId: "groups",
      groupId: "A",
      field,
      scheduledAt: "2027-01-09T09:00",
      status: "scheduled",
      home: { kind: "team", teamId: "t1" },
      away: { kind: "team", teamId: "t2" },
      score: null,
      penalties: null,
    }));
  const tables = (fields: number[], more: Partial<Options> = {}): Options => ({
    step: "schedule",
    teams: 2,
    stages: [GROUP_STAGE],
    groups: [{ id: "A", stageId: "groups", name: "Gruppe A", entrants: [] }],
    matches: onFields(fields),
    fieldNoun: "table",
    ...more,
  });

  it("offers Feld, Tisch and Platz next to the hidden ranking, set to the stored word", async () => {
    const page = await openAdmin({ step: "settings", teams: 0, fieldNoun: "table" });
    const [advanced] = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    const [select] = advanced?.find((n) => n.attrs.name === "fieldNoun") ?? [];
    expect(select?.tag).toBe("select");
    expect(select?.value).toBe("table");
    expect(select?.options.map((o) => [o.attrs.value, o.text()])).toEqual([
      ["field", "Feld"],
      ["table", "Tisch"],
      ["court", "Platz"],
    ]);
  });

  it("gives the word its own heading in the fold and names it in the fold's hint", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [advanced] = page.step.find((n) => n.tag === "details" && n.attrs.class === "advanced");
    const headings = advanced?.find((n) => n.tag === "h3").map((n) => n.text());
    expect(headings).toEqual(["Spielfläche", "Sponsor"]);
    expect(advanced?.find((n) => n.attrs.class === "hint")[0]?.text()).toBe(
      "Zeitzone, Spielfläche, Sponsor, Rangliste und voraussichtliche Zeiten.",
    );
    const inOrder = advanced?.find((n) => n.tag === "h3" || n.attrs.name === "fieldNoun");
    expect(inOrder?.map((n) => n.attrs.name ?? n.text())).toEqual([
      "Spielfläche",
      "fieldNoun",
      "Sponsor",
    ]);
  });

  it("starts on Feld for a tournament that never chose a word", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    expect(page.control("fieldNoun")[0]?.value).toBe("field");
  });

  it("saves the chosen word with the details", async () => {
    const page = await openAdmin({ step: "settings", teams: 0 });
    const [select] = page.control("fieldNoun");
    if (!select) throw new Error("no word select");
    select.value = "court";
    await page.step.find((n) => n.tag === "form")[0]?.fire("submit");
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toMatchObject({ type: "updateDetails", fieldNoun: "court" });
  });

  it("keeps the chosen word in the select when the room refuses the save", async () => {
    const page = await openAdmin({ step: "settings", teams: 0, fieldNoun: "table" });
    page.room.refuseOnce.set("updateDetails", "badRequest");
    const [select] = page.control("fieldNoun");
    if (!select) throw new Error("no word select");
    select.value = "court";
    await page.step.find((n) => n.tag === "form")[0]?.fire("submit");
    expect(page.sent).toHaveLength(1);
    expect(page.control("fieldNoun")[0]?.value).toBe("court");
  });

  it("sends nothing when the word and the rest stay as stored", async () => {
    const page = await openAdmin({ step: "settings", teams: 0, fieldNoun: "table" });
    await page.step.find((n) => n.tag === "form")[0]?.fire("submit");
    expect(page.sent).toEqual([]);
  });

  it("heads the schedule column Tisch and names the table in chips and conflicts", async () => {
    const page = await openAdmin(
      tables([1, 2, 3, 4], {
        conflicts: [{ kind: "fieldOverlap", matchId: "m2", detail: "m1" }],
      }),
    );
    const heads = page.step.find((n) => n.tag === "th").map((n) => n.text());
    expect(heads).toContain("Tisch");
    expect(heads).not.toContain("Feld");
    expect(page.step.find((n) => n.attrs.class === "field-chip").map((n) => n.text())).toEqual([
      "Tisch 1",
      "Tisch 2",
      "Tisch 3",
      "Tisch 4",
    ]);
    expect(page.text()).toContain("Spiel 2: Tisch 2 ist schon mit Spiel 1 belegt.");
  });

  it("names no table in the schedule of a tournament with one table", async () => {
    const page = await openAdmin(tables([1, 1]));
    expect(page.step.find((n) => n.attrs.class === "field-chip")).toEqual([]);
    expect(page.text()).not.toContain("Tisch 1");
  });

  it("names no table in the conflict of a tournament with one table", async () => {
    const page = await openAdmin(
      tables([1, 1], { conflicts: [{ kind: "fieldOverlap", matchId: "m2", detail: "m1" }] }),
    );
    expect(page.text()).toContain("Spiel 2 überschneidet sich mit Spiel 1.");
  });

  describe("a tournament with one playing area", () => {
    const CONFLICT_KINDS = [
      "participantOverlap",
      "fieldOverlap",
      "sourceNotFinished",
      "sourceUnchecked",
    ];
    const ISSUE_CODES = Object.keys(
      (JSON.parse(uiCatalogJson("de")) as { issueTexts: Record<string, string> }).issueTexts,
    );
    // "Tisch 1", "Feld 12", "Court 3" and the short names "T1", "F1", "P1", "C1".
    const FIELD_LABEL = /\b(Feld|Tisch|Platz|Field|Table|Court)\s+\d|\b[FTPC]\d\b/;
    const conflicts = CONFLICT_KINDS.map((kind) => ({ kind, matchId: "m2", detail: "m1" }));
    const issues = ISSUE_CODES.map((code) => ({
      severity: "warning",
      code,
      message: "",
      subject: "m2",
    }));

    it("catches a field label when one is there", () => {
      expect("Spiel 2: Tisch 1 ist schon mit Spiel 1 belegt.").toMatch(FIELD_LABEL);
      expect("Platz 2").toMatch(FIELD_LABEL);
      expect("T3").toMatch(FIELD_LABEL);
      expect("Zahl der Tische").not.toMatch(FIELD_LABEL);
    });

    it.each(
      ["field", "table", "court"].flatMap((noun) =>
        ["schedule", "publish"].map((step) => [noun, step] as const),
      ),
    )("with the word %s the %s step names no playing area", async (noun, step) => {
      const page = await openAdmin(tables([1, 1], { step, fieldNoun: noun, conflicts, issues }));
      // Each sentence the step shows for a conflict or an issue is on the page.
      const sentences = page.step.find((n) => n.tag === "li" && n.attrs.class === "warning");
      expect(sentences).toHaveLength(
        step === "schedule" ? CONFLICT_KINDS.length + ISSUE_CODES.length : ISSUE_CODES.length,
      );
      expect(page.text()).not.toMatch(FIELD_LABEL);
    });
  });

  it("asks for the number of tables in the groups step", async () => {
    const page = await openAdmin({ ...tables([1, 2]), step: "groups" });
    expect(page.text()).toContain("Spielzeit, Pause und Tische");
    const [count] = page.control("fields");
    expect(count?.parent?.text()).toContain("Tische");
  });
});

describe("match words of the organiser pages", () => {
  /** Each word a tournament can choose or leave out, with the match words it reads. */
  const NOUNS: [string | undefined, "football" | "neutral"][] = [
    ["field", "football"],
    ["table", "neutral"],
    ["court", "neutral"],
    [undefined, "football"],
  ];
  const WORDS = {
    football: {
      start: "Anpfiff",
      finish: "Abpfiff",
      overdue: "Spiel 1 läuft seit 20 Min. Abpfiff vergessen?Zum Abpfiff",
      criterion: "Tordifferenz",
      issue: "Neunmeterschießen",
      sentence: "Helfer Feld 1: Tor für FC Team 1, Spiel 16, jetzt 1:0",
    },
    neutral: {
      start: "Start",
      finish: "Schluss",
      overdue: "Spiel 1 läuft seit 20 Min. Schluss vergessen?Zum Spielende",
      criterion: "Punktdifferenz",
      issue: "Entscheidung",
      sentence: "Helfer Feld 1: Punkt für FC Team 1, Spiel 16, jetzt 1:0",
    },
  } as const;
  const STAGE = {
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 10,
    pauseMinutes: 2,
    fields: 1,
    legs: 1,
  };
  const match = (number: number, time: string, progress: object = {}) => ({
    id: `m${number}`,
    number,
    stageId: "groups",
    groupId: null,
    round: 1,
    field: 1,
    scheduledAt: `2027-01-09T${time}`,
    status: "scheduled",
    startedAt: null,
    finishedAt: null,
    expectedAt: null,
    expectedNotBefore: false,
    home: { kind: "team", teamId: `t${2 * number - 1}` },
    away: { kind: "team", teamId: `t${2 * number}` },
    score: null,
    penalties: null,
    needsPenalties: false,
    decides: null,
    ...progress,
  });
  const LIVE = { status: "live", startedAt: "2027-01-09T09:15", score: { home: 0, away: 0 } };
  afterEach(() => vi.useRealTimers());

  describe.each(NOUNS)("a tournament with the word %s", (fieldNoun, vocabulary) => {
    const words = WORDS[vocabulary];
    const base = { teams: 4, stages: [STAGE], ...(fieldNoun ? { fieldNoun } : {}) };

    it("names start and end on the buttons of the results step", async () => {
      const page = await openAdmin({
        ...base,
        step: "results",
        matches: [match(1, "09:00", LIVE), match(2, "09:12")],
      });
      expect(page.button(words.start)).toBeDefined();
      expect(page.button(words.finish)).toBeDefined();
    });

    it("names the end in the hint of a live match past its time", async () => {
      vi.useFakeTimers({ now: new Date("2027-01-09T09:35:00+01:00") });
      const page = await openAdmin({
        ...base,
        step: "overview",
        matches: [match(1, "09:00", LIVE), match(2, "09:12")],
      });
      const hints = page.step.find((n) => n.classList.contains("next-overdue"));
      expect(hints.map((n) => n.text())).toEqual([words.overdue]);
    });

    it("names the tie-break criterion in the settings step", async () => {
      const page = await openAdmin({ ...base, step: "settings" });
      expect(page.text()).toContain(words.criterion);
    });

    it("writes a goal of the activity log with the words of the tournament", async () => {
      const entry = {
        seq: 2,
        at: "2027-01-09T09:30:00Z",
        actor: { kind: "helper", linkId: "link-1" },
        type: "goal",
        subject: "m1",
        command: { type: "goal", matchId: "m1", side: "home", delta: 1 },
        after: { status: "live", score: { home: 1, away: 0 }, penalties: null },
      };
      const page = await openAdmin({
        ...base,
        step: "audit",
        matches: [
          {
            id: "m1",
            number: 16,
            field: 1,
            home: { kind: "team", teamId: "t1" },
            away: { kind: "team", teamId: "t2" },
          },
        ],
        auditEntries: [entry],
        helperLinks: [
          { id: "link-1", label: "Feld 1", createdAt: "2027-01-09T08:00:00Z", revokedAt: null },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(page.step.text()).toContain(words.sentence);
    });

    it("names the decider in the problem list of the publish step", async () => {
      const page = await openAdmin({
        ...base,
        step: "publish",
        issues: [{ severity: "warning", code: "undecidedKnockout", message: "", subject: "m2" }],
      });
      const sentences = page.step.find((n) => n.tag === "li" && n.attrs.class === "warning");
      expect(sentences.map((n) => n.text()).join(" ")).toContain(words.issue);
    });
  });
});

describe("Abpfiff of a results row with a typed score", () => {
  const GROUP = { id: "A", stageId: "groups", name: "Gruppe A", entrants: [] };
  /** A live group match: a level score may end it. */
  const live = (number = 1, score = { home: 1, away: 1 }) => ({
    id: `m${number}`,
    number,
    stageId: "groups",
    groupId: "A",
    round: 1,
    field: 1,
    scheduledAt: "2027-01-09T09:00",
    status: "live",
    startedAt: "2027-01-09T09:00",
    finishedAt: null,
    expectedAt: null,
    expectedNotBefore: false,
    home: { kind: "team", teamId: `t${2 * number - 1}` },
    away: { kind: "team", teamId: `t${2 * number}` },
    score,
    penalties: null,
    needsPenalties: false,
    decides: null,
  });
  /** A live knockout match: outside every group, so a level score needs a shoot-out. */
  const knockout = (score: Score) => ({
    ...live(1, score),
    groupId: null,
    needsPenalties: score.home === score.away,
  });
  const openResults = (...matches: object[]) =>
    openAdmin({
      step: "results",
      teams: 4,
      groups: [GROUP],
      matches: matches.length > 0 ? matches : [live()],
    });
  type Page = Awaited<ReturnType<typeof openAdmin>>;
  const rowOf = (page: Page, id: string) =>
    page.step.find((n) => n.tag === "tr" && n.attrs["data-match"] === id)[0]!;
  const inputOf = (page: Page, name: string, id = "m1") =>
    rowOf(page, id).find((n) => n.attrs.name === name)[0]!;
  const type = (page: Page, home: string, away: string, id = "m1") => {
    inputOf(page, "s-home", id).type(home);
    inputOf(page, "s-away", id).type(away);
  };
  const shown = (page: Page) => [inputOf(page, "s-home").value, inputOf(page, "s-away").value];
  const kinds = (page: Page) => page.sent.map((c) => c.type);
  const RESET = "Spiel {n} wurde geändert. Deine Eingabe dort wurde zurückgesetzt.";

  it("turns browser autofill off on every score input of a results row", async () => {
    const page = await openResults(knockout({ home: 1, away: 1 }));
    const names = ["s-home", "s-away", "p-home", "p-away"];
    expect(names.map((name) => inputOf(page, name).attrs.autocomplete)).toEqual(
      names.map(() => "off"),
    );
  });

  it("saves the typed score and then ends the match with it", async () => {
    const page = await openResults();
    type(page, "2", "1");
    await page.button("Abpfiff")?.fire("click");
    expect(page.sent.map((c) => [c.type, c.score])).toEqual([
      ["setScore", { home: 2, away: 1 }],
      ["finishMatch", undefined],
    ]);
    expect(page.room.matches[0]).toMatchObject({ status: "final", score: { home: 2, away: 1 } });
  });

  it("only ends the match when the typed score is the saved one", async () => {
    const page = await openResults();
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["finishMatch"]);
  });

  it.each([
    ["an emptied field", "", "1"],
    ["a negative number", "-1", "1"],
    ["a number above 99", "100", "1"],
    ["a fraction", "1.5", "1"],
  ])("sends nothing for %s, keeps the match live and says why", async (_name, home, away) => {
    const page = await openResults();
    type(page, home, away);
    await page.button("Abpfiff")?.fire("click");
    expect(page.sent).toEqual([]);
    expect(page.room.matches[0]).toMatchObject({ status: "live" });
    expect(page.notice()).toBe(
      "Abpfiff nicht gesendet: Das Ergebnis braucht zwei ganze Zahlen von 0 bis 99.",
    );
    expect(page.control("s-home")[0]!.value).toBe(home);
  });

  it("sends no Abpfiff when the room refuses the score, and keeps the typed score", async () => {
    const page = await openResults();
    page.room.refuseOnce.set("setScore", "matchFinal");
    type(page, "2", "1");
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["setScore"]);
    expect(page.room.matches[0]).toMatchObject({ status: "live", score: { home: 1, away: 1 } });
    expect(page.notice()).toContain("Das Spiel ist schon beendet");
    expect(shown(page)).toEqual(["2", "1"]);
  });

  it("keeps Abpfiff off while the match needs a shoot-out", async () => {
    const page = await openResults(knockout({ home: 1, away: 1 }));
    expect(page.button("Abpfiff")?.attrs.disabled).toBeDefined();
  });

  it("shows one Gespeichert for the score and the Abpfiff together", async () => {
    const page = await openResults();
    type(page, "2", "1");
    await page.button("Abpfiff")?.fire("click");
    expect(page.notice()).toBe("Gespeichert.");
    expect(page.step.find((n) => n.tag === "tr" && n.classList.contains("final"))).toHaveLength(1);
  });

  it("sends the Abpfiff with the version the score answer returned", async () => {
    const page = await openResults();
    type(page, "2", "1");
    await page.button("Abpfiff")?.fire("click");
    expect(page.sent.map((c) => c.expectedVersion)).toEqual([10, 11]);
  });

  it("saves a level score in a knockout match, keeps it live and turns Abpfiff off", async () => {
    const page = await openResults(knockout({ home: 1, away: 0 }));
    type(page, "2", "2");
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["setScore", "finishMatch"]);
    expect(page.room.matches[0]).toMatchObject({ status: "live", score: { home: 2, away: 2 } });
    expect(shown(page)).toEqual(["2", "2"]);
    expect(page.button("Abpfiff")?.attrs.disabled).toBeDefined();
    expect(page.notice()).toBe(
      "Das Spiel steht unentschieden. Trage zuerst das Neunmeterschießen ein.",
    );
  });

  it("ends the match with a helper's goal that came in while the organiser typed nothing", async () => {
    const page = await openResults();
    page.room.helperGoal("m1", "home");
    page.liveUpdate();
    expect(shown(page)).toEqual(["2", "1"]);
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["finishMatch"]);
    expect(page.room.matches[0]).toMatchObject({ status: "final", score: { home: 2, away: 1 } });
  });

  it("drops a typed score when a helper's goal changes the match, and then ends it with the goal", async () => {
    const page = await openResults();
    type(page, "3", "1");
    page.room.helperGoal("m1", "home");
    page.liveUpdate();
    expect(page.notice()).toBe(RESET.replace("{n}", "1"));
    expect(shown(page)).toEqual(["2", "1"]);
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["finishMatch"]);
    expect(page.room.matches[0]).toMatchObject({ status: "final", score: { home: 2, away: 1 } });
  });

  it("shows a helper's goal without a notice in a field the organiser typed back to its value", async () => {
    const page = await openResults();
    inputOf(page, "s-home").type("3");
    inputOf(page, "s-home").type("1");
    page.room.helperGoal("m1", "home");
    page.liveUpdate();
    expect(page.notice()).toBe("");
    expect(shown(page)).toEqual(["2", "1"]);
  });

  it("does not end the match when a helper's goal the page has not seen yet makes the typed score stale", async () => {
    const page = await openResults();
    type(page, "3", "1");
    page.room.helperGoal("m1", "home");
    await page.button("Abpfiff")?.fire("click");
    expect(page.sent.map((c) => [c.type, c.expectedVersion])).toEqual([["setScore", 10]]);
    expect(page.room.matches[0]).toMatchObject({ status: "live", score: { home: 2, away: 1 } });
    expect(page.notice()).toContain("Jemand hat das Turnier inzwischen geändert.");
  });

  it("leaves a step the organiser opened meanwhile alone when only the Abpfiff is refused", async () => {
    const page = await openResults(knockout({ home: 1, away: 0 }));
    page.room.meanwhile = (command) => {
      if (command.type !== "setScore") return;
      page.openStep("settings");
      page.control("name")[0]!.value = "Neuer Name";
    };
    type(page, "2", "2");
    await page.button("Abpfiff")?.fire("click");
    expect(kinds(page)).toEqual(["setScore", "finishMatch"]);
    expect(page.control("name")[0]?.value).toBe("Neuer Name");
  });

  it("names a typed score that a goal on another device dropped instead of saying Gespeichert", async () => {
    const page = await openResults(live(1), live(2));
    type(page, "3", "1", "m2");
    page.room.meanwhile = () => page.room.helperGoal("m2", "home");
    const finish = rowOf(page, "m1").find((n) => n.tag === "button" && n.text() === "Abpfiff");
    await finish[0]?.fire("click");
    expect(kinds(page)).toEqual(["finishMatch"]);
    expect(page.notice()).toBe(RESET.replace("{n}", "2"));
  });

  describe("a results row with a command on its way", () => {
    const buttonOf = (page: Page, text: string, id = "m1") =>
      rowOf(page, id).find((n) => n.tag === "button" && n.text() === text)[0]!;

    it("sends the commands of one Abpfiff for a double click", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const finish = buttonOf(page, "Abpfiff");
      await Promise.all([finish.fire("click"), finish.fire("click")]);
      expect(kinds(page)).toEqual(["setScore", "finishMatch"]);
      expect(page.room.matches[0]).toMatchObject({ status: "final", score: { home: 2, away: 1 } });
      expect(page.notice()).toBe("Gespeichert.");
    });

    it("marks the row as busy while its command is on its way, and not after the answer", async () => {
      const page = await openResults(live(1), live(2));
      const busy: (string | undefined)[] = [];
      page.room.meanwhile = () => {
        busy.push(rowOf(page, "m1").attrs["aria-busy"]);
        // A goal on another device draws the rows again while the command is on its way.
        page.room.helperGoal("m2", "home");
        page.liveUpdate();
        busy.push(rowOf(page, "m1").attrs["aria-busy"]);
      };
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(busy).toEqual(["true", "true"]);
      expect(rowOf(page, "m1").attrs["aria-busy"]).toBeUndefined();
    });

    it("takes the next click of a row after the room refused its command", async () => {
      const page = await openResults();
      page.room.refuseOnce.set("setScore", "matchFinal");
      type(page, "2", "1");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(kinds(page)).toEqual(["setScore", "setScore"]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 2, away: 1 } });
      expect(rowOf(page, "m1").attrs["aria-busy"]).toBeUndefined();
    });

    it("keeps another row usable while one row waits for its answer", async () => {
      const page = await openResults(live(1), live(2));
      type(page, "2", "0", "m1");
      type(page, "0", "3", "m2");
      let other: Promise<void> | undefined;
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        other = buttonOf(page, "Ergebnis setzen", "m2").fire("click");
      };
      await buttonOf(page, "Ergebnis setzen", "m1").fire("click");
      await other;
      expect(page.sent.map((c) => [c.type, c.matchId])).toEqual([
        ["setScore", "m1"],
        ["setScore", "m2"],
      ]);
      expect(page.room.matches.map((m) => m.score)).toEqual([
        { home: 2, away: 0 },
        { home: 0, away: 3 },
      ]);
    });

    const scheduled = () => ({
      ...live(1, null as unknown as Score),
      status: "scheduled",
      startedAt: null,
    });
    it.each([
      ["Anpfiff", scheduled, ["startMatch"]],
      ["Ergebnis setzen", () => live(1), ["setScore"]],
      ["Neunmeter speichern", () => knockout({ home: 1, away: 1 }), ["setPenalties"]],
      ["Rückgängig", () => live(1), ["undo"]],
      ["Abpfiff", () => live(1), ["finishMatch"]],
    ])("sends the commands of %s once for a double click", async (label, match, sent) => {
      const page = await openResults(match());
      const target = buttonOf(page, label);
      await Promise.all([target.fire("click"), target.fire("click")]);
      expect(kinds(page)).toEqual(sent);
    });

    const statusOf = (page: Page, id = "m1") =>
      rowOf(page, id).find((n) => n.classList.contains("row-status"))[0]!;
    const cueOf = (page: Page, id = "m1") => ({
      busy: rowOf(page, id).attrs["aria-busy"],
      status: statusOf(page, id).text() || null,
      buttons: rowOf(page, id)
        .find((n) => n.tag === "button")
        .map((n) => n.text()),
    });
    const BUTTONS = ["Ergebnis setzen", "Abpfiff", "Rückgängig"];

    it("shows Wird gespeichert under the same buttons while the command is on its way", async () => {
      const page = await openResults(live(1), live(2));
      const cues: object[] = [];
      page.room.meanwhile = () => {
        cues.push(cueOf(page));
        // A goal on another device draws the rows again while the command is on its way.
        page.room.helperGoal("m2", "home");
        page.liveUpdate();
        cues.push(cueOf(page));
      };
      expect(cueOf(page)).toEqual({ busy: undefined, status: null, buttons: BUTTONS });
      await buttonOf(page, "Ergebnis setzen").fire("click");
      const waiting = { busy: "true", status: "Wird gespeichert …", buttons: BUTTONS };
      expect(cues).toEqual([waiting, waiting]);
      expect(cueOf(page)).toEqual({ busy: undefined, status: null, buttons: BUTTONS });
      expect(cueOf(page, "m2").status).toBeNull();
    });

    /**
     * Types a score during the wait for the row's first command and clicks a button again. `after`
     * runs next, still during the wait.
     */
    const changeDuringWait = (
      page: Page,
      home: string,
      away: string,
      { label = "Ergebnis setzen", after = () => {} } = {},
    ) => {
      const second: { click?: Promise<void>; cue?: object } = {};
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        type(page, home, away);
        second.click = buttonOf(page, label).fire("click");
        second.cue = cueOf(page);
        after();
      };
      return second;
    };

    it("saves a score changed during the wait right after the first answer", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const second = changeDuringWait(page, "3", "1");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(second.cue).toMatchObject({ status: "Wird gespeichert … Deine Änderung folgt." });
      expect(page.sent.map((c) => [c.type, c.score, c.expectedVersion])).toEqual([
        ["setScore", { home: 2, away: 1 }, 10],
        ["setScore", { home: 3, away: 1 }, 11],
      ]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 3, away: 1 } });
      expect(shown(page)).toEqual(["3", "1"]);
      expect(page.notice()).toBe("Gespeichert.");
      expect(cueOf(page).status).toBeNull();
    });

    it("shows the changed score in the row between the first answer and the second", async () => {
      const page = await openResults();
      type(page, "2", "0");
      const between: string[][] = [];
      const notices: string[] = [];
      const second = changeDuringWait(page, "3", "1", {
        after: () => {
          // Runs when the second command leaves, after the first answer drew the row again.
          page.room.meanwhile = () => {
            between.push(shown(page));
            notices.push(page.notice());
          };
        },
      });
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(between).toEqual([["3", "1"]]);
      expect(notices).not.toContain(RESET.replace("{n}", "1"));
      expect(page.room.matches[0]).toMatchObject({ score: { home: 3, away: 1 } });
    });

    it("sends an Abpfiff clicked during the wait after the score, with the score typed at the click", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const second = changeDuringWait(page, "2", "1", { label: "Abpfiff" });
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(kinds(page)).toEqual(["setScore", "setScore", "finishMatch"]);
      expect(page.room.matches[0]).toMatchObject({ status: "final", score: { home: 2, away: 1 } });
    });

    it("does not send the changed score when the room refuses the first, and keeps it typed", async () => {
      const page = await openResults();
      page.room.refuseOnce.set("setScore", "matchFinal");
      type(page, "2", "1");
      const second = changeDuringWait(page, "3", "1");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(kinds(page)).toEqual(["setScore"]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 1, away: 1 } });
      expect(page.notice()).toContain("Das Spiel ist schon beendet");
      expect(shown(page)).toEqual(["3", "1"]);
      expect(cueOf(page).busy).toBeUndefined();
    });

    it("does not send the changed score after a conflict, and keeps the typed half for a retry", async () => {
      const page = await openResults();
      type(page, "2", "1");
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        // A helper's goal the page has not seen yet makes the first command stale. It changes
        // the side the organiser did not touch, so that side shows the helper's goal.
        page.room.helperGoal("m1", "away");
        type(page, "4", "1");
        void buttonOf(page, "Ergebnis setzen").fire("click");
      };
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(kinds(page)).toEqual(["setScore"]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 1, away: 2 } });
      expect(page.notice()).toContain("Jemand hat das Turnier inzwischen geändert.");
      expect(shown(page)).toEqual(["4", "2"]);
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(page.room.matches[0]).toMatchObject({ score: { home: 4, away: 2 } });
    });

    it("shows a helper's goal on the half the organiser did not type after a conflict, and a retry keeps it", async () => {
      const page = await openResults();
      inputOf(page, "s-home").type("4");
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        page.room.helperGoal("m1", "away");
      };
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(shown(page)).toEqual(["4", "2"]);
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(page.room.matches[0]).toMatchObject({ score: { home: 4, away: 2 } });
    });

    it("draws the new state after a conflict when nothing was typed in the row", async () => {
      const page = await openResults();
      page.room.helperGoal("m1", "home");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(kinds(page)).toEqual(["setScore"]);
      expect(page.notice()).toContain("Jemand hat das Turnier inzwischen geändert.");
      expect(shown(page)).toEqual(["2", "1"]);
    });

    it("keeps a typed score after its own command was refused as a conflict", async () => {
      const page = await openResults();
      type(page, "3", "1");
      page.room.helperGoal("m1", "home");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(page.notice()).toContain("Jemand hat das Turnier inzwischen geändert.");
      expect(shown(page)).toEqual(["3", "1"]);
    });

    it("saves a score changed during the wait also when the organiser opened another step", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const second = changeDuringWait(page, "3", "1", {
        after: () => {
          page.openStep("settings");
          page.control("name")[0]!.value = "Neuer Name";
        },
      });
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(page.room.matches[0]).toMatchObject({ score: { home: 3, away: 1 } });
      expect(page.control("name")[0]?.value).toBe("Neuer Name");
    });

    it("keeps the status line of every row when nothing saves, so no row moves when a save starts", async () => {
      const page = await openResults(live(1), live(2));
      const lines: boolean[] = [];
      page.room.meanwhile = () => lines.push(statusOf(page).hidden, statusOf(page, "m2").hidden);
      lines.push(statusOf(page).hidden, statusOf(page, "m2").hidden);
      await buttonOf(page, "Ergebnis setzen").fire("click");
      lines.push(statusOf(page).hidden, statusOf(page, "m2").hidden);
      expect(lines).toEqual([false, false, false, false, false, false]);
      expect(statusOf(page).text()).toBe("");
    });

    it("keeps a change waiting in one row while another row saves", async () => {
      const page = await openResults(live(1), live(2));
      type(page, "2", "0", "m1");
      type(page, "0", "3", "m2");
      let other: Promise<void> | undefined;
      const second = changeDuringWait(page, "4", "0");
      const meanwhile = page.room.meanwhile!;
      page.room.meanwhile = (command) => {
        meanwhile(command);
        other = buttonOf(page, "Ergebnis setzen", "m2").fire("click");
      };
      await buttonOf(page, "Ergebnis setzen", "m1").fire("click");
      await Promise.all([other, second.click]);
      expect(page.room.matches.map((m) => m.score)).toEqual([
        { home: 4, away: 0 },
        { home: 0, away: 3 },
      ]);
      expect(shown(page)).toEqual(["4", "0"]);
    });
  });

  describe("a results row with a change from another device during the wait", () => {
    const buttonOf = (page: Page, text: string) =>
      rowOf(page, "m1").find((n) => n.tag === "button" && n.text() === text)[0]!;
    const CONFLICT = "Jemand hat das Turnier inzwischen geändert.";

    /**
     * `remote` runs right after the room took the row's first command, and the page gets its
     * state over the live connection before the answer. The answer carries the state right after
     * the first command, as the room builds it.
     */
    const remoteAfterFirst = (page: Page, remote: () => void) => {
      const room = page.room as unknown as {
        apply: (command: unknown) => unknown;
        snapshot: () => unknown;
      };
      const apply = room.apply.bind(room);
      const snapshot = room.snapshot.bind(room);
      let pending = false;
      room.apply = (command) => {
        room.apply = apply;
        pending = true;
        return apply(command);
      };
      room.snapshot = () => {
        const state = snapshot();
        if (pending) {
          pending = false;
          remote();
          page.liveUpdate();
        }
        return state;
      };
    };

    /** Types a score during the wait for the first command and clicks a button again. */
    const clickDuringWait = (page: Page, home: string, away: string, label = "Ergebnis setzen") => {
      const second: { click?: Promise<void> } = {};
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        type(page, home, away);
        second.click = buttonOf(page, label).fire("click");
      };
      return second;
    };

    it.each([
      ["only the home half", "3", "1", ["3", "2"]],
      ["both halves", "3", "0", ["3", "0"]],
    ])(
      "does not save a score queued with %s over a helper's goal, and keeps what the organiser changed",
      async (_, home, away, kept) => {
        const page = await openResults();
        type(page, "2", "1");
        const second = clickDuringWait(page, home, away);
        remoteAfterFirst(page, () => page.room.helperGoal("m1", "away"));
        await buttonOf(page, "Ergebnis setzen").fire("click");
        await second.click;
        expect(page.sent.map((c) => [c.type, c.score, c.expectedVersion])).toEqual([
          ["setScore", { home: 2, away: 1 }, 10],
          ["setScore", { home: Number(home), away: Number(away) }, 11],
        ]);
        expect(page.room.matches[0]).toMatchObject({ score: { home: 2, away: 2 } });
        expect(page.notice()).toContain(CONFLICT);
        expect(shown(page)).toEqual(kept);
        await buttonOf(page, "Ergebnis setzen").fire("click");
        expect(page.room.matches[0]).toMatchObject({
          score: { home: Number(kept[0]), away: Number(kept[1]) },
        });
      },
    );

    it("keeps a queued half that the organiser set back to the drawn value after a conflict", async () => {
      // Drawn 1:1. The first save sends 2:0, the queued score 4:1: its away 1 equals the drawn
      // value, but it is a change against the organiser's own save.
      const page = await openResults();
      type(page, "2", "0");
      const second = clickDuringWait(page, "4", "1");
      remoteAfterFirst(page, () => page.room.helperGoal("m1", "home"));
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(page.room.matches[0]).toMatchObject({ score: { home: 3, away: 0 } });
      expect(page.notice()).toContain(CONFLICT);
      expect(shown(page)).toEqual(["4", "1"]);
    });

    it("resets a score typed and not clicked during the wait when a helper's goal comes in", async () => {
      const page = await openResults();
      type(page, "2", "1");
      page.room.meanwhile = () => {
        page.room.meanwhile = null;
        type(page, "3", "1");
      };
      remoteAfterFirst(page, () => page.room.helperGoal("m1", "away"));
      await buttonOf(page, "Ergebnis setzen").fire("click");
      expect(page.room.matches[0]).toMatchObject({ score: { home: 2, away: 2 } });
      expect(shown(page)).toEqual(["2", "2"]);
      expect(page.notice()).toBe(RESET.replace("{n}", "1"));
    });

    it("saves a queued score when the helper's goal came in on another match", async () => {
      const page = await openResults(live(1), live(2));
      type(page, "2", "1");
      const second = clickDuringWait(page, "3", "1");
      remoteAfterFirst(page, () => page.room.helperGoal("m2", "away"));
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(page.room.matches[0]).toMatchObject({ score: { home: 3, away: 1 } });
      expect(page.notice()).toBe("Gespeichert.");
    });

    it("takes back the score saved just before with a Rückgängig clicked during the wait", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const second = clickDuringWait(page, "2", "1", "Rückgängig");
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(page.sent.map((c) => [c.type, c.entryVersion])).toEqual([
        ["setScore", undefined],
        ["undo", 11],
      ]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 1, away: 1 } });
    });

    it("does not take back a helper's goal that came in between the score and a queued Rückgängig", async () => {
      const page = await openResults();
      type(page, "2", "1");
      const second = clickDuringWait(page, "2", "1", "Rückgängig");
      remoteAfterFirst(page, () => page.room.helperGoal("m1", "away"));
      await buttonOf(page, "Ergebnis setzen").fire("click");
      await second.click;
      expect(page.sent.map((c) => [c.type, c.entryVersion])).toEqual([
        ["setScore", undefined],
        ["undo", 11],
      ]);
      expect(page.room.matches[0]).toMatchObject({ score: { home: 2, away: 2 } });
      // A refused undo says so in its own words: it neither counts with +1 and -1 like the
      // helper page nor asks to save again, because the row's own undo may have gone through.
      expect(page.notice()).toMatch(/neueren Eintrag, oder dein Rückgängig ist schon angekommen/);
      expect(page.notice()).toMatch(/weiteres Rückgängig nimmt den neuesten Eintrag zurück/);
      expect(shown(page)).toEqual(["2", "2"]);
    });
  });

  describe("the test room against the real room", () => {
    /** A room the same commands go to: it answers the HTTP status of each. */
    interface ResultRoom {
      version: () => Promise<number>;
      helperGoal: (matchId: string) => Promise<number>;
      /** The organiser saves the stage plan again: a structure change that can move participants. */
      restructure: () => Promise<number>;
      send: (command: Sent, expectedVersion: number) => Promise<number>;
      answer: (command: Sent) => Promise<Answer>;
    }
    type Answer = { status: number; code?: string; version?: number };
    type Pair = { a: string; b: string };
    const CORRECTIONS = {
      setScore: (matchId: string, n: number) => ({
        type: "setScore",
        matchId,
        score: { home: n, away: 0 },
      }),
      setPenalties: (matchId: string, n: number) => ({
        type: "setPenalties",
        matchId,
        penalties: { home: n, away: n - 1 },
      }),
    };
    type Correction = keyof typeof CORRECTIONS;

    /**
     * A goal on match b, two corrections on match a with the version from before the goal, and a
     * correction with a version the room has not reached.
     */
    async function sequence(room: ResultRoom, { a, b }: Pair, kind: Correction) {
      const seen = await room.version();
      return [
        await room.helperGoal(b),
        await room.send(CORRECTIONS[kind](a, 4), seen),
        await room.send(CORRECTIONS[kind](a, 5), seen),
        await room.send(CORRECTIONS[kind](b, 6), seen + 100),
      ];
    }

    /**
     * A structure change by the organiser after the version the page saw, then a correction with
     * that old version, then the same correction with the version after the change.
     */
    async function structureSequence(room: ResultRoom, { a }: Pair, kind: Correction) {
      const seen = await room.version();
      const restructured = await room.restructure();
      return [
        restructured,
        await room.send(CORRECTIONS[kind](a, 4), seen),
        await room.send(CORRECTIONS[kind](a, 5), await room.version()),
      ];
    }

    /**
     * A score and an undo that names it, then a score, a helper's goal and an undo that names
     * that score: the room takes back the first score and refuses the second undo as stale. Last,
     * a goal on match b and an undo on a that names the version after it, as the organiser page
     * names the state its row was drawn with: match a did not change since, so the room takes
     * back a's newest entry.
     */
    async function undoSequence(room: ResultRoom, { a, b }: Pair) {
      const saved = await room.answer({
        ...CORRECTIONS.setScore(a, 4),
        expectedVersion: await room.version(),
      });
      const undone = await room.answer({ type: "undo", matchId: a, entryVersion: saved.version });
      const again = await room.answer({
        ...CORRECTIONS.setScore(a, 5),
        expectedVersion: await room.version(),
      });
      await room.helperGoal(a);
      const stale = await room.answer({ type: "undo", matchId: a, entryVersion: again.version });
      await room.helperGoal(b);
      const later = await room.answer({
        type: "undo",
        matchId: a,
        entryVersion: await room.version(),
      });
      return [saved, undone, again, stale, later].map(({ status, code }) => [status, code ?? null]);
    }

    /**
     * Two scores and an undo that names the second (the room takes it back), then the same undo
     * again, as a retap after a lost answer: the room refuses it as stale and does not take back
     * the first score. Then a helper's goal and the same undo once more: refused, the goal stays.
     */
    async function retapSequence(room: ResultRoom, { a }: Pair) {
      const score = async (n: number) =>
        room.answer({ ...CORRECTIONS.setScore(a, n), expectedVersion: await room.version() });
      const first = await score(3);
      const second = await score(4);
      const undo = () => room.answer({ type: "undo", matchId: a, entryVersion: second.version });
      const undone = await undo();
      const retap = await undo();
      await room.helperGoal(a);
      const afterGoal = await undo();
      return [first, second, undone, retap, afterGoal].map(({ status, code }) => [
        status,
        code ?? null,
      ]);
    }

    function testRoom(kind: Correction): ResultRoom {
      const match = (number: number) =>
        kind === "setScore"
          ? live(number)
          : { ...knockout({ home: 1, away: 1 }), id: `m${number}`, number };
      const room = new StoredRoom({ step: "results", matches: [match(1), match(2)] });
      return {
        version: async () => room.version,
        helperGoal: async (matchId) =>
          room.apply({ type: "goal", matchId, side: "home", delta: 1 }).status,
        restructure: async () =>
          room.apply({ type: "setStages", stages: room.stages, expectedVersion: room.version })
            .status,
        send: async (sent, expectedVersion) => room.apply({ ...sent, expectedVersion }).status,
        answer: async (sent) => {
          const { status, body } = room.apply(sent);
          return { status, ...body } as Answer;
        },
      };
    }

    /** Two live group matches, or two level semifinals, in a room behind the real Worker. */
    async function realRoom(
      kind: Correction,
      name = kind.toLowerCase(),
    ): Promise<{ room: ResultRoom; pair: Pair }> {
      const slug = `stub-contract-${name}`;
      const { cookie } = await signInAs();
      const { token } = await setUpCup(cookie, slug);
      let pair: Pair = { a: "finals-sf1", b: "finals-sf2" };
      if (kind === "setPenalties") {
        await playGroups(cookie, slug, token);
        await levelKnockout(token, pair.a);
        await levelKnockout(token, pair.b);
      } else {
        const groupMatches = (await adminState(cookie, slug)).state.matches.filter(
          (m) => m.stageId === "groups",
        );
        pair = { a: groupMatches[0]!.id, b: groupMatches[1]!.id };
        for (const matchId of [pair.a, pair.b]) {
          expect((await helperCommand(token, { type: "startMatch", matchId })).status).toBe(200);
        }
      }
      return {
        pair,
        room: {
          version: async () => (await adminState(cookie, slug)).version,
          helperGoal: async (matchId) =>
            (await helperCommand(token, { type: "goal", matchId, side: "home", delta: 1 })).status,
          restructure: async () => {
            const { state, version } = await adminState(cookie, slug);
            return (
              await command(cookie, slug, {
                type: "setStages",
                stages: state.stages,
                expectedVersion: version,
              })
            ).status;
          },
          send: async (sent, expectedVersion) =>
            (await command(cookie, slug, { ...sent, expectedVersion })).status,
          answer: async (sent) => {
            const res = await command(cookie, slug, sent);
            return { status: res.status, ...((await res.json()) as Omit<Answer, "status">) };
          },
        },
      };
    }

    it.each(["setScore", "setPenalties"] as const)(
      "answers %s after a goal on another match with the status codes of the room",
      async (kind) => {
        const real = await realRoom(kind);
        const expected = await sequence(real.room, real.pair, kind);
        expect(expected).toEqual([200, 200, 409, 409]);
        expect(await sequence(testRoom(kind), { a: "m1", b: "m2" }, kind)).toEqual(expected);
      },
    );

    it.each(["setScore", "setPenalties"] as const)(
      "refuses %s from before a structure change, as the room does",
      async (kind) => {
        const real = await realRoom(kind, `${kind.toLowerCase()}-structure`);
        const expected = await structureSequence(real.room, real.pair, kind);
        expect(expected).toEqual([200, 409, 200]);
        expect(await structureSequence(testRoom(kind), { a: "m1", b: "m2" }, kind)).toEqual(
          expected,
        );
      },
    );

    it("answers an undo that names its entry with the status codes of the room", async () => {
      const real = await realRoom("setScore", "undo");
      const expected = await undoSequence(real.room, real.pair);
      expect(expected).toEqual([
        [200, null],
        [200, null],
        [200, null],
        [409, "undoStale"],
        [200, null],
      ]);
      expect(await undoSequence(testRoom("setScore"), { a: "m1", b: "m2" })).toEqual(expected);
    });

    it("refuses an undo that names an entry the room already took back, also after a goal", async () => {
      const real = await realRoom("setScore", "retap");
      const expected = await retapSequence(real.room, real.pair);
      expect(expected).toEqual([
        [200, null],
        [200, null],
        [200, null],
        [409, "undoStale"],
        [409, "undoStale"],
      ]);
      expect(await retapSequence(testRoom("setScore"), { a: "m1", b: "m2" })).toEqual(expected);
    });
  });
});

describe("a results row against the real room behind the Worker", () => {
  type Hook = ((command: Sent) => Promise<void> | void) | null;
  type Failure = "before" | "after" | "400" | null;
  const CONFLICT = "Jemand hat das Turnier inzwischen geändert.";
  /** The notice after the room refused an undo of the row: no helper words, no "save again". */
  const UNDO_CONFLICT = "Inzwischen gibt es einen neueren Eintrag, oder dein Rückgängig ist schon";
  const isConflict = (n: string) => n.includes(CONFLICT) || n.includes(UNDO_CONFLICT);

  /**
   * The organiser page on a cup with two live group matches in a room behind the real Worker,
   * with the network in the test's hands. The row of the first match is the default row of each
   * helper; the second match is `b`. `before` runs while a command is on its way, before the room
   * takes it; `after` runs after the room answered and before the page reads the answer. `fail`
   * drops a command's request (`before`) or its answer (`after`) as a lost connection, or answers
   * 400 without the room (`400`). `notices` holds every notice in order, also one that a later
   * notice replaced at once.
   */
  async function openReal() {
    // A module reset loads the Worker again and drops every room made before it: reset first.
    vi.resetModules();
    const slug = `row-${Math.random().toString(36).slice(2, 8)}`;
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, slug);
    const groups = (await adminState(cookie, slug)).state.matches.filter(
      (m) => m.stageId === "groups",
    );
    const matchId = groups[0]!.id;
    const b = groups[1]!.id;
    for (const id of [matchId, b]) {
      expect((await helperCommand(token, { type: "startMatch", matchId: id })).status).toBe(200);
    }
    const snapshot = await adminState(cookie, slug);
    const hooks: { before: Hook; after: Hook; fail: ((command: Sent) => Failure) | null } = {
      before: null,
      after: null,
      fail: null,
    };
    const sent: (Sent & { expectedVersion?: number; entryVersion?: number })[] = [];
    vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string }) => {
      const isCommand = path.split("?")[0]!.endsWith("/commands");
      const sentCommand = isCommand ? (JSON.parse(init.body ?? "{}") as Sent) : null;
      const failure = sentCommand ? (hooks.fail?.(sentCommand) ?? null) : null;
      if (sentCommand) {
        sent.push(sentCommand);
        await hooks.before?.(sentCommand);
        if (failure === "before") throw new Error("offline");
        if (failure === "400") {
          return { status: 400, json: async () => ({ ok: false, code: "badRequest" }) };
        }
      }
      const res = await call(path, {
        cookie,
        method: init?.method,
        ...(init?.body === undefined ? {} : { body: init.body }),
      });
      if (!sentCommand) return res;
      const text = await res.text();
      await hooks.after?.(sentCommand);
      if (failure === "after") throw new Error("offline");
      return { status: res.status, json: async () => JSON.parse(text) };
    });
    const page = new FakeDocument({
      ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
      data: {
        "turnierwand-snapshot": snapshot,
        "turnierwand-page": { slug, role: "admin" },
      },
    });
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("FormData", FakeFormData);
    vi.stubGlobal("location", { pathname: `/admin/t/${slug}`, search: "?step=results" });
    vi.stubGlobal("history", { pushState: () => {} });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("confirm", () => true);
    vi.stubGlobal("document", page);
    await import("../public/js/admin.js");
    const notices: string[] = [];
    const text = Object.getOwnPropertyDescriptor(FakeNode.prototype, "textContent")!;
    Object.defineProperty(page.slot("notice"), "textContent", {
      get() {
        return text.get!.call(this);
      },
      set(value: string) {
        notices.push(value);
        text.set!.call(this, value);
      },
    });
    const step = page.slot("step");
    const row = (id: string) =>
      step.find((n) => n.tag === "tr" && n.attrs["data-match"] === id)[0]!;
    const inputOf = (name: string, id: string) => row(id).find((n) => n.attrs.name === name)[0]!;
    const room = async (id: string) =>
      (await adminState(cookie, slug)).state.matches.find((m) => m.id === id);
    return {
      v0: snapshot.version,
      a: matchId,
      b,
      hooks,
      sent,
      notices,
      type: (home: string, away?: string, id = matchId) => {
        inputOf("s-home", id).type(home);
        if (away !== undefined) inputOf("s-away", id).type(away);
      },
      click: (label: string, id = matchId) =>
        row(id)
          .find((n) => n.tag === "button" && n.text() === label)[0]!
          .fire("click"),
      shown: (id = matchId) => [inputOf("s-home", id).value, inputOf("s-away", id).value],
      notice: () => page.slot("notice").text(),
      helperGoal: async (side: "home" | "away", id = matchId) =>
        expect(
          (await helperCommand(token, { type: "goal", matchId: id, side, delta: 1 })).status,
        ).toBe(200),
      /** The page draws the room's state from the live connection. */
      liveUpdate: async () => live.onSnapshot?.(await adminState(cookie, slug)),
      score: async (id = matchId) => (await room(id))?.score,
      status: async (id = matchId) => (await room(id))?.status,
    };
  }

  /** Runs `fn` once, for the first command of the row. */
  const first = (fn: (command: Sent) => Promise<void> | void): Hook => {
    let done = false;
    return async (command) => {
      if (done) return;
      done = true;
      await fn(command);
    };
  };

  type Ending = "200" | "409" | "400" | "network";
  it.each([
    ["200: the room takes it, and refuses the score queued behind it", "200", { home: 2, away: 1 }],
    ["409: the room refuses it as a conflict", "409", { home: 0, away: 1 }],
    ["400: the room refuses it as invalid", "400", { home: 0, away: 1 }],
    ["network error: it gets no answer", "network", { home: 0, away: 1 }],
  ] as [string, Ending, Score][])(
    "keeps a helper's goal drawn during the wait when the first command ends with %s",
    async (_, ending, afterChain) => {
      const p = await openReal();
      // The organiser types the home half only: the away half stays as drawn.
      p.type(ending === "400" ? "100" : "2");
      let queued: Promise<void> | undefined;
      const remote = async () => {
        await p.helperGoal("away");
        await p.liveUpdate();
      };
      p.hooks.before = first(async () => {
        p.type("3");
        queued = p.click("Ergebnis setzen");
        if (ending !== "200") await remote();
      });
      if (ending === "200") p.hooks.after = first(remote);
      let failed = false;
      if (ending === "network") {
        p.hooks.fail = () => {
          if (failed) return null;
          failed = true;
          return "before";
        };
      }
      await p.click("Ergebnis setzen");
      await queued;
      expect(await p.score()).toEqual(afterChain);
      if (ending === "200" || ending === "409") expect(p.notice()).toContain(CONFLICT);
      expect(p.shown()).toEqual(["3", "1"]);
      p.hooks.before = p.hooks.after = p.hooks.fail = null;
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 3, away: 1 });
    },
  );

  it.each([
    ["409: the room refuses it as a conflict", false],
    ["network error: it gets no answer", true],
  ])(
    "keeps a helper's goal on the half the organiser's own save changed when the queued score ends with %s",
    async (_, offline) => {
      const p = await openReal();
      p.type("2", "1");
      let queued: Promise<void> | undefined;
      p.hooks.before = first(() => {
        // The organiser changes only the home half; the away 1 is the value of the own save.
        p.type("3");
        queued = p.click("Ergebnis setzen");
      });
      p.hooks.after = first(async () => {
        await p.helperGoal("away");
        await p.liveUpdate();
      });
      let commands = 0;
      if (offline) p.hooks.fail = () => (++commands === 2 ? "before" : null);
      await p.click("Ergebnis setzen");
      await queued;
      expect(await p.score()).toEqual({ home: 2, away: 2 });
      expect(p.shown()).toEqual(["3", "2"]);
      p.hooks.before = p.hooks.after = p.hooks.fail = null;
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 3, away: 2 });
    },
  );

  it("keeps a second helper's goal after a refusal when the row was drawn fresh during the wait", async () => {
    const p = await openReal();
    p.type("100");
    let queued: Promise<void> | undefined;
    p.hooks.before = first(async () => {
      // The goal is drawn while the typed 100 is on its way; the organiser types 3 over it.
      await p.helperGoal("away");
      await p.liveUpdate();
      p.type("3");
      queued = p.click("Ergebnis setzen");
      await p.helperGoal("away");
      await p.liveUpdate();
    });
    await p.click("Ergebnis setzen");
    await queued;
    expect(await p.score()).toEqual({ home: 0, away: 2 });
    expect(p.shown()).toEqual(["3", "2"]);
    p.hooks.before = null;
    await p.click("Ergebnis setzen");
    expect(await p.score()).toEqual({ home: 3, away: 2 });
  });

  it.each([
    ["the room refuses the queued score as a conflict", false],
    ["the queued score gets no answer", true],
  ])(
    "keeps a second helper's goal after a retry when the row was drawn fresh during the first save and %s",
    async (_, offline) => {
      const p = await openReal();
      p.type("2");
      let queued: Promise<void> | undefined;
      p.hooks.after = first(async () => {
        // The room took 2:0; before the page reads the answer, a helper's goal is drawn live.
        await p.helperGoal("away");
        await p.liveUpdate();
        // The organiser sees 2:1 and changes only the home half.
        p.type("3");
        queued = p.click("Ergebnis setzen");
        await p.helperGoal("away");
        await p.liveUpdate();
      });
      let commands = 0;
      if (offline) p.hooks.fail = () => (++commands === 2 ? "before" : null);
      await p.click("Ergebnis setzen");
      await queued;
      expect(await p.score()).toEqual({ home: 2, away: 2 });
      expect(p.shown()).toEqual(["3", "2"]);
      if (!offline) expect(p.notice()).toContain(CONFLICT);
      p.hooks.after = p.hooks.fail = null;
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 3, away: 2 });
    },
  );

  it.each([
    ["gets no answer", "network"],
    ["is refused as invalid", "400"],
  ] as [string, Ending][])(
    "asks again before a retry replaces a helper's goal on the typed half when the first command %s",
    async (_, ending) => {
      const p = await openReal();
      p.type(ending === "400" ? "100" : "2");
      let queued: Promise<void> | undefined;
      p.hooks.before = first(async () => {
        p.type("3");
        queued = p.click("Ergebnis setzen");
        // The goal lands on the half the organiser typed; the row keeps the typed 3 over it.
        await p.helperGoal("home");
        await p.liveUpdate();
      });
      let failed = false;
      if (ending === "network") {
        p.hooks.fail = () => {
          if (failed) return null;
          failed = true;
          return "before";
        };
      }
      await p.click("Ergebnis setzen");
      await queued;
      expect(await p.score()).toEqual({ home: 1, away: 0 });
      expect(p.shown()).toEqual(["3", "0"]);
      p.hooks.before = p.hooks.fail = null;
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 1, away: 0 });
      expect(p.notice()).toContain(CONFLICT);
      expect(p.shown()).toEqual(["3", "0"]);
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 3, away: 0 });
    },
  );

  it("saves at the next tap after a conflict on the typed half", async () => {
    const p = await openReal();
    p.type("3");
    await p.helperGoal("home");
    await p.click("Ergebnis setzen");
    expect(p.notice()).toContain(CONFLICT);
    expect(p.shown()).toEqual(["3", "0"]);
    await p.click("Ergebnis setzen");
    expect(await p.score()).toEqual({ home: 3, away: 0 });
  });

  it("shows a helper's goal on a half whose typed value was saved", async () => {
    const p = await openReal();
    p.type("3");
    await p.click("Ergebnis setzen");
    expect(await p.score()).toEqual({ home: 3, away: 0 });
    await p.helperGoal("home");
    await p.liveUpdate();
    expect(p.shown()).toEqual(["4", "0"]);
    expect(p.notice()).toBe("Gespeichert.");
  });

  it.each([
    ["no live update", false],
    ["a live update of the ended match before a second click", true],
  ])(
    "does not save a score queued during an Abpfiff over a helper's goal from before it (%s)",
    async (_, liveBeforeClick) => {
      const p = await openReal();
      let queued: Promise<void> | undefined;
      p.hooks.before = first(async () => {
        await p.helperGoal("away");
        p.type("3", "0");
        queued = p.click("Ergebnis setzen");
      });
      if (liveBeforeClick) {
        p.hooks.after = first(async () => {
          // The page draws the ended match with the helper's goal while the score still waits,
          // and the organiser taps again on the row that still shows 3:0.
          await p.liveUpdate();
          queued = p.click("Ergebnis setzen");
        });
      }
      await p.click("Abpfiff");
      await queued;
      expect(await p.score()).toEqual({ home: 0, away: 1 });
      expect(await p.status()).toBe("final");
      expect(p.notice()).toContain(CONFLICT);
      expect(p.sent.map((c) => [c.type, c.expectedVersion])).toEqual([
        ["finishMatch", p.v0],
        ["setScore", p.v0],
      ]);
      expect(p.shown()).toEqual(["3", "1"]);
      p.hooks.before = p.hooks.after = null;
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 3, away: 1 });
    },
  );

  /** How a row command ends: the room's answer, or a lost request ("network") or answer. */
  type Answer = "200" | "409" | "400" | "network" | "no answer";
  const ANSWERS: Answer[] = ["200", "409", "400", "network", "no answer"];
  /** Every answer, without and with a live redraw of the row while its command waits. */
  const MATRIX = ANSWERS.flatMap((answer) => [
    [answer, false],
    [answer, true],
  ]) as [Answer, boolean][];
  /** Lets the first command of a row with `id` fail as `answer` says; the room answers the rest. */
  const failFirst = (
    p: { hooks: { fail: ((c: Sent) => Failure) | null } },
    id: string,
    answer: Answer,
    invalid: Failure,
  ) => {
    const failure: Failure =
      answer === "network"
        ? "before"
        : answer === "no answer"
          ? "after"
          : answer === "400"
            ? invalid
            : null;
    let done = false;
    p.hooks.fail = (command) => {
      if (done || command.matchId !== id) return null;
      done = true;
      return failure;
    };
  };

  it.each(MATRIX)(
    "N1 keeps row b's goal when b's first score during a two-command Abpfiff on a ends with %s (live redraw: %s)",
    async (answer, liveDuring) => {
      // Row a ends with a typed score: a score, then the Abpfiff. The answer to the score carries
      // a helper's goal on row b, but b is drawn again only when a's run ends. The organiser types
      // home 3 in b and taps before the Abpfiff goes out. "200" has no goal on b: b's command
      // goes with the version b was drawn with, and b did not change since. With a live redraw, a
      // goal on b (after the room took b's score for "200") is drawn while b's command waits.
      const p = await openReal();
      const goalBefore = answer === "200" ? 0 : 1;
      const goalDuring = liveDuring ? 1 : 0;
      const remote = async () => {
        await p.helperGoal("away", p.b);
        await p.liveUpdate();
      };
      p.type("2");
      let tapped = false;
      let bWaits = 0;
      p.hooks.before = async (command) => {
        if (command.matchId === p.a && command.type === "setScore" && goalBefore > 0) {
          await p.helperGoal("away", p.b);
        }
        if (command.matchId === p.a && command.type === "finishMatch" && !tapped) {
          tapped = true;
          p.type(answer === "400" ? "100" : "3", undefined, p.b);
          await p.click("Ergebnis setzen", p.b);
        }
        if (command.matchId === p.b && ++bWaits === 1 && liveDuring && answer !== "200") {
          await remote();
        }
      };
      let bAnswers = 0;
      if (answer === "200" && liveDuring) {
        p.hooks.after = async (command) => {
          if (command.matchId === p.b && ++bAnswers === 1) await remote();
        };
      }
      // A 400 comes from the room itself: b's typed 100 is no score.
      failFirst(p, p.b, answer, null);
      await p.click("Abpfiff");
      const bSent = p.sent.filter((c) => c.matchId === p.b);
      expect(bSent.map((c) => [c.type, c.expectedVersion])).toEqual([["setScore", p.v0]]);
      expect(await p.status()).toBe("final");
      const goals = goalBefore + goalDuring;
      expect(await p.score(p.b)).toEqual(
        answer === "200" ? { home: 3, away: goalDuring } : { home: 0, away: goals },
      );
      expect(p.notices.some((n) => n.includes(CONFLICT))).toBe(answer === "409");
      // Row a's "Gespeichert." at the end of its run does not replace what b's command ended with.
      if (answer === "409") expect(p.notice()).toContain(CONFLICT);
      else if (answer === "200") expect(p.notice()).toBe("Gespeichert.");
      else expect(p.notice()).not.toBe("Gespeichert.");
      // The organiser saves again: with 3 typed again where the row no longer shows it.
      p.hooks.before = p.hooks.after = p.hooks.fail = null;
      if (p.shown(p.b)[0] !== "3") p.type("3", undefined, p.b);
      await p.click("Ergebnis setzen", p.b);
      expect(await p.score(p.b)).toEqual({ home: 3, away: goals });
      expect(p.shown(p.b)).toEqual(["3", String(goals)]);
    },
  );

  it.each(MATRIX)(
    "N3 does not take back an undrawn helper's goal when a first Rückgängig ends with %s (live redraw: %s)",
    async (answer, liveDuring) => {
      // The organiser saved 2:1 and the row shows it. A helper's away goal reaches the room and is
      // not drawn, then the organiser taps Rückgängig. "200" has no goal before the tap: the undo
      // names the newest entry. With a live redraw, the goal (for "200" a goal after the room took
      // the undo) is drawn while the undo waits. A 400 comes from the network: the page sends no
      // invalid undo.
      const p = await openReal();
      p.type("2", "1");
      await p.click("Ergebnis setzen");
      expect(await p.score()).toEqual({ home: 2, away: 1 });
      const saved = p.v0 + 1;
      if (answer !== "200") await p.helperGoal("away");
      let undos = 0;
      p.hooks.before = async (command) => {
        if (command.type === "undo" && ++undos === 1 && liveDuring && answer !== "200") {
          await p.liveUpdate();
        }
      };
      let answers = 0;
      if (answer === "200" && liveDuring) {
        p.hooks.after = async (command) => {
          if (command.type === "undo" && ++answers === 1) {
            await p.helperGoal("away");
            await p.liveUpdate();
          }
        };
      }
      failFirst(p, p.a, answer, "400");
      p.notices.length = 0;
      await p.click("Rückgängig");
      expect(p.sent.filter((c) => c.type === "undo").map((c) => c.entryVersion)).toEqual([saved]);
      expect(p.notices.some((n) => n.includes(UNDO_CONFLICT))).toBe(answer === "409");
      if (answer === "200") {
        expect(await p.score()).toEqual({ home: 0, away: liveDuring ? 1 : 0 });
        expect(p.shown()).toEqual(["0", liveDuring ? "1" : "0"]);
        return;
      }
      expect(await p.score()).toEqual({ home: 2, away: 2 });
      // After a conflict or a live redraw the row shows the goal; else it still shows 2:1.
      const drawn = answer === "409" || liveDuring;
      expect(p.shown()).toEqual(["2", drawn ? "2" : "1"]);
      // A second Rückgängig takes back the goal only after the conflict notice. After an answer
      // that does not tell what the room did, it names the entry of the first tap again, so the
      // room refuses it also when a live redraw drew the goal.
      p.hooks.before = p.hooks.after = p.hooks.fail = null;
      p.notices.length = 0;
      await p.click("Rückgängig");
      const conflictFirst = answer === "409";
      expect(await p.score()).toEqual({ home: 2, away: conflictFirst ? 1 : 2 });
      expect(p.notices.some((n) => n.includes(UNDO_CONFLICT))).toBe(!conflictFirst);
      expect(p.sent.filter((c) => c.type === "undo").map((c) => c.entryVersion)).toEqual([
        saved,
        conflictFirst ? p.v0 + 2 : saved,
      ]);
    },
  );
  /**
   * How a first Rückgängig ends without an answer that tells what the room did: a 400 from the
   * network, a request lost before the room, or an answer lost after the room took the undo or
   * after it refused it (a helper's goal reached the room just before the undo).
   */
  type Retap = "400" | "network" | "lost, taken" | "lost, not taken";
  /** Each ending, without and with a live redraw that draws a helper's goal during the wait. */
  const RETAP_MATRIX = (["400", "network", "lost, taken", "lost, not taken"] as Retap[]).flatMap(
    (ending) => [
      [ending, false],
      [ending, true],
    ],
  ) as [Retap, boolean][];

  /**
   * The organiser saved 2:1 and the row shows it, then taps Rückgängig, and the undo ends as
   * `ending` says. With `drawnGoal`, a helper's away goal is drawn by a live redraw while the
   * undo waits: before the room gets the undo, or for "lost, taken" after the room took it. In
   * "lost, not taken" the goal always reaches the room before the undo, and the room refuses the
   * undo as stale; without `drawnGoal` it is not drawn.
   */
  async function failFirstUndo(ending: Retap, drawnGoal: boolean) {
    const p = await openReal();
    p.type("2", "1");
    await p.click("Ergebnis setzen");
    expect(await p.score()).toEqual({ home: 2, away: 1 });
    const saved = p.v0 + 1;
    let undos = 0;
    p.hooks.fail = (command) => {
      if (command.type !== "undo" || undos > 0) return null;
      if (ending === "400") return "400";
      return ending === "network" ? "before" : "after";
    };
    p.hooks.before = async (command) => {
      if (command.type !== "undo" || ++undos !== 1) return;
      if (ending === "lost, not taken" || (drawnGoal && ending !== "lost, taken")) {
        await p.helperGoal("away");
      }
      if (drawnGoal && ending !== "lost, taken") await p.liveUpdate();
    };
    p.hooks.after = async (command) => {
      if (command.type !== "undo" || undos !== 1 || ending !== "lost, taken" || !drawnGoal) return;
      await p.helperGoal("away");
      await p.liveUpdate();
    };
    p.notices.length = 0;
    await p.click("Rückgängig");
    expect(p.notices.some(isConflict)).toBe(false);
    expect(p.notice()).not.toBe("Gespeichert.");
    p.hooks.before = p.hooks.after = p.hooks.fail = null;
    return { p, saved };
  }

  it.each(RETAP_MATRIX)(
    "a retap of Rückgängig after a first undo that ended with %s names the entry of the first tap (helper goal drawn during the wait: %s)",
    async (ending, drawnGoal) => {
      const { p, saved } = await failFirstUndo(ending, drawnGoal);
      const taken = ending === "lost, taken";
      const goal = drawnGoal || ending === "lost, not taken" ? 1 : 0;
      const roomAfterFirst = taken ? { home: 0, away: goal } : { home: 2, away: 1 + goal };
      expect(await p.score()).toEqual(roomAfterFirst);
      // The row shows the goal only when a live redraw drew it.
      const drawnFirst = drawnGoal ? roomAfterFirst : { home: 2, away: 1 };
      expect(p.shown()).toEqual([String(drawnFirst.home), String(drawnFirst.away)]);
      p.notices.length = 0;
      await p.click("Rückgängig");
      // The room takes back the saved 2:1 only when it is still the newest entry and nothing
      // changed the match since: no goal came and the first undo did not reach the room.
      const takesSaved = goal === 0 && !taken;
      const end = takesSaved ? { home: 0, away: 0 } : roomAfterFirst;
      expect(await p.score()).toEqual(end);
      expect(await p.status()).toBe("live");
      expect(p.notices.some((n) => n.includes(UNDO_CONFLICT))).toBe(!takesSaved);
      expect(p.shown()).toEqual([String(end.home), String(end.away)]);
      if (takesSaved) expect(p.notice()).toBe("Gespeichert.");
      expect(p.sent.filter((c) => c.type === "undo").map((c) => c.entryVersion)).toEqual([
        saved,
        saved,
      ]);
      if (goal === 0) return;
      // After the conflict notice the row forgot the failed undo: the next tap takes back the
      // goal the row shows, with no second conflict.
      p.notices.length = 0;
      await p.click("Rückgängig");
      expect(await p.score()).toEqual({ ...end, away: end.away - 1 });
      expect(p.notices.some(isConflict)).toBe(false);
      expect(p.notice()).toBe("Gespeichert.");
    },
  );

  it("forgets a failed undo after the retap's 200: the next Rückgängig names what the row shows", async () => {
    const { p, saved } = await failFirstUndo("network", false);
    await p.click("Rückgängig");
    expect(await p.score()).toEqual({ home: 0, away: 0 });
    p.notices.length = 0;
    // The newest entry left is the helper's Anpfiff, and the row shows the live match.
    await p.click("Rückgängig");
    expect(p.sent.filter((c) => c.type === "undo").map((c) => c.entryVersion)).toEqual([
      saved,
      saved,
      saved + 1,
    ]);
    expect(await p.status()).toBe("scheduled");
    expect(p.notices.some(isConflict)).toBe(false);
  });

  it("forgets a failed undo when another command of the row goes out", async () => {
    const { p, saved } = await failFirstUndo("network", true);
    expect(p.shown()).toEqual(["2", "2"]);
    p.type("3");
    await p.click("Ergebnis setzen");
    expect(await p.score()).toEqual({ home: 3, away: 2 });
    p.notices.length = 0;
    await p.click("Rückgängig");
    expect(p.sent.filter((c) => c.type === "undo").map((c) => c.entryVersion)).toEqual([
      saved,
      saved + 2,
    ]);
    expect(await p.score()).toEqual({ home: 2, away: 2 });
    expect(p.notices.some(isConflict)).toBe(false);
    expect(p.notice()).toBe("Gespeichert.");
  });
});

describe("two results rows against the real room behind the Worker, in random order", () => {
  type Half = "home" | "away";
  type Row = 0 | 1;
  type Phase = "idle" | "sending" | "queued";
  /** The buttons of a results row; a step taps the one with the label when the row shows it. */
  const SAVE = "Ergebnis setzen";
  const LABELS = [SAVE, "Abpfiff", "Rückgängig", "Elfmeter speichern", "Anpfiff"] as const;
  type Label = (typeof LABELS)[number];
  type Step =
    | { kind: "type"; row: Row; half: Half; value: string }
    | { kind: "tap"; row: Row; label: Label }
    | { kind: "goal"; row: Row; half: Half }
    | { kind: "live"; reorder: boolean }
    | { kind: "reach"; row: Row }
    | { kind: "reply"; row: Row; lost: boolean }
    | { kind: "drop"; row: Row };
  const HALVES: Half[] = ["home", "away"];
  const CONFLICT = "Jemand hat das Turnier inzwischen geändert.";
  const BUSY = {
    sending: "Wird gespeichert …",
    queued: "Wird gespeichert … Deine Änderung folgt.",
  };
  const RUNS = 40;
  const PROPERTY_TIMEOUT = 240_000;

  const row = fc.constantFrom<Row>(0, 1);
  const half = fc.constantFrom<Half>(...HALVES);
  const label: fc.Arbitrary<Label> = fc.oneof(
    { weight: 3, arbitrary: fc.constant(SAVE) },
    { weight: 1, arbitrary: fc.constantFrom<Label>(...LABELS.filter((l) => l !== SAVE)) },
  );
  /**
   * The organiser types a half (100 is refused as invalid) or taps a button of a row (a score, an
   * Abpfiff, a Rückgängig, a shoot-out or an Anpfiff), a helper's goal reaches the room, the page
   * draws the room's state (with the rows in another order or not), a command of a row reaches
   * the room, the room's answer reaches the page or gets lost, or a command gets lost before the
   * room.
   */
  const step: fc.Arbitrary<Step> = fc.oneof(
    {
      weight: 4,
      arbitrary: fc.record({
        kind: fc.constant("type" as const),
        row,
        half,
        value: fc.constantFrom("0", "1", "2", "3", "5", "100"),
      }),
    },
    { weight: 5, arbitrary: fc.record({ kind: fc.constant("tap" as const), row, label }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("goal" as const), row, half }) },
    {
      weight: 2,
      arbitrary: fc.record({ kind: fc.constant("live" as const), reorder: fc.boolean() }),
    },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("reach" as const), row }) },
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant("reply" as const),
        row,
        lost: fc.boolean(),
      }),
    },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant("drop" as const), row }) },
  );

  type Origin = "typed" | "drawn";
  /** A tap of the organiser: the row, the step, the button and where each half's value came from. */
  type Tap = { row: Row; t: number; label: Label; origin: Record<Half, Origin> };
  type Command = { type: string; matchId: string; score?: Score };
  /**
   * A command of the page on its way: first to the room, then its answer back to the page. `tap`
   * is the tap that sent it.
   */
  type Flight = {
    command: Command;
    path: string;
    body: string;
    resolve: (reply: unknown) => void;
    reject: (error: Error) => void;
    reply?: { status: number; text: string };
    tap?: Tap | null;
  };

  /**
   * The organiser page on a cup with two live group matches in a room behind the real Worker. The
   * tie-break order uses a shoot-out, so a level group match offers one. A command waits until the
   * test lets it reach the room, and its answer waits until the test lets it reach the page; every
   * other request goes through at once. `onFlight` hears each command when the page sends it.
   */
  async function openPair() {
    vi.resetModules();
    const slug = `mix-${Math.random().toString(36).slice(2, 8)}`;
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, slug);
    const settings = await command(cookie, slug, {
      type: "updateSettings",
      expectedVersion: (await adminState(cookie, slug)).version,
      settings: {
        ...baseSettings,
        tiebreakOrder: ["points", "goalDifference", "penalties", "lots"],
      },
    });
    expect(settings.status).toBe(200);
    const ids = (await adminState(cookie, slug)).state.matches
      .filter((m) => m.stageId === "groups")
      .slice(0, 2)
      .map((m) => m.id);
    for (const matchId of ids) {
      expect((await helperCommand(token, { type: "startMatch", matchId })).status).toBe(200);
    }
    const snapshot = await adminState(cookie, slug);
    const flights: Flight[] = [];
    const hooks: { onFlight: ((flight: Flight) => void) | null } = { onFlight: null };
    let passing = 0;
    vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string }) => {
      if (path.split("?")[0]!.endsWith("/commands")) {
        return new Promise((resolve, reject) => {
          const body = init.body ?? "{}";
          const flight: Flight = {
            command: JSON.parse(body) as Command,
            path,
            body,
            resolve,
            reject,
          };
          flights.push(flight);
          hooks.onFlight?.(flight);
        });
      }
      passing += 1;
      try {
        return await call(path, {
          cookie,
          method: init?.method,
          ...(init?.body === undefined ? {} : { body: init.body }),
        });
      } finally {
        passing -= 1;
      }
    });
    const page = new FakeDocument({
      ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
      data: {
        "turnierwand-snapshot": snapshot,
        "turnierwand-page": { slug, role: "admin" },
      },
    });
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("FormData", FakeFormData);
    vi.stubGlobal("location", { pathname: `/admin/t/${slug}`, search: "?step=results" });
    vi.stubGlobal("history", { pushState: () => {} });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("confirm", () => true);
    vi.stubGlobal("document", page);
    await import("../public/js/admin.js");
    // Every notice the page shows, in order, also one that a later notice replaces at once.
    const notices: string[] = [];
    const text = Object.getOwnPropertyDescriptor(FakeNode.prototype, "textContent")!;
    Object.defineProperty(page.slot("notice"), "textContent", {
      get() {
        return text.get!.call(this);
      },
      set(value: string) {
        notices.push(value);
        text.set!.call(this, value);
      },
    });
    const stepNode = page.slot("step");
    const rowNode = (i: Row) =>
      stepNode.find((n) => n.tag === "tr" && n.attrs["data-match"] === ids[i])[0]!;
    /** Lets the page run until it waits for the test: no request of its own is on its way. */
    const settle = async () => {
      for (let calm = 0; calm < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        calm = passing === 0 ? calm + 1 : 0;
      }
    };
    return {
      ids,
      notices,
      settle,
      hooks,
      /** The command of a row that waits for the room (`reached` false) or for its answer. */
      flightOf: (i: Row, reached: boolean) =>
        flights.find((f) => f.command.matchId === ids[i] && (f.reply !== undefined) === reached),
      land: (flight: Flight) => flights.splice(flights.indexOf(flight), 1),
      pending: () => flights.length,
      scores: async () => {
        const matches = (await adminState(cookie, slug)).state.matches;
        return ids.map((id) => {
          const score = matches.find((m) => m.id === id)?.score;
          return { home: score?.home ?? 0, away: score?.away ?? 0 };
        });
      },
      /** The version of the state the page drew the row with. */
      drawnVersion: (i: Row) => Number(rowNode(i).attrs["data-version"]),
      /** The value a score input of a row shows; "" when the row has none (a match not started). */
      value: (i: Row, h: Half) => rowNode(i).find((n) => n.attrs.name === `s-${h}`)[0]?.value ?? "",
      typeInto: (i: Row, h: Half, value: string) =>
        rowNode(i)
          .find((n) => n.attrs.name === `s-${h}`)[0]
          ?.type(value),
      /** The phase the row shows under its buttons (`rowCue`). */
      phase: (i: Row): Phase => {
        const status = rowNode(i)
          .find((n) => n.attrs.class === "row-status hint")[0]
          ?.text();
        if (status === BUSY.queued) return "queued";
        return status === BUSY.sending ? "sending" : "idle";
      },
      /** Taps the button with the label; null when the row shows no such button, or it is off. */
      tap: (i: Row, text: Label) => {
        const button = rowNode(i).find((n) => n.tag === "button" && n.text() === text)[0];
        return button && !button.disabled ? button.fire("click") : null;
      },
      /** A helper's goal: the version of its entry, or null when the room refused it. */
      helperGoal: async (i: Row, side: Half) => {
        const res = await helperCommand(token, { type: "goal", matchId: ids[i], side, delta: 1 });
        return res.status === 200 ? ((await res.json()) as { version: number }).version : null;
      },
      liveUpdate: async (reorder: boolean) => {
        const next = (await adminState(cookie, slug)) as unknown as {
          matches: unknown[];
          state: { matches: unknown[] };
        };
        if (reorder) {
          next.matches.reverse();
          next.state.matches.reverse();
        }
        live.onSnapshot?.(next);
      },
      /** Lets a command reach the room and holds the room's answer. */
      reach: async (flight: Flight) => {
        const res = await call(flight.path, { cookie, method: "POST", body: flight.body });
        flight.reply = { status: res.status, text: await res.text() };
      },
    };
  }

  /**
   * Runs the steps, then lets every command reach the room and every answer reach the page, and
   * lets the organiser tap "Ergebnis setzen" in each row three more times. Answers each helper
   * goal that an organiser command replaced or took back in the room although the organiser did
   * not know it at the tap that sent the command: the row neither drew the goal on its half
   * (a half counts as drawn only when its value came from a draw of the page, not from typing,
   * and the row was drawn with a state that holds the goal) nor named it in a conflict notice
   * between the goal and that tap. A score must also have sent a value the organiser typed on
   * that half.
   */
  async function lostGoals(steps: Step[]) {
    const p = await openPair();
    let t = 0;
    const goals: { row: Row; half: Half; t: number; version: number; gone: boolean }[] = [];
    // Where the value of each half comes from: the organiser's typing or a draw of the page.
    const origin: Record<Half, Origin>[] = [
      { home: "drawn", away: "drawn" },
      { home: "drawn", away: "drawn" },
    ];
    const conflicts: { row: Row; t: number }[] = [];
    // When the page showed each half from a draw, and the version of the state it drew.
    const seen: Record<Half, { at: number; version: number }[]>[] = [
      { home: [], away: [] },
      { home: [], away: [] },
    ];
    const clicks: Promise<void>[] = [];
    const lost: object[] = [];

    // Which tap sent each command. A command sent during a tap belongs to that tap. A command
    // sent after an answer belongs to the tap whose commands run in the row, or, when the row has
    // just started the commands that waited (its cue went from queued to sending), to the tap
    // that queued them.
    let tapping: Tap | null = null;
    const running: (Tap | null)[] = [null, null];
    const waiting: (Tap | null)[] = [null, null];
    p.hooks.onFlight = (flight) => {
      const i = p.ids.indexOf(flight.command.matchId) as Row;
      if (tapping?.row === i) running[i] = tapping;
      else if (waiting[i] && p.phase(i) === "sending") {
        running[i] = waiting[i];
        waiting[i] = null;
      }
      flight.tap = running[i];
    };

    /** True when the organiser knew the goal at the tap: a conflict notice or a draw of its half. */
    const knew = (goal: (typeof goals)[number], tap: Tap | null | undefined) =>
      tap !== null &&
      tap !== undefined &&
      goal.t < tap.t &&
      (conflicts.some((c) => c.row === goal.row && goal.t < c.t && c.t <= tap.t) ||
        seen[goal.row]![goal.half].some(
          ({ at, version }) => at >= goal.t && at < tap.t && version >= goal.version,
        ));

    const reach = async (i: Row) => {
      const flight = p.flightOf(i, false);
      if (!flight) return;
      const before = (await p.scores())[i]!;
      await p.reach(flight);
      if (flight.reply?.status !== 200) return;
      const { tap } = flight;
      const sent = flight.command.score;
      const open = (h: Half) => goals.filter((g) => g.row === i && g.half === h && !g.gone);
      if (flight.command.type === "setScore" && sent) {
        for (const h of HALVES.filter((side) => before[side] !== sent[side])) {
          for (const goal of open(h)) {
            goal.gone = true;
            if (!(tap?.origin[h] === "typed" && knew(goal, tap))) {
              lost.push({ goal, tap, sent, before });
            }
          }
        }
      }
      if (flight.command.type === "undo") {
        const undid = (JSON.parse(flight.reply.text) as { data?: { undid?: number } }).data?.undid;
        for (const goal of [...open("home"), ...open("away")].filter((g) => g.version === undid)) {
          goal.gone = true;
          if (!knew(goal, tap)) lost.push({ goal, tap, undid });
        }
      }
    };
    const reply = async (i: Row, lostAnswer: boolean) => {
      const flight = p.flightOf(i, true);
      if (!flight) return;
      p.land(flight);
      p.notices.length = 0;
      if (lostAnswer) flight.reject(new Error("offline"));
      else {
        const { status, text } = flight.reply!;
        flight.resolve({ status, json: async () => JSON.parse(text) });
      }
      await p.settle();
      if (p.notices.some((notice) => notice.includes(CONFLICT))) conflicts.push({ row: i, t });
    };
    const drop = async (i: Row) => {
      const flight = p.flightOf(i, false);
      if (!flight) return;
      p.land(flight);
      flight.reject(new Error("offline"));
      await p.settle();
    };
    const tap = async (i: Row, text: Label) => {
      const before = p.phase(i);
      const entry: Tap = { row: i, t, label: text, origin: { ...origin[i]! } };
      // An Abpfiff over a typed value that is no score sends nothing and leaves the queue alone.
      const sendsNothing = text === "Abpfiff" && HALVES.some((h) => p.value(i, h) === "100");
      tapping = entry;
      const click = p.tap(i, text);
      tapping = null;
      if (!click) return;
      clicks.push(click);
      // A tap during the wait queues its commands, or drops the queued ones when it repeats the
      // commands on their way.
      if (before === "idle") waiting[i] = null;
      else if (!sendsNothing) waiting[i] = p.phase(i) === "queued" ? entry : null;
      await p.settle();
    };
    /**
     * Marks each half that the row shows from a draw of the page, with the version of the drawn
     * state. A value equal to the room's value proves nothing: the room can come back to an
     * older value that the row still shows.
     */
    const look = () => {
      for (const i of [0, 1] as Row[]) {
        for (const h of HALVES) {
          if (origin[i]![h] === "drawn") seen[i]![h].push({ at: t, version: p.drawnVersion(i) });
        }
      }
    };
    const run = async (s: Step) => {
      t += 1;
      const shownBefore = ([0, 1] as Row[]).map((i) =>
        Object.fromEntries(HALVES.map((h) => [h, p.value(i, h)])),
      );
      if (s.kind === "type") p.typeInto(s.row, s.half, s.value);
      if (s.kind === "tap") await tap(s.row, s.label);
      if (s.kind === "goal") {
        const version = await p.helperGoal(s.row, s.half);
        if (version !== null) goals.push({ row: s.row, half: s.half, t, version, gone: false });
      }
      if (s.kind === "live") {
        await p.liveUpdate(s.reorder);
        await p.settle();
      }
      if (s.kind === "reach") await reach(s.row);
      if (s.kind === "reply") await reply(s.row, s.lost);
      if (s.kind === "drop") await drop(s.row);
      // A typed half counts as typed also when it got the value it showed: the page may keep it
      // over a later draw. Any other change of a value comes from a draw.
      for (const i of [0, 1] as Row[]) {
        for (const h of HALVES) {
          const typing = s.kind === "type" && s.row === i && s.half === h;
          if (typing) origin[i]![h] = "typed";
          else if (p.value(i, h) !== shownBefore[i]![h]) origin[i]![h] = "drawn";
        }
      }
      look();
    };
    const drain = async () => {
      for (let round = 0; p.pending() > 0 && round < 20; round += 1) {
        for (const i of [0, 1] as Row[]) {
          await run({ kind: "reach", row: i });
          await run({ kind: "reply", row: i, lost: false });
        }
      }
    };

    for (const s of steps) await run(s);
    await drain();
    for (const i of [0, 1, 0, 1, 0, 1] as Row[]) {
      await run({ kind: "tap", row: i, label: SAVE });
      await drain();
    }
    await Promise.allSettled(clicks);
    return lost;
  }

  /**
   * The room took a score, and before the page reads the answer a helper's goal is drawn, the
   * organiser queues a second score, and a second goal is drawn. The room refuses the second score
   * (409), or it gets lost before the room.
   */
  const secondGoalDuringQueue = (lost: boolean): Step[] => [
    { kind: "type", row: 0, half: "home", value: "2" },
    { kind: "tap", row: 0, label: SAVE },
    { kind: "reach", row: 0 },
    { kind: "goal", row: 0, half: "away" },
    { kind: "live", reorder: false },
    { kind: "type", row: 0, half: "home", value: "3" },
    { kind: "tap", row: 0, label: SAVE },
    { kind: "goal", row: 0, half: "away" },
    { kind: "live", reorder: false },
    { kind: "reply", row: 0, lost: false },
    lost ? { kind: "drop", row: 0 } : { kind: "reach", row: 0 },
    { kind: "reply", row: 0, lost: false },
  ];

  /**
   * The organiser types a half and taps, a helper's goal lands on that half and is drawn while the
   * command waits, the command is refused as invalid (400) or gets lost, and the organiser taps
   * again. The typed half hides the goal, so the room must refuse that tap.
   */
  const goalUnderTypedHalf = (ending: "400" | "drop"): Step[] => [
    { kind: "type", row: 0, half: "home", value: ending === "400" ? "100" : "3" },
    { kind: "tap", row: 0, label: SAVE },
    { kind: "goal", row: 0, half: "home" },
    { kind: "live", reorder: false },
    ...(ending === "400"
      ? ([
          { kind: "reach", row: 0 },
          { kind: "reply", row: 0, lost: false },
          { kind: "type", row: 0, half: "home", value: "3" },
        ] as Step[])
      : ([{ kind: "drop", row: 0 }] as Step[])),
    { kind: "tap", row: 0, label: SAVE },
  ];

  /**
   * N1: row 0 ends with a typed score (a score, then the Abpfiff). A helper's goal on row 1 comes
   * in the answer to the score, and row 1 is not drawn again before the organiser taps there.
   */
  const firstScoreDuringAbpfiff: Step[] = [
    { kind: "type", row: 0, half: "home", value: "2" },
    { kind: "tap", row: 0, label: "Abpfiff" },
    { kind: "goal", row: 1, half: "away" },
    { kind: "reach", row: 0 },
    { kind: "reply", row: 0, lost: false },
    { kind: "type", row: 1, half: "home", value: "3" },
    { kind: "tap", row: 1, label: SAVE },
    { kind: "reach", row: 1 },
  ];

  /** N3: after a saved score, a helper's goal is not drawn when the organiser taps Rückgängig. */
  const firstUndoOverGoal: Step[] = [
    { kind: "type", row: 0, half: "home", value: "2" },
    { kind: "tap", row: 0, label: SAVE },
    { kind: "reach", row: 0 },
    { kind: "reply", row: 0, lost: false },
    { kind: "goal", row: 0, half: "away" },
    { kind: "tap", row: 0, label: "Rückgängig" },
    { kind: "reach", row: 0 },
  ];

  /**
   * The organiser types home 3 and taps, a helper's home goal is drawn under the typed 3 while the
   * command waits, the organiser types 1 (the room's value by chance) and 3 again, and the command
   * gets lost. The 1 was typed, so it does not show the goal: the next tap must be refused.
   */
  const typedValueEqualsRoom: Step[] = [
    { kind: "type", row: 0, half: "home", value: "3" },
    { kind: "tap", row: 0, label: SAVE },
    { kind: "goal", row: 0, half: "home" },
    { kind: "live", reorder: false },
    { kind: "type", row: 0, half: "home", value: "1" },
    { kind: "type", row: 0, half: "home", value: "3" },
    { kind: "drop", row: 0 },
    { kind: "tap", row: 0, label: SAVE },
  ];

  /**
   * As `firstScoreDuringAbpfiff`, but before row 1's score reaches the room, a goal on row 0 makes
   * a newer state that draws row 1's goal, and the organiser types away 0 over it and taps the
   * same score again. The row ignores that tap. The score that reaches the room belongs to the
   * first tap, which did not know the goal.
   */
  const sameScoreTappedAgain: Step[] = [
    ...firstScoreDuringAbpfiff.slice(0, -1),
    { kind: "goal", row: 0, half: "home" },
    { kind: "live", reorder: false },
    { kind: "type", row: 1, half: "away", value: "0" },
    { kind: "tap", row: 1, label: SAVE },
    { kind: "reach", row: 1 },
  ];

  /**
   * Two helper goals are drawn (2:0). The room takes a Rückgängig of the second (1:0), and its
   * answer gets lost. A third goal brings the room back to 2:0, the value the row still shows from
   * its draw before the undo, and the organiser taps Rückgängig again. The row never drew the third
   * goal.
   */
  const goalRestoresDrawnValue: Step[] = [
    { kind: "goal", row: 0, half: "home" },
    { kind: "goal", row: 0, half: "home" },
    { kind: "live", reorder: false },
    { kind: "tap", row: 0, label: "Rückgängig" },
    { kind: "reach", row: 0 },
    { kind: "reply", row: 0, lost: true },
    { kind: "goal", row: 0, half: "home" },
    { kind: "tap", row: 0, label: "Rückgängig" },
    { kind: "reach", row: 0 },
  ];

  it(
    "keeps every helper goal that the organiser did not see before the tap that replaced it",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 4, maxLength: 24 }), async (steps) => {
          expect(await lostGoals(steps)).toEqual([]);
        }),
        {
          seed: SEED,
          numRuns: RUNS,
          endOnFailure: true,
          examples: [
            [secondGoalDuringQueue(false)],
            [secondGoalDuringQueue(true)],
            [goalUnderTypedHalf("400")],
            [goalUnderTypedHalf("drop")],
            [firstScoreDuringAbpfiff],
            [firstUndoOverGoal],
            [typedValueEqualsRoom],
            [sameScoreTappedAgain],
            [goalRestoresDrawnValue],
          ],
        },
      );
    },
    PROPERTY_TIMEOUT,
  );
});

describe("schedule step: moving a match", () => {
  const SCHEDULE = (
    JSON.parse(uiCatalogJson("de")) as {
      schedule: {
        moveConflict: string;
        undoConflict: string;
        gapNote: string;
        timingNote: string;
        conflictsNewOne: string;
        clashesOne: string;
      };
    }
  ).schedule;
  const CONFLICT = SCHEDULE.moveConflict;
  const UNDO_CONFLICT = SCHEDULE.undoConflict;
  const FIELD_LABEL = /\b(Feld|Tisch|Platz)\s+\d/;
  const stage = (fields: number) => ({
    id: "groups",
    kind: "group",
    order: 1,
    matchMinutes: 10,
    pauseMinutes: 2,
    fields,
    legs: 1,
  });
  const clock = (minutes: number) =>
    `2027-01-09T${String(9 + Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  /** `count` planned matches, `fields` per slot, 12 minutes from slot to slot. */
  const plan = (fields: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `m${i + 1}`,
      number: i + 1,
      stageId: "groups",
      groupId: "A",
      round: 1,
      field: (i % fields) + 1,
      scheduledAt: clock(Math.floor(i / fields) * 12),
      status: "scheduled",
      home: { kind: "team", teamId: `t${((2 * i) % 8) + 1}` },
      away: { kind: "team", teamId: `t${((2 * i + 1) % 8) + 1}` },
      score: null,
      penalties: null,
    }));
  const options = (fields: number, count: number, more: Partial<Options> = {}): Options => ({
    step: "schedule",
    teams: 8,
    stages: [stage(fields)],
    groups: [{ id: "A", stageId: "groups", name: "Gruppe A", entrants: [] }],
    matches: plan(fields, count),
    ...more,
  });
  type Page = Awaited<ReturnType<typeof openAdmin>>;
  /** What the helpers read of a page: the step and the body with dialogs and toasts. */
  type View = { step: FakeNode; body: FakeNode };

  /** Lets every answer and redraw of the page run. */
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  /** Number and time of each schedule row, as drawn. */
  const rows = (page: View) =>
    page.step
      .find((n) => n.tag === "tr" && n.classes().includes("sortable"))
      .map((row) => {
        const cells = row.find((n) => n.tag === "td");
        return `${cells[0]?.text()} ${cells[1]?.text()}`;
      });
  const roomTimes = (page: Page) =>
    [...page.room.matches]
      .sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)))
      .map((m) => `${String(m.number)} ${String(m.scheduledAt).slice(11)}`);
  const sheet = (page: View) => page.body.find((n) => n.tag === "dialog")[0];
  const moveButton = (page: View, n: number) =>
    page.step.find(
      (x) => x.tag === "button" && x.attrs["aria-label"] === `Spiel ${n} verschieben`,
    )[0];
  async function openSheet(page: View, n: number) {
    await moveButton(page, n)?.fire("click");
    const dialog = sheet(page);
    if (!dialog) throw new Error("no sheet");
    return dialog;
  }
  const slotLabels = (dialog: FakeNode) =>
    dialog.find((n) => n.tag === "label" && n.classes().includes("move-slot"));
  const radios = (dialog: FakeNode, name: string) =>
    dialog.find((n) => n.tag === "input" && n.attrs.name === name);
  async function choose(dialog: FakeNode, name: string, value: string) {
    for (const radio of radios(dialog, name)) radio.checked = radio.value === value;
    await radios(dialog, name)
      .find((radio) => radio.value === value)
      ?.fire("change");
  }
  const summary = (dialog: FakeNode) =>
    dialog.find((n) => n.attrs.class === "move-summary")[0]?.text();
  /** The warning about new conflicts, or null while it is hidden. */
  const clash = (dialog: FakeNode) => {
    const line = dialog.find((n) => n.attrs.class === "move-clash")[0];
    return line && !line.hidden ? line.text() : null;
  };
  const linesOf = (node: FakeNode, className: string) =>
    node
      .find((n) => n.tag === "ul" && n.attrs.class === className)
      .flatMap((list) => list.find((n) => n.tag === "li"))
      .map((n) => n.text());
  const changeLines = (dialog: FakeNode) => linesOf(dialog, "move-changes");
  const warningLines = (dialog: FakeNode) => linesOf(dialog, "move-conflicts");
  const gapNote = (node: FakeNode) =>
    node.find((n) => n.classes().includes("move-gap")).map((n) => n.text());
  async function confirmMove(page: View, dialog: FakeNode) {
    await dialog.find((n) => n.tag === "form")[0]?.fire("submit");
    await settle();
  }
  const toastTexts = (page: View) =>
    page.body.find((n) => n.attrs.class === "toast").map((n) => n.text());
  const undoButton = (page: View) =>
    page.body.find((n) => n.attrs.class === "toast-action" && n.text() === "Rückgängig")[0];

  describe("with one field", () => {
    it("lists every slot with its time and match, names no field, and offers no own slot", async () => {
      const page = await openAdmin(options(1, 5));
      const dialog = await openSheet(page, 5);
      expect(dialog.attrs.open).toBe("");
      expect(dialog.find((n) => n.tag === "h2")[0]?.text()).toBe("Spiel 5 verschieben");
      const labels = slotLabels(dialog);
      expect(labels.map((l) => l.text())).toEqual([
        "09:00Spiel 1: FC Team 1 gegen FC Team 2",
        "09:12Spiel 2: FC Team 3 gegen FC Team 4",
        "09:24Spiel 3: FC Team 5 gegen FC Team 6",
        "09:36Spiel 4: FC Team 7 gegen FC Team 8",
        "09:48Dieses Spiel",
      ]);
      expect(radios(dialog, "slot").map((r) => r.disabled)).toEqual([
        false,
        false,
        false,
        false,
        true,
      ]);
      expect(dialog.text()).not.toMatch(FIELD_LABEL);
      expect(page.text()).not.toMatch(FIELD_LABEL);
    });

    it("puts the focus on the first slot when the button opens the sheet", async () => {
      const page = await openAdmin(options(1, 5));
      const dialog = await openSheet(page, 5);
      expect(FakeNode.focused).toBe(radios(dialog, "slot")[0]);
    });

    it("shows what changes for the picked slot before anything is sent", async () => {
      const page = await openAdmin(options(1, 5));
      const dialog = await openSheet(page, 5);
      expect(summary(dialog)).toBe("Wähle eine Zeit, dann siehst du hier, was sich ändert.");
      await choose(dialog, "slot", "1");
      expect(summary(dialog)).toBe(
        "Spiel 5 spielt um 09:12. 1 weiteres Spiel bekommt eine neue Zeit.",
      );
      expect(changeLines(dialog)).toEqual(["Spiel 5: 09:48 → 09:12", "Spiel 2: 09:12 → 09:48"]);
      expect(clash(dialog)).toBeNull();
      await choose(dialog, "mode", "insert");
      expect(changeLines(dialog)).toEqual([
        "Spiel 5: 09:48 → 09:12",
        "Spiel 2: 09:12 → 09:24",
        "Spiel 3: 09:24 → 09:36",
        "Spiel 4: 09:36 → 09:48",
      ]);
      expect(page.sent).toEqual([]);
    });

    it("announces the preview in a polite live region", async () => {
      const page = await openAdmin(options(1, 3));
      const dialog = await openSheet(page, 3);
      const live = dialog.find((n) => n.attrs["aria-live"] === "polite");
      expect(live.map((n) => n.attrs.class)).toEqual(["move-preview"]);
      expect(live[0]?.find((n) => n.attrs.class === "move-summary")).toHaveLength(1);
    });

    it("works from the drawn snapshot: opening the sheet sends no request", async () => {
      const page = await openAdmin(options(1, 5));
      const before = page.requests.length;
      const dialog = await openSheet(page, 5);
      await choose(dialog, "slot", "0");
      expect(page.requests.length).toBe(before);
    });
  });

  describe("with four tables", () => {
    const tables = (count: number) => options(4, count, { fieldNoun: "table" });

    it("names the table in each slot and in the preview", async () => {
      const page = await openAdmin(tables(8));
      const dialog = await openSheet(page, 8);
      const labels = slotLabels(dialog);
      expect(labels[1]?.text()).toBe("09:00, Tisch 2Spiel 2: FC Team 3 gegen FC Team 4");
      await choose(dialog, "slot", "1");
      expect(summary(dialog)).toBe(
        "Spiel 8 spielt um 09:00 auf Tisch 2. 1 weiteres Spiel bekommt eine neue Zeit.",
      );
      // The swap puts the teams of Spiel 8 into the 09:00 slot and those of Spiel 2 into the
      // 09:12 slot; both slots hold these teams already.
      expect(clash(dialog)).toBe(
        "Achtung: danach stehen 2 neue Konflikte im Plan. " +
          "4 Teams spielen dann zweimal zur selben Zeit: " +
          "FC Team 7, FC Team 8, FC Team 3, FC Team 4.",
      );
      expect(warningLines(dialog)).toEqual([
        "Spiel 8: ein Team spielt gleichzeitig Spiel 4.",
        "Spiel 6: ein Team spielt gleichzeitig Spiel 2.",
      ]);
      expect(changeLines(dialog)).toEqual([
        "Spiel 8: 09:12, Tisch 4 → 09:00, Tisch 2",
        "Spiel 2: 09:00, Tisch 2 → 09:12, Tisch 4",
      ]);
    });

    it("saves the swap and the room and the page agree on times and tables", async () => {
      const page = await openAdmin(tables(8));
      await confirmMove(page, await pick(page, 8, "1"));
      expect(page.room.matches.find((m) => m.id === "m8")).toMatchObject({
        scheduledAt: "2027-01-09T09:00",
        field: 2,
      });
      expect(toastTexts(page)[0]).toBe("Spiel 8 und Spiel 2 getauscht.Rückgängig");
    });
  });

  describe("with two fields and one team in two matches", () => {
    /** Spiel 1 and Spiel 3 both name t1; Spiel 2 and Spiel 4 share no team with any other match. */
    const sharedTeam = () => {
      const teamsOf = [
        ["t1", "t2"],
        ["t3", "t4"],
        ["t1", "t5"],
        ["t6", "t7"],
      ];
      const matches = plan(2, 4).map((m, i) => ({
        ...m,
        home: { kind: "team", teamId: teamsOf[i]?.[0] },
        away: { kind: "team", teamId: teamsOf[i]?.[1] },
      }));
      return options(2, 4, { matches });
    };

    it("names the one team that plays twice, not a count of teams", async () => {
      const page = await openAdmin(sharedTeam());
      // The swap puts Spiel 3 (t1 against t5) into the 09:00 slot of Spiel 1 (t1 against t2).
      const dialog = await pick(page, 3, "1");
      expect(clash(dialog)).toBe(
        `${SCHEDULE.conflictsNewOne} ${SCHEDULE.clashesOne.replace("{team}", "FC Team 1")}`,
      );
      expect(clash(dialog)).not.toMatch(/Teams spielen dann/);
    });
  });

  /** Opens the sheet of match `n` and picks slot `slot`. */
  async function pick(page: View, n: number, slot: string, mode?: string) {
    const dialog = await openSheet(page, n);
    await choose(dialog, "slot", slot);
    if (mode) await choose(dialog, "mode", mode);
    return dialog;
  }

  describe("saving", () => {
    it("sends the new order at once with the version the view was drawn with", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1"));
      expect(page.sent).toEqual([
        {
          type: "reorderMatches",
          stageId: "groups",
          order: ["m1", "m5", "m3", "m4", "m2"],
          expectedVersion: 10,
        },
      ]);
      expect(sheet(page)).toBeUndefined();
    });

    it("inserts when the organiser chose insert", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1", "insert"));
      expect(page.sent[0]?.order).toEqual(["m1", "m5", "m2", "m3", "m4"]);
    });

    it("shows the new times while the room works, never a placeholder", async () => {
      const page = await openAdmin(options(1, 5));
      let whileSending: string[] = [];
      page.room.meanwhile = () => {
        whileSending = rows(page);
      };
      await confirmMove(page, await pick(page, 5, "1"));
      expect(whileSending).toEqual(["1 09:00", "5 09:12", "3 09:24", "4 09:36", "2 09:48"]);
      expect(rows(page)).toEqual(whileSending);
      expect(page.text()).not.toContain("…");
      expect(
        page.step.find((n) => n.tag === "button" && n.text() === "Reihenfolge speichern"),
      ).toEqual([]);
    });

    it("offers the undo in a toast that names the move", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1", "insert"));
      expect(toastTexts(page)).toEqual(["Spiel 5 verschoben, spielt jetzt um 09:12.Rückgängig"]);
    });

    it("gives the focus back to the row's button after the save", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1"));
      expect(FakeNode.focused).toBe(moveButton(page, 5));
    });
  });

  describe("undo", () => {
    it("sends the order from before with the version of the saved move", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1"));
      await undoButton(page)?.fire("click");
      await settle();
      expect(page.sent[1]).toEqual({
        type: "reorderMatches",
        stageId: "groups",
        order: ["m1", "m2", "m3", "m4", "m5"],
        expectedVersion: 11,
      });
      expect(rows(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(roomTimes(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(toastTexts(page)).toEqual(["Verschiebung zurückgenommen."]);
    });
  });

  describe("against a change on another device", () => {
    it("refuses the move after a helper started a match, shows the room's plan and says so", async () => {
      const page = await openAdmin(options(1, 5));
      page.room.meanwhile = (command) => {
        if (command.type === "reorderMatches")
          page.room.apply({ type: "startMatch", matchId: "m1" });
      };
      await confirmMove(page, await pick(page, 5, "1"));
      expect(page.notice()).toBe(CONFLICT);
      expect(rows(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(roomTimes(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(undoButton(page)).toBeUndefined();
    });

    it("sends the version of the opened sheet after a goal arrived while it was open", async () => {
      const live = { ...plan(1, 5)[0], status: "live", score: { home: 0, away: 0 } };
      const page = await openAdmin(options(1, 5, { matches: [live, ...plan(1, 5).slice(1)] }));
      const dialog = await pick(page, 5, "1");
      page.room.helperGoal("m1", "home");
      page.liveUpdate();
      await confirmMove(page, dialog);
      expect(page.sent.at(-1)?.expectedVersion).toBe(10);
      expect(page.notice()).toBe(CONFLICT);
      expect(roomTimes(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
    });

    it("refuses the undo after another organiser reordered, and keeps that newer plan", async () => {
      const page = await openAdmin(options(1, 5));
      await confirmMove(page, await pick(page, 5, "1"));
      page.room.apply({
        type: "reorderMatches",
        stageId: "groups",
        order: ["m4", "m5", "m3", "m1", "m2"],
        expectedVersion: 11,
      });
      await undoButton(page)?.fire("click");
      await settle();
      expect(page.sent.at(-1)?.expectedVersion).toBe(11);
      expect(page.notice()).toBe(UNDO_CONFLICT);
      expect(page.notice()).toBe(
        "Rückgängig ging nicht: jemand hat das Turnier inzwischen geändert. " +
          "Du siehst jetzt den aktuellen Plan.",
      );
      expect(roomTimes(page)).toEqual(["4 09:00", "5 09:12", "3 09:24", "1 09:36", "2 09:48"]);
      expect(rows(page)).toEqual(["4 09:00", "5 09:12", "3 09:24", "1 09:36", "2 09:48"]);
    });

    it("shows the drawn plan after a lost answer, and the next move cannot overwrite the room", async () => {
      const page = await openAdmin(options(1, 5));
      page.room.loseAnswer = true;
      await confirmMove(page, await pick(page, 5, "1"));
      expect(rows(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(undoButton(page)).toBeUndefined();
      await confirmMove(page, await pick(page, 4, "0"));
      expect(page.sent.at(-1)?.expectedVersion).toBe(10);
      expect(page.notice()).toBe(CONFLICT);
      expect(roomTimes(page)).toEqual(["1 09:00", "5 09:12", "3 09:24", "4 09:36", "2 09:48"]);
    });

    it("clears the connection notice of a lost answer when a later move saves", async () => {
      const page = await openAdmin(options(1, 5));
      page.room.loseAnswer = true;
      await confirmMove(page, await pick(page, 5, "1"));
      expect(page.notice()).toMatch(/^Keine Verbindung/);
      page.liveUpdate();
      await settle();
      await confirmMove(page, await pick(page, 4, "0"));
      expect(page.sent.at(-1)?.expectedVersion).toBe(11);
      expect(undoButton(page)).toBeDefined();
      expect(page.notice()).toBe("");
    });

    it("rolls the view back when the room refuses the move for another reason", async () => {
      const page = await openAdmin(options(1, 5));
      page.room.refuseOnce.set("reorderMatches", "badOrder");
      await confirmMove(page, await pick(page, 5, "1"));
      expect(rows(page)).toEqual(["1 09:00", "2 09:12", "3 09:24", "4 09:36", "5 09:48"]);
      expect(undoButton(page)).toBeUndefined();
    });
  });

  describe("matches that started or finished", () => {
    it("can move as the room allows and say their state in the slot list", async () => {
      const matches = plan(1, 4).map((m, i) =>
        i === 0 ? { ...m, status: "final", score: { home: 1, away: 0 } } : m,
      );
      const page = await openAdmin(options(1, 4, { matches }));
      const dialog = await openSheet(page, 4);
      const labels = slotLabels(dialog);
      expect(labels[0]?.text()).toBe("09:00Spiel 1: FC Team 1 gegen FC Team 2 · gespielt");
      expect(radios(dialog, "slot")[0]?.disabled).toBe(false);
    });
  });

  it("offers no move in a stage with one match", async () => {
    const page = await openAdmin(options(1, 1));
    expect(moveButton(page, 1)).toBeUndefined();
    expect(page.text()).not.toContain("Verschieben");
  });

  describe("closing without a move", () => {
    it("sends nothing and gives the focus back to the row's button on Abbrechen", async () => {
      const page = await openAdmin(options(1, 5));
      const dialog = await pick(page, 5, "1");
      await dialog.find((n) => n.tag === "button" && n.text() === "Abbrechen")[0]?.fire("click");
      expect(sheet(page)).toBeUndefined();
      expect(dialog.attrs.open).toBeUndefined();
      expect(page.sent).toEqual([]);
      expect(FakeNode.focused).toBe(moveButton(page, 5));
    });

    it("gives the focus back after Escape, which closes the dialog in the browser", async () => {
      const page = await openAdmin(options(1, 5));
      const dialog = await pick(page, 3, "1");
      dialog.close();
      await dialog.fire("close");
      expect(sheet(page)).toBeUndefined();
      expect(FakeNode.focused).toBe(moveButton(page, 3));
      expect(page.sent).toEqual([]);
    });
  });

  describe("drag and drop", () => {
    it("saves a drop at once as an insert with the drawn version", async () => {
      const page = await openAdmin(options(1, 5));
      const sortable = () =>
        page.step.find((n) => n.tag === "tr" && n.classes().includes("sortable"));
      const data = new Map<string, string>();
      const transfer = {
        get types() {
          return [...data.keys()];
        },
        setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) ?? "",
        effectAllowed: "",
      };
      await sortable()[4]?.fire("dragstart", { dataTransfer: transfer });
      await sortable()[1]?.fire("drop", { dataTransfer: transfer });
      await settle();
      expect(page.sent).toEqual([
        {
          type: "reorderMatches",
          stageId: "groups",
          order: ["m1", "m5", "m2", "m3", "m4"],
          expectedVersion: 10,
        },
      ]);
      expect(toastTexts(page)).toEqual(["Spiel 5 verschoben, spielt jetzt um 09:12.Rückgängig"]);
    });
  });

  /** Drags schedule row `from` onto row `to`, as the browser fires it. */
  async function drag(page: View, from: number, to: number) {
    const sortable = () =>
      page.step.find((n) => n.tag === "tr" && n.classes().includes("sortable"));
    const data = new Map<string, string>();
    const transfer = {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      effectAllowed: "",
    };
    await sortable()[from]?.fire("dragstart", { dataTransfer: transfer });
    await sortable()[to]?.fire("drop", { dataTransfer: transfer });
    await settle();
  }
  /**
   * Enter as the browser takes it: the page may cancel the key; if it does not, a button is clicked
   * and a radio button submits its form.
   */
  async function pressEnter() {
    const target = FakeNode.focused;
    let cancelled = false;
    await target?.fire("keydown", { key: "Enter", preventDefault: () => (cancelled = true) });
    if (cancelled) {
      await settle();
      return;
    }
    if (target?.tag === "input" || target?.attrs.type === "submit") {
      let form: FakeNode | null | undefined = target;
      while (form && form.tag !== "form") form = form.parent;
      await form?.fire("submit");
    } else {
      await target?.fire("click");
    }
    await settle();
  }
  const picked = (dialog: FakeNode, name: string) =>
    radios(dialog, name)
      .filter((r) => r.checked)
      .map((r) => r.value);

  describe("a drop in a plan whose moves change other matches", () => {
    // Eight matches, two per slot on four fields: two fields stay free in every slot.
    const gaps = () => options(4, 8, { matches: plan(2, 8) });
    // Five full slots on one field, planned with 12 minutes per slot; the pause is longer now.
    const timing = () => options(1, 5, { stages: [{ ...stage(1), pauseMinutes: 5 }] });

    it("opens the sheet with the dropped slot picked as an insert and saves nothing yet", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      const dialog = sheet(page);
      expect(dialog?.find((n) => n.tag === "h2")[0]?.text()).toBe("Spiel 8 verschieben");
      expect(picked(dialog!, "slot")).toEqual(["1"]);
      expect(picked(dialog!, "mode")).toEqual(["insert"]);
      expect(summary(dialog!)).toMatch(/^Spiel 8 spielt um 09:00 auf Feld 2\. \d+ weitere Spiele/);
      expect(changeLines(dialog!).length).toBeGreaterThan(2);
      expect(gapNote(dialog!)).toEqual([SCHEDULE.gapNote]);
      expect(page.sent).toEqual([]);
      expect(rows(page)).toEqual(plan(2, 8).map((m) => `${m.number} ${m.scheduledAt.slice(11)}`));
    });

    it("puts the focus on Abbrechen, so Enter after a drop sends nothing and closes the sheet", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      expect(FakeNode.focused?.tag).toBe("button");
      expect(FakeNode.focused?.text()).toBe("Abbrechen");
      await pressEnter();
      expect(page.sent).toEqual([]);
      expect(sheet(page)).toBeUndefined();
    });

    it("scrolls the slot list to the picked slot, then the sheet to the mode and the slot", async () => {
      const page = await openAdmin(gaps());
      FakeNode.scrolledIntoView = null;
      await drag(page, 7, 1);
      const dialog = sheet(page)!;
      const insert = radios(dialog, "mode").find((r) => r.value === "insert");
      const list = dialog.find((n) => n.classes().includes("move-slot-list"))[0];
      expect(list?.scrollTop).toBe(FAKE_ROW_PX);
      expect(dialog.find((n) => n.tag === "form")[0]?.scrollTop).toBe(0);
      expect(FakeNode.scrolledNodes).toEqual([insert?.parent, slotLabels(dialog)[1]]);
    });

    it("keeps the scroll padding as tall as the confirm block at open and after each pick", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      const dialog = sheet(page)!;
      const form = dialog.find((n) => n.tag === "form")[0]!;
      const block = dialog.find((n) => n.classes().includes("move-confirm"))[0]!;
      const paddingIsBlock = () =>
        expect(form.styleProperties["scroll-padding-bottom"]).toBe(`${block.offsetHeight}px`);
      expect(block.offsetHeight).toBeGreaterThan(0);
      paddingIsBlock();
      await choose(dialog, "slot", "4");
      paddingIsBlock();
      await choose(dialog, "mode", "swap");
      paddingIsBlock();
    });

    it("scrolls the slot list back to its top for the first slot", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 0);
      const dialog = sheet(page)!;
      expect(picked(dialog, "slot")).toEqual(["0"]);
      expect(dialog.find((n) => n.classes().includes("move-slot-list"))[0]?.scrollTop).toBe(0);
    });

    it("keeps the scroll padding as tall as the confirm block when the block changes size on its own", async () => {
      const page = await openAdmin(gaps());
      FakeResizeObserver.instances = [];
      await drag(page, 7, 1);
      const dialog = sheet(page)!;
      const form = dialog.find((n) => n.tag === "form")[0]!;
      const block = dialog.find((n) => n.classes().includes("move-confirm"))[0]!;
      const summaryText = dialog.find((n) => n.classes().includes("move-summary"))[0]!;
      const [observer] = FakeResizeObserver.instances;
      expect(observer?.observed).toEqual([block]);
      const before = block.offsetHeight;
      // The summary wraps to more lines, as when a font loads or the screen turns.
      summaryText.textContent = `${summaryText.textContent} ${"x".repeat(60)}`;
      expect(block.offsetHeight).toBe(before + 61);
      expect(form.styleProperties["scroll-padding-bottom"]).toBe(`${before}px`);
      observer?.resize();
      expect(form.styleProperties["scroll-padding-bottom"]).toBe(`${before + 61}px`);
    });

    it("stops watching the confirm block when the sheet closes", async () => {
      const page = await openAdmin(gaps());
      FakeResizeObserver.instances = [];
      await drag(page, 7, 1);
      const dialog = sheet(page)!;
      expect(FakeResizeObserver.instances.map((o) => o.disconnected)).toEqual([false]);
      await dialog.find((n) => n.tag === "button" && n.text() === "Abbrechen")[0]?.fire("click");
      expect(FakeResizeObserver.instances.map((o) => o.disconnected)).toEqual([true]);
    });

    it("watches the confirm block of a sheet opened by the row button, and stops when it closes", async () => {
      const page = await openAdmin(gaps());
      FakeResizeObserver.instances = [];
      const dialog = await openSheet(page, 8);
      const form = dialog.find((n) => n.tag === "form")[0]!;
      const block = dialog.find((n) => n.classes().includes("move-confirm"))[0]!;
      const summaryText = dialog.find((n) => n.classes().includes("move-summary"))[0]!;
      const [observer] = FakeResizeObserver.instances;
      expect(FakeResizeObserver.instances).toHaveLength(1);
      expect(observer?.observed).toEqual([block]);
      expect(observer?.boxes).toEqual(["border-box"]);
      const before = block.offsetHeight;
      summaryText.textContent = `${summaryText.textContent} ${"x".repeat(60)}`;
      observer?.resize();
      expect(form.styleProperties["scroll-padding-bottom"]).toBe(`${before + 61}px`);
      await dialog.find((n) => n.tag === "button" && n.text() === "Abbrechen")[0]?.fire("click");
      expect(observer?.disconnected).toBe(true);
    });

    it("does not save on Enter in a radio button, only on the Verschieben button", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      const dialog = sheet(page)!;
      for (const radio of [radios(dialog, "mode")[0]!, radios(dialog, "slot")[1]!]) {
        radio.focus();
        await pressEnter();
        expect(page.sent).toEqual([]);
        expect(sheet(page)).toBe(dialog);
      }
      dialog.find((n) => n.tag === "button" && n.text() === "Verschieben")[0]?.focus();
      await pressEnter();
      expect(page.sent.map((c) => c.order)).toEqual([
        ["m1", "m8", "m2", "m3", "m4", "m5", "m6", "m7"],
      ]);
    });

    it("saves the dropped order only at the confirm, and offers no undo", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      await confirmMove(page, sheet(page)!);
      expect(page.sent.map((c) => c.order)).toEqual([
        ["m1", "m8", "m2", "m3", "m4", "m5", "m6", "m7"],
      ]);
      expect(undoButton(page)).toBeUndefined();
    });

    it("keeps the drawn order after a cancelled drop, so the next drop moves the dragged match", async () => {
      const page = await openAdmin(gaps());
      await drag(page, 7, 1);
      await sheet(page)!
        .find((n) => n.tag === "button" && n.text() === "Abbrechen")[0]
        ?.fire("click");
      expect(page.sent).toEqual([]);
      await drag(page, 6, 2);
      const dialog = sheet(page)!;
      expect(dialog.find((n) => n.tag === "h2")[0]?.text()).toBe("Spiel 7 verschieben");
      await confirmMove(page, dialog);
      expect(page.sent.map((c) => c.order)).toEqual([
        ["m1", "m2", "m7", "m3", "m4", "m5", "m6", "m8"],
      ]);
    });

    it("opens the sheet with the timing note when only the timing changed after the plan", async () => {
      const page = await openAdmin(timing());
      const note =
        "Seit der Spielplan erstellt wurde, hat sich in dieser Phase die Spielzeit, " +
        "die Pause oder die Anzahl der Felder geändert. " +
        "Beim Verschieben bekommen alle Spiele dieser Phase Zeiten nach der neuen Einstellung, " +
        "auch Spiele, die du nicht verschiebst. Das lässt sich nicht rückgängig machen.";
      expect(gapNote(page.step)).toEqual([note]);
      await drag(page, 4, 1);
      expect(gapNote(sheet(page)!)).toEqual([note]);
      expect(page.sent).toEqual([]);
    });

    it("names no gap and no timing in a full plan, where a drop saves at once", async () => {
      const page = await openAdmin(options(1, 5));
      expect(gapNote(page.step)).toEqual([]);
      await drag(page, 4, 1);
      expect(sheet(page)).toBeUndefined();
      expect(page.sent).toHaveLength(1);
    });
  });

  it("calls a further group round after the group stage the final round", async () => {
    const page = await openAdmin(
      options(1, 3, { stages: [stage(1), { ...stage(1), id: "round2", order: 2 }] }),
    );
    expect(page.step.find((n) => n.tag === "h3").map((n) => n.text())).toEqual([
      "Gruppenphase",
      "Finalphase",
    ]);
  });

  describe("against the real room, in a full plan and in a plan with gaps", () => {
    const TOURNAMENT_START = "2027-01-09T09:00";
    // Each plan starts an hour after the tournament start, as a plan made later in the day.
    const PLAN_START = "2027-01-09T10:00";
    const timing = { matchMinutes: 10, pauseMinutes: 2 };
    type Plan = "full" | "gaps" | "finals" | "shortLastSlot" | "knockout";
    /** Teams, fields and whether two groups of four feed a final stage, per plan. */
    const PLANS: Record<Plan, { teams: number; fields: number; finalStage: boolean }> = {
      full: { teams: 4, fields: 1, finalStage: false },
      gaps: { teams: 5, fields: 4, finalStage: false },
      finals: { teams: 8, fields: 4, finalStage: true },
      shortLastSlot: { teams: 8, fields: 3, finalStage: false },
      knockout: { teams: 8, fields: 2, finalStage: true },
    };
    /**
     * How full the slots of one stage are: all, all but a shorter last one, or at least one slot
     * before the last with free fields (the last slot may be short in any plan).
     */
    type SlotFill = "full" | "shortLast" | "gaps";
    /** The slot fill of each stage that a plan name promises. */
    const PLAN_SHAPES: Record<Plan, Record<string, SlotFill>> = {
      full: { groups: "full" },
      gaps: { groups: "gaps" },
      finals: { groups: "full", finals: "gaps" },
      shortLastSlot: { groups: "shortLast" },
      knockout: { groups: "full", finals: "full" },
    };

    /** Why a stage's slots do not have the fill that its plan promises, or undefined when they do. */
    function slotFillFault(
      fill: SlotFill,
      slotSizes: number[],
      fields: number,
    ): string | undefined {
      const isFull = (size: number) => size === fields;
      const last = slotSizes.length - 1;
      const beforeLast = slotSizes.slice(0, last);
      const holds = {
        full: slotSizes.length > 0 && slotSizes.every(isFull),
        shortLast: slotSizes.length > 1 && beforeLast.every(isFull) && slotSizes[last]! < fields,
        gaps: beforeLast.some((size) => !isFull(size)),
      }[fill];
      return holds
        ? undefined
        : `expected ${fill} slots on ${fields} fields, got [${slotSizes.join(",")}]`;
    }

    describe("slotFillFault", () => {
      it.each<{ fill: SlotFill; slotSizes: number[]; holds: boolean }>([
        { fill: "full", slotSizes: [], holds: false },
        { fill: "full", slotSizes: [3, 3, 3], holds: true },
        { fill: "full", slotSizes: [3, 3, 1], holds: false },
        { fill: "gaps", slotSizes: [3, 3, 1], holds: false },
        { fill: "gaps", slotSizes: [3, 1, 3], holds: true },
        { fill: "gaps", slotSizes: [], holds: false },
        { fill: "shortLast", slotSizes: [1], holds: false },
        { fill: "shortLast", slotSizes: [3, 3, 1], holds: true },
        { fill: "shortLast", slotSizes: [3, 1, 3], holds: false },
        { fill: "shortLast", slotSizes: [3, 1, 1], holds: false },
        { fill: "shortLast", slotSizes: [3, 3, 3], holds: false },
      ])("$fill on $slotSizes holds: $holds", ({ fill, slotSizes, holds }) => {
        expect(slotFillFault(fill, slotSizes, 3) === undefined).toBe(holds);
      });
    });

    /** The number of matches in each slot of a stage, in time order. */
    function slotSizesOf(matches: { stageId: string; scheduledAt: string }[], stageId: string) {
      const perSlot = new Map<string, number>();
      for (const m of matches.filter((match) => match.stageId === stageId)) {
        perSlot.set(m.scheduledAt, (perSlot.get(m.scheduledAt) ?? 0) + 1);
      }
      return [...perSlot].sort(([a], [b]) => a.localeCompare(b)).map(([, size]) => size);
    }

    /** Fails with the plan name when the seeded room does not have the shape that the plan name promises. */
    function expectPlanShape(
      plan: Plan,
      matches: { stageId: string; scheduledAt: string }[],
      fields: number,
    ) {
      for (const [stageId, fill] of Object.entries(PLAN_SHAPES[plan])) {
        const fault = slotFillFault(fill, slotSizesOf(matches, stageId), fields);
        if (fault) throw new Error(`plan "${plan}", stage "${stageId}": ${fault}`);
      }
    }

    const groupOf = (id: string, teams: number[]) => ({
      id,
      stageId: "groups",
      name: `Gruppe ${id}`,
      entrants: teams.map((n) => ({ kind: "team", teamId: `t${n}` })),
    });

    /**
     * The organiser page on a plan in the real room behind the Worker. `full`: one field, four
     * teams, six matches, each slot full. `gaps`: four fields, five teams, two matches per slot,
     * so two fields stay free in every slot. `finals`: two groups of four on four fields, then
     * the semifinals in one slot and the final and the third-place match in the next.
     * `shortLastSlot`: eight teams, 28 matches on three fields, so the last slot holds one match.
     * `knockout`: like `finals` on two fields, so every slot of the final stage is full.
     */
    async function openRealPlan(plan: Plan) {
      vi.resetModules();
      const slug = `move-${Math.random().toString(36).slice(2, 8)}`;
      const { cookie } = await signInAs();
      let version = await createTournament(cookie, slug);
      const admin = async (cmd: Record<string, unknown>) => {
        const res = await command(cookie, slug, { ...cmd, expectedVersion: version });
        const body = await json<{ version: number }>(res);
        if (res.status !== 200) throw new Error(`${String(cmd.type)}: ${JSON.stringify(body)}`);
        version = body.version;
      };
      const { teams, fields, finalStage } = PLANS[plan];
      await admin({
        type: "setTeams",
        teams: Array.from({ length: teams }, (_, i) => team(i + 1)),
      });
      await admin({
        type: "setStages",
        stages: [
          { id: "groups", kind: "group", order: 1, fields, ...timing },
          ...(finalStage ? [{ id: "finals", kind: "bracket", order: 2, fields, ...timing }] : []),
        ],
      });
      await admin({
        type: "setGroups",
        stageId: "groups",
        groups: finalStage
          ? [groupOf("A", [1, 2, 3, 4]), groupOf("B", [5, 6, 7, 8])]
          : [
              groupOf(
                "A",
                Array.from({ length: teams }, (_, i) => i + 1),
              ),
            ],
      });
      await admin({ type: "generateGroupSchedule", stageId: "groups", start: PLAN_START });
      if (finalStage) {
        await admin({
          type: "addBracket",
          stageId: "finals",
          bracket: { kind: "semifinal", groupIds: ["A", "B"], thirdPlace: true },
        });
      }
      const snapshot = await adminState(cookie, slug);
      expect(snapshot.state.settings.startAt).toBe(TOURNAMENT_START);
      expectPlanShape(plan, snapshot.state.matches, fields);
      const sent: Sent[] = [];
      vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string }) => {
        if (path.split("?")[0]!.endsWith("/commands")) {
          sent.push(JSON.parse(init.body ?? "{}") as Sent);
        }
        const res = await call(path, {
          cookie,
          method: init?.method,
          ...(init?.body === undefined ? {} : { body: init.body }),
        });
        const text = await res.text();
        return { status: res.status, json: async () => JSON.parse(text) };
      });
      const page = new FakeDocument({
        ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) },
        data: {
          "turnierwand-snapshot": snapshot,
          "turnierwand-page": { slug, role: "admin" },
        },
      });
      vi.stubGlobal("Node", FakeNode);
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
      vi.stubGlobal("FormData", FakeFormData);
      vi.stubGlobal("location", { pathname: `/admin/t/${slug}`, search: "?step=schedule" });
      vi.stubGlobal("history", { pushState: () => {} });
      vi.stubGlobal("window", { addEventListener: () => {} });
      vi.stubGlobal("confirm", () => true);
      vi.stubGlobal("document", page);
      await import("../public/js/admin.js");
      const room = () => adminState(cookie, slug);
      return {
        step: page.slot("step"),
        body: page.body,
        sent,
        room,
        /** Each match of a stage: "Spiel N" and its place, as the preview words it. */
        places: async (stageId = "groups") => {
          const matches = (await room()).state.matches.filter((m) => m.stageId === stageId);
          return new Map(matches.map((m) => [`Spiel ${m.number}`, wordsOf(m, fields)]));
        },
        numberOf: async (pick: (m: { home: { kind: string } }) => boolean, stageId: string) =>
          (await room()).state.matches.find((m) => m.stageId === stageId && pick(m))!.number,
      };
    }

    /** "um 10:12 auf Feld 2" for the place words "10:12, Feld 2". */
    const atOf = (place: string) => {
      const [time, field] = place.split(", ");
      return field ? `um ${time} auf ${field}` : `um ${time}`;
    };

    /** "10:12" with one field, "10:12, Feld 2" with several. */
    const wordsOf = (m: { scheduledAt: string; field: number }, fields: number) =>
      fields === 1 ? m.scheduledAt.slice(11) : `${m.scheduledAt.slice(11)}, Feld ${m.field}`;

    /** "Spiel N: from → to" for each match whose place the room changed, sorted. */
    const changedIn = (before: Map<string, string>, after: Map<string, string>) =>
      [...after]
        .filter(([match, place]) => before.get(match) !== place)
        .map(([match, place]) => `${match}: ${before.get(match)} → ${place}`)
        .sort();

    /** Saves a pick through the sheet; answers the preview's change list and the toast. */
    async function moveThroughSheet(
      page: Awaited<ReturnType<typeof openRealPlan>>,
      n: number,
      slot: string,
      mode?: string,
    ) {
      const dialog = await pick(page, n, slot, mode);
      const preview = changeLines(dialog).sort();
      await confirmMove(page, dialog);
      return { preview, toast: toastTexts(page)[0] };
    }

    describe("a full plan", () => {
      it("lists each slot with the time of the match there now and says nothing about gaps", async () => {
        const page = await openRealPlan("full");
        const dialog = await openSheet(page, 6);
        expect(slotLabels(dialog).map((l) => l.text().slice(0, 5))).toEqual([
          "10:00",
          "10:12",
          "10:24",
          "10:36",
          "10:48",
          "11:00",
        ]);
        expect(dialog.text()).toContain("jetzt um 11:00.");
        expect(gapNote(dialog)).toEqual([]);
        expect(gapNote(page.step)).toEqual([]);
        expect(dialog.text()).toContain("Tauschen: es bekommt die bisherige Zeit");
      });

      it("swaps: the preview names what the room changes, and the toast offers the undo", async () => {
        const page = await openRealPlan("full");
        const before = await page.places();
        const { preview, toast } = await moveThroughSheet(page, 6, "1");
        expect(preview).toEqual(changedIn(before, await page.places()));
        expect(preview).toEqual(["Spiel 2: 10:12 → 11:00", "Spiel 6: 11:00 → 10:12"]);
        expect(toast).toBe("Spiel 6 und Spiel 2 getauscht.Rückgängig");
      });

      it("inserts: the preview names what the room changes, and the toast offers the undo", async () => {
        const page = await openRealPlan("full");
        const before = await page.places();
        const { preview, toast } = await moveThroughSheet(page, 6, "1", "insert");
        expect(preview).toEqual(changedIn(before, await page.places()));
        expect(preview).toHaveLength(5);
        expect(toast).toBe("Spiel 6 verschoben, spielt jetzt um 10:12.Rückgängig");
      });

      it("drags: the toast names the time the room stored and offers the undo", async () => {
        const page = await openRealPlan("full");
        await drag(page, 5, 1);
        expect((await page.places()).get("Spiel 6")).toBe("10:12");
        expect(toastTexts(page)).toEqual(["Spiel 6 verschoben, spielt jetzt um 10:12.Rückgängig"]);
      });

      it("drags and undoes: the room has every time and field of before again", async () => {
        const page = await openRealPlan("full");
        const before = await page.places();
        await drag(page, 5, 1);
        expect(await page.places()).not.toEqual(before);
        await undoButton(page)?.fire("click");
        await settle();
        expect(page.sent.map((c) => c.type)).toEqual(["reorderMatches", "reorderMatches"]);
        expect(await page.places()).toEqual(before);
        expect(toastTexts(page)).toEqual(["Verschiebung zurückgenommen."]);
      });

      it("undoes: the room has every time and field of before again", async () => {
        const page = await openRealPlan("full");
        const before = await page.places();
        await moveThroughSheet(page, 6, "1");
        await undoButton(page)?.fire("click");
        await settle();
        expect(page.sent.map((c) => c.type)).toEqual(["reorderMatches", "reorderMatches"]);
        expect(await page.places()).toEqual(before);
        expect(toastTexts(page)).toEqual(["Verschiebung zurückgenommen."]);
      });
    });

    describe("a plan with gaps", () => {
      it("lists each slot with the real time and field of the match there now", async () => {
        const page = await openRealPlan("gaps");
        const now = await page.places();
        const dialog = await openSheet(page, 10);
        const labels = slotLabels(dialog).map((l) => l.text());
        // Two matches per slot on fields 1 and 2, five slots.
        expect(labels.map((l) => l.slice(0, 13))).toEqual(
          [...now.values()].sort().map((place) => place.slice(0, 13)),
        );
        expect(labels[2]?.slice(0, 13)).toBe("10:12, Feld 1");
        expect(dialog.text()).toContain(`jetzt um 10:48 auf Feld 2.`);
        expect(now.get("Spiel 10")).toBe("10:48, Feld 2");
        expect(dialog.text()).not.toContain("bekommt die bisherige Zeit");
        expect(dialog.text()).toContain("Tauschen: die beiden Spiele tauschen ihren Platz");
      });

      it("says before the pick and on the step that other matches move too", async () => {
        const page = await openRealPlan("gaps");
        const note =
          "Beim Verschieben rücken die Spiele dieser Phase ohne Lücke zusammen, auch Spiele, " +
          "die du nicht verschiebst. Das lässt sich nicht rückgängig machen.";
        expect(gapNote(page.step)).toEqual([note]);
        expect(gapNote(await openSheet(page, 10))).toEqual([note]);
      });

      it("swaps: the preview names every match the room retimes, and the toast offers no undo", async () => {
        const page = await openRealPlan("gaps");
        const before = await page.places();
        const { preview, toast } = await moveThroughSheet(page, 10, "8");
        const changed = changedIn(before, await page.places());
        expect(preview).toEqual(changed);
        expect(changed.length).toBeGreaterThan(2);
        expect(toast).toBe(
          `Spiel 10 verschoben, spielt jetzt ${atOf((await page.places()).get("Spiel 10")!)}. ` +
            `${changed.length - 1} weitere Spiele haben jetzt eine neue Zeit.`,
        );
        expect(undoButton(page)).toBeUndefined();
      });

      it("inserts: the preview names every match the room retimes, and the toast offers no undo", async () => {
        const page = await openRealPlan("gaps");
        const before = await page.places();
        const { preview, toast } = await moveThroughSheet(page, 10, "0", "insert");
        const changed = changedIn(before, await page.places());
        expect(preview).toEqual(changed);
        expect(toast).toBe(
          "Spiel 10 verschoben, spielt jetzt um 10:00 auf Feld 1. " +
            `${changed.length - 1} weitere Spiele haben jetzt eine neue Zeit.`,
        );
        expect(undoButton(page)).toBeUndefined();
      });

      it("drags: the sheet previews what the room retimes, and the toast offers no undo", async () => {
        const page = await openRealPlan("gaps");
        const before = await page.places();
        await drag(page, 9, 0);
        expect(page.sent).toEqual([]);
        const dialog = sheet(page)!;
        const preview = changeLines(dialog).sort();
        expect(clash(dialog)).toMatch(/^Achtung: danach /);
        await confirmMove(page, dialog);
        const changed = changedIn(before, await page.places());
        expect(preview).toEqual(changed);
        expect(toastTexts(page)).toEqual([
          "Spiel 10 verschoben, spielt jetzt um 10:00 auf Feld 1. " +
            `${changed.length - 1} weitere Spiele haben jetzt eine neue Zeit.`,
        ]);
        expect(undoButton(page)).toBeUndefined();
      });

      it("offers no undo that would claim the old times back: the room keeps the move", async () => {
        const page = await openRealPlan("gaps");
        await moveThroughSheet(page, 10, "8");
        const moved = await page.places();
        expect(undoButton(page)).toBeUndefined();
        expect(page.body.text()).not.toContain("Rückgängig");
        await settle();
        expect(page.sent).toHaveLength(1);
        expect(await page.places()).toEqual(moved);
      });
    });

    describe("a plan that keeps its places, in other shapes", () => {
      type RealPage = Awaited<ReturnType<typeof openRealPlan>>;
      /** Every match of both stages: "Spiel N" and its place. */
      const placesOfBoth = async (page: RealPage) =>
        new Map([...(await page.places("groups")), ...(await page.places("finals"))]);

      /** Moves, checks that the toast offers the undo, takes it, and returns the places before and after the move. */
      async function moveAndUndo(page: RealPage, move: () => Promise<void>) {
        const before = await placesOfBoth(page);
        await move();
        const moved = await placesOfBoth(page);
        expect(undoButton(page)).toBeDefined();
        await undoButton(page)?.fire("click");
        await settle();
        return { before, moved, after: await placesOfBoth(page) };
      }

      it("undoes a drag into the last slot, which holds fewer matches than there are fields", async () => {
        const page = await openRealPlan("shortLastSlot");
        const rowCount = (await page.places()).size;
        const { before, moved, after } = await moveAndUndo(page, () => drag(page, 0, rowCount - 1));
        expect(moved).not.toEqual(before);
        expect(page.sent.map((c) => c.type)).toEqual(["reorderMatches", "reorderMatches"]);
        expect(after).toEqual(before);
      });

      it("undoes a drag in a final stage whose slots are all full", async () => {
        const page = await openRealPlan("knockout");
        const groupRows = (await page.places("groups")).size;
        const { before, moved, after } = await moveAndUndo(page, () =>
          drag(page, groupRows, groupRows + 2),
        );
        expect(moved).not.toEqual(before);
        expect(page.sent.map((c) => c.type)).toEqual(["reorderMatches", "reorderMatches"]);
        expect(after).toEqual(before);
      });

      it("undoes a drag in a full group stage and leaves the final stage with its gaps untouched", async () => {
        const page = await openRealPlan("finals");
        const finalsBefore = await page.places("finals");
        const { before, moved, after } = await moveAndUndo(page, () => drag(page, 5, 0));
        expect(moved).not.toEqual(before);
        expect(await page.places("finals")).toEqual(finalsBefore);
        expect(page.sent.map((c) => c.type)).toEqual(["reorderMatches", "reorderMatches"]);
        expect(after).toEqual(before);
      });
    });

    it("warns about every conflict the room stores when the final and the third-place match swap", async () => {
      const page = await openRealPlan("finals");
      const isFinal = (m: { home: { kind: string } }) => m.home.kind === "matchWinner";
      const isThird = (m: { home: { kind: string } }) => m.home.kind === "matchLoser";
      const final = await page.numberOf(isFinal, "finals");
      const third = await page.numberOf(isThird, "finals");
      expect((await page.room()).conflicts).toEqual([]);
      const dialog = await openSheet(page, final);
      const slot = slotLabels(dialog).findIndex((l) => l.text().includes(`Spiel ${third}:`));
      await choose(dialog, "slot", String(slot));
      expect(clash(dialog)).toBe("Achtung: danach stehen 8 neue Konflikte im Plan.");
      const warned = warningLines(dialog).sort();
      await confirmMove(page, dialog);
      const stored = (await page.room()).conflicts;
      expect(stored).toHaveLength(8);
      // The conflict list of each stage, below its table (match rows list their own issues).
      const listed = page.step
        .find((n) => n.tag === "ul" && n.attrs.class === "issues" && n.parent?.tag === "section")
        .flatMap((list) => list.find((n) => n.tag === "li"))
        .map((n) => n.text());
      expect(warned).toEqual(listed.sort());
    });
  });
});
