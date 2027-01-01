// The movement expert: which unit moves next, how and where to; arrivals from reserve, getting out of
// transports, and Rapid Ingress. Units move one after another and the plan is made afresh each time.
import { ownMoveDifference } from '@w40k/engine/rules/movement';
import type { Decision } from '@w40k/net';
import { dist, PX } from '../facts/geometry.ts';
import type { Pt } from '../facts/geometry.ts';
import { bodyGap, engaged, ENGAGED } from '../facts/threat.ts';
import { centre, has, isAircraft, isBig, onTable, placed, shifted, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import type { MoveKind, MoveModel, MoveScorer } from '../models/movement.ts';
import type { MoveOptions, MoveSpot, SetupRules } from '../placement/index.ts';
import { coherent } from '../placement/index.ts';
import type { Dict } from '../position.ts';
import { guides } from './guides.ts';
import { best, doctrines, enemies, flag, followUp, groupPositions, marching, mine, Prices, step } from './shared.ts';
import type { Doing } from './shared.ts';
import { windowOptions } from './stratagems.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'movement';
/** How many rough ideas per unit are kept for exact placement. */
const KEEP = 5;

type Kind = 'NORMAL' | 'ADVANCE' | 'FALL_BACK';

export interface MovementOptions {
  /** The trained model: it scores every move of the list and the best few go on (.llm/new-ai-phase-models.md). Without it the judge's first impression does. */
  readonly model?: MoveModel;
  /** Also lists moves that are often worth a look (guides.ts). They are scored like all the others. */
  readonly guides?: boolean;
  /** How many moves of each kind and unit go on. */
  readonly keep?: number;
}

/** One move on the list, with the unit as it would stand (roughly: the exact places come with `finish`). */
export interface Idea { readonly kind: MoveKind; readonly at: Body; readonly flying: boolean; readonly can: Doing; readonly guide?: string; readonly option: () => Option }

/** How the list is made and who scores it. */
interface How {
  readonly keep: number;
  readonly guides: boolean;
  readonly score: MoveScorer | null;
}

export function createMovementExpert(o: MovementOptions = {}): Expert {
  const how = (look: Look): How => ({ keep: (o.keep ?? KEEP) * look.wide, guides: o.guides ?? false, score: o.model ? o.model.scorer(look.world) : null });
  return {
  name: o.model ? `${NAME} (${o.model.name})` : NAME,
  suggest(look) {
    const h = how(look);
    const prices = new Prices(look);
    const foes = enemies(look);
    const started = Object.entries(((look.rules.state.phase_state as Dict)?.movement?.active_moves ?? {}) as Dict).find(([id, m]) => {
      const b = bodyWith(look, id);
      // a move in the other player's turn (is_reactive_move): the unit may well have moved in its own turn
      return !m.completed && b !== undefined && b.owner === look.seat && (Boolean(m.is_reactive_move) || !flag(b, 'moved'));
    });
    // Readied Brawlers and the like (18.06): units may get out of a transport that has moved, and the game waits until each has or has not
    const out18 = ((look.rules.state.phase_state as Dict)?.movement?._ork11e_assault_disembark ?? {}) as Dict;
    if (Number(out18.player) === look.seat && ((out18.remaining ?? []) as unknown[]).length > 0) {
      const id = String((out18.remaining as unknown[])[0]);
      const b = look.world.bodies.get(id);
      return [step(look, NAME, 'stays aboard', [{ type: 'SKIP_ASSAULT_DISEMBARK', actor_unit_id: id, player: look.seat, payload: { unit_id: id } }], look.world, 0),
        ...(b ? disembark(look, prices, foes, b, h, true) : [])].map((o) => ({ ...o, unit: id }));
    }
    if (started) return finishMove(look, prices, foes, started[0], started[1] as Dict, h).map((o) => sentAs(o, bodyWith(look, started[0])!.id, started[0]));
    const out: Option[] = [];
    const seen = new Set<string>();
    for (const a of look.offers) {
      const id = String(a.actor_unit_id ?? a.unit_id ?? '');
      const b = look.world.bodies.get(id);
      if (a.type === 'END_MOVEMENT') { out.push(step(look, NAME, 'end movement', [{ type: 'END_MOVEMENT', player: look.seat }], lateReserves(look), 0)); continue; }
      // 09.07: a desperate escape can destroy the whole unit, and the game still waits for its move to end
      if (!b && a.type === 'CONFIRM_UNIT_MOVE') out.push(step(look, NAME, 'close the move of a destroyed unit', [{ type: a.type, actor_unit_id: id, player: look.seat }], look.world, 0));
      if (!b || seen.has(`${a.type}|${id}`)) continue;
      seen.add(`${a.type}|${id}`);
      // the game lists some units that cannot move after all (just arrived, say)
      if (String(a.type).startsWith('BEGIN_') && look.rules.refusal(begin(look, a.type, id)) !== null) continue;
      const before = out.length;
      switch (a.type) {
        case 'BEGIN_NORMAL_MOVE': out.push(...moves(look, prices, foes, b, 'NORMAL', b.stats.move, begin(look, a.type, id), h)); break;
        case 'BEGIN_ADVANCE': out.push(...advance(look, prices, foes, b, h)); break;
        case 'BEGIN_FALL_BACK': out.push(...moves(look, prices, foes, b, 'FALL_BACK', b.stats.move, begin(look, a.type, id), h)); break;
        case 'PLACE_REINFORCEMENT': out.push(...arrive(look, prices, foes, b, h)); break;
        case 'DISEMBARK_UNIT': out.push(...disembark(look, prices, foes, b, h)); break;
        default: break;
      }
      for (let i = before; i < out.length; i++) out[i] = { ...out[i]!, unit: id };
    }
    return out;
  },
  answer(look, d) {
    if (d.kind === 'rapid_ingress') return rapidIngress(look, d, how(look));
    return windowOptions(look, d, NAME);
  },
  };
}

export const movementExpert: Expert = createMovementExpert();

/**
 * The same expert in a hurry, for the players inside the AI's head (think.ts): it settles the order of the units once,
 * then plans only the unit whose go it is instead of every unit before every move. `order`: units first in line.
 */
export function quickMovement(order?: readonly string[]): Expert {
  let line = order && [...order];
  let turn = '';
  const unit = (a: Dict): string => String(a.actor_unit_id ?? a.unit_id ?? '');
  return {
    ...movementExpert,
    name: `${NAME} (quick)`,
    suggest(look) {
      const now = `${look.world.round}-${look.world.turn}`;
      if (turn !== '' && turn !== now) line = undefined;
      turn = now;
      if (!line) {
        const all = movementExpert.suggest(look);
        const top = new Map<string, number>();
        for (const o of all) if (o.unit) top.set(o.unit, Math.max(top.get(o.unit) ?? -1, value(look, o)));
        line = [...top].sort((a, b) => b[1] - a[1]).map(([id]) => id);
        return all;
      }
      const end = look.offers.filter((a) => a.type === 'END_MOVEMENT');
      const ids = new Set(look.offers.map(unit).filter((id) => id !== ''));
      // units that were not in line (just out of a transport, say) go last
      for (const id of [...line.filter((x) => ids.has(x)), ...[...ids].filter((x) => !line!.includes(x))]) {
        const some = movementExpert.suggest({ ...look, offers: look.offers.filter((a) => unit(a) === id) });
        if (some.length > 0) return [...some, ...movementExpert.suggest({ ...look, offers: end })];
      }
      return movementExpert.suggest({ ...look, offers: end });
    },
  };
}

function value(look: Look, o: Option): number {
  let s = 0;
  for (const x of o.outcomes) s += x.p * (look.judge.winChance(x.world, look.seat) + (x.bonus ?? 0));
  return s;
}

export const begin = (look: Look, type: string, id: string, payload: Dict = {}): Dict => ({ type, actor_unit_id: id, payload, player: look.seat });

/** 20.03: whatever is still in reserve at the end of round 3 is destroyed. */
function lateReserves(look: Look): World {
  if (look.world.round < 3) return look.world;
  return withBodies(look.world, mine(look).filter((b) => b.where === 'reserves').map((b) => [b.id, null] as const));
}

// ── moving on the table ─────────────────────────────────────────────────

export function doing(look: Look, b: Body, kind: Kind | 'STAY' | 'ARRIVE'): Doing {
  const lets = (k: string): boolean => flag(b, k);
  const can = !flag(b, 'cannot_charge');
  if (look.world.turn !== b.owner) return { guns: 'none', charge: false }; // a move in the enemy's turn: nothing follows it now
  // Combat Doctrines: Assault "that advance move does not prevent this unit from being eligible to declare a charge"; Devastator
  // "This unit's ranged attacks have [ASSAULT]"; Tactical "that fall-back move does not prevent this unit from being eligible
  // to shoot and eligible to declare a charge"
  const doctrine = (d: string): boolean => doctrines(look, b).includes(d);
  switch (kind) {
    case 'ADVANCE': return { guns: lets('effect_advance_and_shoot') || doctrine('devastator') ? 'all' : 'assault', charge: lets('effect_advance_and_charge') || doctrine('assault') };
    case 'FALL_BACK': return { guns: lets('effect_fall_back_and_shoot') || doctrine('tactical') ? 'all' : 'none', charge: lets('effect_fall_back_and_charge') || doctrine('tactical') };
    default: return { guns: 'all', charge: can };
  }
}

const with1 = (look: Look, b: Body, at: Body): World => withBodies(look.world, [[b.id, at]]);

/** Win chance of the unit ending there, with what it can still do this turn. */
export function worth(look: Look, prices: Prices, foes: readonly Body[], b: Body, moved: Body, can: Doing): number {
  return look.judge.winChance(with1(look, b, moved), look.seat) + followUp(look, prices, moved, can, foes);
}

function flight(look: Look, b: Body): MoveOptions[] {
  // 21.03: FLY units may take to the skies: 2" less, over everything, unless something keeps them on the ground (Madcap Artillery)
  const { ctx, state } = look.rules;
  return has(b, 'FLY') && !ctx.codex.any('cannot_take_to_skies', { ctx, state }, b.id) ? [{}, { flying: true }] : [{}];
}
const reachFor = (inches: number, o: MoveOptions): number => (o.flying ? Math.max(0, inches - 2) : inches);

/** Every place on the list for one kind of move: the whole grid, and the guides when asked for. */
export function moveIdeas(look: Look, prices: Prices, foes: readonly Body[], b: Body, kind: Kind, inches: number, first: Dict | null, withGuides: boolean, opts: readonly MoveOptions[] = flight(look, b), more: (cap: number, o: MoveOptions) => readonly (MoveSpot & { guide?: string })[] = () => []): Idea[] {
  const can = doing(look, b, kind);
  const now = followUp(look, prices, b, doing(look, b, 'STAY'), foes);
  const flags = kind === 'ADVANCE' ? { advanced: true, moved: true } : kind === 'FALL_BACK' ? { fell_back: true, moved: true } : { moved: true };
  const out: Idea[] = [];
  for (const o of opts) {
    const cap = reachFor(inches, o);
    if (cap <= 0) continue;
    const mode: MoveOptions = kind === 'FALL_BACK' && !isBig(b) ? { ...o, through: escapes(look, b) } : o;
    const grid = look.place.moveSpots(b, cap, mode);
    const list: (MoveSpot & { guide?: string })[] = [...grid, ...(withGuides ? guides(look, b, cap, grid, foes) : []), ...more(cap, mode)];
    for (const s of list) {
      const rough = shifted(b, s.at, flags);
      const make = (at: Body, actions: readonly Dict[]): Option => step(look, NAME, `${kind.toLowerCase()} ${b.name}${o.flying ? ' (flying)' : ''}`, actions, with1(look, b, at), followUp(look, prices, at, can, foes) - now);
      out.push({ kind, at: rough, flying: Boolean(o.flying), can, ...(s.guide ? { guide: s.guide } : {}), option: () => ({ ...make(rough, []), finish: () => {
        const at = look.place.move(b, s, cap, mode);
        if (!at) return null;
        const acts: Dict[] = first ? [o.flying ? { ...first, payload: { ...first.payload, take_to_skies: true } } : first] : [];
        const order = marching(b, at.spots);
        if (!order) return null;
        const still = (i: number): boolean => dist(b.models[i].base, at.spots[i]) < 1 && Math.abs(at.spots[i].rot - b.models[i].base.rot) < 1e-6;
        const alone = b.models.every((m, i) => m.unit !== b.id || still(i));
        for (const i of order) {
          const m = b.models[i];
          const p = at.spots[i];
          const stays = still(i);
          // the engine moves a leader along with its unit, or a unit along with its leader, unless it is told where to stand
          if (stays && (m.unit !== b.id || alone)) acts.push(...stage(look, b, m.unit, m.id, [m.base], m.base.rot));
          else if (!stays) acts.push(...stage(look, b, m.unit, m.id, at.paths[i].slice(1), p.rot));
        }
        return make(placed(b, at.spots, flags), [...acts, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: b.id, player: look.seat }]);
      } }) });
    }
  }
  return out;
}

