# @w40k/sim — what-if simulator

Plan: `.llm/web-migration-plan.md` §4 Phase 4.2. UI design (4.3): `.llm/whatif-ui-design.md`.

Seeded play-outs of an engine state, and comparison of options from one state with
**common random numbers**. Pure TypeScript over `@w40k/engine/core` (dispatch /
phase machine): no DOM (outside `src/browser*.ts`), no timers, no wall clock in results.

```ts
import { playOut, branch } from '@w40k/sim';
import { createNodePool } from '@w40k/sim/node';

const report = await branch(state, [
  { id: 'charge', label: 'Charge the Warboss', actions: [{ type: 'DECLARE_CHARGE', unit_id: 'U_A', target_unit_ids: ['U_B'] }] },
  { id: 'hold',   label: 'Stay back',         actions: [{ type: 'END_CHARGE' }] },
], { scenario: { id: 'w40k' }, policy: { 1: 'ai', 2: 'ai' }, n: 200, seeds: { base: 1 }, executor: createNodePool() });

report.options[1].view.win;               // { k, n, p, ci95 } from the choosing side
report.options[1].vsBaseline.vpMargin;    // paired (per-seed) difference vs the first option, with 95% CI
```

## Pieces

| File | What |
|---|---|
| `src/api.ts` | `playOut(state, opts)` → `PlayOutReport`; `branch(state, choices, opts)` → `BranchReport` (per option: summary, side view, paired diffs vs the baseline, optional raw results) |
| `src/run.ts` | `runPlayout`: copy root → optional `startPhase` → apply the choice's actions → policies play until `meta.game_ended` (or `untilRound` / `maxActions` / stuck / error) → metrics. Rejected actions are undone. Engine errors (`UnportedRuleError`, `AiNotPortedError`, …) end the play-out with `stop: 'error'` and are excluded from the outcome statistics (counted in `summary.errors`) |
| `src/seeds.ts` | Seed sets (`seedSet(base, n)`), `KeyedSeedSource` (the engine's `ctx.seeds` for a play-out), policy and AI streams |
| `src/policy.ts` | `Policy` interface; `randomPolicy`, `firstLegalPolicy`, `scriptedPolicy`, `byPhasePolicy`, `policyFromDriver` (AI4) |
| `src/scenario.ts` | `Scenario` (context factory, policies, legal actions, actor), `ScenarioRef` (JSON: registered `id` or `module` URL), `registerScenario` |
| `src/stats.ts` | `summarize` (win/draw Wilson CIs; VP, VP diff, kills, losses, models lost, rounds, actions as mean/sd/CI/p10/p50/p90/min/max), `sideView`, `paired` |
| `src/executor.ts`, `src/pool.ts` | `inProcessExecutor`, `createPool` (any endpoint), `planShards` |
| `src/node.ts`, `src/node-worker.ts` | `createNodePool({ size, setup })` over `worker_threads` |
| `src/browser.ts`, `src/browser-worker.ts` | `createBrowserPool({ createWorker })`, `startBrowserWorker()` (see the file header for the app wiring) |
| `src/game.ts` (`@w40k/sim/game`, browser-safe) + `src/game-node.ts` (`@w40k/sim/game-node`) | `createGameScenario({ data, ... })` on C1's `createEngineContext` (data injected: `loadEngineData(url)` in a browser, `createNodeGameScenario` / `nodeGameData()` in Node). Formerly `createGameScenario({ createPolicies, … })`: the engine context as the replayer builds it (`engineContextFor`: every registered phase handler, codex modules, mission hooks) with the sim seeds. `test/game-setup.test.ts` plays a recorded Godot game's initial state (cf_g01) through deployment and the first-turn roll-off with the ported setup AI (temporary adapter in `test/support/ai-setup-policy.ts`); it stops at COMMAND with `AiNotPortedError: _decide_command` (~170 ms per play-out) |
| `src/serialize.ts` | `serializeReport` / `parseReport` (format `w40k-sim/1`), `stripResults` |
| `src/testing/mini.ts` | A synthetic mini game on the real pipeline: the engine's setup handlers + COMMAND…SCORING stand-ins (move to objective/cover, shoot with keyed dice, score, 5 rounds, engine game end) |
| `scripts/bench.ts` | `npm run bench -w @w40k/sim -- --n 200 --options 3 --workers 0,1,2,4` |

## Luck vs decisions on recorded games

An option can replay a recorded turn with that game's own dice:
- **sim recordings**: `Choice.diceSeed`. Dice are keyed by position, so the recording's seed reproduces its rolls.
- **Godot recordings** (Node: `@w40k/sim/godot`):
  - `godotPoints(source)` lists the phase entries;
  - `godotRootAt(source, point, 'phase' | 'turn')` rebuilds Godot's state before the entry from the bundle's recorded writes (hash-checked), with its RNG counter, AI window-decision cursor and the recorded actions;
  - `godotTurnChoices(root)` gives "as played, its dice" (`Choice.diceCounter`: Godot's counter scheme) and "as played, fresh dice";
  - `godotRecordingScenario(source, root)` enters the phase as Godot did (`completeCurrentPhase`, Godot's token-loadout stamping, scripted window decisions).

`test/godot-turn.test.ts`: every segment the engine's own segment replay reproduces is also reproduced through the sim, with Godot's hash after every action. Today that is 30 segments, 22 of them rolling dice; the battle phases now replay too, since Y1 merged. The scenario enters a phase as the replayer does: its `segmentContext` and the unrecorded end action (`inferUnrecordedCompletion`). Fresh dice do not reproduce Godot. The continuation of a Godot turn (the play-outs after it) needs the battle phases and the AI driver.

## Policy mode and driver mode

- **Policy mode** (`createPolicies`): the sim asks the actor's `Policy` for one action at a time; a rejected action is undone.
- **Driver mode** (`drive(env)`): a driver that owns the loop and dispatch, as the AI4 `AiDriver` does (one step can submit a STAGE_MODEL_MOVE…CONFIRM chain, fallbacks, reactive answers). Every action goes through `env.dispatch` (keyed dice, counting, trace; rejections are not undone, as in Godot). At the horizon or the action budget `env.dispatch` throws a `StopSignal` that must propagate out of the driver. Same dice keys as policy mode (`test/drive.test.ts`: identical games).

## Randomness and common random numbers

Every draw in a play-out derives from the play-out seed and **where in the game** it
happens: dice = `hash([seed, 1, round, active player, phase, ordinal, draw])` (ordinal =
n-th dispatch at that round/player/phase, `-1` while a phase is entered). `branch` runs
every option with the same seeds, so options draw identical dice wherever they reach the
same position, even if one option rolled more dice earlier (a global counter would shift
every later roll). Paired differences per seed then cancel the shared luck: the
`vsBaseline` intervals are much tighter than comparing two independent summaries
(`test/branch.test.ts`). Not shared: positions only one option reaches, and a policy's
own sequential stream (AI noise, seeded per seat with `aiSeed(seed, player)`).
`payload.rng_seed` on an action pins its dice.

This replaces Godot's test-mode counter scheme (`rng/seeds.ts`) inside the simulator
only; the engine's replay of recorded Godot games is unaffected.

## Determinism

A play-out is a pure function of (scenario, root state, choice, seed, policy spec,
options). Results are stored by (option, seed index) and folded in index order, so a
report is byte-identical in-process, with 1 worker or with 16 (`test/pool.test.ts`; the
bench checks it on every run).

## Wiring the real game (when Y2-Y6 and AI4 land)

A `w40k` scenario factory (owner: SIM, after the merge) builds the context like the
replayer does (`src/replay/engine-context.ts`: registry with every phase handler, codex
hooks, data tables, `windowDecider` / `decider` from the AI) with the sim's
`KeyedSeedSource` as `ctx.seeds`, and policies from the AI4 driver through
`policyFromDriver` (one driver per seat per play-out, seeded with `streams.aiSeed(p)`).
The app worker registers it (`registerScenario('w40k', …)`). Until then the battle
phases have no handlers: a play-out from a COMMAND+ state stops with
`no handler` / `UnportedRuleError` errors and the summary reports them.

## Bench (container, 4 cores, mini game)

3 options × 200 play-outs from player 1's movement (random policy): 0.38 s in-process,
0.25 s with 2 workers; 3 × 2000: 3.2 s in-process, 1.25 s with 4 workers (4800
play-outs/s); reports identical across worker counts. This is the simulator's own
overhead on the real pipeline, not 40k rules or AI cost: the Phase 4 target (≥ 1 full
AI-vs-AI game per second per core) can only be measured once the battle phases and the
AI driver exist.
