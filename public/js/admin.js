// The organiser page for one tournament. It renders from the admin snapshot (docs/api.md) and
// writes through the command API. Every organiser command carries the version the organiser
// saw; on a conflict the view reloads and says so.

import {
  api as request,
  countText,
  formText,
  errorText,
  fill,
  fmt,
  h,
  locale,
  matchContext,
  participantName,
  readData,
  scoreText,
  showConnection,
  slot,
  t,
  teamName,
  timeOf,
  wireLogout,
  useMatchWords,
  withLang,
} from "./core.js";
import { activityLine } from "./activity.js";
import { createReload, takeNewerSnapshot } from "./adopt-answer.js";
import { createSender } from "./command-sender.js";
import { finishCommands } from "./finish-score.js";
import { conflictNotice, issueItems } from "./error-text.js";
import { onEveryMinute, timingOf } from "./forecast.js";
import { helperLinkUrl, isLinkActive } from "./helper-view.js";
import { penaltiesAllowed } from "./match-rules.js";
import { problemsState } from "./publish-problems.js";
import { connectShared } from "./live-pool.js";
import { navigate } from "./nav.js";
import { onLeave, pageLife, whileAlive } from "./page.js";
import "./palette.js";
import { markDataReady, markRouteStart } from "./vitals.js";
import { addTeams, nameTaken, teamLabel } from "./team-list.js";
import { createRenamer } from "./team-rename.js";
import { bindTeamRow, showStoredTeam } from "./team-row.js";
import { wireTemplateBox } from "./template-copy.js";
import { toast } from "./toast.js";
import { conflictText } from "./conflict-text.js";
import { createMover } from "./match-move.js";
import { dropAction, planShape, stageMatches, withOrder } from "./move-plan.js";
import { moveNote, moveToast, openMoveSheet } from "./move-sheet.js";
import {
  FIELD_NOUNS,
  fieldLabel,
  fieldNounOf,
  fieldsWord,
  fieldWord,
  hasSeveralFields,
  nounSlots,
  planFields,
} from "./fields.js";
import { defaultGroupCount, snakeAssignment, timingChanged } from "./groups-plan.js";
import { finalsFields, finalsPreview } from "./finals-form.js";
import { logoValidity, revealInvalid, zoneOptions } from "./settings-form.js";
import { fieldChip, qrCode } from "./views.js";
import { overviewBack, renderOverview } from "./detail/overview.js";
import {
  afterInput,
  afterSave,
  carriedBy,
  inputValuesOf,
  keepRowInput,
  lostInputNotice,
  overAfterConflict,
  resultKey,
  seenVersion,
} from "./detail/row-input.js";
import { readHelperForm, writeHelperForm } from "./detail/helper-form.js";
import { freshRowOf, markTyped, overOf, readRowInput, writeRowInput } from "./detail/row-dom.js";
import {
  chainAfter,
  createRowGuard,
  planSend,
  rowCue,
  startChain,
  undoNamedAfter,
} from "./detail/row-guard.js";
import {
  arrangeSettings,
  connectionLabels,
  criterionRow,
  stepLabel,
  statusBadge,
} from "./detail/parts.js";
import { HOME, matchParam, OPEN_STEP_EVENT, resolveStep, stepHref } from "./detail/structure.js";

const page = readData("turnierwand-page");
/**
 * Every request of this page. Once nav.js left the page, it sends nothing and a later answer never
 * arrives, so nothing after an `await` draws into the next page or acts for it (page.js).
 */
const api = whileAlive(pageLife(), request);
let snap = readData("turnierwand-snapshot");
const base = `/api/v1/admin/tournaments/${page.slug}`;
/** Steps with forms the organiser types into. A live update does not redraw them. */
const FORM_STEPS = new Set(["settings", "teams", "groups", "finals"]);
const CRITERIA = [
  "points",
  "goalDifference",
  "goalsFor",
  "headToHead",
  "penalties",
  "shootout",
  "lots",
];
const LETTERS = "ABCDEFGHIJKLMNOP";

/** How the overview and its links open a step inside the page. */
const nav = { goTo };
let step = stepFromUrl();
/** The match the results step opens on (`?match=`), from a tap in "Als Nächstes". */
let focusMatch = matchFromUrl();
/** Unsaved edits of the current step. Reset when the step changes or a save succeeds. */
let draft = {};
/** The token of a helper link just created. Shown once. */
let freshLink = null;
let audit = { entries: [], done: false };
/**
 * How many notices told the organiser something to check: a typed entry that a redraw dropped, a
 * conflict, or a refused command. A row's "Gespeichert." never replaces one of them.
 */
let checkNotices = 0;

function stepFromUrl() {
  return resolveStep(new URLSearchParams(location.search).get("step"));
}

function matchFromUrl() {
  return matchParam(location.search);
}

// ---------------------------------------------------------------------------------------------
// Commands and state

function notice(text, kind = "error") {
  const node = slot("notice");
  if (!text) {
    node.hidden = true;
    node.replaceChildren();
    return;
  }
  node.hidden = false;
  node.dataset.kind = kind;
  node.textContent = text;
}

const reload = createReload({
  read: () => api(`${base}/state`),
  getSnap: () => snap,
  setSnap: (next) => {
    snap = next;
  },
  onUnauthorized: () => {
    location.href = withLang(
      `/login?next=${encodeURIComponent(location.pathname + location.search)}`,
    );
  },
});

/** Runs one command with the current version; see `createSender`. */
const send = createSender({
  // The answer carries the admin snapshot after the command: one request per action.
  post: (command) => api(`${base}/commands?include=adminSnapshot`, command),
  getSnap: () => snap,
  setSnap: (next) => {
    snap = next;
  },
  reload,
  settle: async (body) => {
    const next = body?.adminSnapshot;
    if (typeof next?.version !== "number") return reload();
    snap = takeNewerSnapshot(snap, next).snap;
  },
  showReloaded: showLiveChange,
  showSaved: () => notice(t.common.saved, "ok"),
  showConflict: (command, { undo }) => {
    draft = {};
    redrawKeepingRow(command.matchId);
    checkNotices += 1;
    notice(conflictNotice({ command, undo }, t));
  },
  showProblem: (body) => {
    checkNotices += 1;
    notice(errorText(body, errorOptions()));
  },
});

/** How a refused request names its subjects and the playing areas of this tournament. */
const errorOptions = () => ({ label: subjectLabel, slots: nounSlots(t, fieldNounOf(snap)) });

/** Readable name of an issue subject: a team, a group or a match. Null for anything else. */
function subjectLabel(subject) {
  const state = snap.state;
  const team = state.teams.find((x) => x.id === subject);
  if (team) return team.name;
  const group = state.groups.find((g) => g.id === subject);
  if (group) return group.name;
  const match = state.matches.find((m) => m.id === subject);
  return match ? fmt(t.common.matchNumber, { n: match.number }) : null;
}

// ---------------------------------------------------------------------------------------------
// Small building blocks

const input = (attrs) => h("input", attrs);

function field(label, control, hint) {
  return h(
    "label",
    { class: "field" },
    h("span", { class: "label", text: label }),
    control,
    hint ?? null,
  );
}

function issueList(issues) {
  const items = issueItems(issues, t, errorOptions()).map(({ severity, line }) =>
    h(
      "li",
      { class: severity },
      h("strong", { text: severity === "error" ? t.issues.error : t.issues.warning }),
      ` ${line}`,
    ),
  );
  return items.length === 0 ? null : h("ul", { class: "issues" }, items);
}

const issuesFor = (pred) => (snap.issues ?? []).filter(pred);

function button(label, onClick, cls = "button", attrs = {}) {
  return h("button", { type: "button", class: cls, text: label, onClick, ...attrs });
}

/** Up and down buttons for a list item. */
function moveButtons(list, i, rerender, name) {
  const move = (delta) => {
    const j = i + delta;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    rerender();
    // Keep the keyboard on the moved item.
    document.querySelector(`[data-move="${name}-${j}-${delta < 0 ? "up" : "down"}"]`)?.focus();
  };
  return [
    h("button", {
      type: "button",
      class: "icon-button",
      "aria-label": `${t.common.up}: ${name}`,
      title: t.common.up,
      "data-move": `${name}-${i}-up`,
      disabled: i === 0,
      text: "↑",
      onClick: () => move(-1),
    }),
    h("button", {
      type: "button",
      class: "icon-button",
      "aria-label": `${t.common.down}: ${name}`,
      title: t.common.down,
      "data-move": `${name}-${i}-down`,
      disabled: i === list.length - 1,
      text: "↓",
      onClick: () => move(1),
    }),
  ];
}

/**
 * Drag data types of this page. The type names the list (browsers show only the types, not the
 * data, during dragover), so an item of another list, dragged text or a file is no drop target.
 */
const DRAG_PREFIX = "application/x-turnierwand-";
const listIds = new WeakMap();
let nextListId = 1;
function dragType(list) {
  if (!listIds.has(list)) listIds.set(list, nextListId++);
  return `${DRAG_PREFIX}list-${listIds.get(list)}`;
}
const TEAM_DRAG_TYPE = `${DRAG_PREFIX}team`;
const carries = (event, type) => [...(event.dataTransfer?.types ?? [])].includes(type);

/** Drag and drop between items of one list, in addition to the buttons. */
function draggable(node, list, i, rerender) {
  const type = dragType(list);
  node.setAttribute("draggable", "true");
  node.addEventListener("dragstart", (event) => {
    event.dataTransfer.setData(type, String(i));
    event.dataTransfer.effectAllowed = "move";
    node.classList.add("dragging");
  });
  node.addEventListener("dragend", () => node.classList.remove("dragging"));
  node.addEventListener("dragover", (event) => {
    if (!carries(event, type)) return;
    event.preventDefault();
    node.classList.add("drop-target");
  });
  node.addEventListener("dragleave", () => node.classList.remove("drop-target"));
  node.addEventListener("drop", (event) => {
    node.classList.remove("drop-target");
    if (!carries(event, type)) return;
    event.preventDefault();
    const raw = event.dataTransfer.getData(type);
    const from = raw === "" ? Number.NaN : Number(raw);
    if (!Number.isInteger(from) || from < 0 || from >= list.length || from === i) return;
    const [item] = list.splice(from, 1);
    list.splice(i, 0, item);
    rerender();
  });
  return node;
}

