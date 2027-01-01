// The shared shape of the shooting, fight and command models (src/models/general-action.ts): one possible move of the kind "this unit does this, to
// that unit or those". Check 1 of the agreement (.llm/new-ai-phase-models.md), with made-up weights: the same move gets another score in another position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { ACTS, createActExpert, createActModel, createBrain, FIRST_TEAM, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { ActPhase, Host, Look, Seat } from '../src/index.ts';
import { asJudged, bestActs } from '../src/acts/part.ts';
import { fightPlan } from '../src/acts/fight.ts';
import { createActCrowd } from '../src/cards/act-lanes.ts';
import { cardsOf, NAMES } from '../src/cards/build.ts';
import type { Kind, SideCards, UnitCard } from '../src/cards/build.ts';
import type { PackedLayer } from '../src/cards/net.ts';
import { damageOf } from '../src/facts/attack.ts';
import { tableOf } from '../src/facts/table.ts';
import { asTarget, onTable, readWorld } from '../src/facts/world.ts';
import type { Body, Carried } from '../src/facts/world.ts';
import { generateWeaponId } from '@w40k/engine/data';
import { Phase } from '@w40k/engine/state';
import { ActReader, actNumbers, createGeneralActionModel, TARGET_NUMBERS } from '../src/models/general-action.ts';
import type { ActCard, Plan, Sight } from '../src/models/general-action.ts';
import { Rules } from '../src/rules.ts';
import { SameDice } from '../src/same-dice.ts';
import { madeUpActs, plain } from './support/card-weights.ts';
import { atMovement } from './support/start.ts';
import { mixed, same } from '../scripts/acts/hook.ts';
import type { Ask } from '../scripts/acts/hook.ts';
import { shootingHook } from '../scripts/acts/shooting.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = atMovement(5);
/** What seat 1 sees of the game as it stands, or with something changed before or after it is redacted. */
function sight(change: (s: Dict) => void = () => {}, real: (s: Dict) => void = () => {}): Sight {
  const all = structuredClone(room.state) as Dict;
  real(all);
  const s = redact(all as never, 1) as Dict;
  change(s);
  const rules = new Rules(room.ctx.data as never, s as never);
  return { world: readWorld(rules.ctx, s as never, tableOf(s.board), undefined, true), seat: 1, rules };
}
const now = sight();
const w = now.world;
const [ours, foes] = ([1, 2] as const).map((s: Seat) => [...w.bodies.values()].filter((b) => b.owner === s && onTable(b))) as [Body[], Body[]];
const gunner = ours.find((b) => b.stats.ranged.length > 1)!;
const fighter = ours.find((b) => b.stats.melee.length > 0 && b.models.length > 2)!;
const shots = (targets: readonly string[]): Plan => ({ kind: 'shoot', unit: gunner.id, shots: gunner.stats.ranged.map((c, i) => ({ weapon: c.weapon.id, target: targets[i % targets.length]!, models: [...c.models] })) });
const goal = w.table.objectives[0]!.id;
/** Moves of every shape: nobody's, without a target, at one unit, at several, at an objective, and one that places models. */
const plans: Readonly<Record<ActPhase, readonly Plan[]>> = {
  shooting: [{ kind: 'end' }, { kind: 'hold', unit: gunner.id }, shots([foes[0]!.id]), shots([foes[0]!.id, foes[1]!.id]), { kind: 'action', unit: gunner.id, target: goal }, { kind: 'overwatch', unit: gunner.id, target: foes[0]!.id }],
  fight: [
    { kind: 'end' }, { kind: 'stand', unit: fighter.id }, { kind: 'strike', unit: fighter.id, blows: fighter.stats.melee.map((c, i) => ({ weapon: c.weapon.id, target: foes[i % 2]!.id, models: [...c.models] })) },
    { kind: 'consolidate', unit: fighter.id, objective: goal, to: Object.fromEntries(fighter.models.map((m) => [m.unit === fighter.id ? String(m.index) : `${m.unit}:${m.index}`, { x: m.base.x + 60, y: m.base.y + 90 }])) },
  ],
  command: [{ kind: 'end' }, { kind: 'battle-shock test', unit: ours[0]!.id }, { kind: 'stratagem', unit: ours[0]!.id, cp: -1 }, { kind: 'choose', objective: goal }],
};
const PHASES = Object.keys(ACTS) as ActPhase[];
// the names of the numbers are known once a card of every kind has been written
cardsOf(w);
for (const p of PHASES) new ActReader(now, ACTS[p].card);

