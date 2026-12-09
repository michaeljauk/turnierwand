import { describe, expect, it } from "vitest";
import { createMover } from "../public/js/match-move.js";

type Toast = { text: string; action?: { label: string; run: () => void } };
type Written = { command: Record<string, unknown>; options: Record<string, unknown> };

/**
 * The mover with a page made of lists: what it showed, what it wrote and which toasts it raised.
 * `answers` are the room's answers in order; null is a refusal or a lost answer.
 */
function mover(answers: ({ version: number } | null)[]) {
  const events: string[] = [];
  const written: Written[] = [];
  const toasts: Toast[] = [];
  const move = createMover({
    write: async (command, options) => {
      written.push({ command: command as Record<string, unknown>, options });
      events.push("write");
      return answers.shift() ?? null;
    },
    showPlan: ({ order }) => events.push(`plan ${order.join(",")}`),
    showRoom: () => events.push("room"),
    toast: (toast) => toasts.push(toast),
    texts: { undo: "Rückgängig", undone: "Verschiebung zurückgenommen." },
  });
  return { move, events, written, toasts };
}

const MOVE = {
  stageId: "groups",
  before: ["a", "b", "c"],
  after: ["c", "b", "a"],
  version: 10,
  text: "Spiel 3 und Spiel 1 getauscht.",
  undoable: true,
};

describe("moving a match", () => {
  it("shows the new order before it writes it with the version the view was drawn from", async () => {
    const page = mover([{ version: 11 }]);
    await page.move(MOVE);
    expect(page.events).toEqual(["plan c,b,a", "write"]);
    expect(page.written).toEqual([
      {
        command: { type: "reorderMatches", stageId: "groups", order: ["c", "b", "a"] },
        options: { quiet: true, expectedVersion: 10, undo: false },
      },
    ]);
  });

  it("offers the undo in a toast that names the move", async () => {
    const page = mover([{ version: 11 }]);
    await page.move(MOVE);
    expect(page.toasts.map((t) => [t.text, t.action?.label])).toEqual([
      ["Spiel 3 und Spiel 1 getauscht.", "Rückgängig"],
    ]);
  });

  it("says what the room did and offers no undo when the old order cannot bring back the times", async () => {
    const page = mover([{ version: 11 }]);
    await page.move({ ...MOVE, text: "Spiel 3 spielt jetzt um 10:00.", undoable: false });
    expect(page.toasts).toEqual([{ text: "Spiel 3 spielt jetzt um 10:00." }]);
    expect(page.written).toHaveLength(1);
  });

  it("shows the room's state and offers no undo when the room refuses the move", async () => {
    const page = mover([null]);
    await page.move(MOVE);
    expect(page.events).toEqual(["plan c,b,a", "write", "room"]);
    expect(page.toasts).toEqual([]);
  });
});

describe("taking a move back", () => {
  it("writes the order from before with the version of the saved move", async () => {
    const page = mover([{ version: 11 }, { version: 12 }]);
    await page.move(MOVE);
    page.toasts[0]?.action?.run();
    await Promise.resolve();
    expect(page.written[1]).toEqual({
      command: { type: "reorderMatches", stageId: "groups", order: ["a", "b", "c"] },
      options: { quiet: true, expectedVersion: 11, undo: true },
    });
    expect(page.events).toEqual(["plan c,b,a", "write", "plan a,b,c", "write"]);
  });

  it("says that the move is taken back and offers no undo of the undo", async () => {
    const page = mover([{ version: 11 }, { version: 12 }]);
    await page.move(MOVE);
    page.toasts[0]?.action?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.toasts[1]).toEqual({ text: "Verschiebung zurückgenommen." });
  });

  it("shows the room's state when a newer change made the undo a conflict", async () => {
    const page = mover([{ version: 11 }, null]);
    await page.move(MOVE);
    page.toasts[0]?.action?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.events.at(-1)).toBe("room");
    expect(page.toasts).toHaveLength(1);
  });
});
