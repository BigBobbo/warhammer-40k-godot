// Fight phase decider (AIDecisionMaker.gd:20387-21265, :21362-21380,
// :29059-29175): the action-type dispatch of _decide_fight, fight-order
// planning (T7-46), target / weapon selection for ASSIGN_ATTACKS (T7-28/T7-29)
// with fight coordination, and the Sweeping Advance / Acrobatic Escape moves.
// Pile-in and consolidation solvers live in ../move/.
//
// 11th edition only (§10 decision 1): the T12-3 retry break and the
// no-engaged-enemy case end the activation with SKIP_UNIT (the 10e CONSOLIDATE
// branches are not ported), and the 10e WAAAGH! +1 S / +1 A never applies
// (FactionAbilityManager.waaagh_melee_bonus_applies is edition < 11).

import { add, dist, divS, gdFormat, gdMax, gdMin, maxf, minf, mulS, normalized, str, sub, vec, type V } from '@w40k/engine/compat';
import { isValidInt, toInt } from '@w40k/engine/compat';
import { hitProbability, saveProbability, woundProbability } from '@w40k/engine/attack';
import { gdFloat, gdInt, get, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addDecisionRecord, addThinkingStep, recordChoice, tAdd, tMul } from '../records.ts';
import {
  estimateMeleeDamage,
  getAliveModels,
  getClosestModelDistanceInches,
  getTargetInvulnerableSave,
  getTargetWoundsPerModel,
  getUnitCentroid,
  parseAverageDamage,
  weaponCarrierCount,
} from '../eval/damage.ts';
import {
  EDITION,
  attachedUnitTargetId,
  calculateKillThreshold,
  engagementRangePx,
  estimateUnitRangedStrength,
  generateWeaponId,
  getEngagingEnemyUnits,
  getMaxWeaponRange,
  getTradeEfficiency,
} from '../eval/melee.ts';
import { unitHasModelInControlRange, unitOnAnyObjective } from '../eval/objectives.ts';
import { getDefensiveMultiplier, getOffensiveMultiplierMelee } from '../eval/abilities.ts';
import { applyArmyArchetypeToStrategy, getArmyStrategyModifiers, getRoundStrategyModifiers } from '../eval/strategy.ts';
import { planHuntBonus } from '../plans/consume.ts';
import { dn, getEnemyUnits, getObjectives, unitHasRangedWeapons, PIXELS_PER_INCH } from '../util.ts';
import { computePileInAction } from '../move/pile-in.ts';
import { computeConsolidateAction } from '../move/consolidate.ts';
import { fightPorts, type FightAiContext } from './fight-ports.ts';
import type { PhasePlugin } from '../driver/interfaces.ts';
import { Phase } from '@w40k/engine/state';
import type { EngineContext, State } from '@w40k/engine/core';
import { godotDefect } from '@w40k/engine/engine';
import { checkUnitsInEngagementRange } from '@w40k/engine/rules/engagement';
import { attachedUnitModels, attachedUnitTargetId as ruleAttachedTargetId } from '@w40k/engine/rules';
import { pendingSavesDefender } from '../driver/gates.ts';
import { fightGodotAvailableActions, fightLegalStrikes } from '@w40k/engine/phases/fight';
import { ai12Fixed } from '../eval/threat.ts';

const PHASE_PLAN_RANGED_STRENGTH_DANGEROUS = AI_CONSTS.PHASE_PLAN_RANGED_STRENGTH_DANGEROUS.value as number;

type Unit = Dict;

// =============================================================================
// _decide_fight
// =============================================================================

/** _decide_fight */
export function decideFight(c: FightAiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const actionTypes = new Map<unknown, Dict[]>();
  for (const a of available) {
    const t = get(a, 'type', '');
    let l = actionTypes.get(t);
    if (l === undefined) {
      l = [];
      actionTypes.set(t, l);
    }
    l.push(a);
  }
  const first = (t: string): Dict => (actionTypes.get(t) as Dict[])[0];

  // P0-58: melee saves (AI fallback). DEFENDER CONTROL: only when the defender is an AI.
  if (actionTypes.has('APPLY_MELEE_SAVES')) {
    const isAi = fightPorts(c).isAiPlayer;
    const meleeOpponent = player === 1 ? 2 : 1;
    if (isAi !== null && !isAi(meleeOpponent)) return {};
    // GODOT DEFECT AI2-F3: Godot answers with an empty save_results_list, which applies no damage and
    // ends the activation. Fixed (05.03 SAVE ROLLS, 05.04 INFLICT DAMAGE): the defender rolls its saves
    // through ALLOCATE_SAVES {} (the save overlay's auto mode, as #answerAiDefenderSaves), sent as the
    // defender: the owner of the pending save target, not the deciding (attacking) seat.
    if (godotDefect(c.engine, 'AI2-F3')) {
      return { type: 'APPLY_MELEE_SAVES', payload: { save_results_list: [] }, _ai_description: 'Applying melee saves (AI fallback)' };
    } else {
      const defender = pendingSavesDefender(snapshot as unknown as State) || meleeOpponent;
      return { type: 'ALLOCATE_SAVES', player: defender, _ai_player_override: defender, payload: {}, _ai_description: 'AI defender rolls its melee saves (computer allocation)' };
    }
  }

  // Step 1: roll the confirmed attacks
  if (actionTypes.has('ROLL_DICE')) return { type: 'ROLL_DICE', _ai_description: 'Roll fight dice' };

  // Step 2: confirm attacks
  if (actionTypes.has('CONFIRM_AND_RESOLVE_ATTACKS')) return { type: 'CONFIRM_AND_RESOLVE_ATTACKS', _ai_description: 'Confirm fight attacks' };

  // Step 3: pile in, then assign attacks
  if (actionTypes.has('ASSIGN_ATTACKS_UI') || actionTypes.has('PILE_IN')) {
    if (actionTypes.has('PILE_IN')) {
      const a = first('PILE_IN');
      const uid = get(a, 'unit_id', '');
      // Codex: Adeptus Custodes LIGHTNING WRATH: its window opens first.
      const cusPi = cus11eAiStepSelect(c, 'pile_in', str(uid), player);
      if (!isEmpty(cusPi)) return cusPi;
      return computePileInAction(c, snapshot, str(uid), player);
    }
    if (actionTypes.has('ASSIGN_ATTACKS_UI')) {
      const a = first('ASSIGN_ATTACKS_UI');
      const uid = str(get(a, 'unit_id', ''));
      // T12-3: 2+ attempts without progress -> end the activation (11e: SKIP_UNIT).
      const retries = c.mem.caches.fightAttackRetryCount;
      const retryCount = retries.get(uid) ?? 0;
      if (retryCount >= 2) {
        retries.delete(uid);
        c.log(gdFormat('AIDecisionMaker: T12-3 %s already attempted %d fight attacks — skipping unit to break loop (11e)', [uid, retryCount]));
        return skipOrStrike(c.engine, snapshot, { type: 'SKIP_UNIT', unit_id: uid, _ai_description: gdFormat('Skip %s (attacks unassignable)', [uid]) });
      }
      retries.set(uid, retryCount + 1);
      return assignFightAttacks(c, snapshot, uid, player);
    }
  }

  // Step 4: select a fighter (T7-46 fight order), only offers addressed to `player`.
  const mySelectOffers: Dict[] = [];
  for (const o of actionTypes.get('SELECT_FIGHTER') ?? []) {
    if (gdInt(get(o, 'player', player)) === player) mySelectOffers.push(o);
  }
  if (mySelectOffers.length > 0) return selectFighter(c, snapshot, mySelectOffers, player);

  // Step 5: consolidate (11e 12.07: one CONSOLIDATE per remaining eligible unit)
  if (actionTypes.has('CONSOLIDATE')) {
    const a = first('CONSOLIDATE');
    const uid = get(a, 'unit_id', '');
    // Codex: Adeptus Custodes EMPEROR'S DOMAIN: its window opens first.
    const cusCo = cus11eAiStepSelect(c, 'consolidate', str(uid), player);
    if (!isEmpty(cusCo)) return cusCo;
    return computeConsolidateAction(c, snapshot, str(uid), player);
  }

  // Step 5b (11e 12.07): end our half of the Consolidate step
  if (actionTypes.has('END_CONSOLIDATION')) {
    const p = get(first('END_CONSOLIDATION'), 'player', player);
    return { type: 'END_CONSOLIDATION', player: p, _ai_description: gdFormat('End consolidation (Player %d)', [p]) };
  }

  // Step 5c (11e 12.02): end our half of the Pile In step
  if (actionTypes.has('END_PILE_IN')) {
    const p = get(first('END_PILE_IN'), 'player', player);
    return { type: 'END_PILE_IN', player: p, _ai_description: gdFormat('End pile-in (Player %d)', [p]) };
  }

  // Step 6: Sweeping Advance
  if (actionTypes.has('SWEEPING_ADVANCE')) {
    const sa = first('SWEEPING_ADVANCE');
    return computeSweepingAdvanceAction(c, snapshot, str(get(sa, 'unit_id', '')), player, truthy(get(sa, 'in_engagement', false)), gdFloat(get(sa, 'move_distance', 6.0)));
  }

  // Step 6b: Acrobatic Escape (Callidus Assassin)
  if (actionTypes.has('ACROBATIC_ESCAPE')) {
    const ae = first('ACROBATIC_ESCAPE');
    return computeAcrobaticEscapeAction(c, snapshot, str(get(ae, 'unit_id', '')), player, gdFloat(get(ae, 'move_distance', 3.0)));
  }

  // Step 7: end the phase, or the p.74 pass while fights are still owed
  if (actionTypes.has('END_FIGHT')) {
    const ef = first('END_FIGHT');
    if (truthy(get(ef, 'pass', false))) {
      return { type: 'END_FIGHT', player: get(ef, 'player', player), _ai_description: 'Pass — eligible units are more than 5" from every enemy (p.74)' };
    }
    return { type: 'END_FIGHT', _ai_description: 'End Fight Phase' };
  }

  return {};
}

