// Board-visual parity #6 — engagement aids (Godot ports, look and behaviour):
//
//   87  persistent ER rings   PersistentEngagementOverlay.gd:47-170 — for every unit engaged with an enemy
//                             (shape-aware base-edge ER, :102-140), one amber ring at its first alive model
//                             (radius = base radius + ER, :78-84), EngagementRangeVisual ENGAGEMENT_RANGE mode
//                             (fill a=0.2, outline width 2, :67-76), no pulse (:85), z 5 (under the tokens).
//   88  fighter ER circles    FightController._show_engagement_indicators (:1038-1069): a pulsing Color.ORANGE
//                             ring (base radius + ER) on every alive model of the active fighter
//                             (EngagementRangeVisual pulse 0.7 + 0.3 sin(2t), :56-60), range_visual z 0 (under).
//   91  B2B marker            FightController._create_locked_model_indicator (:3333-3363): a red X (arms 15 px,
//                             width 3, (1,0.3,0.3,0.8)) and a "B2B" label (size 16, offset (-12, 17)) on every model
//                             already in base contact with an enemy (_detect_locked_base_contact_models :3159-3205,
//                             edge distance <= 0.1"). Locked models get no range circle and no arrow.
//   92  pile-in arrows        FightController._create_pile_in_visuals / _update_pile_in_visuals (:3273-3430) and
//                             PileInMovementVisual.gd: per unlocked model a light-blue move-cap circle at its start
//                             (:3316-3331), the direction arrow to the aim point (closest enemy model, or the
//                             selected objective in 12.08 Objective mode, :3546-3557) green / red by
//                             _fight_move_drop_is_valid (:3559-3577), the marching dashed path from start to
//                             current with its start dot and "%.1f\"" label (PileInMovementVisual.gd:91-180), and
//                             the 2" coherency lines (:3432-3455). Pile-in visuals z 100 / 101 (over the tokens).
//
// Pure model functions + SVG strings; BoardUI (#toolOverlays) places them.

import type { EngineContext } from '@w40k/engine/core';
import { gdFormat } from '@w40k/engine/compat';
import { engagementRangeInches } from '@w40k/engine/geometry';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { fightBaseMoveCap } from '@w40k/engine/rules/movement';
import { checkConsolidationModelMove, consolidationContext } from '@w40k/engine/phases/fight';
import { godotDefect } from '@w40k/engine/engine';
import type { Dict } from './flows.ts';
import { attachedCharacters } from './flows.ts';
import { esc, n } from './svg.ts';

const PX_PER_INCH = 40;
/** Measurement.DISTANCE_TOLERANCE_INCHES */
const TOLERANCE_IN = 0.05;
/** GameConstants.engagement_range_vertical_inches */
const ER_VERTICAL_IN = 5.0;
/** _detect_locked_base_contact_models B2B_TOLERANCE (FightController.gd:3168) */
const B2B_TOLERANCE_IN = 0.1;

export const ENGAGEMENT_COLORS = {
  /** PersistentEngagementOverlay.gd:84 Color(0.85, 0.6, 0.2) */
  persistent: 'rgb(217,153,51)',
  /** FightController.gd:1064 Color.ORANGE */
  fighter: 'rgb(255,165,0)',
  /** FightController.gd:3320 Color(0.3, 0.6, 1.0, 0.5) */
  moveCap: 'rgb(77,153,255)',
  /** FightController.gd:3343 / :3356 Color(1.0, 0.3, 0.3, 0.8 / 0.9) */
  b2b: 'rgb(255,77,77)',
  /** PileInMovementVisual.gd:31-35 */
  arrowValid: 'rgb(51,255,51)',
  arrowInvalid: 'rgb(255,51,51)',
  pathValid: 'rgb(77,255,128)',
  pathOver: 'rgb(255,102,51)',
  path: 'rgb(255,230,77)',
  /** FightController.gd:3450 Color(0.0, 1.0, 0.0, 0.3) */
  coherency: 'rgb(0,255,0)',
} as const;

type V = { x: number; y: number };

export interface EngagementRing {
  unitId: string;
  modelId: string;
  x: number;
  y: number;
  r: number;
}

