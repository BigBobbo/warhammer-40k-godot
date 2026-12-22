// Transport disembark in the Movement phase (T7-33 / MOV-7, AIDecisionMaker.gd
// :8439-8920): _decide_transport_disembark, _score_disembark_benefit,
// _compute_disembark_positions and its placement helpers (_is_pos_in_engagement,
// _find_non_engaged_position, _pos_overlaps_any, _find_non_overlapping_position).
// CONFIRM_DISEMBARK payload positions are float32 Vector2s ({x, y}), one per
// model of unit.models (dead models get the transport centroid).

import { add, dist, gdFormat, gdMin, mulS, normalized, str, sub, vec, type V } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdContains, gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { recordChoice } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getModelPosition, getUnitCentroid } from '../eval/damage.ts';
import { dn, getEnemyUnits, getObjectives, modelBoundingRadiusPx, unitHasMeleeWeapons, unitHasRangedWeapons } from '../util.ts';
import { getMaxWeaponRange } from './formations.ts';
import { engagementRangePx, rotatedF32 } from './engaged.ts';

const PIXELS_PER_INCH = AI_CONSTS.PIXELS_PER_INCH.value as number;
const BOARD_WIDTH_PX = AI_CONSTS.BOARD_WIDTH_PX.value as number;
const BOARD_HEIGHT_PX = AI_CONSTS.BOARD_HEIGHT_PX.value as number;

interface PosMm { position: V; base_mm: unknown }

/** _decide_transport_disembark: the best-scoring embarked unit with a placement, as CONFIRM_DISEMBARK; {} to stay. */
export function decideTransportDisembark(c: AiContext, snapshot: Dict, player: number): Dict {
  const allUnits = get(snapshot, 'units', {}) as Dict;
  const objectives = getObjectives(snapshot);
  const enemies = getEnemyUnits(snapshot, player);
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;

  const embarkedUnits: string[] = [];
  for (const unitId of Object.keys(allUnits)) {
    const unit = allUnits[unitId] as Dict;
    if (get(unit, 'owner', 0) !== player) continue;
    if (get(unit, 'embarked_in', null) === null) continue;
    if (truthy(get(unit, 'disembarked_this_phase', false))) continue;
    embarkedUnits.push(unitId);
  }
  if (embarkedUnits.length === 0) return {};

  c.log(gdFormat('AIDecisionMaker: [MOV-7] Evaluating disembark for %d embarked units', [embarkedUnits.length]));

  let bestScore = 0.0;
  let bestAction: Dict = {};
  const disScored: Dict[] = [];
  for (const unitId of embarkedUnits) {
    if (c.mem.caches.failedDisembarkUnitIds.includes(unitId)) continue;
    const unit = get(allUnits, unitId, {}) as Dict;
    const transportId = str(get(unit, 'embarked_in', ''));
    const transport = get(allUnits, transportId, {}) as Dict;
    if (isEmpty(transport)) continue;
    const tFlags = get(transport, 'flags', {});
    if (truthy(get(tFlags, 'advanced', false)) || truthy(get(tFlags, 'fell_back', false))) continue;

    const unitName = dn(unit, unitId);
    const transportName = dn(transport, transportId);
    const score = scoreDisembarkBenefit(c, unit, unitId, transport, transportId, objectives, enemies, allUnits, battleRound, player);
    c.log(gdFormat('AIDecisionMaker: [MOV-7] %s in %s: disembark score = %.2f', [unitName, transportName, score]));
    disScored.push({ description: `${unitName} disembarks from ${transportName}`, score, key: unitId, score_breakdown: { disembark_value: score } });

    if (score > bestScore) {
      const positions = computeDisembarkPositions(c, unit, transport, allUnits, player, snapshot);
      if (positions.length > 0) {
        bestScore = score;
        bestAction = {
          type: 'CONFIRM_DISEMBARK',
          actor_unit_id: unitId,
          payload: { positions },
          _ai_description: gdFormat('AI disembarks %s from %s (score: %.2f)', [unitName, transportName, score]),
        };
      }
    }
  }

  if (disScored.length > 0) {
    disScored.push({ description: 'Stay embarked', score: 0.0, key: 'stay', score_breakdown: { disembark_value: 0.0 } });
    const disPick = !isEmpty(bestAction) ? str(get(bestAction, 'actor_unit_id', 'stay')) : 'stay';
    recordChoice(c.mem, disPick !== 'stay' ? 'disembark' : 'disembark_check', disPick !== 'stay' ? disPick : '', 'embarked units', disScored, disPick, { phase: 'movement', round: battleRound });
  }
  if (!isEmpty(bestAction)) c.log(`AIDecisionMaker: [MOV-7] ${str(get(bestAction, '_ai_description', ''))}`);
  return bestAction;
}

