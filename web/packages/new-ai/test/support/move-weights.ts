// The movement model's weights: the trained ones, or some made up on the spot (the shape without the sense).
import { existsSync, readFileSync } from 'node:fs';
import type { MoveWeights } from '../../src/index.ts';

const trained = new URL('../../weights/movement-1.json', import.meta.url);
export const trainedWeights = (): MoveWeights | null => (existsSync(trained) ? JSON.parse(readFileSync(trained, 'utf8')) as MoveWeights : null);

export function anyWeights(position: number, move: number, seed = 5): MoveWeights {
  const side = (n: number): MoveWeights['move'] => ({ numbers: n, use: Array.from({ length: n }, (_x, i) => i), mean: Array<number>(n).fill(0), scale: Array<number>(n).fill(1) });
  let s = seed;
  const r = (): number => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5;
  const layer = (n: number, from: number): { n: number; w: number[]; b: number[] } => ({ n, w: Array.from({ length: n * from }, r), b: Array.from({ length: n }, r) });
  return { kind: 'movement', decisions: 0, position: side(position), move: side(move), members: [{ layers: [layer(8, position + move), layer(1, 8)] }] };
}
