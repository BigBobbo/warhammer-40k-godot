// Reactive charge / fight windows of AIDecisionMaker.gd: Epic Challenge
// (:26754), Fire Overwatch (:27312, reached from _decide_charge's window branch),
// Tank Shock / Crushing Impact (:27409), Counteroffensive (:27547 with the
// FIX_CO_NEXT_PICK helpers :27710-27737), Heroic Intervention (:27760-28039),
// the Command Re-roll on a charge roll (:28091). Called by the driver's
// reactive handlers (AIPlayer.gd:1241-1869) and by decideCharge / decideFight.
//
// StratagemManager reads (CP cost from the live definition, the 11e Heroic
// Intervention eligibility, Tank Shock targets) go to the engine's stratagem
// module over the live state (c.gameState.state), as Godot reads the autoload.

import { gdFormat, intDiv, str } from '@w40k/engine/compat';
import { getStratagem, heroicInterventionEligibleUnits11e, tankShockEligibleTargets } from '@w40k/engine/stratagems';
import { godotDefect } from '@w40k/engine/engine';
import { closestHiTarget11e } from '@w40k/engine/phases/charge';
import { NotPortedError, type AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep, recordChoice, tAdd, tMul } from '../records.ts';
import { dn, getEnemyUnits, unitHasMeleeWeapons, PIXELS_PER_INCH } from '../util.ts';
import { estimateMeleeDamage, getAliveModels, getClosestModelDistanceInches, getModelPosition, getTargetWoundsPerModel } from '../eval/damage.ts';
import { countUnitRangedShots, estimateUnitRemainingWounds, estimateUnitValue, getEngagingEnemyUnits } from '../eval/melee.ts';
import { ceili, dist } from '@w40k/engine/compat';
import { chargeRollNeeded, chargeSuccessProbability } from '../phases/charge.ts';

type Unit = Dict;
const unitsOf = (s: Dict): Dict => get(s, 'units', {}) as Dict;

/** _get_player_cp_from_snapshot */
export function cpOf(snapshot: Dict, player: number): number {
  return gdInt(get(get(get(snapshot, 'players', {}), String(player), {}), 'cp', 0));
}

/** _get_stratagem_cp_cost: the live definition's cp_cost, else the default. */
export function stratagemCpCost(c: AiContext, id: string, dflt = 1): number {
  const s = getStratagem(c.engine, c.gameState.state as never, id);
  if (isEmpty(s)) return dflt;
  return gdInt(get(s, 'cp_cost', dflt));
}

// ------------------------------------------------------------------ epic challenge

