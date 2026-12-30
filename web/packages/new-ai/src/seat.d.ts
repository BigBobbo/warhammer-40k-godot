import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import type { Brain, Step } from './brain.ts';
import type { Dict } from './position.ts';
/** The table as a seat sees it: the room itself in tests, the network client in the web game (null: the reply comes later, tell it to heard()). */
export interface Host {
    state(): State;
    /** Whose go it is (0: nobody). */
    waitingOn(): number;
    /** Open questions for this seat. */
    questions(): readonly Decision[];
    send(action: Dict): Reply | null;
    /** Answers an open question (the action may belong to the other player's turn). */
    answer(question: Decision, action: Dict): Reply | null;
}
export interface Reply {
    ok: boolean;
    reason?: string;
}
export interface SeatStats {
    steps: number;
    actions: number;
    fallbacks: number;
    refused: string[]; /** The last action sent, as JSON. */
    last: string;
}
export declare class NewAiSeat {
    readonly stats: SeatStats;
    private plan;
    /** Who was alive when the plan was made. */
    private alive;
    /** What the game has refused since the last action it took. */
    private readonly avoid;
    private readonly brain;
    private readonly onStep?;
    constructor(brain: Brain, onStep?: (step: Step) => void);
    /** Sends at most one action. False: nothing to do now. */
    act(host: Host): boolean;
    /** The game's reply to the last action sent. */
    heard(r: Reply): void;
}
