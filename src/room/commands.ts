import { z } from "zod";
import type { ErrorCode } from "../errors";
import {
  followUpGroups,
  placementMatches,
  qualifiers,
  quarterfinalBracket,
  semifinalBracket,
} from "../core/bracket";
import { evaluateTournament } from "../core/resolve";
import type { Conflict, MatchSpec } from "../core/schedule";
import { retime, scheduleGroupStage, scheduleSpecs } from "../core/schedule";
import {
  calendarDateSchema,
  groupSchema,
  scoreSchema,
  settingsSchema,
  stageSchema,
  teamSchema,
} from "../core/schema";
import { FIELD_NOUNS } from "../../public/js/fields.js";
import { decidingPenalties, needsWinner, penaltiesAllowed } from "../../public/js/match-rules.js";
import { cleanTeamName } from "../../public/js/team-name.js";
import { renameTeam } from "../core/teams";
import { addMinutes, isLocalDateTime } from "../core/time";
import type {
  Group,
  LocalDateTime,
  Match,
  ParticipantRef,
  Score,
  Stage,
  TournamentState,
} from "../core/types";

/**
 * Commands of a tournament room. Every write to a tournament is one of these. They are pure:
 * the Durable Object parses, authorizes, applies, validates and stores them.
 */

const id = z.string().min(1).max(64);
const expectedVersion = z.number().int().min(0);
const localDateTime = z.string().refine(isLocalDateTime, "expected YYYY-MM-DDTHH:MM");
const rank = z.number().int().min(1).max(64);

/** The organiser sets everything but the lot seed. The room draws it with `drawLots`. */
export const settingsInputSchema = settingsSchema.omit({ lotSeed: true });

export const visibilitySchema = z.enum(["draft", "public"]);

/**
 * Id a client gives a command so that a resend (e.g. from the offline queue of the helper page)
 * runs once. The room remembers the ids of the commands it stored.
 */
export const clientIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/**
 * Client ids of the sender's earlier entries of the same match, sent as `after` next to
 * `clientId`. The helper queue names the entries that wait before an absolute correction or an
 * undo: the room does not count them as a conflict for it. The helper page sends the newest 100.
 */
export const afterSchema = z.array(clientIdSchema).max(100);

const httpsUrl = z
  .string()
  .max(500)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  }, "expected an https URL");

export const sponsorSchema = z.object({
  name: z.string().trim().min(1).max(80),
  logoUrl: httpsUrl.nullable(),
});
export type Visibility = z.infer<typeof visibilitySchema>;

const bracketSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("placement"),
    groupIds: z.tuple([id, id]),
    fromRank: rank.optional(),
  }),
  z.object({
    kind: z.literal("semifinal"),
    groupIds: z.tuple([id, id]),
    thirdPlace: z.boolean().optional(),
    placementsBelow: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("quarterfinal"),
    groupIds: z.tuple([id, id, id, id]),
    thirdPlace: z.boolean().optional(),
  }),
]);

/** Timing of a stage, without its id, kind and order. */
const timingSchema = stageSchema.pick({ matchMinutes: true, pauseMinutes: true, fields: true });

/** Stage ids of the final round that `replaceFinalRound` creates. */
export const FOLLOW_UP_STAGE_ID = "round2";
export const BRACKET_STAGE_ID = "finals";

/** What comes after the first group stage: nothing, follow-up groups or a bracket. */
const finalRoundSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("followUp"),
    ...timingSchema.shape,
    /** Group ranks that qualify, e.g. [1, 2]. */
    ranks: z.array(rank).min(1).max(16),
    /** One name per group. */
    names: z.array(z.string().min(1).max(40)).min(1).max(16),
    placesFrom: rank.optional(),
  }),
  z.object({ kind: z.literal("bracket"), ...timingSchema.shape, bracket: bracketSchema }),
]);

