// The ranged attack pipeline (checklist 2.6), ONE body for Godot's two
// separately maintained ranged copies:
//   auto    RulesEngine._resolve_assignment            (RulesEngine.gd:4403-6045)
//   staged  RulesEngine._resolve_assignment_hits/_wounds (RulesEngine.gd:2184-3620)
// Both copies run the same statements in the same RNG order; `path` selects
// the few places where Godot's copies differ (each is marked "auto:" /
// "staged:" below, with what Godot does). Snap shooting (11e 15.09) is the
// same pipeline with assignment.overwatch = true.
//
// The pause payloads (hit_context between the hit and wound rolls,
// wound_context + save_data between the wound roll and saves) are plain JSON
// so a phase can keep them in phase_state.attack.pending (src/phases/state.ts).
// Saves, allocation, FNP and damage are session Q's src/damage; eligibility,
// LoS and half range are session O's src/rules/targeting.

import { expandGunCopies, gunCopies, bearerUnitOf, gunOf } from '../rules/gun-copies.ts';
import { diceFixes, godotDefect, godotDefectOn } from '../engine/defects.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import { ceili } from '../compat/math.ts';
import type { DiceRng } from '../rules/dice.ts';
import { rollVariableCharacteristic, rollSustainedHits } from '../rules/dice.ts';
import { HitModifier, WoundModifier, nonCritHitRerollBits } from '../rules/modifiers.ts';
import * as ML from '../rules/modifier-ledger.ts';
import { collectHitContext11e, attackIgnoresCover } from '../rules/modifier-stack.ts';
import {
  getAttachedUnitToughness, calculateWoundThreshold, getCriticalWoundThreshold, getCriticalHitThreshold, getConversionThreshold,
  snapCriticalHitThreshold11e, indirectConsequencesApply, indirectHitFailBand11e, isDamagedProfileActive, stampShootingType,
} from '../rules/thresholds.ts';
import { getModelEffectiveBs, resolveBearerModel, resolveBearerUnit, getModelEffectiveSave, getModelEffectiveInvuln } from '../rules/model-stats.ts';
import { attachedUnitModels } from '../rules/attached.ts';
import { filterEligibleModelIds, countModelsInHalfRange, hasIndirectFire } from '../rules/targeting.ts';
import { modelDistancePxState } from '../rules/state-geometry.ts';
import { pxToInches } from '../geometry/bases.ts';
import { unitHas } from '../rules/unit-abilities.ts';
import {
  calculateBlastBonus, calculateBlastMinimum, countAliveModels, getMeltaValue, getRapidFireValue, getSustainedHitsValue,
  hasDevastatingWounds, hasLethalHits, hasPrecision, hasTwinLinked, isBlastWeapon, isHazardousWeapon, isLanceWeapon,
  isOneShotWeapon, isTorrentWeapon, unitHasKeyword, hasIgnoresCover,
} from '../weapons/keywords.ts';
import { markOneShotFiredDiffs } from '../weapons/catalog.ts';
import { fromWeapon } from '../weapons/ability-registry.ts';
import * as EP from '../effects/query.ts';
import * as V from '../effects/vocabulary.ts';
import { gatherIdenticalAttacks } from './gather.ts';
import { evaluateHitRoll, evaluateWoundRoll } from './sequence.ts';
import type { AttackEnv } from './env.ts';
import { applyDiffToBoard, improveAp, log, profileOf, worsenAp } from './env.ts';
import * as F from './faction.ts';
import { terrainDeps } from './terrain-deps.ts';
import { applySavesViaAllocation11e, lethalHitsAutoWound11e, precisionGroup11e } from '../damage/allocation-11e.ts';
import { getUnitFnpVs, getUnitHalfDamage } from '../damage/fnp.ts';
import { engineAutoPreference } from '../damage/casualty-preference.ts';
import { resolveHazardousCheck } from '../damage/hazardous.ts';
import { prepareSaveResolution } from './save-data.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';
import { takeAttackSpends } from './spend-queue.ts';

export type RangedPath = 'auto' | 'staged';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;
const flagsOf = (u: Dict): Dict => (isDict(get(u, 'flags', {})) ? get(u, 'flags', {}) : {});
const nameOf = (u: Dict, dflt: string): unknown => get(get(u, 'meta', {}), 'name', dflt);
const joinRolls = (rolls: number[]): string => rolls.map((r) => str(r)).join(', ');
const HIT_RR = HitModifier.REROLL_ONES | HitModifier.REROLL_FAILED | HitModifier.REROLL_NON_CRIT;

/** "the assignment has a non-null attacks_override" */
function hasOverride(a: Dict): boolean {
  return Object.hasOwn(a, 'attacks_override') && a.attacks_override !== null && a.attacks_override !== undefined;
}

// terrainDeps lives in ./terrain-deps.ts (save-data reads it too; ranged imports save-data): re-exported here.
export { terrainDeps } from './terrain-deps.ts';

/**
 * _hit_threshold_display (RulesEngine.gd:2134): the hit-roll target a player
 * reads — the majority effective per-attack BS, at least 2+, widened to the
 * unmodified fail band, with "(indirect, cover, mixed)" notes.
 */
export function hitThresholdDisplay(baseBs: number, bsPerAttack: readonly number[], coverWorsenedAttacks = 0, failBand = 1, failBandNote = 'indirect'): string {
  let shown = baseBs;
  let mixed = false;
  if (bsPerAttack.length > 0) {
    const counts = new Map<number, number>();
    for (const v of bsPerAttack) counts.set(gdIntOf(v), (counts.get(gdIntOf(v)) ?? 0) + 1);
    shown = gdIntOf(bsPerAttack[0]);
    for (const [t, c] of counts) {
      const cs = counts.get(shown) ?? 0;
      if (c > cs || (c === cs && t > shown)) shown = t;
    }
    mixed = counts.size > 1;
  }
  shown = Math.max(shown, 2);
  const notes: string[] = [];
  if (failBand > 1 && failBand + 1 > shown) {
    shown = failBand + 1;
    notes.push(failBandNote);
  }
  if (coverWorsenedAttacks > 0) notes.push('cover');
  if (mixed) notes.push('mixed');
  let s = `${shown}+`;
  if (notes.length > 0) s += ` (${notes.join(', ')})`;
  return s;
}

// ── the hit stage ────────────────────────────────────────────────────────

export interface HitStageResult {
  dice: Dict[];
  log_text: string;
  /** auto: the Grot Shields mortal wounds (applied to the board); staged keeps none here. */
  diffs: Dict[];
  no_hits: boolean;
  /** {} when the assignment never reached the dice (target / weapon / eligibility). */
  hit_context: Dict;
}

/**
 * _resolve_assignment (auto) up to the end of the hit roll, or
 * _resolve_assignment_hits (staged). Returns the hit_context the wound stage
 * reads (both paths; Godot's auto body keeps the same values in locals).
 */
