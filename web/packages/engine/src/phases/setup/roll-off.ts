// phases/RollOffPhase.gd (deployment roll-off + the winner's deploy-order
// choice) and phases/FirstTurnRollOffPhase.gd (first-turn roll-off +
// confirmation). Node members live in phase_state.roll_off /
// phase_state.first_turn_roll_off (same field names).
//
// RNG: Godot builds `_rng = RulesEngine.make_rng()` in _init, i.e. when
// PhaseManager instantiates the phase during the transition. In test-seed mode
// that ticks the shared counter at phase entry (port-inventory §6 N1); the
// generator then persists across the phase's actions (§6 N6), so its PCG32
// state is stored in phase_state.<section>._rng and saved back after each draw.
// An action with payload.rng_seed >= 0 uses RNGService.new(seed) instead
// (no counter tick, _rng untouched).

import type { Change } from '../../core/diff.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { GodotRng } from '../../rng/pcg32.ts';
import { Phase } from '../../state/schema.ts';
import { FIRST_TURN_ROLL_OFF_DEFAULT, ROLL_OFF_DEFAULT } from '../state.generated.ts';
import type { FirstTurnRollOffLocal, RollOffLocal } from '../state.generated.ts';
import { clone, loadRng, local, payloadRngSeed, saveRng, setLocal, setupPhaseHandler } from '../base.ts';
import type { Dict } from '../base.ts';

const ROLL_OFF = 'roll_off';
const FIRST_TURN = 'first_turn_roll_off';

/** `RulesEngine.make_rng()` in the phase's _init, stored. */
function initRng(ctx: EngineContext, tx: Tx, section: string): void {
  tx.apply('phase_enter', [setLocal(section, '_rng', saveRng(ctx.seeds.make()))]);
}

/**
 * The two dice of a roll-off: `dice_roll` overrides per die, else
 * rng_inst.rng.randi_range(1, 6) (rng_inst: RNGService(payload seed) or the
 * phase's persistent _rng). Returns the rolls and the _rng write, if any.
 */
function rollTwo(state: State, action: Action, section: string): { p1: number; p2: number; rngWrite: Change[] } {
  const seed = payloadRngSeed(action);
  const persistent = seed < 0;
  const saved = local<Dict>(state, section)._rng;
  if (persistent && (saved === null || saved === undefined)) throw new Error(`${section}: no persistent _rng in phase_state (phase not entered through the engine)`);
  const rng = persistent ? loadRng(saved) : new GodotRng(seed);
  let p1: number;
  let p2: number;
  if (Object.prototype.hasOwnProperty.call(action, 'dice_roll')) {
    const rolls = (action.dice_roll ?? []) as unknown[];
    p1 = rolls.length > 0 ? Math.trunc(Number(rolls[0])) : rng.randiRange(1, 6);
    p2 = rolls.length > 1 ? Math.trunc(Number(rolls[1])) : rng.randiRange(1, 6);
  } else {
    p1 = rng.randiRange(1, 6);
    p2 = rng.randiRange(1, 6);
  }
  return { p1, p2, rngWrite: persistent ? [setLocal(section, '_rng', saveRng(rng))] : [] };
}

// ── RollOffPhase ─────────────────────────────────────────────────────────

const ROLL_OFF_ACTIONS = ['ROLL_OFF_DEPLOYMENT', 'CHOOSE_DEPLOYMENT'] as const;

function rollOffValidate(_ctx: EngineContext, state: State, action: Action): Validation {
  const l = local<RollOffLocal>(state, ROLL_OFF);
  const errors: string[] = [];
  switch (String(action.type ?? '')) {
    case 'ROLL_OFF_DEPLOYMENT':
      if (l._roll_complete) errors.push('Deployment roll-off has already been completed');
      break;
    case 'CHOOSE_DEPLOYMENT': {
      if (!l._roll_complete) errors.push('Roll-off has not been completed yet');
      if (l._choice_made) errors.push('Deployment choice has already been made');
      const choosing = Object.prototype.hasOwnProperty.call(action, 'player') ? Number(action.player) : -1;
      if (l._roll_off_winner > 0 && choosing !== -1 && choosing !== l._roll_off_winner) errors.push(`Only Player ${l._roll_off_winner} (roll-off winner) may choose the deployment order`);
      const choice = action.choice ?? '';
      if (choice !== 'first' && choice !== 'second') errors.push("Invalid choice: must be 'first' (deploy first) or 'second' (deploy second)");
      break;
    }
    default:
      errors.push(`Unknown action type for Roll-Off phase: ${String(action.type ?? '')}`);
  }
  return { valid: errors.length === 0, errors };
}

