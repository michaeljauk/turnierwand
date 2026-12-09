// Reads and writes the inputs of one results row for `row-input.js`. It takes elements as
// arguments and touches no page state, so a test runs it on a row of its own. A typed input carries
// what it replaces in `data-over` and `data-over-version`; an input without them is not typed.

/**
 * @typedef {{
 *   getAttribute(name: string): string | null,
 *   setAttribute(name: string, value: string): void,
 *   removeAttribute(name: string): void,
 *   textContent: string | null,
 *   focus(): void,
 * }} Control An input or a button of a row; the page passes DOM elements.
 * @typedef {Control & { value: string, defaultValue: string }} Field An input of a row.
 * @typedef {{
 *   dataset: Record<string, string | undefined>,
 *   querySelectorAll(selector: string): Iterable<Control>,
 * }} Row A results row.
 */

/**
 * Names a control across a redraw: an input by its name, a button by its label.
 *
 * @param {Control} control
 */
export const controlId = (control) => control.getAttribute("name") || control.textContent || "";

/** @param {Row} row */
const inputsOf = (row) => /** @type {Field[]} */ ([...row.querySelectorAll("input")]);

/** @typedef {import("./row-input.js").Over} Over */

/**
 * What a typed input replaces, or null for an input that is not typed.
 *
 * @param {Field} field
 * @returns {Over | null}
 */
export function overOf(field) {
  const value = field.getAttribute("data-over");
  if (value === null) return null;
  return { value, version: Number(field.getAttribute("data-over-version")) };
}

/**
 * Marks an input as typed with what it replaces, or as not typed (null).
 *
 * @param {Field} field
 * @param {Over | null} over
 */
export function markTyped(field, over) {
  if (over === null) {
    field.removeAttribute("data-over");
    field.removeAttribute("data-over-version");
    return;
  }
  field.setAttribute("data-over", over.value);
  field.setAttribute("data-over-version", String(over.version));
}

/**
 * The controls of a row: its inputs, then its buttons.
 *
 * @param {Row} row
 */
const controlsOf = (row) => [...inputsOf(row), ...row.querySelectorAll("button")];

/**
 * The value of each input by its control name.
 *
 * @param {Field[]} fields
 * @param {(field: Field) => string} valueOf
 */
const valuesOf = (fields, valueOf) =>
  Object.fromEntries(fields.map((field) => [controlId(field), valueOf(field)]));

/**
 * What the organiser did in a results row: what each input showed when the row was drawn, the
 * inputs the organiser typed with their values and what each replaces, and the control with the
 * focus.
 *
 * @param {Row} row
 * @param {Control | null} active The element that has the focus in the page.
 * @returns {import("./row-input.js").RowInput}
 */
export function readRowInput(row, active) {
  const fields = inputsOf(row);
  const typed = fields.filter((field) => overOf(field) !== null);
  const focused = controlsOf(row).find((control) => control === active);
  return {
    key: row.dataset.key ?? "",
    shown: valuesOf(fields, (field) => field.defaultValue),
    typed: valuesOf(typed, (field) => field.value),
    over: Object.fromEntries(
      typed.map((field) => [controlId(field), /** @type {Over} */ (overOf(field))]),
    ),
    focus: focused ? controlId(focused) : null,
  };
}

/**
 * The key of a fresh row and what its inputs show.
 *
 * @param {Row} row
 */
export const freshRowOf = (row) => ({
  key: row.dataset.key ?? "",
  values: valuesOf(inputsOf(row), (field) => field.value),
});

/**
 * Gives a row the typed values that `row-input.js` decided to keep, with what each replaces, and
 * the focus. Every other input is not typed and keeps what it shows.
 *
 * @param {Row} row
 * @param {{ typed: Record<string, string>, over: Record<string, Over>, focus: string | null }} kept
 */
export function writeRowInput(row, { typed, over, focus }) {
  for (const field of inputsOf(row)) {
    const name = controlId(field);
    const value = typed[name];
    markTyped(field, value === undefined ? null : (over[name] ?? null));
    if (value !== undefined) field.value = value;
  }
  controlsOf(row)
    .find((candidate) => controlId(candidate) === focus)
    ?.focus();
}
