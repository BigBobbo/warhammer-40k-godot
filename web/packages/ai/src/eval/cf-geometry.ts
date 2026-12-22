// Measurement / TerrainManager queries the charge and fight deciders call
// (AIDecisionMaker.gd `_measurement()` / `_terrain_manager()` sites in
// :18246-22558, :27760-28040), over the engine's bit-exact geometry on STATE
// models (px positions, float32): no px -> inch -> px round trip where the
// engine offers a px-native query.
//
//   Measurement.model_to_model_distance_inches   engine rules/movetypes distIn
//   Measurement.is_in_engagement_range_shape_aware  rules/movetypes inEngagementRange
//   Measurement.is_within_coherency               distIn <= 2.05", vertical <= 5.05"
//   Measurement.models_overlap                    geometry shapesOverlapPx (m1's shape test)
//   Measurement.model_overlaps_any_wall           phases/setup placement.modelOverlapsAnyWall
//   TerrainManager.get_engagement_range_for_positions  geometry engagementRangeForPositions
//   TerrainManager.calculate_charge_terrain_penalty    geometry chargeTerrainPenalty
//
// Also `engineTerrainPort`: a TerrainPort (context.ts) whose charge / movement
// terrain penalties are the engine's; the hidden / detection queries stay the
// owner's stubs (pass the result through createAiContext's `ports.terrain`).

import { vec, type V } from '@w40k/engine/compat';
import type { EngineContext, State } from '@w40k/engine/core';
import { chargeTerrainPenalty, engagementRangeForPositions, makeShape, shapesOverlapPx, type GeomModel } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import { distIn, inEngagementRange, verticalIn } from '@w40k/engine/rules/movetypes';
import { NotPortedError, type TerrainPort } from '../context.ts';
import type { Dict } from '../gd.ts';

/** Measurement DISTANCE_TOLERANCE_INCHES */
const DISTANCE_TOLERANCE_INCHES = 0.05;

function posOrZero(m: Dict): V {
  const p = (Object.hasOwn(m, 'position') ? m.position : null) as { x?: number; y?: number } | null;
  return p === null || p === undefined ? vec(0, 0) : vec(Number(p.x ?? 0), Number(p.y ?? 0));
}

export interface CfGeometry {
  edgeIn(a: Dict, b: Dict): number;
  modelsOverlap(a: Dict, b: Dict): boolean;
  inEngagementRange(a: Dict, b: Dict, erIn: number): boolean;
  withinCoherency(a: Dict, b: Dict): boolean;
  overlapsAnyWall(model: Dict, keywords?: readonly unknown[]): boolean;
  engagementRangeForPositions(a: V, b: V): number;
  chargeTerrainPenalty(from: V, to: V, hasFly: boolean, keywords: readonly unknown[]): number;
}

/** The geometry ports over the engine, for the live state (GameState.state / TerrainManager). */
export function engineCfGeometry(engine: EngineContext, state: State): CfGeometry {
  let feats: ReturnType<typeof placement.terrainFeatures> | null = null;
  const features = () => (feats ??= placement.terrainFeatures(state));
  return {
    edgeIn: (a, b) => distIn(a, b),
    modelsOverlap: (a, b) => shapesOverlapPx(makeShape(a as GeomModel), posOrZero(a), Number(a.rotation ?? 0.0),
      makeShape(b as GeomModel), posOrZero(b), Number(b.rotation ?? 0.0)),
    inEngagementRange: (a, b, er) => inEngagementRange(a, b, er),
    withinCoherency: (a, b) => {
      if (distIn(a, b) > 2.0 + DISTANCE_TOLERANCE_INCHES) return false;
      return verticalIn(a, b) <= 5.0 + DISTANCE_TOLERANCE_INCHES;
    },
    overlapsAnyWall: (model, keywords = []) =>
      placement.modelOverlapsAnyWall(engine, state, model, posOrZero(model), Number(model.rotation ?? 0.0), keywords),
    engagementRangeForPositions: (a, b) => engagementRangeForPositions(placement.pxToPoint(a), placement.pxToPoint(b), features(), 11),
    chargeTerrainPenalty: (from, to, hasFly, keywords) =>
      chargeTerrainPenalty(placement.pxToPoint(from), placement.pxToPoint(to), hasFly, keywords.map(String), features(), 11),
  };
}

/**
 * A TerrainPort with the engine's charge terrain penalty. Movement penalty,
 * can_move_through, hidden and detection range are not needed by the charge /
 * fight deciders and stay NotPortedError (owners R / O).
 */
export function engineTerrainPort(engine: EngineContext, state: State): TerrainPort {
  const g = engineCfGeometry(engine, state);
  const r = 'R (movement / terrain movement / engagement)' as const;
  const o = 'O (LoS / targeting / RulesEngine)' as const;
  return {
    calculateChargeTerrainPenalty: (from, to, hasFly, keywords) => g.chargeTerrainPenalty(from, to, hasFly, keywords),
    calculateMovementTerrainPenalty: () => { throw new NotPortedError(r, 'TerrainManager.calculate_movement_terrain_penalty'); },
    canMoveThrough11e: () => { throw new NotPortedError(r, 'TerrainManager.can_move_through_11e'); },
    isModelHidden: () => { throw new NotPortedError(o, 'TerrainManager.is_model_hidden'); },
    detectionRangeBaseInches: () => { throw new NotPortedError(o, 'TerrainManager.detection_range_base_inches'); },
  };
}
