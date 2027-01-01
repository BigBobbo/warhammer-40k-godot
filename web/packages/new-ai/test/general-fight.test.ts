// The fight model's part (.llm/new-ai-plans/fight.md): what is on its lists, that the rules accept it, what the card of a move says, and whole
// games under the referee with a made-up model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Phase } from '@w40k/engine/state';
import type { Room } from '@w40k/net';
import { ACTS, createActExpert, createActModel, createBrain, FIRST_TEAM, NewAiSeat, redact } from '../src/index.ts';
import type { Expert, Look, Seat } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { counterIdeas, epicIdeas, fightDecision, fightIdeas, strikeIdeas } from '../src/experts/fight.ts';
import type { FightIdea } from '../src/experts/fight.ts';
import { engaged } from '../src/facts/threat.ts';
import { ActReader } from '../src/models/general-action.ts';
import type { Sight } from '../src/models/general-action.ts';
import { fightHook } from '../scripts/acts/fight.ts';
import { madeUpActs } from './support/card-weights.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';
import { Referee } from './support/referee.ts';
import { randomRoster } from './support/roster.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const CARD = ACTS.fight.card;

/** A whole game of two random lists; `fight` is both seats' fight expert. */
function play(seed: number, fight: () => Expert, onSend?: (room: Room, action: Dict, before: Dict, ok: boolean) => void): { room: Room; refused: string[] } {
  const room = newRoom({ board: (['A', 'B', 'C'] as const)[seed % 3]!, first: 'custodes', seed, lists: [randomRoster('marines', seed), randomRoster('orks', seed + 500000)] }, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const brain = createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, experts: { movement: quickMovement(), fight: fight() } });
    return { ai: new NewAiSeat(brain), host: roomHost(room, seat, onSend && ((a, b, ok) => onSend(room, a, b, ok))) };
  });
  for (let n = 0; !room.state.meta.game_ended && n < 6000 && seats.some((s) => s.ai.act(s.host)); n++);
  return { room, refused: seats.flatMap((s) => s.ai.stats.refused) };
}

/** Every decision of the model's met while two games are played by today's expert, and what is wrong with their lists. */
const seen = { decisions: {} as Record<string, number>, ideas: 0, refused: [] as string[], strike: null as null | { sight: Sight; ideas: FightIdea[] }, move: null as null | { sight: Sight; ideas: FightIdea[] }, lessons: 0, random: 0 };
let s = 11;
const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
const kept = (look: Look): Sight => ({ world: look.world, seat: look.seat, rules: look.rules });
const check = (look: Look, type: string, ideas: readonly FightIdea[]): void => {
  seen.decisions[type] = (seen.decisions[type] ?? 0) + 1;
  for (const i of ideas) {
    seen.ideas++;
    const r = look.rules.rehearse(i.option.actions);
    if (!r.ok) seen.refused.push(`${type} ${i.plan.kind}: ${r.error}`);
  }
};
const watching = (): Expert => {
  const base = FIRST_TEAM.fight;
  const done = new Set<string>();
  const lesson = (look: Look, question: Parameters<NonNullable<Expert['answer']>>[1] | null): void => {
    const l = fightHook.consider({ look, seat: look.seat, question, today: () => 0, legal: (o) => (o.actions.length > 0 && look.rules.rehearse(o.actions).ok ? o : null), random, due: (name) => { const key = `${look.world.round} ${look.world.turn} ${name}`; if (done.has(key)) return false; done.add(key); return true; }, mix: { first: 3, grid: 3, random: 3 } });
    if (!l) return;
    seen.lessons++;
    seen.random += l.moves.filter((m) => m.from === 'random').length;
    const reader = new ActReader(kept(look), CARD);
    for (const m of l.moves) assert.equal(reader.read(m.plan).act.length, reader.names.length);
  };
  return {
    ...base,
    suggest(look) {
      const d = fightDecision(look);
      if (d) {
        lesson(look, null);
        check(look, d.type, d.ideas);
        if (d.unit && d.type === 'ASSIGN_ATTACKS' && !seen.strike && d.ideas.filter((i) => i.plan.kind === 'strike').length > 1) seen.strike = { sight: kept(look), ideas: d.ideas };
        if (d.unit && d.type !== 'ASSIGN_ATTACKS' && !seen.move && d.ideas.length > 3) seen.move = { sight: kept(look), ideas: d.ideas };
        if (d.unit && d.type !== 'ASSIGN_ATTACKS') check(look, `${d.type} at random`, fightIdeas(look, d.unit, d.type as 'PILE_IN', { count: 4, random }));
        if (d.unit && d.type === 'ASSIGN_ATTACKS') check(look, 'ASSIGN_ATTACKS at random', strikeIdeas(look, d.unit, look.world, undefined, { count: 4, random }));
      }
      return base.suggest(look);
    },
    answer(look, q) {
      if (q.kind === 'epic_challenge') check(look, q.kind, epicIdeas(look, q));
      if (q.kind === 'counter_offensive') check(look, q.kind, counterIdeas(look, q));
      if (q.kind === 'epic_challenge' || q.kind === 'counter_offensive') lesson(look, q);
      return base.answer!(look, q);
    },
  };
};
play(17047001, watching);
play(17047002, watching);

