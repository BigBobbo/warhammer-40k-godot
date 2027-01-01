// The learned judge (src/judge/learned.ts, features.ts), the longer look (src/think.ts) and the training recorder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBlend, createBrain, createJudge, createLeaning, createThinker, NewAiSeat } from '../src/index.ts';
import type { Judge, Seat, Step } from '../src/index.ts';
import { custodesSeat, featureNames, features, UNITS } from '../src/judge/features.ts';
import { keyOf } from '../src/leanings.ts';
import { createLearnedJudge, readNet } from '../src/judge/learned.ts';
import type { JudgeWeights } from '../src/judge/learned.ts';
import type { World } from '../src/facts/world.ts';
import { theFloor } from '../src/cards/lanes.ts';
import { lookAt, playAndRecord, replay, settingOf } from '../scripts/selfplay.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';
import { dice } from './support/roster.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** The table at the first Movement phase. */
function start(first: 'custodes' | 'orks'): { room: ReturnType<typeof newRoom>; world: World } {
  const room = newRoom({ board: 'A', first, seed: 4 }, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat })), host: roomHost(room, seat) }));
  while (Number(room.state.meta.phase) !== Phase.MOVEMENT || room.openDecisions().length > 0) assert.ok(seats.some((s) => s.ai.act(s.host)));
  return { room, world: lookAt(room) };
}
const { room, world } = start('orks');

/** A net that only reads one number. */
const only = (name: string, w: number): JudgeWeights => { const x = features(world)!; return { games: 1, numbers: x.length, use: [featureNames().indexOf(name)], mean: [0], scale: [1], members: [{ layers: [{ n: 1, w: [w], b: [0] }] }] }; };

test('the picture has a name for every number, and all of them are finite', () => {
  const x = features(world)!;
  assert.equal(featureNames().length, x.length);
  assert.equal(new Set(featureNames()).size, x.length);
  assert.ok([...x].every((v) => Number.isFinite(v) && Math.abs(v) < 12));
  assert.equal(custodesSeat(world), 2);
  const at = (n: string): number => x[featureNames().indexOf(n)]!;
  UNITS.forEach((_u, i) => assert.equal(at(`u${i}Alive`), 1, `unit ${i}`));
  // turned so that the Custodes deploy at the top, whichever seat they have
  assert.ok(at('o0Y') < 0 && at('o1Y') > 0, 'own home first');
  const y = features(start('custodes').world)!;
  assert.ok(y[featureNames().indexOf('o0Y')]! < 0);
});

test('the two seats never both like a position, and points still to come count', () => {
  const judge = createLearnedJudge(only('myLiving', 2));
  const [a, b] = [judge.winChance(world, 1), judge.winChance(world, 2)];
  assert.ok(Math.abs(a + b - 1) < 1e-9 && b > 0.5);
  assert.ok(judge.winChance(world, 1, 3) > a);
});

test('a battle between other armies is left to the hand-written judge', () => {
  const other = { ...world, bodies: new Map([...world.bodies].map(([k, v]) => [k, { ...v, parts: v.parts.map((p) => `X${p}`) }])) };
  assert.equal(createLearnedJudge(only('myLiving', 2)).winChance(other, 1), createJudge().winChance(other, 1));
});

test('the net is read as it was trained: scaled, clipped, ReLU between the layers, members averaged', () => {
  const net = readNet({ games: 1, numbers: 2, use: [1, 0], mean: [1, 0], scale: [2, 1], members: [
    { layers: [{ n: 2, w: [1, 0, 0, 1], b: [0, 0] }, { n: 1, w: [1, 10], b: [0.5] }] },
    { straight: [0, 0.5], layers: [{ n: 1, w: [0, 0], b: [2] }] },
  ] });
  // inputs become (3-1)/2 = 1 and -4; the ReLU drops the second
  assert.ok(Math.abs(net(Float32Array.from([-4, 3])) - (1.5 + 0) / 2) < 1e-6);
  assert.ok(Math.abs(net(Float32Array.from([100, 3])) - (51.5 + 4.5) / 2) < 1e-5, 'clipped at 5');
  assert.throws(() => net(new Float32Array(3)), /trained on 2/);
});

