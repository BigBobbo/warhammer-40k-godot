// Per-model deployment (Godot DeploymentController.gd): the unit is set up a model at a time
// (formation_mode SINGLE) or a group of up to formation_size models per click (SPREAD: 2" apart,
// TIGHT: bases touching), into temp_positions / temp_rotations; nothing reaches the engine until
// Confirm (confirm() -> _complete_deployment), which sends ONE DEPLOY_UNIT carrying every model's
// position and rotation. Per-model undo (Ctrl+Z, undo_last_model) and Reset (reset_unit) only edit
// the draft. While placing, the coherency helpers (parity rows 46 / 49 / 50):
//   46. a dashed line from the ghost to the nearest placed model (GhostVisual._draw_coherency_line :176-213),
//   49. the edge-to-edge distance to that model, "%.1f\"", green within 2" (+ tolerance), else red
//       (DeploymentController._update_coherency_distance_display :1535-1608),
//   50. a faint 2" circle round every placed model, green / red (CoherencyCircleVisual.gd:47-77; colours from
//       DeploymentController._update_coherency_circles :1675-1743 and _update_coherency_circles_static :1745-1771).
// Godot has no one-click whole-unit placement, so the board offers none either: BoardUI.placeAt(x, y) (setup.ts
// formationPositions) stays as the programmatic whole-unit set-up tests and tools use.
// Pure: no DOM. The engine's own validator judges every model (DEPLOY_UNIT with that one position).

import { DISTANCE_TOLERANCE_INCHES, baseBounds, baseRadiusPx, modelDistance, shapeContains } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import { oneGroup } from '@w40k/engine/rules/coherency';
import { isPositionWithinDisembarkRange } from '@w40k/engine/rules/transports';
import type { Dict } from './flows.ts';
import { baseView } from './view.ts';
import { baseShape, esc } from './svg.ts';

export type DeployMode = 'SINGLE' | 'SPREAD' | 'TIGHT';
/** The mode a new placement starts in (Main._setup_formation_ui: Single pressed; reset_unit: "Match UI default"). */
export const DEFAULT_DEPLOY_MODE: DeployMode = 'SINGLE';
/** Main._setup_formation_ui: Single / Spread (2") / Tight. */
export const DEPLOY_MODES: ReadonlyArray<{ mode: DeployMode; label: string }> = [
  { mode: 'SINGLE', label: 'Single' },
  { mode: 'SPREAD', label: 'Spread (2")' },
  { mode: 'TIGHT', label: 'Tight' },
];
/** Reserves arrivals (Main._place_reinforcement_unit -> DeploymentController in reinforcement mode) set up model by model too. */
export const ARRIVAL_PER_MODEL = true;
/** DeploymentController.formation_size */
export const FORMATION_SIZE = 5;
/** GameConstants.coherency_distance_inches() */
export const COHERENCY_INCHES = 2;
/** _rotate_active_ghost: PI / 12 per Q / E press */
export const ROTATE_STEP = Math.PI / 12;
const PX = 40;

export interface V { x: number; y: number }

/** DeploymentController's placement session for one unit (temp_positions / temp_rotations / placement_order / model_idx). */
export interface DeployDraft {
  unitId: string;
  mode: DeployMode;
  positions: Array<V | null>;
  rotations: number[];
  /** MA-16 placement_order: undo takes the most recently placed model back */
  order: number[];
  /** the next model a SINGLE click places */
  modelIdx: number;
  /** formation_rotation (SPREAD / TIGHT) */
  formationRotation: number;
  /** _last_deploy_rotation: the next ghost starts at the last placed model's facing (null: the default facing) */
  lastRotation: number | null;
  /**
   * combined_models: the slot each position is for — the unit's own models, then (is_combined_deployment) its attached
   * CHARACTERs' (11e 24.10: an Attached unit is set up as one), each with its model type for the picker.
   */
  slots: DeploySlot[];
  /** MA-19 has_model_type_picker: more than one model type to place (a bodyguard + its leader) */
  picker: boolean;
  /** selected_model_type ('' = none: placement waits for a pick) */
  pickedType: string;
  /** a reserves arrival (is_reinforcement_mode; reinforcement_placement_type), null for deployment */
  arrival: { placementType?: string } | null;
  /**
   * a disembark (DisembarkController: one model per click, each wholly within the set-up range of the transport's hull,
   * clear of other models, out of Engagement Range unless a Combat Disembark), null otherwise
   */
  disembark?: { transportId: string; range: number; combat: boolean } | null;
}

export interface DeploySlot {
  unitId: string;
  modelIdx: number;
  /** model_type, or Godot's synthetic bg_<unit> / char_<unit> */
  type: string;
}

/** The model types of a draft, in slot order, with their labels (_combined_profiles). */
export function draftTypes(state: Dict, d: DeployDraft): Array<{ type: string; label: string; total: number; placed: number }> {
  const out: Array<{ type: string; label: string; total: number; placed: number }> = [];
  d.slots.forEach((sl, i) => {
    let t = out.find((x) => x.type === sl.type);
    if (!t) {
      const u = state.units?.[sl.unitId] ?? {};
      const prof = (u.meta?.model_profiles ?? {}) as Dict;
      const label = String(prof[sl.type]?.label ?? u.meta?.name ?? sl.unitId);
      t = { type: sl.type, label, total: 0, placed: 0 };
      out.push(t);
    }
    t.total++;
    if (d.positions[i] !== null) t.placed++;
  });
  return out;
}

/**
 * begin_deploy + setup_placement_models (DeploymentController.gd:257-477): every model unplaced; with attached
 * characters (formations declared) their models join the session after the unit's own. Two or more model types
 * open the picker and placement waits for a pick (MA-19; _try_auto_select_model_type finds no single type).
 */
export function newDeployDraft(state: Dict, unitId: string, mode: DeployMode = DEFAULT_DEPLOY_MODE): DeployDraft {
  const u = state.units?.[unitId] ?? {};
  const slots: DeploySlot[] = ((u.models ?? []) as Dict[]).map((m, i) => ({ unitId, modelIdx: i, type: String(m.model_type || `bg_${unitId}`) }));
  const chars = ((u.attachment_data?.attached_characters ?? []) as unknown[]).map(String).filter((c) => state.units?.[c]);
  const combined = chars.length > 0 && Boolean(state.meta?.formations_declared);
  if (combined) for (const c of chars) ((state.units[c].models ?? []) as Dict[]).forEach((_m, i) => slots.push({ unitId: c, modelIdx: i, type: `char_${c}` }));
  const n = slots.length;
  // setup_model_type_picker: MA-19 (combined) two or more slot types; MA-15 (the unit alone) more than one model_profiles
  // entry and more than one model_type among its models
  const profiles = Object.keys((u.meta?.model_profiles ?? {}) as Dict).length;
  const typed = new Set(((u.models ?? []) as Dict[]).map((m) => String(m.model_type ?? '')).filter((t) => t !== '')).size;
  const picker = combined ? new Set(slots.map((sl) => sl.type)).size > 1 : profiles > 1 && typed > 1;
  return { unitId, mode, positions: new Array<V | null>(n).fill(null), rotations: new Array<number>(n).fill(0), order: [], modelIdx: picker ? n : 0, formationRotation: 0, lastRotation: null, slots, picker, pickedType: '', arrival: null, disembark: null };
}

