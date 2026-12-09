// What a results row keeps when the state changes on another device. The row is always drawn
// fresh, so its score and buttons are current. This module decides what the organiser's own
// input does to the fresh row: typed values come along only into a match that did not change.
// Pure, so that a test can run it without a page.

/**
 * @typedef {{
 *   key: string,
 *   shown: Record<string, string>,
 *   typed: Record<string, string>,
 *   focus: string | null,
 * }} RowInput What a row held before the redraw (`readRowInput` in row-dom.js): the key of its
 *   match, the value each input was drawn with (by control name), the values the organiser typed
 *   since and the control with the focus.
 * @typedef {{ key: string, values: Record<string, string> }} FreshRow The key of the fresh row
 *   and the value of each of its inputs (by control name).
 * @typedef {{
 *   typed: Record<string, string>,
 *   focus: string | null,
 *   dropped: boolean,
 * }} KeptInput What the fresh row gets back; `dropped` is true when a typed value is lost.
 */

/**
 * The key of a match as a result row shows it. Two equal keys mean the row looks the same.
 *
 * @param {{ status: string, score: unknown, penalties: unknown, home: unknown, away: unknown }} match
 */
export const resultKey = ({ status, score, penalties, home, away }) =>
  JSON.stringify([status, score, penalties, home, away]);

/**
 * A score input value as the number a save sends for it, so that "03" and "3" are equal. A
 * cleared field saves as 0, so it counts as 0. An input that does not exist (undefined) reads as
 * NaN, which is equal to no number.
 *
 * @param {string | undefined} value
 */
const scoreOf = (value) => Number(value);

/**
 * The names of the inputs that form one score with this input: "s-home" and "s-away" belong
 * together, "p-home" and "p-away" too.
 *
 * @param {string} name
 * @param {string[]} names
 */
const pairOf = (name, names) => {
  const prefix = name.split("-")[0];
  return names.filter((other) => other.split("-")[0] === prefix);
};

/**
 * Decides what the fresh row takes over from the row before. The focus always returns to the
 * control with the same name. Typed values return only when the match is unchanged; after a
 * change they would be an entry for a state that no longer exists. A typed value is lost only
 * if the fresh row does not already show it: the organiser's own save comes back as a change
 * of the match, and the fresh row then holds exactly what was typed. A typed value is one half
 * of a score, so the whole score counts: if its partner input shows another number than the old
 * row showed or the organiser typed, the entry is lost even when the typed half matches.
 *
 * A row whose next commands already wait to go out (`queued`) keeps every value it showed, typed
 * or not: those commands carry exactly these values, and the row shows them until their answer.
 *
 * @param {{ before: RowInput, fresh: FreshRow | null, queued?: boolean }} change `fresh` is null
 *   when the match has no row any more.
 * @returns {KeptInput}
 */
export function keepRowInput({ before, fresh, queued = false }) {
  const typed = Object.keys(before.typed);
  if (fresh === null) return { typed: {}, focus: null, dropped: typed.length > 0 };
  if (queued)
    return { typed: { ...before.shown, ...before.typed }, focus: before.focus, dropped: false };
  const unchanged = fresh.key === before.key;
  const expected = (/** @type {string} */ name) => before.typed[name] ?? before.shown[name];
  const differs = (/** @type {string} */ name) =>
    scoreOf(fresh.values[name]) !== scoreOf(expected(name));
  const lost = (/** @type {string} */ name) =>
    unchanged ? !(name in fresh.values) : pairOf(name, Object.keys(before.shown)).some(differs);
  return {
    typed: unchanged ? before.typed : {},
    focus: before.focus,
    dropped: typed.some(lost),
  };
}

/**
 * The numbers of matches as a list in the page language: "3", "3 und 5", "3, 4 und 5".
 *
 * @param {number[]} numbers
 * @param {string} locale
 */
const numberList = (numbers, locale) =>
  new Intl.ListFormat(locale, { type: "conjunction" }).format(numbers.map(String));

/**
 * The notice for typed values that were lost in the matches with these numbers. It does not say
 * who changed the match, because the page cannot tell its own command from another device's.
 *
 * @param {{
 *   numbers: number[],
 *   locale: string,
 *   texts: { one: string, many: string },
 * }} lost `texts` hold `{numbers}`.
 */
export function lostInputNotice({ numbers, locale, texts }) {
  const text = numbers.length === 1 ? texts.one : texts.many;
  return text.replace("{numbers}", numberList(numbers, locale));
}
