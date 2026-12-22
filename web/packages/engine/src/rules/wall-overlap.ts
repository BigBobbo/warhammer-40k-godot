// Measurement.model_overlaps_any_wall for callers that ask it many times on one
// state (the AI's movement planner): placement.modelOverlapsAnyWall with the
// state's converted terrain (placement.terrainFeatures) reused while the state
// cannot have changed. Same answer by construction: the identical composition
// (keywordsSkipCollision gate, then geometry overlapsAnyWall at 11e) over the
// identical TerrainPiece[] value.
//
// Reuse rule (core/epoch.ts): only for a TRACKED state, at the same epoch, with
// the same board.terrain_features (or board.terrain) array object. Any other
// state converts afresh on every call, exactly as placement.modelOverlapsAnyWall.

import { isTrackedState, stateEpoch } from '../core/epoch.ts';
import type { EngineContext, State } from '../core/registry.ts';
import type { V } from '../compat/f32.ts';
import { overlapsAnyWall } from '../geometry/terrain.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { geomModel, terrainFeatures } from '../phases/setup/placement.ts';
import { keywordsSkipCollision } from '../phases/setup/queries.ts';

import type { Dict } from '../phases/base.ts';

interface Entry { epoch: number; raw: unknown; features: TerrainPiece[] }
const memo = new WeakMap<object, Entry>();

/** placement.terrainFeatures(state), reused per (tracked state, epoch, raw terrain array). */
export function terrainFeaturesMemo(state: State): TerrainPiece[] {
  if (!isTrackedState(state)) return terrainFeatures(state);
  const raw = (state.board?.terrain_features ?? state.board?.terrain) as unknown;
  const epoch = stateEpoch(state);
  const hit = memo.get(state);
  if (hit !== undefined && hit.epoch === epoch && hit.raw === raw) return hit.features;
  const features = terrainFeatures(state);
  memo.set(state, { epoch, raw, features });
  return features;
}

/** = placement.modelOverlapsAnyWall(ctx, state, model, pos, rotation, keywords), terrain conversion memoised. */
export function modelOverlapsAnyWallMemo(ctx: EngineContext, state: State, model: Dict, pos: V, rotation: number, keywords: readonly unknown[]): boolean {
  if (keywordsSkipCollision(ctx, keywords)) return false;
  return overlapsAnyWall(geomModel(model, pos, rotation), keywords.map(String), terrainFeaturesMemo(state), {}, 11);
}
