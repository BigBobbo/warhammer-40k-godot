// Parity gap 7 (AI2 tutorial T3): the 'disembark' board move's click formation, fitted to the transport.
// Godot's DisembarkController places one model per click (each validated wholly within 3" of the hull,
// clear of other models, out of Engagement Range). The web places the whole squad with one click, so the
// fixed 2x5 grid (formationPositions) often leaves end models a few tenths past 3". This keeps every slot of
// that grid that is already legal and re-seats the others on rings round the hull (the range outline offset
// inwards), nearest their own grid slot, preferring a spot within 2" of a model already placed (coherency).
// Web deviation (documented in .llm/board-visual-parity.md): one click + per-ghost drag instead of N clicks.
import { modelDistance, modelsOverlap } from '@w40k/engine/geometry';
import { isPositionWithinDisembarkRange } from '@w40k/engine/rules/transports';
import { disembarkRangePoints } from './disembark-range.ts';
import { footprintPx, formationPositions } from './setup.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state), as in view.ts
type Dict = { [key: string]: any };
type P = { x: number; y: number };

const PX = 40;
/** Engagement Range (11e): 1" horizontally. */
const ER_IN = 1.0;
/** Unit coherency: within 2" of another model. */
const COH_IN = 2.0;
/** Base-to-base gap between re-seated models (px). */
const GAP_PX = 3;

/** A state model at board px `p` as @w40k/engine/geometry measures it (positions in inches). */
const inch = (m: Dict, p: { x: number; y: number }): never => ({ ...m, position: { x: p.x / PX, y: p.y / PX } }) as never;
const overlap = (a: Dict, pa: P, b: Dict, pb: P): boolean => modelsOverlap(inch(a, pa), inch(b, pb));
const gapIn = (a: Dict, pa: P, b: Dict, pb: P): number => modelDistance(inch(a, pa), inch(b, pb));

/** A radius (px) the whole base lies within (a rectangle's half-diagonal), for the cheap distance cull. */
function boundPx(m: Dict): number {
  const d = m.base_dimensions;
  if (m.base_type === 'rectangular' && d) return (Math.hypot(Number(d.length ?? 0), Number(d.width ?? 0)) * PX) / 25.4 / 2;
  return footprintPx(m);
}

/** Points every `step` px along a closed polyline. */
function resample(pts: readonly P[], step: number): P[] {
  const out: P[] = [];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let t = carry;
    while (t < len) {
      out.push({ x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len });
      t += step;
    }
    carry = t - len;
  }
  return out;
}

/**
 * Model positions (board px, model order, like formationPositions) for setting `unitId` up out of its
 * transport around (cx, cy). Slots of the click formation that are legal stay; the others move to the
 * nearest legal ring spot round the hull. A model with no legal spot keeps its grid slot (the ghost shows red).
 */