/** _decide_fight step 4: SELECT_FIGHTER among `offers` (all addressed to `player`). */
function selectFighter(c: FightAiContext, snapshot: Dict, offers: Dict[], player: number): Dict {
  const caches = c.mem.caches;
  const persist = c.mem.persist;
  const units = get(snapshot, 'units', {}) as Dict;
  const offeredUid = str(get(offers[0], 'unit_id', ''));
  // SOAK-3: every unit id actually offered.
  const offeredIds: string[] = [];
  for (const o of offers) {
    const ouid = get(o, 'unit_id', '');
    if (ouid !== '') offeredIds.push(str(ouid));
  }

  // Fight order plan, once per fight phase per player (SOAK-3).
  if (!(caches.fightOrderPlanBuilt.get(player) ?? false)) {
    caches.fightOrderPlan.set(player, buildFightOrderPlan(c, snapshot, player));
    caches.fightOrderPlanBuilt.set(player, true);
    if (!caches.fightOrderLogged) {
      caches.fightOrderLogged = true;
      const plan = caches.fightOrderPlan.get(player) as string[];
      if (plan.length > 0) {
        const names = plan.map((fuid) => dn(get(units, fuid, {}), fuid));
        addThinkingStep(c.mem, `Fight activation order: ${names.join(', ')}`);
      } else {
        addThinkingStep(c.mem, 'No units available to fight');
      }
    }
  }

  // The best PLANNED unit among those offered.
  let chosenUid = offeredUid;
  const playerPlan: string[] = caches.fightOrderPlan.get(player) ?? [];
  for (const planned of playerPlan) {
    if (offeredIds.includes(planned)) {
      chosenUid = planned;
      break;
    }
  }

  // UNIT-ORDER (K card); a focused suggestion activates that unit instead.
  persist.lastUnitOrder = buildFightOrder(c, snapshot, playerPlan, offeredIds, chosenUid);
  if (persist.suggestFocusUnitId !== '' && offeredIds.includes(persist.suggestFocusUnitId)) {
    chosenUid = persist.suggestFocusUnitId;
    c.log(`AIDecisionMaker: [UNIT-ORDER] suggestion focused on fighter ${chosenUid}`);
  }

  // Consume the chosen unit from the plan (Array.erase: first occurrence).
  const at = playerPlan.indexOf(chosenUid);
  if (at >= 0) playerPlan.splice(at, 1);

  const unit = get(units, chosenUid, {}) as Unit;
  const unitName = dn(unit, chosenUid);

  // Expected melee damage against the nearest enemy of the fighter's OWNER.
  const fighterOwner = gdInt(get(unit, 'owner', player));
  const fighterEnemies = getEnemyUnits(snapshot, fighterOwner);
  let nearestEnemyName = '';
  let fighterMeleeDmg = 0.0;
  let fighterTargetHp = 0.0;
  let nearestDist = Infinity;
  for (const eid of Object.keys(fighterEnemies)) {
    const enemy = fighterEnemies[eid];
    const d = !isEmpty(unit) ? getClosestModelDistanceInches(unit, enemy) : Infinity;
    if (d < nearestDist) {
      nearestDist = d;
      nearestEnemyName = dn(enemy, eid);
      fighterMeleeDmg = estimateMeleeDamage(c, unit, enemy, snapshot);
      fighterTargetHp = calculateKillThreshold(enemy);
    }
  }
  let fighterDesc = gdFormat('Select %s to fight', [unitName]);
  if (nearestEnemyName !== '' && fighterMeleeDmg > 0) {
    fighterDesc = gdFormat('%s fights — expected %.1f melee dmg vs %s (%.0f HP)', [unitName, fighterMeleeDmg, nearestEnemyName, fighterTargetHp]);
  }

  if (chosenUid !== offeredUid) {
    c.log(gdFormat('AIDecisionMaker: T7-46 fight order optimization — selected %s over offered %s', [unitName, offeredUid]));
  }

  // Decision record: every offered unit with its planned priority (unscored = 0).
  const selCands: Dict[] = [];
  for (const ouid2 of offeredIds) {
    const ou2 = get(units, ouid2, {});
    const od = persist.fightOrderScores.get(ouid2) ?? {};
    selCands.push({
      description: gdFormat('%s fights now', [dn(ou2, ouid2)]),
      score: gdFloat(get(od, 'score', 0.0)),
      key: ouid2,
      score_breakdown: { ...(get(od, 'terms', {}) as Dict) },
    });
  }
  if (selCands.length > 0) {
    recordChoice(c.mem, 'fight_order', chosenUid, unitName, selCands, chosenUid, {
      phase: 'fight',
      round: get(get(snapshot, 'meta', {}), 'battle_round', 1),
      source: persist.fightOrderScores.has(chosenUid) ? 'fight order plan' : 'only unit offered',
    });
  }

  // Fight-phase faction stratagems on the unit about to be selected (own fighters only).
  if (fighterOwner === player) {
    const fightStrat = fightPorts(c).evaluateProactiveFactionStratagems(snapshot, player, 'fight');
    if (!isEmpty(fightStrat)) {
      // Re-queue the chosen fighter: the stratagem resolves first.
      playerPlan.unshift(chosenUid);
      if (!caches.fightOrderPlan.has(player)) caches.fightOrderPlan.set(player, playerPlan);
      return fightStrat;
    }
  }

  return { type: 'SELECT_FIGHTER', unit_id: chosenUid, _ai_description: fighterDesc };
}

