// The command model's moves (.llm/new-ai-plans/command.md): what a plan is, what it is expected to lead to, which moves the
// engine allows, and how the model decides. One STEP at a time, the way the engine asks; after each step the list is made anew.
//
// What a move does is read from the engine once, when it is listed (a rehearsal on the AI's private copy), and kept in the plan
// as plain numbers and flags. actOf only applies what the plan says, so play and dealing see the same card.
import { getPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { Phase } from '@w40k/engine/state';
import { DECK } from '../cards/build.ts';
import { twoD6 } from '../facts/dice.ts';
import { commandExpert } from '../experts/command.ts';
import type { Expert, Look, Option, Outcome } from '../experts/types.ts';
import { hurt, onTable, readWorld, side, withBodies } from '../facts/world.ts';
import type { Body, Stats, World } from '../facts/world.ts';
import type { Decision } from '@w40k/net';
import type { Act, ActCard, ActModel, ActTarget, Plan, Sight } from '../models/general-action.ts';
import type { Dict } from '../position.ts';
import { bestActs } from './part.ts';
import type { ActPart, Idea } from './part.ts';

const NAME = 'command';

const KINDS = [
  'end', 'battle-shock test', 'pass automatically', 'stratagem', 'no stratagem', 'call',
  'doctrine: shoot after advancing', 'doctrine: charge after advancing', 'doctrine: act after falling back', 'no doctrine',
  'swap a card', 'discard a card', 'hold a card', 'choose', 'card action', 'no card action', 'leave', 'stay',
] as const;
export type CommandKind = (typeof KINDS)[number];

/** What a move changes about one unit, as the engine showed it. */
export interface Patch {
  readonly id: string;
  /** Flags that are new or changed; null: taken away. */
  readonly flags?: Readonly<Record<string, unknown>>;
  readonly shocked?: boolean;
  readonly stats?: Readonly<Partial<Record<'toughness' | 'save' | 'invuln' | 'fnp' | 'move' | 'leadership', number>>>;
  /** Models left, when the unit loses some (a split unit). */
  readonly keep?: number;
  /** Wounds it loses to dice the move rolls (Breakin' Heads): on the card their expectation. */
  readonly hurt?: number;
  /** A leader of the unit that leaves the table without it. */
  readonly without?: string;
  readonly where?: Body['where'];
}

export type CommandPlan = Plan & {
  readonly kind: CommandKind;
  readonly unit?: string;
  readonly objective?: string;
  /** What a card action is aimed at: objectives, units or terrain. */
  readonly aims?: readonly string[];
  /** Mission cards kept back as the turn ends. */
  readonly holds?: readonly string[];
  /** Which mission card in hand goes. */
  readonly card?: number;
  /** Mission cards (by id) that leave the hand as the turn ends: those scored. */
  readonly gone?: readonly string[];
  /** Command Points it brings, or costs (less than 0). */
  readonly cp?: number;
  /** Points it books at once. */
  readonly vp?: number;
  readonly patches?: readonly Patch[];
};

// ── what a plan is expected to lead to ──────────────────────────────────

const bodyOf = (world: World, id: string): Body | undefined => world.bodies.get(id) ?? [...world.bodies.values()].find((b) => b.parts.includes(id));

const STATS = ['toughness', 'save', 'invuln', 'fnp', 'move', 'leadership'] as const;

function patched(b: Body, p: Patch): Body {
  const flags: Dict = { ...b.flags };
  for (const [k, v] of Object.entries(p.flags ?? {})) if (v === null) delete flags[k]; else flags[k] = v;
  const shocked = p.shocked ?? b.shocked;
  const models = p.keep !== undefined && p.keep < b.models.length ? b.models.slice(0, p.keep) : p.stats ? [...b.models] : b.models;
  return {
    ...b, flags, shocked, models, core: models,
    ...(p.stats ? { stats: { ...b.stats, ...p.stats } as Stats } : {}),
    ...(p.where ? { where: p.where } : {}),
    wounds: models.reduce((a, m) => a + m.wounds, 0),
    oc: shocked ? 0 : models.reduce((a, m) => a + m.oc, 0),
  };
}

/** The unit without one of its leaders: what stays on the table. */
function without(b: Body, part: string): Body {
  const models = b.models.filter((m) => m.unit !== part);
  return { ...b, parts: b.parts.filter((x) => x !== part), models, core: models, wounds: models.reduce((a, m) => a + m.wounds, 0), oc: b.shocked ? 0 : models.reduce((a, m) => a + m.oc, 0) };
}

/** null: nothing of the unit is left. */
function changedBy(u: Body, x: Patch): Body | null {
  const v = patched(x.without === undefined ? u : without(u, x.without), x);
  return x.hurt === undefined ? v : hurt(v, x.hurt);
}

/** The card a swap draws: it is in the hand afterwards and nobody knows which it is. */
const UNSEEN: Dict = { id: 'unseen' };

function actOf({ world, seat }: Sight, plan: Plan): Act {
  const p = plan as CommandPlan;
  const b = p.unit === undefined ? undefined : bodyOf(world, p.unit);
  const changed = (p.patches ?? []).flatMap((x): [string, Body | null][] => { const u = bodyOf(world, x.id); return u ? [[u.id, changedBy(u, x)]] : []; });
  const more: Partial<World> = {
    ...(p.cp ? { cp: { ...world.cp, [seat]: world.cp[seat] + p.cp } } : {}),
    ...(p.vp ? { vp: { ...world.vp, [seat]: world.vp[seat] + p.vp } } : {}),
    // only ever cards that go: which one is drawn next is nobody's to know
    ...(p.card === undefined && !p.gone ? {} : { cards: { ...world.cards, [seat]: [...world.cards[seat].filter((c, i) => i !== p.card && !p.gone?.includes(String(c.id))), ...(p.kind === 'swap a card' ? [UNSEEN] : [])] } }),
  };
  const after = changed.length === 0 && Object.keys(more).length === 0 ? world : withBodies(world, changed, more);
  const targets: ActTarget[] = [];
  if (p.objective !== undefined) targets.push({ objective: p.objective });
  for (const id of p.aims ?? []) {
    const u = bodyOf(world, id);
    if (world.table.objectives.some((o) => o.id === id)) targets.push({ objective: id });
    else if (u) targets.push({ unit: u.id });
    // (anything else a card aims at is a piece of terrain)
    else targets.push({ area: id });
  }
  for (const [id] of changed) if (id !== b?.id) targets.push({ unit: id });
  const then = b ? after.bodies.get(b.id) : undefined;
  const can = then && onTable(then) ? { shoot: true, charge: true, act: !then.shocked } : {};
  return { kind: p.kind, unit: b?.id ?? null, targets, after, can };
}

/** What the user has said yes to (.llm/new-ai-phase-models.md, addition 6): the own Command Points and which mission cards are held. */
export const HAND: readonly string[] = ['battle.myCp', 'battle.myCardCount', ...DECK.map((id) => `secondary.${id}`)];

const card: ActCard = { phase: 'command', kinds: KINDS, more: [], battle: HAND, actOf };

// ── the list of moves ───────────────────────────────────────────────────

/** Offered by the game and left to today's expert on purpose: forced or tiny. */
export const LEFT_OUT: ReadonlySet<string> = new Set(['REMOVE_MODEL_FOR_COHERENCY', 'USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL', 'BEGIN_BATTLE_SHOCK_STEP']);
/** Offers nobody here knows, counted by type, and moves the rules refused: nothing is dropped without a word. */
export const dropped: Map<string, number> = new Map();
function drop(what: string, why: string): null {
  const n = dropped.get(what) ?? 0;
  if (n === 0) console.log(`command model: ${what} left off the list (${why})`);
  dropped.set(what, n + 1);
  return null;
}

/** Once-a-battle calls: when to make one is the model's decision, never taken because it is free. */
const CALLS: ReadonlySet<string> = new Set(['CALL_WAAAGH', 'PLANT_WAAAGH_BANNER', 'USE_HOWLING_ONSLAUGHT']);

/** Whether these actions make such a call; in a stratagem window it is the War Cry. */
export const makesCall = (actions: readonly Dict[]): boolean => actions.some((a) => CALLS.has(String(a.type)) || (a.type === 'USE_WINDOW_STRATAGEM' && /war_cry/.test(String(a.stratagem_id))));

const DOCTRINE: Readonly<Record<string, CommandKind>> = { devastator: 'doctrine: shoot after advancing', assault: 'doctrine: charge after advancing', tactical: 'doctrine: act after falling back' };

const say = (look: Look, a: Dict): Dict => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? look.seat }; };