/**
 * Main._place_reinforcement_unit (Main.gd:3127-3200): a unit arriving from reserves, set up model by model —
 * setup_placement_models(unit, only_reserves_characters = true): its attached CHARACTERs still in reserves arrive with
 * it (no formations condition); the picker opens on the first model's type (preselect_first_model_type), so placement
 * is live at once. `placementType`: the DeepStrikePlacementDialog choice (P2-80).
 */
export function newArrivalDraft(state: Dict, unitId: string, placementType?: string): DeployDraft {
  const u = state.units?.[unitId] ?? {};
  const slots: DeploySlot[] = ((u.models ?? []) as Dict[]).map((m, i) => ({ unitId, modelIdx: i, type: String(m.model_type || `bg_${unitId}`) }));
  for (const c of ((u.attachment_data?.attached_characters ?? []) as unknown[]).map(String)) {
    const cu = state.units?.[c];
    if (!cu || Number(cu.status ?? 0) !== 7) continue; // UnitStatus.IN_RESERVES
    ((cu.models ?? []) as Dict[]).forEach((_m, i) => slots.push({ unitId: c, modelIdx: i, type: `char_${c}` }));
  }
  const n = slots.length;
  const picker = new Set(slots.map((sl) => sl.type)).size > 1;
  return { unitId, mode: 'SINGLE', positions: new Array<V | null>(n).fill(null), rotations: new Array<number>(n).fill(0), order: [], modelIdx: 0, formationRotation: 0, lastRotation: null, slots, picker, pickedType: picker ? slots[0].type : '', arrival: { placementType } };
}

/**
 * DisembarkController.begin_placement: the empty per-model draft of a disembarking unit (its alive models, one per
 * click). `combat`: a Combat Disembark (the transport is in Engagement Range), whose engagement rule the engine judges.
 */
export function newDisembarkDraft(state: Dict, unitId: string, rangeInches = 3): DeployDraft {
  const u = state.units?.[unitId] ?? {};
  const slots: DeploySlot[] = ((u.models ?? []) as Dict[]).map((m, i) => ({ m, i })).filter(({ m }) => m.alive !== false).map(({ m, i }) => ({ unitId, modelIdx: i, type: String(m.model_type || `bg_${unitId}`) }));
  const n = slots.length;
  const transportId = String(u.embarked_in ?? '');
  const combat = state.units?.[transportId]?.flags?.is_engaged === true;
  return { unitId, mode: 'SINGLE', positions: new Array<V | null>(n).fill(null), rotations: new Array<number>(n).fill(0), order: [], modelIdx: 0, formationRotation: 0, lastRotation: null, slots, picker: false, pickedType: '', arrival: null, disembark: { transportId, range: rangeInches, combat } };
}

/**
 * DisembarkController._validate_disembark_position for one model at `pos` (px): wholly within the range of the hull,
 * on the board, clear of every model on the table, out of Engagement Range of the enemy (not judged for a Combat
 * Disembark: the engine's CONFIRM_DISEMBARK check decides it). '' = legal.
 */
export function disembarkModelProblem(state: Dict, d: DeployDraft, idx: number, pos: V, rot: number): string {
  const dm = d.disembark;
  if (!dm) return '';
  const m = models(state, d)[idx] ?? {};
  const t = state.units?.[dm.transportId];
  if (!t) return 'Transport not found';
  const rr = isPositionWithinDisembarkRange(pos, m, t, dm.range);
  if (!rr.within_range) return `Model must be set up wholly within ${dm.range.toFixed(0)}" of transport (its base reaches ${Number(rr.farthest_inches ?? rr.distance_inches).toFixed(1)}" from the hull)`;
  const W = Number(state.board?.size?.width ?? 44) * PX;
  const H = Number(state.board?.size?.height ?? 60) * PX;
  const r = extentPx(m) / 2;
  if (pos.x - r < 0 || pos.y - r < 0 || pos.x + r > W || pos.y + r > H) return 'Cannot disembark beyond the board edge';
  const me = { ...m, position: pos, rotation: rot };
  const owner = Number(state.units?.[d.unitId]?.owner ?? 1);
  const inch = (q: Dict): Dict => ({ ...q, position: { x: Number(q.position.x) / PX, y: Number(q.position.y) / PX } });
  for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (uid === d.unitId) continue;
    const enemy = Number(u.owner ?? 0) !== owner;
    for (const om of (u.models ?? []) as Dict[]) {
      if (om.alive === false || !om.position) continue;
      if (placement.modelsOverlapPx(me, om)) return 'Cannot overlap with existing models';
      if (enemy && !dm.combat && modelDistance(inch(me) as never, inch(om) as never) <= 1 + DISTANCE_TOLERANCE_INCHES) return 'Cannot disembark within Engagement Range of enemy';
    }
  }
  return '';
}

/**
 * The arrival action for the slots' positions (Main._on_reinforcement_confirmed + _split_placement_positions): the
 * unit's model_positions / rotations (null = not placed), its characters' in character_model_positions / _rotations;
 * PLACE_RAPID_INGRESS_REINFORCEMENT while the unit is the Rapid Ingress pick (its player), else PLACE_REINFORCEMENT
 * (the active player), with placement_type when chosen — as @w40k/engine's reinforcementPlacementPreview builds it.
 */
