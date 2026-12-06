import { chromium, type Browser } from "playwright-core";

/**
 * Oldest Google Chrome the layout check accepts. The sizes in `tv.layout.ts` were measured with this
 * major; a newer Chrome is fine, an older one fails loudly instead of measuring something else.
 */
export const MIN_CHROME_MAJOR = 158;

const chromeMajor = (version: string): number => Number.parseInt(version, 10);

/**
 * Starts the Google Chrome that is installed on the machine: on a GitHub ubuntu runner and on the
 * Mac. `TV_LAYOUT_CHROME` names another executable. There is no download and no silent fallback.
 */
export async function launchChrome(): Promise<Browser> {
  const executablePath = process.env.TV_LAYOUT_CHROME;
  const target = executablePath ? { executablePath } : { channel: "chrome" };
  let browser: Browser;
  try {
    browser = await chromium.launch(target);
  } catch (cause) {
    throw new Error(
      `The TV layout check needs Google Chrome ${MIN_CHROME_MAJOR} or newer, and none started` +
        ` (${executablePath ?? "channel chrome"}). Install Chrome or set TV_LAYOUT_CHROME to its executable.`,
      { cause },
    );
  }
  const major = chromeMajor(browser.version());
  if (Number.isNaN(major) || major < MIN_CHROME_MAJOR) {
    await browser.close();
    throw new Error(
      `The TV layout check needs Google Chrome ${MIN_CHROME_MAJOR} or newer, found ${browser.version()}.`,
    );
  }
  return browser;
}
