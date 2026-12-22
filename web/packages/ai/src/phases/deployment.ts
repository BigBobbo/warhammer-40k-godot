// Deployment and redeployment deciders (AIDecisionMaker.gd:5052-5847):
// plan order / placement first (PM-2a), else the column formula with
// counter-deployment (T7-44) and terrain-aware placement (T7-18), collision
// resolution, a wall-free re-centre and the PM-F1 in-zone reseat (both draw
// from the AI RNG). Godot's float typing is kept: Vector2 values are float32,
// zone bounds and scores are doubles.

import { add, clamp, dist, divS, gdFormat, isValidInt, mulS, str, vec, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { getUnitCentroid } from '../eval/damage.ts';
import {
  planDeploymentAction,
  planDeploymentReserveAction,
  planLogOnce,
  planPickDeployAction,
  resolvePlanFor,
} from '../plans/consume.ts';
import {
  BOARD_HEIGHT_PX,
  PIXELS_PER_INCH,
  dn,
  findInZoneFormation,
  findWallFreeCenter,
  formationInsideZone,
  generateFormationPositions,
  getAllDeployedModelPositions,
  getDeploymentZoneBounds,
  getDeploymentZonePolygonPixels,
  getObjectives,
  getUnitsForPlayer,
  isMeleeFocusedUnit,
  modelBoundingRadiusPx,
  posOf,
  resolveFormationCollisions,
  unitHasMeleeWeapons,
  unitHasRangedWeapons,
  type ZoneBounds,
} from '../util.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);
const typeOf = (a: unknown): string => str(get(a, 'type', ''));

/** _build_deploy_order (UNIT-ORDER, K card): the AI's pick first, then the army list. */
export function buildDeployOrder(snapshot: Dict, deployActions: readonly Dict[], firstUid: string, planName: string): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  const ids: string[] = firstUid !== '' ? [firstUid] : [];
  for (const da of deployActions) {
    const uid = str(get(da, 'unit_id', ''));
    if (uid !== '' && !ids.includes(uid)) ids.push(uid);
  }
  const entries = ids.map((uid) => ({ unit_id: uid, name: dn(get(units, uid, {}), uid), action: 'deploy', target: '', tag: '' }));
  let reason = 'it is the only unit left to deploy';
  if (entries.length > 1) {
    reason = planName !== '' ? `it is next in the army's deployment plan '${planName}'` : 'the AI deploys in army-list order — it does not rank units against each other here';
  }
  return { order: entries, first_reason: reason, focused: false, first_label: 'Deploying next', verb: 'deploy' };
}

/** _classify_deployment_role: character / melee / anti_tank / fragile_shooter / durable_shooter / general. */
export function classifyDeploymentRole(unit: Dict): string {
  const meta = get(unit, 'meta', {});
  const stats = get(meta, 'stats', {});
  const upper = (get(meta, 'keywords', []) as unknown[]).map((k) => str(k).toUpperCase());
  if (upper.includes('CHARACTER')) return 'character';
  const hasRanged = unitHasRangedWeapons(unit);
  const hasMelee = unitHasMeleeWeapons(unit);
  if (hasMelee && !hasRanged) return 'melee';
  if (hasMelee && isMeleeFocusedUnit(unit)) return 'melee';
  if (hasRanged) {
    for (const w of get(meta, 'weapons', []) as Dict[]) {
      if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
      const sStr = str(get(w, 'strength', '4'));
      const s = isValidInt(sStr) ? gdInt(sStr) : 4;
      let ap = str(get(w, 'ap', '0'));
      if (ap.startsWith('-')) ap = ap.slice(1);
      const apVal = isValidInt(ap) ? gdInt(ap) : 0;
      if (s >= 9 || apVal >= 3) return 'anti_tank';
    }
  }
  const t = gdInt(get(stats, 'toughness', 4));
  const sv = gdInt(get(stats, 'save', 4));
  const wnd = gdInt(get(stats, 'wounds', 1));
  if (hasRanged) {
    let fragile = t <= 4 && sv >= 4 && wnd <= 2;
    if (t <= 3 && wnd <= 2) fragile = true;
    return fragile ? 'fragile_shooter' : 'durable_shooter';
  }
  if (hasMelee) return 'melee';
  return 'general';
}

interface EnemyDeployInfo { centroid: V; role: string; points: number; unit_name: string }

