// Movement preview queries (Phase 5 movement UX parity, port-inventory
// leaked-ui-rules): the rules MovementController.gd computes for its drag
// ruler, ghost and labels become read-only engine queries, so the board only
// draws. Every number comes from the same MovementPhase functions that
// validate the drop (terrain penalty, overlap, board edge, coherency), as the
// controller's own comments require ("the preview readout, the over-range drag
// clamp and the accept/reject decision can never disagree").
//
//   dragBudgetForUnit     MovementController.drag_budget_for_unit (+ RulesEngine.movement_drag_budget)
//   clampDragToBudget     PhaseControllerBase.clamp_drag_to_budget
//   legCostInches         MovementController._leg_cost_inches / _get_terrain_penalty_for_move
//   splitPathByBudget     MovementController._split_path_by_budget / _leg_band_edge / _append_drag_run
//   computeDragSegments   MovementController.compute_drag_segments (T03 what-if ruler)
//   modelMoveSpent        MovementController._get_model_accumulated_distance
//   effectiveMoveCap      MovementController._get_effective_move_cap (+ _sync_move_cap_from_phase)
//   moveCost              MovementController._move_cost_inches (waypoint legs + last leg)
//   clampMoveToBudget     MovementController._clamp_move_to_budget
//   moveRejection         MovementController._compute_move_rejection
//   coherencyPreview      MovementController._update_coherency_preview (lines + verdict)
//   unitMovePreview       the unit panel's numbers (mode, cap, per-model spent / remaining)
//   dragRuler             MovementController._refresh_drag_ruler (+ _format_drag_ruler_label)
//   reinforcementExclusionBubbles  DeploymentController._placement_exclusion_bubbles (reinforcement mode)
//   reinforcementPlacementPreview  MovementPhase PLACE_(RAPID_INGRESS_)REINFORCEMENT validation
//   disembarkPreview      MovementPhase DISEMBARK_UNIT / CONFIRM_DISEMBARK validation
//   pivotCostPreview      the active move's pivot (MovementController._check_and_apply_pivot_cost)
//
// All functions read the state only (no dispatch, no writes). Godot's
// controller-held drag state (pickup point, waypoints, selected model) is
// passed in explicitly.

import type { EngineContext, State } from '../core/registry.ts';
import type { V } from '../compat/f32.ts';
import { add, dist, divS, length, mulS, sub, vec } from '../compat/f32.ts';
import { inchesToPx, pxToInches } from '../geometry/bases.ts';
import { isWithinCoherency, modelDistance as modelToModelDistanceInches } from '../geometry/measure.ts';
import { godotDefect } from '../engine/defects.ts';
import { movementDragBudget, ownMoveDifference, unitMove } from '../rules/movement.ts';
import type { DragBudget } from '../rules/movement.ts';
import { oneGroup } from '../rules/coherency.ts';
import { checkUnitCoherency, geomModel } from '../phases/setup/placement.ts';
import { activeMoves } from '../phases/movement/local.ts';
import { movementTerrainPenaltyMp, overlapsWallAt, positionOutsideBoardBounds, positionOverlapsOtherModels, terrainRuleKeywords } from '../phases/movement/geometry.ts';
import { enemyModelPositions, omniScramblerPositions } from '../phases/movement/reserves.ts';

type Dict = { [key: string]: any };

/** MovementController.MOVEMENT_CAP_EPSILON. */
export const MOVEMENT_CAP_EPSILON = 0.02;
/** PhaseControllerBase.DRAG_CLAMP_EPSILON / _SCAN_SAMPLES / _REFINE_STEPS. */
export const DRAG_CLAMP_EPSILON = 0.02;
export const DRAG_CLAMP_SCAN_SAMPLES = 10;
export const DRAG_CLAMP_REFINE_STEPS = 5;
/** MovementController.DRAG_RULER_MIN_RUN_PX: shorter runs (0.0125") are dropped. */
export const DRAG_RULER_MIN_RUN_PX = 0.5;

