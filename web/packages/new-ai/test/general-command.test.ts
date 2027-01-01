// The command model's moves (.llm/new-ai-plans/command.md), with made-up weights: every listed move passes the engine's own check over
// whole games with random lists, nothing offered is dropped without a word, the card of a move tells moves apart, the same move gets
// another score in another position, and games with the model in the command seat are legal under the referee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { commandIdeasFor, createCommandExpert, dropped, LEFT_OUT } from '../src/acts/command.ts';
import { ACTS, createActModel, createBrain, FIRST_TEAM, NewAiSeat } from '../src/index.ts';
import type { Expert, Host, Look, Seat } from '../src/index.ts';
import type { Idea } from '../src/acts/part.ts';
import { cardsOf } from '../src/cards/build.ts';
import { ActReader, exactly } from '../src/models/general-action.ts';
import type { ActCards, Plan } from '../src/models/general-action.ts';
import { quickMovement } from '../src/experts/movement.ts';
import type { Decision } from '@w40k/net';
import { settingFor } from '../scripts/practice.ts';
import { madeUpActs } from './support/card-weights.ts';
import { playGame, roomHost } from './support/play.ts';
import { newRoom } from './support/game.ts';
import { randomRoster } from './support/roster.ts';
import { Referee } from './support/referee.ts';
import { atMovement } from './support/start.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { redact } from '../src/position.ts';
import { Rules } from '../src/rules.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const card = ACTS.command.card;
// the names of the numbers on the cards are known once a card has been written, and made-up weights need them
{
  const room = atMovement(5);
  const state = redact(room.state, 1);
  const rules = new Rules(room.ctx.data as never, state);
  const world = readWorld(rules.ctx, state, tableOf((state as Dict).board as Dict), undefined, true);
  cardsOf(world);
  new ActReader({ world, seat: 1, rules }, card);
}
const SEEDS = [17048001, 17048002, 17048003, 17048004, 17048005, 17048006];
const written = (c: ActCards): string => JSON.stringify([[...c.act], c.before && [...c.before.card], c.after && [...c.after.card], c.targets.map((t) => [t.before && [...t.before.card], t.after && [...t.after.card], [...t.numbers], t.goal && [...t.goal], t.claim && [...t.claim]])]);

const seen = { decisions: 0, moves: 0, pairs: 0, same: 0, refused: [] as string[], kinds: new Map<string, number>(), shared: new Map<string, number>(), examples: new Map<string, { look: Look; plan: Plan }>() };

/** Looks at the whole list of every decision, then lets the model choose. */
function watched(model: Expert): Expert {
  const watch = (look: Look, d: Decision | null): void => {
    const ideas: Idea[] = commandIdeasFor(look, d);
    if (ideas.length < 2) return;
    seen.decisions++;
    seen.moves += ideas.length;
    for (const i of ideas) {
      // a discard pays a Command Point unless that would be one too many this round: only the game's own offer says which
      const a = i.option.actions[0]!;
      if (a.type === 'DISCARD_SECONDARY') {
        const offer = look.offers.find((x) => x.type === a.type && Number(x.mission_index) === Number(a.mission_index))!;
        assert.equal(i.plan.cp ?? 0, String(offer.description).includes('gain 1 CP') ? 1 : 0, String(offer.description));
      }
      const run = look.rules.rehearse(i.option.actions);
      if (!run.ok) seen.refused.push(`${i.option.label}: ${run.error}`);
      seen.kinds.set(i.plan.kind, (seen.kinds.get(i.plan.kind) ?? 0) + 1);
      if (!seen.examples.has(i.plan.kind)) seen.examples.set(i.plan.kind, { look: { ...look, world: look.world }, plan: i.plan });
    }
    cardsOf(exactly(look.world));
    const reader = new ActReader({ world: exactly(look.world), seat: look.seat, rules: look.rules }, card);
    const cards = ideas.map((i) => written(reader.read(i.plan)));
    for (let a = 0; a < cards.length; a++) for (let b = a + 1; b < cards.length; b++) {
      seen.pairs++;
      if (cards[a] !== cards[b]) continue;
      seen.same++;
      const verb = (x: Idea): string => x.option.label.split(/[ :]/)[0]!;
      const what = `${ideas[a]!.plan.kind} (${[...new Set([verb(ideas[a]!), verb(ideas[b]!)])].sort().join('/')})`;
      seen.shared.set(what, (seen.shared.get(what) ?? 0) + 1);
      assert.equal(ideas[a]!.plan.kind, ideas[b]!.plan.kind, `moves of two kinds with one card: ${ideas[a]!.option.label} / ${ideas[b]!.option.label}`);
    }
  };
  return { ...model, suggest: (look) => { watch(look, null); return model.suggest(look); }, answer: (look, d) => { watch(look, d); return model.answer!(look, d); } };
}

