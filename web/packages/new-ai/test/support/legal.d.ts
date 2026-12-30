import type { ArmyId, BoardId, OtherBoard } from './game.ts';
/** A game of `seed`; when it gave the referee no cause to look at some rule (no charge landed, say), another of the next seed too. */
export declare function legalGame(board: BoardId | OtherBoard, first: ArmyId, seed: number): void;
