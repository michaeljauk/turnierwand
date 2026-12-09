// Reads and writes the inputs of one results row for `row-input.js`. It takes elements as
// arguments and touches no page state, so a test runs it on a row of its own.

/**
 * @typedef {{
 *   getAttribute(name: string): string | null,
 *   setAttribute(name: string, value: string): void,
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
 * What the organiser did in a results row: what each input showed when the row was drawn, what
 * was typed since, and the control with the focus.
 *
 * @param {Row} row
 * @param {Control | null} active The element that has the focus in the page.
 */
export function readRowInput(row, active) {
  const fields = inputsOf(row);
  const focused = controlsOf(row).find((control) => control === active);
  return {
    key: row.dataset.key ?? "",
    shown: valuesOf(fields, (field) => field.defaultValue),
    typed: valuesOf(
      fields.filter((field) => field.value !== field.defaultValue),
      (field) => field.value,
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
 * Gives a fresh row back what `keepRowInput` decided to keep: typed values and focus. With
 * `shown`, each input counts as drawn with its value from `shown` (its `value` attribute, which
 * `readRowInput` reads as `defaultValue`) and shows it unless a value was typed.
 *
 * @param {Row} row
 * @param {{
 *   typed: Record<string, string>,
 *   shown?: Record<string, string>,
 *   focus: string | null,
 * }} kept
 */
export function writeRowInput(row, { typed, shown, focus }) {
  for (const field of inputsOf(row)) {
    const name = controlId(field);
    const drawn = shown?.[name];
    if (drawn !== undefined) field.setAttribute("value", drawn);
    const value = typed[name] ?? drawn;
    if (value !== undefined) field.value = value;
  }
  controlsOf(row)
    .find((candidate) => controlId(candidate) === focus)
    ?.focus();
}
