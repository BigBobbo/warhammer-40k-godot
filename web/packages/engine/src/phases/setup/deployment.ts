// phases/DeploymentPhase.gd: alternating deployment. DEPLOY_UNIT,
// COMPOSITE_DEPLOY, PLACE_IN_RESERVES, SWITCH_PLAYER, END_DEPLOYMENT,
// EMBARK_UNITS_DEPLOYMENT, ATTACH_CHARACTER_DEPLOYMENT,
// REPAIR_FORMATION_ATTACHMENT. Alternation and the TITANIC skip are the core's
// turn order (core/turn-order.ts, phase_state.deployment.titanic_skips).
//
// Godot behaviour kept as is:
//   * every process_* applies its changes mid-action (get_parent().apply_state_changes)
//     and returns the same changes, which BasePhase applies again;
//   * END_DEPLOYMENT emits phase_completed inside process_action, so the
//     transition runs before the (empty) result and the action is not recorded;
//   * DeploymentController / placement sessions (UI) are not part of the engine
//     (port-inventory §5.2 "Leaked into UI").
// CharacterAttachmentManager.attachment_role for ATTACH_CHARACTER_DEPLOYMENT comes
// through ctx.services (default: src/rules/attachments.ts).

import type { Change } from '../../core/diff.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { makeShape, shapesOverlapPx } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { createResult, currentPlayer, deploymentZoneForPlayer, getUnit, isEmpty, midApply, notNull, setupPhaseHandler, unitsForPlayer } from '../base.ts';
import type { Dict } from '../base.ts';
import { servicesOf } from '../services.ts';
import { godotDefect } from '../../engine/defects.ts';
import { oneGroup } from '../../rules/coherency.ts';
import { hasDatasheetAbility } from '../../rules/unit-abilities.ts';
import { ORK11E_SPLIT_UNIT, splitBlockReason, splitDiffs } from '../../codex/orks/split.ts';
import {
  baseRadius,
  checkUnitCoherency,
  coercePos,
  dist,
  findNonOverlappingAdjacentPosition,
  isPointInPolygonPx,
  minDistanceToPolygonEdge,
  modelOutsideBoard,
  modelOverlapsAnyWall,
  overlapsExistingModelsShape,
  shapeWhollyInPolygon,
  zonePolyPx,
} from './placement.ts';
import type { Occupied } from './placement.ts';
import {
  enemyDeploymentZone,
  enemyModelPositions,
  formationsDeclared,
  reservesPoints,
  reservesPointsValue,
  reservesUnitCount,
  totalArmyPoints,
  totalUnitCount,
  unitHasDeepStrike,
  unitHasInfiltrators,
  unitIsFortification,
  unitMustStartInReserves,
} from './queries.ts';

export const DEPLOYMENT_ACTIONS = [
  'DEPLOY_UNIT',
  'COMPOSITE_DEPLOY',
  'PLACE_IN_RESERVES',
  'SWITCH_PLAYER',
  'END_DEPLOYMENT',
  'EMBARK_UNITS_DEPLOYMENT',
  'ATTACH_CHARACTER_DEPLOYMENT',
  'REPAIR_FORMATION_ATTACHMENT',
  ORK11E_SPLIT_UNIT, // Codex: Orks (11e) Taktikal Know-wotz (codex/orks/split.ts; Godot: DeploymentController -> GameState.split_unit_at_deployment)
] as const;

const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const keywordsOf = (u: Dict): unknown[] => (Array.isArray(u?.meta?.keywords) ? u.meta.keywords : []);
const alive = (m: Dict): boolean => (m.alive ?? true) !== false;
/** GDScript `"%d" % x`: an int, floats truncated. */
const d = (x: number): string => String(Math.trunc(x));
/** GDScript `"%.1f" % x`. */
const f1 = (x: number): string => x.toFixed(1);

/** `positions[i]` coerced like DeploymentPhase's in-place normalisation (null stays null). */
function positionsOf(action: Action): Array<V | null> {
  return ((action.model_positions ?? []) as unknown[]).map((p) => (p === null || p === undefined ? null : coercePos(p)));
}

function rotationAt(rotations: unknown[], i: number): number {
  return i < rotations.length ? Number(rotations[i] ?? 0) : 0.0;
}

// ── queries (DeploymentPhase.gd:1443-1488) ──────────────────────────────

/** DeploymentPhase._has_undeployed_units / _get_undeployed_units_for_player (alive units of `player`). */
export function deploymentUndeployedUnits(state: State, player: number): string[] {
  const out: string[] = [];
  for (const [id, u] of unitsForPlayer(state, player)) {
    if (notNull(u.embarked_in) || notNull(u.attached_to)) continue;
    if ((u.status ?? 0) == UnitStatus.IN_RESERVES) continue;
    if ((u.status ?? 0) == UnitStatus.UNDEPLOYED) out.push(id);
  }
  return out;
}

/**
 * DeploymentPhase.get_undeployed_unit_names(player = 0): display names of the
 * units that still block END_DEPLOYMENT (0 = both players). Same skip rules as
 * allUnitsDeployed (embarked / attached / reserves are not blockers), every
 * unit in state order (destroyed ones included), meta.display_name ?? meta.name ?? id.
 */
export function deploymentUndeployedUnitNames(state: State, player = 0): string[] {
  const names: string[] = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (player > 0 && (u.owner ?? 0) != player) continue;
    if (notNull(u.embarked_in) || notNull(u.attached_to)) continue;
    if ((u.status ?? 0) == UnitStatus.IN_RESERVES) continue;
    if ((u.status ?? 0) != UnitStatus.UNDEPLOYED) continue;
    const meta = (u.meta ?? {}) as Dict;
    names.push(String(meta.display_name ?? meta.name ?? id));
  }
  return names;
}

