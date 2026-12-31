// GODOT DEFECT ATTACHED-RIDE: where an attached character ends when the move of its unit left it out.
//
// When only the bodyguard models of an Attached unit are given a move, the engine moves its characters along by the same
// step. Godot only nudges them off other models, so they could end in a wall, off the table, further than the unit may go,
// out of coherency or engaged with an enemy the unit may not engage. 19.01: an Attached unit is one unit, so its
// characters keep to the same rules (03.01, 03.03, 03.04, 11.04, 13.06). Fixed (new games): the nearest spot that keeps
// all of them, else the character stays where it is. Godot-faithful games never call this.
import type { EngineContext, State } from '../core/registry.ts';
import type { Dict } from '../phases/base.ts';
import { dist, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';
import { modelOutsideBoard, modelsOverlapPx } from '../phases/setup/placement.ts';
import { checkUnitCoherency } from './coherency.ts';
import { ER_INCHES } from './engagement.ts';
import { pxModelFromState } from './state-geometry.ts';
import { modelOverlapsAnyWallMemo } from './wall-overlap.ts';

const PX = 40;
/** 13.06: these move through walls, but no model may end a move in one. */
const THROUGH_WALLS: ReadonlySet<string> = new Set(['INFANTRY', 'BEASTS', 'SWARM', 'MOBILE']);

export interface Ride {
  readonly model: Dict;
  /** Where the same step as the bodyguard's puts it (px). */
  readonly ideal: V;
  readonly keywords: readonly string[];
  /** The rest of its unit and every other model, where they end. */
  readonly mates: readonly Dict[];
  readonly others: readonly Dict[];
  /** Enemy models it may not end within engagement range of. */
  readonly avoid: readonly Dict[];
  /** 11.04: the models it must end closer to (a charge). */
  readonly towards?: readonly Dict[];
  /** The furthest it may go. */
  readonly inches: number;
}

export function rideAlong(ctx: EngineContext, state: State, r: Ride): V {
  const from = vec(Number(r.model.position.x), Number(r.model.position.y));
  const kws = r.keywords.filter((k) => !THROUGH_WALLS.has(k));
  const at = (p: V): Dict => ({ ...r.model, position: { x: p.x, y: p.y } });
  const gap = (a: Dict, b: Dict): number => modelDistancePxPrepared(pxModelFromState(a), pxModelFromState(b)) / PX;
  const nearest = (a: Dict, bs: readonly Dict[]): number => Math.min(...bs.map((b) => gap(a, b)));
  const whole = checkUnitCoherency({ models: [...r.mates] }, true).coherent;
  const start = r.towards && r.towards.length > 0 ? nearest(at(from), r.towards) : Infinity;
  const legal = (p: V): boolean => {
    const there = at(p);
    return dist(from, p) <= r.inches * PX + 0.5
      && !modelOutsideBoard(p, there, state)
      && !r.others.some((o) => modelsOverlapPx(there, o))
      && !(whole && r.mates.length > 0 && !checkUnitCoherency({ models: [...r.mates, there] }, true).coherent)
      && !r.avoid.some((o) => gap(there, o) <= ER_INCHES)
      && !(start < Infinity && nearest(there, r.towards!) >= start)
      && !modelOverlapsAnyWallMemo(ctx, state, r.model, p, Number(r.model.rotation ?? 0.0), kws);
  };
  if (legal(r.ideal)) return r.ideal;
  for (let d = 10; d <= 400; d += 10) for (let i = 0; i < 24; i++) {
    const p = vec(r.ideal.x + Math.cos((i * Math.PI) / 12) * d, r.ideal.y + Math.sin((i * Math.PI) / 12) * d);
    if (legal(p)) return p;
  }
  return from;
}