/** Organiser commands. They carry the version the organiser saw. */
export const adminCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("updateSettings"), expectedVersion, settings: settingsInputSchema }),
  z.object({ type: z.literal("setTeams"), expectedVersion, teams: z.array(teamSchema).max(128) }),
  z.object({
    /** New names for one team. Its id stays, so its matches, results and ranks stay too. */
    type: z.literal("renameTeam"),
    expectedVersion,
    teamId: id,
    name: z.string().transform(cleanTeamName).pipe(teamSchema.shape.name),
    /** Null removes the short name. */
    shortName: z.string().transform(cleanTeamName).pipe(z.string().max(12)).nullable(),
  }),
  z.object({ type: z.literal("setStages"), expectedVersion, stages: z.array(stageSchema).max(16) }),
  z.object({
    type: z.literal("setGroups"),
    expectedVersion,
    stageId: id,
    groups: z.array(groupSchema).max(32),
  }),
  z.object({
    type: z.literal("generateGroupSchedule"),
    expectedVersion,
    stageId: id,
    start: localDateTime.optional(),
  }),
  z.object({
    type: z.literal("addBracket"),
    expectedVersion,
    stageId: id,
    bracket: bracketSchema,
    start: localDateTime.optional(),
  }),
  z.object({
    type: z.literal("reorderMatches"),
    expectedVersion,
    stageId: id,
    order: z.array(id).max(512),
    start: localDateTime.optional(),
  }),
  z.object({
    type: z.literal("setRankOverride"),
    expectedVersion,
    groupId: id,
    teamId: id,
    /** Null removes the override. */
    rank: rank.nullable(),
    reason: z.string().min(1).max(200).optional(),
  }),
  z.object({
    type: z.literal("setShootout"),
    expectedVersion,
    groupId: id,
    /** Best first. Null removes the record. */
    teamIds: z.array(id).min(2).max(64).nullable(),
  }),
  z.object({
    type: z.literal("setFollowUpGroups"),
    expectedVersion,
    /** The later group stage that gets the groups. */
    stageId: id,
    /** The group stage whose ranks feed it. */
    sourceStageId: id,
    /** Group ranks that qualify, e.g. [1, 2]. */
    ranks: z.array(rank).min(1).max(16),
    /** One name per group, e.g. ["Finalrunde"]. */
    names: z.array(z.string().min(1).max(40)).min(1).max(16),
    /** With one group: rank r is final place placesFrom + r - 1. */
    placesFrom: rank.optional(),
  }),
  z.object({
    /** Removes the groups and matches of a stage while none of its matches started. */
    type: z.literal("clearStage"),
    expectedVersion,
    stageId: id,
  }),
  z.object({
    /**
     * Replaces every stage except `sourceStageId` with a new final round, in one write. A
     * refused replacement leaves the old final round as it was.
     */
    type: z.literal("replaceFinalRound"),
    expectedVersion,
    /** The group stage that stays and feeds the new final round. */
    sourceStageId: id,
    round: finalRoundSchema,
  }),
  z.object({ type: z.literal("drawLots"), expectedVersion }),
  z.object({
    type: z.literal("updateDetails"),
    expectedVersion,
    name: z.string().trim().min(1).max(120),
    date: calendarDateSchema,
    venue: z.string().trim().min(1).max(120).nullable(),
    sponsor: sponsorSchema.nullable(),
    hideRanking: z.boolean(),
    /** Optional: a client that does not know it sends none, and the stored word stays. */
    fieldNoun: z.enum(FIELD_NOUNS).optional(),
    /** Optional like `fieldNoun`: a client that does not know it sends none. */
    showExpectedTimes: z.boolean().optional(),
  }),
  z.object({ type: z.literal("setVisibility"), expectedVersion, visibility: visibilitySchema }),
  z.object({
    type: z.literal("rotateHelperLink"),
    expectedVersion,
    label: z.string().min(1).max(60),
    /** The link this one replaces. It is revoked in the same write. */
    replaces: id.optional(),
  }),
  z.object({ type: z.literal("revokeHelperLink"), expectedVersion, linkId: id }),
]);

const side = z.enum(["home", "away"]);

/**
 * Result commands: helpers and organisers. Goals are deltas, so two helpers who enter a goal at
 * the same time both count. Absolute corrections carry the version the sender saw.
 */
export const resultCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("startMatch"), matchId: id }),
  z.object({
    type: z.literal("goal"),
    matchId: id,
    side,
    delta: z.union([z.literal(1), z.literal(-1)]),
  }),
  z.object({ type: z.literal("setScore"), matchId: id, score: scoreSchema, expectedVersion }),
  z.object({
    type: z.literal("setPenalties"),
    matchId: id,
    penalties: scoreSchema.nullable(),
    expectedVersion,
  }),
  z.object({ type: z.literal("finishMatch"), matchId: id }),
  z.object({
    type: z.literal("undo"),
    matchId: id,
    /**
     * Version of the entry to undo, as its command answer reported it. An organiser may also name
     * the version of the state it saw, which can be later than the entry. The undo is refused when
     * a later entry changed the match since, except a result entry of the match that the sender
     * names in `after`. Without it, the newest entry is meant: an organiser may send that, a
     * helper's undo must name its target here or by its client id in `after`.
     */
    entryVersion: z.number().int().min(1).optional(),
  }),
]);