/** _score_disembark_benefit: < 0.5 means stay embarked. */
export function scoreDisembarkBenefit(c: AiContext, unit: Dict, unitId: string, transport: Dict, _transportId: string, objectives: readonly V[], enemies: Dict,
  _allUnits: Dict, battleRound: number, _player: number): number {
  void _player;
  const m = c.mem;
  let score = 0.0;
  const transportPos = getUnitCentroid(transport);
  if (transportPos === null) return 0.0;
  const unitName = dn(unit, unitId);
  const stats = get(get(unit, 'meta', {}), 'stats', {}) as Dict;
  const oc = gdInt(get(stats, 'objective_control', get(stats, 'oc', 1)));

  // Factor 1: objectives
  let nearestObjDist = Infinity;
  for (const objPos of objectives) {
    const d = dist(transportPos, objPos) / PIXELS_PER_INCH;
    if (d < nearestObjDist) nearestObjDist = d;
  }
  if (nearestObjDist <= 3.0) {
    score += getParam(m, 'DISEMBARK_OBJ_ON_TOP') + oc * getParam(m, 'DISEMBARK_OC_BONUS');
    c.log(gdFormat('AIDecisionMaker: [MOV-7]   %s: objective within %.1f" — high disembark priority (OC%d)', [unitName, nearestObjDist, oc]));
  } else if (nearestObjDist <= 6.0) {
    score += getParam(m, 'DISEMBARK_OBJ_NEAR');
    c.log(gdFormat('AIDecisionMaker: [MOV-7]   %s: objective within %.1f" — moderate disembark priority', [unitName, nearestObjDist]));
  } else if (nearestObjDist <= 12.0) {
    score += getParam(m, 'DISEMBARK_OBJ_FAR');
  }

  // Factor 2: shooting
  if (unitHasRangedWeapons(unit)) {
    const maxRange = getMaxWeaponRange(unit);
    let enemiesInRange = 0;
    for (const enemyId of Object.keys(enemies)) {
      const ep = getUnitCentroid(enemies[enemyId] as Dict);
      if (ep === null) continue;
      if (dist(transportPos, ep) / PIXELS_PER_INCH <= maxRange + 3.0) enemiesInRange += 1;
    }
    if (enemiesInRange > 0) {
      score += getParam(m, 'DISEMBARK_SHOOTING_BASE') + enemiesInRange * getParam(m, 'DISEMBARK_SHOOTING_PER_TARGET');
      c.log(gdFormat('AIDecisionMaker: [MOV-7]   %s: %d enemies in shooting range (%.0f")', [unitName, enemiesInRange, maxRange]));
    }
  }

  // Factor 3: charge
  if (unitHasMeleeWeapons(unit)) {
    const transportMoved = truthy(get(get(transport, 'flags', {}), 'moved', false));
    if (!transportMoved) {
      for (const enemyId of Object.keys(enemies)) {
        const ep = getUnitCentroid(enemies[enemyId] as Dict);
        if (ep === null) continue;
        const distInches = dist(transportPos, ep) / PIXELS_PER_INCH;
        const moveInches = gdFloat(get(stats, 'move', 6));
        if (distInches <= moveInches + 12.0 + 3.0) {
          score += getParam(m, 'DISEMBARK_CHARGE_CHANCE');
          c.log(gdFormat('AIDecisionMaker: [MOV-7]   %s: enemy in charge range after disembark (%.1f")', [unitName, distInches]));
          break;
        }
      }
    }
  }

  // Factor 4: round
  if (battleRound === 1) score -= getParam(m, 'DISEMBARK_ROUND_1_PENALTY');
  else if (battleRound === 2) score += getParam(m, 'DISEMBARK_ROUND_2_BONUS');
  else if (battleRound >= 3) score += getParam(m, 'DISEMBARK_ROUND_3_BONUS');

  // Factor 5: transport threatened by S7+ ranged weapons within 24"
  for (const enemyId of Object.keys(enemies)) {
    const enemy = enemies[enemyId] as Dict;
    const ep = getUnitCentroid(enemy);
    if (ep === null) continue;
    const distInches = dist(transportPos, ep) / PIXELS_PER_INCH;
    if (distInches <= 24.0) {
      for (const w of get(get(enemy, 'meta', {}), 'weapons', []) as Dict[]) {
        if (str(get(w, 'type', '')).toLowerCase() === 'ranged') {
          const strength = gdInt(get(w, 'strength', 4));
          if (strength >= 7) {
            score += getParam(m, 'DISEMBARK_TRANSPORT_THREATENED');
            c.log(gdFormat('AIDecisionMaker: [MOV-7]   %s: transport threatened by S%d weapon (%.1f" away)', [unitName, strength, distInches]));
            break;
          }
        }
      }
    }
  }

  // Factor 6: cargo value
  const unitPoints = gdInt(get(get(unit, 'meta', {}), 'points', 0));
  if (unitPoints >= 200) score += getParam(m, 'DISEMBARK_ELITE_CARGO');
  else if (unitPoints >= 100) score += getParam(m, 'DISEMBARK_COSTLY_CARGO');

  // Factor 7: aggressive factions
  for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
    if (['ORKS', 'WORLD EATERS', 'TYRANIDS'].includes(kw as string)) {
      score += getParam(m, 'DISEMBARK_AGGRESSIVE_FACTION');
      break;
    }
  }

  // Factor 8: 'Ard Case / no Firing Deck
  let hasFiringDeck = false;
  let hasArdCase = false;
  for (const ability of get(get(transport, 'meta', {}), 'abilities', []) as unknown[]) {
    // GODOT: ability.get("name") — a String ability would be a runtime error in Godot; read as "" here.
    const aname = str(get(ability, 'name', '')).toLowerCase();
    if (gdContains(aname, 'firing deck')) hasFiringDeck = true;
    if (gdContains(aname, "'ard case") || gdContains(aname, 'ard case')) hasArdCase = true;
  }
  if (hasArdCase || !hasFiringDeck) {
    score += getParam(m, 'DISEMBARK_NO_FIRING_DECK');
    c.log(`AIDecisionMaker: [MOV-7]   ${unitName}: transport has no Firing Deck — no benefit to staying embarked`);
  }

  // Factor 9: transport stuck
  if (truthy(get(get(transport, 'flags', {}), 'remained_stationary', false)) && battleRound >= 2) {
    score += getParam(m, 'DISEMBARK_TRANSPORT_STUCK');
    c.log(`AIDecisionMaker: [MOV-7]   ${unitName}: transport stuck (remained stationary) — disembark urgency`);
  }
  return score;
}

