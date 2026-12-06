// The playing areas of a tournament: what they are called and when a page names them. A
// tournament calls them fields, tables or courts (`tournament.fieldNoun`). Every page takes the
// word and the rules from here, and the room imports the list of words, so the pages, the room
// and the API agree. Pure: no page, no DOM.

/** The words a tournament can choose for its playing areas. */
export const FIELD_NOUNS = Object.freeze(/** @type {const} */ (["field", "table", "court"]));

/** The word of a tournament that chose none: older rooms and older snapshots. */
export const DEFAULT_FIELD_NOUN = "field";

/**
 * A known word, or the default for anything else.
 *
 * @param {unknown} noun
 * @returns {"field" | "table" | "court"}
 */
const knownNoun = (noun) => FIELD_NOUNS.find((known) => known === noun) ?? DEFAULT_FIELD_NOUN;

/**
 * The word of a snapshot. A snapshot of an older server has no `fieldNoun` and reads "field", and
 * so does a word this page does not know.
 *
 * @param {{ tournament?: { fieldNoun?: string } } | null | undefined} snapshot
 */
export const fieldNounOf = (snapshot) => knownNoun(snapshot?.tournament?.fieldNoun);

/**
 * Fills the `{name}` slots of a catalog text. core.js has the page version (`fmt`); this module
 * stays free of the page, because the server imports it.
 *
 * @param {string} template
 * @param {Record<string, string | number>} values
 */
const fillSlots = (template, values) =>
  template.replace(/\{(\w+)\}/g, (slot, name) => String(values[name] ?? slot));

/** The catalog words of a noun (`ui.fieldNouns`). */
const wordsOf = (t, noun) => t.fieldNouns[knownNoun(noun)];

/** "Tisch 3": the name of one playing area. */
export const fieldLabel = (t, noun, n) =>
  fillSlots(t.common.field, { word: wordsOf(t, noun).one, n });

/** "T3": the short name of one playing area, for the TV ticker and the TV plan. */
export const fieldShort = (t, noun, n) =>
  fillSlots(t.plan.fieldShort, { short: wordsOf(t, noun).short, n });

/** "Tisch": the word as a label, e.g. the head of a column. */
export const fieldWord = (t, noun) => wordsOf(t, noun).one;

/** "Tische": the plural as a label, e.g. of the number input. */
export const fieldsWord = (t, noun) => wordsOf(t, noun).many;

/**
 * The words a tournament uses for its matches. A field is football: goals, kick-off, final whistle,
 * a shoot-out. A table or a court is a game of its own: points, start, end, a decider.
 *
 * @typedef {"football" | "neutral"} MatchVocabulary
 */

/**
 * The one rule that maps the word of a playing area to the match words: "field" and every word
 * this page does not know read football, "table" and "court" read neutral.
 *
 * @param {unknown} noun
 * @returns {MatchVocabulary}
 */
export const matchVocabularyOf = (noun) => (knownNoun(noun) === "field" ? "football" : "neutral");

/**
 * The catalog with the texts of a vocabulary (`ui.neutralMatch` holds the neutral ones, at the
 * same key paths as the football texts they replace). Football returns the catalog itself.
 * Memoised per catalog, so a page that asks on every render gets the same object back.
 *
 * @template {object} T
 * @param {T & { neutralMatch?: object }} t
 * @param {unknown} noun
 * @returns {T}
 */
export function matchTexts(t, noun) {
  if (matchVocabularyOf(noun) === "football" || !t.neutralMatch) return t;
  let texts = neutralTexts.get(t);
  if (!texts) {
    texts = overlay(t, t.neutralMatch);
    neutralTexts.set(t, texts);
  }
  return texts;
}

/** The neutral catalog of each football catalog that was asked for one. */
const neutralTexts = new WeakMap();

/** A copy of `base` with the texts of `texts` at their key paths. */
function overlay(base, texts) {
  const copy = { ...base };
  for (const [key, text] of Object.entries(texts)) {
    copy[key] = typeof text === "string" ? text : overlay(base[key], text);
  }
  return copy;
}

/**
 * The values of the `{noun}` and `{nouns}` slots of a sentence: the words as they read inside a
 * sentence ("one link per table"). German nouns keep their capital letter, English ones do not.
 */
export function nounSlots(t, noun) {
  const words = wordsOf(t, noun);
  return { noun: words.textOne, nouns: words.textMany };
}

/**
 * True when the matches use more than one field. Judged on all matches of the tournament, so the
 * labels do not come and go with a filter. This is the one rule for every field label: the chip,
 * the field in a match line, the field column, the ticker prefix and the lane headings of the TV.
 * A tournament whose second field has no match yet counts as one field.
 *
 * @param {{ field: number }[]} matches
 */
export const hasSeveralFields = (matches) => new Set(matches.map((m) => m.field)).size > 1;

/**
 * The fields of the plan, in order.
 *
 * @param {{ matches: { field: number }[] }} snapshot
 * @returns {number[]}
 */
export function planFields(snapshot) {
  return [...new Set(snapshot.matches.map((m) => m.field))].sort((a, b) => a - b);
}

/**
 * True when no match runs on the field. One field plays one match at a time, so only a free field
 * offers Anpfiff, on the helper page and in the organiser overview.
 *
 * @param {{ field: number, status: string }[]} matches
 * @param {number} field
 * @returns {boolean}
 */
export function fieldFree(matches, field) {
  return !matches.some((m) => m.field === field && m.status === "live");
}