export const commandSchema = z.union([adminCommandSchema, resultCommandSchema]);

export type AdminCommand = z.infer<typeof adminCommandSchema>;
export type ResultCommand = z.infer<typeof resultCommandSchema>;
export type Command = AdminCommand | ResultCommand;

export const RESULT_COMMANDS: ReadonlySet<string> = new Set(
  resultCommandSchema.options.map((o) => o.shape.type.value),
);

/** Organiser commands that change only names, times, details, visibility or helper links. */
const PARTICIPANT_NEUTRAL: ReadonlySet<string> = new Set([
  "renameTeam",
  "reorderMatches",
  "updateDetails",
  "setVisibility",
  "rotateHelperLink",
  "revokeHelperLink",
]);

/**
 * Organiser commands that can change who plays a match: teams, plans, groups, rules, ranks,
 * shoot-outs and the lot draw. The room counts each of them as a change to every match, so an
 * absolute correction or an undo from before it is refused.
 */
export const PARTICIPANT_COMMANDS: ReadonlySet<string> = new Set(
  adminCommandSchema.options
    .map((o) => o.shape.type.value)
    .filter((type) => !PARTICIPANT_NEUTRAL.has(type)),
);

/** Result commands whose events undo can revert. */
export const UNDOABLE: ReadonlySet<string> = new Set([
  "startMatch",
  "goal",
  "setScore",
  "setPenalties",
  "finishMatch",
]);

export class CommandError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 = 422,
  ) {
    super(message);
  }
}

/** The result fields of a match. Undo restores exactly these. */
export interface MatchResult {
  status: Match["status"];
  score: Score | null;
  penalties: Score | null;
}

export const resultOf = (m: Match): MatchResult => ({
  status: m.status,
  score: m.score,
  penalties: m.penalties,
});

export const sameResult = (a: MatchResult, b: MatchResult): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export interface Applied {
  state: TournamentState;
  /** False when the command changed nothing (start of a live match). No event, no version. */
  changed: boolean;
  /** Entity the command is about, e.g. a match id. Undo searches events by it. */
  subject?: string;
  before?: unknown;
  after?: unknown;
  /** Extra answer for the caller, e.g. schedule conflicts after a reorder. */
  data?: Record<string, unknown>;
}

function findMatch(state: TournamentState, matchId: string): Match {
  const match = state.matches.find((m) => m.id === matchId);
  if (!match) throw new CommandError("unknownMatch", `no match ${matchId}`, 404);
  return match;
}

function findStage(state: TournamentState, stageId: string, kind?: Stage["kind"]): Stage {
  const stage = state.stages.find((s) => s.id === stageId);
  if (!stage) throw new CommandError("unknownStage", `no stage ${stageId}`, 404);
  if (kind && stage.kind !== kind) {
    throw new CommandError("wrongStageKind", `stage ${stageId} is not a ${kind} stage`);
  }
  return stage;
}

function findGroup(state: TournamentState, groupId: string): Group {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) throw new CommandError("unknownGroup", `no group ${groupId}`, 404);
  return group;
}

const withMatch = (state: TournamentState, match: Match): TournamentState => ({
  ...state,
  matches: state.matches.map((m) => (m.id === match.id ? match : m)),
});

/** A stage whose matches already have results cannot get a new plan. */
function assertStageNotStarted(state: TournamentState, stageId: string): void {
  if (state.matches.some((m) => m.stageId === stageId && m.status !== "scheduled")) {
    throw new CommandError("stageStarted", `stage ${stageId} has started matches`, 409);
  }
}

/**
 * Where a new plan for `stage` starts: after the last match of the stages before it, plus the
 * stage's pause. The first stage starts at the tournament start.
 */
export function defaultStart(state: TournamentState, stage: Stage): string {
  const minutes = new Map(state.stages.map((s) => [s.id, s.matchMinutes]));
  const earlier = new Set(state.stages.filter((s) => s.order < stage.order).map((s) => s.id));
  let lastEnd: string | undefined;
  for (const m of state.matches) {
    if (!earlier.has(m.stageId)) continue;
    const end = addMinutes(m.scheduledAt, minutes.get(m.stageId) ?? 0);
    if (lastEnd === undefined || end > lastEnd) lastEnd = end;
  }
  return lastEnd === undefined ? state.settings.startAt : addMinutes(lastEnd, stage.pauseMinutes);
}

