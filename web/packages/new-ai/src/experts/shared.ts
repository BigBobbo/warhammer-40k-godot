// Small helpers every expert may use: what a unit is worth (always asked of the judge, so a new judge
// changes every expert) and what a unit can still do this turn from where it stands.
import { astartesDoctrines } from '@w40k/engine/codex';
import { chanceToLose, NO_DAMAGE } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { twoD6 } from '../facts/dice.ts';
import { gap, moveBase, PX } from '../facts/geometry.ts';
import { bodyGap, brawl, ENGAGED, gunsAt, hidden, sees, tieOf, volley } from '../facts/threat.ts';
import { hurt, isAircraft, onTable, side, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { other } from '../position.ts';
import type { Dict } from '../position.ts';
import type { Layout } from '../placement/index.ts';
import type { Look, Option, Outcome } from './types.ts';

export const enemies = (look: Look): Body[] => side(look.world, other(look.seat)).filter(onTable);
export const mine = (look: Look): Body[] => side(look.world, look.seat);

const same = (world: World, bonus = 0): readonly Outcome[] => [{ p: 1, world, bonus }];
export function step(look: Look, by: string, label: string, actions: readonly Dict[], world: World = look.world, bonus = 0): Option {
  return { by, label, actions, outcomes: same(world, bonus) };
}

/** Prices in win chance, from the judge. */
export class Prices {
  readonly now: number;
  private readonly look: Look;
  private readonly killed = new Map<string, number>();
  private cp: number | null = null;

  constructor(look: Look) { this.look = look; this.now = look.judge.winChance(look.world, look.seat); }

  /** What removing the unit changes for this seat: positive for an enemy, negative for a friend. */
  kill(b: Body): number {
    let g = this.killed.get(b.id);
    if (g === undefined) {
      g = this.look.judge.winChance(withBodies(this.look.world, [[b.id, null]]), this.look.seat) - this.now;
      g = b.owner === this.look.seat ? Math.min(g, -0.002) : Math.max(g, 0.002);
      this.killed.set(b.id, g);
    }
    return g;
  }

  /** What `d` damage to the unit is worth: mostly the chance of destroying it, partly the wounds. */
  hit(b: Body, d: Damage): number {
    if (d.mean <= 0) return 0;
    const dead = chanceToLose(d, b.wounds);
    const share = Math.min(1, d.mean / b.wounds);
    return this.kill(b) * (dead + (1 - dead) * share * 0.55);
  }

  /** What one command point is worth. */
  command(): number {
    if (this.cp === null) {
      const { world, seat, judge } = this.look;
      this.cp = Math.max(0.001, this.now - judge.winChance({ ...world, cp: { ...world.cp, [seat]: world.cp[seat] - 1 } }, seat));
    }
    return this.cp;
  }
}

/** The outcomes of dealing `d` damage to `b`: destroyed or not. */
export function outcomesOf(world: World, b: Body, d: Damage, more: readonly (readonly [string, Body | null])[] = []): Outcome[] {
  const dead = chanceToLose(d, b.wounds);
  const out: Outcome[] = [];
  if (dead > 0.005) out.push({ p: dead, world: withBodies(world, [...more, [b.id, null]]) });
  if (dead < 0.995) out.push({ p: 1 - dead, world: withBodies(world, [...more, [b.id, hurt(b, Math.min(d.mean, b.wounds * 0.85))]]) });
  return out;
}

export interface Doing { readonly guns: 'all' | 'assault' | 'none'; readonly charge: boolean }

/** What the unit can still win this turn by shooting and charging from where it (would) stand. */
export function followUp(look: Look, prices: Prices, b: Body, can: Doing, foes: readonly Body[]): number {
  if (!onTable(b)) return 0;
  const table = look.world.table;
  const friends = side(look.world, b.owner);
  let shoot = 0;
  let charge = 0;
  for (const d of foes) {
    if (isAircraft(d) && !can.charge && can.guns === 'none') continue;
    const g = bodyGap(b, d) / PX;
    let dealt: Damage = NO_DAMAGE;
    const tie = tieOf(b, d, foes, friends);
    if (can.guns !== 'none' && b.stats.ranged.length > 0) {
      const isHidden = hidden(d, table);
      const guns = gunsAt(b, d, tie, can.guns);
      if (guns !== null && !(isHidden && g > 15) && sees(b, d, table)) dealt = volley(b, d, g, isHidden, guns);
      if (dealt.mean > 0) shoot = Math.max(shoot, prices.hit(d, dealt));
    }
    if (can.charge && tie !== 'stuck' && !isAircraft(d) && !isAircraft(b) && g <= 12 && g > ENGAGED / PX && b.stats.melee.length > 0) {
      const get = twoD6(g - 1) * 0.92;
      if (get <= 0) continue;
      const hit = brawl(b, d);
      const dead = chanceToLose(hit, d.wounds);
      const back = (1 - dead) * brawl(d, b).mean;
      charge = Math.max(charge, get * (prices.hit(d, hit) + prices.hit(b, { mean: back, variance: back })));
    }
  }
  return shoot * 0.85 + Math.max(0, charge) * 0.9;
}

export const flag = (b: Body, k: string): boolean => Boolean(b.flags[k]);

/** The Combat Doctrines (Space Marines) active for the unit: they are kept with the army, not among the unit's own flags. */
export const doctrines = (look: Look, b: Body): readonly string[] => astartesDoctrines.groupDoctrines(look.rules.state as Dict, ((look.rules.state.units as Dict)[b.id] ?? {}) as Dict);

/** `spots` as the engine's per-unit position lists; every unit of the group gets one entry per model (null: dead). */
export function groupPositions(look: Look, b: Body, at: Layout): Record<string, { positions: ({ x: number; y: number } | null)[]; rotations: number[] }> {
  const out: Record<string, { positions: ({ x: number; y: number } | null)[]; rotations: number[] }> = {};
  for (const p of b.parts) {
    const list = ((look.rules.state.units as Dict)[p].models ?? []) as Dict[];
    out[p] = { positions: list.map(() => null), rotations: list.map(() => 0) };
  }
  b.models.forEach((m, i) => {
    out[m.unit].positions[m.index] = { x: at.spots[i].x, y: at.spots[i].y };
    out[m.unit].rotations[m.index] = at.spots[i].rot;
  });
  return out;
}

export function best<T>(list: readonly T[], score: (t: T) => number, count: number): T[] {
  return list.map((t) => ({ t, s: score(t) })).sort((a, b) => b.s - a.s).slice(0, count).map((x) => x.t);
}

/** The order in which the models can take their places without ending on one that has yet to move. */
export function marching(b: Body, spots: readonly { x: number; y: number; rot: number }[]): number[] | null {
  const waiting = new Set(b.models.map((_m, i) => i));
  const out: number[] = [];
  while (waiting.size > 0) {
    let moved = false;
    for (const i of waiting) {
      const to = moveBase(b.models[i].base, spots[i], spots[i].rot);
      if ([...waiting].some((j) => j !== i && gap(to, b.models[j].base) < 1)) continue;
      out.push(i);
      waiting.delete(i);
      moved = true;
    }
    if (!moved) return null; // two models swapping places: another spot will do
  }
  return out;
}
