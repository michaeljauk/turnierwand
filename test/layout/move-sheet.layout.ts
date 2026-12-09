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

/** The width of a small phone, where the summary and the warning wrap to more lines. */
const PHONE_WIDTH_PX = 360;

/** The index of a slot in the middle of the list, where the list can still scroll past it. */
const MIDDLE_SLOT = 4;

/**
 * `to` is the picked slot; without it the site picks the second to last. `beforeLoad` runs on the
 * page before it loads, for example to hold back a request.
 */
async function openSheet(
  viewport: { width: number; height: number },
  to?: number,
  beforeLoad?: (page: Page) => Promise<void>,
): Promise<Page> {
  if (!browser || !site) throw new Error("The browser did not start.");
  const page = await (await browser.newContext({ viewport })).newPage();
  await beforeLoad?.(page);
  // Not "load": a held font file delays that event, and the test needs the open sheet before it.
  await page.goto(`${site.origin}${MOVE_SHEET_PATH}${to === undefined ? "" : `?to=${to}`}`, {
    waitUntil: "domcontentloaded",
  });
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

  it("keeps the scroll padding as tall as the confirm block at open, after each pick and after a resize", async () => {
    const page = await openSheet(viewport);
    const nextFrame = () =>
      page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const heights = () =>
      page.evaluate<{ block: number; padding: number }>(`(() => {
        const form = document.querySelector(".move-sheet form");
        return {
          block: document.querySelector(".move-confirm").offsetHeight,
          padding: parseFloat(getComputedStyle(form).scrollPaddingBottom),
        };
      })()`);
    const paddingIsBlock = async () => {
      await nextFrame();
      const { block, padding } = await heights();
      expect(Math.abs(block - padding)).toBeLessThanOrEqual(1);
      return block;
    };
    await page.evaluate("document.fonts.ready");
    const atOpen = await paddingIsBlock();
    await page.locator(".move-slot input").first().check({ force: true });
    await paddingIsBlock();
    await page.locator(".move-mode input").first().check({ force: true });
    await paddingIsBlock();
    // A narrower screen wraps the summary and the warning to more lines: the block grows without a pick.
    const narrower = Math.min(PHONE_WIDTH_PX, Math.round(viewport.width * 0.6));
    await page.setViewportSize({ width: narrower, height: viewport.height });
    expect(await paddingIsBlock()).toBeGreaterThan(atOpen);
  });

  it("keeps the scroll padding as tall as the confirm block when only its padding changes", async () => {
    const page = await openSheet(viewport);
    await page.evaluate("document.fonts.ready");
    await page.evaluate(`(() => {
      document.querySelector(".move-confirm").style.paddingBottom = "60px";
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    const { block, padding } = await page.evaluate<{ block: number; padding: number }>(`(() => ({
      block: document.querySelector(".move-confirm").offsetHeight,
      padding: parseFloat(getComputedStyle(document.querySelector(".move-sheet form")).scrollPaddingBottom),
    }))()`);
    expect(Math.abs(block - padding)).toBeLessThanOrEqual(1);
  });

  it("still picks with the arrow keys and Space in both radio groups after a drop", async () => {
    const page = await openSheet(viewport);
    const checked = (group: "mode" | "slot") =>
      page.locator(`.move-${group} input:checked`).getAttribute("value");
    for (const group of ["mode", "slot"] as const) {
      const dropped = await checked(group);
      await page.locator(`.move-${group} input:checked`).focus();
      await page.keyboard.press("ArrowDown");
      const afterArrow = await checked(group);
      expect(afterArrow).not.toBe(dropped);
      const other = page.locator(`.move-${group} input:not(:checked):not(:disabled)`).last();
      const otherValue = await other.getAttribute("value");
      await other.focus();
      await page.keyboard.press("Space");
      expect(await checked(group)).toBe(otherValue);
    }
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

/**
 * A width where the bold font changes the height of the block: measured in Chrome, the block is
 * 195 px high in the fallback face and 172 px with Barlow 600. At other widths both faces wrap the
 * summary the same way. If a newer Chrome wraps it differently here, the test says so.
 */
const FONT_SWAP_VIEWPORT = { width: 600, height: 600 };

describe("move sheet while the bold font is still loading", () => {
  // The summary is bold. Until its font arrives the browser sets it in a fallback face, so the block
  // changes its height after the sheet is open and without a pick. The font file is held back
  // here, so the load happens after the open, as on a first visit.
  // https://developer.mozilla.org/en-US/docs/Web/API/CSS_Font_Loading_API
  it("keeps the scroll padding as tall as the confirm block when the font arrives after the open", async () => {
    let releaseFont: () => void = () => {};
    const fontHeld = new Promise<void>((resolve) => (releaseFont = resolve));
    const page = await openSheet(FONT_SWAP_VIEWPORT, undefined, async (target) => {
      await target.route("**/barlow-latin-600-normal.woff2", async (route) => {
        await fontHeld;
        await route.continue();
      });
    });
    const heights = () =>
      page.evaluate<{ block: number; padding: number }>(`(() => {
        const form = document.querySelector(".move-sheet form");
        return {
          block: document.querySelector(".move-confirm").offsetHeight,
          padding: parseFloat(getComputedStyle(form).scrollPaddingBottom),
        };
      })()`);
    const before = await heights();
    expect(Math.abs(before.block - before.padding)).toBeLessThanOrEqual(1);
    expect(await page.evaluate("document.fonts.check('600 16px Barlow')")).toBe(false);
    releaseFont();
    await page.waitForFunction("document.fonts.check('600 16px Barlow')");
    await page.evaluate(
      "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
    );
    const after = await heights();
    expect(
      after.block,
      `font swap did not change the confirm block height at ${FONT_SWAP_VIEWPORT.width}x${FONT_SWAP_VIEWPORT.height}; pick a viewport where the bold font wraps differently`,
    ).not.toBe(before.block);
    expect(Math.abs(after.block - after.padding)).toBeLessThanOrEqual(1);
  });
});

// In a phone in landscape (844x390) the confirm block takes 195 of the 341 px of the form. The picked
// mode and the picked slot fill what is left, so the title and the note stay one scroll above.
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

describe.each(VIEWPORTS)("move sheet after a drop on a middle slot at $width px", (viewport) => {
  it("scrolls the list so that the picked slot is at its top", async () => {
    const page = await openSheet(viewport, MIDDLE_SLOT);
    const { gap, scrolled } = await page.evaluate<{ gap: number; scrolled: number }>(`(() => {
      const list = document.querySelector(".move-slot-list");
      const slot = document.querySelector(".move-slot:has(input:checked)");
      return {
        gap: slot.getBoundingClientRect().top - list.getBoundingClientRect().top,
        scrolled: list.scrollTop,
      };
    })()`);
    expect(scrolled).toBeGreaterThan(0);
    expect(Math.abs(gap)).toBeLessThanOrEqual(1);
  });

  // The sheet scrolls the list to `offsetTop` of the picked slot. That is the slot's place in the
  // list only while the list is the offset parent of its slots (`position: relative`). The scroll
  // into view that follows would hide a wrong value at the end, so the value is checked itself.
  it("measures the offset of a slot from the top of the list", async () => {
    const page = await openSheet(viewport, MIDDLE_SLOT);
    const { offsetTop, placeInList } = await page.evaluate<{
      offsetTop: number;
      placeInList: number;
    }>(`(() => {
      const list = document.querySelector(".move-slot-list");
      const slot = document.querySelector(".move-slot:has(input:checked)");
      return {
        offsetTop: slot.offsetTop,
        placeInList:
          slot.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop,
      };
    })()`);
    expect(Math.abs(offsetTop - placeInList)).toBeLessThanOrEqual(1);
  });

  it("shows the picked mode and the picked slot", async () => {
    const page = await openSheet(viewport, MIDDLE_SLOT);
    for (const selector of [".move-mode:has(input:checked)", ".move-slot:has(input:checked)"]) {
      expect(await page.evaluate<boolean>(`(${SHOWS_CENTRE})(${JSON.stringify(selector)})`)).toBe(
        true,
      );
    }
    expect(await page.locator(".move-slot:has(input:checked)").textContent()).toMatch(/Spiel 5/);
  });
});