/**
 * Puts a new plan for one stage into the tournament. While no match of the tournament has
 * started, every match is numbered again in play order (stage order, then the plan). After the
 * start, numbers are fixed: helpers and printed plans use them, so new matches continue after
 * the highest number.
 */
export function replaceStageMatches(
  state: TournamentState,
  stageId: string,
  planned: readonly Match[],
): Match[] {
  const others = state.matches.filter((m) => m.stageId !== stageId);
  if (others.every((m) => m.status === "scheduled")) {
    const stages = [...state.stages].sort((a, b) => a.order - b.order);
    const known = new Set(stages.map((s) => s.id));
    const ordered = [
      ...stages.flatMap((s) =>
        s.id === stageId
          ? planned
          : others.filter((m) => m.stageId === s.id).sort((a, b) => a.number - b.number),
      ),
      // Matches of an unknown stage keep their place at the end; validation reports them.
      ...others.filter((m) => !known.has(m.stageId)),
    ];
    return ordered.map((m, i) => ({ ...m, number: i + 1 }));
  }
  const max = Math.max(0, ...others.map((m) => m.number));
  return [...others, ...planned.map((m, i) => ({ ...m, number: max + 1 + i }))];
}

function bracketSpecs(
  state: TournamentState,
  stageId: string,
  bracket: z.infer<typeof bracketSchema>,
): MatchSpec[] {
  switch (bracket.kind) {
    case "placement": {
      const groups = bracket.groupIds.map((g) => findGroup(state, g)) as [Group, Group];
      return placementMatches(
        stageId,
        groups,
        bracket.fromRank === undefined ? {} : { fromRank: bracket.fromRank },
      );
    }
    case "semifinal": {
      const groups = bracket.groupIds.map((g) => findGroup(state, g)) as [Group, Group];
      return semifinalBracket(stageId, groups, {
        ...(bracket.thirdPlace === undefined ? {} : { thirdPlace: bracket.thirdPlace }),
        ...(bracket.placementsBelow === undefined
          ? {}
          : { placementsBelow: bracket.placementsBelow }),
      });
    }
    case "quarterfinal": {
      const groups = bracket.groupIds.map((g) => findGroup(state, g)) as [
        Group,
        Group,
        Group,
        Group,
      ];
      return quarterfinalBracket(
        stageId,
        groups,
        bracket.thirdPlace === undefined ? {} : { thirdPlace: bracket.thirdPlace },
      );
    }
  }
}

/**
 * Matches whose participants depend on the result of `matchId`, directly or through a group
 * table, a best-of ranking or a later group fed by them.
 */
export function dependentMatches(state: TournamentState, matchId: string): Match[] {
  const origin = state.matches.find((m) => m.id === matchId);
  if (!origin) return [];
  const groupOf = new Map(state.groups.map((g) => [g.id, g]));
  const uses = (ref: ParticipantRef, node: string): boolean => {
    switch (ref.kind) {
      case "team":
        return false;
      case "matchWinner":
      case "matchLoser":
        return node === `match:${ref.matchId}`;
      case "groupRank":
        return node === `group:${ref.groupId}`;
      case "bestOfRank":
        return node === `stage:${ref.stageId}`;
    }
  };
  const seen = new Set<string>();
  const found = new Map<string, Match>();
  const queue: string[] = [`match:${matchId}`];
  if (origin.groupId !== undefined) {
    queue.push(`group:${origin.groupId}`);
    const stageId = groupOf.get(origin.groupId)?.stageId;
    if (stageId !== undefined) queue.push(`stage:${stageId}`);
  }
  while (queue.length > 0) {
    const node = queue.shift() as string;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const m of state.matches) {
      if (m.id === matchId || found.has(m.id)) continue;
      if (uses(m.home, node) || uses(m.away, node)) {
        found.set(m.id, m);
        queue.push(`match:${m.id}`);
      }
    }
    for (const g of state.groups) {
      if (!g.entrants.some((e) => uses(e, node))) continue;
      // The entrants of a later group change: its matches and its table depend on the origin.
      for (const m of state.matches) {
        if (m.groupId === g.id && !found.has(m.id)) {
          found.set(m.id, m);
          queue.push(`match:${m.id}`);
        }
      }
      queue.push(`group:${g.id}`, `stage:${g.stageId}`);
    }
  }
  return [...found.values()];
}

