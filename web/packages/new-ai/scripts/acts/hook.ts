// What a phase's lessons need from the phase itself: which decision is worth a lesson, and which moves to try (scripts/acts.ts does the rest).
import type { Decision } from '@w40k/net';
import type { ExpertTeam, Look, Option, Seat } from '../../src/index.ts';
import type { World } from '../../src/facts/world.ts';
import type { ActCard, ActPhase, Plan } from '../../src/models/general-action.ts';

/** What the teacher hands over at every decision of the phase's expert. */
export interface Ask {
  readonly look: Look;
  readonly seat: Seat;
  /** What the game asks; null: the seat's own next step. */
  readonly question: Decision | null;
  /** What today's brain makes of an option, nudges and all. */
  readonly today: (o: Option) => number;
  /** Checked against the rules: what would really be sent, or null. */
  readonly legal: (o: Option) => Option | null;
  /** The lesson's own dice. */
  readonly random: () => number;
  /** True for a share of the names (--share), and once in a turn for each: so that a unit is asked about once, not before every step of the phase. */
  readonly due: (name: string) => boolean;
  /** How many of each to try (--mix). */
  readonly mix: { readonly first: number; readonly grid: number; readonly random: number };
}

/**
 * One move to play out. `from`: 'first' (what today's expert would do, its best first), 'grid' (others of the model's own list), 'random' (legal
 * moves that are not on the list, for the "what's missing" check), 'stay' (doing nothing). `now`: today's score, nudges and all, for what today's expert
 * has on its list; -1 for the others.
 */
export interface Move { readonly from: string; readonly plan: Plan; readonly option: Option; readonly now: number }
/** `type`: the kind of decision, for the tables of the exam; `listed`: how many moves the model's list has here. */
export interface Lesson {
  readonly type: string; readonly unit: string | null; readonly listed: number; readonly moves: readonly Move[];
  /** Parts the seat that is taught plays every one of these moves out with, in place of today's. */
  readonly experts?: Partial<ExpertTeam>;
}

export interface Hook {
  readonly phase: ActPhase;
  /** A unit rolls the same dice whomever it attacks (src/same-dice.ts). */
  readonly byUnit?: boolean;
  /** Questions of other phases the model answers as well (the claims of its expert, src/experts/types.ts). Whoever answers them today still does in the
   *  lesson games and in the play-outs; consider() is told of them too. */
  readonly claims?: (d: Decision, w: World) => boolean;
  readonly consider: (ask: Ask) => Lesson | null;
}

/** Any few of a list. */
export function some<T>(random: () => number, list: readonly T[], n: number): T[] {
  const l = [...list];
  const out: T[] = [];
  while (out.length < n && l.length > 0) out.push(l.splice(Math.floor(random() * l.length), 1)[0]!);
  return out;
}

/** A move today's expert would not think of, with what it is expected to lead to: so that the judge can be asked about it like about the others. */
export function expected(ask: Ask, card: ActCard, plan: Plan, option: Option): { plan: Plan; option: Option } {
  return { plan, option: { ...option, outcomes: [{ p: 1, world: card.actOf(ask.look, plan).after }] } };
}

/** One move however its parts are ordered. */
export const same = (x: unknown): string => (Array.isArray(x) ? `[${x.map(same).sort().join()}]` : x && typeof x === 'object' ? `{${Object.entries(x).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}:${same(v)}`).sort().join()}}` : String(JSON.stringify(typeof x === 'number' ? Math.round(x * 20) / 20 : x)));

/** The usual mix: today's best few, others of the list, legal ones that are not on it, and doing nothing; each only once and only if the rules
 *  accept it. `random` may make up as many as it is asked for; what turns out to be on the list after all is not counted. */
export function mixed(ask: Ask, from: { readonly today: readonly { plan: Plan; option: Option }[]; readonly list?: readonly { plan: Plan; option: Option }[]; readonly random?: (n: number) => readonly { plan: Plan; option: Option }[]; readonly stay?: { plan: Plan; option: Option; /** Today's score for it, where it is not on today's list under this name. */ now?: number } | null }): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  const take = (name: string, m: { plan: Plan; option: Option }, now: number): boolean => {
    const key = same(m.plan);
    if (seen.has(key)) return false;
    const option = ask.legal(m.option);
    if (!option) return false;
    seen.add(key);
    out.push({ from: name, plan: m.plan, option, now });
    return true;
  };
  const add = (name: string, list: readonly { plan: Plan; option: Option; v?: number }[], n: number): void => { let k = 0; for (const m of list) { if (k >= n) break; if (take(name, m, m.v ?? -1)) k++; } };
  const today = from.today.map((m) => ({ ...m, v: ask.today(m.option) })).sort((a, b) => b.v - a.v);
  if (from.stay) { const key = same(from.stay.plan); take('stay', from.stay, from.stay.now ?? today.find((m) => same(m.plan) === key)?.v ?? -1); }
  add('first', today, ask.mix.first);
  const list = from.list ?? today;
  add('grid', some(ask.random, list.map(({ plan, option }) => { const key = same(plan); return { plan, option, v: today.find((m) => same(m.plan) === key)?.v }; }), list.length), ask.mix.grid);
  const listed = new Set([...list, ...today].map((m) => same(m.plan)));
  if (from.random && ask.mix.random > 0) add('random', from.random(ask.mix.random * 6).filter((m) => !listed.has(same(m.plan))), ask.mix.random);
  return out;
}
