// phases/CommandPhase.gd as a PhaseHandler (checklist 2.11): entry
// (entry.ts), the Battle-shock step (battle-shock.ts), the secondary-mission
// actions, stratagem use, END_COMMAND, wrapped with the stratagem-window
// framework (withStratagemWindows: battle_shock_step_start /
// command_phase_main / the codex Command windows, and the unit_battle_shocked
// event windows END_COMMAND's auto-resolved tests raise).
//
// Godot behaviour kept as is:
//   * END_COMMAND emits phase_completed inside process_action: the transition
//     runs before its result changes are applied, and the action is never
//     recorded (no phase_log entry, no hash point);
//   * the Battle-shock step's window opens once, at the first
//     BEGIN_BATTLE_SHOCK_STEP / BATTLE_SHOCK_TEST / END_COMMAND, and the action
//     that started the step is held (phase_state.command._bss_deferred_action)
//     until the window closes (resume `_resume_after_battle_shock_step_window`);
//   * window diffs consumed by the phase ride its result (re-applied, as Godot).
// Codex actions: Waaagh! / Waaagh! Banner call Z1's src/codex/orks/phases/command.ts;
// Loot, Taktiks, Da Kaptin (10e), Psychic Veil, Unleash the Lions
// (CommandPhase.gd:1707-1888, 2658-2775) stop with UnportedRuleError naming their owner. The Space
// Marines doctrine / Howling Onslaught actions call their codex hooks.

import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { addActionToPhaseLog } from '../../core/history.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, PhaseHandler, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { Phase } from '../../state/schema.ts';
import { onPhaseEnd as strategemsOnPhaseEnd } from '../../stratagems/effects.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { registry as stratagemRegistry } from '../../stratagems/registry.ts';
import { applyStickyObjectives } from '../../missions/secured.ts';
import { countDestroyedUnitsThisRound } from '../../missions/kills.ts';
import { arrOf, dictOf, gdIntOf, get, gdStr, isDict } from '../../missions/util.ts';
import { withStratagemWindows } from '../../engine/windows/handler.ts';
import { godotDefect } from '../../engine/defects.ts';
import { base, getPendingStratagemWindowDecider, setBase, windowCtx } from '../../engine/windows/state.ts';
import type { WindowCtx, WindowEntry, WindowPhaseSpec } from '../../engine/windows/state.ts';
import { consumeWindowDiffs, openStratagemWindows } from '../../engine/windows/queue.ts';
import { windowEventsDetect } from '../../engine/windows/events.ts';
import { baseEnter, baseExit, baseValidate, createResult, currentPlayer, localPath } from '../base.ts';
import { handleUseUnleashTheLions, validateUnleashTheLions } from '../../codex/custodes/stratagems/phases/command.ts';
import { unported } from '../unported.ts';
import { orkCommandPhase } from '../../codex/orks/index.ts';
import {
  applyInsaneBravery,
  handleBattleShockTest,
  handleDeclineCommandReroll,
  handleUseCommandReroll,
  logPhase,
  validateBattleShockTest,
} from './battle-shock.ts';
import { commandOnEnter } from './entry.ts';
import { commandAvailableActions } from './actions.ts';
import { secondarySwapped, secondarySwapRefusal } from './swap.ts';
import { freshSection, L, SECTION, setL } from './local.ts';
import { commandMissionsOf } from './missions-port.ts';
import { withInteractionResponses } from './interactions.ts';
import { battleRoundOf, unitOf } from './queries.ts';

type Dict = { [key: string]: any };

/** Action types CommandPhase.validate_action knows (CommandPhase.gd:759-842). */
export const COMMAND_ACTIONS: readonly string[] = [
  'END_COMMAND',
  'BEGIN_BATTLE_SHOCK_STEP',
  'END_SCORING',
  'END_TURN',
  'BATTLE_SHOCK_TEST',
  'USE_STRATAGEM',
  'USE_COMMAND_REROLL',
  'DECLINE_COMMAND_REROLL',
  'USE_NEW_ORDERS',
  'REPLACE_SECONDARY_MISSION',
  'CALL_WAAAGH',
  'PLANT_WAAAGH_BANNER',
  'SELECT_COMBAT_DOCTRINE',
  'SKIP_COMBAT_DOCTRINE',
  'USE_HOWLING_ONSLAUGHT',
  'SELECT_LOOT_OBJECTIVE',
  'ISSUE_TAKTIK',
  'USE_DA_KAPTIN',
  'USE_PSYCHIC_VEIL',
  'USE_UNLEASH_THE_LIONS',
  'RESOLVE_MARKED_FOR_DEATH',
  'RESOLVE_TEMPTING_TARGET',
  'RESOLVE_BEACON_UNIT',
  'RESOLVE_GUARDS',
  'DISMISS_GUARDS',
  'RESOLVE_CONDEMN',
  'DISMISS_CONDEMN',
  'RESOLVE_RELIC_SETUP',
  'DISMISS_RELIC_SETUP',
];

/** Codex-only Command actions and their Phase 3 owners (session brief ownership). */
const CODEX_ACTIONS: { readonly [type: string]: string } = {
  SELECT_LOOT_OBJECTIVE: '3 Codex: Orks (Z1) FactionAbilityManager Here Be Loot (10e)',
  ISSUE_TAKTIK: '3 Codex: Orks (Z1) FactionAbilityManager Taktiks (10e)',
  USE_DA_KAPTIN: '3 Codex: Orks (Z1) FactionAbilityManager Da Kaptin (10e)',
  USE_PSYCHIC_VEIL: '3 UnitAbilityManager Psychic Veil (Inquisitor Draxus)',
};

const SPEC: WindowPhaseSpec = {
  phaseType: Phase.COMMAND,
  resume: {
    _resume_after_battle_shock_step_window: (w) => resumeAfterBattleShockStepWindow(w),
    _resume_end_command_after_event_windows: (w) => finishEndCommand(w, [], []),
  },
};

