import type { World } from '../facts/world.ts';
import type { Dict, Seat } from '../position.ts';
/** Expected points of the card's best matching condition. `now`: who controls each objective. */
export declare function cardValue(card: Dict, w: World, seat: Seat, now: readonly number[]): number;
