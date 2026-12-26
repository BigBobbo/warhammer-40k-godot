# @w40k/net — multiplayer core (Phase 6, session Y1b)

Package: `web/packages/net` (pure TS, no I/O). Tests: `npm test -w @w40k/net`
(node:test), typecheck `tsc -p packages/net` (referenced from `web/tsconfig.json`).

## Godot → TS mapping

| Godot (40k/autoloads) | @w40k/net |
|---|---|
| `NetworkManager.submit_action` stamps `payload.rng_seed` if missing (ISS-015) | `Room` `rngSeeds: 'stamp'` → `godotHash([sessionSeed, ++counter]) & 0x7fffffff`, only when `action.rng_seed` absent |
| host `validate_action` layers 1 schema / 2 authority / 3 turn (exempt list + `phase.allows_cross_turn_action`) | `validate.ts validateSeatAction` (same TURN_EXEMPT_ACTIONS list, same reason strings: `Player ID mismatch`, `Not your turn`); layer 4 = phase `validate` inside the engine dispatch |
| `GameManager.apply_action` + `_broadcast_result` (diffs + `_state_hash`) | `Room.step` → `ResultMessage {seq, action, by, batches, hashes{state, extended}, phase, events}` |
| client `apply_result` + `compute_state_hash` compare → `desync_detected` | `NetClient.applyResult`: apply batches, compare both hashes, on mismatch record desync + send `resync` |
| `initial_state` / `loaded_state` on join | `snapshot {reason: join|rejoin|resync|restore}` |
| peer_disconnected grace period | `Room.disconnect` + `presence`; seat stays, rejoin by token |
| `action_rejected`, `log_note` | `rejected`, `log_note` |

