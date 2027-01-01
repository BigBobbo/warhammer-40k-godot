// The judge: how likely is this seat to win from a given picture of the battle? (design section 4)
// Hand-written and simple on purpose; a learned judge can replace it (createBrain takes any Judge).
// The estimate is a victory point margin: points already scored, points the objectives and cards are
// expected to bring, and what each side has left to fight with. A draw counts as half a win (A5).
import { chanceToLose } from '../facts/attack.ts';
import { PX, dist } from '../facts/geometry.ts';
import { claimsOf, fightsOf, sceneOf } from '../facts/scene.ts';
import type { Scene } from '../facts/scene.ts';
import { nextTurn } from '../facts/threat.ts';
import type { Tie } from '../facts/threat.ts';
import { centre, isAircraft, movesOf, side } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import type { Objective, Table } from '../facts/table.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';
import { cardValue } from './cards.ts';

export interface Judge {
  readonly name: string;
  /** Chance (0–1) that `seat` wins from `w`; `extra`: victory points an option brings that the board does not show. */
  winChance(w: World, seat: Seat, extra?: number): number;
}

export interface Weights {
  /** VP that 100 points of living units are worth over a whole game. */
  readonly material: number;
  /** How much of a turn's threat counts when the other side acts first. */
  readonly later: number;
  /** Chance to still hold next turn what is held now, per turn. */
  readonly fade: number;
  /** VP a command point is worth. */
  readonly command: number;
  /** VP margin that makes a win 73% likely in the last turn. */
  readonly sharp: number;
}
export const WEIGHTS: Weights = { material: 1.9, later: 0.55, fade: 0.86, command: 0.6, sharp: 5 };

const LAST = 5;
const reachCache = new WeakMap<Body, readonly number[]>();

/** For each objective, how much of the unit's weight it can bring there soon (1: there now). */
export function reachOf(b: Body, w: World): readonly number[] {
  const src = b.where === 'embarked' && b.inside ? (w.bodies.get(b.inside) ?? b) : b;
  if (src.where === 'reserves') return w.table.objectives.map(() => (isAircraft(b) ? 0 : 0.14));
  if (src.where !== 'table') return w.table.objectives.map(() => 0);
  const hit = src === b ? reachCache.get(b) : undefined;
  if (hit) return hit;
  let raw = claimsOf(src, w.table).map(({ inches }) => {
    if (inches <= 0) return src === b ? 1 : 0.6;
    const turns = inches / Math.max(4, b.stats.move);
    return turns <= 1 ? 0.62 - 0.22 * turns : turns <= 2 ? 0.4 - 0.2 * (turns - 1) : turns <= 3.5 ? 0.12 : 0.04;
  });
  // a unit can only be in one place: standing on one objective makes it a weak claim on the others
  if (raw.some((r) => r === 1)) raw = raw.map((r) => (r === 1 ? 1 : r * 0.3));
  else { const sum = raw.reduce((a, r) => a + r, 0); if (sum > 1) raw = raw.map((r) => r / sum); }
  if (src === b) reachCache.set(b, raw);
  return raw;
}

/** What one unit is expected to do in its next full turn to each enemy on the table, in their order, and the most that is worth. */
interface Striker { readonly best: number; readonly deals: readonly number[] }
const dealt = (a: Body, d: Body, table: Table, tie: Tie): number => { const s = nextTurn(a, d, table, tie); return s.shoot.mean + s.melee.mean; };
function striker(deals: readonly number[], there: readonly Body[]): Striker {
  let best = 0;
  for (let i = 0; i < deals.length; i++) {
    const d = there[i];
    const worth = (Math.min(deals[i], d.wounds) / d.wounds) * d.stats.points;
    if (worth > best) best = worth;
  }
  return { best, deals };
}
const strikers = new WeakMap<Scene, Readonly<Record<Seat, readonly Striker[]>>>();
/** The units on the table of both seats, in their order, and what each does to the other side. */
function strikersOf(w: World): Readonly<Record<Seat, readonly Striker[]>> {
  const scene = sceneOf(w);
  const had = strikers.get(scene);
  if (had) return had;
  const fights = fightsOf(w, 2);
  const from = movesOf(w)?.from;
  const was = from && sceneOf(from);
  const old = was && was.on[1].length === scene.on[1].length && was.on[2].length === scene.on[2].length ? strikers.get(was) : undefined;
  /** For every unit whether it is the same as before, and as free: then between two of those nothing has changed. */
  const still = (s: Seat): readonly boolean[] => scene.on[s].map((b, i) => b === was!.on[s][i] && fights.busy(b, 2) === fightsOf(from!, 2).busy(b, 2));
  const same = old ? { 2: still(2), 1: still(1) } : null;
  const side = (s: Seat): Striker[] => {
    const foe = other(s);
    const there = scene.on[foe];
    const resting = same?.[foe].every(Boolean);
    return scene.on[s].map((a, i) => {
      const before = same?.[s][i] ? old![s][i] : null;
      if (before && resting) return before;
      return striker(there.map((d, j) => (before && same![foe][j] ? before.deals[j] : dealt(a, d, w.table, fights.tie(a, d)))), there);
    });
  };
  const r = { 2: side(2), 1: side(1) };
  strikers.set(scene, r);
  return r;
}

