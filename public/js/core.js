// Shared helpers of the pages: page text, DOM building, team names and API calls. Every visible
// string comes from the catalog that the server puts into the page (src/i18n).

import { errorMessage } from "./error-text.js";
import { matchTexts } from "./fields.js";
import { WRITE_EVENT } from "./nav-core.js";
import { requestJson } from "./net.js";
import { knockoutRound } from "./round-name.js";
import { scoreParts } from "./score.js";
// Speed metrics of every page (Web Vitals and route changes), see vitals.js.
import "./vitals.js";

const uiData = JSON.parse(document.getElementById("turnierwand-ui")?.textContent ?? "{}");

/** "de" or "en". */
export const locale = uiData.locale ?? "de";
/** The page text of the locale, with the match words of the football vocabulary. */
const catalog = uiData.ui ?? {};

/**
 * The page text of the locale. It reads with the match words of the tournament that the page
 * showed last (`useMatchWords`), so every text of a page stays `t.helper.finish` and the like.
 * Football until a page has a tournament.
 */
export let t = catalog;

/**
 * Switches `t` to the match words of a tournament. Every page entry must call it with the
 * playing-area word of its snapshot before it draws from that snapshot, on each snapshot it draws:
 * a page that skips it reads football. A page shows one tournament and a language switch reloads
 * the page, so one module-wide `t` is enough and no view needs the texts as an argument.
 *
 * @param {unknown} noun what the tournament calls a playing area (`fieldNounOf`)
 */
export function useMatchWords(noun) {
  t = matchTexts(catalog, noun);
}

