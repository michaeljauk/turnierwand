/**
 * The files that vitest.config.ts reads at startup, relative to the project root. No test imports
 * them, so they are not in the module graph that `vitest --changed` follows. The config lists them
 * as rerun triggers, and test/rerun-triggers.test.ts matches them against the triggers.
 */
export const MIGRATIONS_DIR = "migrations";
export const WRANGLER_CONFIG = "wrangler.jsonc";