/** The end of the turn stops to ask before any card is scored. What gets it going again: a model taken off for coherency (which one
 *  does not change what is scored), or no to the question; then the turn is ended again. [] where the turn is not waiting. */
function onwards(state: Dict, actions: readonly Dict[], asked: Dict | undefined): Dict[] {
  const end = actions.find((a) => a.type === 'END_SCORING');
  if (!end) return [];
  const s = (state.phase_state?.scoring ?? {}) as Dict;
  const off = s._awaiting_coherency_removal ? (s._coherency_removal_pending as Dict[])[0] : undefined;
  if (off) return [{ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: off.unit_id, model_id: (off.offenders as unknown[])[0], player: off.player }];
  if (actions.at(-1)!.type === 'REMOVE_MODEL_FOR_COHERENCY') return [end];
  if (actions.at(-1) !== end || !asked) return [];
  const unit = { unit_id: (asked.data as Dict | undefined)?.unit_id };
  const no = asked.kind === 'card_action' ? { type: 'SKIP_CARD_ACTION' } : asked.kind === 'acrobatic_escape' ? { type: 'DECLINE_ACROBATIC_ESCAPE_VANISH', ...unit }
    : asked.kind === 'end_turn_redeploy' ? { type: 'DECLINE_END_TURN_REDEPLOY', ...unit } : null;
  return no ? [{ ...no, player: asked.player }, end] : [];
}

