import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { finalRanking } from "../src/core/final-ranking";
import { evaluateTournament } from "../src/core/resolve";
import type { TournamentState } from "../src/core/types";
import type { AdminSnapshot, HelperSnapshot, PublicSnapshot } from "../src/room/snapshot";
import type { AuditEntry } from "../src/tournament-room";
import { call, command, json, setUpCup, signInAs } from "./helpers/api";

interface Answer {
  ok: boolean;
  code?: string;
  version: number;
  changed?: boolean;
  snapshot: PublicSnapshot;
  data?: Record<string, unknown>;
  issues?: unknown[];
  warnings?: unknown[];
}

const helperCommand = (token: string, body: Record<string, unknown>) =>
  call(`/api/v1/helper/${token}/commands`, { body });

async function adminState(cookie: string, slug: string): Promise<AdminSnapshot> {
  const res = await call(`/api/v1/admin/tournaments/${slug}/state`, { cookie });
  expect(res.status).toBe(200);
  return json<AdminSnapshot>(res);
}

async function audit(cookie: string, slug: string): Promise<AuditEntry[]> {
  const res = await call(`/api/v1/admin/tournaments/${slug}/audit`, { cookie });
  return (await json<{ entries: AuditEntry[] }>(res)).entries;
}

type StateMatch = TournamentState["matches"][number];

/** Plays a group match so that the team with the lower id wins 3:0: ranks never tie. */
const playOrdered = (token: string, m: StateMatch) => {
  const homeId = m.home.kind === "team" ? m.home.teamId : "";
  const awayId = m.away.kind === "team" ? m.away.teamId : "";
  return homeId < awayId ? playMatch(token, m.id, 3, 0) : playMatch(token, m.id, 0, 3);
};

/** Plays one match with the given score, through the helper link. */
async function playMatch(token: string, matchId: string, home: number, away: number) {
  expect((await helperCommand(token, { type: "startMatch", matchId })).status).toBe(200);
  for (let i = 0; i < home; i++) {
    await helperCommand(token, { type: "goal", matchId, side: "home", delta: 1 });
  }
  for (let i = 0; i < away; i++) {
    await helperCommand(token, { type: "goal", matchId, side: "away", delta: 1 });
  }
  const res = await helperCommand(token, { type: "finishMatch", matchId });
  expect(res.status).toBe(200);
  return json<Answer>(res);
}

describe("tournament room commands", () => {
  it("builds a cup: every write bumps the version and writes an audit entry", async () => {
    const { cookie, userId } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-build");
    // create, setTeams, setStages, setGroups, generate, addBracket, rotateHelperLink
    expect(version).toBe(7);
    const snap = await adminState(cookie, "cup-build");
    expect(snap.version).toBe(7);
    // 2 groups of 3: 6 group matches, then sf1, sf2, third, final.
    expect(snap.matches).toHaveLength(10);
    expect(snap.matches.map((m) => m.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(snap.issues.filter((i) => i.severity === "error")).toEqual([]);

    const entries = await audit(cookie, "cup-build");
    expect(entries.map((e) => e.version)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(entries.at(-1)?.type).toBe("create");
    expect(entries.every((e) => e.actor.kind === "admin" && e.actor.userId === userId)).toBe(true);
    const teams = entries.find((e) => e.type === "setTeams");
    expect(teams?.before).toEqual([]);
    expect(teams?.after).toHaveLength(6);
    // The helper token is shown once and never stored in the audit log.
    expect(JSON.stringify(entries)).not.toMatch(/"token"/);
  });

  it("refuses a stale expectedVersion and keeps the state", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-stale");
    const res = await command(cookie, "cup-stale", {
      type: "setTeams",
      expectedVersion: version - 1,
      teams: [],
    });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "versionConflict", version });
    expect((await adminState(cookie, "cup-stale")).version).toBe(version);
  });

  it("refuses a malformed command with 400", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-bad");
    const res = await command(cookie, "cup-bad", {
      type: "setTeams",
      expectedVersion: version,
      teams: [{ id: "", name: "x" }],
    });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe("badRequest");
  });

  it("refuses a write that validateTournament reports as an error", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-invalid");
    // Team a1 plays in group A; removing it breaks every reference.
    const res = await command(cookie, "cup-invalid", {
      type: "setTeams",
      expectedVersion: version,
      teams: ["a2", "a3", "b1", "b2", "b3"].map((id) => ({ id, name: `FC ${id}` })),
    });
    expect(res.status).toBe(422);
    const body = await json<Answer>(res);
    expect(body.code).toBe("invalidState");
    expect(JSON.stringify(body.issues)).toContain("unknownTeam");
    expect((await adminState(cookie, "cup-invalid")).version).toBe(version);
  });

  it("reorders matches with the full tournament as context and reports conflicts", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-reorder");
    const snap = await adminState(cookie, "cup-reorder");
    const group = snap.state.matches.filter((m) => m.stageId === "groups");
    const order = [...group].reverse().map((m) => m.id);
    const res = await command(cookie, "cup-reorder", {
      type: "reorderMatches",
      expectedVersion: version,
      stageId: "groups",
      order,
    });
    expect(res.status).toBe(200);
    const body = await json<Answer>(res);
    const conflicts = body.data?.conflicts as { kind: string }[];
    // With context, no source comes back unchecked.
    expect(conflicts.some((c) => c.kind === "sourceUnchecked")).toBe(false);
    const after = await adminState(cookie, "cup-reorder");
    const first = after.state.matches.find((m) => m.id === order[0]);
    expect(first?.scheduledAt).toBe("2027-01-09T09:00");
    expect(first?.field).toBe(1);
    // Numbers stay: helpers and printed plans use them.
    expect(after.state.matches.map((m) => m.number).sort((a, b) => a - b)).toEqual(
      snap.state.matches.map((m) => m.number).sort((a, b) => a - b),
    );
  });
});

