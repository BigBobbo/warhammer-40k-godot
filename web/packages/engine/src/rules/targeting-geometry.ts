// State (px) -> geometry (inches) adapters for targeting (checklist 2.2).
//
// Canonical state keeps Godot px through Phase 3 (plan §10 decision 4); the
// src/geometry model/terrain API reads inches and converts back to float32 px
// internally (x / 40 * 40 rounds back to the same float32, so no bit changes).
// Terrain pieces are converted once per terrain array (memo held by the
// caller's TargetingMemo, never a module global: plan §2.3 rule 5).

import { vec, ZERO } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import type { GeomModel } from '../geometry/bases.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { get } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';

/**
 * RulesEngine._get_model_position: null / missing -> Vector2.ZERO; a dict ->
 * Vector2(x, y) (float32, missing components 0). Godot uses ZERO as "invalid".
 */
export function modelPosPx(model: Dict): V {
  const p = get(model, 'position', null);
  if (p === null || typeof p !== 'object') return ZERO;
  return vec(Number(get(p, 'x', 0)), Number(get(p, 'y', 0)));
}

/** A state model (px) as a geometry model (inches); every other key is kept. */
export function geomModel(model: Dict): GeomModel {
  const p = get(model, 'position', null);
  const out: Dict = { ...model };
  if (p === null || typeof p !== 'object') out.position = null;
  else out.position = { x: Number(get(p, 'x', 0)) / 40, y: Number(get(p, 'y', 0)) / 40 };
  return out as GeomModel;
}

function ptIn(p: unknown): { x: number; y: number } {
  return { x: Number(get(p, 'x', 0)) / 40, y: Number(get(p, 'y', 0)) / 40 };
}

/** One board terrain piece (px polygon / walls) as a geometry TerrainPiece (inches). */
export function terrainPieceInches(piece: Dict): TerrainPiece {
  const out: Dict = { ...piece };
  const poly = get(piece, 'polygon', []);
  out.polygon = Array.isArray(poly) ? poly.map(ptIn) : [];
  const walls = get(piece, 'walls', null);
  if (Array.isArray(walls)) {
    out.walls = walls.map((w: Dict) => {
      const ww: Dict = { ...w };
      if (w && typeof w === 'object') {
        const s = get(w, 'start', null);
        const e = get(w, 'end', null);
        ww.start = s === null ? null : ptIn(s);
        ww.end = e === null ? null : ptIn(e);
      }
      return ww;
    });
  }
  return out as TerrainPiece;
}

/** board.terrain_features (or [] when absent). */
export function boardTerrain(board: Dict): Dict[] {
  const t = get(board, 'terrain_features', []);
  return Array.isArray(t) ? (t as Dict[]) : [];
}
