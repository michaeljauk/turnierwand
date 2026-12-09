import { describe, expect, it } from "vitest";
import { freshRowOf, markTyped, readRowInput, writeRowInput } from "../public/js/detail/row-dom.js";
import {
  afterInput,
  afterSave,
  carriedBy,
  inputValuesOf,
  keepRowInput,
  lostInputNotice,
  overAfterConflict,
  resultKey,
  seenVersion,
  sentValuesOf,
} from "../public/js/detail/row-input.js";
import { FakeNode } from "./helpers/fake-dom";

const asRow = (node: FakeNode) => node as never;

/** A results row as the page draws it: one input per name, showing its value. */
function rowOf(key: string, values: Record<string, string>) {
  const row = new FakeNode("tr");
  row.setAttribute("data-key", key);
  for (const [name, value] of Object.entries(values)) {
    const input = new FakeNode("input");
    input.setAttribute("name", name);
    input.setAttribute("value", value);
    row.append(input);
  }
  return row;
}

const inputOf = (row: FakeNode, name: string) => {
  const input = row.querySelector(`input[name="${name}"]`);
  if (!input) throw new Error(`no input ${name}`);
  return input;
};

/** The version of the state a test row shows. */
const DRAWN_AT = 10;

/**
 * What the organiser did in a drawn row, read the way the page reads it: typed values with what
 * each replaces (the drawn value), focus. A typed input is marked as the page's input handler
 * marks it.
 */
function rowBefore(options: {
  shown: Record<string, string>;
  typed?: Record<string, string>;
  focus?: string;
  key?: string;
}) {
  const row = rowOf(options.key ?? "k", options.shown);
  for (const [name, value] of Object.entries(options.typed ?? {})) {
    const input = inputOf(row, name);
    input.value = value;
    markTyped(input as never, { value: input.defaultValue, version: DRAWN_AT });
  }
  const active = options.focus ? inputOf(row, options.focus) : null;
  return readRowInput(asRow(row), active as never);
}

/** What each typed input of a test row replaces: its drawn value at `DRAWN_AT`. */
const overOf = (shown: Record<string, string>, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, { value: shown[name], version: DRAWN_AT }]));

/** The fresh row after the redraw, read the way the page reads it. */
const shows = (key: string, values: Record<string, string>) =>
  freshRowOf(asRow(rowOf(key, values)));

type RowInput = ReturnType<typeof rowBefore>;

const match = {
  status: "live",
  score: { home: 1, away: 0 },
  penalties: null,
  home: { kind: "team", teamId: "t1" },
  away: { kind: "team", teamId: "t2" },
};

const oneToZero = { "s-home": "1", "s-away": "0" };
const typedHome = rowBefore({ shown: oneToZero, typed: { "s-home": "3" }, focus: "s-home" });
const focusOnly = rowBefore({ shown: oneToZero, focus: "s-away" });

describe("resultKey", () => {
  it("is equal for equal matches and differs when the score, the status or a team changes", () => {
    expect(resultKey({ ...match })).toBe(resultKey(match));
    expect(resultKey({ ...match, score: { home: 1, away: 1 } })).not.toBe(resultKey(match));
    expect(resultKey({ ...match, status: "final" })).not.toBe(resultKey(match));
    expect(resultKey({ ...match, away: { kind: "team", teamId: "t3" } })).not.toBe(
      resultKey(match),
    );
    expect(resultKey({ ...match, penalties: { home: 1, away: 0 } })).not.toBe(resultKey(match));
  });
});

describe("the row as the page reads it", () => {
  it("records what the inputs showed when the row was drawn, what was typed and what it replaces", () => {
    expect(typedHome).toEqual({
      key: "k",
      shown: oneToZero,
      typed: { "s-home": "3" },
      over: { "s-home": { value: "1", version: DRAWN_AT } },
      focus: "s-home",
    });
  });

  it("records an input that the organiser typed back to the drawn value as typed", () => {
    expect(rowBefore({ shown: oneToZero, typed: { "s-home": "1" } }).typed).toEqual({
      "s-home": "1",
    });
  });

  it("records no typed value for an input whose value differs from its drawn value without an input", () => {
    // A redraw can leave an input with another value than its value attribute; it is no entry.
    const row = rowOf("k", oneToZero);
    inputOf(row, "s-home").value = "3";
    expect(readRowInput(asRow(row), null).typed).toEqual({});
  });

  it("reads a fresh row as the key and the value of each input", () => {
    expect(shows("other", oneToZero)).toEqual({ key: "other", values: oneToZero });
  });

  it("gives a fresh row the kept typed values with what they replace, and no other entry", () => {
    const row = rowOf("fresh", { "s-home": "1", "s-away": "1" });
    const over = { "s-home": { value: "1", version: 9 } };
    writeRowInput(asRow(row), { typed: { "s-home": "3" }, over, focus: null });
    expect(readRowInput(asRow(row), null)).toEqual({
      key: "fresh",
      shown: { "s-home": "1", "s-away": "1" },
      typed: { "s-home": "3" },
      over,
      focus: null,
    });
    expect(freshRowOf(asRow(row)).values).toEqual({ "s-home": "3", "s-away": "1" });
  });

  it("ends the entries that are not kept, and leaves what their inputs show", () => {
    const row = rowOf("k", oneToZero);
    const away = inputOf(row, "s-away");
    away.value = "4";
    markTyped(away as never, { value: "0", version: 9 });
    const over = { "s-home": { value: "1", version: 9 } };
    writeRowInput(asRow(row), { typed: { "s-home": "3" }, over, focus: null });
    expect(readRowInput(asRow(row), null)).toMatchObject({ typed: { "s-home": "3" }, over });
    expect(freshRowOf(asRow(row)).values).toEqual({ "s-home": "3", "s-away": "4" });
  });
});