// GODOT DEFECT Y4-17 (copied; fix plan .llm/defect-fix-plan.md): PRIME TARGET's free hit re-roll is never applied on the atomic SHOOT path.
// Fixed: the callers that resolve without a player's pick (the AI's atomic SHOOT, the non-staged RESOLVE_SHOOTING)
// pass `autoRerolls`, and the hit stage then applies the auto single re-roll as the auto path does.
// GODOT DEFECT B-8 (copied; fixed behind the switch here and in damage/allocation-11e.ts): the 11e attack path never reads effect_reroll_saves / effect_plus_damage; ranged never reads effect_crit_hit_on (#8).
function resolveAssignmentHitsOwned(env: AttackEnv, assignment: Dict, actorUnitId: string, board: Dict, rng: DiceRng, path: RangedPath, autoRerolls = false): HitStageResult {
  const staged = path === 'staged';
  const result: HitStageResult = { dice: [], log_text: '', diffs: [], no_hits: true, hit_context: {} };
  let modelIds = [...((get(assignment, 'model_ids', []) ?? []) as unknown[])].map((m) => m as string);
  const weaponId = str(get(assignment, 'weapon_id', ''));
  const targetUnitId = str(get(assignment, 'target_unit_id', ''));
  const units = get(board, 'units', {}) as Dict;
  const actor = get(units, actorUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  const tables = env.tables;
  const T = env.targeting;

  if (isEmpty(target)) {
    result.log_text = 'Target unit not found';
    return result;
  }
  const profile = profileOf(env, weaponId, board);
  if (isEmpty(profile)) {
    result.log_text = 'Unknown weapon: ' + weaponId;
    return result;
  }
  // SPLIT-FIRE / PER-MODEL LOS+RANGE safety net.
  if (modelIds.length > 0) {
    const filt = filterEligibleModelIds(modelIds, actorUnitId, weaponId, targetUnitId, board, T);
    if (filt.dropped.length > 0) log(env, `RulesEngine: [SPLIT-FIRE] Dropped ${filt.dropped.length} ineligible model(s) for ${weaponId} → ${targetUnitId}`);
    modelIds = filt.kept;
    if (modelIds.length === 0) {
      result.log_text = gdFormat('No eligible models in range/LoS for %s → %s', [weaponId, targetUnitId]);
      return result;
    }
  }

  const attacksRaw = str(get(profile, 'attacks_raw', str(get(profile, 'attacks', 1))));
  const ork6 = F.ork11eAbMods(env, actor, target, profile, false, board, modelIds);

  let baseAttacks = 0;
  const attacksRollLog: Dict[] = [];
  const bsPerAttack: number[] = [];
  const coverModelPerAttack: Dict[] = [];

  // DECK FRAGGERS (OA-7) / effect-granted BLAST
  let deckFraggersBlast = false;
  if (truthy(get(flagsOf(actor), 'effect_deck_fraggers', false))) {
    if (unitHasKeyword(target, 'INFANTRY')) {
      const wpType = str(get(profile, 'type', ''));
      if (wpType.toLowerCase() === 'ranged' || get(profile, 'range', 0) > 0) {
        if (!isBlastWeapon(weaponId, board, tables)) deckFraggersBlast = true;
      }
    }
  }
  if (!deckFraggersBlast && EP.hasEffectGrantBlast(actor)) {
    const wpType = str(get(profile, 'type', ''));
    if (wpType.toLowerCase() === 'ranged' || get(profile, 'range', 0) > 0) {
      if (!isBlastWeapon(weaponId, board, tables)) deckFraggersBlast = true;
    }
  }

  const fdAttack: boolean[] = [];
  /** The attacking model of each attack (null: not attributable), for the I-6 fix's per-model Conversion. */
  const atkModel: (string | null)[] = [];
  const profileBs = get(profile, 'bs', 4);
  for (const modelId of modelIds) {
    const model = resolveBearerModel(actor, modelId, board);
    const modelBs = getModelEffectiveBs(model, resolveBearerUnit(actor, modelId, board), profile);
    const attacksResult = rollVariableCharacteristic(attacksRaw, rng, diceFixes(env.ctx));
    let modelAttacks = attacksResult.value;
    // staged: `if int(ork6.attacks) > 0:` guard around the same add.
    modelAttacks += gdIntOf(get(ork6, 'attacks', 0));
    // GODOT DEFECT I-2 (copied; fixed behind the switch): the 9e Blast minimum (3 attacks vs 6+ models) at 11e (#2).
    // 11e Blast is only +1 attack per 5 target models (calculateBlastBonus below), so the fix skips the minimum.
    let effective = godotDefect(env.ctx, 'I-2') ? calculateBlastMinimum(weaponId, modelAttacks, target, board, tables) : modelAttacks;
    if (deckFraggersBlast) {
      if (countAliveModels(target) >= 6 && modelAttacks < 3) effective = Math.max(effective, 3);
    }
    if (effective > modelAttacks) modelAttacks = effective;
    baseAttacks += modelAttacks;
    for (let j = 0; j < modelAttacks; j++) {
      bsPerAttack.push(modelBs);
      coverModelPerAttack.push(model);
      fdAttack.push(F.ork11eIsFiringDeckBearer(modelId));
      atkModel.push(modelId);
    }
    if (attacksResult.rolled) attacksRollLog.push(attacksResult as unknown as Dict);
  }

  // RAPID FIRE (MA-14) and its grants
  let rapidFireValue = getRapidFireValue(weaponId, board, tables);
  const grantedRf = EP.getEffectGrantRapidFire(actor);
  if (grantedRf > rapidFireValue) rapidFireValue = grantedRf;
  const isMeleeType = str(get(profile, 'type', 'Ranged')).toLowerCase() === 'melee';
  if (rapidFireValue < 1 && !isMeleeType && (truthy(get(flagsOf(actor), 'dakkamek_rapid_fire', false)) || truthy(get(flagsOf(actor), 'effect_grant_rapid_fire_1', false)))) rapidFireValue = 1;
  if (!isMeleeType && truthy(get(flagsOf(actor), 'effect_brutal_broadside', false))) {
    const bb = str(get(profile, 'attacks', '1'));
    if (/^[+-]?[0-9]+$/.test(bb)) rapidFireValue = Math.max(rapidFireValue, gdIntOf(bb));
  }
  rapidFireValue = Math.max(rapidFireValue, gdIntOf(env.ctx.codex.sum('rapid_fire_grant', env, actor, profile)));
  const crdBonus = F.ork11eRapidFireBonus(actor, profile);
  if (crdBonus > 0) rapidFireValue += crdBonus;
  let rapidFireAttacks = 0;
  let modelsInHalfRange = 0;
  if (rapidFireValue > 0) {
    const weaponRange = Number(get(profile, 'range', 24)) + F.ork11eDetRangeBonus(env, actor, profile);
    const halfRange = env.ctx.codex.any('full_range_rapid_fire', env, actor) ? weaponRange : weaponRange / 2.0;
    for (const modelId of modelIds) {
      const rf = resolveBearerModel(actor, modelId, board);
      if (isEmpty(rf) || !truthy(get(rf, 'alive', true))) continue;
      let closest = Infinity;
      for (const tm of attachedUnitModels(targetUnitId, board)) {
        if (!truthy(get(tm, 'alive', true))) continue;
        closest = Math.min(closest, pxToInches(modelDistancePxState(rf, tm)));
      }
      if (closest <= halfRange) {
        modelsInHalfRange += 1;
        const rfBs = getModelEffectiveBs(rf, actor, profile);
        for (let j = 0; j < rapidFireValue; j++) {
          bsPerAttack.push(rfBs);
          fdAttack.push(F.ork11eIsFiringDeckBearer(modelId));
          atkModel.push(modelId);
        }
      }
    }
    rapidFireAttacks = modelsInHalfRange * rapidFireValue;
    log(env, gdFormat('RulesEngine: [MA-14] Rapid Fire %d — %d/%d assigned models in half range (+%d attacks)', [rapidFireValue, modelsInHalfRange, modelIds.length, rapidFireAttacks]));
  }

  // BLAST (PRP-013)
  let blastBonusPerModel = calculateBlastBonus(weaponId, target, board, tables);
  if (deckFraggersBlast) blastBonusPerModel += Math.trunc(countAliveModels(target) / 5);
  let blastBonusAttacks = blastBonusPerModel * modelIds.length;
  const targetModelCount = countAliveModels(target);
  const defaultBs = profileBs;
  const fdBlast = blastBonusPerModel * modelIds.filter((m) => F.ork11eIsFiringDeckBearer(m)).length;
  for (let j = 0; j < blastBonusAttacks; j++) {
    bsPerAttack.push(defaultBs);
    fdAttack.push(j < fdBlast);
    atkModel.push(blastBonusPerModel > 0 ? modelIds[Math.min(modelIds.length - 1, Math.floor(j / blastBonusPerModel))] : null);
  }

  let totalAttacks = baseAttacks + rapidFireAttacks + blastBonusAttacks;
  if (hasOverride(assignment)) {
    totalAttacks = gdIntOf(assignment.attacks_override);
    rapidFireAttacks = 0;
    blastBonusAttacks = 0;
    bsPerAttack.length = 0;
    fdAttack.length = 0;
    atkModel.length = 0;
    const allFd = modelIds.length > 0 && modelIds.every((m) => F.ork11eIsFiringDeckBearer(m));
    for (let j = 0; j < totalAttacks; j++) {
      bsPerAttack.push(defaultBs);
      fdAttack.push(allFd);
      atkModel.push(null);
    }
  }

  // MA-29 ability +A (weapon filter)
  const weaponNameForFilter = str(get(profile, 'name', weaponId));
  if (EP.hasEffectPlusAttacks(actor)) {
    const bonus = EP.getEffectPlusAttacks(actor);
    if (EP.effectAppliesToWeapon(actor, V.FLAG_PLUS_ATTACKS, weaponNameForFilter)) {
      totalAttacks += bonus * modelIds.length;
      for (const mid of modelIds) {
        const bm = resolveBearerModel(actor, mid, board);
        const bbs = getModelEffectiveBs(bm, resolveBearerUnit(actor, mid, board), profile);
        for (let j = 0; j < bonus; j++) {
          bsPerAttack.push(bbs);
          fdAttack.push(F.ork11eIsFiringDeckBearer(mid));
          atkModel.push(mid);
        }
      }
    }
  }
  // Try Dat Button! +1 A (codex)
  const tdbA = F.ork11eDetAttacksPerModel(env, actor);
  if (tdbA > 0) {
    for (const mid of modelIds) {
      const bm = resolveBearerModel(actor, mid, board);
      const bbs = getModelEffectiveBs(bm, resolveBearerUnit(actor, mid, board), profile);
      for (let j = 0; j < tdbA; j++) {
        bsPerAttack.push(bbs);
        fdAttack.push(F.ork11eIsFiringDeckBearer(mid));
        atkModel.push(mid);
      }
    }
    totalAttacks += tdbA * modelIds.length;
  }
  // Not a Shell Wasted (codex)
  const nswA = F.cus11eRangedAttacksPerModel(env, actor, board);
  if (nswA > 0) {
    for (const mid of modelIds) {
      const bm = resolveBearerModel(actor, mid, board);
      const bbs = getModelEffectiveBs(bm, resolveBearerUnit(actor, mid, board), profile);
      for (let j = 0; j < nswA; j++) {
        bsPerAttack.push(bbs);
        fdAttack.push(F.ork11eIsFiringDeckBearer(mid));
        atkModel.push(mid);
      }
    }
    totalAttacks += nswA * modelIds.length;
  }

  const isTorrent = isTorrentWeapon(weaponId, board, tables) || truthy(get(assignment, 'torrent', false)) || truthy(get(ork6, 'torrent', false));
  // PURGATION SWEEP (codex)
  const purgation = gdIntOf(env.ctx.codex.sum('bonus_attacks_per_model', env, actor, target, profile, isTorrent, false)) * modelIds.length;
  const perPurg = modelIds.length > 0 ? purgation / modelIds.length : 0;
  if (purgation > 0 && !hasOverride(assignment)) {
    totalAttacks += purgation;
    for (let j = 0; j < purgation; j++) {
      bsPerAttack.push(profileBs);
      fdAttack.push(false);
      atkModel.push(perPurg > 0 ? modelIds[Math.min(modelIds.length - 1, Math.floor(j / perPurg))] : null);
    }
  }

  const isIndirectFire = hasIndirectFire(weaponId, board, T);
  let criticalHitThreshold = getCriticalHitThreshold(weaponId, actor, target, modelIds, board, T, (l) => log(env, l));
  // GODOT DEFECT B-8 (fixed behind the switch): effect_crit_hit_on lowers the ranged critical hit threshold as melee does (melee.ts).
  if (!godotDefect(env.ctx, 'B-8')) {
    const effectCrit = EP.getEffectCritHitOn(actor);
    if (effectCrit > 0 && effectCrit < criticalHitThreshold) criticalHitThreshold = effectCrit;
  }
  let bs = profileBs;
  const isOverwatch = truthy(get(assignment, 'overwatch', false));
  if (isOverwatch) {
    bs = 7;
    for (let i = 0; i < bsPerAttack.length; i++) bsPerAttack[i] = 7;
    criticalHitThreshold = snapCriticalHitThreshold11e(criticalHitThreshold, (l) => log(env, l));
    const sentinel = gdIntOf(env.ctx.codex.sum('snap_hit_threshold', env, actor));
    if (sentinel > 0) {
      bs = sentinel;
      for (let i = 0; i < bsPerAttack.length; i++) bsPerAttack[i] = bs;
    }
  }
  // GODOT DEFECT I-6 (fixed behind the switch): Conversion is judged per attacking model (that model 12"+ away),
  // not once from the closest model. Attacks without an attacking model (attacks_override) keep the batch threshold;
  // snap shots crit on 6s only (15.09), so overwatch keeps it too.
  let critPerAttack: number[] | null = null;
  if (!isOverwatch && !godotDefect(env.ctx, 'I-6') && getConversionThreshold(weaponId, board, T) > 0) {
    const byModel = new Map<string, number>();
    const effectCrit = godotDefect(env.ctx, 'B-8') ? 0 : EP.getEffectCritHitOn(actor); // GODOT DEFECT B-8 (as above)
    critPerAttack = atkModel.map((mid) => {
      if (mid === null) return criticalHitThreshold;
      let t = byModel.get(mid);
      if (t === undefined) {
        t = getCriticalHitThreshold(weaponId, actor, target, [mid], board, T);
        if (effectCrit > 0 && effectCrit < t) t = effectCrit;
        byModel.set(mid, t);
      }
      return t;
    });
    log(env, gdFormat('RulesEngine: CONVERSION per attacking model (I-6 fixed): thresholds %s', [str(critPerAttack)]));
  }

  let coverWorsenedAttacks = 0;
  let hitThresholdDisplayText = `${str(bs)}+`;
  let hits = 0;
  let criticalHits = 0;
  let regularHits = 0;
  let hitModifiers: number = HitModifier.NONE;
  const hitLedger: Dict[] = [];
  let heavyBonusApplied = false;
  const bgntPenaltyApplied = false;
  const indirectFireApplied = false;
  let indirectConsequences = false;
  let hitRolls: number[] = [];
  const modifiedRolls: number[] = [];
  const rerollData: Dict[] = [];
  const hitEvals: Dict[] = [];
  let weaponHasLethalHits = false;
  let sustainedData: Dict = { value: 0, is_dice: false };
  let sustainedResult: Dict = { bonus_hits: 0, rolls: [] };
  let sustainedBonusHits = 0;
  let totalHitsForWounds = 0;
  let hitFailBand = 1;

  if (isTorrent) {
    hits = totalAttacks;
    regularHits = totalAttacks;
    criticalHits = 0;
    totalHitsForWounds = hits;
    weaponHasLethalHits = hasLethalHits(weaponId, board, target, tables);
    sustainedData = getSustainedHitsValue(weaponId, board, target, tables) as unknown as Dict;
    const block: Dict = { context: 'auto_hit' };
    if (staged) {
      block.target_unit_id = targetUnitId;
      block.weapon_id = weaponId;
    }
    Object.assign(block, {
      torrent_weapon: true,
      total_attacks: totalAttacks,
      successes: hits,
      message: gdFormat('Torrent: %d automatic hits', [hits]),
      variable_attacks: attacksRollLog.length > 0,
      attacks_notation: attacksRollLog.length > 0 ? attacksRaw : '',
      attacks_rolls: attacksRollLog,
      lethal_hits_weapon: weaponHasLethalHits,
      sustained_hits_weapon: gdIntOf(sustainedData.value) > 0,
      sustained_hits_note: 'N/A - no hit roll for Torrent',
      blast_weapon: isBlastWeapon(weaponId, board, tables) || deckFraggersBlast,
      blast_bonus_attacks: blastBonusAttacks,
      target_model_count: targetModelCount,
      base_attacks: baseAttacks,
      rapid_fire_bonus: rapidFireAttacks,
      rapid_fire_value: rapidFireValue,
      models_in_half_range: modelsInHalfRange,
      deck_fraggers_blast: deckFraggersBlast,
    });
    result.dice.push(block);
  } else {
    const hm = get(get(assignment, 'modifiers', {}), 'hit', null);
    if (isDict(get(assignment, 'modifiers', null)) && Object.hasOwn(assignment.modifiers, 'hit') && isDict(hm)) {
      if (truthy(get(hm, 'reroll_ones', false))) {
        hitModifiers |= HitModifier.REROLL_ONES;
        ML.note(hitLedger, 'Attack assignment', ML.KIND_HIT, ML.REROLL_ONES);
      }
      if (truthy(get(hm, 'reroll_failed', false))) {
        hitModifiers |= HitModifier.REROLL_FAILED;
        ML.note(hitLedger, 'Attack assignment', ML.KIND_HIT, ML.REROLL_FAILED);
      }
      if (truthy(get(hm, 'plus_one', false))) {
        hitModifiers |= HitModifier.PLUS_ONE;
        ML.note(hitLedger, 'Attack assignment', ML.KIND_HIT, ML.PLUS_ONE);
      }
      if (truthy(get(hm, 'minus_one', false))) {
        hitModifiers |= HitModifier.MINUS_ONE;
        ML.note(hitLedger, 'Attack assignment', ML.KIND_HIT, ML.MINUS_ONE);
      }
    }
    if (EP.hasEffectPlusOneHit(actor)) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.PLUS_ONE, 'granted by an ability or Stratagem');
    }
    if (EP.hasEffectMinusOneHit(actor)) {
      hitModifiers |= HitModifier.MINUS_ONE;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.MINUS_ONE, 'imposed by an ability or Stratagem');
    }
    const rrScope = str(get(flagsOf(actor), V.FLAG_REROLL_HITS, ''));
    if (rrScope === 'ones') {
      hitModifiers |= HitModifier.REROLL_ONES;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.REROLL_ONES, 'granted by an ability or Stratagem');
    } else if (rrScope === 'failed' || (!staged && rrScope === 'all')) {
      hitModifiers |= HitModifier.REROLL_FAILED;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.REROLL_FAILED, 'granted by an ability or Stratagem');
    } else if (staged && rrScope === 'all') {
      // staged: its own ledger text for "all"
      hitModifiers |= HitModifier.REROLL_FAILED;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.REROLL_FAILED, 're-roll all hit rolls');
    } else if (rrScope === 'non_crit') {
      hitModifiers |= nonCritHitRerollBits(actor, weaponId, board, false, T);
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.REROLL_FAILED, 're-roll hit rolls (non-critical hits too, for critical-hit weapons)');
    }
    if (isDamagedProfileActive(actor)) {
      hitModifiers |= HitModifier.MINUS_ONE;
      ML.note(hitLedger, 'Damaged profile', ML.KIND_HIT, ML.MINUS_ONE, 'attacker is on its Damaged profile');
    }
    // (10e [HEAVY], Big Guns Never Tire, Stealth, indirect -1: edition < 11, not ported)
    const indirectTargetVisible = isIndirectFire && T.hasLosToTargetUnit(actorUnitId, targetUnitId, board);
    indirectConsequences = indirectConsequencesApply(isIndirectFire, indirectTargetVisible, assignment);
    if (F.hasTankHuntersVsTarget(actor, target)) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, 'Tank Hunters', ML.KIND_HIT, ML.PLUS_ONE, 'target is a MONSTER or VEHICLE');
    }
    if (F.getWallOfDakkaHitBonus(actor, target, profile) > 0) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, 'Wall of Dakka', ML.KIND_HIT, ML.PLUS_ONE, 'target within half range');
    }
    if (truthy(get(flagsOf(actor), V.FLAG_PLUS_ONE_HIT_RANGED, false))) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, 'Ability effect', ML.KIND_HIT, ML.PLUS_ONE, "+1 to hit on ranged attacks (Targetin' Squigs / Huge Show-offs)");
    }
    if (F.getArmouredDuellistsBonus(actor, target) > 0) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, 'Armoured Duellists', ML.KIND_HIT, ML.PLUS_ONE, 'target is a MONSTER or VEHICLE');
    }
    const detHit = (): void => {
      const hp = F.ork11eDetHitPlusOne(env, actor, target, false, board);
      if (hp !== '') {
        hitModifiers |= HitModifier.PLUS_ONE;
        ML.note(hitLedger, hp, ML.KIND_HIT, ML.PLUS_ONE);
      }
      const rr = F.ork11eDetHitRerollOnes(env, actor, target, false, board);
      if (rr !== '') {
        hitModifiers |= HitModifier.REROLL_ONES;
        ML.note(hitLedger, rr, ML.KIND_HIT, ML.REROLL_ONES);
      }
    };
    if (staged) detHit(); // staged: the Ork detachment +1 / re-roll 1s sit here
    if (F.ork11eLongUncontrolledBurstsReroll(actor, target)) {
      hitModifiers |= HitModifier.REROLL_FAILED;
      ML.note(hitLedger, 'Long, Uncontrolled Bursts', ML.KIND_HIT, ML.REROLL_FAILED, 'target has FLY');
    }
    if (F.ork11eDriveByBustinActive(actor) && fdAttack.length > 0 && !fdAttack.includes(false)) {
      hitModifiers |= HitModifier.PLUS_ONE;
      ML.note(hitLedger, "Drive-by Bustin'", ML.KIND_HIT, ML.PLUS_ONE, 'weapon selected for the Firing Deck ability');
    }
    const dolScope = F.getDatsOurLootRerollScope(env, actor, target, board);
    if (dolScope === 'failed') {
      hitModifiers |= HitModifier.REROLL_FAILED;
      ML.note(hitLedger, "Dat's Our Loot!", ML.KIND_HIT, ML.REROLL_FAILED, 'target within range of an objective marker');
    } else if (dolScope === 'ones') {
      hitModifiers |= HitModifier.REROLL_ONES;
      ML.note(hitLedger, "Dat's Our Loot!", ML.KIND_HIT, ML.REROLL_ONES, 'target within range of an objective marker');
    }
    hitModifiers = F.ork11eAbHitBits(env, hitModifiers, hitLedger, ork6);
    if (staged) {
      // staged: XENOS HUNTER. GODOT DEFECT (X1, .llm/godot-defects-copied.md): the
      // auto ranged copy never applies Xenos Hunter.
      if (F.hasXenosHunterVsTarget(actor, target)) {
        hitModifiers |= HitModifier.PLUS_ONE;
        ML.note(hitLedger, 'Xenos Hunter', ML.KIND_HIT, ML.PLUS_ONE, 'target lacks IMPERIUM and CHAOS');
      }
    } else {
      detHit(); // auto: the Ork detachment +1 / re-roll 1s sit here
      // GODOT DEFECT X1: the auto copy never applies XENOS HUNTER; a game that plays it fixed applies it here,
      // as the staged copy does above.
      if (!godotDefectOn(board, 'X1') && F.hasXenosHunterVsTarget(actor, target)) {
        hitModifiers |= HitModifier.PLUS_ONE;
        ML.note(hitLedger, 'Xenos Hunter', ML.KIND_HIT, ML.PLUS_ONE, 'target lacks IMPERIUM and CHAOS');
      }
    }
    hitModifiers = F.cus11eApplyHitEffects(env, hitModifiers, hitLedger, actor, target, false, board, { model_ids: modelIds });

    // ISS-016/053 (11e) hit-side modifier stack
    if (!isOverwatch) {
      const firing: Dict[] = [];
      for (const mid of modelIds) {
        const m = resolveBearerModel(actor, mid, board);
        if (!isEmpty(m) && truthy(get(m, 'alive', true))) firing.push(m);
      }
      const terrain = terrainDeps(env, board);
      const stack = collectHitContext11e(actor, target, profile, board, { fromWeapon, unitHas, terrain, engagement: T }, { attacker_models: firing, per_attack_cover: true });
      const salvusIgnored: unknown[] = [...(env.ctx.codex.concat('salvus_filter_stack', env, actor, stack as unknown as Dict) as unknown[])];
      salvusIgnored.push(...(env.ctx.codex.concat('filter_hit_stack', env, actor, stack as unknown as Dict, false) as unknown[]));
      let bsDelta = stack.net('bs');
      const hitNetPre0 = stack.net('hit_roll');
      let hitNetPre = hitNetPre0;
      const isPsychic = isPsychicWeapon(env, weaponId, board) || truthy(get(ork6, 'ignore_hit_penalties', false));
      if (isPsychic) {
        if (bsDelta > 0) bsDelta = 0;
        if (hitNetPre < 0) hitNetPre = 0;
      }
      if (bsDelta !== 0) {
        bs += bsDelta;
        for (let i = 0; i < bsPerAttack.length; i++) bsPerAttack[i] += bsDelta;
        ML.noteStack(hitLedger, stack.sources('bs'), ML.KIND_HIT, bsDelta > 0 ? ML.WORSEN_BS : ML.IMPROVE_BS);
      }
      const salvus = env.ctx.codex.any('salvus_active', env, actor);
      if (!isPsychic && !salvus && !env.ctx.codex.any('ignores_bs_worsening', env, actor, false) &&
        !attackIgnoresCover(actor, profile, { fromWeapon }, { ignores_cover: truthy(get(ork6, 'ignores_cover', false)) })) {
        const stratCover = truthy(get(flagsOf(target), 'stratagem_cover', false)) || truthy(get(ork6, 'target_cover', false));
        const indirectCover = indirectConsequences;
        const fallback: Dict = firing.length > 0 ? firing[0] : {};
        const cache = new Map<string, boolean>();
        let covered = 0;
        for (let i = 0; i < bsPerAttack.length; i++) {
          const pm = i < coverModelPerAttack.length ? coverModelPerAttack[i] : fallback;
          const key = str(get(pm, 'id', '_'));
          if (!cache.has(key)) cache.set(key, stratCover || indirectCover || terrain.unitHasCover11e(target, pm));
          if (cache.get(key)) {
            bsPerAttack[i] += 1;
            covered += 1;
          }
        }
        coverWorsenedAttacks = covered;
      }
      const hitNet = hitNetPre;
      if (hitNet > 0) {
        hitModifiers |= HitModifier.PLUS_ONE;
        ML.noteStack(hitLedger, stack.sources('hit_roll'), ML.KIND_HIT, ML.PLUS_ONE);
        if (stack.sources('hit_roll').includes('heavy')) heavyBonusApplied = true;
      } else if (hitNet < 0) {
        hitModifiers |= HitModifier.MINUS_ONE;
        ML.noteStack(hitLedger, stack.sources('hit_roll'), ML.KIND_HIT, ML.MINUS_ONE);
      }
      if (salvus) {
        ML.note(hitLedger, "Salvus (Ka'tah)", ML.KIND_HIT, ML.IGNORED,
          gdFormat('BS worsening (incl. benefit of cover) and hit-roll penalties ignored%s', [salvusIgnored.length > 0 ? ': ' + salvusIgnored.map((x) => str(x)).join(', ') : '']));
      }
    }
    if (env.ctx.codex.any('salvus_active', env, actor) && hitModifiers & HitModifier.MINUS_ONE) {
      hitModifiers &= ~HitModifier.MINUS_ONE;
      ML.note(hitLedger, "Salvus (Ka'tah)", ML.KIND_HIT, ML.IGNORED, 'hit-roll penalties ignored');
      ML.markIgnored(hitLedger, ML.KIND_HIT, [ML.MINUS_ONE]);
    }
    // _cus11e_codex().apply_hit_bits(…, board, ledger) then _sm11e_codex().apply_hit_bits (RulesEngine.gd:2822-2824).
    hitModifiers = gdIntOf(env.ctx.codex.foldOf('apply_hit_bits', ['CustodesCodex11e', 'SMCodex11e'], env, hitModifiers, actor, target, false, hitLedger, board));

    hitRolls = rng.rollD6(totalAttacks);
    hitFailBand = 1;
    if (indirectConsequences) {
      hitFailBand = indirectHitFailBand11e(actorUnitId, targetUnitId, board, T);
      if (hitModifiers & HIT_RR) hitModifiers &= ~HIT_RR;
    }
    if (isOverwatch && hitModifiers & HIT_RR) hitModifiers &= ~HIT_RR;
    if (isOverwatch && gdIntOf(env.ctx.codex.sum('snap_hit_threshold', env, actor)) > 0 && hitModifiers & (HitModifier.PLUS_ONE | HitModifier.MINUS_ONE)) {
      hitModifiers &= ~(HitModifier.PLUS_ONE | HitModifier.MINUS_ONE);
    }
    const fdMixed = F.ork11eDriveByBustinActive(actor) && fdAttack.includes(true) && fdAttack.includes(false);
    if (fdMixed) ML.note(hitLedger, "Drive-by Bustin'", ML.KIND_HIT, ML.PLUS_ONE, "Firing Deck weapons' attacks only");
    hitFailBand = F.ork11eRangedHitFailBand(target, hitFailBand);
    for (let i = 0; i < hitRolls.length; i++) {
      const roll = hitRolls[i];
      const attackBs = i < bsPerAttack.length ? bsPerAttack[i] : bs;
      let mods = hitModifiers;
      if (fdMixed && i < fdAttack.length && fdAttack[i]) mods |= HitModifier.PLUS_ONE;
      const attackCrit = critPerAttack !== null && i < critPerAttack.length ? critPerAttack[i] : criticalHitThreshold;
      let ev: Dict = evaluateHitRoll(roll, attackBs, mods, attackCrit, rng, hitFailBand) as unknown as Dict;
      if (!staged || autoRerolls) {
        // auto: PRIME TARGET (CustodesCodex11e.auto_single_reroll_hit); staged only with autoRerolls (Y4-17 fixed)
        ev = (env.ctx.codex.first('auto_single_reroll_hit', env, ev, roll, actor, attackBs, mods, attackCrit, rng, hitFailBand, indirectConsequences) as Dict | undefined) ?? ev;
      }
      // GODOT DEFECT SNAP-CRIT (fixed behind the switch): the unmodified 6s that hit in snap shooting "are not critical
      // hits" (15.09), so no [LETHAL HITS], [SUSTAINED HITS] or other critical-hit rule comes of them.
      const noSnapCrit = isOverwatch && !godotDefect(env.ctx, 'SNAP-CRIT');
      if (noSnapCrit && ev.is_crit) ev = { ...ev, is_crit: false };
      modifiedRolls.push(ev.final_roll);
      hitEvals.push({ raw: roll, final: ev.final_roll, is_hit: ev.is_hit, is_crit: ev.is_crit, rerolled: ev.rerolled, reroll_from: ev.reroll_from, reroll_to: ev.reroll_to });
      if (ev.rerolled) rerollData.push({ original: ev.reroll_from, rerolled_to: ev.reroll_to });
      if (ev.is_hit) {
        hits += 1;
        if (ev.is_crit) criticalHits += 1;
        else regularHits += 1;
      }
    }
    if (!indirectConsequences && !isOverwatch) {
      const mh = F.cus11eMagnaRerollHit(env, actor, hitEvals, modifiedRolls, rerollData, bsPerAttack, bs, hitModifiers, criticalHitThreshold, rng, hitFailBand, hitLedger);
      hits += mh.hit;
      criticalHits += mh.crit;
      regularHits += mh.hit - mh.crit;
      const sh = F.sm11eRerollOneHit(env, actor, false, hitEvals, modifiedRolls, rerollData, bsPerAttack, bs, hitModifiers, criticalHitThreshold, rng, hitFailBand, hitLedger);
      hits += sh.hit;
      criticalHits += sh.crit;
      regularHits += sh.hit - sh.crit;
    }
    if (F.hasDakkastorm(actor) && regularHits > 0 && !(isOverwatch && !godotDefect(env.ctx, 'SNAP-CRIT'))) { // GODOT DEFECT SNAP-CRIT (as above)
      criticalHits += regularHits;
      regularHits = 0;
    }
    weaponHasLethalHits = hasLethalHits(weaponId, board, target, tables);
    if (!weaponHasLethalHits && EP.hasEffectLethalHits(actor)) weaponHasLethalHits = true;
    if (!weaponHasLethalHits && truthy(get(flagsOf(actor), 'effect_lethal_hits_ranged', false))) weaponHasLethalHits = true;
    if (!weaponHasLethalHits && truthy(get(flagsOf(actor), 'effect_try_dat_lethal_ranged', false))) weaponHasLethalHits = true;
    if (!weaponHasLethalHits && truthy(get(ork6, 'lethal', false))) weaponHasLethalHits = true;
    sustainedData = getSustainedHitsValue(weaponId, board, target, tables) as unknown as Dict;
    if (gdIntOf(sustainedData.value) === 0 && F.checkHereBeLootSustainedHits(actor, target, board)) sustainedData = { value: 1, is_dice: false };
    const kos = F.getDakkastormSustainedValue(actor, target);
    if (kos > gdIntOf(sustainedData.value)) sustainedData = { value: kos, is_dice: false };
    const tg = F.targetinGizmosSustained(env, actor);
    if (tg > gdIntOf(sustainedData.value)) sustainedData = { value: tg, is_dice: false };
    if (gdIntOf(sustainedData.value) === 0 && F.unitHasMoreDakkaWaaaghSustained(env, actor)) sustainedData = { value: 1, is_dice: false };
    if (gdIntOf(sustainedData.value) === 0 && truthy(get(flagsOf(actor), 'effect_try_dat_sustained_ranged', false))) sustainedData = { value: 1, is_dice: false };
    const o11 = F.ork11eRangedSustainedHits(actor);
    if (gdIntOf(sustainedData.value) === 0 && o11 > 0) sustainedData = { value: o11, is_dice: false };
    if (gdIntOf(sustainedData.value) === 0 && gdIntOf(get(ork6, 'sustained', 0)) > 0) sustainedData = { value: gdIntOf(get(ork6, 'sustained', 0)), is_dice: false };
    const smg = smAttackGrants(env, actor, target, false);
    if (!weaponHasLethalHits && str(smg.lethal) !== '') weaponHasLethalHits = true;
    if (gdIntOf(sustainedData.value) === 0 && gdIntOf(smg.sustained) > 0) sustainedData = { value: gdIntOf(smg.sustained), is_dice: false };

    sustainedResult = rollSustainedHits(criticalHits, sustainedData as any, rng) as unknown as Dict;
    sustainedBonusHits = gdIntOf(sustainedResult.bonus_hits);
    totalHitsForWounds = hits + sustainedBonusHits;
    const orbHits = env.ctx.codex.each('note_ranged_hits', env, actor, weaponId, targetUnitId, hits);
    // GODOT DEFECT Z3-2 (fixed): the Auriferous Orb ledger comes back as diffs; this site applies them (faithful: the hook wrote them)
    if (!godotDefect(env.ctx, 'Z3-2')) F.applyLedgerDiffs(env, orbHits);
    hitThresholdDisplayText = hitThresholdDisplay(bs, bsPerAttack, coverWorsenedAttacks, hitFailBand, indirectConsequences ? 'indirect' : gdFormat('fails on 1-%d', [hitFailBand]));
    const block: Dict = { context: 'to_hit' };
    if (staged) {
      block.target_unit_id = targetUnitId;
      block.weapon_id = weaponId;
    }
    Object.assign(block, {
      threshold: hitThresholdDisplayText,
      rolls_raw: hitRolls,
      rolls_modified: modifiedRolls,
      rerolls: rerollData,
      modifiers_applied: hitModifiers,
      modifier_ledger: hitLedger,
      heavy_bonus_applied: heavyBonusApplied,
      bgnt_penalty_applied: bgntPenaltyApplied,
      indirect_fire_applied: indirectFireApplied,
      rapid_fire_bonus: rapidFireAttacks,
      rapid_fire_value: rapidFireValue,
      models_in_half_range: modelsInHalfRange,
      base_attacks: baseAttacks,
      successes: hits,
      critical_hits: criticalHits,
      regular_hits: regularHits,
      lethal_hits_weapon: weaponHasLethalHits,
      conversion_active: criticalHitThreshold < 6,
      critical_hit_threshold: criticalHitThreshold,
      sustained_hits_weapon: gdIntOf(sustainedData.value) > 0,
      sustained_hits_value: sustainedData.value,
      sustained_hits_is_dice: sustainedData.is_dice,
      sustained_bonus_hits: sustainedBonusHits,
      sustained_rolls: sustainedResult.rolls,
      total_hits_for_wounds: totalHitsForWounds,
      variable_attacks: attacksRollLog.length > 0,
      attacks_notation: attacksRollLog.length > 0 ? attacksRaw : '',
      attacks_rolls: attacksRollLog,
      blast_weapon: isBlastWeapon(weaponId, board, tables) || deckFraggersBlast,
      blast_bonus_attacks: blastBonusAttacks,
      target_model_count: targetModelCount,
      deck_fraggers_blast: deckFraggersBlast,
      dakkastorm_active: F.hasDakkastorm(actor),
    });
    if (hitFailBand > 1) block.hit_fail_band = hitFailBand;
    result.dice.push(block);
  }

  result.hit_context = {
    assignment,
    actor_unit_id: actorUnitId,
    weapon_id: weaponId,
    weapon_profile: profile,
    actor_unit: actor,
    target_unit: target,
    target_unit_id: targetUnitId,
    model_ids: modelIds,
    hits,
    critical_hits: criticalHits,
    regular_hits: regularHits,
    sustained_bonus_hits: sustainedBonusHits,
    total_hits_for_wounds: totalHitsForWounds,
    weapon_has_lethal_hits: weaponHasLethalHits,
    is_torrent: isTorrent,
    no_hit_rerolls: indirectConsequences || isOverwatch,
    hit_rolls: hitRolls,
    modified_rolls: modifiedRolls,
    hit_evals: hitEvals,
    reroll_data: rerollData,
    bs,
    bs_per_attack: bsPerAttack,
    ...(critPerAttack !== null ? { critical_hit_threshold_per_attack: critPerAttack } : {}),
    hit_threshold_display: hitThresholdDisplayText,
    total_attacks: totalAttacks,
    heavy_bonus_applied: heavyBonusApplied,
    bgnt_penalty_applied: bgntPenaltyApplied,
    indirect_fire_applied: indirectFireApplied,
    models_in_half_range: modelsInHalfRange,
    rapid_fire_value: rapidFireValue,
    hit_modifiers: hitModifiers,
    modifier_ledger: hitLedger,
    critical_hit_threshold: criticalHitThreshold,
    hit_fail_band: hitFailBand,
    sustained_data: sustainedData,
    ork11e_fd_plus_one: F.ork11eDriveByBustinActive(actor) && fdAttack.includes(true) && fdAttack.includes(false) ? fdAttack : [],
    ork11e_ab: ork6,
  };

  if (hits === 0 && sustainedBonusHits === 0) {
    let missLog = gdFormat('%s → %s with %s - No hits', [nameOf(actor, actorUnitId), nameOf(target, targetUnitId), get(profile, 'name', weaponId)]);
    if (hitRolls.length > 0) missLog += gdFormat(' [%s] vs %s', [joinRolls(hitRolls), hitThresholdDisplayText]);
    result.log_text = missLog;
    result.no_hits = true;
    return result;
  }
  result.no_hits = false;
  return result;
}

