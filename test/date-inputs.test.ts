import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { baseSettings, call, command, json, setUpCup, signInAs } from "./helpers/api";

/** Every input that takes a tournament day refuses a day that is not in the calendar. */

const BAD_DATES = ["2028-02-30", "2027-02-29", "2028-13-01", "2028-00-10"];

function create(cookie: string, slug: string, date: string): Promise<Response> {
  return call("/api/v1/admin/tournaments", {
    cookie,
    body: { slug, name: "Date Cup", date, settings: baseSettings },
  });
}

async function version(cookie: string, slug: string): Promise<number> {
  const state = await json<{ version: number }>(
    await call(`/api/v1/admin/tournaments/${slug}/state`, { cookie }),
  );
  return state.version;
}

function updateDetails(cookie: string, slug: string, date: string, expectedVersion: number) {
  return command(cookie, slug, {
    type: "updateDetails",
    expectedVersion,
    name: "Date Cup",
    date,
    venue: null,
    sponsor: null,
    hideRanking: false,
  });
}

async function listed(cookie: string): Promise<{ date: string }[]> {
  const res = await call("/api/v1/admin/tournaments", { cookie });
  return (await json<{ tournaments: { date: string }[] }>(res)).tournaments;
}

describe("POST /admin/tournaments with a date that does not exist", () => {
  it.each(BAD_DATES)("answers 400 for %s and stores nothing", async (date) => {
    const { cookie } = await signInAs("organiser");
    const bad = await create(cookie, "bad-date", date);
    const ref = await create(cookie, "bad-date", "");
    expect(bad.status).toBe(400);
    expect(Object.keys(await json<object>(bad)).sort()).toEqual(
      Object.keys(await json<object>(ref)).sort(),
    );
    expect(await listed(cookie)).toHaveLength(0);
  });

  it("accepts the leap day of a leap year", async () => {
    const { cookie } = await signInAs("organiser");
    expect((await create(cookie, "leap-day", "2028-02-29")).status).toBe(200);
  });
});

describe("updateDetails with a date that does not exist", () => {
  it.each(BAD_DATES)("answers 400 for %s and keeps the stored date", async (date) => {
    const { cookie } = await signInAs("organiser");
    const slug = `details-${date}`;
    await setUpCup(cookie, slug);
    const before = await version(cookie, slug);
    const ref = await updateDetails(cookie, slug, "", before);
    const bad = await updateDetails(cookie, slug, date, before);
    expect(bad.status).toBe(400);
    expect(Object.keys(await json<object>(bad)).sort()).toEqual(
      Object.keys(await json<object>(ref)).sort(),
    );
    expect(await version(cookie, slug)).toBe(before);
    expect((await listed(cookie))[0]?.date).toBe("2027-01-09");
  });

  it("accepts the leap day of a leap year", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "details-leap");
    const res = await updateDetails(
      cookie,
      "details-leap",
      "2028-02-29",
      await version(cookie, "details-leap"),
    );
    expect(res.status).toBe(200);
    expect((await listed(cookie))[0]?.date).toBe("2028-02-29");
  });
});

describe("a stored tournament with a bad date", () => {
  it("still loads: the check runs on input, not on read", async () => {
    const { cookie } = await signInAs("organiser");
    await setUpCup(cookie, "old-bad-date");
    await env.DB.prepare("UPDATE tournaments SET starts_on = ? WHERE slug = ?")
      .bind("2028-02-30", "old-bad-date")
      .run();
    expect((await call("/api/v1/admin/tournaments", { cookie })).status).toBe(200);
    expect((await call("/api/v1/admin/tournaments/old-bad-date/state", { cookie })).status).toBe(
      200,
    );
  });
});
