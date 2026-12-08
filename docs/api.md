# turnierwand API, version 1

All routes answer JSON. Paths start with `/api/v1`. Field names in v1 are stable: new fields may
appear, existing fields keep their name, type and meaning. Optional values are `null`, never
absent.

## Conventions

- **Errors** have the shape `{ "ok": false, "code": "<code>", "message": "<text>" }`. `code` is
  stable, `message` is developer text and may change. The pages never show `message`: they show
  the catalog text of `code` (`src/errors.ts`, `src/i18n`).
- **Writes** (`POST`) need `Content-Type: application/json` and must come from this site
  (`Sec-Fetch-Site: same-origin`, or an `Origin` header of this deployment). Other requests get
  `403 crossSite` or `415 jsonOnly`.
- **Body size**: at most 64 KB, else `413 bodyTooLarge`.
- **Headers**: every response carries `Content-Security-Policy` (`default-src 'self'; img-src
  'self' https:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`),
  `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`. Only the embed page allows
  framing (`frame-ancestors *`).
- **Times** are local wall-clock strings `YYYY-MM-DDTHH:MM` in the tournament's `timezone`.

## Public

| Method | Path                      | Answer                            |
| ------ | ------------------------- | --------------------------------- |
| GET    | `/tournaments/:slug`      | Public snapshot. 404 for a draft. |
| GET    | `/tournaments/:slug/ws`   | WebSocket with live snapshots.    |
| GET    | `/healthz` (no `/api/v1`) | `ok`                              |

`GET /tournaments/:slug` sends `ETag: "v<version>"`. A request with `If-None-Match: "v<version>"`
gets `304` without a body while nothing changed. Poll at most every 60 seconds; prefer the
WebSocket.

### WebSocket

Connect to `/tournaments/:slug/ws`. The server sends one message right away and one after every
change. With `?since=<version>`, the version the client shows already, the first message comes only
if the tournament changed since; the pages send it, because they hold the snapshot in their HTML:

```json
{ "type": "snapshot", "version": 42, "snapshot": { "...": "public snapshot" } }
```

Clients send nothing but the text message `ping`, which gets `pong` (keep-alive for clients that
cannot send protocol pings). Any other message closes the socket with `1008`. Reconnect after a
close and compare `version`. The pages send `ping` every 30 seconds; without any message within
10 seconds after a ping they treat the socket as lost, because on a network without uplink an
open socket sees no close: they show the connection as connecting, poll, and reconnect. A poll
that gets an answer shows the connection as live only while a socket is open; while the new
socket still connects, it stays connecting. The reconnect wait starts again at 1 to 2 seconds
after each socket that opens, so on a path that keeps the socket open but drops the `pong`, a page
reconnects about every 42 seconds and its state changes between live and connecting. A socket
that closes without a final code (see below) shows the connection as connecting, not offline: a
network may block the WebSocket upgrade (the socket fails and closes with `1006`) and still pass
HTTP. The connection shows offline only after a poll that got no answer, or while the browser
says it is offline.

Close codes:

| Code   | Meaning                                                              |
| ------ | -------------------------------------------------------------------- |
| `1008` | the client sent something other than `ping`                          |
| `1013` | the room is full (500 public sockets, 100 organiser and helper ones) |
| `4401` | organiser socket: the session ended (logout, a new login, expiry)    |
| `4403` | helper socket: the link was revoked or replaced                      |
| `4404` | public socket: the tournament went back to draft                     |

Public sockets are open to any origin, because their data is public. Organiser and helper sockets
carry a session cookie or a helper token and must come from this site (`403 crossSite`
otherwise).

## Public snapshot

