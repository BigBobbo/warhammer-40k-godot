// preview/shooting (port-inventory leaked-ui-rules.md §2.1): the rules rows of
// 40k/scripts/ShootingController.gd as pure read-only queries over
// (ctx, state, ...). No UI, no writes (apart from the loadout stamp
// get_unit_weapons makes on the board, exactly as Godot's RulesEngine does).
//
// The controller members these functions read are parameters here:
//   * active_shooter_id / pending_assignments / active_shooting_type come
//     from state.phase_state.shooting (ShootingLocal) unless passed;
//   * eligible_targets (the controller's RulesEngine.get_eligible_targets
//     cache, ShootingController.gd:1199/1284/2626) is computed with
//     getEligibleTargets when not passed;
//   * weapon_assignments (weapon_id -> target_id, rebuilt from
//     pending_assignments at ShootingController.gd:1285-1288) via
//     weaponAssignmentsOf(pending);
//   * selected_weapon_id / last_assigned_target_id are options;
//   * the phase validator (_assign_payload_is_valid -> ShootingPhase
//     .validate_action) is injected: AssignValidator.
//
// Presentation (Tree items, colours, RangeCircle nodes, BBCode, toasts) is left
// out. The per-frame cover cache (_frame_cover_cache) is a caller-supplied Map.
//
// 11th edition only: the `GameConstants.edition < 11` branches (10e
// engagement / advance row disabling, the 10e unit-wide pistol exclusivity
// pre-check in quick-assign) are dropped.

import { gunsLeft } from '../rules/gun-copies.ts';
import { modelsOnAnotherProfile } from '../validate/shoot.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { shootingFor } from '../phases/shooting/phase.ts';
import type { EngineContext } from '../engine/context.ts';
import { godotDefect } from '../engine/defects.ts';
import type { LoadoutContext } from '../data/loadout/stamping.ts';
import { getUnitWeapons } from '../data/loadout/stamping.ts';
import { createAttackEnv } from '../attack/env.ts';
import type { AttackEnv } from '../attack/env.ts';
import { previewAttack } from '../attack/preview.ts';
import { ork11eRapidFireBonus } from '../attack/faction.ts';
import { resolveBearerModel } from '../rules/model-stats.ts';
import {
  codexAny, explainTargetIneligibility, filterEligibleModelIds, getEligibleShooterModels, getEligibleTargets,
} from '../rules/targeting.ts';
import { availableShootingTypes, getShootingType } from '../rules/shootingtypes/index.ts';
import { modelDistancePxState } from '../rules/state-geometry.ts';
import { getWeaponProfile, filterFiredOneShotWeapons } from '../weapons/catalog.ts';
import {
  countAliveModels, getMeltaValue, getRapidFireValue, getSustainedHitsDisplay, hasDevastatingWounds, hasLethalHits,
  isAssaultWeapon, isBlastWeapon, isHeavyWeapon, isOneShotWeapon, isPistolWeapon, isTorrentWeapon,
} from '../weapons/keywords.ts';
import { godotSortCustom, codePointLess } from '../compat/sort.ts';
import { str } from '../compat/format.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';

export type { Dict };

// ── shared plumbing ──────────────────────────────────────────────────────

/** One eligible_targets entry (RulesEngine.get_eligible_targets value); only these keys are read. */
export interface EligibleTargetLike {
  weapons_in_range?: readonly string[];
  unit_name?: unknown;
}
export type EligibleTargetsLike = { [targetId: string]: EligibleTargetLike };

/** A phase pending_assignments entry ({weapon_id, target_unit_id, model_ids, ...}). */
export type PendingAssignment = Dict;

/** The ASSIGN_TARGET payload the controller dispatches. */
export interface AssignPayload {
  weapon_id: string;
  target_unit_id: string;
  model_ids: string[];
  auto_assigned?: boolean;
}

/** The action _assign_payload_is_valid hands the phase validator. */
export interface AssignAction {
  type: 'ASSIGN_TARGET';
  actor_unit_id: string;
  payload: AssignPayload;
}

/**
 * _assign_payload_is_valid (ShootingController.gd:6698): the SAME validator the
 * phase runs (ShootingPhase.validate_action), returning `valid`. Injected so
 * this module never imports a phase.
 */
export type AssignValidator = (action: AssignAction) => boolean;

/** Options every query accepts: share one AttackEnv (LoS memo, tables) across calls. */
export interface PreviewEnvOptions {
  env?: AttackEnv;
}

const INF = Infinity;

const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isEmptyDict = (v: unknown): boolean => !isDict(v) || Object.keys(v).length === 0;

