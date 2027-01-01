// Human mid-action decisions through a Room (src/decisions.ts): routing to
// the deciding seat, `waiting` for the others, answering with `decide`
// (only that seat, only a response type, action.player set by the room),
// closing on the state, re-sending on rejoin, surviving a restart, and the
// turn timer's answer. Toy phase first; then the real engine: cf_g01 with
// P2 as a human seat — the FIRE OVERWATCH window Godot's AI answered inside
// END_MOVEMENT is answered over the protocol and lands on the same hashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { GodotPackedVector2Array, GodotVector2, Phase } from '@w40k/engine/state';
import { InProcessLink, MemoryRoomStore, Room, TurnTimer, stateHashes } from '../src/index.ts';
import type { RoomStore } from '../src/index.ts';
import { freshContext, loadOpening, localEffect } from './support/cf-opening.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const MISSION = 'a_tempting_target';
/** A toy phase whose actions raise and answer decisions the way the engine does (flags in state + a decision_required event). */
const toy: PhaseHandler = {
  phase: Phase.COMMAND,
  actionTypes: new Set(['RI_OFFER', 'USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT', 'OPEN_WINDOW', 'USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM', 'DRAW', 'RESOLVE_TEMPTING_TARGET', 'ASK', 'ANSWER', 'ADD', 'NEXT_PHASE', 'END_COMMAND', 'SHOOT', 'ALLOCATE_SAVES', 'CO_OFFER', 'FIGHT_ON', 'FIGHTER_UP', 'AI_SHOOT', 'USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM', 'ADVANCE', 'DECLINE_COMMAND_REROLL', 'HI_OFFER', 'USE_HEROIC_INTERVENTION', 'APPLY_HEROIC_INTERVENTION_MOVE', 'AI_PILE_IN', 'END_CONSOLIDATION']),
  validate: (_c, state, a: Action) => {
    if (a.type === 'RESOLVE_TEMPTING_TARGET' && state.secondary_missions?.player_state?.[String(a.player)]?.active?.[0]?.pending_interaction !== true) return { valid: false, errors: [`No pending A Tempting Target interaction for player ${String(a.player)}`] };
    return { valid: true };
  },
  process: (_ctx, state, a: Action, tx) => {
    const p = Number(a.player);
    switch (a.type) {
      case 'OPEN_WINDOW':
        tx.emit({ type: 'decision_required', kind: 'stratagem_window', player: 2, data: { window_id: 'w_test', offers: [{ stratagem_id: 'x' }] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: { player: 2, window_id: 'w_test' } }] };
      case 'USE_WINDOW_STRATAGEM':
      case 'DECLINE_WINDOW_STRATAGEM':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: {} }, { op: 'set', path: 'meta.window_answer', value: `${String(a.type)} by P${p}` }] };
      case 'DRAW': // P1 draws A Tempting Target: the OPPONENT picks the objective (engine event: player = the drawer)
        tx.emit({ type: 'decision_required', kind: 'secondary_interaction', player: p, data: { mission_id: MISSION, interaction_type: 'opponent_selects_objective', details: {} } });
        return { success: true, changes: [{ op: 'set', path: 'secondary_missions', value: { player_state: { [String(p)]: { active: [{ id: MISSION, pending_interaction: true }] } } } }] };
      case 'RESOLVE_TEMPTING_TARGET':
        return { success: true, changes: [{ op: 'set', path: `secondary_missions.player_state.${p}.active.0.pending_interaction`, value: false }, { op: 'set', path: 'meta.tempting', value: a.objective_id }] };
      case 'RI_OFFER': // the defender (P2) may bring a unit in from reserves now, in P1's turn
        tx.emit({ type: 'decision_required', kind: 'rapid_ingress', player: 2, data: { eligible_units: ['U9'] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.movement', value: { _awaiting_rapid_ingress: true } }] };
      case 'USE_RAPID_INGRESS':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.movement._awaiting_rapid_ingress', value: false }, { op: 'set', path: 'phase_state.movement._rapid_ingress_unit_id', value: String(a.unit_id) }, { op: 'set', path: 'meta.ingress', value: p }] };
      case 'PLACE_RAPID_INGRESS_REINFORCEMENT':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.movement._rapid_ingress_unit_id', value: '' }, { op: 'set', path: 'meta.placed', value: a.unit_id }] };
      case 'SHOOT': // P1 shoots P2's unit: two save batches; shooting announces them with the phase signal (decider in data)
        tx.emit({ type: 'phase_signal', name: 'saves_required', data: { save_data_list: [{ target_unit_id: 'U2', batch: 1 }], decider: 2 } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.shooting', value: { pending_save_data: [{ batch: 1 }, { batch: 2 }] } }] };
      case 'ALLOCATE_SAVES': {
        const left = (state.phase_state.shooting.pending_save_data as unknown[]).slice(1);
        if (left.length > 0) tx.emit({ type: 'phase_signal', name: 'saves_required', data: { save_data_list: [{ target_unit_id: 'U2', batch: 2 }], decider: 2 } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.shooting.pending_save_data', value: left }, { op: 'set', path: 'meta.saves_by', value: `${String(state.meta.saves_by ?? '')}P${p}${a.auto_timeout === true ? '(timeout)' : ''};` }] };
      }
      case 'CO_OFFER': // the fight sequence offers P2 a Counter-Offensive (flag in the phase locals + decision_required)
        tx.emit({ type: 'decision_required', kind: 'counter_offensive', player: 2, data: { eligible_units: [{ unit_id: 'U2' }] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.fight', value: { awaiting_counter_offensive: true } }] };
      case 'FIGHT_ON': // the engine moves on and drops the offer without an answer
        return { success: true, changes: [{ op: 'set', path: 'phase_state.fight.awaiting_counter_offensive', value: false }] };
      case 'AI_SHOOT': // P1's shot offers the defender P2 a reactive stratagem (shooting announces it as a phase signal)
        tx.emit({ type: 'phase_signal', name: 'reactive_stratagem_opportunity', data: { defending_player: 2, available_stratagems: [{ stratagem: { id: 'smokescreen_11e' }, eligible_units: ['U2'] }], target_unit_ids: ['U2'] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.shooting', value: { awaiting_reactive_stratagem: true } }] };
      case 'USE_REACTIVE_STRATAGEM': // one used, another still on offer: shooting opens the window again with what is left
        tx.emit({ type: 'phase_signal', name: 'reactive_stratagem_opportunity', data: { defending_player: 2, available_stratagems: [{ stratagem: { id: 'armour_of_contempt' }, eligible_units: ['U2'] }], target_unit_ids: ['U2'] } });
        return { success: true, changes: [{ op: 'set', path: 'meta.used', value: `${String(state.meta.used ?? '')}${String(a.stratagem_id)};` }] };
      case 'DECLINE_REACTIVE_STRATAGEM':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.shooting.awaiting_reactive_stratagem', value: false }, { op: 'set', path: 'meta.declined', value: p }] };
      case 'FIGHTER_UP': // P2's unit is the active fighter: assign its attacks (fight prompt, no fixed response type)
        tx.emit({ type: 'decision_required', kind: 'attack_assignment', player: 2, data: { unit_id: 'U2', targets: { U1: {} } } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.fight', value: { active_fighter_id: 'U2' } }] };
      case 'ASK': // a kind with no state predicate (closes on its seat's answer or a phase change)
        tx.emit({ type: 'decision_required', kind: 'sweeping_advance', player: 2, data: { unit_id: 'U1' } });
        return { success: true, changes: [] };
      case 'ANSWER':
        return { success: true, changes: [{ op: 'set', path: 'meta.answered', value: p }] };
      case 'AI_PILE_IN': // SELECT_FIGHTER of the AI's unit: a pile_in decision for P2 (a kind with no state predicate)
        tx.emit({ type: 'decision_required', kind: 'pile_in', player: 2, data: { unit_id: 'G2', max_distance: 3 } });
        return { success: true, changes: [{ op: 'set', path: 'meta.offer_players', value: [1] }] };
      case 'END_CONSOLIDATION':
        return { success: true, changes: [{ op: 'set', path: 'meta.phase_done', value: true }] };
      case 'HI_OFFER': // the charged player (P2) may Heroically Intervene in P1's charge phase
        tx.emit({ type: 'decision_required', kind: 'heroic_intervention', player: 2, data: { unit_id: 'U2' } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge', value: { awaiting_heroic_intervention: true, heroic_intervention_pending_charge: {} } }] };
      case 'USE_HEROIC_INTERVENTION': // the 2D6 succeeded: the move is pending
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge.awaiting_heroic_intervention', value: false }, { op: 'set', path: 'phase_state.charge.heroic_intervention_pending_charge', value: { distance: 5 } }] };
      case 'APPLY_HEROIC_INTERVENTION_MOVE':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge.heroic_intervention_pending_charge', value: {} }, { op: 'set', path: 'meta.hi_moved', value: true }] };
      case 'ADVANCE': // an Advance roll the active player may re-roll (MovementPhase _awaiting_reroll_decision)
        tx.emit({ type: 'decision_required', kind: 'command_reroll', player: p, data: { unit_id: 'U1' } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.movement', value: { _awaiting_reroll_decision: true } }, { op: 'set', path: 'meta.advances', value: Number(state.meta.advances ?? 0) + 1 }] };
      case 'DECLINE_COMMAND_REROLL':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.movement._awaiting_reroll_decision', value: false }] };
      case 'ADD':
        return { success: true, changes: [{ op: 'set', path: `players.${p}.vp`, value: Number(state.players[String(p)].vp) + 1 }] };
      case 'NEXT_PHASE':
        return { success: true, changes: [{ op: 'set', path: 'meta.phase', value: Phase.MOVEMENT }] };
      case 'END_COMMAND':
        return { success: true, changes: [{ op: 'set', path: `secondary_missions.player_state.1.active`, value: [] }, { op: 'set', path: 'meta.ended', value: true }] };
      default:
        return { success: true, changes: [] };
    }
  },
};

function makeRoom(store?: RoomStore, aiSeats: number[] = [], board: State['board'] = {}): Room {
  const ctx = createContext({ registry: new PhaseRegistry([toy]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: (p: number) => aiSeats.includes(p), networked: true } });
  const state: State = { meta: { phase: Phase.COMMAND, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
  return Room.create({ room: 'toy', ctx, state, tokens: { '1': 'a', '2': 'b' }, store, rngSeeds: 'none', spectators: {} });
}

function join(room: Room): { a: InProcessLink; b: InProcessLink; w: InProcessLink } {
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  const w = new InProcessLink(room, { player: 0, token: '', spectator: { id: 'tv' } });
  assert.ok(a.connect() && b.connect() && w.connect());
  return { a, b, w };
}

test('a stratagem window in P1\'s turn: P2 gets the decision, P1 and spectators get `waiting`; only P2 may answer, with a response type', () => {
  const room = makeRoom();
  const { a, b, w } = join(room);
  a.client.submit({ type: 'OPEN_WINDOW' });
  const [d] = room.openDecisions();
  assert.deepEqual({ kind: d.kind, player: d.player, actingPlayer: d.actingPlayer, responses: d.responses }, { kind: 'stratagem_window', player: 2, actingPlayer: 2, responses: ['USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM'] });
  assert.deepEqual([...b.client.decisions.keys()], [d.id]);
  assert.deepEqual(b.client.decisions.get(d.id)!.data.offers, [{ stratagem_id: 'x' }]);
  assert.deepEqual([...a.client.decisions.keys()], []);
  assert.deepEqual(a.client.waiting.get(d.id), { kind: 'stratagem_window', player: 2 });
  assert.deepEqual(w.client.waiting.get(d.id), { kind: 'stratagem_window', player: 2 });
  a.client.decide(d.id, { type: 'DECLINE_WINDOW_STRATAGEM' }, 'r1');
  assert.deepEqual(a.client.rejections.at(-1), { actionType: 'DECLINE_WINDOW_STRATAGEM', reason: `decision ${d.id} is Player 2's`, ref: 'r1' });
  b.client.decide(d.id, { type: 'ADD' });
  assert.match(b.client.rejections.at(-1)!.reason, /ADD does not answer stratagem_window/);
  b.client.decide('d999.1', { type: 'DECLINE_WINDOW_STRATAGEM' });
  assert.match(b.client.rejections.at(-1)!.reason, /no open decision d999.1/);
  w.client.decide(d.id, { type: 'DECLINE_WINDOW_STRATAGEM' });
  assert.equal(w.client.rejections.at(-1)!.reason, 'spectators cannot act');
  const seq = room.currentSeq;
  b.client.decide(d.id, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1 });
  assert.equal(room.currentSeq, seq + 1);
  assert.equal(room.state.meta.window_answer, 'DECLINE_WINDOW_STRATAGEM by P2', 'the room sets action.player to the acting player');
  assert.deepEqual(room.openDecisions(), []);
  for (const l of [a, b, w]) assert.equal(l.client.decisions.size + l.client.waiting.size, 0, 'decision_closed reached everyone');
});

test('a seat that asks for a fresh copy of the game (resync) keeps its open question; so do the others', () => {
  const room = makeRoom();
  const { a, b, w } = join(room);
  a.client.submit({ type: 'OPEN_WINDOW' });
  const [d] = room.openDecisions();
  for (const l of [a, b, w]) l.client.resync('test');
  assert.deepEqual([...b.client.decisions.keys()], [d.id]);
  assert.deepEqual([a, b, w].map((l) => l.client.waiting.has(d.id)), [true, false, true]);
  b.client.decide(d.id, { type: 'DECLINE_WINDOW_STRATAGEM' });
  assert.deepEqual(room.openDecisions(), []);
});

test('A Tempting Target drawn by P1: the opponent (P2) decides, the RESOLVE action is P1\'s — the seat checks alone could not route it', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'DRAW' });
  const [d] = room.openDecisions();
  assert.deepEqual({ kind: d.kind, player: d.player, actingPlayer: d.actingPlayer, responses: d.responses }, { kind: 'secondary_interaction', player: 2, actingPlayer: 1, responses: ['RESOLVE_TEMPTING_TARGET'] });
  // as a plain action P2 cannot submit it (authority: the action is P1's)
  b.client.submit({ type: 'RESOLVE_TEMPTING_TARGET', player: 1, objective_id: 'obj_nml' });
  assert.match(b.client.rejections.at(-1)!.reason, /Player ID mismatch/);
  a.client.decide(d.id, { type: 'RESOLVE_TEMPTING_TARGET', objective_id: 'obj_nml' });
  assert.match(a.client.rejections.at(-1)!.reason, /is Player 2's/);
  b.client.decide(d.id, { type: 'RESOLVE_TEMPTING_TARGET', objective_id: 'obj_nml' });
  assert.equal(room.state.meta.tempting, 'obj_nml');
  assert.equal(room.lastResult().action.player, 1);
  assert.equal(room.lastResult().by, 2);
  assert.deepEqual(room.openDecisions(), [], 'closed: the card is no longer pending');
});

test('the deciding seat may answer its own decision as a plain action out of turn (Godot allows_cross_turn_action overrides); other actions stay refused', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  b.client.submit({ type: 'USE_RAPID_INGRESS', unit_id: 'U9' });
  assert.equal(b.client.rejections.at(-1)!.reason, 'Not your turn', 'no open decision: refused');
  a.client.submit({ type: 'RI_OFFER' });
  b.client.submit({ type: 'ADD' });
  assert.equal(b.client.rejections.at(-1)!.reason, 'Not your turn', 'not a response type: refused');
  b.client.submit({ type: 'USE_RAPID_INGRESS', unit_id: 'U9' });
  assert.equal(room.state.meta.ingress, 2, JSON.stringify(b.client.rejections.at(-1)) + JSON.stringify(room.openDecisions()));
  assert.equal(room.openDecisions().length, 1, 'still open until the unit is placed');
  b.client.submit({ type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: 'U9' });
  assert.equal(room.state.meta.placed, 'U9', JSON.stringify(b.client.rejections.at(-1)));
  assert.deepEqual(room.openDecisions(), []);
});

test('Rapid Ingress of an AI seat: its use/decline choice holds the turn; after USE its placement does not (a refused one is only logged in Godot) — the active human plays on', () => {
  const room = makeRoom(undefined, [2]);
  const { a, b } = join(room);
  a.client.submit({ type: 'RI_OFFER' });
  assert.equal(room.waitingOn(), 2, 'the AI seat\'s choice holds the turn');
  b.client.submit({ type: 'USE_RAPID_INGRESS', unit_id: 'U9' });
  assert.equal(room.state.meta.ingress, 2);
  assert.equal(room.openDecisions().length, 1, 'the placement may still come (the decision stays open)');
  assert.equal(room.waitingOn(), 1, 'but the game waits on the active player again (AIPlayer._execute_rapid_ingress_sequence: placement refused -> push_error only)');
  a.client.submit({ type: 'ADD' });
  assert.equal(room.state.players['1'].vp, 1, `the active human acts: ${JSON.stringify(a.client.rejections.at(-1))}`);
  // a HUMAN seat's placement stage keeps holding the turn (its placement dialog is modal)
  const h = makeRoom();
  const j = join(h);
  j.a.client.submit({ type: 'RI_OFFER' });
  j.b.client.submit({ type: 'USE_RAPID_INGRESS', unit_id: 'U9' });
  assert.equal(h.waitingOn(), 2, 'the human RI player still places');
});

test('a human seat answers its own open offer before anything else (Godot\'s modal dialog): no second Advance roll while the re-roll is pending', () => {
  const room = makeRoom();
  const { a } = join(room);
  a.client.submit({ type: 'ADVANCE' });
  assert.equal(room.state.meta.advances, 1);
  assert.equal(room.openDecisions()[0]?.kind, 'command_reroll');
  a.client.submit({ type: 'ADVANCE' });
  assert.match(a.client.rejections.at(-1)!.reason, /answer your command_reroll decision first/);
  assert.equal(room.state.meta.advances, 1, 'no fresh roll');
  a.client.submit({ type: 'DECLINE_COMMAND_REROLL' });
  assert.deepEqual(room.openDecisions(), [], JSON.stringify(a.client.rejections.at(-1)));
  a.client.submit({ type: 'ADVANCE' });
  assert.equal(room.state.meta.advances, 2, 'answered: the seat plays on');
  // an AI seat's offer does not gate it (Godot's single AIPlayer answers in its own flow)
  const ai = makeRoom(undefined, [1]);
  const j = join(ai);
  j.a.client.submit({ type: 'ADVANCE' });
  j.a.client.submit({ type: 'ADVANCE' });
  assert.equal(ai.state.meta.advances, 2);
});

test('Heroic Intervention: after a successful roll the move is still the intervening player\'s — the game waits on them until it is applied', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'HI_OFFER' });
  assert.equal(room.waitingOn(), 2);
  b.client.submit({ type: 'USE_HEROIC_INTERVENTION', unit_id: 'U2' });
  assert.equal(room.openDecisions()[0]?.kind, 'heroic_intervention', 'open while the move is pending');
  assert.equal(room.waitingOn(), 2, 'the room waits on the intervening player (ChargePhase offers them APPLY / ABORT)');
  b.client.submit({ type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U2' });
  assert.equal(room.state.meta.hi_moved, true, JSON.stringify(b.client.rejections.at(-1)));
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1);
});

test('Godot typed values in the room\'s state (a new game\'s PackedVector2Array terrain, Vector2 objectives) reach the clients as the sync hashes read them: no desync', () => {
  const v = (x: number, y: number): GodotVector2 => new GodotVector2(x, y);
  const room = makeRoom(undefined, [], { terrain: [{ id: 't1', polygon: new GodotPackedVector2Array([v(0, 0), v(100, 0), v(100, 50)]), position: v(50, 25) }], objectives: [{ id: 'o1', position: v(880, 1200) }] });
  const { a, b } = join(room);
  a.client.submit({ type: 'ADD' });
  a.client.submit({ type: 'ADD' });
  assert.equal(room.currentSeq, 2);
  assert.deepEqual([a.client.desyncs, b.client.desyncs], [[], []], 'hash-equal after every result');
  assert.deepEqual((b.client.state as State).board.terrain[0].polygon, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], 'a polygon arrives as the plain array the engine reads (not {"data": [...]})');
});

test('an AI seat\'s decision the engine offers it nothing for does not hold the turn (g68 Y6-7: only P1\'s END_CONSOLIDATION is offered)', () => {
  // the toy phase with an offers hook: meta.offer_players (default: the active player)
  const offering: PhaseHandler = { ...toy, availableActions: (_c: unknown, st: State) => ((st.meta.offer_players as number[] | undefined) ?? [Number(st.meta.active_player)]).map((p) => ({ type: 'X', player: p })) } as unknown as PhaseHandler;
  const ctx = createContext({ registry: new PhaseRegistry([offering]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: (p: number) => p === 2, networked: true } });
  const state: State = { meta: { phase: Phase.COMMAND, active_player: 2, battle_round: 3 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
  const room = Room.create({ room: 'toy-offers', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  const { a, b } = join(room);
  b.client.submit({ type: 'AI_PILE_IN' });
  assert.equal(room.openDecisions()[0]?.kind, 'pile_in');
  assert.equal(room.waitingOn(), 1, 'the engine offers only P1: the human acts');
  a.client.submit({ type: 'END_CONSOLIDATION' });
  assert.equal(room.state.meta.phase_done, true, JSON.stringify(a.client.rejections.at(-1)));
  // an offer that names no player may be the deciding seat's (MovementPhase's USE_RAPID_INGRESS): no conclusion, it holds
  const r2 = Room.create({ room: 'toy-offers-2', ctx: createContext({ registry: new PhaseRegistry([{ ...offering, availableActions: () => [{ type: 'END_X', player: 1 }, { type: 'USE_X' }] } as unknown as PhaseHandler]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: (p: number) => p === 2, networked: true } }), state: { ...structuredClone(state), meta: { phase: Phase.COMMAND, active_player: 1, battle_round: 3 } }, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  const j2 = join(r2);
  j2.a.client.submit({ type: 'AI_PILE_IN' });
  assert.equal(r2.openDecisions()[0]?.kind, 'pile_in');
  assert.equal(r2.waitingOn(), 2, 'an offer without a player or a unit: the AI seat\'s decision keeps the turn');
  // an offer without a player names a unit: its owner's (g70 R5 #668: CONSOLIDATE {unit_id} of P1's unit + P1's END_CONSOLIDATION)
  const r3 = Room.create({ room: 'toy-offers-3', ctx: createContext({ registry: new PhaseRegistry([{ ...offering, availableActions: () => [{ type: 'CONSOLIDATE', unit_id: 'U1' }, { type: 'END_X', player: 1 }] } as unknown as PhaseHandler]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: (p: number) => p === 2, networked: true } }), state: { ...structuredClone(state), units: { U1: { owner: 1 } }, meta: { phase: Phase.COMMAND, active_player: 1, battle_round: 5 } }, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  join(r3).a.client.submit({ type: 'AI_PILE_IN' });
  assert.equal(r3.waitingOn(), 1, 'the unit\'s owner is offered, the AI is not: the human acts');
});

test('a human seat\'s open decision goes before an AI seat\'s (its dialog is modal; the AI waits on it: g70 R5 #818)', () => {
  const room = makeRoom(undefined, [2]);
  const { a } = join(room);
  a.client.submit({ type: 'AI_PILE_IN' });
  a.client.submit({ type: 'ADVANCE' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['pile_in', 2], ['command_reroll', 1]]);
  assert.equal(room.waitingOn(), 1, 'the human\'s prompt first, though the AI\'s decision is older');
});

test('a kind without a state predicate closes on its seat\'s answer or a phase change; unrelated actions keep it open', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'ASK' });
  const [d] = room.openDecisions();
  assert.deepEqual(d.responses, []);
  a.client.submit({ type: 'ADD' });
  assert.equal(room.openDecisions().length, 1, 'P1 acting does not answer P2\'s decision');
  b.client.decide(d.id, { type: 'ANSWER' });
  assert.equal(room.state.meta.answered, 2);
  assert.deepEqual(room.openDecisions(), []);
  a.client.submit({ type: 'ASK' });
  assert.equal(room.openDecisions().length, 1);
  a.client.submit({ type: 'NEXT_PHASE' });
  assert.deepEqual(room.openDecisions(), [], 'a phase change closes it');
});

test('saves: a shooting saves_required phase signal opens P2\'s saves decision (decider from data); it stays open across the attack\'s batches, the room waits on P2, and a timeout rolls them', () => {
  const room = makeRoom();
  const { a, b, w } = join(room);
  a.client.submit({ type: 'SHOOT' });
  const [d] = room.openDecisions();
  assert.deepEqual({ kind: d.kind, player: d.player, acting: d.actingPlayer, responses: d.responses }, { kind: 'saves', player: 2, acting: 2, responses: ['ALLOCATE_SAVES', 'APPLY_SAVES', 'APPLY_MELEE_SAVES'] });
  assert.deepEqual([...b.client.decisions.keys()], [d.id]);
  assert.deepEqual([...a.client.waiting.keys()], [d.id]);
  assert.deepEqual([...w.client.waiting.keys()], [d.id]);
  assert.equal(room.waitingOn(), 2, 'the attacker\'s turn waits on the defender');
  assert.equal(a.client.waitingOn, 2);
  // P1 may not roll P2's saves; P2 answers out of turn
  a.client.submit({ type: 'ALLOCATE_SAVES', payload: {} });
  assert.equal(room.state.meta.saves_by, undefined);
  b.client.decide(d.id, { type: 'ALLOCATE_SAVES', payload: {} });
  assert.deepEqual(b.client.rejections, []);
  assert.deepEqual(room.openDecisions().map((x) => x.id), [d.id], 'the second batch keeps the same decision (deduped re-emit)');
  b.client.submit({ type: 'ALLOCATE_SAVES', payload: {} });
  assert.deepEqual(b.client.rejections, []);
  assert.equal(room.state.meta.saves_by, 'P2;P2;');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1);
  assert.equal(b.client.decisions.size + a.client.waiting.size, 0);
  // the turn timer rolls them for the defender
  const c = { now: 0 };
  const t = new TurnTimer(room, { clock: () => c.now, maxConsecutiveTimeouts: 3 }); // two timeouts in a row; Godot's 2 would end the game
  t.start();
  a.client.submit({ type: 'SHOOT' });
  for (let i = 0; i < 2; i++) {
    assert.equal(t.waitingOn(), 2);
    c.now = t.deadline;
    const r = t.tick()!;
    assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'answered_decision', actions: ['ALLOCATE_SAVES'] });
  }
  assert.equal(room.state.meta.saves_by, 'P2;P2;P2(timeout);P2(timeout);');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(t.waitingOn(), 1);
});

test('an offer the engine drops (its phase flag cleared) closes the decision: the room stops waiting on that seat', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'CO_OFFER' });
  const [d] = room.openDecisions();
  assert.deepEqual([d.kind, d.player], ['counter_offensive', 2]);
  assert.equal(room.waitingOn(), 2);
  a.client.submit({ type: 'ADD' });
  assert.match(String(a.client.rejections.at(-1)?.reason), /waiting for P2 \(counter_offensive\)/, 'the game waits on P2: P1 does not act meanwhile');
  assert.equal(room.openDecisions().length, 1, 'still offered');
  room.submitSystem({ type: 'FIGHT_ON' }); // the engine drops the offer (here: a room action)
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1);
  assert.equal(b.client.decisions.size, 0, 'P2 told it closed');
});

test('an AI seat\'s open offer does not hold the other seat (Godot\'s single AIPlayer acts for either AI seat)', () => {
  const room = makeRoom(undefined, [2]);
  const { a } = join(room);
  a.client.submit({ type: 'CO_OFFER' });
  assert.equal(room.openDecisions().length, 1);
  a.client.submit({ type: 'ADD' });
  assert.deepEqual(a.client.rejections, [], 'P1 acts while the AI seat\'s offer is open');
  a.client.submit({ type: 'ANSWER' });
  assert.deepEqual(a.client.rejections, []);
});

test('reactive stratagem: shooting\'s reactive_stratagem_opportunity signal opens the defender\'s decision; the room waits on it; the defender declines', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'AI_SHOOT' });
  const [d] = room.openDecisions();
  assert.deepEqual([d.kind, d.player, d.actingPlayer, d.responses], ['reactive_stratagem', 2, 2, ['USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM']]);
  assert.equal(room.waitingOn(), 2);
  a.client.submit({ type: 'ADD' });
  assert.match(String(a.client.rejections.at(-1)?.reason), /waiting for P2 \(reactive_stratagem\)/);
  b.client.decide(d.id, { type: 'DECLINE_REACTIVE_STRATAGEM' });
  assert.equal(room.state.meta.declined, 2);
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1);
});

test('reactive stratagem: after one is used the question is asked anew, with what is left; a late answer to the old one is refused', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  const offered = (d: Dict): string[] => (d.data.available_stratagems as Dict[]).map((o) => String(o.stratagem.id));
  a.client.submit({ type: 'AI_SHOOT' });
  const [first] = room.openDecisions();
  // a person and the new AI answer the question by its id
  b.client.decide(first.id, { type: 'USE_REACTIVE_STRATAGEM', stratagem_id: 'smokescreen_11e' });
  const [second, ...more] = room.openDecisions();
  assert.equal(more.length, 0);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(offered(second), ['armour_of_contempt']);
  assert.deepEqual([...b.client.decisions.values()].map((d) => [d.id, offered(d)]), [[second.id, ['armour_of_contempt']]], 'the defender\'s client has the new list');
  assert.equal(room.waitingOn(), 2);
  // still on its way when the first answer was taken: not applied to the new question
  b.client.decide(first.id, { type: 'DECLINE_REACTIVE_STRATAGEM' });
  assert.match(String(b.client.rejections.at(-1)?.reason), /no open decision/);
  assert.equal(room.decideSystem(first.id, { type: 'DECLINE_REACTIVE_STRATAGEM' }).ok, false, 'nor a turn timer\'s');
  assert.equal(room.state.meta.declined, undefined);
  assert.equal(room.openDecisions()[0].id, second.id);
  // the older AI sends the action itself, without the question's id
  b.client.submit({ type: 'DECLINE_REACTIVE_STRATAGEM' });
  assert.equal(room.state.meta.declined, 2);
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(b.client.decisions.size, 0);
  assert.equal(room.state.meta.used, 'smokescreen_11e;');
});

test('a fight prompt closes on its seat\'s answer although the fight locals still describe it; that answer may come out of turn', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  a.client.submit({ type: 'FIGHTER_UP' });
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['attack_assignment', 2]]);
  assert.equal(room.waitingOn(), 2);
  b.client.submit({ type: 'ANSWER' }); // P2 acts in P1's turn: its own prompt
  assert.deepEqual(b.client.rejections, []);
  assert.equal(room.state.meta.answered, 2);
  assert.equal(room.state.phase_state.fight.active_fighter_id, 'U2', 'still the active fighter');
  assert.deepEqual(room.openDecisions(), [], 'answered: closed');
  assert.equal(room.waitingOn(), 1);
});

test('concede: a seat surrenders over the protocol, the other seat wins; spectators cannot; later actions are refused', () => {
  const room = makeRoom();
  const { a, b, w } = join(room);
  w.client.o.send({ t: 'concede' });
  assert.equal(room.gameOver, null, 'a spectator cannot concede');
  b.client.concede();
  assert.deepEqual(room.gameOver, { winner: 1, reason: 'concede' });
  for (const l of [a, b, w]) assert.deepEqual(l.received.filter((m) => m.t === 'game_over'), [{ t: 'game_over', winner: 1, reason: 'concede' }]);
  a.client.submit({ type: 'ADD' });
  assert.match(String(a.client.rejections.at(-1)?.reason), /game over \(concede\)/);
  a.client.concede();
  assert.deepEqual(room.gameOver, { winner: 1, reason: 'concede' }, 'once over, stays over');
});

test('open decisions are re-sent on rejoin (seat: decision, spectator: waiting) and survive a server restart', () => {
  const store = new MemoryRoomStore();
  const room = makeRoom(store);
  const { a, b, w } = join(room);
  b.kill();
  w.kill();
  a.client.submit({ type: 'OPEN_WINDOW' });
  const id = room.openDecisions()[0].id;
  assert.equal(b.client.decisions.size, 0, 'P2 was away');
  assert.ok(b.connect());
  assert.deepEqual([...b.client.decisions.keys()], [id]);
  assert.ok(w.connect());
  assert.deepEqual([...w.client.waiting.keys()], [id]);
  // restart
  const back = Room.restore(store, 'toy', () => createContext({ registry: new PhaseRegistry([toy]), seeds: new SeedSource({ freshSeed: () => 1 }) }), { rngSeeds: 'none', spectators: {} });
  assert.deepEqual(back.openDecisions().map((d) => d.id), [id]);
  const b2 = new InProcessLink(back, { player: 2, token: 'b' });
  b2.client.state = b.client.state;
  b2.client.seq = b.client.seq;
  assert.ok(b2.connect());
  assert.deepEqual([...b2.client.decisions.keys()], [id]);
  b2.client.decide(id, { type: 'USE_WINDOW_STRATAGEM', stratagem_id: 'x' });
  assert.equal(back.state.meta.window_answer, 'USE_WINDOW_STRATAGEM by P2');
  assert.deepEqual(back.openDecisions(), []);
});

test('turn timer: the deciding seat is the one waited on; a timeout declines the window for it; a card with no timeout answer falls back to the phase end', () => {
  const room = makeRoom();
  const { a, b } = join(room);
  const c = { now: 0 };
  const t = new TurnTimer(room, { clock: () => c.now });
  t.start();
  a.client.submit({ type: 'OPEN_WINDOW' });
  assert.equal(t.waitingOn(), 2);
  assert.equal(b.client.timer!.player, 2);
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'answered_decision', actions: ['DECLINE_WINDOW_STRATAGEM'] });
  assert.deepEqual(room.lastResult().action, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2, auto_timeout: true, window_id: 'w_test' });
  assert.deepEqual(room.openDecisions(), []);
  a.client.submit({ type: 'DRAW' });
  assert.equal(t.waitingOn(), 2);
  c.now = t.deadline;
  const r2 = t.tick()!;
  assert.deepEqual({ outcome: r2.outcome, actions: r2.actions }, { outcome: 'auto_end', actions: ['END_COMMAND'] }, 'END_COMMAND auto-resolves the card (Godot _auto_resolve_pending_interaction)');
  assert.deepEqual(room.openDecisions(), []);
});