/** evaluate_epic_challenge: USE_EPIC_CHALLENGE or {} (decline). */
export function evaluateEpicChallenge(c: AiContext, player: number, unitId: string, snapshot: Dict): Dict {
  const m = c.mem;
  const unit = get(unitsOf(snapshot), unitId, {}) as Unit;
  if (isEmpty(unit)) return {};
  const name = dn(unit, unitId);
  const cp = cpOf(snapshot, player);
  const cost = stratagemCpCost(c, 'epic_challenge_11e', 1);
  if (cp < cost) {
    addThinkingStep(m, gdFormat('Epic Challenge for %s: no CP (%d) — declining', [name, cp]));
    return {};
  }
  const enemies = getEnemyUnits(snapshot, player);
  const engaging = getEngagingEnemyUnits(unit, unitId, enemies);
  let bestName = '', bestValue = 0.0, bestDmg = 0.0;
  for (const entry of engaging) {
    // Godot iterates `for enemy in engaging` over {enemy_id, enemy_unit} dicts and
    // then searches `enemies[eid] == enemy`: a unit dict never equals the entry
    // dict, so enemy_id stays "" and every entry is skipped.
    // GODOT DEFECT AI2-1 (.llm/godot-defects-copied.md): Epic Challenge never finds an attached character; copied.
    // Fixed: the entry's own enemy_id / enemy_unit, and the attached CHARACTERs read off that unit.
    const fixed = !godotDefect(c.engine, 'AI2-1');
    let enemyId = '';
    if (fixed) enemyId = str(get(entry, 'enemy_id', ''));
    else {
      for (const eid of Object.keys(enemies)) {
        if (enemies[eid] === (entry as unknown)) {
          enemyId = eid;
          break;
        }
      }
    }
    if (enemyId === '') continue;
    const holder = fixed ? (get(entry, 'enemy_unit', {}) as Dict) : (entry as unknown as Dict);
    const attached = get(get(holder, 'attachment_data', {}), 'attached_characters', []) as unknown[];
    for (const cid of attached) {
      const cu = get(unitsOf(snapshot), str(cid), {}) as Unit;
      if (isEmpty(cu) || getAliveModels(cu).length === 0) continue;
      const cn = dn(cu, cid);
      const dmg = estimateMeleeDamage(c, unit, cu, snapshot);
      const pts = gdFloat(get(get(cu, 'meta', {}), 'points', 0));
      const hp = estimateUnitRemainingWounds(cu);
      const value = (dmg / Math.max(1.0, hp)) * (1.0 + pts / 100.0);
      addThinkingStep(m, gdFormat('Epic Challenge check: %s could strike %s directly (~%.1f dmg vs %.0f W, %d pts) — value %.2f', [name, cn, dmg, hp, Math.trunc(pts), value]));
      if (value > bestValue) {
        bestValue = value;
        bestName = cn;
        bestDmg = dmg;
      }
    }
  }
  if (bestValue >= 0.8 && bestDmg >= 2.0) {
    addThinkingStep(m, gdFormat('Using EPIC CHALLENGE: %s targets %s with [PRECISION] melee (value %.2f)', [name, bestName, bestValue]));
    return { type: 'USE_EPIC_CHALLENGE', unit_id: unitId, cp_cost: cost, _ai_description: gdFormat('AI uses EPIC CHALLENGE — %s strikes at %s directly', [name, bestName]) };
  }
  if (bestValue > 0.0) {
    addThinkingStep(m, gdFormat('Declining Epic Challenge: best value %.2f below 0.8 (or damage %.1f too low) — not worth %d CP', [bestValue, bestDmg, cost]));
  }
  return {};
}

// ------------------------------------------------------------------ fire overwatch

function declineFireOverwatch(player: number): Dict {
  return { type: 'DECLINE_FIRE_OVERWATCH', player, _ai_description: 'AI declines Fire Overwatch' };
}

/** evaluate_fire_overwatch */
export function evaluateFireOverwatch(c: AiContext, defending: number, eligible: readonly unknown[], enemyUnitId: string, snapshot: Dict): Dict {
  const m = c.mem;
  const cp = cpOf(snapshot, defending);
  if (cp < 2) {
    addThinkingStep(m, gdFormat("Declining Fire Overwatch: only %d CP — snap shots (6s only) aren't worth my last CP", [cp]));
    return declineFireOverwatch(defending);
  }
  const enemy = get(unitsOf(snapshot), enemyUnitId, {}) as Unit;
  if (isEmpty(enemy)) return declineFireOverwatch(defending);
  const enemyValue = estimateUnitValue(enemy);
  let bestId = '', bestName = '', bestHits = 0.0;
  const scored: Dict[] = [];
  for (const entry of eligible) {
    let uid = '', uname = '';
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      uid = get(entry, 'unit_id', '') as string;
      uname = get(entry, 'unit_name', uid) as string;
    } else if (typeof entry === 'string') {
      uid = entry;
      uname = entry;
    }
    const unit = get(unitsOf(snapshot), uid, {}) as Unit;
    if (isEmpty(unit)) continue;
    const shots = countUnitRangedShots(unit);
    const hits = shots / 6.0;
    scored.push({
      description: `Overwatch with ${uname}`, score: hits, key: str(uid), eligible: hits >= 0.5 && enemyValue >= 2.0,
      score_breakdown: { ow_shots: shots, ow_expected_hits: hits, ow_target_value: enemyValue },
    });
    if (hits > bestHits) {
      bestHits = hits;
      bestId = uid;
      bestName = uname;
    }
  }
  const enemyName = dn(enemy, enemyUnitId);
  if (scored.length > 0) {
    const use = bestHits >= 0.5 && enemyValue >= 2.0 && bestId !== '';
    scored.push({ description: 'Decline (needs 0.5+ expected hits on a target worth 2+)', score: 0.5, key: 'decline', score_breakdown: { ow_hits_bar: 0.5, ow_value_bar: 2.0, ow_target_value: enemyValue } });
    recordChoice(m, 'fire_overwatch', use ? bestId : '', `Overwatch at ${enemyName}`, scored, use ? bestId : 'decline', { phase: 'overwatch' });
  }
  if (bestHits >= 0.5 && enemyValue >= 2.0 && bestId !== '') {
    addThinkingStep(m, gdFormat('Fire Overwatch with %s at %s: %.1f expected hits on snap 6s, target value %.1f — firing', [bestName, enemyName, bestHits, enemyValue]));
    return {
      type: 'USE_FIRE_OVERWATCH', unit_id: bestId, player: defending, cp_cost: stratagemCpCost(c, 'fire_overwatch_11e', 1),
      _ai_description: gdFormat('AI fires overwatch with %s at %s (%.1f expected hits)', [bestName, enemyName, bestHits]),
    };
  }
  if (bestId !== '') {
    if (bestHits < 0.5) addThinkingStep(m, gdFormat('Declining Fire Overwatch at %s: best shooter %s expects only %.1f snap hits — not worth 1 CP', [enemyName, bestName, bestHits]));
    else addThinkingStep(m, gdFormat('Declining Fire Overwatch at %s: target value %.1f too low to spend CP on', [enemyName, enemyValue]));
  }
  return declineFireOverwatch(defending);
}