const wctx = (ctx: EngineContext, state: State, tx: Tx): WindowCtx => windowCtx(ctx, state, tx, SPEC);

// ── the Battle-shock step's window ─────────────────────────────────────

interface StepStart {
  paused: boolean;
  result?: ProcessResult;
  diffs: Change[];
}

/** CommandPhase._start_battle_shock_step(deferred). */
function startBattleShockStep(w: WindowCtx, deferred: Dict): StepStart {
  const { ctx, state, tx } = w;
  if (L(state)._bss_window_opened) return { paused: false, diffs: [] };
  setL(tx, '_bss_window_opened', true);
  const player = currentPlayer(state);
  const queued = L(state)._units_needing_test.filter((u) => !L(state)._units_tested.includes(u));
  const bssCtx: Dict = { phase: 'command', units_needing_test: queued };
  setL(tx, '_bss_deferred_action', structuredClone(deferred));
  const env = { ctx, state, tx };
  const entries: WindowEntry[] = [{ player, window_id: 'command_phase_main', ctx: { phase: 'command' } }];
  entries.push(...(ctx.codex.concat('opponent_command_window_entries', env, player) as WindowEntry[]));
  // OrkArmyRules11e.war_cry_available refreshes FactionAbilityManager's ability cache in place (detect_faction_abilities): it writes through env.tx.
  entries.push(...(ctx.codex.concat('war_cry_window_entries', { ...env, tx }, player) as WindowEntry[]));
  entries.push({ player, window_id: 'battle_shock_step_start', ctx: bssCtx });
  if (openStratagemWindows(w, entries, '_resume_after_battle_shock_step_window', bssCtx)) {
    ctx.logger.info(`CommandPhase: Battle-shock step starts — waiting for Player ${player}'s battle_shock_step_start stratagem decision (then ${gdStr(deferred.type ?? 'the roll call')})`);
    const paused = createResult(true, consumeWindowDiffs(w));
    paused.message = `Battle-shock step: waiting for Player ${player}'s stratagem decision`;
    return { paused: true, result: paused, diffs: [] };
  }
  setL(tx, '_bss_deferred_action', {});
  return { paused: false, diffs: consumeWindowDiffs(w) };
}

/** CommandPhase._resume_after_battle_shock_step_window: run the action that started the step. */
function resumeAfterBattleShockStepWindow(w: WindowCtx): ProcessResult {
  const deferred = structuredClone(L(w.state)._bss_deferred_action) as Dict;
  setL(w.tx, '_bss_deferred_action', {});
  switch (gdStr(deferred.type ?? '')) {
    case 'END_COMMAND':
      return handleEndCommand(w);
    case 'BATTLE_SHOCK_TEST': {
      const errs = validateBattleShockTest(w.state, deferred as Action);
      if (errs.length > 0) {
        w.ctx.logger.info(`CommandPhase: deferred BATTLE_SHOCK_TEST no longer valid after the window — ${JSON.stringify(errs)}`);
        return createResult(true, []);
      }
      return handleBattleShockTest(w.ctx, w.state, w.tx, deferred as Action);
    }
    case 'REPLACE_SECONDARY_MISSION': {
      const errs = validateReplaceSecondaryMission(w.ctx, w.state, deferred as Action);
      if (errs.length > 0) {
        w.ctx.logger.info(`CommandPhase: deferred REPLACE_SECONDARY_MISSION no longer valid after the window — ${JSON.stringify(errs)}`);
        return createResult(true, []);
      }
      return handleReplaceSecondaryMission(w.ctx, w.state, w.tx, deferred as Action);
    }
    default:
      return createResult(true, []);
  }
}

/** CommandPhase._prepend_changes. */
function prependChanges(result: ProcessResult, diffs: Change[]): ProcessResult {
  if (diffs.length === 0) return result;
  result.changes = [...diffs, ...((result.changes ?? []) as Change[])];
  return result;
}

// ── END_COMMAND ─────────────────────────────────────────────────────────

/** CommandPhase._handle_end_command: auto-resolve the remaining tests, their unit_battle_shocked windows, then finish. */
function handleEndCommand(w: WindowCtx): ProcessResult {
  const { ctx, state, tx } = w;
  const autoResolved: Dict[] = [];
  const autoChanges: Change[] = [];
  for (const unitId of [...L(state)._units_needing_test]) {
    if (L(state)._units_tested.includes(unitId)) continue;
    const r = handleBattleShockTest(ctx, state, tx, { type: 'BATTLE_SHOCK_TEST', unit_id: unitId, auto_resolve: true });
    autoResolved.push(r);
    autoChanges.push(...((r.changes ?? []) as Change[]));
  }
  if (autoResolved.length > 0) ctx.logger.info(`CommandPhase: Auto-resolved ${autoResolved.length} remaining battle-shock test(s)`);
  if (autoChanges.length > 0) {
    tx.apply('mid_action', autoChanges);
    windowEventsDetect(w);
    const deferred = base(state)._ev_deferred as WindowEntry[];
    if (deferred.length > 0) {
      const entries = structuredClone(deferred);
      setBase(w, '_ev_deferred', []);
      if (openStratagemWindows(w, entries, '_resume_end_command_after_event_windows')) {
        ctx.logger.info(`CommandPhase: END_COMMAND waits for ${entries.length} event window(s) raised by the auto-resolved battle-shock tests`);
        const waiting = createResult(true, [...autoChanges, ...consumeWindowDiffs(w)]);
        waiting.message = `Battle-shock tests resolved — waiting for Player ${getPendingStratagemWindowDecider(state)}'s stratagem decision before the Command phase ends`;
        waiting.auto_resolved_tests = autoResolved;
        return waiting;
      }
      autoChanges.push(...consumeWindowDiffs(w));
    }
  }
  return finishEndCommand(w, autoChanges, autoResolved);
}

