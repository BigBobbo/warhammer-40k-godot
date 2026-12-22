// The Space Wolves / Combat Doctrines block of AIDecisionMaker._decide_command
// (AIDecisionMaker.gd:6582-6596, session Z3b): when the Command phase offers a
// Space Wolves action (an action dict with `sw11e: true` — SELECT / SKIP combat
// doctrine, USE_HOWLING_ONSLAUGHT), the AI takes SWArmyRules11e.ai_command_action,
// else SWDetachments11e.ai_command_action; {} when neither picks (the decider
// then goes on). The AI package's Command decider calls this; the logs are the
// decider's own (_add_thinking_step of `_ai_description`).

import type { HookEnv } from '../hooks.ts';
import type { Dict } from '../common.ts';
import { aiCommandAction as armyRulesAiCommandAction } from '../astartes/doctrines.ts';
import { aiCommandAction as detachmentsAiCommandAction } from './detachments.ts';

/** True when one of the Command phase's available actions is a Space Wolves rule action (AIDecisionMaker.gd:6586-6589). */
export function hasSwCommandAction(availableActions: readonly Dict[]): boolean {
  return availableActions.some((a) => a !== null && typeof a === 'object' && Boolean(a.sw11e ?? false));
}

/** SWArmyRules11e.ai_command_action, else SWDetachments11e.ai_command_action (AIDecisionMaker.gd:6590-6596); {} = no pick. */
export function swAiCommandAction(env: HookEnv, player: number, availableActions: readonly Dict[]): Dict {
  if (!hasSwCommandAction(availableActions)) return {};
  let pick = armyRulesAiCommandAction(env, player);
  if (Object.keys(pick).length === 0) pick = detachmentsAiCommandAction(env.state, player);
  return pick;
}
