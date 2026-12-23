// Measurement.model_overlaps_any_wall for callers that ask it many times on one
// state (the AI's movement planner): placement.modelOverlapsAnyWall with the
// state's converted terrain (placement.terrainFeatures) reused while the state
// cannot have changed. Same answer by construction: the identical composition
// (keywordsSkipCollision gate, then geometry overlapsAnyWall at 11e) over the
// identical TerrainPiece[] value.
//
// Reuse rule (core/epoch.ts): only for a state the pipeline runs on (trackState;
// inside the pipeline too, isPipelineState), with the same
// board.terrain_features (or board.terrain) array object holding the same piece
// objects, and the same terrainVersion. The appliers bump terrainVersion on every
// write under `board` (or the root), inside the pipeline too, so a write that may
// change the terrain converts afresh, while writes elsewhere (models moving, flags,
// phase state, every STAGE_MODEL_MOVE) keep the per-game-static conversion. The
// terrain is never written directly (new-game / load build a new array; the
// shared LoS table in rules/visibility.ts relies on the same). Any other state
// (an AI clone, a fixture) converts afresh on every call, exactly as
// placement.modelOverlapsAnyWall. The returned pieces are shared: read-only.

import { isPipelineState, terrainVersion } from '../core/epoch.ts';
import type { EngineContext, State } from '../core/registry.ts';
import type { V } from '../compat/f32.ts';
import { buildAreaGroupMap, overlapsAnyWall, prepPieces, registerStableTerrain } from '../geometry/terrain.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { geomModel, terrainFeatures } from '../phases/setup/placement.ts';
import { keywordsSkipCollision } from '../phases/setup/queries.ts';

import type { Dict } from '../phases/base.ts';

interface Entry { version: number; raw: unknown; pieces: unknown[]; features: TerrainPiece[] }
const memo = new WeakMap<object, Entry>();

function samePieces(raw: unknown, pieces: unknown[]): boolean {
  if (!Array.isArray(raw)) return pieces.length === 0;
  if (raw.length !== pieces.length) return false;
  for (let i = 0; i < raw.length; i++) if (raw[i] !== pieces[i]) return false;
  return true;
}

/** placement.terrainFeatures(state), reused per (pipeline state, raw terrain array and its pieces, terrainVersion). */
export function terrainFeaturesMemo(state: State): TerrainPiece[] {
  if (!isPipelineState(state)) return terrainFeatures(state);
  const raw = (state.board?.terrain_features ?? state.board?.terrain) as unknown;
  const version = terrainVersion(state);
  const hit = memo.get(state);
  if (hit !== undefined && hit.version === version && hit.raw === raw && samePieces(raw, hit.pieces)) return hit.features;
  const features = terrainFeatures(state);
  // Kept and never written: stable terrain for geometry (geometry/terrain.ts), so prepPieces /
  // buildAreaGroupMap / the per-model piece flags reuse one px conversion and its prepared
  // polygons (as rules/visibility.ts registers its prepared terrain). Freezes the array.
  registerStableTerrain(features, prepPieces(features), buildAreaGroupMap(features));
  memo.set(state, { version, raw, pieces: Array.isArray(raw) ? raw.slice() : [], features });
  return features;
}

/** = placement.modelOverlapsAnyWall(ctx, state, model, pos, rotation, keywords), terrain conversion memoised. */
export function modelOverlapsAnyWallMemo(ctx: EngineContext, state: State, model: Dict, pos: V, rotation: number, keywords: readonly unknown[]): boolean {
  if (keywordsSkipCollision(ctx, keywords)) return false;
  return overlapsAnyWall(geomModel(model, pos, rotation), keywords.map(String), terrainFeaturesMemo(state), {}, 11);
}
