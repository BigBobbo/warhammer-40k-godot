// The longer look (design section 2 and build step 5): plays the rest of the turn in the AI's head after each of the
// best few steps, with the same dice for every one, and lets the judge say who is winning at the end of it.
import type { EngineData } from '@w40k/engine/engine';
import type { BrainOptions, Thinker } from './brain.ts';
import { quickMovement } from './experts/movement.ts';
import { readWorld } from './facts/world.ts';
import { tableOf } from './facts/table.ts';
import { imagineTurn } from './imagine.ts';
import { createJudge } from './judge/index.ts';
import type { Judge } from './judge/index.ts';
import { redact } from './position.ts';
import type { Dict } from './position.ts';
import { Rules } from './rules.ts';

export interface ThinkOptions {
  readonly data: EngineData;
  /** Scores the end of the turn. */
  readonly judge?: Judge;
  /** How many times each step's turn is played, each time with other dice. */
  readonly dice: number;
  /** 1: to the end of this turn. 2: with the enemy's reply (design section 4). */
  readonly turns?: number;
  /** The players inside the head (they do not take a longer look themselves). */
  readonly inside?: Partial<BrainOptions>;
  /** A step has to beat the judge's first choice by this many standard errors. */
  readonly sure?: number;
  readonly seed?: number;
  /** Told what every step came to. */
  readonly onLook?: (labels: readonly string[], values: readonly (readonly number[])[], chosen: number) => void;
}

export function createThinker(o: ThinkOptions): Thinker {
  const judge = o.judge ?? createJudge();
  let looks = 0;
  return ({ seat, state, question, steps, units }) => {
    const base = ((o.seed ?? 1) * 7919 + ++looks * 101) % 1_000_000_007;
    const values = steps.map(() => [] as number[]);
    for (let d = 0; d < o.dice; d++) steps.forEach((step, i) => {
      const end = imagineTurn(state, { data: o.data, dice: base + d, turns: o.turns ?? 1, questions: question ? [question] : [], first: { seat, step }, brain: (s) => ({ experts: { movement: quickMovement(s === seat && units.length > 0 ? units : undefined) }, ...o.inside }) });
      values[i]!.push(judgeOf(end.state));
    });
    // the first impression stands unless another step is clearly better with the same dice
    let pick = 0;
    let lead = 0;
    for (let i = 1; i < steps.length; i++) {
      const diff = values[i]!.map((v, d) => v - values[0]![d]!);
      const mean = diff.reduce((a, b) => a + b, 0) / diff.length;
      const spread = diff.length > 1 ? Math.sqrt(diff.reduce((a, b) => a + (b - mean) ** 2, 0) / (diff.length - 1) / diff.length) : 0;
      if (mean > (o.sure ?? 1) * spread && mean > lead) { pick = i; lead = mean; }
    }
    o.onLook?.(steps.map((s) => s.label), values, pick);
    return pick;

    function judgeOf(s: typeof state): number {
      if (s.meta.game_ended) { const p = s.players as Dict; const [a, b] = [Number(p[String(seat)].vp), Number(p[String(3 - seat)].vp)]; return a > b ? 1 : a < b ? 0 : 0.5; }
      const seen = redact(s, seat);
      return judge.winChance(readWorld(new Rules(o.data, seen).ctx, seen, tableOf(seen.board as Dict)), seat);
    }
  };
}