test('check 1: the same move gets another score in another position', () => {
  const foe = foes[0]!;
  const others: Record<string, (s: Dict) => void> = {
    'an enemy unit far from it is gone': (s) => { for (const m of s.units[foes.at(-1)!.id].models) { m.alive = false; m.position = null; } },
    'later in the battle': (s) => { s.meta.battle_round = 4; },
    'another score': (s) => { s.players['1'].vp = 40; },
    'a wounded enemy': (s) => { s.units[foe.id].models[0].current_wounds = 1; s.units[foe.id].models.slice(1).forEach((m: Dict) => { m.alive = false; }); },
  };
  for (const phase of PHASES) {
    const model = createActModel(phase, madeUpActs(3, ACTS[phase].card));
    for (const plan of plans[phase]) {
      const one = model.scorer(now)(plan);
      assert.ok(Number.isFinite(one));
      assert.equal(model.scorer(sight())(plan), one, 'the same position: the same score');
      for (const [what, change] of Object.entries(others)) assert.notEqual(model.scorer(sight(change))(plan), one, `${phase}, ${plan.kind}: ${what}`);
    }
    const s = plans[phase].map(model.scorer(now));
    assert.equal(new Set(s).size, s.length, `${phase}: moves are told apart: ${s.join(' ')}`);
  }
});

test('the quick network says what the plainest one says, whatever the move has or has not', () => {
  const run = (layers: readonly PackedLayer[], x: number[], last: boolean): number[] => layers.reduce((v, l, i) => {
    const [lw, b] = [plain(l.w), plain(l.b)];
    assert.equal(lw.length, b.length * v.length, 'the net is as wide as what it is given');
    return [...b].map((c, o) => { const s = v.reduce((a, y, q) => a + y * lw[o * v.length + q]!, c); return last || i < layers.length - 1 ? Math.max(0, s) : s; });
  }, x);
  const tidy = (scale: readonly string[], x: Float32Array): number[] => { const [mean, spread, keep] = scale.map(plain); return [...x].map((v, j) => Math.max(-5, Math.min(5, (v - mean![j]!) / spread![j]!)) * keep![j]!); };
  assert.ok(createActCrowd(madeUpActs(7, ACTS.shooting.card)), 'the quick way works here');
  for (const phase of PHASES) for (const members of [1, 3, 5]) for (const one of [false, true]) {
    const k = madeUpActs(7, ACTS[phase].card, members);
    const score = createGeneralActionModel(k, ACTS[phase].card, one).scorer(now);
    const reader = new ActReader(now, ACTS[phase].card);
    for (const plan of plans[phase]) {
      const c = reader.read(plan);
      const each = k.members.map((m) => {
        const pile = (kind: Exclude<Kind, 'battle' | 'unit'>, all: readonly Float32Array[], usual: number, strongest: boolean): number[] => {
          const read = all.map((x) => run(m[kind], tidy(k.scale[kind], x), true));
          const of = (f: (v: number[]) => number): number[] => Array.from({ length: m[kind].at(-1)!.n }, (_, i) => f(read.map((v) => v[i]!)));
          return [...of((v) => v.reduce((a, b) => a + b, 0) / usual), ...(strongest ? of((v) => Math.max(0, ...v)) : [])];
        };
        const unit = (u: UnitCard): number[] => run(m.unit, [...tidy(k.scale.unit, u.card), ...pile('weapon', u.weapons, 2, false), ...pile('friend', u.friends, 6, false), ...pile('foe', u.foes, 6, true), ...pile('claim', u.claims, 4, true)], true);
        const army = (s: SideCards): number[] => { const read = s.units.map(unit); return [...read[0]!.map((_, i) => read.reduce((a, v) => a + v[i]!, 0) / 6), ...read[0]!.map((_, i) => Math.max(0, ...read.map((v) => v[i]!)))]; };
        const none = (n: number): number[] => new Array<number>(n).fill(0);
        const wide = m.unit.at(-1)!.n;
        const both = (a: UnitCard | null, b: UnitCard | null): number[] => { const [x, y] = [a ? unit(a) : none(wide), b ? unit(b) : none(wide)]; return [...x, ...y, ...y.map((v, i) => v - x[i]!)]; };
        const small = (kind: 'foe' | 'friend' | 'goal' | 'claim' | 'area', x: Float32Array | null): number[] => (x ? run(m[kind], tidy(k.scale[kind], x), true) : none(m[kind].at(-1)!.n));
        const [mine, theirs] = reader.sides;
        const position = run(m.position, [...army(mine), ...army(theirs), ...pile('goal', mine.goals, 4, true), ...pile('area', mine.areas, 6, false), ...tidy(k.scale.battle, mine.battle)], true);
        const read = c.targets.map((t) => run(m.target, [...both(t.before, t.after), ...small('foe', t.foe[0]), ...small('foe', t.foe[1]), ...small('friend', t.friend[0]), ...small('friend', t.friend[1]), ...small('goal', t.goal), ...small('claim', t.claim), ...small('area', t.area), ...tidy(k.targetScale, t.numbers)], true));
        const n = m.target.at(-1)!.n;
        const over = (f: (v: number[]) => number): number[] => Array.from({ length: n }, (_, i) => f(read.map((v) => v[i]!)));
        return run(m.head, [...position, ...both(c.before, c.after), ...over((v) => v.reduce((a, b) => a + b, 0)), ...over((v) => Math.max(0, ...v)), ...tidy(k.actScale, c.act)], false)[0]!;
      });
      const slow = each.reduce((a, b) => a + b, 0) / each.length;
      assert.ok(Math.abs(slow - score(plan)) < 1e-4, `${phase}, ${plan.kind}: ${slow} and ${score(plan)}`);
    }
  }
});