export function arrivalAction(state: Dict, d: DeployDraft, positions: Array<V | null>, rotations: number[]): Dict {
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  const ri = String(mv._rapid_ingress_unit_id ?? '') === d.unitId;
  const own = ((state.units?.[d.unitId]?.models ?? []) as Dict[]).length;
  const model_positions: Array<V | null> = new Array<V | null>(own).fill(null);
  const model_rotations: number[] = new Array<number>(own).fill(0);
  const cp: Dict = {};
  const cr: Dict = {};
  d.slots.forEach((sl, i) => {
    const p = positions[i] ? { x: positions[i]!.x, y: positions[i]!.y } : null;
    if (sl.unitId === d.unitId) {
      model_positions[sl.modelIdx] = p;
      model_rotations[sl.modelIdx] = rotations[i] ?? 0;
      return;
    }
    const cn = ((state.units?.[sl.unitId]?.models ?? []) as Dict[]).length;
    cp[sl.unitId] ??= new Array(cn).fill(null);
    cr[sl.unitId] ??= new Array(cn).fill(0);
    cp[sl.unitId][sl.modelIdx] = p;
    cr[sl.unitId][sl.modelIdx] = rotations[i] ?? 0;
  });
  const a: Dict = { type: ri ? 'PLACE_RAPID_INGRESS_REINFORCEMENT' : 'PLACE_REINFORCEMENT', unit_id: d.unitId, model_positions, model_rotations, player: ri ? Number(mv._rapid_ingress_player) : Number(state.meta?.active_player ?? 0) };
  if (Object.keys(cp).length) {
    a.character_model_positions = cp;
    a.character_model_rotations = cr;
  }
  if (d.arrival?.placementType) a.placement_type = d.arrival.placementType;
  return a;
}

const models = (state: Dict, d: DeployDraft): Dict[] => d.slots.map((sl) => (state.units?.[sl.unitId]?.models ?? [])[sl.modelIdx] ?? {});

/** _on_model_type_selected: the first unplaced model of that type is next. */
export function pickType(d: DeployDraft, type: string): DeployDraft {
  const i = d.slots.findIndex((sl, k) => sl.type === type && d.positions[k] === null);
  if (i < 0) return d;
  return { ...d, pickedType: type, modelIdx: i };
}

/** _advance_model_type_placement: the next of the same type; else the one type left; else wait for a pick. */
function advanceType(d: DeployDraft): DeployDraft {
  const next = d.slots.findIndex((sl, k) => sl.type === d.pickedType && d.positions[k] === null);
  if (next >= 0) return { ...d, modelIdx: next };
  const left = [...new Set(d.slots.filter((_sl, k) => d.positions[k] === null).map((sl) => sl.type))];
  if (left.length === 0) return { ...d, modelIdx: d.positions.length };
  if (left.length === 1) return pickType({ ...d, pickedType: left[0] }, left[0]);
  return { ...d, pickedType: '', modelIdx: d.positions.length };
}

/** get_placed_count */
export function placedCount(d: DeployDraft): number {
  return d.positions.filter((p) => p !== null).length;
}

/** _get_unplaced_model_indices */
export function unplacedIndices(d: DeployDraft): number[] {
  const out: number[] = [];
  d.positions.forEach((p, i) => {
    if (p === null) out.push(i);
  });
  return out;
}

const polygonCentroid = (poly: V[]): V => {
  const s = poly.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return { x: s.x / poly.length, y: s.y / poly.length };
};

/** BoardState.get_default_facing_for_player: towards the enemy deployment zone's centroid (atan2(dir.x, -dir.y)). */
export function defaultFacing(state: Dict, player: number): number {
  const zone = (p: number): V[] => {
    const z = ((state.board?.deployment_zones ?? []) as Dict[]).find((q) => Number(q.player) === p);
    return ((z?.poly ?? []) as Dict[]).map((c) => ({ x: Number(c.x) * PX, y: Number(c.y) * PX }));
  };
  const own = zone(player);
  const enemy = zone(3 - player);
  if (own.length === 0 || enemy.length === 0) return 0;
  const a = polygonCentroid(own);
  const b = polygonCentroid(enemy);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  if (l * l < 0.0001) return 0;
  return Math.atan2(dx / l, -dy / l);
}

/** _initial_deploy_rotation_for: the last placed model's rotation, else the default enemy-facing. */
export function ghostRotation(state: Dict, d: DeployDraft): number {
  return d.lastRotation ?? defaultFacing(state, Number(state.units?.[d.unitId]?.owner ?? 1));
}

/** max(bounds.size.x, bounds.size.y) of Measurement.create_base_shape(md), px */
export const extentPx = (m: Dict): number => {
  const b = baseBounds(m as never);
  return Math.max(b.w, b.h) * PX;
};
const rotated = (p: V, r: number): V => ({ x: p.x * Math.cos(r) - p.y * Math.sin(r), y: p.x * Math.sin(r) + p.y * Math.cos(r) });

/** Rows of 5, centred per row, `gap` px between neighbouring bases (the shared body of calculate_spread / _tight_formation's round case). */
function rowsOfFive(anchor: V, extents: number[], gap: number, rotation: number): V[] {
  const n = extents.length;
  const cols = Math.min(5, n);
  const out: V[] = [];
  for (let i = 0; i < n; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const rowStart = row * cols;
    let x = 0;
    for (let c = 0; c < col; c++) x += extents[rowStart + c] / 2 + gap + extents[rowStart + c + 1] / 2;
    let y = 0;
    for (let r = 0; r < row; r++) {
      const above = r * cols + Math.min(col, cols - 1);
      const cur = (r + 1) * cols + Math.min(col, cols - 1);
      if (above < n && cur < n) y += extents[above] / 2 + gap + extents[cur] / 2;
      else y += extents[Math.min(above, n - 1)] / 2 + gap + extents[Math.min(cur, n - 1)] / 2;
    }
    const rowCount = Math.min(cols, n - rowStart);
    let width = 0;
    for (let c = 0; c < rowCount - 1; c++) width += extents[rowStart + c] / 2 + gap + extents[rowStart + c + 1] / 2;
    const p = rotated({ x: x - width / 2, y }, rotation);
    out.push({ x: anchor.x + p.x, y: anchor.y + p.y });
  }
  return out;
}

/** calculate_spread_formation (:2269-2345): 2" edge to edge between neighbours, rows of 5, each row centred on the anchor. */
export function spreadFormation(anchor: V, group: Dict[], rotation = 0): V[] {
  return rowsOfFive(anchor, group.map(extentPx), COHERENCY_INCHES * PX, rotation);
}

/**
 * calculate_tight_formation (:2347-2449): bases touching (1 px gap). Oval / rectangular bases (the FIRST model's type)
 * turn 90° and sit on a fixed grid of the first model's bounds + 1 px, the long axis north-south.
 */
export function tightFormation(anchor: V, group: Dict[], rotation = 0): { positions: V[]; rotations: number[] } {
  if (group.length === 0) return { positions: [], rotations: [] };
  const first = group[0];
  const type = String(first.base_type ?? 'circular');
  if (type === 'oval' || type === 'rectangular') {
    const b = baseBounds(first as never);
    const xs = b.h * PX + 1;
    const ys = b.w * PX + 1;
    const cols = Math.min(5, group.length);
    const positions = group.map((_m, i) => {
      const p = rotated({ x: ((i % cols) - cols / 2) * xs, y: Math.floor(i / cols) * ys }, rotation);
      return { x: anchor.x + p.x, y: anchor.y + p.y };
    });
    return { positions, rotations: group.map(() => Math.PI / 2 + rotation) };
  }
  return { positions: rowsOfFive(anchor, group.map(extentPx), 1, rotation), rotations: group.map(() => 0) };
}

