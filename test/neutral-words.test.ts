import { describe, expect, it } from "vitest";
import { matchTexts } from "../public/js/fields.js";
import { messagesFor } from "../src/i18n";

/**
 * Every neutral match text, word for word, in German and in English: the words a table or a
 * court tournament reads instead of goals, kick-off, full time and penalties. A changed word
 * changes a row here, and a new neutral text needs a new row.
 */
const NEUTRAL_WORDS: readonly (readonly [path: string, de: string, en: string])[] = [
  [
    "common.overdueClear",
    "{match} läuft seit {minutes} Min. Schluss vergessen?",
    "{match} has been running for {minutes} min. Forgot to finish?",
  ],
  ["detail.goToFinish", "Zum Spielende", "Go to finish"],
  [
    "detail.decisionShootout",
    "{group}: Gleichstand, eine Entscheidung ist nötig",
    "{group}: a tie, a decider is needed",
  ],
  ["criteria.goalDifference", "Punktdifferenz", "Point difference"],
  ["criteria.goalsFor", "Erzielte Punkte", "Points scored"],
  ["criteria.penalties", "Entscheidung im Spiel", "Decider in the match"],
  ["criteria.shootout", "Entscheidung nach der Gruppe", "Decider after the group"],
  ["decisions.shootoutTitle", "Entscheidung nach der Gruppe", "Decider after the group"],
  [
    "decisions.shootoutNeeded",
    "{group}: Gleichstand zwischen {teams}. Trage das Ergebnis der Entscheidung ein, der Beste zuerst.",
    "{group}: tie between {teams}. Enter the decider result, best first.",
  ],
  [
    "decisions.shootoutNone",
    "Keine Gruppe braucht eine Entscheidung.",
    "No group needs a decider.",
  ],
  [
    "audit.sentences.setShootout",
    "Ergebnis der Entscheidung nach der Gruppe eingetragen",
    "Result of the decider after the group entered",
  ],
  [
    "audit.sentences.startMatch",
    "Start Spiel {match}: {home} gegen {away}",
    "Start match {match}: {home} against {away}",
  ],
  [
    "audit.sentences.goal",
    "Punkt für {team}, Spiel {match}{now}",
    "Point for {team}, match {match}{now}",
  ],
  [
    "audit.sentences.goalTaken",
    "Punkt für {team} zurückgenommen, Spiel {match}{now}",
    "Point for {team} taken back, match {match}{now}",
  ],
  [
    "audit.sentences.setPenalties",
    "Entscheidung von Spiel {match}: {penalties}",
    "Decider of match {match}: {penalties}",
  ],
  [
    "audit.sentences.finishMatch",
    "Schluss Spiel {match}: {home} {score} {away}",
    "Finish match {match}: {home} {score} {away}",
  ],
  [
    "issueTexts.invalidTime",
    "Eine Startzeit stimmt nicht. Prüfe Datum und Beginn in den Einstellungen.",
    "A start time is not valid. Check the date and start time in the settings.",
  ],
  [
    "issueTexts.undecidedKnockout",
    "Ein K.-o.-Spiel braucht einen Sieger. Trage die Entscheidung ein.",
    "A knockout match needs a winner. Enter the decider.",
  ],
  [
    "issueTexts.invalidShootout",
    "Eine Entscheidung passt nicht zu den punktgleichen Teams. Trage sie neu ein.",
    "A decider result does not fit the teams that are level. Enter it again.",
  ],
  [
    "errors.needsPenalties",
    "Das Spiel steht unentschieden. Trage zuerst die Entscheidung ein.",
    "The match is level. Enter the decider first.",
  ],
  [
    "errors.notLevel",
    "Eine Entscheidung braucht einen Gleichstand. Prüfe den Spielstand.",
    "A decider needs a level score. Check the score.",
  ],
  [
    "errors.penaltiesLevel",
    "Bei der Entscheidung braucht es einen Sieger. Trage das Ergebnis mit dem Sieger ein.",
    "A decider needs a winner. Enter the result with the winner.",
  ],
  [
    "errors.penaltiesInGroupMatch",
    "In einem Gruppenspiel gibt es keine Entscheidung. Trage nur den Spielstand ein.",
    "A group match has no decider. Enter only the score.",
  ],
  [
    "errors.penaltiesFinal",
    "Das Spiel ist schon beendet. Nur die Turnierleitung kann die Entscheidung jetzt noch ändern.",
    "The match has ended. Only the organisers change its decider now.",
  ],
  ["plan.results", "Beendet", "Ended"],
  ["plan.goals", "Punkte", "Points"],
  ["plan.decidedBy", "Kriterium: {criterion}", "Criterion: {criterion}"],
  ["plan.afterPenalties", "{home}:{away} n. Entsch.", "{home}:{away} after the decider"],
  ["helper.title", "Punkte eintragen", "Enter points"],
  [
    "helper.intro",
    "Punkt? Auf +1 tippen. Jeder Punkt zählt genau einmal, auch wenn zwei Helfer tippen.",
    "Point? Tap +1. Every point counts once, even with two helpers.",
  ],
  ["helper.start", "Start", "Start"],
  ["helper.goalHome", "Punkt Heim", "Point home"],
  ["helper.goalAway", "Punkt Gast", "Point away"],
  ["helper.penalties", "Entscheidung", "Decider"],
  ["helper.penaltiesHome", "Entscheidung Heim", "Decider home"],
  ["helper.penaltiesAway", "Entscheidung Gast", "Decider away"],
  ["helper.savePenalties", "Entscheidung speichern", "Save decider"],
  ["helper.finish", "Schluss", "Finish"],
  [
    "helper.finishBlocked",
    "Unentschieden: trage vor dem Schluss die Entscheidung ein.",
    "Level: enter the decider before you finish.",
  ],
  [
    "helper.finishConfirm",
    "Schluss für Spiel {n} beim Stand {score}?",
    "Finish match {n} at {score}?",
  ],
  [
    "helper.finishQueued",
    "Der Schluss ist eingetragen und wird gesendet.",
    "Finish is entered and is being sent.",
  ],
  ["helper.finishNotSent", "Schluss nicht gesendet: {message}", "Finish not sent: {message}"],
  ["helper.entryStart", "Spiel {n}: Start", "Match {n}: start"],
  [
    "helper.entryPenalties",
    "Spiel {n}: Entscheidung {home}:{away}",
    "Match {n}: decider {home}:{away}",
  ],
  [
    "helper.entryPenaltiesCleared",
    "Spiel {n}: Entscheidung gelöscht",
    "Match {n}: decider removed",
  ],
  ["helper.entryFinish", "Spiel {n}: Schluss", "Match {n}: finish"],
  ["helper.entryGoalFor", "Punkt für {team}", "Point for {team}"],
  ["helper.entryGoalOff", "Punkt abgezogen bei {team}", "Point taken off {team}"],
  ["helper.entryPenaltiesShort", "Entscheidung {home}:{away}", "Decider {home}:{away}"],
  ["helper.entryPenaltiesClearedShort", "Entscheidung gelöscht", "Decider removed"],
  ["helper.toastGoalFor", "Punkt für {team} eingetragen.", "Point for {team} entered."],
  ["helper.toastGoalOff", "Punkt bei {team} abgezogen.", "Point taken off {team}."],
  [
    "helper.undoLastWaits",
    "Erst wenn der Schluss gespeichert ist.",
    "Only once the finish is saved.",
  ],
  [
    "helper.penaltiesHint",
    "Unentschieden: Zähle die Punkte der Entscheidung mit +1, dann tippe auf Schluss.",
    "Level: count the decider with +1, then tap Finish.",
  ],
  [
    "helper.penaltiesLevel",
    "Bei der Entscheidung braucht es einen Sieger. Zähle weiter, bis eine Seite vorne liegt.",
    "A decider needs a winner. Keep counting until one side leads.",
  ],
];

