// Engine-facing helpers for the board's phase flows (plan Phase 5.3). Pure:
// they read the engine State / call engine queries and build engine actions;
// the DOM layer (interact.ts) only decides WHEN to call them.
//
//   MOVEMENT  whole-unit drags as BEGIN_* + STAGE_MODEL_MOVE (bodyguard and
//             attached characters, model_source_unit_id) + CONFIRM_UNIT_MOVE
//   SHOOTING  eligible targets (RulesEngine.get_eligible_targets), the
//             controller's quick-assign plan (preview/shooting) as ASSIGN_TARGET
//   CHARGE    eligible charge targets (charge queries), the charge move as
//             APPLY_CHARGE_MOVE per_model_paths + COMPLETE_UNIT_CHARGE
//   FIGHT     pile-in / consolidate movements ({index | charId:index -> pos}),
//             the fighter's melee weapon ids for ASSIGN_ATTACKS
//   windows   the pending stratagem window (phase_state.base._window_pending)
//   results   dice rows from dispatch results; the follow-up a result asks for

import type { EngineContext } from '@w40k/engine/engine';
import { godotDefect } from '@w40k/engine/engine';
import { gameLogLinesOf } from '@w40k/engine/core';
import type { GameLogLine } from '@w40k/engine/core';
export type { GameLogLine } from '@w40k/engine/core';
import { chargeEnv, eligibleTargetsForUnit } from '@w40k/engine/phases/charge';
import { fightEligibleMeleeTargets } from '@w40k/engine/phases/fight';
import { shootingFor } from '@w40k/engine/phases/shooting';
import { getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { aggregateForecast, assignedBearerCount, autoAssignSoleTarget, blockedBearers, ineligibilityReasons, pickClosestN, oneProfilePerGun, planBulkAssign, previewEnv, shootingAssignValidator, splitFireOptions, unassignedWeapons, weaponExpectedDamage, weaponRows as previewWeaponRows } from '@w40k/engine/preview/shooting';
import { getEligibleTargets } from '@w40k/engine/targeting';
import { currentPositions } from '@w40k/engine/rules/reactive-move';
import { getUnitWeapons } from '@w40k/engine/data';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { chargeModelDrop, chargeTargetsFromMoves, pendingCharge } from '@w40k/engine/preview/charge';
import { engagementRangeInches, pxToInches } from '@w40k/engine/geometry';
import { stagedPositions } from './view.ts';
import { PX_PER_INCH } from './markup.ts';
import { buildAttachedAllocationUnit11e, buildGroups, defaultOrder, failedRollIndices, rerollSave, startAllocation, validateOrder } from '@w40k/engine/damage';
import type { AllocGroup } from '@w40k/engine/damage';
import { grenadeEligibleUnits, heroicInterventionEligibleUnits11e, isCommandRerollAvailable, loadAllFactionStratagemsDiffs, stratagemEnemyTargets } from '@w40k/engine/stratagems';
import { getGrenadeEligibleTargets } from '@w40k/engine/rules/grenade-targets';
import { applyChanges } from '@w40k/engine/core';
import { beaconEligibleUnits } from '@w40k/engine/missions/secondary';
import { opponentUnitsOnBattlefield } from '@w40k/engine/missions';
import { attachedCharacterIds, isSuperHeavyWalker, ledger as ModifierLedger } from '@w40k/engine/rules';
import { playerHasDetachment } from '@w40k/engine/abilities';
import { GodotRng } from '@w40k/engine/rng';
import { generateWeaponId, getUnitMeleeWeapons, getWeaponProfile, hasDevastatingWounds, hasLethalHits } from '@w40k/engine/weapons';

/** Untyped Godot-shaped JSON (state, bundles, actions) — the board's one JSON type; tests and the demo import it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
export type Dict = { [key: string]: any };

export const Phase = { DEPLOYMENT: 1, REDEPLOYMENT: 2, SCOUT: 4, SCOUT_MOVES: 5, COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10, SCORING: 11 } as const;

/** Restrict a drag to some models: keys `${unitId}/${modelId}` (Shift-drag = the grabbed model only). */
export type ModelFilter = ReadonlySet<string> | null | undefined;
const pick = (only: ModelFilter, unitId: string, m: Dict): boolean => !only || only.has(`${unitId}/${String(m.id)}`);

const alive = (u: Dict | undefined): Dict[] => (Array.isArray(u?.models) ? u!.models : []).filter((m: Dict) => m && m.alive !== false && m.position);

/** The unit a click / drag on `unitId` acts for: an attached character acts through its bodyguard. */
export function actingUnit(state: Dict, unitId: string): string {
  const u = state.units?.[unitId];
  const bg = u?.attached_to;
  return typeof bg === 'string' && bg !== '' && state.units?.[bg] ? bg : unitId;
}

/** Attached character ids of a bodyguard. */
export function attachedCharacters(state: Dict, unitId: string): string[] {
  const ids = state.units?.[unitId]?.attachment_data?.attached_characters;
  return Array.isArray(ids) ? ids.map(String).filter((id) => state.units?.[id]) : [];
}

// ------------------------------------------------------------------ MOVEMENT

export type BeginMove = 'BEGIN_NORMAL_MOVE' | 'BEGIN_ADVANCE' | 'BEGIN_FALL_BACK';

/** The move in progress for a unit (MovementPhase.active_moves), or null. */
export function activeMove(state: Dict, unitId: string): Dict | null {
  const m = state.phase_state?.movement?.active_moves?.[unitId];
  return m && typeof m === 'object' ? m : null;
}

/**
 * MovementController._stage_drag_path: a drag with SHIFT corners (waypoints) staged leg by leg. `legs` are the
 * translations of the corners and of the drop from where the models started (staged spot, else position), in order; each
 * leg stages every model at origin + leg (leading model first along that leg), so the engine sums the path (T-082).
 */
export function unitPathActions(state: Dict, unitId: string, legs: ReadonlyArray<{ dx: number; dy: number }>, begin: BeginMove | null, only?: ModelFilter, turn?: ReadonlyMap<string, number>): Dict[] {
  const out: Dict[] = [];
  let prev = { dx: 0, dy: 0 };
  legs.forEach((leg, i) => {
    const acts = unitMoveActions(state, unitId, leg.dx, leg.dy, i === 0 ? begin : null, only, false, i === legs.length - 1 ? turn : undefined);
    const ld = { x: leg.dx - prev.dx, y: leg.dy - prev.dy };
    const stage = acts.filter((a) => a.type === 'STAGE_MODEL_MOVE');
    const dest = (a: Dict): number => Number(a.payload.dest[0]) * ld.x + Number(a.payload.dest[1]) * ld.y;
    stage.sort((a, b) => dest(b) - dest(a));
    out.push(...acts.filter((a) => a.type !== 'STAGE_MODEL_MOVE'), ...stage);
    prev = leg;
  });
  return out;
}

/** MovementController._snap_to_grid: a board point held to the 0.5" grid (Ctrl while dragging). */
export function snapHalfInch(p: { x: number; y: number }): { x: number; y: number } {
  const step = PX_PER_INCH / 2;
  return { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step };
}

/** One Q/E press: MovementController._rotate_model_by_angle(±PI/12). */
export const ROTATE_STEP = Math.PI / 12;

/**
 * MovementController._model_can_pivot: a base with a facing worth turning — any non-circular base, plus a round base
 * over 32mm on a flying stem.
 */
export function modelCanPivot(model: Dict | null | undefined): boolean {
  if (!model) return false;
  if (String(model.base_type ?? 'circular') !== 'circular') return true;
  return Number(model.base_mm ?? 32) > 32 && model.flying_stem === true;
}

/**
 * MovementController._check_and_apply_pivot_cost: the first turn of a move pays the unit's pivot value
 * (APPLY_PIVOT_COST) — `move` is the unit's active move (after its BEGIN_*); null when nothing is owed.
 */
export function pivotCostAction(move: Dict | null, unitId: string): Dict | null {
  if (!move || move.pivot_cost_applied === true || !(Number(move.pivot_value ?? 0) > 0)) return null;
  return { type: 'APPLY_PIVOT_COST', actor_unit_id: unitId };
}

/**
 * MovementController.pad_rotate_model_in_place: turn models where they stand (staged spot, else position) by `angle`,
 * as STAGE_MODEL_MOVE {dest unchanged, rotation + angle}; `keys` (`${src}/${model}`) are the pivotable models to turn.
 */
export function rotateInPlaceActions(state: Dict, unitId: string, keys: readonly string[], angle: number): Dict[] {
  const staged = stagedPositions(state);
  const out: Dict[] = [];
  for (const key of keys) {
    const [src, mid] = key.split('/');
    const m = ((state.units?.[src]?.models ?? []) as Dict[]).find((x) => String(x.id) === mid && x.alive !== false);
    if (!m || !m.position) continue;
    const at = staged.get(`${src}:${mid}`);
    const pos = at ?? { x: Number(m.position.x), y: Number(m.position.y) };
    const rot0 = at && at.rotation !== null ? at.rotation : Number(m.rotation ?? 0);
    const payload: Dict = { model_id: mid, dest: [pos.x, pos.y], rotation: rot0 + angle };
    if (src !== unitId) payload.model_source_unit_id = src;
    out.push({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, payload });
  }
  return out;
}

/** The unit's (and its attached characters') alive models that can pivot, as `${src}/${model}` keys. */
export function pivotableKeys(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) for (const m of alive(state.units?.[id])) if (modelCanPivot(m)) out.push(`${id}/${String(m.id)}`);
  return out;
}

/**
 * MovementController._has_pending_unconfirmed_move: `unitId` has an active, unfinished move with a staged (drag flow) or
 * committed model move that "End This Unit's Move" (CONFIRM_UNIT_MOVE) has not finished yet. A Fall Back / Remain
 * Stationary that moved no model is not pending.
 */
export function pendingUnconfirmedMove(state: Dict, unitId: string): boolean {
  const m = activeMove(state, unitId);
  if (!m || m.completed === true) return false;
  return (Array.isArray(m.staged_moves) && m.staged_moves.length > 0) || (Array.isArray(m.model_moves) && m.model_moves.length > 0);
}

/** The units with a pending unconfirmed move (MovementController._auto_confirm_all_pending_moves walks active_moves). */
export function pendingUnconfirmedMoves(state: Dict): string[] {
  return Object.keys((state.phase_state?.movement?.active_moves ?? {}) as Dict).filter((id) => pendingUnconfirmedMove(state, id));
}

/**
 * A whole-unit drag: `begin` (none when a move is already in progress), a
 * STAGE_MODEL_MOVE per alive model of the unit and of its attached characters
 * (model_source_unit_id), leading model first (no model is staged onto a
 * team-mate that has not moved yet), then — with `confirm` — CONFIRM_UNIT_MOVE.
 * The board's drop stages only (`confirm` false: Godot MovementController stages on the drop and the unit's move
 * ends with "End This Unit's Move"); the default keeps the whole move for callers that play a move in one step.
 */
export function unitMoveActions(state: Dict, unitId: string, dx: number, dy: number, begin: BeginMove | boolean | null, only?: ModelFilter, confirm = true, turn?: ReadonlyMap<string, number>): Dict[] {
  if (!state.units?.[unitId]) return [];
  const beginType: BeginMove | null = begin === true ? 'BEGIN_NORMAL_MOVE' : begin === false ? null : begin;
  const rows: Array<{ src: string; m: Dict }> = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) for (const m of alive(state.units[id])) if (pick(only, id, m)) rows.push({ src: id, m });
  const proj = (m: Dict) => Number(m.position.x) * dx + Number(m.position.y) * dy;
  rows.sort((a, b) => proj(b.m) - proj(a.m));
  const out: Dict[] = [];
  if (beginType) out.push({ type: beginType, actor_unit_id: unitId });
  // a unit already staged moves on from where its models were dropped (MovementPhase stagedPos)
  const staged = stagedPositions(state);
  for (const { src, m } of rows) {
    const at = staged.get(`${src}:${String(m.id)}`);
    const from = at ?? { x: Number(m.position.x), y: Number(m.position.y) };
    // `turn`: radians added to the model's (staged) rotation (MovementController Q/E: ±15° on the carried model)
    const rot0 = at && at.rotation !== null ? at.rotation : Number(m.rotation ?? 0);
    const payload: Dict = { model_id: String(m.id), dest: [from.x + dx, from.y + dy], rotation: rot0 + (turn?.get(`${src}/${String(m.id)}`) ?? 0) };
    if (src !== unitId) payload.model_source_unit_id = src;
    out.push({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, payload });
  }
  if (confirm) out.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId });
  return out;
}

/** ScoutPhase.active_scout_moves[unitId] (the move begun, its staged models), else null. */
export function activeScoutMove(state: Dict, unitId: string): Dict | null {
  const mv = state.phase_state?.scout?.active_scout_moves?.[unitId] ?? state.phase_state?.active_scout_moves?.[unitId];
  return mv && typeof mv === 'object' ? (mv as Dict) : null;
}

/**
 * The Scout move of a whole-unit drag (ScoutController: the unit's models dragged by (dx, dy), 24.32): BEGIN_SCOUT_MOVE
 * when none is begun, SET_SCOUT_MODEL_DEST for each model (the farthest along the drag first, so none lands on a
 * sibling's old spot), CONFIRM_SCOUT_MOVE. The phase checks the distance, the 9" from enemies and the overlaps.
 */
export function scoutMoveActions(state: Dict, unitId: string, dx: number, dy: number, begin: boolean, only?: ModelFilter): Dict[] {
  const u = state.units?.[unitId];
  if (!u) return [];
  const ms = alive(u).filter((m) => pick(only, unitId, m));
  ms.sort((a, b) => (Number(b.position.x) * dx + Number(b.position.y) * dy) - (Number(a.position.x) * dx + Number(a.position.y) * dy));
  const out: Dict[] = [];
  if (begin) out.push({ type: 'BEGIN_SCOUT_MOVE', unit_id: unitId });
  for (const m of ms) out.push({ type: 'SET_SCOUT_MODEL_DEST', unit_id: unitId, model_id: String(m.id), destination: { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy } });
  out.push({ type: 'CONFIRM_SCOUT_MOVE', unit_id: unitId });
  return out;
}

/**
 * Main._get_transport_contents_lines: one line per unit embarked in a transport, "Name (N models)" (1 model: "model");
 * null when the unit is no transport (no transport_data), [] when it carries nothing.
 */
export function transportContentsLines(state: Dict, unitId: string): string[] | null {
  const u = state.units?.[unitId];
  if (!u || !u.transport_data || typeof u.transport_data !== 'object') return null;
  const out: string[] = [];
  for (const id of (Array.isArray(u.transport_data.embarked_units) ? u.transport_data.embarked_units : []) as unknown[]) {
    const e = state.units?.[String(id)];
    if (!e) continue;
    const n = Array.isArray(e.models) ? e.models.length : 0;
    out.push(`${String(e.meta?.name ?? id)} (${n} ${n === 1 ? 'model' : 'models'})`);
  }
  return out;
}

// ------------------------------------------------------------------ group selection (MovementController multi-select)

/** A group member's key, as ModelFilter reads it: `${sourceUnitId}/${modelId}` (attached characters reuse the bodyguard's model ids). */
export const groupKey = (sourceUnitId: string, modelId: string): string => `${sourceUnitId}/${modelId}`;

/** MovementController._select_all_unit_models: every alive model of the unit and its attached characters. */
export function allGroupKeys(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) for (const m of alive(state.units?.[id])) out.push(groupKey(id, String(m.id)));
  return out;
}

/** MovementController._select_models_in_box: the unit's (and attached characters') alive models whose centre is inside the box (board px corners). */
export function modelsInBox(state: Dict, unitId: string, a: { x: number; y: number }, b: { x: number; y: number }): string[] {
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  const out: string[] = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)])
    for (const m of alive(state.units?.[id])) {
      const x = Number(m.position.x), y = Number(m.position.y);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) out.push(groupKey(id, String(m.id)));
    }
  return out;
}

// ------------------------------------------------------------------ reactive moves (Ork11eReactiveMovePanel)

type Pt = { x: number; y: number };

/**
 * A window follow-up's reactive move in progress, made by `player` (often NOT the active player):
 * ShootingPhase._ork11e_followup (GRAB IT, GOADED INTO ACTION, Mobile Hunter, Vengeful Surge, Predatory
 * Instinct, ...) or FightPhase sm11e_fight_move (WIND-SWIFT EVASION). Its actions are ORK11E_REACTIVE_MOVE_*.
 */
export interface ReactiveMove {
  phase: number;
  player: number;
  /** 'normal' | 'surge' */
  kind: string;
  unitId: string;
  source: string;
  maxInches: number;
  roll: number;
  rerollAllowed: boolean;
  rerolled: boolean;
  endCondition: string;
  surgeTarget: string;
  /** `${unit}:${model index}` -> where the model started the move. */
  origin: { [key: string]: Pt };
  /** The staged translation from the origin (STAGE {translation}). */
  translation: Pt;
}

export function reactiveMove(state: Dict): ReactiveMove | null {
  const phase = Number(state.meta?.phase ?? -1);
  const ps = state.phase_state ?? {};
  const fu: Dict | null = phase === Phase.SHOOTING ? ps.shooting?._ork11e_followup ?? null : phase === Phase.FIGHT ? ps.fight?.sm11e_fight_move ?? null : null;
  if (!fu || typeof fu !== 'object' || Object.keys(fu).length === 0 || !fu.unit_id) return null;
  const origin: { [key: string]: Pt } = {};
  for (const [k, p] of Object.entries((fu.origin ?? {}) as Dict)) origin[k] = { x: Number((p as Dict).x ?? 0), y: Number((p as Dict).y ?? 0) };
  const tr = (fu.translation ?? {}) as Dict;
  return {
    phase,
    player: Number(fu.player ?? 0),
    kind: String(fu.kind ?? 'normal'),
    unitId: String(fu.unit_id),
    source: String(fu.source ?? ''),
    maxInches: Number(fu.max_inches ?? 0),
    roll: Number(fu.roll ?? 0),
    rerollAllowed: !!fu.reroll_allowed,
    rerolled: !!fu.rerolled,
    endCondition: String(fu.end_condition ?? ''),
    surgeTarget: String(fu.surge_target ?? ''),
    origin,
    translation: { x: Number(tr.x ?? 0), y: Number(tr.y ?? 0) },
  };
}