describe("keepRowInput", () => {
  const homeOver = overOf(oneToZero, ["s-home"]);

  it("carries typed values, what they replace and focus into a match that did not change", () => {
    expect(keepRowInput({ before: typedHome, fresh: shows("k", { "s-home": "0" }) })).toEqual({
      typed: { "s-home": "3" },
      over: homeOver,
      focus: "s-home",
      dropped: false,
    });
  });

  it("drops typed values of a changed match, keeps the focus and reports the drop", () => {
    const fresh = shows("other", { "s-home": "2", "s-away": "0" });
    expect(keepRowInput({ before: typedHome, fresh })).toEqual({
      typed: {},
      over: {},
      focus: "s-home",
      dropped: true,
    });
  });

  it("reports no drop when the changed match already shows what was typed", () => {
    const fresh = shows("other", { "s-home": "3", "s-away": "0" });
    expect(keepRowInput({ before: typedHome, fresh })).toEqual({
      typed: {},
      over: {},
      focus: "s-home",
      dropped: false,
    });
  });

  describe("a typed value that a command of the row sends", () => {
    const sends = (home: number, away: number) =>
      carriedBy([[{ type: "setScore", score: { home, away } }]]);

    it("stays typed in a changed match, with what it replaces, and is no drop", () => {
      const fresh = shows("other", { "s-home": "2", "s-away": "1" });
      expect(keepRowInput({ before: typedHome, fresh, carried: sends(3, 0) })).toEqual({
        typed: { "s-home": "3" },
        over: homeOver,
        focus: "s-home",
        dropped: false,
      });
    });

    it("keeps only the typed value that the command sends", () => {
      const both = rowBefore({ shown: oneToZero, typed: { "s-home": "3", "s-away": "2" } });
      const fresh = shows("other", { "s-home": "1", "s-away": "1" });
      expect(keepRowInput({ before: both, fresh, carried: sends(3, 0) })).toMatchObject({
        typed: { "s-home": "3" },
        dropped: true,
      });
    });

    it("lets the dropped partner of a kept value count as lost only when the fresh row differs", () => {
      const both = rowBefore({ shown: oneToZero, typed: { "s-home": "3", "s-away": "2" } });
      const fresh = shows("other", { "s-home": "1", "s-away": "2" });
      expect(keepRowInput({ before: both, fresh, carried: sends(3, 0) })).toMatchObject({
        typed: { "s-home": "3" },
        dropped: false,
      });
    });
  });

  it("reports a drop when the field of a typed value is gone, also in an unchanged match", () => {
    const level = { "s-home": "1", "s-away": "1" };
    const penalty = rowBefore({
      shown: { ...level, "p-home": "0", "p-away": "0" },
      typed: { "p-home": "4" },
    });
    expect(keepRowInput({ before: penalty, fresh: shows("k", level) }).dropped).toBe(true);
    expect(
      keepRowInput({
        before: penalty,
        fresh: shows("k", { ...level, "p-home": "0", "p-away": "0" }),
      }).dropped,
    ).toBe(false);
  });

  describe("a typed half of a score in a changed match", () => {
    const typedTwo = rowBefore({ shown: oneToZero, typed: { "s-home": "2" } });
    const dropped = (values: Record<string, string>, before: RowInput = typedTwo) =>
      keepRowInput({ before, fresh: shows("other", values) }).dropped;

    it("is lost when the partner input changed and the typed half happens to match", () => {
      expect(dropped({ "s-home": "2", "s-away": "1" })).toBe(true);
    });

    it("is lost when the partner input is unchanged and the typed half differs", () => {
      expect(dropped({ "s-home": "1", "s-away": "0" })).toBe(true);
      expect(dropped({ "s-home": "5", "s-away": "0" })).toBe(true);
    });

    it("is lost when the partner input was typed too and the fresh row shows another number", () => {
      const both = rowBefore({ shown: oneToZero, typed: { "s-home": "2", "s-away": "1" } });
      expect(dropped({ "s-home": "2", "s-away": "3" }, both)).toBe(true);
      expect(dropped({ "s-home": "2", "s-away": "1" }, both)).toBe(false);
    });

    it("is lost when the fresh row has no score inputs any more", () => {
      expect(dropped({})).toBe(true);
    });

    it("is kept as shown when the fresh row holds the typed half and the old partner (own save)", () => {
      expect(dropped({ "s-home": "2", "s-away": "0" })).toBe(false);
    });

    it("compares numbers, so that a typed 03 and an echoed 3 are the same value", () => {
      const zeroThree = rowBefore({ shown: oneToZero, typed: { "s-home": "03" } });
      expect(dropped({ "s-home": "3", "s-away": "0" }, zeroThree)).toBe(false);
    });

    it("compares a cleared field as the 0 that a save sends for it", () => {
      const cleared = rowBefore({
        shown: { "s-home": "1", "s-away": "1" },
        typed: { "s-away": "" },
      });
      expect(dropped({ "s-home": "1", "s-away": "0" }, cleared)).toBe(false);
      expect(dropped({ "s-home": "1", "s-away": "2" }, cleared)).toBe(true);
    });

    it("is lost when the score inputs of a cleared field are gone", () => {
      const cleared = rowBefore({
        shown: { "s-home": "1", "s-away": "0" },
        typed: { "s-away": "" },
      });
      expect(dropped({}, cleared)).toBe(true);
    });

    it("judges a shoot-out pair on its own, not on the score pair", () => {
      const shootout = rowBefore({
        shown: { "s-home": "1", "s-away": "1", "p-home": "0", "p-away": "0" },
        typed: { "p-home": "4" },
      });
      const same = { "s-home": "1", "s-away": "1", "p-home": "4", "p-away": "0" };
      expect(dropped(same, shootout)).toBe(false);
      expect(dropped({ ...same, "p-away": "3" }, shootout)).toBe(true);
      expect(dropped({ ...same, "s-home": "2", "s-away": "2" }, shootout)).toBe(false);
    });
  });

  it("reports no drop for a changed match when nothing was typed", () => {
    expect(keepRowInput({ before: focusOnly, fresh: shows("other", {}) })).toEqual({
      typed: {},
      over: {},
      focus: "s-away",
      dropped: false,
    });
  });

  it("drops everything when the match has no row any more, and reports typed values", () => {
    expect(keepRowInput({ before: typedHome, fresh: null })).toEqual({
      typed: {},
      over: {},
      focus: null,
      dropped: true,
    });
    expect(keepRowInput({ before: focusOnly, fresh: null }).dropped).toBe(false);
  });
});