/** _compute_disembark_positions: one position per model of unit.models (dead -> transport centroid); [] on failure. */
export function computeDisembarkPositions(c: AiContext, unit: Dict, transport: Dict, allUnits: Dict, player: number, snapshot: Dict): V[] {
  const transportPos = getUnitCentroid(transport);
  if (transportPos === null) return [];
  const tModels = get(transport, 'models', []) as Dict[];
  const transportModel: Dict = tModels.length > 0 ? tModels[0] : {};
  const transportBaseMm = gdInt(get(transportModel, 'base_mm', 32));
  const transportBaseType = get(transportModel, 'base_type', 'circular');
  const transportBaseDims = get(transportModel, 'base_dimensions', {}) as Dict;
  const transportRadiusPx = modelBoundingRadiusPx(transportBaseMm, transportBaseType, transportBaseDims);
  let transportEdgeRadiusPx: number;
  if (transportBaseType === 'rectangular' || transportBaseType === 'oval') {
    const lengthMm = gdFloat(get(transportBaseDims, 'length', transportBaseMm));
    const widthMm = gdFloat(get(transportBaseDims, 'width', transportBaseMm * 0.6));
    transportEdgeRadiusPx = (gdMin(lengthMm, widthMm) / 2.0) * (PIXELS_PER_INCH / 25.4);
  } else transportEdgeRadiusPx = transportRadiusPx;

  const disembarkRangePx = 3.0 * PIXELS_PER_INCH;
  const allModels = get(unit, 'models', []) as Dict[];
  let aliveCount = 0;
  let unitBaseMm: unknown = 25;
  for (const model of allModels) {
    if (truthy(get(model, 'alive', true))) {
      aliveCount += 1;
      unitBaseMm = get(model, 'base_mm', 25);
    }
  }
  if (aliveCount === 0) return [];
  const unitRadiusPx = (gdFloat(unitBaseMm) / 2.0) * (PIXELS_PER_INCH / 25.4);
  const maxCenterDistPx = transportEdgeRadiusPx + disembarkRangePx - unitRadiusPx - 10.0;

  const occupied: PosMm[] = [];
  for (const uid of Object.keys(allUnits)) {
    const u = allUnits[uid] as Dict;
    if (get(u, 'embarked_in', null) !== null) continue;
    for (const model of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const pos = getModelPosition(model);
      if (pos !== null) occupied.push({ position: pos, base_mm: get(model, 'base_mm', 32) });
    }
  }
  const enemyPositions: PosMm[] = [];
  for (const uid of Object.keys(allUnits)) {
    const u = allUnits[uid] as Dict;
    if (get(u, 'owner', 0) === player) continue;
    for (const model of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      const pos = getModelPosition(model);
      if (pos !== null) enemyPositions.push({ position: pos, base_mm: get(model, 'base_mm', 32) });
    }
  }

  let preferredDir: V = vec(0, 1); // Vector2.DOWN
  const objectives = getObjectives(snapshot);
  if (objectives.length > 0) {
    let nearestObjDist = Infinity;
    for (const objPos of objectives) {
      const d = dist(transportPos, objPos);
      if (d < nearestObjDist) {
        nearestObjDist = d;
        if (d > 1.0) preferredDir = normalized(sub(objPos, transportPos));
      }
    }
  }

  const baseOffsetDist = transportEdgeRadiusPx + unitRadiusPx + 20.0;
  const spacing = unitRadiusPx * 2.0 + 6.0;
  const cols = Math.min(5, aliveCount);
  const boardMargin = unitRadiusPx + 10.0;

  const sideLeft = vec(-preferredDir.y, preferredDir.x);
  const sideRight = vec(preferredDir.y, -preferredDir.x);
  const behind = vec(-preferredDir.x, -preferredDir.y); // -Vector2 (exact)
  const forward = preferredDir;
  let bestPlacement: V[] = [];

  for (const placementDir of [sideLeft, sideRight, behind, forward]) {
    const basePos = add(transportPos, mulS(placementDir, baseOffsetDist));
    const perpDir = vec(-placementDir.y, placementDir.x);
    const trialPositions: V[] = [];
    const trialOccupied: PosMm[] = occupied.slice();
    let allOnBoard = true;
    let trialIdx = 0;
    for (const model of allModels) {
      if (!truthy(get(model, 'alive', true))) continue;
      const row = Math.trunc(trialIdx / cols);
      const col = trialIdx % cols;
      const colOffset = (col - (cols - 1) / 2.0) * spacing;
      const rowOffset = row * spacing;
      let candidate = add(add(basePos, mulS(perpDir, colOffset)), mulS(placementDir, rowOffset));
      const centerDist = dist(candidate, transportPos);
      if (centerDist > maxCenterDistPx) {
        const dirToTransport = normalized(sub(transportPos, candidate));
        candidate = add(candidate, mulS(dirToTransport, centerDist - maxCenterDistPx + 4.0));
      }
      if (isPosInEngagement(c, candidate, unitRadiusPx, enemyPositions)) {
        const alt = findNonEngagedPosition(c, transportPos, baseOffsetDist, placementDir, perpDir, col, cols, spacing, maxCenterDistPx, unitRadiusPx, enemyPositions);
        if (alt === null) {
          allOnBoard = false;
          break;
        }
        candidate = alt;
      }
      if (posOverlapsAny(c, candidate, unitRadiusPx, trialOccupied, trialPositions)) {
        const alt = findNonOverlappingPosition(c, candidate, transportPos, maxCenterDistPx, unitRadiusPx, spacing, trialOccupied, trialPositions, enemyPositions);
        if (alt === null) {
          allOnBoard = false;
          break;
        }
        candidate = alt;
      }
      if (candidate.x < boardMargin || candidate.x > BOARD_WIDTH_PX - boardMargin || candidate.y < boardMargin || candidate.y > BOARD_HEIGHT_PX - boardMargin) {
        allOnBoard = false;
        break;
      }
      trialPositions.push(candidate);
      trialOccupied.push({ position: candidate, base_mm: unitBaseMm });
      trialIdx += 1;
    }
    if (allOnBoard && trialPositions.length === aliveCount) {
      bestPlacement = trialPositions;
      break;
    }
  }

  if (bestPlacement.length === 0) {
    // Fallback: first direction with clamping (may still fail validation)
    const sideDir = sideLeft;
    const basePos = add(transportPos, mulS(sideDir, baseOffsetDist));
    const perpDir = preferredDir;
    let aliveIdxFb = 0;
    for (const model of allModels) {
      if (!truthy(get(model, 'alive', true))) continue;
      const row = Math.trunc(aliveIdxFb / cols);
      const col = aliveIdxFb % cols;
      const colOffset = (col - (cols - 1) / 2.0) * spacing;
      const rowOffset = row * spacing;
      let candidate = add(add(basePos, mulS(perpDir, colOffset)), mulS(sideDir, rowOffset));
      candidate = vec(clampD(candidate.x, boardMargin, BOARD_WIDTH_PX - boardMargin), candidate.y);
      candidate = vec(candidate.x, clampD(candidate.y, boardMargin, BOARD_HEIGHT_PX - boardMargin));
      bestPlacement.push(candidate);
      aliveIdxFb += 1;
    }
  }

  const alivePositions = bestPlacement;
  if (alivePositions.length !== aliveCount) return [];
  const positions: V[] = [];
  let k = 0;
  for (const model of allModels) {
    if (truthy(get(model, 'alive', true))) {
      positions.push(alivePositions[k]);
      k += 1;
    } else positions.push(transportPos);
  }
  c.log(gdFormat('AIDecisionMaker: [MOV-7] Computed %d disembark positions (%d alive) for %s', [positions.length, aliveCount, dn(unit, '')]));
  return positions;
}

