// The 11e ACTIONS system (scripts/rules/ActionsManager.gd, ISS-057, core rules
// 16.00-16.01) and MissionManager's per-unit mission actions (Sabotage /
// Vanguard Operation / Extract Intelligence, MissionManager.gd 1980-2108),
// plus PhaseManager._complete_actions_11e (PhaseManager.gd:556-570).
//
// Godot keeps the action definitions in a static registry (`_definitions`),
// filled by MissionManager._register_mission_actions_11e from
// initialize_dispositions_11e only — load_state never re-registers, so a
// loaded game had no mission actions (port-inventory missions.md R9). Here the
// `mission_*` definitions are DERIVED from `state.mission_manager.
// player_primary_missions` on every lookup (R9 fixed by construction).
// Non-mission definitions (tests / future mission packs) live in an
// ActionRegistry object the caller passes in; there is no module global.
//
// Godot's `_ensure_defaults()` adds the generic `hold_position` action only
// when the registry is EMPTY at the first query. In a game,
// initialize_dispositions_11e runs at game start, before any query, so
// hold_position exists exactly when neither card registers a mission action.
// GODOT DEFECT PM1 (copied): a game whose cards register a mission action has
// no Hold Position action (the generic 16.01 action disappears) — the derived
// registry reproduces that (definitionsFor below).
//
// `_use_counts` ("<player>|<action_id>|<turn>" -> int, the once-per-turn
// limit) is a static Godot Dictionary that is never saved and never reset
// between games in one process. It affects rules (Vanguard Operation is once
// per turn), so it lives in state under the TS-only key
// `mission_manager.action_use_counts` (excluded from the extended hash,
// state/hash.ts EXTENDED_HASH_TS_ONLY); start_action returns the counter write
// in its `changes`. Not copied: Godot loses the counts on load and leaks them
// across games in one process.