/** CommandPhase._auto_resolve_pending_interaction(player, mission). */
function autoResolvePendingInteraction(ctx: EngineContext, state: State, tx: Tx, player: number, mission: Dict): void {
  const missions = commandMissionsOf(ctx);
  const missionId = gdStr(get(mission, 'id', ''));
  if (missionId === 'marked_for_death') {
    const data = missions.get_mission_by_id(ctx, 'marked_for_death');
    const requiredAlpha = gdIntOf(get(dictOf(get(dictOf(get(data, 'when_drawn', {})), 'details', {})), 'alpha_targets', 2));
    const opp = missions._get_opponent_units_on_battlefield(ctx, state, player);
    const alphaCount = Math.min(requiredAlpha, Math.max(0, opp.length - 1));
    const alpha = opp.slice(0, alphaCount);
    const gamma = opp.length > alphaCount ? gdStr(opp[alphaCount]) : '';
    missions.resolve_marked_for_death(ctx, state, tx, player, alpha, gamma);
    ctx.logger.info(`CommandPhase: Auto-resolved Marked for Death — Alpha: ${JSON.stringify(alpha)}, Gamma: ${gamma}`);
    return;
  }
  if (missionId === 'a_tempting_target') {
    for (const obj of arrOf(get(dictOf(get(state, 'board', {})), 'objectives', []))) {
      if (gdStr(get(obj, 'zone', '')) === 'no_mans_land') {
        missions.resolve_tempting_target(ctx, state, tx, player, gdStr(get(obj, 'id', '')));
        ctx.logger.info(`CommandPhase: Auto-resolved A Tempting Target — Objective: ${gdStr(get(obj, 'id', ''))}`);
        return;
      }
    }
    ctx.logger.info('CommandPhase: WARNING — Could not auto-resolve A Tempting Target, no NML objectives found');
    return;
  }
  ctx.logger.info(`CommandPhase: WARNING — Unknown pending interaction type for mission ${missionId}`);
}

/** CommandPhase._finish_end_command: end-of-Command rules, primary scoring, then phase_completed (nested). */
function finishEndCommand(w: WindowCtx, autoChanges: Change[], autoResolved: Dict[]): ProcessResult {
  const { ctx, state, tx } = w;
  const missions = commandMissionsOf(ctx);
  const player = currentPlayer(state);
  // WP-M2a Redoubtable Machine Spirit (codex): diffs ride the result.
  autoChanges.push(...(ctx.codex.concat('on_command_phase_end', { ctx, state, tx }, player) as Change[]));

  for (const p of [1, 2]) {
    for (const mission of [...missions.get_active_missions(ctx, state, p)]) {
      if (get(mission, 'pending_interaction', false)) {
        ctx.logger.info(`CommandPhase: WARNING — Player ${p} has pending interaction for ${gdStr(get(mission, 'name', ''))}, auto-resolving`);
        autoResolvePendingInteraction(ctx, state, tx, p, mission);
      }
    }
  }
  if (Object.keys(missions.get_pending_condemn_choice_11e(ctx, state, player)).length > 0) {
    missions.dismiss_condemn_prompt_11e(ctx, state, tx, player);
    ctx.logger.info('CommandPhase: Condemn prompt unresolved at END_COMMAND — keeping auto picks');
  }
  if (Object.keys(missions.get_pending_relic_setup_11e(ctx, state, player, tx)).length > 0) {
    missions.dismiss_relic_setup_11e(ctx, state, tx, player);
    ctx.logger.info('CommandPhase: relic-marker setup unresolved at END_COMMAND — keeping auto picks');
  }
  tx.apply('mid_action', applyStickyObjectives(state, ctx, player));
  ctx.logger.info(`CommandPhase: Player ${player} ending command phase`);
  tx.apply('mid_action', countDestroyedUnitsThisRound(state));
  missions.score_primary_objectives(ctx, state, tx);

  completePhase(ctx, state, tx); // emit_signal("phase_completed") inside process_action
  return { success: true, changes: autoChanges, message: 'Command phase ended, objectives scored', auto_resolved_tests: autoResolved };
}

// ── stratagems, secondary missions ──────────────────────────────────────

/** CommandPhase._validate_use_stratagem. */
function validateUseStratagem(ctx: EngineContext, state: State, action: Action): string[] {
  const errors: string[] = [];
  const sid = gdStr(action.stratagem_id ?? '');
  const tid = gdStr(action.target_unit_id ?? '');
  if (sid === '') return ['Missing stratagem_id'];
  const player = currentPlayer(state);
  const v = canUseStratagem(ctx, state, player, sid, tid);
  if (!v.can_use) errors.push(v.reason);
  if (sid === 'insane_bravery') {
    if (tid === '') errors.push('Insane Bravery requires a target unit');
    else if (!L(state)._units_needing_test.includes(tid)) errors.push(`Unit ${tid} does not need a battle-shock test`);
    else if (L(state)._units_tested.includes(tid)) errors.push(`Unit ${tid} has already taken a battle-shock test this phase`);
  }
  const def = dictOf(get(stratagemRegistry(ctx, state).stratagems, sid, {}));
  if (gdStr(get(def, 'name', '')).toUpperCase() === 'GRAB AND BASH') unported('3 Codex: Orks (Z2) stratagems', 'CommandPhase._validate_use_stratagem GRAB AND BASH');
  return errors;
}

/** CommandPhase._handle_use_stratagem. */
function handleUseStratagem(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const sid = gdStr(action.stratagem_id ?? '');
  const tid = gdStr(action.target_unit_id ?? '');
  const player = currentPlayer(state);
  const context = isDict(action.context) ? (action.context as Dict) : {};
  const result = useStratagem(ctx, state, tx, player, sid, tid, context);
  if (!result.success) return result as ProcessResult;
  // use_stratagem applied its diffs; Godot's result has no `changes` key either.
  const out = { ...result } as ProcessResult;
  if (sid === 'insane_bravery') return applyInsaneBravery(ctx, state, tx, tid, out);
  ctx.logger.info(`CommandPhase: Stratagem ${sid} used but no phase-specific handler`);
  return out;
}

