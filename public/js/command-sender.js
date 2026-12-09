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
 *   previous?: Body | null,
 * }} SendOptions
 */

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
 *   showConflict: (command: object, previous: Body | null) => void,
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
   * `options.expectedVersion` replaces the current version for a command that undoes an earlier
   * one. `options.previous` is the answer of the command this one follows in a chain: the command
   * goes with the version of that answer, not with a newer version the page got meanwhile, so the
   * room refuses it when another device changed its subject after that answer. `showConflict` gets
   * the refused command and `options.previous`, so the page can keep what was typed for it.
   *
   * @param {object} command
   * @param {SendOptions} [options]
   * @returns {Promise<Body | null>}
   */
  return async function send(command, options = {}) {
    const sentVersion = options.expectedVersion ?? options.previous?.version ?? getSnap().version;
    const res = await post({ ...command, expectedVersion: sentVersion });
    if (res.status === 200 && res.body) {
      const kept = options.reload === false ? adoptAnswer(getSnap(), res.body, sentVersion) : null;
      if (kept) setSnap(kept.snap);
      if (!kept) await settle(res.body);
      else if (kept.reload) await settle(res.body);
      if (kept?.reload) showReloaded();
      if (!options.quiet) showSaved();
      return res.body;
    }
    if (res.status === 409 && res.body?.code === "versionConflict") {
      await settle(res.body);
      showConflict(command, options.previous ?? null);
      return null;
    }
    showProblem(res.body);
    return null;
  };
}
