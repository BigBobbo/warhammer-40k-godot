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

/** A state model -> prepared px model lookup (see pxModelCache). */
export type PxOf = (m: Dict) => PxModel;

/**
 * Perf (not in Godot): one query's prepared models. pxModelFromState is a pure function of
 * the model dict, which nothing writes during a read-only query, so a model met again in the
 * same query reuses its first result; each model is still prepared at its first use (same
 * order and same errors as preparing it per pair). Keep a cache to ONE call: never across writes.
 */
export function pxModelCache(): PxOf {
  const memo = new Map<Dict, PxModel>();
  return (m) => {
    let r = memo.get(m);
    if (r === undefined) memo.set(m, (r = pxModelFromState(m)));
    return r;
  };
}

/** modelDistancePxState(m1, m2) through a pxModelCache (bit-identical). */
export function modelDistancePxCached(px: PxOf, m1: Dict, m2: Dict): number {
  return modelDistancePxPrepared(px(m1), px(m2));
}
