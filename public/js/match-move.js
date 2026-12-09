// The move of a match on the organiser page, without the page: every effect comes in through
// `deps`, so a test can run it. A move shows at once and saves at once; a toast says what the room
// did and offers the undo when the old order brings back every old time. Each write names the
// version its plan was drawn from, and the room refuses it when anything changed since: a goal of
// a helper, another reorder, a started match. A refused write shows the room's state and the
// conflict notice, never the moved plan over a newer state. A lost answer redraws the plan as it
// was before the move; the room may hold the move, so the next move gets a version conflict.

/**
 * @typedef {{ stageId: string, order: string[] }} Plan
 * @typedef {{ quiet: true, expectedVersion: number, undo: boolean }} WriteOptions `undo`: the
 *   write takes back the move before, so a refusal says that the move stays.
 * @typedef {{
 *   write: (command: object, options: WriteOptions) => Promise<{ version: number } | null>,
 *   showPlan: (plan: Plan) => void,
 *   showRoom: () => void,
 *   toast: (toast: { text: string, action?: { label: string, run: () => void } }) => void,
 *   texts: { undo: string, undone: string },
 * }} MoverDeps
 */

/** @param {MoverDeps} deps */
export function createMover({ write, showPlan, showRoom, toast, texts }) {
  /**
   * Shows the new order, sends it with `version`, and raises the toast. With `undoable` the toast
   * offers the undo: it sends the order from before with the version of the saved move. A refused
   * or lost write shows what the page knows of the room.
   *
   * @param {{
   *   stageId: string,
   *   before: string[],
   *   after: string[],
   *   version: number,
   *   text: string | null,
   *   undoable: boolean,
   * }} move `text` says what the move did; null for an undo, which offers no undo.
   */
  async function move({ stageId, before, after, version, text, undoable }) {
    showPlan({ stageId, order: after });
    const answer = await write(
      { type: "reorderMatches", stageId, order: after },
      { quiet: true, expectedVersion: version, undo: text === null },
    );
    if (!answer) {
      showRoom();
      return;
    }
    if (text === null) {
      toast({ text: texts.undone });
      return;
    }
    if (!undoable) {
      toast({ text });
      return;
    }
    toast({
      text,
      action: {
        label: texts.undo,
        run: () =>
          void move({
            stageId,
            before: after,
            after: before,
            version: answer.version,
            text: null,
            undoable: false,
          }),
      },
    });
  }
  return move;
}
