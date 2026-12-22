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

type Dict = { [k: string]: any };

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
  assert.ok(mine.some((a) => a.type === 'END_PILE_IN'), 'phase-level actions stay');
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
