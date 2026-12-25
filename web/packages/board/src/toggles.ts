// Board-visual parity #12 — the player toggles (Godot ports, look and behaviour):
//
//   113 aura rings (A)         Main._toggle_aura_rings / _refresh_aura_rings (Main.gd:15451-15526): for both players,
//                              every ability with an ABILITY_EFFECTS aura_range (else "(Aura)" in its name: 6") gets a
//                              RangeCircle (RangeCircle.gd:22-91) at the unit's first positioned model: the player's
//                              faction colour at alpha 0.5, dashed 12 / 8, pulsing 0.7 + 0.3 sin(2t), a centre dot and
//                              the "Name: N\"" label (size 16). Layer z 1 (under the tokens). Built when toggled on.
//   112 1" grid (G)            Main._toggle_grid_overlay (Main.gd:15531-15583): 1" lines (white a 0.18, width 1.5) with
//                              6" majors (a 0.32, width 4) and the 6" edge rulers ("N\"", size 16, (1, 0.9, 0.5, 0.45)).
//   115 threat view (Tab held) ThreatOverlay.gd (:240-660): for every enemy unit of the viewer (one per Attached unit),
//                              the union of its models' longest-gun reach (yellow, fill 0.15) and 12" charge reach
//                              (red, fill 0.10, dashed outline) — base edge to base edge, clipped to the battlefield,
//                              each wash composited once (a group opacity), outlines 2 screen px. z 4 (under tokens).
//   116 LoS probe (X held)     LineOfSightManager.calculate_los_to_position + LineOfSightVisual._draw (:40-165): every
//                              model within 72" that can see the cursor (EnhancedLineOfSight to a 1 mm point) gets its
//                              sight line, a chevron, a gold + player-colour ring and its unit name; the target cross.
//   36  cover shields          TerrainCoverOverlay.gd (:100-220): a heater shield with "+1" / "+2" / "LB" at every
//                              terrain piece's area centroid, a constant 30 x 34 px on screen (Settings > Visual >
//                              Terrain Cover Labels, off by default). z 2 (under the tokens).
//
// Pure model functions + SVG strings; BoardUI (interact.ts) owns the keys and places them.

import type { EngineContext } from '@w40k/engine/core';
import { gdFormat } from '@w40k/engine/compat';
import { abilityDef } from '@w40k/engine/abilities';
import { godotDefect } from '@w40k/engine/engine';
import { checkVisibility, coverTypeOf, makeShape } from '@w40k/engine/geometry';
import type { TerrainPiece } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import { attachedUnitTargetId } from '@w40k/engine/rules';
import { terrainFeaturesMemo } from '@w40k/engine/rules/wall-overlap';
import { UnitStatus } from '@w40k/engine/state';
import type { Dict } from './flows.ts';
import { esc, n } from './svg.ts';

const PX_PER_INCH = 40;
type V = { x: number; y: number };

const posOf = (m: Dict | null | undefined): V | null => {
  const p = m?.position;
  if (p === null || p === undefined || typeof p !== 'object') return null;
  return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
};
const nonZero = (p: V | null): p is V => !!p && (p.x !== 0 || p.y !== 0);

// ------------------------------------------------------------------ faction colours (FactionPalettes.gd:38-136)

/** FactionPalettes PALETTES[...][0] (get_primary_color), keyed by _match_faction. */
const PRIMARY: { [k: string]: [number, number, number] } = {
  space_marines: [0.15, 0.25, 0.55],
  custodes: [0.85, 0.7, 0.2],
  orks: [0.2, 0.5, 0.15],
  aeldari: [0.85, 0.85, 0.85],
  tyranids: [0.5, 0.15, 0.4],
  chaos: [0.55, 0.1, 0.1],
  necrons: [0.2, 0.2, 0.2],
  tau: [0.8, 0.65, 0.4],
  generic: [0.2, 0.35, 0.6],
};