/** DeploymentPhase._all_units_deployed (every unit, destroyed ones included). */
export function allUnitsDeployed(state: State): boolean {
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (notNull(u.embarked_in) || notNull(u.attached_to)) continue;
    if ((u.status ?? 0) == UnitStatus.IN_RESERVES) continue;
    if ((u.status ?? 0) == UnitStatus.UNDEPLOYED) return false;
  }
  return true;
}

// ── validation ─────────────────────────────────────────────────────────

function validateModelPosition(ctx: EngineContext, state: State, pos: V, unit: Dict, i: number, zone: Dict, rotation: number): string[] {
  const models = (unit.models ?? []) as Dict[];
  if (i >= models.length) return ['Model index out of range'];
  const model = models[i];
  const errors: string[] = [];
  if (!shapeWhollyInPolygon(pos, model, rotation, zonePolyPx(zone))) errors.push('Model must be wholly within deployment zone');
  if (overlapsExistingModelsShape(ctx, state, pos, model, rotation, String(unit.id ?? ''))) errors.push('Model cannot overlap with existing models');
  if (modelOverlapsAnyWall(ctx, state, model, pos, rotation, keywordsOf(unit))) errors.push("Model cannot overlap with walls this unit can't cross");
  if (modelOutsideBoard(pos, model, state, rotation)) errors.push('Model cannot be placed off the board');
  return errors;
}

/** DeploymentPhase._validate_infiltrators_position (11e 24.20: more than 8"). */
export function validateInfiltratorsPosition(ctx: EngineContext, state: State, pos: V, unit: Dict, i: number, owner: number, rotation: number): string[] {
  const infiltrateMin = 8.0;
  const models = (unit.models ?? []) as Dict[];
  if (i >= models.length) return ['Model index out of range'];
  const model = models[i];
  const errors: string[] = [];
  const pxPerInch = 40.0;
  const bw = Number(state.board.size.width) * pxPerInch;
  const bh = Number(state.board.size.height) * pxPerInch;
  if (pos.x < 0 || pos.x > bw || pos.y < 0 || pos.y > bh) errors.push('Model must be on the battlefield');
  const enemyPoly = zonePolyPx(enemyDeploymentZone(state, owner));
  if (enemyPoly.length > 0) {
    const radiusIn = Number(model.base_mm ?? 32) / 2.0 / 25.4;
    const edge = minDistanceToPolygonEdge(pos, enemyPoly) / pxPerInch - radiusIn;
    if (isPointInPolygonPx(pos, enemyPoly)) errors.push(`Infiltrators must be >${d(infiltrateMin)}" from enemy deployment zone (model is inside enemy zone)`);
    else if (edge < infiltrateMin) errors.push(`Infiltrators must be >${d(infiltrateMin)}" from enemy deployment zone (${f1(edge)}")`);
  }
  const radiusIn = Number(model.base_mm ?? 32) / 2.0 / 25.4;
  for (const e of enemyModelPositions(state, owner)) {
    const ep: V = { x: Math.fround(e.x), y: Math.fround(e.y) };
    const edge = dist(pos, ep) / pxPerInch - radiusIn - e.base_mm / 2.0 / 25.4;
    if (edge < infiltrateMin) {
      errors.push(`Infiltrators must be >${d(infiltrateMin)}" from enemy models (${f1(edge)}")`);
      break;
    }
  }
  if (overlapsExistingModelsShape(ctx, state, pos, model, rotation, String(unit.id ?? ''))) errors.push('Model cannot overlap with existing models');
  if (modelOverlapsAnyWall(ctx, state, model, pos, rotation, keywordsOf(unit))) errors.push("Model cannot overlap with walls this unit can't cross");
  if (modelOutsideBoard(pos, model, state, rotation)) errors.push('Model cannot be placed off the board');
  return errors;
}

/** DeploymentPhase._check_deployment_coherency (11e 03.03 via AttackSequence.check_unit_coherency). */
function checkDeploymentCoherency(state: State, positions: Array<V | null>, rotations: unknown[], unit: Dict): string[] {
  const models = (unit.models ?? []) as Dict[];
  const placed: Dict[] = [];
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (p === null || i >= models.length) continue;
    const m: Dict = { ...models[i], position: { x: p.x, y: p.y }, alive: true };
    if (i < rotations.length) m.rotation = rotations[i];
    placed.push(m);
  }
  if (placed.length <= 1) return [];
  const r = checkUnitCoherency(placed, oneGroup(state));
  if (r.coherent) return [];
  const reason = 'every model must be within 2" of at least one other model AND within 9" of every other model in the unit';
  return [`Unit coherency broken: ${reason} (${r.offenders.length} model(s) out of coherency).`];
}

/**
 * A legal place for an undeployed unit, or null when none is found (RES-UNDECLARED). Models are put one by one on a
 * 0.5" grid, each nearest the first, then the whole is checked as DEPLOY_UNIT checks it (without the turn and reserves
 * checks). Attached characters are left to processDeployUnit, which puts them beside the unit.
 */
