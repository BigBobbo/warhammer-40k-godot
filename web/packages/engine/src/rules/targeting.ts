// Ranged target eligibility (checklist 2.2): which enemy units a unit may
// shoot, why a target is refused, which models can fire a weapon at it, and
// the targeting helpers the attack pipeline reads.
// Godot (RulesEngine.gd): get_eligible_targets (:7146), get_target_ineligibility_reason
// / explain_target_ineligibility / _ineligible (:7316-7467), max_ranged_weapon_range_inches
// (:6714), unit_within_weapon_reach (:6741), _check_target_visibility (:6755),
// get_critical_hit threshold helpers live in thresholds.ts (session I),
// _get_min_distance_to_target_rules (:12385), has_indirect_fire (:11760),
// count_models_in_half_range (:11812), get_eligible_shooter_models (:11873),
// _filter_eligible_model_ids (:11989), validate_blast_targeting (:11272),
// big_guns_never_tire_penalty_applies (:9291), has_lone_operative (:9841),
// get_lone_operative_range (:9965), ork11e_det_range_bonus (:10237),
// _snap_is_close_quarters_weapon (:1610).
//
// 11th edition only (plan §10.1). Codex calls go through ctx.codex hooks
// (deps.env); without an env every hook is neutral (codex-free armies).
// Leaked UI rules (leaked-ui-rules.md §2.1): ShootingController's
// _report_no_eligible_targets / _compute_blocked_bearer_summary /
// _eligible_bearer_slice are thin readers of these functions; no rule of
// theirs is missing here (their range-band and nearest-target helpers are UI
// or AI policy, Phase 4/5).
//
// GODOT DEFECT (copied as-is, plan §10.3; listed in .llm/godot-defects-copied.md):
//   D-TGT-1  explain_target_ineligibility does not mirror get_eligible_targets
//            exactly: it skips the Hunter-profile filter (04.01.03) and the 11e
//            [CLOSE-QUARTERS]-counts-as-[PISTOL] relaxation, and measures from
//            every actor model (not only weapon bearers), so it can answer ""
//            for a target the list refuses, or a reason for one it accepts.
//   D-TGT-2  Both read the *flag* units.<id>.flags.in_engagement (set by the
//            phases) for the Pistol / Big Guns Never Tire gates, not the live
//            engagement geometry the 11e shooting types use.
//   D-TGT-3  The 10e "cannot target enemies engaged with friendly units" gate
//            (_is_target_in_friendly_engagement, non-MONSTER/VEHICLE targets)
//            is still applied at 11e by get_eligible_targets / validate_shoot.
//            (11e 17.03 forbids engaged non-M/V targets for everyone; the 10e
//            gate only covers friendly engagement and lets other enemies pass.)

import { isTrackedState, stateEpoch, withEpochCaches } from '../core/epoch.ts';
import { gdFormat, str } from '../compat/format.ts';
import { isZero } from '../compat/f32.ts';
import { gdRound } from '../compat/math.ts';
import { pxToInches } from '../geometry/bases.ts';
import { fromWeapon, hasAbility } from '../weapons/ability-registry.ts';
import { hunterProfileTargetKeywords, isBlastWeapon, isMonsterOrVehicle, isPistolWeapon, weaponCanTargetGiven, weaponProfileCanTarget } from '../weapons/keywords.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import { hasEffectGrantBlast } from '../effects/query.ts';
import { FLAG_PSYCHIC_VEIL } from '../effects/vocabulary.ts';
import { get, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { HookEnv, HookArgs, HooksOfKind } from '../codex/hooks.ts';
import { attachedUnitModels } from './attached.ts';
import type { EngagementDeps, UnitDeps, WeaponDeps } from './deps.ts';
import { modelDistancePxState } from './state-geometry.ts';
import { checkUnitsInEngagementRange, isAttachedUnitEngaged, isTargetInFriendlyEngagement, isTargetWithinEngagementRange } from './engagement.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { modelPosPx } from './targeting-geometry.ts';
import {
  checkLineOfSight,
  checkTargetVisibilityCore,
  detectionRangeInchesFor,
  firstDigits,
  hiddenModelVisibleTo,
  hiddenModelVisibleToCached,
  HIDDEN_DETECTION_RANGE_INCHES,
  newHiddenCache,
} from './visibility.ts';
import type { VisibilityDeps, VisibilityVerdict } from './visibility.ts';
import { weaponOwnerKey, withWeaponOwner } from '../weapons/catalog.ts';

/** Everything targeting reads besides the board. */
export interface TargetingDeps extends WeaponDeps, UnitDeps, EngagementDeps, VisibilityDeps {
  /** get_weapon_profile tables for the src/weapons keyword predicates (must agree with getWeaponProfile). */
  tables: WeaponTables;
}

// ── codex hooks (neutral without an env) ─────────────────────────────────

export function codexAny<N extends HooksOfKind<'any'>>(env: HookEnv | undefined, name: N, ...args: HookArgs[N]): boolean {
  if (env === undefined) return false;
  return env.ctx.codex.any(name, env, ...args);
}

export function codexSum<N extends HooksOfKind<'sum'>>(env: HookEnv | undefined, name: N, ...args: HookArgs[N]): number {
  if (env === undefined) return 0;
  return env.ctx.codex.sum(name, env, ...args);
}

// ── small helpers ────────────────────────────────────────────────────────

function unitsOf(board: Dict): Dict {
  return get(board, 'units', {}) as Dict;
}

function isEmptyDict(d: unknown): boolean {
  return d === null || typeof d !== 'object' || Object.keys(d as Dict).length === 0;
}

function hasAlive(unit: Dict): boolean {
  for (const m of get(unit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) return true;
  return false;
}

/** `unit.meta.display_name`, else `meta.name`, else the id (Godot's nested .get defaults). */
export function unitDisplayName(unit: Dict, fallback: string): unknown {
  const meta = get(unit, 'meta', {}) as Dict;
  return get(meta, 'display_name', get(meta, 'name', fallback));
}

/** GDScript `x == null` for a Variant read with `.get(key, null)`. */
function isNull(v: unknown): boolean {
  return v === null || v === undefined;
}

// ── weapon / unit predicates ─────────────────────────────────────────────

/**
 * RulesEngine.has_indirect_fire: special_rules contains "indirect fire", or an INDIRECT FIRE keyword.
 * `profile` (perf, not in Godot): deps.getWeaponProfile(weaponId, board) when the caller already has
 * it (a rebuild reads the same weapon: the D-CAT-3 keyword append is made by the first build).
 */
export function hasIndirectFire(weaponId: string, board: Dict, deps: Pick<WeaponDeps, 'getWeaponProfile'>, profile: Dict = deps.getWeaponProfile(weaponId, board)): boolean {
  if (isEmptyDict(profile)) return false;
  if (str(get(profile, 'special_rules', '')).toLowerCase().includes('indirect fire')) return true;
  for (const kw of get(profile, 'keywords', []) as unknown[]) if (str(kw).toUpperCase() === 'INDIRECT FIRE') return true;
  return false;
}

/** RulesEngine._snap_is_close_quarters_weapon: [PISTOL] or [CLOSE-QUARTERS] (24.07 / 24.27). */
export function isCloseQuartersWeapon(weaponId: string, board: Dict, deps: Pick<TargetingDeps, 'getWeaponProfile' | 'tables'>): boolean {
  if (isPistolWeapon(weaponId, board, deps.tables)) return true;
  const abilities = fromWeapon(deps.getWeaponProfile(weaponId, board));
  return hasAbility(abilities, 'close_quarters') || hasAbility(abilities, 'pistol');
}

/** RulesEngine.has_lone_operative: "Lone Operative" (incl. "Lone Operative X\"") or a codex conditional grant. */
export function hasLoneOperative(unit: Dict, deps: Pick<UnitDeps, 'unitHas'> & Pick<VisibilityDeps, 'env'>): boolean {
  if (deps.unitHas(unit, 'lone operative')) return true;
  for (const ab of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let nm = '';
    if (typeof ab === 'string') nm = ab;
    else if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) nm = str(get(ab, 'name', ''));
    if (nm.toLowerCase().includes('lone operative')) return true;
  }
  // WP-O6 / WP-S4 / WP-M4a conditional Lone Operative (OrkAbilities11e, SWAbilities11e, SMAbilitiesA).
  return codexAny(deps.env, 'conditional_lone_operative', unit);
}

/** RulesEngine.get_lone_operative_range: the X of "Lone Operative X\"", else 12". */
export function getLoneOperativeRange(unit: Dict): number {
  for (const ab of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let nm = '';
    if (typeof ab === 'string') nm = ab;
    else if (ab !== null && typeof ab === 'object' && !Array.isArray(ab)) nm = str(get(ab, 'name', ''));
    if (nm.toLowerCase().includes('lone operative')) {
      const d = firstDigits(nm);
      if (d !== '') return Number.parseInt(d, 10);
    }
  }
  return 12.0;
}

/**
 * RulesEngine.ork11e_det_range_bonus: codex Range bonuses (Dakka! Dakka! Dakka!,
 * Targetin' Squigs, Custodes detachments, Thunderous Force).
 */
export function rangeBonusInches(actorUnit: Dict, weaponProfile: Dict, env: HookEnv | undefined): number {
  return codexSum(env, 'range_bonus_inches', actorUnit, weaponProfile) + codexSum(env, 'range_bonus', actorUnit, weaponProfile);
}

/** A weapon profile's range in inches: `profile.get("range", dflt)` + codex bonus. */
function rangeOf(profile: Dict, dflt: number, actorUnit: Dict, env: HookEnv | undefined): number {
  return Number(get(profile, 'range', dflt)) + rangeBonusInches(actorUnit, profile, env);
}

/**
 * RulesEngine._get_min_distance_to_target_rules: closest edge-to-edge distance
 * (inches) between alive models (positions never skipped: a missing position
 * measures from (0, 0)); Infinity when none.
 */
export function minDistanceToTargetRules(unitId: string, targetId: string, board: Dict): number {
  const units = unitsOf(board);
  const unit = get(units, unitId, {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  let best = Infinity;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true))) continue;
      best = Math.min(best, pxToInches(modelDistancePxState(m, tm)));
    }
  }
  return best;
}

