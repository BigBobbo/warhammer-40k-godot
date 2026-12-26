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
import { godotDefect } from '@w40k/engine/engine';
import { modelDistance, modelsOverlap } from '@w40k/engine/geometry';
import { isPositionWithinDisembarkRange } from '@w40k/engine/rules/transports';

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
      // GODOT DEFECT AI4-DISEMBARK-WHOLLY (switch): fixed, the grid is checked with the engine's own measure first
      if (!godotDefect(c.engine, 'AI4-DISEMBARK-WHOLLY') && !disembarkPlacementLegal(unit, transport, allUnits, snapshot, trialPositions)) {
        c.log(gdFormat('AIDecisionMaker: [MOV-7] AI4-DISEMBARK-WHOLLY: grid towards (%.2f, %.2f) for %s fails the engine set-up check', [placementDir.x, placementDir.y, dn(unit, '')]));
        continue;
      }
      bestPlacement = trialPositions;
      break;
    }
  }

  // GODOT DEFECT AI4-DISEMBARK-WHOLLY (switch): Godot's fallback places the grid with no range check ("may still
  // fail validation"): the engine refuses it (not wholly within 3"). Fixed: fit every model wholly within range.
  if (bestPlacement.length === 0 && !godotDefect(c.engine, 'AI4-DISEMBARK-WHOLLY')) {
    const anchor = add(transportPos, mulS(preferredDir, baseOffsetDist));
    const fit = fitDisembarkPositions(unit, transport, allUnits, snapshot, anchor);
    if (fit === null) {
      c.log(`AIDecisionMaker: [MOV-7] AI4-DISEMBARK-WHOLLY: no legal set-up for ${dn(unit, '')} wholly within 3" — stays embarked`);
      return [];
    }
    c.log(`AIDecisionMaker: [MOV-7] AI4-DISEMBARK-WHOLLY: fitted ${fit.length} models of ${dn(unit, '')} wholly within 3"`);
    bestPlacement = fit;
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

// ---- AI4-DISEMBARK-WHOLLY (fixed only): set-up checked with the engine's own measures ----

/** Set-up range of a normal disembark (11e 18.04: wholly within 3"). */
const DISEMBARK_RANGE_IN = 3.0;
/** Margin inside the engine's limits (positions travel as float32). */
const FIT_MARGIN_IN = 0.02;
/** Candidate grid step (px): 0.25". */
const FIT_STEP_PX = 10.0;
/** Unit coherency (11e 03.03): within 2" of a mate, within 9" of every model. */
const COH_MATE_IN = 2.0;
const COH_ALL_IN = 9.0;

/** A state model at board px `p` as @w40k/engine/geometry measures it (positions in inches). */
const inchModel = (m: Dict, p: V): never => ({ ...m, position: { x: p.x / PIXELS_PER_INCH, y: p.y / PIXELS_PER_INCH } }) as never;
const atInches = (m: Dict): never => inchModel(m, { x: Number((get(m, 'position', {}) as Dict).x), y: Number((get(m, 'position', {}) as Dict).y) });

/** A radius (px) the whole base lies within. */
function baseBoundPx(m: Dict): number {
  const d = get(m, 'base_dimensions', {}) as Dict;
  const t = get(m, 'base_type', 'circular');
  const mm = gdFloat(get(m, 'base_mm', 32));
  if (t === 'rectangular') return (Math.hypot(gdFloat(get(d, 'length', mm)), gdFloat(get(d, 'width', mm))) / 2.0) * (PIXELS_PER_INCH / 25.4);
  if (t === 'oval') return (Math.max(gdFloat(get(d, 'length', mm)), gdFloat(get(d, 'width', mm))) / 2.0) * (PIXELS_PER_INCH / 25.4);
  return (mm / 2.0) * (PIXELS_PER_INCH / 25.4);
}

interface Fitter {
  legal(m: Dict, p: V): boolean;
  place(m: Dict, p: V): void;
  placed: Dict[];
}

/** The set-up rules CONFIRM_DISEMBARK checks: wholly within range, on the board, clear of every model, out of Engagement Range. */
function disembarkFitter(unit: Dict, transport: Dict, allUnits: Dict, snapshot: Dict): Fitter {
  const owner = gdInt(get(unit, 'owner', 0));
  const size = get(get(snapshot, 'board', {}), 'size', {}) as Dict;
  const bw = gdFloat(get(size, 'width', 44.0)) * PIXELS_PER_INCH;
  const bh = gdFloat(get(size, 'height', 60.0)) * PIXELS_PER_INCH;
  const erIn = engagementRangePx() / PIXELS_PER_INCH;
  const others: Array<{ g: never; pos: V; r: number; enemy: boolean }> = [];
  for (const uid of Object.keys(allUnits)) {
    const u = allUnits[uid] as Dict;
    if (u === unit || get(u, 'embarked_in', null) !== null) continue;
    const enemy = gdInt(get(u, 'owner', 0)) !== owner;
    for (const om of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(om, 'alive', true))) continue;
      const pos = getModelPosition(om);
      if (pos === null) continue;
      others.push({ g: atInches(om), pos, r: baseBoundPx(om), enemy });
    }
  }
  const placed: Dict[] = [];
  const placedAt: Array<{ g: never; pos: V; r: number }> = [];
  return {
    placed,
    legal(m: Dict, p: V): boolean {
      const r = baseBoundPx(m);
      if (p.x - r < 0 || p.y - r < 0 || p.x + r > bw || p.y + r > bh) return false;
      const rr = isPositionWithinDisembarkRange(p, m, transport, DISEMBARK_RANGE_IN);
      if (!(rr.farthest_inches <= DISEMBARK_RANGE_IN - FIT_MARGIN_IN)) return false;
      const g = inchModel(m, p);
      for (const o of others) {
        const cd = dist(p, o.pos);
        if (cd > r + o.r + (o.enemy ? (erIn + FIT_MARGIN_IN) * PIXELS_PER_INCH : 0) + 2.0) continue;
        if (modelsOverlap(g, o.g)) return false;
        if (o.enemy && modelDistance(g, o.g) <= erIn + FIT_MARGIN_IN) return false;
      }
      for (const o of placedAt) {
        if (dist(p, o.pos) > r + o.r + 2.0) continue;
        if (modelsOverlap(g, o.g)) return false;
      }
      return true;
    },
    place(m: Dict, p: V): void {
      placed.push({ ...m, position: { x: p.x, y: p.y } });
      placedAt.push({ g: inchModel(m, p), pos: p, r: baseBoundPx(m) });
    },
  };
}

