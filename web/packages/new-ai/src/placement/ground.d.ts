import type { Base, Pt } from '../facts/geometry.ts';
import type { Body, Model, World } from '../facts/world.ts';
import type { Rules } from '../rules.ts';
/** A hair more than the rule asks, so rounding never decides legality. */
export declare const HAIR = 1.5;
export interface Spot extends Pt {
    readonly rot: number;
}
export declare class Ground {
    private readonly friends;
    private readonly foes;
    private readonly kws;
    private readonly features;
    private readonly solid;
    private readonly wall;
    readonly walks: boolean;
    readonly rules: Rules;
    readonly world: World;
    readonly body: Body;
    constructor(rules: Rules, world: World, body: Body);
    /** The model as the engine's rules want it. */
    private dict;
    /** On the board, clear of every other unit's models and of walls it cannot stand in. */
    free(m: Model, at: Spot, others?: readonly Base[]): boolean;
    /** Not within engagement range (03.04) of an enemy, other than the ones allowed. */
    clear(m: Model, at: Spot, allow?: ReadonlySet<string>, dist?: number): boolean;
    /** A straight leg: nothing in the way that this unit cannot move through (03.01, 13.06, 17.01). */
    leg(m: Model, from: Spot, to: Spot, through?: ReadonlySet<string>): boolean;
    /** Does this way brush a wall? The engine only samples a leg every inch or so, which misses a cut corner. */
    brushes(m: Model, path: readonly Spot[]): boolean;
    private sweeps;
    /** Inches a leg costs, terrain included. */
    cost(from: Pt, to: Pt): number;
    chargeCost(path: readonly Pt[]): number;
    whollyIn(m: Model, at: Spot, poly: readonly Pt[]): boolean;
    foeModels(): readonly {
        base: Base;
        body: Body;
    }[];
}
export declare const near: (a: Base, b: Base, d: number) => boolean;
