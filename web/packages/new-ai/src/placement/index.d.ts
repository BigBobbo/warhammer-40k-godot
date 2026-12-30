import type { Base, Pt } from '../facts/geometry.ts';
import type { Body, Model, World } from '../facts/world.ts';
import type { Rules } from '../rules.ts';
import type { Spot } from './ground.ts';
import type { Reached } from './routes.ts';
export type { Spot } from './ground.ts';
/** Where each model of a unit ends (in the order of body.models) and the corners it turns on the way. */
export interface Layout {
    readonly spots: readonly Spot[];
    readonly paths: readonly (readonly Spot[])[];
}
export interface MoveSpot {
    readonly at: Pt; /** Unit's middle for a single model's route. */
    readonly route?: Reached;
}
export interface SetupRules {
    /** Every base wholly inside this area. */
    readonly zone?: readonly Pt[];
    /** px every model must keep from enemy models. */
    readonly away?: number;
    /** Extra test for one model. */
    readonly test?: (m: Model, at: Spot) => boolean;
}
/** The placement tool's interface: swap the whole tool by giving the brain another maker. */
export interface PlacementTool {
    /** Places the middle of the unit can get to with `inches` of movement. */
    moveSpots(body: Body, inches: number, opts?: MoveOptions): MoveSpot[];
    move(body: Body, to: MoveSpot, inches: number, opts?: MoveOptions): Layout | null;
    /** Middles for setting a unit up from scratch, `spacing` inches apart. */
    setupSpots(body: Body, rules: SetupRules, spacing: number): Pt[];
    setup(body: Body, at: Pt, rules: SetupRules): Layout | null;
    /** Ways to end a charge move engaged with exactly `targets` (11.04). */
    charge(body: Body, targets: readonly Body[], inches: number): Layout[];
    /** Up to `inches` closer to the closest of `targets` (12.03, 12.08); models that cannot get closer stay. */
    closeIn(body: Body, targets: readonly Body[], inches: number): Layout | null;
    /** Up to `inches` towards a point, ending unengaged. */
    shuffle(body: Body, to: Pt, inches: number, ok: (m: Model, at: Spot) => boolean): Layout | null;
}
export interface MoveOptions {
    /** 21.03: moving over everything. */
    readonly flying?: boolean;
    /** Models may move through these enemy units (falling back in desperate escape). */
    readonly through?: ReadonlySet<string>;
}
export type PlacementMaker = (rules: Rules, world: World) => PlacementTool;
export declare const createPlacement: PlacementMaker;
export declare function coherent(all: readonly Base[]): boolean;
export declare const engagedWith: (b: Body, w: World) => Body[];
export declare const flies: (b: Body) => boolean;
