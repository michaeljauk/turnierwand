// One command at a time per results row. A second click while the row's command is on its way would
// send with the version from before the first answer, and the room could refuse it as a conflict
// although the first command went through. So a click during the wait does not send at once: the
// same commands again are ignored, other commands wait and go out after the first answer, if the
// room took the first commands. The waiting commands get what `perform` answered for the commands
// before (`chainAfter`), so the page can choose the version they go with (`planSend`). Pure: no page,
// no DOM; the page tells it the row key.

/**
 * @typedef {"idle" | "sending" | "queued"} RowPhase `sending`: commands of the row are on their
 *   way. `queued`: in addition, the commands of a later click wait for the answer.
 */

/** Two command lists are the same when they send the same JSON. */
const sameCommands = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * @template T
 * @template [A=unknown] What `perform` answers when the room took the commands.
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
     * The commands of the row that are on their way or wait to go out.
     *
     * @param {string} key
     * @returns {T[]}
     */
    pending: (key) => {
      const row = rows.get(key);
      if (!row) return [];
      return row.next === null ? [row.sending] : [row.sending, row.next];
    },
    /**
     * Sends the commands of a click with `perform`, which answers the room's answer when the room
     * took them, and a falsy value when it refused them. During the wait, a click with the same
     * commands as those on their way is ignored, and a click with other commands replaces the
     * waiting ones: the last click wins. The waiting commands go out after the room took the
     * commands before, and `perform` gets that answer as `previous` (null for the first commands).
     * The waiting commands carry the values of their click, which can be older than a change from
     * another device, so `perform` must choose their version from `previous` (`planSend`). Every
     * command of the run goes out through the `perform` of the click that found the row idle.
     * After a refusal or an error the waiting commands are dropped.
     *
     * @param {string} key
     * @param {T} commands
     * @param {(commands: T, previous: A | null) => Promise<A | null | false>} perform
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
        /** @type {A | null | false} */
        let answer = await perform(row.sending, null);
        while (answer && row.next !== null) {
          row.sending = row.next;
          row.next = null;
          onChange(key, "sending");
          answer = await perform(row.sending, answer);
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
 * @typedef {{ type: string, entryVersion?: number }} RowCommand
 * @typedef {{ version: number }} RowAnswer
 * @typedef {{
 *   last: RowAnswer | null,
 *   basis: RowAnswer | null,
 *   checked: boolean,
 *   seenVersion: number,
 * }} Chain The commands a row sent in one run of the guard: the last answer, the last answer up to
 *   which the room checked the version of every command (`basis`), whether that is still true, and
 *   the version of the state the organiser saw in the row at the click that started the run
 *   (`seenVersion` in row-input.js).
 */

/**
 * True for a command that the room refuses when its match changed after the version it names:
 * a score or shoot-out correction (`expectedVersion`) and an undo that names its entry
 * (`entryVersion`). The room takes Anpfiff, Abpfiff and an undo without a name at any version.
 *
 * @param {RowCommand} command
 */
export const versionChecked = (command) =>
  command.type === "setScore" ||
  command.type === "setPenalties" ||
  (command.type === "undo" && command.entryVersion !== undefined);

/**
 * The chain of a click that found its row idle.
 *
 * @param {number} seenVersion The version of the state the organiser saw in the row at the click.
 * @returns {Chain}
 */
export const startChain = (seenVersion) => ({
  last: null,
  basis: null,
  checked: true,
  seenVersion,
});

/**
 * How the next command of a row goes out. An undo names the entry of the last answer, or the seen
 * version when it is the first command of the run. The room takes back the newest entry of the
 * match only when it is the named one or the match did not change after the named version, so it
 * does not take back a later entry of another device that the row did not show. A versioned
 * command goes with the version of `basis`: its answer holds only what the organiser saw and sent,
 * because the room checked every command up to it. Without a basis it goes with the seen version
 * of the click that started the run. An answer after an unchecked command (Anpfiff, Abpfiff) can
 * hold a change from another device that the organiser never saw, so its version would let a
 * waiting score overwrite that change. The cost is one refusal of the organiser's own chain, and a
 * retry saves it.
 *
 * @param {Chain} chain
 * @param {RowCommand} command
 */
export function planSend(chain, command) {
  return {
    command:
      command.type === "undo"
        ? { ...command, entryVersion: chain.last?.version ?? chain.seenVersion }
        : command,
    expectedVersion: chain.basis?.version ?? chain.seenVersion,
  };
}

/**
 * The chain after the room took `command` (as `planSend` planned it) with `answer`.
 *
 * @param {Chain} chain
 * @param {RowCommand} command
 * @param {RowAnswer} answer
 * @returns {Chain}
 */
export function chainAfter(chain, command, answer) {
  const checked = chain.checked && versionChecked(command);
  return { ...chain, last: answer, basis: checked ? answer : chain.basis, checked };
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