/** _get_deployed_enemy_analysis (T7-44): deployed enemy units' centroid, role and points. */
export function getDeployedEnemyAnalysis(c: AiContext, snapshot: Dict, player: number): EnemyDeployInfo[] {
  const out: EnemyDeployInfo[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (gdInt(get(u, 'owner', 0)) === player) continue;
    const status = get(u, 'status', 0);
    if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.IN_RESERVES) continue;
    const centroid = getUnitCentroid(u);
    if (centroid === null) continue;
    out.push({ centroid, role: classifyDeploymentRole(u), points: gdInt(get(get(u, 'meta', {}), 'points', 0)), unit_name: dn(u, id) });
  }
  if (out.length > 0) c.log(`AIDecisionMaker: T7-44 analyzed ${out.length} deployed enemy units`);
  return out;
}

function centre(points: readonly V[]): V {
  let s: V = { x: 0, y: 0 };
  for (const p of points) s = add(s, p);
  return divS(s, points.length);
}

/** _apply_counter_deployment (T7-44): shift the baseline by role against what the enemy has deployed (Godot's unit / objectives args are unused). */
export function applyCounterDeployment(c: AiContext, baseline: V, role: string, snapshot: Dict, player: number,
  zone: ZoneBounds, isTopZone: boolean): V {
  const enemies = getDeployedEnemyAnalysis(c, snapshot, player);
  if (enemies.length === 0) {
    c.log('AIDecisionMaker: T7-44 no enemy units deployed yet, using baseline');
    return baseline;
  }
  let adjusted: V = { x: baseline.x, y: baseline.y };
  const melee: V[] = [], shooters: V[] = [], all: V[] = [], highValue: V[] = [];
  for (const ep of enemies) {
    all.push(ep.centroid);
    if (ep.role === 'melee') melee.push(ep.centroid);
    else if (ep.role === 'fragile_shooter' || ep.role === 'durable_shooter') shooters.push(ep.centroid);
    if (ep.points >= 100) highValue.push(ep.centroid);
  }
  const enemyCenter = centre(all);
  const lo = (min: number) => min + 60;
  const cx = (x: number): number => clamp(x, lo(zone.min_x), zone.max_x - 60);
  const cy = (y: number): number => clamp(y, lo(zone.min_y), zone.max_y - 60);
  switch (role) {
    case 'melee': {
      let targets = highValue.length > 0 ? highValue : all;
      if (shooters.length > 0) targets = shooters;
      const tc = centre(targets);
      const shiftX = (tc.x - baseline.x) * 0.35;
      adjusted = vec(cx(baseline.x + shiftX), adjusted.y);
      adjusted = vec(adjusted.x, isTopZone ? cy(baseline.y + 40.0) : cy(baseline.y - 40.0));
      c.log(gdFormat('AIDecisionMaker: T7-44 melee counter-deploy: shift toward enemy cluster at (%.0f,%.0f), adjusted=(%.0f,%.0f)', [tc.x, tc.y, adjusted.x, adjusted.y]));
      break;
    }
    case 'fragile_shooter': {
      if (melee.length > 0) {
        const mc = centre(melee);
        const awayX = (baseline.x - mc.x) * 0.3;
        adjusted = vec(cx(baseline.x + awayX), adjusted.y);
        adjusted = vec(adjusted.x, isTopZone ? cy(baseline.y - 30.0) : cy(baseline.y + 30.0));
        c.log(gdFormat('AIDecisionMaker: T7-44 fragile_shooter counter-deploy: shift away from melee at (%.0f,%.0f), adjusted=(%.0f,%.0f)', [mc.x, mc.y, adjusted.x, adjusted.y]));
      } else {
        const shiftX = (enemyCenter.x - baseline.x) * 0.2;
        adjusted = vec(cx(baseline.x + shiftX), adjusted.y);
        c.log('AIDecisionMaker: T7-44 fragile_shooter counter-deploy: no melee threats, shifting toward enemy center');
      }
      break;
    }
    case 'durable_shooter': {
      const shiftX = (enemyCenter.x - baseline.x) * 0.25;
      adjusted = vec(cx(baseline.x + shiftX), adjusted.y);
      if (highValue.length > 0) {
        const hv = centre(highValue);
        const hvShift = (hv.x - adjusted.x) * 0.15;
        adjusted = vec(cx(adjusted.x + hvShift), adjusted.y);
      }
      c.log(gdFormat('AIDecisionMaker: T7-44 durable_shooter counter-deploy: toward enemy center (%.0f,%.0f), adjusted=(%.0f,%.0f)', [enemyCenter.x, enemyCenter.y, adjusted.x, adjusted.y]));
      break;
    }
    case 'character': {
      if (shooters.length > 0) {
        const sc = centre(shooters);
        const awayX = (baseline.x - sc.x) * 0.25;
        adjusted = vec(cx(baseline.x + awayX), adjusted.y);
        adjusted = vec(adjusted.x, isTopZone ? cy(baseline.y - 25.0) : cy(baseline.y + 25.0));
        c.log(gdFormat('AIDecisionMaker: T7-44 character counter-deploy: away from shooters at (%.0f,%.0f), adjusted=(%.0f,%.0f)', [sc.x, sc.y, adjusted.x, adjusted.y]));
      } else {
        c.log('AIDecisionMaker: T7-44 character counter-deploy: no enemy shooters, using baseline');
      }
      break;
    }
    case 'general': {
      const shiftX = (enemyCenter.x - baseline.x) * 0.15;
      adjusted = vec(cx(baseline.x + shiftX), adjusted.y);
      c.log('AIDecisionMaker: T7-44 general counter-deploy: slight shift toward enemy center');
      break;
    }
    default:
      break;
  }
  return adjusted;
}

