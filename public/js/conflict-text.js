// A schedule conflict in plain words: the schedule step lists the room's conflicts with it, and
// the move sheet warns with it about the conflicts a move would bring.

import { fmt, t } from "./core.js";
import { fieldLabel, fieldNounOf, hasSeveralFields } from "./fields.js";

/**
 * @param {{
 *   matches: { id: string, number: number, field: number }[],
 *   tournament?: { fieldNoun?: string },
 * }} snap the plan the conflict belongs to: after a move, the plan as the move leaves it.
 * @param {{ kind: string, matchId: string, detail: string }} conflict
 */
export function conflictText(snap, conflict) {
  const match = snap.matches.find((m) => m.id === conflict.matchId);
  const number = (id) => snap.matches.find((m) => m.id === id)?.number ?? id;
  // With one field the sentence has no field to name.
  const text =
    conflict.kind === "fieldOverlap" && !hasSeveralFields(snap.matches)
      ? t.schedule.fieldOverlapOne
      : (t.schedule[conflict.kind] ?? conflict.kind);
  return fmt(text, {
    match: number(conflict.matchId),
    other: number(conflict.detail),
    field: match ? fieldLabel(t, fieldNounOf(snap), match.field) : "",
  });
}
