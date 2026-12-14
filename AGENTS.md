# AGENTS.md

Guidance for AI coding agents (Codex, Claude Code, Cursor, Copilot and others) working on this
repository. Humans: see [CONTRIBUTING.md](CONTRIBUTING.md).

## What this is

turnierwand plans football tournaments: group stage, placement and knockout matches, live result
entry, a public plan and a TV view. It runs as one Cloudflare Worker on the Workers Free plan and is
self-hosted. Live tournament state lives in one SQLite Durable Object per tournament
(`TournamentRoom`); the registry (orgs, users, tournaments) lives in D1.

## Commands

```sh
pnpm install
pnpm dev               # wrangler dev on http://localhost:8787
pnpm db:migrate:local  # apply D1 migrations to the local database
pnpm check             # format check, lint, typecheck, tests: run before every commit
pnpm test              # Vitest inside the Workers runtime
pnpm test:property     # property tests (fast-check), warn mode: not part of check
pnpm cf-typegen        # regenerate worker-configuration.d.ts after changing wrangler.jsonc
```

Local secrets live in `.dev.vars`. Never commit `.dev.vars` or `wrangler.local.jsonc`.

## Layout

| Path                     | Content                                             |
| ------------------------ | --------------------------------------------------- |
| `src/index.tsx`          | Hono app and Worker entry                           |
| `src/tournament-room.ts` | `TournamentRoom` Durable Object, one per tournament |
| `src/i18n/`              | Message catalogs. `en.ts` defines the shape         |
| `migrations/`            | D1 migrations (registry: orgs, users, tournaments)  |
| `test/`                  | Vitest tests with `@cloudflare/vitest-plugin`       |

## Rules

- **English in code.** Identifiers, types, comments, schema fields and commit messages are English.
- **UI is German first, with English.** Every user-facing string goes through `src/i18n/`. Add the
  key to `en.ts` and every other catalog; a test fails if catalogs differ.
- **Light mode only.** No `prefers-color-scheme` styles and no dark tokens.
- **No em dashes** in code, docs or UI text. Use a hyphen.
- **Free plan limits are design constraints.** 10 ms CPU per stateless request and 50 subrequests
  per invocation. Do not add a dependency or loop that assumes the Paid plan.
- **Migrations are additive.** Add tables and columns. Do not drop or rename anything. Do not add
  `NOT NULL` without a default. The previous Worker must run on the new schema.
- **Tests with every change.** Add or update a test for each behavior change.
- **No real names.** Never name a real club, company or customer in code, tests, docs or commits.
  Use "FC Example" and similar placeholders.
- **Never read or print secret files:** `.dev.vars`, `wrangler.local.jsonc`, `~/.npmrc`.

## Commits and pull requests

- Conventional Commits, enforced by commitlint: `type(scope): description`, lowercase description,
  header and body lines at most 100 characters.
- Types: `feat`, `fix`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`, `perf`.
- Do not add `Co-Authored-By` trailers.
- Pull requests are squash-merged; the PR title becomes the commit message and must follow the same
  format.

## Stack migration: next time you touch this repo

Do these steps with your next change here. Each step is small and can go into its own PR.

1. Move pnpm from 10.32.1 to 12 (`packageManager` in package.json, then `pnpm-workspace.yaml` settings).
2. Move knip (and `boundaries`, once PR #14 is merged) from `warn-checks` to `checks` in the `baseline` job of `.github/workflows/ci.yml`
   after two weeks in warn mode with fewer than 10 percent false positives.