export type ColorSlot = 'CONFIRMED_GREEN' | 'MARGINAL_YELLOW' | 'INVALID_RED';
export interface DragRun {
  from: V;
  to: V;
  color_slot: ColorSlot;
  distance_inches: number;
}

const unitOf = (state: State, unitId: string): Dict => ((state.units ?? {}) as Dict)[unitId] ?? {};
const moveDataOf = (state: State, unitId: string): Dict => (activeMoves(state)[unitId] ?? {}) as Dict;
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

/** MovementPhase.get_unit_movement (the cap BEGIN_NORMAL_MOVE would give the unit). */
export function unitMovementInches(ctx: EngineContext, state: State, unitId: string): number {
  return unitMove({ ctx, state }, unitOf(state, unitId));
}

/**
 * MovementController.drag_budget_for_unit: RulesEngine.movement_drag_budget over
 * the phase's active move for the unit ({move, advance, total}, inches); a unit
 * not moving (or whose move is completed) is costed at its Move as a NORMAL
 * move. null when the unit does not exist (Godot: {}).
 */
export function dragBudgetForUnit(ctx: EngineContext, state: State, unitId: string): DragBudget | null {
  const unit = unitOf(state, unitId);
  if (isEmpty(unit)) return null;
  let moveData = moveDataOf(state, unitId);
  if (isEmpty(moveData) || moveData.completed) moveData = { mode: 'NORMAL', move_cap_inches: unitMovementInches(ctx, state, unitId) };
  return movementDragBudget(moveData);
}

/**
 * PhaseControllerBase.clamp_drag_to_budget: the farthest point along from -> to
 * whose cost (costFn, inches) fits `budgetInches`. Unchanged when the cursor is
 * already affordable; closed form when nothing is surcharged at the cursor; else
 * a scan in from the cursor and a bisection (Godot's sample counts).
 */
export function clampDragToBudget(from: V, to: V, budgetInches: number, costFn: (p: V) => number): V {
  const seg = sub(to, from);
  const segLenPx = length(seg);
  if (segLenPx <= 0.0) return to;
  const budget = Math.max(0.0, budgetInches);
  const costAtCursor = costFn(to);
  if (costAtCursor <= budget + DRAG_CLAMP_EPSILON) return to;
  const dir = divS(seg, segLenPx);
  const pointAt = (inches: number): V => add(from, mulS(dir, inchesToPx(inches)));
  const requested = pxToInches(segLenPx);
  if (costAtCursor <= requested + DRAG_CLAMP_EPSILON) return pointAt(budget);
  const affordable = (inches: number): boolean => costFn(pointAt(inches)) <= budget + DRAG_CLAMP_EPSILON;
  const step = Math.min(requested, budget) / DRAG_CLAMP_SCAN_SAMPLES;
  let lo = 0.0;
  let hi = step;
  for (let i = DRAG_CLAMP_SCAN_SAMPLES; i > 0; i--) {
    const d = step * i;
    if (affordable(d)) {
      lo = d;
      hi = d + step;
      break;
    }
  }
  for (let i = 0; i < DRAG_CLAMP_REFINE_STEPS; i++) {
    const mid = (lo + hi) * 0.5;
    if (affordable(mid)) lo = mid;
    else hi = mid;
  }
  return pointAt(lo);
}

/**
 * MovementController._leg_cost_inches: one straight leg's length (inches), plus
 * (terrainAware) the terrain penalty MovementPhase charges for it
 * (_get_movement_terrain_penalty, the function that validates the drop).
 */
export function legCostInches(ctx: EngineContext, state: State, unitId: string, from: V, to: V, terrainAware = true): number {
  let cost = pxToInches(dist(from, to));
  if (terrainAware) cost += movementTerrainPenaltyMp(ctx, state, from, to, unitId, false);
  return cost;
}

function appendRun(runs: DragRun[], from: V, to: V, slot: ColorSlot): void {
  if (dist(from, to) < DRAG_RULER_MIN_RUN_PX) return;
  runs.push({ from, to, color_slot: slot, distance_inches: pxToInches(dist(from, to)) });
}

