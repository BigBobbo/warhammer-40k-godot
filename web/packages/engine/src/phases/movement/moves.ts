// MovementPhase.gd core move loop (checklist 2.12): BEGIN_NORMAL_MOVE /
// BEGIN_FALL_BACK (+ the 09.07 fall-back modes), SET_MODEL_DEST,
// STAGE_MODEL_MOVE, BEGIN_MODEL_DRAG, UNDO_LAST_MODEL_MOVE, RESET_UNIT_MOVE,
// CONFIRM_UNIT_MOVE (+ post-move prompts and windows), REMAIN_STATIONARY,
// LOCK_MOVEMENT_MODE, SET_ADVANCE_BONUS, SET_TAKE_TO_SKIES, APPLY_PIVOT_COST,
// the selected-to-move / ended-move windows. Lines 163-268, 600-1024,
// 1171-1258, 2121-2164, 2845-3933, 3975-4105, 5642-5808, 7192-7275, 9214-9360.
//
// Statement order is Godot's (RNG draws, diff order). Signals become events or
// are dropped where only the UI listened (model_drop_*, unit_move_*).

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, State } from '../../core/registry.ts';
import type { V } from '../../compat/f32.ts';
import { vec, sub, add } from '../../compat/f32.ts';
import { str as gdStr } from '../../compat/format.ts';
import { UnitStatus } from '../../state/schema.ts';
import { godotDefect } from '../../engine/defects.ts';
import { ownMoveDifference, unitMove, pivotValueForUnit } from '../../rules/movement.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import { takeToSkiesModifier } from '../../rules/movetypes/basic.ts';
import type { MoveEnv } from '../../rules/movetypes/common.ts';
import { isSuperHeavyWalker } from '../../rules/unit-abilities.ts';
import { isUnitEngaged, isUnitUnengaged, checkUnitsInEngagementRange, isTargetWithinRangeInches } from '../../rules/engagement.ts';
import { nearestFreeSpot } from '../../geometry/measure.ts';
import { toIn, toPx } from '../../compat/f32.ts';
import { openStratagemWindow, openStratagemWindows, finishWindowFollowup } from '../../engine/windows/queue.ts';
import { confirmOrk11eReactiveMove, resetKeepsReactiveMove } from './reactive-normal.ts';
import { getPendingStratagemWindowDecider, hasPendingStratagemWindow, base as windowBase } from '../../engine/windows/state.ts';
import { applyMortalWounds11e } from '../../damage/allocation.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { unported } from '../unported.ts';
import { engineAutoPreference } from '../../damage/casualty-preference.ts';
import { mortalWoundsAfterFnp } from '../../damage/fnp.ts';
import { forceBattleShockTest } from '../../abilities/faction.ts';
import { currentPlayer, getUnit, isEmpty, payloadRngSeed } from '../base.ts';
import { unitIsAircraft } from '../setup/queries.ts';
import { geomModel } from '../setup/placement.ts';
import { result, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { modelsOverlapPx } from '../setup/placement.ts';
import { checkUnitCoherency, oneGroup } from '../../rules/coherency.ts';
import { rideAlong } from '../../rules/ride-along.ts';
import {
  alive,
  checkDenseTerrainGate,
  startsInDense,
  checkEngagementRangeAtPosition,
  checkModelsCoherency,
  distanceInches,
  getModelIndex,
  getModelInUnit,
  isPositionInEngagementRange,
  keywordsOf,
  MOVEMENT_CAP_EPSILON,
  modelPos,
  o6MovesThroughModels,
  overlapsWallAt,
  pathCrossesEnemy,
  pathCrossesEnemyBases,
  pathCrossesMonsterVehicleBases,
  posDict,
  positionIntersectsTerrain,
  positionOutsideBoardBounds,
  positionOverlapsOtherModels,
  terrainRuleKeywords,
  toV,
  unitHasFly,
  movementTerrainPenaltyMp,
} from './geometry.ts';
import { activeMoves, appendDiceLog, eraseMove, getMove, hasMove, ml, mlGet, putMove, setMl } from './local.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Dict } from './local.ts';
import { checkFireOverwatchOpportunity, checkKrumpAndRunOpportunity, checkScatterOpportunity, confirmScatterMove } from './reactive.ts';
import { effectiveLeadership } from './leadership.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { owned } from '../../core/diff.ts';

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const valid = (): { valid: true; errors: string[] } => ({ valid: true, errors: [] });
const invalid = (...errors: string[]): { valid: false; errors: string[] } => ({ valid: false, errors });

/** The MoveEnv the 11e move-type templates read (engagement from item 2.2). */
export function moveEnv(m: MCtx): MoveEnv {
  return {
    ctx: m.ctx,
    state: m.state,
    eng: {
      checkUnitsInEngagementRange: (u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board),
      isUnitEngaged: (id: string, board: Dict) => isUnitEngaged(id, board),
      isUnitUnengaged: (id: string, board: Dict) => isUnitUnengaged(id, board),
      isTargetWithinRangeInches: (a: Dict, t: Dict, inches: number) => isTargetWithinRangeInches(a, t, inches),
      hasLosToTargetUnit: () => {
        throw new Error('movement: _has_los_to_target_unit is not used by the movement templates');
      },
    },
  };
}

/** MovementPhase.get_unit_movement. */
export function unitMovement(m: MCtx, unit: Dict): number {
  return unitMove({ ctx: m.ctx, state: m.state }, unit);
}

/** The active move's distance for the models of `owner` (the unit itself, or a leader with another M). */
function capFor(m: MCtx, unitId: string, md: Dict, owner: string): number {
  const cap = Number(md.move_cap_inches ?? 0);
  // GODOT DEFECT MIXED-MOVE (copied): a leader goes as far as its unit does. Fixed (03.01.01): each model has its own M. A
  // move of a set distance (a reactive or surge move) is the same for everyone.
  if (owner === unitId || truthy(md.is_reactive_move ?? false) || gdStr(md.mode ?? '') === 'SURGE' || godotDefect(m.ctx, 'MIXED-MOVE')) return cap;
  return cap + ownMoveDifference({ ctx: m.ctx, state: m.state }, getUnit(m.state, unitId), getUnit(m.state, owner));
}

const cannotTakeToSkies = (m: MCtx, unitId: string): boolean => m.ctx.codex.any('cannot_take_to_skies', { ctx: m.ctx, state: m.state }, unitId);

/** The fresh move_data every BEGIN_* builds (keys as Godot). */
function newMoveData(mode: string, extra: Dict, cap: number, pivot: number): Dict {
  return {
    mode,
    ...extra,
    mode_locked: false,
    completed: false,
    move_cap_inches: cap,
    advance_roll: 0,
    model_moves: [],
    staged_moves: [],
    original_positions: {},
    original_rotations: {},
    model_distances: {},
    dice_rolls: [],
    pivot_value: pivot,
    pivot_cost_applied: false,
    group_moves: [],
    group_selection: [],
    group_formation: {},
  };
}

// ── validation ─────────────────────────────────────────────────────────

/** MovementPhase._validate_begin_normal_move (also BEGIN_ADVANCE). */
export function validateBeginNormalMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return invalid('Unit not found: ' + unitId);
  if ((unit.owner ?? 0) != currentPlayer(m.state)) return invalid('Unit does not belong to active player');
  if (unit.embarked_in !== null && unit.embarked_in !== undefined) return { valid: false, errors: ['Unit is embarked - must disembark first'], show_disembark: true };
  if (unit.attached_to !== null && unit.attached_to !== undefined) return invalid('Attached character moves with its bodyguard unit');
  if ((unit.status ?? 0) != UnitStatus.DEPLOYED) return invalid('Unit is not deployed');
  if (unitIsAircraft(m.state, unitId)) return invalid('AIRCRAFT can only make ingress moves');
  if (truthy(unit.flags?.moved ?? false)) return invalid('Unit has already moved this phase');
  if (Object.prototype.hasOwnProperty.call(ml(m.state)._normal_moves_this_phase ?? {}, unitId)) {
    logPhase(m, () => `Normal move denied for ${unitId}: already made a Normal move this phase`);
    return invalid('Unit has already made a Normal move this phase');
  }
  if (truthy(unit.flags?.cannot_move ?? false)) return invalid('Unit cannot move (disembarked from transport that moved)');
  const el = getMoveType('normal')!.eligible(moveEnv(m), unitId, m.state);
  if (!el.eligible) return invalid(...el.reasons);
  const arrived = Number(unit.arrived_from_reserves_turn ?? -1);
  if (arrived >= 0 && arrived === Number(m.state.meta?.battle_round ?? 1)) return invalid('Unit arrived from reserves this turn and cannot move further');
  return valid();
}

/** MovementPhase._validate_begin_fall_back. */
export function validateBeginFallBack(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return invalid('Unit not found: ' + unitId);
  if ((unit.owner ?? 0) != currentPlayer(m.state)) return invalid('Unit does not belong to active player');
  if ((unit.status ?? 0) != UnitStatus.DEPLOYED) return invalid('Unit is not deployed');
  if (unitIsAircraft(m.state, unitId)) return invalid('AIRCRAFT can only make ingress moves');
  if (truthy(unit.flags?.moved ?? false)) return invalid('Unit has already moved this phase');
  const el = getMoveType('fall_back')!.eligible(moveEnv(m), unitId, m.state);
  if (!el.eligible) return invalid(...el.reasons);
  const arrived = Number(unit.arrived_from_reserves_turn ?? -1);
  if (arrived >= 0 && arrived === Number(m.state.meta?.battle_round ?? 1)) return invalid('Unit arrived from reserves this turn and cannot move further');
  return valid();
}

