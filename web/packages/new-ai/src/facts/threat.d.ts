import type { Conditions, Damage, Weapon } from './attack.ts';
import type { Body, Carried } from './world.ts';
import type { Table } from './table.ts';
/** 03.04 engagement range. */
export declare const ENGAGED: number;
/** Closest edge-to-edge distance between two units, px. */
export declare function bodyGap(a: Body, b: Body): number;
export declare const engaged: (a: Body, b: Body) => boolean;
export declare function countOf(b: Body, c: Carried): number;
interface Best {
    weapon: Weapon;
    count: number;
    damage: Damage;
    unit: string;
}
/** Each gun's best profile for this target at `inches`. */
export declare function bestVolley(a: Body, d: Body, inches: number, c?: Conditions, allowed?: (w: Weapon) => boolean): Best[];
/** Which guns may fire: all of them, or [ASSAULT] only after an advance (09.05). */
export type Guns = 'all' | 'assault';
export declare function volley(a: Body, d: Body, inches: number, cover: boolean, guns?: Guns): Damage;
/** Each model's best melee weapon plus its [EXTRA ATTACKS] weapons (04.01, 24.11). */
export declare function meleeChoice(a: Body, d: Body, c?: Conditions): Best[];
/** The unit's whole melee attack against `d`. */
export declare function brawl(a: Body, d: Body): Damage;
export declare function hidden(d: Body, table: Table): boolean;
/** Whether any of a few models of `a` sees the unit `d` (a quick test on the middle and the two end models). */
export declare function sees(a: Body, d: Body, table: Table): boolean;
export interface Strike {
    readonly shoot: Damage;
    readonly melee: Damage;
    readonly reach: number;
}
/** What `a` is expected to do to `d` in a whole turn of its own: move, shoot, charge, fight. */
export declare function nextTurn(a: Body, d: Body, table: Table): Strike;
export {};