/** is_psychic_weapon / _profile_is_psychic */
export function profileIsPsychic(profile: Dict): boolean {
  if (str(get(profile, 'special_rules', '')).toLowerCase().includes('psychic')) return true;
  for (const kw of (get(profile, 'keywords', []) ?? []) as unknown[]) if (str(kw).toUpperCase() === 'PSYCHIC') return true;
  return false;
}

export function isPsychicWeapon(env: AttackEnv, weaponId: string, board: Dict): boolean {
  const p = profileOf(env, weaponId, board);
  if (isEmpty(p)) return false;
  return profileIsPsychic(p);
}

/** SMCodex11e.attack_grants (codex-free {lethal:"", sustained:0, strength:0, sources:[]}). */
export function smAttackGrants(env: AttackEnv, actor: Dict, target: Dict, isMelee: boolean): Dict {
  return (env.ctx.codex.first('attack_grants', env, actor, target, isMelee) as Dict | undefined) ?? { lethal: '', sustained: 0, strength: 0, sources: [] };
}

/** OrkEnhancements11e.anti_threshold: 6 when no implementation is registered (hook neutral 6). */
export function ork11eAntiThreshold(env: AttackEnv, ork6: Dict, target: Dict): number {
  return gdIntOf(env.ctx.codex.first('anti_threshold', env, ork6, target) ?? 6);
}

