import type { Room } from '@w40k/net';
import type { BrainOptions, Host, Seat, SeatStats, Step } from '../../src/index.ts';
import type { GameSetup } from './game.ts';
type Dict = Record<string, any>;
export type Heard = (action: Dict, before: Dict, ok: boolean, reason: string) => void;
export declare function roomHost(room: Room, seat: Seat, onSend?: Heard): Host;
export interface Report {
    readonly room: Room;
    readonly ended: boolean;
    readonly actions: number;
    readonly round: number;
    readonly vp: Record<Seat, number>;
    readonly stats: Record<Seat, SeatStats>;
    /** Options an expert offered that its own rehearsal turned down. */
    readonly turnedDown: string[];
    readonly seconds: number;
}
export interface PlayOptions {
    readonly limit?: number;
    /** Replace both players with new ones, who know only what is on the table, after every so many actions. */
    readonly swapEvery?: number;
    readonly brain?: (seat: Seat) => Partial<BrainOptions>;
    readonly onStep?: (seat: Seat, step: Step, room: Room) => void;
    readonly onSend?: (seat: Seat, action: Dict, before: Dict, room: Room, ok: boolean, reason: string) => void;
}
export declare function playGame(setup: GameSetup, o?: PlayOptions): Report;
export {};
