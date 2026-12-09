// The address name of a tournament. It is made from the tournament name while the organiser types
// and can be changed by hand. Pure, so that a test can run it without a page.

const MAX_LENGTH = 64;
const GERMAN_LETTERS = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/**
 * An address name from a tournament name: lowercase letters, digits and single hyphens.
 * @param {string} name
 */
export function slugFromName(name) {
  return name
    .toLowerCase()
    .replace(
      /[äöüß]/g,
      (letter) => GERMAN_LETTERS[/** @type {keyof typeof GERMAN_LETTERS} */ (letter)],
    )
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, "");
}

/**
 * What is wrong with an address name, as a key of the page text, or null. The rules are those of
 * the server: lowercase letters, digits and hyphens, no hyphen at either end, 64 characters.
 * @param {string} slug
 * @returns {"empty" | "tooLong" | "characters" | "edges" | null}
 */
export function slugProblem(slug) {
  if (slug === "") return "empty";
  if (slug.length > MAX_LENGTH) return "tooLong";
  if (/[^a-z0-9-]/.test(slug)) return "characters";
  if (slug.startsWith("-") || slug.endsWith("-")) return "edges";
  return null;
}

/**
 * The address while the organiser types. It follows the name until the organiser edits it; an
 * empty edited address follows the name again.
 * @typedef {{ name: string, slug: string, edited: boolean }} SlugState
 */

/** @type {SlugState} */
export const EMPTY_SLUG_STATE = { name: "", slug: "", edited: false };

/**
 * @param {SlugState} state
 * @param {string} name
 * @returns {SlugState}
 */
export const typeName = (state, name) => ({
  name,
  slug: state.edited ? state.slug : slugFromName(name),
  edited: state.edited,
});

/**
 * @param {SlugState} state
 * @param {string} slug
 * @returns {SlugState}
 */
export const typeSlug = (state, slug) =>
  slug === ""
    ? { name: state.name, slug: slugFromName(state.name), edited: false }
    : { name: state.name, slug, edited: true };

/**
 * The address names to try for `base`, in order: `base`, then `base-2`, `base-3` up to `base-99`,
 * each shortened so that the number fits into 64 characters.
 * @param {string} base
 * @returns {string[]}
 */
export function slugCandidates(base) {
  const candidates = [];
  for (let n = 1; n < 100; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    candidates.push(`${base.slice(0, MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`);
  }
  return candidates;
}

/**
 * The first of the `slugCandidates` of `base` that `taken` does not hold. Null when all 99 are
 * taken.
 * @param {string} base
 * @param {ReadonlySet<string>} taken
 * @returns {string | null}
 */
export function freeSlug(base, taken) {
  return slugCandidates(base).find((slug) => !taken.has(slug)) ?? null;
}