/** Ordinal of a number: "1st" in English, "1." in German. Same rule as the server. */
export function ordinal(n) {
  if (locale !== "en") return `${n}.`;
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** Fills `{name}` and `{name:ord}` slots. */
export function fmt(template, values = {}) {
  return String(template ?? "").replace(/\{(\w+)(:ord)?\}/g, (slot, name, ord) => {
    const value = values[name];
    if (value === undefined || value === null) return slot;
    return ord && typeof value === "number" ? ordinal(value) : String(value);
  });
}

/**
 * A count with its noun: the singular text for 1, else the plural template filled with `{n}`.
 *
 * @param {{ n: number, one: string, many: string }} count
 */
export const countText = ({ n, one, many }) => (n === 1 ? one : fmt(many, { n }));

/** A text field of a form, or the fallback. */
export function formText(data, name, fallback = "") {
  const value = data.get(name);
  return typeof value === "string" ? value : fallback;
}

/** The JSON of a data block in the page, or null. */
export function readData(id) {
  const node = document.getElementById(id);
  if (!node) return null;
  try {
    return JSON.parse(node.textContent ?? "null");
  } catch {
    return null;
  }
}

/**
 * Builds an element. `attrs`: `class`, `text`, `on<Event>` handlers, booleans for flags, other
 * values as attributes. Children: nodes, strings, arrays, null.
 */
export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** The element with `data-slot="name"`. */
export const slot = (name, root = document) => root.querySelector(`[data-slot="${name}"]`);

/** Replaces the content of a node. */
export function fill(node, ...children) {
  if (!node) return;
  node.replaceChildren();
  append(node, children);
}

/** A path in this site that keeps the language. */
export function withLang(path) {
  if (locale === "de") return path;
  return `${path}${path.includes("?") ? "&" : "?"}lang=en`;
}

/** "09:24" from "2027-01-09T09:24". Times are local wall-clock times of the tournament. */
export const timeOf = (local) => String(local ?? "").slice(11, 16);

/** "Sa., 9. Jänner 2027" from "2027-01-09". */
export function dateText(date) {
  const [y, m, d] = String(date ?? "")
    .split("-")
    .map(Number);
  if (!y || !m || !d) return date ?? "";
  return new Intl.DateTimeFormat(locale === "de" ? "de-AT" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Text of a placeholder label, e.g. "1. Gruppe A" or "Sieger Spiel 12". */
export function placeholderText(label) {
  const p = t.placeholder;
  switch (label?.key) {
    case "groupRank":
      return fmt(p.groupRank, { rank: label.rank, group: label.groupName });
    case "matchWinner":
      return fmt(p.matchWinner, { match: label.matchNumber ?? "?" });
    case "matchLoser":
      return fmt(p.matchLoser, { match: label.matchNumber ?? "?" });
    case "bestOfRank":
      return fmt(p.bestOfRank, { position: label.position, rank: label.rank });
    default:
      return p.unknownTeam;
  }
}

/** Lookup tables of a snapshot. Built once per snapshot. */
export function index(snapshot) {
  if (snapshot.__index) return snapshot.__index;
  const value = {
    teams: new Map(snapshot.teams.map((x) => [x.id, x])),
    groups: new Map(snapshot.groups.map((x) => [x.id, x])),
    stages: new Map(snapshot.stages.map((x) => [x.id, x])),
    matches: new Map(snapshot.matches.map((x) => [x.id, x])),
  };
  Object.defineProperty(snapshot, "__index", { value, enumerable: false });
  return value;
}

export function teamName(snapshot, teamId, short = false) {
  const team = index(snapshot).teams.get(teamId);
  if (!team) return t.placeholder.unknownTeam;
  return short && team.shortName ? team.shortName : team.name;
}

/** Name of a participant: the team, or the placeholder text while it is open. */
export function participantName(snapshot, p, short = false) {
  if (p?.kind === "team") return teamName(snapshot, p.teamId, short);
  return placeholderText(p?.label);
}

/** "3:1", "2:2 (4:3 n. N.)" or "" for a match without a score. */
export function scoreText(match) {
  const { main, penalty } = scoreParts(match, penaltyText);
  return penalty ? `${main} (${penalty})` : main;
}

/** "4:3 n. N." for a shoot-out result. */
export const penaltyText = (penalties) => fmt(t.plan.afterPenalties, penalties);

/** Group name, "Finale", "Spiel um Platz 5" or the stage name of a match. */
export function matchContext(snapshot, match) {
  if (match.groupId) return index(snapshot).groups.get(match.groupId)?.name ?? "";
  if (match.decides) {
    return match.decides.winner === 1
      ? t.plan.final
      : fmt(t.plan.placeMatch, { place: match.decides.winner });
  }
  const round = knockoutRound(match, snapshot.matches);
  return round ? t.plan[round] : t.common.bracketStage;
}

/**
 * Text of a refused request in the page language (`errorMessage` in error-text.js). `options`
 * names an issue subject, e.g. a team, and carries the tournament's words for a playing area.
 */
export function errorText(body, options) {
  return errorMessage(body, t, options);
}

/**
 * JSON request to this site (`requestJson` in net.js). Answers `{ status, body }`; a network
 * failure answers status 0 with the code "network". With `options.timeoutMs`, a request without
 * an answer in time answers status 0 with the code "timeout"; without it the request waits as long
 * as the browser does, as the organiser pages want.
 * @param {string} path
 * @param {unknown} [body]
 * @param {string} [method]
 * @param {{ timeoutMs?: number }} [options]
 */
export async function api(path, body, method, options) {
  const write = body !== undefined || (method !== undefined && method !== "GET");
  // A write makes pages that nav.js loaded ahead stale: it drops them before and after.
  if (write) document.dispatchEvent(new Event(WRITE_EVENT));
  try {
    return await requestJson(path, body, method, options);
  } finally {
    if (write) document.dispatchEvent(new Event(WRITE_EVENT));
  }
}

/** "14:05": the time of an ISO instant in the tournament's timezone. */
export function changeTime(iso, timeZone) {
  const date = new Date(iso ?? "");
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale === "de" ? "de-AT" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: timeZone || "Europe/Vienna",
    }).format(date);
  } catch {
    return "";
  }
}

/**
 * Shows the connection state in `[data-slot=connection]` with the time of the last change. The
 * version stays in `data-version` for support and tests; people read the time. `own` replaces
 * labels of single states, for example "Verbunden" on a page that is not public.
 */
export function showConnection(state, snapshot, own = {}) {
  const node = slot("connection");
  if (!node) return;
  node.dataset.state = state;
  const labels = {
    online: t.common.online,
    offline: t.common.offline,
    linkRevoked: t.common.linkGone,
    notPublic: t.common.notPublic,
    ...own,
  };
  const label = labels[state] ?? t.common.connecting;
  if (snapshot?.version !== undefined) node.dataset.version = String(snapshot.version);
  const time = changeTime(snapshot?.updatedAt, snapshot?.tournament?.timezone);
  node.textContent = time ? `${label} · ${fmt(t.common.asOfLabel, { time })}` : label;
}

/** Buttons that have their sign-out handler: nav.js keeps the organiser bar across pages. */
const loggingOut = new WeakSet();

/** The sign-out button of the organiser bar. */
export function wireLogout() {
  for (const button of document.querySelectorAll('[data-action="logout"]')) {
    if (loggingOut.has(button)) continue;
    loggingOut.add(button);
    button.addEventListener("click", async () => {
      await api("/api/v1/auth/logout", {});
      location.href = withLang("/login");
    });
  }
}
