import { configDefaults } from "vitest/config";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** The rerun triggers as vitest resolved them from the config. */
    forceRerunTriggers: string[];
    /** The vitest default rerun triggers, which the config extends. */
    defaultRerunTriggers: string[];
    /** The project root. `vitest --changed` matches the triggers against absolute paths below it. */
    root: string;
  }
}

/**
 * Runs in Node before the tests. The tests run in the Workers runtime and cannot load the config,
 * so this hands them the values of the resolved config that `vitest --changed` uses.
 */
export default function setup(project: TestProject): void {
  project.provide("forceRerunTriggers", [...project.vitest.config.forceRerunTriggers]);
  project.provide("defaultRerunTriggers", [...configDefaults.forceRerunTriggers]);
  project.provide("root", project.vitest.config.root);
}