/** Refuses to change a final result once a match that depends on it has started. */
export function assertNoStartedDependents(state: TournamentState, matchId: string): void {
  const started = dependentMatches(state, matchId).filter((m) => m.status !== "scheduled");
  if (started.length > 0) {
    throw new CommandError(
      "dependentStarted",
      `matches ${started.map((m) => m.number).join(", ")} depend on this result and have started`,
      409,
    );
  }
}

const isLevel = (s: Score | null): boolean => s !== null && s.home === s.away;

/** Applies an organiser command. `lotSeed` is the seed the room drew for `drawLots`. */
export function applyAdminCommand(
  state: TournamentState,
  cmd: Exclude<
    AdminCommand,
    {
      type:
        | "setVisibility"
        | "rotateHelperLink"
        | "revokeHelperLink"
        | "drawLots"
        | "updateDetails";
    }
  >,
): Applied {
  switch (cmd.type) {
    case "updateSettings": {
      const settings = {
        ...cmd.settings,
        ...(state.settings.lotSeed === undefined ? {} : { lotSeed: state.settings.lotSeed }),
      };
      return {
        state: { ...state, settings },
        changed: true,
        before: state.settings,
        after: settings,
      };
    }
    case "setTeams":
      return {
        state: { ...state, teams: cmd.teams },
        changed: true,
        before: state.teams,
        after: cmd.teams,
      };
    case "renameTeam": {
      const renamed = renameTeam(state.teams, {
        teamId: cmd.teamId,
        names: { name: cmd.name, shortName: cmd.shortName || null },
      });
      if (!renamed.ok) {
        throw new CommandError(renamed.reason, `cannot rename team ${cmd.teamId}`);
      }
      return {
        state: { ...state, teams: renamed.teams },
        changed: renamed.changed,
        subject: cmd.teamId,
        before: renamed.before,
        after: renamed.after,
      };
    }
    case "setStages":
      return {
        state: { ...state, stages: cmd.stages },
        changed: true,
        before: state.stages,
        after: cmd.stages,
      };
    case "setGroups": {
      findStage(state, cmd.stageId, "group");
      const foreign = cmd.groups.find((g) => g.stageId !== cmd.stageId);
      if (foreign) {
        throw new CommandError("groupStageMismatch", `group ${foreign.id} is not in this stage`);
      }
      // A new group layout makes the stage's plan obsolete. Drop it while nothing has started.
      assertStageNotStarted(state, cmd.stageId);
      const kept = state.groups.filter((g) => g.stageId !== cmd.stageId);
      const removed = new Set(
        state.groups.filter((g) => g.stageId === cmd.stageId).map((g) => g.id),
      );
      const dropped = state.matches.filter((m) => m.stageId === cmd.stageId).map((m) => m.id);
      return {
        state: {
          ...state,
          groups: [...kept, ...cmd.groups],
          matches: state.matches.filter((m) => m.stageId !== cmd.stageId),
          overrides: state.overrides.filter((o) => !removed.has(o.groupId)),
          ...(state.shootouts === undefined
            ? {}
            : { shootouts: state.shootouts.filter((s) => !removed.has(s.groupId)) }),
        },
        changed: true,
        subject: cmd.stageId,
        before: state.groups.filter((g) => g.stageId === cmd.stageId),
        after: cmd.groups,
        data: { droppedMatches: dropped },
      };
    }
    case "setFollowUpGroups": {
      findStage(state, cmd.sourceStageId, "group");
      const stage = findStage(state, cmd.stageId, "group");
      if (stage.id === cmd.sourceStageId) {
        throw new CommandError("sameStage", "a stage cannot feed itself");
      }
      const sourceGroups = state.groups.filter((g) => g.stageId === cmd.sourceStageId);
      if (sourceGroups.length === 0) {
        throw new CommandError("noGroups", `stage ${cmd.sourceStageId} has no groups`);
      }
      const groups = followUpGroups({
        stageId: stage.id,
        sources: qualifiers(sourceGroups, cmd.ranks),
        names: cmd.names,
        ...(cmd.placesFrom === undefined ? {} : { placesFrom: cmd.placesFrom }),
      });
      return applyAdminCommand(state, {
        type: "setGroups",
        expectedVersion: cmd.expectedVersion,
        stageId: stage.id,
        groups,
      });
    }
    case "clearStage": {
      findStage(state, cmd.stageId);
      assertStageNotStarted(state, cmd.stageId);
      const removed = new Set(
        state.groups.filter((g) => g.stageId === cmd.stageId).map((g) => g.id),
      );
      const matches = state.matches.filter((m) => m.stageId === cmd.stageId);
      if (removed.size === 0 && matches.length === 0) {
        return { state, changed: false, subject: cmd.stageId };
      }
      return {
        state: {
          ...state,
          groups: state.groups.filter((g) => g.stageId !== cmd.stageId),
          matches: state.matches.filter((m) => m.stageId !== cmd.stageId),
          overrides: state.overrides.filter((o) => !removed.has(o.groupId)),
          ...(state.shootouts === undefined
            ? {}
            : { shootouts: state.shootouts.filter((x) => !removed.has(x.groupId)) }),
        },
        changed: true,
        subject: cmd.stageId,
        before: { groups: [...removed], matches: matches.map((m) => m.id) },
        after: null,
      };
    }
    case "replaceFinalRound":
      return replaceFinalRound(state, cmd);
    case "generateGroupSchedule": {
      const stage = findStage(state, cmd.stageId, "group");
      assertStageNotStarted(state, stage.id);
      const groups = state.groups.filter((g) => g.stageId === stage.id);
      if (groups.length === 0)
        throw new CommandError("noGroups", `stage ${stage.id} has no groups`);
      const planned = scheduleGroupStage(stage, groups, {
        start: cmd.start ?? defaultStart(state, stage),
      });
      const matches = replaceStageMatches(state, stage.id, planned);
      return {
        state: { ...state, matches },
        changed: true,
        subject: stage.id,
        after: { matches: planned.length },
      };
    }
    case "addBracket": {
      const stage = findStage(state, cmd.stageId, "bracket");
      assertStageNotStarted(state, stage.id);
      const specs = bracketSpecs(state, stage.id, cmd.bracket);
      let planned: Match[];
      try {
        planned = scheduleSpecs(stage, specs, { start: cmd.start ?? defaultStart(state, stage) });
      } catch (error) {
        throw new CommandError("cannotSchedule", (error as Error).message);
      }
      const matches = replaceStageMatches(state, stage.id, planned);
      return {
        state: { ...state, matches },
        changed: true,
        subject: stage.id,
        after: { bracket: cmd.bracket, matches: planned.length },
      };
    }
    case "reorderMatches": {
      const stage = findStage(state, cmd.stageId);
      const current = state.matches.filter((m) => m.stageId === stage.id);
      const byId = new Map(current.map((m) => [m.id, m]));
      const ids = new Set(cmd.order);
      if (ids.size !== cmd.order.length || ids.size !== current.length) {
        throw new CommandError("badOrder", "the order must list every match of the stage once");
      }
      const ordered = cmd.order.map((matchId) => {
        const m = byId.get(matchId);
        if (!m) throw new CommandError("badOrder", `match ${matchId} is not in stage ${stage.id}`);
        return m;
      });
      const start =
        cmd.start ??
        current.reduce<string | undefined>(
          (min, m) => (min === undefined || m.scheduledAt < min ? m.scheduledAt : min),
          undefined,
        ) ??
        defaultStart(state, stage);
      const { matches: retimed, conflicts } = retime(stage, ordered, start, {
        stages: state.stages,
        matches: state.matches,
      });
      const next = new Map(retimed.map((m) => [m.id, m]));
      return {
        state: { ...state, matches: state.matches.map((m) => next.get(m.id) ?? m) },
        changed: true,
        subject: stage.id,
        before: current.map((m) => m.id),
        after: cmd.order,
        data: { conflicts: conflicts satisfies Conflict[] },
      };
    }
    case "setRankOverride": {
      const group = findGroup(state, cmd.groupId);
      const rest = state.overrides.filter(
        (o) => !(o.groupId === cmd.groupId && o.teamId === cmd.teamId),
      );
      const before = state.overrides.find(
        (o) => o.groupId === cmd.groupId && o.teamId === cmd.teamId,
      );
      if (cmd.rank === null) {
        return {
          state: { ...state, overrides: rest },
          changed: before !== undefined,
          subject: cmd.groupId,
          before,
          after: null,
        };
      }
      if (cmd.reason === undefined) {
        throw new CommandError("reasonRequired", "a manual placement needs a reason", 400);
      }
      const override = {
        stageId: group.stageId,
        groupId: group.id,
        teamId: cmd.teamId,
        rank: cmd.rank,
        reason: cmd.reason,
      };
      return {
        state: { ...state, overrides: [...rest, override] },
        changed: true,
        subject: cmd.groupId,
        before,
        after: override,
      };
    }
    case "setShootout": {
      findGroup(state, cmd.groupId);
      const rest = (state.shootouts ?? []).filter((s) => s.groupId !== cmd.groupId);
      const before = (state.shootouts ?? []).find((s) => s.groupId === cmd.groupId);
      const record = cmd.teamIds === null ? null : { groupId: cmd.groupId, teamIds: cmd.teamIds };
      return {
        state: { ...state, shootouts: record ? [...rest, record] : rest },
        changed: true,
        subject: cmd.groupId,
        before,
        after: record,
      };
    }
  }
}

