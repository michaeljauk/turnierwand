import { z } from "zod";
import { isLocalDateTime } from "./time";
import { TIEBREAK_CRITERIA, type TournamentState } from "./types";
import { validateTournament } from "./validate";

/**
 * Input validation at the boundary (API, Durable Object writes). The core functions trust their
 * input and stay free of zod.
 */
const id = z.string().min(1).max(64);
const goals = z.number().int().min(0).max(99);
const localDateTime = z.string().refine(isLocalDateTime, "expected YYYY-MM-DDTHH:MM");

/** A tournament day "YYYY-MM-DD" that exists in the calendar. Checked on input, never on read. */
export const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
  .refine((date) => isLocalDateTime(`${date}T00:00`), "not a calendar date");

export const settingsSchema = z.object({
  points: z.object({
    win: z.number().int().min(0).max(10),
    draw: z.number().int().min(0).max(10),
    loss: z.number().int().min(0).max(10),
  }),
  tiebreakOrder: z
    .array(z.enum(TIEBREAK_CRITERIA))
    .min(1)
    .refine((list) => new Set(list).size === list.length, "a criterion appears twice"),
  timezone: z.string().min(1),
  startAt: localDateTime,
  /** Set by the Durable Object at the first draw, never by the organiser at creation. */
  lotSeed: z.string().min(16).max(128).optional(),
});

export const teamSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  shortName: z.string().min(1).max(12).optional(),
});

export const stageSchema = z.object({
  id,
  kind: z.enum(["group", "bracket"]),
  order: z.number().int().min(0),
  matchMinutes: z.number().int().min(1).max(240),
  pauseMinutes: z.number().int().min(0).max(240),
  fields: z.number().int().min(1).max(32),
  legs: z.union([z.literal(1), z.literal(2)]).optional(),
});

const rank = z.number().int().min(1).max(64);

export const participantRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("team"), teamId: id }),
  z.object({ kind: z.literal("groupRank"), groupId: id, rank }),
  z.object({ kind: z.literal("matchWinner"), matchId: id }),
  z.object({ kind: z.literal("matchLoser"), matchId: id }),
  z.object({ kind: z.literal("bestOfRank"), stageId: id, rank, position: rank }),
]);

export const groupSchema = z.object({
  id,
  stageId: id,
  name: z.string().min(1).max(40),
  entrants: z.array(participantRefSchema).max(64),
  placesFrom: rank.optional(),
});

export const scoreSchema = z.object({ home: goals, away: goals });

export const matchSchema = z
  .object({
    id,
    number: z.number().int().min(1),
    stageId: id,
    groupId: id.optional(),
    field: z.number().int().min(1).max(32),
    round: z.number().int().min(1),
    scheduledAt: localDateTime,
    home: participantRefSchema,
    away: participantRefSchema,
    score: scoreSchema.nullable(),
    penalties: scoreSchema.nullable(),
    status: z.enum(["scheduled", "live", "final"]),
    startedAt: localDateTime.optional(),
    finishedAt: localDateTime.optional(),
    decides: z.object({ winner: rank, loser: rank }).optional(),
  })
  .refine((m) => m.status !== "final" || m.score !== null, "a final match needs a score");

export const rankOverrideSchema = z.object({
  stageId: id,
  groupId: id,
  teamId: id,
  rank,
  reason: z.string().min(1).max(200),
});

export const shootoutSchema = z.object({
  groupId: id,
  teamIds: z.array(id).min(2).max(64),
});

/**
 * Size caps keep every check linear enough for the Workers Free plan CPU limit and bound the
 * depth of winner chains: 128 teams, 16 stages, 64 groups, 1000 matches, 256 overrides and
 * shoot-out records.
 */
export const tournamentStateShape = z.object({
  settings: settingsSchema,
  teams: z.array(teamSchema).max(128),
  stages: z.array(stageSchema).max(16),
  groups: z.array(groupSchema).max(64),
  matches: z.array(matchSchema).max(1000),
  overrides: z.array(rankOverrideSchema).max(256),
  shootouts: z.array(shootoutSchema).max(256).optional(),
});

/**
 * Shape plus every cross-reference error from `validateTournament`. The cross-reference check
 * runs only after the shape parsed clean (pipe), so it never sees malformed data. Warnings do
 * not fail.
 */
export const tournamentStateSchema = tournamentStateShape.pipe(
  z.custom<z.output<typeof tournamentStateShape>>().superRefine((state, ctx) => {
    for (const issue of validateTournament(state)) {
      if (issue.severity !== "error") continue;
      ctx.addIssue({ code: "custom", message: `${issue.code}: ${issue.message}` });
    }
  }),
);

// Compile-time check: what the schema accepts fits the core types.
export type ParsedTournamentState = z.infer<typeof tournamentStateSchema>;
const _fits = (s: ParsedTournamentState): TournamentState => s;
void _fits;