/** What a click at `at` would place: the next model (SINGLE) or the next up-to-5 unplaced models in formation. */
export interface DeployStep {
  indices: number[];
  positions: V[];
  rotations: number[];
}

export function nextStep(state: Dict, d: DeployDraft, at: V): DeployStep {
  const ms = models(state, d);
  if (d.mode === 'SINGLE') {
    if (d.modelIdx >= d.positions.length || d.positions[d.modelIdx] !== null) return { indices: [], positions: [], rotations: [] };
    return { indices: [d.modelIdx], positions: [{ x: at.x, y: at.y }], rotations: [ghostRotation(state, d)] };
  }
  const indices = unplacedIndices(d).slice(0, FORMATION_SIZE);
  const group = indices.map((i) => ms[i]);
  if (d.mode === 'TIGHT') {
    const t = tightFormation(at, group, d.formationRotation);
    return { indices, ...t };
  }
  return { indices, positions: spreadFormation(at, group, d.formationRotation), rotations: indices.map(() => 0) };
}

export interface StepVerdict {
  valid: boolean;
  reason: string;
  /** per model of the step: legal */
  each: boolean[];
}

/**
 * try_place_at / try_place_formation_at's checks, per model of the step: the engine's DEPLOY_UNIT validator with that
 * one position (wholly within the zone, or the Infiltrators rules; no overlap with deployed models; walls; on the
 * board), then no overlap with the draft's placed models or the step's other models (_overlaps_with_existing_models_shape).
 */
export function judgeStep(validate: (a: Dict) => { valid: boolean; reason: string }, state: Dict, d: DeployDraft, step: DeployStep): StepVerdict {
  const ms = models(state, d);
  const each: boolean[] = [];
  let reason = '';
  const placed: Dict[] = [];
  d.positions.forEach((p, i) => {
    // a lifted model (repositioning) is not in its own way: _would_overlap_excluding_self
    if (p !== null && !step.indices.includes(i)) placed.push({ ...ms[i], position: p, rotation: d.rotations[i] });
  });
  step.indices.forEach((idx, k) => {
    const pos = step.positions[k];
    const rot = step.rotations[k] ?? 0;
    if (d.disembark) {
      const why = disembarkModelProblem(state, d, idx, pos, rot);
      let ok = why === '';
      if (!ok && reason === '') reason = why;
      const me = { ...ms[idx], position: pos, rotation: rot };
      if (ok && (placed.some((o) => placement.modelsOverlapPx(me, o)) || step.indices.some((j, q) => q < k && placement.modelsOverlapPx(me, { ...ms[j], position: step.positions[q], rotation: step.rotations[q] ?? 0 })))) {
        ok = false;
        if (reason === '') reason = 'Cannot overlap with existing models';
      }
      each.push(ok);
      return;
    }
    if (d.arrival) {
      // MovementPhase's own validator (PLACE_REINFORCEMENT / Rapid Ingress) on this one model: the stand-off, the 6" edge
      // band, overlaps, walls, the board (_validate_reinforcement_position)
      const one: Array<V | null> = d.positions.map(() => null);
      one[idx] = pos;
      const rots = d.positions.map(() => 0);
      rots[idx] = rot;
      // a per-model check (engine isPerModelCheck): judged by the per-model rules, not by "every model must be set up"
      const v = validate({ ...arrivalAction(state, d, one, rots), per_model_check: true });
      let ok = v.valid;
      if (!ok && reason === '') reason = v.reason;
      const me = { ...ms[idx], position: pos, rotation: rot };
      if (ok && (placed.some((o) => placement.modelsOverlapPx(me, o)) || step.indices.some((j, q) => q < k && placement.modelsOverlapPx(me, { ...ms[j], position: step.positions[q], rotation: step.rotations[q] ?? 0 })))) {
        ok = false;
        if (reason === '') reason = 'Cannot overlap with existing models';
      }
      each.push(ok);
      return;
    }
    // the slot's own unit judges it (an attached CHARACTER's model by the character's unit)
    const sl = d.slots[idx];
    const n = ((state.units?.[sl.unitId]?.models ?? []) as Dict[]).length;
    const model_positions: Array<V | null> = new Array<V | null>(n).fill(null);
    const model_rotations = new Array<number>(n).fill(0);
    model_positions[sl.modelIdx] = pos;
    model_rotations[sl.modelIdx] = rot;
    const v = validate({ type: 'DEPLOY_UNIT', unit_id: sl.unitId, model_positions, model_rotations });
    let ok = v.valid;
    if (!ok && reason === '') reason = v.reason;
    const me = { ...ms[idx], position: pos, rotation: rot };
    if (ok && (placed.some((o) => placement.modelsOverlapPx(me, o)) || step.indices.some((j, q) => q < k && placement.modelsOverlapPx(me, { ...ms[j], position: step.positions[q], rotation: step.rotations[q] ?? 0 })))) {
      ok = false;
      if (reason === '') reason = 'Cannot overlap with existing models';
    }
    each.push(ok);
  });
  return { valid: step.indices.length > 0 && each.every(Boolean), reason, each };
}

/** Place the step's models (try_place_at / try_place_formation_at after their checks pass). */
export function placeStep(d: DeployDraft, step: DeployStep): DeployDraft {
  const positions = d.positions.slice();
  const rotations = d.rotations.slice();
  const order = d.order.slice();
  step.indices.forEach((i, k) => {
    positions[i] = { x: step.positions[k].x, y: step.positions[k].y };
    rotations[i] = step.rotations[k] ?? 0;
    order.push(i);
  });
  const next = { ...d, positions, rotations, order };
  if (d.mode === 'SINGLE') {
    next.lastRotation = step.rotations[0] ?? d.lastRotation;
    if (d.picker) return advanceType(next);
    next.modelIdx = d.modelIdx + 1;
  } else {
    const rest = unplacedIndices(next);
    next.modelIdx = rest.length ? rest[0] : positions.length;
  }
  return next;
}

/** undo_last_model: the most recently placed model comes back off the board and is the next to place. */
export function undoLast(d: DeployDraft): DeployDraft | null {
  let last = d.order.length ? d.order[d.order.length - 1] : -1;
  if (last < 0) for (let i = d.positions.length - 1; i >= 0 && last < 0; i--) if (d.positions[i] !== null) last = i;
  if (last < 0) return null;
  const positions = d.positions.slice();
  const rotations = d.rotations.slice();
  positions[last] = null;
  rotations[last] = 0;
  // MA-15/MA-19: the undone model's type is the picked one again
  return { ...d, positions, rotations, order: d.order.filter((i, k) => !(i === last && k === d.order.lastIndexOf(last))), modelIdx: last, pickedType: d.picker ? d.slots[last].type : d.pickedType };
}

