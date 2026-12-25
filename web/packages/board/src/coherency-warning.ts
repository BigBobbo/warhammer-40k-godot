// Godot's CoherencyWarningVisual (11e 03.03 Regaining Coherency) as SVG, spawned the way
// ScoringController._spawn_coherency_markers does while the coherency-removal choice is open: for every
// pending entry, each offending model (offenders arrive most-isolated first) gets
//   1. a hard red ring hugging its base (base radius + 4 px), flashing at 2.2 Hz between 0.5 and 1.0 alpha,
//      3.5 px wide (2.1 px for a muted one);
//   2. its 2" coherency reach (base radius + 2", edge to edge), a faint red fill and a dashed red outline
//      (10 px dash / 7 px gap, 2 px) pulsing at 0.9 Hz between 0.55 and 1.0 and crawling at 0.6 rad/s;
//   3. on the first offender of a unit only (rank 0, the "primary"), the label OUT OF COHERENCY above the
//      reach circle (13 px, shadowed). Every other offender is drawn at 0.35 strength.
// Networked play shows a seat only its own units' entries (ScoringController._on_coherency_removal_required
// filters the pending list by entry.player); hot seat shows them all. No DOM here.
import type { Dict } from './flows.ts';
import { esc } from './svg.ts';

const PX_PER_INCH = 40;
/** GameConstants.coherency_distance_inches() */
const COHERENCY_INCHES = 2;
const RING_MARGIN_PX = 4;
const RING_WIDTH = 3.5;
const REACH_WIDTH = 2;
const DASH_LENGTH = 10;
const GAP_LENGTH = 7;
const REACH_FILL_ALPHA = 0.07;
const FLASH_HZ = 2.2;
const REACH_PULSE_HZ = 0.9;
/** the dashes' crawl, rad/s */
const SPIN_RAD_S = 0.6;
const LABEL_OFFSET_PX = 14;
/** Color(0.95, 0.16, 0.16) */
export const COHERENCY_RED = 'rgb(242,41,41)';

export interface CoherencyMarker {
  unitId: string;
  modelId: string;
  player: number;
  x: number;
  y: number;
  baseRadius: number;
  reachRadius: number;
  primary: boolean;
}

/** The pending 03.03 entries: the Scoring phase's open choice, else a room decision's data (a client without it in state). */
function pendingEntries(state: Dict, decision?: Dict | null): Dict[] {
  const sc = (state?.phase_state?.scoring ?? {}) as Dict;
  if (sc._awaiting_coherency_removal === true && Array.isArray(sc._coherency_removal_pending)) return sc._coherency_removal_pending as Dict[];
  if (decision && decision.kind === 'coherency_removal' && Array.isArray(decision.data?.pending)) return decision.data.pending as Dict[];
  return [];
}

/** Measurement.base_radius_px(base_mm): the round base's radius in board px. */
function baseRadiusPx(model: Dict): number {
  return Math.max((Number(model.base_mm ?? 32) / 2) * (PX_PER_INCH / 25.4), 1);
}

/** ScoringController._spawn_coherency_markers: one marker per offending model on the board; seat 0 = hot seat (every entry). */
export function coherencyMarkers(state: Dict, seat = 0, decision?: Dict | null): CoherencyMarker[] {
  const out: CoherencyMarker[] = [];
  for (const entry of pendingEntries(state, decision)) {
    const player = Number(entry.player ?? 0);
    if (seat && player !== seat) continue;
    const unitId = String(entry.unit_id ?? '');
    const unit = state.units?.[unitId];
    if (!unit) continue;
    const ordered = ((entry.offenders ?? []) as unknown[]).map(String);
    for (const m of (unit.models ?? []) as Dict[]) {
      const rank = ordered.indexOf(String(m.id ?? ''));
      if (rank < 0 || !m.position) continue;
      const r = baseRadiusPx(m);
      out.push({ unitId, modelId: String(m.id), player, x: Number(m.position.x), y: Number(m.position.y), baseRadius: r, reachRadius: r + COHERENCY_INCHES * PX_PER_INCH, primary: rank === 0 });
    }
  }
  return out;
}