/**
 * MovementPhase._ork11e_reactive_move (or Scatter!'s _scatter_unit_id): a reactive normal move in the Movement phase
 * (SWIFT AS THE EAGLE, SCARPER!, WHILE THEIR BACKS ARE TURNED, Scatter!, ...): the other player's unit moves with the regular
 * STAGE_MODEL_MOVE / CONFIRM_UNIT_MOVE (its active move is set up), and nothing else is accepted meanwhile.
 */
export function movementReactiveMove(state: Dict): { player: number; unitId: string; maxInches: number; source: string } | null {
  if (Number(state.meta?.phase ?? -1) !== Phase.MOVEMENT) return null;
  // Scatter! (Grot Tanks, MovementPhase._process_use_scatter): _scatter_unit_id's reactive 6" Normal move, owned by
  // _reactive_move_owner (no _ork11e_reactive_move record — Godot keeps its own phase locals)
  const sid = String(state.phase_state?.movement?._scatter_unit_id ?? '');
  if (sid !== '') {
    const md = state.phase_state?.movement?.active_moves?.[sid];
    return { player: Number(state.phase_state?.movement?._reactive_move_owner ?? 0), unitId: sid, maxInches: Number(md?.move_cap_inches ?? 6), source: 'SCATTER!' };
  }
  const rm = state.phase_state?.movement?._ork11e_reactive_move;
  if (!rm || typeof rm !== 'object' || !rm.unit_id) return null;
  return { player: Number(rm.player ?? 0), unitId: String(rm.unit_id), maxInches: Number(rm.max_inches ?? 0), source: String(rm.source ?? '') };
}

/** Any reactive move holds the phase (its own actions only). */
export function reactivePending(state: Dict): boolean {
  return reactiveMove(state) !== null || movementReactiveMove(state) !== null;
}

/** A move panel action (Ork11eReactiveMovePanel buttons): AUTO / REROLL / RESET / SKIP / CONFIRM. */
export function reactiveMoveAction(rm: ReactiveMove, type: string): Dict {
  return { type, player: rm.player };
}

/** ORK11E_REACTIVE_MOVE_STAGE for a translation from the origin (the phase clamps it to the maximum). */
export function reactiveStageAction(rm: ReactiveMove, t: Pt): Dict {
  return { type: 'ORK11E_REACTIVE_MOVE_STAGE', player: rm.player, payload: { translation: { x: Math.round(t.x * 100) / 100, y: Math.round(t.y * 100) / 100 } } };
}

/** STAGE of the models where they are now (the panel's status after an Auto-move: per-model positions). */
export function reactiveStageCurrent(state: Dict, rm: ReactiveMove): Dict {
  const model_positions: Dict = {};
  for (const [k, p] of Object.entries(currentPositions(rm.unitId, state))) model_positions[k] = { x: p.x, y: p.y };
  return { type: 'ORK11E_REACTIVE_MOVE_STAGE', player: rm.player, payload: { model_positions } };
}

/** The origin's centre (ShootingController._ork11e_handle_move_input: a click puts the unit's centre there). */
export function reactiveOriginCentre(rm: ReactiveMove): Pt {
  const ps = Object.values(rm.origin);
  if (ps.length === 0) return { x: 0, y: 0 };
  return { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };
}

/** The translation clamped to the move's maximum (as the phase does), board px. */
export function clampTranslation(rm: ReactiveMove, t: Pt): Pt {
  const max = rm.maxInches * 40;
  const len = Math.hypot(t.x, t.y);
  return len > max && len > 0 ? { x: (t.x * max) / len, y: (t.y * max) / len } : t;
}

/** The moving unit's models (its group: bodyguard + attached characters) as `${unit}:${index}` keys of the origin. */
export function reactiveGroupUnits(rm: ReactiveMove): string[] {
  return [...new Set(Object.keys(rm.origin).map((k) => k.slice(0, k.lastIndexOf(':'))))];
}

// ------------------------------------------------------------------ SHOOTING

/**
 * The defender's reactive stratagem window the attack waits on (ShootingPhase awaiting_reactive_stratagem), with the
 * GODOT DEFECT Y4-20 fix played (the attacker's shooting actions wait for the answer): the defending player and the
 * shooter, else null. Godot-faithful (the defect played): null — the attacker's controls are not held.
 */
export function reactiveWindowWait(ctx: EngineContext, state: Dict): { defender: number; shooterId: string } | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING || godotDefect(ctx, 'Y4-20')) return null;
  const sh = state.phase_state?.shooting;
  if (!sh || sh.awaiting_reactive_stratagem !== true) return null;
  const active = Number(state.meta?.active_player ?? 0);
  return { defender: active === 1 ? 2 : 1, shooterId: String(sh.active_shooter_id ?? '') };
}

/** The active shooter (ShootingPhase.active_shooter_id), '' when none. */
export function activeShooter(state: Dict): string {
  return String(state.phase_state?.shooting?.active_shooter_id ?? '');
}

/** The ASSIGN_TARGET payload of the picker's tokens (one per gun, "m1*2"): the models' ids, `counted` when one has two. */
function gunPayload(weaponId: string, targetId: string, tokens: readonly string[]): Dict {
  const ids = tokens.map((t) => t.split('*')[0]!);
  return { weapon_id: weaponId, target_unit_id: targetId, model_ids: ids, ...(new Set(ids).size < ids.length || tokens.some((t) => t.includes('*')) ? { counted: true } : {}) };
}

/**
 * The Split Fire pickers (ShootingController._open_split_fire_picker / _open_move_fire_picker): "Send N of M" when some
 * of the weapon's bearers are already aimed elsewhere and 2+ uncommitted ones can fire here (default: all of them);
 * "Move N of M" when every bearer that can reach the target is aimed elsewhere (default 1). The closest N go
 * (_pick_closest_n).
 */
export interface SplitFirePicker {
  kind: 'split' | 'move';
  shooterId: string;
  weaponId: string;
  targetId: string;
  /** "Split Fire: <weapon> → <target>" */
  title: string;
  info: string;
  /** "Send:" / "Move:" */
  spinLabel: string;
  /** the OK button: "OK" / "Move" */
  okLabel: string;
  max: number;
  defaultN: number;
  /** eligible_remaining (split) / movable (move) */
  ids: string[];
  distances: { [modelId: string]: number };
  committed: { [modelId: string]: string };
}

/**
 * ShootingController._select_target_for_current_weapon: the weapon picked in the weapon tree aimed at a target.
 * The first assignment of a weapon commits every bearer that can fire at it now (range / LoS, not yet committed);
 * no bearer left: "already aimed at" (info) or "can't fire on" (warning). action null = nothing to send;
 * some bearers aimed elsewhere / all of them aimed elsewhere: a Split Fire picker instead.
 */
