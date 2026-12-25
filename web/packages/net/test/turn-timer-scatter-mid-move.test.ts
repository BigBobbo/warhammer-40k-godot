// A turn timeout after the defender picked its Scatter! unit (Grot Tanks, OA-42; Z1 dd9f74dc5): MovementPhase refuses
// DECLINE_SCATTER then ("Not awaiting Scatter! decision"), so the timer's decline left the room waiting on an AFK
// defender. The timeout confirms the reactive move as staged instead. Real MovementPhase (Z1's ork-scatter set-up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { InProcessLink, Room, TurnTimer } from '../src/index.ts';
import { timeoutAnswer } from '../src/decisions.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, base_type: 'circular', wounds: 1, current_wounds: 1, position: { x, y } });
/** P1's Custodian Guard 12.5" from P2's Grot Tanks (Scatter!): a 5" move ends them 7.5" away (Z1's ork-scatter.test.ts). */
const game = (): State => ({
  meta: { active_player: 1, turn_number: 1, battle_round: 2, phase: Phase.MOVEMENT },
  units: {
    U_GUARD: { id: 'U_GUARD', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [model('g1', 400, 1000), model('g2', 450, 1000)] },
    U_GROT_TANKS: { id: 'U_GROT_TANKS', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Grot Tanks', keywords: ['VEHICLE', 'GROTS', 'ORKS'], stats: { move: 6 }, abilities: ['Scatter!'] }, models: [model('t1', 400, 1500), model('t2', 450, 1500)] },
  },
  board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
  players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
  factions: {},
  phase_log: [],
  history: [],
}) as State;

function roomAtScatterUse(): { room: Room; a: InProcessLink; b: InProcessLink } {
  const state = game();
  const ctx = createEngineContext(nodeEngineData(), { initialState: state }, { seats: { isAi: () => false, networked: true } });
  const room = Room.create({ room: 'scatter', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none' });
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  a.client.submit({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_GUARD' });
  for (const [id, x] of [['g1', 400], ['g2', 450]] as const) a.client.submit({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_GUARD', payload: { model_id: id, dest: [x, 1200], rotation: 0 } });
  a.client.submit({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_GUARD' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['scatter', 2]], JSON.stringify(a.client.rejections.at(-1) ?? null));
  b.client.submit({ type: 'USE_SCATTER', actor_unit_id: 'U_GROT_TANKS', payload: { unit_id: 'U_GROT_TANKS' } });
  assert.equal((room.state.phase_state as Dict).movement._scatter_unit_id, 'U_GROT_TANKS', JSON.stringify(b.client.rejections.at(-1) ?? null));
  return { room, a, b };
}

test('timeoutAnswer: the Scatter! offer is declined; a picked unit\'s move is confirmed', () => {
  const d = { id: 'd1.1', kind: 'scatter', player: 2, actingPlayer: 2, phase: Phase.MOVEMENT, data: {}, responses: [], openedSeq: 1 } as never;
  assert.equal(timeoutAnswer(d, { phase_state: { movement: { _awaiting_scatter: true, _scatter_unit_id: '' } } })?.type, 'DECLINE_SCATTER');
  assert.equal(timeoutAnswer(d)?.type, 'DECLINE_SCATTER', 'no state: as before');
  assert.deepEqual(timeoutAnswer(d, { phase_state: { movement: { _awaiting_scatter: false, _scatter_unit_id: 'U_GROT_TANKS' } } }), { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_GROT_TANKS', player: 2, auto_timeout: true });
});

test('turn timer, real MovementPhase: the defender picked its Scatter! unit and went AFK — the timeout confirms the move and P1 has the phase back', () => {
  const { room } = roomAtScatterUse();
  assert.equal(room.waitingOn(), 2, 'the Grot Tanks\' reactive move is P2\'s');
  // the engine refuses the old timeout answer here
  const refused = room.decideSystem(room.openDecisions()[0].id, { type: 'DECLINE_SCATTER', player: 2, auto_timeout: true });
  assert.equal(refused.ok, false, 'DECLINE_SCATTER is refused once a unit is picked');
  const c = { now: 0 };
  const t = new TurnTimer(room, { clock: () => c.now, maxConsecutiveTimeouts: 3 });
  t.start();
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'answered_decision', actions: ['CONFIRM_UNIT_MOVE'] });
  const mv = (room.state.phase_state as Dict).movement as Dict;
  assert.equal(mv._scatter_unit_id, '');
  assert.equal(mv._reactive_move_owner, 0);
  assert.equal(room.state.units.U_GROT_TANKS.models[0].position.y, 1500, 'nothing staged: the Grot Tanks stay where they were');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1);
  t.stop();
});