describe("result entry", () => {
  it("counts every goal when two helpers enter at the same time", async () => {
    const { cookie } = await signInAs();
    const { version, token } = await setUpCup(cookie, "cup-race");
    // A second helper link for the same tournament.
    const second = await json<Answer>(
      await command(cookie, "cup-race", {
        type: "rotateHelperLink",
        expectedVersion: version,
        label: "Feld 2",
      }),
    );
    const token2 = String(second.data?.token);
    const matchId = "A-r1-1";
    expect((await helperCommand(token, { type: "startMatch", matchId })).status).toBe(200);
    // Both helpers start the match: the second start changes nothing.
    const again = await json<Answer>(await helperCommand(token2, { type: "startMatch", matchId }));
    expect(again.changed).toBe(false);

    const goals = Array.from({ length: 10 }, (_, i) =>
      helperCommand(i % 2 === 0 ? token : token2, {
        type: "goal",
        matchId,
        side: i < 6 ? "home" : "away",
        delta: 1,
      }),
    );
    const results = await Promise.all(goals);
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    const versions = await Promise.all(results.map(async (r) => (await json<Answer>(r)).version));
    expect(new Set(versions).size).toBe(10);
    const snap = await adminState(cookie, "cup-race");
    expect(snap.matches.find((m) => m.id === matchId)?.score).toEqual({ home: 6, away: 4 });
  });

  it("lets only one of two absolute corrections with the same version win", async () => {
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, "cup-abs");
    const matchId = "A-r1-1";
    const started = await json<Answer>(await helperCommand(token, { type: "startMatch", matchId }));
    const [a, b] = await Promise.all([
      helperCommand(token, {
        type: "setScore",
        matchId,
        score: { home: 2, away: 0 },
        expectedVersion: started.version,
      }),
      helperCommand(token, {
        type: "setScore",
        matchId,
        score: { home: 0, away: 3 },
        expectedVersion: started.version,
      }),
    ]);
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 409]);
  });

  it("refuses a correction from before an organiser change of the plan and accepts one after it", async () => {
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, "cup-plan-change");
    const matchId = "A-r1-1";
    const started = await json<Answer>(await helperCommand(token, { type: "startMatch", matchId }));
    const { stages } = (await adminState(cookie, "cup-plan-change")).state;
    const replan = await command(cookie, "cup-plan-change", {
      type: "setStages",
      stages: stages.map((s) => ({ ...s, pauseMinutes: s.pauseMinutes + 1 })),
      expectedVersion: started.version,
    });
    expect(replan.status).toBe(200);
    const afterReplan = (await json<Answer>(replan)).version;
    expect(afterReplan).toBe(started.version + 1);

    const staleScore = await helperCommand(token, {
      type: "setScore",
      matchId,
      score: { home: 2, away: 0 },
      expectedVersion: started.version,
    });
    const stalePenalties = await helperCommand(token, {
      type: "setPenalties",
      matchId,
      penalties: { home: 4, away: 3 },
      expectedVersion: started.version,
    });
    expect(staleScore.status).toBe(409);
    expect((await json(staleScore)).code).toBe("versionConflict");
    expect(stalePenalties.status).toBe(409);
    expect((await json(stalePenalties)).code).toBe("versionConflict");

    const currentScore = await helperCommand(token, {
      type: "setScore",
      matchId,
      score: { home: 2, away: 0 },
      expectedVersion: afterReplan,
    });
    expect(currentScore.status).toBe(200);
  });

  it("undoes the last result entries of a match, one by one", async () => {
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, "cup-undo");
    const matchId = "A-r1-1";
    // A helper undo names its entry by the version the entry's answer reported.
    const entry = async (body: Record<string, unknown>) =>
      (await json<{ version: number }>(await helperCommand(token, body))).version;
    const start = await entry({ type: "startMatch", matchId });
    const home = await entry({ type: "goal", matchId, side: "home", delta: 1 });
    const away = await entry({ type: "goal", matchId, side: "away", delta: 1 });
    const finish = await entry({ type: "finishMatch", matchId });
    const undo = (entryVersion: number) =>
      helperCommand(token, { type: "undo", matchId, entryVersion });
    const score = async () =>
      (await adminState(cookie, "cup-undo")).matches.find((m) => m.id === matchId);

    expect((await undo(finish)).status).toBe(200);
    expect(await score()).toMatchObject({ status: "live", score: { home: 1, away: 1 } });
    await undo(away);
    expect(await score()).toMatchObject({ status: "live", score: { home: 1, away: 0 } });
    await undo(home);
    await undo(start);
    expect(await score()).toMatchObject({ status: "scheduled", score: null });
    const none = await helperCommand(token, { type: "undo", matchId });
    expect(none.status).toBe(409);
    expect((await json(none)).code).toBe("nothingToUndo");

    const entries = await audit(cookie, "cup-undo");
    const undos = entries.filter((e) => e.type === "undo");
    expect(undos).toHaveLength(4);
    expect(undos.every((e) => e.actor.kind === "helper" && typeof e.undoes === "number")).toBe(
      true,
    );
  });

  it("asks for penalties before a level knockout match can finish", async () => {
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, "cup-ko");
    const snap = await adminState(cookie, "cup-ko");
    // The semifinal waits for the group: its teams are not known yet.
    const early = await helperCommand(token, { type: "startMatch", matchId: "finals-sf1" });
    expect(early.status).toBe(409);
    expect((await json(early)).code).toBe("participantsUnknown");

    for (const m of snap.state.matches.filter((x) => x.stageId === "groups")) {
      await playOrdered(token, m);
    }
    await helperCommand(token, { type: "startMatch", matchId: "finals-sf1" });
    await helperCommand(token, { type: "goal", matchId: "finals-sf1", side: "home", delta: 1 });
    await helperCommand(token, { type: "goal", matchId: "finals-sf1", side: "away", delta: 1 });
    const level = await helperCommand(token, { type: "finishMatch", matchId: "finals-sf1" });
    expect(level.status).toBe(409);
    expect((await json(level)).code).toBe("needsPenalties");
    const live = await adminState(cookie, "cup-ko");
    expect(live.matches.find((m) => m.id === "finals-sf1")?.needsPenalties).toBe(true);

    await helperCommand(token, {
      type: "setPenalties",
      matchId: "finals-sf1",
      penalties: { home: 4, away: 3 },
      expectedVersion: live.version,
    });
    const done = await helperCommand(token, { type: "finishMatch", matchId: "finals-sf1" });
    expect(done.status).toBe(200);
    const final = (await json<Answer>(done)).snapshot.matches.find((m) => m.id === "finals-final");
    expect(final?.home.kind).toBe("team");

    // A group result can no longer change: the semifinal that depends on it has started.
    const groupMatch = snap.state.matches.find((m) => m.groupId === "A") as { id: string };
    const now = await adminState(cookie, "cup-ko");
    const change = await command(cookie, "cup-ko", {
      type: "setScore",
      matchId: groupMatch.id,
      score: { home: 0, away: 5 },
      expectedVersion: now.version,
    });
    expect(change.status).toBe(409);
    expect((await json(change)).code).toBe("dependentStarted");
  });
});