/** Share of each unit of the seat expected to be lost to the other side's next full turn. */
function losses(w: World, seat: Seat): Map<Body, number> {
  const there = sceneOf(w).on[seat];
  const left = there.map((d) => d.wounds);
  for (const s of [...strikersOf(w)[other(seat)]].sort((x, y) => y.best - x.best)) {
    let pick = -1;
    let taken = 0;
    let top = 0;
    for (let i = 0; i < left.length; i++) {
      const dmg = s.deals[i];
      const have = left[i];
      if (dmg <= 0 || have <= 0) continue;
      const d = there[i];
      const hit = Math.min(have, dmg);
      const worth = (hit / d.stats.startWounds) * d.stats.points * (dmg >= have ? 1.35 : 1);
      if (worth > top) { top = worth; pick = i; taken = hit; }
    }
    if (pick >= 0) left[pick] -= taken * 0.85;
  }
  const out = new Map<Body, number>();
  there.forEach((d, i) => out.set(d, 1 - Math.max(0, left[i]) / d.wounds));
  return out;
}

/** Points a unit is worth as it stands: hurt units are worth less, but keep acting until they die. */
const worth = (b: Body): number => b.stats.points * (0.35 + 0.65 * Math.min(1, b.wounds / Math.max(1, b.stats.startWounds)));

/** Objective control right now (14.01–14.02): 0 nobody. */
export const controller = (w: World, o: Objective): number => sceneOf(w).now[w.table.objectives.indexOf(o)];

/** How many more turns of its own `seat` will have, counting the current one. */
function turnsLeft(w: World, seat: Seat): number {
  const done = w.turn !== seat && seat === w.first ? 1 : 0;
  return Math.max(0, LAST - w.round + 1 - done);
}

/** Chance of holding at least `min` of the objectives, each held with its own chance. */
function atLeast(p: readonly number[], min: number): number {
  let ways = [1];
  for (const q of p) ways = Array.from({ length: ways.length + 1 }, (_x, k) => (ways[k] ?? 0) * (1 - q) + (k > 0 ? ways[k - 1] * q : 0));
  return ways.slice(min).reduce((s, x) => s + x, 0);
}

/** Chance that a count expected to be about `c` lies between `min` and `max`. */
function between(c: number, min: number, max: number): number {
  const low = Math.floor(c);
  return (low >= min && low <= max ? 1 - (c - low) : 0) + (low + 1 >= min && low + 1 <= max ? c - low : 0);
}

/** How often a unit in place takes the card's action and completes it, rather than shooting or being driven off. */
const ACTS = 0.6;

