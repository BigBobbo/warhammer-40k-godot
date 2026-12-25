# One board for the calc, the game and the what-if (Phase 5 exit)

Session Z4, 2026-12-22. Owners: @w40k/board = Z2, calc (server/public/calc → web/apps/calc
after the app move) = C1, @w40k/whatif = Z4.

## Where we are

| Surface | Board today | Model | Interaction |
|---|---|---|---|
| Game (board demo, ui-kit HUD) | `@w40k/board` `renderBoardSvg` + `BoardUI` | engine State, board px (40/in), Godot base shapes | `BoardUI` over a `BoardSession` (`LiveSession` local, `NetBoardSession` networked): engine-validated drags (trial), targets, windows, decisions, Undo |
| What-if option builder | **`@w40k/board` (since this change)**: `BoardUI` on a `LiveSession` from the root state (the scenario's own context, the sim's keyed dice); the option = `session.history`, re-checked through the sim (`stateAfter`) | engine State | as the game |
| Combat Calc board planner | its own `boardview.mjs` (≈7.5k lines) + `board.mjs` geometry, SVG in **inches** | calc tokens (`adapter.mjs boardUnit`), layouts from `terrain-11e.mjs` | free drags (planner), pan / pinch-zoom (viewBox), ruler, range rings, sight shading, danger / arrive / screen zones, trails, photo overlay, plan tree, export |

