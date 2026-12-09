// Where the matches of a stage play after a move, without the page. The organiser page draws the
// result before it sends `reorderMatches`, so it shows the times and fields the room will store.
// The rule is the one of `retime` in src/core/schedule.ts: the order is the play order, the match
// at place i plays on field (i mod fields) + 1 in slot floor(i / fields), and the slots follow one
// another by match plus pause minutes from the earliest kick-off of the stage. A test compares
// both on the same input (test/move-plan.test.ts).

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
 * @typedef {{ kind: string, teamId?: string }} Side One side of a match, as the snapshot names it.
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
 * The snapshot as it will be after the reorder: the matches of the stage at their new places, in
 * the snapshot's own order (time, then number). Everything else stays.
 *
 * @template {{ matches: PlanMatch[] }} Snap
 * @param {Snap} snap
 * @param {{ stage: PlanStage, order: readonly string[] }} plan
 * @returns {Snap}
 */
export function withOrder(snap, { stage, order }) {
  const places = placesByMatch({ stage, matches: stageMatches(snap.matches, stage.id), order });
  const matches = snap.matches
    .map((m) => ({ ...m, ...places.get(m.id) }))
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.number - b.number);
  return { ...snap, matches };
}

/**
 * The teams that the new order puts into two matches of one slot, and the plan before did not:
 * the room reports such a clash as a conflict after the save. Only named teams count; a
 * placeholder such as "1. Gruppe A" is decided later. With one field a slot holds one match, so
 * there is never a clash.
 *
 * @param {{
 *   stage: PlanStage,
 *   matches: readonly (PlanMatch & { home: Side, away: Side })[],
 *   order: readonly string[],
 * }} plan `matches` are the matches of the stage.
 * @returns {{ teamId: string, scheduledAt: string }[]}
 */
export function newClashes({ stage, matches, order }) {
  const before = clashesOf(matches, (m) => m.scheduledAt);
  const places = placesByMatch({ stage, matches, order });
  const after = clashesOf(matches, (m) => places.get(m.id)?.scheduledAt ?? m.scheduledAt);
  return [...after]
    .filter((key) => !before.has(key))
    .map((key) => {
      const [scheduledAt = "", teamId = ""] = key.split("|");
      return { teamId, scheduledAt };
    });
}

/**
 * "time|team" of every team that plays twice at one time.
 *
 * @param {readonly { home: Side, away: Side }[]} matches
 * @param {(m: any) => string} timeOf
 */
function clashesOf(matches, timeOf) {
  const seen = new Set();
  const twice = new Set();
  for (const m of matches) {
    for (const side of [m.home, m.away]) {
      if (side.kind !== "team") continue;
      const key = `${timeOf(m)}|${side.teamId}`;
      if (seen.has(key)) twice.add(key);
      seen.add(key);
    }
  }
  return twice;
}
