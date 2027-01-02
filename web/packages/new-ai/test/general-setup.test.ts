// The setup model (.llm/new-ai-general-inputs.md, "The setup model"): scores one unit at one place of the deployment zone.
// Check 1 of the agreement: the same place gets another score in another position. Until there are trained weights: with made-up ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Phase } from '@w40k/engine/state';
import { setUp } from '../scripts/crowded.ts';
import { settingFor } from '../scripts/practice.ts';
import { createBrain, createGeneralMoveModel, createSetupExpert, NewAiSeat } from '../src/index.ts';
import type { GeneralMoveWeights, Look, MoveModel, Seat } from '../src/index.ts';
import { cardsOf } from '../src/cards/build.ts';
import { GeneralReader } from '../src/models/general-movement.ts';
import { deployIdeas, setupExpert, STANDS } from '../src/experts/setup.ts';
import { withBodies } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { madeUpMoves } from './support/card-weights.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';

const file = new URL('../weights/general-setup-1.json', import.meta.url);
/** Plays the setup of a game; `see` looks on at every deployment decision. False: it has seen enough. */
function deploy(seed: number, expert: () => ReturnType<typeof createSetupExpert>, see: (look: Look) => boolean = () => true): { room: ReturnType<typeof newRoom>; set: boolean; ai: NewAiSeat[]; refused: string[] } {
  const room = newRoom({ board: (['A', 'B', 'C'] as const)[seed % 3]!, first: seed % 2 ? 'orks' : 'custodes', seed }, true);
  room.start();
  let on = true;
  let set = false;
  const refused: string[] = [];
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const e = expert();
    const watched = { ...e, suggest: (look: Look) => { if (on && look.world.phase === Phase.DEPLOYMENT) on = see(look); return e.suggest(look); } };
    return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, experts: { setup: watched }, onRefused: (o, why) => refused.push(`${o.label}: ${why}`) })), host: roomHost(room, seat) };
  });
  while (on && !(set = ready(room)) && seats.some((s) => s.ai.act(s.host)));
  return { room, set, ai: seats.map((s) => s.ai), refused };
}
/** Every unit stands where it starts: the deployment is over. */
const ready = (room: ReturnType<typeof newRoom>): boolean => { const p = Number(room.state.meta.phase); return p === Phase.FIRST_TURN_ROLLOFF || p === Phase.SCOUT || p >= Phase.COMMAND; };
let model: MoveModel;
// the names on the cards are known once one has been written
deploy(1, () => setupExpert, (look) => {
  const [i] = deployIdeas(look, false);
  if (!i || ![...look.world.bodies.values()].some((b) => b.owner !== look.seat && b.where === 'table')) return true;
  cardsOf(withBodies(look.world, [[i.unit.id, i.at]]));
  new GeneralReader(look.world, i.unit).read(i.at, 'ARRIVE', false, STANDS);
  model = createGeneralMoveModel(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as GeneralMoveWeights : madeUpMoves(3));
  return false;
});

test('check 1: the same place gets another score in another position, and places are told apart', () => {
  let n = 0;
  deploy(5, () => setupExpert, (look) => {
    const ideas = deployIdeas(look, true);
    if (ideas.length === 0 || ++n < 4) return true;
    const some = ideas.filter((_i, k) => k % Math.ceil(ideas.length / 40) === 0);
    const say = (w: World): number[] => { const f = model.scorer(w)!; return some.map((i) => f(i.unit, i.at, 'ARRIVE', false, STANDS)); };
    const now = say(look.world);
    assert.ok(now.every(Number.isFinite));
    assert.deepEqual(say(look.world), now, 'the same position: the same scores');
    assert.ok(new Set(now).size > some.length * 0.8, 'places are told apart');
    const foe = [...look.world.bodies.values()].find((b) => b.owner !== look.seat && b.where === 'table')!;
    const without = say(withBodies(look.world, [[foe.id, null]]));
    assert.ok(without.every((x, i) => x !== now[i]), 'an enemy unit is gone');
    return false;
  });
  assert.equal(n, 4);
});

test('the model deploys both armies legally, on every board', () => {
  for (const seed of [2, 3, 4]) {
    const { set, ai, refused } = deploy(seed, () => createSetupExpert({ model, guides: true }));
    assert.ok(set, 'the deployment is finished');
    assert.deepEqual(ai.flatMap((a) => a.stats.refused), [], 'the game refused nothing');
    assert.deepEqual(refused, [], 'nor did its own check');
    assert.equal(ai.reduce((a, x) => a + x.stats.fallbacks, 0), 0);
  }
});

test('armies with many big bases still get everybody on the table', () => {
  const V = 'blend:0.5:weights/judge-3.json+lean:weights/leanings-1.json';
  const trained = ['general-setup-1.json'].find((f) => existsSync(new URL(`../weights/${f}`, import.meta.url)));
  // three Squigbuggies, three Wartrikes, two Warbuggies and a Hunta Rig; pairs of Warbuggies; three Hunta Rigs, three Wartrikes and two Squigbuggies; two Squigbuggies in one unit
  for (const [seed, text] of [[12004003, V], [13902016, V], [13601449, V], ...(trained ? [[13660616, `${V}+set:weights/${trained}:2`], [19122544, `${V}+set:weights/${trained}:2`]] as const : [])] as const) assert.deepEqual(setUp(settingFor(seed, false).setup, text), [], `${seed} ${text}`);
});
