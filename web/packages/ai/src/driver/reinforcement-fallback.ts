// AIPlayer._handle_failed_reinforcement (AIPlayer.gd:4021-4140) — AI4. Up to
// 5 retries at random centres inside the reinforcement zone (AI RNG, Godot's
// draw order), then the unit is skipped (stays in reserves). The reserves
// geometry (_get_reinforcement_zone_bounds, _is_valid_reinforcement_position,
// _get_enemy_model_positions_from_snapshot, _check_formation_coherency,
// _formation_really_overlaps) belongs to the MOVEMENT decider (AI3, reserves
// arrival 7746-8911) and is reached through its plug-in helpers.

import { Phase } from '@w40k/engine/state';
import { vec, type V } from '@w40k/engine/compat';
import { NotPortedError } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { aiRandf } from '../rng.ts';
import { generateFormationPositions, getAllDeployedModelPositions, resolveFormationCollisions } from '../util.ts';
import { phasePlugin } from '../phases/registry.ts';
import type { DriverHandle } from './interfaces.ts';

type Helper = (...a: unknown[]) => unknown;

function helper(name: string): Helper {
  const fn = phasePlugin(Phase.MOVEMENT)?.helpers?.[name] as unknown as Helper | undefined;
  if (fn === undefined) throw new NotPortedError('R (movement / terrain movement / engagement)', `AIDecisionMaker.${name} (MOVEMENT plug-in helper, AI3; needed by AIPlayer._handle_failed_reinforcement)`);
  return fn;
}

export function handleFailedReinforcement(drv: DriverHandle & { bumpActions(): void }, player: number, original: Dict): void {
  const c = drv.c;
  const unitId = String(get(original, 'unit_id', ''));
  if (unitId === '') return;
  const snapshot = drv.snapshot();
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return;
  const unitName = String(get(get(unit, 'meta', {}), 'name', unitId));
  const reserveType = String(get(unit, 'reserve_type', 'deep_strike'));
  c.log(`AIPlayer: Reinforcement retry for ${unitName} (player ${player}, ${reserveType})`);
  const models = get(unit, 'models', []) as Dict[];
  const first = models.length > 0 ? models[0] : {};
  const baseMm = get(first, 'base_mm', 32) as number;
  const baseType = get(first, 'base_type', 'circular');
  const baseDims = get(first, 'base_dimensions', {});
  const alive = models.filter((m) => truthy(get(m, 'alive', true))).length;
  if (alive === 0) {
    c.log(`AIPlayer: No alive models in ${unitName}, skipping reinforcement`);
    c.mem.driver.failedReinforcementUnitIds.push(unitId);
    return;
  }
  const round = gdInt(get(get(snapshot, 'meta', {}), 'battle_round', 1));
  const deployed = getAllDeployedModelPositions(snapshot);
  const enemyPos = helper('getEnemyModelPositionsFromSnapshot')(snapshot, player);
  const bounds = helper('getReinforcementZoneBounds')(c, reserveType, player, snapshot, round) as Dict;
  for (let attempt = 0; attempt < 5; attempt++) {
    const minX = gdFloat(get(bounds, 'min_x', 0.0));
    const minY = gdFloat(get(bounds, 'min_y', 0.0));
    const zw = gdFloat(get(bounds, 'max_x', 1760.0)) - minX;
    const zh = gdFloat(get(bounds, 'max_y', 2400.0)) - minY;
    const x = minX + 80 + aiRandf(c.mem) * (zw - 160);
    const y = minY + 80 + aiRandf(c.mem) * (zh - 160);
    const center = vec(x, y);
    let positions: V[] = generateFormationPositions(center, alive, baseMm, bounds as never);
    positions = resolveFormationCollisions(c, positions, baseMm, deployed, bounds as never, baseType, baseDims);
    let valid = true;
    for (const p of positions) {
      if (!(helper('isValidReinforcementPosition')(c, p, baseMm, enemyPos, reserveType, bounds, snapshot, player, round) as boolean)) {
        valid = false;
        break;
      }
    }
    if (valid && !(helper('checkFormationCoherency')(positions, baseMm) as boolean)) valid = false;
    if (valid && (helper('formationReallyOverlaps')(c, positions, baseMm, baseType, baseDims, deployed) as boolean)) valid = false;
    if (!valid) {
      c.log(`AIPlayer: Reinforcement retry ${attempt + 1} for ${unitName}: invalid placement`);
      continue;
    }
    const full: unknown[] = [];
    let ai = 0;
    for (let i = 0; i < models.length; i++) {
      if (truthy(get(models[i], 'alive', true)) && ai < positions.length) full.push(positions[ai++]);
      else full.push(null);
    }
    const action: Dict = { type: 'PLACE_REINFORCEMENT', unit_id: unitId, model_positions: full, model_rotations: models.map(() => 0.0), player,
      _ai_description: `${unitName} arrives from ${reserveType === 'deep_strike' ? 'Deep Strike' : 'Reserves'} (retry ${attempt + 1})` };
    drv.bumpActions();
    const r = drv.submit(action);
    if (r.success) {
      c.log(`AIPlayer: Reinforcement retry ${attempt + 1} succeeded for ${unitName}`);
      return;
    }
    c.log(`AIPlayer: Reinforcement retry ${attempt + 1} failed for ${unitName}: ${String(r.error ?? r.errors ?? '')}`);
  }
  c.log(`AIPlayer: All reinforcement retries failed for ${unitName} — skipping (unit stays in reserves)`);
  c.mem.driver.failedReinforcementUnitIds.push(unitId);
}
