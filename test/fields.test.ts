import { describe, expect, it } from "vitest";
import {
  fieldFree,
  fieldLabel,
  fieldNounOf,
  fieldShort,
  fieldsWord,
  fieldWord,
  hasSeveralFields,
  matchTexts,
  matchVocabularyOf,
  nounSlots,
  planFields,
} from "../public/js/fields.js";
import { messagesFor } from "../src/i18n";

/** The rules of the playing areas that every page shares. */

describe("word of a snapshot", () => {
  it("is the word the tournament chose", () => {
    for (const fieldNoun of ["field", "table", "court"]) {
      expect(fieldNounOf({ tournament: { fieldNoun } })).toBe(fieldNoun);
    }
  });

  it("is field for a snapshot of an older server, which has no word", () => {
    expect(fieldNounOf({ tournament: {} })).toBe("field");
    expect(fieldNounOf({})).toBe("field");
    expect(fieldNounOf(null)).toBe("field");
  });

  it("is field for a word this page does not know", () => {
    expect(fieldNounOf({ tournament: { fieldNoun: "hall" } })).toBe("field");
  });
});

/** What each word reads like, per language: label, plural label, short, and inside a sentence. */
const WORDS = {
  de: {
    field: ["Feld", "Felder", "F", "Feld", "Felder"],
    table: ["Tisch", "Tische", "T", "Tisch", "Tische"],
    court: ["Platz", "Plätze", "P", "Platz", "Plätze"],
  },
  en: {
    field: ["Field", "Fields", "F", "field", "fields"],
    table: ["Table", "Tables", "T", "table", "tables"],
    court: ["Court", "Courts", "C", "court", "courts"],
  },
} as const;

describe("wording of a playing area", () => {
  for (const locale of ["de", "en"] as const) {
    const t = messagesFor(locale).ui;
    for (const [noun, [one, many, short, textOne, textMany]] of Object.entries(WORDS[locale])) {
      it(`names ${noun} in ${locale} for 1, 2 and 4 of them`, () => {
        for (const n of [1, 2, 4]) {
          expect(fieldLabel(t, noun, n)).toBe(`${one} ${n}`);
          expect(fieldShort(t, noun, n)).toBe(`${short}${n}`);
        }
        expect(fieldWord(t, noun)).toBe(one);
        expect(fieldsWord(t, noun)).toBe(many);
        expect(nounSlots(t, noun)).toEqual({ noun: textOne, nouns: textMany });
      });
    }
  }

  it("uses the field words for a word it does not know", () => {
    const t = messagesFor("de").ui;
    expect(fieldLabel(t, "hall", 2)).toBe("Feld 2");
    expect(fieldShort(t, "hall", 2)).toBe("F2");
    expect(fieldsWord(t, "hall")).toBe("Felder");
  });
});

describe("several fields", () => {
  it("is true only when the matches use more than one field", () => {
    expect(hasSeveralFields([{ field: 1 }, { field: 1 }])).toBe(false);
    expect(hasSeveralFields([{ field: 1 }, { field: 2 }])).toBe(true);
    expect(hasSeveralFields([])).toBe(false);
  });

  it("is false for 1 and true for 2 and 4 playing areas, whatever they are called", () => {
    const plan = (count: number) =>
      Array.from({ length: count * 2 }, (_, i) => ({ field: (i % count) + 1 }));
    expect([1, 2, 4].map((count) => hasSeveralFields(plan(count)))).toEqual([false, true, true]);
  });
});

describe("fields of the plan", () => {
  it("lists every field that has a match, once and in order", () => {
    expect(
      planFields({ matches: [{ field: 3 }, { field: 1 }, { field: 3 }, { field: 2 }] }),
    ).toEqual([1, 2, 3]);
    expect(planFields({ matches: [] })).toEqual([]);
  });
});

