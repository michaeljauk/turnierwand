// One command at a time per results row. A second click while the row's command is on its way would
// send with the version from before the first answer, and the room could refuse it as a conflict
// although the first command went through. Pure: no page, no DOM; the page tells it the row key.

/**
 * @param {{ onChange?: (key: string, busy: boolean) => void }} [options] `onChange` hears when a row
 *   starts and stops waiting for an answer, so the page can mark the row.
 */
export function createRowGuard({ onChange = () => {} } = {}) {
  /** @type {Set<string>} */
  const waiting = new Set();
  return {
    /** True while a command of the row is on its way. @param {string} key */
    busy: (key) => waiting.has(key),
    /**
     * Runs the row's action unless one runs already. The row is free again after the answer or an
     * error. Answers false for a click that it ignored.
     *
     * @param {string} key
     * @param {() => Promise<unknown>} action
     * @returns {Promise<boolean>}
     */
    async run(key, action) {
      if (waiting.has(key)) return false;
      waiting.add(key);
      onChange(key, true);
      try {
        await action();
      } finally {
        waiting.delete(key);
        onChange(key, false);
      }
      return true;
    },
  };
}