/** _build_fight_order: UNIT-ORDER card — the AI's pick first, then plan order, then the rest offered. */
export function buildFightOrder(c: FightAiContext, snapshot: Dict, plan: readonly string[], offeredIds: readonly string[], firstUid: string): Dict {
  const units = get(snapshot, 'units', {});
  const scores = c.mem.persist.fightOrderScores;
  const ids: string[] = offeredIds.includes(firstUid) ? [firstUid] : [];
  for (const uid of plan) if (offeredIds.includes(uid) && !ids.includes(uid)) ids.push(uid);
  for (const uid of offeredIds) if (!ids.includes(uid)) ids.push(uid);
  const scoreOf = (uid: string): unknown => get(scores.get(uid) ?? {}, 'score', null);
  const entries: Dict[] = [];
  for (const uid of ids) {
    const sc = scoreOf(uid);
    entries.push({
      unit_id: uid,
      name: dn(get(units, uid, {}), uid),
      action: 'fight',
      target: '',
      tag: sc !== null ? gdFormat('priority %.1f', [gdFloat(sc)]) : 'not in the fight plan',
    });
  }
  let reason = 'it is the only unit that can fight now';
  if (entries.length > 1) {
    const a = scoreOf(ids[0]);
    const b = scoreOf(ids[1]);
    if (a !== null && b !== null) reason = gdFormat('it has the highest fight-order priority (%.1f vs %.1f for %s)', [gdFloat(a), gdFloat(b), entries[1].name]);
    else reason = "it is first in the AI's fight-order plan";
  }
  return { order: entries, first_reason: reason, focused: false, first_label: 'Fighting next', verb: 'fight with' };
}

/**
 * _cus11e_ai_step_select: Codex: Adeptus Custodes (and SM TACTICAL FOCUS) — when the
 * owner has a stratagem for the pile-in / consolidate step window, select the
 * unit first (CUS11E_SELECT_*_UNIT) so the window opens; {} = compute the move now.
 */
export function cus11eAiStepSelect(c: FightAiContext, kind: string, unitId: string, player: number): Dict {
  if (EDITION < 11 || unitId === '') return {};
  const windowId = kind === 'pile_in' ? 'unit_selected_to_pile_in' : 'unit_selected_to_consolidate';
  const ports = fightPorts(c);
  if (!ports.playerHasWindowStratagem(player, windowId)) return {};
  const asked = ports.cus11eStepUnitAsked(kind, unitId);
  if (asked === null || asked) return {};
  return {
    type: kind === 'pile_in' ? 'CUS11E_SELECT_PILE_IN_UNIT' : 'CUS11E_SELECT_CONSOLIDATION_UNIT',
    unit_id: unitId,
    player,
    _ai_description: gdFormat('%s selected to %s', [unitId, kind === 'pile_in' ? 'pile in' : 'consolidate']),
  };
}

// =============================================================================
// ASSIGN_ATTACKS (T7-28 / T7-29)
// =============================================================================

/** _weapon_has_extra_attacks (T7-28) */
export function weaponHasExtraAttacks(weapon: Dict): boolean {
  const specialRules = str(get(weapon, 'special_rules', '')).toLowerCase();
  if (specialRules.includes('extra attacks')) return true;
  for (const kw of get(weapon, 'keywords', []) as unknown[]) {
    if (str(kw).toLowerCase().includes('extra attacks')) return true;
  }
  return false;
}

/** `int(s) if s.is_valid_int() else d` */
const intOr = (s: string, d: number): number => (isValidInt(s) ? toInt(s) : d);

/** _evaluate_melee_weapon_damage (T7-28): expected damage of one melee weapon on a target. */
export function evaluateMeleeWeaponDamage(c: FightAiContext, weapon: Dict, aliveAttackers: number, targetToughness: number, targetSave: number,
  targetInvuln: number, waaaghBuffs: Dict = {}, targetWoundsPerModel = 0): number {
  let attacks = parseAverageDamage(str(get(weapon, 'attacks', '1')));
  const ws = intOr(str(get(weapon, 'weapon_skill', get(weapon, 'ballistic_skill', '4'))), 4);
  let strength = intOr(str(get(weapon, 'strength', '4')), 4);
  const apStr = str(get(weapon, 'ap', '0'));
  let ap = 0;
  if (apStr.startsWith('-')) ap = intOr(apStr.slice(1), 0);
  else ap = intOr(apStr, 0);
  let damage = parseAverageDamage(str(get(weapon, 'damage', '1')));

  // WAAAGH! +1 S / +1 A (10e only)
  if (truthy(get(waaaghBuffs, 'active', false))) {
    if (truthy(get(waaaghBuffs, 'melee_bonus', EDITION < 11))) {
      strength += 1;
      attacks += 1.0;
    }
  }

  // Damage does not carry over between models (05.04).
  if (targetWoundsPerModel > 0 && getParam(c.mem, 'MELEE_WOUND_OVERFLOW_CAP') > 0.0) damage = minf(damage, targetWoundsPerModel);

  const pHit = hitProbability(ws);
  const pWound = woundProbability(strength, targetToughness);
  const pUnsaved = 1.0 - saveProbability(targetSave, ap, targetInvuln);
  return attacks * aliveAttackers * pHit * pWound * pUnsaved * damage;
}

/** _waaagh_melee_bonus_applies: FactionAbilityManager.waaagh_melee_bonus_applies is edition < 11 (never at 11e). */
function waaaghMeleeBonusApplies(unit: Unit): boolean {
  return EDITION < 11 && truthy(get(get(unit, 'flags', {}), 'waaagh_active', false));
}

/**
 * The end of an activation that found nothing to hit. Where the engine refuses to skip a unit that can strike (GODOT DEFECT
 * FIGHT-SKIP fixed, 12.01: "you have to fight with all units that can"), its first legal strike instead.
 */