type Seen = { cp: number; vp: number; gone: string[]; patches: Patch[] };
/** What the engine makes of one run of a move, and the wounds each unit lost in it. */
type Run = Seen & { readonly lost: ReadonlyMap<string, number> };

/** One run of these actions on the private copy: the Command Points, the points and the units that come out of it different. */
function run(look: Look, actions: readonly Dict[]): Run | string {
  let out: Run | null = null;
  let more: Dict[] = [];
  const units = new Set(Object.keys(look.rules.state.units as Dict));
  const done = look.rules.rehearse(actions, (state, last) => {
    more = onwards(state as Dict, actions, last.events.find((e) => e.type === 'decision_required') as Dict | undefined);
    // A split (Unleash the Lions) makes units the cards of this move don't have: the models go into them, none is lost.
    const split = Object.keys((state as Dict).units as Dict).some((id) => !units.has(id));
    const was = look.world;
    const now = readWorld(look.rules.ctx, state, was.table, was, was.bodies.values().next().value?.exact ?? false);
    const patches: Patch[] = [];
    const lost = new Map<string, number>();
    for (const [id, a] of was.bodies) {
      const b = now.bodies.get(id);
      if (!b) { if (!split) lost.set(id, a.wounds); continue; }
      if (a === b) continue;
      if (!split && b.wounds < a.wounds) lost.set(id, a.wounds - b.wounds);
      const flags: Dict = {};
      for (const k of new Set([...Object.keys(a.flags), ...Object.keys(b.flags)])) if (JSON.stringify(a.flags[k]) !== JSON.stringify(b.flags[k])) flags[k] = b.flags[k] ?? null;
      const stats: Dict = {};
      for (const k of STATS) if (a.stats[k] !== b.stats[k]) stats[k] = b.stats[k];
      const p: Patch = {
        id,
        ...(Object.keys(flags).length > 0 ? { flags } : {}), ...(Object.keys(stats).length > 0 ? { stats } : {}),
        ...(a.shocked !== b.shocked ? { shocked: b.shocked } : {}), ...(a.where !== b.where ? { where: b.where } : {}),
        ...(!split && b.models.length < a.models.length ? { keep: b.models.length } : {}),
      };
      if (Object.keys(p).length > 1) patches.push(p);
    }
    const held = new Set(now.cards[look.seat].map((c) => String(c.id)));
    const gone = was.cards[look.seat].map((c) => String(c.id)).filter((id) => !held.has(id));
    out = { cp: now.cp[look.seat] - was.cp[look.seat], vp: now.vp[look.seat] - was.vp[look.seat], gone, patches, lost };
  }, true);
  if (!done.ok) return String(done.error);
  // (far more steps than any turn asks for, should the engine not move on)
  if (more.length === 0 || actions.length >= 40) return out!;
  const next = run(look, [...actions, ...more]);
  return typeof next === 'string' ? out! : next;
}

