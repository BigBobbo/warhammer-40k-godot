// The cards of the general models (.llm/new-ai-general-inputs.md): what the players can see on the table, as numbers. One card
// for every unit, weapon, pair of units, objective and terrain area, however many there are, and never a name of a unit, army
// or weapon. A unit's card is written from the side of its owner: "my" zone, "my" friends, and the board turned so that the
// owner deploys at the top; so the same card serves whichever seat is asking.
import { chanceToLose } from '../facts/attack.ts';
import type { Damage, Target, Weapon } from '../facts/attack.ts';
import { closestShot, SAFE } from '../facts/danger.ts';
import { mean } from '../facts/dice.ts';
import { PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import type { Table } from '../facts/table.ts';
import { bestVolley, bodyGap, covered, ENGAGED, engaged, gunsAt, hidden, meleeChoice, nextTurn, sees, tieOf, volley } from '../facts/threat.ts';
import type { Tie } from '../facts/threat.ts';
import { centre, has, isAircraft, isBig, onTable } from '../facts/world.ts';
import type { Body, Carried, World } from '../facts/world.ts';
import { cardValue } from '../judge/cards.ts';
import { controller } from '../judge/index.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';

export type Kind = 'weapon' | 'unit' | 'friend' | 'foe' | 'claim' | 'goal' | 'area' | 'battle';
/** The names of the numbers on each kind of card, "group.name", in order. Known once a card of the kind has been written. */
export const NAMES: Record<Kind, string[]> = { weapon: [], unit: [], friend: [], foe: [], claim: [], goal: [], area: [], battle: [] };
const done = new Set<Kind>();
const pad = new Float32Array(1024);
let at = 0;
let kind: Kind = 'unit';
let naming = false;
let group = '';
const open = (k: Kind): void => { at = 0; kind = k; naming = !done.has(k); };
const put = (name: string, x: number): void => { pad[at++] = x === x && x !== Infinity && x !== -Infinity ? x : 0; if (naming) NAMES[kind].push(`${group}.${name}`); };
const flag = (name: string, x: boolean): void => put(name, x ? 1 : 0);
const close = (): Float32Array => { done.add(kind); return pad.slice(0, at); };
/** An inch distance twice: plain, and in a way that tells near from very near. */
const far = (name: string, inches: number): void => { const d = Math.min(inches, 60); put(name, d / 24); put(`${name}Near`, Math.exp(-d / 6)); };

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
  r = pad.slice(0, at);
  selves.set(b.core, r);
  return r;
}

/** Where the unit is: itself, or the transport it sits in. */
const standsAs = (b: Body, w: World): Body | null => { const s = b.where === 'embarked' && b.inside ? w.bodies.get(b.inside) : b; return s && onTable(s) ? s : null; };

interface Claim { readonly inches: number; readonly oc: number }
const claims = new WeakMap<Body, readonly Claim[]>();
/** For every objective: inches to being within range of it, and the objective control it has there. */
function claimOf(b: Body, t: Table): readonly Claim[] {
  let r = claims.get(b);
  if (!r) {
    r = t.objectives.map((o) => {
      let g = Infinity;
      let oc = 0;
      for (const m of b.models) { const d = t.toObjective(m.base, o); if (d < g) g = d; if (d <= 0) oc += m.oc; }
      return { inches: g / PX, oc: b.shocked ? 0 : oc };
    });
    claims.set(b, r);
  }
  return r;
}

