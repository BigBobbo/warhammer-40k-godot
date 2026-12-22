# @w40k/net browser e2e (two players over real sockets)

`board-net.ts` runs a `Room` for cf_g01 behind a `WsRoomHost` in Node and opens two Chromium
pages (`board-net/`), each `@w40k/board`'s `BoardUI` over a `NetBoardSession`
(`board-net/net-board-session.ts`: the board ↔ net adapter — previews run the engine locally,
drops are sent to the room, the state is the `NetClient`'s). It needs `@w40k/board` (Z2) in the
workspace, so it is outside this package's tsconfig and `npm test`:

```
node packages/net/e2e/board-net.ts [--out DIR]   # from web/, with @w40k/board present
```

Checks: both pages show the room's state (hash); P1 drags a legal move on page 1 with the mouse →
the room applies it → page 2 shows the unit moved, all hashes equal; page 2 moving P1's unit is
refused by the room (Not your turn); page 2 drops mid-turn, P1 moves again, page 2 reconnects →
catch-up → whole state equal, no desyncs. Screenshots: `web/test-results/net-board/` (git-ignored).

## Phase 6 exit: `ai-game.ts` (AI-driven full game in two browsers)

A `Room` for cf_g01 (codex-free root; SQLite store; shared test-mode seeds; AI seats whose in-action
deciders — AiWindowDecider / AiDecider — run identically in the room and every replica) behind a
`WsRoomHost`; two Chromium pages (`ai-game/page.ts`), each seat played by AI4's `AiDriver` in the
browser over a lockstep `Replica` (`ai-game/seat.ts`, `src/replica.ts`): its actions are dispatched
locally (the driver needs synchronous results) and sent through `NetClient`; the other seat's come
back as room results and are replayed through the driver. Mid-game page 2 is reloaded (rejoin by
token, snapshot) and later the room host is restarted from SQLite (both pages reconnect, catch-up).
Checks: game end; final state + extended hash equal on both pages and the room; 0 desyncs.
Needs AI4's driver (`@w40k/ai/driver/loop`) and `@w40k/board` in the workspace:

```
node packages/net/e2e/ai-game.ts [--out DIR]         # browsers
node packages/net/e2e/ai-game/node-run.ts            # the same flow with Node WebSocket clients
```

Notes: the page presses the roll-off button for its own seat (Godot's AI stands aside in roll-offs
when a human is seated; each page's driver only knows its seat). Replica resyncs (the room correcting
a page's speculative state) are counted, not failures: AI ports query the live state (loadout memos)
and the in-action deciders restart after a reload / restart.

Screenshots (committed, half size): `web/test-results/net/` — `exit-p{1,2}-3-final.png` (game over,
same hash on both pages), `exit-p{1,2}-2-host-down.png`, `exit-p2-1-before-reload.png`,
`board-net-*.png` (the two-page drag e2e).

## Human-seat exit variant: `human-game.ts`

The same room/host/SQLite setup from cf_g01's first Command phase, with **P2 a human seat**: page 1
is the AI seat (`ai-game/page.ts?human=2&started=1`: the room and its replica pause for P2's
choices), page 2 is `@w40k/board`'s BoardUI over a `NetBoardSession` and is played by Playwright
**clicking the board's own buttons** (room decisions — Roll saves, Counter-Offensive, Tempting
Target —, stratagem windows, phase buttons, unit actions, the fight panel). Page 2 is reloaded at
seq > 150, the room host restarted from SQLite at seq > 350. Checks: game end, final hashes equal on
both pages and the room, 0 desyncs, every human action a click (0 assisted).

Last run, **with no patches** (scratch merge of this branch 38f0f4e7e + Z2 290e43b28 + Y4 3e99ecfea +
AI4 heads, 2026-12-22): **10/10 PASS** — round 5, winner P1, 405 results, 133 clicks (75 phase, 31 room
decisions, 4 windows, 13 unit, 10 fight), 0 assisted, page 2 reloaded at seq 151, host restarted from
SQLite at seq 351, 0 desyncs, 0 resyncs. The five scratch patches the first run needed (overwatch
saves, single-weapon miss confirmation, fight-panel targets, Counter-Offensive and Tempting Target
answers) and the later seat-filter gaps (reactive Smokescreen answers; the staged reveal's
defender, read from the assignment's `target`; the active fighter's steps to its owner) all landed
with their owners (Y4, Z2).

Screenshots: `web/test-results/net/human-p{1,2}-*.png` (gitignored run output, not committed).