/** How many throws a move that rolls dice is tried with, and the moves found to roll any (label: times listed), for the report. */
const THROWS = 48;
export const diced: Map<string, number> = new Map();

/** The same for the end of the turn: what is booked and which cards go is no throw of dice (the enemy's turn, which begins, rolls them). */
function ended(look: Look, actions: readonly Dict[]): Seen | null {
  const seeds = look.rules.ctx.seeds;
  const counter = seeds.counter;
  const got = run(look, actions);
  seeds.counter = counter;
  return typeof got === 'string' ? drop(String(actions[0]?.type), `refused: ${got}`) : got;
}

/**
 * What the engine makes of these actions. A move that rolls dice (it draws from the engine's dice) is tried with the same
 * throws at every listing: `patches` is then what is expected, and `ways` what the throws came to, each with its chance.
 */
function seen(look: Look, actions: readonly Dict[]): (Seen & { ways?: { p: number; patches: Patch[] }[] }) | null {
  const seeds = look.rules.ctx.seeds;
  const counter = seeds.counter;
  const first = run(look, actions);
  if (typeof first === 'string') { seeds.counter = counter; return drop(String(actions[0]?.type), `refused: ${first}`); }
  if (seeds.counter === counter) return first;
  const runs: Run[] = [];
  for (let k = 1; k <= THROWS; k++) {
    seeds.counter = k * 1000;
    const r = run(look, actions);
    if (typeof r !== 'string') runs.push(r);
  }
  seeds.counter = counter;
  diced.set(String(actions[0]?.stratagem_id ?? actions[0]?.type), (diced.get(String(actions[0]?.stratagem_id ?? actions[0]?.type)) ?? 0) + 1);
  // how often each thing came out: the wounds go as a number, what dice deaths change besides (count of models, stats) with them
  const ids = [...new Set(runs.flatMap((r) => [...r.patches.map((p) => p.id), ...r.lost.keys()]))];
  const ways = new Map<string, { n: number; patches: Patch[] }>();
  for (const r of runs) {
    const patches = ids.flatMap((id): Patch[] => {
      const { keep: _k, ...p } = r.patches.find((x) => x.id === id) ?? { id };
      const lost = r.lost.get(id);
      const q: Patch = { ...p, ...(lost ? { hurt: lost } : {}) };
      return Object.keys(q).length > 1 ? [q] : [];
    });
    const key = JSON.stringify(patches);
    const w = ways.get(key);
    if (w) w.n++; else ways.set(key, { n: 1, patches });
  }
  const often = [...ways.values()].sort((a, b) => b.n - a.n);
  const patches = ids.flatMap((id): Patch[] => {
    const { hurt: _h, ...p } = often.map((w) => w.patches.find((x) => x.id === id)).find((x) => x !== undefined) ?? { id };
    const mean = runs.reduce((a, r) => a + (r.lost.get(id) ?? 0), 0) / runs.length;
    const q: Patch = { ...p, ...(mean > 0 ? { hurt: Math.round(mean * 100) / 100 } : {}) };
    return Object.keys(q).length > 1 ? [q] : [];
  });
  return { cp: first.cp, vp: first.vp, gone: first.gone, patches, ways: often.map((w) => ({ p: w.n / runs.length, patches: w.patches })) };
}

/** One move with what the judge is to look at: the battle as the plan expects it, unless told otherwise. */
function idea(look: Look, label: string, plan: CommandPlan, actions: readonly Dict[], outcomes?: readonly Outcome[]): Idea {
  const unit = plan.unit === undefined ? {} : { unit: plan.unit };
  return { plan, option: { by: NAME, label, ...unit, actions, outcomes: outcomes ?? [{ p: 1, world: actOf(look, plan).after }] } };
}

/** A move whose effect the engine itself shows. */
function tried(look: Look, label: string, plan: CommandPlan, actions: readonly Dict[]): Idea | null {
  const got = seen(look, actions);
  if (!got) return null;
  const whole: CommandPlan = { ...plan, ...(got.cp ? { cp: got.cp } : {}), ...(got.vp ? { vp: got.vp } : {}), ...(got.patches.length > 0 ? { patches: got.patches } : {}) };
  // after dice the judge is asked about every way they can fall
  return idea(look, label, whole, actions, got.ways?.map(({ p, patches }) => ({ p, world: actOf(look, { ...whole, patches }).after })));
}

