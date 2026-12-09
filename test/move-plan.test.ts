import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOVE_MODE,
  moveChanges,
  movedOrder,
  newClashes,
  placesByMatch,
  stageMatches,
  withOrder,
} from "../public/js/move-plan.js";
import { retime, scheduleGroupStage } from "../src/core/schedule";
import type { Match, Stage } from "../src/core/types";
import { group, groupStage } from "./core/fixtures";
import { SEED } from "./property/support";

const START = "2027-01-09T09:00";

/** A generated plan: one group of `teams` teams, round robin over `fields` fields. */
function plan(stage: Stage, teams: number): Match[] {
  const ids = Array.from({ length: teams }, (_, i) => `t${i + 1}`);
  return scheduleGroupStage(stage, [group("A", ids)], { start: START });
}

/** What the room stores for `order`: retime with the whole tournament as context. */
function roomPlaces(stage: Stage, matches: Match[], order: string[]) {
  const byId = new Map(matches.map((m) => [m.id, m]));
  const start = matches.reduce((min, m) => (m.scheduledAt < min ? m.scheduledAt : min), START);
  const { matches: retimed } = retime(
    stage,
    order.map((id) => byId.get(id) as Match),
    start,
    { stages: [stage], matches },
  );
  return new Map(retimed.map((m) => [m.id, { scheduledAt: m.scheduledAt, field: m.field }]));
}

describe("the order of a stage", () => {
  it("reads time, then field, then number, so an unchanged order keeps every place", () => {
    const stage = groupStage({ fields: 2 });
    // Two matches of one slot swapped their fields: the higher number plays on field 1.
    const generated = plan(stage, 4);
    const [first, second, ...rest] = stageMatches(generated, stage.id) as Match[];
    const swapped = retime(stage, [second as Match, first as Match, ...rest], START).matches;
    const order = stageMatches(swapped, stage.id).map((m) => m.id);
    expect(order.slice(0, 2)).toEqual([second?.id, first?.id]);
    expect(roomPlaces(stage, swapped, order)).toEqual(
      new Map(swapped.map((m) => [m.id, { scheduledAt: m.scheduledAt, field: m.field }])),
    );
  });

  it("leaves out the matches of other stages", () => {
    const stage = groupStage();
    const other = { ...plan(stage, 3)[0], id: "k1", stageId: "final" } as Match;
    expect(stageMatches([...plan(stage, 3), other], "groups").map((m) => m.id)).not.toContain("k1");
  });
});

