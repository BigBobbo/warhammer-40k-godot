// The setup expert: secret choices, deployment and Scout moves. It plans the whole army's layout,
// commits one unit, sees what the opponent does, and plans again.
import { Phase } from '@w40k/engine/state';

import { dist, inPolygon, PX, pointToPolygon } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';

import { bodyGap } from '../facts/threat.ts';
import { centre, has, isAircraft, isBig, onTable, placed, shifted, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import type { Layout, MoveSpot } from '../placement/index.ts';
import { other } from '../position.ts';
import type { Dict } from '../position.ts';
import { best, groupPositions, marching, mine, step } from './shared.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'setup';

export const setupExpert: Expert = {
  name: NAME,
  suggest(look) {
    switch (look.world.phase) {
      case Phase.FORMATIONS: return formations(look);
      case Phase.DEPLOYMENT: return deployment(look);
      case Phase.SCOUT: return scouts(look);
      default: return simple(look);
    }
  },
};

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

function deployment(look: Look): Option[] {
  const { offers, seat } = look;
  const units = offers.filter((a) => a.type === 'DEPLOY_UNIT').map((a) => look.world.bodies.get(String(a.unit_id))).filter((b): b is Body => b !== undefined);
  if (units.length === 0) return simple(look);
  const zone = look.world.table.zones[seat];
  const spots = new Map<string, Pt[]>();
  for (const b of units) spots.set(b.id, look.place.setupSpots(b, { zone }, 2));
  // the least telling units go down first, the ones that matter most last. A model that needs a lot of room, or has few places
  // left to stand, does not wait until the small ones have taken it
  const least = Math.min(...units.map((b) => spots.get(b.id)!.length));
  const tight = units.reduce((n, b) => n + size(b) ** 2, 0) * Math.PI > 0.3 * area(zone) || least < 40;
  const wide = (b: Body): boolean => tight && (b.models[0].base.r > 1.4 * PX || spots.get(b.id)!.length < 40);
  // the ground its bases cover: two big ones are harder to fit than one that is a little bigger
  const room = (b: Body): number => b.models.length * b.models[0].base.r ** 2;
  const telling = [...units].sort((a, b) => Number(wide(b)) - Number(wide(a)) || (wide(a) ? room(b) - room(a) : a.stats.points - b.stats.points));
  const plans = layouts(look, telling, spots);
  // … unless the zone is getting full: then the biggest go down while there is room
  if (!plans.some((p) => p.left === 0)) plans.push(...layouts(look, [...units].sort((a, b) => b.models[0].base.r - a.models[0].base.r || size(b) - size(a)), spots));
  plans.sort((a, b) => b.value - a.value);
  const anywhere = squeeze(look, units, zone);
  return [...plans.slice(0, 6 * look.wide).map((p): Option => ({
    by: NAME, label: `deploy ${p.first.name}`, actions: [], outcomes: [{ p: 1, world: p.world, bonus: p.value - look.judge.winChance(p.world, seat) }],
    finish: () => {
      const at = look.place.setup(p.first, p.at, { zone });
      if (!at) return null;
      return { by: NAME, label: `deploy ${p.first.name}`, actions: [putDown(look, p.first, at)], outcomes: [{ p: 1, world: p.world, bonus: p.value - look.judge.winChance(p.world, seat) }] };
    },
  })), ...anywhere];
}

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
      for (const p of look.place.setupSpots(b, { zone }, 1)) {
        const at = look.place.setup(b, p, { zone });
        if (at) return option([putDown(look, b, at)], withBodies(look.world, [[b.id, placed(b, at.spots)]]));
      }
      return null;
    } };
  });
}

interface Plan { readonly world: World; readonly first: Body; readonly at: Pt; readonly value: number; /** Units it found no room for. */ readonly left: number }

function layouts(look: Look, order: readonly Body[], spots: ReadonlyMap<string, Pt[]>): Plan[] {
  const out: Plan[] = [];
  for (let k = 0; k < 14 * look.wide; k++) {
    const plan = layout(look, order, spots, k);
    if (plan) out.push({ ...plan, value: look.judge.winChance(plan.world, look.seat) + plan.sense - plan.left * 0.05 });
  }
  return out;
}

function layout(look: Look, order: readonly Body[], spots: ReadonlyMap<string, Pt[]>, k: number): { world: World; first: Body; at: Pt; sense: number; left: number } | null {
  const { world, seat, random } = look;
  const { table } = world;
  const foeZone = table.zones[other(seat)];
  const watchers = lookouts(foeZone);
  const taken = [...world.bodies.values()].filter((b) => b.owner === seat && onTable(b)).map((b) => ({ at: centre(b), r: size(b) }));
  const placedNow: [string, Body][] = [];
  let first: { b: Body; at: Pt } | null = null;
  let sense = 0;
  const homeHeld = [...world.bodies.values()].some((b) => b.owner === seat && onTable(b) && table.objectives.some((o) => o.home === seat && b.models.some((m) => table.toObjective(m.base, o) <= 0)));
  let home = homeHeld;
  const jitter = k === 0 ? 0 : 0.6;
  for (const b of order) {
    const job: Job = !home && b.oc > 0 && !isBig(b) ? 'home' : b.stats.melee.length > 0 && brawlScore(b) > gunScore(b) ? (isBig(b) ? 'front' : 'cover') : random() < 0.5 ? 'watch' : 'cover';
    let top: Pt | null = null;
    let high = -Infinity;
    const r = size(b);
    for (const at of spots.get(b.id) ?? []) {
      if (taken.some((t) => dist(t.at, at) < t.r + r)) continue;
      const s = suits(look, b, at, job, watchers, foeZone) + random() * jitter;
      if (s > high) { high = s; top = at; }
    }
    if (!top) continue;
    if (job === 'home') home = true;
    sense += high;
    taken.push({ at: top, r });
    const c = b.models.map((m) => ({ x: top.x, y: top.y, rot: m.base.rot }));
    placedNow.push([b.id, placed(b, c)]);
    first ??= { b, at: top };
  }
  return first && { world: withBodies(world, placedNow), first: first.b, at: first.at, sense: (sense / order.length) * 0.01, left: order.length - placedNow.length };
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
