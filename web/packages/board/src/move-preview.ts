// Phase 5 movement readouts (MovementController parity, .llm/phase5-feature-matrix.md §4):
// what the board draws while a unit is dragged in MOVEMENT — the budget-coloured
// ruler, the over-range clamp, Godot's rejection reason, the remaining move and
// range circle, the terrain penalty and (one model dragged) the coherency lines.
// Every number comes from @w40k/engine/preview/movement (session Y3), which calls
// the functions MovementPhase validates the drop with; this module only picks the
// inputs (which model is measured, the move state) and draws.
//
// The state passed in is the MOVE state: for a unit not moving yet, the state
// after its BEGIN_NORMAL_MOVE (as MovementController begins the move when a drag
// starts), so the cap, the spent inches and the rejection are the move's own.

import type { EngineContext } from '@w40k/engine/core';
import {
  clampMoveToBudget,
  coherencyPreview,
  dragRuler,
  effectiveMoveCap,
  legCostInches,
  modelMoveSpent,
  moveRejection,
} from '@w40k/engine/preview/movement';
import type { CoherencyLine, DragRun } from '@w40k/engine/preview/movement';
import { engagementRangeInches } from '@w40k/engine/geometry';
import { esc, n } from './svg.ts';
import type { Dict } from './flows.ts';

type P = { x: number; y: number };

export const PX_PER_INCH = 40;

/** The colours MovementController's ruler uses (its CONFIRMED_GREEN / MARGINAL_YELLOW / INVALID_RED slots). */
export const RUN_COLOURS: { readonly [slot: string]: string } = { CONFIRMED_GREEN: '#1ea84a', MARGINAL_YELLOW: '#e6b800', INVALID_RED: '#e01e1e' };

export interface MovePreviewInput {
  ctx: EngineContext;
  /** The move state (see the module comment). */
  state: Dict;
  /** The moving unit (bodyguard of an attached group). */
  unitId: string;
  /** The measured model: the one grabbed (its own unit: the bodyguard or an attached character). */
  sourceUnitId: string;
  modelId: string;
  /**
   * Where THIS drag picked the model up (board px; Godot drag_start_pos): its last staged
   * destination of the move, else its position. The board stages and confirms a drag in one
   * dispatch, so it is the model's position; earlier moves count through the move's model_distances.
   */
  from: P;
  /** The pointer, as a model position (from + drag delta). */
  cursor: P;
  /** Clamp the destination to what the model can still reach (MovementController._clamp_move_to_budget). Default true. */
  clamp?: boolean;
  /** Only this model is dragged (Shift): the coherency preview applies. */
  single?: boolean;
}

export interface MovePreview {
  unitId: string;
  sourceUnitId: string;
  modelId: string;
  from: P;
  cursor: P;
  /** The measured model's destination: the cursor, or the clamped point. */
  dest: P;
  clamped: boolean;
  /** Budget-coloured runs from the pickup to the cursor (green ≤ M, yellow ≤ M + advance, red beyond): MovementController._refresh_drag_ruler. */
  runs: DragRun[];
  /** The ruler's label (_format_drag_ruler_label: '4.0"', '7.3" Advance', '13.0" out of reach'). */
  rulerLabel: string;
  /** The move's cap (inches; after a pivot), null when the unit has no move. */
  capInches: number | null;
  /** Spent by the model before this drag (inches). */
  spentInches: number;
  /** This drag's cost to `dest` (terrain-aware) and its straight length (inches). */
  costInches: number;
  straightInches: number;
  /** 13.06 terrain + vertical climb on the leg (costInches - straightInches). */
  terrainPenaltyInches: number;
  /** Left before this drag (the range circle) and after it, inches. */
  leftBeforeInches: number | null;
  leftAfterInches: number | null;
  /** MovementController._compute_move_rejection at `dest` ('' = legal by the controller's checks). */
  rejection: string;
  /** One model dragged: lines to the unit's other models + the 03.03 verdict. */
  coherency: { lines: CoherencyLine[]; coherent: boolean; status: string } | null;
  /** Engagement-range rings around the enemy models (shown while the move is under way). */
  erRings: EngagementRing[];
  /** MovementController._update_board_edge_warning (T-094): the destination's centre is within 1.5" of a board edge. */
  nearEdge: boolean;
}

