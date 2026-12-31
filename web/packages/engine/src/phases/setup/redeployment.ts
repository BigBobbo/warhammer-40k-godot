// phases/RedeploymentPhase.gd: the 11e redeploy step between Deployment and
// the first-turn roll-off. Node members -> phase_state.redeploy (same names;
// int player keys -> "1"/"2").
//
// Godot behaviour kept as is (Godot rules defects are copied, plan §10.3):
//   * auto-skip: with no redeploy unit the phase completes by call_deferred
//     (after the current dispatch's cascade);
//   * GameState.set_active_player is a direct write in Godot; here a diff;
//   * GODOT DEFECT Y5-REDEPLOY-ZONE (copied, switchable): _is_in_deployment_zone
//     reads zone["polygon"], but zones carry "poly", so the own-deployment-zone
//     check of SET_REDEPLOY_MODEL_POS always passes (RedeploymentPhase.gd:514-538);
//     the fixed profile reads "poly";
//   * staged positions keep the raw payload numbers (not float32), and
//     CONFIRM_REDEPLOY writes them as is;
//   * END_REDEPLOYMENT_PHASE emits phase_completed inside process_action.
// Razgit's Magik Map / Castellan's Mark / codex redeploy enhancements go
// through FactionAbilityManagerPort (2.8; stub throws when an army has one).

import { godotDefect } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import { groupIds } from '../../rules/reactive-move.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { dist, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { isPointInPolygonPx } from '../../geometry/godot2d.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { REDEPLOY_DEFAULT } from '../state.generated.ts';
import type { RedeployLocal } from '../state.generated.ts';
import { clone, createResult, currentPlayer, getUnit, isEmpty, local, midApply, notNull, setLocal, setupPhaseHandler } from '../base.ts';
import type { Dict } from '../base.ts';
import { servicesOf } from '../services.ts';
import { deploymentZoneForPlayer } from '../base.ts';
import { redeployUnitsForPlayer, unitHasInfiltrators, unitHasRedeploy, unitSkipsCollision } from './queries.ts';

const S = 'redeploy';
const PX_PER_INCH = 40.0;

export const REDEPLOYMENT_ACTIONS = ['BEGIN_REDEPLOY', 'SET_REDEPLOY_MODEL_POS', 'CONFIRM_REDEPLOY', 'SKIP_REDEPLOY', 'SEND_TO_STRATEGIC_RESERVES', 'END_REDEPLOYMENT_PHASE'] as const;

const L = (state: State): RedeployLocal => local<RedeployLocal>(state, S);
const pendingOf = (state: State, player: number): string[] => ((L(state).redeploy_units_pending ?? {})[String(player)] ?? []) as string[];

/** `dest.get("x", dest.x if dest is Vector2 else 0)`: a Dictionary payload's raw numbers. */
function destXY(dest: unknown): { x: number; y: number } {
  const d = (dest ?? {}) as Dict;
  return { x: Number(d.x ?? 0), y: Number(d.y ?? 0) };
}

function setActivePlayer(tx: Tx, player: number): void {
  tx.apply('phase_local', [{ op: 'set', path: 'meta.active_player', value: player }]);
  tx.emit({ type: 'active_player_changed', player, reason: 'redeployment' });
}

// _mark_redeploy_complete as diffs on the section
function markComplete(state: State, unitId: string): Change[] {
  const l = L(state);
  const pending: { [p: string]: string[] } = {};
  for (const p of Object.keys(l.redeploy_units_pending ?? {})) pending[p] = ((l.redeploy_units_pending[p] ?? []) as string[]).filter((_, i, arr) => i !== arr.indexOf(unitId));
  return [setLocal(S, 'redeploy_units_completed', [...((l.redeploy_units_completed ?? []) as string[]), unitId]), setLocal(S, 'redeploy_units_pending', pending)];
}

function checkProgression(state: State, tx: Tx): void {
  const cur = currentPlayer(state);
  if (pendingOf(state, cur).length > 0) return;
  const other = 3 - cur;
  if (pendingOf(state, other).length > 0) setActivePlayer(tx, other);
}

