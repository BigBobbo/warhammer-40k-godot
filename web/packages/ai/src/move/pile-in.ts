// AI pile-in solver (AIDecisionMaker.gd:21352-21722): each model moves up to 3"
// (Custodes caps / LIGHTNING WRATH through the codex hooks) straight toward the
// closest enemy model to base-to-base distance, models in base contact hold,
// a blocked candidate tries the ring search, and every move must end closer.
// FIX_PILEIN_TARGETS_11E aims at the engine's 12.03 pile-in targets instead
// (PileInMove.before_moving through the engine move-type registry).

import { add, clampf, dist, gdFormat, godotSort, maxf, mulS, normalized, isZero, sub, str, vec, type V } from '@w40k/engine/compat';
import { UnitStatus } from '@w40k/engine/state';
import { godotDefect } from '@w40k/engine/engine';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { getModelPosition } from '../eval/damage.ts';
import { getAliveModelsWithPositions, getDeployedModelsSplit } from '../eval/melee.ts';
import { PIXELS_PER_INCH, dn, modelBoundingRadiusPx, type Obstacle } from '../util.ts';
import { fightPorts, type FightAiContext } from '../phases/fight-ports.ts';
import {
  AI_B2B_GAP_PX,
  BASE_CONTACT_THRESHOLD_PX,
  clampToBoard,
  fightMoveCapPx,
  findModelIndexInUnit,
  mergeAttachedCharFightMovements,
  pileInPositionCollides,
  placedEntry,
  ringSearch,
  type Movements,
  exactFightMoveCollides,
  repairFightMoveCoherency,
} from './fight-move-common.ts';

/** _compute_pile_in_action: the PILE_IN action (attached characters merged, 19.03). */
export function computePileInAction(c: FightAiContext, snapshot: Dict, unitId: string, player: number): Dict {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) {
    return { type: 'PILE_IN', unit_id: unitId, actor_unit_id: unitId, movements: {}, _ai_description: 'Pile in (unit not found)' };
  }
  const unitName = dn(unit, unitId);
  let movements = computePileInMovements(c, snapshot, unitId, unit, player);
  movements = mergeAttachedCharFightMovements(c, snapshot, unitId, movements,
    (charId, charUnit, extra) => computePileInMovements(c, snapshot, charId, charUnit, player, extra));

  const n = Object.keys(movements).length;
  const description = n === 0
    ? gdFormat('%s pile in (all models holding position)', [unitName])
    : gdFormat('%s piles in toward enemy (%d models moved)', [unitName, n]);
  c.log(`AIDecisionMaker: ${description}`);
  const action: Dict = { type: 'PILE_IN', unit_id: unitId, actor_unit_id: unitId, movements, _ai_description: description, player };
  // GODOT DEFECT AI2-FIGHT-MOVE-COHERENCY: Godot never re-checks the unit's coherency after the solve; the fixed AI holds
  // moves until the phase accepts the PILE_IN.
  const out = godotDefect(c.engine, 'AI2-FIGHT-MOVE-COHERENCY') ? action : repairFightMoveCoherency(c, snapshot, unitId, action);
  delete out.player;
  return out;
}

interface EnemyModelInfo {
  position: V;
  base_radius_px: number;
  base_mm: unknown;
  unit_id?: string;
}

interface PileInEntry {
  model: Dict;
  id: string;
  pos: V;
  base_radius_px: number;
  closest_enemy_dist_px: number;
  closest_enemy_pos: V | null;
  closest_enemy_radius: number;
  contact_dist_px?: number;
}

/**
 * _compute_pile_in_movements: {str(model index): destination} for the models
 * that move. `extraFriendlyObstacles`: proposed positions of group models
 * already solved this move (19.03).
 */