```ts
{
  apiVersion: "v1",
  version: number,            // grows by one with every change
  updatedAt: string,          // ISO time of the last change
  tournament: {
    slug, name, date,         // date "YYYY-MM-DD"
    venue: string | null,
    timezone: string,         // IANA, e.g. "Europe/Vienna"
    startAt: string,
    points: { win, draw, loss },
    tiebreakOrder: ("points" | "goalDifference" | "goalsFor" | "headToHead"
                    | "penalties" | "shootout" | "lots")[],
    lotsDrawn: boolean,       // the seed itself is never public
    sponsor: { name, logoUrl: string | null } | null,
    hideRanking: boolean,     // see "Hidden ranking" below
    fieldNoun: "field" | "table" | "court",   // see "Playing areas" below
    showExpectedTimes: boolean,               // see "Expected times" below
  },
  teams: { id, name, shortName: string | null }[],
  stages: { id, kind: "group" | "bracket", order, matchMinutes, pauseMinutes, fields,
            legs: 1 | 2 }[],
  groups: {
    id, stageId, name,
    placesFrom: number | null,     // rank r is final place placesFrom + r - 1
    entrants: Participant[],
    table: { complete: boolean, rows: Row[] },   // final results only
    liveTable: { rows: Row[] } | null,           // counts running matches, while one runs
    shootout: string[] | null,                   // tiebreak shoot-out after the group, best first
  }[],
  matches: {                     // sorted by scheduledAt, then number
    id, number, stageId,
    groupId: string | null,
    round, field, scheduledAt,
    status: "scheduled" | "live" | "final",
    startedAt: string | null,    // when the room received Anpfiff, wall-clock time like scheduledAt
    finishedAt: string | null,   // when the room received Abpfiff, wall-clock time like scheduledAt
    expectedAt: string | null,   // expected kick-off, see "Expected times" below
    expectedNotBefore: boolean,  // expectedAt is a lower bound ("ab 12:30")
    home: Participant, away: Participant,
    score: { home, away } | null,
    penalties: { home, away } | null,
    needsPenalties: boolean,     // level knockout match, cannot finish without a shoot-out
    decides: { winner, loser } | null,   // final places this match decides
  }[],
  live: string[],     // match ids running now
  next: string[],     // next scheduled match ids, up to 8
  recent: string[],   // latest final match ids, newest first, up to 8
  finalRanking: {
    complete: boolean,
    rows: { place, teamId, shared: boolean,
            decidedBy: "match" | "group" | "groupRank", source: string }[],
  },
}

Participant =
  | { kind: "team", teamId: string }
  | { kind: "placeholder", label:
      | { key: "groupRank", rank, groupName, groupId }
      | { key: "matchWinner" | "matchLoser", matchNumber: number | null }
      | { key: "bestOfRank", rank, position, stageId }
      | { key: "unknownTeam" } }

Row = { rank, teamId, played, won, drawn, lost, goalsFor, goalsAgainst, goalDifference, points,
        tiedWith: string[], decidedBy: string | null, shared: boolean,
        needsDecider: "shootout" | "lots" | null, overrideReason: string | null }
```

The client formats placeholder labels per language (e.g. "1. Gruppe A", "Sieger Spiel 12").
`groupId` and `stageId` name the group or the group stage that decides the slot.

**Expected times.** When a tournament runs behind its plan, every match that has not started gets
an expected kick-off. `expectedAt` equals `scheduledAt` while the match is less than 5 minutes
behind. From 5 minutes it is later, rounded up to 5 minutes. It is never earlier than
`scheduledAt`, so early finishes do not pull a match forward. A match starts at the latest of:

1. its planned time, and the snapshot's own time (`updatedAt`);
2. the end of the previous match on its field, plus that match's break;
3. the end of each team's previous match on any field, plus its break;
4. the end of every match that decides an open slot (winner, loser, group rank, best-of rank),
   plus its break. While one of those matches has not started, `expectedNotBefore` is `true`:
   the time is a lower bound.

A live match ends at `startedAt` plus its length, or at the snapshot's time when it runs longer.
A final match ends at `finishedAt`. A match of an older server without these times ends by its
plan. Live and final matches have `expectedAt: null`. `startedAt` and `finishedAt` are the times
at which the room received Anpfiff and Abpfiff, not the times of a tap: an entry that a helper's
phone sent later from its offline queue carries the time of its arrival.

A match left open has `expectedAt: null` too: it has not started, and a later match of its field
in the plan has. Nobody knows when it is played, so it holds neither its field nor its teams, and
the matches behind it keep their pace. A match whose open slot it decides still waits for it: no
earlier than the snapshot's time plus its length and break, with `expectedNotBefore: true`.

`expectedAt` is computed for the snapshot's `updatedAt` and does not move between changes of the
room, so the same version always gives the same body. Worst case: a match runs long and nothing
changes in the room (no goal, no Abpfiff). The API then keeps the earlier time, while the pages
show the later one. A client that shows `expectedAt` at a later time computes it again with the
same rules from `startedAt` and `finishedAt`, for its own clock; the pages do so once a minute.
A poll does not help: it returns the same version until the room changes.

