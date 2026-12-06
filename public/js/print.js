// The print view: A4 portrait through print CSS. Schedule per group and per final stage with
// empty score boxes for unplayed matches, the group tables and a QR code to the live plan. Paper
// keeps the planned times: an expected time is out of date once it is printed.

import { dateText, fill, h, readData, slot, t, useMatchWords } from "./core.js";
import { emptyText } from "./empty-states.js";
import { fieldNounOf, hasSeveralFields } from "./fields.js";
import { bracketHeading, groupTables, qrCode, renderHeader, scheduleTable } from "./views.js";

const snapshot = readData("turnierwand-snapshot");

function render() {
  if (!snapshot) return;
  useMatchWords(fieldNounOf(snapshot));
  renderHeader(snapshot, dateText);
  const parts = [];
  for (const group of snapshot.groups) {
    if (!snapshot.matches.some((m) => m.groupId === group.id)) continue;
    parts.push(
      h(
        "section",
        { class: "print-group" },
        h("h3", { text: group.name }),
        scheduleTable(snapshot, { group: group.id }, { boxes: true, planOnly: true }),
      ),
    );
  }
  const knockout = snapshot.matches.filter((m) => !m.groupId);
  if (knockout.length > 0) {
    parts.push(
      h(
        "section",
        { class: "print-group" },
        h("h3", { text: bracketHeading(snapshot.matches, knockout, fieldNounOf(snapshot)) }),
        scheduleTable(
          {
            ...snapshot,
            matches: knockout,
          },
          {},
          // The matches of the stage alone must not decide whether the tournament has one field.
          { boxes: true, planOnly: true, hideField: !hasSeveralFields(snapshot.matches) },
        ),
      ),
    );
  }
  fill(
    slot("schedule"),
    parts.length
      ? parts
      : h("p", { class: "muted", text: emptyText(snapshot, "noMatches", t.plan) }),
  );
  const tables = slot("tables");
  if (tables && !snapshot.tournament.hideRanking) fill(tables, groupTables(snapshot));
  const url = new URL(location.pathname.replace(/\/print$/, ""), location.origin);
  fill(slot("qr"), qrCode(url.href, 120));
}

for (const button of document.querySelectorAll('[data-action="print"]')) {
  button.addEventListener("click", () => window.print());
}
render();