export function skipOrStrike(engine: EngineContext, state: Dict, skip: Dict): Dict {
  const strike = godotDefect(engine, 'FIGHT-SKIP') ? undefined : fightLegalStrikes(engine, state as unknown as State, str(skip.unit_id))[0]; // GODOT DEFECT FIGHT-SKIP fixed
  return strike === undefined ? skip : { type: 'ASSIGN_ATTACKS', ...strike, ...(skip.player === undefined ? {} : { player: skip.player }), _ai_description: gdFormat('%s strikes what it can reach', [str(skip.unit_id)]) };
}

/** _assign_fight_attacks: the target + weapon with the best composite score among the engaged enemies. */
export function assignFightAttacks(c: FightAiContext, snapshot: Dict, unitId: string, player: number): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  const unit = get(units, unitId, {}) as Unit;
  if (isEmpty(unit)) return {};

  // T7-28: primary vs Extra Attacks melee weapons.
  const weapons = get(get(unit, 'meta', {}), 'weapons', []) as Dict[];
  const primaryWeapons: Dict[] = [];
  const extraAttackWeapons: Dict[] = [];
  for (const w of weapons) {
    if (str(get(w, 'type', '')).toLowerCase() === 'melee') {
      if (weaponHasExtraAttacks(w)) extraAttackWeapons.push(w);
      else primaryWeapons.push(w);
    }
  }

  const aliveAttackers = getAliveModels(unit).length;
  if (aliveAttackers === 0) return {};

  // The unit's own owner decides the enemies (P1's AI may process P2's fighters).
  const unitOwner = gdInt(get(unit, 'owner', player));
  const allEnemies = getEnemyUnits(snapshot, unitOwner);
  if (isEmpty(allEnemies)) return {};

  // T7-29: engaged enemies only; an engaged attached CHARACTER resolves to its BODYGUARD (19.02).
  // GODOT DEFECT AI2-FIGHT-ER: _get_engaging_enemy_units judges engagement with round bases of base_mm (an oval bike
  // base is a circle of its length, the fighter's first model stands for every model), while FightPhase's
  // _validate_assign_attacks asks RulesEngine's shape- and barricade-aware ER of THIS unit's models against the target's
  // whole Attached unit: ASSIGN_ATTACKS refused "… is not within Engagement Range of …" (whatif fixed sweep,
  // ironhands-vs-wolves). Fixed: the validator's own test picks the targets.
  const enemies: Dict = {};
  if (!godotDefect(c.engine, 'AI2-FIGHT-ER')) { // GODOT DEFECT AI2-FIGHT-ER fixed
    for (const eid of Object.keys(allEnemies)) {
      const tid = ruleAttachedTargetId(eid, snapshot);
      if (tid in enemies) continue;
      if (checkUnitsInEngagementRange(unit, { models: attachedUnitModels(tid, snapshot) }, snapshot)) enemies[tid] = get(units, tid, allEnemies[eid]);
    }
  } else {
    const engagedEntries = getEngagingEnemyUnits(unit, unitId, allEnemies);
    for (const entry of engagedEntries) {
      const engagedTargetId = attachedUnitTargetId(str(entry.enemy_id), snapshot);
      enemies[engagedTargetId] = get(units, engagedTargetId, entry.enemy_unit);
    }
  }

  if (isEmpty(enemies)) {
    c.log(`AIDecisionMaker: T7-29 no engaged enemies found for ${unitId}, skipping attacks — SKIP_UNIT (11e)`);
    return skipOrStrike(c.engine, snapshot, {
      type: 'SKIP_UNIT',
      unit_id: unitId,
      _ai_description: gdFormat('%s has no enemies in engagement range — activation ends', [dn(unit, unitId)]),
    });
  }

  const unitName = dn(unit, unitId);

  // WAAAGH! buffs for the damage estimate (matches RulesEngine).
  const waaaghBuffs: Dict = {};
  const waaaghActive = get(get(unit, 'flags', {}), 'waaagh_active', false);
  const waaaghMeleeBonus = waaaghMeleeBonusApplies(unit);
  if (truthy(waaaghActive)) {
    waaaghBuffs.active = true;
    waaaghBuffs.melee_bonus = waaaghMeleeBonus;
  }

  let bestWeaponId = 'close_combat_weapon';
  let bestTargetId = '';
  let bestCompositeScore = -1.0;
  let bestWeaponName = 'Close combat weapon';
  let bestRawDamage = 0.0;

  const unitStrength = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'strength', 4));
  const objectives = getObjectives(snapshot);

  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Unit;
    const estats = get(get(enemy, 'meta', {}), 'stats', {});
    const targetToughness = gdInt(get(estats, 'toughness', 4));
    const targetSave = gdInt(get(estats, 'save', 4));
    const targetInvuln = getTargetInvulnerableSave(c, enemy);
    const targetWpm = getTargetWoundsPerModel(enemy);

    // Extra Attacks damage (constant across primary choices)
    let eaDamage = 0.0;
    for (const eaW of extraAttackWeapons) {
      eaDamage += evaluateMeleeWeaponDamage(c, eaW, weaponCarrierCount(unit, eaW), targetToughness, targetSave, targetInvuln, waaaghBuffs, targetWpm);
    }

    let targetBestDamage = eaDamage;
    let targetBestWeaponId = 'close_combat_weapon';
    let targetBestWeaponName = 'Close combat weapon';

    for (const w of primaryWeapons) {
      const primaryDamage = evaluateMeleeWeaponDamage(c, w, weaponCarrierCount(unit, w), targetToughness, targetSave, targetInvuln, waaaghBuffs, targetWpm);
      const total = primaryDamage + eaDamage;
      if (total > targetBestDamage) {
        targetBestDamage = total;
        targetBestWeaponName = get(w, 'name', 'Unknown') as string;
        targetBestWeaponId = generateWeaponId(targetBestWeaponName, get(w, 'type', 'Melee') as string);
      }
    }

    // Default close combat weapon (S=user, AP0, D1, A1, WS4+)
    let ccwStr = unitStrength;
    let ccwAttacks = 1.0;
    if (waaaghMeleeBonus) {
      ccwStr += 1;
      ccwAttacks += 1.0;
    }
    const ccwPHit = hitProbability(4);
    const ccwPWound = woundProbability(ccwStr, targetToughness);
    const ccwPUnsaved = 1.0 - saveProbability(targetSave, 0, targetInvuln);
    const ccwDamage = ccwAttacks * aliveAttackers * ccwPHit * ccwPWound * ccwPUnsaved * 1.0;
    const ccwTotal = ccwDamage + eaDamage;
    if (ccwTotal > targetBestDamage) {
      targetBestDamage = ccwTotal;
      targetBestWeaponId = 'close_combat_weapon';
      targetBestWeaponName = 'Close combat weapon';
    }

    const strategicScore = scoreFightTarget(c, unit, enemy, targetBestDamage, snapshot, player, objectives);

    const targetName = dn(enemy, enemyId);
    c.log(gdFormat("AIDecisionMaker: T7-29 fight target eval %s vs %s: damage=%.2f, strategic=%.2f, weapon='%s'",
      [unitName, targetName, targetBestDamage, strategicScore, targetBestWeaponName]));

    if (strategicScore > bestCompositeScore) {
      bestCompositeScore = strategicScore;
      bestWeaponId = targetBestWeaponId;
      bestWeaponName = targetBestWeaponName;
      bestTargetId = enemyId;
      bestRawDamage = targetBestDamage;
    }
  }

  // Fallback: closest enemy by centroid
  if (bestTargetId === '') {
    const unitCentroid = getUnitCentroid(unit) ?? vec(Infinity, Infinity);
    let bestDist = Infinity;
    for (const enemyId of Object.keys(enemies)) {
      const enemyCentroid = getUnitCentroid(enemies[enemyId] as Unit);
      if (enemyCentroid === null) continue;
      const d = dist(unitCentroid, enemyCentroid);
      if (d < bestDist) {
        bestDist = d;
        bestTargetId = enemyId;
      }
    }
  }

  if (bestTargetId === '') return {};

  const targetUnit = get(units, bestTargetId, {}) as Unit;
  const targetName = dn(targetUnit, bestTargetId);
  const eaCount = extraAttackWeapons.length;
  c.log(gdFormat("AIDecisionMaker: T7-29 fight target optimized — %s selects '%s' vs %s (damage: %.2f, score: %.2f, primaries: %d, EA: %d)",
    [unitName, bestWeaponName, targetName, bestRawDamage, bestCompositeScore, primaryWeapons.length, eaCount]));

  // Decision record (AI Gameplay Visualizer)
  const fightCandidates: Dict[] = [];
  let fightChosenIdx = 0;
  let fightIdx = 0;
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Unit;
    const ename = dn(enemy, enemyId);
    const estats = get(get(enemy, 'meta', {}), 'stats', {});
    const eToughness = gdInt(get(estats, 'toughness', 4));
    const eSave = gdInt(get(estats, 'save', 4));
    const eInvuln = getTargetInvulnerableSave(c, enemy);
    let eDamage = 0.0;
    for (const w of primaryWeapons) {
      eDamage = maxf(eDamage, evaluateMeleeWeaponDamage(c, w, weaponCarrierCount(unit, w), eToughness, eSave, eInvuln, waaaghBuffs, getTargetWoundsPerModel(enemy)));
    }
    const eHp = calculateKillThreshold(enemy);
    const eTerms: Dict = {};
    const eScore = scoreFightTarget(c, unit, enemy, eDamage, snapshot, player, objectives, eTerms);
    const eBreakdown: Dict = { ...eTerms };
    eBreakdown.melee_damage = eDamage;
    eBreakdown.target_hp = eHp;
    fightCandidates.push({
      description: gdFormat('Attack %s with melee', [ename]),
      score: eScore,
      target_unit_id: enemyId,
      score_breakdown: eBreakdown,
    });
    if (enemyId === bestTargetId) fightChosenIdx = fightIdx;
    fightIdx += 1;
  }
  if (fightCandidates.length > 0) {
    addDecisionRecord(c.mem, 'fight', unitId, unitName, fightCandidates, fightChosenIdx, {},
      { phase: 'fight', round: get(get(snapshot, 'meta', {}), 'battle_round', 1) });
  }

  // Fight coordination: later fighters see the damage accumulated on this target.
  const currentRound = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
  const caches = c.mem.caches;
  if (caches.fightCoordinationRound !== currentRound) {
    caches.fightCoordination.clear();
    caches.fightCoordinationRound = currentRound;
  }
  if (!caches.fightCoordination.has(bestTargetId)) caches.fightCoordination.set(bestTargetId, { attacker_ids: [], total_dealt_dmg: 0.0 });
  const coord = caches.fightCoordination.get(bestTargetId) as Dict;
  (coord.attacker_ids as string[]).push(unitId);
  coord.total_dealt_dmg = gdFloat(coord.total_dealt_dmg) + bestRawDamage;

  return {
    type: 'ASSIGN_ATTACKS',
    unit_id: unitId,
    target_id: bestTargetId,
    weapon_id: bestWeaponId,
    _ai_description: gdFormat('%s fights %s with %s — expected %.1f melee dmg vs %.0f HP',
      [unitName, targetName, bestWeaponName, bestRawDamage, calculateKillThreshold(targetUnit)]),
  };
}