function legBandEdge(a: V, b: V, budgetLeft: number, legTotal: number, legCost: (p: V) => number): V {
  if (budgetLeft <= 0.0) return a;
  if (legTotal <= budgetLeft + MOVEMENT_CAP_EPSILON) return b;
  return clampDragToBudget(a, b, budgetLeft, legCost);
}

/**
 * MovementController._split_path_by_budget: a drag path ([pickup, waypoint...,
 * cursor], px) as budget-coloured runs. A point's colour is the movement spent
 * to reach it (plus `usedBeforeIn`): within budget.move green, within move +
 * advance yellow, beyond red. `legCost(a, b)` costs one leg (legCostInches with
 * or without terrain).
 */
export function splitPathByBudget(points: readonly V[], usedBeforeIn: number, budget: DragBudget, legCost: (a: V, b: V) => number): DragRun[] {
  const runs: DragRun[] = [];
  const greenEnd = Number(budget.move ?? 0) - usedBeforeIn;
  const yellowEnd = greenEnd + Number(budget.advance ?? 0);
  let spent = 0.0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (dist(a, b) < DRAG_RULER_MIN_RUN_PX) continue;
    const cost = (p: V): number => legCost(a, p);
    const legTotal = cost(b);
    const greenTo = legBandEdge(a, b, greenEnd - spent, legTotal, cost);
    const yellowTo = legBandEdge(a, b, yellowEnd - spent, legTotal, cost);
    appendRun(runs, a, greenTo, 'CONFIRMED_GREEN');
    appendRun(runs, greenTo, yellowTo, 'MARGINAL_YELLOW');
    appendRun(runs, yellowTo, b, 'INVALID_RED');
    spent += legTotal;
  }
  return runs;
}

/**
 * MovementController.compute_drag_segments (T03 what-if ruler): the
 * budget-coloured runs of a straight drag from -> to, as if the unit started a
 * fresh move there (nothing spent, open ground: no terrain). [] for an unknown unit.
 */
export function computeDragSegments(ctx: EngineContext, state: State, unitId: string, from: V, to: V): DragRun[] {
  const budget = dragBudgetForUnit(ctx, state, unitId);
  if (budget === null) return [];
  return splitPathByBudget([from, to], 0.0, budget, (a, b) => legCostInches(ctx, state, unitId, a, b, false));
}

/**
 * MovementController._get_model_accumulated_distance: the inches a model of the
 * moving unit has already spent this move (active move model_distances, key
 * "<source unit>:<model id>"; attached characters use their own unit id).
 */
export function modelMoveSpent(state: State, unitId: string, modelId: string, sourceUnitId = ''): number {
  if (unitId === '' || modelId === '') return 0.0;
  const md = moveDataOf(state, unitId);
  const key = `${sourceUnitId !== '' ? sourceUnitId : unitId}:${modelId}`;
  return Number(((md.model_distances ?? {}) as Dict)[key] ?? 0.0);
}

/**
 * MovementController._get_effective_move_cap with the cap synced from the
 * phase (_sync_move_cap_from_phase): the active move's move_cap_inches, minus
 * the pivot cost once it is paid (pivot_cost_applied). null when the unit has
 * no active move. `lead`: for the models of a leader, which have their own M
 * (03.01.01; GODOT DEFECT MIXED-MOVE: the unit's).
 */
export function effectiveMoveCap(state: State, unitId: string, lead?: { readonly ctx: EngineContext; readonly sourceUnitId: string }): number | null {
  const md = moveDataOf(state, unitId);
  if (isEmpty(md)) return null;
  const own = lead && lead.sourceUnitId !== '' && !md.is_reactive_move && String(md.mode) !== 'SURGE' && !godotDefect(lead.ctx, 'MIXED-MOVE')
    ? ownMoveDifference({ ctx: lead.ctx, state }, unitOf(state, unitId), unitOf(state, lead.sourceUnitId)) : 0;
  const cap = Number(md.move_cap_inches ?? 0) + own;
  return md.pivot_cost_applied ? cap - Number(md.pivot_value ?? 0) : cap;
}