const places = new WeakMap<Body, Float32Array>();
/** Where it stands and what it has done: its own, whatever the others do. */
function place(b: Body, w: World): Float32Array {
  const src = standsAs(b, w);
  const keep = src === b;
  let r = keep ? places.get(b) : undefined;
  if (r) return r;
  const t = w.table;
  const f = turned(t, b.owner);
  open('unit'); const from = at;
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
  far('toMiddle', c ? Math.hypot(c.x - t.width / 2, c.y - t.height / 2) / PX : 60);
  group = 'terrain';
  const [some, all, dense, wholly] = src ? [src.models.some((m) => t.inTerrain(m.base)), src.models.every((m) => t.inTerrain(m.base)), src.models.some((m) => t.inTerrain(m.base, true)), src.models.every((m) => t.inTerrain(m.base, true))] : [false, false, false, false];
  flag('partly', some); flag('wholly', all); flag('dense', dense); flag('whollyDense', wholly); flag('cover', keep && covered(b, t)); flag('hidden', keep && hidden(b, t)); flag('revealed', b.revealed);
  group = 'now';
  const g = b.flags;
  put('oc', b.oc / 10); flag('shocked', b.shocked);
  for (const [n, k] of [['moved', 'moved'], ['advanced', 'advanced'], ['fellBack', 'fell_back'], ['stoodStill', 'remained_stationary'], ['shot', 'has_shot'], ['charged', 'charged_this_turn'], ['fought', 'has_fought'], ['wasCharged', 'has_been_charged'],
    ['arrived', 'arrived_from_reserves'], ['acts', 'performed_action'], ['noCharge', 'cannot_charge'], ['noShoot', 'cannot_shoot'], ['noMove', 'cannot_move'], ['noAction', 'cannot_start_action'], ['oneShotGone', 'one_shot_fired'], ['fightsFirstNow', 'fights_first'],
    ['riled', 'waaagh_active'], ['coverNow', 'effect_cover']] as const) flag(n, Boolean(g[k]));
  r = pad.slice(from, at);
  if (keep) places.set(b, r);
  return r;
}

// ── two units ───────────────────────────────────────────────────────────

/** What one unit is to another: the card, and the numbers the unit's own card adds up. */
export interface Link {
  readonly card: Float32Array;
  readonly gap: number;
  readonly tie: Tie;
  readonly sees: boolean;
  /** Could shoot it after a move. */
  readonly could: boolean;
  /** Share of the other unit it is expected to take in a turn of its own. */
  readonly shoot: number;
  readonly melee: number;
  readonly kill: number;
}
const RINGS = [2, 6, 12, 24] as const;
const ringed = new WeakMap<Body, WeakMap<Body, readonly number[]>>();
/** Share of the models of `a` that are within 2, 6, 12 and 24 inches of any model of `b`. */
function rings(a: Body, b: Body): readonly number[] {
  let m = ringed.get(a);
  if (!m) ringed.set(a, (m = new WeakMap()));
  let r = m.get(b);
  if (!r) {
    const near = (x: Body, y: Body): number[] => {
      const k = [0, 0, 0, 0];
      for (const p of x.models) {
        let d = Infinity;
        for (const q of y.models) { const e = Math.hypot(p.base.x - q.base.x, p.base.y - q.base.y) - p.base.r - q.base.r; if (e < d) d = e; }
        for (let i = 0; i < 4; i++) if (d <= RINGS[i] * PX) k[i] += 1 / x.models.length;
      }
      return k;
    };
    m.set(b, (r = near(a, b)));
  }
  return r;
}

/** In short what the other unit is. */
function brief(b: Body): void {
  const s = b.stats;
  put('points', s.points / 300); put('wounds', b.wounds / 20); put('left', b.wounds / s.startWounds); put('toughness', s.toughness / 10); put('armour', (7 - Math.min(s.save, s.invuln || 7)) / 6);
  put('move', s.move / 12); put('oc', b.oc / 10); flag('big', isBig(b)); flag('foot', has(b, 'INFANTRY')); flag('character', has(b, 'CHARACTER')); flag('air', isAircraft(b)); flag('shocked', b.shocked);
}

function towards(a: Body, b: Body, t: Table): void {
  const f = turned(t, a.owner);
  const [p, q] = [centre(a), centre(b)];
  const s = f.flip ? -1 : 1;
  put('dx', (s * (q.x - p.x)) / PX / 24); put('dy', (s * (q.y - p.y)) / PX / 24); put('middles', Math.hypot(q.x - p.x, q.y - p.y) / PX / 24);
  const [x, y] = [rings(a, b), rings(b, a)];
  RINGS.forEach((r, i) => { put(`mine${r}`, x[i]); put(`its${r}`, y[i]); });
}

