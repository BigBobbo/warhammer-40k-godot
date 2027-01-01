// The melee attack pipeline (checklist 2.6): RulesEngine.gd:13354-15486.
// Godot already composes melee from three thirds (hits / wounds / saves), so
// the auto path (resolve_melee_attacks), the interactive path
// (resolve_melee_attacks_interactive: stops before saves) and the staged
// fight (resolve_melee_hits -> pause -> resolve_melee_wounds ->
// resolve_melee_saves_auto) share one body here as in Godot. Swing-back
// (ORKS IS NEVER BEATEN / DEFIANT TO THE LAST / TOO ARROGANT TO DIE) is
// ported with its RNG draws and its in-place board writes.
// Saves at 11e go through session Q's allocation path (_apply_saves_via_allocation_11e).

import { diceFixes, godotDefect } from '../engine/defects.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import type { DiceRng } from '../rules/dice.ts';
import { rollVariableCharacteristic, rollSustainedHits } from '../rules/dice.ts';
import { HitModifier, WoundModifier, nonCritHitRerollBits } from '../rules/modifiers.ts';
import * as ML from '../rules/modifier-ledger.ts';
import { getAttachedUnitToughness, calculateWoundThreshold, getCriticalWoundThreshold, isDamagedProfileActive } from '../rules/thresholds.ts';
import { getModelEffectiveWs } from '../rules/model-stats.ts';
import { attachedUnitAliveModelCount } from '../rules/attached.ts';
import { eligibleMeleeModelIndices } from '../rules/fight.ts';
import { ensureLoadoutResolved, getModelWeaponIds } from '../data/loadout/stamping.ts';
import {
  getCleaveValue, getSustainedHitsValue, hasDevastatingWounds, hasLethalHits, hasPrecision, hasTwinLinked,
  isHazardousWeapon, isLanceWeapon, isTorrentWeapon, unitHasKeyword,
} from '../weapons/keywords.ts';
import { cleaveBonusDice } from '../weapons/ability-registry.ts';
import * as EP from '../effects/query.ts';
import * as V from '../effects/vocabulary.ts';
import { evaluateHitRoll, evaluateWoundRoll } from './sequence.ts';
import type { AttackEnv } from './env.ts';
import { improveAp, log, profileOf, worsenAp } from './env.ts';
import * as F from './faction.ts';
import { isPsychicWeapon, smAttackGrants } from './ranged.ts';
import { prepareMeleeSaveResolution } from './save-data.ts';
import { applySavesViaAllocation11e, lethalHitsAutoWound11e, precisionGroup11e } from '../damage/allocation-11e.ts';
import { getUnitFnpVs, getUnitHalfDamage } from '../damage/fnp.ts';
import { engineAutoPreference } from '../damage/casualty-preference.ts';
import { resolveHazardousCheck } from '../damage/hazardous.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';
import { godotDefectOn } from '../engine/defects.ts';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;
const flagsOf = (u: Dict): Dict => (isDict(get(u, 'flags', {})) ? get(u, 'flags', {}) : {});
const joinRolls = (rolls: number[]): string => rolls.map((r) => str(r)).join(', ');