/** The draft with one model taken off (the lifted one, for the helpers). */
export function withoutModel(d: DeployDraft, index: number): DeployDraft {
  const positions = d.positions.slice();
  positions[index] = null;
  return { ...d, positions };
}

/** _get_deployed_model_at_position: the placed model of the draft whose base holds the point (-1: none). */
export function placedModelAt(state: Dict, d: DeployDraft, at: V): number {
  const ms = models(state, d);
  for (let i = 0; i < d.positions.length; i++) {
    const p = d.positions[i];
    if (p === null) continue;
    if (shapeContains(geom(ms[i], p, d.rotations[i]) as never, { x: at.x / PX, y: at.y / PX })) return i;
  }
  return -1;
}

/** The lifted model held at `at` (_update_model_repositioning): a one-model step, judged like a placement minus itself. */
export function liftStep(d: DeployDraft, index: number, at: V, rotation: number): DeployStep {
  void d;
  return { indices: [index], positions: [{ x: at.x, y: at.y }], rotations: [rotation] };
}

/** _end_model_repositioning, a legal drop: the model's new position and facing (the facing carries over to the next model). */
export function repositionModel(d: DeployDraft, index: number, at: V, rotation: number): DeployDraft {
  const positions = d.positions.slice();
  const rotations = d.rotations.slice();
  positions[index] = { x: at.x, y: at.y };
  rotations[index] = rotation;
  return { ...d, positions, rotations, lastRotation: rotation };
}

/** set_formation_mode: the rotation resets; back in SINGLE, a stale model_idx moves to the first unplaced model. */
export function withMode(d: DeployDraft, mode: DeployMode): DeployDraft {
  const next = { ...d, mode, formationRotation: 0 };
  if (mode === 'SINGLE' && (d.modelIdx >= d.positions.length || d.positions[d.modelIdx] !== null)) {
    const rest = unplacedIndices(d);
    next.modelIdx = rest.length ? rest[0] : d.positions.length;
  }
  return next;
}

/** _rotate_active_ghost: SINGLE turns the ghost (it carries over as the next model's facing), SPREAD / TIGHT the formation. */
export function rotateGhost(state: Dict, d: DeployDraft, angle: number): DeployDraft {
  if (d.mode === 'SINGLE') return { ...d, lastRotation: ghostRotation(state, d) + angle };
  return { ...d, formationRotation: d.formationRotation + angle };
}

export interface CoherencyStatus {
  placed: number;
  total: number;
  incoherent: number[];
  /** 11e 9" envelope broken */
  spread: boolean;
  /** a model with no mate within 2" */
  isolation: boolean;
}

const geom = (m: Dict, p: V, r: number): Dict => placement.geomModel(m, p, r) as unknown as Dict;
const inches = (a: Dict, b: Dict): number => modelDistance(a as never, b as never);

/** _compute_coherency_status (:1860-1920): AttackSequence.check_unit_coherency over the placed models (11e 03.03). */
export function coherencyStatus(state: Dict, d: DeployDraft): CoherencyStatus {
  const ms = models(state, d);
  const placed: number[] = [];
  d.positions.forEach((p, i) => {
    if (p !== null) placed.push(i);
  });
  const st: CoherencyStatus = { placed: placed.length, total: d.positions.length, incoherent: [], spread: false, isolation: false };
  if (placed.length < 2) return st;
  const synth = placed.map((i) => ({ ...ms[i], position: d.positions[i], rotation: d.rotations[i], alive: true, id: `coh_${i}` }));
  const r = placement.checkUnitCoherency(synth, oneGroup(state));
  for (const o of r.offenders) {
    const m = /^coh_(\d+)$/.exec(o);
    if (m) st.incoherent.push(Number(m[1]));
  }
  if (!r.coherent) {
    const g = synth.map((m) => geom(m, m.position as V, m.rotation));
    for (let a = 0; a < g.length; a++) {
      let near = 0;
      for (let b = 0; b < g.length; b++) {
        if (a === b) continue;
        const dd = inches(g[a], g[b]);
        if (dd <= COHERENCY_INCHES) near++;
        if (dd > 9) st.spread = true;
      }
      if (near < 1) st.isolation = true;
    }
  }
  return st;
}

/** _is_unit_coherent: enforced only once every model is down (a lone model is always coherent). */
export function draftCoherent(st: CoherencyStatus): boolean {
  if (st.placed <= 1 || st.placed < st.total) return true;
  return st.incoherent.length === 0;
}

/** _coherency_failure_message (:1922-1932) */
export function coherencyFailureMessage(st: CoherencyStatus): string {
  let msg = `Cannot deploy: ${st.incoherent.length} model(s) out of coherency. Every model must be within 2" of at least one other model in the unit AND within 9" of every other model in the unit.`;
  if (st.spread) msg += ' Some models are more than 9" apart — pull the unit closer together.';
  else if (st.isolation) msg += ' Some models are more than 2" from their nearest mate.';
  return msg;
}

/** _check_coherency_warning (:1934-1951): the amber banner's text while placing ('' = none). */
export function coherencyWarning(st: CoherencyStatus): string {
  if (st.placed < 2 || st.incoherent.length === 0) return '';
  let msg = `Coherency warning: ${st.incoherent.length} model(s) out of coherency`;
  if (st.spread) msg += ' — some are >9" from another model in the unit';
  else if (st.isolation) msg += ' — some are >2" from any mate';
  return msg;
}

/** _complete_deployment: one DEPLOY_UNIT with every model's position and rotation. */
export function draftAction(d: DeployDraft, state?: Dict): Dict {
  if (d.arrival && state) return arrivalAction(state, d, d.positions, d.rotations);
  const own = d.slots.map((sl, i) => (sl.unitId === d.unitId ? i : -1)).filter((i) => i >= 0);
  const model_positions = own.map((i) => (d.positions[i] ? { x: d.positions[i]!.x, y: d.positions[i]!.y } : null));
  const model_rotations = own.map((i) => d.rotations[i]);
  if (own.length === d.slots.length) return { type: 'DEPLOY_UNIT', unit_id: d.unitId, model_positions, model_rotations };
  // P2-43: the bodyguard and its characters in ONE atomic COMPOSITE_DEPLOY (combined_char_data: x, y, rotation, model_idx)
  const combined_char_data: Dict = {};
  d.slots.forEach((sl, i) => {
    if (sl.unitId === d.unitId) return;
    const p = d.positions[i];
    (combined_char_data[sl.unitId] ??= []).push({ x: p?.x ?? 0, y: p?.y ?? 0, rotation: d.rotations[i], model_idx: sl.modelIdx });
  });
  return { type: 'COMPOSITE_DEPLOY', unit_id: d.unitId, model_positions, model_rotations, phase: 1, combined_char_data };
}