/** Every placed model within 2" of a mate and within 9" of every other (11e 03.03). */
function placementCoherent(placed: readonly Dict[]): boolean {
  if (placed.length <= 1) return true;
  const gs = placed.map(atInches);
  for (let i = 0; i < gs.length; i++) {
    let mate = false;
    for (let j = 0; j < gs.length; j++) {
      if (i === j) continue;
      const d = modelDistance(gs[i], gs[j]);
      if (d > COH_ALL_IN) return false;
      if (d <= COH_MATE_IN) mate = true;
    }
    if (!mate) return false;
  }
  return true;
}

/** Is this one-position-per-alive-model set-up legal by the engine's own measures? */
export function disembarkPlacementLegal(unit: Dict, transport: Dict, allUnits: Dict, snapshot: Dict, alivePositions: readonly V[]): boolean {
  const fit = disembarkFitter(unit, transport, allUnits, snapshot);
  let k = 0;
  for (const m of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(m, 'alive', true))) continue;
    const p = alivePositions[k++];
    if (p === undefined || !fit.legal(m, p)) return false;
    fit.place(m, p);
  }
  return placementCoherent(fit.placed);
}

/**
 * One position per alive model, every one legal by the engine's measures: the first model on the legal spot nearest
 * `anchor` (Godot's grid centre, toward the nearest objective), each next one on the legal spot nearest `anchor`
 * within 2" of a model already placed. null when the unit does not fit.
 */
export function fitDisembarkPositions(unit: Dict, transport: Dict, allUnits: Dict, snapshot: Dict, anchor: V): V[] | null {
  const tModels = get(transport, 'models', []) as Dict[];
  const tc = tModels.length > 0 ? getModelPosition(tModels[0]) : null;
  if (tc === null) return null;
  const alive = (get(unit, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)));
  if (alive.length === 0) return null;
  const reach = baseBoundPx(tModels[0]) + DISEMBARK_RANGE_IN * PIXELS_PER_INCH;
  const n = Math.ceil(reach / FIT_STEP_PX);
  const grid: V[] = [];
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const p = vec(tc.x + i * FIT_STEP_PX, tc.y + j * FIT_STEP_PX);
      if (dist(p, tc) <= reach) grid.push(p);
    }
  }
  grid.sort((a, b) => dist(a, anchor) - dist(b, anchor) || a.x - b.x || a.y - b.y);
  const fit = disembarkFitter(unit, transport, allUnits, snapshot);
  const out: V[] = [];
  for (const m of alive) {
    let pick: V | null = null;
    for (const p of grid) {
      if (!fit.legal(m, p)) continue;
      if (fit.placed.length > 0 && !fit.placed.some((o) => modelDistance(inchModel(m, p), atInches(o)) <= COH_MATE_IN)) continue;
      pick = p;
      break;
    }
    if (pick === null) return null;
    fit.place(m, pick);
    out.push(pick);
  }
  return placementCoherent(fit.placed) ? out : null;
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
