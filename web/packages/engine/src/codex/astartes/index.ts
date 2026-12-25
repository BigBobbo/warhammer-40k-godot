// Codex: Space Marines (11e) shared layer (checklist 3.5): SWCommon +
// the rules half of SWArmyRules11e. Registers the hooks whose Godot
// implementations live in SWCommon.gd / SWArmyRules11e.gd (sources tagged
// with the Godot script name, so registerCodexModules orders them as Godot
// calls them).

import type { CodexHooks } from '../hooks.ts';
import { isSmArmy, unitNumberMemo } from './common.ts';
import {
  advanceAllowsCharge,
  commandActions,
  fallBackAllowsCharge,
  fallBackAllowsShoot,
  liveArmyProblems,
  ocBonus,
  onBattleRoundStart,
  onCommandPhaseStart,
  rangedAttacksHaveAssault,
  selectDoctrineDiffs,
  skipDoctrineDiffs,
  transportSpacePerModel,
  validateAction,
  validateArmy,
} from './doctrines.ts';

export * from './common.ts';
export * as doctrines from './doctrines.ts';

/** Register SWCommon / SWArmyRules11e hook implementations. */
export function registerAstartes(codex: CodexHooks): CodexHooks {
  codex.register('is_sm_army', (env, player) => isSmArmy(env.state, player), 'SWCommon.is_sm_army');
  const S = 'SWArmyRules11e';
  codex.register('advance_allows_charge', (env, u) => advanceAllowsCharge(env.state, u), `${S}.advance_allows_charge`);
  codex.register('ranged_attacks_have_assault', (env, u) => rangedAttacksHaveAssault(env.state, u), `${S}.ranged_attacks_have_assault`);
  codex.register('fall_back_allows_shoot', (env, u) => fallBackAllowsShoot(env.state, u), `${S}.fall_back_allows_shoot`);
  codex.register('fall_back_allows_charge', (env, u) => fallBackAllowsCharge(env.state, u), `${S}.fall_back_allows_charge`);
  codex.register('command_actions', (env, player) => commandActions(env, player), `${S}.command_actions`);
  codex.register('validate_action', (env, player, action) => validateAction(env, player, action), `${S}.validate_action`);
  codex.register('select_doctrine_diffs', (env, player, doctrine) => selectDoctrineDiffs(env, player, doctrine), `${S}.select_doctrine_diffs`);
  codex.register('skip_doctrine_diffs', (env, player) => skipDoctrineDiffs(env, player), `${S}.skip_doctrine_diffs`);
  codex.register('on_command_phase_start', (env, player) => onCommandPhaseStart(env, player), `${S}.on_command_phase_start`);
  codex.register('on_battle_round_start', (env, round) => onBattleRoundStart(env, round), `${S}.on_battle_round_start`);
  // Cached per (tracked state, epoch, unit): asked per model by every objective-control recompute (perf).
  codex.register('oc_bonus_ungated', (env, u) => unitNumberMemo(env.state, 'sw:oc_bonus', u, () => ocBonus(env.state, u)), `${S}.oc_bonus`);
  codex.register('transport_space_per_model', (env, u) => transportSpacePerModel(env.state, u), `${S}.transport_space_per_model`);
  codex.register('validate_army', (_env, armyData) => validateArmy(armyData), `${S}.validate_army`);
  codex.register('live_army_problems', (env, player) => liveArmyProblems(env.state, player), `${S}.live_army_problems`);
  return codex;
}
