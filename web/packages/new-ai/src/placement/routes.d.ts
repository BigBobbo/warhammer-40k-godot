import type { Pt } from '../facts/geometry.ts';
import type { Model } from '../facts/world.ts';
import type { Ground, Spot } from './ground.ts';
export interface Reached {
    readonly spot: Spot;
    readonly inches: number;
    readonly path: readonly Spot[];
}
export declare function reachable(g: Ground, m: Model, inches: number, rot: number): Reached[];
/** The reached point nearest to `to`. */
export declare function nearest(all: readonly Reached[], to: Pt): Reached | null;