/**
 * Removes every stage except the source stage, then plans the new final round on the result.
 * Each step is one of the commands above, applied to the intermediate state; the room stores
 * only the end state, so a refusal in any step keeps the old final round.
 */
function replaceFinalRound(
  state: TournamentState,
  cmd: Extract<AdminCommand, { type: "replaceFinalRound" }>,
): Applied {
  const source = findStage(state, cmd.sourceStageId, "group");
  const replaced = state.stages.filter((s) => s.id !== source.id);
  // No final round, and none wanted: nothing to store.
  if (cmd.round.kind === "none" && replaced.length === 0) {
    return { state, changed: false, subject: source.id };
  }
  const v = cmd.expectedVersion;
  let next = state;
  for (const stage of replaced) {
    next = applyAdminCommand(next, {
      type: "clearStage",
      expectedVersion: v,
      stageId: stage.id,
    }).state;
  }
  const keep = next.stages.filter((s) => s.id === source.id);
  const round = cmd.round;
  if (round.kind === "none") {
    next = { ...next, stages: keep };
  } else {
    const timing = {
      matchMinutes: round.matchMinutes,
      pauseMinutes: round.pauseMinutes,
      fields: round.fields,
    };
    if (round.kind === "followUp") {
      const stage: Stage = {
        id: FOLLOW_UP_STAGE_ID,
        kind: "group",
        order: source.order + 1,
        ...timing,
      };
      next = { ...next, stages: [...keep, stage] };
      next = applyAdminCommand(next, {
        type: "setFollowUpGroups",
        expectedVersion: v,
        stageId: stage.id,
        sourceStageId: source.id,
        ranks: round.ranks,
        names: round.names,
        ...(round.placesFrom === undefined ? {} : { placesFrom: round.placesFrom }),
      }).state;
      next = applyAdminCommand(next, {
        type: "generateGroupSchedule",
        expectedVersion: v,
        stageId: stage.id,
      }).state;
    } else {
      const stage: Stage = {
        id: BRACKET_STAGE_ID,
        kind: "bracket",
        order: source.order + 1,
        ...timing,
      };
      next = { ...next, stages: [...keep, stage] };
      next = applyAdminCommand(next, {
        type: "addBracket",
        expectedVersion: v,
        stageId: stage.id,
        bracket: round.bracket,
      }).state;
    }
  }
  const later = (s: TournamentState) => ({
    stages: s.stages.filter((x) => x.id !== source.id).map((x) => x.id),
    matches: s.matches.filter((m) => m.stageId !== source.id).length,
  });
  return {
    state: next,
    changed: true,
    subject: source.id,
    before: later(state),
    after: { round: round.kind, ...later(next) },
  };
}

