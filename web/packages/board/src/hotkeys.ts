// Godot's board tools behind keyboard shortcuts (KeybindingManager defaults), as pure state + SVG:
// - MeasuringTape: MeasuringTapeManager + MeasuringTapeVisual (T toggles click-to-measure, the first
//   board click places the start, the second finalises a persisted line, ESC cancels an in-progress
//   line then exits the tool, Y clears every measurement; at most 10 lines).
// - losOverview: LoSDebugVisual.show_overview (_rebuild_overview / _unit_pair_sight_line), the held-L
//   unit -> unit sight-line map: solid green = targetable (Shooting) / visible (elsewhere), dashed
//   amber = visible but not a legal target (reason drawn, single-source mode only), dashed red = no
//   sight line, split at the terrain that stops it.
// BoardUI (interact.ts) owns the key / pointer wiring; this module has no DOM.
import type { EngineContext } from '@w40k/engine/core';
import { explainTargetIneligibility, getEligibleTargets, unitSightLine, unitWithinWeaponReach } from '@w40k/engine/targeting';
import { previewEnv } from '@w40k/engine/preview/shooting';
import type { Dict } from './flows.ts';
import { esc } from './svg.ts';

/** Measurement.px_to_inches: 40 px per inch. */
const PX_PER_INCH = 40;

export interface Pt {
  x: number;
  y: number;
}

export interface Measurement {
  from: Pt;
  to: Pt;
  /** inches (Measurement.distance_inches) */
  distance: number;
}

/** MeasuringTapeManager.MAX_MEASUREMENTS */
export const MAX_MEASUREMENTS = 10;

/** Main._update_measure_mode_hint's text (keys: measuring_tape T, clear_measurements Y). */
export const MEASURE_MODE_HINT = '📏  MEASURING — click a start point, then an end point   •   right-click / ESC cancel   •   Y clear   •   T exit';

export function distanceInches(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y) / PX_PER_INCH;
}

/** MeasuringTapeManager: click-to-measure state. */
export class MeasuringTape {
  measurements: Measurement[] = [];
  measureModeActive = false;
  isMeasuring = false;
  start: Pt | null = null;
  preview: Measurement | null = null;

  setMeasureMode(enabled: boolean): void {
    if (this.measureModeActive === enabled) return;
    this.measureModeActive = enabled;
    // leaving the tool drops a half-drawn line
    if (!enabled) this.cancelMeasurement();
  }

  toggleMeasureMode(): void {
    this.setMeasureMode(!this.measureModeActive);
  }

  /** handle_measure_click: true when the tool consumed the click. */
  click(p: Pt): boolean {
    if (!this.measureModeActive) return false;
    if (this.isMeasuring && this.start) {
      this.measurements.push({ from: this.start, to: { ...p }, distance: distanceInches(this.start, p) });
      this.isMeasuring = false;
      this.start = null;
      this.preview = null;
    } else if (this.measurements.length < MAX_MEASUREMENTS) {
      this.isMeasuring = true;
      this.start = { ...p };
      this.preview = { from: { ...p }, to: { ...p }, distance: 0 };
    }
    return true;
  }

  /** update_measurement: the preview line follows the cursor. */
  move(p: Pt): boolean {
    if (!this.isMeasuring || !this.start) return false;
    this.preview = { from: this.start, to: { ...p }, distance: distanceInches(this.start, p) };
    return true;
  }

  cancelMeasurement(): void {
    this.isMeasuring = false;
    this.start = null;
    this.preview = null;
  }

  /** cancel_or_exit: cancel the in-progress line, else exit the tool; true when it consumed the key. */
  cancelOrExit(): boolean {
    if (!this.measureModeActive) return false;
    if (this.isMeasuring) this.cancelMeasurement();
    else this.setMeasureMode(false);
    return true;
  }

  clearAll(): void {
    this.measurements = [];
  }
}

const TAPE_LINE = 'rgba(255,242,204,0.85)';
const TAPE_PREVIEW = 'rgba(255,217,128,0.5)';