function moves(look: Look, prices: Prices, foes: readonly Body[], b: Body, kind: Kind, inches: number, first: Dict | null, how: How, opts: readonly MoveOptions[] = flight(look, b), keep = how.keep): Option[] {
  const out: Option[] = [];
  const can = doing(look, b, 'STAY');
  const stay = how.score ? how.score(b, b, 'STAY', false, can) : look.judge.winChance(look.world, look.seat) + followUp(look, prices, b, can, foes);
  const all = moveIdeas(look, prices, foes, b, kind, inches, first, how.guides, opts).map((s) => ({ s, v: how.score ? how.score(b, s.at, s.kind, s.flying, s.can) : worth(look, prices, foes, b, s.at, s.can) }));
  for (const o of opts) {
    for (const { s, v } of thin(all.filter((x) => x.s.flying === Boolean(o.flying)), keep)) {
      if (kind !== 'FALL_BACK' && first && v <= stay + 1e-5) continue;
      out.push(s.option());
    }
  }
  return out;
}

/** The best few ideas that are not all the same place. */
function thin(list: { s: Idea; v: number }[], count: number): { s: Idea; v: number }[] {
  const out: { s: Idea; v: number }[] = [];
  for (const x of list.sort((a, b) => b.v - a.v)) {
    if (out.length >= count) break;
    if (out.every((o) => dist(centre(o.s.at), centre(x.s.at)) > 1.2 * PX || (o.s.guide !== x.s.guide && x.s.at.models.length > 1))) out.push(x);
  }
  return out;
}

