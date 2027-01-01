// The cards of the general models (.llm/new-ai-general-inputs.md): what the players can see on the table, as numbers. One card
// for every unit, weapon, pair of units, objective and terrain area, however many there are, and never a name of a unit, army
// or weapon. A unit's card is written from the side of its owner: "my" zone, "my" friends, and the board turned so that the
// owner deploys at the top; so the same card serves whichever seat is asking.
import { chanceToLose } from '../facts/attack.ts';
import type { Damage, Target, Weapon } from '../facts/attack.ts';
import { closestShot, SAFE } from '../facts/danger.ts';
import { mean } from '../facts/dice.ts';
import { hypot, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import { claimsOf, fightsOf, sceneOf } from '../facts/scene.ts';
import type { Claim, Ground as Counts } from '../facts/scene.ts';
import type { Table } from '../facts/table.ts';
import { bestVolley, bodyGap, covered, ENGAGED, gunsAt, hidden, meleeChoice, nextTurn, sees, volley } from '../facts/threat.ts';
import type { Strike, Tie } from '../facts/threat.ts';
import { centre, has, isAircraft, isBig, onTable } from '../facts/world.ts';
import type { Body, Carried, World } from '../facts/world.ts';
import { cardValue } from '../judge/cards.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';

export type Kind = 'weapon' | 'unit' | 'friend' | 'foe' | 'claim' | 'goal' | 'area' | 'battle';
/** The names of the numbers on each kind of card, "group.name", in order. Known once a card of the kind has been written. */
export const NAMES: Record<Kind, string[]> = { weapon: [], unit: [], friend: [], foe: [], claim: [], goal: [], area: [], battle: [] };
const done = new Set<Kind>();
/** Cards are cut from long sheets, one after the other: a piece of memory for every card would cost more than writing it. */
const SHEET = 8192;
/** More than any card needs. */
const ROOM = 1024;
let pad = new Float32Array(SHEET);
/** Where the card being written starts, and where the next number goes. */
let start = 0;
let at = 0;
let kind: Kind = 'unit';
let naming = false;
let group = '';
const open = (k: Kind): void => {
  if (pad.length - start < ROOM) { pad = new Float32Array(SHEET); start = 0; }
  at = start; kind = k; naming = !done.has(k);
};
const put = (name: string, x: number): void => { pad[at++] = x === x && x !== Infinity && x !== -Infinity ? x : 0; if (naming) NAMES[kind].push(`${group}.${name}`); };
const flag = (name: string, x: boolean): void => put(name, x ? 1 : 0);
/** Cuts off what has been written since `open`. */
const cut = (): Float32Array => { const card = pad.subarray(start, at); start = at; return card; };
/** A card made earlier, as the next part of this one. */
const paste = (card: Float32Array): void => { pad.set(card, at); at += card.length; };
const close = (): Float32Array => { done.add(kind); return cut(); };
/** An inch distance twice: plain, and in a way that tells near from very near. */
const far = (name: string, inches: number): void => { const d = Math.min(inches, 60); put(name, d / 24); put(naming ? `${name}Near` : name, Math.exp(-d / 6)); };

// ── how the board is turned ─────────────────────────────────────────────

interface Turned { readonly flip: boolean; readonly my: Pt; readonly foe: Pt }
const turns = new WeakMap<Table, Record<Seat, Turned>>();
function turned(t: Table, seat: Seat): Turned {
  let r = turns.get(t);
  if (!r) {
    const make = (s: Seat): Turned => {
      const [my, foe] = [t.zoneCentre(s), t.zoneCentre(other(s))];
      const dy = foe.y - my.y;
      return { flip: Math.abs(dy) > 1 ? dy < 0 : foe.x < my.x, my, foe };
    };
    turns.set(t, (r = { 1: make(1), 2: make(2) }));
  }
  return r[seat];
}
const X = (t: Table, f: Turned, x: number): number => ((f.flip ? t.width - x : x) / t.width) * 2 - 1;
const Y = (t: Table, f: Turned, y: number): number => ((f.flip ? t.height - y : y) / t.height) * 2 - 1;

// ── weapons ─────────────────────────────────────────────────────────────

const AGAINST = [['Infantry', /INFANTRY/], ['Vehicle', /VEHICLE|WALKER|TITANIC/], ['Monster', /MONSTER/], ['Character', /CHARACTER|PSYKER/], ['Fly', /FLY|AIRCRAFT/]] as const;
function weaponCard(b: Body, c: Carried, count: number): Float32Array {
  const w: Weapon = c.weapon;
  open('weapon'); group = 'weapon';
  put('count', count / 5);
  put('share', count / Math.max(1, b.models.length));
  flag('melee', w.melee);
  put('range', w.range / 36);
  put('attacks', mean(w.attacks) / 6);
  put('allAttacks', (mean(w.attacks) * count) / 20);
  put('hits', w.skill === null ? 1 : (7 - w.skill) / 6);
  flag('torrent', w.skill === null);
  put('strength', w.s / 10);
  put('ap', w.ap / 4);
  put('damage', mean(w.damage) / 4);
  put('damageMost', Math.max(...w.damage.map(([v]) => v)) / 6);
  put('blast', w.blast); put('cleave', w.cleave); put('rapidFire', w.rapidFire / 2); put('melta', w.melta / 3); put('sustained', w.sustained / 2);
  flag('lethal', w.lethal); flag('devastating', w.devastating); flag('twin', w.twin); flag('ignoresCover', w.ignoresCover); flag('indirect', w.indirect);
  flag('assault', w.assault); flag('closeQuarters', w.closeQuarters); flag('extra', w.extra); flag('heavy', w.heavy); flag('lance', w.lance);
  flag('precision', w.precision); flag('oneShot', w.oneShot); flag('hazardous', w.hazardous);
  for (const [n, re] of AGAINST) { const on = w.anti.filter(([k]) => re.test(k)).map(([, x]) => x); put(`anti${n}`, on.length ? (7 - Math.min(...on)) / 6 : 0); }
  return close();
}

const weaponCards = new WeakMap<object, readonly Float32Array[]>();
/** The unit's weapons, as many of each as its living models carry. */
export function weaponsOf(b: Body): readonly Float32Array[] {
  let r = weaponCards.get(b.core);
  if (!r) {
    const alive = new Set(b.models.map((m) => `${m.unit}|${m.id}`));
    r = [...b.stats.ranged, ...b.stats.melee].flatMap((c) => { const k = c.models.filter((m) => alive.has(`${c.unit}|${m}`)).length; return k > 0 ? [weaponCard(b, c, k)] : []; });
    weaponCards.set(b.core, r);
  }
  return r;
}

// ── a unit by itself ────────────────────────────────────────────────────

/** Six kinds of target everybody is measured on. */
const dummy = (toughness: number, save: number, invuln: number, wounds: number, models: number, words: string): Body => {
  const t: Target = { toughness, save, invuln, fnp: 0, keywords: new Set(words.split(' ')), wounds: Array.from({ length: models }, () => wounds) };
  return { core: t, stats: t, models: t.wounds.map((w) => ({ wounds: w })), wounds: wounds * models } as unknown as Body;
};
const TARGETS: readonly (readonly [string, Body])[] = [
  ['Light', dummy(3, 5, 0, 1, 10, 'INFANTRY')], ['Heavy', dummy(4, 3, 0, 2, 5, 'INFANTRY')], ['Elite', dummy(6, 2, 4, 3, 5, 'INFANTRY')],
  ['Monster', dummy(10, 3, 5, 12, 1, 'MONSTER')], ['Buggy', dummy(7, 3, 0, 8, 1, 'VEHICLE')], ['Tank', dummy(12, 2, 0, 16, 1, 'VEHICLE')],
];
const KEYWORDS = ['INFANTRY', 'MOUNTED', 'BEASTS', 'SWARM', 'MONSTER', 'VEHICLE', 'WALKER', 'AIRCRAFT', 'FLY', 'CHARACTER', 'EPIC HERO', 'BATTLELINE', 'TRANSPORT', 'PSYKER', 'SMOKE', 'TITANIC', 'TOWERING'] as const;
const number = (text: string, re: RegExp, none = 0): number => { const m = re.exec(text); return m ? (m[1] === undefined ? 1 : /d/i.test(m[1]) ? (/2d6/i.test(m[1]) ? 7 : /d6/i.test(m[1]) ? 3.5 : 2) : Number(m[1])) : none; };

const selves = new WeakMap<object, Float32Array>();
/** What does not change while the unit keeps its models and wounds: health, body, kind, abilities, the damage it does. */
function self(b: Body): Float32Array {
  let r = selves.get(b.core);
  if (r) return r;
  const s = b.stats;
  open('unit');
  group = 'health';
  const worst = Math.min(...b.models.map((m) => m.wounds / m.max));
  put('models', b.models.length / 10); put('modelsLeft', b.models.length / s.startModels); put('wounds', b.wounds / 20); put('woundsLeft', b.wounds / s.startWounds);
  put('damaged', worst); flag('belowHalf', s.startModels > 1 ? b.models.length * 2 < s.startModels : b.wounds * 2 < s.startWounds); flag('belowStart', b.models.length < s.startModels);
  put('startModels', s.startModels / 10); put('startWounds', s.startWounds / 20); put('perModel', Math.max(...b.models.map((m) => m.max)) / 12);
  group = 'body';
  put('move', s.move / 12); put('toughness', s.toughness / 10); put('armour', (7 - s.save) / 6); put('invuln', s.invuln ? (7 - s.invuln) / 6 : 0); put('fnp', s.fnp ? (7 - s.fnp) / 6 : 0);
  put('leadership', (10 - s.leadership) / 6); put('startOc', s.startOc / 10); put('modelOc', Math.max(...b.models.map((m) => m.oc)) / 5); put('points', s.points / 300);
  const big = b.models.reduce((x, m) => (m.base.r > x.r ? m.base : x), b.models[0].base);
  put('base', big.r / PX / 3); flag('round', big.round); put('characters', (b.parts.length - 1) / 2);
  group = 'kind';
  for (const k of KEYWORDS) flag(k.toLowerCase(), has(b, k));
  flag('explosives', has(b, 'EXPLOSIVES') || has(b, 'GRENADES')); put('capacity', s.capacity / 12);
  group = 'core';
  const text = s.abilities;
  flag('deepStrike', /deep strike/i.test(text)); put('scouts', number(text, /scouts (\d+)/i) / 9); flag('infiltrators', /infiltrators/i.test(text)); flag('stealth', /stealth/i.test(text));
  flag('loneOperative', /lone operative/i.test(text)); flag('fightsFirst', /fights first/i.test(text)); put('deadlyDemise', number(text, /deadly demise (\d*d?\d+)/i) / 4); flag('leader', /leader|support/i.test(text));
  put('firingDeck', number(text, /firing deck (\d+)/i) / 12); flag('hover', /hover/i.test(text)); flag('damagedProfile', /damaged:/i.test(text)); put('abilities', text.split('; ').length / 10);
  group = 'deals';
  const dealt = (l: readonly { damage: Damage }[], t: Body): number => Math.min(1.5, l.reduce((x, y) => x + y.damage.mean, 0) / t.wounds);
  for (const [n, t] of TARGETS) { put(`near${n}`, dealt(bestVolley(b, t, 9), t)); put(`far${n}`, dealt(bestVolley(b, t, 24), t)); put(`fight${n}`, dealt(meleeChoice(b, t), t)); }
  put('range', Math.max(0, ...s.ranged.map((c) => c.weapon.range)) / 48); flag('guns', s.ranged.length > 0);
  r = cut();
  selves.set(b.core, r);
  return r;
}

/** Where the unit is: itself, or the transport it sits in. */
const standsAs = (b: Body, w: World): Body | null => { const s = b.where === 'embarked' && b.inside ? w.bodies.get(b.inside) : b; return s && onTable(s) ? s : null; };

const places = new WeakMap<Body, Float32Array>();
/** Where it stands and what it has done: its own, whatever the others do. */
function place(b: Body, w: World): Float32Array {
  const src = standsAs(b, w);
  const keep = src === b;
  let r = keep ? places.get(b) : undefined;
  if (r) return r;
  const t = w.table;
  const f = turned(t, b.owner);
  open('unit');
  group = 'where';
  flag('table', b.where === 'table'); flag('reserves', b.where === 'reserves'); flag('aboard', b.where === 'embarked'); flag('undeployed', b.where === 'undeployed');
  group = 'place';
  const c = src ? centre(src) : null;
  const s = src ?? b;
  const xs = s.models.map((m) => m.base.x);
  const ys = s.models.map((m) => m.base.y);
  put('x', c ? X(t, f, c.x) : 0); put('y', c ? Y(t, f, c.y) : 0); put('offCentre', c ? Math.abs(X(t, f, c.x)) : 0);
  put('width', c ? (Math.max(...xs) - Math.min(...xs)) / PX / 12 : 0); put('depth', c ? (Math.max(...ys) - Math.min(...ys)) / PX / 12 : 0);
  const turn = !s.models[0].base.round ? s.models[0].base.rot + (f.flip ? Math.PI : 0) : 0;
  put('faceX', c && !s.models[0].base.round ? Math.cos(turn) : 0); put('faceY', c && !s.models[0].base.round ? Math.sin(turn) : 0);
  const edge = (g: (m: { x: number; y: number }) => number): number => (c ? Math.min(...s.models.map((m) => g(m.base) - m.base.r)) / PX : 0);
  const back = edge((p) => (f.flip ? t.height - p.y : p.y)), front = edge((p) => (f.flip ? p.y : t.height - p.y)), left = edge((p) => (f.flip ? t.width - p.x : p.x)), right = edge((p) => (f.flip ? p.x : t.width - p.x));
  put('toBack', back / 24); put('toFront', front / 24); put('toLeft', left / 24); put('toRight', right / 24); put('toEdge', c ? Math.exp(-Math.max(0, Math.min(back, front, left, right)) / 6) : 0);
  far('toMyZone', c ? Math.max(0, t.toEnemyZone(c, other(b.owner)) / PX) : 60); far('toFoeZone', c ? Math.max(0, t.toEnemyZone(c, b.owner) / PX) : 60);
  far('toMiddle', c ? hypot(c.x - t.width / 2, c.y - t.height / 2) / PX : 60);
  group = 'terrain';
  const [some, all, dense, wholly] = src ? [src.models.some((m) => t.inTerrain(m.base)), src.models.every((m) => t.inTerrain(m.base)), src.models.some((m) => t.inTerrain(m.base, true)), src.models.every((m) => t.inTerrain(m.base, true))] : [false, false, false, false];
  flag('partly', some); flag('wholly', all); flag('dense', dense); flag('whollyDense', wholly); flag('cover', keep && covered(b, t)); flag('hidden', keep && hidden(b, t)); flag('revealed', b.revealed);
  group = 'now';
  const g = b.flags;
  put('oc', b.oc / 10); flag('shocked', b.shocked);
  for (const [n, k] of [['moved', 'moved'], ['advanced', 'advanced'], ['fellBack', 'fell_back'], ['stoodStill', 'remained_stationary'], ['shot', 'has_shot'], ['charged', 'charged_this_turn'], ['fought', 'has_fought'], ['wasCharged', 'has_been_charged'],
    ['arrived', 'arrived_from_reserves'], ['acts', 'performed_action'], ['noCharge', 'cannot_charge'], ['noShoot', 'cannot_shoot'], ['noMove', 'cannot_move'], ['noAction', 'cannot_start_action'], ['oneShotGone', 'one_shot_fired'], ['fightsFirstNow', 'fights_first'],
    ['riled', 'waaagh_active'], ['coverNow', 'effect_cover']] as const) flag(n, Boolean(g[k]));
  r = cut();
  if (keep) places.set(b, r);
  return r;
}

// ── two units ───────────────────────────────────────────────────────────

/** What one unit is to another: the card, and the numbers the unit's own card adds up. */
export interface Link {
  readonly card: Float32Array;
  readonly gap: number;
  readonly sees: boolean;
  /** Could shoot it after a move. */
  readonly could: boolean;
  /** Share of the other unit it is expected to take in a turn of its own. */
  readonly shoot: number;
  readonly melee: number;
  readonly kill: number;
}
const RINGS = [2, 6, 12, 24] as const;
type Rings = readonly number[];
const spare = new Float64Array(256);
/** Share of the models of `a` that are within 2, 6, 12 and 24 inches of any model of `b`, and the other way round. */
function rings(a: Body, b: Body): readonly [Rings, Rings] {
  const [n, m] = [a.models.length, b.models.length];
  const [mine, its] = [[0, 0, 0, 0], [0, 0, 0, 0]];
  const least = m <= spare.length ? spare : new Float64Array(m);
  least.fill(Infinity, 0, m);
  for (let i = 0; i < n; i++) {
    const p = a.models[i].base;
    let d = Infinity;
    for (let j = 0; j < m; j++) {
      const q = b.models[j].base;
      const c = hypot(p.x - q.x, p.y - q.y);
      const [e, f] = [c - p.r - q.r, c - q.r - p.r];
      if (e < d) d = e;
      if (f < least[j]) least[j] = f;
    }
    for (let k = 0; k < 4; k++) if (d <= RINGS[k] * PX) mine[k] += 1 / n;
  }
  for (let j = 0; j < m; j++) for (let k = 0; k < 4; k++) if (least[j] <= RINGS[k] * PX) its[k] += 1 / m;
  return [mine, its];
}

/** In short what the other unit is. */
function brief(b: Body): void {
  const s = b.stats;
  put('points', s.points / 300); put('wounds', b.wounds / 20); put('left', b.wounds / s.startWounds); put('toughness', s.toughness / 10); put('armour', (7 - Math.min(s.save, s.invuln || 7)) / 6);
  put('move', s.move / 12); put('oc', b.oc / 10); flag('big', isBig(b)); flag('foot', has(b, 'INFANTRY')); flag('character', has(b, 'CHARACTER')); flag('air', isAircraft(b)); flag('shocked', b.shocked);
}

const MINE = RINGS.map((r) => `mine${r}`);
const ITS = RINGS.map((r) => `its${r}`);
function towards(a: Body, b: Body, t: Table, [mine, its]: readonly [Rings, Rings]): void {
  const f = turned(t, a.owner);
  const [p, q] = [centre(a), centre(b)];
  const s = f.flip ? -1 : 1;
  put('dx', (s * (q.x - p.x)) / PX / 24); put('dy', (s * (q.y - p.y)) / PX / 24); put('middles', hypot(q.x - p.x, q.y - p.y) / PX / 24);
  for (let i = 0; i < 4; i++) { put(MINE[i], mine[i]); put(ITS[i], its[i]); }
}

const share = (d: number, b: Body): number => Math.min(1.5, d / b.wounds);
const both = (x: Strike): Damage => ({ mean: x.shoot.mean + x.melee.mean, variance: x.shoot.variance + x.melee.variance });

/** What one of two enemies has against the other. */
class Side implements Link {
  readonly gap: number;
  /** How being engaged ties it. */
  readonly tie: Tie;
  readonly sees: boolean;
  readonly could: boolean;
  readonly shoot: number;
  readonly melee: number;
  readonly kill: number;
  readonly unit: Body;
  readonly out: Strike;
  /** From how close it could shoot after a move. */
  readonly shot: number;
  readonly hidden: boolean;
  private readonly t: Table;
  /** The same from the other's side. */
  back!: Side;
  private written: Float32Array | null = null;

  constructor(unit: Body, foe: Body, t: Table, tie: Tie, gap: number, sees: boolean, out: Strike) {
    this.unit = unit; this.t = t; this.tie = tie; this.gap = gap; this.sees = sees; this.out = out;
    this.shot = closestShot(unit, foe, t);
    this.could = this.shot !== SAFE;
    this.hidden = hidden(unit, t);
    this.shoot = share(out.shoot.mean, foe);
    this.melee = share(out.melee.mean, foe);
    this.kill = chanceToLose(both(out), foe.wounds);
  }

  static pair(a: Body, b: Body, t: Table, ta: Tie, tb: Tie): readonly [Side, Side] {
    const gap = bodyGap(a, b) / PX;
    const [out, back] = [nextTurn(a, b, t, ta), nextTurn(b, a, t, tb)];
    const see = sees(a, b, t);
    const [x, y] = [new Side(a, b, t, ta, gap, see, out), new Side(b, a, t, tb, gap, see, back)];
    x.back = y; y.back = x;
    return [x, y];
  }

  /** The other one, and whether that could shoot this one after a move. */
  get id(): string { return this.back.unit.id; }
  get seen(): boolean { return this.back.could; }

  /** What its guns do right now. */
  private now(foe: Side): number {
    const guns = gunsAt(this.unit, foe.unit, this.tie);
    return this.sees && guns !== null && !(foe.hidden && this.gap > 15) ? share(volley(this.unit, foe.unit, this.gap, foe.hidden || covered(foe.unit, this.t), guns).mean, foe.unit) : 0;
  }

  /** Written when somebody reads it: who scores one unit's move reads that unit's cards only. */
  get card(): Float32Array {
    if (this.written) return this.written;
    const it = this.back;
    const { unit: a, t, gap, shot, kill } = this;
    const b = it.unit;
    const [now, itsNow] = [this.now(it), it.now(this)];
    open('foe'); group = 'foe';
    far('gap', gap); towards(a, b, t, rings(a, b));
    flag('engaged', gap <= ENGAGED / PX); flag('stuck', this.tie === 'stuck'); flag('itStuck', it.tie === 'stuck'); flag('held', this.tie === 'held'); flag('sees', this.sees);
    flag('could', this.could); put('couldAt', this.could ? Math.exp(-shot / 12) : 0); flag('itCould', it.could); put('itCouldAt', it.could ? Math.exp(-it.shot / 12) : 0);
    flag('itHidden', it.hidden); flag('hidden', this.hidden); flag('itCovered', covered(b, t)); flag('within15', gap <= 15);
    put('shootNow', now); put('itShootsNow', itsNow); put('shoot', this.shoot); put('itShoots', it.shoot); put('melee', this.melee); put('itMelee', it.melee);
    put('charge', this.out.reach); put('itCharge', it.out.reach); put('kill', kill); put('killed', it.kill); put('trade', kill * (b.stats.points / 300) - it.kill * (a.stats.points / 300));
    brief(b);
    return (this.written = close());
  }
}

const foeLinks = new WeakMap<Body, WeakMap<Body, Side[]>>();
/** `a` and an enemy `b`. `ta`, `tb`: how being engaged ties each of them. */
function foeLink(a: Body, b: Body, t: Table, ta: Tie, tb: Tie): Side {
  let m = foeLinks.get(a);
  if (!m) foeLinks.set(a, (m = new WeakMap()));
  let l = m.get(b);
  if (!l) m.set(b, (l = []));
  for (const x of l) if (x.tie === ta && x.back.tie === tb) return x;
  const [one, two] = Side.pair(a, b, t, ta, tb);
  l.push(one);
  let back = foeLinks.get(b);
  if (!back) foeLinks.set(b, (back = new WeakMap()));
  const k = back.get(a);
  if (k) k.push(two); else back.set(a, [two]);
  return one;
}

/** A friend's card, and the same one with something in the way of an enemy. */
interface FriendLink { readonly gap: number; readonly card: Float32Array; /** Where on the card the screen is. */ readonly screens: number; front: Body | null; screened: Float32Array }
const friendLinks = new WeakMap<Body, WeakMap<Body, FriendLink>>();
const APART = ['dx', 'dy', 'middles', ...RINGS.flatMap((r) => [`mine${r}`, `its${r}`])];
function friendLink(a: Body, b: Body, t: Table): FriendLink {
  let m = friendLinks.get(a);
  if (!m) friendLinks.set(a, (m = new WeakMap()));
  let l = m.get(b);
  if (l) return l;
  const aboard = a.inside === b.id || b.inside === a.id;
  const near = bothOn(a, b);
  const gap = near ? bodyGap(a, b) / PX : aboard ? 0 : 60;
  open('friend'); group = 'friend';
  far('gap', gap);
  if (near) towards(a, b, t, rings(a, b)); else for (const n of APART) put(n, 0);
  flag('inIt', a.inside === b.id); flag('carries', b.inside === a.id); put('room', b.stats.capacity / 12);
  // can both be at the same objective next turn?
  let both = 0;
  if (near) { const [x, y] = [claimsOf(a, t), claimsOf(b, t)]; for (let i = 0; i < x.length; i++) both = Math.max(both, Math.exp(-Math.max(0, x[i].inches - a.stats.move, y[i].inches - b.stats.move) / 6)); }
  put('sameObjective', both);
  const screens = at - start;
  put('screens', 0); flag('sees', near && sees(a, b, t)); flag('leads', leads(b));
  brief(b);
  const card = close();
  m.set(b, (l = { gap, card, screens, front: null, screened: card }));
  return l;
}
const leaders = new WeakMap<object, boolean>();
const leads = (b: Body): boolean => { let l = leaders.get(b.stats); if (l === undefined) leaders.set(b.stats, (l = /leader|support/i.test(b.stats.abilities))); return l; };

/** The friend's card for a unit whose nearest enemy is `foe`: does the friend stand between them? */
function screening(l: FriendLink, a: Body, b: Body, foe: Body): Float32Array {
  if (l.front === foe) return l.screened;
  let screen = 0;
  if (centreBetween(a, b, foe)) {
    const [p, q, c] = [centre(a), centre(foe), centre(b)];
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const l2 = dx * dx + dy * dy;
    const k = l2 > 0 ? ((c.x - p.x) * dx + (c.y - p.y) * dy) / l2 : 0;
    if (k > 0.05 && k < 0.95) screen = Math.exp(-hypot(c.x - p.x - k * dx, c.y - p.y - k * dy) / PX / 4);
  }
  l.front = foe;
  l.screened = l.card;
  if (screen > 0) { open('friend'); paste(l.card); pad[start + l.screens] = screen; l.screened = cut(); }
  return l.screened;
}
const bothOn = (a: Body, b: Body): boolean => onTable(a) && onTable(b);

// ── the whole table ─────────────────────────────────────────────────────

export interface UnitCard {
  readonly body: Body;
  readonly card: Float32Array;
  readonly weapons: readonly Float32Array[];
  readonly friends: readonly Float32Array[];
  readonly foes: readonly Float32Array[];
  readonly claims: readonly Float32Array[];
}
const dealt = new WeakMap<Body, Pick<UnitCard, 'friends' | 'foes'>>();
/** The same lists as the last time the unit was asked about when the same cards are in them, so that what was read from them can be kept with them. */
function asBefore(b: Body, friends: readonly Float32Array[], foes: readonly Float32Array[]): Pick<UnitCard, 'friends' | 'foes'> {
  const old = dealt.get(b);
  const same = (x: readonly Float32Array[], y: readonly Float32Array[]): boolean => { if (x.length !== y.length) return false; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false; return true; };
  const now = { friends: old && same(old.friends, friends) ? old.friends : friends, foes: old && same(old.foes, foes) ? old.foes : foes };
  dealt.set(b, now);
  return now;
}
export interface SideCards { readonly units: readonly UnitCard[]; readonly goals: readonly Float32Array[]; readonly areas: readonly Float32Array[]; readonly battle: Float32Array }
export type Cards = Readonly<Record<Seat, SideCards>>;

/** Who holds what, and who can get where: the same for both seats. */
type Ground = Counts & { readonly now: readonly number[] };

/** Turns of its own the seat still has, counting the current one if it is its turn. */
const turnsLeft = (w: World, s: Seat): number => (w.phase < 6 ? 5 : 5 - w.round + (w.turn === s || w.first !== s ? 1 : 0));

const RULES = ['per_objective', 'hold_central', 'hold_new', 'destroyed_min', 'hold_min', 'hold_more', 'hold_enemy_home', 'hold_central_plus_nml', 'hold_central_plus_expansion', 'asset_secured', 'sabotage_per_unit', 'sabotage_per_objective', 'intel_completed', 'intel_tokens_placed',
  'intel_token_on_enemy_home', 'surveilled', 'vanguard_completed', 'vanguard_terrain_area', 'destroyed_started_on_objective', 'destroyed_from_objective', 'destroyed_near_central', 'triangulated_count', 'consecrated_count', 'consecrated_enemy_home', 'decoyed_score', 'decoyed_total_eog',
  'central_operation_markers', 'operation_markers_min', 'sensor_sweep_vp', 'relic_final_marker', 'trapped_score', 'destroyed_in_terrain_area', 'condemned_left', 'destroyed_per_unit', 'killed_more_than_opponent_last_turn', 'no_enemy_markers', 'no_enemy_wholly_in_my_dz', 'per_new_objective', 'quarters'] as const;
export const DECK = ['behind_enemy_lines', 'engage_on_all_fronts', 'area_denial', 'display_of_might', 'storm_hostile_objective', 'defend_stronghold', 'secure_no_mans_land', 'a_tempting_target', 'extend_battle_lines', 'assassination', 'bring_it_down', 'cull_the_horde', 'marked_for_death', 'no_prisoners',
  'overwhelming_force', 'establish_locus', 'cleanse', 'deploy_teleport_homer', 'a_grievous_blow', 'forward_position', 'burden_of_trust', 'centre_ground', 'beacon', 'outflank', 'plunder'] as const;
const PHASES = [0, 6, 7, 8, 9, 10, 11] as const;
const MARKS = ['triangulated', 'consecrated', 'decoyed', 'trapped', 'intel_tokens'] as const;
type Marks = Readonly<Record<(typeof MARKS)[number], readonly string[]>>;
const marked = new WeakMap<World['progress'], Readonly<Record<Seat, Marks>>>();
function marks(w: World, s: Seat, k: (typeof MARKS)[number]): readonly string[] {
  let r = marked.get(w.progress);
  if (!r) {
    const of = (q: Seat): Marks => Object.fromEntries(MARKS.map((x) => [x, Array.isArray(w.progress[q][x]) ? (w.progress[q][x] as unknown[]).map(String) : []])) as unknown as Marks;
    marked.set(w.progress, (r = { 1: of(1), 2: of(2) }));
  }
  return r[s][k];
}

function goalCard(w: World, s: Seat, i: number, g: Ground): Float32Array {
  const t = w.table;
  const o = t.objectives[i];
  const e = other(s);
  const f = turned(t, s);
  open('goal'); group = 'goal';
  put('x', X(t, f, o.at.x)); put('y', Y(t, f, o.at.y)); flag('myHome', o.home === s); flag('foeHome', o.home === e); flag('central', o.central); flag('expansion', o.noMansLand && !o.central);
  flag('mine', g.now[i] === s); flag('its', g.now[i] === e); put('ocOn', g.on[s][i] / 10); put('foeOcOn', g.on[e][i] / 10); put('ocSoon', g.soon[s][i] / 20); put('foeOcSoon', g.soon[e][i] / 20); put('units', g.heads[s][i] / 3); put('foeUnits', g.heads[e][i] / 3);
  flag('heldAtStart', w.heldAtStart[s].includes(o.id)); flag('foeHeldAtStart', w.heldAtStart[e].includes(o.id));
  for (const k of MARKS) { flag(k, marks(w, s, k).includes(o.id)); flag(naming ? `foe_${k}` : k, marks(w, e, k).includes(o.id)); }
  flag('wanted', w.cards[s].some((c) => String(c.mission_data?.objective_id ?? '') === o.id));
  return close();
}

interface Area { readonly id: string; readonly at: Pt; readonly w: number; readonly h: number; readonly dense: boolean; readonly goal: boolean; readonly polys: readonly (readonly Pt[])[] }
const areasOf = new WeakMap<Table, readonly Area[]>();
/** The terrain areas, linked parts together. */
function areas(t: Table): readonly Area[] {
  let r = areasOf.get(t);
  if (!r) {
    const by = new Map<string, { id: string; dense: boolean; polys: (readonly Pt[])[] }>();
    for (const p of t.blockers()) if (p.area) { const a = by.get(p.group) ?? { id: p.id, dense: false, polys: [] }; a.dense ||= p.dense; a.polys.push(p.poly); by.set(p.group, a); }
    r = [...by.values()].map((a) => {
      const pts = a.polys.flat();
      const [x0, x1, y0, y1] = [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];
      const at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
      return { id: a.id, at, w: x1 - x0, h: y1 - y0, dense: a.dense, goal: t.objectives.some((o) => o.areas.length > 0 && hypot(o.at.x - at.x, o.at.y - at.y) < PX * 2), polys: a.polys };
    });
    areasOf.set(t, r);
  }
  return r;
}
/** Which of a side's area cards is the one of this terrain piece (-1: none). */
export function areaAt(t: Table, piece: string): number {
  const group = (id: string): string | undefined => t.blockers().find((p) => p.area && p.id === id)?.group;
  const g = group(piece);
  return g === undefined ? -1 : areas(t).findIndex((a) => group(a.id) === g);
}
const inAreas = new WeakMap<object, readonly number[]>();
/** Share of the unit's models with their middle in each area. */
function areaShare(b: Body, t: Table): readonly number[] {
  let r = inAreas.get(b.spot);
  if (!r) {
    r = areas(t).map((a) => {
      const reach = Math.max(a.w, a.h) / 2;
      let k = 0;
      for (const { base: m } of b.models) if (Math.abs(m.x - a.at.x) <= reach && Math.abs(m.y - a.at.y) <= reach && a.polys.some((p) => inside(m, p))) k++;
      return k / b.models.length;
    });
    inAreas.set(b.spot, r);
  }
  return r;
}
function inside(p: Pt, poly: readonly Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = [poly[i], poly[j]]; if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit; }
  return hit;
}