// ── visibility of one weapon ─────────────────────────────────────────────

/** RulesEngine._check_target_visibility(actor_unit_id, target_unit_id, weapon_id, board). */
function checkTargetVisibilityOwned(actorUnitId: string, targetUnitId: string, weaponId: string, board: Dict, deps: TargetingDeps): VisibilityVerdict {
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  const profile = deps.getWeaponProfile(weaponId, board);
  if (isEmptyDict(actor) || isEmptyDict(target) || isEmptyDict(profile)) return { visible: false, reason: 'Invalid units or weapon' };
  const rangeIn = rangeOf(profile, 12, actor, deps.env);
  return checkTargetVisibilityCore(actor, target, rangeIn, hasIndirectFire(weaponId, board, deps, profile), get(profile, 'name', weaponId), board, deps);
}

/**
 * Per (actor, target) pair inside one getEligibleTargets call: the non-Indirect verdicts
 * of checkTargetVisibilityCore already computed, by weapon range. That verdict is "some
 * alive, positioned actor / target model pair within range, the target model not hidden
 * from it, with LoS": nothing but the distance test depends on the weapon, so it is
 * monotonic in the range (visible at r => visible at any r' >= r; not visible at r =>
 * not visible at any r' <= r), and that path logs nothing. Indirect Fire weapons and
 * non-finite ranges are always run (the Indirect path logs per weapon).
 */
interface RangeVerdicts {
  visibleAt: number;
  hiddenAt: number;
}

/**
 * Perf (not in Godot): one weapon's target-independent inputs to visibleWithMemo, kept for one
 * getEligibleTargets call (same actor, same board): the profile's emptiness and name, its range
 * with the codex Range bonus (range_bonus_inches / range_bonus hooks: pure, they read the actor
 * and the profile only) and the [INDIRECT FIRE] test.
 */
interface WeaponVisInputs { empty: boolean; name: unknown; rangeIn: number; indirect: boolean }

function visibleWithMemo(actorUnitId: string, targetUnitId: string, weaponId: string, board: Dict, deps: TargetingDeps, memo: RangeVerdicts, weaponInputs?: Map<string, WeaponVisInputs>): boolean {
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  let wi = weaponInputs?.get(weaponId);
  if (wi === undefined) {
    const profile = deps.getWeaponProfile(weaponId, board);
    const empty = isEmptyDict(profile);
    wi = empty || isEmptyDict(actor)
      ? { empty: true, name: '', rangeIn: 0, indirect: false }
      : { empty: false, name: get(profile, 'name', weaponId), rangeIn: rangeOf(profile, 12, actor, deps.env), indirect: hasIndirectFire(weaponId, board, deps, profile) };
    if (!isEmptyDict(actor)) weaponInputs?.set(weaponId, wi);
  }
  if (isEmptyDict(actor) || isEmptyDict(target) || wi.empty) return false;
  const rangeIn = wi.rangeIn;
  const indirect = wi.indirect;
  if (!indirect && Number.isFinite(rangeIn)) {
    if (rangeIn >= memo.visibleAt) return true;
    if (rangeIn <= memo.hiddenAt) return false;
  }
  const visible = checkTargetVisibilityCore(actor, target, rangeIn, indirect, wi.name, board, deps).visible;
  if (!indirect && Number.isFinite(rangeIn)) {
    if (visible) memo.visibleAt = Math.min(memo.visibleAt, rangeIn);
    else memo.hiddenAt = Math.max(memo.hiddenAt, rangeIn);
  }
  return visible;
}

// ── eligible targets ─────────────────────────────────────────────────────

export interface EligibleTarget {
  weapons_in_range: string[];
  unit_name: unknown;
  in_engagement_range: unknown;
  is_bgnt: boolean;
}