function seatPoints(w: World, seat: Seat, hold: readonly number[], now: readonly number[], killChance: number, k: Weights): number {
  const mine = w.turn === seat;
  const turns = turnsLeft(w, seat);
  let vp = 0;
  const count = (rule: Dict, p: readonly number[]): number => w.table.objectives.reduce((s, o, i) => s + (rule.exclude_home && o.home !== 0 ? 0 : p[i]), 0);
  for (const rule of w.primary[seat]) {
    const from = Number(rule.rounds?.[0] ?? 1);
    // the turns in which this rule can still pay
    const ahead: number[] = [];
    for (let i = 0; i < turns; i++) { const round = LAST - turns + 1 + i; if (round >= from) ahead.push(i); }
    const fade = (i: number): number => k.fade ** i;
    switch (rule.type) {
      case 'per_objective': {
        // paid at the end of the Command phase, and at the end of the turn in round 5
        const share = count(rule, hold);
        const real = count(rule, now.map((c) => (c === seat ? 1 : 0)));
        for (const i of ahead) {
          if (mine && i === 0) { if (w.round >= LAST) vp += Number(rule.vp_per) * real; continue; }
          vp += Math.min(15, Number(rule.vp_per) * share) * fade(i);
        }
        break;
      }
      case 'hold_central': {
        // "one or more central objectives" pays once, however many the board has
        const centrals = w.table.objectives.flatMap((o, i) => (o.central ? [i] : []));
        const any = 1 - centrals.reduce((none, i) => none * (1 - hold[i]), 1);
        if (rule.when === 'eog') vp += Number(rule.vp) * any * k.fade ** Math.max(0, LAST - w.round);
        else for (const j of ahead) vp += Number(rule.vp) * (mine && j === 0 ? (centrals.some((i) => now[i] === seat) ? 1 : 0) : any * fade(j));
        break;
      }
      case 'hold_new': {
        const fresh = w.table.objectives.filter((o, i) => !(rule.exclude_home && o.home) && now[i] === seat && !w.heldAtStart[seat].includes(o.id)).length;
        for (const j of ahead) vp += Number(rule.vp) * (mine && j === 0 ? Math.min(1, fresh) : 0.45 * fade(j));
        break;
      }
      case 'destroyed_min':
        for (const j of ahead) vp += Number(rule.vp) * (mine && j === 0 && w.kills[seat] >= Number(rule.min ?? 1) ? 1 : killChance * fade(j));
        break;
      case 'hold_min': {
        const counted = (p: readonly number[]): number[] => p.filter((_x, i) => !(rule.exclude_home && w.table.objectives[i].home !== 0));
        const later = atLeast(counted(hold), Number(rule.min ?? 1));
        const real = counted(now.map((c) => (c === seat ? 1 : 0))).reduce((s, x) => s + x, 0) >= Number(rule.min ?? 1) ? 1 : 0;
        for (const j of ahead) {
          if (mine && j === 0) { if (w.round >= LAST || rule.when !== 'command') vp += Number(rule.vp) * real; continue; }
          vp += Number(rule.vp) * later * fade(j);
        }
        break;
      }
      // the cards' actions (16.01): this turn's are priced by the shooting expert, when a unit can start one
      case 'asset_secured': {
        const away = atLeast(hold.filter((_x, i) => w.table.objectives[i].home === 0), 1);
        for (const j of ahead) if (!(mine && j === 0)) vp += Number(rule.vp) * ACTS * away * fade(j);
        break;
      }
      case 'sabotage_per_unit':
        for (const j of ahead) if (!(mine && j === 0)) vp += Math.min(15, (Number(rule.vp_per) + 1) * ACTS * count({ exclude_home: true }, hold)) * fade(j);
        break;
      case 'intel_completed': {
        const marks = (w.progress[seat].intel_tokens ?? []) as string[];
        let left = w.table.objectives.reduce((s, o, i) => s + (o.home !== 0 || marks.includes(o.id) ? 0 : hold[i]), 0) * ACTS;
        for (const j of ahead) if (!(mine && j === 0)) { vp += Math.min(15, Number(rule.vp_per) * left) * fade(j); left *= 1 - ACTS; }
        break;
      }
      case 'surveilled':
      case 'vanguard_completed':
        for (const j of ahead) if (!(mine && j === 0)) vp += Number(rule.vp) * (rule.type === 'surveilled' ? ACTS : ACTS / 2) * fade(j);
        break;
      case 'destroyed_started_on_objective':
        for (const j of ahead) if (!(mine && j === 0)) vp += Number(rule.vp) * killChance * fade(j) * 0.8;
        break;
      case 'destroyed_from_objective':
        break; // the same points as destroyed_started_on_objective, one or the other
      case 'triangulated_count':
      case 'consecrated_count': {
        const marks = (w.progress[seat][rule.type === 'triangulated_count' ? 'triangulated' : 'consecrated'] ?? []) as string[];
        const open = atLeast(hold.filter((_x, i) => w.table.objectives[i].home === 0 && !marks.includes(w.table.objectives[i].id)), 1);
        const more = rule.type === 'triangulated_count' ? ACTS * open : killChance * ACTS;
        ahead.forEach((j) => { vp += Number(rule.vp) * between(marks.length + more * (mine ? j : j + 1), Number(rule.count_min ?? 1), Number(rule.count_max ?? 9)) * fade(j); });
        break;
      }
      case 'consecrated_enemy_home': {
        const i = w.table.objectives.findIndex((o) => o.home === other(seat));
        const done = i >= 0 && ((w.progress[seat].consecrated ?? []) as string[]).includes(w.table.objectives[i].id);
        vp += Number(rule.vp) * (done ? 1 : i >= 0 ? hold[i] * killChance * k.fade ** Math.max(0, LAST - w.round) : 0);
        break;
      }
      case 'decoyed_score':
      case 'decoyed_total_eog': {
        const marks = (w.progress[seat].decoyed ?? []) as string[];
        const open = w.table.objectives.reduce((s, o, i) => s + (o.home === seat || marks.includes(o.id) ? 0 : hold[i]), 0) * ACTS;
        const at = (j: number): number => marks.length * 0.85 ** j + Math.min(open * (mine ? j : j + 1), 4 - Math.min(4, marks.length));
        if (rule.type === 'decoyed_total_eog') vp += Number(rule.vp) * between(at(Math.max(0, turns - 1)), Number(rule.min ?? 4), 9);
        else for (const j of ahead) vp += Math.min(15, (Number(rule.vp_per) + 1) * at(j)) * fade(j);
        break;
      }
      case 'central_operation_markers': {
        const centrals = w.table.objectives.flatMap((o, i) => (o.central ? [i] : []));
        const later = 1 - centrals.reduce((none, i) => none * (1 - hold[i]), 1);
        const markers = Number(w.progress[seat].operation_markers ?? 0);
        for (const j of ahead) vp += (Number(rule.vp) + Number(rule.vp_per_marker ?? 1) * (markers + ACTS * later * (mine ? j : j + 1))) * (mine && j === 0 ? (centrals.some((i) => now[i] === seat) ? 1 : 0) : later) * fade(j);
        break;
      }
      case 'sensor_sweep_vp': {
        const central = 1 - w.table.objectives.reduce((none, o, i) => none * (o.central ? 1 - hold[i] : 1), 1);
        for (const j of ahead) if (!(mine && j === 0) && w.markers.length - j > 1) vp += Number(rule.vp) * ACTS * central * fade(j);
        break;
      }
      case 'relic_final_marker': {
        // the last marker: nobody knows yet where, but the side that holds more of the table is more likely to stand there
        const share = count({ exclude_home: false }, hold) / Math.max(1, w.table.objectives.length);
        if (rule.when === 'eog') vp += Number(rule.vp) * share * (w.markers.length - 1 < turns * 2 ? 0.6 : 0.2);
        else for (const j of ahead) if (w.markers.length - 1 <= j * 2) vp += Number(rule.vp) * share * 0.6 * fade(j);
        break;
      }
      case 'trapped_score': {
        // 5VP for an objective's area, once each
        let left = Math.max(0, count({ exclude_home: true }, hold) - ((w.progress[seat].trapped ?? []) as string[]).length * 0.7) * ACTS;
        for (const j of ahead) if (!(mine && j === 0)) { vp += Math.min(15, (Number(rule.vp_per) + Number(rule.objective_bonus ?? 3)) * left) * fade(j); left *= 1 - ACTS; }
        break;
      }
      case 'destroyed_in_terrain_area': {
        const trapped = rule.trapped_only ? Math.min(0.8, ((w.progress[seat].trapped ?? []) as string[]).length * 0.2) : 0.7;
        for (const j of ahead) if (!(mine && j === 0)) vp += Number(rule.vp) * killChance * trapped * fade(j);
        break;
      }
      case 'condemned_left':
        for (const j of ahead) vp += Number(rule.vp) * killChance * 0.8 * fade(j);
        break;
      case 'destroyed_per_unit':
        for (const j of ahead) vp += Number(rule.vp_per) * (mine && j === 0 ? w.kills[seat] : killChance * 1.3 * fade(j));
        break;
      case 'hold_central_plus_expansion': {
        const any = (f: (o: Objective) => boolean, p: readonly number[]): number => 1 - w.table.objectives.reduce((none, o, i) => none * (f(o) ? 1 - p[i] : 1), 1);
        const both = (p: readonly number[]): number => any((o) => o.central, p) * any((o) => o.noMansLand && !o.central, p);
        const real = both(now.map((c) => (c === seat ? 1 : 0)));
        for (const j of ahead) vp += Number(rule.vp) * (mine && j === 0 ? real : both(hold) * fade(j));
        break;
      }
      default:
        for (const j of ahead) vp += 2 * count({ exclude_home: false }, hold) * fade(j) * 0.4;
    }
  }
  if (mine) for (const c of w.cards[seat]) vp += cardValue(c, w, seat, now);
  return vp;
}