/**
 * Leaving the table at the end of a turn. The game can let a leader go without the unit it leads: the card then shows the
 * unit without it. The judge can't count half a unit in reserves, so for it nothing changes, as before.
 */
function leaveIdea(look: Look, id: string, action: Dict): Idea | null {
  const plan: CommandPlan = { kind: 'leave', unit: id };
  const b = bodyOf(look.world, id);
  const made = tried(look, `leaves the table: ${id}`, plan, [action]);
  if (!made || !b || b.id === id || (made.plan as CommandPlan).patches) return made;
  return idea(look, `leaves the table: ${id}`, { ...(made.plan as CommandPlan), patches: [{ id: b.id, without: id }] }, [action], [{ p: 1, world: look.world }]);
}

/** 08.03: a battle-shock test is 2D6 against the unit's Leadership. Both ways it can go; the card shows the likelier one. */
function shockTest(look: Look, a: Dict): Idea | null {
  const b = bodyOf(look.world, String(a.unit_id));
  if (!b) return null;
  const pass = twoD6(b.stats.leadership);
  const result = (shocked: boolean): World => actOf(look, { kind: 'battle-shock test', unit: b.id, patches: [{ id: b.id, shocked }] } as CommandPlan).after;
  return idea(look, `battle-shock test: ${b.name}`, { kind: 'battle-shock test', unit: b.id, patches: [{ id: b.id, shocked: pass < 0.5 }] }, [say(look, a)], [{ p: pass, world: result(false) }, { p: 1 - pass, world: result(true) }]);
}

/** Ending the phase takes every test that is still open (08.03): each of them can go both ways; the card shows the likelier one. */
function endPhase(look: Look, a: Dict): Idea {
  const open = look.offers.filter((x) => x.type === 'BATTLE_SHOCK_TEST').flatMap((x) => bodyOf(look.world, String(x.unit_id)) ?? []);
  if (open.length === 0) return idea(look, 'command phase done', { kind: 'end' }, [say(look, a)]);
  const tests = open.map((b) => ({ id: b.id, pass: twoD6(b.stats.leadership) }));
  let ways: { p: number; patches: Patch[] }[] = [{ p: 1, patches: [] }];
  for (const t of tests) ways = ways.flatMap((w) => [false, true].map((shocked) => ({ p: w.p * (shocked ? 1 - t.pass : t.pass), patches: [...w.patches, { id: t.id, shocked }] })));
  const outcomes = ways.map(({ p, patches }) => ({ p, world: actOf(look, { kind: 'end', patches } as CommandPlan).after }));
  return idea(look, 'command phase done', { kind: 'end', patches: tests.map((t) => ({ id: t.id, shocked: t.pass < 0.5 })) }, [say(look, a)], outcomes);
}

/** Every move of the Command phase: what the engine offers now. While battle-shock tests are open, going on is taking one. */
function commandIdeas(look: Look): Idea[] {
  const out: (Idea | null)[] = [];
  const testing = look.offers.some((a) => a.type === 'BATTLE_SHOCK_TEST');
  let test = false;
  for (const a of look.offers) {
    const type = String(a.type);
    const id = String(a.unit_id ?? a.target_unit_id ?? '');
    const b = id === '' ? undefined : bodyOf(look.world, id);
    const who = b ? { unit: b.id } : {};
    switch (type) {
      case 'BATTLE_SHOCK_TEST': if (!test) { out.push(shockTest(look, a)); test = true; } break;
      case 'USE_STRATAGEM': {
        const passes = /insane_bravery/.test(String(a.stratagem_id));
        out.push(tried(look, `${passes ? 'Insane Bravery' : 'stratagem'}: ${b?.name ?? id}`, { kind: passes ? 'pass automatically' : 'stratagem', ...who }, [say(look, a)]));
        break;
      }
      case 'REPLACE_SECONDARY_MISSION':
      case 'USE_NEW_ORDERS': {
        // not rehearsed: that would draw a card, and which one is to come is nobody's to know
        const i = Number(a.mission_index);
        out.push(idea(look, `swap ${String(look.world.cards[look.seat][i]?.name ?? i)}`, { kind: 'swap a card', card: i, cp: -1 }, [say(look, a)]));
        break;
      }
      case 'CALL_WAAAGH':
      case 'PLANT_WAAAGH_BANNER':
      case 'USE_HOWLING_ONSLAUGHT': out.push(tried(look, type === 'CALL_WAAAGH' ? 'Waaagh!' : String(a.description ?? type), { kind: 'call', ...who }, [say(look, a)])); break;
      case 'SELECT_COMBAT_DOCTRINE': {
        const kind = DOCTRINE[String(a.doctrine_key)];
        out.push(kind ? tried(look, `doctrine: ${String(a.doctrine_key)}`, { kind }, [say(look, a)]) : drop(type, `no such doctrine: ${String(a.doctrine_key)}`));
        break;
      }
      case 'SKIP_COMBAT_DOCTRINE': out.push(tried(look, 'no doctrine', { kind: 'no doctrine' }, [say(look, a)])); break;
      case 'USE_UNLEASH_THE_LIONS': out.push(tried(look, `split: ${b?.name ?? id}`, { kind: 'stratagem', ...who }, [say(look, a)])); break;
      // 'Not now' for a once-a-battle call is ending the phase, so that is on the list beside one even while tests are open (it takes them).
      case 'END_COMMAND': if (!testing || look.offers.some((x) => CALLS.has(String(x.type)))) out.push(endPhase(look, a)); break;
      default: if (!LEFT_OUT.has(type)) drop(type, 'no kind of move for it');
    }
  }
  return out.filter((x): x is Idea => x !== null);
}