/** Lone Operative and Psychic Veil distance gates shared by the list, the explanation and validate_shoot. */
function loneOperativeBlocks(actorUnitId: string, targetUnitId: string, target: Dict, board: Dict, deps: TargetingDeps): { blocked: boolean; minDist: number; range: number } {
  if (hasLoneOperative(target, deps) && isNull(get(target, 'attached_to', null))) {
    const chars = get(get(target, 'attachment_data', {}), 'attached_characters', []) as unknown[];
    if (chars.length === 0) {
      const minDist = minDistanceToTargetRules(actorUnitId, targetUnitId, board);
      const range = getLoneOperativeRange(target);
      return { blocked: minDist > range, minDist, range };
    }
  }
  return { blocked: false, minDist: 0, range: 0 };
}

/** getEligibleTargets' TS-only options (the agreed shape; a bare boolean means { keysOnly }). */
export interface EligibleTargetsOptions {
  /**
   * For callers that read only WHICH targets are eligible (e.g. snap shooting): a target's weapon
   * scan stops at its first visible weapon, so weapons_in_range holds that one weapon; the keys
   * are unchanged.
   */
  keysOnly?: boolean;
  /**
   * The board the per-weapon visibility checks (checkTargetVisibility) read, when `board` is a
   * derived copy that differs from it only in what visibility never reads. Snap shooting
   * (attack/overwatch.ts) passes Godot's _snap_board_unengaged copy as `board` (flags.in_engagement
   * of the shooter's components; the loadout stamps its weapon queries write) and the live state
   * here, so the visibility scans hit the tracked state's caches.
   */
  visibilityBoard?: Dict;
}

/**
 * RulesEngine.get_eligible_targets(actor_unit_id, board, first_match_only,
 * only_target_ids): target id -> {weapons_in_range, unit_name,
 * in_engagement_range, is_bgnt}, in board order. `opts`: EligibleTargetsOptions,
 * or a boolean keysOnly followed by the options (both call shapes are in use).
 */
function getEligibleTargetsOwned(actorUnitId: string, board: Dict, deps: TargetingDeps, firstMatchOnly = false, onlyTargetIds: readonly string[] | null = null, opts: EligibleTargetsOptions | boolean = {}, legacyOpts: EligibleTargetsOptions = {}): { [targetId: string]: EligibleTarget } {
  // The agreed shape is opts: EligibleTargetsOptions; a boolean there means keysOnly, and then the
  // older 7th-argument options object (keysOnly, opts) is still honoured.
  const o: EligibleTargetsOptions = typeof opts === 'boolean' ? { ...legacyOpts, keysOnly: opts } : opts;
  const keysOnly = o.keysOnly === true;
  // Perf (not in Godot): a READ-ONLY query, so the epoch caches (weapon profiles, visibility) stay on
  // inside it even while the pipeline runs (core/epoch.ts withEpochCaches: an epoch bump on entry and
  // on exit, so nothing cached before or after is shared; the epoch audit checks the region writes
  // nothing but the lazy loadout stamps). The visibility board too when it is another object (snap
  // targets: an unengaged copy for targeting, the live board for visibility).
  const visBoard = o.visibilityBoard ?? board;
  const run = () => getEligibleTargetsImpl(actorUnitId, board, deps, firstMatchOnly, onlyTargetIds, keysOnly, visBoard);
  return withEpochCaches(board, () => (visBoard === board ? run() : withEpochCaches(visBoard, run)));
}

/** A weapon's target-independent filters in getEligibleTargets (read-only: shared between calls). */
interface WeaponFacts { readonly hunter: readonly string[]; readonly pistol: boolean }

/**
 * Perf (not in Godot): the weapon facts map of one getEligibleTargets call. On a TRACKED board
 * (core/epoch.ts: isTrackedState; inside withEpochCaches during the pipeline too, where the epoch
 * is bumped on entry and exit) it is kept per epoch and per legacy weapon table (tables.legacy, the
 * only part of `tables` getWeaponProfile reads), so every shooter asked about in that epoch shares
 * it. Both facts read only getWeaponProfile(weaponId, board, tables): the board's datasheet weapons
 * (or the legacy table), which an epoch does not change. The D-CAT-3 keyword append a profile
 * build may make lands in the weapon's own keywords before the first answer is read, and Hunter's
 * reads (target_restrictions, abilities, special_rules) come before it. Untracked boards (AI
 * views, copies) get a fresh map per call, as before.
 */
const NO_LEGACY = {};
const weaponFactsMemo = new WeakMap<object, { epoch: number; byLegacy: WeakMap<object, Map<string, WeaponFacts>> }>();
function weaponFactsFor(board: Dict, tables: WeaponTables | undefined): Map<string, WeaponFacts> {
  if (!isTrackedState(board)) return new Map();
  const epoch = stateEpoch(board);
  let m = weaponFactsMemo.get(board);
  if (m === undefined || m.epoch !== epoch) {
    m = { epoch, byLegacy: new WeakMap() };
    weaponFactsMemo.set(board, m);
  }
  const legacy = (tables?.legacy ?? NO_LEGACY) as object;
  let facts = m.byLegacy.get(legacy);
  if (facts === undefined) m.byLegacy.set(legacy, (facts = new Map()));
  return facts;
}

/** weapons' facts entry for weaponId, computed on first use. */
function weaponFactsOf(weapons: Map<string, WeaponFacts>, weaponId: string, board: Dict, tables: WeaponTables | undefined): WeaponFacts {
  // (D-CAT-2 fixed: a weapon id's facts are its owner's: the key carries the unit whose weapons are looked up)
  const owner = weaponOwnerKey(board);
  const key = owner === '' ? weaponId : `${owner}\u0000${weaponId}`;
  let f = weapons.get(key);
  if (f === undefined) {
    f = { hunter: hunterProfileTargetKeywords(weaponId, board, tables), pistol: isPistolWeapon(weaponId, board, tables) };
    weapons.set(key, f);
  }
  return f;
}

/**
 * Is the shooter engaged (the Pistol / [CLOSE-QUARTERS] / Big Guns Never Tire gates)?
 * GODOT DEFECT D-TGT-2 (copied; fix plan .llm/defect-fix-plan.md): the phases' flag units.<id>.flags.in_engagement.
 * Fixed (03.04 engaged = within engagement range, txt:542-552; 10.06, txt:1522-1524): the live geometry (an Attached
 * unit: any of its units, 19.01); a 15.09 snap-shooting copy (attack/overwatch.ts snapBoardUnengaged) reads unengaged.
 */
export function actorEngaged(actorUnitId: string, actor: Dict, board: Dict): boolean {
  const flags = get(actor, 'flags', {}) as Dict;
  if (godotDefectOn(board, 'D-TGT-2')) return truthy(get(flags, 'in_engagement', false));
  if (truthy(get(flags, 'snap_unengaged', false))) return false;
  return isAttachedUnitEngaged(actorUnitId, board);
}