/** The mission-index / deck checks shared by New Orders and the replacement; null when the deck is not set up. */
function missionIndexErrors(ctx: EngineContext, state: State, player: number, action: Action): string[] | null {
  const missions = commandMissionsOf(ctx);
  if (!missions.is_initialized(ctx, state, player)) return null;
  const errors: string[] = [];
  const idx = gdIntOf(action.mission_index ?? -1);
  const active = missions.get_active_missions(ctx, state, player);
  if (idx < 0 || idx >= active.length) errors.push(`Invalid mission index: ${idx} (have ${active.length} active missions)`);
  if (missions.get_deck_size(ctx, state, player) === 0) errors.push('Deck is empty — cannot draw a replacement');
  return errors;
}

/** CommandPhase._validate_use_new_orders. */
function validateUseNewOrders(ctx: EngineContext, state: State, action: Action): string[] {
  const player = currentPlayer(state);
  const errors = missionIndexErrors(ctx, state, player, action);
  if (errors === null) return [`Secondary missions not initialized for player ${player}`];
  const v = canUseStratagem(ctx, state, player, 'new_orders');
  if (!v.can_use) errors.push(v.reason || 'Cannot use New Orders');
  return errors;
}

/** CommandPhase._handle_use_new_orders. */
function handleUseNewOrders(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const player = currentPlayer(state);
  const idx = gdIntOf(action.mission_index ?? -1);
  const strat = useStratagem(ctx, state, tx, player, 'new_orders');
  if (!strat.success) return { success: false, error: gdStr(strat.error ?? 'Failed to use New Orders stratagem') };
  const result = withInteractionResponses(ctx, state, tx, player, () => commandMissionsOf(ctx).use_new_orders(ctx, state, tx, player, idx));
  if (get(result, 'success', false)) {
    logPhase(ctx, state, `Player ${player} used NEW ORDERS (1 CP): discarded ${gdStr(get(result, 'discarded', '?'))}, drew ${gdStr(get(result, 'drawn', '?'))}`);
    addActionToPhaseLog(state, tx, { type: 'USE_NEW_ORDERS', player, discarded: get(result, 'discarded', ''), drawn: get(result, 'drawn', ''), turn: battleRoundOf(state) });
  }
  return result as ProcessResult;
}

/** CommandPhase._validate_replace_secondary_mission. */
function validateReplaceSecondaryMission(ctx: EngineContext, state: State, action: Action): string[] {
  const player = currentPlayer(state);
  // GODOT DEFECT SECONDARY-SWAP: any time, in every Command phase. Fixed: "(Once per battle) At the end of your Command phase"
  if (!godotDefect(ctx, 'SECONDARY-SWAP')) {
    const refusal = secondarySwapRefusal(ctx, state, player);
    if (refusal !== '') return [refusal];
  }
  const errors = missionIndexErrors(ctx, state, player, action);
  if (errors === null) return ['Secondary missions not initialized'];
  const cp = get(dictOf(get(dictOf(get(state, 'players', {})), String(player), {})), 'cp', 0);
  if (Number(cp) < 1) errors.push(`Not enough CP (need 1, have ${gdStr(cp)})`);
  return errors;
}

/** CommandPhase._handle_replace_secondary_mission: 1 CP, the card back into the deck, a new draw. */
function handleReplaceSecondaryMission(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const player = currentPlayer(state);
  const idx = gdIntOf(action.mission_index ?? -1);
  const cp = Number(get(dictOf(get(dictOf(get(state, 'players', {})), String(player), {})), 'cp', 0));
  tx.apply('mid_action', [{ op: 'set', path: `players.${player}.cp`, value: cp - 1 }]);
  ctx.logger.info(`CommandPhase: Player ${player} spent 1 CP to replace secondary mission (CP: ${cp} -> ${cp - 1})`);
  const result = withInteractionResponses(ctx, state, tx, player, () => commandMissionsOf(ctx).replace_drawn_mission(ctx, state, tx, player, idx));
  if (get(result, 'success', false)) {
    logPhase(ctx, state, `Player ${player} replaced secondary mission ${gdStr(get(result, 'replaced', '?'))} (${secondarySwapped(ctx, state) ? 'discarded' : 'back to deck'}), drew ${gdStr(get(result, 'drawn', '?'))} (1 CP)`);
    addActionToPhaseLog(state, tx, { type: 'REPLACE_SECONDARY_MISSION', player, replaced: get(result, 'replaced', ''), drawn: get(result, 'drawn', ''), turn: battleRoundOf(state) });
    setL(tx, '_newly_drawn_missions', []);
    ctx.logger.info('CommandPhase: newly drawn list cleared after the replacement (one per Command phase)');
  }
  return result as ProcessResult;
}

function hasPendingMission(ctx: EngineContext, state: State, player: number, missionId: string, needPending: boolean): boolean {
  for (const m of commandMissionsOf(ctx).get_active_missions(ctx, state, player)) {
    if (gdStr(get(m, 'id', '')) === missionId && (!needPending || get(m, 'pending_interaction', false))) return true;
  }
  return false;
}

