import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { wallClock } from "../public/js/expected-times.js";
import { DEFAULT_FIELD_NOUN, type FieldNoun, hasSeveralFields } from "../public/js/fields.js";
import { randomId, randomToken, sha256Hex } from "./auth/crypto";
import type { Issue } from "./core/issues";
import type { ErrorCode } from "./errors";
import { normalizeState } from "./core/normalize";
import { tournamentStateSchema, tournamentStateShape } from "./core/schema";
import { isLocalDateTime } from "./core/time";
import type { TournamentState } from "./core/types";
import { validateTournament } from "./core/validate";
import {
  afterSchema,
  type Applied,
  applyAdminCommand,
  applyResultCommand,
  applyUndo,
  assertHelperMayChangePenalties,
  clientIdSchema,
  type Command,
  CommandError,
  commandSchema,
  type MatchResult,
  PARTICIPANT_COMMANDS,
  RESULT_COMMANDS,
  settingsInputSchema,
  UNDOABLE,
} from "./room/commands";
import { publishBlockers } from "./room/publish";
import { copyStartAt, copyTournament } from "./room/template";
import {
  buildAdminSnapshot,
  buildPublicSnapshot,
  type HelperSnapshot,
  type PublicSnapshot,
  withoutSeed,
} from "./room/snapshot";
import type { Actor, RoomMeta } from "./room/types";

/** Answer of the room: a status and a ready JSON body, so the Worker only passes it on. */
export interface RoomResponse {
  status: number;
  body: string;
  version?: number;
  /** Public snapshots: the organiser hides the ranking. Pages leave the ranking sections out. */
  hideRanking?: boolean;
  /** Helper snapshots: the matches use more than one field (`hasSeveralFields`). */
  severalFields?: boolean;
  /** Public and helper snapshots: what the pages call a playing area. */
  fieldNoun?: FieldNoun;
}

export const slugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "lowercase letters, digits and hyphens");

export const createInputSchema = z.object({
  tournamentId: z.string().min(1).max(64),
  orgId: z.string().min(1).max(64),
  slug: slugSchema,
  name: z.string().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD"),
  venue: z.string().min(1).max(120).optional(),
  settings: settingsInputSchema,
});
export type CreateInput = z.infer<typeof createInputSchema>;

/** A tournament made from another one: the Worker picked the slug, the organiser the rest. */
export const copyInputSchema = createInputSchema
  .pick({ tournamentId: true, orgId: true, slug: true, date: true })
  .extend({
    date: createInputSchema.shape.date.refine(
      (date) => isLocalDateTime(`${date}T00:00`),
      "not a calendar date",
    ),
    name: z.string().trim().min(1).max(120),
    /** False: the groups of the copy start without teams. */
    teams: z.boolean(),
  });

/** What a copy takes from its source (`TournamentRoom.templateSource`). */
export interface TemplateSource {
  tournamentId: string;
  /** The state without the lot seed. */
  state: TournamentState;
  venue: string | null;
  hideRanking: boolean;
  fieldNoun: FieldNoun;
  showExpectedTimes: boolean;
}

export interface AuditEntry {
  seq: number;
  version: number;
  at: string;
  actor: Actor;
  type: string;
  subject: string | null;
  command: unknown;
  before: unknown;
  after: unknown;
  undoes: number | null;
}

interface Doc {
  version: number;
  meta: RoomMeta;
  state: TournamentState;
  updatedAt: string;
}

/** Commands that write to D1 as well. They run with the room's input closed. */
const EXTERNAL = new Set([
  "setVisibility",
  "rotateHelperLink",
  "revokeHelperLink",
  "updateDetails",
]);

/** How many client ids the room keeps for deduplication, counted in versions. */
const CLIENT_ID_WINDOW = 5000;

/**
 * How many client ids of a link's newest stored entries its helper snapshot names
 * (`storedClientIds`). A phone sends one entry at a time, so a few would do; the margin covers
 * several phones on one link and a resend after a lost answer.
 */
const HELPER_STORED_IDS = 50;

/** The client id of a raw command, if it carries a valid one. */
function clientIdOf(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || !("clientId" in raw)) return undefined;
  const parsed = clientIdSchema.safeParse(raw.clientId);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The `after` list of a raw command: client ids of the sender's earlier entries of the same
 * match. Undefined without the field, null when the field is invalid.
 */
function afterOf(raw: unknown): readonly string[] | undefined | null {
  if (typeof raw !== "object" || raw === null || !("after" in raw)) return undefined;
  const parsed = afterSchema.safeParse(raw.after);
  return parsed.success ? parsed.data : null;
}

/**
 * Entries of the sender that a version check leaves out: entries of the match itself, by the
 * same actor, whose client id the sender names in `after` (the earlier entries of its queue).
 * A link can be open on several phones, so the actor alone does not prove that an entry is the
 * sender's own.
 */
interface OwnEntries {
  actor: Actor;
  clientIds: readonly string[];
}

const actorId = (actor: Actor): string => (actor.kind === "admin" ? actor.userId : actor.linkId);

interface CommitExtra {
  undoes?: number;
  issues?: Issue[];
  clientId?: string;
}

/** Socket roles. Helpers get the public snapshot, also while the tournament is a draft. */
type SocketRole = "public" | "admin" | "helper";

/** What the room remembers about a socket across hibernation. */
interface SocketInfo {
  role: SocketRole;
  /** Organiser sockets: end of the session, Unix seconds. */
  expiresAt?: number;
}

/** Sockets per room. Viewers beyond it get close code 1013 ("try again later"). */
const MAX_PUBLIC_SOCKETS = 500;
const MAX_OTHER_SOCKETS = 100;

/** Close codes. 4000-4999 are free for applications. */
export const CLOSE = {
  /** The viewer sent something other than "ping". */
  policy: 1008,
  /** The room is full. */
  full: 1013,
  /** The organiser's session ended (logout or expiry). */
  sessionEnded: 4401,
  /** The helper link was revoked or replaced. */
  linkRevoked: 4403,
  /** The tournament is no longer public. */
  notPublic: 4404,
} as const;

/** Before and after values longer than this are cut in the audit list. */
const AUDIT_VALUE_LIMIT = 2000;

