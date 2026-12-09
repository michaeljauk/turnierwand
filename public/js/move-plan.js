// Where the matches of a stage play after a move, without the page. The organiser page draws the
// result before it sends `reorderMatches`, so it shows the times and fields the room will store.
// The rule is the one of `retime` in src/core/schedule.ts: the order is the play order, the match
// at place i plays on field (i mod fields) + 1 in slot floor(i / fields), and the slots follow one
// another by match plus pause minutes from the earliest kick-off of the stage. A test compares
// both on the same input (test/move-plan.test.ts).

import { conflictKey, scheduleConflicts } from "./schedule-conflicts.js";

/** How a match takes a slot that another match holds. */
export const MOVE_MODES = Object.freeze(/** @type {const} */ (["swap", "insert"]));

/**
 * The mode a pick starts with. A swap changes two matches; an insert shifts every match in
 * between, whose times teams and printed plans already know.
 */
export const DEFAULT_MOVE_MODE = "swap";

/**
 * @typedef {{ id: string, number: number, stageId: string, field: number, scheduledAt: string }} PlanMatch
 * @typedef {{ id: string, matchMinutes: number, pauseMinutes: number, fields: number }} PlanStage
 * @typedef {{ scheduledAt: string, field: number }} Place
 * @typedef {{ id: string, number: number, from: Place, to: Place }} Change
 * @typedef {import("./schedule-conflicts.js").Conflict} Conflict
 * @typedef {import("./schedule-conflicts.js").ConflictMatch} ConflictMatch
 * @typedef {import("./schedule-conflicts.js").ConflictStage} ConflictStage
 */

const MINUTE_MS = 60_000;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** @param {number} n */
const pad = (n) => String(n).padStart(2, "0");

/**
 * A wall-clock time plus minutes. Naive like `addMinutes` in src/core/time.ts: wall-clock times
 * carry no offset.
 *
 * @param {string} local "YYYY-MM-DDTHH:MM"
 * @param {number} minutes
 */
function addMinutes(local, minutes) {
  if (!LOCAL_TIME.test(local)) throw new RangeError(`invalid local time: ${local}`);
  const date = new Date(Date.parse(`${local}:00Z`) + minutes * MINUTE_MS);
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
  );
}

/**
 * The matches of a stage in play order: by time, then field, then number. This is the order the
 * room reads from the plan, so sending it unchanged keeps every time and field.
 *
 * @template {PlanMatch} M
 * @param {readonly M[]} matches every match of the tournament
 * @param {string} stageId
 * @returns {M[]}
 */
export function stageMatches(matches, stageId) {
  return matches
    .filter((m) => m.stageId === stageId)
    .sort(
      (a, b) =>
        a.scheduledAt.localeCompare(b.scheduledAt) || a.field - b.field || a.number - b.number,
    );
}

/**
 * The kick-off of the first slot: the earliest time of the stage, as the room takes it when a
 * reorder names no start.
 *
 * @param {readonly PlanMatch[]} matches the matches of one stage
 */
const firstKickOff = (matches) =>
  matches.map((m) => m.scheduledAt).reduce((min, at) => (at < min ? at : min));

/**
 * Time and field of each place of the order.
 *
 * @param {{ stage: PlanStage, start: string, count: number }} plan
 * @returns {Place[]}
 */
export function placesOf({ stage, start, count }) {
  const slotMinutes = stage.matchMinutes + stage.pauseMinutes;
  return Array.from({ length: count }, (_, i) => ({
    field: (i % stage.fields) + 1,
    scheduledAt: addMinutes(start, Math.floor(i / stage.fields) * slotMinutes),
  }));
}

/**
 * The order after the match at place `from` takes place `to`. A swap gives the match at `to` the
 * place `from`; an insert puts the match at `to` and shifts the matches in between by one place.
 *
 * @param {{ order: readonly string[], from: number, to: number, mode: "swap" | "insert" }} move
 * @returns {string[]}
 */
