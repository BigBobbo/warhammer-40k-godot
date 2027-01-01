// What units can do to each other from where they stand: distances, and the damage a unit is expected to
// deal now or next turn. Built on the calculator (attack.ts); shared by the experts and the judge.
import { addDamage, damageOf, NO_DAMAGE } from './attack.ts';
import type { Conditions, Damage, Weapon } from './attack.ts';
import { closestShot, SAFE } from './danger.ts';
import { twoD6 } from './dice.ts';
import { gap, hypot, PX } from './geometry.ts';
import { asTarget, centre, has, isAircraft, isBig } from './world.ts';
import type { Body, Carried } from './world.ts';
import { gridPoints } from './table.ts';
import type { Table } from './table.ts';

/** 03.04 engagement range. */
export const ENGAGED = 2 * PX;

const gaps = new WeakMap<Body, WeakMap<Body, number>>();
/** Closest edge-to-edge distance between two units, px. Its last digit can hang on the order of the two; the first who asks decides it for both. */
export function bodyGap(a: Body, b: Body): number {
  let m = gaps.get(a);
  if (!m) gaps.set(a, (m = new WeakMap()));
  let g = m.get(b);
  if (g === undefined) {
    g = Infinity;
    for (const { base: x } of a.models) for (const { base: y } of b.models) {
      // plainly further than the nearest so far: no root needed
      const [dx, dy, most] = [x.x - y.x, x.y - y.y, g + x.r + y.r];
      if (dx * dx + dy * dy > most * most * 1.000001) continue;
      const rough = hypot(x.x - y.x, x.y - y.y) - x.r - y.r;
      // round bases, and any that are far apart: that is the distance (see gap)
      if (rough < g) g = Math.min(g, x.round && y.round ? Math.max(0, rough) : rough > 6 * PX ? rough : gap(x, y));
    }
    m.set(b, g);
    let back = gaps.get(b);
    if (!back) gaps.set(b, (back = new WeakMap()));
    back.set(a, g);
  }
  return g;
}

export const engaged = (a: Body, b: Body): boolean => a.where === 'table' && b.where === 'table' && bodyGap(a, b) <= ENGAGED;

const alive = new WeakMap<object, ReadonlySet<string>>();
export function countOf(b: Body, c: Carried): number {
  let ids = alive.get(b.core);
  if (!ids) alive.set(b.core, (ids = new Set(b.models.map((m) => `${m.unit}|${m.id}`))));
  let k = 0;
  for (const m of c.models) if (ids.has(`${c.unit}|${m}`)) k++;
  return k;
}

interface Best { weapon: Weapon; count: number; damage: Damage; unit: string }

/** Each gun's best profile for this target at `inches`. */
export function bestVolley(a: Body, d: Body, inches: number, c: Conditions = {}, allowed: (w: Weapon) => boolean = () => true): Best[] {
  const t = asTarget(d);
  const byGun = new Map<string, Best>();
  for (const x of a.stats.ranged) {
    if (x.weapon.range < inches || !allowed(x.weapon)) continue;
    const count = countOf(a, x);
    if (count === 0) continue;
    const damage = damageOf(x.weapon, count, t, { ...c, half: inches * 2 <= x.weapon.range });
    const key = `${x.unit}|${x.weapon.gun}|${x.weapon.closeQuarters && !isBig(a)}`;
    const old = byGun.get(key);
    if (!old || damage.mean > old.damage.mean) byGun.set(key, { weapon: x.weapon, count, damage, unit: x.unit });
  }
  const all = [...byGun.values()];
  if (isBig(a)) return all;
  // 24.07: a model fires its [CLOSE-QUARTERS] weapons or its other guns, not both
  const cq = all.filter((x) => x.weapon.closeQuarters);
  const rest = all.filter((x) => !x.weapon.closeQuarters);
  const sum = (l: Best[]): number => l.reduce((s, x) => s + x.damage.mean, 0);
  return sum(cq) > sum(rest) ? cq : rest;
}

/**
 * Which guns may fire, and how: all of them; [ASSAULT] only, after an advance (10.05); [CLOSE-QUARTERS] only, at the unit it is
 * engaged with (10.06); `clumsy`: at -1 to hit, a MONSTER or VEHICLE that is engaged itself (10.06); `crowd`: the same and no
 * [BLAST], at an engaged MONSTER or VEHICLE (17.03).
 */
