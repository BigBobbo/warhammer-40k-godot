// The setup expert: secret choices, deployment and Scout moves. It plans the whole army's layout,
// commits one unit, sees what the opponent does, and plans again.
import { Phase } from '@w40k/engine/state';

import { dist, inPolygon, PX, pointToPolygon } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';

import { bodyGap } from '../facts/threat.ts';
import { centre, clustered, dropped, has, isAircraft, isBig, onTable, placed, shifted, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import type { Layout, MoveSpot } from '../placement/index.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';
import type { Table } from '../facts/table.ts';
import type { MoveModel } from '../models/movement.ts';
import { setupGuides } from './setup-guides.ts';
import { best, groupPositions, marching, mine, step } from './shared.ts';
import type { Doing } from './shared.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'setup';

export interface SetupOptions {
  /** The trained model: it scores every unit at every place of its list and the best few go on (.llm/new-ai-phase-models.md). Without it the hand-written layouts do. */
  readonly model?: MoveModel;
  /** Also lists places that are often worth a look (setup-guides.ts). They are scored like all the others. */
  readonly guides?: boolean;
  /** How many of the best go to the judge. */
  readonly keep?: number;
}

export function createSetupExpert(o: SetupOptions = {}): Expert {
  return {
    name: o.model ? `${NAME} (${o.model.name})` : NAME,
    suggest(look) {
      switch (look.world.phase) {
        case Phase.FORMATIONS: return formations(look);
        case Phase.DEPLOYMENT: return o.model ? scored(look, o.model, o) : deployment(look);
        case Phase.SCOUT: return scouts(look);
        default: return simple(look);
      }
    },
  };
}

export const setupExpert: Expert = createSetupExpert();

/** Roll-offs and phases with nothing to weigh up. */
function simple(look: Look): Option[] {
  return look.offers.map((a) => {
    // deploying second shows more of the enemy's plan
    const good = a.type === 'CHOOSE_DEPLOYMENT' ? (a.choice === 'second' ? 0.01 : 0) : String(a.type).startsWith('END_') ? -0.01 : 0;
    return step(look, NAME, String(a.type), [{ ...a, player: look.seat }], look.world, good);
  });
}

// ── secret choices (A2: they vary) ──────────────────────────────────────

const unitOf = (look: Look, id: string): Dict => (look.rules.state.units as Dict)[id] as Dict;

function formations(look: Look): Option[] {
  const { offers, seat, random } = look;
  const vary = (): number => random() * 0.3;
  const out: Option[] = [];
  const say = (label: string, a: Dict, worth: number): void => { out.push(step(look, NAME, label, [clean(a)], look.world, worth / 100)); };
  const body = (id: string): Body | undefined => look.world.bodies.get(id);
  const f = (look.rules.state.phase_state as Dict)?.formations?.player_formations?.[String(seat)] as Dict | undefined;
  const riding = (f?.transport_embarkations ?? {}) as Dict;
  const reserved = new Set(((f?.reserves ?? []) as Dict[]).map((r) => String(r.unit_id)));
  const total = mine(look).reduce((a, b) => a + b.stats.points, 0);
  const held = mine(look).filter((b) => reserved.has(b.id)).reduce((a, b) => a + b.stats.points, 0);
  // a character joins the unit that makes most of it (fights best beside it), nearly always
  const joins = offers.filter((a) => a.type === 'DECLARE_LEADER_ATTACHMENT' && look.rules.refusal({ ...clean(a), player: seat }) === null);
  if (joins.length > 0) for (const a of joins) say('join', a, 10 + (body(String(a.bodyguard_id))?.stats.points ?? 0) / 100 + vary());
  // one CHARACTER is the Warlord; some have to be (Supreme Commander), and then the game offers only that one
  const warlord = offers.filter((a) => a.type === 'DESIGNATE_WARLORD');
  const confirm = offers.find((a) => a.type === 'CONFIRM_FORMATIONS');
  if (warlord.length > 0 && confirm && /warlord/i.test(look.rules.refusal({ ...clean(confirm), player: seat }) ?? '')) for (const a of warlord) say('Warlord', a, 5 + vary()); // not everyone may be (Anathema Psykana): another one the next time
  for (const a of offers) {
    if (a.type === 'DECLARE_RESERVES') {
      const b = body(String(a.unit_id));
      if (!b) continue;
      if (isAircraft(b)) { if (a.reserve_type === 'strategic_reserves') say('aircraft wait in reserve (23.02)', a, 9); continue; }
      if (a.reserve_type !== 'deep_strike' || (held + b.stats.points) / total > 0.4) continue;
      say('deep strike', a, 0.75 - 1 + 0.9 * coin(look, b.id) );
    } else if (a.type === 'DECLARE_TRANSPORT_EMBARKATION' && ((riding[String(a.transport_id)] ?? []) as unknown[]).length === 0) {
      // slow fighters ride
      const room = Number(a.remaining_capacity ?? unitOf(look, String(a.transport_id)).transport_data?.capacity ?? 0);
      const taken = new Set([...Object.values(riding).flat().map(String), ...reserved]);
      for (const b of mine(look)) {
        if (taken.has(b.id) || isBig(b) || isAircraft(b) || !has(b, 'INFANTRY') || b.stats.move > 6 || b.stats.melee.length === 0) continue;
        const size = b.models.length * (has(b, 'MEGA ARMOUR') || has(b, 'TERMINATOR') ? 2 : 1);
        if (size > room || look.rules.refusal({ ...clean(a), unit_ids: [b.id], player: seat }) !== null) continue;
        say(`ride ${b.name}`, { ...a, unit_ids: [b.id] }, 3 + b.stats.points / 200 + vary());
      }
    // 23.01: AIRCRAFT start in reserve, there is no other choice
    } else if ((a.type === 'CONFIRM_FORMATIONS' || a.type === 'END_FORMATIONS') && !offers.some((x) => { const b = x.type === 'DECLARE_RESERVES' ? body(String(x.unit_id)) : undefined; return b !== undefined && isAircraft(b); })) say('ready', a, 0);
  }
  return out;
}

/** The same unit gets the same answer until the choice is made: a coin per unit and game. */
const coins = new WeakMap<object, Map<string, number>>();
function coin(look: Look, id: string): number {
  let m = coins.get(look.world.table);
  if (!m) coins.set(look.world.table, (m = new Map()));
  let v = m.get(id);
  if (v === undefined) m.set(id, (v = look.random()));
  return v;
}

function clean(a: Dict): Dict {
  const { description: _d, declared_unit_ids: _u, remaining_capacity: _r, ...rest } = a;
  return rest;
}

// ── deployment: a layout for everyone, one unit at a time ───────────────

type Job = 'home' | 'front' | 'cover' | 'watch';

/** The units still to go down, the order they go in, and where each could stand. */
interface Waiting { readonly units: Body[]; readonly zone: readonly Pt[]; readonly spots: Map<string, Pt[]>; readonly telling: Body[] }

function waiting(look: Look): Waiting | null {
  const { offers, seat } = look;
  const units = offers.filter((a) => a.type === 'DEPLOY_UNIT').map((a) => look.world.bodies.get(String(a.unit_id))).filter((b): b is Body => b !== undefined);
  if (units.length === 0) return null;
  const zone = look.world.table.zones[seat];
  const spots = new Map<string, Pt[]>();
  for (const b of units) spots.set(b.id, look.place.setupSpots(b, { zone }, 2));
  // the least telling units go down first, the ones that matter most last. A model that needs a lot of room, or has few places
  // left to stand, does not wait until the small ones have taken it
  const least = Math.min(...units.map((b) => spots.get(b.id)!.length));
  const tight = units.reduce((n, b) => n + size(b) ** 2, 0) * Math.PI > 0.3 * area(zone) || least < 40;
  // room for the first of several big models is not room for all of them
  if (tight) for (const b of units) if (b.models.length > 1 && bulky(b)) spots.set(b.id, spots.get(b.id)!.filter((p) => look.place.setup(b, p, { zone }) !== null));
  const wide = (b: Body): boolean => tight && (b.models[0].base.r > 1.4 * PX || spots.get(b.id)!.length < 40);
  // the ground its bases cover: two big ones are harder to fit than one that is a little bigger
  const room = (b: Body): number => b.models.length * b.models[0].base.r ** 2;
  const telling = [...units].sort((a, b) => Number(wide(b)) - Number(wide(a)) || (wide(a) ? room(b) - room(a) : a.stats.points - b.stats.points));
  return { units, zone, spots, telling };
}

function deployment(look: Look): Option[] {
  const { seat } = look;
  const wait = waiting(look);
  if (!wait) return simple(look);
  const { units, zone, spots, telling } = wait;
  const plans = layouts(look, telling, spots);
  // … unless the zone is getting full: then the biggest go down while there is room
  if (!plans.some((p) => p.left === 0)) plans.push(...layouts(look, [...units].sort((a, b) => b.models[0].base.r - a.models[0].base.r || size(b) - size(a)), spots));
  const fit = roomy(look, plans, units, zone);
  fit.sort((a, b) => b.value - a.value);
  const anywhere = squeeze(look, units, zone);
  const safe = keepsRoom(look, units, zone, plans.some((p) => p.stuck > 0));
  return [...fit.slice(0, 6 * look.wide).map((p): Option => ({
    by: NAME, label: `deploy ${p.first.name}`, actions: [], outcomes: [{ p: 1, world: p.world, bonus: p.value - look.judge.winChance(p.world, seat) }],
    finish: () => {
      const at = look.place.setup(p.first, p.at, { zone });
      if (!at || !safe.after(p.first, at)) return null;
      return { by: NAME, label: `deploy ${p.first.name}`, actions: [putDown(look, p.first, at)], outcomes: [{ p: 1, world: p.world, bonus: p.value - look.judge.winChance(p.world, seat) }] };
    },
  })), ...safe.way, ...anywhere];
}

// ── deployment with a trained model: one unit at one place, one score ───

/** One unit at one place, with the unit as it would stand (roughly: the exact places come with `option`). */
export interface DeployIdea {
  readonly unit: Body;
  readonly at: Body;
  readonly guide?: string;
  /** What today's hand-written layouts make of it: the rest of the army is filled in round it. */
  worth(): { value: number; world: World; /** Bulky units the best of them has no room for. */ stuck: number };
  /** Works out where the models really stand and what is sent; null when it does not fit after all, or not in a way that is `fine`. */
  option(fine?: (b: Body, at: Layout) => boolean): Option | null;
}

/** Every unit still to go down at every place of the grid, the guides when asked for, and whatever `more` adds. */
export function deployIdeas(look: Look, withGuides: boolean, more: (b: Body, zone: readonly Pt[]) => { at: Pt; guide: string }[] = () => []): DeployIdea[] {
  const wait = waiting(look);
  if (!wait) return [];
  const { zone, spots, telling } = wait;
  const seat = look.seat;
  const help = withGuides ? setupGuides(look, zone) : null;
  return telling.flatMap((b) => [...spots.get(b.id)!.map((at): { at: Pt; guide?: string } => ({ at })), ...(help ? help(b, spots.get(b.id)!) : []), ...more(b, zone)].map(({ at, guide }): DeployIdea => {
    const rough = clustered(b, at);
    const rest = telling.filter((x) => x !== b);
    const worth = (): { value: number; world: World; stuck: number } => {
      let top = { value: -Infinity, world: withBodies(look.world, [[b.id, rough]]), stuck: Infinity };
      for (let k = 0; k < FILLS; k++) {
        const plan = layout(look, [b, ...rest], spots, k, at);
        if (!plan) continue;
        const value = look.judge.winChance(plan.world, seat) + plan.sense - plan.left * 0.05;
        if (plan.stuck < top.stuck || (plan.stuck === top.stuck && value > top.value)) top = { value, world: plan.world, stuck: plan.stuck };
      }
      return top;
    };
    return { unit: b, at: rough, ...(guide ? { guide } : {}), worth, option: (fine = () => true) => {
      const put = look.place.setup(b, at, { zone });
      if (!put || !fine(b, put)) return null;
      return step(look, NAME, `deploy ${b.name}`, [putDown(look, b, put)], withBodies(look.world, [[b.id, placed(b, put.spots)]]));
    } };
  }));
}
/** How many ways the rest of the army is filled in round an idea. */
const FILLS = 4;

/** The model scores the whole list; the best few that are not nearly the same go to the judge, with the rest of the army filled in. */
function scored(look: Look, model: MoveModel, o: SetupOptions): Option[] {
  const score = model.scorer(look.world);
  if (!score) return deployment(look);
  const ideas = deployIdeas(look, o.guides ?? false);
  // nothing on the rough grid: today's layouts, which look closer (a bare offer has no positions and nobody can send it)
  if (ideas.length === 0) return deployment(look);
  const list = ideas.map((i) => ({ i, v: score(i.unit, i.at, 'ARRIVE', false, STANDS) })).sort((a, b) => b.v - a.v);
  const top: DeployIdea[] = [];
  for (const { i } of list) {
    if (top.length >= (o.keep ?? 6) * look.wide) break;
    if (top.every((x) => x.unit !== i.unit || dist(centre(x.at), centre(i.at)) > 3 * PX)) top.push(i);
  }
  const { units, zone } = waiting(look)!;
  const tried = top.map((i) => ({ i, ...i.worth() }));
  const least = Math.min(...tried.map((x) => x.stuck));
  // no room left for a bulky unit that way: today's layouts, which pack the zone then
  if (least > 0) return deployment(look);
  remember(look, tried.filter((x) => x.stuck === 0).map((x) => x.world));
  const safe = keepsRoom(look, units, zone, tried.some((x) => x.stuck > 0));
  return [...tried.filter((x) => x.stuck === least).map(({ i, value, world }): Option => {
    const outcomes = [{ p: 1, world, bonus: value - look.judge.winChance(world, look.seat) }];
    return { by: NAME, label: `deploy ${i.unit.name}`, actions: [], outcomes, finish: () => { const x = i.option(safe.after); return x && { ...x, outcomes }; } };
  }), ...safe.way, ...squeeze(look, units, zone)];
}
/** What a unit that has just been set up may still do: everything, its turn is yet to come. */
export const STANDS: Doing = { guns: 'all', charge: true };

function putDown(look: Look, b: Body, at: Layout): Dict {
  const pos = groupPositions(look, b, at);
  const action: Dict = { type: 'DEPLOY_UNIT', unit_id: b.id, model_positions: pos[b.id].positions, model_rotations: pos[b.id].rotations, player: look.seat };
  const joined = b.parts.filter((x) => x !== b.id);
  if (joined.length > 0) {
    action.character_model_positions = Object.fromEntries(joined.map((j) => [j, pos[j].positions]));
    action.character_model_rotations = Object.fromEntries(joined.map((j) => [j, pos[j].rotations]));
  }
  return action;
}

/** When the plans leave no room: any place a unit really fits, the hardest to place first. */
function squeeze(look: Look, units: readonly Body[], zone: readonly Pt[]): Option[] {
  return [...units].sort((a, b) => size(b) - size(a)).map((b, i) => {
    const option = (actions: Dict[], world: World): Option => ({ by: NAME, label: `deploy ${b.name} where it fits`, actions, outcomes: [{ p: 1, world, bonus: -1 - i / 100 }] });
    return { ...option([], look.world), finish: () => {
      // a big base may fit in only a few places: look closer before giving up
      for (const spacing of [1, 0.5, 0.25]) for (const p of look.place.setupSpots(b, { zone }, spacing)) {
        const at = look.place.setup(b, p, { zone });
        if (at) return option([putDown(look, b, at)], withBodies(look.world, [[b.id, placed(b, at.spots)]]));
      }
      return null;
    } };
  });
}

interface Plan { readonly world: World; readonly first: Body; readonly at: Pt; readonly value: number; /** Units it found no room for. */ readonly left: number; /** How many of those are bulky: if they don't fit roughly, they don't fit. */ readonly stuck: number }

/** One model, or big ones: they can't be squeezed in between the others. */
const bulky = (b: Body): boolean => b.models.length === 1 || b.models[0].base.r > 1.4 * PX;

/** Only the plans with room for every bulky unit: the rules know no way out for a unit that can't be set up. If there is none, one that packs the zone. */
function roomy(look: Look, plans: readonly Plan[], units: readonly Body[], zone: readonly Pt[]): Plan[] {
  const fit = plans.filter((p) => p.stuck === 0);
  if (fit.length > 0) { remember(look, fit.map((p) => p.world)); return fit; }
  const tight = packed(look, units, zone);
  if (tight.stuck + tight.left === 0) remember(look, [tight.world]);
  const least = Math.min(tight.stuck, ...plans.map((p) => p.stuck));
  return tight.stuck === least ? [tight] : plans.filter((p) => p.stuck === least);
}

/**
 * The plans see every unit as a circle. Once one of them has run out of room (`crowded`) that is not good enough: `after` says whether, with the real bases
 * and this unit really standing there, everybody else can still be set up; `way` is the unit that goes down first in a plan that does fit everybody. Where
 * there is no such plan any more, nothing is held back.
 */
function keepsRoom(look: Look, units: readonly Body[], zone: readonly Pt[], crowded: boolean): { after(b: Body, at: Layout): boolean; readonly way: Option[] } {
  const plan = crowded ? packed(look, units, zone) : null;
  if (!plan || plan.stuck + plan.left > 0) return { after: () => true, way: [] };
  remember(look, [plan.world]);
  return {
    after: (b, at) => {
      const rest = units.filter((x) => x !== b);
      const then = rest.length === 0 ? null : packed({ ...look, world: withBodies(look.world, [[b.id, placed(b, at.spots)]]) }, rest, zone, 6);
      return !then || then.stuck + then.left === 0;
    },
    way: [{ by: NAME, label: `deploy ${plan.first.name} so that all fit`, actions: [], outcomes: [{ p: 1, world: plan.world, bonus: -0.5 }], finish: () => {
      const at = look.place.setup(plan.first, plan.at, { zone });
      return at && { by: NAME, label: `deploy ${plan.first.name} so that all fit`, actions: [putDown(look, plan.first, at)], outcomes: [{ p: 1, world: plan.world, bonus: -0.5 }] };
    } }],
  };
}

/** The last plans that had room for everybody, newest first: when the dice give no such plan the next time, the rest still goes where it was going to. */
const fitted = new WeakMap<Table, Partial<Record<Seat, readonly World[]>>>();
function remember(look: Look, plans: readonly World[]): void {
  const { table } = look.world;
  const all = fitted.get(table) ?? {};
  all[look.seat] = [...plans.slice(0, 2), ...(all[look.seat] ?? [])].slice(0, 6);
  fitted.set(table, all);
}

/** Sets everybody up with their real bases, the biggest first, as near as they can to where an earlier plan had them, or else packed from a corner or
 *  an edge: not a good deployment, but one that leaves room for everybody. Stops at the first that does. */
function packed(look: Look, units: readonly Body[], zone: readonly Pt[], ways = Infinity): Plan {
  const order = [...units].sort((a, b) => Number(bulky(b)) - Number(bulky(a)) || b.models[0].base.r - a.models[0].base.r || size(b) - size(a));
  const [xs, ys] = [zone.map((p) => p.x), zone.map((p) => p.y)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const from: ((p: Pt, b: Body) => number)[] = [
    ...(fitted.get(look.world.table)?.[look.seat] ?? []).map((w) => (p: Pt, b: Body) => { const then = w.bodies.get(b.id); return then && onTable(then) ? dist(p, then.models[0].base) : 0; }),
    ...[x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [(p: Pt) => Math.abs(p.x - x) + Math.abs(p.y - y) * 0.01, (p: Pt) => Math.abs(p.y - y) + Math.abs(p.x - x) * 0.01])), ...zone.map((c) => (p: Pt) => dist(p, c)),
  ];
  let top: Plan | null = null;
  for (const far of from.slice(0, ways)) {
    let world = look.world;
    let first: { b: Body; at: Pt } | null = null;
    let [left, stuck] = [0, 0];
    for (const b of order) {
      const place = look.place.inWorld(world);
      const at = place.setupSpots(b, { zone }, 1).map((p) => ({ p, d: far(p, b) })).sort((p, q) => p.d - q.d).slice(0, 40).reduce<Layout | null>((got, { p }) => got ?? place.setup(b, p, { zone }), null);
      if (!at) { left++; if (bulky(b)) stuck++; continue; }
      world = withBodies(world, [[b.id, placed(b, at.spots)]]);
      first ??= { b, at: at.spots[0] };
    }
    if (first && (!top || stuck < top.stuck || (stuck === top.stuck && left < top.left))) top = { world, first: first.b, at: first.at, value: look.judge.winChance(world, look.seat) - left * 0.05, left, stuck };
    if (top && top.left === 0) break;
  }
  return top ?? { world: look.world, first: order[0], at: zone[0], value: -1, left: order.length, stuck: order.length };
}

function layouts(look: Look, order: readonly Body[], spots: ReadonlyMap<string, Pt[]>): Plan[] {
  const out: Plan[] = [];
  for (let k = 0; k < 14 * look.wide; k++) {
    const plan = layout(look, order, spots, k);
    if (plan) out.push({ ...plan, value: look.judge.winChance(plan.world, look.seat) + plan.sense - plan.left * 0.05 });
  }
  return out;
}

function layout(look: Look, order: readonly Body[], spots: ReadonlyMap<string, Pt[]>, k: number, given?: Pt): { world: World; first: Body; at: Pt; sense: number; left: number; stuck: number } | null {
  const { world, seat, random } = look;
  const { table } = world;
  const foeZone = table.zones[other(seat)];
  const watchers = lookouts(foeZone);
  const taken = [...world.bodies.values()].filter((b) => b.owner === seat && onTable(b)).map((b) => ({ at: centre(b), r: size(b) }));
  const placedNow: [string, Body][] = [];
  let first: { b: Body; at: Pt } | null = null;
  let sense = 0;
  let stuck = 0;
  const homeHeld = [...world.bodies.values()].some((b) => b.owner === seat && onTable(b) && table.objectives.some((o) => o.home === seat && b.models.some((m) => table.toObjective(m.base, o) <= 0)));
  let home = homeHeld;
  const jitter = k === 0 ? 0 : 0.6;
  for (const b of order) {
    const job: Job = !home && b.oc > 0 && !isBig(b) ? 'home' : b.stats.melee.length > 0 && brawlScore(b) > gunScore(b) ? (isBig(b) ? 'front' : 'cover') : random() < 0.5 ? 'watch' : 'cover';
    let top: Pt | null = null;
    let high = -Infinity;
    const r = size(b);
    const fixed = given !== undefined && !first; // whether it really fits there is worked out with its models
    const open: readonly Pt[] = fixed ? [given] : spots.get(b.id) ?? [];
    for (const at of open) {
      if (!fixed && taken.some((t) => dist(t.at, at) < t.r + r)) continue;
      const s = suits(look, b, at, job, watchers, foeZone) + random() * jitter;
      if (s > high) { high = s; top = at; }
    }
    if (!top) { if (bulky(b)) stuck++; continue; }
    if (job === 'home') home = true;
    sense += high;
    taken.push({ at: top, r });
    placedNow.push([b.id, dropped(b, top)]);
    first ??= { b, at: top };
  }
  return first && { world: withBodies(world, placedNow), first: first.b, at: first.at, sense: (sense / order.length) * 0.01, left: order.length - placedNow.length, stuck };
}

const area = (zone: readonly Pt[]): number => Math.abs(zone.reduce((n, p, i) => { const q = zone[(i + 1) % zone.length]; return n + p.x * q.y - q.x * p.y; }, 0)) / 2;
const size = (b: Body): number => (b.models.length === 1 ? b.models[0].base.r + 0.4 * PX : Math.sqrt(b.models.length) * (b.models[0].base.r + 8) * 1.15);
const gunScore = (b: Body): number => b.stats.ranged.reduce((s, c) => s + c.models.length * c.weapon.s * (c.weapon.range > 18 ? 1 : 0.4), 0);
const brawlScore = (b: Body): number => b.stats.melee.reduce((s, c) => Math.max(s, c.models.length * c.weapon.s), 0) * 1.6;
const lookouts = (zone: readonly Pt[]): Pt[] => {
  const xs = zone.map((p) => p.x);
  const ys = zone.map((p) => p.y);
  const out: Pt[] = [];
  for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) {
    const p = { x: Math.min(...xs) + ((Math.max(...xs) - Math.min(...xs)) * i) / 6, y: Math.min(...ys) + ((Math.max(...ys) - Math.min(...ys)) * j) / 6 };
    if (inPolygon(p, zone)) out.push(p);
  }
  return out;
};

