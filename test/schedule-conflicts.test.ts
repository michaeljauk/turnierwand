import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { conflictKey, scheduleConflicts } from "../public/js/schedule-conflicts.js";
import { movedOrder, newConflicts, stageMatches } from "../public/js/move-plan.js";
import { scheduleConflicts as roomConflicts } from "../src/core/schedule";
import { addMinutes } from "../src/core/time";
import type { Match, Stage, TournamentState } from "../src/core/types";
import { applyAdminCommand } from "../src/room/commands";
import { ref, settings, state, team } from "./core/fixtures";
import { SEED } from "./property/support";

const START = "2027-01-09T09:00";

/** The room's own commands, so a test builds a tournament as the room does. */
type AdminInput = Parameters<typeof applyAdminCommand>[1];
type WithoutVersion<T> = T extends unknown ? Omit<T, "expectedVersion"> : never;
const apply = (s: TournamentState, cmd: WithoutVersion<AdminInput>) =>
  applyAdminCommand(s, { ...cmd, expectedVersion: 0 } as AdminInput).state;

/**
 * A cup as the room builds it: two groups, then a semifinal bracket (with or without the
 * third-place match) that may start before the groups end.
 */
function cup(o: {
  perGroup: number;
  groupFields: number;
  finalFields: number;
  thirdPlace: boolean;
  /** Minutes after the tournament start at which the bracket starts. */
  bracketAt: number;
}): TournamentState {
  const ids = Array.from({ length: o.perGroup * 2 }, (_, i) => `t${i + 1}`);
  const stages: Stage[] = [
    {
      id: "groups",
      kind: "group",
      order: 1,
      matchMinutes: 10,
      pauseMinutes: 2,
      fields: o.groupFields,
    },
    {
      id: "finals",
      kind: "bracket",
      order: 2,
      matchMinutes: 12,
      pauseMinutes: 3,
      fields: o.finalFields,
    },
  ];
  let s = state({ settings: settings({ startAt: START }), teams: ids.map(team) });
  s = apply(s, { type: "setStages", stages });
  s = apply(s, {
    type: "setGroups",
    stageId: "groups",
    groups: ["A", "B"].map((g, gi) => ({
      id: g,
      stageId: "groups",
      name: `Gruppe ${g}`,
      entrants: ids
        .slice(gi * o.perGroup, (gi + 1) * o.perGroup)
        .map((teamId) => ({ kind: "team" as const, teamId })),
    })),
  });
  s = apply(s, { type: "generateGroupSchedule", stageId: "groups" });
  return apply(s, {
    type: "addBracket",
    stageId: "finals",
    bracket: { kind: "semifinal", groupIds: ["A", "B"], thirdPlace: o.thirdPlace },
    start: addMinutes(START, o.bracketAt),
  });
}

const cups = fc.record({
  perGroup: fc.integer({ min: 2, max: 4 }),
  groupFields: fc.integer({ min: 1, max: 4 }),
  finalFields: fc.integer({ min: 1, max: 4 }),
  thirdPlace: fc.boolean(),
  bracketAt: fc.integer({ min: 0, max: 120 }),
});

const plain = (conflicts: readonly { kind: string; matchId: string; detail: string }[]) =>
  conflicts.map(({ kind, matchId, detail }) => ({ kind, matchId, detail }));