export function findDeploymentPlace(ctx: EngineContext, state: State, unitId: string): { positions: V[]; rotations: number[] } | null {
  const unit = getUnit(state, unitId);
  const models = (unit.models ?? []) as Dict[];
  if (models.length === 0) return null;
  const owner = Number(unit.owner ?? 0);
  const zone = deploymentZoneForPlayer(state, owner);
  const infiltrators = unitHasInfiltrators(ctx, state, unitId);
  const poly = zonePolyPx(zone);
  const xs = infiltrators ? [0, Number(state.board.size.width) * 40] : poly.map((p) => p.x);
  const ys = infiltrators ? [0, Number(state.board.size.height) * 40] : poly.map((p) => p.y);
  const STEP = 20;
  for (const turn of [0, Math.PI / 2]) {
    const rotations = models.map(() => turn);
    const legal = (p: V, i: number): boolean =>
      (infiltrators ? validateInfiltratorsPosition(ctx, state, p, unit, i, owner, turn) : validateModelPosition(ctx, state, p, unit, i, zone, turn)).length === 0;
    const shapes = models.map((m) => makeShape(m as GeomModel));
    const radius = models.map((m) => Number(m.base_mm ?? 32) / 2 / 25.4 * 40);
    const across = Math.max(...radius);
    // the grid starts a base radius inside the zone, so that a base that only just fits is found
    const grid: V[] = [];
    for (let y = Math.min(...ys) + Math.min(...radius) + 0.5; y <= Math.max(...ys); y += STEP) for (let x = Math.min(...xs) + Math.min(...radius) + 0.5; x <= Math.max(...xs); x += STEP) grid.push(vec(x, y));
    const memo = new Map<string, V[]>();
    const spots = (i: number): V[] => {
      const key = JSON.stringify([models[i].base_mm, models[i].base_type, models[i].base_dimensions]);
      let found = memo.get(key);
      if (!found) memo.set(key, (found = grid.filter((p) => legal(p, i))));
      return found;
    };
    for (const seed of grid) {
      if (!legal(seed, 0)) continue;
      const placed: V[] = [seed];
      for (let i = 1; i < models.length; i++) {
        let best: V | null = null;
        let near = Infinity;
        for (const p of spots(i)) {
          const from = Math.hypot(p.x - seed.x, p.y - seed.y);
          if (from >= near) continue;
          if (!placed.some((q, j) => Math.hypot(p.x - q.x, p.y - q.y) <= radius[i] + radius[j] + 80 + across)) continue;
          if (placed.some((q, j) => shapesOverlapPx(shapes[i], p, turn, shapes[j], q, turn))) continue;
          best = p;
          near = from;
        }
        if (best === null) break;
        placed.push(best);
      }
      if (placed.length === models.length && (models.length === 1 || checkDeploymentCoherency(state, placed, rotations, unit).length === 0)) return { positions: placed, rotations };
    }
  }
  return null;
}

function validateDeployUnit(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  for (const field of ['unit_id', 'model_positions']) if (!has(action, field)) errors.push('Missing required field: ' + field);
  if (errors.length > 0) return { valid: false, errors };
  const unitId = String(action.unit_id);
  const rotations = (action.model_rotations ?? []) as unknown[];
  const unit = getUnit(state, unitId);
  if (isEmpty(unit)) errors.push('Unit not found: ' + unitId);
  else if (![UnitStatus.UNDEPLOYED, UnitStatus.DEPLOYING].includes(Math.trunc(Number(unit.status ?? 0)))) errors.push('Unit is not available for deployment: ' + unitId);
  if ((unit.owner ?? 0) != currentPlayer(state)) errors.push('Unit does not belong to active player');
  if (unitMustStartInReserves(state, unitId)) errors.push('AIRCRAFT must start in Strategic Reserves (23.01) — place it in reserves instead of on the battlefield');
  if (!Array.isArray(action.model_positions)) {
    errors.push(`model_positions must be an Array of position objects, got ${typeof action.model_positions === 'object' ? 27 : 4}`);
    return { valid: false, errors };
  }
  const positions = positionsOf(action);
  const owner = Number(unit.owner ?? 0);
  const infiltrators = unitHasInfiltrators(ctx, state, unitId);
  const zone = deploymentZoneForPlayer(state, owner);
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (p === null) continue;
    const rot = rotationAt(rotations, i);
    errors.push(...(infiltrators ? validateInfiltratorsPosition(ctx, state, p, unit, i, owner, rot) : validateModelPosition(ctx, state, p, unit, i, zone, rot)));
  }
  if (!isEmpty(unit) && positions.length > 1) {
    const models = (unit.models ?? []) as Dict[];
    for (let i = 0; i < positions.length; i++) {
      const pi = positions[i];
      if (pi === null) continue;
      const mi = i < models.length ? models[i] : {};
      const si = makeShape(mi as GeomModel);
      const ri = rotationAt(rotations, i);
      for (let j = i + 1; j < positions.length; j++) {
        const pj = positions[j];
        if (pj === null) continue;
        const mj = j < models.length ? models[j] : {};
        const sj = makeShape(mj as GeomModel);
        if (shapesOverlapPx(si, pi, ri, sj, pj, rotationAt(rotations, j))) {
          errors.push(`Models ${String(mi.id ?? `model ${i}`)} and ${String(mj.id ?? `model ${j}`)} overlap each other`);
        }
      }
    }
  }
  if (!isEmpty(unit) && positions.length > 1) errors.push(...checkDeploymentCoherency(state, positions, rotations, unit));
  if (errors.length === 0) errors.push(...validateDeployedCharacters(ctx, state, action, unit, positions, rotations, zone));
  return { valid: errors.length === 0, errors };
}

/**
 * Not in Godot: DEPLOY_UNIT may say where the attached characters go (character_model_positions / character_model_rotations
 * by unit id, as PLACE_REINFORCEMENT does). Without it processDeployUnit puts them beside the unit, as before.
 */
function deployedCharacter(action: Action, id: string): { positions: V[]; rotations: unknown[] } | null {
  const at = (action.character_model_positions as Dict | undefined)?.[id];
  if (!Array.isArray(at)) return null;
  return { positions: at.map((p: Dict) => vec(Number(p.x), Number(p.y))), rotations: ((action.character_model_rotations as Dict | undefined)?.[id] ?? []) as unknown[] };
}