function clampD(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** _is_pos_in_engagement: edge distance to any enemy model < engagement range. */
export function isPosInEngagement(_c: AiContext, pos: V, unitRadiusPx: number, enemyPositions: readonly PosMm[]): boolean {
  for (const e of enemyPositions) {
    const enemyRadiusPx = (gdFloat(e.base_mm) / 2.0) * (PIXELS_PER_INCH / 25.4);
    const edgeDistPx = dist(pos, e.position) - unitRadiusPx - enemyRadiusPx;
    if (edgeDistPx < engagementRangePx()) return true;
  }
  return false;
}

/** _find_non_engaged_position: alternate angles round the transport; null when none. */
export function findNonEngagedPosition(c: AiContext, transportPos: V, baseOffsetDist: number, preferredDir: V, perpDir: V, col: number, cols: number,
  spacing: number, maxCenterDistPx: number, unitRadiusPx: number, enemyPositions: readonly PosMm[]): V | null {
  for (const angleOffset of [0.5, -0.5, 1.0, -1.0, 1.5, -1.5, Math.PI]) {
    const altDir = rotatedF32(preferredDir, angleOffset);
    const altPos = add(add(transportPos, mulS(altDir, baseOffsetDist)), mulS(mulS(rotatedF32(perpDir, angleOffset), col - (cols - 1) / 2.0), spacing));
    if (dist(altPos, transportPos) > maxCenterDistPx) continue;
    if (!isPosInEngagement(c, altPos, unitRadiusPx, enemyPositions)) return altPos;
  }
  return null;
}

/** _pos_overlaps_any */
export function posOverlapsAny(_c: AiContext, pos: V, unitRadiusPx: number, occupied: readonly PosMm[], placed: readonly V[]): boolean {
  for (const occ of occupied) {
    const occRadiusPx = (gdFloat(occ.base_mm) / 2.0) * (PIXELS_PER_INCH / 25.4);
    if (dist(pos, occ.position) < unitRadiusPx + occRadiusPx + 2.0) return true;
  }
  for (const p of placed) if (dist(pos, p) < unitRadiusPx * 2.0 + 2.0) return true;
  return false;
}

/** _find_non_overlapping_position: spiral search (4 rings x 8 directions); null when none. */
export function findNonOverlappingPosition(c: AiContext, candidate: V, transportPos: V, maxCenterDistPx: number, unitRadiusPx: number, spacing: number,
  occupied: readonly PosMm[], placed: readonly V[], enemyPositions: readonly PosMm[]): V | null {
  for (let ring = 1; ring < 5; ring++) {
    for (let angleStep = 0; angleStep < 8; angleStep++) {
      const angle = (angleStep * Math.PI) / 4.0;
      const offset = mulS(mulS(mulS(vec(Math.cos(angle), Math.sin(angle)), ring), spacing), 0.5);
      const altPos = add(candidate, offset);
      if (dist(altPos, transportPos) > maxCenterDistPx) continue;
      if (altPos.x < unitRadiusPx || altPos.x > BOARD_WIDTH_PX - unitRadiusPx) continue;
      if (altPos.y < unitRadiusPx || altPos.y > BOARD_HEIGHT_PX - unitRadiusPx) continue;
      if (posOverlapsAny(c, altPos, unitRadiusPx, occupied, placed)) continue;
      if (isPosInEngagement(c, altPos, unitRadiusPx, enemyPositions)) continue;
      return altPos;
    }
  }
  return null;
}
