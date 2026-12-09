import type { Context } from "hono";
import type { AppEnv } from "./http";

/**
 * Versioned asset URLs. Pages name their CSS and JavaScript as `/v/<build>/css/app.css`, where
 * `<build>` is the asset version that `scripts/deploy.sh` sets as `__ASSET_VERSION__`: a content
 * hash of `public/` (`assetVersion` in scripts/deploy-checks.mjs). Other content gives another
 * URL, so the browser may keep an asset for a year (`immutable`) and never asks again; a deploy
 * from a changed working tree cannot put new content under an old URL. The pages themselves are
 * never cached (`renderPage`).
 *
 * The files stay at their plain paths in `public/` (`/js/core.js`); the Worker serves the
 * versioned path from the `ASSETS` binding. ES module imports are relative (`./core.js`), so a
 * module under `/v/<build>/js/` loads its imports from the same version.
 *
 * A deployment without an asset version (a self-hoster's own `wrangler deploy`, `wrangler dev`)
 * uses the version "dev" and answers with `no-cache`: nothing goes stale, the browser only
 * revalidates. Pages of a "dev" deployment also load every page normally (nav.js): without a
 * version, a page cannot tell that a deploy changed the modules it holds.
 */
declare const __ASSET_VERSION__: string | undefined;

const version = typeof __ASSET_VERSION__ === "string" ? __ASSET_VERSION__.trim() : "";

/** The asset version of this deployment, or "dev". */
export const BUILD = /^[0-9a-z]{4,40}$/.test(version) && version !== "dev" ? version : "dev";

/** `/css/app.css` gives `/v/<build>/css/app.css`. */
export const assetPath = (path: string): string => `/v/${BUILD}${path}`;

/**
 * Page modules and the modules they import, directly or through other modules. The page lists
 * them as `modulepreload`, so the browser fetches the whole module graph at once instead of one
 * level after the other. `test/app-speed.test.ts` checks this table against the `import`
 * statements in `public/js/`.
 */
export const MODULE_GRAPH: Readonly<Record<string, readonly string[]>> = {
  "account.js": [
    "core.js",
    "fields.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "nav.js",
    "page.js",
    "palette.js",
    "palette-core.js",
    "detail/structure.js",
    "webauthn.js",
  ],
  "admin-list.js": [
    "core.js",
    "fields.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "nav.js",
    "page.js",
    "palette.js",
    "palette-core.js",
    "detail/structure.js",
    "slug.js",
    "start-time.js",
    "template-copy.js",
    "template-copy-core.js",
  ],
  "admin.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "activity.js",
    "adopt-answer.js",
    "command-sender.js",
    "finish-score.js",
    "publish-problems.js",
    "live-pool.js",
    "live.js",
    "page.js",
    "nav.js",
    "palette.js",
    "palette-core.js",
    "team-list.js",
    "team-name.js",
    "team-rename.js",
    "team-row.js",
    "toast.js",
    "toast-action.js",
    "conflict-text.js",
    "match-move.js",
    "move-plan.js",
    "schedule-conflicts.js",
    "move-sheet.js",
    "template-copy.js",
    "template-copy-core.js",
    "start-time.js",
    "fields.js",
    "groups-plan.js",
    "finals-form.js",
    "settings-form.js",
    "views.js",
    "empty-states.js",
    "qr.js",
    "helper-view.js",
    "detail/helper-form.js",
    "detail/next-actions.js",
    "detail/overview.js",
    "detail/overview-model.js",
    "detail/parts.js",
    "detail/readiness.js",
    "detail/row-dom.js",
    "detail/row-guard.js",
    "detail/row-input.js",
    "detail/structure.js",
    "match-rules.js",
    "expected-times.js",
    "forecast.js",
    "kick-off.js",
    "overdue.js",
  ],
  "auth.js": [
    "core.js",
    "fields.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "nav.js",
    "page.js",
    "policy.js",
    "webauthn.js",
  ],
  "embed.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "empty-states.js",
    "live.js",
    "views.js",
    "fields.js",
    "qr.js",
    "expected-times.js",
    "forecast.js",
    "kick-off.js",
    "overdue.js",
    "page.js",
  ],
  "helper.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "empty-states.js",
    "live.js",
    "optimistic.js",
    "policy.js",
    "adopt-answer.js",
    "helper-actions.js",
    "helper-view.js",
    "fields.js",
    "match-rules.js",
    "own-entries.js",
    "page.js",
    "penalty-entry.js",
    "send-step.js",
    "shown-result.js",
    "toast-action.js",
    "toast.js",
    "expected-times.js",
    "forecast.js",
    "kick-off.js",
    "overdue.js",
  ],
  "print.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "empty-states.js",
    "views.js",
    "fields.js",
    "qr.js",
    "expected-times.js",
    "kick-off.js",
  ],
  "public.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "empty-states.js",
    "live-pool.js",
    "live.js",
    "page.js",
    "nav.js",
    "views.js",
    "fields.js",
    "qr.js",
    "expected-times.js",
    "forecast.js",
    "kick-off.js",
    "overdue.js",
  ],
  "site.js": [
    "core.js",
    "fields.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "nav.js",
    "page.js",
  ],
  "tv.js": [
    "core.js",
    "error-text.js",
    "nav-core.js",
    "net.js",
    "round-name.js",
    "score.js",
    "vitals.js",
    "vitals-core.js",
    "empty-states.js",
    "live.js",
    "tv-layout.js",
    "tv-hall.js",
    "tv-panels.js",
    "tv-plan.js",
    "views.js",
    "fields.js",
    "qr.js",
    "expected-times.js",
    "forecast.js",
    "kick-off.js",
    "overdue.js",
    "page.js",
  ],
};