const COVER_TYPES = ['ruins', 'obstacle', 'barricade', 'woods', 'crater', 'forest'];

/** _score_terrain_for_role (T7-18) */
export function scoreTerrainForRole(c: AiContext, terrain: Dict, role: string, posNear: V, zone: ZoneBounds, isTopZone: boolean): number {
  const m = c.mem;
  const type = get(terrain, 'type', '');
  const height = get(terrain, 'height_category', '');
  let score = 0.0;
  const blocksLos = height === 'tall' || (height === 'medium' && type === 'ruins');
  const cover = COVER_TYPES.includes(type as string);
  switch (role) {
    case 'character':
      if (blocksLos) score += getParam(m, 'DEPLOY_TERRAIN_CHAR_LOS_BLOCK');
      if (cover) score += getParam(m, 'DEPLOY_TERRAIN_CHAR_COVER');
      break;
    case 'fragile_shooter':
      if (blocksLos) score += getParam(m, 'DEPLOY_TERRAIN_FRAGILE_COVER');
      if (cover) score += getParam(m, 'DEPLOY_TERRAIN_FRAGILE_LOS_BLOCK');
      break;
    case 'durable_shooter':
      if (cover) score += getParam(m, 'DEPLOY_TERRAIN_DURABLE_COVER');
      if (blocksLos) score += getParam(m, 'DEPLOY_TERRAIN_DURABLE_LOS_BLOCK');
      break;
    case 'melee': {
      if (blocksLos) score += getParam(m, 'DEPLOY_TERRAIN_MELEE_LOS_BLOCK');
      if (cover) score += getParam(m, 'DEPLOY_TERRAIN_MELEE_COVER');
      const frontY = isTopZone ? zone.max_y : zone.min_y;
      const fromFront = Math.abs(posNear.y - frontY);
      const zh = Math.abs(zone.max_y - zone.min_y);
      if (zh > 0) score += getParam(m, 'DEPLOY_TERRAIN_FORWARD_WEIGHT') * (1.0 - clamp(fromFront / zh, 0.0, 1.0));
      break;
    }
    case 'general':
      if (cover) score += getParam(m, 'DEPLOY_TERRAIN_SCREEN_COVER');
      if (blocksLos) score += getParam(m, 'DEPLOY_TERRAIN_SCREEN_LOS_BLOCK');
      break;
    default:
      break;
  }
  if (type === 'impassable') return 0.0;
  return score;
}

function polygonPoints(v: unknown): V[] {
  const items = Array.isArray(v) ? v : isDict(v) && Array.isArray(v.data) ? (v.data as unknown[]) : [];
  return items.map((p) => posOf(p) ?? { x: 0, y: 0 });
}