/** MovementController.BOARD_EDGE_WARNING_INCHES. */
export const BOARD_EDGE_WARNING_INCHES = 1.5;

/** MovementController._update_board_edge_warning: `p` (board px) is within 1.5" of an edge of `state`'s board. */
export function nearBoardEdge(state: Dict, p: P): boolean {
  const size = (state.board && typeof state.board === 'object' && state.board.size) || {};
  const w = (typeof size.width === 'number' ? size.width : 44) * PX_PER_INCH;
  const h = (typeof size.height === 'number' ? size.height : 60) * PX_PER_INCH;
  const m = BOARD_EDGE_WARNING_INCHES * PX_PER_INCH;
  return p.x < m || p.x > w - m || p.y < m || p.y > h - m;
}

/** MovementController._show_er_overlay: one ring per alive enemy model, at its base radius + engagement range (base edge to base edge). */
export interface EngagementRing {
  unitId: string;
  x: number;
  y: number;
  r: number;
}

export function engagementRings(state: Dict, unitId: string): EngagementRing[] {
  const owner = Number(state.units?.[unitId]?.owner ?? 0);
  const er = engagementRangeInches(Number(state.meta?.edition ?? 11)) * PX_PER_INCH;
  const out: EngagementRing[] = [];
  for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (Number(u.owner ?? 0) === owner) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if (m.alive === false || !m.position) continue;
      // Measurement.base_radius_px(base_mm): the round-base radius Godot's ring uses
      out.push({ unitId: uid, x: Number(m.position.x), y: Number(m.position.y), r: (Number(m.base_mm ?? 32) / 2 / 25.4) * PX_PER_INCH + er });
    }
  }
  return out;
}

/** The rings (MOVE_ER_OVERLAY_COLOR rgba(255, 77, 77, 0.45), width 6). */
export function engagementRingsSvg(rings: readonly EngagementRing[]): string {
  return `<g class="er-overlay" data-count="${rings.length}" pointer-events="none">${rings.map((r) => `<circle class="er-ring" data-unit="${esc(r.unitId)}" cx="${n(r.x)}" cy="${n(r.y)}" r="${n(r.r)}" fill="none" stroke="#ff4d4d" stroke-opacity="0.45" stroke-width="6"/>`).join('')}</g>`;
}

/** The readouts for one drag position. */
export function movePreview(i: MovePreviewInput): MovePreview {
  const { ctx, state, unitId, modelId } = i;
  const src = i.sourceUnitId !== unitId ? i.sourceUnitId : '';
  const drag = { pickup: i.from };
  const cap = effectiveMoveCap(state as never, unitId, { ctx, sourceUnitId: src });
  const dest = i.clamp === false || cap === null ? i.cursor : clampMoveToBudget(ctx, state as never, unitId, modelId, drag, i.cursor, src);
  const clamped = Math.hypot(dest.x - i.cursor.x, dest.y - i.cursor.y) > 0.01;
  const spent = modelMoveSpent(state as never, unitId, modelId, src);
  const ruler = dragRuler(ctx, state as never, unitId, modelId, drag, i.cursor, src);
  const cost = legCostInches(ctx, state as never, unitId, i.from, dest);
  const straight = Math.hypot(dest.x - i.from.x, dest.y - i.from.y) / PX_PER_INCH;
  const rejection = cap === null ? '' : moveRejection(ctx, state as never, unitId, modelId, drag, dest, src);
  const coherency = i.single ? coherencyPreview(state as never, i.sourceUnitId, modelId, dest) : null;
  return {
    unitId,
    sourceUnitId: i.sourceUnitId,
    modelId,
    from: i.from,
    cursor: i.cursor,
    dest,
    clamped,
    runs: ruler.runs,
    rulerLabel: ruler.label,
    capInches: cap,
    spentInches: spent,
    costInches: cost,
    straightInches: straight,
    terrainPenaltyInches: Math.max(0, cost - straight),
    leftBeforeInches: cap === null ? null : cap - spent,
    leftAfterInches: cap === null ? null : cap - spent - cost,
    rejection,
    coherency,
    erRings: engagementRings(state, unitId),
    nearEdge: nearBoardEdge(state, dest),
  };
}