function loadoutOf(ctx: EngineContext): LoadoutContext {
  const l = (ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (l === undefined) throw new Error('preview/shooting: ctx.data.loadout (LoadoutContext) is required — RulesEngine.get_unit_weapons needs the loadout resolver');
  return l;
}

/** The AttackEnv for (ctx, state): the caller's, or a fresh one. */
export function previewEnv(ctx: EngineContext, state: Dict, opts: PreviewEnvOptions = {}): AttackEnv {
  return opts.env ?? createAttackEnv(ctx, state, loadoutOf(ctx));
}

/** state.phase_state.shooting (ShootingPhase's members), {} outside the phase. */
export function shootingLocals(state: Dict): Dict {
  return dictOf(get(dictOf(get(state, 'phase_state', {})), 'shooting', {}));
}

/** ShootingPhase.pending_assignments ([] when the phase holds none). */
export function pendingAssignmentsOf(state: Dict): PendingAssignment[] {
  return arrOf(get(shootingLocals(state), 'pending_assignments', [])).filter(isDict) as PendingAssignment[];
}

/** ShootingPhase.active_shooter_id ("" when none). */
export function activeShooterOf(state: Dict): string {
  return str(get(shootingLocals(state), 'active_shooter_id', ''));
}

/**
 * The controller's weapon_assignments rebuilt from pending_assignments
 * (ShootingController.gd:1285-1288): weapon_id -> target_unit_id, the last
 * entry for a weapon wins, keys in first-seen order.
 */
export function weaponAssignmentsOf(pending: readonly PendingAssignment[]): { [weaponId: string]: string } {
  const out: { [weaponId: string]: string } = {};
  for (const a of pending) out[str(get(a, 'weapon_id', ''))] = str(get(a, 'target_unit_id', ''));
  return out;
}

function unitOf(state: Dict, unitId: string): Dict {
  return dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
}

/** eligible_targets: the caller's, else RulesEngine.get_eligible_targets(shooter, board). */
function eligibleOf(env: AttackEnv, state: Dict, shooterId: string, given: EligibleTargetsLike | undefined): EligibleTargetsLike {
  if (given !== undefined) return given;
  if (shooterId === '') return {};
  return getEligibleTargets(shooterId, state, env.targeting) as unknown as EligibleTargetsLike;
}

/** The bearer ids of `weaponId` in get_unit_weapons order (every model, dead or alive, as Godot collects them). */
function bearerIdsOf(env: AttackEnv, state: Dict, shooterId: string, weaponId: string): string[] {
  const out: string[] = [];
  const uw = getUnitWeapons(shooterId, state, env.loadout);
  for (const modelId of Object.keys(uw)) if (uw[modelId].includes(weaponId)) out.push(modelId);
  return out;
}

/** One token per copy of the gun the model can fire: "m1", "m1*2", … (a split-fire picker sends guns, not models). */
function gunTokens(state: Dict, shooterId: string, weaponId: string, modelId: string): string[] {
  return Array.from({ length: Math.max(1, gunsLeft(state, shooterId, modelId, weaponId)) }, (_, i) => (i === 0 ? modelId : `${modelId}*${i + 1}`));
}

/** The LIVING bearers of `weaponId` (resolve_bearer_model: attached characters' composite ids resolve through the board). */
function livingBearersOf(env: AttackEnv, state: Dict, shooterId: string, weaponId: string): string[] {
  const out: string[] = [];
  const uw = getUnitWeapons(shooterId, state, env.loadout);
  const shooterUnit = unitOf(state, shooterId);
  for (const modelId of Object.keys(uw)) {
    if (!uw[modelId].includes(weaponId)) continue;
    const m = resolveBearerModel(shooterUnit, modelId, state);
    if (isEmptyDict(m) || !truthy(get(m, 'alive', true))) continue;
    out.push(...gunTokens(state, shooterId, weaponId, modelId));
  }
  return out;
}

// ── hoverForecast (compute_hover_forecast / _forecast_for, ShootingController.gd:291-382) ──

export interface HoverForecast {
  weapon_id: string;
  weapon_name: string;
  target_id: string;
  target_name: string;
  target_owner: number;
  shooter_id: string;
  attacks: number;
  bs: number;
  base_bs: number;
  bs_no_cover: number;
  hit_modifier: number;
  hit_display: string;
  is_torrent: boolean;
  in_cover: boolean;
  cover_fraction: number;
  cover_bs_delta: number;
  s: number;
  t: number;
  wound_display: string;
  ap: number;
  save: number;
  modified_save: number;
  invuln: number;
  best_save: number;
  d: number;
  damage_raw: string;
  expected_hits: number;
  expected_wounds: number;
  expected_unsaved: number;
  expected_damage: number;
  expected_effective_damage: number;
  expected_models_killed: number;
  active_tags: string[];
  /** "selected" (the selected weapon row) or "best" (most expected_effective_damage) */
  weapon_choice: 'selected' | 'best';
  weapons_in_range: number;
  all_weapons_damage: number;
}

export interface HoverForecastOptions extends PreviewEnvOptions {
  /** forecast exactly this weapon (compute_hover_forecast's weapon_id) */
  weaponId?: string;
  /** the controller's selected_weapon_id: described instead of the best weapon when it is a candidate */
  selectedWeaponId?: string;
  /** the controller's active_shooter_id (default: phase_state.shooting.active_shooter_id) */
  activeShooterId?: string;
  /** the controller's eligible_targets (default: get_eligible_targets for the active shooter, only when needed) */
  eligibleTargets?: EligibleTargetsLike;
  /** RulesEngine.preview_attack's cover_cache, shared by every forecast of one board (the per-frame cache) */
  coverCache?: Map<string, boolean>;
}

/**
 * compute_hover_forecast (ShootingController.gd:291): the forecast for
 * shooter -> target. Candidates: `weaponId` when given; else the target's
 * weapons_in_range when this is the active shooter and the target is
 * eligible; else every weapon the shooter carries. null when a unit is
 * unknown or no candidate has a forecast.
 */
export function hoverForecast(ctx: EngineContext, state: Dict, shooterId: string, targetId: string, opts: HoverForecastOptions = {}): HoverForecast | null {
  if (shooterId === '' || targetId === '') return null;
  const units = dictOf(get(state, 'units', {}));
  if (!Object.hasOwn(units, shooterId) || !Object.hasOwn(units, targetId)) return null;
  const env = previewEnv(ctx, state, opts);
  const weaponId = opts.weaponId ?? '';
  const active = opts.activeShooterId ?? activeShooterOf(state);
  let weapons: string[] = [];
  let eligible: EligibleTargetsLike = {};
  if (weaponId !== '') {
    weapons = [weaponId];
  } else if (shooterId === active && Object.hasOwn((eligible = eligibleOf(env, state, active, opts.eligibleTargets)), targetId)) {
    weapons = arrOf(get(eligible[targetId], 'weapons_in_range', [])).map((w) => str(w));
  } else {
    const carried = getUnitWeapons(shooterId, state, env.loadout);
    for (const bearerId of Object.keys(carried)) {
      for (const wid of carried[bearerId]) if (!weapons.includes(wid)) weapons.push(wid);
    }
  }
  return forecastFor(env, state, shooterId, targetId, weapons, opts.coverCache ?? new Map(), opts.selectedWeaponId ?? '');
}

/** _forecast_for (ShootingController.gd:321): preview_attack per weapon, then the selected or the best one. */
export function forecastFor(env: AttackEnv, state: Dict, shooterId: string, targetId: string, weaponIds: readonly string[], coverCache: Map<string, boolean>, selectedWeaponId = ''): HoverForecast | null {
  const previews = new Map<string, Dict>();
  let allDamage = 0.0;
  let bestId = '';
  let bestScore = -1.0;
  for (const wid of weaponIds) {
    const pv = previewAttack(env, shooterId, targetId, str(wid), state, { cover_cache: coverCache });
    if (isEmptyDict(pv)) continue;
    previews.set(str(wid), pv);
    allDamage += Number(get(pv, 'expected_damage', 0.0));
    const score = Number(get(pv, 'expected_effective_damage', get(pv, 'expected_damage', 0.0)));
    // strict `>`: on a tie the first weapon in candidate order stays best
    if (score > bestScore) {
      bestScore = score;
      bestId = str(wid);
    }
  }
  if (previews.size === 0) return null;
  let chosen = bestId;
  let choice: 'selected' | 'best' = 'best';
  if (selectedWeaponId !== '' && previews.has(selectedWeaponId)) {
    chosen = selectedWeaponId;
    choice = 'selected';
  }
  const cp = previews.get(chosen)!;
  const f = (k: string, d = 0.0): number => Number(get(cp, k, d));
  const i = (k: string, d = 0): number => gdIntOf(get(cp, k, d));
  return {
    weapon_id: chosen,
    weapon_name: str(get(cp, 'weapon_name', chosen)),
    target_id: targetId,
    target_name: str(get(cp, 'target_name', targetId)),
    target_owner: i('target_owner'),
    shooter_id: shooterId,
    attacks: f('total_attacks'),
    bs: i('bs'),
    base_bs: i('base_bs'),
    bs_no_cover: i('bs_no_cover'),
    hit_modifier: i('hit_modifier'),
    hit_display: str(get(cp, 'hit_display', '')),
    is_torrent: truthy(get(cp, 'is_torrent', false)),
    in_cover: truthy(get(cp, 'in_cover', false)),
    cover_fraction: f('cover_fraction'),
    cover_bs_delta: i('cover_bs_delta'),
    s: i('strength'),
    t: i('toughness'),
    wound_display: str(get(cp, 'wound_display', '')),
    ap: i('ap'),
    save: i('save_stat'),
    modified_save: i('modified_save'),
    invuln: i('invuln'),
    best_save: i('best_save', 7),
    d: f('damage_avg'),
    damage_raw: str(get(cp, 'damage_raw', '')),
    expected_hits: f('expected_hits'),
    expected_wounds: f('expected_wounds'),
    expected_unsaved: f('expected_unsaved'),
    expected_damage: f('expected_damage'),
    expected_effective_damage: f('expected_effective_damage'),
    expected_models_killed: f('expected_models_killed'),
    active_tags: arrOf(get(cp, 'active_tags', [])).map((t) => str(t)),
    weapon_choice: choice,
    weapons_in_range: previews.size,
    all_weapons_damage: allDamage,
  };
}

// ── weaponRows (_refresh_weapon_tree rules part, ShootingController.gd:1543-1752) ──

export interface WeaponRow {
  weapon_id: string;
  /** weapon_profile.name (weapon_id when unnamed) */
  name: string;
  /** bearers carrying it (after filter_fired_one_shot_weapons) */
  count: number;
  is_pistol: boolean;
  is_assault: boolean;
  is_heavy: boolean;
  /** RulesEngine.get_rapid_fire_value (the weapon's own [RAPID FIRE X]) */
  rapid_fire_value: number;
  /** the row's RF: own value + ork11e_rapid_fire_bonus (CLOSE-RANGE DAKKA, r1:WH-9) */
  row_rapid_fire_value: number;
  has_lethal_hits: boolean;
  sustained_hits_display: string;
  has_devastating_wounds: boolean;
  is_blast: boolean;
  is_torrent: boolean;
  is_one_shot: boolean;
  /** the stat line's bracketed hints: AUTO-HIT, BLAST, +1 hit, RF<n>, LETHAL, DEV.W */
  bonus_hints: string[];
  /** profile values the stat line shows */
  range: unknown;
  is_melee: boolean;
  attacks_raw: string;
  skill: unknown;
  strength: unknown;
  ap: unknown;
  damage_raw: string;
  /** 11e: the selected (or default) shooting type's weapon_allowed refused it */
  disabled: boolean;
  /** "[Disabled - <reason>]" ("" when usable) */
  disable_reason: string;
}

export interface WeaponRowsOptions extends PreviewEnvOptions {
  /** ShootingPhase.active_shooting_type (default: phase_state.shooting.active_shooting_type) */
  activeShootingType?: string;
}

/**
 * The rules data of _refresh_weapon_tree for `shooterId`: one row per weapon
 * id (first-seen order over get_unit_weapons after filter_fired_one_shot_weapons),
 * with its keyword flags, the row's RAPID FIRE value and the 11e shooting-type
 * verdict. [] for an unknown / empty shooter id.
 */
export function weaponRows(ctx: EngineContext, state: Dict, shooterId: string, opts: WeaponRowsOptions = {}): WeaponRow[] {
  if (shooterId === '') return [];
  const env = previewEnv(ctx, state, opts);
  const tables = env.tables;
  const shooterUnit = unitOf(state, shooterId);
  const shooterFlags = dictOf(get(shooterUnit, 'flags', {}));

  let unitWeapons = getUnitWeapons(shooterId, state, env.loadout);
  // ONE SHOT (T4-2): drop already-fired one-shot weapons
  unitWeapons = filterFiredOneShotWeapons(shooterId, unitWeapons, state, tables);

  const weaponCounts = new Map<string, number>();
  for (const modelId of Object.keys(unitWeapons)) {
    for (const weaponId of unitWeapons[modelId]) weaponCounts.set(weaponId, (weaponCounts.get(weaponId) ?? 0) + Math.max(1, gunsLeft(state, shooterId, modelId, weaponId)));
  }

  // ISS-048 step 2 (11e): the selected shooting type's weapon_allowed is authoritative.
  let stId = opts.activeShootingType ?? str(get(shootingLocals(state), 'active_shooting_type', ''));
  if (stId === '') {
    // Pre-selection rebuild: the default type the phase would pick.
    const typesPreview = availableShootingTypes(shooterId, state, env.targeting);
    stId = typesPreview.length > 0 ? typesPreview[0] : '';
  }
  const st = stId !== '' ? getShootingType(stId) : null;

  const rows: WeaponRow[] = [];
  for (const [weaponId, count] of weaponCounts) {
    const profile = getWeaponProfile(weaponId, state, tables) as Dict;
    const isTorrent = isTorrentWeapon(weaponId, state, tables);
    const isBlast = isBlastWeapon(weaponId, state, tables);
    const isHeavy = isHeavyWeapon(weaponId, state, tables);
    const rapidFireValue = getRapidFireValue(weaponId, state, tables);
    const lethal = hasLethalHits(weaponId, state, {}, tables);
    const devastating = hasDevastatingWounds(weaponId, state, {}, tables);
    const hints: string[] = [];
    if (isTorrent) hints.push('AUTO-HIT');
    if (isBlast) hints.push('BLAST');
    if (isHeavy && truthy(get(shooterFlags, 'remained_stationary', false))) hints.push('+1 hit');
    // Granted RAPID FIRE (CLOSE-RANGE DAKKA) shows in the row too (r1:WH-9).
    const rowRf = rapidFireValue + ork11eRapidFireBonus(shooterUnit, profile);
    if (rowRf > 0) hints.push(`RF${rowRf}`);
    if (lethal) hints.push('LETHAL');
    if (devastating) hints.push('DEV.W');

    let disabled = false;
    let disableReason = '';
    if (st !== null) {
      const ok = st.weaponAllowed(profile, shooterUnit, state, env.targeting);
      if (!ok.allowed) {
        disabled = true;
        disableReason = `[Disabled - ${ok.reason}]`;
      }
    }

    const type = str(get(profile, 'type', ''));
    const wpRange = get(profile, 'range', 0);
    const isMelee = type === 'Melee' || Number(wpRange) === 0;
    rows.push({
      weapon_id: weaponId,
      name: str(get(profile, 'name', weaponId)),
      count,
      is_pistol: isPistolWeapon(weaponId, state, tables),
      is_assault: isAssaultWeapon(weaponId, state, tables),
      is_heavy: isHeavy,
      rapid_fire_value: rapidFireValue,
      row_rapid_fire_value: rowRf,
      has_lethal_hits: lethal,
      sustained_hits_display: getSustainedHitsDisplay(weaponId, state, tables),
      has_devastating_wounds: devastating,
      is_blast: isBlast,
      is_torrent: isTorrent,
      is_one_shot: isOneShotWeapon(weaponId, state, tables),
      bonus_hints: hints,
      range: wpRange,
      is_melee: isMelee,
      attacks_raw: str(get(profile, 'attacks_raw', str(get(profile, 'attacks', 1)))),
      skill: type === 'Melee' ? get(profile, 'ws', 4) : get(profile, 'bs', 4),
      strength: get(profile, 'strength', 3),
      ap: get(profile, 'ap', 0),
      damage_raw: str(get(profile, 'damage_raw', str(get(profile, 'damage', 1)))),
      disabled,
      disable_reason: disableReason,
    });
  }
  return rows;
}

/**
 * The single-eligible-target auto-assign gate of _refresh_weapon_tree
 * (ShootingController.gd:1702-1722): the sole eligible target id when there is
 * exactly one and auto_assign_single_target is on, else null. Applies to the
 * rows that are not disabled.
 */
export function soleAutoAssignTarget(eligibleTargets: EligibleTargetsLike, autoAssignSingleTarget = true): string | null {
  const ids = Object.keys(eligibleTargets);
  return ids.length === 1 && autoAssignSingleTarget ? ids[0] : null;
}

// ── rangeBands (_show_range_indicators / _highlight_enemies_by_range, ShootingController.gd:2221-2350) ──

export interface RangeBandWeapon {
  weapon_id: string;
  name: string;
  range_inches: number;
  /** own RAPID FIRE + ork11e_rapid_fire_bonus; 0 = no rapid-fire ring */
  rapid_fire_value: number;
  /** the rapid-fire ring: half range, full range under a codex Fire-pattern (hook full_range_rapid_fire); null without RF */
  rapid_fire_range_inches: number | null;
  melta_value: number;
  /** the melta ring (half range); null without MELTA */
  melta_range_inches: number | null;
}

export interface RangeBandEnemy {
  unit_id: string;
  /** some living shooter model is within some weapon's range of some living model (edge to edge) */
  in_range: boolean;
  /** the closest edge distance measured before the scan stopped (px); null = nothing measured (INF) */
  min_distance_px: number | null;
  min_distance_inches: number | null;
}

export interface RangeBands {
  /** first living shooter model's position (px) the rings are drawn from; null = nothing is drawn */
  reference: { x: number; y: number } | null;
  weapons: RangeBandWeapon[];
  enemies: RangeBandEnemy[];
}

function modelPosition(model: Dict): { x: number; y: number } {
  const pos = get(model, 'position', null);
  if (isDict(pos)) return { x: Number(get(pos, 'x', 0)), y: Number(get(pos, 'y', 0)) };
  return { x: 0, y: 0 };
}

/**
 * _show_range_indicators + _highlight_enemies_by_range: the weapon range rings
 * and each enemy unit's in/out-of-range verdict.
 *
 * GODOT DEFECT (copied as-is): the verdict is range-only — it ignores line of
 * sight, the codex Range bonus (rangeBonusInches), Lone Operative / Psychic
 * Veil and attached-unit grouping (an attached character is judged as its own
 * enemy unit), so it can disagree with get_eligible_targets. The in-range scan
 * also stops at the first shooter model that reaches, so min_distance is the
 * minimum over the models visited, not over the whole unit.
 */
// GODOT DEFECT Y4-12 (copied; fix plan .llm/defect-fix-plan.md): range-indicator preview is range-only (no LoS, bonuses, Lone Operative).
// Fixed (switch off): an enemy is "in range" when get_eligible_targets lists it (04.02 visible and in range, the
// codex range bonuses, 24.24 Lone Operative; an attached character is judged with its bodyguard, 19.01), and its
// distance is the minimum over every living shooter model.
export function rangeBands(ctx: EngineContext, state: Dict, shooterId: string, opts: PreviewEnvOptions = {}): RangeBands {
  const empty: RangeBands = { reference: null, weapons: [], enemies: [] };
  if (shooterId === '') return empty;
  const shooterUnit = unitOf(state, shooterId);
  if (Object.keys(shooterUnit).length === 0) return empty;
  const env = previewEnv(ctx, state, opts);
  const tables = env.tables;

  const unitWeapons = getUnitWeapons(shooterId, state, env.loadout);
  const weaponRanges = new Map<string, number>();
  for (const modelId of Object.keys(unitWeapons)) {
    for (const weaponId of unitWeapons[modelId]) {
      const r = Number(get(getWeaponProfile(weaponId, state, tables) as Dict, 'range', 0));
      if (r > 0) weaponRanges.set(weaponId, r);
    }
  }

  // T5-V5: the first living model with a position is the reference point
  let ref = { x: 0, y: 0 };
  for (const model of arrOf(get(shooterUnit, 'models', [])) as Dict[]) {
    if (truthy(get(model, 'alive', true))) {
      ref = modelPosition(model);
      if (ref.x !== 0 || ref.y !== 0) break;
    }
  }
  if (ref.x === 0 && ref.y === 0) return empty;

  const weapons: RangeBandWeapon[] = [];
  const fullRangeRf = codexAny(env, 'full_range_rapid_fire', shooterUnit);
  for (const [weaponId, rangeIn] of weaponRanges) {
    const profile = getWeaponProfile(weaponId, state, tables) as Dict;
    const rf = getRapidFireValue(weaponId, state, tables) + ork11eRapidFireBonus(shooterUnit, profile);
    const melta = getMeltaValue(weaponId, state, tables);
    weapons.push({
      weapon_id: weaponId,
      name: str(get(profile, 'name', weaponId)),
      range_inches: rangeIn,
      rapid_fire_value: rf,
      rapid_fire_range_inches: rf > 0 ? (fullRangeRf ? rangeIn : rangeIn / 2.0) : null,
      melta_value: melta,
      melta_range_inches: melta > 0 ? rangeIn / 2.0 : null,
    });
  }
  ctx.logger.debug(`ShootingController: T5-V5 showing range circles for ${weaponRanges.size} weapons from unit ${shooterId}`);

  // _highlight_enemies_by_range (T-100: players are 1 and 2)
  const currentPlayer = Number(get(dictOf(get(state, 'meta', {})), 'active_player', 0));
  const enemyPlayer = currentPlayer === 1 ? 2 : 1;
  const enemies: RangeBandEnemy[] = [];
  const units = dictOf(get(state, 'units', {}));
  // GODOT DEFECT Y4-12 fixed (switch off): the verdict from get_eligible_targets (see the function's comment).
  const fixedY412 = !godotDefect(ctx, 'Y4-12');
  const eligible = fixedY412 ? getEligibleTargets(shooterId, state, env.targeting, false, null, { keysOnly: true }) : {};
  for (const enemyId of Object.keys(units)) {
    const enemy = dictOf(units[enemyId]);
    // BasePhase.get_units_for_player: owner == player, not destroyed (no living model / no models)
    if (get<unknown>(enemy, 'owner', 0) != enemyPlayer) continue;
    const eModels = arrOf(get(enemy, 'models', [])) as Dict[];
    if (eModels.length === 0 || !eModels.some((m) => truthy(get(m, 'alive', true)))) continue;
    let inRange = false;
    let minDistance = INF;
    for (const sm of arrOf(get(shooterUnit, 'models', [])) as Dict[]) {
      if (!truthy(get(sm, 'alive', true))) continue;
      for (const em of eModels) {
        if (!truthy(get(em, 'alive', true))) continue;
        const distance = modelDistancePxState(sm, em);
        minDistance = Math.min(minDistance, distance);
        for (const r of weaponRanges.values()) {
          if (distance <= r * 40) {
            inRange = true;
            break;
          }
        }
      }
      if (inRange && !fixedY412) break;
    }
    if (fixedY412) {
      const groupId = str(get(enemy, 'attached_to', null) ?? enemyId);
      inRange = Object.hasOwn(eligible, groupId) || Object.hasOwn(eligible, enemyId);
    }
    enemies.push({
      unit_id: enemyId,
      in_range: inRange,
      min_distance_px: minDistance === INF ? null : minDistance,
      min_distance_inches: minDistance === INF ? null : minDistance / 40,
    });
  }
  return { reference: ref, weapons, enemies };
}

// ── ineligibilityReasons (_report_no_eligible_targets, ShootingController.gd:5819-5861) ──

export interface IneligibilityReport {
  unit_name: string;
  /** one prose reason per living, unattached enemy unit that is ineligible (board order) */
  reasons: string[];
  /** the same, with the target id and explain_target_ineligibility's code */
  targets: Array<{ target_id: string; reason: string; code: string }>;
}

/**
 * Why `unitId` has no eligible target: get_target_ineligibility_reason for every
 * living enemy unit that is not an attached character. Empty reasons = "No
 * enemy units on the board".
 */
export function ineligibilityReasons(ctx: EngineContext, state: Dict, unitId: string, opts: PreviewEnvOptions = {}): IneligibilityReport {
  const unit = unitOf(state, unitId);
  const meta = dictOf(get(unit, 'meta', {}));
  const report: IneligibilityReport = { unit_name: str(get(meta, 'display_name', get(meta, 'name', unitId))), reasons: [], targets: [] };
  if (unitId === '') return report;
  const env = previewEnv(ctx, state, opts);
  const allUnits = dictOf(get(state, 'units', {}));
  const myOwner = get<unknown>(unit, 'owner', 0);
  for (const enemyId of Object.keys(allUnits)) {
    const enemy = dictOf(allUnits[enemyId]);
    if (get<unknown>(enemy, 'owner', 0) == myOwner) continue;
    if (get(enemy, 'attached_to', null) !== null) continue;
    if (!(arrOf(get(enemy, 'models', [])) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) continue;
    const why = explainTargetIneligibility(unitId, enemyId, state, env.targeting);
    if (why.reason !== '') {
      report.reasons.push(why.reason);
      report.targets.push({ target_id: enemyId, reason: why.reason, code: why.code });
    }
  }
  ctx.logger.debug(`ShootingController: ${unitId} has no eligible targets — ${JSON.stringify(report.reasons)}`);
  return report;
}

// ── splitFireOptions (_compute_split_fire_options / _pick_closest_n, ShootingController.gd:5963-6039, 6243-6254) ──

export interface SplitFireOptions {
  total_bearers: number;
  /** every LIVING model carrying this weapon */
  bearers: string[];
  /** bearers already in a pending assignment of this weapon (any target) */
  already_allocated: string[];
  /** eligible against this target and not yet allocated */
  eligible_remaining: string[];
  /** allocated to a DIFFERENT target but eligible here (B4) */
  movable: string[];
  committed_target_by_model: { [modelId: string]: string };
  distances_inches: { [modelId: string]: number };
  reasons: { [modelId: string]: string };
}

export interface SplitFireQueryOptions extends PreviewEnvOptions {
  /** ShootingPhase.pending_assignments (default: phase_state.shooting) */
  pending?: readonly PendingAssignment[];
}

/** _compute_split_fire_options: the split-fire picker state for (weapon, target). */
export function splitFireOptions(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, targetId: string, opts: SplitFireQueryOptions = {}): SplitFireOptions {
  const result: SplitFireOptions = {
    total_bearers: 0, bearers: [], already_allocated: [], eligible_remaining: [], movable: [],
    committed_target_by_model: {}, distances_inches: {}, reasons: {},
  };
  if (shooterId === '') return result;
  const env = previewEnv(ctx, state, opts);

  const bearers = livingBearersOf(env, state, shooterId, weaponId);
  result.total_bearers = bearers.length;
  result.bearers = bearers;

  const already: string[] = [];
  const committedTarget: { [modelId: string]: string } = {};
  for (const a of opts.pending ?? pendingAssignmentsOf(state)) {
    if (get(a, 'weapon_id', '') !== weaponId) continue;
    // a pending id per gun takes the model's next free token
    for (const mid of arrOf(get(a, 'model_ids', [])).map((m) => str(m))) {
      let token = mid;
      for (let i = 2; already.includes(token); i++) token = `${mid}*${i}`;
      already.push(token);
      committedTarget[token] = str(get(a, 'target_unit_id', ''));
    }
  }
  result.already_allocated = already;
  result.committed_target_by_model = committedTarget;

  const eligibility = getEligibleShooterModels(shooterId, weaponId, targetId, state, env.targeting);
  const ofModel = (token: string): string => token.split('*')[0]!;
  result.distances_inches = { ...eligibility.distances };
  for (const t of bearers) if (Object.hasOwn(eligibility.distances, ofModel(t))) result.distances_inches[t] = eligibility.distances[ofModel(t)]!;
  result.reasons = eligibility.reasons;
  const eligibleSet = new Set(bearers.filter((t) => eligibility.eligible.includes(ofModel(t))));

  for (const mid of bearers) {
    if (already.includes(mid)) {
      if (eligibleSet.has(mid) && (committedTarget[mid] ?? '') !== targetId) result.movable.push(mid);
      continue;
    }
    if (eligibleSet.has(mid)) result.eligible_remaining.push(mid);
  }
  return result;
}

/**
 * _pick_closest_n: the `n` closest model ids by `distances` (missing = INF),
 * ties by model id (§10 decision 2d) — Godot's unstable sort_custom, ported.
 */
export function pickClosestN(modelIds: readonly string[], distances: { readonly [modelId: string]: number }, n: number): string[] {
  const dist = (k: string): number => (Object.hasOwn(distances, k) ? distances[k] : INF);
  const sorted = godotSortCustom(modelIds.slice(), (a, b) => {
    if (dist(a) !== dist(b)) return dist(a) < dist(b);
    return codePointLess(str(a), str(b));
  });
  if (n >= sorted.length) return sorted;
  return sorted.slice(0, Math.max(0, n));
}

// ── blockedBearers (_compute_blocked_bearer_summary, ShootingController.gd:6463-6547) ──

export interface BlockedBearerSummary {
  total: number;
  firing: number;
  blocked: number;
  no_los: number;
  out_of_range: number;
  target_names: unknown[];
  declared: boolean;
}

export interface BlockedBearerOptions extends SplitFireQueryOptions {
  /** the controller's eligible_targets (default: get_eligible_targets for the shooter) */
  eligibleTargets?: EligibleTargetsLike;
}

/**
 * How many living bearers of `weaponId` cannot reach ANY declared target
 * (or, with nothing declared, any eligible target), split into no_los /
 * out_of_range. A bearer with both reasons across targets counts as no_los.
 */
export function blockedBearers(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, opts: BlockedBearerOptions = {}): BlockedBearerSummary {
  const summary: BlockedBearerSummary = { total: 0, firing: 0, blocked: 0, no_los: 0, out_of_range: 0, target_names: [], declared: false };
  if (shooterId === '') return summary;
  const env = previewEnv(ctx, state, opts);

  const bearers = livingBearersOf(env, state, shooterId, weaponId);
  summary.total = bearers.length;
  if (bearers.length === 0) return summary;

  const committed = new Set<string>();
  let aimed = 0; // guns, not models
  const targetIds: string[] = [];
  for (const a of opts.pending ?? pendingAssignmentsOf(state)) {
    if (get(a, 'weapon_id', '') !== weaponId) continue;
    const tid = str(get(a, 'target_unit_id', ''));
    if (tid !== '' && !targetIds.includes(tid)) targetIds.push(tid);
    for (const mid of arrOf(get(a, 'model_ids', []))) {
      committed.add(str(mid));
      aimed++;
    }
  }
  summary.firing = aimed;
  summary.declared = targetIds.length > 0;
  let eligible: EligibleTargetsLike | null = null;
  const eligibleTargets = (): EligibleTargetsLike => (eligible ??= eligibleOf(env, state, shooterId, opts.eligibleTargets));
  if (targetIds.length === 0) {
    // Nothing declared yet: measure against every currently eligible target.
    for (const tid of Object.keys(eligibleTargets())) targetIds.push(tid);
    if (targetIds.length === 0) return summary;
  }
  for (const tid of targetIds) {
    const e = eligibleTargets()[tid];
    summary.target_names.push(e !== undefined && Object.hasOwn(e, 'unit_name') ? e.unit_name : tid);
  }

  const eligibleAnywhere = new Set<string>();
  const reasonFor: { [modelId: string]: string } = {};
  for (const tid of targetIds) {
    const elig = getEligibleShooterModels(shooterId, weaponId, tid, state, env.targeting);
    for (const mid of elig.eligible) eligibleAnywhere.add(mid);
    for (const mid of Object.keys(elig.reasons)) {
      // Prefer "no_los": a blind bearer stays blind wherever it stands.
      if ((reasonFor[mid] ?? '') !== 'no_los') reasonFor[mid] = str(elig.reasons[mid]);
    }
  }

  for (const token of bearers) {
    const mid = token.split('*')[0]!;
    if (committed.has(mid)) continue;
    if (eligibleAnywhere.has(mid)) continue;
    const reason = reasonFor[mid] ?? '';
    if (reason === 'dead') continue;
    summary.blocked += 1;
    if (reason === 'out_of_range') summary.out_of_range += 1;
    else summary.no_los += 1;
  }
  return summary;
}

// ── eligibleBearers / autoAssignSoleTarget (_eligible_bearer_slice / _auto_assign_target, ShootingController.gd:6682-6765) ──

/**
 * _eligible_bearer_slice: the `modelIds` that can still fire `weaponId` at
 * `targetId` — the SAME filter the resolver uses (RulesEngine
 * ._filter_eligible_model_ids), so a declared count never over-promises.
 */
export function eligibleBearers(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, targetId: string, modelIds: readonly string[], source = 'preview', opts: PreviewEnvOptions = {}): string[] {
  if (modelIds.length === 0) return [];
  const env = previewEnv(ctx, state, opts);
  const filtered = filterEligibleModelIds(modelIds, shooterId, weaponId, targetId, state, env.targeting);
  if (filtered.dropped.length > 0) {
    ctx.logger.debug(`ShootingController: [${source}] ${weaponId} → ${targetId} — ${filtered.dropped.length} of ${modelIds.length} bearers cannot fire (range/LoS): ${JSON.stringify(filtered.reasons)}`);
  }
  return filtered.kept;
}

/**
 * _auto_assign_target: the ASSIGN_TARGET payload for aiming `weaponId` at the
 * sole eligible target — every bearer the resolver's filter keeps, with
 * `auto_assigned: true` (not a player action: it does not open the deferred
 * unit_selected_to_shoot window, LV-2). null when no bearer can reach it or
 * the phase validator would reject it (F4).
 */
export function autoAssignSoleTarget(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, targetId: string, validate: AssignValidator, opts: PreviewEnvOptions = {}): AssignPayload | null {
  const env = previewEnv(ctx, state, opts);
  const modelIds = bearerIdsOf(env, state, shooterId, weaponId);
  const eligibleIds = eligibleBearers(ctx, state, shooterId, weaponId, targetId, modelIds, 'auto-assign', { env });
  if (eligibleIds.length === 0) {
    ctx.logger.debug(`ShootingController: auto-assign skipped — no ${weaponId} bearer can reach ${targetId}`);
    return null;
  }
  const payload: AssignPayload = { weapon_id: weaponId, target_unit_id: targetId, model_ids: eligibleIds, auto_assigned: true };
  if (!validate({ type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload })) {
    ctx.logger.debug(`ShootingController: F4 auto-assign skipped (engine would reject): ${weaponId} -> ${targetId}`);
    return null;
  }
  return payload;
}

// ── unassignedWeapons (_count_unassigned_weapons, ShootingController.gd:6766-6827) ──

/**
 * Weapons (weaponRows, disabled rows included — they are Tree rows too) with a
 * living bearer that is neither allocated to a pending target nor blocked
 * (blockedBearers) — a bearer the player could still send somewhere.
 */
export function unassignedWeapons(ctx: EngineContext, state: Dict, shooterId: string, opts: BlockedBearerOptions & WeaponRowsOptions = {}): number {
  if (shooterId === '') return 0;
  const env = previewEnv(ctx, state, opts);
  const pending = opts.pending ?? pendingAssignmentsOf(state);
  const allocatedPerWeapon = new Map<string, string[]>();
  for (const a of pending) {
    const wid = str(get(a, 'weapon_id', ''));
    if (!allocatedPerWeapon.has(wid)) allocatedPerWeapon.set(wid, []);
    for (const mid of arrOf(get(a, 'model_ids', []))) allocatedPerWeapon.get(wid)!.push(str(mid));
  }
  let eligible: EligibleTargetsLike | undefined = opts.eligibleTargets;
  let unassigned = 0;
  for (const row of weaponRows(ctx, state, shooterId, { ...opts, env })) {
    const weaponId = row.weapon_id;
    if (weaponId === '') continue;
    const living = livingBearersOf(env, state, shooterId, weaponId).length;
    const allocated = allocatedPerWeapon.get(weaponId)?.length ?? 0;
    // Bearers that cannot reach any target are not a to-do item (LOS-VISIBILITY 2026-08).
    eligible ??= eligibleOf(env, state, shooterId, undefined);
    const blockedHere = blockedBearers(ctx, state, shooterId, weaponId, { env, pending, eligibleTargets: eligible }).blocked;
    if (living > allocated + blockedHere) unassigned += 1;
  }
  return unassigned;
}

// ── planBulkAssign (_on_apply_to_all_pressed / _on_quick_assign_all_to_target, ShootingController.gd:6828-7141) ──

export interface BulkAssignPlan {
  target_id: string;
  target_name: unknown;
  /** the ASSIGN_TARGET payloads, in weapon-row order */
  payloads: AssignPayload[];
  /** quick-assign: weapons skipped (engine would reject / no bearer reaches), by name */
  skipped_names: string[];
}

export interface BulkAssignOptions extends WeaponRowsOptions {
  /** 'quick_assign' (All → X: every usable row) or 'apply_to_all' (Apply to All: the rows not yet assigned) */
  mode: 'quick_assign' | 'apply_to_all';
  /** the phase validator (_assign_payload_is_valid) */
  validate: AssignValidator;
  /** the controller's eligible_targets (default: get_eligible_targets for the shooter) */
  eligibleTargets?: EligibleTargetsLike;
  /** apply_to_all: the controller's weapon_assignments (default: weaponAssignmentsOf(pending)) */
  weaponAssignments?: { readonly [weaponId: string]: string };
  /** apply_to_all default source for weaponAssignments */
  pending?: readonly PendingAssignment[];
}

/**
 * 04.01.03, GUN-TWICE: a bulk plan names every profile a model carries; keep one profile of each gun per model, the one
 * expected to do the most (the first listed of equals). Godot's rules (the faithful profile) keep them all.
 */
export function oneProfilePerGun<T extends { weapon_id: string; target_unit_id: string; model_ids: string[] }>(ctx: EngineContext, state: Dict, shooterId: string, payloads: readonly T[], opts: PreviewEnvOptions = {}): T[] {
  // GODOT DEFECT GUN-TWICE (copied): two profiles of one gun may both be named. Fixed (04.01.03): one profile of a gun per model.
  if (godotDefectOn(state, 'GUN-TWICE')) return [...payloads];
  const env = previewEnv(ctx, state, opts);
  const coverCache = new Map<string, boolean>();
  const worth = payloads.map((p) => ({ p, v: Number(previewAttack(env, shooterId, p.target_unit_id, p.weapon_id, state, { model_count_override: -1, cover_cache: coverCache }).expected_damage ?? 0) || 0 }));
  const kept: T[] = [];
  for (const { p } of [...worth].sort((a, b) => b.v - a.v)) {
    const spent = modelsOnAnotherProfile(kept, p.weapon_id, p.model_ids, shooterId, state);
    const models = p.model_ids.filter((m) => !spent.includes(m));
    if (models.length > 0) kept.push({ ...p, model_ids: models });
  }
  const order = payloads.map((p) => p.weapon_id);
  return kept.sort((a, b) => order.indexOf(a.weapon_id) - order.indexOf(b.weapon_id));
}

/**
 * The bulk assignment plan for aiming the shooter's weapons at `targetId`.
 * null when the target is not eligible (Godot prints an ERROR and does nothing).
 *
 *  - quick_assign: every row that is not disabled; validated with ALL its
 *    bearers first, then sliced to the bearers that can reach the target.
 *    11e only: the 10e unit-wide pistol exclusivity pre-check
 *    (ShootingController.gd:7021-7045, gated `edition < 11`) is dropped — the
 *    engine validator applies the 11e rules per model.
 *  - apply_to_all: every row not in weapon_assignments (disabled rows
 *    included, as Godot walks them); sliced first, then the sliced payload
 *    validated.
 */
export function planBulkAssign(ctx: EngineContext, state: Dict, shooterId: string, targetId: string, opts: BulkAssignOptions): BulkAssignPlan | null {
  const env = previewEnv(ctx, state, opts);
  const eligible = eligibleOf(env, state, shooterId, opts.eligibleTargets);
  if (targetId === '' || !Object.hasOwn(eligible, targetId)) {
    ctx.logger.debug(`ShootingController: bulk assign — target ${targetId} is no longer eligible`);
    return null;
  }
  const e = eligible[targetId];
  const plan: BulkAssignPlan = { target_id: targetId, target_name: Object.hasOwn(e, 'unit_name') ? e.unit_name : targetId, payloads: [], skipped_names: [] };
  const rows = weaponRows(ctx, state, shooterId, { ...opts, env });
  const valid = (payload: AssignPayload): boolean => opts.validate({ type: 'ASSIGN_TARGET', actor_unit_id: shooterId, payload });

  if (opts.mode === 'apply_to_all') {
    const assigned = opts.weaponAssignments ?? weaponAssignmentsOf(opts.pending ?? pendingAssignmentsOf(state));
    for (const row of rows) {
      const weaponId = row.weapon_id;
      if (weaponId === '' || Object.hasOwn(assigned, weaponId)) continue;
      const modelIds = bearerIdsOf(env, state, shooterId, weaponId);
      const firingIds = eligibleBearers(ctx, state, shooterId, weaponId, targetId, modelIds, 'apply-to-all', { env });
      if (firingIds.length === 0) continue;
      const payload: AssignPayload = { weapon_id: weaponId, target_unit_id: targetId, model_ids: firingIds };
      if (!valid(payload)) {
        ctx.logger.debug(`ShootingController: F4 apply-to-all skipped (engine would reject): ${weaponId}`);
        continue;
      }
      plan.payloads.push(payload);
    }
    plan.payloads = oneProfilePerGun(ctx, state, shooterId, plan.payloads, { ...opts, env });
    return plan;
  }

  for (const row of rows) {
    const weaponId = row.weapon_id;
    // only selectable rows (a disabled row is not selectable)
    if (weaponId === '' || row.disabled) continue;
    const modelIds = bearerIdsOf(env, state, shooterId, weaponId);
    if (!valid({ weapon_id: weaponId, target_unit_id: targetId, model_ids: modelIds })) {
      plan.skipped_names.push(row.name);
      ctx.logger.debug(`ShootingController: F4 quick-assign skipped (engine would reject): ${weaponId}`);
      continue;
    }
    const firingIds = eligibleBearers(ctx, state, shooterId, weaponId, targetId, modelIds, 'quick-assign', { env });
    if (firingIds.length === 0) {
      plan.skipped_names.push(row.name);
      ctx.logger.debug(`ShootingController: quick-assign skipped — no ${weaponId} bearer can reach ${targetId}`);
      continue;
    }
    plan.payloads.push({ weapon_id: weaponId, target_unit_id: targetId, model_ids: firingIds });
  }
  plan.payloads = oneProfilePerGun(ctx, state, shooterId, plan.payloads, { ...opts, env });
  ctx.logger.debug(`[ShootingController] P3-113: Quick-assigned ${plan.payloads.length} weapons to ${str(plan.target_name)} (${targetId}), skipped ${plan.skipped_names.length}`);
  return plan;
}

// ── aggregateForecast (_assigned_bearer_count / _calc_weapon_expected_damage / _update_aggregate_damage_preview, 7549-7685) ──

/** _assigned_bearer_count: bearers of `weaponId` pending against `targetId` (0 = nothing declared). */
export function assignedBearerCount(pending: readonly PendingAssignment[], weaponId: string, targetId: string): number {
  let count = 0;
  for (const a of pending) {
    if (get(a, 'weapon_id', '') !== weaponId) continue;
    if (get(a, 'target_unit_id', '') !== targetId) continue;
    count += arrOf(get(a, 'model_ids', [])).length;
  }
  return count;
}

export interface WeaponForecastOptions extends PreviewEnvOptions {
  /** > 0: forecast this many bearers (a split-fire slice) */
  modelCountOverride?: number;
  coverCache?: Map<string, boolean>;
}

/** _calc_weapon_expected_damage: RulesEngine.preview_attack for the shooter's weapon ({} on failure). */
export function weaponExpectedDamage(ctx: EngineContext, state: Dict, shooterId: string, weaponId: string, targetId: string, opts: WeaponForecastOptions = {}): Dict {
  const env = previewEnv(ctx, state, opts);
  return previewAttack(env, shooterId, targetId, weaponId, state, { model_count_override: opts.modelCountOverride ?? -1, cover_cache: opts.coverCache ?? new Map() });
}

export interface AggregateWeapon {
  weapon_id: string;
  name: unknown;
  dmg: number;
  kills: number;
  hits: number;
  wounds: number;
  tags: unknown[];
}

export interface AggregateTarget {
  target_id: string;
  name: unknown;
  total_dmg: number;
  /** min(total_dmg / wounds_per_model, alive); 0 when wounds_per_model <= 0 */
  total_kills: number;
  alive: number;
  wounds_per_model: unknown;
  toughness: unknown;
  save: unknown;
  invuln: unknown;
  fnp: unknown;
  weapons: AggregateWeapon[];
}

export interface AggregateForecast {
  targets: AggregateTarget[];
  grand_total_dmg: number;
  grand_total_kills: number;
}

export interface AggregateForecastOptions extends PreviewEnvOptions {
  /** the controller's weapon_assignments (default: weaponAssignmentsOf(pending)) */
  weaponAssignments?: { readonly [weaponId: string]: string };
  /** ShootingPhase.pending_assignments (default: phase_state.shooting) */
  pending?: readonly PendingAssignment[];
  coverCache?: Map<string, boolean>;
}

/**
 * _update_aggregate_damage_preview: expected damage of every assigned weapon,
 * grouped by target (only the bearers declared against that target when any
 * are), with per-target kills capped by the living models. null when nothing
 * is assigned (the panel is hidden).
 */
export function aggregateForecast(ctx: EngineContext, state: Dict, shooterId: string, opts: AggregateForecastOptions = {}): AggregateForecast | null {
  const env = previewEnv(ctx, state, opts);
  const pending = opts.pending ?? pendingAssignmentsOf(state);
  const assignments = opts.weaponAssignments ?? weaponAssignmentsOf(pending);
  if (Object.keys(assignments).length === 0) return null;
  const coverCache = opts.coverCache ?? new Map<string, boolean>();

  const targetData = new Map<string, AggregateTarget>();
  for (const weaponId of Object.keys(assignments)) {
    const targetId = assignments[weaponId];
    const aggSlice = assignedBearerCount(pending, weaponId, targetId);
    const result = previewAttack(env, shooterId, targetId, weaponId, state, { model_count_override: aggSlice > 0 ? aggSlice : -1, cover_cache: coverCache });
    if (isEmptyDict(result)) continue;
    if (!targetData.has(targetId)) {
      const targetUnit = unitOf(state, targetId);
      const stats = dictOf(get(dictOf(get(targetUnit, 'meta', {})), 'stats', {}));
      targetData.set(targetId, {
        target_id: targetId,
        name: result.target_name,
        total_dmg: 0.0,
        total_kills: 0.0,
        alive: countAliveModels(targetUnit),
        wounds_per_model: get(stats, 'wounds', 1),
        toughness: get(stats, 'toughness', 4),
        save: get(stats, 'save', 4),
        invuln: get(stats, 'invulnerable_save', 0),
        fnp: get(stats, 'fnp', 0),
        weapons: [],
      });
    }
    const td = targetData.get(targetId)!;
    td.total_dmg += Number(result.expected_damage);
    td.weapons.push({
      weapon_id: weaponId,
      name: result.weapon_name,
      dmg: Number(result.expected_damage),
      kills: Number(result.expected_models_killed),
      hits: Number(result.expected_hits),
      wounds: Number(result.expected_wounds),
      tags: arrOf(result.active_tags),
    });
  }

  for (const td of targetData.values()) {
    const wpm = Number(td.wounds_per_model);
    if (wpm > 0) td.total_kills = Math.min(td.total_dmg / wpm, td.alive);
  }
  const out: AggregateForecast = { targets: [...targetData.values()], grand_total_dmg: 0.0, grand_total_kills: 0.0 };
  for (const td of out.targets) {
    out.grand_total_dmg += td.total_dmg;
    out.grand_total_kills += td.total_kills;
  }
  ctx.logger.debug(`P3-114: Aggregate damage preview — ${Object.keys(assignments).length} weapons assigned, ${out.grand_total_dmg.toFixed(1)} total expected damage`);
  return out;
}

/**
 * The phase's own ASSIGN_TARGET validation (ShootingController._assign_payload_is_valid
 * calls ShootingPhase.validate_action directly, without the window gate): the
 * AssignValidator to pass to autoAssignSoleTarget / planBulkAssign in a live game.
 */
export function shootingAssignValidator(ctx: EngineContext, state: Dict): AssignValidator {
  return (action: AssignAction): boolean => shootingFor(ctx, state, null).validate(action as never).valid !== false;
}
