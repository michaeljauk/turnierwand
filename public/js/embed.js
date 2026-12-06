// The embed widget: /t/<slug>/embed?view=table|matches|next&group=<id>. Compact, live, and it
// tells the parent page its height (message "turnierwand:height"), see docs/embed.md. Late
// matches show their expected time, computed again once a minute (forecast.js).

import { fill, h, readData, slot, t, useMatchWords } from "./core.js";
import { emptyText } from "./empty-states.js";
import { fieldNounOf } from "./fields.js";
import { createForecast } from "./forecast.js";
import { connectLive } from "./live.js";
import { groupTables, matchList, pick, scheduleTable } from "./views.js";

const page = readData("turnierwand-page") ?? { view: "matches", group: "" };
const slug = location.pathname.split("/")[2];
const target = slot("embed");

/** Draws `snapshot`, the snapshot with the expected times for now (`createForecast`). */
function render(snapshot) {
  if (!target) return;
  useMatchWords(fieldNounOf(snapshot));
  // `group` comes from the URL: only a group id of this tournament filters, anything else is
  // ignored.
  const group = snapshot.groups.some((g) => g.id === page.group) ? page.group : "";
  const filter = { group };
  if (page.view === "table") {
    fill(target, groupTables(snapshot, { group, compact: true, hints: true }));
  } else if (page.view === "next") {
    fill(
      target,
      matchList(
        snapshot,
        [...pick(snapshot, snapshot.live, filter), ...pick(snapshot, snapshot.next, filter)].slice(
          0,
          5,
        ),
        emptyText(snapshot, "noNext", t.plan),
      ),
    );
  } else {
    fill(target, scheduleTable(snapshot, filter));
  }
  reportHeight();
}

let lastHeight = 0;
function reportHeight() {
  const height = Math.ceil(document.documentElement.scrollHeight);
  if (height === lastHeight || window.parent === window) return;
  lastHeight = height;
  window.parent.postMessage({ type: "turnierwand:height", slug, height }, "*");
}
new ResizeObserver(reportHeight).observe(document.body);

const forecast = createForecast({ draw: render });
const first = readData("turnierwand-snapshot");
forecast.show(first);
connectLive({
  wsPath: `/api/v1/tournaments/${slug}/ws`,
  pollPath: `/api/v1/tournaments/${slug}`,
  goneState: "notPublic",
  version: first?.version ?? -1,
  onSnapshot: (next) => forecast.show(next),
  onStatus: (state) => {
    if (state !== "notPublic" || !target) return;
    fill(target, h("p", { class: "muted", text: t.common.notPublic }));
    reportHeight();
  },
});
