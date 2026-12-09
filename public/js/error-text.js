// The text a person reads when the server refused a request. Pure, so that a test can run it
// without a page.

/**
 * What a page passes in besides the catalog: how to name an issue subject (a team, a group) and
 * the tournament's words for a playing area (`nounSlots` in fields.js). A page without a
 * tournament passes neither.
 *
 * @typedef {object} ErrorOptions
 * @property {(subject: string) => string | null} [label]
 * @property {{ noun: string, nouns: string }} [slots]
 */

const NO_LABEL = () => null;

/**
 * The text with the tournament's word for a field in its `{noun}` and `{nouns}` slots. A text
 * with a slot and no words to fill it is a bug of the page, so it throws.
 *
 * @param {string} text
 * @param {{ noun: string, nouns: string } | undefined} slots
 */
function withNoun(text, slots) {
  if (!/\{nouns?\}/.test(text)) return text;
  if (!slots) throw new Error(`The text "${text}" needs the words of a playing area`);
  return text.replace(/\{(nouns?)\}/g, (_, slot) => slots[slot]);
}

/**
 * The sentence for a refused request: the catalog text of its code and, for a refused change,
 * the texts of its issues. The server's `message` and the issues' messages are developer text
 * with internal ids and never reach the page. An unknown code gets the generic sentence.
 *
 * @param {{ code?: string, issues?: { code: string, subject?: string }[] } | null | undefined} body
 * @param {{ errors: Record<string, string>, issueTexts: Record<string, string>, common: { errorGeneric: string } }} ui
 * @param {ErrorOptions} [options]
 * @returns {string}
 */
export function errorMessage(body, ui, options = {}) {
  const code = body?.code;
  const head =
    (code && Object.hasOwn(ui.errors, code) && ui.errors[code]) || ui.common.errorGeneric;
  return [withNoun(head, options.slots), ...issueLines(body?.issues ?? [], ui, options)].join(" ");
}

/**
 * The list items for a set of issues: one per line of `issueLines` (with the severity of its
 * issue) and, when an issue has no text in the catalog (a newer server), one last item with the
 * generic sentence, so that no issue disappears.
 *
 * @param {{ code: string, severity: string, subject?: string }[]} issues
 * @param {{ issueTexts: Record<string, string>, issues: { unknown: string } }} ui
 * @param {ErrorOptions} [options]
 * @returns {{ severity: string, line: string }[]}
 */
export function issueItems(issues, ui, options = {}) {
  const known = issues.flatMap((issue) =>
    issueLines([issue], ui, options).map((line) => ({
      severity: issue.severity,
      line,
    })),
  );
  const unknown = issues.find((issue) => !Object.hasOwn(ui.issueTexts, issue.code));
  return unknown ? [...known, { severity: unknown.severity, line: ui.issues.unknown }] : known;
}

/**
 * One line per issue, without repeats: the catalog text of its code and, when the subject has a
 * readable name, that name. Issues of an unknown code are left out.
 *
 * @param {{ code: string, subject?: string }[]} issues
 * @param {{ issueTexts: Record<string, string> }} ui
 * @param {ErrorOptions} [options]
 * @returns {string[]}
 */
function issueLines(issues, ui, { label = NO_LABEL, slots } = {}) {
  const lines = new Set();
  for (const issue of issues) {
    if (!Object.hasOwn(ui.issueTexts, issue.code)) continue;
    const name = issue.subject === undefined ? null : label(issue.subject);
    const text = withNoun(ui.issueTexts[issue.code], slots);
    lines.add(name ? `${text} (${name})` : text);
  }
  return [...lines];
}

/**
 * The notice after the room refused an organiser command because the tournament changed since the
 * version it named (a version conflict, a stale undo). Each says that the page now shows the
 * room's state. A move saves at once, so it asks for nothing. A refused undo of a move says only
 * that the undo did not work: another organiser may have changed or restored the plan. A refused
 * undo of a results row names both causes, a newer entry and an own undo that already arrived with
 * a lost answer, and warns that another undo takes back the newest entry, also a helper's.
 *
 * @param {{ command: { type: string }, undo?: boolean }} refused `undo`: the command takes back an
 *   earlier move of the organiser (an undo of a results row is `type: "undo"`).
 * @param {{
 *   errors: { versionConflict: string },
 *   schedule: { moveConflict: string, undoConflict: string },
 *   results: { undoConflict: string },
 * }} ui
 * @returns {string}
 */
export function conflictNotice({ command, undo = false }, ui) {
  if (command.type === "reorderMatches") {
    return undo ? ui.schedule.undoConflict : ui.schedule.moveConflict;
  }
  if (command.type === "undo") return ui.results.undoConflict;
  return ui.errors.versionConflict;
}
