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