function validateSecondaryInteraction(ctx: EngineContext, state: State, action: Action): string[] {
  const missions = commandMissionsOf(ctx);
  const type = gdStr(action.type);
  const player = gdIntOf(action.player ?? 0);
  const errors: string[] = [];
  switch (type) {
    case 'RESOLVE_MARKED_FOR_DEATH': {
      if (player === 0) return ['Missing player for RESOLVE_MARKED_FOR_DEATH'];
      if (!hasPendingMission(ctx, state, player, 'marked_for_death', true)) return [`No pending Marked for Death interaction for player ${player}`];
      const valid = missions._get_opponent_units_on_battlefield(ctx, state, player);
      const alpha = arrOf(action.alpha_targets ?? []);
      const gamma = gdStr(action.gamma_target ?? '');
      for (const t of alpha) if (!valid.includes(gdStr(t))) errors.push(`Alpha target ${gdStr(t)} is not a valid opponent unit`);
      if (gamma !== '' && !valid.includes(gamma)) errors.push(`Gamma target ${gamma} is not a valid opponent unit`);
      if (gamma !== '' && alpha.map(gdStr).includes(gamma)) errors.push('Gamma target cannot also be an alpha target');
      return errors;
    }
    case 'RESOLVE_TEMPTING_TARGET': {
      const objId = gdStr(action.objective_id ?? '');
      if (player === 0) return ['Missing player for RESOLVE_TEMPTING_TARGET'];
      if (objId === '') return ['Missing objective_id for RESOLVE_TEMPTING_TARGET'];
      if (!hasPendingMission(ctx, state, player, 'a_tempting_target', true)) return [`No pending A Tempting Target interaction for player ${player}`];
      const inNml = arrOf(get(dictOf(get(state, 'board', {})), 'objectives', [])).some((o) => gdStr(get(o, 'id', '')) === objId && gdStr(get(o, 'zone', '')) === 'no_mans_land');
      if (!inNml) errors.push(`Objective ${objId} is not in No Man's Land`);
      return errors;
    }
    case 'RESOLVE_BEACON_UNIT': {
      const uid = gdStr(action.unit_id ?? '');
      if (player === 0) return ['Missing player for RESOLVE_BEACON_UNIT'];
      if (uid === '') return ['Missing unit_id for RESOLVE_BEACON_UNIT'];
      if (!hasPendingMission(ctx, state, player, 'beacon', true)) return [`No pending Beacon designation for player ${player}`];
      if (!missions.get_beacon_eligible_units(ctx, state, player).some((e) => gdStr(get(e, 'unit_id', '')) === uid)) errors.push(`Unit ${uid} is not an eligible Beacon unit`);
      return errors;
    }
    case 'RESOLVE_GUARDS': {
      if (player === 0) return ['Missing player for RESOLVE_GUARDS'];
      if (!isDict(action.guards)) return ['RESOLVE_GUARDS requires a guards dictionary'];
      if (!hasPendingMission(ctx, state, player, 'burden_of_trust', false)) errors.push(`No active Burden of Trust card for player ${player}`);
      return errors;
    }
    case 'RESOLVE_CONDEMN': {
      const p = gdIntOf(action.player ?? currentPlayer(state));
      const ids = action.unit_ids;
      if (!Array.isArray(ids)) return ['RESOLVE_CONDEMN requires a unit_ids array'];
      if (ids.length > 3) errors.push('Condemn allows at most 3 units');
      const pending = missions.get_pending_condemn_choice_11e(ctx, state, p);
      if (Object.keys(pending).length === 0) return [...errors, `No pending Condemn choice for player ${p}`];
      const max = Number(get(pending, 'max_picks', 3));
      if (max < 3 && ids.length > max) errors.push(`Condemn allows at most ${max} unit${max === 1 ? '' : 's'}`);
      if (ids.length < Number(get(pending, 'min_picks', 0))) errors.push('Condemn at least one unit');
      const valid = arrOf(get(pending, 'eligible', [])).map((e) => gdStr(get(e, 'id', '')));
      for (const uid of ids) if (!valid.includes(gdStr(uid))) errors.push(`Unit ${gdStr(uid)} is not eligible for Condemn`);
      return errors;
    }
    case 'RESOLVE_RELIC_SETUP': {
      const p = gdIntOf(action.player ?? currentPlayer(state));
      if (!Array.isArray(action.feature_ids)) return ['RESOLVE_RELIC_SETUP requires a feature_ids array'];
      if (Object.keys(missions.get_pending_relic_setup_11e(ctx, state, p)).length === 0) errors.push(`No pending relic-marker setup for player ${p}`);
      return errors;
    }
    default:
      return [];
  }
}