const groupStage = () =>
  [...snap.state.stages].filter((s) => s.kind === "group").sort((a, b) => a.order - b.order)[0];
const laterStages = () => {
  const first = groupStage();
  return snap.state.stages.filter((s) => !first || s.id !== first.id);
};

// ---------------------------------------------------------------------------------------------
// Step: settings

function renderSettings() {
  const tour = snap.tournament;
  const settings = snap.state.settings;
  draft.tiebreak ??= [...settings.tiebreakOrder];
  const order = draft.tiebreak;
  const form = h("form", { class: "form" });
  const rerenderList = () => {
    fill(listNode, tiebreakItems());
    fill(addNode, addControl());
  };
  const remove = (i) => {
    order.splice(i, 1);
    rerenderList();
  };
  const row = (c, i) =>
    criterionRow({
      name: t.criteria[c],
      rank: i + 1,
      id: c,
      first: i === 0,
      last: i === order.length - 1,
      canRemove: order.length > 1,
      onMove: (delta) => {
        const j = i + delta;
        [order[i], order[j]] = [order[j], order[i]];
        rerenderList();
        // Keep the keyboard on the moved criterion.
        listNode.querySelector(`[data-criterion="${c}"] summary`)?.focus();
      },
      onRemove: () => remove(i),
    });
  const tiebreakItems = () => order.map((c, i) => draggable(row(c, i), order, i, rerenderList));
  const listNode = h(
    "ol",
    { class: "sortable-list", "aria-label": t.settings.tiebreak },
    tiebreakItems(),
  );
  const addControl = () => {
    const missing = CRITERIA.filter((c) => !order.includes(c));
    if (missing.length === 0) return null;
    const select = h(
      "select",
      { "aria-label": t.settings.addCriterion },
      missing.map((c) => h("option", { value: c, text: t.criteria[c] })),
    );
    return h(
      "span",
      { class: "inline" },
      select,
      button(
        t.settings.addCriterion,
        () => {
          order.push(select.value);
          rerenderList();
        },
        "button ghost",
      ),
    );
  };
  const addNode = h("div", {}, addControl());
  const tiebreakProblems = issuesFor(
    (i) => i.code === "emptyTiebreakOrder" || i.code === "duplicateCriterion",
  );
  const zoneSelect = h(
    "select",
    { name: "timezone" },
    zoneOptions(settings.timezone, t.settings.zones).map(([value, label]) =>
      h("option", { value, text: label }),
    ),
  );
  zoneSelect.value = settings.timezone;
  const logoInput = input({
    name: "sponsorLogo",
    type: "url",
    maxlength: 500,
    value: tour.sponsor?.logoUrl ?? "",
  });
  const checkLogo = () =>
    logoInput.setCustomValidity(logoValidity(logoInput.value, t.settings.sponsorLogoInvalid));
  logoInput.addEventListener("input", checkLogo);
  checkLogo();
  const points = (name, label) =>
    field(
      label,
      input({
        name,
        type: "number",
        min: 0,
        max: 10,
        required: true,
        value: settings.points[name],
      }),
    );

  const parts = {
    title: h("h2", { text: t.steps.settings }),
    name: field(
      t.admin.name,
      input({ name: "name", required: true, maxlength: 120, value: tour.name }),
    ),
    date: field(
      t.admin.date,
      input({ name: "date", type: "date", required: true, value: tour.date }),
    ),
    time: field(
      t.admin.startTime,
      input({ name: "time", type: "time", required: true, value: settings.startAt.slice(11, 16) }),
    ),
    venue: (label, placeholder) =>
      field(label, input({ name: "venue", maxlength: 120, value: tour.venue ?? "", placeholder })),
    points: [
      points("win", t.settings.win),
      points("draw", t.settings.draw),
      points("loss", t.settings.loss),
    ],
    timezone: field(t.settings.timezone, zoneSelect),
    tiebreak: [listNode, addNode, issueList(tiebreakProblems)],
    sponsor: h(
      "div",
      { class: "grid-form" },
      field(
        t.settings.sponsorName,
        input({ name: "sponsorName", maxlength: 80, value: tour.sponsor?.name ?? "" }),
      ),
      field(t.settings.sponsorLogo, logoInput),
    ),
    fieldNoun: fieldNounSelect(fieldNounOf(snap)),
    hideRanking: h(
      "label",
      { class: "check" },
      input({ type: "checkbox", name: "hideRanking", checked: tour.hideRanking }),
      h(
        "span",
        {},
        h("strong", { text: t.settings.hideRanking }),
        h("small", { class: "hint", text: t.settings.hideRankingHint }),
      ),
    ),
    showExpectedTimes: h(
      "label",
      { class: "check" },
      input({
        type: "checkbox",
        name: "showExpectedTimes",
        checked: tour.showExpectedTimes !== false,
      }),
      h(
        "span",
        {},
        h("strong", { text: t.settings.showExpectedTimes }),
        h("small", { class: "hint", text: t.settings.showExpectedTimesHint }),
      ),
    ),
    save: h("button", { type: "submit", class: "button", text: t.common.save }),
  };
  fill(form, arrangeSettings(parts));
  // `invalid` does not bubble: listen in the capture phase.
  form.addEventListener("invalid", (event) => revealInvalid(event.target), true);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!(await saveSettings(form, order))) return;
    draft = {};
    render();
    notice(t.common.saved, "ok");
  });
  return [form, templateBox()];
}

/**
 * "Als Vorlage verwenden": a new tournament as a copy of this one. It stands below the settings
 * form, outside it, so a copy never saves the settings and a save never copies.
 */
function templateBox() {
  const box = h(
    "details",
    { class: "template-copy" },
    h("summary", { class: "button ghost", text: t.admin.templateButton }),
  );
  wireTemplateBox(box, {
    source: { name: snap.tournament.name },
    send: (body) => api(`${base}/copy`, body),
    open: (slug) => void navigate(withLang(`/admin/t/${slug}?step=settings`)),
  });
  return box;
}

/** The choice of the word for a playing area: Feld, Tisch or Platz. */
function fieldNounSelect(current) {
  const select = h(
    "select",
    { name: "fieldNoun" },
    FIELD_NOUNS.map((noun) => h("option", { value: noun, text: fieldWord(t, noun) })),
  );
  select.value = current;
  return field(
    t.settings.fieldNoun,
    select,
    h("small", { class: "hint", text: t.settings.fieldNounHint }),
  );
}

/**
 * Saves the settings form: the details, then the rules, each only when it changed. Reads the
 * stored values at the time of the save, so a second save after the first compares with the
 * room's answer. True when everything is stored.
 */