describe("lots and the public snapshot", () => {
  it("draws the lot seed once in the room and never shows it", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "cup-lots");
    // The organiser cannot set a seed through the settings.
    const sneaky = await command(cookie, "cup-lots", {
      type: "updateSettings",
      expectedVersion: version,
      settings: {
        points: { win: 3, draw: 1, loss: 0 },
        tiebreakOrder: ["points", "lots"],
        timezone: "Europe/Vienna",
        startAt: "2027-01-09T09:00",
        lotSeed: "0123456789abcdef0123456789abcdef",
      },
    });
    const afterSettings = await json<Answer>(sneaky);
    expect(afterSettings.snapshot.tournament.lotsDrawn).toBe(false);

    const drawn = await json<Answer>(
      await command(cookie, "cup-lots", { type: "drawLots", expectedVersion: version + 1 }),
    );
    expect(drawn.snapshot.tournament.lotsDrawn).toBe(true);
    const twice = await command(cookie, "cup-lots", {
      type: "drawLots",
      expectedVersion: drawn.version,
    });
    expect((await json(twice)).code).toBe("alreadyDrawn");

    // Read the seed from the room's storage and look for it everywhere it must not be.
    const row = await env.DB.prepare("SELECT id FROM tournaments WHERE slug = 'cup-lots'").first<{
      id: string;
    }>();
    const stub = env.TOURNAMENT.get(env.TOURNAMENT.idFromName(String(row?.id)));
    const { runInDurableObject } = await import("cloudflare:test");
    const seed = await runInDurableObject(stub, (_instance, state) => {
      const doc = state.storage.sql.exec<{ state: string }>("SELECT state FROM doc").one();
      return (JSON.parse(doc.state) as TournamentState).settings.lotSeed;
    });
    expect(seed).toMatch(/^[0-9a-f]{32}$/);
    expect(seed).not.toBe("0123456789abcdef0123456789abcdef");
    const admin = JSON.stringify(await adminState(cookie, "cup-lots"));
    const log = JSON.stringify(await audit(cookie, "cup-lots"));
    expect(admin).not.toContain(String(seed));
    expect(log).not.toContain(String(seed));
    expect(JSON.stringify(drawn)).not.toContain(String(seed));
  });

  it("serves a snapshot that equals what the core computes", async () => {
    const { cookie } = await signInAs();
    const { token } = await setUpCup(cookie, "cup-core");
    const before = await adminState(cookie, "cup-core");
    for (const m of before.state.matches.filter((x) => x.groupId === "A")) {
      await playOrdered(token, m);
    }
    // One live match in group B: the live table counts it.
    const b = before.state.matches.find((x) => x.groupId === "B") as { id: string };
    await helperCommand(token, { type: "startMatch", matchId: b.id });
    await helperCommand(token, { type: "goal", matchId: b.id, side: "home", delta: 1 });

    const snap = await adminState(cookie, "cup-core");
    // No lots were drawn, so the state without the seed is the full state.
    const state = snap.state;
    const evaluation = evaluateTournament(state);
    const live = evaluateTournament(state, { includeLive: true });
    for (const g of snap.groups) {
      const table = evaluation.tables[g.id];
      expect(g.table.complete).toBe(table?.complete);
      expect(g.table.rows.map((r) => [r.teamId, r.rank, r.points])).toEqual(
        table?.rows.map((r) => [r.teamId, r.rank, r.points]),
      );
    }
    const groupB = snap.groups.find((g) => g.id === "B");
    expect(groupB?.liveTable?.rows.map((r) => [r.teamId, r.points])).toEqual(
      live.tables.B?.rows.map((r) => [r.teamId, r.points]),
    );
    expect(snap.groups.find((g) => g.id === "A")?.liveTable).toBeNull();
    for (const m of snap.matches) {
      const p = evaluation.participants[m.id];
      expect(m.home.kind).toBe(p?.home.kind);
      if (m.home.kind === "team" && p?.home.kind === "team")
        expect(m.home.teamId).toBe(p.home.teamId);
      expect(m.needsPenalties).toBe(p?.needsPenalties);
    }
    expect(snap.finalRanking).toEqual(finalRanking(state, evaluation));
    expect(snap.live).toEqual([b.id]);
    expect(snap.recent).toHaveLength(3);
    // The semifinals take group A's places once A is complete.
    const sf1 = snap.matches.find((m) => m.id === "finals-sf1");
    expect(sf1?.home.kind).toBe("team");
    expect(sf1?.away.kind).toBe("placeholder");

    // The public snapshot is the same view without the organiser extras.
    await command(cookie, "cup-core", {
      type: "setVisibility",
      expectedVersion: snap.version,
      visibility: "public",
    });
    const pub = await json<PublicSnapshot & Record<string, unknown>>(
      await call("/api/v1/tournaments/cup-core"),
    );
    expect(pub.apiVersion).toBe("v1");
    expect(pub.groups).toEqual(snap.groups);
    expect(pub.state).toBeUndefined();
    expect(pub.issues).toBeUndefined();
    expect(pub.helperLinks).toBeUndefined();
  });
});

