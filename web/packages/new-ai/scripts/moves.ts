// The movement model's teacher (.llm/new-ai-phase-models.md): plays the new AI against itself, two random lists a game, and at
// some decisions takes one unit, several of its moves (the best at first sight, guides, others from the grid, random legal
// ones that are not on the list) and plays each of them out to the end of the enemy's next turn, with the same dice.
// Written down: the game, so that every position can be built again (scripts/deal-moves.ts), each move with where its models
// would stand, and what every play-out came to. Like practice games it only fits the engine it was played with.
//   node scripts/moves.ts <out folder> <first seed> <games> --judge=<judge> [--exam|--default] [--share=0.2] [--mix=3,2,2,2] [--dice=2] [--turns=2] [--danger] [--quick] [--setup|--charge [--all]] [--stop=<file>]
// `--setup`: the setup model's teacher instead: at some deployments, several units at several places (today's own choice first, guides, others
// from the grid, any legal place), each played out to the end of both players' first turns. The game itself stops when the battle begins.
// `--charge`: the charge model's teacher instead: at some of the charge decisions, one unit: declare or not; after the roll several ways to end the
// move (today's best, others of the list, any legal one) and not charging, each played out to the end of the enemy's next turn.
// `--judge`: as in scripts/match.ts; it plays the game and says what the end of a play-out is worth. `--exam`: units and an army nobody
// practises with; `--default`: the two default lists. `--mix`: how many of each: best at first sight, guides, grid, random. Staying put always comes along.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createBrain, createJudge, createLeaning, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { ExpertTeam, Host, Look, Option, Seat } from '../src/index.ts';
import type { MoveKind } from '../src/models/movement.ts';
import type { Doing } from '../src/experts/shared.ts';
import { arriveIdeas, begin, disembarkIdeas, movementExpert, moveIdeas, quickMovement, worth } from '../src/experts/movement.ts';
import type { Idea } from '../src/experts/movement.ts';
import { enemies, flag, Prices, step } from '../src/experts/shared.ts';
import { chargeExpert, CHARGING, createChargeExpert, DECLARING, landIdeas, NOT_CHARGING, reached } from '../src/experts/charge.ts';
import { deployIdeas, setupExpert, STANDS } from '../src/experts/setup.ts';
import type { DeployIdea } from '../src/experts/setup.ts';
import { tableOf } from '../src/facts/table.ts';
import { centre, isAircraft, readWorld } from '../src/facts/world.ts';
import type { Body } from '../src/facts/world.ts';
import { inPolygon, PX } from '../src/facts/geometry.ts';
import { Phase } from '@w40k/engine/state';
import { custodesSeat } from '../src/judge/features.ts';
import { keyOf } from '../src/leanings.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { judgeOf } from './match.ts';
import { codeOfNow, print, settingFor } from './practice.ts';
import { settingOf } from './selfplay.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const opt = (name: string, or = ''): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
const danger = process.argv.includes('--danger');
const before = process.argv.includes('--setup');
const charging = process.argv.includes('--charge');
/** In the game itself every unit that can declares a charge, so that more of them have to choose where to end. */
const everyone = createChargeExpert({ everyone: process.argv.includes('--all') });
const share = Number(opt('share', '0.2'));
const [nFirst = 3, nGuide = 2, nGrid = 2, nRandom = 2] = opt('mix', '3,2,2,2').split(',').map(Number);
const nDice = Number(opt('dice', '2'));
const turns = Number(opt('turns', '2'));
const read = (f: string): never => JSON.parse(readFileSync(new URL(`../weights/${f}`, import.meta.url), 'utf8')) as never;
const judge = judgeOf(opt('judge', 'hand'));
const commit = codeOfNow();
const lean = createLeaning(read('leanings-1.json'));
mkdirSync(out, { recursive: true });

/** x, y and turn of every model. */
type Spots = readonly (readonly [number, number, number])[];
/** One move: where the idea came from (and which guide), what kind it is, where the unit would stand (as listed, then exactly), what
 *  it may still do, the first impression of the rough idea, what the brain makes of the exact one, and per play-out the win chance
 *  at the end of the own turn and of the enemy's. */