/** What stands in each terrain area, by seat: units, points and objective control, each unit for the share of it that is there. */
interface Crowded { readonly units: number[]; readonly points: number[]; readonly oc: number[] }
function crowdOf(on: readonly Body[], t: Table): Crowded {
  const none = areas(t).map(() => 0);
  const r: Crowded = { units: [...none], points: [...none], oc: [...none] };
  for (const b of on) { const there = areaShare(b, t); for (let i = 0; i < there.length; i++) { const x = there[i]; if (x > 0) { r.units[i] += x; r.points[i] += b.stats.points * x; r.oc[i] += b.oc * x; } } }
  return r;
}

function areaCard(w: World, s: Seat, i: number, mine: Crowded, its: Crowded): Float32Array {
  const t = w.table;
  const a = areas(t)[i];
  const f = turned(t, s);
  open('area'); group = 'area';
  put('x', X(t, f, a.at.x)); put('y', Y(t, f, a.at.y)); put('wide', a.w / PX / 12); put('deep', a.h / PX / 12); flag('dense', a.dense); flag('objective', a.goal); flag('marker', w.markers.includes(a.id));
  put('mineUnits', mine.units[i] / 2); put('minePoints', mine.points[i] / 300); put('mineOc', mine.oc[i] / 10);
  put('foeUnits', its.units[i] / 2); put('foePoints', its.points[i] / 300); put('foeOc', its.oc[i] / 10);
  return close();
}