export function movedOrder({ order, from, to, mode }) {
  const next = [...order];
  if (mode === "swap") {
    next[from] = /** @type {string} */ (order[to]);
    next[to] = /** @type {string} */ (order[from]);
    return next;
  }
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * Every match of the stage with the time and field it gets in `order`.
 *
 * @param {{ stage: PlanStage, matches: readonly PlanMatch[], order: readonly string[] }} plan
 *   `matches` are the matches of the stage.
 * @returns {Map<string, Place>}
 */
export function placesByMatch({ stage, matches, order }) {
  const places = placesOf({ stage, start: firstKickOff(matches), count: order.length });
  return new Map(order.map((id, i) => [id, /** @type {Place} */ (places[i])]));
}

/**
 * The matches whose time or field the new order changes, in the new play order, each with where
 * it plays now and where it plays then. A plan with gaps (a slot with fewer matches than fields)
 * closes them, so more matches than the two of a swap can change: the list names each of them.
 *
 * @param {{ stage: PlanStage, matches: readonly PlanMatch[], order: readonly string[] }} plan
 * @returns {Change[]}
 */
export function moveChanges({ stage, matches, order }) {
  const byId = new Map(matches.map((m) => [m.id, m]));
  const changes = [];
  for (const [id, to] of placesByMatch({ stage, matches, order })) {
    const m = byId.get(id);
    if (!m || (m.scheduledAt === to.scheduledAt && m.field === to.field)) continue;
    changes.push({
      id,
      number: m.number,
      from: { scheduledAt: m.scheduledAt, field: m.field },
      to,
    });
  }
  return changes;
}

/**
 * True when the room gives every match of the stage back its time and field for the current
 * order. That holds when each slot is full and the times follow the stage's timing. A plan with
 * gaps (a slot with fewer matches than fields), or a plan made before the timing changed, moves
 * matches on any reorder; then sending the old order back cannot restore the old times.
 *
 * @param {{ stage: PlanStage, matches: readonly PlanMatch[] }} plan `matches` are the matches of
 *   the stage, in play order (`stageMatches`).
 */
export const keepsPlan = ({ stage, matches }) =>
  moveChanges({ stage, matches, order: matches.map((m) => m.id) }).length === 0;

/**
 * True when a slot of the plan leaves a field free that the room fills on a reorder: a slot that
 * does not use fields 1 to n without a hole, or a slot before the last one with fewer matches than
 * the stage has fields. The last slot may hold fewer matches, as the room plans it too.
 *
 * @param {{ stage: PlanStage, matches: readonly PlanMatch[] }} plan `matches` are the matches of
 *   the stage.
 */
function hasGap({ stage, matches }) {
  /** @type {Map<string, number[]>} */
  const fieldsBySlot = new Map();
  for (const m of matches) {
    fieldsBySlot.set(m.scheduledAt, [...(fieldsBySlot.get(m.scheduledAt) ?? []), m.field]);
  }
  const slots = [...fieldsBySlot.keys()].sort();
  return slots.some((at, k) => {
    const fields = (fieldsBySlot.get(at) ?? []).sort((a, b) => a - b);
    const last = k === slots.length - 1;
    return fields.some((field, i) => field !== i + 1) || (!last && fields.length < stage.fields);
  });
}

/**
 * What a reorder does to the matches the organiser does not move. `full`: nothing, every match
 * keeps its time and field, and the old order brings the old plan back (`keepsPlan`). `gaps`: a
 * slot has a free field (`hasGap`), and the room moves matches up to close it. `retimed`: the
 * slots are full, but the timing of the stage changed after the plan (match or pause minutes,
 * fields), and the room gives the matches the times of the new timing. Neither `gaps` nor
 * `retimed` can be undone by sending the old order.
 *
 * @param {{ stage: PlanStage, matches: readonly PlanMatch[] }} plan `matches` are the matches of
 *   the stage, in play order (`stageMatches`).
 * @returns {"full" | "gaps" | "retimed"}
 */
export function planShape({ stage, matches }) {
  if (keepsPlan({ stage, matches })) return "full";
  return hasGap({ stage, matches }) ? "gaps" : "retimed";
}

/**
 * The note that tells the organiser before a move what it does to other matches, as a key of the
 * schedule texts; null for a full plan, where a move changes only the picked matches.
 *
 * @param {"full" | "gaps" | "retimed"} shape
 * @returns {"gapNote" | "timingNote" | null}
 */
export const shapeNote = (shape) =>
  shape === "gaps" ? "gapNote" : shape === "retimed" ? "timingNote" : null;

/**
 * What a drop of a dragged row does. In a full plan it saves at once, and the toast offers the
 * undo. Elsewhere the move changes more than the dragged match and has no undo, so the drop opens
 * the move sheet with the dropped slot picked: the preview and the conflict warning show before
 * anything is saved.
 *
 * @param {"full" | "gaps" | "retimed"} shape
 * @returns {"save" | "sheet"}
 */
export const dropAction = (shape) => (shape === "full" ? "save" : "sheet");

/**
 * The matches of the stage at their new places and the other matches as they are, in the given
 * order, as the room stores them.
 *
 * @template {PlanMatch} M
 * @param {readonly M[]} matches every match of the tournament
 * @param {{ stage: PlanStage, order: readonly string[] }} plan
 * @returns {M[]}
 */
function placed(matches, { stage, order }) {
  const places = placesByMatch({ stage, matches: stageMatches(matches, stage.id), order });
  return matches.map((m) => ({ ...m, ...places.get(m.id) }));
}

/**
 * The snapshot as it will be after the reorder: the matches of the stage at their new places, in
 * the view and in the stored state. Everything else stays.
 *
 * @template {{ matches: PlanMatch[], state: { matches: PlanMatch[] } }} Snap
 * @param {Snap} snap
 * @param {{ stage: PlanStage, order: readonly string[] }} plan
 * @returns {Snap}
 */
export function withOrder(snap, plan) {
  return {
    ...snap,
    // The view lists the matches by time, then number.
    matches: placed(snap.matches, plan).sort(
      (a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.number - b.number,
    ),
    state: { ...snap.state, matches: placed(snap.state.matches, plan) },
  };
}

/**
 * The conflicts that the room lists after the reorder and did not list before, with the room's
 * rule (`scheduleConflicts`) over the whole tournament: teams twice at one time, also teams that
 * are not known yet (the winner of a semifinal), a match before its source ends, two matches on
 * one field. Each conflict names its matches as the room will store them.
 *
 * @param {{
 *   state: { stages: readonly (PlanStage & ConflictStage)[], matches: readonly (PlanMatch & ConflictMatch)[] },
 *   stage: PlanStage,
 *   order: readonly string[],
 * }} plan `state` is the stored state of the snapshot.
 * @returns {Conflict[]}
 */
export function newConflicts({ state, stage, order }) {
  const before = new Set(scheduleConflicts(state).map(conflictKey));
  const after = scheduleConflicts({
    stages: state.stages,
    matches: placed(state.matches, { stage, order }),
  });
  return after.filter((c) => !before.has(conflictKey(c)));
}

/**
 * The teams that two overlapping matches both name, each once, in the order of the conflicts.
 * A team that a placeholder stands for (the winner of a semifinal) is not known yet.
 *
 * @param {{ conflicts: readonly Conflict[], matches: readonly ConflictMatch[] }} plan
 * @returns {string[]}
 */
export function teamsTwice({ conflicts, matches }) {
  const byId = new Map(matches.map((m) => [m.id, m]));
  /** @param {string} id */
  const teamsOf = (id) => {
    const m = byId.get(id);
    return m ? [m.home, m.away].flatMap((side) => (side.kind === "team" ? [side.teamId] : [])) : [];
  };
  const teams = new Set();
  for (const c of conflicts) {
    if (c.kind !== "participantOverlap") continue;
    const other = new Set(teamsOf(c.detail));
    for (const teamId of teamsOf(c.matchId)) if (other.has(teamId)) teams.add(teamId);
  }
  return [...teams];
}
