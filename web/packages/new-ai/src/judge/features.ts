// What a learned judge is shown (design section 10, question 5): a picture of the battle as a fixed list of numbers.
// Both armies are known (design section 1), so every unit has its own place in the list, and the board is always
// turned so that the Custodes deploy at the top: the judge learns "will the Custodes win?" once, for both seats.
import { PX } from '../facts/geometry.ts';
import { centre } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';
import { assess } from './index.ts';
import type { Assessment } from './index.ts';
import { cardValue } from './cards.ts';

/** The units of the two default lists, the Custodes' first (custodes_moritoi, multiple_orkasms). */
export const UNITS = [
  'U_TRAJANN_VALORIS_A', 'U_ALLARUS_CUSTODIANS_A', 'U_AQUILON_TERMINATORS_WITH_SOLARITE_POWER_GAUNTLETS_A', 'U_CONTEMPTOR_GALATUS_DREADNOUGHT_A', 'U_CONTEMPTOR_GALATUS_DREADNOUGHT_B',
  'U_TELEMON_HEAVY_DREADNOUGHT_A', 'U_TELEMON_HEAVY_DREADNOUGHT_B', 'U_PROSECUTOR_SQUAD_A', 'U_PROSECUTOR_SQUAD_B', 'U_WITCHSEEKER_SQUAD_A',
  'U_GHAZGHKULL_THRAKA_A', 'U_MEGANOBZ_A', 'U_MEGANOBZ_B', 'U_MEGANOBZ_C', 'U_GUNWAGON_A', 'U_GUNWAGON_B', 'U_WAZBOM_BLASTAJET_A', 'U_WAZBOM_BLASTAJET_B',
  'U_RUKKATRUKK_SQUIGBUGGIES_A', 'U_STORMBOYZ_A', 'U_GRETCHIN_A',
] as const;
const CUSTODES = 10;
const SLOT: ReadonlyMap<string, number> = new Map(UNITS.map((u, i) => [u as string, i]));

/** Objectives in a fixed order: the Custodes' home, the Orks' home, the expansions, the central ones. */
const OBJECTIVES = 8;
const PHASES = [0, 6, 7, 8, 9, 10, 11] as const; // set-up (anything before the battle), command to scoring; see phaseSlot

/** The seat that plays the Custodes, or 0 when these are not the two default lists. */
export function custodesSeat(w: World): Seat | 0 {
  for (const b of w.bodies.values()) for (const p of b.parts) {
    const i = SLOT.get(p);
    if (i !== undefined) return i < CUSTODES ? b.owner : other(b.owner);
  }
  return 0;
}

const NAMES: string[] = [];
let naming = true;

class Row {
  readonly v: number[] = [];
  add(name: string, x: number): void { this.v.push(Number.isFinite(x) ? x : 0); if (naming) NAMES.push(name); }
}

/** The names of the numbers, in order (known once a picture has been read). */
export const featureNames = (): readonly string[] => NAMES;

/** How the board is turned: the Custodes' own zone at the top, distances from -1 to 1, the objectives in a fixed order. */
export interface Frame { readonly me: Seat; readonly X: (x: number) => number; readonly Y: (y: number) => number; readonly order: readonly number[] }
export function frameOf(w: World): Frame | null {
  const me = custodesSeat(w);
  if (me === 0) return null;
  const foe = other(me);
  const t = w.table;
  const flip = t.zoneCentre(me).y > t.zoneCentre(foe).y;
  const X = (x: number): number => ((flip ? t.width - x : x) / t.width) * 2 - 1;
  const Y = (y: number): number => ((flip ? t.height - y : y) / t.height) * 2 - 1;
  const rank = (i: number): number => { const o = t.objectives[i]; return o.home === me ? 0 : o.home === foe ? 1 : o.central ? 3 : 2; };
  const order = t.objectives.map((_o, i) => i).sort((i, j) => rank(i) - rank(j) || Y(t.objectives[i].at.y) - Y(t.objectives[j].at.y) || X(t.objectives[i].at.x) - X(t.objectives[j].at.x));
  return { me, X, Y, order };
}