export type Guns = 'all' | 'assault' | 'close' | 'clumsy' | 'crowd';
const KINDS: readonly Guns[] = ['all', 'assault', 'close', 'clumsy', 'crowd'];
const ALLOWED: Partial<Record<Guns, (w: Weapon) => boolean>> = { assault: (w) => w.assault, close: (w) => w.closeQuarters && w.blast === 0, crowd: (w) => w.blast === 0 };
const volleys = new WeakMap<object, WeakMap<object, Map<number, Damage>>>();
export function volley(a: Body, d: Body, inches: number, cover: boolean, guns: Guns = 'all'): Damage {
  let m = volleys.get(a.core);
  if (!m) volleys.set(a.core, (m = new WeakMap()));
  let k = m.get(d.core);
  if (!k) m.set(d.core, (k = new Map()));
  const key = (Math.ceil(inches) * 2 + (cover ? 1 : 0)) * 8 + KINDS.indexOf(guns);
  let v = k.get(key);
  if (!v) {
    v = bestVolley(a, d, Math.ceil(inches), guns === 'clumsy' || guns === 'crowd' ? { cover, hit: -1 } : { cover }, ALLOWED[guns]).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE);
    k.set(key, v);
  }
  return v;
}

/** Each model's best melee weapon plus its [EXTRA ATTACKS] weapons (04.01, 24.11). */
export function meleeChoice(a: Body, d: Body, c: Conditions = {}): Best[] {
  const t = asTarget(d);
  const out: Best[] = [];
  const main = new Map<string, Best & { per: number }>();
  for (const x of a.stats.melee) {
    const count = countOf(a, x);
    if (count === 0) continue;
    if (x.weapon.extra) { out.push({ weapon: x.weapon, count, damage: damageOf(x.weapon, count, t, c), unit: x.unit }); continue; }
    const per = damageOf(x.weapon, 1, t, c).mean;
    for (const m of x.models) {
      const key = `${x.unit}|${m}`;
      const old = main.get(key);
      if (!old || per > old.per) main.set(key, { weapon: x.weapon, count: 1, damage: NO_DAMAGE, unit: x.unit, per });
    }
  }
  const ids = alive.get(a.core) ?? new Set(a.models.map((m) => `${m.unit}|${m.id}`));
  const grouped = new Map<string, Best>();
  for (const [key, b] of main) {
    if (!ids.has(key)) continue;
    const g = `${b.unit}|${b.weapon.id}`;
    const old = grouped.get(g);
    grouped.set(g, { weapon: b.weapon, unit: b.unit, count: (old?.count ?? 0) + 1, damage: NO_DAMAGE });
  }
  for (const g of grouped.values()) out.push({ ...g, damage: damageOf(g.weapon, g.count, t, c) });
  return out;
}

const brawls = new WeakMap<object, WeakMap<object, Damage>>();
/** The unit's whole melee attack against `d`. */
export function brawl(a: Body, d: Body): Damage {
  let m = brawls.get(a.core);
  if (!m) brawls.set(a.core, (m = new WeakMap()));
  let v = m.get(d.core);
  if (!v) m.set(d.core, (v = meleeChoice(a, d).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE)));
  return v;
}

/** On foot, for 13.08 and 13.09. */
export const small = (b: Body): boolean => has(b, 'INFANTRY') || has(b, 'BEASTS') || has(b, 'SWARM');

/** 13.09: every model in light or dense terrain, and on foot: only seen from 15". */
const hiddenCache = new WeakMap<Body, boolean>();
export function hidden(d: Body, table: Table): boolean {
  let h = hiddenCache.get(d);
  if (h === undefined) {
    h = !(d.exact && d.revealed) && small(d) && covered(d, table);
    hiddenCache.set(d, h);
  }
  return h;
}

const coverCache = new WeakMap<object, boolean>();
/** 13.08: on foot in light or dense terrain; roughly for the others: standing in dense terrain. */
export function covered(d: Body, table: Table): boolean {
  let c = coverCache.get(d.spot);
  if (c === undefined) coverCache.set(d.spot, (c = d.models.every((m) => table.inTerrain(m.base, !small(d)))));
  return c;
}

/** Whether any of a few models of `a` sees the unit `d` (a quick test on the middle and the two end models). */
export function sees(a: Body, d: Body, table: Table): boolean {
  const [pa, pd] = [eyes(a), eyes(d)];
  for (let i = 0; i < pa.length; i += 2) for (let j = 0; j < pd.length; j += 2) if (table.seesFrom(pa[i], pa[i + 1], pd[j], pd[j + 1])) return true;
  return false;
}
const points = new WeakMap<object, readonly number[]>();
const eyes = (b: Body): readonly number[] => {
  let p = points.get(b.models);
  if (!p) points.set(b.models, (p = gridPoints([centre(b), b.models[0].base, b.models[b.models.length - 1].base])));
  return p;
};

/**
 * How being engaged changes what `a` can do to `d`, for a side about to take its turn.
 * `free`: nothing changes. `with`: they are engaged with each other. `stuck`: `a` is engaged with somebody else.
 * `held`: `d` is engaged with a friend of `a`, so nobody else may shoot it (04.02) unless it is a MONSTER or VEHICLE (17.03).
 */