/** What ending the turn books: points, and the scored cards leave the hand. */
const booked = (got: { vp: number; gone: readonly string[] }): { vp?: number; gone?: readonly string[] } => ({ ...(got.vp ? { vp: got.vp } : {}), ...(got.gone.length > 0 ? { gone: got.gone } : {}) });

/** The end of the own turn: discard a card, end the turn (which scores every met card), or hold cards back and end it. */
function endIdeas(look: Look): Idea[] {
  const out: (Idea | null)[] = [];
  const cards = look.world.cards[look.seat];
  for (const a of look.offers) {
    const type = String(a.type);
    if (type === 'END_SCORING') {
      // The card of the move says what is booked now; the judge keeps looking at the cards in hand, as it does today.
      const got = ended(look, [say(look, a)]);
      out.push(idea(look, 'end the turn', { kind: 'end', ...(got ? booked(got) : {}) }, [say(look, a)], [{ p: 1, world: look.world }]));
    } else if (type === 'HOLD_SECONDARY') {
      continue; // listed below, together with the end of the turn
    } else if (type === 'DISCARD_SECONDARY') {
      const i = Number(a.mission_index);
      const got = seen(look, [say(look, a)]);
      if (got) out.push(idea(look, `discard ${String(cards[i]?.name ?? i)}`, { kind: 'discard a card', card: i, ...(got.cp ? { cp: got.cp } : {}) }, [say(look, a)]));
    } else if (type === 'ACROBATIC_ESCAPE_VANISH' || type === 'END_TURN_REDEPLOY') out.push(leaveIdea(look, String(a.unit_id), say(look, a)));
    else if (type === 'DECLINE_ACROBATIC_ESCAPE_VANISH' || type === 'DECLINE_END_TURN_REDEPLOY') out.push(idea(look, `stays: ${String(a.unit_id)}`, { kind: 'stay', unit: String(a.unit_id) }, [say(look, a)]));
    else if (!LEFT_OUT.has(type)) drop(type, 'no kind of move for it');
  }
  // Holding goes with ending the turn, in one move: today's expert, which plays the turns on in a lesson, would otherwise take the
  // hold back at once. So any one or more of the waiting cards are held and the turn ends; what is to be discarded goes before.
  const waiting = look.offers.filter((a) => a.type === 'HOLD_SECONDARY' && a.hold !== false);
  const end = look.offers.find((a) => a.type === 'END_SCORING');
  let holds: Dict[][] = [[]];
  for (const a of waiting) holds = holds.concat(holds.map((h) => [...h, a]));
  for (const held of end ? holds.slice(1) : []) {
    const actions = [...held, end!].map((a) => say(look, a));
    const got = ended(look, actions);
    if (!got) continue;
    const ids = held.map((a) => String(a.mission_id));
    const names = ids.map((id) => String(cards.find((c) => c.id === id)?.name ?? id)).join(', ');
    out.push(idea(look, `hold ${names}`, { kind: 'hold a card', holds: ids, ...booked(got) }, actions, [{ p: 1, world: look.world }]));
  }
  return out.filter((x): x is Idea => x !== null);
}

