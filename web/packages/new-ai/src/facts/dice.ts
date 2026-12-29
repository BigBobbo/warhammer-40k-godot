// Small exact dice helpers for the calculator.

/** A distribution over whole numbers: [value, probability] pairs. */
export type Spread = readonly (readonly [number, number])[];

const cache = new Map<string, Spread>();

/** "3", "D6", "2D6+2", "D3+3" → its distribution. */
export function spreadOf(text: unknown): Spread {
  const key = String(text ?? '1').toUpperCase().replace(/\s+/g, '');
  const hit = cache.get(key);
  if (hit) return hit;
  const m = /^(\d*)D(\d+)([+-]\d+)?$/.exec(key);
  let out: [number, number][];
  if (m) {
    let dist = new Map<number, number>([[Number(m[3] ?? 0), 1]]);
    const sides = Number(m[2]);
    for (let i = 0; i < Number(m[1] || 1); i++) {
      const next = new Map<number, number>();
      for (const [v, p] of dist) for (let f = 1; f <= sides; f++) next.set(v + f, (next.get(v + f) ?? 0) + p / sides);
      dist = next;
    }
    out = [...dist];
  } else {
    const n = Number.parseInt(key, 10);
    out = [[Number.isFinite(n) ? n : 1, 1]];
  }
  cache.set(key, out);
  return out;
}

export const mean = (s: Spread): number => s.reduce((a, [v, p]) => a + v * p, 0);
export const variance = (s: Spread): number => { const m = mean(s); return s.reduce((a, [v, p]) => a + (v - m) ** 2 * p, 0); };
/** Chance that a D6 shows `need` or more. */
export const d6 = (need: number): number => (need <= 1 ? 1 : need > 6 ? 0 : (7 - need) / 6);
/** Chance that 2D6 total `need` or more. */
export function twoD6(need: number): number {
  const n = Math.ceil(need);
  if (n <= 2) return 1;
  if (n > 12) return 0;
  let k = 0;
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b >= n) k++;
  return k / 36;
}
/** Chance that a normal variable is at or above x (Abramowitz–Stegun tail). */
export function normalTail(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x >= 0 ? p : 1 - p;
}
