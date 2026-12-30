// Who can shoot whom when units are engaged (04.02, 10.06, 17.03), and which terrain hides (13.09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTargetingMemo, getEligibleTargets, isModelHidden } from '@w40k/engine/targeting';
import { previewEnv } from '@w40k/engine/preview/shooting';
import { newRoom } from './support/game.ts';
import { Rules } from '../src/rules.ts';
import { isBig, readWorld } from '../src/facts/world.ts';
import type { Body, World } from '../src/facts/world.ts';
import { tableOf } from '../src/facts/table.ts';
import { engaged, gunsAt, hidden, nextTurn, sees, tieOf } from '../src/facts/threat.ts';
import { assess } from '../src/judge/index.ts';
import { PX } from '../src/facts/geometry.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
const fresh = structuredClone(room.state) as Dict;
/** Two models of each unit named, at these inches, on a board without terrain unless asked for. */
const put = (at: Record<string, readonly [number, number]>, terrain = false): { w: World; rules: Rules } => {
  const s = structuredClone(fresh);
  if (!terrain) s.board.terrain_features = [];
  for (const u of Object.values(s.units) as Dict[]) {
    const p = at[u.id];
    u.status = p ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p) && i < 2; m.position = p && i < 2 ? { x: (p[0] + i * 1.6) * PX, y: p[1] * PX } : null; });
  }
  s.meta.phase = 8; s.meta.battle_round = 2; s.meta.active_player = 1;
  const rules = new Rules(room.ctx.data as never, s as never);
  return { w: readWorld(rules.ctx, s as never, tableOf(s.board)), rules };
};
const all = Object.values(fresh.units) as Dict[];
const bodies = put(Object.fromEntries(all.map((u, i) => [u.id, [4 + (i % 6) * 6, 4 + Math.floor(i / 6) * 8]]))).w.bodies;
const find = (owner: number, big: boolean, armed: boolean, skip = ''): string => [...bodies.values()].find((b) => b.owner === owner && b.id !== skip && isBig(b) === big && !b.stats.keywords.has('AIRCRAFT') && (!armed || b.stats.ranged.some((r) => r.weapon.range >= 18 && !r.weapon.closeQuarters && r.weapon.blast === 0)))!.id;
const shooter = find(1, false, true);
const friend = find(1, false, false, shooter);
const enemy = find(2, false, false);
const tank = find(2, true, false);

const tie = (w: World, a: Body, d: Body) => tieOf(a, d, [...w.bodies.values()].filter((b) => b.owner === d.owner && b.where === 'table'), [...w.bodies.values()].filter((b) => b.owner === a.owner && b.where === 'table'));

test('the AI and the game agree on who may be shot when units are engaged', () => {
  for (const [name, at, want] of [
    ['nobody is engaged', { [shooter]: [10, 10], [friend]: [30, 30], [enemy]: [10, 22] }, 'free'],
    ['a friend is fighting the target', { [shooter]: [10, 10], [friend]: [10, 24.5], [enemy]: [10, 22] }, 'held'],
    ['a friend is fighting a tank', { [shooter]: [10, 10], [friend]: [10, 26], [tank]: [10, 22] }, 'held'],
    ['the shooter is fighting the target', { [shooter]: [10, 19.5], [enemy]: [10, 22] }, 'with'],
    ['the shooter is fighting somebody else', { [shooter]: [10, 10], [tank]: [10, 13.5], [enemy]: [22, 14] }, 'stuck'],
  ] as const) {
    const { w, rules } = put(at as never);
    const a = w.bodies.get(shooter)!;
    const d = w.bodies.get((at as Dict)[enemy] ? enemy : tank)!;
    const t = tie(w, a, d);
    assert.equal(t, want, name);
    const legal = d.id in (getEligibleTargets(shooter, rules.state as never, previewEnv(rules.ctx, rules.state as never).targeting) as Dict);
    const guns = gunsAt(a, d, t);
    const could = guns !== null && a.stats.ranged.some((r) => guns !== 'close' || r.weapon.closeQuarters);
    assert.equal(could, legal, `${name}: the game says ${legal}`);
  }
});

test('next turn: a fight protects from other guns, a tank only a little, and nobody engaged charges somebody else', () => {
  const { w } = put({ [shooter]: [10, 10], [friend]: [10, 24.5], [enemy]: [10, 22], [tank]: [34, 22] });
  const [a, d, big] = [w.bodies.get(shooter)!, w.bodies.get(enemy)!, w.bodies.get(tank)!];
  assert.ok(engaged(w.bodies.get(friend)!, d) && sees(a, d, w.table));
  const shoots = (x: Body, t: 'free' | 'held' | 'stuck'): number => nextTurn(a, x, w.table, t).shoot.mean;
  assert.ok(shoots(d, 'free') > 0);
  assert.ok(Math.abs(shoots(d, 'held') / shoots(d, 'free') - 0.4) < 1e-6);
  assert.ok(shoots(big, 'held') < shoots(big, 'free') && shoots(big, 'held') > 0.4 * shoots(big, 'free'));
  assert.equal(shoots(d, 'stuck'), 0);
  assert.equal(nextTurn(w.bodies.get(friend)!, big, w.table, 'stuck').melee.mean, 0);
});

test('the judge expects a unit in a fight to lose less to the rest of the enemy army', () => {
  // the same unit, once held by a harmless enemy and once with that enemy just out of reach
  const locked = put({ [enemy]: [10, 22], [friend]: [10, 24.5], [shooter]: [10, 10] }).w;
  const loose = put({ [enemy]: [10, 22], [friend]: [10, 27.5], [shooter]: [10, 10] }).w;
  const loss = (w: World): number => assess(w).lossOf(w.bodies.get(enemy)!);
  assert.ok(loss(locked) < loss(loose), `${loss(locked)} against ${loss(loose)}`);
});

test('light terrain hides units on foot, as the game says (13.09)', () => {
  const table = tableOf(fresh.board);
  const light = table.blockers().filter((p) => p.area && !p.dense && !table.blockers().some((q) => q.group === p.group && q.dense));
  assert.ok(light.length >= 2, 'the board has areas with light terrain only');
  const p = light[0]!;
  const mid = p.poly.reduce((s, q) => ({ x: s.x + q.x / p.poly.length / PX, y: s.y + q.y / p.poly.length / PX }), { x: 0, y: 0 });
  const { w, rules } = put({ [enemy]: [mid.x - 0.8, mid.y], [tank]: [30, 30] }, true);
  assert.ok(hidden(w.bodies.get(enemy)!, w.table));
  const unit = (rules.state.units as Dict)[enemy];
  assert.ok(isModelHidden(unit.models[0], unit, rules.state as Dict, { memo: createTargetingMemo(), env: { ctx: rules.ctx, state: rules.state } } as never), 'the game says so too');
  const other = put({ [tank]: [mid.x, mid.y], [enemy]: [30, 30] }, true).w;
  assert.ok(!hidden(other.bodies.get(tank)!, other.table));
});