/** MeasuringTapeVisual._draw: the persisted lines (ruler ticks, every 6" labelled) and the preview. */
export function measuringTapeSvg(t: MeasuringTape): string {
  if (t.measurements.length === 0 && !t.preview && !t.measureModeActive) return '';
  const out = [`<g class="measuring-tape" data-count="${t.measurements.length}" data-measuring="${t.isMeasuring}" data-armed="${t.measureModeActive}" pointer-events="none">`];
  const one = (m: Measurement, preview: boolean): void => {
    const c = preview ? TAPE_PREVIEW : TAPE_LINE;
    const w = preview ? 1.6 : 2;
    const { from: a, to: b } = m;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    out.push(`<g class="measurement${preview ? ' preview' : ''}" data-distance="${m.distance.toFixed(2)}">`);
    out.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${c}" stroke-width="${w * 2}" stroke-linecap="round"/>`);
    out.push(`<circle cx="${a.x}" cy="${a.y}" r="${w * 3}" fill="${c}"/><circle cx="${b.x}" cy="${b.y}" r="${w * 3}" fill="${c}"/>`);
    if (len > 0) {
      const dx = (b.x - a.x) / len;
      const dy = (b.y - a.y) / len;
      const rot = (x: number, y: number, ang: number): Pt => ({ x: x * Math.cos(ang) - y * Math.sin(ang), y: x * Math.sin(ang) + y * Math.cos(ang) });
      for (const ang of [0.4, -0.4]) {
        const r = rot(dx, dy, ang);
        out.push(`<line x1="${b.x}" y1="${b.y}" x2="${b.x - r.x * 18}" y2="${b.y - r.y * 18}" stroke="${c}" stroke-width="${w * 2}"/>`);
      }
      const px = -dy;
      const py = dx;
      if (!preview && m.distance > 1) {
        for (let i = 1; i < Math.floor(len / PX_PER_INCH); i++) {
          const tx = a.x + dx * i * PX_PER_INCH;
          const ty = a.y + dy * i * PX_PER_INCH;
          const ts = i % 6 === 0 ? 12 : i % 3 === 0 ? 8 : 5;
          out.push(`<line x1="${tx - px * ts}" y1="${ty - py * ts}" x2="${tx + px * ts}" y2="${ty + py * ts}" stroke="${c}" stroke-opacity="0.7" stroke-width="${w}"/>`);
          if (i % 6 === 0) out.push(`<text x="${tx + px * (ts + 16)}" y="${ty + py * (ts + 16)}" fill="${c}" font-size="18" text-anchor="middle" font-family="sans-serif">${i}"</text>`);
        }
      }
      if (m.distance > 0) {
        const lx = (a.x + b.x) / 2 + px * 22;
        const ly = (a.y + b.y) / 2 + py * 22;
        const label = `${m.distance.toFixed(1)}"`;
        out.push(`<rect x="${lx - 6}" y="${ly - 24}" width="${label.length * 13 + 12}" height="32" fill="rgba(26,20,13,0.85)"/>`);
        out.push(`<text class="distance" x="${lx}" y="${ly}" fill="${c}" font-size="24" font-weight="600" font-family="sans-serif">${esc(label)}</text>`);
      }
    }
    out.push('</g>');
  };
  for (const m of t.measurements) one(m, false);
  if (t.isMeasuring && t.preview) one(t.preview, true);
  out.push('</g>');
  return out.join('');
}

export type LosVerdict = 'targetable' | 'visible_not_targetable' | 'blocked';

export interface LosLine {
  from: Pt;
  to: Pt;
  /** verdict !== blocked */
  is_clear: boolean;
  verdict: LosVerdict;
  reason: string;
  src: string;
  tgt: string;
  block_at?: Pt;
}

/** LoSDebugVisual.OVERVIEW_MAX_PAIRS */
const OVERVIEW_MAX_PAIRS = 24;
const SHOOTING = 8;

function hasPositionedModel(u: Dict): boolean {
  return ((u.models ?? []) as Dict[]).some((m) => m && m.alive !== false && m.position && !(Number(m.position.x ?? 0) === 0 && Number(m.position.y ?? 0) === 0));
}

/**
 * LoSDebugVisual._rebuild_overview: one sight line per (source unit, enemy unit) pair. Sources:
 * `sourceUnitId`, else every unit of the active player. In the Shooting phase the colour is the
 * target list's verdict (getEligibleTargets); elsewhere a pure sight map. Reasons (amber) only in
 * single-source mode. Settings los_debug_check_out_of_range defaults true: out-of-range enemies stay.
 */
