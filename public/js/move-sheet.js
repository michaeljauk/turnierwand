// The sheet that moves one match to another slot of its stage: a dialog on a wide screen, a sheet
// from the bottom on a phone (style sheet). It works from the snapshot the page drew, so it sends
// no request of its own. Picking a slot shows what changes before anything is saved.
//
// Keyboard and screen readers: a modal `<dialog>` keeps the focus inside and closes on Escape;
// the slots are radio buttons, so the arrow keys move between them and each step updates the
// preview, whose summary sits in a polite live region. Closing gives the focus back to the button
// that opened the sheet.

import { conflictText } from "./conflict-text.js";
import { fmt, h, participantName, t, teamName, timeOf } from "./core.js";
import { fieldLabel, fieldNounOf, hasSeveralFields, nounSlots } from "./fields.js";
import {
  DEFAULT_MOVE_MODE,
  MOVE_MODES,
  keepsPlan,
  moveChanges,
  movedOrder,
  newConflicts,
  placesByMatch,
  planShape,
  shapeNote,
  stageMatches,
  teamsTwice,
  withOrder,
} from "./move-plan.js";
import { onLeave } from "./page.js";

/**
 * Enter in a radio button would submit the form (implicit submission), and a move that cannot be
 * undone must not save by a key that only picks. So the radio buttons of the sheet swallow Enter;
 * the arrow keys keep their native job, and the confirm button takes Enter and Space itself.
 * https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#implicit-submission
 *
 * @param {{ key: string, preventDefault: () => void }} event
 */
function holdEnter(event) {
  if (event.key === "Enter") event.preventDefault();
}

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
 * The note above a plan whose moves change more than the picked matches (`shapeNote`), in the
 * tournament's words for a field; null for a full plan.
 *
 * @param {{ snap: any, stage: { id: string, matchMinutes: number, pauseMinutes: number, fields: number } }} plan
 * @returns {string | null}
 */
export function moveNote({ snap, stage }) {
  const note = shapeNote(planShape({ stage, matches: stageMatches(snap.matches, stage.id) }));
  return note === null ? null : fmt(t.schedule[note], nounSlots(t, fieldNounOf(snap)));
}

/**
 * The toast of a saved move. It offers the undo only when the old order brings back every old
 * time (`keepsPlan`); otherwise it says how many other matches got a new time, because the room
 * closed the gaps of the plan and the undo could not open them again.
 *
 * @param {{
 *   snap: any,
 *   stage: { id: string, matchMinutes: number, pauseMinutes: number, fields: number },
 *   match: { id: string, number: number },
 *   order: string[],
 *   other: { number: number } | null,
 * }} move `order` is the new order of the stage; `other` is the match of a swap.
 * @returns {{ text: string, undoable: boolean }}
 */
export function moveToast({ snap, stage, match, order, other }) {
  const matches = stageMatches(snap.matches, stage.id);
  const { at } = placeWords(snap);
  const numberOf = (m) => fmt(t.common.matchNumber, { n: m.number });
  const place = placesByMatch({ stage, matches, order }).get(match.id) ?? match;
  const moved = fmt(t.schedule.moved, { match: numberOf(match), at: at(place) });
  if (keepsPlan({ stage, matches })) {
    const text = other
      ? fmt(t.schedule.swapped, { match: numberOf(match), other: numberOf(other) })
      : moved;
    return { text, undoable: true };
  }
  const others = moveChanges({ stage, matches, order }).filter((c) => c.id !== match.id).length;
  const retimed =
    others === 0
      ? ""
      : others === 1
        ? t.schedule.retimedOne
        : fmt(t.schedule.retimed, { n: others });
  return { text: [moved, retimed].filter(Boolean).join(" "), undoable: false };
}

/**
 * Opens the sheet for `match`. `onConfirm` gets the new order of the stage and the toast
 * (`moveToast`); the sheet closes right after it. `returnFocus` puts the focus back on the row's
 * button as the page shows it then: a redraw may have replaced the button that opened the sheet.
 * `pick` opens the sheet with a slot and a mode already picked, for a drop (`dropAction`): the
 * preview shows at once, and only the confirm saves.
 *
 * @param {{
 *   snap: any,
 *   stage: { id: string, matchMinutes: number, pauseMinutes: number, fields: number },
 *   match: { id: string, number: number },
 *   returnFocus: () => void,
 *   onConfirm: (move: { before: string[], after: string[], text: string, undoable: boolean }) => void,
 *   pick?: { to: number, mode: "swap" | "insert" },
 * }} sheet
 */