/** FactionPalettes._match_faction */
export function matchFaction(name: string): string {
  const l = name.toLowerCase();
  if (l.includes('custode')) return 'custodes';
  if (l.includes('space marine') || l.includes('astartes')) return 'space_marines';
  if (l.includes('ork')) return 'orks';
  if (l.includes('aeldari') || l.includes('eldar') || l.includes('craftworld')) return 'aeldari';
  if (l.includes('tyranid') || l.includes('nid')) return 'tyranids';
  if (l.includes('chaos') || l.includes('heretic') || l.includes('daemon')) return 'chaos';
  if (l.includes('necron')) return 'necrons';
  if (l.includes('tau') || l.includes("t'au")) return 'tau';
  return 'generic';
}

/** FactionPalettes.get_player_color(player) as rgb(): GameState.get_faction_name -> the palette's first colour. */
export function playerColor(state: Dict, player: number): string {
  const name = String(state.factions?.[String(player)]?.name ?? `Player ${player}`);
  const c = PRIMARY[matchFaction(name)] ?? PRIMARY.generic;
  return `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
}

// ------------------------------------------------------------------ 113: aura rings

export interface AuraRing {
  unitId: string;
  player: number;
  ability: string;
  inches: number;
  x: number;
  y: number;
  color: string;
}

/** Main._refresh_aura_rings: players 1 and 2, every aura ability of each of their units. */
export function auraRings(ctx: EngineContext, state: Dict): AuraRing[] {
  const out: AuraRing[] = [];
  for (const player of [1, 2]) {
    const color = playerColor(state, player);
    for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
      if (!u || Number(u.owner ?? 0) !== player) continue;
      const auras: Array<{ name: string; range: number }> = [];
      for (const ab of (u.meta?.abilities ?? []) as unknown[]) {
        const name = typeof ab === 'string' ? ab : ab && typeof ab === 'object' ? String((ab as Dict).name ?? '') : '';
        if (name === '' || name === 'Core') continue;
        const def = abilityDef(ctx, name);
        if (Object.keys(def).length > 0) {
          const r = Number(def.aura_range ?? 0);
          if (r > 0) {
            auras.push({ name, range: r });
            continue;
          }
        }
        if (name.includes('(Aura)')) auras.push({ name, range: 6.0 });
      }
      if (auras.length === 0) continue;
      // the anchor: the first model alive (or with wounds) that has a position
      let anchor: V | null = null;
      for (const m of (u.models ?? []) as Dict[]) {
        if (m.alive !== false || Number(m.wounds ?? 1) > 0) {
          const p = posOf(m);
          if (nonZero(p)) {
            anchor = p;
            break;
          }
        }
      }
      if (!anchor) continue;
      for (const a of auras) out.push({ unitId: uid, player, ability: a.name, inches: a.range, x: anchor.x, y: anchor.y, color });
    }
  }
  return out;
}

const PULSE = Array.from({ length: 9 }, (_, i) => (0.7 + 0.3 * Math.sin((i / 8) * 2 * Math.PI)).toFixed(3)).join(';');
const pulseAnim = `<animate attributeName="opacity" values="${PULSE}" dur="${Math.PI.toFixed(4)}s" repeatCount="indefinite"/>`;

/** RangeCircle._draw (dashed, pulse) + its label, for each ring. */
export function auraRingsSvg(rings: readonly AuraRing[]): string {
  const out = [`<g class="aura-rings" data-count="${rings.length}" pointer-events="none">`];
  for (const r of rings) {
    const rad = r.inches * PX_PER_INCH;
    // _draw_dashed_arc: max(8, int(circumference / 20)) arcs of a 12 px dash
    const circ = 2 * Math.PI * rad;
    const segs = Math.max(8, Math.floor(circ / 20));
    const dash = 12;
    out.push(`<g class="aura-ring" data-unit="${esc(r.unitId)}" data-ability="${esc(r.ability)}" data-inches="${r.inches}">`);
    out.push(`<g>${pulseAnim}<circle cx="${n(r.x)}" cy="${n(r.y)}" r="${n(rad)}" fill="none" stroke="${r.color}" stroke-opacity="0.5" stroke-width="2" stroke-dasharray="${n(dash)} ${n(circ / segs - dash)}"/><circle cx="${n(r.x)}" cy="${n(r.y)}" r="5" fill="${r.color}" fill-opacity="0.5"/></g>`);
    const label = gdFormat('%s: %.0f"', [r.ability, r.inches]);
    // the Label: outline colour (a 0.5) with a black 1 px drop shadow
    const tx = r.x + rad * 0.7, ty = r.y - 25 + 16 * 0.85;
    out.push(`<text class="aura-label-shadow" x="${n(tx + 1)}" y="${n(ty + 1)}" font-family="sans-serif" font-size="16" fill="#000">${esc(label)}</text><text class="aura-label" x="${n(tx)}" y="${n(ty)}" font-family="sans-serif" font-size="16" fill="${r.color}" fill-opacity="0.5">${esc(label)}</text>`);
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 112: the 1" grid

/**
 * Main._toggle_grid_overlay. GODOT DEFECT Z4-6 (copied; fixed behind the switch, see gridSvg): the grid is hard-coded 60" wide by 44" tall while the
 * battlefield is 44" x 60" (SettingsService board_width_inches 44 / board_height_inches 60), so it overruns the right
 * edge by 16" and stops 16" short of the bottom.
 */
export function gridSvg(ctx: EngineContext, state: Dict): string {
  // GODOT DEFECT Z4-6: the faithful grid is 60" x 44"; fixed, it is the battlefield's own size (state.board.size)
  const size = boardRectPx(state);
  const [W, H] = godotDefect(ctx, 'Z4-6') ? [60, 44] : [Math.round(size.w / PX_PER_INCH), Math.round(size.h / PX_PER_INCH)];
  const I = PX_PER_INCH;
  const out = [`<g class="tactical-grid" data-w="${W}" data-h="${H}" pointer-events="none">`];
  for (let x = 0; x <= W; x++) {
    const major = x % 6 === 0;
    out.push(`<line x1="${x * I}" y1="0" x2="${x * I}" y2="${H * I}" stroke="#fff" stroke-opacity="${major ? 0.32 : 0.18}" stroke-width="${major ? 4 : 1.5}"/>`);
  }
  for (let y = 0; y <= H; y++) {
    const major = y % 6 === 0;
    out.push(`<line x1="0" y1="${y * I}" x2="${W * I}" y2="${y * I}" stroke="#fff" stroke-opacity="${major ? 0.32 : 0.18}" stroke-width="${major ? 4 : 1.5}"/>`);
  }
  const ruler = 'font-family="Rajdhani, sans-serif" font-weight="600" font-size="16" fill="rgb(255,230,128)" fill-opacity="0.45"';
  for (let x = 0; x <= W; x += 6) out.push(`<text class="ruler" x="${x * I + 2}" y="${2 + 16 * 0.85}" ${ruler}>${x}&quot;</text>`);
  for (let y = 6; y <= H; y += 6) out.push(`<text class="ruler" x="2" y="${y * I + 2 + 16 * 0.85}" ${ruler}>${y}&quot;</text>`);
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 115: the threat view

const CHARGE_RANGE_IN = 12.0;
const ARC_STEP_PX = 24.0;
const MIN_CIRCLE_STEPS = 32;
const MAX_CIRCLE_STEPS = 256;
const EPS = 0.01;

export interface ThreatCircle {
  c: V;
  r: number;
}

export interface ThreatRing {
  unitId: string;
  kind: 'shoot' | 'charge';
  /** the largest model circle (range + base extent) */
  radiusPx: number;
  rangeInches: number;
  circles: ThreatCircle[];
}

/**
 * ThreatOverlay.viewer_player: networked -> the local seat; one human against the AI -> the human; else the player
 * whose turn it is.
 */
export function threatViewer(state: Dict, seat: number, isAi?: (p: number) => boolean): number {
  if (seat > 0) return seat;
  const a1 = isAi?.(1) === true, a2 = isAi?.(2) === true;
  if (a1 !== a2) return a1 ? 2 : 1;
  return Number(state.meta?.active_player ?? 1);
}

/** ThreatOverlay.longest_ranged_weapon_inches: the longest numeric range ("Melee" does not count). */
export function longestRangedWeaponInches(unit: Dict): number {
  let best = 0;
  for (const w of (unit.meta?.weapons ?? []) as Dict[]) {
    if (!w || typeof w !== 'object') continue;
    const raw = w.range;
    let r = 0;
    if (typeof raw === 'number') r = raw;
    else if (typeof raw === 'string') {
      const s = raw.replace(/"/g, '').trim();
      if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) r = Number(s);
    }
    best = Math.max(best, r);
  }
  return best;
}

/** ThreatOverlay.is_on_battlefield */
function onBattlefield(u: Dict): boolean {
  const status = Number(u.status ?? UnitStatus.DEPLOYED);
  if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES) return false;
  if (u.embarked_in !== null && u.embarked_in !== undefined && String(u.embarked_in) !== '') return false;
  return ((u.models ?? []) as Dict[]).some((m) => m && m.alive !== false && posOf(m) !== null);
}

/** Measurement.base_extent_px: the base's circumscribed radius. */
function baseExtentPx(m: Dict): number {
  const s = makeShape(m as never);
  if (s.type === 'circular') return s.radius;
  if (s.type === 'oval') return Math.max(s.a, s.b);
  return Math.hypot(s.length, s.width) / 2;
}

/** ThreatOverlay._build: one shoot + one charge ring per enemy (Attached) unit, sorted by unit id. */
export function threatRings(state: Dict, viewer: number): ThreatRing[] {
  const units = (state.units ?? {}) as Dict;
  const groups = new Map<string, Array<{ pos: V; extent: number; shoot: number }>>();
  for (const uid of Object.keys(units).sort()) {
    const u = units[uid];
    if (!u || typeof u !== 'object') continue;
    const owner = Number(u.owner ?? 0);
    if (owner <= 0 || owner === viewer || !onBattlefield(u)) continue;
    const head = String(attachedUnitTargetId(uid, state));
    if (!groups.has(head)) groups.set(head, []);
    const shoot = longestRangedWeaponInches(u);
    for (const m of (u.models ?? []) as Dict[]) {
      if (!m || m.alive === false) continue;
      const pos = posOf(m);
      if (!pos) continue;
      groups.get(head)!.push({ pos, extent: baseExtentPx(m), shoot });
    }
  }
  const out: ThreatRing[] = [];
  for (const head of [...groups.keys()].sort()) {
    const models = groups.get(head)!;
    if (models.length === 0) continue;
    const shoot: ThreatCircle[] = [], charge: ThreatCircle[] = [];
    let shootIn = 0;
    for (const m of models) {
      charge.push({ c: m.pos, r: CHARGE_RANGE_IN * PX_PER_INCH + m.extent });
      if (m.shoot > 0) {
        shoot.push({ c: m.pos, r: m.shoot * PX_PER_INCH + m.extent });
        shootIn = Math.max(shootIn, m.shoot);
      }
    }
    const ring = (kind: 'shoot' | 'charge', cs: ThreatCircle[], inches: number): ThreatRing => ({ unitId: head, kind, radiusPx: cs.reduce((a, c) => Math.max(a, c.r), 0), rangeInches: cs.length ? inches : 0, circles: cs });
    out.push(ring('shoot', shoot, shootIn), ring('charge', charge, CHARGE_RANGE_IN));
  }
  return out;
}

/** ThreatOverlay.uncovered_arcs: the complement on [0, TAU) of the covered angle intervals (an arc across 0 is one arc). */
export function uncoveredArcs(covered: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const TAU = 2 * Math.PI;
  if (covered.length === 0) return [[0, TAU]];
  const spans: Array<[number, number]> = [];
  for (const [a, b] of covered) {
    const len = b - a;
    if (len >= TAU - 1e-6) return [];
    const s = ((a % TAU) + TAU) % TAU;
    const e = s + len;
    if (e > TAU) spans.push([s, TAU], [0, e - TAU]);
    else spans.push([s, e]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  const merged: Array<[number, number]> = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([sp[0], sp[1]]);
  }
  const gaps: Array<[number, number]> = [];
  let cursor = 0;
  for (const sp of merged) {
    if (sp[0] > cursor + 1e-9) gaps.push([cursor, sp[0]]);
    cursor = Math.max(cursor, sp[1]);
  }
  if (cursor < TAU - 1e-9) gaps.push([cursor, TAU]);
  if (gaps.length >= 2 && gaps[0][0] <= 1e-9 && gaps[gaps.length - 1][1] >= TAU - 1e-9) {
    const first = gaps.shift()!;
    gaps[gaps.length - 1] = [gaps[gaps.length - 1][0], TAU + first[1]];
  }
  return gaps;
}

/** ThreatOverlay.arc_points */
function arcPoints(c: V, r: number, a0: number, a1: number): V[] {
  const steps = Math.min(MAX_CIRCLE_STEPS, Math.max(2, Math.ceil(((a1 - a0) * r) / ARC_STEP_PX)));
  return Array.from({ length: steps + 1 }, (_, k) => {
    const a = a0 + ((a1 - a0) * k) / steps;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
  });
}

/** ThreatOverlay.union_outline: each circle's arcs no other circle covers (exact, from the intersection angles). */
export function unionOutline(circles: readonly ThreatCircle[]): V[][] {
  const out: V[][] = [];
  for (let i = 0; i < circles.length; i++) {
    const { c: ci, r: ri } = circles[i];
    if (ri <= 0) continue;
    const covered: Array<[number, number]> = [];
    let swallowed = false;
    for (let j = 0; j < circles.length; j++) {
      if (j === i) continue;
      const { c: cj, r: rj } = circles[j];
      if (rj <= 0) continue;
      const d = Math.hypot(ci.x - cj.x, ci.y - cj.y);
      if (d + ri <= rj + EPS) {
        if (d <= EPS && Math.abs(ri - rj) <= EPS && i < j) continue; // identical: the lower index keeps its outline
        swallowed = true;
        break;
      }
      if (d >= ri + rj || d <= EPS) continue;
      const cosHalf = (ri * ri + d * d - rj * rj) / (2 * ri * d);
      if (cosHalf >= 1) continue;
      const half = Math.acos(Math.max(-1, Math.min(1, cosHalf)));
      const mid = Math.atan2(cj.y - ci.y, cj.x - ci.x);
      covered.push([mid - half, mid + half]);
    }
    if (swallowed) continue;
    for (const [a0, a1] of uncoveredArcs(covered)) out.push(arcPoints(ci, ri, a0, a1));
  }
  return out;
}

/** The battlefield rectangle in px (state.board.size inches; 44" x 60" by default). */
export function boardRectPx(state: Dict): { w: number; h: number } {
  const s = state.board?.size ?? {};
  const w = Number(s.width ?? 44) * PX_PER_INCH, h = Number(s.height ?? 60) * PX_PER_INCH;
  return { w: w > 0 ? w : 44 * PX_PER_INCH, h: h > 0 ? h : 60 * PX_PER_INCH };
}

/** UIConstants MARGINAL_YELLOW / INVALID_RED */
const THREAT_COLOR = { shoot: 'rgb(242,217,38)', charge: 'rgb(230,51,51)' } as const;

/**
 * ThreatOverlay's layers: the yellow then red washes (circles filled opaque inside a group at 0.15 / 0.10 opacity, so
 * overlaps composite once), then the outlines (yellow solid, red dashed 10 / 6), clipped to the battlefield.
 * `scale` = screen px per board px (outline widths / dashes are screen px).
 */
export function threatSvg(rings: readonly ThreatRing[], board: { w: number; h: number }, scale: number, viewer: number): string {
  const px = 1 / Math.max(scale, 0.0001);
  const circ = (c: ThreatCircle): string => {
    const steps = Math.min(MAX_CIRCLE_STEPS, Math.max(MIN_CIRCLE_STEPS, Math.ceil((2 * Math.PI * c.r) / ARC_STEP_PX)));
    return `<polygon points="${Array.from({ length: steps }, (_, k) => `${n(c.c.x + Math.cos((2 * Math.PI * k) / steps) * c.r)},${n(c.c.y + Math.sin((2 * Math.PI * k) / steps) * c.r)}`).join(' ')}"/>`;
  };
  const out = [`<g class="threat-overlay" data-viewer="${viewer}" data-rings="${rings.length}" pointer-events="none">`];
  out.push(`<clipPath id="threat-clip"><rect x="0" y="0" width="${n(board.w)}" height="${n(board.h)}"/></clipPath><g clip-path="url(#threat-clip)">`);
  for (const kind of ['shoot', 'charge'] as const) {
    out.push(`<g class="threat-fill" data-kind="${kind}" opacity="${kind === 'shoot' ? 0.15 : 0.1}" fill="${THREAT_COLOR[kind]}">`);
    for (const r of rings) if (r.kind === kind) for (const c of r.circles) out.push(circ(c));
    out.push('</g>');
  }
  for (const kind of ['shoot', 'charge'] as const) {
    const dash = kind === 'charge' ? ` stroke-dasharray="${n(10 * px)} ${n(6 * px)}"` : '';
    for (const r of rings) {
      if (r.kind !== kind || r.circles.length === 0) continue;
      out.push(`<g class="threat-ring" data-unit="${esc(r.unitId)}" data-kind="${kind}" data-inches="${r.rangeInches}">`);
      for (const line of unionOutline(r.circles)) out.push(`<polyline points="${line.map((v) => `${n(v.x)},${n(v.y)}`).join(' ')}" fill="none" stroke="${THREAT_COLOR[kind]}" stroke-opacity="0.9" stroke-width="${n(2 * px)}"${dash}/>`);
      out.push('</g>');
    }
  }
  out.push('</g></g>');
  return out.join('');
}

// ------------------------------------------------------------------ 116: the LoS probe

export interface ProbeSight {
  unitId: string;
  unitName: string;
  owner: number;
  pos: V;
  baseRadius: number;
  /** px [from, to], [] when none */
  sightLine: V[];
  method: string;
  /** a destroyed model (only probed in the Godot-faithful mode, GODOT DEFECT Z4-7) */
  dead: boolean;
}

/** LineOfSightManager.max_range_inches */
const PROBE_MAX_RANGE_IN = 72.0;

/** LineOfSightManager._get_model_base_radius */
function probeBaseRadius(m: Dict): number {
  if (String(m.base_type ?? 'circular') === 'circular') return (Math.trunc(Number(m.base_mm ?? 32)) / 25.4 / 2) * PX_PER_INCH;
  const d = (m.base_dimensions ?? {}) as Dict;
  return ((Math.max(Number(d.length ?? 32), Number(d.width ?? 32)) / 2) / 25.4) * PX_PER_INCH;
}

/**
 * LineOfSightManager.calculate_los_to_position: every deployed model (GODOT DEFECT Z4-7, copied; fixed behind the switch: dead models with a
 * position are not skipped) within 72" (centre to the point) with EnhancedLineOfSight to a 1 mm base at `target`.
 */
export function losProbe(ctx: EngineContext, state: Dict, target: V): ProbeSight[] {
  const features: TerrainPiece[] = terrainFeaturesMemo(state as never);
  const point = placement.geomModel({ position: target, base_type: 'circular', base_mm: 1, rotation: 0, id: 'cursor_target', wounds: 1, current_wounds: 1 });
  const out: ProbeSight[] = [];
  // GODOT DEFECT Z4-7: Godot probes destroyed models that kept their position; fixed, only alive models see
  const skipDead = !godotDefect(ctx, 'Z4-7');
  for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (!u || Number(u.status ?? 0) === UnitStatus.UNDEPLOYED) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if (skipDead && m.alive === false) continue;
      const pos = posOf(m);
      if (!nonZero(pos)) continue;
      if (Math.hypot(pos.x - target.x, pos.y - target.y) > PROBE_MAX_RANGE_IN * PX_PER_INCH) continue;
      const r = checkVisibility(placement.geomModel(m), point, features);
      if (!r.hasLos) continue;
      out.push({ unitId: uid, unitName: String(u.meta?.name ?? 'Unknown'), owner: Number(u.owner ?? 0), pos, baseRadius: probeBaseRadius(m), sightLine: r.sightLine.map((p) => ({ x: p.x * PX_PER_INCH, y: p.y * PX_PER_INCH })), method: r.method, dead: m.alive === false });
    }
  }
  return out;
}

/** LineOfSightVisual._draw (z 14, over the tokens; 0.2 s fade-in). */
export function losProbeSvg(target: V | null, sights: readonly ProbeSight[]): string {
  if (!target || (target.x === 0 && target.y === 0)) return '';
  const T = 'rgb(255,51,26)', TO = 0.8; // TARGET_COLOR (1.0, 0.2, 0.1, 0.8)
  const GOLD = 'rgb(255,217,0)'; // LOS_LINE_COLOR (1.0, 0.85, 0.0, 0.5) / MODEL_HIGHLIGHT_COLOR a 0.8
  const AMBER = 'rgb(255,179,77)'; // edge_to_edge (1.0, 0.7, 0.3, 0.5)
  const out = [`<g class="los-probe" data-x="${n(target.x)}" data-y="${n(target.y)}" data-visible="${sights.length}" pointer-events="none"><animate attributeName="opacity" from="0" to="1" dur="0.2s" fill="freeze"/>`];
  // the target indicator
  out.push(`<g class="probe-target" stroke="${T}" stroke-opacity="${TO}"><line x1="${n(target.x - 15)}" y1="${n(target.y)}" x2="${n(target.x + 15)}" y2="${n(target.y)}" stroke-width="2"/><line x1="${n(target.x)}" y1="${n(target.y - 15)}" x2="${n(target.x)}" y2="${n(target.y + 15)}" stroke-width="2"/><circle cx="${n(target.x)}" cy="${n(target.y)}" r="8" fill="none" stroke-width="1.5"/><circle cx="${n(target.x)}" cy="${n(target.y)}" r="3" fill="${T}" fill-opacity="${TO}" stroke="none"/></g>`);
  // the sight lines + chevrons
  for (const s of sights) {
    const [from, to] = s.sightLine.length >= 2 ? [s.sightLine[0], s.sightLine[1]] : [s.pos, target];
    const col = s.sightLine.length >= 2 && s.method === 'edge_to_edge' ? AMBER : GOLD;
    out.push(`<g class="probe-line" data-unit="${esc(s.unitId)}" data-method="${esc(s.method)}"><line x1="${n(from.x)}" y1="${n(from.y)}" x2="${n(to.x)}" y2="${n(to.y)}" stroke="${col}" stroke-opacity="0.5" stroke-width="2"/>`);
    if (s.sightLine.length >= 2) out.push(`<circle cx="${n(from.x)}" cy="${n(from.y)}" r="3" fill="${col}" fill-opacity="0.5"/><circle cx="${n(to.x)}" cy="${n(to.y)}" r="2" fill="${col}" fill-opacity="0.5"/>`);
    const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const d = { x: (to.x - from.x) / len, y: (to.y - from.y) / len };
    const a = { x: from.x + d.x * 30, y: from.y + d.y * 30 };
    const rot = (ang: number): V => ({ x: d.x * Math.cos(ang) - d.y * Math.sin(ang), y: d.x * Math.sin(ang) + d.y * Math.cos(ang) });
    const p1 = rot(0.4), p2 = rot(-0.4);
    out.push(`<path d="M${n(a.x)},${n(a.y)}L${n(a.x - p1.x * 10)},${n(a.y - p1.y * 10)}M${n(a.x)},${n(a.y)}L${n(a.x - p2.x * 10)},${n(a.y - p2.y * 10)}" stroke="${GOLD}" stroke-opacity="0.5" stroke-width="2" fill="none"/></g>`);
  }
  // the model highlights + unit names
  for (const s of sights) {
    const pc = s.owner === 1 ? 'rgb(0,0,255)' : 'rgb(255,0,0)';
    out.push(`<g class="probe-model" data-unit="${esc(s.unitId)}" data-dead="${s.dead}"><circle cx="${n(s.pos.x)}" cy="${n(s.pos.y)}" r="${n(s.baseRadius + 4)}" fill="none" stroke="${GOLD}" stroke-opacity="0.8" stroke-width="3"/><circle cx="${n(s.pos.x)}" cy="${n(s.pos.y)}" r="${n(s.baseRadius + 2)}" fill="none" stroke="${pc}" stroke-width="1.5"/>`);
    const tx = s.pos.x + s.baseRadius + 10, ty = s.pos.y - 5;
    const w = s.unitName.length * 12 * 0.55, h = 12;
    out.push(`<rect x="${n(tx - 2)}" y="${n(ty - h)}" width="${n(w + 4)}" height="${n(h + 4)}" fill="#000" fill-opacity="0.7"/><text x="${n(tx)}" y="${n(ty)}" font-family="Rajdhani, sans-serif" font-weight="600" font-size="12" fill="#fff">${esc(s.unitName)}</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}