export function losOverview(ctx: EngineContext, state: Dict, sourceUnitId = '', checkOutOfRange = true): LosLine[] {
  const units = (state.units ?? {}) as Dict;
  const active = Number(state.meta?.active_player ?? 1);
  const sources = sourceUnitId !== '' && units[sourceUnitId] ? [sourceUnitId] : Object.keys(units).filter((id) => units[id] && typeof units[id] === 'object' && Number(units[id].owner ?? 0) === active);
  const targetingAware = Number(state.meta?.phase ?? -1) === SHOOTING;
  const wantReasons = sourceUnitId !== '';
  const deps = previewEnv(ctx, state).targeting;
  const out: LosLine[] = [];
  for (const src of sources) {
    const su = units[src] as Dict;
    const owner = Number(su.owner ?? 0);
    const srcTargeting = targetingAware && owner === active;
    const eligible = srcTargeting ? (getEligibleTargets(src, state as never, deps as never) as Dict) : {};
    for (const tgt of Object.keys(units)) {
      if (tgt === src) continue;
      const tu = units[tgt];
      if (!tu || typeof tu !== 'object' || Number(tu.owner ?? 0) === owner) continue;
      if (!checkOutOfRange && !unitWithinWeaponReach(src, tgt, state as never, deps as never)) continue;
      if (!hasPositionedModel(su) || !hasPositionedModel(tu)) continue;
      let verdict: LosVerdict | '' = '';
      let reason = '';
      let budget = OVERVIEW_MAX_PAIRS;
      if (srcTargeting) {
        if (Object.prototype.hasOwnProperty.call(eligible, tgt)) verdict = 'targetable';
        else if (wantReasons) {
          const why = explainTargetIneligibility(src, tgt, state as never, deps as never);
          reason = why.reason;
          if (why.code === 'no_los' || why.code === 'hidden') {
            verdict = 'blocked';
            budget = 1;
          }
        }
      }
      const sight = unitSightLine(src, tgt, state as never, deps as never, true, budget);
      if (verdict === '') verdict = sight.has_los ? (srcTargeting ? 'visible_not_targetable' : 'targetable') : 'blocked';
      const line: LosLine = { from: { x: sight.from.x, y: sight.from.y }, to: { x: sight.to.x, y: sight.to.y }, is_clear: verdict !== 'blocked', verdict, reason, src, tgt };
      if (verdict === 'blocked' && sight.block_at) line.block_at = { x: sight.block_at.x, y: sight.block_at.y };
      out.push(line);
    }
  }
  return out;
}

const LOS_CLEAR = 'rgba(64,255,89,0.9)';
const LOS_BLOCKED = 'rgba(255,77,64,0.7)';
const LOS_WARN = 'rgba(255,184,38,0.95)';
const LOS_BLOCK_MARKER = 'rgba(255,217,51,0.9)';
/** OVERVIEW_LINE_WIDTH 2.5 at the board's 2x scale */
const LW = 5;

/** LoSDebugVisual._draw's overview part. */
export function losOverviewSvg(lines: readonly LosLine[]): string {
  const out = [`<g class="los-overview" data-lines="${lines.length}" pointer-events="none">`];
  for (const l of lines) {
    const c = l.verdict === 'blocked' ? LOS_BLOCKED : l.verdict === 'visible_not_targetable' ? LOS_WARN : LOS_CLEAR;
    out.push(`<g class="los-line" data-verdict="${l.verdict}" data-src="${esc(l.src)}" data-tgt="${esc(l.tgt)}">`);
    const seg = (a: Pt, b: Pt, colour: string, w: number, dashed: boolean, opacity = 1): string =>
      `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${colour}" stroke-width="${w}"${opacity < 1 ? ` stroke-opacity="${opacity}"` : ''}${dashed ? ' stroke-dasharray="28 28"' : ''}/>`;
    if (l.block_at) {
      out.push(seg(l.from, l.block_at, c, LW, true));
      out.push(seg(l.block_at, l.to, c, LW * 0.5, true, 0.35));
      out.push(`<circle class="block" cx="${l.block_at.x}" cy="${l.block_at.y}" r="${LW * 1.2}" fill="${LOS_BLOCK_MARKER}"/>`);
    } else out.push(seg(l.from, l.to, c, LW, l.verdict !== 'targetable'));
    out.push(`<circle cx="${l.from.x}" cy="${l.from.y}" r="${LW * 1.8}" fill="${c}"/>`);
    const len = Math.hypot(l.to.x - l.from.x, l.to.y - l.from.y) || 1;
    const dx = (l.to.x - l.from.x) / len;
    const dy = (l.to.y - l.from.y) / len;
    for (const ang of [0.45, -0.45]) {
      const rx = dx * Math.cos(ang) - dy * Math.sin(ang);
      const ry = dx * Math.sin(ang) + dy * Math.cos(ang);
      out.push(`<line x1="${l.to.x}" y1="${l.to.y}" x2="${l.to.x - rx * 26}" y2="${l.to.y - ry * 26}" stroke="${c}" stroke-width="${LW}"${l.block_at ? ' stroke-opacity="0.35"' : ''}/>`);
    }
    if (l.verdict === 'visible_not_targetable' && l.reason !== '') {
      const text = l.reason.length > 52 ? `${l.reason.slice(0, 51)}…` : l.reason;
      let px = dy;
      let py = -dx;
      if (py > 0) {
        px = -px;
        py = -py;
      }
      const ax = l.from.x + (l.to.x - l.from.x) * 0.72 + px * 24;
      const ay = l.from.y + (l.to.y - l.from.y) * 0.72 + py * 24;
      out.push(`<text class="reason" x="${ax}" y="${ay}" fill="${c}" font-size="34" font-family="sans-serif" paint-order="stroke" stroke="rgba(0,0,0,0.85)" stroke-width="10">${esc(text)}</text>`);
    }
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}
