// phases/ScoutPhase.gd: pre-game Scout moves (11e 24.32: more than 8" from
// enemy models, wholly within the deployment zone to start) and 11e 24.31
// Scout set-up from Strategic Reserves. Node members -> phase_state.scout
// (same names; int player keys -> "1"/"2").
//
// Godot behaviour kept as is:
//   * auto-skip by call_deferred when no unit can Scout; the on-screen
//     narration (GameEventLog / toast) is UI and becomes `scout_step` events;
//   * GameState.set_active_player (direct write in Godot) -> a diff;
//   * staged positions keep the raw payload numbers; CONFIRM writes them;
//   * END_SCOUT_PHASE commits staged moves, then emits phase_completed inside
//     process_action (the action is not recorded, see core/pipeline.ts);
//   * SCOUT_RESERVES_DEPLOY does NOT apply its changes mid-action (only the
//     result), unlike the other process functions.

import type { Change } from '../../core/diff.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { dist, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { SCOUT_DEFAULT } from '../state.generated.ts';
import type { ScoutLocal } from '../state.generated.ts';
import { clone, createResult, currentPlayer, deploymentZoneForPlayer, getUnit, isEmpty, local, midApply, notNull, setLocal, setupPhaseHandler } from '../base.ts';
import type { Dict } from '../base.ts';
import { oneGroup } from '../../rules/coherency.ts';
import { baseRadius, checkUnitCoherency, coercePos, modelsOverlapPx, shapeWhollyInPolygon, zonePolyPx } from './placement.ts';
import { enemyModelPositions, scoutDistance, scoutReserveUnitsForPlayer, scoutUnitsForPlayer, unitHasScout, unitSkipsCollision } from './queries.ts';

const S = 'scout';
const PX_PER_INCH = 40.0;
const OVERLAP_TOLERANCE_PX = 0.5;
/** 11e 24.32: more than 8" from enemy models. */
const MIN_ENEMY_IN = 8.0;

export const SCOUT_ACTIONS = ['BEGIN_SCOUT_MOVE', 'SET_SCOUT_MODEL_DEST', 'CONFIRM_SCOUT_MOVE', 'SKIP_SCOUT_MOVE', 'SCOUT_RESERVES_DEPLOY', 'END_SCOUT_PHASE'] as const;

const L = (state: State): ScoutLocal => local<ScoutLocal>(state, S);
const listOf = (d: Dict | undefined, player: number): string[] => ((d ?? {})[String(player)] ?? []) as string[];
const hasKey = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, k);
const alive = (m: Dict): boolean => (m.alive ?? true) !== false;

/** `dest.x if dest is Vector2 else dest.get("x", 0)` for a Dictionary payload: raw numbers. */
function destXY(dest: unknown): { x: number; y: number } {
  const d = (dest ?? {}) as Dict;
  return { x: Number(d.x ?? 0), y: Number(d.y ?? 0) };
}

function setActivePlayer(tx: Tx, player: number): void {
  tx.apply('phase_local', [{ op: 'set', path: 'meta.active_player', value: player }]);
  tx.emit({ type: 'active_player_changed', player, reason: 'scout' });
}

/** ScoutPhase._scout_is_touching_within_tolerance (circular bases only). */
function touchingWithinTolerance(a: Dict, b: Dict): boolean {
  if ((a.base_type ?? 'circular') !== 'circular' || (b.base_type ?? 'circular') !== 'circular') return false;
  const pa = notNull(a.position) ? coercePos(a.position) : vec(0, 0);
  const pb = notNull(b.position) ? coercePos(b.position) : vec(0, 0);
  return dist(pa, pb) + OVERLAP_TOLERANCE_PX >= baseRadius(a.base_mm ?? 32) + baseRadius(b.base_mm ?? 32);
}