// ── the wound stage ──────────────────────────────────────────────────────

export interface WoundStageResult {
  dice: Dict[];
  log_text: string;
  diffs: Dict[];
  no_wounds: boolean;
  /** true when Grot Shields ended every hit (auto returns before the wound roll). */
  ended: boolean;
  grot_shields_diffs: Dict[];
  wounds_caused: number;
  critical_wound_count: number;
  regular_wound_count: number;
  auto_wounds: number;
  wound_rolls: number[];
  wound_threshold: number;
  wound_modifier_net: number;
  wound_reroll_data: Dict[];
  weapon_has_devastating_wounds: boolean;
  wound_context: Dict;
  /** hit tallies after Grot Shields */
  hits: number;
  critical_hits: number;
  sustained_bonus_hits: number;
  total_hits_for_wounds: number;
}

/**
 * The wound roll of one ranged batch: _resolve_assignment (auto, from the
 * Grot Shields interception to the wound dice block) or _resolve_assignment_wounds
 * (staged). auto applies the Grot Shields diffs to the board and returns them;
 * staged returns them as grot_shields_diffs for ShootingPhase.
 */
function resolveAssignmentWoundsOwned(env: AttackEnv, hc: Dict, board: Dict, rng: DiceRng, path: RangedPath, autoRerolls = false): WoundStageResult {
  const staged = path === 'staged';
  const tables = env.tables;
  const T = env.targeting;
  const assignment = hc.assignment as Dict;
  const actorUnitId = str(hc.actor_unit_id);
  const weaponId = str(hc.weapon_id);
  const profile = hc.weapon_profile as Dict;
  const actor = hc.actor_unit as Dict;
  const target = hc.target_unit as Dict;
  const targetUnitId = str(hc.target_unit_id);
  const modelIds = hc.model_ids as string[];
  let hits = gdIntOf(hc.hits);
  let criticalHits = gdIntOf(hc.critical_hits);
  let regularHits = gdIntOf(hc.regular_hits);
  let sustainedBonusHits = gdIntOf(hc.sustained_bonus_hits);
  let totalHitsForWounds = gdIntOf(hc.total_hits_for_wounds);
  const weaponHasLethalHits = truthy(hc.weapon_has_lethal_hits);
  const isTorrent = truthy(hc.is_torrent);
  const hitRolls = hc.hit_rolls as number[];
  const totalAttacks = gdIntOf(hc.total_attacks);
  const hitThresholdText = str(get(hc, 'hit_threshold_display', `${str(hc.bs)}+`));
  const sustainedData = hc.sustained_data as Dict;
  const out: WoundStageResult = {
    dice: [], log_text: '', diffs: [], no_wounds: false, ended: false, grot_shields_diffs: [], wounds_caused: 0, critical_wound_count: 0,
    regular_wound_count: 0, auto_wounds: 0, wound_rolls: [], wound_threshold: 4, wound_modifier_net: 0, wound_reroll_data: [],
    weapon_has_devastating_wounds: false, wound_context: {}, hits, critical_hits: criticalHits, sustained_bonus_hits: sustainedBonusHits, total_hits_for_wounds: totalHitsForWounds,
  };

  const gs = F.ork11eGrotShieldsIntercept(env, actorUnitId, target, criticalHits, regularHits, sustainedBonusHits, sustainedData, isTorrent, board, rng);
  if (gs.active && gs.intercepted > 0) {
    criticalHits = gs.critical_hits;
    regularHits = gs.regular_hits;
    sustainedBonusHits = gs.sustained_bonus_hits;
    hits = criticalHits + regularHits;
    totalHitsForWounds = hits + sustainedBonusHits;
    if (staged) out.grot_shields_diffs = gs.diffs;
    else {
      out.diffs.push(...gs.diffs);
      for (const d of gs.diffs) applyDiffToBoard(board, d);
    }
    out.dice.push({ context: 'grot_shields', message: gs.log_text, intercepted: gs.intercepted, gretchin_unit_id: gs.gretchin_unit_id, target_unit_id: targetUnitId });
    if (!staged && totalHitsForWounds <= 0) {
      out.log_text = gs.log_text;
      out.ended = true;
      Object.assign(out, { hits, critical_hits: criticalHits, sustained_bonus_hits: sustainedBonusHits, total_hits_for_wounds: totalHitsForWounds });
      return out;
    }
  }
  Object.assign(out, { hits, critical_hits: criticalHits, sustained_bonus_hits: sustainedBonusHits, total_hits_for_wounds: totalHitsForWounds });

  let ork6 = (hc.ork11e_ab ?? {}) as Dict;
  if (staged && isEmpty(ork6)) ork6 = F.ork11eAbMods(env, actor, target, profile, false, board, modelIds);

  let strength = gdIntOf(get(profile, 'strength', 4));
  if (gdIntOf(get(ork6, 'strength', 0)) !== 0) strength += gdIntOf(get(ork6, 'strength', 0));
  if (truthy(get(flagsOf(target), 'mobile_dakkastorm_marked', false)) && gdIntOf(get(actor, 'owner', 0)) !== gdIntOf(get(target, 'owner', -1)) &&
    (unitHasKeyword(actor, 'SPEED FREEKS') || unitHasKeyword(actor, 'TRUKK'))) strength += 2;
  strength += gdIntOf(env.ctx.codex.sum('ranged_strength_bonus', env, actor, target, board));
  strength += gdIntOf(smAttackGrants(env, actor, target, false).strength);
  strength += F.ork11eDetStrengthBonus(env, actor, weaponId, board);
  let toughness = getAttachedUnitToughness(target, board, (l) => log(env, l));
  const dga = F.getDedGlowyAmmoToughnessPenalty(env, target, board);
  if (dga > 0) toughness = Math.max(1, toughness - dga);
  toughness = F.ork11eDetToughness(env, actor, target, toughness);
  const woundThreshold = calculateWoundThreshold(strength, toughness);

  let dev = hasDevastatingWounds(weaponId, board, target, tables);
  if (!dev && truthy(get(flagsOf(actor), V.FLAG_DEVASTATING_WOUNDS, false))) dev = true;
  if (!dev && truthy(get(ork6, 'devastating', false))) dev = true;
  if (dev && str(get(assignment, 'devastating_wounds_choice', '')) === 'normal') dev = false;

  let critWoundThreshold = getCriticalWoundThreshold(weaponId, target, board, T);
  critWoundThreshold = Math.min(critWoundThreshold, ork11eAntiThreshold(env, ork6, target));
  if (truthy(get(flagsOf(actor), 'effect_rolling_loot_heap', false)) && unitHasKeyword(target, 'VEHICLE')) critWoundThreshold = Math.min(critWoundThreshold, 4);
  if (truthy(get(flagsOf(actor), 'effect_speshul_ammo', false))) {
    const saTorrent = str(get(profileOf(env, weaponId, board), 'special_rules', '')).toLowerCase().includes('torrent');
    if (!saTorrent && (unitHasKeyword(target, 'MONSTER') || unitHasKeyword(target, 'VEHICLE'))) critWoundThreshold = Math.min(critWoundThreshold, 4);
  }
  const antiActive = critWoundThreshold < 6;
  const twinLinked = hasTwinLinked(weaponId, board, target, tables) || truthy(get(assignment, 'twin_linked', false));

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
  if (twinLinked) {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, '[TWIN-LINKED]', ML.KIND_WOUND, ML.REROLL_FAILED);
  }
  if (EP.hasEffectPlusOneWound(actor)) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.PLUS_ONE, 'granted by an ability or Stratagem');
  }
  if (EP.hasEffectMinusOneWound(actor)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.MINUS_ONE, 'imposed by an ability or Stratagem');
  }
  if (EP.hasEffectMinusOneWoundDefense(target, env)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, "'Ard as Nails", ML.KIND_WOUND, ML.MINUS_ONE, "defender's ability");
  }
  const rws = str(get(flagsOf(actor), V.FLAG_REROLL_WOUNDS, ''));
  if (rws === 'ones') {
    wm |= WoundModifier.REROLL_ONES;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.REROLL_ONES, 'granted by an ability or Stratagem');
  } else if (rws === 'failed' || (!staged && rws === 'all')) {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.REROLL_FAILED, 'granted by an ability or Stratagem');
  } else if (staged && rws === 'all') {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, 'Ability effect', ML.KIND_WOUND, ML.REROLL_FAILED, 're-roll all wound rolls');
  }
  if (isLanceWeapon(weaponId, board, tables) || EP.hasEffectLance(actor)) {
    if (truthy(get(flagsOf(actor), 'charged_this_turn', false))) {
      wm |= WoundModifier.PLUS_ONE;
      ML.note(wl, '[LANCE]', ML.KIND_WOUND, ML.PLUS_ONE, 'unit charged this turn');
    }
  }
  if (F.hasTankHuntersVsTarget(actor, target)) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Tank Hunters', ML.KIND_WOUND, ML.PLUS_ONE, 'target is a MONSTER or VEHICLE');
  }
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
  if (F.ork11eRangedWoundPenalty(target, strength, toughness)) {
    wm |= WoundModifier.MINUS_ONE;
    ML.note(wl, 'Hulking Brutes', ML.KIND_WOUND, ML.MINUS_ONE, 'Codex: Orks stratagem on the target');
  }
  if (F.getBiggerShellsWoundBonus(actor, target) > 0) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Bigger Shells for Bigger Gitz', ML.KIND_WOUND, ML.PLUS_ONE);
  }
  if (F.getArmouredDuellistsBonus(actor, target) > 0) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Armoured Duellists', ML.KIND_WOUND, ML.PLUS_ONE, 'target is a MONSTER or VEHICLE');
  }
  const pyro = F.getPyromaniaksRerollScope(env, actor, target, weaponId, board, tables);
  if (pyro === 'failed') {
    wm |= WoundModifier.REROLL_FAILED;
    ML.note(wl, 'Pyromaniaks', ML.KIND_WOUND, ML.REROLL_FAILED, 'target within range of an objective marker');
  } else if (pyro === 'ones') {
    wm |= WoundModifier.REROLL_ONES;
    ML.note(wl, 'Pyromaniaks', ML.KIND_WOUND, ML.REROLL_ONES, 'target within range of an objective marker');
  }
  // auto: the filtered model_ids; staged: the assignment's model_ids.
  const cusIds = staged ? ((get(assignment, 'model_ids', []) ?? []) as unknown[]) : modelIds;
  wm = F.cus11eApplyWoundEffects(env, wm, wl, actor, target, false, strength, toughness, board, { model_ids: cusIds });
  // _sw11e_codex().apply_wound_bits then _sm11e_codex().apply_wound_bits (RulesEngine.gd:3328-3330; not Custodes).
  wm = gdIntOf(env.ctx.codex.foldOf('apply_wound_bits', ['SWCodex11e', 'SMCodex11e'], env, wm, actor, target, false, wl));
  if (F.ork11eKustomDakkaWoundBonus(actor, target) > 0) {
    wm |= WoundModifier.PLUS_ONE;
    ML.note(wl, 'Kustom Dakka', ML.KIND_WOUND, ML.PLUS_ONE, 'target is not a MONSTER or VEHICLE');
  }
  if (env.ctx.codex.any('salvus_active', env, actor) && wm & WoundModifier.MINUS_ONE) {
    wm &= ~WoundModifier.MINUS_ONE;
    ML.note(wl, "Salvus (Ka'tah)", ML.KIND_WOUND, ML.IGNORED, 'wound-roll penalties ignored');
    ML.markIgnored(wl, ML.KIND_WOUND, [ML.MINUS_ONE]);
  }
  wm = F.sw11eIgnoreWoundPenalties(env, wm, wl, ork6);
  let net = 0;
  if (wm & WoundModifier.PLUS_ONE) net += 1;
  if (wm & WoundModifier.MINUS_ONE) net -= 1;
  net = Math.max(-1, Math.min(1, net));

  let autoWounds = 0;
  let woundsFromRolls = 0;
  let woundRolls: number[] = [];
  let critCount = 0;
  let regCount = 0;
  const wrr: Dict[] = [];
  const woundEvals: Dict[] = [];
  const evalOne = (roll: number): void => {
    // GODOT DEFECT I-1 (fixed behind the switch): REROLL_FAILED judged on the modified wound roll.
    let ev: Dict = evaluateWoundRoll(roll, wm, woundThreshold, critWoundThreshold, rng, !godotDefect(env.ctx, 'I-1')) as unknown as Dict;
    // Y4-17 fixed: the auto single wound re-roll also applies on a staged call that no player picks for (autoRerolls).
    if (!staged || autoRerolls) ev = (env.ctx.codex.first('auto_single_reroll_wound', env, ev, roll, actor, wm, woundThreshold, critWoundThreshold, rng) as Dict | undefined) ?? ev;
    woundEvals.push({ raw: roll, is_wound: ev.is_wound, is_crit: ev.is_crit, auto_fail: ev.auto_fail, rerolled: ev.rerolled, reroll_from: ev.reroll_from, reroll_to: ev.reroll_to });
    if (ev.rerolled) wrr.push({ original: ev.reroll_from, rerolled_to: ev.reroll_to });
    if (ev.auto_fail) return;
    if (ev.is_wound) {
      woundsFromRolls += 1;
      if (dev && ev.is_crit) critCount += 1;
      else regCount += 1;
    }
  };
  if (weaponHasLethalHits && !isTorrent && lethalHitsAutoWound11e(weaponId, board, assignment, tables)) {
    autoWounds = criticalHits;
    const toRoll = regularHits + sustainedBonusHits;
    if (toRoll > 0) {
      woundRolls = rng.rollD6(toRoll);
      for (const r of woundRolls) evalOne(r);
    }
    regCount += autoWounds;
  } else {
    woundRolls = rng.rollD6(totalHitsForWounds);
    for (const r of woundRolls) evalOne(r);
  }
  const mw = F.cus11eMagnaRerollWound(env, actor, woundEvals, woundRolls, wrr, wm, woundThreshold, critWoundThreshold, rng, wl);
  if (mw.wound > 0) {
    woundsFromRolls += 1;
    if (dev && mw.crit > 0) critCount += 1;
    else regCount += 1;
  }
  const sw = F.sm11eRerollOneWound(env, actor, false, woundEvals, woundRolls, wrr, wm, woundThreshold, critWoundThreshold, rng, wl);
  if (sw.wound > 0) {
    woundsFromRolls += 1;
    if (dev && sw.crit > 0) critCount += 1;
    else regCount += 1;
  }
  const woundsCaused = autoWounds + woundsFromRolls;
  out.dice.push({
    context: 'to_wound',
    threshold: `${str(woundThreshold)}+`,
    rolls_raw: woundRolls,
    successes: woundsCaused,
    lethal_hits_auto_wounds: autoWounds,
    wounds_from_rolls: woundsFromRolls,
    lethal_hits_weapon: weaponHasLethalHits,
    sustained_bonus_hits_rolled: sustainedBonusHits,
    devastating_wounds_weapon: dev,
    critical_wounds: critCount,
    regular_wounds: regCount,
    anti_keyword_active: antiActive,
    critical_wound_threshold: critWoundThreshold,
    twin_linked_weapon: twinLinked,
    wound_rerolls: wrr,
    wound_modifier_net: net,
    modifier_ledger: wl,
    wound_modifiers_applied: wm,
  });
  Object.assign(out, {
    wounds_caused: woundsCaused, critical_wound_count: critCount, regular_wound_count: regCount, auto_wounds: autoWounds,
    wound_rolls: woundRolls, wound_threshold: woundThreshold, wound_modifier_net: net, wound_reroll_data: wrr, weapon_has_devastating_wounds: dev,
  });
  out.wound_context = {
    weapon_id: weaponId,
    weapon_profile: profile,
    actor_unit_id: actorUnitId,
    target_unit_id: targetUnitId,
    wound_rolls: woundRolls,
    wound_evals: woundEvals,
    wound_threshold: woundThreshold,
    wound_modifiers: wm,
    modifier_ledger: wl,
    critical_wound_threshold: critWoundThreshold,
    weapon_has_devastating_wounds: dev,
    weapon_has_precision: false, // set by the staged tail (prepare_save_resolution data)
    auto_wounds: autoWounds,
    critical_hits: criticalHits,
    melta_data: {},
  };

  if (woundsCaused === 0) {
    let nw = gdFormat('%s → %s with %s', [nameOf(actor, actorUnitId), nameOf(target, targetUnitId), get(profile, 'name', weaponId)]);
    if (isTorrent) nw += gdFormat(' - Torrent: %d auto-hits', [hits]);
    else if (hitRolls.length > 0) nw += gdFormat(' - Hit: %d/%d [%s] vs %s', [hits, totalAttacks, joinRolls(hitRolls), hitThresholdText]);
    else nw += gdFormat(' - %d hits', [hits]);
    if (sustainedBonusHits > 0) nw += gdFormat(' (+%d sustained)', [sustainedBonusHits]);
    if (woundRolls.length > 0) nw += gdFormat(' - Wound: 0/%d [%s] vs %s+', [totalHitsForWounds, joinRolls(woundRolls), str(woundThreshold)]);
    else nw += ' - no wounds';
    out.log_text = nw;
    out.no_wounds = true;
  }
  return out;
}