/** One model's move, corner by corner. */
function stage(look: Look, b: Body, unit: string, model: string, path: readonly { x: number; y: number }[], rot: number): Dict[] {
  return path.map((p) => ({ type: 'STAGE_MODEL_MOVE', actor_unit_id: b.id, player: look.seat, payload: { model_id: model, model_source_unit_id: unit, dest: [p.x, p.y], rotation: rot } }));
}

/** 09.07: a unit falling back in a desperate escape may pass through the enemies it is engaged with. */
function escapes(look: Look, b: Body): ReadonlySet<string> {
  return new Set(b.shocked ? enemies(look).filter((e) => engaged(b, e)).map((e) => e.id) : []);
}

/** 09.05: the roll comes first; the place is chosen when it is known. */
function advance(look: Look, prices: Prices, foes: readonly Body[], b: Body, how: How): Option[] {
  if (isAircraft(b)) return [];
  const can = doing(look, b, 'ADVANCE');
  const flags = { advanced: true, moved: true };
  const now = followUp(look, prices, b, doing(look, b, 'STAY'), foes);
  const c = centre(b);
  const spots = look.place.moveSpots(b, b.stats.move + 6).map((s) => ({ s, d: s.route ? s.route.inches : dist(c, s.at) / PX, v: 0 }));
  if (spots.length === 0) return [];
  for (const x of spots) x.v = how.score ? how.score(b, shifted(b, x.s.at, flags), 'ADVANCE', false, can) : worth(look, prices, foes, b, shifted(b, x.s.at, flags), can);
  const outcomes = [];
  for (let r = 1; r <= 6; r++) {
    let top = null as (typeof spots)[number] | null;
    for (const x of spots) if (x.d <= b.stats.move + r && (!top || x.v > top.v)) top = x;
    if (!top) return [];
    const at = shifted(b, top.s.at, flags);
    outcomes.push({ p: 1 / 6, world: with1(look, b, at), bonus: followUp(look, prices, at, can, foes) - now - 0.0005 });
  }
  return [{ by: NAME, label: `advance ${b.name}`, actions: [begin(look, 'BEGIN_ADVANCE', b.id)], outcomes }];
}

