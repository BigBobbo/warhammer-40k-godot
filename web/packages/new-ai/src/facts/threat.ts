// What units can do to each other from where they stand: distances, and the damage a unit is expected to
// deal now or next turn. Built on the calculator (attack.ts); shared by the experts and the judge.
import { addDamage, damageOf, NO_DAMAGE } from './attack.ts';
import type { Conditions, Damage, Weapon } from './attack.ts';
import { closestShot, SAFE } from './danger.ts';
import { twoD6 } from './dice.ts';
import { gap, PX } from './geometry.ts';
import { asTarget, centre, has, isAircraft, isBig } from './world.ts';
import type { Body, Carried } from './world.ts';
import type { Table } from './table.ts';

/** 03.04 engagement range. */
export const ENGAGED = 2 * PX;

const gaps = new WeakMap<Body, WeakMap<Body, number>>();
/** Closest edge-to-edge distance between two units, px. */
export function bodyGap(a: Body, b: Body): number {
  let m = gaps.get(a);
  if (!m) gaps.set(a, (m = new WeakMap()));
  let g = m.get(b);
  if (g === undefined) {
    g = Infinity;
    for (const x of a.models) for (const y of b.models) {
      const rough = Math.hypot(x.base.x - y.base.x, x.base.y - y.base.y) - x.base.r - y.base.r;
      if (rough < g) g = Math.min(g, gap(x.base, y.base));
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

/** Which guns may fire: all of them, or [ASSAULT] only after an advance (09.05). */
export type Guns = 'all' | 'assault';
const volleys = new WeakMap<object, WeakMap<object, Map<number, Damage>>>();
export function volley(a: Body, d: Body, inches: number, cover: boolean, guns: Guns = 'all'): Damage {
  let m = volleys.get(a.core);
  if (!m) volleys.set(a.core, (m = new WeakMap()));
  let k = m.get(d.core);
  if (!k) m.set(d.core, (k = new Map()));
  const key = Math.ceil(inches) * 4 + (cover ? 1 : 0) + (guns === 'assault' ? 2 : 0);
  let v = k.get(key);
  if (!v) {
    v = bestVolley(a, d, Math.ceil(inches), { cover }, guns === 'assault' ? (w) => w.assault : undefined).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE);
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

/** 13.09: every model in dense terrain and not a vehicle: only seen from 15". */
const hiddenCache = new WeakMap<Body, boolean>();
export function hidden(d: Body, table: Table): boolean {
  let h = hiddenCache.get(d);
  if (h === undefined) {
    h = !(d.exact && d.revealed) && (has(d, 'INFANTRY') || has(d, 'BEASTS') || has(d, 'SWARM')) && d.models.every((m) => table.inDense(m.base));
    hiddenCache.set(d, h);
  }
  return h;
}

const coverCache = new WeakMap<object, boolean>();
/** Standing in a dense terrain area, whoever it is (13.08, roughly). */
export function covered(d: Body, table: Table): boolean {
  let c = coverCache.get(d.spot);
  if (c === undefined) coverCache.set(d.spot, (c = d.models.every((m) => table.inDense(m.base))));
  return c;
}

/** Whether any of a few models of `a` sees the unit `d` (a quick test on the middle and the two end models). */
export function sees(a: Body, d: Body, table: Table): boolean {
  const pa = [centre(a), a.models[0].base, a.models[a.models.length - 1].base];
  const pd = [centre(d), d.models[0].base, d.models[d.models.length - 1].base];
  for (const x of pa) for (const y of pd) if (table.sees(x, y)) return true;
  return false;
}

export interface Strike { readonly shoot: Damage; readonly melee: Damage; readonly reach: number }
const NOTHING: Strike = { shoot: NO_DAMAGE, melee: NO_DAMAGE, reach: 0 };
const strikes = new WeakMap<Body, WeakMap<Body, Strike>>();
const scale = (d: Damage, k: number): Damage => (k === 1 ? d : { mean: d.mean * k, variance: d.variance * k + d.mean * d.mean * k * (1 - k) });

/** What the guns of `a` do to `d` from the best place `a` can move to (danger.ts). */
export function afterMove(a: Body, d: Body, table: Table, isHidden = hidden(d, table)): Damage {
  const inches = closestShot(a, d, table);
  if (inches === SAFE) return NO_DAMAGE;
  if (isHidden && inches > 15) return NO_DAMAGE;
  // other units may be standing in the best place, or the unit may be wanted elsewhere: hence 0.9
  return scale(volley(a, d, inches, isHidden || covered(d, table)), 0.9);
}

/** The guess used before the danger map: whoever is out of sight now still gets about half of it. */
function guessed(a: Body, d: Body, table: Table, g: number, near: number): Damage {
  const seen = sees(a, d, table);
  const isHidden = hidden(d, table);
  const cover = isHidden || !seen;
  const from = (inches: number, sight: number): Damage => scale(volley(a, d, inches, cover), isHidden && inches > 15 ? 0 : sight);
  const still = from(g, seen ? 1 : 0);
  const moved = from(near, seen ? 0.9 : near < 12 ? 0.55 : 0.4);
  return still.mean >= moved.mean ? still : moved;
}

/** What `a` is expected to do to `d` in a whole turn of its own: move, shoot, charge, fight. */
export function nextTurn(a: Body, d: Body, table: Table): Strike {
  if (a.where !== 'table' || d.where !== 'table') return NOTHING;
  let m = strikes.get(a);
  if (!m) strikes.set(a, (m = new WeakMap()));
  let s = m.get(d);
  if (s) return s;
  const g = bodyGap(a, d) / PX;
  const move = isAircraft(a) ? 20 : a.stats.move;
  const near = Math.max(0, g - move);
  const shoot = a.exact ? afterMove(a, d, table) : guessed(a, d, table, g, near);
  let reach = 0;
  if (!isAircraft(a) && !isAircraft(d) && a.stats.melee.length > 0) {
    const need = g <= 2 ? 0 : near - 1;
    reach = need <= 0 ? 1 : twoD6(need) * 0.9;
  }
  const melee = reach > 0 ? scale(brawl(a, d), reach) : NO_DAMAGE;
  s = { shoot, melee, reach };
  m.set(d, s);
  return s;
}