// ------------------------------------------------------------------ tank shock (Crushing Impact, 11e 15.06)

/** evaluate_tank_shock */
export function evaluateTankShock(c: AiContext, player: number, vehicleId: string, snapshot: Dict): Dict {
  const m = c.mem;
  const cp = cpOf(snapshot, player);
  if (cp < 1) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no CP)' };
  const v = get(unitsOf(snapshot), vehicleId, {}) as Unit;
  if (isEmpty(v)) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no vehicle data)' };
  const vName = dn(v, vehicleId);
  const tough = gdInt(get(get(get(v, 'meta', {}), 'stats', {}), 'toughness', 4));
  const label = 'Crushing Impact';
  const dice = tough;
  const expMw = Math.min(dice / 3.0, 6.0);
  const expSelf = dice / 6.0;
  const targets = tankShockEligibleTargets(snapshot as never, vehicleId);
  if (targets.length === 0) return { type: 'DECLINE_TANK_SHOCK', _ai_description: 'AI declines Tank Shock (no eligible targets)' };
  let bestId = '', bestName = '', bestScore = 0.0;
  for (const te of targets) {
    const tid = get(te, 'unit_id', '') as string;
    const tu = get(unitsOf(snapshot), tid, {}) as Unit;
    if (isEmpty(tu)) continue;
    const tName = get(te, 'unit_name', tid) as string;
    const wpm = getTargetWoundsPerModel(tu);
    const alive = getAliveModels(tu).length;
    let score = expMw - expSelf * 0.5;
    if (wpm <= 2) score *= 1.5;
    else if (wpm <= 3) score *= 1.2;
    if (alive <= 3) score *= 1.3;
    if (estimateUnitValue(tu) >= 5.0) score *= 1.2;
    if (score > bestScore) {
      bestScore = score;
      bestId = tid;
      bestName = tName;
    }
  }
  if (bestScore >= 1.0 && bestId !== '') {
    if (cp <= 1 && bestScore < 2.0) {
      addThinkingStep(m, gdFormat('Holding %s: value %.1f is decent but this is my last CP — keeping it for reactions', [label, bestScore]));
      return { type: 'DECLINE_TANK_SHOCK', _ai_description: `AI declines ${label} (saving last CP)` };
    }
    if (expSelf > 0.0) {
      addThinkingStep(m, gdFormat('%s with %s (T%d, %d dice): ~%.1f MW to %s vs ~%.1f MW to self — worth it', [label, vName, tough, dice, expMw, bestName, expSelf]));
    }
    c.log(gdFormat('AIDecisionMaker: %s — %s (T%d, %dD6) targeting %s (score: %.1f)', [label, vName, tough, dice, bestName, bestScore]));
    return {
      type: 'USE_TANK_SHOCK', actor_unit_id: vehicleId, cp_cost: stratagemCpCost(c, 'tank_shock', 1), payload: { target_unit_id: bestId },
      _ai_description: gdFormat('AI uses %s with %s on %s (T%d, %.1f expected MW)', [label, vName, bestName, tough, expMw]),
    };
  }
  addThinkingStep(m, gdFormat('Declining %s with %s: best value %.1f < 1.0 (%.1f MW expected%s)', [label, vName, bestScore, expMw, expSelf > 0.0 ? gdFormat(', %.1f self-MW risk', [expSelf]) : '']));
  return { type: 'DECLINE_TANK_SHOCK', _ai_description: `AI declines ${label} (low value)` };
}

