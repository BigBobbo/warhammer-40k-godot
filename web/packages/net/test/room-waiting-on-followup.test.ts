// Room.waitingOn and the phase's own window decider (Godot NetworkManager._afk_player_for_current_phase,
// NetworkManager.gd:3176, calls the VIRTUAL get_pending_stratagem_window_decider): ShootingPhase (:5492)
// adds a human reactive move's player (_ork11e_followup — GRAB IT, GOADED INTO ACTION's surge move, ...),
// so the game waits on the defender while it moves, though no window is pending any more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { Phase } from '@w40k/engine/state';
import { fightPhase } from '@w40k/engine/phases/fight';
import { FIGHT_DEFAULT } from '@w40k/engine/phases/state';
import { shootingPhase } from '@w40k/engine/phases/shooting';
import { Room } from '../src/index.ts';
import { validateSeatAction } from '../src/validate.ts';

function roomOn(handler: PhaseHandler, phaseState: State['phase_state'], phase: number = Phase.SHOOTING): Room {
  const ctx = createContext({ registry: new PhaseRegistry([handler]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: true } });
  const state: State = { meta: { phase, active_player: 1, battle_round: 2 }, players: { '1': { vp: 0, cp: 3 }, '2': { vp: 0, cp: 3 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: phaseState };
  return Room.create({ room: 'followup', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
}

test('the Shooting phase\'s reactive move (GOADED INTO ACTION surge): the room waits on its player, not the active player', () => {
  const surge = { player: 2, kind: 'surge', unit_id: 'U_BEAST_SNAGGA_BOYZ_A', source: 'GOADED INTO ACTION', max_inches: 4, roll: 4 };
  const room = roomOn(shootingPhase as unknown as PhaseHandler, { base: { _window_pending: {} }, shooting: { _ork11e_followup: surge } });
  assert.equal(room.waitingOn(), 2, 'ShootingPhase.get_pending_stratagem_window_decider: the follow-up\'s player');
});

test('no follow-up and no window: the active player', () => {
  const room = roomOn(shootingPhase as unknown as PhaseHandler, { base: { _window_pending: {} }, shooting: { _ork11e_followup: {} } });
  assert.equal(room.waitingOn(), 1);
});

test('a pending window still names its owner (BasePhase decider first)', () => {
  const room = roomOn(shootingPhase as unknown as PhaseHandler, { base: { _window_pending: { player: 2, window_id: 'enemy_has_shot' } }, shooting: { _ork11e_followup: {} } });
  assert.equal(room.waitingOn(), 2);
});

test('the Fight phase\'s WIND-SWIFT EVASION move in the other player\'s turn: the room waits on its player, who may send it', () => {
  const move = { player: 2, kind: 'normal', move_kind: 'fall_back', unit_id: 'U_CAPTAIN_ON_BIKE_A', source: 'WIND-SWIFT EVASION (fall-back move)', max_inches: 14 };
  const room = roomOn(fightPhase as unknown as PhaseHandler, { base: { _window_pending: {} }, fight: { ...FIGHT_DEFAULT, sm11e_fight_move: move } }, Phase.FIGHT);
  assert.equal(room.waitingOn(), 2, 'FightPhase.get_pending_stratagem_window_decider: the move\'s player');
  const may = (seat: number): boolean => validateSeatAction(room.ctx, room.state, { type: 'ORK11E_REACTIVE_MOVE_SKIP', player: seat }, seat).valid;
  assert.equal(may(2), true);
});
