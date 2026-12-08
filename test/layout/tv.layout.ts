import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIN_TICKER_NAME_CHARS, PANEL_MS, TICKER_WRAP_FROM } from "../../public/js/tv-panels.js";
import { FIXTURES, liveMatches, tvSnapshot, type PlanSpec } from "./fixtures";
import { inspectScreen, type Inspection, type Limits } from "./inspect-screen";
import { launchChrome } from "./launch-chrome";
import { startTvSite, TV_PATH } from "./tv-site";

// Renders the TV page with the real style sheets and scripts in headless Chrome and checks what a
// person in the stands needs: the live match on screen, nothing cut, readable sizes, no empty
// band. Sizes are those for a 1920x1080 TV (Annahme: 50 inch, viewers 5 to 10 m away); other
// windows keep the same proportions.

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 3840, height: 2160 },
  { width: 1080, height: 1920 },
];

/** Sizes at 1920x1080. A portrait TV has the pixel pitch of a landscape one: 1080 wide is scale 1. */
const AT_1080P = { text: 20, matchName: 40, liveScore: 120, rowName: 28, tickerName: 26, row: 44 };
/** Largest share of the window height that may hold no text. */
const MAX_EMPTY_BAND = 0.25;
const MAX_TICKER_ROWS = 2;

const scaleOf = ({ width, height }: { width: number; height: number }): number =>
  width < height ? width / 1080 : Math.min(width / 1920, height / 1080);

const limitsAt = (viewport: { width: number; height: number }): Limits => {
  const scale = scaleOf(viewport);
  return {
    text: AT_1080P.text * scale,
    matchName: AT_1080P.matchName * scale,
    liveScore: AT_1080P.liveScore * scale,
    rowName: AT_1080P.rowName * scale,
    tickerName: AT_1080P.tickerName * scale,
    row: AT_1080P.row * scale,
  };
};

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchChrome();
});
afterAll(async () => {
  await browser?.close();
});

/** Opens the TV page with a clock that only the test moves, and waits for the first layout. */
async function openTv(
  origin: string,
  viewport: { width: number; height: number },
  reducedMotion: "reduce" | "no-preference" = "no-preference",
): Promise<Page> {
  if (!browser) throw new Error("The browser did not start.");
  const context = await browser.newContext({ viewport, reducedMotion });
  const page = await context.newPage();
  await page.clock.install();
  await page.routeWebSocket(/\/ws$/, () => {});
  await page.goto(`${origin}${TV_PATH}`);
  await page.waitForFunction("document.fonts.status === 'loaded'");
  await page.waitForTimeout(300);
  return page;
}

/** Every state of the rotation on screen now: the panel shown first, then one per cycle. */
async function inspectCycle(
  page: Page,
  viewport: { width: number; height: number },
  live: ReturnType<typeof liveMatches>,
): Promise<Inspection[]> {
  const input = { limits: limitsAt(viewport), live, scrolls: false };
  const first = await page.evaluate(inspectScreen, input);
  const reports = [first];
  for (let panel = 1; panel < first.rotation; panel++) {
    await page.clock.runFor(PANEL_MS);
    reports.push(await page.evaluate(inspectScreen, input));
  }
  return reports;
}

function expectReadable(
  reports: Inspection[],
  viewport: { width: number; height: number },
  spec: PlanSpec,
): void {
  const size = `${viewport.width}x${viewport.height}`;
  for (const report of reports) {
    const where = `${size}: ${report.panels.join("+")}`;
    if (report.violations.length > 0) expect.fail(`${where}\n${report.violations.join("\n")}`);
    expect(report.liveMissing, `live matches not shown on ${where}`).toEqual([]);
    expect(
      report.emptyBand,
      `${where}, empty from y ${report.emptyBandAt.join(" to ")}`,
    ).toBeLessThanOrEqual(MAX_EMPTY_BAND);
    expect(report.laneLineFields, `field names inside lane lines on ${where}`).toBe(0);
    if (spec.fields === 1) expect(report.fieldLabels, `field labels on ${where}`).toBe(0);
    const { ticker } = report;
    if (ticker.items >= TICKER_WRAP_FROM) {
      expect(ticker.rows, `ticker lines on ${where}`).toBeLessThanOrEqual(MAX_TICKER_ROWS);
    }
    if (spec.shortNames === "distinct") {
      // Every name that would show too little of itself gives way to its short name.
      expect(
        ticker.shortestCutName,
        `shortest cut name in the ticker on ${where}`,
      ).toBeGreaterThanOrEqual(MIN_TICKER_NAME_CHARS);
    } else {
      // No short name, or one equal to the name: the name stays and may end in an ellipsis.
      expect(
        ticker.names.filter((name) => name.text !== name.title),
        `names that changed on ${where}`,
      ).toEqual([]);
    }
  }
}

describe.each(Object.entries(FIXTURES))("TV page: %s", (_name, spec) => {
  let site: Awaited<ReturnType<typeof startTvSite>>;
  let live: ReturnType<typeof liveMatches>;
  beforeAll(async () => {
    const snapshot = tvSnapshot(spec);
    live = liveMatches(snapshot);
    site = await startTvSite(snapshot);
  });
  afterAll(async () => {
    await site.stop();
  });

  it.each(VIEWPORTS)("keeps every panel readable at $width x $height", async (viewport) => {
    const page = await openTv(site.origin, viewport);
    const reports = await inspectCycle(page, viewport, live);
    await page.context().close();
    expect(live).toHaveLength(spec.live);
    expectReadable(reports, viewport, spec);
    // The ticker rules above hold for a fixture only if its ticker shows something, and the short
    // names only if one of them had to take the place of a name. A landscape ticker has room for
    // 10 characters per name on two lines, so only a portrait TV needs the short names here.
    const where = `${viewport.width}x${viewport.height}`;
    const names = reports.flatMap((report) => report.ticker.names);
    if (spec.live > spec.fields)
      expect(names.length, `ticker names on ${where}`).toBeGreaterThan(0);
    if (spec.shortNames === "distinct" && viewport.width < viewport.height) {
      expect(
        names.filter((name) => name.text !== name.title).length,
        `short names in the ticker on ${where}`,
      ).toBeGreaterThan(0);
    }
  });
});

