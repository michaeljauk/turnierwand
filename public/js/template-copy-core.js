// "Als Vorlage verwenden": the decisions of the copy form. Pure, so that a test can run them
// without a page; template-copy.js is the glue.

import { startProblem } from "./start-time.js";

/** The longest tournament name the server takes. */
export const NAME_MAX = 120;

/**
 * The name the form suggests: the source's name with the copy word, within the name limit. A
 * copy of a copy gets the word once.
 * @param {string} name
 * @param {string} suffix
 */
export function copyName(name, suffix) {
  if (name.endsWith(` ${suffix}`)) return name;
  return `${name.slice(0, NAME_MAX - suffix.length - 1)} ${suffix}`;
}

/**
 * What is wrong with the form, as the name of the wrong field, or null. The name comes first:
 * the organiser fixes the fields from top to bottom.
 * @param {{ name: string, date: string }} values
 * @returns {"name" | "date" | null}
 */
export function copyProblem({ name, date }) {
  if (name.trim() === "") return "name";
  if (startProblem({ date, time: "00:00" }) === "date") return "date";
  return null;
}

/**
 * @typedef {{ name: string, date: string, teams: boolean }} CopyValues
 * @typedef {{ problem: "name" | "date" } | { busy: true } | { refused: unknown }} CopyView
 * @typedef {{
 *   send: (body: CopyValues) => Promise<{ status: number, body: any }>,
 *   open: (slug: string) => void,
 *   show: (view: CopyView) => void,
 * }} CopyDeps
 */

/**
 * One copy: check the form, send it once, then open the new tournament or show the refusal. A
 * second submit while the first is on its way sends nothing.
 * @param {CopyDeps} deps
 * @returns {(values: CopyValues) => Promise<void>}
 */
export function createCopier({ send, open, show }) {
  let busy = false;
  return async (values) => {
    if (busy) return;
    const problem = copyProblem(values);
    if (problem) {
      show({ problem });
      return;
    }
    busy = true;
    show({ busy: true });
    try {
      const res = await send({ name: values.name.trim(), date: values.date, teams: values.teams });
      const slug = res.status === 200 ? res.body?.data?.slug : undefined;
      if (typeof slug === "string") open(slug);
      else show({ refused: res.body });
    } finally {
      busy = false;
    }
  };
}