// ── the AP chain (auto copy; prepare_save_resolution keeps its own order) ──

/** The ranged AP modifier chain of _resolve_assignment (RulesEngine.gd:5584-5615). */
export function rangedApAuto(env: AttackEnv, profile: Dict, actor: Dict, target: Dict, ork6: Dict, board: Dict): number {
  let ap = gdIntOf(get(profile, 'ap', 0));
  if (gdIntOf(get(ork6, 'ap', 0)) > 0) ap = improveAp(ap, gdIntOf(get(ork6, 'ap', 0)));
  const imp = EP.getEffectImproveApScoped(actor, 'ranged');
  if (imp > 0) ap = improveAp(ap, imp);
  const ss = F.getSpeshulShellsApBonus(actor, target);
  if (ss > 0) ap = improveAp(ap, ss);
  const prey = F.getPreyApBonus(env, actor, target);
  if (prey > 0) ap = improveAp(ap, prey);
  if (truthy(get(flagsOf(actor), 'effect_try_dat_ap2', false))) ap = improveAp(ap, 2);
  const glow = F.ork11eGlowinDakkaApBonus(actor, target, board);
  if (glow > 0) ap = improveAp(ap, glow);
  // _cus11e_codex().modify_ap then _sm11e_codex().modify_ap: one fold hook.
  ap = gdIntOf(env.ctx.codex.fold('modify_ap', env, ap, actor, target));
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0 && ap !== 0) ap = worsenAp(ap, worsen);
  return ap;
}

