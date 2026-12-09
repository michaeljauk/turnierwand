// What a results row keeps when the state changes on another device. The row is always drawn
// fresh, so its score and buttons are current, and every input the organiser did not type shows
// the newest state the page holds. This module decides what the organiser's own input does to the
// fresh row. An input counts as typed only after a user input on it (`afterInput`); a redraw never
// makes an input typed. Pure, so that a test can run it without a page.

/**
 * @typedef {{ value: string, version: number }} Over The room's value that a typed input replaces,
 *   and the version of the state that showed it.
 * @typedef {{
 *   key: string,
 *   shown: Record<string, string>,
 *   typed: Record<string, string>,
 *   over: Record<string, Over>,
 *   focus: string | null,
 * }} RowInput What a row held before the redraw (`readRowInput` in row-dom.js): the key of its
 *   match, the value each input was drawn with (by control name), the values the organiser typed,
 *   what each typed value replaces, and the control with the focus.
 * @typedef {{ key: string, values: Record<string, string> }} FreshRow The key of the fresh row
 *   and the value of each of its inputs (by control name).
 * @typedef {{
 *   typed: Record<string, string>,
 *   over: Record<string, Over>,
 *   focus: string | null,
 *   dropped: boolean,
 * }} KeptInput What the fresh row gets back; `dropped` is true when a typed value is lost.
 * @typedef {(name: string, value: string) => boolean} Carried True when a command of the row that
 *   waits for its answer or to go out sends this value for this input (`carriedBy`).
 * @typedef {{ home: number, away: number }} Pair
 * @typedef {{ type: string, score?: Pair, penalties?: Pair }} ResultCommand A command of a results
 *   row; a score or a shoot-out correction carries its values.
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
 * control with the same name. A typed value returns when the match is unchanged, or when a command
 * of the row that is on its way or waits carries it (`carried`): that command goes out with the
 * version the organiser saw, so the room refuses it after a change from another device. Any other
 * typed value of a changed match would be an entry for a state that no longer exists, so it is
 * dropped. A dropped value is lost only if the fresh row does not already show it: the organiser's
 * own save comes back as a change of the match, and the fresh row then holds exactly what was
 * typed. A typed value is one half of a score, so the whole score counts: if its partner input
 * shows another number than the old row showed or the organiser typed, the entry is lost even when
 * the typed half matches.
 *
 * @param {{ before: RowInput, fresh: FreshRow | null, carried?: Carried }} change `fresh` is null
 *   when the match has no row any more.
 * @returns {KeptInput}
 */
export function keepRowInput({ before, fresh, carried = () => false }) {
  const typed = Object.keys(before.typed);
  if (fresh === null) return { typed: {}, over: {}, focus: null, dropped: typed.length > 0 };
  const unchanged = fresh.key === before.key;
  const keep = Object.entries(before.typed)
    .filter(([name, value]) => unchanged || carried(name, value))
    .map(([name]) => name);
  const kept = pick(before.typed, keep);
  const expected = (/** @type {string} */ name) => before.typed[name] ?? before.shown[name];
  const after = (/** @type {string} */ name) => kept[name] ?? fresh.values[name];
  const differs = (/** @type {string} */ name) => scoreOf(after(name)) !== scoreOf(expected(name));
  const lost = (/** @type {string} */ name) =>
    !(name in fresh.values) ||
    (!(name in kept) && pairOf(name, Object.keys(before.shown)).some(differs));
  return {
    typed: kept,
    over: pick(before.over, keep),
    focus: before.focus,
    dropped: typed.some(lost),
  };
}

/**
 * The entries of `record` with these names.
 *
 * @template V
 * @param {Record<string, V>} record
 * @param {string[]} names
 * @returns {Record<string, V>}
 */
const pick = (record, names) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => names.includes(name)));

/**
 * The values a result command sends, by the name of the input that shows each.
 *
 * @param {ResultCommand} command
 * @returns {Record<string, number>}
 */
export function sentValuesOf(command) {
  /** @param {string} key @param {Pair} pair */
  const inputs = (key, { home, away }) => ({ [`${key}-home`]: home, [`${key}-away`]: away });
  if (command.type === "setScore" && command.score) return inputs("s", command.score);
  if (command.type === "setPenalties" && command.penalties) return inputs("p", command.penalties);
  return {};
}