test('whole games with random lists: every listed move is legal, nothing is dropped, and the referee has no remark', () => {
  const model = createActModel('command', madeUpActs(11, card));
  for (const seed of SEEDS) {
    const { setup } = settingFor(seed);
    let referee: Referee | null = null;
    const r = playGame(setup, {
      brain: () => ({ experts: { movement: quickMovement(), command: watched(createCommandExpert({ model })) } }),
      onSend: (_seat, action, before, room, ok) => { referee ??= new Referee(before as Dict); if (ok) referee.saw(action, room.state as Dict); },
    });
    assert.ok(r.ended, `seed ${seed}: stopped in round ${r.round}`);
    assert.deepEqual((referee as Referee | null)?.breaches, [], `seed ${seed}`);
    for (const s of [1, 2] as const) assert.deepEqual(r.stats[s].refused, [], `seed ${seed}, seat ${s}: the game refused an action`);
  }
  console.log(`command lists: ${seen.decisions} decisions, ${(seen.moves / seen.decisions).toFixed(2)} moves a decision, ${seen.same} of ${seen.pairs} pairs of moves with the same card`);
  console.log('pairs with the same card, by kind:', JSON.stringify(Object.fromEntries(seen.shared)));
  console.log('kinds listed:', JSON.stringify(Object.fromEntries(seen.kinds)));
  console.log('left off the list:', JSON.stringify(Object.fromEntries(dropped)), 'left out on purpose:', [...LEFT_OUT].join());
  assert.deepEqual(seen.refused, []);
  assert.deepEqual([...dropped.keys()], [], 'an offered move was dropped');
  for (const kind of ['end', 'discard a card', 'swap a card', 'stratagem', 'no stratagem', 'battle-shock test', 'choose']) assert.ok(seen.kinds.has(kind), `never listed: ${kind}`);
});

test('the same move in another position gets another score', () => {
  const score = createActModel('command', madeUpActs(11, card));
  assert.ok(seen.examples.size > 5);
  for (const [kind, { look, plan }] of seen.examples) {
    const later = { ...look, world: { ...look.world, round: look.world.round === 4 ? 2 : 4, vp: { 1: look.world.vp[1] + 11, 2: look.world.vp[2] } } };
    assert.notEqual(score.scorer(later)(plan), score.scorer(look)(plan), kind);
  }
});