// ------------------------------------------------------------------ 36: cover shields

export interface CoverIcon {
  terrainId: string;
  x: number;
  y: number;
  label: string;
}

/** TerrainCoverOverlay.centroid_of: the polygon's area centroid (shoelace), else the vertex mean. Inches in, px out. */
export function terrainCentroidPx(piece: TerrainPiece): V {
  const pts = (piece.polygon ?? []).map((p) => ({ x: Number(p.x) * PX_PER_INCH, y: Number(p.y) * PX_PER_INCH }));
  if (pts.length >= 3) {
    let twice = 0, ax = 0, ay = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const cr = a.x * b.y - b.x * a.y;
      twice += cr;
      ax += (a.x + b.x) * cr;
      ay += (a.y + b.y) * cr;
    }
    if (Math.abs(twice) > 0.0001) return { x: ax / (3 * twice), y: ay / (3 * twice) };
  }
  if (pts.length === 0) return { x: 0, y: 0 };
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}

/** TerrainCoverOverlay._build_icons: one per terrain piece with an id. */
export function coverIcons(state: Dict): CoverIcon[] {
  return (terrainFeaturesMemo(state as never) as TerrainPiece[]).filter((p) => String(p.id ?? '') !== '').map((p) => ({ terrainId: String(p.id), ...terrainCentroidPx(p), label: coverTypeOf(p) }));
}

