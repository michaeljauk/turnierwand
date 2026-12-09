import { describe, expect, it } from "vitest";
import {
  overviewCounts,
  nextStep,
  type OverviewSnapshot,
  setupChecklist,
} from "../public/js/detail/overview-model.js";
import { matchParam, resolveStep, stepHref } from "../public/js/detail/structure.js";
import { assetPath } from "../src/assets";
import { MARK_INK, markIcon } from "../src/pages/brand-icon";
import { tabTitle } from "../src/pages/tab-title";
import { call, setUpCup, signInAs } from "./helpers/api";

/** The organiser page for one tournament: its frame, addresses, tab title and overview rules. */

/** The static tab icon as the Worker serves it from `public/`. */
const [favicon] = Object.values(
  import.meta.glob<string>("../public/favicon.svg", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/** The style sheets the organiser page loads, as the Worker serves them. */
const css = import.meta.glob<string>(["../public/css/app.css", "../public/css/detail.css"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The declarations of the first rule with exactly this selector in a style sheet. */
function rule(sheet: "app" | "detail", selector: string) {
  const text = css[`../public/css/${sheet}.css`] ?? "";
  const at = text.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  return text.slice(at, text.indexOf("}", at));
}

async function page(path: string, cookie?: string) {
  const res = await call(path, cookie ? { cookie } : {});
  return { res, html: await res.text() };
}

/** The page data block the browser module reads. */
function pageData(html: string): Record<string, unknown> {
  const match = /<script type="application\/json" id="turnierwand-page">(.*?)<\/script>/s.exec(
    html,
  );
  if (!match?.[1]) throw new Error("no page data");
  return JSON.parse(match[1]) as Record<string, unknown>;
}

describe("step addresses", () => {
  it("opens the overview without a step and for an unknown one", () => {
    for (const value of [undefined, null, "", "home", "nonsense", "__proto__", "toString"]) {
      expect(resolveStep(value)).toBe("home");
    }
    expect(resolveStep("results")).toBe("results");
    expect(resolveStep("settings")).toBe("settings");
  });

  it("takes a match id from the address and nothing that is not shaped like one", () => {
    expect(matchParam("?step=results&match=ga-r2-2")).toBe("ga-r2-2");
    for (const search of ["", "?match=", '?match=m2"]', "?match=a%20b", "?match=x,tr"]) {
      expect(matchParam(search)).toBeNull();
    }
  });

  it("opens the share step under its new name too", () => {
    expect(resolveStep("share")).toBe("helpers");
    expect(resolveStep("helpers")).toBe("helpers");
  });

  it("keeps the language and colour preview in step links and drops the step for the overview", () => {
    const location = { pathname: "/admin/t/cup", search: "?step=settings&lang=en&primary=4169e1" };
    const next = new URL(stepHref(location, "teams"), "https://x.invalid");
    expect(next.pathname).toBe("/admin/t/cup");
    expect(Object.fromEntries(next.searchParams)).toEqual({
      step: "teams",
      lang: "en",
      primary: "4169e1",
    });
    expect(stepHref({ pathname: "/admin/t/cup", search: "?step=teams" }, "home")).toBe(
      "/admin/t/cup",
    );
    const onMatch = { pathname: "/admin/t/cup", search: "?step=teams&lang=en" };
    expect(stepHref(onMatch, "results", "m7")).toBe("/admin/t/cup?step=results&lang=en&match=m7");
    expect(stepHref({ pathname: "/admin/t/cup", search: "?step=results&match=m7" }, "teams")).toBe(
      "/admin/t/cup?step=teams",
    );
  });
});

describe("organiser page frame", () => {
  it("opens on the overview with its style sheet, without a tab row or a layout switch", async () => {
    const { cookie } = await signInAs();
    await setUpCup(cookie, "frame-cup");
    for (const query of ["", "?direction=a", "?step=zz"]) {
      const { res, html } = await page(`/admin/t/frame-cup${query}`, cookie);
      expect(res.status).toBe(200);
      expect(html).toContain('data-step-current="home"');
      expect(html).toContain(`href="${assetPath("/css/detail.css")}"`);
      expect(html).toContain('data-slot="detail-nav"');
      expect(html).not.toContain("<nav");
      expect(pageData(html)).toEqual({ slug: "frame-cup", role: "admin", signIns: 0 });
    }
    const plain = await page("/admin/t/frame-cup", cookie);
    const switched = await page("/admin/t/frame-cup?direction=a", cookie);
    // The language link repeats the query of the address; that is the only trace of the switch.
    expect(switched.html.replace("?direction=a&amp;", "?").replace("?direction=a", "")).toBe(
      plain.html,
    );
    const step = await page("/admin/t/frame-cup?step=schedule", cookie);
    expect(step.html).toContain('data-step-current="schedule"');
    const share = await page("/admin/t/frame-cup?step=share", cookie);
    expect(share.html).toContain('data-step-current="helpers"');
  });
});

describe("settings look", () => {
  it("folds the extra settings without a box of their own inside the step card", () => {
    expect(rule("app", "details.advanced")).not.toMatch(/border|border-radius|background/);
  });

  it("keeps a section step of space between the last extra setting and the save button", () => {
    expect(rule("app", "details.advanced")).toMatch(/margin: var\(--s5\) 0;/);
  });

  it("draws one border per criterion row: the menu button inside it has none", () => {
    expect(rule("app", ".sortable")).toMatch(/border: 1px solid/);
    expect(rule("detail", ".row-menu > summary")).toMatch(/border-color: transparent;/);
  });
});

describe("overview tap targets", () => {
  it("makes the step links and the link to all results at least 44 px high on the link itself", () => {
    const declarations = rule("detail", ".overview-line a,\n.next-all");
    expect(declarations).toMatch(/display: inline-flex;/);
    expect(declarations).toMatch(/min-height: 44px;/);
  });
});

describe("tab title and icon", () => {
  it("names the tournament and the product in the organiser tab", async () => {
    expect(tabTitle("Hallencup")).toBe("Hallencup · turnierwand");
    expect(tabTitle()).toBe("turnierwand");
    const { cookie } = await signInAs();
    await setUpCup(cookie, "title-cup");
    const detail = await page("/admin/t/title-cup", cookie);
    expect(detail.html).toContain("<title>FC Example Cup title-cup · turnierwand</title>");
    const list = await page("/admin", cookie);
    expect(list.html).toContain("<title>turnierwand</title>");
  });

  it("links the 1:0 mark as svg with a 32 px png fallback", async () => {
    const plain = await page("/login");
    expect(plain.html).toContain('rel="icon" href="/favicon.svg" type="image/svg+xml"');
    expect(plain.html).toContain(
      'rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png"',
    );
    const club = await page("/login?primary=4169e1");
    expect(club.html).toContain('href="/icon.svg?p=4169e1"');
  });

  it("serves the mark in the club colour and the static mark in ink", async () => {
    const res = await call("/icon.svg?p=4169e1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    const svg = await res.text();
    expect(svg).toBe(markIcon("#4169e1"));
    expect(svg).toContain('<rect x="1" y="5" width="30" height="22" rx="4" fill="#4169e1"/>');
    expect((await call("/icon.svg")).status).toBe(404);
    expect((await call("/icon.svg?p=4169e1%22")).status).toBe(404);
    expect(favicon).toBe(markIcon(MARK_INK));
  });
});

describe("tournament overview", () => {
  const snap = (o: Partial<OverviewSnapshot["state"]> & { visibility?: string }) =>
    ({
      visibility: o.visibility ?? "draft",
      state: {
        teams: o.teams ?? [],
        groups: o.groups ?? [],
        matches: o.matches ?? [],
        stages: o.stages,
      },
      groups: [],
      helperLinks: [{ revokedAt: null }, { revokedAt: "2027-01-09T08:00:00Z" }],
    }) satisfies OverviewSnapshot;

  it("offers the first missing part of the setup, then publishing, then the results", () => {
    const steps = [
      snap({}),
      snap({ teams: [1] }),
      snap({ teams: [1], groups: [{}] }),
      snap({ teams: [1], groups: [{}], matches: [{ groupId: "A" }] }),
      snap({ teams: [1], groups: [{}], matches: [{ groupId: "A" }], visibility: "public" }),
    ].map((s) => nextStep(overviewCounts(s)));
    expect(steps).toEqual(["teams", "groups", "schedule", "publish", "results"]);
  });

  it("counts played, live and final round matches and the active helper links", () => {
    const counts = overviewCounts(
      snap({
        teams: [1, 2],
        groups: [{}],
        matches: [
          { groupId: "A", status: "final" },
          { groupId: "A", status: "live" },
          { groupId: null, status: "scheduled" },
        ],
      }),
    );
    expect(counts).toMatchObject({ matches: 3, played: 1, live: 1, finalsMatches: 1 });
    expect(counts.helperLinks).toBe(1);
    expect(setupChecklist(counts).map((item) => item.done)).toEqual([true, true, true, true, true]);
  });

  describe("a final played as a follow-up group", () => {
    const stages = [
      { id: "groups", kind: "group", order: 1 },
      { id: "final", kind: "group", order: 2 },
    ];
    const followUp = snap({
      teams: [1, 2, 3, 4],
      stages,
      groups: [{ stageId: "groups" }, { stageId: "final" }],
      matches: [
        { groupId: "ga", stageId: "groups", status: "final" },
        { groupId: "gf", stageId: "final", status: "scheduled" },
      ],
    });

    it("counts as the final round, not as a second group", () => {
      const counts = overviewCounts(followUp);
      expect(counts).toMatchObject({ groups: 1, finalsMatches: 1, matches: 2 });
      expect(setupChecklist(counts).find((item) => item.step === "finals")?.done).toBe(true);
    });

    it("counts a group of the first stage whatever the order of the stages", () => {
      const reversed = { ...followUp, state: { ...followUp.state, stages: [...stages].reverse() } };
      expect(overviewCounts(reversed)).toMatchObject({ groups: 1, finalsMatches: 1 });
    });

    it("counts every group and no final round when there is no later stage", () => {
      const twoGroups = snap({
        stages: [stages[0] as never],
        groups: [{ stageId: "groups" }, { stageId: "groups" }],
        matches: [{ groupId: "ga", stageId: "groups" }],
      });
      expect(overviewCounts(twoGroups)).toMatchObject({ groups: 2, finalsMatches: 0 });
    });
  });
});