/**
 * The 10e gate "a non-MONSTER / VEHICLE target engaged with one of your other units cannot be shot".
 * GODOT DEFECT D-TGT-3 (copied; fix plan .llm/defect-fix-plan.md): applied even to the enemy the shooter is itself
 * engaged with. Fixed (10.06 "Models in your unit can target enemy units your unit is engaged with", txt:1530-1531):
 * an engaged shooter's close-quarters target is not refused because another friendly unit is engaged with it too.
 * Otherwise the gate stays: for an unengaged shooter it is 04.02's "Unengaged" (txt:638-642; 17.03 M/V excepted,
 * txt:2898-2906), which the list and the explanation would lose without it.
 */
export function friendlyEngagementBlocks(targetUnitId: string, target: Dict, actorUnitId: string, actorOwner: unknown, units: Dict, board: Dict): boolean {
  if (isMonsterOrVehicle(target) || !isTargetInFriendlyEngagement(targetUnitId, actorUnitId, actorOwner, units, board)) return false;
  // GODOT DEFECT D-TGT-3 (copied; fix plan .llm/defect-fix-plan.md): Godot refuses even the shooter's own close-quarters target.
  if (godotDefectOn(board, 'D-TGT-3')) return true;
  const actor = get(units, actorUnitId, {}) as Dict;
  return !(actorEngaged(actorUnitId, actor, board) && isTargetWithinEngagementRange(actorUnitId, targetUnitId, board));
}

function getEligibleTargetsImpl(actorUnitId: string, board: Dict, deps: TargetingDeps, firstMatchOnly: boolean, onlyTargetIds: readonly string[] | null, keysOnly: boolean, visBoard: Dict): { [targetId: string]: EligibleTarget } {
  const eligible: { [targetId: string]: EligibleTarget } = {};
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  if (isEmptyDict(actor)) return eligible;
  const actorOwner = get(actor, 'owner', 0);
  const inEng = actorEngaged(actorUnitId, actor, board);
  // (the entry's in_engagement_range: the flag as read, Godot-faithful; the verdict used when D-TGT-2 is fixed)
  // GODOT DEFECT D-TGT-2 (copied; fix plan .llm/defect-fix-plan.md): Godot reports the stored in_engagement flag.
  const actorInEngagement = godotDefectOn(board, 'D-TGT-2') ? get(get(actor, 'flags', {}), 'in_engagement', false) : inEng;
  const actorIsMV = isMonsterOrVehicle(actor);
  const unitWeapons = deps.getUnitWeapons(actorUnitId, board);
  const only = onlyTargetIds !== null && onlyTargetIds.length > 0 ? new Set(onlyTargetIds) : null;
  const weaponInputs = new Map<string, WeaponVisInputs>();
  // Per-call weapon facts: the board is read-only here, so a weapon's Hunter keywords and PISTOL
  // test (each a getWeaponProfile build) are the same for every target (AI1, tree 8 profile).
  // On a TRACKED board they are shared by every call in the epoch (weaponFactsFor): every shooter.
  const weaponFacts = weaponFactsFor(board, deps.tables);
  const factsOf = (weaponId: string): WeaponFacts => weaponFactsOf(weaponFacts, weaponId, board, deps.tables);

  for (const targetUnitId of Object.keys(units)) {
    if (only !== null && !only.has(targetUnitId)) continue;
    const target = units[targetUnitId] as Dict;
    if (get(target, 'owner', 0) === actorOwner) continue;
    if (!isNull(get(target, 'attached_to', null))) continue;
    if (!isNull(get(target, 'embarked_in', null))) continue;
    if (!hasAlive(target)) continue;
    if (friendlyEngagementBlocks(targetUnitId, target, actorUnitId, actorOwner, units, board)) continue;
    const lo = loneOperativeBlocks(actorUnitId, targetUnitId, target, board, deps);
    if (lo.blocked) {
      deps.log?.(gdFormat("RulesEngine: Lone Operative — target '%s' cannot be targeted (closest actor model is %.1f\" away, must be within %d\")", [get(get(target, 'meta', {}), 'name', targetUnitId), lo.minDist, Math.trunc(lo.range)]));
      continue;
    }
    if (truthy(get(get(target, 'flags', {}), FLAG_PSYCHIC_VEIL, false))) {
      const minDist = minDistanceToTargetRules(actorUnitId, targetUnitId, board);
      if (minDist > 18.0) {
        deps.log?.(gdFormat("RulesEngine: Psychic Veil — target '%s' cannot be targeted (closest actor model is %.1f\" away, must be within 18\")", [get(get(target, 'meta', {}), 'name', targetUnitId), minDist]));
        continue;
      }
    }
    const targetInEr = inEng ? isTargetWithinEngagementRange(actorUnitId, targetUnitId, board) : false;

    const weaponsInRange: string[] = [];
    const checked = new Set<string>();
    const rangeMemo: RangeVerdicts = { visibleAt: Infinity, hiddenAt: -Infinity };
    for (const modelId of Object.keys(unitWeapons)) {
      const model = deps.resolveBearerModel(actor, modelId, board);
      if (!truthy(model) || !truthy(get(model, 'alive', true))) continue;
      for (const weaponId of unitWeapons[modelId]) {
        if (weaponsInRange.includes(weaponId) || checked.has(weaponId)) continue;
        checked.add(weaponId);
        const facts = factsOf(weaponId);
        // weaponProfileCanTarget with the weapon's Hunter keywords from facts (keywords.ts weaponCanTargetGiven, AI2 ed581f87e).
        if (!weaponCanTargetGiven(facts.hunter, target, board)) continue;
        let isPistol = facts.pistol;
        if (!isPistol && inEng) {
          isPistol = isCloseQuartersWeapon(weaponId, board, deps) || codexAny(deps.env, 'weapon_gets_close_quarters', deps.getWeaponProfile(weaponId, board), actor);
        }
        if (inEng) {
          if (isPistol) {
            if (!targetInEr) continue;
          } else if (!actorIsMV) continue;
        }
        if (visibleWithMemo(actorUnitId, targetUnitId, weaponId, visBoard, deps, rangeMemo, weaponInputs)) {
          weaponsInRange.push(weaponId);
          if (firstMatchOnly || keysOnly) break;
        }
      }
      if ((firstMatchOnly || keysOnly) && weaponsInRange.length > 0) break;
    }
    if (weaponsInRange.length > 0) {
      eligible[targetUnitId] = {
        weapons_in_range: weaponsInRange,
        unit_name: unitDisplayName(target, targetUnitId),
        in_engagement_range: actorInEngagement,
        is_bgnt: actorIsMV && inEng,
      };
      if (firstMatchOnly) return eligible;
    }
  }
  return eligible;
}

/**
 * Perf (not in Godot): whether getEligibleTargets(actorUnitId, board, deps, true) has an entry
 * (ShootingPhase._has_eligible_targets' first test), with the same log lines. The same per-target
 * tests in board order, but:
 * - the weapons (alive bearers in model order, each weapon once) and their target-independent
 *   filters (Hunter keywords, the engagement-range class) are computed once, not per target;
 * - for a target that cannot log (no Lone Operative, no Psychic Veil), the friendly-engagement
 *   test runs only once a weapon sees it, and the target's engagement-range test only when a
 *   [PISTOL] weapon needs it (both are pure reads; the answer is their conjunction);
 * - a target is not scanned when no weapon is left (nothing can see it, nothing logs).
 */
