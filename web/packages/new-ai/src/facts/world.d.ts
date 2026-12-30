import type { EngineContext, State } from '@w40k/engine/core';
import type { Target, Weapon } from './attack.ts';
import type { Base, Pt } from './geometry.ts';
import type { Dict, Seat } from '../position.ts';
import type { Table } from './table.ts';
export type Where = 'table' | 'reserves' | 'embarked' | 'undeployed';
export interface Model {
    readonly unit: string;
    readonly id: string;
    /** Index in the unit's model list. */
    readonly index: number;
    readonly base: Base;
    readonly wounds: number;
    readonly max: number;
    readonly oc: number;
}
export interface Carried {
    readonly weapon: Weapon;
    readonly unit: string;
    readonly models: readonly string[];
}
/** The parts of a unit that do not change when it moves (shared between imagined copies). */
export interface Stats {
    readonly toughness: number;
    readonly save: number;
    readonly invuln: number;
    readonly fnp: number;
    readonly move: number;
    readonly keywords: ReadonlySet<string>;
    readonly abilities: string;
    readonly points: number;
    readonly startWounds: number;
    readonly startModels: number;
    readonly ranged: readonly Carried[];
    readonly melee: readonly Carried[];
}
/** One unit on its own, or an Attached unit: a bodyguard with its characters (19.01). */
export interface Body {
    readonly id: string;
    readonly name: string;
    readonly owner: Seat;
    /** Unit ids in the group, the bodyguard first. */
    readonly parts: readonly string[];
    readonly where: Where;
    readonly inside: string | null;
    readonly models: readonly Model[];
    /** Same object while the same models are alive with the same wounds, wherever they stand (a cache key). */
    readonly core: object;
    readonly stats: Stats;
    readonly wounds: number;
    readonly oc: number;
    readonly flags: Dict;
    readonly shocked: boolean;
}
export interface World {
    readonly table: Table;
    readonly round: number;
    /** Whose turn it is. */
    readonly turn: Seat;
    readonly phase: number;
    /** Who takes the first turn of each round. */
    readonly first: Seat;
    readonly bodies: ReadonlyMap<string, Body>;
    readonly vp: Readonly<Record<Seat, number>>;
    readonly cp: Readonly<Record<Seat, number>>;
    /** Enemy units destroyed this turn by the seat. */
    readonly kills: Readonly<Record<Seat, number>>;
    readonly primary: Readonly<Record<Seat, readonly Dict[]>>;
    readonly cards: Readonly<Record<Seat, readonly Dict[]>>;
    /** Objectives each seat controlled when this turn began. */
    readonly heldAtStart: Readonly<Record<Seat, readonly string[]>>;
    /** What each seat's primary mission has on the table: markers placed, actions done this turn (open to both players). */
    readonly progress: Readonly<Record<Seat, Dict>>;
    /** The terrain areas that hold an operation marker (Locate and Deny, Extract Relic). */
    readonly markers: readonly string[];
}
export declare function groupOf(state: State, id: string): string[];
export declare function readBody(ctx: EngineContext, state: State, id: string): Body | null;
/** `before`: an earlier reading of the same game; units that have not changed since are reused. */
export declare function readWorld(ctx: EngineContext, state: State, table: Table, before?: World): World;
export declare const has: (b: Body, k: string) => boolean;
export declare const isBig: (b: Body) => boolean;
export declare const isAircraft: (b: Body) => boolean;
export declare const onTable: (b: Body) => boolean;
export declare function centre(b: Body): Pt;
/** The unit as a target; the front rank (fewest wounds left) goes first (05.04 allocation). */
export declare function asTarget(b: Body): Target;
/** The same unit with its models somewhere else (positions in the order of `models`). */
export declare function placed(b: Body, at: readonly (Pt & {
    rot?: number;
})[], flags?: Dict): Body;
/** The whole unit shifted so that its middle is at `to`. */
export declare function shifted(b: Body, to: Pt, flags?: Dict): Body;
/** The unit after losing `wounds` wounds; null when it is destroyed. */
export declare function hurt(b: Body, wounds: number): Body | null;
/** The world with some units replaced (null: destroyed). */
export declare function withBodies(w: World, changes: readonly (readonly [string, Body | null])[], more?: Partial<World>): World;
export declare const side: (w: World, seat: Seat) => Body[];
