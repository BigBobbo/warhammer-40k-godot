# Phase 6 exit evidence: a full ONLINE Custodes vs Orks game (session Z3)

Two browsers play a full game to game over through the real relay (`server/relay-server.js`, started by
`web/tools/e2e/harness.mjs` `startRelay()`). P1 hosts on a desktop (cloud Custodes army from the Army
Builder); P2 joins from the invite on an iPhone 13 context (tutorial Orks). Driver:
`web/apps/game/e2e/z3-full-online.ts` (derived from Z4's `apps/builder/e2e/e2e-custodes-codex-game.ts`
@ d21164152; the device whose screen says "your move" acts).

| SEED | R1 | R2 | R3 | R4 | R5 (final) | checks | room steps at game over | hash at game over (both screens) | desyncs | page errors |
|---|---|---|---|---|---|---|---|---|---|---|
| 23 | 5-5 | 16-5 | 19-5 | 27-5 | **35-5** P1 | 28/28 | #379 | 3848945239 | 0 | 0 |
| 24 (`DEPLOY=second`) | 4-5 | 7-5 | 15-5 | 23-5 | **41-5** P1 | 28/28 | #443 | 225035391 | 0 | 0 |

Both online runs equal, round by round, the hot-seat run of the same seed and choices with the room
judging as networked (`MODE=hotseat NETWORKED=1`; `COMPARE` check PASS). The baseline is networked
hot seat, not plain hot seat, because Godot never offers the Custodes "start/end of any phase"
windows online (GODOT DEFECT Z3-4, `.llm/godot-defects-copied.md`), so plain hot seat makes
different choices by design.

Kill / restart (each checked before and after: both screens at the same room seq and `#state-hash`, phone desyncs 0):

| | SEED 23 | SEED 24 |
|---|---|---|
| R2 Movement: P2's phone browser closed → host disconnect dialog → invite reopened in a new phone browser | #103 / 2034987681 | #102 / 3335611287 |
| R3 Movement: host browser closed (storage kept) → phone "host left" → host Resume from the menu (new code) → phone "Join again" + new invite | #202 / 3890774361 | #215 / 1379443161 |

## Files

- `seed23-game-over-host.png`, `seed23-game-over-phone.png`, `seed24-game-over-host.png`, `seed24-game-over-phone.png`: final state on both browsers (Victory / Defeat).
- `seed23-k1-R2-host-disconnect-dialog.png`: host while P2's phone is gone.
- `seed23-k2-R2-phone-rejoined.png`, `seed24-k2-R2-phone-rejoined.png`: the phone back in the game after the kill.
- `seed23-k5-R3-phone-join-new-invite.png`, `seed24-k5-R3-phone-join-new-invite.png`: the phone rejoined the restarted host.
- `seed23-journal.json`, `seed24-journal.json`: per-round VP, final VP, stratagem uses.

## Commands (from `web/`, relay started by the script)

```bash
# networked hot-seat baseline
MODE=hotseat NETWORKED=1 SEED=23 SHOT_DIR=/tmp/hsn23 npm run test:e2e:z3-full-online -w apps/game
MODE=hotseat NETWORKED=1 SEED=24 DEPLOY=second SHOT_DIR=/tmp/hsn24 npm run test:e2e:z3-full-online -w apps/game
# online (P2 on a phone), compared with the baseline
SEED=23 COMPARE=/tmp/hsn23/journal.json SHOT_DIR=/tmp/on23 npm run test:e2e:z3-full-online -w apps/game
SEED=24 DEPLOY=second COMPARE=/tmp/hsn24/journal.json SHOT_DIR=/tmp/on24 npm run test:e2e:z3-full-online -w apps/game
```

## Tree used (throwaway merge, HEAD bb1689015)

`claude/w40k-z3b-space-wolves` 43bdf07c7 + epic-bell cp13 ce41d8c19 + Y1 31f80fafe + Z2 3ffd997d +
Y3 d3a13459b + Y5 add775638 + Z4 d21164152 + Z1 200b1f2b8 (the game app's cloud-army refresh,
`#btn-refresh-cloud`, is only on Z1). Run on 2026-12-23. Still to do: re-run on the plain wave-10
checkpoint with no extra merges.