function processSecondaryInteraction(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const missions = commandMissionsOf(ctx);
  const type = gdStr(action.type);
  const round = battleRoundOf(state);
  switch (type) {
    case 'RESOLVE_MARKED_FOR_DEATH': {
      const player = gdIntOf(action.player ?? 0);
      const alpha = arrOf(action.alpha_targets ?? []);
      const gamma = gdStr(action.gamma_target ?? '');
      missions.resolve_marked_for_death(ctx, state, tx, player, alpha, gamma);
      ctx.logger.info(`CommandPhase: Resolved Marked for Death for player ${player} — Alpha: ${JSON.stringify(alpha)}, Gamma: ${gamma}`);
      addActionToPhaseLog(state, tx, { type, player, alpha_targets: alpha, gamma_target: gamma, turn: round });
      return { success: true, message: `Marked for Death resolved — Alpha: ${JSON.stringify(alpha)}, Gamma: ${gamma}` };
    }
    case 'RESOLVE_TEMPTING_TARGET': {
      const player = gdIntOf(action.player ?? 0);
      const objId = gdStr(action.objective_id ?? '');
      missions.resolve_tempting_target(ctx, state, tx, player, objId);
      ctx.logger.info(`CommandPhase: Resolved A Tempting Target for player ${player} — Objective: ${objId}`);
      addActionToPhaseLog(state, tx, { type, player, objective_id: objId, turn: round });
      return { success: true, message: `A Tempting Target resolved — Objective: ${objId}` };
    }
    case 'RESOLVE_BEACON_UNIT': {
      const player = gdIntOf(action.player ?? 0);
      const uid = gdStr(action.unit_id ?? '');
      missions.resolve_beacon_unit(ctx, state, tx, player, uid);
      ctx.logger.info(`CommandPhase: Resolved Beacon for player ${player} — unit ${uid}`);
      addActionToPhaseLog(state, tx, { type, player, unit_id: uid, turn: round });
      return { success: true, message: `Beacon designated — ${uid}` };
    }
    case 'RESOLVE_GUARDS': {
      const player = gdIntOf(action.player ?? 0);
      const res = missions.resolve_burden_guards(ctx, state, tx, player, dictOf(action.guards));
      if (!get(res, 'success', false)) return { success: false, error: gdStr(get(res, 'error', 'Guard assignment failed')) };
      addActionToPhaseLog(state, tx, { type, player, guards: get(res, 'guards', {}), turn: round });
      return { success: true, message: 'Guards assigned' };
    }
    case 'DISMISS_GUARDS':
      missions.dismiss_guard_prompt(ctx, state, tx, gdIntOf(action.player ?? currentPlayer(state)));
      return { success: true, message: 'Auto-assigned guards kept' };
    case 'RESOLVE_CONDEMN': {
      const player = gdIntOf(action.player ?? currentPlayer(state));
      const res = missions.resolve_condemn_choice_11e(ctx, state, tx, player, arrOf(action.unit_ids ?? []));
      if (!get(res, 'success', false)) return { success: false, error: gdStr(get(res, 'error', 'Condemn failed')) };
      logPhase(ctx, state, `11e Punishment: P${player} condemns ${JSON.stringify(get(res, 'condemned', []))} (player's choice)`);
      addActionToPhaseLog(state, tx, { type, player, unit_ids: get(res, 'condemned', []), turn: round });
      return { success: true, changes: [], message: `Condemned: ${JSON.stringify(get(res, 'condemned', []))}`, condemned: get(res, 'condemned', []) };
    }
    case 'DISMISS_CONDEMN': {
      const player = gdIntOf(action.player ?? currentPlayer(state));
      const res = missions.dismiss_condemn_prompt_11e(ctx, state, tx, player);
      logPhase(ctx, state, `11e Punishment: P${player} keeps the auto-Condemn picks ${JSON.stringify(get(res, 'condemned', []))}`);
      return { success: true, changes: [], message: `Kept Condemn picks: ${JSON.stringify(get(res, 'condemned', []))}`, condemned: get(res, 'condemned', []) };
    }
    case 'RESOLVE_RELIC_SETUP': {
      const player = gdIntOf(action.player ?? currentPlayer(state));
      const res = missions.resolve_relic_setup_11e(ctx, state, tx, player, arrOf(action.feature_ids ?? []));
      if (!get(res, 'success', false)) return { success: false, error: gdStr(get(res, 'error', 'Relic setup failed')) };
      logPhase(ctx, state, `11e relic markers set by P${player}: ${JSON.stringify(get(res, 'markers', []))} (player's choice)`);
      addActionToPhaseLog(state, tx, { type, player, feature_ids: get(res, 'markers', []), turn: round });
      return { success: true, changes: [], message: `Relic markers placed: ${JSON.stringify(get(res, 'markers', []))}`, markers: get(res, 'markers', []) };
    }
    case 'DISMISS_RELIC_SETUP': {
      const player = gdIntOf(action.player ?? currentPlayer(state));
      const res = missions.dismiss_relic_setup_11e(ctx, state, tx, player);
      logPhase(ctx, state, `11e relic markers: P${player} keeps the auto-picked locations ${JSON.stringify(get(res, 'markers', []))}`);
      return { success: true, changes: [], message: `Kept relic markers: ${JSON.stringify(get(res, 'markers', []))}`, markers: get(res, 'markers', []) };
    }
    default:
      return { success: false, error: 'Unknown action type' };
  }
}

// ── Orks (src/codex/orks/phases/command.ts, Z1) ─────────────────────────

/** CommandPhase._handle_call_waaagh: FactionAbilityManager's in-place writes, then the phase-log entry. */
function handleCallWaaagh(ctx: EngineContext, state: State, tx: Tx): ProcessResult {
  const player = currentPlayer(state);
  const res = orkCommandPhase.handleCallWaaagh({ ctx, state, tx }, player);
  tx.apply('mid_action', (res.changes ?? []) as Change[]);
  if (!res.success) return { success: false, error: gdStr(res.error ?? 'Waaagh! failed') };
  if (gdStr(res.log_message ?? '') !== '') logPhase(ctx, state, gdStr(res.log_message));
  addActionToPhaseLog(state, tx, { type: 'CALL_WAAAGH', player, turn: battleRoundOf(state) });
  const out: ProcessResult = { success: true };
  if (res.message !== undefined) out.message = res.message;
  return out;
}

/** CommandPhase._handle_plant_waaagh_banner. */
function handlePlantWaaaghBanner(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const player = currentPlayer(state);
  const unitId = gdStr(action.unit_id ?? '');
  const res = orkCommandPhase.activatePlantWaaaghBanner({ ctx, state, tx }, unitId);
  if (!res.success) return { success: false, error: gdStr(res.error ?? '') };
  tx.apply('mid_action', (res.changes ?? []) as Change[]);
  logPhase(ctx, state, gdStr(res.message ?? ''));
  addActionToPhaseLog(state, tx, { type: 'PLANT_WAAAGH_BANNER', player, unit_id: unitId, unit_name: res.unit_name ?? unitId, turn: battleRoundOf(state) });
  return { success: true, unit_name: res.unit_name, message: res.message };
}

// ── Space Marines (codex hooks) ─────────────────────────────────────────

