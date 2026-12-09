// One command at a time per results row. A second click while the row's command is on its way would
// send with the version from before the first answer, and the room could refuse it as a conflict
// although the first command went through. So a click during the wait does not send at once: the
// same commands again are ignored, other commands wait and go out after the first answer, if the
// room took the first commands. Pure: no page, no DOM; the page tells it the row key.

/**
 * @typedef {"idle" | "sending" | "queued"} RowPhase `sending`: commands of the row are on their
 *   way. `queued`: in addition, the commands of a later click wait for the answer.
 */

/** Two command lists are the same when they send the same JSON. */
const sameCommands = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * @template T
 * @param {{ onChange?: (key: string, phase: RowPhase) => void }} [options] `onChange` hears each
 *   change of a row's phase, so the page can mark the row.
 */
export function createRowGuard({ onChange = () => {} } = {}) {
  /** @type {Map<string, { sending: T, next: T | null }>} */
  const rows = new Map();
  /** @param {string} key @returns {RowPhase} */
  const phase = (key) => {
    const row = rows.get(key);
    if (!row) return "idle";
    return row.next === null ? "sending" : "queued";
  };
  return {
    phase,
    /** True while a command of the row is on its way. @param {string} key */
    busy: (key) => rows.has(key),
    /**
     * Sends the commands of a click with `perform`, which answers true when the room took them.
     * During the wait, a click with the same commands as those on their way is ignored, and a click
     * with other commands replaces the waiting ones: the last click wins. The waiting commands go
     * out after the room took the commands before; after a refusal or an error they are dropped,
     * so nothing goes out on a state that the organiser has not seen.
     *
     * @param {string} key
     * @param {T} commands
     * @param {(commands: T) => Promise<boolean>} perform
     * @returns {Promise<"sent" | "queued" | "ignored">}
     */
    async run(key, commands, perform) {
      const waiting = rows.get(key);
      if (waiting) {
        const before = phase(key);
        waiting.next = sameCommands(commands, waiting.sending) ? null : commands;
        if (phase(key) !== before) onChange(key, phase(key));
        return waiting.next === null ? "ignored" : "queued";
      }
      const row = { sending: commands, next: /** @type {T | null} */ (null) };
      rows.set(key, row);
      onChange(key, "sending");
      try {
        while ((await perform(row.sending)) && row.next !== null) {
          row.sending = row.next;
          row.next = null;
          onChange(key, "sending");
        }
      } finally {
        rows.delete(key);
        onChange(key, "idle");
      }
      return "sent";
    },
  };
}

/**
 * What a results row shows for its phase: `aria-busy` while it waits, and a short status line under
 * its buttons. The buttons stay where they are and keep the focus.
 *
 * @param {RowPhase} phase
 * @param {{ sending: string, queued: string }} texts
 * @returns {{ busy: "true" | null, status: string | null }}
 */
export function rowCue(phase, texts) {
  if (phase === "idle") return { busy: null, status: null };
  return { busy: "true", status: phase === "queued" ? texts.queued : texts.sending };
}