function hasEligibleTargetOwned(actorUnitId: string, board: Dict, deps: TargetingDeps): boolean {
  if (ASSERT_HAS_ELIGIBLE_TARGET) return hasEligibleTargetAsserted(actorUnitId, board, deps);
  return withEpochCaches(board, () => hasEligibleTargetImpl(actorUnitId, board, deps));
}

/**
 * Assertion mode (environment W40K_ASSERT_HET=1, e.g. under bench-game --check): every call also
 * runs getEligibleTargets(actorUnitId, board, deps, true) and throws unless both give the same
 * answer and the same log lines (each run's lines captured, then the reference's logged once).
 */
const ASSERT_HAS_ELIGIBLE_TARGET = (globalThis as { process?: { env?: { [k: string]: string | undefined } } }).process?.env?.W40K_ASSERT_HET === '1';
let assertedCalls = 0;

function hasEligibleTargetAsserted(actorUnitId: string, board: Dict, deps: TargetingDeps): boolean {
  const want: string[] = [];
  const got: string[] = [];
  const ref = Object.keys(getEligibleTargets(actorUnitId, board, { ...deps, log: (l: string) => { want.push(l); } }, true)).length > 0;
  const fast = withEpochCaches(board, () => hasEligibleTargetImpl(actorUnitId, board, { ...deps, log: (l: string) => { got.push(l); } }));
  if (ref !== fast || want.join('\n') !== got.join('\n')) {
    throw new Error(`hasEligibleTarget(${actorUnitId}) = ${fast} with logs ${JSON.stringify(got)}; getEligibleTargets(first match) non-empty = ${ref} with logs ${JSON.stringify(want)}`);
  }
  for (const l of want) deps.log?.(l);
  if (assertedCalls++ === 0) {
    (globalThis as { process?: { on?: (e: string, f: () => void) => void } }).process?.on?.('exit', () => console.error(`W40K_ASSERT_HET: hasEligibleTarget == getEligibleTargets(first match) non-empty on all ${assertedCalls} calls (answers and logs)`));
  }
  return ref;
}

interface ExistenceWeapon { id: string; hunter: readonly string[]; needsEr: boolean }

function hasEligibleTargetImpl(actorUnitId: string, board: Dict, deps: TargetingDeps): boolean {
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  if (isEmptyDict(actor)) return false;
  const actorOwner = get(actor, 'owner', 0);
  const inEng = actorEngaged(actorUnitId, actor, board);
  const actorIsMV = isMonsterOrVehicle(actor);
  const unitWeapons = deps.getUnitWeapons(actorUnitId, board);
  // getEligibleTargetsImpl's per-target weapon order; a weapon its engagement test always skips
  // (not a [PISTOL] / close-quarters weapon of an engaged non-MONSTER, non-VEHICLE unit) dropped.
  // The facts (Hunter keywords, [PISTOL]) from the same per-epoch map (weaponFactsFor).
  const weaponFacts = weaponFactsFor(board, deps.tables);
  const ws: ExistenceWeapon[] = [];
  const seen = new Set<string>();
  for (const modelId of Object.keys(unitWeapons)) {
    const model = deps.resolveBearerModel(actor, modelId, board);
    if (!truthy(model) || !truthy(get(model, 'alive', true))) continue;
    for (const weaponId of unitWeapons[modelId]) {
      if (seen.has(weaponId)) continue;
      seen.add(weaponId);
      const facts = weaponFactsOf(weaponFacts, weaponId, board, deps.tables);
      let needsEr = false;
      if (inEng) {
        const isPistol = facts.pistol || isCloseQuartersWeapon(weaponId, board, deps) || codexAny(deps.env, 'weapon_gets_close_quarters', deps.getWeaponProfile(weaponId, board), actor);
        if (isPistol) needsEr = true;
        else if (!actorIsMV) continue;
      }
      ws.push({ id: weaponId, hunter: facts.hunter, needsEr });
    }
  }
  const weaponInputs = new Map<string, WeaponVisInputs>();
  const sees = (targetUnitId: string, target: Dict): boolean => {
    const rangeMemo: RangeVerdicts = { visibleAt: Infinity, hiddenAt: -Infinity };
    let er: boolean | null = null;
    for (const w of ws) {
      if (!weaponCanTargetGiven(w.hunter, target, board)) continue;
      if (w.needsEr) {
        if (er === null) er = isTargetWithinEngagementRange(actorUnitId, targetUnitId, board);
        if (!er) continue;
      }
      if (visibleWithMemo(actorUnitId, targetUnitId, w.id, board, deps, rangeMemo, weaponInputs)) return true;
    }
    return false;
  };
  for (const targetUnitId of Object.keys(units)) {
    const target = units[targetUnitId] as Dict;
    if (get(target, 'owner', 0) === actorOwner) continue;
    if (!isNull(get(target, 'attached_to', null))) continue;
    if (!isNull(get(target, 'embarked_in', null))) continue;
    if (!hasAlive(target)) continue;
    const veil = truthy(get(get(target, 'flags', {}), FLAG_PSYCHIC_VEIL, false));
    if (veil || hasLoneOperative(target, deps)) {
      // A target that may log: getEligibleTargetsImpl's order.
      if (friendlyEngagementBlocks(targetUnitId, target, actorUnitId, actorOwner, units, board)) continue;
      const lo = loneOperativeBlocks(actorUnitId, targetUnitId, target, board, deps);
      if (lo.blocked) {
        deps.log?.(gdFormat("RulesEngine: Lone Operative — target '%s' cannot be targeted (closest actor model is %.1f\" away, must be within %d\")", [get(get(target, 'meta', {}), 'name', targetUnitId), lo.minDist, Math.trunc(lo.range)]));
        continue;
      }
      if (veil) {
        const minDist = minDistanceToTargetRules(actorUnitId, targetUnitId, board);
        if (minDist > 18.0) {
          deps.log?.(gdFormat("RulesEngine: Psychic Veil — target '%s' cannot be targeted (closest actor model is %.1f\" away, must be within 18\")", [get(get(target, 'meta', {}), 'name', targetUnitId), minDist]));
          continue;
        }
      }
      if (sees(targetUnitId, target)) return true;
      continue;
    }
    if (ws.length === 0) continue;
    if (!sees(targetUnitId, target)) continue;
    if (friendlyEngagementBlocks(targetUnitId, target, actorUnitId, actorOwner, units, board)) continue;
    return true;
  }
  return false;
}

export interface Ineligibility {
  reason: string;
  /** "" (eligible), no_shooter, invalid_target, friendly, attached, embarked, destroyed,
   *  friendly_engagement, lone_operative, psychic_veil, no_weapons, engagement_range,
   *  out_of_range, hidden, no_los */
  code: string;
}

function ineligible(code: string, reason: string): Ineligibility {
  return { reason, code };
}

