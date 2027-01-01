// 21.02 SURGE and 20.04 INGRESS move types (11e):
// scripts/rules/movetypes/SurgeMove.gd (115) and IngressMove.gd (146).
// Codex call site: arae_shrike_violation (CustodesDetachments, IngressMove :95).

import type { Change } from '../../core/diff.ts';
import { truthy } from '../../core/queries.ts';
import { str, strVector2 } from '../../compat/format.ts';
import { dist, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { baseRadiusPx, makeShape } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { whollyWithinPx, pmOverlapsPolygonPx } from '../../geometry/polygon.ts';
import { attachedUnitTargetId } from '../attached.ts';
import { BaseMoveType, baseAfterMovingConditions } from './basic.ts';
import { alive, distPx, flag, get, groupIds, has, hasKeyword, isEmpty, modelsOf, onBattlefield, ownerOf, positioned, setFlag, unitOf, unitsOf } from './common.ts';
import type { Dict, EndConditions, Eligibility, MoveEnv, MoveRng } from './common.ts';
import { cannotBeMoved } from '../immobile.ts';

/** 21.02 SURGE: triggered move toward the closest enemy. */
export class SurgeMove extends BaseMoveType {
  readonly id = 'surge';
  readonly displayName = 'Surge';

  override eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit) || !onBattlefield(unit)) return { eligible: false, reasons: ['unit not on the battlefield'] };
    if (truthy(flag(unit, 'battle_shocked', false))) return { eligible: false, reasons: ['battle-shocked units cannot surge'] };
    if (cannotBeMoved(env.ctx, unit)) return { eligible: false, reasons: ['Move "-": this unit cannot be moved (02.02)'] };
    if (env.eng.isUnitEngaged(unitId, board)) return { eligible: false, reasons: ['unit is engaged'] };
    if (truthy(flag(unit, 'moved_this_phase', false))) return { eligible: false, reasons: ['unit has already moved this phase'] };
    return { eligible: true, reasons: [] };
  }

  override maxDistanceInches(_env: MoveEnv, _unit: Dict, context: Dict): number {
    return Number(get(context, 'max_inches', 0.0));
  }

  /** BEFORE MOVING: the closest on-battlefield enemy unit (AIRCRAFT ignored unless the surger can FLY), as its Attached unit's head. */
  override beforeMoving(_env: MoveEnv, unitId: string, board: Dict, _rng: MoveRng | null, _context: Dict): Dict {
    return { surge_target: surgeTarget(unitId, board) };
  }

  override afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, context: Dict): EndConditions {
    const base = baseAfterMovingConditions(board, unitId);
    if (!base.ok) return base;
    const targetGroup = surgeTargetGroupIds(str(get(context, 'surge_target', '')), board);
    const unit = unitOf(board, unitId);
    const owner = ownerOf(unit);
    const units = unitsOf(board);
    for (const otherId of Object.keys(units)) {
      if (otherId === unitId || targetGroup.includes(otherId)) continue;
      const other = units[otherId];
      if (ownerOf(other) === owner) continue;
      if (env.eng.checkUnitsInEngagementRange(unit, other, board)) return { ok: false, violations: [`surge move ended engaged with a non-target unit (${otherId})`] };
    }
    return { ok: true, violations: [] };
  }

  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [setFlag(unitId, 'moved_this_phase', true), setFlag(unitId, 'surged', true)];
  }
}

/** SurgeMove.before_moving's target: "" when there is none. */
export function surgeTarget(unitId: string, board: Dict): string {
  const unit = unitOf(board, unitId);
  const owner = ownerOf(unit);
  let bestId = '';
  let bestDist = Infinity;
  const canFly = hasKeyword(unit, 'FLY');
  const units = unitsOf(board);
  for (const otherId of Object.keys(units)) {
    const other = units[otherId];
    if (ownerOf(other) === owner) continue;
    if (!onBattlefield(other) || get(other, 'embarked_in', null) !== null) continue;
    if (!canFly && hasKeyword(other, 'AIRCRAFT')) continue;
    for (const um of modelsOf(unit)) {
      if (!alive(um) || !positioned(um)) continue;
      for (const em of modelsOf(other)) {
        if (!alive(em) || !positioned(em)) continue;
        const d = distPx(um, em);
        if (d < bestDist) {
          bestDist = d;
          bestId = otherId;
        }
      }
    }
  }
  if (bestId !== '') bestId = str(attachedUnitTargetId(bestId, board));
  return bestId;
}

/** SurgeMove.target_group_ids: the surge target's Attached-unit components (the target itself included). */
export function surgeTargetGroupIds(targetId: string, board: Dict): string[] {
  if (targetId === '') return [];
  const head = str(attachedUnitTargetId(targetId, board));
  const out = groupIds(head, board);
  if (!out.includes(targetId)) out.push(targetId);
  return out;
}

export interface IngressContext {
  battle_round?: number;
  deep_strike?: boolean;
  /** opponent deployment zone polygon (px) */
  opponent_zone?: V[];
  /** {x, y} inches; default 44 x 60 */
  board_size_inches?: { x: number; y: number };
  /** arriving model dicts, parallel to model_positions */
  models?: Dict[];
}

