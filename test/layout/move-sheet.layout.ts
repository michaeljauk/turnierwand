import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchChrome } from "./launch-chrome";
import { MOVE_SHEET_PATH, startMoveSheetSite } from "./move-sheet-site";

// Draws the move sheet with a long preview in headless Chrome and reads the boxes the browser laid
// out: https://playwright.dev/docs/api/class-locator#locator-bounding-box

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

/** The height of one slot row (`.move-slot`, 44 px touch target). */
const SLOT_ROW_PX = 44;

/**
 * True when the element's centre is what the screen shows at that point: nothing (a sticky block,
 * a screen edge) covers it. A browser function, as text.
 */
const SHOWS_CENTRE = `(selector) => {
  const element = document.querySelector(selector);
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return hit !== null && element.contains(hit);
}`;

/**
 * The share of an element's height that the screen shows without scrolling: no scrolling
 * ancestor and no screen edge cuts it off. A browser function, as text.
 */
const SHOWN_SHARE = `(selector) => {
  const element = document.querySelector(selector);
  const box = element.getBoundingClientRect();
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, window.innerHeight);
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (!/auto|scroll|hidden/.test(getComputedStyle(node).overflowY)) continue;
    const clip = node.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  return Math.max(0, bottom - top) / box.height;
}`;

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
    const details = await box(page, ".move-details");
    expect(slots.y + slots.height).toBeLessThanOrEqual(details.y + 0.5);
    expect((await box(page, ".move-slot-list")).height).toBeGreaterThanOrEqual(2 * SLOT_ROW_PX);
  });

  it("shows the whole conflict warning without scrolling while the confirm button is in view", async () => {
    const page = await openSheet(viewport);
    const shownShare = (selector: string): Promise<number> =>
      page.evaluate<number>(`(${SHOWN_SHARE})(${JSON.stringify(selector)})`);
    expect(await page.locator(".move-clash").textContent()).toMatch(/^Achtung: danach stehen 6/);
    expect(await shownShare(".move-clash")).toBeGreaterThanOrEqual(0.999);
    expect(await shownShare(".move-sheet button[type=submit]")).toBeGreaterThanOrEqual(0.999);
  });

  it("shows the picked mode when the sheet opens, not hidden under the buttons", async () => {
    const page = await openSheet(viewport);
    const checked = ".move-mode:has(input:checked)";
    expect(await page.locator(checked).textContent()).toMatch(/Hier einfügen/);
    expect(await page.evaluate<boolean>(`(${SHOWS_CENTRE})(${JSON.stringify(checked)})`)).toBe(
      true,
    );
  });

  it("shows the picked slot when the sheet opens, while the focus stays on Abbrechen", async () => {
    const page = await openSheet(viewport);
    const checked = ".move-slot:has(input:checked)";
    expect(await page.locator(checked).textContent()).toMatch(/Spiel 9/);
    expect(await page.evaluate<boolean>(`(${SHOWS_CENTRE})(${JSON.stringify(checked)})`)).toBe(
      true,
    );
    expect(await page.evaluate("document.activeElement?.textContent")).toBe("Abbrechen");
  });

  it("keeps the scroll padding at least as tall as the confirm block, at open and after each pick", async () => {
    const page = await openSheet(viewport);
    const lag = () =>
      page.evaluate<number>(`(() => {
        const form = document.querySelector(".move-sheet form");
        const padding = parseFloat(getComputedStyle(form).scrollPaddingBottom);
        return document.querySelector(".move-confirm").offsetHeight - padding;
      })()`);
    expect(await lag()).toBeLessThanOrEqual(0.5);
    await page.locator(".move-slot input").first().check({ force: true });
    expect(await lag()).toBeLessThanOrEqual(0.5);
    await page.locator(".move-mode input").first().check({ force: true });
    expect(await lag()).toBeLessThanOrEqual(0.5);
  });

  it("does not save on Enter in a radio group, only on the Verschieben button", async () => {
    const page = await openSheet(viewport);
    const confirmed = () => page.evaluate("document.documentElement.dataset.confirmed ?? '0'");
    for (const radio of [".move-mode input:checked", ".move-slot input:checked"]) {
      await page.locator(radio).focus();
      await page.keyboard.press("Enter");
      expect(await confirmed()).toBe("0");
    }
    expect(await page.locator(".move-sheet[open]").count()).toBe(1);
    await page.locator(".move-sheet button[type=submit]").focus();
    await page.keyboard.press("Enter");
    expect(await confirmed()).toBe("1");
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

// In a phone in landscape the confirm block takes 195 of the 344 px of the sheet. The picked mode and
// the picked slot fill what is left, so the title and the note stay one scroll above.
describe.each(VIEWPORTS.filter(({ height }) => height >= 800))(
  "move sheet at $width px, tall enough for the top",
  (viewport) => {
    it("keeps the title or the note about what cannot be undone in view when the sheet opens", async () => {
      const page = await openSheet(viewport);
      const shows = (selector: string) =>
        page.evaluate<boolean>(`(${SHOWS_CENTRE})(${JSON.stringify(selector)})`);
      expect((await shows(".move-sheet h2")) || (await shows(".move-gap"))).toBe(true);
    });
  },
);
