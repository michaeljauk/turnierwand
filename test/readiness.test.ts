import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_PATH,
  readinessChecks,
  type ReadinessSnapshot,
  showsReadiness,
} from "../public/js/detail/readiness.js";
import { randomId } from "../src/auth/crypto";
import { uiCatalogJson } from "../src/i18n";
import { call, command, json, ORIGIN, setUpCup, signInAs } from "./helpers/api";
import { FakeDocument, FakeNode } from "./helpers/fake-dom";

/** "Bereit für den Turniertag?" in the organiser overview: the checks, their lines and links. */

const NOW = "2027-01-08T18:00";

/** A tournament that passes every check: public, one field with one link, no problems. */
const ready = (): ReadinessSnapshot => ({
  visibility: "public",
  tournament: { slug: "example-cup", startAt: "2027-01-09T09:00" },
  matches: [
    { field: 1, status: "scheduled" },
    { field: 1, status: "scheduled" },
  ],
  helperLinks: [{ revokedAt: null }],
  issues: [],
  publishMissing: [],
});

/** The result of one check for a snapshot and the page facts. */
function check(
  id: string,
  snap: ReadinessSnapshot,
  facts: { signIns?: number | null; now?: string | null } = {},
) {
  const all = readinessChecks(snap, { signIns: 2, now: NOW, ...facts });
  return all.find((c) => c.id === id);
}

describe("readiness checks", () => {
  it("passes every check for a ready tournament, in the order an organiser works", () => {
    const checks = readinessChecks(ready(), { signIns: 2, now: NOW });
    expect(checks.map((c) => [c.id, c.ok])).toEqual([
      ["signIns", true],
      ["helpers", true],
      ["public", true],
      ["schedule", true],
      ["start", true],
      ["links", true],
    ]);
  });

  it("asks for a second sign-in and links to the account page", () => {
    expect(check("signIns", ready(), { signIns: 2 })?.ok).toBe(true);
    expect(check("signIns", ready(), { signIns: 1 })).toMatchObject({
      ok: false,
      fix: { href: ACCOUNT_PATH },
    });
    expect(check("signIns", ready(), { signIns: 0 })?.ok).toBe(false);
  });

  it("leaves the sign-in check out when the page does not know the count", () => {
    for (const signIns of [undefined, null]) {
      expect(check("signIns", ready(), { signIns })).toBeUndefined();
    }
  });

  it("asks for one active helper link with one field", () => {
    expect(check("helpers", ready())).toMatchObject({ ok: true, links: 1, fields: 1 });
    const none = { ...ready(), helperLinks: [] };
    expect(check("helpers", none)).toMatchObject({ ok: false, fix: { step: "helpers" } });
    const ended = { ...ready(), helperLinks: [{ revokedAt: "2027-01-08T10:00:00Z" }] };
    expect(check("helpers", ended)).toMatchObject({ ok: false, links: 0 });
  });

  it("asks for one active helper link per field with several fields", () => {
    const matches = [1, 2, 3, 4].map((field) => ({ field, status: "scheduled" }));
    const three = { ...ready(), matches, helperLinks: [{}, {}, {}] };
    expect(check("helpers", three)).toMatchObject({ ok: false, links: 3, fields: 4 });
    const four = { ...three, helperLinks: [{}, {}, {}, {}] };
    expect(check("helpers", four)?.ok).toBe(true);
  });

  it("asks for a link also before the plan has matches", () => {
    const noPlan = { ...ready(), matches: [], helperLinks: [] };
    expect(check("helpers", noPlan)).toMatchObject({ ok: false, fields: 1 });
  });

  it("asks for a public tournament whose page can show the plan", () => {
    expect(check("public", ready())).toMatchObject({ ok: true, reason: null });
    expect(check("public", { ...ready(), visibility: "draft" })).toMatchObject({
      ok: false,
      reason: "draft",
      fix: { step: "publish" },
    });
    expect(check("public", { ...ready(), broken: true })).toMatchObject({
      ok: false,
      reason: "broken",
    });
  });

  it("asks for a schedule without the problems of the publish step", () => {
    expect(check("schedule", ready())?.ok).toBe(true);
    const issues = { ...ready(), issues: [{ code: "a" }, { code: "b" }] };
    expect(check("schedule", issues)).toMatchObject({
      ok: false,
      reason: "issues",
      issues: 2,
      fix: { step: "publish" },
    });
  });

  it("sends a tournament without teams or plan to the step that adds them", () => {
    expect(check("schedule", { ...ready(), publishMissing: ["teams", "plan"] })).toMatchObject({
      ok: false,
      reason: "missing",
      fix: { step: "teams" },
    });
    expect(check("schedule", { ...ready(), publishMissing: ["plan"] })).toMatchObject({
      fix: { step: "schedule" },
    });
  });

  it("asks for a start time that is set and not on a past day", () => {
    const at = (startAt: string) => ({ ...ready(), tournament: { slug: "x", startAt } });
    expect(check("start", at("2027-01-09T09:00"))?.ok).toBe(true);
    // The tournament day itself still counts, also after the planned kick-off.
    expect(check("start", at("2027-01-08T09:00"))?.ok).toBe(true);
    expect(check("start", at("2027-01-07T09:00"))).toMatchObject({
      ok: false,
      reason: "past",
      fix: { step: "settings" },
    });
    expect(check("start", at(""))).toMatchObject({ ok: false, reason: "unset" });
    expect(check("start", { ...ready(), tournament: { slug: "x" } })).toMatchObject({
      reason: "unset",
    });
  });

  it("judges only a set start time when the clock of the tournament is unknown", () => {
    const past = { ...ready(), tournament: { slug: "x", startAt: "2020-01-01T09:00" } };
    expect(check("start", past, { now: null })?.ok).toBe(true);
  });

  it("has the TV and print links once the tournament has an address", () => {
    expect(check("links", ready())).toMatchObject({ ok: true, isPublic: true });
    expect(check("links", { ...ready(), visibility: "draft" })).toMatchObject({
      ok: true,
      isPublic: false,
    });
    expect(check("links", { ...ready(), tournament: { startAt: "2027-01-09T09:00" } })?.ok).toBe(
      false,
    );
  });

  it("belongs on the overview until the first match starts", () => {
    expect(showsReadiness(ready())).toBe(true);
    expect(showsReadiness({ ...ready(), matches: [] })).toBe(true);
    for (const status of ["live", "final"]) {
      const started = {
        ...ready(),
        matches: [
          { field: 1, status },
          { field: 1, status: "scheduled" },
        ],
      };
      expect(showsReadiness(started)).toBe(false);
    }
  });
});

