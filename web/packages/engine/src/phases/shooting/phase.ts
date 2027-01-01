// phases/ShootingPhase.gd (11th edition) as a class over one dispatch.
//
// Godot's ShootingPhase is a Node whose members persist across actions; here
// an instance lives for one Tx (dispatch) and its members are the working copy
// of phase_state.shooting (locals.ts), written back once per dispatch. Method
// names follow the Godot functions (camelCase), statement for statement, with
// the Godot line in the doc comment. Live state is `this.state` (Godot's
// game_state_snapshot is a property over GameState.state since ISS-024).
//
// Differences from Godot, on purpose:
//   * Direct GameState writes without diffs (_compute_engagement_flags,
//     _clear_phase_flags, _clear_stratagem_phase_flags, clear_try_dat_flags,
//     the post-shot early apply) are emitted as diffs at the same point.
//   * Signals (UI) become tx events; DebugLogger / log_phase_message go to
//     ctx.logger (never needed for correctness).
//   * Ork / faction one-offs: their codex hook sites are called through
//     ctx.codex (no-ops for codex-free armies); one-offs with phase-side
//     bodies (Throat Slittas, Big Booms, Swift as the Eagle / Go Get 'Em!,
//     the Ork reactive moves and forced shooting) raise UnportedRuleError
//     naming the codex item when a game reaches them.
//   * The FAST ROLL self-dispatched CONTINUE_SEQUENCE (call_deferred,
//     ShootingPhase.gd:4312, 7617) is an explicit continuation: the result
//     carries `continuation: {type: 'CONTINUE_SEQUENCE', ...}` and the next
//     action is the caller's (port-inventory §6 N14).
//   * The save broadcast id (static counter + wall clock) is a per-phase
//     counter in phase_state (transport concern, §5.1).