/**
 * The controller's drag in progress: `pickup` = where THIS drag picked the
 * model up (its last staged destination, else its position: drag_start_pos),
 * `waypoints` = the T03 waypoints dropped during this drag (drag_waypoints),
 * not earlier staged moves (those are already in the active move's
 * model_distances, which every query reads).
 */
export interface DragPath {
  pickup: V;
  waypoints?: readonly V[];
}

/** MovementController._move_cost_inches: the legs through the waypoints, then the leg to `dest` (terrain-aware). */
export function moveCost(ctx: EngineContext, state: State, unitId: string, drag: DragPath, dest: V): number {
  let total = 0.0;
  let prev = drag.pickup;
  for (const wp of drag.waypoints ?? []) {
    total += legCostInches(ctx, state, unitId, prev, wp);
    prev = wp;
  }
  return total + legCostInches(ctx, state, unitId, prev, dest);
}

/**
 * MovementController._clamp_move_to_budget: the cursor clamped to what the
 * model can still reach on its last leg (distance + terrain only; overlap /
 * board edge stay the caller's). The cursor unchanged when the unit has no active move.
 */
export function clampMoveToBudget(ctx: EngineContext, state: State, unitId: string, modelId: string, drag: DragPath, cursor: V, sourceUnitId = ''): V {
  const cap = effectiveMoveCap(state, unitId, { ctx, sourceUnitId });
  if (cap === null) return cursor;
  const wps = drag.waypoints ?? [];
  const legStart = wps.length > 0 ? wps[wps.length - 1] : drag.pickup;
  let wpCost = 0.0;
  let prev = drag.pickup;
  for (const wp of wps) {
    wpCost += legCostInches(ctx, state, unitId, prev, wp);
    prev = wp;
  }
  const left = cap - modelMoveSpent(state, unitId, modelId, sourceUnitId) - wpCost;
  return clampDragToBudget(legStart, cursor, left, (p) => legCostInches(ctx, state, unitId, legStart, p));
}

/**
 * MovementController._compute_move_rejection: why staging `modelId` of the
 * moving unit at `dest` is illegal ("" = legal): over the move cap (the whole
 * path through the waypoints), off the board, or overlapping a wall the unit
 * cannot cross / another model. Godot's strings.
 */
export function moveRejection(ctx: EngineContext, state: State, unitId: string, modelId: string, drag: DragPath, dest: V, sourceUnitId = ''): string {
  const owner = sourceUnitId !== '' ? sourceUnitId : unitId;
  const model = (((unitOf(state, owner).models ?? []) as Dict[]).find((m) => String(m.id ?? '') === modelId) ?? {}) as Dict;
  const total = modelMoveSpent(state, unitId, modelId, sourceUnitId) + moveCost(ctx, state, unitId, drag, dest);
  const cap = effectiveMoveCap(state, unitId, { ctx, sourceUnitId }) ?? 0.0;
  if (total > cap + MOVEMENT_CAP_EPSILON) return `Movement exceeds ${cap.toFixed(1)}" cap (would be ${total.toFixed(1)}")`;
  if (!isEmpty(model) && positionOutsideBoardBounds(state, dest, model)) return 'Cannot place model beyond the board edge';
  if (!isEmpty(model)) {
    const keywords = terrainRuleKeywords(state, unitId, moveDataOf(state, unitId));
    const test = { ...model, position: { x: dest.x, y: dest.y } };
    const overlapsModel = positionOverlapsOtherModels(ctx, state, owner, modelId, dest, test);
    const overlapsWall = overlapsWallAt(ctx, state, test, dest, keywords);
    if (overlapsModel || overlapsWall) {
      if (overlapsWall) return "Cannot place model overlapping a wall this unit can't cross";
      return 'Cannot place model overlapping another model';
    }
  }
  return '';
}

export interface CoherencyLine {
  model_id: string;
  world_pos: V;
  distance_inches: number;
  in_coherency: boolean;
}

