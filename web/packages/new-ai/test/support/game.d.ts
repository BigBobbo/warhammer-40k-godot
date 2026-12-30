import { Room } from '@w40k/net';
/** Layouts A, B and C of Take and Hold vs Purge the Foe (Event Companion v1.4, pages 12 to 14). */
export declare const BOARDS: {
    readonly A: {
        readonly terrain: "ec14_take_and_hold_vs_purge_the_foe_a";
        readonly deployment: "hammer_anvil";
    };
    readonly B: {
        readonly terrain: "ec14_take_and_hold_vs_purge_the_foe_b";
        readonly deployment: "search_and_destroy";
    };
    readonly C: {
        readonly terrain: "ec14_take_and_hold_vs_purge_the_foe_c";
        readonly deployment: "sweeping_engagement";
    };
};
export type BoardId = keyof typeof BOARDS;
export declare const ARMIES: {
    readonly custodes: {
        readonly file: "custodes_moritoi";
        readonly disposition: "take_and_hold";
    };
    readonly orks: {
        readonly file: "multiple_orkasms";
        readonly disposition: "purge_the_foe";
    };
};
export type ArmyId = keyof typeof ARMIES;
/** Any other official board: "<matchup>_<letter>", e.g. "disruption_vs_reconnaissance_b". */
export type OtherBoard = `${string}_vs_${string}`;
export interface GameSetup {
    board: BoardId | OtherBoard;
    /** The army in seat 1 (the other plays seat 2). */
    first: ArmyId;
    seed: number;
}
export declare function newRoom(g: GameSetup): Room;