const auditValue = (raw: string | null): unknown => {
  if (raw === null) return null;
  if (raw.length > AUDIT_VALUE_LIMIT) return { truncated: true, length: raw.length };
  return JSON.parse(raw) as unknown;
};

const json = (status: number, value: unknown, version?: number): RoomResponse => ({
  status,
  body: JSON.stringify(value),
  ...(version === undefined ? {} : { version }),
});

/**
 * A refused request. The page shows only the text of `code`; the detail with internal ids goes
 * to the Worker log, where the operator finds it. A client error such as a version conflict or
 * a bad input is routine and is not logged: it would drown the real failures at a live event.
 * A stored tournament that does not load is no client error, so it is logged.
 */
const failure = (
  status: number,
  code: ErrorCode,
  message: string,
  extra: Record<string, unknown> = {},
): RoomResponse => {
  if (status >= 500 || code === "stateInvalid") {
    console.warn(JSON.stringify({ refused: code, status, message, ...extra }));
  }
  return json(status, { ok: false, code, message, ...extra });
};

/** The lot seed never leaves the room, also not into the audit log. */
const redact = (value: unknown): string | null =>
  value === undefined
    ? null
    : JSON.stringify(value, (key, v: unknown) => (key === "lotSeed" ? "[drawn]" : v));

/**
 * One Durable Object per tournament, the only writer of its state.
 *
 * Storage: one row `doc` holds the whole `TournamentState` as JSON with a monotonic version,
 * and `events` is the append-only audit log (who, when, what, before and after). The core works
 * on whole states and validates whole states, a tournament stays far below the 2 MB row limit,
 * and one row makes every write atomic without mapping the model onto tables.
 *
 * Every write runs without an `await` between reading the state and storing the new one, so
 * the room handles one command at a time. Commands that also write to D1 close the room's
 * input while they wait.
 */
