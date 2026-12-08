import { scheduleSpecs } from "../core/schedule";
import { addMinutes, toMinutes } from "../core/time";
import type { LocalDateTime, Match, Stage, TournamentState } from "../core/types";
import {
  type AdminCommand,
  applyAdminCommand,
  CommandError,
  replaceStageMatches,
} from "./commands";

/**
 * A new tournament made from an existing one ("Als Vorlage verwenden"). The copy is built with
 * the organiser commands, step by step, so it is a tournament the commands could have made. The
 * room validates the result like every other write.
 *
 * The copy takes the rules (points, tiebreak order, time zone), the stages with their timing, the
 * groups and the plan. It takes no results, no match states, no rank overrides, no shoot-out
 * records and no lot seed: lots are drawn again.
 */
export interface CopyOptions {
  /** Start of the copy. The plan moves by the same distance as the start. */
  startAt: LocalDateTime;
  /**
   * True: the teams and their groups come along. False: the first group stage keeps its groups
   * without teams, and the later stages are left out, because they are fed by group ranks of
   * groups that have no teams yet.
   */
  teams: boolean;
}

type BuildCommand = Exclude<
  AdminCommand,
  { type: "setVisibility" | "rotateHelperLink" | "revokeHelperLink" | "drawLots" | "updateDetails" }
>;

/** One organiser command on the copy under construction. A refusal throws `CommandError`. */
const apply = (state: TournamentState, cmd: BuildCommand): TournamentState =>
  applyAdminCommand(state, cmd).state;

/** The start of a copy on `date`: the date of the copy, the time of day of the source. */
export const copyStartAt = (source: TournamentState, date: string): LocalDateTime =>
  `${date}T${source.settings.startAt.slice(11, 16)}`;

const byOrder = (a: Stage, b: Stage): number => a.order - b.order;

/** Match ids in play order: time, then field, then number. */
const playOrder = (matches: readonly Match[]): string[] =>
  [...matches]
    .sort(
      (a, b) =>
        a.scheduledAt.localeCompare(b.scheduledAt) || a.field - b.field || a.number - b.number,
    )
    .map((m) => m.id);

const earliest = (matches: readonly Match[]): LocalDateTime =>
  matches.map((m) => m.scheduledAt).sort()[0] as LocalDateTime;

/** Builds the copy of `source`. Throws `CommandError` when a step is refused. */
export function copyTournament(source: TournamentState, options: CopyOptions): TournamentState {
  const { lotSeed: _seed, ...rules } = source.settings;
  let state: TournamentState = {
    settings: { ...rules, startAt: options.startAt },
    teams: [],
    stages: [],
    groups: [],
    matches: [],
    overrides: [],
  };
  const shift = toMinutes(options.startAt) - toMinutes(source.settings.startAt);
  const stages = [...source.stages].sort(byOrder);
  const firstGroupStage = stages.find((s) => s.kind === "group");
  const kept = options.teams ? stages : stages.filter((s) => s === firstGroupStage);
  state = apply(state, { type: "setStages", expectedVersion: 0, stages: kept });
  if (options.teams) {
    state = apply(state, { type: "setTeams", expectedVersion: 0, teams: source.teams });
  }
  for (const stage of kept) {
    const groups = source.groups
      .filter((g) => g.stageId === stage.id)
      .map((g) => (options.teams ? g : { ...g, entrants: [] }));
    if (stage.kind === "group" && groups.length > 0) {
      state = apply(state, { type: "setGroups", expectedVersion: 0, stageId: stage.id, groups });
    }
    const planned = source.matches.filter((m) => m.stageId === stage.id);
    if (!options.teams || planned.length === 0) continue;
    const start = addMinutes(earliest(planned), shift);
    state =
      stage.kind === "group"
        ? apply(state, {
            type: "generateGroupSchedule",
            expectedVersion: 0,
            stageId: stage.id,
            start,
          })
        : planBracket(state, stage, planned, start);
    state = keepPlayOrder(state, stage, planned, start);
  }
  return state;
}

/**
 * Plans a knockout stage from the source's matches. The pairings of a bracket are not stored as
 * a choice, only as matches, so the copy plans those pairings again with the scheduler of
 * `addBracket`.
 */
function planBracket(
  state: TournamentState,
  stage: Stage,
  source: readonly Match[],
  start: LocalDateTime,
): TournamentState {
  const specs = [...source]
    .sort((a, b) => a.number - b.number)
    .map((m) => ({
      id: m.id,
      stageId: m.stageId,
      ...(m.groupId === undefined ? {} : { groupId: m.groupId }),
      round: m.round,
      home: m.home,
      away: m.away,
      ...(m.decides === undefined ? {} : { decides: m.decides }),
    }));
  let planned: Match[];
  try {
    planned = scheduleSpecs(stage, specs, { start });
  } catch (error) {
    throw new CommandError("cannotSchedule", (error as Error).message);
  }
  return { ...state, matches: replaceStageMatches(state, stage.id, planned) };
}

/**
 * The organiser may have moved matches by hand (`reorderMatches`). When the new plan has the same
 * matches in another order, the copy takes the order of the source.
 */
function keepPlayOrder(
  state: TournamentState,
  stage: Stage,
  source: readonly Match[],
  start: LocalDateTime,
): TournamentState {
  const wanted = playOrder(source);
  const built = playOrder(state.matches.filter((m) => m.stageId === stage.id));
  const sameMatches =
    built.length === wanted.length && new Set([...built, ...wanted]).size === wanted.length;
  if (!sameMatches || built.join() === wanted.join()) return state;
  return apply(state, {
    type: "reorderMatches",
    expectedVersion: 0,
    stageId: stage.id,
    order: wanted,
    start,
  });
}
