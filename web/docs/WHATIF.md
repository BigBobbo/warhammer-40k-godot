# What-if simulator

Answers "what happens if I do X instead of Y here?" by playing the game out
many times from a position, once per option, with the same dice for every
option (common random numbers), and comparing the outcomes.

- `@w40k/sim` (`web/packages/sim`): the engine side — play-outs, branches,
  seeds, statistics, executors. Docs: `packages/sim/README.md`,
  `packages/sim/perf/README.md`.
- `@w40k/whatif` (`web/packages/whatif`): the UI panel (controller, render,
  session, adapters for saves / calc tables / replay bundles). Docs:
  `packages/whatif/README.md`; design: `.llm/whatif-ui-design.md`.

SIM owns both packages (branch `claude/w40k-sim`). This page matches SIM's
head `cb59789eb` (the default horizon landed in `167d2e42b`); it reaches this
branch through the merge train.

## 1. Set up a position

A root is an engine state (see [ARCHITECTURE.md](ARCHITECTURE.md)). Sources:

| From | API (`@w40k/whatif`) |
|---|---|
| A `.w40ksave` or exported state file | `loadRootFile(bytes, gunzip?, { layouts })` → `LoadedRoot` (`kind: 'save' \| 'state'`); `loadStartFile(bytes, name, { gunzip?, calcDeps? })` also takes calc tables and replay bundles |
| A live state | `stateSource(id, label, state, startPhase = false)` |
| The Combat Calc table | `calcTableToState(table, deps)`, `calcTableSource(id, label, table, deps)` |
| A sim-played game | `recordGame(scenario, start, seed, policy, { startPhase?, untilRound? })` then `recordedSource(id, label, scenario, game, keepPhases?)` |
| A Godot replay bundle | browser: `isReplayBundle`, `bundleTimeline(b)`, `bundleStateAt(b, index)`, `bundleSource(id, label, b)`; Node (`@w40k/sim/godot`): `godotPoints`, `godotRootAt(source, point, 'phase' \| 'turn')`, `godotTurnChoices`, `godotRecordingScenario` |

## 2. Run options

```ts
import { branch, playOut } from '@w40k/sim';
const report = await branch(root, choices, { scenario, policy, seeds, n, executor, untilRound });
```

- A `Choice` is `{ id, label?, actions: Action[], diceSeed?, diceCounter? }`:
  the actions are dispatched first, then the play-out continues under the
  policy. The UI's baseline is `{ id: 'ai', label: 'Let the AI play', actions: [] }`.
- `BranchOptions`: `scenario` (or a `ScenarioRef { id, options }` for workers),
  `policy` (random-legal or the ported AI), `seeds`, `n`, `executor`,
  `progress`, `onPartial`, `keepResults`, `perspective`, `baseline` (default:
  the first option), `untilRound`, `maxActions` (20000), `maxRejections` (3),
  `startPhase`, `trace`, `hash`.
- `playOut(state, options)` runs one option without comparison.

The UI mounts with `mount(el, { scenario, scenarioRef, sources, createExecutor,
policies, storage, onPlayBranch, defaultN, defaultHorizon, calcDeps, now })`; the standalone
demo runs with `npm run dev -w @w40k/whatif` (`?scenario=40k`,
`?scenario=40k&ai`). The board shows the panel over a live game
(`packages/board`).

## 3. Horizon

- **Default (user decision): the end of the start's battle round.**
  `DEFAULT_HORIZON = 1` (`packages/whatif/src/session.ts`, exported from
  `@w40k/whatif`); `effectiveHorizon(untilRound, startRound)`
  (`src/render.ts`) raises a value below the start's round to that round, so
  from a round-3 position the default stops after round 3.
- Engine side: `untilRound?: number` on `branch` / `playOut`; a play-out stops
  once `meta.battle_round > untilRound` (stop reason `horizon`; the VP leader
  is the winner). Unset = to the end of the game (stop `game_end`).