const n = (v: number): string => String(Math.round(v * 100) / 100);

/** CoherencyWarningVisual._draw for every marker (z above the tokens: append after them). '' when nothing is pending. */
export function coherencyWarningSvg(markers: readonly CoherencyMarker[]): string {
  if (markers.length === 0) return '';
  const out = [`<g class="coherency-warnings" data-count="${markers.length}" pointer-events="none">`];
  for (const k of markers) {
    const strength = k.primary ? 1 : 0.35;
    const flash = (lo: number): string => `<animate attributeName="stroke-opacity" values="${n(lo * strength)};${n(strength)};${n(lo * strength)}" dur="${n(1 / FLASH_HZ)}s" repeatCount="indefinite"/>`;
    const circ = 2 * Math.PI * k.reachRadius;
    const dashes = Math.max(1, Math.floor(circ / (DASH_LENGTH + GAP_LENGTH)));
    // the dash pattern spread so a whole number of dashes closes the circle (Godot draws num_dashes arcs)
    const gap = circ / dashes - DASH_LENGTH;
    const spinPeriod = (2 * Math.PI) / SPIN_RAD_S;
    out.push(`<g class="coherency-warning${k.primary ? ' primary' : ''}" data-unit="${esc(k.unitId)}" data-model="${esc(k.modelId)}" data-primary="${k.primary}" transform="translate(${n(k.x)} ${n(k.y)})">`);
    // 2" reach: faint fill + dashed crawling outline, pulsing
    out.push(`<circle class="reach-fill" r="${n(k.reachRadius)}" fill="${COHERENCY_RED}" fill-opacity="${n(REACH_FILL_ALPHA * strength)}"><animate attributeName="fill-opacity" values="${n(REACH_FILL_ALPHA * 0.55 * strength)};${n(REACH_FILL_ALPHA * strength)};${n(REACH_FILL_ALPHA * 0.55 * strength)}" dur="${n(1 / REACH_PULSE_HZ)}s" repeatCount="indefinite"/></circle>`);
    out.push(`<circle class="reach" r="${n(k.reachRadius)}" fill="none" stroke="${COHERENCY_RED}" stroke-width="${REACH_WIDTH}" stroke-dasharray="${DASH_LENGTH} ${n(gap)}" stroke-opacity="${n(0.75 * strength)}"><animate attributeName="stroke-opacity" values="${n(0.75 * 0.55 * strength)};${n(0.75 * strength)};${n(0.75 * 0.55 * strength)}" dur="${n(1 / REACH_PULSE_HZ)}s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="${n(spinPeriod)}s" repeatCount="indefinite"/></circle>`);
    // the hard ring on the offending model itself, flashing 0.5 .. 1.0 (never invisible, even in a screenshot)
    out.push(`<circle class="ring" r="${n(k.baseRadius + RING_MARGIN_PX)}" fill="none" stroke="${COHERENCY_RED}" stroke-width="${k.primary ? RING_WIDTH : n(RING_WIDTH * 0.6)}" stroke-opacity="${n(strength)}">${flash(0.5)}</circle>`);
    if (k.primary) {
      const y = -(k.reachRadius + LABEL_OFFSET_PX);
      out.push(`<text class="label-shadow" x="1" y="${n(y + 1)}" text-anchor="middle" font-size="13" font-weight="700" fill="#000" fill-opacity="0.85">OUT OF COHERENCY</text>`);
      out.push(`<text class="label" x="0" y="${n(y)}" text-anchor="middle" font-size="13" font-weight="700" fill="${COHERENCY_RED}"><animate attributeName="fill-opacity" values="0.5;1;0.5" dur="${n(1 / FLASH_HZ)}s" repeatCount="indefinite"/>OUT OF COHERENCY</text>`);
    }
    out.push('</g>');
  }
  out.push('</g>');
  return out.join('');
}