function validateDeployedCharacters(ctx: EngineContext, state: State, action: Action, unit: Dict, positions: readonly (V | null)[], rotations: readonly unknown[], zone: Dict): string[] {
  const errors: string[] = [];
  const all: { p: V; rot: unknown; m: Dict }[] = [];
  positions.forEach((p, i) => { if (p !== null) all.push({ p, rot: rotations[i] ?? 0.0, m: ((unit.models ?? []) as Dict[])[i] ?? {} }); });
  const ids = ((unit.attachment_data?.attached_characters ?? []) as string[]).filter((c) => deployedCharacter(action, c) !== null);
  if (ids.length === 0) return errors;
  for (const c of ids) {
    const cu = getUnit(state, c);
    const at = deployedCharacter(action, c)!;
    const models = (cu.models ?? []) as Dict[];
    if (at.positions.length !== models.length) return [`${c}: a position is needed for each of its ${models.length} models`];
    at.positions.forEach((p, i) => {
      const rot = Number(at.rotations[i] ?? 0.0);
      errors.push(...validateModelPosition(ctx, state, p, cu, i, zone, rot));
      for (const o of all) if (shapesOverlapPx(makeShape(models[i] as GeomModel), p, rot, makeShape(o.m as GeomModel), o.p, Number(o.rot))) errors.push(`${c} overlaps its own unit`);
      all.push({ p, rot, m: models[i] });
    });
  }
  if (all.length > 1) errors.push(...checkDeploymentCoherency(state, all.map((a) => a.p), all.map((a) => a.rot), { ...unit, models: all.map((a) => a.m) }));
  return errors;
}

function validateComposite(ctx: EngineContext, state: State, action: Action): Validation {
  const v = validateDeployUnit(ctx, state, action);
  if (!v.valid) return v;
  const errors: string[] = [];
  if (has(action, 'embark_data')) {
    const ed = (action.embark_data ?? {}) as Dict;
    const ev = validateEmbark(ctx, state, { type: 'EMBARK_UNITS_DEPLOYMENT', transport_id: ed.transport_id ?? '', unit_ids: ed.unit_ids ?? [] });
    for (const e of ev.errors ?? []) errors.push('Embark: ' + e);
  }
  if (has(action, 'attach_data')) {
    const ad = (action.attach_data ?? {}) as Dict;
    const av = validateAttach(ctx, state, { type: 'ATTACH_CHARACTER_DEPLOYMENT', bodyguard_id: ad.bodyguard_id ?? '', character_ids: ad.character_ids ?? [] });
    for (const e of av.errors ?? []) errors.push('Attach: ' + e);
  }
  return { valid: errors.length === 0, errors };
}

