// The public plan: live match, next matches, results, tables, final ranking and the schedule,
// filtered by group and team through the URL (?group=&team=). Live over the WebSocket. Late
// matches show their expected time, computed again once a minute (forecast.js).

import { dateText, fill, h, readData, showConnection, slot, t, useMatchWords } from "./core.js";
import { emptyText } from "./empty-states.js";
import { fieldNounOf } from "./fields.js";
import { createForecast } from "./forecast.js";
import { renderBehind } from "./kick-off.js";
import { connectShared } from "./live-pool.js";
import "./nav.js";
import { pageLife } from "./page.js";
import {
  groupTables,
  matchList,
  pick,
  qrCode,
  rankingTable,
  renderHeader,
  scheduleTable,
} from "./views.js";

let snapshot = readData("turnierwand-snapshot");
const slug = location.pathname.split("/")[2];
const form = slot("filters");

function filterFromUrl() {
  const params = new URLSearchParams(location.search);
  return { group: params.get("group") ?? "", team: params.get("team") ?? "" };
}

function fillSelect(select, options, value) {
  const first = select.options[0];
  select.replaceChildren(
    first,
    ...options.map(([id, label]) => h("option", { value: id, text: label })),
  );
  select.value = options.some(([id]) => id === value) ? value : "";
}

/** False once nav.js left this page: nothing draws into the next one (page.js). */
const life = pageLife();

/** Draws `shown`, the snapshot with the expected times for now (`createForecast`). */
function render(shown) {
  if (!life.alive) return;
  useMatchWords(fieldNounOf(shown));
  const filter = filterFromUrl();
  renderHeader(shown, dateText);
  renderBehind(shown);
  fillSelect(
    form.elements.group,
    shown.groups.map((g) => [g.id, g.name]),
    filter.group,
  );
  fillSelect(
    form.elements.team,
    [...shown.teams].sort((a, b) => a.name.localeCompare(b.name)).map((x) => [x.id, x.name]),
    filter.team,
  );
  fill(
    slot("live"),
    matchList(shown, pick(shown, shown.live, filter), emptyText(shown, "noLive", t.plan)),
  );
  fill(
    slot("next"),
    matchList(
      shown,
      pick(shown, shown.next, filter).slice(0, 5),
      emptyText(shown, "noNext", t.plan),
    ),
  );
  fill(
    slot("recent"),
    matchList(
      shown,
      pick(shown, shown.recent, filter).slice(0, 5),
      emptyText(shown, "noResults", t.plan),
    ),
  );
  const hidden = shown.tournament.hideRanking;
  for (const section of document.querySelectorAll("[data-section]")) section.hidden = hidden;
  if (!hidden) {
    fill(slot("tables"), groupTables(shown, { group: filter.group, team: filter.team }));
    fill(slot("ranking"), rankingTable(shown));
  }
  fill(slot("schedule"), scheduleTable(shown, filter));
}

form.addEventListener("change", () => {
  const params = new URLSearchParams(location.search);
  for (const name of ["group", "team"]) {
    const value = form.elements[name].value;
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const query = params.toString();
  history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}`);
  forecast.redraw();
});
form.addEventListener("submit", (event) => event.preventDefault());

const qrUrl = new URL(location.pathname, location.origin);
if (new URLSearchParams(location.search).get("lang") === "en") qrUrl.searchParams.set("lang", "en");
fill(slot("qr"), qrCode(qrUrl.href, 168));

const forecast = createForecast({ draw: render });
forecast.show(snapshot);
connectShared({
  wsPath: `/api/v1/tournaments/${slug}/ws`,
  pollPath: `/api/v1/tournaments/${slug}`,
  goneState: "notPublic",
  version: snapshot?.version ?? -1,
  onSnapshot: (next) => {
    snapshot = next;
    forecast.show(next);
  },
  onStatus: (state) => showConnection(state, snapshot),
});