/** ScoutPhase._scout_position_overlaps_other_units. */
function overlapsOtherUnits(ctx: EngineContext, state: State, pos: V | { x: number; y: number }, model: Dict, scoutUnitId: string): boolean {
  const moving = { ...model, position: { x: pos.x, y: pos.y } };
  if (unitSkipsCollision(ctx, state, scoutUnitId)) return false;
  for (const id of Object.keys(state.units ?? {})) {
    if (id === scoutUnitId || unitSkipsCollision(ctx, state, id)) continue;
    const u = state.units[id];
    if ((u.status ?? 0) != UnitStatus.DEPLOYED && (u.status ?? 0) != UnitStatus.MOVED) continue;
    for (const o of (u.models ?? []) as Dict[]) {
      if (!alive(o) || !notNull(o.position)) continue;
      if (modelsOverlapPx(moving, o) && !touchingWithinTolerance(moving, o)) return true;
    }
  }
  return false;
}

/** ScoutPhase._scout_position_overlaps_staged_siblings. */
function overlapsStagedSiblings(pos: { x: number; y: number }, model: Dict, modelId: string, staged: Dict, models: Dict[]): boolean {
  const moving = { ...model, position: { x: pos.x, y: pos.y } };
  for (const o of models) {
    const oid = String(o.id ?? '');
    if (oid === '' || oid === modelId || !alive(o)) continue;
    const op = hasKey(staged, oid) ? staged[oid] : o.position;
    if (!notNull(op)) continue;
    const other = { ...o, position: op };
    if (modelsOverlapPx(moving, other) && !touchingWithinTolerance(moving, other)) return true;
  }
  return false;
}

function edgeDistIn(dest: V, radiusIn: number, e: { x: number; y: number; base_mm: number }): number {
  return dist(dest, vec(e.x, e.y)) / PX_PER_INCH - radiusIn - e.base_mm / 2.0 / 25.4;
}

/** ScoutPhase._unit_wholly_in_own_dz (permissive without a zone polygon). */
function unitWhollyInOwnDz(state: State, unitId: string): boolean {
  const unit = getUnit(state, unitId);
  const poly = zonePolyPx(deploymentZoneForPlayer(state, Number(unit.owner ?? 0)));
  if (poly.length === 0) return true;
  for (const m of (unit.models ?? []) as Dict[]) {
    if (!alive(m) || !notNull(m.position)) continue;
    if (!shapeWhollyInPolygon(coercePos(m.position), m, Number(m.rotation ?? 0.0), poly)) return false;
  }
  return true;
}

function validateConfirm(ctx: EngineContext, state: State, unitId: string): Validation {
  if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
  const mv = (L(state).active_scout_moves ?? {})[unitId];
  if (mv === undefined) return { valid: false, errors: ['No active Scout move for unit: ' + unitId] };
  const staged = (mv.staged_positions ?? {}) as Dict;
  const original = (mv.original_positions ?? {}) as Dict;
  const unit = getUnit(state, unitId);
  const owner = Number(unit.owner ?? 0);
  const radiusIn = Number((((unit.models ?? [{}]) as Dict[])[0] ?? {}).base_mm ?? 32) / 2.0 / 25.4;
  for (const mid of Object.keys(staged)) {
    const dp = vec(Number(staged[mid].x), Number(staged[mid].y));
    for (const e of enemyModelPositions(state, owner)) {
      const ed = edgeDistIn(dp, radiusIn, e);
      if (ed < MIN_ENEMY_IN) return { valid: false, errors: [`Model ${mid} ends <8" from enemy models (${ed.toFixed(1)}")`] };
    }
  }
  const finals: Array<[string, Dict]> = [];
  for (const m of (unit.models ?? []) as Dict[]) {
    const mid = String(m.id ?? '');
    if (mid === '' || !alive(m)) continue;
    const fm = { ...m };
    if (hasKey(staged, mid)) fm.position = staged[mid];
    finals.push([mid, fm]);
  }
  for (let i = 0; i < finals.length; i++) {
    for (let j = i + 1; j < finals.length; j++) {
      if (modelsOverlapPx(finals[i][1], finals[j][1]) && !touchingWithinTolerance(finals[i][1], finals[j][1])) {
        return { valid: false, errors: [`Models ${finals[i][0]} and ${finals[j][0]} overlap`] };
      }
    }
  }
  for (const [mid, m] of finals) {
    if (overlapsOtherUnits(ctx, state, coercePos(m.position), m, unitId)) return { valid: false, errors: [`Model ${mid} overlaps another model`] };
  }
  // _check_scout_coherency
  const aliveModels = ((unit.models ?? []) as Dict[]).filter(alive);
  if (aliveModels.length > 1) {
    const fms = aliveModels.map((m) => {
      const mid = String(m.id ?? '');
      const fm = { ...m };
      if (hasKey(staged, mid)) fm.position = staged[mid];
      else if (hasKey(original, mid)) fm.position = original[mid];
      return fm;
    });
    const r = checkUnitCoherency(fms, oneGroup(state));
    if (!r.coherent) {
      return { valid: false, errors: [`Unit coherency broken: ${r.offenders.length} model(s) out of coherency — every model must be within 2" of a mate AND within 9" of every other model in the unit`] };
    }
  }
  return { valid: true, errors: [] };
}

