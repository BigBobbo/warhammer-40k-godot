// Godot's DamageFeedbackVisual (scripts/DamageFeedbackVisual.gd) on the board: what Shooting- / FightController play
// for each damaged model (ShootingController.gd:2790-2821, FightController.gd:1538-1585):
//   - a hit: play_damage_flash (0.4 s, a red glow 1.8x the base growing in the first 30 % then fading, an orange core,
//     a red ring at 0.85) + play_floating_number ("-N", 22 px — 26 px for 3+ — rising 40 px over 1.2 s, fading in the
//     second half);
//   - a kill: play_death_animation (a dark-red ring growing 0.5x → 2.5x the base over 0.5 s, widening 3 → 5 px, then
//     fading over 0.8 s; an orange flash; 8 debris dots flying out; a 💀 fading in, held 1.5 s, fading out) + the
//     floating number in the darker kill red;
//   - a unit wiped out: play_kill_notification ("DESTROYED: Name", 18 px red on a 70 % black band, rising 60 px over
//     2 s, fading over the last 40 %).
// The web derives them from the state between two renders (a model's current_wounds dropping, a model dying, a unit's
// last model dying), so the local and the networked boards show the same. The explosion sprite flipbook (Kenney
// tilepack PNGs) is not ported: the orange flash stands in for it.
//
// Each effect is drawn with CSS animations whose negative animation-delay is the time already played, so a board
// re-render in the middle of an effect resumes it instead of restarting it. The keyframes are in DAMAGE_FEEDBACK_CSS.
import type { Dict } from './flows.ts';
import { esc } from './svg.ts';

const PX_PER_INCH = 40;
/** UIConstants.INVALID_RED / WARNING_ORANGE (UIConstants.gd:24, 27) */
const RED = 'rgb(230,51,51)';
const ORANGE = 'rgb(255,140,0)';
/** INVALID_RED.darkened(DEEP_RED_SHADE 0.2) */
const DEEP_RED = 'rgb(184,41,41)';

/** How long each effect lasts (s): DAMAGE_FLASH_DURATION, FLOAT_NUMBER_DURATION, the death ring + fade / skull, KILL_NOTIFY_DURATION. */
export const FX_SECONDS = { flash: 0.4, float: 1.2, death: 2.25, destroyed: 2.0 } as const;
/** The longest of them: an effect list is empty again this long after its last change. */
export const FX_MAX_SECONDS = 2.3;

export interface DamageFx {
  kind: 'hit' | 'death' | 'destroyed';
  unitId: string;
  modelId: string;
  x: number;
  y: number;
  /** base radius, px */
  r: number;
  /** wounds lost (hit / death) */
  damage: number;
  /** current wounds before, the profile's wounds (the flash's intensity: damage / max, 0.3..1) */
  maxWounds: number;
  /** destroyed: the unit's name */
  name: string;
  /** ms (performance.now / Date.now) when it started */
  start: number;
  /** the float's random horizontal offset (-12..12 px), the debris angles' jitter */
  jitter: number;
}

/** One model's drawing data in a state. */
interface ModelSnap {
  alive: boolean;
  cw: number;
  w: number;
  x: number;
  y: number;
  r: number;
}

/** What the diff needs of a state: per unit, per model. */
export type FxSnapshot = { [unitId: string]: { name: string; models: { [modelId: string]: ModelSnap } } };

function baseRadius(m: Dict): number {
  const mm = Number(m.base_mm ?? 32);
  if (m.base_type === 'oval' && Array.isArray(m.base_dimensions)) return (Math.min(Number(m.base_dimensions[0]), Number(m.base_dimensions[1])) / 2) * (PX_PER_INCH / 25.4);
  return (mm / 2) * (PX_PER_INCH / 25.4);
}

export function fxSnapshot(state: Dict): FxSnapshot {
  const out: FxSnapshot = {};
  for (const [id, u] of Object.entries((state?.units ?? {}) as Dict)) {
    const models: FxSnapshot[string]['models'] = {};
    for (const m of (u?.models ?? []) as Dict[]) {
      if (!m || m.id === undefined) continue;
      const p = m.position;
      models[String(m.id)] = { alive: m.alive !== false, cw: Number(m.current_wounds ?? m.wounds ?? 1), w: Number(m.wounds ?? 1), x: Number(p?.x ?? NaN), y: Number(p?.y ?? NaN), r: baseRadius(m) };
    }
    out[id] = { name: String(u?.meta?.display_name ?? u?.meta?.name ?? id), models };
  }
  return out;
}