const posOf = (m: Dict | null | undefined): V | null => {
  const p = m?.position;
  if (p === null || p === undefined || typeof p !== 'object') return null;
  return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
};
const ownerOf = (u: Dict): number => Number(u.owner ?? u.owner_player ?? 0);
const mmToPx = (mm: number): number => (mm / 25.4) * PX_PER_INCH;
/** Measurement.base_radius_px(base_mm) */
const baseRadiusPx = (m: Dict): number => mmToPx(Math.trunc(Number(m.base_mm ?? 32))) / 2;
const erPx = (state: Dict): number => engagementRangeInches(Number(state.meta?.edition ?? 11) as never) * PX_PER_INCH;

/** PersistentEngagementOverlay._bound_radius_px */
function boundRadiusPx(m: Dict): number {
  const d = (m.base_dimensions ?? {}) as Dict;
  return mmToPx(Math.max(Number(m.base_mm ?? 32), Math.max(Number(d.length ?? 0), Number(d.width ?? 0)))) / 2;
}

/** Measurement.is_in_engagement_range_shape_aware (edition ER, base edge to base edge, vertical <= 5"). */
function inEr(a: Dict, b: Dict, er: number): boolean {
  if (modelDistancePxState(a, b) > er) return false;
  return Math.abs(Number(a.elevation ?? 0) - Number(b.elevation ?? 0)) <= ER_VERTICAL_IN;
}

/** PersistentEngagementOverlay._units_within */
function unitsWithin(ua: Dict, ub: Dict, er: number): boolean {
  for (const ma of (ua.models ?? []) as Dict[]) {
    const pa = posOf(ma);
    if (!pa || ma.alive === false) continue;
    for (const mb of (ub.models ?? []) as Dict[]) {
      const pb = posOf(mb);
      if (!pb || mb.alive === false) continue;
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > er + boundRadiusPx(ma) + boundRadiusPx(mb)) continue;
      if (inEr(ma, mb, er)) return true;
    }
  }
  return false;
}

const engagedMemo = new WeakMap<object, string[]>();

/** PersistentEngagementOverlay._compute_engaged_unit_ids: every unit within ER of an enemy unit. */
export function engagedUnitIds(state: Dict): string[] {
  const units = (state.units ?? {}) as Dict;
  const hit = engagedMemo.get(units);
  if (hit) return hit;
  const byOwner = new Map<number, string[]>();
  for (const [uid, u] of Object.entries(units)) {
    if (!u || typeof u !== 'object') continue;
    const o = ownerOf(u);
    if (!byOwner.has(o)) byOwner.set(o, []);
    byOwner.get(o)!.push(uid);
  }
  const owners = [...byOwner.keys()];
  const engaged = new Set<string>();
  const er = erPx(state);
  for (let i = 0; i < owners.length; i++) {
    for (let j = i + 1; j < owners.length; j++) {
      for (const a of byOwner.get(owners[i])!) {
        for (const b of byOwner.get(owners[j])!) {
          if (unitsWithin(units[a], units[b], er)) {
            engaged.add(a);
            engaged.add(b);
          }
        }
      }
    }
  }
  const out = [...engaged];
  engagedMemo.set(units, out);
  return out;
}

/** PersistentEngagementOverlay.refresh: one ring per engaged unit, at its first alive positioned model (_first_anchor_model). */
export function persistentEngagementRings(state: Dict): EngagementRing[] {
  const er = erPx(state);
  const out: EngagementRing[] = [];
  for (const uid of engagedUnitIds(state)) {
    const m = ((state.units?.[uid]?.models ?? []) as Dict[]).find((q) => posOf(q) !== null && q.alive !== false);
    const p = posOf(m);
    if (!m || !p) continue;
    out.push({ unitId: uid, modelId: String(m.id ?? ''), x: p.x, y: p.y, r: baseRadiusPx(m) + er });
  }
  return out;
}

/** The active fighter (FightController.current_fighter_id <- FightPhase active_fighter_id), '' when none. */
export function activeFighter(state: Dict): string {
  return String(state.phase_state?.fight?.active_fighter_id ?? '');
}

/** FightController._show_engagement_indicators: a ring on every alive model of the fighter (_get_model_position != ZERO). */
export function fighterEngagementRings(state: Dict, fighterId = activeFighter(state)): EngagementRing[] {
  const u = fighterId ? state.units?.[fighterId] : null;
  if (!u) return [];
  const er = erPx(state);
  const out: EngagementRing[] = [];
  for (const m of (u.models ?? []) as Dict[]) {
    if (m.alive === false) continue;
    const p = posOf(m);
    if (!p || (p.x === 0 && p.y === 0)) continue;
    out.push({ unitId: fighterId, modelId: String(m.id ?? ''), x: p.x, y: p.y, r: baseRadiusPx(m) + er });
  }
  return out;
}

