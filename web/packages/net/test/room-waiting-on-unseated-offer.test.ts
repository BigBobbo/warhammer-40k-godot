// Room.waitingOn when the engine offers a phase's END_* (no player, no unit) next to one seat's actions: the END_* is
// the active player's, so an AI seat's leftover decision does not hold the turn. Real play (cf_g01 human-game --active,
// faithful profile, P1 AI / P2 human, seq 604): the AI's 11e consolidate decision was open while FightPhase offered
// only P2's remaining-step SELECT_FIGHTER (Stormboyz Beta) and END_FIGHT. With END_FIGHT read as "anybody's" the room
// kept waiting on the AI, which had nothing to do; the human was never given the turn and the game stalled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { Room } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/waiting-on-unseated-end-fight-seq604.json.gz', import.meta.url))).toString()) as Dict;
const tables = nodeEngineData();

function roomAt(aiSeat: number): Room {
  const state = structuredClone(fx.state);
  const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === aiSeat, networked: true } });
  return Room.create({ room: 'seq604', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', roomState: { decisions: structuredClone(fx.decisions) } } as never);
}

test('seq 604: the engine offers P2 SELECT_FIGHTER + END_FIGHT; the AI\'s open consolidate does not hold the turn', () => {
  const room = roomAt(1);
  const offers = (room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions(c: unknown, s: unknown): Dict[] }).availableActions(room.ctx, structuredClone(room.state));
  assert.deepEqual(offers.map((a) => [a.type, a.player ?? null]), [['SELECT_FIGHTER', 2], ['END_FIGHT', null]], 'the real FightPhase offers at seq 604');
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['consolidate', 1]]);
  assert.equal(room.waitingOn(), 2, 'the turn goes to the seat the engine offers actions to (END_FIGHT: the active player\'s)');
});

test('the same decision for a HUMAN seat: consolidate is not modal and the engine offers P1 nothing, so the turn is P2\'s; a modal one (a stratagem window) still holds', () => {
  // (wave 12, coordinator / AI4: waitingOn names the seat the engine waits on. Before, this test held P1's
  // non-modal consolidate as a human seat's turn: the room waited on P1, whom FightPhase offered nothing.)
  const room = roomAt(2);
  assert.equal(room.waitingOn(), 2, 'FightPhase offers only P2 (SELECT_FIGHTER + END_FIGHT)');
  const modal = (() => {
    const state = structuredClone(fx.state);
    const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === 2, networked: true } });
    return Room.create({ room: 'seq604-modal', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', roomState: { decisions: [{ ...structuredClone(fx.decisions[0]), id: 'd604.9', kind: 'stratagem_window' }] } } as never);
  })();
  assert.equal(modal.waitingOn(), 1, 'a human seat\'s stratagem window is modal: it holds the turn');
});

test('an unseated phase end offered ALONE is no conclusion: the AI seat\'s Rapid Ingress decision keeps the turn (ai-game loop)', async () => {
  // net ai-game on the first version of this fix: after the SQLite restart, P2's (AI) rapid_ingress decision was open
  // while MovementPhase offered only END_MOVEMENT; read as P1's, the room gave P1 the turn and P1 ended the phase
  // again and again (1800 accepted END_MOVEMENTs in two minutes)
  const { createContext, PhaseRegistry } = await import('@w40k/engine/core');
  const { SeedSource } = await import('@w40k/engine/rng');
  const { Phase } = await import('@w40k/engine/state');
  const toy = { phase: Phase.MOVEMENT, onEnter: () => undefined, validate: () => ({ valid: true, errors: [] }), process: () => ({ success: true }), availableActions: () => [{ type: 'END_MOVEMENT' }] };
  const ctx = createContext({ registry: new PhaseRegistry([toy as never]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => true, networked: true } });
  const state = { meta: { phase: Phase.MOVEMENT, active_player: 1, battle_round: 2 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { movement: { _awaiting_rapid_ingress: true } } };
  const decisions = [{ id: 'd1.1', kind: 'rapid_ingress', player: 2, actingPlayer: 2, phase: Phase.MOVEMENT, data: {}, responses: ['USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS'], openedSeq: 1 }];
  const room = Room.create({ room: 'ri', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', roomState: { decisions } } as never);
  assert.equal(room.waitingOn(), 2);
});