describe("sentValuesOf and carriedBy", () => {
  it("names the values a score or a shoot-out sends by their inputs, and none for other commands", () => {
    expect(sentValuesOf({ type: "setScore", score: { home: 3, away: 1 } })).toEqual({
      "s-home": 3,
      "s-away": 1,
    });
    expect(sentValuesOf({ type: "setPenalties", penalties: { home: 4, away: 2 } })).toEqual({
      "p-home": 4,
      "p-away": 2,
    });
    expect(sentValuesOf({ type: "finishMatch" })).toEqual({});
  });

  it("finds a value in any waiting command list, as a number", () => {
    const carried = carriedBy([
      [{ type: "setScore", score: { home: 2, away: 1 } }, { type: "finishMatch" }],
      [{ type: "setScore", score: { home: 3, away: 1 } }],
    ]);
    expect(carried("s-home", "2")).toBe(true);
    expect(carried("s-home", "03")).toBe(true);
    expect(carried("s-home", "4")).toBe(false);
    expect(carried("p-home", "2")).toBe(false);
    expect(carriedBy([])("s-home", "2")).toBe(false);
  });
});

describe("afterInput", () => {
  const input = { value: "3", drawn: "1", over: null, idle: true, version: 12 };

  it("makes an input typed with its drawn value and the version of the row", () => {
    expect(afterInput(input)).toEqual({ value: "1", version: 12 });
  });

  it("keeps what an input replaces when the organiser types in it again", () => {
    const over = { value: "0", version: 9 };
    expect(afterInput({ ...input, value: "4", over })).toBe(over);
  });

  it("ends the entry when the organiser types an idle row's value back to the drawn one", () => {
    expect(afterInput({ ...input, value: "1", over: { value: "1", version: 12 } })).toBeNull();
    expect(afterInput({ ...input, value: "1" })).toBeNull();
  });

  it("keeps a value equal to the drawn one typed while a command of the row is on its way", () => {
    expect(afterInput({ ...input, value: "1", idle: false })).toEqual({ value: "1", version: 12 });
  });

  it("compares the text, so a cleared field over a drawn 0 stays an entry", () => {
    expect(afterInput({ ...input, value: "", drawn: "0" })).toEqual({ value: "0", version: 12 });
  });
});