async function saveSettings(form, order) {
  const tour = snap.tournament;
  const data = new FormData(form);
  const text = (name) => formText(data, name).trim();
  const sponsorName = text("sponsorName");
  const details = {
    type: "updateDetails",
    name: text("name"),
    date: text("date"),
    venue: text("venue") || null,
    sponsor: sponsorName ? { name: sponsorName, logoUrl: text("sponsorLogo") || null } : null,
    hideRanking: data.get("hideRanking") === "on",
    fieldNoun: formText(data, "fieldNoun", fieldNounOf(snap)),
    showExpectedTimes: data.get("showExpectedTimes") === "on",
  };
  const same =
    details.name === tour.name &&
    details.date === tour.date &&
    details.venue === tour.venue &&
    JSON.stringify(details.sponsor) === JSON.stringify(tour.sponsor) &&
    details.hideRanking === tour.hideRanking &&
    details.fieldNoun === fieldNounOf(snap) &&
    details.showExpectedTimes === (tour.showExpectedTimes !== false);
  if (!same && !(await send(details, { quiet: true }))) return false;
  const next = {
    points: {
      win: Number(data.get("win")),
      draw: Number(data.get("draw")),
      loss: Number(data.get("loss")),
    },
    tiebreakOrder: order,
    timezone: text("timezone"),
    startAt: `${text("date")}T${text("time")}`,
  };
  const current = snap.state.settings;
  const unchanged =
    JSON.stringify(next) ===
    JSON.stringify({
      points: current.points,
      tiebreakOrder: current.tiebreakOrder,
      timezone: current.timezone,
      startAt: current.startAt,
    });
  if (!unchanged && !(await send({ type: "updateSettings", settings: next }, { quiet: true })))
    return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Step: teams

/**
 * Team writes run one after the other, so a quick second rename carries the version of the
 * first. A rename is optimistic: the list shows it at once and takes it back if refused.
 */
let teamWrites = Promise.resolve();
const queueTeamWrite = (write) => (teamWrites = teamWrites.then(write));

const teamsInGroups = () =>
  new Set(
    snap.state.groups.flatMap((g) =>
      g.entrants.filter((e) => e.kind === "team").map((e) => e.teamId),
    ),
  );

/** Puts a team's names into the snapshot and into its row. */
function showTeam(team) {
  snap = {
    ...snap,
    state: { ...snap.state, teams: snap.state.teams.map((x) => (x.id === team.id ? team : x)) },
  };
  showTeamRow(team);
}

/**
 * Shows the teams of a live update, e.g. a rename by another organiser. Rows keep what the
 * organiser types; a changed team list draws the step again unless a field has the focus.
 */
function syncTeamRows() {
  const shown = [...document.querySelectorAll("[data-team-row]")].map((r) => r.dataset.teamRow);
  const same = shown.join("\n") === snap.state.teams.map((x) => x.id).join("\n");
  if (!same) {
    if (!slot("step").contains(document.activeElement)) render();
    return;
  }
  for (const team of snap.state.teams) showTeamRow(team);
}

/** Shows or clears the problem under a team row's name field. */
function showRowProblem(row, problem) {
  const error = row.querySelector(".field-error");
  error.hidden = problem === null;
  error.textContent = problem ?? "";
  row.querySelector(".team-name").setAttribute("aria-invalid", problem === null ? "false" : "true");
}

/** Writes a team's names into its row, except into the field the organiser types in. */
function showTeamRow(team) {
  const row = document.querySelector(`[data-team-row="${CSS.escape(team.id)}"]`);
  if (!row) return;
  const nameInput = row.querySelector(".team-name");
  const shortInput = row.querySelector(".team-short");
  showStoredTeam({
    nameInput,
    shortInput,
    team,
    focused: document.activeElement,
    showProblem: (problem) => showRowProblem(row, problem),
  });
  nameInput.setAttribute("aria-label", fmt(t.teams.name, { team: team.name }));
  shortInput.setAttribute("aria-label", fmt(t.teams.shortName, { team: team.name }));
}

/** Renames a team: the row shows it at once, a toast offers the undo, a refusal rolls it back. */
const renameTeam = createRenamer({
  write: (command, options) => queueTeamWrite(() => send(command, options)),
  showTeam,
  storedTeam: async (teamId) => {
    await reload();
    return snap.state.teams.find((x) => x.id === teamId);
  },
  toast,
  texts: {
    renamed: (before, after) =>
      fmt(t.teams.renamed, { from: teamLabel(before), to: teamLabel(after) }),
    undo: t.teams.undo,
    undone: t.teams.undone,
  },
});

/** The problem with a row's input, or null. */
function rowProblem(team, name) {
  if (name === "") return t.teams.nameRequired;
  return nameTaken(snap.state.teams, name, team.id) ? t.teams.duplicate : null;
}

function teamRow(team, inGroup) {
  const error = h("p", { class: "field-error", role: "alert", hidden: true });
  const nameInput = input({
    class: "inline-edit team-name",
    value: team.name,
    maxlength: 80,
    required: true,
    autocomplete: "off",
    enterkeyhint: "done",
    "aria-label": fmt(t.teams.name, { team: team.name }),
  });
  const shortInput = input({
    class: "inline-edit team-short",
    value: team.shortName ?? "",
    maxlength: 12,
    autocomplete: "off",
    enterkeyhint: "done",
    placeholder: t.teams.shortPlaceholder,
    "aria-label": fmt(t.teams.shortName, { team: team.name }),
  });
  const current = () => snap.state.teams.find((x) => x.id === team.id) ?? team;
  bindTeamRow({
    nameInput,
    shortInput,
    current,
    problemOf: (name) => rowProblem(current(), name),
    showProblem: (problem) => showRowProblem(item, problem),
    rename: (before, after) => void renameTeam({ before, after, undoable: true }),
  });
  // A team in a group cannot go: the hint under the list says how.
  const remove = inGroup
    ? null
    : h("button", {
        type: "button",
        class: "icon-button",
        text: "×",
        "aria-label": fmt(t.teams.remove, { team: team.name }),
        title: fmt(t.teams.remove, { team: team.name }),
        onClick: async () => {
          const teams = snap.state.teams.filter((x) => x.id !== team.id);
          const removed = await queueTeamWrite(() =>
            send({ type: "setTeams", teams }, { quiet: true }),
          );
          if (removed) render();
        },
      });
  const item = h(
    "li",
    { class: "team-row", "data-team-row": team.id },
    h("div", { class: "team-row-fields" }, nameInput, shortInput, remove),
    error,
  );
  return item;
}

function addTeamsForm() {
  const area = h("textarea", {
    name: "teams",
    rows: snap.state.teams.length === 0 ? 10 : 3,
    autocomplete: "off",
  });
  const error = h("p", { class: "field-error", role: "alert", hidden: true });
  const form = h(
    "form",
    { class: "form add-teams" },
    field(t.teams.add, area, h("small", { class: "hint", text: t.teams.addHint })),
    error,
    h(
      "div",
      { class: "form-actions" },
      h("button", { type: "submit", class: "button", text: t.teams.addButton }),
    ),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const added = addTeams(snap.state.teams, area.value);
    error.hidden = added.ok;
    if (!added.ok) {
      error.textContent = fmt(t.teams.duplicates, { names: added.duplicates.join(", ") });
      return;
    }
    if (added.teams.length === snap.state.teams.length) return;
    const saved = await queueTeamWrite(() =>
      send({ type: "setTeams", teams: added.teams }, { quiet: true }),
    );
    if (saved) render();
  });
  return form;
}

function renderTeams() {
  const teams = snap.state.teams;
  const inGroups = teamsInGroups();
  const teamIds = new Set(teams.map((x) => x.id));
  return h(
    "div",
    { class: "form" },
    h("h2", { text: t.steps.teams }),
    teams.length === 0
      ? h("p", { class: "muted", text: t.teams.empty })
      : [
          h("p", { class: "hint", text: t.teams.editHint }),
          h("p", {
            class: "hint",
            text: countText({ n: teams.length, one: t.teams.countOne, many: t.teams.count }),
          }),
          h(
            "ol",
            { class: "team-list", "aria-label": t.steps.teams },
            teams.map((team) => teamRow(team, inGroups.has(team.id))),
          ),
          inGroups.size > 0 ? h("p", { class: "hint", text: t.teams.inGroup }) : null,
        ],
    issueList(
      issuesFor(
        (i) => teamIds.has(i.subject) || i.code === "unknownTeam" || i.code === "teamInTwoGroups",
      ),
    ),
    addTeamsForm(),
  );
}

// ---------------------------------------------------------------------------------------------
// Step: groups

function stageForm(stage, defaults, onSave, title, withLegs) {
  const s = stage ?? defaults;
  const form = h(
    "form",
    { class: "form" },
    h("h3", { text: title }),
    h(
      "div",
      { class: "grid-form narrow-fields" },
      field(
        t.groups.matchMinutes,
        input({
          name: "matchMinutes",
          type: "number",
          min: 1,
          max: 240,
          required: true,
          value: s.matchMinutes,
        }),
      ),
      field(
        t.groups.pauseMinutes,
        input({
          name: "pauseMinutes",
          type: "number",
          min: 0,
          max: 240,
          required: true,
          value: s.pauseMinutes,
        }),
      ),
      field(
        fieldsWord(t, fieldNounOf(snap)),
        input({ name: "fields", type: "number", min: 1, max: 32, required: true, value: s.fields }),
      ),
    ),
    withLegs
      ? h(
          "label",
          { class: "check" },
          input({ type: "checkbox", name: "legs", checked: s.legs === 2 }),
          h("span", { text: t.groups.legs }),
        )
      : null,
    h(
      "div",
      { class: "form-actions" },
      h("button", { type: "submit", class: "button ghost", text: t.groups.saveStage }),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void onSave(stageValues(form, withLegs));
  });
  return form;
}

/** The timing of a stage as typed in its form. */
function stageValues(form, withLegs) {
  const data = new FormData(form);
  return {
    matchMinutes: Number(data.get("matchMinutes")),
    pauseMinutes: Number(data.get("pauseMinutes")),
    fields: Number(data.get("fields")),
    ...(withLegs ? { legs: data.get("legs") === "on" ? 2 : 1 } : {}),
  };
}

/** Replaces or adds one stage and keeps the others. */
async function saveStage(stage) {
  const stages = snap.state.stages.filter((s) => s.id !== stage.id);
  return send({ type: "setStages", stages: [...stages, stage].sort((a, b) => a.order - b.order) });
}

const GROUP_STAGE_DEFAULTS = { matchMinutes: 12, pauseMinutes: 2, fields: 2, legs: 1 };

