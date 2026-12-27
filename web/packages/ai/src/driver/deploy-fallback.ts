// AIPlayer's failed-deployment handling (AIPlayer.gd:3859-4020): when a
// DEPLOY_UNIT the decision maker produced is rejected, up to 5 retries at
// random wall-free centres inside the zone polygon (AI RNG), each submitted;
// then Strategic Reserves, then reserves past the caps ("stuck unit"), then
// the unit is marked failed so the driver stops offering it. These change
// trajectories (and draw from the AI RNG), so the driver loop must run them
// exactly; the oracle test reproduces the recorded retries with them.

import { dist, gdFormat, str, vec, type V } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import type { AiContext } from '../context.ts';
import { gdFloat, get, isEmpty, type Dict } from '../gd.ts';
import { aiRandf } from '../rng.ts';
import {
  generateFormationPositions,
  getAllDeployedModelPositions,
  getDeploymentZoneBounds,
  getDeploymentZonePolygonPixels,
  resolveFormationCollisions,
  type Obstacle,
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
  // GODOT DEFECT AI5-DEPLOY-FIT (switch; AI quality, not a rule): Godot spaces the retries' models by a round base_mm
  // and tries 5 random centres, so units on oval bases (Warbikers, Deffkoptas) nearly always end up in reserves.
  // Fixed: first the legal block nearest to the wanted spot, spaced by the real base shape.
  if (!godotDefect(c.engine, 'AI5-DEPLOY-FIT')) {
    let tries = 0;
    for (const positions of fittingBlocks(c, unit, deployed, poly, zone, original)) {
      const fit: Dict = {
        type: 'DEPLOY_UNIT', unit_id: unitId, model_positions: positions, model_rotations: models.map(() => 0.0), player,
        _ai_description: `Deployed ${unitName} (nearest spot its bases fit)`,
      };
      c.mem.driver.currentPhaseActions += 1;
      out.submitted.push(fit);
      const r = submit(fit);
      if (r.success) {
        c.log(`AIPlayer: Deployment of ${unitName} fitted to its bases`);
        out.accepted = fit;
        return out;
      }
      c.log(`AIPlayer: Fitted deployment refused for ${unitName}: ${str(r.error ?? '')}`);
      if (++tries >= 5) break;
    }
  }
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
  const fb = fallbackToReserves(c, player, unitId, unitName, submit);
  out.submitted.push(...fb.submitted);
  out.accepted = fb.accepted;
  return out;
}

const FIT_STEP_PX = 20;
const FIT_GAP_PX = 6;

/**
 * AI5-DEPLOY-FIT: legal rank-and-file blocks of the whole unit inside its zone, nearest to the refused decision's spot
 * first. Models stand at rotation 0 a small gap apart (so the block is coherent), clear of walls and other models.
 */
function* fittingBlocks(c: AiContext, unit: Dict, deployed: readonly Obstacle[], poly: readonly V[], zone: { min_x: number; max_x: number; min_y: number; max_y: number }, original: Dict): Generator<V[]> {
  const models = get(unit, 'models', []) as Dict[];
  if (models.length === 0 || poly.length === 0) return;
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  // The widest base decides the spacing: the smallest step along each axis at which two of them stand clear.
  const widest = models.reduce((a, b) => (gdFloat(get(b, 'base_mm', 32)) > gdFloat(get(a, 'base_mm', 32)) ? b : a));
  const spacing = (x: number, y: number): number => {
    let s = 10;
    while (s < 600 && c.measurement.shapesOverlap(vec(0, 0), widest, 0.0, vec(x * s, y * s), widest, 0.0)) s += 2;
    return s + FIT_GAP_PX;
  };
  const sx = spacing(1, 0), sy = spacing(0, 1);
  const wanted = ((get(original, 'model_positions', []) ?? []) as Dict[]).filter((p) => p !== null && typeof p === 'object');
  const goal = wanted.length > 0
    ? vec(wanted.reduce((t, p) => t + gdFloat(get(p, 'x', 0)), 0) / wanted.length, wanted.reduce((t, p) => t + gdFloat(get(p, 'y', 0)), 0) / wanted.length)
    : vec((zone.min_x + zone.max_x) / 2, (zone.min_y + zone.max_y) / 2);
  const centres: V[] = [];
  for (let x = zone.min_x; x <= zone.max_x; x += FIT_STEP_PX) for (let y = zone.min_y; y <= zone.max_y; y += FIT_STEP_PX) centres.push(vec(x, y));
  centres.sort((a, b) => dist(a, goal) - dist(b, goal));
  const n = models.length;
  const blocks: V[][] = [];
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    if (cols > 1 && Math.ceil(n / (cols - 1)) === rows) continue; // no wider than it has to be
    const w = (cols - 1) * sx, h = (rows - 1) * sy;
    blocks.push(models.map((_, i) => vec((i % cols) * sx - w / 2, Math.floor(i / cols) * sy - h / 2)));
  }
  const reach = (b: V[]): number => Math.max(...b.map((p) => Math.hypot(p.x, p.y)));
  blocks.sort((a, b) => reach(a) - reach(b)); // compact blocks first
  for (const centre of centres) {
    for (const block of blocks) {
      const at = block.map((p) => vec(centre.x + p.x, centre.y + p.y));
      const fits = at.every((p, i) => isPointInPolygonPx(p, poly)
        && placement.shapeWhollyInPolygon(p, models[i], 0.0, poly)
        && !c.measurement.modelOverlapsAnyWall(models[i], p, 0.0, keywords)
        && !deployed.some((o) => c.measurement.shapesOverlap(p, models[i], 0.0, o.position, o as unknown as Dict, gdFloat(get(o, 'rotation', 0.0)))));
      if (fits) {
        yield at;
        break;
      }
    }
  }
}

/** _fallback_to_reserves(player, unit_id, unit_name) */
export function fallbackToReserves(c: AiContext, player: number, unitId: string, unitName: string, submit: Submit): FallbackOutcome {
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
  c.log(`AIPlayer: Failed to place ${unitName} in reserves: ${str(r.error ?? '')} / ${str(s.error ?? '')} — marking as failed to prevent infinite loop`);
  c.mem.driver.failedDeployUnitIds.push(unitId);
  return out;
}