/** The shared tail of SET_MODEL_DEST / STAGE_MODEL_MOVE validation (crossing, terrain, overlap, wall, board edge). */
function validateDestination(m: MCtx, unitId: string, overlapUnitId: string, modelId: string, moveData: Dict, currentPos: V, dest: V, model: Dict, logFailures: boolean): Dict | null {
  const er = checkEngagementRangeAtPosition(m.state, unitId, modelId, dest, String(moveData.mode ?? ''));
  if (!er.valid) return invalid(...er.errors);
  const fly = unitHasFly(m.state, unitId);
  const through = o6MovesThroughModels(m.ctx, m.state, unitId, moveData);
  if (['NORMAL', 'ADVANCE'].includes(String(moveData.mode ?? '')) && !fly && !through) {
    if (pathCrossesEnemyBases(m.ctx, m.state, currentPos, dest, unitId, model)) {
      logPhase(m, '  FAILED: Path crosses enemy model base (Normal/Advance cannot move through enemies)');
      return invalid('Cannot move through enemy models during Normal Move or Advance');
    }
  }
  if (!fly && !through) {
    if (pathCrossesMonsterVehicleBases(m.ctx, m.state, currentPos, dest, unitId, model)) {
      logPhase(m, '  FAILED: Path crosses friendly/enemy Monster/Vehicle model base');
      return invalid('Cannot move through Monster or Vehicle models');
    }
  }
  if (positionIntersectsTerrain(m.state, dest, model)) return invalid('Position intersects impassable terrain');
  if (positionOverlapsOtherModels(m.ctx, m.state, overlapUnitId, modelId, dest, model)) return invalid('Cannot end move on top of another model');
  if (overlapsWallAt(m.ctx, m.state, model, dest, terrainRuleKeywords(m.state, unitId, moveData))) {
    if (logFailures) logPhase(m, '  FAILED: Model would end move overlapping a wall');
    return invalid('Cannot end move overlapping a wall');
  }
  if (positionOutsideBoardBounds(m.state, dest, model)) {
    if (logFailures) logPhase(m, '  FAILED: Model would extend beyond board edge');
    return invalid('Model cannot be placed beyond the board edge');
  }
  return null;
}

/** MovementPhase._validate_set_model_dest. */
export function validateSetModelDest(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  const dest = (payload.dest ?? []) as unknown[];
  if (unitId === '' || modelId === '' || !Array.isArray(dest) || dest.length !== 2) return invalid('Missing required fields');
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  const moveData = activeMoves(m.state)[unitId] as Dict;
  const destV = vec(Number(dest[0]), Number(dest[1]));
  const model = getModelInUnit(m.state, unitId, modelId);
  if (isEmpty(model)) return invalid('Model not found in unit');
  const current = modelPos(model);
  const gate = checkDenseTerrainGate(m.ctx, m.state, unitId, moveData, current, destV, model);
  if (!gate.valid) return gate;
  const effective = distanceInches(current, destV) + movementTerrainPenaltyMp(m.ctx, m.state, current, destV, unitId);
  const cap = Number(moveData.move_cap_inches ?? 0);
  if (effective > cap + MOVEMENT_CAP_EPSILON) return invalid(`Move exceeds cap: ${effective.toFixed(1)}" > ${cap.toFixed(1)}"`);
  return validateDestination(m, unitId, unitId, modelId, moveData, current, destV, model, false) ?? valid();
}

/** The unit owning model_id for a STAGE_MODEL_MOVE (source hint, the unit, then attached characters). */
function stageModelOwner(state: State, unitId: string, modelId: string, sourceUnitId: string): { model: Dict; owner: string } {
  let model: Dict = {};
  let owner = unitId;
  if (sourceUnitId !== '') {
    model = getModelInUnit(state, sourceUnitId, modelId);
    if (!isEmpty(model)) owner = sourceUnitId;
  }
  if (isEmpty(model)) model = getModelInUnit(state, unitId, modelId);
  if (isEmpty(model)) {
    for (const cid of (getUnit(state, unitId).attachment_data?.attached_characters ?? []) as string[]) {
      model = getModelInUnit(state, String(cid), modelId);
      if (!isEmpty(model)) {
        owner = String(cid);
        break;
      }
    }
  }
  return { model, owner };
}

/** The staged position of a model in this move (null when it has none). */
function stagedPos(moveData: Dict, unitId: string, modelId: string, owner: string): V | null {
  for (const sm of (moveData.staged_moves ?? []) as Dict[]) {
    if (sm.model_id === modelId && gdStr(sm.model_source_unit_id ?? unitId) === owner) return toV(sm.dest);
  }
  return null;
}

/** The way a staged model faces in this move (null when it is not staged, or was not turned). */
function stagedRotation(moveData: Dict, unitId: string, modelId: string, owner: string): number | null {
  for (const sm of (moveData.staged_moves ?? []) as Dict[]) {
    if (sm.model_id === modelId && gdStr(sm.model_source_unit_id ?? unitId) === owner) return Number.isFinite(Number(sm.rotation)) ? Number(sm.rotation) : null;
  }
  return null;
}

/** MovementPhase._validate_stage_model_move. */
export function validateStageModelMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  const dest = (payload.dest ?? []) as unknown[];
  if (unitId === '' || modelId === '' || !Array.isArray(dest) || dest.length !== 2) return invalid('Missing required fields');
  if (!hasMove(m.state, unitId)) {
    logPhase(m, () => `ERROR: No active move for unit ${unitId}. Active moves: ${JSON.stringify(Object.keys(activeMoves(m.state)))}`);
    return invalid('No active move for unit');
  }
  const moveData = activeMoves(m.state)[unitId] as Dict;
  const destV = vec(Number(dest[0]), Number(dest[1]));
  const { model: stored, owner } = stageModelOwner(m.state, unitId, modelId, gdStr(payload.model_source_unit_id ?? ''));
  if (isEmpty(stored)) return invalid('Model not found in unit');
  // Godot's _validate_stage_model_move checks the base at its STORED rotation and ignores payload.rotation, which
  // only CONFIRM_UNIT_MOVE writes. Its MovementController writes a Q/E / right-drag turn into the GameState model
  // first (_apply_rotation_to_model), so a human's turned base is the stored one; the AI stages with rotation 0.0
  // (AIPlayer.gd) and its oval is checked at the old angle, then ends at 0. The board's turn travels in the payload.
  // GODOT DEFECT Y3-STAGE-ROT fixed: the base is checked at the rotation it ends the move with (payload.rotation).
  const turned = Object.prototype.hasOwnProperty.call(payload, 'rotation') && Number.isFinite(Number(payload.rotation));
  const model = turned && !godotDefect(m.ctx, 'Y3-STAGE-ROT') ? { ...stored, rotation: Number(payload.rotation) } : stored;
  const key = `${owner}:${modelId}`;
  let current = stagedPos(moveData, unitId, modelId, owner);
  if (current === null) current = modelPos(model);
  const op = (moveData.original_positions ?? {})[key];
  const original = op !== undefined ? toV(op) : current;
  let gate = checkDenseTerrainGate(m.ctx, m.state, unitId, moveData, current, destV, model);
  // GODOT DEFECT Y3-STAGE-ROT, the other half. 03: a move is straight lines and rotations in any order. The way is clear when it is so turned at the start or turned at
  // the end; a base that the turn itself would put in a wall has to go first (that check lets a base out of the piece it is in).
  if (model !== stored && !godotDefect(m.ctx, 'Y3-STAGE-ROT')) {
    const facing = stagedRotation(moveData, unitId, modelId, owner) ?? Number(stored.rotation ?? 0);
    const before = { ...stored, rotation: facing };
    if (facing !== Number(model.rotation) && (!gate.valid || (startsInDense(m.ctx, m.state, unitId, moveData, current, model) && !startsInDense(m.ctx, m.state, unitId, moveData, current, before)))) {
      gate = checkDenseTerrainGate(m.ctx, m.state, unitId, moveData, current, destV, before);
    }
  }
  if (!gate.valid) {
    logPhase(m, () => `  FAILED: ${JSON.stringify(gate.errors)}`);
    return gate;
  }
  let total = distanceInches(original, destV);
  const penalty = movementTerrainPenaltyMp(m.ctx, m.state, original, destV, unitId);
  total += penalty;
  let cap = capFor(m, unitId, moveData, owner);
  if (truthy(moveData.pivot_cost_applied ?? false)) cap -= Number(moveData.pivot_value ?? 0.0);
  if (total > cap + MOVEMENT_CAP_EPSILON) {
    logPhase(m, () => `  FAILED: Distance ${total.toFixed(1)}" exceeds cap ${cap.toFixed(1)}"`);
    return invalid(`Model ${modelId} would exceed movement cap: ${total.toFixed(1)}" > ${cap.toFixed(1)}"`);
  }
  return validateDestination(m, unitId, owner, modelId, moveData, current, destV, model, true) ?? valid();
}

/** MovementPhase._begin_model_drag_owner. */
function beginModelDragOwner(state: State, unitId: string, modelId: string, sourceUnitId: string): string {
  const attached = (getUnit(state, unitId).attachment_data?.attached_characters ?? []) as unknown[];
  if (sourceUnitId !== '' && (sourceUnitId === unitId || attached.includes(sourceUnitId))) {
    if (!isEmpty(getModelInUnit(state, sourceUnitId, modelId))) return sourceUnitId;
  }
  if (!isEmpty(getModelInUnit(state, unitId, modelId))) return unitId;
  for (const c of attached) if (!isEmpty(getModelInUnit(state, gdStr(c), modelId))) return gdStr(c);
  return '';
}

/** MovementPhase._validate_begin_model_drag. */
export function validateBeginModelDrag(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  if (unitId === '' || modelId === '') return invalid('Missing required fields (actor_unit_id, payload.model_id)');
  if (!hasMove(m.state, unitId)) return invalid(`No active move for unit ${unitId} — begin its move first`);
  const md = activeMoves(m.state)[unitId] as Dict;
  if (truthy(md.completed ?? false) || gdStr(md.mode ?? '') === 'REMAIN_STATIONARY') return invalid(`Unit ${unitId} has no move left to drag`);
  const owner = beginModelDragOwner(m.state, unitId, modelId, gdStr(payload.model_source_unit_id ?? ''));
  if (owner === '') return invalid(`Model ${modelId} is not a model of ${unitId} or a character attached to it`);
  if (!alive(getModelInUnit(m.state, owner, modelId))) return invalid(`Model ${modelId} is destroyed`);
  return valid();
}

/** MovementPhase._validate_undo_last_model_move. */
export function validateUndoLastModelMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  const md = activeMoves(m.state)[unitId] as Dict;
  if ((md.model_moves ?? []).length === 0 && (md.staged_moves ?? []).length === 0) return invalid('No model moves to undo');
  return valid();
}

/** MovementPhase._validate_reset_unit_move. */
export function validateResetUnitMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  return valid();
}