describe("TV page: one field", () => {
  const spec = FIXTURES["1 field, 1 live"]!;
  let site: Awaited<ReturnType<typeof startTvSite>>;
  let live: ReturnType<typeof liveMatches>;
  beforeAll(async () => {
    const snapshot = tvSnapshot(spec);
    live = liveMatches(snapshot);
    site = await startTvSite(snapshot);
  });
  afterAll(async () => {
    await site.stop();
  });

  it.each(VIEWPORTS)(
    "shows the live match and the tables together, without rotation, at $width x $height",
    async (viewport) => {
      const page = await openTv(site.origin, viewport);
      const [report] = await inspectCycle(page, viewport, live);
      await page.context().close();
      const where = `${viewport.width}x${viewport.height}`;
      expect(report?.rotation, `rotation on ${where}`).toBe(0);
      expect(report?.panels, `panels on ${where}`).toEqual(["now", "tables"]);
      expect(report?.liveMissing, `live score on ${where}`).toEqual([]);
      expect(report?.liveNameLines, `lines of a name in the live box on ${where}`).toBe(1);
      // A portrait TV stacks the two panels, a landscape TV puts them side by side.
      expect(report?.sideBySide, `panels side by side on ${where}`).toBe(
        viewport.width > viewport.height,
      );
    },
  );
});

describe("TV page: resting fields next to playing fields", () => {
  let site: Awaited<ReturnType<typeof startTvSite>>;
  beforeAll(async () => {
    site = await startTvSite(tvSnapshot(FIXTURES["4 fields, 2 live"]!));
  });
  afterAll(async () => {
    await site.stop();
  });

  it("starts every lane at the top, so the field names line up", async () => {
    const page = await openTv(site.origin, VIEWPORTS[0]!);
    const lanes = (await page.evaluate(`[...document.querySelectorAll(".lane")]
      .filter((lane) => lane.offsetParent !== null)
      .map((lane) => ({
        idle: lane.classList.contains("lane-idle"),
        top: lane.querySelector(".lane-field").getBoundingClientRect().top,
      }))`)) as { idle: boolean; top: number }[];
    await page.context().close();
    // The rule holds only with a resting lane and a playing lane on the same screen.
    expect(lanes.filter((lane) => lane.idle)).toHaveLength(2);
    expect(lanes.filter((lane) => !lane.idle)).toHaveLength(2);
    const tops = lanes.map((lane) => lane.top);
    expect(Math.max(...tops) - Math.min(...tops), `lane tops ${tops.join(", ")}`).toBeLessThan(1);
  });
});

/** The windows one TV browser goes through when someone resizes it, last the phone. */
const RESIZES = [...VIEWPORTS, { width: 500, height: 900 }];
const RESIZE_EVENT_MS = 200;
const RESIZE_SETTLE_MS = 400;

describe.each([
  "4 fields, long names",
  "2 live matches, long names",
  "4 fields, 5 live matches, long names",
])("TV page: resized, %s", (name) => {
  let site: Awaited<ReturnType<typeof startTvSite>>;
  let live: ReturnType<typeof liveMatches>;
  beforeAll(async () => {
    const snapshot = tvSnapshot(FIXTURES[name]!);
    live = liveMatches(snapshot);
    site = await startTvSite(snapshot);
  });
  afterAll(async () => {
    await site.stop();
  });

  it("keeps every live match on screen through five window sizes in a row", async () => {
    const spec = FIXTURES[name]!;
    const page = await openTv(site.origin, RESIZES[0]!);
    for (const viewport of RESIZES) {
      await page.setViewportSize(viewport);
      // The browser delivers the resize event after the call returns; then the debounce runs.
      await page.waitForTimeout(RESIZE_EVENT_MS);
      await page.clock.runFor(RESIZE_SETTLE_MS);
      if (viewport.width < 700) {
        const phone = await page.evaluate(inspectScreen, {
          limits: limitsAt(viewport),
          live,
          scrolls: true,
        });
        expect(phone.liveMissing, `phone ${viewport.width}`).toEqual([]);
      } else {
        expectReadable(await inspectCycle(page, viewport, live), viewport, spec);
      }
    }
    await page.context().close();
  });
});

describe("TV page: motion", () => {
  let site: Awaited<ReturnType<typeof startTvSite>>;
  beforeAll(async () => {
    site = await startTvSite(tvSnapshot(FIXTURES["36 matches"]!));
  });
  afterAll(async () => {
    await site.stop();
  });

  const animations = (page: Page) =>
    page.evaluate(`({
      panel: getComputedStyle(document.querySelector(".tv-panel:not([hidden])")).animationName,
      progress: getComputedStyle(document.querySelector(".tv-progress li.on"), "::after").animationName,
    })`);

  it("animates the panel change and the progress mark", async () => {
    const page = await openTv(site.origin, VIEWPORTS[0]!);
    expect(await animations(page)).toEqual({ panel: "tv-panel-in", progress: "tv-progress" });
    await page.context().close();
  });

  it("changes panels without animation for people who ask for reduced motion", async () => {
    const page = await openTv(site.origin, VIEWPORTS[0]!, "reduce");
    expect(await animations(page)).toEqual({ panel: "none", progress: "none" });
    await page.context().close();
  });
});