const ruled = new WeakMap<World['primary'], Map<string, readonly number[]>>();
/** What each rule of the seat's primary mission still pays this round. */
function rulesOf(w: World, s: Seat): readonly number[] {
  let m = ruled.get(w.primary);
  if (!m) ruled.set(w.primary, (m = new Map()));
  const key = `${s}|${w.round}`;
  let r = m.get(key);
  if (!r) {
    m.set(key, (r = RULES.map((k) => {
      let v = 0;
      for (const x of w.primary[s]) if (x.type === k && w.round <= Number(x.rounds?.[1] ?? 5)) v += Number(x.vp ?? x.vp_per ?? 3);
      return v;
    })));
  }
  return r;
}

function battleCard(w: World, s: Seat, g: Ground, all: readonly Body[]): Float32Array {
  const e = other(s);
  open('battle'); group = 'battle';
  put('round', w.round / 5);
  for (const p of PHASES) flag(naming ? `phase${p}` : '', (w.phase < 6 ? 0 : w.phase) === p);
  flag('myTurn', w.turn === s); flag('iGoFirst', w.first === s); put('turnsLeft', turnsLeft(w, s) / 5); put('foeTurnsLeft', turnsLeft(w, e) / 5);
  const lead = (w.vp[s] - w.vp[e]) / 20;
  put('lead', lead); put('leadLate', lead * (w.round / 5) ** 2);
  for (const [n, o] of [['my', s], ['foe', e]] as const) {
    const say = (name: string, x: number): void => put(naming ? `${n}${name}` : name, x);
    const own = all.filter((b) => b.owner === o);
    const total = (f: (b: Body) => number): number => own.reduce((x, b) => x + f(b), 0);
    say('Vp', w.vp[o] / 50); say('Cp', w.cp[o] / 5); say('Kills', w.kills[o] / 3); say('Held', g.now.filter((x) => x === o).length / 5); say('HeldAtStart', w.heldAtStart[o].length / 5);
    say('Units', own.length / 15); say('Points', total((b) => (b.stats.points * b.wounds) / b.stats.startWounds) / 2000); say('Reserve', total((b) => (b.where === 'reserves' ? b.stats.points : 0)) / 1000); say('Oc', total((b) => b.oc) / 50);
    say('CardCount', w.cards[o].length / 3); say('UsedTurn', w.used[o].turn / 3); say('Used', w.used[o].battle / 10);
    say('OperationMarkers', Number(w.progress[o].operation_markers ?? 0) / 4);
    for (const k of MARKS) say(naming ? `_${k}` : k, marks(w, o, k).length / 4);
  }
  group = 'mission';
  for (const [n, o] of [['my', s], ['foe', e]] as const) rulesOf(w, o).forEach((v, i) => put(naming ? `${n}_${RULES[i]}` : n, v / 5));
  group = 'secondary';
  for (const k of DECK) { const c = w.cards[s].find((x: Dict) => String(x.id) === k); flag(k, c !== undefined); put(naming ? `${k}_vp` : k, c ? cardValue(c, w, s, g.now) / 5 : 0); }
  return close();
}