// ------------------------------------------------------------------ pile in / consolidate

export interface FightMoveModel {
  /** The PILE_IN / CONSOLIDATE movements key: `index`, or `charId:index` for an attached character. */
  key: string;
  unitId: string;
  modelId: string;
  original: V;
  current: V;
  /** Already in base contact with an enemy (T4-5): not moved, no circle / arrow. */
  locked: boolean;
  /** The direction arrow's end (closest enemy model / the selected objective), null when there is none. */
  aim: V | null;
  valid: boolean;
  inches: number;
}

export interface FightMoveAids {
  unitId: string;
  kind: 'pile_in' | 'consolidate';
  /** _fight_move_base_cap (3", or the Custodes-adjusted cap). */
  capInches: number;
  /** The path turns "over" past this many inches: 3" in Godot (GODOT DEFECT Z4-5), the cap (+ tolerance) when fixed. */
  overInches: number;
  models: FightMoveModel[];
  /** _update_coherency_visuals: model pairs within 2" (centre to centre, + tolerance). */
  coherency: Array<[V, V]>;
}

/** The current positions of a fight move: `index` / `charId:index` -> position (BoardDraft). */
export type FightMoveDraft = { readonly [key: string]: V };

/**
 * FightController._enable_pile_in_mode -> _create_pile_in_visuals / _update_pile_in_visuals for `unitId` (and its
 * attached characters, 19.03), with `draft` the models' current positions (missing: not moved).
 */
export function fightMoveAids(ctx: EngineContext, state: Dict, unitId: string, kind: 'pile_in' | 'consolidate', draft: FightMoveDraft | null = null, objective = ''): FightMoveAids | null {
  const unit = state.units?.[unitId];
  if (!unit) return null;
  const owner = ownerOf(unit);
  const cap = fightBaseMoveCap({ ctx, state }, unitId);
  const ctx11 = kind === 'consolidate' ? consolidationContext(ctx, state as never, unitId, objective) : null;
  const objPos = ctx11 && String(ctx11.mode ?? '') === 'objective' ? (ctx11.objective_position as V | undefined) ?? null : null;
  const enemies: Dict[] = [];
  for (const u of Object.values((state.units ?? {}) as Dict)) {
    if (!u || ownerOf(u) === owner) continue;
    for (const m of (u.models ?? []) as Dict[]) if (m.alive !== false && posOf(m)) enemies.push(m);
  }
  /** _find_closest_enemy_pos (centre to centre) */
  const closestEnemy = (from: V): V | null => {
    let best: V | null = null;
    let bd = Infinity;
    for (const m of enemies) {
      const p = posOf(m)!;
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  };
  /** _fight_move_aim_point */
  const aimOf = (from: V): V | null => (objPos && (objPos.x !== 0 || objPos.y !== 0) ? objPos : closestEnemy(from));
  const models: FightMoveModel[] = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) {
    ((state.units?.[id]?.models ?? []) as Dict[]).forEach((m, i) => {
      const original = posOf(m);
      if (!original || m.alive === false) return;
      const key = id === unitId ? String(i) : `${id}:${i}`;
      const d = draft?.[key];
      const current = d ? { x: Number(d.x), y: Number(d.y) } : original;
      // _detect_locked_base_contact_models: edge distance <= 0.1" to any alive enemy model
      const locked = enemies.some((e) => modelDistancePxState(m, e) / PX_PER_INCH <= B2B_TOLERANCE_IN);
      const aim = aimOf(current);
      const inches = Math.hypot(current.x - original.x, current.y - original.y) / PX_PER_INCH;
      // _fight_move_drop_is_valid
      let valid: boolean;
      if (inches > cap + TOLERANCE_IN) valid = false;
      else if (ctx11) valid = Math.hypot(current.x - original.x, current.y - original.y) <= 0.01 || checkConsolidationModelMove(ctx, state as never, unitId, key, current, ctx11).allowed;
      else valid = aim !== null && Math.hypot(current.x - aim.x, current.y - aim.y) <= Math.hypot(original.x - aim.x, original.y - aim.y);
      models.push({ key, unitId: id, modelId: String(m.id ?? ''), original, current, locked, aim, valid, inches });
    });
  }
  const coherency: Array<[V, V]> = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const a = models[i].current, b = models[j].current;
      if (Math.hypot(a.x - b.x, a.y - b.y) / PX_PER_INCH <= 2.0 + TOLERANCE_IN) coherency.push([a, b]);
    }
  }
  // GODOT DEFECT Z4-5: Godot colours the path "over" past a hard-coded 3"; fixed, past the unit's own cap (as the arrow's verdict)
  const overInches = godotDefect(ctx, 'Z4-5') ? 3.0 : cap + TOLERANCE_IN;
  return { unitId, kind, capInches: cap, overInches, models, coherency };
}

