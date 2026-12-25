# Online host restart during the opponent's open decision (Z3 z3-full-online SEED 24)

Fix commit 0f359db5e (game app: an offline opponent decides nothing). Reproduction: Z3's driver
`apps/game/e2e/z3-full-online.ts` at 1f9cf6311 (claude/w40k-z3b-space-wolves), `SEED=24`, on epic-bell a7d4ea926 + the fix.

- R3, P2 (Orks, phone) active with its `movement_phase_start` stratagem window open ("Waiting for Player 2 to decide on a
  stratagem"); the host browser closes; the phone shows "host left — waiting for a new code" (k3-R3-phone-host-left).
- The host reopens and resumes the room: the board shows the lobby panel "Waiting for your opponent — Code NVK-X4H ·
  invite link" (k4-R3-host-resumed-lobby), not MA-42's "Waiting for opponent's stratagem decision…". P2 joins with the
  new invite; both screens at #939 hash 1989905490, 0 desyncs (seed24-run-excerpt.txt).
- Before the fix (Z3's run, .llm/evidence/z3-full-online-wave10/ on 1f9cf6311): the blocker, no lobby panel, deadlock.
- The run went on to R4 and stopped there on a driver step (P1's staged charge after Snap to Contact: "Finish the charge
  move first", a locator timeout) — unrelated to this fix; reported to Z3.
- MA-42 still blocks while a CONNECTED opponent decides: apps/game/e2e/opponent-deciding.ts 6/6 (VITE_W40K_TEST_HOOK=1).