/** 20.04 INGRESS: strategic reserves arrive by set-up. */
export class IngressMove extends BaseMoveType {
  readonly id = 'ingress';
  readonly displayName = 'Ingress';

  override eligible(_env: MoveEnv, unitId: string, board: Dict): Eligibility {
    const unit = unitOf(board, unitId);
    if (isEmpty(unit)) return { eligible: false, reasons: ['unknown unit'] };
    if (!truthy(flag(unit, 'in_reserves', false)) && Math.trunc(Number(get(unit, 'status', -1))) !== 7) {
      return { eligible: false, reasons: ['unit is not in strategic reserves'] };
    }
    return { eligible: true, reasons: [] };
  }

  /**
   * IngressMove.validate_setup(unit_id, board, model_positions (px), context):
   * wholly within 6" of an edge (not Deep Strike), > 8" from enemy models
   * (centre distance minus both radii; enemy base_mm default 32), Arae-Shrike,
   * and before round 3 not within the opponent's zone (not Deep Strike).
   */
  validateSetup(env: MoveEnv, unitId: string, board: Dict, modelPositions: readonly V[], context: IngressContext): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    const battleRound = Math.trunc(Number(context.battle_round ?? 1));
    const deepStrike = truthy(context.deep_strike ?? false);
    const bs = context.board_size_inches ?? { x: 44, y: 60 };
    const boardW = bs.x * 40.0;
    const boardH = bs.y * 40.0;
    const edgePx = 6.0 * 40.0;
    const enemyPx = 8.0 * 40.0;
    const models = context.models ?? [];
    for (let i = 0; i < modelPositions.length; i++) {
      const pos = modelPositions[i];
      const selfModel: Dict = i < models.length && models[i] !== null && typeof models[i] === 'object' && !Array.isArray(models[i]) ? models[i] : {};
      const selfR = has(selfModel, 'base_mm') ? baseRadiusPx(Math.trunc(Number(selfModel.base_mm))) : 0.0;
      if (!deepStrike && !whollyWithinSetupDistance(pos, selfModel, boardW, boardH, edgePx)) {
        errors.push(`model at ${vecStr(pos)} is not wholly within 6" of a battlefield edge`);
      }
      const owner = ownerOf(unitOf(board, unitId));
      const units = unitsOf(board);
      for (const otherId of Object.keys(units)) {
        const other = units[otherId];
        if (ownerOf(other) === owner) continue;
        for (const em of modelsOf(other)) {
          if (!alive(em) || !positioned(em)) continue;
          const ep = em.position;
          const epv = vec(Number(ep.x), Number(ep.y));
          const er = baseRadiusPx(Math.trunc(Number(get(em, 'base_mm', 32))));
          if (dist(pos, epv) - selfR - er < enemyPx) {
            errors.push(`model at ${vecStr(pos)} is within 8" of an enemy model`);
            break;
          }
        }
      }
      const arae = str(env.ctx.codex.first('arae_shrike_violation', env, unitId, pos, selfR) ?? '');
      if (arae !== '') errors.push(`model at ${vecStr(pos)} is ${arae}`);
      if (battleRound < 3 && !deepStrike) {
        const zone = context.opponent_zone ?? [];
        if (zone.length >= 3 && inOpponentZone(pos, models, i, zone)) errors.push(`model at ${vecStr(pos)} is inside the opponent's deployment zone before battle round 3`);
      }
    }
    return { valid: errors.length === 0, errors };
  }

  override afterMovingEffects(_env: MoveEnv, unitId: string): Change[] {
    return [
      setFlag(unitId, 'moved', true),
      setFlag(unitId, 'arrived_from_reserves', true),
      setFlag(unitId, 'no_moves_until_charge_phase', true),
      { op: 'set', path: `units.${unitId}.status`, value: 2 },
    ];
  }
}

/** str(Vector2) as Godot 4.4 prints it: "(230.0, 1200.0)". */
function vecStr(v: V): string {
  return strVector2(v);
}

function whollyWithinSetupDistance(pos: V, model: Dict, w: number, h: number, edge: number): boolean {
  if (isEmpty(model)) return Math.min(Math.min(pos.x, w - pos.x), Math.min(pos.y, h - pos.y)) <= edge;
  const bands: V[][] = [
    [vec(0, 0), vec(w, 0), vec(w, edge), vec(0, edge)],
    [vec(0, h - edge), vec(w, h - edge), vec(w, h), vec(0, h)],
    [vec(0, 0), vec(edge, 0), vec(edge, h), vec(0, h)],
    [vec(w - edge, 0), vec(w, 0), vec(w, h), vec(w - edge, h)],
  ];
  const rot = Number(get(model, 'rotation', 0.0));
  for (const band of bands) if (whollyWithinPx(pos, model as GeomModel, rot, band)) return true;
  return false;
}

function inOpponentZone(pos: V, models: readonly Dict[], index: number, zone: readonly V[]): boolean {
  if (index >= 0 && index < models.length && models[index] !== null && typeof models[index] === 'object') {
    return pmOverlapsPolygonPx({ pos, rot: Number(get(models[index], 'rotation', 0.0)), shape: makeShape(models[index] as GeomModel) }, zone);
  }
  return isPointInPolygonPx(pos, zone);
}