/** The unit this one is part of: a leader whose unit has just died still belongs to it for a moment. */
const bodyWith = (look: Look, id: string): Body | undefined => look.world.bodies.get(id) ?? [...look.world.bodies.values()].find((b) => b.parts.includes(id));

/** The same option with the actions in the name the game gave to the move. */
function sentAs(o: Option, from: string, to: string): Option {
  if (from === to) return o;
  const finish = o.finish;
  return { ...o, actions: o.actions.map((a) => (a.actor_unit_id === from ? { ...a, actor_unit_id: to } : a)), ...(finish ? { finish: () => { const f = finish(); return f && sentAs(f, from, to); } } : {}) };
}

/** A move already announced (an advance after its roll, or one a stratagem window interrupted). */
function finishMove(look: Look, prices: Prices, foes: readonly Body[], id: string, m: Dict, how: How): Option[] {
  const b = bodyWith(look, id);
  if (!b) return [];
  const kind = String(m.mode) as Kind;
  // the game keeps the distance of the unit's own models; a slower leader goes less far (03.01.01)
  const units = look.rules.state.units as Dict;
  const slower = m.is_reactive_move ? 0 : Math.max(0, ...b.parts.slice(1).filter((p) => p !== id).map((p) => -ownMoveDifference({ ctx: look.rules.ctx, state: look.rules.state } as never, units[id], units[p])));
  const cap = Math.max(0, Number(m.move_cap_inches ?? 0) - slower);
  const out: Option[] = [];
  const staged = ((m.staged_moves ?? []) as unknown[]).length > 0;
  if (staged) out.push(step(look, NAME, 'start the move again', [{ type: 'RESET_UNIT_MOVE', actor_unit_id: id, player: look.seat }], look.world, 0.5));
  else out.push(...moves(look, prices, foes, b, kind, cap, null, how, [{ flying: Boolean(m.took_to_skies) }], how.keep * 3));
  // the move was announced, but a stratagem since then has changed how far it goes and no place fits: it is called off
  if (kind === 'FALL_BACK' && !staged) out.push(step(look, NAME, `${b.name} stays after all`, [{ type: 'RESET_UNIT_MOVE', actor_unit_id: id, player: look.seat }, { type: 'REMAIN_STATIONARY', actor_unit_id: id, player: look.seat }], look.world, -0.02));
  // 09.05: having advanced, the unit may still stay where it is, but 03.03: a move ends in coherency, if that can be done at all
  if (kind !== 'FALL_BACK' && !staged) {
    const apart = coherent(b.models.map((x) => x.base)) ? 0 : 1;
    const still = { ...b, flags: { ...b.flags, moved: true, advanced: kind === 'ADVANCE' } };
    out.push(step(look, NAME, `${b.name} stays`, [{ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, player: look.seat }], with1(look, b, still), followUp(look, prices, b, doing(look, b, kind), foes) - followUp(look, prices, b, doing(look, b, 'STAY'), foes) - apart));
  }
  return out;
}