/**
 * MovementController._update_coherency_preview (P3-116): from the dragged
 * model's ghost at `ghostPos` to every other alive model of the unit (at its
 * staged destination when it has one): distance, within 2", and the verdict of
 * the edition's coherency check (03.03) on the unit with the ghost dropped
 * there. null for a single-model unit (no preview).
 */
export function coherencyPreview(state: State, unitId: string, modelId: string, ghostPos: V): { lines: CoherencyLine[]; coherent: boolean; status: string } | null {
  const unit = unitOf(state, unitId);
  const alive = ((unit.models ?? []) as Dict[]).filter((m) => m.alive !== false);
  if (alive.length <= 1) return null;
  const dragged = alive.find((m) => String(m.id ?? '') === modelId);
  if (dragged === undefined) return null;
  const staged = new Map<string, Dict>();
  for (const sm of (moveDataOf(state, unitId).staged_moves ?? []) as Dict[]) staged.set(String(sm.model_id ?? ''), sm.dest);
  const ghost: Dict = { ...dragged, position: { x: ghostPos.x, y: ghostPos.y } };
  const others: Dict[] = [];
  for (const m of alive) {
    const id = String(m.id ?? '');
    if (id === modelId) continue;
    let pos: Dict | null = null;
    if (staged.has(id)) pos = staged.get(id) as Dict;
    else if (m.position !== null && m.position !== undefined) pos = m.position as Dict;
    if (pos === null) continue;
    others.push({ ...m, position: { x: Number(pos.x ?? 0), y: Number(pos.y ?? 0) } });
  }
  const lines: CoherencyLine[] = others.map((o) => ({
    model_id: String(o.id ?? ''),
    world_pos: vec(Number(o.position.x), Number(o.position.y)),
    distance_inches: modelToModelDistanceInches(geomModel(ghost), geomModel(o)),
    in_coherency: isWithinCoherency(geomModel(ghost), geomModel(o)),
  }));
  const res = checkUnitCoherency([...others, ghost], oneGroup(state));
  const coherent = !res.offenders.includes(String(ghost.id ?? '__ghost__'));
  return { lines, coherent, status: coherent ? 'Coherent' : 'Out of coherency' };
}

export interface ModelMoveView {
  model_id: string;
  source_unit_id: string;
  spent_inches: number;
  remaining_inches: number | null;
}

/**
 * The unit panel's movement numbers (MovementController._update_movement_display):
 * the active move's mode / lock / cap / advance roll / drag budget and, per
 * model of the moving unit (bodyguard + attached characters), the inches spent
 * and left. Not moving: mode null, the budget a NORMAL move would have.
 */
export function unitMovePreview(ctx: EngineContext, state: State, unitId: string): {
  unit_id: string;
  mode: string | null;
  mode_locked: boolean;
  cap_inches: number | null;
  advance_roll: number;
  pivot_value: number;
  pivot_cost_applied: boolean;
  took_to_skies: boolean;
  budget: DragBudget | null;
  models: ModelMoveView[];
} | null {
  const unit = unitOf(state, unitId);
  if (isEmpty(unit)) return null;
  const md = moveDataOf(state, unitId);
  const moving = !isEmpty(md);
  const cap = effectiveMoveCap(state, unitId);
  const ids = [unitId, ...(((unit.attachment_data ?? {}).attached_characters ?? []) as unknown[]).map(String)];
  const models: ModelMoveView[] = [];
  for (const uid of ids) {
    for (const m of (unitOf(state, uid).models ?? []) as Dict[]) {
      if (m.alive === false) continue;
      const mid = String(m.id ?? '');
      const spent = moving ? modelMoveSpent(state, unitId, mid, uid === unitId ? '' : uid) : 0.0;
      models.push({ model_id: mid, source_unit_id: uid, spent_inches: spent, remaining_inches: cap === null ? null : cap - spent });
    }
  }
  return {
    unit_id: unitId,
    mode: moving ? String(md.mode ?? '') : null,
    mode_locked: !!md.mode_locked,
    cap_inches: cap,
    advance_roll: Number(md.advance_roll ?? 0),
    pivot_value: Number(md.pivot_value ?? 0),
    pivot_cost_applied: !!md.pivot_cost_applied,
    took_to_skies: !!md.took_to_skies,
    budget: dragBudgetForUnit(ctx, state, unitId),
    models,
  };
}

