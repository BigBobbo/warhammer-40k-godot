// The shooting model's part (.llm/new-ai-plans/shooting.md): the list of moves, the random legal ones, what a card says of them, and a
// whole game with made-up weights under the referee. Check 1 of the agreement for the shared shape is in general-action.test.ts.
import { gunsLeft } from '@w40k/engine/rules';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTS, createActExpert, createActModel, createJudge } from '../src/index.ts';
import type { Expert, Look, Option } from '../src/index.ts';
import { shootingPlan } from '../src/acts/shooting.ts';
import type { ShootingPlan } from '../src/acts/shooting.ts';
import { actors, anyShots, isOverwatch, otherIdeas, overwatchIdeas, shootingExpert, shotIdeas } from '../src/experts/shooting.ts';
import { PX } from '../src/facts/geometry.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import type { Body } from '../src/facts/world.ts';
import { ActReader } from '../src/models/general-action.ts';
import { Rules } from '../src/rules.ts';
import { madeUpActs } from './support/card-weights.ts';
import { newRoom } from './support/game.ts';
import { playGame } from './support/play.ts';
import { Referee } from './support/referee.ts';
import { randomRoster } from './support/roster.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = newRoom({ board: 'A', first: 'custodes', seed: 1, lists: ['sm11e_codex_test', 'multiple_orkasms'] });
const SQUAD = 'U_HEAVY_INTERCESSOR_SQUAD_A';
const MONSTER = 'U_CAPTAIN_A';
const [GROTS, WAGON] = ['U_GRETCHIN_A', 'U_GUNWAGON_A'];
const row = (x: number, y: number, n: number): [number, number][] => Array.from({ length: n }, (_, i) => [x + i * 1.5, y]);

/** Only these units, their models at these inches, in player 1's Shooting phase. */
function stand(at: Record<string, readonly (readonly [number, number])[]>, terrain: Dict[] = [], change: (s: Dict) => void = () => {}, game = room, seat: 1 | 2 = 1, shooter = SQUAD) {
  const s = structuredClone(game.state) as Dict;
  s.board.terrain_features = terrain;
  for (const u of Object.values(s.units) as Dict[]) {
    const p = at[u.id];
    u.status = p ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p?.[i]); m.position = p?.[i] ? { x: p[i]![0] * PX, y: p[i]![1] * PX } : null; });
  }
  Object.assign(s.meta, { phase: 8, battle_round: 2, active_player: seat });
  change(s);
  const rules = new Rules(game.ctx.data as never, s as never);
  const world = readWorld(rules.ctx, rules.state as never, tableOf(s.board), undefined, true);
  const offers = [{ type: 'SELECT_SHOOTER', actor_unit_id: shooter }, { type: 'SKIP_UNIT', actor_unit_id: shooter }, { type: 'END_SHOOTING' }];
  return { world, seat, offers, rules, judge: createJudge(), wide: 1 } as unknown as Look;
}
const open = (): Look => stand({ [SQUAD]: row(10, 10, 5), [GROTS]: row(10, 20, 11), [WAGON]: row(30, 20, 1) });

/** 04.02: every gun one target. A model is named for a gun no more often than it carries copies of it. */
function oneTargetEach(look: Look, b: Body, o: Option): void {
  const used = new Map<string, number>();
  for (const s of shootingPlan(o)!.shots!) for (const m of s.models) {
    const key = `${m}|${b.stats.ranged.find((c) => c.weapon.id === s.weapon)!.weapon.gun}`;
    used.set(key, (used.get(key) ?? 0) + 1);
    assert.ok(used.get(key)! <= gunsLeft(look.rules.state as Dict, b.id, m, s.weapon), `${o.label}: ${key} is used too often`);
  }
}
let seed = 1;
const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;

