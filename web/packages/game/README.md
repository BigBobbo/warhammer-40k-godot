# @w40k/game — the game app shell

Lives under `packages/` until the app move lands `web/apps/` (then: `apps/game`, served at `/game/`).

| Screen | What |
|---|---|
| Main menu | version badge + What's New (newest releases of `40k/data/version_history.json`, unseen ones highlighted, "Got it" remembered), New game, Join, Settings, Resume list, Install (PWA) |
| New game | mode (hot-seat / vs AI / host online), armies (`40k/armies/*.json`), dispositions, terrain layout, deployment, seed → `@w40k/board/setup.buildNewGame` (the engine's `initializeMission`) |
| Game | `@w40k/board` BoardUI inside the `@w40k/ui-kit` HUD; top bar: seat, round/phase, whose move, turn-timer HUD, presence, Surrender; overlays: hot-seat handoff, P2-41 disconnect dialog (60 s grace, save / claim victory / wait), surrender confirmation, game over, the host's invite panel |
| Join | invite link `…/game/#join=CODE.room.key` (also opened directly; a same-page hash change works) |
| Settings | name, turn timer, hot-seat cover, relay URL, sync details |

Every mode runs a `@w40k/net` Room in the page (`src/core/online.ts`): hot-seat = two local seats,
vs AI = a local seat + `src/ui/ai-seat.ts` (AI4's driver over a lockstep replica), host = the Room
+ `RelayRoomHost` over the existing relay (`server/relay-server.js`, no server change), join =
`RelayClientLink`. Rooms are kept in localStorage (`KvRoomStore`): a reload resumes the game.

- `npm test` — core (settings, What's New, lobby, HUD models, online/local games incl. a host reload).
- `npm run typecheck` — core; `npm run typecheck:app` — UI (needs `@w40k/board`, `@w40k/ui-kit`, `@w40k/ai`).
- `node e2e/run.ts` (from `web/`) — production build + Chromium desktop and iPhone 13: menu, settings,
  hot-seat with handoff / resume / surrender, vs AI, host + phone guest over a relay (timer, disconnect
  dialog, reconnect, surrender), PWA manifest / service worker / offline. Screenshots: `web/test-results/game/`.
- Build: `npx vite build -c packages/game/vite.config.mjs` (workspace app preset: version plugin, `sw.js`).

Not ported: "Continue in single-player" after a disconnect (the room would need an AI seat for the
opponent; the button is shown disabled).