/**
 * Applies a result command, except undo (the room needs its event log for that). `now` is the
 * room's clock as a wall-clock time of the tournament (`wallClock`): Anpfiff and Abpfiff record
 * it, so expected times follow the real progress. Null (a timezone the runtime does not know)
 * records nothing, and the forecast uses the plan for that match.
 */
export function applyResultCommand(
  state: TournamentState,
  cmd: Exclude<ResultCommand, { type: "undo" }>,
  now: LocalDateTime | null,
): Applied {
  const match = findMatch(state, cmd.matchId);
  const before = resultOf(match);
  const done = (next: Match): Applied => ({
    state: withMatch(state, next),
    changed: !sameResult(before, resultOf(next)),
    subject: match.id,
    before,
    after: resultOf(next),
  });

  switch (cmd.type) {
    case "startMatch": {
      if (match.status === "live") return { state, changed: false, subject: match.id };
      if (match.status === "final") {
        throw new CommandError("matchFinal", `match ${match.number} is already final`, 409);
      }
      const p = evaluateTournament(state).participants[match.id];
      if (p?.home.kind !== "team" || p.away.kind !== "team") {
        throw new CommandError(
          "participantsUnknown",
          `the teams of match ${match.number} are not decided yet`,
          409,
        );
      }
      return done({
        ...match,
        status: "live",
        score: match.score ?? { home: 0, away: 0 },
        ...(now === null ? {} : { startedAt: now }),
      });
    }
    case "goal": {
      if (match.status !== "live") {
        throw new CommandError("matchNotLive", `match ${match.number} is not live`, 409);
      }
      const score = match.score ?? { home: 0, away: 0 };
      const value = score[cmd.side] + cmd.delta;
      if (value < 0 || value > 99) {
        throw new CommandError("scoreOutOfRange", "a score is between 0 and 99");
      }
      return done({ ...match, score: { ...score, [cmd.side]: value } });
    }
    case "setScore": {
      if (match.status === "scheduled") {
        throw new CommandError("matchNotStarted", `match ${match.number} has not started`, 409);
      }
      if (match.status === "final") assertNoStartedDependents(state, match.id);
      // Penalties belong to a level score. A new score that is not level drops them.
      const penalties = isLevel(cmd.score) ? match.penalties : null;
      return done({ ...match, score: cmd.score, penalties });
    }
    case "setPenalties": {
      if (match.status === "scheduled") {
        throw new CommandError("matchNotStarted", `match ${match.number} has not started`, 409);
      }
      if (cmd.penalties !== null) assertPenaltiesFit(state, match, cmd.penalties);
      if (match.status === "final") assertNoStartedDependents(state, match.id);
      return done({ ...match, penalties: cmd.penalties });
    }
    case "finishMatch": {
      if (match.status === "final") return { state, changed: false, subject: match.id };
      if (match.status !== "live") {
        throw new CommandError("matchNotLive", `match ${match.number} is not live`, 409);
      }
      const decided =
        !isLevel(match.score) || (match.penalties !== null && decidingPenalties(match.penalties));
      if (needsWinner(match) && !decided) {
        throw new CommandError(
          "needsPenalties",
          `match ${match.number} is level and needs a deciding shoot-out`,
          409,
        );
      }
      return done({ ...match, status: "final", ...(now === null ? {} : { finishedAt: now }) });
    }
  }
}

