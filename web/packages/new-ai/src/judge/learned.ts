// A judge that learned from finished games (design section 7): a few small networks that read the picture as numbers
// (features.ts) and say how likely the Custodes are to win. Trained by training/train.py. A battle that is not between
// the two default lists is left to the hand-written judge.
import type { World } from '../facts/world.ts';
import type { Seat } from '../position.ts';
import { custodesSeat, features } from './features.ts';
import { createJudge } from './index.ts';
import type { Judge } from './index.ts';

interface Layer { readonly n: number; readonly w: readonly number[]; readonly b: readonly number[] }
/** What training/train.py writes. */
export interface JudgeWeights {
  readonly games: number;
  /** How many numbers features.ts gave when it was trained. */
  readonly numbers: number;
  /** The ones it reads. */
  readonly use: readonly number[];
  readonly mean: readonly number[];
  readonly scale: readonly number[];
  /** `straight`: one weight per number that goes past the layers, straight to the answer. */
  readonly members: readonly { readonly straight?: readonly number[]; readonly layers: readonly Layer[] }[];
}

/** The odds (as a logit) that the Custodes win. */
export function readNet(k: JudgeWeights): (x: Float32Array) => number {
  const nets = k.members.map((m) => ({ straight: m.straight && Float32Array.from(m.straight), layers: m.layers.map((l) => ({ n: l.n, w: Float32Array.from(l.w), b: Float32Array.from(l.b) })) }));
  const input = new Float32Array(k.use.length);
  return (x) => {
    if (x.length !== k.numbers) throw new Error(`the judge was trained on ${k.numbers} numbers, the picture has ${x.length}`);
    for (let i = 0; i < input.length; i++) { const z = (x[k.use[i]] - k.mean[i]) / k.scale[i]; input[i] = z > 5 ? 5 : z < -5 ? -5 : z; }
    let sum = 0;
    for (const { straight, layers } of nets) {
      let v = input;
      if (straight) for (let i = 0; i < input.length; i++) sum += straight[i] * input[i];
      layers.forEach((l, at) => {
        const out = new Float32Array(l.n);
        const last = at === layers.length - 1;
        for (let i = 0, p = 0; i < l.n; i++) {
          let s = l.b[i];
          for (let j = 0; j < v.length; j++, p++) s += l.w[p] * v[j];
          out[i] = !last && s < 0 ? 0 : s;
        }
        v = out;
      });
      sum += v[0];
    }
    return sum / nets.length;
  };
}

export function createLearnedJudge(k: JudgeWeights): Judge {
  const net = readNet(k);
  const old = createJudge();
  return {
    name: `learned from ${k.games} games`,
    winChance(w: World, seat: Seat, extra = 0): number {
      const x = features(w);
      if (x === null) return old.winChance(w, seat, extra);
      const odds = net(x) * (custodesSeat(w) === seat ? 1 : -1);
      // points the picture does not show: worth more the closer the end
      return 1 / (1 + Math.exp(-(odds + extra / (5 + 2.4 * Math.sqrt((5.5 - w.round) * 4)))));
    },
  };
}
