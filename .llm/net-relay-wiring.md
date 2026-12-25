# Relay wiring PLAN — @w40k/net rooms in server/ (implementation waits for S10's app move)

Status: plan only. Nothing under `server/` was changed. Owner of the implementation: whoever
takes server/ after S10. The net side (Room, NetClient, SqliteRoomStore, TurnTimer) is done in
`web/packages/net` (see `.llm/net-design.md`).

## 1. Today (server/relay-server.js)

- One HTTP + WS server (port 9080, `ws`, `better-sqlite3` at `DB_PATH`).
- WS: `create` → 6-char code (no 0/O/1/I/L), `join` with code, `relay` forwards `data` to the
  other socket verbatim; `opponent_disconnected`; host leaving deletes the game.
- The Godot HOST is the authority; the relay never reads game payloads.
- Identity: `X-Player-ID` header (≥ 8 chars, upserted in `players`), no secrets.

## 1b. Host-authoritative over the legacy relay (DONE, no server change: `src/relay.ts`)

Godot's own model on today's relay: the host's page runs the `Room` and plays seat 1 through an
`InProcessLink`; `RelayRoomHost` sends `create`, gets the code, and serves seat 2 whose protocol
frames ride `{type:'relay', data:{w40k_net:1, msg}}`; the guest is `RelayClientLink` (`join` code,
then `hello` inside relay data). `opponent_disconnected` -> `room.disconnect(2)`. Untagged frames
(a Godot build on the same code) are logged, dropped and answered with an `error`. Limits of the
relay itself: one guest per code (no spectators); the host's socket closing deletes the code ->
`host.reopen()` (new code), the guest `connect(newCode)` with its last seq (catch-up). Test:
`test/relay-cf-opening.test.ts` against `test/support/legacy-relay.ts` (relay-server.js's WS
handlers transcribed); `RELAY_URL=ws://… node --test test/relay-cf-opening.test.ts` runs it against
a real relay-server.js — PASSES (2026-12-22: server/relay-server.js started with NODE_PATH to a scratch
install of better-sqlite3 + ws, PORT/DB_PATH set; the app e2e `RELAY_URL=… node apps/game/e2e/run.ts`
also 23/23 against it). The real relay keeps a socket open after its game is gone: a link closes
its previous socket before rejoining / re-opening.
Trust: the host is the authority (it holds the seeds and could cheat) — as in Godot; use the
server-authoritative path below for ranked/untrusted play.

## 2. Target

The relay runs the authority: one `Room` per game in the server process, both players (and
spectators) are `NetClient`s. The legacy `create/join/relay` path stays untouched for Godot
builds (itch.io) until they are retired.

```
browser NetClient ──ws /net/v1──> RoomHost (server) ──> Room ──> engine (dispatch)
                                       │                   └──> SqliteRoomStore (same DB file)
                                       └──> TurnTimer.tick() every second
```

## 3. Routes

HTTP (JSON, `X-Player-ID` required except GET):

| Route | What |
|---|---|
| `POST /api/rooms` | create: `{mission, deployment, armies:{1,2}, seatTypes, spectators:'off'\|'open'\|'token', timer:{turnS?}}` → `{code, seat: 1, token}`; the creator holds seat 1 |
| `POST /api/rooms/:code/seat` | claim the open seat → `{seat, token}`; 409 when full; same X-Player-ID re-claims its seat (new token, old one revoked) |
| `GET /api/rooms/:code` | public: phase, round, seats `{player, connected}`, spectators allowed, game over |
| `POST /api/rooms/:code/start` | seat 1, when both seats are claimed and armies valid → `room.start()` + `timer.start()` |
| `DELETE /api/rooms/:code` | seat 1 before start (abandon); after start → concede = `endGame(other, 'concede')` |
| `GET /api/rooms/:code/export` | finished games: snapshot 0 + results as a replay bundle (later) |

WebSocket: upgrade path `/net/v1` (the legacy path keeps the current handler). Frames are
exactly `ClientMessage` / `ServerMessage` JSON (protocol.ts). The first frame must be
`hello` (seat) or `watch` (spectator) within 10 s, else close 4001. Close codes: 4001 bad hello,
4002 replaced by a newer connection for the same seat, 4003 room gone.

## 4. Auth and seat binding

- Seat token: 128-bit random (`crypto.randomBytes(16).toString('base64url')`), created by the
  server on seat claim, returned once, stored in the `RoomRecord.tokens` (store a SHA-256 of it
  and compare hashes — `Room` compares strings, so pass it the hash of the presented token).