function validate(ctx: EngineContext, state: State, action: Action): Validation {
  const l = L(state);
  const unitId = String(action.unit_id ?? '');
  const active = currentPlayer(state);
  switch (String(action.type ?? '')) {
    case 'BEGIN_SCOUT_MOVE': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const u = getUnit(state, unitId);
      if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + unitId] };
      if ((u.owner ?? 0) != active) return { valid: false, errors: ['Unit does not belong to active player'] };
      if (!unitHasScout(ctx, state, unitId)) return { valid: false, errors: ['Unit does not have Scout ability: ' + unitId] };
      if ((u.status ?? 0) != UnitStatus.DEPLOYED) return { valid: false, errors: ['Unit must be deployed to make a Scout move'] };
      if (!unitWhollyInOwnDz(state, unitId)) return { valid: false, errors: ['Unit must be wholly within its deployment zone to Scout (24.32)'] };
      if ((l.scout_units_completed ?? []).includes(unitId)) return { valid: false, errors: ['Unit has already completed its Scout move'] };
      if (!listOf(l.scout_units_pending, active).includes(unitId)) return { valid: false, errors: ['Unit is not eligible for Scout move'] };
      if (hasKey(l.active_scout_moves, unitId)) return { valid: false, errors: ['Unit already has a Scout move in progress'] };
      return { valid: true, errors: [] };
    }
    case 'SET_SCOUT_MODEL_DEST': {
      const modelId = String(action.model_id ?? '');
      if (unitId === '' || modelId === '') return { valid: false, errors: ['Missing unit_id or model_id'] };
      if (!notNull(action.destination)) return { valid: false, errors: ['Missing destination'] };
      if (!hasKey(l.active_scout_moves, unitId)) return { valid: false, errors: ['No active Scout move for unit: ' + unitId] };
      const mv = l.active_scout_moves[unitId];
      const scoutDist = Number(mv.scout_distance ?? 6.0);
      const unit = getUnit(state, unitId);
      const models = (unit.models ?? []) as Dict[];
      const model = models.find((m) => (m.id ?? '') === modelId);
      if (model === undefined) return { valid: false, errors: ['Model not found: ' + modelId] };
      if (!notNull(model.position)) return { valid: false, errors: ['Model has no position'] };
      const cur = coercePos(model.position);
      const d = destXY(action.destination);
      const dp = vec(d.x, d.y);
      const distIn = dist(cur, dp) / PX_PER_INCH;
      if (distIn > scoutDist + 0.02) return { valid: false, errors: [`Scout move exceeds max distance: ${distIn.toFixed(1)}" > ${Math.trunc(scoutDist)}"`] };
      const radiusIn = Number(model.base_mm ?? 32) / 2.0 / 25.4;
      for (const e of enemyModelPositions(state, Number(unit.owner ?? 0))) {
        const ed = edgeDistIn(dp, radiusIn, e);
        if (ed < MIN_ENEMY_IN) return { valid: false, errors: [`Scout move must end >8" from enemy units (${ed.toFixed(1)}")`] };
      }
      const bw = Number(state.board.size.width) * PX_PER_INCH;
      const bh = Number(state.board.size.height) * PX_PER_INCH;
      if (dp.x < 0 || dp.x > bw || dp.y < 0 || dp.y > bh) return { valid: false, errors: ['Model must stay on the battlefield'] };
      if (overlapsOtherUnits(ctx, state, dp, model, unitId)) return { valid: false, errors: ['Model cannot overlap with other models'] };
      if (!unitSkipsCollision(ctx, state, unitId) && overlapsStagedSiblings(dp, model, modelId, mv.staged_positions ?? {}, models)) {
        return { valid: false, errors: ['Model cannot overlap with another model in this unit'] };
      }
      return { valid: true, errors: [] };
    }
    case 'CONFIRM_SCOUT_MOVE':
      return validateConfirm(ctx, state, unitId);
    case 'SKIP_SCOUT_MOVE': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const u = getUnit(state, unitId);
      if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + unitId] };
      if ((u.owner ?? 0) != active) return { valid: false, errors: ['Unit does not belong to active player'] };
      if (!listOf(l.scout_units_pending, active).includes(unitId) && !listOf(l.scout_reserve_units_pending, active).includes(unitId)) {
        return { valid: false, errors: ['Unit is not eligible for Scout move'] };
      }
      return { valid: true, errors: [] };
    }
    case 'SCOUT_RESERVES_DEPLOY':
      return validateReservesDeploy(ctx, state, action);
    case 'END_SCOUT_PHASE': {
      for (const p of Object.keys(l.scout_units_pending ?? {})) {
        for (const id of (l.scout_units_pending[p] ?? []) as string[]) {
          const mv = (l.active_scout_moves ?? {})[id];
          if (mv === undefined || Object.keys(mv.staged_positions ?? {}).length === 0) continue;
          const dry = validateConfirm(ctx, state, id);
          if (!dry.valid) {
            const name = getUnit(state, id).meta?.name ?? id;
            return { valid: false, errors: [`Staged scout move for ${String(name)} is invalid: ${(dry.errors ?? []).join(', ')}`] };
          }
        }
      }
      return { valid: true, errors: [] };
    }
    default:
      return { valid: false, errors: ['Unknown action type: ' + String(action.type ?? '')] };
  }
}