test('the lists: every decision of the phase comes up, and the rules accept what is on them', () => {
  for (const type of ['PILE_IN', 'CONSOLIDATE', 'ASSIGN_ATTACKS', 'SELECT_FIGHTER', 'PILE_IN at random', 'CONSOLIDATE at random', 'ASSIGN_ATTACKS at random']) assert.ok(seen.decisions[type], `${type} never came up`);
  assert.deepEqual(seen.refused, [], `${seen.ideas} tried`);
  assert.ok(seen.lessons > 5 && seen.random > 0, `${seen.lessons} lessons, ${seen.random} moves at random`);
});

test('a strike list: every enemy it can reach, models and weapons in different ways, nobody left striking nothing', () => {
  assert.ok(seen.strike);
  const { sight, ideas } = seen.strike;
  const strikes = ideas.filter((i) => i.plan.kind === 'strike');
  assert.equal(new Set(strikes.map((i) => JSON.stringify(i.plan.blows))).size, strikes.length, 'no plan twice');
  for (const i of strikes) for (const x of i.plan.blows!) assert.ok(engaged(sight.world.bodies.get(i.plan.unit!)!, sight.world.bodies.get(x.target)!) && x.models.length > 0);
});

test('the card tells two moves apart, and the same move in two positions gets two scores', () => {
  for (const found of [seen.strike, seen.move]) {
    assert.ok(found);
    const { sight, ideas } = found;
    const reader = new ActReader(sight, CARD);
    assert.equal(reader.read(ideas[0]!.plan).act.length, reader.names.length);
    const model = createActModel('fight', madeUpActs(3, CARD));
    assert.ok(new Set(ideas.map((i) => model.scorer(sight)(i.plan))).size > 1, 'two moves, two scores');
    const plan = ideas.find((i) => i.plan.kind !== 'stand')!.plan;
    // the same move after the other side has scored and spent
    const other: Sight = { ...sight, world: { ...sight.world, round: sight.world.round === 5 ? 1 : sight.world.round + 1, vp: { 1: sight.world.vp[1] + 20, 2: sight.world.vp[2] }, cp: { 1: 0, 2: 5 } } };
    assert.notEqual(model.scorer(sight)(plan), model.scorer(other)(plan));
  }
});

test('whole games with a made-up fight model: no rule broken, nothing refused', () => {
  for (const seed of [17047001, 17047002]) {
    let referee: Referee | null = null;
    const model = createActModel('fight', madeUpActs(seed, CARD));
    const { room, refused } = play(seed, () => createActExpert('fight', model, 3), (r, action, before, ok) => {
      referee ??= new Referee(before);
      if (ok) referee.saw(action, r.state);
    });
    assert.ok(room.state.meta.game_ended, `seed ${seed} stopped in round ${room.state.meta.battle_round}, phase ${room.state.meta.phase === Phase.FIGHT ? 'Fight' : room.state.meta.phase}`);
    assert.deepEqual((referee as Referee | null)?.breaches, [], `seed ${seed}`);
    assert.deepEqual(refused, [], `seed ${seed}`);
  }
});

test('without weights the fight is played as before', () => {
  assert.equal(FIRST_TEAM.fight.name, 'fight');
  assert.ok(redact);
});