test('the card of a move: who acts, on whom, what is expected of it', () => {
  const at = (phase: ActPhase, plan: Plan) => { const r = new ActReader(now, ACTS[phase].card); const c = r.read(plan); return { c, n: (name: string) => c.act[r.names.indexOf(name)]! }; };
  const of = (t: { numbers: Float32Array }, name: string): number => t.numbers[TARGET_NUMBERS.findIndex((x) => x.name === name)]!;
  // nobody acts, on nothing
  const end = at('shooting', { kind: 'end' });
  assert.deepEqual([end.c.before, end.c.after, end.c.targets.length, end.n('act.kind.end'), end.n('act.hasUnit')], [null, null, 0, 1, 0]);
  // two targets: each its share of the guns and the cards of its own, before and after
  const two = at('shooting', shots([foes[0]!.id, foes[1]!.id]));
  assert.equal(two.c.targets.length, 2);
  assert.ok(Math.abs(two.c.targets.reduce((s, t) => s + of(t, 'target.sent'), 0) - 1) < 1e-6);
  for (const t of two.c.targets) {
    assert.ok(t.foe[0] && !t.friend[0], 'an enemy has an enemy\'s pair card');
    const wounds = t.after ? t.after.body.wounds : 0;
    assert.ok(Math.abs(t.before!.body.wounds - wounds - Math.min(t.before!.body.wounds, of(t, 'target.damage') * 10)) < 0.02, 'the expected wounds are gone from its card');
    assert.equal(of(t, 'target.gone'), t.after ? 0 : 1);
  }
  // the order the targets are named in says nothing
  const model = createActModel('shooting', madeUpActs(3, ACTS.shooting.card)).scorer(now);
  const turned: Plan = { ...shots([foes[0]!.id, foes[1]!.id]) };
  assert.ok(Math.abs(model(turned) - model({ ...turned, shots: [...(turned.shots as unknown[])].reverse() } as Plan)) < 1e-5);
  // models placed: how far, and what that opens and closes
  const gone = at('fight', plans.fight[3]!);
  assert.ok(Math.abs(gone.n('move.inches') - Math.hypot(60, 90) / 40 / 12) < 1e-4);
  assert.ok(gone.c.targets.some((t) => t.goal && t.claim), 'the objective has its card, and the unit\'s own about it');
  // what it costs
  assert.ok(Math.abs(at('command', plans.command[2]!).n('act.cp') + 1 / 3) < 1e-6);
  assert.equal(at('command', plans.command[1]!).n('act.cp'), 0);
});