function validateReservesDeploy(ctx: EngineContext, state: State, action: Action): Validation {
  const unitId = String(action.unit_id ?? '');
  const positions = (action.model_positions ?? []) as unknown[];
  if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
  const unit = getUnit(state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if (Math.trunc(Number(unit.owner ?? 0)) !== currentPlayer(state)) return { valid: false, errors: ['Unit does not belong to active player'] };
  if ((unit.status ?? 0) != UnitStatus.IN_RESERVES) return { valid: false, errors: ['Unit is not in strategic reserves'] };
  if (!unitHasScout(ctx, state, unitId)) return { valid: false, errors: ['Unit does not have Scout ability'] };
  const l = L(state);
  if ((l.scout_units_completed ?? []).includes(unitId)) return { valid: false, errors: ['Unit has already resolved its Scout option'] };
  if (!listOf(l.scout_reserve_units_pending, currentPlayer(state)).includes(unitId)) return { valid: false, errors: ['Unit is not an eligible reserve Scout unit'] };
  const aliveModels = ((unit.models ?? []) as Dict[]).filter(alive);
  if (positions.length !== aliveModels.length) return { valid: false, errors: [`Must provide a position for each alive model (${aliveModels.length})`] };
  const poly = zonePolyPx(deploymentZoneForPlayer(state, Number(unit.owner ?? 0)));
  const bw = Number(state.board.size.width) * PX_PER_INCH;
  const bh = Number(state.board.size.height) * PX_PER_INCH;
  for (let i = 0; i < positions.length; i++) {
    const c = coercePos(positions[i]);
    if (c.x < 0 || c.x > bw || c.y < 0 || c.y > bh) return { valid: false, errors: [`Model ${i} is off the battlefield`] };
    if (poly.length > 0 && !shapeWhollyInPolygon(c, aliveModels[i], Number(aliveModels[i].rotation ?? 0.0), poly)) {
      return { valid: false, errors: [`Model ${i} must be set up wholly within your deployment zone (24.31)`] };
    }
    if (overlapsOtherUnits(ctx, state, c, aliveModels[i], unitId)) return { valid: false, errors: [`Model ${i} overlaps another model`] };
  }
  return { valid: true, errors: [] };
}

/** ScoutPhase._mark_scout_complete as section diffs (first occurrence removed from every pending list). */
function markComplete(state: State, unitId: string): Change[] {
  const l = L(state);
  const drop = (d: Dict | undefined): Dict => {
    const out: Dict = {};
    for (const p of Object.keys(d ?? {})) out[p] = ((d![p] ?? []) as string[]).filter((_, i, arr) => i !== arr.indexOf(unitId));
    return out;
  };
  return [
    setLocal(S, 'scout_units_completed', [...((l.scout_units_completed ?? []) as string[]), unitId]),
    setLocal(S, 'scout_units_pending', drop(l.scout_units_pending)),
    setLocal(S, 'scout_reserve_units_pending', drop(l.scout_reserve_units_pending)),
  ];
}

function pendingCount(state: State, player: number): number {
  const l = L(state);
  return listOf(l.scout_units_pending, player).length + listOf(l.scout_reserve_units_pending, player).length;
}

function checkProgression(state: State, tx: Tx): void {
  const cur = currentPlayer(state);
  if (pendingCount(state, cur) > 0) return;
  if (pendingCount(state, 3 - cur) > 0) setActivePlayer(tx, 3 - cur);
}

function confirmMove(state: State, unitId: string, tx: Tx): ProcessResult {
  const mv = (L(state).active_scout_moves ?? {})[unitId];
  if (mv === undefined) return createResult(false, [], 'No active Scout move for unit');
  const staged = (mv.staged_positions ?? {}) as Dict;
  const changes: Change[] = [];
  ((getUnit(state, unitId).models ?? []) as Dict[]).forEach((m, i) => {
    const mid = String(m.id ?? '');
    if (hasKey(staged, mid)) changes.push({ op: 'set', path: `units.${unitId}.models.${i}.position`, value: { x: staged[mid].x, y: staged[mid].y } });
  });
  midApply(tx, changes);
  tx.apply('phase_local', markComplete(state, unitId));
  tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${S}.active_scout_moves.${unitId}` }]);
  checkProgression(state, tx);
  return createResult(true, changes);
}

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const unitId = String(action.unit_id ?? '');
  const l = L(state);
  switch (String(action.type ?? '')) {
    case 'BEGIN_SCOUT_MOVE': {
      const original: Dict = {};
      for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) {
        if (notNull(m.position)) original[String(m.id)] = { x: Number(m.position.x ?? 0), y: Number(m.position.y ?? 0) };
      }
      tx.apply('phase_local', [setLocal(S, `active_scout_moves.${unitId}`, { scout_distance: scoutDistance(ctx, state, unitId), staged_positions: {}, original_positions: original })]);
      return createResult(true, []);
    }
    case 'SET_SCOUT_MODEL_DEST':
      if (!hasKey(l.active_scout_moves, unitId)) return createResult(false, [], 'No active Scout move for unit');
      tx.apply('phase_local', [setLocal(S, `active_scout_moves.${unitId}.staged_positions.${String(action.model_id)}`, destXY(action.destination))]);
      return createResult(true, []);
    case 'CONFIRM_SCOUT_MOVE':
      return confirmMove(state, unitId, tx);
    case 'SKIP_SCOUT_MOVE':
      if (hasKey(l.active_scout_moves, unitId)) tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${S}.active_scout_moves.${unitId}` }]);
      tx.apply('phase_local', markComplete(state, unitId));
      checkProgression(state, tx);
      return createResult(true, []);
    case 'SCOUT_RESERVES_DEPLOY': {
      const unit = getUnit(state, unitId);
      const positions = (action.model_positions ?? []) as unknown[];
      const aliveIdx: number[] = [];
      ((unit.models ?? []) as Dict[]).forEach((m, i) => alive(m) && aliveIdx.push(i));
      const changes: Change[] = [];
      for (let j = 0; j < positions.length && j < aliveIdx.length; j++) {
        const c = coercePos(positions[j]);
        changes.push({ op: 'set', path: `units.${unitId}.models.${aliveIdx[j]}.position`, value: { x: c.x, y: c.y } });
      }
      changes.push({ op: 'set', path: `units.${unitId}.status`, value: UnitStatus.DEPLOYED });
      tx.apply('phase_local', markComplete(state, unitId));
      checkProgression(state, tx);
      return createResult(true, changes);
    }
    case 'END_SCOUT_PHASE': {
      const aggregated: Change[] = [];
      const pendingSnapshot: string[] = [];
      for (const p of Object.keys(l.scout_units_pending ?? {})) pendingSnapshot.push(...((l.scout_units_pending[p] ?? []) as string[]));
      for (const id of pendingSnapshot) {
        const mv = (L(state).active_scout_moves ?? {})[id];
        if (mv !== undefined && Object.keys(mv.staged_positions ?? {}).length > 0) {
          const r = confirmMove(state, id, tx);
          if (r.success) {
            aggregated.push(...((r.changes ?? []) as Change[]));
            continue;
          }
        }
        if (hasKey(L(state).active_scout_moves, id)) tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${S}.active_scout_moves.${id}` }]);
        tx.apply('phase_local', markComplete(state, id));
      }
      completePhase(ctx, state, tx);
      return createResult(true, aggregated);
    }
    default:
      return createResult(false, [], 'Unknown action type: ' + String(action.type ?? ''));
  }
}

export const scoutPhase = setupPhaseHandler({
  phase: Phase.SCOUT,
  section: S,
  defaults: () => clone(SCOUT_DEFAULT),
  actionTypes: SCOUT_ACTIONS,
  onEnter(ctx, state, tx) {
    let cur = currentPlayer(state);
    const p1 = scoutUnitsForPlayer(ctx, state, 1);
    const p2 = scoutUnitsForPlayer(ctx, state, 2);
    const r1 = scoutReserveUnitsForPlayer(ctx, state, 1);
    const r2 = scoutReserveUnitsForPlayer(ctx, state, 2);
    tx.apply('phase_enter', [
      setLocal(S, 'current_scout_player', cur),
      setLocal(S, 'scout_units_pending', { '1': p1, '2': p2 }),
      setLocal(S, 'scout_reserve_units_pending', { '1': r1, '2': r2 }),
    ]);
    const total = p1.length + p2.length + r1.length + r2.length;
    tx.emit({ type: 'phase_signal', name: 'scout_step', data: { total, p1, p2, reserves: { '1': r1, '2': r2 } } });
    if (total === 0) return { complete: 'deferred' };
    if (pendingCount(state, cur) === 0) {
      cur = 3 - cur;
      tx.apply('phase_enter', [setLocal(S, 'current_scout_player', cur)]);
      setActivePlayer(tx, cur);
    }
  },
  validate,
  process,
  shouldComplete: (_ctx, state) => pendingCount(state, 1) + pendingCount(state, 2) === 0 && Object.keys(L(state).active_scout_moves ?? {}).length === 0,
  availableActions: (ctx, state) => scoutAvailableActions(ctx, state),
});

/** ScoutPhase.get_available_actions (no "player" field, as Godot). */
export function scoutAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const out: Dict[] = [];
  const l = L(state);
  const cur = currentPlayer(state);
  const name = (id: string): string => String(getUnit(state, id).meta?.name ?? id);
  for (const id of listOf(l.scout_units_pending, cur)) {
    if (!hasKey(l.active_scout_moves, id)) out.push({ type: 'BEGIN_SCOUT_MOVE', unit_id: id, description: `Scout move ${name(id)} (${Math.trunc(scoutDistance(ctx, state, id))}")` });
    out.push({ type: 'SKIP_SCOUT_MOVE', unit_id: id, description: `Skip Scout move for ${name(id)}` });
  }
  // ISS-067 (11e 24.31): reserve Scout units may deploy into their DZ.
  for (const id of listOf(l.scout_reserve_units_pending, cur)) {
    if ((l.scout_units_completed ?? []).includes(id)) continue;
    out.push({ type: 'SCOUT_RESERVES_DEPLOY', unit_id: id, description: `Deploy ${name(id)} into your deployment zone (Scout reserves)` });
    out.push({ type: 'SKIP_SCOUT_MOVE', unit_id: id, description: `Keep ${name(id)} in reserves` });
  }
  for (const id of Object.keys(l.active_scout_moves ?? {})) out.push({ type: 'CONFIRM_SCOUT_MOVE', unit_id: id, description: `Confirm Scout move for ${name(id)}` });
  if (pendingCount(state, 1) + pendingCount(state, 2) === 0 && Object.keys(l.active_scout_moves ?? {}).length === 0) out.push({ type: 'END_SCOUT_PHASE', description: 'End Scout Phase' });
  return out;
}