/** MovementController._format_drag_ruler_label. */
export function formatDragRulerLabel(inches: number, slot: ColorSlot, noPath: boolean): string {
  if (noPath) return '';
  let text = `${inches.toFixed(1)}"`;
  if (slot === 'MARGINAL_YELLOW') text += ' Advance';
  else if (slot === 'INVALID_RED') text += ' out of reach';
  return text;
}

/**
 * MovementController._refresh_drag_ruler: the ruler of a drag in progress —
 * [pickup, waypoints..., cursor] split by the unit's drag budget, terrain-aware,
 * counting what the model already spent plus a paid pivot; the total inches and
 * the label the ruler shows (its colour is the last run's slot).
 */
export function dragRuler(ctx: EngineContext, state: State, unitId: string, modelId: string, drag: DragPath, cursor: V, sourceUnitId = ''): { runs: DragRun[]; inches: number; slot: ColorSlot; label: string } {
  const md = moveDataOf(state, unitId);
  const pivot = md.pivot_cost_applied ? Number(md.pivot_value ?? 0) : 0;
  const usedBefore = modelMoveSpent(state, unitId, modelId, sourceUnitId) + pivot;
  const budget = dragBudgetForUnit(ctx, state, unitId);
  const points = [drag.pickup, ...(drag.waypoints ?? []), cursor];
  const runs = budget === null ? [] : splitPathByBudget(points, usedBefore, budget, (a, b) => legCostInches(ctx, state, unitId, a, b, true));
  const inches = usedBefore + moveCost(ctx, state, unitId, drag, cursor);
  const slot: ColorSlot = runs.length > 0 ? runs[runs.length - 1].color_slot : 'CONFIRMED_GREEN';
  return { runs, inches, slot, label: formatDragRulerLabel(inches, slot, runs.length === 0) };
}

// ── reserves / disembark / pivot (Phase 5: placement previews) ─────────────

export interface ExclusionBubble {
  /** centre, board px */
  center: V;
  /** the disc a placed model's CENTRE must stay out of: stand-off + both base radii, px */
  radius_px: number;
  kind: 'enemy' | 'omni_scramblers';
  unit_name?: string;
}

/** MovementPhase's 20.04 stand-off from enemy models for a reserves arrival (11e: more than 8"). */
export const REINFORCEMENT_ENEMY_STANDOFF_INCHES = 8.0;
/** DeploymentController.OMNI_SCRAMBLER_STANDOFF_INCHES. */
export const OMNI_SCRAMBLER_STANDOFF_INCHES = 12.0;

/**
 * DeploymentController._placement_exclusion_bubbles (reinforcement mode): for
 * a model of `baseMm` arriving for `unitId`'s owner (the placing player, also
 * under Rapid Ingress), one disc per enemy model (stand-off + both radii) and
 * per enemy Omni-scramblers model (12"). The same edge-to-edge tests
 * MovementPhase's placement validators run, as centre-distance discs.
 */
export function reinforcementExclusionBubbles(state: State, unitId: string, baseMm?: number): ExclusionBubble[] {
  const unit = unitOf(state, unitId);
  const player = Number(unit.owner ?? state.meta?.active_player ?? 0);
  const mm = baseMm ?? Number(((unit.models ?? []) as Dict[])[0]?.base_mm ?? 32);
  const myR = mm / 2.0 / 25.4;
  const out: ExclusionBubble[] = [];
  for (const e of enemyModelPositions(state, player)) {
    out.push({ center: vec(e.x, e.y), radius_px: (REINFORCEMENT_ENEMY_STANDOFF_INCHES + myR + e.base_mm / 2.0 / 25.4) * 40.0, kind: 'enemy' });
  }
  for (const o of omniScramblerPositions(state, player)) {
    out.push({ center: vec(o.x, o.y), radius_px: (OMNI_SCRAMBLER_STANDOFF_INCHES + myR + o.base_mm / 2.0 / 25.4) * 40.0, kind: 'omni_scramblers', unit_name: o.unit_name });
  }
  return out;
}

