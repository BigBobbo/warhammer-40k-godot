// What is remembered from one imagined world to the next (src/facts/scene.ts, src/judge/index.ts): it has to be what starting afresh gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJudge } from '../src/index.ts';
import { dealer } from '../src/cards/build.ts';
import { fightsOf, sceneOf } from '../src/facts/scene.ts';
import { engaged, tieOf } from '../src/facts/threat.ts';
import { centre, hurt, onTable, shifted, withBodies } from '../src/facts/world.ts';
import type { Body, World } from '../src/facts/world.ts';
import { lookAt } from '../scripts/selfplay.ts';
import { atMovement } from './support/start.ts';
import { dice } from './support/roster.ts';

const world = lookAt(atMovement(5));
/** The same world, but nobody knows what it was made from. */
const afresh = (w: World): World => ({ ...w });

/** A chain of worlds: units step about or up to an enemy, and some are hurt; some of the steps stay made. */
function* story(seed: number, steps: number): Generator<World> {
  const r = dice(seed);
  const one = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)]!;
  let now = world;
  for (let i = 0; i < steps; i++) {
    const units = [...now.bodies.values()].filter(onTable);
    const b = one(units);
    const at = r() < 0.4 ? centre(one(units.filter((x) => x.owner !== b.owner))) : centre(b);
    const moved: Body = shifted(b, { x: at.x + (r() - 0.5) * 200, y: at.y + (r() - 0.5) * 200 });
    const then = withBodies(now, [[b.id, r() < 0.2 ? (hurt(moved, 1) ?? moved) : moved]]);
    yield then;
    if (r() < 0.5) now = then;
  }
}

test('a world made from another one is seen the same as when it is looked at afresh', () => {
  let fighting = 0;
  for (const w of story(1, 150)) {
    const fights = fightsOf(w, 1);
    const [s, n] = [sceneOf(w), sceneOf(afresh(w))];
    assert.deepEqual(s.all, n.all);
    assert.deepEqual([s.on[1].map((b) => b.id), s.on[2].map((b) => b.id)], [n.on[1].map((b) => b.id), n.on[2].map((b) => b.id)]);
    assert.deepEqual([s.ground, s.now], [n.ground, n.now]);
    const busy = [...s.on[1], ...s.on[2]].filter((a) => s.on[a.owner === 1 ? 2 : 1].some((b) => engaged(a, b)));
    for (const a of [...s.on[1], ...s.on[2]]) assert.equal(fights.busy(a, 1), busy.includes(a));
    assert.equal(fights.any, busy.length > 0);
    for (const a of s.on[1]) for (const d of s.on[2]) { assert.equal(fights.tie(a, d), tieOf(a, d, s.on[2], s.on[1])); assert.equal(fights.tie(d, a), tieOf(d, a, s.on[1], s.on[2])); }
    fighting += busy.length;
  }
  assert.ok(fighting > 50, 'some of them are fighting');
});

test('and the judge and the cards say the same about it', () => {
  const judge = createJudge();
  for (const w of story(2, 120)) {
    const plain = afresh(w);
    assert.equal(judge.winChance(w, 1), judge.winChance(plain, 1));
    const [d, n] = [dealer(w), dealer(plain)];
    for (const s of [1, 2] as const) assert.deepEqual(d.side(s), n.side(s));
  }
});
