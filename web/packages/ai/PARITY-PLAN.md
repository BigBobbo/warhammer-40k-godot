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

## 3. Statistical parity (per game). DONE 2026-12-22: `.llm/ai-parity-report.md`

Result: the TS AI replays Godot's games exactly. 24 fresh-seed games (seeds 5001–5024 over the
24 batch configurations) + the 18 recorded bundles: 42/42 identical final state hash, VP,
winner and stratagem-window decisions (95% interval 91.6–100%). Run with
`scripts/parity-games.ts` / `scripts/parity-report.ts`. The original distributional design
below remains the plan for comparing future, intentionally different AI versions.

### Original design (distributional)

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

**Measured:** no game completes yet, so games/s/core cannot be measured. All 18 games stop in round 1.

Scratch merge of Y1 26e30120 + Y4 7cf21d0 + Y6 87ebf08 + AI4 d5f7da4 (2026-12-22): Y1 gets past
`on_turn_start_11e`, and the games then stop at:
- Y3 movement `get_available_actions`: 4 cf games;
- AI4 `_on_secondary_requires_interaction` (beacon / tempting target): 8 games;
- 3.3 Custodes UNLEASH THE LIONS `aiScore`: 3 games;
- 3.2 Ork army rules in-place write without `env.tx`: 3 games.

Partial numbers (`bench-games.ts --repeat=5`, single core): 213–218 actions/s before the
deployment-geometry work, 234–248 after, about +13%. A game has about 800–900 actions
(`cf_*` bundles), so that rate is ≈0.3 game/s. Profile from `node --cpu-prof scripts/bench-games.ts`:

| Hot path | Status |
|---|---|
| `driver/loop.ts:122 snapshot()`: `structuredClone` of the whole state on every action, 20–30 % + GC | AI4: pass a read-only view, clone on hand-off only |
| Deployment collisions: engine `validateModelPosition` → `shapesOverlapPx`, walls → `shapeHitsSegmentPx`; AI `resolveFormationCollisions` → `positionCollidesWithDeployed` | **Done** (bit-identical): a bounding-circle reject for shape pairs and segments, on board-sized coordinates only; an AI obstacle grid (`obstacleGrid`, fuzz-tested against the full scan). 12.2 % → 3.5 % for engine validation. |
| `setup/placement.ts terrainFeatures`: terrain re-converted on every wall check, ≈6 % | Open. Caching by array identity fails because every AI snapshot is a new clone, and validating the cache costs as much as the conversion. Fix together with the snapshot (one conversion per snapshot, held by the AI context). |
| `missions/control.ts checkAllObjectives` ≈5 % | Open (Y1) |
| `loadBundle` | Already outside the timed region: it only appears in whole-process profiles. |
