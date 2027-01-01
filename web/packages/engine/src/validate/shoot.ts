// RulesEngine.validate_shoot (RulesEngine.gd:6048-6262): the engine gate for a
// SHOOT action (and the per-assignment check ShootingPhase's ASSIGN_TARGET
// runs). 11th edition only (plan §10.1): FactionAbilityManager's 10e
// Adrenaline Junkies / detachment-ASSAULT grants answer false at 11e and are
// dropped; [CLOSE-QUARTERS] (incl. a codex grant, hook
// weapon_gets_close_quarters) counts as [PISTOL] in engagement (10.06 / 24.27).
//
// GODOT DEFECT (copied as-is, plan §10.3): see D-TGT-2 / D-TGT-3 in
// src/rules/targeting.ts — the Pistol / BGNT gates read flags.in_engagement and
// the 10e friendly-engagement target gate still applies at 11e. Also:
//   D-VS-1  The MA-25 per-model Pistol exclusivity (10e 24.27 wording: "either
//           its Pistols or all of its other ranged weapons") is still enforced
//           at 11e, where ShootingPhase's ASSIGN_TARGET check of the same rule is
//           gated to edition < 11.

import { gdFormat, str } from '../compat/format.ts';
import { hasEffectAdvanceAndShoot, hasEffectFallBackAndShoot } from '../effects/query.ts';
import { get, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import { hasFiredOneShot } from '../weapons/catalog.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { hunterProfileTargetKeywords, isAssaultWeapon, isMonsterOrVehicle, isOneShotWeapon, isPistolWeapon, weaponProfileCanTarget } from '../weapons/keywords.ts';
import { isTargetWithinEngagementRange } from '../rules/engagement.ts';
import { actorEngaged, checkTargetVisibility, codexAny, getEligibleShooterModels, friendlyEngagementBlocks, getLoneOperativeRange, hasLoneOperative, isCloseQuartersWeapon, minDistanceToTargetRules, validateBlastTargeting } from '../rules/targeting.ts';
import type { TargetingDeps } from '../rules/targeting.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';
import { baseName, slug } from '../data/loadout/names.ts';
import { splitCount } from '../data/loadout/resolver.ts';

export interface Validation {
  valid: boolean;
  errors: string[];
}

function isEmptyDict(d: unknown): boolean {
  return d === null || typeof d !== 'object' || Object.keys(d as Dict).length === 0;
}

function isNull(v: unknown): boolean {
  return v === null || v === undefined;
}

/** How many of `gun` a model has: a unit of one model counts them in its wargear ("4x Big shoota"); otherwise one. */
function gunCopies(unit: Dict, modelId: string, gun: string): number {
  if (modelId.includes('@fd') || (get(unit, 'models', []) as Dict[]).length !== 1) return 1; // a gun borrowed through the Firing Deck is one gun
  let n = 0;
  for (const item of get(get(unit, 'meta', {}), 'wargear', []) as unknown[]) {
    for (const part of str(item).split(',')) {
      const c = splitCount(part.trim());
      if (c !== null && slug(c[1]) === slug(gun)) n += c[0];
    }
  }
  return Math.max(1, n);
}

/** The gun a weapon id is a profile of ("Kannon – Frag" -> "Kannon"). */
export function gunOf(weaponId: string, board: Dict, deps: TargetingDeps): string {
  return baseName(str(get(deps.getWeaponProfile(weaponId, board), 'name', weaponId)));
}

const bearerUnit = (modelId: string, actor: Dict, units: Dict): Dict => (modelId.includes(':') ? (get(units, modelId.split(':')[0], actor) as Dict) : actor); // an attached character's model

/** 04.01.03: the models of `modelIds` whose every copy of this gun is already assigned to another of its profiles. */
export function modelsOnAnotherProfile(assigned: readonly Dict[], weaponId: string, modelIds: readonly unknown[], actorUnitId: string, board: Dict, deps: TargetingDeps): string[] {
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  const gun = gunOf(weaponId, board, deps);
  const others = assigned.filter((a) => str(get(a, 'weapon_id', '')) !== weaponId && gunOf(str(get(a, 'weapon_id', '')), board, deps) === gun);
  return modelIds.map(str).filter((modelId) => {
    const used = others.filter((a) => (get(a, 'model_ids', []) as unknown[]).includes(modelId)).length;
    return used > 0 && used >= gunCopies(bearerUnit(modelId, actor, units), modelId, gun);
  });
}

/** GUN-TWICE: the guns used more often than the model has them, whichever profiles and targets. */
function gunsUsedTwice(assignments: readonly Dict[], actor: Dict, units: Dict, board: Dict, deps: TargetingDeps): string[] {
  const used = new Map<string, { unit: Dict; modelId: string; gun: string; times: number }>();
  for (const a of assignments) {
    const weaponId = str(get(a, 'weapon_id', ''));
    const gun = gunOf(weaponId, board, deps);
    for (const m of get(a, 'model_ids', []) as unknown[]) {
      const modelId = str(m);
      const u = used.get(`${modelId}|${gun}`) ?? { unit: bearerUnit(modelId, actor, units), modelId, gun, times: 0 };
      used.set(`${modelId}|${gun}`, u);
      u.times++;
    }
  }
  const errors: string[] = [];
  for (const u of used.values()) {
    if (u.times > 1 && u.times > gunCopies(u.unit, u.modelId, u.gun)) {
      errors.push(gdFormat("'%s' of model '%s' is used more than once — each weapon shoots once, at one target", [u.gun, u.modelId]));
    }
  }
  return errors;
}

/** RulesEngine.validate_shoot(action, board). */
function validateShootOwned(action: Dict, board: Dict, deps: TargetingDeps): Validation {
  const errors: string[] = [];
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  if (actorUnitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  const assignments = get(get(action, 'payload', {}), 'assignments', []) as Dict[];
  if (assignments.length === 0) return { valid: false, errors: ['No weapon assignments provided'] };
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  if (isEmptyDict(actor)) return { valid: false, errors: ['Actor unit not found'] };

  const flags = get(actor, 'flags', {}) as Dict;
  const actorAdvanced = truthy(get(flags, 'advanced', false));
  const fellBack = truthy(get(flags, 'fell_back', false));
  if (fellBack && !hasEffectFallBackAndShoot(actor, deps.env)) return { valid: false, errors: ['Unit cannot shoot (fell back)'] };
  if (truthy(get(flags, 'cannot_shoot', false)) && !actorAdvanced) {
    if (!(fellBack && hasEffectFallBackAndShoot(actor, deps.env))) errors.push('Unit cannot shoot');
  }
  // GODOT DEFECT D-TGT-2: the flag; fixed, the engagement geometry (rules/targeting.ts actorEngaged)
  const inEng = actorEngaged(actorUnitId, actor, board);
  const actorIsMV = isMonsterOrVehicle(actor);

  for (const assignment of assignments) {
    const weaponId = str(get(assignment, 'weapon_id', ''));
    const targetUnitId = str(get(assignment, 'target_unit_id', ''));
    if (weaponId === '') errors.push('Assignment missing weapon_id');
    else {
      const profile = deps.getWeaponProfile(weaponId, board);
      if (isEmptyDict(profile)) errors.push('Unknown weapon: ' + weaponId);
      else {
        const wname = get(profile, 'name', weaponId);
        const vsCq = isCloseQuartersWeapon(weaponId, board, deps) || codexAny(deps.env, 'weapon_gets_close_quarters', profile, actor);
        if (inEng && !isPistolWeapon(weaponId, board, deps.tables) && !vsCq && !actorIsMV) {
          errors.push(gdFormat("Non-Pistol weapon '%s' cannot be fired while in engagement range", [wname]));
        }
        if (actorAdvanced && !isAssaultWeapon(weaponId, board, deps.tables) && !hasEffectAdvanceAndShoot(actor, deps.env)) {
          errors.push(gdFormat("Cannot fire non-Assault weapon '%s' after Advancing", [wname]));
        }
        // MA-26 weapon ownership: each model's model_profile must list the weapon.
        const mps = get(get(actor, 'meta', {}), 'model_profiles', {}) as Dict;
        if (!isEmptyDict(mps)) {
          for (const checkModelId of get(assignment, 'model_ids', []) as unknown[]) {
            let checkModel: Dict = {};
            for (const m of get(actor, 'models', []) as Dict[]) {
              if (get(m, 'id', '') === checkModelId) {
                checkModel = m;
                break;
              }
            }
            if (isEmptyDict(checkModel)) continue;
            const mtype = get(checkModel, 'model_type', '');
            if (mtype === '' || !Object.hasOwn(mps, str(mtype))) continue;
            const mp = mps[str(mtype)] as Dict;
            const pw = get(mp, 'weapons', []) as unknown[];
            if (!pw.includes(wname)) {
              errors.push(gdFormat("Model '%s' (%s) does not have weapon '%s' in their profile", [checkModelId, get(mp, 'label', mtype), wname]));
              deps.log?.(gdFormat("RulesEngine: MA-26 WEAPON OWNERSHIP — rejected: model '%s' (type '%s') assigned weapon '%s' not in profile weapons %s", [checkModelId, mtype, wname, str(pw)]));
            }
          }
        }
      }
    }

    if (targetUnitId === '') errors.push('Assignment missing target_unit_id');
    else if (!Object.hasOwn(units, targetUnitId)) errors.push('Target unit not found: ' + targetUnitId);
    else {
      const target = units[targetUnitId] as Dict;
      const tmeta = get(target, 'meta', {}) as Dict;
      if (get(target, 'owner', 0) === get(actor, 'owner', 0)) errors.push('Cannot target friendly units');
      if (weaponId !== '' && !weaponProfileCanTarget(weaponId, target, board, deps.tables)) {
        const hpName = get(deps.getWeaponProfile(weaponId, board), 'name', weaponId);
        errors.push(gdFormat("Hunter profile '%s' can only target %s units", [hpName, hunterProfileTargetKeywords(weaponId, board, deps.tables).join('/')]));
      }
      if (!isNull(get(target, 'attached_to', null))) {
        const an = get(tmeta, 'display_name', get(tmeta, 'name', targetUnitId));
        errors.push(gdFormat("Cannot target '%s' — attached character; shoot the bodyguard unit instead", [an]));
      }
      // GODOT DEFECT D-TGT-3: the 10e friendly-engagement gate (rules/targeting.ts friendlyEngagementBlocks; fixed, not for the shooter's own close-quarters target)
      if (friendlyEngagementBlocks(targetUnitId, target, actorUnitId, get(actor, 'owner', 0), units, board)) {
        errors.push(gdFormat("Cannot target '%s' — it is within engagement range of a friendly unit", [get(tmeta, 'name', targetUnitId)]));
      }
      if (hasLoneOperative(target, deps) && isNull(get(target, 'attached_to', null))) {
        const chars = get(get(target, 'attachment_data', {}), 'attached_characters', []) as unknown[];
        if (chars.length === 0) {
          const minDist = minDistanceToTargetRules(actorUnitId, targetUnitId, board);
          const lr = getLoneOperativeRange(target);
          if (minDist > lr) {
            errors.push(gdFormat("Cannot target '%s' — Lone Operative can only be targeted from within %d\" (closest model is %.1f\" away)", [get(tmeta, 'name', targetUnitId), Math.trunc(lr), minDist]));
          }
        }
      }
      if (inEng && !actorIsMV && !isTargetWithinEngagementRange(actorUnitId, targetUnitId, board)) {
        errors.push(gdFormat("Pistol weapons can only target enemies in engagement range (target '%s' is not in engagement range)", [get(tmeta, 'name', targetUnitId)]));
      }
      if (weaponId !== '') {
        const bv = validateBlastTargeting(actorUnitId, targetUnitId, weaponId, board, deps);
        if (!bv.valid) errors.push(...bv.errors);
      }
      if (weaponId !== '' && !isEmptyDict(deps.getWeaponProfile(weaponId, board))) {
        const vis = checkTargetVisibility(actorUnitId, targetUnitId, weaponId, board, deps);
        if (!vis.visible) errors.push(vis.reason);
        // GODOT DEFECT Y4-19 (copied): _check_target_visibility asks whether ANY model of the unit is in range / LoS of the
        // target, not the models carrying the weapon, so an assignment none of whose models can fire is accepted (its
        // attacks are then dropped by the resolution's per-model safety net: 0 attacks, the unit still marked shot).
        // Fixed: 04.02 / 10.03 a model shoots a weapon only at a target within that weapon's range of it and visible to
        // it, so the assignment needs at least one listed model (or, none listed, one bearer) that can (the board's check).
        else if (!godotDefectOn(board, 'Y4-19')) {
          const can = getEligibleShooterModels(actorUnitId, weaponId, targetUnitId, board, deps).eligible.map((m) => str(m));
          const listed = (get(assignment, 'model_ids', []) as unknown[]).map((m) => str(m));
          if (listed.length === 0 ? can.length === 0 : !listed.some((m) => can.includes(m))) {
            errors.push(gdFormat("%s can't fire on '%s' — no model carrying it is in range / line of sight", [get(deps.getWeaponProfile(weaponId, board), 'name', weaponId), get(tmeta, 'name', targetUnitId)]));
          }
        }
      }
    }

    if (weaponId !== '' && isOneShotWeapon(weaponId, board, deps.tables)) {
      for (const modelId of get(assignment, 'model_ids', []) as unknown[]) {
        if (hasFiredOneShot(actor, str(modelId), weaponId)) {
          errors.push(gdFormat("One Shot weapon '%s' has already been fired by model '%s' this battle", [get(deps.getWeaponProfile(weaponId, board), 'name', weaponId), modelId]));
        }
      }
    }
  }

  // GODOT DEFECT GUN-TWICE (copied): nothing stops one SHOOT from naming the same gun twice, and its dice are then rolled
  // twice. Fixed (04.01: "For each model in the attacking unit, select which weapons that model will make attacks with";
  // 04.02, for each weapon selected: "Select one enemy unit to be the target of that weapon"): every gun of a model is
  // used once, at one target, whichever of its profiles fires (04.01.03).
  if (!godotDefectOn(board, 'GUN-TWICE')) errors.push(...gunsUsedTwice(assignments, actor, units, board, deps));

  // GODOT DEFECT D-VS-1 (copied; fix plan .llm/defect-fix-plan.md): [CLOSE-QUARTERS] weapons not counted with pistols (24.27); exclusivity itself is 11e (24.07).
  // Fixed: a [CLOSE-QUARTERS] weapon (or a codex-granted one) is in the pistol category (24.27 "[PISTOL] and
  // [CLOSE-QUARTERS] are identical for all rules purposes", txt:3836-3838), and close-quarters shooting, which 24.07
  // excludes (txt:3659-3665), skips the rule.
  const dvs1Fixed = !godotDefectOn(board, 'D-VS-1');
  const cqShooting = dvs1Fixed && (str(get(get(action, 'payload', {}), 'shooting_type', '')) === 'close_quarters' || assignments.some((a) => str(get(a, 'shooting_type', '')) === 'close_quarters'));
  // MA-25 per-model Pistol exclusivity (see D-VS-1).
  if (!actorIsMV && !cqShooting) {
    const types = new Map<unknown, { pistol: boolean; non_pistol: boolean }>();
    for (const a of assignments) {
      const wid = str(get(a, 'weapon_id', ''));
      if (wid === '') continue;
      const pistol = isPistolWeapon(wid, board, deps.tables) || (dvs1Fixed && (isCloseQuartersWeapon(wid, board, deps) || codexAny(deps.env, 'weapon_gets_close_quarters', deps.getWeaponProfile(wid, board), actor)));
      for (const mid of get(a, 'model_ids', []) as unknown[]) {
        let t = types.get(mid);
        if (t === undefined) {
          t = { pistol: false, non_pistol: false };
          types.set(mid, t);
        }
        if (pistol) t.pistol = true;
        else t.non_pistol = true;
      }
    }
    for (const [mid, t] of types) {
      if (t.pistol && t.non_pistol) {
        errors.push(gdFormat("Model '%s' cannot fire both Pistol and non-Pistol weapons — must choose one category (MONSTER/VEHICLE exempt)", [mid]));
        deps.log?.(gdFormat("RulesEngine: PISTOL MUTUAL EXCLUSIVITY — rejected: model '%s' has both Pistol and non-Pistol weapon assignments", [mid]));
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
const own = (d: unknown, key: string): string => (d !== null && typeof d === 'object' && typeof (d as Record<string, unknown>)[key] === 'string' ? ((d as Record<string, unknown>)[key] as string) : '');
export function validateShoot(...a: Parameters<typeof validateShootOwned>): ReturnType<typeof validateShootOwned> {
  return withWeaponOwner(own(a[0], 'actor_unit_id'), () => validateShootOwned(...a));
}