function validatePlaceInReserves(ctx: EngineContext, state: State, action: Action): Validation {
  if (!has(action, 'unit_id')) return { valid: false, errors: ['Missing required field: unit_id'] };
  const unitId = String(action.unit_id);
  const reserveType = action.reserve_type ?? 'strategic_reserves';
  const unit = getUnit(state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if ((unit.status ?? 0) != UnitStatus.UNDEPLOYED) return { valid: false, errors: ['Unit is not available for reserves: ' + unitId] };
  if (action.auto_timeout) return { valid: true, errors: [] };
  const owner = Math.trunc(Number(unit.owner ?? 0));
  // (RES-UNDECLARED: an AI's stuck unit is held to the same search below)
  if (action.stuck_unit_fallback && ctx.seats.isAi(owner) && owner === currentPlayer(state) && godotDefect(ctx, 'RES-UNDECLARED')) return { valid: true, errors: [] };
  const active = currentPlayer(state);
  if ((unit.owner ?? 0) != active) return { valid: false, errors: ['Unit does not belong to active player'] };
  // GODOT DEFECT RES-UNDECLARED (switch): Godot lets an undeclared unit go to reserves here, up to the caps. 11e 20.01:
  // reserves are selected "in the Declare Battle Formations step"; Deploy Armies sets up every other unit. A unit with no
  // legal place in its zone has no published way on: it may go to reserves (past the caps), so no game can get stuck.
  if (!godotDefect(ctx, 'RES-UNDECLARED')) {
    // an AIRCRAFT has no legal place on the battlefield (23.01): it must be able to go to reserves, past the caps too
    if (unitMustStartInReserves(state, unitId)) return { valid: true, errors: [] };
    if (findDeploymentPlace(ctx, state, unitId) !== null) return { valid: false, errors: ['Reserves are declared in Declare Battle Formations (20.01): this unit must be set up in your deployment zone'] };
    if (reserveType === 'deep_strike' && !unitHasDeepStrike(ctx, state, unitId)) return { valid: false, errors: ['Unit does not have Deep Strike ability: ' + unitId] };
    return { valid: true, errors: [] };
  }
  if (unitIsFortification(state, unitId)) return { valid: false, errors: ['Fortification units cannot be placed in reserves — they must be deployed on the battlefield'] };
  if (reserveType === 'deep_strike' && !unitHasDeepStrike(ctx, state, unitId)) return { valid: false, errors: ['Unit does not have Deep Strike ability: ' + unitId] };
  const riders: string[] = [];
  for (const c of (unit.attachment_data?.attached_characters ?? []) as string[]) {
    const cu = getUnit(state, c);
    if (isEmpty(cu)) continue;
    if ((cu.status ?? 0) == UnitStatus.IN_RESERVES) continue;
    riders.push(c);
  }
  let unitPoints = reservesPointsValue(ctx, state, unit);
  for (const c of riders) unitPoints += Number(getUnit(state, c).meta?.points ?? 0);
  const totalPoints = totalArmyPoints(state, active);
  const currentPoints = reservesPoints(ctx, state, active);
  const maxPoints = Math.trunc(totalPoints * 0.5);
  if (currentPoints + unitPoints > maxPoints) {
    return { valid: false, errors: [`Exceeds 50% reserves points limit: ${d(currentPoints)} + ${d(unitPoints)} > ${d(maxPoints)} (of ${d(totalPoints)} total)`] };
  }
  // GODOT DEFECT RES-UNIT-CAP (switch): Godot also caps reserves at 50% of UNITS, last edition's rule; 11e 20.01 caps points only.
  if (!godotDefect(ctx, 'RES-UNIT-CAP')) return { valid: true, errors: [] };
  const totalUnits = totalUnitCount(state, active);
  const currentUnits = reservesUnitCount(state, active);
  const maxUnits = Math.trunc(totalUnits * 0.5);
  const incoming = 1 + riders.length;
  if (currentUnits + incoming > maxUnits) {
    return { valid: false, errors: [`Exceeds 50% reserves unit limit: ${currentUnits} + ${incoming} > ${maxUnits} (of ${totalUnits} total units)`] };
  }
  return { valid: true, errors: [] };
}

function validateSwitchPlayer(state: State, action: Action): Validation {
  const cur = currentPlayer(state);
  if (deploymentUndeployedUnits(state, cur).length > 0) return { valid: false, errors: ['Current player still has units to deploy'] };
  const expected = 3 - cur;
  const np = Number(action.new_player ?? 0);
  if (np !== 0 && np !== expected) return { valid: false, errors: [`Invalid new_player: expected ${expected} but got ${np}`] };
  return { valid: true, errors: [] };
}

/** DeploymentPhase._capacity_weighted_models (MEGA ARMOUR multipliers, SW BESTIAL FORMS hook). */
function capacityWeightedModels(ctx: EngineContext, state: State, unit: Dict, transport: Dict): number {
  const multipliers = (transport.transport_data?.capacity_multipliers ?? {}) as Dict;
  const kws = keywordsOf(unit);
  let perModel = 1;
  for (const kw of Object.keys(multipliers)) {
    if (kws.includes(kw)) {
      perModel = Math.trunc(Number(multipliers[kw]));
      break;
    }
  }
  perModel = Math.max(perModel, Math.trunc(ctx.codex.sum('transport_space_per_model', { ctx, state }, unit)));
  return ((unit.models ?? []) as Dict[]).filter(alive).length * perModel;
}

function validateEmbark(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  if (!has(action, 'transport_id')) errors.push('Missing transport_id');
  if (!has(action, 'unit_ids')) errors.push('Missing unit_ids');
  if (errors.length > 0) return { valid: false, errors };
  const transportId = String(action.transport_id);
  const transport = getUnit(state, transportId);
  if (isEmpty(transport)) return { valid: false, errors: ['Transport not found: ' + transportId] };
  if (!has(transport, 'transport_data')) return { valid: false, errors: ['Unit is not a transport: ' + transportId] };
  const td = transport.transport_data as Dict;
  const capacity = Number(td.capacity ?? 0);
  const capKw = (td.capacity_keywords ?? []) as unknown[];
  const exclKw = (td.excluded_keywords ?? []) as unknown[];
  let current = 0;
  for (const e of (td.embarked_units ?? []) as string[]) {
    const eu = getUnit(state, e);
    if (!isEmpty(eu)) current += capacityWeightedModels(ctx, state, eu, transport);
  }
  const owner = transport.owner ?? 0;
  let added = 0;
  for (const id of (action.unit_ids ?? []) as string[]) {
    const u = getUnit(state, id);
    if (isEmpty(u)) {
      errors.push('Unit not found: ' + id);
      continue;
    }
    if ((u.status ?? 0) != UnitStatus.UNDEPLOYED) {
      errors.push('Unit must be undeployed to embark during deployment: ' + id);
      continue;
    }
    if ((u.owner ?? 0) != owner) {
      errors.push('Unit does not belong to transport owner: ' + id);
      continue;
    }
    if (capKw.length > 0 && !(has(u, 'meta') && has(u.meta, 'keywords') && capKw.every((k) => keywordsOf(u).includes(k)))) {
      errors.push(`Unit missing required keywords ${JSON.stringify(capKw).replaceAll(',', ', ')}: ${id}`);
      continue;
    }
    const excl = exclKw.find((k) => keywordsOf(u).includes(k));
    if (excl !== undefined) {
      errors.push(`Unit has excluded keyword ${String(excl)} and cannot embark: ${id}`);
      continue;
    }
    added += capacityWeightedModels(ctx, state, u, transport);
  }
  if (current + added > capacity) errors.push(`Insufficient capacity: ${current + added}/${d(capacity)} (adding ${added})`);
  return { valid: errors.length === 0, errors };
}

function validateAttach(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  if (!has(action, 'bodyguard_id')) errors.push('Missing bodyguard_id');
  if (!has(action, 'character_ids')) errors.push('Missing character_ids');
  if (errors.length > 0) return { valid: false, errors };
  const bgId = String(action.bodyguard_id);
  const charIds = (action.character_ids ?? []) as string[];
  const bg = getUnit(state, bgId);
  if (isEmpty(bg)) return { valid: false, errors: ['Bodyguard unit not found: ' + bgId] };
  const owner = bg.owner ?? 0;
  const bgKws = keywordsOf(bg);
  if (bgKws.includes('CHARACTER')) return { valid: false, errors: ['Cannot attach to a CHARACTER unit'] };
  for (const c of charIds) {
    const cu = getUnit(state, c);
    if (isEmpty(cu)) {
      errors.push('Character unit not found: ' + c);
      continue;
    }
    if ((cu.status ?? 0) != UnitStatus.UNDEPLOYED) {
      errors.push('Character must be undeployed to attach during deployment: ' + c);
      continue;
    }
    if ((cu.owner ?? 0) != owner) {
      errors.push('Character does not belong to bodyguard owner: ' + c);
      continue;
    }
    if (!keywordsOf(cu).includes('CHARACTER')) {
      errors.push('Unit is not a CHARACTER: ' + c);
      continue;
    }
    const canLead = (cu.meta?.leader_data?.can_lead ?? []) as unknown[];
    if (canLead.length === 0) {
      errors.push('Character has no Leader ability: ' + c);
      continue;
    }
    const upper = bgKws.map((k) => String(k).toUpperCase());
    if (!canLead.some((k) => upper.includes(String(k).toUpperCase()))) errors.push('Character cannot lead this unit type: ' + c);
  }
  const existing = (bg.attachment_data?.attached_characters ?? []) as string[];
  // GODOT DEFECT Z1-BG1: Godot's deployment check (one unit per role, max 2) never reads Bodyguard.
  // godotDefect false = fixed: a Bodyguard unit takes two leaders (and its support: max 3), as can_attach.
  const bodyguardLeaders = !godotDefect(ctx, 'Z1-BG1') && hasDatasheetAbility(bg, 'bodyguard');
  const maxAttached = bodyguardLeaders ? 3 : 2;
  if (existing.length + charIds.length > maxAttached) {
    errors.push(`Bodyguard already at attachment cap (max ${maxAttached}; ${existing.length} already attached, ${charIds.length} requested)`);
  }
  const cam = servicesOf(ctx).CharacterAttachmentManager;
  const roles: { [role: string]: number } = { leader: 0, support: 0 };
  for (const e of existing) {
    const eu = getUnit(state, String(e));
    if (isEmpty(eu)) continue;
    const r = cam.attachment_role(ctx, state, eu);
    roles[r] = (roles[r] ?? 0) + 1;
  }
  for (const c of charIds) {
    const cu = getUnit(state, String(c));
    if (isEmpty(cu)) continue;
    const r = cam.attachment_role(ctx, state, cu);
    roles[r] = (roles[r] ?? 0) + 1;
    if (roles[r] > (r === 'leader' && bodyguardLeaders ? 2 : 1)) errors.push(`Bodyguard already has a ${r} unit attached (11e 24.22/24.34): ${c}`);
  }
  return { valid: errors.length === 0, errors };
}

function validateRepair(state: State, action: Action): Validation {
  const unitId = action.unit_id ?? '';
  if (unitId === '' || !has(state.units, String(unitId))) return { valid: false, errors: ['Unknown unit: ' + String(unitId)] };
  if (!formationsDeclared(state)) return { valid: false, errors: ['Formations have not been declared'] };
  return { valid: true, errors: [] };
}

function validate(ctx: EngineContext, state: State, action: Action): Validation {
  switch (String(action.type ?? '')) {
    case 'DEPLOY_UNIT':
      return validateDeployUnit(ctx, state, action);
    case 'COMPOSITE_DEPLOY':
      return validateComposite(ctx, state, action);
    case 'PLACE_IN_RESERVES':
      return validatePlaceInReserves(ctx, state, action);
    case 'SWITCH_PLAYER':
      return validateSwitchPlayer(state, action);
    case 'END_DEPLOYMENT':
      if (action.auto_timeout) return { valid: true, errors: [] };
      return allUnitsDeployed(state) ? { valid: true, errors: [] } : { valid: false, errors: ['Not all units have been deployed'] };
    case 'EMBARK_UNITS_DEPLOYMENT':
      return validateEmbark(ctx, state, action);
    case 'ATTACH_CHARACTER_DEPLOYMENT':
      return validateAttach(ctx, state, action);
    case 'REPAIR_FORMATION_ATTACHMENT':
      return validateRepair(state, action);
    case ORK11E_SPLIT_UNIT: {
      const reason = splitBlockReason(state, String(action.unit_id ?? ''), Math.trunc(Number(action.player ?? currentPlayer(state))), currentPlayer(state));
      return reason === '' ? { valid: true, errors: [] } : { valid: false, errors: [reason] };
    }
    default:
      return { valid: false, errors: ['Unknown action type: ' + String(action.type ?? '')] };
  }
}

// ── processing ──────────────────────────────────────────────────────────

function positionChanges(unitId: string, positions: Array<V | null>, rotations: unknown[]): Change[] {
  const out: Change[] = [];
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (p === null) continue;
    out.push({ op: 'set', path: `units.${unitId}.models.${i}.position`, value: { x: p.x, y: p.y } });
    if (i < rotations.length && rotations[i] !== null && rotations[i] !== undefined) {
      out.push({ op: 'set', path: `units.${unitId}.models.${i}.rotation`, value: rotations[i] });
    }
  }
  return out;
}

