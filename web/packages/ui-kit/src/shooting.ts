// The shooting resolution dock (Godot ShootingResolutionDock.gd +
// ShootingController's staged pause / next-weapon / weapon-order handling)
// and the defender's saves step, as DecisionRequests, plus Godot's two
// ShootingController auto-dispatch rules. Everything comes from the engine's
// ShootingPhase: its local state (phase_state.shooting: resolution_state,
// pending_save_data, confirmed_assignments), its dispatch results (staged_pause
// with reroll_available — the engine's own gate — sequential_pause,
// weapon_order_required) and its validate.
//
//   staged hit / wound pause  -> CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES, FAST_FINISH_SHOOTING,
//                                USE_SHOOTING_REROLL {stage, die_index} (when the result says a re-roll is available)
//   next weapon               -> CONTINUE_SEQUENCE / COMPLETE_SHOOTING_FOR_UNIT
//   weapon order              -> forms.ts weaponOrderRequest (RESOLVE_WEAPON_SEQUENCE)
//   saves (defender)          -> ALLOCATE_SAVES (the engine's allocation; manual allocation is the board's)

import type { Action, EngineContext } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { cloneValue } from '@w40k/engine/core';
import { hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { shootingFor } from '@w40k/engine/phases/shooting';
import { getWeaponProfile } from '@w40k/engine/weapons';
import { engineAccepts, weaponOrderRequest } from './forms.ts';
import { diceBlockView } from './log.ts';
import { isDict, unitLabel } from './model.ts';
import type { Dict, State } from './model.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';
import { offerButtons } from './prompt.ts';

const local = (state: State): Dict => ((state.phase_state?.shooting ?? {}) as Dict);

function stageRequest(ctx: EngineContext, state: State, stage: 'hits' | 'wounds', info: Dict, rerollAvailable: boolean): DecisionRequest | null {
  const L = local(state);
  const shooter = String(L.active_shooter_id ?? '');
  if (shooter === '') return null;
  const player = Number(state.units?.[shooter]?.owner ?? state.meta?.active_player ?? 0);
  const next: Action = { type: stage === 'hits' ? 'CONTINUE_TO_WOUNDS' : 'CONTINUE_TO_SAVES', player };
  const fast: Action = { type: 'FAST_FINISH_SHOOTING', player };
  const rolls = ((stage === 'hits' ? info.hit_rolls : info.wound_rolls) ?? []) as number[];
  const options: PromptOption[] = [];
  if (engineAccepts(ctx, state, next)) options.push({ id: 'continue', label: stage === 'hits' ? 'Roll to wound' : 'Roll saves', tone: 'primary', action: next });
  if (engineAccepts(ctx, state, fast)) options.push({ id: 'fast', label: 'Fast roll the rest', tone: 'primary', action: fast });
  if (rerollAvailable) {
    // A die an ability already re-rolled is never re-rolled again (ResolutionDockBase._populate_reroll_chips: locked).
    const evals = (Array.isArray(info.die_evals) ? info.die_evals : []) as Dict[];
    const group = String(info.reroll_label || 'Command Re-roll (1 CP)');
    rolls.forEach((v, i) => {
      if (isDict(evals[i]) && evals[i].rerolled === true) return;
      const a: Action = { type: 'USE_SHOOTING_REROLL', player, payload: { stage, die_index: i } };
      if (engineAccepts(ctx, state, a)) options.push({ id: `rr${i}`, label: `Re-roll die ${i + 1} (${v})`, group, action: a });
    });
  }
  if (options.length === 0) return null;
  const count = stage === 'hits' ? info.hits : info.wounds;
  return {
    key: `shoot-stage:${shooter}:${stage}`,
    dialog: 'ShootingResolutionDock',
    variant: 'dice',
    player,
    title: `${String(info.weapon_name ?? 'Weapon')} → ${String(info.target_name ?? '')}`,
    body: `Weapon ${Number(info.current_weapon_index ?? 0) + 1} of ${Number(info.total_weapons ?? 1)} — ${count ?? '?'} ${stage === 'hits' ? 'hit(s)' : 'wound(s)'}`,
    options,
    dice: rolls.length ? [diceBlockView(state, { context: stage === 'hits' ? 'to_hit' : 'to_wound', unit_id: shooter, rolls, successes: count })] : undefined,
  };
}

function nextWeaponRequest(ctx: EngineContext, state: State, info: Dict): DecisionRequest | null {
  const L = local(state);
  const shooter = String(L.active_shooter_id ?? '');
  const player = Number(state.units?.[shooter]?.owner ?? state.meta?.active_player ?? 0);
  const cont: Action = { type: 'CONTINUE_SEQUENCE', player };
  const done: Action = { type: 'COMPLETE_SHOOTING_FOR_UNIT', player, actor_unit_id: shooter };
  const remaining = Array.isArray(info.remaining_weapons) ? info.remaining_weapons.length : Number(info.weapons_remaining ?? 0);
  const options: PromptOption[] = [];
  if (remaining > 0 && engineAccepts(ctx, state, cont)) options.push({ id: 'next', label: `Next weapon (${remaining} left)`, tone: 'primary', action: cont });
  if (engineAccepts(ctx, state, done)) options.push({ id: 'done', label: 'Complete shooting', tone: remaining > 0 ? 'decline' : 'primary', action: done });
  if (options.length === 0) return null;
  const last = (info.last_weapon_result ?? {}) as Dict;
  return {
    key: `shoot-next:${shooter}`,
    dialog: 'NextWeaponDialog',
    variant: 'dice',
    player,
    title: `${unitLabel(state, shooter)} — weapon resolved`,
    body: String(last.summary ?? last.log_text ?? ''),
    options,
    dice: Array.isArray(info.dice) ? (info.dice as Dict[]).map((d) => diceBlockView(state, d)) : undefined,
  };
}

/** The defender's saves (pending_save_data): the engine allocates and rolls (ALLOCATE_SAVES); the board may offer manual allocation. */
function savesRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  return savesFor(ctx, state, (local(state).pending_save_data ?? []) as Dict[], 'saves');
}

