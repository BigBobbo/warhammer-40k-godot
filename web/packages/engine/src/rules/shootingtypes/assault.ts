// 10.05 ASSAULT SHOOTING — ELIGIBLE IF: unengaged, advanced this turn, has
// [ASSAULT] weapons. WHILE: only [ASSAULT] weapons may be selected.
// Port of AssaultShooting.gd. Codex grants of unit-wide [ASSAULT] are hooks:
//   unit_ranged_assault_11e            Orks: riled up / Dakka! Dakka! Dakka! / Adrenaline Junkies (WP-O34)
//   grants(unit, "advance_and_shoot")  Custodes ADVANCED STABILISERS
//   may_select_advanced_unit_to_shoot  Custodes: selectable before the stratagem flag exists
//   ranged_attacks_have_assault        Space Marines DEVASTATOR DOCTRINE (SWArmyRules11e only, WP-S2; GODOT DEFECT C1-1)

import type { Dict } from '../../effects/variant.ts';
import type { HookEnv } from '../../codex/hooks.ts';
import { codexAny } from '../targeting.ts';
import { godotDefect } from '../../engine/defects.ts';
import { ALLOWED, BASE_TYPE, advanced, cannotShoot, engaged, refuse, unitHasWeaponWith, unitOf, weaponHas } from './shooting-type.ts';
import type { ShootingType } from './shooting-type.ts';

export function ork11eAssault(unit: Dict, env: HookEnv | undefined): boolean {
  return codexAny(env, 'unit_ranged_assault_11e', unit);
}

export function cus11eAllAssault(unit: Dict, selecting: boolean, env: HookEnv | undefined): boolean {
  if (codexAny(env, 'grants', unit, 'advance_and_shoot')) return true;
  return selecting && codexAny(env, 'may_select_advanced_unit_to_shoot', unit);
}

/**
 * AssaultShooting._sw11e_assault (AssaultShooting.gd:54): SWArmyRules11e only.
 * GODOT DEFECT C1-1 (copied): the merged hook also carries OrkDetachments11e,
 * SWAbilities11e (Wind Walker) and SMAbilitiesC (For the Khan! / Spear of
 * Chogoris), which EffectPrimitives.has_effect_advance_and_shoot ORs but this
 * site does not, so those [ASSAULT] grants do not make a unit eligible here.
 */
export function sw11eAssault(unit: Dict, env: HookEnv | undefined): boolean {
  if (env === undefined) return false;
  // GODOT DEFECT C1-1 fixed (!godotDefect): every [ASSAULT] grant, the same modules
  // EffectPrimitives.has_effect_advance_and_shoot ORs (EffectPrimitives.gd:855-859): 10.05 "Has one or
  // more [ASSAULT] weapons" counts Wind Walker / For the Khan! / Spear of Chogoris / the Ork detachment.
  if (!godotDefect(env.ctx, 'C1-1')) return env.ctx.codex.anyOf('ranged_attacks_have_assault', ['OrkDetachments11e', 'SWArmyRules11e', 'SWAbilities11e', 'SMAbilitiesC'], env, unit);
  return env.ctx.codex.anyOf('ranged_attacks_have_assault', ['SWArmyRules11e'], env, unit);
}

export const AssaultShooting: ShootingType = {
  ...BASE_TYPE,
  id: 'assault',
  display_name: 'Assault Shooting',
  eligible(unitId, board, deps) {
    const unit = unitOf(unitId, board);
    const reasons: string[] = [];
    if (engaged(unitId, board, deps)) reasons.push('unit is engaged (10.05)');
    if (!advanced(unit)) reasons.push('unit did not make an advance move this turn (10.05)');
    if (!unitHasWeaponWith(unit, 'assault') && !ork11eAssault(unit, deps.env) && !cus11eAllAssault(unit, true, deps.env) && !sw11eAssault(unit, deps.env)) {
      reasons.push('no [ASSAULT] weapons (10.05)');
    }
    if (cannotShoot(unitOf(unitId, board), deps)) reasons.push('unit cannot shoot (performing an action, 16.01)');
    return { eligible: reasons.length === 0, reasons };
  },
  weaponAllowed(weaponProfile, unit, _board, deps) {
    if (!weaponHas(weaponProfile, 'assault') && !ork11eAssault(unit, deps.env) && !cus11eAllAssault(unit, false, deps.env) && !sw11eAssault(unit, deps.env)) {
      return refuse('only [ASSAULT] weapons after advancing (10.05)');
    }
    return ALLOWED;
  },
};
