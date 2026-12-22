// SMAbilitiesA.gd (scripts/codex/space_marines): Codex: Space Marines (11e)
// datasheet + wargear abilities of the 29 M4a datasheets. The port is split
// in abilities-a-core.ts (passive rules, limits, transports, expiry) and
// abilities-a-cards.ts (activated ability cards, AI scores); this file
// registers every SMAbilitiesA hook implementation (HOOK_SPECS impls
// "scripts/codex/space_marines/SMAbilitiesA.gd"), sources "SMAbilitiesA.<func>".
//
// Shared hook names (window_offers, can_use, use, handles_id,
// stratagem_cp_discount, stratagem_override, record_cp_discount,
// record_stratagem_override, ...) answer only for SMAbilitiesA's own ids /
// arguments, and return undefined (a `first` hook's "not mine") otherwise.

import { unitNumberMemo } from '../astartes/common.ts';
import { selfApplied } from './group-api.ts';
import { ADEPTUS_ASTARTES, forFaction, inPlaceDiffsOn } from '../common.ts';
import type { Dict } from '../common.ts';
import type { CodexHooks } from '../hooks.ts';
import { applyListBuild } from '../../data/army/listbuild/sm-abilities-a.ts';
import { unitHasDeepStrike } from '../../phases/setup/queries.ts';
import * as C from './abilities-a-core.ts';
import * as K from './abilities-a-cards.ts';

export * from './abilities-a-core.ts';
export {
  EFFECT_TEXT,
  OFFERS_SUPPRESSED,
  REOFFER_IF_ABILITY_LEFT,
  REOFFER_WINDOWS,
  WINDOW_ABILITIES,
  aiDoctrine,
  aiScore,
  canUse,
  fireOverwatchReoffer,
  handlesId,
  healDiffs,
  homerSpots,
  movedOverEnemies,
  needsMark,
  phaseStartEntries,
  sidOf,
  slugOf,
  strategicReservesDiffs,
  targetsFor,
  terrainOptions,
  use,
  windowOffers,
} from './abilities-a-cards.ts';

