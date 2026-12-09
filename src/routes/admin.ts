import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { freeSlug, slugCandidates, slugFromName } from "../../public/js/slug.js";
import { randomId } from "../auth/crypto";
import { readSession, recordSessionSocket, SESSION_COOKIE } from "../auth/session";
import { type AppEnv, jsonError, readJson, room, roomResponse, upgradeToRoom } from "../http";
import { account } from "./account";
import { createInvite } from "./auth";

/** Organiser API. Every route needs a session; tournaments are scoped to the user's org. */
export const admin = new Hono<AppEnv>();

admin.use("*", async (c, next) => {
  // Also the 401 must not be cached.
  c.header("Cache-Control", "no-store");
  const user = await readSession(c.env, getCookie(c, SESSION_COOKIE));
  if (!user) return jsonError(c, 401, "signedOut", "sign in first");
  c.set("user", user);
  return next();
});

const inviteBody = z.object({ role: z.enum(["admin", "organiser"]) });

admin.post("/invites", async (c) => {
  const user = c.get("user");
  if (user.role !== "admin") return jsonError(c, 403, "forbidden", "only admins invite");
  const body = inviteBody.safeParse(await readJson(c));
  if (!body.success) return jsonError(c, 400, "badRequest", z.prettifyError(body.error));
  return c.json(await createInvite(c.env, user, body.data.role));
});

// Sign-in methods of the signed-in user: linked OIDC accounts and added passkeys.
admin.route("/account", account);

admin.get("/tournaments", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT slug, name, starts_on AS date, venue, visibility FROM tournaments
     WHERE org_id = ? ORDER BY starts_on DESC, slug`,
  )
    .bind(c.get("user").orgId)
    .all();
  return c.json({ tournaments: rows.results });
});

admin.post("/tournaments", async (c) => {
  const body = await readJson(c);
  if (typeof body !== "object" || body === null) {
    return jsonError(c, 400, "badRequest", "expected a JSON object");
  }
  const user = c.get("user");
  const tournamentId = randomId();
  // The room validates the input and writes the registry row; it refuses a taken slug.
  const result = await room(c.env, tournamentId).create(
    { kind: "admin", userId: user.userId },
    { ...body, tournamentId, orgId: user.orgId },
  );
  return roomResponse(result);
});

/** Resolves `:slug` to a tournament of the user's org. Other orgs' tournaments do not exist. */
admin.use("/tournaments/:slug/*", async (c, next) => {
  const row = await c.env.DB.prepare("SELECT id FROM tournaments WHERE slug = ? AND org_id = ?")
    .bind(c.req.param("slug"), c.get("user").orgId)
    .first<{ id: string }>();
  if (!row) return jsonError(c, 404, "notFound", "no such tournament");
  c.set("tournamentId", row.id);
  return next();
});

admin.get("/tournaments/:slug/state", async (c) =>
  roomResponse(await room(c.env, c.get("tournamentId")).adminSnapshot()),
);

admin.post("/tournaments/:slug/commands", async (c) => {
  const body = await readJson(c);
  if (body === undefined) return jsonError(c, 400, "badRequest", "the body is not JSON");
  // `?include=adminSnapshot`: the answer also carries the admin snapshot (one request per action).
  const result = await room(c.env, c.get("tournamentId")).command(
    { kind: "admin", userId: c.get("user").userId },
    body,
    { adminSnapshot: c.req.query("include") === "adminSnapshot" },
  );
  return roomResponse(result);
});

const copyBody = z.object({
  name: z.string(),
  date: z.string(),
  /** False: the groups of the copy start without teams. */
  teams: z.boolean(),
});

/**
 * Creates a new tournament as a copy of this one ("Als Vorlage verwenden"), in one request. The
 * source room hands out its state; the new room builds the copy from it and stores it only when
 * it validates. The source does not change.
 */
admin.post("/tournaments/:slug/copy", async (c) => {
  const body = copyBody.safeParse(await readJson(c));
  if (!body.success) return jsonError(c, 400, "badRequest", z.prettifyError(body.error));
  const template = await room(c.env, c.get("tournamentId")).templateSource();
  if ("refused" in template) return roomResponse(template.refused);
  const base = slugFromName(body.data.name) || c.req.param("slug");
  const slug = freeSlug(base, await takenSlugs(c.env, base));
  if (slug === null) return jsonError(c, 409, "slugTaken", `no free address for ${base}`);
  const user = c.get("user");
  const tournamentId = randomId();
  const result = await room(c.env, tournamentId).createCopy(
    { kind: "admin", userId: user.userId },
    { ...body.data, tournamentId, orgId: user.orgId, slug },
    template.source,
  );
  return roomResponse(result);
});

/** The candidate addresses of `base` that a tournament holds already. */
async function takenSlugs(env: Env, base: string): Promise<Set<string>> {
  const rows = await env.DB.prepare(
    "SELECT slug FROM tournaments WHERE slug IN (SELECT value FROM json_each(?1))",
  )
    .bind(JSON.stringify(slugCandidates(base)))
    .all<{ slug: string }>();
  return new Set(rows.results.map((r) => r.slug));
}

admin.get("/tournaments/:slug/audit", async (c) => {
  const before = Number(c.req.query("before"));
  const limit = Number(c.req.query("limit"));
  const result = await room(c.env, c.get("tournamentId")).audit({
    ...(Number.isInteger(before) && before > 0 ? { before } : {}),
    ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
  });
  return roomResponse(result);
});

/**
 * Organiser socket. The room closes it at logout (through `session_sockets`) and at the end of
 * the session at the latest.
 */
admin.get("/tournaments/:slug/ws", async (c) => {
  const user = c.get("user");
  const tournamentId = c.get("tournamentId");
  // Recorded first, so a logout during the upgrade still finds this room.
  await recordSessionSocket(c.env, user, tournamentId);
  return upgradeToRoom(c, tournamentId, {
    role: "admin",
    sessionId: user.sessionId,
    expiresAt: user.expiresAt,
  });
});
