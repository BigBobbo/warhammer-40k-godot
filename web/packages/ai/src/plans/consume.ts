// AI plan consumption (AIDecisionMaker.gd:667-1427, PM-2a/PM-2b/PM-3):
// plan state, auto-match, deployment order and placements (seat-2 mirrored),
// formations declarations, the post-formations reserves retrofit, earmarks and
// the plan's profile fragment. A plan is an INTENT with a fallback chain:
// anything that will not validate falls back to the formula for that unit.

import { add, dist, divS, gdFormat, str, vec, type V } from '@w40k/engine/compat';
import { godotDefect, godotDefectOn } from '@w40k/engine/engine';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam, loadPlayerProfile, plansEnabled } from '../params.ts';
import { recordChoice } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { findPlanFor, resolveUnitId } from './match.ts';
import {
  BOARD_HEIGHT_PX,
  BOARD_WIDTH_PX,
  PIXELS_PER_INCH,
  dn,
  getAllDeployedModelPositions,
  getDeploymentZonePolygonPixels,
  modelBoundingRadiusPx,
  positionCollidesWithDeployed,
  posOf,
  resolveFormationCollisions,
  shapeInsidePolygon,
  type Obstacle,
  type ZoneBounds,
} from '../util.ts';

const PLAN_BOARD_WIDTH_IN = AI_CONSTS.PLAN_BOARD_WIDTH_IN.value as number;
const PLAN_BOARD_HEIGHT_IN = AI_CONSTS.PLAN_BOARD_HEIGHT_IN.value as number;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);

// ---------------------------------------------------------------- state

/** _plan_log */
export function planLog(c: AiContext, msg: string): void {
  c.log(`AIDecisionMaker: [plan] ${msg}`);
  c.debug(`[AIDecisionMaker/plan] ${msg}`);
}

/** _plan_log_once */
export function planLogOnce(c: AiContext, key: string, msg: string): void {
  if (c.mem.config.planLoggedOnce.has(key)) return;
  c.mem.config.planLoggedOnce.set(key, true);
  planLog(c, msg);
}

/** set_player_plan(player, plan): explicit plan (after AIPlayer.configure, which clears plans). */
export function setPlayerPlan(c: AiContext, player: number, plan: Dict): void {
  if (isEmpty(plan)) {
    clearPlayerPlan(c, player);
    return;
  }
  c.mem.config.playerPlans.set(player, plan);
  c.mem.config.planAutoMatchAttempted.set(player, true);
  applyPlanProfileFragment(c, player, plan);
  const deployment = get(plan, 'deployment', {});
  const placements = isDict(deployment) ? (get(deployment, 'placements', []) as unknown[]) : [];
  planLog(c, `Set plan '${str(get(plan, 'name', '?'))}' for player ${player} (${placements.length} placement(s), ${(get(plan, 'earmarks', []) as unknown[]).length} earmark(s))`);
}

/** clear_player_plan */
export function clearPlayerPlan(c: AiContext, player: number): void {
  c.mem.config.playerPlans.delete(player);
  c.mem.config.planAutoMatchAttempted.delete(player);
  planLog(c, `Cleared plan for player ${player}`);
}

/** suppress_player_plan: "None" — no plan and no auto-match for this seat. */
export function suppressPlayerPlan(c: AiContext, player: number): void {
  c.mem.config.playerPlans.delete(player);
  c.mem.config.planAutoMatchAttempted.set(player, true);
  planLog(c, `Suppressed plans for player ${player} (no plan, no auto-match)`);
}

/** get_player_plan */
export function getPlayerPlan(c: AiContext, player: number): Dict {
  return c.mem.config.playerPlans.get(player) ?? {};
}

/** _resolve_plan_for: the explicit plan, else ONE auto-match attempt per player per game. */
export function resolvePlanFor(c: AiContext, player: number, snapshot: Dict): Dict {
  if (!plansEnabled(c.mem)) return {};
  const cfg = c.mem.config;
  if (cfg.playerPlans.has(player)) return cfg.playerPlans.get(player)!;
  if (cfg.planAutoMatchAttempted.get(player) === true) return {};
  cfg.planAutoMatchAttempted.set(player, true);
  const found = findPlanFor(c, player, snapshot);
  if (!isEmpty(found)) {
    cfg.playerPlans.set(player, found);
    applyPlanProfileFragment(c, player, found);
    planLog(c, `Auto-matched plan '${str(get(found, 'name', '?'))}' for player ${player}`);
  }
  return found;
}