/** What the hand-written judge makes of one side of a picture. */
export interface SideView {
  /** Chance to hold each objective next turn. */
  readonly hold: readonly number[];
  /** Chance that it destroys something in its next turn. */
  readonly kill: number;
  /** Victory points its missions and cards are still expected to bring. */
  readonly points: number;
  /** Points (army list) of what is left, less what it is expected to lose next turn. */
  readonly living: number;
  /** Everything together, in victory points at the end of the battle. */
  readonly total: number;
}
export interface Assessment {
  readonly sides: Readonly<Record<Seat, SideView>>;
  /** Who controls each objective now, 0: nobody. */
  readonly now: readonly number[];
  /** Share of the unit expected to be lost before it can act again. */
  readonly lossOf: (b: Body) => number;
}

const assessed = new WeakMap<World, Assessment>();
/** The hand-written reading of a picture, both sides. Also what a learned judge is shown (features.ts). */
export function assess(w: World, weights: Weights = WEIGHTS): Assessment {
  if (weights !== WEIGHTS) return read(w, weights);
  // several judges ask about the same picture
  let a = assessed.get(w);
  if (!a) assessed.set(w, (a = read(w, weights)));
  return a;
}
function read(w: World, weights: Weights): Assessment {
  const units = { 1: side(w, 1), 2: side(w, 2) };
  // what each side loses to the other's next full turn
  const lost = { 1: losses(w, 1), 2: losses(w, 2) };
  const lossOf = (b: Body): number => {
    const src = b.where === 'embarked' && b.inside ? w.bodies.get(b.inside) : b;
    const l = (src ? lost[b.owner].get(src) : 0) ?? 0;
    // the side that acts next hurts the other before it can answer
    return l * (w.turn === b.owner ? 1 : weights.later) * (src === b ? 1 : 0.35);
  };
  const { now } = sceneOf(w);
  const weight = { 1: w.table.objectives.map(() => 0), 2: w.table.objectives.map(() => 0) };
  for (const b of w.bodies.values()) {
    if (b.oc <= 0) continue;
    const stay = 1 - lossOf(b);
    const r = reachOf(b, w);
    for (let i = 0; i < r.length; i++) weight[b.owner][i] += b.oc * r[i] * stay;
  }
  const view = (s: Seat): SideView => {
    const foe = other(s);
    const hold = w.table.objectives.map((_o, i) => { const a = weight[s][i] ** 2; const b = weight[foe][i] ** 2; return a / (a + b + 0.8); });
    let miss = 1;
    for (const b of units[foe]) { const l = lost[foe].get(b) ?? 0; if (l > 0.3) miss *= 1 - chanceToLose({ mean: l * b.wounds, variance: b.wounds * l + 1 }, b.wounds); }
    const kill = 1 - miss;
    const points = seatPoints(w, s, hold, now, kill, weights);
    const living = units[s].reduce((a, b) => a + worth(b) * (1 - lossOf(b) * 0.9) * (b.where === 'reserves' && w.round >= 3 ? 0.6 : 1), 0);
    const time = (LAST - w.round + (w.turn === s ? 1 : 0.6)) / LAST;
    return { hold, kill, points, living, total: w.vp[s] + points + (living / 100) * weights.material * (0.12 + 0.88 * time) + w.cp[s] * weights.command * Math.min(1, time * 2) };
  };
  return { sides: { 1: view(1), 2: view(2) }, now, lossOf };
}

export function createJudge(weights: Weights = WEIGHTS): Judge {
  return {
    name: 'hand-written',
    winChance(w, me, extra = 0) {
      const { sides } = assess(w, weights);
      const margin = sides[me].total - sides[other(me)].total + spread(side(w, me), w) * 0.02;
      const left = Math.max(0, LAST - w.round) + 0.5;
      return 1 / (1 + Math.exp(-(margin + extra) / (weights.sharp + 2.4 * Math.sqrt(left * 4))));
    },
  };
}

/** A tiny nudge towards the middle of the board, so units with nothing better to do still take part. */
function spread(us: readonly Body[], w: World): number {
  const mid = { x: w.table.width / 2, y: w.table.height / 2 };
  let s = 0;
  for (const b of us) if (b.where === 'table' && !isAircraft(b)) s -= dist(centre(b), mid) / (10 * PX);
  return s;
}