/** GameState.is_below_half_strength_combined (reads the live GameState: env.state; X4 fixed: the board resolved on). */
function isBelowHalfStrengthCombined(env: AttackEnv, unitId: string, state: Dict = env.state as Dict): boolean {
  const units = get(state, 'units', {}) as Dict;
  const unit = get(units, unitId, {}) as Dict;
  if (isEmpty(unit)) return false;
  const chars = (get(get(unit, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[];
  const models = (get(unit, 'models', []) ?? []) as Dict[];
  if (chars.length === 0) {
    if (models.length === 0) return false;
    const alive = models.filter((m) => truthy(get(m, 'alive', true))).length;
    if (alive === 0) return false;
    if (models.length === 1) {
      const maxW = get(models[0], 'wounds', 1);
      return get(models[0], 'current_wounds', maxW) * 2 < maxW;
    }
    return alive * 2 < models.length;
  }
  let total = models.length;
  let alive = models.filter((m) => truthy(get(m, 'alive', true))).length;
  for (const cid of chars) {
    const cu = get(units, str(cid), {}) as Dict;
    if (isEmpty(cu)) continue;
    for (const m of (get(cu, 'models', []) ?? []) as Dict[]) {
      total += 1;
      if (truthy(get(m, 'alive', true))) alive += 1;
    }
  }
  if (alive === 0) return false;
  return alive * 2 < total;
}

/**
 * _melee_weapon_swingers (MA-LOADOUT melee): eligible, selected models that
 * carry the weapon; every selected model when none can be attributed.
 * Resolves (stamps) the unit's loadout like Godot.
 */
export function meleeWeaponSwingers(env: AttackEnv, unit: Dict, weaponId: string, eligibleIndices: readonly number[], attackingModels: readonly unknown[]): number[] {
  ensureLoadoutResolved(unit, env.loadout);
  const selected: number[] = [];
  for (const idx of eligibleIndices) if (attackingModels.length === 0 || attackingModels.map((x) => str(x)).includes(str(idx))) selected.push(idx);
  const models = (get(unit, 'models', []) ?? []) as Dict[];
  const carriers: number[] = [];
  for (const idx of selected) {
    if (idx < 0 || idx >= models.length) continue;
    if (getModelWeaponIds(unit, models[idx], 'Melee').includes(weaponId)) carriers.push(idx);
  }
  // GODOT DEFECT FIGHT-CARRIER: a weapon whose carriers are all dead or out of reach is swung by everyone else. 04.01:
  // "You must select one melee weapon that model has." Fixed: nobody swings it (data with no carrier at all: as before).
  if (carriers.length === 0) return !godotDefect(env.ctx, 'FIGHT-CARRIER') && models.some((m) => getModelWeaponIds(unit, m, 'Melee').includes(weaponId)) ? [] : selected; // GODOT DEFECT FIGHT-CARRIER fixed
  return carriers;
}

/** RulesEngine.get_melee_weapon_swingers */
export function getMeleeWeaponSwingers(env: AttackEnv, unit: Dict, weaponId: string, eligibleIndices: readonly number[], attackingModels: readonly unknown[] = []): number[] {
  return meleeWeaponSwingers(env, unit, weaponId, eligibleIndices, attackingModels);
}

/** RulesEngine.unit_has_melee_weapon */
export function unitHasMeleeWeapon(env: AttackEnv, unit: Dict, weaponId: string): boolean {
  ensureLoadoutResolved(unit, env.loadout);
  for (const m of (get(unit, 'models', []) ?? []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    if (getModelWeaponIds(unit, m, 'Melee').includes(weaponId)) return true;
  }
  return false;
}

export interface MeleeHitsResult {
  diffs: Dict[];
  dice: Dict[];
  log_text: string;
  early_exit: boolean;
  no_hits: boolean;
  hit_context?: Dict;
}

/** _resolve_melee_assignment_hits (PHASES 1-4: attacks, combat stats, abilities, hit rolls). */
/** The [CLEAVE X] dice `modelCount` models of `attacker` gather with a weapon against `targetId` (24.06). */
function cleaveDice(env: AttackEnv, attacker: Dict, targetId: string, weaponId: string, board: Dict, modelCount: number, grantedX: number): number {
  let cleaveX = getCleaveValue(weaponId, board, env.tables);
  if (truthy(get(flagsOf(attacker), 'effect_grant_cleave_1', false))) cleaveX = Math.max(cleaveX, 1);
  if (truthy(get(flagsOf(attacker), 'ork11e_mow_em_down', false))) cleaveX = cleaveX > 0 ? cleaveX + 1 : 1;
  if (grantedX > cleaveX) cleaveX = grantedX;
  const intoTheFray = gdIntOf(env.ctx.codex.sum('melee_cleave', env, attacker));
  if (cleaveX < intoTheFray) cleaveX = intoTheFray;
  if (cleaveX <= 0) return 0;
  const dice = cleaveBonusDice(cleaveX, attachedUnitAliveModelCount(targetId, board), true);
  // GODOT DEFECT CLEAVE-PER-MODEL (copied): the dice are added once for the whole group. Fixed (24.06: "Each time you
  // gather attack dice for a [CLEAVE] weapon"): once for every weapon, so for every model that strikes with it.
  return godotDefectOn(board, 'CLEAVE-PER-MODEL') ? dice : dice * modelCount;
}

/** The same for a preview (the attack dialog), with the grants read from the board. */
export function meleeCleavePreview(env: AttackEnv, attackerId: string, targetId: string, weaponId: string, board: Dict, modelCount: number): number {
  const units = get(board, 'units', {}) as Dict;
  const attacker = get(units, attackerId, {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  if (isEmpty(attacker) || isEmpty(target) || modelCount <= 0) return 0;
  return withWeaponOwner(attackerId, () => cleaveDice(env, attacker, targetId, weaponId, board, modelCount, gdIntOf(F.cus11eMeleeGrants(env, attacker, target, board).cleave)));
}

function resolveMeleeAssignmentHitsOwned(env: AttackEnv, assignment: Dict, actorUnitId: string, board: Dict, rng: DiceRng): MeleeHitsResult {
  const result: MeleeHitsResult = { diffs: [], dice: [], log_text: '', early_exit: false, no_hits: false };
  const tables = env.tables;
  const attackerId = str(get(assignment, 'attacker', ''));
  const targetId = str(get(assignment, 'target', ''));
  const weaponId = str(get(assignment, 'weapon', ''));
  const attackingModels = (get(assignment, 'models', []) ?? []) as unknown[];
  if (weaponId === '') {
    result.log_text = 'No weapon specified for melee attack';
    result.early_exit = true;
    return result;
  }
  const profile = profileOf(env, weaponId, board);
  if (isEmpty(profile)) {
    result.log_text = 'Weapon profile not found: ' + weaponId;
    result.early_exit = true;
    return result;
  }
  const units = get(board, 'units', {}) as Dict;
  const attacker = get(units, attackerId, {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  if (isEmpty(attacker) || isEmpty(target)) {
    result.log_text = 'Attacker or target unit not found';
    result.early_exit = true;
    return result;
  }
  const attackerName = get(get(attacker, 'meta', {}), 'name', attackerId);
  const targetName = get(get(target, 'meta', {}), 'name', targetId);
  const weaponName = get(profile, 'name', weaponId);

  const attacksRaw = str(get(profile, 'attacks_raw', str(get(profile, 'attacks', 1))));
  let totalAttacks = 0;
  const attackerModels = (get(attacker, 'models', []) ?? []) as Dict[];
  let modelCount = 0;
  const attacksRollLog: Dict[] = [];
  const wsPerAttack: number[] = [];
  // Audit #14 (11e): the Balance-Dataslate [EXTRA ATTACKS] restriction is 10e only.
  // (has_extra_attacks(weapon_id, board) and edition < 11: always false here)
  const isExtraAttacks = false;
  // The 10e Waaagh! +1 A / +1 S (FactionAbilityManager.waaagh_melee_bonus_applies) is off at 11e.
  const waaaghMeleeBonus = false;
  const ork6 = F.ork11eAbMods(env, attacker, target, profile, true, board);
  const ork6A = gdIntOf(get(ork6, 'attacks', 0));
  const ork6Ws = gdIntOf(get(ork6, 'ws', 0));
  const eligible = eligibleMeleeModelIndices(attacker, board, env.ctx.logger);
  const swinging = meleeWeaponSwingers(env, attacker, weaponId, eligible, attackingModels);
  let totalAlive = 0;
  for (let mi = 0; mi < attackerModels.length; mi++) {
    const model = attackerModels[mi];
    if (!truthy(get(model, 'alive', true))) continue;
    totalAlive += 1;
    if (!swinging.includes(mi)) continue;
    modelCount += 1;
    let modelWs = getModelEffectiveWs(model, attacker, profile);
    if (ork6Ws > 0) modelWs = Math.max(2, gdIntOf(modelWs) - ork6Ws);
    const ar = rollVariableCharacteristic(attacksRaw, rng, diceFixes(env.ctx));
    let modelAttacks = ar.value;
    if (waaaghMeleeBonus && !isExtraAttacks) modelAttacks += 1;
    if (ork6A > 0 && !isExtraAttacks) modelAttacks += ork6A;
    totalAttacks += modelAttacks;
    for (let j = 0; j < modelAttacks; j++) wsPerAttack.push(modelWs);
    if (ar.rolled) attacksRollLog.push(ar as unknown as Dict);
  }
  const profileWs = get(profile, 'ws', 4);
  // MA-29 ability +A
  if (modelCount > 0 && EP.hasEffectPlusAttacks(attacker)) {
    let bonus = EP.getEffectPlusAttacks(attacker);
    const belowHalf = gdIntOf(get(flagsOf(attacker), V.FLAG_PLUS_ATTACKS_BELOW_HALF, 0));
    if (belowHalf > 0) {
      // GODOT DEFECT X4 (copied): reads the LIVE GameState (env.state), not the board it resolves on.
      const uid = str(get(attacker, 'id', actorUnitId));
      if (isBelowHalfStrengthCombined(env, uid, godotDefect(env.ctx, 'X4') ? (env.state as Dict) : board)) bonus = belowHalf; // GODOT DEFECT X4 fixed: the resolving board
    }
    if (EP.effectAppliesToWeapon(attacker, V.FLAG_PLUS_ATTACKS, str(weaponName))) {
      if (!isExtraAttacks) {
        const add = bonus * modelCount;
        totalAttacks += add;
        for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
      }
    }
  }
  // UNBRIDLED CARNAGE
  const ucBonus = gdIntOf(get(flagsOf(attacker), 'ork11e_plus_attacks_melee', 0));
  if (modelCount > 0 && ucBonus > 0 && !isExtraAttacks) {
    const add = ucBonus * modelCount;
    totalAttacks += add;
    for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
  }
  // AVENGE THE FALLEN (codex)
  const atf = modelCount > 0 && !isExtraAttacks ? gdIntOf(env.ctx.codex.sum('bonus_attacks_per_model', env, attacker, target, profile, false, true)) : 0;
  if (atf > 0) {
    const add = atf * modelCount;
    totalAttacks += add;
    for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
  }
  // Try Dat Button! (codex)
  const tdb = F.ork11eDetAttacksPerModel(env, attacker);
  if (modelCount > 0 && tdb > 0 && !isExtraAttacks) {
    const add = tdb * modelCount;
    totalAttacks += add;
    for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
  }
  // DEATHSONG SCYTHES vs PSYKER
  if (modelCount > 0 && !isExtraAttacks) {
    const vsp = EP.getEffectPlusAttacksVsPsyker(attacker);
    if (vsp > 0 && unitHasKeyword(target, 'PSYKER')) {
      const add = vsp * modelCount;
      totalAttacks += add;
      for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
    }
  }
  // MEMENTO MORITOI (codex)
  const mpb = F.cus11eMeleeProfileBonus(env, attacker);
  if (modelCount > 0 && gdIntOf(mpb.a) > 0) {
    const add = gdIntOf(mpb.a) * modelCount;
    totalAttacks += add;
    for (let j = 0; j < add; j++) wsPerAttack.push(profileWs);
  }
  const mg = F.cus11eMeleeGrants(env, attacker, target, board);
  // 11e [CLEAVE X] (24.06)
  const extraCleave = cleaveDice(env, attacker, targetId, weaponId, board, modelCount, gdIntOf(mg.cleave));
  if (extraCleave > 0) {
    totalAttacks += extraCleave;
    for (let j = 0; j < extraCleave; j++) wsPerAttack.push(profileWs);
  }
  if (totalAttacks === 0) {
    result.log_text = gdFormat('No valid attacking models (0/%d in engagement range)', [totalAlive]);
    result.early_exit = true;
    return result;
  }

  // PHASE 2: combat stats
  const ws = profileWs;
  let strength = gdIntOf(get(profile, 'strength', 4));
  if (gdIntOf(mpb.s) > 0) strength += gdIntOf(mpb.s);
  if (str(get(flagsOf(attacker), 'bionik_workshop_bonus', '')) === 'strength') strength += 1;
  const plusS = gdIntOf(get(flagsOf(attacker), 'effect_plus_strength_melee', 0));
  if (plusS > 0) strength += plusS;
  const smS = gdIntOf(smAttackGrants(env, attacker, target, true).strength);
  if (smS > 0) strength += smS;
  const kk = gdIntOf(get(flagsOf(attacker), 'effect_klankin_klaws', 0));
  if (kk > 0) strength += kk;
  const tak = gdIntOf(get(flagsOf(attacker), 'effect_taktik_melee_strength', 0));
  if (tak > 0) strength += tak;
  strength += F.ork11eDetStrengthBonus(env, attacker, weaponId, board);
  if (gdIntOf(get(ork6, 'strength', 0)) !== 0) strength += gdIntOf(get(ork6, 'strength', 0));
  let toughness = getAttachedUnitToughness(target, board, (l) => log(env, l));
  const dga = F.getDedGlowyAmmoToughnessPenalty(env, target, board);
  if (dga > 0) toughness = Math.max(1, toughness - dga);
  let ap = gdIntOf(get(profile, 'ap', 0));
  const imp = EP.getEffectImproveApScoped(attacker, 'melee');
  if (imp > 0) ap = improveAp(ap, imp);
  const prey = F.getPreyApBonus(env, attacker, target);
  if (prey > 0) ap = improveAp(ap, prey);
  if (truthy(get(flagsOf(attacker), 'effect_try_dat_ap2', false))) ap = improveAp(ap, 2);
  if (gdIntOf(get(ork6, 'ap', 0)) > 0) ap = improveAp(ap, gdIntOf(get(ork6, 'ap', 0)));
  ap = gdIntOf(env.ctx.codex.fold('modify_ap', env, ap, attacker, target));
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0 && ap !== 0) ap = worsenAp(ap, worsen);
  let damage = get(profile, 'damage', 1);
  if (gdIntOf(mpb.d) > 0) damage += gdIntOf(mpb.d);
  const baseSave = get(get(get(target, 'meta', {}), 'stats', {}), 'save', 7);

  // PHASE 3: weapon abilities
  let lethal = hasLethalHits(weaponId, board, target, tables);
  let sustainedData: Dict = getSustainedHitsValue(weaponId, board, target, tables) as unknown as Dict;
  let dev = hasDevastatingWounds(weaponId, board, target, tables);
  if (!dev && F.hasBeastlyRageActive(attacker)) dev = true;
  if (!dev && truthy(get(ork6, 'devastating', false))) dev = true;
  if (dev && str(get(assignment, 'devastating_wounds_choice', '')) === 'normal') dev = false;
  const isTorrent = isTorrentWeapon(weaponId, board, tables) || truthy(get(assignment, 'torrent', false)) || truthy(get(ork6, 'torrent', false));
  const precision = hasPrecision(weaponId, board, tables) || EP.hasEffectPrecisionMelee(attacker) || truthy(get(ork6, 'precision', false));
  if (!lethal && EP.hasEffectLethalHits(attacker)) lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && EP.hasEffectSustainedHits(attacker)) sustainedData = { value: 1, is_dice: false };
  if (!lethal && env.ctx.codex.any('rendax_lethal_hits', env, attacker, target)) lethal = true;
  if (!lethal && str(mg.lethal) !== '') lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && str(mg.sustained) !== '') sustainedData = { value: 1, is_dice: false };
  if (!dev && str(mg.devastating) !== '' && str(get(assignment, 'devastating_wounds_choice', '')) !== 'normal') dev = true;
  if (!lethal && env.ctx.codex.any('melee_lethal_hits', env, attacker, target)) lethal = true;
  const smg = smAttackGrants(env, attacker, target, true);
  if (!lethal && str(smg.lethal) !== '') lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && gdIntOf(smg.sustained) > 0) sustainedData = { value: gdIntOf(smg.sustained), is_dice: false };
  if (!lethal && truthy(get(flagsOf(attacker), V.FLAG_LETHAL_HITS_MELEE, false))) lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && truthy(get(flagsOf(attacker), V.FLAG_SUSTAINED_HITS_MELEE, false))) sustainedData = { value: 1, is_dice: false };
  if (!lethal && truthy(get(flagsOf(attacker), 'effect_try_dat_lethal_melee', false))) lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && truthy(get(flagsOf(attacker), 'effect_try_dat_sustained_melee', false))) sustainedData = { value: 1, is_dice: false };
  if (gdIntOf(sustainedData.value) === 0) {
    const osh = env.ctx.codex.first('melee_sustained_hits', env, attacker, board) as Dict | undefined;
    if (osh !== undefined && gdIntOf(get(osh, 'value', 0)) > 0) sustainedData = { value: gdIntOf(osh.value), is_dice: false };
  }
  if (!lethal) {
    const src = str(env.ctx.codex.first('melee_lethal_hits_source', env, attacker, target, board) ?? '');
    if (src !== '') lethal = true;
  }
  if (gdIntOf(sustainedData.value) === 0 && F.checkHereBeLootSustainedHits(attacker, target, board)) sustainedData = { value: 1, is_dice: false };
  if (!lethal && F.unitHasWaaaghBannerLethalHits(attacker, board, env)) lethal = true;
  if (!lethal && truthy(get(ork6, 'lethal', false))) lethal = true;
  if (gdIntOf(sustainedData.value) === 0 && gdIntOf(get(ork6, 'sustained', 0)) > 0) sustainedData = { value: gdIntOf(get(ork6, 'sustained', 0)), is_dice: false };

  // PHASE 4: hit rolls
  let hits = 0;
  let criticalHits = 0;
  let regularHits = 0;
  let sustainedBonusHits = 0;
  let sustainedResult: Dict = { bonus_hits: 0, rolls: [] };
  let totalHitsForWounds = 0;
  let hitRolls: number[] = [];
  const hitEvals: Dict[] = [];
  const modifiedRolls: number[] = [];
  const rerollData: Dict[] = [];
  let critThreshold = 6;
  let mods: number = HitModifier.NONE;
  const ledger: Dict[] = [];
  if (isTorrent) {
    hits = totalAttacks;
    regularHits = totalAttacks;
    criticalHits = 0;
    totalHitsForWounds = hits;
    result.dice.push({ context: 'auto_hit_melee', torrent_weapon: true, total_attacks: totalAttacks, successes: hits, message: gdFormat('Torrent: %d automatic hits', [hits]), weapon: weaponId });
  } else {
    hitRolls = rng.rollD6(totalAttacks);
    const effectCrit = EP.getEffectCritHitOn(attacker);
    if (effectCrit > 0 && effectCrit < critThreshold) critThreshold = effectCrit;
    if (truthy(get(flagsOf(attacker), 'effect_drag_it_down', false)) && critThreshold > 5) {
      const owner = gdIntOf(get(attacker, 'owner', 0));
      if (owner > 0 && truthy(get(flagsOf(target), `is_prey_of_${owner}`, false))) critThreshold = 5;
    }
    const hm = get(get(assignment, 'modifiers', {}), 'hit', null);
    if (isDict(get(assignment, 'modifiers', null)) && Object.hasOwn(assignment.modifiers, 'hit') && isDict(hm)) {
      if (truthy(get(hm, 'reroll_ones', false))) {
        mods |= HitModifier.REROLL_ONES;
        ML.note(ledger, 'Attack assignment', ML.KIND_HIT, ML.REROLL_ONES);
      }
      if (truthy(get(hm, 'reroll_failed', false))) {
        mods |= HitModifier.REROLL_FAILED;
        ML.note(ledger, 'Attack assignment', ML.KIND_HIT, ML.REROLL_FAILED);
      }
    }
    if (EP.hasEffectPlusOneHit(attacker)) {
      mods |= HitModifier.PLUS_ONE;
      ML.note(ledger, 'Ability effect', ML.KIND_HIT, ML.PLUS_ONE, 'granted by an ability or Stratagem');
    }
    if (EP.hasEffectMinusOneHit(attacker)) {
      mods |= HitModifier.MINUS_ONE;
      ML.note(ledger, 'Ability effect', ML.KIND_HIT, ML.MINUS_ONE, 'imposed by an ability or Stratagem');
    }
    if (EP.hasEffectMinusOneHitDefenseMelee(target)) {
      mods |= HitModifier.MINUS_ONE;
      ML.note(ledger, 'Unwavering Sentinels', ML.KIND_HIT, ML.MINUS_ONE, "defender's ability");
    }
    const rr = str(get(flagsOf(attacker), V.FLAG_REROLL_HITS, ''));
    if (rr === 'ones') {
      mods |= HitModifier.REROLL_ONES;
      ML.note(ledger, 'Ability effect', ML.KIND_HIT, ML.REROLL_ONES, 'granted by an ability or Stratagem');
    } else if (rr === 'failed' || rr === 'all') {
      mods |= HitModifier.REROLL_FAILED;
      ML.note(ledger, 'Ability effect', ML.KIND_HIT, ML.REROLL_FAILED, 'granted by an ability or Stratagem');
    } else if (rr === 'non_crit') {
      mods |= nonCritHitRerollBits(attacker, weaponId, board, true, env.targeting);
      ML.note(ledger, 'Ability effect', ML.KIND_HIT, ML.REROLL_FAILED, 're-roll hit rolls (non-critical hits too, for critical-hit weapons)');
    }
    if (isDamagedProfileActive(attacker)) {
      mods |= HitModifier.MINUS_ONE;
      ML.note(ledger, 'Damaged profile', ML.KIND_HIT, ML.MINUS_ONE, 'attacker is on its Damaged profile');
    }
    mods = F.ork11eAbHitBits(env, mods, ledger, ork6);
    if (F.hasXenosHunterVsTarget(attacker, target)) {
      mods |= HitModifier.PLUS_ONE;
      ML.note(ledger, 'Xenos Hunter', ML.KIND_HIT, ML.PLUS_ONE, 'target lacks IMPERIUM and CHAOS');
    }
    mods = F.cus11eApplyHitEffects(env, mods, ledger, attacker, target, true, board);
    const km = (env.ctx.codex.first('melee_hit_effects', env, attacker, target) as Dict | undefined) ?? { reroll_ones: false, minus_one: false };
    if (truthy(get(km, 'reroll_ones', false))) {
      mods |= HitModifier.REROLL_ONES;
      ML.note(ledger, "Dacatarai (Ka'tah)", ML.KIND_HIT, ML.REROLL_ONES, 'target is not a MONSTER or VEHICLE');
    }
    if (truthy(get(km, 'minus_one', false))) {
      mods |= HitModifier.MINUS_ONE;
      ML.note(ledger, "Kaptaris (Ka'tah)", ML.KIND_HIT, ML.MINUS_ONE, "defender's ka'tah");
    }
    // _cus11e_codex (…, board, ledger) / _sw11e_codex / _sm11e_codex apply_hit_bits (RulesEngine.gd:14537-14541).
    mods = gdIntOf(env.ctx.codex.foldOf('apply_hit_bits', ['CustodesCodex11e', 'SWCodex11e', 'SMCodex11e'], env, mods, attacker, target, true, ledger, board));
    if (isPsychicWeapon(env, weaponId, board) || truthy(get(ork6, 'psychic', false))) {
      mods &= ~HitModifier.MINUS_ONE;
      ML.note(ledger, '[PSYCHIC]', ML.KIND_HIT, ML.IGNORED, 'psychic weapons ignore hit-roll penalties');
      ML.markIgnored(ledger, ML.KIND_HIT, [ML.MINUS_ONE]);
    }
    for (let i = 0; i < hitRolls.length; i++) {
      const roll = hitRolls[i];
      const aws = i < wsPerAttack.length ? wsPerAttack[i] : ws;
      const ev = evaluateHitRoll(roll, aws, mods, critThreshold, rng);
      modifiedRolls.push(ev.final_roll);
      hitEvals.push({ raw: roll, final: ev.final_roll, is_hit: ev.is_hit, is_crit: ev.is_crit, rerolled: ev.rerolled, reroll_from: ev.reroll_from, reroll_to: ev.reroll_to });
      if (ev.rerolled) rerollData.push({ original: ev.reroll_from, rerolled_to: ev.reroll_to });
      if (ev.is_hit) {
        hits += 1;
        if (ev.is_crit) criticalHits += 1;
        else regularHits += 1;
      }
    }
    const mh = F.cus11eMagnaRerollHit(env, attacker, hitEvals, modifiedRolls, rerollData, wsPerAttack, ws, mods, critThreshold, rng, 1, ledger, false);
    hits += mh.hit;
    criticalHits += mh.crit;
    regularHits += mh.hit - mh.crit;
    const sh = F.sm11eRerollOneHit(env, attacker, true, hitEvals, modifiedRolls, rerollData, wsPerAttack, ws, mods, critThreshold, rng, 1, ledger);
    hits += sh.hit;
    criticalHits += sh.crit;
    regularHits += sh.hit - sh.crit;
    if (gdIntOf(sustainedData.value) > 0 && criticalHits > 0) {
      sustainedResult = rollSustainedHits(criticalHits, sustainedData as any, rng) as unknown as Dict;
      sustainedBonusHits = gdIntOf(sustainedResult.bonus_hits);
    }
    totalHitsForWounds = hits + sustainedBonusHits;
    result.dice.push({
      context: 'hit_roll_melee',
      threshold: `${str(ws)}+`,
      rolls_raw: hitRolls,
      successes: hits,
      weapon: weaponId,
      total_attacks: totalAttacks,
      critical_hits: criticalHits,
      regular_hits: regularHits,
      lethal_hits_weapon: lethal,
      sustained_hits_weapon: gdIntOf(sustainedData.value) > 0,
      sustained_hits_value: sustainedData.value,
      sustained_hits_is_dice: sustainedData.is_dice,
      sustained_bonus_hits: sustainedBonusHits,
      sustained_rolls: sustainedResult.rolls,
      total_hits_for_wounds: totalHitsForWounds,
      precision_weapon: precision,
      modifier_ledger: ledger,
    });
  }
  result.hit_context = {
    is_melee: true,
    assignment,
    actor_unit_id: actorUnitId,
    attacker_id: attackerId,
    target_id: targetId,
    target_unit_id: targetId,
    weapon_id: weaponId,
    weapon_profile: profile,
    weapon_name: weaponName,
    attacker_name: attackerName,
    target_name: targetName,
    actor_unit: attacker,
    target_unit: target,
    ws,
    strength,
    toughness,
    ap,
    damage,
    base_save: baseSave,
    ork11e_ab: ork6,
    model_count: modelCount,
    total_alive_models: totalAlive,
    weapon_has_lethal_hits: lethal,
    weapon_has_devastating_wounds: dev,
    weapon_has_precision: precision,
    sustained_data: sustainedData,
    is_torrent: isTorrent,
    hits,
    critical_hits: criticalHits,
    regular_hits: regularHits,
    sustained_bonus_hits: sustainedBonusHits,
    total_hits_for_wounds: totalHitsForWounds,
    total_attacks: totalAttacks,
    hit_rolls: hitRolls,
    modified_rolls: modifiedRolls,
    hit_evals: hitEvals,
    reroll_data: rerollData,
    bs: ws,
    bs_per_attack: wsPerAttack,
    hit_modifiers: mods,
    modifier_ledger: ledger,
    critical_hit_threshold: critThreshold,
    hit_fail_band: 1,
  };
  if (hits === 0 && sustainedBonusHits === 0) {
    let miss = gdFormat('Melee: %s (%s) → %s: %d attacks, 0 hits', [attackerName, weaponName, targetName, totalAttacks]);
    if (hitRolls.length > 0) miss += gdFormat(' [%s] vs %s+', [joinRolls(hitRolls), str(ws)]);
    result.log_text = miss;
    result.no_hits = true;
  }
  return result;
}

/** _resolve_melee_assignment_wounds (PHASE 5). */
function resolveMeleeAssignmentWoundsOwned(env: AttackEnv, hc: Dict, board: Dict, rng: DiceRng): Dict {
  const tables = env.tables;
  const result: Dict = { dice: [], log_text: '', no_wounds: false };
  const assignment = hc.assignment as Dict;
  const attackerId = str(hc.attacker_id);
  const targetId = str(hc.target_id);
  const weaponId = str(hc.weapon_id);
  const units = get(board, 'units', {}) as Dict;
  const attacker = get(units, attackerId, {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  const strength = gdIntOf(hc.strength);
  const toughness = gdIntOf(hc.toughness);
  const lethal = truthy(hc.weapon_has_lethal_hits);
  const dev = truthy(hc.weapon_has_devastating_wounds);
  const isTorrent = truthy(hc.is_torrent);
  const hits = gdIntOf(hc.hits);
  const criticalHits = gdIntOf(hc.critical_hits);
  const regularHits = gdIntOf(hc.regular_hits);
  const sustainedBonusHits = gdIntOf(hc.sustained_bonus_hits);
  const totalHitsForWounds = gdIntOf(hc.total_hits_for_wounds);
  const totalAttacks = gdIntOf(hc.total_attacks);
  const woundThreshold = calculateWoundThreshold(strength, toughness);
  const critWound = getCriticalWoundThreshold(weaponId, target, board, env.targeting);
  const antiActive = critWound < 6;
  const twin = hasTwinLinked(weaponId, board, target, tables) || truthy(get(assignment, 'twin_linked', false));
  let wm: number = WoundModifier.NONE;
  const wl: Dict[] = [];
  const wmods = get(get(assignment, 'modifiers', {}), 'wound', null);
  if (isDict(get(assignment, 'modifiers', null)) && Object.hasOwn(assignment.modifiers, 'wound') && isDict(wmods)) {
    if (truthy(get(wmods, 'reroll_ones', false))) {
      wm |= WoundModifier.REROLL_ONES;
      ML.note(wl, 'Attack assignment', ML.KIND_WOUND, ML.REROLL_ONES);
    }
    if (truthy(get(wmods, 'reroll_failed', false))) {
      wm |= WoundModifier.REROLL_FAILED;
      ML.note(wl, 'Attack assignment', ML.KIND_WOUND, ML.REROLL_FAILED);
    }
    if (truthy(get(wmods, 'plus_one', false))) {
      wm |= WoundModifier.PLUS_ONE;
      ML.note(wl, 'Attack assignment', ML.KIND_WOUND, ML.PLUS_ONE);
    }
    if (truthy(get(wmods, 'minus_one', false))) {
      wm |= WoundModifier.MINUS_ONE;
      ML.note(wl, 'Attack assignment', ML.KIND_WOUND, ML.MINUS_ONE);
    }
  }
  if (twin) {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, '[TWIN-LINKED]', ML.KIND_WOUND, ML.REROLL_FAILED);
  }
  if (EP.hasEffectPlusOneWound(attacker)) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.PLUS_ONE, 'granted by an ability or Stratagem');
  }
  if (EP.hasEffectMinusOneWound(attacker)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.MINUS_ONE, 'imposed by an ability or Stratagem');
  }
  if (EP.hasEffectMinusOneWoundDefense(target, env)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, "'Ard as Nails", ML.KIND_WOUND, ML.MINUS_ONE, "defender's ability");
  }
  const rws = str(get(flagsOf(attacker), V.FLAG_REROLL_WOUNDS, ''));
  if (rws === 'ones') {
    wm |= WoundModifier.REROLL_ONES;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.REROLL_ONES, 'granted by an ability or Stratagem');
  } else if (rws === 'failed' || rws === 'all') {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.REROLL_FAILED, 'granted by an ability or Stratagem');
  }
  if (truthy(get(flagsOf(attacker), 'effect_bash_and_grab', false))) {
    if (F.checkBashAndGrabRerollWounds(attacker, target, board)) {
      wm |= WoundModifier.REROLL_FAILED;
      ML.note(wl, 'Bash and Grab', ML.KIND_WOUND, ML.REROLL_FAILED, 'Freebooter Krew — target holds an objective');
    }
  }
  if (truthy(get(flagsOf(attacker), 'effect_orks_is_still_orks', false))) {
    if (F.isUnitNearAnyObjective(env, target, board)) {
      wm |= WoundModifier.REROLL_FAILED;
      ML.note(wl, 'Orks is Still Orks', ML.KIND_WOUND, ML.REROLL_FAILED, 'target within range of an objective marker');
    } else {
      wm |= WoundModifier.REROLL_ONES;
      ML.note(wl, 'Orks is Still Orks', ML.KIND_WOUND, ML.REROLL_ONES, 'target within range of an objective marker');
    }
  }
  const lanceSrc = str(env.ctx.codex.first('melee_lance_source', env, attacker) ?? '');
  if (isLanceWeapon(weaponId, board, tables) || EP.hasEffectLance(attacker) || truthy(get(flagsOf(attacker), 'effect_grant_lance', false)) || lanceSrc !== '') {
    if (truthy(get(flagsOf(attacker), 'charged_this_turn', false))) {
      wm |= WoundModifier.PLUS_ONE;
      ML.note(wl, '[LANCE]', ML.KIND_WOUND, ML.PLUS_ONE, 'unit charged this turn');
    }
  }
  if (truthy(get(flagsOf(attacker), 'effect_full_throttle', false))) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Full Throttle!', ML.KIND_WOUND, ML.PLUS_ONE);
  }
  const ork6 = (get(hc, 'ork11e_ab', {}) ?? {}) as Dict;
  wm = F.ork11eAbWoundBits(wm, wl, ork6);
  if (F.ork11eAbWoundPenalty(env, target, strength, toughness)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, F.ork11eAbWoundPenaltyName(env, target, strength, toughness), ML.KIND_WOUND, ML.MINUS_ONE, "attack's Strength exceeds the target's Toughness");
  }
  const sgt = F.getSGtTWoundPenalty(target, strength, toughness);
  if (sgt !== WoundModifier.NONE) {
    wm |= sgt;
    ML.note(wl, 'IMPERVIOUS', ML.KIND_WOUND, ML.MINUS_ONE, "attack's Strength exceeds the target's Toughness");
  }
  wm = F.cus11eApplyWoundEffects(env, wm, wl, attacker, target, true, strength, toughness, board);
  // _cus11e_codex (…, strength, toughness, ledger) / _sw11e_codex / _sm11e_codex apply_wound_bits (RulesEngine.gd:14843-14847).
  wm = gdIntOf(env.ctx.codex.foldOf('apply_wound_bits', ['CustodesCodex11e', 'SWCodex11e', 'SMCodex11e'], env, wm, attacker, target, true, wl, strength, toughness));
  wm = F.sw11eIgnoreWoundPenalties(env, wm, wl, ork6);
  let net = 0;
  if (wm & WoundModifier.PLUS_ONE) net += 1;
  if (wm & WoundModifier.MINUS_ONE) net -= 1;
  net = Math.max(-1, Math.min(1, net));

  let autoWounds = 0;
  let fromRolls = 0;
  let woundRolls: number[] = [];
  let crit = 0;
  let regular = 0;
  let allCrit = 0;
  const wrr: Dict[] = [];
  const evals: Dict[] = [];
  const one = (roll: number): void => {
    // GODOT DEFECT I-1 (fixed behind the switch): REROLL_FAILED judged on the modified wound roll.
    const ev = evaluateWoundRoll(roll, wm, woundThreshold, critWound, rng, !godotDefect(env.ctx, 'I-1'));
    evals.push({ raw: roll, is_wound: ev.is_wound, is_crit: ev.is_crit, auto_fail: ev.auto_fail, rerolled: ev.rerolled, reroll_from: ev.reroll_from, reroll_to: ev.reroll_to });
    if (ev.rerolled) wrr.push({ original: ev.reroll_from, rerolled_to: ev.reroll_to });
    if (ev.auto_fail) return;
    if (ev.is_wound) {
      fromRolls += 1;
      if (ev.is_crit) allCrit += 1;
      if (dev && ev.is_crit) crit += 1;
      else regular += 1;
    }
  };
  if (lethal && !isTorrent && lethalHitsAutoWound11e(weaponId, board, assignment, tables)) {
    autoWounds = criticalHits;
    const toRoll = regularHits + sustainedBonusHits;
    if (toRoll > 0) {
      woundRolls = rng.rollD6(toRoll);
      for (const r of woundRolls) one(r);
    }
    regular += autoWounds;
  } else if (totalHitsForWounds > 0) {
    woundRolls = rng.rollD6(totalHitsForWounds);
    for (const r of woundRolls) one(r);
  }
  const mw = F.cus11eMagnaRerollWound(env, attacker, evals, woundRolls, wrr, wm, woundThreshold, critWound, rng, wl, false);
  if (mw.wound > 0) {
    fromRolls += 1;
    if (mw.crit > 0) allCrit += 1;
    if (dev && mw.crit > 0) crit += 1;
    else regular += 1;
  }
  const sw = F.sm11eRerollOneWound(env, attacker, true, evals, woundRolls, wrr, wm, woundThreshold, critWound, rng, wl);
  if (sw.wound > 0) {
    fromRolls += 1;
    if (sw.crit > 0) allCrit += 1;
    if (dev && sw.crit > 0) crit += 1;
    else regular += 1;
  }
  const woundsCaused = autoWounds + fromRolls;
  result.dice.push({
    context: 'wound_roll_melee',
    threshold: `${str(woundThreshold)}+`,
    rolls_raw: woundRolls,
    successes: woundsCaused,
    strength,
    toughness,
    lethal_hits_auto_wounds: autoWounds,
    wounds_from_rolls: fromRolls,
    lethal_hits_weapon: lethal,
    sustained_bonus_hits_rolled: sustainedBonusHits,
    devastating_wounds_weapon: dev,
    critical_wounds: crit,
    regular_wounds: regular,
    anti_keyword_active: antiActive,
    critical_wound_threshold: critWound,
    twin_linked_weapon: twin,
    wound_rerolls: wrr,
    wound_modifier_net: net,
    modifier_ledger: wl,
    wound_modifiers_applied: wm,
  });
  Object.assign(result, {
    wounds_caused: woundsCaused, critical_wound_count: crit, regular_wound_count: regular, all_critical_wound_count: allCrit,
    auto_wounds: autoWounds, wound_rolls: woundRolls, wound_threshold: woundThreshold, melee_wound_modifier_net: net,
  });
  result.wound_context = {
    is_melee: true,
    wound_evals: evals,
    wound_rolls: woundRolls,
    wound_modifiers: wm,
    modifier_ledger: wl,
    wound_threshold: woundThreshold,
    critical_wound_threshold: critWound,
    weapon_has_devastating_wounds: dev,
    weapon_has_precision: get(hc, 'weapon_has_precision', false),
    auto_wounds: autoWounds,
    critical_hits: criticalHits,
    target_unit_id: targetId,
    actor_unit_id: attackerId,
    weapon_profile: get(hc, 'weapon_profile', {}),
    melta_data: {},
  };
  if (woundsCaused === 0) {
    let ht = gdFormat('%d hits', [hits]);
    if (sustainedBonusHits > 0) ht += gdFormat(' (+%d sustained)', [sustainedBonusHits]);
    result.log_text = gdFormat('Melee: %s (%s) → %s: %d attacks, %s, 0 wounds', [hc.attacker_name, hc.weapon_name, hc.target_name, totalAttacks, ht]);
    result.no_wounds = true;
  }
  return result;
}

