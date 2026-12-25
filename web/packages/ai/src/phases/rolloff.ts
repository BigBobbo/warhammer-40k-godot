// Roll-off deciders (AIDecisionMaker.gd:6268-6345): the pre-deployment
// attacker/defender roll-off (deploy SECOND when the AI wins) and the
// first-turn roll-off (roll, then confirm). `_ai_player_override` tells the
// driver to submit as the player the phase offered the action to. Godot's
// (snapshot, available_actions, player) signature: only the actions are read.

import { gdInt, get, has, type Dict } from '../gd.ts';

/** _decide_roll_off */
export function decideRollOff(available: readonly Dict[]): Dict {
  for (const a of available) {
    if (get(a, 'type', null) === 'ROLL_OFF_DEPLOYMENT') return { type: 'ROLL_OFF_DEPLOYMENT', _ai_description: 'Rolling off to determine who deploys first' };
  }
  for (const a of available) {
    if (get(a, 'type', null) === 'CHOOSE_DEPLOYMENT' && get(a, 'choice', null) === 'second') {
      const choose: Dict = { type: 'CHOOSE_DEPLOYMENT', choice: 'second', _ai_description: 'AI chooses to deploy second (Attacker)' };
      if (has(a, 'player')) choose._ai_player_override = gdInt(a.player);
      return choose;
    }
  }
  if (available.length > 0) {
    const a = available[0];
    const fb: Dict = { type: get(a, 'type', ''), choice: get(a, 'choice', ''), _ai_description: 'Roll-off fallback action' };
    if (has(a, 'player')) fb._ai_player_override = gdInt(a.player);
    return fb;
  }
  return {};
}

/** _decide_first_turn_roll_off */
export function decideFirstTurnRollOff(available: readonly Dict[]): Dict {
  for (const a of available) {
    if (get(a, 'type', null) === 'ROLL_OFF_FIRST_TURN') return { type: 'ROLL_OFF_FIRST_TURN', _ai_description: 'Rolling off for the first turn' };
  }
  for (const a of available) {
    if (get(a, 'type', null) === 'CONFIRM_FIRST_TURN') {
      const confirm: Dict = { type: 'CONFIRM_FIRST_TURN', _ai_description: 'Confirming the first turn' };
      if (has(a, 'player')) confirm._ai_player_override = gdInt(a.player);
      return confirm;
    }
  }
  if (available.length > 0) {
    const a = available[0];
    const fb: Dict = { type: get(a, 'type', ''), _ai_description: 'First-turn roll-off fallback action' };
    if (has(a, 'player')) fb._ai_player_override = gdInt(a.player);
    return fb;
  }
  return {};
}
