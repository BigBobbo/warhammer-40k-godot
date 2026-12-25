// Codex: Space Marines (11e) Space Wolves datasheet / wargear abilities —
// SWAbilities11e.gd (checklist 3.7, session Z3b). The port is split in
// abilities-core.ts (passive hooks, Librarius, splits, expiry) and
// abilities-cards.ts (the activated ability cards); this file registers every
// SWAbilities11e hook implementation (source tag "SWAbilities11e.<fn>", so
// registerCodexModules orders them as Godot calls them).

import { applyListBuild } from '../../data/army/listbuild/sw-abilities.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { SPACE_WOLVES, forFaction, inPlaceDiffsOn } from '../common.ts';
import type { Dict } from '../common.ts';
import * as C from './abilities-core.ts';
import * as K from './abilities-cards.ts';

export * from './abilities-core.ts';
export {
  EFFECT_TEXT,
  REOFFER_IF_ABILITY_LEFT,
  REOFFER_WINDOWS,
  WINDOW_ABILITIES,
  aiScore,
  canUse,
  handlesId,
  healDiffs,
  meleeHitUnitIds,
  needsOath,
  needsQuarry,
  phaseStartEntries,
  sidOf,
  slugOf,
  targetsFor,
  threat,
  unitHasFoughtEntries,
  use,
  windowOffers,
} from './abilities-cards.ts';

const T = (fn: string): string => `SWAbilities11e.${fn}`;