// ------------------------------------------------------------------ SVG

/** EngagementRangeVisual pulse 0.7 + 0.3 sin(2t) (period pi s), sampled for a SMIL opacity animation. */
const PULSE_VALUES = Array.from({ length: 9 }, (_, i) => (0.7 + 0.3 * Math.sin((i / 8) * 2 * Math.PI)).toFixed(3)).join(';');
const pulse = `<animate attributeName="opacity" values="${PULSE_VALUES}" dur="${Math.PI.toFixed(4)}s" repeatCount="indefinite"/>`;

/** The rings under the tokens: persistent (amber, still) then the fighter's (orange, pulsing). */
export function engagementUnderSvg(persistent: readonly EngagementRing[], fighter: readonly EngagementRing[]): string {
  if (persistent.length === 0 && fighter.length === 0) return '';
  const out = [`<g class="engagement-under" pointer-events="none">`];
  if (persistent.length > 0) {
    out.push(`<g class="persistent-er" data-count="${persistent.length}">`);
    const c = ENGAGEMENT_COLORS.persistent;
    for (const r of persistent) out.push(`<circle class="er-persistent" data-unit="${esc(r.unitId)}" cx="${n(r.x)}" cy="${n(r.y)}" r="${n(r.r)}" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="2"/>`);
    out.push('</g>');
  }
  if (fighter.length > 0) {
    out.push(`<g class="fighter-er" data-unit="${esc(fighter[0].unitId)}" data-count="${fighter.length}">`);
    const c = ENGAGEMENT_COLORS.fighter;
    for (const r of fighter) out.push(`<circle class="er-fighter" data-model="${esc(r.modelId)}" cx="${n(r.x)}" cy="${n(r.y)}" r="${n(r.r)}" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="2">${pulse}</circle>`);
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}

const DASH = 10, GAP = 6, MARCH_PX_S = 40;
const HEAD = 14, HEAD_ANGLE = 0.45;

const rot = (v: V, a: number): V => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });

/** PileInMovementVisual._draw_direction_arrow */
function arrowSvg(from: V, to: V, valid: boolean): string {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < 5.0) return '';
  const c = valid ? ENGAGEMENT_COLORS.arrowValid : ENGAGEMENT_COLORS.arrowInvalid;
  const dir = { x: (to.x - from.x) / dist, y: (to.y - from.y) / dist };
  const a = rot(dir, HEAD_ANGLE), b = rot(dir, -HEAD_ANGLE);
  const p1 = { x: to.x - a.x * HEAD, y: to.y - a.y * HEAD }, p2 = { x: to.x - b.x * HEAD, y: to.y - b.y * HEAD };
  return `<g class="pile-in-arrow" data-valid="${valid}"><line x1="${n(from.x)}" y1="${n(from.y)}" x2="${n(to.x)}" y2="${n(to.y)}" stroke="${c}" stroke-opacity="0.9" stroke-width="2.5" stroke-linecap="round"/><polygon points="${n(to.x)},${n(to.y)} ${n(p1.x)},${n(p1.y)} ${n(p2.x)},${n(p2.y)}" fill="${c}" fill-opacity="0.9"/></g>`;
}