function renderGroups() {
  const stage = groupStage();
  const groups = stage ? snap.state.groups.filter((g) => g.stageId === stage.id) : [];
  const teams = snap.state.teams;
  // Without groups yet the step starts with the suggested count and the teams already spread.
  if (!draft.assign) {
    if (groups.length > 0) {
      draft.count = groups.length;
      draft.assign = new Map();
      groups.forEach((g, i) => {
        for (const e of g.entrants) if (e.kind === "team") draft.assign.set(e.teamId, i);
      });
    } else {
      draft.count = defaultGroupCount(teams.length);
      draft.assign = snakeAssignment(
        teams.map((x) => x.id),
        draft.count,
      );
    }
  }
  const board = h("div", { class: "group-board" });
  const summary = h("p", { class: "hint", "aria-live": "polite" });
  const redraw = () => {
    fill(board, boardContent());
    summary.textContent = fmt(t.groups.summary, {
      teams: countText({ n: teams.length, one: t.teams.countOne, many: t.teams.count }),
      groups: countText({
        n: draft.count,
        one: t.detail.groupsCountOne,
        many: t.detail.groupsCount,
      }),
      sizes: Array.from(
        { length: draft.count },
        (_, i) => teams.filter((x) => draft.assign.get(x.id) === i).length,
      ).join(", "),
    });
  };
  const assignTo = (teamIdValue, groupIndex) => {
    if (groupIndex < 0) draft.assign.delete(teamIdValue);
    else draft.assign.set(teamIdValue, groupIndex);
    redraw();
  };
  const chip = (team) => {
    const current = draft.assign.get(team.id) ?? -1;
    const select = h(
      "select",
      {
        "aria-label": fmt(t.groups.moveTo, { team: team.name }),
        onChange: (event) => assignTo(team.id, Number(event.target.value)),
      },
      h("option", { value: -1, text: t.groups.unassigned }),
      Array.from({ length: draft.count }, (_, i) =>
        h("option", { value: i, text: fmt(t.groups.groupName, { letter: LETTERS[i] }) }),
      ),
    );
    select.value = String(current);
    const node = h(
      "li",
      { class: "chip", draggable: "true" },
      h("span", { text: team.name }),
      select,
    );
    node.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData(TEAM_DRAG_TYPE, team.id);
      node.classList.add("dragging");
    });
    node.addEventListener("dragend", () => node.classList.remove("dragging"));
    return node;
  };
  const dropZone = (groupIndex, title, members, extra) => {
    const zone = h(
      "section",
      { class: "group-box", "aria-label": title },
      h("h3", {}, title, h("span", { class: "tag", text: String(members.length) })),
      h("ul", { class: "chips" }, members.map(chip)),
      extra,
    );
    zone.addEventListener("dragover", (event) => {
      if (!carries(event, TEAM_DRAG_TYPE)) return;
      event.preventDefault();
      zone.classList.add("drop-target");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("drop-target"));
    zone.addEventListener("drop", (event) => {
      zone.classList.remove("drop-target");
      if (!carries(event, TEAM_DRAG_TYPE)) return;
      event.preventDefault();
      const teamId = event.dataTransfer.getData(TEAM_DRAG_TYPE);
      if (teams.some((x) => x.id === teamId)) assignTo(teamId, groupIndex);
    });
    return zone;
  };
  const boardContent = () => [
    ...Array.from({ length: draft.count }, (_, i) => {
      const id = groups[i]?.id;
      return dropZone(
        i,
        fmt(t.groups.groupName, { letter: LETTERS[i] }),
        teams.filter((x) => draft.assign.get(x.id) === i),
        issueList(issuesFor((issue) => id !== undefined && issue.subject === id)),
      );
    }),
    dropZone(
      -1,
      t.groups.unassigned,
      teams.filter((x) => !draft.assign.has(x.id)),
    ),
  ];
  redraw();

  const count = input({ type: "number", min: 1, max: 16, value: draft.count, name: "count" });
  count.addEventListener("change", () => {
    draft.count = Math.min(16, Math.max(1, Number(count.value) || 1));
    for (const [id, i] of draft.assign) if (i >= draft.count) draft.assign.delete(id);
    redraw();
  });
  const distribute = () => {
    draft.assign = snakeAssignment(
      teams.map((x) => x.id),
      draft.count,
    );
    redraw();
  };
  const stageNode = stageForm(
    stage,
    GROUP_STAGE_DEFAULTS,
    async (values) => {
      if (await saveStage(groupStageOf(values))) render();
    },
    fmt(t.groups.settingsTitle, nounSlots(t, fieldNounOf(snap))),
    true,
  );
  /** The group stage with the timing from the form: the stored one, or a new one. */
  const groupStageOf = (values) => ({
    id: stage?.id ?? "groups",
    kind: "group",
    order: stage?.order ?? 1,
    ...values,
  });
  const save = async () => {
    const hasPlan = stage && snap.state.matches.some((m) => m.stageId === stage.id);
    if (hasPlan && !confirm(t.groups.replacesPlan)) return;
    // The groups save also stores the timing of the form: a new stage, or an edited timing.
    const typed = groupStageOf(stageValues(stageNode, true));
    const owner = !stage || timingChanged(stage, typed) ? typed : stage;
    if (owner !== stage && !(await saveStage(owner))) return;
    const next = Array.from({ length: draft.count }, (_, i) => ({
      id: groups[i]?.id ?? LETTERS[i],
      stageId: owner.id,
      name: groups[i]?.name ?? fmt(t.groups.groupName, { letter: LETTERS[i] }),
      entrants: teams
        .filter((x) => draft.assign.get(x.id) === i)
        .map((x) => ({ kind: "team", teamId: x.id })),
    }));
    if (await send({ type: "setGroups", stageId: owner.id, groups: next })) {
      draft = {};
      render();
    }
  };
  return h(
    "div",
    {},
    h("h2", { text: t.steps.groups }),
    h(
      "div",
      { class: "toolbar" },
      field(t.groups.count, count),
      button(t.groups.distribute, distribute, "button ghost"),
    ),
    summary,
    h("p", { class: "hint", text: t.groups.dragHint }),
    board,
    h("div", { class: "form-actions" }, button(t.groups.save, save)),
    stageNode,
  );
}

// ---------------------------------------------------------------------------------------------
// Step: schedule

/** The field chip of a match row, for a tournament with more than one field. */
const chipFor = (match) =>
  hasSeveralFields(snap.matches) ? fieldChip(match, fieldNounOf(snap)) : null;

function renderSchedule() {
  const parts = [h("h2", { text: t.steps.schedule })];
  // With one field the column says nothing. Its cells stay in the row, hidden, because the phone
  // layout addresses the cells by position.
  const fieldHidden = !hasSeveralFields(snap.matches);
  const stages = [...snap.state.stages].sort((a, b) => a.order - b.order);
  // Every move names the version this view shows (`moveMatch`).
  const drawn = snap;
  // The stages have no names: the first group stage is the group stage, every later one (also a
  // further group round) is the final round, as the finals step calls it.
  const firstStage = groupStage();
  for (const stage of stages) {
    const matches = stageMatches(snap.matches, stage.id);
    const order = matches.map((m) => m.id);
    const movable = matches.length > 1;
    const title = stage.id === firstStage?.id ? t.common.groupStage : t.finals.stage;
    const conflicts = (snap.conflicts ?? []).filter((c) => order.includes(c.matchId));
    const conflictIds = new Set(conflicts.map((c) => c.matchId));
    const note = movable ? moveNote({ snap: drawn, stage }) : null;
    /** Opens the move sheet of a match; a drop opens it with the dropped slot picked. */
    const openSheet = (match, pick) =>
      openMoveSheet({
        snap: drawn,
        stage,
        match,
        pick,
        returnFocus: () => focusMoveButton(match.id),
        onConfirm: (move) => moveMatch({ stageId: stage.id, version: drawn.version, ...move }),
      });
    // A drop changes this copy (`draggable`). A full plan saves it at once; any other plan opens
    // the sheet and keeps the drawn order (`dropAction`).
    const dropOrder = [...order];
    const onDrop = (to) => () => {
      const after = [...dropOrder];
      const moved = matches.find((m) => m.id === after[to]);
      if (dropAction(planShape({ stage, matches })) === "sheet") {
        dropOrder.splice(0, dropOrder.length, ...order);
        openSheet(moved, { to, mode: "insert" });
        return;
      }
      void moveMatch({
        stageId: stage.id,
        before: order,
        after,
        version: drawn.version,
        ...moveToast({ snap: drawn, stage, match: moved, order: after, other: null }),
      });
    };
    parts.push(
      h(
        "section",
        { class: "stage-block" },
        h("h3", { text: title }),
        stage.kind === "group"
          ? button(
              t.schedule.generate,
              async () => {
                if (matches.length && !confirm(t.schedule.replaces)) return;
                if (await send({ type: "generateGroupSchedule", stageId: stage.id })) render();
              },
              "button ghost",
            )
          : null,
        matches.length === 0
          ? h("p", { class: "muted", text: t.schedule.empty })
          : [
              // A stage with one match has no other slot to move it to.
              movable ? h("p", { class: "hint", text: t.schedule.moveHint }) : null,
              // The note stands above the table too, so it shows before the organiser drags.
              note === null ? null : h("p", { class: "hint move-gap", text: note }),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  { class: "data schedule-edit" },
                  h(
                    "thead",
                    {},
                    h(
                      "tr",
                      {},
                      h("th", { scope: "col", text: t.schedule.match }),
                      h("th", { scope: "col", text: t.schedule.time }),
                      h("th", {
                        scope: "col",
                        text: fieldWord(t, fieldNounOf(snap)),
                        hidden: fieldHidden,
                      }),
                      h("th", { scope: "col", text: t.schedule.group }),
                      h("th", { scope: "col", text: t.schedule.home }),
                      h("th", { scope: "col", text: t.schedule.away }),
                      h("th", { scope: "col", text: t.schedule.result }),
                      movable
                        ? h("th", {
                            scope: "col",
                            class: "visually-hidden-text",
                            text: t.schedule.move,
                          })
                        : null,
                    ),
                  ),
                  h(
                    "tbody",
                    {},
                    matches.map((m, i) => {
                      const issues = issuesFor((x) => x.subject === m.id);
                      const moveButton = h("button", {
                        type: "button",
                        class: "button ghost move-open",
                        text: t.schedule.move,
                        "aria-label": fmt(t.schedule.moveLabel, { n: m.number }),
                        onClick: () => openSheet(m),
                      });
                      return draggable(
                        h(
                          "tr",
                          {
                            class: `sortable${conflictIds.has(m.id) ? " conflict" : ""}`,
                            "data-match": m.id,
                          },
                          h("td", { text: m.number }),
                          h("td", { text: timeOf(m.scheduledAt) }),
                          h("td", { text: m.field, hidden: fieldHidden }),
                          h("td", {}, matchContext(snap, m), chipFor(m)),
                          h("td", { text: participantName(snap, m.home) }),
                          h("td", { text: participantName(snap, m.away) }),
                          h("td", {}, scoreText(m), issueList(issues)),
                          movable ? h("td", { class: "row-buttons" }, moveButton) : null,
                        ),
                        dropOrder,
                        i,
                        onDrop(i),
                      );
                    }),
                  ),
                ),
              ),
              h("h4", { text: t.schedule.conflicts }),
              conflicts.length === 0
                ? h("p", { class: "muted", text: t.schedule.noConflicts })
                : h(
                    "ul",
                    { class: "issues" },
                    conflicts.map((c) =>
                      h("li", { class: "warning", text: conflictText(snap, c) }),
                    ),
                  ),
            ],
      ),
    );
  }
  if (stages.length === 0) parts.push(h("p", { class: "muted", text: t.schedule.empty }));
  return h("div", {}, parts);
}

