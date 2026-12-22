// The 11e shooting-type template (ISS-048; core rules 10.02, 10.04-10.07,
// 15.09, 17.03). Port of 40k/scripts/rules/shootingtypes/ShootingType.gd.
//
// A unit selected to shoot first selects ONE shooting type and resolves it:
// ELIGIBLE IF (eligible) / WHILE SHOOTING (weaponAllowed + targetAllowed per
// assignment, hitConsequences folded into each attack) / AFTER SHOOTING
// (afterShootingEffects: not eligible to start an action this phase).
// [PISTOL] counts as [CLOSE-QUARTERS] (24.27).
//
// Godot's `GameConstants.edition < 11` early-outs are dropped (11e only).

import { str } from '../../compat/format.ts';
import { fromWeapon, hasAbility } from '../../weapons/ability-registry.ts';
import { hasEffectFallBackAndShoot } from '../../effects/query.ts';
import { get, truthy } from '../../effects/variant.ts';
import type { Dict } from '../../effects/variant.ts';
import type { Change } from '../../core/diff.ts';
import type { TargetingDeps } from '../targeting.ts';

export type ShootingDeps = TargetingDeps;

export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

export interface Allowed {
  allowed: boolean;
  reason: string;
}

/** Hit-roll consequences of a shooting type for one attack (fail_band -1 = default: unmodified 1 fails). */
export interface HitConsequences {
  hit_roll_delta: number;
  fail_band: number;
  no_hit_rerolls: boolean;
  snap_only_6s: boolean;
  grants_target_cover: boolean;
}

export interface ShootingType {
  readonly id: string;
  readonly display_name: string;
  /** ELIGIBLE IF. */
  eligible(unitId: string, board: Dict, deps: ShootingDeps): Eligibility;
  /** WHILE SHOOTING: may this weapon make attacks under this type? */
  weaponAllowed(weaponProfile: Dict, unit: Dict, board: Dict, deps: ShootingDeps): Allowed;
  /** WHILE SHOOTING: may this enemy unit be targeted with this weapon? */
  targetAllowed(unitId: string, targetId: string, weaponProfile: Dict, board: Dict, deps: ShootingDeps): Allowed;
  /** WHILE SHOOTING: hit-roll consequences for one attack. */
  hitConsequences(weaponProfile: Dict, unitId: string, targetId: string, board: Dict, deps: ShootingDeps): HitConsequences;
  /** AFTER SHOOTING (10.04-10.07 / 15.09). */
  afterShootingEffects(unitId: string): Change[];
}

export const ALLOWED: Allowed = Object.freeze({ allowed: true, reason: '' }) as Allowed;

export function refuse(reason: string): Allowed {
  return { allowed: false, reason };
}

// ── shared helpers (ShootingType.gd) ─────────────────────────────────────

export function unitOf(unitId: string, board: Dict): Dict {
  return get(get(board, 'units', {}), unitId, {}) as Dict;
}

export function advanced(unit: Dict): boolean {
  return truthy(get(get(unit, 'flags', {}), 'advanced', false));
}

/**
 * flags.cannot_shoot is set by a fall-back move AND by starting an action
 * (16.01). A "fall back and still shoot" effect lifts the fall-back lockout
 * only, never the action's.
 */
export function cannotShoot(unit: Dict, deps: Pick<ShootingDeps, 'env'>): boolean {
  const flags = get(unit, 'flags', {}) as Dict;
  if (!truthy(get(flags, 'cannot_shoot', false))) return false;
  if (truthy(get(flags, 'fell_back', false)) && str(get(flags, 'performing_action', '')) === '' && hasEffectFallBackAndShoot(unit, deps.env)) return false;
  return true;
}

export function engaged(unitId: string, board: Dict, deps: Pick<ShootingDeps, 'isUnitEngaged'>): boolean {
  return deps.isUnitEngaged(unitId, board);
}

/** ShootingType._is_monster_or_vehicle: exact (case-sensitive) keyword match. */
export function isMonsterOrVehicleExact(unit: Dict): boolean {
  const kws = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  return kws.includes('MONSTER') || kws.includes('VEHICLE');
}

/** Weapon ability via the structured registry; [PISTOL] counts as [CLOSE-QUARTERS] (24.27). */
export function weaponHas(weaponProfile: Dict, abilityId: string): boolean {
  const abilities = fromWeapon(weaponProfile);
  if (hasAbility(abilities, abilityId)) return true;
  return abilityId === 'close_quarters' && hasAbility(abilities, 'pistol');
}

/** Does any non-melee weapon in meta.weapons have the ability? */
export function unitHasWeaponWith(unit: Dict, abilityId: string): boolean {
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() === 'melee') continue;
    if (weaponHas(w, abilityId)) return true;
  }
  return false;
}

export function baseHitConsequences(): HitConsequences {
  return { hit_roll_delta: 0, fail_band: -1, no_hit_rerolls: false, snap_only_6s: false, grants_target_cover: false };
}

/**
 * Baseline WHILE target rule (10.02 / 17.03): an engaged enemy is a legal
 * target only if it is a MONSTER/VEHICLE, and never for a [BLAST] weapon (24.04).
 */
export function baseTargetAllowed(_unitId: string, targetId: string, weaponProfile: Dict, board: Dict, deps: ShootingDeps): Allowed {
  const target = unitOf(targetId, board);
  if (deps.isUnitEngaged(targetId, board)) {
    if (!isMonsterOrVehicleExact(target)) return refuse('engaged non-MONSTER/VEHICLE units cannot be targeted (17.03)');
    if (weaponHas(weaponProfile, 'blast')) return refuse('[BLAST] weapons cannot target engaged units (24.04)');
  }
  return ALLOWED;
}

/** AFTER SHOOTING: the unit is not eligible to start an action until the end of the phase. */
export function baseAfterShootingEffects(unitId: string): Change[] {
  return [{ op: 'set', path: `units.${unitId}.flags.cannot_start_action`, value: true }];
}

/** The base ShootingType.gd members (eligible: "not implemented"). */
export const BASE_TYPE: Omit<ShootingType, 'id' | 'display_name'> = {
  eligible: () => ({ eligible: false, reasons: ['not implemented'] }),
  weaponAllowed: () => ALLOWED,
  targetAllowed: baseTargetAllowed,
  hitConsequences: () => baseHitConsequences(),
  afterShootingEffects: baseAfterShootingEffects,
};
