import { describe, expect, it } from "vitest";
import { finishCommands } from "../public/js/finish-score.js";

const SAVED = { home: 1, away: 1 };
const plan = (home: string, away: string, saved: typeof SAVED | null = SAVED) =>
  finishCommands({ matchId: "m1", saved, typed: { home, away } });

describe("finishCommands", () => {
  it("sends the typed score before the Abpfiff when it differs from the saved one", () => {
    expect(plan("2", "1")).toEqual({
      valid: true,
      commands: [
        { type: "setScore", matchId: "m1", score: { home: 2, away: 1 } },
        { type: "finishMatch", matchId: "m1" },
      ],
    });
  });

  it("sends only the Abpfiff for the saved score, also when typed with a leading zero", () => {
    const only = { valid: true, commands: [{ type: "finishMatch", matchId: "m1" }] };
    expect(plan("1", "1")).toEqual(only);
    expect(plan("01", "1")).toEqual(only);
  });

  it("sends the score when one side differs", () => {
    expect(plan("1", "2")).toMatchObject({ valid: true, commands: [{ type: "setScore" }, {}] });
  });

  it("sends the score when no score is saved", () => {
    expect(plan("0", "0", null)).toMatchObject({
      valid: true,
      commands: [{ type: "setScore" }, {}],
    });
  });

  it.each([
    ["", "1"],
    ["1", " "],
    ["-1", "1"],
    ["1", "100"],
    ["1.5", "1"],
    ["abc", "1"],
  ])("sends nothing for %j:%j", (home, away) => {
    expect(plan(home, away)).toEqual({ valid: false });
  });

  it("accepts 0 and 99", () => {
    expect(plan("0", "99")).toMatchObject({ valid: true });
  });
});
