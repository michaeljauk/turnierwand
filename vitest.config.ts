import { join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { MIGRATIONS_DIR, WRANGLER_CONFIG } from "./test/startup-files.ts";

// The build sets the commit and the asset version (scripts/deploy.sh) at deploy time; tests use
// fixed values.
const BUILD_COMMIT = '"testcommit1234"';
const ASSET_VERSION = '"a1b2c3d4e5f6"';
// The default 5 s fails tests on a loaded machine, e.g. in the pre-push hook.
const TEST_TIMEOUT = 30_000;
// Vitest matches the triggers against absolute paths. Anchor the migrations trigger at the project root,
// so that a folder named migrations elsewhere (node_modules, fixtures) does not rerun every test.
const MIGRATIONS_TRIGGER = join(process.cwd(), MIGRATIONS_DIR, "**");

export default defineConfig(async () => {
  const migrations = await readD1Migrations(`./${MIGRATIONS_DIR}`);
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: `./${WRANGLER_CONFIG}` },
        miniflare: {
          // Tests reach no real host.
          outboundService() {
            return new Response("no network in tests", { status: 502 });
          },
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values. Real deployments set these as secrets.
            SESSION_SECRET: "test-session-secret-with-at-least-32-chars",
            SETUP_TOKEN: "test-setup-token",
            PUBLIC_URL: "https://turnierwand.example",
          },
        },
      }),
    ],
    define: { __BUILD_COMMIT__: BUILD_COMMIT, __ASSET_VERSION__: ASSET_VERSION },
    test: {
      // `--changed` follows the module graph. The migrations and the wrangler config are read at startup
      // and are not in it, so a change to either must rerun every test.
      forceRerunTriggers: [
        ...configDefaults.forceRerunTriggers,
        MIGRATIONS_TRIGGER,
        "**/wrangler.jsonc",
      ],
      // Hands the rerun triggers of the resolved config to test/rerun-triggers.test.ts.
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      testTimeout: TEST_TIMEOUT,
      // Property tests have their own config and CI job (`pnpm test:property`).
      exclude: [...configDefaults.exclude, "test/property/**"],
      // The style sheet tests read public/css as text.
      css: { include: [/public\/css\/.*\.css/] },
    },
  };
});