/** apply_plan_profile_fragment: install the plan's profile_fragment unless the player has an explicit profile. */
export function applyPlanProfileFragment(c: AiContext, player: number, plan: Dict): void {
  if (isEmpty(plan) || !plansEnabled(c.mem)) return;
  const fragment = get(plan, 'profile_fragment', {});
  if (!isDict(fragment)) return;
  if (isEmpty(get(fragment, 'parameters', {})) && isEmpty(get(fragment, 'rules', []))) return;
  if (c.mem.config.playerProfiles.has(player)) {
    planLog(c, `Player ${player} already has an explicit profile — plan '${str(get(plan, 'name', '?'))}' fragment NOT applied`);
    return;
  }
  loadPlayerProfile(c.mem, player, fragment, c.log);
  planLog(c, `Applied plan '${str(get(plan, 'name', '?'))}' profile_fragment for player ${player}`);
}

// ---------------------------------------------------------------- deployment

/** _plan_deployment_section */
export function planDeploymentSection(plan: Dict): Dict {
  const d = get(plan, 'deployment', {});
  return isDict(d) ? d : {};
}

/** _plan_live_unit_id */
export function planLiveUnitId(planUnitId: string, player: number, snapshot: Dict): string {
  return resolveUnitId(planUnitId, player, get(snapshot, 'units', {}) as Dict);
}

/** _plan_pick_deploy_action: the DEPLOY_UNIT for the earliest plan-order unit still undeployed. */
export function planPickDeployAction(plan: Dict, deployActions: readonly Dict[], player: number, snapshot: Dict): Dict {
  const order = get(planDeploymentSection(plan), 'order', []);
  if (!Array.isArray(order)) return {};
  const byUnit = new Map<string, Dict>();
  for (const a of deployActions) byUnit.set(str(get(a, 'unit_id', '')), a);
  for (const puid of order) {
    const live = planLiveUnitId(str(puid), player, snapshot);
    if (live === '') continue;
    if (byUnit.has(live)) return byUnit.get(live)!;
  }
  return {};
}

/** _plan_placement_for */
export function planPlacementFor(plan: Dict, liveUnitId: string, player: number, snapshot: Dict): Dict {
  for (const p of get(planDeploymentSection(plan), 'placements', []) as unknown[]) {
    if (!isDict(p)) continue;
    if (planLiveUnitId(str(get(p, 'unit', '')), player, snapshot) === liveUnitId) return p;
  }
  return {};
}

/** _plan_positions_px: models_inches -> px (mirrored for seat 2); [] when the plan does not cover every model. */
export function planPositionsPx(placement: Dict, modelCount: number, player: number): V[] {
  const raw = get(placement, 'models_inches', []);
  if (!Array.isArray(raw) || raw.length < modelCount) return [];
  const mirror = player !== 1;
  const out: V[] = [];
  for (let i = 0; i < modelCount; i++) {
    const pair = raw[i];
    if (!Array.isArray(pair) || pair.length < 2) return [];
    let x = gdFloat(pair[0]);
    let y = gdFloat(pair[1]);
    if (mirror) {
      x = PLAN_BOARD_WIDTH_IN - x;
      y = PLAN_BOARD_HEIGHT_IN - y;
    }
    out.push(vec(x * PIXELS_PER_INCH, y * PIXELS_PER_INCH));
  }
  return out;
}

/** _plan_shapes_overlap (shape-aware, as DeploymentPhase._position_overlaps_existing_models_shape). */
export function planShapesOverlap(c: AiContext, posA: V, modelA: Dict, posB: V, modelB: Dict): boolean {
  return c.measurement.shapesOverlap(posA, modelA, 0.0, posB, modelB, gdFloat(get(modelB, 'rotation', 0.0)));
}