test('every listed and random plan gives a gun one target, and the rules accept it', () => {
  const look = open();
  const b = look.world.bodies.get(SQUAD)!;
  const plans = [...shotIdeas(look, b), ...anyShots(look, b, 40, random)];
  assert.ok(plans.length > 10);
  for (const o of plans) { oneTargetEach(look, b, o); const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${o.label}: ${run.error}`); }
});

test('a gun with a close-quarters profile and another is not mixed with the model\'s other guns (24.07)', () => {
  const mek = 'U_BIG_MEK_IN_MEGA_ARMOUR_A'; // Kustom Shoota (aimed, or point blank: close-quarters) and Tellyport blasta
  const game = newRoom({ board: 'A', first: 'custodes', seed: 31600000, lists: [randomRoster('custodes', 31600000, { points: 2000 }), randomRoster('orks', 32100000, { points: 2000 })] });
  game.start();
  const foe = Object.values(game.state.units as Dict).find((u: Dict) => u.owner === 1)!.id as string;
  const look = stand({ [mek]: row(10, 10, 1), [foe]: row(10, 16, 3) }, [], undefined, game, 2, mek);
  const b = look.world.bodies.get(mek)!;
  const plans = [...shotIdeas(look, b), ...anyShots(look, b, 60, random)];
  assert.ok(plans.some((o) => shootingPlan(o)!.shots!.some((x) => x.weapon.includes('point_blank'))));
  for (const o of plans) { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${JSON.stringify(shootingPlan(o)!.shots)}: ${run.error}`); }
  // the same with an attached MONSTER's keyword on the unit as the AI sees it: the rules go by the unit itself
  const led = { ...b, stats: { ...b.stats, keywords: new Set([...b.stats.keywords, 'MONSTER']) } };
  for (const o of [...shotIdeas(look, led), ...anyShots(look, led, 60, random)]) { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${JSON.stringify(shootingPlan(o)!.shots)}: ${run.error}`); }
});

test('a gun with a close-quarters profile and another is not mixed with the model\'s other guns (24.07)', () => {
  const mek = 'U_BIG_MEK_IN_MEGA_ARMOUR_A'; // Kustom Shoota (aimed, or point blank: close-quarters) and Tellyport blasta
  const game = newRoom({ board: 'A', first: 'custodes', seed: 31600000, lists: [randomRoster('custodes', 31600000, { points: 2000 }), randomRoster('orks', 32100000, { points: 2000 })] });
  game.start();
  const foe = Object.values(game.state.units as Dict).find((u: Dict) => u.owner === 1)!.id as string;
  const look = stand({ [mek]: row(10, 10, 1), [foe]: row(10, 16, 3) }, [], undefined, game, 2, mek);
  const b = look.world.bodies.get(mek)!;
  const plans = [...shotIdeas(look, b), ...anyShots(look, b, 60, random)];
  assert.ok(plans.some((o) => shootingPlan(o)!.shots!.some((x) => x.weapon.includes('point_blank'))));
  for (const o of plans) { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${JSON.stringify(shootingPlan(o)!.shots)}: ${run.error}`); }
  // the same with an attached MONSTER's keyword on the unit as the AI sees it: the rules go by the unit itself
  const led = { ...b, stats: { ...b.stats, keywords: new Set([...b.stats.keywords, 'MONSTER']) } };
  for (const o of [...shotIdeas(look, led), ...anyShots(look, led, 60, random)]) { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${JSON.stringify(shootingPlan(o)!.shots)}: ${run.error}`); }
});

// 03.03 / 19.03: a model has only its own keywords (Mozrog with Squighog Boyz); the engine refuses a mix unless the unit's own models may
test('an attached MONSTER does not let the others mix pistols with their guns', () => {
  const look = stand({ [SQUAD]: row(10, 10, 5), [MONSTER]: [[10, 12]], [GROTS]: row(10, 18, 11), [WAGON]: row(30, 20, 1) }, [], (s) => {
    s.units[SQUAD].attachment_data = { attached_characters: [MONSTER] };
    s.units[MONSTER].attached_to = SQUAD;
    s.units[MONSTER].meta.keywords = [...s.units[MONSTER].meta.keywords, 'MONSTER'];
  });
  const b = look.world.bodies.get(SQUAD)!;
  assert.ok(b.stats.keywords.has('MONSTER') && b.stats.ranged.some((c) => c.weapon.closeQuarters && c.models.length > 1), 'there is something to mix up');
  const plans = [...shotIdeas(look, b), ...anyShots(look, b, 60, random)];
  assert.ok(plans.length > 10);
  for (const o of plans) { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${o.label}: ${run.error}`); }
});