function rollOffProcess(_ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  if (action.type === 'ROLL_OFF_DEPLOYMENT') {
    const { p1, p2, rngWrite } = rollTwo(state, action, ROLL_OFF);
    if (p1 === p2) {
      tx.apply('phase_local', [...rngWrite, setLocal(ROLL_OFF, '_player1_roll', 0), setLocal(ROLL_OFF, '_player2_roll', 0), setLocal(ROLL_OFF, '_roll_complete', false)]);
      tx.emit({ type: 'phase_signal', name: 'roll_off_result', data: { p1_roll: p1, p2_roll: p2, winner: 0, tied: true } });
      return {
        success: true,
        player1_roll: p1,
        player2_roll: p2,
        tied: true,
        message: `Roll-off tied at ${p1}! Re-roll required.`,
        log_text: `Deployment roll-off: Player 1 = ${p1}, Player 2 = ${p2} — TIED, re-roll!`,
      };
    }
    const winner = p1 > p2 ? 1 : 2;
    tx.apply('phase_local', [
      ...rngWrite,
      setLocal(ROLL_OFF, '_player1_roll', p1),
      setLocal(ROLL_OFF, '_player2_roll', p2),
      setLocal(ROLL_OFF, '_roll_off_winner', winner),
      setLocal(ROLL_OFF, '_roll_complete', true),
    ]);
    tx.emit({ type: 'phase_signal', name: 'roll_off_result', data: { p1_roll: p1, p2_roll: p2, winner, tied: false } });
    return {
      success: true,
      changes: [
        { op: 'set', path: 'meta.roll_off_player1_roll', value: p1 },
        { op: 'set', path: 'meta.roll_off_player2_roll', value: p2 },
        { op: 'set', path: 'meta.roll_off_winner', value: winner },
      ],
      player1_roll: p1,
      player2_roll: p2,
      winner,
      tied: false,
      message: `Player ${winner} wins the roll-off (${p1} vs ${p2}) and chooses who deploys first!`,
      log_text: `Deployment roll-off: Player 1 = ${p1}, Player 2 = ${p2} — Player ${winner} wins!`,
    };
  }
  if (action.type === 'CHOOSE_DEPLOYMENT') {
    const l = local<RollOffLocal>(state, ROLL_OFF);
    const choice = String(action.choice ?? 'first');
    const defender = choice === 'first' ? l._roll_off_winner : 3 - l._roll_off_winner;
    const attacker = 3 - defender;
    tx.apply('phase_local', [setLocal(ROLL_OFF, '_defender', defender), setLocal(ROLL_OFF, '_choice_made', true)]);
    return {
      success: true,
      changes: [
        { op: 'set', path: 'meta.roll_off_choice', value: choice },
        { op: 'set', path: 'meta.attacker', value: attacker },
        { op: 'set', path: 'meta.defender', value: defender },
        { op: 'set', path: 'meta.active_player', value: defender },
      ],
      defender,
      attacker,
      choice,
      message: `Player ${defender} (Defender) will deploy first.`,
      log_text: `Player ${l._roll_off_winner} chose to deploy ${choice} — Player ${defender} deploys first`,
    };
  }
  return { success: false, error: 'Unknown action type' };
}

export const rollOffPhase = setupPhaseHandler({
  phase: Phase.ROLL_OFF,
  section: ROLL_OFF,
  // RollOffPhase sets phase_type in _on_phase_enter, so BasePhase.enter_phase's
  // codex calls see the default phase_type 0 (FORMATIONS). Copied as is.
  basePhaseType: Phase.FORMATIONS,
  defaults: () => clone(ROLL_OFF_DEFAULT),
  actionTypes: ROLL_OFF_ACTIONS,
  onEnter(ctx, _state, tx) {
    initRng(ctx, tx, ROLL_OFF);
  },
  validate: rollOffValidate,
  process: rollOffProcess,
  shouldComplete: (_ctx, state) => {
    const l = local<RollOffLocal>(state, ROLL_OFF);
    return Boolean(l._roll_complete && l._choice_made);
  },
  availableActions: (_ctx, state) => rollOffAvailableActions(state),
});

/** RollOffPhase.get_available_actions. */
export function rollOffAvailableActions(state: State): Dict[] {
  const l = local<RollOffLocal>(state, ROLL_OFF);
  const player = Number(state.meta?.active_player);
  if (!l._roll_complete) return [{ type: 'ROLL_OFF_DEPLOYMENT', description: 'Roll off to determine who deploys first', player }];
  if (!l._choice_made) {
    const w = l._roll_off_winner;
    return [
      { type: 'CHOOSE_DEPLOYMENT', choice: 'first', description: `Player ${w} chooses to DEPLOY FIRST (Defender)`, player: w },
      { type: 'CHOOSE_DEPLOYMENT', choice: 'second', description: `Player ${w} chooses to DEPLOY SECOND (Attacker)`, player: w },
    ];
  }
  return [];
}

// ── FirstTurnRollOffPhase ────────────────────────────────────────────────

const FIRST_TURN_ACTIONS = ['ROLL_OFF_FIRST_TURN', 'CONFIRM_FIRST_TURN'] as const;