/** A group drag's budget (MovementController._clamp_group_drag_vector + _update_group_drag's labels). */
export interface GroupDragPreview {
  /** The drag vector, held to the tightest member's remaining move (straight line, board px). */
  dx: number;
  dy: number;
  clamped: boolean;
  capInches: number | null;
  /** "Group Max Used" / "Group Min Left" after this drag (inches). */
  maxUsedInches: number;
  minLeftInches: number | null;
}

/**
 * MovementController._clamp_group_drag_vector: no member may go past its remaining move, so the whole
 * formation stops at cap - (the most any member has spent). Geometry only; legality stays with the drop.
 * `members` are group keys (`${source unit}/${model}`).
 */
export function groupDragPreview(state: Dict, unitId: string, members: readonly string[], dx: number, dy: number, clamp = true): GroupDragPreview {
  const cap = effectiveMoveCap(state as never, unitId);
  let spentMax = 0;
  for (const k of members) {
    const i = k.lastIndexOf('/');
    const src = k.slice(0, i);
    spentMax = Math.max(spentMax, modelMoveSpent(state as never, unitId, k.slice(i + 1), src !== unitId ? src : ''));
  }
  let len = Math.hypot(dx, dy) / PX_PER_INCH;
  let clamped = false;
  if (clamp && cap !== null && len > 0) {
    const allowed = Math.max(0, cap - spentMax);
    if (len > allowed + 0.001) {
      const k = allowed / len;
      dx *= k;
      dy *= k;
      len = allowed;
      clamped = true;
    }
  }
  return { dx, dy, clamped, capInches: cap, maxUsedInches: spentMax + len, minLeftInches: cap === null ? null : cap - spentMax - len };
}

const f1 = (x: number): string => x.toFixed(1);

/** The overlay markup (board px): range circle, ruler runs, coherency lines, readout label. Drawn without pointer events. */
export function movePreviewSvg(p: MovePreview): string {
  const out: string[] = [`<g class="move-preview" data-unit="${esc(p.unitId)}" data-model="${esc(p.modelId)}" data-clamped="${p.clamped}" data-cost="${f1(p.costInches)}" data-left="${p.leftAfterInches === null ? '' : f1(p.leftAfterInches)}" data-penalty="${f1(p.terrainPenaltyInches)}" data-rejection="${esc(p.rejection)}" data-ruler="${esc(p.rulerLabel)}" data-near-edge="${p.nearEdge}" pointer-events="none">`];
  out.push(engagementRingsSvg(p.erRings));
  if (p.leftBeforeInches !== null && p.leftBeforeInches > 0) {
    out.push(`<circle class="range-circle" data-inches="${f1(p.leftBeforeInches)}" cx="${n(p.from.x)}" cy="${n(p.from.y)}" r="${n(p.leftBeforeInches * PX_PER_INCH)}" fill="#1ea84a" fill-opacity="0.06" stroke="#1ea84a" stroke-opacity="0.7" stroke-width="3" stroke-dasharray="10 8"/>`);
  }
  for (const r of p.runs) {
    out.push(`<line class="ruler-run" data-slot="${r.color_slot}" data-inches="${f1(r.distance_inches)}" x1="${n(r.from.x)}" y1="${n(r.from.y)}" x2="${n(r.to.x)}" y2="${n(r.to.y)}" stroke="${RUN_COLOURS[r.color_slot] ?? '#888'}" stroke-width="6" stroke-linecap="round"/>`);
  }
  if (p.coherency) {
    out.push(`<g class="coherency" data-coherent="${p.coherency.coherent}">`);
    for (const l of p.coherency.lines) {
      const c = l.in_coherency ? '#1ea84a' : '#e01e1e';
      out.push(`<line class="coherency-line" data-model="${esc(l.model_id)}" data-in="${l.in_coherency}" data-inches="${f1(l.distance_inches)}" x1="${n(p.dest.x)}" y1="${n(p.dest.y)}" x2="${n(l.world_pos.x)}" y2="${n(l.world_pos.y)}" stroke="${c}" stroke-width="2" stroke-dasharray="${l.in_coherency ? '0' : '6 4'}" stroke-opacity="0.8"/>`);
    }
    out.push('</g>');
  }
  const lines: string[] = [];
  lines.push(p.rulerLabel || `${f1(p.costInches)}"`);
  if (p.leftAfterInches !== null) lines.push(`${f1(Math.max(0, p.leftAfterInches))}" left`);
  if (p.terrainPenaltyInches > 0.05) lines.push(`+${f1(p.terrainPenaltyInches)}" terrain`);
  if (p.clamped) lines.push('clamped to the move');
  if (p.coherency) lines.push(p.coherency.status);
  if (p.nearEdge) lines.push('[Near Edge!]');
  // below-right of the measured model: the ghost's own engine reason is drawn above it
  const x = p.dest.x + 30;
  let y = p.dest.y + 56;
  out.push(`<g class="move-readout" font-family="sans-serif" font-size="24" font-weight="700" paint-order="stroke" stroke="#fff" stroke-width="5">`);
  for (const t of lines) {
    const fill = t === 'Out of coherency' || t.endsWith('out of reach') ? '#e01e1e' : t === '[Near Edge!]' ? '#ff6633' : t.startsWith('+') ? '#8a5a00' : '#1a1a1a';
    out.push(`<text x="${n(x)}" y="${n(y)}" fill="${fill}">${esc(t)}</text>`);
    y += 28;
  }
  out.push('</g></g>');
  return out.join('');
}

