import { defineConfig } from "vitest/config";

// The git hook tests spawn git and sh, so they run in plain Node, outside the Workers runtime of
// `vitest.config.ts`.
const HOOK_TIMEOUT = 15_000;

export default defineConfig({
  test: {
    include: ["test/hooks/*.hook.ts"],
    testTimeout: HOOK_TIMEOUT,
  },
});
