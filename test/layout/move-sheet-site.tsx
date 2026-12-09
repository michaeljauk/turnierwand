import { format, messagesFor } from "../../src/i18n";
import type { PageContext } from "../../src/pages/context";
import { Document } from "../../src/pages/layout";
import { startSite } from "./site-server";

export const MOVE_SHEET_PATH = "/move-sheet";

const context: PageContext = {
  locale: "de",
  t: messagesFor("de").ui,
  f: (template, values) => format("de", template, values),
  primary: null,
  preview: "",
};

/**
 * The move sheet of the organiser page, drawn by the real `openMoveSheet` with the real style
 * sheets: five teams on four tables, so each slot holds two matches and every move retimes most of
 * the plan. The script opens the sheet as a drop does, with a slot and the mode "insert" picked,
 * whose preview is long: a summary, a warning with six conflicts and seven changed matches. The
 * slot is the query parameter `to` (index in the stage, default the second to last, where the list
 * cannot scroll any further); a middle slot checks that the list scrolls to the pick itself. A
 * confirm counts itself in `data-confirmed` on the page.
 */
const DRAW_SHEET = `
import { openMoveSheet } from "/js/move-sheet.js";
const stage = { id: "groups", kind: "group", order: 1, matchMinutes: 10, pauseMinutes: 2, fields: 4 };
const pairs = [[2, 5], [3, 4], [5, 1], [2, 3], [1, 4], [5, 3], [4, 2], [3, 1], [4, 5], [1, 2]];
const teams = [1, 2, 3, 4, 5].map((n) => ({ id: "t" + n, name: "Becher " + n }));
const side = (n) => ({ kind: "team", teamId: "t" + n });
const matches = pairs.map(([home, away], i) => ({
  id: "m" + (i + 1),
  number: i + 1,
  stageId: "groups",
  groupId: "A",
  round: 1,
  field: (i % 2) + 1,
  scheduledAt: "2027-01-09T19:" + String(Math.floor(i / 2) * 12).padStart(2, "0"),
  status: "scheduled",
  home: side(home),
  away: side(away),
  score: null,
  penalties: null,
}));
const settings = { timezone: "Europe/Vienna", startAt: "2027-01-09T19:00" };
const snap = {
  version: 1,
  tournament: { name: "Example Cup", date: "2027-01-09", timezone: "Europe/Vienna", fieldNoun: "table" },
  teams,
  stages: [stage],
  groups: [],
  matches,
  state: { teams, stages: [stage], groups: [], matches, settings },
  issues: [],
  conflicts: [],
};
const to = Number(new URLSearchParams(location.search).get("to") ?? 8);
openMoveSheet({
  snap,
  stage,
  match: matches[9],
  returnFocus: () => {},
  onConfirm: () => {
    document.documentElement.dataset.confirmed = String(Number(document.documentElement.dataset.confirmed ?? 0) + 1);
  },
  pick: { to, mode: "insert" },
});
document.documentElement.dataset.drawn = "yes";
`;

/** The move sheet on a local port. */
export async function startMoveSheetSite(): Promise<{
  origin: string;
  stop: () => Promise<void>;
}> {
  return startSite(async (url) => {
    if (url.pathname !== MOVE_SHEET_PATH) return null;
    const page = (
      <Document ctx={context} title="Move sheet" styles={["/css/palette.css", "/css/detail.css"]}>
        <main id="main">
          <script type="module" dangerouslySetInnerHTML={{ __html: DRAW_SHEET }} />
        </main>
      </Document>
    );
    return { type: "text/html; charset=utf-8", body: `<!doctype html>${await page.toString()}` };
  });
}
