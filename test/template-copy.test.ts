import { afterEach, describe, expect, it, vi } from "vitest";
import { copyName, copyProblem, createCopier } from "../public/js/template-copy-core.js";
import { uiCatalogJson } from "../src/i18n";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/** "Als Vorlage verwenden": the decisions of the copy form and its glue on the tournament list. */

describe("copy form decisions", () => {
  it("suggests the source's name with the copy word, within 120 characters", () => {
    expect(copyName("Hallencup U11", "(Kopie)")).toBe("Hallencup U11 (Kopie)");
    const long = copyName("x".repeat(120), "(Kopie)");
    expect(long).toHaveLength(120);
    expect(long.endsWith(" (Kopie)")).toBe(true);
  });

  it("adds the copy word once to a copy of a copy", () => {
    expect(copyName("Hallencup U11 (Kopie)", "(Kopie)")).toBe("Hallencup U11 (Kopie)");
  });

  it("names the first wrong field: the name, then the date", () => {
    expect(copyProblem({ name: " ", date: "" })).toBe("name");
    expect(copyProblem({ name: "Cup", date: "" })).toBe("date");
    expect(copyProblem({ name: "Cup", date: "2028-02-30" })).toBe("date");
    expect(copyProblem({ name: "Cup", date: "2028-01-15" })).toBeNull();
  });
});

type View = Record<string, unknown>;

/** A copier whose answers come from `answers`; with `hold`, each answer waits for `release`. */
function copier(answers: { status: number; body: unknown }[], { hold = false } = {}) {
  const sent: unknown[] = [];
  const opened: string[] = [];
  const views: View[] = [];
  let release: () => void = () => {};
  const copy = createCopier({
    send: async (body) => {
      sent.push(body);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      return answers.shift() ?? { status: 500, body: { ok: false, code: "internal" } };
    },
    open: (slug) => opened.push(slug),
    show: (view) => views.push(view as View),
  });
  return { copy, sent, opened, views, release: () => release() };
}

const VALUES = { name: " Cup (Kopie) ", date: "2028-01-15", teams: false };

describe("createCopier", () => {
  it("sends the trimmed name, the date and the teams choice, then opens the new tournament", async () => {
    const page = copier([{ status: 200, body: { ok: true, data: { slug: "cup-kopie" } } }]);
    await page.copy(VALUES);
    expect(page.sent).toEqual([{ name: "Cup (Kopie)", date: "2028-01-15", teams: false }]);
    expect(page.opened).toEqual(["cup-kopie"]);
  });

  it("shows the wrong field and sends nothing", async () => {
    const page = copier([]);
    await page.copy({ ...VALUES, date: "" });
    expect(page.sent).toEqual([]);
    expect(page.views).toEqual([{ problem: "date" }]);
  });

  it("shows the refusal, opens nothing and lets the organiser send again", async () => {
    const refused = { ok: false, code: "slugTaken" };
    const page = copier([
      { status: 409, body: refused },
      { status: 200, body: { ok: true, data: { slug: "cup-2" } } },
    ]);
    await page.copy(VALUES);
    expect(page.opened).toEqual([]);
    expect(page.views.at(-1)).toEqual({ refused });
    await page.copy(VALUES);
    expect(page.sent).toHaveLength(2);
    expect(page.opened).toEqual(["cup-2"]);
  });

  it("sends once when the organiser taps twice while the first copy is on its way", async () => {
    const page = copier([{ status: 200, body: { ok: true, data: { slug: "cup" } } }], {
      hold: true,
    });
    const first = page.copy(VALUES);
    const second = page.copy(VALUES);
    expect(page.sent).toHaveLength(1);
    page.release();
    await Promise.all([first, second]);
    expect(page.opened).toEqual(["cup"]);
  });
});

// ---------------------------------------------------------------------------------------------
// The glue on the tournament list

const make = (tag: string, attrs: Record<string, string> = {}, ...children: FakeNode[]) => {
  const node = new FakeNode(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

/** The submit handler sends without waiting; one macrotask lets the stubbed answer arrive. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function openList(answer: { status: number; body: unknown }) {
  vi.resetModules();
  FakeNode.focused = null;
  const box = make(
    "details",
    { class: "template-copy", "data-slug": "hallencup", "data-name": "Hallencup U11" },
    make("summary", { class: "button ghost" }),
  );
  const page = new FakeDocument({ ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) } });
  page.body.append(make("li", { class: "card" }, box));
  const requests: { path: string; body: unknown }[] = [];
  const assigned: string[] = [];
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { href: "", assign: (href: string) => assigned.push(href) });
  vi.stubGlobal("fetch", async (path: string, init: { body?: string }) => {
    requests.push({ path, body: JSON.parse(init.body ?? "{}") });
    return { status: answer.status, json: async () => answer.body };
  });
  await import("../public/js/admin-list.js");
  const control = (name: string) => box.find((n) => n.attrs.name === name)[0] as FakeNode;
  const form = () => box.find((n) => n.tag === "form")[0] as FakeNode;
  return {
    box,
    requests,
    assigned,
    control,
    form,
    open: async () => {
      box.attrs.open = "";
      await box.fire("toggle");
    },
    status: () =>
      form()
        .find((n) => n.classes().includes("form-status"))[0]
        ?.text(),
    submitButton: () => form().find((n) => n.tag === "button")[0] as FakeNode,
  };
}

describe("copy form on the tournament list", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("builds the form when the organiser opens the box, with the copy name and the date in focus", async () => {
    const page = await openList({ status: 200, body: {} });
    expect(page.box.find((n) => n.tag === "form")).toEqual([]);
    await page.open();
    expect(page.control("copyName").value).toBe("Hallencup U11 (Kopie)");
    expect(page.control("copyDate").value).toBe("");
    expect(page.control("copyTeams").checked).toBe(true);
    expect(FakeNode.focused).toBe(page.control("copyDate"));
    // A second opening keeps the one form.
    await page.open();
    expect(page.box.find((n) => n.tag === "form")).toHaveLength(1);
  });

  it("copies the tournament of the card and opens the copy in its settings step", async () => {
    const page = await openList({
      status: 200,
      body: { ok: true, data: { slug: "hallencup-u11-kopie" } },
    });
    await page.open();
    page.control("copyDate").value = "2028-01-15";
    page.control("copyTeams").checked = false;
    await page.form().fire("submit");
    await flush();
    expect(page.requests).toEqual([
      {
        path: "/api/v1/admin/tournaments/hallencup/copy",
        body: { name: "Hallencup U11 (Kopie)", date: "2028-01-15", teams: false },
      },
    ]);
    expect(page.assigned).toEqual(["/admin/t/hallencup-u11-kopie?step=settings"]);
  });

  it("says that the date is missing, focuses it and sends nothing", async () => {
    const page = await openList({ status: 200, body: {} });
    await page.open();
    FakeNode.focused = null;
    await page.form().fire("submit");
    expect(page.requests).toEqual([]);
    expect(page.form().text()).toContain("Das Datum fehlt.");
    expect(page.control("copyDate").attrs["aria-invalid"]).toBe("true");
    expect(FakeNode.focused).toBe(page.control("copyDate"));
  });

  it("shows the refusal in German and turns the button on again", async () => {
    const page = await openList({ status: 409, body: { ok: false, code: "stateInvalid" } });
    await page.open();
    page.control("copyDate").value = "2028-01-15";
    await page.form().fire("submit");
    await flush();
    expect(page.status()).not.toBe("");
    expect(page.status()).not.toContain("stateInvalid");
    expect(page.submitButton().disabled).toBe(false);
    expect(page.assigned).toEqual([]);
  });
});