describe("afterSave", () => {
  const typed = { "s-home": "3", "s-away": "1" };
  const over = {
    "s-home": { value: "0", version: 9 },
    "s-away": { value: "0", version: 9 },
  };
  const score = (home: number, away: number) => ({ type: "setScore", score: { home, away } });

  it("ends the typed values the command sent and keeps the others", () => {
    expect(afterSave({ typed, over, command: score(2, 1), answer: null })).toEqual({
      typed: { "s-home": "3" },
      over: { "s-home": over["s-home"] },
    });
  });

  it("compares numbers, so a typed 03 ends with a sent 3", () => {
    const saved = afterSave({
      typed: { "s-home": "03" },
      over,
      command: score(3, 0),
      answer: null,
    });
    expect(saved.typed).toEqual({});
  });

  it("lets a kept value replace the values of a checked answer newer than what it replaced", () => {
    const answer = { values: { "s-home": "2", "s-away": "1" }, version: 10 };
    expect(afterSave({ typed, over, command: score(2, 1), answer })).toEqual({
      typed: { "s-home": "3" },
      over: { "s-home": { value: "2", version: 10 } },
    });
  });

  it("keeps what a value replaces when it was typed on a state newer than the answer", () => {
    const newer = { "s-home": { value: "2", version: 11 }, "s-away": over["s-away"] };
    const answer = { values: { "s-home": "2", "s-away": "1" }, version: 10 };
    expect(afterSave({ typed, over: newer, command: score(2, 1), answer }).over).toEqual({
      "s-home": newer["s-home"],
    });
  });

  it("ends nothing for a command that sends no value", () => {
    expect(afterSave({ typed, over, command: { type: "finishMatch" }, answer: null })).toEqual({
      typed,
      over,
    });
  });
});

describe("seenVersion", () => {
  const state = { "s-home": "2", "s-away": "1" };

  it("is the version of the page's state when every typed value replaces the room's value", () => {
    const over = { "s-home": { value: "2", version: 9 } };
    expect(seenVersion({ over, state, version: 12 })).toBe(12);
    expect(seenVersion({ over: {}, state, version: 12 })).toBe(12);
  });

  it("is the oldest version of a typed value whose room value changed under it", () => {
    const over = {
      "s-home": { value: "1", version: 9 },
      "s-away": { value: "0", version: 7 },
    };
    expect(seenVersion({ over, state, version: 12 })).toBe(7);
  });

  it("compares numbers, so 01 over a room value of 1 hides no change", () => {
    expect(
      seenVersion({ over: { "s-away": { value: "01", version: 7 } }, state, version: 12 }),
    ).toBe(12);
  });
});

describe("overAfterConflict", () => {
  it("lets each typed value replace the state the page holds after the conflict", () => {
    expect(
      overAfterConflict({
        typed: { "s-home": "3" },
        state: { "s-home": "2", "s-away": "2" },
        version: 14,
      }),
    ).toEqual({ "s-home": { value: "2", version: 14 } });
  });
});

describe("inputValuesOf", () => {
  it("names the value of each input of a row, 0 for a value the match does not have", () => {
    expect(inputValuesOf({ score: { home: 2, away: 1 }, penalties: null })).toEqual({
      "s-home": "2",
      "s-away": "1",
      "p-home": "0",
      "p-away": "0",
    });
  });
});

describe("lostInputNotice", () => {
  const texts = { one: "Match {numbers} changed.", many: "Matches {numbers} changed." };

  it("uses the singular text for one match", () => {
    expect(lostInputNotice({ numbers: [3], locale: "en", texts })).toBe("Match 3 changed.");
  });

  it("uses the plural text and a list in the page language for several matches", () => {
    expect(lostInputNotice({ numbers: [3, 5], locale: "en", texts })).toBe(
      "Matches 3 and 5 changed.",
    );
    expect(lostInputNotice({ numbers: [3, 4, 5], locale: "de", texts })).toBe(
      "Matches 3, 4 und 5 changed.",
    );
  });
});
