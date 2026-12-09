import { describe, expect, it } from "vitest";
import { freshRowOf, readRowInput, writeRowInput } from "../public/js/detail/row-dom.js";
import {
  inputValuesOf,
  keepRowInput,
  keptForRetry,
  lostInputNotice,
  resultKey,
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

/** What the organiser did in a drawn row, read the way the page reads it: typed values, focus. */
function rowBefore(options: {
  shown: Record<string, string>;
  typed?: Record<string, string>;
  focus?: string;
  key?: string;
}) {
  const row = rowOf(options.key ?? "k", options.shown);
  for (const [name, value] of Object.entries(options.typed ?? {})) inputOf(row, name).value = value;
  const active = options.focus ? inputOf(row, options.focus) : null;
  return readRowInput(asRow(row), active as never);
}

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
  it("records what the inputs showed when the row was drawn, apart from what was typed", () => {
    expect(typedHome).toEqual({
      key: "k",
      shown: oneToZero,
      typed: { "s-home": "3" },
      focus: "s-home",
    });
  });

  it("records no typed value for an input that shows what it was drawn with", () => {
    expect(rowBefore({ shown: oneToZero, typed: { "s-home": "1" } }).typed).toEqual({});
  });

  it("reads a fresh row as the key and the value of each input", () => {
    expect(shows("other", oneToZero)).toEqual({ key: "other", values: oneToZero });
  });

  it("reads only the typed values as typed after a redraw that kept the drawn values", () => {
    // A helper's goal drew 1:1 while commands waited; the row keeps 1:0 and the typed 3.
    const row = rowOf("fresh", { "s-home": "1", "s-away": "1" });
    writeRowInput(asRow(row), { typed: { "s-home": "3" }, shown: oneToZero, focus: null });
    expect(readRowInput(asRow(row), null)).toEqual({
      key: "fresh",
      shown: oneToZero,
      typed: { "s-home": "3" },
      focus: null,
    });
    expect(freshRowOf(asRow(row)).values).toEqual({ "s-home": "3", "s-away": "0" });
  });

  it("leaves the drawn values of a row alone without shown values", () => {
    const row = rowOf("fresh", { "s-home": "1", "s-away": "1" });
    writeRowInput(asRow(row), { typed: { "s-home": "3" }, focus: null });
    expect(readRowInput(asRow(row), null).typed).toEqual({ "s-home": "3" });
    expect(freshRowOf(asRow(row)).values).toEqual({ "s-home": "3", "s-away": "1" });
  });
});

describe("keepRowInput", () => {
  it("carries typed values and focus into a match that did not change", () => {
    expect(keepRowInput({ before: typedHome, fresh: shows("k", { "s-home": "0" }) })).toEqual({
      typed: { "s-home": "3" },
      focus: "s-home",
      dropped: false,
    });
  });

  it("drops typed values of a changed match, keeps the focus and reports the drop", () => {
    const fresh = shows("other", { "s-home": "2", "s-away": "0" });
    expect(keepRowInput({ before: typedHome, fresh })).toEqual({
      typed: {},
      focus: "s-home",
      dropped: true,
    });
  });

  it("reports no drop when the changed match already shows what was typed", () => {
    const fresh = shows("other", { "s-home": "3", "s-away": "0" });
    expect(keepRowInput({ before: typedHome, fresh })).toEqual({
      typed: {},
      focus: "s-home",
      dropped: false,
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
      focus: "s-away",
      dropped: false,
    });
  });

  it("drops everything when the match has no row any more, and reports typed values", () => {
    expect(keepRowInput({ before: typedHome, fresh: null })).toEqual({
      typed: {},
      focus: null,
      dropped: true,
    });
    expect(keepRowInput({ before: focusOnly, fresh: null }).dropped).toBe(false);
  });

  it("keeps the whole entry of a row whose next commands wait, and the values it was drawn with", () => {
    // The first save brought 2:0; the waiting commands carry 3:1, of which only 3 was typed. The
    // away 1 stays a drawn value, so it does not read as typed against the fresh 0.
    const before = rowBefore({
      key: "before",
      shown: { "s-home": "1", "s-away": "1" },
      typed: { "s-home": "3" },
      focus: "s-home",
    });
    const fresh = shows("after", { "s-home": "2", "s-away": "0" });
    expect(keepRowInput({ before, fresh, queued: true })).toEqual({
      typed: { "s-home": "3" },
      shown: { "s-home": "1", "s-away": "1" },
      focus: "s-home",
      dropped: false,
    });
  });
});

describe("keptForRetry", () => {
  it("keeps only the typed half after the row's first command failed", () => {
    const before = rowBefore({ shown: { "s-home": "1", "s-away": "1" }, typed: { "s-home": "4" } });
    expect(keptForRetry({ before, base: null })).toEqual({ "s-home": "4" });
  });

  it("keeps nothing when nothing was typed", () => {
    const before = rowBefore({ shown: { "s-home": "1", "s-away": "1" } });
    expect(keptForRetry({ before, base: null })).toEqual({});
  });

  it("keeps only what differs from the answer the refused command followed", () => {
    // The first save brought 2:1, a helper's goal drew 2:2, and the row kept the queued 3:1:
    // the away 1 reads as typed against 2:2, but it is the value of the organiser's own save.
    const before = rowBefore({
      shown: { "s-home": "2", "s-away": "2" },
      typed: { "s-home": "3", "s-away": "1" },
    });
    const base = inputValuesOf({ score: { home: 2, away: 1 }, penalties: null });
    expect(keptForRetry({ before, base })).toEqual({ "s-home": "3" });
  });

  it("keeps a value equal to the newer draw when it differs from the answer it followed", () => {
    const before = rowBefore({ shown: { "s-home": "2", "s-away": "0" } });
    const base = inputValuesOf({ score: { home: 2, away: 1 }, penalties: null });
    expect(keptForRetry({ before, base })).toEqual({ "s-away": "0" });
  });

  it("compares numbers, so 03 equals 3", () => {
    const before = rowBefore({
      shown: { "s-home": "1", "s-away": "1" },
      typed: { "s-home": "03" },
    });
    const base = inputValuesOf({ score: { home: 3, away: 1 }, penalties: null });
    expect(keptForRetry({ before, base })).toEqual({});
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
