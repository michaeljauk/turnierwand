// Types of error-text.js for the tests. Not used by the pages.

/** What a page passes in besides the catalog (`nounSlots` in fields.js gives `slots`). */
export interface ErrorOptions {
  label?: (subject: string) => string | null;
  slots?: { noun: string; nouns: string };
}

export interface ErrorUi {
  errors: Record<string, string>;
  issueTexts: Record<string, string>;
  common: { errorGeneric: string };
}
export function errorMessage(
  body: { code?: string; issues?: { code: string; subject?: string }[] } | null | undefined,
  ui: ErrorUi,
  options?: ErrorOptions,
): string;
export function issueItems(
  issues: { code: string; severity: string; subject?: string }[],
  ui: Pick<ErrorUi, "issueTexts"> & { issues: { unknown: string } },
  options?: ErrorOptions,
): { severity: string; line: string }[];
export function conflictNotice(
  refused: { command: { type: string }; undo?: boolean },
  ui: {
    errors: { versionConflict: string };
    schedule: { moveConflict: string; undoConflict: string };
    results: { undoConflict: string };
  },
): string;