test('an Attached unit: each part strikes with its own weapon, though the other carries one of the same name', () => {
  const own = fighter.stats.melee[0]!;
  const model = fighter.models[0]!;
  const big = { ...own, unit: 'LEADER', models: [model.id], weapon: { ...own.weapon, skill: 2, s: 12, attacks: [[9, 1]] as const } };
  const led: Sight = { ...now, world: { ...w, bodies: new Map(w.bodies).set(fighter.id, { ...fighter, parts: [fighter.id, 'LEADER'], stats: { ...fighter.stats, melee: [own, big] } }) } };
  const option = (...parts: string[]) => ({ by: 'fight', label: '', outcomes: [], actions: parts.map((unit_id) => ({ type: 'ASSIGN_ATTACKS', unit_id, target_id: foes[0]!.id, weapon_id: own.weapon.id, attacking_models: [model.id] })) });
  const dealt = (...parts: string[]): number => ACTS.fight.card.actOf(led, fightPlan(option(...parts))!).targets[0]!.damage!.mean;
  const [small, large] = [own, big].map((c) => damageOf(c.weapon, 1, asTarget(foes[0]!), {}).mean);
  assert.ok(large! > small! * 1.2);
  assert.ok(Math.abs(dealt(fighter.id) - small!) < 1e-9);
  assert.ok(Math.abs(dealt('LEADER') - large!) < 1e-9);
  assert.ok(Math.abs(dealt(fighter.id, 'LEADER') - small! - large!) < 1e-9);
  // the game's other way to write a melee weapon
  const byId = { ...option('LEADER'), actions: option('LEADER').actions.map((a) => ({ ...a, weapon_id: generateWeaponId(own.weapon.id, 'Melee') })) };
  assert.ok(Math.abs(ACTS.fight.card.actOf(led, fightPlan(byId)!).targets[0]!.damage!.mean - large!) < 1e-9);
});

test('a move shows the Command Points it really costs or brings', () => {
  const cp = (phase: ActPhase, plan: Plan | null): number => Math.round((ACTS[phase].card.actOf(now, plan!).after.cp[1] - w.cp[1]) * 100) / 100;
  const does = (a: Dict) => ({ by: '', label: '', actions: [a], outcomes: [] });
  assert.equal(cp('fight', fightPlan(does({ type: 'USE_EPIC_CHALLENGE', unit_id: fighter.id }))), -1, '15.03');
  assert.equal(cp('fight', fightPlan(does({ type: 'USE_COUNTER_OFFENSIVE', unit_id: fighter.id }))), -2, '15.12');
  // (what a discard pays is the command part's own: test/general-command.test.ts)
});

test('lessons: one move counts once, however its models are listed', () => {
  const plan = (models: string[], x = 1): Plan => ({ kind: 'shoot', unit: 'a', shots: [{ weapon: 'g', target: 't', models }], to: { 0: { x, y: 2 } } });
  assert.equal(same(plan(['0', '1'])), same(plan(['1', '0'])));
  assert.equal(same(plan(['0'], 1.001)), same(plan(['0'], 1.002)));
  assert.notEqual(same(plan(['0', '1'])), same(plan(['0', '2'])));
  const as = (models: string[]) => ({ plan: plan(models), option: { by: '', label: '', actions: [{ type: 'X' }], outcomes: [] } });
  const ask = { today: () => 0.5, legal: (o: unknown) => o, random: () => 0, mix: { first: 1, grid: 1, random: 2 } } as unknown as Ask;
  assert.deepEqual(mixed(ask, { today: [as(['0', '1'])], random: () => [as(['1', '0']), as(['0'])] }).map((m) => m.from), ['first', 'random']);
});

test('every number on the card of a move says what it is and which approved group it is of', () => {
  for (const phase of PHASES) {
    const all = [...actNumbers(ACTS[phase].card), ...TARGET_NUMBERS];
    assert.equal(new Set(all.map((x) => x.name)).size, all.length, 'no name twice');
    for (const x of all) { assert.ok([1, 2, 3, 4, 5].includes(x.group) && x.what.length > 3, x.name); assert.doesNotMatch(x.name, /bonus|nudge|judge|(?<![a-z])lean|chance/i); }
    assert.equal(new ActReader(now, ACTS[phase].card).read({ kind: 'end' }).act.length, actNumbers(ACTS[phase].card).length);
  }
  const wrong: ActCard = { ...ACTS.shooting.card, actOf: (s, p) => ({ ...ACTS.shooting.card.actOf(s, p), more: { bonus: 1 } }) };
  assert.throws(() => new ActReader(now, wrong).read({ kind: 'end' }), /not on its card/);
  const other: ActCard = { ...ACTS.shooting.card, actOf: (s, p) => ({ ...ACTS.shooting.card.actOf(s, p), kind: 'dance' }) };
  assert.throws(() => new ActReader(now, other).read({ kind: 'end' }), /no such kind/);
});