/** The admin snapshot of a tournament as the organiser page gets it. */
async function adminState(cookie: string, slug: string) {
  const res = await call(`/api/v1/admin/tournaments/${slug}/state`, { cookie });
  return json<Record<string, any>>(res);
}

/** The overview of a snapshot, drawn with the German catalog. */
async function overview(snap: unknown, page: { signIns?: number | null; origin: string }) {
  vi.resetModules();
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal(
    "document",
    new FakeDocument({ ui: { locale: "de", ui: JSON.parse(uiCatalogJson("de")) } }),
  );
  vi.stubGlobal("location", { pathname: "/admin/t/example-cup", search: "" });
  const { renderOverview } = await import("../public/js/detail/overview.js");
  const goTo = vi.fn();
  const root = renderOverview(snap, { goTo }, NOW, page) as unknown as FakeNode;
  return { root, goTo };
}

const section = (root: FakeNode) =>
  root.find((n) => n.classList.contains("readiness"))[0] as FakeNode | undefined;
const line = (root: FakeNode, id: string) =>
  root.find((n) => n.attrs["data-check"] === id)[0] as FakeNode;
const fixOf = (node: FakeNode) =>
  node.find((n) => n.classList.contains("readiness-fix"))[0] as FakeNode;

describe("readiness section of the overview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names each failed check with one line and a link to the place that fixes it", async () => {
    const { cookie } = await signInAs();
    await setUpCup(cookie, "ready-draft");
    // The cup plays its groups on two fields and has one helper link; it is still a draft.
    const { root, goTo } = await overview(await adminState(cookie, "ready-draft"), {
      signIns: 1,
      origin: ORIGIN,
    });
    const part = section(root);
    expect(part?.querySelector("h2")?.text()).toBe("Bereit für den Turniertag?");
    expect(part?.querySelector(".readiness-sum")?.text()).toBe("Offen: 3");
    expect(
      part?.find((n) => n.classList.contains("readiness-line")).map((n) => n.attrs.class),
    ).toEqual([
      "overview-line readiness-line open",
      "overview-line readiness-line open",
      "overview-line readiness-line open",
      "overview-line readiness-line done",
      "overview-line readiness-line done",
      "overview-line readiness-line done",
    ]);

    const signIns = line(root, "signIns");
    expect(signIns.querySelector(".readiness-problem")?.text()).toBe(
      "Nur eine Anmeldung. Ist das Handy weg, kommt niemand mehr hinein. Zweiten Passkey anlegen",
    );
    expect(fixOf(signIns).attrs.href).toBe("/admin/account");

    const helpers = line(root, "helpers");
    expect(helpers.querySelector(".readiness-problem")?.text()).toContain(
      "Weniger aktive Helferlinks als Felder (1 von 2). Lege einen Link pro Feld an.",
    );
    expect(fixOf(helpers).attrs["data-step"]).toBe("helpers");
    await fixOf(helpers).fire("click");
    expect(goTo).toHaveBeenLastCalledWith("helpers", undefined);

    const draft = line(root, "public");
    expect(draft.querySelector(".readiness-problem")?.text()).toContain(
      "Noch ein Entwurf: Eltern sehen den Plan erst nach dem Veröffentlichen.",
    );
    expect(fixOf(draft).attrs.href).toBe("/admin/t/example-cup?step=publish");
    await fixOf(draft).fire("click");
    expect(goTo).toHaveBeenLastCalledWith("publish", undefined);

    // A passed check names itself and nothing more.
    expect(line(root, "schedule").querySelector(".readiness-problem")).toBeNull();
    expect(line(root, "schedule").text()).toBe("Spielplan ohne Probleme");
  });

  it("shows the TV and print addresses to copy, with a hint while the tournament is a draft", async () => {
    const { cookie } = await signInAs();
    await setUpCup(cookie, "ready-links");
    const draft = await adminState(cookie, "ready-links");
    const { root } = await overview(draft, { signIns: 2, origin: ORIGIN });
    const links = line(root, "links");
    expect(links.querySelectorAll("input").map((n) => n.value)).toEqual([
      `${ORIGIN}/t/ready-links/tv`,
      `${ORIGIN}/t/ready-links/print`,
    ]);
    expect(links.querySelectorAll(".readiness-copy-label").map((n) => n.text())).toEqual([
      "Fernseher",
      "Druck",
    ]);
    expect(links.querySelector(".readiness-problem")?.text()).toBe(
      "Die Links zeigen den Plan ab dem Veröffentlichen.",
    );
    const shown = await overview(
      { ...draft, visibility: "public" },
      { signIns: 2, origin: ORIGIN },
    );
    expect(line(shown.root, "links").querySelector(".readiness-problem")).toBeNull();
  });

  it("copies an address with its button", async () => {
    const { cookie } = await signInAs();
    await setUpCup(cookie, "ready-copy");
    const writeText = vi.fn(async () => {});
    const { root } = await overview(await adminState(cookie, "ready-copy"), {
      signIns: 2,
      origin: ORIGIN,
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const copy = line(root, "links").querySelector("button") as FakeNode;
    await copy.fire("click");
    expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/t/ready-copy/tv`);
    expect(copy.text()).toBe("Kopiert.");
  });

  it("says all set when every check passes", async () => {
    const { cookie } = await signInAs();
    const { version, token } = await setUpCup(cookie, "ready-all");
    expect(token).not.toBe("");
    // A second link for the second field, then publish.
    const link = await command(cookie, "ready-all", {
      type: "rotateHelperLink",
      label: "Feld 2",
      expectedVersion: version,
    });
    const after = await json<{ version: number }>(link);
    const publish = await command(cookie, "ready-all", {
      type: "setVisibility",
      visibility: "public",
      expectedVersion: after.version,
    });
    expect(publish.status).toBe(200);
    const { root } = await overview(await adminState(cookie, "ready-all"), {
      signIns: 2,
      origin: ORIGIN,
    });
    expect(section(root)?.querySelector(".readiness-sum")?.text()).toBe("Alles bereit.");
    expect(root.find((n) => n.classList.contains("readiness-problem"))).toEqual([]);
  });

  it("leaves the overview once the first match has started", async () => {
    const { cookie } = await signInAs();
    const { version } = await setUpCup(cookie, "ready-live");
    const snap = await adminState(cookie, "ready-live");
    const first = snap.state.matches[0].id;
    const start = await command(cookie, "ready-live", {
      type: "startMatch",
      matchId: first,
      expectedVersion: version,
    });
    expect(start.status).toBe(200);
    const { root } = await overview(await adminState(cookie, "ready-live"), {
      signIns: 2,
      origin: ORIGIN,
    });
    expect(section(root)).toBeUndefined();
  });
});

describe("sign-in count on the organiser page", () => {
  /** The page data block of the organiser page for one tournament. */
  async function pageData(cookie: string, slug: string) {
    const html = await (await call(`/admin/t/${slug}`, { cookie })).text();
    const match = /<script type="application\/json" id="turnierwand-page">(.*?)<\/script>/s.exec(
      html,
    );
    return JSON.parse(match?.[1] ?? "null") as Record<string, unknown>;
  }

  const addPasskey = (userId: string) =>
    env.DB.prepare("INSERT INTO passkey_credentials (id, user_id, public_key) VALUES (?, ?, ?)")
      .bind(randomId(), userId, "key")
      .run();

  it("counts the passkeys of every organiser of the org", async () => {
    const { cookie, userId, orgId } = await signInAs();
    await setUpCup(cookie, "ready-count");
    expect((await pageData(cookie, "ready-count")).signIns).toBe(0);
    await addPasskey(userId);
    expect((await pageData(cookie, "ready-count")).signIns).toBe(1);
    // A second organiser of the same org counts; an organiser of another org does not.
    const second = await signInAs("organiser", orgId);
    await addPasskey(second.userId);
    const stranger = await signInAs();
    await addPasskey(stranger.userId);
    expect((await pageData(cookie, "ready-count")).signIns).toBe(2);
  });
});
