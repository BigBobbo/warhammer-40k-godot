// AIPlayer's failed-deployment handling (AIPlayer.gd:3859-4020): when a
// DEPLOY_UNIT the decision maker produced is rejected, up to 5 retries at
// random wall-free centres inside the zone polygon (AI RNG), each submitted;
// then Strategic Reserves, then reserves past the caps ("stuck unit"), then
// the unit is marked failed so the driver stops offering it. These change
// trajectories (and draw from the AI RNG), so the driver loop must run them
// exactly; the oracle test reproduces the recorded retries with them.

import { gdFormat, str, vec } from '@w40k/engine/compat';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { godotDefectOn } from '@w40k/engine/engine';
import { findDeploymentPlace } from '@w40k/engine/phases/setup';
import type { State } from '@w40k/engine/core';
import type { AiContext } from '../context.ts';
import { gdFloat, get, isEmpty, type Dict } from '../gd.ts';
import { aiRandf } from '../rng.ts';
import {
  generateFormationPositions,
  getAllDeployedModelPositions,
  getDeploymentZoneBounds,
  getDeploymentZonePolygonPixels,
  resolveFormationCollisions,
} from '../util.ts';

/** NetworkIntegration.route_action as the driver sees it: success, or an error. */
export type Submit = (action: Dict) => { success: boolean; error?: unknown };

/** What the fallback chain did: every action it submitted, in order, and the one that succeeded (null = none). */
export interface FallbackOutcome { submitted: Dict[]; accepted: Dict | null }

/** _handle_failed_deployment(player, original_decision) */
export function handleFailedDeployment(c: AiContext, snapshot: Dict, player: number, original: Dict, submit: Submit): FallbackOutcome {
  const out: FallbackOutcome = { submitted: [], accepted: null };
  const unitId = str(get(original, 'unit_id', ''));
  if (unitId === '') return out;
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return out;
  const unitName = str(get(get(unit, 'meta', {}), 'name', unitId));
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  c.log(`AIPlayer: Deployment retry for ${unitName} (player ${player})`);
  const zone = getDeploymentZoneBounds(snapshot, player);
  const models = get(unit, 'models', []) as Dict[];
  const first = models.length > 0 ? models[0] : {};
  const baseMm = gdFloat(get(first, 'base_mm', 32));
  const baseType = get(first, 'base_type', 'circular');
  const baseDims = get(first, 'base_dimensions', {});
  const deployed = getAllDeployedModelPositions(snapshot);
  const zw = zone.max_x - zone.min_x;
  const zh = zone.max_y - zone.min_y;
  const poly = getDeploymentZonePolygonPixels(snapshot, player);
  for (let attempt = 0; attempt < 5; attempt++) {
    let best = vec(0, 0);
    let found = false;
    for (let sample = 0; sample < 20; sample++) {
      const x = zone.min_x + 80 + aiRandf(c.mem) * (zw - 160);
      const y = zone.min_y + 80 + aiRandf(c.mem) * (zh - 160);
      const t = vec(x, y);
      if (poly.length > 0 && !isPointInPolygonPx(t, poly)) continue;
      if (!c.measurement.modelOverlapsAnyWall(first, t, 0.0, keywords)) {
        best = t;
        found = true;
        break;
      }
    }
    if (!found) {
      c.log(`AIPlayer: Deployment retry ${attempt + 1} for ${unitName}: no wall-free center found`);
      continue;
    }
    let positions = generateFormationPositions(best, models.length, baseMm, zone);
    positions = resolveFormationCollisions(c, positions, baseMm, deployed, zone, baseType, baseDims);
    if (positions.some((p) => c.measurement.modelOverlapsAnyWall(first, p, 0.0, keywords))) {
      c.log(`AIPlayer: Deployment retry ${attempt + 1} for ${unitName}: formation positions overlap walls`);
      continue;
    }
    const retry: Dict = {
      type: 'DEPLOY_UNIT',
      unit_id: unitId,
      model_positions: positions,
      model_rotations: models.map(() => 0.0),
      player,
      _ai_description: `Deployed ${unitName} (retry ${attempt + 1})`,
    };
    c.log(gdFormat('AIPlayer: Deployment retry %d for %s at center (%.0f, %.0f)', [attempt + 1, unitName, best.x, best.y]));
    c.mem.driver.currentPhaseActions += 1;
    out.submitted.push(retry);
    const r = submit(retry);
    if (r.success) {
      c.log(`AIPlayer: Deployment retry ${attempt + 1} succeeded for ${unitName}`);
      out.accepted = retry;
      return out;
    }
    c.log(`AIPlayer: Deployment retry ${attempt + 1} failed for ${unitName}: ${str(r.error ?? '')}`);
  }
  const fb = fallbackToReserves(c, player, unitId, unitName, submit, snapshot);
  out.submitted.push(...fb.submitted);
  out.accepted = fb.accepted;
  return out;
}

/** _fallback_to_reserves(player, unit_id, unit_name) */
export function fallbackToReserves(c: AiContext, player: number, unitId: string, unitName: string, submit: Submit, snapshot?: Dict): FallbackOutcome {
  const out: FallbackOutcome = { submitted: [], accepted: null };
  c.log(`AIPlayer: All deployment retries failed for ${unitName}, placing in reserves`);
  const action: Dict = { type: 'PLACE_IN_RESERVES', unit_id: unitId, reserve_type: 'strategic_reserves', player, _ai_description: `${unitName} placed in reserves (fallback)` };
  c.mem.driver.currentPhaseActions += 1;
  out.submitted.push(action);
  const r = submit(action);
  if (r.success) {
    c.log(`AIPlayer: Successfully placed ${unitName} in strategic reserves`);
    out.accepted = action;
    return out;
  }
  c.log(`AIPlayer: Reserves rejected ${unitName} (${str(r.error ?? '')}) — placing it past the reserves caps so deployment can finish`);
  const stuck: Dict = { ...action, stuck_unit_fallback: true, _ai_description: `${unitName} placed in reserves past the caps (no legal position)` };
  c.mem.driver.currentPhaseActions += 1;
  out.submitted.push(stuck);
  const s = submit(stuck);
  if (s.success) {
    out.accepted = stuck;
    return out;
  }
  // GODOT DEFECT RES-UNDECLARED (switch): the engine refuses reserves while the unit has a legal place, so take that place.
  const place = snapshot && !godotDefectOn(snapshot, 'RES-UNDECLARED') ? findDeploymentPlace(c.engine, snapshot as State, unitId) : null;
  if (place !== null) {
    const found: Dict = { type: 'DEPLOY_UNIT', unit_id: unitId, model_positions: place.positions, model_rotations: place.rotations, player, _ai_description: `Deployed ${unitName} (searched the zone)` };
    c.mem.driver.currentPhaseActions += 1;
    out.submitted.push(found);
    if (submit(found).success) {
      out.accepted = found;
      return out;
    }
  }
  c.log(`AIPlayer: Failed to place ${unitName} in reserves: ${str(r.error ?? '')} / ${str(s.error ?? '')} — marking as failed to prevent infinite loop`);
  c.mem.driver.failedDeployUnitIds.push(unitId);
  return out;
}