const foeLinks = new WeakMap<Body, WeakMap<Body, Link[]>>();
const share = (d: number, b: Body): number => Math.min(1.5, d / b.wounds);
/** `a` and an enemy `b`. `ta`, `tb`: how being engaged ties each of them. */
function foeLink(a: Body, b: Body, t: Table, ta: Tie, tb: Tie): Link {
  let m = foeLinks.get(a);
  if (!m) foeLinks.set(a, (m = new WeakMap()));
  let l = m.get(b);
  if (!l) m.set(b, (l = []));
  const had = l.find((x) => x.tie === ta && (x as Link & { back: Tie }).back === tb);
  if (had) return had;
  const gap = bodyGap(a, b) / PX;
  const [out, back] = [nextTurn(a, b, t, ta), nextTurn(b, a, t, tb)];
  const see = sees(a, b, t);
  const [hid, mineHid] = [hidden(b, t), hidden(a, t)];
  const shotFrom = closestShot(a, b, t);
  const shotAt = closestShot(b, a, t);
  const guns = gunsAt(a, b, ta);
  const now = see && guns !== null && !(hid && gap > 15) ? share(volley(a, b, gap, hid || covered(b, t), guns).mean, b) : 0;
  const itsGuns = gunsAt(b, a, tb);
  const itsNow = see && itsGuns !== null && !(mineHid && gap > 15) ? share(volley(b, a, gap, mineHid || covered(a, t), itsGuns).mean, a) : 0;
  const both = (x: { shoot: Damage; melee: Damage }): Damage => ({ mean: x.shoot.mean + x.melee.mean, variance: x.shoot.variance + x.melee.variance });
  const [kill, killed] = [chanceToLose(both(out), b.wounds), chanceToLose(both(back), a.wounds)];
  open('foe'); group = 'foe';
  far('gap', gap); towards(a, b, t);
  flag('engaged', gap <= ENGAGED / PX); flag('stuck', ta === 'stuck'); flag('itStuck', tb === 'stuck'); flag('held', ta === 'held'); flag('sees', see);
  flag('could', shotFrom !== SAFE); put('couldAt', shotFrom === SAFE ? 0 : Math.exp(-shotFrom / 12)); flag('itCould', shotAt !== SAFE); put('itCouldAt', shotAt === SAFE ? 0 : Math.exp(-shotAt / 12));
  flag('itHidden', hid); flag('hidden', mineHid); flag('itCovered', covered(b, t)); flag('within15', gap <= 15);
  put('shootNow', now); put('itShootsNow', itsNow); put('shoot', share(out.shoot.mean, b)); put('itShoots', share(back.shoot.mean, a)); put('melee', share(out.melee.mean, b)); put('itMelee', share(back.melee.mean, a));
  put('charge', out.reach); put('itCharge', back.reach); put('kill', kill); put('killed', killed); put('trade', kill * (b.stats.points / 300) - killed * (a.stats.points / 300));
  brief(b);
  const link = { card: close(), gap, tie: ta, back: tb, sees: see, could: shotFrom !== SAFE, shoot: share(out.shoot.mean, b), melee: share(out.melee.mean, b), kill };
  l.push(link);
  return link;
}

