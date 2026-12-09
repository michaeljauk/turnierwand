// The schedule check of the room (`scheduleConflicts` in src/core/schedule.ts), for the page: it
// tells the organiser before a move which conflicts the room will list after it. The rule is the
// room's, line for line; test/schedule-conflicts.test.ts runs both on the same tournaments.
//
// A source must end before the match that uses it starts. Two matches overlap when their time
// spans (start to start + match minutes of their stage) intersect. A participant overlaps when one
// match names it directly and the other can stand for it: "winner of m1" overlaps with team A if A
// plays m1. Winner and loser of one match do not overlap with each other. Matches with a malformed
// time are left out.

/**
 * @typedef {{ kind: string, teamId?: string, groupId?: string, rank?: number,
 *   matchId?: string, stageId?: string, position?: number }} Ref
 * @typedef {{ id: string, number: number, stageId: string, groupId?: string | null,
 *   field: number, scheduledAt: string, home: Ref, away: Ref }} ConflictMatch
 * @typedef {{ id: string, matchMinutes: number }} ConflictStage
 * @typedef {{ kind: string, matchId: string, detail: string }} Conflict A kind of the room:
 *   "sourceNotFinished", "fieldOverlap" or "participantOverlap".
 */

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MINUTE_MS = 60_000;

/**
 * Minutes since 1970-01-01T00:00 of a wall-clock time, or null when it is no real date and time
 * (as `isLocalDateTime` in src/core/time.ts).
 *
 * @param {unknown} local
 */
function minutesOf(local) {
  const m = typeof local === "string" ? LOCAL_TIME.exec(local) : null;
  if (!m) return null;
  const [y, mo, d, h, mi] = /** @type {[number, number, number, number, number]} */ (
    m.slice(1).map(Number)
  );
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  const date = new Date(ms);
  const real =
    date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return real && h < 24 && mi < 60 ? ms / MINUTE_MS : null;
}

/** @param {unknown} v */
const isText = (v) => typeof v === "string" && v.length > 0;
/** @param {unknown} v */
const isCount = (v) => typeof v === "number" && Number.isInteger(v);

/**
 * True for a well-formed participant ref (`isParticipantRef` in src/core/refs.ts).
 *
 * @param {unknown} ref
 * @returns {ref is Ref}
 */
function isRef(ref) {
  if (typeof ref !== "object" || ref === null) return false;
  const r = /** @type {Record<string, unknown>} */ (ref);
  switch (r.kind) {
    case "team":
      return isText(r.teamId);
    case "groupRank":
      return isText(r.groupId) && isCount(r.rank);
    case "matchWinner":
    case "matchLoser":
      return isText(r.matchId);
    case "bestOfRank":
      return isText(r.stageId) && isCount(r.rank) && isCount(r.position);
    default:
      return false;
  }
}

/**
 * The key of a participant ref; two refs with one key name one slot (`refKey` in src/core/refs.ts).
 *
 * @param {Ref} ref
 */
export function refKey(ref) {
  if (!isRef(ref)) return `invalid:${JSON.stringify(ref) ?? "undefined"}`;
  switch (ref.kind) {
    case "team":
      return `team:${ref.teamId}`;
    case "groupRank":
      return `groupRank:${ref.groupId}:${ref.rank}`;
    case "matchWinner":
      return `matchWinner:${ref.matchId}`;
    case "matchLoser":
      return `matchLoser:${ref.matchId}`;
    default:
      return `bestOfRank:${ref.stageId}:${ref.rank}:${ref.position}`;
  }
}

/**
 * Every key the refs can stand for: their own keys, and for a winner or loser ref the keys of
 * both participants of the source match, down the chain (`expandRef` in src/core/refs.ts).
 *
 * @param {Ref[]} refs
 * @param {Map<string, ConflictMatch>} byId
 */
function expandedKeys(refs, byId) {
  const keys = new Set();
  for (const ref of refs) {
    const seen = new Set();
    const stack = [ref];
    while (stack.length > 0) {
      const r = /** @type {Ref} */ (stack.pop());
      keys.add(refKey(r));
      const source =
        isRef(r) && (r.kind === "matchWinner" || r.kind === "matchLoser") ? r.matchId : undefined;
      if (source === undefined || seen.has(source)) continue;
      seen.add(source);
      const m = byId.get(source);
      if (m) stack.push(m.home, m.away);
    }
  }
  return keys;
}

/**
 * The conflicts the room lists for these stages and matches, in the room's order.
 *
 * @param {{ stages: readonly ConflictStage[], matches: readonly ConflictMatch[] }} plan
 * @returns {Conflict[]}
 */
export function scheduleConflicts({ stages, matches }) {
  const minutesOfStage = new Map(stages.map((s) => [s.id, s.matchMinutes]));
  const all = new Map(matches.map((m) => [m.id, m]));
  const timed = matches.flatMap((m) => {
    const start = minutesOf(m.scheduledAt);
    if (start === null) return [];
    return [
      {
        match: m,
        start,
        end: start + (minutesOfStage.get(m.stageId) ?? 0),
        direct: [refKey(m.home), refKey(m.away)],
        expanded: expandedKeys([m.home, m.away], all),
      },
    ];
  });
  const byId = new Map(timed.map((x) => [x.match.id, x]));
  const groupEnd = new Map();
  const stageEnd = new Map();
  for (const x of timed) {
    const { groupId, stageId } = x.match;
    if (groupId) groupEnd.set(groupId, Math.max(groupEnd.get(groupId) ?? -Infinity, x.end));
    stageEnd.set(stageId, Math.max(stageEnd.get(stageId) ?? -Infinity, x.end));
  }
  /** @param {Ref} ref */
  const sourceEnd = (ref) => {
    if (!isRef(ref)) return undefined;
    switch (ref.kind) {
      case "matchWinner":
      case "matchLoser":
        return byId.get(/** @type {string} */ (ref.matchId))?.end;
      case "groupRank":
        return groupEnd.get(ref.groupId);
      case "bestOfRank":
        return stageEnd.get(ref.stageId);
      default:
        return undefined;
    }
  };

  /** @type {Conflict[]} */
  const conflicts = [];
  const sorted = [...timed].sort((a, b) => a.start - b.start || a.match.number - b.match.number);
  for (const [i, a] of sorted.entries()) {
    for (const ref of [a.match.home, a.match.away]) {
      const end = sourceEnd(ref);
      if (end !== undefined && end > a.start) {
        conflicts.push({ kind: "sourceNotFinished", matchId: a.match.id, detail: refKey(ref) });
      }
    }
    for (let j = i + 1; j < sorted.length; j++) {
      const b = /** @type {(typeof sorted)[number]} */ (sorted[j]);
      if (b.start >= a.end) break;
      if (b.match.field === a.match.field) {
        conflicts.push({ kind: "fieldOverlap", matchId: b.match.id, detail: a.match.id });
      }
      const overlap =
        b.direct.some((k) => a.expanded.has(k)) || a.direct.some((k) => b.expanded.has(k));
      if (overlap) {
        conflicts.push({ kind: "participantOverlap", matchId: b.match.id, detail: a.match.id });
      }
    }
  }
  return conflicts;
}

/**
 * One key per conflict that stays when a move swaps which of two overlapping matches comes
 * first: an overlap names its two matches in any order.
 *
 * @param {Conflict} c
 */
export function conflictKey(c) {
  if (c.kind === "sourceNotFinished") return `${c.kind}|${c.matchId}|${c.detail}`;
  return `${c.kind}|${[c.matchId, c.detail].sort().join("|")}`;
}
