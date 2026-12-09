// Sends one organiser command with the version the page holds, and answers what the page must do
// with the result. Every effect comes in through `deps`, so a test can run it without a page.

import { adoptAnswer } from "./adopt-answer.js";

/**
 * @typedef {{ version: number, code?: string }} Body The JSON of an answer: a version, or an error code.
 * @typedef {{ status: number, body: Body | null }} Reply
 * @typedef {{ version: number }} Versioned
 * @typedef {{
 *   quiet?: boolean,
 *   reload?: boolean,
 *   expectedVersion?: number,
 *   onStatus?: (status: number) => void,
 *   undo?: boolean,
 * }} SendOptions
 */

/**
 * Refusals because another device changed what the command builds on: a stale version, and an
 * undo whose named entry is no longer the newest of its match. The answer carries the new state.
 */
const CONFLICTS = new Set(["versionConflict", "undoStale"]);

/**
 * @template {Versioned} Snap
 * @param {{
 *   post: (command: object) => Promise<Reply>,
 *   getSnap: () => Snap,
 *   setSnap: (snap: Snap) => void,
 *   reload: () => Promise<void>,
 *   settle?: (body: Body | null) => Promise<void>,
 *   showReloaded: () => void,
 *   showSaved: () => void,
 *   showConflict: (command: object, options: SendOptions) => void,
 *   showProblem: (body: Body | null) => void,
 * }} deps
 */
export function createSender({
  post,
  getSnap,
  setSnap,
  reload,
  settle = () => reload(),
  showReloaded,
  showSaved,
  showConflict,
  showProblem,
}) {
  /**
   * Runs one command with the current version. Answers the command answer, or null after it showed
   * the problem in plain words. `options.quiet` skips the "saved" notice; `options.reload: false`
   * keeps the view (the caller already shows the change) and takes the new version. When someone
   * else wrote in between, it loads the state again and draws it (`showReloaded`). `settle` takes
   * the snapshot an answer carries, and loads the state only when the answer has none.
   * `options.expectedVersion` replaces the current version: for a command that undoes an earlier
   * one, and for a command of a results row that builds on an older state (`planSend`).
   * After a conflict (`CONFLICTS`) it takes the state the answer carries and calls `showConflict`
   * with the refused command and the options, so the page can keep what the organiser typed and
   * word the notice; `options.undo` marks a command that takes back an earlier one. `options.onStatus`
   * hears the HTTP status of the answer (0 for none) before anything else happens with it, so a
   * results row can tell whether the room took its command (`undoNamedAfter`).
   *
   * @param {object} command
   * @param {SendOptions} [options]
   * @returns {Promise<Body | null>}
   */
  return async function send(command, options = {}) {
    const sentVersion = options.expectedVersion ?? getSnap().version;
    const res = await post({ ...command, expectedVersion: sentVersion });
    options.onStatus?.(res.status);
    if (res.status === 200 && res.body) {
      const kept = options.reload === false ? adoptAnswer(getSnap(), res.body, sentVersion) : null;
      if (kept) setSnap(kept.snap);
      if (!kept) await settle(res.body);
      else if (kept.reload) await settle(res.body);
      if (kept?.reload) showReloaded();
      if (!options.quiet) showSaved();
      return res.body;
    }
    if (res.status === 409 && CONFLICTS.has(res.body?.code ?? "")) {
      await settle(res.body);
      showConflict(command, options);
      return null;
    }
    showProblem(res.body);
    return null;
  };
}
