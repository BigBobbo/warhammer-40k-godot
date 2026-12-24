// Board parity #5 (shooting aids), Godot's ShootingController board visuals as SVG. No DOM here.
//   1. weapon range circles (RangeCircle.gd:22-91, placed by ShootingController._show_range_indicators
//      :2221-2289): one green ring per ranged weapon from the shooter's first living model, a dashed orange
//      RAPID FIRE ring and a dashed red MELTA ring (half range), each labelled "<weapon>: <n>\"";
//   2. per-target distance labels (_highlight_enemies_by_range -> _show_range_label_for_target :2351-2378):
//      the closest edge-to-edge distance above every enemy unit, green in range / red out of range;
//   3. target letter chips (_refresh_target_chips :1990-2050, TARGET_CHIP_COLORS :239-246): A/B/C... badges over
//      the targets in declaration order, letters stable for the activation; during resolution the target being
//      resolved is enlarged x1.3 and the others dimmed to 0.4 (_apply_active_chip_emphasis :2057-2070);
//   4. the hover LoS line (LOSLineVisual.gd:52-80, :137-176; ShootingController._handle_board_hover :5787-5807,
//      _draw_los_line :1902-1917): base centre to base centre of the engine's sight-line pair, green clear /
//      yellow obscured (the target has the benefit of cover against the firing model) / red blocked, 3 screen px
//      with 4 px end dots, and the closest range at its midpoint (_show_range_label :1947-1965);
//   5. the shooting line + tracer (ShootingLineVisual.gd:91-180, ShootingController._on_shooting_begun :2685-2714):
//      one orange line per target from the closest model pair, drawn in 0.25 s with a muzzle flash, a tracer in
//      0.35 s, held 3 s, faded in 0.8 s; the weapon name at its midpoint. Remote seats get the static line.
// Range circles, labels and chips sit under the tokens (Godot z 0 / 5 / 6 < TokenVisual 10); the LoS line (z 11)
// and the shooting line (z 12) above them.
import type { EngineContext } from '@w40k/engine/core';
import { gdFormat } from '@w40k/engine/compat';
import { rangeBands, previewEnv, shootingLocals } from '@w40k/engine/preview/shooting';
import { unitSightLine } from '@w40k/engine/targeting';
import { terrainDeps } from '@w40k/engine/attack';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { getWeaponProfile } from '@w40k/engine/weapons';
import type { Dict } from './flows.ts';
import { esc } from './svg.ts';

const PX_PER_INCH = 40;
const gf = (fmt: string, ...args: unknown[]): string => gdFormat(fmt, args);
const n = (v: number): string => String(Math.round(v * 100) / 100);

// Godot colours
/** Color.GREEN (RangeCircle.outline_color) */
const RING_GREEN = 'rgb(0,255,0)';
/** Color.ORANGE (the RAPID FIRE ring) */
const RING_ORANGE = 'rgb(255,165,0)';
/** Color(1.0, 0.2, 0.2) (the MELTA ring) */
const RING_MELTA = 'rgb(255,51,51)';
/** Color(0.6, 1.0, 0.5) / Color(1.0, 0.45, 0.4) (_show_range_label_for_target) */
const LABEL_IN = 'rgb(153,255,128)';
const LABEL_OUT = 'rgb(255,115,102)';
/** TARGET_CHIP_COLORS (ShootingController.gd:239-246): gold, sky blue, magenta, green, orange, lavender */
export const TARGET_CHIP_COLORS = ['rgb(255,199,51)', 'rgb(89,204,255)', 'rgb(255,115,217)', 'rgb(140,255,140)', 'rgb(255,140,77)', 'rgb(191,179,255)'];
/** Color(0.5, 0.85, 0.5): a chip with no letter yet */
const CHIP_FALLBACK = 'rgb(128,217,128)';
/** UIConstants CONFIRMED_GREEN / MARGINAL_YELLOW / INVALID_RED (UIConstants.gd:25-27) */
export const LOS_COLORS = { clear: 'rgb(51,217,77)', obscured: 'rgb(242,217,38)', blocked: 'rgb(230,51,51)' } as const;