export interface Tried { /** The unit, where the moves of one decision are not all of the same one. */ readonly unit?: string; readonly from: string; readonly kind: string; readonly flying: boolean; readonly can: Doing; readonly rough: Spots; readonly exact: Spots; readonly flags: Dict; readonly first: number; readonly now: number; readonly v: readonly (readonly number[])[] }
/** `step`: how many actions of the game came before it. */
export interface Decision { readonly step: number; readonly seat: Seat; readonly round: number; readonly unit: string; readonly type: string; readonly listed: number; readonly tried: readonly Tried[] }
export interface MoveGame { readonly seed: number; readonly commit: string; readonly exam: boolean; readonly standard: boolean; readonly lists: string; readonly judge: string; readonly factions: readonly string[]; readonly vp: readonly number[]; readonly actions: readonly (readonly [Seat, Dict | null, Dict])[]; readonly decisions: readonly Decision[] }

const spots = (b: Body): Spots => b.models.map((m) => [Math.round(m.base.x * 100) / 100, Math.round(m.base.y * 100) / 100, Math.round(m.base.rot * 1e4) / 1e4]);
/** What the move changes about the unit's flags. */
const changed = (b: Body, at: Body): Dict => Object.fromEntries(Object.entries(at.flags).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((b.flags as Dict)[k])));