// ------------------------------------------------------------------ counteroffensive

/** _are_units_close */
export function areUnitsClose(a: Unit, b: Unit, maxInches: number): boolean {
  const maxPx = maxInches * PIXELS_PER_INCH;
  for (const ma of get(a, 'models', []) as Dict[]) {
    if (!truthy(get(ma, 'alive', true))) continue;
    const pa = getModelPosition(ma);
    if (pa === null) continue;
    for (const mb of get(b, 'models', []) as Dict[]) {
      if (!truthy(get(mb, 'alive', true))) continue;
      const pb = getModelPosition(mb);
      if (pb === null) continue;
      if (dist(pa, pb) <= maxPx) return true;
    }
  }
  return false;
}

/** _co_next_pick_waste_reason: needs the live FightSequencer (phase_state.fight.sequencer_11e). */
function coNextPickWasteReason(_c: AiContext, _player: number, _candidate: string, _board: Dict): string {
  throw new NotPortedError('phases (phase_state)', 'AIDecisionMaker._co_next_pick_waste_reason (FIX_CO_NEXT_PICK: live FightPhase.sequencer_11e queries)');
}

/** evaluate_counter_offensive */
export function evaluateCounterOffensive(c: AiContext, player: number, eligible: readonly Dict[], snapshot: Dict): Dict {
  const m = c.mem;
  const cp = cpOf(snapshot, player);
  const coCp = stratagemCpCost(c, 'counteroffensive_11e', 2);
  if (cp < coCp) {
    addThinkingStep(m, gdFormat('Declining Counteroffensive: costs %d CP, I have %d', [coCp, cp]));
    return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (insufficient CP: %d)', [cp]) };
  }
  if (eligible.length === 0) return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: 'AI declines Counter-Offensive (no eligible units)' };
  let bestId: unknown = '', bestName: unknown = '', bestScore = 0.0;
  for (const entry of eligible) {
    const uid = get(entry, 'unit_id', '');
    const uname = get(entry, 'unit_name', uid);
    const unit = get(unitsOf(snapshot), str(uid), {}) as Unit;
    if (isEmpty(unit)) continue;
    let score = 0.0;
    const kws = get(get(unit, 'meta', {}), 'keywords', []) as string[];
    score += unitHasMeleeWeapons(unit) ? 2.0 : 0.5;
    score += estimateUnitValue(unit) * 0.4;
    for (const kw of kws) {
      const up = str(kw).toUpperCase();
      if (up === 'CHARACTER') score += 2.5;
      else if (up === 'MONSTER') score += 1.5;
      else if (up === 'VEHICLE') score += 1.0;
    }
    const alive = getAliveModels(unit);
    const n = alive.length;
    const wpm = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'wounds', 1));
    if (n === 1 && wpm > 1) {
      const cw = get(alive[0], 'wounds', wpm);
      if (gdFloat(cw) <= intDiv(wpm, 2)) score += 2.0;
      else if (gdFloat(cw) < wpm) score += 1.0;
    }
    if (n >= 5) score += 1.0;
    else if (n >= 3) score += 0.5;
    let inRange = 0;
    const all = unitsOf(snapshot);
    for (const oid of Object.keys(all)) {
      const o = all[oid] as Unit;
      if (gdInt(get(o, 'owner', 0)) === player) continue;
      if (areUnitsClose(unit, o, 1.5)) inRange += 1;
    }
    if (inRange >= 2) score += 1.5;
    if (score > bestScore) {
      bestScore = score;
      bestId = uid;
      bestName = uname;
    }
  }
  if (bestId !== '' && getParam(m, 'FIX_CO_NEXT_PICK') >= 0.5) {
    const waste = coNextPickWasteReason(c, player, str(bestId), snapshot);
    if (waste !== '') {
      if (bestScore !== 0.0) c.log(gdFormat('AIDecisionMaker: [FIX_CO_NEXT_PICK] %s counteroffensive value old=%.2f new=0.00', [bestName, bestScore]));
      addThinkingStep(m, gdFormat('Declining Counteroffensive (%d CP): %s fights next without it — %s', [coCp, bestName, waste]));
      return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (%s fights next anyway: %s)', [bestName, waste]) };
    }
  }
  if (bestScore >= 3.0 && bestId !== '') {
    if (cp <= coCp && bestScore < 5.0) {
      addThinkingStep(m, gdFormat("Counteroffensive on %s scores %.1f — decent, but it's my last %d CP; holding for a bigger moment", [bestName, bestScore, cp]));
      c.log(gdFormat('AIDecisionMaker: Counter-Offensive — declining for %s (score: %.1f, saving CP)', [bestName, bestScore]));
      return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (saving CP, score: %.1f)', [bestScore]) };
    }
    addThinkingStep(m, gdFormat('Using COUNTEROFFENSIVE (%d CP): %s fights next before more of it dies (score %.1f)', [coCp, bestName, bestScore]));
    c.log(gdFormat('AIDecisionMaker: Counter-Offensive — %s fights next! (score: %.1f)', [bestName, bestScore]));
    return { type: 'USE_COUNTER_OFFENSIVE', unit_id: bestId, player, cp_cost: coCp, _ai_description: gdFormat('AI uses Counter-Offensive with %s (score: %.1f)', [bestName, bestScore]) };
  }
  if (bestId !== '') addThinkingStep(m, gdFormat('Declining Counteroffensive: best candidate %s scores %.1f < 3.0 — not worth %d CP', [bestName, bestScore, coCp]));
  c.log(gdFormat('AIDecisionMaker: Counter-Offensive — declining (best score: %.1f below threshold)', [bestScore]));
  return { type: 'DECLINE_COUNTER_OFFENSIVE', player, _ai_description: gdFormat('AI declines Counter-Offensive (low value, score: %.1f)', [bestScore]) };
}