const friendLinks = new WeakMap<Body, WeakMap<Body, Link>>();
function friendLink(a: Body, b: Body, w: World, foe: Body | null): Link {
  const t = w.table;
  const aboard = a.inside === b.id || b.inside === a.id;
  const near = bothOn(a, b);
  let m = friendLinks.get(a);
  if (!m) friendLinks.set(a, (m = new WeakMap()));
  let l = foe ? undefined : m.get(b);
  if (l) return l;
  const gap = near ? bodyGap(a, b) / PX : aboard ? 0 : 60;
  open('friend'); group = 'friend';
  far('gap', gap);
  if (near) towards(a, b, t); else for (const n of ['dx', 'dy', 'middles', 'mine2', 'its2', 'mine6', 'its6', 'mine12', 'its12', 'mine24', 'its24']) put(n, 0);
  flag('inIt', a.inside === b.id); flag('carries', b.inside === a.id); put('room', b.stats.capacity / 12);
  // can both be at the same objective next turn?
  let both = 0;
  if (near) { const [x, y] = [claimOf(a, t), claimOf(b, t)]; for (let i = 0; i < x.length; i++) both = Math.max(both, Math.exp(-Math.max(0, x[i].inches - a.stats.move, y[i].inches - b.stats.move) / 6)); }
  put('sameObjective', both);
  // does it stand between the unit and the nearest enemy?
  let screen = 0;
  if (near && foe && foe.id !== b.id) {
    const [p, q, c] = [centre(a), centre(foe), centre(b)];
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const l2 = dx * dx + dy * dy;
    const k = l2 > 0 ? ((c.x - p.x) * dx + (c.y - p.y) * dy) / l2 : 0;
    if (k > 0.05 && k < 0.95) screen = Math.exp(-Math.hypot(c.x - p.x - k * dx, c.y - p.y - k * dy) / PX / 4);
  }
  put('screens', screen); flag('sees', near && sees(a, b, t)); flag('leads', /leader|support/i.test(b.stats.abilities));
  brief(b);
  l = { card: close(), gap, tie: 'free', sees: false, could: false, shoot: 0, melee: 0, kill: 0 };
  if (!foe) m.set(b, l);
  return l;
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
export interface SideCards { readonly units: readonly UnitCard[]; readonly goals: readonly Float32Array[]; readonly areas: readonly Float32Array[]; readonly battle: Float32Array }
export type Cards = Readonly<Record<Seat, SideCards>>;

/** Turns of its own the seat still has, counting the current one if it is its turn. */
const turnsLeft = (w: World, s: Seat): number => (w.phase < 6 ? 5 : 5 - w.round + (w.turn === s || w.first !== s ? 1 : 0));

/** Who holds what, and who can get where: the same for both seats. */
interface Ground { readonly now: readonly number[]; readonly on: Record<Seat, number[]>; readonly soon: Record<Seat, number[]>; readonly heads: Record<Seat, number[]> }
function groundOf(w: World): Ground {
  const zero = (): Record<Seat, number[]> => ({ 1: w.table.objectives.map(() => 0), 2: w.table.objectives.map(() => 0) });
  const g: Ground = { now: w.table.objectives.map((o) => controller(w, o)), on: zero(), soon: zero(), heads: zero() };
  for (const b of w.bodies.values()) if (onTable(b)) claimOf(b, w.table).forEach((c, i) => {
    if (c.inches <= 0) { g.on[b.owner][i] += c.oc; g.heads[b.owner][i] += 1; }
    if (c.inches <= b.stats.move) g.soon[b.owner][i] += b.oc;
  });
  return g;
}

const RULES = ['per_objective', 'hold_central', 'hold_new', 'destroyed_min', 'hold_min', 'hold_more', 'hold_enemy_home', 'hold_central_plus_nml', 'hold_central_plus_expansion', 'asset_secured', 'sabotage_per_unit', 'sabotage_per_objective', 'intel_completed', 'intel_tokens_placed',
  'intel_token_on_enemy_home', 'surveilled', 'vanguard_completed', 'vanguard_terrain_area', 'destroyed_started_on_objective', 'destroyed_from_objective', 'destroyed_near_central', 'triangulated_count', 'consecrated_count', 'consecrated_enemy_home', 'decoyed_score', 'decoyed_total_eog',
  'central_operation_markers', 'operation_markers_min', 'sensor_sweep_vp', 'relic_final_marker', 'trapped_score', 'destroyed_in_terrain_area', 'condemned_left', 'destroyed_per_unit', 'killed_more_than_opponent_last_turn', 'no_enemy_markers', 'no_enemy_wholly_in_my_dz', 'per_new_objective', 'quarters'] as const;
const DECK = ['behind_enemy_lines', 'engage_on_all_fronts', 'area_denial', 'display_of_might', 'storm_hostile_objective', 'defend_stronghold', 'secure_no_mans_land', 'a_tempting_target', 'extend_battle_lines', 'assassination', 'bring_it_down', 'cull_the_horde', 'marked_for_death', 'no_prisoners',
  'overwhelming_force', 'establish_locus', 'cleanse', 'deploy_teleport_homer', 'a_grievous_blow', 'forward_position', 'burden_of_trust', 'centre_ground', 'beacon', 'outflank', 'plunder'] as const;
const MARKS = ['triangulated', 'consecrated', 'decoyed', 'trapped', 'intel_tokens'] as const;
const marks = (w: World, s: Seat, k: string): string[] => (Array.isArray(w.progress[s][k]) ? (w.progress[s][k] as unknown[]).map(String) : []);

function goalCard(w: World, s: Seat, i: number, g: Ground): Float32Array {
  const t = w.table;
  const o = t.objectives[i];
  const e = other(s);
  const f = turned(t, s);
  open('goal'); group = 'goal';
  put('x', X(t, f, o.at.x)); put('y', Y(t, f, o.at.y)); flag('myHome', o.home === s); flag('foeHome', o.home === e); flag('central', o.central); flag('expansion', o.noMansLand && !o.central);
  flag('mine', g.now[i] === s); flag('its', g.now[i] === e); put('ocOn', g.on[s][i] / 10); put('foeOcOn', g.on[e][i] / 10); put('ocSoon', g.soon[s][i] / 20); put('foeOcSoon', g.soon[e][i] / 20); put('units', g.heads[s][i] / 3); put('foeUnits', g.heads[e][i] / 3);
  flag('heldAtStart', w.heldAtStart[s].includes(o.id)); flag('foeHeldAtStart', w.heldAtStart[e].includes(o.id));
  for (const k of MARKS) { flag(k, marks(w, s, k).includes(o.id)); flag(`foe_${k}`, marks(w, e, k).includes(o.id)); }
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
      return { id: a.id, at, w: x1 - x0, h: y1 - y0, dense: a.dense, goal: t.objectives.some((o) => o.areas.length > 0 && Math.hypot(o.at.x - at.x, o.at.y - at.y) < PX * 2), polys: a.polys };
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

function areaCard(w: World, s: Seat, i: number, on: readonly Body[]): Float32Array {
  const t = w.table;
  const a = areas(t)[i];
  const f = turned(t, s);
  open('area'); group = 'area';
  put('x', X(t, f, a.at.x)); put('y', Y(t, f, a.at.y)); put('wide', a.w / PX / 12); put('deep', a.h / PX / 12); flag('dense', a.dense); flag('objective', a.goal); flag('marker', w.markers.includes(a.id));
  const sum = (o: Seat, g: (b: Body) => number): number => on.reduce((x, b) => (b.owner === o ? x + g(b) * areaShare(b, t)[i] : x), 0);
  for (const [n, o] of [['mine', s], ['foe', other(s)]] as const) { put(`${n}Units`, sum(o, () => 1) / 2); put(`${n}Points`, sum(o, (b) => b.stats.points) / 300); put(`${n}Oc`, sum(o, (b) => b.oc) / 10); }
  return close();
}

function battleCard(w: World, s: Seat, g: Ground): Float32Array {
  const e = other(s);
  open('battle'); group = 'battle';
  put('round', w.round / 5);
  for (const p of [0, 6, 7, 8, 9, 10, 11]) flag(`phase${p}`, (w.phase < 6 ? 0 : w.phase) === p);
  flag('myTurn', w.turn === s); flag('iGoFirst', w.first === s); put('turnsLeft', turnsLeft(w, s) / 5); put('foeTurnsLeft', turnsLeft(w, e) / 5);
  const lead = (w.vp[s] - w.vp[e]) / 20;
  put('lead', lead); put('leadLate', lead * (w.round / 5) ** 2);
  const all = [...w.bodies.values()];
  for (const [n, o] of [['my', s], ['foe', e]] as const) {
    const own = all.filter((b) => b.owner === o);
    const total = (f: (b: Body) => number): number => own.reduce((x, b) => x + f(b), 0);
    put(`${n}Vp`, w.vp[o] / 50); put(`${n}Cp`, w.cp[o] / 5); put(`${n}Kills`, w.kills[o] / 3); put(`${n}Held`, g.now.filter((x) => x === o).length / 5); put(`${n}HeldAtStart`, w.heldAtStart[o].length / 5);
    put(`${n}Units`, own.length / 15); put(`${n}Points`, total((b) => (b.stats.points * b.wounds) / b.stats.startWounds) / 2000); put(`${n}Reserve`, total((b) => (b.where === 'reserves' ? b.stats.points : 0)) / 1000); put(`${n}Oc`, total((b) => b.oc) / 50);
    put(`${n}CardCount`, w.cards[o].length / 3); put(`${n}UsedTurn`, w.used[o].turn / 3); put(`${n}Used`, w.used[o].battle / 10);
    put(`${n}OperationMarkers`, Number(w.progress[o].operation_markers ?? 0) / 4);
    for (const k of MARKS) put(`${n}_${k}`, marks(w, o, k).length / 4);
  }
  group = 'mission';
  for (const [n, o] of [['my', s], ['foe', e]] as const) for (const k of RULES) {
    let v = 0;
    for (const r of w.primary[o]) if (r.type === k && w.round <= Number(r.rounds?.[1] ?? 5)) v += Number(r.vp ?? r.vp_per ?? 3);
    put(`${n}_${k}`, v / 5);
  }
  group = 'secondary';
  for (const k of DECK) { const c = w.cards[s].find((x: Dict) => String(x.id) === k); flag(k, c !== undefined); put(`${k}_vp`, c ? cardValue(c, w, s, g.now) / 5 : 0); }
  return close();
}

const RINGS2 = { friend: [3, 6, 9, 12], foe: [3, 6, 9, 12, 18, 24] } as const;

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
  const all = [...w.bodies.values()];
  const table = all.filter(onTable);
  const g = groundOf(w);
  const on = { 1: table.filter((b) => b.owner === 1), 2: table.filter((b) => b.owner === 2) };
  const locked = on[1].some((a) => on[2].some((b) => engaged(a, b)));
  const bound = new Map<string, Tie>();
  const tie = (a: Body, b: Body): Tie => {
    if (!locked) return 'free';
    const k = `${a.id}|${b.id}`;
    let v = bound.get(k);
    if (!v) bound.set(k, (v = tieOf(a, b, on[b.owner], on[a.owner])));
    return v;
  };
  const pairs = (b: Body): { foes: Link[]; back: Link[] } => {
    const e = other(b.owner);
    return onTable(b) ? { foes: on[e].map((x) => foeLink(b, x, t, tie(b, x), tie(x, b))), back: on[e].map((x) => foeLink(x, b, t, tie(x, b), tie(b, x))) } : { foes: [], back: [] };
  };
  const unit = (b: Body): UnitCard => {
    const s = b.owner;
    const e = other(s);
    const here = onTable(b);
    const { foes, back } = pairs(b);
    let nearest = -1;
    foes.forEach((l, i) => { if (nearest < 0 || l.gap < foes[nearest].gap) nearest = i; });
    const front = nearest < 0 ? null : on[e][nearest];
    const mates = all.filter((x) => x.owner === s && x !== b && (bothOn(b, x) || x.inside === b.id || b.inside === x.id));
    const friends = mates.map((x) => friendLink(b, x, w, here && front && centreBetween(b, x, front) ? front : null));
    const src = standsAs(b, w);
    const goals = src ? claimOf(src, t).map((c, i) => {
      const o = t.objectives[i];
      const mine = src === b ? c.oc : 0;
      open('claim'); group = 'claim';
      far('gap', c.inches); flag('on', c.inches <= 0); put('oc', mine / 10); flag('normal', c.inches <= b.stats.move); flag('advance', c.inches <= b.stats.move + 3.5); flag('charge', c.inches <= b.stats.move + 7); flag('twoTurns', c.inches <= b.stats.move * 2);
      flag('myHome', o.home === s); flag('foeHome', o.home === e); flag('central', o.central); flag('expansion', o.noMansLand && !o.central); flag('mine', g.now[i] === s); flag('its', g.now[i] === e);
      put('others', (g.on[s][i] - mine) / 10); put('foeOc', g.on[e][i] / 10); put('foeSoon', g.soon[e][i] / 20); put('mineSoon', g.soon[s][i] / 20); flag('decides', g.on[s][i] > g.on[e][i] && g.on[s][i] - mine <= g.on[e][i]);
      flag('heldAtStart', w.heldAtStart[s].includes(o.id));
      return close();
    }) : [];
    // the card itself: what never changes, where it is, and the two put together with everybody else
    const parts = [self(b), place(b, w)];
    open('unit'); group = 'friends';
    const gaps = friends.map((l) => l.gap);
    for (const r of RINGS2.friend) put(`within${r}`, gaps.filter((x) => x <= r).length / 4);
    const least = (f: (x: Body) => boolean): number => Math.min(60, ...friends.filter((_l, i) => f(mates[i])).map((l) => l.gap));
    far('nearest', least(() => true)); far('character', least((x) => has(x, 'CHARACTER'))); far('transport', least((x) => x.stats.capacity > 0)); flag('alone', here && !gaps.some((x) => x <= 9));
    group = 'foes';
    for (const r of RINGS2.foe) put(`within${r}`, foes.filter((l) => l.gap <= r).length / 4);
    far('nearest', nearest < 0 ? 60 : foes[nearest].gap);
    let [threat, prey] = [-1, -1];
    back.forEach((l, i) => { if (l.shoot + l.melee > (threat < 0 ? 0 : back[threat].shoot + back[threat].melee)) threat = i; });
    foes.forEach((l, i) => { const v = (x: number): number => Math.min(1, foes[x].shoot + foes[x].melee) * on[e][x].stats.points; if (l.shoot + l.melee > 0 && (prey < 0 || v(i) > v(prey))) prey = i; });
    far('mostDangerous', threat < 0 ? 60 : back[threat].gap); far('bestTarget', prey < 0 ? 60 : foes[prey].gap);
    put('seeIt', foes.filter((l) => l.sees).length / 6); put('couldSeeIt', back.filter((l) => l.could).length / 6); put('itCouldSee', foes.filter((l) => l.could).length / 6); put('engagedWith', foes.filter((l) => l.gap <= ENGAGED / PX).length / 2);
    group = 'faces';
    const cap = (x: number): number => Math.min(2, x);
    const [shoot, melee] = [back.reduce((x, l) => x + l.shoot, 0), back.reduce((x, l) => x + l.melee, 0)];
    put('shoot', cap(shoot)); put('melee', cap(melee)); put('all', cap(shoot + melee)); put('worst', threat < 0 ? 0 : cap(back[threat].shoot + back[threat].melee)); put('destroyed', 1 - back.reduce((x, l) => x * (1 - l.kill), 1));
    group = 'offers';
    put('best', prey < 0 ? 0 : cap(foes[prey].shoot + foes[prey].melee)); put('bestWorth', prey < 0 ? 0 : (Math.min(1, foes[prey].shoot + foes[prey].melee) * on[e][prey].stats.points) / 300); put('kill', Math.max(0, ...foes.map((l) => l.kill)));
    put('shoots', Math.max(0, ...foes.map((l) => l.shoot))); put('fights', Math.max(0, ...foes.map((l) => l.melee)));
    group = 'time';
    put('round', w.round / 5); flag('myTurn', w.turn === s); put('turnsLeft', turnsLeft(w, s) / 5); put('phase', Math.max(0, w.phase - 5) / 6); flag('beforeMove', w.phase <= 7); flag('beforeShooting', w.phase <= 8); flag('beforeCharge', w.phase <= 9);
    const rest = close();
    const card = new Float32Array(parts[0].length + parts[1].length + rest.length);
    card.set(parts[0]); card.set(parts[1], parts[0].length); card.set(rest, parts[0].length + parts[1].length);
    return { body: b, card, weapons: weaponsOf(b), friends: friends.map((l) => l.card), foes: foes.map((l) => l.card), claims: goals };
  };
  const side = (s: Seat): SideCards => ({ units: all.filter((b) => b.owner === s).map(unit), goals: t.objectives.map((_o, i) => goalCard(w, s, i, g)), areas: areas(t).map((_a, i) => areaCard(w, s, i, table)), battle: battleCard(w, s, g) });
  const ties = (b: Body): Ties => {
    const { foes, back } = pairs(b);
    return {
      foes: foes.map((l, i) => ({ id: on[other(b.owner)][i].id, gap: l.gap, sees: l.sees, could: l.could, seen: back[i].could })),
      friends: onTable(b) ? on[b.owner].filter((x) => x !== b).map((x) => ({ id: x.id, gap: friendLink(b, x, w, null).gap })) : [],
      on: onTable(b) ? claimOf(b, t).map((c) => c.inches <= 0) : t.objectives.map(() => false),
    };
  };
  return { unit, side, ties };
}

/** A friend is worth asking about the screen only when it is nearer to the enemy than the unit is. */
function centreBetween(a: Body, b: Body, foe: Body): boolean {
  if (!bothOn(a, b)) return false;
  const [p, q, c] = [centre(a), centre(foe), centre(b)];
  const d = Math.hypot(q.x - p.x, q.y - p.y);
  return Math.hypot(c.x - p.x, c.y - p.y) < d && Math.hypot(c.x - q.x, c.y - q.y) < d;
}