/** _resolve_melee_assignment_saves (11e: the allocation-group path). */
function resolveMeleeAssignmentSavesOwned(env: AttackEnv, hc: Dict, w: Dict, board: Dict, rng: DiceRng): Dict {
  const result: Dict = { diffs: [], dice: [], log_text: '' };
  const assignment = hc.assignment as Dict;
  const actorUnitId = str(hc.actor_unit_id);
  const attackerId = str(hc.attacker_id);
  const targetId = str(hc.target_id);
  const weaponId = str(hc.weapon_id);
  const profile = hc.weapon_profile as Dict;
  const units = get(board, 'units', {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  const ap = gdIntOf(hc.ap);
  const ork6PlusD = gdIntOf(get(get(hc, 'ork11e_ab', {}), 'damage', 0));
  const dev = truthy(hc.weapon_has_devastating_wounds);
  const precision = truthy(hc.weapon_has_precision);
  const woundsCaused = gdIntOf(w.wounds_caused);
  const crit = gdIntOf(w.critical_wound_count);
  const regular = gdIntOf(w.regular_wound_count);
  let raw = str(get(profile, 'damage_raw', str(get(profile, 'damage', 1))));
  raw = F.cus11eDamageRawPlus(raw, gdIntOf(F.cus11eMeleeProfileBonus(env, get(units, attackerId, {}) as Dict).d));
  const isPsychic = isPsychicWeapon(env, weaponId, board);
  const actorNow = get(units, actorUnitId, {}) as Dict;
  const alloc = applySavesViaAllocation11e(env, result as any, target, targetId, dev ? regular : woundsCaused, dev ? crit : 0, ap, raw, rng, {
    actor_unit: actorNow,
    is_melee: true,
    plus_damage: ork6PlusD,
    half_damage: getUnitHalfDamage(target),
    fnp_value: getUnitFnpVs(target, isPsychicWeapon(env, weaponId, board), false, env),
    is_psychic: isPsychic,
    precision_group: precisionGroup11e(env, precision, target, actorNow, board, str(get(assignment, 'precision_group_choice', '')), null),
    preferred_targets: engineAutoPreference(target, env),
  });
  const parts = [
    gdFormat('Melee: %s (%s) → %s', [hc.attacker_name, hc.weapon_name, hc.target_name]),
    gdFormat('Hit: %d/%d', [gdIntOf(hc.hits), gdIntOf(hc.total_attacks)]),
    gdFormat('Wound: %d/%d', [woundsCaused, gdIntOf(hc.total_hits_for_wounds)]),
  ];
  if (dev && crit > 0) parts.push(gdFormat('%d DEVASTATING', [crit]));
  parts.push(gdFormat('%d slain', [alloc.casualties]));
  result.log_text = parts.join(' - ');
  return result;
}

/** _build_melee_stop_before_saves: the P0-58 packaging (tallies + "awaiting" log). */
export function buildMeleeStopBeforeSaves(result: Dict, hc: Dict, w: Dict): void {
  const hits = gdIntOf(get(hc, 'hits', 0));
  const crits = gdIntOf(get(hc, 'critical_hits', 0));
  const sbh = gdIntOf(get(hc, 'sustained_bonus_hits', 0));
  const ta = gdIntOf(get(hc, 'total_attacks', 0));
  const thw = gdIntOf(get(hc, 'total_hits_for_wounds', 0));
  const wc = gdIntOf(get(w, 'wounds_caused', 0));
  const aw = gdIntOf(get(w, 'auto_wounds', 0));
  result.wounds_caused = wc;
  result.critical_wound_count = get(w, 'critical_wound_count', 0);
  result.regular_wound_count = get(w, 'regular_wound_count', 0);
  result.weapon_has_devastating_wounds = get(hc, 'weapon_has_devastating_wounds', false);
  result.weapon_has_precision = get(hc, 'weapon_has_precision', false);
  result.critical_hits = crits;
  result.weapon_profile = get(hc, 'weapon_profile', {});
  result.target_id = get(hc, 'target_id', '');
  result.attacker_id = get(hc, 'attacker_id', '');
  result.target_name = get(hc, 'target_name', '');
  result.attacker_name = get(hc, 'attacker_name', '');
  result.weapon_name = get(hc, 'weapon_name', '');
  result.stop_before_saves = true;
  const parts: string[] = [gdFormat('Melee: %s (%s) → %s', [result.attacker_name, result.weapon_name, result.target_name])];
  if (truthy(get(hc, 'is_torrent', false))) parts.push(gdFormat('Torrent: %d auto-hits', [hits]));
  else {
    let hd = gdFormat('Hit: %d/%d', [hits, ta]);
    if (crits > 0) hd += gdFormat(' [%d crit]', [crits]);
    parts.push(hd);
  }
  if (sbh > 0) parts.push(gdFormat('+%d Sustained Hits', [sbh]));
  let wd = gdFormat('Wound: %d/%d', [wc, thw]);
  if (aw > 0) wd += gdFormat(' (%d Lethal)', [aw]);
  parts.push(wd);
  parts.push('Awaiting defender save allocation...');
  result.log_text = parts.join(' - ');
}

/** _resolve_melee_assignment: hits -> wounds -> (stop before saves | saves). */
function resolveMeleeAssignmentOwned(env: AttackEnv, assignment: Dict, actorUnitId: string, board: Dict, rng: DiceRng, stopBeforeSaves = false): Dict {
  const h = resolveMeleeAssignmentHits(env, assignment, actorUnitId, board, rng);
  const result: Dict = { diffs: [], dice: [...h.dice], log_text: h.log_text };
  if (h.early_exit || h.no_hits) return result;
  const hc = h.hit_context as Dict;
  const w = resolveMeleeAssignmentWounds(env, hc, board, rng);
  result.dice.push(...(w.dice as Dict[]));
  if (w.no_wounds) {
    result.log_text = w.log_text;
    return result;
  }
  if (stopBeforeSaves) {
    buildMeleeStopBeforeSaves(result, hc, w);
    return result;
  }
  const s = resolveMeleeAssignmentSaves(env, hc, w, board, rng);
  result.diffs.push(...(s.diffs as Dict[]));
  result.dice.push(...(s.dice as Dict[]));
  result.log_text = s.log_text;
  return result;
}

/**
 * _resolve_swing_back_before_remove: models the assignment killed that have
 * not fought swing back (DEFIANT TO THE LAST / TOO ARROGANT TO DIE roll a D6
 * each first, randi_range(1, 6)). The dying models are revived in the board in
 * place for the swing, then set dead again with flags.fought_this_phase = true
 * (Godot writes these in place, without diffs: H8). GODOT DEFECT X6 (copied).
 */
function resolveSwingBackBeforeRemoveOwned(env: AttackEnv, targetUnitId: string, originalAttackerId: string, preAlive: readonly boolean[], board: Dict, rng: DiceRng, mode: string | boolean = 'always'): Dict {
  if (typeof mode === 'boolean') mode = mode ? 'defiant' : 'always';
  const isDefiant = mode === 'defiant';
  const sb: Dict = { diffs: [], dice: [], log_text: '' };
  const units = get(board, 'units', {}) as Dict;
  const defender = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(defender)) return sb;
  const attacker = get(units, originalAttackerId, {}) as Dict;
  if (isEmpty(attacker)) return sb;
  const dying: number[] = [];
  const dms = (get(defender, 'models', []) ?? []) as Dict[];
  for (let idx = 0; idx < dms.length; idx++) {
    if (idx >= preAlive.length) break;
    const was = truthy(preAlive[idx]);
    const now = truthy(get(dms[idx], 'alive', true));
    if (!(was && !now)) continue;
    if (truthy(get(get(dms[idx], 'flags', {}), 'fought_this_phase', false))) continue;
    if (isDefiant) {
      const roll = rng.randiRange(1, 6);
      let kws = (get(dms[idx], 'keywords', []) ?? []) as unknown[];
      if (kws.length === 0) kws = (get(get(defender, 'meta', {}), 'keywords', []) ?? []) as unknown[];
      const isChar = kws.some((k) => str(k).toUpperCase() === 'CHARACTER');
      const modifier = isChar ? 2 : 0;
      const total = roll + modifier;
      sb.dice.push({ type: 'defiant_to_the_last', roll, modifier, total, passed: total >= 4 });
      if (total >= 4) dying.push(idx);
    } else if (mode === 'too_arrogant') {
      const roll = rng.randiRange(1, 6);
      const m = F.isWaaaghActiveForUnit(defender) ? 2 : 0;
      const total = roll + m;
      sb.dice.push({ type: 'too_arrogant_to_die', roll, modifier: m, total, passed: total >= 5 });
      if (total >= 5) dying.push(idx);
    } else dying.push(idx);
  }
  if (dying.length === 0) return sb;
  let melee = '';
  for (const w of (get(get(defender, 'meta', {}), 'weapons', []) ?? []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() === 'melee' || str(get(w, 'range', '')).toLowerCase() === 'melee') {
      melee = str(get(w, 'name', ''));
      break;
    }
  }
  if (melee === '') return sb;
  for (const idx of dying) dms[idx].alive = true;
  const sbAssignment = { attacker: targetUnitId, target: originalAttackerId, weapon: melee, models: dying.map((i) => str(i)) };
  const r = resolveMeleeAssignment(env, sbAssignment, targetUnitId, board, rng);
  for (const idx of dying) {
    dms[idx].alive = false;
    if (!Object.hasOwn(dms[idx], 'flags')) dms[idx].flags = {};
    dms[idx].flags.fought_this_phase = true;
  }
  sb.diffs.push(...(r.diffs as Dict[]));
  // GODOT DEFECT X6 fixed: the two in-place writes also travel as diffs, so the game state gets fought_this_phase (12.04)
  if (!godotDefect(env.ctx, 'X6')) { // GODOT DEFECT X6 fixed
    for (const idx of dying) {
      sb.diffs.push({ op: 'set', path: `units.${targetUnitId}.models.${idx}.alive`, value: false });
      sb.diffs.push({ op: 'set', path: `units.${targetUnitId}.models.${idx}.flags.fought_this_phase`, value: true });
    }
  }
  sb.dice.push(...(r.dice as Dict[]));
  if (r.log_text) sb.log_text = r.log_text;
  return sb;
}

function meleeHazardous(env: AttackEnv, actorUnitId: string, assignment: Dict, board: Dict, rng: DiceRng, result: Dict): void {
  const weaponId = str(get(assignment, 'weapon', ''));
  if (isHazardousWeapon(weaponId, board, env.tables) || truthy(get(flagsOf(get(get(board, 'units', {}), actorUnitId, {})), 'effect_grant_hazardous_melee', false))) {
    const hz = resolveHazardousCheck(env, actorUnitId, weaponId, ((get(assignment, 'models', []) ?? []) as unknown[]).length, board, rng) as unknown as Dict;
    if (truthy(hz.hazardous_triggered)) result.diffs.push(...(hz.diffs as Dict[]));
    result.dice.push(...(hz.dice as Dict[]));
    const line = str(get(hz, 'game_log_text', hz.log_text));
    if (line !== '') result.log_text += line + '\n';
  }
}

/** RulesEngine.resolve_melee_attacks (auto, RulesEngine.gd:13354), with swing-back. */
function resolveMeleeAttacksOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng): Dict {
  const result: Dict = { success: true, phase: 'FIGHT', diffs: [], dice: [], log_text: '' };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  const assignments = (get(get(action, 'payload', {}), 'assignments', []) ?? []) as Dict[];
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No attack assignments provided';
    return result;
  }
  const units = get(board, 'units', {}) as Dict;
  if (isEmpty(get(units, actorUnitId, {}))) {
    result.success = false;
    result.log_text = 'Actor unit not found';
    return result;
  }
  for (const assignment of assignments) {
    const preId = str(get(assignment, 'target', ''));
    const preAlive: boolean[] = [];
    let mode = 'always';
    if (preId !== '') {
      const pre = get(units, preId, {}) as Dict;
      const pf = flagsOf(pre);
      if (truthy(get(pf, V.FLAG_SWING_BACK_BEFORE_REMOVE, false)) || truthy(get(pf, V.FLAG_DEFIANT_TO_THE_LAST, false)) || truthy(get(pf, 'effect_too_arrogant_to_die', false))) {
        for (const m of (get(pre, 'models', []) ?? []) as Dict[]) preAlive.push(truthy(get(m, 'alive', true)));
        if (truthy(get(pf, V.FLAG_DEFIANT_TO_THE_LAST, false))) mode = 'defiant';
        else if (truthy(get(pf, 'effect_too_arrogant_to_die', false))) mode = 'too_arrogant';
      }
    }
    const ar = resolveMeleeAssignment(env, assignment, actorUnitId, board, rng);
    result.diffs.push(...(ar.diffs as Dict[]));
    result.dice.push(...(ar.dice as Dict[]));
    if (ar.log_text) result.log_text += ar.log_text + '\n';
    if (preAlive.length > 0) {
      const sb = resolveSwingBackBeforeRemove(env, preId, actorUnitId, preAlive, board, rng, mode);
      result.diffs.push(...(sb.diffs as Dict[]));
      result.dice.push(...(sb.dice as Dict[]));
      if (str(sb.log_text) !== '') result.log_text += sb.log_text + '\n';
    }
    withWeaponOwner(striker(assignment, actorUnitId, board), () => meleeHazardous(env, actorUnitId, assignment, board, rng, result));
  }
  return result;
}

