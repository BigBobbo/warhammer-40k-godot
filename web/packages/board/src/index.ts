// @w40k/board — SVG board renderer (plan Phase 5.1). See README.md.
export { boardView, PX_PER_INCH } from './view.ts';
export type { BaseView, BoardView, ModelView, ObjectiveView, TerrainView, UnitView, ViewOptions, ZoneView } from './view.ts';
export { renderBoardSvg, DEFAULT_COLORS, n as svgNumber, esc as svgEscape } from './svg.ts';
export type { SvgOptions } from './svg.ts';
export { stateAtAction, actionCount, actionLabel, PHASE_NAMES } from './bundle.ts';
export type { BundleLike } from './bundle.ts';