/** TerrainCoverOverlay._make_icon, counter-scaled to a constant 30 x 34 screen px (`scale` = screen px per board px). */
export function coverIconsSvg(icons: readonly CoverIcon[], scale: number): string {
  const k = 1 / Math.max(scale, 0.0001);
  const hw = 15, hh = 17, ch = 3;
  const outline = [[-hw, -hh + ch], [-hw + ch, -hh], [hw - ch, -hh], [hw, -hh + ch], [hw, hh * 0.18], [0, hh], [-hw, hh * 0.18]].map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
  const ink = 'rgb(242,242,242)'; // NEUTRAL_UI_PALE_WHITE
  const out = [`<g class="cover-shields" data-count="${icons.length}" pointer-events="none">`];
  for (const ic of icons) {
    out.push(`<g class="cover-shield" data-terrain="${esc(ic.terrainId)}" data-cover="${esc(ic.label)}" transform="translate(${n(ic.x)} ${n(ic.y)}) scale(${k.toFixed(4)})" opacity="0.95"><polygon points="${outline}" fill="rgb(15,15,23)" fill-opacity="0.92"/><polygon points="${outline}" fill="none" stroke="${ink}" stroke-opacity="0.85" stroke-width="2" stroke-linejoin="round"/><text x="0" y="${n(-hh + (34 * 0.82) / 2)}" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="17" fill="${ink}" stroke="#000" stroke-opacity="0.9" stroke-width="3" paint-order="stroke">${esc(ic.label)}</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}