// ── arriving ────────────────────────────────────────────────────────────

interface Arrival { readonly type: 'deep_strike' | 'strategic_reserves'; readonly rules: SetupRules }

function arrivals(look: Look, b: Body): Arrival[] {
  const { table, round } = look.world;
  const away = 8 * PX + 4; // 20.04, 24.09: more than 8"
  const out: Arrival[] = [];
  const u = (look.rules.state.units as Dict)[b.id] as Dict;
  if (/deep strike/i.test(b.stats.abilities) || u.reserve_type === 'deep_strike') out.push({ type: 'deep_strike', rules: { away } });
  if (u.reserve_type !== 'deep_strike') {
    const foeZone = table.zones[b.owner === 1 ? 2 : 1];
    // 20.04: wholly within 6" of a battlefield edge; not in the enemy's deployment zone before round 3
    out.push({ type: 'strategic_reserves', rules: { away, test: (m, at) => {
      const r = m.base.r;
      const edge = Math.min(at.x, at.y, table.width - at.x, table.height - at.y);
      return edge + r <= 6 * PX - 1 && (round >= 3 || !overlapsZone(at, r, foeZone));
    } } });
  }
  return out;
}

function overlapsZone(at: Pt, r: number, zone: readonly Pt[]): boolean {
  if (zone.length < 3) return false;
  let inside = false;
  let near = Infinity;
  for (let i = 0, j = zone.length - 1; i < zone.length; j = i++) {
    const p = zone[i];
    const q = zone[j];
    if (p.y > at.y !== q.y > at.y && at.x < ((q.x - p.x) * (at.y - p.y)) / (q.y - p.y) + p.x) inside = !inside;
    const l = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((at.x - p.x) * (q.x - p.x) + (at.y - p.y) * (q.y - p.y)) / l));
    near = Math.min(near, Math.hypot(at.x - p.x - t * (q.x - p.x), at.y - p.y - t * (q.y - p.y)));
  }
  return inside || near < r + 1;
}

