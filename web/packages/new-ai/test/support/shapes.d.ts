export interface P {
    readonly x: number;
    readonly y: number;
}
export interface Shape {
    readonly c: P;
    readonly r: number;
    readonly round: boolean;
    readonly pts: readonly P[];
}
type Dict = Record<string, any>;
export declare function shapeOf(model: Dict, at?: P, rot?: number): Shape;
export declare const dist: (a: P, b: P) => number;
export declare function inside(p: P, poly: readonly P[]): boolean;
export declare function toSegment(p: P, a: P, b: P): number;
export declare function polygonGap(a: readonly P[], b: readonly P[]): number;
/** Edge to edge, 0 when they touch or overlap. */
export declare function gap(a: Shape, b: Shape): number;
/** How deep two bases overlap, roughly: how far apart they still touch when `a` is shrunk. */
export declare function overlaps(a: Shape, b: Shape, slack: number): boolean;
/** Whether a base, moved in a straight line, touches a polygon (sampled every tenth of an inch). */
export declare function sweeps(model: Dict, from: P, to: P, rot: number, poly: readonly P[], slack: number): boolean;
export {};