test('no names and nothing hidden get in', () => {
  // (renamed after the battle has been read: the engine looks up who carries which weapon by the unit's name)
  const plainly = (l: readonly Carried[]): Carried[] => l.map((c) => ({ ...c, weapon: { ...c.weapon, name: 'x' } }));
  const nameless: Sight = { ...now, world: { ...w, bodies: new Map([...w.bodies].map(([id, b]) => [id, { ...b, name: 'x', core: {}, stats: { ...b.stats, ranged: plainly(b.stats.ranged), melee: plainly(b.stats.melee) } }])) } };
  // the order of the real decks is hidden from both players
  const turn = (s: Dict): void => { for (const p of Object.values((s.secondary_missions?.player_state ?? {}) as Dict) as Dict[]) if (Array.isArray(p.deck)) p.deck.reverse(); };
  const decks = Object.values(((room.state as Dict).secondary_missions?.player_state ?? {}) as Dict) as Dict[];
  assert.ok(decks.some((p) => Array.isArray(p.deck) && p.deck.length > 1), 'there is a deck to turn round');
  for (const phase of PHASES) for (const plan of plans[phase]) {
    const model = createActModel(phase, madeUpActs(3, ACTS[phase].card));
    const one = model.scorer(now)(plan);
    assert.equal(model.scorer(nameless)(plan), one, `${phase}, ${plan.kind}: other names`);
    assert.equal(model.scorer(sight(() => {}, turn))(plan), one, `${phase}, ${plan.kind}: another order of the cards to come`);
  }
});

test('weights of another phase, or for other cards, are refused', () => {
  const k = madeUpActs(3, ACTS.shooting.card);
  assert.throws(() => createActModel('fight', k), /not for the fight model/);
  assert.throws(() => createActModel('shooting', { ...k, kind: 'general movement' } as never));
  assert.throws(() => createActModel('shooting', { ...k, targetNames: [...k.targetNames].reverse() }));
  assert.throws(() => createActModel('shooting', { ...k, actNames: k.actNames.map((n, i) => (i === 1 ? 'something else' : n)) }).scorer(now));
  assert.throws(() => createActModel('shooting', { ...k, names: { ...k.names, foe: [...NAMES.foe].reverse() } }));
});

test('the battle card\'s change is shown only where a phase asks for it', () => {
  const card: ActCard = ACTS.command.card;
  const r = new ActReader(now, card);
  const c = r.read({ kind: 'stratagem', unit: ours[0]!.id, cp: -1 });
  const changed = r.names.filter((n, i) => n.startsWith('change.') && c.act[i] !== 0);
  assert.deepEqual(changed, ['change.battle.myCp']);
  assert.ok(Number.isFinite(createGeneralActionModel(madeUpActs(3, card), card).scorer(now)({ kind: 'end' })));
  // the command model: the own Command Points and the mission cards held, 27 numbers (the agreement, addition 6); the other phases nothing
  const cards = ['behind_enemy_lines', 'engage_on_all_fronts', 'area_denial', 'display_of_might', 'storm_hostile_objective', 'defend_stronghold', 'secure_no_mans_land', 'a_tempting_target', 'extend_battle_lines',
    'assassination', 'bring_it_down', 'cull_the_horde', 'marked_for_death', 'no_prisoners', 'overwhelming_force', 'establish_locus', 'cleanse', 'deploy_teleport_homer', 'a_grievous_blow', 'forward_position', 'burden_of_trust', 'centre_ground', 'beacon', 'outflank', 'plunder'];
  const agreed = ['change.battle.myCp', 'change.battle.myCardCount', ...cards.map((id) => `change.secondary.${id}`)];
  assert.equal(agreed.length, 27);
  for (const phase of PHASES) assert.deepEqual(new ActReader(now, ACTS[phase].card).names.filter((n) => n.startsWith('change.')), phase === 'command' ? agreed : [], phase);
  assert.throws(() => new ActReader(now, { ...card, battle: ['battle.myCp', 'battle.myGold'] }), /no such number on the battle card: battle.myGold/);
});