- `hello.player` is only the seat the token is for; `Room` re-checks every action's
  `player` against the seat (validate.ts layer 2) — the client is never trusted.
- One live socket per seat: a new `hello` for a connected seat replaces the old sink
  (`Room.connect` already does); the server closes the old socket with 4002.
- Spectators: `watch` with the room's spectator token when the room has one; id = random per
  socket; capped (`spectators.max`).
- Rate limit per socket: 20 actions/s, 64 KiB max frame (snapshots go server→client only).

## 5. Room lifecycle in the server

| State | Enter | Leave |
|---|---|---|
| lobby | `POST /api/rooms` (record stored, no Room in memory yet) | `start` |
| live | `start`: build ctx (`ctxFor(record.config)`), `Room.create`, `TurnTimer` | game end / idle |
| idle-unloaded | no socket for 10 min: drop from memory (store has it) | next `hello` → `Room.restore` |
| ended | `meta.game_ended` (engine) or `room.gameOver` (timer/concede) | archive after 7 days |

- Server restart: nothing to do at boot; rooms come back lazily on the first `hello`
  (`Room.restore(store, code, ctxFor)`; the TurnTimer is re-created and `start()`ed).
- `ctxFor(config)`: engine registry + codex registration + `nodeEngineData()` tables (load once
  per process), seats from `seatTypes`, deciders: AI seats → the AI driver (packages/ai) acting
  through `room.submitSystem`-like seat calls (as a server-side `NetClient` with its own token).
- `localEffect`: `applyTokenLoadoutStamping` on the server, and the same function in the
  browser client (both must run it — hashes depend on it).
- Timer loop: one `setInterval(1000)` over live rooms → `timer.tick()`.
- Disconnect: `Room.disconnect` broadcasts presence; the turn timer keeps running (Godot's
  P2-41 grace dialog becomes the client's UI on `presence`).
- Store: `new SqliteRoomStore(db)` on the existing better-sqlite3 handle (`net_*` tables; same
  `DB_PATH`, WAL already on). `snapshotEvery: 50`, `keepResults: 200`.

## 6. Loading TypeScript from server/

`@w40k/net` and `@w40k/engine` ship `.ts` sources. Node 22 strips types for files whose real
path is outside `node_modules` (workspace symlinks resolve to `web/packages/*`, so this works),
but `relay-server.js` is CommonJS. Options: (a) S10 moves server/ into the workspace as ESM (an
`apps/relay` or `packages/server`), importing `@w40k/net` directly — recommended; (b) until
then a dynamic `import()` from CJS. A production image either copies `web/packages/*` or bundles
(esbuild) the room host.

## 7. Dependencies / open items (not in @w40k/net)

1. Human decisions mid-action: the engine asks `ctx.decider` synchronously (AI path). For human
   seats a pending-decision state is needed (Godot: `secondary_requires_interaction`, window
   prompts → the UI answers with an action). Windows already work this way; secondary when-drawn
   interactions for humans need the same (Y1 missions / Y2 command).
2. Hidden information is not redacted: the whole state goes to both seats and spectators (as in
   Godot), including the secondary deck order. A per-seat redaction pass on snapshots/results
   would change the hash contract (clients hash what they hold) — needs a design (hash a
   redacted projection, or keep decks server-side only).
3. Engine writes outside the Tx (Room's `untracked` safety net): loadout memo in END_MOVEMENT,
   routed to Y4. Keep the net logging them.
4. Phase hooks for the timer: the Fight phase should expose `afkPlayer` / `timeoutAction`
   (Godot's 12.04 owed-fights / pile-in / consolidate rules) on its handler (Y6).
5. Optimistic prediction (UI), reconnect backoff, permessage-deflate for snapshots.

## 8. Test plan for the wiring

Done inside the package (no server/): `WsRoomHost` + `WsClientLink` over real sockets
(`test/ws-cf-opening.test.ts`), better-sqlite3 contract (`scripts/check-sqlite-driver.ts`). The
relay mounts `WsRoomHost`'s connection handling on its existing upgrade handler (path `/net/v1`)
through `host.handleConnection(ws)` (public; no change to the adapter needed).

- Socket e2e: start the relay on a random port, two `ws` NetClients + one spectator replay the
  cf_g01 opening (the same script as `room-cf-opening.test.ts`), every hash = recording.
- Restart: kill the server process mid-game, start it again on the same DB file, clients
  reconnect with `lastSeq` → catch-up, play on.
- Auth: wrong token, seat stealing with another X-Player-ID, spectator with no token.
- Timer: fake clock injected into the room host (`TurnTimer` clock option).