/**
 * _score_fight_target (T7-29): expected damage plus strategic value. `terms`
 * receives the additive decomposition (sum == score) for the decision record.
 */
export function scoreFightTarget(c: FightAiContext, attacker: Unit, target: Unit, expectedDamage: number, snapshot: Dict, player: number,
  objectives: readonly V[], terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;

  // Expected melee damage (primary factor)
  score += tAdd(terms, 'fight_damage', expectedDamage * getParam(m, 'FIGHT_MELEE_DAMAGE_WEIGHT'));

  const targetKeywords = get(get(target, 'meta', {}), 'keywords', []) as unknown[];
  const aliveModels = getAliveModels(target).length;
  const totalModels = (get(target, 'models', []) as unknown[]).length;

  if (totalModels > 0 && aliveModels * 2 < totalModels) score += tAdd(terms, 'fight_target_below_half', getParam(m, 'FIGHT_CAN_HALVE_BONUS'));

  if (targetKeywords.includes('CHARACTER')) score += tAdd(terms, 'fight_character', getParam(m, 'FIGHT_CHARACTER_BONUS'));
  // PM-3: HUNT_CHARACTERS adds to that bonus.
  score += tAdd(terms, 'plan_hunt', planHuntBonus(c, attacker, target, snapshot, player));

  if (expectedDamage < 1.0) score += tAdd(terms, 'fight_cant_hurt', -getParam(m, 'FIGHT_CANT_HURT_PENALTY'));

  // Kill potential on CURRENT wounds
  const targetRemainingWounds = calculateKillThreshold(target);
  if (expectedDamage >= targetRemainingWounds && targetRemainingWounds > 0) {
    score += tAdd(terms, 'fight_can_wipe', getParam(m, 'FIGHT_CAN_WIPE_BONUS'));
  } else if (targetRemainingWounds > 0 && expectedDamage >= targetRemainingWounds * 0.5) {
    score += tAdd(terms, 'fight_can_halve', getParam(m, 'FIGHT_BELOW_HALF_BONUS'));
  }

  // Overkill (> 3x the remaining wounds)
  if (targetRemainingWounds > 0 && expectedDamage > targetRemainingWounds * 3.0) score += tAdd(terms, 'fight_overkill', -getParam(m, 'FIGHT_OVERKILL_PENALTY'));

  // Lock dangerous shooters in combat
  if (unitHasRangedWeapons(target)) {
    const maxRange = getMaxWeaponRange(target);
    if (maxRange >= 24.0) score += tAdd(terms, 'fight_lock_shooter', getParam(m, 'FIGHT_LOCK_LONG_RANGE'));
    // GODOT DEFECT AI1-2: fixed, the ranged strength reads `ballistic_skill` (Godot rates every unit BS 4+).
    const rangedOutput = estimateUnitRangedStrength(target, ai12Fixed(c));
    if (rangedOutput >= PHASE_PLAN_RANGED_STRENGTH_DANGEROUS) score += tAdd(terms, 'fight_lock_shooter', getParam(m, 'FIGHT_LOCK_DANGEROUS_SHOOTER'));
  }

  // Target on an objective
  const targetCentroid = getUnitCentroid(target);
  let fightTargetOnObj = false;
  if (targetCentroid !== null) {
    for (const objPos of objectives) {
      if (unitHasModelInControlRange(c, target, objPos)) {
        fightTargetOnObj = true;
        break;
      }
    }
  }
  // OBJ-AREA-ON-OBJ (FIX_OBJ_AREA_ON_OBJ)
  if (getParam(m, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
    const oaoOn = unitOnAnyObjective(c, target, snapshot, objectives);
    if (oaoOn !== fightTargetOnObj) {
      c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] %s fight_target_on_objective old=%s new=%s',
        [dn(target, str(get(target, 'id', ''))), str(fightTargetOnObj), str(oaoOn)]));
    }
    fightTargetOnObj = oaoOn;
  }
  if (fightTargetOnObj) score += tAdd(terms, 'fight_target_on_objective', getParam(m, 'FIGHT_TARGET_ON_OBJ'));

  // Low toughness
  const targetToughness = gdInt(get(get(get(target, 'meta', {}), 'stats', {}), 'toughness', 4));
  if (targetToughness <= 3) score += tAdd(terms, 'fight_low_toughness', getParam(m, 'FIGHT_LOW_TOUGHNESS'));

  // AI-GAP-4: target's defensive abilities
  const targetId = get(target, 'id', '');
  if (targetId !== '') {
    const allUnits = get(snapshot, 'units', {}) as Dict;
    const defMult = getDefensiveMultiplier(c.abilityEffects, str(targetId), target, allUnits as { [id: string]: Dict });
    if (defMult > 1.0) {
      // Divide (not x 1/def_mult) so the score is bit-identical; book the exact change.
      const defAfter = score / defMult;
      tAdd(terms, 'fight_target_defences', defAfter - score);
      score = defAfter;
    }
  }

  // Trade efficiency
  const tradeEff = getTradeEfficiency(m, attacker, target);
  if (tradeEff !== 1.0) score = tMul(terms, 'fight_points_trade', score, tradeEff);

  // Fight coordination; T18-1 hordes (10+ models) get the larger finish-off bonus.
  const attackerAlive = getAliveModels(attacker).length;
  const isHordeAttacker = attackerAlive >= 10;
  const coordination = c.mem.caches.fightCoordination;
  const tid = targetId as string;
  if (coordination.has(tid)) {
    const prior = coordination.get(tid) as Dict;
    const priorDmg = gdFloat(get(prior, 'total_dealt_dmg', 0.0));
    const remainingAfterPrior = targetRemainingWounds - priorDmg;
    if (remainingAfterPrior > 0) {
      const finishBonus = isHordeAttacker ? 7.0 : 5.0;
      const significantBonus = isHordeAttacker ? 3.5 : 2.5;
      if (expectedDamage >= remainingAfterPrior) {
        score += tAdd(terms, 'fight_finish_off', finishBonus);
        c.log(gdFormat('AIDecisionMaker: [FIGHT-COORD] %s can finish off target (prior dmg %.1f + our %.1f >= %.1f HP, horde=%s)',
          [dn(attacker, ''), priorDmg, expectedDamage, targetRemainingWounds, str(isHordeAttacker)]));
      } else if (expectedDamage >= remainingAfterPrior * 0.5) {
        score += tAdd(terms, 'fight_finish_off', significantBonus);
      }
    } else if (remainingAfterPrior <= 0) {
      score += tAdd(terms, 'fight_already_overkilled', -getParam(m, 'FIGHT_ALREADY_OVERKILLED'));
    }
  } else {
    // T19-2: proactive gang-up detection for the first horde attacker on a target.
    const gangTargetCentroid = getUnitCentroid(target);
    if (gangTargetCentroid !== null && isHordeAttacker) {
      const friendlyUnits = get(snapshot, 'units', {}) as Dict;
      const attackerId = get(attacker, 'id', '');
      const activePlayer = get(get(snapshot, 'meta', {}), 'active_player', -1);
      let otherEngagedCount = 0;
      let otherEngagedTotalModels = 0;
      for (const fuid of Object.keys(friendlyUnits)) {
        if (fuid === attackerId) continue;
        const funit = friendlyUnits[fuid] as Unit;
        const fowner = get(funit, 'owner', -1);
        if (fowner !== activePlayer) continue;
        if (!truthy(get(get(funit, 'flags', {}), 'is_engaged', false))) continue;
        const fAlive = getAliveModels(funit).length;
        if (fAlive === 0) continue;
        const fCentroid = getUnitCentroid(funit);
        if (fCentroid !== null && dist(fCentroid, gangTargetCentroid) <= engagementRangePx() * 2.0) {
          otherEngagedCount += 1;
          otherEngagedTotalModels += fAlive;
        }
      }
      if (otherEngagedCount > 0) {
        const gangSeedBonus = 4.0 + 2.0 * gdMin(otherEngagedCount, 3);
        score += tAdd(terms, 'fight_gang_up', gangSeedBonus);
        c.log(gdFormat('AIDecisionMaker: [FIGHT-COORD-SEED] %s initiating gang-up on %s — %d other friendly units (%d models) also engaged, bonus=+%.1f',
          [dn(attacker, ''), dn(target, ''), otherEngagedCount, otherEngagedTotalModels, gangSeedBonus]));
      }
    }
  }

  if (score < 0.0) tAdd(terms, 'fight_floor_zero', -score);
  return gdMax(0.0, score);
}