// ------------------------------------------------------------------ heroic intervention (11e 15.11)

/** _hi_target_for_unit_11e: closest charged enemy within 12" (Leap to Defend), else closest within 6" (Into the Fray). */
export function hiTargetForUnit11e(unit: Unit, defending: number, snapshot: Dict): string {
  let leap = '', leapD = Infinity, fray = '', frayD = Infinity;
  const enemies = getEnemyUnits(snapshot, defending);
  for (const eid of Object.keys(enemies)) {
    const e = enemies[eid] as Unit;
    if (getAliveModels(e).length === 0) continue;
    const d = getClosestModelDistanceInches(unit, e);
    if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0 && d < leapD) {
      leapD = d;
      leap = eid;
    }
    if (d <= 6.0 && d < frayD) {
      frayD = d;
      fray = eid;
    }
  }
  return leap !== '' ? leap : fray;
}

/** _hi_enemy_value_mult */
export function hiEnemyValueMult(v: number): number {
  if (v >= 5.0) return 1.3;
  if (v <= 2.0) return 0.7;
  return 1.0;
}

/** _hi_mode_odds_11e (FIX_HI_CHARGE_ODDS) */
export function hiModeOdds11e(c: AiContext, unit: Unit, defending: number, snapshot: Dict, base: number): Dict {
  void c;
  let leapId = '', leapD = Infinity, frayId = '', frayD = Infinity;
  const enemies = getEnemyUnits(snapshot, defending);
  for (const eid of Object.keys(enemies)) {
    const e = enemies[eid] as Unit;
    if (getAliveModels(e).length === 0) continue;
    const d = getClosestModelDistanceInches(unit, e);
    if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0 && d < leapD) {
      leapD = d;
      leapId = eid;
    }
    if (d <= 6.0 && d < frayD) {
      frayD = d;
      frayId = eid;
    }
  }
  const units = unitsOf(snapshot);
  let out: Dict = { mode: '', ev: 0.0, p: 0.0, target_id: '', target_name: 'no enemy in reach', dist: Infinity };
  if (leapId !== '') {
    const p = chargeSuccessProbability(chargeRollNeeded(leapD));
    out = { mode: 'leap_to_defend', p, target_id: leapId, dist: leapD, ev: base * hiEnemyValueMult(estimateUnitValue(get(units, leapId, {}) as Unit)) * p };
  }
  if (frayId !== '') {
    const need = chargeRollNeeded(frayD);
    const p = ceili(need) <= 6 ? chargeSuccessProbability(need) : 0.0;
    const ev = base * hiEnemyValueMult(estimateUnitValue(get(units, frayId, {}) as Unit)) * p;
    if (str(out.mode) === '' || ev > gdFloat(out.ev)) out = { mode: 'into_the_fray', p, target_id: frayId, dist: frayD, ev };
  }
  if (str(out.target_id) !== '') out.target_name = dn(get(units, str(out.target_id), {}), str(out.target_id));
  return out;
}

