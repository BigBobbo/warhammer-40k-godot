// The phase transition banner (Godot's PhaseTransitionBanner.gd, T5-V3 / P3-110; Main._on_phase_changed :12472 shows it on
// every phase change): a full-width bar across the middle of the screen, "<icon>  <PHASE NAME>  <icon>", "Round N  •
// <faction>" in the active player's colour and the phase's rules brief; it slides down + fades in (0.4s), holds 2.5s,
// then slides up + fades out (0.35s). Clicks pass through. (Its P3-126 sound is not ported: the web game has no audio.)
import { Phase } from '@w40k/engine/state';
import { factionName } from './game-over.ts';
import { esc } from './model.ts';
import type { State } from './model.ts';

/** PhaseTransitionBanner's timings (s). */
export const BANNER_SLIDE_IN = 0.4;
export const BANNER_HOLD = 2.5;
export const BANNER_SLIDE_OUT = 0.35;

/** PhaseTransitionBanner._get_phase_display. */
export function phaseDisplay(phase: number): { name: string; icon: string } {
  switch (phase) {
    case Phase.FORMATIONS: return { name: 'DECLARE BATTLE FORMATIONS', icon: '\u2694' };
    case Phase.DEPLOYMENT: return { name: 'DEPLOYMENT PHASE', icon: '\u2693' };
    case Phase.REDEPLOYMENT: return { name: 'REDEPLOYMENT', icon: '\u21C6' };
    case Phase.SCOUT: return { name: 'SCOUT MOVES', icon: '\u21E8' };
    case Phase.ROLL_OFF: return { name: 'DETERMINE DEPLOYMENT', icon: '\u2684' };
    case Phase.FIRST_TURN_ROLLOFF: return { name: 'DETERMINE FIRST TURN', icon: '\u2684' };
    case Phase.COMMAND: return { name: 'COMMAND PHASE', icon: '\u2655' };
    case Phase.MOVEMENT: return { name: 'MOVEMENT PHASE', icon: '\u21C4' };
    case Phase.SHOOTING: return { name: 'SHOOTING PHASE', icon: '\u25ce' };
    case Phase.CHARGE: return { name: 'CHARGE PHASE', icon: '\u2694' };
    case Phase.FIGHT: return { name: 'FIGHT PHASE', icon: '\u2620' };
    case Phase.SCORING: return { name: 'SCORING PHASE', icon: '\u2605' };
    case Phase.MORALE: return { name: 'MORALE PHASE', icon: '\u26A0' };
    default: return { name: 'UNKNOWN PHASE', icon: '?' };
  }
}

/** PhaseTransitionBanner._get_phase_rules_brief (the 11e texts: GameConstants.edition >= 11). */
export function phaseRulesBrief(phase: number): string {
  switch (phase) {
    case Phase.FORMATIONS: return 'Assign units to Battle Formations and select Enhancements.';
    case Phase.DEPLOYMENT: return 'Alternate placing units in your deployment zone. Infiltrators deploy anywhere >9" from enemies.';
    case Phase.REDEPLOYMENT: return 'Redeploy eligible units to new positions before the battle begins.';
    case Phase.SCOUT: return 'Units with Scout make a pre-game move up to their Scout distance.';
    case Phase.ROLL_OFF: return 'Both players roll off — the winner chooses to deploy first (Defender) or second (Attacker).';
    case Phase.FIRST_TURN_ROLLOFF: return 'Both players roll off — the winner takes the first turn.';
    case Phase.COMMAND: return 'Gain 1CP. Battle-shock test for Below Half-strength units (2D6 vs Ld). Use Command phase abilities.';
    case Phase.MOVEMENT: return 'Normal Move, Advance (move + D6"), or Fall Back. Set up Reinforcements from Reserves. At the end, your opponent may Fire Overwatch or Rapid Ingress.';
    case Phase.SHOOTING: return 'Select units to shoot. Choose targets in range and LoS. Resolve ranged attacks.';
    case Phase.CHARGE: return 'Declare charges against enemies within 12". Roll 2D6 to reach target. Heroic Intervention may follow.';
    case Phase.FIGHT: return 'Fights First, then alternate combats. Pile In 3", resolve melee attacks, Consolidate 3".';
    case Phase.SCORING: return 'Score primary and secondary objectives based on controlled objective markers.';
    case Phase.MORALE: return 'Check morale for units that suffered casualties this turn.';
    default: return '';
  }
}

export interface PhaseBannerView {
  phase: number;
  title: string;
  round: string;
  player: number;
  rules: string;
}

/** PhaseTransitionBanner.show_phase_banner's texts for the state's phase, battle round and active player. */
export function phaseBannerView(state: State): PhaseBannerView {
  const phase = Number(state.meta?.phase ?? -1);
  const round = Number(state.meta?.battle_round ?? 1);
  const player = Number(state.meta?.active_player ?? 1);
  const d = phaseDisplay(phase);
  const f = factionName(state, player);
  return { phase, title: `${d.icon}  ${d.name}  ${d.icon}`, round: f !== '' ? `Round ${round}  \u2022  ${f}` : `Round ${round}  \u2022  Player ${player}`, player, rules: phaseRulesBrief(phase) };
}

export function phaseBannerHtml(v: PhaseBannerView): string {
  return `<div class="uk-pb-line uk-pb-l"></div><div class="uk-pb-line uk-pb-r"></div><div class="uk-pb-title" data-uk-pb-title>${esc(v.title)}</div><div class="uk-pb-round uk-pb-p${v.player === 1 ? 1 : 2}">${esc(v.round)}</div>${v.rules !== '' ? `<div class="uk-pb-rules">${esc(v.rules)}</div>` : ''}`;
}