export function weaponAssign(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, targetId: string, names: { weapon: string; target: string }): { action: Dict | null; message: string; tone: 'info' | 'warn' | ''; picker?: SplitFirePicker } {
  const split = splitFireOptions(ctx, state, shooterId, weaponId, targetId);
  const base = { shooterId, weaponId, targetId, title: `Split Fire: ${names.weapon} → ${names.target}`, distances: { ...split.distances_inches }, committed: { ...split.committed_target_by_model } };
  // a model's second copy of a gun is a token "m1*2" (GUN-COPIES): the picker then counts guns, not bearers
  const noun = split.bearers.some((t) => t.includes('*')) ? 'gun(s)' : 'bearer(s)';
  if (split.eligible_remaining.length === 0) {
    // B4: every bearer that could fire here is committed elsewhere: offer to MOVE a slice (_open_move_fire_picker)
    if (split.movable.length > 0) {
      const max = split.movable.length;
      return { action: null, message: '', tone: '', picker: { ...base, kind: 'move', info: `All ${max} eligible ${names.weapon} ${noun} are currently aimed at other targets.\nMove how many to ${names.target}?`, spinLabel: 'Move:', okLabel: 'Move', max, defaultN: 1, ids: [...split.movable] } };
    }
    const here = split.already_allocated.filter((m) => split.committed_target_by_model[m] === targetId);
    const blocked = Object.keys(split.reasons).filter((m) => !split.already_allocated.includes(m) && split.reasons[m] !== 'dead').length;
    if (here.length > 0) {
      const total = Math.max(split.bearers.length, here.length);
      return { action: null, tone: 'info', message: `${names.weapon} is already aimed at ${names.target} (${here.length} of ${total})${blocked > 0 ? ` — the other ${blocked} can't reach it (range / line of sight)` : ''}` };
    }
    return { action: null, tone: 'warn', message: `${names.weapon} can't fire on ${names.target} (range / line of sight)` };
  }
  const all = { type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload: gunPayload(weaponId, targetId, split.eligible_remaining) };
  // B4: the first assignment of a weapon (or a single remaining bearer) commits every eligible bearer, no dialog
  if (split.already_allocated.length === 0 || split.eligible_remaining.length === 1) return { action: all, message: '', tone: '' };
  // some bearers already aimed elsewhere, 2+ uncommitted can fire here: a genuine split decision (_open_split_fire_picker)
  const max = split.eligible_remaining.length;
  const already = split.already_allocated.length;
  const ineligible = Object.keys(split.reasons).filter((m) => !split.already_allocated.includes(m)).length;
  let info = `${max} of ${split.total_bearers - already} ${names.weapon} ${noun} can fire at ${names.target}.`;
  if (ineligible > 0) info += `\n${ineligible} bearer(s) ineligible (range/LoS).`;
  if (already > 0) info += `\n${already} ${noun} already assigned to other targets.`;
  return { action: null, message: '', tone: '', picker: { ...base, kind: 'split', info, spinLabel: 'Send:', okLabel: 'OK', max, defaultN: max, ids: [...split.eligible_remaining] } };
}

/**
 * The picker's confirm (n clamped to 1..max, the closest n by _pick_closest_n): split -> the ASSIGN_TARGET of those
 * (_commit_split_assignment); move -> _commit_move_assignment: for every old target a moved bearer leaves, its
 * CLEAR_ASSIGNMENT then the ASSIGN_TARGET of the bearers that stay there, then the moved bearers' ASSIGN_TARGET.
 */
export function splitPickerActions(p: SplitFirePicker, n: number): Dict[] {
  const k = Math.max(1, Math.min(p.max, Math.trunc(Number(n) || 1)));
  const chosen = pickClosestN(p.ids, p.distances, k);
  const assign = (targetId: string, ids: string[]): Dict => ({ type: 'ASSIGN_TARGET', actor_unit_id: p.shooterId, payload: gunPayload(p.weaponId, targetId, ids) });
  if (p.kind === 'split') return [assign(p.targetId, chosen)];
  const out: Dict[] = [];
  const touched = [...new Set(chosen.map((m) => String(p.committed[m] ?? '')))];
  for (const old of touched) {
    if (old === '' || old === p.targetId) continue;
    out.push({ type: 'CLEAR_ASSIGNMENT', actor_unit_id: p.shooterId, payload: { weapon_id: p.weaponId, target_unit_id: old } });
    // per gun: the models' guns that stay at the old target
    const keepers = Object.keys(p.committed).filter((m) => p.committed[m] === old && !chosen.includes(m));
    if (keepers.length > 0) out.push(assign(old, keepers));
  }
  out.push(assign(p.targetId, chosen));
  return out;
}

/**
 * ShootingController._commit_split_assignment -> _prompt_ability_choices (11e): assigning a [DEVASTATING WOUNDS] weapon
 * asks the attacker's choices first — 24.10 convert critical wounds to mortal wounds (default on) and, with [LETHAL
 * HITS] too, 24.23 auto-wound critical hits (default off: it forfeits their Devastating trigger). null: no question
 * (no Devastating Wounds: the assignment goes straight). RulesEngine.has_*(weapon_id) as Godot asks them: no target scope.
 */
export function abilityChoicesFor(state: Dict, weaponId: string): { lethal: boolean } | null {
  if (!hasDevastatingWounds(weaponId, state)) return null;
  return { lethal: hasLethalHits(weaponId, state) };
}

/** The ASSIGN_TARGET with the dialog's answers (_prompt_ability_choices confirmed); Cancel sends it unchanged (engine defaults). */
export function withAbilityChoices(action: Dict, devastating: boolean, lethalAuto: boolean | null): Dict {
  const payload: Dict = { ...(action.payload ?? {}), devastating_wounds_choice: devastating ? 'mortals' : 'normal' };
  if (lethalAuto !== null) payload.lethal_hits_choice = lethalAuto ? 'auto' : 'roll';
  return { ...action, payload };
}

/** The active shooter's non-shooting options (ShootingController's Perform Action / Start Action / Burn Objective buttons). */
export interface ShootingActionButtons {
  /** the best secondary-mission action (highest VP): PERFORM_SECONDARY_ACTION */
  perform: { action: Dict; label: string } | null;
  /** 11e actions it can start instead of shooting (16.01): START_ACTION each */
  start: Array<{ action: Dict; label: string; description: string }>;
  /** the 11e Start Action query is not ported yet (UnportedRuleError: ActionsManager), '' = it answered */
  blocked: string;
  /** Scorched Earth: the best burnable objective: BURN_OBJECTIVE */
  burn: { action: Dict; label: string } | null;
}

/**
 * _update_perform_action_button / _update_start_action_button / _update_burn_objective_button for `shooterId`
 * (the phase's _get_secondary_action_options, get_startable_11e_actions, _get_burn_objective_options), on a copy.
 */
export function shootingActionButtons(ctx: EngineContext, state: Dict, shooterId: string): ShootingActionButtons {
  const out: ShootingActionButtons = { perform: null, start: [], blocked: '', burn: null };
  if (shooterId === '') return out;
  const sp = shootingFor(ctx, structuredClone(state) as never, null) as unknown as { [k: string]: (id: string) => Dict[] };
  // An unported query (UnportedRuleError) offers nothing — the button is absent, as in Godot where the same calls
  // fail (Burn Objective: copied Godot defect R1-5, MissionManager lost get_burnable_objectives_for_unit). Only the
  // Start Action one is reported (`blocked`): Godot offers that action, the web port does not have it yet.
  const query = (name: string): Dict[] => {
    try {
      return sp[name](shooterId) ?? [];
    } catch (err) {
      if ((err as { name?: string }).name !== 'UnportedRuleError') throw err;
      if (name === 'startable11eActions') out.blocked = String((err as Error).message);
      return [];
    }
  };
  const best = (opts: Dict[], key: string): Dict | null => opts.reduce<Dict | null>((b, o) => (b === null || Number(o[key] ?? 0) > Number(b[key] ?? 0) ? o : b), null);
  const perform = best(query('secondaryActionOptions'), 'vp_value');
  if (perform) out.perform = { label: String(perform.description ?? 'Perform Action'), action: { type: 'PERFORM_SECONDARY_ACTION', actor_unit_id: shooterId, payload: { action_name: perform.action_name ?? '', location: perform.location ?? '', mission_id: perform.mission_id ?? '' } } };
  if (Number(state.meta?.edition ?? 11) >= 11) {
    out.start = query('startable11eActions').flatMap((a) => {
      const label = `Start Action: ${String(a.name ?? 'Action')}`;
      const description = String(a.description ?? '');
      const start = (payload: Dict): Dict => ({ type: 'START_ACTION', actor_unit_id: shooterId, payload: { action_id: String(a.id ?? ''), ...payload } });
      // new games: one button for each objective, terrain area or enemy unit the mission card lets this unit name
      if (Array.isArray(a.targets)) return (a.targets as Dict[]).map((t) => ({ label: `${label} \u2014 ${String(t.label)}${Number(t.vp_value) > 0 ? ` (${Number(t.vp_value)} VP)` : ''}`, description: `${description}${t.on_track === false ? ' As things stand it would NOT complete.' : ''}`, action: start({ target_id: String(t.id) }) }));
      return [{ label, description, action: start({}) }];
    });
  }
  const burn = best(query('burnObjectiveOptions'), 'burn_vp');
  if (burn) out.burn = { label: `BURN ${String(burn.objective_id)} (${burn.zone === 'no_mans_land' ? 'NML' : 'Enemy DZ'}, +${Number(burn.burn_vp ?? 0)} VP)`, action: { type: 'BURN_OBJECTIVE', actor_unit_id: shooterId, objective_id: burn.objective_id, burn_vp: burn.burn_vp ?? 0 } };
  return out;
}

/**
 * TEST SETUP (an army-list edit, not a rule): add detachments to `player`'s list and load their stratagems — the
 * ui-kit / Godot tests' withDetachments / _set_detachment, for fixtures whose recorded army lacks a card.
 */
export function addDetachments(ctx: EngineContext, state: Dict, player: number, names: readonly string[]): Dict {
  const f = state.factions?.[String(player)] as { detachment?: string; detachments?: string[] } | undefined;
  if (!f) throw new Error(`no faction for P${player}`);
  const own = Array.isArray(f.detachments) && f.detachments.length > 0 ? f.detachments : f.detachment ? [f.detachment] : [];
  f.detachments = [...own, ...names.filter((d) => !own.includes(d))];
  applyChanges(state as never, loadAllFactionStratagemsDiffs(ctx, state as never));
  return state;
}

/**
 * The Game Log lines of a dispatch's events: the engine's one builder (core gameLogLinesOf), which the HUD's Log tab
 * reads too, so both views list the same lines (player entries, the charge phase's game_event_log signal, the
 * add_combat_* lines).
 */
export function gameLogLines(events: ReadonlyArray<Dict> | undefined): GameLogLine[] {
  // GameEventLog.add_ability_entry lines (C1's entry_type 'ability': the passive abilities UnitAbilityManager re-logs
  // at every phase start) are left out: this short list has no filter, and Godot's GameLogPanel hides them by
  // default (DEFAULT_HIDDEN_CATEGORIES). The HUD's Log tab carries them as 'ability' entries (ui-kit abilityLogEntries).
  return gameLogLinesOf(events).filter((l) => l.ability !== true);
}

/** A pending Marked for Death (MarkedForDeathDialog.gd): who drew it, who picks the Alpha targets, the units, how many. */
export interface MarkedForDeathPrompt {
  drawer: number;
  /** the opponent: picks the Alpha targets from their own units (step 1); the drawer then picks the Gamma (step 2) */
  opponent: number;
  units: string[];
  required: number;
}

/**
 * The pending Marked for Death interaction (secondary_missions: an active marked_for_death card with
 * pending_interaction), else null. Units: SMM._get_opponent_units_on_battlefield(drawer); the Alpha count is the card's
 * interaction_details.alpha_targets (3), lowered when the opponent has fewer than that + 1 units and fallback_if_fewer
 * (MarkedForDeathDialog.gd:40-45).
 */
export function markedForDeathPrompt(state: Dict): MarkedForDeathPrompt | null {
  const ps = state.secondary_missions?.player_state ?? {};
  for (const pk of Object.keys(ps)) {
    const m = ((ps[pk]?.active ?? []) as Dict[]).find((x) => x?.id === 'marked_for_death' && x.pending_interaction === true);
    if (!m) continue;
    const drawer = Number(pk);
    const units = opponentUnitsOnBattlefield(state as never, drawer);
    const det = (m.interaction_details ?? {}) as Dict;
    let required = Number(det.alpha_targets ?? 3);
    if (det.fallback_if_fewer !== false && units.length < required + 1) required = Math.max(0, units.length - 1);
    return { drawer, opponent: drawer === 1 ? 2 : 1, units, required };
  }
  return null;
}

/** RESOLVE_MARKED_FOR_DEATH for the picks (player = the drawer, whose card it is). */
export function markedForDeathAction(p: MarkedForDeathPrompt, alpha: readonly string[], gamma: string): Dict {
  return { type: 'RESOLVE_MARKED_FOR_DEATH', player: p.drawer, alpha_targets: [...alpha], gamma_target: gamma };
}

/** MovementController._unit_is_super_heavy_walker (ISS-073, 24.35): the MOBILE gamble toggle's unit, at 11e. */
export function canShwMobileGamble(state: Dict, unitId: string): boolean {
  const u = state.units?.[unitId];
  return !!u && Number(state.meta?.edition ?? 11) >= 11 && isSuperHeavyWalker(u);
}

/**
 * MovementController._unit_can_turbo_boost -> FactionAbilityManager.unit_can_turbo_boost (Turbo Boostas, the
 * Speedwaaagh! detachment rule): a SPEED FREEKS or TRUKK unit, not AIRCRAFT, of a Speedwaaagh! player, at 11e
 * (the same test as engine phases/movement/advance.ts unitCanTurboBoost, which reads it at BEGIN_ADVANCE).
 */
export function canTurboBoost(state: Dict, unitId: string): boolean {
  const u = state.units?.[unitId];
  if (!u || Number(state.meta?.edition ?? 11) < 11) return false;
  const owner = Number(u.owner ?? 0);
  if (owner <= 0 || !playerHasDetachment(state as never, owner, 'Speedwaaagh!')) return false;
  const kw = ((u.meta?.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase());
  return !kw.includes('AIRCRAFT') && (kw.includes('SPEED FREEKS') || kw.includes('TRUKK'));
}

/** A Command Re-roll chip at a staged pause: the die's face (a re-rolled die shows its new face, locked). */
export interface ShootingStageChip {
  index: number;
  value: number;
  rerolled: boolean;
  /** pass / fail against the pause's threshold (null: no threshold) */
  pass: boolean | null;
  /** USE_SHOOTING_REROLL {stage, die_index}; null when the die was already re-rolled */
  action: Dict | null;
  title: string;
}

/** The staged hit / wound pause (Godot ShootingResolutionDock, ResolutionDockBase._on_stage_paused) as the board shows it. */
export interface ShootingStagePause {
  stage: 'hits' | 'wounds';
  /** the shooter's owner: the seat that answers */
  player: number;
  shooterId: string;
  /** "Bolt rifle — hit roll 3+: 4 hit(s). Re-rolled: 1→5." */
  status: string;
  /** CONTINUE_TO_WOUNDS ("Roll to Wound ▶") / CONTINUE_TO_SAVES ("Continue to Saving Throws ▶") */
  primary: { action: Dict; label: string };
  /** FAST_FINISH_SHOOTING ("Fast Roll ⏩") */
  fast: { action: Dict; label: string };
  /** "Command Re-roll (1 CP) — click a hit die to re-roll it:" (or the codex source's own label); '' = no re-roll */
  rerollLabel: string;
  /** one per die when a re-roll is available, else [] */
  chips: ShootingStageChip[];
  /** "Weapon 1 of 2" */
  progress: string;
  /** the weapon's datasheet name */
  weaponName: string;
}

/**
 * The shooter's staged pause, from the state (engine ShootingPhase.stagedPauseInfo: the
 * shooting_stage_paused info with the re-roll gate on the current state); null when the shot is not paused.
 * Wording and chips as ResolutionDockBase: _stage_primary_text, the status line (_on_stage_paused), _chip_rolls,
 * _reroll_summary, _populate_reroll_chips.
 */
export function shootingStagePause(ctx: EngineContext, state: Dict): ShootingStagePause | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  const rs = state.phase_state?.shooting?.resolution_state ?? {};
  if (rs.stage !== 'hits_pending' && rs.stage !== 'wounds_pending') return null;
  const sp = shootingFor(ctx, structuredClone(state) as never, null) as unknown as { stagedPauseInfo(): Dict | null };
  const info = sp.stagedPauseInfo();
  if (info === null) return null;
  const stage = info.stage === 'hits' ? 'hits' : 'wounds';
  const shooterId = String(info.shooter_id ?? '');
  const player = Number(state.units?.[shooterId]?.owner ?? state.meta?.active_player ?? 0);
  const evals = (Array.isArray(info.die_evals) ? info.die_evals : []) as Dict[];
  const rerolledAt = (i: number): boolean => evals[i] !== null && typeof evals[i] === 'object' && evals[i].rerolled === true && Number(evals[i].reroll_to ?? 0) > 0;
  const rolls = ((stage === 'hits' ? info.hit_rolls : info.wound_rolls) ?? []) as number[];
  const faces = rolls.map((v, i) => (rerolledAt(i) ? Number(evals[i].reroll_to) : Number(v)));
  const summary = evals.map((e, i) => (rerolledAt(i) ? `${Number(e.reroll_from ?? e.raw ?? 0)}→${Number(e.reroll_to)}` : '')).filter(Boolean).join(', ');
  const thr = String(info.threshold ?? '').trim();
  // Godot names the weapon from RulesEngine.get_weapon_profile(id) WITHOUT the board, so a datasheet weapon
  // reads as its id (copied in the engine: GODOT DEFECT Y4-15); the board shows the datasheet name.
  const wid = String(rs.staged_weapon_id ?? '');
  const weaponName = String((wid ? (getWeaponProfile(wid, state) as Dict).name : '') || info.weapon_name || 'Weapon');
  let status = stage === 'hits'
    ? `${weaponName} — hit roll${thr ? ` ${thr}` : ''}: ${Number(info.hits ?? 0)} hit(s).`
    : `Wound roll${thr ? ` ${thr}` : ''} — ${Number(info.wounds ?? 0)} wound(s) caused; ${String(info.target_name || 'the target')} will make saves.`;
  if (summary) status += ` Re-rolled: ${summary}.`;
  const tn = /^\d+$/.test(thr.replace('+', '')) ? Number(thr.replace('+', '')) : 0;
  const reroll = info.reroll_available === true && faces.length > 0;
  const chips: ShootingStageChip[] = reroll
    ? faces.map((v, i) => ({
        index: i,
        value: v,
        rerolled: rerolledAt(i),
        pass: tn > 0 ? v >= tn : null,
        action: rerolledAt(i) ? null : { type: 'USE_SHOOTING_REROLL', payload: { stage, die_index: i } },
        title: rerolledAt(i) ? `Already re-rolled (${Number(evals[i].reroll_from ?? evals[i].raw ?? 0)}→${v}): a die is never re-rolled twice` : `Re-roll this ${v} with Command Re-roll (1 CP)`,
      }))
    : [];
  return {
    stage,
    player,
    shooterId,
    status,
    primary: stage === 'hits' ? { action: { type: 'CONTINUE_TO_WOUNDS' }, label: 'Roll to Wound ▶' } : { action: { type: 'CONTINUE_TO_SAVES' }, label: 'Continue to Saving Throws ▶' },
    fast: { action: { type: 'FAST_FINISH_SHOOTING' }, label: 'Fast Roll ⏩' },
    rerollLabel: reroll ? String(info.reroll_label || `Command Re-roll (1 CP) — click a ${stage === 'hits' ? 'hit' : 'wound'} die to re-roll it:`) : '',
    chips,
    progress: `Weapon ${Number(info.current_index ?? 0) + 1} of ${Number(info.total_weapons ?? 1)}`,
    weaponName,
  };
}

/**
 * Shooting actions the staged pause owns while it is up (Godot: the resolution dock replaces the
 * controller's shooting buttons until the shot is resolved). The engine still offers them
 * (ShootingPhase.get_available_actions, copied), but a click mid-shot would re-resolve or abandon it.
 */
/**
 * The shooting actions the board must not offer now (Godot's human UI never sends them there):
 *   * at a staged hit / wound pause, STAGED_PAUSE_HIDES (the resolution dock owns the shot);
 *   * while a weapon sequence is under way (resolution_state.mode sequential / sequential_staged: the
 *     pauses and the next-weapon step), RESOLVE_SHOOTING. ShootingController never sends it (only the AI
 *     does), and the engine accepts it mid-sequence as Godot does (GODOT DEFECT Y4-16, copied): it
 *     re-resolves the whole attack, leaves the unit out of units_that_shot, and the unit can then SHOOT
 *     again (Z1's web game: the Shokk Attack Gun fired twice).
 */
export function shootingHiddenActions(state: Dict, paused: boolean): Set<string> {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return new Set();
  if (paused) return STAGED_PAUSE_HIDES;
  // Godot's ShootingController has no RESOLVE_SHOOTING button (only the AI sends it; Y4-16 / Y4-13): hidden while a
  // weapon sequence is under way (sequential / sequential_staged / fast) and at the single-weapon miss pause
  // (resolution_state.phase awaiting_confirmation, Y4-14), where the engine (Godot-faithful) would accept it and
  // re-roll the attack, and while the weapon order is asked (phase awaiting_weapon_order: Godot's WeaponOrderDialog is
  // modal; the board shows its prompt). AI4's UI-first e2e pressed it there again and again: each press resolved
  // the Caladius Grav-tank's / Telemon's weapons once more.
  const rs = state.phase_state?.shooting?.resolution_state ?? {};
  const mode = String(rs.mode ?? '');
  const rsPhase = String(rs.phase ?? '');
  return mode === 'sequential' || mode === 'sequential_staged' || mode === 'fast' || rsPhase === 'awaiting_confirmation' || rsPhase === 'awaiting_weapon_order' ? new Set(['RESOLVE_SHOOTING']) : new Set();
}

export const STAGED_PAUSE_HIDES = new Set(['SELECT_SHOOTER', 'CONFIRM_TARGETS', 'CLEAR_ALL_ASSIGNMENTS', 'RESOLVE_SHOOTING', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT', 'SKIP_UNIT', 'PERFORM_SECONDARY_ACTION', 'START_ACTION', 'BURN_OBJECTIVE']);

// ------------------------------------------------------------------ FIGHT: fighter selection + resolution dock

/** One row of Godot's fighter-selection panel (FightController._add_selection_subphase_units): a Fight_<uid> button. */
export interface FightSelectionUnit {
  id: string;
  /** eligible_units[id].name (19.03: an attached unit's combined label), else the display name; " (Fought)" appended */
  label: string;
  fought: boolean;
  eligible: boolean;
  /** SELECT_FIGHTER for the unit's owner, when it can be picked now (eligible, not fought, in the selecting seat's hands) */
  action: Dict | null;
  current: boolean;
}

/** Godot's FightSelectionPanel (FightController._build_fight_selection_panel / _populate_fight_selection_panel). */
export interface FightSelectionView {
  selectingPlayer: number;
  /** "PLAYER 1'S TURN TO SELECT" */
  turnText: string;
  /** "Current: REMAINING_COMBATS Subphase" */
  subphaseText: string;
  sections: Array<{ name: string; current: boolean; players: Array<{ player: string; units: FightSelectionUnit[] }> }>;
  /** _selection_instructions_text */
  instructions: string;
  /** p.74 Pass (Unable to Fight): END_FIGHT {player, pass: true}; null when the phase does not offer it */
  pass: Dict | null;
}

const unitDisplayName = (state: Dict, id: string): string => String(state.units?.[id]?.meta?.display_name ?? state.units?.[id]?.meta?.name ?? id);

/**
 * The fighter-selection panel while the phase asks for a pick (FightController._on_fight_selection_required: the
 * phase's fight_selection data, FightPhase._pending_fight_selection_data), or null. Shown only while SELECT_FIGHTER is
 * offered (the data stays in the phase state after the pick; the next pick re-emits it). `offered`: the phase's
 * available actions (the board's list).
 */
export function fightSelectionView(state: Dict, offered: readonly Dict[]): FightSelectionView | null {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return null;
  const L = state.phase_state?.fight ?? {};
  const data = (L._pending_fight_selection_data ?? {}) as Dict;
  if (Object.keys(data).length === 0 || String(L.active_fighter_id ?? '') !== '') return null;
  const selectable = new Map<string, Dict>();
  for (const a of offered) if (a.type === 'SELECT_FIGHTER') selectable.set(String(a.unit_id ?? a.actor_unit_id ?? ''), a);
  if (selectable.size === 0) return null;
  const selecting = Number(data.selecting_player ?? 0);
  const current = String(data.current_subphase ?? '');
  const fought = new Set(((data.units_that_fought ?? []) as unknown[]).map(String));
  const eligible = (data.eligible_units ?? {}) as Dict;
  const section = (name: string, byPlayer: Dict | undefined): FightSelectionView['sections'][number] => ({
    name,
    current: name === current,
    players: ['1', '2']
      .map((p) => ({
        player: p,
        units: ((byPlayer?.[p] ?? []) as unknown[]).map(String).map((id): FightSelectionUnit => {
          const name0 = String(eligible[id]?.name ?? '') || unitDisplayName(state, id);
          const has = fought.has(id);
          const ok = Object.prototype.hasOwnProperty.call(eligible, id);
          const a = !has && ok ? selectable.get(id) ?? null : null;
          return { id, label: `${name0}${has ? ' (Fought)' : ''}`, fought: has, eligible: ok, action: a, current: name === current };
        }),
      }))
      .filter((g) => g.units.length > 0),
  });
  const sections = [section('FIGHTS_FIRST', data.fights_first_units as Dict), section('REMAINING_COMBATS', data.remaining_units as Dict)];
  if (data.fights_last_units !== undefined) sections.push(section('FIGHTS_LAST', data.fights_last_units as Dict));
  // _selection_instructions_text
  const other = selecting === 1 ? 2 : 1;
  const unfought = (src: Dict | undefined): boolean => ((src?.[String(other)] ?? []) as unknown[]).some((u) => !fought.has(String(u)));
  const curSrc = (current === 'REMAINING_COMBATS' ? data.remaining_units : current === 'FIGHTS_LAST' && data.fights_last_units !== undefined ? data.fights_last_units : data.fights_first_units) as Dict | undefined;
  const instructions = unfought(curSrc)
    ? `Select a unit to activate. After this unit fights, Player ${other} will select.`
    : current === 'FIGHTS_FIRST' && unfought(data.remaining_units as Dict)
      ? `Player ${other} has no Fights First units. Select your Fights First units in turn — Player ${other} will then select in Remaining Combats.`
      : `Player ${other} has no eligible units. Select all remaining units in turn.`;
  const pass = data.can_pass === true ? offered.find((a) => a.type === 'END_FIGHT' && Number(a.player ?? selecting) === selecting) ?? { type: 'END_FIGHT', player: selecting, pass: true } : null;
  return { selectingPlayer: selecting, turnText: `PLAYER ${selecting}'S TURN TO SELECT`, subphaseText: `Current: ${current || '?'} Subphase`, sections, instructions, pass: pass ? { ...pass, player: selecting, pass: true } : null };
}

/** A FightResolutionDock queue row (ResolutionDockBase._rebuild_queue: ✔ done, ▶ current, • pending). */
export interface FightDockRow {
  label: string;
  glyph: '✔' | '▶' | '•';
}

/** The staged melee pause (Godot FightResolutionDock at fight_stage_paused), as the board shows it. */
export interface FightStagePause {
  /** 'hits' / 'wounds': a staged pause; 'saves': the defender is making saving throws (on_saves_pending) */
  stage: 'hits' | 'wounds' | 'saves';
  fighterId: string;
  /** the fighter's owner: the seat that answers (a spectated AI swing: the defender reveals) */
  player: number;
  /** ENEMY SWING BACK: an AI attacker's melee revealed to the human defender (FightResolutionDock.spectating) */
  spectating: boolean;
  /** "MELEE RESOLUTION — Boyz vs Custodian Guard" / "ENEMY MELEE — …" */
  header: string;
  status: string;
  /** CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES with the dock's label; null at the saves step */
  primary: { action: Dict; label: string } | null;
  rerollLabel: string;
  chips: ShootingStageChip[];
  /** MODIFIERS — HIT / WOUND ROLL (the ModifierLedger lines) */
  modifierHeader: string;
  modifiers: string[];
  rows: FightDockRow[];
  progress: string;
}

/**
 * The fighter's staged melee pause from the state (FightPhase.staged_fight_state: the fight_stage_paused info Godot
 * builds from hit_context / wound_context), or null. Wording as ResolutionDockBase / FightResolutionDock: the status
 * line, _stage_primary_text (spectating: "Show Wound Roll ▶" / "Show Saving Throws ▶"), the re-roll chips
 * (_chip_rolls: the modified rolls), the queue rows (_assignment_label "2× Choppa → Custodian Guard").
 */
export function fightStagePause(ctx: EngineContext, state: Dict): FightStagePause | null {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return null;
  const L = state.phase_state?.fight ?? {};
  const st = (L.staged_fight_state ?? {}) as Dict;
  const stageRaw = String(st.stage ?? '');
  // CONTINUE_TO_SAVES with interactive saves: stage saves_pending while the defender allocates (on_saves_pending)
  const saves = stageRaw === 'saves_pending' || (stageRaw === '' && L.awaiting_melee_saves === true && Array.isArray(st.assignments) && st.assignments.length > 0);
  if (stageRaw !== 'hits_pending' && stageRaw !== 'wounds_pending' && !saves) return null;
  const stage: FightStagePause['stage'] = saves ? 'saves' : stageRaw === 'hits_pending' ? 'hits' : 'wounds';
  const fighterId = String(L.active_fighter_id ?? '');
  const owner = Number(state.units?.[fighterId]?.owner ?? state.meta?.active_player ?? 0);
  const spectating = ctx.seats.isAi(owner);
  const assignments = (st.assignments ?? []) as Dict[];
  const idx = Number(st.current_index ?? 0);
  const targetIds = [...new Set(assignments.map((a) => String(a.target ?? '')).filter((t) => t !== ''))];
  const fname = unitDisplayName(state, fighterId);
  const lead = spectating ? 'ENEMY MELEE' : 'MELEE RESOLUTION';
  const header = targetIds.length ? `${lead} — ${fname} vs ${targetIds.map((t) => unitDisplayName(state, t)).join(', ')}` : `${lead} — ${fname}`;
  const weaponName = (a: Dict | undefined): string => {
    const wid = String(a?.weapon ?? '');
    return String((wid ? (getWeaponProfile(wid, state) as Dict).name : '') || wid || 'Weapon');
  };
  const rows: FightDockRow[] = assignments.map((a, i) => {
    const n = ((a.models ?? []) as unknown[]).length;
    return { label: `${n > 1 ? `${n}× ` : ''}${weaponName(a)} → ${unitDisplayName(state, String(a.target ?? ''))}`, glyph: i < idx ? '✔' : i === idx ? '▶' : '•' };
  });
  const cur = assignments[idx];
  const targetName = String(state.units?.[String(cur?.target ?? '')]?.meta?.name ?? 'the target');
  const progress = `Weapon ${idx + 1} of ${assignments.length}`;
  if (stage === 'saves') {
    return { stage, fighterId, player: owner, spectating, header, status: `${targetName} is making saving throws.`, primary: null, rerollLabel: '', chips: [], modifierHeader: '', modifiers: [], rows, progress };
  }
  const hc = (st.hit_context ?? {}) as Dict;
  const wc = (st.wound_context ?? {}) as Dict;
  const c = stage === 'hits' ? hc : wc;
  const evals = ((stage === 'hits' ? hc.hit_evals : wc.wound_evals) ?? []) as Dict[];
  const rerolledAt = (i: number): boolean => evals[i] !== null && typeof evals[i] === 'object' && evals[i].rerolled === true && Number(evals[i].reroll_to ?? 0) > 0;
  const raw = ((stage === 'hits' ? hc.hit_rolls : wc.wound_rolls) ?? []) as number[];
  const modified = (stage === 'hits' ? hc.modified_rolls ?? [] : []) as number[];
  // FightResolutionDock._chip_rolls: the modified rolls when hit modifiers applied, else the raw rolls with re-rolled faces
  const faces = modified.length > 0 ? modified.map(Number) : raw.map((v, i) => (rerolledAt(i) ? Number(evals[i].reroll_to) : Number(v)));
  const summary = evals.map((e, i) => (rerolledAt(i) ? `${Number(e.reroll_from ?? e.raw ?? 0)}→${Number(e.reroll_to)}` : '')).filter(Boolean).join(', ');
  const thr = stage === 'hits' ? `${String(hc.ws ?? hc.bs ?? 4)}+` : `${String(wc.wound_threshold ?? 4)}+`;
  const sdl = (st.save_data_list ?? []) as Dict[];
  const wounds = stage === 'wounds' ? (sdl.length > 0 ? Number(sdl[0].wounds_to_save ?? st.wound_result?.wounds_caused ?? 0) : Number(st.wound_result?.wounds_caused ?? 0)) : 0;
  let status = stage === 'hits'
    ? `${weaponName(cur)} — hit roll ${thr}: ${Number(hc.hits ?? 0)} hit(s).`
    : `Wound roll ${thr} — ${wounds} wound(s) caused; ${targetName} will make saves.`;
  if (summary) status += ` Re-rolled: ${summary}.`;
  // FightPhase._fight_reroll_available (never on an AI attacker's dice) + the pause's own gate (no torrent, dice to re-roll)
  const reroll = !spectating && isCommandRerollAvailable(ctx, state as never, owner, fighterId).available && (stage === 'hits' ? hc.is_torrent !== true && raw.length > 0 : evals.length > 0);
  const tn = Number(thr.replace('+', '')) || 0;
  const chips: ShootingStageChip[] = reroll
    ? faces.map((v, i) => ({
        index: i,
        value: v,
        rerolled: rerolledAt(i),
        pass: tn > 0 ? v >= tn : null,
        action: rerolledAt(i) ? null : { type: 'USE_FIGHT_REROLL', payload: { stage, die_index: i } },
        title: rerolledAt(i) ? `Already re-rolled (${Number(evals[i].reroll_from ?? evals[i].raw ?? 0)}→${v}) — a dice can never be re-rolled more than once` : `Re-roll this ${v} with Command Re-roll (1 CP)`,
      }))
    : [];
  const primaryLabel = spectating ? (stage === 'hits' ? 'Show Wound Roll ▶' : 'Show Saving Throws ▶') : stage === 'hits' ? 'Roll to Wound ▶' : 'Continue to Saving Throws ▶';
  const modifiers = ModifierLedger.lines(c.modifier_ledger ?? [], stage === 'hits' ? 'hit' : 'wound').map((l) => `✦ ${l.text}`);
  return {
    stage,
    fighterId,
    player: owner,
    spectating,
    header,
    status,
    primary: { action: { type: stage === 'hits' ? 'CONTINUE_TO_WOUNDS' : 'CONTINUE_TO_SAVES' }, label: primaryLabel },
    rerollLabel: reroll ? `Command Re-roll (1 CP) — click a ${stage === 'hits' ? 'hit' : 'wound'} die to re-roll it:` : '',
    chips,
    modifierHeader: modifiers.length ? `MODIFIERS — ${stage === 'hits' ? 'HIT' : 'WOUND'} ROLL` : '',
    modifiers,
    rows,
    progress,
  };
}

// ------------------------------------------------------------------ SHOOTING: the GRENADE stratagem button

/**
 * ShootingController._update_grenade_button_visibility: "Use GRENADE (1 CP) — N units" for the active player when
 * StratagemManager.get_grenade_eligible_units has units and the player has a CP (at 11e "grenade" resolves to
 * EXPLOSIVES: the engine's canUseStratagem gate); null otherwise (no window pending: the phase refuses it then).
 */
export function grenadeOffer(ctx: EngineContext, state: Dict): { player: number; cp: number; units: Array<{ id: string; name: string }>; label: string } | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING || hasPendingStratagemWindow(state as never)) return null;
  const player = Number(state.meta?.active_player ?? 0);
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  if (cp < 1) return null;
  const units = grenadeEligibleUnits(ctx, state as never, player).map((u) => ({ id: String(u.unit_id), name: String(u.unit_name ?? u.unit_id) }));
  if (units.length === 0) return null;
  return { player, cp, units, label: `Use GRENADE (1 CP) — ${units.length} unit${units.length !== 1 ? 's' : ''}` };
}

/**
 * GrenadeTargetDialog step 2: RulesEngine.get_grenade_eligible_targets (enemies within 8"), each with its USE_GRENADE_STRATAGEM.
 * GODOT DEFECT AI1-1 (copied): Godot's list compares model centres only (no line of sight, no bases, engaged targets
 * kept). Fixed (the AI's own pick, ai/src/ports/engine-ports.ts): the EXPLOSIVES stratagem's target list (15.05:
 * unengaged, within 8" of and visible to a model of the thrower; StratagemManager.get_stratagem_enemy_targets), so a
 * human is offered the targets the rules (and the AI) allow.
 */
export function grenadeTargets(ctx: EngineContext, state: Dict, grenadeUnitId: string): Array<{ id: string; name: string; models: number; action: Dict }> {
  const action = (tid: string): Dict => ({ type: 'USE_GRENADE_STRATAGEM', grenade_unit_id: grenadeUnitId, target_unit_id: tid });
  // GODOT DEFECT AI1-1: faithful keeps Godot's centre-to-centre list; fixed lists the EXPLOSIVES targets
  if (godotDefect(ctx, 'AI1-1')) return getGrenadeEligibleTargets(grenadeUnitId, state).map((t) => ({ id: t.unit_id, name: String(t.unit_name ?? t.unit_id), models: t.model_count, action: action(t.unit_id) }));
  const units = (state.units ?? {}) as Dict;
  return stratagemEnemyTargets(ctx, state as never, 'explosives', grenadeUnitId).map((tid) => {
    const t = (units[tid] ?? {}) as Dict;
    const meta = (t.meta ?? {}) as Dict;
    const name = String(meta.display_name ?? meta.name ?? tid);
    const models = ((t.models ?? []) as Dict[]).filter((m) => m.alive === undefined || m.alive === null || Boolean(m.alive)).length;
    return { id: tid, name, models, action: action(tid) };
  });
}

/** While the fight dock is up it owns the staged steps (Godot: the dock's primary button and chips, no other control). */
export const FIGHT_DOCK_HIDES = new Set(['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'USE_FIGHT_REROLL']);

/** One pending save batch, rolled ahead (AllocationGroupOverlay: the dice, then the pick step). */
/** One 05.03 allocation group as AllocationGroupOverlay lists it (_group_label without its "N. " position). */
export interface AllocationGroupRow {
  id: string;
  /** "CHARACTER — 1 model(s)  W6  Sv2+  InSv4+  [wounded]" */
  label: string;
  character: boolean;
}

/** AllocationGroupOverlay._group_label: the row text after its "N. " position. */
export function allocationGroupLabel(g: AllocGroup): string {
  return `${g.character ? 'CHARACTER — ' : ''}${g.model_indices.length} model(s)  W${g.w}  Sv${g.sv < 7 ? `${g.sv}+` : '-'}  InSv${g.insv > 0 ? `${g.insv}+` : '-'}${g.has_wounded ? '  [wounded]' : ''}`;
}

/**
 * AllocationGroupOverlay step 1 (setup -> Allocation.build_groups / default_order): the pending save batches' groups
 * (the attached-unit virtual target, 19.03) and their default 05.03 order, before any die is rolled. SHOOTING: the
 * first pending batch (ALLOCATE_SAVES answers one); FIGHT: every pending melee batch.
 */
export function allocationGroups(ctx: EngineContext, state: Dict): Array<{ targetId: string; groups: AllocationGroupRow[]; order: string[] }> {
  const phase = Number(state.meta?.phase);
  const pending = (phase === Phase.SHOOTING ? state.phase_state?.shooting?.pending_save_data : phase === Phase.FIGHT ? state.phase_state?.fight?.pending_melee_save_data : null) as Dict[] | null;
  if (!Array.isArray(pending)) return [];
  const env = { ctx, state } as never;
  return (phase === Phase.SHOOTING ? pending.slice(0, 1) : pending).map((sd) => {
    const targetId = String(sd.target_unit_id ?? '');
    const groups = buildGroups(buildAttachedAllocationUnit11e(env, targetId, state).unit);
    return { targetId, groups: groups.map((g) => ({ id: g.id, label: allocationGroupLabel(g), character: g.character })), order: defaultOrder(groups) };
  });
}

/** AllocationGroupOverlay._validate_order (Allocation.validate_order, 05.03) for batch `bi`'s proposed `order`. */
export function allocationOrderCheck(ctx: EngineContext, state: Dict, bi: number, order: readonly string[]): { valid: boolean; errors: string[] } {
  const phase = Number(state.meta?.phase);
  const pending = (phase === Phase.SHOOTING ? state.phase_state?.shooting?.pending_save_data : state.phase_state?.fight?.pending_melee_save_data) as Dict[] | null;
  const sd = Array.isArray(pending) ? pending[bi] : null;
  if (!sd) return { valid: false, errors: ['no pending saves'] };
  return validateOrder(buildGroups(buildAttachedAllocationUnit11e({ ctx, state } as never, String(sd.target_unit_id ?? ''), state).unit), order);
}

export interface SavesBatchPreview {
  targetId: string;
  defender: number;
  rolls: number[];
  failed: number;
  casualties: number;
  /** 'reroll': Command Re-roll offered on a failed die (shooting); 'pick': the defender picks casualties; 'done': nothing to choose */
  step: string;
  /** step 'reroll': the failed save dice (indices into rolls) a Command Re-roll may take */
  failedDice: number[];
  /** the Command Re-roll taken in this preview (decision `reroll`), else null */
  reroll: { die: number; original: number; new: number } | null;
  /** group id -> casualties to pick there / its locked (pre-wounded) models / its members (virtual model indices) */
  required: { [gid: string]: number };
  locked: { [gid: string]: number[] };
  members: { [gid: string]: number[] };
  candidates: number[];
  /** virtual model index -> the real model (RulesEngine._build_attached_allocation_unit_11e sources) */
  models: { [vi: number]: { unitId: string; modelId: string; label: string; wounds: number } };
}

/** The defender's pending saves rolled ahead with `seed` — the ALLOCATE_SAVES rng_seed they will be sent with. */
export interface SavesPreview {
  seed: number;
  /** SHOOTING: the first pending batch only (ALLOCATE_SAVES answers one); FIGHT: every pending melee batch (payload.allocations) */
  phase: number;
  defender: number;
  batches: SavesBatchPreview[];
  /** the re-roll decision this preview was built with: undefined = not yet made, null = Keep Rolls, n = re-roll die n */
  rerollDecision?: number | null;
  /** the defender's 05.03 group order per batch (AllocationGroupOverlay step 1); absent / null = the default order */
  orders?: ReadonlyArray<readonly string[] | null>;
}

/**
 * AllocationGroupOverlay's manual allocation, previewed: the save dice and the pick requirements exactly as
 * ALLOCATE_SAVES {rng_seed: seed} will roll them — src/damage/allocate-saves.ts startAllocation on a copy with the
 * phase's own RNG use: SHOOTING one GodotRng(seed) for the first batch (ShootingPhase allocateSavesSummaries), FIGHT
 * one GodotRng(seed) drawn through every pending melee batch in order on the unchanged state (processApplyMeleeSaves).
 * The defender's picks then go in casualty_picks (shooting) / allocations[i].casualty_picks (fight). null: no saves.
 */
export function savesPreview(ctx: EngineContext, state: Dict, seed: number, rerollDecision?: number | null, orders?: ReadonlyArray<readonly string[] | null>): SavesPreview | null {
  const phase = Number(state.meta?.phase);
  const pending = (phase === Phase.SHOOTING ? state.phase_state?.shooting?.pending_save_data : phase === Phase.FIGHT ? state.phase_state?.fight?.pending_melee_save_data : null) as Dict[] | null;
  if (!Array.isArray(pending) || pending.length === 0) return null;
  const work = structuredClone(state);
  const env = { ctx, state: work } as never;
  const rng = new GodotRng(BigInt(seed));
  const batches: SavesBatchPreview[] = [];
  for (const sd of phase === Phase.SHOOTING ? pending.slice(0, 1) : pending) {
    const targetId = String(sd.target_unit_id ?? '');
    const defender = Number(work.units?.[targetId]?.owner ?? 0);
    // ShootingPhase allocateSavesSummaries offers the save Command Re-roll (AllocationGroupOverlay step 2); the fight does not.
    const commandRerollAvailable = phase === Phase.SHOOTING && isCommandRerollAvailable(ctx, state as never, defender, targetId).available;
    const order = orders?.[batches.length] ?? null;
    const st = startAllocation(env, sd as never, defender, order ? { order: [...order] } : {}, work, rng, { commandRerollAvailable });
    if (!st.session || !st.batch) return null;
    let batch = st.batch;
    const failedDice = st.session.step === 'reroll' ? failedRollIndices(batch, st.session.current_rolls) : [];
    if (st.session.step === 'reroll' && rerollDecision !== undefined) {
      const r = rerollSave(env, st.session, rerollDecision, work, rng, {});
      if (!r.batch) return null;
      batch = r.batch;
    }
    const cr = st.session.command_reroll;
    const virt = buildAttachedAllocationUnit11e(env, targetId, work);
    const models: SavesBatchPreview['models'] = {};
    virt.sources.forEach((src, vi) => {
      const m = (work.units?.[src.unit_id]?.models ?? [])[src.model_index] ?? {};
      const name = String(work.units?.[src.unit_id]?.meta?.display_name ?? work.units?.[src.unit_id]?.meta?.name ?? src.unit_id);
      models[vi] = { unitId: src.unit_id, modelId: String(m.id ?? src.model_index), label: `${name} ${String(m.id ?? src.model_index)}`, wounds: Number(m.current_wounds ?? m.wounds ?? 0) };
    });
    const pick = st.session.pick;
    batches.push({
      targetId, defender, rolls: [...st.session.current_rolls], failed: Number(batch.saves_failed ?? 0), casualties: Number(batch.casualties ?? 0), step: st.session.step,
      failedDice, reroll: cr ? { die: cr.die_index, original: cr.original, new: cr.new } : null,
      required: pick?.required ?? {}, locked: pick?.locked ?? {}, members: pick?.members ?? {}, candidates: pick?.candidates ?? [], models,
    });
  }
  return { seed, phase, defender: batches[0]?.defender ?? 0, batches, ...(rerollDecision !== undefined ? { rerollDecision } : {}), ...(orders ? { orders } : {}) };
}

/** ALLOCATE_SAVES for a preview: the picks per batch (null / auto = the engine's Auto-pick), with the preview's seed. */
export function manualSavesAction(p: SavesPreview, picks: ReadonlyArray<readonly number[] | null>): Dict {
  const one = (i: number): Dict => ({
    ...(p.orders?.[i] ? { order: [...p.orders[i]!] } : {}),
    ...(p.batches[i]?.reroll ? { command_reroll: { die_index: p.batches[i].reroll!.die } } : {}),
    ...(p.batches[i]?.step === 'pick' && picks[i] ? { casualty_picks: [...picks[i]!].sort((a, b) => a - b) } : {}),
  });
  if (p.phase === Phase.FIGHT) return { type: 'ALLOCATE_SAVES', player: p.defender, payload: { rng_seed: p.seed, allocations: p.batches.map((_b, i) => one(i)) } };
  return { type: 'ALLOCATE_SAVES', player: p.defender, payload: { rng_seed: p.seed, ...one(0) } };
}

/** One unit of "Shoot All Remaining": every ranged weapon in range at its nearest eligible target. */
export interface AutoShootEntry {
  unitId: string;
  unitName: string;
  targetId: string;
  targetName: string;
  assignments: Array<{ weapon_id: string; target_unit_id: string; model_ids: string[] }>;
}

/**
 * ShootingController._build_auto_shoot_plan (T5-UX3): the units the phase offers SELECT_SHOOTER for (can shoot,
 * not shot, their own actor), minus the active shooter while its assignments are pending; target = the eligible
 * one with the closest model-to-model distance; one assignment per weapon in range, with every model carrying it.
 */
export function autoShootPlan(ctx: EngineContext, state: Dict, actions: readonly Dict[]): AutoShootEntry[] {
  const sh = state.phase_state?.shooting ?? {};
  const busy = String(sh.active_shooter_id ?? '') !== '' && (sh.pending_assignments ?? []).length > 0 ? String(sh.active_shooter_id) : '';
  const ids = [...new Set(actions.filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id ?? '')))].filter((id) => id !== '' && id !== busy);
  const env = previewEnv(ctx, state);
  const loadout = (ctx.data as Dict).loadout;
  const out: AutoShootEntry[] = [];
  for (const uid of ids) {
    const eligible = getEligibleTargets(uid, state as never, env.targeting as never) as Dict;
    let best = '';
    let bestD = Infinity;
    for (const tid of Object.keys(eligible))
      for (const a of alive(state.units?.[uid]))
        for (const b of alive(state.units?.[tid])) {
          const d = modelDistancePxState(a, b);
          if (d < bestD) {
            bestD = d;
            best = tid;
          }
        }
    if (best === '') continue;
    const byWeapon = new Map<string, string[]>();
    const uw = getUnitWeapons(uid, state as never, loadout) as { [modelId: string]: string[] };
    for (const m of Object.keys(uw)) for (const w of uw[m]) {
      const l = byWeapon.get(w) ?? [];
      if (!l.includes(m)) l.push(m);
      byWeapon.set(w, l);
    }
    const inRange = (eligible[best]?.weapons_in_range ?? []) as string[];
    // 04.01.03: one profile of each gun per model
    const assignments = oneProfilePerGun(ctx, state, uid, [...byWeapon].filter(([w]) => inRange.includes(w)).map(([w, ms]) => ({ weapon_id: w, target_unit_id: best, model_ids: ms })), { env });
    if (assignments.length === 0) continue;
    const meta = state.units?.[uid]?.meta ?? {};
    out.push({ unitId: uid, unitName: String(meta.display_name ?? meta.name ?? uid), targetId: best, targetName: String(eligible[best]?.unit_name ?? best), assignments });
  }
  return out;
}

/** RulesEngine.get_eligible_targets for the shooter: target unit ids. */
export function shootingTargets(ctx: EngineContext, state: Dict, shooterId: string): string[] {
  if (!shooterId) return [];
  return Object.keys(getEligibleTargets(shooterId, state as never, previewEnv(ctx, state).targeting as never));
}

/** ShootingController.TARGET_CHIP_COLORS (A gold, B sky blue, C magenta, D green, E orange, F lavender) */
export const TARGET_CHIP_COLORS = ['#ffc733', '#59ccff', '#ff73d9', '#8cff8c', '#ff8c4d', '#bfb3ff'];
/** a row's colour with no chip / several targets: Color(0.5, 0.85, 0.5) */
export const NO_CHIP_COLOR = '#80d980';

/**
 * ShootingController._refresh_target_chips: the activation's target letters, first-seen order over the pending
 * assignments, the confirmed ones and the weapon order; existing letters never change (the map is updated in place).
 */
export function updateChipLetters(state: Dict, letters: Map<string, string>): Map<string, string> {
  const L = (state.phase_state?.shooting ?? {}) as Dict;
  const sources = [L.pending_assignments, L.confirmed_assignments, (L.resolution_state as Dict | undefined)?.weapon_order];
  for (const src of sources) {
    for (const a of (Array.isArray(src) ? src : []) as Dict[]) {
      const tid = String(a?.target_unit_id ?? '');
      if (tid !== '' && !letters.has(tid)) letters.set(tid, String.fromCharCode(65 + (letters.size % 26)));
    }
  }
  return letters;
}

/** _chip_color */
export function chipColor(letters: Map<string, string>, targetId: string): string {
  const l = letters.get(targetId);
  return l ? TARGET_CHIP_COLORS[(l.charCodeAt(0) - 65) % TARGET_CHIP_COLORS.length] : NO_CHIP_COLOR;
}

/** _chip_prefix: "[A] ", '' without a chip */
export function chipPrefix(letters: Map<string, string>, targetId: string): string {
  const l = letters.get(targetId);
  return l ? `[${l}] ` : '';
}

/**
 * _refresh_weapon_row_split_text: a weapon row's target column, one part per slice "3→[A] Boyz, 2→[B] Nobz"; tinted
 * with the chip colour when it has one target. null = no slice ("(Click to Select)").
 */
export function weaponSliceText(state: Dict, weaponId: string, letters: Map<string, string>, name: (id: string) => string): { text: string; color: string } | null {
  const pend = ((state.phase_state?.shooting?.pending_assignments ?? []) as Dict[]).filter((a) => String(a.weapon_id ?? '') === weaponId);
  if (pend.length === 0) return null;
  const text = pend.map((a) => `${((a.model_ids ?? []) as unknown[]).length}→${chipPrefix(letters, String(a.target_unit_id))}${name(String(a.target_unit_id))}`).join(', ');
  return { text, color: pend.length === 1 ? chipColor(letters, String(pend[0].target_unit_id)) : NO_CHIP_COLOR };
}

/** The CURRENT TARGETS basket (_update_ui_state): "3× Shoota (AP0) → [A] Boyz" per pending slice, coloured by its chip. */
export function targetBasketRows(state: Dict, letters: Map<string, string>, weapon: (id: string) => { name: string; ap: number }, name: (id: string) => string): { text: string; color: string; weaponId: string; targetId: string }[] {
  return ((state.phase_state?.shooting?.pending_assignments ?? []) as Dict[]).map((a) => {
    const wid = String(a.weapon_id ?? '');
    const tid = String(a.target_unit_id ?? '');
    const w = weapon(wid);
    const n = ((a.model_ids ?? []) as unknown[]).length;
    return { text: `${n > 0 ? `${n}× ` : ''}${w.name} (AP${String(w.ap)}) → ${chipPrefix(letters, tid)}${name(tid)}`, color: chipColor(letters, tid), weaponId: wid, targetId: tid };
  });
}

/**
 * _report_no_eligible_targets: "✗ <unit> has no eligible targets:" and a reason per living enemy (6 at most, then
 * "…and N more"; "No enemy units on the board" when there is none).
 */
export function noTargetReport(ctx: EngineContext, state: Dict, unitId: string): { header: string; lines: string[] } {
  const r = ineligibilityReasons(ctx, state, unitId);
  const lines = r.reasons.length === 0 ? ['No enemy units on the board'] : r.reasons.slice(0, 6).map(String);
  if (r.reasons.length > 6) lines.push(`…and ${r.reasons.length - 6} more`);
  return { header: `✗ ${r.unit_name} has no eligible targets:`, lines };
}

/**
 * ShootingController._update_ui_state's Confirm button: "Confirm (N weapons, M unassigned)" while a weapon with a bearer
 * that could still fire is unaimed, "Confirm (N weapons)" otherwise, "Confirm Targets" with nothing assigned
 * (N = weapons with an assignment, M = _count_unassigned_weapons).
 */
export function confirmTargetsLabel(ctx: EngineContext, state: Dict, shooterId: string): string {
  const pend = (state.phase_state?.shooting?.pending_assignments ?? []) as Dict[];
  const n = new Set(pend.map((p) => String(p.weapon_id ?? ''))).size;
  if (n === 0) return 'Confirm Targets';
  const m = unassignedWeapons(ctx, state, shooterId);
  return m > 0 ? `Confirm (${n} weapons, ${m} unassigned)` : `Confirm (${n} weapons)`;
}

/**
 * _refresh_blocked_bearers_notice: "⚠ NOT EVERY MODEL CAN SHOOT" — per weapon row with blocked bearers
 * "▸ <weapon> — only F of T will shoot" / "(x no line of sight, y out of range) (<targets> | any eligible target)", and the
 * row's tooltip. Empty when every bearer can fire.
 */
export function blockedBearersNotice(ctx: EngineContext, state: Dict, shooterId: string, rows: readonly { weapon_id: string; name: string }[]): { weaponId: string; line: string; detail: string; tooltip: string }[] {
  const out: { weaponId: string; line: string; detail: string; tooltip: string }[] = [];
  if (shooterId === '') return out;
  for (const r of rows) {
    if (r.weapon_id === '') continue;
    const b = blockedBearers(ctx, state, shooterId, r.weapon_id);
    if (b.blocked <= 0) continue;
    const targetText = b.declared ? b.target_names.map(String).join(' / ') : 'any eligible target';
    const why: string[] = [];
    if (b.no_los > 0) why.push(`${b.no_los} no line of sight`);
    if (b.out_of_range > 0) why.push(`${b.out_of_range} out of range`);
    out.push({
      weaponId: r.weapon_id,
      line: `▸ ${r.name} — only ${b.firing} of ${b.total} will shoot`,
      detail: `${why.join(', ')} (${targetText})`,
      tooltip: `${b.blocked} of ${b.total} ${r.name} bearers cannot shoot ${targetText} (${why.join(', ')}). Only ${b.firing} will fire.`,
    });
  }
  return out;
}

/** _get_closest_range_inches: the closest living model pair, edge to edge, in inches; -1 when none */
export function closestRangeInches(state: Dict, fromId: string, toId: string): number {
  const a = ((state.units?.[fromId]?.models ?? []) as Dict[]).filter((m) => m.alive !== false);
  const b = ((state.units?.[toId]?.models ?? []) as Dict[]).filter((m) => m.alive !== false);
  let min = Infinity;
  for (const fm of a) for (const tm of b) min = Math.min(min, modelDistancePxState(fm, tm));
  return min === Infinity ? -1 : pxToInches(min);
}

/**
 * _refresh_quick_assign_buttons (P3-113 / B5): per eligible target "All → <name>  [12" T4 Sv3+ Inv4+ (5)]  ~3.2 dmg" —
 * the closest range, toughness, save, invulnerable save, living models, and the expected damage after saves of every
 * weapon in range — with the tooltip "Assign all usable weapons to <name> (12.0" away, 5 models, T4, Sv3+).
 * Expected total damage after saves: ~3.2".
 */
export function quickAssignLabels(ctx: EngineContext, state: Dict, shooterId: string): { [targetId: string]: { label: string; tooltip: string; expected: number } } {
  const out: { [targetId: string]: { label: string; tooltip: string; expected: number } } = {};
  if (!shooterId) return out;
  const env = previewEnv(ctx, state);
  const eligible = getEligibleTargets(shooterId, state as never, env.targeting as never) as { [id: string]: Dict };
  for (const tid of Object.keys(eligible)) {
    const unit = (state.units?.[tid] ?? {}) as Dict;
    const stats = (unit.meta?.stats ?? {}) as Dict;
    const t = Number(stats.toughness ?? 4);
    const sv = Number(stats.save ?? 4);
    const inv = Number(stats.invulnerable_save ?? 0);
    const alive = ((unit.models ?? []) as Dict[]).filter((m) => m.alive !== false).length;
    const name = String(eligible[tid]?.unit_name ?? tid);
    let suffix = `T${t} Sv${sv}+`;
    if (inv > 0) suffix += ` Inv${inv}+`;
    suffix += ` (${alive})`;
    const range = closestRangeInches(state, shooterId, tid);
    const rangeStr = range >= 0 ? `${range.toFixed(0)}"` : '?';
    let expected = 0;
    for (const wid of (eligible[tid]?.weapons_in_range ?? []) as unknown[]) {
      const fc = weaponExpectedDamage(ctx, state, shooterId, String(wid), tid);
      expected += Number(fc.expected_damage ?? 0) || 0;
    }
    out[tid] = {
      label: `All → ${name}  [${rangeStr} ${suffix}]  ~${expected.toFixed(1)} dmg`,
      tooltip: `Assign all usable weapons to ${name} (${Math.max(range, 0).toFixed(1)}" away, ${alive} models, T${t}, Sv${sv}+).\nExpected total damage after saves: ~${expected.toFixed(1)}`,
      expected,
    };
  }
  return out;
}

/**
 * _refresh_weapon_tree's sole-target auto-assign (+ _flush_pending_auto_assigns / _auto_assign_target): with exactly
 * one eligible target, every usable weapon row is aimed at it — only its bearers that reach it, auto_assigned (no
 * deferred unit_selected_to_shoot window, LV-2), engine-valid ones (F4). A weapon already aimed, or a declaration
 * already confirmed, is left alone. [] when there is nothing to do.
 */
export function soleTargetAutoAssigns(ctx: EngineContext, state: Dict, shooterId: string): Dict[] {
  if (!shooterId) return [];
  const L = (state.phase_state?.shooting ?? {}) as Dict;
  if (((L.confirmed_assignments ?? []) as unknown[]).length > 0) return [];
  const targets = shootingTargets(ctx, state, shooterId);
  if (targets.length !== 1) return [];
  const aimed = new Set(((L.pending_assignments ?? []) as Dict[]).map((a) => String(a.weapon_id ?? '')));
  const validate = shootingAssignValidator(ctx, state);
  const out: Dict[] = [];
  for (const row of previewWeaponRows(ctx, state, shooterId)) {
    if (row.weapon_id === '' || row.disabled || aimed.has(row.weapon_id)) continue;
    const payload = autoAssignSoleTarget(ctx, state, shooterId, row.weapon_id, targets[0], validate);
    if (payload) out.push({ type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload: { ...payload } });
  }
  return out;
}

export interface ForecastCard {
  weaponId: string;
  targetId: string;
  /** "<weapon> vs <target>" parts */
  weapon: string;
  target: string;
  /** "T4  Sv3+  Inv4+  FNP5+" */
  def: string;
  /** Atk / Hit / Wnd / Fail: value and bar fill (0..1) */
  bars: { label: string; value: number; pct: number; color: string }[];
  damage: number;
  /** null below 0.1 */
  kills: number | null;
  tags: string[];
}

/**
 * _update_damage_preview (P3-114 "⚔ FORECAST"): the weapon at its assigned target (else the first eligible one), the
 * declared bearers only (all of them before any is declared); null without a target or a preview.
 */
export function weaponForecastCard(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string): ForecastCard | null {
  if (!shooterId || !weaponId) return null;
  const pend = (state.phase_state?.shooting?.pending_assignments ?? []) as Dict[];
  let targetId = '';
  for (const a of pend) if (String(a.weapon_id ?? '') === weaponId) targetId = String(a.target_unit_id ?? '');
  if (targetId === '') targetId = shootingTargets(ctx, state, shooterId)[0] ?? '';
  if (targetId === '') return null;
  const slice = assignedBearerCount(pend as never, weaponId, targetId);
  const r = weaponExpectedDamage(ctx, state, shooterId, weaponId, targetId, { modelCountOverride: slice > 0 ? slice : -1 });
  if (!r || Object.keys(r).length === 0) return null;
  const num = (k: string): number => Number(r[k] ?? 0) || 0;
  let def = `T${num('toughness')}  Sv${num('save_stat')}+`;
  if (num('invuln') > 0) def += `  Inv${num('invuln')}+`;
  if (num('fnp') > 0) def += `  FNP${num('fnp')}+`;
  const max = Math.max(num('total_attacks'), 1);
  const kills = num('expected_models_killed');
  return {
    weaponId,
    targetId,
    weapon: String(r.weapon_name ?? weaponId),
    target: String(r.target_name ?? targetId),
    def,
    bars: [
      { label: 'Atk', value: num('total_attacks'), pct: 1, color: '#EBE1C7' },
      { label: 'Hit', value: num('expected_hits'), pct: num('expected_hits') / max, color: '#88CC88' },
      { label: 'Wnd', value: num('expected_wounds'), pct: num('expected_wounds') / max, color: '#CCCC88' },
      { label: 'Fail', value: num('expected_unsaved'), pct: num('expected_unsaved') / max, color: '#CC8888' },
    ],
    damage: num('expected_damage'),
    kills: kills >= 0.1 ? kills : null,
    tags: ((r.active_tags ?? []) as unknown[]).map(String),
  };
}

/** _make_bar: 8 cells, filled = floor(clamp(pct) * 8) */
export function forecastBar(pct: number): { filled: string; empty: string } {
  const f = Math.trunc(Math.min(1, Math.max(0, pct)) * 8);
  return { filled: '█'.repeat(f), empty: '░'.repeat(8 - f) };
}

/**
 * _update_aggregate_damage_preview ("⚔ COMBINED FORECAST"): per target "<name>  (T4 Sv3+ Inv4+ FNP5+ 3W 5 alive)", a
 * "▸ <weapon>: 2.1 dmg ≈1 kills" line per weapon, "→ 4.0 total dmg  ≈1.3 kills"; "Grand Total" with 2+ targets.
 * null when nothing is assigned.
 */
export function combinedForecast(ctx: EngineContext, state: Dict, shooterId: string): { targets: { id: string; name: string; def: string; weapons: string[]; total: string }[]; grand: string | null } | null {
  if (!shooterId) return null;
  const agg = aggregateForecast(ctx, state, shooterId);
  if (agg === null) return null;
  const targets = agg.targets.map((td) => {
    const def = [`T${Number(td.toughness)}`, `Sv${Number(td.save)}+`];
    if (Number(td.invuln) > 0) def.push(`Inv${Number(td.invuln)}+`);
    if (Number(td.fnp) > 0) def.push(`FNP${Number(td.fnp)}+`);
    def.push(`${Number(td.wounds_per_model)}W`, `${td.alive} alive`);
    return {
      id: td.target_id,
      name: String(td.name),
      def: def.join(' '),
      weapons: td.weapons.map((w) => `▸ ${String(w.name)}: ${w.dmg.toFixed(1)} dmg${w.kills >= 0.1 ? ` ≈${w.kills.toFixed(0)} kills` : ''}`),
      total: `→ ${td.total_dmg.toFixed(1)} total dmg${td.total_kills >= 0.1 ? `  ≈${td.total_kills.toFixed(1)} kills` : ''}`,
    };
  });
  const grand = agg.targets.length > 1 ? `Grand Total: ${agg.grand_total_dmg.toFixed(1)} dmg${agg.grand_total_kills >= 0.1 ? `  ≈${agg.grand_total_kills.toFixed(1)} kills` : ''}` : null;
  return { targets, grand };
}

/** WeaponKeywordIcons: badge colours (KEYWORD_COLORS), labels (KEYWORD_LABELS) and descriptions (KEYWORD_NAMES) */
export const WEAPON_KEYWORDS: { [key: string]: { label: string; color: string; desc: string } } = {
  torrent: { label: 'T', color: '#ff661a', desc: 'TORRENT – Auto-hits, no hit roll needed' },
  one_shot: { label: '1', color: '#999999', desc: 'ONE SHOT – Can only fire once per battle' },
  pistol: { label: 'P', color: '#4d99ff', desc: 'PISTOL – Can fire in Engagement Range' },
  assault: { label: 'A', color: '#ff3333', desc: 'ASSAULT – Can fire after Advancing' },
  heavy: { label: 'H', color: '#e6bf00', desc: 'HEAVY – +1 to hit if Remained Stationary' },
  rapid_fire: { label: 'RF', color: '#33cc33', desc: 'RAPID FIRE – Extra attacks at half range' },
  lethal_hits: { label: 'LH', color: '#ffd600', desc: 'LETHAL HITS – Unmodified 6 to hit auto-wounds' },
  sustained_hits: { label: 'SH', color: '#cc66ff', desc: 'SUSTAINED HITS – Bonus hits on critical hits' },
  devastating_wounds: { label: 'DW', color: '#ff004d', desc: 'DEVASTATING WOUNDS – Mortal wounds on critical wound rolls' },
  blast: { label: 'B', color: '#ff9900', desc: 'BLAST – Bonus attacks vs larger units' },
};

/**
 * WeaponKeywordIcons.get_weapon_keywords / get_keyword_tooltip for a weapon row: the badge strip (T/1/P/A/H/RF/LH/SH/
 * DW/B, in that order) and the tooltip, one description per keyword ("RAPID FIRE 1 – Extra 1 attacks at half range",
 * "SUSTAINED HITS 1 – ..." carry their value).
 */
export function weaponKeywordBadges(row: { is_torrent: boolean; is_one_shot: boolean; is_pistol: boolean; is_assault: boolean; is_heavy: boolean; rapid_fire_value: number; has_lethal_hits: boolean; sustained_hits_display: string; has_devastating_wounds: boolean; is_blast: boolean }): { badges: { key: string; label: string; color: string }[]; tooltip: string } {
  const keys: string[] = [];
  if (row.is_torrent) keys.push('torrent');
  if (row.is_one_shot) keys.push('one_shot');
  if (row.is_pistol) keys.push('pistol');
  if (row.is_assault) keys.push('assault');
  if (row.is_heavy) keys.push('heavy');
  if (row.rapid_fire_value > 0) keys.push('rapid_fire');
  if (row.has_lethal_hits) keys.push('lethal_hits');
  if (row.sustained_hits_display !== '') keys.push('sustained_hits');
  if (row.has_devastating_wounds) keys.push('devastating_wounds');
  if (row.is_blast) keys.push('blast');
  const lines = keys.map((k) => {
    if (k === 'rapid_fire') return `RAPID FIRE ${row.rapid_fire_value} – Extra ${row.rapid_fire_value} attacks at half range`;
    if (k === 'sustained_hits') return `SUSTAINED HITS ${row.sustained_hits_display} – Bonus hits on critical hits`;
    return WEAPON_KEYWORDS[k].desc;
  });
  return { badges: keys.map((k) => ({ key: k, label: WEAPON_KEYWORDS[k].label, color: WEAPON_KEYWORDS[k].color })), tooltip: lines.join('\n') };
}

/** _refresh_weapon_tree's green tint: a usable PISTOL while engaged, a usable ASSAULT weapon after Advancing */
export function weaponRowTinted(state: Dict, shooterId: string, row: { is_pistol: boolean; is_assault: boolean; disabled: boolean }): boolean {
  const flags = (state.units?.[shooterId]?.flags ?? {}) as Dict;
  if (row.disabled) return false;
  return (flags.in_engagement === true && row.is_pistol) || (flags.advanced === true && row.is_assault);
}

export interface ShooterRow {
  id: string;
  /** "Boyz + Warboss (11) [ACTIVE]" */
  label: string;
  tag: 'ACTIVE' | 'SHOT' | 'ACTION' | '';
}

/**
 * _refresh_unit_list ("SELECT SHOOTER"): the current player's units that can shoot (or already shot), attached
 * CHARACTERs in their bodyguard's row ("+ <character>", living models counted in), tagged [ACTIVE] / [SHOT] / [ACTION].
 * Unless showAll, a unit with no eligible target and no mission action is hidden (never a unit that shot or the active
 * shooter); hidden = how many ("Show all units (N hidden)").
 */
export function shooterList(ctx: EngineContext, state: Dict, showAll: boolean): { rows: ShooterRow[]; hidden: number } {
  const rows: ShooterRow[] = [];
  let hidden = 0;
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return { rows, hidden };
  const st = structuredClone(state);
  const sp = shootingFor(ctx, st as never, null);
  const player = sp.currentPlayer();
  const shot = (sp.L.units_that_shot ?? []) as string[];
  const active = String(sp.L.active_shooter_id ?? '');
  const alive = (u: Dict | undefined): number => ((u?.models ?? []) as Dict[]).filter((m) => m.alive !== false).length;
  const units = new Map(sp.unitsForPlayer(player) as Iterable<[string, Dict]>);
  for (const [id, unit] of units) {
    if (sp.shootingActorFor(id) !== id) continue;
    if (!(sp.canUnitShoot(unit) || shot.includes(id))) continue;
    if (!showAll && !shot.includes(id) && id !== active && !sp.unitHasShootingPhaseActivity(id)) {
      hidden++;
      continue;
    }
    const meta = (unit.meta ?? {}) as Dict;
    let label = String(meta.display_name ?? meta.name ?? id);
    let count = alive(unit);
    for (const cid of attachedCharacterIds(id, st as never)) {
      const cu = units.get(String(cid)) ?? (st.units?.[String(cid)] as Dict | undefined);
      if (!cu || alive(cu) <= 0) continue;
      if (sp.shootingActorFor(String(cid)) !== id) continue;
      const cm = (cu.meta ?? {}) as Dict;
      label += ` + ${String(cm.display_name ?? cm.name ?? cid)}`;
      count += alive(cu);
    }
    label += ` (${count})`;
    let tag: ShooterRow['tag'] = '';
    if (shot.includes(id)) tag = String(unit.flags?.performed_action ?? '') !== '' ? 'ACTION' : 'SHOT';
    else if (id === active) tag = 'ACTIVE';
    if (tag) label += ` [${tag}]`;
    rows.push({ id, label, tag });
  }
  return { rows, hidden };
}

/**
 * WeaponOrderDialog for a board that shows its own prompts (the kit host shows ui-kit's weaponOrderRequest): the
 * phase waits for the weapon order (resolution_state.phase awaiting_weapon_order) -> one row per weapon type in the
 * confirmed order ("<weapon> (xN) → <targets>"), "Start Sequence" (one weapon at a time), "Fast Roll All" (all at once;
 * RESOLVE_WEAPON_SEQUENCE fast_roll) and "Change Targets" (CANCEL_WEAPON_ORDER). null when the order is not asked.
 */
export function weaponOrderDialog(state: Dict, unitName: (id: string) => string, weaponName: (id: string) => string): { shooter: string; hint: string; rows: { weaponId: string; text: string }[]; buttons: { id: string; label: string; tooltip: string; action: Dict }[] } | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  const L = (state.phase_state?.shooting ?? {}) as Dict;
  const rs = (L.resolution_state ?? {}) as Dict;
  if (String(rs.phase ?? '') !== 'awaiting_weapon_order') return null;
  const shooter = String(L.active_shooter_id ?? '');
  const assignments = (Array.isArray(rs.assignments) ? rs.assignments : []) as Dict[];
  if (shooter === '' || assignments.length === 0) return null;
  const groups = new Map<string, { count: number; targets: string[] }>();
  for (const a of assignments) {
    const w = String(a.weapon_id ?? '');
    const g = groups.get(w) ?? { count: 0, targets: [] };
    g.count += ((a.model_ids ?? []) as unknown[]).length;
    const t = String(a.target_unit_id ?? '');
    if (!g.targets.includes(t)) g.targets.push(t);
    groups.set(w, g);
  }
  const rows = [...groups].map(([w, g]) => ({ weaponId: w, text: `${weaponName(w)} (x${g.count}) → ${g.targets.map(unitName).join(', ')}` }));
  const mk = (fast: boolean): Dict => ({ type: 'RESOLVE_WEAPON_SEQUENCE', actor_unit_id: shooter, payload: { weapon_order: structuredClone(assignments), fast_roll: fast } });
  return {
    shooter,
    hint: 'Weapons resolve in the order shown.',
    rows,
    buttons: [
      { id: 'weapon-order-sequence', label: 'Start Sequence', tooltip: 'Resolve weapons one at a time in the order shown', action: mk(false) },
      { id: 'weapon-order-fast', label: 'Fast Roll All', tooltip: 'Resolve all weapons simultaneously (skip ordering)', action: mk(true) },
      { id: 'weapon-order-cancel', label: 'Change Targets', tooltip: 'Back to the target assignments', action: { type: 'CANCEL_WEAPON_ORDER', actor_unit_id: shooter } },
    ],
  };
}

