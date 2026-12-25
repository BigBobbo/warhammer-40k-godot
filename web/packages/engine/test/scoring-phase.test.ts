// SCORING phase and core turn end (item 2.16): ports of
// 40k/tests/test_iss038_turn_hooks.gd (A, B; C is the core's COMMAND entry,
// covered by core-pipeline tests) and test_t005b_flag_reset_sync_pin.gd (the
// mandatory flag list; Godot's GameManager/ScoringPhase two-copies check has
// one copy here), plus the end-of-turn sequence: player switch, round advance,
// Round-3 reserves destruction, game end and the one winner function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import type { TurnEndingHook } from '../src/core/registry.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { Tx } from '../src/core/tx.ts';
import { runTurnEndingHooks } from '../src/core/hooks.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { scoringPhase, CORE_TURN_ENDING_HOOKS, FLAGS_TO_RESET, determineVpWinner, scoringAvailableActions } from '../src/phases/scoring/index.ts';

function baseState(over: any = {}): any {
  return {
    meta: { phase: Phase.SCORING, active_player: 2, battle_round: 1, first_turn_player: 1, game_config: { player1_type: 'AI', player2_type: 'AI' }, ...(over.meta ?? {}) },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land', designation: 'center', radius_mm: 40 }], deployment_zones: [], terrain_features: [] },
    units: over.units ?? {},
    players: { '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, ...(over.players ?? {}) },
    factions: {},
    phase_log: [],
    history: [],
    phase_state: {},
  };
}

function ctxWith(hooks: readonly TurnEndingHook[] = CORE_TURN_ENDING_HOOKS) {
  return createContext({ registry: new PhaseRegistry([scoringPhase]), seeds: new SeedSource({ testModeSeed: 1 }), turnEndingHooks: hooks, seats: { isAi: () => true, networked: false }, data: DATA });
}

function enter(ctx: any, state: any): void {
  const tx = new Tx(state);
  scoringPhase.enter!(ctx, state, tx);
}

test('ISS-038 A: End of Turn hooks run non-mission first, then mission, then turn_ending', () => {
  const events: string[] = [];
  const hooks: TurnEndingHook[] = [
    { name: 'mission', missionRule: true, run: () => events.push('mission') },
    { name: 'rule', missionRule: false, run: () => events.push('rule') },
    { name: 'rule2', missionRule: false, run: () => events.push('rule2') },
  ];
  const ctx = ctxWith(hooks);
  const state = baseState();
  const tx = new Tx(state);
  runTurnEndingHooks(ctx, state, tx, 2);
  const sig = tx.events.filter((e: any) => e.type === 'phase_signal' && e.name === 'turn_ending').map((e: any) => `signal:${e.data.player}`);
  assert.deepEqual([...events, ...sig], ['rule', 'rule2', 'mission', 'signal:2']);
});

test('ISS-038 B: END_TURN runs the hooks, emits battle_round_ending, advances the round and switches player', () => {
  const events: string[] = [];
  const hooks: TurnEndingHook[] = [
    { name: 'mission', missionRule: true, run: () => events.push('mission') },
    { name: 'rule', missionRule: false, run: () => events.push('rule') },
    { name: 'rule2', missionRule: false, run: () => events.push('rule2') },
  ];
  const ctx = ctxWith(hooks);
  const state = baseState();
  enter(ctx, state);
  const r = dispatch(ctx, state, { type: 'END_TURN', player: 2 });
  assert.equal(r.success, true, r.error);
  const ordered = r.events.filter((e: any) => (e.type === 'phase_signal' && e.name === 'turn_ending') || e.type === 'battle_round_ending').map((e: any) => (e.type === 'battle_round_ending' ? `round_ending:${e.battleRound}` : `signal:${e.data.player}`));
  assert.deepEqual([...events, ...ordered], ['rule', 'rule2', 'mission', 'signal:2', 'round_ending:1']);
  assert.equal(state.meta.battle_round, 2);
  assert.equal(state.meta.active_player, 1);
});

test('t005b: the mandatory "this turn" flags are reset', () => {
  const mandatory = ['moved', 'advanced', 'fell_back', 'remained_stationary', 'cannot_shoot', 'cannot_charge', 'cannot_move', 'has_shot', 'has_fought', 'charged_this_turn', 'fights_first', 'has_been_charged', 'is_engaged', 'fight_priority', 'da_jump_used_this_turn', 'awaiting_da_jump_placement'];
  for (const f of mandatory) assert.ok(FLAGS_TO_RESET.includes(f), f);
});

function unit(owner: number, extra: any = {}): any {
  return { owner, status: UnitStatus.DEPLOYED, meta: { name: `U${owner}`, keywords: ['INFANTRY'] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 400, y: 400 } }], flags: {}, ...extra };
}