describe("a free field", () => {
  const matches = [
    { field: 1, status: "live" },
    { field: 1, status: "scheduled" },
    { field: 2, status: "final" },
    { field: 2, status: "scheduled" },
  ];

  it("is a field where no match is running", () => {
    expect(fieldFree(matches, 2)).toBe(true);
    expect(fieldFree(matches, 3)).toBe(true);
  });

  it("is not a field with a running match", () => {
    expect(fieldFree(matches, 1)).toBe(false);
  });
});

describe("match vocabulary of a playing-area word", () => {
  it("is football for a field", () => {
    expect(matchVocabularyOf("field")).toBe("football");
  });

  it("is neutral for a table and for a court", () => {
    expect(matchVocabularyOf("table")).toBe("neutral");
    expect(matchVocabularyOf("court")).toBe("neutral");
  });

  it("is football for no word and for a word this page does not know", () => {
    expect(matchVocabularyOf(undefined)).toBe("football");
    expect(matchVocabularyOf(null)).toBe("football");
    expect(matchVocabularyOf("hall")).toBe("football");
  });
});

describe("catalog with the match texts of a word", () => {
  for (const locale of ["de", "en"] as const) {
    const ui = messagesFor(locale).ui;

    it(`gives the ${locale} catalog itself for a field, no word and an unknown word`, () => {
      for (const noun of ["field", undefined, "hall"]) expect(matchTexts(ui, noun)).toBe(ui);
    });

    it(`replaces the ${locale} match texts for a table and a court, and nothing else`, () => {
      for (const noun of ["table", "court"]) {
        const texts = matchTexts(ui, noun);
        expect(texts.helper.finish).toBe(ui.neutralMatch.helper.finish);
        expect(texts.helper.finish).not.toBe(ui.helper.finish);
        expect(texts.helper.plus).toBe(ui.helper.plus);
        expect(texts.common.errorGeneric).toBe(ui.common.errorGeneric);
        expect(texts.fieldNouns).toBe(ui.fieldNouns);
      }
    });

    it(`leaves the ${locale} football catalog as it was after it built a neutral one`, () => {
      const before = JSON.stringify(ui);
      matchTexts(ui, "table");
      expect(JSON.stringify(ui)).toBe(before);
    });

    it(`builds the neutral ${locale} catalog once`, () => {
      expect(matchTexts(ui, "table")).toBe(matchTexts(ui, "court"));
    });
  }

  it("reads points, start and end in German for a table", () => {
    const texts = matchTexts(messagesFor("de").ui, "table");
    expect([texts.helper.goalHome, texts.helper.start, texts.helper.finish]).toEqual([
      "Punkt Heim",
      "Start",
      "Schluss",
    ]);
    expect(texts.helper.penalties).toBe("Entscheidung");
    expect(texts.plan.goals).toBe("Punkte");
  });

  it("reads points and point difference in English for a table", () => {
    const texts = matchTexts(messagesFor("en").ui, "table");
    expect(texts.plan.goals).toBe("Points");
    expect(texts.criteria.goalDifference).toBe("Point difference");
  });

  it("keeps a text that is no match text in the neutral catalog, also deep in a tree", () => {
    for (const locale of ["de", "en"] as const) {
      const ui = messagesFor(locale).ui;
      const neutral = matchTexts(ui, "table");
      // A sentence next to the six match sentences of the audit log, and one of the same tree.
      expect(neutral.audit.sentences.create).toBe(ui.audit.sentences.create);
      expect(neutral.audit.sentences.goal).toBe(ui.neutralMatch.audit.sentences.goal);
      expect(neutral.audit.sentences.goal).not.toBe(ui.audit.sentences.goal);
      expect(neutral.audit.line).toBe(ui.audit.line);
    }
  });

  it("is a catalog without neutral texts for a stub that has none", () => {
    const stub = { helper: { finish: "Abpfiff" } };
    expect(matchTexts(stub, "table")).toBe(stub);
  });
});