test('after an Advance, a detachment that gives the guns [ASSAULT] still has them listed', () => {
  const game = newRoom({ board: 'A', first: 'custodes', seed: 1, lists: ['sm11e_codex_test', 'multiple_orkasms'] });
  const guns = (advanced: boolean, detachment: string): string[] => {
    const look = stand({ [WAGON]: [[20, 10]], [SQUAD]: row(18, 24, 5) }, [], (s) => {
      s.units[WAGON].flags = { ...s.units[WAGON].flags, advanced };
      s.units[WAGON].meta.keywords = [...s.units[WAGON].meta.keywords, 'SPEED FREEKS'];
      Object.assign(s.factions['2'], { detachment, detachments: [detachment] });
    }, game, 2, WAGON);
    return [...new Set(shotIdeas(look, look.world.bodies.get(WAGON)!).flatMap((o) => { const run = look.rules.rehearse(o.actions); assert.ok(run.ok, `${o.label}: ${run.error}`); return shootingPlan(o)!.shots!.map((x) => x.weapon); }))].sort();
  };
  const still = guns(false, 'Kult of Speed');
  assert.ok(still.length > 1, 'the unit has guns in range');
  assert.deepEqual(guns(true, 'Kult of Speed'), still);
  assert.ok(guns(true, 'War Horde').length < still.length, 'without the rule, only its own Assault weapons');
});

test('copies of a gun can be split between targets, and what a plan is expected to do is worked out', () => {
  const look = open();
  const b = look.world.bodies.get(SQUAD)!;
  const plans = shotIdeas(look, b).map((o) => shootingPlan(o)!);
  const split = plans.find((p) => p.shots!.some((a) => p.shots!.some((c) => c.weapon === a.weapon && c.target !== a.target)));
  assert.ok(split, 'one weapon at two units');
  assert.equal(new Set(plans.map((p) => JSON.stringify(p.shots))).size, plans.length, 'no plan twice');
  for (const o of shotIdeas(look, b).slice(0, 3)) assert.ok(o.outcomes.length > 0 && o.outcomes.every((x) => x.world !== look.world));
});

test('the judge sees what a plan does to every target, the third one too', () => {
  const look = stand({ [SQUAD]: row(10, 10, 5), [GROTS]: row(10, 20, 11), [WAGON]: row(30, 20, 1), U_MEGANOBZ_A: row(2, 18, 3) });
  const b = look.world.bodies.get(SQUAD)!;
  const three = anyShots(look, b, 200, random).find((o) => new Set(shootingPlan(o)!.shots!.map((x) => x.target)).size === 3)!;
  assert.ok(three, 'a plan at three units');
  for (const id of new Set(shootingPlan(three)!.shots!.map((x) => x.target))) {
    assert.ok(three.outcomes.some((o) => { const t = o.world.bodies.get(id); return !t || t.wounds < look.world.bodies.get(id)!.wounds; }), `${id} is unharmed in every outcome`);
  }
});

