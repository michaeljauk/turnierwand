// What Abpfiff sends from a results row. The organiser may have typed a score and not saved it:
// the final whistle must then end the match with that score, not with the older saved one. Pure:
// no page, no DOM. The page reads the inputs and sends the commands one after the other.

/** Highest count per side, as the room allows for a score. */
const MAX_COUNT = 99;

/**
 * @typedef {{ home: number, away: number }} Score
 * @typedef {{ home: string, away: string }} TypedScore What the two inputs hold, as text.
 * @typedef {{ type: "setScore", matchId: string, score: Score } | { type: "finishMatch", matchId: string }} Command
 * @typedef {{ valid: true, commands: Command[] } | { valid: false }} FinishPlan
 */

/**
 * One input as the number a save sends for it ("03" is 3), or null for an entry no score can be:
 * an empty field, a negative or fractional number, anything above the highest count.
 *
 * @param {string} text
 * @returns {number | null}
 */
function countOf(text) {
  const count = text.trim() === "" ? Number.NaN : Number(text);
  return Number.isInteger(count) && count >= 0 && count <= MAX_COUNT ? count : null;
}

/**
 * The commands of Abpfiff. A typed score that differs from the saved one goes first, so that the
 * match ends with what the organiser sees. An entry that is no score sends nothing at all.
 *
 * @param {{ matchId: string, saved: Score | null, typed: TypedScore }} input
 * @returns {FinishPlan}
 */
export function finishCommands({ matchId, saved, typed }) {
  const home = countOf(typed.home);
  const away = countOf(typed.away);
  if (home === null || away === null) return { valid: false };
  const finish = { type: /** @type {const} */ ("finishMatch"), matchId };
  // The Abpfiff alone carries no version: goals are deltas. A goal that another device entered
  // before this Abpfiff really happened, so it counts. Only a differing score is an absolute
  // correction; its setScore carries the version the page saw, and the room refuses it after a
  // change.
  if (saved?.home === home && saved.away === away) return { valid: true, commands: [finish] };
  const setScore = { type: /** @type {const} */ ("setScore"), matchId, score: { home, away } };
  return { valid: true, commands: [setScore, finish] };
}
