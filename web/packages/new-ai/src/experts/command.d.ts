import type { Dict } from '../position.ts';
import type { Expert, Look } from './types.ts';
export declare const commandExpert: Expert;
/** How many points a card is likely to bring from here. */
export declare function cardHope(look: Look, card: Dict | undefined): number;