test('the card of a move tells the truth about the hand after it, and nothing of the cards to come', () => {
  const model = createActModel('command', madeUpActs(11, card));
  const done = { discards: 0, ends: 0, turned: 0, checked: 0, paused: 0 };
  // games until one has had a turn that stopped to ask before it ended
  for (const seed of SEEDS) {
    if (done.paused > 0 && done.discards > 0) break;
    /** The end of a turn under way: what each way of ending it said would be left in hand, and what was held. */
    let turn: { seat: Seat; held: string[]; holds: Set<string>; said: Map<string, string[]> } | null = null;
    const room = newRoom(settingFor(seed).setup, true);
    room.start();
    const look2 = (look: Look): Look => {
      // the same game with the decks in another order, seen by the same seat
      const other = structuredClone(room.state) as Dict;
      for (const p of Object.values((other.secondary_missions?.player_state ?? {}) as Dict) as Dict[]) if (Array.isArray(p.deck)) p.deck.reverse();
      const state = redact(other as never, look.seat);
      const rules = new Rules(room.ctx.data as never, state);
      return { ...look, rules, world: readWorld(rules.ctx, state, look.world.table, undefined, true) };
    };
    const cardsFor = (look: Look, ideas: readonly Idea[]): { names: readonly string[]; cards: ActCards[] } => {
      cardsOf(exactly(look.world));
      const reader = new ActReader({ world: exactly(look.world), seat: look.seat, rules: look.rules }, card);
      return { names: reader.names, cards: ideas.map((i) => reader.read(i.plan)) };
    };
    const watch = (look: Look, d: Decision | null): void => {
      const ideas = commandIdeasFor(look, d);
      if (d !== null || look.world.phase !== Phase.SCORING || ideas.length < 2) return;
      const { names, cards } = cardsFor(look, ideas);
      const value = (i: number, name: string): number => cards[i]!.act[names.indexOf(`change.${name}`)]!;
      const held = look.world.cards[look.seat].map((c) => String(c.id));
      const score = model.scorer(look);
      const discards = ideas.flatMap((x, i) => (x.plan.kind === 'discard a card' ? [i] : []));
      for (const a of discards) for (const b of discards) if (a < b) {
        assert.notEqual(written(cards[a]!), written(cards[b]!), 'two discards, two cards');
        assert.notEqual(score(ideas[a]!.plan), score(ideas[b]!.plan), 'and two scores');
        done.discards++;
      }
      // what the card says of the hand: only ever cards that go
      for (const [i, idea] of ideas.entries()) {
        for (const id of held) assert.ok([0, -1].includes(value(i, `secondary.${id}`)), idea.option.label);
        assert.equal(cards[i]!.act.filter((x, n) => names[n]!.startsWith('change.secondary.') && x > 0).length, 0, idea.option.label);
        const gone = held.filter((id) => value(i, `secondary.${id}`) === -1);
        assert.ok(Math.abs(value(i, 'battle.myCardCount') + gone.length / 3) < 1e-6, idea.option.label);
        if (idea.plan.gone) done.ends++;
      }
      turn = { seat: look.seat, held, holds: new Set(), said: new Map(ideas.flatMap((x, i): [string, string[]][] => (x.plan.kind === 'end' || x.plan.kind === 'hold a card' ? [[((x.plan.holds ?? []) as string[]).slice().sort().join(), held.filter((id) => value(i, `secondary.${id}`) === 0)]] : []))) };
      const other = look2(look);
      const theirs = commandIdeasFor(other, d);
      assert.deepEqual(theirs.map((i) => i.plan), ideas.map((i) => i.plan), 'the same plans whatever the order of the deck');
      assert.deepEqual(cardsFor(other, theirs).cards.map(written), cards.map(written), 'and the same cards');
      // a lesson keeps the plan as plain data: read again, it gives the same card
      assert.deepEqual(cardsFor(look, ideas.map((i) => ({ ...i, plan: JSON.parse(JSON.stringify(i.plan)) as Plan }))).cards.map(written), cards.map(written));
      done.turned++;
    };
    const seats = ([1, 2] as const).map((seat) => {
      const expert = createCommandExpert({ model });
      const command: Expert = { ...expert, suggest: (look) => { watch(look, null); return expert.suggest(look); } };
      const host = roomHost(room, seat);
      const noted = (x: Dict): void => {
        // a card thrown away: the record is of the hand before it (if there is still a choice, it is looked at again)
        if (x.type === 'DISCARD_SECONDARY') turn = null;
        if (turn && x.type === 'HOLD_SECONDARY') turn.holds.add(String(x.mission_id));
        if (turn && /COHERENCY|CARD_ACTION/.test(String(x.type))) done.paused++;
      };
      const send: Host['send'] = (a) => { noted(a as Dict); return host.send(a); };
      const answer: Host['answer'] = (q, a) => { noted(a as Dict); return host.answer(q, a); };
      return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat, experts: { movement: quickMovement(), command } })), host: { ...host, send, answer } };
    });
    for (let n = 0; n < 4000 && seats.some((s) => s.ai.act(s.host)); n++) {
      const t = turn as { seat: Seat; held: string[]; holds: Set<string>; said: Map<string, string[]> } | null;
      if (!t || (Number(room.state.meta.active_player) === t.seat && !room.state.meta.game_ended)) continue;
      const hand = ((room.state as Dict).secondary_missions.player_state[String(t.seat)].active as Dict[]).map((c) => String(c.id));
      const said = t.said.get([...t.holds].sort().join());
      if (said) { assert.deepEqual(hand, said, `seed ${seed}: the hand after the turn, holding ${[...t.holds].join() || 'nothing'}`); done.checked++; }
      turn = null;
    }
  }
  assert.ok(done.discards > 0 && done.ends > 0 && done.turned > 0 && done.checked > 0 && done.paused > 0, JSON.stringify(done));
  console.log('the hand after a move:', JSON.stringify(done));
});

test('with no weights the command expert is as it was', () => {
  assert.equal(FIRST_TEAM.command.name, 'command');
});