export class TournamentRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private doc: Doc | null;
  private publicBody: string | null = null;
  /**
   * Set when the stored state does not load (normalize, then the schema). The room then serves
   * the last good public snapshot, shows the issue to organisers, refuses result entry and
   * evaluates nothing until an organiser command produces a valid state again.
   */
  private broken: Issue[] | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS doc (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL,
      meta TEXT NOT NULL,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER NOT NULL,
      at TEXT NOT NULL,
      actor_kind TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      type TEXT NOT NULL,
      subject TEXT,
      command TEXT NOT NULL,
      before TEXT,
      after TEXT,
      undoes INTEGER
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS events_subject ON events (subject, seq)");
    // Ids of stored commands that a client sent with an id, so a resend runs once.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS client_commands (
      client_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL
    )`);
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS client_commands_version ON client_commands (version)",
    );
    // The public snapshot of the last version that loaded and validated.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS last_good (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL,
      body TEXT NOT NULL
    )`);
    // Answered by the runtime without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    const row = this.sql
      .exec<{ version: number; meta: string; state: string; updated_at: string }>(
        "SELECT version, meta, state, updated_at FROM doc WHERE id = 1",
      )
      .toArray()[0];
    this.doc = row ? this.load(row) : null;
  }

  /**
   * Loads the stored document. The state is normalized and must pass the schema (shape, then
   * every cross check). Otherwise the room keeps the last good snapshot and reports the issue.
   */
  private load(row: { version: number; meta: string; state: string; updated_at: string }): Doc {
    const meta = JSON.parse(row.meta) as RoomMeta;
    let state: TournamentState;
    try {
      state = normalizeState(JSON.parse(row.state) as TournamentState);
    } catch {
      state = normalizeState({} as TournamentState);
    }
    const parsed = tournamentStateSchema.safeParse(state);
    if (!parsed.success) {
      this.broken = [
        {
          severity: "error",
          code: "storedStateInvalid",
          message: `the stored state does not load: ${z.prettifyError(parsed.error).slice(0, 500)}`,
        },
      ];
      const good = this.sql
        .exec<{ body: string }>("SELECT body FROM last_good WHERE id = 1")
        .toArray()[0];
      this.publicBody = good?.body ?? null;
    }
    return { version: row.version, meta, state, updatedAt: row.updated_at };
  }

  ping(): string {
    return "pong";
  }

  /** Creates the tournament: the registry row in D1 and the first version of the state. */
  async create(actor: Actor, raw: unknown): Promise<RoomResponse> {
    if (actor.kind !== "admin") return failure(403, "forbidden", "only organisers create");
    const parsed = createInputSchema.safeParse(raw);
    if (!parsed.success) return failure(400, "badRequest", z.prettifyError(parsed.error));
    const input = parsed.data;
    const state: TournamentState = {
      settings: input.settings,
      teams: [],
      stages: [],
      groups: [],
      matches: [],
      overrides: [],
    };
    return this.open(actor, input, state, {}, { cmd: input, after: input });
  }

  /**
   * What a copy of this tournament starts from (`createCopy`): the state without the lot seed
   * and the details that are rules, not facts of one day. A tournament that does not load is
   * no template.
   */
  templateSource(): { source: TemplateSource } | { refused: RoomResponse } {
    if (!this.doc) return { refused: failure(404, "notFound", "no such tournament") };
    if (this.broken) {
      return {
        refused: failure(409, "stateInvalid", "the stored tournament does not load", {
          issues: this.broken,
        }),
      };
    }
    const { meta, state } = this.doc;
    return {
      source: {
        tournamentId: meta.tournamentId,
        state: withoutSeed(state),
        venue: meta.venue,
        hideRanking: meta.hideRanking ?? false,
        fieldNoun: meta.fieldNoun ?? DEFAULT_FIELD_NOUN,
        showExpectedTimes: meta.showExpectedTimes ?? true,
      },
    };
  }

  /**
   * Creates the tournament as a copy of another one (`copyTournament`): built from the source
   * with the organiser commands and validated like every write, then stored in one step. A copy
   * that does not validate stores nothing, neither in D1 nor in the room.
   */
  async createCopy(actor: Actor, raw: unknown, source: TemplateSource): Promise<RoomResponse> {
    if (actor.kind !== "admin") return failure(403, "forbidden", "only organisers create");
    const parsed = copyInputSchema.safeParse(raw);
    if (!parsed.success) return failure(400, "badRequest", z.prettifyError(parsed.error));
    const input = parsed.data;
    let state: TournamentState;
    try {
      state = copyTournament(source.state, {
        startAt: copyStartAt(source.state, input.date),
        teams: input.teams,
      });
    } catch (error) {
      if (error instanceof CommandError) return failure(error.status, error.code, error.message);
      throw error;
    }
    const shape = tournamentStateShape.safeParse(state);
    if (!shape.success) return failure(422, "invalidState", z.prettifyError(shape.error));
    const errors = validateTournament(state).filter((i) => i.severity === "error");
    if (errors.length > 0) {
      return failure(422, "invalidState", "the copy would be inconsistent", { issues: errors });
    }
    const details = {
      hideRanking: source.hideRanking,
      fieldNoun: source.fieldNoun,
      showExpectedTimes: source.showExpectedTimes,
    };
    // The audit names the source; the copy itself is in the state of the first version.
    const cmd = { ...input, venue: source.venue, copiedFrom: source.tournamentId };
    return this.open(actor, { ...input, venue: source.venue }, state, details, {
      cmd,
      after: { ...cmd, ...details },
      data: { slug: input.slug },
    });
  }

  /** Writes the registry row and the first version. The caller validated `state`. */
  private open(
    actor: Actor,
    input: {
      tournamentId: string;
      orgId: string;
      slug: string;
      name: string;
      date: string;
      venue?: string | null | undefined;
    },
    state: TournamentState,
    details: Pick<RoomMeta, "hideRanking" | "fieldNoun" | "showExpectedTimes">,
    event: { cmd: unknown; after: unknown; data?: Record<string, unknown> },
  ): Promise<RoomResponse> {
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.doc) return failure(409, "exists", "the tournament exists");
      try {
        await this.env.DB.prepare(
          `INSERT INTO tournaments (id, org_id, slug, name, starts_on, venue, visibility)
           VALUES (?, ?, ?, ?, ?, ?, 'draft')`,
        )
          .bind(
            input.tournamentId,
            input.orgId,
            input.slug,
            input.name,
            input.date,
            input.venue ?? null,
          )
          .run();
      } catch (error) {
        if (String(error).includes("UNIQUE")) {
          return failure(409, "slugTaken", `the slug ${input.slug} is taken`);
        }
        throw error;
      }
      const now = new Date().toISOString();
      const meta: RoomMeta = {
        tournamentId: input.tournamentId,
        orgId: input.orgId,
        slug: input.slug,
        name: input.name,
        date: input.date,
        venue: input.venue ?? null,
        visibility: "draft",
        createdAt: now,
        helperLinks: [],
        ...details,
      };
      this.sql.exec(
        "INSERT INTO doc (id, version, meta, state, updated_at) VALUES (1, 0, ?, ?, ?)",
        JSON.stringify(meta),
        JSON.stringify(state),
        now,
      );
      this.doc = { version: 0, meta, state, updatedAt: now };
      const applied: Applied = {
        state,
        changed: true,
        after: event.after,
        ...(event.data === undefined ? {} : { data: event.data }),
      };
      return this.commit(actor, "create", event.cmd, applied, meta);
    });
  }

  /**
   * Runs one command. Organisers may run every command, helpers only result commands. With
   * `adminSnapshot` (organiser pages), an answer with a body that is a JSON object also carries
   * the admin snapshot of the state after the command, so the page needs no second request to
   * show it: a 200 answer and a `409 versionConflict` alike.
   */
  async command(
    actor: Actor,
    raw: unknown,
    options: { adminSnapshot?: boolean } = {},
  ): Promise<RoomResponse> {
    const result = await this.runCommand(actor, raw);
    if (!options.adminSnapshot || actor.kind !== "admin" || !this.doc) return result;
    if (result.status !== 200 && result.status !== 409) return result;
    if (!result.body.endsWith("}")) return result;
    return {
      ...result,
      body: `${result.body.slice(0, -1)},"adminSnapshot":${this.adminSnapshotBody()}}`,
    };
  }

  private async runCommand(actor: Actor, raw: unknown): Promise<RoomResponse> {
    if (!this.doc) return failure(404, "notFound", "no such tournament");
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) return failure(400, "badRequest", z.prettifyError(parsed.error));
    const cmd = parsed.data;
    if (raw !== null && typeof raw === "object" && "clientId" in raw && !clientIdOf(raw)) {
      return failure(400, "badRequest", "clientId: 8 to 64 letters, digits, - or _");
    }
    const clientId = clientIdOf(raw);
    const after = afterOf(raw);
    if (after === null) {
      return failure(400, "badRequest", "after: at most 100 client ids");
    }
    if (actor.kind === "helper") {
      const link = this.doc.meta.helperLinks.find((l) => l.id === actor.linkId);
      if (!link || link.revokedAt !== null) {
        return failure(403, "linkRevoked", "this helper link no longer works");
      }
      if (!RESULT_COMMANDS.has(cmd.type)) {
        return failure(403, "forbidden", "a helper link only enters results");
      }
    }
    // A resend of a stored command: answer without running it again, with the version the
    // command got, so the client can name that entry in a later undo.
    const stored = clientId === undefined ? undefined : this.clientCommandVersion(clientId);
    if (stored !== undefined) {
      const undid = cmd.type === "undo" ? this.undoneBy(stored) : undefined;
      return this.answer(actor, {
        changed: false,
        data: { duplicate: true, version: stored, ...(undid === undefined ? {} : { undid }) },
      });
    }
    // With a broken stored state only organiser commands that rebuild the state may run.
    if (this.broken && (RESULT_COMMANDS.has(cmd.type) || EXTERNAL.has(cmd.type))) {
      return failure(409, "stateInvalid", "the stored tournament does not load", {
        issues: this.broken,
      });
    }
    if (EXTERNAL.has(cmd.type)) {
      return this.ctx.blockConcurrencyWhile(() => this.runExternal(actor, cmd, clientId));
    }
    return this.run(actor, cmd, clientId, after);
  }

  /** The version of the entry that the undo stored at `version` took back. */
  private undoneBy(version: number): number | undefined {
    return this.sql
      .exec<{ version: number }>(
        `SELECT t.version FROM events e JOIN events t ON t.seq = e.undoes
         WHERE e.version = ? AND e.type = 'undo'`,
        version,
      )
      .toArray()[0]?.version;
  }

  /** The version a stored command with this client id got, if the room knows the id. */
  private clientCommandVersion(clientId: string): number | undefined {
    return this.sql
      .exec<{ version: number }>(
        "SELECT version FROM client_commands WHERE client_id = ?",
        clientId,
      )
      .toArray()[0]?.version;
  }

  /**
   * Organiser commands need the current version. Absolute result corrections (setScore,
   * setPenalties) need only their match unchanged since the version the sender saw: an entry on
   * another match, e.g. a helper on another field, is no conflict. The sender's own earlier
   * entries that it names in `after` do not count either. A version the room has not reached is
   * always a conflict.
   */
  private versionConflict(
    cmd: Command,
    actor: Actor,
    after: readonly string[] = [],
  ): RoomResponse | undefined {
    const doc = this.doc as Doc;
    if (!("expectedVersion" in cmd)) return undefined;
    const stale = cmd.expectedVersion > doc.version || this.changedSince(cmd, actor, after);
    if (!stale) return undefined;
    return failure(409, "versionConflict", "the tournament changed in the meantime", {
      version: doc.version,
    });
  }

  /**
   * True when an entry after the command's `expectedVersion` touched what the command changes.
   * A result correction looks at its match only and a rename at its team only, so neither is
   * refused while helpers enter goals elsewhere. Every other command needs the newest version.
   */
  private changedSince(
    cmd: Command & { expectedVersion: number },
    actor: Actor,
    after: readonly string[],
  ): boolean {
    const doc = this.doc as Doc;
    switch (cmd.type) {
      case "setScore":
      case "setPenalties":
        return this.matchChangedSince(cmd.matchId, cmd.expectedVersion, {
          actor,
          clientIds: after,
        });
      case "renameTeam":
        return this.teamChangedSince(cmd.teamId, cmd.expectedVersion);
      default:
        return cmd.expectedVersion !== doc.version;
    }
  }

  /** True when an entry after `version` renamed the team or replaced the team list. */
  private teamChangedSince(teamId: string, version: number): boolean {
    const row = this.sql
      .exec(
        `SELECT 1 FROM events WHERE version > ?
         AND (type = 'setTeams' OR (type = 'renameTeam' AND subject = ?)) LIMIT 1`,
        version,
        teamId,
      )
      .toArray();
    return row.length > 0;
  }

  /**
   * True when an entry after `version` changed the match: an entry on the match itself, or an
   * organiser command that can change who plays it (`PARTICIPANT_COMMANDS`). Entries in `own`
   * do not count, and only result entries of the match itself can be in `own`.
   */
  private matchChangedSince(matchId: string, version: number, own?: OwnEntries): boolean {
    const types = [...PARTICIPANT_COMMANDS];
    const rows = this.sql.exec<{
      type: string;
      subject: string | null;
      actor_kind: string;
      actor_id: string;
      client_id: string | null;
    }>(
      `SELECT e.type, e.subject, e.actor_kind, e.actor_id, c.client_id FROM events e
       LEFT JOIN client_commands c ON c.version = e.version
       WHERE e.version > ? AND (e.subject = ? OR e.type IN (${types.map(() => "?").join(", ")}))
       ORDER BY e.seq`,
      version,
      matchId,
      ...types,
    );
    const ownIds = new Set(own?.clientIds ?? []);
    for (const row of rows) {
      // An entry without a remembered client id (none sent, or older than the window) is not
      // provably the sender's queue entry.
      const excused =
        own !== undefined &&
        row.subject === matchId &&
        RESULT_COMMANDS.has(row.type) &&
        row.actor_kind === own.actor.kind &&
        row.actor_id === actorId(own.actor) &&
        row.client_id !== null &&
        ownIds.has(row.client_id);
      if (!excused) return true;
    }
    return false;
  }

  /** Synchronous commands: read, apply, validate and store without an await in between. */
  private run(
    actor: Actor,
    cmd: Command,
    clientId?: string,
    after?: readonly string[],
  ): RoomResponse {
    const doc = this.doc as Doc;
    const conflict = this.versionConflict(cmd, actor, after);
    if (conflict) return conflict;
    try {
      let applied: Applied;
      let undoes: number | undefined;
      let state = doc.state;
      switch (cmd.type) {
        case "drawLots": {
          if (state.settings.lotSeed !== undefined) {
            return failure(409, "alreadyDrawn", "lots are drawn once");
          }
          // The seed must not be known before the draw, so it comes from a cryptographic source.
          const bytes = crypto.getRandomValues(new Uint8Array(16));
          const lotSeed = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
          state = { ...state, settings: { ...state.settings, lotSeed } };
          applied = {
            state,
            changed: true,
            before: { lotsDrawn: false },
            after: { lotsDrawn: true },
          };
          break;
        }
        case "undo": {
          // A version the room has not reached names no entry: refused like a future
          // expectedVersion.
          if (cmd.entryVersion !== undefined && cmd.entryVersion > doc.version) {
            return failure(409, "versionConflict", "the tournament changed in the meantime", {
              version: doc.version,
            });
          }
          const target = this.undoTarget(cmd.matchId);
          // The sender names the newest entry it knows. Later entries of the match that it
          // names in `after` (its own entries it has no version of, e.g. a goal it discarded
          // after server errors that the room did store) do not make that stale; any other
          // later entry does, also one of another phone on the same link.
          if (
            target &&
            cmd.entryVersion !== undefined &&
            target.version !== cmd.entryVersion &&
            this.matchChangedSince(cmd.matchId, cmd.entryVersion, {
              actor,
              clientIds: after ?? [],
            })
          ) {
            return failure(409, "undoStale", "a later entry changed the match since", {
              version: doc.version,
            });
          }
          // A helper undo with `entryVersion` takes back only that version. The room takes back
          // only the newest entry of a match, so a newer entry that `after` excused (an own
          // entry the phone discarded and the room stored late) refuses the undo: taking back
          // that newer entry instead would take back an entry the helper did not mean.
          if (
            target &&
            actor.kind === "helper" &&
            cmd.entryVersion !== undefined &&
            target.version !== cmd.entryVersion
          ) {
            return failure(409, "undoNotNewest", "a later own entry of this match came after it", {
              version: doc.version,
            });
          }
          // A helper takes back only an entry of its own phone: the target must be the entry
          // that `entryVersion` names. Without `entryVersion` (an undo narrowed to a discarded
          // entry), `after` must name exactly one client id, the target's: another client id in
          // `after` never makes the target. So an undo without a target, or one that names
          // another entry, never takes back an organiser's correction, another link's entry,
          // another phone's entry on this link or an own entry the undo did not name.
          if (target && actor.kind === "helper") {
            const sameLink = target.actor.kind === "helper" && target.actor.linkId === actor.linkId;
            const narrowed = after ?? [];
            const named =
              cmd.entryVersion !== undefined
                ? target.version === cmd.entryVersion
                : narrowed.length === 1 &&
                  target.clientId !== null &&
                  narrowed[0] === target.clientId;
            if (!sameLink || !named) {
              return failure(409, "notYourEntry", "the latest entry of this match is not yours", {
                version: doc.version,
              });
            }
          }
          applied = applyUndo(state, cmd.matchId, target);
          // `undid` tells the sender which of its entries is gone, so it can forget that one.
          if (target) applied = { ...applied, data: { undid: target.version } };
          undoes = target?.seq;
          break;
        }
        case "startMatch":
        case "goal":
        case "setScore":
        case "setPenalties":
        case "finishMatch":
          if (cmd.type === "setPenalties" && actor.kind === "helper") {
            assertHelperMayChangePenalties(state, cmd.matchId);
          }
          applied = applyResultCommand(state, cmd, wallClock(Date.now(), state.settings.timezone));
          break;
        case "setVisibility":
        case "rotateHelperLink":
        case "revokeHelperLink":
        case "updateDetails":
          throw new Error("external commands run in runExternal");
        default:
          applied = applyAdminCommand(state, cmd);
      }
      if (!applied.changed) return this.answer(actor, { changed: false, data: applied.data });
      // Shape first: the cross checks evaluate the state and must only see a well-formed one.
      const shape = tournamentStateShape.safeParse(applied.state);
      if (!shape.success) {
        return failure(422, "invalidState", z.prettifyError(shape.error));
      }
      const issues = validateTournament(applied.state);
      const errors = issues.filter((i) => i.severity === "error");
      if (errors.length > 0) {
        return failure(422, "invalidState", "the change would make the tournament inconsistent", {
          issues: errors,
        });
      }
      return this.commit(actor, cmd.type, cmd, applied, doc.meta, {
        ...(undoes === undefined ? {} : { undoes }),
        issues,
        ...(clientId === undefined ? {} : { clientId }),
      });
    } catch (error) {
      if (error instanceof CommandError) return failure(error.status, error.code, error.message);
      if (this.broken) {
        return failure(409, "stateInvalid", "the stored tournament does not load", {
          issues: this.broken,
        });
      }
      throw error;
    }
  }

  /** Commands that also write D1. The caller closed the room's input, so nothing interleaves. */
  private async runExternal(actor: Actor, cmd: Command, clientId?: string): Promise<RoomResponse> {
    const doc = this.doc as Doc;
    const conflict = this.versionConflict(cmd, actor);
    if (conflict) return conflict;
    const extra: CommitExtra = clientId === undefined ? {} : { clientId };
    const meta = doc.meta;
    const now = new Date().toISOString();
    const by = actor.kind === "admin" ? actor.userId : actor.linkId;
    switch (cmd.type) {
      case "setVisibility": {
        if (meta.visibility === cmd.visibility) return this.answer(actor, { changed: false });
        const missing = cmd.visibility === "public" ? publishBlockers(doc.state) : [];
        if (missing.length > 0) {
          return failure(422, "notReady", "the tournament is not ready to be published", {
            missing,
          });
        }
        await this.env.DB.prepare("UPDATE tournaments SET visibility = ? WHERE id = ?")
          .bind(cmd.visibility, meta.tournamentId)
          .run();
        const next = { ...meta, visibility: cmd.visibility };
        // Back to draft: public viewers get nothing more, not even this change.
        if (cmd.visibility === "draft") this.closeSockets("public", CLOSE.notPublic, "not public");
        return this.commit(
          actor,
          cmd.type,
          cmd,
          {
            state: doc.state,
            changed: true,
            before: { visibility: meta.visibility },
            after: { visibility: cmd.visibility },
          },
          next,
          extra,
        );
      }
      case "rotateHelperLink": {
        if (cmd.replaces !== undefined) {
          const old = meta.helperLinks.find((l) => l.id === cmd.replaces);
          if (!old) return failure(404, "unknownLink", `no helper link ${cmd.replaces}`);
        }
        const token = randomToken();
        const linkId = randomId();
        const statements = [
          this.env.DB.prepare(
            `INSERT INTO helper_links (id, tournament_id, label, token_hash, created_by)
             VALUES (?, ?, ?, ?, ?)`,
          ).bind(linkId, meta.tournamentId, cmd.label, await sha256Hex(token), by),
        ];
        if (cmd.replaces !== undefined) {
          statements.push(
            this.env.DB.prepare(
              `UPDATE helper_links SET revoked_at = ?
               WHERE id = ? AND tournament_id = ? AND revoked_at IS NULL`,
            ).bind(now, cmd.replaces, meta.tournamentId),
          );
        }
        await this.env.DB.batch(statements);
        if (cmd.replaces !== undefined) {
          this.closeSockets(`link:${cmd.replaces}`, CLOSE.linkRevoked, "link replaced");
        }
        const link = { id: linkId, label: cmd.label, createdAt: now, revokedAt: null };
        const next: RoomMeta = {
          ...meta,
          helperLinks: [
            ...meta.helperLinks.map((l) =>
              l.id === cmd.replaces && l.revokedAt === null ? { ...l, revokedAt: now } : l,
            ),
            link,
          ],
        };
        // The token is shown once and never stored in clear, also not in the audit log.
        return this.commit(
          actor,
          cmd.type,
          cmd,
          {
            state: doc.state,
            changed: true,
            subject: linkId,
            after: { link, revoked: cmd.replaces ?? null },
            data: { linkId, token },
          },
          next,
          extra,
        );
      }
      case "updateDetails": {
        await this.env.DB.prepare(
          "UPDATE tournaments SET name = ?, starts_on = ?, venue = ? WHERE id = ?",
        )
          .bind(cmd.name, cmd.date, cmd.venue, meta.tournamentId)
          .run();
        const details = (m: RoomMeta) => ({
          name: m.name,
          date: m.date,
          venue: m.venue,
          sponsor: m.sponsor ?? null,
          hideRanking: m.hideRanking ?? false,
          fieldNoun: m.fieldNoun ?? DEFAULT_FIELD_NOUN,
          showExpectedTimes: m.showExpectedTimes ?? true,
        });
        const next: RoomMeta = {
          ...meta,
          name: cmd.name,
          date: cmd.date,
          venue: cmd.venue,
          sponsor: cmd.sponsor,
          hideRanking: cmd.hideRanking,
          fieldNoun: cmd.fieldNoun ?? meta.fieldNoun,
          showExpectedTimes: cmd.showExpectedTimes ?? meta.showExpectedTimes,
        };
        return this.commit(
          actor,
          cmd.type,
          cmd,
          { state: doc.state, changed: true, before: details(meta), after: details(next) },
          next,
          extra,
        );
      }
      case "revokeHelperLink": {
        const old = meta.helperLinks.find((l) => l.id === cmd.linkId);
        if (!old) return failure(404, "unknownLink", `no helper link ${cmd.linkId}`);
        if (old.revokedAt !== null) return this.answer(actor, { changed: false });
        await this.env.DB.prepare(
          "UPDATE helper_links SET revoked_at = ? WHERE id = ? AND tournament_id = ?",
        )
          .bind(now, cmd.linkId, meta.tournamentId)
          .run();
        this.closeSockets(`link:${cmd.linkId}`, CLOSE.linkRevoked, "link revoked");
        const next: RoomMeta = {
          ...meta,
          helperLinks: meta.helperLinks.map((l) =>
            l.id === cmd.linkId ? { ...l, revokedAt: now } : l,
          ),
        };
        return this.commit(
          actor,
          cmd.type,
          cmd,
          { state: doc.state, changed: true, subject: cmd.linkId, after: { revokedAt: now } },
          next,
          extra,
        );
      }
      default:
        throw new Error(`not an external command: ${cmd.type}`);
    }
  }

  /** The newest result event of a match that no undo reverted yet. */
  private undoTarget(matchId: string):
    | {
        seq: number;
        version: number;
        actor: Actor;
        clientId: string | null;
        before: MatchResult;
        after: MatchResult;
      }
    | undefined {
    const types = [...UNDOABLE];
    const row = this.sql
      .exec<{
        seq: number;
        version: number;
        actor_kind: Actor["kind"];
        actor_id: string;
        client_id: string | null;
        before: string;
        after: string;
      }>(
        `SELECT e.seq, e.version, e.actor_kind, e.actor_id, c.client_id, e.before, e.after
         FROM events e LEFT JOIN client_commands c ON c.version = e.version
         WHERE e.subject = ? AND e.type IN (${types.map(() => "?").join(", ")})
           AND e.seq NOT IN (SELECT undoes FROM events WHERE undoes IS NOT NULL)
         ORDER BY e.seq DESC LIMIT 1`,
        matchId,
        ...types,
      )
      .toArray()[0];
    if (!row) return undefined;
    return {
      seq: row.seq,
      version: row.version,
      actor:
        row.actor_kind === "admin"
          ? { kind: "admin", userId: row.actor_id }
          : { kind: "helper", linkId: row.actor_id },
      clientId: row.client_id,
      before: JSON.parse(row.before) as MatchResult,
      after: JSON.parse(row.after) as MatchResult,
    };
  }

  /** Stores the new state and its audit entry in one transaction, then broadcasts. */
  private commit(
    actor: Actor,
    type: string,
    cmd: unknown,
    applied: Applied,
    meta: RoomMeta,
    extra: CommitExtra = {},
  ): RoomResponse {
    const { undoes, clientId } = extra;
    const issues = extra.issues ?? validateTournament(applied.state);
    const doc = this.doc as Doc;
    const version = doc.version + 1;
    const at = new Date().toISOString();
    // The snapshot is stored with the state, so a later load that fails can still serve it.
    const publicBody = JSON.stringify(buildPublicSnapshot(meta, applied.state, version, at));
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO last_good (id, version, body) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET version = excluded.version, body = excluded.body`,
        version,
        publicBody,
      );
      this.sql.exec(
        "UPDATE doc SET version = ?, meta = ?, state = ?, updated_at = ? WHERE id = 1",
        version,
        JSON.stringify(meta),
        JSON.stringify(applied.state),
        at,
      );
      this.sql.exec(
        `INSERT INTO events
           (version, at, actor_kind, actor_id, type, subject, command, before, after, undoes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version,
        at,
        actor.kind,
        actor.kind === "admin" ? actor.userId : actor.linkId,
        type,
        applied.subject ?? null,
        redact(cmd) ?? "null",
        redact(applied.before),
        redact(applied.after),
        undoes ?? null,
      );
      if (clientId !== undefined) {
        this.sql.exec(
          "INSERT INTO client_commands (client_id, version) VALUES (?, ?)",
          clientId,
          version,
        );
        this.sql.exec("DELETE FROM client_commands WHERE version < ?", version - CLIENT_ID_WINDOW);
      }
    });
    this.doc = { version, meta, state: applied.state, updatedAt: at };
    this.publicBody = publicBody;
    this.broken = null;
    this.broadcast();
    return this.answer(actor, {
      changed: true,
      warnings: issues.filter((i) => i.severity === "warning"),
      data: applied.data,
    });
  }

  /** The answer to a command, with the snapshot the sender's page shows (`snapshotBodyFor`). */
  private answer(
    actor: Actor,
    {
      changed,
      warnings = [],
      data,
    }: { changed: boolean; warnings?: Issue[]; data?: Record<string, unknown> | undefined },
  ): RoomResponse {
    const doc = this.doc as Doc;
    return {
      status: 200,
      body: `{"ok":true,"changed":${changed},"version":${doc.version},"warnings":${JSON.stringify(
        warnings,
      )},"data":${JSON.stringify(data ?? null)},"snapshot":${this.snapshotBodyFor(actor)}}`,
      version: doc.version,
    };
  }

  /** Organisers get the public snapshot in a command answer, helpers their helper snapshot. */
  private snapshotBodyFor(actor: Actor): string {
    return actor.kind === "helper"
      ? this.helperSnapshotBody(actor.linkId)
      : this.publicSnapshotBody();
  }

  /**
   * The public snapshot plus `storedClientIds`: the client ids of the link's newest stored
   * entries (`HELPER_STORED_IDS`). A helper page shows its queued entries on top of the
   * snapshot; with these ids it skips an entry that the snapshot already holds, also when the
   * live update arrives before the answer to the entry. Only helper pages get them, so the
   * public snapshot stays the same for every viewer.
   */
  private helperSnapshotBody(linkId: string): string {
    const body = this.publicSnapshotBody();
    return body === "null" ? body : this.withStoredClientIds(JSON.parse(body), linkId);
  }

  /** The helper snapshot with the one fact the helper page needs from it before it draws. */
  private helperSnapshotView(linkId: string): Pick<RoomResponse, "body" | "severalFields"> {
    const body = this.publicSnapshotBody();
    if (body === "null") return { body, severalFields: false };
    const publicSnapshot = JSON.parse(body) as PublicSnapshot;
    return {
      body: this.withStoredClientIds(publicSnapshot, linkId),
      severalFields: hasSeveralFields(publicSnapshot.matches),
    };
  }

  private withStoredClientIds(publicSnapshot: PublicSnapshot, linkId: string): string {
    const ids = this.sql
      .exec<{ client_id: string }>(
        `SELECT c.client_id FROM events e JOIN client_commands c ON c.version = e.version
         WHERE e.actor_kind = 'helper' AND e.actor_id = ?
         ORDER BY e.seq DESC LIMIT ?`,
        linkId,
        HELPER_STORED_IDS,
      )
      .toArray()
      .map((row) => row.client_id);
    const snapshot: HelperSnapshot = { ...publicSnapshot, storedClientIds: ids };
    return JSON.stringify(snapshot);
  }

  /** The cached public snapshot as JSON. Recomputed after a write or a restart. */
  private publicSnapshotBody(): string {
    const doc = this.doc as Doc;
    if (this.broken) return this.publicBody ?? "null";
    this.publicBody ??= JSON.stringify(
      buildPublicSnapshot(doc.meta, doc.state, doc.version, doc.updatedAt),
    );
    return this.publicBody;
  }

  private adminSnapshotBody(): string {
    const doc = this.doc as Doc;
    if (this.broken) {
      // No evaluation of a state that failed to load: the last good view plus the issue.
      const last = this.publicBody ?? "null";
      return `{"broken":true,"lastGood":${last},"version":${doc.version},"visibility":${JSON.stringify(
        doc.meta.visibility,
      )},"state":${JSON.stringify(withoutSeed(doc.state))},"issues":${JSON.stringify(
        this.broken,
      )},"conflicts":[],"helperLinks":${JSON.stringify(doc.meta.helperLinks)}}`;
    }
    return JSON.stringify(buildAdminSnapshot(doc.meta, doc.state, doc.version, doc.updatedAt));
  }

  /**
   * Public snapshot. With `knownVersion` equal to the current version the body is left out, so
   * the Worker can answer 304 without moving the snapshot.
   */
  publicSnapshot(knownVersion?: number): RoomResponse {
    return this.snapshotResponse(() => ({ body: this.publicSnapshotBody() }), knownVersion);
  }

  /** The helper snapshot of a link (`helperSnapshotBody`), for its page and its polls. */
  helperSnapshot(linkId: string, knownVersion?: number): RoomResponse {
    return this.snapshotResponse(() => this.helperSnapshotView(linkId), knownVersion);
  }

  private snapshotResponse(
    view: () => Pick<RoomResponse, "body" | "severalFields">,
    knownVersion?: number,
  ): RoomResponse {
    if (!this.doc) return failure(404, "notFound", "no such tournament");
    if (this.broken && this.publicBody === null) {
      return failure(503, "stateInvalid", "the tournament cannot be shown right now");
    }
    if (knownVersion === this.doc.version) {
      return { status: 304, body: "", version: this.doc.version };
    }
    return {
      status: 200,
      ...view(),
      version: this.doc.version,
      hideRanking: this.doc.meta.hideRanking ?? false,
      fieldNoun: this.doc.meta.fieldNoun ?? DEFAULT_FIELD_NOUN,
    };
  }

  adminSnapshot(): RoomResponse {
    if (!this.doc) return failure(404, "notFound", "no such tournament");
    return { status: 200, body: this.adminSnapshotBody(), version: this.doc.version };
  }

  /** Registry facts for the Worker: org, slug, visibility, helper links. */
  meta(): RoomMeta | null {
    return this.doc?.meta ?? null;
  }

  /** Audit entries, newest first, as `{ "entries": AuditEntry[] }`. */
  audit(options: { limit?: number; before?: number } = {}): RoomResponse {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 100);
    const rows = this.sql
      .exec<{
        seq: number;
        version: number;
        at: string;
        actor_kind: "admin" | "helper";
        actor_id: string;
        type: string;
        subject: string | null;
        command: string;
        before: string | null;
        after: string | null;
        undoes: number | null;
      }>(
        "SELECT * FROM events WHERE seq < ? ORDER BY seq DESC LIMIT ?",
        options.before ?? Number.MAX_SAFE_INTEGER,
        limit,
      )
      .toArray();
    const entries: AuditEntry[] = rows.map((r) => ({
      seq: r.seq,
      version: r.version,
      at: r.at,
      actor:
        r.actor_kind === "admin"
          ? { kind: "admin", userId: r.actor_id }
          : { kind: "helper", linkId: r.actor_id },
      type: r.type,
      subject: r.subject,
      command: JSON.parse(r.command) as unknown,
      before: auditValue(r.before),
      after: auditValue(r.after),
      undoes: r.undoes,
    }));
    return json(200, { entries });
  }

  /**
   * WebSocket upgrade. The Worker authorizes the viewer and sets the viewer headers itself; the
   * room cannot be reached from outside. The room checks again what it knows: a public socket
   * needs a public tournament, a helper socket an active link, an organiser socket a session
   * that has not ended. Viewers send nothing but pings.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/ws") return new Response("not found", { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a websocket upgrade", { status: 426 });
    }
    if (!this.doc) return new Response("not found", { status: 404 });
    const header = (name: string): string => request.headers.get(name) ?? "";
    const roleHeader = header("x-turnierwand-role");
    const role: SocketRole =
      roleHeader === "admin" ? "admin" : roleHeader === "helper" ? "helper" : "public";
    const tags: string[] = [role];
    const info: SocketInfo = { role };
    if (role === "public" && this.doc.meta.visibility !== "public") {
      return new Response("not found", { status: 404 });
    }
    const linkId = header("x-turnierwand-link");
    if (role === "helper") {
      const link = this.doc.meta.helperLinks.find((l) => l.id === linkId);
      if (!link || link.revokedAt !== null) return new Response("not found", { status: 404 });
      tags.push(`link:${linkId}`);
    }
    if (role === "admin") {
      const sessionId = header("x-turnierwand-session");
      const expiresAt = Number(header("x-turnierwand-expires"));
      if (!sessionId || !(expiresAt * 1000 > Date.now())) {
        return new Response("session ended", { status: 401 });
      }
      tags.push(`session:${sessionId}`);
      info.expiresAt = expiresAt;
      await this.scheduleSessionEnd(expiresAt);
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(info);
    const limit = role === "public" ? MAX_PUBLIC_SOCKETS : MAX_OTHER_SOCKETS;
    const count =
      role === "public"
        ? this.ctx.getWebSockets("public").length
        : this.ctx.getWebSockets("admin").length + this.ctx.getWebSockets("helper").length;
    // A page that holds the current version in its own HTML (`since`) needs no first snapshot:
    // the next message comes with the next change.
    const since = Number(header("x-turnierwand-since") || Number.NaN);
    if (count > limit) {
      server.close(CLOSE.full, "room full, try again later");
    } else if (since !== this.doc.version) {
      server.send(
        role === "helper"
          ? this.message(this.helperSnapshotBody(linkId))
          : this.message(role === "admin" ? this.adminSnapshotBody() : this.publicSnapshotBody()),
      );
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  private message(snapshot: string): string {
    const doc = this.doc as Doc;
    return `{"type":"snapshot","version":${doc.version},"snapshot":${snapshot}}`;
  }

  /**
   * Sends the new snapshot to every viewer. Organisers get the admin snapshot until their
   * session ends, helpers the public one, public viewers only while the tournament is public.
   */
  private broadcast(): void {
    const doc = this.doc as Doc;
    const publicSockets = doc.meta.visibility === "public" ? this.ctx.getWebSockets("public") : [];
    if (publicSockets.length > 0) {
      const message = this.message(this.publicSnapshotBody());
      for (const ws of publicSockets) this.send(ws, message);
    }
    // Each link gets its own helper snapshot (`helperSnapshotBody`).
    for (const link of doc.meta.helperLinks) {
      const sockets = link.revokedAt === null ? this.ctx.getWebSockets(`link:${link.id}`) : [];
      if (sockets.length === 0) continue;
      const message = this.message(this.helperSnapshotBody(link.id));
      for (const ws of sockets) this.send(ws, message);
    }
    const adminSockets = this.ctx.getWebSockets("admin");
    if (adminSockets.length > 0) {
      const now = Date.now();
      let message: string | undefined;
      for (const ws of adminSockets) {
        const info = ws.deserializeAttachment() as SocketInfo | null;
        if (!info?.expiresAt || info.expiresAt * 1000 <= now) {
          this.close(ws, CLOSE.sessionEnded, "session ended");
          continue;
        }
        message ??= this.message(this.adminSnapshotBody());
        this.send(ws, message);
      }
    }
  }

  private send(ws: WebSocket, message: string): void {
    try {
      ws.send(message);
    } catch {
      // A closing socket cannot receive; it leaves the list on its own.
    }
  }

  private close(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  /** Closes every socket with the tag. */
  private closeSockets(tag: string, code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets(tag)) this.close(ws, code, reason);
  }

  /** Wakes the room when the earliest organiser session ends, to close its sockets. */
  private async scheduleSessionEnd(expiresAt: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || expiresAt * 1000 < current) {
      await this.ctx.storage.setAlarm(expiresAt * 1000);
    }
  }

  /** Closes organiser sockets whose session ended and waits for the next one. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    let next: number | undefined;
    for (const ws of this.ctx.getWebSockets("admin")) {
      const info = ws.deserializeAttachment() as SocketInfo | null;
      const end = (info?.expiresAt ?? 0) * 1000;
      if (end <= now) this.close(ws, CLOSE.sessionEnded, "session ended");
      else next = next === undefined ? end : Math.min(next, end);
    }
    if (next !== undefined) await this.ctx.storage.setAlarm(next);
  }

  /** Closes the organiser sockets of a session. The Worker calls it at logout. */
  closeSessionSockets(sessionId: string): number {
    const sockets = this.ctx.getWebSockets(`session:${sessionId}`);
    for (const ws of sockets) this.close(ws, CLOSE.sessionEnded, "session ended");
    return sockets.length;
  }

  /**
   * Viewers send nothing. The runtime answers "ping" with "pong" without waking the room, so
   * any message that reaches this handler breaks the protocol: the socket closes with 1008.
   * Each such message would wake the room and count against the request budget.
   */
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      this.send(ws, "pong");
      return;
    }
    this.close(ws, CLOSE.policy, "viewers send only ping");
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    // Codes like 1005 and 1006 describe a close but may not be sent.
    const reserved = [1004, 1005, 1006, 1015];
    try {
      ws.close(code < 1000 || code >= 5000 || reserved.includes(code) ? 1000 : code, "closing");
    } catch {
      // Already closed.
    }
  }
}
