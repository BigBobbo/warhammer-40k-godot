// SWDetachments11e.gd / SWEnhancements11e.gd hook registrations (session Z3b).

import type { CodexHooks, HookEnv } from '../hooks.ts';
import type { Dict } from '../common.ts';
import { applyListBuild as swEnhApplyListBuild } from '../../data/army/listbuild/sw-enhancements.ts';
import * as D from './detachments.ts';

/** Register the SWDetachments11e / SWEnhancements11e implementations. */
export function registerSwDetachments(codex: CodexHooks): CodexHooks {
  const S = 'SWDetachments11e';
  codex.register('sw_detachment_cp_discount', (env, player, sid, target) => D.stratagemCpDiscount(env.state, player, sid, target), `${S}.stratagem_cp_discount`);
  codex.register('sw_detachment_record_cp_discount', (env, disc) => D.recordCpDiscount(env, disc), `${S}.record_cp_discount`);
  codex.register('stratagem_override', (env, player, sid, target) => D.stratagemOverride(env.state, player, sid, target), `${S}.stratagem_override`);
  codex.register('record_stratagem_override', (env, ov) => (ov?.sw11e ? D.recordStratagemOverride(env, ov) : []), `${S}.record_stratagem_override`);
  codex.register('advance_roll_bonus', (env, u) => D.advanceRollBonus(env.state, u as Dict), `${S}.advance_roll_bonus`);
  codex.register('charge_roll_bonus', (env, u) => D.chargeRollBonus(env.state, u as Dict), `${S}.charge_roll_bonus`);
  codex.register('howling_onslaught_available', (env, player) => D.howlingOnslaughtAvailable(env.state, player), `${S}.howling_onslaught_available`);
  codex.register('command_actions', (env, player) => D.commandActions(env.state, player), `${S}.command_actions`);
  codex.register('use_howling_onslaught_diffs', (env, player) => D.useHowlingOnslaughtDiffs(env, player), `${S}.use_howling_onslaught_diffs`);
  codex.register('on_command_phase_start', (env, player) => D.onCommandPhaseStart(env, player), `${S}.on_command_phase_start`);
  codex.register('merge_attack_mods', (env, m, actor, target, _wp, isMelee) => void D.mergeAttackMods(env.state, m, actor, target, isMelee), `${S}.merge_attack_mods`);
  codex.register('melee_lance_source', (env, attacker) => D.meleeLanceSource(env.state, attacker), `${S}.melee_lance_source`);
  codex.register('charge_reroll_source', (env, u) => D.chargeRerollSource(env.state, u), `${S}.charge_reroll_source`);
  codex.register('move_bonus_inches', (env, u) => D.moveBonusInches(env.state, u), `${S}.move_bonus_inches`);
  codex.register('is_rule_offer_id', (_env, sid) => D.isRuleOfferId(sid), `${S}.is_rule_offer_id`);
  codex.register('window_offers', (env, player, windowId) => D.windowOffers(env.state, player, windowId), `${S}.window_offers`);
  codex.register('use_rule_offer', (env, player, sid, target, ctx) => (D.isRuleOfferId(sid) ? D.useRuleOffer(env, player, sid, target, ctx) : undefined), `${S}.use_rule_offer`);
  codex.register('validate_army', (_env, armyData) => D.validateArmy(armyData), `${S}.validate_army`);
  codex.register('live_army_problems', (env, player) => D.liveArmyProblems(env.state, player), `${S}.live_army_problems`);

  const E = 'SWEnhancements11e';
  codex.register('apply_list_build', (_e: HookEnv, uid: string, u: Dict, dets?: unknown) => void swEnhApplyListBuild(uid, u, Array.isArray(dets) ? dets.map(String) : []), `${E}.apply_list_build`);
  codex.register('leader_extras', (env, character) => D.leaderExtras(env.state, character), `${E}.leader_extras`);
  codex.register('attach_block_reason', (env, character, bodyguard) => D.attachBlockReason(env.state, character, bodyguard), `${E}.attach_block_reason`);
  codex.register('redeploy_enhancement', (env, player) => D.redeployEnhancement(env.state, player), `${E}.redeploy_enhancement`);
  return codex;
}
