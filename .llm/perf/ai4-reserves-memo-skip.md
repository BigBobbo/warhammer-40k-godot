# AI4: reserves "no legal placement" verdict memo — measured, skipped (2026-12-23)

Lever (coordinator, paired with AI3): remember an empty `decideReservesArrival` verdict ({}) and
replay it, with its side effects, when the same decision repeats within a play-out.

## Setup
SIM's mid-game what-if, g20 (`g20_ovc_purge_the_foe_vs_reconnaissance_3_4020`) at R2 · P1 · MOVEMENT
(action 214), horizon round 2, baseline option, 12 seeds (4020 + 7919k), single core, in process
(a `midgame-prof.ts` equivalent).

## Numbers
| tree | ms / play-out | decideReservesArrival | calls / 12 play-outs | empty | key repeats |
|---|---|---|---|---|---|
| AI4 c0e928677 (pre AI3 hoists) | ~1500 | 35.9% | — | — | — |
| AI3 a667c0ddd | 835 | 11.0% (1546 ms / 12) | 192 | 144 (all: Warbikers C/D, 1126 ms) | 92 (52 distinct, key = player + actions + snapshot JSON, measured after the call) |
| AI4 42d2dbe50 + AI3 5809527ed merged, memo built | — | — | 192 | 144 | **0** (key built before the call) |

- Key cost: `JSON.stringify(snapshot)` 1.3 ms (≈186 KB), `memoryToJSON` 1.05 ms per call.
- On the merged tree every pre-call key was distinct: between two empty decisions the state always
  changes somewhere the verdict does not obviously read: `phase_log` grows, and the movement phase
  internals change (`_ork11e_pending_move_changes`, `_window_resume_ctx`, `_ork11e_eem_pending`,
  `dice_log`, `_deferred_objective_check`) together with unit model positions.
- With the memo on: 0 hits, +1.8 ms key per call → `decideReservesArrival` 1938 ms vs 1414 ms off
  (CPU profile, 12 play-outs). Outcome fingerprint unchanged; `W40K_RESERVES_MEMO_CHECK=1` (run
  both paths on every would-be hit) passed, vacuously.

## Why skipped
An exact key needs the whole snapshot (AI3's certification covers memory: config params, per-round
awareness objects by identity, rolloutOverrides; not a reduced snapshot). On the current tree that
key never repeats. A reduced key (units + players + board, phase_log / phase_state left out)
would need a fresh read-set certification of everything under `decideReservesArrivalIn`; the
upside is at most the ~1126 ms / 12 play-outs (≈9%) the empty verdicts cost, minus the key cost.
Not pursued.

## AI3's certification (for whoever retries it)
Reads under `decideReservesArrival(In)` on 8f9653ea2 / f8edc4704 (AI3):
- config params (constant per game);
- `caches.primaryAwarenessP1/P2` and `caches.secondaryAwarenessP1/P2` (rebuilt once per round, replaced, never mutated);
- `config.rolloutOverrides` (read + write: `takeRolloutOverride`);
- writes: thinking steps, `recordChoice` (decision records + `paramReads`), `persist.lastVpStakesLine`, log / debug lines;
- no AI RNG.

The built module (not committed) is kept at
`/tmp/claude-0/s/298238112677/scratchpad/reserves-memo.ts.final` in the AI4 session only. Its
design: WeakMap per AiMemory, empty verdicts only, side effects captured and replayed per sink,
check mode with a whole-memory diff.
