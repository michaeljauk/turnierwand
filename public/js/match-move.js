// The move of a match on the organiser page, without the page: every effect comes in through
// `deps`, so a test can run it. A move shows at once and saves at once; a toast offers the undo.
// Each write names the version its plan was drawn from, and the room refuses it when anything
// changed since: a goal of a helper, another reorder, a started match. Then the page shows the
// room's state and the conflict notice, never the moved plan over a newer state.

/**
 * @typedef {{ stageId: string, order: string[] }} Plan
 * @typedef {{ quiet: true, expectedVersion: number }} WriteOptions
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
   * Shows the new order, sends it with `version`, and offers the undo in a toast. The undo sends
   * the order from before with the version of the saved move. A refused or lost write shows what
   * the room holds.
   *
   * @param {{
   *   stageId: string,
   *   before: string[],
   *   after: string[],
   *   version: number,
   *   text: string | null,
   * }} move `text` names the move in the toast; null for an undo, which offers no undo.
   */
  async function move({ stageId, before, after, version, text }) {
    showPlan({ stageId, order: after });
    const answer = await write(
      { type: "reorderMatches", stageId, order: after },
      { quiet: true, expectedVersion: version },
    );
    if (!answer) {
      showRoom();
      return;
    }
    if (text === null) {
      toast({ text: texts.undone });
      return;
    }
    toast({
      text,
      action: {
        label: texts.undo,
        run: () =>
          void move({ stageId, before: after, after: before, version: answer.version, text: null }),
      },
    });
  }
  return move;
}
