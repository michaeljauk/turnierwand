import { format, messagesFor } from "../../src/i18n";
import type { PageContext } from "../../src/pages/context";
import { planUrl } from "../../src/pages/plan-url";
import { TvPage } from "../../src/pages/tv";
import type { PublicSnapshot } from "../../src/room/snapshot";
import { startSite } from "./site-server";

const SLUG = "example-cup";

const context: PageContext = {
  locale: "de",
  t: messagesFor("de").ui,
  f: (template, values) => format("de", template, values),
  primary: null,
  preview: "",
};

/** The TV page of `snapshot` with the real style sheets and scripts, on a local port. */
export async function startTvSite(
  snapshot: PublicSnapshot,
): Promise<{ origin: string; stop: () => Promise<void> }> {
  const body = JSON.stringify(snapshot);
  return startSite(async (url, request) => {
    if (url.pathname === `/t/${SLUG}/tv`) {
      const page = (
        <TvPage
          ctx={context}
          row={{
            id: "t1",
            name: snapshot.tournament.name,
            date: snapshot.tournament.date,
            venue: snapshot.tournament.venue,
          }}
          snapshotBody={body}
          full={url.searchParams.get("ansicht") === "voll"}
          hidden={snapshot.tournament.hideRanking}
          planUrl={planUrl({ origin: `http://${request.headers.host}`, slug: SLUG, locale: "de" })}
        />
      );
      return { type: "text/html; charset=utf-8", body: `<!doctype html>${await page.toString()}` };
    }
    if (url.pathname === `/api/v1/tournaments/${SLUG}`) return { type: "application/json", body };
    return null;
  });
}

export const TV_PATH = `/t/${SLUG}/tv`;