/** _plan_positions_legal: everything DeploymentPhase will check, so a plan never emits an illegal action. */
export function planPositionsLegal(c: AiContext, positions: readonly V[], unit: Dict, _player: number, _snapshot: Dict,
  zonePoly: readonly V[], deployed: readonly Obstacle[], baseMm: number, baseType: unknown, baseDimensions: unknown): boolean {
  const models = get(unit, 'models', []) as Dict[];
  if (positions.length !== models.length) return false;
  const radius = modelBoundingRadiusPx(baseMm, baseType, baseDimensions);
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    const mi = models[i];
    if (!shapeInsidePolygon(c, pos, mi, radius, zonePoly)) return false;
    for (const dm of deployed) if (planShapesOverlap(c, pos, mi, dm.position, dm as unknown as Dict)) return false;
    for (let j = i + 1; j < positions.length; j++) if (planShapesOverlap(c, pos, mi, positions[j], models[j])) return false;
    if (c.measurement.modelOverlapsAnyWall(mi, pos, 0.0, keywords)) return false;
    if (c.measurement.modelOutsideBoard(pos, { ...mi, position: { x: pos.x, y: pos.y }, rotation: 0.0 })) return false;
  }
  if (positions.length > 1) {
    const cm = positions.map((p, i) => ({ ...models[i], position: { x: p.x, y: p.y }, rotation: 0.0, alive: true }));
    if (!c.measurement.checkUnitCoherency(cm).coherent) return false;
  }
  return true;
}

/** _plan_deployment_action: a DEPLOY_UNIT from the plan (repaired if needed), or {} to use the formula. */
export function planDeploymentAction(c: AiContext, plan: Dict, unitId: string, unit: Dict, player: number, snapshot: Dict, zone: ZoneBounds): Dict {
  const planName = str(get(plan, 'name', '?'));
  const placement = planPlacementFor(plan, unitId, player, snapshot);
  if (isEmpty(placement)) return {};
  const models = get(unit, 'models', []) as Dict[];
  if (models.length === 0) return {};
  let positions = planPositionsPx(placement, models.length, player);
  if (positions.length === 0) {
    planLogOnce(c, `${player}:${unitId}:models`, `Plan '${planName}' covers ${unitId} with fewer positions than it has models — using the formula`);
    return {};
  }
  const first = models[0];
  const baseMm = gdInt(get(first, 'base_mm', 32));
  const baseType = str(get(first, 'base_type', 'circular'));
  const baseDims = get(first, 'base_dimensions', {});
  const zonePoly = getDeploymentZonePolygonPixels(snapshot, player);
  const deployed = getAllDeployedModelPositions(snapshot);
  let repaired = false;
  if (!planPositionsLegal(c, positions, unit, player, snapshot, zonePoly, deployed, baseMm, baseType, baseDims)) {
    const cand = resolveFormationCollisions(c, positions, baseMm, deployed, zone, baseType, baseDims);
    if (planPositionsLegal(c, cand, unit, player, snapshot, zonePoly, deployed, baseMm, baseType, baseDims)) {
      positions = cand;
      repaired = true;
    } else {
      planLogOnce(c, `${player}:${unitId}:illegal`, `Plan '${planName}' placement for ${unitId} did not validate and repair failed — using the formula`);
      return {};
    }
  }
  const rotations = positions.map(() => 0.0);
  const unitName = dn(unit, unitId);
  let centroid: V = { x: 0, y: 0 };
  for (const p of positions) centroid = add(centroid, p);
  centroid = divS(centroid, positions.length);
  recordChoice(c.mem, 'deployment', unitId, unitName, [{
    description: gdFormat("plan '%s' placement (%.0f, %.0f)", [planName, centroid.x, centroid.y]),
    score: 1.0, key: '0', pos: [centroid.x, centroid.y], score_breakdown: { plan: 1.0 },
  }], '0', {
    phase: 'deployment', source: `plan:${planName}`, plan_unit: str(get(placement, 'unit', unitId)),
    seat_mirrored: player !== 1, repaired, unit_pos: [centroid.x, centroid.y],
  });
  planLog(c, `Player ${player} deploying ${unitId} from plan '${planName}'${player !== 1 ? ' (seat-2 mirrored)' : ''}${repaired ? ' (repaired)' : ''}`);
  return {
    type: 'DEPLOY_UNIT',
    unit_id: unitId,
    model_positions: positions,
    model_rotations: rotations,
    _ai_description: `Deployed ${unitName} from plan '${planName}'${repaired ? ' (repaired)' : ''}`,
  };
}