const inCoherency = (inch: number): boolean => inch <= COHERENCY_INCHES + DISTANCE_TOLERANCE_INCHES;

/** The single ghost's nearest placed model, edge to edge (_update_coherency_distance_display); null before the first model is down. */
export function nearestPlaced(state: Dict, d: DeployDraft, ghost: { index: number; pos: V; rotation: number }): { index: number; pos: V; inches: number } | null {
  const ms = models(state, d);
  const g = geom(ms[ghost.index] ?? {}, ghost.pos, ghost.rotation);
  let best: { index: number; pos: V; inches: number } | null = null;
  d.positions.forEach((p, i) => {
    if (p === null) return;
    const dd = inches(g, geom(ms[i], p, d.rotations[i]));
    if (best === null || dd < best.inches) best = { index: i, pos: p, inches: dd };
  });
  return best;
}

/** _update_coherency_circles (ghost up: green when the ghost is within 2" of that model) / _static (none: the unit's own status). */
export function circleStates(state: Dict, d: DeployDraft, ghost: { index: number; pos: V; rotation: number } | null): Array<{ index: number; inRange: boolean }> {
  const ms = models(state, d);
  const out: Array<{ index: number; inRange: boolean }> = [];
  if (ghost) {
    const g = geom(ms[ghost.index] ?? {}, ghost.pos, ghost.rotation);
    d.positions.forEach((p, i) => {
      if (p !== null) out.push({ index: i, inRange: inCoherency(inches(g, geom(ms[i], p, d.rotations[i]))) });
    });
    return out;
  }
  const st = coherencyStatus(state, d);
  d.positions.forEach((p, i) => {
    if (p !== null) out.push({ index: i, inRange: st.placed <= 1 || !st.incoherent.includes(i) });
  });
  return out;
}

// ------------------------------------------------------------------ svg

/** UIConstants.CONFIRMED_GREEN / INVALID_RED (CoherencyCircleVisual) */
const CIRCLE_GREEN = 'rgb(51,217,77)';
const CIRCLE_RED = 'rgb(230,51,51)';
/** GhostVisual._draw_coherency_line / the distance label: Color(0.2, 0.9, 0.2) / Color(0.9, 0.2, 0.2) */
const LINE_GREEN = 'rgb(51,230,51)';
const LINE_RED = 'rgb(230,51,51)';
const r2 = (v: number): string => String(Math.round(v * 100) / 100);

/**
 * CoherencyCircleVisual._draw: base radius + 2", fill alpha 0.08, dashed outline (8 px dash, 6 px gap, 1.5 px) at alpha
 * 0.35, both pulsing 0.8 - 1.0 at sin(t * 1.5) (a 4.19 s period).
 */
export function coherencyCircleSvg(index: number, c: V, baseMm: number, inRange: boolean): string {
  const r = baseRadiusPx(baseMm) + COHERENCY_INCHES * PX;
  const col = inRange ? CIRCLE_GREEN : CIRCLE_RED;
  const pulse = '<animate attributeName="opacity" values="0.9;1;0.9;0.8;0.9" dur="4.19s" repeatCount="indefinite"/>';
  return `<g class="coherency-circle" data-index="${index}" data-in-range="${inRange}" data-r="${r2(r)}" transform="translate(${r2(c.x)} ${r2(c.y)})">${pulse}<circle r="${r2(r)}" fill="${col}" fill-opacity="0.08" stroke="${col}" stroke-opacity="0.35" stroke-width="1.5" stroke-dasharray="8 6"/></g>`;
}

/** GhostVisual._draw_coherency_line: ghost centre -> nearest model centre, dashes 6 / gap 4, 1.5 px, alpha 0.4. */
export function coherencyLineSvg(from: V, to: V, inch: number): string {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return '';
  const col = inch >= 0 && inCoherency(inch) ? LINE_GREEN : LINE_RED;
  return `<line class="coherency-line" data-in-range="${inCoherency(inch)}" x1="${r2(from.x)}" y1="${r2(from.y)}" x2="${r2(to.x)}" y2="${r2(to.y)}" stroke="${col}" stroke-opacity="0.4" stroke-width="1.5" stroke-dasharray="6 4"/>`;
}

/** The coherency distance label: "%.1f\"" 18 px at ghost + (20, -30), shadowed (0, 0, 0, 0.8) by 1 px. */
export function coherencyLabelSvg(ghost: V, inch: number): string {
  const col = inCoherency(inch) ? LINE_GREEN : LINE_RED;
  const t = `${inch.toFixed(1)}"`;
  const x = ghost.x + 20;
  const y = ghost.y - 30;
  return `<g class="coherency-distance" data-inches="${inch.toFixed(2)}" data-in-range="${inCoherency(inch)}"><text x="${r2(x + 1)}" y="${r2(y + 1)}" dominant-baseline="hanging" font-family="sans-serif" font-size="18" fill="#000" fill-opacity="0.8">${esc(t)}</text><text x="${r2(x)}" y="${r2(y)}" dominant-baseline="hanging" font-family="sans-serif" font-size="18" fill="${col}">${esc(t)}</text></g>`;
}

/**
 * The draft on the board: the placed models (preview tokens), their coherency circles, the ghost(s) of the next click
 * (green / red per model), and for a single ghost the line + distance to the nearest placed model.
 */