// =============================================================================
// T7-46: fight order
// =============================================================================

/** _build_fight_order_plan: engaged own units with alive models, by descending activation priority. */
export function buildFightOrderPlan(c: FightAiContext, snapshot: Dict, player: number): string[] {
  const allUnits = get(snapshot, 'units', {}) as Dict;
  const enemies = getEnemyUnits(snapshot, player);
  const objectives = getObjectives(snapshot);

  const eligibleFighters: string[] = [];
  for (const unitId of Object.keys(allUnits)) {
    const unit = allUnits[unitId] as Unit;
    const owner = get(unit, 'owner', -1);
    if (owner !== player) continue;
    if (!truthy(get(get(unit, 'flags', {}), 'is_engaged', false))) continue;
    if (getAliveModels(unit).length === 0) continue;
    eligibleFighters.push(unitId);
  }

  if (eligibleFighters.length <= 1) {
    c.log(gdFormat('AIDecisionMaker: T7-46 fight order — %d eligible fighter(s), no optimization needed', [eligibleFighters.length]));
    return eligibleFighters;
  }

  const scored: { unit_id: string; score: number }[] = [];
  for (const unitId of eligibleFighters) {
    const unit = allUnits[unitId] as Unit;
    const prioTerms: Dict = {};
    const score = scoreFighterPriority(c, unit, unitId, snapshot, player, enemies, objectives, prioTerms);
    scored.push({ unit_id: unitId, score });
    // Kept for the SELECT_FIGHTER decision record (what the pick beat)
    c.mem.persist.fightOrderScores.set(unitId, { score, terms: prioTerms });
    c.log(gdFormat('AIDecisionMaker: T7-46 fight order score — %s: %.2f', [dn(unit, unitId), score]));
  }

  stableSort(scored, (a, b) => a.score > b.score);
  const sortedIds = scored.map((e) => e.unit_id);
  const orderNames = sortedIds.map((uid) => dn(allUnits[uid], uid));
  c.log(`AIDecisionMaker: T7-46 fight order plan — ${orderNames.join(' > ')}`);
  return sortedIds;
}