/** RulesEngine.explain_target_ineligibility (see D-TGT-1). */
// GODOT DEFECT D-TGT-1 (copied; fix plan .llm/defect-fix-plan.md): explain does not mirror get_eligible_targets.
function explainTargetIneligibilityOwned(actorUnitId: string, targetUnitId: string, board: Dict, deps: TargetingDeps): Ineligibility {
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(actor)) return ineligible('no_shooter', 'No active shooter');
  if (isEmptyDict(target)) return ineligible('invalid_target', 'Invalid target');
  if (get(target, 'owner', 0) === get(actor, 'owner', 0)) return ineligible('friendly', 'Cannot target a friendly unit');
  if (!isNull(get(target, 'attached_to', null))) return ineligible('attached', 'Cannot target an attached character — shoot the bodyguard unit');
  if (!isNull(get(target, 'embarked_in', null))) {
    return ineligible('embarked', gdFormat('%s is embarked in a transport — shoot the transport instead', [unitDisplayName(target, targetUnitId)]));
  }
  if (!hasAlive(target)) return ineligible('destroyed', 'Target unit is destroyed');

  const targetName = unitDisplayName(target, targetUnitId);
  const actorOwner = get(actor, 'owner', 0);
  if (friendlyEngagementBlocks(targetUnitId, target, actorUnitId, actorOwner, units, board)) {
    return ineligible('friendly_engagement', gdFormat('%s is in engagement range with a friendly unit', [targetName]));
  }
  const lo = loneOperativeBlocks(actorUnitId, targetUnitId, target, board, deps);
  if (lo.blocked) {
    return ineligible('lone_operative', gdFormat('%s has Lone Operative — must be within %d" (currently %.1f")', [targetName, Math.trunc(lo.range), lo.minDist]));
  }
  if (truthy(get(get(target, 'flags', {}), FLAG_PSYCHIC_VEIL, false))) {
    const minDist = minDistanceToTargetRules(actorUnitId, targetUnitId, board);
    if (minDist > 18.0) return ineligible('psychic_veil', gdFormat('%s has Psychic Veil — must be within 18" (currently %.1f")', [targetName, minDist]));
  }

  const inEng = actorEngaged(actorUnitId, actor, board);
  const actorIsMV = isMonsterOrVehicle(actor);
  const targetInEr = inEng ? isTargetWithinEngagementRange(actorUnitId, targetUnitId, board) : false;
  const unitWeapons = deps.getUnitWeapons(actorUnitId, board);
  // Fixed D-TGT-1: the list decides; a listed target is eligible, and an unlisted one's reason comes from the list's
  // own weapon tests (the Hunter filter, the [CLOSE-QUARTERS] relaxation)
  // GODOT DEFECT D-TGT-1 (copied; fix plan .llm/defect-fix-plan.md): Godot's explanation reruns its own tests, which can disagree with the list.
  const mirror = !godotDefectOn(board, 'D-TGT-1');
  if (mirror && targetUnitId in getEligibleTargets(actorUnitId, board, deps, true, [targetUnitId])) return { reason: '', code: '' };
  let anyCanTarget = false;
  let hasAnyWeapon = false;
  let anyPassedEr = false;
  let anyInRange = false;
  let anyInLos = false;
  let anyHidden = false;
  let hiddenMinDist = Infinity;
  let hiddenDetRange = HIDDEN_DETECTION_RANGE_INCHES;
  const actorModels = get(actor, 'models', []) as Dict[];
  const targetModels = get(target, 'models', []) as Dict[];

  outer: for (const modelId of Object.keys(unitWeapons)) {
    const bearer = deps.resolveBearerModel(actor, modelId, board);
    if (isEmptyDict(bearer) || !truthy(get(bearer, 'alive', true))) continue;
    for (const weaponId of unitWeapons[modelId]) {
      hasAnyWeapon = true;
      if (mirror && !weaponProfileCanTarget(weaponId, target, board, deps.tables)) continue;
      anyCanTarget = true;
      let isPistol = isPistolWeapon(weaponId, board, deps.tables);
      if (mirror && !isPistol && inEng) isPistol = isCloseQuartersWeapon(weaponId, board, deps) || codexAny(deps.env, 'weapon_gets_close_quarters', deps.getWeaponProfile(weaponId, board), actor);
      if (inEng) {
        if (isPistol) {
          if (!targetInEr) continue;
        } else if (!actorIsMV) continue;
      }
      anyPassedEr = true;
      const profile = deps.getWeaponProfile(weaponId, board);
      const rangePx = rangeOf(profile, 12, actor, deps.env) * 40;
      const isIndirect = hasIndirectFire(weaponId, board, deps);
      for (const am of actorModels) {
        if (!truthy(get(am, 'alive', true))) continue;
        for (const tm of targetModels) {
          if (!truthy(get(tm, 'alive', true))) continue;
          const d = modelDistancePxState(am, tm);
          if (d <= rangePx) {
            anyInRange = true;
            if (isIndirect) anyInLos = true;
            else if (checkLineOfSight(am, tm, board, deps)) {
              if (!hiddenModelVisibleTo(tm, target, am, board, deps)) {
                anyHidden = true;
                const dIn = pxToInches(d);
                if (dIn < hiddenMinDist) {
                  hiddenMinDist = dIn;
                  hiddenDetRange = detectionRangeInchesFor(tm, target, am, board, deps);
                }
              } else anyInLos = true;
            }
            // Once a weapon has range + sight, every later verdict is fixed: "" (no later branch reads anything else).
            if (anyInLos) break outer;
          }
        }
      }
    }
  }

  if (!hasAnyWeapon) return ineligible('no_weapons', gdFormat('%s has no usable weapons', [get(get(actor, 'meta', {}), 'display_name', actorUnitId)]));
  if (mirror && !anyCanTarget) return ineligible('hunter', gdFormat('None of your weapons can target %s', [targetName]));
  if (inEng && !anyPassedEr) {
    if (actorIsMV) return ineligible('engagement_range', gdFormat('No weapons can reach %s while in engagement range', [targetName]));
    return ineligible('engagement_range', gdFormat('Your unit is in engagement range — only Pistols can shoot, and %s is not in your engagement range', [targetName]));
  }
  if (!anyInRange) return ineligible('out_of_range', gdFormat('%s is out of range', [targetName]));
  if (!anyInLos) {
    if (anyHidden) {
      return ineligible('hidden', gdFormat('%s is Hidden (dense terrain, hasn\'t shot recently) — visible only within %d" detection range; your closest model is %.1f" away', [targetName, Math.trunc(gdRound(hiddenDetRange)), hiddenMinDist]));
    }
    return ineligible('no_los', gdFormat('No line of sight to %s — terrain blocks every sight line', [targetName]));
  }
  // Fixed D-TGT-1: not listed (checked above), yet every test here passed: the list's sight test is the gate
  if (mirror) return ineligible('no_los', gdFormat('No line of sight to %s from a model that can shoot it', [targetName]));
  return { reason: '', code: '' };
}

/** RulesEngine.get_target_ineligibility_reason: the prose of explain_target_ineligibility ("" = eligible). */
function getTargetIneligibilityReasonOwned(actorUnitId: string, targetUnitId: string, board: Dict, deps: TargetingDeps): string {
  return explainTargetIneligibility(actorUnitId, targetUnitId, board, deps).reason;
}