// ── the real engine ─────────────────────────────────────────────────────

const opening = loadOpening();

function playOpening(humanP2: boolean): { room: Room; a: InProcessLink; b: InProcessLink } {
  const ctx = freshContext(opening.source);
  // the seats only (meta.game_config is hashed state and stays as recorded)
  if (humanP2) ctx.seats = { isAi: (p: number) => p === 1, networked: false };
  const room = Room.create({ room: 'cf_g01', ctx, state: cloneValue(opening.source.initialState), tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect });
  const a = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  const b = new InProcessLink(room, { player: 2, token: 'b', localEffect });
  assert.ok(a.connect() && b.connect());
  assert.ok(room.start().ok);
  // up to P1's first END_MOVEMENT (it opens P2's FIRE OVERWATCH window; the script goes on into SHOOTING)
  const end = opening.script.findIndex((e) => e.action.type === 'END_MOVEMENT');
  assert.ok(end > 0);
  for (const e of opening.script.slice(0, end + 1)) {
    const l = Math.trunc(Number(e.action.player ?? room.state.meta.active_player)) === 1 ? a : b;
    const seq = room.currentSeq;
    l.client.submit(e.action);
    assert.equal(room.currentSeq, seq + 1, `${String(e.action.type)} (P${l.client.o.player}${humanP2 ? ', P2 human' : ''}): ${JSON.stringify(l.client.rejections.at(-1))}`);
  }
  return { room, a, b };
}