/** The effects between two snapshots (models that lost wounds or died; units whose last model died). */
export function damageFx(prev: FxSnapshot, next: FxSnapshot, now: number, rand: () => number = Math.random): DamageFx[] {
  const out: DamageFx[] = [];
  for (const [uid, nu] of Object.entries(next)) {
    const pu = prev[uid];
    if (!pu) continue;
    let died = 0;
    for (const [mid, nm] of Object.entries(nu.models)) {
      const pm = pu.models[mid];
      if (!pm || !pm.alive || !Number.isFinite(pm.x) || !Number.isFinite(pm.y)) continue;
      const fx = { unitId: uid, modelId: mid, x: pm.x, y: pm.y, r: pm.r, maxWounds: pm.w, name: '', start: now };
      if (!nm.alive) {
        died++;
        out.push({ ...fx, kind: 'death', damage: Math.max(1, pm.cw), jitter: rand() });
      } else if (nm.cw < pm.cw) out.push({ ...fx, kind: 'hit', damage: pm.cw - nm.cw, jitter: rand() });
    }
    const wasAlive = Object.values(pu.models).filter((m) => m.alive && Number.isFinite(m.x));
    const nowAlive = Object.values(nu.models).filter((m) => m.alive);
    if (died > 0 && wasAlive.length > 0 && nowAlive.length === 0) {
      const cx = wasAlive.reduce((s, m) => s + m.x, 0) / wasAlive.length;
      const cy = wasAlive.reduce((s, m) => s + m.y, 0) / wasAlive.length;
      out.push({ kind: 'destroyed', unitId: uid, modelId: '', x: cx, y: cy, r: 0, damage: 0, maxWounds: 0, name: nu.name || pu.name, start: now, jitter: 0 });
    }
  }
  return out;
}

/** Still playing at `now`. */
export function liveFx(list: readonly DamageFx[], now: number): DamageFx[] {
  return list.filter((f) => now - f.start < (f.kind === 'destroyed' ? FX_SECONDS.destroyed : f.kind === 'death' ? FX_SECONDS.death : FX_SECONDS.float) * 1000);
}

const n = (v: number): string => String(Math.round(v * 100) / 100);

/** The keyframes (DamageFeedbackVisual's tweens and _draw_* progress curves), scoped to the board. */
export const DAMAGE_FEEDBACK_CSS = [
  '@keyframes w40k-fx-flash { 0% { transform: scale(0.5); opacity: 1; } 30% { transform: scale(1); opacity: 1; } 100% { transform: scale(1); opacity: 0; } }',
  '@keyframes w40k-fx-float { 0% { transform: translateY(0); opacity: 1; } 50% { opacity: 1; } 100% { transform: translateY(-40px); opacity: 0; } }',
  '@keyframes w40k-fx-ring { 0% { transform: scale(0.2); opacity: 1; stroke-width: 3; } 38% { transform: scale(1); opacity: 1; stroke-width: 5; } 100% { transform: scale(1); opacity: 0; stroke-width: 5; } }',
  '@keyframes w40k-fx-deathflash { 0% { opacity: 0.7; } 23% { opacity: 0; } 100% { opacity: 0; } }',
  '@keyframes w40k-fx-debris { 0% { transform: translate(0, 0); opacity: 1; } 12% { transform: translate(0, 0); opacity: 1; } 100% { transform: translate(var(--dx), var(--dy)); opacity: 0; } }',
  '@keyframes w40k-fx-skull { 0% { opacity: 0; } 11% { opacity: 0; } 22% { opacity: 1; } 78% { opacity: 1; } 100% { opacity: 0; } }',
  '@keyframes w40k-fx-destroyed { 0% { transform: translateY(0); opacity: 1; } 60% { opacity: 1; } 100% { transform: translateY(-60px); opacity: 0; } }',
].join('\n');

function anim(name: string, seconds: number, elapsed: number, ease = 'linear'): string {
  return `animation: ${name} ${seconds}s ${ease} ${n(-elapsed)}s 1 forwards`;
}

