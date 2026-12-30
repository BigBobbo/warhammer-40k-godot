import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import type { DispatchResult, EngineContext, State } from '@w40k/engine/core';
import type { Dict } from './position.ts';
export interface Rehearsal {
    readonly ok: boolean; /** How many actions ran before the game asked a question or models died (all of them if it did not). */
    readonly played: number; /** Index of the refused action. */
    readonly failed?: number;
    readonly error?: string;
}
export declare class Rules {
    readonly ctx: EngineContext;
    state: State;
    /** `isAi`: the seats the game itself counts as AI (the current AI's); a few rules of who presses what depend on it. */
    constructor(data: EngineData, state: State, settings?: Partial<EngineSettings>, isAi?: (seat: number) => boolean);
    /** The current phase's own check, or null when it accepts the action. */
    refusal(action: Dict): string | null;
    /** Plays the actions on the private copy, lets `look` read the result, then takes them all back. */
    rehearse(actions: readonly Dict[], look?: (state: State, last: DispatchResult) => void): Rehearsal;
}