test('cf_g01 with P2 human: the end-of-movement FIRE OVERWATCH window becomes P2\'s decision; answered over the protocol with Godot\'s choice, both hashes equal the AI-decided game', () => {
  const ai = playOpening(false);
  const h = playOpening(true);
  const open = h.room.openDecisions();
  assert.equal(open.length, 1);
  const d = open[0];
  assert.deepEqual({ kind: d.kind, player: d.player, window: d.data.window_id }, { kind: 'stratagem_window', player: 2, window: 'movement_phase_end' });
  assert.deepEqual([...h.b.client.decisions.keys()], [d.id]);
  assert.deepEqual([...h.a.client.waiting.keys()], [d.id]);
  assert.notDeepEqual(stateHashes(h.room.state), stateHashes(ai.room.state), 'paused before the answer');
  // Godot's AI answer for this window (the bundle's ai_window_decisions[0])
  const rec = (opening.source.aiWindowDecisions as Dict[])[0];
  assert.deepEqual({ player: rec.player, window: rec.window_id }, { player: 2, window: 'movement_phase_end' });
  const ans = rec.decision as Dict;
  h.b.client.decide(d.id, { type: 'USE_WINDOW_STRATAGEM', window_id: d.data.window_id, stratagem_id: ans.stratagem_id, target_unit_id: ans.target_unit_id, context: ans.context });
  assert.deepEqual(h.b.client.rejections, []);
  assert.deepEqual(h.room.openDecisions(), []);
  assert.deepEqual(stateHashes(h.room.state), stateHashes(ai.room.state), 'state + extended hash equal the AI-decided game');
  for (const l of [h.a, h.b]) {
    assert.deepEqual(l.client.hashes(), stateHashes(h.room.state));
    assert.equal(l.client.decisions.size + l.client.waiting.size, 0);
  }
  // only the (unhashed) action history differs: the END_MOVEMENT that paused for the window is logged too
  // (the phase did not end inside it), and the stratagem after it instead of inside it
  const { history: hh, ...hRest } = JSON.parse(JSON.stringify(h.room.state));
  const { history: ah, ...aRest } = JSON.parse(JSON.stringify(ai.room.state));
  assert.deepEqual(hRest, aRest);
  const entries = (x: Dict[]): string[] => x.flatMap((t) => (t.actions as Dict[]).map((e) => JSON.stringify(e))).sort();
  // the multiset difference: exactly one extra entry, P1's END_MOVEMENT (as recorded: 2.1.0 bundles keep its fields)
  const extra = [...entries(hh)];
  for (const e of entries(ah)) {
    const i = extra.indexOf(e);
    assert.ok(i >= 0, `AI-decided entry missing from the human-decided history: ${e.slice(0, 200)}`);
    extra.splice(i, 1);
  }
  assert.equal(extra.length, 1, extra.map((e) => e.slice(0, 120)).join(' | '));
  assert.deepEqual([JSON.parse(extra[0]).type, JSON.parse(extra[0]).player], ['END_MOVEMENT', 1]);
});