Differences (deliberate): server-authoritative (no host peer); messages carry a
monotonic `seq` so a rejoining client gets `catch_up` (missed results) instead of a
full snapshot when its `lastSeq` is still in the kept log; two hashes (state +
extended, the engine's TS-only keys excluded) instead of one.

## Room lifecycle

- `Room.create(opts)` stores the room record + snapshot seq 0; `start()` runs
  `startPhase` as a system result (`START_GAME`).
- `connect(hello, sink)`: version / room / token checks → `catch_up` or `snapshot`, presence broadcast.
- `submit(seat, action)` → seat validation → `step`: clone, `localEffect`, dispatch; on
  throw or failure, state and seed counter are restored and the client gets `rejected`.
- Store: every result appended (with `roomState` = stamp counter + `ctx.seeds` snapshot);
  snapshot every `snapshotEvery` (50) results, results up to it trimmed.
- `Room.restore(store, room, ctxFor)` = latest snapshot + reapply the later results' batches
  (no re-dispatch, so no RNG/decider dependence) + seed counters restored.

## Things a caller must know

- `localEffect`: peer-local UI writes into hashed state (Godot's token loadout stamping,
  `applyTokenLoadoutStamping`) must run on the server AND every client before each action;
  both take a `localEffect` option. Without it hashes diverge from the recording.
- Untracked-write safety net: after dispatch the Room recomputes
  `beforeState + localEffect + batches` and diffs it against the real state; any difference is
  sent as an extra batch `source: 'untracked'` and logged (`logger.warn`, `room.untrackedLog`).
  **Engine defect found**: during END_MOVEMENT a rules query (special-weapon model ids)
  writes `units.*._loadout_version` / `_loadout_checked` memo fields in place, outside the Tx.
  The cf_g01 test pins that this is the ONLY untracked write; fix belongs to the loadout /
  targeting owner, then the safety net should stay silent.
- Persistence: `RoomStore` interface; `MemoryRoomStore` (JSON copies) and `SqliteRoomStore`
  (`src/sqlite-store.ts`, driver injected: node:sqlite `DatabaseSync` or better-sqlite3 —
  same sync API; `src/node-sqlite.ts` opens node:sqlite, kept out of the index; tables
  `net_rooms`, `net_snapshots` (latest `keepSnapshots`), `net_results`).
- Spectators (`spectators: {token?, max?}`): `watch` hello, same catch-up/snapshot rule,
  receive every broadcast, `resync` allowed, actions refused (`spectators cannot act`), no log notes.
- Room game over (`endGame(winner, reason)`): outside the engine (timeouts, concede), stored in
  the room bookkeeping and snapshots, sent as `game_over` and in later snapshots; actions refused.
- Turn timer / AFK (`src/turn-timer.ts`, Godot T5-MP8 / P2-42): pure policy over a Room with an
  injected clock (`tick()`); 90 s, deployment 120 s + 15 s/unit ≤ 300 s, warnings, waited-on
  player (window decider → phase hook `afkPlayer` → active), timeout → auto reserves
  (deployment) / decline window / END_<PHASE> / re-arm; 2 consecutive → `endGame(other,
  'turn_timeout')`. GODOT DEFECTS not copied (policy only): Godot's own auto action resets the
  consecutive count (option `resetCountOn: 'any-action'` keeps it); its warning loop
  re-announces larger thresholds.

- Transport: `src/ws-host.ts` (`WsRoomHost`, Node `ws` server: first frame hello/watch,
  close 4001 bad hello / 4002 replaced / 4003 unknown room, `dropSeat` for network failures;
  out of the index) and `src/ws-client.ts` (`WsClientLink`: a NetClient over the standard
  WebSocket API — browser or Node 22 global; `connect`/`reconnect`/`close`/`until`).
- SQLite drivers: node:sqlite (tests) and better-sqlite3 (server/'s; `node scripts/check-sqlite-driver.ts
  <path to better-sqlite3>` runs the same contract — passed with 11.x, no API drift).

- Human mid-action decisions (`src/decisions.ts`): every engine `decision_required` event
  (stratagem window, command / ability re-roll, overwatch, rapid ingress, secondary when-drawn
  choice, scoring prompts, ...) becomes a room DECISION `{id, kind, player (decides),
  actingPlayer (the action's player), data, responses}` sent to the deciding seat (`decision`),
  `waiting` to the other seat and spectators, `decision_closed` when the state says it is resolved
  (per-kind predicate: pending window id, `_awaiting_*` flags, pending_interaction; kinds without
  one close on a response / the seat's answer / a phase change). Answer: `decide {id, action}` —
  only the deciding seat, only a response type; the room sets `action.player` = actingPlayer
  (A Tempting Target / Marked for Death: the OPPONENT decides the DRAWER's RESOLVE_* action — the
  plain seat checks could not route that). Re-sent after (re)join, kept in the room bookkeeping
  across restore. Turn timer: the deciding seat is the one waited on; timeout = the kind's decline
  (Godot declines only windows). Real engine: cf_g01 with P2 human — the end-of-movement FIRE
  OVERWATCH window is answered over the protocol with Godot's choice and lands on the AI-decided
  state + extended hash (history order only differs).
- Presence on join: a joining seat / spectator is told which seats are already online.
- Browser e2e (`e2e/`, needs `@w40k/board`): two Chromium pages, BoardUI over `NetBoardSession`
  (adapter: previews on a local engine context, drops sent to the room, state = NetClient's,
  room refusals shown as the move result, no undo online); P1 drags on page 1 → page 2 shows it,
  hashes equal; page 2 out-of-turn move refused; page 2 drops mid-turn, P1 moves, page 2
  reconnects → catch-up → equal. Run in a workspace with `@w40k/board` (see `e2e/README.md`).

- Lockstep replica (`src/replica.ts`): a client-side engine for code that needs synchronous
  dispatch results (an AI driver's move chains, instant UI feedback). Own actions are dispatched
  locally and sent; other results are replayed in seq order; each is hash-checked against the
  room's. A refusal, an interleaved foreign result, a dirty local failure (the engine keeps
  mid-action writes on failure, as Godot) or an action lost in a reconnect makes it resync to the
  client's authoritative copy. **By design at a reconnect** (wave 12, AI4's g70 runs: "sent action(s)
  lost in the reconnect", "result N arrived while 1 of ours in flight" at a host restart): the AI
  seat's actions that never reached the room are dropped and the replica resyncs; the AI driver
  then evaluates the authoritative state again and decides anew (its old choice may no longer be
  legal). A `resyncs` count of 1–2 per host restart is expected; a resync without a reconnect, a
  refusal or a dirty failure is not. Needs Room option `shareRng` (snapshots/results carry the seed
  source: the engine's phase-transition rolls use the shared test-mode counter; trusted/test rooms
  only — it lets clients predict dice).
- Lost actions (NetClient `lostActions`, wave 12): the links send only while their socket is open,
  and an action sent just before the connection or the host drops never reaches the room (neither
  applied nor refused). A human client opts in (`'resend'`: the game app's guest, the net e2e human
  page): it keeps every action until the room answers it (results echo the submitter's `ref`; a
  rejoin snapshot lists the seat's applied refs in `applied`). After the reconnect's catch-up /
  snapshot an unanswered one is resent when no result but ours was applied since it was sent,
  else reported as a local `rejected` (LOST_ACTION_REASON) that the board shows as a refused action.
  Resending cannot double-apply: on one socket (and through the relay's one host socket) the old
  connection's frames reach the room before the new hello. AI seats keep it off (the replica resyncs
  and re-decides, above). Tests: `test/lost-actions.test.ts`.
- Out-of-turn answers: a seat may submit a response type of its OWN open decision out of turn
  (Godot's phase overrides of allows_cross_turn_action: Rapid Ingress, overwatch, heroic
  intervention ...), besides `decide`.
- PHASE 6 EXIT (`e2e/ai-game.ts`, scratch merge with AI4's driver + phase heads + board): two
  Chromium pages, each seat played by AI4's AiDriver in the browser over a Replica, the room in
  Node with SQLite; page 2 reloaded at seq 253 (rejoin by token), room host restarted from SQLite
  at seq 503; game end (R5, P1 wins, 809 results), final state + extended hash identical on both
  pages and the room, 0 desyncs. In-action choices (windows, when-drawn cards, saves) are made by
  AI deciders that run identically in the room and the replicas (AI seats in the engine): with
  human seats the engine still lacks human save allocation for Fire Overwatch
  (`UnportedRuleError` 2.13/2.4 in MovementPhase._resolve_snap_shooting_followup).
  Finding for AI4: the AI's engine ports query the LIVE state (loadout memos stamped in place,
  even with snapshotMode 'clone'), so a replica's own action can hash differently from the room's
  (the replica resyncs; Godot's AI reads create_snapshot()).

- Sync hashes (`syncHashes`, the protocol's): Godot's hashes minus the lazily-derived loadout
  memo (units `_loadout_version` / `_loadout_checked`, models `ranged_loadout` / `melee_loadout`):
  whichever query first needs a loadout writes them (Godot hashes them), e.g. get_available_actions
  on the acting player's page only. Parity hashes (`stateHashes`, `client.hashes()`,
  `replica.hash`) are unchanged for Godot comparisons.
- Turn-taking: every result / snapshot carries `waitingOn` (Room.waitingOn = open decision's seat >
  window decider > phase hook afkPlayer > active player; the turn timer uses the same). The AI
  e2e seats act only when it is them (2 s no-progress fallback, counted).
- Replica: a local refusal before the phase processed the action (invalid / no handler /
  unported) writes nothing → no resync; only a failure inside process does.
- Exit e2e after these (scratch: head + AI4 55293a3 + Z2 d5a351f): P1 0 resyncs; P2 3 = 1 action in
  flight lost in the host restart (by design) + 2 refusals of the AI's END_CONSOLIDATION sent for
  the other seat (AI4: per-seat drivers must not act for a seat they don't own).

- Decisions, round 3 (human-seat exit): `saves` (shooting / Fire Overwatch `saves_required`
  phase signals, fight decision_required; open while save batches are pending; timeout =
  ALLOCATE_SAVES); counter_offensive / epic_challenge / heroic_intervention / tank_shock /
  fight_selection / attack_assignment close with the engine's own flags (fight prompts also on
  their seat's answer: `closesOnAnswer`). A response type is refused from a seat that is not the
  open decision's decider; while an engine-backed decision of another seat is open, the room
  waits on it (other seats' actions refused); a kind without fixed responses is answered by any
  action of its seat (out of turn too).
- Seat checks beyond Godot: in FIGHT, steps of the active fighter (CONFIRM_AND_RESOLVE_ATTACKS,
  ROLL_DICE, CONTINUE_TO_WOUNDS / _SAVES, USE_FIGHT_REROLL) and actions naming a unit
  (ASSIGN_ATTACKS, SELECT_FIGHTER, PILE_IN, CONSOLIDATE, SKIP_UNIT, ...) only from that unit's
  owner when the owner is a HUMAN seat (AI seats keep Godot's behaviour: one AIPlayer acts for
  either). The staged steps (a TS addition) are allowed out of turn for the fighter's owner.
- Results carry `result` (the handler's result data minus changes: dice, log_text,
  attack_targets, save_data_list) for UIs. `concede` (client message) ends the game for the
  other seat. `KvRoomStore`: RoomStore over localStorage's API (a host page resumes its room).
- Host-authoritative over the existing relay (`src/relay.ts`, plan `.llm/net-relay-wiring.md`
  §1b): the host page runs the Room; the guest is a `RelayClientLink`.
- The game app (`apps/game`) uses all of it: hot-seat / vs AI rooms in the page, online
  host/guest over the relay.

## Tests

- `room-cf-opening.test.ts` (cf_g01 codex-free opening, ~40 s): two in-process clients play
  every action the engine dispatches when replaying the recording (recorded + inferred
  END_COMMAND/END_MOVEMENT); after each Godot step the room's state+extended hash equals the
  recording's, both clients equal the room; kill/rejoin (catch_up and snapshot paths), rejoin
  older than the kept log, corrupted client → desync → resync, server restart via
  `Room.restore` mid-game then continue to the end, seat checks, untracked-write pin.
- `room-policy.test.ts`: SQLite store contract = memory store, snapshot pruning, restart from a
  database file; spectators (off/token/cap, read-only, catch-up/snapshot/resync); turn timer
  (warnings, auto-end, game over + restore, count reset modes, window decline, phase hooks,
  deployment auto-reserves and timeout length).
- cf_g01 test also: a spectator equals the room at the end; the restart test runs on both stores
  (SQLite: file closed and reopened).
- `ws-cf-opening.test.ts`: real sockets on a random port — two players + a spectator play the
  cf_g01 opening hash-exact; the waiting player's socket is dropped (no handshake) and the active
  player closes theirs mid-turn, both reconnect with catch-up; a second tab replaces a seat (4002);
  bad token (4001) and unknown room refused.
- `room-decisions.test.ts`: routing, decide checks (seat, response type, spectators), Tempting
  Target (opponent decides), predicate-less kinds, rejoin + restore, timer; real cf_g01 overwatch.
- `relay-cf-opening.test.ts`: the legacy relay protocol (test/support/legacy-relay.ts, transcribed
  from relay-server.js; RELAY_URL for a real one): host-in-page Room + guest over relay frames,
  cf_g01 opening hash-exact through a guest drop and a host relay loss (new code, catch-up).
- e2e `human-game.ts`: the human-seat exit variant (see e2e/README.md).
- `room-unit.test.ts`: toy phase — rejection restores state + seeds, seed stamping, duplicate /
  gap handling, store snapshot/trim/restore.

## Not done

- Relay wiring in server/ (S10's area; the ws adapter is ready) — plan in `.llm/net-relay-wiring.md`; `InProcessLink` shows the shape (JSON wire).
- Optimistic client prediction (clients wait for the server result).
- drag_preview; hidden-information redaction (see relay plan §7).
- Cross-turn actions decided by a handler (Godot `allows_cross_turn_action`, e.g. reactive
  moves): honoured via `allowsCrossTurnAction` + optional duck-typed handler hook; no codex
  coverage beyond cf_g01 tested.
- Snapshot cost is a full `structuredClone` per action (fine for now).
