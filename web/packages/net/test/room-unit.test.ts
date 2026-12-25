// Room / client / store behaviour on a toy phase (fast; no recorded game).
import { test } from 'node:test';
import { GodotPackedVector2Array, GodotVector2, Phase } from '@w40k/engine/state';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, EngineContext, PhaseHandler, State } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { InProcessLink, MemoryRoomStore, NetClient, Room, TURN_EXEMPT_ACTIONS, stagedRevealDefender, stateHashes, validateSeatAction, wire } from '../src/index.ts';
import type { ResultMessage } from '../src/index.ts';

const PHASE = 7;
/** A toy phase: ADD n adds to players.<p>.vp; BOOM throws mid-dispatch after a write; ROLL stores a die from payload.rng_seed. */
const toy: PhaseHandler = {
  phase: PHASE,
  actionTypes: new Set(['ADD', 'BOOM', 'ROLL', 'END_TURN', 'APPLY_SAVES']),
  validate: (_c, _s, a: Action) => (a.type === 'ADD' && Number(a.n) < 0 ? { valid: false, errors: ['negative'] } : { valid: true }),
  process: (ctx, state, a: Action, tx) => {
    const p = String(a.player);
    if (a.type === 'ADD') return { success: true, changes: [{ op: 'set', path: `players.${p}.vp`, value: Number(state.players[p].vp) + Number(a.n) }] };
    if (a.type === 'BOOM') {
      tx.apply('mid_action', [{ op: 'set', path: 'players.1.vp', value: 999 }]);
      throw new Error('unported rule (test)');
    }
    if (a.type === 'ROLL') return { success: true, changes: [{ op: 'set', path: `players.${p}.die`, value: ctx.seeds.forAction(a).randiRange(1, 6) }] };
    if (a.type === 'END_TURN') return { success: true, changes: [{ op: 'set', path: 'meta.active_player', value: state.meta.active_player === 1 ? 2 : 1 }] };
    return { success: true, changes: [] };
  },
};