/** CommandPhase._handle_sw11e_doctrine (SELECT / SKIP_COMBAT_DOCTRINE, 11e: every Space Marine army). */
function handleSw11eDoctrine(ctx: EngineContext, state: State, tx: Tx, action: Action): ProcessResult {
  const player = currentPlayer(state);
  const env = { ctx, state, tx };
  const type = gdStr(action.type ?? '');
  const res = dictOf(type === 'SELECT_COMBAT_DOCTRINE' ? ctx.codex.first('select_doctrine_diffs', env, player, gdStr(action.doctrine_key ?? '')) : ctx.codex.first('skip_doctrine_diffs', env, player));
  if (!get(res, 'success', false)) return createResult(false, [], gdStr(get(res, 'error', 'Combat Doctrines: not available')));
  logPhase(ctx, state, `COMBAT DOCTRINES: Player ${player} — ${gdStr(get(res, 'message', ''))}`);
  // GameEventLog.add_player_entry(player, message) on a selection (CommandPhase.gd:1676-1679; Z5).
  if (type === 'SELECT_COMBAT_DOCTRINE') gameLog(ctx, player, gdStr(get(res, 'message', '')));
  addActionToPhaseLog(state, tx, { type, player, doctrine: gdStr(get(res, 'doctrine', '')), turn: battleRoundOf(state) });
  const out = createResult(true, arrOf(get(res, 'diffs', [])) as Change[]);
  out.message = gdStr(get(res, 'message', ''));
  out.doctrine = gdStr(get(res, 'doctrine', ''));
  out.doctrine_display = gdStr(get(res, 'display', ''));
  return out;
}

/** CommandPhase._handle_sw11e_howling_onslaught. */
function handleHowlingOnslaught(ctx: EngineContext, state: State, tx: Tx): ProcessResult {
  const player = currentPlayer(state);
  const res = dictOf(ctx.codex.first('use_howling_onslaught_diffs', { ctx, state, tx }, player));
  if (!get(res, 'success', false)) return createResult(false, [], gdStr(get(res, 'error', '')));
  logPhase(ctx, state, `HOWLING ONSLAUGHT: Player ${player} — ${gdStr(get(res, 'message', ''))}`);
  // GameEventLog.add_player_entry(player, message) (CommandPhase.gd:1696-1698; Z5).
  gameLog(ctx, player, gdStr(get(res, 'message', '')));
  const out = createResult(true, arrOf(get(res, 'diffs', [])) as Change[]);
  out.message = gdStr(get(res, 'message', ''));
  return out;
}

// ── validate / process ──────────────────────────────────────────────────

/** CommandPhase.validate_action. */
export function validateCommand(ctx: EngineContext, state: State, action: Action): Validation {
  const b = baseValidate(action);
  if (b !== null) return b;
  const type = gdStr(action.type ?? '');
  // GODOT DEFECT Y2-1: CommandPhase.validate_action refuses nothing else while a battle-shock test's Command Re-roll
  // decision waits (END_COMMAND leaves the paused test behind and the queue tests it again: a free re-roll). Fixed:
  // 08.03 the battle-shock roll is made, 15.02 Command Re-roll decides it -- only that decision is accepted meanwhile.
  if (!godotDefect(ctx, 'Y2-1') && L(state)._awaiting_reroll_decision && type !== 'USE_COMMAND_REROLL' && type !== 'DECLINE_COMMAND_REROLL') {
    return { valid: false, errors: ['Awaiting the Command Re-roll decision for a battle-shock test (Use or Decline it first)'] };
  }
  // the swap is the last thing in the Command phase: after it only its own questions and the end are left
  if (secondarySwapped(ctx, state) && type !== 'END_COMMAND' && type !== 'BEGIN_BATTLE_SHOCK_STEP' && !/^(RESOLVE|DISMISS)_/.test(type)) {
    return { valid: false, errors: [type === 'REPLACE_SECONDARY_MISSION' ? secondarySwapRefusal(ctx, state, currentPlayer(state)) : 'You swapped a secondary card, and that is done at the end of your Command phase: end the phase now'] };
  }
  const player = currentPlayer(state);
  let errors: string[] = [];
  switch (type) {
    case 'END_COMMAND':
    case 'BEGIN_BATTLE_SHOCK_STEP':
    case 'END_SCORING':
    case 'END_TURN':
    case 'DISMISS_GUARDS':
    case 'DISMISS_CONDEMN':
    case 'DISMISS_RELIC_SETUP':
      break;
    case 'BATTLE_SHOCK_TEST':
      errors = validateBattleShockTest(state, action);
      break;
    case 'USE_STRATAGEM':
      errors = validateUseStratagem(ctx, state, action);
      break;
    case 'USE_COMMAND_REROLL':
    case 'DECLINE_COMMAND_REROLL':
      // GODOT DEFECT Y2-1: nothing else is refused while this decision is pending (END_COMMAND re-rolls the test).
      if (!L(state)._awaiting_reroll_decision) errors.push('Not awaiting a Command Re-roll decision');
      break;
    case 'USE_NEW_ORDERS':
      // GODOT DEFECT Y2-3: the 10e `new_orders` stratagem is refused at 11e, so this always fails here.
      errors = validateUseNewOrders(ctx, state, action);
      break;
    case 'REPLACE_SECONDARY_MISSION':
      errors = validateReplaceSecondaryMission(ctx, state, action);
      break;
    case 'SELECT_COMBAT_DOCTRINE':
      if (gdStr(action.doctrine_key ?? '') === '') errors.push('Missing doctrine_key for Combat Doctrine selection');
      else errors = (ctx.codex.concat('validate_action', { ctx, state }, player, action as Dict) as unknown[]).map(gdStr);
      break;
    case 'SKIP_COMBAT_DOCTRINE':
      errors = (ctx.codex.concat('validate_action', { ctx, state }, player, action as Dict) as unknown[]).map(gdStr);
      break;
    case 'USE_HOWLING_ONSLAUGHT':
      if (!ctx.codex.any('howling_onslaught_available', { ctx, state }, player)) errors.push('Howling Onslaught is not available');
      break;
    case 'USE_UNLEASH_THE_LIONS':
      errors = validateUnleashTheLions(state, action as Dict);
      break;
    case 'CALL_WAAAGH':
      errors = orkCommandPhase.validateCallWaaagh({ ctx, state }, player);
      break;
    case 'PLANT_WAAAGH_BANNER':
      errors = orkCommandPhase.validatePlantWaaaghBanner(state, action as Dict);
      break;
    case 'RESOLVE_MARKED_FOR_DEATH':
    case 'RESOLVE_TEMPTING_TARGET':
    case 'RESOLVE_BEACON_UNIT':
    case 'RESOLVE_GUARDS':
    case 'RESOLVE_CONDEMN':
    case 'RESOLVE_RELIC_SETUP':
      errors = validateSecondaryInteraction(ctx, state, action);
      break;
    default:
      if (Object.prototype.hasOwnProperty.call(CODEX_ACTIONS, type)) unported(CODEX_ACTIONS[type], `CommandPhase.validate_action ${type}`);
      errors.push(`Unknown action type: ${type}`);
  }
  return { valid: errors.length === 0, errors };
}

