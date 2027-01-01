// The End-Phase button's gate (Godot Main.gd _on_phase_action_pressed :12867 +
// _phase_action_needs_confirm :6827, and the dialogs that stand in for the
// plain confirm). This is UI flow, not a rule: which question to ask before the
// phase's own END_* action goes out. The facts it asks about come from engine
// queries (untested battle-shock units, the fight step and its status, active
// secondary missions, the shooting phase's per-target log, the pending charges).
//
//   CHARGE    a charge roll passed, move not made -> ChargeConfirmFirstDialog (Main :6690)
//   COMMAND   untested battle-shock units -> BattleShockConfirmationDialog; else the plain confirm
//   DEPLOYMENT                           -> DeploymentSummaryDialog (DeploymentPhase.get_deployment_summary)
//   SHOOTING                             -> ShootingPhaseSummaryDialog (the summary is the confirmation)
//   FIGHT     12.04 step over -> the plain confirm; the selecting player's p.74 pass -> EndFightConfirmationDialog;
//             pile-in / consolidate steps: none
//   SCORING   no active secondary missions -> the plain confirm; game complete: none
//   MOVEMENT / CHARGE / others            -> the plain confirm (PhaseEndConfirmDialog, Main :6590)
//   FORMATIONS / ROLL_OFF / FIRST_TURN_ROLLOFF: none (the action goes straight out)
//
// The plain confirm is Godot's "End X Phase?" headline with the consequence line
// under it (_phase_end_hint_text :6791), an OK button that repeats the action's
// label ("End Shooting Phase", "End Turn") and "Go Back".

import { cloneValue } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { chargeLocal } from '@w40k/engine/phases/charge';
import { godotDefect } from '@w40k/engine/engine';
import { getUntestedBattleShockUnits, secondarySwapped, secondarySwapRefusal } from '@w40k/engine/phases/command';
import { fightEndStatus, fightStep } from '@w40k/engine/phases/fight';
import { phaseShootingSummary, shootingFor } from '@w40k/engine/phases/shooting';
import { getActiveMissions, getDeckSize } from '@w40k/engine/missions/secondary';
import { Phase, UnitStatus } from '@w40k/engine/state';
import type { Dict, State } from './model.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';
import { BS_ROLL_NOW } from './prompt.ts';

const CANCEL: Action = { type: '__UI_CANCEL__' };


/** Main._get_phase_action_label (:12792): the phase-action button's bare label. */
export function phaseActionLabel(state: State, end?: Action): string {
  const phase = Number(state.meta?.phase);
  switch (phase) {
    case Phase.FORMATIONS: return 'Confirm Formations';
    case Phase.DEPLOYMENT: return 'End Deployment';
    case Phase.REDEPLOYMENT: return 'End Redeployment';
    case Phase.SCOUT:
    case Phase.SCOUT_MOVES: return 'End Scout Moves';
    case Phase.ROLL_OFF:
    case Phase.FIRST_TURN_ROLLOFF: return 'Roll the dice';
    case Phase.COMMAND: return 'End Command Phase';
    case Phase.MOVEMENT: return 'End Movement Phase';
    case Phase.SHOOTING: return 'End Shooting Phase';
    case Phase.CHARGE: return 'End Charge Phase';
    case Phase.FIGHT: {
      // _get_fight_phase_action_label: the step the button ends.
      const step = fightStep(state);
      if (step === 'PILE_IN') return 'Finish Pile Ins';
      if (step === 'CONSOLIDATE') return 'Finish Consolidations';
      if (end?.pass === true) return 'Pass (Unable to Fight)';
      return 'End Fight Phase';
    }
    case Phase.SCORING: return 'End Turn';
    case Phase.MORALE: return 'End Morale Phase';
    default: return 'End Phase';
  }
}

/** Main._phase_end_hint_text (:6791): what the player gives up, and what comes next. */
export function phaseEndHint(state: State): string {
  switch (Number(state.meta?.phase)) {
    case Phase.COMMAND: return "You won't be able to spend Command points on this phase's abilities again. Next: the Movement phase.";
    case Phase.MOVEMENT: return "Any unit you haven't selected remains stationary (09.02). Next: the Shooting phase.";
    case Phase.SHOOTING: return "Any unit you haven't shot with won't get to shoot this turn. Next: the Charge phase.";
    case Phase.CHARGE: return "Any unit you haven't charged with won't get to charge this turn. Next: the Fight phase.";
    case Phase.FIGHT:
      return fightStep(state) !== 'FIGHT' ? '' : 'Every eligible unit must fight before the Fight step can end (12.04). Next: scoring your objectives.';
    case Phase.SCORING: return 'This ends your whole turn and hands over to your opponent.';
    case Phase.DEPLOYMENT: return "Once deployment is over you can't reposition your army.";
    default: return '';
  }
}