test('END_SCORING: flag resets for the next player, ended-turn flags for this player, disembark markers', () => {
  const ctx = ctxWith();
  const state = baseState({
    meta: { active_player: 1, battle_round: 2 },
    units: {
      A: unit(1, { flags: { charged_this_turn: true, moved: true, disembarked_this_turn: true }, disembarked_this_phase: true }),
      B: unit(2, { models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 1200, y: 1600 } }], flags: { has_shot: true, fights_first: true, keep: 1 } }),
    },
  });
  enter(ctx, state);
  const r = dispatch(ctx, state, { type: 'END_SCORING', player: 1 });
  assert.equal(r.success, true, r.error);
  assert.equal(state.meta.active_player, 2);
  assert.equal(state.meta.battle_round, 2, 'the first-turn player does not close the round');
  assert.deepEqual(state.units.B.flags, { keep: 1 }, 'next player: flags_to_reset removed');
  assert.deepEqual(state.units.A.flags, { moved: true }, 'ended player: only ENDED_TURN_FLAGS + disembark marker');
  assert.equal(state.units.A.disembarked_this_phase, false);
});

test('end of Round 3: units still in reserves (and embarked in them) are destroyed, repositioned ones kept', () => {
  const ctx = ctxWith();
  const state = baseState({
    meta: { active_player: 2, battle_round: 3 },
    units: {
      R: unit(1, { status: UnitStatus.IN_RESERVES }),
      E: unit(1, { status: UnitStatus.UNDEPLOYED, embarked_in: 'R' }),
      K: unit(2, { status: UnitStatus.IN_RESERVES, flags: { repositioned_to_reserves: true } }),
    },
  });
  enter(ctx, state);
  const r = dispatch(ctx, state, { type: 'END_SCORING', player: 2 });
  assert.equal(r.success, true, r.error);
  assert.equal(state.units.R.models[0].alive, false);
  assert.equal(state.units.E.models[0].alive, false);
  assert.equal(state.units.K.models[0].alive, true);
  assert.equal(state.meta.battle_round, 4);
  assert.deepEqual(state.mission_manager.kills_this_round, { '1': 0, '2': 2 });
  // GODOT DEFECT Y1-1: SecondaryMissionManager recorded nothing (models still alive when it looked).
  assert.deepEqual(state.secondary_missions?.units_destroyed_this_turn ?? [], []);
});

test('final turn of Round 5: game ends with the VP winner; one winner function', () => {
  const ctx = ctxWith();
  const state = baseState({ meta: { active_player: 2, battle_round: 5 }, players: { '1': { vp: 30, primary_vp: 20, secondary_vp: 10 }, '2': { vp: 31, primary_vp: 21, secondary_vp: 10 } } });
  enter(ctx, state);
  const r = dispatch(ctx, state, { type: 'END_SCORING', player: 2 });
  assert.equal(r.success, true, r.error);
  assert.equal(state.meta.game_ended, true);
  assert.equal(state.meta.winner, 2);
  assert.equal(determineVpWinner(state), 2);
  state.players['1'].vp = 31;
  assert.equal(determineVpWinner(state), 0, 'draw');
});

test('AI seats: available actions end with END_SCORING and score-or-hold is not offered', () => {
  const ctx = ctxWith();
  const state = baseState();
  enter(ctx, state);
  const acts = scoringAvailableActions(ctx, state);
  assert.equal(acts.at(-1)!.type, 'END_SCORING');
  // the registered handler exposes it (the AI driver duck-types availableActions)
  const h = ctx.registry.get(Phase.SCORING) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown[] };
  assert.equal(h.availableActions, scoringAvailableActions);
  for (const a of acts) assert.equal(scoringPhase.validate(ctx, state, a as never).valid, true, String(a.type));
});
