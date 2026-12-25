// Registration of the OrkAbilities11e hook implementations (beyond the
// on_phase_transition / transport_space ones in orks/index.ts). Source tags
// are the Godot functions; registerCodexModules orders them per hook.
//
// Argument adaptations (the generated parameter list is the first codex
// implementation's; Godot calls each codex with its own signature):
//   advance_roll_bonus / charge_roll_bonus  Godot passes Orks a unit id
//     (MovementPhase.gd:1521, ChargePhase.gd:826) and Custodes/SW/SM a unit dict;
//     either is accepted. charge_roll_bonus returns Godot's `bonus` (the sum);
//     the {bonus, sources} dict is `chargeRollBonus` (for the site's log).
//   stratagem_cp_discount  Orks take (strat_name, target_unit_id) (StratagemManager.gd:1010,
//     :1366), the Ork-only `sum` hook of the per-module split (validate.ts orkCpDiscount);
//     no discount answers 0, as OrkAbilities11e.gd:1063.
//   defence_mods_now  an all-zero answer is undefined (see the registration).
//   use  answers only for its own ids ("ork11e_ab_*"), as Godot's per-module
//     handles_id dispatch (StratagemManager.gd:1316).

import type { CodexHooks } from '../hooks.ts';
import { ORKS, forFaction, gstr, inPlaceDiffsOn } from '../common.ts';
import { onPhaseTransitionInPlace, transitionTouchable } from './abilities.ts';
import type { Dict } from '../common.ts';
import {
  advanceRollBonus,
  attackMods,
  blocksFireOverwatch,
  cannotBeHidden,
  cannotTakeToSkies,
  chargeRollBonus,
  conditionalLoneOperative,
  defenceModsNow,
  detectionRangeBonus,
  emptyMods,
  engagedCanStartAction,
  incomingWoundPenalty,
  leadershipPenalty,
  moveModifier,
  shokkBoostaActive,
  stratagemCpDiscount,
} from './abilities-combat.ts';
import { afterUnitShot, handlesId, onAdvanceMoveEnded, onChargeMoveEnded, onDisembark, onMovementPhaseEnd, use, windowOffers } from './abilities-activated.ts';

const idOf = (u: unknown): string => (typeof u === 'string' ? u : u !== null && typeof u === 'object' ? gstr((u as Dict).id ?? '') : '');

/** Register the OrkAbilities11e implementations. */
/** OrkAbilities11e.on_phase_transition (+ _apply_permanent_states, OrkEnhancements11e.on_phase_transition with env). */
export function registerOrkAbilitiesPhaseTransition(codex: CodexHooks): CodexHooks {
  codex.register('on_phase_transition', forFaction(ORKS, (env, o: number, n: number) => inPlaceDiffsOn(env.state, transitionTouchable(env.state), (w) => onPhaseTransitionInPlace(w, o, n, env))), 'OrkAbilities11e.on_phase_transition');
  return codex;
}

export function registerOrkAbilities(codex: CodexHooks): CodexHooks {
  const T = (fn: string): string => `OrkAbilities11e.${fn}`;
  // on_phase_transition: registerOrkAbilitiesPhaseTransition (orks/index.ts registers it today; the parent moves it here).
  codex.register('_empty_mods', () => emptyMods(), T('_empty_mods'));
  codex.register('attack_mods', (env, a, t, w, melee, board, bearers) => attackMods(env, a, t, w, melee, board ?? {}, bearers ?? []), T('attack_mods'));
  codex.register(
    'defence_mods_now',
    (env, t) => {
      const d = defenceModsNow(env, t);
      // Godot's sites (EffectPrimitives.gd:619-623, :749-750, :799-800) combine Orks and Custodes field by
      // field (min invuln, max ap_worsen / damage_minus); `first` would stop at the Ork dict, so an all-zero
      // Ork answer is undefined here and the Custodes implementation is consulted, as in Godot.
      return Number(d.invuln) === 0 && Number(d.ap_worsen) === 0 && Number(d.damage_minus) === 0 ? undefined : (d as never);
    },
    T('defence_mods_now'),
  );
  codex.register('incoming_wound_penalty', (env, t, s, tough) => incomingWoundPenalty(env.state, t, s, tough), T('incoming_wound_penalty'));
  codex.register('advance_roll_bonus', (env, u) => advanceRollBonus(env.state, idOf(u)), T('advance_roll_bonus'));
  codex.register('charge_roll_bonus', (env, u) => chargeRollBonus(env.state, idOf(u)).bonus, T('charge_roll_bonus'));
  codex.register('move_modifier', (env, u) => moveModifier(env, u), T('move_modifier'));
  codex.register('cannot_take_to_skies', (env, uid) => cannotTakeToSkies(env.state, uid), T('cannot_take_to_skies'));
  codex.register('leadership_penalty', (env, uid) => leadershipPenalty(env, uid), T('leadership_penalty'));
  codex.register('conditional_lone_operative', (env, u) => conditionalLoneOperative(env, u), T('conditional_lone_operative'));
  codex.register('detection_range_bonus', (env, u) => detectionRangeBonus(env, u), T('detection_range_bonus'));
  codex.register('cannot_be_hidden', (env, u) => cannotBeHidden(env.state, u), T('cannot_be_hidden'));
  codex.register('blocks_fire_overwatch', (env, uid) => blocksFireOverwatch(env.state, uid), T('blocks_fire_overwatch'));
  codex.register(
    'stratagem_cp_discount',
    (env, stratName, target) => {
      // StratagemManager.gd:1010 / :1366: OrkAbilities11e.stratagem_cp_discount(strat_name, target_unit_id).
      return stratagemCpDiscount(env.state, gstr(stratName), gstr(target));
    },
    T('stratagem_cp_discount'),
  );
  codex.register('engaged_can_start_action', (env, uid) => engagedCanStartAction(env.state, uid), T('engaged_can_start_action'));
  codex.register('shokk_boosta_active', (env, uid) => shokkBoostaActive(env.state, uid), T('shokk_boosta_active'));
  codex.register('handles_id', (_env, sid) => handlesId(sid), T('handles_id'));
  codex.register('use', (env, player, sid, tid, ctx) => (handlesId(sid) ? (use(env, player, sid, tid, ctx) as never) : undefined), T('use'));
  codex.register('window_offers', (env, player, windowId, ctx) => windowOffers(env, player, windowId, ctx ?? {}), T('window_offers'));
  codex.register('after_unit_shot', (env, shooter, hits) => afterUnitShot(env, shooter, hits ?? []), T('after_unit_shot'));
  codex.register('on_charge_move_ended', (env, uid) => onChargeMoveEnded(env, uid), T('on_charge_move_ended'));
  codex.register('on_movement_phase_end', (env, player) => onMovementPhaseEnd(env, player), T('on_movement_phase_end'));
  codex.register('on_disembark', (env, uid, tid) => onDisembark(env, uid, tid), T('on_disembark'));
  codex.register('on_advance_move_ended', (env, uid) => onAdvanceMoveEnded(env, uid), T('on_advance_move_ended'));
  return codex;
}