/** The defender's Roll saves for `pending` save data: ALLOCATE_SAVES with no allocations = the engine's own allocation. */
function savesFor(ctx: EngineContext, state: State, pending: Dict[], keyPrefix: string): DecisionRequest | null {
  if (pending.length === 0) return null;
  const first = pending[0];
  const target = String(first.target_unit_id ?? '');
  const defender = Number(state.units?.[target]?.owner ?? 0);
  const a: Action = { type: 'ALLOCATE_SAVES', player: defender, payload: {} };
  if (!engineAccepts(ctx, state, a)) return null;
  const wounds = pending.reduce((n, sd) => n + Number(sd.wounds_to_save ?? sd.wounds ?? 0), 0);
  return {
    key: `${keyPrefix}:${target}`,
    dialog: 'WoundAllocation',
    variant: 'dice',
    player: defender,
    title: `Saves — ${unitLabel(state, target)}`,
    body: `${wounds} wound(s) to save${first.ap !== undefined ? ` (AP ${first.ap})` : ''}. The engine allocates and rolls.`,
    options: [{ id: 'roll', label: 'Roll saves', tone: 'primary', action: a, highlight: [target] }],
  };
}

/**
 * The defender's melee saves (Z4-12): FightPhase waits for the defender's wound allocation
 * (phase_state.fight.awaiting_melee_saves, pending_melee_save_data; FightController's saves step, like the
 * shooting one) — from the state alone, so a hot-seat handoff / reload reaches the defender's seat.
 */
export function meleeSavesRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.FIGHT) return null;
  const f = (state.phase_state?.fight ?? {}) as Dict;
  if (f.awaiting_melee_saves !== true) return null;
  return savesFor(ctx, state, (f.pending_melee_save_data ?? []) as Dict[], 'melee-saves');
}

/**
 * The defender's reactive stratagem while being shot (ShootingController._on_reactive_stratagem_opportunity,
 * ShootingController.gd:3682-3770; StratagemDialog.setup + _build_ui / _create_stratagem_card, the reactive mode):
 * "Reactive Stratagems - Player N", "Your units are being targeted by <shooter>!", "CP Available: N", per card
 * "Use on <unit>" (USE_REACTIVE_STRATAGEM {stratagem_id, target_unit_id}) — an offer folded in from a window keeps
 * its card scheme, variants included (USE_REACTIVE_STRATAGEM with context) — then "Decline All Stratagems" and
 * "Decline — don't offer again this phase" (DECLINE_REACTIVE_STRATAGEM {dont_offer_again}).
 * `data` is the engine's opportunity: {defending_player, available_stratagems [{stratagem, eligible_units} | {stratagem,
 * offer, window_id}], target_unit_ids} — from a dispatch result, or from the state (reactivePending).
 */