export function computePileInMovements(c: FightAiContext, snapshot: Dict, unitId: string, unit: Dict, player: number,
  extraFriendlyObstacles: readonly Obstacle[] = []): Movements {
  const movements: Movements = {};
  const aliveModels = getAliveModelsWithPositions(unit);
  if (aliveModels.length === 0) return movements;

  const unitOwner = gdInt(get(unit, 'owner', player));

  // FIX_PILEIN_TARGETS_11E (11e rules audit CH-09): aim at the engine's 12.03 pile-in targets only. Godot ships it
  // off (0.0), so a model drawn toward a non-target unit fails the whole PILE_IN.
  // GODOT DEFECT AI2-PILEIN-TARGETS: the fixed AI always aims at the 12.03 targets (the param still reads first).
  let pileinFix = getParam(c.mem, 'FIX_PILEIN_TARGETS_11E') >= 0.5 || !godotDefect(c.engine, 'AI2-PILEIN-TARGETS');
  const pileinTargets = new Set<string>();
  if (pileinFix) {
    const t = pileInTargets11e(c, snapshot, unitId);
    if (isEmpty(t)) pileinFix = false;
    else for (const tId of get(t, 'targets', []) as unknown[]) pileinTargets.add(str(tId));
  }

  const unitKeywords = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  const hasFly = unitKeywords.includes('FLY');
  const enemyModelsInfo: EnemyModelInfo[] = [];
  const units = get(snapshot, 'units', {}) as Dict;
  for (const otherUnitId of Object.keys(units)) {
    const otherUnit = units[otherUnitId];
    if (gdInt(get(otherUnit, 'owner', 0)) === unitOwner) continue;
    const otherStatus = get(otherUnit, 'status', 0);
    if (otherStatus === UnitStatus.UNDEPLOYED || otherStatus === UnitStatus.IN_RESERVES) continue;
    const otherKeywords = get(get(otherUnit, 'meta', {}), 'keywords', []) as unknown[];
    if (otherKeywords.includes('AIRCRAFT') && !hasFly) continue;
    for (const em of get(otherUnit, 'models', []) as Dict[]) {
      if (!truthy(get(em, 'alive', true))) continue;
      const ep = getModelPosition(em);
      if (ep === null) continue;
      const ebr = modelBoundingRadiusPx(gdFloat(get(em, 'base_mm', 32)), get(em, 'base_type', 'circular'), get(em, 'base_dimensions', {}));
      const info: EnemyModelInfo = { position: ep, base_radius_px: ebr, base_mm: get(em, 'base_mm', 32) };
      if (pileinFix) info.unit_id = str(otherUnitId);
      enemyModelsInfo.push(info);
    }
  }

  if (enemyModelsInfo.length === 0) {
    c.log(`AIDecisionMaker: Pile-in for ${unitId} — no enemy models found`);
    return movements;
  }

  const split = getDeployedModelsSplit(snapshot, unitId, unitOwner);
  const friendlyObstacles: Obstacle[] = [...split.friendly, ...extraFriendlyObstacles];
  const enemyObstacles: Obstacle[] = split.enemy;

  // Codex: Adeptus Custodes LIGHTNING WRATH: a D3+3" pile-in move (WP-C5), then the WP-C46 cap.
  const ports = fightPorts(c);
  const pileInRangePx = fightMoveCapPx(c, unitId, maxf(3.0, gdFloat(ports.pileInInches(unitId))));

  const placedPositions: Obstacle[] = [];

  const pileinAimOld = new Map<string, boolean>();
  const pileinAimNew = new Map<string, boolean>();
  let pileinAimChanged = false;

  const modelEntries: PileInEntry[] = [];
  for (const model of aliveModels) {
    const mid = get(model, 'id', '') as string;
    const mpos = getModelPosition(model);
    if (mpos === null) continue;
    const mbr = modelBoundingRadiusPx(gdFloat(get(model, 'base_mm', 32)), get(model, 'base_type', 'circular'), get(model, 'base_dimensions', {}));

    let closestEnemyDistPx = Infinity;
    let closestEnemyPos: V | null = null;
    let closestEnemyRadius = 0.0;
    for (const ei of enemyModelsInfo) {
      const edgeDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
      if (edgeDist < closestEnemyDistPx) {
        closestEnemyDistPx = edgeDist;
        closestEnemyPos = ei.position;
        closestEnemyRadius = ei.base_radius_px;
      }
    }

    const entry: PileInEntry = {
      model,
      id: mid,
      pos: mpos,
      base_radius_px: mbr,
      closest_enemy_dist_px: closestEnemyDistPx,
      closest_enemy_pos: closestEnemyPos,
      closest_enemy_radius: closestEnemyRadius,
    };
    modelEntries.push(entry);

    // FIX_PILEIN_TARGETS_11E: aim at the closest pile-in TARGET model; none = hold.
    // The base-contact hold still reads the closest enemy model of any unit.
    if (pileinFix) {
      let anyUnit = '';
      let anyDist = Infinity;
      let tgtUnit = '';
      let tgtDist = Infinity;
      let tgtPos: V | null = null;
      let tgtRadius = 0.0;
      for (const ei of enemyModelsInfo) {
        const eDist = dist(mpos, ei.position) - mbr - ei.base_radius_px;
        if (eDist < anyDist) {
          anyDist = eDist;
          anyUnit = str(ei.unit_id ?? '');
        }
        if (pileinTargets.has(str(ei.unit_id ?? '')) && eDist < tgtDist) {
          tgtDist = eDist;
          tgtUnit = str(ei.unit_id ?? '');
          tgtPos = ei.position;
          tgtRadius = ei.base_radius_px;
        }
      }
      if (closestEnemyDistPx > BASE_CONTACT_THRESHOLD_PX) {
        pileinAimOld.set(anyUnit, true);
        pileinAimNew.set(tgtUnit !== '' ? tgtUnit : 'none', true);
        if (tgtUnit !== anyUnit) pileinAimChanged = true;
      }
      entry.contact_dist_px = closestEnemyDistPx;
      entry.closest_enemy_dist_px = tgtDist;
      entry.closest_enemy_pos = tgtPos;
      entry.closest_enemy_radius = tgtRadius;
    }
  }

  if (pileinFix && pileinAimChanged) {
    const aimOld = godotSort([...pileinAimOld.keys()]);
    const aimNew = godotSort([...pileinAimNew.keys()]);
    c.log(gdFormat('AIDecisionMaker: [FIX_PILEIN_TARGETS_11E] %s pile-in aim old=%s new=%s', [dn(unit, unitId), aimOld.join(','), aimNew.join(',')]));
  }

  // Models closest to enemies first (priority placement).
  stableSort(modelEntries, (a, b) => a.closest_enemy_dist_px < b.closest_enemy_dist_px);
  // GODOT DEFECT AI2-OVAL-CONSOLIDATE: the fixed solver also runs the engine's exact overlap test (oriented bases, walls).
  const exact = !godotDefect(c.engine, 'AI2-OVAL-CONSOLIDATE');
  const ownPos = new Map<string, V>(modelEntries.map((e) => [e.id, e.pos]));

  for (const entry of modelEntries) {
    const mid = entry.id;
    const startPos = entry.pos;
    const myRadius = entry.base_radius_px;
    const closestEnemyPos = entry.closest_enemy_pos;
    const closestEnemyRadius = entry.closest_enemy_radius;
    const closestEnemyDistPx = entry.closest_enemy_dist_px;
    const model = entry.model;
    const baseMm = gdFloat(get(model, 'base_mm', 32));
    const baseType = get(model, 'base_type', 'circular');
    const baseDimensions = get(model, 'base_dimensions', {});
    const hold = () => placedPositions.push(placedEntry(startPos, model));

    if (closestEnemyPos === null) {
      hold();
      continue;
    }

    // Base contact (FIX_PILEIN_TARGETS_11E: with any enemy model, target or not — 12.03): hold (T4-5).
    const contact = entry.contact_dist_px ?? closestEnemyDistPx;
    if (contact <= BASE_CONTACT_THRESHOLD_PX) {
      c.log(gdFormat('AIDecisionMaker: Pile-in model %s already in base contact (dist=%.1fpx), holding', [mid, closestEnemyDistPx]));
      hold();
      continue;
    }

    let direction = normalized(sub(closestEnemyPos, startPos));
    if (isZero(direction)) direction = vec(1, 0);

    // Base-to-base centre distance (+ AI_B2B_GAP_PX for the strict engine overlap check).
    const b2bCenterDist = myRadius + closestEnemyRadius + AI_B2B_GAP_PX;
    const currentCenterDist = dist(startPos, closestEnemyPos);
    const desiredMoveDistPx = currentCenterDist - b2bCenterDist;
    const actualMoveDistPx = clampf(desiredMoveDistPx, 0.0, pileInRangePx);

    if (actualMoveDistPx < 1.0) {
      hold();
      continue;
    }

    let candidatePos = clampToBoard(add(startPos, mulS(direction, actualMoveDistPx)));

    const collides = (p: V) => pileInPositionCollides(p, baseMm, friendlyObstacles, enemyObstacles, placedPositions, baseType, baseDimensions)
      || (exact && exactFightMoveCollides(c, snapshot, unitId, model, p, ownPos));
    if (collides(candidatePos)) {
      const alt = ringSearch(candidatePos, startPos, myRadius, pileInRangePx, closestEnemyPos, collides);
      if (alt === null) {
        c.log(`AIDecisionMaker: Pile-in model ${mid} collision — holding position`);
        hold();
        continue;
      }
      candidatePos = alt;
    }

    if (dist(candidatePos, closestEnemyPos) >= dist(startPos, closestEnemyPos)) {
      c.log(`AIDecisionMaker: Pile-in model ${mid} would not end closer to enemy, skipping`);
      hold();
      continue;
    }

    const modelIndex = findModelIndexInUnit(unit, mid);
    if (modelIndex === -1) {
      c.log(`AIDecisionMaker: Pile-in model ${mid} index not found, skipping`);
      hold();
      continue;
    }

    const moveInches = dist(startPos, candidatePos) / PIXELS_PER_INCH;
    c.log(gdFormat('AIDecisionMaker: Pile-in model %s (idx %d) moves %.1f" toward enemy', [mid, modelIndex, moveInches]));

    movements[str(modelIndex)] = candidatePos;
    placedPositions.push(placedEntry(candidatePos, model));
    ownPos.set(mid, candidatePos);
  }

  return movements;
}