/** Every place on the list for setting a unit up from reserve. `more`: places to add (spacing 2.5" otherwise). */
export function arriveIdeas(look: Look, prices: Prices, foes: readonly Body[], b: Body, type = 'PLACE_REINFORCEMENT', mover = true, more: (rules: SetupRules) => readonly Pt[] = () => []): Idea[] {
  const can: Doing = mover ? { guns: 'all', charge: !isAircraft(b) } : { guns: 'none', charge: false };
  const at = (p: Pt): Body => placed(b, b.models.map((m) => ({ x: p.x, y: p.y, rot: m.base.rot })), { arrived: true });
  return arrivals(look, b).flatMap((way) => {
    const list = look.place.setupSpots(b, way.rules, 2.5);
    const idea = (p: Pt, guide?: string): Idea => {
      const make = (to: Body, actions: readonly Dict[]): Option => step(look, NAME, `${b.name} arrives (${way.type})`, actions, with1(look, b, to), followUp(look, prices, to, can, foes));
      const rough = at(p);
      return { kind: 'ARRIVE', at: rough, flying: way.type === 'deep_strike', can, ...(guide ? { guide } : {}), option: () => ({ ...make(rough, []), finish: () => {
        const fit = look.place.setup(b, p, way.rules);
        if (!fit) return null;
        const pos = groupPositions(look, b, fit);
        const a: Dict = { type, unit_id: b.id, model_positions: pos[b.id].positions, model_rotations: pos[b.id].rotations, placement_type: way.type, player: look.seat };
        const joined = b.parts.slice(1);
        if (joined.length > 0) {
          a.character_model_positions = Object.fromEntries(joined.map((j) => [j, pos[j].positions]));
          a.character_model_rotations = Object.fromEntries(joined.map((j) => [j, pos[j].rotations]));
        }
        return make(placed(b, fit.spots, { arrived: true }), [a]);
      } }) };
    };
    return [...list.map((p) => idea(p)), ...more(way.rules).map((p) => idea(p, 'random'))];
  });
}

function arrive(look: Look, prices: Prices, foes: readonly Body[], b: Body, how: How, type = 'PLACE_REINFORCEMENT', mover = true): Option[] {
  const all = arriveIdeas(look, prices, foes, b, type, mover);
  const value = (s: Idea): number => (how.score ? how.score(b, s.at, s.kind, s.flying, s.can) : worth(look, prices, foes, b, s.at, s.can));
  // a unit that has to arrive this phase (the game does not let it end before: Archeotech Teleport-shunter) goes wherever it fits, not only to the best few places
  const must = type === 'PLACE_REINFORCEMENT' && Object.keys(b.flags).some((f) => f.endsWith('must_ingress'));
  return [true, false].flatMap((deep) => best(all.filter((s) => s.flying === deep), value, must ? all.length : how.keep)).map((s) => s.option());
}

function rapidIngress(look: Look, d: Decision, how: How): Option[] {
  const prices = new Prices(look);
  const foes = enemies(look);
  const waiting = String((look.rules.state.phase_state as Dict)?.movement?._rapid_ingress_unit_id ?? '');
  const say = (type: string, more: Dict = {}): Dict => ({ type, player: d.actingPlayer, ...more });
  if (waiting !== '') {
    const b = look.world.bodies.get(waiting);
    return [...(b ? arrive(look, prices, foes, b, how, 'PLACE_RAPID_INGRESS_REINFORCEMENT', false) : []), step(look, NAME, 'no room for Rapid Ingress', [say('DECLINE_RAPID_INGRESS')], look.world, -0.001)];
  }
  const out: Option[] = [step(look, NAME, 'no Rapid Ingress', [say('DECLINE_RAPID_INGRESS')])];
  const ids = ((d.data.eligible_units ?? []) as (Dict | string)[]).map((u) => (typeof u === 'string' ? u : String(u.unit_id)));
  for (const id of ids) {
    const b = look.world.bodies.get(id);
    if (!b) continue;
    const top = arrive(look, prices, foes, b, how, 'PLACE_RAPID_INGRESS_REINFORCEMENT', false).find((o) => o.finish?.());
    if (top) out.push({ ...top, finish: undefined, label: `Rapid Ingress: ${b.name}`, actions: [say('USE_RAPID_INGRESS', { unit_id: id })], outcomes: top.outcomes.map((o) => ({ ...o, bonus: (o.bonus ?? 0) - prices.command() })) });
  }
  return out;
}

