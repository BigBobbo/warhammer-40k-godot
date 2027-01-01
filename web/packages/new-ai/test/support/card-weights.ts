// Networks with made-up weights, in the shape of the trained general ones.
import { NAMES } from '../../src/cards/build.ts';
import type { Kind } from '../../src/cards/build.ts';
import type { PackedLayer } from '../../src/cards/net.ts';
import type { CardWeights } from '../../src/index.ts';
import type { GeneralMoveWeights } from '../../src/models/general-movement.ts';
import { MOVE_NAMES } from '../../src/models/general-movement.ts';
import { actNumbers, TARGET_NUMBERS } from '../../src/models/general-action.ts';
import type { ActCard, GeneralActionWeights } from '../../src/models/general-action.ts';
import { dice } from './roster.ts';

export const pack = (v: Float32Array): string => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
export const plain = (s: string): Float32Array => new Float32Array(new Uint8Array(Buffer.from(s, 'base64')).buffer);
export function madeUp(seed: number): CardWeights {
  const r = dice(seed);
  const layer = (ins: number, n: number): PackedLayer => ({ n, w: pack(Float32Array.from({ length: ins * n }, () => (r() - 0.5) / Math.sqrt(ins) * 2)), b: pack(Float32Array.from({ length: n }, () => (r() - 0.5) / 4)) });
  const sizes = Object.fromEntries((Object.keys(NAMES) as Kind[]).map((k) => [k, NAMES[k].length])) as Record<Kind, number>;
  const net = (ins: number, ...ns: number[]): PackedLayer[] => ns.map((n, i) => layer(i ? ns[i - 1]! : ins, n));
  return {
    kind: 'general', games: 1, names: NAMES as CardWeights['names'],
    scale: Object.fromEntries((Object.keys(sizes) as Kind[]).map((k) => [k, [Float32Array.from({ length: sizes[k] }, () => r() / 3), Float32Array.from({ length: sizes[k] }, () => 0.2 + r()), Float32Array.from({ length: sizes[k] }, () => (r() < 0.1 ? 0 : 1))].map(pack)])) as never,
    members: [{
      weapon: net(sizes.weapon, 6, 4), friend: net(sizes.friend, 6, 4), foe: net(sizes.foe, 8, 5), claim: net(sizes.claim, 5, 3), goal: net(sizes.goal, 5, 3), area: net(sizes.area, 5, 3),
      unit: net(sizes.unit + 4 + 4 + 10 + 6, 12, 7), head: net(4 * 7 + 6 + 3 + sizes.battle, 9, 1),
      points: [0.1, 0.2, 0.3, 0.4, 0.5],
    }],
  };
}

/** The same for the movement model (its cards must have been read once, so that their names are known). */
export function madeUpMoves(seed: number): GeneralMoveWeights {
  const { scale, names, members } = madeUp(seed);
  const r = dice(seed + 1);
  const layer = (ins: number, n: number): PackedLayer => ({ n, w: pack(Float32Array.from({ length: ins * n }, () => (r() - 0.5) / Math.sqrt(ins) * 2)), b: pack(Float32Array.from({ length: n }, () => (r() - 0.5) / 4)) });
  const m = members[0]!;
  const units = m.unit.at(-1)!.n;
  const table = 4 * units + 2 * m.goal.at(-1)!.n + m.area.at(-1)!.n + NAMES.battle.length;
  const n = MOVE_NAMES.length;
  return {
    kind: 'general movement', decisions: 1, names, scale, moveNames: MOVE_NAMES,
    moveScale: [pack(new Float32Array(n)), pack(new Float32Array(n).fill(1)), pack(new Float32Array(n).fill(1))],
    members: [{ weapon: m.weapon, friend: m.friend, foe: m.foe, claim: m.claim, goal: m.goal, area: m.area, unit: m.unit, position: [layer(table, 10), layer(10, 6)], head: [layer(6 + 3 * units + n, 9), layer(9, 2)] }],
  };
}

/** The same weights shown a judge's estimate as well: the network passes the number over, past it it counts `trust` times. */
export function withJudge(k: GeneralMoveWeights, name: string, trust: number): GeneralMoveWeights {
  const more = (s: string, x: number): string => pack(Float32Array.from([...plain(s), x]));
  const wider = (l: PackedLayer): PackedLayer => { const w = plain(l.w); const ins = w.length / l.n; return { ...l, w: pack(Float32Array.from(Array.from({ length: l.n }, (_, i) => [...w.slice(i * ins, (i + 1) * ins), 0]).flat())) }; };
  return { ...k, judge: { file: '', name }, moveScale: [more(k.moveScale[0], 0), more(k.moveScale[1], 1), more(k.moveScale[2], 1)], members: k.members.map((m) => ({ ...m, trust, head: [wider(m.head[0]!), ...m.head.slice(1)] })) };
}

/** The same for a shooting, fight or command model (its cards must have been read once, so that their names are known). */
export function madeUpActs(seed: number, card: ActCard, members = 1): GeneralActionWeights {
  const { scale, names } = madeUp(seed);
  const r = dice(seed + 2);
  const layer = (ins: number, n: number): PackedLayer => ({ n, w: pack(Float32Array.from({ length: ins * n }, () => (r() - 0.5) / Math.sqrt(ins) * 2)), b: pack(Float32Array.from({ length: n }, () => (r() - 0.5) / 4)) });
  const size = (n: number): [string, string, string] => [Float32Array.from({ length: n }, () => r() / 5), Float32Array.from({ length: n }, () => 0.3 + r()), Float32Array.from({ length: n }, () => (r() < 0.1 ? 0 : 1))].map(pack) as [string, string, string];
  const [acts, targets] = [actNumbers(card).map((x) => x.name), TARGET_NUMBERS.map((x) => x.name)];
  return {
    kind: 'general action', phase: card.phase, decisions: 1, names, scale, actNames: acts, actScale: size(acts.length), targetNames: targets, targetScale: size(targets.length),
    members: Array.from({ length: members }, (_, i) => {
      const { head: _h, points: _p, ...m } = madeUp(seed + i).members[0]!;
      const n = (k: keyof typeof m): number => m[k].at(-1)!.n;
      const units = n('unit');
      return {
        ...m, position: [layer(4 * units + 2 * n('goal') + n('area') + NAMES.battle.length, 10), layer(10, 6)],
        target: [layer(3 * units + 2 * n('foe') + 2 * n('friend') + n('goal') + n('claim') + n('area') + targets.length, 8), layer(8, 5)],
        head: [layer(6 + 3 * units + 2 * 5 + acts.length, 9), layer(9, 2)],
      };
    }),
  };
}
