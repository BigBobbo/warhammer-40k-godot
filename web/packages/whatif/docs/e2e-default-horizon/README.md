# What-if default horizon: the end of the start's round (Phase 4 exit)

User decision (2026-12-23): by default each play-out stops at the end of battle round 1. A start in a
later round stops at the end of its own round (`effectiveHorizon`). Longer runs are a setting:
- the Run row's Horizon (`Round N (fastest)` … `Full game (slowest)`);
- `MountOptions.defaultHorizon` (a number, or `null` for the full game);
- `DEFAULT_HORIZON = 1`, exported from `@w40k/whatif`.

The seeds work as before, so the same seed base gives the same table. Each e2e-midgame run checks this
with a second run.

## Phase 4 exit: 3 options × 200 AI play-outs, W=4, default horizon (cp13 merge, 4-core VM)

| root | start | horizon | Node (exit-harness) | browser (what-if page, e2e-ai) |
|---|---|---|---|---|
| orks-vs-custodes | R1 · P1 · COMMAND | end of round 1 | 39.7 s | 30.6 s |
| ironhands-vs-wolves | R2 · P2 · COMMAND | end of round 2 | 38.2 s | 33.4 s |
| g20 mid-game (extra) | R2 · P1 · MOVEMENT | end of round 2 | — | 122.0 s (rerun identical) |

The runs did not all build the same options:
- Node `exit-harness.ts --policy ai`: the exit roots' options, built on the legal-actions scenario.
- Browser `e2e-ai.ts`: the page's options (AI baseline, straight to movement, a 4" board move). The
  harness's browser runner supports only `--policy legal`.

Every play-out was valid: 1800/1800 in Node and 1200/1200 in the browser, with no stops.

Files:
- `exit-node-report.md`
- `*.png` (the comparison tables)
- `*.summary.json`

Commands:

    node scripts/exit-harness.ts --n 200 --policy ai --workers 4 --node            # --horizon default|full|N
    node scripts/e2e-ai.ts --n 200 --workers 4 --source calc-live-<root>           # --horizon default|full|N
    node scripts/e2e-midgame.ts --n 200 --workers 4

## Fixes found on the way

- **AI options vs entry windows.** In the AI play-outs, `installAi` answered a stratagem window at phase entry before an
  option's own answer, so the ironhands root refused every user option ("No stratagem window is
  waiting"). Options are built with both seats human. `Scenario.holdAi` now keeps the AI seats human
  while the run enters the phase and applies the option's actions, and the AI plays on after that. The
  baseline (no option) is unchanged. The exit harness now builds options on the legal scenario, as the
  page does.
- **Board.** An attached character is no longer pickable: it moves with its bodyguard.

## Tracked root g20-reserves, and the estimate before Run (2026-12-23, later)

- **Tracked root.** The exit harness now also runs `g20-reserves`: the g20 recording at R2 · P1 ·
  Movement, with 6 Ork units in reserves (see `sim/perf/g20-cost.md`).
  - Options: baseline, End movement now, and one unit remaining stationary.
  - Its play-outs start mid-phase, without entering the phase.
  - Its time is reported but is not a gate. `--no-tracked` leaves it out; `--root g20-reserves` runs
    it alone.
  - Node, n=200, W=4, default horizon (end of R2): 156.2 s. In the same run the gated roots took
    38.6 s (orks) and 38.0 s (ironhands). Report: `exit-node-report-tracked.md`.
- **Estimate before Run.** After a run, choosing another horizon shows "this run ≈ N s (estimated from
  the last run to round R)". The time is scaled by the number of battle rounds each horizon covers from
  the start's round, with the full game counted as up to round 5. `estimate-before-run.png`: a run to
  round 1 at 9 s, then Round 3 chosen, gives ≈ 26 s. e2e-ai.ts checks this.
