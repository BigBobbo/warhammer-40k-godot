# AI parity plan: TS AI vs Godot (AI1b, Phase 4.1)

Three layers, cheapest first. Each layer catches what the one before cannot.

## 1. Decision parity (deterministic, per call). Running now.

| Oracle | Scope | Status (2026-12-22) |
|---|---|---|
| `test/shooting-oracle.test.ts` | every shooting decide / window call in 18 recorded games | 1630/1630 bit-exact |
| `test/exams.test.ts` (decisions) | every AI call in the phase of each of the 13 exams | 11 exact; sec02 3/4 (Z4 UNLEASH THE LIONS, engine); sc02 blocked (Ork movement-group AI, owner U) |
| other phase oracles (AI2–AI4) | movement / charge / fight / command | see those suites |

Godot's state and AI memory are restored at every call (`memory: 'row'`). A
divergence is therefore a single-call bug and never a cascade. `memory: 'segment'`
lets the TS memory evolve instead, to prove the memory updates as well.

## 2. Exam parity (deterministic, per phase). Partly running.

`test/exams.test.ts` (Node run): the TS driver plays the exam phase on the
engine from Godot's position. It is graded by the same assertions; the verdict and
every value must equal Godot's (`test/fixtures/godot-exam-results.json`).

- dp01 PASS (values 11/22/14 = Godot) and sc01 PASS: these are equal to Godot.
- The other 11 stop at the engine's missing `get_available_actions` (Y2 command,
  Y3 movement, Y4 shooting, Y5 charge). These rows turn on by themselves when the handlers land.
- Godot reference verdicts: PASS ch02 dp01 mv02 sc01 sec01 sec02 sh01 sh02; FAIL
  ch01 mv01 mv03 mv04 (mv01 fails in a plain Godot run too). sc02 has no
  Godot verdict because it exceeds the 120 s exam cap in this container. Re-run it
  on a faster host with `--trace-max-seconds` raised.

## 3. Statistical parity (stochastic, per game). Blocked on full games.

Bit-exact full games are not expected. Dice RNG streams diverge as soon as
any engine path draws in a different order. The parity check is therefore distributional.

**Prerequisite:** `bench-games.ts` completes games. Today every game stops at round 1:
`UnportedRuleError MissionManager.on_turn_start_11e` (Y1).

**Design**
- Matchups: the 20 bundle army/mission pairings (4 codex-free + 16 codex), both
  seat orders.
- Seeds: N = 200 per matchup per side (Godot side:
  `40k/tools/parity` headless AI-vs-AI runner with `--seed`; TS side:
  `bench-games.ts --seed-range`). A total of 8,000 games per side, which costs about 2.5 h on 1 core
  at the 1 game/s target. Split the Godot side over cores.
- Metrics per game: the winner, VP for each side (primary and secondary
  separately), units and models killed for each side, CP spent, stratagems used by
  id, the round of the first charge, and actions per phase.
- Tests:
  - Win %: two-proportion z-test per matchup. Pass if |Δ| < 5 pp, or if p > 0.01
    after Holm correction across matchups.
  - VP and kills: two-sample Kolmogorov–Smirnov per matchup, plus a mean
    difference with a 95 % bootstrap CI that must include 0. Alarm when |Δmean| > 1 VP or > 0.5 units.
  - Stratagem and action mix: χ² over the counts for each id or type. This catches a decider that
    never fires.
- Power: with N=200 a 5 pp win-rate shift is detectable at about 50 %. Raise N to 800 for
  matchups that are flagged before calling a regression.
- Triage: a flagged matchup goes back to layer 1. Record a Godot trace for one
  flagged seed (`export_ai_decision_trace.gd`) and run the trace oracle
  for the phase that the metrics point at.
- CI: a nightly job with N=50 checks for drift only. The full N runs before each release.

## Speed (target ≥ 1 full game / s / core)

The goal cannot be measured yet because no game completes. Partial numbers:
167 actions/s single core over 18 games. A full game has about 800–900 actions
(`cf_*` bundles), so that rate is about 0.2 game/s. Profile from `node --cpu-prof scripts/bench-games.ts`,
counting self time:

| % | Hot path | Lever |
|---|---|---|
| 23 + 8 GC | `driver/loop.ts:122 snapshot()`: `structuredClone` of the whole state on every action | Pass a frozen/read-only view, or clone only on a hand-off. The decision functions are pure, so they need no copy. This alone gives about 1.4×. |
| 6 | `loadBundle` (gunzip + JSON): benchmark set-up | Move it outside the timed region. |
| 4.5 + 3.5 + 2 + 2 | deployment placement: `positionCollidesWithDeployed`, `placement.ts`, oval rim and overlap | Use a spatial grid of deployed bases, and cache oval rims per base. |
| 3 | `codex/common.ts diffValues` | Diff the touched keys only. |

Profile again once the game runs past deployment. Shooting and movement
geometry are expected to dominate after that.
