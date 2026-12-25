// Who plays which seat in a game on this device (Godot: GameState meta.game_config playerN_type, chosen in the
// main menu). Hot-seat and online: both seats human. Versus the AI: one AI seat — P2 unless the game says P1
// (GameConfig.aiSeat: a what-if branch handed over with the human on the side to move, SIM). Watch (AI vs AI): both
// seats AI, no human seat.

import type { GameMode } from './settings.ts';
export type { GameMode };

/** The AI seat of a vs-AI game (default P2, as the new-game form); both in watch mode; none in the other modes. */
export function aiSeatsOf(mode: GameMode, aiSeat?: 1 | 2): number[] {
  if (mode === 'watch') return [1, 2];
  if (mode !== 'vs_ai') return [];
  return [aiSeat === 1 ? 1 : 2];
}

/** The seats a human plays on this device. */
export function humanSeatsOf(mode: GameMode, aiSeat?: 1 | 2): number[] {
  const ai = aiSeatsOf(mode, aiSeat);
  return [1, 2].filter((p) => !ai.includes(p));
}

/** MainMenu playerN_type (Human / AI). */
export type SeatType = 'human' | 'ai';

/**
 * The local mode for the two seat types (MainMenu: P1 / P2 Human or AI): both human = hot-seat, one AI = vs AI with
 * that seat the AI's, both AI = watch (AI vs AI).
 */
export function modeForSeatTypes(p1: SeatType, p2: SeatType): { mode: 'hotseat' | 'vs_ai' | 'watch'; aiSeat?: 1 | 2 } {
  if (p1 === 'ai' && p2 === 'ai') return { mode: 'watch' };
  if (p1 === 'ai') return { mode: 'vs_ai', aiSeat: 1 };
  if (p2 === 'ai') return { mode: 'vs_ai', aiSeat: 2 };
  return { mode: 'hotseat' };
}

/** The seat types a mode shows (vs AI: the remembered AI seat; online: both human). */
export function seatTypesForMode(mode: GameMode, aiSeat: 1 | 2 = 2): { 1: SeatType; 2: SeatType } {
  if (mode === 'watch') return { 1: 'ai', 2: 'ai' };
  if (mode === 'vs_ai') return aiSeat === 1 ? { 1: 'ai', 2: 'human' } : { 1: 'human', 2: 'ai' };
  return { 1: 'human', 2: 'human' };
}

/** GameState.get_player_display_name: the seat name from the menu (game_config player<N>_name), else "Player N". */
export function seatDisplayName(state: { meta?: { game_config?: { [k: string]: unknown } } } | null | undefined, player: number): string {
  const n = String(state?.meta?.game_config?.[`player${player}_name`] ?? '').trim();
  return n !== '' ? n : `Player ${player}`;
}
