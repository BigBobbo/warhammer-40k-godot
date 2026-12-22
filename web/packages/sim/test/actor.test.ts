// decidingPlayer: who must act now (the run loop's default actor, the what-if harness's actor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidingPlayer, pausedOnPlayer } from '../src/actor.ts';

const st = (phaseState: Record<string, unknown>, active = 1) => ({ meta: { phase: 7, active_player: active, battle_round: 2 }, phase_state: phaseState }) as never;

test('decidingPlayer: a phase paused on the other player decides (11e Rapid Ingress after P1 ends Movement)', () => {
  // Y6's case: END_MOVEMENT opened Rapid Ingress for P2; asking P1 loops (END_MOVEMENT is a no-op until P2 answers).
  const s = st({ movement: { _awaiting_rapid_ingress: true, _rapid_ingress_player: 2, _awaiting_fire_overwatch: false, _fire_overwatch_player: 1 } });
  assert.equal(pausedOnPlayer(s), 2);
  assert.equal(decidingPlayer(s), 2);
  // Answered: back to the active player.
  assert.equal(decidingPlayer(st({ movement: { _awaiting_rapid_ingress: false, _rapid_ingress_player: 2 } })), 1);
  // A flag without a named player (Movement's _awaiting_reroll_decision is the active player's) does not move it.
  assert.equal(decidingPlayer(st({ movement: { _awaiting_reroll_decision: true } }, 2)), 2);
  // Non-underscore members (Charge / Fight sections): awaiting_x + x_player.
  assert.equal(decidingPlayer(st({ charge: { awaiting_heroic_intervention: true, heroic_intervention_player: 2 } })), 2);
});

test('decidingPlayer: a pending stratagem window\'s owner comes first; else the active player', () => {
  assert.equal(decidingPlayer(st({ base: { _window_pending: { player: 2, window_id: 'w', offers: [], ctx: {} } }, movement: { _awaiting_rapid_ingress: true, _rapid_ingress_player: 1 } })), 2);
  assert.equal(decidingPlayer(st({}, 2)), 2);
  assert.equal(decidingPlayer({ meta: { phase: 6, active_player: 1 } } as never), 1);
});
