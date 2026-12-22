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
4. **Compare.**
   - The table shows Option · Win (95% CI) · VP ± · You lose · They lose (points) · VP-margin range.
   - Small figures are the paired difference from the baseline. They are shown only when the 95% interval excludes 0; otherwise "≈".
   - Below the table:
     - the risk line: the units most likely destroyed for the selected row;
     - a verdict sentence;
     - a histogram of the VP margin;
     - the play-outs that failed (excluded from the figures).
5. **Play this branch.** Hands over the state right after the option (`onPlayBranch`; by default a JSON download) and lists the option's median play-out.

The session is persisted in localStorage: source, turn, options, run settings and the last report.

| File | What |
|---|---|
| `src/controller.ts` | `mount(el, { scenario, scenarioRef, sources, createExecutor, policies, storage, onPlayBranch })` |
| `src/adapt.ts` | `adaptReport(report, root)`: the view model (rows, diffs, risk, verdict) |
| `src/options.ts` | `legalIn`, `stateAfter`, `describeAction`, option ids and labels |
| `src/sources.ts` | `stateSource`, `recordedSource` (timeline), `recordGame` |
| `src/render.ts` | HTML templates |
| `src/session.ts` | Persistence (`w40k_whatif_session_v1`) |
| `src/whatif.css` | The panel's own styles (the calc supplies its tokens and base classes) |
| `demo/` | Standalone page on the mini scenario (`npm run dev -w @w40k/whatif`) |
| `scripts/e2e.ts` | `npm run test:e2e -w @w40k/whatif`: builds the demo, then drives it in Chromium (3 options × 200, under 60 s, re-run identical, play branch, timeline) and takes screenshots into `web/test-results/whatif/` |

## Status

- The browser demo runs the synthetic mini game, which uses the engine's real pipeline.
- The 40k scenario needs two things in the browser:
  - a browser-safe engine context builder (C1). Today `engineContextFor` reads `ctx.data` with `node:fs`;
  - the AI driver (AI4). The integration is validated in Node, see `@w40k/sim` `ai-game`.
- Not built yet, from the design:
  - exact luck vs decisions for a reviewed game (§6);
  - loading `.w40ksave` / calc live-table roots (§2: the adapter from the calc's live table is open question 1);
  - a real game-app handoff route (§7, Phase 5).
