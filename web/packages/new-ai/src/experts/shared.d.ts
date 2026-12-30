import type { Damage } from '../facts/attack.ts';
import type { Guns } from '../facts/threat.ts';
import type { Body, World } from '../facts/world.ts';
import type { Dict } from '../position.ts';
import type { Layout } from '../placement/index.ts';
import type { Look, Option, Outcome } from './types.ts';
export declare const enemies: (look: Look) => Body[];
export declare const mine: (look: Look) => Body[];
export declare function step(look: Look, by: string, label: string, actions: readonly Dict[], world?: World, bonus?: number): Option;
/** Prices in win chance, from the judge. */
export declare class Prices {
    readonly now: number;
    private readonly look;
    private readonly killed;
    private cp;
    constructor(look: Look);
    /** What removing the unit changes for this seat: positive for an enemy, negative for a friend. */
    kill(b: Body): number;
    /** What `d` damage to the unit is worth: mostly the chance of destroying it, partly the wounds. */
    hit(b: Body, d: Damage): number;
    /** What one command point is worth. */
    command(): number;
}
/** The outcomes of dealing `d` damage to `b`: destroyed or not. */
export declare function outcomesOf(world: World, b: Body, d: Damage, more?: readonly (readonly [string, Body | null])[]): Outcome[];
export interface Doing {
    readonly guns: Guns | 'none';
    readonly charge: boolean;
}
/** What the unit can still win this turn by shooting and charging from where it (would) stand. */
export declare function followUp(look: Look, prices: Prices, b: Body, can: Doing, foes: readonly Body[]): number;
export declare const flag: (b: Body, k: string) => boolean;
/** `spots` as the engine's per-unit position lists; every unit of the group gets one entry per model (null: dead). */
export declare function groupPositions(look: Look, b: Body, at: Layout): Record<string, {
    positions: ({
        x: number;
        y: number;
    } | null)[];
    rotations: number[];
}>;
export declare function best<T>(list: readonly T[], score: (t: T) => number, count: number): T[];
/** The order in which the models can take their places without ending on one that has yet to move. */
export declare function marching(b: Body, spots: readonly {
    x: number;
    y: number;
    rot: number;
}[]): number[] | null;