/** Alive models of other DEPLOYED units as occupancy circles (P1-66 / attach placement). */
function otherDeployedOccupancy(state: State, skipId: string): Occupied[] {
  const out: Occupied[] = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    if (id === skipId) continue;
    const u = units[id];
    if ((u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if (!alive(m) || !notNull(m.position)) continue;
      out.push({ position: coercePos(m.position), radius_px: baseRadius(m.base_mm ?? 32) });
    }
  }
  return out;
}

function processDeployUnit(_ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const unitId = String(action.unit_id);
  const positions = positionsOf(action);
  const rotations = (action.model_rotations ?? []) as unknown[];
  const changes = positionChanges(unitId, positions, rotations);
  changes.push({ op: 'set', path: `units.${unitId}.status`, value: UnitStatus.DEPLOYED });

  // P1-66: attached characters (declared in Formations) deploy next to their bodyguard.
  const unit = getUnit(state, unitId);
  const attached = (unit.attachment_data?.attached_characters ?? []) as string[];
  if (attached.length > 0) {
    const zonePx = zonePolyPx(deploymentZoneForPlayer(state, Number(unit.owner ?? 1)));
    const bgRadius = baseRadius(((unit.models ?? [{}]) as Dict[])[0]?.base_mm ?? 32);
    const occupied: Occupied[] = positions.filter((p): p is V => p !== null).map((p) => ({ position: p, radius_px: bgRadius }));
    occupied.push(...otherDeployedOccupancy(state, unitId));
    const ref = positions.length > 0 ? positions[0] : null;
    for (const c of attached) {
      const cu = getUnit(state, c);
      if (isEmpty(cu)) continue;
      if ((cu.status ?? 0) == UnitStatus.DEPLOYED) continue;
      const given = deployedCharacter(action, c);
      if (given !== null) {
        changes.push(...positionChanges(c, given.positions, given.rotations), { op: 'set', path: `units.${c}.status`, value: UnitStatus.DEPLOYED });
        continue;
      }
      const cms = (cu.models ?? []) as Dict[];
      for (let ci = 0; ci < cms.length; ci++) {
        if (ref === null) continue;
        const r = baseRadius(cms[ci].base_mm ?? 40);
        const pos = findNonOverlappingAdjacentPosition(ref, r, occupied, zonePx);
        changes.push({ op: 'set', path: `units.${c}.models.${ci}.position`, value: { x: pos.x, y: pos.y } });
        occupied.push({ position: pos, radius_px: r });
      }
      changes.push({ op: 'set', path: `units.${c}.status`, value: UnitStatus.DEPLOYED });
    }
  }
  midApply(tx, changes);
  return createResult(true, changes);
}