/** How well a place suits a job, roughly −3…3. */
function suits(look: Look, b: Body, at: Pt, job: Job, watchers: readonly Pt[], foeZone: readonly Pt[]): number {
  const { table } = look.world;
  const seen = watchers.filter((w) => table.sees(w, at)).length / Math.max(1, watchers.length);
  const forward = -pointToPolygon(at, foeZone) / (24 * PX);
  const goals = table.objectives.filter((o) => o.home === 0);
  const toGoal = Math.min(...goals.map((o) => dist(at, o.at))) / (24 * PX);
  switch (job) {
    case 'home': return (table.objectives.some((o) => o.home === look.seat && table.toObjective({ ...b.models[0].base, x: at.x, y: at.y }, o) <= 0) ? 3 : 0) - seen;
    case 'front': return 1.2 * forward - 1.4 * toGoal - 1.2 * seen;
    case 'cover': return 0.8 * forward - 1.3 * toGoal - 2 * seen;
    case 'watch': return 0.4 * forward - 0.6 * toGoal - 0.8 * Math.abs(seen - 0.25) * 2;
  }
}

// ── Scout moves (24.31) ─────────────────────────────────────────────────

function scouts(look: Look): Option[] {
  const out: Option[] = [];
  const active = ((look.rules.state.phase_state as Dict)?.scout?.active_scout_moves ?? {}) as Dict;
  for (const a of look.offers) {
    const id = String(a.unit_id ?? '');
    const b = look.world.bodies.get(id);
    if (a.type === 'BEGIN_SCOUT_MOVE' && b) {
      const inches = Number(/\((\d+)"\)/.exec(String(a.description))?.[1] ?? 6);

      const spots = look.place.moveSpots(b, inches, { still: true }).filter((s) => [...look.world.bodies.values()].every((e) => e.owner === b.owner || !onTable(e) || e.models.every((m) => dist(m.base, s.at) > 9 * PX)));
      const value = (s: MoveSpot): number => look.judge.winChance(withBodies(look.world, [[id, shifted(b, s.at)]]), look.seat);
      for (const s of best(spots, value, 5 * look.wide)) {
        out.push({ by: NAME, label: `scout ${b.name}`, actions: [], outcomes: [{ p: 1, world: withBodies(look.world, [[id, shifted(b, s.at)]]) }], finish: () => {
          const at = look.place.move(b, s, inches, { still: true });
          if (!at || tooNear(look.world, placed(b, at.spots), 8.05 * PX)) return null;
          const order = marching(b, at.spots);
          if (!order) return null;
          const sets = order.map((i) => ({ type: 'SET_SCOUT_MODEL_DEST', unit_id: b.models[i].unit, model_id: b.models[i].id, destination: { x: at.spots[i].x, y: at.spots[i].y }, player: look.seat }));
          return { by: NAME, label: `scout ${b.name}`, actions: [{ type: 'BEGIN_SCOUT_MOVE', unit_id: id, player: look.seat }, ...sets, { type: 'CONFIRM_SCOUT_MOVE', unit_id: id, player: look.seat }], outcomes: [{ p: 1, world: withBodies(look.world, [[id, placed(b, at.spots)]]) }] };
        } });
      }
    } else if (a.type === 'SKIP_SCOUT_MOVE') out.push(step(look, NAME, 'no scout move', [{ type: a.type, unit_id: id, player: look.seat }], look.world, active[id] ? 0.0005 : -0.0005));
    else if (a.type === 'END_SCOUT_PHASE') out.push(step(look, NAME, 'scouts done', [{ type: a.type, player: look.seat }], look.world, -0.001));
    else if (a.type === 'CONFIRM_SCOUT_MOVE' && active[id]) out.push(step(look, NAME, 'finish scout move', [{ type: a.type, unit_id: id, player: look.seat }], look.world, 0.001));
  }
  return out;
}


const tooNear = (w: World, b: Body, px: number): boolean => [...w.bodies.values()].some((e) => e.owner !== b.owner && onTable(e) && bodyGap(b, e) <= px);