/** The effects playing at `now` as one `<g class="damage-feedback">` (above the tokens). '' when none. */
export function damageFeedbackSvg(list: readonly DamageFx[], now: number): string {
  const live = liveFx(list, now);
  if (live.length === 0) return '';
  const out = [`<g class="damage-feedback" data-count="${live.length}" pointer-events="none"><style>${DAMAGE_FEEDBACK_CSS}</style>`];
  for (const f of live) {
    const t = Math.max(0, (now - f.start) / 1000);
    if (f.kind === 'destroyed') {
      const text = `DESTROYED: ${f.name}`;
      const w = text.length * 18 * 0.6;
      out.push(`<g class="fx-destroyed" data-unit="${esc(f.unitId)}" transform="translate(${n(f.x)} ${n(f.y)})"><g class="fx" style="${anim('w40k-fx-destroyed', FX_SECONDS.destroyed, t, 'cubic-bezier(0.25, 0.46, 0.45, 0.94)')}">`
        + `<rect x="${n(-w / 2)}" y="${n(-27)}" width="${n(w)}" height="${n(25.2)}" fill="#000" fill-opacity="0.7"/>`
        + `<text x="0" y="-9" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="18" fill="${RED}">${esc(text)}</text></g></g>`);
      continue;
    }
    const kill = f.kind === 'death';
    const fs = 22 + (f.damage >= 3 ? 4 : 0);
    out.push(`<g class="fx-${f.kind}" data-unit="${esc(f.unitId)}" data-model="${esc(f.modelId)}" data-damage="${f.damage}" transform="translate(${n(f.x)} ${n(f.y)})">`);
    if (kill) {
      // play_death_animation: the ring (0.5 → 2.5 base over 0.5 s of 1.3 s, then fading), its orange flash, debris, 💀
      const R = f.r * 2.5;
      out.push(`<circle class="fx" r="${n(f.r * 0.5)}" fill="${ORANGE}" style="${anim('w40k-fx-deathflash', 1.3, t)}"/>`);
      out.push(`<circle class="fx fx-ring" r="${n(R)}" fill="none" stroke="${DEEP_RED}" stroke-opacity="0.8" style="${anim('w40k-fx-ring', 1.3, t)}"/>`);
      for (let p = 0; p < 8; p++) {
        const a = (p / 8) * Math.PI * 2 + ((f.jitter * (p + 1) * 7.3) % 1) * 0.3;
        const d = f.r * (1.5 + ((f.jitter * (p + 3) * 3.1) % 1) * 2);
        const sz = 2 + ((f.jitter * (p + 5) * 5.7) % 1) * 3;
        out.push(`<circle class="fx" r="${n(sz)}" fill="${p % 2 ? ORANGE : RED}" fill-opacity="0.9" style="--dx: ${n(Math.cos(a) * d)}px; --dy: ${n(Math.sin(a) * d)}px; ${anim('w40k-fx-debris', 1.3, t)}"/>`);
      }
      const ss = Math.max(12, Math.round(f.r * 1.2));
      out.push(`<text class="fx fx-skull" x="0" y="${n(ss * 0.35)}" text-anchor="middle" font-size="${ss}" style="${anim('w40k-fx-skull', FX_SECONDS.death, t)}">💀</text>`);
    } else {
      // play_damage_flash: intensity = damage / max wounds, 0.3..1 (the alphas scale with it)
      const k = Math.max(0.3, Math.min(1, f.damage / Math.max(1, f.maxWounds)));
      const R = f.r * 1.8;
      out.push(`<g class="fx" style="${anim('w40k-fx-flash', FX_SECONDS.flash, t)}"><circle r="${n(R)}" fill="${RED}" fill-opacity="${n(0.4 * k)}"/><circle r="${n(R * 0.7)}" fill="${RED}" fill-opacity="${n(0.6 * k)}"/><circle r="${n(R * 0.35)}" fill="${ORANGE}" fill-opacity="${n(0.7 * k)}"/><circle r="${n(R * 0.85)}" fill="none" stroke="${RED}" stroke-opacity="${n(0.8 * k)}" stroke-width="2"/></g>`);
    }
    // play_floating_number: "-N" with a random -12..12 px offset, rising 40 px (ease-out), fading in the second half
    const ox = (f.jitter * 24 - 12);
    out.push(`<g class="fx fx-float" style="${anim('w40k-fx-float', FX_SECONDS.float, t, 'cubic-bezier(0.25, 0.46, 0.45, 0.94)')}"><text x="${n(ox)}" y="${n(-fs * 0.6)}" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${fs}" fill="${kill ? DEEP_RED : RED}" stroke="#000" stroke-width="3" paint-order="stroke">-${f.damage}</text></g>`);
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}
