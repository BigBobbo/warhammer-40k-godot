// Board over the net (Y1's human-seat e2e findings): a NetBoardSession has no dispatch results,
// so the fight panel's attack targets come from the state (fightAttackTargets); a seat is offered
// only its own units' actions (seatActions); Counter-Offensive and A Tempting Target decisions have
// one answer per choice in the event's data (decisionAnswers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, NetBoardSession, resolveAnchor } from '../src/index.ts';
import type { LiveSession, RoomDecision } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

/** A fake room (an in-process LiveSession at cf_g01's first FIGHT) and seat P1's NetBoardSession over it. */
function fightRig(): { room: LiveSession; net: NetBoardSession; play: (a: Dict) => Dict } {
  const room = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'fight'), { seats: 'human', reenterPhase: true } as never);
  const client = { state: structuredClone(room.state) as Dict | null, decisions: new Map<string, RoomDecision>(), submit() {}, decide() {} };
  const net = new NetBoardSession(client, engineTables(), 1);
  let seq = 0;
  /** The room applies an action (either seat's); the client gets the state + the result message (no result payload). */
  const play = (a: Dict): Dict => {
    const { description: _d, ...clean } = a;
    const r = room.dispatch(clean);
    assert.ok(r.success, `${clean.type}: ${r.error}`);
    client.state = structuredClone(room.state);
    net.received({ t: 'result', seq: ++seq, action: clean, by: Number(room.state.units?.[String(clean.unit_id ?? '')]?.owner ?? 1), events: [] } as never);
    return (r.result ?? {}) as Dict;
  };
  return { room, net, play };
}

const avail = (s: { ctx: never; state: Dict }) => availableActionsFor(s.ctx, s.state).actions;

test('seatActions: a networked seat is offered its own units only (FIGHT pile-ins alternate between players)', () => {
  const { net, play } = fightRig();
  assert.equal(net.seat, 1);
  // P1's two pile-ins, then P2's Wazdakka is offered
  for (let i = 0; i < 2; i++) play(avail(net as never).find((a) => a.type === 'PILE_IN')!);
  const all = avail(net as never);
  const p2 = all.filter((a) => a.type === 'PILE_IN' && net.state.units[String(a.unit_id)].owner === 2);
  assert.ok(p2.length > 0, `the engine offers P2's pile-in: ${all.map((a) => `${a.type}:${a.unit_id ?? ''}`)}`);
  const mine = F.seatActions(net.state, all, net.seat);
  assert.equal(mine.some((a) => a.type === 'PILE_IN'), false, 'seat 1 is not offered P2 pile-ins');
  // actions naming a player (END_PILE_IN carries the selecting player) go to that seat only
  assert.ok(mine.every((a) => a.player === undefined || Number(a.player) === 1), `seat 1: only its own: ${mine.map((a) => `${a.type}:${a.player ?? ''}`)}`);
  const endPile = all.find((a) => a.type === 'END_PILE_IN');
  if (endPile && endPile.player !== undefined) assert.equal(F.seatActions(net.state, all, Number(endPile.player)).some((a) => a.type === 'END_PILE_IN'), true, 'END_PILE_IN goes to the seat it names');
  assert.deepEqual(F.seatActions(net.state, all, 2).filter((a) => a.type === 'PILE_IN').map((a) => a.unit_id), p2.map((a) => a.unit_id), 'seat 2 gets them');
  assert.equal(F.seatActions(net.state, all, undefined).length, all.length, 'hot-seat: everything');
});

test('fightAttackTargets: after SELECT_FIGHTER (room result unseen by the client) = the result\'s attack_targets', () => {
  const { net, play } = fightRig();
  for (let i = 0; i < 3; i++) play(avail(net as never).find((a) => a.type === 'PILE_IN')!);
  assert.equal(F.fightAttackTargets(net.ctx, net.state, avail(net as never)), null, 'no fighter yet');
  const sel = avail(net as never).find((a) => a.type === 'SELECT_FIGHTER')!;
  const res = play(sel);
  assert.ok(res.attack_targets, 'the room\'s result had attack targets');
  const d = F.fightAttackTargets(net.ctx, net.state, avail(net as never));
  assert.ok(d, 'derived from the state');
  assert.equal(d!.fighter, String(sel.unit_id));
  assert.deepEqual([...d!.targets].sort(), Object.keys(res.attack_targets).sort());
  assert.ok(d!.targets.length > 0);
});

