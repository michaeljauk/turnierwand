import { describe, expect, it } from "vitest";

/** The vitest config as text, read by Vite at test time. */
const [config = ""] = Object.values(
  import.meta.glob<string>("../vitest.config.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/**
 * The paths that the config reads at startup. These are not in the module graph, so `vitest --changed`
 * (the pre-push hook) skips every test when only one of them changes.
 * Limits: the regexes find only the two literal forms below, and a trigger counts as covering a path when
 * the pattern text contains the path's name. It does not evaluate the glob.
 */
const STARTUP_PATH_FORMS = [/readD1Migrations\(\s*"\.\/([^"]+)"/g, /configPath:\s*"\.\/([^"]+)"/g];

const startupPaths = STARTUP_PATH_FORMS.flatMap((form) =>
  [...config.matchAll(form)].map((match) => match[1] ?? ""),
);

const triggerList = /forceRerunTriggers:\s*\[([^\]]*)\]/.exec(config)?.[1] ?? "";
const triggers = [...triggerList.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");

describe("vitest rerun triggers", () => {
  it("finds the startup paths and the triggers in the config", () => {
    expect(startupPaths).toEqual(["migrations", "wrangler.jsonc"]);
    expect(triggers.length).toBeGreaterThan(0);
  });

  it.each(startupPaths)("reruns every test when %s changes", (path) => {
    expect(triggers.some((trigger) => trigger.includes(path))).toBe(true);
  });
});