/** CommandPhase.process_action. */
export function processCommand(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const w = wctx(ctx, state, tx);
  const type = gdStr(action.type ?? '');
  switch (type) {
    case 'END_COMMAND': {
      const s = startBattleShockStep(w, action as Dict);
      if (s.paused) return s.result as ProcessResult;
      return prependChanges(handleEndCommand(w), s.diffs);
    }
    case 'BEGIN_BATTLE_SHOCK_STEP': {
      const s = startBattleShockStep(w, {});
      if (s.paused) return s.result as ProcessResult;
      return createResult(true, s.diffs);
    }
    case 'END_SCORING':
    case 'END_TURN':
      return { success: true, changes: [] };
    case 'BATTLE_SHOCK_TEST': {
      const s = startBattleShockStep(w, action as Dict);
      if (s.paused) return s.result as ProcessResult;
      return prependChanges(handleBattleShockTest(ctx, state, tx, action), s.diffs);
    }
    case 'USE_STRATAGEM':
      return handleUseStratagem(ctx, state, tx, action);
    case 'USE_COMMAND_REROLL':
      return handleUseCommandReroll(ctx, state, tx, action);
    case 'DECLINE_COMMAND_REROLL':
      return handleDeclineCommandReroll(ctx, state, tx);
    case 'USE_NEW_ORDERS':
      return handleUseNewOrders(ctx, state, tx, action);
    case 'REPLACE_SECONDARY_MISSION': {
      // GODOT DEFECT SECONDARY-SWAP: at once. Fixed: the phase's own stratagem questions come first, as before END_COMMAND
      if (godotDefect(ctx, 'SECONDARY-SWAP')) return handleReplaceSecondaryMission(ctx, state, tx, action);
      const s = startBattleShockStep(w, action as Dict);
      if (s.paused) return s.result as ProcessResult;
      return prependChanges(handleReplaceSecondaryMission(ctx, state, tx, action), s.diffs);
    }
    case 'SELECT_COMBAT_DOCTRINE':
    case 'SKIP_COMBAT_DOCTRINE':
      return handleSw11eDoctrine(ctx, state, tx, action);
    case 'USE_HOWLING_ONSLAUGHT':
      return handleHowlingOnslaught(ctx, state, tx);
    case 'CALL_WAAAGH':
      return handleCallWaaagh(ctx, state, tx);
    case 'PLANT_WAAAGH_BANNER':
      return handlePlantWaaaghBanner(ctx, state, tx, action);
    case 'USE_UNLEASH_THE_LIONS': {
      // CommandPhase._handle_use_unleash_the_lions (Z4): use_stratagem's writes are applied in place on tx.
      const r = handleUseUnleashTheLions(ctx, state, tx, currentPlayer(state), action as Dict);
      return r.success ? createResult(true, r.changes ?? []) : createResult(false, [], r.error ?? '');
    }
    default:
      if (Object.prototype.hasOwnProperty.call(CODEX_ACTIONS, type)) unported(CODEX_ACTIONS[type], `CommandPhase.process_action ${type}`);
      return processSecondaryInteraction(ctx, state, tx, action);
  }
}

// ── the handler ─────────────────────────────────────────────────────────

const commandPhaseCore: PhaseHandler = {
  phase: Phase.COMMAND,
  actionTypes: new Set(COMMAND_ACTIONS),
  enter(ctx, state, tx) {
    // A fresh CommandPhase node: `_init` -> `_rng = RulesEngine.make_rng()`, then BasePhase.enter_phase.
    tx.apply('phase_enter', [freshSection(ctx)]);
    baseEnter(ctx, state, tx, Phase.COMMAND);
    commandOnEnter(ctx, state, tx);
  },
  exit(ctx, state, tx) {
    ctx.logger.info('CommandPhase: Exiting command phase');
    strategemsOnPhaseEnd(ctx, state, tx, Phase.COMMAND, 'phase_exit');
    baseExit(ctx, state, tx, Phase.COMMAND);
    if (state.phase_state && Object.prototype.hasOwnProperty.call(state.phase_state, SECTION)) tx.apply('phase_exit', [{ op: 'remove', path: localPath(SECTION) }]);
  },
  validate: validateCommand,
  process: processCommand,
  // CommandPhase._should_complete_phase: END_COMMAND completes the phase.
  shouldComplete: () => false,
};

/**
 * The Command phase handler (window framework included). `availableActions` is
 * CommandPhase.get_available_actions; the AI driver (packages/ai
 * driver/available.ts) duck-types it on the registered handler.
 */
export const commandPhase: PhaseHandler & { availableActions: typeof commandAvailableActions } = {
  ...withStratagemWindows(commandPhaseCore, SPEC),
  availableActions: commandAvailableActions,
};

/** CommandPhase.get_newly_drawn_missions (review dialog). */
export function getNewlyDrawnMissions(state: State): unknown[] {
  return structuredClone(L(state)._newly_drawn_missions);
}

/** True once this phase's battle_shock_step_start window has been opened. */
export function battleShockStepWindowOpened(state: State): boolean {
  return L(state)._bss_window_opened;
}

export { unitOf };