/** _count_unassigned_weapons: the "Apply to N Remaining Weapons" count (0 = the button stays hidden) */
export function applyToAllCount(ctx: EngineContext, state: Dict, shooterId: string): number {
  return shooterId === '' ? 0 : unassignedWeapons(ctx, state, shooterId);
}

/**
 * _on_apply_to_all_pressed (planBulkAssign apply_to_all): ASSIGN_TARGET of every weapon not aimed yet at `targetId`,
 * only its bearers that reach it, engine-valid ones; null when the target is no longer eligible.
 */
export function applyToAllActions(ctx: EngineContext, state: Dict, shooterId: string, targetId: string): Dict[] | null {
  const plan = planBulkAssign(ctx, state, shooterId, targetId, { mode: 'apply_to_all', validate: shootingAssignValidator(ctx, state) });
  return plan === null ? null : plan.payloads.map((p) => ({ type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload: p }));
}

/** ShootingController quick-assign ("All → target") as ASSIGN_TARGET actions; [] when the target is not eligible. */
export function shootingAssignActions(ctx: EngineContext, state: Dict, shooterId: string, targetId: string): Dict[] {
  const plan = planBulkAssign(ctx, state, shooterId, targetId, { mode: 'quick_assign', validate: shootingAssignValidator(ctx, state) });
  return (plan?.payloads ?? []).map((p) => ({ type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload: p }));
}