test('a window decision closes when the next queued window of the same id goes to the other player (Y4: movement_phase_end for both)', () => {
  // P1's window opens; declining it opens P2's queued window with the SAME window_id (BasePhase's window queue).
  const both: PhaseHandler = {
    phase: Phase.MOVEMENT,
    actionTypes: new Set(['END_MOVEMENT', 'DECLINE_WINDOW_STRATAGEM']),
    validate: () => ({ valid: true }),
    process: (_ctx, state, a: Action, tx) => {
      const p = Number(a.player);
      if (a.type === 'END_MOVEMENT') {
        tx.emit({ type: 'decision_required', kind: 'stratagem_window', player: 1, data: { window_id: 'movement_phase_end', offers: [{ stratagem_id: 'impenetrable_bastion' }] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: { player: 1, window_id: 'movement_phase_end' } }] };
      }
      if (p === 1 && state.phase_state?.base?._window_pending?.player === 1) {
        tx.emit({ type: 'stratagem_window_closed', player: 1 } as never);
        tx.emit({ type: 'decision_required', kind: 'stratagem_window', player: 2, data: { window_id: 'movement_phase_end', offers: [{ stratagem_id: 'fire_overwatch_11e' }] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: { player: 2, window_id: 'movement_phase_end' } }] };
      }
      return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: {} }, { op: 'set', path: 'meta.declined_by', value: p }] };
    },
  };
  const ctx = createContext({ registry: new PhaseRegistry([both]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: Phase.MOVEMENT, active_player: 1, battle_round: 1 }, players: { '1': {}, '2': {} }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
  const room = Room.create({ room: 'both', ctx, state, tokens: { '1': 'a', '2': 'b' } });
  const open = (): string[] => room.openDecisions().map((d) => `${d.kind}/P${d.player}`);
  assert.equal(room.submit(1, { type: 'END_MOVEMENT', player: 1 }).ok, true);
  assert.deepEqual(open(), ['stratagem_window/P1']);
  assert.equal(room.waitingOn(), 1);
  assert.equal(room.submit(1, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1, window_id: 'movement_phase_end' }).ok, true);
  assert.deepEqual(open(), ['stratagem_window/P2'], "P1's decision closed, P2's opened");
  assert.equal(room.waitingOn(), 2, 'the room waits on P2 (hot-seat hands over)');
  assert.equal(room.submit(2, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2, window_id: 'movement_phase_end' }).ok, true);
  assert.deepEqual(open(), []);
  assert.equal(room.state.meta?.declined_by, 2);
});