function ask(dialog: string, title: string, body: string, options: PromptOption[], player: number, back = 'Go Back'): DecisionRequest {
  return { key: `end:${dialog}`, dialog, variant: 'confirm', player, title, body, options, decline: { id: 'no', label: back, tone: 'decline', action: CANCEL } };
}

const yes = (label: string, end: Action): PromptOption => ({ id: 'yes', label, tone: 'primary', action: end });

/** Godot's plain "End X Phase?" confirm (PhaseEndConfirmDialog). */
function plainConfirm(state: State, end: Action, player: number): DecisionRequest {
  const bare = phaseActionLabel(state, end);
  return ask('PhaseEndConfirm', `${bare}?`, phaseEndHint(state), [yes(bare, end)], player);
}

/** May this player swap a secondary card before they end the Command phase (`testsDone`: once the battle-shock tests are taken)? */
export function mayStillSwap(ctx: EngineContext, state: State, player: number, testsDone = false): boolean {
  // GODOT DEFECT SECONDARY-SWAP: Godot asks when the cards are drawn (missions.ts secondaryReviewRequest)
  return !godotDefect(ctx, 'SECONDARY-SWAP') && !secondarySwapped(ctx, state) && secondarySwapRefusal(ctx, state, player, testsDone) === '';
}

/** "End Command Phase?" with the swap of a secondary card the rules allow at that moment, once per battle, for 1 CP. */
function commandConfirm(ctx: EngineContext, state: State, end: Action, player: number): DecisionRequest {
  const plain = plainConfirm(state, end, player);
  if (!mayStillSwap(ctx, state, player)) return plain;
  const swaps = (getActiveMissions(state, player) as unknown as Dict[]).map((m, i): PromptOption => ({
    id: `swap:${String(m.id)}`, label: `Swap "${String(m.name ?? m.id)}" (1 CP)`, detail: 'Discard this card and draw a new one. Once per battle.', tone: 'neutral',
    action: { type: 'REPLACE_SECONDARY_MISSION', player, mission_index: i },
  }));
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  plain.body = `${plain.body ?? ''}\nOnce per battle you may first spend 1 CP to discard one of your secondary cards and draw a new one.\nYou have ${cp} CP | Deck: ${getDeckSize(state, player)} cards remaining`;
  plain.options.push(...swaps);
  return plain;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** ShootingPhaseSummaryDialog.gd: the verdict headline, the subhead, the totals and one line per target. */
function shootingSummary(ctx: EngineContext, state: State, end: Action, player: number): DecisionRequest {
  const s = phaseShootingSummary(shootingFor(ctx, cloneValue(state) as never, null));
  const lines: string[] = [];
  if (s.weapon_entries === 0) lines.push('No shooting was resolved this phase.');
  else {
    const t = s.totals;
    lines.push(t.casualties > 0
      ? `${plural(t.casualties, 'model', 'models')} slain across ${plural(s.targets_count, 'enemy unit', 'enemy units')}`
      : `No models slain — ${plural(s.targets_count, 'enemy unit', 'enemy units')} under fire`);
    lines.push(`${plural(s.shooters_count, 'unit', 'units')} shot · ${plural(s.weapon_entries, 'weapon resolution', 'weapon resolutions')}`);
    lines.push(`Shots ${t.total_attacks} · Hits ${t.hits} · Wounds ${t.wounds} · Failed saves ${t.saves_failed} · Slain ${t.casualties}`);
    for (const b of Object.values(s.by_target)) {
      lines.push(`${String(b.target_unit_name)}: ${b.total_attacks} shots, ${b.hits} hits, ${b.wounds} wounds, ${b.saves_failed} failed saves, ${b.casualties} slain${b.shooters.length ? ` (${b.shooters.map(String).join(', ')})` : ''}`);
    }
  }
  return ask('ShootingPhaseSummaryDialog', 'Shooting Phase Summary', lines.join('\n'), [yes('End Shooting Phase', end)], player);
}

/** DeploymentPhase.get_deployment_summary (:1530) as DeploymentSummaryDialog.gd lays it out. */
function deploymentSummary(state: State, end: Action, player: number): DecisionRequest {
  const units = (state.units ?? {}) as Dict;
  const name = (id: string): string => String(units[id]?.meta?.name ?? id);
  const deployed: { [p: string]: string[] } = { 1: [], 2: [] };
  const embarked: { [transport: string]: string[] } = {};
  const attached: string[] = [];
  const reserves: string[] = [];
  for (const [id, u] of Object.entries(units) as Array<[string, Dict]>) {
    const owner = Number(u.owner ?? 0);
    if (u.embarked_in !== null && u.embarked_in !== undefined) {
      (embarked[name(String(u.embarked_in))] ??= []).push(name(id));
      continue;
    }
    if (u.attached_to !== null && u.attached_to !== undefined) {
      attached.push(`P${owner} - ${name(id)} (attached to ${name(String(u.attached_to))})`);
      continue;
    }
    if (Number(u.status) === UnitStatus.IN_RESERVES) {
      reserves.push(`P${owner} - ${name(id)}`);
      continue;
    }
    if (Number(u.status) !== UnitStatus.DEPLOYED || (owner !== 1 && owner !== 2)) continue;
    const emb = u.transport_data?.embarked_units as string[] | undefined;
    const contents = u.transport_data === undefined ? '' : emb && emb.length ? ` [Contains: ${emb.map(name).join(', ')}]` : ' [Empty]';
    deployed[owner].push(`${name(id)}${contents}`);
  }
  for (const [id, u] of Object.entries(units) as Array<[string, Dict]>) {
    for (const c of (u.attachment_data?.attached_characters ?? []) as string[]) {
      const line = `P${Number(u.owner ?? 0)} - ${name(c)} (attached to ${name(id)})`;
      if (!attached.some((a) => a.startsWith(`P${Number(u.owner ?? 0)} - ${name(c)} (`))) attached.push(line);
    }
  }
  for (const p of ['1', '2']) deployed[p].sort();
  const lines = [`Player 1: ${deployed[1].length} units  |  Player 2: ${deployed[2].length} units`];
  for (const p of ['1', '2']) if (deployed[p].length) lines.push(`Player ${p} - Deployed Units:`, ...deployed[p].map((l) => `  ${l}`));
  if (Object.keys(embarked).length) {
    lines.push('Units in Transports:');
    for (const [t, list] of Object.entries(embarked)) lines.push(`  ${t}:`, ...list.map((l) => `    - ${l}`));
  }
  if (attached.length) lines.push('Attached Characters:', ...attached.map((l) => `  ${l}`));
  if (reserves.length) lines.push('Units in Reserves:', ...reserves.map((l) => `  ${l}`));
  return ask('DeploymentSummaryDialog', 'Deployment Summary', lines.join('\n'), [yes('Confirm and Start Game', end)], player);
}

/** A unit whose charge roll passed and whose charge move is not made yet (ChargeController.is_charge_move_in_progress). */
export function chargeMoveInProgress(state: State): string | null {
  if (Number(state.meta?.phase) !== Phase.CHARGE || state.phase_state?.charge === undefined) return null;
  const l = chargeLocal(state) as unknown as Dict;
  const done = (l.completed_charges ?? []) as string[];
  for (const [uid, c] of Object.entries((l.pending_charges ?? {}) as Dict)) {
    // A roll still waiting on its re-roll decision is not resolved yet (Godot sets awaiting_movement after it).
    if ((l.awaiting_reroll_decision === true && l.reroll_pending_unit_id === uid) || (l.awaiting_ability_reroll === true && l.ability_reroll_unit_id === uid)) continue;
    if (Object.prototype.hasOwnProperty.call(c as Dict, 'distance') && !done.includes(uid)) return uid;
  }
  return null;
}

/**
 * Main._show_charge_confirm_first_prompt (:6690): raised instead of the End-Phase
 * confirm while a charge move is open. `staged` is the host board's staged
 * APPLY_CHARGE_MOVE (models dragged but not committed): with it the primary
 * button is that move; without it nothing is placed yet and the button is off.
 */
function chargeConfirmFirst(state: State, unitId: string, player: number, staged: Action | null): DecisionRequest {
  // ChargeController.get_charge_move_unit_name: meta.name.
  const unit = String(state.units?.[unitId]?.meta?.name ?? unitId) || 'This unit';
  const headline = staged !== null ? 'Confirm your charge move first' : 'Finish the charge move first';
  const hint = staged !== null
    ? `${unit} has a charge move staged but not committed — on the board it already looks done, but nothing is locked in until you confirm it. Ending the Charge phase now would throw the charge away.`
    : `${unit} passed its charge roll but no model has been moved yet. Drag its models into engagement range, or click 'Snap to Contact', then confirm. Ending the Charge phase now would throw the charge away.`;
  const req = ask('ChargeConfirmFirstDialog', headline, hint, [{ id: 'yes', label: 'Confirm Charge Moves', tone: 'primary', action: staged ?? CANCEL, disabled: staged === null }], player);
  return { ...req, key: `${req.key}:${unitId}` };
}

/** EndFightConfirmationDialog.gd: the selecting player's p.74 pass. */
function fightPass(state: State, ctx: EngineContext, end: Action): DecisionRequest {
  const st = fightEndStatus(ctx, state) as Dict;
  const owed = (st.owed_units ?? []) as Dict[];
  const lines = [
    'UNABLE TO FIGHT',
    `${owed.length} unit(s) are eligible to fight but more than 5" from every enemy unit. Pass the selection to your opponent? If both players pass, or your opponent has no units left to fight, the Fight step ends and these units do not fight.`,
  ];
  if (owed.length) lines.push('Units unable to fight:', ...owed.map((u) => `  P${Number(u.player)} - ${String(u.unit_name)} (${String(u.subphase)})`));
  return ask('EndFightConfirmationDialog', 'Pass?', lines.join('\n'), [yes('Pass', end)], Number(end.player ?? st.selecting_player), 'Cancel');
}

export interface EndPhaseOptions {
  /** The host board's staged charge move (APPLY_CHARGE_MOVE), if models were dragged but not committed. */
  stagedChargeMove?: Action | null;
}

/**
 * The question to ask before sending `end` (the phase's END_* action), or null
 * to send it straight away. The host shows it with hud.prompt(); "yes" is `end`.
 */
export function endPhaseRequest(ctx: EngineContext, state: State, end: Action, opts: EndPhaseOptions = {}): DecisionRequest | null {
  const phase = Number(state.meta?.phase);
  const player = Number(end.player ?? state.meta?.active_player ?? 0);
  switch (phase) {
    case Phase.FORMATIONS:
    case Phase.ROLL_OFF:
    case Phase.FIRST_TURN_ROLLOFF:
      return null;
    case Phase.DEPLOYMENT:
      return deploymentSummary(state, end, player);
    case Phase.SHOOTING:
      return shootingSummary(ctx, state, end, player);
    case Phase.CHARGE: {
      const open = chargeMoveInProgress(state);
      if (open !== null) return chargeConfirmFirst(state, open, player, opts.stagedChargeMove ?? null);
      return plainConfirm(state, end, player);
    }
    case Phase.COMMAND: {
      const untested = getUntestedBattleShockUnits(state) as Dict[];
      if (untested.length > 0) {
        const body = [
          'WARNING',
          `${untested.length} unit(s) have not taken their Battle-shock test.\nRoll them one at a time, or let them auto-resolve into the game log.`,
          'Units with untaken Battle-shock tests:',
          ...untested.map((u) => `  P${Number(u.player)} - ${String(u.unit_name)} (Ld ${Number(u.leadership)})`),
          ...(mayStillSwap(ctx, state, player, true) ? ['To swap a secondary card for 1 CP (once per battle), roll the tests first: you are asked after the last one.'] : []),
        ].join('\n');
        // BattleShockConfirmationDialog.gd:84-96: "▶  Roll them now" steps into the roll call (CommandController
        // .start_battle_shock_sequence): here it closes the question and the phase's Battle-shock prompt shows (the HUD
        // raises it from the state). Second and not primary here: hosts and e2e drivers take the first / primary option as "end the phase".
        const roll: PromptOption = { id: 'roll', label: '▶  Roll them now', detail: 'Step through each test: the dice are rolled on screen.', tone: 'neutral', action: { type: BS_ROLL_NOW } };
        return ask('BattleShockConfirmationDialog', 'End Command Phase?', body, [yes('Auto-resolve & end', end), roll], player, 'Back');
      }
      return commandConfirm(ctx, state, end, player);
    }
    case Phase.FIGHT: {
      if (fightStep(state) !== 'FIGHT') return null; // "Finish Pile Ins / Consolidations": nothing forfeited
      if (end.pass === true) return fightPass(state, ctx, end);
      const st = fightEndStatus(ctx, state) as Dict;
      if (st.step_over === false) return null; // units still to select: the phase handler refuses END_FIGHT anyway
      return plainConfirm(state, end, player);
    }
    case Phase.SCORING: {
      if (state.meta?.game_ended === true) return null;
      if (getActiveMissions(state, player).length > 0) return null; // the score / hold dialog asks instead
      return plainConfirm(state, end, player);
    }
    default:
      return plainConfirm(state, end, player);
  }
}
