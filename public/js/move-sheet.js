// The sheet that moves one match to another slot of its stage: a dialog on a wide screen, a sheet
// from the bottom on a phone (style sheet). It works from the snapshot the page drew, so it sends
// no request of its own. Picking a slot shows what changes before anything is saved.
//
// Keyboard and screen readers: a modal `<dialog>` keeps the focus inside and closes on Escape;
// the slots are radio buttons, so the arrow keys move between them and each step updates the
// preview, whose summary sits in a polite live region. Closing gives the focus back to the button
// that opened the sheet.

import { fmt, h, participantName, t, teamName, timeOf } from "./core.js";
import { fieldLabel, fieldNounOf, hasSeveralFields } from "./fields.js";
import {
  DEFAULT_MOVE_MODE,
  MOVE_MODES,
  moveChanges,
  movedOrder,
  newClashes,
  placesOf,
  stageMatches,
} from "./move-plan.js";
import { onLeave } from "./page.js";

/** The words of a match's state in the slot list; a planned match has none. */
const STATUS_TEXT = { live: () => t.schedule.slotLive, final: () => t.schedule.slotFinal };

/**
 * The words for a place in the plan: `at` reads "um 10:40" in a sentence, `placeText` "10:40" in a
 * list. With several fields both name the field too; with one field they name none.
 *
 * @param {{ matches: { field: number }[], tournament?: { fieldNoun?: string } }} snap
 */
export function placeWords(snap) {
  const several = hasSeveralFields(snap.matches);
  const noun = fieldNounOf(snap);
  const parts = (place) => ({
    time: timeOf(place.scheduledAt),
    field: fieldLabel(t, noun, place.field),
  });
  return {
    /** @param {{ scheduledAt: string, field: number }} place */
    at: (place) =>
      several ? fmt(t.schedule.atTimeOnField, parts(place)) : fmt(t.schedule.atTime, parts(place)),
    /** @param {{ scheduledAt: string, field: number }} place */
    placeText: (place) =>
      several ? fmt(t.schedule.placeOnField, parts(place)) : timeOf(place.scheduledAt),
  };
}

/**
 * Opens the sheet for `match`. `onConfirm` gets the new order of the stage and the sentence for
 * the toast; the sheet closes right after it. `returnFocus` puts the focus back on the row's
 * button as the page shows it then: a redraw may have replaced the button that opened the sheet.
 *
 * @param {{
 *   snap: any,
 *   stage: { id: string, matchMinutes: number, pauseMinutes: number, fields: number },
 *   match: { id: string, number: number },
 *   returnFocus: () => void,
 *   onConfirm: (move: { before: string[], after: string[], text: string }) => void,
 * }} sheet
 */