/** Draws the step again and keeps the focus on the move button of the row that had it. */
function renderKeepingMoveFocus() {
  const id = document.activeElement?.closest?.("tr")?.dataset?.match;
  render();
  if (id) focusMoveButton(id);
}

const focusMoveButton = (matchId) => matchRow(matchId)?.querySelector(".move-open")?.focus();

/**
 * The snapshot a move shows before the room answers, and the one it was drawn from. A refused or
 * lost write brings back the drawn one, unless a newer state arrived in the meantime.
 */
let moveShown = null;
let moveDrawn = null;

/** Moves a match: the schedule shows it at once, a toast offers the undo, a refusal rolls back. */
const moveMatch = createMover({
  write: async (command, options) => {
    const answer = await send(command, options);
    if (answer) {
      moveShown = null;
      moveDrawn = null;
      // The toast confirms the move; an older notice (a lost answer) is no longer true.
      notice("");
      renderKeepingMoveFocus();
    }
    return answer;
  },
  showPlan: ({ stageId, order }) => {
    const stage = snap.state.stages.find((s) => s.id === stageId);
    moveDrawn = snap;
    moveShown = withOrder(snap, { stage, order });
    snap = moveShown;
    renderKeepingMoveFocus();
  },
  showRoom: () => {
    if (snap === moveShown) snap = moveDrawn;
    moveShown = null;
    moveDrawn = null;
    renderKeepingMoveFocus();
  },
  toast,
  texts: { undo: t.schedule.undo, undone: t.schedule.undone },
});

// ---------------------------------------------------------------------------------------------
// Step: finals

function renderFinals() {
  const first = groupStage();
  const parts = [h("h2", { text: t.steps.finals })];
  if (!first) {
    parts.push(h("p", { class: "muted", text: t.schedule.empty }));
    return h("div", {}, parts);
  }
  const sourceGroups = snap.state.groups.filter((g) => g.stageId === first.id);
  const later = laterStages()[0];
  const laterMatches = later ? snap.matches.filter((m) => m.stageId === later.id) : [];
  if (later && laterMatches.length) {
    parts.push(
      h("p", {
        class: "hint",
        text: countText({
          n: laterMatches.length,
          one: t.finals.currentOne,
          many: t.finals.current,
        }),
      }),
    );
  }
  const kinds = [
    ["none", t.finals.none],
    ["placement", t.finals.placement, sourceGroups.length === 2 ? null : t.finals.needsTwo],
    ["semifinal", t.finals.semifinal, sourceGroups.length === 2 ? null : t.finals.needsTwo],
    ["quarterfinal", t.finals.quarterfinal, sourceGroups.length === 4 ? null : t.finals.needsFour],
    ["followUp", t.finals.followUp],
  ];
  const currentKind = later ? (later.kind === "group" ? "followUp" : "semifinal") : "none";
  const defaults = later ?? { matchMinutes: first.matchMinutes, pauseMinutes: 5, fields: 1 };
  /** Each field of the form by name, so that a kind can show only the ones it needs. */
  const fieldNodes = {
    thirdPlace: h(
      "label",
      { class: "check" },
      input({ type: "checkbox", name: "thirdPlace", checked: true }),
      h("span", { text: t.finals.thirdPlace }),
    ),
    placementsBelow: h(
      "label",
      { class: "check" },
      input({ type: "checkbox", name: "placementsBelow" }),
      h("span", { text: t.finals.placementsBelow }),
    ),
    ranks: field(t.finals.ranks, input({ name: "ranks", value: "1,2", pattern: "[0-9 ,]+" })),
    groupCount: field(
      t.finals.groupCount,
      input({ name: "groupCount", type: "number", min: 1, max: 8, value: 1 }),
    ),
    timing: h(
      "div",
      { class: "grid-form narrow-fields" },
      field(
        t.groups.matchMinutes,
        input({
          name: "matchMinutes",
          type: "number",
          min: 1,
          max: 240,
          value: defaults.matchMinutes,
        }),
      ),
      field(
        t.groups.pauseMinutes,
        input({
          name: "pauseMinutes",
          type: "number",
          min: 0,
          max: 240,
          value: defaults.pauseMinutes,
        }),
      ),
      field(
        fieldsWord(t, fieldNounOf(snap)),
        input({ name: "fields", type: "number", min: 1, max: 32, value: defaults.fields }),
      ),
    ),
  };
  const previewList = h("ul", {});
  const form = h(
    "form",
    { class: "form" },
    h(
      "fieldset",
      {},
      h("legend", { text: t.finals.kind }),
      kinds.map(([value, label, blocked]) =>
        h(
          "label",
          { class: "check" },
          input({
            type: "radio",
            name: "kind",
            value,
            checked: value === currentKind,
            disabled: Boolean(blocked),
          }),
          h("span", {}, label, blocked ? h("small", { class: "hint", text: ` ${blocked}` }) : null),
        ),
      ),
    ),
    h(
      "div",
      { class: "grid-form" },
      fieldNodes.thirdPlace,
      fieldNodes.placementsBelow,
      fieldNodes.ranks,
      fieldNodes.groupCount,
    ),
    fieldNodes.timing,
    h(
      "div",
      { class: "preview" },
      h("p", { class: "hint", text: t.finals.previewTitle }),
      previewList,
    ),
    h(
      "div",
      { class: "form-actions" },
      h("button", { type: "submit", class: "button", text: t.finals.create }),
    ),
  );
  /** The choice as typed in the form. */
  const readChoice = () => {
    const data = new FormData(form);
    const kind = formText(data, "kind", "none");
    const ranks = formText(data, "ranks", "1")
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isInteger(x) && x > 0);
    return {
      kind,
      thirdPlace: data.get("thirdPlace") === "on",
      placementsBelow: data.get("placementsBelow") === "on",
      ranks: ranks.length ? ranks : [1],
      followUpGroups: Math.max(1, Number(data.get("groupCount")) || 1),
      timing: {
        matchMinutes: Number(data.get("matchMinutes")),
        pauseMinutes: Number(data.get("pauseMinutes")),
        fields: Number(data.get("fields")),
      },
    };
  };
  /** Shows the fields of the chosen kind and the matches it makes. */
  const showChoice = () => {
    const choice = readChoice();
    const shown = finalsFields(choice.kind);
    for (const [name, node] of Object.entries(fieldNodes)) node.hidden = !shown.includes(name);
    fill(
      previewList,
      finalsPreview({ ...choice, groupNames: sourceGroups.map((g) => g.name) }, t.finals, fmt).map(
        (line) => h("li", { text: line }),
      ),
    );
  };
  form.addEventListener("change", showChoice);
  form.addEventListener("input", showChoice);
  showChoice();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { kind, thirdPlace, placementsBelow, ranks, followUpGroups, timing } = readChoice();
    // One command replaces the whole final round: if the room refuses it, the old one stays.
    const groupIds = sourceGroups.map((g) => g.id);
    let round;
    if (kind === "none") {
      round = { kind: "none" };
    } else if (kind === "followUp") {
      const names =
        followUpGroups === 1
          ? [t.finals.roundName]
          : Array.from({ length: followUpGroups }, (_, i) => `${t.finals.roundName} ${LETTERS[i]}`);
      round = {
        kind: "followUp",
        ...timing,
        ranks,
        names,
        ...(followUpGroups === 1 ? { placesFrom: 1 } : {}),
      };
    } else {
      const bracket =
        kind === "placement"
          ? { kind, groupIds: groupIds.slice(0, 2) }
          : kind === "semifinal"
            ? { kind, groupIds: groupIds.slice(0, 2), thirdPlace, placementsBelow }
            : { kind, groupIds: groupIds.slice(0, 4), thirdPlace };
      round = { kind: "bracket", ...timing, bracket };
    }
    const ok = await send({ type: "replaceFinalRound", sourceStageId: first.id, round });
    if (ok) render();
  });
  parts.push(form);
  return h("div", {}, parts);
}

// ---------------------------------------------------------------------------------------------
// Step: helper links

/** The text that names a helper link: its example names a field only when there are several. */
const helperLabelText = () =>
  hasSeveralFields(snap.matches)
    ? fmt(t.helpers.label, { field: fieldLabel(t, fieldNounOf(snap), 1) })
    : t.helpers.labelOneField;

function linkBox(url) {
  const field = h("input", {
    readonly: true,
    value: url,
    class: "mono",
    "aria-label": helperLabelText(),
  });
  const copy = button(
    t.common.copy,
    async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = t.common.copied;
      } catch {
        field.select();
      }
    },
    "button ghost",
  );
  return h(
    "div",
    { class: "fresh-link" },
    h("p", { class: "hint", text: t.helpers.once }),
    h("div", { class: "copy-row" }, field, copy),
    h("div", { class: "qr" }, qrCode(url, 200)),
  );
}