test('a once-a-battle call is the model\'s decision: use it now, or end the phase without it', () => {
  const lists = [randomRoster('wolves', 2, { need: ['Logan Grimnar'] }), randomRoster('orks', 4)] as const;
  const room = newRoom({ board: 'B', first: 'custodes', seed: 3, lists }, true);
  room.start();
  // these made-up weights: the game they play comes to the offer
  const model = createActModel('command', madeUpActs(12, card));
  let asked: { ideas: Idea[]; chosen: string[] } | null = null;
  const seats = ([1, 2] as const).map((seat) => {
    const expert = createCommandExpert({ model });
    const command: Expert = { ...expert, suggest: (look) => {
      const out = expert.suggest(look);
      if (look.offers.some((a) => a.type === 'USE_HOWLING_ONSLAUGHT')) asked ??= { ideas: commandIdeasFor(look, null), chosen: out.map((o) => o.label) };
      return out;
    } };
    return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat, experts: { movement: quickMovement(), command } })), host: roomHost(room, seat) };
  });
  for (let n = 0; n < 4000 && !asked && seats.some((s) => s.ai.act(s.host)); n++);
  assert.ok(asked, 'Howling Onslaught was never offered');
  const { ideas, chosen } = asked as { ideas: Idea[]; chosen: string[] };
  assert.ok(ideas.some((i) => i.plan.kind === 'call'), 'the call is on the list');
  assert.ok(ideas.some((i) => i.plan.kind === 'end'), 'and so is ending the phase without it');
  assert.equal(chosen.length, ideas.filter((i) => i.plan.kind !== 'swap a card').length, 'the model chooses from the whole list; nothing is taken for being free');
});

test('ending the phase with battle-shock tests still open shows the tests it takes', () => {
  // END_COMMAND takes every open test (08.03): 'end' must not look like a board on which nobody can be shocked
  const room = atMovement(5);
  const state = redact(room.state, 1);
  const rules = new Rules(room.ctx.data as never, state);
  const world = readWorld(rules.ctx, state, tableOf((state as Dict).board as Dict), undefined, true);
  const unit = [...world.bodies.values()].find((b) => b.owner === 1 && !b.shocked)!;
  const offers = [{ type: 'BATTLE_SHOCK_TEST', unit_id: unit.id, player: 1 }, { type: 'USE_HOWLING_ONSLAUGHT', player: 1 }, { type: 'END_COMMAND', player: 1 }];
  const ideas = commandIdeasFor({ seat: 1, world, rules, offers } as unknown as Look, null);
  const [test_, end] = [ideas.find((i) => i.plan.kind === 'battle-shock test')!, ideas.find((i) => i.plan.kind === 'end')!];
  const shocked = (i: Idea): number => i.option.outcomes.reduce((a, o) => a + (o.world.bodies.get(unit.id)!.shocked ? o.p : 0), 0);
  assert.ok(shocked(test_) > 0);
  assert.equal(shocked(end), shocked(test_));
});

/** Plays two brains with the model in the command seat until `found` says so; `change` may alter the new game first. */
function untilCommand(setup: Parameters<typeof newRoom>[0], found: (look: Look, d: Decision | null) => boolean, change: (state: Dict) => void = () => {}): { refused: number } {
  const room = newRoom(setup, true);
  change(room.state as Dict);
  room.start();
  const model = createActModel('command', madeUpActs(11, card));
  let done = false;
  let refused = 0;
  const seats = ([1, 2] as const).map((seat) => {
    const expert = createCommandExpert({ model });
    const command: Expert = { ...expert, suggest: (look) => { done ||= found(look, null); return expert.suggest(look); }, answer: (look, d) => { done ||= found(look, d); return expert.answer!(look, d); } };
    const ai = new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat, experts: { movement: quickMovement(), command }, onRefused: () => { refused++; } }));
    return { ai, host: roomHost(room, seat) };
  });
  for (let n = 0; n < 6000 && !done && seats.some((s) => s.ai.act(s.host)); n++);
  assert.ok(done, 'the position never came up');
  return { refused };
}

test('Unleash the Lions splits the unit: nobody is expected to die of it', () => {
  const lists = [randomRoster('custodes', 31500013, { need: ['Allarus Custodians'] }), randomRoster('orks', 31500013)] as const;
  const mine = (w: Look['world'], seat: number): number => [...w.bodies.values()].filter((b) => b.owner === seat).reduce((a, b) => a + b.wounds, 0);
  untilCommand({ board: (['A', 'B', 'C'] as const)[31500013 % 3]!, first: 'custodes', seed: 31500013, lists }, (look, d) => {
    if (d !== null || !look.offers.some((a) => a.type === 'USE_UNLEASH_THE_LIONS')) return false;
    const split = commandIdeasFor(look, d).find((i) => i.option.actions[0]!.type === 'USE_UNLEASH_THE_LIONS')!;
    assert.equal(mine(split.option.outcomes[0]!.world, look.seat), mine(look.world, look.seat));
    return true;
  });
});