/** evaluate_heroic_intervention (11e: the end-of-phase window, eligibility from StratagemManager 11e). */
export function evaluateHeroicIntervention(c: AiContext, defending: number, chargingUnitId: string, snapshot: Dict): Dict {
  const m = c.mem;
  const cp = cpOf(snapshot, defending);
  const hiCp = stratagemCpCost(c, 'heroic_intervention_11e', 1);
  if (cp < hiCp) {
    addThinkingStep(m, gdFormat('Declining Heroic Intervention: %d CP available, costs %d', [cp, hiCp]));
    return { type: 'DECLINE_HEROIC_INTERVENTION', player: defending, _ai_description: 'AI declines Heroic Intervention (insufficient CP)' };
  }
  const eligible = heroicInterventionEligibleUnits11e(c.engine, c.gameState.state as never, defending);
  if (eligible.length === 0) return { type: 'DECLINE_HEROIC_INTERVENTION', player: defending, _ai_description: 'AI declines Heroic Intervention (no eligible units)' };
  const units = unitsOf(snapshot);
  let chargingValue = estimateUnitValue(get(units, chargingUnitId, {}) as Unit);
  let bestId: unknown = '', bestName: unknown = '', bestScore = 0.0;
  const scored: Dict[] = [];
  const oddsFix = getParam(m, 'FIX_HI_CHARGE_ODDS') >= 0.5;
  let bestMode = '';
  for (const entry of eligible) {
    const uid = get(entry, 'unit_id', '');
    const uname = get(entry, 'unit_name', uid);
    const unit = get(units, str(uid), {}) as Unit;
    if (isEmpty(unit)) continue;
    let score = 0.0;
    const kws = get(get(unit, 'meta', {}), 'keywords', []) as string[];
    if (!unitHasMeleeWeapons(unit)) {
      scored.push({ description: `${str(uname)} counter-charges (not considered: no melee weapons)`, score: 0.0, key: str(uid), eligible: false, score_breakdown: {} });
      continue;
    }
    const terms: Dict = {};
    score += tAdd(terms, 'hi_unit_value', estimateUnitValue(unit) * 0.5);
    for (const kw of kws) {
      const up = str(kw).toUpperCase();
      if (up === 'CHARACTER') score += tAdd(terms, 'hi_character', 2.0);
      else if (up === 'MONSTER') score += tAdd(terms, 'hi_monster', 1.0);
    }
    const base = score;
    let tgt = chargingUnitId;
    if (chargingUnitId === '') {
      tgt = hiTargetForUnit11e(unit, defending, snapshot);
      chargingValue = tgt !== '' ? estimateUnitValue(get(units, tgt, {}) as Unit) : 0.0;
    }
    if (chargingValue >= 5.0) score = tMul(terms, 'hi_enemy_value', score, 1.3);
    else if (chargingValue <= 2.0) score = tMul(terms, 'hi_enemy_value', score, 0.7);
    const bd: Dict = { ...terms, hi_charger_value: chargingValue };
    const tName = tgt !== '' ? dn(get(units, tgt, {}), tgt) : 'no enemy in reach';
    let desc = `${str(uname)} counter-charges ${tName}`;
    let mode = '';
    if (oddsFix) {
      const odds = hiModeOdds11e(c, unit, defending, snapshot, base);
      mode = str(odds.mode);
      const ev = gdFloat(odds.ev);
      if (ev !== score) c.log(gdFormat('AIDecisionMaker: [FIX_HI_CHARGE_ODDS] %s heroic intervention value old=%.2f new=%.2f', [uname, score, ev]));
      tAdd(bd, 'hi_charge_odds', ev - score);
      bd.hi_charge_probability = gdFloat(odds.p);
      if (mode !== '') desc = gdFormat('%s counter-charges %s (%s, %.0f%% to reach it)', [uname, str(odds.target_name), mode, gdFloat(odds.p) * 100.0]);
      score = ev;
    }
    scored.push({ description: desc, score, key: str(uid), score_breakdown: bd });
    if (score > bestScore) {
      bestScore = score;
      bestId = uid;
      bestName = uname;
      bestMode = mode;
    }
  }
  const bar = cp <= hiCp ? 4.0 : 2.0;
  if (scored.length > 0) {
    const use = bestId !== '' && bestScore >= 2.0 && !(cp <= hiCp && bestScore < 4.0);
    scored.push({
      description: 'Decline (save the CP)' + (cp <= hiCp ? ' — it would be the last CP' : ''), score: bar, key: 'decline',
      score_breakdown: { use_threshold: bar, cp_available: cp },
    });
    recordChoice(m, 'heroic_intervention', use ? str(bestId) : '', 'Heroic Intervention', scored, use ? str(bestId) : 'decline', { phase: 'charge' });
  }
  if (bestScore >= 2.0 && bestId !== '') {
    if (cp <= hiCp && bestScore < 4.0) {
      addThinkingStep(m, gdFormat("Holding Heroic Intervention: %s scores %.1f but it's my last CP — keeping it", [bestName, bestScore]));
      return { type: 'DECLINE_HEROIC_INTERVENTION', player: defending, _ai_description: 'AI declines Heroic Intervention (saving CP)' };
    }
    const action: Dict = {
      type: 'USE_HEROIC_INTERVENTION', player: defending, unit_id: bestId, cp_cost: hiCp,
      _ai_description: gdFormat('AI uses Heroic Intervention with %s (score: %.1f)', [bestName, bestScore]),
    };
    const bu = get(units, str(bestId), {}) as Unit;
    const enemies = getEnemyUnits(snapshot, defending);
    let chargedClose = false, anyClose = false;
    for (const eid of Object.keys(enemies)) {
      const e = enemies[eid] as Unit;
      if (getAliveModels(e).length === 0) continue;
      const d = getClosestModelDistanceInches(bu, e);
      if (d <= 6.0) anyClose = true;
      if (truthy(get(get(e, 'flags', {}), 'charged_this_turn', false)) && d <= 12.0) chargedClose = true;
    }
    let mode = chargedClose ? 'leap_to_defend' : anyClose ? 'into_the_fray' : 'leap_to_defend';
    if (oddsFix && bestMode !== '' && bestMode !== mode) {
      c.log(gdFormat('AIDecisionMaker: [FIX_HI_CHARGE_ODDS] %s heroic intervention mode old=%s new=%s', [bestName, mode, bestMode]));
      mode = bestMode;
    }
    // GODOT DEFECT AI2-HI-MODE: the mode is judged from the bodyguard unit's own models (_get_closest_model_distance_inches),
    // and with no enemy in reach it falls back to leap_to_defend; ChargePhase picks the target from the whole attached
    // group (closestHiTarget11e), so USE_HEROIC_INTERVENTION is refused ("No eligible charged enemy within 12""). Fixed:
    // the engine's own target test picks a mode that has a target, else the AI declines instead of sending it.
    if (!godotDefect(c.engine, 'AI2-HI-MODE')) {
      const leapOk = closestHiTarget11e(snapshot as never, str(bestId), defending, 12.0, true) !== '';
      const frayOk = closestHiTarget11e(snapshot as never, str(bestId), defending, 6.0, false) !== '';
      const fixedMode = (mode === 'leap_to_defend' ? leapOk : frayOk) ? mode : leapOk ? 'leap_to_defend' : frayOk ? 'into_the_fray' : '';
      if (fixedMode === '') {
        c.log(gdFormat('AIDecisionMaker: [AI2-HI-MODE] %s has no Heroic Intervention target in either mode — declining', [bestName]));
        addThinkingStep(m, gdFormat('Declining Heroic Intervention: %s has no enemy in reach (no charger within 12", no enemy within 6")', [bestName]));
        return { type: 'DECLINE_HEROIC_INTERVENTION', player: defending, _ai_description: 'AI declines Heroic Intervention (no target in reach)' };
      }
      if (fixedMode !== mode) c.log(gdFormat('AIDecisionMaker: [AI2-HI-MODE] %s heroic intervention mode %s -> %s', [bestName, mode, fixedMode]));
      mode = fixedMode;
    }
    action.mode = mode;
    addThinkingStep(m, gdFormat('Heroic Intervention with %s: mode %s (%s)', [bestName, mode, mode === 'leap_to_defend' ? 'a charger is within 12"' : 'enemy within 6", roll capped at 6']));
    c.log(gdFormat('AIDecisionMaker: Heroic Intervention — %s counter-charges (score: %.1f)', [bestName, bestScore]));
    return action;
  }
  if (bestId !== '') addThinkingStep(m, gdFormat('Declining Heroic Intervention: best counter-charger %s scores %.1f < 2.0', [bestName, bestScore]));
  return { type: 'DECLINE_HEROIC_INTERVENTION', player: defending, _ai_description: 'AI declines Heroic Intervention (low value)' };
}