/**
 * MovementController._show_confirmed_movement_paths (P3-125): the unit that just moved, from each
 * model's original position to its final destination (the move's model_moves, then staged_moves;
 * last one wins per "<source unit>:<model>"), paths shorter than 5px dropped.
 */
export function confirmedPaths(state: Dict, unitId: string): Array<{ from: P; to: P; key: string }> {
  const md = (state.phase_state?.movement?.active_moves ?? {})[unitId] as Dict | undefined;
  if (!md) return [];
  const finals = new Map<string, P>();
  for (const mv of [...((md.model_moves ?? []) as Dict[]), ...((md.staged_moves ?? []) as Dict[])]) {
    const id = String(mv.model_id ?? '');
    if (id === '') continue;
    const d = mv.dest ?? {};
    finals.set(`${String(mv.model_source_unit_id ?? unitId)}:${id}`, { x: Number(d.x ?? 0), y: Number(d.y ?? 0) });
  }
  const out: Array<{ from: P; to: P; key: string }> = [];
  for (const [key, to] of finals) {
    const f = (md.original_positions ?? {})[key];
    if (!f) continue;
    const from = { x: Number(f.x), y: Number(f.y) };
    if (Math.hypot(to.x - from.x, to.y - from.y) > 5) out.push({ from, to, key });
  }
  return out;
}

/** HumanMovementPathVisual.show_confirmed_paths: the trails in the player's colour, held then faded (SVG animation). */
export function confirmedPathsSvg(paths: ReadonlyArray<{ from: P; to: P; key: string }>, colour: string): string {
  if (paths.length === 0) return '';
  const lines = paths
    .map((p) => {
      const a = Math.atan2(p.to.y - p.from.y, p.to.x - p.from.x);
      const h = (d: number) => `${n(p.to.x - 18 * Math.cos(a + d))},${n(p.to.y - 18 * Math.sin(a + d))}`;
      return `<line class="trail" data-key="${esc(p.key)}" x1="${n(p.from.x)}" y1="${n(p.from.y)}" x2="${n(p.to.x)}" y2="${n(p.to.y)}" stroke="${colour}" stroke-width="5" stroke-linecap="round" stroke-dasharray="14 8"/><polygon points="${n(p.to.x)},${n(p.to.y)} ${h(0.45)} ${h(-0.45)}" fill="${colour}"/>`;
    })
    .join('');
  return `<g class="move-trails" data-count="${paths.length}" pointer-events="none" opacity="0.9">${lines}<animate attributeName="opacity" values="0.9;0.9;0" keyTimes="0;0.6;1" dur="2.5s" fill="freeze"/></g>`;
}
