import type { Spread } from './dice.ts';
import type { Dict } from '../position.ts';
export interface Weapon {
    readonly id: string;
    readonly name: string;
    /** Profiles of one gun share it: a model uses one of them. */
    readonly gun: string;
    readonly melee: boolean;
    /** inches */
    readonly range: number;
    readonly attacks: Spread;
    /** null: hits automatically */
    readonly skill: number | null;
    readonly s: number;
    readonly ap: number;
    readonly damage: Spread;
    readonly blast: number;
    readonly cleave: number;
    readonly rapidFire: number;
    readonly melta: number;
    readonly sustained: number;
    readonly lethal: boolean;
    readonly devastating: boolean;
    readonly twin: boolean;
    readonly ignoresCover: boolean;
    readonly indirect: boolean;
    readonly assault: boolean;
    readonly closeQuarters: boolean;
    readonly extra: boolean;
    readonly heavy: boolean;
    readonly lance: boolean;
    readonly precision: boolean;
    readonly oneShot: boolean;
    /** keyword → critical wound on this or more */
    readonly anti: readonly (readonly [string, number])[];
}
/** An engine weapon profile (getWeaponProfile) as the calculator reads it. */
export declare function weaponFrom(id: string, p: Dict): Weapon;
/** What the calculator needs to know about the unit being attacked. */
export interface Target {
    readonly toughness: number;
    readonly save: number;
    readonly invuln: number;
    readonly fnp: number;
    readonly keywords: ReadonlySet<string>;
    /** Wounds left on each living model, in the order they are likely to be lost. */
    readonly wounds: readonly number[];
}
export interface Conditions {
    /** Target in cover (13.08). */
    cover?: boolean;
    /** Within half range (rapid fire, melta). */
    half?: boolean;
    /** Only unmodified 6s hit (indirect fire without a spotter, overwatch: 10.07, 15.08). */
    sixes?: boolean;
    /** Extra modifier to the hit roll. */
    hit?: number;
    charged?: boolean;
    stationary?: boolean;
}
export interface Damage {
    /** Expected wounds lost, not capped by what is left. */
    readonly mean: number;
    readonly variance: number;
}
export declare const NO_DAMAGE: Damage;
export declare const addDamage: (a: Damage, b: Damage) => Damage;
/** 05.03: the wound roll needed. */
export declare const woundRoll: (s: number, t: number) => number;
/** `count` models attack with weapon `w`. */
export declare function damageOf(w: Weapon, count: number, t: Target, c?: Conditions): Damage;
/** Chance that `d` removes at least `wounds`. */
export declare function chanceToLose(d: Damage, wounds: number): number;