// ---------------------------------------------------------------- formations / reserves

/** _plan_owns_reserves: the plan carries a `reserves` list (even an empty one). */
export function planOwnsReserves(plan: Dict): boolean {
  if (isEmpty(plan)) return false;
  return has(planDeploymentSection(plan), 'reserves');
}

export interface PlanReserve { unit: string; plan_unit: string; arrival_round: number }

/** _plan_reserve_units: the plan's reserves as live ids, trimmed in plan order to the 50% caps. */
export function planReserveUnits(c: AiContext, plan: Dict, snapshot: Dict, player: number): PlanReserve[] {
  const deployment = planDeploymentSection(plan);
  const units = get(snapshot, 'units', {}) as Dict;
  let totalPoints = 0, totalUnits = 0;
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (!isDict(u) || gdInt(get(u, 'owner', 0)) !== player) continue;
    totalPoints += gdInt(get(get(u, 'meta', {}), 'points', 0));
    totalUnits += 1;
  }
  const maxPoints = gdInt(totalPoints * 0.5);
  // GODOT DEFECT RES-UNIT-CAP (switch): Godot also caps the unit count; 11e 20.01 caps points only.
  const maxUnits = godotDefect(c.engine, 'RES-UNIT-CAP') ? gdInt(totalUnits * 0.5) : totalUnits;
  const attached = new Map<string, string>();
  for (const e of get(deployment, 'attachments', []) as unknown[]) {
    if (isDict(e)) attached.set(str(get(e, 'character', '')), str(get(e, 'bodyguard', '')));
  }
  const chosen: PlanReserve[] = [];
  let used = 0;
  for (const e of get(deployment, 'reserves', []) as unknown[]) {
    if (!isDict(e)) continue;
    const puid = str(get(e, 'unit', ''));
    const live = planLiveUnitId(puid, player, snapshot);
    if (live === '') continue;
    let cost = gdInt(get(get(units[live], 'meta', {}), 'points', 0));
    for (const [charId, body] of attached) {
      if (body !== puid) continue;
      const lc = planLiveUnitId(charId, player, snapshot);
      if (lc !== '') cost += gdInt(get(get(units[lc], 'meta', {}), 'points', 0));
    }
    if (chosen.length + 1 > maxUnits || used + cost > maxPoints) {
      planLogOnce(c, `${player}:${live}:reserve_cap`, gdFormat("Plan '%s' reserves exceed the 50%% caps at %s (%d+%d > %d pts, or %d+1 > %d units) — trimming the rest in plan order",
        [str(get(plan, 'name', '?')), live, used, cost, maxPoints, chosen.length, maxUnits]));
      break;
    }
    chosen.push({ unit: live, plan_unit: puid, arrival_round: gdInt(get(e, 'arrival_round', 2)) });
    used += cost;
  }
  return chosen;
}

const unitsOfSnap = (snapshot: Dict): Dict => get(snapshot, 'units', {}) as Dict;
const dnId = (snapshot: Dict, id: string): string => dn(get(unitsOfSnap(snapshot), id, {}), id);

