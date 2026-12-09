import { env } from "cloudflare:workers";
import picomatch from "picomatch";
import { describe, expect, inject, it } from "vitest";
import {
  escapeGlob,
  forceRerunTriggers,
  MIGRATIONS_DIR,
  startupRerunTriggers,
  WRANGLER_CONFIG,
} from "./startup-files";

/**
 * `vitest --changed` (the pre-push hook) follows the module graph. The files that the config reads at
 * startup are not in it, so a change to one of them must match a rerun trigger. The triggers come from
 * the resolved config (test/global-setup.ts): a trigger that vitest ignores is not in the list.
 */
const root = inject("root");
const triggers = inject("forceRerunTriggers");
const defaults = inject("defaultRerunTriggers");

/** As vitest matches a changed file, an absolute path, against the triggers. */
const matcher = triggers.length > 0 ? picomatch(triggers, { dot: true }) : () => false;
const rerunsEverything = (file: string) => matcher(`${root}/${file}`);

/** The migrations the config read at startup, and the wrangler config. */
const startupFiles = [
  ...env.TEST_MIGRATIONS.map(({ name }) => `${MIGRATIONS_DIR}/${name}`),
  WRANGLER_CONFIG,
];

/** Other files: a change to one of them runs only the tests whose module graph reaches it. */
const otherFiles = [
  "src/tournament-room.ts",
  "test/room.test.ts",
  ".husky/pre-push",
  "node_modules/x/migrations/1.sql",
  "src/migrations/1.sql",
  `${MIGRATIONS_DIR}-old/1.sql`,
  `src/deep/${WRANGLER_CONFIG}`,
];

describe("vitest rerun triggers", () => {
  it("come from the one function that builds the list for the project root", () => {
    expect(defaults.length).toBeGreaterThan(0);
    expect(triggers).toEqual(forceRerunTriggers({ root, defaults }));
  });

  it("reads migrations at startup", () => {
    expect(env.TEST_MIGRATIONS.length).toBeGreaterThan(0);
  });

  it.each(startupFiles)("reruns every test when %s changes", (file) => {
    expect(rerunsEverything(file)).toBe(true);
  });

  it.each(otherFiles)("runs only the affected tests when %s changes", (file) => {
    expect(rerunsEverything(file)).toBe(false);
  });
});

/** Project roots whose characters picomatch reads as glob syntax. */
const specialRoots = [
  "/Users/a/proj (copy)",
  "/Users/a/p{1,2}j",
  "/Users/a/+(x)",
  "/Users/a/[x]",
  "/Users/a/a*b",
  "/Users/a/what?",
  "/Users/a/!neg",
  "/Users/a/@(x)",
  "/Users/a/a|b",
  "/Users/a/back\\slash",
];

describe("rerun triggers for a project root that holds glob syntax", () => {
  describe.each(specialRoots)("root %s", (specialRoot) => {
    const matches = picomatch(startupRerunTriggers(specialRoot), { dot: true });

    it.each(startupFiles)("reruns every test when %s changes", (file) => {
      expect(matches(`${specialRoot}/${file}`)).toBe(true);
    });

    it.each(otherFiles)("runs only the affected tests when %s changes", (file) => {
      expect(matches(`${specialRoot}/${file}`)).toBe(false);
    });
  });

  it("does not let a glob character in the root match another folder", () => {
    const matches = picomatch(startupRerunTriggers("/Users/a/a*b"), { dot: true });
    expect(matches(`/Users/a/aXb/${MIGRATIONS_DIR}/1.sql`)).toBe(false);
  });

  it("does not let a bracket class in the root match the wrangler config of another folder", () => {
    const matches = picomatch(startupRerunTriggers("/Users/a/[x]"), { dot: true });
    expect(matches(`/Users/a/x/${WRANGLER_CONFIG}`)).toBe(false);
  });

  it("does not let a question mark in the root match another character", () => {
    const matches = picomatch(startupRerunTriggers("/Users/a/what?"), { dot: true });
    expect(matches(`/Users/a/whatX/${MIGRATIONS_DIR}/1.sql`)).toBe(false);
  });

  describe.each(specialRoots)("full trigger list for root %s", (specialRoot) => {
    const matches = picomatch(forceRerunTriggers({ root: specialRoot, defaults }), { dot: true });

    it.each(startupFiles)("reruns every test when %s changes", (file) => {
      expect(matches(`${specialRoot}/${file}`)).toBe(true);
    });

    it.each(otherFiles)("runs only the affected tests when %s changes", (file) => {
      expect(matches(`${specialRoot}/${file}`)).toBe(false);
    });
  });

  it("escapes a metacharacter once", () => {
    expect(escapeGlob("/a/(b)")).toBe("/a/\\(b\\)");
  });
});