/**
 * The paths that a versioned URL may name. Every folder and file name is lowercase letters,
 * digits and hyphens, so a path cannot hold `..`, an empty segment or a dot file. Modules may sit
 * in subfolders (`js/detail/`); styles, fonts and images stay at their one level.
 */
const NAME = "[a-z0-9-]+";
const ASSET_PATH = new RegExp(
  `^/js/(?:${NAME}/)*${NAME}\\.js$|^/css/${NAME}\\.css$|^/fonts/${NAME}\\.woff2$|^/${NAME}\\.svg$`,
);

/** `immutable` for a year: the URL changes with every deploy. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * `GET /v/<build>/<path>`: the file `<path>` of `public/`. The current build is cached for a
 * year. Another version (a page from before a deploy) still gets the current file, but only with
 * `no-cache`, so no browser keeps it under the old URL.
 */
export async function serveVersionedAsset(c: Context<AppEnv>): Promise<Response> {
  const url = new URL(c.req.url);
  const match = /^\/v\/([0-9a-z]{1,40})(\/.+)$/.exec(url.pathname);
  if (!match) return c.notFound();
  const [, version, path] = match as unknown as [string, string, string];
  // Only CSS, JavaScript (also in subfolders), the fonts that app.css names and images: the
  // asset folder holds nothing else that a page loads.
  if (!ASSET_PATH.test(path)) return c.notFound();
  // A config without the binding (an instance config from before this version): the plain path
  // is a static file, so the page keeps its CSS and JavaScript. scripts/deploy.sh refuses such a
  // config; this covers a deploy without it.
  const assets = c.env.ASSETS as Fetcher | undefined;
  if (!assets) {
    return new Response(null, {
      status: 307,
      headers: { Location: path, "Cache-Control": "no-store" },
    });
  }
  // The ETag check of the asset layer stays: a "dev" or older asset is revalidated, not resent.
  const conditional = c.req.header("if-none-match");
  const file = await assets.fetch(
    new Request(new URL(path, url.origin), {
      headers: conditional ? { "if-none-match": conditional } : {},
    }),
  );
  if (file.status !== 200 && file.status !== 304) return c.notFound();
  const headers = new Headers(file.headers);
  headers.set("Cache-Control", version === BUILD && BUILD !== "dev" ? IMMUTABLE : "no-cache");
  // A module may be imported from another page of this site only.
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(file.status === 304 ? null : file.body, { status: file.status, headers });
}