function renderHelpers() {
  const noun = fieldNounOf(snap);
  if (freshLink && !isLinkActive(freshLink.linkId, snap.helperLinks ?? [])) freshLink = null;
  const form = h(
    "form",
    { class: "form inline-form" },
    field(helperLabelText(), input({ name: "label", required: true, maxlength: 60 })),
    // With one field a link shows that field anyway: there is nothing to choose.
    hasSeveralFields(snap.matches)
      ? field(
          t.helpers.forField,
          h(
            "select",
            { name: "field" },
            h("option", { value: "", text: fmt(t.helper.allFields, nounSlots(t, noun)) }),
            planFields(snap).map((n) =>
              h("option", { value: String(n), text: fieldLabel(t, noun, n) }),
            ),
          ),
        )
      : null,
    h("button", { type: "submit", class: "button", text: t.helpers.create }),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const label = formText(data, "label", "").trim();
    const fieldValue = formText(data, "field", "");
    const answer = await send({ type: "rotateHelperLink", label });
    if (answer?.data?.token) {
      const url = helperLinkUrl({
        origin: location.origin,
        token: answer.data.token,
        field: fieldValue === "" ? null : Number(fieldValue),
      });
      freshLink = { linkId: answer.data.linkId, url };
      render();
    }
  });
  const links = [...(snap.helperLinks ?? [])].reverse();
  return h(
    "div",
    {},
    h("h2", { text: stepLabel("helpers") }),
    h("p", { class: "hint", text: t.helpers.intro }),
    form,
    freshLink ? linkBox(freshLink.url) : null,
    links.length === 0
      ? h("p", {
          class: "muted",
          text: hasSeveralFields(snap.matches)
            ? fmt(t.helpers.none, nounSlots(t, noun))
            : t.helpers.noneOneField,
        })
      : h(
          "ul",
          { class: "link-list" },
          links.map((l) =>
            h(
              "li",
              { class: l.revokedAt ? "revoked" : "" },
              h("strong", { text: l.label }),
              h("span", {
                class: "hint",
                text: fmt(t.helpers.createdAt, {
                  time: new Date(l.createdAt).toLocaleString(document.documentElement.lang),
                }),
              }),
              h("span", {
                class: `badge ${l.revokedAt ? "draft" : "public"}`,
                text: l.revokedAt ? t.helpers.revoked : t.helpers.active,
              }),
              l.revokedAt
                ? null
                : button(
                    t.helpers.revoke,
                    async () => {
                      if (!confirm(fmt(t.helpers.revokeConfirm, { label: l.label }))) return;
                      if (await send({ type: "revokeHelperLink", linkId: l.id })) {
                        redrawKeepingInput();
                      }
                    },
                    "button ghost small",
                  ),
            ),
          ),
        ),
  );
}

// ---------------------------------------------------------------------------------------------
// Step: results

function scoreInputs(m, key) {
  const values = inputValuesOf(m);
  const onInput = (event) => markInput(m.id, event.target);
  return h(
    "span",
    { class: "score-inputs" },
    input({
      type: "number",
      min: 0,
      max: 99,
      autocomplete: "off",
      name: `${key}-home`,
      value: values[`${key}-home`],
      "aria-label": `${t.schedule.home} ${fmt(t.common.matchNumber, { n: m.number })}`,
      onInput,
    }),
    ":",
    input({
      type: "number",
      min: 0,
      max: 99,
      autocomplete: "off",
      name: `${key}-away`,
      value: values[`${key}-away`],
      "aria-label": `${t.schedule.away} ${fmt(t.common.matchNumber, { n: m.number })}`,
      onInput,
    }),
  );
}

/**
 * The input handler of a score field: only the organiser's input makes a field typed
 * (`afterInput`), so a redraw never turns a shown value into an entry.
 */
function markInput(matchId, field) {
  const row = matchRow(matchId);
  markTyped(
    field,
    afterInput({
      value: field.value,
      drawn: field.defaultValue,
      over: overOf(field),
      idle: !rowGuard.busy(matchId),
      version: Number(row?.dataset.version),
    }),
  );
}

/**
 * The shoot-out field of a result row: at a level score, and only in a match that may record a
 * shoot-out (`penaltiesAllowed`), so the page never offers what the room refuses.
 */
const offersPenalties = (m) =>
  Boolean(m.score) &&
  m.score.home === m.score.away &&
  penaltiesAllowed(m, snap.state.settings.tiebreakOrder);

/**
 * Sends the commands of a results row one after the other, each after the room answered the one
 * before, and draws the result. `chain` holds what the row sent before in this run of the row
 * guard (`startChain` for the first commands of a run). Each command goes out as `planSend`
 * decides, so the room refuses a waiting command when another device changed the match after the
 * state the organiser saw. A typed value that a saved command sent ends (`saveRowInput`). The
 * first command that fails stops the row. The row keeps only what the organiser typed, because
 * only an input event makes a value typed and every other input shows the state the page drew.
 * The organiser may have left the step while a command was on its way: then
 * the page redraws as for a change from outside, which leaves a form step alone. "Gespeichert."
 * comes last and only if no notice to check came up meanwhile (`checkNotices`): a dropped entry,
 * or a conflict or refusal of another row's command during this run. Each answer status updates
 * what the row remembers of a failed undo (`undoNamedAfter`). Answers the chain after the last
 * command when the room took every command, else null.
 */
async function sendFromRow(commands, chain) {
  const noticesBefore = checkNotices;
  let at = chain;
  for (const [sent, command] of commands.entries()) {
    const plan = planSend(at, command);
    const body = await send(plan.command, {
      quiet: true,
      expectedVersion: plan.expectedVersion,
      onStatus: (status) => rememberUndo(command.matchId, undoNamedAfter(plan.command, status)),
    });
    if (body) {
      at = chainAfter(at, plan.command, body);
      saveRowInput(command.matchId, plan.command, at.basis === body ? body : null);
      continue;
    }
    // An earlier command of the row was saved: the row shows that, not the entry before it.
    if (step === "results" && sent > 0) redrawKeepingInput();
    return null;
  }
  if (step === "results") redrawKeepingInput();
  else showLiveChange();
  if (checkNotices === noticesBefore) notice(t.common.saved, "ok");
  return at;
}

/**
 * The commands of an Abpfiff in a results row. A score typed and not yet saved is saved first, and
 * the match ends only after the room took it. An entry that is no score sends nothing and says so
 * (null).
 */
function finishPlan(match, readTyped) {
  const plan = finishCommands({ matchId: match.id, saved: match.score, typed: readTyped() });
  if (plan.valid) return plan.commands;
  notice(fmt(t.helper.finishNotSent, { message: t.results.scoreInvalid }));
  return null;
}

/** Marks a results row for its phase in the row guard (`rowCue`). */
function paintRowCue(row, phase) {
  const cue = rowCue(phase, t.results.busy);
  if (cue.busy) row.setAttribute("aria-busy", cue.busy);
  else row.removeAttribute("aria-busy");
  const status = row.querySelector(".row-status");
  // The line keeps its height when it is empty, so the rows below do not move.
  if (status) status.textContent = cue.status ?? "";
}

/**
 * A results row waits for one answer at a time (`createRowGuard`): a click during the wait sends
 * after the answer, or not at all when it repeats the commands on their way. The waiting row shows
 * it; its buttons stay in place and keep the focus.
 */
const rowGuard = createRowGuard({
  onChange: (matchId, phase) => {
    const row = matchRow(matchId);
    if (row) paintRowCue(row, phase);
  },
});

/**
 * The entry a failed undo of each results row named, by match id (`undoNamedAfter`). It lives as
 * long as the page: a reload draws the room's state, and the room refuses a stale name anyway.
 */
const failedUndoByMatch = new Map();

/** Keeps or ends what a results row remembers of a failed undo. */
function rememberUndo(matchId, entryVersion) {
  if (entryVersion === null) failedUndoByMatch.delete(matchId);
  else failedUndoByMatch.set(matchId, entryVersion);
}

/**
 * The click handler of a results row button. `commands` reads the row at the click, so a click
 * during the wait sends what the row showed at that click. A click that finds the row idle starts
 * the run at once, in the click, with the version of the state the organiser saw in the row
 * (`seenVersion`) and the entry a failed undo of the row named.
 */
const rowAction = (matchId, commands) => () => {
  const planned = commands();
  if (planned === null) return Promise.resolve("ignored");
  return rowGuard.run(matchId, planned, (list, chain) =>
    sendFromRow(
      list,
      chain ?? startChain(seenVersionOf(matchId), failedUndoByMatch.get(matchId) ?? null),
    ),
  );
};

/**
 * The version of the state the organiser saw in a results row (`seenVersion`). It starts from the
 * version the row was drawn with, not from the version the page holds: the answer to a command of
 * another row can bring a newer state, and this row shows it only after that row's run ends. Only
 * a click on a button of the row asks, so the row is there. That newer state can lack the match
 * (another device changed the plan): then the row's own version is the bound, and the room
 * refuses a command for a match it does not hold.
 */
function seenVersionOf(matchId) {
  const row = matchRow(matchId);
  const match = snap.matches.find((m) => m.id === matchId);
  return seenVersion({
    over: readRowInput(row, null).over,
    state: match ? inputValuesOf(match) : {},
    version: Number(row.dataset.version),
  });
}