// ── the auto save / damage tail and log ──────────────────────────────────

/** _resolve_assignment (auto): one weapon assignment, hit roll to damage. */
function resolveAssignmentOwned(env: AttackEnv, assignment: Dict, actorUnitId: string, board: Dict, rng: DiceRng): { diffs: Dict[]; dice: Dict[]; log_text: string } {
  const result = { diffs: [] as Dict[], dice: [] as Dict[], log_text: '' };
  const h = resolveAssignmentHits(env, assignment, actorUnitId, board, rng, 'auto');
  result.dice.push(...h.dice);
  result.log_text = h.log_text;
  if (isEmpty(h.hit_context) || h.no_hits) return result;
  const hc = h.hit_context;
  const w = resolveAssignmentWounds(env, hc, board, rng, 'auto');
  result.diffs.push(...w.diffs);
  result.dice.push(...w.dice);
  if (w.ended || w.no_wounds) {
    result.log_text = w.log_text;
    return result;
  }
  const units = get(board, 'units', {}) as Dict;
  const weaponId = str(hc.weapon_id);
  const profile = hc.weapon_profile as Dict;
  const actor = hc.actor_unit as Dict;
  const target = hc.target_unit as Dict;
  const targetUnitId = str(hc.target_unit_id);
  const modelIds = hc.model_ids as string[];
  const ork6 = hc.ork11e_ab as Dict;
  const woundsCaused = w.wounds_caused;
  const dev = w.weapon_has_devastating_wounds;
  const criticalHits = w.critical_hits;
  const ap = rangedApAuto(env, profile, actor, target, ork6, board);
  let damageRaw = str(get(profile, 'damage_raw', str(get(profile, 'damage', 1))));
  damageRaw = F.cus11eDamageRawPlus(damageRaw, gdIntOf(env.ctx.codex.sum('ranged_damage_bonus', env, actor, profile)));
  let casualties = 0;
  let damageApplied = 0;
  const damageRollLog: Dict[] = [];
  const meltaValue = getMeltaValue(weaponId, board, env.tables);
  let meltaWounds = 0;
  if (meltaValue > 0) {
    const inHalf = gdIntOf(hc.rapid_fire_value) > 0 ? gdIntOf(hc.models_in_half_range) : countModelsInHalfRange(actor, target, weaponId, modelIds, board, env.targeting);
    if (inHalf > 0) meltaWounds = inHalf >= modelIds.length ? woundsCaused : ceili((woundsCaused * inHalf) / modelIds.length);
  }
  const isPsychic = isPsychicWeapon(env, weaponId, board);
  const fnpValue = getUnitFnpVs(target, isPsychic, false, env);
  const halfDamage = getUnitHalfDamage(target);
  const precision = hasPrecision(weaponId, board, env.tables) || truthy(get(ork6, 'precision', false));
  const actorNow = get(units, str(hc.actor_unit_id), {}) as Dict;
  const alloc = applySavesViaAllocation11e(env, result as any, target, targetUnitId, dev ? w.regular_wound_count : woundsCaused, dev ? w.critical_wound_count : 0, ap, damageRaw, rng, {
    actor_unit: actorNow,
    melta_value: meltaValue,
    melta_wounds: meltaWounds,
    half_damage: halfDamage,
    fnp_value: fnpValue,
    is_psychic: isPsychic,
    precision_group: precisionGroup11e(env, precision, target, actorNow, board, str(get(assignment, 'precision_group_choice', '')), null),
    preferred_targets: engineAutoPreference(target, env),
  });
  casualties += alloc.casualties;
  damageApplied += alloc.damage_applied;
  damageRollLog.push(...(alloc.damage_roll_log as unknown as Dict[]));
  if (damageRollLog.length > 0) {
    result.dice.push({
      context: 'variable_damage',
      notation: damageRaw,
      rolls: damageRollLog,
      total_damage: damageApplied,
      message: gdFormat('Variable damage (%s): rolled %s = %d total', [damageRaw, '[' + damageRollLog.map((r) => str(r.value)).join(', ') + ']', damageApplied]),
    });
  }
  // log text
  const hits = w.hits;
  const parts: string[] = [gdFormat('%s → %s with %s', [nameOf(actor, str(hc.actor_unit_id)), nameOf(target, targetUnitId), get(profile, 'name', weaponId)])];
  if (truthy(hc.is_torrent)) parts.push(gdFormat('Torrent: %d auto-hits', [hits]));
  else {
    let hd = gdFormat('Hit: %d/%d', [hits, gdIntOf(hc.total_attacks)]);
    const hr = hc.hit_rolls as number[];
    if (hr.length > 0) hd += gdFormat(' [%s] vs %s', [joinRolls(hr), str(hc.hit_threshold_display)]);
    if (truthy(hc.heavy_bonus_applied)) hd += ' (Heavy +1)';
    if (truthy(hc.bgnt_penalty_applied)) hd += ' (BGNT -1)';
    if (truthy(hc.indirect_fire_applied)) hd += ' (Indirect -1)';
    if ((hc.reroll_data as Dict[]).length > 0) hd += gdFormat(' (%d rerolled)', [(hc.reroll_data as Dict[]).length]);
    if (criticalHits > 0) hd += gdFormat(' [%d crit]', [criticalHits]);
    parts.push(hd);
  }
  if (w.sustained_bonus_hits > 0) parts.push(gdFormat('+%d Sustained Hits', [w.sustained_bonus_hits]));
  let wd = gdFormat('Wound: %d/%d', [woundsCaused, w.total_hits_for_wounds]);
  if (w.wound_rolls.length > 0) wd += gdFormat(' [%s] vs %s+', [joinRolls(w.wound_rolls), str(w.wound_threshold)]);
  if (w.auto_wounds > 0) wd += gdFormat(' (%d Lethal auto-wound)', [w.auto_wounds]);
  if (w.wound_modifier_net !== 0) wd += gdFormat(' (%+d modifier)', [w.wound_modifier_net]);
  if (w.wound_reroll_data.length > 0) wd += gdFormat(' (%d rerolled)', [w.wound_reroll_data.length]);
  parts.push(wd);
  if (dev && w.critical_wound_count > 0) parts.push(gdFormat('%d DEVASTATING (unsaveable)', [w.critical_wound_count]));
  // GODOT DEFECT X7 (cosmetic, copied): ar_melta_wounds_remaining is never decremented at 11e
  // (the allocation path keeps its own budget), so this is "melta applies to some wounds".
  // Fixed (switch off): from the 11e budget, i.e. whenever some wounds carry the melta bonus (models in half range).
  const meltaShown = godotDefect(env.ctx, 'X7') ? meltaWounds < woundsCaused : meltaWounds > 0;
  if (meltaValue > 0 && meltaShown) parts.push(gdFormat('MELTA +%d damage', [meltaValue]));
  if (fnpValue > 0) parts.push(gdFormat('FNP %d+', [fnpValue]));
  parts.push(casualties > 0 ? gdFormat('%d slain', [casualties]) : 'all saved');
  result.log_text = parts.join(' - ');
  return result;
}

