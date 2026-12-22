// OrkAbilities11e's calls into OrkEnhancements11e (`_enh()`) and
// OrkArmyRules11e (`_army_rules()`): codex-to-codex calls, not engine hooks,
// so they are direct calls here. Each wrapper names the Godot function it
// stands for.

import type { Change } from '../../core/diff.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { HookEnv } from '../hooks.ts';
import type { Dict } from '../common.ts';
import * as enh from './enhancements.ts';
import * as armyRules from './army-rules.ts';

/** OrkEnhancements11e.merge_defence_mods(d, target_unit, is_melee) (WP-O5 Blitzboss). */
export function enhMergeDefenceMods(env: HookEnv, d: Dict, target: Dict, isMelee: boolean): Dict {
  return enh.mergeDefenceMods(env.state, d, target, isMelee);
}

/** OrkEnhancements11e.move_modifier(unit). */
export function enhMoveModifier(env: HookEnv, u: Dict): number {
  return Number(enh.moveModifier(env.state, u));
}

/** OrkEnhancements11e.leadership_penalty(unit_id). */
export function enhLeadershipPenalty(env: HookEnv, unitId: string): number {
  return Number(enh.leadershipPenalty(env.state, unitId));
}

/** OrkEnhancements11e.conditional_lone_operative(unit). */
export function enhConditionalLoneOperative(env: HookEnv, u: Dict): boolean {
  return !!enh.conditionalLoneOperative(env.state, u);
}

/** OrkEnhancements11e.detection_range_bonus(unit). */
export function enhDetectionRangeBonus(env: HookEnv, u: Dict): number {
  return Number(enh.detectionRangeBonus(env.state, u));
}

/** OrkEnhancements11e.handles_id(sid): an activated enhancement ("ork11e_ab_enh_*"). */
export function enhHandlesId(sid: string): boolean {
  return enh.handlesId(sid);
}

/** OrkEnhancements11e.use(player, sid, target_unit_id, context); `abWindowOffers` = OrkAbilities11e.window_offers (its re-offer test). */
export function enhUse(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict, abWindowOffers: enh.AbilityWindowOffers): Dict {
  return enh.use(env, player, sid, targetUnitId, context, abWindowOffers);
}

/** OrkEnhancements11e.window_offers(player, window_id, ctx). */
export function enhWindowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  return enh.windowOffers(env, player, windowId, ctx);
}

/** OrkEnhancements11e.psychic_reroll(unit_id, roll, rng) (WP-O5 Warphead). */
export function enhPsychicReroll(env: HookEnv, unitId: string, roll: number, rng: DiceRng): number {
  return Number(enh.psychicReroll(env, unitId, roll, rng));
}

/** OrkEnhancements11e.after_unit_shot(shooter_id, hit_unit_ids): its diffs. */
export function enhAfterUnitShot(env: HookEnv, shooterId: string, hitUnitIds: unknown[]): Change[] {
  return enh.afterUnitShot(env, shooterId, hitUnitIds);
}

/** OrkEnhancements11e.ai_score(player, sid, target_unit_id, window_id, ctx). */
export function enhAiScore(env: HookEnv, player: number, sid: string, targetUnitId: string, windowId: string, ctx: Dict): number {
  return Number(enh.aiScore(env.state, player, sid, targetUnitId, windowId, ctx));
}

/** OrkEnhancements11e.psyker_level(u) (the enhancement part of OrkArmyRules11e.psyker_level). */
export function enhPsykerLevel(env: HookEnv, u: Dict): number {
  return Number(enh.psykerLevel(env.state, u));
}

/** OrkArmyRules11e.can_use_psychic(unit_id, ability_name).get("ok", true). */
export function canUsePsychic(env: HookEnv, unitId: string, abilityName: string): boolean {
  const r = armyRules.canUsePsychic(env.state, unitId, abilityName, (u) => enhPsykerLevel(env, u));
  return r.ok === undefined ? true : !!r.ok;
}

/** OrkArmyRules11e.record_psychic_use(unit_id, ability_name): diffs. */
export function recordPsychicUse(env: HookEnv, unitId: string, abilityName: string): Change[] {
  return armyRules.recordPsychicUse(env, env.state, unitId, abilityName, (u) => enhPsykerLevel(env, u));
}
