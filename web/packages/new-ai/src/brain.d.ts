import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import type { ExpertTeam, Option } from './experts/index.ts';
import type { Judge } from './judge/index.ts';
import type { PlacementMaker } from './placement/index.ts';
import type { Dict, Seat } from './position.ts';
/** One committed step: these actions in order, unless the game interrupts. */
export interface Step {
    readonly actions: readonly Dict[];
    readonly by: string;
    readonly label: string;
    /** The judge's win chance for it. */
    readonly chance: number;
    /** True when no expert had a usable option and a default answer was given. */
    readonly fallback: boolean;
}
export interface BrainOptions {
    readonly data: EngineData;
    readonly seat: Seat;
    /** Seeds the AI's own choices, not the game's dice. */
    readonly seed?: number;
    /** The game's rules settings, so that its own checks agree with the game's. */
    readonly settings?: Partial<EngineSettings>;
    /** Seats the game itself counts as AI (the current AI's), if any. */
    readonly gameAi?: (seat: number) => boolean;
    readonly experts?: Partial<ExpertTeam>;
    readonly judge?: Judge;
    readonly placement?: PlacementMaker;
    /** Told about every option the brain turned down because the rules refused it. */
    readonly onRefused?: (option: Option, error: string) => void;
}
export declare class Brain {
    readonly seat: Seat;
    private readonly o;
    private readonly team;
    private readonly judge;
    private readonly place;
    private readonly random;
    private rules;
    private table;
    private world;
    constructor(o: BrainOptions);
    /** The next step for this seat, or null when it has nothing to do. `decision`: a question the game asked it; `avoid`: actions (as JSON) the game has just refused. */
    next(live: State, decision?: Decision | null, avoid?: ReadonlySet<string>): Step | null;
    private offers;
    private chance;
    /** The best option that works out exactly and that the rules accept. */
    private pick;
    /** The default answer, when no expert has one: decline, or move the phase along. */
    private fallback;
}
export declare const createBrain: (o: BrainOptions) => Brain;
