type Dict = Record<string, any>;
export declare class Referee {
    readonly breaches: string[];
    readonly checked: Record<string, number>;
    private units;
    private turn;
    private phase;
    private did;
    private going;
    private hero;
    private rolls;
    private readonly walls;
    private readonly zones;
    private readonly detachments;
    private readonly goals;
    constructor(state: Dict);
    private remember;
    /** Call after every action the game accepted. */
    saw(action: Dict, state: Dict): void;
    private breach;
    private ok;
    private log;
    private squads;
    private rootOf;
    private gapTo;
    private foes;
    /** 03.04; an AIRCRAFT does not hold others in place (23.02). */
    private engagedWith;
    /** 03.03, 03.02: one group, each model within 2" of another and 9" of every other. */
    private coherent;
    private big;
    private walker;
    /** Whatever happened: no model that changed place may stand on another, off the table or in a wall. */
    private board;
    /** One model's path: length, enemy models and walls in the way. */
    private path;
    private moveOf;
    private check;
    private inZone;
    private byEdge;
    private shoot;
    private charge;
    private shuffle;
    /** Here the game measures, not the AI: it gives every distance 0.05" of slack (rules/coherency.ts TOL_IN), and only asks for models beyond that. */
    private endOfTurn;
}
export {};