- UI: the Run row's `#whatif-horizon` select, "Round N (fastest)" first (the
  default) up to "Full game (slowest)". `mount(el, { defaultHorizon })` sets
  a session's starting value (`null` = full game); a saved session keeps its
  own `run.untilRound`.
- Estimate before Run: after a compare run, `#whatif-estimate` shows "this
  run ≈ N s". Picking another horizon scales it by the battle rounds covered
  from the start's round and marks it "(estimated from the last run …)"
  (`data-scaled="1"`).
- Same seeds give the same table at a given horizon; a longer horizon is a
  different (longer) play-out, not a different sample.

## 4. Workers

- Default executor: in-process (`inProcessExecutor()`).
- Node: `createNodePool({ size, chunk, setup })` (`@w40k/sim/node`), `size`
  defaults to `availableParallelism()`.
- Browser: `createBrowserPool({ size, createWorker })` (`@w40k/sim/browser`,
  workers call `startBrowserWorker()`), `size` defaults to
  `hardwareConcurrency - 1` (at least 1).
- A report is byte-identical in-process and with any worker count (results
  are folded in index order; `packages/sim/test/pool.test.ts`).

## 5. Seeds and reproducibility

- `seeds`: `number[]` or `{ base, n? }` (default `{ base: 0 }`); the UI derives
  the base from the root's state hash.
- One seed per play-out. Dice are keyed by game position (seed, round,
  player, phase, ordinal, draw), so the same play-out index rolls the same dice
  in every option until the options diverge. Policy and AI noise use their own
  streams (`aiSeed(seed, player)`).
- `payload.rng_seed` pins an action's dice; `diceCounter` replays Godot's
  counter-scheme dice for a recorded turn.

## 6. Output

`BranchReport` (`format: 'w40k-sim/1'`, `kind: 'branch'`): `meta` (scenario,
policy, seeds, options, root hash, perspective, baseline) and per option an
`OptionReport` with a `Summary` — `n`, `valid`, `stops`, `errors`, `win { p1,
p2, draw }` (Wilson intervals), `vp`, `vpDiff`, `kills`, `losses`,
`modelsLost`, `pointsLost`, `rounds`, `actions` (each a distribution: mean, sd,
CI, p10 / p50 / p90, min, max) — a `SideView` for the perspective player and,
against the baseline, paired differences (`win`, `score`, `vpMargin`, `kills`,
`losses`, `pointsMargin`, ...). `serializeReport` / `parseReport` /
`stripResults` handle files; the UI's `adaptReport(report, root)` builds the
table (a difference is shown only when its 95% interval excludes 0) and
`luckSummary` the verdict (dice, decisions, both, close).

## 7. Commands

Run from `web/`:

| Command | What it does |
|---|---|
| `npm run bench -w @w40k/sim -- --n 20 --options 3 --workers 0,2` | Simulator overhead on the synthetic mini game; every worker count must give an identical report |
| `node packages/whatif/scripts/exit-harness.ts --n 12 --policy ai --workers 2 --node --out <dir>` | 3 options × N play-outs from the Combat Calc fixture roots, in Node workers; throughput and stop table. `--horizon default\|full\|N` (default: the end of the root's round; `--until-round N` is the old spelling of `N`) |
| `node packages/whatif/scripts/bench-game.ts --root orks-vs-custodes --save <file>` / `--check <file>` | Full seeded games; determinism gate for engine / AI changes |
| `npm run test -w @w40k/sim`, `npm run test -w @w40k/whatif` | Unit suites |
| `npm run test:e2e -w @w40k/whatif`, `npm run test:e2e:ai -w @w40k/whatif -- --n 10 --workers 2` | Browser e2e of the panel (screenshots in `web/test-results/whatif/`). The AI e2e checks the default horizon is "Round N (fastest)", accepts `--horizon default\|full\|N`, and checks the scaled estimate |