export function openMoveSheet({ snap, stage, match, returnFocus, onConfirm }) {
  const matches = stageMatches(snap.matches, stage.id);
  const order = matches.map((m) => m.id);
  const from = order.indexOf(match.id);
  const places = placesOf({ stage, start: matches[0].scheduledAt, count: order.length });
  const { at, placeText } = placeWords(snap);
  const numberOf = (m) => fmt(t.common.matchNumber, { n: m.number });
  const pairing = (m) =>
    `${participantName(snap, m.home)} ${t.detail.versus} ${participantName(snap, m.away)}`;

  let to = -1;
  let mode = DEFAULT_MOVE_MODE;
  const after = () => movedOrder({ order, from, to, mode });

  const summary = h("p", { class: "move-summary" });
  const clashLine = h("p", { class: "move-clash", hidden: true });
  // One live region for the summary and the warning, so a screen reader hears both at a pick.
  const preview = h(
    "div",
    { class: "move-preview", role: "status", "aria-live": "polite" },
    summary,
    clashLine,
  );
  const changeList = h("ul", { class: "move-changes" });
  const confirm = h("button", { type: "submit", class: "button", text: t.schedule.confirmMove });

  /** The preview of the picked slot and mode, or the prompt to pick one. */
  function showPreview() {
    confirm.disabled = to < 0;
    if (to < 0) {
      summary.textContent = t.schedule.pickSlot;
      clashLine.hidden = true;
      changeList.replaceChildren();
      return;
    }
    const changes = moveChanges({ stage, matches, order: after() });
    const moved = changes.find((c) => c.id === match.id);
    const others = changes.length - (moved ? 1 : 0);
    const clashes = newClashes({ stage, matches, order: after() });
    clashLine.hidden = clashes.length === 0;
    clashLine.textContent = clashText(clashes);
    summary.textContent = [
      fmt(t.schedule.movedTo, { match: numberOf(match), at: at(moved?.to ?? places[from]) }),
      others === 0
        ? ""
        : fmt(others === 1 ? t.schedule.othersChangeOne : t.schedule.othersChange, { n: others }),
    ]
      .filter(Boolean)
      .join(" ");
    changeList.replaceChildren(
      ...changes.map((c) =>
        h(
          "li",
          { class: c.id === match.id ? "moved" : null },
          fmt(t.schedule.changeLine, {
            match: numberOf(c),
            from: placeText(c.from),
            to: placeText(c.to),
          }),
        ),
      ),
    );
  }

  /** One warning for every team that the move puts twice into one slot. */
  function clashText(clashes) {
    const [first] = clashes;
    if (!first) return "";
    if (clashes.length === 1) {
      return fmt(t.schedule.clashesOne, {
        team: teamName(snap, first.teamId),
        time: timeOf(first.scheduledAt),
      });
    }
    return fmt(t.schedule.clashes, {
      n: clashes.length,
      teams: clashes.map((clash) => teamName(snap, clash.teamId)).join(", "),
    });
  }

  const slotRadios = matches.map((m, i) => {
    const status = STATUS_TEXT[m.status]?.() ?? null;
    const own = i === from;
    return h(
      "label",
      { class: `move-slot${own ? " own" : ""}` },
      h("input", {
        type: "radio",
        name: "slot",
        value: String(i),
        disabled: own,
        onChange: () => {
          to = i;
          showPreview();
        },
      }),
      h("span", { class: "move-slot-when", text: placeText(places[i]) }),
      h(
        "span",
        { class: "move-slot-match" },
        own ? t.schedule.slotOwn : `${numberOf(m)}: ${pairing(m)}`,
        status ? h("span", { class: "move-slot-status", text: ` · ${status}` }) : null,
      ),
    );
  });

  const modeRadios = MOVE_MODES.map((value) =>
    h(
      "label",
      { class: "move-mode" },
      h("input", {
        type: "radio",
        name: "mode",
        value,
        checked: value === mode,
        onChange: () => {
          mode = value;
          showPreview();
        },
      }),
      h("span", { text: t.schedule.modes[value] }),
    ),
  );

  const titleId = `move-title-${match.id}`;
  const dialog = h(
    "dialog",
    { class: "move-sheet", "aria-labelledby": titleId },
    h(
      "form",
      {
        method: "dialog",
        onSubmit: (event) => {
          event.preventDefault();
          if (to < 0) return;
          const next = after();
          const other = mode === "swap" ? matches[to] : null;
          // The page draws the move first, so the focus goes back to the row as drawn now.
          onConfirm({
            before: order,
            after: next,
            text: other
              ? fmt(t.schedule.swapped, { match: numberOf(match), other: numberOf(other) })
              : fmt(t.schedule.moved, {
                  match: numberOf(match),
                  at: at(places[next.indexOf(match.id)]),
                }),
          });
          close();
        },
      },
      h("h2", { id: titleId, text: fmt(t.schedule.sheetTitle, { n: match.number }) }),
      h(
        "p",
        { class: "muted" },
        fmt(t.schedule.sheetNow, { match: pairing(match), at: at(places[from]) }),
      ),
      h(
        "fieldset",
        { class: "move-slots" },
        h("legend", { text: t.schedule.slotsLegend }),
        h("div", { class: "move-slot-list" }, slotRadios),
      ),
      h(
        "div",
        { class: "move-foot" },
        h(
          "fieldset",
          { class: "move-modes" },
          h("legend", { text: t.schedule.modesLegend }),
          modeRadios,
        ),
        preview,
        changeList,
        h(
          "div",
          { class: "form-actions" },
          confirm,
          h("button", {
            type: "button",
            class: "button ghost",
            text: t.common.cancel,
            onClick: () => close(),
          }),
        ),
      ),
    ),
  );

  let open = true;
  /** Closes the sheet once, by a button, by Escape or by a page change, and gives back the focus. */
  function close() {
    if (!open) return;
    open = false;
    dialog.close();
    dialog.remove();
    returnFocus();
  }
  dialog.addEventListener("close", close);
  onLeave(close);

  showPreview();
  document.body.append(dialog);
  dialog.showModal();
  slotRadios
    .map((label) => label.querySelector("input"))
    .find((radio) => !radio.disabled)
    ?.focus();
  return dialog;
}