With `tournament.showExpectedTimes` set to `false` (the organiser switched expected times off),
every `expectedAt` is `null`. A snapshot of an older server has none of these keys: read
`startedAt`, `finishedAt` and `expectedAt` as `null`, `expectedNotBefore` as `false` and
`showExpectedTimes` as `true`. The organiser sets `showExpectedTimes` with `updateDetails`; a
command without it keeps the stored value.

**Playing areas.** `tournament.fieldNoun` says what the pages call a playing area: `"field"`
(default), `"table"` or `"court"`. It changes words only; `field` of a match stays the number of
the playing area. A snapshot of an older server has no `fieldNoun`: read it as `"field"`. The
organiser sets it with `updateDetails`; a command without `fieldNoun` keeps the stored word, so
an older client does not reset it.

**Hidden ranking.** With `tournament.hideRanking` (youth tournaments), every public snapshot (this
route, the WebSocket, the helper state and command answers) carries no ranking: `table.rows` is
`[]`, `liveTable` and `shootout` are `null`, and `finalRanking.rows` is `[]`. Results stay.

A hidden ranking does not hide who plays in later rounds. Knockout pairings and the matches of
groups fed by ranks (follow-up groups) name their teams as soon as they are decided, because the
plan must tell every team where to play. A pairing that is planned as "1. Gruppe A" against "2.
Gruppe B" therefore shows who won group A. Results are public anyway, so anyone can work out a
table from them. The `entrants` of a group fed by ranks list the decided teams by name, then the
open places. The admin snapshot keeps everything.

## Organisers

Organisers sign in with a passkey. The session cookie `__Host-turnierwand_session` is HttpOnly,
Secure and SameSite=Lax and lasts 12 hours. Logout ends it on the server.

| Method | Path                  | Body                                        |
| ------ | --------------------- | ------------------------------------------- |
| GET    | `/setup`              | answers `{ open: boolean }`                 |
| POST   | `/setup/options`      | `{ token, displayName }`                    |
| POST   | `/setup/verify`       | `{ token, challengeId, orgName, response }` |
| POST   | `/auth/login/options` | `{}`                                        |
| POST   | `/auth/login/verify`  | `{ challengeId, response }`                 |
| POST   | `/auth/logout`        | `{}`                                        |
| GET    | `/auth/me`            |                                             |
| POST   | `/admin/invites`      | `{ role: "admin" \| "organiser" }` (admins) |
| POST   | `/invites/options`    | `{ token, displayName }`                    |
| POST   | `/invites/verify`     | `{ token, challengeId, response }`          |

`*/options` answer `{ challengeId, options }`. Pass `options` to `navigator.credentials.create()`
or `.get()` (for example with `@simplewebauthn/browser`) and send the JSON credential as
`response`. Challenges are single use and expire after 5 minutes.

**First admin:** setup is open while the secret `SETUP_TOKEN` is set and no admin exists. The
token is compared in constant time. After the first passkey, setup closes for good. Further
organisers come by invite: single use, 7 days. The invite is used in the same transaction that
stores the new user and passkey: a registration that cannot be stored (`409 passkeyExists`) leaves
the invite open.

Signing in ends a session the browser still holds. Logout ends the session and closes its
organiser sockets in every room.

### Sign-in with an OpenID Connect provider (optional)