describe("a move", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("swaps two places and keeps the others", () => {
    expect(movedOrder({ order, from: 4, to: 1, mode: "swap" })).toEqual(["a", "e", "c", "d", "b"]);
  });

  it("inserts at a place and shifts the matches in between", () => {
    expect(movedOrder({ order, from: 4, to: 1, mode: "insert" })).toEqual([
      "a",
      "e",
      "b",
      "c",
      "d",
    ]);
    expect(movedOrder({ order, from: 0, to: 3, mode: "insert" })).toEqual([
      "b",
      "c",
      "d",
      "a",
      "e",
    ]);
  });

  it("starts as a swap", () => {
    expect(DEFAULT_MOVE_MODE).toBe("swap");
  });

  it("changes two matches in a swap and every match in between in an insert", () => {
    const stage = groupStage({ fields: 1 });
    const matches = stageMatches(plan(stage, 5), stage.id);
    const ids = matches.map((m) => m.id);
    const swap = moveChanges({
      stage,
      matches,
      order: movedOrder({ order: ids, from: 7, to: 2, mode: "swap" }),
    });
    expect(swap.map((c) => c.number)).toEqual([8, 3]);
    expect(swap[0]).toMatchObject({
      from: { scheduledAt: matches[7]?.scheduledAt, field: 1 },
      to: { scheduledAt: matches[2]?.scheduledAt, field: 1 },
    });
    const insert = moveChanges({
      stage,
      matches,
      order: movedOrder({ order: ids, from: 7, to: 2, mode: "insert" }),
    });
    expect(insert.map((c) => c.number)).toEqual([8, 3, 4, 5, 6, 7]);
  });

  it("names a move across fields with the new field", () => {
    const stage = groupStage({ fields: 4 });
    const matches = stageMatches(plan(stage, 8), stage.id);
    const ids = matches.map((m) => m.id);
    const [moved] = moveChanges({
      stage,
      matches,
      order: movedOrder({ order: ids, from: 5, to: 2, mode: "swap" }),
    });
    expect(moved?.to.field).toBe(3);
    expect(moved?.from.field).toBe(2);
  });

  it("puts the stage's matches at their new places in a snapshot and keeps the rest", () => {
    const stage = groupStage({ fields: 1 });
    const matches = plan(stage, 3);
    const ids = stageMatches(matches, stage.id).map((m) => m.id);
    const snap = { version: 4, matches };
    const next = withOrder(snap, {
      stage,
      order: movedOrder({ order: ids, from: 2, to: 0, mode: "swap" }),
    });
    expect(next.version).toBe(4);
    expect(next.matches.map((m) => m.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect(next.matches.map((m) => m.scheduledAt)).toEqual(matches.map((m) => m.scheduledAt));
  });
});

describe("the preview and the room agree", () => {
  it("gives every match the time and field that retime stores, for any stage and move", () => {
    fc.assert(
      fc.property(
        fc.record({
          fields: fc.integer({ min: 1, max: 4 }),
          matchMinutes: fc.integer({ min: 5, max: 30 }),
          pauseMinutes: fc.integer({ min: 0, max: 10 }),
          teams: fc.integer({ min: 2, max: 8 }),
          from: fc.nat(),
          to: fc.nat(),
          mode: fc.constantFrom("swap" as const, "insert" as const),
        }),
        ({ fields, matchMinutes, pauseMinutes, teams, from, to, mode }) => {
          const stage = groupStage({ fields, matchMinutes, pauseMinutes });
          const matches = stageMatches(plan(stage, teams), stage.id);
          const ids = matches.map((m) => m.id);
          const order = movedOrder({
            order: ids,
            from: from % ids.length,
            to: to % ids.length,
            mode,
          });
          expect(placesByMatch({ stage, matches, order })).toEqual(
            roomPlaces(stage, matches, order),
          );
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("a team twice in one slot", () => {
  it("is named when a move puts a team into a slot where it plays already", () => {
    const stage = groupStage({ fields: 2 });
    // Slot 1: A-B and C-D. Slot 2: A-C and B-D.
    const pairs = [
      ["A", "B"],
      ["C", "D"],
      ["A", "C"],
      ["B", "D"],
    ];
    const matches = stageMatches(plan(stage, 4), stage.id)
      .slice(0, 4)
      .map((m, i) => {
        const [home = "", away = ""] = pairs[i] ?? [];
        return {
          ...m,
          home: { kind: "team" as const, teamId: home },
          away: { kind: "team" as const, teamId: away },
        };
      });
    const ids = matches.map((m) => m.id);
    const second = (matches[2] as Match).scheduledAt;
    // Swapping A-C and C-D gives slot 1 A-B and A-C, slot 2 C-D and B-D.
    const order = movedOrder({ order: ids, from: 2, to: 1, mode: "swap" });
    expect(newClashes({ stage, matches, order })).toEqual([
      { teamId: "A", scheduledAt: START },
      { teamId: "D", scheduledAt: second },
    ]);
  });

  it("is never named with one field", () => {
    const stage = groupStage({ fields: 1 });
    const matches = stageMatches(plan(stage, 5), stage.id);
    const ids = matches.map((m) => m.id);
    for (let to = 0; to < ids.length; to++) {
      const order = movedOrder({ order: ids, from: 4, to, mode: "insert" });
      expect(newClashes({ stage, matches, order })).toEqual([]);
    }
  });

  it("leaves out a clash that the plan had before the move", () => {
    const stage = groupStage({ fields: 2 });
    const matches = stageMatches(plan(stage, 4), stage.id);
    const ids = matches.map((m) => m.id);
    const clashed = withOrder(
      { matches },
      { stage, order: movedOrder({ order: ids, from: 2, to: 1, mode: "swap" }) },
    ).matches;
    const again = stageMatches(clashed, stage.id);
    expect(newClashes({ stage, matches: again, order: again.map((m) => m.id) })).toEqual([]);
  });
});
