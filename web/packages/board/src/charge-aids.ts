// Board-visual parity #7 — charge aids (Godot ports, look and behaviour):
//
//   76  12" envelope          ChargeController._show_charge_range_overlay (:5246-5300): the union of every alive model's
//                             base outline inflated by 12" (_charge_threat_polygon_for_model :5302-5340: a circle of
//                             48 points for a round base, the oval / rectangle offset with round joins), holes dropped
//                             (_union_outline_polygons :5350-5376), dashed 70 / 30 with 8-64 dashes a loop by perimeter
//                             (_draw_charge_dashed_loop :5378-5410), Color(1, 0.6, 0.1, 0.55) width 12 round caps, and a
//                             "12\" charge" label (size 36) above it. Shown for the active charger until the roll
//                             succeeds (awaiting_movement, ChargeController._update_visuals :2077-2131).
//   78-79 charge arrow + roll ChargeArrowVisual.gd (:52-200) via ChargeController._create_charge_arrow_visual (:5154):
//                             charger centroid -> each target centroid, orange while declared, green / red with the
//                             roll ("Charge: N\" - SUCCESS" / "- FAILED", :128-180); held 4 s then faded over 1 s, the
//                             roll restarting the hold (set_roll_result); an AI / remote declaration plays the 0.3 s
//                             draw-in with the charger flash (play, :63-77). A target the roll left behind fails
//                             (_mark_beyond_roll_targets :3754-3770).
//   80  trajectory / min roll ChargeController._update_charge_trajectory_preview (:5520-5594) + ChargeTrajectoryPreview.gd:
//                             with targets picked and nothing declared yet, a marching dashed orange path from every
//                             model (the whole Attached unit) to its closest target model, the inches it needs
//                             (edge to edge - ER + terrain, at least the raw distance in 11e) and "Min roll: N  (x.x\")".
//   84  direction arrow       ChargeDirectionVisual.gd (:45-150) via ChargeController (:2803, :2930): while a model is
//                             dragged in the charge move, a dashed arrow (max 120 px) from it to the target model it
//                             closes on most, green "Closer (x.x\")" / yellow "Same distance" / red "Farther (+x.x\")".
//
// Pure model functions + SVG strings; BoardUI (#toolOverlays) places them.

import { gdFormat } from '@w40k/engine/compat';
import { chargeTerrainPenalty, makeShape, modelDistance } from '@w40k/engine/geometry';
import { placement, setupQueries } from '@w40k/engine/phases/setup';
import { godotDefectOn, type EngineContext } from '@w40k/engine/engine';
import { chargeTerrainKeywords, chargeUnitModels } from '@w40k/engine/rules/charge';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { terrainFeaturesMemo } from '@w40k/engine/rules/wall-overlap';
import type { Dict } from './flows.ts';
import { esc, n } from './svg.ts';

const PX_PER_INCH = 40;
const ER_INCHES = 2.0;
/** ChargeMove11e.WITHIN_TOLERANCE_INCHES */
const WITHIN_TOLERANCE_IN = 0.02;

/** UIConstants.gd:24-28, :53 and ChargeController.gd:5215 */
export const CHARGE_COLORS = {
  envelope: 'rgb(255,153,26)', // Color(1.0, 0.6, 0.1, 0.55)
  orange: 'rgb(255,140,0)', // WARNING_ORANGE
  green: 'rgb(51,217,77)', // CONFIRMED_GREEN
  yellow: 'rgb(242,217,38)', // MARGINAL_YELLOW
  red: 'rgb(230,51,51)', // INVALID_RED
  paleWhite: 'rgb(242,242,242)', // NEUTRAL_UI_PALE_WHITE
  labelBg: 'rgb(26,20,13)', // OVERLAY_LABEL_BG
  closer: 'rgb(51,255,51)', // ChargeDirectionVisual COLOR_CLOSER (0.2, 1.0, 0.2, 0.7)
  farther: 'rgb(255,77,51)', // COLOR_FARTHER (1.0, 0.3, 0.2, 0.7)
  neutral: 'rgb(255,255,102)', // COLOR_NEUTRAL (1.0, 1.0, 0.4, 0.5)
} as const;

type V = { x: number; y: number };

const posOf = (m: Dict | null | undefined): V | null => {
  const p = m?.position;
  if (p === null || p === undefined || typeof p !== 'object') return null;
  const v = { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
  return v.x === 0 && v.y === 0 ? null : v; // _get_model_position == Vector2.ZERO: not on the board
};
const dist = (a: V, b: V): number => Math.hypot(a.x - b.x, a.y - b.y);

/** ChargeController._get_unit_center_position: the mean of the unit's alive positioned models (ZERO when none). */
export function unitCentroid(state: Dict, unitId: string): V | null {
  let x = 0, y = 0, k = 0;
  for (const m of (state.units?.[unitId]?.models ?? []) as Dict[]) {
    if (m.alive === false || !m.position) continue;
    x += Number(m.position.x ?? 0);
    y += Number(m.position.y ?? 0);
    k++;
  }
  return k ? { x: x / k, y: y / k } : null;
}

// ------------------------------------------------------------------ 76: the 12" envelope

const RANGE_IN = 12.0;

/** The round-join arc points around `c` from angle a0 to a1 (counter-clockwise in math terms, increasing angle). */
function arc(c: V, r: number, a0: number, a1: number, out: V[]): void {
  let d = a1 - a0;
  while (d < 0) d += 2 * Math.PI;
  // Clipper's round join: ~ arc tolerance 0.25 px -> steps = pi / acos(1 - 0.25 / r)
  const steps = Math.max(1, Math.ceil(d / (2 * Math.acos(1 - Math.min(0.25 / r, 1)))));
  for (let i = 0; i <= steps; i++) {
    const t = a0 + (d * i) / steps;
    out.push({ x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r });
  }
}

const signedArea = (p: readonly V[]): number => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};