/** MovementPhase._validate_unit_coherency_after_move (staged destinations, bodyguard models only). */
function validateUnitCoherencyAfterMove(m: MCtx, unitId: string, moveData: Dict): Dict {
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return invalid('Unit not found');
  // GODOT DEFECT COHERENCY-LEADER-MOVE: Godot leaves the leader out, takes its "m1" for the unit's own, and forgets that a base was turned
  if (!godotDefect(m.ctx, 'COHERENCY-LEADER-MOVE')) return wholeUnitCoherency(m, unitId, unit, moveData);
  const aliveModels = ((unit.models ?? []) as Dict[]).filter(alive);
  if (aliveModels.length <= 1) return valid();
  const staged: Dict = {};
  for (const sm of (moveData.staged_moves ?? []) as Dict[]) staged[sm.model_id] = sm.dest;
  const finals = aliveModels.map((mo) => {
    const fm = { ...mo };
    const id = mo.id ?? '';
    if (Object.prototype.hasOwnProperty.call(staged, id)) fm.position = staged[id];
    return fm;
  });
  return checkModelsCoherency(m.ctx, finals);
}

/** 03.03, 19.01: where the whole Attached unit will stand once the move is confirmed, as it was turned. */
function wholeUnitCoherency(m: MCtx, unitId: string, unit: Dict, moveData: Dict): Dict {
  const staged = (moveData.staged_moves ?? []) as Dict[];
  const ids = [unitId, ...((unit.attachment_data?.attached_characters ?? []) as unknown[]).map(gdStr)];
  const last = (owner: string, id: string): Dict | undefined => staged.filter((sm) => gdStr(sm.model_id) === id && gdStr(sm.model_source_unit_id ?? unitId) === owner).at(-1);
  // whoever nobody placed goes along with the others (moveAttachedCharacters, processConfirmUnitMove)
  const own = staged.find((sm) => gdStr(sm.model_source_unit_id ?? unitId) === unitId);
  const lead = own ?? staged[0];
  const shift = lead?.from && lead.dest ? sub(toV(lead.dest), toV(lead.from)) : vec(0, 0);
  const placed: Dict[] = [];
  const riders: Dict[] = [];
  for (const id of ids) {
    for (const mo of ((getUnit(m.state, id).models ?? []) as Dict[]).filter(alive)) {
      if (mo.position === null || mo.position === undefined) continue;
      const sm = last(id, gdStr(mo.id ?? ''));
      if (sm) placed.push({ ...mo, position: posDict(toV(sm.dest)), rotation: Number.isFinite(Number(sm.rotation)) ? Number(sm.rotation) : mo.rotation });
      else if (staged.length > 0 && (id !== unitId || !own)) riders.push({ ...mo, position: posDict(vec(toV(mo.position).x + shift.x, toV(mo.position).y + shift.y)) });
      else placed.push(mo);
    }
  }
  const all = checkModelsCoherency(m.ctx, [...placed, ...riders]);
  // one that goes along looks for a place in reach of its unit, so the ones that were placed may also do on their own
  return all.valid || riders.length === 0 || !own ? all : checkModelsCoherency(m.ctx, placed);
}

/** MovementPhase._validate_confirm_unit_move. */
export function validateConfirmUnitMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  const md = activeMoves(m.state)[unitId] as Dict;
  if (md.mode === 'FALL_BACK') {
    for (const mm of (md.model_moves ?? []) as Dict[]) {
      if (isPositionInEngagementRange(m.state, unitId, mm.model_id, toV(mm.dest))) return invalid(`Model ${gdStr(mm.model_id)} would still be in engagement range`);
    }
  }
  const coh = validateUnitCoherencyAfterMove(m, unitId, md);
  if (!coh.valid) return invalid(...coh.errors);
  return valid();
}

/** MovementPhase._validate_remain_stationary. */
export function validateRemainStationary(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return invalid('Unit not found');
  if (truthy(unit.flags?.moved ?? false)) return invalid('Unit has already acted this phase');
  return valid();
}

/** MovementPhase._validate_lock_movement_mode. */
export function validateLockMovementMode(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('Unit has not begun movement');
  if (truthy(activeMoves(m.state)[unitId].mode_locked ?? false)) return invalid('Movement mode already locked');
  return { valid: true };
}

/** MovementPhase._validate_set_advance_bonus. */
export function validateSetAdvanceBonus(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('Unit has not begun movement');
  if ((activeMoves(m.state)[unitId].mode ?? '') !== 'ADVANCE') return invalid('Unit is not advancing');
  return { valid: true };
}

/** MovementPhase._validate_apply_pivot_cost. */
export function validateApplyPivotCost(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  const md = activeMoves(m.state)[unitId] as Dict;
  if (truthy(md.pivot_cost_applied ?? false)) return invalid('Pivot cost already applied for this move');
  if (Number(md.pivot_value ?? 0.0) <= 0) return invalid('Unit has no pivot cost');
  return valid();
}

/** MovementPhase._validate_set_take_to_skies (ISS-061). */
export function validateSetTakeToSkies(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return invalid('Missing actor_unit_id');
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return invalid('Unit not found: ' + unitId);
  const name = gdStr(unit.meta?.name ?? unitId);
  if (!keywordsOf(unit).includes('FLY')) return invalid(`${name} does not have the FLY keyword`);
  const enabled = truthy((action.payload as Dict | undefined)?.take_to_skies ?? false);
  if (enabled && cannotTakeToSkies(m, unitId)) return invalid(`${name} is grounded (Madcap Artillery) and cannot take to the skies`);
  if (!hasMove(m.state, unitId)) return invalid('No active move for unit');
  const md = activeMoves(m.state)[unitId] as Dict;
  if (truthy(md.completed ?? false)) return invalid('Unit has already completed its move');
  if (!['NORMAL', 'ADVANCE', 'FALL_BACK'].includes(gdStr(md.mode ?? ''))) return invalid('Take to the skies only applies to Normal, Advance and Fall Back moves');
  if (enabled === truthy(md.took_to_skies ?? false)) return valid();
  if (enabled) {
    const newCap = takeToSkiesRecomputedCap(m, unitId, md, true);
    for (const k of Object.keys(md.model_distances ?? {})) {
      const used = Number(md.model_distances[k]);
      if (used > newCap + MOVEMENT_CAP_EPSILON) return invalid(`Cannot take to the skies: a model has already moved ${used.toFixed(1)}", over the reduced ${newCap.toFixed(1)}" cap — Reset Unit first`);
    }
  } else if ((md.staged_moves ?? []).length > 0 || (md.model_moves ?? []).length > 0) {
    return invalid("Reset the unit's move before switching off Take to the skies");
  }
  return valid();
}

/** MovementPhase._take_to_skies_recomputed_cap. */
export function takeToSkiesRecomputedCap(m: MCtx, unitId: string, moveData: Dict, flying: boolean): number {
  const unit = getUnit(m.state, unitId);
  let mv = unitMovement(m, unit);
  if (flying) mv = Math.max(0.0, mv + takeToSkiesModifier(unit));
  if (gdStr(moveData.mode ?? '') === 'ADVANCE') {
    if (truthy(moveData.turbo_boost ?? false)) mv = 24.0;
    return mv + Number(moveData.advance_roll ?? 0);
  }
  return mv;
}

// ── Codex: Orks (11e) windows framed around a move (generic window framework) ─

/** MovementPhase._ork11e_move_type. */
export function moveTypeOf(mode: string): string {
  switch (mode) {
    case 'NORMAL':
      return 'normal';
    case 'ADVANCE':
      return 'advance';
    case 'FALL_BACK':
      return 'fall_back';
    case 'SURGE':
      return 'surge';
  }
  return mode.toLowerCase();
}

/**
 * MovementPhase._ork11e_open_selected_to_move_windows: unit_selected_to_move
 * (+ the opponent's enemy_selected_to_fall_back) once per unit and move type
 * per phase. Window diffs of AI uses are applied by the framework (and ride
 * window_sync_diffs), so only `paused` is returned.
 */
export function openSelectedToMoveWindows(m: MCtx, action: Action, moveType: string): boolean {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return false;
  const key = `${unitId}:${moveType}`;
  const opened = mlGet(m.state, '_ork11e_stm_opened');
  if (Object.prototype.hasOwnProperty.call(opened, key)) return false;
  opened[key] = true;
  setMl(m.tx, '_ork11e_stm_opened', opened);
  const active = currentPlayer(m.state);
  const entries = [{ player: active, window_id: 'unit_selected_to_move', ctx: { phase: 'movement', unit_id: unitId, move_type: moveType } }];
  if (moveType === 'fall_back') entries.push({ player: active === 1 ? 2 : 1, window_id: 'enemy_selected_to_fall_back', ctx: { phase: 'movement', enemy_unit_id: unitId } as Dict as never });
  const resumeCtx = { phase: 'movement', unit_id: unitId, move_type: moveType, action: cloneStructured(action) };
  if (openStratagemWindows(m.w, entries, '_resume_after_selected_to_move', resumeCtx)) {
    logPhase(m, () => `Waiting for Player ${getPendingStratagemWindowDecider(m.state)}'s stratagem decision: ${unitId} selected to make a ${moveType} move`);
    return true;
  }
  return false;
}

/** BEGIN_NORMAL_MOVE: the windows, then the move. */
export function processBeginNormalMove(m: MCtx, action: Action): ProcessResult {
  if (openSelectedToMoveWindows(m, action, 'normal')) return result(true, []);
  return processBeginNormalMoveAfterWindows(m, action);
}

/** MovementPhase._process_begin_normal_move_after_windows. */
export function processBeginNormalMoveAfterWindows(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  let moveInches = unitMovement(m, unit);
  const payload = (action.payload ?? {}) as Dict;
  let tookToSkies = false;
  if (truthy(payload.take_to_skies ?? false) && keywordsOf(unit).includes('FLY') && !cannotTakeToSkies(m, unitId)) {
    tookToSkies = true;
    const flyMod = takeToSkiesModifier(unit);
    moveInches = Math.max(0.0, moveInches + flyMod);
    logPhase(m, () => `[11e] ${unitId} takes to the skies: cap ${moveInches}" (${flyMod >= 0 ? '+' : ''}${flyMod.toFixed(1)}"), may move through models and terrain`);
  }
  const shwMobile = truthy(payload.shw_mobile_gamble ?? false) && isSuperHeavyWalker(unit);
  const pivot = pivotValueForUnit(unit);
  putMove(m.tx, unitId, newMoveData('NORMAL', { took_to_skies: tookToSkies, shw_mobile: shwMobile }, moveInches, pivot));
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'NORMAL' } });
  logPhase(m, () => `Beginning normal move for ${gdStr(unit.meta?.name ?? unitId)} (M: ${Math.trunc(moveInches)}")`);
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: moveInches },
    { op: 'set', path: `units.${unitId}.flags.movement_active`, value: true },
  ];
  checkFireOverwatchOpportunity(m, unitId, 'normal move start');
  return result(true, changes);
}

