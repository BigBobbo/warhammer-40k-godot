// The calc's Board on @w40k/board's BoardUI (one board, the planner -> BoardUI move; lazy; the default since P5,
// ?board=legacy the calc's own board for one release): a PlannerSession over the calc planner's own hooks (boardview.mjs plannerHooks),
// so every drop, undo and redo is the calc's; the table (terrain, zones, objectives) is the calc's official layout as
// an engine state (enginegeo.mjs calcEngineState, D2), drawn in the calc's look (calcTheme). The board and its camera
// (pan, pinch, wheel) are BoardUI's. The calc's own board stays the default meanwhile.
import { BoardUI } from '@w40k/board/interact';
import { PlannerSession } from '@w40k/board/planner-session';
import { createEngineContext } from '@w40k/engine/engine-context';
import { loadEngineTables } from './enginedata.mjs';
import { calcEngineState } from './enginegeo.mjs';

let inst = null;   // { key, ui, session, boardEl, panelEl }

/**
 * Mount (or re-attach) the BoardUI board in `host`. `key`: what the table depends on (layout + deployment); a new key
 * builds a new table. `hooks`: plannerHooks(); `table`: a CalcLiveTable of the step (its units are replaced by the
 * planner's); `theme`: the BoardTheme; `rotation`: the calc's quarter turn (0 / 90 / 180 / 270). Returns the instance.
 */
export async function mountBoardUi({ host, key, hooks, table, theme, rotation = 0, mapOpacity = null }) {
  if (!inst || inst.key !== key) {
    inst?.ui?.destroy?.();
    const data = await loadEngineTables();
    // (the table's map only: the units are the planner's, so no army unit is mapped onto it)
    // (a side whose army the engine cannot take, e.g. the practice opponent, borrows the other side's: no unit is used)
    const army = table.sides.A.army ?? table.sides.B.army ?? { units: {} };
    const side = (X) => ({ ...table.sides[X], army: table.sides[X].army ?? army, units: [] });
    const mapOnly = { ...table, sides: { A: side('A'), B: side('B') }, tokens: {} };
    const { state, warnings } = calcEngineState(mapOnly, 'calc-board-ui');
    state.units ??= {};
    for (const w of warnings) console.warn(`[board-ui] table: ${w}`);
    const ctx = createEngineContext(data, { initialState: structuredClone(state), rng: { testModeSeed: 1, counter: 0 } });
    const session = new PlannerSession(hooks, ctx, state);
    const boardEl = document.createElement('div');
    boardEl.id = 'board-ui';
    boardEl.className = 'board-ui';
    const panelEl = document.createElement('div');
    panelEl.id = 'board-ui-panel';
    panelEl.hidden = true;   // the calc's own panels (selection, tools, undo) stay; BoardUI's is not shown
    const ui = new BoardUI({ board: boardEl, panel: panelEl, session, caption: () => '', hud: false, phaseEnds: 'panel', surface: 'flat', scatter: false, prompts: false, autoActions: false, rotation, svgAttrs: 'id="board-svg"', panMargin: 0.25, minZoom: 1 / 1.6, zonesAlways: true, ...(theme ? { theme } : {}), ...(mapOpacity ? { mapOpacity } : {}) });
    // the calc writes each unit's name over its bases (with ⏩ / ⚔ / its enhancement): BoardUI's own plates start hidden (N shows them)
    ui.setUnitLabels(false);
    inst = { key, ui, session, boardEl, panelEl };
    console.log(`[board-ui] mounted: ${hooks.units().length} units, layout ${key}`);
  }
  if (inst.boardEl.parentElement !== host) host.replaceChildren(inst.boardEl, inst.panelEl);
  return inst;
}

/** Re-attach the board built for `key` into `host` (a re-render made a new host), at once; false when it needs a mount. */
export function attachBoardUi(host, key) {
  if (!inst || inst.key !== key) return false;
  if (inst.boardEl.parentElement !== host) host.replaceChildren(inst.boardEl, inst.panelEl);
  return true;
}

/**
 * The calc's table changed (a move, an undo, a step, a selection): redraw from the planner, with the calc's overlays
 * (`layers`: @w40k/board BoardLayers, the calc's markup in inches) when given.
 */
export function refreshBoardUi(layers = null, rotation = null) {
  if (!inst) return false;
  inst.session.refresh();
  if (layers) inst.ui.setLayers(layers);
  // the calc's quarter turn (🔄) = BoardUI's view rotation (a turn re-renders and fits the view again)
  if (rotation !== null && inst.ui.viewRotation !== rotation) inst.ui.setRotation(rotation);
  else inst.ui.render();
  return true;
}

/**
 * The calc's ＋ / － / ⤢ buttons on BoardUI's camera. `z`: the calc's factor on the view's width (0.7 = in, 1.4 = out,
 * 0 = fit the board); `at`: a board point in inches to zoom in about (the selected unit, as the calc's own board does).
 */
export function zoomBoardUi(z, at = null) {
  if (!inst) return false;
  if (!z) { inst.ui.fitBoard(); return true; }
  let cx, cy;
  const svg = inst.boardEl.querySelector('svg');
  if (at && svg && z < 1) {
    const pt = svg.createSVGPoint();
    pt.x = at.x * 40; pt.y = at.y * 40;
    const q = pt.matrixTransform(svg.getScreenCTM());
    cx = q.x; cy = q.y;
  }
  inst.ui.zoomAt(1 / z, cx, cy);
  return true;
}

/** For the e2e: the instance (session.unitIdOf / tokenOf, ui camera). */
export function boardUiInstance() { return inst; }
