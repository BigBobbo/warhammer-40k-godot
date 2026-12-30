// The brain (design section 2): asks the right expert for options, lets the judge pick, commits ONE step,
// looks at what the dice did, and decides again. It only ever sees a redacted copy of the game.
import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { timeoutAnswer } from '@w40k/net';
import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import { FIRST_TEAM } from './experts/index.ts';
import type { Expert, ExpertTeam, Look, Option } from './experts/index.ts';
import type { Outcome } from './experts/types.ts';
import { readWorld } from './facts/world.ts';
import type { World } from './facts/world.ts';
import { tableOf } from './facts/table.ts';
import type { Table } from './facts/table.ts';
import { createJudge } from './judge/index.ts';
import type { Judge } from './judge/index.ts';
import { createPlacement } from './placement/index.ts';
import type { PlacementMaker } from './placement/index.ts';
import { redact } from './position.ts';
import type { Dict, Seat } from './position.ts';
import { Rules } from './rules.ts';
import type { Rehearsal } from './rules.ts';

/** One committed step: these actions in order, unless the game interrupts. */
export interface Step {
  readonly actions: readonly Dict[];
  readonly by: string;
  readonly label: string;
  /** The judge's win chance for it. */
  readonly chance: number;
  /** True when no expert had a usable option and a default answer was given. */
  readonly fallback: boolean;
  /** How the expert expects it to turn out (not on a default answer). */
  readonly outcomes?: readonly Outcome[];
}

/** Several steps worked out exactly, best first: which one is best after a longer look? */
export interface Choice {
  readonly seat: Seat;
  /** What the seat may know. Not to be changed. */
  readonly state: State;
  readonly question: Decision | null;
  readonly steps: readonly Step[];
  /** The units there is something to do with, the most pressing first. */
  readonly units: readonly string[];
}
export type Thinker = (c: Choice) => number;

export interface BrainOptions {
  /** Takes a longer look at the best few steps (think.ts); without it the judge's first impression decides. */
  readonly think?: { readonly steps: number; /** Only steps this close (win chance) to the best are looked at. */ readonly within: number; readonly choose: Thinker };
  readonly data: EngineData;
  readonly seat: Seat;
  /** Seeds the AI's own choices, not the game's dice. */
  readonly seed?: number;
  /** The game's rules settings, so that its own checks agree with the game's. */
  readonly settings?: Partial<EngineSettings>;
  /** Seats the game itself counts as AI (the current AI's), if any. */
  readonly gameAi?: (seat: number) => boolean;
  readonly experts?: Partial<ExpertTeam>;
  readonly judge?: Judge;
  readonly placement?: PlacementMaker;
  /** What the movement expert has learned: win chance to add to a kind of move (leanings.ts). */
  readonly lean?: (label: string) => number;
  /** How far (in win chance) its liking for an option may be off, at random: variety for training games. */
  readonly noise?: number;
  /**
   * Plays inside another AI's head (imagine.ts): the game it is given is a private copy already, and a refused step does
   * no harm there. It skips its own copy and the rehearsal.
   */
  readonly inHead?: boolean;
  /** Told about every option the brain turned down because the rules refused it. */
  readonly onRefused?: (option: Option, error: string) => void;
}

/** How many rough ideas may be worked out exactly before settling. */
const TRIES = 14;
/** Where the leanings were learned: this many steps, this close to the best. */
const LEAN = { steps: 6, within: 0.12 };

const PHASE_EXPERT: Readonly<Record<number, keyof ExpertTeam>> = {
  [Phase.COMMAND]: 'command', [Phase.SCORING]: 'command', [Phase.MOVEMENT]: 'movement', [Phase.SHOOTING]: 'shooting', [Phase.CHARGE]: 'charge', [Phase.FIGHT]: 'fight',
};
/** Questions that belong to one expert whatever the phase (design section 5: reactions). */
const KIND_EXPERT: Readonly<Record<string, keyof ExpertTeam>> = {
  rapid_ingress: 'movement', fire_overwatch: 'shooting', heroic_intervention: 'charge', tank_shock: 'charge', epic_challenge: 'fight', counter_offensive: 'fight',
  secondary_interaction: 'command', card_action: 'command', coherency_removal: 'command', end_turn_redeploy: 'command',
};

export class Brain {
  readonly seat: Seat;
  private readonly o: BrainOptions;
  private readonly team: ExpertTeam;
  private readonly judge: Judge;
  private readonly place: PlacementMaker;
  private readonly random: () => number;
  private rules: Rules | null = null;
  private table: Table | null = null;
  private world: World | null = null;

  constructor(o: BrainOptions) {
    this.o = o;
    this.seat = o.seat;
    this.team = { ...FIRST_TEAM, ...o.experts };
    this.judge = o.judge ?? createJudge();
    this.place = o.placement ?? createPlacement;
    this.random = dice(o.seed ?? 1);
  }

  /** The next step for this seat, or null when it has nothing to do. `decision`: a question the game asked it; `avoid`: actions (as JSON) the game has just refused. */
  next(live: State, decision: Decision | null = null, avoid: ReadonlySet<string> = new Set()): Step | null {
    const state = this.o.inHead ? live : redact(live, this.seat);
    this.rules ??= new Rules(this.o.data, state, this.o.settings, this.o.gameAi);
    this.rules.state = state;
    this.table ??= tableOf(state.board as Dict);
    this.world = readWorld(this.rules.ctx, state, this.table, this.world ?? undefined);
    const offers = this.offers();
    const look: Look = { seat: this.seat, world: this.world, rules: this.rules, judge: this.judge, place: this.place(this.rules, this.world), offers, random: this.random };
    const phase: Expert = this.team[PHASE_EXPERT[this.world.phase] ?? 'setup'];
    // some questions only announce that it is this seat's go: they are answered by an ordinary step
    const options = decision && (decision.responses.length > 0 || KIND_EXPERT[decision.kind]) ? ((this.team[KIND_EXPERT[decision.kind] ?? (PHASE_EXPERT[this.world.phase] ?? 'setup')].answer?.(look, decision)) ?? []) : phase.suggest(look);
    const step = this.pick(options, avoid, decision);
    if (step) return step;
    if (this.o.inHead) this.rules.state = redact(live, this.seat); // the default answers are tried out
    return this.fallback(decision, offers);
  }