// ------------------------------------------------------------------ seats (networked)

/** The actions a seat may take: unit actions of its own units, and phase-level ones (the room refuses the rest anyway). */
/** FIGHT actions that carry neither a player nor a unit but belong to the active fighter's owner (the room's FIGHTER_OWNED_ACTIONS). */
const FIGHTER_OWNED_ACTIONS = ['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'USE_FIGHT_REROLL', 'CANCEL_FIGHTER_SELECTION', 'ASSIGN_ATTACKS_UI', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'];

/** The saves actions that name neither a player nor a unit: the shooting / melee defender's. */
const SAVE_ACTIONS = new Set(['APPLY_SAVES', 'APPLY_MELEE_SAVES', 'ALLOCATE_SAVES']);

/** The player who rolls the pending saves (SHOOTING pending_save_data / FIGHT pending_melee_save_data): the owner of the first batch's target; 0 = none. */
export function pendingSavesDefender(state: Dict): number {
  const phase = Number(state.meta?.phase);
  const pending = (phase === Phase.SHOOTING ? state.phase_state?.shooting?.pending_save_data : phase === Phase.FIGHT ? state.phase_state?.fight?.pending_melee_save_data : null) as Dict[] | null;
  const target = Array.isArray(pending) && pending.length > 0 ? String(pending[0]?.target_unit_id ?? '') : '';
  return target !== '' && state.units?.[target] ? Number(state.units[target].owner ?? 0) : 0;
}

