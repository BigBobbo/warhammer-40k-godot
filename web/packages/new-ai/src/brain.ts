// The brain (design section 2): asks the right expert for options, lets the judge pick, commits ONE step,
// looks at what the dice did, and decides again. It only ever sees a redacted copy of the game.
import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { timeoutAnswer } from '@w40k/net';
import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import { FIRST_TEAM } from './experts/index.ts';
import type { Expert, ExpertTeam, Look, Option } from './experts/index.ts';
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

/** One committed step: these actions in order, unless the game interrupts. */
export interface Step {
  readonly actions: readonly Dict[];
  readonly by: string;
  readonly label: string;
  /** The judge's win chance for it. */
  readonly chance: number;
  /** True when no expert had a usable option and a default answer was given. */
  readonly fallback: boolean;
}

export interface BrainOptions {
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
  /** How far (in win chance) its liking for an option may be off, at random: variety for training games. */
  readonly noise?: number;
  /** Told about every option the brain turned down because the rules refused it. */
  readonly onRefused?: (option: Option, error: string) => void;
}

/** How many rough ideas may be worked out exactly before settling. */
const TRIES = 14;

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
    const state = redact(live, this.seat);
    this.rules ??= new Rules(this.o.data, state, this.o.settings, this.o.gameAi);
    this.rules.state = state;
    this.table ??= tableOf(state.board as Dict);
    this.world = readWorld(this.rules.ctx, state, this.table, this.world ?? undefined);
    const offers = this.offers();
    const look: Look = { seat: this.seat, world: this.world, rules: this.rules, judge: this.judge, place: this.place(this.rules, this.world), offers, random: this.random };
    const phase: Expert = this.team[PHASE_EXPERT[this.world.phase] ?? 'setup'];
    // some questions only announce that it is this seat's go: they are answered by an ordinary step
    const options = decision && (decision.responses.length > 0 || KIND_EXPERT[decision.kind]) ? ((this.team[KIND_EXPERT[decision.kind] ?? (PHASE_EXPERT[this.world.phase] ?? 'setup')].answer?.(look, decision)) ?? []) : phase.suggest(look);
    return this.pick(options, avoid) ?? this.fallback(decision, offers);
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
  private pick(options: readonly Option[], avoid: ReadonlySet<string>): Step | null {
    const ranked = options.map((o) => { const whim = this.whim(); return { o, whim, v: this.chance(o) + whim }; }).sort((a, b) => b.v - a.v);
    let top: { o: Option; v: number; actions: readonly Dict[] } | null = null;
    let tries = 0;
    for (const { o, v, whim } of ranked) {
      if (top && (v <= top.v || tries >= TRIES)) break;
      const exact = o.finish ? o.finish() : o;
      if (o.finish) tries++;
      if (!exact || exact.actions.length === 0 || avoid.has(JSON.stringify(exact.actions[0]))) continue;
      const worth = o.finish ? this.chance(exact) + whim : v;
      if (top && worth <= top.v) continue;
      const run = this.rules!.rehearse(exact.actions);
      if (!run.ok) { this.o.onRefused?.(exact, `${String(exact.actions[run.failed ?? 0]?.type)}: ${run.error}`); continue; }
      top = { o: exact, v: worth, actions: exact.actions.slice(0, run.played) };
    }
    return top && { actions: top.actions, by: top.o.by, label: top.o.label, chance: top.v, fallback: false };
  }

  /** The default answer, when no expert has one: decline, or move the phase along. */
  private fallback(d: Decision | null, offers: readonly Dict[]): Step | null {
    const wrap = (a: Dict): Step => ({ actions: [a], by: 'fallback', label: String(a.type), chance: 0, fallback: true });
    if (d && d.responses.length > 0) {
      const a = timeoutAnswer(d, this.rules!.state as Dict);
      if (a) { const { auto_timeout: _t, ...rest } = a; return wrap(rest); }
    }
    const tidy = (a: Dict): Dict => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? this.seat }; };
    const rank = (a: Dict): number => (/^(DECLINE|SKIP)/.test(a.type) ? 0 : /^END_/.test(a.type) ? 1 : 2);
    for (const a of [...offers].sort((x, y) => rank(x) - rank(y)).map(tidy)) if (this.rules!.rehearse([a]).ok) return wrap(a);
    return null;
  }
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
