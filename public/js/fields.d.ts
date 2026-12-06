// Types of fields.js for the server and the tests.

/** The words a tournament can choose for its playing areas. */
export const FIELD_NOUNS: readonly ["field", "table", "court"];
export type FieldNoun = (typeof FIELD_NOUNS)[number];

/** The word of a tournament that chose none. */
export const DEFAULT_FIELD_NOUN: "field";

/** The word of a snapshot; "field" when it has none or an unknown one. */
export function fieldNounOf(
  snapshot: { tournament?: { fieldNoun?: string } } | null | undefined,
): FieldNoun;

/** The words of one noun in a catalog: labels ("Table"), short ("T") and in a sentence ("table"). */
export interface NounWords {
  one: string;
  many: string;
  short: string;
  textOne: string;
  textMany: string;
}

/** The catalog texts the wording needs: `common.field`, `plan.fieldShort` and the noun table. */
export interface FieldTexts {
  common: { field: string };
  plan: { fieldShort: string };
  fieldNouns: Record<FieldNoun, NounWords>;
}

/** "Tisch 3": the name of one playing area. */
export function fieldLabel(t: FieldTexts, noun: string, n: number): string;

/** "T3": the short name of one playing area. */
export function fieldShort(t: FieldTexts, noun: string, n: number): string;

/** "Tisch": the word as a label. */
export function fieldWord(t: FieldTexts, noun: string): string;

/** "Tische": the plural as a label. */
export function fieldsWord(t: FieldTexts, noun: string): string;

/** The words a tournament uses for its matches: football for a field, neutral otherwise. */
export type MatchVocabulary = "football" | "neutral";

/** The match vocabulary of a playing-area word; football for no word or an unknown one. */
export function matchVocabularyOf(noun: unknown): MatchVocabulary;

/** The catalog with the match texts of the vocabulary of `noun`; football gives `t` itself. */
export function matchTexts<T extends object>(t: T & { neutralMatch?: object }, noun: unknown): T;

/** The `{noun}` and `{nouns}` slot values of a sentence. */
export function nounSlots(t: FieldTexts, noun: string): { noun: string; nouns: string };

/** True when the matches use more than one field. */
export function hasSeveralFields(matches: readonly { field: unknown }[]): boolean;

/** The fields of the plan, in order. */
export function planFields(snapshot: { matches: readonly { field: number }[] }): number[];

/** True when no match runs on the field. */
export function fieldFree(
  matches: readonly { field: number; status: string }[],
  field: number,
): boolean;