/** Register every SWAbilities11e hook implementation (34 hooks). */
export function registerSwAbilities(codex: CodexHooks): CodexHooks {
  // Passive combat / defence / movement.
  codex.register('merge_attack_mods', (env: HookEnv, m: Dict, a: Dict, t: Dict, wp: Dict, melee: boolean) => void C.mergeAttackMods(env, m, a, t, wp, melee), T('merge_attack_mods'));
  codex.register('incoming_wound_penalty_source', (env: HookEnv, t: Dict, s: number, tough: number) => C.incomingWoundPenaltySource(env.state, t, s, tough), T('incoming_wound_penalty_source'));
  codex.register('incoming_wound_penalty', (env: HookEnv, t: Dict, s: number, tough: number) => C.incomingWoundPenalty(env.state, t, s, tough), T('incoming_wound_penalty'));
  codex.register('advance_allows_charge', (env: HookEnv, u: Dict) => C.advanceAllowsCharge(env.state, u), T('advance_allows_charge'));
  codex.register('ranged_attacks_have_assault', (env: HookEnv, u: Dict) => C.rangedAttacksHaveAssault(env.state, u), T('ranged_attacks_have_assault'));
  codex.register('advance_roll_six', (env: HookEnv, uid: string) => C.advanceRollSix(env.state, uid), T('advance_roll_six'));
  codex.register('reroll_source', (env: HookEnv, u: Dict) => C.rerollSource(env.state, u), T('reroll_source'));
  codex.register('fervour_bonus', (env: HookEnv, uid: string) => C.fervourBonus(env.state, uid), T('fervour_bonus'));
  codex.register('ingress_battle_round', (env: HookEnv, u: Dict, round: number) => C.ingressBattleRound(env, env.state, u, round), T('ingress_battle_round'));
  codex.register('high_king_first_round_units', (env: HookEnv, player: number) => C.highKingFirstRoundUnits(env, player), T('high_king_first_round_units'));
  codex.register('conditional_lone_operative', (env: HookEnv, u: Dict) => C.conditionalLoneOperative(env.state, u), T('conditional_lone_operative'));
  codex.register('savage_frenzy_source', (env: HookEnv, uid: string, board?: Dict) => C.savageFrenzySource(env.state, uid, board), T('savage_frenzy_source'));
  codex.register('savage_frenzy_hazard_modifier', (env: HookEnv, uid: string, board?: Dict) => C.savageFrenzyHazardModifier(env.state, uid, board), T('savage_frenzy_hazard_modifier'));
  codex.register('detection_range_bonus', (env: HookEnv, u: Dict) => C.detectionRangeBonus(env.state, u), T('detection_range_bonus'));
  codex.register('snap_shooting_block_reason', (env: HookEnv, uid: string) => C.snapShootingBlockReason(env.state, uid), T('snap_shooting_block_reason'));
  codex.register('warlord_block_reason', (env: HookEnv, u: Dict) => C.warlordBlockReason(env.state, u), T('warlord_block_reason'));
  codex.register('sw_ability_cp_discount', (env: HookEnv, player: number, tid: string) => C.stratagemCpDiscount(env.state, player, tid), T('stratagem_cp_discount'));
  codex.register('sw_ability_record_cp_discount', (env: HookEnv, player: number, tid: string, name: string) => C.recordCpDiscount(env, player, tid, name), T('record_cp_discount'));
  codex.register('model_oc', (env: HookEnv, u: Dict, m: Dict, oc: number) => C.modelOc(env.state, u, m, oc), T('model_oc'));
  codex.register('fod_rule', (env: HookEnv, uid: string, idx: number) => C.fodRule(env.state, uid, idx), T('fod_rule'));
  // Army load / Formations.
  codex.register('apply_list_build', (_e: HookEnv, uid: string, u: Dict) => void applyListBuild(uid, u), T('apply_list_build'));
  codex.register('display', (_e: HookEnv, slug: string) => C.display(slug), T('display'));
  codex.register('split_kind', (env: HookEnv, uid: string) => C.splitKind(env.state, uid), T('split_kind'));
  codex.register('splittable_units', (env: HookEnv, player: number) => C.splittableUnits(env.state, player), T('splittable_units'));
  codex.register('split_block_reason', (env: HookEnv, uid: string, player: number, la?: Dict) => C.splitBlockReason(env.state, uid, player, la ?? {}), T('split_block_reason'));
  codex.register('split_diffs', (env: HookEnv, uid: string) => C.splitDiffs(env.state, uid), T('split_diffs'));
  // Expiry: Godot wrote GameState in place; the diffs of the in-place pass on a copy of the units it can write (phaseTransitionTouch).
  // forFaction: skipped (no diffs) when no Space Wolves unit is in the game (exactness: codex-faction-gate.test.ts).
  codex.register('on_phase_transition', forFaction(SPACE_WOLVES, (env: HookEnv, from: number, to: number) => inPlaceDiffsOn(env.state, C.phaseTransitionTouch(env.state), (work) => C.onPhaseTransitionInPlace(env, work, from, to))), T('on_phase_transition'));
  // Ability cards.
  codex.register('handles_id', (_e: HookEnv, sid: string) => K.handlesId(sid), T('handles_id'));
  codex.register('window_offers', (env: HookEnv, player: number, wid: string, ctx: Dict) => K.windowOffers(env, player, wid, ctx ?? {}), T('window_offers'));
  codex.register('phase_start_entries', (env: HookEnv, phase: number, existing?: unknown[]) => K.phaseStartEntries(env, phase, existing ?? []), T('phase_start_entries'));
  codex.register('can_use', (env: HookEnv, player: number, sid: string, tid: string, ctx: Dict) => (K.handlesId(sid) ? K.canUse(env, player, sid, tid, ctx ?? {}) : undefined) as Dict, T('can_use'));
  codex.register('use', (env: HookEnv, player: number, sid: string, tid: string, ctx: Dict) => (K.handlesId(sid) ? K.use(env, player, sid, tid, ctx ?? {}) : undefined) as Dict, T('use'));
  codex.register('unit_has_fought_entries', (env: HookEnv, uid: string, hit: unknown[]) => K.unitHasFoughtEntries(env, uid, hit ?? []), T('unit_has_fought_entries'));
  codex.register('melee_hit_unit_ids', (_e: HookEnv, assignments: unknown[], dice: unknown[]) => K.meleeHitUnitIds(assignments ?? [], dice ?? []), T('melee_hit_unit_ids'));
  return codex;
}
