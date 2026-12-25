export { applyChanges, applyReverse, applyStateChanges, applyStrictOps, cloneValue } from './diff.ts';
export { appliedView, owned, ownedFreezeEnabled, scratchState } from './diff.ts';
export { cloneForState, cloneStructured } from './structured-clone.ts';
export type { Change, ChangeOp, ReverseOp, Segment, StrictOp, DiffIssue, ApplyResult } from './diff.ts';
export { godotIsValidInt, godotToInt, splitPath, joinPath, isDict } from './paths.ts';
export type { CoreEvent, DecisionKind, EngineEvent, EngineEventType, RulesEvent } from './events.ts';
export { PhaseRegistry, createContext, seatsFromState, DEFAULT_OPTIONS } from './registry.ts';
export type {
  Action,
  CoreHooks,
  EngineContext,
  EngineOptions,
  PhaseHandler,
  PhaseStepResult,
  ProcessResult,
  SeatConfig,
  State,
  TurnEndingHook,
  Validation,
} from './registry.ts';
export { Tx } from './tx.ts';
export { gameLog, gameLogLinesOf, gameLogLineText } from './game-log.ts';
export type { GameLogLine } from './game-log.ts';
export { boardShare, boardShareShared, boardSource } from './board-share.ts';
export { stateEpoch, bumpStateEpoch, trackState, isTrackedState, isPipelineState, isContentTracked, terrainVersion, enterPipeline, exitPipeline, withEpochCaches, setEpochAuditHooks } from './epoch.ts';
export type { EpochAuditHooks } from './epoch.ts';
export { installEpochAudit, AUDIT_UNREAD_KEYS } from './epoch-audit.ts';
export type { EpochAudit, EpochAuditFailure } from './epoch-audit.ts';
export type { AppliedBatch, BatchSource, TxObserver } from './tx.ts';
export * as queries from './queries.ts';
export { addActionToPhaseLog, commitPhaseLogToHistory } from './history.ts';
export {
  checkDeploymentAlternation,
  onActionTaken,
  onPhaseChanged,
  onPhaseCompleted,
  setActivePlayer,
  applyFirstTurnPlayer,
  DEPLOYMENT_ALTERNATION_ACTIONS,
} from './turn-order.ts';
export {
  nextPhase,
  transitionToPhase,
  advanceToNextPhase,
  completePhase,
  handleGameEnd,
  enterPhase,
  runDeferredCompletions,
  PHASE_SCOPED_UNIT_FLAGS,
} from './phase-machine.ts';
export { orderedTurnEndingHooks, runTurnEndingHooks } from './hooks.ts';
export { dispatch, endOfFrame, startPhase, undo } from './pipeline.ts';
export type { DispatchResult, DispatchFailure, DispatchObserver, DispatchOptions } from './pipeline.ts';
export { jsonTextEqual } from './json-text-equal.ts';