/**
 * The placement the phase would accept for a reserves arrival: MovementPhase's
 * own validator (PLACE_REINFORCEMENT, or PLACE_RAPID_INGRESS_REINFORCEMENT while
 * this unit is the selected Rapid Ingress unit) on `positions` (px dicts, null
 * = not placed yet) — Godot's errors, per model ("Model i: …"), coherency included.
 */
export function reinforcementPlacementPreview(ctx: EngineContext, state: State, unitId: string, positions: ReadonlyArray<{ x: number; y: number } | null>, opts: { rotations?: readonly (number | null)[]; placementType?: string } = {}): { valid: boolean; errors: string[]; action: Dict } {
  const ri = String((state.phase_state?.movement ?? {})._rapid_ingress_unit_id ?? '') === unitId;
  const action: Dict = { type: ri ? 'PLACE_RAPID_INGRESS_REINFORCEMENT' : 'PLACE_REINFORCEMENT', unit_id: unitId, model_positions: positions.map((p) => (p === null ? null : { x: p.x, y: p.y })) };
  if (ri) action.player = Number(state.phase_state.movement._rapid_ingress_player);
  else action.player = Number(state.meta?.active_player ?? 0);
  if (opts.rotations) action.model_rotations = [...opts.rotations];
  if (opts.placementType) action.placement_type = opts.placementType;
  const h = ctx.registry.get(Number(state.meta?.phase));
  if (h === undefined) return { valid: false, errors: ['No phase handler'], action };
  const v = h.validate(ctx, state, action as never);
  return { valid: !!v.valid, errors: [...(v.errors ?? [])].map(String), action };
}

/**
 * Disembarking `unitId` from its transport: whether it may (MovementPhase
 * DISEMBARK_UNIT validation: canDisembark) and, with `payload` (the
 * CONFIRM_DISEMBARK payload: positions [+ group positions]), whether that set-up
 * is accepted — Godot's errors.
 */
export function disembarkPreview(ctx: EngineContext, state: State, unitId: string, payload?: Dict): { can_disembark: boolean; valid: boolean; errors: string[] } {
  const h = ctx.registry.get(Number(state.meta?.phase));
  if (h === undefined) return { can_disembark: false, valid: false, errors: ['No phase handler'] };
  const player = Number(state.meta?.active_player ?? 0);
  const can = h.validate(ctx, state, { type: 'DISEMBARK_UNIT', actor_unit_id: unitId, player } as never);
  // No payload: only whether it may disembark (`valid` is about a set-up, so false).
  if (!can.valid || payload === undefined) return { can_disembark: !!can.valid, valid: false, errors: [...(can.errors ?? [])].map(String) };
  const v = h.validate(ctx, state, { type: 'CONFIRM_DISEMBARK', actor_unit_id: unitId, player, payload } as never);
  return { can_disembark: true, valid: !!v.valid, errors: [...(v.errors ?? [])].map(String) };
}

/**
 * The pivot cost the unit's move pays (MovementController._check_and_apply_pivot_cost):
 * the active move's pivot_value (0 at 11e: pivoting is free), whether it is paid,
 * and what is left of the move after it.
 */
export function pivotCostPreview(state: State, unitId: string): { pivot_value: number; applied: boolean; cap_after_pivot: number | null } {
  const md = moveDataOf(state, unitId);
  const value = Number(md.pivot_value ?? 0);
  const cap = isEmpty(md) ? null : Number(md.move_cap_inches ?? 0) - value;
  return { pivot_value: value, applied: !!md.pivot_cost_applied, cap_after_pivot: cap };
}
