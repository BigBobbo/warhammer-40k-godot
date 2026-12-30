import type { Body } from '../facts/world.ts';
import type { Doing } from './shared.ts';
import type { Expert, Look } from './types.ts';
type Kind = 'NORMAL' | 'ADVANCE' | 'FALL_BACK';
export declare const movementExpert: Expert;
export declare function doing(look: Look, b: Body, kind: Kind | 'STAY' | 'ARRIVE'): Doing;
export {};
