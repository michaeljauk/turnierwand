import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The pre-push hook checks, before it runs vitest, that `origin/main` exists and shares history with HEAD.
 * Each test builds throwaway repos and runs the real hook with a stub `pnpm`, so the hint text per case is
 * tested without a vitest run.
 */
const HOOK = resolve(import.meta.dirname, "../../.husky/pre-push");
const gitAvailable = spawnSync("git", ["--version"]).status === 0;

const BASE_BRANCH = "origin/main";
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "hook test",
  GIT_AUTHOR_EMAIL: "hook@test.invalid",
  GIT_COMMITTER_NAME: "hook test",
  GIT_COMMITTER_EMAIL: "hook@test.invalid",
};

/** The caller's environment without any GIT_* variable: a GIT_DIR of the caller must not redirect the throwaway repos. */
function cleanEnv(caller: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(caller).filter(([key]) => !key.startsWith("GIT_")));
}

let scratch = "";
let stubDir = "";
let stubLog = "";

/** The helpers that build the throwaway repos and run the hook, for the environment of one caller. */
function createHarness(caller: NodeJS.ProcessEnv) {
  const env = () => ({ ...cleanEnv(caller), ...GIT_ENV });

  function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      env: env(),
      encoding: "utf8",
    }).trim();
  }

  function commit(cwd: string, message: string): string {
    git(cwd, "commit", "--allow-empty", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
  }

  function newRepo(name: string): string {
    const dir = join(scratch, name);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", dir], { env: env() });
    return dir;
  }

  /** Runs the hook in `cwd`; `pnpm` is the stub that records its arguments. */
  function runHook(cwd: string): { status: number | null; stderr: string; pnpmCalls: string } {
    writeFileSync(stubLog, "");
    const result = spawnSync("sh", [HOOK], {
      cwd,
      encoding: "utf8",
      env: { ...env(), PATH: `${stubDir}${delimiter}${process.env.PATH}`, STUB_LOG: stubLog },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      pnpmCalls: readFileSync(stubLog, "utf8"),
    };
  }

  return { git, commit, newRepo, runHook };
}

const { git, commit, newRepo, runHook } = createHarness(process.env);

beforeAll(() => {
  if (!gitAvailable) return;
  scratch = mkdtempSync(join(tmpdir(), "pre-push-hook-"));
  stubDir = join(scratch, "bin");
  stubLog = join(scratch, "pnpm-calls.log");
  const stub = join(stubDir, "pnpm");
  mkdirSync(stubDir);
  writeFileSync(stub, '#!/bin/sh\necho "$@" >> "$STUB_LOG"\n');
  chmodSync(stub, 0o755);
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe.skipIf(!gitAvailable)("pre-push hook", () => {
  it("asks for a fetch when origin/main is missing", () => {
    const repo = newRepo("no-base");
    commit(repo, "first");

    const result = runHook(repo);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("origin/main is missing, run git fetch origin main");
    expect(result.pnpmCalls).toBe("");
  });

  it("runs the tests that the changes reach when origin/main shares history with HEAD", () => {
    const repo = newRepo("shared");
    const base = commit(repo, "first");
    git(repo, "update-ref", `refs/remotes/${BASE_BRANCH}`, base);
    commit(repo, "second");

    const result = runHook(repo);

    expect(result.status).toBe(0);
    expect(result.pnpmCalls).toBe(
      `exec vitest run --changed ${BASE_BRANCH} --passWithNoTests --maxWorkers=2\n`,
    );
  });

  it("names the missing history of a shallow clone", () => {
    const origin = newRepo("origin");
    const root = commit(origin, "root");
    commit(origin, "main tip");
    git(origin, "checkout", "--quiet", "-b", "feature", root);
    commit(origin, "feature tip");

    const clone = newRepo("shallow");
    git(clone, "fetch", "--quiet", "--depth", "1", origin, `main:refs/remotes/${BASE_BRANCH}`);
    git(clone, "fetch", "--quiet", "--depth", "1", origin, "feature");
    git(clone, "checkout", "--quiet", "--detach", "FETCH_HEAD");
    expect(git(clone, "rev-parse", "--is-shallow-repository")).toBe("true");

    const result = runHook(clone);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "share no history in this shallow clone, run git fetch --unshallow origin",
    );
    expect(result.pnpmCalls).toBe("");
  });

  it("names unrelated histories of a complete clone", () => {
    const repo = newRepo("unrelated");
    const base = commit(repo, "first");
    git(repo, "update-ref", `refs/remotes/${BASE_BRANCH}`, base);
    git(repo, "checkout", "--quiet", "--orphan", "other");
    commit(repo, "unrelated root");
    expect(git(repo, "rev-parse", "--is-shallow-repository")).toBe("false");

    const result = runHook(repo);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("have no common history, run git fetch origin main");
    expect(result.stderr).not.toContain("shallow");
    expect(result.pnpmCalls).toBe("");
  });

  /**
   * Variables that a git hook or a wrapping tool leaves in the environment, each with a value that breaks git.
   * The hook itself keeps the environment it gets, as git sets it for a hook; these rows check that the test
   * harness hands the hook an environment without them.
   */
  const CALLER_GIT_VARIABLES = {
    GIT_DIR: () => {
      const callerRepo = join(scratch, "caller.git");
      execFileSync("git", ["init", "--quiet", "--bare", callerRepo], {
        env: cleanEnv(process.env),
      });
      return callerRepo;
    },
    GIT_WORK_TREE: () => join(scratch, "caller-work-tree-that-does-not-exist"),
    GIT_INDEX_FILE: () => {
      const brokenIndex = join(scratch, "caller-index");
      writeFileSync(brokenIndex, "not an index");
      return brokenIndex;
    },
  };

  it.each(Object.keys(CALLER_GIT_VARIABLES) as (keyof typeof CALLER_GIT_VARIABLES)[])(
    "builds the test repos without %s of the caller",
    (variable) => {
      const harness = createHarness({
        ...process.env,
        [variable]: CALLER_GIT_VARIABLES[variable](),
      });
      const repo = harness.newRepo(`under-caller-${variable}`);
      const base = harness.commit(repo, "first");
      harness.git(repo, "update-ref", `refs/remotes/${BASE_BRANCH}`, base);
      harness.commit(repo, "second");

      const result = harness.runHook(repo);

      expect(result.status).toBe(0);
      expect(result.pnpmCalls).toContain(`--changed ${BASE_BRANCH}`);
    },
  );
});
