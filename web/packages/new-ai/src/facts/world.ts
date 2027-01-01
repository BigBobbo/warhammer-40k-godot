// A light picture of the battle the experts and the judge share: who is where, what they have left and
// what they can do. Bodies and worlds are never changed; an imagined move makes a new one, so the
// judge can compare "after this" with "after that" quickly.
import { getUnitMeleeWeapons, getUnitWeapons, getWeaponProfile } from '@w40k/engine/weapons';
import { killsThisTurn } from '@w40k/engine/missions/primary';
import { UnitStatus } from '@w40k/engine/state';
import { cannotBeMoved } from '@w40k/engine/rules/immobile';
import { unitMove } from '@w40k/engine/rules/movement';
import type { EngineContext, State } from '@w40k/engine/core';
import { weaponFrom } from './attack.ts';
import type { Target, Weapon } from './attack.ts';
import { baseOf, PX } from './geometry.ts';
import type { Base, Pt } from './geometry.ts';
import type { Dict, Seat } from '../position.ts';
import type { Table } from './table.ts';

export type Where = 'table' | 'reserves' | 'embarked' | 'undeployed';

export interface Model {
  readonly unit: string;
  readonly id: string;
  /** Index in the unit's model list. */
  readonly index: number;
  readonly base: Base;
  readonly wounds: number;
  readonly max: number;
  readonly oc: number;
}

export interface Carried { readonly weapon: Weapon; readonly unit: string; readonly models: readonly string[] }

/** The parts of a unit that do not change when it moves (shared between imagined copies). */
export interface Stats {
  readonly toughness: number;
  readonly save: number;
  readonly invuln: number;
  readonly fnp: number;
  readonly move: number;
  readonly keywords: ReadonlySet<string>;
  readonly abilities: string;
  readonly points: number;
  readonly startWounds: number;
  readonly startModels: number;
  readonly startOc: number;
  readonly leadership: number;
  /** Models it can carry, 0: not a transport. */
  readonly capacity: number;
  readonly ranged: readonly Carried[];
  readonly melee: readonly Carried[];
}

/** One unit on its own, or an Attached unit: a bodyguard with its characters (19.01). */
export interface Body {
  readonly id: string;
  readonly name: string;
  readonly owner: Seat;
  /** Unit ids in the group, the bodyguard first. */
  readonly parts: readonly string[];
  readonly where: Where;
  readonly inside: string | null;
  readonly models: readonly Model[];
  /** Same object while the same models are alive with the same wounds, wherever they stand (a cache key). */
  readonly core: object;
  readonly stats: Stats;
  readonly wounds: number;
  readonly oc: number;
  readonly flags: Dict;
  readonly shocked: boolean;
  /** 13.09: it shot in the opponent's next (or current) turn or in the turn before that one, so it is not hidden then. */
  readonly revealed: boolean;
  /** Same object while the unit stays where it is, also when it is hurt (a cache key). */
  readonly spot: object;
  /** It really stands there; false for a unit imagined somewhere else. */
  readonly stands: boolean;
  /** Danger after a move is read from the danger map (danger.ts) instead of guessed. */
  readonly exact: boolean;
}

export interface World {
  readonly table: Table;
  readonly round: number;
  /** Whose turn it is. */
  readonly turn: Seat;
  readonly phase: number;
  /** Who takes the first turn of each round. */
  readonly first: Seat;
  readonly bodies: ReadonlyMap<string, Body>;
  readonly vp: Readonly<Record<Seat, number>>;
  readonly cp: Readonly<Record<Seat, number>>;
  /** Enemy units destroyed this turn by the seat. */
  readonly kills: Readonly<Record<Seat, number>>;
  readonly primary: Readonly<Record<Seat, readonly Dict[]>>;
  readonly cards: Readonly<Record<Seat, readonly Dict[]>>;
  /** Objectives each seat controlled when this turn began. */
  readonly heldAtStart: Readonly<Record<Seat, readonly string[]>>;
  /** What each seat's primary mission has on the table: markers placed, actions done this turn (open to both players). */
  readonly progress: Readonly<Record<Seat, Dict>>;
  /** Stratagems each seat has used (open to both players): this turn, and in the whole battle. */
  readonly used: Readonly<Record<Seat, { readonly turn: number; readonly battle: number }>>;
  /** The terrain areas that hold an operation marker (Locate and Deny, Extract Relic). */
  readonly markers: readonly string[];
}