export interface RangeRing {
  x: number;
  y: number;
  r: number;
  label: string;
  color: string;
  dashed: boolean;
  kind: 'range' | 'rapid_fire' | 'melta';
  weaponId: string;
}
export interface DistanceLabel {
  unitId: string;
  x: number;
  y: number;
  text: string;
  inRange: boolean;
}
export interface TargetChip {
  unitId: string;
  letter: string;
  color: string;
  x: number;
  y: number;
  emphasis: 'normal' | 'active' | 'dim';
}
export interface LosLine {
  shooterId: string;
  targetId: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  state: keyof typeof LOS_COLORS;
  rangeText: string;
}
export interface ShootingAids {
  shooter: string;
  rings: RangeRing[];
  labels: DistanceLabel[];
  chips: TargetChip[];
  los: LosLine | null;
}

/** The letters one activation hands out (ShootingController._target_chip_letters): first seen, never changed. */
export class TargetChipLetters {
  shooter = '';
  readonly letters = new Map<string, string>();
  /** _clear_target_chips on a fresh shooter (ShootingController.gd:2608). */
  forShooter(shooter: string): this {
    if (shooter !== this.shooter) {
      this.shooter = shooter;
      this.letters.clear();
    }
    return this;
  }
  letterOf(targetId: string): string {
    let l = this.letters.get(targetId);
    if (l === undefined) {
      l = String.fromCharCode(65 + (this.letters.size % 26));
      this.letters.set(targetId, l);
    }
    return l;
  }
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const alive = (m: Dict): boolean => m.alive !== false;
const posOf = (m: Dict): { x: number; y: number } | null => (isDict(m.position) ? { x: Number(m.position.x ?? 0), y: Number(m.position.y ?? 0) } : null);
/** the unit's first living model with a position (Godot skips Vector2.ZERO) */
function anchorOf(state: Dict, unitId: string): { x: number; y: number } | null {
  for (const m of (state.units?.[unitId]?.models ?? []) as Dict[]) {
    if (!alive(m)) continue;
    const p = posOf(m);
    if (p && (p.x !== 0 || p.y !== 0)) return p;
  }
  return null;
}

/** The targets in declaration order: pending_assignments, then confirmed_assignments, then resolution_state.weapon_order. */
export function orderedTargets(state: Dict): string[] {
  const L = shootingLocals(state);
  const out: string[] = [];
  const rs = isDict(L.resolution_state) ? L.resolution_state : {};
  for (const src of [L.pending_assignments, L.confirmed_assignments, rs.weapon_order]) {
    for (const a of (Array.isArray(src) ? src : []) as Dict[]) {
      const tid = String(a?.target_unit_id ?? '');
      if (tid !== '' && !out.includes(tid)) out.push(tid);
    }
  }
  return out;
}

/**
 * The target being resolved: _set_active_target_chip(dice "weapon_progress".target_unit_id), read from the state
 * the progress event is built from (ShootingPhase: resolution_state.weapon_order[current_index]) while a
 * resolution is in progress. '' = no emphasis.
 */
export function activeTarget(state: Dict): string {
  const rs = shootingLocals(state).resolution_state;
  if (!isDict(rs) || !Array.isArray(rs.weapon_order) || rs.weapon_order.length === 0) return '';
  const w = rs.weapon_order[Number(rs.current_index ?? 0)] as Dict | undefined;
  return String(w?.target_unit_id ?? '');
}

/** _refresh_target_chips + _apply_active_chip_emphasis. */
export function targetChips(state: Dict, letters: TargetChipLetters): TargetChip[] {
  const ordered = orderedTargets(state);
  for (const tid of ordered) letters.letterOf(tid);
  const active = activeTarget(state);
  const out: TargetChip[] = [];
  for (const tid of ordered) {
    const a = anchorOf(state, tid);
    if (!a) continue;
    const letter = letters.letters.get(tid) ?? '';
    const color = letter === '' ? CHIP_FALLBACK : TARGET_CHIP_COLORS[(letter.charCodeAt(0) - 65) % TARGET_CHIP_COLORS.length];
    out.push({ unitId: tid, letter, color, x: a.x + 20, y: a.y - 74, emphasis: active === '' ? 'normal' : tid === active ? 'active' : 'dim' });
  }
  return out;
}

/** _get_closest_range_inches: the closest edge-to-edge distance between living models, inches (-1 = none). */
function closestRangeInches(state: Dict, a: string, b: string): number {
  let min = Infinity;
  for (const fm of (state.units?.[a]?.models ?? []) as Dict[]) {
    if (!alive(fm)) continue;
    for (const tm of (state.units?.[b]?.models ?? []) as Dict[]) {
      if (!alive(tm)) continue;
      min = Math.min(min, modelDistancePxState(fm, tm));
    }
  }
  return min === Infinity ? -1 : min / PX_PER_INCH;
}

/** LOSLineVisual.judge: the sight-line pair and its verdict (clear / obscured / blocked); null = nothing to draw. */
export function losLine(ctx: EngineContext, state: Dict, shooterId: string, targetId: string): LosLine | null {
  if (shooterId === '' || targetId === '' || shooterId === targetId) return null;
  const shooter = state.units?.[shooterId] as Dict | undefined;
  const target = state.units?.[targetId] as Dict | undefined;
  if (!shooter || !target) return null;
  const env = previewEnv(ctx, state);
  const sight = unitSightLine(shooterId, targetId, state as never, env.targeting as never, false) as Dict;
  const from = { x: Number(sight.from?.x ?? 0), y: Number(sight.from?.y ?? 0) };
  const to = { x: Number(sight.to?.x ?? 0), y: Number(sight.to?.y ?? 0) };
  const hasLos = sight.has_los === true;
  if (!hasLos && from.x === 0 && from.y === 0 && to.x === 0 && to.y === 0) return null;
  let st: LosLine['state'] = 'blocked';
  if (hasLos) {
    // LOSLineVisual.target_has_cover: a stratagem cover flag, else TerrainManager.unit_has_cover_11e(target, firing model)
    const firing = ((shooter.models ?? []) as Dict[]).find((m) => alive(m) && posOf(m) && Math.hypot(posOf(m)!.x - from.x, posOf(m)!.y - from.y) < 0.01) ?? {};
    const cover = target.flags?.stratagem_cover === true || terrainDeps(env, state).unitHasCover11e(target, firing);
    st = cover ? 'obscured' : 'clear';
  }
  const r = closestRangeInches(state, shooterId, targetId);
  return { shooterId, targetId, from, to, state: st, rangeText: r >= 0 ? gf('%.1f"', r) : '' };
}

/**
 * Everything #5 draws for the shooting phase now. `seat` 0 = hot seat; the range circles, distance labels and the
 * hover line are the selecting player's (ShootingController on the shooter's screen), the chips everyone's.
 */
export function shootingAids(ctx: EngineContext, state: Dict, opts: { seat?: number; hover?: string; letters: TargetChipLetters }): ShootingAids {
  const L = shootingLocals(state);
  const shooter = String(L.active_shooter_id ?? '');
  const empty: ShootingAids = { shooter, rings: [], labels: [], chips: [], los: null };
  if (Number(state.meta?.phase) !== 8) return empty;
  opts.letters.forShooter(shooter);
  if (shooter === '' || !state.units?.[shooter]) return { ...empty, chips: targetChips(state, opts.letters) };
  const mine = !opts.seat || opts.seat === Number(state.meta?.active_player);
  const out: ShootingAids = { ...empty, chips: targetChips(state, opts.letters) };
  if (!mine) return out;
  const bands = rangeBands(ctx, state, shooter);
  if (bands.reference) {
    const { x, y } = bands.reference;
    for (const w of bands.weapons) {
      const r = w.range_inches * PX_PER_INCH;
      out.rings.push({ x, y, r, label: gf('%s: %.0f"', w.name, r / PX_PER_INCH), color: RING_GREEN, dashed: false, kind: 'range', weaponId: w.weapon_id });
      if (w.rapid_fire_range_inches !== null) {
        const rr = w.rapid_fire_range_inches * PX_PER_INCH;
        const name = gf('%s (Rapid Fire %d)', w.name, w.rapid_fire_value);
        out.rings.push({ x, y, r: rr, label: gf('%s: %.0f"', name, rr / PX_PER_INCH), color: RING_ORANGE, dashed: true, kind: 'rapid_fire', weaponId: w.weapon_id });
      }
      if (w.melta_range_inches !== null) {
        const mr = w.melta_range_inches * PX_PER_INCH;
        const name = gf('%s (Melta +%d dmg)', w.name, w.melta_value);
        out.rings.push({ x, y, r: mr, label: gf('%s: %.0f"', name, mr / PX_PER_INCH), color: RING_MELTA, dashed: true, kind: 'melta', weaponId: w.weapon_id });
      }
    }
    for (const e of bands.enemies) {
      if (e.min_distance_px === null) continue;
      const a = anchorOf(state, e.unit_id);
      if (!a) continue;
      out.labels.push({ unitId: e.unit_id, x: a.x - 20, y: a.y - 55, text: gf('%.1f"', e.min_distance_px / PX_PER_INCH), inRange: e.in_range });
    }
  }
  // _handle_board_hover: the line for every ENEMY unit under the cursor (a blocked one too)
  const hover = opts.hover ?? '';
  const hu = hover ? (state.units?.[hover] as Dict | undefined) : undefined;
  if (hu && Number(hu.owner) !== Number(state.meta?.active_player)) out.los = losLine(ctx, state, shooter, hover);
  return out;
}

// ── SVG ─────────────────────────────────────────────────────────────────────

/** RangeCircle._draw_dashed_arc: 12 px dashes / 8 px gaps, at least 8 segments. */
function dashArray(r: number): string {
  const circ = 2 * Math.PI * r;
  const segs = Math.max(8, Math.floor(circ / 20));
  const dash = 12;
  return `${n(dash)} ${n(circ / segs - dash)}`;
}

/** Label text with Godot's 1 px black shadow. */
function shadowText(x: number, y: number, text: string, color: string, size: number, extra = ''): string {
  const attrs = `font-size="${size}" dominant-baseline="hanging" font-family="sans-serif"${extra}`;
  return `<text x="${n(x + 1)}" y="${n(y + 1)}" fill="black" ${attrs}>${esc(text)}</text><text x="${n(x)}" y="${n(y)}" fill="${color}" ${attrs}>${esc(text)}</text>`;
}

/** The under-token half: range circles (pulsing 0.7..1.0 at 2 rad/s), distance labels, target chips. */
export function shootingAidsUnderSvg(a: ShootingAids): string {
  if (a.rings.length === 0 && a.labels.length === 0 && a.chips.length === 0) return '';
  const out: string[] = [`<g class="shooting-aids-under" data-shooter="${esc(a.shooter)}" pointer-events="none">`];
  for (const r of a.rings) {
    out.push(
      `<g class="range-ring" data-kind="${r.kind}" data-weapon="${esc(r.weaponId)}" data-r="${n(r.r)}">` +
        // pulse_alpha = 0.7 + 0.3 sin(2t): period pi s
        `<animate attributeName="opacity" values="0.85;1;0.85;0.7;0.85" dur="3.1416s" repeatCount="indefinite"/>` +
        `<circle cx="${n(r.x)}" cy="${n(r.y)}" r="${n(r.r)}" fill="none" stroke="${r.color}" stroke-width="2"${r.dashed ? ` stroke-dasharray="${dashArray(r.r)}"` : ''}/>` +
        `<circle cx="${n(r.x)}" cy="${n(r.y)}" r="5" fill="${r.color}"/>` +
        shadowText(r.x + r.r * 0.7, r.y - 25, r.label, r.color, 16) +
        `</g>`,
    );
  }
  for (const l of a.labels) out.push(`<g class="range-label" data-unit="${esc(l.unitId)}" data-in-range="${l.inRange}">${shadowText(l.x, l.y, l.text, l.inRange ? LABEL_IN : LABEL_OUT, 17)}</g>`);
  for (const c of a.chips) {
    // PanelContainer: 7 / 2 px margins around a 20 px letter, corner radius 5; scale 1.3 about its top-left when active
    const w = 7 + 13 + 7;
    const h = 2 + 24 + 2;
    const tf = c.emphasis === 'active' ? ` transform="translate(${n(c.x)} ${n(c.y)}) scale(1.3) translate(${n(-c.x)} ${n(-c.y)})"` : '';
    out.push(
      `<g class="target-chip" data-unit="${esc(c.unitId)}" data-letter="${esc(c.letter)}" data-emphasis="${c.emphasis}"${c.emphasis === 'dim' ? ' opacity="0.4"' : ''}${tf}>` +
        `<rect x="${n(c.x)}" y="${n(c.y)}" width="${w}" height="${h}" rx="5" fill="${c.color}"/>` +
        `<text x="${n(c.x + w / 2)}" y="${n(c.y + 2)}" font-size="20" dominant-baseline="hanging" text-anchor="middle" font-family="sans-serif" fill="rgb(20,20,20)">${esc(c.letter)}</text>` +
        `</g>`,
    );
  }
  out.push('</g>');
  return out.join('');
}

/** The over-token half: the hover LoS line. `scale` = screen px per board px (stroke and dots constant on screen). */
export function shootingAidsOverSvg(a: ShootingAids, scale: number): string {
  const l = a.los;
  if (!l) return '';
  const c = LOS_COLORS[l.state];
  const dot = 4 / Math.max(1e-6, scale);
  const mid = { x: (l.from.x + l.to.x) / 2, y: (l.from.y + l.to.y) / 2 };
  return (
    `<g class="los-line" data-shooter="${esc(l.shooterId)}" data-target="${esc(l.targetId)}" data-los="${l.state}" pointer-events="none">` +
    `<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="${c}" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` +
    `<circle cx="${n(l.from.x)}" cy="${n(l.from.y)}" r="${n(dot)}" fill="${c}"/><circle cx="${n(l.to.x)}" cy="${n(l.to.y)}" r="${n(dot)}" fill="${c}"/>` +
    (l.rangeText ? `<g class="los-range">${shadowText(mid.x, mid.y, l.rangeText, 'white', 16)}</g>` : '') +
    `</g>`
  );
}

// ── the shooting line + tracer (a transient effect) ────────────────────────

export interface ShotLine {
  targetId: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  weapon: string;
}
export interface ShotEffect {
  key: string;
  shooter: string;
  start: number;
  animate: boolean;
  lines: ShotLine[];
}
/** line draw 0.25 s + tracer 0.35 s + hold 3 s + fade 0.8 s (ShootingLineVisual.gd consts) */
export const SHOT_EFFECT_MS = 4400;

/** _get_closest_model_positions: the closest pair of living model centres. */
function closestCentres(state: Dict, a: string, b: string): { from: { x: number; y: number }; to: { x: number; y: number } } | null {
  let best: { from: { x: number; y: number }; to: { x: number; y: number } } | null = null;
  let min = Infinity;
  for (const fm of (state.units?.[a]?.models ?? []) as Dict[]) {
    const fp = alive(fm) ? posOf(fm) : null;
    if (!fp) continue;
    for (const tm of (state.units?.[b]?.models ?? []) as Dict[]) {
      const tp = alive(tm) ? posOf(tm) : null;
      if (!tp) continue;
      const d = Math.hypot(fp.x - tp.x, fp.y - tp.y);
      if (d < min) {
        min = d;
        best = { from: fp, to: tp };
      }
    }
  }
  return best;
}

/**
 * _on_shooting_begun: one line per target of the shooter's confirmed_assignments (the first weapon seen names it).
 * null when nothing is confirmed. `key` changes when a new shooting begins.
 */
export function shotLines(ctx: EngineContext, state: Dict): { key: string; shooter: string; lines: ShotLine[] } | null {
  const L = shootingLocals(state);
  const shooter = String(L.active_shooter_id ?? '');
  const conf = (Array.isArray(L.confirmed_assignments) ? L.confirmed_assignments : []) as Dict[];
  if (shooter === '' || conf.length === 0) return null;
  const tables = previewEnv(ctx, state).tables;
  const seen = new Set<string>();
  const lines: ShotLine[] = [];
  for (const a of conf) {
    const tid = String(a.target_unit_id ?? '');
    const wid = String(a.weapon_id ?? '');
    if (tid === '' || seen.has(tid)) continue;
    seen.add(tid);
    const p = closestCentres(state, shooter, tid);
    if (!p) continue;
    // RulesEngine.get_weapon_profile(weapon_id).get("name", weapon_id)
    lines.push({ targetId: tid, from: p.from, to: p.to, weapon: String((getWeaponProfile(wid, state as never, tables as never) as Dict)?.name ?? wid) });
  }
  return lines.length ? { key: `${shooter}|${conf.map((a) => `${String(a.weapon_id)}>${String(a.target_unit_id)}`).join(',')}`, shooter, lines } : null;
}

/**
 * ShootingLineVisual._draw over time, as SMIL. `elapsedMs` = time since the effect began (re-renders resume it:
 * negative begin). A static effect (a remote seat's show_static) is the held line, then the fade.
 */
export function shotEffectSvg(fx: ShotEffect, elapsedMs: number): string {
  if (elapsedMs >= SHOT_EFFECT_MS) return '';
  const t0 = -elapsedMs / 1000;
  const at = (s: number): string => `${n(t0 + s)}s`;
  const out: string[] = [`<g class="shooting-line" data-shooter="${esc(fx.shooter)}" data-animate="${fx.animate}" pointer-events="none">`];
  // the hold ends 3.6 s after the start (animated) / 3.0 s (static); then the 0.8 s fade
  const holdEnd = fx.animate ? 3.6 : 3.0;
  out.push(`<animate attributeName="opacity" from="1" to="0" begin="${at(holdEnd)}" dur="0.8s" fill="freeze"/>`);
  for (const l of fx.lines) {
    const len = Math.hypot(l.to.x - l.from.x, l.to.y - l.from.y);
    if (len <= 0) continue;
    const grow = fx.animate ? `<animate attributeName="stroke-dashoffset" from="${n(len)}" to="0" begin="${at(0)}" dur="0.25s" fill="freeze"/>` : '';
    const dash = fx.animate ? ` stroke-dasharray="${n(len)} ${n(len)}" stroke-dashoffset="${n(len)}"` : '';
    out.push(`<g class="shot" data-target="${esc(l.targetId)}">`);
    // glow (LINE_WIDTH + 4, alpha 0.3) + core (LINE_COLOR orange, 3 px)
    out.push(`<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="rgba(255,128,0,0.3)" stroke-width="7"${dash}>${grow}</line>`);
    out.push(`<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="rgb(255,128,0)" stroke-width="3"${dash}>${grow}</line>`);
    if (fx.animate) {
      // muzzle flash (0.15 s): outer glow r 18..27, inner core r 7.2
      out.push(`<circle class="muzzle" cx="${n(l.from.x)}" cy="${n(l.from.y)}" r="27" fill="rgba(255,217,77,0.4)" opacity="0"><animate attributeName="opacity" from="1" to="0" begin="${at(0)}" dur="0.15s" fill="freeze"/><animate attributeName="r" from="27" to="18" begin="${at(0)}" dur="0.15s" fill="freeze"/></circle>`);
      out.push(`<circle class="muzzle" cx="${n(l.from.x)}" cy="${n(l.from.y)}" r="7.2" fill="rgba(255,255,230,0.8)" opacity="0"><animate attributeName="opacity" from="1" to="0" begin="${at(0)}" dur="0.15s" fill="freeze"/></circle>`);
      // the tracer: a 40 px bright segment (5 px core, 11 px glow) crossing the line in 0.35 s
      const tr = (w: number, c: string): string =>
        `<line x1="${n(l.from.x)}" y1="${n(l.from.y)}" x2="${n(l.to.x)}" y2="${n(l.to.y)}" stroke="${c}" stroke-width="${w}" stroke-dasharray="40 ${n(len + 40)}" stroke-dashoffset="20" opacity="0">` +
        `<set attributeName="opacity" to="1" begin="${at(0.25)}"/><animate attributeName="stroke-dashoffset" from="20" to="${n(20 - len)}" begin="${at(0.25)}" dur="0.35s" fill="freeze"/><set attributeName="opacity" to="0" begin="${at(0.6)}"/></line>`;
      out.push(tr(11, 'rgba(255,179,51,0.4)') + tr(5, 'rgb(255,230,77)'));
      // impact flash: the last 10% of the tracer
      out.push(`<circle class="impact" cx="${n(l.to.x)}" cy="${n(l.to.y)}" r="15.6" fill="rgba(255,102,26,0.6)" opacity="0"><animate attributeName="opacity" from="1" to="0" begin="${at(0.565)}" dur="0.035s" fill="freeze"/></circle>`);
    }
    // the weapon name at the midpoint once the line is drawn (12 px, on a black 0.6 box)
    if (l.weapon) {
      const mx = (l.from.x + l.to.x) / 2;
      const my = (l.from.y + l.to.y) / 2;
      const tw = l.weapon.length * 6.2;
      out.push(
        `<g class="shot-label" opacity="${fx.animate ? 0 : 1}">${fx.animate ? `<set attributeName="opacity" to="1" begin="${at(0.25)}"/>` : ''}` +
          `<rect x="${n(mx - tw / 2 - 3)}" y="${n(my - 12 - 5)}" width="${n(tw + 6)}" height="16" fill="rgba(0,0,0,0.6)"/>` +
          `<text x="${n(mx)}" y="${n(my - 5)}" font-size="12" text-anchor="middle" font-family="sans-serif" fill="rgb(255,128,0)">${esc(l.weapon)}</text></g>`,
      );
    }
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}