function firstTurnValidate(_ctx: EngineContext, state: State, action: Action): Validation {
  const l = local<FirstTurnRollOffLocal>(state, FIRST_TURN);
  const errors: string[] = [];
  switch (String(action.type ?? '')) {
    case 'ROLL_OFF_FIRST_TURN':
      if (l._roll_complete) errors.push('First-turn roll-off has already been completed');
      break;
    case 'CONFIRM_FIRST_TURN':
      if (!l._roll_complete) errors.push('First-turn roll-off has not been completed yet');
      if (l._confirmed) errors.push('First turn has already been confirmed');
      break;
    default:
      errors.push(`Unknown action type for First-Turn Roll-Off phase: ${String(action.type ?? '')}`);
  }
  return { valid: errors.length === 0, errors };
}

function firstTurnProcess(_ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  if (action.type === 'ROLL_OFF_FIRST_TURN') {
    const { p1, p2, rngWrite } = rollTwo(state, action, FIRST_TURN);
    if (p1 === p2) {
      tx.apply('phase_local', [...rngWrite, setLocal(FIRST_TURN, '_player1_roll', 0), setLocal(FIRST_TURN, '_player2_roll', 0), setLocal(FIRST_TURN, '_roll_complete', false)]);
      tx.emit({ type: 'phase_signal', name: 'roll_off_result', data: { p1_roll: p1, p2_roll: p2, winner: 0, tied: true } });
      return {
        success: true,
        player1_roll: p1,
        player2_roll: p2,
        tied: true,
        message: `Roll-off tied at ${p1}! Re-roll required.`,
        log_text: `First-turn roll-off: Player 1 = ${p1}, Player 2 = ${p2} — TIED, re-roll!`,
      };
    }
    const ftp = p1 > p2 ? 1 : 2;
    tx.apply('phase_local', [
      ...rngWrite,
      setLocal(FIRST_TURN, '_player1_roll', p1),
      setLocal(FIRST_TURN, '_player2_roll', p2),
      setLocal(FIRST_TURN, '_first_turn_player', ftp),
      setLocal(FIRST_TURN, '_roll_complete', true),
    ]);
    tx.emit({ type: 'phase_signal', name: 'roll_off_result', data: { p1_roll: p1, p2_roll: p2, winner: ftp, tied: false } });
    return {
      success: true,
      changes: [
        { op: 'set', path: 'meta.first_turn_roll_player1', value: p1 },
        { op: 'set', path: 'meta.first_turn_roll_player2', value: p2 },
        { op: 'set', path: 'meta.first_turn_player', value: ftp },
        { op: 'set', path: 'meta.active_player', value: ftp },
      ],
      player1_roll: p1,
      player2_roll: p2,
      winner: ftp,
      first_turn_player: ftp,
      tied: false,
      message: `Player ${ftp} takes the first turn!`,
      log_text: `First-turn roll-off: Player 1 = ${p1}, Player 2 = ${p2} — Player ${ftp} takes the first turn!`,
    };
  }
  if (action.type === 'CONFIRM_FIRST_TURN') {
    const ftp = local<FirstTurnRollOffLocal>(state, FIRST_TURN)._first_turn_player;
    tx.apply('phase_local', [setLocal(FIRST_TURN, '_confirmed', true)]);
    return {
      success: true,
      first_turn_player: ftp,
      message: `Battle begins — Player ${ftp} takes the first turn.`,
      log_text: `First turn confirmed — Player ${ftp} goes first`,
    };
  }
  return { success: false, error: 'Unknown action type' };
}

export const firstTurnRollOffPhase = setupPhaseHandler({
  phase: Phase.FIRST_TURN_ROLLOFF,
  section: FIRST_TURN,
  basePhaseType: Phase.FORMATIONS, // same quirk as RollOffPhase
  defaults: () => clone(FIRST_TURN_ROLL_OFF_DEFAULT),
  actionTypes: FIRST_TURN_ACTIONS,
  onEnter(ctx, _state, tx) {
    initRng(ctx, tx, FIRST_TURN);
  },
  validate: firstTurnValidate,
  process: firstTurnProcess,
  shouldComplete: (_ctx, state) => {
    const l = local<FirstTurnRollOffLocal>(state, FIRST_TURN);
    return Boolean(l._roll_complete && l._confirmed);
  },
  availableActions: (_ctx, state) => firstTurnAvailableActions(state),
});

/** FirstTurnRollOffPhase.get_available_actions. */
export function firstTurnAvailableActions(state: State): Dict[] {
  const l = local<FirstTurnRollOffLocal>(state, FIRST_TURN);
  const player = Number(state.meta?.active_player);
  if (!l._roll_complete) return [{ type: 'ROLL_OFF_FIRST_TURN', description: 'Roll off to determine who takes the first turn', player }];
  if (!l._confirmed) return [{ type: 'CONFIRM_FIRST_TURN', description: `Begin the battle — Player ${l._first_turn_player} takes the first turn`, player }];
  return [];
}