/** _find_terrain_aware_position (T7-18): best spot next to helpful terrain, else the baseline (Godot's snapshot / player args are unused). */
export function findTerrainAwarePosition(c: AiContext, baseline: V, role: string, terrainFeatures: readonly unknown[], zone: ZoneBounds,
  isTopZone: boolean, objectives: readonly V[]): V {
  if (terrainFeatures.length === 0) {
    c.log('AIDecisionMaker: No terrain features, using baseline position');
    return baseline;
  }
  const frontY = isTopZone ? zone.max_y : zone.min_y;
  const backY = isTopZone ? zone.min_y : zone.max_y;
  const cands: Dict[] = [];
  const zoneMargin = 120.0;
  for (const terrain of terrainFeatures) {
    if (!isDict(terrain)) continue;
    let tpos: V;
    const rawPos = get(terrain, 'position', null);
    if (rawPos !== null && rawPos !== undefined && isDict(rawPos)) tpos = posOf(rawPos)!;
    else {
      const poly = polygonPoints(get(terrain, 'polygon', []));
      if (poly.length >= 3) tpos = centre(poly);
      else continue;
    }
    const inX = tpos.x >= zone.min_x - zoneMargin && tpos.x <= zone.max_x + zoneMargin;
    const inY = tpos.y >= zone.min_y - zoneMargin && tpos.y <= zone.max_y + zoneMargin;
    if (!inX || !inY) continue;
    const rawSize = get(terrain, 'size', null);
    const tsize: V = rawSize !== null && rawSize !== undefined && isDict(rawSize)
      ? vec(gdFloat(get(rawSize, 'x', 100)), gdFloat(get(rawSize, 'y', 100)))
      : vec(100, 100);
    const ttype = get(terrain, 'type', '');
    const isArea = ['woods', 'crater', 'forest'].includes(ttype as string);
    const od = (tsize.x < tsize.y ? tsize.y : tsize.x) / 2.0 + 60.0;
    const offsets: V[] = [];
    if (isArea) offsets.push({ x: 0, y: 0 });
    if (isTopZone) {
      offsets.push(vec(0, -od), vec(-od * 0.7, -od * 0.7), vec(od * 0.7, -od * 0.7));
    } else {
      offsets.push(vec(0, od), vec(-od * 0.7, od * 0.7), vec(od * 0.7, od * 0.7));
    }
    offsets.push(vec(-od, 0), vec(od, 0));
    for (const off of offsets) {
      let cp = add(tpos, off);
      cp = vec(clamp(cp.x, zone.min_x + 60, zone.max_x - 60), cp.y);
      cp = vec(cp.x, clamp(cp.y, zone.min_y + 60, zone.max_y - 60));
      const tScore = scoreTerrainForRole(c, terrain, role, cp, zone, isTopZone);
      if (tScore <= 0.0) continue;
      const drift = dist(cp, baseline);
      const driftPenalty = drift / 200.0;
      const zw = zone.max_x - zone.min_x;
      if (Math.abs(cp.x - baseline.x) > zw * 0.4) continue;
      let objBonus = 0.0;
      for (const op of objectives) {
        const d = dist(cp, op);
        if (d < 400.0) objBonus += 1.0 * (1.0 - d / 400.0);
      }
      let depthBonus = 0.0;
      if (role === 'melee') {
        const fromFront = Math.abs(cp.y - frontY);
        depthBonus = 1.5 * (1.0 - clamp(fromFront / (Math.abs(frontY - backY) + 1.0), 0.0, 1.0));
      } else if (role === 'character' || role === 'fragile_shooter') {
        const fromBack = Math.abs(cp.y - backY);
        depthBonus = 1.0 * (1.0 - clamp(fromBack / (Math.abs(frontY - backY) + 1.0), 0.0, 1.0));
      }
      const total = tScore + objBonus + depthBonus - driftPenalty;
      cands.push({ pos: cp, score: total, terrain_type: get(terrain, 'type', ''), height: get(terrain, 'height_category', ''),
        terms: { deploy_terrain: tScore, deploy_objectives: objBonus, deploy_depth: depthBonus, deploy_drift: -driftPenalty } });
    }
  }
  c.mem.persist.deployTerrainChoice = { candidates: structuredClone(cands), baseline };
  if (cands.length === 0) {
    c.log(`AIDecisionMaker: No terrain candidates for ${role} role, using baseline`);
    return baseline;
  }
  stableSort(cands, (a, b) => (a.score as number) > (b.score as number));
  const best = cands[0];
  if ((best.score as number) < 1.0) {
    c.log(gdFormat('AIDecisionMaker: Best terrain score %.2f too low for %s, using baseline', [best.score, role]));
    return baseline;
  }
  const bp = best.pos as V;
  c.log(gdFormat('AIDecisionMaker: T7-18 terrain-aware deploy: %s -> %s terrain (%s), score=%.2f, pos=(%.0f,%.0f)', [role, best.terrain_type, best.height, best.score, bp.x, bp.y]));
  return bp;
}

