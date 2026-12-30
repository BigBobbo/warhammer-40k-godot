import type { Body, World } from '../facts/world.ts';
import type { Objective } from '../facts/table.ts';
import type { Seat } from '../position.ts';
export interface Judge {
    readonly name: string;
    /** Chance (0–1) that `seat` wins from `w`; `extra`: victory points an option brings that the board does not show. */
    winChance(w: World, seat: Seat, extra?: number): number;
}
export interface Weights {
    /** VP that 100 points of living units are worth over a whole game. */
    readonly material: number;
    /** How much of a turn's threat counts when the other side acts first. */
    readonly later: number;
    /** Chance to still hold next turn what is held now, per turn. */
    readonly fade: number;
    /** VP a command point is worth. */
    readonly command: number;
    /** VP margin that makes a win 73% likely in the last turn. */
    readonly sharp: number;
}
export declare const WEIGHTS: Weights;
/** For each objective, how much of the unit's weight it can bring there soon (1: there now). */
export declare function reachOf(b: Body, w: World): readonly number[];
/** Objective control right now (14.01–14.02): 0 nobody. */
export declare function controller(w: World, o: Objective): number;
export declare function createJudge(weights?: Weights): Judge;