/** _score_fighter_priority (T7-46): how urgently a unit should fight first. */
export function scoreFighterPriority(c: FightAiContext, unit: Unit, unitId: string, snapshot: Dict, player: number, enemies: Dict,
  objectives: readonly V[], terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;
  const unitName = dn(unit, unitId);

  const engagedEntries = getEngagingEnemyUnits(unit, unitId, enemies);
  if (engagedEntries.length === 0) return 0.0;

  let bestTargetDamage = 0.0;
  let bestTarget: Unit = {};
  let bestTargetRemainingWounds = 0.0;
  for (const entry of engagedEntries) {
    const dmg = estimateMeleeDamage(c, unit, entry.enemy_unit, snapshot);
    if (dmg > bestTargetDamage) {
      bestTargetDamage = dmg;
      bestTarget = entry.enemy_unit;
      bestTargetRemainingWounds = calculateKillThreshold(entry.enemy_unit);
    }
  }

  if (bestTargetDamage < 0.1) {
    tAdd(terms, 'order_cant_hurt', 0.5);
    return 0.5;
  }

  // Kill potential
  if (bestTargetRemainingWounds > 0 && bestTargetDamage >= bestTargetRemainingWounds) {
    score += tAdd(terms, 'order_can_wipe', getParam(m, 'FIGHT_ORDER_CAN_WIPE'));
    c.log(gdFormat('AIDecisionMaker: T7-46   %s: +6.0 kill potential (%.1f dmg vs %.0f HP)', [unitName, bestTargetDamage, bestTargetRemainingWounds]));
  } else if (bestTargetRemainingWounds > 0 && bestTargetDamage >= bestTargetRemainingWounds * 0.5) {
    score += tAdd(terms, 'order_half_kill', getParam(m, 'FIGHT_ORDER_HALF_KILL'));
    c.log(gdFormat('AIDecisionMaker: T7-46   %s: +3.0 half-kill potential', [unitName]));
  }

  // Damage output
  score += tAdd(terms, 'order_damage', bestTargetDamage * getParam(m, 'FIGHT_ORDER_DAMAGE_WEIGHT'));

  const targetKeywords = get(get(bestTarget, 'meta', {}), 'keywords', []) as unknown[];
  if (targetKeywords.includes('CHARACTER')) score += tAdd(terms, 'order_character', getParam(m, 'FIGHT_ORDER_CHARACTER'));

  if (unitHasRangedWeapons(bestTarget)) {
    // GODOT DEFECT AI1-2: fixed, the ranged strength reads `ballistic_skill` (Godot rates every unit BS 4+).
    const rangedOutput = estimateUnitRangedStrength(bestTarget, ai12Fixed(c));
    if (rangedOutput >= PHASE_PLAN_RANGED_STRENGTH_DANGEROUS) score += tAdd(terms, 'order_dangerous_shooter', getParam(m, 'FIGHT_ORDER_DANGEROUS_SHOOTER'));
  }

  // Target on an objective
  const targetCentroid = getUnitCentroid(bestTarget);
  let orderTargetOnObj = false;
  if (targetCentroid !== null) {
    for (const objPos of objectives) {
      if (unitHasModelInControlRange(c, bestTarget, objPos)) {
        orderTargetOnObj = true;
        break;
      }
    }
  }
  if (getParam(m, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
    const oaoOn = unitOnAnyObjective(c, bestTarget, snapshot, objectives);
    if (oaoOn !== orderTargetOnObj) {
      c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] %s fight_order_target_on_objective old=%s new=%s',
        [dn(bestTarget, str(get(bestTarget, 'id', ''))), str(orderTargetOnObj), str(oaoOn)]));
    }
    orderTargetOnObj = oaoOn;
  }
  if (orderTargetOnObj) score += tAdd(terms, 'order_target_on_objective', getParam(m, 'FIGHT_ORDER_TARGET_ON_OBJ'));

  // Vulnerability: incoming damage from every engaged enemy
  let incomingDamage = 0.0;
  for (const entry of engagedEntries) incomingDamage += estimateMeleeDamage(c, entry.enemy_unit, unit, snapshot);
  const ourRemainingWounds = calculateKillThreshold(unit);
  if (ourRemainingWounds > 0 && incomingDamage >= ourRemainingWounds * getParam(m, 'SURVIVAL_LETHAL_THRESHOLD')) {
    score += tAdd(terms, 'order_likely_to_die', getParam(m, 'FIGHT_ORDER_LIKELY_TO_DIE'));
    c.log(gdFormat('AIDecisionMaker: T7-46   %s: +3.0 vulnerability (%.1f incoming vs %.0f HP)', [unitName, incomingDamage, ourRemainingWounds]));
  } else if (ourRemainingWounds > 0 && incomingDamage >= ourRemainingWounds * getParam(m, 'SURVIVAL_SEVERE_THRESHOLD')) {
    score += tAdd(terms, 'order_badly_hurt', getParam(m, 'FIGHT_ORDER_BADLY_HURT'));
  }

  // Massive overkill
  if (bestTargetRemainingWounds > 0 && bestTargetDamage > bestTargetRemainingWounds * 2.5) {
    score += tAdd(terms, 'order_overkill', -getParam(m, 'FIGHT_ORDER_MASSIVE_OVERKILL'));
  }

  // AI-GAP-4: melee offensive multipliers
  const allUnits = get(snapshot, 'units', {}) as { [id: string]: Dict };
  const meleeMult = getOffensiveMultiplierMelee(c.abilityEffects, unitId, unit, allUnits);
  if (meleeMult > 1.0) score = tMul(terms, 'order_melee_buffs', score, meleeMult);

  // T7-41: round strategy x army archetype
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1));
  const strategy = applyArmyArchetypeToStrategy(getRoundStrategyModifiers(c, gdInt(battleRound)), getArmyStrategyModifiers(c, snapshot, player));
  score = tMul(terms, 'order_round_aggression', score, strategy.aggression);

  if (score < 0.0) tAdd(terms, 'fight_floor_zero', -score);
  return gdMax(0.0, score);
}

// =============================================================================
// Sweeping Advance / Acrobatic Escape (:29059-29175)
// =============================================================================

/** Vector2(model.position.x, model.position.y) with Godot's 0 defaults. */
function rawPos(model: unknown): V {
  const p = get(model, 'position', {});
  return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
}