test('every copy of a gun counts: in the share of the guns and the expected damage (GUN-COPIES)', () => {
  const RAIDER = 'U_LAND_RAIDER_A';
  const at = (wargear: string[]) => {
    const look = stand({ [RAIDER]: [[20, 20]], [GROTS]: row(10, 40, 11), [WAGON]: [[30, 40]] }, [], (s) => { s.units[RAIDER].meta.wargear = wargear; });
    const b = look.world.bodies.get(RAIDER)!;
    const id = (name: string): string => b.stats.ranged.find((c) => c.weapon.name === name)!.weapon.id;
    const models = [...b.stats.ranged[0]!.models];
    const plan: ShootingPlan = { kind: 'shoot', unit: RAIDER, shots: [{ weapon: id('Godhammer Lascannon'), target: WAGON, models }, { weapon: id('Twin Heavy Bolter'), target: GROTS, models }] };
    const act = ACTS.shooting.card.actOf(look, plan);
    const snap = ACTS.shooting.card.actOf(look, { kind: 'overwatch', unit: RAIDER, target: WAGON }).targets[0]!.damage!.mean;
    return { look, b, snap, of: (t: string) => act.targets.find((x) => x.unit === t)! };
  };
  const one = at(['1x Godhammer Lascannon', '1x Twin Heavy Bolter']);
  const two = at(['2x Godhammer Lascannon', '1x Twin Heavy Bolter']);
  assert.ok(two.snap > one.snap * 1.3, `Fire Overwatch counts the second lascannon: ${one.snap} and ${two.snap}`);
  assert.equal(one.of(WAGON).sent, 1 / 2);
  assert.equal(two.of(WAGON).sent, 2 / 3);
  assert.ok(Math.abs(two.of(WAGON).damage!.mean - 2 * one.of(WAGON).damage!.mean) < 1e-9);
  const random2 = anyShots(two.look, two.b, 60, random);
  for (const o of [...shotIdeas(two.look, two.b), ...random2]) {
    oneTargetEach(two.look, two.b, o);
    const run = two.look.rules.rehearse(o.actions);
    assert.ok(run.ok, `${o.label}: ${run.error}`);
  }
  // one model's two lascannons at two units: only the random moves do that, and each still counts once
  const split = random2.map((o) => shootingPlan(o)!).find((p) => p.shots!.filter((s) => s.weapon.includes('lascannon')).length === 2 && p.shots!.every((s) => s.weapon.includes('lascannon') || s.target !== WAGON));
  assert.ok(split, 'the copies are split somewhere');
  const act = ACTS.shooting.card.actOf(two.look, split);
  assert.ok(Math.abs(act.targets.reduce((a, t) => a + t.sent!, 0) - 1) < 1e-9);
  assert.equal(act.targets.find((t) => t.unit === WAGON)!.damage!.mean, one.of(WAGON).damage!.mean, 'one lascannon at the wagon');
});

test('holding fire is on the list and keeps a hidden unit hidden', () => {
  const look = open();
  const b = look.world.bodies.get(SQUAD)!;
  const hold = otherIdeas(look, b).map((o) => shootingPlan(o)!).find((p) => p.kind === 'hold')!;
  assert.ok(hold);
  const after = ACTS.shooting.card.actOf(look, hold).after.bodies.get(SQUAD)!;
  assert.equal(after.revealed, b.revealed);
  const shot = ACTS.shooting.card.actOf(look, shootingPlan(shotIdeas(look, b)[0]!)!).after.bodies.get(SQUAD)!;
  assert.equal(shot.revealed, true);
});

test('the card tells two different moves apart, and the same move in two positions scores differently', () => {
  const look = open();
  const b = look.world.bodies.get(SQUAD)!;
  const plans: ShootingPlan[] = [...shotIdeas(look, b).slice(0, 5).map((o) => shootingPlan(o)!), { kind: 'hold', unit: SQUAD }, { kind: 'action', unit: SQUAD, target: look.world.table.objectives[0]!.id, name: 'x', vp: 3 }];
  const reader = new ActReader(look, ACTS.shooting.card);
  const cards = plans.map((p) => { const c = reader.read(p); return JSON.stringify([Array.from(c.act), c.targets.map((t) => Array.from(t.numbers)), c.after?.body.models.length, c.after && Array.from(c.after.card)]); });
  assert.equal(new Set(cards).size, cards.length);
  const model = createActModel('shooting', madeUpActs(3, ACTS.shooting.card));
  const other = stand({ [SQUAD]: row(10, 10, 5), [GROTS]: row(10, 28, 11), [WAGON]: row(30, 24, 1) });
  for (const p of plans) assert.notEqual(model.scorer(look)(p), model.scorer(other)(p), p.kind);
});