test('the best few go to the judge without what today\'s expert adds by hand', () => {
  const model = createActModel('shooting', madeUpActs(3, ACTS.shooting.card));
  const look = { ...now } as never;
  const ideas = plans.shooting.map((plan, i) => ({ plan, option: { by: 'shooting', label: String(i), actions: [{ type: 'X' }], outcomes: [{ p: 1, world: w, bonus: 0.3 }] } }));
  const score = model.scorer(now);
  const order = ideas.map((x) => score(x.plan)).map((v, i) => [v, String(i)] as const).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  const got = bestActs(look, model, ideas, 2);
  assert.deepEqual(got.map((o) => o.label), order);
  assert.deepEqual(got.slice(0, 2).map((o) => o.outcomes[0]!.bonus), [0, 0]);
  assert.ok(got.slice(2).every((o) => o.outcomes[0]!.bonus! <= -2), 'the others only if the rules refuse the best');
});

test('the judge is told what a move costs along with what it achieves', () => {
  const plan: Plan = { kind: 'overwatch', unit: gunner.id, target: foes[0]!.id };
  const hurt = { ...w, bodies: new Map([...w.bodies].filter(([id]) => id !== foes[0]!.id)) };
  const option = (world: typeof w) => ({ by: 'shooting', label: '', actions: [{ type: 'X' }], outcomes: [{ p: 1, world, bonus: -0.01 }] });
  const told = (world: typeof w) => asJudged(now as never, ACTS.shooting.card, { plan, option: option(world) }).outcomes[0]!;
  assert.deepEqual([told(hurt).world.cp[1], told(hurt).world.cp[2], told(hurt).bonus], [w.cp[1] - 1, w.cp[2], 0]);
  assert.equal(told({ ...hurt, cp: { ...w.cp, 1: 0 } }).world.cp[1], 0, 'not twice');
  const missed = asJudged(now as never, ACTS.shooting.card, { plan, option: { ...option(hurt), outcomes: [{ p: 0.6, world: w }, { p: 0.4, world: hurt }] } });
  assert.deepEqual(missed.outcomes.map((x) => x.world.cp[1]), [w.cp[1] - 1, w.cp[1] - 1], 'paid for when it misses too');
  assert.equal(told(w).world, w, 'where today\'s list shows nothing of it the model\'s order decides');
});

test('a game goes on with a model in each of the three phases', () => {
  const game = atMovement(7);
  const asked = new Set<string>();
  const held: number[] = [];
  /** A lesson at a moment when today's expert would rather end the phase than shoot. */
  const lesson = (look: Look): void => {
    const l = shootingHook.consider({ look, seat: look.seat, question: null, today: (o) => (o.actions[0]!.type === 'END_SHOOTING' ? 0.9 : 0.5), legal: (o) => (look.rules.rehearse(o.actions).ok ? o : null), random: () => 0.3, due: () => true, mix: { first: 2, grid: 1, random: 1 } });
    if (l) held.push(l.moves.find((m) => m.from === 'stay')!.now);
  };
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const experts = Object.fromEntries(PHASES.map((p) => { const e = createActExpert(p, createActModel(p, madeUpActs(3, ACTS[p].card)), 2); return [p, { ...e, suggest: (look) => { asked.add(p); if (p === 'shooting') lesson(look); return e.suggest(look); } } satisfies typeof e]; }));
    const host: Host = { state: () => game.state, waitingOn: () => game.waitingOn(), questions: () => game.openDecisions().filter((d) => d.player === seat), send: (a) => game.submit(seat, a) as never, answer: (q, a) => game.decide(seat, q.id, a) as never };
    return { ai: new NewAiSeat(createBrain({ data: game.ctx.data as never, seat, seed: seat, experts })), host };
  });
  const start = Number(game.state.meta.active_player);
  // the rest of this player's turn, and the other's Command phase
  for (let n = 0; n < 1500 && !(Number(game.state.meta.active_player) !== start && Number(game.state.meta.phase) > Phase.COMMAND); n++) if (!seats.some((s) => s.ai.act(s.host))) break;
  assert.notEqual(Number(game.state.meta.active_player), start, 'the turn came to its end');
  assert.deepEqual([...asked].sort(), ['command', 'fight', 'shooting']);
  assert.ok(held.length > 0 && held.every((v) => v === 0.9), 'lessons: today\'s score for holding fire is what ending the phase is worth to it');
  assert.ok(seats.every((s) => s.ai.stats.refused.length === 0), seats.flatMap((s) => s.ai.stats.refused).join('; '));
  assert.ok(FIRST_TEAM.shooting.name === 'shooting', 'today\'s experts are as they were');
});