/** DeploymentPhase._expand_embark_ids (19.03: attached units board as one). */
function expandEmbarkIds(ctx: EngineContext, state: State, ids: unknown[]): string[] {
  const tm = servicesOf(ctx).TransportManager;
  const out: string[] = [];
  for (const id of ids) for (const g of tm.get_attached_unit_group(ctx, state, String(id))) if (!out.includes(g)) out.push(g);
  return out;
}

function embarkChanges(ctx: EngineContext, state: State, transportId: string, ids: unknown[]): Change[] {
  const unitIds = expandEmbarkIds(ctx, state, ids);
  const changes: Change[] = [];
  for (const id of unitIds) {
    changes.push({ op: 'set', path: `units.${id}.embarked_in`, value: transportId });
    changes.push({ op: 'set', path: `units.${id}.status`, value: UnitStatus.DEPLOYED });
  }
  const current = [...((getUnit(state, transportId).transport_data?.embarked_units ?? []) as string[])];
  for (const id of unitIds) if (!current.includes(id)) current.push(id);
  changes.push({ op: 'set', path: `units.${transportId}.transport_data.embarked_units`, value: current });
  return changes;
}

function attachChanges(state: State, bodyguardId: string, characterIds: string[]): Change[] {
  const bg = getUnit(state, bodyguardId);
  let ref: Dict | null = null;
  for (const m of (bg.models ?? []) as Dict[]) {
    if (notNull(m.position)) {
      ref = m.position;
      break;
    }
  }
  const occupied: Occupied[] = [];
  for (const m of (bg.models ?? []) as Dict[]) {
    if (notNull(m.position)) occupied.push({ position: coercePos(m.position), radius_px: baseRadius(m.base_mm ?? 32) });
  }
  occupied.push(...otherDeployedOccupancy(state, bodyguardId));
  const changes: Change[] = [];
  for (const c of characterIds) {
    changes.push({ op: 'set', path: `units.${c}.attached_to`, value: bodyguardId });
    changes.push({ op: 'set', path: `units.${c}.status`, value: UnitStatus.DEPLOYED });
    if (ref !== null) {
      const refV = coercePos(ref);
      const cms = (getUnit(state, c).models ?? []) as Dict[];
      for (let i = 0; i < cms.length; i++) {
        const r = baseRadius(cms[i].base_mm ?? 40);
        const pos = findNonOverlappingAdjacentPosition(refV, r, occupied);
        changes.push({ op: 'set', path: `units.${c}.models.${i}.position`, value: { x: pos.x, y: pos.y } });
        occupied.push({ position: pos, radius_px: r });
      }
    }
  }
  const current = [...((bg.attachment_data?.attached_characters ?? []) as string[]), ...characterIds];
  changes.push({ op: 'set', path: `units.${bodyguardId}.attachment_data.attached_characters`, value: current });
  return changes;
}

function processComposite(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const unitId = String(action.unit_id);
  const all = positionChanges(unitId, positionsOf(action), (action.model_rotations ?? []) as unknown[]);
  all.push({ op: 'set', path: `units.${unitId}.status`, value: UnitStatus.DEPLOYED });
  if (has(action, 'combined_char_data')) {
    const cd = (action.combined_char_data ?? {}) as Dict;
    for (const c of Object.keys(cd)) {
      for (const e of (cd[c] ?? []) as Dict[]) {
        all.push({ op: 'set', path: `units.${c}.models.${Math.trunc(Number(e.model_idx))}.position`, value: { x: e.x, y: e.y } });
        if (has(e, 'rotation') && e.rotation !== null) all.push({ op: 'set', path: `units.${c}.models.${Math.trunc(Number(e.model_idx))}.rotation`, value: e.rotation });
      }
      all.push({ op: 'set', path: `units.${c}.status`, value: UnitStatus.DEPLOYED });
    }
  }
  if (has(action, 'embark_data')) {
    const ed = (action.embark_data ?? {}) as Dict;
    all.push(...embarkChanges(ctx, state, String(ed.transport_id ?? ''), (ed.unit_ids ?? []) as unknown[]));
  }
  if (has(action, 'attach_data')) {
    const ad = (action.attach_data ?? {}) as Dict;
    all.push(...attachChanges(state, String(ad.bodyguard_id ?? ''), ((ad.character_ids ?? []) as unknown[]).map(String)));
  }
  midApply(tx, all);
  return createResult(true, all);
}