test("an open stratagem window holds the turn over an earlier human decision of the other seat (Z4-13: Beacon vs phase_start)", () => {
  // P2 draws a Beacon (secondary_interaction, P2 picks a unit) and then P1's phase_start window opens; the engine refuses
  // P2's pick while the window is pending, so the room must wait on P1 first, then on P2.
  const beacon: PhaseHandler = {
    phase: Phase.COMMAND,
    actionTypes: new Set(['DRAW_BEACON', 'DECLINE_WINDOW_STRATAGEM', 'RESOLVE_BEACON_UNIT']),
    validate: (_c, state, a: Action) => (a.type === 'RESOLVE_BEACON_UNIT' && Object.keys(state.phase_state?.base?._window_pending ?? {}).length > 0 ? { valid: false, errors: ['Waiting for Player 1 to decide on a stratagem'] } : { valid: true }),
    process: (_ctx, state, a: Action, tx) => {
      if (a.type === 'DRAW_BEACON') {
        tx.emit({ type: 'decision_required', kind: 'secondary_interaction', player: 2, data: { mission_id: 'beacon', interaction_type: 'drawer_selects_unit', details: {} } });
        tx.emit({ type: 'decision_required', kind: 'stratagem_window', player: 1, data: { window_id: 'phase_start', offers: [{ stratagem_id: 'sword' }] } });
        return { success: true, changes: [
          { op: 'set', path: 'secondary_missions', value: { player_state: { '2': { active: [{ id: 'beacon', pending_interaction: true }] } } } },
          { op: 'set', path: 'phase_state.base._window_pending', value: { player: 1, window_id: 'phase_start' } },
        ] };
      }
      if (a.type === 'DECLINE_WINDOW_STRATAGEM') return { success: true, changes: [{ op: 'set', path: 'phase_state.base._window_pending', value: {} }] };
      return { success: true, changes: [{ op: 'set', path: 'secondary_missions.player_state.2.active.0.pending_interaction', value: false }, { op: 'set', path: 'meta.beacon', value: a.unit_id }] };
    },
  };
  const ctx = createContext({ registry: new PhaseRegistry([beacon]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: Phase.COMMAND, active_player: 2, battle_round: 1 }, players: { '1': {}, '2': {} }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
  const room = Room.create({ room: 'beacon', ctx, state, tokens: { '1': 'a', '2': 'b' } });
  assert.equal(room.submit(2, { type: 'DRAW_BEACON', player: 2 }).ok, true);
  assert.deepEqual(room.openDecisions().map((d) => `${d.kind}/P${d.player}`).sort(), ['secondary_interaction/P2', 'stratagem_window/P1']);
  assert.equal(room.waitingOn(), 1, "P1's pending window first (the engine refuses P2's pick meanwhile)");
  assert.equal(room.submit(1, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1, window_id: 'phase_start' }).ok, true);
  assert.equal(room.waitingOn(), 2, "then P2's Beacon pick");
  assert.equal(room.submit(2, { type: 'RESOLVE_BEACON_UNIT', player: 2, unit_id: 'U_BOYZ_A' }).ok, true);
  assert.equal(room.state.meta?.beacon, 'U_BOYZ_A');
});

test("the opponent's reactive Normal move holds the turn while it is open (Z3: SWIFT AS THE EAGLE in P1's Movement)", () => {
  // the reactive move's owner may act in the opponent's turn (MovementPhase.allows_cross_turn_action, the engine's
  // movementAllowsCrossTurnAction); USE_SWIFT stands for the window answer that sets the move up
  const mv: PhaseHandler & { allowsCrossTurnAction(c: unknown, s: State, a: Dict): boolean } = {
    phase: Phase.MOVEMENT,
    actionTypes: new Set(['USE_SWIFT', 'CONFIRM_UNIT_MOVE']),
    validate: () => ({ valid: true }),
    allowsCrossTurnAction: (_c, s, a) => a.type === 'USE_SWIFT' || Number(s.phase_state?.movement?._reactive_move_owner ?? 0) === Number(a.player),
    process: (_ctx, _state, a: Action) => (a.type === 'USE_SWIFT'
      ? { success: true, changes: [{ op: 'set', path: 'phase_state.movement._reactive_move_owner', value: 2 }] }
      : { success: true, changes: [{ op: 'set', path: 'phase_state.movement._reactive_move_owner', value: 0 }] }),
  };
  const ctx = createContext({ registry: new PhaseRegistry([mv]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: Phase.MOVEMENT, active_player: 1, battle_round: 1 }, players: { '1': {}, '2': {} }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { movement: { _reactive_move_owner: 0 } } };
  const room = Room.create({ room: 'swift', ctx, state, tokens: { '1': 'a', '2': 'b' } });
  assert.equal(room.waitingOn(), 1);
  assert.equal(room.submit(2, { type: 'USE_SWIFT', player: 2 }).ok, true);
  assert.equal(room.waitingOn(), 2, "P2's reactive move: the room (and the hot-seat cover) waits on P2");
  assert.equal(room.submit(2, { type: 'CONFIRM_UNIT_MOVE', player: 2 }).ok, true);
  assert.equal(room.waitingOn(), 1, 'move confirmed: back to the active player');
  // the active player's own move sets the same field: no change
  room.state.phase_state.movement._reactive_move_owner = 1;
  assert.equal(room.waitingOn(), 1);
});

test("03.03 coherency removal: each seat decides for its OWN out-of-coherency units (Godot ScoringController filters by entry.player); hash-equal", () => {
  // the engine raises ONE coherency_removal event for the active player listing every human-owned offender; the room
  // splits it per owner: P1 and P2 each get a decision with only their entries, answer it with their own removal
  // (P2 out of turn: REMOVE_MODEL_FOR_COHERENCY is turn-exempt), and may not remove the other seat's models
  const sc: PhaseHandler = {
    phase: Phase.SCORING,
    actionTypes: new Set(['END_TURN', 'REMOVE_MODEL_FOR_COHERENCY']),
    validate: (_c, state, a: Action) => (a.type === 'REMOVE_MODEL_FOR_COHERENCY' && !(state.phase_state.scoring._coherency_removal_pending as Dict[]).some((e) => e.unit_id === a.unit_id && (e.offenders as string[]).includes(String(a.model_id)))
      ? { valid: false, errors: [`Model ${String(a.model_id)} of ${String(a.unit_id)} is not an out-of-coherency offender`] } : { valid: true }),
    process: (_ctx, state, a: Action, tx) => {
      if (a.type === 'END_TURN') {
        const pending = [{ unit_id: 'U1', unit_name: 'Boyz', player: 1, offenders: ['m2'] }, { unit_id: 'U2', unit_name: 'Guard', player: 2, offenders: ['m3'] }];
        tx.emit({ type: 'decision_required', kind: 'coherency_removal', player: Number(a.player), data: { pending } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.scoring', value: { _awaiting_coherency_removal: true, _coherency_removal_pending: pending } }] };
      }
      const left = (state.phase_state.scoring._coherency_removal_pending as Dict[]).filter((e) => e.unit_id !== a.unit_id);
      return { success: true, changes: [
        { op: 'set', path: `units.${String(a.unit_id)}.removed`, value: a.model_id },
        { op: 'set', path: 'phase_state.scoring._coherency_removal_pending', value: left },
        { op: 'set', path: 'phase_state.scoring._awaiting_coherency_removal', value: left.length > 0 },
      ] };
    },
  };
  const ctx = createContext({ registry: new PhaseRegistry([sc]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: true } });
  const state: State = { meta: { phase: Phase.SCORING, active_player: 1, battle_round: 1 }, players: { '1': {}, '2': {} }, units: { U1: { owner: 1 }, U2: { owner: 2 } }, factions: {}, board: {}, phase_log: [], history: [], phase_state: { scoring: { _awaiting_coherency_removal: false, _coherency_removal_pending: [] } } };
  const room = Room.create({ room: 'coh', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  const { a, b } = join(room);
  a.client.submit({ type: 'END_TURN' });
  const open = room.openDecisions();
  assert.deepEqual(open.map((d) => `${d.kind}/P${d.player}/${(d.data.pending as Dict[]).map((e) => e.unit_id).join(',')}`), ['coherency_removal/P1/U1', 'coherency_removal/P2/U2'], 'one decision per owner, with only its entries');
  const [d1, d2] = open;
  assert.deepEqual([...a.client.decisions.keys()], [d1.id]);
  assert.deepEqual([...b.client.decisions.keys()], [d2.id]);
  assert.deepEqual(b.client.decisions.get(d2.id)!.data.pending, [{ unit_id: 'U2', unit_name: 'Guard', player: 2, offenders: ['m3'] }]);
  // cross-owner removals are refused: P1 may not answer P2's decision nor pick P2's model as a plain action
  a.client.decide(d2.id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U2', model_id: 'm3' });
  assert.match(a.client.rejections.at(-1)!.reason, /Player 2's/);
  a.client.submit({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U2', model_id: 'm3' });
  assert.match(a.client.rejections.at(-1)!.reason, /Player 2's unit/);
  assert.equal(room.state.units.U2.removed, undefined);
  // P2 removes its own model out of turn; its decision closes, P1's stays open
  b.client.decide(d2.id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U2', model_id: 'm3' });
  assert.equal(room.state.units.U2.removed, 'm3');
  assert.deepEqual(room.openDecisions().map((d) => d.id), [d1.id]);
  assert.equal(room.waitingOn(), 1);
  a.client.decide(d1.id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U1', model_id: 'm2' });
  assert.equal(room.state.units.U1.removed, 'm2');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, false);
  assert.deepEqual([a.client.desyncs, b.client.desyncs], [[], []], 'hash-equal after every result');
  for (const l of [a, b]) assert.deepEqual(l.client.hashes(), stateHashes(room.state));
});

test("03.03 coherency removal, hot-seat (not networked): ONE decision for the active player with both players' units (Godot's single CoherencyRemovalDialog); the active seat removes P2's model too", () => {
  const pendingOf = (state: State): Dict[] => state.phase_state.scoring._coherency_removal_pending as Dict[];
  const sc: PhaseHandler = {
    phase: Phase.SCORING,
    actionTypes: new Set(['END_TURN', 'REMOVE_MODEL_FOR_COHERENCY']),
    validate: (_c, state, a: Action) => (a.type === 'REMOVE_MODEL_FOR_COHERENCY' && !pendingOf(state).some((e) => e.unit_id === a.unit_id && (e.offenders as string[]).includes(String(a.model_id)))
      ? { valid: false, errors: [`Model ${String(a.model_id)} of ${String(a.unit_id)} is not an out-of-coherency offender`] } : { valid: true }),
    process: (_ctx, state, a: Action, tx) => {
      if (a.type === 'END_TURN') {
        const pending = [{ unit_id: 'U1', unit_name: 'Boyz', player: 1, offenders: ['m2'] }, { unit_id: 'U2', unit_name: 'Guard', player: 2, offenders: ['m3'] }];
        tx.emit({ type: 'decision_required', kind: 'coherency_removal', player: Number(a.player), data: { pending } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.scoring', value: { _awaiting_coherency_removal: true, _coherency_removal_pending: pending } }] };
      }
      const left = pendingOf(state).filter((e) => e.unit_id !== a.unit_id);
      return { success: true, changes: [
        { op: 'set', path: `units.${String(a.unit_id)}.removed`, value: a.model_id },
        { op: 'set', path: 'phase_state.scoring._coherency_removal_pending', value: left },
        { op: 'set', path: 'phase_state.scoring._awaiting_coherency_removal', value: left.length > 0 },
      ] };
    },
  };
  const ctx = createContext({ registry: new PhaseRegistry([sc]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: false } });
  const state: State = { meta: { phase: Phase.SCORING, active_player: 1, battle_round: 1 }, players: { '1': {}, '2': {} }, units: { U1: { owner: 1 }, U2: { owner: 2 } }, factions: {}, board: {}, phase_log: [], history: [], phase_state: { scoring: { _awaiting_coherency_removal: false, _coherency_removal_pending: [] } } };
  const room = Room.create({ room: 'coh-hotseat', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  const { a } = join(room);
  a.client.submit({ type: 'END_TURN' });
  const open = room.openDecisions();
  assert.deepEqual(open.map((d) => `${d.kind}/P${d.player}/${(d.data.pending as Dict[]).map((e) => e.unit_id).join(',')}`), ['coherency_removal/P1/U1,U2'], "one decision, the active player's, every entry");
  assert.equal(room.waitingOn(), 1, 'no hand-over: the active player answers the dialog');
  // the active seat removes P2's model (Godot hot-seat: one dialog on the shared screen); the decision stays open for P1's unit
  a.client.decide(open[0].id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U2', model_id: 'm3' });
  assert.deepEqual(a.client.rejections, []);
  assert.equal(room.state.units.U2.removed, 'm3');
  assert.deepEqual(room.openDecisions().map((d) => d.id), [open[0].id], 'still open: U1 is pending');
  a.client.decide(open[0].id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'U1', model_id: 'm2' });
  assert.equal(room.state.units.U1.removed, 'm2');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, false);
  // vs AI (not networked): only the human's unit pending at the end of the AI's turn -> the human's decision, not the AI's
  const onlyP2: PhaseHandler = { ...sc, process: (c, st, act, tx) => {
    if (act.type !== 'END_TURN') return sc.process(c, st, act, tx);
    const pending = [{ unit_id: 'U2', unit_name: 'Guard', player: 2, offenders: ['m3'] }];
    tx.emit({ type: 'decision_required', kind: 'coherency_removal', player: 1, data: { pending } });
    return { success: true, changes: [{ op: 'set', path: 'phase_state.scoring', value: { _awaiting_coherency_removal: true, _coherency_removal_pending: pending } }] };
  } };
  const vsAi = createContext({ registry: new PhaseRegistry([onlyP2]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: (p: number) => p === 1, networked: false } });
  const room2 = Room.create({ room: 'coh-vs-ai', ctx: vsAi, state: cloneValue(state), tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', spectators: {} });
  room2.state.phase_state.scoring = { _awaiting_coherency_removal: false, _coherency_removal_pending: [] };
  assert.equal(room2.submit(1, { type: 'END_TURN', player: 1 }).ok, true);
  assert.deepEqual(room2.openDecisions().map((d) => `${d.kind}/P${d.player}`), ['coherency_removal/P2'], "the human owner's decision");
});

test('cf_g01 (live engine), both seats human: P1\'s END_SCORING raises 03.03 removals for a unit of each side; each seat removes its own model, hash-equal', () => {
  // The real ScoringPhase (incoherentHumanUnits → one coherency_removal event for the active player), the room's
  // per-owner split, and the seats' own REMOVE_MODEL_FOR_COHERENCY. SETUP STUB: the recorded game is AI vs AI and
  // stays coherent, so before P1's END_SCORING the test makes both seats human (ctx.seats + meta.game_config) and
  // moves one model of a P1 and a P2 unit 10" away from its unit; the clients join after that (snapshot).
  const ctx = freshContext(opening.source);
  const room = Room.create({ room: 'cf_g01_coh', ctx, state: cloneValue(opening.source.initialState), tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect });
  assert.ok(room.start().ok);
  const end = opening.script.findIndex((e) => e.action.type === 'END_SCORING');
  assert.ok(end > 0);
  for (const e of opening.script.slice(0, end)) {
    const seq = room.currentSeq;
    const r = room.submit(Math.trunc(Number(e.action.player ?? room.state.meta.active_player)), e.action);
    assert.equal(room.currentSeq, seq + 1, `${String(e.action.type)}: ${JSON.stringify(r)}`);
  }
  assert.equal(Number(room.state.meta.phase), Phase.SCORING);
  assert.equal(Number(room.state.meta.active_player), 1);
  ctx.seats = { isAi: () => false, networked: true };
  room.state.meta.game_config = { ...room.state.meta.game_config, player1_type: 'HUMAN', player2_type: 'HUMAN' };
  const pick = (owner: number): [string, string] => {
    for (const [id, u] of Object.entries(room.state.units as Dict)) {
      const alive = ((u.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position !== null && m.position !== undefined);
      if (Number(u.owner) === owner && alive.length >= 3 && !u.attached_to && !u.embarked_in && !(u.attachment_data?.attached_characters?.length > 0)) {
        const m = alive.at(-1)!;
        m.position = { x: Math.max(...alive.map((x) => Number(x.position.x))) + 400, y: Number(m.position.y) }; // 10" (40 px/inch) past the unit's farthest model
        return [id, String(m.id)];
      }
    }
    throw new Error(`no deployed P${owner} unit with 3+ models`);
  };
  const [u1, m1] = pick(1);
  const [u2, m2] = pick(2);
  const a = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  const b = new InProcessLink(room, { player: 2, token: 'b', localEffect });
  assert.ok(a.connect() && b.connect());
  a.client.submit({ type: 'END_SCORING' });
  assert.equal(a.client.rejections.length, 0, JSON.stringify(a.client.rejections));
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, true);
  const open = room.openDecisions();
  // (offenders: every model of the split unit, most isolated first — the moved one)
  assert.deepEqual(open.map((d) => [d.kind, d.player, (d.data.pending as Dict[]).map((e) => `${String(e.unit_id)}:${String((e.offenders as string[])[0])}`)]),
    [['coherency_removal', 1, [`${u1}:${m1}`]], ['coherency_removal', 2, [`${u2}:${m2}`]]], 'one decision per owner, with its own unit, the moved model first');
  const [d1, d2] = open;
  assert.deepEqual([[...a.client.decisions.keys()], [...b.client.decisions.keys()]], [[d1.id], [d2.id]]);
  // P1 may not remove P2's model; P2 removes its own out of turn, then P1
  a.client.submit({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: u2, model_id: m2 });
  assert.match(a.client.rejections.at(-1)!.reason, /Player 2's unit/);
  b.client.decide(d2.id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: u2, model_id: m2 });
  assert.equal(b.client.rejections.length, 0, JSON.stringify(b.client.rejections));
  assert.deepEqual(room.openDecisions().map((d) => d.id), [d1.id]);
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, true, "P1's unit still pending: END_TURN stays blocked");
  a.client.decide(d1.id, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: u1, model_id: m1 });
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.state.phase_state.scoring._awaiting_coherency_removal, false);
  const dead = (u: string, m: string): boolean => (room.state.units[u].models as Dict[]).find((x) => String(x.id) === m)!.alive === false;
  assert.ok(dead(u1, m1) && dead(u2, m2), 'each moved model removed');
  // the turn then ends (P1's END_SCORING again): P2's Command phase
  const seq = room.currentSeq;
  a.client.submit({ type: 'END_SCORING' });
  assert.ok(room.currentSeq > seq, JSON.stringify(a.client.rejections.at(-1)));
  assert.equal(Number(room.state.meta.active_player), 2);
  assert.deepEqual([a.client.desyncs, b.client.desyncs], [[], []], 'hash-equal after every result');
  for (const l of [a, b]) assert.deepEqual(l.client.hashes(), stateHashes(room.state));
});

test("Beacon left unpicked at END_COMMAND: the decision closes with the Command phase (no stale RESOLVE_BEACON_UNIT in Movement) and reopens at the drawer's next Command phase (Godot CommandController._check_pending_interactions)", () => {
  // Godot: CommandPhase._auto_resolve_pending_interaction has no Beacon branch ("Unknown pending interaction type"), so the
  // card stays pending_interaction after END_COMMAND; the BeaconUnitDialog is only shown by CommandController (on Command
  // entry for the active player), and MovementPhase has no RESOLVE_BEACON_UNIT. The room must not hold the turn on it.
  const drawn = (state: State): Dict => state.secondary_missions?.player_state?.['2']?.active?.[0] ?? {};
  const command: PhaseHandler = {
    phase: Phase.COMMAND,
    actionTypes: new Set(['DRAW_BEACON', 'RESOLVE_BEACON_UNIT', 'END_COMMAND']),
    validate: (_c, state, a: Action) => (a.type === 'RESOLVE_BEACON_UNIT' && drawn(state).pending_interaction !== true ? { valid: false, errors: ['No pending Beacon designation for player 2'] } : { valid: true }),
    process: (_ctx, _state, a: Action, tx) => {
      if (a.type === 'DRAW_BEACON') {
        tx.emit({ type: 'decision_required', kind: 'secondary_interaction', player: 2, data: { mission_id: 'beacon', interaction_type: 'drawer_selects_unit', details: {} } });
        return { success: true, changes: [{ op: 'set', path: 'secondary_missions', value: { player_state: { '2': { active: [{ id: 'beacon', pending_interaction: true, interaction_type: 'drawer_selects_unit', interaction_details: {} }] } } } }] };
      }
      if (a.type === 'END_COMMAND') return { success: true, changes: [{ op: 'set', path: 'meta.phase', value: Phase.MOVEMENT }] }; // the card stays pending
      return { success: true, changes: [{ op: 'set', path: 'secondary_missions.player_state.2.active.0.pending_interaction', value: false }, { op: 'set', path: 'meta.beacon', value: a.unit_id }] };
    },
  };
  const movement: PhaseHandler = {
    phase: Phase.MOVEMENT,
    actionTypes: new Set(['END_MOVEMENT']),
    validate: () => ({ valid: true }),
    process: (_ctx, state, _a: Action) => ({ success: true, changes: [{ op: 'set', path: 'meta.phase', value: Phase.COMMAND }, { op: 'set', path: 'meta.active_player', value: 3 - Number(state.meta.active_player) }] }),
  };
  const ctx = createContext({ registry: new PhaseRegistry([command, movement]), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: true } });
  const state: State = { meta: { phase: Phase.COMMAND, active_player: 2, battle_round: 1 }, players: { '1': {}, '2': {} }, units: {}, factions: {}, board: {}, phase_log: [], history: [], phase_state: { base: { _window_pending: {} } } };
  const room = Room.create({ room: 'beacon-stale', ctx, state, tokens: { '1': 'a', '2': 'b' }, spectators: {} });
  const { b } = join(room);
  assert.equal(room.submit(2, { type: 'DRAW_BEACON', player: 2 }).ok, true);
  const [d] = room.openDecisions();
  assert.equal(`${d.kind}/P${d.player}`, 'secondary_interaction/P2');
  assert.match(String((room.submit(2, { type: 'END_COMMAND', player: 2 }) as Dict).reason), /answer your secondary_interaction decision first/, 'the drawer itself must pick first');
  // the turn timer's END_COMMAND (TurnTimer auto_end: Room.submitSystem, no seat checks) ends the phase with the card unpicked
  { const r = room.submitSystem({ type: 'END_COMMAND', player: 2, auto_timeout: true }); assert.equal(r.ok, true, JSON.stringify(r)); }
  assert.equal(drawn(room.state).pending_interaction, true, 'the card is still pending after END_COMMAND (no Beacon auto-resolve)');
  assert.deepEqual(room.openDecisions(), [], 'the Beacon decision closed with the Command phase');
  assert.equal(b.client.decisions.size, 0, 'decision_closed reached the drawer');
  b.client.decide(d.id, { type: 'RESOLVE_BEACON_UNIT', unit_id: 'U_A' });
  assert.match(b.client.rejections.at(-1)!.reason, new RegExp(`no open decision ${d.id.replace('.', '\\.')}`), 'a stale answer is refused by the room, not sent to the Movement phase');
  // P2's turn ends, P1's turn (Command: P1 active) — not the drawer's Command: still closed
  assert.equal(room.submit(2, { type: 'END_MOVEMENT', player: 2 }).ok, true);
  assert.equal(room.state.meta.phase, Phase.COMMAND);
  assert.equal(room.submit(1, { type: 'END_COMMAND', player: 1 }).ok, true);
  assert.deepEqual(room.openDecisions(), [], "not reopened in the opponent's Command phase");
  // P1's Movement ends -> P2's Command phase: the card reopens for P2 (the dialog again)
  assert.equal(room.submit(1, { type: 'END_MOVEMENT', player: 1 }).ok, true);
  assert.equal(room.state.meta.active_player, 2);
  const re = room.openDecisions();
  assert.deepEqual(re.map((x) => `${x.kind}/P${x.player}/${String(x.data.mission_id)}`), ['secondary_interaction/P2/beacon'], "reopened at the drawer's next Command phase");
  b.client.decide(re[0].id, { type: 'RESOLVE_BEACON_UNIT', unit_id: 'U_A' });
  assert.equal(room.state.meta.beacon, 'U_A');
  assert.deepEqual(room.openDecisions(), []);
});

test('cf_g01 (live engine): a Beacon drawn by a human seat and left pending at a turn-timer END_COMMAND stays pending in Movement (Godot: no Beacon auto-resolve); the room closes its decision with the Command phase and forwards no RESOLVE_BEACON_UNIT there', () => {
  // SETUP STUB: the recorded game is AI vs AI and draws no Beacon. In P1's first Command phase the test makes both seats
  // human, puts 'beacon' on top of P1's deck (and 1 CP in hand) and P1 replaces a drawn card (REPLACE_SECONDARY_MISSION):
  // the real CommandPhase draw deals the Beacon (deck.ts: pending_interaction + decision_required) and the room opens
  // P1's decision from that event.
  const ctx = freshContext(opening.source);
  const room = Room.create({ room: 'cf_g01_beacon', ctx, state: cloneValue(opening.source.initialState), tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect });
  assert.ok(room.start().ok);
  for (const e of opening.script) {
    if (Number(room.state.meta.phase) === Phase.COMMAND) break;
    const seq = room.currentSeq;
    const r = room.submit(Math.trunc(Number(e.action.player ?? room.state.meta.active_player)), e.action);
    assert.equal(room.currentSeq, seq + 1, `${String(e.action.type)}: ${JSON.stringify(r)}`);
  }
  assert.equal(Number(room.state.meta.phase), Phase.COMMAND);
  assert.equal(Number(room.state.meta.active_player), 1);
  ctx.seats = { isAi: () => false, networked: true };
  room.state.meta.game_config = { ...room.state.meta.game_config, player1_type: 'HUMAN', player2_type: 'HUMAN' };
  const st1 = room.state.secondary_missions.player_state['1'];
  st1.deck = ['beacon'];
  room.state.players['1'].cp = Math.max(2, Number(room.state.players['1'].cp ?? 0));
  const a = new InProcessLink(room, { player: 1, token: 'a', localEffect });
  assert.ok(a.connect());
  a.client.submit({ type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 });
  assert.equal(a.client.rejections.length, 0, JSON.stringify(a.client.rejections));
  const card = (): Dict | undefined => ((room.state.secondary_missions.player_state['1'].active ?? []) as Dict[]).find((m) => m.id === 'beacon');
  assert.equal(card()?.pending_interaction, true, 'the Command phase draw dealt the Beacon to P1, pending its designation');
  const open = room.openDecisions().filter((d) => d.kind === 'secondary_interaction');
  assert.deepEqual(open.map((d) => `P${d.player}/${String(d.data.mission_id)}`), ['P1/beacon'], "P1's Beacon decision");
  // the turn timer ends the Command phase with the card unpicked (Room.submitSystem, as TurnTimer auto_end)
  const r = room.submitSystem({ type: 'END_COMMAND', player: 1, auto_timeout: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(Number(room.state.meta.phase), Phase.MOVEMENT);
  assert.equal(card()?.pending_interaction, true, 'Godot: the Beacon is not auto-resolved at END_COMMAND (unknown interaction type)');
  assert.deepEqual(room.openDecisions().filter((d) => d.kind === 'secondary_interaction'), [], 'no Beacon decision in Movement');
  assert.equal(a.client.decisions.size, 0, 'the drawer was told it closed');
  // the stale answer is refused by the room (no open decision), never forwarded to the Movement phase
  const unit = Object.keys(room.state.units).find((id) => Number(room.state.units[id].owner) === 1)!;
  const seq = room.currentSeq;
  a.client.decide(open[0].id, { type: 'RESOLVE_BEACON_UNIT', unit_id: unit });
  assert.equal(room.currentSeq, seq, 'refused');
  assert.match(String(a.client.rejections.at(-1)?.reason ?? ''), /no open decision/);
});