/** BEGIN_FALL_BACK: unit_selected_to_move, then the opponent's enemy_selected_to_fall_back, then the move. */
export function processBeginFallBack(m: MCtx, action: Action): ProcessResult {
  if (openSelectedToMoveWindows(m, action, 'fall_back')) return result(true, []);
  return processBeginFallBackAfterWindows(m, action);
}

/** MovementPhase._process_begin_fall_back_after_windows (+ ISS-040 11e fall-back modes, 06.03 hazards). */
export function processBeginFallBackAfterWindows(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  let moveInches = unitMovement(m, unit);
  const payload = (action.payload ?? {}) as Dict;
  let tookToSkies = false;
  if (truthy(payload.take_to_skies ?? false) && keywordsOf(unit).includes('FLY') && !cannotTakeToSkies(m, unitId)) {
    tookToSkies = true;
    const flyMod = takeToSkiesModifier(unit);
    moveInches = Math.max(0.0, moveInches + flyMod);
    logPhase(m, () => `[11e] ${unitId} takes to the skies: cap ${moveInches}" (${flyMod >= 0 ? '+' : ''}${flyMod.toFixed(1)}"), may move through models and terrain`);
  }
  const shwMobile = truthy(payload.shw_mobile_gamble ?? false) && isSuperHeavyWalker(unit);
  const pivot = pivotValueForUnit(unit);
  const md = newMoveData('FALL_BACK', { took_to_skies: tookToSkies, shw_mobile: shwMobile }, moveInches, pivot);
  // "battle_shocked": unit.status_effects.battle_shocked (Godot reads status_effects, a Dictionary .get on it)
  const se = unit.status_effects;
  md.battle_shocked = se !== null && typeof se === 'object' && !Array.isArray(se) ? (se.battle_shocked ?? false) : false;
  logPhase(m, () => `Beginning fall back for ${gdStr(unit.meta?.name ?? unitId)} (M: ${Math.trunc(moveInches)}")`);
  const hazardChanges: Change[] = [];
  const env = moveEnv(m);
  const tmpl = getMoveType('fall_back')!;
  const sel = tmpl.selectMode(env, unitId, m.state);
  let mode = gdStr(payload.fall_back_mode ?? sel.mode);
  if (!sel.available.includes(mode)) mode = gdStr(sel.mode);
  md.fall_back_mode = mode;
  logPhase(m, () => `[11e] Fall-back mode for ${unitId}: ${mode} (available: [${sel.available.map((x) => `"${x}"`).join(', ')}])`);
  if (mode === 'desperate_escape') {
    const fbCtx = tmpl.beforeMoving(env, unitId, m.state, m.ctx.seeds.make(), { mode });
    md.desperate_escape_ctx = fbCtx;
    const hz = (fbCtx.hazard ?? {}) as Dict;
    logPhase(m, () => `[11e] Desperate escape hazard rolls for ${unitId}: ${gdStr(hz.rolls ?? [])} (${Math.trunc(Number(hz.failures ?? 0))} failure(s))`);
    const henv = { ctx: m.ctx, state: m.state };
    if (m.ctx.codex.any('where_dya_fink_forces_desperate_escape', henv, unitId, m.state)) {
      md.fall_back_mode_forced_by = "WHERE D'YA FINK YOU'RE GOING?";
      logWhereDyaFinkHazards(m, unitId, hz);
    } else if (gdStr(m.ctx.codex.first('corner_the_quarry_source', henv, unitId, m.state) ?? '') !== '') {
      md.fall_back_mode_forced_by = 'Corner the Quarry';
      logPhase(m, () => `[11e] Corner the Quarry: ${unitId} must use the desperate escape mode (hazard rolls ${gdStr(hz.rolls ?? [])})`);
    } else if (gdStr(m.ctx.codex.first('savage_frenzy_source', henv, unitId, m.state) ?? '') !== '') {
      md.fall_back_mode_forced_by = 'Savage Frenzy';
      logPhase(m, () => `[11e] Savage Frenzy: ${unitId} must use the desperate escape mode (hazard rolls ${gdStr(hz.rolls ?? [])})`);
    }
    if (Math.trunc(Number(hz.failures ?? 0)) > 0) {
      let mw = Math.trunc(Number(hz.mortal_wounds ?? 0));
      mw = mortalWoundsAfterFnp(unit, mw, lazyRng(m), [], henv, false, 'desperate_escape');
      const out = applyMortalWounds11e(unit, mw, engineAutoPreference(unit, henv));
      for (const [ridx, w] of out.remaining) hazardChanges.push({ op: 'set', path: `units.${unitId}.models.${Math.trunc(Number(ridx))}.current_wounds`, value: Math.trunc(Number(w)) });
      for (const di of out.models_destroyed) {
        hazardChanges.push({ op: 'set', path: `units.${unitId}.models.${Math.trunc(Number(di))}.alive`, value: false });
        hazardChanges.push({ op: 'set', path: `units.${unitId}.models.${Math.trunc(Number(di))}.current_wounds`, value: 0 });
      }
    }
  }
  putMove(m.tx, unitId, md);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'FALL_BACK' } });
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.flags.fell_back`, value: true },
    { op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: moveInches },
    { op: 'set', path: `units.${unitId}.flags.movement_active`, value: true },
    ...hazardChanges,
  ];
  checkFireOverwatchOpportunity(m, unitId, 'fall back move start');
  return result(true, changes);
}

/**
 * MovementPhase._ork11e_log_where_dya_fink_hazards: WHERE D'YA FINK YOU'RE GOING? forced a
 * desperate escape — the phase log line, the dice_log entry and the Game Log entry (in that order).
 */
function logWhereDyaFinkHazards(m: MCtx, unitId: string, hz: Dict): void {
  const u = getUnit(m.state, unitId);
  const uname = gdStr(u.meta?.name ?? unitId);
  const failures = Math.trunc(Number(hz.failures ?? 0));
  const mws = Math.trunc(Number(hz.mortal_wounds ?? 0));
  let text = `WHERE D'YA FINK YOU'RE GOING?: ${uname} must make a desperate escape — hazard rolls ${gdStr(hz.rolls ?? [])}`;
  if (Object.hasOwn(hz, 'extra_rolls')) {
    const extra = hz.extra_rolls as unknown[];
    text += ` (incl. ${extra.length} extra MONSTER/VEHICLE roll(s) ${gdStr(extra)}${Math.trunc(Number(hz.extra_modifier ?? 0)) < 0 ? ', -1 battle-shocked' : ''})`;
  }
  text += ` — ${failures} failed, ${mws} mortal wound(s)`;
  logPhase(m, () => text);
  appendDiceLog(m.state, m.tx, { unit_id: unitId, unit_name: uname, type: "Desperate escape (WHERE D'YA FINK?)", rolls: [...((hz.rolls ?? []) as unknown[])], result: `${failures} failed — ${mws} mortal wound(s)` });
  gameLog(m.ctx, Math.trunc(Number(u.owner ?? 0)), text);
}

/** MovementPhase._process_set_model_dest (legacy single-step move). */
export function processSetModelDest(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  const dest = payload.dest as unknown[];
  const destV = vec(Number(dest[0]), Number(dest[1]));
  const md = getMove(m.state, unitId);
  const model = getModelInUnit(m.state, unitId, modelId);
  const current = modelPos(model);
  let crosses = false;
  if (md.mode === 'FALL_BACK') crosses = pathCrossesEnemy(m.ctx, m.state, current, destV, unitId);
  md.model_moves.push({ model_id: modelId, from: posDict(current), dest: posDict(destV), crosses_enemy: crosses });
  putMove(m.tx, unitId, md);
  return result(true, [{ op: 'set', path: `units.${unitId}.models.${getModelIndex(m.state, unitId, modelId)}.position`, value: owned(posDict(destV)) }]);
}

/** MovementPhase._process_stage_model_move (T-082 path-summed distance). */
export function processStageModelMove(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  const dest = payload.dest as unknown[];
  const rotation = Object.prototype.hasOwnProperty.call(payload, 'rotation') ? payload.rotation : 0.0;
  const destV = vec(Number(dest[0]), Number(dest[1]));
  m.ctx.logger.info(() => `[MovementPhase] Processing STAGE_MODEL_MOVE for model ${modelId} to (${destV.x}, ${destV.y})`);
  const md = getMove(m.state, unitId);
  const { model, owner } = stageModelOwner(m.state, unitId, modelId, gdStr(payload.model_source_unit_id ?? ''));
  const key = `${owner}:${modelId}`;
  let current = stagedPos(md, unitId, modelId, owner);
  if (current === null) {
    current = modelPos(model);
    if (!Object.prototype.hasOwnProperty.call(md.original_positions, key)) md.original_positions[key] = posDict(current);
    if (!Object.prototype.hasOwnProperty.call(md, 'original_rotations')) md.original_rotations = {};
    if (!Object.prototype.hasOwnProperty.call(md.original_rotations, key)) md.original_rotations[key] = Object.prototype.hasOwnProperty.call(model, 'rotation') ? model.rotation : 0.0;
  }
  const distIn = distanceInches(current, destV);
  let crosses = false;
  if (md.mode === 'FALL_BACK') crosses = pathCrossesEnemy(m.ctx, m.state, current, destV, unitId);
  const prior = Object.prototype.hasOwnProperty.call(md.model_distances, key) ? Number(md.model_distances[key]) : 0.0;
  const penalty = movementTerrainPenaltyMp(m.ctx, m.state, current, destV, unitId);
  const total = prior + distIn + penalty;
  md.staged_moves = (md.staged_moves as Dict[]).filter((sm) => !(sm.model_id === modelId && gdStr(sm.model_source_unit_id ?? unitId) === owner));
  md.staged_moves.push({ model_id: modelId, model_source_unit_id: owner, from: posDict(current), dest: posDict(destV), rotation, distance: distIn, total_distance: total, crosses_enemy: crosses });
  md.model_distances[key] = total;
  let cap = capFor(m, unitId, md, owner);
  if (truthy(md.pivot_cost_applied ?? false)) cap -= Number(md.pivot_value ?? 0.0);
  putMove(m.tx, unitId, md);
  m.ctx.logger.info(() => `  - Distance this segment: ${distIn}"`);
  m.ctx.logger.info(() => `  - Total distance from origin: ${total}"`);
  m.ctx.logger.info(() => `  - Remaining for this model: ${cap - total}"`);
  return result(true, [], '', {
    staged: true,
    model_distance: total,
    model_remaining: cap - total,
    model_distances: cloneStructured(md.model_distances),
    pivot_cost_applied: md.pivot_cost_applied ?? false,
    pivot_value: md.pivot_value ?? 0.0,
  });
}