/** Every text of a catalog node by key path, e.g. `helper.finish`. */
function flatten(node: object, prefix = ""): [string, string][] {
  return Object.entries(node).flatMap(([key, value]): [string, string][] =>
    typeof value === "string" ? [[`${prefix}${key}`, value]] : flatten(value, `${prefix}${key}.`),
  );
}

/** The text at a key path of a catalog, or undefined. */
function textAt(catalog: object, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], catalog);
}

describe.each([
  ["de", 1],
  ["en", 2],
] as const)("neutral match words in %s", (locale, column) => {
  const ui = messagesFor(locale).ui;

  it("has a row for every neutral text and no row without one", () => {
    const paths = flatten(ui.neutralMatch).map(([path]) => path);
    expect(NEUTRAL_WORDS.map(([path]) => path).sort()).toEqual(paths.sort());
  });

  it("reads each word of the table in a table and a court tournament", () => {
    for (const noun of ["table", "court"]) {
      const texts = matchTexts(ui, noun);
      const read = NEUTRAL_WORDS.map((row) => [row[0], textAt(texts, row[0])]);
      expect(read).toEqual(NEUTRAL_WORDS.map((row) => [row[0], row[column]]));
    }
  });
});

describe.each(["de", "en"] as const)("neutral match words against football in %s", (locale) => {
  const ui = messagesFor(locale).ui;

  it("reads every neutral text different from the football text it replaces", () => {
    const unchanged = flatten(ui.neutralMatch)
      .filter(([path, text]) => textAt(ui, path) === text)
      .map(([path]) => path);
    expect(unchanged).toEqual([]);
  });
});

describe("the finish of a match in English", () => {
  it("is named finish in every neutral text, never end", () => {
    const named = flatten(messagesFor("en").ui.neutralMatch).filter(([, text]) =>
      /\bend\b/i.test(text),
    );
    expect(named).toEqual([]);
  });
});

describe("who changes the result of a finished match in German", () => {
  it("names the organisers as the ones who change it, in the football and the neutral text", () => {
    const ui = messagesFor("de").ui;
    for (const text of [ui.errors.penaltiesFinal, ui.neutralMatch.errors.penaltiesFinal]) {
      expect(text).toMatch(/\. Nur die Turnierleitung kann .+ jetzt noch ändern\.$/);
    }
  });
});