export function disembarkFitPositions(state: Dict, unitId: string, cx: number, cy: number, rangeInches = 3): P[] {
  const unit = state.units?.[unitId];
  const models: Dict[] = unit?.models ?? [];
  const slots = formationPositions(state, unitId, cx, cy);
  const transport = state.units?.[String(unit?.embarked_in ?? '')];
  const tm = ((transport?.models ?? []) as Dict[])[0];
  if (!unit || !tm?.position) return slots;
  const owner = Number(unit.owner ?? 0);
  const bw = Number(state.board?.size?.width ?? 44) * PX;
  const bh = Number(state.board?.size?.height ?? 60) * PX;
  const tc: P = { x: Number(tm.position.x), y: Number(tm.position.y) };
  const reach = boundPx(tm) + (rangeInches + 4) * PX;
  // models on the table near the transport (the transport itself included: no overlapping its hull)
  const near: Array<{ m: Dict; enemy: boolean; r: number }> = [];
  for (const [oid, ou] of Object.entries((state.units ?? {}) as Dict)) {
    if (oid === unitId || (ou.embarked_in ?? null) !== null) continue;
    const enemy = Number(ou.owner ?? 0) !== owner;
    for (const om of (ou.models ?? []) as Dict[]) {
      if (om.alive === false || !om.position) continue;
      if (Math.hypot(Number(om.position.x) - tc.x, Number(om.position.y) - tc.y) > reach + boundPx(om)) continue;
      near.push({ m: om, enemy, r: boundPx(om) });
    }
  }
  const placed: Array<{ m: Dict; r: number }> = [];
  const legal = (m: Dict, p: P): boolean => {
    const r = boundPx(m);
    if (p.x - r < 0 || p.y - r < 0 || p.x + r > bw || p.y + r > bh) return false;
    if (!isPositionWithinDisembarkRange(p, m, transport, rangeInches).within_range) return false;
    for (const o of near) {
      const c = Math.hypot(Number(o.m.position.x) - p.x, Number(o.m.position.y) - p.y);
      if (c > r + o.r + (o.enemy ? ER_IN * PX + 1 : 1)) continue;
      if (overlap(m, p, o.m, o.m.position)) return false;
      if (o.enemy && gapIn(m, p, o.m, o.m.position) <= ER_IN) return false;
    }
    for (const o of placed) {
      if (Math.hypot(Number(o.m.position.x) - p.x, Number(o.m.position.y) - p.y) > r + o.r + 1) continue;
      if (overlap(m, p, o.m, o.m.position)) return false;
    }
    return true;
  };
  const out: P[] = slots.map((s) => ({ ...s }));
  const todo: number[] = [];
  models.forEach((m, i) => {
    if (m.alive === false) return;
    if (legal(m, slots[i]!)) placed.push({ m: { ...m, position: slots[i] }, r: boundPx(m) });
    else todo.push(i);
  });
  if (todo.length === 0) return out;
  // ring spots per base radius: the hull outline offset by d, for d from just clear of the hull to range - r
  const ringCache = new Map<number, P[]>();
  const rings = (r: number): P[] => {
    const key = Math.round(r);
    const hit = ringCache.get(key);
    if (hit) return hit;
    const spots: P[] = [];
    const rIn = r / PX;
    for (let d = rIn + 0.05; d <= rangeInches - rIn + 0.001; d += (2 * r + GAP_PX) / PX) {
      spots.push(...resample(disembarkRangePoints(state, unitId, d), 2 * r + GAP_PX));
    }
    // the outermost legal ring too (the bases a step past the inner rings)
    const outer = rangeInches - rIn - 0.02;
    if (outer > rIn) spots.push(...resample(disembarkRangePoints(state, unitId, outer), 2 * r + GAP_PX));
    ringCache.set(key, spots);
    return spots;
  };
  // the stragglers nearest the hull first, so the block grows outward from the models already placed
  todo.sort((a, b) => Math.hypot(slots[a]!.x - tc.x, slots[a]!.y - tc.y) - Math.hypot(slots[b]!.x - tc.x, slots[b]!.y - tc.y));
  for (const i of todo) {
    const m = models[i]!;
    const r = boundPx(m);
    const slot = slots[i]!;
    const cands = rings(r)
      .map((p) => ({ p, d: Math.hypot(p.x - slot.x, p.y - slot.y) }))
      .sort((a, b) => a.d - b.d);
    let best: P | null = null;
    let fallback: P | null = null;
    for (const c of cands) {
      if (!legal(m, c.p)) continue;
      const coherent = placed.length === 0 || placed.some((o) => gapIn(m, c.p, o.m, o.m.position) <= COH_IN);
      if (coherent) {
        best = c.p;
        break;
      }
      fallback ??= c.p;
    }
    const p = best ?? fallback;
    if (p === null) continue;
    out[i] = { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 };
    placed.push({ m: { ...m, position: out[i] }, r });
  }
  return out;
}
