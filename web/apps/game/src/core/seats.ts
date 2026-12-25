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