test('the action\'s points are in the expected battle', () => {
  const look = open();
  const act = ACTS.shooting.card.actOf(look, { kind: 'action', unit: SQUAD, target: look.world.table.objectives[0]!.id, name: 'x', vp: 4 });
  assert.equal(act.after.vp[1] - look.world.vp[1], 4);
  assert.equal(act.targets.length, 1);
});

for (const [one, two, game] of [['marines', 'orks', 17046001], ['orks', 'custodes', 17046002], ['custodes', 'marines', 17046003]] as const) {
  test(`${one} against ${two} with a made-up shooting model: a complete, legal game, every listed and random plan accepted (seed ${game})`, (t) => {
    const count = { listed: 0, random: 0, refused: 0 };
    const why: string[] = [];
    const overwatch = { windows: 0, plans: 0 };
    const expert = createActExpert('shooting', createActModel('shooting', madeUpActs(3, ACTS.shooting.card)), 3);
    const checked = (look: Look): void => {
      if (!look.offers.some((a) => a.type === 'END_SHOOTING')) return;
      for (const b of actors(look)) {
        for (const [kind, plans] of [['listed', [...shotIdeas(look, b), ...otherIdeas(look, b)]], ['random', anyShots(look, b, 5, random)]] as const) for (const o of plans) {
          count[kind]++;
          if (shootingPlan(o)!.kind === 'shoot') oneTargetEach(look, b, o);
          const run = look.rules.rehearse(o.actions);
          if (!run.ok) { count.refused++; why.push(`${o.label}: ${run.error}`); }
        }
      }
    };
    const watching: Expert = { ...expert, suggest: (look) => { checked(look); return expert.suggest(look); }, answer: (look, d) => {
      if (isOverwatch(d)) for (const o of overwatchIdeas(look, d)) {
        overwatch.plans++;
        const run = look.rules.rehearse(o.actions);
        if (!run.ok) { count.refused++; why.push(`${o.label}: ${run.error}`); }
        const plan = shootingPlan(o)!;
        if (plan.kind === 'overwatch') assert.ok(ACTS.shooting.card.actOf(look, plan).after.cp[look.seat] < look.world.cp[look.seat], 'it costs Command Points');
      }
      if (isOverwatch(d)) overwatch.windows++;
      return expert.answer!(look, d);
    } };
    let referee: Referee | null = null;
    const r = playGame({ board: 'A', first: 'custodes', seed: game, lists: [randomRoster(one, game, { points: 2000 }), randomRoster(two, game + 500000, { points: 2000 })] }, {
      brain: () => ({ experts: { shooting: watching } }),
      onSend: (_seat, action, before, now, ok) => { referee ??= new Referee(before); if (ok) referee.saw(action, now.state); },
    });
    t.diagnostic(`${count.listed} listed and ${count.random} random plans, ${overwatch.windows} overwatch windows with ${overwatch.plans} moves, ${count.refused} refused`);
    assert.equal(count.refused, 0, why.slice(0, 8).join('\n'));
    assert.ok(count.listed > 50 && count.random > 20);
    assert.ok(r.ended, `stopped in round ${r.round}`);
    assert.deepEqual((referee as unknown as Referee).breaches, []);
    for (const seat of [1, 2] as const) assert.deepEqual(r.stats[seat].refused, []);
    assert.ok(shootingExpert.name === 'shooting', 'today\'s expert is as it was');
  });
}
