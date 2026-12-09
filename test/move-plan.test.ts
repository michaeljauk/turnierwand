import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOVE_MODE,
  dropAction,
  keepsPlan,
  moveChanges,
  movedOrder,
  newConflicts,
  placesByMatch,
  planShape,
  shapeNote,
  stageMatches,
  teamsTwice,
  withOrder,
} from "../public/js/move-plan.js";
import { retime, scheduleGroupStage } from "../src/core/schedule";
import { addMinutes } from "../src/core/time";
import type { Match, Stage } from "../src/core/types";
import { applyAdminCommand } from "../src/room/commands";
import { group, groupStage, state } from "./core/fixtures";
import { SEED } from "./property/support";

/** The start of the tournament in its settings; a plan may start later or earlier. */
const START = "2027-01-09T09:00";

/** A generated plan: one group of `teams` teams, round robin over `fields` fields from `start`. */
function plan(stage: Stage, teams: number, start = START): Match[] {
  const ids = Array.from({ length: teams }, (_, i) => `t${i + 1}`);
  return scheduleGroupStage(stage, [group("A", ids)], { start });
}

/** What the room stores for `order`: its own `reorderMatches` command on this tournament. */
function roomPlaces(stage: Stage, matches: Match[], order: string[]) {
  const tournament = state({ stages: [stage], matches });
  const { state: next } = applyAdminCommand(tournament, {
    type: "reorderMatches",
    expectedVersion: 0,
    stageId: stage.id,
    order,
  });
  return new Map(
    next.matches.map((m) => [m.id, { scheduledAt: m.scheduledAt, field: m.field }] as const),
  );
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
    const snap = { version: 4, matches, state: { matches } };
    const next = withOrder(snap, {
      stage,
      order: movedOrder({ order: ids, from: 2, to: 0, mode: "swap" }),
    });
    expect(next.version).toBe(4);
    expect(next.matches.map((m) => m.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect(next.matches.map((m) => m.scheduledAt)).toEqual(matches.map((m) => m.scheduledAt));
    // The stored state keeps its own order and gets the same places.
    expect(next.state.matches.map((m) => m.id)).toEqual(matches.map((m) => m.id));
    expect(next.state.matches.find((m) => m.id === ids[2])?.scheduledAt).toBe(
      matches[0]?.scheduledAt,
    );
  });
});