/** Geometry2D.offset_polygon(convex, delta, JOIN_ROUND) for a convex outline. */
function offsetConvex(poly: readonly V[], d: number): V[] {
  const p = signedArea(poly) < 0 ? [...poly].reverse() : [...poly];
  const out: V[] = [];
  const nrm = (a: V, b: V): V => {
    const l = dist(a, b) || 1;
    return { x: (b.y - a.y) / l, y: -(b.x - a.x) / l }; // outward for a positive-area (y-down: clockwise on screen) loop
  };
  for (let i = 0; i < p.length; i++) {
    const prev = p[(i - 1 + p.length) % p.length], cur = p[i], next = p[(i + 1) % p.length];
    const n0 = nrm(prev, cur), n1 = nrm(cur, next);
    arc(cur, d, Math.atan2(n0.y, n0.x), Math.atan2(n1.y, n1.x), out);
  }
  return out;
}

/** ChargeController._charge_threat_polygon_for_model: every point within `rangePx` of the model's base edge. */
export function threatPolygon(m: Dict, rangePx: number): V[] {
  const pos = posOf(m);
  if (!pos) return [];
  const shape = makeShape(m as never);
  if (shape.type === 'circular') {
    const r = shape.radius + rangePx;
    return Array.from({ length: 48 }, (_, i) => ({ x: pos.x + Math.cos((2 * Math.PI * i) / 48) * r, y: pos.y + Math.sin((2 * Math.PI * i) / 48) * r }));
  }
  const rot = Number(m.rotation ?? 0);
  const world = (l: V): V => ({ x: pos.x + l.x * Math.cos(rot) - l.y * Math.sin(rot), y: pos.y + l.x * Math.sin(rot) + l.y * Math.cos(rot) });
  const base: V[] = [];
  if (shape.type === 'oval') {
    for (let i = 0; i < 32; i++) base.push(world({ x: shape.a * Math.cos((2 * Math.PI * i) / 32), y: shape.b * Math.sin((2 * Math.PI * i) / 32) }));
  } else {
    const hx = shape.length / 2, hy = shape.width / 2;
    for (const c of [{ x: -hx, y: -hy }, { x: hx, y: -hy }, { x: hx, y: hy }, { x: -hx, y: hy }]) base.push(world(c));
  }
  return offsetConvex(base, rangePx);
}

function pointInPolygon(p: V, poly: readonly V[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

type Box = [number, number, number, number];
const boxOf = (p: readonly V[]): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const v of p) {
    x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y); x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y);
  }
  return [x0, y0, x1, y1];
};
const boxesMeet = (a: Box, b: Box): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/**
 * ChargeController._union_outline_polygons: the outer boundary loops of the polygons' union (Geometry2D.merge_polygons
 * island merge; hole loops dropped). Each polygon edge is cut where it crosses another polygon, and the pieces outside
 * every other polygon are chained into loops; loops of the inputs' orientation are outers, the reversed ones holes.
 */
export function unionOutlines(input: readonly (readonly V[])[]): V[][] {
  const polys = input.filter((p) => p.length >= 3).map((p) => (signedArea(p) < 0 ? [...p].reverse() : [...p]));
  const boxes = polys.map(boxOf);
  const segs: Array<[V, V]> = [];
  for (let i = 0; i < polys.length; i++) {
    const others = polys.map((_, j) => j).filter((j) => j !== i && boxesMeet(boxes[i], boxes[j]));
    const P = polys[i];
    for (let e = 0; e < P.length; e++) {
      const a = P[e], b = P[(e + 1) % P.length];
      const ts = [0, 1];
      for (const j of others) {
        const Q = polys[j];
        for (let f = 0; f < Q.length; f++) {
          const c = Q[f], d = Q[(f + 1) % Q.length];
          const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
          if (Math.abs(den) < 1e-12) continue;
          const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
          const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
        }
      }
      ts.sort((x, y) => x - y);
      for (let k = 0; k + 1 < ts.length; k++) {
        if (ts[k + 1] - ts[k] < 1e-9) continue;
        const tm = (ts[k] + ts[k + 1]) / 2;
        const mid = { x: a.x + (b.x - a.x) * tm, y: a.y + (b.y - a.y) * tm };
        if (others.some((j) => pointInPolygon(mid, polys[j]))) continue;
        segs.push([{ x: a.x + (b.x - a.x) * ts[k], y: a.y + (b.y - a.y) * ts[k] }, { x: a.x + (b.x - a.x) * ts[k + 1], y: a.y + (b.y - a.y) * ts[k + 1] }]);
      }
    }
  }
  // chain the pieces end to start
  const key = (v: V): string => `${Math.round(v.x * 100)},${Math.round(v.y * 100)}`;
  const byStart = new Map<string, number[]>();
  segs.forEach((s, i) => {
    const k = key(s[0]);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k)!.push(i);
  });
  const used = new Array<boolean>(segs.length).fill(false);
  const nextOf = (end: V): number => {
    for (const i of byStart.get(key(end)) ?? []) if (!used[i]) return i;
    let best = -1, bd = 0.05;
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const d = dist(segs[i][0], end);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  };
  const loops: V[][] = [];
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    used[s] = true;
    const loop: V[] = [segs[s][0]];
    let end = segs[s][1];
    for (let guard = 0; guard < segs.length; guard++) {
      if (dist(end, loop[0]) < 0.05) break;
      const i = nextOf(end);
      if (i < 0) break;
      used[i] = true;
      loop.push(segs[i][0]);
      end = segs[i][1];
    }
    if (loop.length >= 3 && signedArea(loop) > 0) loops.push(loop);
  }
  return loops;
}

