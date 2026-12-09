import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchChrome } from "./launch-chrome";
import { SETTINGS_PATH, startSettingsSite } from "./settings-site";

// Renders the settings form of the organiser page with the real style sheets in headless Chrome and
// measures the space between its groups. Playwright reads the boxes the browser laid out:
// https://playwright.dev/docs/api/class-locator#locator-bounding-box

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

let browser: Browser | undefined;
let site: Awaited<ReturnType<typeof startSettingsSite>> | undefined;
beforeAll(async () => {
  browser = await launchChrome();
  site = await startSettingsSite();
});
afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

/** Opens the settings form and waits until the page script has drawn it. */
async function openSettings(viewport: { width: number; height: number }): Promise<Page> {
  if (!browser || !site) throw new Error("The browser did not start.");
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto(`${site.origin}${SETTINGS_PATH}`);
  await page.waitForSelector("html[data-drawn=yes]");
  return page;
}

/** The space between the bottom of one box and the top of the next, in px. */
async function gapBetween(page: Page, above: string, below: string): Promise<number> {
  const upper = await page.locator(above).boundingBox();
  const lower = await page.locator(below).boundingBox();
  if (!upper || !lower) throw new Error(`No box for ${above} or ${below}.`);
  return lower.y - (upper.y + upper.height);
}

/** The browser code that measures one section step (`--s5`) as the style sheet resolves it. */
const MEASURE_SECTION_STEP = `(() => {
  const probe = document.createElement("div");
  probe.style.height = "var(--s5)";
  document.body.append(probe);
  const px = probe.getBoundingClientRect().height;
  probe.remove();
  return px;
})()`;

/** One section step of space (`--s5`) in px. */
const sectionStep = (page: Page): Promise<number> => page.evaluate<number>(MEASURE_SECTION_STEP);

describe.each(VIEWPORTS)("settings spacing at $width px", (viewport) => {
  it("keeps a section step of space around the folded extra settings", async () => {
    const page = await openSettings(viewport);
    const step = await sectionStep(page);
    expect(step).toBeGreaterThan(0);
    expect(await gapBetween(page, ".settings-columns", "details.advanced")).toBeGreaterThanOrEqual(
      step,
    );
    expect(await gapBetween(page, "details.advanced", ".form-actions")).toBeGreaterThanOrEqual(
      step,
    );
  });

  it("keeps a section step of space between the last extra setting and the save button", async () => {
    const page = await openSettings(viewport);
    await page.locator("details.advanced > summary").click();
    const step = await sectionStep(page);
    expect(
      await gapBetween(page, "details.advanced > :last-child", ".form-actions"),
    ).toBeGreaterThanOrEqual(step);
  });
});