// ── entry points ─────────────────────────────────────────────────────────

export interface ShootResult {
  success: boolean;
  phase: string;
  diffs: Dict[];
  dice: Dict[];
  log_text: string;
}

/** The [HAZARDOUS] check after one assignment (resolve_shoot's per-assignment tail). */
function hazardousAfter(env: AttackEnv, actorUnitId: string, weaponId: string, modelsThatFired: number, board: Dict, rng: DiceRng, result: { diffs: Dict[]; dice: Dict[]; log_text: string }, grantFlag: string): void {
  if (isHazardousWeapon(weaponId, board, env.tables) || truthy(get(flagsOf(get(get(board, 'units', {}), actorUnitId, {})), grantFlag, false))) {
    const hz = resolveHazardousCheck(env, actorUnitId, weaponId, modelsThatFired, board, rng) as unknown as Dict;
    if (truthy(hz.hazardous_triggered)) result.diffs.push(...(hz.diffs as Dict[]));
    result.dice.push(...(hz.dice as Dict[]));
    const line = str(get(hz, 'game_log_text', hz.log_text));
    if (line !== '') result.log_text += line + '\n';
  }
}

/**
 * The [ONE SHOT] marks of one assignment. 24.26.01: a model with more than one of the weapon "can shoot with each of
 * those weapons once per battle": a count is kept until the last copy has fired.
 */
function spendOneShot(actorUnitId: string, actor: Dict, weaponId: string, modelIds: readonly string[], board: Dict): ReturnType<typeof markOneShotFiredDiffs> {
  const out: ReturnType<typeof markOneShotFiredDiffs> = [];
  const shots = new Map<string, number>();
  for (const m of modelIds) shots.set(m, (shots.get(m) ?? 0) + 1);
  const spent = structuredClone((flagsOf(actor).one_shot_copies ?? {}) as Dict);
  let counted = false;
  for (const [mid, n] of shots) {
    // GODOT DEFECT GUN-COPIES (copied): one gun of a kind per model.
    const copies = godotDefectOn(board, 'GUN-COPIES') ? 1 : gunCopies(bearerUnitOf(mid, actor, board), mid, gunOf(weaponId, board));
    if (copies > 1) {
      (spent[mid] ??= {})[weaponId] = Number(spent[mid]?.[weaponId] ?? 0) + n;
      counted = true;
      if (spent[mid][weaponId] < copies) continue;
    }
    out.push(...markOneShotFiredDiffs(actorUnitId, actor, mid, weaponId));
    // each mark is the whole record: the next model's must build on it
    for (const x of out.slice(-1)) applyDiffToBoard(board, x);
  }
  if (counted) out.push({ op: 'set', path: `units.${actorUnitId}.flags.one_shot_copies`, value: spent });
  return out;
}

/** 11e 04.03 gather: same-weapon identical batches merged into one assignment (resolve_shoot). */
function gatherSameWeapon(env: AttackEnv, assignments: Dict[], board: Dict): Dict[] {
  if (assignments.length <= 1) return assignments;
  const gathered = gatherIdenticalAttacks(assignments, board, { getWeaponProfile: (w, b) => profileOf(env, w, b), fromWeapon });
  if (gathered.length >= assignments.length) return assignments;
  const merged: Dict[] = [];
  for (const g of gathered) {
    if (g.assignment_indices.length > 1 && g.weapon_ids.length === 1) {
      const combined = structuredClone(assignments[g.assignment_indices[0]]);
      for (let k = 1; k < g.assignment_indices.length; k++) {
        combined.model_ids = [...((get(combined, 'model_ids', []) ?? []) as unknown[]), ...((get(assignments[g.assignment_indices[k]], 'model_ids', []) ?? []) as unknown[])];
      }
      merged.push(combined);
      log(env, gdFormat('RulesEngine: [11e GATHER] %d identical-attack assignments (%s → %s) gathered into one batch', [g.assignment_indices.length, g.weapon_ids[0], g.target_unit_id]));
    } else for (const ai of g.assignment_indices) merged.push(assignments[ai]);
  }
  return merged;
}

/** RulesEngine.resolve_shoot (auto ranged, RulesEngine.gd:806). Mutates `board` like Godot (one-shot marks). */
function resolveShootOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng): ShootResult {
  const result: ShootResult = { success: true, phase: 'SHOOTING', diffs: [], dice: [], log_text: '' };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  let assignments = expandGunCopies(stampShootingType((get(get(action, 'payload', {}), 'assignments', []) ?? []) as unknown[], action) as Dict[], str(get(action, 'actor_unit_id', '')), board);
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No weapon assignments provided';
    return result;
  }
  const actor = get(get(board, 'units', {}), actorUnitId, {}) as Dict;
  if (isEmpty(actor)) {
    result.success = false;
    result.log_text = 'Actor unit not found';
    return result;
  }
  assignments = gatherSameWeapon(env, assignments, board);
  takeAttackSpends(env); // nothing left over from a query that ran with this env
  for (const assignment of assignments) {
    const ar = resolveAssignment(env, assignment, actorUnitId, board, rng);
    result.diffs.push(...ar.diffs);
    // GODOT DEFECT Z5-C1 fixed: the once-only re-roll spends this assignment queued (empty when faithful)
    result.diffs.push(...takeAttackSpends(env));
    result.dice.push(...ar.dice);
    if (ar.log_text) result.log_text += ar.log_text + '\n';
    const weaponId = str(get(assignment, 'weapon_id', ''));
    hazardousAfter(env, actorUnitId, weaponId, ((get(assignment, 'model_ids', []) ?? []) as unknown[]).length, board, rng, result, 'effect_grant_hazardous');
    if (isOneShotWeapon(weaponId, board, env.tables)) {
      const d = spendOneShot(actorUnitId, actor, weaponId, (get(assignment, 'model_ids', []) ?? []) as string[], board);
      result.diffs.push(...d);
      for (const x of d) applyDiffToBoard(board, x);
    }
  }
  return result;
}

export interface UntilWoundsResult {
  success: boolean;
  phase: string;
  dice: Dict[];
  log_text: string;
  save_data_list: Dict[];
  one_shot_diffs?: Dict[];
  hazardous_weapons?: Dict[];
}

/**
 * The staged wound tail: _resolve_assignment_wounds after the wound dice
 * (devastating / melta / precision data, prepare_save_resolution, the
 * wound_context, the "awaiting saves" log).
 */
function stagedWoundTail(env: AttackEnv, hc: Dict, w: WoundStageResult, board: Dict): { save_data: Dict; wound_context: Dict; log_text: string } {
  const weaponId = str(hc.weapon_id);
  const profile = hc.weapon_profile as Dict;
  const actor = hc.actor_unit as Dict;
  const target = hc.target_unit as Dict;
  const modelIds = hc.model_ids as string[];
  const ork6 = (hc.ork11e_ab ?? {}) as Dict;
  const woundsCaused = w.wounds_caused;
  const devData = { has_devastating_wounds: w.weapon_has_devastating_wounds, critical_wounds: w.critical_wound_count, regular_wounds: w.regular_wound_count };
  const meltaValue = getMeltaValue(weaponId, board, env.tables);
  let meltaData: Dict = {};
  if (meltaValue > 0) {
    const inHalf = gdIntOf(hc.rapid_fire_value) > 0 ? gdIntOf(hc.models_in_half_range) : countModelsInHalfRange(actor, target, weaponId, modelIds, board, env.targeting);
    meltaData = { melta_value: meltaValue, models_in_half_range: inHalf, total_models: modelIds.length };
  }
  const precision = hasPrecision(weaponId, board, env.tables) || truthy(get(ork6, 'precision', false));
  let precisionData: Dict = {};
  if (precision) precisionData = { has_precision: true, critical_hits: w.critical_hits, precision_wounds: Math.min(w.critical_hits, woundsCaused) };
  const saveData = prepareSaveResolution(env, woundsCaused, str(hc.target_unit_id), str(hc.actor_unit_id), profile, board, devData, meltaData, precisionData);
  const wc = { ...w.wound_context, weapon_has_precision: precision, melta_data: meltaData };
  // log
  const hits = w.hits;
  const parts: string[] = [gdFormat('%s → %s with %s', [nameOf(actor, str(hc.actor_unit_id)), nameOf(target, str(hc.target_unit_id)), get(profile, 'name', weaponId)])];
  if (truthy(hc.is_torrent)) parts.push(gdFormat('Torrent: %d auto-hits', [hits]));
  else {
    let hd = gdFormat('Hit: %d/%d', [hits, gdIntOf(hc.total_attacks)]);
    const hr = hc.hit_rolls as number[];
    if (hr.length > 0) hd += gdFormat(' [%s] vs %s', [joinRolls(hr), str(get(hc, 'hit_threshold_display', `${str(hc.bs)}+`))]);
    if (truthy(hc.heavy_bonus_applied)) hd += ' (Heavy +1)';
    if (truthy(hc.bgnt_penalty_applied)) hd += ' (BGNT -1)';
    if (truthy(hc.indirect_fire_applied)) hd += ' (Indirect -1)';
    if ((hc.reroll_data as Dict[]).length > 0) hd += gdFormat(' (%d rerolled)', [(hc.reroll_data as Dict[]).length]);
    if (w.critical_hits > 0) hd += gdFormat(' [%d crit]', [w.critical_hits]);
    parts.push(hd);
  }
  if (w.sustained_bonus_hits > 0) parts.push(gdFormat('+%d Sustained Hits', [w.sustained_bonus_hits]));
  let wd = gdFormat('Wound: %d/%d', [woundsCaused, w.total_hits_for_wounds]);
  if (w.wound_rolls.length > 0) wd += gdFormat(' [%s] vs %s+', [joinRolls(w.wound_rolls), str(w.wound_threshold)]);
  if (w.auto_wounds > 0) wd += gdFormat(' (%d Lethal auto-wound)', [w.auto_wounds]);
  if (w.wound_modifier_net !== 0) wd += gdFormat(' (%+d modifier)', [w.wound_modifier_net]);
  if (w.wound_reroll_data.length > 0) wd += gdFormat(' (%d rerolled)', [w.wound_reroll_data.length]);
  parts.push(wd);
  if (w.weapon_has_devastating_wounds && w.critical_wound_count > 0) parts.push(gdFormat('%d DEVASTATING (unsaveable)', [w.critical_wound_count]));
  if (meltaValue > 0 && !isEmpty(meltaData) && gdIntOf(meltaData.models_in_half_range) > 0) parts.push(gdFormat('MELTA +%d damage (half range)', [meltaValue]));
  if (precision && w.critical_hits > 0) parts.push(gdFormat('PRECISION: %d wounds can target CHARACTER', [precisionData.precision_wounds]));
  parts.push('awaiting saves');
  return { save_data: saveData, wound_context: wc, log_text: parts.join(' - ') };
}