// ── reach (LoS debug overlay pre-filter) ─────────────────────────────────

/** RulesEngine.max_ranged_weapon_range_inches: longest ranged weapon (+ codex Range bonus) in the loadout; 0 if none. */
function maxRangedWeaponRangeInchesOwned(actorUnitId: string, board: Dict, deps: TargetingDeps): number {
  let longest = 0.0;
  const actor = get(unitsOf(board), actorUnitId, {}) as Dict;
  const uw = deps.getUnitWeapons(actorUnitId, board);
  for (const modelId of Object.keys(uw)) {
    for (const weaponId of uw[modelId]) {
      const profile = deps.getWeaponProfile(weaponId, board);
      if (isEmptyDict(profile)) continue;
      const r = Number(get(profile, 'range', 0));
      longest = Math.max(longest, r + (r > 0.0 ? rangeBonusInches(actor, profile, deps.env) : 0.0));
    }
  }
  return longest;
}

/** RulesEngine.unit_within_weapon_reach: edge distance only, against the longest gun; true when there is no gun. */
function unitWithinWeaponReachOwned(actorUnitId: string, targetUnitId: string, board: Dict, deps: TargetingDeps): boolean {
  const rangeIn = maxRangedWeaponRangeInches(actorUnitId, board, deps);
  if (rangeIn <= 0.0) return true;
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(actor) || isEmptyDict(target)) return false;
  const rangePx = rangeIn * 40;
  for (const am of get(actor, 'models', []) as Dict[]) {
    if (!truthy(get(am, 'alive', true)) || isZero(modelPosPx(am))) continue;
    for (const tm of get(target, 'models', []) as Dict[]) {
      if (!truthy(get(tm, 'alive', true)) || isZero(modelPosPx(tm))) continue;
      if (modelDistancePxState(am, tm) <= rangePx) return true;
    }
  }
  return false;
}

// ── per-model shooters (split fire) ──────────────────────────────────────

export interface EligibleShooterModels {
  eligible: string[];
  reasons: { [modelId: string]: string };
  distances: { [modelId: string]: number };
}

/**
 * RulesEngine.get_eligible_shooter_models: the bearers of `weaponId` that have
 * the target in range and in sight (Indirect Fire: range only; an actor at
 * (0, 0) skips the LoS test). Reasons: "dead" | "out_of_range" | "no_los".
 */
function getEligibleShooterModelsOwned(actorUnitId: string, weaponId: string, targetUnitId: string, board: Dict, deps: TargetingDeps): EligibleShooterModels {
  const result: EligibleShooterModels = { eligible: [], reasons: {}, distances: {} };
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmptyDict(actor) || isEmptyDict(target)) return result;
  const profile = deps.getWeaponProfile(weaponId, board);
  if (isEmptyDict(profile)) return result;
  const rangeIn = rangeOf(profile, 12, actor, deps.env);
  const isIndirect = hasIndirectFire(weaponId, board, deps);
  const uw = deps.getUnitWeapons(actorUnitId, board);
  const aliveTargets = (get(target, 'models', []) as Dict[]).filter((tm) => truthy(get(tm, 'alive', true)));
  // GODOT DEFECT HIDDEN-SHOOTER (copied): only the unit-level list asks for the detection range, so once one model is
  // within 15" every model with a line of sight may shoot. Fixed (13.09: "While a model is hidden, it can only be visible
  // to enemy models that are within its detection range", 04.02: "Visible to the model that has that weapon").
  const seenFromAnywhere = godotDefectOn(board, 'HIDDEN-SHOOTER');
  const hc = newHiddenCache();

  for (const modelId of Object.keys(uw)) {
    if (!uw[modelId].includes(weaponId)) continue;
    const am = deps.resolveBearerModel(actor, modelId, board);
    if (isEmptyDict(am)) continue;
    if (!truthy(get(am, 'alive', true))) {
      result.reasons[modelId] = 'dead';
      continue;
    }
    const apUnset = isZero(modelPosPx(am));
    let nearestIn = Infinity;
    let nearest: Dict | null = null;
    for (const tm of aliveTargets) {
      const dIn = pxToInches(modelDistancePxState(am, tm));
      if (dIn < nearestIn) {
        nearestIn = dIn;
        nearest = tm;
      }
    }
    if (nearest === null) {
      result.reasons[modelId] = 'out_of_range';
      continue;
    }
    result.distances[modelId] = nearestIn;
    if (nearestIn > rangeIn) {
      result.reasons[modelId] = 'out_of_range';
      continue;
    }
    if (isIndirect || apUnset) {
      result.eligible.push(modelId);
      continue;
    }
    const sees = (tm: Dict): boolean => (seenFromAnywhere || hiddenModelVisibleToCached(tm, target, am, board, deps, hc)) && checkLineOfSight(am, tm, board, deps);
    let los = false;
    if (!isZero(modelPosPx(nearest))) los = sees(nearest);
    if (!los) {
      for (const tm of aliveTargets) {
        if (tm === nearest) continue; // Godot: Dictionary == (by value); model dicts are distinct
        if (isZero(modelPosPx(tm))) continue;
        if (sees(tm)) {
          los = true;
          break;
        }
      }
    }
    if (los) result.eligible.push(modelId);
    else result.reasons[modelId] = 'no_los';
  }
  return result;
}

/** RulesEngine._filter_eligible_model_ids: keep the still-eligible model ids (no carrier data at all -> keep all). */
function filterEligibleModelIdsOwned(modelIds: readonly string[], actorUnitId: string, weaponId: string, targetUnitId: string, board: Dict, deps: TargetingDeps): { kept: string[]; dropped: string[]; reasons: { [modelId: string]: string } } {
  const e = getEligibleShooterModels(actorUnitId, weaponId, targetUnitId, board, deps);
  if (e.eligible.length === 0 && Object.keys(e.reasons).length === 0) return { kept: [...modelIds], dropped: [], reasons: {} };
  const ok = new Set(e.eligible);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const mid of modelIds) (ok.has(mid) ? kept : dropped).push(mid);
  return { kept, dropped, reasons: e.reasons };
}

/**
 * RulesEngine.count_models_in_half_range: firing models whose closest target
 * model (the whole Attached target unit, 19.03) is within half range (Rapid
 * Fire: full range under a codex Fire-pattern, hook full_range_rapid_fire).
 */
export function countModelsInHalfRange(actorUnit: Dict, targetUnit: Dict, weaponId: string, modelIds: readonly string[], board: Dict, deps: TargetingDeps, forRapidFire = false): number {
  const profile = deps.getWeaponProfile(weaponId, board);
  const range = rangeOf(profile, 24, actorUnit, deps.env);
  const half = forRapidFire && codexAny(deps.env, 'full_range_rapid_fire', actorUnit) ? range : range / 2.0;
  let n = 0;
  for (const modelId of modelIds) {
    const m = deps.resolveBearerModel(actorUnit, modelId, board);
    if (!truthy(m) || !truthy(get(m, 'alive', true))) continue;
    let closest = Infinity;
    const tid = str(get(targetUnit, 'id', ''));
    const tms = tid !== '' && Object.hasOwn(unitsOf(board), tid) ? attachedUnitModels(tid, board) : (get(targetUnit, 'models', []) as Dict[]);
    for (const tm of tms) {
      if (!truthy(get(tm, 'alive', true))) continue;
      closest = Math.min(closest, pxToInches(modelDistancePxState(m, tm)));
    }
    if (closest <= half) n++;
  }
  return n;
}