function renderResults() {
  const rows = snap.matches.map((m) => {
    const row = h("tr", {
      class: m.id === focusMatch ? `${m.status} focus` : m.status,
      "data-match": m.id,
      "data-key": resultKey(m),
      "data-version": snap.version,
    });
    const status = h("span", { class: "row-status hint" });
    const ready = m.home.kind === "team" && m.away.kind === "team";
    const typedText = (key) => ({
      home: row.querySelector(`[name="${key}-home"]`).value,
      away: row.querySelector(`[name="${key}-away"]`).value,
    });
    const read = (key) => {
      const { home, away } = typedText(key);
      return { home: Number(home), away: Number(away) };
    };
    const readTyped = () => typedText("s");
    const actions = [];
    if (m.status === "scheduled") {
      actions.push(
        button(
          t.helper.start,
          rowAction(m.id, () => [{ type: "startMatch", matchId: m.id }]),
          "button small",
          { disabled: !ready },
        ),
      );
    } else {
      actions.push(
        button(
          t.results.setScore,
          rowAction(m.id, () => [{ type: "setScore", matchId: m.id, score: read("s") }]),
          "button ghost small",
        ),
      );
      if (offersPenalties(m)) {
        actions.push(
          button(
            t.helper.savePenalties,
            rowAction(m.id, () => [{ type: "setPenalties", matchId: m.id, penalties: read("p") }]),
            "button ghost small",
          ),
        );
      }
      if (m.status === "live") {
        actions.push(
          button(
            t.helper.finish,
            rowAction(m.id, () => finishPlan(m, readTyped)),
            "button small",
            { disabled: m.needsPenalties },
          ),
        );
      }
      actions.push(
        button(
          t.helper.undo,
          rowAction(m.id, () => [{ type: "undo", matchId: m.id }]),
          "button ghost small",
        ),
      );
    }
    fill(
      row,
      h("td", { text: m.number }),
      h("td", { text: timeOf(m.scheduledAt) }),
      h("td", {}, matchContext(snap, m), chipFor(m)),
      h("td", { text: participantName(snap, m.home) }),
      h("td", { text: participantName(snap, m.away) }),
      h(
        "td",
        {},
        m.status === "scheduled" ? "" : scoreInputs(m, "s"),
        offersPenalties(m)
          ? h("span", { class: "pen" }, `${t.helper.penalties} `, scoreInputs(m, "p"))
          : null,
        m.needsPenalties ? h("small", { class: "warn", text: t.helper.finishBlocked }) : null,
      ),
      h("td", { class: "row-buttons" }, actions, status),
    );
    paintRowCue(row, rowGuard.phase(m.id));
    return row;
  });
  return h(
    "div",
    {},
    h("h2", { text: t.steps.results }),
    h("p", { class: "hint", text: t.results.intro }),
    snap.matches.length === 0
      ? h("p", { class: "muted", text: t.schedule.empty })
      : h(
          "div",
          { class: "table-wrap" },
          h(
            "table",
            { class: "data results" },
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                [
                  t.schedule.match,
                  t.schedule.time,
                  t.schedule.group,
                  t.schedule.home,
                  t.schedule.away,
                  t.schedule.result,
                  "",
                ].map((x) => h("th", { scope: "col", text: x })),
              ),
            ),
            h("tbody", {}, rows),
          ),
        ),
  );
}

// ---------------------------------------------------------------------------------------------
// Step: decisions (lots, shoot-out after the group, place by hand)

function renderDecisions() {
  const parts = [h("h2", { text: t.steps.decisions })];
  // Lots.
  const needLots = snap.groups.filter((g) => g.table.rows.some((r) => r.needsDecider === "lots"));
  parts.push(
    h("h3", { text: t.decisions.lotsTitle }),
    snap.tournament.lotsDrawn
      ? h("p", { text: t.decisions.lotsDrawn })
      : [
          needLots.length
            ? h(
                "ul",
                { class: "issues" },
                needLots.map((g) =>
                  h("li", {
                    class: "warning",
                    text: fmt(t.decisions.lotsNeeded, { group: g.name }),
                  }),
                ),
              )
            : h("p", { class: "muted", text: t.decisions.lotsNotNeeded }),
          button(t.decisions.lotsDraw, async () => {
            if (!confirm(t.decisions.lotsConfirm)) return;
            if (await send({ type: "drawLots" })) render();
          }),
        ],
  );
  // Shoot-out after the group: one order per tied rank.
  parts.push(h("h3", { text: t.decisions.shootoutTitle }));
  draft.shootout ??= {};
  let any = false;
  for (const g of snap.groups) {
    const tied = g.table.rows.filter((r) => r.needsDecider === "shootout");
    const byRank = new Map();
    for (const r of tied) byRank.set(r.rank, [...(byRank.get(r.rank) ?? []), r.teamId]);
    if (g.shootout) {
      any = true;
      parts.push(
        h(
          "p",
          {},
          fmt(t.decisions.shootoutRecorded, {
            group: g.name,
            teams: g.shootout.map((id) => teamName(snap, id)).join(", "),
          }),
          " ",
          button(
            t.common.remove,
            async () => {
              if (await send({ type: "setShootout", groupId: g.id, teamIds: null })) render();
            },
            "button ghost small",
          ),
        ),
      );
    }
    for (const [rank, ids] of byRank) {
      any = true;
      const key = `${g.id}-${rank}`;
      const order = (draft.shootout[key] ??= [...ids]);
      const list = h("ol", { class: "sortable-list" });
      const redraw = () =>
        fill(
          list,
          order.map((id, i) =>
            h(
              "li",
              { class: "sortable" },
              h("span", { class: "grow", text: teamName(snap, id) }),
              moveButtons(order, i, redraw, teamName(snap, id)),
            ),
          ),
        );
      redraw();
      parts.push(
        h("p", {
          class: "warn",
          text: fmt(t.decisions.shootoutNeeded, {
            group: g.name,
            teams: ids.map((id) => teamName(snap, id)).join(", "),
          }),
        }),
        list,
        button(t.decisions.shootoutSave, async () => {
          if (await send({ type: "setShootout", groupId: g.id, teamIds: order })) {
            delete draft.shootout[key];
            render();
          }
        }),
      );
    }
  }
  if (!any) parts.push(h("p", { class: "muted", text: t.decisions.shootoutNone }));
  // Place by hand.
  const groups = snap.groups.filter((g) => g.table.rows.length > 0);
  if (groups.length) {
    const groupSelect = h(
      "select",
      { name: "group" },
      groups.map((g) => h("option", { value: g.id, text: g.name })),
    );
    const teamSelect = h("select", { name: "team" });
    const syncTeams = () => {
      const g = groups.find((x) => x.id === groupSelect.value) ?? groups[0];
      fill(
        teamSelect,
        g.table.rows.map((r) => h("option", { value: r.teamId, text: teamName(snap, r.teamId) })),
      );
    };
    groupSelect.addEventListener("change", syncTeams);
    syncTeams();
    const form = h(
      "form",
      { class: "form grid-form" },
      field(t.decisions.overrideGroup, groupSelect),
      field(t.decisions.overrideTeam, teamSelect),
      field(
        t.decisions.overrideRank,
        input({ name: "rank", type: "number", min: 1, max: 64, required: true, value: 1 }),
      ),
      field(t.decisions.overrideReason, input({ name: "reason", required: true, maxlength: 200 })),
      h(
        "div",
        { class: "form-actions" },
        h("button", { type: "submit", class: "button", text: t.decisions.overrideSave }),
      ),
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const ok = await send({
        type: "setRankOverride",
        groupId: formText(data, "group"),
        teamId: formText(data, "team"),
        rank: Number(data.get("rank")),
        reason: formText(data, "reason").trim(),
      });
      if (ok) render();
    });
    parts.push(
      h("h3", { text: t.decisions.overrideTitle }),
      h("p", { class: "hint", text: t.decisions.overrideHint }),
      form,
    );
  }
  const overrides = snap.state.overrides ?? [];
  if (overrides.length) {
    parts.push(
      h("h4", { text: t.decisions.overrides }),
      h(
        "ul",
        { class: "link-list" },
        overrides.map((o) =>
          h(
            "li",
            {},
            h("strong", {
              text: `${snap.groups.find((g) => g.id === o.groupId)?.name ?? o.groupId}: ${o.rank}. ${teamName(snap, o.teamId)}`,
            }),
            h("span", { class: "hint", text: o.reason }),
            button(
              t.common.remove,
              async () => {
                if (
                  await send({
                    type: "setRankOverride",
                    groupId: o.groupId,
                    teamId: o.teamId,
                    rank: null,
                  })
                )
                  render();
              },
              "button ghost small",
            ),
          ),
        ),
      ),
    );
  }
  parts.push(
    issueList(issuesFor((i) => i.code === "overrideRejected" || i.code === "invalidShootout")),
  );
  return h("div", {}, parts);
}

// ---------------------------------------------------------------------------------------------
// Step: publish

function renderPublish() {
  const isPublic = snap.visibility === "public";
  const plan = `/t/${page.slug}`;
  const missing = snap.publishMissing ?? [];
  const links = [
    [t.publish.plan, plan],
    [t.publish.tv, `${plan}/tv`],
    [t.publish.tvFull, `${plan}/tv?ansicht=voll`],
    [t.publish.print, `${plan}/print`],
    [t.publish.embed, `${plan}/embed?view=table`],
  ];
  return h(
    "div",
    {},
    h("h2", { text: t.steps.publish }),
    h("p", { text: isPublic ? t.publish.publicText : t.publish.draftText }),
    !isPublic && missing.length > 0
      ? h(
          "div",
          { class: "checklist" },
          h("p", { text: t.publish.notReadyTitle }),
          h(
            "ul",
            {},
            missing.map((key) => h("li", { text: t.publish.missing[key] })),
          ),
        )
      : null,
    button(
      isPublic ? t.publish.makeDraft : t.publish.makePublic,
      async () => {
        if (await send({ type: "setVisibility", visibility: isPublic ? "draft" : "public" }))
          render();
      },
      isPublic ? "button ghost" : "button",
      { disabled: !isPublic && missing.length > 0 },
    ),
    h("h3", { text: t.publish.links }),
    h(
      "ul",
      { class: "link-list" },
      links.map(([label, path]) =>
        h(
          "li",
          {},
          h("strong", { text: label }),
          isPublic
            ? h("a", { href: withLang(path), text: path })
            : h("span", { class: "mono", text: path }),
        ),
      ),
    ),
    h("h3", { text: t.issues.title }),
    problemsSection(),
  );
}

/** The "Probleme" text or list of the publish step (`problemsState`). */
function problemsSection() {
  switch (problemsState(snap, t)) {
    case "notChecked":
      return h("p", { class: "muted", text: t.issues.notChecked });
    case "none":
      return h("p", { class: "muted", text: t.issues.none });
    case "unknown":
      return h("p", { class: "muted", text: t.issues.unknown });
    default:
      return issueList(snap.issues);
  }
}

// ---------------------------------------------------------------------------------------------
// Step: audit log

/** True once the first page of the log has arrived. */
const auditLoaded = () => audit.done || audit.entries.length > 0;

/** Starts loading the log unless it is loaded or on its way. */
function loadAuditOnce() {
  if (auditLoaded() || audit.loading) return;
  audit.loading = true;
  void loadAudit();
}

