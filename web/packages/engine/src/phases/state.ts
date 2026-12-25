// state.phase_state: every piece of phase-local state that Godot keeps outside
// GameState.state (port-inventory §5.2, phases.md §3), as types plus a
// JSON-serialisable default per phase. Plan §2.3 rule 1: it lives in state,
// is written only through diffs (paths "phase_state.…") and is replaced on
// every phase transition. Types only: nothing writes it yet (Phase 2).
//
// Sources, in order of the §5.2 table:
//   * the member vars of the 13 Godot phase files -> generated, one section per
//     phase, SAME field names (scenarios assert them; phases.md §3)
//     (src/phases/state.generated.ts, scripts/gen-phase-state.ts);
//   * attack pause payloads (RulesEngine hit_context / wound_context / save_data);
//   * codex per-phase ledgers that Godot keeps in static script vars;
//   * StratagemManager's out-of-phase flags (never saved in Godot);
//   * rule state that leaked into UI controllers / overlays.
//
// Representation (plan §10.4, decided): px and int enums stay through Phase 3,
// so `phase` is the GameStateData.Phase int and positions are board-px
// Vec2. Int-keyed Godot dictionaries (player -> …) use the JSON keys "1"/"2".

import { Phase } from '../state/schema.ts';
import { PHASE_LOCAL_DEFAULTS } from './state.generated.ts';
import type { PhaseLocalSections } from './state.generated.ts';
import type { Dict, Vec2 } from './state-types.ts';

export * from './state.generated.ts';
export type { Dict, FightSequencerState, RngState, Vec2 } from './state-types.ts';

/** The phase_state section of each GameStateData.Phase (SCOUT_MOVES and MORALE remap to COMMAND). */
export const PHASE_SECTION: { readonly [phase: number]: keyof PhaseLocalSections } = {
  [Phase.FORMATIONS]: 'formations',
  [Phase.DEPLOYMENT]: 'deployment',
  [Phase.REDEPLOYMENT]: 'redeploy',
  [Phase.ROLL_OFF]: 'roll_off',
  [Phase.SCOUT]: 'scout',
  [Phase.COMMAND]: 'command',
  [Phase.MOVEMENT]: 'movement',
  [Phase.SHOOTING]: 'shooting',
  [Phase.CHARGE]: 'charge',
  [Phase.FIGHT]: 'fight',
  [Phase.SCORING]: 'scoring',
  [Phase.FIRST_TURN_ROLLOFF]: 'first_turn_roll_off',
};

/**
 * A paused attack sequence (RulesEngine staged resolution: resolve_shoot_hits
 * returns hit_context, resolve_shoot_wounds returns wound_context and
 * save_data, RulesEngine.gd:989-1048, 1146, 1243; melee 15672, 15900). Plain
 * JSON so a save mid-attack resumes. null when no attack is paused.
 */
export interface AttackPauseState {
  pending: null | {
    /** Which step resumes next. */
    stage: 'wounds' | 'saves' | 'melee_wounds' | 'melee_saves';
    hit_context?: Dict;
    wound_context?: Dict;
    save_data?: Dict[];
  };
}

/**
 * Codex ledgers Godot keeps in static script variables (per phase or per
 * activation, port-inventory §5.2 "Codex per-phase ledgers").
 */
export interface CodexPhaseLedgers {
  /** scripts/codex/custodes/CustodesDetachments.gd:152 static _magna_used */
  magna_used: Dict;
  /** scripts/codex/custodes/CustodesEnhancements.gd:1092 static _orb_hits */
  orb_hits: Dict;
  /** scripts/codex/space_marines/SMAbilitiesA.gd:867 static _machine_spirit_used */
  machine_spirit_used: Dict;
  /** scripts/codex/space_marines/SMDetachmentsA.gd:166 static _reroll_one_used */
  reroll_one_used: Dict;
  /** scripts/codex/space_marines/SMCodexACommand.gd:77 static _snare_settled: "<unit_id>:<model index>" -> last settled position */
  snare_settled: { [unitModel: string]: Vec2 };
  /** scripts/codex/space_marines/SMCodexACommand.gd:79 static _snare_action_type. (:78 _snare_state is an identity check on the live state: dropped.) */
  snare_action_type: string;
}