The what-if swap is DONE but NOT YET LANDED (see "Landing the what-if swap"): `whatif/src/board.ts`
(the what-if's mini board) is deleted; the legal-action picker helpers live in
`whatif/src/legal.ts` (still used for states without a 40k board, e.g. the mini scenario).

The bridge from calc tokens to an engine State already exists: `whatif/src/calc-table.ts`
`calcTableToState` (inches → px, the calc ↔ engine +90° long-axis turn `longAxisTurn`,
deployment zones / layouts from the engine tables). The what-if's calc live-table starts use it.

## Target

1. **One renderer**: `@w40k/board/svg` draws a `BoardView` (primitives). The engine path
   (`boardView(state)`) stays; the calc gets an adapter `calcBoardView(calcState)` that builds the
   same primitives from its tokens and layout (zones, terrain, objectives, model bases at real size).
   One coordinate system: board px (40/in); the calc converts at the boundary (×40).
2. **Overlay layers**: `renderBoardSvg(view, { layers })` with named slots (under-units,
   over-units, labels, HUD). The calc's rings / measure / sight / danger / arrive / screen /
   trails / photo become layer producers over a `BoardView`; the game and the what-if can use
   the same ones (range rings of the selected unit, charge reach).
3. **One controller**: `BoardUI` over any `BoardSession`. Add a `PlannerSession` for the calc
   planner (free placement: `trial` checks only geometry the calc already enforces — coherency,
   overlap, board edges — from `board.mjs`), and move the calc's pan / pinch-zoom into `BoardUI`
   (phones need it in the game and the what-if too).
4. **One engine bridge**: move `calcTableToState` into `@w40k/board` (e.g. `@w40k/board/calc`;
   `@w40k/whatif/calc-table` re-exports it) so the calc's live game and the what-if use the same
   conversion without the calc importing the what-if.
5. **What-if in the calc**: `mount(el, opts)` is framework-free already; the calc hosts it in a
   tab with `calcDeps`; "Play this branch" hands the engine state to the calc's live game on the
   same `BoardUI` session type.

## Steps (owner · gate)

| # | Step | Owner | Gate |
|---|---|---|---|
| S1 | `renderBoardSvg` layers + scale option (no visual change) | Z4 (lead), Z2 review | board SVG snapshots byte-equal; `npm test -w @w40k/board` — **done as a patch** (below) |
| S2 | `calcTableToState` → `@w40k/board/calc` + `calcBoardView` (whatif re-exports) | Z4 (lead), Z2 / C1 review | whatif `board-files` + calc fixtures; whatif e2e 34/34 — **done as a patch** (below) |
| S3 | calc board → `calcBoardView` (its live table, the adapter from S2) and the geometry gate | C1 + Z2 | per layout: zones / terrain / objective geometry equal to today's `boardview.mjs` SVG ×40; `npm run test:calc` |
| S4 | calc board draws via `renderBoardSvg`; overlays ported one by one as layers (rings, measure, sight, danger, arrive, screen, trails, photo) | C1 | `test:calc` + `test:e2e:calc` per overlay, desktop + phone screenshots |
| S5 | `BoardUI` pan / zoom + `PlannerSession`; calc planner drags through `BoardUI` | Z2 (+C1) | board e2e (desktop + phone), calc e2e drag flows |
| S6 | calc live game + what-if tab on `LiveSession` / `BoardUI`; play-branch hand-over | C1 + Z4 | e2e: calc → what-if → play branch → calc live game |
| Exit | one renderer (`@w40k/board/svg`) + one controller (`BoardUI`) for calc, game, what-if; `boardview.mjs`'s own SVG and interaction code removed | all | every e2e green, desktop + phone |

## Risks

- The calc board is large and feature-rich; S4 must go overlay by overlay with screenshots,
  never a big-bang swap.
- Orientation: the calc ↔ engine +90° long-axis rule applies only when calc tokens become engine
  models (`longAxisTurn`), never when drawing engine state (see `@w40k/board` README).
- The calc is a server/ web app (its own test gate, CLAUDE.md "Web-app-only changes"); after the
  app move it lives in web/apps/calc — S3–S6 wait for that move (C1).
- Drag performance: the calc re-renders per pointer frame; `BoardUI` batches with rAF and
  validates by `trial` (engine) — the planner session must stay cheap (geometry only).

## Landing the what-if swap (Z4)

`.llm/patches/whatif-board-swap.patch` (whatif only + one line of @w40k/board's setup test).
It needs `@w40k/board` on the branch, which arrives with Z2 (last in the wave-7 train) together
with `@w40k/ui-kit` (Y5d), Y1's `newGameMissionHooks` and R1's 2.1.0 SM/SW corpus. Landing it
earlier was tried both ways and rejected:

- full merge of `claude/w40k-z2-ork-stratagems` (384f3fd): 57 engine failures, all SM/SW
  snapshot-indexed goldens (sm11e / sw11e hook goldens, SW stratagem goldens and window oracle,
  scenarios-engine) against R1's re-recorded `replay-astartes` bundles — owners Z5 / Z3b / Y5b,
  fixed when the corpus lands (legacy 2.0 copies + `oracleBundleUrl`, as for the cf games);
- vendoring `web/packages/board` (+ ui-kit, Y1 b690d7f09, 3 engine subpath exports): whatif
  green, but board 1 / ui-kit 2 tests red until Y3 / Y4b / Y6b land, and 9 ui-kit demo boundary
  violations.

Validated on the Z2-merged tree (2026-12-22): whatif unit 25/25 (board-files: the builder's
LiveSession + `unitMoveActions` drag accepted at 3", rejected at 25", the history replayed by the
sim to the same move); `scripts/e2e.ts` 34/34 (desktop + phone: End Command from the board panel,
a 3" drag dispatched by the engine, the option's steps = the board history, a 40k run, a bundle
start, the phone board fits the width); `scripts/e2e-ai.ts` all checks (End Command + a 4" drag on
the board, three options run by the AI). @w40k/board's own tests 25/25 with one fix in its setup
test (SCOUT now lists BEGIN_ / SKIP_SCOUT_MOVE per unit: the driver skips them).

To land after Z2 is on epic-bell:
```
git merge origin/claude/epic-bell-3vao45      # with Z2
git apply .llm/patches/whatif-board-swap.patch
cd web && npm install && npx tsc -p packages/whatif/tsconfig.json --noEmit \
  && (cd packages/whatif && node --test "test/**/*.test.ts" && node scripts/e2e.ts && node scripts/e2e-ai.ts --n 20)
```

## S1 + S2 (Z4, 2026-12-22): done, waiting for wave 8 like the what-if swap

(now in `.llm/patches/board-one-board-s1-s4.patch`, with S4 — see "Patches now" below):

- **S1** `renderBoardSvg(…, { layers })`: `BoardLayer { id, slot, svg: string | (view) => string,
  scale? }`, slots `under-terrain | under-objectives | under-units | over-units | over-labels`
  (`LAYER_SLOTS`), each drawn as `<g class="layer" data-layer=…>`, `scale: 40` for markup in
  inches. No layers = byte-identical markup (the cf_g01 snapshots unchanged).
- **S2** `@w40k/board/calc`: `calcTableToState`, `longAxisTurn` and the types moved from
  whatif's calc-table.ts (which keeps `calcTableSource` and re-exports the rest: C1's calc engine
  scenario and every whatif importer unchanged); new `calcBoardView(table, deps)` → `{ view,
  state, warnings }`: the table's engine state as a BoardView, with the objectives the engine's
  MissionManager places when the phase starts (`buildObjectives` on a copy; the state and its
  hash — the what-if's seeds — unchanged).
- Z2 review (2026-12-22), all taken: a layer is `pointer-events="none"` unless `interactive: true`
  (a ruler over a token leaves it clickable / draggable); `units: 'px' | 'in'` instead of `scale`;
  BoardUI `layers` option + `setLayers(layers)` (re-renders; layers survive every redraw);
  calcTableToState detaches and reports a leader the army attaches to a unit left `out`; the
  setup.test hunk is dropped (Z2 a6141daa does it).

Validated on the Z2-merged scratch (Z2 384f3fd + the what-if swap): board 26/26 (+ layers test:
no layers byte-identical, slot order, units 'in', pointer-events, layer function gets the view),
whatif 27/27 (+ leader-of-an-out-unit test; +
calcBoardView on both calc fixtures: same state hash as the what-if's calc start, zones / terrain /
units = the engine path, objectives = the ones the engine places on entering the phase),
whatif e2e 34/34, board / whatif / ui-kit typecheck clean. setLayers in the browser (board demo
?live=movement, scratch Playwright check): a layer over the tokens leaves the click to the token
(selected), an interactive one takes it, both layers survive the click's re-render.

Land after wave 8 (Z2 on epic-bell):
```
git merge origin/claude/epic-bell-3vao45
# web/packages/board: Z2 applies board-one-board-s1-s4-on-z2-c662eb50.patch on its branch (owner)
git apply .llm/patches/whatif-board-swap.patch          # web/packages/whatif
```

## S4a (Z4, 2026-12-22): the calc's overlays as layer producers — first four, as a patch

(now in `.llm/patches/board-one-board-s1-s4.patch`):
`@w40k/board/layers` — draw-only producers, geometry in inches in, the calc's own markup out
(same elements, attributes, rounding as boardview.mjs), each a `BoardLayer` (slot under-units,
units 'in', pointer-events none):

| producer | calc source | oracle |
|---|---|---|
| `rangeRingsLayer` | ring loop (`data-ring`: move / advance / charge / 🛡 8" / weapon ranges) | identical (move, screen, charge) |
| `detectRingLayer` | the `detect` ring | not offered on the oracle's armies — unit test only |
| `screenLayer` | `screenSvg` (army 🛡 8" screen) | identical |
| `arriveLayer` | `arriveSvg` (reserves arrival: defs + layer) | identical, A (25 holes, closed zone) and B |
| `trailsLayer` | `trailsSvg` (each unit's move this turn: dotted line + inches / Adv / FB, charge leg + roll needed) | identical (a 4" move on a turn step, `__calc.board().trailList`, label scale read from the calc) — S4b |
| `startOutlineLayer` (+ `calcShapeSvg`) | the `data-start` group (bases where the unit started the turn, dashed) + `shapeSvg` | identical — S4b |
| `measureLayer` (+ `fmtIn`) | `measureSvg` (table set-up: each area's corner nearest an edge, each objective) | identical (44 pieces, 5 objectives) — S4b |
| `seeLayer` | `seeSvg` (👁 what the selected unit can see; sight.visibleCells in the page) | identical (882 squares) — S4b |
| `sightLinesLayer` | `sightLinesSvg` (👁 Sight: lines to the enemy models a picked model sees, rings on the rest) | identical (3 picks, 2 lines of sight) — S4b |
| `sightShadeLayer` (+ `shadeBody`) | `sightShadeSvg` / `shadeBody` (👁 Sight shading: a pixelated PNG through a canvas, rects without one) | identical byte for byte — the oracle bundles layers.ts (vite, in memory) into the calc page so the producer draws with the page's canvas; 3 picks, 28k–60k squares of 1/8" each |
| `heatLayer` | `heatSvg` (danger's 🔥 heat map: threatsAt recomputed in the page from sight / engine) | identical (1773 squares, 122k chars) — S4b |
| `dangerLayer` (+ `cellRects`) | `dangerSvg` (shooting squares, Advance hatching, charge reach) | identical from B (Orks, 50 charge circles) and A; the geometry computed in the page from the calc's own sight.mjs (shotReachCells over the layout pieces, advanceMax, chargeReach 0.8 / 0.4), as the calc's e2e does — S4b |

`layerModels(view, unitId | player)`: engine models (BoardView px) → layer models (inches, base
reach), so the game and the what-if draw the same overlays from engine state.

Gates (Z2-merged scratch): `scripts/calc-layers-oracle.ts` drives the real calc (relay server,
Pixel 7), turns each overlay on, feeds the calc's own geometry (`__calc.board()`) to the producer
and compares outerHTML element by element: 24/24 identical (14 S4a + 10 danger); a 0.01" rounding
perturbation fails 9 of the S4a ones. Board 29/29 (+ layers.test.ts), tsc clean, boundaries unchanged. Browser: the calc's move / charge
rings and 8" screen on the engine board demo via `BoardUI.setLayers` + `layerModels`.

Next overlays (same recipe): the movement-ring start outline, measure, heat (danger's `heat` kind),
sight shade / `see`, trails, photo (needs the photo transform as a layer slot or `units`).
The calc keeps drawing its own until C1 switches boardview.mjs to `renderBoardSvg` (S4 proper).

## Patches now (Z4, 2026-12-22, after epic-bell e67878f70: app move, board package on epic-bell)

Epic-bell's `web/packages/board` is not Z2's `384f3fd` (it has no `resolveAnchor` / `ANCHORS`), so
the patches were rebased onto `claude/w40k-z4-custodes-stratagems` 5e9be853f (= epic-bell
e67878f70 + Z4) with a 3-way apply; one conflict (whatif `board-files.test.ts`: epic-bell's lint
typing kept). Two patches, both `git apply --check` clean on that head:

- `board-one-board-s1-s4.patch` (web/packages/board): S1 layers (pointer-events, `units`, BoardUI
  `layers` / `setLayers`), S2 `@w40k/board/calc`, S4 `@w40k/board/layers` (rings, detect, 8" screen,
  arrive, danger, trails, start outline) + `scripts/calc-layers-oracle.ts` (now on `web/apps/calc`:
  fixtures from `apps/calc/fixtures`, run after `node tools/e2e/ensure-built.mjs`).
- `whatif-board-swap.patch` (web/packages/whatif).

Gates on the rebased scratch: tsc -b clean, eslint (board, whatif) clean, boundaries ok, board 30/30,
whatif 30/30, whatif e2e 34/34, calc oracle 27/27 identical (24 + trails + start outline + their
count check) against the moved calc. Still to port: measure, heat, sight / see, photo, charge-leg
trail in the oracle (the producer has it; unit-tested).

### Board patch goes to Z2 (coordinator, 2026-12-22)

The board package is Z2's and Z2's branch has a newer board than epic-bell, so the board part is
not landed here: `.llm/patches/board-one-board-s1-s4-on-z2-c662eb50.patch` is rebased onto
`claude/w40k-z2-ork-stratagems` c662eb50 (one conflict: board package.json exports, union with
Z2's `./move-preview`) for Z2 to apply as owner; it rides the train with Z2. On Z2's tree: board
42/42, tsc clean, no new eslint / boundary findings (the existing ones are Z2's branch's, before
epic-bell's lint pass), calc oracle 28/28 identical (calc still in server/public there: the oracle
finds the fixtures before or after the app move), BoardUI setLayers browser check 8/8.
`whatif-board-swap.patch` stays here until Z2's board is on epic-bell, then lands on this branch.

S4b update: measure, see and heat added to the Z2 patch (oracle 31/31 identical on Z2's c662eb50,
board 43/43). Left: the 👁 Sight tool (its shade is a canvas PNG in the browser, rects without a
canvas: needs a producer that takes a canvas, or a pixel-level oracle; its lines from
sight.modelSees are draw-only and next), the table photo (photo transform), the charge leg in the
oracle (unit-tested).

Z2 applied the S1–S4 patch as b7170f7c (claude/w40k-z2-ork-stratagems), the version before measure /
see / heat. Those come as an increment, `.llm/patches/board-s4b-on-z2-b7170f7c.patch` (layers.ts, layers.test.ts,
the oracle, the index export line; +256/-4), with `sightLinesLayer` too (the 👁 Sight tool's lines:
sight.modelSees recomputed in the page; three picks, one with lines of sight after the unit is moved
into the open middle as the calc's own Sight e2e does). On b7170f7c: board 45/45, oracle 34/34
identical. The S1–S4 patch itself is applied (b7170f7c) and removed from .llm/patches.

Sight shade added to the increment (board 46/46, oracle 37/37 identical on b7170f7c). The calc's
overlays all have producers now except the table photo (its transform) — the charge leg of a trail
is unit-tested only.

Z2 applied the increment (without the Sight shade) as 70682847; the shade and the photo come as
`.llm/patches/board-sight-shade-photo-on-z2-70682847.patch` (+120/-5; on 70682847: board 49/49, tsc
clean): `sightShadeLayer` / `shadeBody`, and `photoLayer` + `MAP_OVER_PHOTO` with a new
'under-map' slot (just above the battlefield) and renderBoardSvg `mapOpacity` (the map — grid, zones,
terrain, objectives — in a `<g class="map">` faded over the photo, as the calc's board-map group;
byte-identical without them). The photo is unit-tested only: its markup is one `<image>` copied from
boardview.mjs, and a live check needs the calc's photo upload + 4-corner rectification flow.
Every calc overlay now has a producer.

## S3 finding (C1, 2026-12-24): the calc and the engine draw different tables

`calcBoardView` (engine data: Godot's `40k/terrain_layouts`) vs the calc's `@w40k/data/terrain-11e`
(gen-calc-terrain.mjs: the official Event Companion geometry, v1.2 PDF-measured polygons + the v1.4
layouts that replaced 26 of them whole), all 45 layouts, empty armies:

- 42 / 45 layouts: a piece vertex more than 0.5" from the engine's (up to 52": different pieces);
- 31: piece ids / counts differ; 41: an objective more than 0.05" off (up to 16");
- 26: 6 objectives in the calc, 5 in the engine. Even the closest (disruption_vs_disruption_1) is 1.3" / 0.35".

So S3's gate ("zones / terrain / objectives equal to today's boardview.mjs SVG") cannot hold with the
engine's layout, and the what-if's calc start already plays on Godot's terrain, not the player's table.
Decisions asked of the coordinator (C1's recommendation first):

- D1 drawing: the calc keeps its official geometry (a `calcMapView` from terrain-11e, ×40; units from
  the tokens); gate = today's boardSvg map, element by element.
- D2 play (S6): calc-started engine states take the calc's layout (an optional override in
  `calcTableToState` deps, Z2's file); Godot parity does not apply to calc tables.
- D3 look: a theme option in `renderBoardSvg` (calc palette, inch strokes, hosted-objective outline,
  3.79" ring), default output byte-identical.
- D4 (user): whether Godot / the engine adopt the EC v1.2/v1.4 geometry (moves every recording).

Done meanwhile: `apps/calc/src/livetable.mjs` (calc armies + placed tokens -> CalcLiveTable), checked
against the what-if's calc-live fixtures (both identical) — C1 56d81af02.