// ── Blast / Big Guns Never Tire ─────────────────────────────────────────

function isRangedProfile(p: Dict): boolean {
  return str(get(p, 'type', '')).toLowerCase() === 'ranged' || Number(get(p, 'range', 0)) > 0;
}

/**
 * RulesEngine.validate_blast_targeting: a [BLAST] weapon (native, Deck Fraggers
 * vs INFANTRY, or an effect grant) cannot target a unit within engagement range
 * of a friendly unit other than the shooter.
 */
function validateBlastTargetingOwned(actorUnitId: string, targetUnitId: string, weaponId: string, board: Dict, deps: TargetingDeps): { valid: boolean; errors: string[] } {
  const units = unitsOf(board);
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  let blast = isBlastWeapon(weaponId, board, deps.tables);
  if (!blast && truthy(get(get(actor, 'flags', {}), 'effect_deck_fraggers', false)) && deps.unitHasKeyword(target, 'INFANTRY')) {
    if (isRangedProfile(deps.getWeaponProfile(weaponId, board))) blast = true;
  }
  if (!blast && hasEffectGrantBlast(actor) && isRangedProfile(deps.getWeaponProfile(weaponId, board))) blast = true;
  if (!blast) return { valid: true, errors: [] };
  const actorOwner = get(actor, 'owner', 0);
  if (isEmptyDict(actor) || isEmptyDict(target)) return { valid: true, errors: [] };
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (get(u, 'owner', 0) !== actorOwner) continue;
    if (uid === actorUnitId) continue;
    if (checkUnitsInEngagementRange(u, target, board)) return { valid: false, errors: ['Cannot fire Blast weapon at unit in Engagement Range of friendly units'] };
  }
  return { valid: true, errors: [] };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.hasOwn(b, k) || !deepEqual((a as Dict)[k], (b as Dict)[k])) return false;
  return true;
}

/** Godot's reverse lookup `units[uid] == unit` (Dictionary == compares contents). */
function idOfUnit(units: Dict, unit: Dict): string {
  for (const uid of Object.keys(units)) if (units[uid] === unit) return uid;
  for (const uid of Object.keys(units)) if (deepEqual(units[uid], unit)) return uid;
  return '';
}

/**
 * RulesEngine.big_guns_never_tire_penalty_applies: a MONSTER/VEHICLE shooter
 * that is in engagement (flag) or shoots a target engaged with another friendly unit.
 * (11e routes the -1 through ModifierStack's 10.06 / 17.03 entries; this 10e
 * helper is still called by the shared code paths.)
 */
export function bigGunsNeverTirePenaltyApplies(actorUnit: Dict, targetUnit: Dict, board: Dict, log?: (line: string) => void): boolean {
  if (!isMonsterOrVehicle(actorUnit)) return false;
  // GODOT DEFECT D-TGT-2: the flag; fixed, the engagement geometry (actorEngaged)
  const engaged = godotDefectOn(board, 'D-TGT-2') ? truthy(get(get(actorUnit, 'flags', {}), 'in_engagement', false)) : actorEngaged(idOfUnit(unitsOf(board), actorUnit) || str(get(actorUnit, 'id', '')), actorUnit, board);
  if (engaged) {
    log?.('RulesEngine: BGNT penalty applies — shooter is in engagement (branch a)');
    return true;
  }
  const units = unitsOf(board);
  if (Object.keys(units).length === 0) return false;
  const actorOwner = get(actorUnit, 'owner', 0);
  let targetId = idOfUnit(units, targetUnit);
  if (targetId === '') targetId = str(get(targetUnit, 'id', ''));
  if (targetId === '') return false;
  let actorId = idOfUnit(units, actorUnit);
  if (actorId === '') actorId = str(get(actorUnit, 'id', ''));
  if (isTargetInFriendlyEngagement(targetId, actorId, actorOwner, units, board)) {
    log?.('RulesEngine: BGNT penalty applies — target is engaged with a friendly unit (branch b)');
    return true;
  }
  return false;
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
export function checkTargetVisibility(...a: Parameters<typeof checkTargetVisibilityOwned>): ReturnType<typeof checkTargetVisibilityOwned> {
  return withWeaponOwner(a[0], () => checkTargetVisibilityOwned(...a));
}
export function getEligibleTargets(...a: Parameters<typeof getEligibleTargetsOwned>): ReturnType<typeof getEligibleTargetsOwned> {
  return withWeaponOwner(a[0], () => getEligibleTargetsOwned(...a));
}
export function hasEligibleTarget(...a: Parameters<typeof hasEligibleTargetOwned>): ReturnType<typeof hasEligibleTargetOwned> {
  return withWeaponOwner(a[0], () => hasEligibleTargetOwned(...a));
}
export function explainTargetIneligibility(...a: Parameters<typeof explainTargetIneligibilityOwned>): ReturnType<typeof explainTargetIneligibilityOwned> {
  return withWeaponOwner(a[0], () => explainTargetIneligibilityOwned(...a));
}
export function getTargetIneligibilityReason(...a: Parameters<typeof getTargetIneligibilityReasonOwned>): ReturnType<typeof getTargetIneligibilityReasonOwned> {
  return withWeaponOwner(a[0], () => getTargetIneligibilityReasonOwned(...a));
}
export function maxRangedWeaponRangeInches(...a: Parameters<typeof maxRangedWeaponRangeInchesOwned>): ReturnType<typeof maxRangedWeaponRangeInchesOwned> {
  return withWeaponOwner(a[0], () => maxRangedWeaponRangeInchesOwned(...a));
}
export function unitWithinWeaponReach(...a: Parameters<typeof unitWithinWeaponReachOwned>): ReturnType<typeof unitWithinWeaponReachOwned> {
  return withWeaponOwner(a[0], () => unitWithinWeaponReachOwned(...a));
}
export function getEligibleShooterModels(...a: Parameters<typeof getEligibleShooterModelsOwned>): ReturnType<typeof getEligibleShooterModelsOwned> {
  return withWeaponOwner(a[0], () => getEligibleShooterModelsOwned(...a));
}
export function filterEligibleModelIds(...a: Parameters<typeof filterEligibleModelIdsOwned>): ReturnType<typeof filterEligibleModelIdsOwned> {
  return withWeaponOwner(a[1], () => filterEligibleModelIdsOwned(...a));
}
export function validateBlastTargeting(...a: Parameters<typeof validateBlastTargetingOwned>): ReturnType<typeof validateBlastTargetingOwned> {
  return withWeaponOwner(a[0], () => validateBlastTargetingOwned(...a));
}
