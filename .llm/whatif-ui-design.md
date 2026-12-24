# What-if UI (plan §4 Phase 4.3): design

Status: first cut built as `web/packages/whatif` (`@w40k/whatif`, see its README for what is and is not done); e2e on the mini scenario. Owner of the engine-side pieces: SIM (`web/packages/sim`). Owner of the UI: the
calc app (today `server/public/calc/`, moving to `web/apps/calc/` in the Phase 0 app move; this
document was written read-only against `server/public/calc` at 40471772..f081cf74).

Plan reference: `.llm/web-migration-plan.md` §4 Phase 4 items 3–4. **Exit:** from a mid-game state the
user enters, the app compares at least 3 options × 200 play-outs each in under a minute on a laptop,
with results reproducible by seed; e2e plus screenshot.

**Exit MET (user decision, 2026-12-23) on the two defined roots.** The roots are the calc live tables
Orks vs Custodes and Iron Hands vs Space Wolves, run at the default horizon (end of the start's round),
3 × 200 AI play-outs at W=4:
- browser 30.6 / 33.4 s, Node 39.7 / 38.2 s;
- reproducible, with an e2e and screenshots.

g20-reserves (the mid-game recording with reserves pending) is tracked, not gated. In the browser it took
89 / 76 s on perf tree 9.4 and 129 / 118 s on cp15. Per-checkpoint numbers are in
`web/packages/sim/perf/g20-by-checkpoint.md`. The plan's Phase 4 status has the details.

## 0. Summary

A "What if…" panel in the calc. The user picks a state and a moment, lists 2–6 options as engine
actions, and presses Run. `@w40k/sim` `branch()` runs N play-outs per option in a Web Worker pool, with
the same seeds for every option (common random numbers). The results go into the views the calc
already has: the branch table, the risk line, the range charts and luck vs decisions. Each option then
offers "Play this branch myself", which opens the state after that option in the game app.

Two rules:
1. **Reuse the calc's views; do not build new ones.** The sim report is mapped onto the calc's existing
   view models (`branchMetrics`-shaped stats, `treeRows`-shaped rows, `luckSummary` input) by one pure
   adapter module.
2. **Exact play-out replaces the abstract forecast only where an engine state exists** (plan §4.4).
   `forecast.mjs` stays as the instant estimate. It is shown first; the exact result replaces it when
   the play-outs finish, marked "exact · 200 play-outs".

## 1. What exists and is reused

| Calc piece (server/public/calc) | What it does today | What-if use |
|---|---|---|
| `boardview.mjs` `treeMapData()` :2701, `treeStatsHtml(d)` :2739 → `table.dist.tm-stats#board-tree-stats` (Path · Win · VP ± · You lose · They lose; small `.d.up/.d.down` differences from a reference row) | Branch table of board-plan variants; stats from `forecast.branchMetrics(res, me)` (forecast.mjs:1152) | **The comparison table.** One row per option. The difference figures come from the sim's paired `vsBaseline` instead of a plain subtraction |
| `#board-tree-risk` line (boardview.mjs:2765-2768): points lost p10–p90, "Most likely destroyed" top 3 at ≥5% from `unitsMe` / `unitsThem` | Risk summary of the current path | **Kills / losses.** Fed by `summary.pointsLost`, `summary.unitLoss` |
| `reviewStatsHtml(d, info)` :2908, "⑂ What if… (Turn N)" (`board-review-branch`, boardview.mjs:4511 / handler :6704) | Alternatives during a game review | **Entry point B**: a reviewed game's turn as the what-if root |
| `luckHtml(info)` :2811 + `review.mjs` `luckSummary()` :502 (dice = A[n]−B[n]; decisions = best tested alternative − played; thresholds `LUCK_NOISE` …) | Luck vs decisions of a reviewed game, from ~15 abstract forecasts × 1500 trials | **Luck vs decisions, exact.** Section 6 |
| `missionview.mjs` `rangeChart(r, me)` :1590 (p10–p90 bar + median dot), app.js `chartSvg` / `chartData` (distribution bars, `.chart .bar`) | Ranges and histograms | VP margin range per option, histogram of VP margin from `results` |
| `missionview.mjs` `runForecast` :670 / `forecastBranches()` :623 / `branchStats()` :636; `worker.mjs` (`new Worker(new URL('./worker.mjs', import.meta.url), {type:'module'})`) | The forecast worker (one message per variant) | The sim gets its **own** worker pool (`createBrowserPool`). It is not added to `worker.mjs`: different protocol, N workers instead of one, and the engine bundle is only loaded when the what-if is used |
| Live table (`boardview.mjs` :932: a board-plan variant `{live: true, steps:[{tokens:{'A:key':{x,y,rot,in?}}}]}`), saved games (`games.mjs` `makeGame` :76, localStorage `w40k_calc_games_v1`) | The user's table | State sources (section 2). They need an adapter to an engine state |
| UI conventions: `innerHTML` templates, `[data-action]` delegation (app.js:3087), `HOSTS` / `refresh()` partial redraws (missionview.mjs:765), single `state` (app.js:46) | — | The what-if panel follows these until the calc moves to Preact (plan §2.2). Data attributes `data-win`, `data-margin` on rows, as the e2e tests read today |

Not present today: an import of Godot `.w40ksave` files (no match for "w40ksave" in the calc), and an
"open in game" link for a game state.

## 2. Setting up or loading the state

The root must be an **engine state** (`@w40k/engine/state` shape: units in px, int enums,
`phase_state`), at a decision point. Sources, in order of availability:

| Source | How | When |
|---|---|---|
| Godot save (`.w40ksave`, also the 827 save fixtures) | `loadSave(bytes)` in `@w40k/engine/state` (serializer.ts:860: decode, migrate v1.0–1.3, normalise ints) | Now (engine ported) |
| A recorded or live game in the web game app (Phase 5) | The game's state at the chosen point: replay its action log with `@w40k/engine/replay`, or take a stored snapshot | Phase 5 |
| A replay bundle (`*.json.gz`) | `fromBundle()` → initial state + actions; replay to the chosen point | Now (dev / test fixtures) |
| Calc live table / saved calc game | New adapter `calcToEngineState(game, liveTable)`: armies from the calc lists through `@w40k/engine/data` army apply (`applyArmyToGameState`), token positions in inches → model positions in px (×40), mission / layout from the calc mission. Units the calc has no engine datasheet for are listed and block the run | After the calc moves (adapter in `web/apps/calc/src/whatif/`). **Open question 1** |

The panel shows the root as a short summary: round, active player, phase, VP, CP, and units alive per
side. If the game app is present (Phase 5), it also shows a read-only board thumbnail. It shows the
root's `computeStateHash` too, which is the report's `meta.rootHash`.

### Picking the turn
- For a source with history (save with `history`, bundle, live game), the user picks a point with a
  timeline: round → player → phase, then "before action k". The state is rebuilt by replaying the
  action log up to that point (the replayer is deterministic, so the same choice always gives the same
  root). Default: the start of the active player's current phase.
- For a single state with no history (a save or the live table), the root is that state.

## 3. Defining the options (engine actions)

An option is a sim `Choice` (`{ id, label, actions: Action[] }`): engine actions dispatched in order from
the root before the policies take over. Ways to build one:

1. **Pick from the legal actions** (needs no board). A list built from the phase's own
   available-actions query, grouped by kind:
   - move or advance a unit to a point;
   - shoot target X with weapons W;
   - charge targets T, or no charge;
   - fight order;
   - use stratagem S on unit U;
   - end phase.

   Positions are entered as "move toward objective/unit X up to max": the option stores the engine
   action the AI port's movement helpers produce for it (an AI3 query, called, never copied). Each step
   is checked by `dispatch` on a scratch copy as it is added, so an invalid option never reaches the
   run.
2. **Record on the board** (Phase 5 board component). The user plays the actions on a scratch copy and
   presses "Save as option". The dispatched actions are the option.
3. **"Let the AI play"** (no actions): the baseline. It always exists and is the first option. Paired
   comparisons are against it unless the user picks another baseline (`branch(…, { baseline })`).
4. **Pinned dice** (advanced): an action may carry `payload.rng_seed`, or a fixed `dice_roll` where the
   phase supports it, for example "what if the charge roll is 9". This is also used by luck vs
   decisions (section 6).

Each option shows its actions as readable lines (the phases' `_log_text` from a dry dispatch), with
edit, reorder and delete. Options are stored with the what-if session (section 8).

## 4. Running

```ts
const pool = createBrowserPool({ createWorker: () => new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }) });
const report = await branch(root, options, {
  scenario: { id: 'w40k' },          // registered in sim.worker.ts: createGameScenario + the AI4 driver
  policy: { 1: 'ai', 2: 'ai' },      // per-seat AI profile: scenario-defined JSON
  n: 200, seeds: { base },           // base: user-editable; default = rootHash (same root -> same seeds)
  untilRound: horizon,               // optional: "to the end of round N"; default = to the end of the game
  executor: pool, keepResults: true,
  progress: (done, total) => updateBar(done / total),
});
```

- **Worker file** (`apps/calc/src/whatif/sim.worker.ts`): `registerScenario('w40k', …)`, then
  `startBrowserWorker()`. This pattern is tested in real Chromium by
  `npm run test:browser -w @w40k/sim`: Vite-bundled module workers, 1 and 3 workers, report
  byte-identical to Node.
- **Pool size**: `navigator.hardwareConcurrency - 1` (default of `createBrowserPool`). The pool is
  created the first time the panel runs and kept while the panel is open.
- **Progress and partial results**: shards go round-robin over the options (`planShards`), so after
  k% of the shards every option has about k% of its play-outs. The table re-renders each time a shard
  finishes, labelled "provisional · 40/200", from `branch(…, { onPartial(report, done, total) })`
  (implemented, `test/branch.test.ts`).
- **Cancel**: `pool.close()`, which terminates the workers, then drop the pool. A new pool is created
  on the next run.
- **Budget**: 3 × 200 in under 60 s with W workers needs a mean play-out time ≤ 0.1·W s. For example,
  W = 7 on an 8-core laptop allows 0.7 s per play-out. Play-outs from mid-game are shorter than whole
  games, and the Phase 4 target (≥ 1 whole AI-vs-AI game per second per core) would meet the budget.
  Until AI4 and Y2–Y6 exist this can only be measured on the mini game: 3 × 200 in 0.25–0.4 s, which
  is sim overhead only.
  - If the real cost exceeds the budget, use sequential stopping: run shards until the paired
    intervals of all options against the baseline exclude 0, or until N is reached, and report the
    N used. This keeps reproducibility, because seeds are a prefix of the same seed set.
- **Errors**: play-outs that stop on `error` / `stuck` are excluded from the statistics. The table
  shows "n valid / N" and lists `summary.errors` (top 5 messages). A run where more than 10% of
  play-outs fail is flagged and has no verdict.

## 5. Comparing: mapping the report onto the calc's views

One pure module, `whatif/adapt.ts`, maps a `BranchReport` to the shapes the existing render functions
take:

| Calc field (`branchMetrics`-shaped stats[vi]) | From the sim report (`OptionReport`, perspective = the choosing player) |
|---|---|
| `win`, `lose`, `draw` | `view.win.p`, `view.loss.p`, `view.draw.p` (Wilson 95% CI in the cell `title`) |
| `margin`, `marginP10`, `marginP90` | `view.vpMargin.mean`, `.p10`, `.p90` |
| `vpMe`, `vpThem` | `view.vpFor.mean`, `view.vpAgainst.mean` |
| `lostMe.points / p10 / p50 / p90` | `view.pointsLostFor.mean / p10 / p50 / p90` |
| `lostThem.*` | `view.pointsLostAgainst.*` |
| `lostMe.units` | `view.losses` (units) |
| `unitsMe`, `unitsThem` (`{name: pDestroyed}`) | `summary.unitLoss` (`{unitId: p}`) split by owner and named with the root's `meta.display_name` |
| row difference `.d.up/.d.down` vs the reference row | `vsBaseline.score`, `.vpMargin`, `.pointsMargin`: `diff.mean`, with `diff.ci95` and `better/worse/same` in the `title` ("better in 62% of the same games"). Shown **only if the CI excludes 0**; otherwise "≈" (the table's existing note says a few % apart is the dice) |
| `trials` (note "Average of N simulated games") | `summary.valid`, note "exact play-outs, same dice for every option" |
| `rows[]` (`treeRows`: `{vi, label, path, …}`) | One flat row per option: `path` = `[{kind:'decision', label: option.label}]`; the baseline row is `ref` |

- `treeStatsHtml(d)` and the `#board-tree-risk` line render unchanged from that.
- **Charts**:
  - `rangeChart` for each option's VP margin (p10–p90 bar, median dot);
  - a `chartSvg` histogram of `results[].vp` margins, one series per option;
  - an optional "paired difference" strip per non-baseline option: per-seed differences sorted, the
    share above and below 0.
- **Verdict line** (one sentence, as the calc writes them): "Charge is better: +1.8 VP (95% CI
  +1.2…+2.4), wins 8% more of the same games." Or "No clear difference: the options are within the
  dice."

## 6. Luck vs decisions, exact

Today `review.mjs` estimates luck as A[n] − B[n] and decisions as (best tested alternative − played),
both from abstract forecasts of 1500 trials. With the sim, for a reviewed game at turn n:

- **Decision value**: `branch(root_n, [played, alt1, alt2, …])`.
  - "Played" is the actions the player actually took in turn n, with fresh dice (seed-keyed).
  - Under common random numbers, `vsBaseline` of each alternative against "played" is the decision
    gap with the dice held equal. Decision cost = max(0, best alt − played) on `score` / `vpMargin`.
    This is the same definition as `luckSummary`, with paired intervals instead of 1500 independent
    trials.
- **Dice**: the same "played" option, run twice:
  - once with **pinned dice**: the recorded `rng_seed` / dice of turn n's actions, from the game's
    action log;
  - once with fresh dice.

  Luck in turn n = E[outcome | actual dice] − E[outcome | fresh dice]. Both are play-outs from the
  same root with the same continuation seeds, so the difference is the luck of that turn's own rolls.
  The actual result's percentile within the fresh-dice distribution is shown too ("your dice were in
  the top 15%").
- The `luckSummary` input stays `{values, losses, decisions}`. `values[B[n]]` / `values[A[n]]` are
  filled from these exact runs. `LUCK_NOISE` and the verdict thresholds stay, but a value counts only
  if its paired CI excludes 0.

Cost: 2 + k runs per reviewed turn (k alternatives). The panel runs one turn at a time, on request
("⚖ Exact luck for turn n").

## 7. "Play this branch myself"

Each option row has "▶ Play this branch" with two modes:

1. **From the decision**: the root state plus the option's actions, dispatched once with the run's
   first seed (`runPlayout(…, { trace: true, untilRound: <current round> })` stopped right after the
   choice actions, or simply `dispatch` of the actions on a copy). The user takes over from there.
2. **Watch play-out #k**: the trace of one play-out (`opts.trace`, action list with dice), replayed in
   the game app's replay viewer. Pick the median, best or worst play-out by VP margin.

Handoff to the game app (Phase 5): `serializeGameState(state)` (engine serializer, Godot save format) is
stored under a one-time key in IndexedDB. The app then opens `/game/?load=whatif:<key>`, and the game
app loads it with `loadSave`. Cross-device: the relay already has `/api/calc-transfer`; a
`whatif-state` kind would reuse it. **Open question 2** (game app owner).

## 8. Session, persistence, reproducibility

```ts
interface WhatIfSession {
  id: string;
  source: { kind: 'save' | 'bundle' | 'game' | 'calc-live'; ref: string };  // how to rebuild the root
  rootHash: number;                    // must match on reload, else the session is stale
  at: { round: number; player: number; phase: number; actionIndex?: number };
  options: Choice[];
  run: { n: number; seedBase: number; policy: JsonValue; untilRound?: number };
  report?: BranchReport;               // serializeReport(...); stripResults() if it is large
}
```

- Stored in localStorage next to the calc's saved games (or in IndexedDB if reports with results get
  large: 600 results are ~45 KB).
- **Reproducible**: the same (root, options, n, seedBase, policy, horizon, engine + AI version) gives a
  byte-identical report on any machine and with any worker count. This is tested in Node and in
  Chromium. The report's `meta` holds everything needed to re-run it.
- The panel shows "seed base 12345 · re-run gives the same numbers"; "New dice" changes the base.

## 9. Layout (calc conventions)

Plan tab, card `#board-whatif` (next to `#board-tree`):

```
What if… — Round 2 · Player 1 · Charge phase   [state ▾] [turn ▾]
Options                                         Run: 200 play-outs · seeds 12345 · to end of game [Run]
 ● Let the AI play (baseline)
 ○ Charge Warboss with Allarus       DECLARE_CHARGE U_A → U_B          [edit] [▶ play]
 ○ Hold and shoot                    END_CHARGE                        [edit] [▶ play]
 [+ option]
┌ table.dist.tm-stats#whatif-stats ──────────────────────────────────────────────┐
│ Option │ Win          │ VP ±            │ You lose     │ They lose   │          │
│ AI     │ 54% [47–61]  │ +1.2 (−6…+9)    │ 310 pts      │ 280 pts     │          │
│ Charge │ 62% ▲8       │ +3.0 ▲1.8       │ 405 ▼95      │ 460 ▲180    │ data-win │
└──────────────────────────────────────────────────────────────────────────────────┘
Most likely destroyed (Charge): yours Allarus 41%, … · theirs Warboss 63%, …
[range charts] [histogram]    exact play-outs · same dice for every option · 200/200 valid
```

Ids for the e2e tests: `#board-whatif`, `#whatif-run`, `#whatif-progress`, `#whatif-stats` (rows with
`data-option`, `data-win`, `data-margin`, `data-valid`), `#whatif-verdict`, `#whatif-errors`.

## 10. Tests

- **Unit** (`apps/calc/tests`):
  - `adapt.ts` maps a fixed `BranchReport` fixture (saved with `serializeReport`) to the
    `branchMetrics` shape;
  - row differences are shown only when the CI excludes 0;
  - `unitLoss` is split by owner.
- **Sim side** (done): reproducibility, CRN, pool determinism (Node + Chromium), error reporting
  (`web/packages/sim/test`).
- **e2e** (`apps/calc/e2e/e2e-whatif.mjs`), once AI4 and Y2–Y6 have landed:
  1. load a fixture save at round 2 (e.g. a converted replay-bundle snapshot);
  2. add 3 options;
  3. run 200 play-outs each;
  4. assert that `#whatif-stats` has 3 rows with `data-valid="200"` and the run finished in under
     60 s (reported, not hard-failed on CI machines);
  5. run again and assert identical `data-*` values (reproducibility);
  6. take a screenshot.

  Until AI4 and Y2–Y6 land, the same flow can run against the mini scenario (`{id: 'mini'}`) to test
  the UI plumbing.

## 11. Dependencies and open questions

| # | Question / dependency | Proposed answer |
|---|---|---|
| D1 | AI4 driver (`ActionDriver` shape in `@w40k/sim` `policyFromDriver`) and the battle phases Y2–Y6 | `createGameScenario` already builds the context from `engineRegistry` (picks the phases up as they register). Wire AI4 into a `w40k` scenario factory when it merges |
| D2 | Calc app move (`server/public/calc` → `web/apps/calc`) | The what-if lives in `web/apps/calc/src/whatif/`. Nothing is added to `server/public` |
| D3 | Phase 5 board component (recording options, thumbnails, play-this-branch) | Options can be built from legal-action lists without it. Recording comes with Phase 5 |
| 1 | Calc live table → engine state: the calc's units and tokens vs engine datasheets and models | Adapter in the calc app using `@w40k/engine/data` army apply. Units with no datasheet block the run, with a message. Needs a mapping test on the calc's default lists |
| 2 | Game-app handoff format and route | Engine save text through IndexedDB and `?load=whatif:<key>`. To agree with the Phase 5 owner |
| 3 | Partial results while running | Done: `onPartial(report, done, total)` on `branch()` / `playOut()` |
| 4 | Horizon default | **Decided (user, 2026-12-23):** play-outs stop at the end of battle round 1 by default, which for a later start is the end of its own round (`DEFAULT_HORIZON`, `effectiveHorizon`). Round N and the full game are a setting (the Run row; `MountOptions.defaultHorizon`). The winner at a horizon is the VP leader. A saved session keeps a horizon only when the user picked it (`horizonChosen`) |
| 5 | Policy noise | The AI's own noise stream differs between options after the choice (it is sequential, seeded per seat by `aiSeed`). If the paired intervals turn out wide because of it, key the AI noise by position too (an AI4 change) |
