/** A distribution over whole numbers: [value, probability] pairs. */
export type Spread = readonly (readonly [number, number])[];
/** "3", "D6", "2D6+2", "D3+3" → its distribution. */
export declare function spreadOf(text: unknown): Spread;
export declare const mean: (s: Spread) => number;
export declare const variance: (s: Spread) => number;
/** Chance that a D6 shows `need` or more. */
export declare const d6: (need: number) => number;
/** Chance that 2D6 total `need` or more. */
export declare function twoD6(need: number): number;
/** Chance that a normal variable is at or above x (Abramowitz–Stegun tail). */
export declare function normalTail(x: number): number;
