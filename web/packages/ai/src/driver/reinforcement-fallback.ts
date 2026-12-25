// AIPlayer._handle_failed_reinforcement (AIPlayer.gd:4021-4126): when a
// PLACE_REINFORCEMENT the decision maker produced is rejected, up to 5 retries
// around random centres inside the reinforcement bounds (AI RNG: two draws per
// attempt, x then y, drawn even when the attempt then fails validation), each
// validated like _decide_reserves_arrival and submitted; when all fail the unit
// is marked failed (driver.failedReinforcementUnitIds) so the driver stops
// offering it. Mirrors driver/deploy-fallback.ts.

import { gdFormat, str, vec } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdFloat, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { aiRandf } from '../rng.ts';
import { generateFormationPositions, getAllDeployedModelPositions, resolveFormationCollisions } from '../util.ts';
import { checkFormationCoherency, getEnemyModelPositionsFromSnapshot, getReinforcementZoneBounds, isValidReinforcementPosition } from '../phases/reserves.ts';
import { formationReallyOverlaps } from '../move/collision.ts';
import type { FallbackOutcome, Submit } from './deploy-fallback.ts';

/** _handle_failed_reinforcement(player, original_decision). `snapshot` = GameState.create_snapshot at the time of the retry. */
export function handleFailedReinforcement(c: AiContext, snapshot: Dict, player: number, original: Dict, submit: Submit): FallbackOutcome {
  const out: FallbackOutcome = { submitted: [], accepted: null };
  const unitId = str(get(original, 'unit_id', ''));
  if (unitId === '') return out;
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return out;
  const unitName = str(get(get(unit, 'meta', {}), 'name', unitId));
  const reserveType = str(get(unit, 'reserve_type', 'deep_strike'));
  c.log(`AIPlayer: Reinforcement retry for ${unitName} (player ${player}, ${reserveType})`);

  const models = get(unit, 'models', []) as Dict[];
  const first: Dict = models.length > 0 ? models[0] : {};
  const baseMm = gdFloat(get(first, 'base_mm', 32));
  const baseType = get(first, 'base_type', 'circular');
  const baseDims = get(first, 'base_dimensions', {});
  let aliveCount = 0;
  for (const m of models) if (truthy(get(m, 'alive', true))) aliveCount += 1;
  if (aliveCount === 0) {
    c.log(`AIPlayer: No alive models in ${unitName}, skipping reinforcement`);
    c.mem.driver.failedReinforcementUnitIds.push(unitId);
    return out;
  }

  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number; // GameState.get_battle_round()
  const deployed = getAllDeployedModelPositions(snapshot);
  const enemyModelPositions = getEnemyModelPositionsFromSnapshot(c, snapshot, player);
  const bounds = getReinforcementZoneBounds(c, reserveType, player, snapshot, battleRound);

  for (let attempt = 0; attempt < 5; attempt++) {
    const zoneWidth = bounds.max_x - bounds.min_x;
    const zoneHeight = bounds.max_y - bounds.min_y;
    const x = bounds.min_x + 80 + aiRandf(c.mem) * (zoneWidth - 160);
    const y = bounds.min_y + 80 + aiRandf(c.mem) * (zoneHeight - 160);
    const testCenter = vec(x, y);

    let positions = generateFormationPositions(testCenter, aliveCount, baseMm, bounds);
    positions = resolveFormationCollisions(c, positions, baseMm, deployed, bounds, baseType, baseDims);

    let valid = true;
    for (const pos of positions) {
      if (!isValidReinforcementPosition(c, pos, baseMm, enemyModelPositions, reserveType, bounds, snapshot, player, battleRound)) {
        valid = false;
        break;
      }
    }
    if (valid && !checkFormationCoherency(c, positions, baseMm)) valid = false;
    if (valid && formationReallyOverlaps(c, positions, baseMm, baseType, baseDims, deployed)) valid = false;
    if (!valid) {
      c.log(`AIPlayer: Reinforcement retry ${attempt + 1} for ${unitName}: invalid placement`);
      continue;
    }

    const fullPositions: unknown[] = [];
    let aliveIdx = 0;
    for (let i = 0; i < models.length; i++) {
      if (truthy(get(models[i], 'alive', true)) && aliveIdx < positions.length) {
        fullPositions.push(positions[aliveIdx]);
        aliveIdx += 1;
      } else fullPositions.push(null);
    }
    const retry: Dict = {
      type: 'PLACE_REINFORCEMENT',
      unit_id: unitId,
      model_positions: fullPositions,
      model_rotations: models.map(() => 0.0),
      player,
      _ai_description: `${unitName} arrives from ${reserveType === 'deep_strike' ? 'Deep Strike' : 'Reserves'} (retry ${attempt + 1})`,
    };
    c.log(gdFormat('AIPlayer: Reinforcement retry %d for %s at center (%.0f, %.0f)', [attempt + 1, unitName, testCenter.x, testCenter.y]));
    c.mem.driver.currentPhaseActions += 1;
    out.submitted.push(retry);
    const r = submit(retry);
    if (r.success) {
      c.log(`AIPlayer: Reinforcement retry ${attempt + 1} succeeded for ${unitName}`);
      out.accepted = retry;
      return out;
    }
    c.log(`AIPlayer: Reinforcement retry ${attempt + 1} failed for ${unitName}: ${str(r.error ?? '')}`);
  }
  c.log(`AIPlayer: All reinforcement retries failed for ${unitName} — skipping (unit stays in reserves)`);
  c.mem.driver.failedReinforcementUnitIds.push(unitId);
  return out;
}
