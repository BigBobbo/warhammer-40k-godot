// The general movement model (src/models/general-movement.ts): one network for any army. Check 1 of the agreement (.llm/new-ai-phase-models.md):
// the same move gets another score in another position. Whether it learned anything is measured by training/movement.py, on games it never saw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createCrowd } from '../src/cards/lanes.ts';
import { createGeneralJudge, createGeneralMoveModel, redact } from '../src/index.ts';
import type { GeneralMoveWeights, Judge, MoveModel } from '../src/index.ts';
import { cardsOf, dealer } from '../src/cards/build.ts';
import type { Kind, SideCards, UnitCard } from '../src/cards/build.ts';
import type { PackedLayer } from '../src/cards/net.ts';
import { tableOf } from '../src/facts/table.ts';
import { centre, onTable, readWorld, shifted, withBodies } from '../src/facts/world.ts';
import type { Body, World } from '../src/facts/world.ts';
import { GeneralReader, MOVE_NAMES } from '../src/models/general-movement.ts';
import { Rules } from '../src/rules.ts';
import { madeUp, madeUpMoves, plain, withJudge } from './support/card-weights.ts';
import { atMovement } from './support/start.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = atMovement(5);
/** The game as it stands, or with something changed. */
function world(change: (s: Dict) => void = () => {}): World {
  const s = structuredClone(redact(room.state, 1)) as Dict;
  change(s);
  return readWorld(new Rules(room.ctx.data as never, s as never).ctx, s as never, tableOf(s.board), undefined, true);
}
const now = world();
const ours = [...now.bodies.values()].filter((b) => b.owner === 1 && onTable(b));
const everything = { guns: 'all', charge: true } as const;
const forward = (b: Body, inches: number): Body => { const c = centre(b); return shifted(b, { x: c.x + 40, y: c.y + inches * 40 }, { ...b.flags, moved: true }); };
// the names of the numbers are known once a card of every kind has been written
cardsOf(now);
new GeneralReader(now, ours[0]!).read(ours[0]!, 'STAY', false, everything);

const file = (name: string): URL => new URL(`../weights/${name}`, import.meta.url);
/** The trained models; without them, one with made-up weights. */
const trained = ['general-movement-1.json', 'general-movement-2.json', 'general-movement-3.json'].filter((f) => existsSync(file(f)));
const models = (): MoveModel[] => (trained.length === 0 ? [createGeneralMoveModel(madeUpMoves(3))] : trained.map((f) => {
  const k = JSON.parse(readFileSync(file(f), 'utf8')) as GeneralMoveWeights;
  return createGeneralMoveModel(k, k.judge ? createGeneralJudge(JSON.parse(readFileSync(file(k.judge.file), 'utf8')) as never) : null);
}));

test('check 1: the same move gets another score in another position', () => {
  for (const model of models()) {
    const b = ours[0]!;
    const score = (w: World): number => model.scorer(w)!(w.bodies.get(b.id)!, forward(w.bodies.get(b.id)!, 4), 'NORMAL', false, everything);
    const one = score(now);
    assert.equal(score(world()), one, 'the same position: the same score');
    const foe = [...now.bodies.values()].find((x) => x.owner === 2 && onTable(x))!;
    const others: Record<string, (s: Dict) => void> = {
      'an enemy unit is gone': (s) => { for (const m of s.units[foe.id].models) { m.alive = false; m.position = null; } },
      'later in the battle': (s) => { s.meta.battle_round = 4; },
      'another score': (s) => { s.players['1'].vp = 40; },
      'a wounded enemy': (s) => { s.units[foe.id].models[0].current_wounds = 1; s.units[foe.id].models.slice(1).forEach((m: Dict) => { m.alive = false; }); },
    };
    for (const [what, change] of Object.entries(others)) assert.notEqual(score(world(change)), one, `${model.name}: ${what}`);
  }
});

test('every unit of any army gets a finite score for every kind of move, and moves are told apart', () => {
  for (const model of models()) for (const seat of [1, 2] as const) for (const b of now.bodies.values()) {
    if (b.owner !== seat || !onTable(b)) continue;
    const score = model.scorer(now)!;
    const s = [score(b, b, 'STAY', false, everything), score(b, forward(b, 3), 'NORMAL', false, everything), score(b, forward(b, 8), 'ADVANCE', false, { guns: 'assault', charge: false })];
    assert.ok(s.every(Number.isFinite), b.name);
    assert.equal(new Set(s).size, 3, `${b.name}: ${s.join(' ')}`);
  }
});