function reactiveRequest(state: State, data: Dict): DecisionRequest | null {
  const player = Number(data.defending_player ?? 0);
  const rows = (data.available_stratagems ?? []) as Dict[];
  const options: PromptOption[] = [];
  for (const row of rows) {
    const st = (row.stratagem ?? {}) as Dict;
    const id = String(st.id ?? '');
    if (isDict(row.offer)) {
      options.push(...offerButtons(state, player, String(row.window_id ?? ''), row.offer, (sid, uid, context) => ({ type: 'USE_REACTIVE_STRATAGEM', player, stratagem_id: sid, target_unit_id: uid, ...(context !== null ? { context } : {}) })));
      continue;
    }
    const group = `${String(st.name ?? id)} · ${Number(st.cp_cost ?? 0)} CP`;
    for (const uid of (row.eligible_units ?? []) as string[]) {
      options.push({ id: `${id}|${uid}`, label: `Use on ${unitLabel(state, uid)}`, group, detail: String(st.effect_text ?? st.description ?? ''), highlight: [uid], action: { type: 'USE_REACTIVE_STRATAGEM', player, stratagem_id: id, target_unit_id: uid } });
    }
  }
  if (options.length === 0) return null;
  const shooter = String(local(state).active_shooter_id ?? '');
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  options.push({ id: 'decline-dont-offer', label: "Decline — don't offer again this phase", detail: 'Skip this kind of stratagem prompt for the rest of the phase.', tone: 'decline', action: { type: 'DECLINE_REACTIVE_STRATAGEM', player, dont_offer_again: true } });
  return {
    key: `reactive:${player}`,
    dialog: 'StratagemDialog',
    variant: 'stratagem',
    player,
    title: `Reactive Stratagems - Player ${player}`,
    body: `${shooter !== '' ? `Your units are being targeted by ${unitLabel(state, shooter)}!` : 'Your units are being targeted!'}\nCP Available: ${cp}\nYour opponent is waiting on your decision.`,
    options,
    decline: { id: 'decline', label: 'Decline All Stratagems', tone: 'decline', action: { type: 'DECLINE_REACTIVE_STRATAGEM', player } },
  };
}

/**
 * The reactive decision from the STATE (a reload, a hot-seat handoff, the other seat): ShootingPhase keeps only
 * awaiting_reactive_stratagem and the confirmed targets, so the offers are the engine's own
 * _check_reactive_stratagems on a copy (ShootingPhase.checkReactiveStratagems).
 */
export function reactivePending(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING || local(state).awaiting_reactive_stratagem !== true) return null;
  const sp = shootingFor(ctx, cloneValue(state) as never, null) as unknown as { checkReactiveStratagems(): Dict };
  const r = sp.checkReactiveStratagems();
  return r.has_opportunities === true ? reactiveRequest(state, r) : null;
}

/** Shooting prompts readable from the state alone (after a reload / on the other seat). */
export function shootingRequests(ctx: EngineContext, state: State): DecisionRequest[] {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return [];
  const L = local(state);
  const rs = (L.resolution_state ?? {}) as Dict;
  const out: DecisionRequest[] = [];
  const reactive = reactivePending(ctx, state);
  if (reactive) return [reactive];
  const saves = savesRequest(ctx, state);
  if (saves) out.push(saves);
  if (rs.stage === 'hits_pending' || rs.stage === 'wounds_pending') {
    // The engine reads the pause back with its own re-roll gate (ShootingPhase.stagedPauseInfo), so a
    // state-only host (a reload, the game app's mount) offers the Command Re-roll dice too.
    const pause = (shootingFor(ctx, cloneValue(state) as never, null) as unknown as { stagedPauseInfo(): Dict | null }).stagedPauseInfo();
    if (pause !== null) {
      // The datasheet name: the engine copies Godot's id fallback here (GODOT DEFECT Y4-15).
      const wid = String(rs.staged_weapon_id ?? '');
      const name = String((wid ? (getWeaponProfile(wid, state as never) as Dict).name : '') || pause.weapon_name || '');
      const r = stageRequest(ctx, state, pause.stage === 'hits' ? 'hits' : 'wounds', { ...pause, weapon_name: name, current_weapon_index: pause.current_index }, pause.reroll_available === true);
      if (r) out.push(r);
    }
  } else if (rs.phase === 'awaiting_weapon_order') {
    const shooter = String(L.active_shooter_id ?? '');
    const r = weaponOrderRequest(state, { type: 'CONFIRM_TARGETS', player: Number(state.units?.[shooter]?.owner ?? 0), actor_unit_id: shooter }, { weapon_order_required: true, confirmed_assignments: L.confirmed_assignments ?? [] });
    if (r) out.push(r);
  } else if (saves === null && String(rs.mode ?? '').startsWith('sequential') && engineAccepts(ctx, state, { type: 'CONTINUE_SEQUENCE', player: state.meta?.active_player })) {
    const r = nextWeaponRequest(ctx, state, { remaining_weapons: ((rs.weapon_order ?? []) as unknown[]).slice(Number(rs.current_index ?? 0)) });
    if (r) out.push(r);
  }
  return out;
}

/**
 * Shooting prompts from a dispatch result (the engine's own pause payloads:
 * staged_pause carries reroll_available, sequential_pause the next weapon).
 */