/**
 * Whether the commands of a row that are on their way or wait send a value for an input: the
 * value that `keepRowInput` keeps in a changed match.
 *
 * @param {ResultCommand[][]} pending The command lists of the row (`createRowGuard().pending`).
 * @returns {Carried}
 */
export const carriedBy = (pending) => (name, value) =>
  pending.some((commands) =>
    commands.some((command) => sentValuesOf(command)[name] === scoreOf(value)),
  );

/**
 * What an input is after the organiser changed it: typed with what it replaces, or not typed.
 * Setting an input of an idle row back to the value it was drawn with ends the entry, as nothing
 * was changed. While a command of the row is on its way, the room's value is about to change, so a
 * value equal to the drawn one still counts as typed. An input that is already typed keeps what it
 * replaces: the organiser has not seen the room's value of that input since.
 *
 * @param {{ value: string, drawn: string, over: Over | null, idle: boolean, version: number }} input
 *   `drawn` is the value the input was drawn with, `version` the version of the state the row shows.
 * @returns {Over | null}
 */
export function afterInput({ value, drawn, over, idle, version }) {
  if (idle && value === drawn) return null;
  return over ?? { value: drawn, version };
}

/**
 * The typed values of a row after the room took one of its commands. A typed value that the
 * command sent is saved and ends. The values of a checked answer (`planSend`: the room checked
 * every command of the run) are what the room holds after the organiser's own save, with no change
 * from another device in between, so each other typed value now replaces them. Without a checked
 * answer, what a typed value replaces stays as it was.
 *
 * @param {{
 *   typed: Record<string, string>,
 *   over: Record<string, Over>,
 *   command: ResultCommand,
 *   answer: { values: Record<string, string>, version: number } | null,
 * }} saved
 * @returns {{ typed: Record<string, string>, over: Record<string, Over> }}
 */
export function afterSave({ typed, over, command, answer }) {
  const sent = sentValuesOf(command);
  const keep = Object.keys(typed).filter((name) => sent[name] !== scoreOf(typed[name]));
  const replaced = (/** @type {string} */ name) => {
    const old = /** @type {Over} */ (over[name]);
    if (!answer || old.version >= answer.version || !(name in answer.values)) return old;
    return { value: /** @type {string} */ (answer.values[name]), version: answer.version };
  };
  return {
    typed: pick(typed, keep),
    over: Object.fromEntries(keep.map((name) => [name, replaced(name)])),
  };
}

/**
 * The version the next command of a row goes with: the version of the state the row was drawn
 * with, or an older one when a typed value hides a change of the room's value under it. The
 * organiser never saw a change after that version, so the room must refuse the command and show
 * the conflict notice once.
 *
 * @param {{ over: Record<string, Over>, state: Record<string, string>, version: number }} row
 *   `state` holds the value of each input in the newest state the page holds, `version` is the
 *   version of the state the row was drawn with.
 */
export function seenVersion({ over, state, version }) {
  const hidden = Object.entries(over)
    .filter(([name, { value }]) => scoreOf(state[name]) !== scoreOf(value))
    .map(([, old]) => old.version);
  return Math.min(version, ...hidden);
}

/**
 * What each typed value replaces after the page showed the conflict notice: the state the page now
 * holds. The organiser was told to check the entry, so a retap may replace that state.
 *
 * @param {{ typed: Record<string, string>, state: Record<string, string>, version: number }} row
 * @returns {Record<string, Over>}
 */
export const overAfterConflict = ({ typed, state, version }) =>
  Object.fromEntries(
    Object.keys(typed).map((name) => [name, { value: state[name] ?? "", version }]),
  );

/**
 * The value each input of a results row shows for a match, by control name: the score and the
 * shoot-out, 0 for a value the match does not have yet.
 *
 * @param {{ score: { home: number, away: number } | null, penalties: { home: number, away: number } | null }} match
 * @returns {Record<string, string>}
 */
export const inputValuesOf = ({ score, penalties }) => ({
  "s-home": String(score?.home ?? 0),
  "s-away": String(score?.away ?? 0),
  "p-home": String(penalties?.home ?? 0),
  "p-away": String(penalties?.away ?? 0),
});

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