/** _plan_formations_action: the next FORMATIONS declaration the plan asks for (attachments, embarkations, reserves), or {}. */
export function planFormationsAction(c: AiContext, plan: Dict, snapshot: Dict, player: number,
  attachmentActions: readonly Dict[], transportActions: readonly Dict[], reservesActions: readonly Dict[]): Dict {
  const planName = str(get(plan, 'name', '?'));
  const deployment = planDeploymentSection(plan);
  for (const e of get(deployment, 'attachments', []) as unknown[]) {
    if (!isDict(e)) continue;
    const charId = planLiveUnitId(str(get(e, 'character', '')), player, snapshot);
    const bodyId = planLiveUnitId(str(get(e, 'bodyguard', '')), player, snapshot);
    if (charId === '' || bodyId === '') continue;
    for (const a of attachmentActions) {
      if (str(get(a, 'character_id', '')) !== charId || str(get(a, 'bodyguard_id', '')) !== bodyId) continue;
      const attach: Dict = structuredClone(a);
      attach._ai_description = `Attached ${dnId(snapshot, charId)} to ${dnId(snapshot, bodyId)} from plan '${planName}'`;
      recordChoice(c.mem, 'formations', charId, dnId(snapshot, charId), [{ description: attach._ai_description, score: 1.0, key: '0', score_breakdown: { plan: 1.0 } }], '0',
        { phase: 'formations', declaration: 'attachment', source: `plan:${planName}`, bodyguard: bodyId });
      planLog(c, `Player ${player} attaching ${charId} -> ${bodyId} from plan '${planName}'`);
      return attach;
    }
  }
  const byTransport = new Map<string, string[]>();
  const transportOrder: string[] = [];
  for (const e of get(deployment, 'embarkations', []) as unknown[]) {
    if (!isDict(e)) continue;
    const unitId = planLiveUnitId(str(get(e, 'unit', '')), player, snapshot);
    const transportId = planLiveUnitId(str(get(e, 'transport', '')), player, snapshot);
    if (unitId === '' || transportId === '') continue;
    if (!byTransport.has(transportId)) {
      byTransport.set(transportId, []);
      transportOrder.push(transportId);
    }
    byTransport.get(transportId)!.push(unitId);
  }
  const stillUndeclared = new Set<string>();
  for (const a of reservesActions) stillUndeclared.add(str(get(a, 'unit_id', '')));
  for (const transportId of transportOrder) {
    for (const a of transportActions) {
      if (str(get(a, 'transport_id', '')) !== transportId) continue;
      const passengers = byTransport.get(transportId)!.filter((u) => stillUndeclared.has(u));
      if (passengers.length === 0) continue;
      const names = passengers.map((u) => dnId(snapshot, u));
      const embark: Dict = {
        type: 'DECLARE_TRANSPORT_EMBARKATION',
        transport_id: transportId,
        unit_ids: passengers,
        player,
        _ai_description: `Embarked ${names.join(', ')} in ${dnId(snapshot, transportId)} from plan '${planName}'`,
      };
      recordChoice(c.mem, 'formations', transportId, dnId(snapshot, transportId), [{ description: embark._ai_description, score: 1.0, key: '0', score_breakdown: { plan: 1.0 } }], '0',
        { phase: 'formations', declaration: 'embarkation', source: `plan:${planName}`, passengers });
      planLog(c, `Player ${player} embarking ${str(passengers)} in ${transportId} from plan '${planName}'`);
      return embark;
    }
  }
  for (const entry of planReserveUnits(c, plan, snapshot, player)) {
    let preferred: Dict = {};
    let fallback: Dict = {};
    for (const a of reservesActions) {
      if (str(get(a, 'unit_id', '')) !== entry.unit) continue;
      if (str(get(a, 'reserve_type', '')) === 'deep_strike') preferred = a;
      else fallback = a;
    }
    const chosen = !isEmpty(preferred) ? preferred : fallback;
    if (isEmpty(chosen)) continue;
    const reserve: Dict = structuredClone(chosen);
    reserve._ai_description = gdFormat("Held %s in %s from plan '%s' (arrives round %d)", [dnId(snapshot, entry.unit), str(get(reserve, 'reserve_type', 'reserves')).replaceAll('_', ' '), planName, entry.arrival_round]);
    recordChoice(c.mem, 'formations', entry.unit, dnId(snapshot, entry.unit), [{ description: reserve._ai_description, score: 1.0, key: '0', score_breakdown: { plan: 1.0 } }], '0',
      { phase: 'formations', declaration: 'reserves', source: `plan:${planName}`, reserve_type: str(get(reserve, 'reserve_type', '')), arrival_round: entry.arrival_round });
    planLog(c, `Player ${player} reserving ${entry.unit} from plan '${planName}' (${str(get(reserve, 'reserve_type', ''))})`);
    return reserve;
  }
  return {};
}