export function deployDraftSvg(state: Dict, d: DeployDraft, colour: string, step: DeployStep | null, verdict: StepVerdict | null, lifted = -1): string {
  const ms = models(state, d);
  const single = step && step.indices.length === 1 && (d.mode === 'SINGLE' || lifted >= 0) ? { index: step.indices[0], pos: step.positions[0], rotation: step.rotations[0] ?? 0 } : null;
  // while a model is lifted the helpers measure against the others only (_update_coherency_distance_display skips it; its circle hides)
  const others = lifted >= 0 ? withoutModel(d, lifted) : d;
  const circles = circleStates(state, others, single).map((c) => coherencyCircleSvg(c.index, d.positions[c.index] as V, Number(ms[c.index]?.base_mm ?? 32), c.inRange));
  const deg = (r: number): string => r2((r * 180) / Math.PI);
  // the lifted model's own token stays where it was, faded (modulate.a = 0.3)
  const placed = d.positions.map((p, i) => (p === null ? '' : `<g class="draft-model${i === lifted ? ' lifted' : ''}" data-index="${i}"${i === lifted ? ' opacity="0.3"' : ''} transform="translate(${r2(p.x)} ${r2(p.y)}) rotate(${deg(d.rotations[i])})">${baseShape(baseView(ms[i]), `fill="${colour}" fill-opacity="0.85" stroke="#fff" stroke-width="2"`)}</g>`));
  const ghosts: string[] = [];
  if (step) {
    step.indices.forEach((idx, k) => {
      const ok = verdict ? verdict.each[k] : null;
      const c = ok === false ? '#e01e1e' : ok === true ? '#1ea84a' : '#888';
      ghosts.push(`<g class="ghost-model" data-index="${idx}" data-placeable="${ok ?? ''}" transform="translate(${r2(step.positions[k].x)} ${r2(step.positions[k].y)}) rotate(${deg(step.rotations[k] ?? 0)})">${baseShape(baseView(ms[idx]), `fill="${c}" fill-opacity="0.45" stroke="${c}" stroke-width="3"`)}</g>`);
    });
  }
  let helper = '';
  if (step && verdict && !verdict.valid && verdict.reason) {
    // the refusal Godot toasts on the click (_show_toast), shown with the ghost as the board's placement ghost does
    const a = step.positions[0];
    const reason = verdict.reason.length > 90 ? `${verdict.reason.slice(0, 88)}…` : verdict.reason;
    helper += `<text class="ghost-reason" data-reason="${esc(verdict.reason)}" x="${r2(a.x)}" y="${r2(a.y - 60)}" font-family="sans-serif" font-size="26" font-weight="700" fill="#e01e1e" stroke="#fff" stroke-width="5" paint-order="stroke" text-anchor="middle">${esc(reason)}</text>`;
  }
  if (single) {
    const near = nearestPlaced(state, others, single);
    if (near) helper += coherencyLineSvg(single.pos, near.pos, near.inches) + coherencyLabelSvg(single.pos, near.inches);
  }
  return `<g class="coherency-circles">${circles.join('')}</g><g class="draft-models">${placed.join('')}</g><g class="draft-ghosts">${ghosts.join('')}</g>${helper}`;
}

// ------------------------------------------------------------------ exclusion-zone placement clamp
// DeploymentController._clamped_placement_position / _clamped_formation_anchor (:2953-3170) with PlacementClamp.gd:
// a reserves arrival / Infiltrators placement aimed inside a stand-off bubble is held on its boundary (when that spot
// is legal), so a set-up at exactly 8" does not mean hitting an invisible line by hand. Only ever moves a position the
// click would refuse, and only to one the validator accepts.

/** PlacementClamp.make_bubble: a disc the placed model's CENTRE must stay out of (stand-off + both base radii). */
export interface Bubble {
  center: V;
  radius_px: number;
}

/** EXCLUSION_CLAMP_MARGIN_INCHES */
export const CLAMP_MARGIN_PX = 0.05 * PX;
const CLAMP_SIDE_STEPS = [1, -1, 2, -2, 3, -3, 4, -4];
const CLAMP_BACK_STEPS = [1, 2];
const CLAMP_STEP_BASES = 1.05;
const CLAMP_MAX_TESTS = 12;
const ESCAPE_ITERATIONS = 16;

/** PlacementClamp.penetration_px: how deep `pos` is inside the deepest bubble (0 = clear). */
export function penetration(pos: V, bubbles: readonly Bubble[]): number {
  let worst = 0;
  for (const b of bubbles) {
    const pen = b.radius_px - Math.hypot(pos.x - b.center.x, pos.y - b.center.y);
    if (pen > worst) worst = pen;
  }
  return worst;
}

/** PlacementClamp.escape: push `pos` out of the deepest bubble, radially, until it clears all (or the iterations run out). */
export function escape(pos: V, bubbles: readonly Bubble[], margin = 0): V {
  let p = { x: pos.x, y: pos.y };
  for (let it = 0; it < ESCAPE_ITERATIONS; it++) {
    let wi = -1;
    let wp = 0;
    bubbles.forEach((b, j) => {
      const pen = b.radius_px + margin - Math.hypot(p.x - b.center.x, p.y - b.center.y);
      if (pen > wp) {
        wp = pen;
        wi = j;
      }
    });
    if (wi < 0) return p;
    const c = bubbles[wi].center;
    let dx = p.x - c.x;
    let dy = p.y - c.y;
    if (dx * dx + dy * dy < 0.000001) {
      dx = pos.x - c.x;
      dy = pos.y - c.y;
      if (dx * dx + dy * dy < 0.000001) {
        dx = 0;
        dy = -1; // Vector2.UP
      }
    }
    const l = Math.hypot(dx, dy);
    const r = bubbles[wi].radius_px + margin;
    p = { x: c.x + (dx / l) * r, y: c.y + (dy / l) * r };
  }
  return p;
}

/**
 * _clamped_placement_position: `pos` held outside the bubbles at the nearest legal spot — straight out, else stepped along
 * the ring / backed away (EXCLUSION_CLAMP_SIDE_STEPS / _BACK_STEPS, re-escaped, nearest first, at most 12 tests). `pos`
 * itself when it is already clear or nothing legal is reachable (the ghost then stays red under the pointer).
 */
export function clampedPosition(pos: V, bubbles: readonly Bubble[], extentPx: number, legal: (p: V) => boolean): V {
  if (bubbles.length === 0 || penetration(pos, bubbles) <= 0) return pos;
  const pushed = escape(pos, bubbles, CLAMP_MARGIN_PX);
  if (legal(pushed)) return pushed;
  const vx = pushed.x - pos.x;
  const vy = pushed.y - pos.y;
  const vl = Math.hypot(vx, vy);
  if (vl * vl < 0.000001) return pos;
  const out = { x: vx / vl, y: vy / vl };
  const along = { x: -out.y, y: out.x };
  const step = Math.max(extentPx * CLAMP_STEP_BASES, 12);
  const cands: V[] = [];
  for (const sd of CLAMP_SIDE_STEPS) cands.push({ x: pushed.x + along.x * sd * step, y: pushed.y + along.y * sd * step });
  for (const bk of CLAMP_BACK_STEPS) cands.push({ x: pushed.x + out.x * bk * step, y: pushed.y + out.y * bk * step });
  const escaped = cands.map((c) => escape(c, bubbles, CLAMP_MARGIN_PX));
  escaped.sort((a, b) => Math.hypot(a.x - pos.x, a.y - pos.y) - Math.hypot(b.x - pos.x, b.y - pos.y));
  let tests = 0;
  for (const c of escaped) {
    if (tests >= CLAMP_MAX_TESTS) break;
    tests++;
    if (legal(c)) return c;
  }
  return pos;
}

/**
 * _clamped_formation_anchor: shift a whole formation (a pure translation of its anchor) just far enough that every model
 * clears the bubbles; all-or-nothing — the anchor itself unless the shifted block is legal in full.
 */