/** Null: not a battle between the two default lists. */
export function features(w: World, a: Assessment = assess(w)): Float32Array | null {
  const frame = frameOf(w);
  if (frame === null) return null;
  const { me, X, Y, order } = frame;
  const foe = other(me);
  const t = w.table;
  const r = new Row();
  r.add('round', w.round / 5);
  for (const p of PHASES) r.add(`phase${p}`, phaseSlot(w.phase) === p ? 1 : 0);
  r.add('myTurn', w.turn === me ? 1 : 0);
  r.add('iGoFirst', w.first === me ? 1 : 0);
  r.add('turnsLeft', turns(w, me) / 5);
  r.add('foeTurnsLeft', turns(w, foe) / 5);
  const margin = a.sides[me].total - a.sides[foe].total;
  r.add('lead', (w.vp[me] - w.vp[foe]) / 20);
  r.add('margin', margin / 20);
  r.add('marginLate', (margin / 20) * (w.round / 5) ** 2);
  r.add('leadLate', ((w.vp[me] - w.vp[foe]) / 20) * (w.round / 5) ** 2);
  for (const [n, s] of [['my', me], ['foe', foe]] as const) {
    const q = a.sides[s];
    r.add(`${n}Vp`, w.vp[s] / 50);
    r.add(`${n}Cp`, w.cp[s] / 5);
    r.add(`${n}Points`, q.points / 40);
    r.add(`${n}Living`, q.living / 1000);
    r.add(`${n}Kill`, q.kill);
    r.add(`${n}Kills`, w.kills[s] / 3);
    const now = a.now;
    r.add(`${n}Cards`, w.cards[s].reduce((x: number, c: Dict) => x + cardValue(c, w, s, now), 0) / 5);
    r.add(`${n}CardCount`, w.cards[s].length / 3);
    r.add(`${n}Held`, now.filter((o) => o === s).length / 5);
    r.add(`${n}HeldAtStart`, w.heldAtStart[s].length / 5);
  }
  // objectives
  for (let k = 0; k < OBJECTIVES; k++) {
    const i = order[k];
    const o = i === undefined ? undefined : t.objectives[i];
    r.add(`o${k}There`, o ? 1 : 0);
    r.add(`o${k}Central`, o?.central ? 1 : 0);
    r.add(`o${k}X`, o ? X(o.at.x) : 0);
    r.add(`o${k}Y`, o ? Y(o.at.y) : 0);
    r.add(`o${k}Now`, i === undefined ? 0 : a.now[i] === me ? 1 : a.now[i] === foe ? -1 : 0);
    r.add(`o${k}Mine`, i === undefined ? 0 : a.sides[me].hold[i]);
    r.add(`o${k}Foe`, i === undefined ? 0 : a.sides[foe].hold[i]);
  }
  // units
  const at: (Body | undefined)[] = UNITS.map(() => undefined);
  for (const b of w.bodies.values()) for (const p of b.parts) { const i = SLOT.get(p); if (i !== undefined && b.models.some((m) => m.unit === p)) at[i] = b; }
  UNITS.forEach((u, i) => {
    const b = at[i];
    const n = `u${i}`;
    const src = b?.where === 'embarked' && b.inside ? w.bodies.get(b.inside) : b;
    const on = src?.where === 'table';
    const c = on ? centre(src) : null;
    let have = 0;
    let max = 0;
    if (b) for (const m of b.models) if (m.unit === u) { have += m.wounds; max = Math.max(max, m.max); }
    r.add(`${n}Wounds`, have / 10);
    r.add(`${n}Alive`, b ? 1 : 0);
    r.add(`${n}Table`, b?.where === 'table' ? 1 : 0);
    r.add(`${n}Aboard`, b?.where === 'embarked' ? 1 : 0);
    r.add(`${n}Joined`, b && b.parts.length > 1 ? 1 : 0);
    r.add(`${n}X`, c ? X(c.x) : 0);
    r.add(`${n}Y`, c ? Y(c.y) : 0);
    r.add(`${n}Loss`, b ? a.lossOf(b) : 0);
    r.add(`${n}Shocked`, b?.shocked ? 1 : 0);
    let near = 40;
    if (on && src) for (const o of t.objectives) if (o.home === 0) for (const m of src.models) near = Math.min(near, t.toObjective(m.base, o) / PX);
    r.add(`${n}Near`, on ? Math.exp(-near / 8) : 0);
  });
  naming = false;
  return Float32Array.from(r.v);
}

function phaseSlot(p: number): number { return p < 6 ? 0 : p; }

/** Turns of its own the seat still has, counting the current one (all of it) if it is its turn. */
function turns(w: World, s: Seat): number {
  if (w.phase < 6) return 5;
  return 5 - w.round + (w.turn === s || w.first !== s ? 1 : 0);
}