export function openMoveSheet({ snap, stage, match, returnFocus, onConfirm, pick }) {
  const matches = stageMatches(snap.matches, stage.id);
  const order = matches.map((m) => m.id);
  const from = order.indexOf(match.id);
  // A plan with gaps changes more than the picked matches; the sheet says so before the pick.
  const keeps = keepsPlan({ stage, matches });
  const note = moveNote({ snap, stage });
  const { at, placeText } = placeWords(snap);
  const numberOf = (m) => fmt(t.common.matchNumber, { n: m.number });
  const pairing = (m) =>
    `${participantName(snap, m.home)} ${t.detail.versus} ${participantName(snap, m.away)}`;

  let to = pick?.to ?? -1;
  let mode = pick?.mode ?? DEFAULT_MOVE_MODE;
  const after = () => movedOrder({ order, from, to, mode });

  const summary = h("p", { class: "move-summary" });
  const clashLine = h("p", { class: "move-clash", hidden: true });
  // One live region for the warning and the summary, so a screen reader hears both at a pick. The
  // warning comes first, above the summary.
  const preview = h(
    "div",
    { class: "move-preview", role: "status", "aria-live": "polite" },
    clashLine,
    summary,
  );
  const changeList = h("ul", { class: "move-changes" });
  const conflictList = h("ul", { class: "move-conflicts" });
  const confirm = h("button", { type: "submit", class: "button", text: t.schedule.confirmMove });
  const cancel = h("button", {
    type: "button",
    class: "button ghost",
    text: t.common.cancel,
    onClick: () => close(),
  });

  /**
   * What scrolls into view stops above the confirm block, which sticks over the sheet's bottom:
   * the scroll padding of the form is the height of that block.
   */
  function syncScrollPadding() {
    form.style.setProperty("scroll-padding-bottom", `${confirmBlock.offsetHeight}px`);
  }

  /** The preview of the picked slot and mode, or the prompt to pick one. */
  function showPreview() {
    confirm.disabled = to < 0;
    fillPreview();
    // The block has its new height only after the preview is drawn. The scroll that follows a
    // pick needs it at once; the observer below keeps it right when the block changes later.
    syncScrollPadding();
  }

  /** Draws the summary, the warning and the list of changes of the picked slot and mode. */
  function fillPreview() {
    if (to < 0) {
      summary.textContent = t.schedule.pickSlot;
      clashLine.hidden = true;
      changeList.replaceChildren();
      conflictList.replaceChildren();
      return;
    }
    const next = after();
    const changes = moveChanges({ stage, matches, order: next });
    const moved = changes.find((c) => c.id === match.id);
    const others = changes.length - (moved ? 1 : 0);
    showConflicts(newConflicts({ state: snap.state, stage, order: next }), next);
    summary.textContent = [
      fmt(t.schedule.movedTo, { match: numberOf(match), at: at(moved?.to ?? match) }),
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

  /**
   * The warning about every conflict the room will list after the move and did not list before:
   * one line with their number and the teams that play twice, then each conflict in the words of
   * the schedule step, named as the plan reads after the move.
   */
  function showConflicts(conflicts, next) {
    clashLine.hidden = conflicts.length === 0;
    if (conflicts.length === 0) {
      clashLine.textContent = "";
      conflictList.replaceChildren();
      return;
    }
    const teams = teamsTwice({ conflicts, matches: snap.state.matches });
    const teamLine =
      teams.length === 0
        ? ""
        : teams.length === 1
          ? fmt(t.schedule.clashesOne, { team: teamName(snap, teams[0]) })
          : fmt(t.schedule.clashes, {
              n: teams.length,
              teams: teams.map((teamId) => teamName(snap, teamId)).join(", "),
            });
    clashLine.textContent = [
      conflicts.length === 1
        ? t.schedule.conflictsNewOne
        : fmt(t.schedule.conflictsNew, { n: conflicts.length }),
      teamLine,
    ]
      .filter(Boolean)
      .join(" ");
    const view = withOrder(snap, { stage, order: next });
    conflictList.replaceChildren(
      ...conflicts.map((c) => h("li", { class: "warning", text: conflictText(view, c) })),
    );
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
        checked: i === to,
        disabled: own,
        onKeydown: holdEnter,
        onChange: () => {
          to = i;
          showPreview();
        },
      }),
      h("span", { class: "move-slot-when", text: placeText(m) }),
      h(
        "span",
        { class: "move-slot-match" },
        own ? t.schedule.slotOwn : `${numberOf(m)}: ${pairing(m)}`,
        status ? h("span", { class: "move-slot-status", text: ` · ${status}` }) : null,
      ),
    );
  });

  // Only a plan without gaps gives a swapped match exactly the old time.
  const modeText = (value) =>
    value === "swap" && !keeps ? t.schedule.swapInOrder : t.schedule.modes[value];
  const modeRadios = MOVE_MODES.map((value) =>
    h(
      "label",
      { class: "move-mode" },
      h("input", {
        type: "radio",
        name: "mode",
        value,
        checked: value === mode,
        onKeydown: holdEnter,
        onChange: () => {
          mode = value;
          showPreview();
        },
      }),
      h("span", { text: modeText(value) }),
    ),
  );

  const slotList = h("div", { class: "move-slot-list" }, slotRadios);
  const confirmBlock = h(
    "div",
    { class: "move-confirm" },
    preview,
    h("div", { class: "form-actions" }, confirm, cancel),
  );
  const titleId = `move-title-${match.id}`;
  const form = h(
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
          ...moveToast({ snap, stage, match, order: next, other }),
        });
        close();
      },
    },
    h("h2", { id: titleId, text: fmt(t.schedule.sheetTitle, { n: match.number }) }),
    h("p", { class: "muted" }, fmt(t.schedule.sheetNow, { match: pairing(match), at: at(match) })),
    note === null ? null : h("p", { class: "hint move-gap", text: note }),
    h(
      "fieldset",
      { class: "move-modes" },
      h("legend", { text: t.schedule.modesLegend }),
      modeRadios,
    ),
    h("fieldset", { class: "move-slots" }, h("legend", { text: t.schedule.slotsLegend }), slotList),
    // The lists of what the pick changes scroll on their own, so the slots stay in view.
    h("div", { class: "move-details" }, conflictList, changeList),
    // The warning, the summary and the buttons stick to the bottom of the sheet: a phone
    // shows the warning next to the confirm button however long the sheet gets.
    confirmBlock,
  );
  const dialog = h("dialog", { class: "move-sheet", "aria-labelledby": titleId }, form);

  // The block also changes its height without a pick: a font loads, the screen turns or resizes.
  // `syncScrollPadding` reads the border box (`offsetHeight`), so the observer watches it too.
  const blockResize = new ResizeObserver(syncScrollPadding);

  let open = true;
  /** Closes the sheet once, by a button, by Escape or by a page change, and gives back the focus. */
  function close() {
    if (!open) return;
    open = false;
    blockResize.disconnect();
    dialog.close();
    dialog.remove();
    returnFocus();
  }
  dialog.addEventListener("close", close);
  onLeave(close);

  document.body.append(dialog);
  dialog.showModal();
  showPreview();
  blockResize.observe(confirmBlock, { box: "border-box" });
  // A drop opens the sheet with a pick the organiser has not read yet, and the save cannot be
  // taken back. So the focus goes to the least destructive action (WAI-ARIA dialog pattern):
  // Enter closes the sheet, and only a tap on the confirm button saves. Without a pick, the first
  // slot takes the focus.
  if (pick) {
    cancel.focus();
    // The focus does not lead the scroll to the pick, so the sheet scrolls there itself. The list
    // puts the picked slot at its top. The sheet scrolls from its top, first to the picked mode and
    // then to the picked slot, so that the slot, which is the lower one, ends above the confirm
    // block. In the short sheet of a phone in landscape (844x390) the list cannot scroll past its
    // end: the last slot always moves the mode out of view in the second scroll. The second to last
    // slot hides half of the mode only while the bold font is not loaded (the first open after a
    // page load): the block is taller then, and it shrinks when the font arrives, without a scroll.
    slotList.scrollTop = slotRadios[to].offsetTop;
    form.scrollTop = 0;
    modeRadios[MOVE_MODES.indexOf(mode)].scrollIntoView({ block: "nearest" });
    slotRadios[to].scrollIntoView({ block: "nearest" });
  } else
    slotRadios
      .map((label) => label.querySelector("input"))
      .find((radio) => !radio.disabled)
      ?.focus();
  return dialog;
}
