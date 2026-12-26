// Command Re-roll on a paused attack (checklist 2.6, RulesEngine.gd:1066-1258):
// staged_die_already_rerolled, reroll_hit_die, reroll_wound_die. They operate
// on the pause payloads (hit_context / wound_context, kept by the phases in
// phase_state.attack.pending) and mutate them in place like Godot; the
// caller spends the CP (StratagemManager, item 2.8) before calling.

import { get, gdIntOf, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import type { DiceRng } from '../rules/dice.ts';
import { rollSustainedHits } from '../rules/dice.ts';
import { HitModifier, WoundModifier } from '../rules/modifiers.ts';
import { evaluateHitRoll, evaluateWoundRoll } from './sequence.ts';
import type { AttackEnv } from './env.ts';
import * as F from './faction.ts';
import { prepareMeleeSaveResolution, prepareSaveResolution } from './save-data.ts';

/** RulesEngine.staged_die_already_rerolled (r5:F7: a die is never re-rolled twice). */
export function stagedDieAlreadyRerolled(context: Dict, stage: string, dieIndex: number): boolean {
  const evals = (get(context, stage === 'hits' ? 'hit_evals' : 'wound_evals', []) ?? []) as Dict[];
  if (dieIndex < 0 || dieIndex >= evals.length) return false;
  return truthy(get(evals[dieIndex], 'rerolled', false));
}

/** RulesEngine.reroll_hit_die: re-roll one hit die and re-tally (Dakkastorm; Sustained Hits only when the crit count changed). */
export function rerollHitDie(hitContext: Dict, dieIndex: number, rng: DiceRng): Dict {
  if (truthy(get(hitContext, 'is_torrent', false))) return { success: false, error: 'Torrent weapons make no hit roll to re-roll' };
  if (truthy(get(hitContext, 'no_hit_rerolls', false))) return { success: false, error: 'Indirect shooting: hit rolls cannot be re-rolled (10.07)' };
  const evals = (get(hitContext, 'hit_evals', []) ?? []) as Dict[];
  if (dieIndex < 0 || dieIndex >= evals.length) return { success: false, error: gdFormat('Invalid hit die index %d', [dieIndex]) };
  if (truthy(get(evals[dieIndex], 'rerolled', false))) return { success: false, error: 'That hit die has already been re-rolled — a dice can never be re-rolled more than once' };
  const oldCrits = gdIntOf(get(hitContext, 'critical_hits', 0));
  const bsPer = (get(hitContext, 'bs_per_attack', []) ?? []) as number[];
  const attackBs = dieIndex < bsPer.length ? gdIntOf(bsPer[dieIndex]) : gdIntOf(get(hitContext, 'bs', 4));
  let mods = gdIntOf(get(hitContext, 'hit_modifiers', 0)) & ~(HitModifier.REROLL_ONES | HitModifier.REROLL_FAILED | HitModifier.REROLL_NON_CRIT);
  const fd = (get(hitContext, 'ork11e_fd_plus_one', []) ?? []) as boolean[];
  if (dieIndex < fd.length && fd[dieIndex]) mods |= HitModifier.PLUS_ONE;
  const newRaw = rng.rollD6(1)[0];
  // I-6 fixed: the die's own Conversion threshold when the hit stage recorded one per attack.
  const critPer = (get(hitContext, 'critical_hit_threshold_per_attack', []) ?? []) as number[];
  const crit = dieIndex < critPer.length ? gdIntOf(critPer[dieIndex]) : gdIntOf(get(hitContext, 'critical_hit_threshold', 6));
  const ev = evaluateHitRoll(newRaw, attackBs, mods, crit, rng, gdIntOf(get(hitContext, 'hit_fail_band', 1)));
  const old = evals[dieIndex];
  evals[dieIndex] = { raw: newRaw, final: ev.final_roll, is_hit: ev.is_hit, is_crit: ev.is_crit, rerolled: true, reroll_from: gdIntOf(get(old, 'raw', 0)), reroll_to: newRaw };
  hitContext.hit_rolls[dieIndex] = newRaw;
  hitContext.modified_rolls[dieIndex] = ev.final_roll;
  let hits = 0;
  let crits = 0;
  let regular = 0;
  for (const e of evals) {
    if (truthy(get(e, 'is_hit', false))) {
      hits += 1;
      if (truthy(get(e, 'is_crit', false))) crits += 1;
      else regular += 1;
    }
  }
  if (!truthy(get(hitContext, 'is_melee', false)) && F.hasDakkastorm((get(hitContext, 'actor_unit', {}) ?? {}) as Dict) && regular > 0) {
    crits += regular;
    regular = 0;
  }
  hitContext.hits = hits;
  hitContext.critical_hits = crits;
  hitContext.regular_hits = regular;
  if (crits !== oldCrits) {
    const sr = rollSustainedHits(crits, (get(hitContext, 'sustained_data', { value: 0, is_dice: false }) ?? {}) as any, rng);
    hitContext.sustained_bonus_hits = sr.bonus_hits;
  }
  hitContext.total_hits_for_wounds = hits + gdIntOf(get(hitContext, 'sustained_bonus_hits', 0));
  const block: Dict = {
    context: truthy(get(hitContext, 'is_melee', false)) ? 'hit_roll_melee' : 'to_hit',
    threshold: str(get(hitContext, 'hit_threshold_display', `${str(get(hitContext, 'bs', 4))}+`)),
    rolls_raw: hitContext.hit_rolls,
    rolls_modified: hitContext.modified_rolls,
    rerolls: get(hitContext, 'reroll_data', []),
    successes: hits,
    target_unit_id: str(get(hitContext, 'target_unit_id', '')),
    critical_hits: crits,
    sustained_bonus_hits: gdIntOf(get(hitContext, 'sustained_bonus_hits', 0)),
    total_hits_for_wounds: hitContext.total_hits_for_wounds,
    modifier_ledger: get(hitContext, 'modifier_ledger', []),
    command_rerolled_index: dieIndex,
  };
  return {
    success: true,
    hit_context: hitContext,
    dice_block: block,
    old_value: get(old, 'raw', 0),
    new_value: newRaw,
    old_display: get(old, 'final', get(old, 'raw', 0)),
    new_display: ev.final_roll,
  };
}

/** RulesEngine.reroll_wound_die: re-roll one wound die, re-tally and rebuild save_data. */
export function rerollWoundDie(env: AttackEnv, woundContext: Dict, dieIndex: number, board: Dict, rng: DiceRng): Dict {
  const evals = (get(woundContext, 'wound_evals', []) ?? []) as Dict[];
  if (dieIndex < 0 || dieIndex >= evals.length) return { success: false, error: gdFormat('Invalid wound die index %d', [dieIndex]) };
  if (truthy(get(evals[dieIndex], 'rerolled', false))) return { success: false, error: 'That wound die has already been re-rolled — a dice can never be re-rolled more than once' };
  const mods = gdIntOf(get(woundContext, 'wound_modifiers', 0)) & ~(WoundModifier.REROLL_ONES | WoundModifier.REROLL_FAILED | WoundModifier.REROLL_ONES_TWOS);
  const newRaw = rng.rollD6(1)[0];
  const ev = evaluateWoundRoll(newRaw, mods, gdIntOf(get(woundContext, 'wound_threshold', 4)), gdIntOf(get(woundContext, 'critical_wound_threshold', 6)), rng);
  const old = evals[dieIndex];
  evals[dieIndex] = { raw: newRaw, is_wound: ev.is_wound, is_crit: ev.is_crit, auto_fail: ev.auto_fail, rerolled: true, reroll_from: gdIntOf(get(old, 'raw', 0)), reroll_to: newRaw };
  woundContext.wound_rolls[dieIndex] = newRaw;
  const hasDev = truthy(get(woundContext, 'weapon_has_devastating_wounds', false));
  let fromRolls = 0;
  let crit = 0;
  let regular = 0;
  let allCrit = 0;
  for (const e of evals) {
    if (truthy(get(e, 'auto_fail', false))) continue;
    if (truthy(get(e, 'is_wound', false))) {
      fromRolls += 1;
      if (truthy(get(e, 'is_crit', false))) allCrit += 1;
      if (hasDev && truthy(get(e, 'is_crit', false))) crit += 1;
      else regular += 1;
    }
  }
  const autoWounds = gdIntOf(get(woundContext, 'auto_wounds', 0));
  regular += autoWounds;
  const woundsCaused = autoWounds + fromRolls;
  const devData = { has_devastating_wounds: hasDev, critical_wounds: crit, regular_wounds: regular };
  let precisionData: Dict = {};
  if (truthy(get(woundContext, 'weapon_has_precision', false))) {
    const ch = gdIntOf(get(woundContext, 'critical_hits', 0));
    precisionData = { has_precision: true, critical_hits: ch, precision_wounds: Math.min(ch, woundsCaused) };
  }
  let saveData: Dict = {};
  if (woundsCaused > 0) {
    if (truthy(get(woundContext, 'is_melee', false))) {
      saveData = prepareMeleeSaveResolution(env, woundsCaused, str(get(woundContext, 'target_unit_id', '')), str(get(woundContext, 'actor_unit_id', '')), get(woundContext, 'weapon_profile', {}), board, devData, precisionData);
    } else {
      saveData = prepareSaveResolution(env, woundsCaused, str(get(woundContext, 'target_unit_id', '')), str(get(woundContext, 'actor_unit_id', '')), get(woundContext, 'weapon_profile', {}), board, devData, get(woundContext, 'melta_data', {}), precisionData);
    }
  }
  const block: Dict = {
    context: truthy(get(woundContext, 'is_melee', false)) ? 'wound_roll_melee' : 'to_wound',
    threshold: `${str(get(woundContext, 'wound_threshold', 4))}+`,
    rolls_raw: woundContext.wound_rolls,
    successes: woundsCaused,
    critical_wounds: crit,
    regular_wounds: regular,
    modifier_ledger: get(woundContext, 'modifier_ledger', []),
    command_rerolled_index: dieIndex,
  };
  return {
    success: true,
    wound_context: woundContext,
    dice_block: block,
    wounds_caused: woundsCaused,
    critical_wounds: crit,
    regular_wounds: regular,
    all_critical_wounds: allCrit,
    save_data: saveData,
    old_value: get(old, 'raw', 0),
    new_value: newRaw,
  };
}