/** plan_post_formations_reserves: plan reserves still UNDEPLOYED once FORMATIONS is past (predeploy fixtures). */
export function planPostFormationsReserves(c: AiContext, plan: Dict, snapshot: Dict, player: number): PlanReserve[] {
  const out: PlanReserve[] = [];
  if (isEmpty(plan) || !plansEnabled(c.mem)) return out;
  const units = unitsOfSnap(snapshot);
  for (const e of planReserveUnits(c, plan, snapshot, player)) {
    if (gdInt(get(get(units, e.unit, {}), 'status', -1)) !== 0) continue;
    out.push(e);
  }
  const d = planDeploymentSection(plan);
  if (!isEmpty(get(d, 'embarkations', [])) || !isEmpty(get(d, 'attachments', []))) {
    planLogOnce(c, `${player}:post_formations_skip`, `Plan '${str(get(plan, 'name', '?'))}': embarkations/attachments cannot be retrofitted after FORMATIONS — skipped for player ${player}`);
  }
  return out;
}

/** _plan_deployment_reserve_action: PLACE_IN_RESERVES for a plan reserve still undeployed (DeploymentPhase's safety net). */
export function planDeploymentReserveAction(c: AiContext, plan: Dict, deployActions: readonly Dict[], player: number, snapshot: Dict): Dict {
  // GODOT DEFECT RES-UNDECLARED (switch): 11e 20.01, reserves are declared in Formations only: no retrofit at deployment.
  if (!godotDefectOn(snapshot, 'RES-UNDECLARED')) return {};
  const pending = planPostFormationsReserves(c, plan, snapshot, player);
  if (pending.length === 0) return {};
  const deployable = new Set(deployActions.map((a) => str(get(a, 'unit_id', ''))));
  for (const e of pending) {
    if (!deployable.has(e.unit)) continue;
    const reserveType = c.gameState.unitHasDeepStrike(e.unit) ? 'deep_strike' : 'strategic_reserves';
    const planName = str(get(plan, 'name', '?'));
    const unitName = dnId(snapshot, e.unit);
    const description = gdFormat("Held %s in %s from plan '%s' (arrives round %d)", [unitName, reserveType.replaceAll('_', ' '), planName, e.arrival_round]);
    recordChoice(c.mem, 'deployment', e.unit, unitName, [{ description, score: 1.0, key: '0', score_breakdown: { plan: 1.0 } }], '0',
      { phase: 'deployment', declaration: 'reserves', source: `plan:${planName}`, reserve_type: reserveType, arrival_round: e.arrival_round, retrofit: true });
    planLog(c, `Player ${player} placing ${e.unit} in ${reserveType} from plan '${planName}' (post-formations retrofit)`);
    return { type: 'PLACE_IN_RESERVES', unit_id: e.unit, reserve_type: reserveType, player, _ai_description: description };
  }
  return {};
}

// ---------------------------------------------------------------- earmarks (PM-3)

/** _plan_earmark_for: the earmark in force for a unit, or {} (gated on PLANS_ENABLED, a plan, and the unit's strength). */
export function planEarmarkFor(c: AiContext, unitId: string, player: number, snapshot: Dict): Dict {
  const plan = resolvePlanFor(c, player, snapshot);
  if (isEmpty(plan)) return {};
  const earmarks = get(plan, 'earmarks', []);
  if (!Array.isArray(earmarks)) return {};
  for (const e of earmarks) {
    if (!isDict(e)) continue;
    if (planLiveUnitId(str(get(e, 'unit', '')), player, snapshot) !== unitId) continue;
    if (planEarmarkReleased(c, unitId, player, snapshot, plan, str(get(e, 'verb', '')))) return {};
    return e;
  }
  return {};
}

/** _plan_earmark_released: true once the unit is below PLAN_EARMARK_RELEASE_AT of its models (logged once). */
export function planEarmarkReleased(c: AiContext, unitId: string, player: number, snapshot: Dict, plan: Dict, verb: string): boolean {
  const unit = get(unitsOfSnap(snapshot), unitId, {}) as Dict;
  if (isEmpty(unit)) return false;
  const models = get(unit, 'models', []) as Dict[];
  if (models.length === 0) return false;
  let alive = 0;
  for (const m of models) if (truthy(get(m, 'alive', true))) alive += 1;
  const fraction = alive / models.length;
  if (fraction >= getParam(c.mem, 'PLAN_EARMARK_RELEASE_AT')) return false;
  const key = `${player}:${unitId}`;
  if (!c.mem.config.planReleasedEarmarks.has(key)) {
    c.mem.config.planReleasedEarmarks.set(key, true);
    planLog(c, gdFormat("Released %s's %s earmark from plan '%s' — down to %d/%d models (%.0f%%)", [unitId, verb, str(get(plan, 'name', '?')), alive, models.length, fraction * 100.0]));
  }
  return true;
}