export function seatActions(state: Dict, actions: readonly Dict[], seat: number | undefined): Dict[] {
  if (seat === undefined || seat === 0) return [...actions];
  const units = state.units ?? {};
  const active = Number(state.meta?.active_player ?? 0);
  // FIGHT: the active fighter (often NOT the active player's: alternating fights) and the staged reveal's defender
  const fight = Number(state.meta?.phase) === Phase.FIGHT ? (state.phase_state?.fight ?? {}) : {};
  const fighter = String(fight.active_fighter_id ?? '');
  const fighterOwner = fighter !== '' && units[fighter] ? Number(units[fighter].owner) : 0;
  const staged = fight.staged_fight_state ?? {};
  const revealing = ['hits_pending', 'wounds_pending'].includes(String(staged.stage ?? ''));
  const assignment = revealing ? ((staged.assignments ?? []) as Dict[])[Number(staged.current_index ?? 0)] : undefined;
  const target = String(assignment?.target ?? assignment?.target_unit_id ?? assignment?.target_id ?? '');
  const defender = target !== '' && units[target] ? Number(units[target].owner) : 0;
  const saveDefender = pendingSavesDefender(state);
  return actions.filter((a) => {
    // an action that names its player is that player's (END_CONSOLIDATION "End Player 1's consolidation")
    if (a.player !== undefined && a.player !== null && a.player !== '') return Number(a.player) === seat;
    const u = String(a.actor_unit_id ?? a.unit_id ?? '');
    if (u !== '' && units[u] !== undefined) return Number(units[u].owner) === seat;
    const t = String(a.type ?? '');
    // the staged reveal (hits / wounds shown before the next step): the fighter's owner or the defender continues
    // (the room's stagedRevealDefender: an AI attacker's reveal waits on the human defender)
    if (revealing && (t === 'CONTINUE_TO_WOUNDS' || t === 'CONTINUE_TO_SAVES')) return seat === fighterOwner || seat === defender || (fighterOwner === 0 && defender === 0);
    // the saves (no player, no unit): the defender's (the owner of the unit the pending saves are for; Y6's hot-seat
    // fight e2e: APPLY_MELEE_SAVES went to the active player, so the defender's screen offered nothing)
    if (SAVE_ACTIONS.has(t) && saveDefender !== 0) return seat === saveDefender;
    // the active fighter's own steps go to its owner
    if (fighterOwner !== 0 && FIGHTER_OWNED_ACTIONS.includes(t)) return seat === fighterOwner;
    // phase-level (END_SHOOTING, ...): the active player's
    return active === 0 || active === seat;
  });
}

/**
 * The action Godot's ShootingController sends by itself for the local human seat (null: none now).
 * Board behaviour, not a rule: the phase accepts these from any client, Godot's controller makes them.
 *  - ShootingPhase._auto_continue_next_weapon (a Fast Roll All between weapons) -> CONTINUE_SEQUENCE.
 *  - _activate_resolution_dock / _dock_auto_start_single_weapon: confirmed targets awaiting a weapon
 *    order with ONE weapon type -> RESOLVE_WEAPON_SEQUENCE {weapon_order: the assignments, fast_roll: false}.
 *  - _refresh_unit_list's auto-select (phase entry, and after each action): no active shooter, no
 *    pending stratagem window / follow-up decider -> SELECT_SHOOTER {payload: {auto_selected: true}}
 *    for the first row of the shooter list (the player's units in order, attached CHARACTERs in their
 *    bodyguard's row) that has not shot, can shoot and has an eligible target.
 * `isHuman(player)`: the controller acts for a human active player only (networked: the local seat).
 * Reads a copy of the state (the eligibility queries stamp loadouts, as Godot's list refresh does).
 */
export function shootingAutoAction(ctx: EngineContext, state: Dict, isHuman: (player: number) => boolean, opts: { autoSelect?: boolean } = {}): Dict | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  const st = structuredClone(state);
  const sp = shootingFor(ctx, st as never, null);
  const player = sp.currentPlayer();
  if (!isHuman(player)) return null;
  const rs = (sp.L.resolution_state ?? {}) as Dict;
  // ShootingPhase._auto_continue_next_weapon (ShootingPhase.gd:7801-7811, call_deferred after a Fast Roll All weapon's
  // saves): sequential_staged with auto_continue, between weapons (the engine returns it as result.continuation,
  // which a networked / hot-seat client never sees) -> CONTINUE_SEQUENCE.
  if (String(rs.mode ?? '') === 'sequential_staged' && rs.auto_continue === true) {
    const idx = Number(rs.current_index ?? 0);
    const order = (Array.isArray(rs.weapon_order) ? rs.weapon_order : []) as Dict[];
    const between = idx < order.length && (sp.L.pending_save_data ?? []).length === 0 && String(rs.stage ?? '') === '' && !hasPendingStratagemWindow(st as never) && getPendingStratagemWindowDecider(st as never) === 0;
    if (between && sp.validate({ type: 'CONTINUE_SEQUENCE' } as never).valid !== false) return { type: 'CONTINUE_SEQUENCE' };
  }
  if (String(rs.phase ?? '') === 'awaiting_weapon_order') {
    const order = (Array.isArray(rs.assignments) ? rs.assignments : []) as Dict[];
    const kinds = new Set(order.map((a) => String(a.weapon_id ?? '')));
    return kinds.size === 1 ? { type: 'RESOLVE_WEAPON_SEQUENCE', payload: { weapon_order: structuredClone(order), fast_roll: false } } : null;
  }
  if (opts.autoSelect === false) return null;
  if (String(sp.L.active_shooter_id ?? '') !== '') return null;
  if (hasPendingStratagemWindow(st as never) || getPendingStratagemWindowDecider(st as never) > 0) return null;
  const shot = (sp.L.units_that_shot ?? []) as string[];
  for (const [id, unit] of sp.unitsForPlayer(player)) {
    if (sp.shootingActorFor(id) !== id) continue;
    if (!sp.canUnitShoot(unit)) continue;
    if (shot.includes(id)) continue;
    if (!sp.hasEligibleTargets(id)) continue;
    return { type: 'SELECT_SHOOTER', actor_unit_id: id, payload: { auto_selected: true } };
  }
  return null;
}

/**
 * The Rapid Ingress unit waiting to be set up (MovementPhase._rapid_ingress_unit_id after
 * USE_RAPID_INGRESS) and the player placing it; null when none. Godot opens its placement dialog
 * from the phase's signal; the phase does not list PLACE_RAPID_INGRESS_REINFORCEMENT as available.
 */
export function rapidIngressPending(state: Dict): { unitId: string; player: number } | null {
  const m = state.phase_state?.movement ?? {};
  const u = String(m._rapid_ingress_unit_id ?? '');
  if (u === '' || !state.units?.[u]) return null;
  return { unitId: u, player: Number(m._rapid_ingress_player ?? state.units[u].owner ?? 0) };
}