// ── getting out of a transport (18.04) ──────────────────────────────────

/** Every place on the list for getting out of the transport it is in, and what the hand-made first impression says of it. */
export function disembarkIdeas(look: Look, prices: Prices, foes: readonly Body[], b: Body, assault = false): { ideas: Idea[]; valueOf: (s: Idea) => number } {
  const carrier = b.inside ? look.world.bodies.get(b.inside) : undefined;
  if (!carrier || !onTable(carrier)) return { ideas: [], valueOf: () => 0 };
  const drove = flag(carrier, 'moved') || flag(carrier, 'moved_this_phase');
  // wholly within 3". The 6" of a combat disembark is only for a unit that cannot be set up within 3", and costs hazard rolls and battle-shock: never chosen
  const range = 3 * PX;
  const hull = carrier.models[0].base;
  const rules: SetupRules = { away: ENGAGED + 2, test: (m, at) => Math.max(0, bodyGap({ ...b, models: [{ ...m, base: { ...m.base, x: at.x, y: at.y, rot: at.rot } }] }, carrier)) + 2 * m.base.r <= range - 2 && dist(at, hull) > 0 };
  // 18.04: no charge after getting out of a transport that has moved, unless it is an assault disembark (18.06)
  const can: Doing = { guns: 'all', charge: !drove || assault };
  const spread = (p: Pt): Body => placed(b, b.models.map((m) => ({ x: p.x, y: p.y, rot: m.base.rot })), { disembarked: true });
  // stepping out before the transport moves leaves the unit's own move to come
  const later = (p: Pt): number => {
    let top = worth(look, prices, foes, b, spread(p), can);
    if (!drove) for (let a = 0; a < 8; a++) {
      const q = { x: p.x + Math.cos((a * Math.PI) / 4) * b.stats.move * PX, y: p.y + Math.sin((a * Math.PI) / 4) * b.stats.move * PX };
      if (q.x < PX || q.y < PX || q.x > look.world.table.width - PX || q.y > look.world.table.height - PX) continue;
      top = Math.max(top, worth(look, prices, foes, b, spread(q), can));
    }
    return top;
  };
  const values = new Map<Idea, number>();
  const spotOf = new Map<Idea, Pt>();
  const valueOf = (s: Idea): number => { let v = values.get(s); if (v === undefined) values.set(s, (v = later(spotOf.get(s)!))); return v; };
  const ideas = look.place.setupSpots(b, rules, 1.5).map((p) => {
    const idea: Idea = { kind: 'DISEMBARK', at: spread(p), flying: false, can, option: () => {
      const make = (to: Body, actions: readonly Dict[]): Option => {
        const world = with1(look, b, to);
        return step(look, NAME, `${b.name} gets out`, actions, world, valueOf(idea) - look.judge.winChance(world, look.seat));
      };
      return { ...make(spread(p), []), finish: () => {
        const fit = look.place.setup(b, p, rules);
        if (!fit) return null;
        const own = fit.spots.filter((_s, i) => b.models[i].unit === b.id).map((s) => ({ x: s.x, y: s.y }));
        const others = Object.fromEntries(b.parts.slice(1).map((part) => [part, fit.spots.filter((_s, i) => b.models[i].unit === part).map((s) => ({ x: s.x, y: s.y }))]));
        return make(placed(b, fit.spots, { disembarked: true }), [
          { type: 'DISEMBARK_UNIT', actor_unit_id: b.id, player: look.seat },
          { type: 'CONFIRM_DISEMBARK', actor_unit_id: b.id, player: look.seat, payload: { positions: own, ...(b.parts.length > 1 ? { group_positions: others } : {}) } },
        ]);
      } };
    } };
    spotOf.set(idea, p);
    return idea;
  });
  return { ideas, valueOf };
}

function disembark(look: Look, prices: Prices, foes: readonly Body[], b: Body, how: How, assault = false): Option[] {
  const { ideas, valueOf } = disembarkIdeas(look, prices, foes, b, assault);
  return best(ideas, (s) => (how.score ? how.score(b, s.at, s.kind, s.flying, s.can) : valueOf(s)), how.keep).map((s) => s.option());
}