/** RulesEngine.resolve_melee_attacks_interactive (P0-58): hits + wounds, save_data per assignment. */
function resolveMeleeAttacksInteractiveOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng): Dict {
  const result: Dict = { success: true, phase: 'FIGHT', diffs: [], dice: [], log_text: '', save_data_list: [], has_wounds: false };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  const assignments = (get(get(action, 'payload', {}), 'assignments', []) ?? []) as Dict[];
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No attack assignments provided';
    return result;
  }
  if (isEmpty(get(get(board, 'units', {}), actorUnitId, {}))) {
    result.success = false;
    result.log_text = 'Actor unit not found';
    return result;
  }
  for (const assignment of assignments) {
    const ar = resolveMeleeAssignment(env, assignment, actorUnitId, board, rng, true);
    result.dice.push(...(ar.dice as Dict[]));
    if (ar.log_text) result.log_text += ar.log_text + '\n';
    if (truthy(get(ar, 'stop_before_saves', false)) && gdIntOf(get(ar, 'wounds_caused', 0)) > 0) {
      const dw = { has_devastating_wounds: get(ar, 'weapon_has_devastating_wounds', false), critical_wounds: get(ar, 'critical_wound_count', 0), regular_wounds: get(ar, 'regular_wound_count', 0) };
      const hp = truthy(get(ar, 'weapon_has_precision', false));
      const prec = { has_precision: hp, precision_wounds: hp ? get(ar, 'critical_hits', 0) : 0, critical_hits: get(ar, 'critical_hits', 0) };
      const sd = prepareMeleeSaveResolution(env, gdIntOf(get(ar, 'wounds_caused', 0)), str(get(ar, 'target_id', '')), str(get(ar, 'attacker_id', actorUnitId)), get(ar, 'weapon_profile', {}), board, dw, prec);
      if (truthy(get(sd, 'success', false))) {
        result.save_data_list.push(sd);
        result.has_wounds = true;
      }
    }
    withWeaponOwner(striker(assignment, actorUnitId, board), () => meleeHazardous(env, actorUnitId, assignment, board, rng, result));
  }
  return result;
}