/** MovementPhase._process_begin_model_drag (no state change). */
export function processBeginModelDrag(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const payload = (action.payload ?? {}) as Dict;
  const modelId = gdStr(payload.model_id ?? '');
  const owner = beginModelDragOwner(m.state, unitId, modelId, gdStr(payload.model_source_unit_id ?? ''));
  logPhase(m, () => `BEGIN_MODEL_DRAG: ${unitId} picks up ${modelId} (${owner})`);
  m.tx.emit({ type: 'phase_signal', name: 'model_drag_requested', data: { unit_id: unitId, model_id: modelId, owner_unit_id: owner } });
  return result(true, [], '', { model_id: modelId, model_source_unit_id: owner });
}

/** Resolve the unit owning a model for undo/reset (source hint, the unit, then attached characters). */
function resolveOwner(state: State, unitId: string, attached: readonly unknown[], mid: string, sourceHint = ''): { unit_id: string; index: number } {
  if (sourceHint !== '' && sourceHint !== unitId) {
    const idx = getModelIndex(state, sourceHint, mid);
    if (idx >= 0) return { unit_id: sourceHint, index: idx };
  }
  let idx = getModelIndex(state, unitId, mid);
  if (idx >= 0) return { unit_id: unitId, index: idx };
  for (const c of attached) {
    idx = getModelIndex(state, gdStr(c), mid);
    if (idx >= 0) return { unit_id: gdStr(c), index: idx };
  }
  return { unit_id: unitId, index: -1 };
}

/** "unit:model" -> [source unit, model id] as Godot splits it. */
function splitKey(key: string, unitId: string): [string, string] {
  const parts = key.split(':');
  return [parts.length > 1 ? parts[0] : unitId, parts[parts.length - 1]];
}

/** MovementPhase._process_undo_last_model_move. */
export function processUndoLastModelMove(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const md = getMove(m.state, unitId);
  const attached = (getUnit(m.state, unitId).attachment_data?.attached_characters ?? []) as unknown[];
  if ((md.staged_moves ?? []).length > 0) {
    const last = md.staged_moves.pop() as Dict;
    const modelId = gdStr(last.model_id);
    const src = gdStr(last.model_source_unit_id ?? '');
    const resolved = src !== '' ? src : unitId;
    const key = `${resolved}:${modelId}`;
    const original = md.original_positions[key];
    const remaining = (md.staged_moves as Dict[]).some((sm) => sm.model_id === modelId && gdStr(sm.model_source_unit_id ?? unitId) === resolved);
    const changes: Change[] = [];
    if (!remaining) {
      delete md.model_distances[key];
      delete md.original_positions[key];
      const orot = md.original_rotations ?? {};
      if (Object.prototype.hasOwnProperty.call(orot, key)) {
        const o = resolveOwner(m.state, unitId, attached, modelId, src);
        if (o.index >= 0) changes.push({ op: 'set', path: `units.${o.unit_id}.models.${o.index}.rotation`, value: orot[key] });
        delete orot[key];
      }
    }
    if ((md.staged_moves as Dict[]).length === 0) md.pivot_cost_applied = false;
    putMove(m.tx, unitId, md);
    // GODOT DEFECT Y3-2: when the model has an original position Godot returns NO
    // changes (`create_result(true, [])`), discarding the rotation-restore diff built
    // above; it is returned only when `if original_pos:` is false (none, or (0, 0)).
    // Fixed: the rotation-restore diff is returned in both branches.
    if (godotDefect(m.ctx, 'Y3-2') && original !== undefined && original !== null && !(Number(original.x) === 0 && Number(original.y) === 0)) return result(true, []);
    return result(true, changes);
  }
  if ((md.model_moves ?? []).length === 0) {
    const orot = md.original_rotations ?? {};
    if (Object.keys(orot).length > 0) {
      const rc: Change[] = [];
      for (const k of Object.keys(orot)) {
        const [src, mid] = splitKey(k, unitId);
        const idx = getModelIndex(m.state, src, mid);
        if (idx >= 0) rc.push({ op: 'set', path: `units.${src}.models.${idx}.rotation`, value: orot[k] });
      }
      md.original_rotations = {};
      md.pivot_cost_applied = false;
      putMove(m.tx, unitId, md);
      return result(true, rc);
    }
    return result(false, [], 'No moves to undo');
  }
  const lastMove = md.model_moves.pop() as Dict;
  putMove(m.tx, unitId, md);
  const from = lastMove.from;
  return result(true, [{ op: 'set', path: `units.${unitId}.models.${getModelIndex(m.state, unitId, gdStr(lastMove.model_id))}.position`, value: owned(from ? posDict(toV(from)) : null) }]);
}

/** MovementPhase._process_reset_unit_move. */
export function processResetUnitMove(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const md = getMove(m.state, unitId);
  const changes: Change[] = [];
  const attached = (getUnit(m.state, unitId).attachment_data?.attached_characters ?? []) as unknown[];
  for (const k of Object.keys(md.original_positions ?? {})) {
    const op = md.original_positions[k];
    if (op && !(Number(op.x) === 0 && Number(op.y) === 0)) {
      const [src, mid] = splitKey(k, unitId);
      const idx = getModelIndex(m.state, src, mid);
      if (idx >= 0) changes.push({ op: 'set', path: `units.${src}.models.${idx}.position`, value: owned({ x: op.x, y: op.y }) });
    }
  }
  const orot = md.original_rotations ?? {};
  for (const k of Object.keys(orot)) {
    const [src, mid] = splitKey(k, unitId);
    const idx = getModelIndex(m.state, src, mid);
    if (idx >= 0) changes.push({ op: 'set', path: `units.${src}.models.${idx}.rotation`, value: orot[k] });
  }
  for (const mm of (md.model_moves ?? []) as Dict[]) {
    const from = mm.from;
    const source = gdStr(mm.model_source_unit_id ?? unitId);
    const mid = gdStr(mm.model_id);
    let owner = source !== '' ? source : unitId;
    let idx = getModelIndex(m.state, owner, mid);
    if (idx < 0) {
      idx = getModelIndex(m.state, unitId, mid);
      owner = unitId;
    }
    if (idx < 0) {
      for (const c of attached) {
        idx = getModelIndex(m.state, gdStr(c), mid);
        if (idx >= 0) {
          owner = gdStr(c);
          break;
        }
      }
    }
    if (idx >= 0) changes.push({ op: 'set', path: `units.${owner}.models.${idx}.position`, value: owned(from ? posDict(toV(from)) : null) });
  }
  changes.push({ op: 'remove', path: `units.${unitId}.flags.movement_active` });
  changes.push({ op: 'remove', path: `units.${unitId}.flags.move_cap_inches` });
  if (md.mode === 'FALL_BACK') changes.push({ op: 'remove', path: `units.${unitId}.flags.fell_back` });
  if (md.mode === 'ADVANCE') changes.push({ op: 'remove', path: `units.${unitId}.flags.advanced` });
  eraseMove(m.state, m.tx, unitId);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_reset', data: { unit_id: unitId } });
  // Codex: Orks (11e): resetting a reactive follow-up move keeps that move available (same cap).
  resetKeepsReactiveMove(m, unitId);
  return result(true, changes);
}

/** Owner of the Ork reactive-move follow-ups (SCARPER! / WHIRLIGIG EVASION / Krump and Run / Scatter!). */
export const CODEX_ORKS = '3 Codex: Orks (Z1/Z2)';

/** MovementPhase._build_final_occupancy(pending_changes). */
function buildFinalOccupancy(state: State, pending: readonly Change[]): Map<string, Dict> {
  const pendingPos = new Map<string, unknown>();
  for (const ch of pending) {
    if (ch.op !== 'set') continue;
    const p = gdStr(ch.path ?? '');
    if (p.endsWith('.position')) pendingPos.set(p, (ch as Dict).value);
  }
  const occ = new Map<string, Dict>();
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const models = (units[uid].models ?? []) as Dict[];
    for (let i = 0; i < models.length; i++) {
      const mo = models[i];
      if (!alive(mo)) continue;
      const mid = gdStr(mo.id ?? `m${i + 1}`);
      const path = `units.${uid}.models.${i}.position`;
      const posVal = pendingPos.has(path) ? pendingPos.get(path) : mo.position;
      if (posVal === null || posVal === undefined) continue;
      occ.set(`${uid}:${mid}`, { ...cloneStructured(mo), position: posVal });
    }
  }
  return occ;
}

/** Not in Godot: `at`, or when the unit would not be in coherency there, the nearest free spot where it is (else `at`). */
function inReachOfUnit(m: MCtx, model: Dict, at: V, bodyguardId: string, occ: ReadonlyMap<string, Dict>, key: string): V {
  const unit = [...occ].filter(([k]) => k !== key && k.startsWith(`${bodyguardId}:`)).map(([, v]) => v);
  const others = [...occ].filter(([k]) => k !== key).map(([, v]) => v);
  const kws = keywordsOf(getUnit(m.state, bodyguardId)).map(gdStr);
  const joins = (p: V): boolean => checkUnitCoherency({ models: [...unit, { ...model, position: posDict(p) }] }, true).coherent;
  if (unit.length === 0 || joins(at) || !checkUnitCoherency({ models: unit }, true).coherent) return at;
  for (let r = 10; r <= 400; r += 10) {
    for (let i = 0; i < 24; i++) {
      const p = vec(at.x + Math.cos((i * Math.PI) / 12) * r, at.y + Math.sin((i * Math.PI) / 12) * r);
      const there = { ...model, position: posDict(p) };
      if (joins(p) && !others.some((o) => modelsOverlapPx(there, o)) && !positionOutsideBoardBounds(m.state, p, there) && !overlapsWallAt(m.ctx, m.state, model, p, kws)) return p;
    }
  }
  return at;
}