const RINGS2 = { friend: [3, 6, 9, 12], foe: [3, 6, 9, 12, 18, 24] } as const;
const WITHIN = { friend: RINGS2.friend.map((r) => `within${r}`), foe: RINGS2.foe.map((r) => `within${r}`) };
/** How many of them are within each of the distances. */
function putWithin(all: readonly { readonly gap: number }[], rings: readonly number[], names: readonly string[]): void {
  for (let i = 0; i < rings.length; i++) { let n = 0; for (const l of all) if (l.gap <= rings[i]) n++; put(names[i], n / 4); }
}

/** Every card of a position. */
export function cardsOf(w: World): Cards {
  const d = dealer(w);
  return { 1: d.side(1), 2: d.side(2) };
}

/** What a unit's cards say about each enemy, in short: for the card of a move. */
export interface Ties { readonly foes: readonly { readonly id: string; readonly gap: number; readonly sees: boolean; readonly could: boolean; readonly seen: boolean }[]; readonly friends: readonly { readonly id: string; readonly gap: number }[]; readonly on: readonly boolean[] }
/** Cards one at a time: an imagined move changes the cards of one unit most, and a model that scores moves reads only that one. */
export interface Dealer { readonly unit: (b: Body) => UnitCard; readonly side: (s: Seat) => SideCards; readonly ties: (b: Body) => Ties }
export function dealer(w: World): Dealer {
  const t = w.table;
  const scene = sceneOf(w);
  const { all, on, now } = scene;
  const g: Ground = { ...scene.ground, now };
  const fights = fightsOf(w, 1);
  /** The last unit asked about: the card of its move wants the same as its own. */
  let last: { readonly of: Body; readonly foes: readonly Side[] } | null = null;
  /** What the unit has against every enemy on the table, in their order; `back` of each: what that enemy has against it. */
  const against = (b: Body): readonly Side[] => {
    if (last?.of !== b) last = { of: b, foes: onTable(b) ? on[other(b.owner)].map((x) => foeLink(b, x, t, fights.tie(b, x), fights.tie(x, b))) : [] };
    return last.foes;
  };
  const claim = (b: Body, c: Claim, i: number, mine: number): Float32Array => {
    const o = t.objectives[i];
    const s = b.owner;
    const e = other(s);
    open('claim'); group = 'claim';
    far('gap', c.inches); flag('on', c.inches <= 0); put('oc', mine / 10); flag('normal', c.inches <= b.stats.move); flag('advance', c.inches <= b.stats.move + 3.5); flag('charge', c.inches <= b.stats.move + 7); flag('twoTurns', c.inches <= b.stats.move * 2);
    flag('myHome', o.home === s); flag('foeHome', o.home === e); flag('central', o.central); flag('expansion', o.noMansLand && !o.central); flag('mine', now[i] === s); flag('its', now[i] === e);
    put('others', (g.on[s][i] - mine) / 10); put('foeOc', g.on[e][i] / 10); put('foeSoon', g.soon[e][i] / 20); put('mineSoon', g.soon[s][i] / 20); flag('decides', g.on[s][i] > g.on[e][i] && g.on[s][i] - mine <= g.on[e][i]);
    flag('heldAtStart', w.heldAtStart[s].includes(o.id));
    return close();
  };
  const unit = (b: Body): UnitCard => {
    const s = b.owner;
    const here = onTable(b);
    const foes = against(b);
    const them = on[other(s)];
    let near = -1;
    for (let i = 0; i < foes.length; i++) if (near < 0 || foes[i].gap < foes[near].gap) near = i;
    const front = near < 0 ? null : them[near];
    const friends: FriendLink[] = [];
    const friendCards: Float32Array[] = [];
    // the nearest friend, character and transport
    let [mate, character, transport] = [60, 60, 60];
    for (const x of all) {
      if (x.owner !== s || x === b || !(bothOn(b, x) || x.inside === b.id || b.inside === x.id)) continue;
      const l = friendLink(b, x, t);
      friends.push(l);
      friendCards.push(front ? screening(l, b, x, front) : l.card);
      if (l.gap < mate) mate = l.gap;
      if (l.gap < character && has(x, 'CHARACTER')) character = l.gap;
      if (l.gap < transport && x.stats.capacity > 0) transport = l.gap;
    }
    const src = standsAs(b, w);
    const goals = src ? claimsOf(src, t).map((c, i) => claim(b, c, i, src === b ? c.oc : 0)) : [];
    // the card itself: what never changes, where it is, and the two put together with everybody else
    const [own, spot] = [self(b), place(b, w)];
    open('unit'); paste(own); paste(spot);
    group = 'friends';
    putWithin(friends, RINGS2.friend, WITHIN.friend);
    far('nearest', mate); far('character', character); far('transport', transport); flag('alone', here && !friends.some((l) => l.gap <= 9));
    group = 'foes';
    putWithin(foes, RINGS2.foe, WITHIN.foe);
    far('nearest', near < 0 ? 60 : foes[near].gap);
    // the enemy that is expected to hurt it most, and the one it can take most points from
    let [threat, prey, most, worth] = [-1, -1, 0, 0];
    let [seen, couldBeSeen, couldSee, fights] = [0, 0, 0, 0];
    let [shoot, melee, lives] = [0, 0, 1];
    let [kill, shoots, strikes] = [0, 0, 0];
    for (let i = 0; i < foes.length; i++) {
      const [l, it] = [foes[i], foes[i].back];
      const [hurts, takes] = [it.shoot + it.melee, l.shoot + l.melee];
      if (hurts > most) { most = hurts; threat = i; }
      if (takes > 0) { const v = Math.min(1, takes) * them[i].stats.points; if (prey < 0 || v > worth) { prey = i; worth = v; } }
      if (l.sees) seen++; if (it.could) couldBeSeen++; if (l.could) couldSee++; if (l.gap <= ENGAGED / PX) fights++;
      shoot += it.shoot; melee += it.melee; lives *= 1 - it.kill;
      if (l.kill > kill) kill = l.kill; if (l.shoot > shoots) shoots = l.shoot; if (l.melee > strikes) strikes = l.melee;
    }
    far('mostDangerous', threat < 0 ? 60 : foes[threat].gap); far('bestTarget', prey < 0 ? 60 : foes[prey].gap);
    put('seeIt', seen / 6); put('couldSeeIt', couldBeSeen / 6); put('itCouldSee', couldSee / 6); put('engagedWith', fights / 2);
    group = 'faces';
    const cap = (x: number): number => Math.min(2, x);
    put('shoot', cap(shoot)); put('melee', cap(melee)); put('all', cap(shoot + melee)); put('worst', cap(most)); put('destroyed', 1 - lives);
    group = 'offers';
    put('best', prey < 0 ? 0 : cap(foes[prey].shoot + foes[prey].melee)); put('bestWorth', worth / 300); put('kill', kill);
    put('shoots', shoots); put('fights', strikes);
    group = 'time';
    put('round', w.round / 5); flag('myTurn', w.turn === s); put('turnsLeft', turnsLeft(w, s) / 5); put('phase', Math.max(0, w.phase - 5) / 6); flag('beforeMove', w.phase <= 7); flag('beforeShooting', w.phase <= 8); flag('beforeCharge', w.phase <= 9);
    const card = close();
    return { body: b, card, weapons: weaponsOf(b), ...asBefore(b, friendCards, foes.map((l) => l.card)), claims: goals };
  };
  let crowds: Record<Seat, Crowded> | null = null;
  const side = (s: Seat): SideCards => {
    const { [s]: mine, [other(s)]: its } = (crowds ??= { 1: crowdOf(on[1], t), 2: crowdOf(on[2], t) });
    return { units: all.filter((b) => b.owner === s).map(unit), goals: t.objectives.map((_o, i) => goalCard(w, s, i, g)), areas: areas(t).map((_a, i) => areaCard(w, s, i, mine, its)), battle: battleCard(w, s, g, all) };
  };
  const ties = (b: Body): Ties => ({
    foes: against(b),
    friends: onTable(b) ? on[b.owner].filter((x) => x !== b).map((x) => ({ id: x.id, gap: friendLink(b, x, t).gap })) : [],
    on: onTable(b) ? claimsOf(b, t).map((c) => c.inches <= 0) : t.objectives.map(() => false),
  });
  return { unit, side, ties };
}

/** A friend is worth asking about the screen only when it is nearer to the enemy than the unit is. */
function centreBetween(a: Body, b: Body, foe: Body): boolean {
  if (!bothOn(a, b)) return false;
  const [p, q, c] = [centre(a), centre(foe), centre(b)];
  const d = hypot(q.x - p.x, q.y - p.y);
  return hypot(c.x - p.x, c.y - p.y) < d && hypot(c.x - q.x, c.y - q.y) < d;
}
