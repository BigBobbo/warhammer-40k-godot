// Measurement on state models. Canonical state keeps Godot px through Phase 3
// (plan §10 decision 4), while src/geometry's model API reads positions in
// inches. These helpers build geometry's prepared px model straight from a
// state model, exactly as Measurement.model_to_model_distance_px reads it
// (position dict -> float32 Vector2, missing/null -> ZERO, rotation default 0.0),
// so no px -> inch -> px round trip can change a bit.

import { vec, ZERO } from '../compat/f32.ts';
import { makeShape } from '../geometry/bases.ts';
import type { GeomModel, PxModel } from '../geometry/bases.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';

type Dict = { [key: string]: any };

/** A state model (position in px) as geometry's prepared model. */
export function pxModelFromState(m: Dict): PxModel {
  const p = Object.hasOwn(m, 'position') ? m.position : null;
  const pos = p === null || p === undefined ? ZERO : vec(Number(p.x ?? 0), Number(p.y ?? 0));
  return { pos, rot: Object.hasOwn(m, 'rotation') ? Number(m.rotation) : 0.0, shape: makeShape(m as GeomModel) };
}

/** Measurement.model_to_model_distance_px for two state models (px positions). */
export function modelDistancePxState(m1: Dict, m2: Dict): number {
  return modelDistancePxPrepared(pxModelFromState(m1), pxModelFromState(m2));
}
