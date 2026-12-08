// The tournament overview, the page the organiser opens first: "Als Nächstes" with the next
// step (on the tournament day: the running and next matches, each one tap from its result
// entry), and every step as a line with its state. A step opens as a page of its own with a way
// back to the overview; there is no tab row. A late match shows its expected time, and a live
// match past its time a hint that leads to its Abpfiff.

import {
  countText,
  dateText,
  fmt,
  h,
  matchContext,
  participantName,
  scoreText,
  t,
  withLang,
} from "../core.js";
import { fieldLabel, fieldNounOf, hasSeveralFields, nounSlots } from "../fields.js";
import { kickOff, overdueText } from "../kick-off.js";
import { overdue } from "../overdue.js";
import { nextActions } from "./next-actions.js";
import { overviewCounts, setupChecklist } from "./overview-model.js";
import { stepLabel, stepLink } from "./parts.js";
import { readinessChecks, showsReadiness } from "./readiness.js";
import { DAY_STEPS, HOME } from "./structure.js";

/** @typedef {{ goTo: (step: string, match?: string) => void }} Navigation */

/** "1 Spiel", "4 Spiele". */
const matchesText = (n) =>
  countText({ n, one: t.detail.matchesCountOne, many: t.detail.matchesCount });

/** "0 von 1 Spiel gespielt", "2 von 4 Spielen gespielt". */
const playedText = ({ played, matches }) =>
  matches === 1
    ? fmt(t.detail.playedCountOne, { played })
    : fmt(t.detail.playedCount, { played, total: matches });

/** The short state of a step, next to its name. */
function stateText(step, counts, snap) {
  switch (step) {
    case "settings":
      return [dateText(snap.tournament.date), snap.tournament.venue].filter(Boolean).join(", ");
    case "teams":
      return countText({ n: counts.teams, one: t.detail.teamsCountOne, many: t.detail.teamsCount });
    case "groups":
      return countText({
        n: counts.groups,
        one: t.detail.groupsCountOne,
        many: t.detail.groupsCount,
      });
    case "schedule":
      return matchesText(counts.matches);
    case "finals":
      return counts.finalsMatches ? matchesText(counts.finalsMatches) : t.detail.optional;
    case "helpers":
      return fmt(t.detail.linksCount, { n: counts.helperLinks });
    case "results":
      return [playedText(counts), counts.live ? fmt(t.detail.liveCount, { n: counts.live }) : null]
        .filter(Boolean)
        .join(", ");
    case "decisions":
      return counts.openDecisions
        ? fmt(t.detail.decisionsOpen, { n: counts.openDecisions })
        : t.detail.nothingOpen;
    case "publish":
      return counts.isPublic ? t.detail.publicState : t.detail.draftState;
    default:
      return t.detail.auditHint;
  }
}

/**
 * @param {Navigation} nav
 * @param {{ step: string, counts: ReturnType<typeof overviewCounts>, snap: any, done?: boolean }} line
 */
function overviewLine(nav, { step, counts, snap, done }) {
  return h(
    "li",
    { class: done === undefined ? "overview-line" : `overview-line ${done ? "done" : "open"}` },
    done === undefined
      ? null
      : h("span", { class: "mark", "aria-label": done ? t.detail.done : t.detail.open }),
    stepLink(nav, { step, place: "line", label: stepLabel(step) }),
    h("span", { class: "hint", text: stateText(step, counts, snap) }),
  );
}

/** The parts of a match row of the tournament day: when, who, score, and the closing part. */
function matchParts(snap, match, { live, closing }) {
  const field = hasSeveralFields(snap.matches)
    ? fieldLabel(t, fieldNounOf(snap), match.field)
    : null;
  return [
    h(
      "span",
      { class: "next-when" },
      live
        ? h("span", { class: "live-badge", text: t.plan.statusLive })
        : h("span", { class: "next-time" }, kickOff(match)),
      field ? h("span", { text: field }) : null,
    ),
    h(
      "span",
      { class: "next-teams" },
      h("span", { text: participantName(snap, match.home) }),
      h("strong", { class: "next-score", text: live ? scoreText(match) : t.detail.versus }),
      h("span", { text: participantName(snap, match.away) }),
    ),
    h("span", {
      class: "next-meta",
      text: `${fmt(t.common.matchNumber, { n: match.number })} · ${matchContext(snap, match)}`,
    }),
    closing,
  ];
}

/** One match of the tournament day as a link to its result entry. */
function matchLink(nav, snap, match, live) {
  return stepLink(nav, {
    step: "results",
    match: match.id,
    place: "match",
    className: `next-match${live ? " live" : ""}`,
    content: matchParts(snap, match, {
      live,
      closing: h("span", { class: "next-go", text: t.detail.enterResult }),
    }),
  });
}

/** A match whose teams are not decided yet: it names what it waits for and opens nothing. */
function waitingRow(snap, match) {
  return h(
    "div",
    { class: "next-waiting" },
    matchParts(snap, match, {
      live: false,
      closing: h("span", { class: "next-go", text: t.detail.waitingForTeams }),
    }),
  );
}

