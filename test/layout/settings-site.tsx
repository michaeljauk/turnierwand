import { format, messagesFor } from "../../src/i18n";
import type { PageContext } from "../../src/pages/context";
import { Document } from "../../src/pages/layout";
import { startSite } from "./site-server";

export const SETTINGS_PATH = "/settings";

const context: PageContext = {
  locale: "de",
  t: messagesFor("de").ui,
  f: (template, values) => format("de", template, values),
  primary: null,
  preview: "",
};

/**
 * The settings form of the organiser page: the markup is the real `arrangeSettings` of
 * `public/js/detail/parts.js`, drawn with the real style sheets. Each field is a plain block of
 * fixed height, because the check measures the space between the groups, not the fields.
 */
const DRAW_SETTINGS = `
import { arrangeSettings } from "/js/detail/parts.js";
const block = (text) => {
  const node = document.createElement("div");
  node.textContent = text;
  node.style.minHeight = "40px";
  return node;
};
const parts = Object.fromEntries(
  ["title", "name", "date", "time", "points", "tiebreak", "timezone", "fieldNoun", "sponsor",
   "hideRanking", "showExpectedTimes"].map((key) => [key, block(key)]),
);
parts.venue = (label) => block(label);
parts.save = Object.assign(document.createElement("button"), { type: "submit", textContent: "Speichern" });
document.getElementById("settings").append(...arrangeSettings(parts));
document.documentElement.dataset.drawn = "yes";
`;

/** The settings form on a local port. */
export async function startSettingsSite(): Promise<{
  origin: string;
  stop: () => Promise<void>;
}> {
  return startSite(async (url) => {
    if (url.pathname !== SETTINGS_PATH) return null;
    const page = (
      <Document ctx={context} title="Settings" styles={["/css/palette.css", "/css/detail.css"]}>
        <main id="main">
          <form class="form" id="settings"></form>
          <script type="module" dangerouslySetInnerHTML={{ __html: DRAW_SETTINGS }} />
        </main>
      </Document>
    );
    return { type: "text/html; charset=utf-8", body: `<!doctype html>${await page.toString()}` };
  });
}
