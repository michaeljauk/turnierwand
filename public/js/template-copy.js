// "Als Vorlage verwenden": a new tournament as a copy of an existing one. The tournament list and
// the settings step show the same form. The decisions are in template-copy-core.js; this is glue.

import { errorText, h, t } from "./core.js";
import { copyName, createCopier, NAME_MAX } from "./template-copy-core.js";

/**
 * Fills a closed box (`<details>`) with the copy form the first time the organiser opens it.
 * @param {HTMLDetailsElement} box
 * @param {{
 *   source: { name: string },
 *   send: import('./template-copy-core.js').CopyDeps["send"],
 *   open: import('./template-copy-core.js').CopyDeps["open"],
 * }} options
 */
export function wireTemplateBox(box, options) {
  /** @type {{ form: HTMLFormElement, date: HTMLInputElement } | null} */
  let built = null;
  box.addEventListener("toggle", () => {
    if (!box.open) return;
    if (!built) {
      built = templateForm(options);
      box.append(built.form);
    }
    built.date.focus();
  });
}

/**
 * The copy form: new name, date, "Teams übernehmen".
 * @param {{ source: { name: string }, send: import('./template-copy-core.js').CopyDeps["send"], open: import('./template-copy-core.js').CopyDeps["open"] }} options
 * @returns {{ form: HTMLFormElement, date: HTMLInputElement }}
 */
function templateForm({ source, send, open }) {
  const texts = t.admin;
  const name = h("input", {
    name: "copyName",
    required: true,
    maxlength: NAME_MAX,
    autocomplete: "off",
    value: copyName(source.name, texts.templateSuffix),
  });
  const date = /** @type {HTMLInputElement} */ (
    h("input", { name: "copyDate", type: "date", required: true })
  );
  const teams = h("input", { name: "copyTeams", type: "checkbox", checked: true });
  const hints = {
    name: h("span", { class: "field-error", role: "alert" }),
    date: h("span", { class: "field-error", role: "alert" }),
  };
  const problemText = { name: texts.templateNameMissing, date: texts.startProblems.date };
  const submit = h("button", { type: "submit", class: "button", text: texts.templateCreate });
  const status = h("p", { class: "form-status", role: "status", "aria-live": "polite" });
  const controls = { name, date };
  /** @param {import('./template-copy-core.js').CopyView} view */
  const show = (view) => {
    const problem = "problem" in view ? view.problem : null;
    for (const key of /** @type {const} */ (["name", "date"])) {
      hints[key].textContent = key === problem ? problemText[key] : "";
      controls[key].setAttribute("aria-invalid", key === problem ? "true" : "false");
    }
    if (problem) controls[problem].focus();
    submit.disabled = "busy" in view;
    status.textContent = "refused" in view ? errorText(view.refused) : "";
  };
  const copy = createCopier({ send, open, show });
  const form = /** @type {HTMLFormElement} */ (
    h(
      "form",
      { class: "form grid-form template-form", novalidate: true },
      h("p", { class: "hint", text: texts.templateHint }),
      h("label", {}, texts.name, name, hints.name),
      h("label", {}, texts.date, date, hints.date),
      h(
        "label",
        { class: "check" },
        teams,
        h(
          "span",
          {},
          h("strong", { text: texts.templateTeams }),
          h("small", { class: "hint", text: texts.templateTeamsHint }),
        ),
      ),
      h("div", { class: "form-actions" }, submit, status),
    )
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void copy({ name: name.value, date: date.value, teams: teams.checked });
  });
  return { form, date };
}