export interface ChargeEnvelope {
  unitId: string;
  loops: V[][];
  /** charge_threat_bounds: [x0, y0, x1, y1] */
  bounds: Box;
}

const envelopeMemo = new Map<string, ChargeEnvelope | null>();

/** _show_charge_range_overlay for `unitId` (RulesEngine.charge_unit_models: the whole Attached unit). */
export function chargeEnvelope(state: Dict, unitId: string): ChargeEnvelope | null {
  if (!state.units?.[unitId]) return null;
  const models = (chargeUnitModels(unitId, state) as Dict[]).filter((m) => m.alive !== false && posOf(m));
  const memoKey = `${unitId}|${models.map((m) => `${n(m.position.x)},${n(m.position.y)},${n(Number(m.rotation ?? 0))},${m.base_type ?? ''},${m.base_mm ?? ''}`).join(';')}`;
  if (envelopeMemo.has(memoKey)) return envelopeMemo.get(memoKey)!;
  const polys = models.map((m) => threatPolygon(m, RANGE_IN * PX_PER_INCH)).filter((p) => p.length >= 3);
  let out: ChargeEnvelope | null = null;
  if (polys.length > 0) {
    const loops = unionOutlines(polys);
    if (loops.length > 0) out = { unitId, loops, bounds: boxOf(loops.flat()) };
  }
  if (envelopeMemo.size > 64) envelopeMemo.clear();
  envelopeMemo.set(memoKey, out);
  return out;
}

const perimeter = (loop: readonly V[]): number => loop.reduce((s, v, i) => s + dist(v, loop[(i + 1) % loop.length]), 0);