  private offers(): Dict[] {
    const { ctx, state } = this.rules!;
    const h = ctx.registry.get(Number(state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => Dict[] } | undefined;
    return (h?.availableActions?.(ctx, state) ?? []).filter((a) => a.player === undefined || a.player === null || Number(a.player) === this.seat);
  }

  private chance(o: Option): number {
    let s = 0;
    for (const x of o.outcomes) s += x.p * (this.judge.winChance(x.world, this.seat) + (x.bonus ?? 0));
    return s;
  }

  private whim(): number {
    const s = this.o.noise ?? 0;
    if (s === 0) return 0;
    return s * Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(2 * Math.PI * this.random());
  }

  /** The best option that works out exactly and that the rules accept. */
  private pick(options: readonly Option[], avoid: ReadonlySet<string>, question: Decision | null): Step | null {
    const think = this.o.think;
    const lean = question === null && Number(this.rules!.state.meta.phase) === Phase.MOVEMENT ? this.o.lean : undefined;
    const ranked = options.map((o) => { const whim = this.whim(); return { o, whim, v: this.chance(o) + whim }; }).sort((a, b) => b.v - a.v);
    // the leanings were learned from the best few steps of a position (scripts/looks.ts), so that is where they count
    const [few, close] = lean ? [LEAN.steps, Math.max(LEAN.within, think?.within ?? 0)] : [think?.steps ?? 0, think?.within ?? 0];
    const found: Step[] = [];
    let top = -Infinity;
    let tries = 0;
    for (const { o, v, whim } of ranked) {
      const more = found.length < few * 2 && v > top - close;
      if (found.length > 0 && ((v <= top && !more) || tries >= TRIES)) break;
      const exact = o.finish ? o.finish() : o;
      if (o.finish) tries++;
      if (!exact || exact.actions.length === 0 || (avoid.size > 0 && exact.actions.some((a) => avoid.has(JSON.stringify(a))))) continue;
      const worth = o.finish ? this.chance(exact) + whim : v;
      if (found.length > 0 && worth <= top && !(more && worth > top - close)) continue;
      const run = this.o.inHead ? { ok: true, played: exact.actions.length } as Rehearsal : this.rules!.rehearse(exact.actions);
      if (!run.ok) { this.o.onRefused?.(exact, `${String(exact.actions[run.failed ?? 0]?.type)}: ${run.error}`); continue; }
      found.push({ actions: exact.actions.slice(0, run.played), by: exact.by, label: exact.label, chance: worth, fallback: false, outcomes: exact.outcomes });
      top = Math.max(top, worth);
    }
    if (found.length === 0) return null;
    found.sort((a, b) => b.chance - a.chance);
    if (few === 0 || found.length === 1) return found[0]!;
    let steps = apart(found.filter((s) => s.chance > top - close)).slice(0, few);
    if (lean) steps = steps.map((s) => ({ ...s, chance: s.chance + lean(s.label) })).sort((a, b) => b.chance - a.chance);
    if (!think) return steps[0]!;
    if (lean) steps = steps.filter((s) => s.chance > steps[0]!.chance - think.within).slice(0, think.steps);
    if (steps.length === 1) return steps[0]!;
    return steps[think.choose({ seat: this.seat, state: this.rules!.state, question, steps, units: [...new Set(ranked.map((r) => r.o.unit).filter((u): u is string => u !== undefined))] })] ?? steps[0]!;
  }

  /** The default answer, when no expert has one: decline, or move the phase along. */
  private fallback(d: Decision | null, offers: readonly Dict[]): Step | null {
    const wrap = (a: Dict): Step => ({ actions: [a], by: 'fallback', label: String(a.type), chance: 0, fallback: true });
    if (d && d.responses.length > 0) {
      const a = timeoutAnswer(d, this.rules!.state as Dict);
      if (a) { const { auto_timeout: _t, ...rest } = a; return wrap(rest); }
    }
    const tidy = (a: Dict): Dict => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? this.seat }; };
    const rank = (a: Dict): number => (/^(DECLINE|SKIP)/.test(a.type) ? 0 : /^END_/.test(a.type) ? 1 : /^BEGIN_/.test(a.type) ? 3 : 2);
    for (const a of [...offers].sort((x, y) => rank(x) - rank(y)).map(tidy)) if (this.rules!.rehearse([a]).ok) return wrap(a);
    return null;
  }
}

/** Steps worth comparing: first those of the unit the best step is for (the others can still act afterwards), then the rest. */
function apart(steps: readonly Step[]): Step[] {
  const actor = (s: Step): string => String(s.actions[0]?.actor_unit_id ?? s.actions[0]?.unit_id ?? s.actions[0]?.type);
  const best = actor(steps[0]!);
  return [...steps.filter((s) => actor(s) === best), ...steps.filter((s) => actor(s) !== best)];
}

export const createBrain = (o: BrainOptions): Brain => new Brain(o);

/** A small seeded generator (mulberry32) for the AI's own choices. */
function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