/** PileInMovementVisual._draw_movement_path (+ _draw_dashed_line's marching ants, _draw_distance_label). */
function pathSvg(m: FightMoveModel, overInches: number): string {
  const { original: from, current: to } = m;
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  // GODOT DEFECT Z4-5 (copied; fixed behind the switch, see fightMoveAids): distance_ok is a hard-coded 3", not the unit's fight-move cap (a 6" Custodes move
  // past 3" is coloured "over" while the arrow / validity, which use the cap, say it is fine).
  const ok = m.inches <= overInches;
  const c = m.valid && ok ? ENGAGEMENT_COLORS.pathValid : !ok ? ENGAGEMENT_COLORS.pathOver : ENGAGEMENT_COLORS.path;
  const out = [`<g class="pile-in-path" data-key="${esc(m.key)}" data-inches="${m.inches.toFixed(2)}" data-ok="${ok}">`];
  // dashes march from the start toward the model (pos starts at -offset, offset += 40 px/s)
  out.push(`<line x1="${n(from.x)}" y1="${n(from.y)}" x2="${n(to.x)}" y2="${n(to.y)}" stroke="${c}" stroke-opacity="0.8" stroke-width="2" stroke-dasharray="${DASH} ${GAP}"><animate attributeName="stroke-dashoffset" from="0" to="${-(DASH + GAP)}" dur="${((DASH + GAP) / MARCH_PX_S).toFixed(2)}s" repeatCount="indefinite"/></line>`);
  out.push(`<circle class="path-start" cx="${n(from.x)}" cy="${n(from.y)}" r="4" fill="${c}" fill-opacity="0.5"/>`);
  if (m.inches > 0.01) {
    const text = gdFormat('%.1f"', [m.inches]);
    const dir = { x: (to.x - from.x) / len, y: (to.y - from.y) / len };
    const at = { x: (from.x + to.x) / 2 - dir.y * 16, y: (from.y + to.y) / 2 + dir.x * 16 };
    // FONT_SIZE 13, LABEL_BG_PADDING (4, 2); Rajdhani SemiBold is ~0.55 em a glyph
    const w = text.length * 13 * 0.55, h = 13;
    out.push(`<g class="path-label"><rect x="${n(at.x - 4)}" y="${n(at.y - 2)}" width="${n(w + 8)}" height="${n(h + 4)}" fill="rgb(26,20,13)" fill-opacity="0.85" stroke="${c}" stroke-opacity="0.6" stroke-width="1"/><text x="${n(at.x)}" y="${n(at.y + h * 0.85)}" font-family="Rajdhani, sans-serif" font-weight="600" font-size="13" fill="${ok ? c : ENGAGEMENT_COLORS.pathOver}" fill-opacity="0.8">${esc(text)}</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}

/** The pile-in / consolidate aids over the tokens: move-cap circles, B2B markers, coherency, paths and arrows. */
export function fightMoveSvg(a: FightMoveAids | null): string {
  if (!a || a.models.length === 0) return '';
  const locked = a.models.filter((m) => m.locked);
  const out = [`<g class="fight-move" data-unit="${esc(a.unitId)}" data-kind="${a.kind}" data-cap="${a.capInches}" data-locked="${locked.length}" pointer-events="none">`];
  const r = a.capInches * PX_PER_INCH;
  for (const m of a.models) {
    if (m.locked) continue;
    out.push(`<circle class="move-cap" data-key="${esc(m.key)}" cx="${n(m.original.x)}" cy="${n(m.original.y)}" r="${n(r)}" fill="none" stroke="${ENGAGEMENT_COLORS.moveCap}" stroke-opacity="0.5" stroke-width="2"/>`);
  }
  const b2b = ENGAGEMENT_COLORS.b2b;
  for (const m of locked) {
    const { x, y } = m.original;
    out.push(`<g class="b2b" data-key="${esc(m.key)}" data-model="${esc(m.modelId)}"><path d="M${n(x - 15)},${n(y - 15)}L${n(x + 15)},${n(y + 15)}M${n(x + 15)},${n(y - 15)}L${n(x - 15)},${n(y + 15)}" stroke="${b2b}" stroke-opacity="0.8" stroke-width="3"/><text x="${n(x - 12)}" y="${n(y + 17 + 16 * 0.85)}" font-family="sans-serif" font-size="16" fill="${b2b}" fill-opacity="0.9">B2B</text></g>`);
  }
  for (const [p, q] of a.coherency) out.push(`<line class="fm-coherency" x1="${n(p.x)}" y1="${n(p.y)}" x2="${n(q.x)}" y2="${n(q.y)}" stroke="${ENGAGEMENT_COLORS.coherency}" stroke-opacity="0.3" stroke-width="1"/>`);
  for (const m of a.models) {
    if (m.locked) continue;
    if (Math.hypot(m.current.x - m.original.x, m.current.y - m.original.y) > 2.0) out.push(pathSvg(m, a.overInches));
    if (m.aim) out.push(arrowSvg(m.current, m.aim, m.valid));
  }
  out.push('</g>');
  return out.join('');
}