test('decisionAnswers: Counter-Offensive = one USE per eligible unit + decline; A Tempting Target = one per No Man\'s Land objective', () => {
  const { net } = fightRig();
  const ok = () => ({ valid: true });
  const co = F.decisionAnswers(ok, [], { kind: 'counter_offensive', player: 2, data: { eligible_units: [{ unit_id: 'U_A', unit_name: 'Alpha' }, { unit_id: 'U_B', unit_name: 'Beta' }] } }, net.state);
  assert.deepEqual(co.map((a) => [a.type, a.unit_id ?? '', a.player]), [['USE_COUNTER_OFFENSIVE', 'U_A', 2], ['USE_COUNTER_OFFENSIVE', 'U_B', 2], ['DECLINE_COUNTER_OFFENSIVE', '', 2]]);
  assert.match(co[0].description, /Alpha/);
  const nml = (net.state.board.objectives as Dict[]).filter((o) => o.zone === 'no_mans_land').map((o) => String(o.id));
  assert.ok(nml.length > 0);
  const tt = F.decisionAnswers(ok, [], { kind: 'secondary_interaction', player: 2, actingPlayer: 1, data: { mission_id: 'a_tempting_target' } }, net.state);
  assert.deepEqual(tt.map((a) => a.objective_id), nml);
  assert.ok(tt.every((a) => a.type === 'RESOLVE_TEMPTING_TARGET' && a.player === 1), 'the drawer\'s player on the action');
  // the engine's own validation filters: a Counter-Offensive when none is awaited is refused
  const real = F.decisionAnswers((a) => net.validate(a), [], { kind: 'counter_offensive', player: 2, data: { eligible_units: [{ unit_id: 'U_WAZDAKKA_GUTSMEK_A' }] } }, net.state);
  assert.equal(real.some((a) => a.type === 'USE_COUNTER_OFFENSIVE'), false, 'not awaiting Counter-Offensive');
});

test('reactive stratagem (Smokescreen while P1 shoots P2): a decision for the defender, USE per stratagem x unit + DECLINE; P2 gets no P1 phase buttons', async () => {
  const { segmentStart } = await import('../src/bundle.ts');
  // cf_g01 #507: P1's Custodes shoot Wazdakka Gutsmek; with P2 human the attack waits for P2's answer
  const i = 507;
  const s = liveSessionFromBundle(B, engineTables(), segmentStart(B, i), { seats: 'human', replayTo: i - 1 } as never);
  const rec = { ...(B.actions[i - 1].action ?? B.actions[i - 1]) } as Dict;
  for (const k of Object.keys(rec)) if (k.startsWith('_')) delete rec[k];
  assert.equal(rec.type, 'SHOOT');
  assert.ok(s.dispatch(rec).success);
  assert.equal(s.state.phase_state.shooting.awaiting_reactive_stratagem, true);
  const d = F.decisionsFrom(s.lastEvents).find((x) => x.kind === 'reactive_stratagem');
  assert.ok(d, 'the reactive_stratagem_opportunity signal is a decision');
  assert.equal(d!.player, 2);
  const ans = F.decisionAnswers((a) => s.validate(a), [], d!, s.state);
  assert.deepEqual(ans.map((a) => [a.type, a.stratagem_id ?? '', a.target_unit_id ?? '', a.player]), [['USE_REACTIVE_STRATAGEM', 'smokescreen_11e', 'U_WAZDAKKA_GUTSMEK_A', 2], ['DECLINE_REACTIVE_STRATAGEM', '', '', 2]]);
  assert.match(ans[0].description, /SMOKESCREEN \(1 CP\): Wazdakka/);
  // P2's seat in P1's shooting phase: none of P1's phase-level actions
  const p2 = F.seatActions(s.state, availableActionsFor(s.ctx, s.state).actions, 2);
  assert.equal(p2.some((a) => a.type === 'END_SHOOTING' || a.type === 'RESOLVE_SHOOTING'), false, p2.map((a) => a.type).join());
  const { description: _d, ...use } = ans[0];
  const cp = Number(s.state.players['2'].cp);
  assert.ok(s.dispatch(use).success);
  assert.equal(s.state.phase_state.shooting.awaiting_reactive_stratagem, false);
  assert.equal(Number(s.state.players['2'].cp), cp - 1, 'Smokescreen paid');
});