/** Every answer a stratagem window offers: each card on each unit, in each of its forms, with each second target, and none. */
function windowIdeas(look: Look, d: Decision): Idea[] {
  const out: (Idea | null)[] = [];
  if (d.kind === 'reactive_stratagem') {
    out.push(idea(look, 'no stratagem', { kind: 'no stratagem' }, [{ type: 'DECLINE_REACTIVE_STRATAGEM', player: d.actingPlayer }]));
    for (const o of (d.data.available_stratagems ?? []) as Dict[]) {
      const s = (o.stratagem ?? o) as Dict;
      for (const u of (o.eligible_units ?? d.data.target_unit_ids ?? []) as (Dict | string)[]) {
        const uid = typeof u === 'string' ? u : String(u.unit_id);
        out.push(tried(look, `${String(s.name ?? s.id)}: ${uid}`, { kind: 'stratagem', unit: uid }, [{ type: 'USE_REACTIVE_STRATAGEM', stratagem_id: String(s.id ?? s.stratagem_id), target_unit_id: uid, player: d.actingPlayer }]));
      }
    }
  } else {
    // the question can stay open while its offers change, so read them from the game itself
    const open = (getPendingStratagemWindow(look.rules.state) ?? d.data) as Dict;
    const id = String(open.window_id ?? '');
    out.push(idea(look, 'no stratagem', { kind: 'no stratagem' }, [{ type: 'DECLINE_WINDOW_STRATAGEM', window_id: id, player: d.actingPlayer }]));
    const offered = new Set<string>();
    for (const o of (open.offers ?? []) as Dict[]) {
      // the game takes the answers to a card offered several times in the order it offers them
      const card = String(o.stratagem_id);
      if (offered.has(card)) continue;
      offered.add(card);
      for (const t of (o.targets ?? []) as Dict[]) {
        const uid = String(t.unit_id ?? '');
        const b = bodyOf(look.world, uid);
        const forms = ((t.variants ?? []) as Dict[]).length > 0 ? (t.variants as Dict[]) : [null];
        const seconds = ((t.secondary?.options ?? []) as Dict[]);
        for (const v of forms) for (const second of seconds.length > 0 ? seconds : [null]) {
          const context: Dict = { ...(v ? { variant_id: String(v.id) } : {}), ...(second ? { secondary_id: String(second.id) } : {}) };
          const made = tried(look, `${String(o.name)}: ${b?.name ?? uid}`, { kind: /war_cry/.test(card) ? 'call' : 'stratagem', ...(b ? { unit: b.id } : {}), ...(second && bodyOf(look.world, String(second.id)) ? { aims: [String(second.id)] } : {}) },
            [{ type: 'USE_WINDOW_STRATAGEM', window_id: id, stratagem_id: card, target_unit_id: uid, context, player: d.actingPlayer }]);
          // two forms of one card can do what no card of a unit shows: the plan says which one it is all the same
          out.push(made && v ? { ...made, plan: { ...made.plan, form: String(v.id) } } : made);
        }
      }
    }
  }
  return out.filter((x): x is Idea => x !== null);
}

/** 'A Tempting Target' (the opponent picks the objective) and the Beacon (which of my units carries it). */
function interactionIdeas(look: Look, d: Decision): Idea[] {
  const act = (a: Dict): Dict => ({ ...a, player: d.actingPlayer });
  const out: (Idea | null)[] = [];
  if (d.data.interaction_type === 'opponent_selects_objective') {
    for (const o of look.world.table.objectives.filter((x) => x.noMansLand)) out.push(tried(look, `they must take ${o.id}`, { kind: 'choose', objective: o.id }, [act({ type: 'RESOLVE_TEMPTING_TARGET', objective_id: o.id })]));
  } else if (d.data.interaction_type === 'drawer_selects_unit') {
    for (const b of side(look.world, look.seat).filter(onTable)) out.push(tried(look, `beacon: ${b.name}`, { kind: 'choose', unit: b.id }, [act({ type: 'RESOLVE_BEACON_UNIT', unit_id: b.id })]));
  }
  return out.filter((x): x is Idea => x !== null);
}

/** The most ways of aiming a card action that are listed. */
const AIMS = 48;