/** RulesEngine.resolve_melee_hits (staged fight): the hit roll of ONE assignment; hit_context is the pause payload. */
function resolveMeleeHitsOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng): Dict {
  const result: Dict = { success: true, phase: 'FIGHT', dice: [], log_text: '', no_hits: true, early_exit: false };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  const assignments = (get(get(action, 'payload', {}), 'assignments', []) ?? []) as Dict[];
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No attack assignments provided';
    return result;
  }
  const h = resolveMeleeAssignmentHits(env, assignments[0], actorUnitId, board, rng);
  result.dice = h.dice;
  result.log_text = h.log_text;
  result.no_hits = h.no_hits;
  result.early_exit = h.early_exit;
  result.hit_context = h.hit_context ?? {};
  return result;
}

/** RulesEngine.resolve_melee_wounds (staged fight): wound roll + save_data (same packaging as the interactive path). */
function resolveMeleeWoundsOwned(env: AttackEnv, hitContext: Dict, board: Dict, rng: DiceRng): Dict {
  const w = resolveMeleeAssignmentWounds(env, hitContext, board, rng);
  const result: Dict = {
    success: true, phase: 'FIGHT', dice: get(w, 'dice', []), log_text: get(w, 'log_text', ''), no_wounds: get(w, 'no_wounds', false),
    wounds_caused: get(w, 'wounds_caused', 0), all_critical_wound_count: get(w, 'all_critical_wound_count', 0),
    wound_context: get(w, 'wound_context', {}), wound_result: w, save_data_list: [],
  };
  if (truthy(get(w, 'no_wounds', false))) return result;
  const packaged: Dict = { log_text: '' };
  buildMeleeStopBeforeSaves(packaged, hitContext, w);
  result.log_text = get(packaged, 'log_text', result.log_text);
  const hp = truthy(get(hitContext, 'weapon_has_precision', false));
  const dw = { has_devastating_wounds: get(hitContext, 'weapon_has_devastating_wounds', false), critical_wounds: get(w, 'critical_wound_count', 0), regular_wounds: get(w, 'regular_wound_count', 0) };
  const prec = { has_precision: hp, precision_wounds: hp ? get(hitContext, 'critical_hits', 0) : 0, critical_hits: get(hitContext, 'critical_hits', 0) };
  const sd = prepareMeleeSaveResolution(env, gdIntOf(get(w, 'wounds_caused', 0)), str(get(hitContext, 'target_id', '')), str(get(hitContext, 'attacker_id', '')), get(hitContext, 'weapon_profile', {}), board, dw, prec);
  if (truthy(get(sd, 'success', false))) result.save_data_list = [sd];
  return result;
}

