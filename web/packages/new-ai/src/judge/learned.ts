// A judge that learned from finished games (design section 7): a few small networks that read the picture as numbers
// (features.ts) and say how likely the Custodes are to win. Trained by training/train.py. A battle that is not between
// the two default lists is left to the hand-written judge.
import { theFloor } from '../cards/lanes.ts';
import type { Floor } from '../cards/lanes.ts';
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
  /** Another set for when it plays the Orks (the trap finder learns each army separately, as its opponent is always the same). */
  readonly orks?: JudgeWeights;
}

/** One row of weights times the input, in four sums. */
function dot(w: Float32Array, from: number, v: Float32Array): number {
  const n = v.length;
  let [a, b, c, d] = [0, 0, 0, 0];
  let j = 0;
  for (; j + 3 < n; j += 4) { a += w[from + j] * v[j]; b += w[from + j + 1] * v[j + 1]; c += w[from + j + 2] * v[j + 2]; d += w[from + j + 3] * v[j + 3]; }
  for (; j < n; j++) a += w[from + j] * v[j];
  return a + b + c + d;
}
function forward(l: { n: number; w: Float32Array; b: Float32Array }, v: Float32Array, relu: boolean): Float32Array {
  const out = new Float32Array(l.n);
  for (let i = 0; i < l.n; i++) { const s = l.b[i] + dot(l.w, i * v.length, v); out[i] = relu && s < 0 ? 0 : s; }
  return out;
}

/** The answers of all its networks added up. */
type Sum = (input: Float32Array) => number;
/** The same as `plainly`, to the last digit, worked out on the floor of lanes.ts. */
function quickly(k: JudgeWeights, g: Floor): Sum {
  // what is put on the floor stays there for good: once for each set of weights, not once for every judge
  let sum = onFloor.get(k);
  if (!sum) onFloor.set(k, (sum = laid(k, g)));
  return sum;
}
const onFloor = new WeakMap<JudgeWeights, Sum>();
function laid(k: JudgeWeights, g: Floor): Sum {
  const put = (x: readonly number[]): number => { const at = g.take(x.length); g.f.set(x, at / 4); return at; };
  const nets = k.members.map((m) => ({ straight: m.straight && put(m.straight), layers: m.layers.map((l) => ({ n: l.n, w: put(l.w), b: put(l.b), out: g.take(l.n) })) }));
  const input = g.take(k.use.length);
  return (x) => {
    g.f.set(x, input / 4);
    let sum = 0;
    for (const { straight, layers } of nets) {
      let [v, n] = [input, x.length];
      if (straight !== undefined) sum += g.sums.dot(straight, input, n);
      for (let at = 0; at < layers.length; at++) {
        const l = layers[at];
        g.sums.rows(l.w, l.b, v, n, l.out, l.n);
        if (at < layers.length - 1) g.sums.relu(l.out, l.n * 4);
        [v, n] = [l.out, l.n];
      }
      sum += g.f[v / 4];
    }
    return sum;
  };
}
function plainly(k: JudgeWeights): Sum {
  const nets = k.members.map((m) => ({ straight: m.straight && Float32Array.from(m.straight), layers: m.layers.map((l) => ({ n: l.n, w: Float32Array.from(l.w), b: Float32Array.from(l.b) })) }));
  return (input) => {
    let sum = 0;
    for (const { straight, layers } of nets) {
      let v: Float32Array = input;
      if (straight) sum += dot(straight, 0, input);
      for (let at = 0; at < layers.length; at++) v = forward(layers[at], v, at < layers.length - 1);
      sum += v[0];
    }
    return sum;
  };
}

/** The odds (as a logit) that the Custodes win. `plain`: as where the browser can't work on several numbers at once. */
export function readNet(k: JudgeWeights, plain = false): (x: Float32Array) => number {
  const g = plain ? null : theFloor();
  const all = g ? quickly(k, g) : plainly(k);
  const input = new Float32Array(k.use.length);
  return (x) => {
    if (x.length !== k.numbers) throw new Error(`the judge was trained on ${k.numbers} numbers, the picture has ${x.length}`);
    for (let i = 0; i < input.length; i++) { const z = (x[k.use[i]] - k.mean[i]) / k.scale[i]; input[i] = z > 5 ? 5 : z < -5 ? -5 : z; }
    return all(input) / k.members.length;
  };
}

export function createLearnedJudge(k: JudgeWeights): Judge {
  const net = readNet(k);
  const asOrks = k.orks ? readNet(k.orks) : net;
  const old = createJudge();
  return {
    name: `learned from ${k.games} games`,
    winChance(w: World, seat: Seat, extra = 0): number {
      const x = features(w);
      if (x === null) return old.winChance(w, seat, extra);
      const odds = custodesSeat(w) === seat ? net(x) : -asOrks(x);
      // points the picture does not show: worth more the closer the end
      return 1 / (1 + Math.exp(-(odds + extra / (5 + 2.4 * Math.sqrt((5.5 - w.round) * 4)))));
    },
  };
}