/** _find_nearest_enemy_model_pos: Vector2.ZERO when none. */
export function findNearestEnemyModelPos(pos: V, enemies: readonly Dict[]): V {
  let nearestPos = vec(0, 0);
  let nearestDist = Infinity;
  for (const enemy of enemies) {
    for (const model of get(enemy, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const enemyPos = rawPos(model);
      const d = dist(pos, enemyPos);
      if (d < nearestDist) {
        nearestDist = d;
        nearestPos = enemyPos;
      }
    }
  }
  return nearestPos;
}

/** Fall Back: each alive model straight away from the nearest enemy model (none at (0, 0) = no move). */
/**
 * GODOT DEFECT AI2-F4: _compute_sweeping_advance_action / _compute_acrobatic_escape_action add `dir * move_distance` to a
 * pixel position, with move_distance in inches (AIDecisionMaker.gd:29086, :29132, :29166): the AI's Sweeping Advance and
 * Acrobatic Escape moves are 6 px (0.15"), not 6". Fixed: the distance in board px (x 40 px per inch), capped as before.
 */
function escapeMovePx(c: FightAiContext, moveDistance: number): number {
  return godotDefect(c.engine, 'AI2-F4') ? moveDistance : moveDistance * PIXELS_PER_INCH; // GODOT DEFECT AI2-F4 fixed
}

function fallBackMovements(snapshot: Dict, models: readonly Dict[], player: number, moveDistance: number): Dict {
  const movements: Dict = {};
  const enemies = Object.values(getEnemyUnits(snapshot, player));
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    if (!truthy(get(model, 'alive', true))) continue;
    const pos = rawPos(model);
    const nearestEnemyPos = findNearestEnemyModelPos(pos, enemies);
    if (nearestEnemyPos.x !== 0 || nearestEnemyPos.y !== 0) {
      const awayDir = normalized(sub(pos, nearestEnemyPos));
      movements[str(i)] = add(pos, mulS(awayDir, moveDistance));
    }
  }
  return movements;
}

/**
 * _compute_sweeping_advance_action: in engagement a Fall Back away from the
 * nearest enemy, otherwise a Normal Move toward the nearest objective.
 */
export function computeSweepingAdvanceAction(c: FightAiContext, snapshot: Dict, unitId: string, player: number, inEngagement: boolean, moveDistance: number): Dict {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Unit;
  if (isEmpty(unit)) return { type: 'DECLINE_SWEEPING_ADVANCE', unit_id: unitId, _ai_description: 'Decline Sweeping Advance (unit not found)' };

  const unitName = dn(unit, unitId);
  const models = get(unit, 'models', []) as Dict[];

  if (inEngagement) {
    // GODOT DEFECT AI2-F4: the Fall Back distance (inches) used as px; fixed: escapeMovePx
    const movements = fallBackMovements(snapshot, models, player, escapeMovePx(c, moveDistance));
    return {
      type: 'SWEEPING_ADVANCE',
      unit_id: unitId,
      movements,
      player,
      _ai_description: gdFormat('%s uses Sweeping Advance — Fall Back (%.0f")', [unitName, moveDistance]),
    };
  }

  const objectives = get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];
  if (objectives.length === 0) {
    return { type: 'DECLINE_SWEEPING_ADVANCE', unit_id: unitId, _ai_description: gdFormat('%s declines Sweeping Advance (no objectives)', [unitName]) };
  }

  let unitCenter = vec(0, 0);
  let aliveCount = 0;
  for (const model of models) {
    if (truthy(get(model, 'alive', true))) {
      unitCenter = add(unitCenter, rawPos(model));
      aliveCount += 1;
    }
  }
  if (aliveCount > 0) unitCenter = divS(unitCenter, aliveCount);

  // GODOT DEFECT AI2-F1: objectives carry `position`, not top-level x / y, so
  // every objective reads as (0, 0) and the Normal Move heads for the board corner.
  // Fixed: the objective's `position` (top-level x / y as the fallback).
  const objPosFixed = !godotDefect(c.engine, 'AI2-F1');
  let nearestObjPos = vec(0, 0);
  let nearestDist = Infinity;
  for (const obj of objectives) {
    const op = objPosFixed ? (get(obj, 'position', null) as Dict | null) : null;
    const objPos = op !== null && typeof op === 'object'
      ? vec(gdFloat(get(op, 'x', 0)), gdFloat(get(op, 'y', 0)))
      : vec(gdFloat(get(obj, 'x', 0)), gdFloat(get(obj, 'y', 0)));
    const d = dist(unitCenter, objPos);
    if (d < nearestDist) {
      nearestDist = d;
      nearestObjPos = objPos;
    }
  }

  const movements: Dict = {};
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    if (!truthy(get(model, 'alive', true))) continue;
    const pos = rawPos(model);
    const dirToObj = normalized(sub(nearestObjPos, pos));
    const distToObj = dist(pos, nearestObjPos);
    // GODOT DEFECT AI2-F4: the Normal Move distance (inches) used as px; fixed: escapeMovePx (capped at the objective)
    const actualMove = gdMin(escapeMovePx(c, moveDistance), distToObj);
    movements[str(i)] = add(pos, mulS(dirToObj, actualMove));
  }

  return {
    type: 'SWEEPING_ADVANCE',
    unit_id: unitId,
    movements,
    player,
    _ai_description: gdFormat('%s uses Sweeping Advance — Normal Move toward objective (%.0f")', [unitName, moveDistance]),
  };
}

/** _compute_acrobatic_escape_action: Fall Back directly away from the nearest enemy. */
export function computeAcrobaticEscapeAction(c: FightAiContext, snapshot: Dict, unitId: string, player: number, moveDistance: number): Dict {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Unit;
  if (isEmpty(unit)) return { type: 'DECLINE_ACROBATIC_ESCAPE', unit_id: unitId, _ai_description: 'Decline Acrobatic Escape (unit not found)' };
  const unitName = dn(unit, unitId);
  // GODOT DEFECT AI2-F4: the D6" (inches) used as px; fixed: escapeMovePx
  const movements = fallBackMovements(snapshot, get(unit, 'models', []) as Dict[], player, escapeMovePx(c, moveDistance));
  return {
    type: 'ACROBATIC_ESCAPE',
    unit_id: unitId,
    movements,
    player,
    _ai_description: gdFormat('%s uses Acrobatic Escape — Fall Back (D6 = %.0f")', [unitName, moveDistance]),
  };
}


/** The FIGHT phase plug-in (driver/interfaces.ts): _decide_fight. */
/**
 * `available`: FightPhase.get_available_actions as Godot's AIPlayer reads it — without the engine's
 * EPIC CHALLENGE / COUNTER-OFFENSIVE offer stand-ins. AIPlayer answers those offers through their
 * signals (src/driver/reactive.ts); when that answer is refused (g25 #786: COUNTER-OFFENSIVE on a
 * unit ARMOUR OF CONTEMPT already targeted this phase, 15.01) Godot's main loop goes on with the
 * next selection, never a DECLINE of its own.
 */
export const fightPlugin: PhasePlugin = { phase: Phase.FIGHT, owner: 'AI2', decide: decideFight, available: (ctx, state) => fightGodotAvailableActions(ctx, state) };
