// "Bereit für den Turniertag?": the checks the organiser overview shows before the first match.
// Each check is green or names what is missing and the place that fixes it. Pure, so that a test
// runs it without a page: the snapshot and two page facts in, a list of check results out.

import { planFields } from "../fields.js";
import { problemsState } from "../publish-problems.js";

/**
 * @typedef {{
 *   visibility?: string,
 *   broken?: boolean,
 *   tournament?: { slug?: string, startAt?: string },
 *   matches?: { field: number, status?: string }[],
 *   helperLinks?: { revokedAt?: string | null }[],
 *   issues?: { code: string }[],
 *   publishMissing?: string[],
 * }} ReadinessSnapshot
 * @typedef {{ step: string } | { href: string }} Fix The step of the page, or a page of its own.
 * @typedef {(
 *   | { id: "signIns", ok: boolean, fix: Fix, signIns: number }
 *   | { id: "helpers", ok: boolean, fix: Fix, links: number, fields: number }
 *   | { id: "public", ok: boolean, fix: Fix, reason: "draft" | "broken" | null }
 *   | { id: "schedule", ok: boolean, fix: Fix, reason: "missing" | "issues" | null, issues: number }
 *   | { id: "start", ok: boolean, fix: Fix, reason: "unset" | "past" | null, startAt: string }
 *   | { id: "links", ok: boolean, fix: Fix, isPublic: boolean }
 * )} ReadinessCheck
 */

/** A local date and time of the tournament, "2027-01-09T09:00". */
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** The account page, where the organiser adds a passkey. */
export const ACCOUNT_PATH = "/admin/account";

/**
 * True while the check belongs on the overview: no match has started. From the first Anpfiff on
 * the overview leads to result entry, and the check has done its job.
 *
 * @param {ReadinessSnapshot} snap
 */
export const showsReadiness = (snap) =>
  (snap.matches ?? []).every((match) => match.status === undefined || match.status === "scheduled");

/** At least two ways to sign in for the organisers, so that one lost phone locks nobody out.
 *
 * @param {number} signIns
 */
function signInsCheck(signIns) {
  return { id: "signIns", ok: signIns >= 2, fix: { href: ACCOUNT_PATH }, signIns };
}

/**
 * One active helper link per field. The room does not store the field of a link (it is a part of
 * the link's address only), so the check counts links against fields.
 *
 * @param {ReadinessSnapshot} snap
 */
function helpersCheck(snap) {
  const links = (snap.helperLinks ?? []).filter((link) => !link.revokedAt).length;
  const fields = Math.max(planFields({ matches: snap.matches ?? [] }).length, 1);
  return { id: "helpers", ok: links >= fields, fix: { step: "helpers" }, links, fields };
}

/**
 * Public, and the room can show its plan: a broken room answers the public page with 503.
 *
 * @param {ReadinessSnapshot} snap
 */
function publicCheck(snap) {
  const reason = snap.visibility !== "public" ? "draft" : snap.broken ? "broken" : null;
  return { id: "public", ok: reason === null, fix: { step: "publish" }, reason };
}

/**
 * The problems of the publish step: none, or the step that fixes them.
 *
 * @param {ReadinessSnapshot} snap
 */
function scheduleCheck(snap) {
  const state = problemsState(snap, { issueTexts: {} });
  const issues = (snap.issues ?? []).length;
  if (state === "none") {
    return { id: "schedule", ok: true, fix: { step: "publish" }, reason: null, issues };
  }
  if (state === "notChecked") {
    const step = (snap.publishMissing ?? [])[0] === "teams" ? "teams" : "schedule";
    return { id: "schedule", ok: false, fix: { step }, reason: "missing", issues };
  }
  return { id: "schedule", ok: false, fix: { step: "publish" }, reason: "issues", issues };
}

/**
 * A start time that is set and not on a day before today. `now` is the wall-clock time of the
 * tournament; without it (an unknown time zone) only "set" counts.
 *
 * @param {ReadinessSnapshot} snap
 * @param {string | null} now
 */
function startCheck(snap, now) {
  const startAt = snap.tournament?.startAt ?? "";
  const reason = !LOCAL_DATE_TIME.test(startAt)
    ? "unset"
    : now && startAt.slice(0, 10) < now.slice(0, 10)
      ? "past"
      : null;
  return { id: "start", ok: reason === null, fix: { step: "settings" }, reason, startAt };
}

/**
 * The TV and print links exist with the tournament. They show the plan once it is public; that
 * is the public check's job, so a draft does not fail this one too.
 *
 * @param {ReadinessSnapshot} snap
 */
function linksCheck(snap) {
  return {
    id: "links",
    ok: Boolean(snap.tournament?.slug),
    fix: { step: "publish" },
    isPublic: snap.visibility === "public",
  };
}

/**
 * The checks in the order an organiser works through them. `signIns` is the number of working
 * sign-in methods of the org's organisers; a page without it (an older server) leaves that check
 * out instead of failing it.
 *
 * @param {ReadinessSnapshot} snap
 * @param {{ signIns?: number | null, now: string | null }} facts
 * @returns {ReadinessCheck[]}
 */
export function readinessChecks(snap, { signIns, now }) {
  return /** @type {ReadinessCheck[]} */ (
    [
      typeof signIns === "number" ? signInsCheck(signIns) : null,
      helpersCheck(snap),
      publicCheck(snap),
      scheduleCheck(snap),
      startCheck(snap, now),
      linksCheck(snap),
    ].filter(Boolean)
  );
}