describe("the helper snapshot", () => {
  const STORED_IDS = 50;
  const ENTRIES = STORED_IDS + 5;

  it("names the link's own entries, newest first, at most 50, and no other snapshot names any", async () => {
    const { cookie } = await signInAs();
    const slug = "helper-snapshot-ids";
    const { token } = await setUpCup(cookie, slug);
    const first = (await helperState(token)).matches.find((m) => m.groupId !== null);
    if (!first) throw new Error("the cup has a group match");
    expect((await helperCommand(token, { type: "startMatch", matchId: first.id })).status).toBe(
      200,
    );
    const other = await secondHelperLink(cookie, slug);
    const goal = { type: "goal", matchId: first.id, side: "home", delta: 1 };
    const idOf = (n: number) => `own-${String(n).padStart(4, "0")}`;
    for (let n = 0; n < ENTRIES; n++) {
      expect((await helperCommand(token, { ...goal, clientId: idOf(n) })).status).toBe(200);
    }
    expect((await helperCommand(other, { ...goal, clientId: "other-0001" })).status).toBe(200);

    const mine = await helperState(token);
    const theirs = await helperState(other);
    expect(mine.storedClientIds).toEqual(
      Array.from({ length: STORED_IDS }, (_, n) => idOf(ENTRIES - 1 - n)),
    );
    expect(theirs.storedClientIds).toEqual(["other-0001"]);

    const publish = await command(cookie, slug, {
      type: "setVisibility",
      visibility: "public",
      expectedVersion: (await adminState(cookie, slug)).version,
    });
    expect(publish.status).toBe(200);
    const adminText = await (
      await call(`/api/v1/admin/tournaments/${slug}/state`, { cookie })
    ).text();
    const adminAnswer = await call(`/api/v1/admin/tournaments/${slug}/commands`, {
      cookie,
      body: {
        type: "goal",
        matchId: first.id,
        side: "away",
        delta: 1,
        expectedVersion: (await adminState(cookie, slug)).version,
      },
    });
    expect(adminAnswer.status).toBe(200);
    const publicRead = await call(`/api/v1/tournaments/${slug}`);
    expect(publicRead.status).toBe(200);
    for (const text of [adminText, await adminAnswer.text(), await publicRead.text()]) {
      expect(text).not.toContain("storedClientIds");
    }
  });
});

async function helperState(token: string): Promise<HelperSnapshot> {
  return json<HelperSnapshot>(await call(`/api/v1/helper/${token}/state`));
}

/** A second helper link of the tournament; the first one keeps working. */
async function secondHelperLink(cookie: string, slug: string): Promise<string> {
  const res = await command(cookie, slug, {
    type: "rotateHelperLink",
    label: "Feld 2",
    expectedVersion: (await adminState(cookie, slug)).version,
  });
  return (await json<{ data: { token: string } }>(res)).data.token;
}