function positionOverlapsOtherModels(ctx: EngineContext, state: State, pos: { x: number; y: number }, baseMm: number, skipUnitId: string): boolean {
  const r = (baseMm / 2.0 / 25.4) * PX_PER_INCH;
  if (unitSkipsCollision(ctx, state, skipUnitId)) return false;
  const p = vec(pos.x, pos.y);
  for (const id of Object.keys(state.units ?? {})) {
    if (unitSkipsCollision(ctx, state, id)) continue;
    const u = state.units[id];
    if ((u.status ?? 0) != UnitStatus.DEPLOYED && (u.status ?? 0) != UnitStatus.MOVED) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      if ((m.alive ?? true) === false || id === skipUnitId || !notNull(m.position)) continue;
      const o = vec(Number(m.position.x ?? 0), Number(m.position.y ?? 0));
      const or = (Number(m.base_mm ?? 32) / 2.0 / 25.4) * PX_PER_INCH;
      if (dist(p, o) < r + or) return true;
    }
  }
  return false;
}

function validate(ctx: EngineContext, state: State, action: Action): Validation {
  const l = L(state);
  const unitId = String(action.unit_id ?? '');
  switch (String(action.type ?? '')) {
    case 'BEGIN_REDEPLOY': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const u = getUnit(state, unitId);
      if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + unitId] };
      const active = currentPlayer(state);
      if ((u.owner ?? 0) != active) return { valid: false, errors: ['Unit does not belong to active player'] };
      if (!unitHasRedeploy(state, unitId)) return { valid: false, errors: ['Unit does not have a redeployment ability: ' + unitId] };
      if ((u.status ?? 0) != UnitStatus.DEPLOYED) return { valid: false, errors: ['Unit must be deployed to redeploy'] };
      if ((l.redeploy_units_completed ?? []).includes(unitId)) return { valid: false, errors: ['Unit has already completed its redeployment'] };
      if (!pendingOf(state, active).includes(unitId)) return { valid: false, errors: ['Unit is not eligible for redeployment'] };
      if (Object.prototype.hasOwnProperty.call(l.active_redeploy ?? {}, unitId)) return { valid: false, errors: ['Unit already has a redeployment in progress'] };
      return { valid: true, errors: [] };
    }
    case 'SET_REDEPLOY_MODEL_POS': {
      const modelId = String(action.model_id ?? '');
      if (unitId === '' || modelId === '') return { valid: false, errors: ['Missing unit_id or model_id'] };
      if (action.destination === null || action.destination === undefined) return { valid: false, errors: ['Missing destination'] };
      if (!Object.prototype.hasOwnProperty.call(l.active_redeploy ?? {}, unitId)) return { valid: false, errors: ['No active redeployment for unit: ' + unitId] };
      const u = getUnit(state, unitId);
      const m = ((u.models ?? []) as Dict[]).find((x) => (x.id ?? '') === modelId);
      if (m === undefined) return { valid: false, errors: ['Model not found: ' + modelId] };
      const dest = destXY(action.destination);
      const dp = vec(dest.x, dest.y);
      const bw = Number(state.board.size.width) * PX_PER_INCH;
      const bh = Number(state.board.size.height) * PX_PER_INCH;
      if (dp.x < 0 || dp.x > bw || dp.y < 0 || dp.y > bh) return { valid: false, errors: ['Model must stay on the battlefield'] };
      const zone = deploymentZoneForPlayer(state, Number(u.owner ?? 0));
      // GODOT DEFECT Y5-REDEPLOY-ZONE: Godot's zone check reads zone["polygon"], the zones carry "poly": it never refuses.
      // Fixed: the zone's "poly" is read too, so a model set up outside its own deployment zone is refused.
      const readPoly = !godotDefect(ctx, 'Y5-REDEPLOY-ZONE');
      if (!isEmpty(zone) && !unitHasInfiltrators(ctx, state, unitId) && !isInDeploymentZone(dp, zone, readPoly)) {
        return { valid: false, errors: ['Model must be placed within own deployment zone'] };
      }
      if (positionOverlapsOtherModels(ctx, state, dp, Number(m.base_mm ?? 32), unitId)) return { valid: false, errors: ['Model cannot overlap with other models'] };
      return { valid: true, errors: [] };
    }
    case 'CONFIRM_REDEPLOY': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const ar = (l.active_redeploy ?? {})[unitId];
      if (ar === undefined) return { valid: false, errors: ['No active redeployment for unit: ' + unitId] };
      const staged = (ar.staged_positions ?? {}) as Dict;
      for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) {
        if ((m.alive ?? true) === false) continue;
        const mid = String(m.id ?? '');
        if (!Object.prototype.hasOwnProperty.call(staged, mid)) return { valid: false, errors: ['All models must have positions before confirming redeployment. Missing: ' + mid] };
      }
      return { valid: true, errors: [] };
    }
    case 'SKIP_REDEPLOY': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const u = getUnit(state, unitId);
      if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + unitId] };
      if ((u.owner ?? 0) != currentPlayer(state)) return { valid: false, errors: ['Unit does not belong to active player'] };
      if (!pendingOf(state, currentPlayer(state)).includes(unitId)) return { valid: false, errors: ['Unit is not eligible for redeployment'] };
      return { valid: true, errors: [] };
    }
    case 'SEND_TO_STRATEGIC_RESERVES': {
      if (unitId === '') return { valid: false, errors: ['Missing unit_id'] };
      const u = getUnit(state, unitId);
      if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + unitId] };
      if ((u.owner ?? 0) != currentPlayer(state)) return { valid: false, errors: ['Unit does not belong to active player'] };
      if (!pendingOf(state, currentPlayer(state)).includes(unitId)) return { valid: false, errors: ['Unit is not eligible for redeployment'] };
      if (unitHasRedeploy(state, unitId)) return { valid: false, errors: ["Only redeploy-enhancement units (Razgit's Magik Map / Encircling Hunter) can be sent to Strategic Reserves"] };
      if (!servicesOf(ctx).FactionAbilityManager.is_razgit_redeploy_available(ctx, state, currentPlayer(state))) return { valid: false, errors: ['No enhancement redeployment slots remaining'] };
      return { valid: true, errors: [] };
    }
    case 'END_REDEPLOYMENT_PHASE':
      return { valid: true, errors: [] };
    default:
      return { valid: false, errors: ['Unknown action type: ' + String(action.type ?? '')] };
  }
}