/** MovementPhase._move_attached_characters. */
function moveAttachedCharacters(m: MCtx, bodyguardId: string, attachedIds: readonly unknown[], explicitlyMoved: Dict, pending: readonly Change[]): Change[] {
  const changes: Change[] = [];
  const bodyguard = getUnit(m.state, bodyguardId);
  if (isEmpty(bodyguard)) return changes;
  const bgIds = new Set<unknown>(((bodyguard.models ?? []) as Dict[]).map((x) => x.id ?? ''));
  let delta: V | null = null;
  if (hasMove(m.state, bodyguardId)) {
    for (const mm of (activeMoves(m.state)[bodyguardId].model_moves ?? []) as Dict[]) {
      if (!bgIds.has(mm.model_id)) continue;
      if (mm.from !== null && mm.from !== undefined && mm.dest !== null && mm.dest !== undefined) {
        delta = sub(toV(mm.dest), toV(mm.from));
        break;
      }
    }
  }
  if (delta === null) {
    m.ctx.logger.info(() => `[MovementPhase] WARNING: Could not determine move delta for attached characters of ${bodyguardId}`);
    return changes;
  }
  const occ = buildFinalOccupancy(m.state, pending);
  for (const cidU of attachedIds) {
    const cid = gdStr(cidU);
    const cu = getUnit(m.state, cid);
    if (isEmpty(cu)) continue;
    const cms = (cu.models ?? []) as Dict[];
    for (let i = 0; i < cms.length; i++) {
      const mo = cms[i];
      const mid = gdStr(mo.id ?? `m${i + 1}`);
      const key = `${cid}:${mid}`;
      if (Object.prototype.hasOwnProperty.call(explicitlyMoved, key)) continue;
      if (mo.position === null || mo.position === undefined) continue;
      const p = toV(mo.position);
      const ideal = vec(p.x + delta.x, p.y + delta.y);
      // GODOT DEFECT ATTACHED-RIDE: Godot only looks at the other models, not at walls, the table edge, the distance or enemies
      if (!godotDefect(m.ctx, 'ATTACHED-RIDE')) {
        const rest = [...occ].filter(([k]) => k !== key);
        const at = rideAlong(m.ctx, m.state, {
          model: mo, ideal, keywords: keywordsOf(cu).map(gdStr),
          mates: rest.filter(([k]) => k.startsWith(`${bodyguardId}:`)).map(([, v]) => v),
          others: rest.map(([, v]) => v),
          avoid: rest.filter(([k]) => getUnit(m.state, k.slice(0, k.lastIndexOf(':'))).owner !== bodyguard.owner).map(([, v]) => v),
          inches: hasMove(m.state, bodyguardId) ? capFor(m, bodyguardId, activeMoves(m.state)[bodyguardId] as Dict, cid) : Infinity,
        });
        occ.set(key, { ...cloneStructured(mo), position: posDict(at) });
        changes.push({ op: 'set', path: `units.${cid}.models.${i}.position`, value: owned(posDict(at)) });
        continue;
      }
      const others = [...occ.entries()].filter(([k]) => k !== key).map(([, v]) => geomModel(v));
      const found = toPx(nearestFreeSpot(geomModel(mo), toIn(ideal), others));
      let newPos = found.x === ideal.x && found.y === ideal.y ? ideal : found;
      // GODOT DEFECT COHERENCY-ONE-GROUP: Godot leaves the leader there even out of reach of its unit
      if (oneGroup(m.state)) newPos = inReachOfUnit(m, mo, newPos, bodyguardId, occ, key);
      occ.set(key, { ...cloneStructured(mo), position: posDict(newPos) });
      changes.push({ op: 'set', path: `units.${cid}.models.${i}.position`, value: owned(posDict(newPos)) });
    }
    changes.push({ op: 'set', path: `units.${cid}.flags.moved`, value: true });
  }
  return changes;
}

/** MovementPhase._process_confirm_unit_move. */
export function processConfirmUnitMove(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const md = getMove(m.state, unitId);
  const changes: Change[] = [];
  const additionalDice: Dict[] = [];
  m.ctx.logger.info(() => `[MovementPhase] Confirming unit move with ${(md.staged_moves ?? []).length} staged moves`);
  const confirmUnit = getUnit(m.state, unitId);
  const attachedForLookup = (confirmUnit.attachment_data?.attached_characters ?? []) as unknown[];
  for (const sm of (md.staged_moves ?? []) as Dict[]) {
    md.model_moves.push({
      model_id: sm.model_id,
      model_source_unit_id: Object.prototype.hasOwnProperty.call(sm, 'model_source_unit_id') ? sm.model_source_unit_id : unitId,
      from: sm.from ?? null,
      dest: sm.dest,
      rotation: Object.prototype.hasOwnProperty.call(sm, 'rotation') ? sm.rotation : 0.0,
      crosses_enemy: sm.crosses_enemy ?? false,
    });
    const src = gdStr(sm.model_source_unit_id ?? '');
    let owner = unitId;
    let idx = -1;
    if (src !== '' && src !== unitId) {
      idx = getModelIndex(m.state, src, sm.model_id);
      if (idx >= 0) owner = src;
    }
    if (idx < 0) idx = getModelIndex(m.state, unitId, sm.model_id);
    if (idx < 0) {
      for (const c of attachedForLookup) {
        idx = getModelIndex(m.state, gdStr(c), sm.model_id);
        if (idx >= 0) {
          owner = gdStr(c);
          break;
        }
      }
    }
    changes.push({ op: 'set', path: `units.${owner}.models.${idx}.position`, value: owned({ x: sm.dest.x, y: sm.dest.y }) });
    changes.push({ op: 'set', path: `units.${owner}.models.${idx}.rotation`, value: Object.prototype.hasOwnProperty.call(sm, 'rotation') ? sm.rotation : 0.0 });
  }
  let maxMoved = 0.0;
  for (const d of Object.values(md.model_distances ?? {})) maxMoved = Math.max(maxMoved, Number(d));
  changes.push({ op: 'set', path: `units.${unitId}.flags.moved_max_inches`, value: maxMoved });
  md.staged_moves = [];
  md.accumulated_distance = 0.0;
  const explicitly: Dict = {};
  for (const mm of md.model_moves as Dict[]) explicitly[`${gdStr(mm.model_source_unit_id ?? unitId)}:${gdStr(mm.model_id)}`] = true;
  const bgModels = (confirmUnit.models ?? []) as Dict[];
  const bgIds: Dict = {};
  for (const b of bgModels) if (alive(b)) bgIds[gdStr(b.id ?? '')] = true;
  let anyBg = false;
  for (const mm of md.model_moves as Dict[]) {
    if (gdStr(mm.model_source_unit_id ?? unitId) === unitId && Object.prototype.hasOwnProperty.call(bgIds, gdStr(mm.model_id))) {
      anyBg = true;
      break;
    }
  }
  // Put the move back before reading active_moves (attached characters read it).
  putMove(m.tx, unitId, md);
  if (!anyBg && md.model_moves.length > 0) {
    const first = md.model_moves[0] as Dict;
    if (first.from !== null && first.from !== undefined && first.dest !== null && first.dest !== undefined) {
      const delta = sub(toV(first.dest), toV(first.from));
      // GODOT DEFECT ATTACHED-RIDE: Godot does not look at all where the models of the unit land
      const ride = !godotDefect(m.ctx, 'ATTACHED-RIDE');
      const occ = ride ? buildFinalOccupancy(m.state, changes) : new Map<string, Dict>();
      // the ones in front go first, so that nobody is in the way of its own unit
      const ahead = (x: Dict): number => (alive(x) && x.position ? toV(x.position).x * delta.x + toV(x.position).y * delta.y : -Infinity);
      for (const b of ride ? [...bgModels].sort((x, y) => ahead(y) - ahead(x)) : bgModels) {
        if (!alive(b)) continue;
        const bmid = gdStr(b.id ?? '');
        if (Object.prototype.hasOwnProperty.call(explicitly, `${unitId}:${bmid}`)) continue;
        if (b.position === null || b.position === undefined) continue;
        const p = toV(b.position);
        let np = vec(p.x + delta.x, p.y + delta.y);
        if (ride) {
          const key = `${unitId}:${bmid}`;
          const rest = [...occ].filter(([k]) => k !== key);
          const mine = new Set([unitId, ...attachedForLookup.map(gdStr)]);
          const ownerOf = (k: string): string => k.slice(0, k.lastIndexOf(':'));
          np = rideAlong(m.ctx, m.state, {
            model: b, ideal: np, keywords: keywordsOf(confirmUnit).map(gdStr),
            mates: rest.filter(([k]) => mine.has(ownerOf(k)) && Object.prototype.hasOwnProperty.call(explicitly, k)).map(([, v]) => v),
            others: rest.map(([, v]) => v),
            avoid: rest.filter(([k]) => getUnit(m.state, ownerOf(k)).owner !== confirmUnit.owner).map(([, v]) => v),
            inches: capFor(m, unitId, md, unitId),
          });
          explicitly[key] = true;
          occ.set(key, { ...cloneStructured(b), position: posDict(np) });
        }
        const bi = getModelIndex(m.state, unitId, bmid);
        if (bi >= 0) changes.push({ op: 'set', path: `units.${unitId}.models.${bi}.position`, value: owned(posDict(np)) });
      }
    }
  }
  const attached = (confirmUnit.attachment_data?.attached_characters ?? []) as unknown[];
  if (attached.length > 0) changes.push(...moveAttachedCharacters(m, unitId, attached, explicitly, changes));
  for (const c of attached) changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.moved`, value: true });
  changes.push({ op: 'set', path: `units.${unitId}.flags.moved`, value: true });
  changes.push({ op: 'remove', path: `units.${unitId}.flags.move_cap_inches` });
  changes.push({ op: 'remove', path: `units.${unitId}.flags.movement_active` });
  if (md.mode === 'NORMAL') {
    const nm = mlGet(m.state, '_normal_moves_this_phase');
    nm[unitId] = true;
    setMl(m.tx, '_normal_moves_this_phase', nm);
    logPhase(m, () => `P2-72: Marked ${unitId} as having made a Normal move this phase`);
  }
  const mtMap: Dict = { NORMAL: 'normal', ADVANCE: 'advance', FALL_BACK: 'fall_back' };
  if (Object.prototype.hasOwnProperty.call(mtMap, md.mode)) {
    const env = moveEnv(m);
    let fx = getMoveType(mtMap[md.mode])!.afterMovingEffects(env, unitId, { mode: gdStr(md.fall_back_mode ?? '') });
    const henv = { ctx: m.ctx, state: m.state };
    const u = getUnit(m.state, unitId);
    const keep = m.ctx.codex.any('move_keeps_action_eligibility', henv, u);
    if (['ADVANCE', 'FALL_BACK'].includes(md.mode) && (truthy(u.flags?.ork11e_mind_on_mission ?? false) || keep)) {
      fx = fx.filter((c) => !gdStr(c.path ?? '').endsWith('.cannot_start_action'));
      logPhase(m, () => `[11e] codex rider — ${unitId}'s ${md.mode} move leaves it eligible to start an action`);
    }
    changes.push(...fx);
    logPhase(m, () => `[11e] Applied ${mtMap[md.mode]} template AFTER effects for ${unitId} (${fx.length} ops)`);
    if (md.mode === 'FALL_BACK' && gdStr(md.fall_back_mode ?? '') === 'desperate_escape') {
      const shocked = truthy(getUnit(m.state, unitId).flags?.battle_shocked ?? false);
      if (!shocked) {
        const r = forceBattleShockTest(m.ctx, m.state, m.tx, unitId, effectiveLeadership(m.ctx, m.state, unitId), rangeRng(m.ctx.seeds.make()), 0, 'Desperate Escape');
        changes.push(...((r.diffs ?? []) as Change[]));
        logPhase(m, () => `[11e 09.07] Desperate escape battle-shock roll for ${unitId}: ${JSON.stringify(r.dice ?? [])} = ${Math.trunc(Number(r.total ?? 0))} vs Ld ${Math.trunc(Number(r.leadership ?? 0))} — ${r.passed ?? true ? 'passed' : 'battle-shocked'}`);
      }
      changes.push({ op: 'set', path: `units.${unitId}.flags.pending_battleshock_roll`, value: false });
    }
  }
  if (truthy(md.shw_mobile ?? false)) {
    const rng = m.ctx.seeds.newRng(payloadRngSeed(action));
    const roll = rng.rollD6(1)[0];
    additionalDice.push({ context: 'shw_mobile_gamble', n: 1, rolls: [roll] });
    const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
    if (roll === 1) {
      changes.push({ op: 'set', path: `units.${unitId}.flags.battle_shocked`, value: true });
      appendDice(m, { unit_id: unitId, unit_name: name, type: 'Super-Heavy Walker MOBILE gamble', rolls: [roll], result: 'battle-shocked' });
      logPhase(m, () => `[11e 24.35] ${name} gambled MOBILE — rolled 1 → battle-shocked`);
    } else {
      logPhase(m, () => `[11e 24.35] ${name} gambled MOBILE — rolled ${roll} → safe`);
    }
  }
  if (md.mode === 'ADVANCE') {
    changes.push({ op: 'set', path: `units.${unitId}.flags.advanced`, value: true });
    changes.push({ op: 'set', path: `units.${unitId}.flags.cannot_charge`, value: true });
    for (const c of attached) {
      changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.advanced`, value: true });
      changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.cannot_charge`, value: true });
    }
    if (truthy(md.turbo_boost ?? false)) {
      for (const tb of [unitId, ...attached.map(gdStr)]) {
        changes.push({ op: 'set', path: `units.${tb}.flags.turbo_boosted`, value: true });
        changes.push({ op: 'set', path: `units.${tb}.flags.effect_advance_and_shoot`, value: true });
      }
    }
  } else if (md.mode === 'FALL_BACK') {
    for (const id of [unitId, ...attached.map(gdStr)]) {
      changes.push({ op: 'set', path: `units.${id}.flags.fell_back`, value: true });
      changes.push({ op: 'set', path: `units.${id}.flags.cannot_shoot`, value: true });
      changes.push({ op: 'set', path: `units.${id}.flags.cannot_charge`, value: true });
    }
  } else if (md.mode === 'SURGE') {
    changes.push({ op: 'set', path: `units.${unitId}.flags.surge_moved`, value: true });
    for (const c of attached) changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.surge_moved`, value: true });
    m.tx.emit({ type: 'phase_signal', name: 'surge_move_completed', data: { unit_id: unitId, distance: md.move_cap_inches } });
  }
  if (truthy(md.is_reactive_move ?? false)) {
    // OA-8 Krump and Run / OA-42 Scatter! / Codex: Orks (11e) reactive normal move: codex follow-ups (Z1).
    return confirmReactiveMove(m, unitId, md, changes);
  }
  const unit = getUnit(m.state, unitId);
  const unitName = gdStr(unit.meta?.name ?? unitId);
  logPhase(m, () => `Confirmed ${gdStr(md.mode).toLowerCase()} move for ${unitName}`);
  md.completed = true;
  putMove(m.tx, unitId, md);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_confirmed', data: { unit_id: unitId, mode: md.mode, models_moved: md.model_moves.length } });
  requestDeferredObjectiveCheck(m);
  if (!truthy(unit.disembarked_this_phase ?? false)) checkEmbarkOpportunity(m, unitId);
  setMl(m.tx, '_ork11e_eem_pending', { unit_id: unitId, move_type: moveTypeOf(gdStr(md.mode)) });
  const henv = { ctx: m.ctx, state: m.state };
  if (md.mode === 'ADVANCE' && m.ctx.codex.any('shokk_boosta_active', henv, unitId)) {
    const sb = m.ctx.codex.concat('on_advance_move_ended', henv, unitId) as Change[];
    changes.push(...sb);
    logPhase(m, () => `Shokk-boosta: ${unitName} ended its boosted advance — hazard rolls made (${sb.length} diff(s))`);
  }
  if (md.mode === 'NORMAL' || md.mode === 'ADVANCE') {
    const windowId = md.mode === 'NORMAL' ? 'unit_ended_normal_move' : 'unit_ended_advance_move';
    const wctx: Dict = { phase: 'movement', unit_id: unitId, sm11e_from_positions: sm11eFromPositions(unitId, md) };
    const staged = stageMovePositions(m.state, changes);
    const opened = openStratagemWindow(m.w, currentPlayer(m.state), windowId, wctx, '_resume_after_unit_ended_normal_move');
    restoreMovePositions(staged);
    if (opened) {
      logPhase(m, () => `Waiting for Player ${currentPlayer(m.state)}'s ${windowId} stratagem decision for ${unitId}`);
      return result(true, changes, '', { dice: additionalDice });
    }
  }
  return postMovePrompts(m, unitId, md, changes, additionalDice);
}