/** Register the SMAbilitiesA hook implementations. */
export function registerSmAbilitiesA(codex: CodexHooks): CodexHooks {
  const S = 'SMAbilitiesA';
  codex.register('apply_list_build', (_env, unitId, u) => {
    // ArmyListManager.load_army_list: mutates the unit dict in place (army load, before it is in state),
    // the existing data-layer port (data/army/listbuild/sm-abilities-a.ts).
    applyListBuild(unitId, u);
  }, `${S}.apply_list_build`);
  codex.register('assault_disembark_off_diffs', (env, transportId) => C.assaultDisembarkOffDiffs(env.state, transportId), `${S}.assault_disembark_off_diffs`);
  codex.register('can_ingress_first_round', (env, u) => C.canIngressFirstRound(env.state, u), `${S}.can_ingress_first_round`);
  codex.register('can_use', (env, player, sid, target, context) => (K.handlesId(sid) ? K.canUse(env, player, sid, target, context) : undefined), `${S}.can_use`);
  codex.register('charge_reroll_source', (env, u) => C.chargeRerollSource(env.state, u), `${S}.charge_reroll_source`);
  codex.register('conditional_lone_operative', (env, u) => C.conditionalLoneOperative(env.state, u), `${S}.conditional_lone_operative`);
  // Cached per (tracked state, epoch, unit): asked for every (model, observer) pair of the hidden test (perf).
  codex.register('detection_range_bonus', (env, u) => unitNumberMemo(env.state, 'sma:detection', u, () => C.detectionRangeBonus(env.state, u)), `${S}.detection_range_bonus`);
  codex.register('disembark_setup_errors', (env, unitId, positions) => C.disembarkSetupErrors(env.state, unitId, positions), `${S}.disembark_setup_errors`);
  codex.register('drop_pod_landed', (env, unitId) => C.dropPodLanded(env, unitId), `${S}.drop_pod_landed`);
  codex.register('embark_block_reason', (env, transportId) => C.embarkBlockReason(env.state, transportId), `${S}.embark_block_reason`);
  codex.register('filter_assault_disembark', (env, transportId, us) => C.filterAssaultDisembark(env, transportId, us, (id) => unitHasDeepStrike(env.ctx, env.state, id)), `${S}.filter_assault_disembark`);
  codex.register('fire_overwatch_reoffer', (env, player, ctx) => K.fireOverwatchReoffer(env, player, ctx), `${S}.fire_overwatch_reoffer`);
  codex.register('fnp_vs', (env, u, psychic, mortal) => C.fnpVs(env.state, u, psychic, mortal), `${S}.fnp_vs`);
  codex.register('forced_reserves', (env, player, declared) => C.forcedReserves(env, player, declared), `${S}.forced_reserves`);
  codex.register('handles_id', (_env, sid) => K.handlesId(sid), `${S}.handles_id`);
  codex.register('has_sentinel_holder', (env, player) => C.hasSentinelHolder(env.state, player), `${S}.has_sentinel_holder`);
  codex.register('homer_setup_errors', (env, unitId, positions) => C.homerSetupErrors(env.state, unitId, positions), `${S}.homer_setup_errors`);
  codex.register('incoming_wound_penalty', (env, t, s, tough) => C.incomingWoundPenalty(env.state, t, s, tough), `${S}.incoming_wound_penalty`);
  codex.register('incoming_wound_penalty_source', (env, t, s, tough) => C.incomingWoundPenaltySource(env.state, t, s, tough), `${S}.incoming_wound_penalty_source`);
  codex.register('machine_spirit_available', (env, a, kind) => C.machineSpiritAvailable(env.state, a, kind), `${S}.machine_spirit_available`);
  codex.register('machine_spirit_consume', (env, a, kind) => C.machineSpiritConsume(env, a, kind), `${S}.machine_spirit_consume`);
  codex.register('merge_attack_mods', (env, m, actor, target, wp, melee, board, bearers) => {
    C.mergeAttackMods(env, m, actor, target, wp, melee, board ?? {}, bearers ?? []);
  }, `${S}.merge_attack_mods`);
  codex.register('omni_scramblers_denial_retired', (env, u) => C.omniScramblersDenialRetired(env.state, u), `${S}.omni_scramblers_denial_retired`);
  codex.register('on_phase_transition', forFaction(ADEPTUS_ASTARTES, (env, oldPhase: number, newPhase: number) => inPlaceDiffsOn(env.state, C.phaseTransitionTouch(env.state), (w) => C.onPhaseTransitionInPlace(env, w, oldPhase, newPhase))), `${S}.on_phase_transition`);
  codex.register('on_reinforcement_set_up', (env, unitId) => C.onReinforcementSetUp(env, unitId), `${S}.on_reinforcement_set_up`);
  codex.register('phase_start_entries', (env, phase, existing) => K.phaseStartEntries(env, phase, (existing ?? []) as never), `${S}.phase_start_entries`);
  codex.register('range_bonus_inches', (env, actor, wp) => C.rangeBonusInches(env.state, actor, wp ?? {}), `${S}.range_bonus_inches`);
  // StratagemManager.gd:1377 (TELEPORT HOMER branch): its own hook (gen-codex-hooks SPLITS).
  codex.register('sm_ability_a_record_cp_discount', (env, player, target) => C.recordCpDiscount(env, player, target), `${S}.record_cp_discount`);
  // Godot dispatches to SMAbilitiesA.record_stratagem_override only for its own override (sm11e_m4a: true).
  codex.register('record_stratagem_override', (env, ov) => (Boolean((ov as Dict).sm11e_m4a) ? C.recordStratagemOverride(env, ov) : []), `${S}.record_stratagem_override`);
  codex.register('sm_ability_a_roll_bonus', (env, unitId) => C.rollBonus(env.state, unitId), `${S}.roll_bonus`);
  codex.register('snap_hit_threshold', (env, actor) => C.snapHitThreshold(env.state, actor), `${S}.snap_hit_threshold`);
  // StratagemManager.gd:117 / :1028 / :1375: its own hook (gen-codex-hooks SPLITS).
  codex.register('sm_ability_a_cp_discount', (env, player, sid, target) => C.stratagemCpDiscount(env.state, player, sid, target), `${S}.stratagem_cp_discount`);
  codex.register('stratagem_override', (env, player, sid, target) => C.stratagemOverride(env.state, player, sid, target), `${S}.stratagem_override`);
  codex.register('transport_grants_assault_disembark', (env, t) => C.transportGrantsAssaultDisembark(env.state, t), `${S}.transport_grants_assault_disembark`);
  codex.register('use', (env, player, sid, target, context) => (K.handlesId(sid) ? selfApplied(K.use(env, player, sid, target, context)) : undefined), `${S}.use`);
  codex.register('window_offers', (env, player, windowId, ctx) => K.windowOffers(env, player, windowId, ctx), `${S}.window_offers`);
  return codex;
}