export function chargeEnvelopeSvg(e: ChargeEnvelope | null): string {
  if (!e) return '';
  const c = CHARGE_COLORS.envelope;
  const out = [`<g class="charge-envelope" data-unit="${esc(e.unitId)}" data-loops="${e.loops.length}" pointer-events="none">`];
  for (const loop of e.loops) {
    const per = perimeter(loop);
    const dashes = Math.min(64, Math.max(8, Math.round(per / 300)));
    const cycle = per / dashes;
    out.push(`<path class="envelope-loop" data-dashes="${dashes}" d="M${loop.map((v) => `${n(v.x)},${n(v.y)}`).join('L')}Z" fill="none" stroke="${c}" stroke-opacity="0.55" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${n(cycle * 0.7)} ${n(cycle * 0.3)}"/>`);
  }
  const cx = (e.bounds[0] + e.bounds[2]) / 2;
  out.push(`<text class="envelope-label" x="${n(cx - 60)}" y="${n(e.bounds[1] - 40 + 36 * 0.85)}" font-family="sans-serif" font-size="36" fill="${c}" fill-opacity="0.55">12&quot; charge</text>`);
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 80: trajectories + min roll

export interface ChargeTrajectory {
  modelId: string;
  from: V;
  to: V;
  inches: number;
}

export interface ChargeTrajectories {
  unitId: string;
  center: V;
  lines: ChargeTrajectory[];
  /** _min_charge_needed (0 when none) */
  minInches: number;
  /** min_roll_needed() (11e: ceil(min - 0.02)); 2 for "auto" (<= 1") */
  minRoll: number;
}

/** _update_charge_trajectory_preview for `unitId` against `targets`. */
export function chargeTrajectories(state: Dict, unitId: string, targets: readonly string[]): ChargeTrajectories | null {
  const unit = state.units?.[unitId];
  const center = unitCentroid(state, unitId);
  if (!unit || !center || targets.length === 0) return null;
  const kws = ((unit.meta?.keywords ?? []) as unknown[]).map(String);
  const hasFly = kws.includes('FLY');
  const tkws = (chargeTerrainKeywords(state, unitId) as unknown[]).map(String);
  const features = terrainFeaturesMemo(state as never);
  const lines: ChargeTrajectory[] = [];
  let min = Infinity;
  for (const m of chargeUnitModels(unitId, state) as Dict[]) {
    if (m.alive === false) continue;
    const from = posOf(m);
    if (!from) continue;
    let best = Infinity;
    let to: V | null = null;
    for (const tid of targets) {
      for (const tm of (state.units?.[tid]?.models ?? []) as Dict[]) {
        if (tm.alive === false) continue;
        const tp = posOf(tm);
        if (!tp) continue;
        const d = modelDistancePxState(m, tm) / PX_PER_INCH;
        if (d < best) {
          best = d;
          to = tp;
        }
      }
    }
    if (!to || best === Infinity) continue;
    let eff = Math.max(best - ER_INCHES, 0) + terrainCost(state, { x: from.x / PX_PER_INCH, y: from.y / PX_PER_INCH }, { x: to.x / PX_PER_INCH, y: to.y / PX_PER_INCH }, hasFly, tkws, features, 11);
    eff = Math.max(best, eff); // 11e 11.04: the target must be within the roll itself
    lines.push({ modelId: String(m.id ?? ''), from, to, inches: eff });
    min = Math.min(min, eff);
  }
  if (min === Infinity) min = 0;
  const minRoll = min <= 1.0 ? 2 : Math.ceil(min - WITHIN_TOLERANCE_IN);
  return { unitId, center, lines, minInches: min, minRoll };
}

const head = (tip: V, dir: V, size: number): string => {
  const r = (a: number): V => ({ x: dir.x * Math.cos(a) - dir.y * Math.sin(a), y: dir.x * Math.sin(a) + dir.y * Math.cos(a) });
  const a = r(0.45), b = r(-0.45);
  return `${n(tip.x)},${n(tip.y)} ${n(tip.x - a.x * size)},${n(tip.y - a.y * size)} ${n(tip.x - b.x * size)},${n(tip.y - b.y * size)}`;
};

/** A label box (Rajdhani SemiBold ~0.55 em a glyph): background, border, text — positioned by its top-left. */
function labelSvg(cls: string, at: V, text: string, size: number, pad: V, bg: string, bgA: number, border: string, borderA: number, borderW: number, fill: string, fillA: number): string {
  const w = text.length * size * 0.55, h = size;
  return `<g class="${cls}"><rect x="${n(at.x - pad.x)}" y="${n(at.y - pad.y)}" width="${n(w + pad.x * 2)}" height="${n(h + pad.y * 2)}" fill="${bg}" fill-opacity="${bgA}" stroke="${border}" stroke-opacity="${borderA}" stroke-width="${borderW}"/><text x="${n(at.x)}" y="${n(at.y + h * 0.85)}" font-family="Rajdhani, sans-serif" font-weight="600" font-size="${size}" fill="${fill}" fill-opacity="${fillA}">${esc(text)}</text></g>`;
}

/** ChargeTrajectoryPreview._draw (z 11, over the tokens). */
export function chargeTrajectoriesSvg(t: ChargeTrajectories | null): string {
  if (!t || t.lines.length === 0) return '';
  const c = CHARGE_COLORS.orange;
  const out = [`<g class="charge-trajectories" data-unit="${esc(t.unitId)}" data-count="${t.lines.length}" data-min-roll="${t.minRoll}" pointer-events="none">`];
  for (const l of t.lines) {
    const len = dist(l.from, l.to);
    if (len < 1) continue;
    const dir = { x: (l.to.x - l.from.x) / len, y: (l.to.y - l.from.y) / len };
    out.push(`<g class="trajectory" data-model="${esc(l.modelId)}" data-inches="${l.inches.toFixed(2)}">`);
    out.push(`<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="${c}" stroke-opacity="0.15" stroke-width="6"/>`);
    out.push(`<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="${c}" stroke-opacity="0.6" stroke-width="2" stroke-dasharray="8 5"><animate attributeName="stroke-dashoffset" from="0" to="-13" dur="0.52s" repeatCount="indefinite"/></line>`);
    out.push(`<polygon points="${head(l.to, dir, 9)}" fill="${c}" fill-opacity="0.6"/>`);
    out.push(`<circle cx="${n(l.from.x)}" cy="${n(l.from.y)}" r="3.5" fill="${c}" fill-opacity="0.4"/>`);
    if (l.inches > 0.01) {
      const at = { x: (l.from.x + l.to.x) / 2 - dir.y * 14, y: (l.from.y + l.to.y) / 2 + dir.x * 14 };
      out.push(labelSvg('trajectory-label', at, gdFormat('%.1f"', [l.inches]), 11, { x: 3, y: 2 }, CHARGE_COLORS.labelBg, 0.8, c, 0.5, 1, c, 0.9));
    }
    out.push('</g>');
  }
  if (t.minInches > 0) {
    const text = t.minInches <= 1.0 ? 'Min roll: 2 (auto)' : gdFormat('Min roll: %d  (%.1f")', [t.minRoll, t.minInches]);
    const col = t.minRoll <= 5 ? CHARGE_COLORS.green : t.minRoll <= 8 ? CHARGE_COLORS.yellow : CHARGE_COLORS.red;
    out.push(labelSvg('min-roll', { x: t.center.x - 40, y: t.center.y - 50 }, text, 14, { x: 6, y: 4 }, CHARGE_COLORS.labelBg, 0.9, col, 0.57, 1.5, col, 0.95));
  }
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 78-79: charge arrows

/** ChargeArrowVisual timings */
export const CHARGE_ARROW_DRAW_S = 0.3;
export const CHARGE_ARROW_HOLD_S = 4.0;
export const CHARGE_ARROW_FADE_S = 1.0;

export interface ChargeArrow {
  targetId: string;
  from: V;
  to: V;
  /** null: declared, no roll yet */
  success: boolean | null;
  roll: number;
}

export interface ChargeArrowEffect {
  key: string;
  unitId: string;
  arrows: ChargeArrow[];
  /** play() (an AI / remote declaration): the 0.3 s draw-in + the charger flash; else show_static */
  animate: boolean;
  /** performance.now() of the (re)start of the effect / of the hold */
  start: number;
  holdFrom: number;
}

/** The latest charge roll of `unitId` this phase (state.phase_state.charge.dice_log). */
export function lastChargeRoll(state: Dict, unitId: string): Dict | null {
  const log = (state.phase_state?.charge?.dice_log ?? []) as Dict[];
  for (let i = log.length - 1; i >= 0; i--) if (log[i]?.context === 'charge_roll' && String(log[i].unit_id) === unitId) return log[i];
  return null;
}

/**
 * The arrows ChargeController draws for `unitId` against `targets` (centroid to centroid), with the roll's verdict
 * when there is one: success for a target the roll kept (the dice entry's targets / the phase's selectable list),
 * failure for the rest (_mark_beyond_roll_targets) or when the roll fell short.
 */
export function chargeArrows(state: Dict, unitId: string, targets: readonly string[], roll: Dict | null = null): ChargeArrow[] {
  const from = unitCentroid(state, unitId);
  if (!from) return [];
  const kept = new Set(((roll?.targets ?? []) as unknown[]).map(String));
  const out: ChargeArrow[] = [];
  for (const t of targets) {
    const to = unitCentroid(state, t);
    if (!to) continue;
    const success = roll ? roll.charge_failed !== true && (kept.size === 0 || kept.has(t)) : null;
    out.push({ targetId: t, from, to, success, roll: roll ? Math.trunc(Number(roll.total ?? 0)) : -1 });
  }
  return out;
}

/** The effect's opacity / draw progress `elapsedMs` after its start (0 when it is over). */
export function chargeArrowAlpha(fx: ChargeArrowEffect, now: number): { alpha: number; progress: number; flash: number } {
  const since = (now - fx.start) / 1000;
  const drawn = fx.animate ? Math.min(1, since / CHARGE_ARROW_DRAW_S) : 1;
  const flash = fx.animate ? Math.max(0, Math.min(1, 1 - since / (CHARGE_ARROW_DRAW_S * 0.6))) : 0;
  const held = (now - fx.holdFrom) / 1000;
  const alpha = held <= CHARGE_ARROW_HOLD_S ? 1 : Math.max(0, 1 - (held - CHARGE_ARROW_HOLD_S) / CHARGE_ARROW_FADE_S);
  return { alpha, progress: drawn, flash };
}

/** ChargeArrowVisual._draw for every arrow of the effect (z 12, over the tokens); SMIL carries the draw-in and fade. */
export function chargeArrowsSvg(fx: ChargeArrowEffect | null, now: number): string {
  if (!fx || fx.arrows.length === 0) return '';
  const { alpha, progress, flash } = chargeArrowAlpha(fx, now);
  if (alpha <= 0) return '';
  const heldS = (now - fx.holdFrom) / 1000;
  // the fade (hold 4 s, then 1 s to transparent), resumed where it is
  const fade = `<animate attributeName="opacity" values="1;1;0" keyTimes="0;${n(CHARGE_ARROW_HOLD_S / (CHARGE_ARROW_HOLD_S + CHARGE_ARROW_FADE_S))};1" dur="${CHARGE_ARROW_HOLD_S + CHARGE_ARROW_FADE_S}s" begin="${n(-heldS)}s" fill="freeze"/>`;
  const out = [`<g class="charge-arrows" data-unit="${esc(fx.unitId)}" data-count="${fx.arrows.length}" data-animate="${fx.animate}" opacity="${n(alpha)}" pointer-events="none">${fade}`];
  for (const a of fx.arrows) {
    const col = a.success === null ? CHARGE_COLORS.orange : a.success ? CHARGE_COLORS.green : CHARGE_COLORS.red;
    const len = dist(a.from, a.to);
    if (len < 1) continue;
    const dir = { x: (a.to.x - a.from.x) / len, y: (a.to.y - a.from.y) / len };
    const state = a.success === null ? 'declared' : a.success ? 'success' : 'failed';
    out.push(`<g class="charge-arrow" data-target="${esc(a.targetId)}" data-state="${state}"${a.roll >= 0 ? ` data-roll="${a.roll}"` : ''}>`);
    // the draw-in (play): the line grows from the charger over 0.3 s
    const grow = fx.animate && progress < 1 ? `<animate attributeName="x2" from="${n(a.from.x + (a.to.x - a.from.x) * progress)}" to="${n(a.to.x)}" dur="${n(CHARGE_ARROW_DRAW_S * (1 - progress))}s" fill="freeze"/><animate attributeName="y2" from="${n(a.from.y + (a.to.y - a.from.y) * progress)}" to="${n(a.to.y)}" dur="${n(CHARGE_ARROW_DRAW_S * (1 - progress))}s" fill="freeze"/>` : '';
    const end = fx.animate && progress < 1 ? { x: a.from.x + (a.to.x - a.from.x) * progress, y: a.from.y + (a.to.y - a.from.y) * progress } : a.to;
    // glow (width 10, a 0.25 x pulse 1 + 0.15 sin(3t) while held) + core (width 3.5, a 0.9) + head (16 px)
    out.push(`<line class="glow" x1="${n(a.from.x)}" y1="${n(a.from.y)}" x2="${n(end.x)}" y2="${n(end.y)}" stroke="${col}" stroke-opacity="0.25" stroke-width="10">${grow}<animate attributeName="stroke-opacity" values="0.25;0.2875;0.25;0.2125;0.25" dur="${n((2 * Math.PI) / 3)}s" repeatCount="indefinite"/></line>`);
    out.push(`<line class="core" x1="${n(a.from.x)}" y1="${n(a.from.y)}" x2="${n(end.x)}" y2="${n(end.y)}" stroke="${col}" stroke-opacity="0.9" stroke-width="3.5">${grow}</line>`);
    out.push(`<polygon class="head" points="${head(a.to, dir, 16)}" fill="${col}"${fx.animate && progress < 1 ? ` opacity="0"><set attributeName="opacity" to="1" begin="${n(Math.max(0, CHARGE_ARROW_DRAW_S * (0.1 - progress)))}s"/></polygon>` : '/>'}`);
    if (a.roll >= 0) {
      const text = gdFormat('Charge: %d"', [a.roll]) + (a.success === null ? '' : ` - ${a.success ? 'SUCCESS' : 'FAILED'}`);
      const at = { x: (a.from.x + a.to.x) / 2 - dir.y * 20, y: (a.from.y + a.to.y) / 2 + dir.x * 20 };
      out.push(labelSvg('roll-label', at, text, 16, { x: 6, y: 4 }, CHARGE_COLORS.labelBg, 0.9, col, 0.7, 1.5, a.success === null ? CHARGE_COLORS.yellow : col, 1));
    }
    out.push('</g>');
  }
  if (flash > 0 && fx.arrows[0]) {
    const f = fx.arrows[0].from;
    out.push(`<g class="charge-flash"><circle cx="${n(f.x)}" cy="${n(f.y)}" r="${n(16 * (1 + flash * 0.3))}" fill="${CHARGE_COLORS.orange}" fill-opacity="${n(flash * 0.4)}"><animate attributeName="fill-opacity" to="0" dur="${n(CHARGE_ARROW_DRAW_S * 0.6 * flash)}s" fill="freeze"/></circle><circle cx="${n(f.x)}" cy="${n(f.y)}" r="6.4" fill="${CHARGE_COLORS.paleWhite}" fill-opacity="${n(flash * 0.7)}"><animate attributeName="fill-opacity" to="0" dur="${n(CHARGE_ARROW_DRAW_S * 0.6 * flash)}s" fill="freeze"/></circle></g>`);
  }
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 84: the drag direction arrow

export interface ChargeDirection {
  modelId: string;
  drag: V;
  original: V;
  /** the target model it closes on most (Vector2.ZERO: none) */
  target: V | null;
  closer: boolean;
  /** inches: negative = closer */
  delta: number;
}

/** ChargeDirectionVisual.update_direction for the dragged model at `drag` (from `original`) against `targets`. */
export function chargeDirection(state: Dict, modelId: string, original: V, drag: V, targets: readonly string[]): ChargeDirection {
  let best = Infinity;
  let target: V | null = null;
  let closer = false;
  for (const tid of targets) {
    for (const tm of (state.units?.[tid]?.models ?? []) as Dict[]) {
      if (tm.alive === false) continue;
      const tp = posOf(tm);
      if (!tp) continue;
      const delta = dist(drag, tp) - dist(original, tp);
      if (delta < 0) closer = true;
      if (delta < best) {
        best = delta;
        target = tp;
      }
    }
  }
  return { modelId, drag, original, target, closer, delta: best === Infinity ? 0 : best / PX_PER_INCH };
}

/** ChargeDirectionVisual._draw (z 102). */
export function chargeDirectionSvg(d: ChargeDirection | null): string {
  if (!d || !d.target) return '';
  const col = d.closer ? CHARGE_COLORS.closer : CHARGE_COLORS.farther;
  const out = [`<g class="charge-direction" data-model="${esc(d.modelId)}" data-closer="${d.closer}" data-delta="${d.delta.toFixed(2)}" pointer-events="none">`];
  const len = dist(d.drag, d.target);
  if (len >= 5) {
    const dir = { x: (d.target.x - d.drag.x) / len, y: (d.target.y - d.drag.y) / len };
    const end = len > 120 ? { x: d.drag.x + dir.x * 120, y: d.drag.y + dir.y * 120 } : d.target;
    out.push(`<line x1="${n(d.drag.x)}" y1="${n(d.drag.y)}" x2="${n(end.x)}" y2="${n(end.y)}" stroke="${col}" stroke-opacity="0.7" stroke-width="2.5" stroke-dasharray="8 5"/>`);
    out.push(`<polygon points="${head(end, dir, 12)}" fill="${col}" fill-opacity="0.7"/>`);
  }
  let text: string, tc: string, ta: number;
  if (d.closer) {
    text = gdFormat('Closer (%.1f")', [Math.abs(d.delta)]);
    tc = CHARGE_COLORS.closer;
    ta = 0.7;
  } else if (Math.abs(d.delta) < 0.05) {
    text = 'Same distance';
    tc = CHARGE_COLORS.neutral;
    ta = 0.5;
  } else {
    text = gdFormat('Farther (+%.1f")', [Math.abs(d.delta)]);
    tc = CHARGE_COLORS.farther;
    ta = 0.7;
  }
  out.push(labelSvg('direction-label', { x: d.drag.x + 20, y: d.drag.y - 30 }, text, 12, { x: 4, y: 2 }, 'rgb(13,13,13)', 0.8, tc, 0.6, 1, tc, ta));
  out.push('</g>');
  return out.join('');
}

// ---------------------------------------------------------------- the charge move (after the roll)
//
//   81  per-model reach rings  ChargeController._show_per_model_charge_ranges (:5434-5500): after the roll, one dashed
//                              ring per model (and attached CHARACTER model) at the rolled distance + that model's base
//                              extent, centred on its pre-charge origin, and one "Charge: N\"" label above the group.
//   82  target ER rings        ChargeController._show_target_engagement_visuals (:2438-2475): every charge-target model
//                              ringed at base radius + engagement range, Color(1, 0.5, 0, 0.5).
//   41  budget clamp           ChargeController._clamp_charge_to_budget / PhaseControllerBase.clamp_drag_to_budget: a
//                              hop is held to what the roll has left (distance + terrain over the earlier hops).
//   43  Used / Left readout    ChargeController._update_charge_distance_display (:4397-4470).

/** The farthest point of a base from its centre (px): Measurement.base_extent_px. */
export function baseExtentPx(m: Dict): number {
  const d = m.base_dimensions;
  if ((m.base_type === 'oval' || m.base_type === 'rectangular') && d) return (Math.max(Number(d.length ?? 0), Number(d.width ?? 0)) * PX_PER_INCH) / 25.4 / 2;
  return (Number(m.base_mm ?? 32) * PX_PER_INCH) / 25.4 / 2;
}

/** GODOT DEFECT TERRAIN-FLAT-COST: crossing terrain on the ground costs nothing (13.06); Godot adds a flat cost. */
function terrainCost(state: Dict, ...hop: Parameters<typeof chargeTerrainPenalty>): number {
  return godotDefectOn(state, 'TERRAIN-FLAT-COST') ? chargeTerrainPenalty(...hop) : 0;
}

/** The inches a charge hop from -> to spends (straight distance + terrain), as _charge_move_cost_inches. */
export function chargeHopInches(state: Dict, unitId: string, from: V, to: V): number {
  const unit = state.units?.[unitId];
  const kws = ((unit?.meta?.keywords ?? []) as unknown[]).map(String);
  const tkws = (chargeTerrainKeywords(state, unitId) as unknown[]).map(String);
  const raw = Math.hypot(to.x - from.x, to.y - from.y) / PX_PER_INCH;
  if (raw <= 0) return 0;
  return raw + terrainCost(state, { x: from.x / PX_PER_INCH, y: from.y / PX_PER_INCH }, { x: to.x / PX_PER_INCH, y: to.y / PX_PER_INCH }, kws.includes('FLY'), tkws, terrainFeaturesMemo(state as never), 11);
}

/** The reach rings (per model, around its origin) and the target engagement-range rings after a charge roll. */
export function chargeMoveRingsSvg(state: Dict, unitId: string, roll: number, targets: readonly string[], origins: ReadonlyArray<{ m: Dict; at: V }>): string {
  if (!(roll > 0)) return '';
  const parts: string[] = [];
  const reach = roll * PX_PER_INCH;
  let top = Infinity;
  let cx = 0;
  for (const { m, at } of origins) {
    const r = reach + baseExtentPx(m);
    parts.push(`<circle class="charge-reach" cx="${n(at.x)}" cy="${n(at.y)}" r="${n(r)}" fill="none" stroke="rgb(255,153,26)" stroke-opacity="0.55" stroke-width="4" stroke-dasharray="18 12"/>`);
    top = Math.min(top, at.y - r);
    cx += at.x;
  }
  if (origins.length) parts.push(`<text class="charge-reach-label" x="${n(cx / origins.length)}" y="${n(top - 10)}" font-family="sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="rgb(255,153,26)" stroke="#000" stroke-width="4" paint-order="stroke">Charge: ${roll}"</text>`);
  for (const tid of targets) {
    for (const tm of (state.units?.[tid]?.models ?? []) as Dict[]) {
      const p = posOf(tm);
      if (tm.alive === false || !p) continue;
      const r = (Number(tm.base_mm ?? 32) * PX_PER_INCH) / 25.4 / 2 + ER_INCHES * PX_PER_INCH;
      parts.push(`<circle class="charge-target-er" data-unit="${esc(tid)}" cx="${n(p.x)}" cy="${n(p.y)}" r="${n(r)}" fill="rgb(255,128,0)" fill-opacity="0.08" stroke="rgb(255,128,0)" stroke-opacity="0.5" stroke-width="3"/>`);
    }
  }
  return `<g class="charge-move-rings" data-unit="${esc(unitId)}" data-roll="${roll}" pointer-events="none">${parts.join('')}</g>`;
}

/** The live readout of a charge drag (Charge / Used / Left, terrain), next to the grabbed model. */
export function chargeReadoutSvg(at: V, roll: number, used: number, terrain: number): string {
  const left = roll - used;
  const bad = left < -0.005;
  const lines = [`Charge: ${roll}"`, `Used: ${used.toFixed(1)}"`, `Left: ${left.toFixed(1)}"`];
  if (terrain > 0.005) lines.push(`Effective: ${used.toFixed(1)}" (${(used - terrain).toFixed(1)}" + ${terrain.toFixed(1)}" terrain)`);
  const body = lines.map((t, i) => `<text x="${n(at.x + 46)}" y="${n(at.y - 40 + i * 28)}" fill="${i > 0 && bad ? '#ff5050' : '#fff'}">${esc(t)}</text>`).join('');
  return `<g class="charge-readout" data-used="${used.toFixed(2)}" data-left="${left.toFixed(2)}" data-roll="${roll}" font-family="sans-serif" font-size="24" font-weight="700" stroke="#000" stroke-width="4" paint-order="stroke" pointer-events="none">${body}</g>`;
}

/**
 * ChargeController._calculate_snap_to_base_contact / _refine_snap_position: the grabbed model `grab` placed at `p` (board
 * px) walked along the line to the target model's centre until the bases touch (edge gap <= 0.01"). The walk only: the
 * board's magnetic snap (BoardUI #chargeDragAdjust) used it as it was.
 */
export function snapWalkToBaseContact(grab: Dict, p: V, target: Dict): V {
  const inch = (m: Dict, x: number, y: number): never => ({ ...m, position: { x: x / 40, y: y / 40 } }) as never;
  const tx = Number(target.position.x);
  const ty = Number(target.position.y);
  let q = { ...p };
  for (let i = 0; i < 6; i++) {
    const g = modelDistance(inch(grab, q.x, q.y), inch(target, tx, ty));
    if (g <= 0.01) break;
    const vx = tx - q.x;
    const vy = ty - q.y;
    const len = Math.hypot(vx, vy) || 1;
    const step = (g - 0.005) * 40;
    q = { x: q.x + (vx / len) * step, y: q.y + (vy / len) * step };
  }
  return q;
}

/**
 * The snap spot the board uses: the walk (snapWalkToBaseContact), then backed off along the same line, 0.005" a step (up to
 * 0.1"), until the charge validator's own overlap test (modelsOverlapPx: oval bases as polygons) passes. Godot stops at an
 * edge gap of ~0 (_refine_snap_position, |d| < 0.5 px), which that test can call an overlap: a 150x95 mm Wartrike against a
 * Custodian (cf_g01 seq 205) snapped 0.005" off it and the move was refused. Still base contact (gap well under 0.1").
 */
export function snapToBaseContact(grab: Dict, p: V, target: Dict): V {
  let q = snapWalkToBaseContact(grab, p, target);
  const tx = Number(target.position.x);
  const ty = Number(target.position.y);
  const vx = q.x - tx;
  const vy = q.y - ty;
  const len = Math.hypot(vx, vy) || 1;
  for (let i = 0; i < 20 && placement.modelsOverlapPx({ ...grab, position: { x: q.x, y: q.y } } as never, target as never); i++) {
    q = { x: q.x + (vx / len) * 0.005 * 40, y: q.y + (vy / len) * 0.005 * 40 };
  }
  return q;
}

/**
 * ChargeController._check_position_would_overlap (ChargeController.gd), the base-to-base snap's candidate filter: the
 * grabbed model of `srcUnitId` placed at `q` overlaps another alive model (the charge group's staged models at their
 * staged spots: `staged`, keyed "<unit>/<model id>") or a wall (its own unit's keywords, + MOBILE under STOMPING
 * JUGGERNAUT). The vehicle-collision setting skips units as SettingsService.unit_skips_collision does.
 */
export function snapSpotOverlaps(ctx: EngineContext, state: Dict, srcUnitId: string, grab: Dict, q: V, staged: ReadonlyMap<string, V>): boolean {
  if (setupQueries.unitSkipsCollision(ctx, state as never, srcUnitId)) return false;
  const test = { ...grab, position: { x: q.x, y: q.y } };
  const units = (state.units ?? {}) as Dict;
  for (const uid of Object.keys(units)) {
    if (setupQueries.unitSkipsCollision(ctx, state as never, uid)) continue;
    for (const m of (units[uid]?.models ?? []) as Dict[]) {
      if (uid === srcUnitId && String(m.id) === String(grab.id)) continue;
      if (m.alive === false) continue;
      const at = staged.get(`${uid}/${String(m.id)}`) ?? m.position;
      if (!at) continue;
      if (placement.modelsOverlapPx(test as never, { ...m, position: { x: Number(at.x), y: Number(at.y) } } as never)) return true;
    }
  }
  const u = (units[srcUnitId] ?? {}) as Dict;
  const kws: unknown[] = [...((u.meta?.keywords ?? []) as unknown[])];
  if (u.flags?.ork11e_mobile === true) kws.push('MOBILE');
  return placement.modelOverlapsAnyWall(ctx, state as never, grab, q as never, Number(grab.rotation ?? 0), kws);
}
