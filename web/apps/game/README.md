# @w40k/game — the game app shell

Served at `/game/` (`web/apps/game`).

| Screen | What |
|---|---|
| Main menu | version badge + What's New (newest releases of `40k/data/version_history.json`, unseen ones highlighted, "Got it" remembered), New game, Join, Settings, Resume list, Install (PWA) |
| New game | mode (hot-seat / vs AI / host online), armies (`40k/armies/*.json`), dispositions, terrain layout, deployment, seed → `@w40k/board/setup.buildNewGame` (the engine's `initializeMission`) |
| Game | `@w40k/board` BoardUI inside the `@w40k/ui-kit` HUD; top bar: seat, round/phase, whose move, turn-timer HUD, presence, Surrender; overlays: hot-seat handoff, P2-41 disconnect dialog (60 s grace, save / claim victory / wait), surrender confirmation, game over, the host's invite panel |
| Join | invite link `…/game/#join=CODE.room.key` (also opened directly; a same-page hash change works) |
| Settings | name, turn timer, hot-seat cover, relay URL, sync details |
| Replays | Godot MainMenu's replay browser + ReplayManager + ReplayUI: every game played here is recorded (`src/core/replay.ts` ReplayRecorder over the seat's result stream, IndexedDB `ui/replay-store.ts`, newest 5 kept); Watch plays it on the game's own board read-only (`ui/replay-viewer.ts`: step / play / speed / jump / timeline, Godot's keys); a recording file (.json / .json.gz parity bundle, or an exported replay) plays the same way |

Every mode runs a `@w40k/net` Room in the page (`src/core/online.ts`): hot-seat = two local seats,
vs AI = a local seat + `src/ui/ai-seat.ts` (AI4's driver over a lockstep replica), host = the Room
+ `RelayRoomHost` over the existing relay (`server/relay-server.js`, no server change), join =
`RelayClientLink`. Rooms are kept in localStorage (`KvRoomStore`): a reload resumes the game.

- `npm test` — core (settings, What's New, lobby, HUD models, online/local games incl. a host reload).
- `npm run typecheck` (also part of `tsc -b` at web/) — core, UI, tests, e2e.
- `node e2e/continue-replay.ts` (`npm run test:e2e:continue-replay -w apps/game`) — Continue in single-player keeps the recording: after the host continues vs AI, Replays holds one recording of the room from seq 0 to the continued room's last result, no gap, and its last step hashes as the room.
- `node e2e/replays.ts` (from `web/`, `npm run test:e2e:replays -w apps/game`) — Replays: record a hot-seat game, list, watch with every control (desktop + iPhone 13), the last step hashes as the room; a parity bundle file plays to Godot's final hash. `App.watchReplay(r, { onExit })` (the Battle Simulator's "Watch game k") plays a handed-in StoredReplay without storing it.
- `node e2e/run.ts` (from `web/`) — production build + Chromium desktop and iPhone 13: menu, settings,
  hot-seat with handoff / resume / surrender, vs AI, host + phone guest over a relay (timer, disconnect
  dialog, reconnect, surrender), PWA manifest / service worker / offline. Screenshots: `web/test-results/game/`.
- Build: `npx vite build -c apps/game/vite.config.mjs` (workspace app preset: version plugin, `sw.js`).

Not ported: "Continue in single-player" after a disconnect (the room would need an AI seat for the
opponent; the button is shown disabled).