/**
 * _pile_in_targets_11e: the engine's 12.03 pile-in targets for unit_id on the
 * board FightPhase validates against (the 19.03 Attached unit folded onto its
 * bodyguard). {targets, error}, or {} when the template is unavailable.
 */
export function pileInTargets11e(c: FightAiContext, snapshot: Dict, unitId: string): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  let head = unitId;
  const attachedTo = get(get(units, unitId, {}), 'attached_to', null);
  if (attachedTo !== null && has(units, str(attachedTo))) {
    head = str(attachedTo);
  } else {
    for (const otherId of Object.keys(units)) {
      if ((get(get(units[otherId], 'attachment_data', {}), 'attached_characters', []) as unknown[]).includes(unitId)) {
        head = str(otherId);
        break;
      }
    }
  }
  let board: Dict = snapshot;
  const headUnit = get(units, head, {}) as Dict;
  const charIds = get(get(headUnit, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (charIds.length > 0) {
    // FightPhase._fight_folded_board: the characters' models (and charge / overrun flags) join the bodyguard; shallow copies.
    const foldedUnits: Dict = { ...units };
    const folded: Dict = { ...headUnit };
    const foldedModels: unknown[] = [...(get(headUnit, 'models', []) as unknown[])];
    const foldedFlags: Dict = { ...(get(headUnit, 'flags', {}) as Dict) };
    for (const charId of charIds) {
      const charUnit = get(units, str(charId), {}) as Dict;
      if (isEmpty(charUnit)) continue;
      foldedModels.push(...(get(charUnit, 'models', []) as unknown[]));
      for (const flag of ['charged_this_turn', 'selected_for_overrun_fight']) {
        if (truthy(get(get(charUnit, 'flags', {}), flag, false))) foldedFlags[flag] = true;
      }
      delete foldedUnits[str(charId)];
    }
    folded.models = foldedModels;
    folded.flags = foldedFlags;
    foldedUnits[head] = folded;
    board = { ...snapshot, units: foldedUnits };
  }
  const ctx = fightPorts(c).pileInBeforeMoving(head, board);
  if (ctx === null) return {};
  if (has(ctx, 'error')) return { targets: [], error: str(get(ctx, 'error', '')) };
  return { targets: get(ctx, 'pile_in_targets', []), error: '' };
}
