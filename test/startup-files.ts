/**
 * The files that vitest.config.ts reads at startup, relative to the project root. No test imports
 * them, so they are not in the module graph that `vitest --changed` follows. The config lists them
 * as rerun triggers, and test/rerun-triggers.test.ts matches them against the triggers.
 */
export const MIGRATIONS_DIR = "migrations";
export const WRANGLER_CONFIG = "wrangler.jsonc";

const GLOB_METACHARACTERS = /[\\()[\]{}*?!+@|]/g;

/** Backslash-escapes the characters that picomatch reads as glob syntax, so a path matches literally. */
export function escapeGlob(path: string): string {
  return path.replace(GLOB_METACHARACTERS, "\\$&");
}

/**
 * The startup files as rerun triggers. Vitest matches the triggers against absolute paths. They are
 * anchored at the project root, so that a folder named migrations elsewhere (node_modules, fixtures) or
 * a nested wrangler.jsonc does not rerun every test. The root is escaped: it is a path, not a pattern.
 */
export function startupRerunTriggers(root: string): string[] {
  const escapedRoot = escapeGlob(root);
  return [`${escapedRoot}/${MIGRATIONS_DIR}/**`, `${escapedRoot}/${WRANGLER_CONFIG}`];
}

/**
 * The whole `forceRerunTriggers` list of the vitest config for a project root: the vitest defaults and
 * the startup files. The config calls only this function, so no join of a path into a glob lives outside it.
 */
export function forceRerunTriggers({
  root,
  defaults,
}: {
  root: string;
  defaults: string[];
}): string[] {
  return [...defaults, ...startupRerunTriggers(root)];
}