for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
  if (opt('stop') && existsSync(opt('stop'))) break;
  const file = `${out}/p${String(seed).padStart(7, '0')}.json.gz`;
  if (existsSync(file)) continue;
  const t0 = performance.now();
  const exam = process.argv.includes('--exam');
  const standard = process.argv.includes('--default');
  const { setup, noise, factions } = standard ? { ...settingOf(seed), factions: ['default', 'default'] } : settingFor(seed, exam);
  const actions: [Seat, Dict | null, Dict][] = [];
  const room = newRoom(setup, true);
  room.start();
  const data = room.ctx.data as never;
  const decisions: Decision[] = [];
  let s = (seed % 2147483646) + 1;
  const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 5; i++) random();
  const some = <T>(list: T[], n: number): T[] => { const l = [...list]; const o: T[] = []; while (o.length < n && l.length > 0) o.push(l.splice(Math.floor(random() * l.length), 1)[0]!); return o; };

  /** What today's brain makes of an option, nudges and all. */
  const nudged = (look: Look, seat: Seat): ((o: Option) => number) => {
    const c = custodesSeat(look.world);
    const army = c === 0 ? '' : c === seat ? 'custodes' : 'orks';
    const nudge = (o: Option): [number, number] => (army === '' ? [1, 0] : [1 + lean.bonus(`${army}|${o.by}`), lean.add(keyOf(army, o.by, o.label))]);
    return (o) => o.outcomes.reduce((q, x) => q + x.p * (look.judge.winChance(x.world, seat) + (x.bonus ?? 0) * nudge(o)[0]), 0) + nudge(o)[1];
  };
  /** Checked against the rules: what would be sent, or null. */
  const sent = (look: Look, o: Option | null): Option | null => {
    if (!o || o.actions.length === 0) return null;
    const run = look.rules.rehearse(o.actions);
    return run.ok ? { ...o, actions: o.actions.slice(0, run.played) } : null;
  };
  /** Plays an option out with each of the throws: the win chance at the end of every turn. */
  const playOut = (look: Look, seat: Seat, base: number, brain: (q: Seat) => Dict): ((o: Option) => number[][]) => {
    const state = look.rules.state;
    const winning = (end: Dict): number => {
      if (end.meta.game_ended) { const [x, y] = [Number(end.players[String(seat)].vp), Number(end.players[String(3 - seat)].vp)]; return x > y ? 1 : x < y ? 0 : 0.5; }
      const seenBy = redact(end as never, seat);
      return judge.winChance(readWorld(new Rules(data, seenBy).ctx, seenBy, tableOf((seenBy as Dict).board as Dict), undefined, danger), seat);
    };
    return (o) => Array.from({ length: nDice }, (_x, d) => {
      const ends: number[] = [];
      const end = imagineTurn(state, { data, dice: base + d, turns, first: { seat, step: { actions: o.actions, by: o.by, label: o.label, chance: 0, fallback: false } as never },
        onTurnEnd: (q) => { if (ends.length < turns) ends.push(winning(q as Dict)); }, brain });
      while (ends.length < turns) ends.push(winning(end.state as Dict));
      return ends.map((x) => Math.round(x * 1e4) / 1e4);
    });
  };

  /** The same lesson for a deployment: which unit goes where. */
  const considerSetup = (look: Look, seat: Seat): void => {
    if (look.world.phase !== Phase.DEPLOYMENT) return;
    const ideas = deployIdeas(look, true, (_b, zone) => {
      // anywhere in the zone, not only on the grid
      const [xs, ys] = [zone.map((p) => p.x), zone.map((p) => p.y)];
      return Array.from({ length: 4 }, () => ({ at: { x: Math.min(...xs) + random() * (Math.max(...xs) - Math.min(...xs)), y: Math.min(...ys) + random() * (Math.max(...ys) - Math.min(...ys)) }, guide: 'random' })).filter((p) => inPolygon(p.at, zone));
    });
    if (ideas.length < 8) return;
    const chance = nudged(look, seat);
    const chosen: { from: string; unit: Body; rough: Spots; exact: Spots; option: Option; now: number; first: number }[] = [];
    const seen = new Set<string>();
    const keep = (from: string, unit: Body, option: Option | null, now: number, first: number, rough?: Body): boolean => {
      const o = sent(look, option);
      if (!o) return false;
      const a = o.actions[0]!;
      const joined = { [unit.id]: [a.model_positions, a.model_rotations], ...Object.fromEntries(Object.keys((a.character_model_positions ?? {}) as Dict).map((k) => [k, [a.character_model_positions[k], a.character_model_rotations[k]]])) } as Dict;
      const exact: Spots = unit.models.map((m) => { const [p, r] = joined[m.unit] as [Dict[], number[]]; return [Math.round(p[m.index]!.x * 100) / 100, Math.round(p[m.index]!.y * 100) / 100, Math.round(r[m.index]! * 1e4) / 1e4]; });
      const key = `${unit.id} ${Math.round(exact[0]![0] / 20)},${Math.round(exact[0]![1] / 20)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      chosen.push({ from, unit, rough: rough ? spots(rough) : exact, exact, option: o, now, first });
      return true;
    };
    // what today's expert would do: its own options, ranked the way the brain ranks them
    let got = 0;
    for (const { o, v } of setupExpert.suggest(look).map((x) => ({ o: x, v: chance(x) })).sort((x, y) => y.v - x.v)) {
      if (got >= nFirst || v < -0.5) break; // (below that: "where it fits", for a zone that is too full)
      const x = o.finish ? o.finish() : o;
      const unit = x && look.world.bodies.get(String(x.actions[0]?.unit_id));
      if (x && unit && keep('first', unit, x, v, v)) got++;
    }
    const take = (list: readonly DeployIdea[], n: number, name: string): void => {
      let k = 0;
      for (const i of some([...list], n * 6)) {
        if (k >= n) break;
        const w = i.worth();
        if (keep(i.guide && i.guide !== 'random' ? `guide: ${i.guide}` : name, i.unit, i.option(), w.value, w.value, i.at)) k++;
      }
    };
    take(ideas.filter((i) => i.guide && i.guide !== 'random'), nGuide, 'guide');
    take(ideas.filter((i) => !i.guide), nGrid, 'grid');
    take(ideas.filter((i) => i.guide === 'random'), nRandom, 'random');
    if (chosen.length < 3) return;
    const play = playOut(look, seat, Math.floor(random() * 1e9), () => ({ judge: createJudge(), lean, danger, experts: { movement: quickMovement() } }));
    const r5 = (x: number): number => Math.round(x * 1e5) / 1e5;
    const tried = chosen.map((c): Tried => ({ unit: c.unit.id, from: c.from, kind: 'ARRIVE', flying: false, can: STANDS, rough: c.rough, exact: c.exact, flags: {}, first: r5(c.first), now: r5(c.now), v: play(c.option) }));
    decisions.push({ step: actions.length, seat, round: 0, unit: chosen[0]!.unit.id, type: 'DEPLOY_UNIT', listed: ideas.length, tried });
  };

  /** The same lesson for the Charge phase. Before the roll a unit has two answers; after it every way to end the move, and staying where it is. */
  const considerCharge = (look: Look, seat: Seat, done: Set<string>): void => {
    const landing = look.offers.find((a) => a.type === 'APPLY_CHARGE_MOVE');
    const open = [...new Set(look.offers.filter((a) => a.type === 'DECLARE_CHARGE').map((a) => String(a.actor_unit_id)))].filter((id) => !done.has(id));
    const id = landing ? String(landing.actor_unit_id) : some(open, 1)[0];
    const b = id === undefined ? undefined : look.world.bodies.get(id);
    if (!b || isAircraft(b) || (!landing && look.offers.some((a) => a.type === 'CHARGE_ROLL' || a.type === 'COMPLETE_UNIT_CHARGE'))) return;
    if (!landing) { done.add(b.id); if (random() >= share) return; }
    const odds = look.judge.winChance(look.world, seat);
    if (odds < 0.04 || odds > 0.96) return;
    const chance = nudged(look, seat);
    const own = chargeExpert.suggest(look);
    const chosen: { from: string; at: Body; can: typeof DECLARING | typeof CHARGING | typeof NOT_CHARGING; now: number; option: Option }[] = [];
    const seen = new Set<string>();
    const take = (from: string, at: Body, can: (typeof chosen)[number]['can'], option: Option | null, now: number): boolean => {
      const key = at.models.map((m) => `${Math.round(m.base.x / 20)},${Math.round(m.base.y / 20)}`).sort().join(' ') + can.kind;
      const o = seen.has(key) ? null : sent(look, option);
      if (!o) return false;
      seen.add(key);
      chosen.push({ from, at, can, now, option: o });
      return true;
    };
    const skip = step(look, 'charge', `${b.name} does not charge`, [{ type: 'SKIP_CHARGE', actor_unit_id: b.id, player: seat }]);
    let listed = 2;
    if (landing) {
      const no = own.find((x) => x.actions[0]?.type === 'SKIP_CHARGE');
      take('stay', b, NOT_CHARGING, skip, no ? chance(no) : odds);
      const [ids, inches] = [reached(landing), Number(landing.rolled_distance)];
      const list = landIdeas(look, b, ids, inches).map((i) => ({ ...i, v: chance(i.option) })).sort((x, y) => y.v - x.v);
      listed = list.length + 1;
      // what today's expert would do: out of its own list, which is a part of this one
      const today = own.filter((x) => x.actions[0]?.type === 'APPLY_CHARGE_MOVE').map((x) => ({ o: x, v: chance(x) })).sort((x, y) => y.v - x.v);
      let got = 0;
      for (const { o, v } of today) { if (got >= nFirst) break; if (take('first', (o as unknown as { at: Body }).at, CHARGING, o, v)) got++; }
      const add = (l: readonly (typeof list)[number][], n: number, from: string): void => { let k = 0; for (const i of l) { if (k >= n) break; if (take(from, i.at, CHARGING, i.option, -1)) k++; } };
      add(some(list, list.length), nGrid, 'grid');
      if (nRandom > 0) add(some(landIdeas(look, b, ids, inches, { count: nRandom * 2, random }).map((i) => ({ ...i, v: -1 })), 999), nRandom, 'random');
    } else {
      const ask = own.find((x) => x.actions[0]?.type === 'DECLARE_CHARGE' && x.actions[0].actor_unit_id === b.id);
      const end = own.find((x) => x.actions[0]?.type === 'END_CHARGE');
      take('stay', b, NOT_CHARGING, skip, end ? chance(end) : odds);
      const targets = look.offers.filter((a) => a.type === 'DECLARE_CHARGE' && a.actor_unit_id === b.id).flatMap((a) => (a.payload?.target_unit_ids ?? []) as string[]);
      take('first', b, DECLARING, step(look, 'charge', `${b.name} declares a charge`, [{ type: 'DECLARE_CHARGE', actor_unit_id: b.id, payload: { target_unit_ids: targets }, player: seat }]), ask ? chance(ask) : -1);
    }
    if (chosen.length < 2) return;
    const play = playOut(look, seat, Math.floor(random() * 1e9), () => ({ judge: createJudge(), lean, danger, experts: { movement: quickMovement() } }));
    const tried = chosen.map((c): Tried => ({ from: c.from, kind: c.can.kind, flying: false, can: c.can.can, rough: spots(c.at), exact: spots(c.at), flags: changed(b, c.at), first: -1, now: Math.round(c.now * 1e5) / 1e5, v: play(c.option) }));
    decisions.push({ step: actions.length, seat, round: look.world.round, unit: b.id, type: landing ? 'APPLY_CHARGE_MOVE' : 'DECLARE_CHARGE', listed, tried });
  };

  const consider = (look: Look, seat: Seat): void => {
    // a battle that is as good as over teaches nothing
    const odds = look.judge.winChance(look.world, seat);
    if (odds < 0.04 || odds > 0.96) return;
    const prices = new Prices(look);
    const foes = enemies(look);
    const active = Object.entries((((look.rules.state as Dict).phase_state as Dict)?.movement?.active_moves ?? {}) as Dict).find(([, m]) => !m.completed);
    let b: Body | undefined;
    let ideas: Idea[] = [];
    let valueOf = (i: Idea): number => worth(look, prices, foes, b!, i.at, i.can);
    let stay: { at: Body; actions: Dict[] } | null = null;
    let type = '';
    /** Straight to any point it can get to, close together or spread out. */
    const anywhere = (u: Body) => (cap: number): { at: { x: number; y: number }; loose: boolean; guide: string }[] => Array.from({ length: nRandom * 12 }, () => {
      const a = random() * Math.PI * 2;
      const d = Math.sqrt(random()) * cap * PX;
      const c = centre(u);
      return { at: { x: c.x + Math.cos(a) * d, y: c.y + Math.sin(a) * d }, loose: random() < 0.4, guide: 'random' };
    });
    if (active) {
      const [id, m] = active as [string, Dict];
      b = look.world.bodies.get(id);
      if (!b || flag(b, 'moved') || ((m.staged_moves ?? []) as unknown[]).length > 0 || m.mode === 'FALL_BACK') return;
      type = String(m.mode);
      ideas = moveIdeas(look, prices, foes, b, m.mode, Number(m.move_cap_inches ?? 0), null, true, [{ flying: Boolean(m.took_to_skies) }], anywhere(b));
      stay = { at: { ...b, flags: { ...b.flags, moved: true, advanced: m.mode === 'ADVANCE' } }, actions: [{ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, player: seat }] };
    } else {
      const offers = look.offers.filter((a) => ['BEGIN_NORMAL_MOVE', 'BEGIN_FALL_BACK', 'PLACE_REINFORCEMENT', 'DISEMBARK_UNIT'].includes(String(a.type)));
      const a = some(offers, 1)[0];
      if (!a) return;
      const id = String(a.actor_unit_id ?? a.unit_id ?? '');
      b = look.world.bodies.get(id);
      type = String(a.type);
      if (!b || (type.startsWith('BEGIN_') && look.rules.refusal(begin(look, type, id)) !== null)) return;
      if (type.startsWith('BEGIN_')) {
        ideas = moveIdeas(look, prices, foes, b, type === 'BEGIN_FALL_BACK' ? 'FALL_BACK' : 'NORMAL', b.stats.move, begin(look, type, id), true, undefined, anywhere(b));
        stay = { at: b, actions: [{ type: 'REMAIN_STATIONARY', actor_unit_id: id, player: seat }] };
      } else if (type === 'PLACE_REINFORCEMENT') {
        ideas = arriveIdeas(look, prices, foes, b, type, true, () => Array.from({ length: nRandom * 12 }, () => ({ x: random() * look.world.table.width, y: random() * look.world.table.height })));
      } else ({ ideas, valueOf } = disembarkIdeas(look, prices, foes, b));
    }
    if (ideas.length < 4) return;
    const chance = nudged(look, seat);
    // works out the exact places and checks them against the rules; what the brain would send
    const ready = (o: Option | null): Option | null => sent(look, o);
    const unit = b;
    const chosen: { from: string; kind: MoveKind; flying: boolean; can: Doing; first: number; rough: Spots; exact: Spots; flags: Dict; option: Option }[] = [];
    const seen = new Set<string>();
    const take = (list: readonly Idea[], n: number, name: string): void => {
      let got = 0;
      for (const i of list) {
        if (got >= n) break;
        const o = ready(i.option().finish!());
        const at = o?.outcomes[0]!.world.bodies.get(b!.id);
        if (!o || !at) continue;
        const key = at.models.map((m) => `${Math.round(m.base.x / 20)},${Math.round(m.base.y / 20)}`).sort().join(' ') + i.kind;
        if (seen.has(key)) continue;
        seen.add(key);
        got++;
        chosen.push({ from: i.guide && i.guide !== 'random' ? `guide: ${i.guide}` : name, kind: i.kind, flying: i.flying, can: i.can, first: valueOf(i), rough: spots(i.at), exact: spots(at), flags: changed(unit, i.at), option: o });
      }
    };
    const grid = ideas.filter((i) => !i.guide);
    if (stay) {
      const o = ready(step(look, 'movement', `${b.name} stays`, stay.actions, { ...look.world, bodies: new Map(look.world.bodies).set(b.id, stay.at) }));
      if (o) chosen.push({ from: 'stay', kind: 'STAY', flying: false, can: { guns: type === 'ADVANCE' ? 'assault' : 'all', charge: type !== 'ADVANCE' }, first: look.judge.winChance(look.world, seat), rough: spots(stay.at), exact: spots(stay.at), flags: changed(b, stay.at), option: o });
    }
    const value = new Map(grid.map((i) => [i, valueOf(i)]));
    const order = [...grid].sort((x, y) => value.get(y)! - value.get(x)!);
    // the best few that are not all the same place, as the expert does it
    const top: Idea[] = [];
    for (const i of order) { if (top.length >= nFirst * 3) break; if (top.every((o) => Math.hypot(centre(o.at).x - centre(i.at).x, centre(o.at).y - centre(i.at).y) > 1.2 * PX)) top.push(i); }
    take(top, nFirst, 'first');
    take(some(ideas.filter((i) => i.guide && i.guide !== 'random'), 20), nGuide, 'guide');
    take(some(grid, 40), nGrid, 'grid');
    take(ideas.filter((i) => i.guide === 'random'), nRandom, 'random');
    if (chosen.length < 3) return;

    const base = Math.floor(random() * 1e9);
    const units = [...new Set(look.offers.map((a) => String(a.actor_unit_id ?? a.unit_id ?? '')).filter((x) => x !== ''))];
    const play = playOut(look, seat, base, (q) => ({ judge: createJudge(), lean, danger, experts: { movement: quickMovement(q === seat ? units : undefined) } }));
    const tried = chosen.map((c): Tried => {
      const v = play(c.option);
      return { from: c.from, kind: c.kind, flying: c.flying, can: c.can, rough: c.rough, exact: c.exact, flags: c.flags, first: Math.round(c.first * 1e5) / 1e5, now: Math.round((c.from === 'stay' ? look.judge.winChance(look.world, seat) : chance(c.option)) * 1e5) / 1e5, v };
    });
    decisions.push({ step: actions.length, seat, round: look.world.round, unit: b.id, type, listed: grid.length, tried });
  };

  const seats = ([1, 2] as const).map((seat: Seat) => {
    // the game between the lessons: one unit's moves at a time instead of everyone's before every move, several times faster
    const plain = process.argv.includes('--quick') ? quickMovement() : movementExpert;
    const h = roomHost(room, seat);
    // the units that had their lesson this turn
    const done = new Set<string>();
    let lastTurn = '';
    const main = before ? setupExpert : plain;
    const teacher: ExpertTeam['movement'] = { ...main, suggest: (look) => { if (random() < share) (before ? considerSetup : consider)(look, seat); return main.suggest(look); } };
    return { ai: new NewAiSeat(createBrain({ data, seat, seed: seed * 10 + seat, judge, lean, danger, noise: noise[seat - 1], experts: before ? { setup: teacher, movement: plain } : charging ? { movement: plain, charge: { ...chargeExpert, suggest: (look) => { const t = `${look.world.round} ${look.world.turn}`; if (t !== lastTurn) { lastTurn = t; done.clear(); } considerCharge(look, seat, done); return everyone.suggest(look); } } } : { movement: teacher } })), host: { ...h, send: (x: Dict) => { actions.push([seat, null, x]); return h.send(x); }, answer: (q: { id: unknown }, x: Dict) => { actions.push([seat, { id: q.id }, x]); return h.answer(q as never, x); } } as Host };
  });
  const fighting = (): boolean => { const p = Number(room.state.meta.phase); return p >= Phase.COMMAND && p !== Phase.FIRST_TURN_ROLLOFF; };
  try { for (let n = 0; !room.state.meta.game_ended && !(before && fighting()) && n < 6000 && seats.some((x) => x.ai.act(x.host)); n++); } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 600)}`); continue; }
  if (decisions.length === 0) continue;
  const vp = Object.values(room.state.players as Dict).map((q) => Number((q as Dict).vp));
  const game: MoveGame = { seed, commit, exam, standard, lists: print(setup), judge: opt('judge', 'hand').replace(/[^:]*\//g, ''), factions, vp, actions, decisions };
  writeFileSync(`${file}.part`, gzipSync(JSON.stringify(game), { level: 9 }));
  renameSync(`${file}.part`, file);
  console.log(`${seed} ${decisions.length} decisions, ${decisions.reduce((a, d) => a + d.tried.length, 0)} moves, ${((performance.now() - t0) / 1000).toFixed(0)}s, vp ${Object.values(room.state.players as Dict).map((p) => p.vp).join('-')}`);
}
