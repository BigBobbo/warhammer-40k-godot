// @w40k/board — SVG board renderer (plan Phase 5.1). See README.md.
export { boardView, PX_PER_INCH } from './view.ts';
export type { BaseView, BoardView, ModelView, ObjectiveView, TerrainView, UnitView, ViewOptions, ZoneView } from './view.ts';
export { renderBoardSvg, DEFAULT_COLORS, n as svgNumber, esc as svgEscape } from './svg.ts';
export type { SvgOptions } from './svg.ts';
export { stateAtAction, actionCount, actionLabel, PHASE_NAMES } from './bundle.ts';
export type { BundleLike } from './bundle.ts';
export { stateBeforeAction, firstActionInPhase } from './bundle.ts';
export { availableActionsFor, actionsForUnit, actionUnit, describeAction } from './actions.ts';
export type { AvailableActions } from './actions.ts';
export { unitMoveActions } from './move.ts';
export { LiveSession, liveSessionFromBundle } from './session.ts';
export type { BoardSession, ContextFactory, DispatchOutcome, EngineTables, HistoryEntry, LiveSessionOptions, Prologue, Verdict } from './session.ts';
export * as flows from './flows.ts';
export * as setup from './setup.ts';
export type { SaveFile, SessionRecipe, NewGameConfig, SetupTables } from './setup.ts';
export { NetBoardSession } from './net-session.ts';
export type { NetClientLike, NetMessage } from './net-session.ts';
export type { RoomDecision } from './session.ts';