import { godotDefectOn } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { str } from '../../compat/format.ts';
import { isUnitEngaged } from '../../rules/engagement.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../../rules/attached.ts';
import { arrOf, dictOf, gdIntOf, get, isAlive, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import { checkAllObjectives } from '../control.ts';
import { MM } from '../state.ts';
import {
  battleRound,
  inArr,
  mmView,
  nearestObjectiveInRange11e,
  playerModelInTerrain11e,
  terrainFeatures,
  unitTerrainAreaInEnemyTerritory11e,
  unitsOf,
} from './helpers.ts';
import { actionCompletes, actionTargets, actionVp, actionVpLater, applyActionEffect, noteActionStarted, publishedActionDefinitions, publishedMissions } from './published.ts';
import type { ActionTarget } from './published.ts';
import { refreshCardActionVisuals11e } from './lifecycle.ts';
import { ACTION_USE_COUNTS_KEY, withMm } from './state.ts';

/** An action definition ({id, name, starts, units: {keywords}, use_limit, completes, effect, ...}). */
export type ActionDef = Dict;

/** ActionsManager.register_default_actions: the generic Hold Position action. */
export const HOLD_POSITION_ACTION: Readonly<ActionDef> = Object.freeze({
  id: 'hold_position',
  name: 'Hold Position',
  starts: 'shooting',
  units: { keywords: ['INFANTRY'] },
  use_limit: '',
  completes: 'end_of_turn',
  effect: 'hold_position',
  description: 'Dig in on this position. The unit gives up shooting and cannot charge this turn; the action completes at the end of your turn.',
});

/**
 * The non-mission part of ActionsManager's registry (register_action /
 * unregister_actions_by_prefix / clear_registry). A game normally passes none
 * (EMPTY_ACTION_REGISTRY): its definitions are derived from state.
 */
export class ActionRegistry {
  private readonly defs = new Map<string, ActionDef>();

  /** ActionsManager.register_action(def). */
  registerAction(def: ActionDef): void {
    this.defs.set(str(get(def, 'id', '')), def);
  }

  /** ActionsManager.unregister_actions_by_prefix(prefix). */
  unregisterActionsByPrefix(prefix: string): void {
    for (const id of [...this.defs.keys()]) if (id.startsWith(prefix)) this.defs.delete(id);
  }

  /** ActionsManager.clear_registry() (the use counts are state: see the header). */
  clearRegistry(): void {
    this.defs.clear();
  }

  entries(): [string, ActionDef][] {
    return [...this.defs.entries()];
  }
}

/** The registry a game uses: no registered definitions (everything derived from state). */
export const EMPTY_ACTION_REGISTRY: ActionRegistry = new ActionRegistry();

/**
 * MissionManager._register_mission_actions_11e as a derivation: the
 * `mission_*` definitions of both players' cards, in Godot's registration
 * order (P1 then P2).
 */
export function missionActionDefinitions(state: State): ActionDef[] {
  const out: ActionDef[] = [];
  const ppm = dictOf(get(dictOf(get(state, MM, {})), 'player_primary_missions', {}));
  for (const pk of ['1', '2']) {
    const player = gdIntOf(pk);
    const cardId = str(get(dictOf(get(ppm, pk, {})), 'id', ''));
    // GODOT DEFECT MISSION-CARDS fixed: every action of the cards in ./published.ts, as printed
    if (publishedMissions(state)) {
      out.push(...publishedActionDefinitions(cardId, pk));
      continue;
    }
    switch (cardId) {
      case 'sabotage':
        out.push({
          id: `mission_sabotage_p${pk}`,
          name: 'Sabotage',
          starts: 'shooting',
          units: {},
          use_limit: '',
          completes: 'end_of_turn',
          effect: 'mission:sabotage',
          mission_check: 'sabotage',
          player,
          description: 'Sabotage the objective this unit is on (non-home). Completes at end of turn: 3 VP per sabotaged objective (+2 in enemy territory).',
        });
        break;
      case 'vanguard_operation':
        out.push({
          id: `mission_vanguard_p${pk}`,
          name: 'Vanguard Operation',
          starts: 'shooting',
          units: {},
          use_limit: 'once_per_turn',
          completes: 'end_of_turn',
          effect: 'mission:vanguard',
          mission_check: 'vanguard',
          player,
          description: "Operate from a terrain area in your opponent's territory. Completes at end of turn if no enemy units are in that area: 4 VP.",
        });
        break;
      case 'gather_intel':
        out.push({
          id: `mission_extract_intel_p${pk}`,
          name: 'Extract Intelligence',
          starts: 'shooting',
          units: {},
          use_limit: '',
          completes: 'end_of_turn',
          effect: 'mission:gather_intel',
          mission_check: 'gather_intel',
          player,
          description: "Extract intelligence at a No Man's Land objective (from Round 2). Completes at end of turn: 7 VP per unit that completed the action.",
        });
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * ActionsManager._definitions for this state, in Godot's iteration order:
 * the registry's own definitions, then the derived mission ones (a
 * re-registration erases and re-appends them); `hold_position` when that is
 * empty (_ensure_defaults).
 */
export function definitionsFor(state: State, registry: ActionRegistry = EMPTY_ACTION_REGISTRY): [string, ActionDef][] {
  // GODOT DEFECT PM1: hold_position only when nothing else is defined (_ensure_defaults on an empty registry)
  const out = new Map<string, ActionDef>();
  for (const [id, def] of registry.entries()) if (!id.startsWith('mission_')) out.set(id, def);
  for (const def of missionActionDefinitions(state)) out.set(str(def.id), def);
  // GODOT DEFECT PM1 (fixed mode, defect fix plan): Godot's hold_position is a placeholder "usable ... before a mission
  // pack is provided" (ActionsManager.gd:35-50); 11e 16.01 takes the actions from the mission pack
  // (docs/rules/40k_11th_edition_core_rules.txt:2792-2796) and no 11e source defines HOLD POSITION: never registered
  if (out.size === 0 && godotDefectOn(state, 'PM1')) out.set('hold_position', HOLD_POSITION_ACTION);
  return [...out.entries()];
}

/** ActionsManager.get_action(id) ({} when unknown). */
export function getAction(state: State, id: string, registry: ActionRegistry = EMPTY_ACTION_REGISTRY): ActionDef {
  for (const [k, def] of definitionsFor(state, registry)) if (k === id) return def;
  return {};
}

function useCountKey(player: number, actionId: string, turn: number): string {
  return `${Math.trunc(player)}|${actionId}|${Math.trunc(turn)}`;
}

/** `_use_counts.get(key, 0)`. */
export function actionUseCount(state: State, player: number, actionId: string, turn: number): number {
  const counts = dictOf(get(dictOf(get(state, MM, {})), ACTION_USE_COUNTS_KEY, {}));
  return gdIntOf(get(counts, useCountKey(player, actionId, turn), 0));
}

function env(ctx: EngineContext, state: State): { ctx: EngineContext; state: State } {
  return { ctx, state };
}

/** ActionsManager._cus11e_conservai (CustodesKatah.conservai_active). */
function conservai(ctx: EngineContext, state: State, unit: Dict): boolean {
  return ctx.codex.any('conservai_active', env(ctx, state), unit);
}

export interface CanStartResult {
  eligible: boolean;
  reasons: string[];
}

/** ActionsManager.can_start_action(unit_id, board): the 16.01 eligibility gates. */
export function canStartAction(ctx: EngineContext, unitId: string, board: State): CanStartResult {
  const unit = dictOf(get(unitsOf(board), unitId, {}));
  if (Object.keys(unit).length === 0) return { eligible: false, reasons: ['unknown unit'] };
  const reasons: string[] = [];
  let onField = false;
  for (const m of arrOf(get(unit, 'models', []))) {
    if (isAlive(m) && get<unknown>(m, 'position', null) !== null) {
      onField = true;
      break;
    }
  }
  if (!onField) reasons.push('not on the battlefield');
  const keywords = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  if (keywords.includes('AIRCRAFT') || keywords.includes('FORTIFICATION')) reasons.push('AIRCRAFT/FORTIFICATION units cannot start actions');
  const flags = dictOf(get(unit, 'flags', {}));
  let cons = conservai(ctx, board, unit);
  cons = cons || ctx.codex.any('action_ignores_engaged_and_shocked', env(ctx, board), unit);
  if (truthy(get(flags, 'battle_shocked', false)) && !cons) reasons.push('battle-shocked units are not eligible to start an action');
  const oc = gdIntOf(get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'objective_control', 0));
  if (oc <= 0) reasons.push("OC characteristic is 0 or '-'");
  const titanic = keywords.includes('TITANIC');
  const neverTooBusy = ctx.codex.any('engaged_can_start_action', env(ctx, board), unitId);
  if (!titanic && !cons && !neverTooBusy && isUnitEngaged(unitId, board)) reasons.push('engaged units cannot start actions (unless TITANIC)');
  let mindOnMission = truthy(get(flags, 'ork11e_mind_on_mission', false));
  // OrkDetachments11e / CustodesDetachments / SMAbilitiesB .move_keeps_action_eligibility (OR; no side effects)
  if (!mindOnMission) mindOnMission = ctx.codex.any('move_keeps_action_eligibility', env(ctx, board), unit);
  if (((truthy(get(flags, 'advanced', false)) || truthy(get(flags, 'fell_back', false))) && !mindOnMission) || truthy(get(flags, 'cannot_start_action', false))) {
    reasons.push('made an advance or fall-back move this turn');
  }
  // GODOT DEFECT MISSION-CARDS fixed: "it started another action this turn" also holds once that action completed (Surveil the
  // Foe completes at once; a unit that may still shoot afterwards could otherwise start one after the other)
  const startedNow = publishedMissions(board) && attachedUnitComponentIds(attachedUnitTargetId(unitId, board), board)
    .some((id) => Number(get(dictOf(get(dictOf(get(unitsOf(board), str(id), {})), 'flags', {})), 'action_started_turn', -1)) === battleRound(board));
  if (get<unknown>(flags, 'performing_action', '') !== '' || startedNow) {
    reasons.push('already started an action this turn');
  } else {
    const units = unitsOf(board);
    for (const pid of attachedUnitComponentIds(attachedUnitTargetId(unitId, board), board)) {
      if (str(pid) !== unitId && str(get(dictOf(get(dictOf(get(units, str(pid), {})), 'flags', {})), 'performing_action', '')) !== '') {
        reasons.push('already started an action this turn (attached unit)');
        break;
      }
    }
  }
  return { eligible: reasons.length === 0, reasons };
}

/**
 * MissionManager.can_start_mission_action_11e(check_id, unit_id, player):
 * the contextual gate of the mission actions. `board` is the state (Godot
 * read MissionManager's members and GameState; the snapshot equals them).
 */
export function canStartMissionAction11e(board: State, checkId: string, unitId: string, player: number): boolean {
  switch (checkId) {
    case 'sabotage':
      return nearestObjectiveInRange11e(board, unitId, 'non_home', player) !== '';
    case 'vanguard':
      return unitTerrainAreaInEnemyTerritory11e(board, unitId, player) !== '';
    case 'gather_intel': {
      if (battleRound(board) < 2) return false;
      const st = dictOf(get(mmView(board).d.primary_state_11e, String(player), {}));
      const objId = nearestObjectiveInRange11e(board, unitId, 'nml', player);
      return objId !== '' && !inArr(get(st, 'intel_tokens', []), objId);
    }
    default:
      return false;
  }
}

/** ActionsManager._mission_gate_ok: owning player + contextual check. */
function missionGateOk(ctx: EngineContext, def: ActionDef, unitId: string, unit: Dict, player: number, board: State): boolean {
  if (Object.hasOwn(def, 'player')) {
    const owner = gdIntOf(get(unit, 'owner', player));
    if (gdIntOf(def.player) !== owner) return false;
  }
  if (get<unknown>(def, 'mission_check', '') !== '') {
    if (publishedMissions(board)) return actionTargets(ctx, board, str(def.mission_check), unitId, gdIntOf(get(unit, 'owner', player))).length > 0;
    if (!canStartMissionAction11e(board, str(def.mission_check), unitId, gdIntOf(get(unit, 'owner', player)))) return false;
  }
  return true;
}

export interface StartableAction {
  id: string;
  name: unknown;
  description: unknown;
  /** Games with the published cards: what the unit may name, the VP it earns and whether it would complete as things stand. */
  /** vp_later: what it goes on earning in each later turn. */
  targets?: (ActionTarget & { vp_value: number; vp_later: number; on_track: boolean })[];
}

/** ActionsManager.get_startable_actions(unit_id, board, player = -1, turn = -1). */
export function getStartableActions(
  ctx: EngineContext,
  unitId: string,
  board: State,
  player = -1,
  turn = -1,
  registry: ActionRegistry = EMPTY_ACTION_REGISTRY,
): StartableAction[] {
  const out: StartableAction[] = [];
  if (!canStartAction(ctx, unitId, board).eligible) return out;
  const unit = dictOf(get(unitsOf(board), unitId, {}));
  const unitKws = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  for (const [actionId, def] of definitionsFor(board, registry)) {
    let ok = true;
    for (const kw of arrOf(get(dictOf(get(def, 'units', {})), 'keywords', []))) {
      if (!unitKws.includes(str(kw))) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (get<unknown>(def, 'use_limit', '') === 'once_per_turn' && player >= 0 && turn >= 0) {
      if (actionUseCount(board, player, actionId, turn) >= 1) continue;
    }
    if (!missionGateOk(ctx, def, unitId, unit, player, board)) continue;
    const entry: StartableAction = { id: actionId, name: get(def, 'name', actionId), description: get(def, 'description', '') };
    if (publishedMissions(board) && get<unknown>(def, 'mission_check', '') !== '') {
      const check = str(def.mission_check);
      const owner = gdIntOf(get(unit, 'owner', player));
      entry.targets = actionTargets(ctx, board, check, unitId, owner).map((t) => ({ ...t, vp_value: actionVp(board, check, unitId, owner, t.id), vp_later: actionVpLater(board, check, unitId, owner, t.id), on_track: actionCompletes(ctx, board, check, unitId, owner, t.id) }));
    }
    out.push(entry);
  }
  return out;
}

export interface StartActionResult {
  success: boolean;
  errors: string[];
  changes: Change[];
}

/** StateSchema.path_unit_flag. */
function flagPath(unitId: string, flag: string): string {
  return `units.${unitId}.flags.${flag}`;
}

/**
 * ActionsManager.start_action(unit_id, action_id, board, player, turn):
 * {success, errors, changes}. A once-per-turn start also returns the use
 * counter write (`mission_manager.action_use_counts.<key>`, TS-only; Godot
 * bumped its static dict here).
 */
export function startAction(
  ctx: EngineContext,
  unitId: string,
  actionId: string,
  board: State,
  player: number,
  turn: number,
  registry: ActionRegistry = EMPTY_ACTION_REGISTRY,
): StartActionResult {
  const def = getAction(board, actionId, registry);
  if (Object.keys(def).length === 0) return { success: false, errors: [`unknown action '${actionId}'`], changes: [] };
  const elig = canStartAction(ctx, unitId, board);
  if (!elig.eligible) return { success: false, errors: elig.reasons, changes: [] };
  const unit = dictOf(get(unitsOf(board), unitId, {}));
  const kws = arrOf(get(dictOf(get(unit, 'meta', {})), 'keywords', []));
  for (const kw of arrOf(get(dictOf(get(def, 'units', {})), 'keywords', []))) {
    if (!kws.includes(str(kw))) return { success: false, errors: [`unit lacks required keyword ${str(kw)}`], changes: [] };
  }
  if (!missionGateOk(ctx, def, unitId, unit, player, board)) {
    return { success: false, errors: [`${str(get(def, 'name', actionId))} is not available to this unit right now`], changes: [] };
  }
  const counterChanges: Change[] = [];
  if (get<unknown>(def, 'use_limit', '') === 'once_per_turn') {
    const n = actionUseCount(board, player, actionId, turn);
    if (n >= 1) return { success: false, errors: [`${str(get(def, 'name', actionId))} already started this turn`], changes: [] };
    counterChanges.push({ op: 'set', path: `${MM}.${ACTION_USE_COUNTS_KEY}.${useCountKey(player, actionId, turn)}`, value: n + 1 });
  }
  const titanic = kws.includes('TITANIC');
  const changes: Change[] = [
    { op: 'set', path: flagPath(unitId, 'performing_action'), value: actionId },
    { op: 'set', path: flagPath(unitId, 'action_started_turn'), value: turn },
    { op: 'set', path: flagPath(unitId, 'cannot_charge'), value: true },
  ];
  if (!titanic && !conservai(ctx, board, unit) && !ctx.codex.any('action_keeps_shooting', env(ctx, board), unit)) {
    changes.push({ op: 'set', path: flagPath(unitId, 'cannot_shoot'), value: true });
  }
  return { success: true, errors: [], changes: [...changes, ...counterChanges] };
}

/** ActionsManager.on_unit_moved(unit_id, unit, move_type_id): cancellation diffs ([] = none). */
export function onUnitMoved(unitId: string, unit: Dict, moveTypeId: string): Change[] {
  if (get<unknown>(dictOf(get(unit, 'flags', {})), 'performing_action', '') === '') return [];
  if (moveTypeId === 'pile_in' || moveTypeId === 'consolidation') return [];
  return [
    { op: 'set', path: flagPath(unitId, 'performing_action'), value: '' },
    { op: 'set', path: flagPath(unitId, 'action_failed'), value: true },
  ];
}

export interface CompletedAction {
  unit_id: string;
  action_id: string;
  effect: unknown;
}

/** ActionsManager.complete_actions(trigger, board): pure; returns the diffs (not applied). */
export function completeActions(
  state: State,
  trigger: string,
  registry: ActionRegistry = EMPTY_ACTION_REGISTRY,
  completes: (unitId: string, def: ActionDef) => boolean = () => true,
): { completed: CompletedAction[]; changes: Change[] } {
  const completed: CompletedAction[] = [];
  const changes: Change[] = [];
  const units = unitsOf(state);
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    const flags = dictOf(get(unit, 'flags', {}));
    const actionId = str(get(flags, 'performing_action', ''));
    if (actionId === '') continue;
    const def = getAction(state, actionId, registry);
    if (Object.keys(def).length === 0 || str(get(def, 'completes', '')) !== trigger) continue;
    if (truthy(get(flags, 'battle_shocked', false)) || !completes(unitId, def)) {
      changes.push({ op: 'set', path: flagPath(unitId, 'performing_action'), value: '' });
      changes.push({ op: 'set', path: flagPath(unitId, 'action_failed'), value: true });
      continue;
    }
    completed.push({ unit_id: unitId, action_id: actionId, effect: get(def, 'effect', '') });
    changes.push({ op: 'set', path: flagPath(unitId, 'performing_action'), value: '' });
    changes.push({ op: 'set', path: flagPath(unitId, 'action_completed'), value: actionId });
  }
  return { completed, changes };
}

/**
 * MissionManager.on_mission_action_started_11e(action_id, unit_id, player)
 * (ShootingPhase hook): from now the action path is authoritative for that
 * card rule this turn.
 */
export function onMissionActionStarted11e(
  ctx: EngineContext,
  state: State,
  tx: Tx,
  actionId: string,
  unitId: string,
  player: number,
  registry: ActionRegistry = EMPTY_ACTION_REGISTRY,
  targetId = '',
): void {
  withMm(ctx, state, tx, (w) => {
    const st = w.pst(player);
    if (Object.keys(st).length === 0) return;
    const def = getAction(state, actionId, registry);
    if (publishedMissions(state)) {
      const check = str(get(def, 'mission_check', ''));
      noteActionStarted(w, check, unitId, player, targetId !== '' ? targetId : (actionTargets(ctx, state, check, unitId, player)[0]?.id ?? ''));
      w.log(`11e mission action ${actionId} started by ${unitId} (P${player})`);
      refreshCardActionVisuals11e(w);
      return;
    }
    switch (str(get(def, 'effect', ''))) {
      case 'mission:sabotage':
        st.sabotage_started_this_turn = true;
        break;
      case 'mission:vanguard':
        st.vanguard_started_this_turn = true;
        break;
      case 'mission:gather_intel':
        st.intel_started_this_turn = true;
        st.card_action_resolved_this_turn = true;
        break;
      default:
        break;
    }
    w.log(`11e mission action ${actionId} started by ${unitId} (P${player})`);
  });
}

/**
 * MissionManager.on_mission_action_completed_11e(unit_id, effect)
 * (PhaseManager hook): resolve the completed action's target from the unit's
 * position now and write the scoring state.
 */
export function onMissionActionCompleted11e(ctx: EngineContext, state: State, tx: Tx, unitId: string, effect: string): void {
  withMm(ctx, state, tx, (w) => {
    const unit = dictOf(get(unitsOf(state), unitId, {}));
    const player = gdIntOf(get(unit, 'owner', 0));
    const st = w.pst(player);
    if (Object.keys(st).length === 0) return;
    if (publishedMissions(state)) {
      applyActionEffect(w, effect.slice('mission:'.length), unitId, player);
      refreshCardActionVisuals11e(w);
      return;
    }
    switch (effect) {
      case 'mission:sabotage': {
        const objId = nearestObjectiveInRange11e(state, unitId, 'non_home', player);
        if (objId !== '' && !inArr(get(st, 'sabotaged_this_turn', []), objId)) {
          if (!Array.isArray(st.sabotaged_this_turn)) st.sabotaged_this_turn = [];
          (st.sabotaged_this_turn as unknown[]).push(objId);
          w.log(`11e Sabotage completed on ${objId} by ${unitId} (P${player})`);
        }
        break;
      }
      case 'mission:vanguard': {
        const fid = unitTerrainAreaInEnemyTerritory11e(state, unitId, player);
        if (fid !== '') {
          let enemyInside = false;
          for (const feature of terrainFeatures(state)) {
            if (get<unknown>(feature, 'id', '') === fid) {
              enemyInside = playerModelInTerrain11e(state, 3 - player, feature);
              break;
            }
          }
          if (!enemyInside) {
            st.vanguard_completed_this_turn = true;
            w.log(`11e Vanguard Operation completed in ${fid} by ${unitId} (P${player})`);
          }
        }
        break;
      }
      case 'mission:gather_intel': {
        const objId = nearestObjectiveInRange11e(state, unitId, 'nml', player);
        if (objId !== '') {
          if (!inArr(get(st, 'intel_tokens', []), objId)) {
            if (!Array.isArray(st.intel_tokens)) st.intel_tokens = [];
            (st.intel_tokens as unknown[]).push(objId);
          }
          st.intel_units_this_turn = gdIntOf(get(st, 'intel_units_this_turn', 0)) + 1;
          w.log(`11e Extract Intelligence completed at ${objId} by ${unitId} (P${player})`);
        }
        break;
      }
      default:
        break;
    }
    refreshCardActionVisuals11e(w);
  });
}

/**
 * PhaseManager._complete_actions_11e(player) (the ISS-038 end-of-turn hook):
 * complete_actions("end_of_turn") against the live state, applied, then the
 * mission effects resolved in MissionManager.
 */
export function completeActions11e(ctx: EngineContext, state: State, tx: Tx, _player: number, registry: ActionRegistry = EMPTY_ACTION_REGISTRY): CompletedAction[] {
  const published = publishedMissions(state);
  if (published) {
    // 14.02.01: "the first thing players do" at the end of the turn is to determine control; the actions ask for it
    const control = checkAllObjectives(state, ctx, { phaseEnd: true });
    tx.apply('turn_ending_hook', control.changes);
    for (const e of control.events) tx.emit(e);
  }
  const result = completeActions(state, 'end_of_turn', registry, (unitId, def) => {
    if (!published || get<unknown>(def, 'mission_check', '') === '') return true;
    const player = gdIntOf(get(dictOf(get(unitsOf(state), unitId, {})), 'owner', 0));
    const target = str(get(dictOf(get(dictOf(get(mmView(state).d.primary_state_11e, String(player), {})), 'action_targets', {})), unitId, ''));
    return actionCompletes(ctx, state, str(def.mission_check), unitId, player, target);
  });
  if (result.changes.length > 0) tx.apply('turn_ending_hook', result.changes);
  for (const c of result.completed) {
    ctx.logger.debug(`PhaseManager: [11e ACTIONS] ${c.unit_id} completed action '${c.action_id}' (effect: ${str(c.effect)})`);
    if (str(c.effect).startsWith('mission:')) onMissionActionCompleted11e(ctx, state, tx, c.unit_id, str(c.effect));
  }
  return result.completed;
}

/**
 * The ActionsManager the Shooting phase calls (phases/shooting/actions-11e.ts
 * ActionsManagerPort, its default; ctx.services.ActionsManager entries still
 * override): ActionsManager.gd's static API over the derived definitions.
 * `board` is the state the phase passes (GameState.create_snapshot() in Godot;
 * read only). get_action takes the state too: the mission definitions are
 * derived from it (Godot's static registry, see the header).
 */
export const MISSIONS_ACTIONS_MANAGER = Object.freeze({
  get_startable_actions: (ctx: EngineContext, unitId: string, board: State, player: number, turn: number): Dict[] => getStartableActions(ctx, unitId, board, player, turn) as unknown as Dict[],
  can_start_action: (ctx: EngineContext, unitId: string, board: State): { eligible: boolean; reasons: string[] } => canStartAction(ctx, unitId, board),
  start_action: (ctx: EngineContext, unitId: string, actionId: string, board: State, player: number, turn: number): StartActionResult => startAction(ctx, unitId, actionId, board, player, turn),
  get_action: (_ctx: EngineContext, actionId: string, board: State): Dict => getAction(board, actionId),
});

/** MissionManager.on_mission_action_started_11e as the Shooting phase calls it (its live state and Tx). */
export function missionActionStartedHook(ctx: EngineContext, sp: { state: State; tx: Tx }, actionId: string, unitId: string, player: number, targetId = ''): void {
  onMissionActionStarted11e(ctx, sp.state, sp.tx, actionId, unitId, player, EMPTY_ACTION_REGISTRY, targetId);
}
