# @w40k/whatif: what-if panel

Plan: `.llm/web-migration-plan.md` §4 Phase 4.3. Design: `.llm/whatif-ui-design.md`. Engine side: `@w40k/sim`.

A framework-free panel that follows the calc's conventions:
- `innerHTML` templates;
- delegated `data-wi` events;
- `table.dist.tm-stats`;
- `.d.up` / `.d.down` difference figures;
- p10–p90 ranges labelled "8 games in 10".

The calc mounts it after the app move, with `mount(el, options)`.

The flow:
1. **Start.** Pick a state source. For a recorded game, also pick a point on its timeline (round · player · phase). The root is rebuilt by replaying the game's actions with the same seed, so it is the same every time.
2. **Options.** "Let the AI play" (no actions) is always there and is the default baseline. Each other option is a sequence of engine actions picked from the scenario's legal-action list. Every step is checked by a real dispatch on a copy of the root; a rejected action is not added.
3. **Run.**
   - Settings: N play-outs per option, a seed base (derived from the root's state hash by default), a horizon (end of game or end of round R), and a policy preset.
   - Runs in the `@w40k/sim` worker pool: the same seeds for every option (common random numbers), provisional results per shard, cancellable.
   - The pool warms itself when the page is idle (`warmUp`, default on; demo `?nowarm` turns it off): one discarded round-1 baseline play-out per worker, so the workers' cold JIT is outside the measured run; a Run pressed during it waits for it before its clock starts. Results are unchanged (`test/warm.test.ts`: a warmed node pool = a cold in-process run, AI game). Browser, 3 x 50, 4 workers: full game 55.4 s warm vs 57.5 s cold (2 runs each), round 1 16.7 vs 16.8 s (3 each, within the noise).
4. **Compare.**
   - The table shows Option · Win (95% CI) · VP ± · You lose · They lose (points) · VP-margin range.
   - Small figures are the paired difference from the baseline. They are shown only when the 95% interval excludes 0; otherwise "≈".
   - Below the table:
     - the risk line: the units most likely destroyed for the selected row;
     - a verdict sentence;
     - a histogram of the VP margin;
     - the play-outs that failed (excluded from the figures).
5. **Luck vs decisions** (a recorded game's turn, `⚖`). One paired run compares:
   - the turn as played with **its own dice** (`Choice.diceSeed`: the recording's seed, which reproduces its exact rolls, because dice are keyed by game position);
   - the same moves with **fresh dice** (the baseline);
   - the alternatives (the AI's play and your options).

   The result says whether this turn's dice were above or below average (paired VP margin) and whether a tested alternative would have done better with the same dice. The verdict is `dice`, `decisions`, `both` or `close`.
6. **Play this branch.** Hands over the state right after the option (`onPlayBranch`; by default a JSON download) and lists the option's median play-out.

**Load state…** adds a file as a start:
- a Godot `.w40ksave`, plain or compressed (gzip+base64, decompressed with `DecompressionStream`), through the engine's `loadSave` (migrations v1.0–1.3);
- or an engine-state JSON, which is what "Play this branch" downloads.

The loaded file is kept in localStorage. The session is persisted in localStorage too: source, turn, options, run settings, and the last compare and luck reports.

| File | What |
|---|---|
| `src/controller.ts` | `mount(el, { scenario, scenarioRef, sources, createExecutor, policies, storage, onPlayBranch, warmUp })` |
| `src/adapt.ts` | `adaptReport(report, root)`: the view model (rows, diffs, risk, verdict) |
| `src/options.ts` | `legalIn`, `stateAfter`, `describeAction`, option ids and labels |
| `src/sources.ts` | `stateSource`, `recordedSource` (timeline), `recordGame` |
| `src/render.ts` | HTML templates (the option picker grouped by kind: Move, Shoot, Charge or not, Fight, Stratagems & abilities, Other, End; the selected unit's actions first) |
| `src/board.ts` | The option builder's mini board (SVG): zones, terrain, objectives, models, the option's moves (ghost + trail). Click a unit, then a point: `BEGIN_*` + one `STAGE_MODEL_MOVE` per model + `CONFIRM_UNIT_MOVE`, checked by a real dispatch (Movement phase) |
| `src/bundle.ts` | A Godot replay bundle as a start: Godot's state before action N from the recorded writes (timeline per phase start, any action number) |
| `src/files.ts` | `loadStartFile`: one loader for a .w40ksave, an engine state, a Combat Calc live table, a replay bundle (.json / .json.gz) |
| `src/load.ts` | `loadRootFile(bytes, gunzip?)`: a `.w40ksave` or a state JSON as a root |
| `src/calc-table.ts` | `calcTableToState(table, { zones, layouts })` / `calcTableSource(...)`: the Combat Calc's live table → an engine state at the start of the turn (see below) |
| `scripts/gen-calc-fixtures.ts` | Regenerates `test/fixtures/calc-live-*.json.gz` by running the calc's own code (served over HTTP, in Chromium) on its list fixtures |
| `src/session.ts` | Persistence (`w40k_whatif_session_v1`) |
| `src/whatif.css` | The panel's own styles (the calc supplies its tokens and base classes) |
| `demo/` | Standalone page (`npm run dev -w @w40k/whatif`): the mini scenario; `?scenario=40k` runs the 40k engine (the exit harness scenario, random legal play) on the Combat Calc live-table fixtures; `scripts/demo-data-plugin.ts` serves the engine data |
| `scripts/e2e.ts` | `npm run test:e2e -w @w40k/whatif`: builds the demo, then drives it in Chromium (3 options × 200, under 60 s, re-run identical, play branch, timeline, luck; 40k: calc start, grouped picker, a board move checked by the engine, a run, a replay bundle at action 300; phone 390×844: compare and a board move by tap) and takes screenshots into `web/test-results/whatif/` |

## Status

- The browser demo runs the synthetic mini game, which uses the engine's real pipeline.
- The 40k scenario needs two things in the browser:
  - a browser-safe engine context builder (C1). Today `engineContextFor` reads `ctx.data` with `node:fs`;
  - the AI driver (AI4). The integration is validated in Node, see `@w40k/sim` `ai-game`.
- **Calc live table → engine state** (`calc-table.ts`, design §2 question 1).
  - The calc hands over plain data it already has (`CalcLiveTable`):
    - per side, the army in the Godot format (its `armyToGame`);
    - each combat unit's members as game unit ids (roster order → `rosterToGame` keys);
    - per placed token, the models as the board draws them.
  - The adapter places every model (inches ×40 → px; degrees → radians).
  - It splits leaders back into attached units, and marks lost models dead (the last ones of each unit).
  - Embarked units, reserves (no token), units out of the game and battle-shock are kept.
  - Oval or rectangular bases whose engine `length` is the short side are turned +90°, because the calc always runs the long axis along x.
  - Tests use the calc's own generated live tables (Orks vs Custodes; Iron Hands vs Space Wolves). They check: every model inside its deployment zone; the engine's 03.03 coherency for every unit, attached units as one; the schema; and a save round trip.
- Not built yet, from the design:
  - a real game-app handoff route (§7, Phase 5).
- Luck vs decisions works for recorded games played by the sim. For a Godot recording, its turns would need replaying through the engine's recorded replay (Node-only today) to rebuild the root, plus Godot's dice per action (its counter scheme, not position keys).

## Follow-ups

- **One board (plan §4 Phase 5: "merge with the calc board; do not build a second one").** Replace `src/board.ts` with Z2's `@w40k/board` once both are on epic-bell. Z2's renderer is on `claude/w40k-z2-ork-stratagems` f203903: SVG, a live session, and drag-move with engine validation. The option builder needs three things from it:
  - render a draft state with a selected unit and the option's moves (ghost + trail);
  - a click / drag on a unit;
  - a target point. The engine actions the move produces (BEGIN_* / STAGE_MODEL_MOVE / CONFIRM_UNIT_MOVE) stay the builder's.
- **AI policy in the browser.** `?scenario=40k&ai` runs the play-outs with AI4's AiDriver in Web Workers (`@w40k/sim/ai-game-browser`); `npm run test:e2e:ai -w @w40k/whatif` measures play-outs/s. Options that end a phase early (e.g. End Command) can leave a secondary-card interaction the AI driver did not answer; those play-outs stop with the unported AI interaction named.
