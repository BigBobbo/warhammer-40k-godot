import type { Dict } from '../position.ts';
export declare const PX = 40;
export declare const MM: number;
export interface Pt {
    readonly x: number;
    readonly y: number;
}
export declare const dist: (a: Pt, b: Pt) => number;
export declare const clamp: (v: number, lo: number, hi: number) => number;
export declare function inPolygon(p: Pt, poly: readonly Pt[]): boolean;
export declare function pointToSegment(p: Pt, a: Pt, b: Pt): number;
/** 0 inside the polygon, else the distance to its nearest edge. */
export declare function pointToPolygon(p: Pt, poly: readonly Pt[]): number;
export declare function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean;
export declare function segmentTouches(a: Pt, b: Pt, poly: readonly Pt[]): boolean;
/** One model's footprint at a position. `r` is the radius of the circle round the whole base. */
export interface Base {
    readonly x: number;
    readonly y: number;
    readonly rot: number;
    readonly round: boolean;
    readonly r: number;
    readonly geo: Dict;
}
export declare function baseOf(m: Dict, at?: Pt, rot?: number): Base;
export declare const moveBase: (b: Base, at: Pt, rot?: number) => Base;
/** Half the width and height of the smallest upright box round the base, turned as it is. */
export declare function halfSpan(b: Base): Pt;
/** Edge-to-edge distance in px (0 when the bases touch or overlap). */
export declare function gap(a: Base, b: Base): number;