describe("the preview and the room agree", () => {
  it("gives every match the time and field that the room stores, for any stage, start and move", () => {
    fc.assert(
      fc.property(
        fc.record({
          fields: fc.integer({ min: 1, max: 4 }),
          matchMinutes: fc.integer({ min: 5, max: 30 }),
          pauseMinutes: fc.integer({ min: 0, max: 10 }),
          teams: fc.integer({ min: 2, max: 8 }),
          // The plan starts away from the tournament start, as after a later plan of the stage.
          shift: fc.integer({ min: -120, max: 600 }),
          from: fc.nat(),
          to: fc.nat(),
          mode: fc.constantFrom("swap" as const, "insert" as const),
        }),
        ({ fields, matchMinutes, pauseMinutes, teams, shift, from, to, mode }) => {
          const stage = groupStage({ fields, matchMinutes, pauseMinutes });
          const matches = stageMatches(plan(stage, teams, addMinutes(START, shift)), stage.id);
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

  it("knows whether the room keeps every place for the current order", () => {
    fc.assert(
      fc.property(
        fc.record({
          fields: fc.integer({ min: 1, max: 4 }),
          teams: fc.integer({ min: 2, max: 8 }),
          shift: fc.integer({ min: -120, max: 600 }),
        }),
        ({ fields, teams, shift }) => {
          const stage = groupStage({ fields });
          const matches = stageMatches(plan(stage, teams, addMinutes(START, shift)), stage.id);
          const stored = roomPlaces(
            stage,
            matches,
            matches.map((m) => m.id),
          );
          const kept = matches.every(
            (m) =>
              stored.get(m.id)?.scheduledAt === m.scheduledAt &&
              stored.get(m.id)?.field === m.field,
          );
          expect(keepsPlan({ stage, matches })).toBe(kept);
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("a plan the room changes on any reorder", () => {
  it("is a plan with a slot that holds fewer matches than fields", () => {
    // Five teams on four fields: two matches per slot, two fields free.
    const stage = groupStage({ fields: 4 });
    const matches = stageMatches(plan(stage, 5), stage.id);
    expect(keepsPlan({ stage, matches })).toBe(false);
    expect(moveChanges({ stage, matches, order: matches.map((m) => m.id) })).not.toEqual([]);
  });

  it("is a plan made before the match minutes changed", () => {
    const stage = groupStage({ fields: 1 });
    const matches = stageMatches(plan(stage, 4), stage.id);
    expect(keepsPlan({ stage, matches })).toBe(true);
    expect(keepsPlan({ stage: { ...stage, matchMinutes: 20 }, matches })).toBe(false);
  });

  it("is not a full plan, whatever its start", () => {
    const stage = groupStage({ fields: 2 });
    const matches = stageMatches(plan(stage, 4, "2027-01-09T14:36"), stage.id);
    expect(keepsPlan({ stage, matches })).toBe(true);
  });
});

describe("what a move does to the other matches, and what a drop does", () => {
  /** `count` matches packed by the room's rule on `fields` fields: every slot full but the last. */
  const packed = (stage: Stage, count: number) => {
    const generated = plan(groupStage({ fields: 1 }), 6).slice(0, count);
    return stageMatches(retime(stage, generated, START).matches, stage.id);
  };
  const one = groupStage({ fields: 1 });
  const four = groupStage({ fields: 4 });
  const two = groupStage({ fields: 2 });
  /** Three matches on two fields, the last alone on field 2: a hole in its slot. */
  const holeInLastSlot = () => {
    const [a, b, c] = packed(two, 3) as [Match, Match, Match];
    return [a, b, { ...c, field: 2 }];
  };
  const cases: [string, Stage, () => Match[], "full" | "gaps" | "retimed"][] = [
    ["a full plan on one field", one, () => stageMatches(plan(one, 4), one.id), "full"],
    [
      "a full plan whose last slot holds fewer matches than fields",
      four,
      () => packed(four, 5),
      "full",
    ],
    [
      "a plan with two free fields in every slot",
      four,
      () => stageMatches(plan(four, 5), four.id),
      "gaps",
    ],
    ["a plan whose last slot leaves field 1 free", two, holeInLastSlot, "gaps"],
    ["a plan made for two fields, with four fields now", four, () => packed(two, 6), "gaps"],
    [
      "a full plan, with longer matches now",
      { ...one, matchMinutes: 20 },
      () => packed(one, 4),
      "retimed",
    ],
    [
      "a full plan, with a longer pause now",
      { ...one, pauseMinutes: 9 },
      () => packed(one, 4),
      "retimed",
    ],
    ["a plan made for four fields, with two fields now", two, () => packed(four, 6), "retimed"],
    // The short last slot is no gap: only the longer matches make the room move matches here.
    [
      "a plan with a short last slot, with longer matches now",
      { ...four, matchMinutes: 20 },
      () => packed(four, 5),
      "retimed",
    ],
  ];

  it.each(cases)("%s", (_, stage, matchesOf, shape) => {
    const matches = matchesOf();
    expect(planShape({ stage, matches })).toBe(shape);
    // Only a full plan keeps every place when the room gets the same order back.
    const sameOrder = matches.map((m) => m.id);
    const kept = [...roomPlaces(stage, matches, sameOrder)].every(([id, place]) => {
      const m = matches.find((x) => x.id === id);
      return m?.scheduledAt === place.scheduledAt && m.field === place.field;
    });
    expect(kept).toBe(shape === "full");
  });

  it("names the gap only where a slot has one, and the timing where only that changed", () => {
    expect([shapeNote("full"), shapeNote("gaps"), shapeNote("retimed")]).toEqual([
      null,
      "gapNote",
      "timingNote",
    ]);
  });

  it("saves a drop at once only in a full plan; elsewhere the drop opens the sheet", () => {
    expect([dropAction("full"), dropAction("gaps"), dropAction("retimed")]).toEqual([
      "save",
      "sheet",
      "sheet",
    ]);
  });
});

describe("conflicts of a move", () => {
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

  it("names each new overlap and every team in it once", () => {
    // Swapping A-C and C-D gives slot 1 A-B and A-C, slot 2 C-D and B-D.
    const order = movedOrder({ order: ids, from: 2, to: 1, mode: "swap" });
    const conflicts = newConflicts({ state: { stages: [stage], matches }, stage, order });
    expect(conflicts.map((c) => [c.kind, c.matchId, c.detail])).toEqual([
      ["participantOverlap", ids[2], ids[0]],
      ["participantOverlap", ids[3], ids[1]],
    ]);
    expect(teamsTwice({ conflicts, matches })).toEqual(["A", "D"]);
  });

  it("names a team once when it plays twice in two slots", () => {
    // A plays every match: A-B, A-D, A-C, A-D.
    const allA = matches.map((m) => ({ ...m, home: { kind: "team" as const, teamId: "A" } }));
    const conflicts = [
      { kind: "participantOverlap", matchId: ids[1] as string, detail: ids[0] as string },
      { kind: "participantOverlap", matchId: ids[3] as string, detail: ids[2] as string },
    ];
    expect(teamsTwice({ conflicts, matches: allA })).toEqual(["A"]);
  });

  it("leaves out a conflict that the plan had before the move", () => {
    const clashed = withOrder(
      { matches, state: { matches } },
      { stage, order: movedOrder({ order: ids, from: 2, to: 1, mode: "swap" }) },
    ).state.matches;
    const again = stageMatches(clashed, stage.id);
    expect(
      newConflicts({
        state: { stages: [stage], matches: clashed },
        stage,
        order: again.map((m) => m.id),
      }),
    ).toEqual([]);
  });

  it("names the teams of no placeholder: a semifinal winner is not known yet", () => {
    const semis = matches.slice(0, 2);
    const final = {
      ...(matches[2] as Match),
      home: { kind: "matchWinner" as const, matchId: ids[0] as string },
      away: { kind: "matchWinner" as const, matchId: ids[1] as string },
    };
    const conflicts = [{ kind: "participantOverlap", matchId: final.id, detail: ids[0] as string }];
    expect(teamsTwice({ conflicts, matches: [...semis, final] })).toEqual([]);
  });
});
