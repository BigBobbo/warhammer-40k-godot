import type { Base, Pt } from './geometry.ts';
import type { Dict, Seat } from '../position.ts';
export interface Objective {
    readonly id: string;
    readonly at: Pt;
    /** The terrain area(s) that are the objective (14.01); empty: the marker itself. */
    readonly areas: readonly (readonly Pt[])[];
    /** Whose home objective it is, 0 for none. */
    readonly home: number;
    readonly central: boolean;
    readonly noMansLand: boolean;
}
export declare class Table {
    readonly width: number;
    readonly height: number;
    readonly objectives: readonly Objective[];
    readonly zones: Readonly<Record<Seat, readonly Pt[]>>;
    private readonly pieces;
    private readonly areas;
    private readonly sightCache;
    constructor(board: Dict);
    /** Whether a straight line of sight between two points is clear (06.01, 13.10). Checked on a half-inch grid. */
    sees(a: Pt, b: Pt): boolean;
    private clear;
    private near;
    /** The base touches a dense terrain area (13.08 cover, 13.09 hidden). */
    inDense(b: Base): boolean;
    /** px from the base's edge to being within range of the objective (0: within range, 14.02). */
    toObjective(b: Base, o: Objective): number;
    onBoard(b: Base): boolean;
    /** The middle of a seat's deployment zone. */
    zoneCentre(seat: Seat): Pt;
    /** px from the point to the enemy's deployment zone. */
    toEnemyZone(p: Pt, seat: Seat): number;
}