// ------------------------------------------------------------------ CHARGE

/**
 * A click on a row of the Charge targets list (ChargeController._on_target_list_gui_input): the row's OWN target id
 * (its item metadata) — Ctrl / Cmd / Shift toggles that row in or out of a multi-charge, a plain click picks it alone.
 * Unlike a tap on the board (_resolve_click_target), a row is never resolved to a bodyguard: an attached CHARACTER
 * listed in its own row (a Blade Champion leading Custodian Guard) is its own item, so picking the bodyguard and then
 * Ctrl-picking the character's row keeps both (it used to toggle the bodyguard off again: Y1's human-game g70 gap).
 */
export function chargeRowPick(chosen: readonly string[], target: string, additive: boolean): string[] {
  if (!additive) return [target];
  return chosen.includes(target) ? chosen.filter((t) => t !== target) : [...chosen, target];
}

/** Enemy units the unit may declare a charge against (ChargePhase eligible targets). */
export function chargeTargets(ctx: EngineContext, state: Dict, unitId: string): string[] {
  return Object.keys(eligibleTargetsForUnit(chargeEnv(ctx, state as never), unitId, Number(state.meta?.active_player ?? 0)));
}

/** A whole-unit charge move: APPLY_CHARGE_MOVE (straight per-model paths) + COMPLETE_UNIT_CHARGE. */
export function chargeMoveActions(state: Dict, unitId: string, dx: number, dy: number, only?: ModelFilter): Dict[] {
  const paths: Dict = {};
  for (const m of alive(state.units?.[unitId])) if (pick(only, unitId, m)) paths[String(m.id)] = [[Number(m.position.x), Number(m.position.y)], [Number(m.position.x) + dx, Number(m.position.y) + dy]];
  // 11e (ChargeController ISS-049 _infer_11e_targets_from_moves): the targets the models end engaged with
  const inferred = chargeTargetsFromMoves(state as never, unitId, paths);
  return [
    { type: 'APPLY_CHARGE_MOVE', actor_unit_id: unitId, payload: { per_model_paths: paths, ...(inferred.length ? { target_unit_ids: inferred } : {}) } },
    { type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: unitId },
  ];
}

/** ChargeController.SNAP_ANGLE_SWEEP_DEG: approach-direction offsets tried in order (most direct first). */
export const SNAP_ANGLE_SWEEP_DEG = [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120, 135, -135, 150, -150, 165, -165, 180];
const SNAP_GAPS_INCHES = [0, 0.25, 0.5, 0.9];
/** Measurement.base_radius_px (the circle of base_mm). */
const baseRadiusPx = (m: Dict): number => (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);

export interface SnapResult {
  /** APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE for the models placed (null: none could move) */
  actions: Dict[] | null;
  /** models placed in (or within 0.9" of) base contact / moved as close as they could / left where they are */
  contact: string[];
  closest: string[];
  unplaced: string[];
}

/**
 * ChargeController._on_auto_path_charge ("Snap to Contact", T-092): every model of the charging unit (and its
 * attached characters) goes to the nearest declared target in base-to-base contact — else a 0.25 / 0.5 / 0.9"
 * gap — sweeping the approach angle when the straight spot is taken; a spot must pass the engine's per-model
 * drop check (preview chargeModelDrop: distance, overlap, terrain, direction, board) with the models placed so
 * far, and not end in engagement range of a non-target enemy. No spot: as close as the charge allows
 * (_find_closest_charge_position, straight at the nearest target). The phase judges the whole move on dispatch.
 */
export function snapToContact(ctx: EngineContext, state: Dict, unitId: string): SnapResult {
  const out: SnapResult = { actions: null, contact: [], closest: [], unplaced: [] };
  const unit = state.units?.[unitId];
  if (!unit) return out;
  const pend = pendingCharge(state as never, unitId);
  const targets = (((pend.targets ?? []) as string[]).length ? pend.targets : pend.selectable_targets ?? []) as string[];
  if (targets.length === 0) return out;
  const work = structuredClone(state);
  const owner = Number(unit.owner);
  const er = engagementRangeInches(Number(state.meta?.edition ?? 11) as never) * 40;
  const tps: Array<{ x: number; y: number; r: number }> = [];
  for (const t of targets) for (const m of alive(state.units?.[t])) tps.push({ x: Number(m.position.x), y: Number(m.position.y), r: baseRadiusPx(m) });
  const others: Array<{ x: number; y: number; r: number }> = [];
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (Number(u.owner) === owner || targets.includes(id)) continue;
    for (const m of alive(u)) others.push({ x: Number(m.position.x), y: Number(m.position.y), r: baseRadiusPx(m) });
  }
  if (tps.length === 0) return out;
  const nearOther = (p: { x: number; y: number }, r: number): boolean => others.some((o) => Math.hypot(o.x - p.x, o.y - p.y) - o.r - r <= er);
  const maxPx = Number(pend.distance ?? 0) * 40;
  const paths: Dict = {};
  const rows: Array<{ key: string; src: string; idx: number }> = [];
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) ((state.units?.[id]?.models ?? []) as Dict[]).forEach((m, idx) => {
    if (m && m.alive !== false && m.position) rows.push({ key: id === unitId ? String(m.id) : `${id}:${String(m.id)}`, src: id, idx });
  });
  const ok = (key: string, from: { x: number; y: number }, to: { x: number; y: number }): boolean => chargeModelDrop(ctx, work as never, unitId, key, [from, to], targets).ok;
  for (const row of rows) {
    const m = work.units[row.src].models[row.idx];
    const from = { x: Number(m.position.x), y: Number(m.position.y) };
    const r = baseRadiusPx(m);
    const sorted = [...tps].sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y));
    let at: { x: number; y: number } | null = null;
    search: for (const gap of SNAP_GAPS_INCHES)
      for (const t of sorted) {
        let dx = t.x - from.x;
        let dy = t.y - from.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) [dx, dy] = [1, 0];
        else [dx, dy] = [dx / len, dy / len];
        const d = t.r + r + gap * 40;
        for (const deg of SNAP_ANGLE_SWEEP_DEG) {
          const a = (deg * Math.PI) / 180;
          const c = { x: t.x - (dx * Math.cos(a) - dy * Math.sin(a)) * d, y: t.y - (dx * Math.sin(a) + dy * Math.cos(a)) * d };
          if (Math.hypot(c.x - from.x, c.y - from.y) > maxPx + 0.5) continue;
          if (nearOther(c, r) || !ok(row.key, from, c)) continue;
          at = c;
          break search;
        }
      }
    if (at) out.contact.push(row.key);
    else {
      // as close as the charge allows, straight at the nearest target model
      const t = sorted[0];
      const len = Math.hypot(t.x - from.x, t.y - from.y);
      const reach = Math.min(maxPx, Math.max(0, len - t.r - r));
      for (let f = 1; f > 0.04 && !at; f -= 0.05) {
        const c = { x: from.x + ((t.x - from.x) / len) * reach * f, y: from.y + ((t.y - from.y) / len) * reach * f };
        if (!nearOther(c, r) && ok(row.key, from, c)) at = c;
      }
      if (at) out.closest.push(row.key);
      else out.unplaced.push(row.key);
    }
    if (at) {
      // the spot exactly as checked (as Godot sends it): rounding a base-contact spot can push it into the target's base,
      // which the phase then refuses as an overlap (taktikal_brigade: 0.005 px)
      paths[row.key] = [[from.x, from.y], [at.x, at.y]];
      m.position = { ...m.position, x: at.x, y: at.y };
    }
  }
  // 11e: the move carries the targets its models end engaged with (_infer_11e_targets_from_moves, ISS-049)
  const inferred = chargeTargetsFromMoves(state as never, unitId, paths);
  if (Object.keys(paths).length) out.actions = [{ type: 'APPLY_CHARGE_MOVE', actor_unit_id: unitId, payload: { per_model_paths: paths, ...(inferred.length ? { target_unit_ids: inferred } : {}) } }, { type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: unitId }];
  return out;
}

/**
 * ChargePhase's Heroic Intervention move in progress (15.11: the defender's unit, after USE_HEROIC_INTERVENTION),
 * or null: heroic_intervention_unit_id + heroic_intervention_pending_charge {targets, mode, distance}.
 */
export function heroicInterventionMove(state: Dict): { unitId: string; player: number; mode: string; distance: number; targets: string[] } | null {
  if (Number(state.meta?.phase) !== Phase.CHARGE) return null;
  const l = state.phase_state?.charge ?? {};
  const unitId = String(l.heroic_intervention_unit_id ?? '');
  const pend = l.heroic_intervention_pending_charge ?? {};
  if (unitId === '' || !state.units?.[unitId] || Object.keys(pend).length === 0) return null;
  return { unitId, player: Number(l.heroic_intervention_player ?? state.units[unitId].owner ?? 0), mode: String(pend.mode ?? ''), distance: Number(pend.distance ?? 0), targets: ((pend.targets ?? []) as unknown[]).map(String) };
}

/** APPLY_HEROIC_INTERVENTION_MOVE for the HI unit translated by (dx, dy) (ChargeController's HI drag + Confirm). */
export function heroicInterventionMoveAction(state: Dict, unitId: string, dx: number, dy: number, only?: ModelFilter): Dict {
  const hi = heroicInterventionMove(state);
  const paths: Dict = {};
  for (const m of alive(state.units?.[unitId])) if (pick(only, unitId, m)) paths[String(m.id)] = [[Number(m.position.x), Number(m.position.y)], [Number(m.position.x) + dx, Number(m.position.y) + dy]];
  return { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: unitId, player: hi?.player ?? 0, payload: { per_model_paths: paths } };
}

// ------------------------------------------------------------------ FIGHT

/** PILE_IN / CONSOLIDATE of the whole unit (+ attached characters) by (dx, dy): movements keyed index / charId:index. */
export function fightMoveAction(state: Dict, type: 'PILE_IN' | 'CONSOLIDATE', unitId: string, dx: number, dy: number, only?: ModelFilter): Dict {
  const movements: Dict = {};
  for (const id of [unitId, ...attachedCharacters(state, unitId)]) {
    const models = Array.isArray(state.units?.[id]?.models) ? state.units[id].models : [];
    models.forEach((m: Dict, i: number) => {
      if (!m || m.alive === false || !m.position || !pick(only, id, m)) return;
      movements[id === unitId ? String(i) : `${id}:${i}`] = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
    });
  }
  return { type, actor_unit_id: unitId, unit_id: unitId, movements };
}

/** The fighter's melee weapon ids (RulesEngine.get_unit_melee_weapons names -> _generate_weapon_id), first-seen order. */
export function meleeWeaponIds(ctx: EngineContext, state: Dict, unitId: string): Array<{ id: string; name: string }> {
  const work = structuredClone(state); // get_unit_melee_weapons resolves loadouts in place
  const per = getUnitMeleeWeapons(unitId, work as never, (ctx.data as Dict).loadout);
  const seen = new Map<string, string>();
  for (const names of Object.values(per)) for (const n of names as unknown[]) {
    const name = String(n);
    const id = generateWeaponId(name, 'Melee');
    if (!seen.has(id)) seen.set(id, name);
  }
  return [...seen].map(([id, name]) => ({ id, name }));
}

// ------------------------------------------------------------------ windows

export interface PendingWindowView {
  player: number;
  windowId: string;
  offers: Array<{
    stratagemId: string;
    name: string;
    cp: number;
    text: string;
    targets: string[];
    /** Target unit id -> its secondary choice ids (context.secondary_id: a unit, an objective, …), for targets that need one. */
    secondary: Record<string, string[]>;
  }>;
}

/** The stratagem window waiting for a human decision, or null. */
export function pendingWindow(state: Dict): PendingWindowView | null {
  const p = state.phase_state?.base?._window_pending;
  if (!p || typeof p !== 'object' || !p.window_id) return null;
  const offers = (Array.isArray(p.offers) ? p.offers : []).map((o: Dict) => ({
    stratagemId: String(o.stratagem_id ?? ''),
    name: String(o.name ?? o.stratagem_id ?? ''),
    cp: Number(o.cp_cost ?? 0),
    text: String(o.effect_text ?? ''),
    targets: (Array.isArray(o.targets) ? o.targets : []).map((t: unknown) => (t && typeof t === 'object' ? String((t as Dict).unit_id ?? '') : String(t))).filter((t: string) => t !== ''),
    secondary: Object.fromEntries(
      (Array.isArray(o.targets) ? o.targets : [])
        .filter((t: unknown) => t && typeof t === 'object' && Object.prototype.hasOwnProperty.call(t, 'secondary'))
        .map((t: Dict) => [String(t.unit_id ?? ''), (Array.isArray(t.secondary?.options) ? t.secondary.options : []).map((x: Dict) => String(x.id ?? ''))]),
    ),
  }));
  return { player: Number(p.player ?? 0), windowId: String(p.window_id), offers };
}

/**
 * USE_WINDOW_STRATAGEM on one offered target. A target with a secondary choice (FIRE OVERWATCH's
 * unit, an objective, …) carries context.secondary_id, as Godot requires (BasePhase:
 * action.get("context", {}) -> "<name> needs a <kind> choice"): `secondaryId`, else the first offered.
 */
export function useWindowAction(w: PendingWindowView, stratagemId: string, targetUnitId: string, secondaryId?: string): Dict {
  const a: Dict = { type: 'USE_WINDOW_STRATAGEM', player: w.player, window_id: w.windowId, stratagem_id: stratagemId, target_unit_id: targetUnitId };
  const choices = w.offers.find((o) => o.stratagemId === stratagemId)?.secondary?.[targetUnitId];
  if (choices !== undefined) a.context = { secondary_id: secondaryId || choices[0] || '' };
  return a;
}

export function declineWindowAction(w: PendingWindowView): Dict {
  return { type: 'DECLINE_WINDOW_STRATAGEM', player: w.player, window_id: w.windowId };
}

// ------------------------------------------------------------------ results

/** Actions the board never dispatches as offered: the overlay variants it replaces with an engine resolution. */
export function asDispatchable(a: Dict): Dict | null {
  if (a.type === 'ASSIGN_ATTACKS_UI') return null; // the fight UI's own step (the board assigns with ASSIGN_ATTACKS)
  // ChargePhase's template "Use Heroic Intervention" (no unit_id: refused "No unit specified for Heroic Intervention");
  // HeroicInterventionDialog picks the unit and mode (heroicInterventionDecision / decisionAnswers)
  if (a.type === 'USE_HEROIC_INTERVENTION' && !a.unit_id) return null;
  // ChargePhase's template "Apply Heroic Intervention movement" (no per_model_paths: refused "Missing per_model_paths"):
  // the move is dragged (or Snap to Contact) and sent by Confirm Charge Moves, with its paths
  if (a.type === 'APPLY_HEROIC_INTERVENTION_MOVE' && !(a.payload as Dict | undefined)?.per_model_paths) return null;
  if (a.type === 'APPLY_SAVES' || a.type === 'APPLY_MELEE_SAVES') return { type: 'ALLOCATE_SAVES', payload: {}, description: 'Roll saves (engine allocation)' };
  return a;
}

/** What a dispatch result asks for next that the available-actions list does not offer: the re-roll prompt (awaiting_reroll), the Epic Challenge prompt (trigger_epic_challenge), ShootingController's sequence dialog (sequential_pause). */
export function resultFollowUps(result: Dict | undefined, actor: string, state?: Dict): Dict[] {
  if (result?.awaiting_reroll) {
    // a free ability re-roll (Waaagh!, Swift Onslaught …: MovementPhase _reroll_pending_data.free_ability) costs no CP
    const free = String(state?.phase_state?.movement?._reroll_pending_data?.free_ability ?? '');
    return [
      { type: 'USE_COMMAND_REROLL', actor_unit_id: actor, description: rerollUseLabel(free) },
      { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: actor, description: 'Keep the roll' },
    ];
  }
  if (result?.trigger_epic_challenge) {
    const unit = String(result.epic_challenge_unit_id ?? actor);
    const player = Number(result.epic_challenge_player ?? 0);
    const characters = (Array.isArray(result.epic_challenge_characters) ? result.epic_challenge_characters : []) as Dict[]; // 15.03: one CHARACTER model
    return [
      ...(characters.length > 0
        ? characters.map((c) => ({ type: 'USE_EPIC_CHALLENGE', unit_id: unit, character_id: c.unit_id, player, description: `Epic Challenge (1 CP): ${String(c.name)}` }))
        : [{ type: 'USE_EPIC_CHALLENGE', unit_id: unit, player, description: 'Epic Challenge (1 CP)' }]),
      { type: 'DECLINE_EPIC_CHALLENGE', unit_id: unit, player, description: 'No Epic Challenge' },
    ];
  }
  if (!result?.sequential_pause) return [];
  const remaining = Array.isArray(result.remaining_weapons) ? result.remaining_weapons : [];
  return remaining.length === 0
    ? [{ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: actor, description: 'Complete shooting for this unit' }]
    : [{ type: 'CONTINUE_SEQUENCE', actor_unit_id: actor, description: `Next weapon (${remaining.length} left)` }];
}

export interface DiceRow {
  context: string;
  label: string;
  rolls: number[];
  detail: string;
}

/** The dice of a dispatch result (shooting / charge / fight `dice` arrays), flattened for the dice panel. */
export function diceRows(result: Dict | undefined): DiceRow[] {
  const out: DiceRow[] = [];
  const add = (d: Dict): void => {
    if (!d || typeof d !== 'object') return;
    const rolls = (Array.isArray(d.rolls_raw) ? d.rolls_raw : Array.isArray(d.rolls) ? d.rolls : []).map(Number);
    const parts: string[] = [];
    if (d.threshold !== undefined) parts.push(`need ${d.threshold}`);
    if (d.successes !== undefined) parts.push(`${d.successes} success${Number(d.successes) === 1 ? '' : 'es'}`);
    if (d.total !== undefined) parts.push(`total ${d.total}`);
    if (d.wounds !== undefined) parts.push(`${d.wounds} wounds`);
    if (d.message) parts.push(String(d.message));
    out.push({ context: String(d.context ?? ''), label: String(d.unit_name ?? d.weapon_name ?? d.weapon_id ?? ''), rolls, detail: parts.join(' · ') });
  };
  for (const d of Array.isArray(result?.dice) ? result!.dice : []) add(d);
  for (const w of Array.isArray(result?.weapon_results) ? result!.weapon_results : []) for (const d of Array.isArray(w?.dice) ? w.dice : []) add(d);
  return out;
}

