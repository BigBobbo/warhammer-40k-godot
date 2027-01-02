// The shared calculator: what one unit's weapons are expected to do to another unit.
// Written from the published 11th edition rules: 04-05 attack sequence, 13.08 cover (−1 to BS),
// 24.xx weapon abilities. It estimates; the engine always rolls the real dice.
import { mean, normalTail, spreadOf, variance } from './dice.ts';
import type { Spread } from './dice.ts';
import type { Dict } from '../position.ts';

export interface Weapon {
  readonly id: string;
  readonly name: string;
  /** Profiles of one gun share it: a model uses one of them. */
  readonly gun: string;
  readonly melee: boolean;
  /** inches */
  readonly range: number;
  readonly attacks: Spread;
  /** null: hits automatically */
  readonly skill: number | null;
  readonly s: number;
  readonly ap: number;
  readonly damage: Spread;
  readonly blast: number;
  readonly cleave: number;
  readonly rapidFire: number;
  readonly melta: number;
  readonly sustained: number;
  readonly lethal: boolean;
  readonly devastating: boolean;
  readonly twin: boolean;
  readonly ignoresCover: boolean;
  readonly indirect: boolean;
  readonly assault: boolean;
  readonly closeQuarters: boolean;
  readonly extra: boolean;
  readonly heavy: boolean;
  readonly lance: boolean;
  readonly precision: boolean;
  readonly oneShot: boolean;
  readonly hazardous: boolean;
  /** keyword → critical wound on this or more */
  readonly anti: readonly (readonly [string, number])[];
}

const num = (v: unknown, d: number): number => { const n = Number.parseInt(String(v), 10); return Number.isFinite(n) ? n : d; };