Only when `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are set (see README). These are
browser routes outside `/api/v1`; they answer 404 when the feature is off.

| Method | Path                  | Query                                                    |
| ------ | --------------------- | -------------------------------------------------------- |
| GET    | `/auth/oidc/start`    | `next` (login), `invite=<token>` or `link=1` (signed in) |
| GET    | `/auth/oidc/callback` | `code`, `state` from the provider                        |

`start` stores a single-use `state`, `nonce` and PKCE verifier (10 minutes), sets the cookie
`__Host-turnierwand_oidc` and redirects to the provider with a 302. `callback` needs the same
browser: the cookie must match `state`. It exchanges the code, checks the ID token (RS256 or
ES256, `iss`, `aud`, `exp`, `iat`, `nonce`, and `tid` for Entra ID) and ends in the same session
as a passkey login. A failed sign-in shows a page with a short code for the administrator.
For `link=1`, the session must come from a sign-in in the last 10 minutes; otherwise `start`
redirects to `/login?reauth=1`. Invites, links and `reauth=1` send `max_age=0` (and `prompt`
from `OIDC_PROMPT`) and need an `auth_time` after the start of the sign-in and in the last 5
minutes (`notFresh` otherwise). `start` with `invite` or `link` needs `Sec-Fetch-Site:
same-origin` (or a matching `Origin`). The callback of a link stores the account as pending (5
minutes, bound to the session) and redirects to `/admin/account/link/<id>`, where the user
confirms it.

Account API, under `/api/v1/admin/account` (signed in, JSON, same origin):

| Method | Path               | Body                         | Notes                                                                |
| ------ | ------------------ | ---------------------------- | -------------------------------------------------------------------- |
| POST   | `/oidc/confirm`    | `{ id }` of a pending link   | `403 reauthRequired`, `404 pendingLinkInvalid`, `409 identityLinked` |
| POST   | `/oidc/unlink`     | `{ id }` of a linked account | `403 reauthRequired`, `409 lastSignInMethod`                         |
| POST   | `/passkey/options` | `{}`                         | `403 reauthRequired` without a recent sign-in                        |
| POST   | `/passkey/verify`  | `{ challengeId, response }`  | adds a passkey to the signed-in user                                 |

The `oidc/*` routes answer 404 while OIDC is off.

### Tournaments

| Method | Path                                | Answer                                                               |
| ------ | ----------------------------------- | -------------------------------------------------------------------- |
| GET    | `/admin/tournaments`                | tournaments of the user's org                                        |
| POST   | `/admin/tournaments`                | create: `{ slug, name, date, venue?, settings }`                     |
| GET    | `/admin/tournaments/:slug/state`    | admin snapshot                                                       |
| POST   | `/admin/tournaments/:slug/commands` | run one command                                                      |
| POST   | `/admin/tournaments/:slug/copy`     | new tournament from this one: `{ name, date, teams }`, see below     |
| GET    | `/admin/tournaments/:slug/audit`    | `{ entries }`, newest first; `?before=<seq>&limit=<n>` (at most 100) |
| GET    | `/admin/tournaments/:slug/ws`       | WebSocket with admin snapshots                                       |

The **admin snapshot** is the public snapshot plus `visibility`, `state` (the editable
`TournamentState` without the lot seed), `issues` (from `validateTournament`), `conflicts`
(schedule conflicts), `helperLinks` (`{ id, label, createdAt, revokedAt }`) and `publishMissing`
(what the tournament still needs before it can go public: `"teams"` and `"plan"`, empty when ready).

Audit entries with a `before` or `after` value over 2000 characters show
`{ "truncated": true, "length": n }` in its place.

If the room cannot load its stored state (it is normalized and must pass the schema), the admin
snapshot is `{ "broken": true, "lastGood": <public snapshot>, "version", "visibility", "state",
"issues", "conflicts": [], "helperLinks" }` with an issue `storedStateInvalid`. The public routes
keep serving the last good snapshot. Result entry and the commands that write D1 answer
`409 stateInvalid` until an organiser command produces a valid state again.

### Copy a tournament

`POST /admin/tournaments/:slug/copy` creates a new tournament from an existing one of the same org
("Als Vorlage verwenden"), in one request. Body: `{ name, date, teams }`. `name` is the new name
(1 to 120 characters after trimming), `date` the new day (`YYYY-MM-DD`), `teams` a boolean.

The new room builds the copy from the source's state with the organiser commands (`setStages`,
`setTeams`, `setGroups`, `generateGroupSchedule`, the bracket scheduler of `addBracket`, and
`reorderMatches` when the source's play order was set by hand). It validates the copy like every
command and stores it only when the copy has no error: a refused copy leaves no tournament and no
registry row. The source does not change.

| The copy takes                                         | The copy does not take                                   |
| ------------------------------------------------------ | -------------------------------------------------------- |
| points, tiebreak order, time zone                      | results, match states, kick-off and whistle times        |
| stages with match length, break, field count and legs  | rank overrides and shoot-out records                     |
| groups, teams and the plan (with `teams: true`)        | the lot seed: lots are drawn again                       |
| venue, `fieldNoun`, `hideRanking`, `showExpectedTimes` | the sponsor                                              |
|                                                        | helper links, visibility (always `draft`), audit entries |

The start is the source's time of day on the new `date`; every match moves by the same distance.
With `teams: false` the first group stage keeps its groups without teams and the later stages are
left out: they are fed by ranks of groups that have no teams yet.

The address name comes from `name` (as on the create form); when it is taken, the server adds the
first free number (`-2`, `-3`, ...). The answer is the answer of a command for the new tournament,
version 1, with `data: { slug }`. Errors: `400 badRequest` (name, date or teams missing or wrong),
`404 notFound` (no tournament of the user's org), `409 stateInvalid` (the source does not load),
`409 slugTaken` (the address was taken in the same moment; send again), `422` with the code of the
refused step. Only a signed-in organiser of the source's org can copy; a helper link cannot.

### Commands

A command answer is

```json
{ "ok": true, "changed": true, "version": 8, "warnings": [], "data": null, "snapshot": {} }
```

`snapshot` is the new public snapshot. `changed: false` means the command changed nothing (no
new version). With `?include=adminSnapshot` on an organiser command, a `200` answer and a
`409 versionConflict` also carry `adminSnapshot`, the admin snapshot after the command, so the
organiser page needs no second request. Helper commands never carry it. Organiser commands carry `expectedVersion`, the version the organiser saw. If the
tournament changed since, the answer is `409 versionConflict` with the current `version`. An
`expectedVersion` above the current version is a conflict as well. For `setScore` and
`setPenalties` the check is per match: they are refused only if an entry after `expectedVersion`
changed that match, so an entry on another field is no conflict. For `renameTeam` the check is per
team: it is refused only if the team was renamed or the team list was replaced since. A client
takes a rename back with another `renameTeam` that carries the version the rename returned, so a
later rename of the team by someone else is a conflict. A team name is stored cleaned: Unicode
composed, zero-width characters removed, white space runs collapsed, outer spaces trimmed; two
names are one name when they match after Unicode compatibility folding and lower-casing. An organiser
command that can change who plays (every command in the table below except `renameTeam`,
`reorderMatches`, `updateDetails`, `setVisibility`, `rotateHelperLink` and `revokeHelperLink`)
counts as a change to every match.
Entries that the sender names in `after` (see "Client ids") do not count. A change that
`validateTournament` reports as an error is refused with `422 invalidState` and `issues`.

| type                    | fields                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `updateSettings`        | `settings` (points, tiebreakOrder, timezone, startAt)                                                     |
| `setTeams`              | `teams`                                                                                                   |
| `renameTeam`            | `teamId`, `name`, `shortName` (null removes); the id stays, `422 duplicateTeamName`                       |
| `setStages`             | `stages`                                                                                                  |
| `setGroups`             | `stageId`, `groups`; drops the stage's plan while nothing started                                         |
| `setFollowUpGroups`     | `stageId`, `sourceStageId`, `ranks`, `names`, `placesFrom?`: groups fed by group ranks                    |
| `clearStage`            | `stageId`: removes its groups and matches while none started                                              |
| `replaceFinalRound`     | `sourceStageId`, `round`: replaces every other stage in one write, see below                              |
| `updateDetails`         | `name`, `date`, `venue` (or null), `sponsor` (or null), `hideRanking`, `fieldNoun?`, `showExpectedTimes?` |
| `generateGroupSchedule` | `stageId`, `start?`                                                                                       |
| `addBracket`            | `stageId`, `bracket`: `placement` / `semifinal` / `quarterfinal` with `groupIds`, `start?`                |
| `reorderMatches`        | `stageId`, `order` (every match id of the stage), `start?`; answers `data.conflicts`                      |
| `setRankOverride`       | `groupId`, `teamId`, `rank` (null removes), `reason`                                                      |
| `setShootout`           | `groupId`, `teamIds` (best first, null removes)                                                           |
| `drawLots`              | draws the lot seed once, from a cryptographic source                                                      |
| `setVisibility`         | `visibility`: `draft` / `public`; no teams or plan: `422 notReady` with `missing`                         |
| `rotateHelperLink`      | `label`, `replaces?`; answers `data.token` and `data.linkId` once                                         |
| `revokeHelperLink`      | `linkId`                                                                                                  |

**Final round.** `replaceFinalRound` removes every stage except `sourceStageId` (none of their
matches may have started) and plans the new final round, in one write. `round` is one of:

- `{ kind: "none" }`
- `{ kind: "followUp", matchMinutes, pauseMinutes, fields, ranks, names, placesFrom? }`: stage
  `round2` with groups fed by the ranks, and its plan
- `{ kind: "bracket", matchMinutes, pauseMinutes, fields, bracket }`: stage `finals` with the
  bracket of `addBracket`

If any step is refused, the answer is that step's error and the old final round stays.

Result commands (organisers and helpers):

| type           | fields                                            | notes                                                       |
| -------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| `startMatch`   | `matchId`                                         | both teams must be decided; stores `startedAt`              |
| `goal`         | `matchId`, `side`: home/away, `delta`: 1/-1       | no version: two helpers never lose a goal                   |
| `setScore`     | `matchId`, `score`, `expectedVersion`             | correction, also after the end                              |
| `setPenalties` | `matchId`, `penalties` or null, `expectedVersion` | only for a level score                                      |
| `finishMatch`  | `matchId`                                         | a level knockout match needs penalties; stores `finishedAt` |
| `undo`         | `matchId`, `entryVersion?`, `after?`              | reverts the latest result entry of the match                |

**Undo** reverts the newest result entry of the match that no undo reverted yet. An undone Anpfiff
also removes `startedAt`, an undone Abpfiff `finishedAt`. `entryVersion` is
the `version` the answer of that entry reported. If a later entry changed the match since, the undo
is refused with `409 undoStale`. Only the later result entries of the match that the sender names in
`after` (same link or organiser, see "Client ids") do not count as such a change: the sender may
have no version of its own entry, e.g. an entry it discarded after server errors that the room did
store. A later entry of another phone on the same link counts, because the phone did not name it. An
`entryVersion` above the current version is refused with `409 versionConflict`. The answer names the
entry it took back: `data: { "undid": <version of that entry> }`, also in the answer to a resend
(`duplicate`).

An organiser may undo any entry, also without `entryVersion`. A helper may undo only an entry of its
own phone, from the same link. A helper undo with `entryVersion` takes back only the entry with that
version, never another one. The room takes back only the newest entry of a match, so when a later
entry that `after` excuses is newer (an own entry the phone discarded and the room stored), the room
refuses the undo with `409 undoNotNewest` and takes back nothing; it does not take back that newer
entry in its place. For a helper undo with `entryVersion`, `after` only decides between this refusal
and `undoStale`. A helper undo without `entryVersion` (the narrowed undo below) names its entry
through `after`, and only through an `after` with exactly one client id: the newest entry must have
that client id. Another client id in `after` never makes an entry the target. Otherwise the answer
is `409 notYourEntry`, also for a helper undo without `entryVersion` and `after`; an undo on a match
without entries is `409 nothingToUndo`. The helper page keeps the versions of its own entries per
match, sends the newest with each undo and disables the undo button when it has none. The newest is
the highest version, not the last answer to arrive: a late answer for an older entry does not make
an undo name that older entry. The page sorts the stored lists each time it reads them, so a list
that an older page stored in arrival order counts the same way. After a lost answer it resends the
entry first; the `duplicate` answer gives the entry's version, so the undo behind it names that
version. If the helper discards an undo after server errors, the page cannot know whether the room
stored it; if the room refuses an undo for good, the page's idea of its newest entry was wrong. In
both cases the page does not guess: it forgets its own entries of that match, and the undo button of
the match stays off until the page has a new own entry there. The undos of that match queued behind
it are not sent either, unless a newer queued entry of the page comes before them; the page lists
them as not sent. The helper can still correct the score with the score controls, and the organiser
can correct it too.

An undo can also rest on a result entry that waits before it in the queue: the helper entered a
wrong goal and pressed undo, and no newer queued entry of the page comes between them. If the
helper discards that result entry after server errors, the room may have stored it or not. The
page forgets its own entries of that match, as above, and sends the undo without `entryVersion`
and with only the discarded entry's client id in `after`. So the room takes back that entry if
it stored it and it is still the newest entry of the match; it never takes back the confirmed
entry before it. Otherwise the room refuses the undo: `409 notYourEntry` when the newest entry is
another one, `409 nothingToUndo` when the match has no entry left, `409 undoStale` when a later
entry changed the match, `409 dependentStarted` when a match that depends on it has started. The
page treats all of these the same, as a refused undo (see above). If the room refuses that result
entry for good, there is nothing to take back: the page forgets its own entries of that match
and does not send the undo. In both cases the further undos of the match that rested on the
forgotten entries are not sent either. Such a narrowed undo stays bound to its discarded entry:
when another entry of the match is discarded or refused later, the narrowed undo stays in the
queue, and it does not count against the page's own entries for the undo button. An undo that
leaves without `entryVersion` and is not narrowed (the page has no own entry of the match left)
leaves without `after`, so the room refuses it and never takes back a discarded entry that the
helper did not mean. If a stored answer (`200`) for the discarded entry arrives later, because
another tab of the phone still had a request for it in flight, the page records the entry's
version as an own entry and the undo is no longer narrowed: it is bound to that version and
leaves with that entry's `entryVersion`. While that version is still an own entry of the page,
the bound undo counts against the page's own entries for the undo button, so the button does not
allow a second undo for the same entry; once the page forgot that version, the bound undo no
longer counts. The undo stays bound to that version: when another entry of the match is
discarded or refused later, the undo stays in the queue and is not counted as resting on that
entry. The room takes it back only when that version is still the newest entry of the match.

Such a late answer can make the discarded entry the newest own entry of the match, although the
helper pressed the queued undos of the match before it came. So the late answer does not change
what those undos take back: each queued undo of the match that is not bound yet and that no
queued result entry covers is bound to the version it named before the answer (the first one to
the newest own entry, the next one to the entry before it). While the late entry is the newest
entry of the match, the room refuses such an undo with `undoNotNewest`. The page treats that as
any refused undo: the notice names the undo and says that nothing was taken back, the page
forgets its own entries of that match, and the undo button of the match stays off until the page
has a new own entry there. The undo bound to the late entry itself stays in the queue and takes
that entry back if it is still the newest. If an earlier undo of the page took back the entry of
a bound undo first (the room reports its version as `undid`), the page unbinds the queued undo
again: it leaves with the version of the newest own entry left, but it keeps its narrowed
`after`, which names only the discarded entry, not the `after` of an undo queued now. So a newer
stored entry that the phone discarded does not count as excused, and the room refuses the undo
with `undoStale` or `undoNotNewest` instead of taking an entry back. Without an own entry left,
the unbound undo leaves without `entryVersion` and without `after`, and the room refuses it. It
never takes back an entry of another phone.

The page lists the undos it did not send in a "not sent" list. The list stays in localStorage per
helper link, with the last 20 entries, and every tab of the phone shows it. It stays on the page
across later entries and notices until the helper closes it. Closing it in one tab removes only
the entries that tab showed; an entry that another tab added meanwhile stays. The card of each
affected match shows a short "not sent" note that links to the list.

The page also keeps the versions that the room reported as taken back (`undid`) and the versions
it forgot, the last 200 for the tournament: two tabs of one phone share this record, so a late
answer in one tab does not bring back such an entry. If one tab gets a refusal for an entry, or
the helper discards an entry, that the other tab already handled, nothing changes: the entry is
no longer in the shared queue. A late stored answer (`200`) for such an entry still records the
entry's version as an own entry, because the room stored it, unless the version was taken back
or forgotten. Each tab writes only the parts of the shared record that its action changed, and
reads them right before the change, so two tabs that act in the same moment do not overwrite
each other's fresh record. Each tab shows the shared queue again when another tab changes it.
The page does not queue an undo while the undo button would be off, also when another tab made
the button stale.

A final result cannot change (`setScore`, `setPenalties`, `undo`) once a match that depends on it
has started: `409 dependentStarted`.

**Client ids.** Any command may carry `clientId` (8 to 64 letters, digits, `-` or `_`). The room
stores the ids of the commands it stored. A command with a known id is not run again; the answer
is `changed: false` with `data: { "duplicate": true, "version": <version the command got> }`.
A refused command, and a command that changed nothing (`changed: false`), does not take its id:
a resend of such a command runs again against the state at that time.
The helper page uses this for its offline queue: a resend after a lost answer counts once. This
holds while fewer than 5000 commands of the tournament were stored after the first send: the room
keeps client ids for 5000 versions. A tournament day has a few hundred commands, so this covers it
many times over.

A command may also carry `after`: at most 100 client ids of the sender's earlier commands of the
same match. For `setScore`, `setPenalties` and `undo`, a later entry does not count as a conflict
when it is a result entry of that match and the same link or organiser sent it with a client id
in `after`. Organiser commands that change who plays always count, also when `after` names them.
The helper queue
sends with every entry the client ids of the entries of its match that wait before it, and of the
entries of its match that the helper discarded (the room may have stored those). So a
penalty shoot-out entered offline after two goals is not refused because of those goals, but it is
refused when the organiser corrected the match in the meantime. Two corrections from different
queues that saw the same version still conflict: the second is refused.

The helper queue tries an entry again without network, on a rate limit, while the tournament does
not load (`stateInvalid`) and on a server error. After 8 server errors for one entry it stops: the
entry stays on the page as not sent, with buttons to send it again or discard it. Later entries of
the same match wait behind it; entries of other matches go on. The queued count, the queued tag
of a match card and the shown score count only the entries the queue still sends on its own; the
entries it gave up on and the entries behind them are listed in the not-sent block, and the card
of their match links to that block. The queued count says that entries wait for the network
until a try gets an answer; after a server answer that the queue retries it says that entries
are sent again, and after `stateInvalid` it says, like the notice, that entries wait until the
organisers have repaired the tournament. A try that gets no answer within 15 seconds counts as a
try without network, and the queue sends the entry again later. If the room stored the command,
the resend counts once (client id), so the command is not stored twice. If the room refused the
command or it changed nothing, the room did not keep its client id: when that answer was lost,
the resend runs again against the state at that time, for example a goal refused while the match
was paused is stored once the match is live again. The connection state in the header shows
offline while the browser is offline or the last try got no answer, also when the live connection
still looks open. When the shared queue has no entry left that the queue sends on its own
(another tab sent it, or its entries were discarded or wait as not sent), a tab drops its own
failed try, so an idle tab does not keep showing offline. While entries still wait, also when
another tab sends them, the tab keeps its failed try until no entry waits or its own next try
gets an answer that the queue accepts.

## Helpers

A helper link is `/h/<token>`; the token is 128 random bits. It allows result commands for one
tournament, nothing else. The server stores only the SHA-256 hash of the token. A revoked or
unknown link answers `404 linkInvalid`.

One helper link is one trust domain. The room cannot tell apart the phones that share a link: a
client id or a phone id in the request would come from the client, and a crafted client can send
any value. The rule that a helper undo names its own entry (see "Undo") keeps honest phones on one
link from taking back each other's entries by mistake. It does not stop a crafted client on the
link: entry versions are in every public snapshot, and the same client can change the result with
`goal` or `setScore` anyway. Give each phone its own link when that matters; the organiser can
revoke one link without the others.

| Method | Path                      |                                            |
| ------ | ------------------------- | ------------------------------------------ |
| GET    | `/helper/:token/state`    | helper snapshot, also for a draft          |
| POST   | `/helper/:token/commands` | result commands only, else `403 forbidden` |
| GET    | `/helper/:token/ws`       | WebSocket with helper snapshots            |

The **helper snapshot** is the public snapshot plus `storedClientIds`: the client ids of the
link's newest stored entries, newest first, at most 50. The state, the live updates and the
command answers of a helper link all carry it. A helper page shows its queued entries on top of
the snapshot and skips an entry whose client id is in the list: the snapshot already holds it,
also when the live update arrives before the answer to the entry. Public pages never get the list.

After Abpfiff a helper cannot change the shoot-out of the match: `setPenalties` on a final match
answers `409 penaltiesFinal`. Organisers can.

A helper link may name a field: `/h/<token>?field=N`. The page then shows that field only. The
field is a view of the page, not a limit of the link: the link enters results for every match.

## Speed beacon

`POST /api/v1/vitals` takes the speed metrics of the pages: `{ "m": [{ "r", "n", "v", "t"? }] }`
with at most 12 values. `r` is a route template (`/t/:slug`, never a real path), `n` one of `LCP`,
`INP`, `CLS` (the layout shift score) and `RDR` (milliseconds from a click on a link or step to
the data of the new route), `v` the value and `t` an optional element name for attribution, built
from tag, id, `data-slot` and one class (other text is dropped). The body may come as `text/plain`
(from `navigator.sendBeacon`), but only from this site. The answer is `204`, also when the day's
cap is reached; `429 rateLimited` when an isolate gets more than 60 beacons in 10 seconds. The
Worker keeps counts per day, route template, metric and value bucket in D1 (no path, no person, no
IP), and an element name only for a value over its budget. It stops at 5000 upserts a day (about
10 000 written rows with the key index, a tenth of the D1 Free plan), and at 2000 a day for one
pool: the organisation of a signed-in sender, or everyone without an account. So nobody without an
account, and no single organisation, can use up the day for the others. Public views (plan, TV,
print, embed, start page) send for one view in ten; organiser, helper and sign-in pages for every
view. Admins see p75 and p90 against the budgets on `/admin/speed`.

## Assets

Pages load CSS and JavaScript from `/v/<build>/...`, where `<build>` is a content hash of `public/`
that `scripts/deploy.sh` passes as `__ASSET_VERSION__`. The current build answers with
`Cache-Control: public, max-age=31536000, immutable`; every other version, and a deployment
without an asset version ("dev"), answers with `no-cache`, and its pages load every link in full.
The Worker reads the files through the `ASSETS` binding; a config without it gets a `307` to the
plain path (`/js/core.js`), which stays available. Pages themselves are never cached (`no-store`,
public pages `no-cache`).