const n = (v: unknown, d = 0): number => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const abilityText = (u: Dict): string => ((u.meta?.abilities ?? []) as unknown[]).map((a) => (typeof a === 'string' ? a : String((a as Dict)?.name ?? ''))).join('; ');

/** `head`: the unit `id` is attached to, or itself. */
function carried(ctx: EngineContext, state: State, id: string, head: string): { ranged: Carried[]; melee: Carried[] } {
  const loadout = (ctx.data as Dict).loadout;
  const u = (state.units as Dict)[id] as Dict;
  const models = (u.models ?? []) as Dict[];
  const gather = (raw: Dict, melee: boolean): Carried[] => {
    const by = new Map<string, string[]>();
    for (const [key, ids] of Object.entries(raw)) {
      const at = /^m(\d+)$/.exec(key);
      // melee keys are the model's index ("m0"), ranged keys its id
      const mid = melee && at ? String(models[Number(at[1])]?.id ?? key) : key;
      for (const w of ids as string[]) by.set(String(w), [...(by.get(String(w)) ?? []), mid]);
    }
    return [...by].map(([w, ms]) => ({ weapon: weaponFrom(w, getWeaponProfile(w, state as Dict, ctx.data as Dict, id) as Dict), unit: id, models: ms }));
  };
  // an attached character's guns by the ids they go by in the Attached unit ("<character>~<id>" where the unit has another
  // profile of that name, LEADER-WEAPON): the engine knows them by no other name when the unit shoots
  const shot = id === head ? getUnitWeapons(id, state as Dict, loadout) as Dict
    : Object.fromEntries(Object.entries(getUnitWeapons(head, state as Dict, loadout) as Dict).flatMap(([k, w]) => (k.startsWith(`${id}:`) ? [[k.slice(id.length + 1), w]] : [])));
  return { ranged: gather(shot, false), melee: gather(getUnitMeleeWeapons(id, state as Dict, loadout) as Dict, true) };
}

export function groupOf(state: State, id: string): string[] {
  const u = (state.units as Dict)[id] as Dict;
  return [id, ...((u.attachment_data?.attached_characters ?? []) as unknown[]).map(String).filter((c) => (state.units as Dict)[c] !== undefined)];
}

/** `parts`: the unit and its leaders. A leader whose unit is dead still stands where it stood. */
function whereIs(u: Dict, parts: readonly Dict[]): Where {
  if (u.embarked_in) return 'embarked';
  if (n(u.status) === UnitStatus.IN_RESERVES) return 'reserves';
  return parts.some((p) => ((p.models ?? []) as Dict[]).some((m) => m.alive !== false && m.position)) ? 'table' : 'undeployed';
}

/** Has the unit given itself away for the opponent's next shooting? (13.09) */
function gaveAway(state: State, id: string): boolean {
  const u = (state.units as Dict)[id] as Dict;
  const m = state.meta as Dict;
  const now = n(m.battle_round, 1) * 2 + (n(m.active_player) === 1 ? 0 : 1);
  const theirs = n(m.active_player) === n(u.owner) ? now + 1 : now;
  return groupOf(state, id).some((p) => theirs - n(((state.units as Dict)[p] as Dict).flags?.last_shot_idx, -100) < 2);
}