/**
 * RedeploymentPhase._is_in_deployment_zone. GODOT DEFECT Y5-REDEPLOY-ZONE (copied): reads zone["polygon"]; zones carry
 * "poly", so this is always true. `readPoly` (the fixed profile): "poly" when there is no "polygon".
 */
function isInDeploymentZone(pos: V, zone: Dict, readPoly = false): boolean {
  const polygon = (zone.polygon ?? (readPoly ? zone.poly : undefined) ?? []) as unknown[];
  if (polygon.length === 0) return true;
  const pts: V[] = [];
  for (const pt of polygon) {
    if (pt !== null && typeof pt === 'object') pts.push(vec(Number((pt as Dict).x ?? 0) * PX_PER_INCH, Number((pt as Dict).y ?? 0) * PX_PER_INCH));
  }
  if (pts.length < 3) return true;
  return isPointInPolygonPx(pos, pts);
}

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const l = L(state);
  const unitId = String(action.unit_id ?? '');
  switch (String(action.type ?? '')) {
    case 'BEGIN_REDEPLOY': {
      const original: Dict = {};
      for (const m of (getUnit(state, unitId).models ?? []) as Dict[]) {
        if (notNull(m.position)) original[String(m.id)] = { x: Number(m.position.x ?? 0), y: Number(m.position.y ?? 0) };
      }
      tx.apply('phase_local', [setLocal(S, `active_redeploy.${unitId}`, { staged_positions: {}, original_positions: original })]);
      return createResult(true, []);
    }
    case 'SET_REDEPLOY_MODEL_POS': {
      if (!Object.prototype.hasOwnProperty.call(l.active_redeploy ?? {}, unitId)) return createResult(false, [], 'No active redeployment for unit');
      tx.apply('phase_local', [setLocal(S, `active_redeploy.${unitId}.staged_positions.${String(action.model_id)}`, destXY(action.destination))]);
      return createResult(true, []);
    }
    case 'CONFIRM_REDEPLOY': {
      const ar = (l.active_redeploy ?? {})[unitId];
      if (ar === undefined) return createResult(false, [], 'No active redeployment for unit');
      const staged = (ar.staged_positions ?? {}) as Dict;
      const unit = getUnit(state, unitId);
      const changes: Change[] = [];
      ((unit.models ?? []) as Dict[]).forEach((m, i) => {
        const mid = String(m.id ?? '');
        if (Object.prototype.hasOwnProperty.call(staged, mid)) changes.push({ op: 'set', path: `units.${unitId}.models.${i}.position`, value: { x: staged[mid].x, y: staged[mid].y } });
      });
      midApply(tx, changes);
      tx.apply('phase_local', markComplete(state, unitId));
      const player = Number(unit.owner ?? 0);
      const fam = servicesOf(ctx).FactionAbilityManager;
      if (!unitHasRedeploy(state, unitId) && fam.has_razgit_magik_map(ctx, state, player)) tx.apply('mid_action', fam.mark_razgit_redeploy_used(ctx, state, player));
      tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${S}.active_redeploy.${unitId}` }]);
      checkProgression(state, tx);
      return createResult(true, changes);
    }
    case 'SKIP_REDEPLOY': {
      if (Object.prototype.hasOwnProperty.call(l.active_redeploy ?? {}, unitId)) tx.apply('phase_local', [{ op: 'remove', path: `phase_state.${S}.active_redeploy.${unitId}` }]);
      tx.apply('phase_local', markComplete(state, unitId));
      checkProgression(state, tx);
      return createResult(true, []);
    }
    case 'SEND_TO_STRATEGIC_RESERVES': {
      const unit = getUnit(state, unitId);
      const player = Number(unit.owner ?? 0);
      // GODOT DEFECT REDEPLOY-RESERVES (copied): the unit is only taken off the table ("undeployed", without its leaders) and never
      // arrives; and once the three are used up nothing is offered for the units left, so the game stops. Fixed: the whole
      // attached unit is in strategic reserves (20.02), and with no slot left the units that had one offered are done.
      const fixed = !godotDefect(ctx, 'REDEPLOY-RESERVES');
      const group = fixed ? groupIds(unitId, state as Dict) : [unitId];
      const changes: Change[] = [];
      for (const id of group) {
        changes.push({ op: 'set', path: `units.${id}.status`, value: fixed ? UnitStatus.IN_RESERVES : UnitStatus.UNDEPLOYED });
        if (fixed) changes.push({ op: 'set', path: `units.${id}.reserve_type`, value: 'strategic_reserves' });
        ((getUnit(state, id).models ?? []) as Dict[]).forEach((_m, i) => changes.push({ op: 'set', path: `units.${id}.models.${i}.position`, value: null }));
      }
      midApply(tx, changes);
      tx.apply('mid_action', servicesOf(ctx).FactionAbilityManager.mark_razgit_redeploy_used(ctx, state, player));
      tx.apply('phase_local', markComplete(state, unitId));
      if (fixed) {
        const out = servicesOf(ctx).FactionAbilityManager.get_razgit_redeploys_remaining(ctx, state, player) <= 0;
        for (const id of [...pendingOf(state, player)]) if (group.includes(id) || (out && !unitHasRedeploy(state, id))) tx.apply('phase_local', markComplete(state, id));
      }
      checkProgression(state, tx);
      return createResult(true, changes);
    }
    case 'END_REDEPLOYMENT_PHASE': {
      const completed = [...((l.redeploy_units_completed ?? []) as string[])];
      for (const p of Object.keys(l.redeploy_units_pending ?? {})) for (const id of (l.redeploy_units_pending[p] ?? []) as string[]) if (!completed.includes(id)) completed.push(id);
      tx.apply('phase_local', [setLocal(S, 'redeploy_units_completed', completed), setLocal(S, 'redeploy_units_pending', {}), setLocal(S, 'active_redeploy', {})]);
      completePhase(ctx, state, tx);
      return createResult(true, []);
    }
    default:
      return createResult(false, [], 'Unknown action type: ' + String(action.type ?? ''));
  }
}

function totalPending(state: State): number {
  const p = L(state).redeploy_units_pending ?? {};
  return Object.keys(p).reduce((n, k) => n + ((p[k] ?? []) as unknown[]).length, 0);
}

export const redeploymentPhase = setupPhaseHandler({
  phase: Phase.REDEPLOYMENT,
  section: S,
  defaults: () => clone(REDEPLOY_DEFAULT),
  actionTypes: REDEPLOYMENT_ACTIONS,
  onEnter(ctx, state, tx) {
    const p1 = redeployUnitsForPlayer(ctx, state, 1);
    const p2 = redeployUnitsForPlayer(ctx, state, 2);
    tx.apply('phase_enter', [setLocal(S, 'current_redeploy_player', 1), setLocal(S, 'redeploy_units_pending', { '1': p1, '2': p2 })]);
    if (p1.length + p2.length === 0) return { complete: 'deferred' };
    if (p1.length === 0) {
      tx.apply('phase_enter', [setLocal(S, 'current_redeploy_player', 2)]);
      setActivePlayer(tx, 2);
    } else if (!godotDefect(ctx, 'REDEPLOY-TURN')) {
      // GODOT DEFECT REDEPLOY-TURN (copied): when only seat 1 may redeploy and seat 2 deployed last, the turn stays with seat 2, who has
      // nothing to do, and the game stops. Fixed: seat 1 gets the turn.
      setActivePlayer(tx, 1);
    }
  },
  validate,
  process,
  shouldComplete: (_ctx, state) => totalPending(state) === 0 && Object.keys(L(state).active_redeploy ?? {}).length === 0,
  availableActions: (ctx, state) => redeploymentAvailableActions(ctx, state),
});

/** RedeploymentPhase.get_available_actions (OA-2 Razgit's Magik Map slots via FactionAbilityManager). */
export function redeploymentAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const out: Dict[] = [];
  const l = L(state);
  const cur = currentPlayer(state);
  const fam = servicesOf(ctx).FactionAbilityManager;
  const razgitRemaining = fam.get_razgit_redeploys_remaining(ctx, state, cur);
  const name = (id: string): string => String(getUnit(state, id).meta?.name ?? id);
  const active = l.active_redeploy ?? {};
  for (const id of pendingOf(state, cur)) {
    const isRazgit = !unitHasRedeploy(state, id);
    if (isRazgit && razgitRemaining <= 0) continue;
    // GODOT DEFECT Y2-4 (copied): a Razgit's Magik Map unit is offered BEGIN_REDEPLOY, but
    // _validate_begin_redeploy refuses every unit without a redeploy ability. Fixed (user decision): the
    // enhancement is 10e Freebooter Krew content, not 11e, so no redeploy is offered for it.
    const offerRedeploy = !isRazgit || godotDefect(ctx, 'Y2-4');
    if (!Object.prototype.hasOwnProperty.call(active, id)) {
      if (offerRedeploy) out.push({ type: 'BEGIN_REDEPLOY', unit_id: id, description: `Redeploy ${name(id)}` });
      if (isRazgit && fam.has_razgit_magik_map(ctx, state, cur)) {
        out.push({ type: 'SEND_TO_STRATEGIC_RESERVES', unit_id: id, description: `${fam.get_redeploy_enhancement_name(ctx, state, cur)}: Send ${name(id)} to Strategic Reserves` });
      }
    }
    out.push({ type: 'SKIP_REDEPLOY', unit_id: id, description: `Skip redeployment for ${name(id)}` });
  }
  for (const id of Object.keys(active)) out.push({ type: 'CONFIRM_REDEPLOY', unit_id: id, description: `Confirm redeployment for ${name(id)}` });
  if (totalPending(state) === 0 && Object.keys(active).length === 0) out.push({ type: 'END_REDEPLOYMENT_PHASE', description: 'End Redeployment Phase' });
  return out;
}