function makeRoom(o: { store?: MemoryRoomStore; rngSeeds?: 'stamp' | 'none' } = {}): Room {
  const ctx: EngineContext = createContext({ registry: new PhaseRegistry([toy]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: PHASE, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [] };
  return Room.create({ room: 'toy', ctx, state, tokens: { '1': 'a', '2': 'b' }, store: o.store, rngSeeds: o.rngSeeds ?? 'stamp', sessionSeed: 42, snapshotEvery: 3, keepResults: 2 });
}

function pair(room: Room): [InProcessLink, InProcessLink] {
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  return [a, b];
}

test('validate_action layers 1-3: schema, authority (missing player = the seat), turn, exempt list', () => {
  const room = makeRoom();
  const ctx = room.ctx;
  assert.equal(validateSeatAction(ctx, room.state, {} as never, 1).reason, 'Invalid action schema - missing type');
  assert.equal(validateSeatAction(ctx, room.state, { type: 'ADD' }, 1).action.player, 1);
  assert.match(validateSeatAction(ctx, room.state, { type: 'ADD', player: 2 }, 1).reason!, /Player ID mismatch/);
  assert.equal(validateSeatAction(ctx, room.state, { type: 'ADD', player: 2 }, 2).reason, 'Not your turn');
  assert.ok(TURN_EXEMPT_ACTIONS.has('APPLY_SAVES'));
  assert.equal(validateSeatAction(ctx, room.state, { type: 'APPLY_SAVES', player: 2 }, 2).valid, true);
  // FIGHT staged steps (a TS addition Godot's list cannot name): the active fighter's owner only, in its opponent's turn too
  const fight = { ...room.state, meta: { ...room.state.meta, phase: Phase.FIGHT, active_player: 1 }, units: { F2: { owner: 2 } }, phase_state: { fight: { active_fighter_id: 'F2' } } };
  assert.equal(validateSeatAction(ctx, fight, { type: 'CONTINUE_TO_WOUNDS', player: 2 }, 2).valid, true);
  assert.equal(validateSeatAction(ctx, fight, { type: 'CONTINUE_TO_SAVES', player: 2 }, 2).valid, true);
  assert.equal(validateSeatAction(ctx, fight, { type: 'CONTINUE_TO_WOUNDS', player: 1 }, 1).reason, "Player 2's fighter", 'not even the active player resolves the other seat\'s fighter');
  for (const t of ['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE']) assert.equal(validateSeatAction(ctx, fight, { type: t, player: 1 }, 1).reason, "Player 2's fighter", t);
  assert.equal(validateSeatAction(ctx, fight, { type: 'ROLL_DICE', player: 2 }, 2).valid, true, 'the fighter\'s owner, exempt from the turn (Godot)');
  // the AttackAssignmentDialog's one batch (ASSIGN_ATTACKS × n + CONFIRM + ROLL_DICE): as its sub-actions, the fighter's owner's
  const batch = { type: 'BATCH_FIGHT_ACTIONS', sub_actions: [{ type: 'ASSIGN_ATTACKS', unit_id: 'F2' }, { type: 'CONFIRM_AND_RESOLVE_ATTACKS' }, { type: 'ROLL_DICE' }] };
  assert.equal(validateSeatAction(ctx, fight, { ...batch, player: 2 }, 2).valid, true, 'the defender\'s counter-attack confirmed from the dialog, out of turn');
  assert.equal(validateSeatAction(ctx, fight, { ...batch, player: 1 }, 1).reason, "Player 2's fighter", 'not the other seat');
  assert.equal(validateSeatAction(ctx, fight, { type: 'ASSIGN_ATTACKS', unit_id: 'F2', player: 1 }, 1).reason, "Player 2's unit");
  for (const t of ['SKIP_UNIT', 'SELECT_FIGHTER', 'PILE_IN', 'CONSOLIDATE']) assert.equal(validateSeatAction(ctx, fight, { type: t, unit_id: 'F2', player: 1 }, 1).reason, "Player 2's unit", `${t} of the other seat's unit`);
  assert.equal(validateSeatAction(ctx, fight, { type: 'SKIP_UNIT', unit_id: 'F2', player: 2 }, 2).valid, true);
  // AI-owned units: Godot's AIPlayer acts for either AI seat — no owner check (AI-vs-AI games replay as Godot plays them)
  const aiCtx = { ...ctx, seats: { isAi: (p: number) => p === 2, networked: true } } as EngineContext;
  assert.equal(validateSeatAction(aiCtx, fight, { type: 'PILE_IN', unit_id: 'F2', player: 1 }, 1).valid, true);
  assert.equal(validateSeatAction(aiCtx, fight, { type: 'ROLL_DICE', player: 1 }, 1).valid, true);
  // an AI seat's staged melee reveal: the HUMAN defender continues it (AIPlayer._staged_melee_reveal_defender), even out of turn
  const reveal = { ...fight, meta: { ...fight.meta, active_player: 2 }, units: { A2: { owner: 2 }, T1: { owner: 1 } }, phase_state: { fight: { active_fighter_id: 'A2', staged_fight_state: { stage: 'hits_pending', current_index: 0, assignments: [{ attacker: 'A2', target: 'T1' }] } } } };
  assert.equal(stagedRevealDefender(aiCtx, reveal as never), 1);
  assert.equal(validateSeatAction(aiCtx, reveal, { type: 'CONTINUE_TO_WOUNDS', player: 1 }, 1).valid, true);
  assert.equal(stagedRevealDefender(ctx, reveal as never), 0, 'human attacker: the attacker continues');
  assert.equal(stagedRevealDefender(aiCtx, { ...reveal, phase_state: { fight: { ...reveal.phase_state.fight, staged_fight_state: { ...reveal.phase_state.fight.staged_fight_state, stage: '' } } } } as never), 0, 'no reveal pending');
  assert.equal(validateSeatAction(ctx, { ...fight, phase_state: { fight: { active_fighter_id: '' } } }, { type: 'ROLL_DICE', player: 1 }, 1).valid, true, 'no active fighter: no owner check');
  const fight1 = { ...fight, units: { F1: { owner: 1 } }, phase_state: { fight: { active_fighter_id: 'F1' } } };
  assert.equal(validateSeatAction(ctx, fight1, { type: 'CONTINUE_TO_WOUNDS', player: 2 }, 2).reason, "Player 1's fighter", 'not for the other seat');
  const shooting = { ...fight, meta: { ...fight.meta, phase: Phase.SHOOTING } };
  assert.equal(validateSeatAction(ctx, shooting, { type: 'CONTINUE_TO_WOUNDS', player: 2 }, 2).reason, 'Not your turn', 'outside the Fight phase: the active player only');
});

test('results are broadcast to both seats; refusals go to the submitter only; a thrown dispatch rolls back', () => {
  const room = makeRoom();
  const [a, b] = pair(room);
  a.client.submit({ type: 'ADD', n: 3 });
  assert.equal(room.currentSeq, 1);
  assert.equal(a.client.state!.players['1'].vp, 3);
  assert.deepEqual(b.client.hashes(), stateHashes(room.state));
  a.client.submit({ type: 'ADD', n: -1 }, 'r1');
  assert.deepEqual(a.client.rejections.at(-1), { actionType: 'ADD', reason: 'negative', ref: 'r1' });
  assert.equal(b.client.rejections.length, 0);
  a.client.submit({ type: 'BOOM' });
  assert.match(a.client.rejections.at(-1)!.reason, /unported rule \(test\)/);
  assert.equal(room.state.players['1'].vp, 3, 'the mid-dispatch write was rolled back');
  assert.equal(room.currentSeq, 1);
});

test('a rolled-back action keeps the Godot value classes (terrain polygons stay PackedVector2Array)', () => {
  // Z1 play-test: the rollback restored a structuredClone, which leaves a GodotPackedVector2Array as a
  // plain {data} object; the mission terrain reader then saw no polygon and no objective in an area
  // piece could be controlled for the rest of the game.
  const room = makeRoom();
  const poly = new GodotPackedVector2Array([new GodotVector2(160, 660), new GodotVector2(160, 200), new GodotVector2(440, 200)]);
  room.state.board = { terrain_features: [{ id: 'area-large-30', polygon: poly, position: new GodotVector2(300, 430) }] };
  const [a] = pair(room);
  a.client.submit({ type: 'ADD', n: -1 });
  a.client.submit({ type: 'BOOM' });
  assert.equal(a.client.rejections.length, 2);
  const f = room.state.board.terrain_features[0];
  assert.ok(f.polygon instanceof GodotPackedVector2Array, 'polygon class kept');
  assert.deepEqual(f.polygon.data, poly.data);
  assert.ok(f.position instanceof GodotVector2, 'Vector2 class kept');
  a.client.submit({ type: 'ADD', n: 2 });
  assert.ok(room.state.board.terrain_features[0].polygon instanceof GodotPackedVector2Array, 'and after a later result');
});

test("waitingOn asks the phase's pendingStratagemWindowDecider override first (Z4-3: Godot inst.get_pending_stratagem_window_decider)", () => {
  // ShootingPhase :5492 / MovementPhase :5910: a human reactive move in progress waits on its player
  // although no window is open and it is the other player's turn.
  let mover = 0;
  const hooked: PhaseHandler & { pendingStratagemWindowDecider(ctx: EngineContext, state: State): number } = { ...toy, pendingStratagemWindowDecider: () => mover };
  const ctx: EngineContext = createContext({ registry: new PhaseRegistry([hooked]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: PHASE, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [] };
  const room = Room.create({ room: 'hook', ctx, state, tokens: { '1': 'a', '2': 'b' } });
  assert.equal(room.waitingOn(), 1, 'hook 0: the active player');
  mover = 2;
  assert.equal(room.waitingOn(), 2, 'hook names P2: the room waits on P2 in P1\'s turn');
});

test('roll-off phases: the room waits on the one seat offered a step (Z4-7: the deployment roll-off winner chooses)', () => {
  let offers: Array<{ type: string; player?: number }> = [{ type: 'ROLL_OFF_DEPLOYMENT', player: 1 }];
  const rollOff = { ...toy, phase: Phase.ROLL_OFF, availableActions: () => offers } as PhaseHandler;
  const ctx: EngineContext = createContext({ registry: new PhaseRegistry([rollOff]), seeds: new SeedSource({ freshSeed: () => 1 }) });
  const state: State = { meta: { phase: Phase.ROLL_OFF, active_player: 1, battle_round: 1 }, players: { '1': { vp: 0 }, '2': { vp: 0 } }, units: {}, factions: {}, board: {}, phase_log: [], history: [] };
  const room = Room.create({ room: 'ro', ctx, state, tokens: { '1': 'a', '2': 'b' } });
  assert.equal(room.waitingOn(), 1, 'the roll: the active player');
  offers = [{ type: 'CHOOSE_DEPLOYMENT', player: 2 }, { type: 'CHOOSE_DEPLOYMENT', player: 2 }];
  assert.equal(room.waitingOn(), 2, 'P2 won: its choice, in P1\'s turn');
  offers = [{ type: 'CHOOSE_DEPLOYMENT', player: 2 }, { type: 'X' }];
  assert.equal(room.waitingOn(), 1, 'an offer naming nobody: no conclusion, the active player');
  state.meta.phase = PHASE;
  offers = [{ type: 'CHOOSE_DEPLOYMENT', player: 2 }];
  assert.equal(room.waitingOn(), 1, 'other phases keep the active player');
});

test("rng stamping: actions get payload.rng_seed from the session seed; 'none' leaves them alone", () => {
  const room = makeRoom();
  const [a] = pair(room);
  a.client.submit({ type: 'ROLL' });
  const r = room.lastResult();
  assert.equal(typeof r.action.payload.rng_seed, 'number');
  const again = makeRoom();
  const [a2] = pair(again);
  a2.client.submit({ type: 'ROLL' });
  assert.equal(again.lastResult().action.payload.rng_seed, r.action.payload.rng_seed, 'same session seed -> same stamped seed');
  assert.equal(again.state.players['1'].die, room.state.players['1'].die);
  const none = makeRoom({ rngSeeds: 'none' });
  const [a3] = pair(none);
  a3.client.submit({ type: 'ROLL', payload: { rng_seed: 7 } });
  assert.equal(none.lastResult().action.payload.rng_seed, 7);
});

test('client: a sequence gap is a desync and triggers a resync; duplicates are ignored', () => {
  const sent: unknown[] = [];
  const c = new NetClient({ room: 'toy', player: 2, token: 'b', send: (m) => void sent.push(m) });
  const room = makeRoom();
  const [a] = pair(room);
  c.receive(wire({ t: 'snapshot', v: 1, room: 'toy', player: 2, seq: 0, state: wire(makeRoom().state), hashes: stateHashes(makeRoom().state), reason: 'join' }));
  a.client.submit({ type: 'ADD', n: 1 });
  a.client.submit({ type: 'ADD', n: 1 });
  const [r1, r2] = a.received.filter((m) => m.t === 'result') as ResultMessage[];
  c.receive(r2);
  assert.deepEqual(c.desyncs.map((d) => d.kind), ['gap']);
  assert.deepEqual(sent.at(-1), { t: 'resync', reason: 'result 2 after 0' });
  const c2 = new NetClient({ room: 'toy', player: 2, token: 'b', send: () => {} });
  c2.receive(wire({ t: 'snapshot', v: 1, room: 'toy', player: 2, seq: 0, state: wire(makeRoom().state), hashes: stateHashes(makeRoom().state), reason: 'join' }));
  c2.receive(r1);
  c2.receive(r1);
  assert.equal(c2.seq, 1);
  assert.deepEqual(c2.desyncs, []);
});

test('store: snapshots every N results, results trimmed; restore = snapshot + later results', () => {
  const store = new MemoryRoomStore();
  const room = makeRoom({ store });
  const [a, b] = pair(room);
  for (let i = 0; i < 4; i++) a.client.submit({ type: 'ADD', n: 1 });
  b.client.submit({ type: 'ADD', n: 5, player: 2 });
  assert.equal(b.client.rejections.at(-1)!.reason, 'Not your turn');
  a.client.submit({ type: 'END_TURN' });
  b.client.submit({ type: 'ADD', n: 5 });
  assert.equal(room.currentSeq, 6);
  assert.equal(store.latestSnapshot('toy')!.seq, 6, 'snapshot every 3');
  assert.equal(store.resultsAfter('toy', 0).length, 0, 'trimmed at the snapshot');
  b.client.submit({ type: 'ADD', n: 1 });
  b.client.submit({ type: 'END_TURN' });
  assert.deepEqual(store.resultsAfter('toy', 6).map((e) => e.result.seq), [7, 8]);
  const back = Room.restore(store, 'toy', () => createContext({ registry: new PhaseRegistry([toy]), seeds: new SeedSource({ freshSeed: () => 1 }) }), { sessionSeed: 42 });
  assert.equal(back.currentSeq, 8);
  assert.deepEqual(stateHashes(back.state), stateHashes(room.state));
  assert.throws(() => store.appendResult('toy', { result: { ...room.lastResult(), seq: 99 }, roomState: {} }), /out of order/);
});

test('system actions skip the seat checks (timeouts); presence and log notes are broadcast', () => {
  const room = makeRoom();
  const [a, b] = pair(room);
  assert.ok(room.submitSystem({ type: 'END_TURN', player: 1 }).ok);
  assert.equal(room.lastResult().by, 0);
  b.client.note('gg');
  assert.deepEqual(a.client.notes, [{ player: 2, text: 'gg', seq: room.currentSeq, n: 1 }]);
  b.kill();
  assert.equal(a.client.presence.get(2), false);
  // a seat that joins later is told who is already online
  const late = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(late.connect());
  assert.equal(late.client.presence.get(1), true);
  assert.equal(a.client.presence.get(2), true);
});

test('sync hashes leave out the lazily-derived loadout memo fields; Godot-parity hashes keep them; a client that stamped them locally is not a desync', async () => {
  const { syncHashes, syncView, SYNC_HASH_EXCLUDED } = await import('../src/hash.ts');
  const base = { meta: { phase: PHASE, active_player: 1 }, players: {}, factions: {}, units: { U: { owner: 1, models: [{ id: 'm1', alive: true }, { id: 'm2', alive: true }] } } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  const stamped = structuredClone(base) as any;
  stamped.units.U._loadout_version = 3;
  stamped.units.U._loadout_checked = true;
  stamped.units.U.models[0].ranged_loadout = ['bolt rifle'];
  stamped.units.U.models[1].melee_loadout = ['close combat weapon'];
  assert.notEqual(stateHashes(stamped).state, stateHashes(base).state, 'Godot hashes them');
  assert.deepEqual(syncHashes(stamped), syncHashes(base));
  assert.deepEqual(syncView(stamped), base);
  assert.deepEqual(SYNC_HASH_EXCLUDED, { unit: ['_loadout_version', '_loadout_checked'], model: ['ranged_loadout', 'melee_loadout'] });
  assert.equal(stamped.units.U._loadout_version, 3, 'the projection does not touch the state');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  const other = structuredClone(base) as any;
  other.units.U.models[0].alive = false;
  assert.notDeepEqual(syncHashes(other), syncHashes(base), 'everything else still counts');
  // a client whose copy carries stamps the room never made: results still check out
  const room = makeRoom();
  const [a, b] = pair(room);
  b.client.state!.units = { U: stamped.units.U };
  room.state.units = { U: structuredClone(base.units.U) };
  a.client.state!.units = { U: structuredClone(base.units.U) };
  a.client.submit({ type: 'ADD', n: 1 });
  assert.deepEqual(b.client.desyncs, []);
  assert.deepEqual(a.client.desyncs, []);
});

test("a seat's synchronous reply to a result waits for the broadcast: every seat gets the results in order (Z3: online gap at #10)", () => {
  // Seat 1 (connected first, so the room's broadcast reaches it first) answers result #1 from inside its delivery,
  // as the board's COMPLETE_UNIT_CHARGE follow-up did. Without the room's inbox, #2 was handled re-entrantly and
  // reached seat 2 before #1: a gap, a desync and a resync.
  const room = makeRoom();
  let replied = false;
  const a = new InProcessLink(room, {
    player: 1,
    token: 'a',
    onMessage: (msg, client) => {
      if (msg.t === 'result' && msg.seq === 1 && !replied) {
        replied = true;
        client.submit({ type: 'ADD', n: 2 });
      }
    },
  });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  a.client.submit({ type: 'ADD', n: 1 });
  assert.equal(room.currentSeq, 2, 'both actions applied');
  assert.deepEqual(b.received.filter((m) => m.t === 'result').map((m) => (m as ResultMessage).seq), [1, 2], 'seat 2 got #1 then #2');
  assert.deepEqual(b.client.desyncs, [], 'no gap / desync on seat 2');
  assert.deepEqual(a.client.desyncs, []);
  assert.equal(b.client.state!.players['1'].vp, 3);
  assert.deepEqual(b.client.hashes(), stateHashes(room.state));
});