// ------------------------------------------------------------------ command re-roll on a charge roll

/** evaluate_command_reroll_charge */
export function evaluateCommandRerollCharge(c: AiContext, player: number, rolled: number, required: number, snapshot: Dict): boolean {
  const m = c.mem;
  if (rolled >= required) {
    addThinkingStep(m, gdFormat('Charge roll %d already reaches the %d" needed — no re-roll', [rolled, required]));
    return false;
  }
  const chance = chargeSuccessProbability(required) * 100.0;
  if (required > 10) {
    addThinkingStep(m, gdFormat('Failed charge (%d vs %d") — re-roll only succeeds %.0f%% of the time; keeping the CP', [rolled, required, chance]));
    return false;
  }
  const gap = required - rolled;
  if (gap <= 2 && required <= 9) {
    addThinkingStep(m, gdFormat('Command Re-roll on the charge: rolled %d, need %d — %.0f%% to make it on the re-roll', [rolled, required, chance]));
    return true;
  }
  if (rolled <= 4 && required <= 9) {
    addThinkingStep(m, gdFormat('Command Re-roll on the charge: %d was a bad roll and %d" is makeable (%.0f%%)', [rolled, required, chance]));
    return true;
  }
  const cp = cpOf(snapshot, player);
  if (cp >= 3 && required <= 9) {
    addThinkingStep(m, gdFormat('Command Re-roll on the charge: %d CP banked, %.0f%% odds — taking the shot', [cp, chance]));
    return true;
  }
  addThinkingStep(m, gdFormat('Letting the failed charge stand (rolled %d vs %d"): odds %.0f%% and only %d CP left', [rolled, required, chance, cp]));
  return false;
}