/** _decide_deployment */
export function decideDeployment(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const deployActions = available.filter((a) => get(a, 'type', null) === 'DEPLOY_UNIT');
  if (deployActions.length === 0) {
    for (const a of available) if (get(a, 'type', null) === 'END_DEPLOYMENT') return { type: 'END_DEPLOYMENT', _ai_description: 'End Deployment' };
    return {};
  }
  const plan = resolvePlanFor(c, player, snapshot);
  const planName = !isEmpty(plan) ? str(get(plan, 'name', '')) : '';
  if (!isEmpty(plan)) {
    const ra = planDeploymentReserveAction(c, plan, deployActions, player, snapshot);
    if (!isEmpty(ra)) return ra;
  }
  let template = deployActions[0];
  let fromPlan = false;
  if (!isEmpty(plan)) {
    const pa = planPickDeployAction(plan, deployActions, player, snapshot);
    if (!isEmpty(pa)) {
      template = pa;
      fromPlan = true;
    }
  }
  const persist = c.mem.persist;
  persist.lastUnitOrder = buildDeployOrder(snapshot, deployActions, str(get(template, 'unit_id', '')), fromPlan ? planName : '');
  if (persist.suggestFocusUnitId !== '') {
    for (const da of deployActions) {
      if (str(get(da, 'unit_id', '')) === persist.suggestFocusUnitId) {
        template = da;
        c.log(`AIDecisionMaker: [UNIT-ORDER] suggestion focused on deploying ${persist.suggestFocusUnitId}`);
        break;
      }
    }
  }
  const unitId = str(get(template, 'unit_id', ''));
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return {};
  const zone = getDeploymentZoneBounds(snapshot, player);
  if (!isEmpty(plan)) {
    const pa = planDeploymentAction(c, plan, unitId, unit, player, snapshot, zone);
    if (!isEmpty(pa)) return pa;
  }

  const role = classifyDeploymentRole(unit);
  const unitName = dn(unit, unitId);
  const keywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  c.log(`AIDecisionMaker: Deploying ${unitName} (role=${role})`);
  const roleDesc: Record<string, string> = {
    fragile_shooter: 'fragile ranged unit — seeking cover',
    durable_shooter: 'durable ranged unit — positioning for firing lanes',
    melee: 'melee unit — deploying forward',
    character: 'character — hiding behind LoS blockers',
    anti_tank: 'anti-tank — facing vehicle-heavy enemy zone',
  };
  addThinkingStep(c.mem, `Deploying ${unitName} (${roleDesc[role] ?? 'general role'})`);

  let enemyVehicles = 0;
  const units = get(snapshot, 'units', {}) as Dict;
  for (const id of Object.keys(units)) {
    const ou = units[id] as Dict;
    if (gdInt(get(ou, 'owner', 0)) === player) continue;
    if (gdInt(get(ou, 'status', 0)) !== UnitStatus.DEPLOYED) continue;
    const kw = get(get(ou, 'meta', {}), 'keywords', []) as unknown[];
    if (kw.includes('VEHICLE') || kw.includes('MONSTER')) enemyVehicles += 1;
  }
  if (role === 'anti_tank' && enemyVehicles >= 2) addThinkingStep(c.mem, `Matchup-aware: ${enemyVehicles} enemy vehicles/monsters → forward anti-tank deploy`);

  const objectives = getObjectives(snapshot);
  const zoneCenter = vec((zone.min_x + zone.max_x) / 2.0, (zone.min_y + zone.max_y) / 2.0);
  let objectivePos = zoneCenter;
  let bestDist = Infinity;
  for (const op of objectives) {
    const clamped = vec(clamp(op.x, zone.min_x, zone.max_x), clamp(op.y, zone.min_y, zone.max_y));
    const d = dist(clamped, op);
    if (d < bestDist) {
      bestDist = d;
      objectivePos = clamped;
    }
  }

  const myUnits = getUnitsForPlayer(snapshot, player);
  let deployedCount = 0;
  for (const id of Object.keys(myUnits)) if (get(myUnits[id], 'status', 0) !== UnitStatus.UNDEPLOYED) deployedCount += 1;
  const zoneWidth = zone.max_x - zone.min_x;
  const zoneHeight = zone.max_y - zone.min_y;
  const numColumns = Math.max(3, Math.min(5, Object.keys(myUnits).length));
  const colWidth = zoneWidth / numColumns;
  const colIndex = deployedCount % numColumns;
  const depthRow = Math.trunc(deployedCount / numColumns);
  const colCenterX = zone.min_x + colWidth * (colIndex + 0.5);
  const depthStep = Math.min(200, gdInt(zoneHeight / 3.0));
  const depthOffset = depthRow * depthStep;
  const isTopZone = zone.min_y < BOARD_HEIGHT_PX / 2.0;
  const deployY = isTopZone ? zone.max_y - 80.0 - depthOffset : zone.min_y + 80.0 + depthOffset;
  let baseline = vec(colCenterX * 0.7 + objectivePos.x * 0.3, 0);
  baseline = vec(baseline.x, clamp(deployY, zone.min_y + 60, zone.max_y - 60));

  baseline = applyCounterDeployment(c, baseline, role, snapshot, player, zone, isTopZone);

  const terrainFeatures = get(get(snapshot, 'board', {}), 'terrain_features', []) as unknown[];
  persist.deployTerrainChoice = {};
  const bestPos = findTerrainAwarePosition(c, baseline, role, terrainFeatures, zone, isTopZone, objectives);

  recordDeploymentChoice(c, snapshot, player, unitId, unitName, role, planName, bestPos, objectives, zone);

  const models = get(unit, 'models', []) as Dict[];
  const first = models.length > 0 ? models[0] : {};
  const baseMm = gdFloat(get(first, 'base_mm', 32));
  const baseType = get(first, 'base_type', 'circular');
  const baseDims = get(first, 'base_dimensions', {});
  let positions = generateFormationPositions(bestPos, models.length, baseMm, zone);
  const deployed = getAllDeployedModelPositions(snapshot);
  positions = resolveFormationCollisions(c, positions, baseMm, deployed, zone, baseType, baseDims);

  let wallOverlap = false;
  for (const p of positions) {
    if (c.measurement.modelOverlapsAnyWall(first, p, 0.0, keywords)) {
      wallOverlap = true;
      break;
    }
  }
  if (wallOverlap) {
    c.log(`AIDecisionMaker: Initial positions for ${unitName} overlap walls, searching for wall-free positions`);
    const zonePoly = getDeploymentZonePolygonPixels(snapshot, player);
    const wfc = findWallFreeCenter(c, first, zone, zonePoly, keywords);
    if (wfc !== null) {
      positions = generateFormationPositions(wfc, models.length, baseMm, zone);
      positions = resolveFormationCollisions(c, positions, baseMm, deployed, zone, baseType, baseDims);
      c.log(gdFormat('AIDecisionMaker: Found wall-free center for %s at (%.0f, %.0f)', [unitName, wfc.x, wfc.y]));
    }
  }

  const guardPoly = getDeploymentZonePolygonPixels(snapshot, player);
  const guardRadius = modelBoundingRadiusPx(baseMm, baseType, baseDims);
  if (!formationInsideZone(c, positions, models, guardRadius, guardPoly)) {
    const repaired = findInZoneFormation(c, models, baseMm, baseType, baseDims, zone, guardPoly, deployed, keywords);
    if (repaired.length > 0) {
      positions = repaired;
      c.log(`AIDecisionMaker: [PM-F1] ${unitName} reseated inside the ${str(get(get(snapshot, 'meta', {}), 'deployment_type', '?'))} zone polygon`);
    } else {
      planLogOnce(c, `${player}:${unitId}:zone_guard`, `No in-zone formation found for ${unitName} after 40 samples — emitting the rectangle-derived placement and letting the phase decide`);
    }
  }

  return {
    type: 'DEPLOY_UNIT',
    unit_id: unitId,
    model_positions: positions,
    model_rotations: models.map(() => 0.0),
    _ai_description: gdFormat('Deployed %s (%s, col %d, row %d)', [unitName, role, colIndex + 1, depthRow + 1]),
  };
}