/** _resolve_assignment_until_wounds: hits then wounds (staged copy) in one call. */
function resolveAssignmentUntilWoundsOwned(env: AttackEnv, assignment: Dict, actorUnitId: string, board: Dict, rng: DiceRng, autoRerolls = false): Dict {
  const h = resolveAssignmentHits(env, assignment, actorUnitId, board, rng, 'staged', autoRerolls);
  if (isEmpty(h.hit_context) || h.no_hits) return { dice: h.dice, log_text: h.log_text, hit_context: h.hit_context, no_hits: true };
  const w = resolveAssignmentWounds(env, h.hit_context, board, rng, 'staged', autoRerolls);
  const out: Dict = { dice: [...h.dice, ...w.dice], log_text: w.log_text };
  if (w.grot_shields_diffs.length > 0) out.grot_shields_diffs = w.grot_shields_diffs;
  if (w.no_wounds) {
    out.no_wounds = true;
    return out;
  }
  const tail = stagedWoundTail(env, h.hit_context, w, board);
  out.save_data = tail.save_data;
  out.wound_context = tail.wound_context;
  out.log_text = tail.log_text;
  return out;
}

/**
 * RulesEngine.resolve_shoot_until_wounds (RulesEngine.gd:894): stops before saves (interactive / networked).
 * `autoRerolls` (Y4-17 fixed): no player picks the single free re-rolls here, so the auto pick applies.
 */
function resolveShootUntilWoundsOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng, autoRerolls = false): UntilWoundsResult {
  const result: UntilWoundsResult = { success: true, phase: 'SHOOTING', dice: [], log_text: '', save_data_list: [] };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  const assignments = expandGunCopies(stampShootingType((get(get(action, 'payload', {}), 'assignments', []) ?? []) as unknown[], action) as Dict[], str(get(action, 'actor_unit_id', '')), board);
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No weapon assignments provided';
    return result;
  }
  const actor = get(get(board, 'units', {}), actorUnitId, {}) as Dict;
  if (isEmpty(actor)) {
    result.success = false;
    result.log_text = 'Actor unit not found';
    return result;
  }
  const hazardous: Dict[] = [];
  for (const assignment of assignments) {
    const dice = env.ctx.seeds?.forGun(rng, 'attacks', actorUnitId, str(get(assignment, 'weapon_id', '')), str(get(assignment, 'target_unit_id', ''))) ?? rng;
    const ar = resolveAssignmentUntilWounds(env, assignment, actorUnitId, board, dice, autoRerolls);
    if (Object.hasOwn(ar, 'dice')) result.dice.push(...(ar.dice as Dict[]));
    if (ar.log_text) result.log_text += ar.log_text + '\n';
    if (isDict(ar.save_data) && truthy(get(ar.save_data, 'success', false))) result.save_data_list.push(ar.save_data);
    for (const d of (ar.grot_shields_diffs ?? []) as Dict[]) {
      (result.one_shot_diffs ??= []).push(d);
      applyDiffToBoard(board, d);
    }
    const weaponId = str(get(assignment, 'weapon_id', ''));
    if (isHazardousWeapon(weaponId, board, env.tables) || truthy(get(flagsOf(actor), 'effect_grant_hazardous', false))) {
      hazardous.push({ weapon_id: weaponId, models_that_fired: ((get(assignment, 'model_ids', []) ?? []) as unknown[]).length });
    }
    if (isOneShotWeapon(weaponId, board, env.tables)) {
      const d = spendOneShot(actorUnitId, actor, weaponId, (get(assignment, 'model_ids', []) ?? []) as string[], board);
      (result.one_shot_diffs ??= []).push(...d);
      for (const x of d) applyDiffToBoard(board, x);
    }
  }
  if (hazardous.length > 0) result.hazardous_weapons = hazardous;
  return result;
}

/** RulesEngine.resolve_shoot_hits (staged, RulesEngine.gd:989): the hit roll of ONE assignment; returns hit_context (the pause payload). */
function resolveShootHitsOwned(env: AttackEnv, action: Dict, board: Dict, rng: DiceRng): Dict {
  const result: Dict = { success: true, phase: 'SHOOTING', dice: [], log_text: '', no_hits: true };
  const actorUnitId = str(get(action, 'actor_unit_id', ''));
  const assignments = expandGunCopies(stampShootingType((get(get(action, 'payload', {}), 'assignments', []) ?? []) as unknown[], action) as Dict[], str(get(action, 'actor_unit_id', '')), board);
  if (assignments.length === 0) {
    result.success = false;
    result.log_text = 'No weapon assignments provided';
    return result;
  }
  const assignment = assignments[0];
  const actor = get(get(board, 'units', {}), actorUnitId, {}) as Dict;
  if (isEmpty(actor)) {
    result.success = false;
    result.log_text = 'Actor unit not found';
    return result;
  }
  const h = resolveAssignmentHits(env, assignment, actorUnitId, board, rng, 'staged');
  result.dice = h.dice;
  result.log_text = h.log_text;
  result.no_hits = h.no_hits;
  result.hit_context = h.hit_context;
  const weaponId = str(get(assignment, 'weapon_id', ''));
  if (isHazardousWeapon(weaponId, board, env.tables) || truthy(get(flagsOf(actor), 'effect_grant_hazardous', false))) {
    result.hazardous_weapons = [{ weapon_id: weaponId, models_that_fired: ((get(assignment, 'model_ids', []) ?? []) as unknown[]).length }];
  }
  if (isOneShotWeapon(weaponId, board, env.tables)) {
    result.one_shot_diffs = spendOneShot(actorUnitId, actor, weaponId, (get(assignment, 'model_ids', []) ?? []) as string[], board);
  }
  return result;
}

/** RulesEngine.resolve_shoot_wounds (staged, RulesEngine.gd:1033): the wound roll of a paused hit_context; returns save_data_list + wound_context. */
function resolveShootWoundsOwned(env: AttackEnv, hitContext: Dict, board: Dict, rng: DiceRng): Dict {
  // An empty hit_context: the staged hit roll of a weapon none of whose models can still shoot the target
  // (resolve_shoot_hits -> "No eligible models in range/LoS": the earlier weapons killed the models in range),
  // so resolve_shoot_hits passed on {}. Godot's _resolve_assignment_wounds reads hit_context["assignment"] and
  // stops with a SCRIPT ERROR (RulesEngine.gd:3096); its typed `-> Dictionary` then returns {}, so this
  // function answers no dice, no save data (verified headless, Godot 4.4.1: the faithful result below), and
  // ShootingPhase goes on as after a weapon that caused no wounds. The port threw a TypeError here
  // instead (G12: the Fast-roll sequence stuck on "Next weapon", only Complete shooting moved on).
  // GODOT DEFECT Y4-18 (copied; fix plan .llm/defect-fix-plan.md): the SCRIPT ERROR reading the empty dict.
  // Fixed: the weapon made no attacks, so it resolves as no wounds (no_wounds: true) and the no-wounds tail
  // moves on to the next weapon.
  if (!Object.prototype.hasOwnProperty.call(hitContext, 'assignment')) {
    // (an env without ctx, e.g. a bare rules call, reads as Godot-faithful)
    if (env.ctx !== undefined && !godotDefect(env.ctx, 'Y4-18')) return { success: true, phase: 'SHOOTING', dice: [], log_text: '', no_wounds: true, save_data_list: [] };
    return { success: true, phase: 'SHOOTING', dice: [], log_text: '', no_wounds: false, save_data_list: [] };
  }
  const w = resolveAssignmentWounds(env, hitContext, board, rng, 'staged');
  const result: Dict = { success: true, phase: 'SHOOTING', dice: w.dice, log_text: w.log_text, no_wounds: w.no_wounds, save_data_list: [] };
  if (!w.no_wounds) {
    const tail = stagedWoundTail(env, hitContext, w, board);
    result.log_text = tail.log_text;
    if (truthy(get(tail.save_data, 'success', false))) result.save_data_list = [tail.save_data];
    result.wound_context = tail.wound_context;
  }
  if (w.grot_shields_diffs.length > 0) {
    result.one_shot_diffs = w.grot_shields_diffs;
    for (const d of w.grot_shields_diffs) applyDiffToBoard(board, d);
  }
  return result;
}

// Re-exported for the save-data builders and the overwatch copy.
export { improveAp, worsenAp, hasIgnoresCover, getModelEffectiveSave, getModelEffectiveInvuln };

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
const own = (d: unknown, key: string): string => (d !== null && typeof d === 'object' && typeof (d as Record<string, unknown>)[key] === 'string' ? ((d as Record<string, unknown>)[key] as string) : '');
export function resolveAssignmentHits(...a: Parameters<typeof resolveAssignmentHitsOwned>): ReturnType<typeof resolveAssignmentHitsOwned> {
  return withWeaponOwner(a[2], () => resolveAssignmentHitsOwned(...a));
}
export function resolveAssignmentWounds(...a: Parameters<typeof resolveAssignmentWoundsOwned>): ReturnType<typeof resolveAssignmentWoundsOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveAssignmentWoundsOwned(...a));
}
export function resolveAssignment(...a: Parameters<typeof resolveAssignmentOwned>): ReturnType<typeof resolveAssignmentOwned> {
  return withWeaponOwner(a[2], () => resolveAssignmentOwned(...a));
}
export function resolveShoot(...a: Parameters<typeof resolveShootOwned>): ReturnType<typeof resolveShootOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveShootOwned(...a));
}
export function resolveAssignmentUntilWounds(...a: Parameters<typeof resolveAssignmentUntilWoundsOwned>): ReturnType<typeof resolveAssignmentUntilWoundsOwned> {
  return withWeaponOwner(a[2], () => resolveAssignmentUntilWoundsOwned(...a));
}
export function resolveShootUntilWounds(...a: Parameters<typeof resolveShootUntilWoundsOwned>): ReturnType<typeof resolveShootUntilWoundsOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveShootUntilWoundsOwned(...a));
}
export function resolveShootHits(...a: Parameters<typeof resolveShootHitsOwned>): ReturnType<typeof resolveShootHitsOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveShootHitsOwned(...a));
}
export function resolveShootWounds(...a: Parameters<typeof resolveShootWoundsOwned>): ReturnType<typeof resolveShootWoundsOwned> {
  return withWeaponOwner(own(a[1], 'actor_unit_id'), () => resolveShootWoundsOwned(...a));
}