async function loadAudit(more = false) {
  const before = more && audit.entries.length ? `&before=${audit.entries.at(-1).seq}` : "";
  const res = await api(`${base}/audit?limit=50${before}`);
  if (res.status !== 200) {
    // A later step change or hover tries again.
    audit.loading = false;
    return;
  }
  audit = {
    entries: more ? [...audit.entries, ...res.body.entries] : res.body.entries,
    done: res.body.entries.length < 50,
  };
  if (step === "audit") {
    render();
    markDataReady();
  }
}

/** What the activity sentences name: matches, their sides and helper links of the current state. */
const activityView = {
  matchNumber: (id) => snap.matches.find((m) => m.id === id)?.number ?? null,
  sideName: (id, side) => {
    const match = snap.matches.find((m) => m.id === id);
    return match ? participantName(snap, match[side]) : null;
  },
  linkLabel: (id) => (snap.helperLinks ?? []).find((l) => l.id === id)?.label ?? null,
  nouns: () => nounSlots(t, fieldNounOf(snap)).nouns,
};

function renderAudit() {
  loadAuditOnce();
  return h(
    "div",
    {},
    h("h2", { text: t.steps.audit }),
    audit.entries.length === 0
      ? h("p", { class: "muted", text: t.audit.empty })
      : h(
          "ol",
          { class: "activity" },
          audit.entries.map((entry) =>
            h(
              "li",
              {},
              h("time", {
                datetime: entry.at,
                text: new Date(entry.at).toLocaleString(document.documentElement.lang),
              }),
              h("span", { text: activityLine({ entry, view: activityView, audit: t.audit, fmt }) }),
            ),
          ),
        ),
    audit.done ? null : button(t.audit.more, () => void loadAudit(true), "button ghost"),
  );
}

// ---------------------------------------------------------------------------------------------
// Frame

const RENDERERS = {
  settings: renderSettings,
  teams: renderTeams,
  groups: renderGroups,
  schedule: renderSchedule,
  finals: renderFinals,
  helpers: renderHelpers,
  results: renderResults,
  decisions: renderDecisions,
  publish: renderPublish,
  audit: renderAudit,
  [HOME]: renderHome,
};

/** What the clock changes on the overview as drawn: expected times and overdue hints. */
let homeTiming = "";

function renderHome() {
  const { shown, now, key } = timingOf(snap);
  homeTiming = key;
  return renderOverview(shown, nav, now, { signIns: page.signIns, origin: location.origin });
}

function renderStatus() {
  const name = slot("name");
  if (name) name.textContent = snap.tournament.name;
  const vis = slot("visibility");
  if (vis) fill(vis, statusBadge(snap));
}

function render() {
  useMatchWords(fieldNounOf(snap));
  renderStatus();
  const container = slot("step");
  container.dataset.stepCurrent = step;
  fill(container, RENDERERS[step]());
  fill(slot("detail-nav"), overviewBack(step, nav));
}

/**
 * Opens a step inside the page, without a reload, and keeps the address in step. With `match`,
 * the results step opens on that match: its row is in view and its first control has the focus.
 */
function goTo(next, match) {
  markRouteStart();
  step = next;
  focusMatch = match ?? null;
  draft = {};
  notice("");
  history.pushState(null, "", stepHref(location, next, match));
  render();
  focusStep();
  // The audit log shows its data once it has loaded (`loadAudit`).
  if (next !== "audit" || auditLoaded()) markDataReady();
}

/**
 * Puts the focus on the focused match row: its first enabled control, else the step itself (a
 * match whose teams are not decided has none). False when the row is not on the page.
 */
function focusOnMatch() {
  const row = focusMatch && matchRow(focusMatch);
  if (!row) return false;
  row.scrollIntoView?.({ block: "center" });
  const controls = [...row.querySelectorAll("input"), ...row.querySelectorAll("button")];
  (controls.find((control) => !control.disabled) ?? slot("step")).focus?.();
  return true;
}

/** The row of a match in the results table. Compared by value, so no id can break a selector. */
const matchRow = (id) =>
  [...slot("step").querySelectorAll("tr")].find((row) => row.dataset.match === id);

/** Moves the focus into the step that just opened: the focused match row, else the step. */
function focusStep() {
  if (!focusOnMatch()) slot("step").focus?.();
}

/**
 * The audit log loads ahead when the pointer or the focus reaches the link to its step. One
 * listener on the page serves every such link, also one that a later redraw adds.
 */
function loadAuditAhead(event) {
  if (event.target?.closest?.('[data-step="audit"]')) loadAuditOnce();
}
const AHEAD_EVENTS = ["pointerover", "pointerdown", "focusin"];
for (const type of AHEAD_EVENTS) {
  document.addEventListener(type, loadAuditAhead, { passive: true });
}
onLeave(() => {
  for (const type of AHEAD_EVENTS) document.removeEventListener(type, loadAuditAhead);
});

/** The command palette and the shortcuts ask for a step (palette.js). */
const onOpenStep = (event) => goTo(resolveStep(event.detail?.step));
document.addEventListener(OPEN_STEP_EVENT, onOpenStep);
onLeave(() => document.removeEventListener(OPEN_STEP_EVENT, onOpenStep));
const onPopState = () => {
  step = stepFromUrl();
  focusMatch = matchFromUrl();
  draft = {};
  render();
  focusStep();
};
window.addEventListener("popstate", onPopState);
onLeave(() => window.removeEventListener("popstate", onPopState));

/** Draws a state that arrived from outside, for example another organiser's change. */
function showLiveChange() {
  if (step === "teams") syncTeamRows();
  // Do not redraw a form the organiser is typing in; the next save uses the new version.
  if (!FORM_STEPS.has(step)) redrawKeepingInput();
}

/** A link of the overview, named across a redraw by its step, its match and its place. */
const linkId = (link) =>
  [link.dataset.step, link.dataset.match ?? "", link.dataset.place ?? ""].join("/");

/**
 * Draws the step again for a change from outside. Every results row is drawn fresh, so no row
 * shows a score or a button from before the change. What the organiser typed or focused in a row
 * comes back as `keepRowInput` decides, and a dropped entry is named in the notice. On the
 * overview, the link that had the focus gets it back. The create form of the helper links step
 * keeps its typed label and chosen field.
 */
function redrawKeepingInput() {
  const held = [...slot("step").querySelectorAll("tr")]
    .filter((row) => row.dataset.match)
    .map((row) => ({ id: row.dataset.match, before: readRowInput(row, document.activeElement) }))
    .filter(({ before }) => before.focus !== null || Object.keys(before.typed).length > 0);
  const helperForm = step === "helpers" ? slot("step").querySelector("form") : null;
  const active = document.activeElement;
  const typedHelper = helperForm ? readHelperForm(helperForm, active) : null;
  const linked = step === HOME && slot("step").contains(active) ? linkId(active) : null;
  render();
  if (typedHelper) writeHelperForm(slot("step").querySelector("form"), typedHelper);
  const reset = [];
  for (const { id, before } of held) {
    const row = matchRow(id);
    const kept = keepRowInput({
      before,
      fresh: row ? freshRowOf(row) : null,
      carried: carriedBy(rowGuard.pending(id)),
    });
    if (row) writeRowInput(row, kept);
    if (kept.dropped) reset.push(snap.matches.find((m) => m.id === id)?.number ?? id);
  }
  if (reset.length > 0) {
    checkNotices += 1;
    notice(lostInputNotice({ numbers: reset, locale, texts: t.results.inputReset }));
  }
  if (linked) {
    [...slot("step").querySelectorAll("a")].find((link) => linkId(link) === linked)?.focus();
  }
}

/**
 * Draws the step again after the room refused a command of a results row as a conflict. The row
 * keeps what the organiser typed, so it can be sent again; nothing of it was saved. Every other
 * input shows the new state. The conflict notice told the organiser to check the entry, so each
 * typed value now replaces the new state (`overAfterConflict`).
 */
function redrawKeepingRow(matchId) {
  const before = step === "results" && matchId ? matchRow(matchId) : null;
  const held = before ? readRowInput(before, document.activeElement) : null;
  render();
  const row = held ? matchRow(matchId) : null;
  const match = snap.matches.find((m) => m.id === matchId);
  if (!row || !match) return;
  const over = overAfterConflict({
    typed: held.typed,
    state: inputValuesOf(match),
    version: snap.version,
  });
  writeRowInput(row, { typed: held.typed, over, focus: held.focus });
}

/**
 * After the room took a command of a results row: the typed values that the command sent end, and
 * the others replace the room's values of a checked `answer` (`afterSave`). The row is not drawn
 * again here; a typed value that ends shows the saved value until the next draw.
 */
function saveRowInput(matchId, command, answer) {
  const row = step === "results" ? matchRow(matchId) : null;
  if (!row) return;
  const held = readRowInput(row, null);
  const saved = answer?.adminSnapshot?.matches?.find((m) => m.id === matchId);
  const kept = afterSave({
    typed: held.typed,
    over: held.over,
    command,
    answer: saved ? { values: inputValuesOf(saved), version: answer.adminSnapshot.version } : null,
  });
  writeRowInput(row, { ...kept, focus: null });
}

// The clock alone moves expected times and overdue hints on the overview: draw it again when one
// of them changed. Other steps show no times that the clock changes.
onEveryMinute(() => {
  if (step === HOME && timingOf(snap).key !== homeTiming) redrawKeepingInput();
});

wireLogout();
slot("step").setAttribute("tabindex", "-1");
render();
focusOnMatch();
connectShared({
  wsPath: `${base}/ws`,
  pollPath: `${base}/state`,
  version: snap.version,
  onSnapshot: (next) => {
    const { snap: taken, changed } = takeNewerSnapshot(snap, next);
    snap = taken;
    renderStatus();
    if (changed) showLiveChange();
  },
  onStatus: (state) => showConnection(state, snap, connectionLabels()),
});