/** The A6 decision record of a formula placement (real terrain candidates, or a ring of alternates). Records only. */
function recordDeploymentChoice(c: AiContext, snapshot: Dict, player: number, unitId: string, unitName: string, role: string,
  planName: string, bestPos: V, objectives: readonly V[], zone: ZoneBounds): void {
  const scored: Dict[] = [];
  const real = (get(c.mem.persist.deployTerrainChoice, 'candidates', []) as Dict[]);
  if (real.length > 0) {
    let pick = 'baseline';
    real.forEach((rc, ri) => {
      const rp = rc.pos as V;
      if (dist(rp, bestPos) < 0.5) pick = String(ri);
      const h = str(get(rc, 'height', ''));
      scored.push({
        description: gdFormat('Next to %s%s (%.0f, %.0f)', [str(get(rc, 'terrain_type', 'terrain')).replaceAll('_', ' '), h !== '' ? ' — ' + h : '', rp.x, rp.y]),
        score: gdFloat(rc.score), key: String(ri), pos: [rp.x, rp.y], score_breakdown: { ...(get(rc, 'terms', {}) as Dict) },
      });
    });
    const bp = (get(c.mem.persist.deployTerrainChoice, 'baseline', bestPos) as V);
    scored.push({ description: gdFormat('Column-layout spot (%.0f, %.0f) — used unless a terrain spot scores 1.0+', [bp.x, bp.y]), score: 1.0, key: 'baseline', pos: [bp.x, bp.y], score_breakdown: { deploy_baseline_bar: 1.0 } });
    recordChoice(c.mem, 'deployment', unitId, unitName, scored, pick, { phase: 'deployment', role, source: 'terrain-aware placement', plan: planName, unit_pos: [bestPos.x, bestPos.y] });
    return;
  }
  const probes: V[] = [bestPos];
  for (const ang of [0.0, 1.2566, 2.5133, 3.7699, 5.0265]) {
    let p = add(bestPos, mulS(vec(Math.cos(ang), Math.sin(ang)), 6.0 * PIXELS_PER_INCH));
    p = vec(clamp(p.x, zone.min_x, zone.max_x), clamp(p.y, zone.min_y, zone.max_y));
    probes.push(p);
  }
  const units = get(snapshot, 'units', {}) as Dict;
  probes.forEach((pp, i) => {
    let objGain = 0.0;
    for (const op of objectives) objGain = Math.max(objGain, 24.0 - Math.min(24.0, dist(pp, op) / PIXELS_PER_INCH));
    let crowding = 0.0;
    for (const id of Object.keys(units)) {
      const ou = units[id] as Dict;
      if (gdInt(get(ou, 'owner', 0)) !== player) continue;
      if (gdInt(get(ou, 'status', 0)) !== UnitStatus.DEPLOYED) continue;
      const oc2 = getUnitCentroid(ou);
      if (oc2 === null) continue;
      const gap = dist(oc2, pp) / PIXELS_PER_INCH;
      if (gap < 6.0) crowding -= 6.0 - gap;
    }
    scored.push({
      description: (i === 0 ? 'chosen spot' : `alternate ${i} — not considered: no terrain fits the role, so the column-layout spot is used`) + gdFormat(' (%.0f, %.0f)', [pp.x, pp.y]),
      score: objGain + crowding, key: String(i), eligible: i === 0, pos: [pp.x, pp.y], score_breakdown: { objective_proximity: objGain, crowding },
    });
  });
  recordChoice(c.mem, 'deployment', unitId, unitName, scored, '0', {
    phase: 'deployment', role, source: planName !== '' ? 'formula_fallback' : 'formula', plan: planName, unit_pos: [bestPos.x, bestPos.y],
  });
}

/** _decide_redeployment: the AI skips redeployment (keeps units in place). */
export function decideRedeployment(available: readonly Dict[]): Dict {
  for (const a of available) if (get(a, 'type', null) === 'END_REDEPLOYMENT_PHASE') return { type: 'END_REDEPLOYMENT_PHASE', _ai_description: 'End Redeployment phase' };
  for (const a of available) {
    if (get(a, 'type', null) === 'SKIP_REDEPLOY') {
      const uid = get(a, 'unit_id', '');
      return { type: 'SKIP_REDEPLOY', unit_id: uid, _ai_description: `Skip redeployment for ${str(uid)} (AI keeps position)` };
    }
  }
  if (available.length > 0) return available[0];
  return {};
}

export { typeOf, truthy };