/** RulesEngine.resolve_melee_saves_auto (staged fight, auto-allocate tail). */
function resolveMeleeSavesAutoOwned(env: AttackEnv, hitContext: Dict, woundResult: Dict, board: Dict, rng: DiceRng): Dict {
  const s = resolveMeleeAssignmentSaves(env, hitContext, woundResult, board, rng);
  return { success: true, phase: 'FIGHT', diffs: get(s, 'diffs', []), dice: get(s, 'dice', []), log_text: get(s, 'log_text', '') };
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
const own = (d: unknown, key: string): string => (d !== null && typeof d === 'object' && typeof (d as Record<string, unknown>)[key] === 'string' ? ((d as Record<string, unknown>)[key] as string) : '');
// GODOT DEFECT LEADER-WEAPON (copied): the strikes of an attached character are looked up as the unit that was selected to
// fight, so its weapon takes that unit's profile. Fixed (04.01): as the part of the Attached unit that strikes.
const striker = (assignment: unknown, actorUnitId: string, board: unknown): string => (godotDefectOn(board, 'LEADER-WEAPON') ? actorUnitId : own(assignment, 'attacker') || actorUnitId);
export function resolveMeleeAssignmentHits(...a: Parameters<typeof resolveMeleeAssignmentHitsOwned>): ReturnType<typeof resolveMeleeAssignmentHitsOwned> {
  return withWeaponOwner(striker(a[1], a[2], a[3]), () => resolveMeleeAssignmentHitsOwned(...a));
}
export function resolveMeleeAssignmentWounds(...a: Parameters<typeof resolveMeleeAssignmentWoundsOwned>): ReturnType<typeof resolveMeleeAssignmentWoundsOwned> {
  return withWeaponOwner(own(a[1], 'attacker_id'), () => resolveMeleeAssignmentWoundsOwned(...a));
}
export function resolveMeleeAssignmentSaves(...a: Parameters<typeof resolveMeleeAssignmentSavesOwned>): ReturnType<typeof resolveMeleeAssignmentSavesOwned> {
  return withWeaponOwner(own(a[1], 'attacker_id'), () => resolveMeleeAssignmentSavesOwned(...a));
}
export function resolveMeleeAssignment(...a: Parameters<typeof resolveMeleeAssignmentOwned>): ReturnType<typeof resolveMeleeAssignmentOwned> {
  return withWeaponOwner(striker(a[1], a[2], a[3]), () => resolveMeleeAssignmentOwned(...a));
}
export function resolveSwingBackBeforeRemove(...a: Parameters<typeof resolveSwingBackBeforeRemoveOwned>): ReturnType<typeof resolveSwingBackBeforeRemoveOwned> {
  return withWeaponOwner(a[1], () => resolveSwingBackBeforeRemoveOwned(...a));
}
export function resolveMeleeAttacks(...a: Parameters<typeof resolveMeleeAttacksOwned>): ReturnType<typeof resolveMeleeAttacksOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveMeleeAttacksOwned(...a));
}
export function resolveMeleeAttacksInteractive(...a: Parameters<typeof resolveMeleeAttacksInteractiveOwned>): ReturnType<typeof resolveMeleeAttacksInteractiveOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveMeleeAttacksInteractiveOwned(...a));
}
export function resolveMeleeHits(...a: Parameters<typeof resolveMeleeHitsOwned>): ReturnType<typeof resolveMeleeHitsOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveMeleeHitsOwned(...a));
}
export function resolveMeleeWounds(...a: Parameters<typeof resolveMeleeWoundsOwned>): ReturnType<typeof resolveMeleeWoundsOwned> {
  return withWeaponOwner(own(a[1], 'attacker_id'), () => resolveMeleeWoundsOwned(...a));
}
export function resolveMeleeSavesAuto(...a: Parameters<typeof resolveMeleeSavesAutoOwned>): ReturnType<typeof resolveMeleeSavesAutoOwned> {
  return withWeaponOwner(own(a[1], 'attacker_id'), () => resolveMeleeSavesAutoOwned(...a));
}