test('the quick way through the networks gives the plain one to the last digit', () => {
  const r = dice(7);
  const some = (n: number): number[] => Array.from({ length: n }, () => (r() - 0.5) * 2);
  for (const [ins, mid] of [[302, 64], [7, 5], [3, 2], [1, 1]] as const) {
    const member = (straight: boolean): JudgeWeights['members'][number] => ({ ...(straight ? { straight: some(ins) } : {}), layers: [{ n: mid, w: some(ins * mid), b: some(mid) }, { n: 1, w: some(mid), b: some(1) }] });
    const k: JudgeWeights = { games: 1, numbers: ins + 2, use: Array.from({ length: ins }, (_, i) => i + 1), mean: some(ins), scale: some(ins).map((x) => 0.5 + Math.abs(x)), members: [member(true), member(false), member(true)] };
    const [quick, plain] = [readNet(k), readNet(k, true)];
    for (let i = 0; i < 200; i++) { const x = Float32Array.from(some(ins + 2), (v) => (r() < 0.3 ? 0 : v * 4)); assert.equal(quick(x), plain(x), `${ins} numbers`); }
  }
});

test('another judge from the same weights takes no more memory', () => {
  const k = only('Witchseekers.models', 1);
  createLearnedJudge(k);
  const used = theFloor()!.take(0);
  for (let i = 0; i < 20; i++) createLearnedJudge(k).winChance(world, 1);
  assert.equal(theFloor()!.take(0), used);
});

test('a longer look plays the turn out after each step and picks the one that ends best', () => {
  const seat = Number(room.state.meta.active_player) as Seat;
  const looks: { labels: readonly string[]; values: readonly (readonly number[])[]; chosen: number }[] = [];
  const think = createThinker({ data: room.ctx.data as never, dice: 2, onLook: (labels, values, chosen) => looks.push({ labels, values, chosen }) });
  const before = JSON.stringify(room.state);
  const brain = createBrain({ data: room.ctx.data as never, seat, seed: 5, think: { steps: 3, within: 1, choose: think } });
  const step = brain.next(room.state) as Step;
  assert.equal(JSON.stringify(room.state), before, 'the game itself is not touched');
  assert.equal(looks.length, 1);
  const { labels, values, chosen } = looks[0]!;
  assert.equal(labels.length, 3);
  assert.ok(values.every((v) => v.length === 2 && v.every((p) => p >= 0 && p <= 1)));
  assert.equal(step.label, labels[chosen]);
  assert.ok(room.submit(seat, structuredClone(step.actions[0]) as Dict).ok, 'and the game accepts it');
});

test('a recorded game can be played again, and gives the same pictures', () => {
  const g = playAndRecord(3);
  assert.ok(g.ended && g.moments.length > 60 && g.turns.length === 9);
  assert.deepEqual(settingOf(3), { setup: g.setup, noise: g.noise });
  const at = new Map(g.moments.map((m) => [m.step, m]));
  let same = 0;
  const end = replay(g, (r, i) => { const m = at.get(i); if (m) { const x = features(lookAt(r))!; assert.equal(Buffer.from(x.buffer).toString('base64'), m.x); same++; } });
  assert.ok(same > 60);
  assert.equal(Number((end.state.players as Dict)[String(g.custodes)].vp), g.vp[0]);
});

test('a leaning goes by the army, the expert and the kind of option', () => {
  assert.equal(keyOf('orks', 'movement', 'advance Gunwagon Beta'), 'orks|movement|advance Gunwagon');
  assert.equal(keyOf('orks', 'shooting', 'Gunwagon Alpha shoots Telemon Heavy Dreadnought Beta and Prosecutor Squad Alpha'), 'orks|shooting|Gunwagon shoots');
  assert.equal(keyOf('custodes', 'shooting', 'Telemon Heavy Dreadnought Alpha: Cleanse'), 'custodes|shooting|Cleanse');
  assert.equal(keyOf('orks', 'reactions', 'FIRE OVERWATCH: Gunwagon Beta'), 'orks|reactions|FIRE OVERWATCH');
  const lean = createLeaning({ games: 1, add: { 'orks|movement|advance Gunwagon': -0.02 }, bonus: {} });
  assert.equal(lean.add('orks|movement|advance Gunwagon'), -0.02);
  assert.equal(lean.add('orks|movement|advance Gretchin'), 0);
});

test('a blend lies between its judges, by their odds', () => {
  const say = (name: string, p: number): Judge => ({ name, winChance: () => p });
  const w = {} as World;
  assert.ok(Math.abs(createBlend([[say('a', 0.8), 1], [say('b', 0.2), 1]]).winChance(w, 1) - 0.5) < 1e-9);
  const p = createBlend([[say('a', 0.9), 3], [say('b', 0.5), 1]]).winChance(w, 1);
  assert.ok(p > 0.5 && p < 0.9);
});
