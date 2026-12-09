import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchChrome } from "./launch-chrome";
import { MOVE_SHEET_PATH, startMoveSheetSite } from "./move-sheet-site";

// Draws the move sheet with a long preview in headless Chrome and reads the boxes the browser laid
// out: https://playwright.dev/docs/api/class-locator#locator-bounding-box

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

/** The height of one slot row (`.move-slot`, 44 px touch target). */
const SLOT_ROW_PX = 44;

let browser: Browser | undefined;
let site: Awaited<ReturnType<typeof startMoveSheetSite>> | undefined;
beforeAll(async () => {
  browser = await launchChrome();
  site = await startMoveSheetSite();
});
afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

async function openSheet(viewport: { width: number; height: number }): Promise<Page> {
  if (!browser || !site) throw new Error("The browser did not start.");
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto(`${site.origin}${MOVE_SHEET_PATH}`);
  // The open modal sheet makes the page behind it inert, so wait for the mark, not for a visible page.
  await page.waitForSelector("html[data-drawn=yes]", { state: "attached" });
  return page;
}

async function box(page: Page, selector: string) {
  const found = await page.locator(selector).boundingBox();
  if (!found) throw new Error(`No box for ${selector}.`);
  return found;
}

describe.each(VIEWPORTS)("move sheet with a long preview at $width px", (viewport) => {
  it("keeps the slot list clear of the preview and shows at least two slots", async () => {
    const page = await openSheet(viewport);
    const slots = await box(page, ".move-slots");
    const foot = await box(page, ".move-foot");
    expect(slots.y + slots.height).toBeLessThanOrEqual(foot.y + 0.5);
    expect((await box(page, ".move-slot-list")).height).toBeGreaterThanOrEqual(2 * SLOT_ROW_PX);
  });

  it("keeps the confirm button inside the sheet and the sheet inside the screen", async () => {
    const page = await openSheet(viewport);
    const sheet = await box(page, ".move-sheet");
    const confirm = await box(page, ".move-sheet button[type=submit]");
    expect(confirm.y + confirm.height).toBeLessThanOrEqual(sheet.y + sheet.height + 0.5);
    expect(sheet.y).toBeGreaterThanOrEqual(-0.5);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(viewport.height + 0.5);
  });
});
