// 02.02 Profiles, Move: "If a model has an M characteristic of '-', it can be set up on the battlefield but otherwise cannot be
// moved." The datasheets' "-" is Move 0 in a game (Drop Pod, Hammerfall Bunker, Big'ed Bossbunka and other FORTIFICATIONS): such
// a unit makes no move of any kind, declares no charge and gets no bonus that would let it move. GODOT DEFECT IMMOBILE-MOVE:
// Godot gives it an Advance, a charge, pile-in and consolidation moves like any other unit.
import type { EngineContext } from '../engine/context.ts';
import { godotDefect } from '../engine/defects.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** The profile's Move is "-": read from the unit's own stats, so no "+1 to Move" effect changes it. A missing stat is not "-". */
export function hasNoMove(unit: Dict | undefined | null): boolean {
  const move = unit?.meta?.stats?.move;
  return move !== undefined && move !== null && !(Number(move) > 0);
}

export function cannotBeMoved(ctx: EngineContext, unit: Dict | undefined | null): boolean {
  // GODOT DEFECT IMMOBILE-MOVE fixed (!godotDefect): 02.02, a Move of "-" cannot be moved.
  return !godotDefect(ctx, 'IMMOBILE-MOVE') && hasNoMove(unit);
}