/** The Krump and Run / Scatter! / Codex: Orks (11e) reactive-move tail of CONFIRM_UNIT_MOVE. */
function confirmReactiveMove(m: MCtx, unitId: string, md: Dict, changes: Change[]): ProcessResult {
  // The shared reactive_normal_move follow-up (./reactive-normal.ts, Z4).
  if (gdStr(md.reactive_source ?? '') === 'ork11e') return confirmOrk11eReactiveMove(m, unitId, md, changes);
  // OA-42 Scatter! (the Grot Tanks ability: Godot runs it at 11e)
  if (gdStr(md.reactive_source ?? '') === 'scatter') return confirmScatterMove(m, unitId, md, changes);
  // OA-8 Krump and Run: a 10e flow (its USE_* actions are unported).
  return unported(CODEX_ORKS, `MovementPhase._process_confirm_unit_move reactive tail (${gdStr(md.reactive_source ?? '')})`, `reactive move of ${unitId}`);
}

/** WP-M4a: the moving unit's start positions {model_id: {x, y}} (px) from original_positions. */
export function sm11eFromPositions(unitId: string, md: Dict): Dict {
  const out: Dict = {};
  const orig = md.original_positions;
  if (orig === null || typeof orig !== 'object' || Array.isArray(orig)) return out;
  for (const k of Object.keys(orig)) {
    const parts = k.split(':');
    if (parts.length !== 2 || parts[0] !== unitId) continue;
    const p = orig[k];
    if (p !== null && typeof p === 'object') out[parts[1]] = { x: Number(p.x ?? 0.0), y: Number(p.y ?? 0.0) };
  }
  return out;
}

interface StagedWrite {
  model: Dict;
  field: string;
  had: boolean;
  value: unknown;
}

/**
 * MovementPhase._ork11e_stage_move_positions: windows opened inside a
 * CONFIRM run before the move's changes are applied; put the moved models
 * where they end (in the live state, in place) for the window, then restore
 * (_ork11e_restore_move_positions). The writes never reach a Tx: Godot wrote
 * GameState.state the same way.
 */
export function stageMovePositions(state: State, changes: readonly Change[]): StagedWrite[] {
  const saved: StagedWrite[] = [];
  const seen = new Set<string>();
  for (const c of changes) {
    if (c.op !== 'set') continue;
    const parts = gdStr(c.path ?? '').split('.');
    if (parts.length !== 5 || parts[0] !== 'units' || parts[2] !== 'models' || !['position', 'rotation'].includes(parts[4])) continue;
    const idx = Math.trunc(Number(parts[3]));
    const models = (state.units?.[parts[1]]?.models ?? []) as Dict[];
    if (idx < 0 || idx >= models.length) continue;
    const key = `${parts[1]}|${idx}|${parts[4]}`;
    if (!seen.has(key)) {
      seen.add(key);
      saved.push({ model: models[idx], field: parts[4], had: Object.prototype.hasOwnProperty.call(models[idx], parts[4]), value: models[idx][parts[4]] });
    }
    models[idx][parts[4]] = cloneStructured((c as Dict).value);
  }
  return saved;
}

export function restoreMovePositions(saved: readonly StagedWrite[]): void {
  for (const s of saved) {
    if (s.had) s.model[s.field] = s.value;
    else delete s.model[s.field];
  }
}

/**
 * MovementPhase._post_move_prompts: Fire Overwatch (10e only: no per-move
 * offer at 11e), Krump and Run, Scatter!, then the opponent's
 * enemy_ended_move window, then the unit's own post-move abilities.
 */
export function postMovePrompts(m: MCtx, unitId: string, md: Dict, changes: Change[], additionalDice: Dict[]): ProcessResult {
  setMl(m.tx, '_ork11e_pending_move_changes', cloneStructured(changes) as unknown[]);
  checkFireOverwatchOpportunity(m, unitId, 'move end');
  if (md.mode === 'FALL_BACK' && checkKrumpAndRunOpportunity(m, unitId, changes)) return result(true, changes, '', { dice: additionalDice });
  const scatter = checkScatterOpportunity(m, unitId, changes);
  if (scatter) return result(true, changes, '', { dice: additionalDice, ...scatter });
  const eem = tryEnemyEndedMoveWindow(m, true);
  if (eem) return result(true, changes, '', { dice: additionalDice });
  return postMoveActiveAbilities(changes, additionalDice);
}

/** MovementPhase._post_move_active_abilities: none left (Bomb Squigs is a window ability at 11e). */
export function postMoveActiveAbilities(changes: Change[], additionalDice: Dict[]): ProcessResult {
  return result(true, changes, '', { dice: additionalDice });
}