export function readBody(ctx: EngineContext, state: State, id: string, exact = false): Body | null {
  const units = state.units as Dict;
  const parts = groupOf(state, id);
  const head = units[id] as Dict;
  const models: Model[] = [];
  const ranged: Carried[] = [];
  const melee: Carried[] = [];
  let points = 0;
  let startWounds = 0;
  let startModels = 0;
  let startOc = 0;
  for (const p of parts) {
    const u = units[p] as Dict;
    points += n(u.meta?.points);
    const list = (u.models ?? []) as Dict[];
    const alive = list.filter((m) => m.alive !== false);
    startModels += list.length;
    startOc += list.length * n(u.meta?.stats?.objective_control, 0);
    for (const m of list) startWounds += n(m.wounds, 1);
    list.forEach((m, index) => {
      if (m.alive === false) return;
      models.push({ unit: p, id: String(m.id), index, base: baseOf(m), wounds: n(m.current_wounds, n(m.wounds, 1)), max: n(m.wounds, 1), oc: n(u.meta?.stats?.objective_control, 0) });
    });
    if (alive.length > 0) {
      const c = carried(ctx, state, p, id);
      ranged.push(...c.ranged);
      melee.push(...c.melee);
    }
  }
  if (models.length === 0) return null;
  // The bodyguard's profile protects the whole Attached unit while it lives (19.02).
  const shield = parts.map((p) => units[p] as Dict).find((u) => ((u.models ?? []) as Dict[]).some((m) => m.alive !== false)) ?? head;
  const st = shield.meta?.stats ?? {};
  const abilities = parts.map((p) => abilityText(units[p])).join('; ');
  const fl = (head.flags ?? {}) as Dict;
  const fnp = /feel no pain (\d)/i.exec(abilityText(shield));
  const invuln = Math.min(...[n(st.invuln), n(fl.effect_invuln)].filter((v) => v > 0), 7);
  const shocked = parts.some((p) => Boolean(units[p].flags?.battle_shocked));
  return {
    id,
    name: String(head.meta?.display_name ?? head.meta?.name ?? id),
    owner: n(head.owner) as Seat,
    parts,
    where: whereIs(head, parts.map((p) => units[p] as Dict)),
    inside: head.embarked_in ? String(head.embarked_in) : null,
    models,
    core: models,
    stats: {
      toughness: n(st.toughness, 4), save: n(st.save, 7), invuln: invuln >= 7 ? 0 : invuln, fnp: fnp ? Number(fnp[1]) : 0,
      // 03.01.01: each model has its own M; the unit keeps together at the slowest one's, bonuses included
      move: Math.min(...parts.filter((p) => ((units[p].models ?? []) as Dict[]).some((m) => m.alive !== false)).map((p) => (cannotBeMoved(ctx, units[p]) ? 0 : unitMove({ ctx, state } as never, units[p])))),
      keywords: new Set(parts.flatMap((p) => ((units[p].meta?.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase()))),
      abilities, points, startWounds, startModels, startOc, leadership: n(st.leadership, 7), capacity: n(head.transport_data?.capacity), ranged, melee,
    },
    // a destroyed model that is still to fight ("Too Arrogant to Die") stands there with none left; shares are parts of this, so never 0
    wounds: Math.max(0.01, models.reduce((a, m) => a + m.wounds, 0)),
    oc: shocked ? 0 : models.reduce((a, m) => a + m.oc, 0),
    flags: fl,
    shocked,
    revealed: gaveAway(state, id),
    spot: models,
    stands: true,
    exact,
  };
}

/** Everything readBody looks at that a game can change. */
function signature(state: State, id: string): string {
  return groupOf(state, id).map((p) => {
    const u = (state.units as Dict)[p] as Dict;
    return `${p}${u.status}${u.embarked_in}${JSON.stringify(u.flags ?? 0)}${((u.models ?? []) as Dict[]).map((m) => (m.alive === false ? 'x' : `${m.position?.x},${m.position?.y},${m.rotation},${m.current_wounds}`)).join('|')}`;
  }).join('/');
}
const signatures = new WeakMap<Body, string>();

/** `before`: an earlier reading of the same game; units that have not changed since are reused. */
export function readWorld(ctx: EngineContext, state: State, table: Table, before?: World, exact = false): World {
  const bodies = new Map<string, Body>();
  for (const [id, u] of Object.entries(state.units as Dict)) {
    if (u.attached_to) continue;
    const sign = `${signature(state, id)}${exact ? 'e' : ''}${gaveAway(state, id) ? 'r' : ''}`;
    const old = before?.bodies.get(id);
    const b = old && signatures.get(old) === sign ? old : readBody(ctx, state, id, exact);
    if (!b) continue;
    signatures.set(b, sign);
    bodies.set(id, b);
  }
  const p = state.players as Dict;
  const mm = (state as Dict).mission_manager ?? {};
  const sm = (state as Dict).secondary_missions ?? {};
  const both = <T>(f: (s: Seat) => T): Record<Seat, T> => ({ 1: f(1), 2: f(2) });
  const active = n(state.meta.active_player, 1) as Seat;
  return {
    table,
    round: Math.max(1, n(state.meta.battle_round, 1)),
    turn: active,
    phase: n(state.meta.phase),
    first: n((state.meta as Dict).first_turn_player ?? (state.meta as Dict).first_player, 1) as Seat,
    bodies,
    vp: both((s) => n(p[String(s)]?.vp)),
    cp: both((s) => n(p[String(s)]?.cp)),
    kills: both((s) => killsThisTurn(state, s)),
    primary: both((s) => (mm.player_primary_missions?.[String(s)]?.rules ?? []) as Dict[]),
    cards: both((s) => (sm.player_state?.[String(s)]?.active ?? []) as Dict[]),
    heldAtStart: both((s) => ((mm.control_at_turn_start?.[String(s)] ?? []) as unknown[]).map(String)),
    progress: both((s) => (mm.primary_state_11e?.[String(s)] ?? {}) as Dict),
    used: both((s) => { const h = ((state as Dict).stratagem_manager?.usage_history?.[String(s)] ?? []) as Dict[]; return { battle: h.length, turn: h.filter((u) => n(u.turn) === n(state.meta.battle_round, 1) && n(u.active_player) === active).length }; }),
    markers: ((mm.relic_markers_11e ?? []) as unknown[]).map(String),
  };
}

export const has = (b: Body, k: string): boolean => b.stats.keywords.has(k);
export const isBig = (b: Body): boolean => has(b, 'MONSTER') || has(b, 'VEHICLE');
export const isAircraft = (b: Body): boolean => has(b, 'AIRCRAFT');
export const onTable = (b: Body): boolean => b.where === 'table';

const centres = new WeakMap<Body, Pt>();
export function centre(b: Body): Pt {
  let c = centres.get(b);
  if (!c) centres.set(b, (c = { x: b.models.reduce((a, m) => a + m.base.x, 0) / b.models.length, y: b.models.reduce((a, m) => a + m.base.y, 0) / b.models.length }));
  return c;
}

const targets = new WeakMap<object, Target>();
/** The unit as a target; the front rank (fewest wounds left) goes first (05.04 allocation). */
export function asTarget(b: Body): Target {
  let t = targets.get(b.core);
  if (!t) {
    const s = b.stats;
    t = { toughness: s.toughness, save: s.save, invuln: s.invuln, fnp: s.fnp, keywords: s.keywords, wounds: b.models.map((m) => m.wounds) };
    targets.set(b.core, t);
  }
  return t;
}

/** The same unit with its models somewhere else (positions in the order of `models`). */
export function placed(b: Body, at: readonly (Pt & { rot?: number })[], flags: Dict = {}): Body {
  return { ...b, spot: {}, stands: false, where: 'table', inside: null, models: b.models.map((m, i) => ({ ...m, base: { ...m.base, x: at[i].x, y: at[i].y, rot: at[i].rot ?? m.base.rot } })), flags: { ...b.flags, ...flags } };
}

const imagined = new WeakMap<Body, Map<string, Body>>();
/** The unit at a place it may have been imagined at before: then it is the same object, with everything known about it. The same places
 *  come up before every step of a turn, and most of the others have not moved since. */
function again(b: Body, to: Pt, how: string, make: () => Body): Body {
  let known = imagined.get(b);
  if (!known) imagined.set(b, (known = new Map()));
  const key = `${to.x}|${to.y}|${how}`;
  let at = known.get(key);
  if (!at) known.set(key, (at = make()));
  return at;
}

/** The whole unit shifted so that its middle is at `to`. */
export function shifted(b: Body, to: Pt, flags: Dict = {}): Body {
  return again(b, to, JSON.stringify(flags), () => {
    const c = centre(b);
    return placed(b, b.models.map((m) => ({ x: m.base.x + to.x - c.x, y: m.base.y + to.y - c.y, rot: m.base.rot })), flags);
  });
}

/** The unit somewhere new, all its models on one spot: where they really stand is worked out later. */
export function dropped(b: Body, to: Pt, flags: Dict = {}): Body {
  return again(b, to, `dropped ${JSON.stringify(flags)}`, () => placed(b, b.models.map((m) => ({ x: to.x, y: to.y, rot: m.base.rot })), flags));
}

/** Round a unit's middle the way it packs together: the lead model there, the others in rings round it. */
export function clustered(b: Body, at: Pt): Body {
  return again(b, at, 'clustered', () => {
    const wide = 2 * Math.max(...b.models.map((m) => m.base.r)) + 0.1 * PX;
    return placed(b, b.models.map((m, i) => {
      if (i === 0) return { x: at.x, y: at.y, rot: m.base.rot };
      let ring = 1;
      let k = i - 1;
      while (k >= 6 * ring) { k -= 6 * ring; ring++; }
      const a = (k / (6 * ring)) * Math.PI * 2;
      return { x: at.x + Math.cos(a) * ring * wide, y: at.y + Math.sin(a) * ring * wide, rot: m.base.rot };
    }));
  });
}

/** The unit after losing `wounds` wounds; null when it is destroyed. */
export function hurt(b: Body, wounds: number): Body | null {
  if (wounds >= b.wounds) return null;
  if (wounds <= 0) return b;
  let left = wounds;
  // the unit's owner removes the least useful models: attached characters go last (19.04)
  const order = [...b.models].sort((x, y) => (x.unit === y.unit ? x.wounds - y.wounds : x.unit === b.id ? -1 : 1));
  const keep = new Map<Model, number>();
  for (const m of order) {
    const lost = Math.min(left, m.wounds);
    left -= lost;
    if (m.wounds - lost > 0.01) keep.set(m, m.wounds - lost);
  }
  const models = b.models.filter((m) => keep.has(m)).map((m) => ({ ...m, wounds: keep.get(m)! }));
  if (models.length === 0) return null;
  return { ...b, models, core: models, wounds: models.reduce((a, m) => a + m.wounds, 0), oc: b.shocked ? 0 : models.reduce((a, m) => a + m.oc, 0) };
}

/** The world with some units replaced (null: destroyed). */
export function withBodies(w: World, changes: readonly (readonly [string, Body | null])[], more: Partial<World> = {}): World {
  const bodies = new Map(w.bodies);
  const kills = { ...w.kills };
  let moves: (readonly [Body, Body])[] | null = changes.length <= 2 ? [] : null;
  for (const [id, b] of changes) {
    const old = bodies.get(id);
    if (old && b && old.owner === b.owner) moves?.push([old, b]); else moves = null;
    if (b) bodies.set(id, b);
    else if (old) {
      bodies.delete(id);
      kills[old.owner === 1 ? 2 : 1] += 1;
      for (const p of bodies.values()) if (p.inside === id) bodies.set(p.id, { ...p, spot: {}, stands: false, inside: null, where: 'table', models: old.models.length ? p.models.map((m) => ({ ...m, base: { ...m.base, x: old.models[0].base.x, y: old.models[0].base.y } })) : p.models });
    }
  }
  const out = { ...w, kills, ...more, bodies };
  if (moves) made.set(out, { from: w, moves });
  return out;
}
/** An imagined world that is another one with a few units changed: that one, and each of those units before and after. */
interface Made { readonly from: World; readonly moves: readonly (readonly [Body, Body])[] }
const made = new WeakMap<World, Made>();
/** What the world was made from, when units only moved or were hurt in it: for those who remember what they worked out about that one. */
export const movesOf = (w: World): Made | undefined => made.get(w);

export const side = (w: World, seat: Seat): Body[] => [...w.bodies.values()].filter((b) => b.owner === seat);