export function clampedShift(positions: readonly V[], bubblesFor: (i: number) => readonly Bubble[], legalAll: (shifted: V[]) => boolean): V {
  let sx = 0;
  let sy = 0;
  for (let it = 0; it < ESCAPE_ITERATIONS; it++) {
    let wx = 0;
    let wy = 0;
    let wl = 0;
    positions.forEach((q, i) => {
      const bs = bubblesFor(i);
      if (bs.length === 0) return;
      const p = { x: q.x + sx, y: q.y + sy };
      if (penetration(p, bs) <= 0) return;
      const e = escape(p, bs, CLAMP_MARGIN_PX);
      const l = Math.hypot(e.x - p.x, e.y - p.y);
      if (l > wl) {
        wl = l;
        wx = e.x - p.x;
        wy = e.y - p.y;
      }
    });
    if (wl <= 0) break;
    sx += wx;
    sy += wy;
  }
  if (sx === 0 && sy === 0) return { x: 0, y: 0 };
  return legalAll(positions.map((q) => ({ x: q.x + sx, y: q.y + sy }))) ? { x: sx, y: sy } : { x: 0, y: 0 };
}

/** _placement_exclusion_bubbles for Infiltrators: one disc per enemy model, the 11e 8" (else 9") stand-off + both radii. */
export function infiltratorBubbles(state: Dict, player: number, baseMm: number, standoffInches: number): Bubble[] {
  const myR = baseMm / 2 / 25.4;
  const out: Bubble[] = [];
  for (const u of Object.values((state.units ?? {}) as Dict)) {
    if (Number((u as Dict).owner) === player) continue;
    for (const m of ((u as Dict).models ?? []) as Dict[]) {
      if (m.alive === false || !m.position) continue;
      out.push({ center: { x: Number(m.position.x), y: Number(m.position.y) }, radius_px: (standoffInches + myR + Number(m.base_mm ?? 32) / 2 / 25.4) * PX });
    }
  }
  return out;
}

/** GhostVisual._draw_clamp_tether: dashed line (7 / 5, 1.5 px) from the held ghost to the pointer, a 5 px ring at the pointer, the caption ("held at 8\""). */
export function clampTetherSvg(held: V, pointer: V, label: string): string {
  const l = Math.hypot(pointer.x - held.x, pointer.y - held.y);
  if (l < 2) return '';
  const col = 'rgb(255,166,51)'; // CLAMP_TETHER_COLOR (1.0, 0.65, 0.2, 0.85)
  const mid = { x: (held.x + pointer.x) / 2, y: (held.y + pointer.y) / 2 };
  const w = label.length * 7 + 8;
  return `<g class="clamp-tether" data-label="${esc(label)}"><animate attributeName="opacity" values="1;0.7;1" dur="0.4s" repeatCount="indefinite"/><line x1="${r2(held.x)}" y1="${r2(held.y)}" x2="${r2(pointer.x)}" y2="${r2(pointer.y)}" stroke="${col}" stroke-opacity="0.85" stroke-width="1.5" stroke-dasharray="7 5"/><circle cx="${r2(pointer.x)}" cy="${r2(pointer.y)}" r="5" fill="none" stroke="${col}" stroke-opacity="0.85" stroke-width="1.5"/>${label ? `<rect x="${r2(mid.x - w / 2)}" y="${r2(mid.y - 19)}" width="${w}" height="17" fill="#000" fill-opacity="0.55"/><text x="${r2(mid.x)}" y="${r2(mid.y - 6)}" font-family="sans-serif" font-size="13" fill="${col}" text-anchor="middle">${esc(label)}</text>` : ''}</g>`;
}

// ------------------------------------------------------------------ deployment progress (Main._setup_deployment_progress_indicator)

export interface DeploymentProgress {
  deployed: number;
  total: number;
  inReserves: number;
}

/**
 * GameState.get_deployment_progress(player): the player's units, less the embarked and attached ones (they go down with
 * their transport / bodyguard); a unit in reserves counts as deployed ("handled") and as in reserves.
 */
export function deploymentProgress(state: Dict, player: number): DeploymentProgress {
  let deployed = 0;
  let total = 0;
  let inReserves = 0;
  for (const u of Object.values((state.units ?? {}) as Dict) as Dict[]) {
    if (Number(u.owner) !== player) continue;
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if (u.attached_to !== null && u.attached_to !== undefined) continue;
    total++;
    const status = Number(u.status ?? 0);
    if (status === 7) {
      // UnitStatus.IN_RESERVES
      inReserves++;
      deployed++;
    } else if (status !== 0) deployed++; // not UNDEPLOYED
  }
  return { deployed, total, inReserves };
}

/**
 * Main._update_deployment_progress: "Player N (<role>): x/y units deployed[ (k in reserves)]" and a bar, per player.
 * Godot's labels hard-code "Player 1 (Defender)" / "Player 2 (Attacker)"; the web names each player's real role, as
 * Godot's own header does (.llm/web-deviations.md).
 */
export function deploymentProgressLabel(state: Dict, player: number): string {
  const meta = (state.meta ?? {}) as Dict;
  const p = deploymentProgress(state, player);
  const ftp = Number(meta.first_turn_player ?? 0);
  // the roll-off's choice (meta.defender / attacker); else Main.update_ui's header rule (:8913-8919): the first-turn
  // player is the Attacker; with none yet, Player 1 the Defender
  const role =
    Number(meta.defender) === player ? 'Defender' : Number(meta.attacker) === player ? 'Attacker' : ftp > 0 ? (player === ftp ? 'Attacker' : 'Defender') : player === 1 ? 'Defender' : 'Attacker';
  return `Player ${player} (${role}): ${p.deployed}/${p.total} units deployed${p.inReserves > 0 ? ` (${p.inReserves} in reserves)` : ''}`;
}

/** The DeploymentProgressContainer strip (shown in Deployment only): both players' label and bar. */
export function deploymentProgressHtml(state: Dict): string {
  const rows = [1, 2].map((pl) => {
    const p = deploymentProgress(state, pl);
    const pct = p.total > 0 ? Math.round((p.deployed / p.total) * 100) : 0;
    return `<div class="deploy-progress-row p${pl}" data-player="${pl}" data-deployed="${p.deployed}" data-total="${p.total}" data-reserves="${p.inReserves}"><span class="deploy-progress-label">${esc(deploymentProgressLabel(state, pl))}</span><span class="deploy-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.deployed}" style="display:block;height:8px;border:1px solid currentColor;border-radius:2px;margin:2px 0 4px"><span style="display:block;height:100%;width:${pct}%;background:currentColor"></span></span></div>`;
  });
  return `<div id="deploy-progress">${rows.join('')}</div>`;
}
