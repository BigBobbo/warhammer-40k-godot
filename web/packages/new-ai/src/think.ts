// The longer look (design section 2 and build step 5): plays the rest of the turn in the AI's head after each of the
// best few steps, with the same dice for every one, and lets the judge say who is winning at the end of it.
import type { EngineData } from '@w40k/engine/engine';
import type { BrainOptions, Choice, Thinker } from './brain.ts';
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
  /** Stops looking at the worse half of the steps half way. */
  readonly halve?: boolean;
  readonly seed?: number;
  /** Told what every step came to. */
  readonly onLook?: (labels: readonly string[], values: readonly (readonly number[])[], chosen: number) => void;
}

/** Moving and charging: there the options really differ. When shooting or fighting the best few come to the same (measured with 6 dice outcomes each).
 * Nothing before the battle or in the Command phase, and no questions in the Movement phase (re-rolls and the like: many equal answers). */
export function worthALook(c: Choice, phases: readonly number[] = [7, 9]): boolean {
  const p = Number(c.state.meta.phase);
  return phases.includes(p) && !(p === 7 && c.question !== null);
}

export function createThinker(o: ThinkOptions): Thinker {
  const judge = o.judge ?? createJudge();
  let looks = 0;
  return ({ seat, state, question, steps, units }) => {
    const base = ((o.seed ?? 1) * 7919 + ++looks * 101) % 1_000_000_007;
    const values = steps.map(() => [] as number[]);
    let left = steps.map((_s, i) => i);
    for (let d = 0; d < o.dice; d++) {
      for (const i of left) {
        const end = imagineTurn(state, { data: o.data, dice: base + d, turns: o.turns ?? 1, questions: question ? [question] : [], first: { seat, step: steps[i]! }, brain: (s) => ({ experts: { movement: quickMovement(s === seat && units.length > 0 ? units : undefined) }, ...o.inside }) });
        values[i]!.push(judgeOf(end.state));
      }
      // half way, the worse half goes: the rest of the time is for the ones that may win (the first choice stays, to compare with)
      if (o.halve && d + 1 === Math.ceil(o.dice / 2)) {
        const mean = (i: number): number => values[i]!.reduce((a, b) => a + b, 0) / values[i]!.length;
        const good = left.slice(1).sort((a, b) => mean(b) - mean(a)).filter((i) => mean(i) > mean(0)).slice(0, Math.max(1, Math.floor(steps.length / 2) - 1));
        left = good.length > 0 ? [0, ...good] : [];
      }
    }
    // the first impression stands unless another step is clearly better with the same dice
    let pick = 0;
    let lead = 0;
    for (let i = 1; i < steps.length; i++) {
      if (values[i]!.length < values[0]!.length) continue;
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
      return judge.winChance(readWorld(new Rules(o.data, seen).ctx, seen, tableOf(seen.board as Dict), undefined, o.inside?.danger ?? false), seat);
    }
  };
}