/** An engine weapon profile (getWeaponProfile) as the calculator reads it. */
export function weaponFrom(id: string, p: Dict): Weapon {
  const rules = String(p.special_rules ?? '').toLowerCase();
  const x = (re: RegExp, none = 0, bare = 1): number => { const m = re.exec(rules); return m ? (m[1] ? mean(spreadOf(m[1])) : bare) : none; };
  const melee = String(p.type).toLowerCase() === 'melee';
  const name = String(p.name ?? id);
  const anti: [string, number][] = [];
  for (const m of rules.matchAll(/anti-([a-z' -]+?) (\d)\+/g)) anti.push([m[1].toUpperCase(), Number(m[2])]);
  const torrent = rules.includes('torrent');
  return {
    id,
    name,
    // an attached character's own weapon of the same name ("<character>~<id>") is another gun than the unit's
    gun: id.slice(0, id.indexOf('~') + 1) + name.split(' – ')[0],
    melee,
    range: melee ? 0 : num(p.range, 0),
    attacks: spreadOf(p.attacks_raw ?? p.attacks),
    skill: torrent ? null : num(melee ? p.ws : p.bs, 4),
    s: num(p.strength, 3),
    ap: Math.abs(num(p.ap, 0)),
    damage: spreadOf(p.damage_raw ?? p.damage),
    blast: x(/\bblast(?: (\d+))?/),
    cleave: x(/\bcleave(?: (\d+))?/),
    rapidFire: x(/rapid fire (d?\d+(?:\+\d+)?)/),
    melta: x(/melta (\d+)/),
    sustained: x(/sustained hits (d?\d+)/),
    lethal: rules.includes('lethal hits'),
    devastating: rules.includes('devastating'),
    twin: rules.includes('twin linked') || rules.includes('twin-linked'),
    ignoresCover: rules.includes('ignores cover'),
    indirect: rules.includes('indirect'),
    assault: rules.includes('assault'),
    closeQuarters: rules.includes('close quarters') || rules.includes('close-quarters') || rules.includes('pistol'),
    extra: rules.includes('extra attacks'),
    heavy: rules.includes('heavy'),
    lance: rules.includes('lance'),
    precision: rules.includes('precision'),
    oneShot: rules.includes('one shot'),
    hazardous: rules.includes('hazardous'),
    anti,
  };
}

/** What the calculator needs to know about the unit being attacked. */
export interface Target {
  readonly toughness: number;
  readonly save: number;
  readonly invuln: number;
  readonly fnp: number;
  readonly keywords: ReadonlySet<string>;
  /** Wounds left on each living model, in the order they are likely to be lost. */
  readonly wounds: readonly number[];
}

export interface Conditions {
  /** Target in cover (13.08). */
  cover?: boolean;
  /** Within half range (rapid fire, melta). */
  half?: boolean;
  /** Snap shooting (overwatch, 15.09): only unmodified 6s hit, and those hits are not critical. */
  sixes?: boolean;
  /** Unmodified hit rolls up to this fail (10.07: 5, or 3 with a spotter). */
  failTo?: number;
  /** Extra modifier to the hit roll. */
  hit?: number;
  charged?: boolean;
  stationary?: boolean;
}

export interface Damage {
  /** Expected wounds lost, not capped by what is left. */
  readonly mean: number;
  readonly variance: number;
}
export const NO_DAMAGE: Damage = { mean: 0, variance: 0 };
export const addDamage = (a: Damage, b: Damage): Damage => (b === NO_DAMAGE ? a : { mean: a.mean + b.mean, variance: a.variance + b.variance });

/** 05.03: the wound roll needed. */
export const woundRoll = (s: number, t: number): number => (s >= 2 * t ? 2 : s > t ? 3 : s === t ? 4 : s * 2 <= t ? 6 : 5);

const pass = (need: number): number => Math.min(5, Math.max(0, 7 - Math.max(2, need))) / 6; // an unmodified 1 fails

/** `count` models attack with weapon `w`. */
export function damageOf(w: Weapon, count: number, t: Target, c: Conditions = {}): Damage {
  if (count <= 0 || t.wounds.length === 0) return NO_DAMAGE;
  const fives = Math.floor(t.wounds.length / 5);
  const extra = (w.blast + w.cleave) * fives + (c.half ? w.rapidFire : 0);
  const dice = count * (mean(w.attacks) + extra);
  const diceVar = count * variance(w.attacks);

  // 05.02 hit roll: a 6 always hits and is critical, a 1 always misses.
  let hit = 1;
  let crit = 0;
  if (w.skill !== null) {
    crit = c.sixes ? 0 : 1 / 6;
    let skill = w.skill;
    if (c.cover && !w.melee && !w.ignoresCover) skill += 1;
    const mod = Math.max(-1, Math.min(1, (c.hit ?? 0) + (w.heavy && c.stationary ? 1 : 0)));
    hit = c.sixes ? 1 / 6 : Math.max(1 / 6, pass(skill - mod));
    if (c.failTo !== undefined) hit = Math.min(hit, (6 - c.failTo) / 6);
  }
  const autoWounds = w.lethal ? crit : 0;
  const rolled = hit - autoWounds + crit * w.sustained;

  // 05.03 wound roll: criticals on a 6 or on the [ANTI] number.
  let critOn = 6;
  for (const [k, n] of w.anti) if (t.keywords.has(k)) critOn = Math.min(critOn, n);
  const need = Math.max(2, Math.min(6, woundRoll(w.s, t.toughness) - (w.lance && c.charged ? 1 : 0)));
  const p1 = (7 - Math.min(need, critOn)) / 6;
  const c1 = (7 - critOn) / 6;
  const again = w.twin ? 1 - p1 : 0;
  const pWound = p1 + again * p1;
  const pCrit = c1 + again * c1;

  // 05.04 saves: an invulnerable save ignores AP.
  const armour = t.save + w.ap;
  const fails = 1 - pass(Math.min(armour, t.invuln > 0 ? t.invuln : 7));
  const critWounds = rolled * pCrit;
  const normal = rolled * (pWound - (w.devastating ? pCrit : 0)) + autoWounds;
  const p = normal * fails + (w.devastating ? critWounds : 0);

  // 05.05: damage beyond a model's last wound is lost.
  const big = t.wounds.reduce((a, b) => a + b, 0) / t.wounds.length;
  const perModel = Math.max(1, Math.round(big));
  let d1 = 0;
  let d2 = 0;
  for (const [v0, q] of w.damage) {
    const v = v0 + (c.half ? w.melta : 0);
    const lost = perModel === 1 ? 1 : v >= perModel ? perModel : v === 0 ? 0 : perModel / Math.ceil(perModel / v);
    d1 += q * lost;
    d2 += q * lost * lost;
  }
  if (t.fnp > 0) { const keep = 1 - (7 - t.fnp) / 6; d1 *= keep; d2 *= keep; }
  const n = dice * p;
  return { mean: n * d1, variance: Math.max(0, n * d2 + diceVar * (p * d1) ** 2 - (dice > 0 ? (n * n * d1 * d1) / Math.max(1, dice) : 0)) };
}

/** Chance that `d` removes at least `wounds`. */
export function chanceToLose(d: Damage, wounds: number): number {
  if (d.mean <= 0) return 0;
  const sd = Math.sqrt(Math.max(0.15, d.variance));
  return normalTail((wounds - 0.5 - d.mean) / sd);
}