/** A match that follows a running match on its field: it names its place in line and opens nothing. */
function queuedRow(snap, match) {
  return h(
    "div",
    { class: "next-queued" },
    matchParts(snap, match, {
      live: false,
      closing: h("span", { class: "next-go", text: t.detail.queued }),
    }),
  );
}

/** The step that a draft tournament still needs, next to the matches of the day. */
function stepRow(nav, step) {
  return stepLink(nav, {
    step,
    place: "next",
    className: "next-match next-step",
    content: [
      h("span", { class: "next-problem", text: t.detail.nextText[step] }),
      h("span", { class: "next-go", text: t.detail.nextAction[step] }),
    ],
  });
}

/**
 * "Spiel 7 läuft seit 25 Min. Abpfiff vergessen?" under a live match past its time (`overdue`).
 * It opens the match's result entry, where Abpfiff is, with the checks Abpfiff needs.
 */
function overdueRow(nav, snap, match, late) {
  return stepLink(nav, {
    step: "results",
    match: match.id,
    place: "overdue",
    className: `next-overdue ${late.level}`,
    content: [
      h("span", { class: "next-problem", text: overdueText(snap, match, late) }),
      h("span", { class: "next-go", text: t.detail.goToFinish }),
    ],
  });
}

/** The rows of an action: a live match past its time gets its hint below it. */
function dayRows(nav, snap, action, now) {
  const row = h("li", {}, dayRow(nav, snap, action));
  const late =
    action.kind === "match" && action.live
      ? overdue({ match: action.match, stages: snap.stages, now })
      : null;
  return late ? [row, h("li", {}, overdueRow(nav, snap, action.match, late))] : row;
}

/** One row of the tournament day list for an action of `nextActions`. */
function dayRow(nav, snap, action) {
  switch (action.kind) {
    case "match":
      return matchLink(nav, snap, action.match, action.live);
    case "waiting":
      return waitingRow(snap, action.match);
    case "queued":
      return queuedRow(snap, action.match);
    case "step":
      return stepRow(nav, action.step);
    default:
      return stepLink(nav, {
        step: action.step,
        place: `decision-${action.group.id}`,
        className: "next-decision",
        content: [
          h("span", {
            class: "next-problem",
            text: fmt(
              action.decider === "lots" ? t.detail.decisionLots : t.detail.decisionShootout,
              { group: action.group.name },
            ),
          }),
          h("span", { class: "next-go", text: t.detail.decide }),
        ],
      });
  }
}

/** "Als Nächstes": the parts of the section for the actions of `nextActions`. */
function nextParts(snap, nav, now) {
  const actions = nextActions(snap);
  const [first] = actions;
  if (first.kind === "step") {
    return [
      h("p", { text: t.detail.nextText[first.step] }),
      stepLink(nav, {
        step: first.step,
        place: "next",
        label: t.detail.nextAction[first.step],
        className: "button",
      }),
    ];
  }
  if (first.kind === "done") {
    return [
      h("p", { text: t.detail.allPlayed }),
      stepLink(nav, {
        step: "results",
        place: "next",
        label: t.detail.seeResults,
        className: "button",
      }),
    ];
  }
  return [
    h("p", { text: t.detail.nextText.results }),
    h(
      "ul",
      { class: "next-list" },
      actions.map((action) => dayRows(nav, snap, action, now)),
    ),
    stepLink(nav, {
      step: "results",
      place: "all",
      label: t.detail.nextAction.results,
      className: "next-all",
    }),
  ];
}

/** The one line under a failed check: what is missing. */
function problemText(snap, check) {
  const r = t.readiness;
  switch (check.id) {
    case "signIns":
      return r.signIns;
    case "helpers":
      return check.fields === 1
        ? r.helpersOneField
        : fmt(r.helpersFields, {
            links: check.links,
            fields: check.fields,
            ...nounSlots(t, fieldNounOf(snap)),
          });
    case "public":
      return check.reason === "broken" ? r.broken : r.draft;
    case "schedule":
      if (check.reason === "missing") return r.missing;
      return check.issues === 1 ? r.issuesOne : fmt(r.issues, { n: check.issues });
    case "start":
      return check.reason === "past"
        ? fmt(r.past, { date: dateText(check.startAt.slice(0, 10)) })
        : r.unset;
    default:
      return r.linksDraft;
  }
}

/** The label of the link to the place that fixes a check. */
function fixLabel(check) {
  const r = t.readiness;
  switch (check.id) {
    case "signIns":
      return r.signInsFix;
    case "helpers":
      return r.helpersFix;
    case "schedule":
      return check.reason === "missing" ? t.detail.nextAction[check.fix.step] : r.issuesFix;
    case "start":
      return r.startFix;
    default:
      return r.publicFix;
  }
}