export function shootingRequestFromResult(ctx: EngineContext, state: State, result: Dict | undefined): DecisionRequest | null {
  if (!isDict(result) || Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  if (result.staged_pause === 'hits' || result.staged_pause === 'wounds') {
    const rs = (local(state).resolution_state ?? {}) as Dict;
    const info: Dict = { ...result };
    if (result.staged_pause === 'wounds' && info.wound_rolls === undefined) info.wound_rolls = ((rs.staged_wound_context ?? {}) as Dict).wound_rolls;
    if (result.staged_pause === 'hits' && info.hit_rolls === undefined) info.hit_rolls = ((rs.staged_hit_context ?? {}) as Dict).hit_rolls;
    return stageRequest(ctx, state, result.staged_pause, info, result.reroll_available === true);
  }
  if (result.sequential_pause === true) return nextWeaponRequest(ctx, state, result);
  if (result.reactive_stratagem_opportunity === true) return reactiveRequest(state, result);
  if (Array.isArray(result.save_data_list) && result.save_data_list.length > 0) return savesRequest(ctx, state);
  return null;
}

/**
 * Godot ShootingController's automatic dispatches, for a host to send itself (a HUMAN active seat in
 * non-networked play; Godot runs them on Shooting entry and after each controller / window action):
 *   * one weapon type confirmed -> RESOLVE_WEAPON_SEQUENCE {fast_roll: false} (no order to choose;
 *     ShootingController.gd:3404-3424 _dock_auto_start_single_weapon);
 *   * no shooter selected yet   -> SELECT_SHOOTER {payload: {auto_selected: true}} for the first unit
 *     the phase offers (_refresh_unit_list auto-select, :1434; LV-2: the window opens at its first action).
 * Returns null when nothing is automatic. The action is the engine's to accept (checked here).
 */
export function shootingAutoAction(ctx: EngineContext, state: State, last?: { action: Action; result?: Dict }): Action | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING) return null;
  const L = local(state);
  const r = last?.result;
  if (isDict(r) && r.weapon_order_required === true) {
    const assignments = (r.confirmed_assignments ?? []) as Dict[];
    if (new Set(assignments.map((a) => a.weapon_id)).size === 1) {
      const a: Action = { type: 'RESOLVE_WEAPON_SEQUENCE', player: Number(last?.action.player ?? state.meta?.active_player ?? 0), payload: { weapon_order: assignments, fast_roll: false } };
      return engineAccepts(ctx, state, a) ? a : null;
    }
    return null;
  }
  // Auto-select (ShootingController.set_phase -> _refresh_unit_list(auto_select=true), :1177, 1303-1450):
  // no active shooter, no stratagem window pending or pending its decider (ork11e follow-up included);
  // walk the player's units in Godot's order (BasePhase.get_units_for_player), skip a row whose shooting
  // actor is another unit (an attached character shoots in its bodyguard's row), keep units that can
  // shoot or have shot, hide (with "Show all units" off) rows that have not shot and have no
  // shooting-phase activity, and pick the first not yet shot with an eligible target.
  if (String(L.active_shooter_id ?? '') === '' && !hasPendingStratagemWindow(state as never)) {
    const sp = shootingFor(ctx, cloneValue(state) as never, null) as unknown as {
      pendingStratagemWindowDecider(): number;
      unitsForPlayer(p: number): Array<[string, Dict]>;
      shootingActorFor(id: string): string;
      canUnitShoot(u: Dict): boolean;
      hasEligibleTargets(id: string): boolean;
      unitHasShootingPhaseActivity(id: string): boolean;
    };
    if (sp.pendingStratagemWindowDecider() > 0) return null;
    const player = Number(state.meta?.active_player ?? 0);
    const shot = new Set((L.units_that_shot ?? []) as string[]);
    for (const [id, unit] of sp.unitsForPlayer(player)) {
      if (sp.shootingActorFor(id) !== id) continue;
      if (!sp.canUnitShoot(unit) && !shot.has(id)) continue;
      if (!shot.has(id) && !sp.unitHasShootingPhaseActivity(id)) continue;
      if (shot.has(id) || !sp.hasEligibleTargets(id)) continue;
      return selectShooterAction(ctx, state, id, true);
    }
  }
  return null;
}

/** SELECT_SHOOTER for `unitId` when the engine accepts it (the host's unit pick in the Shooting phase). */
export function selectShooterAction(ctx: EngineContext, state: State, unitId: string, auto = false): Action | null {
  if (Number(state.meta?.phase) !== Phase.SHOOTING || String(local(state).active_shooter_id ?? '') === unitId) return null;
  const a: Action = { type: 'SELECT_SHOOTER', player: Number(state.units?.[unitId]?.owner ?? 0), actor_unit_id: unitId, ...(auto ? { payload: { auto_selected: true } } : {}) };
  return engineAccepts(ctx, state, a) ? a : null;
}