// ------------------------------------------------------------------ decisions

/** A decision_required event (stratagem windows are shown from the pending window instead). */
/**
 * The Heroic Intervention decision the charge phase is waiting on, rebuilt from the state (HeroicInterventionDialog's
 * per-unit list, ChargePhase heroic_intervention_eligible_units): for a board that never saw the decision_required event
 * (a networked page, a reload, a load). Without it the engine's template action ("Use Heroic Intervention", no unit_id,
 * refused "No unit specified for Heroic Intervention") was the only button (Y1 human-game, epic-bell c0a9e8251).
 */
export function heroicInterventionDecision(ctx: EngineContext, state: Dict): Decision | null {
  if (Number(state.meta?.phase) !== Phase.CHARGE) return null;
  const l = state.phase_state?.charge ?? {};
  if (!l.awaiting_heroic_intervention) return null;
  const player = Number(l.heroic_intervention_player ?? 0);
  if (!player) return null;
  let eligible: Dict[] = [];
  try {
    eligible = heroicInterventionEligibleUnits11e(ctx as never, state as never, player) as Dict[];
  } catch {
    eligible = [];
  }
  if (!eligible.length) return null;
  return { kind: 'heroic_intervention', player, data: { eligible_units: eligible, charging_unit_id: String(l.heroic_intervention_charging_unit_id ?? '') } };
}

export interface Decision {
  kind: string;
  player: number;
  data: Dict;
  /** The answering action's `player` when it differs from the seat that decides (A Tempting Target: the drawer's). */
  actingPlayer?: number;
}

const DECISION_LABELS: { [kind: string]: string } = {
  command_reroll: 'Command Re-roll?',
  ability_reroll: 'Re-roll (ability)?',
  fire_overwatch: 'Fire Overwatch?',
  rapid_ingress: 'Rapid Ingress?',
  heroic_intervention: 'Heroic Intervention?',
  tank_shock: 'Tank Shock?',
  saves: 'Saves to roll',
  secondary_interaction: 'Secondary mission choice',
  coherency_removal: 'Out of Coherency — Remove Models (03.03)',
  acrobatic_escape: 'Acrobatic Escape?',
  end_turn_redeploy: 'Redeploy at the end of the turn?',
  card_action: 'Card action',
  codex_reactive_move: 'Reactive move?',
  epic_challenge: 'Epic Challenge?',
  counter_offensive: 'Counter-Offensive? (2 CP: fight next)',
  reactive_stratagem: 'Stratagem against the attack?',
};

/** CommandRerollDialog's accept button: the Command Re-roll (1 CP), or FREE-ABILITY MODE's free re-roll (CommandRerollDialog.gd:13-55). */
export function rerollUseLabel(freeAbility: string): string {
  return freeAbility ? `Use ${freeAbility} re-roll (free)` : 'Use a Command Re-roll (1 CP)';
}

/** The decision's title: decisionLabel, except a free re-roll — "<ability> — Free Re-roll" (CommandRerollDialog.gd:52, :78). */
export function decisionTitle(d: Decision): string {
  const free = String(d.data?.roll_context?.free_ability_name ?? '');
  return d.kind === 'command_reroll' && free ? `${free} — Free Re-roll?` : decisionLabel(d.kind);
}

export function decisionLabel(kind: string): string {
  return DECISION_LABELS[kind] ?? kind.replace(/_/g, ' ');
}

/** The decision_required events of a step (not the stratagem windows: the pending-window prompt covers those). */
export function decisionsFrom(events: readonly Dict[] | undefined): Decision[] {
  const out: Decision[] = [];
  for (const e of events ?? []) {
    if (e?.type === 'decision_required' && e.kind !== 'stratagem_window') out.push({ kind: String(e.kind), player: Number(e.player ?? 0), data: (e.data ?? {}) as Dict });
    // ShootingPhase's reactive_stratagem_opportunity signal (the defender answers while the attack waits): the room's 'reactive_stratagem' decision
    else if (e?.type === 'phase_signal' && e.name === 'reactive_stratagem_opportunity') out.push({ kind: 'reactive_stratagem', player: Number(e.data?.defending_player ?? 0), data: (e.data ?? {}) as Dict });
  }
  return out;
}

const ANSWERS: { [kind: string]: string[] } = {
  command_reroll: ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL'],
  ability_reroll: ['USE_ABILITY_REROLL', 'DECLINE_ABILITY_REROLL'],
  fire_overwatch: ['USE_FIRE_OVERWATCH', 'DECLINE_FIRE_OVERWATCH'],
  rapid_ingress: ['USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS'],
  heroic_intervention: ['USE_HEROIC_INTERVENTION', 'DECLINE_HEROIC_INTERVENTION'],
  tank_shock: ['USE_TANK_SHOCK', 'DECLINE_TANK_SHOCK'],
  saves: ['ALLOCATE_SAVES'],
  acrobatic_escape: ['DECLINE_ACROBATIC_ESCAPE'],
  end_turn_redeploy: ['CONFIRM_REDEPLOY', 'SKIP_REDEPLOY', 'DECLINE_END_TURN_REDEPLOY'],
  card_action: ['RESOLVE_CARD_ACTION', 'SKIP_CARD_ACTION'],
  coherency_removal: ['REMOVE_MODEL_FOR_COHERENCY'],
  counter_offensive: ['USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE'],
};

/**
 * `action` answers decision `d` (one of its answer types, by its player, for its unit when both name one): the prompt
 * is closed once answered — Godot's dialog closes on its button — even when that answer would still validate (e.g.
 * DECLINE_COUNTER_OFFENSIVE, whose validation always passes).
 */
export function answersDecision(d: Decision, action: Dict): boolean {
  if (!(ANSWERS[d.kind] ?? []).includes(String(action.type))) return false;
  if (action.player !== undefined && Number(action.player) !== d.player) return false;
  const du = d.data?.unit_id;
  const au = action.unit_id ?? action.actor_unit_id;
  return du === undefined || au === undefined || String(du) === String(au);
}

/**
 * Decisions whose answers carry a choice from the event's data (Godot's dialog
 * lists one button per option), built before the generic ones.
 */
function choiceAnswers(state: Dict | undefined, d: Decision): Dict[] | null {
  // the unit as the board names it (Godot's dialogs: display_name, e.g. 'Warbikers Gamma'), else the row's datasheet name
  const nameOf = (r: Dict): string => String(state?.units?.[String(r.unit_id)]?.meta?.display_name ?? r.unit_name ?? r.unit_id);
  if (d.kind === 'counter_offensive') {
    // FightController Counter-Offensive dialog: one button per eligible unit (StratagemManager rows), and decline
    const rows = (d.data.eligible_units ?? []) as Dict[];
    return [
      ...rows.map((r) => ({ type: 'USE_COUNTER_OFFENSIVE', unit_id: String(r.unit_id), player: d.player, description: `Counter-Offensive: ${nameOf(r)}` })),
      { type: 'DECLINE_COUNTER_OFFENSIVE', player: d.player, description: 'No Counter-Offensive' },
    ];
  }
  if (d.kind === 'tank_shock') {
    // ChargeController TankShockDialog (CRUSHING IMPACT, 15.06): "<unit_name> (<n> models)" with a "Tank Shock (1 CP)"
    // button per eligible target, and Decline. The button's USE_TANK_SHOCK carries payload.target_unit_id (the engine's
    // offer has no target: without it every Use was refused, "Missing target_unit_id for Tank Shock").
    const rows = (d.data.eligible_targets ?? []) as Dict[];
    const vehicle = String(d.data.vehicle_unit_id ?? '');
    const models = (r: Dict): string => { const n = Number(r.model_count ?? 0); return `${n} model${n !== 1 ? 's' : ''}`; };
    return [
      ...rows.map((r) => ({ type: 'USE_TANK_SHOCK', actor_unit_id: vehicle, player: d.player, payload: { target_unit_id: String(r.unit_id) }, description: `Tank Shock (1 CP): ${nameOf(r)} (${models(r)})` })),
      { type: 'DECLINE_TANK_SHOCK', actor_unit_id: vehicle, player: d.player, description: 'Decline' },
    ];
  }
  if (d.kind === 'reactive_stratagem') {
    // ShootingController reactive-stratagem prompt: one button per offered stratagem x eligible unit, and decline
    const player = Number(d.data.defending_player ?? d.player);
    const out: Dict[] = [];
    for (const o of (d.data.available_stratagems ?? []) as Dict[]) {
      const st = (o.stratagem ?? {}) as Dict;
      for (const u of (o.eligible_units ?? []) as unknown[]) {
        const uid = typeof u === 'object' && u !== null ? String((u as Dict).unit_id ?? '') : String(u);
        out.push({ type: 'USE_REACTIVE_STRATAGEM', stratagem_id: String(st.id ?? ''), target_unit_id: uid, player, description: `${String(st.name ?? st.id)} (${Number(st.cp_cost ?? 0)} CP): ${nameOf({ unit_id: uid })}` });
      }
    }
    out.push({ type: 'DECLINE_REACTIVE_STRATAGEM', player, description: 'No stratagem' });
    return out;
  }
  if (d.kind === 'heroic_intervention' && Array.isArray(d.data.eligible_units)) {
    // HeroicInterventionDialog (15.11): per eligible unit, a button per mode (Leap to Defend / Into the Fray), and decline
    const rows = d.data.eligible_units as Dict[];
    return [
      ...rows.flatMap((r) => [
        { type: 'USE_HEROIC_INTERVENTION', unit_id: String(r.unit_id), player: d.player, mode: 'leap_to_defend', description: `Heroic Intervention: ${nameOf(r)} — Leap to Defend` },
        { type: 'USE_HEROIC_INTERVENTION', unit_id: String(r.unit_id), player: d.player, mode: 'into_the_fray', description: `Heroic Intervention: ${nameOf(r)} — Into the Fray` },
      ]),
      { type: 'DECLINE_HEROIC_INTERVENTION', player: d.player, description: 'No Heroic Intervention' },
    ];
  }
  if (d.kind === 'rapid_ingress' && Array.isArray(d.data.eligible_units)) {
    // once a unit is chosen (USE_RAPID_INGRESS), a room keeps the decision open until its PLACE: the engine refuses
    // USE / DECLINE then ("Not awaiting Rapid Ingress decision"), so the #rapid-ingress "Set up" is the only control (Y1)
    if (state && rapidIngressPending(state)) return [];
    // Rapid Ingress (end of the opponent's Movement phase): one button per eligible reserve unit, and decline
    const rows = d.data.eligible_units as Dict[];
    return [
      ...rows.map((r) => ({ type: 'USE_RAPID_INGRESS', unit_id: String(r.unit_id), player: d.player, description: `Rapid Ingress: ${nameOf(r)}` })),
      { type: 'DECLINE_RAPID_INGRESS', player: d.player, description: 'No Rapid Ingress' },
    ];
  }
  if (d.kind === 'coherency_removal') return coherencyRemovalAnswers(state ?? {}, d);
  // Marked for Death: a two-step pick (the board's #mfd panel, MarkedForDeathDialog), not one button per answer
  if (d.kind === 'secondary_interaction' && String(d.data.mission_id ?? '') === 'marked_for_death') return [];
  if (d.kind === 'secondary_interaction' && String(d.data.mission_id ?? '') === 'beacon' && state) {
    // Beacon (drawer_selects_unit): the drawer designates one of their units — RESOLVE_BEACON_UNIT (SMM resolve_beacon_unit,
    // the eligible units of SMM._get_beacon_eligible_units: alive, deployed or embarked in a deployed transport). Y1's fix.
    const player = d.actingPlayer ?? Number(d.data.drawer ?? d.player);
    return beaconEligibleUnits(state as never, player).map((u) => ({ type: 'RESOLVE_BEACON_UNIT', player, unit_id: u.unit_id, description: `Beacon: ${u.unit_name}` }));
  }
  if (d.kind === 'secondary_interaction' && String(d.data.mission_id ?? '') === 'a_tempting_target') {
    // A Tempting Target: the opponent picks a No Man's Land objective for the drawer (RESOLVE_TEMPTING_TARGET, player = the drawer)
    const objs = ((state?.board?.objectives ?? []) as Dict[]).filter((o) => String(o.zone ?? '') === 'no_mans_land');
    const player = d.actingPlayer ?? Number(d.data.drawer ?? d.data.player ?? d.player);
    return objs.map((o) => ({ type: 'RESOLVE_TEMPTING_TARGET', player, objective_id: String(o.id), description: `A Tempting Target: ${String(o.name ?? o.id)}` }));
  }
  return null;
}

/**
 * CoherencyRemovalDialog's buttons (ScoringController._show_coherency_removal_dialog, ScoringController.gd:869-947;
 * 03.03): one REMOVE_MODEL_FOR_COHERENCY {unit_id, model_id} per offender of every unit the phase still lists —
 * the live ScoringPhase._coherency_removal_pending (re-computed after each removal; the decision event's copy goes
 * stale), else the event's. Most isolated model first: "Remove <model> — X.X\" from nearest", the rest
 * "Remove <model>"; the unit's "<name> (Player N)" leads each label (Godot's per-unit row label; the board's display name, as the Boyz Alpha / Beta / Gamma rows share their datasheet name). No player: the
 * dialog's button sends none (the host stamps the seat).
 */
export function coherencyRemovalAnswers(state: Dict, d?: Decision): Dict[] {
  const sc = (state?.phase_state?.scoring ?? {}) as Dict;
  const live = sc._awaiting_coherency_removal === true && Array.isArray(sc._coherency_removal_pending) ? (sc._coherency_removal_pending as Dict[]) : null;
  // the decision's units only: the room asks the active player for every entry, or each owner for its own (Godot networked)
  const owners = new Set(((d?.data?.pending ?? []) as Dict[]).map((e) => Number(e?.player ?? 0)).filter((p) => p > 0));
  const pending = (live ?? (state?.phase_state?.scoring ? [] : ((d?.data?.pending ?? []) as Dict[]))).filter((e) => owners.size === 0 || owners.has(Number(e.player ?? 0)));
  const out: Dict[] = [];
  for (const entry of pending) {
    const uid = String(entry.unit_id ?? '');
    const gaps = new Map<string, number>();
    for (const det of (entry.offender_details ?? []) as Dict[]) gaps.set(String(det.model_id ?? ''), Number(det.nearest_inches ?? -1));
    ((entry.offenders ?? []) as unknown[]).forEach((m, i) => {
      const mid = String(m);
      const gap = gaps.get(mid) ?? -1;
      const button = i === 0 && gap >= 0 ? `Remove ${mid} — ${gap.toFixed(1)}" from nearest` : `Remove ${mid}`;
      out.push({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: uid, model_id: mid, description: `${String(state?.units?.[uid]?.meta?.display_name ?? entry.unit_name ?? uid)} (Player ${Number(entry.player ?? 0)}): ${button}` });
    });
  }
  return out;
}

/**
 * The answers to a decision the engine accepts now: the available actions of
 * the kind's types first, else actions built from the event's data (Godot's
 * dialogs build them the same way: unit_id / player from the signal payload).
 */
export function decisionAnswers(validate: (a: Dict) => { valid: boolean }, available: readonly Dict[], d: Decision, state?: Dict): Dict[] {
  const choices = choiceAnswers(state, d);
  if (choices !== null) {
    return choices.filter((a) => {
      try {
        return validate(a).valid;
      } catch {
        return false;
      }
    });
  }
  const types = ANSWERS[d.kind] ?? [];
  const fromList = available.filter((a) => types.includes(String(a.type))).map((a) => (a.type === 'APPLY_SAVES' || a.type === 'APPLY_MELEE_SAVES' ? asDispatchable(a)! : a));
  const unit = d.data.unit_id ?? d.data.vehicle_unit_id;
  const built = types.filter((t) => !fromList.some((a) => a.type === t)).map((t) => {
    const a: Dict = { type: t, player: d.player };
    if (t === 'ALLOCATE_SAVES') return { type: t, payload: {} };
    if (unit !== undefined) {
      a.actor_unit_id = String(unit);
      a.unit_id = String(unit);
    }
    return a;
  });
  const label = (t: string): string =>
    t === 'USE_COMMAND_REROLL' ? rerollUseLabel(String(d.data?.roll_context?.free_ability_name ?? '')) : t === 'DECLINE_COMMAND_REROLL' ? 'Keep the roll' : t === 'ALLOCATE_SAVES' ? 'Roll saves' : /^(USE|CONFIRM|RESOLVE)_/.test(t) ? 'Yes' : /^(DECLINE|SKIP)_/.test(t) ? 'No' : t.replace(/_/g, ' ').toLowerCase();
  return [...fromList, ...built].map((a) => ({ ...a, description: label(String(a.type)) })).filter((a) => {
    try {
      return validate(a).valid;
    } catch {
      return false;
    }
  });
}

/**
 * The active fighter's attack targets while its attacks are being assigned (ASSIGN_ATTACKS_UI
 * offered): FightPhase._get_eligible_melee_targets of the state, the ids SELECT_FIGHTER's result
 * carries as attack_targets. For a session without dispatch results (networked) or after a reload.
 */
export function fightAttackTargets(ctx: EngineContext, state: Dict, available: readonly Dict[]): { fighter: string; targets: string[] } | null {
  const fid = String(state.phase_state?.fight?.active_fighter_id ?? '');
  if (fid === '' || Number(state.meta?.phase) !== Phase.FIGHT) return null;
  // GODOT DEFECT Y6-7 (faithful): a fight forced by an Engaging Consolidation (12.08) is not in the offers while it runs
  // (the Consolidate step's list hides it), but Godot's FightController opens the AttackAssignmentDialog on the phase's
  // attack_assignment_required signal, not from the list, and its ASSIGN / CONFIRM / ROLL validate: the dialog opens for
  // the running fighter (cf_g01 phone seq 505: else the human's attack_assignment decision has no UI and the game stalls)
  const hiddenForced = Number(state.phase_state?.fight?.consolidation_step_11e ?? 0) === 1;
  if (!hiddenForced && !available.some((a) => a.type === 'ASSIGN_ATTACKS_UI' && String(a.unit_id ?? a.actor_unit_id ?? '') === fid)) return null;
  return { fighter: fid, targets: Object.keys(fightEligibleMeleeTargets(ctx, state as never, fid)) };
}