test('an expert may claim a question whatever the phase', () => {
  const heard: string[] = [];
  const ask = (claims: boolean): void => {
    const shooting = { ...FIRST_TEAM.shooting, ...(claims ? { claims: () => true } : {}), answer: () => { heard.push('shooting'); return []; } };
    const movement = { ...FIRST_TEAM.movement, answer: () => { heard.push('movement'); return []; } };
    createBrain({ data: room.ctx.data as never, seat: 1, experts: { shooting, movement } }).next(room.state, { id: 'q', kind: 'something', player: 1, actingPlayer: 1, responses: ['X'], data: {} } as never);
  };
  ask(false); ask(true);
  assert.deepEqual(heard, ['movement', 'shooting'], 'without a claim the phase decides, as before');
});

test('the play-outs of these lessons: the same dice whomever a unit attacks, and mission cards by chance', () => {
  const roll = (byUnit: boolean, target: string): number[] => { const d = new SameDice(9, byUnit); d.about('1-1', { type: 'SHOOT', actor_unit_id: 'a', payload: { assignments: [{ target_unit_id: target }] } }); return d.forGun(null, 'attacks', 'a', 'gun', target).rollD6(12); };
  assert.deepEqual(roll(true, 'x'), roll(true, 'y'));
  assert.notDeepEqual(roll(false, 'x'), roll(false, 'y'), 'without it a target has dice of its own, as before');
  const from = redact(room.state, 1) as Dict;
  const deck = (o: Dict): string[] => ((imagineTurn(from as never, { data: room.ctx.data as never, dice: 3, limit: 0, ...o }).state as Dict).secondary_missions.player_state['1'].deck as Dict[]).map((c) => String(c.id ?? c));
  const before = JSON.stringify(from);
  const plainly = ((from.secondary_missions.player_state['1'].deck as Dict[]).map((c) => String(c.id ?? c)));
  const [one, again, other] = [deck({}), deck({}), deck({ dice: 4 })];
  assert.deepEqual(one, again, 'the same dice: the same order for every move that is compared');
  assert.notDeepEqual(one, plainly);
  assert.notDeepEqual(one, other);
  assert.deepEqual([...one].sort(), [...plainly].sort());
  assert.equal(JSON.stringify(from), before, 'what it was given is not changed');
});