function processPlaceInReserves(_ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const unitId = String(action.unit_id);
  const reserveType = action.reserve_type ?? 'strategic_reserves';
  const changes: Change[] = [
    { op: 'set', path: `units.${unitId}.status`, value: UnitStatus.IN_RESERVES },
    { op: 'set', path: `units.${unitId}.reserve_type`, value: reserveType },
  ];
  for (const c of (getUnit(state, unitId).attachment_data?.attached_characters ?? []) as string[]) {
    const cu = getUnit(state, c);
    if (isEmpty(cu) || (cu.status ?? 0) == UnitStatus.IN_RESERVES) continue;
    changes.push({ op: 'set', path: `units.${c}.status`, value: UnitStatus.IN_RESERVES });
    changes.push({ op: 'set', path: `units.${c}.reserve_type`, value: reserveType });
  }
  midApply(tx, changes);
  return createResult(true, changes);
}

function processRepair(state: State, action: Action): ProcessResult {
  const unitId = String(action.unit_id ?? '');
  const u = getUnit(state, unitId);
  const owner = u.owner ?? u.meta?.player ?? 0;
  const la = (state.meta?.formations?.[String(owner)]?.leader_attachments ?? {}) as Dict;
  const repaired = Object.keys(la).filter((c) => la[c] === unitId);
  const changes: Change[] = [];
  if (repaired.length > 0) {
    const ad = JSON.parse(JSON.stringify(u.attachment_data ?? {})) as Dict;
    ad.attached_characters = repaired;
    changes.push({ op: 'set', path: `units.${unitId}.attachment_data`, value: ad });
    for (const c of repaired) changes.push({ op: 'set', path: `units.${c}.attached_to`, value: unitId });
  }
  return createResult(true, changes);
}

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  switch (String(action.type ?? '')) {
    case 'DEPLOY_UNIT':
      return processDeployUnit(ctx, state, action, tx);
    case 'COMPOSITE_DEPLOY':
      return processComposite(ctx, state, action, tx);
    case 'PLACE_IN_RESERVES':
      return processPlaceInReserves(ctx, state, action, tx);
    case 'SWITCH_PLAYER': {
      const np = Number(action.new_player ?? 0);
      const changes: Change[] = np > 0 ? [{ op: 'set', path: 'meta.active_player', value: action.new_player }] : [];
      if (changes.length > 0) midApply(tx, changes);
      return createResult(true, changes);
    }
    case 'END_DEPLOYMENT':
      completePhase(ctx, state, tx); // emit_signal("phase_completed") inside process_action
      return createResult(true, []);
    case 'EMBARK_UNITS_DEPLOYMENT': {
      const changes = embarkChanges(ctx, state, String(action.transport_id), (action.unit_ids ?? []) as unknown[]);
      midApply(tx, changes);
      return createResult(true, changes);
    }
    case 'ATTACH_CHARACTER_DEPLOYMENT': {
      const changes = attachChanges(state, String(action.bodyguard_id), ((action.character_ids ?? []) as unknown[]).map(String));
      midApply(tx, changes);
      return createResult(true, changes);
    }
    case 'REPAIR_FORMATION_ATTACHMENT':
      return processRepair(state, action);
    case ORK11E_SPLIT_UNIT: {
      const res = splitDiffs(state, String(action.unit_id ?? ''));
      ctx.logger.info(res.log);
      return createResult(true, res.diffs);
    }
    default:
      return createResult(false, [], 'Unknown action type: ' + String(action.type ?? ''));
  }
}

export const deploymentPhase = setupPhaseHandler({
  phase: Phase.DEPLOYMENT,
  // TurnManager's titanic_skips live in phase_state.deployment (core/turn-order.ts); DeploymentPhase has no members of its own.
  section: null,
  actionTypes: DEPLOYMENT_ACTIONS,
  onEnter(_ctx, state) {
    // _initialize_deployment: everything already deployed -> phase_completed inside enter_phase.
    if (allUnitsDeployed(state)) return { complete: 'now' };
  },
  validate,
  process,
  shouldComplete: (_ctx, state) => allUnitsDeployed(state),
  availableActions: (_ctx, state) => deploymentAvailableActions(state),
});

/**
 * DeploymentPhase.get_available_actions (display names as GameState.get_unit_display_name).
 * DEPLOY_UNIT is a template: the caller adds model_positions (and rotations).
 * PLACE_IN_RESERVES is not offered, as in Godot: reserves are declared in
 * Formations; DeploymentPhase keeps it in validate/process only as an AI
 * fallback / auto-timeout safety net (DeploymentPhase.gd:1408-1412).
 */
export function deploymentAvailableActions(state: State): Dict[] {
  const out: Dict[] = [];
  const cur = currentPlayer(state);
  for (const id of deploymentUndeployedUnits(state, cur)) {
    const meta = getUnit(state, id).meta ?? {};
    out.push({ type: 'DEPLOY_UNIT', unit_id: id, description: 'Deploy ' + String(meta.display_name ?? meta.name ?? id) });
  }
  if (deploymentUndeployedUnits(state, cur).length === 0) {
    const other = 3 - cur;
    if (deploymentUndeployedUnits(state, other).length > 0) out.push({ type: 'SWITCH_PLAYER', new_player: other, description: `Switch to Player ${other}` });
  }
  if (allUnitsDeployed(state)) out.push({ type: 'END_DEPLOYMENT', description: 'End Deployment Phase' });
  return out;
}