export type Tie = 'free' | 'with' | 'stuck' | 'held';
export function tieOf(a: Body, d: Body, foesOfA: readonly Body[], friendsOfA: readonly Body[]): Tie {
  if (engaged(a, d)) return 'with';
  if (foesOfA.some((x) => engaged(a, x))) return 'stuck';
  return friendsOfA.some((x) => x.id !== a.id && engaged(x, d)) ? 'held' : 'free';
}
/** The guns `a` may fire at `d` as they stand, of those it could use otherwise; null: none. */
export function gunsAt(a: Body, d: Body, tie: Tie, guns: Guns = 'all'): Guns | null {
  switch (tie) {
    case 'free': return guns;
    case 'held': return !isBig(d) ? null : guns === 'all' ? 'crowd' : guns;
    case 'with': return isBig(a) ? 'crowd' : 'close';
    case 'stuck': return isBig(a) ? 'clumsy' : null;
  }
}
/** How often the unit that holds `d` lets go in time (falls back, 09.07) for the others to shoot: 20 of 46 in games of the AI against itself. */
const FREES = 0.4;

export interface Strike { readonly shoot: Damage; readonly melee: Damage; readonly reach: number }
const NOTHING: Strike = { shoot: NO_DAMAGE, melee: NO_DAMAGE, reach: 0 };
const strikes: Readonly<Record<Tie, WeakMap<Body, WeakMap<Body, Strike>>>> = { free: new WeakMap(), with: new WeakMap(), stuck: new WeakMap(), held: new WeakMap() };
const scale = (d: Damage, k: number): Damage => (k === 1 ? d : { mean: d.mean * k, variance: d.variance * k + d.mean * d.mean * k * (1 - k) });

/** What the guns of an engaged unit do to `d`: it shoots from where it stands (10.06), or falls back and does not shoot (09.07). */
function standing(a: Body, d: Body, table: Table, isHidden: boolean, tie: Tie): Damage {
  const guns = gunsAt(a, d, tie);
  const g = bodyGap(a, d) / PX;
  if (guns === null || (isHidden && g > 15) || (tie !== 'with' && !sees(a, d, table))) return NO_DAMAGE;
  return volley(a, d, g, isHidden || covered(d, table), guns);
}

/** What the guns of `a` do to `d` from the best place `a` can move to (danger.ts). */
export function afterMove(a: Body, d: Body, table: Table, isHidden = hidden(d, table), tie: Tie = 'free'): Damage {
  if (tie === 'with' || tie === 'stuck') return standing(a, d, table, isHidden, tie);
  const inches = closestShot(a, d, table);
  if (inches === SAFE) return NO_DAMAGE;
  if (isHidden && inches > 15) return NO_DAMAGE;
  // other units may be standing in the best place, or the unit may be wanted elsewhere: hence 0.9
  return scale(volley(a, d, inches, isHidden || covered(d, table), gunsAt(a, d, tie) ?? 'all'), tie === 'held' && !isBig(d) ? 0.9 * FREES : 0.9);
}

/** The guess used before the danger map: whoever is out of sight now still gets about half of it. */
function guessed(a: Body, d: Body, table: Table, g: number, near: number, tie: Tie): Damage {
  if (tie === 'with' || tie === 'stuck') return standing(a, d, table, hidden(d, table), tie);
  const guns = gunsAt(a, d, tie) ?? 'all';
  const seen = sees(a, d, table);
  const isHidden = hidden(d, table);
  const cover = isHidden || !seen;
  const from = (inches: number, sight: number): Damage => scale(volley(a, d, inches, cover, guns), isHidden && inches > 15 ? 0 : sight);
  const still = from(g, seen ? 1 : 0);
  const moved = from(near, seen ? 0.9 : near < 12 ? 0.55 : 0.4);
  return scale(still.mean >= moved.mean ? still : moved, tie === 'held' && !isBig(d) ? FREES : 1);
}

/** What `a` is expected to do to `d` in a whole turn of its own: move, shoot, charge, fight. */
export function nextTurn(a: Body, d: Body, table: Table, tie: Tie = 'free'): Strike {
  if (a.where !== 'table' || d.where !== 'table') return NOTHING;
  let m = strikes[tie].get(a);
  if (!m) strikes[tie].set(a, (m = new WeakMap()));
  let s = m.get(d);
  if (s) return s;
  const g = bodyGap(a, d) / PX;
  const move = isAircraft(a) ? 20 : a.stats.move;
  const near = Math.max(0, g - move);
  const shoot = a.exact ? afterMove(a, d, table, undefined, tie) : guessed(a, d, table, g, near, tie);
  let reach = 0;
  // an engaged unit cannot charge anybody else (11.02, 09.07); one with Move "-" charges nobody, it only strikes what stands in range (02.02)
  if (tie !== 'stuck' && !isAircraft(a) && !isAircraft(d) && a.stats.melee.length > 0 && (move > 0 || g <= 2)) {
    const need = g <= 2 ? 0 : near - 1;
    reach = need <= 0 ? 1 : twoD6(need) * 0.9;
  }
  const melee = reach > 0 ? scale(brawl(a, d), reach) : NO_DAMAGE;
  s = { shoot, melee, reach };
  m.set(d, s);
  return s;
}