import { expandGunCopies } from '../../rules/gun-copies.ts';
import { emitVerboseCombatLog } from './combat-log.ts';
import { gameLog, gameLogEntry } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { applyChanges, owned } from '../../core/diff.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { completePhase } from '../../core/phase-machine.ts';
import { stampAbsorbingCopy, unitNeedsLoadoutStamp } from '../../data/loadout/view.ts';
import { str as gdStr, gdFormat } from '../../compat/format.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { attachedUnitTargetId } from '../../rules/attached.ts';
import { attachedUnitComponentIds, getUnitWeapons } from '../../data/loadout/stamping.ts';
import { checkUnitsInEngagementRange } from '../../rules/engagement.ts';
import { availableShootingTypes, getShootingType } from '../../rules/shootingtypes/index.ts';
import { codexAny, getEligibleTargets, hasEligibleTarget, isCloseQuartersWeapon } from '../../rules/targeting.ts';
import type { TargetingDeps } from '../../rules/targeting.ts';
import { boardTargetingMemo, resetBoardTargetingMemo } from '../../rules/targeting-memo-cache.ts';
import { validateShoot } from '../../validate/shoot.ts';
import { isAssaultWeapon, isMonsterOrVehicle, isPistolWeapon } from '../../weapons/keywords.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import { hasEffectAdvanceAndShoot, hasEffectFallBackAndShoot } from '../../effects/query.ts';
import { clearAllEffectFlagsChanges } from '../../effects/primitives.ts';
import { createAttackEnv } from '../../attack/env.ts';
import type { AttackEnv } from '../../attack/env.ts';
import { resolveShoot, resolveShootUntilWounds } from '../../attack/ranged.ts';
import { checkKillDiffs, killedUnitIds } from '../../damage/destruction.ts';
import { resolveHazardousCheck } from '../../damage/hazardous.ts';
import { buildAttachedAllocationUnit11e, normalizeAllocation11eDice, resolveAllocationBatch11e } from '../../damage/allocation-11e.ts';
import { computePreferredTargets, groupOrderFor } from '../../damage/casualty-preference.ts';
import { buildGroups } from '../../damage/allocation.ts';
import { checkBodyguardDestroyed } from '../../rules/attachments.ts';
import { onPhaseEnd as uamOnPhaseEnd, onPhaseStart as uamOnPhaseStart } from '../../abilities/unit.ts';
import { onPhaseEnd as stratOnPhaseEnd } from '../../stratagems/effects.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { getStratagem } from '../../stratagems/registry.ts';
import { getReactiveStratagemsForShooting } from '../../stratagems/offers.ts';
import { executeGrenade } from '../../stratagems/core/shooting-command.ts';
import { applyObjectiveCheck } from '../../missions/hooks.ts';
import { base as winBase, consumeWindowDiffs, finishWindowFollowup, getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow, openStratagemWindows, setBase, windowCtx, windowEventsDetect } from '../../engine/windows/index.ts';
import type { WindowCtx, WindowEntry, WindowPhaseSpec } from '../../engine/windows/index.ts';
import { forcedShootAssignments, postShotStep, resolveThroatSlittas as resolveThroatSlittasOrk, startReactiveMove, throatSlittasTargets as throatSlittasTargetsOrk } from '../../codex/orks/phases/shooting.ts';
import type { ForcedShootHost } from '../../codex/orks/phases/shooting.ts';
import { moveEnv as orkMoveEnvFor } from '../../codex/orks/stratagems/deps.ts';
// FactionAbilityManager.WAAAGH_PERSISTENT_EFFECT_FLAGS (FactionAbilityManager.gd:334, 9 flags): ONE list, the Ork army rule's —
// this phase had kept its own copy of the 3 older ones, so FNP / crit-hit-on / OC override (Plant the Waaagh! Banner OC 5)
// were wiped at the end of the Shooting phase, unlike Godot
import { WAAAGH_PERSISTENT_EFFECT_FLAGS } from '../../codex/orks/army-rules.ts';
import { currentPositions, positionDiffs, solveReactiveMove, validateReactiveMove } from '../../rules/reactive-move.ts';
import type { Positions, ReactiveOpts } from '../../rules/reactive-move.ts';
import type { MoveEnv } from '../../rules/movetypes/common.ts';
import { add as f32add, dist as f32dist, length as f32length, mulS, normalized, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { engagementRangeInches } from '../../geometry/measure.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { polygonPx } from '../../missions/util.ts';
import { areaInTerritory, officialAreas, unitWithinArea } from '../../missions/areas.ts';
import { boardShare, boardShareShared, boardSource } from '../../core/board-share.ts';
import { hazardGameLogLine } from '../../damage/hazardous.ts';
import { windowHoldDeadlyDemise } from '../../engine/windows/events.ts';
import { godotDefect } from '../../engine/defects.ts';
import { baseEnter, baseExit, currentPlayer, getUnit, isUnitDestroyedCheck, loadRng, saveRng } from '../base.ts';
import { unported } from '../unported.ts';
import { snapshotSharingStatic } from '../../core/shared-snapshot.ts';
import { coercePos, modelOverlapsAnyWall } from '../setup/placement.ts';
import { defaultLocals, dropLocals, flushLocals, localsFor, resetLocals, SECTION } from './locals.ts';
import type { Locals } from './locals.ts';
import * as I from './interactive.ts';
import * as A11e from './actions-11e.ts';
import * as FD from './firing-deck.ts';
import { processUseStratagem as pUS, validateUseStratagem as vUS } from './stratagem.ts';
import { loadoutOf, secondaryMissions, withShootingStratagemRules } from './ports.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

export type Dict = { [key: string]: any };

const PHASE = Phase.SHOOTING;
const CODEX = '3 codex (phase-side one-off)';
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const dup = <T>(v: T): T => cloneStructured(v);
const hasKey = (o: unknown, k: string): boolean => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
const gdInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const payloadOf = (a: Dict): Dict => dictOf(a.payload);

/** Actions refused while a save batch is pending (ShootingPhase.gd:517). */
/** _ork11e_positions_from(origin, translation). */
function positionsFrom(origin: Positions, v: V): Positions {
  const out: Positions = {};
  for (const key of Object.keys(origin)) out[key] = f32add(origin[key], v);
  return out;
}

/** ShootingPhase._ork11e_validate_reactive_move_gate: the reactive move's own actions. */
export const ORK11E_REACTIVE_MOVE_ACTIONS: readonly string[] = ['ORK11E_REACTIVE_MOVE_STAGE', 'ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_RESET', 'ORK11E_REACTIVE_MOVE_REROLL', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP'];

export const SAVE_LOCKED_ACTIONS: readonly string[] = [
  'SELECT_SHOOTER', 'ASSIGN_TARGET', 'CLEAR_ASSIGNMENT', 'CLEAR_ALL_ASSIGNMENTS',
  'CONFIRM_TARGETS', 'RESOLVE_SHOOTING', 'RESOLVE_WEAPON_SEQUENCE', 'SKIP_UNIT',
  'SHOOT', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT', 'CANCEL_WEAPON_ORDER',
];

const STS_DEFERRED_TRIGGERS = ['ASSIGN_TARGET', 'CONFIRM_TARGETS', 'RESOLVE_SHOOTING'];
const ATTACHED_SHOOTER_ACTIONS = ['SELECT_SHOOTER', 'SHOOT', 'SKIP_UNIT'];
/** Actions that add the unit to units_that_shot WITHOUT it having shot (ShootingPhase.gd:5318). */
const NOT_SHOOTING_ACTIONS = ['SKIP_UNIT', 'PERFORM_SECONDARY_ACTION', 'START_ACTION', 'BURN_OBJECTIVE', 'PERFORM_RITUAL_ACTION', 'PERFORM_TERRAFORM_ACTION', 'USE_THROAT_SLITTAS', 'USE_GRENADE_STRATAGEM', 'END_SHOOTING'];

export const SHOOTING_ACTIONS: readonly string[] = [
  'SELECT_SHOOTER', 'ASSIGN_TARGET', 'CLEAR_ASSIGNMENT', 'CLEAR_ALL_ASSIGNMENTS', 'CONFIRM_TARGETS',
  'RESOLVE_SHOOTING', 'RESOLVE_WEAPON_SEQUENCE', 'CANCEL_WEAPON_ORDER', 'SKIP_UNIT', 'END_SHOOTING', 'SHOOT',
  'APPLY_SAVES', 'ALLOCATE_SAVES', 'CONTINUE_SEQUENCE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'USE_SHOOTING_REROLL',
  'FAST_FINISH_SHOOTING', 'COMPLETE_SHOOTING_FOR_UNIT', 'USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM',
  'USE_GRENADE_STRATAGEM', 'USE_STRATAGEM', 'USE_THROAT_SLITTAS', 'DECLINE_THROAT_SLITTAS',
  'PERFORM_SECONDARY_ACTION', 'START_ACTION', 'BURN_OBJECTIVE', 'PERFORM_RITUAL_ACTION', 'PERFORM_TERRAFORM_ACTION',
  'USE_SWIFT_AS_THE_EAGLE', 'DECLINE_SWIFT_AS_THE_EAGLE', 'END_MOVEMENT', 'FIRING_DECK_SELECT',
];

/**
 * GODOT DEFECT Y4-20 (copied): nothing gates the shooting actions while the defender's reactive stratagem window
 * (awaiting_reactive_stratagem) is open, so the attacker can resolve the attack (RESOLVE_SHOOTING, a sequence, a
 * grenade, the next shooter...) before the defender answers; the window's flag then stays set for the phase. Godot never
 * reaches it (its AI answers inside the signal; a human defender's dialog is modal) — a networked game does. Fixed: while
 * the window is open the phase takes only the defender's answer (the stratagem is used "when an enemy unit targets",
 * before the attacks): every other shooting action waits.
 */
export const REACTIVE_RESPONSES: readonly string[] = ['USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM'];
export const REACTIVE_LOCKED_ACTIONS: readonly string[] = SHOOTING_ACTIONS.filter((t) => !REACTIVE_RESPONSES.includes(t));

const instances = new WeakMap<Tx, ShootingPhase>();

/** The ShootingPhase for this dispatch. */
export function shootingFor(ctx: EngineContext, state: State, tx: Tx | null): ShootingPhase {
  if (tx === null) return new ShootingPhase(ctx, state, null);
  let sp = instances.get(tx);
  if (sp === undefined || sp.state !== state) {
    sp = new ShootingPhase(ctx, state, tx);
    instances.set(tx, sp);
  }
  return sp;
}

/**
 * get_pending_stratagem_window_decider (ShootingPhase.gd:5492) over a given _ork11e_followup: BasePhase's decider
 * (the pending window's owner), else — 0 there and a human reactive move in progress — that move's player.
 */
export function pendingDeciderWith(state: State, followup: unknown): number {
  const decider = getPendingStratagemWindowDecider(state);
  const fu = dictOf(followup);
  if (decider === 0 && Object.keys(fu).length > 0) return gdInt(fu.player ?? 0);
  return decider;
}

/** The same from the state between dispatches (phase_state.shooting, the members written back): no working copy. */
export function shootingPendingDecider(state: State): number {
  const sec = state.phase_state?.[SECTION];
  return pendingDeciderWith(state, isDict(sec) ? sec._ork11e_followup : undefined);
}

export function dropShooting(tx: Tx): void {
  instances.delete(tx);
  dropLocals(tx);
}

/** BasePhase.create_result(success, changes, error, additional_data). */
/**
 * The sequential pause (Y4-13): a weapon sequence under way (resolution_state.mode sequential / sequential_staged /
 * fast) that waits between weapons or after the last one (no staged hit / wound stage pending: those are Y4-16), or
 * the single-weapon pause after a miss (phase awaiting_confirmation, Y4-14). Only CONTINUE_SEQUENCE /
 * COMPLETE_SHOOTING_FOR_UNIT move on from there.
 */
/**
 * A weapon sequence under way (Y4-16): resolution_state.mode sequential / sequential_staged with a weapon still to finish
 * (current_index short of the weapon order) — at a staged hit / wound pause or between weapons.
 */
export function sequenceUnderway(L: Dict): boolean {
  const rs = (L.resolution_state ?? {}) as Dict;
  if (!['sequential', 'sequential_staged'].includes(gdStr(rs.mode ?? ''))) return false;
  const order = Array.isArray(rs.weapon_order) ? (rs.weapon_order as unknown[]) : [];
  return Number(rs.current_index ?? 0) < order.length;
}

export function atSequentialPause(L: Dict): boolean {
  const rs = (L.resolution_state ?? {}) as Dict;
  if (gdStr(rs.phase ?? '') === 'awaiting_confirmation') return true;
  return ['sequential', 'sequential_staged', 'fast'].includes(gdStr(rs.mode ?? '')) && gdStr(rs.stage ?? '') === '';
}

export function createResult(success: boolean, changes: Change[] = [], error = '', extra: Dict = {}): ProcessResult {
  const r: ProcessResult = { success, phase: PHASE } as ProcessResult;
  if (success) r.changes = changes;
  else r.error = error;
  if (success && error !== '') r.log_text = error;
  for (const k of Object.keys(extra)) r[k] = extra[k];
  return r;
}

export class ShootingPhase {
  readonly ctx: EngineContext;
  /** The context the phase was built with (before withShootingStratagemRules): the memo key of hasEligibleTargets. */
  readonly baseCtx: EngineContext;
  readonly state: State;
  /** null: a read-only query (validate, should_complete, available actions) outside a dispatch. */
  readonly txOrNull: Tx | null;
  private _env: AttackEnv | null = null;
  private _roLocals: Locals | null = null;

  constructor(ctx: EngineContext, state: State, tx: Tx | null) {
    this.ctx = withShootingStratagemRules(ctx, state);
    this.baseCtx = ctx;
    this.state = state;
    this.txOrNull = tx;
  }

  get tx(): Tx {
    if (this.txOrNull === null) throw new Error('ShootingPhase: a state write outside a dispatch');
    return this.txOrNull;
  }

  get L(): Locals {
    if (this.txOrNull !== null) return localsFor(this.state, this.txOrNull);
    if (this._roLocals === null) {
      const cur = this.state.phase_state?.[SECTION];
      this._roLocals = (isDict(cur) ? { ...defaultLocals(), ...cloneStructured(cur) } : defaultLocals()) as Locals;
    }
    return this._roLocals;
  }

  /**
   * Write the members back while the phase is current (a completion inside the action dropped the
   * working copy: exit -> dropShooting). Also when the state has no phase_state.shooting yet — a
   * state that entered SHOOTING elsewhere (a recorded Godot state, a save loaded mid-phase): Godot's
   * Node has its members there, so a pause the action opens (the defender's reactive stratagem
   * window, saves) must persist for the next dispatch.
   */
  flush(): void {
    if (this.txOrNull === null || Number(this.state.meta?.phase) !== PHASE) return;
    flushLocals(this.state, this.tx);
  }

  get w(): WindowCtx {
    return windowCtx(this.ctx, this.state, this.tx, SHOOTING_WINDOW_SPEC);
  }

  /** The attack pipeline's context (RulesEngine statics with their injected tables). */
  get env(): AttackEnv {
    if (this._env === null) this._env = createAttackEnv(this.ctx, this.state, loadoutOf(this.ctx), { memo: boardTargetingMemo(this.state), ledgerTx: this.txOrNull });
    return this._env;
  }

  get targeting(): TargetingDeps {
    return this.env.targeting;
  }

  log(msg: string): void {
    this.ctx.logger.info(`[${PHASE}][INFO] ${msg}`);
  }

  debug(msg: string): void {
    this.ctx.logger.debug(msg);
  }

  currentPlayer(): number {
    return currentPlayer(this.state);
  }

  getUnit(unitId: string): Dict {
    return getUnit(this.state, unitId);
  }

  /** PhaseManager.apply_state_changes mid-action. */
  applyNow(changes: readonly Change[], source = 'mid_action'): void {
    if (changes.length > 0) this.tx.apply(source, changes as Change[]);
  }

  emit(name: string, data: Dict = {}): void {
    this.txOrNull?.emit({ type: 'phase_signal', name, data });
  }

  unitName(unitId: string): string {
    const u = this.getUnit(unitId);
    return gdStr(dictOf(u.meta).name ?? unitId);
  }

  // ── lifecycle (ShootingPhase.gd:210-279) ─────────────────────────────

  /** PhaseManager: Node.new() (field initializers) then enter_phase -> _on_phase_enter. */
  enter(): void {
    // A fresh line-of-sight memo for this board (rules/targeting-memo-cache.ts).
    resetBoardTargetingMemo(this.state);
    const l = defaultLocals();
    // var _rng = RulesEngine.make_rng() (ShootingPhase.gd:62): drawn when the Node is created.
    l._rng = saveRng(this.ctx.seeds.make());
    resetLocals(this.tx, l);
    this.tx.apply('phase_enter', [{ op: 'set', path: `phase_state.${SECTION}`, value: owned(dup(l)) }]);
    baseEnter(this.ctx, this.state, this.tx, PHASE);
    this.onPhaseEnter();
    this.flush();
  }

  /** _on_phase_enter (ShootingPhase.gd:210). */
  onPhaseEnter(): void {
    this.log('Entering Shooting Phase');
    const L = this.L;
    L.active_shooter_id = '';
    L.pending_assignments = [];
    L._big_booms_pending = [];
    L.confirmed_assignments = [];
    L.resolution_state = {};
    L.dice_log = [];
    L.units_that_shot = [];
    L.phase_shooting_log = [];
    L.pending_hazardous_weapons = [];
    L.pending_one_shot_diffs = [];
    L.awaiting_reactive_stratagem = false;
    L.throat_slittas_pending_unit = '';
    L.swift_as_eagle_pending_unit = '';
    L.swift_as_eagle_move_inches = 0;
    L.awaiting_swift_as_eagle = false;
    L._targets_hit_by_shooter = {};
    L._kill_reported_units = {};
    // UnitAbilityManager.on_phase_start(SHOOTING): applies its own diffs.
    uamOnPhaseStart(this.ctx, this.state, this.tx, PHASE);
    this.computeEngagementFlags();
    this.initializeShooting();
  }

  /** _compute_engagement_flags (ShootingPhase.gd:470): direct GameState writes in Godot -> diffs. */
  computeEngagementFlags(): void {
    const units = dictOf(this.state.units);
    const writes: Change[] = [];
    for (const unitId of Object.keys(units)) {
      const unit = units[unitId] as Dict;
      if (gdInt(unit.status ?? 0) !== 2) continue;
      const owner = unit.owner ?? 0;
      let inEngagement = false;
      for (const otherId of Object.keys(units)) {
        if (otherId === unitId) continue;
        const other = units[otherId] as Dict;
        if ((other.owner ?? 0) == owner) continue;
        if (gdInt(other.status ?? 0) !== 2) continue;
        if (checkUnitsInEngagementRange(unit, other, this.state)) {
          inEngagement = true;
          break;
        }
      }
      if (!isDict(unit.flags)) writes.push({ op: 'set', path: `units.${unitId}.flags`, value: {} });
      if (!isDict(unit.flags) || unit.flags.in_engagement !== inEngagement || !hasKey(unit.flags, 'in_engagement')) writes.push({ op: 'set', path: `units.${unitId}.flags.in_engagement`, value: inEngagement });
      if (inEngagement) this.log(`Unit ${unitId} is in engagement range`);
    }
    this.applyNow(writes, 'phase_enter');
  }

  /** _initialize_shooting (ShootingPhase.gd:498): only logs. */
  initializeShooting(): void {
    const player = this.currentPlayer();
    let canShoot = false;
    for (const [, unit] of this.unitsForPlayer(player)) {
      if (this.canUnitShoot(unit)) {
        canShoot = true;
        break;
      }
    }
    if (!canShoot) this.log('No units available for shooting, ready to end phase');
  }

  /** exit_phase: _on_phase_exit, then BasePhase's codex sites. */
  exit(): void {
    this.onPhaseExit();
    baseExit(this.ctx, this.state, this.tx, PHASE);
    if (hasKey(this.state.phase_state, SECTION)) this.tx.apply('phase_exit', [{ op: 'remove', path: `phase_state.${SECTION}` }]);
    dropShooting(this.tx);
  }

  /** _on_phase_exit (ShootingPhase.gd:243). */
  onPhaseExit(): void {
    this.log('Exiting Shooting Phase');
    // FactionAbilityManager.clear_try_dat_flags("ranged")
    this.clearTryDatFlags('ranged');
    // OrkDetachments11e.on_phase_end("shooting")
    this.applyNow(this.ctx.codex.each('on_phase_end', { ctx: this.ctx, state: this.state }, 'shooting' as never), 'phase_exit');
    this.clearPhaseFlags();
    uamOnPhaseEnd(this.ctx, this.state, this.tx, PHASE);
    this.clearStratagemPhaseFlags();
    this.L.pending_save_data = [];
    // P3-103: MissionManager.check_all_objectives()
    applyObjectiveCheck(this.ctx, this.state, this.tx, 'phase_exit');
    this.debug('ShootingPhase: P3-103 Updated objective control at end of Shooting phase');
  }

  /** FactionAbilityManager.clear_try_dat_flags(scope): raw erases in Godot -> diffs. */
  clearTryDatFlags(scope: string): void {
    const writes: Change[] = [];
    const units = dictOf(this.state.units);
    for (const uid of Object.keys(units)) {
      const f = dictOf(units[uid]?.flags);
      if (!truthy(f.try_dat_rolled_this_phase)) continue;
      for (const k of ['try_dat_rolled_this_phase', `effect_try_dat_sustained_${scope}`, `effect_try_dat_lethal_${scope}`, 'effect_try_dat_ap2']) {
        if (hasKey(f, k)) writes.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
      }
    }
    this.applyNow(writes, 'phase_exit');
  }

  /** _clear_phase_flags (ShootingPhase.gd:6100): erases on the live state in Godot -> diffs. */
  clearPhaseFlags(): void {
    const writes: Change[] = [];
    const units = dictOf(this.state.units);
    for (const uid of Object.keys(units)) {
      const f = units[uid]?.flags;
      if (!isDict(f)) continue;
      for (const k of ['has_shot', 'performed_action', 'firing_deck_weapons']) if (hasKey(f, k)) writes.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
    }
    this.applyNow(writes, 'phase_exit');
  }

  /** _clear_stratagem_phase_flags (ShootingPhase.gd:6115). */
  clearStratagemPhaseFlags(): void {
    const writes: Change[] = [];
    const units = dictOf(this.state.units);
    for (const uid of Object.keys(units)) {
      const flags = units[uid]?.flags;
      if (!isDict(flags)) continue;
      const preserved = this.snapshotPersistentAbilityFlags(flags);
      const cleared = clearAllEffectFlagsChanges(uid, flags);
      for (const c of cleared) {
        const name = c.path.split('.').pop() as string;
        if (hasKey(preserved, name)) continue; // erased then restored to the same value
        writes.push(c);
      }
    }
    this.applyNow(writes, 'phase_exit');
    stratOnPhaseEnd(this.ctx, this.state, this.tx, PHASE, 'phase_exit');
  }

  /** FactionAbilityManager.snapshot_persistent_ability_flags. */
  snapshotPersistentAbilityFlags(flags: Dict): Dict {
    if (!truthy(flags.waaagh_active)) return {};
    const out: Dict = {};
    for (const f of WAAAGH_PERSISTENT_EFFECT_FLAGS) if (hasKey(flags, f)) out[f] = flags[f];
    return out;
  }

  // ── unit queries ─────────────────────────────────────────────────────

  /** BasePhase.get_units_for_player(player) (include_destroyed false). */
  unitsForPlayer(player: number): Array<[string, Dict]> {
    const out: Array<[string, Dict]> = [];
    const units = dictOf(this.state.units);
    for (const id of Object.keys(units)) {
      const u = units[id] as Dict;
      if ((u.owner ?? 0) != player) continue;
      if (isUnitDestroyedCheck(u)) continue;
      out.push([id, u]);
    }
    return out;
  }

  unitIdOf(unit: Dict): string {
    const units = dictOf(this.state.units);
    if (typeof unit.id === 'string' && units[unit.id] === unit) return unit.id;
    for (const id of Object.keys(units)) if (units[id] === unit) return id;
    for (const id of Object.keys(units)) if (JSON.stringify(units[id]) === JSON.stringify(unit)) return id;
    return '';
  }

  /** _can_unit_shoot (ShootingPhase.gd:4829). */
  canUnitShoot(unit: Dict): boolean {
    const status = unit.status ?? 0;
    const flags = dictOf(unit.flags);
    if (isUnitDestroyedCheck(unit)) return false;
    if (unit.embarked_in !== null && unit.embarked_in !== undefined) return false;
    if (status != UnitStatus.DEPLOYED && status != UnitStatus.MOVED) return false;
    if (truthy(flags.has_shot)) return false;
    const env = { ctx: this.ctx, state: this.state };
    if (truthy(flags.advanced)) {
      // FactionAbilityManager.unit_has_detachment_assault: false at 11e.
      if (!hasEffectAdvanceAndShoot(unit, env)) {
        return this.unitHasAssaultWeapons(unit) || this.ctx.codex.any('may_select_advanced_unit_to_shoot', env, unit as never);
      }
    }
    if (truthy(flags.fell_back)) {
      // FactionAbilityManager.unit_has_adrenaline_junkies: false at 11e.
      if (!hasEffectFallBackAndShoot(unit, env)) return false;
    }
    if (truthy(flags.cannot_shoot)) {
      if (!(truthy(flags.fell_back) && hasEffectFallBackAndShoot(unit, env))) return false;
    }
    const td = unit.transport_data;
    if (isDict(td) && gdInt(td.firing_deck ?? 0) > 0) {
      if (arrOf(td.embarked_units).length > 0) {
        for (const eid of arrOf(td.embarked_units)) {
          const e = this.getUnit(gdStr(eid));
          if (Object.keys(e).length > 0 && !truthy(dictOf(e.flags).has_shot)) return true;
        }
      }
    }
    if (truthy(flags.in_engagement)) {
      if (this.unitHasPistolWeapons(unit)) return true;
      if (isMonsterOrVehicle(unit)) return true;
      // GODOT DEFECT D-VS-1 (copied; fix plan .llm/defect-fix-plan.md): an engaged unit shoots only with a [PISTOL]; an
      // 11e [CLOSE-QUARTERS] weapon (24.27: PISTOL is CLOSE-QUARTERS; e.g. the Orks' Slugga) does not count. Fixed (10.06
      // close-quarters shooting): any [CLOSE-QUARTERS] weapon or a codex close-quarters grant.
      if (!godotDefect(this.ctx, 'D-VS-1') && this.unitHasCloseQuartersWeapons(unit)) return true;
      return false;
    }
    for (const m of arrOf(unit.models)) if (truthy(m.alive ?? true)) return true;
    return false;
  }

  /** RulesEngine.get_unit_weapons(unit_id, board). */
  unitWeapons(unitId: string): { [modelId: string]: string[] } {
    return getUnitWeapons(unitId, this.state, loadoutOf(this.ctx));
  }

  /** _unit_has_pistol_weapons -> RulesEngine.unit_has_pistol_weapons. */
  unitHasPistolWeapons(unit: Dict): boolean {
    const id = this.unitIdOf(unit);
    if (id === '') return false;
    const uw = this.unitWeapons(id);
    for (const mid of Object.keys(uw)) for (const wid of uw[mid]) if (isPistolWeapon(wid, this.state, this.env.tables)) return true;
    return false;
  }

  /** Fixed D-VS-1 (not in Godot): any [CLOSE-QUARTERS] / [PISTOL] weapon, a codex weapon grant, or a unit-wide grant (10.06). */
  unitHasCloseQuartersWeapons(unit: Dict): boolean {
    const id = this.unitIdOf(unit);
    if (id === '') return false;
    const t = this.targeting;
    if (codexAny(t.env, 'grants_close_quarters', unit as never)) return true;
    const uw = this.unitWeapons(id);
    for (const mid of Object.keys(uw)) {
      for (const wid of uw[mid]) {
        if (isCloseQuartersWeapon(wid, this.state, t)) return true;
        if (codexAny(t.env, 'weapon_gets_close_quarters', t.getWeaponProfile(wid, this.state) as never, unit as never)) return true;
      }
    }
    return false;
  }

  /** _unit_has_assault_weapons -> RulesEngine.unit_has_assault_weapons. */
  unitHasAssaultWeapons(unit: Dict): boolean {
    const id = this.unitIdOf(unit);
    if (id === '') return false;
    const uw = this.unitWeapons(id);
    for (const mid of Object.keys(uw)) for (const wid of uw[mid]) if (isAssaultWeapon(wid, this.state, this.env.tables)) return true;
    return false;
  }

  /** _can_unit_perform_action (ShootingPhase.gd:955). */
  canUnitPerformAction(unit: Dict): boolean {
    if (this.canUnitShoot(unit)) return true;
    const flags = dictOf(unit.flags);
    if (truthy(flags.advanced) && !truthy(flags.fell_back) && this.ctx.codex.anyOf('move_keeps_action_eligibility', ['CustodesDetachments'], { ctx: this.ctx, state: this.state }, unit as never)) {
      if (isUnitDestroyedCheck(unit)) return false;
      if (unit.embarked_in !== null && unit.embarked_in !== undefined) return false;
      const status = unit.status ?? 0;
      if (status != UnitStatus.DEPLOYED && status != UnitStatus.MOVED) return false;
      if (truthy(flags.has_shot) || truthy(flags.cannot_shoot)) return false;
      this.log(`Favoured Conservai (Emissaries Imperatus): ${gdStr(dictOf(unit.meta).name ?? '?')} may perform an action despite Advancing`);
      return true;
    }
    return false;
  }

  /** RulesEngine.get_eligible_targets(unit_id, board[, first_match_only]) (the PERF-LOS caches dropped). */
  eligibleTargets(unitId: string, firstMatchOnly = false): Dict {
    return getEligibleTargets(unitId, this.state, this.targeting, firstMatchOnly) as Dict;
  }

  /** _has_eligible_targets (ShootingPhase.gd:4920). */
  hasEligibleTargets(unitId: string): boolean {
    // Not memoised (rules/targeting-memo-cache.ts memoHasEligibleTargets): every get_available_actions
    // of a played game follows a write (a fresh epoch), so the memo never hit (perf tree 6: 0 of 1959).
    // = Object.keys(this.eligibleTargets(unitId, true)).length > 0, as an existence check with the
    // same logs (rules/targeting.ts hasEligibleTarget; W40K_ASSERT_HET=1 checks it on every call).
    if (hasEligibleTarget(unitId, this.state, this.targeting)) return true;
    if (this.hasThroatSlittas(unitId) && this.throatSlittasTargets(unitId).length > 0) return true;
    return false;
  }

  /** UnitAbilityManager.has_throat_slittas_ability (Ork datasheet ability). */
  hasThroatSlittas(unitId: string): boolean {
    for (const ab of arrOf(dictOf(this.getUnit(unitId).meta).abilities)) {
      const name = typeof ab === 'string' ? ab : gdStr(dictOf(ab).name ?? '');
      if (name === 'Throat Slittas') return true;
    }
    return false;
  }

  /** _get_throat_slittas_targets (Ork one-off, ShootingPhase.gd:6906). */
  throatSlittasTargets(unitId: string): Dict[] {
    return throatSlittasTargetsOrk(this.state, unitId);
  }

  /**
   * _resolve_throat_slittas (ShootingPhase.gd:6967) on the phase's persistent
   * _rng (`_rng.rng.randi_range`), then the shared tail of
   * _process_use_throat_slittas / the AI atomic SHOOT (has_shot, units_that_shot,
   * shooter state cleared).
   */
  resolveThroatSlittasFor(unitId: string): { changes: Change[]; result: Dict } {
    const L = this.L;
    // A Node made outside enter_phase has no saved _rng yet: make one as its field initializer would.
    const rng = L._rng === null ? this.ctx.seeds.make() : loadRng(L._rng);
    const r = resolveThroatSlittasOrk(this.state, unitId, rng);
    L._rng = saveRng(rng);
    for (const l of r.log) this.log(l);
    this.emit('throat_slittas_result', { unit_id: unitId, results: { unit_id: unitId, unit_name: r.unit_name, total_mortal_wounds: r.total_mortal_wounds, total_casualties: r.total_casualties, per_target: r.per_target } });
    const changes: Change[] = [...r.diffs, { op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }];
    L.units_that_shot.push(unitId);
    L.active_shooter_id = '';
    L.confirmed_assignments = [];
    L.resolution_state = {};
    L.pending_save_data = [];
    return { changes, result: r as unknown as Dict };
  }

  /** _validate_use_throat_slittas / _validate_decline_throat_slittas (ShootingPhase.gd:6828, 6837). */
  validateThroatSlittasDecision(action: Action): Validation {
    const unitId = gdStr(action.actor_unit_id ?? '');
    if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
    if (this.L.throat_slittas_pending_unit === '' || this.L.throat_slittas_pending_unit !== unitId) return { valid: false, errors: ['No Throat Slittas pending for this unit'] };
    return { valid: true, errors: [] };
  }

  /** _process_use_throat_slittas (ShootingPhase.gd:6846). */
  processUseThroatSlittas(action: Action): ProcessResult {
    const unitId = gdStr(action.actor_unit_id ?? '');
    this.debug(`║ P1-12: THROAT SLITTAS — ACTIVATED ${unitId}`);
    this.L.throat_slittas_pending_unit = '';
    const { changes, result } = this.resolveThroatSlittasFor(unitId);
    this.emit('shooting_resolved', { shooter_id: unitId, target_unit_id: '', casualties: gdInt(result.total_casualties ?? 0) });
    this.log(`Throat Slittas: ${gdStr(dictOf(this.getUnit(unitId).meta).name ?? unitId)} dealt ${gdInt(result.total_mortal_wounds ?? 0)} mortal wound(s) — unit cannot shoot`);
    return createResult(true, changes, 'Throat Slittas resolved');
  }

  /** _process_decline_throat_slittas (ShootingPhase.gd:6887): re-select, skipping the check. */
  processDeclineThroatSlittas(action: Action): ProcessResult {
    const unitId = gdStr(action.actor_unit_id ?? '');
    this.debug(`║ P1-12: THROAT SLITTAS — DECLINED ${unitId}`);
    this.L.throat_slittas_pending_unit = '';
    return this.processSelectShooter({ type: 'SELECT_SHOOTER', actor_unit_id: unitId, payload: { skip_throat_slittas_check: true } });
  }

  // ── 19.01 attached shooters (ShootingPhase.gd:994-1101) ───────────────

  /** shooting_actor_for (ShootingPhase.gd:994). */
  shootingActorFor(unitId: string): string {
    const bodyguardId = this.attachedBodyguardFor(unitId);
    if (bodyguardId === '') return unitId;
    const bodyguard = this.getUnit(bodyguardId);
    if (this.L.units_that_shot.includes(bodyguardId) || truthy(dictOf(bodyguard.flags).has_shot) || this.canUnitShoot(bodyguard)) return bodyguardId;
    return unitId;
  }

  /** _attached_bodyguard_for (ShootingPhase.gd:1006). */
  attachedBodyguardFor(unitId: string): string {
    const unit = this.getUnit(unitId);
    if (Object.keys(unit).length === 0) return '';
    const bodyguardId = attachedUnitTargetId(unitId, this.state);
    if (bodyguardId === unitId || (this.getUnit(bodyguardId).owner ?? -1) != (unit.owner ?? -2)) return '';
    return bodyguardId;
  }

  /** _attached_unit_ids (ShootingPhase.gd:1016). */
  attachedUnitIds(unitId: string): string[] {
    const head = attachedUnitTargetId(unitId, this.state);
    return attachedUnitComponentIds(head, this.state);
  }

  /** _normalize_attached_shooter (ShootingPhase.gd:1024). */
  normalizeAttachedShooter(action: Action): Action {
    if (!ATTACHED_SHOOTER_ACTIONS.includes(gdStr(action.type ?? ''))) return action;
    const unitId = gdStr(action.actor_unit_id ?? '');
    if (unitId === '') return action;
    const actorId = this.shootingActorFor(unitId);
    if (actorId === unitId) return action;
    const out = dup(action) as Action;
    out.actor_unit_id = actorId;
    if (gdStr(action.type ?? '') === 'SHOOT') {
      for (const a of arrOf(dictOf(out.payload).assignments)) {
        const bearers: string[] = [];
        for (const mid of arrOf(a.model_ids)) bearers.push(gdStr(mid).includes(':') ? gdStr(mid) : `${unitId}:${gdStr(mid)}`);
        a.model_ids = bearers;
      }
    }
    this.debug(`ShootingPhase: [19.01] ${gdStr(action.type)} for attached character ${unitId} routed to its bodyguard ${actorId} (one Attached unit, one activation)`);
    return out;
  }

  /** _mirror_shot_to_attached_group (ShootingPhase.gd:1047). */
  mirrorShotToAttachedGroup(shotBefore: string[]): Change[] {
    const out: Change[] = [];
    for (const shooterId of [...this.L.units_that_shot] as string[]) {
      if (shotBefore.includes(shooterId)) continue;
      for (const pid of this.attachedUnitIds(gdStr(shooterId))) {
        const partnerId = gdStr(pid);
        if (partnerId === gdStr(shooterId) || this.L.units_that_shot.includes(partnerId)) continue;
        this.L.units_that_shot.push(partnerId);
        out.push({ op: 'set', path: `units.${partnerId}.flags.has_shot`, value: true });
        this.debug(`ShootingPhase: [19.01] ${partnerId} shot as part of ${shooterId}'s Attached unit — marked as shot`);
      }
    }
    return out;
  }

  /** _mirror_action_to_attached_group (ShootingPhase.gd:1068). */
  mirrorActionToAttachedGroup(unitId: string, changes: Change[]): Change[] {
    const out: Change[] = [];
    const prefix = `units.${unitId}.flags.`;
    for (const pid of this.attachedUnitIds(unitId)) {
      const partnerId = gdStr(pid);
      if (partnerId === unitId) continue;
      if (!this.L.units_that_shot.includes(partnerId)) this.L.units_that_shot.push(partnerId);
      if (this.L.active_shooter_id === partnerId) {
        this.L.active_shooter_id = '';
        this.L.pending_assignments = [];
        this.L.confirmed_assignments = [];
      }
      for (const c of changes) {
        const path = gdStr(c.path ?? '');
        if (!path.startsWith(prefix)) continue;
        const flag = path.substring(prefix.length);
        if (flag === 'performing_action' || flag === 'action_started_turn') continue;
        out.push({ op: (c.op ?? 'set') as 'set', path: `units.${partnerId}.flags.${flag}`, value: c.value } as Change);
      }
      this.debug(`ShootingPhase: ${partnerId} is attached to acting unit ${unitId} — it gives up shooting too (19.01)`);
    }
    return out;
  }

  /** _attached_group_has_shot (ShootingPhase.gd:1094). */
  attachedGroupHasShot(unitId: string): boolean {
    const units = dictOf(this.state.units);
    for (const pid of this.attachedUnitIds(unitId)) {
      if (this.L.units_that_shot.includes(gdStr(pid))) return true;
      if (gdStr(pid) !== unitId && truthy(dictOf(dictOf(units[gdStr(pid)]).flags).has_shot)) return true;
    }
    return false;
  }

  // ── kill hook (ShootingPhase.gd:280-468) ──────────────────────────────

  /** _check_kill_diffs + transport destruction + Deadly Demise (src/damage/destruction.ts, the Shooting copy). */
  checkKillDiffs(changes: readonly unknown[]): void {
    if (killedUnitIds(changes).length === 0) return;
    const w = this.w;
    const smm = secondaryMissions(this.ctx);
    const smmEvents: unknown[] = [];
    const reportSecondary = (unitId: string, state: Dict): Change[] => {
      const r = smm.check_and_report_unit_destroyed(this.ctx, state, unitId);
      smmEvents.push(...r.events);
      return r.changes;
    };
    // The cascade applies its writes to the state it is given and reads them
    // back (Godot: PhaseManager.apply_state_changes mid-scan): run it on a
    // scratch copy, then apply the same writes, in order, through the tx.
    const scratch = snapshotSharingStatic(this.state); // history / board shared: the cascade never writes them (core/shared-snapshot.ts, AI2)
    const res = checkKillDiffs({ ctx: this.ctx, state: scratch }, changes, {
      reported: this.L._kill_reported_units as { [id: string]: boolean },
      forgetRevived: true,
      currentPlayer: this.currentPlayer(),
      holdDeadlyDemise: (unitId: string) => windowHoldDeadlyDemise(w, unitId),
      reportSecondary,
      phaseName: 'ShootingPhase',
      // 18.05 emergency disembark set-up: Measurement.model_overlaps_any_wall (walls + 11e solid-terrain endpoints)
      transport: { terrainBlocks: (m: Dict, kw: readonly unknown[]) => modelOverlapsAnyWall(this.ctx, scratch, m, coercePos(m.position), Number(m.rotation ?? 0), kw) },
    });
    this.applyNow(res.diffs, 'kill_scan');
    for (const line of res.log) this.log(line);
    for (const e of res.events) this.tx.emit({ type: 'phase_signal', name: e.kind, data: e });
    for (const e of smmEvents) this.tx.emit(e as never);
  }

  /** _resolve_deadly_demise_if_applicable for a unit_destroyed window that closed (the scan's own path otherwise). */
  resolveDeadlyDemiseAfterWindow(unitId: string): void {
    // Re-run the kill scan's Deadly Demise step for one released unit.
    const synthetic = [{ op: 'set', path: `units.${unitId}.models.0.alive`, value: false }];
    const reported = this.L._kill_reported_units as Dict;
    const was = reported[unitId];
    delete reported[unitId];
    try {
      this.checkKillDiffs(synthetic);
    } finally {
      if (was) reported[unitId] = was;
    }
  }

  // ── validate (ShootingPhase.gd:529) ──────────────────────────────────

  validate(actionIn: Action): Validation {
    const action = this.normalizeAttachedShooter(actionIn);
    const type = gdStr(action.type ?? '');
    const gate = this.ork11eValidateReactiveMoveGate(action);
    if (gate !== null) return gate;
    const L = this.L;
    if (L.pending_save_data.length > 0 && SAVE_LOCKED_ACTIONS.includes(type)) {
      const first = dictOf(L.pending_save_data[0]);
      const lockedTarget = gdStr(first.target_unit_name ?? first.target_unit_id ?? 'the target');
      this.debug(`ShootingPhase: rejecting ${type} — ${L.pending_save_data.length} save batch(es) still pending for ${lockedTarget}`);
      return { valid: false, errors: [`Saves are still pending for ${lockedTarget} — resolve them before ${type}`] };
    }
    // GODOT DEFECT Y4-20 (copied; see REACTIVE_LOCKED_ACTIONS). Fixed (switch off): wait for the defender's answer.
    if (!godotDefect(this.ctx, 'Y4-20') && L.awaiting_reactive_stratagem && REACTIVE_LOCKED_ACTIONS.includes(type)) {
      return { valid: false, errors: [`Waiting for the defender's stratagem decision — ${type} after it`] };
    }
    switch (type) {
      case 'SELECT_SHOOTER': return this.validateSelectShooter(action);
      case 'ASSIGN_TARGET': return this.validateAssignTarget(action);
      case 'CLEAR_ASSIGNMENT': return gdStr(payloadOf(action).weapon_id ?? '') === '' ? { valid: false, errors: ['Missing weapon_id'] } : { valid: true, errors: [] };
      case 'CLEAR_ALL_ASSIGNMENTS': return { valid: true, errors: [] };
      case 'CONFIRM_TARGETS': return this.validateConfirmTargets();
      case 'RESOLVE_SHOOTING':
        if (L.confirmed_assignments.length === 0) return { valid: false, errors: ['No confirmed targets to resolve'] };
        // GODOT DEFECT Y4-13 (copied; fix plan .llm/defect-fix-plan.md): _validate_resolve_shooting accepts it at the sequential pause (re-rolls the attack).
        // Fixed: refused there (04.03 each weapon attacks once; 15.02 is the only full re-roll).
        if (!godotDefect(this.ctx, 'Y4-13') && atSequentialPause(L)) return { valid: false, errors: ['The weapons are already resolving — continue to the next weapon or complete shooting'] };
        // GODOT DEFECT Y4-16 (copied; fix plan .llm/defect-fix-plan.md): accepted mid-sequence (a staged hit / wound pause too):
        // it re-resolves the attack, the unit is not marked shot and can SHOOT again. Fixed: refused while a weapon sequence
        // is under way (10.02: a unit is selected to shoot once; 04.03 each weapon makes its attacks once).
        if (!godotDefect(this.ctx, 'Y4-16') && sequenceUnderway(L)) return { valid: false, errors: ['The weapons are already resolving — continue the sequence or complete shooting'] };
        return { valid: true, errors: [] };
      case 'RESOLVE_WEAPON_SEQUENCE': return this.validateResolveWeaponSequence(action);
      case 'CANCEL_WEAPON_ORDER': return this.validateCancelWeaponOrder();
      case 'SKIP_UNIT': return gdStr(action.actor_unit_id ?? '') === '' ? { valid: false, errors: ['Missing actor_unit_id'] } : { valid: true, errors: [] };
      case 'END_SHOOTING': return { valid: true, errors: [] };
      case 'SHOOT': return this.validateShoot(action);
      case 'APPLY_SAVES': return this.validateApplySaves(action);
      case 'ALLOCATE_SAVES': return this.validateAllocateSaves(action);
      case 'CONTINUE_SEQUENCE': return this.validateContinueSequence(action);
      case 'CONTINUE_TO_WOUNDS':
      case 'CONTINUE_TO_SAVES':
      case 'USE_SHOOTING_REROLL':
      case 'FAST_FINISH_SHOOTING':
        return this.validateStagedContinue(action);
      case 'COMPLETE_SHOOTING_FOR_UNIT': return this.validateCompleteShootingForUnit(action);
      case 'USE_REACTIVE_STRATAGEM': return this.validateUseReactiveStratagem(action);
      case 'DECLINE_REACTIVE_STRATAGEM': return L.awaiting_reactive_stratagem ? { valid: true, errors: [] } : { valid: false, errors: ['Not waiting for reactive stratagem decision'] };
      case 'USE_GRENADE_STRATAGEM': return this.validateUseGrenadeStratagem(action);
      case 'USE_STRATAGEM': return this.validateUseStratagem(action);
      case 'USE_THROAT_SLITTAS':
      case 'DECLINE_THROAT_SLITTAS':
        return this.validateThroatSlittasDecision(action);
      case 'PERFORM_SECONDARY_ACTION': return this.validatePerformSecondaryAction(action);
      case 'START_ACTION': return this.validateStartAction(action);
      case 'BURN_OBJECTIVE': return this.validateBurnObjective(action);
      case 'PERFORM_RITUAL_ACTION': return this.validatePerformRitualAction(action);
      case 'PERFORM_TERRAFORM_ACTION': return this.validatePerformTerraformAction(action);
      case 'USE_SWIFT_AS_THE_EAGLE':
      case 'DECLINE_SWIFT_AS_THE_EAGLE':
        return I.validateSwiftAsTheEagle(this);
      case 'END_MOVEMENT': return { valid: true };
      // The FiringDeckDialog's choice as an action (unreachable in Godot: the plan is always 'auto').
      case 'FIRING_DECK_SELECT': return FD.validateFiringDeckSelect(this, action);
      default: return { valid: false, errors: ['Unknown action type: ' + type] };
    }
  }

  /** _ork11e_validate_reactive_move_gate (ShootingPhase.gd:5593): its own actions, and nothing else while it is in progress. */
  ork11eValidateReactiveMoveGate(action: Action): Validation | null {
    const t = gdStr(action.type ?? '');
    const fu = dictOf(this.L._ork11e_followup);
    const inProgress = Object.keys(fu).length > 0;
    if (t.startsWith('ORK11E_REACTIVE_MOVE_')) {
      if (!inProgress) return { valid: false, errors: ['No reactive move is in progress'] };
      if (Object.prototype.hasOwnProperty.call(action, 'player') && gdInt(action.player ?? 0) !== gdInt(fu.player)) {
        return { valid: false, errors: [`Player ${gdInt(fu.player)} is making this move, not Player ${gdInt(action.player ?? 0)}`] };
      }
      if (t === 'ORK11E_REACTIVE_MOVE_REROLL' && !(gdStr(fu.kind) === 'surge' && !!fu.reroll_allowed && !fu.rerolled)) return { valid: false, errors: ['The D6 cannot be re-rolled'] };
      if (!ORK11E_REACTIVE_MOVE_ACTIONS.includes(t)) return { valid: false, errors: ['Unknown action type: ' + t] };
      return { valid: true, errors: [] };
    }
    if (inProgress && !t.startsWith('DEBUG_')) {
      return { valid: false, errors: [`Waiting for Player ${gdInt(fu.player)} to finish the ${gdStr(fu.kind)} move (${gdStr(fu.source)})`] };
    }
    return null;
  }

  /** _validate_select_shooter (ShootingPhase.gd:781). */
  validateSelectShooter(action: Action): Validation {
    const unitId = gdStr(action.actor_unit_id ?? '');
    if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
    const unit = this.getUnit(unitId);
    if (Object.keys(unit).length === 0) return { valid: false, errors: ['Unit not found'] };
    if ((unit.owner ?? 0) != this.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };
    const types = availableShootingTypes(unitId, this.state, this.targeting);
    if (types.length === 0) {
      const why = getShootingType('normal')!.eligible(unitId, this.state, this.targeting);
      return { valid: false, errors: ['No shooting type selectable (10.02): ' + gdStr(why.reasons)] };
    }
    if (this.L.units_that_shot.includes(unitId)) return { valid: false, errors: ['Unit has already shot this phase'] };
    if (!this.hasEligibleTargets(unitId)) {
      this.debug(`ShootingPhase: P3-96 Unit ${unitId} cannot be selected to shoot — no eligible targets`);
      return { valid: false, errors: ['Unit has no eligible targets to shoot'] };
    }
    return { valid: true, errors: [] };
  }

  /** _validate_shoot (ShootingPhase.gd:1138). */
  validateShoot(action: Action): Validation {
    if (this.L.units_that_shot.includes(gdStr(action.actor_unit_id ?? ''))) return { valid: false, errors: ['Unit has already shot this phase'] };
    return validateShoot(action, this.state, this.targeting);
  }

  // ── process (ShootingPhase.gd:615-780) ──────────────────────────────

  /** process_action: 19.01 routing + mirroring around the windows wrapper. */
  process(actionIn: Action): ProcessResult {
    const action = this.normalizeAttachedShooter(actionIn);
    const shotBefore = [...this.L.units_that_shot] as string[];
    const result = this.processActionWithWindows(action);
    if (result.success) {
      const mirrored = this.mirrorShotToAttachedGroup(shotBefore);
      if (mirrored.length > 0) result.changes = [...((result.changes ?? []) as Change[]), ...mirrored];
    }
    return result;
  }

  /** _process_action_with_windows (ShootingPhase.gd:629). */
  processActionWithWindows(action: Action): ProcessResult {
    const L = this.L;
    const aType = gdStr(action.type ?? '');
    if (aType === 'ASSIGN_TARGET' && this.stsDeferredHoldActive()) {
      L._sts_held_actions.push(dup(action));
      this.log(`[StratagemWindow] ASSIGN_TARGET held until the unit_selected_to_shoot decision (${L._sts_held_actions.length} held)`);
      return createResult(true, [], '', { stratagem_window_pending: true });
    }
    if (aType.startsWith('ORK11E_REACTIVE_MOVE_')) return this.ork11eProcessReactiveMoveAction(action);
    if (aType === 'SELECT_SHOOTER' || aType === 'SHOOT') this.ork11eBeginShotTracking(gdStr(action.actor_unit_id ?? ''));
    if (aType === 'SELECT_SHOOTER') this.stsNoteSelection(action);
    else if (STS_DEFERRED_TRIGGERS.includes(aType) && this.stsDeferredWindowDue(action)) {
      const stsUnit = gdStr(L._sts_window_deferred_unit);
      L._sts_window_deferred_unit = '';
      L._sts_window_handled_unit = stsUnit;
      this.log(`[StratagemWindow] ${stsUnit} was auto-selected — unit_selected_to_shoot opens before the player's first ${aType}`);
      const sts = this.openSelectedToShootWindow(stsUnit, { type: 'SELECT_SHOOTER', actor_unit_id: stsUnit }, action);
      if (sts.paused) return createResult(true, sts.diffs, '', { stratagem_window_pending: true });
      if (sts.diffs.length > 0) {
        L._sts_window_used_unit = stsUnit;
        const stsShotBefore = L.units_that_shot.length;
        let stsResult = this.processActionDispatch(action);
        if (stsResult.success) {
          stsResult.changes = [...sts.diffs, ...((stsResult.changes ?? []) as Change[])];
          this.ork11eQueuePostShot(aType, stsShotBefore, stsResult);
          stsResult = this.ork11eRunPostShotWindows(stsResult);
        }
        return stsResult;
      }
    }
    const shotBefore = L.units_that_shot.length;
    let result = this.processActionDispatch(action);
    if (result.success) {
      this.ork11eQueuePostShot(aType, shotBefore, result);
      result = this.ork11eRunPostShotWindows(result);
    }
    return result;
  }

  /** _process_action_dispatch (ShootingPhase.gd:670). */
  processActionDispatch(action: Action): ProcessResult {
    this.debug('ShootingPhase: process_action CALLED');
    const type = gdStr(action.type ?? '');
    switch (type) {
      case 'SELECT_SHOOTER': return this.processSelectShooter(action);
      case 'ASSIGN_TARGET': return this.processAssignTarget(action);
      case 'CLEAR_ASSIGNMENT': return this.processClearAssignment(action);
      case 'CLEAR_ALL_ASSIGNMENTS':
        this.L.pending_assignments = [];
        this.log('Cleared all weapon assignments');
        return createResult(true, []);
      case 'CONFIRM_TARGETS': return this.processConfirmTargets(action);
      case 'RESOLVE_SHOOTING': return this.processResolveShooting(action);
      case 'RESOLVE_WEAPON_SEQUENCE': return this.processResolveWeaponSequence(action);
      case 'CANCEL_WEAPON_ORDER': return this.processCancelWeaponOrder();
      case 'SKIP_UNIT': return this.processSkipUnit(action);
      case 'END_SHOOTING': return this.processEndShooting();
      case 'SHOOT': return this.mergeStsCarryDiffs(this.processShoot(action));
      case 'APPLY_SAVES': return this.processApplySaves(action);
      case 'ALLOCATE_SAVES': return this.processAllocateSaves(action);
      case 'CONTINUE_SEQUENCE': return this.processContinueSequence(action);
      case 'CONTINUE_TO_WOUNDS': return this.stagedContinueToWounds();
      case 'CONTINUE_TO_SAVES': return this.stagedContinueToSaves();
      case 'USE_SHOOTING_REROLL': return this.processUseShootingReroll(action);
      case 'FAST_FINISH_SHOOTING': return this.processFastFinishShooting();
      case 'COMPLETE_SHOOTING_FOR_UNIT': return this.processCompleteShootingForUnit(action);
      case 'USE_REACTIVE_STRATAGEM': return this.processUseReactiveStratagem(action);
      case 'DECLINE_REACTIVE_STRATAGEM': return this.processDeclineReactiveStratagem(action);
      case 'USE_GRENADE_STRATAGEM': return this.processUseGrenadeStratagem(action);
      case 'USE_STRATAGEM': return this.processUseStratagem(action);
      case 'USE_THROAT_SLITTAS': return this.processUseThroatSlittas(action);
      case 'DECLINE_THROAT_SLITTAS': return this.processDeclineThroatSlittas(action);
      case 'PERFORM_SECONDARY_ACTION': return this.processPerformSecondaryAction(action);
      case 'START_ACTION': return this.processStartAction(action);
      case 'BURN_OBJECTIVE': return this.processBurnObjective(action);
      case 'PERFORM_RITUAL_ACTION': return this.processPerformRitualAction(action);
      case 'PERFORM_TERRAFORM_ACTION': return this.processPerformTerraformAction(action);
      case 'USE_SWIFT_AS_THE_EAGLE': return I.processUseSwiftAsTheEagle(this);
      case 'DECLINE_SWIFT_AS_THE_EAGLE': return I.processDeclineSwiftAsTheEagle(this);
      case 'END_MOVEMENT':
        return createResult(true, [], '');
      case 'FIRING_DECK_SELECT':
        return FD.firingDeckModelsSelected(this, gdStr(action.actor_unit_id ?? ''), arrOf(payloadOf(action).selected_weapons) as never);
      default:
        return createResult(false, [], 'Unknown action type: ' + type);
    }
  }

  // ── selection + the unit_selected_to_shoot window (ShootingPhase.gd:1221-1495) ──

  /** _process_select_shooter (ShootingPhase.gd:1221). */
  processSelectShooter(action: Action): ProcessResult {
    const L = this.L;
    const unitId = gdStr(action.actor_unit_id ?? '');
    const payload = payloadOf(action);
    const stsAuto = truthy(payload.auto_selected ?? false);
    if (L._sts_window_handled_unit !== unitId && !(stsAuto && L._sts_window_deferred_unit === unitId)) {
      L._sts_window_handled_unit = unitId;
      L._sts_window_deferred_unit = '';
      const sts = this.openSelectedToShootWindow(unitId, action);
      if (sts.paused) {
        L.active_shooter_id = unitId;
        return createResult(true, sts.diffs, '', { stratagem_window_pending: true });
      }
      if (sts.diffs.length > 0) {
        L._sts_window_used_unit = unitId;
        const cont = this.processSelectShooter(action);
        if (hasKey(payload, '_sts_atomic_action')) {
          L._sts_carry_diffs.push(...sts.diffs);
          return cont;
        }
        cont.changes = [...sts.diffs, ...((cont.changes ?? []) as Change[])];
        return cont;
      }
    }
    L.active_shooter_id = unitId;
    L.pending_assignments = [];
    L.confirmed_assignments = [];
    L.active_shooting_type = '';
    const types = availableShootingTypes(unitId, this.state, this.targeting);
    const requested = gdStr(payload.shooting_type ?? '');
    if (requested !== '' && types.includes(requested)) L.active_shooting_type = requested;
    else if (requested !== '' && !types.includes(requested)) {
      this.log(`[11e] Requested shooting type '${requested}' not selectable for ${unitId} (available: ${gdStr(types)})`);
      L.active_shooting_type = types.length > 0 ? types[0] : '';
    } else if (types.length > 0) L.active_shooting_type = types[0];
    this.log(`[11e] ${unitId} shoots with type: ${L.active_shooting_type} (available: ${gdStr(types)})`);
    L._targets_hit_by_shooter = {};
    // FactionAbilityManager.process_try_dat_button(unit_id, "ranged"): 10e only (returns at 11e).
    const unit = this.getUnit(unitId);
    const td = unit.transport_data;
    if (isDict(td) && gdInt(td.firing_deck ?? 0) > 0) {
      const eligibleEmbarked: string[] = [];
      for (const eid of arrOf(td.embarked_units)) {
        const embarked = this.getUnit(gdStr(eid));
        if (Object.keys(embarked).length > 0 && !truthy(dictOf(embarked.flags).has_shot)) eligibleEmbarked.push(gdStr(eid));
      }
      if (eligibleEmbarked.length > 0) {
        const plan = this.computeFiringDeckPlan(unitId, eligibleEmbarked);
        if (gdStr(plan.mode ?? 'dialog') === 'dialog') {
          // call_deferred("_show_firing_deck_dialog"): the UI's prompt.
          this.emit('firing_deck_selection_required', { transport_id: unitId, eligible_embarked: eligibleEmbarked, dialog: FD.firingDeckDialogSetup(this, unitId) });
          this.log(`Selected transport ${gdStr(dictOf(unit.meta).name ?? unitId)} - choosing firing deck models`);
          return createResult(true, [], '', { firing_deck_selection_required: true, transport_id: unitId });
        }
        const loans = arrOf(plan.loans);
        if (loans.length > 0) {
          this.applyFiringDeckLoan(unitId, loans);
          const fdTargets = this.eligibleTargets(unitId);
          this.emit('unit_selected_for_shooting', { unit_id: unitId });
          this.emit('targets_available', { unit_id: unitId, eligible_targets: fdTargets });
          this.log(`Firing deck auto-resolved for ${gdStr(dictOf(unit.meta).name ?? unitId)}: ${loans.length} weapon(s) loaned (no choice to make)`);
          return createResult(true, []);
        }
        this.log(`Transport ${gdStr(dictOf(unit.meta).name ?? unitId)}: no firing-deck-eligible embarked weapons; shooting its own guns`);
      }
    }
    if (!truthy(payload.skip_throat_slittas_check ?? false)) {
      if (this.hasThroatSlittas(unitId)) {
        const tsTargets = this.throatSlittasTargets(unitId);
        if (tsTargets.length > 0) {
          this.debug(`ShootingPhase: P1-12 Throat Slittas: Unit ${unitId} has enemies within 9" — prompting`);
          L.throat_slittas_pending_unit = unitId;
          this.emit('throat_slittas_available', { unit_id: unitId, player: this.currentPlayer(), eligible_targets: tsTargets });
          this.log(`Throat Slittas available for ${gdStr(dictOf(unit.meta).name ?? unitId)} — awaiting decision`);
          return createResult(true, [], 'Throat Slittas available', { throat_slittas_available: true, unit_id: unitId, eligible_targets: tsTargets });
        }
      }
    }
    const eligible = this.eligibleTargets(unitId);
    this.emit('unit_selected_for_shooting', { unit_id: unitId });
    this.emit('targets_available', { unit_id: unitId, eligible_targets: eligible });
    this.log(`Selected ${gdStr(dictOf(unit.meta).name ?? unitId)} for shooting`);
    return createResult(true, []);
  }

  /** _open_selected_to_shoot_window (ShootingPhase.gd:1349). */
  openSelectedToShootWindow(unitId: string, action: Action, deferredAction: Dict = {}): { paused: boolean; diffs: Change[] } {
    const payload = payloadOf(action);
    const atomic = payload._sts_atomic_action;
    const stsCtx: Dict = { phase: 'shooting', unit_id: unitId };
    if (isDict(atomic) && Object.keys(atomic).length > 0) {
      const planned: string[] = [];
      const plannedBearers: string[] = [];
      for (const a of arrOf(dictOf(atomic.payload).assignments)) {
        const tid = gdStr(a.target_unit_id ?? '');
        if (tid !== '' && !planned.includes(tid)) planned.push(tid);
        for (const mid of arrOf(a.model_ids)) if (!plannedBearers.includes(gdStr(mid))) plannedBearers.push(gdStr(mid));
      }
      stsCtx.planned_target_unit_ids = planned;
      stsCtx.planned_bearer_ids = plannedBearers;
    }
    const resumeCtx: Dict = { unit_id: unitId, select_action: dup(action) };
    if (isDict(atomic) && Object.keys(atomic).length > 0) resumeCtx.atomic_action = dup(atomic);
    if (Object.keys(deferredAction).length > 0) resumeCtx.deferred_action = dup(deferredAction);
    const decider = this.currentPlayer();
    const w = this.w;
    if (openStratagemWindows(w, [{ player: decider, window_id: 'unit_selected_to_shoot', ctx: stsCtx }], '_resume_after_selected_to_shoot_window', resumeCtx)) {
      this.log(`Waiting for Player ${decider}'s unit_selected_to_shoot stratagem decision for ${unitId}`);
      return { paused: true, diffs: consumeWindowDiffs(w) };
    }
    return { paused: false, diffs: consumeWindowDiffs(w) };
  }

  /** _resume_after_selected_to_shoot_window (ShootingPhase.gd:1383). */
  resumeAfterSelectedToShootWindow(rctx: Dict, windowResult: Dict): ProcessResult {
    const L = this.L;
    const unitId = gdStr(rctx.unit_id ?? '');
    L._sts_window_handled_unit = unitId;
    L._sts_window_deferred_unit = '';
    if (truthy(windowResult.used ?? false)) L._sts_window_used_unit = unitId;
    const deferred = rctx.deferred_action;
    if (isDict(deferred) && Object.keys(deferred).length > 0) {
      const dv = this.validate(deferred as Action);
      if (!dv.valid) {
        const derrs = dv.errors ?? [];
        return createResult(false, [], `${gdStr(deferred.type ?? '')} after the stratagem window: ${derrs.length > 0 ? derrs.join(', ') : 'not allowed'}`);
      }
      this.log(`[StratagemWindow] unit_selected_to_shoot closed — applying the held ${gdStr(deferred.type ?? '')} for ${unitId}`);
      const dres = this.processActionDispatch(deferred as Action);
      const held = L._sts_held_actions as Dict[];
      L._sts_held_actions = [];
      for (const h of held) {
        if (!dres.success) break;
        const hv = this.validate(h as Action);
        if (!hv.valid) {
          this.log(`[StratagemWindow] held ${gdStr(h.type ?? '')} dropped after the window: ${gdStr(hv.errors ?? [])}`);
          continue;
        }
        const hres = this.processActionDispatch(h as Action);
        if (hres.success) dres.changes = [...((dres.changes ?? []) as Change[]), ...((hres.changes ?? []) as Change[])];
      }
      return dres;
    }
    const atomic = rctx.atomic_action;
    if (isDict(atomic) && Object.keys(atomic).length > 0) return this.mergeStsCarryDiffs(this.processShoot(atomic as Action));
    let select = rctx.select_action;
    if (!isDict(select) || Object.keys(select).length === 0) select = { type: 'SELECT_SHOOTER', actor_unit_id: unitId };
    return this.processSelectShooter(select as Action);
  }

  /** _sts_deferred_hold_active (ShootingPhase.gd:1425). */
  stsDeferredHoldActive(): boolean {
    if (!hasPendingStratagemWindow(this.state)) return false;
    if (gdStr(getPendingStratagemWindow(this.state).window_id ?? '') !== 'unit_selected_to_shoot') return false;
    const rctx = winBase(this.state)._window_resume_ctx;
    return isDict(rctx) && hasKey(rctx, 'deferred_action');
  }

  /** sts_window_held_action_type (ShootingPhase.gd:1439). */
  stsWindowHeldActionType(): string {
    const rctx = winBase(this.state)._window_resume_ctx;
    if (!isDict(rctx)) return '';
    const held = rctx.deferred_action;
    if (!isDict(held) || Object.keys(held).length === 0) return '';
    return gdStr(held.type ?? '');
  }

  /** _sts_note_selection (ShootingPhase.gd:1458). */
  stsNoteSelection(action: Action): void {
    const L = this.L;
    const selUid = gdStr(action.actor_unit_id ?? '');
    if (truthy(payloadOf(action).auto_selected ?? false)) {
      L._sts_window_deferred_unit = L._sts_window_handled_unit !== selUid ? selUid : '';
      if (L._sts_window_deferred_unit !== '') this.log(`[StratagemWindow] ${selUid} auto-selected — unit_selected_to_shoot deferred to the player's first action with it`);
      return;
    }
    L._sts_window_deferred_unit = '';
    if (selUid !== '' && L._sts_window_handled_unit === selUid && L._sts_window_used_unit !== selUid && L.active_shooter_id === selUid) L._sts_window_handled_unit = '';
    if (L._sts_window_used_unit !== selUid) L._sts_window_used_unit = '';
  }

  /** _sts_deferred_window_due (ShootingPhase.gd:1474). */
  stsDeferredWindowDue(action: Action): boolean {
    const L = this.L;
    if (L._sts_window_deferred_unit === '') return false;
    if (L.active_shooter_id !== L._sts_window_deferred_unit || L._sts_window_handled_unit === L._sts_window_deferred_unit) {
      L._sts_window_deferred_unit = '';
      return false;
    }
    if (gdStr(action.type ?? '') === 'ASSIGN_TARGET' && truthy(payloadOf(action).auto_assigned ?? false)) return false;
    return true;
  }

  /** _merge_sts_carry_diffs (ShootingPhase.gd:1486). */
  mergeStsCarryDiffs(result: ProcessResult): ProcessResult {
    const L = this.L;
    if (L._sts_carry_diffs.length === 0) return result;
    const carried = L._sts_carry_diffs as Change[];
    L._sts_carry_diffs = [];
    if (result.success) result.changes = [...carried, ...((result.changes ?? []) as Change[])];
    return result;
  }

  // ── skip / end ───────────────────────────────────────────────────────

  /** _process_skip_unit (ShootingPhase.gd:2150). */
  processSkipUnit(action: Action): ProcessResult {
    const L = this.L;
    const unitId = gdStr(action.actor_unit_id ?? '');
    L.units_that_shot.push(unitId);
    const changes: Change[] = [{ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true }];
    if (L.active_shooter_id === unitId) {
      L.active_shooter_id = '';
      L.pending_assignments = [];
      L.confirmed_assignments = [];
    }
    this.log(`Skipped shooting for ${this.unitName(unitId)}`);
    return createResult(true, changes);
  }

  /** _process_end_shooting (ShootingPhase.gd:2926): emits phase_completed inside the action. */
  processEndShooting(): ProcessResult {
    const L = this.L;
    if (L.active_shooter_id !== '') {
      L._targets_hit_by_shooter = {};
      L.active_shooter_id = '';
    }
    this.log('Ending Shooting Phase');
    this.flush();
    completePhase(this.ctx, this.state, this.tx);
    return createResult(true, []);
  }

  /** _should_complete_phase (ShootingPhase.gd:6405). */
  shouldComplete(): boolean {
    for (const [unitId, unit] of this.unitsForPlayer(this.currentPlayer())) {
      if (this.canUnitShoot(unit) && !this.L.units_that_shot.includes(unitId)) return false;
    }
    return true;
  }

  /**
   * Replay only: _should_complete_phase from the hashed state alone — every
   * SHOOT / SKIP_UNIT writes units.<id>.flags.has_shot as it appends to
   * units_that_shot, so a segment entered from Godot's state (no phase
   * members) can tell whether the last recorded action completed the phase.
   */
  shouldCompleteFromFlags(): boolean {
    for (const [, unit] of this.unitsForPlayer(this.currentPlayer())) {
      if (this.canUnitShoot(unit) && !truthy(dictOf(unit.flags).has_shot ?? false)) return false;
    }
    return true;
  }

  // ── the AI atomic SHOOT (ShootingPhase.gd:2935-3822) ─────────────────

  /** _process_shoot (ShootingPhase.gd:2935). */
  processShoot(action: Action): ProcessResult {
    const L = this.L;
    const unitId = gdStr(action.actor_unit_id ?? '');
    const psSeed = gdInt(payloadOf(action).rng_seed ?? -1);
    this.debug(`║ AI SHOOT (atomic): Starting for unit ${unitId}`);
    const select = this.processSelectShooter({ type: 'SELECT_SHOOTER', actor_unit_id: unitId, payload: { skip_throat_slittas_check: true, _sts_atomic_action: action } });
    if (!select.success) return select;
    if (truthy(select.stratagem_window_pending ?? false)) return select;
    // P1-12: the AI always uses Throat Slittas when enemies are within 9" (ShootingPhase.gd:2958).
    if (this.hasThroatSlittas(unitId) && this.throatSlittasTargets(unitId).length > 0) {
      this.debug(`║ AI SHOOT: P1-12 Throat Slittas — auto-activating for ${unitId}`);
      const { changes, result } = this.resolveThroatSlittasFor(unitId);
      return createResult(true, changes, 'Throat Slittas resolved', { throat_slittas: true, mortal_wounds: result.total_mortal_wounds, casualties: result.total_casualties });
    }
    const merged = new Map<string, Dict>();
    for (const assignment of expandGunCopies(arrOf(payloadOf(action).assignments) as Dict[], unitId, this.state)) {
      const key = gdStr(assignment.weapon_id ?? '') + '_' + gdStr(assignment.target_unit_id ?? '');
      if (merged.has(key)) {
        const existing = merged.get(key)!;
        const ids = arrOf(existing.model_ids);
        for (const mid of arrOf(assignment.model_ids)) if (assignment.counted || !ids.includes(mid)) ids.push(mid);
        existing.model_ids = ids;
      } else merged.set(key, dup(assignment));
    }
    L.confirmed_assignments = [...merged.values()];
    L.pending_assignments = [];
    this.log(`AI: Confirmed ${L.confirmed_assignments.length} weapon assignments for ${unitId}`);
    const ug = this.ork11eUgOnTargetsConfirmed(unitId, psSeed, true);
    const reactive = this.checkReactiveStratagems();
    // GODOT DEFECT R1-6 (copied; fix plan .llm/defect-fix-plan.md): the shooting reactive window opens only for a human defender (AI defenders never get it).
    // Fixed (switch off): any defender gets it (the codex WHEN "when an enemy unit targets a friendly unit" holds
    // whoever plays the defender); an AI defender answers through its driver (awaiting_reactive_stratagem).
    if (truthy(reactive.has_opportunities) && (!godotDefect(this.ctx, 'R1-6') || this.isPlayerHuman(gdInt(reactive.defending_player)))) {
      L.awaiting_reactive_stratagem = true;
      L.resolution_state = { phase: 'awaiting_reactive_stratagem', ai_atomic: true, ai_action: dup(action), assignments: dup(L.confirmed_assignments) };
      this.log('AI attack declared — opponent may use reactive stratagems...');
      this.emit('reactive_stratagem_opportunity', { defending_player: reactive.defending_player, available_stratagems: reactive.available_stratagems, target_unit_ids: reactive.target_unit_ids });
      return createResult(true, ug.diffs, 'Awaiting defender stratagem decision', {
        reactive_stratagem_opportunity: true,
        defending_player: reactive.defending_player,
        available_stratagems: reactive.available_stratagems,
        target_unit_ids: reactive.target_unit_ids,
      });
    }
    return this.mergeFront(ug.diffs, this.resolveAiShoot(action));
  }

  /** OrkDetachments11e.ug_on_targets_confirmed (Unpredictable Genius): codex hook; {applied:false, diffs:[]} codex-free. */
  ork11eUgOnTargetsConfirmed(unitId: string, seed: number, ai: boolean): Dict {
    const r = this.ctx.codex.first('ug_on_targets_confirmed', { ctx: this.ctx, state: this.state }, unitId as never, this.L.confirmed_assignments as never, seed as never, ai as never) as Dict | undefined;
    const out = isDict(r) ? r : {};
    return { applied: truthy(out.applied ?? false), diffs: arrOf(out.diffs) as Change[], hop_splat_options: arrOf(out.hop_splat_options), target: out.target ?? '' };
  }

  /** _ork11e_merge_front (ShootingPhase.gd:1679). */
  mergeFront(diffs: Change[], result: ProcessResult): ProcessResult {
    if (diffs.length === 0) return result;
    result.changes = [...diffs, ...((result.changes ?? []) as Change[])];
    return result;
  }

  /** _is_player_human (ShootingPhase.gd:3043). */
  isPlayerHuman(player: number): boolean {
    return !this.ctx.seats.isAi(player);
  }

  /** _defending_player_for_save_data (ShootingPhase.gd:3051). */
  defendingPlayerForSaveData(list: Dict[]): number {
    for (const sd of list) {
      const t = this.getUnit(gdStr(sd.target_unit_id ?? ''));
      if (Object.keys(t).length > 0) return gdInt(t.owner ?? 0);
    }
    return 0;
  }

  /** RulesEngine.RNGService.new(seed): seed >= 0 fixed, else the shared test-seed counter. */
  rngService(seed: number) {
    return this.ctx.seeds.newRng(seed);
  }

  /** _resolve_ai_shoot (ShootingPhase.gd:3060). */
  resolveAiShoot(action: Action): ProcessResult {
    const L = this.L;
    const unitId = gdStr(action.actor_unit_id ?? '');
    const psSeed = gdInt(payloadOf(action).rng_seed ?? -1);
    const shootAction = {
      type: 'SHOOT',
      actor_unit_id: L.active_shooter_id,
      payload: { assignments: L.confirmed_assignments, rng_seed: psSeed, shooting_type: L.active_shooting_type },
    };
    const rng = this.rngService(psSeed);
    // GODOT DEFECT Y4-17: fixed, the AI's atomic SHOOT applies the auto single hit re-roll (PRIME TARGET).
    const result = resolveShootUntilWounds(this.env, shootAction, this.state, rng, !godotDefect(this.ctx, 'Y4-17'));
    if (!result.success) {
      L.active_shooter_id = '';
      L.confirmed_assignments = [];
      return createResult(false, [], result.log_text || 'Shooting failed');
    }
    const allDice: Dict[] = [];
    for (const block of result.dice) {
      L.dice_log.push(block);
      allDice.push(block);
    }
    this.log(result.log_text || 'Attack rolls complete');
    const saveDataList = result.save_data_list;
    let allChanges: Change[] = [];
    let totalCasualties = 0;
    if (saveDataList.length > 0 && this.shouldPauseForHumanSaves(saveDataList)) return this.beginAiInteractiveSaves(unitId, psSeed, result as unknown as Dict, allDice);
    if (saveDataList.length > 0) {
      const sr = this.autoRollSaves(saveDataList);
      allChanges = [...allChanges, ...sr.changes];
      totalCasualties = sr.casualties;
      allDice.push(...sr.dice_blocks);
      this.debug(`║ AI SHOOT: Saves resolved - ${totalCasualties} casualties`);
    } else this.debug('║ AI SHOOT: No wounds caused (all missed)');
    return this.finalizeAiShoot(unitId, psSeed, allChanges, allDice, totalCasualties, saveDataList, arrOf(result.hazardous_weapons), arrOf(result.one_shot_diffs) as Change[]);
  }

  /** _finalize_ai_shoot (ShootingPhase.gd:3124). */
  finalizeAiShoot(unitId: string, psSeed: number, allChanges: Change[], allDice: Dict[], totalCasualties: number, saveDataList: Dict[], hazardousWeapons: Dict[], oneShotDiffs: Change[], skipDamageSignal = false): ProcessResult {
    const L = this.L;
    const hazardLines: string[] = [];
    if (hazardousWeapons.length > 0) {
      const hazRng = this.rngService(psSeed);
      for (const hw of hazardousWeapons) {
        const hr = resolveHazardousCheck({ ctx: this.ctx, state: this.state }, L.active_shooter_id, gdStr(hw.weapon_id ?? ''), gdInt(hw.models_that_fired ?? 0), this.state, hazRng, this.env.tables);
        if (hr.hazardous_triggered) allChanges.push(...hr.diffs);
        allDice.push(...hr.dice);
        if (hr.log_text) this.log(hr.log_text);
        if (gdStr(hr.game_log_text ?? '') !== '') hazardLines.push(gdStr(hr.game_log_text));
      }
    }
    if (oneShotDiffs.length > 0) allChanges.push(...oneShotDiffs);
    const units = dictOf(this.state.units);
    const actorName = gdStr(dictOf(dictOf(units[unitId]).meta).name ?? unitId);
    const targetNames: string[] = [];
    for (const a of L.confirmed_assignments as Dict[]) {
      const tid = gdStr(a.target_unit_id ?? '');
      const tn = gdStr(dictOf(dictOf(units[tid]).meta).name ?? tid);
      if (!targetNames.includes(tn)) targetNames.push(tn);
    }
    let totalHits = 0;
    let totalWounds = 0;
    let savesPassed = 0;
    let savesFailed = 0;
    const grotMsgs: string[] = [];
    for (const db of allDice) {
      const c = db.context ?? '';
      if (c === 'to_hit' || c === 'hit_roll' || c === 'auto_hit') totalHits += gdInt(db.successes ?? 0);
      else if (c === 'to_wound') totalWounds += gdInt(db.successes ?? 0);
      else if (c === 'save_roll') {
        savesPassed += gdInt(db.successes ?? 0);
        savesFailed += gdInt(db.failed ?? 0);
      } else if (c === 'grot_shields' && gdStr(db.message ?? '') !== '') grotMsgs.push(gdStr(db.message ?? ''));
    }
    let summary = gdFormat('%s → %s: %d hits, %d wounds', [actorName, targetNames.join(', '), totalHits, totalWounds]);
    if (savesPassed > 0 || savesFailed > 0) summary += gdFormat(', %d saved, %d failed', [savesPassed, savesFailed]);
    if (totalCasualties > 0) summary += gdFormat(' → %d slain', [totalCasualties]);
    if (grotMsgs.length > 0) summary += ` [${grotMsgs.join('; ')}]`;
    if (hazardLines.length > 0) summary += ` [${hazardLines.join('; ')}]`;
    // T7-38 ai_shooting_visual / shooting_damage_applied: UI events.
    const targetData: Dict[] = [];
    const seen = new Set<string>();
    for (const a of L.confirmed_assignments as Dict[]) {
      const tid = gdStr(a.target_unit_id ?? '');
      if (tid === '' || seen.has(tid)) continue;
      seen.add(tid);
      const names: string[] = [];
      for (const a2 of L.confirmed_assignments as Dict[]) {
        if (gdStr(a2.target_unit_id ?? '') !== tid) continue;
        const wid = gdStr(a2.weapon_id ?? '');
        const wn = gdStr(dictOf(getWeaponProfile(wid, {}, this.env.tables)).name ?? wid);
        if (!names.includes(wn)) names.push(wn);
      }
      targetData.push({ target_unit_id: tid, weapon_names: names });
    }
    this.emit('ai_shooting_visual', { shooter_id: unitId, target_data: targetData, hits: totalHits, wounds: totalWounds, saves_passed: savesPassed, saves_failed: savesFailed, casualties: totalCasualties });
    if (!skipDamageSignal) {
      const dmg = allChanges.filter((c) => c.op === 'set' && c.path.includes('.models.') && (c.path.endsWith('.alive') || c.path.endsWith('.current_wounds')));
      if (dmg.length > 0) this.emit('shooting_damage_applied', { shooter_id: unitId, diffs: dmg });
    }
    L._targets_hit_by_shooter = {};
    if (totalHits > 0) {
      for (const a of L.confirmed_assignments as Dict[]) {
        const tid = gdStr(a.target_unit_id ?? '');
        if (tid !== '') L._targets_hit_by_shooter[tid] = gdInt(L._targets_hit_by_shooter[tid] ?? 0) + 1;
      }
    }
    allChanges.push({ op: 'set', path: `units.${unitId}.flags.has_shot`, value: true });
    allChanges.push(this.hiddenShotStamp(unitId));
    L.units_that_shot.push(unitId);
    // T5-UX9 per-target summary (phase_shooting_log).
    const perTargetCasualties: Dict = {};
    for (const ch of allChanges) {
      const p = gdStr(ch.path ?? '');
      if (p.endsWith('.alive') && ch.value === false) {
        const parts = p.split('.');
        if (parts.length >= 2 && parts[0] === 'units') perTargetCasualties[parts[1]] = gdInt(perTargetCasualties[parts[1]] ?? 0) + 1;
      }
    }
    const agg = new Map<string, Dict>();
    for (const sd of saveDataList) {
      const tid = gdStr(sd.target_unit_id ?? '');
      if (tid === '') continue;
      if (!agg.has(tid)) agg.set(tid, { target_unit_name: sd.target_unit_name ?? tid, weapons: [], wounds: 0, saves_failed: 0 });
      const b = agg.get(tid)!;
      b.weapons.push(sd.weapon_id ?? '');
      b.wounds += gdInt(sd.wounds_to_save ?? 0);
    }
    for (const db of allDice) {
      if ((db.context ?? '') !== 'save_roll') continue;
      const tname = db.target_unit_name ?? '';
      for (const [, b] of agg) {
        if (b.target_unit_name === tname) {
          b.saves_failed += gdInt(db.failed ?? 0);
          break;
        }
      }
    }
    for (const a of L.confirmed_assignments as Dict[]) {
      const tid = gdStr(a.target_unit_id ?? '');
      if (tid === '' || agg.has(tid)) continue;
      agg.set(tid, { target_unit_name: dictOf(dictOf(units[tid]).meta).name ?? tid, weapons: [a.weapon_id ?? ''], wounds: 0, saves_failed: 0 });
    }
    let aiTotalWounds = 0;
    for (const [, b] of agg) aiTotalWounds += b.wounds;
    for (const [tid, b] of agg) {
      let share = 0;
      if (aiTotalWounds > 0) share = Math.trunc(Math.round((totalHits * b.wounds) / aiTotalWounds));
      else if (agg.size > 0) share = Math.trunc(totalHits / agg.size);
      L.phase_shooting_log.push({
        shooter_unit_id: unitId,
        shooter_unit_name: actorName,
        weapon_id: b.weapons.length > 0 ? gdStr(b.weapons[0]) : '',
        weapon_name: '',
        target_unit_id: tid,
        target_unit_name: b.target_unit_name,
        hits: share,
        total_attacks: 0,
        wounds: b.wounds,
        saves_failed: b.saves_failed,
        casualties: gdInt(perTargetCasualties[tid] ?? 0),
        skipped_target_destroyed: false,
      });
    }
    const shooterId = L.active_shooter_id;
    L.active_shooter_id = '';
    L.confirmed_assignments = [];
    L.resolution_state = {};
    L.pending_save_data = [];
    L._targets_hit_by_shooter = {};
    this.emit('shooting_resolved', { shooter_id: shooterId, target_unit_id: '', casualties: totalCasualties });
    this.debug(`║ AI SHOOT (atomic): Complete for ${unitId} - ${totalCasualties} casualties`);
    return createResult(true, allChanges, '', { dice: allDice, casualties: totalCasualties, log_text: summary });
  }

  /** _hidden_shot_stamp (ShootingPhase.gd:6083). */
  hiddenShotStamp(unitId: string): Change {
    const idx = gdInt(this.state.meta?.battle_round ?? 1) * 2 + (this.currentPlayer() === 1 ? 0 : 1);
    return { op: 'set', path: `units.${unitId}.flags.last_shot_idx`, value: idx };
  }

  /** _should_pause_for_human_saves (ShootingPhase.gd:3362). */
  shouldPauseForHumanSaves(list: Dict[]): boolean {
    if (!this.isPlayerHuman(this.defendingPlayerForSaveData(list))) return false;
    return !this.ctx.settings.autoAllocateWounds;
  }

  /** _auto_roll_saves -> _auto_roll_saves_11e (ShootingPhase.gd:3753). */
  autoRollSaves(saveDataList: Dict[]): { changes: Change[]; casualties: number; dice_blocks: Dict[] } {
    const L = this.L;
    const allChanges: Change[] = [];
    let total = 0;
    const blocks: Dict[] = [];
    const work = unitsWorkBoard(this.state);
    const hook = { ctx: this.ctx, state: this.state };
    for (const sd of saveDataList) {
      const targetUnitId = gdStr(sd.target_unit_id ?? '');
      const woundsToSave = gdInt(sd.wounds_to_save ?? 0);
      const dev = gdInt(sd.devastating_wounds ?? 0);
      if (woundsToSave <= 0 && dev <= 0) continue;
      const live = dictOf(dictOf(work.units)[targetUnitId]);
      let anyAlive = false;
      for (const m of arrOf(live.models)) {
        if (truthy(m.alive ?? true)) {
          anyAlive = true;
          break;
        }
      }
      if (!anyAlive) {
        this.log(`Skipped ${gdStr(sd.weapon_name ?? 'Unknown')} — target ${gdStr(sd.target_unit_name ?? targetUnitId)} destroyed`);
        continue;
      }
      const virtual = buildAttachedAllocationUnit11e({ ctx: this.ctx, state: work }, targetUnitId, work).unit;
      const defender = gdInt(live.owner ?? 0);
      const preferred = computePreferredTargets(virtual, { ctx: this.ctx, state: work }, { defender_player: defender });
      const order = groupOrderFor(buildGroups(virtual), preferred);
      const batch = resolveAllocationBatch11e({ ctx: this.ctx, state: work }, sd, order, work, this.ctx.seeds.make(), { preferred_targets: preferred });
      allChanges.push(...batch.diffs);
      applySetDiffsToBoard(work, batch.diffs);
      const cas = gdInt(batch.casualties);
      total += cas;
      if (cas > 0 && targetUnitId !== '') {
        // CharacterAttachmentManager.check_bodyguard_destroyed reads the LIVE state (the batch is not applied yet).
        // GODOT DEFECT Y4-5 (copied; fix plan .llm/defect-fix-plan.md): AI auto-saves detach a wiped bodyguard on the LIVE state, not the working board.
        // Fixed (switch off): check the working board, where this batch's casualties are (19.01: the wiped
        // bodyguard's characters fight on as their own unit), and keep the working board in step.
        const fixedY45 = !godotDefect(this.ctx, 'Y4-5');
        const r = checkBodyguardDestroyed(fixedY45 ? { ctx: this.ctx, state: work } : hook, targetUnitId);
        // The work board must keep reading the units as they were (a copy): copy the units it
        // still shares before the live state changes.
        if (r.diffs.length > 0) detachWorkBoard(work);
        if (fixedY45 && r.diffs.length > 0) applyChanges(work, r.diffs);
        this.applyNow(r.diffs);
      }
      for (const blk of normalizeAllocation11eDice(batch as unknown as Dict, { target_unit_name: sd.target_unit_name ?? '', weapon_name: sd.weapon_name ?? '' })) {
        if (blk.context === 'save_roll' || blk.context === 'feel_no_pain') {
          L.dice_log.push(blk);
          this.emit('dice_rolled', blk);
        }
        blocks.push(blk);
      }
      this.log(`AI saves (11e allocation, order ${gdStr(batch.order_used)}): ${gdStr(sd.target_unit_name ?? 'Unknown')} - ${gdInt(batch.saves_passed)} passed, ${gdInt(batch.saves_failed)} failed → ${cas} casualties`);
      emitVerboseCombatLog(this.ctx, this.state, [], blocks, cas, 'shooting_saves'); // ShootingPhase.gd:3803
    }
    return { changes: allChanges, casualties: total, dice_blocks: blocks };
  }

  // ── reactive stratagems (ShootingPhase.gd:5053-5330) ──────────────────

  /** _check_reactive_stratagems (ShootingPhase.gd:5053). */
  checkReactiveStratagems(): Dict {
    const L = this.L;
    const active = this.currentPlayer();
    const defending = active === 1 ? 2 : 1;
    const targetIds: string[] = [];
    for (const a of L.confirmed_assignments as Dict[]) {
      const tid = gdStr(a.target_unit_id ?? '');
      if (tid !== '' && !targetIds.includes(tid)) targetIds.push(tid);
    }
    if (targetIds.length === 0) return { has_opportunities: false };
    if (hasKey(winBase(this.state)._window_suppressed, `${defending}:enemy_targets_unit_shooting`)) {
      this.debug(`ShootingPhase: reactive stratagems for P${defending} suppressed ("don't offer again this phase")`);
      return { has_opportunities: false };
    }
    let available = getReactiveStratagemsForShooting(this.ctx, this.state, defending, targetIds, { attacker_unit_id: L.active_shooter_id });
    available = this.filterReactiveEntriesUsable(defending, available);
    if (available.length === 0) {
      this.debug(`ShootingPhase: No reactive stratagems available for defender (player ${defending})`);
      return { has_opportunities: false };
    }
    return { has_opportunities: true, defending_player: defending, available_stratagems: available, target_unit_ids: targetIds };
  }

  /** _filter_reactive_entries_usable (ShootingPhase.gd:5106). */
  filterReactiveEntriesUsable(defending: number, available: Dict[]): Dict[] {
    const out: Dict[] = [];
    for (const entry of available) {
      const sid = gdStr(dictOf(entry.stratagem).id ?? '');
      if (hasKey(entry, 'window_id')) {
        out.push(entry);
        continue;
      }
      const units: unknown[] = [];
      for (const uid of arrOf(entry.eligible_units)) if (canUseStratagem(this.ctx, this.state, defending, sid, gdStr(uid)).can_use) units.push(uid);
      if (units.length === 0) continue;
      out.push({ ...entry, eligible_units: units });
    }
    return out;
  }

  /** _reopen_reactive_window_if_offers (ShootingPhase.gd:5131). */
  reopenReactiveWindowIfOffers(prefixDiffs: Change[]): ProcessResult | null {
    const again = this.checkReactiveStratagems();
    if (!truthy(again.has_opportunities)) return null;
    this.L.awaiting_reactive_stratagem = true;
    this.log(`Defender may use another reactive stratagem (${arrOf(again.available_stratagems).length} still available)`);
    this.emit('reactive_stratagem_opportunity', { defending_player: again.defending_player, available_stratagems: again.available_stratagems, target_unit_ids: again.target_unit_ids });
    return createResult(true, prefixDiffs, 'Awaiting defender stratagem decision', {
      reactive_stratagem_opportunity: true,
      defending_player: again.defending_player,
      available_stratagems: again.available_stratagems,
      target_unit_ids: again.target_unit_ids,
    });
  }

  /** _validate_use_reactive_stratagem (ShootingPhase.gd:5145). */
  validateUseReactiveStratagem(action: Action): Validation {
    if (!this.L.awaiting_reactive_stratagem) return { valid: false, errors: ['Not waiting for reactive stratagem decision'] };
    const sid = gdStr(action.stratagem_id ?? '');
    const tid = gdStr(action.target_unit_id ?? '');
    if (sid === '') return { valid: false, errors: ['Missing stratagem_id'] };
    if (tid === '') return { valid: false, errors: ['Missing target_unit_id'] };
    const defending = this.currentPlayer() === 1 ? 2 : 1;
    const v = canUseStratagem(this.ctx, this.state, defending, sid, tid, this.reactiveWindowContext(action));
    if (!v.can_use) return { valid: false, errors: [v.reason] };
    return { valid: true, errors: [] };
  }

  /** _reactive_window_context (ShootingPhase.gd:5175). */
  reactiveWindowContext(action: Action): Dict {
    let ctx: Dict = {};
    if (isDict(action.context)) ctx = dup(action.context);
    const sid = gdStr(action.stratagem_id ?? '');
    const strat = getStratagem(this.ctx, this.state, sid);
    const windows = arrOf(dictOf(strat.timing).windows);
    const env = { ctx: this.ctx, state: this.state };
    if (windows.includes('enemy_targets_unit_shooting') || this.ctx.codex.any('handles_id', env, sid as never)) {
      const targetIds: string[] = [];
      for (const a of this.L.confirmed_assignments as Dict[]) {
        const tid = gdStr(a.target_unit_id ?? '');
        if (tid !== '' && !targetIds.includes(tid)) targetIds.push(tid);
      }
      ctx.window_id = 'enemy_targets_unit_shooting';
      ctx.phase = 'shooting';
      ctx.attacker_unit_id = this.L.active_shooter_id;
      ctx.target_unit_ids = targetIds;
    }
    return ctx;
  }

  /** _process_use_reactive_stratagem (ShootingPhase.gd:5202). */
  processUseReactiveStratagem(action: Action): ProcessResult {
    const L = this.L;
    const sid = gdStr(action.stratagem_id ?? '');
    const tid = gdStr(action.target_unit_id ?? '');
    const defending = this.currentPlayer() === 1 ? 2 : 1;
    const result = useStratagem(this.ctx, this.state, this.tx, defending, sid, tid, this.reactiveWindowContext(action));
    if (!result.success) return createResult(false, [], gdStr(result.error ?? 'Stratagem use failed'));
    L.awaiting_reactive_stratagem = false;
    const name = gdStr(getStratagem(this.ctx, this.state, sid).name ?? result.stratagem_name ?? sid);
    this.log(`Player ${defending} used ${name} on ${tid}`);
    const used = { stratagem_id: sid, stratagem_name: name, target_unit_id: tid, player: defending };
    const reopened = this.reopenReactiveWindowIfOffers(arrOf(result.diffs) as Change[]);
    if (reopened !== null) {
      reopened.stratagem_used = used;
      return reopened;
    }
    let cont: ProcessResult;
    if (truthy(dictOf(L.resolution_state).ai_atomic ?? false)) {
      const stored = dictOf(dictOf(L.resolution_state).ai_action);
      L.resolution_state = {};
      cont = this.resolveAiShoot(stored as Action);
    } else cont = this.continueAfterReactiveStratagems();
    const all = [...(arrOf(result.diffs) as Change[])];
    if (cont.success) all.push(...((cont.changes ?? []) as Change[]));
    const combined = createResult(true, all);
    for (const k of Object.keys(cont)) if (k !== 'success' && k !== 'changes' && k !== 'phase' && k !== 'timestamp') combined[k] = cont[k];
    combined.stratagem_used = used;
    return combined;
  }

  /** _process_decline_reactive_stratagem (ShootingPhase.gd:5266). */
  processDeclineReactiveStratagem(action: Action): ProcessResult {
    const L = this.L;
    L.awaiting_reactive_stratagem = false;
    this.log('Defender declined reactive stratagems');
    if (truthy(action.dont_offer_again ?? false)) {
      const p = this.currentPlayer() === 1 ? 2 : 1;
      setBase(this.w, '_window_suppressed', { ...winBase(this.state)._window_suppressed, [`${p}:enemy_targets_unit_shooting`]: true });
      this.log(`[StratagemWindow] P${p} declined enemy_targets_unit_shooting — not offered again this phase`);
    }
    if (truthy(dictOf(L.resolution_state).ai_atomic ?? false)) {
      const stored = dictOf(dictOf(L.resolution_state).ai_action);
      L.resolution_state = {};
      return this.resolveAiShoot(stored as Action);
    }
    return this.continueAfterReactiveStratagems();
  }

  // ── post-shot windows (ShootingPhase.gd:5331-5490) ────────────────────

  /** _ork11e_unit_wounds. */
  unitWoundsLeft(unit: Dict): number {
    let total = 0;
    for (const m of arrOf(unit.models)) if (truthy(m.alive ?? true)) total += gdInt(m.current_wounds ?? m.wounds ?? 1);
    return total;
  }

  /** _ork11e_begin_shot_tracking (ShootingPhase.gd:5338). */
  ork11eBeginShotTracking(shooterId: string): void {
    const L = this.L;
    L._ork11e_shot_dice_start = L.dice_log.length;
    L._ork11e_shot_hits = {};
    L._ork11e_pre_shot_wounds = {};
    L._sm11e_pre_shot_alive = {};
    const owner = gdInt(this.getUnit(shooterId).owner ?? this.currentPlayer());
    const units = dictOf(this.state.units);
    for (const uid of Object.keys(units)) {
      if (gdInt(units[uid].owner ?? 0) === owner) continue;
      L._ork11e_pre_shot_wounds[uid] = this.unitWoundsLeft(units[uid]);
      L._sm11e_pre_shot_alive[uid] = arrOf(units[uid].models).filter((m: Dict) => truthy(m.alive ?? true)).length;
    }
  }

  /** _ork11e_note_hits. */
  ork11eNoteHits(targetUnitId: string, hits: number): void {
    if (targetUnitId !== '' && hits > 0) this.L._ork11e_shot_hits[targetUnitId] = gdInt(this.L._ork11e_shot_hits[targetUnitId] ?? 0) + hits;
  }

  /** _ork11e_post_shot_ctx (ShootingPhase.gd:5357). */
  ork11ePostShotCtx(_shooterId: string): Dict {
    const L = this.L;
    const hit: Dict = {};
    const start = Math.min(gdInt(L._ork11e_shot_dice_start), L.dice_log.length);
    for (let i = start; i < L.dice_log.length; i++) {
      const db = L.dice_log[i];
      if (!isDict(db)) continue;
      const c = gdStr(db.context ?? '');
      if ((c === 'to_hit' || c === 'hit_roll' || c === 'auto_hit') && gdInt(db.successes ?? 0) > 0) {
        const tid = gdStr(db.target_unit_id ?? '');
        if (tid !== '') hit[tid] = true;
      }
    }
    for (const tid of Object.keys(dictOf(L._ork11e_shot_hits))) hit[tid] = true;
    const wounded: string[] = [];
    for (const uid of Object.keys(dictOf(L._ork11e_pre_shot_wounds))) {
      const u = this.getUnit(uid);
      if (Object.keys(u).length > 0 && this.unitWoundsLeft(u) < gdInt(L._ork11e_pre_shot_wounds[uid])) wounded.push(uid);
    }
    const targeted: Dict = { ...hit };
    const hitByWeapon: Dict = {};
    for (let j = start; j < L.dice_log.length; j++) {
      const tb = L.dice_log[j];
      if (isDict(tb) && gdStr(tb.target_unit_id ?? '') !== '') {
        targeted[gdStr(tb.target_unit_id)] = true;
        if (gdStr(tb.weapon_id ?? '') !== '' && gdInt(tb.successes ?? 0) > 0) {
          const hw = arrOf(hitByWeapon[gdStr(tb.weapon_id)]);
          if (!hw.includes(gdStr(tb.target_unit_id))) hw.push(gdStr(tb.target_unit_id));
          hitByWeapon[gdStr(tb.weapon_id)] = hw;
        }
      }
    }
    const destroyed: string[] = [];
    for (const duid of Object.keys(dictOf(L._sm11e_pre_shot_alive))) {
      const du = this.getUnit(duid);
      if (Object.keys(du).length > 0 && arrOf(du.models).filter((m: Dict) => truthy(m.alive ?? true)).length < gdInt(L._sm11e_pre_shot_alive[duid])) destroyed.push(duid);
    }
    return { hit_unit_ids: Object.keys(hit), wounded_unit_ids: wounded, targeted_unit_ids: Object.keys(targeted), hit_by_weapon: hitByWeapon, models_destroyed_unit_ids: destroyed, destroyed_unit_ids: destroyed };
  }

  /** _ork11e_queue_post_shot (ShootingPhase.gd:5399). */
  ork11eQueuePostShot(aType: string, shotBefore: number, result: ProcessResult): void {
    if (NOT_SHOOTING_ACTIONS.includes(aType) || truthy(result.throat_slittas ?? false)) return;
    const L = this.L;
    if (L.units_that_shot.length <= shotBefore) return;
    const active = this.currentPlayer();
    for (let i = shotBefore; i < L.units_that_shot.length; i++) {
      const sid = gdStr(L.units_that_shot[i]);
      if (gdInt(this.getUnit(sid).owner ?? 0) === active && !L._ork11e_post_shot_queue.includes(sid)) {
        L._ork11e_post_shot_queue.push(sid);
        this.debug(`ShootingPhase: [StratagemWindow] ${sid} completed its shooting (${aType}) — post-shot windows queued`);
      }
    }
  }

  /** _ork11e_post_shot_blocked (ShootingPhase.gd:5411). */
  ork11ePostShotBlocked(): boolean {
    const b = winBase(this.state);
    return hasPendingStratagemWindow(this.state) || !!b._window_followup_pending || Object.keys(dictOf(this.L._ork11e_followup)).length > 0 || this.L.awaiting_reactive_stratagem || this.L.pending_save_data.length > 0;
  }

  /** _ork11e_run_post_shot_windows (ShootingPhase.gd:5417). */
  // GODOT DEFECT Z5-B2 (copied; fix plan .llm/defect-fix-plan.md): SPECIAL-ISSUE OPTICS cover flag re-set by the re-applied USE diffs after "until this unit has shot".
  ork11eRunPostShotWindows(result: ProcessResult): ProcessResult {
    const L = this.L;
    if (L._ork11e_post_shot_queue.length === 0) return result;
    if (this.ork11ePostShotBlocked()) {
      this.debug(`ShootingPhase: [StratagemWindow] post-shot windows for ${gdStr(L._ork11e_post_shot_queue)} deferred`);
      return result;
    }
    const changes = (result.changes ?? []) as Change[];
    if (changes.length > 0) this.applyNow(changes);
    const merged: Change[] = [...changes];
    const env = { ctx: this.ctx, state: this.state };
    while (L._ork11e_post_shot_queue.length > 0) {
      const shooterId = gdStr(L._ork11e_post_shot_queue.shift());
      const shot = this.ork11ePostShotCtx(shooterId);
      const active = this.currentPlayer();
      const other = active === 1 ? 2 : 1;
      this.log(`[StratagemWindow] ${shooterId} has shot — unit_has_shot (P${active}) then enemy_has_shot (P${other}); hit=${gdStr(shot.hit_unit_ids)} wounded=${gdStr(shot.wounded_unit_ids)}`);
      // Z1's codex post-shot step (orkShootingPhase.postShotStep), Godot's merged-vs-in-place split:
      // OrkDetachments11e.on_unit_has_shot and OrkAbilities11e.after_unit_shot are merged into the
      // result (applied after the windows); on_unit_has_attacked / SMAbilitiesB.on_unit_has_shot in place.
      const step = postShotStep(env, shooterId, shot);
      if (!this.ctx.codex.has('after_unit_shot')) {
        // GODOT DEFECT (copied, Y4-1): OrkAbilities11e.after_unit_shot runs for EVERY army and draws
        // RulesEngine.make_rng() (the shared test-seed counter) before its Ork checks whenever the
        // shooter is the active player's. With no Ork body registered, the draw is made here.
        if (gdInt(this.getUnit(shooterId).owner ?? 0) === this.currentPlayer() && Object.keys(this.getUnit(shooterId)).length > 0) this.ctx.seeds.make();
      }
      this.applyNow(step.applyNow);
      merged.push(...step.merged);
      const w = this.w;
      const paused = openStratagemWindows(w, step.entries as WindowEntry[], '_ork11e_resume_after_post_shot_windows', { unit_id: shooterId });
      merged.push(...consumeWindowDiffs(w));
      // GODOT DEFECT Z5-B2 fixed (!godotDefect): the Optics ends go into the result after the window diffs too, so
      // the re-applied result (a USE that set the cover flag included) cannot set the flag again, and undo / a
      // net peer see the expiry ("until this unit has shot").
      if (!godotDefect(this.ctx, 'Z5-B2')) merged.push(...step.smShotEnds);
      if (paused) break;
    }
    result.changes = merged;
    return result;
  }

  // ── Codex: Orks (11e) window follow-ups: reactive moves, forced shooting (ShootingPhase.gd:5498-5866) ──
  // The reactive move itself is ReactiveMove11eLib (rules/reactive-move.ts) through Z1's
  // startReactiveMove (codex/orks/phases/shooting.ts) — not MovementPhase's _ork11e_auto_reactive_move.

  get orkMoveEnv(): MoveEnv {
    return orkMoveEnvFor({ ctx: this.ctx, state: this.state });
  }

  /** _execute_window_followup (ShootingPhase.gd:5498): true = paused (a human's move). */
  executeWindowFollowup(w: WindowCtx, player: number, windowId: string, followup: Dict): boolean {
    switch (gdStr(followup.type ?? '')) {
      case 'reactive_normal_move': return this.ork11eStartReactiveMove(w, player, 'normal', followup);
      case 'surge_move': return this.ork11eStartReactiveMove(w, player, 'surge', followup);
      case 'shoot':
        this.ork11eForcedShoot(w, player, followup);
        return false;
    }
    // BasePhase._execute_window_followup: refuses loudly, skips the effect.
    w.ctx.logger.error(`[StratagemWindow] unsupported followup '${gdStr(followup.type ?? '?')}' from window ${windowId} (P${player}) in phase ${PHASE} — no executor; effect skipped`);
    return false;
  }

  /** _ork11e_move_opts(fu). */
  ork11eMoveOpts(fu: Dict): ReactiveOpts {
    return { end_condition: gdStr(fu.end_condition ?? ''), surge_target: gdStr(fu.surge_target ?? ''), reference: (fu.reference ?? {}) as Positions };
  }

  /** _ork11e_start_reactive_move(player, kind, followup) (ShootingPhase.gd:5527). */
  ork11eStartReactiveMove(w: WindowCtx, player: number, kind: string, followup: Dict): boolean {
    const isAi = this.ctx.seats.isAi(player);
    const res = startReactiveMove({ ctx: this.ctx, state: this.state, moveEnv: this.orkMoveEnv }, player, kind, followup, isAi, () => this.ctx.seeds.make(), engagementRangeInches());
    for (const line of res.log) this.log(line);
    if (res.diffs.length > 0) {
      this.applyNow(res.diffs, 'window_followup');
      w.run.syncDiffs.push(...res.diffs);
    }
    if (res.pending === null) return false;
    this.L._ork11e_followup = res.pending;
    this.emit('ork11e_reactive_move_started', this.ork11eReactiveMoveInfo());
    return true;
  }

  /** ork11e_reactive_move_info(positions): the human's move in progress (move panel, scenarios). */
  ork11eReactiveMoveInfo(positions: Positions | null = null): Dict {
    const fu = dictOf(this.L._ork11e_followup);
    if (Object.keys(fu).length === 0) return {};
    const unitId = gdStr(fu.unit_id);
    const origin = (fu.origin ?? {}) as Positions;
    const current = positions !== null && Object.keys(positions).length > 0 ? positions : currentPositions(unitId, this.state);
    let moved = 0.0;
    for (const key of Object.keys(origin)) if (Object.prototype.hasOwnProperty.call(current, key)) moved = Math.max(moved, f32dist(origin[key], current[key]) / 40.0);
    const check = validateReactiveMove(this.orkMoveEnv, gdStr(fu.kind), unitId, origin, current, Number(fu.max_inches), this.ork11eMoveOpts(fu), this.state);
    const st = gdStr(fu.surge_target ?? '');
    const tr = fu.translation as { x: number; y: number } | undefined;
    return {
      player: fu.player, kind: fu.kind, unit_id: unitId, unit_name: this.unitDisplayName(unitId), source: fu.source,
      max_inches: fu.max_inches, moved_inches: moved, roll: fu.roll,
      reroll_available: gdStr(fu.kind) === 'surge' && !!fu.reroll_allowed && !fu.rerolled,
      surge_target: st, surge_target_name: st !== '' ? this.unitDisplayName(st) : '',
      end_condition: fu.end_condition, valid: check.ok, violations: check.violations,
      translation: tr !== undefined ? { x: tr.x, y: tr.y } : { x: 0.0, y: 0.0 },
    };
  }

  /** GameState.get_unit_display_name: meta.display_name, else meta.name, else the id. */
  unitDisplayName(unitId: string): string {
    const u = this.getUnit(unitId);
    if (Object.keys(u).length === 0) return unitId;
    const meta = dictOf(u.meta);
    return gdStr(meta.display_name ?? meta.name ?? unitId);
  }

  /** get_pending_stratagem_window_decider (ShootingPhase.gd:5492): a human's reactive move keeps the AI attacker idle. */
  pendingStratagemWindowDecider(): number {
    return pendingDeciderWith(this.state, this.L._ork11e_followup);
  }

  /** _ork11e_process_reactive_move_action (ShootingPhase.gd:5617). */
  ork11eProcessReactiveMoveAction(action: Action): ProcessResult {
    const L = this.L;
    const fu = dictOf(L._ork11e_followup);
    const unitId = gdStr(fu.unit_id);
    const origin = (fu.origin ?? {}) as Positions;
    let positions: Positions = {};
    switch (gdStr(action.type ?? '')) {
      case 'ORK11E_REACTIVE_MOVE_STAGE': {
        // Whole-unit drag: the formation is kept, the translation is measured from where the unit
        // started this move and clamped to the maximum distance (payload.model_positions stages per model).
        const payload = dictOf(action.payload);
        if (Object.prototype.hasOwnProperty.call(payload, 'model_positions')) {
          positions = { ...origin };
          const mp = dictOf(payload.model_positions);
          for (const key of Object.keys(mp)) {
            if (!Object.prototype.hasOwnProperty.call(positions, key)) continue;
            const p = dictOf(mp[key]);
            positions[key] = vec(Number(p.x ?? 0), Number(p.y ?? 0));
          }
        } else {
          const tr = dictOf(payload.translation);
          let v = vec(Number(tr.x ?? 0.0), Number(tr.y ?? 0.0));
          const maxPx = Number(fu.max_inches) * 40.0;
          if (f32length(v) > maxPx) v = mulS(normalized(v), maxPx);
          fu.translation = v;
          positions = positionsFrom(origin, v);
        }
        break;
      }
      case 'ORK11E_REACTIVE_MOVE_AUTO':
        positions = solveReactiveMove(this.orkMoveEnv, gdStr(fu.kind), unitId, origin, Number(fu.max_inches), this.ork11eMoveOpts(fu), this.state);
        if (Object.keys(positions).length === 0) {
          return createResult(false, [], `${gdStr(fu.source)}: no legal placement found for ${this.unitDisplayName(unitId)} — move it by hand or choose Don't move`);
        }
        break;
      case 'ORK11E_REACTIVE_MOVE_RESET':
        fu.translation = vec(0, 0);
        positions = { ...origin };
        break;
      case 'ORK11E_REACTIVE_MOVE_REROLL': {
        fu.roll = this.ctx.seeds.make().rollD6(1)[0];
        fu.max_inches = Number(fu.roll);
        fu.rerolled = true;
        fu.translation = vec(0, 0);
        fu.reference = solveReactiveMove(this.orkMoveEnv, 'surge', unitId, origin, Number(fu.max_inches), { surge_target: gdStr(fu.surge_target) }, this.state);
        positions = { ...origin };
        {
          const rmsg = `${gdStr(fu.source)}: ${this.unitDisplayName(unitId)} is riled up — re-rolled the D6: ${gdInt(fu.roll)}`;
          this.log(rmsg);
          gameLog(this.ctx, gdInt(fu.player), rmsg, () => `GameEventLog: P${gdInt(fu.player)}: ${rmsg}`); // ShootingPhase.gd:5657
        }
        break;
      }
      case 'ORK11E_REACTIVE_MOVE_CONFIRM': {
        const current = currentPositions(unitId, this.state);
        const check = validateReactiveMove(this.orkMoveEnv, gdStr(fu.kind), unitId, origin, current, Number(fu.max_inches), this.ork11eMoveOpts(fu), this.state);
        if (!check.ok) return createResult(false, [], `${gdStr(fu.source)}: ${check.violations.join('; ')}`);
        return this.ork11eFinishReactiveMove(positionDiffs(current), true);
      }
      case 'ORK11E_REACTIVE_MOVE_SKIP':
        return this.ork11eFinishReactiveMove(positionDiffs(origin), false);
    }
    L._ork11e_followup = fu;
    const diffs = positionDiffs(positions);
    const info = this.ork11eReactiveMoveInfo(positions);
    this.emit('ork11e_reactive_move_updated', info);
    return createResult(true, diffs, '', { ork11e_reactive_move: info });
  }

  /** _ork11e_finish_reactive_move(diffs, moved) (ShootingPhase.gd:5671). */
  ork11eFinishReactiveMove(diffs: Change[], moved: boolean): ProcessResult {
    const fu = dictOf(this.L._ork11e_followup);
    const unitId = gdStr(fu.unit_id);
    {
      const msg = `${gdStr(fu.source)}: ${this.unitDisplayName(unitId)} ${moved ? `made its ${gdStr(fu.kind)} move` : 'did not move'}`;
      this.log(msg);
      gameLog(this.ctx, gdInt(fu.player), msg, () => `GameEventLog: P${gdInt(fu.player)}: ${msg}`); // ShootingPhase.gd:5676
    }
    const ended = { player: fu.player, unit_id: unitId, source: fu.source, moved };
    this.L._ork11e_followup = {};
    this.emit('ork11e_reactive_move_ended', ended);
    const result = finishWindowFollowup(this.w, diffs);
    result.ork11e_reactive_move_ended = ended;
    return result;
  }

  /** _ork11e_forced_shoot(player, followup) (ShootingPhase.gd:5782): GUN-CRAZY SHOW-OFFS, auto-resolved normal shooting. */
  ork11eForcedShoot(w: WindowCtx, player: number, followup: Dict): void {
    const unitId = gdStr(followup.unit_id ?? '');
    const targetId = gdStr(followup.forced_target_id ?? '');
    const source = gdStr(followup.source ?? 'Stratagem');
    const unitName = this.unitDisplayName(unitId);
    const targetName = this.unitDisplayName(targetId);
    // GameState.create_snapshot(): a deep copy (lazy loadout stamping stays off the live state).
    const board = cloneStructured(this.state) as Dict;
    const loadout = loadoutOf(this.ctx);
    const host: ForcedShootHost = {
      weaponsInRange: (uid, tid, b) => (dictOf(dictOf(getEligibleTargets(uid, b, this.targeting))[tid]).weapons_in_range ?? []) as string[],
      unitWeapons: (uid, b) => getUnitWeapons(uid, b, loadout) as { [modelId: string]: string[] },
    };
    const assignments = forcedShootAssignments(host, unitId, targetId, board);
    if (assignments.length === 0) {
      const noneMsg = `${source}: ${unitName} has no ranged weapon that can target ${targetName} — no attacks`;
      this.log(noneMsg);
      gameLog(this.ctx, player, noneMsg, () => `GameEventLog: P${player}: ${noneMsg}`); // add_player_entry (ShootingPhase.gd:5793)
      return;
    }
    const weaponNames = assignments.map((a) => gdStr(dictOf(getWeaponProfile(gdStr(a.weapon_id), board, { legacy: loadout.legacy })).name ?? a.weapon_id));
    const header = `${source}: ${unitName} shoots ${targetName} (normal shooting, auto-resolved) with ${weaponNames.join(', ')}`;
    this.log(header);
    gameLogEntry(this.ctx, 'combat_header', `P${player}: ${header}`); // add_combat_header (ShootingPhase.gd:5800)
    const res = resolveShoot(createAttackEnv(this.ctx, board, loadout), { type: 'SHOOT', actor_unit_id: unitId, payload: { assignments } }, board, this.ctx.seeds.make()) as Dict;
    const diffs = (res.diffs ?? []) as Change[];
    let hits = 0;
    let wounds = 0;
    const resDice = (res.dice ?? []) as Dict[];
    for (const db of resDice) {
      const c = gdStr(db.context ?? '');
      // Every attack here is against the forced target: tag the attack dice with it.
      if (['to_hit', 'auto_hit', 'to_wound'].includes(c) && !Object.prototype.hasOwnProperty.call(db, 'target_unit_id')) db.target_unit_id = targetId;
      this.L.dice_log.push(db);
      this.emit('dice_rolled', db);
      if (c === 'to_hit' || c === 'auto_hit') hits += gdInt(db.successes ?? 0);
      else if (c === 'to_wound') wounds += gdInt(db.successes ?? 0);
    }
    let casualties = 0;
    const damageDiffs: Change[] = [];
    for (const d of diffs) {
      const path = gdStr(d.path ?? '');
      if (path.includes('.models.') && (path.endsWith('.alive') || path.endsWith('.current_wounds'))) damageDiffs.push(d);
      if (path.startsWith(`units.${targetId}.`) && path.endsWith('.alive') && (d as Dict).value === false) casualties++;
    }
    if (diffs.length > 0) {
      // Event attribution (framework F9): the forced shooter's attacks, not the active shooter's.
      windowEventsDetect(w);
      const prev = gdStr(winBase(this.state)._ev_action_attacker ?? '');
      setBase(w, '_ev_action_attacker', unitId);
      this.applyNow(diffs, 'window_followup');
      w.run.syncDiffs.push(...diffs);
      windowEventsDetect(w);
      setBase(w, '_ev_action_attacker', prev);
    }
    this.emit('ai_shooting_visual', { unit_id: unitId, targets: [{ target_unit_id: targetId, weapon_names: weaponNames }], summary: { hits, wounds, saves_passed: 0, saves_failed: 0, casualties } });
    if (damageDiffs.length > 0) this.emit('shooting_damage_applied', { unit_id: unitId, diffs: damageDiffs });
    let summary = `${source}: ${unitName} → ${targetName}: ${hits} hit(s), ${wounds} wound(s), ${casualties} model(s) slain`;
    // LV2-G1: the forced shooter's own [HAZARDOUS] roll(s).
    const hazLines: string[] = [];
    for (let hi = 0; hi < resDice.length; hi++) {
      if (gdStr(resDice[hi].context ?? '') !== 'hazardous_check') continue;
      const line = hazardGameLogLine(resDice.slice(hi, hi + 2));
      if (line !== '') hazLines.push(line);
    }
    if (hazLines.length > 0) summary += ` [${hazLines.join('; ')}]`;
    this.log(summary);
  }

  // ── secondary action + grenade (ShootingPhase.gd:2172, 5864) ──────────

  /** _validate_perform_secondary_action (ShootingPhase.gd:1103). */
  validatePerformSecondaryAction(action: Action): Validation {
    const unitId = gdStr(action.actor_unit_id ?? '');
    if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
    const unit = this.getUnit(unitId);
    if (Object.keys(unit).length === 0) return { valid: false, errors: ['Unit not found'] };
    if ((unit.owner ?? 0) != this.currentPlayer()) return { valid: false, errors: ['Unit does not belong to active player'] };
    if (!this.canUnitPerformAction(unit)) return { valid: false, errors: ['Unit is not eligible to perform an action (same requirements as shooting)'] };
    if (this.attachedGroupHasShot(unitId)) return { valid: false, errors: ['Unit has already shot/acted this phase'] };
    const name = gdStr(payloadOf(action).action_name ?? '');
    if (name === '') return { valid: false, errors: ['Missing action_name in payload'] };
    if (name === 'Plunder') {
      if (this.plunderDoneThisTurn(this.currentPlayer())) return { valid: false, errors: ['Plunder has already been performed this turn (once per turn)'] };
      if (Object.keys(this.plunderTerrainForUnit(unitId, this.currentPlayer())).length === 0) return { valid: false, errors: ['Unit is not within a terrain area outside your territory'] };
    }
    return { valid: true, errors: [] };
  }

  /** _process_perform_secondary_action (ShootingPhase.gd:2172). */
  processPerformSecondaryAction(action: Action): ProcessResult {
    const L = this.L;
    const unitId = gdStr(action.actor_unit_id ?? '');
    const name = gdStr(payloadOf(action).action_name ?? '');
    const unitName = this.unitName(unitId);
    const player = this.currentPlayer();
    this.debug(`ShootingPhase: ${unitName} performs action '${name}' (gives up shooting)`);
    L.units_that_shot.push(unitId);
    const changes: Change[] = [
      { op: 'set', path: `units.${unitId}.flags.has_shot`, value: true },
      { op: 'set', path: `units.${unitId}.flags.performed_action`, value: name },
    ];
    if (L.active_shooter_id === unitId) {
      L.active_shooter_id = '';
      L.pending_assignments = [];
      L.confirmed_assignments = [];
    }
    const data: Dict = { action_name: name, completed: true, unit_id: unitId };
    switch (name) {
      case 'Establish Locus': data.location = this.determineLocusLocation(unitId, player); break;
      case 'Deploy Teleport Homer': data.location = this.determineHomerLocation(unitId, player); break;
      case 'Cleanse': {
        data.location = 'objective';
        const objId = this.determineCleanseObjective(unitId);
        if (objId !== '') data.objective_id = objId;
        break;
      }
      case 'Plunder': {
        data.location = 'terrain';
        data.terrain_id = dictOf(this.plunderTerrainForUnit(unitId, player)).id ?? '';
        break;
      }
    }
    secondaryMissions(this.ctx).on_action_completed(this.ctx, this.state, this.tx, player, data);
    this.log(`${unitName} performs ${name} (gives up shooting)`);
    changes.push(...this.mirrorActionToAttachedGroup(unitId, changes));
    return createResult(true, changes);
  }

  /** SecondaryMissionManager._active_actions[str(player)] (state.secondary_missions.active_actions). */
  activeActions(player: number): Dict[] {
    return arrOf(dictOf(dictOf(this.state.secondary_missions).active_actions)[String(player)]);
  }

  /** _determine_locus_location (ShootingPhase.gd:2598). */
  determineLocusLocation(unitId: string, player: number): string {
    const sm = secondaryMissions(this.ctx);
    const unit = this.getUnit(unitId);
    const opp = player === 1 ? 2 : 1;
    const zone = sm._get_deployment_zone_polygon(this.ctx, this.state, opp);
    if (zone.length > 0 && sm._is_unit_wholly_in_zone(this.ctx, this.state, unit, zone)) return 'opponent_zone';
    const size = dictOf(dictOf(this.state.board).size);
    const w = Number(size.width ?? 44);
    const h = Number(size.height ?? 60);
    const center = { x: (w / 2.0) * 40.0, y: (h / 2.0) * 40.0 };
    if (sm._has_model_within_range(this.ctx, this.state, unit, center, 6.0 * 40.0)) return 'center';
    return 'other';
  }

  /** _determine_homer_location (ShootingPhase.gd:2620). */
  determineHomerLocation(unitId: string, player: number): string {
    const sm = secondaryMissions(this.ctx);
    const unit = this.getUnit(unitId);
    const opp = player === 1 ? 2 : 1;
    const zone = sm._get_deployment_zone_polygon(this.ctx, this.state, opp);
    if (zone.length > 0 && sm._is_unit_wholly_in_zone(this.ctx, this.state, unit, zone)) return 'opponent_zone';
    return 'other';
  }

  /** _determine_cleanse_objective (ShootingPhase.gd:2631). */
  determineCleanseObjective(unitId: string): string {
    const sm = secondaryMissions(this.ctx);
    const unit = this.getUnit(unitId);
    const objectives = arrOf(dictOf(this.state.board).objectives);
    const player = this.currentPlayer();
    let fallback = '';
    for (const obj of objectives) {
      const pos = obj.position;
      if (pos === null || pos === undefined || (Number(pos.x ?? 0) === 0 && Number(pos.y ?? 0) === 0)) continue;
      const objId = gdStr(obj.id ?? '');
      if (gdStr(obj.zone ?? '').startsWith('player')) continue;
      if (!sm._unit_in_objective_range(this.ctx, this.state, unit, obj)) continue;
      if (this.objectiveCleansedThisTurn(player, objId)) {
        if (fallback === '') fallback = objId;
        continue;
      }
      return objId;
    }
    return fallback;
  }

  /** _objective_cleansed_this_turn (ShootingPhase.gd:2663). */
  objectiveCleansedThisTurn(player: number, objId: string): boolean {
    for (const a of this.activeActions(player)) if ((a.action_name ?? '') === 'Cleanse' && truthy(a.completed ?? false) && gdStr(a.objective_id ?? '') === objId) return true;
    return false;
  }

  /** _plunder_done_this_turn (ShootingPhase.gd:2670). */
  plunderDoneThisTurn(player: number): boolean {
    for (const a of this.activeActions(player)) if ((a.action_name ?? '') === 'Plunder' && truthy(a.completed ?? false)) return true;
    return false;
  }

  /** _get_plunder_terrain_for_unit (ShootingPhase.gd:2677). */
  plunderTerrainForUnit(unitId: string, player: number): Dict {
    const unit = this.getUnit(unitId);
    // the official boards: joined bases are one area, and no part of it may be in the player's territory (01.04)
    const areas = officialAreas(this.state);
    if (areas !== null) return areas.find((a) => !areaInTerritory(this.state, a, player) && unitWithinArea(unit, a))?.feature ?? {};
    const territory = secondaryMissions(this.ctx)._get_own_territory_rect(this.ctx, this.state, player);
    for (const terrain of arrOf(dictOf(this.state.board).terrain_features)) {
      if ((terrain.type ?? '') === 'barricade') continue;
      // a new game holds the outline as a packed array, a client's copy as plain points: both must read the same
      const polygon = polygonPx(terrain.polygon);
      if (polygon.length === 0) continue;
      if (Object.keys(territory).length > 0) {
        let anyInside = false;
        for (const p of polygon) {
          if (p.x >= territory.min.x && p.x <= territory.max.x && p.y >= territory.min.y && p.y <= territory.max.y) {
            anyInside = true;
            break;
          }
        }
        if (anyInside) continue;
      }
      for (const m of arrOf(unit.models)) {
        if (!truthy(m.alive ?? true)) continue;
        const pos = m.position;
        if (pos === null || pos === undefined) continue;
        // Geometry2D.is_point_in_polygon (float32 ray cast, on-edge counts as inside), not a plain even-odd test.
        if (isPointInPolygonPx(vec(Number(pos.x ?? 0), Number(pos.y ?? 0)), polygon)) return terrain;
      }
    }
    return {};
  }

  /** _validate_use_grenade_stratagem (ShootingPhase.gd:5864). */
  validateUseGrenadeStratagem(action: Action): Validation {
    const gid = gdStr(action.grenade_unit_id ?? '');
    const tid = gdStr(action.target_unit_id ?? '');
    if (gid === '') return { valid: false, errors: ['Missing grenade_unit_id'] };
    if (tid === '') return { valid: false, errors: ['Missing target_unit_id'] };
    const player = this.currentPlayer();
    const g = this.getUnit(gid);
    if (Object.keys(g).length === 0) return { valid: false, errors: ['Grenade unit not found'] };
    if ((g.owner ?? 0) != player) return { valid: false, errors: ['Grenade unit does not belong to active player'] };
    if (this.L.units_that_shot.includes(gid)) return { valid: false, errors: ['Unit has already shot this phase'] };
    const t = this.getUnit(tid);
    if (Object.keys(t).length === 0) return { valid: false, errors: ['Target unit not found'] };
    if ((t.owner ?? 0) == player) return { valid: false, errors: ['Cannot target friendly units with GRENADE'] };
    const v = canUseStratagem(this.ctx, this.state, player, 'grenade', gid);
    if (!v.can_use) return { valid: false, errors: [v.reason] };
    return { valid: true, errors: [] };
  }

  /** _process_use_grenade_stratagem (ShootingPhase.gd:5901): execute_grenade applies its own diffs; the result carries none. */
  processUseGrenadeStratagem(action: Action): ProcessResult {
    const L = this.L;
    const gid = gdStr(action.grenade_unit_id ?? '');
    const tid = gdStr(action.target_unit_id ?? '');
    const player = this.currentPlayer();
    const result = executeGrenade(this.ctx, this.state, this.tx, player, gid, tid);
    if (!result.success) return createResult(false, [], gdStr(result.error ?? 'Grenade stratagem failed'));
    L.units_that_shot.push(gid);
    if (L.active_shooter_id === gid) {
      L.active_shooter_id = '';
      L.pending_assignments = [];
      L.confirmed_assignments = [];
    }
    const gName = gdStr(dictOf(this.getUnit(gid).meta).display_name ?? dictOf(this.getUnit(gid).meta).name ?? gid);
    const tName = gdStr(dictOf(this.getUnit(tid).meta).display_name ?? dictOf(this.getUnit(tid).meta).name ?? tid);
    const casualties = gdInt(result.casualties ?? 0);
    const message = gdFormat('%s threw GRENADE at %s: rolled %s — %d mortal wound(s), %d casualt%s', [gName, tName, gdStr(result.dice_rolls), gdInt(result.mortal_wounds), casualties, casualties === 1 ? 'y' : 'ies']);
    this.log(message);
    this.emit('grenade_result', { ...result, message });
    const block = { context: 'grenade', rolls_raw: result.dice_rolls ?? [], successes: result.mortal_wounds ?? 0, threshold: '4+', message };
    this.emit('dice_rolled', block);
    this.emit('shooting_resolved', { shooter_id: gid, target_unit_id: tid, casualties, grenade: true });
    return createResult(true, [], message, {
      dice: [block],
      grenade_result: { dice_rolls: result.dice_rolls ?? [], mortal_wounds: result.mortal_wounds ?? 0, casualties, grenade_unit_id: gid, target_unit_id: tid, message },
    });
  }

  /** _is_unit_destroyed (ShootingPhase.gd:4816). */
  isUnitDestroyed(unitId: string): boolean {
    const unit = this.getUnit(unitId);
    if (Object.keys(unit).length === 0) return true;
    const models = arrOf(unit.models);
    if (models.length === 0) return true;
    for (const m of models) if (truthy(m.alive ?? true)) return false;
    return true;
  }

  // ── the interactive path (interactive.ts) ───────────────────────────
  validateAssignTarget(a: Action): Validation { return I.validateAssignTarget(this, a); }
  validateConfirmTargets(): Validation { return I.validateConfirmTargets(this); }
  validateResolveWeaponSequence(a: Action): Validation { return I.validateResolveWeaponSequence(this, a); }
  validateCancelWeaponOrder(): Validation { return I.validateCancelWeaponOrder(this); }
  validateApplySaves(a: Action): Validation { return I.validateApplySaves(this, a); }
  validateAllocateSaves(a: Action): Validation { return I.validateAllocateSaves(this, a); }
  validateContinueSequence(_a: Action): Validation { return I.validateContinueSequence(this); }
  validateStagedContinue(a: Action): Validation { return I.validateStagedContinue(this, a); }
  validateCompleteShootingForUnit(a: Action): Validation { return I.validateCompleteShootingForUnit(this, a); }
  processAssignTarget(a: Action): ProcessResult { return I.processAssignTarget(this, a); }
  processClearAssignment(a: Action): ProcessResult { return I.processClearAssignment(this, a); }
  processConfirmTargets(a: Action): ProcessResult { return I.processConfirmTargets(this, a); }
  continueAfterReactiveStratagems(): ProcessResult { return I.continueAfterReactiveStratagems(this); }
  processResolveShooting(a: Action): ProcessResult { return I.processResolveShooting(this, a); }
  processResolveWeaponSequence(a: Action): ProcessResult { return I.processResolveWeaponSequence(this, a); }
  processCancelWeaponOrder(): ProcessResult { return I.processCancelWeaponOrder(this); }
  processApplySaves(a: Action): ProcessResult { return I.processApplySaves(this, a); }
  processAllocateSaves(a: Action): ProcessResult { return I.processAllocateSaves(this, a); }
  processContinueSequence(a: Action): ProcessResult { return I.processContinueSequence(this, a); }
  stagedContinueToWounds(): ProcessResult { return I.stagedContinueToWounds(this); }
  stagedContinueToSaves(): ProcessResult { return I.stagedContinueToSaves(this); }
  processUseShootingReroll(a: Action): ProcessResult { return I.processUseShootingReroll(this, a); }
  processFastFinishShooting(): ProcessResult { return I.processFastFinishShooting(this); }
  processCompleteShootingForUnit(a: Action): ProcessResult { return I.processCompleteShootingForUnit(this, a); }
  beginAiInteractiveSaves(u: string, s: number, r: Dict, d: Dict[]): ProcessResult { return I.beginAiInteractiveSaves(this, u, s, r, d); }

  secondaryActionOptions(id: string): Dict[] { return A11e.secondaryActionOptions(this, id) as Dict[]; }
  burnObjectiveOptions(id: string): Dict[] { return A11e.burnObjectiveOptions(this, id) as Dict[]; }
  ritualActionOptions(id: string): Dict[] { return A11e.ritualActionOptions(this, id) as Dict[]; }
  terraformActionOptions(id: string): Dict[] { return A11e.terraformActionOptions(this, id) as Dict[]; }
  startable11eActions(id: string): Dict[] { return A11e.startable11eActions(this, id) as Dict[]; }
  /** The staged hit / wound pause (interactive.ts stagedPauseInfo), null when not paused. */
  stagedPauseInfo(): Dict | null { return I.stagedPauseInfo(this); }
  unitHasShootingPhaseActivity(id: string): boolean { return A11e.unitHasShootingPhaseActivity(this, id); }

  // ── not yet ported here (other modules of this folder) ───────────────
  validateUseStratagem(a: Action): Validation { return vUS(this, a); }
  validateStartAction(a: Action): Validation { return A11e.validateStartAction(this, a); }
  validateBurnObjective(a: Action): Validation { return A11e.validateBurnObjective(this, a); }
  validatePerformRitualAction(a: Action): Validation { return A11e.validatePerformRitualAction(this, a); }
  validatePerformTerraformAction(a: Action): Validation { return A11e.validatePerformTerraformAction(this, a); }
  processUseStratagem(a: Action): ProcessResult { return pUS(this, a); }
  processStartAction(a: Action): ProcessResult { return A11e.processStartAction(this, a); }
  processBurnObjective(a: Action): ProcessResult { return A11e.processBurnObjective(this, a); }
  processPerformRitualAction(a: Action): ProcessResult { return A11e.processPerformRitualAction(this, a); }
  processPerformTerraformAction(a: Action): ProcessResult { return A11e.processPerformTerraformAction(this, a); }
  computeFiringDeckPlan(t: string, e: string[]): Dict { return FD.computeFiringDeckPlan(this, t, e) as unknown as Dict; }
  applyFiringDeckLoan(t: string, l: unknown[]): void { FD.applyFiringDeckLoan(this, t, l as never); }
  /** _clear_firing_deck_loan (ShootingPhase.gd:6665). */
  clearFiringDeckLoan(transportId: string): void { FD.clearFiringDeckLoan(this, transportId); }
}

/**
 * A scratch board for save allocation: reads exactly like a copy of the live state whose `units`
 * are deep-copied, everything else shared (terrain, phase logs, managers). The allocation
 * resolvers read the board, and only two kinds of write reach it: applySetDiffsToBoard's
 * units.<id>.models.<i>.<field> sets, and the lazy loadout stamps of the rules queries they run
 * (RulesEngine._ensure_loadout_resolved). So (perf, copy-on-write at unit level) the units a
 * query would stamp are deep-copied here (data/loadout/view.ts unitNeedsLoadoutStamp), the rest
 * are shared until applySetDiffsToBoard first writes one (it then copies that unit). The live
 * state is never written; the results equal a full units copy.
 */
const WORK_UNITS_SOURCE = new WeakMap<object, Dict>();

/**
 * A third kind of write reaches the board: the codex single re-roll grant (Custodes PRIME TARGET,
 * SM AQUILON OPTICS riding it) is spent IN PLACE on the attacker's flags during the damage roll
 * (CustodesCodex11e.auto_single_reroll_damage -> take_single_reroll, GODOT DEFECT Z4-1 copied),
 * and the attacker is read from the board. In Godot that board unit is a copy, so the live unit
 * keeps the grant (g54 SHOOTING#2: Gladiator Lancer's cus11e_prime_target.damage stays true).
 * A unit carrying the grant therefore gets its own flags dict on the board too.
 */
const SINGLE_REROLL_GRANT_FLAG = 'cus11e_prime_target';

function carriesSingleRerollGrant(unit: unknown): boolean {
  const flags = isDict(unit) ? (unit as Dict).flags : undefined;
  return isDict(flags) && isDict((flags as Dict)[SINGLE_REROLL_GRANT_FLAG]);
}

export function unitsWorkBoard(state: Dict): Dict {
  const units = dictOf(state.units);
  const copy: Dict = { ...units };
  for (const id of Object.keys(units)) {
    const u = units[id];
    const grant = carriesSingleRerollGrant(u);
    if (!grant && !unitNeedsLoadoutStamp(u)) {
      // Shared with the live state: read only (the freeze gate checks it, core/board-share.ts).
      copy[id] = boardShare(u);
      continue;
    }
    const c = stampAbsorbingCopy(u) as Dict;
    if (grant) c.flags = { ...dictOf(c.flags) };
    boardShareShared(c, u);
    copy[id] = c;
  }
  const work: Dict = { ...state, units: copy };
  WORK_UNITS_SOURCE.set(work, units);
  return work;
}

/** Copy every unit `work` (a unitsWorkBoard) still shares with the live state: before the live state changes. */
export function detachWorkBoard(work: Dict): void {
  const source = WORK_UNITS_SOURCE.get(work);
  if (source === undefined) return;
  const units = dictOf(work.units);
  // Every unit still shares nested data with the live state (stamp-absorbing copies share it too).
  for (const id of Object.keys(units)) units[id] = cloneStructured(units[id]);
  WORK_UNITS_SOURCE.delete(work);
}

/** _apply_set_diffs_to_board (ShootingPhase.gd:3809): units.<id>.models.<i>.<field> sets on a board copy. */
export function applySetDiffsToBoard(board: Dict, diffs: readonly Change[]): void {
  const source = WORK_UNITS_SOURCE.get(board);
  for (const d of diffs) {
    if (gdStr(d.op ?? '') !== 'set') continue;
    const parts = gdStr(d.path ?? '').split('.');
    if (parts.length !== 5 || parts[0] !== 'units' || parts[2] !== 'models') continue;
    const units = dictOf(board.units);
    // A unit still shared with the live state: copy it before its first write.
    if (source !== undefined && Object.prototype.hasOwnProperty.call(units, parts[1]) && boardSource(units[parts[1]]) === source[parts[1]]) {
      const c = stampAbsorbingCopy(source[parts[1]]);
      boardShareShared(c, source[parts[1]]);
      units[parts[1]] = c;
    }
    const models = arrOf(dictOf(units[parts[1]]).models);
    const mi = gdInt(parts[3]);
    if (mi >= 0 && mi < models.length) models[mi][parts[4]] = d.value;
  }
}

/** The window framework's view of the Shooting phase (BasePhase overrides in ShootingPhase.gd). */
export const SHOOTING_WINDOW_SPEC: WindowPhaseSpec = {
  phaseType: PHASE,
  resume: {
    _resume_after_selected_to_shoot_window: (w, rctx, last) => shootingFor(w.ctx, w.state, w.tx).resumeAfterSelectedToShootWindow(rctx, last),
    _ork11e_resume_after_post_shot_windows: (w) => shootingFor(w.ctx, w.state, w.tx).ork11eRunPostShotWindows(createResult(true, [])),
    // _ork11e_resume_after_hop_splat (ShootingPhase.gd:1674): OrkDetachments11e.hop_splat_after_window, then the CONFIRM_TARGETS tail.
    _ork11e_resume_after_hop_splat: (w, rctx, last) => {
      const sp = shootingFor(w.ctx, w.state, w.tx);
      const hs = sp.ctx.codex.concat('hop_splat_after_window', { ctx: sp.ctx, state: sp.state }, rctx, last) as Change[];
      return sp.mergeFront(hs, I.confirmTargetsTail(sp));
    },
  },
  executeFollowup: (w, player, windowId, followup) => shootingFor(w.ctx, w.state, w.tx).executeWindowFollowup(w, player, windowId, followup),
  attackingUnitId: (w) => gdStr(shootingFor(w.ctx, w.state, w.tx).L.active_shooter_id ?? ''),
  resolvesDeadlyDemise: true,
  resolveDeadlyDemise: (w, unitId) => shootingFor(w.ctx, w.state, w.tx).resolveDeadlyDemiseAfterWindow(unitId),
  // _window_exempt_action (ShootingPhase.gd:1449): a burst of player assignments continues while its first action's
  // deferred unit_selected_to_shoot window is pending (held in _sts_held_actions).
  windowExempt: (ctx, state, type) => type === 'ASSIGN_TARGET' && new ShootingPhase(ctx, state, null).stsDeferredHoldActive(),
};
