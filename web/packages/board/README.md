# @w40k/board

SVG board renderer (plan Phase 5.1; SVG, not Pixi — plan §10). Pure TS, no DOM dependency: `renderBoardSvg(state)` returns a string.

| Module | What |
|---|---|
| `src/view.ts` | `boardView(state)` → drawable primitives in board px (40/inch): deployment zones (inches → px), terrain polygons, objectives (marker + `CONTROL_RADIUS_PX` range, controller), model bases from the engine's own `makeShape` (circular / oval `rx = length/2` on local x / rectangular), `rotation` rad → deg (same clockwise sense). Reserves / embarked / undeployed / destroyed units go to `offBoard`. |
| `src/svg.ts` | `renderBoardSvg(stateOrView, opts)` — deterministic markup (≤ 2 decimals), layers: battlefield, 6" grid, zones, terrain, objective ranges, objectives, units, labels, HUD. Hooks: `data-unit`, `data-model`, `data-objective`, `data-terrain`. |
| `src/bundle.ts` | `stateAtAction(bundle, n)` — a recorded game's state after action n, rebuilt from the bundle's diffs (exporter order; matches Godot `state_hash_after`). |

Orientation: no calc ↔ engine +90° correction here — that rule (`@w40k/whatif` calc-table `longAxisTurn`) applies when calc tokens become engine models, never when drawing engine state.

```
npm test -w @w40k/board              # SVG snapshots of cf_g01 at 3 actions + hash checks (UPDATE=1 rewrites test/snapshots)
npm run typecheck -w @w40k/board
npm run dev -w @w40k/board           # Vite demo: cf_g01, ?action=N, slider
npm run test:e2e -w @w40k/board      # Vite build + Chromium; screenshots in web/test-results/board/
```

The demo rebuilds state from recorded diffs; it will switch to `@w40k/engine/engine-context` (`createEngineContext`) once that lands on the integration branch.