/** StratagemManager.gd:253-255: an out-of-phase action in progress (not saved by Godot). */
export interface StratagemPhaseFlags {
  _out_of_phase_action_active: boolean;
  _out_of_phase_player: number;
  _out_of_phase_unit_id: string;
}

/**
 * Rule state that lives in Godot UI scripts (port-inventory §5.2 "Leaked into
 * UI"). Each becomes an action payload or phase_state when its controller's
 * rules move into the engine (Phase 2/5); typed here so that move has a home.
 */
export interface LeakedUiState {
  /** scripts/ChargeController.gd:45 charge key -> pre-charge position */
  _model_origin_positions: { [chargeKey: string]: Vec2 };
  /** scripts/ChargeController.gd:54 charge key -> waypoints incl. origin */
  _model_charge_paths: { [chargeKey: string]: Vec2[] };
  /** scripts/FightController.gd:56 model_id -> true for models already in base contact */
  locked_base_contact_models: { [modelId: string]: true };
  /** scripts/FightController.gd:33 */
  consolidate_context_11e: Dict;
  /** scripts/ShootingController.gd:108 */
  _pending_auto_assigns: unknown[];
  /** scripts/MovementController.gd:56 (second source of truth beside move_data.pivot_cost_applied) */
  pivot_cost_paid: boolean;
  /** scripts/AllocationGroupOverlay.gd:56 group ids in the defender's chosen order */
  order: string[];
  /** scripts/AllocationGroupOverlay.gd:64 */
  _current_rolls: unknown[];
  /** scripts/AllocationGroupOverlay.gd:65 */
  _batch_seed: number;
}

/** state.phase_state. */
export type PhaseState = {
  /** GameStateData.Phase int this phase_state belongs to. */
  phase: number;
  /** BasePhase members: stratagem windows and event detection (every phase). */
  base: PhaseLocalSections['base'];
  attack: AttackPauseState;
  codex: CodexPhaseLedgers;
  stratagem: StratagemPhaseFlags;
  ui: LeakedUiState;
} & Partial<Omit<PhaseLocalSections, 'base'>>;

const EXTRA_DEFAULTS = {
  attack: { pending: null } as AttackPauseState,
  codex: { magna_used: {}, orb_hits: {}, machine_spirit_used: {}, reroll_one_used: {}, snare_settled: {}, snare_action_type: '' } as CodexPhaseLedgers,
  stratagem: { _out_of_phase_action_active: false, _out_of_phase_player: 0, _out_of_phase_unit_id: '' } as StratagemPhaseFlags,
  ui: {
    _model_origin_positions: {},
    _model_charge_paths: {},
    locked_base_contact_models: {},
    consolidate_context_11e: {},
    _pending_auto_assigns: [],
    pivot_cost_paid: false,
    order: [],
    _current_rolls: [],
    _batch_seed: -1,
  } as LeakedUiState,
};

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** The phase section a phase int uses (SCOUT_MOVES / MORALE -> COMMAND), or null. */
export function phaseSection(phase: number): keyof PhaseLocalSections | null {
  const p = phase === Phase.SCOUT_MOVES || phase === Phase.MORALE ? Phase.COMMAND : phase;
  return PHASE_SECTION[p] ?? null;
}

/** A fresh phase_state for entering `phase`: what a new Godot phase Node starts with. A deep copy. */
export function defaultPhaseState(phase: number): PhaseState {
  const out: PhaseState = {
    phase,
    base: clone(PHASE_LOCAL_DEFAULTS.base),
    attack: clone(EXTRA_DEFAULTS.attack),
    codex: clone(EXTRA_DEFAULTS.codex),
    stratagem: clone(EXTRA_DEFAULTS.stratagem),
    ui: clone(EXTRA_DEFAULTS.ui),
  };
  const section = phaseSection(phase);
  if (section !== null && section !== 'base') (out as Record<string, unknown>)[section] = clone(PHASE_LOCAL_DEFAULTS[section]);
  return out;
}