/** The primary mission card's action: none, or up to as many targets as it takes. */
function cardActionIdeas(look: Look, d: Decision): Idea[] {
  const ids = ((d.data.targets ?? []) as Dict[]).map((t) => String(t.id));
  const max = d.data.mode === 'multi' ? Number(d.data.max_picks ?? ids.length) || 1 : 1;
  // what the card itself would pick first, so that it is on the list whatever is cut off
  const best = ((d.data.default_selected ?? []) as unknown[]).map(String).slice(0, max);
  let picks: string[][] = [[]];
  for (const id of ids) picks = picks.concat(picks.filter((p) => p.length < max).map((p) => [...p, id]));
  picks = [...(best.length > 0 ? [best] : []), ...picks.filter((p) => p.length > 0 && [...p].sort().join() !== [...best].sort().join()).sort((a, b) => a.length - b.length)].slice(0, AIMS);
  const act = (type: string, more: Dict = {}): Dict => ({ type, player: d.actingPlayer, ...more });
  const out = [idea(look, 'no card action', { kind: 'no card action' }, [act('SKIP_CARD_ACTION')])];
  for (const aims of picks) {
    const targets = [act('RESOLVE_CARD_ACTION', { targets: aims })];
    if (look.rules.rehearse(targets).ok) out.push(idea(look, `card action: ${aims.join(', ')}`, { kind: 'card action', aims }, targets));
  }
  return out;
}

/** Every move the model chooses from here; [] where the step or the question is not one of its own. */
export function commandIdeasFor(look: Look, d: Decision | null): Idea[] {
  if (d === null) return look.world.phase === Phase.SCORING ? endIdeas(look) : commandIdeas(look);
  switch (d.kind) {
    case 'stratagem_window':
    case 'reactive_stratagem': return windowIdeas(look, d);
    case 'secondary_interaction': return interactionIdeas(look, d);
    case 'card_action': return cardActionIdeas(look, d);
    case 'end_turn_redeploy':
    case 'acrobatic_escape': {
      const id = String(d.data.unit_id ?? '');
      const act = (type: string): Dict => ({ type, unit_id: id, player: d.actingPlayer });
      const [go, no] = d.kind === 'end_turn_redeploy' ? ['END_TURN_REDEPLOY', 'DECLINE_END_TURN_REDEPLOY'] : ['ACROBATIC_ESCAPE_VANISH', 'DECLINE_ACROBATIC_ESCAPE_VANISH'];
      const leave = leaveIdea(look, id, act(go!));
      return [idea(look, `stays: ${id}`, { kind: 'stay', unit: id }, [act(no!)]), ...(leave ? [leave] : [])];
    }
    default: return [];
  }
}

// ── the model decides ───────────────────────────────────────────────────

const isSwap = (i: Idea): boolean => i.plan.kind === 'swap a card';

export function createCommandExpert({ model, keep = 3 }: { readonly model: ActModel; readonly keep?: number }): Expert {
  const choose = (look: Look, ideas: Idea[], base: () => Option[]): Option[] => {
    if (ideas.length < 2) return base();
    // 'At the end of your Command phase': a swap is weighed once ending the phase is what would be done, against ending it
    const rest = ideas.filter((i) => !isSwap(i));
    const swaps = ideas.filter(isSwap);
    if (swaps.length === 0 || rest.length < 1) return bestActs(look, model, ideas, keep);
    const ranked = bestActs(look, model, rest, keep);
    const end = rest.find((i) => i.plan.kind === 'end');
    // what the judge would take of the moves it gets (Brain.pick: the first of the best), whatever the model's order
    const judged = (o: Option): number => o.outcomes.reduce((a, x) => a + x.p * (look.judge.winChance(x.world, look.seat) + (x.bonus ?? 0)), 0);
    const chances = ranked.map(judged);
    if (!end || ranked[chances.indexOf(Math.max(...chances))]?.label !== end.option.label) return ranked;
    return bestActs(look, model, [end, ...swaps], keep);
  };
  return {
    ...commandExpert,
    name: `${commandExpert.name} (${model.name})`,
    suggest: (look) => choose(look, commandIdeasFor(look, null), () => commandExpert.suggest(look)),
    answer: (look, d) => choose(look, commandIdeasFor(look, d), () => commandExpert.answer!(look, d)),
  };
}

export const commandPart: ActPart = { card, expert: createCommandExpert };