/**
 * MovementPhase._ork11e_try_enemy_ended_move_window: the opponent's
 * enemy_ended_move for the move in _ork11e_eem_pending, once no other
 * post-move prompt is outstanding. Returns paused.
 */
export function tryEnemyEndedMoveWindow(m: MCtx, continueActiveAbilities: boolean): boolean {
  const l = ml(m.state);
  if (Object.keys(l._ork11e_eem_pending ?? {}).length === 0) return false;
  if (l._awaiting_fire_overwatch || l._awaiting_overwatch_decision || l._awaiting_krump_and_run || l._awaiting_scatter || l._krump_and_run_unit_id !== '' || l._scatter_unit_id !== '' || hasPendingStratagemWindow(m.state) || windowBase(m.state)._window_followup_pending) return false;
  const pending = cloneStructured(l._ork11e_eem_pending) as Dict;
  setMl(m.tx, '_ork11e_eem_pending', {});
  const triggerId = gdStr(pending.unit_id ?? '');
  const trigger = getUnit(m.state, triggerId);
  if (isEmpty(trigger) || Math.trunc(Number(trigger.owner ?? 0)) !== currentPlayer(m.state)) return false;
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  const wctx = {
    phase: 'movement',
    enemy_unit_id: triggerId,
    move_type: gdStr(pending.move_type ?? ''),
    continue_active_abilities: continueActiveAbilities,
    engagement_at_phase_start: cloneStructured(l._engagement_at_phase_start ?? {}),
  };
  const staged = stageMovePositions(m.state, (l._ork11e_pending_move_changes ?? []) as Change[]);
  setMl(m.tx, '_ork11e_pending_move_changes', []);
  const opened = openStratagemWindow(m.w, defender, 'enemy_ended_move', wctx, '_resume_after_enemy_ended_move');
  restoreMovePositions(staged);
  if (opened) {
    logPhase(m, () => `Waiting for Player ${defender}'s enemy_ended_move stratagem decision (${triggerId} ended a ${gdStr(pending.move_type ?? '')} move)`);
    return true;
  }
  return false;
}

/** MovementPhase._ork11e_with_enemy_ended_move: deferred prompt points (overwatch / reactive moves resolved). */
export function withEnemyEndedMove(m: MCtx, r: ProcessResult): ProcessResult {
  if (!r.success) return r;
  tryEnemyEndedMoveWindow(m, false);
  return r;
}

/** Resume: unit_ended_normal_move / unit_ended_advance_move answered. */
export function resumeAfterUnitEndedNormalMove(m: MCtx, rctx: Dict): ProcessResult {
  const unitId = gdStr(rctx.unit_id ?? '');
  const md = hasMove(m.state, unitId) ? getMove(m.state, unitId) : { mode: 'NORMAL' };
  return postMovePrompts(m, unitId, md, [], []);
}

/** Resume: enemy_ended_move answered. */
export function resumeAfterEnemyEndedMove(_m: MCtx, rctx: Dict): ProcessResult {
  if (truthy(rctx.continue_active_abilities ?? false)) return postMoveActiveAbilities([], []);
  return result(true, []);
}

/** Resume: the selected-to-move windows answered. */
export function resumeAfterSelectedToMove(m: MCtx, rctx: Dict, after: { advance: (m: MCtx, a: Action) => ProcessResult; disembark: (m: MCtx, a: Action) => ProcessResult }): ProcessResult {
  const action = (rctx.action ?? {}) as Action;
  switch (gdStr(rctx.move_type ?? '')) {
    case 'normal':
      return processBeginNormalMoveAfterWindows(m, action);
    case 'advance':
      return after.advance(m, action);
    case 'fall_back':
      return processBeginFallBackAfterWindows(m, action);
    case 'disembark':
      return after.disembark(m, action);
  }
  return result(true, []);
}

/** The deferred MissionManager.check_all_objectives(false) after a move (flushed before the next action: local.ts). */
export function requestDeferredObjectiveCheck(m: MCtx): void {
  if (!ml(m.state)._deferred_objective_check) setMl(m.tx, '_deferred_objective_check', true);
}

/**
 * MovementPhase._check_embark_opportunity (call_deferred): a UI prompt for a
 * human seat only (the AI never embarks this way). The engine reports it as
 * an event; the dialog is Phase 5.
 */
export function checkEmbarkOpportunity(m: MCtx, unitId: string): void {
  if (m.ctx.seats.isAi(currentPlayer(m.state))) return;
  m.tx.emit({ type: 'phase_signal', name: 'embark_opportunity_check', data: { unit_id: unitId } });
}

function appendDice(m: MCtx, entry: Dict): void {
  const log = mlGet(m.state, 'dice_log');
  log.push(entry);
  setMl(m.tx, 'dice_log', log);
}

/** RulesEngine.make_rng() made only when a die is actually drawn (Godot's `if rng == null: rng = make_rng()`). */
export function lazyRng(m: MCtx): DiceRng {
  let r: DiceRng | null = null;
  const get = (): DiceRng => (r ??= m.ctx.seeds.make());
  return {
    rollD6: (n: number) => get().rollD6(n),
    randiRange: (a: number, b: number) => get().randiRange(a, b),
    randi: () => get().randi(),
    randf: () => get().randf(),
    randfRange: (a: number, b: number) => get().randfRange(a, b),
  };
}

/** The randi_range view of a GodotRng (FactionAbilityManager reaches rng.rng.randi_range). */
export function rangeRng(rng: { randiRange(a: number, b: number): number }): { randi_range(a: number, b: number): number } {
  return { randi_range: (a: number, b: number) => rng.randiRange(a, b) };
}

// ── REMAIN_STATIONARY and the small actions ───────────────────────────

/** MovementPhase._remain_stationary_changes. */
export function remainStationaryChanges(m: MCtx, unitId: string, unit: Dict): Change[] {
  const disembarked = truthy(unit.disembarked_this_phase ?? false);
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.flags.moved`, value: true },
    { op: 'set', path: `units.${unitId}.flags.remained_stationary`, value: !disembarked },
    { op: 'set', path: `units.${unitId}.flags.moved_max_inches`, value: !disembarked ? 0.0 : 999.0 },
  ];
  for (const c of (unit.attachment_data?.attached_characters ?? []) as unknown[]) {
    changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.moved`, value: true });
    changes.push({ op: 'set', path: `units.${gdStr(c)}.flags.remained_stationary`, value: !disembarked });
    m.ctx.logger.info(() => `[MovementPhase] Propagated remain stationary flags to attached character ${gdStr(c)}`);
  }
  return changes;
}

/** MovementPhase._process_remain_stationary. */
export function processRemainStationary(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  const changes = remainStationaryChanges(m, unitId, unit);
  logPhase(m, () => (truthy(unit.disembarked_this_phase ?? false) ? `${gdStr(unit.meta?.name ?? unitId)} remained stationary (disembarked this phase — no Heavy bonus)` : `${gdStr(unit.meta?.name ?? unitId)} remained stationary`));
  if (hasMove(m.state, unitId)) {
    const md = getMove(m.state, unitId);
    md.completed = true;
    putMove(m.tx, unitId, md);
  } else {
    putMove(m.tx, unitId, {
      mode: 'REMAIN_STATIONARY',
      mode_locked: true,
      completed: true,
      move_cap_inches: 0,
      advance_roll: 0,
      model_moves: [],
      staged_moves: [],
      original_positions: {},
      original_rotations: {},
      model_distances: {},
      dice_rolls: [],
      group_moves: [],
      group_selection: [],
      group_formation: {},
    });
  }
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_confirmed', data: { unit_id: unitId, mode: 'REMAIN_STATIONARY', distance: 0 } });
  return result(true, changes);
}

/** MovementPhase._process_lock_movement_mode. */
export function processLockMovementMode(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const mode = gdStr((action.payload as Dict | undefined)?.mode ?? '');
  if (hasMove(m.state, unitId)) {
    const md = getMove(m.state, unitId);
    md.mode_locked = true;
    if (mode !== '') md.mode = mode;
    putMove(m.tx, unitId, md);
    logPhase(m, () => `Locked movement mode for ${gdStr(getUnit(m.state, unitId).meta?.name ?? unitId)}: ${gdStr(md.mode)}`);
  }
  return result(true, []);
}

/** MovementPhase._process_set_advance_bonus. */
export function processSetAdvanceBonus(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const bonus = (action.payload as Dict | undefined)?.bonus ?? 0;
  if (hasMove(m.state, unitId)) {
    const md = getMove(m.state, unitId);
    md.advance_roll = bonus;
    const unit = getUnit(m.state, unitId);
    md.move_cap_inches = unitMovement(m, unit) + Number(bonus);
    putMove(m.tx, unitId, md);
    logPhase(m, () => `Set advance bonus for ${gdStr(unit.meta?.name ?? unitId)}: +${Math.trunc(Number(bonus))}" (total: ${Math.trunc(Number(md.move_cap_inches))}")`);
  }
  return result(true, []);
}

/** MovementPhase._process_set_take_to_skies. */
export function processSetTakeToSkies(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const enabled = truthy((action.payload as Dict | undefined)?.take_to_skies ?? false);
  const md = getMove(m.state, unitId);
  if (enabled === truthy(md.took_to_skies ?? false)) return result(true, []);
  const newCap = takeToSkiesRecomputedCap(m, unitId, md, enabled);
  md.took_to_skies = enabled;
  md.move_cap_inches = newCap;
  putMove(m.tx, unitId, md);
  logPhase(m, () => (enabled ? `[11e] ${unitId} takes to the skies (mid-move toggle): cap ${newCap.toFixed(1)}"` : `[11e] ${unitId} will not take to the skies: cap back to ${newCap.toFixed(1)}"`));
  return result(true, [{ op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: newCap }]);
}

/** MovementPhase._process_apply_pivot_cost (10e only in practice: the 11e pivot value is 0). */
export function processApplyPivotCost(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const md = getMove(m.state, unitId);
  const pivot = Number(md.pivot_value ?? 0.0);
  md.pivot_cost_applied = true;
  putMove(m.tx, unitId, md);
  const eff = Number(md.move_cap_inches) - pivot;
  logPhase(m, () => `PIVOT COST: ${gdStr(getUnit(m.state, unitId).meta?.name ?? unitId)} — ${pivot.toFixed(0)}" deducted from movement (effective cap: ${eff.toFixed(1)}")`);
  return result(true, [], '', { pivot_cost_applied: true, pivot_value: pivot, effective_move_cap: eff });
}

export { add, finishWindowFollowup };
