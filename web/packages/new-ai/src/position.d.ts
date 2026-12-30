import type { State } from '@w40k/engine/core';
export type Seat = 1 | 2;
export type Dict = Record<string, any>;
export declare const other: (seat: number) => Seat;
/** Shown in place of anything secret, so a leak is easy to spot in a test. */
export declare const HIDDEN = "hidden";
/**
 * A private, writable copy of `state` with everything `seat` may not know removed:
 * the order of both secondary decks and the deck dice, every dice seed, and what the opponent has
 * declared in the secret Declare Battle Formations step.
 */
export declare function redact(state: State, seat: Seat): State;
/** Who is alive: a different answer means the dice took models away. */
export declare function living(state: State): string;