/**
 * A helper changes the shoot-out only while the match runs. After Abpfiff the result stands, and
 * only the organisers correct it.
 */
export function assertHelperMayChangePenalties(state: TournamentState, matchId: string): void {
  const match = findMatch(state, matchId);
  if (match.status === "final") {
    throw new CommandError(
      "penaltiesFinal",
      `match ${match.number} is final; only the organisers change its shoot-out`,
      409,
    );
  }
}

/**
 * A shoot-out result fits a match that may record one (`penaltiesAllowed`), after a level score,
 * and only when it names a winner.
 */
function assertPenaltiesFit(state: TournamentState, match: Match, penalties: Score): void {
  if (!penaltiesAllowed(match, state.settings.tiebreakOrder)) {
    throw new CommandError("penaltiesInGroupMatch", "a group match has no penalty shoot-out");
  }
  if (!isLevel(match.score)) {
    throw new CommandError("notLevel", "penalties need a level score");
  }
  if (!decidingPenalties(penalties)) {
    throw new CommandError("penaltiesLevel", "a penalty shoot-out needs a winner");
  }
}

/**
 * The match without the recorded times its status no longer has: a match back to scheduled has
 * no kick-off, a match back to live no final whistle. Undo takes them back with the status.
 */
function withTimesOfStatus(match: Match): Match {
  if (match.status === "final") return match;
  const { startedAt, finishedAt: _finished, ...rest } = match;
  return match.status === "live" && startedAt !== undefined ? { ...rest, startedAt } : rest;
}

/** Reverts a match to the result before `target`, if nothing changed it since. */
export function applyUndo(
  state: TournamentState,
  matchId: string,
  target: { before: MatchResult; after: MatchResult } | undefined,
): Applied {
  const match = findMatch(state, matchId);
  if (!target) throw new CommandError("nothingToUndo", "this match has no entry to undo", 409);
  const current = resultOf(match);
  if (!sameResult(current, target.after)) {
    throw new CommandError("undoStale", "the match changed since the entry to undo", 409);
  }
  // Reopening a final result is a change of that result.
  if (match.status === "final") assertNoStartedDependents(state, match.id);
  const next = withTimesOfStatus({ ...match, ...target.before });
  return {
    state: withMatch(state, next),
    changed: true,
    subject: match.id,
    before: current,
    after: target.before,
  };
}
