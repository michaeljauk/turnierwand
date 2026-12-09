import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import { forceRerunTriggers, MIGRATIONS_DIR, WRANGLER_CONFIG } from "../startup-files.ts";

/**
 * The project root is a path, and picomatch reads some characters of a path as glob syntax. The
 * config has to build its rerun triggers through `forceRerunTriggers`. In a root without such
 * characters a raw join gives the same list, so this test runs the config in a root that has them.
 */
const PROJECT = resolve(import.meta.dirname, "../..");
const CONFIG_FILE = join(PROJECT, "vitest.config.ts");
const ROOT_NAME = "r (x)[y]";

let scratch = "";
let root = "";

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "vitest-config-")));
  root = join(scratch, ROOT_NAME);
  mkdirSync(root);
  symlinkSync(join(PROJECT, MIGRATIONS_DIR), join(root, MIGRATIONS_DIR));
  symlinkSync(join(PROJECT, WRANGLER_CONFIG), join(root, WRANGLER_CONFIG));
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

type ConfigFactory = () => Promise<{ test: { forceRerunTriggers: string[] } }>;

async function loadConfigIn(directory: string) {
  const previous = process.cwd();
  process.chdir(directory);
  try {
    const { default: factory } = (await import(CONFIG_FILE)) as { default: ConfigFactory };
    return await factory();
  } finally {
    process.chdir(previous);
  }
}

describe("vitest.config.ts in a project root that holds glob syntax", () => {
  it("builds its rerun triggers with the function that escapes the root", async () => {
    const config = await loadConfigIn(root);

    expect(configDefaults.forceRerunTriggers.length).toBeGreaterThan(0);
    expect(config.test.forceRerunTriggers).toEqual(
      forceRerunTriggers({ root, defaults: configDefaults.forceRerunTriggers }),
    );
  });
});