test('the quick network says what the plainest one says', () => {
  const k = madeUpMoves(3);
  const m = k.members[0]!;
  const run = (layers: readonly PackedLayer[], x: number[], last: boolean): number[] => layers.reduce((v, l, i) => {
    const [w, b] = [plain(l.w), plain(l.b)];
    return [...b].map((c, o) => { const s = v.reduce((a, y, q) => a + y * w[o * v.length + q]!, c); return last || i < layers.length - 1 ? Math.max(0, s) : s; });
  }, x);
  const tidy = (scale: readonly string[], x: Float32Array): number[] => { const [mean, spread, keep] = scale.map(plain); return [...x].map((v, j) => Math.max(-5, Math.min(5, (v - mean![j]!) / spread![j]!)) * keep![j]!); };
  const pile = (kind: Exclude<Kind, 'battle' | 'unit'>, all: readonly Float32Array[], usual: number, strongest: boolean): number[] => {
    const read = all.map((c) => run(m[kind], tidy(k.scale[kind], c), true));
    const each = (f: (v: number[]) => number): number[] => Array.from({ length: m[kind].at(-1)!.n }, (_, i) => f(read.map((v) => v[i]!)));
    return [...each((v) => v.reduce((a, b) => a + b, 0) / usual), ...(strongest ? each((v) => Math.max(0, ...v)) : [])];
  };
  const unit = (u: UnitCard): number[] => run(m.unit, [...tidy(k.scale.unit, u.card), ...pile('weapon', u.weapons, 2, false), ...pile('friend', u.friends, 6, false), ...pile('foe', u.foes, 6, true), ...pile('claim', u.claims, 4, true)], true);
  const army = (s: SideCards): number[] => { const read = s.units.map(unit); return [...read[0]!.map((_, i) => read.reduce((a, v) => a + v[i]!, 0) / 6), ...read[0]!.map((_, i) => Math.max(0, ...read.map((v) => v[i]!)))]; };
  const cards = cardsOf(now);
  const [mine, theirs] = [cards[1], cards[2]];
  const position = run(m.position, [...army(mine), ...army(theirs), ...pile('goal', mine.goals, 4, true), ...pile('area', mine.areas, 6, false), ...tidy(k.scale.battle, mine.battle)], true);
  for (const one of [false, true]) for (const b of ours) {
    const score = createGeneralMoveModel(k, null, one).scorer(now)!;
    const at = forward(b, 5);
    const [before, after] = [unit(dealer(now).unit(b)), unit(dealer(withBodies(now, [[b.id, at]])).unit(at))];
    const move = new GeneralReader(now, b).read(at, 'NORMAL', false, everything).move;
    const slow = run(m.head, [...position, ...before, ...after, ...after.map((x, i) => x - before[i]!), ...tidy(k.moveScale, move)], false)[0]!;
    assert.ok(Math.abs(slow - score(b, at, 'NORMAL', false, everything)) < 1e-4, `${b.name}: ${slow} and ${score(b, at, 'NORMAL', false, everything)}`);
  }
});

test('the networks read side by side say what they say one after the other', () => {
  const sets: GeneralMoveWeights[] = [1, 2, 5, 9].map((n) => ({ ...madeUpMoves(3), members: Array.from({ length: n }, (_, i) => madeUpMoves(3 + i).members[0]!) }));
  for (const f of trained) { const k = JSON.parse(readFileSync(file(f), 'utf8')) as GeneralMoveWeights; if (!k.judge) sets.push(k); }
  assert.ok(createCrowd(sets[0]!, sets[0]!.members), 'the quick way works here');
  let most = 0;
  for (const k of sets) {
    const [quick, slow] = [createGeneralMoveModel(k).scorer(now)!, createGeneralMoveModel(k, null, true).scorer(now)!];
    for (const b of now.bodies.values()) {
      if (!onTable(b)) continue;
      for (const inches of [0, 3, 8]) {
        const at = inches === 0 ? b : forward(b, inches);
        const [x, y] = [quick, slow].map((f) => f(b, at, inches === 0 ? 'STAY' : 'NORMAL', false, everything));
        most = Math.max(most, Math.abs(x! - y!));
      }
    }
  }
  assert.ok(most < 1e-4, `up to ${most} apart`);
});

test('weights for other cards are refused', () => {
  const k = madeUpMoves(3);
  const model = createGeneralMoveModel({ ...k, moveNames: MOVE_NAMES.map((n, i) => (i === 3 ? 'something else' : n)) });
  assert.throws(() => model.scorer(now)!(ours[0]!, forward(ours[0]!, 2), 'NORMAL', false, everything));
});

test('the general judge\'s estimate for a move is one more number, and is worth something past the network', () => {
  const judge = createGeneralJudge(madeUp(5));
  const [k, plainer] = [withJudge(madeUpMoves(3), judge.name, 8), madeUpMoves(3)];
  const [score, without] = [createGeneralMoveModel(k, judge).scorer(now)!, createGeneralMoveModel(plainer).scorer(now)!];
  for (const b of ours) {
    const at = forward(b, 5);
    const say = judge.winChance(withBodies(now, [[b.id, at]]), 1) - judge.winChance(now, 1);
    const [one, other] = [score(b, at, 'NORMAL', false, everything), without(b, at, 'NORMAL', false, everything)];
    // the made-up network itself does not read the number, so all of the difference is what it is worth
    assert.ok(Math.abs(one - other - 8 * say) < 1e-4, `${b.name}: ${one} and ${other + 8 * say}`);
  }
  assert.throws(() => createGeneralMoveModel(k), 'no judge');
  assert.throws(() => createGeneralMoveModel(k, { name: 'hand-written', winChance: () => 0.5 } satisfies Judge), 'another judge');
});
