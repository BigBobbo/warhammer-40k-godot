// The pre-battle roll-offs in a game against the AI (Main.gd's roll-off dialog,
// Main.gd:10587-10725, with AIPlayer._ai_suppressed_for_roll_off, AIPlayer.gd:385).
// While a human is in the game the AI stays out of both roll-offs: the human's
// dialog drives them. The human presses Roll even when the AI is the active
// player (the action goes out stamped with the active player). When the AI wins
// the deployment roll-off, the human acknowledges a result that needs no choice
// from them and the dialog applies the AI's choice: CHOOSE_DEPLOYMENT "second"
// (Attacker), stamped with the winner. The first-turn roll-off ends with
// CONFIRM_FIRST_TURN from the active player once the human clicks Continue.
//
// rollOffStepForAi turns the engine's offered roll-off actions into that dialog
// step for the steps an AI seat owes (each offer names its player). The app
// sends the action through that AI seat's own client, because the room accepts
// an action only from the seat it names. Steps a human seat owes are the
// board's own roll-off buttons.

import { Phase } from '@w40k/engine/state';

type Dict = { [key: string]: unknown };

export interface RollOffStep {
  /** The AI seat the action is sent as. */
  seat: number;
  action: Dict;
  /** The dialog's text and its one button. */
  title: string;
  text: string;
  button: string;
}

/** The roll-off step an AI seat owes now (null: none; a human's step is on the board). */
export function rollOffStepForAi(phase: number, offered: readonly Dict[], aiSeats: readonly number[]): RollOffStep | null {
  if (phase !== Phase.ROLL_OFF && phase !== Phase.FIRST_TURN_ROLLOFF) return null;
  const deploy = phase === Phase.ROLL_OFF;
  const owed = offered.filter((a) => aiSeats.includes(Number(a.player)));
  if (owed.length === 0) return null;
  const seat = Number(owed[0].player);
  const type = String(owed[0].type ?? '');
  if (type === 'ROLL_OFF_DEPLOYMENT' || type === 'ROLL_OFF_FIRST_TURN') {
    return {
      seat,
      action: { type, player: seat },
      title: deploy ? 'Roll-off: deployment' : 'Roll-off: first turn',
      text: deploy ? 'Both players roll a D6. The winner chooses to deploy first (Defender) or second (Attacker).' : 'Both players roll a D6. The winner takes the first turn — no choice.',
      button: 'Roll the dice',
    };
  }
  if (type === 'CHOOSE_DEPLOYMENT') {
    // Main._on_roll_off_acknowledged: the AI winner elects to deploy second (Attacker).
    return { seat, action: { type, choice: 'second', player: seat }, title: 'Roll-off: deployment', text: `Player ${seat} won and will deploy second (Attacker).`, button: 'Continue' };
  }
  if (type === 'CONFIRM_FIRST_TURN') {
    return { seat, action: { type, player: seat }, title: 'Roll-off: first turn', text: String(owed[0].description ?? 'Begin the battle'), button: 'Continue' };
  }
  return null;
}

/**
 * What a roll-off (either one: ROLL_OFF_DEPLOYMENT / ROLL_OFF_FIRST_TURN) just gave, for a short notice: both dice and
 * the winner, or that it is tied and must be rolled again (Godot's RollOffDialog shows the dice and "TIED at N").
 */
export function rollOffNotice(result: Dict): string {
  const p1 = Number(result.player1_roll);
  const p2 = Number(result.player2_roll);
  if (!Number.isInteger(p1) || !Number.isInteger(p2)) return '';
  const dice = `Player 1 rolled ${p1}, Player 2 rolled ${p2}`;
  if (result.tied === true) return `${dice}: tied, roll again!`;
  const winner = Number(result.winner ?? result.first_turn_player ?? 0) || (p1 > p2 ? 1 : 2);
  return `${dice}: Player ${winner} wins`;
}