test('seatActions FIGHT: the active fighter\'s steps go to its owner; a staged reveal also to the defender (Y1 R4 #231 / #238)', () => {
  const units = { A: { owner: 1 }, B: { owner: 2 }, C: { owner: 1 } };
  const base = (fight: Dict) => ({ meta: { phase: 10, active_player: 1 }, units, phase_state: { fight } });
  const acts = [{ type: 'CONFIRM_AND_RESOLVE_ATTACKS' }, { type: 'ROLL_DICE' }, { type: 'CONTINUE_TO_WOUNDS' }, { type: 'END_FIGHT' }];
  // #238: P2's fighter during P1's turn — its steps are P2's, the phase-level END_FIGHT stays P1's
  const p2fights = base({ active_fighter_id: 'B' });
  assert.deepEqual(F.seatActions(p2fights, acts, 2).map((a) => a.type), ['CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS']);
  assert.deepEqual(F.seatActions(p2fights, acts, 1).map((a) => a.type), ['END_FIGHT']);
  // #231: P1's fighter attacks P2's unit; hits revealed — both the fighter's owner and the defender may continue
  const reveal = base({ active_fighter_id: 'A', staged_fight_state: { stage: 'hits_pending', current_index: 0, assignments: [{ attacker: 'A', target: 'B', weapon: 'w', models: [] }] } });
  assert.ok(F.seatActions(reveal, acts, 2).some((a) => a.type === 'CONTINUE_TO_WOUNDS'), 'the defender continues the reveal');
  assert.ok(!F.seatActions(reveal, acts, 2).some((a) => a.type === 'CONFIRM_AND_RESOLVE_ATTACKS'), 'but not the fighter\'s other steps');
  assert.ok(F.seatActions(reveal, acts, 1).some((a) => a.type === 'CONTINUE_TO_WOUNDS'), 'the fighter\'s owner too');
  // not a reveal: CONTINUE_TO_WOUNDS is the fighter's owner's only
  const plain = base({ active_fighter_id: 'A', staged_fight_state: { stage: '', assignments: [{ attacker: 'A', target: 'B', weapon: 'w', models: [] }] } });
  assert.ok(!F.seatActions(plain, acts, 2).some((a) => a.type === 'CONTINUE_TO_WOUNDS'));
});

test('answersDecision: a dispatched answer closes its prompt (DECLINE_COUNTER_OFFENSIVE always validates, so the prompt would otherwise linger)', () => {
  const d = { kind: 'counter_offensive', player: 2, data: {} };
  assert.equal(F.answersDecision(d, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 2 }), true);
  assert.equal(F.answersDecision(d, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 1 }), false, 'another player');
  assert.equal(F.answersDecision(d, { type: 'END_FIGHT', player: 2 }), false, 'not an answer');
  const u = { kind: 'fire_overwatch', player: 2, data: { unit_id: 'U_A' } };
  assert.equal(F.answersDecision(u, { type: 'DECLINE_FIRE_OVERWATCH', player: 2, unit_id: 'U_B' }), false, 'another unit');
  assert.equal(F.answersDecision(u, { type: 'DECLINE_FIRE_OVERWATCH', player: 2 }), true);
});

test('decisionAnswers: Beacon (drawer_selects_unit) = one RESOLVE_BEACON_UNIT per eligible unit of the drawer (Y1: the human page had no button)', () => {
  const { net } = fightRig();
  const ok = () => ({ valid: true });
  const d = { kind: 'secondary_interaction', player: 1, data: { mission_id: 'beacon', drawer: 1, interaction_type: 'drawer_selects_unit' } };
  const rows = F.decisionAnswers(ok, [], d, net.state);
  const mine = Object.keys(net.state.units).filter((id) => net.state.units[id].owner === 1 && net.state.units[id].status === 2 && (net.state.units[id].models as Dict[]).some((m) => m.alive !== false));
  assert.ok(rows.length > 0 && rows.every((a) => a.type === 'RESOLVE_BEACON_UNIT' && a.player === 1 && /^Beacon: /.test(String(a.description))));
  assert.deepEqual(rows.map((a) => a.unit_id).sort(), mine.sort());
});

test('seatActions: the melee / shooting saves (no player, no unit) go to the defender, not the active player (Y6 hot-seat fight e2e)', () => {
  const units = { A: { owner: 1 }, D: { owner: 2 } };
  const fight = { meta: { phase: F.Phase.FIGHT, active_player: 1 }, units, phase_state: { fight: { awaiting_melee_saves: true, pending_melee_save_data: [{ target_unit_id: 'D' }], active_fighter_id: 'A' } } };
  const offer = [{ type: 'APPLY_MELEE_SAVES', description: 'Apply melee saves (interactive wound allocation)' }];
  assert.equal(F.pendingSavesDefender(fight), 2);
  assert.deepEqual(F.seatActions(fight, offer, 2).map((a) => a.type), ['APPLY_MELEE_SAVES'], 'the defender (seat 2) rolls them');
  assert.deepEqual(F.seatActions(fight, offer, 1), [], 'not the active player / fighter owner');
  const shooting = { meta: { phase: F.Phase.SHOOTING, active_player: 1 }, units, phase_state: { shooting: { pending_save_data: [{ target_unit_id: 'D' }] } } };
  assert.deepEqual(F.seatActions(shooting, [{ type: 'ALLOCATE_SAVES', payload: {} }], 2).length, 1);
  assert.deepEqual(F.seatActions(shooting, [{ type: 'ALLOCATE_SAVES', payload: {} }], 1).length, 0);
  // no saves pending: the old rule (phase-level -> the active player)
  const none = { meta: { phase: F.Phase.FIGHT, active_player: 1 }, units, phase_state: { fight: {} } };
  assert.equal(F.pendingSavesDefender(none), 0);
  assert.deepEqual(F.seatActions(none, offer, 1).length, 1);
});