/** _plan_central_objective_ids: the mission's `central` objectives, else the one nearest the board centre. */
export function planCentralObjectiveIds(c: AiContext, snapshot: Dict): string[] {
  const designated = c.missions.getObjectiveIdsByDesignation('central');
  if (designated.length > 0) return designated.map((x) => str(x));
  const centre = vec(BOARD_WIDTH_PX * 0.5, BOARD_HEIGHT_PX * 0.5);
  let bestId = '';
  let best = Infinity;
  for (const obj of get(get(snapshot, 'board', {}), 'objectives', []) as unknown[]) {
    if (!isDict(obj)) continue;
    const p = posOf(get(obj, 'position', null));
    if (p === null) continue;
    const d = dist(centre, p);
    if (d < best) {
      best = d;
      bestId = str(get(obj, 'id', ''));
    }
  }
  return bestId !== '' ? [bestId] : [];
}

/** _plan_objective_earmark_bonus: {bonus, earmark} for HOLD_OBJECTIVE / PUSH_CENTER. */
export function planObjectiveEarmarkBonus(c: AiContext, unitId: string, objectiveId: string, player: number, snapshot: Dict): { bonus: number; earmark: string } {
  const e = planEarmarkFor(c, unitId, player, snapshot);
  if (isEmpty(e)) return { bonus: 0.0, earmark: '' };
  const verb = str(get(e, 'verb', ''));
  if (verb === 'HOLD_OBJECTIVE') {
    if (str(get(e, 'target', '')) === objectiveId) return { bonus: getParam(c.mem, 'PLAN_EARMARK_HOLD_BONUS'), earmark: `HOLD_OBJECTIVE:${objectiveId}` };
  } else if (verb === 'PUSH_CENTER') {
    if (planCentralObjectiveIds(c, snapshot).includes(objectiveId)) return { bonus: getParam(c.mem, 'PLAN_EARMARK_PUSH_BONUS'), earmark: `PUSH_CENTER:${objectiveId}` };
  }
  return { bonus: 0.0, earmark: '' };
}

/** _plan_unit_is_screening: SCREEN keeps the unit out of the objective passes. */
export function planUnitIsScreening(c: AiContext, unitId: string, player: number, snapshot: Dict): boolean {
  const e = planEarmarkFor(c, unitId, player, snapshot);
  return !isEmpty(e) && str(get(e, 'verb', '')) === 'SCREEN';
}

/** _plan_hunt_bonus: HUNT_CHARACTERS additive term against CHARACTER targets. */
export function planHuntBonus(c: AiContext, attacker: Dict, target: Dict, snapshot: Dict, player: number): number {
  if (isEmpty(attacker) || isEmpty(target)) return 0.0;
  if (!(get(get(target, 'meta', {}), 'keywords', []) as unknown[]).includes('CHARACTER')) return 0.0;
  const attackerId = str(get(attacker, 'id', ''));
  if (attackerId === '') return 0.0;
  const seat = player > 0 ? player : gdInt(get(attacker, 'owner', 0));
  if (seat <= 0) return 0.0;
  const e = planEarmarkFor(c, attackerId, seat, snapshot);
  if (isEmpty(e) || str(get(e, 'verb', '')) !== 'HUNT_CHARACTERS') return 0.0;
  return getParam(c.mem, 'PLAN_EARMARK_HUNT_BONUS');
}

/** _plan_earmark_context: "VERB", or "VERB:objective" when the taken assignment was the earmarked one. */
export function planEarmarkContext(c: AiContext, unitId: string, player: number, snapshot: Dict, unitCandidates: readonly unknown[]): string {
  const e = planEarmarkFor(c, unitId, player, snapshot);
  if (isEmpty(e)) return '';
  const verb = str(get(e, 'verb', ''));
  for (const cand of unitCandidates) {
    if (isDict(cand) && str(get(cand, 'earmark', '')) !== '') return str(cand.earmark);
  }
  return verb;
}

export { positionCollidesWithDeployed };