const torch = spawnSync('python3', ['-c', 'import torch, numpy']).status === 0;
for (const phase of ['shooting', 'command'] as const) test(`training gives the same score for the same move as the game: ${phase}`, { skip: torch ? false : 'no PyTorch here' }, async () => {
  const { settingFor, print } = await import('../scripts/practice.ts');
  const { newRoom } = await import('./support/game.ts');
  const dir = mkdtempSync(`${tmpdir()}/acts-`);
  const here = new URL('..', import.meta.url).pathname;
  const run = (cmd: string, ...args: string[]): string => execFileSync(cmd, args, { cwd: here, encoding: 'utf8' });
  try {
    const seed = 21999001;
    const { setup, factions } = settingFor(seed);
    const game = newRoom(setup, true);
    game.start();
    const actions: [Seat, Dict | null, Dict][] = [];
    const seats = ([1, 2] as const).map((seat: Seat) => ({
      ai: new NewAiSeat(createBrain({ data: game.ctx.data as never, seat, seed: seat })),
      host: {
        state: () => game.state, waitingOn: () => game.waitingOn(), questions: () => game.openDecisions().filter((d) => d.player === seat),
        send: (a) => { actions.push([seat, null, a]); return game.submit(seat, a) as never; }, answer: (q, a) => { actions.push([seat, { id: q.id }, a]); return game.decide(seat, q.id, a) as never; },
      } satisfies Host,
    }));
    while (Number(game.state.meta.phase) !== Phase.MOVEMENT || game.openDecisions().length > 0) assert.ok(seats.some((s) => s.ai.act(s.host)));
    // one more action after the position the lessons are about
    const step = actions.length;
    const seat = Number(game.state.meta.active_player) as Seat;
    const seen = redact(game.state, seat);
    const there = readWorld(new Rules(game.ctx.data as never, seen).ctx, seen, tableOf((seen as Dict).board));
    seats.some((s) => s.ai.act(s.host));
    const [mine, theirs] = [seat, 3 - seat].map((s) => [...there.bodies.values()].filter((b) => b.owner === s && onTable(b)));
    const hand = there.cards[seat].map((c) => String(c.id));
    if (phase === 'command') assert.ok(hand.length > 1, 'a hand to change');
    const listed = (b: Body): [string, Plan][] => (phase === 'command'
      ? [['stay', { kind: 'end' }], ['first', { kind: 'discard a card', card: 0, cp: 1 }], ['first', { kind: 'discard a card', card: 1, cp: 1 }], ['random', { kind: 'swap a card', card: 0, cp: -1 }], ['grid', { kind: 'end', gone: hand }], ['grid', { kind: 'stratagem', unit: b.id, cp: -1 }]]
      : [['stay', { kind: 'hold', unit: b.id }], ...[0, 1, 2].map((n) => [n === 2 ? 'random' : 'first', { kind: 'shoot', unit: b.id, shots: b.stats.ranged.map((c, j) => ({ weapon: c.weapon.id, target: theirs![(n + (n === 2 ? j : 0)) % theirs!.length]!.id, models: c.models })) }] as [string, Plan]), ['grid', { kind: 'end' }], ['grid', { kind: 'action', unit: b.id, target: there.table.objectives[0]!.id }]]);
    const decisions = mine!.filter((b) => b.stats.ranged.length > 0).map((b, i) => ({
      step, seat, round: 1, unit: b.id, type: 'SHOOT', listed: 4,
      moves: listed(b).map(([from, plan], j) => ({ from, plan, now: 0.5 + j / 100, judge: 0.5, v: [[0.5, 0.4 + ((i * 7 + j * 3) % 10) / 50], [0.5, 0.5]] })),
    }));
    assert.ok(decisions.length > 1);
    const written = { seed, phase, commit: '', exam: false, standard: false, lists: print(setup), judge: '', factions, vp: [1, 0], actions, decisions };
    writeFileSync(`${dir}/p1.json.gz`, gzipSync(JSON.stringify(written)));
    assert.match(run('node', '--no-warnings', 'scripts/deal-acts.ts', `${dir}/a.bin`, `${dir}/p1.json.gz`), new RegExp(`${phase}: 1 games, ${decisions.length} decisions, ${decisions.length * 6} moves`));
    // the same file twice: rows of the second are counted on from the first
    run('python3', 'training/movement.py', `${dir}/a.bin`, `${dir}/a.bin`, '--start', 'weights/general-judge-2.json', '--epochs', '2', '--threads', '1', '--out', `${dir}/w.json`, '--answers', `${dir}/answers.json`);
    // a file of exam games among those to learn from
    const bin = readFileSync(`${dir}/a.bin`);
    const at = bin.indexOf('"exam":false');
    writeFileSync(`${dir}/x.bin`, Buffer.concat([bin.subarray(0, at), Buffer.from('"exam":true '), bin.subarray(at + 12)]));
    const refused = spawnSync('python3', ['training/movement.py', `${dir}/x.bin`, '--start', 'weights/general-judge-2.json', '--epochs', '1', '--threads', '1', '--out', `${dir}/x.json`], { cwd: here, encoding: 'utf8' });
    assert.match(refused.stderr, /exam games are never learned from/);
    const k = JSON.parse(readFileSync(`${dir}/w.json`, 'utf8')) as Dict;
    assert.deepEqual([k.kind, k.phase], ['general action', phase]);
    const said = run('node', '--no-warnings', 'scripts/deal-acts.ts', `${dir}/b.bin`, `--check=${dir}/w.json:${dir}/answers.json`, `${dir}/p1.json.gz`, `${dir}/p1.json.gz`);
    const apart = Number(/at most ([\d.]+) apart over (\d+) moves/.exec(said)?.[1] ?? 'x');
    assert.ok(apart < 0.03, said);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