/** A random order of the stage: each match gets a random key, the order sorts by it. */
const shuffle = (ids: string[], keys: number[]) =>
  ids
    .map((id, i) => ({ id, key: keys[i % Math.max(keys.length, 1)] ?? 0, i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.id);

describe("the page's schedule check", () => {
  it("lists what the room lists, for any cup and any order of a stage", () => {
    fc.assert(
      fc.property(
        cups,
        fc.constantFrom("groups", "finals"),
        fc.array(fc.nat(), { minLength: 1, maxLength: 16 }),
        (o, stageId, keys) => {
          const before = cup(o);
          const ids = stageMatches(before.matches, stageId).map((m) => m.id);
          const after = apply(before, {
            type: "reorderMatches",
            stageId,
            order: shuffle(ids, keys),
          });
          for (const s of [before, after]) {
            expect(scheduleConflicts(s)).toEqual(plain(roomConflicts(s)));
          }
        },
      ),
      { seed: SEED, numRuns: 150 },
    );
  });

  it("predicts the conflicts that a reorder adds, as the room stores them", () => {
    fc.assert(
      fc.property(
        cups,
        fc.constantFrom("groups", "finals"),
        fc.array(fc.nat(), { minLength: 1, maxLength: 16 }),
        (o, stageId, keys) => {
          const before = cup(o);
          const stage = before.stages.find((s) => s.id === stageId) as Stage;
          const order = shuffle(
            stageMatches(before.matches, stageId).map((m) => m.id),
            keys,
          );
          const after = apply(before, { type: "reorderMatches", stageId, order });
          const had = new Set(roomConflicts(before).map(conflictKey));
          const added = roomConflicts(after).filter((c) => !had.has(conflictKey(c)));
          expect(newConflicts({ state: before, stage, order })).toEqual(plain(added));
        },
      ),
      { seed: SEED, numRuns: 150 },
    );
  });

  it("warns about the final and the third-place match at the time of their semifinals", () => {
    // Four tables: both semifinals in one slot, the final and the third-place match in the next.
    const before = cup({
      perGroup: 4,
      groupFields: 4,
      finalFields: 4,
      thirdPlace: true,
      bracketAt: 60,
    });
    const stage = before.stages.find((s) => s.id === "finals") as Stage;
    const finals = stageMatches(before.matches, "finals");
    expect(finals.map((m) => m.scheduledAt)).toEqual([
      "2027-01-09T10:00",
      "2027-01-09T10:00",
      "2027-01-09T10:15",
      "2027-01-09T10:15",
    ]);
    const order = movedOrder({ order: finals.map((m) => m.id), from: 3, to: 2, mode: "swap" });
    const warned = newConflicts({ state: before, stage, order });
    const after = apply(before, { type: "reorderMatches", stageId: "finals", order });
    expect(warned.map((c) => c.kind).sort()).toEqual([
      "participantOverlap",
      "participantOverlap",
      "participantOverlap",
      "participantOverlap",
      "sourceNotFinished",
      "sourceNotFinished",
      "sourceNotFinished",
      "sourceNotFinished",
    ]);
    expect(roomConflicts(before)).toEqual([]);
    expect(warned).toEqual(plain(roomConflicts(after)));
  });
});

describe("the key of a conflict", () => {
  it.each([
    ["participantOverlap", "m2", "m1", "participantOverlap|m1|m2"],
    ["participantOverlap", "m1", "m2", "participantOverlap|m1|m2"],
    ["fieldOverlap", "m9", "m10", "fieldOverlap|m10|m9"],
    ["fieldOverlap", "m10", "m9", "fieldOverlap|m10|m9"],
    ["sourceNotFinished", "m3", "m1", "sourceNotFinished|m3|m1"],
    ["sourceNotFinished", "m1", "m3", "sourceNotFinished|m1|m3"],
  ])("of %s between %s and %s is %s", (kind, matchId, detail, key) => {
    expect(conflictKey({ kind, matchId, detail } as Parameters<typeof conflictKey>[0])).toBe(key);
  });

  it("finds no new conflict when a move only changes which of two overlapping matches starts first", () => {
    const timing = { kind: "group" as const, matchMinutes: 10, pauseMinutes: 2, fields: 1 };
    const stages: Stage[] = [
      { id: "groups", order: 1, ...timing },
      { id: "late", order: 2, ...timing },
    ];
    const match = (id: string, stageId: string, at: number, home: string, away: string): Match => ({
      id,
      number: Number(id.slice(1)),
      stageId,
      groupId: stageId,
      round: 1,
      field: 1,
      scheduledAt: addMinutes(START, at),
      status: "scheduled",
      home: ref(home),
      away: ref(away),
      score: null,
      penalties: null,
    });
    // m3 of the other stage starts at 09:06 and shares team A with m1, which plays first.
    const matches = [
      match("m1", "groups", 0, "A", "B"),
      match("m2", "groups", 12, "C", "D"),
      match("m3", "late", 6, "A", "E"),
    ];
    const before = state({ stages, matches, teams: "ABCDE".split("").map(team) });
    const order = ["m2", "m1"];
    const after = apply(before, { type: "reorderMatches", stageId: "groups", order });
    const overlap = (s: TournamentState) =>
      roomConflicts(s)
        .filter((c) => c.kind === "participantOverlap")
        .map((c) => [c.matchId, c.detail]);
    // The room lists the same overlap before and after, with its two matches the other way round.
    expect(overlap(before)).toEqual([["m3", "m1"]]);
    expect(overlap(after)).toEqual([["m1", "m3"]]);
    expect(newConflicts({ state: before, stage: stages[0] as Stage, order })).toEqual([]);
  });
});