/** The link to the place that fixes a check: a step of this page, or a page of its own. */
function fixLink(nav, check) {
  const label = fixLabel(check);
  return "step" in check.fix
    ? stepLink(nav, {
        step: check.fix.step,
        place: `ready-${check.id}`,
        label,
        className: "readiness-fix",
      })
    : h("a", { href: withLang(check.fix.href), class: "readiness-fix", text: label });
}

/** An address to copy: its name, the address in a field, and a copy button. */
function copyRow(label, url) {
  const field = h("input", { readonly: true, value: url, class: "mono", "aria-label": label });
  const copy = h("button", {
    type: "button",
    class: "button ghost small",
    text: t.common.copy,
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = t.common.copied;
      } catch {
        field.select();
      }
    },
  });
  return h(
    "div",
    { class: "copy-row readiness-copy" },
    h("span", { class: "readiness-copy-label", text: label }),
    field,
    copy,
  );
}

/** The TV and print addresses to copy, with a hint while the tournament is a draft. */
function linkRows(snap, check, origin) {
  const plan = `${origin}/t/${snap.tournament.slug}`;
  return [
    check.isPublic ? null : h("p", { class: "readiness-problem", text: t.readiness.linksDraft }),
    copyRow(t.publish.tv, `${plan}/tv`),
    copyRow(t.publish.print, `${plan}/print`),
  ];
}

/** One check: its mark and name, and for a failed check what is missing and where to fix it. */
function readinessLine(nav, snap, check, origin) {
  return h(
    "li",
    {
      class: `overview-line readiness-line ${check.ok ? "done" : "open"}`,
      "data-check": check.id,
    },
    h("span", { class: "mark", "aria-label": check.ok ? t.detail.done : t.detail.open }),
    h("span", { class: "readiness-name", text: t.readiness.names[check.id] }),
    check.ok
      ? null
      : h(
          "p",
          { class: "readiness-problem" },
          h("span", { text: problemText(snap, check) }),
          " ",
          fixLink(nav, check),
        ),
    check.id === "links" && check.ok ? linkRows(snap, check, origin) : null,
  );
}

/**
 * "Bereit für den Turniertag?": the checks of `readinessChecks`, until the first match starts.
 *
 * @param {any} snap
 * @param {Navigation} nav
 * @param {string | null} now
 * @param {ReadinessPage} page
 */
function readinessSection(snap, nav, now, page) {
  if (!showsReadiness(snap)) return null;
  const checks = readinessChecks(snap, { signIns: page.signIns, now });
  const open = checks.filter((check) => !check.ok).length;
  return h(
    "section",
    { class: "overview-part readiness", "aria-labelledby": "overview-ready" },
    h("h2", { id: "overview-ready", text: t.readiness.title }),
    h("p", {
      class: "readiness-sum",
      text: open ? fmt(t.readiness.open, { n: open }) : t.readiness.allSet,
    }),
    h(
      "ul",
      { class: "overview-list" },
      checks.map((check) => readinessLine(nav, snap, check, page.origin)),
    ),
  );
}

/**
 * @typedef {{ signIns?: number | null, origin: string }} ReadinessPage Facts of the page that
 *   the snapshot does not carry: the working sign-ins of the org's organisers and the origin of
 *   the public addresses.
 */

/**
 * The overview of a snapshot. `snap` carries the expected times for `now`, the wall-clock time of
 * the tournament (forecast.js).
 *
 * @param {any} snap
 * @param {Navigation} nav
 * @param {string | null} now
 * @param {ReadinessPage} [page]
 */
export function renderOverview(snap, nav, now, page = { origin: "" }) {
  const counts = overviewCounts(snap);
  return h(
    "div",
    { class: "overview" },
    h(
      "section",
      { class: "overview-next", "aria-labelledby": "overview-next" },
      h("h2", { id: "overview-next", text: t.detail.nextTitle }),
      nextParts(snap, nav, now),
    ),
    readinessSection(snap, nav, now, page),
    h(
      "section",
      { class: "overview-part", "aria-labelledby": "overview-setup" },
      h("h2", { id: "overview-setup", text: t.detail.setup }),
      h(
        "ol",
        { class: "overview-list" },
        setupChecklist(counts).map(({ step, done }) =>
          overviewLine(nav, { step, counts, snap, done }),
        ),
      ),
    ),
    h(
      "section",
      { class: "overview-part", "aria-labelledby": "overview-day" },
      h("h2", { id: "overview-day", text: t.detail.day }),
      h(
        "ul",
        { class: "overview-list" },
        DAY_STEPS.map((step) => overviewLine(nav, { step, counts, snap })),
      ),
    ),
  );
}

/**
 * The way back above a step: a link to the overview. Nothing on the overview itself.
 *
 * @param {string} step
 * @param {Navigation} nav
 */
export function overviewBack(step, nav) {
  return step === HOME
    ? null
    : h(
        "p",
        { class: "crumbs overview-back" },
        stepLink(nav, { step: HOME, label: t.detail.backToOverview }),
      );
}
