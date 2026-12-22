// T7-23 multi-phase plan + COORD-2 movement intent ledger + COORD-3/4 movement
// decision finalisation (AIDecisionMaker.gd:3795-4227).
//
//   _build_phase_plan            :3795   buildPhasePlan
//   _get_phase_plan              :3970   getPhasePlan
//   _is_charge_target            :3976   isChargeTarget
//   _get_charge_intent           :3983   getChargeIntent
//   _record_movement_intent      :3999   recordMovementIntent
//   clear_movement_intent        :4004   clearMovementIntent (public: AIPlayer calls it)
//   _get_movement_intents        :4010   getMovementIntents
//   _finalize_movement_decision  :4016   finalizeMovementDecision
//
// The plan / intents / recorded-units / turn plan live in AiMemory.caches
// (Godot statics cleared by reset_caches).

import { add, dist, divS, gdFormat, maxf, str, vec, type V } from '@w40k/engine/compat';
import { engagementRangeInches } from '@w40k/engine/geometry';
import type { AiContext } from '../context.ts';
import { gdFloat, get, has, isEmpty, stableSort, stripEdges, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addDecisionRecord, addThinkingStep } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { dn, getEnemyUnits, getObjectives, getUnitsForPlayer, unitHasMeleeWeapons, unitHasRangedWeapons, PIXELS_PER_INCH, OBJECTIVE_CONTROL_RANGE_PX, CHARGE_RANGE_PX } from '../util.ts';
import { estimateMeleeDamage, getUnitCentroid, type DamageCtx } from './damage.ts';
import { unitAliveOc, unitHasModelInControlRange, unitOnAnyObjective } from './objectives.ts';
import { getMaxWeaponRange } from '../phases/formations.ts';
import { planEarmarkContext } from '../plans/consume.ts';
import { estimateUnitRangedStrength } from './threat.ts';

const PHASE_PLAN_RANGED_STRENGTH_DANGEROUS = AI_CONSTS.PHASE_PLAN_RANGED_STRENGTH_DANGEROUS.value as number;

/** _engagement_range_px: GameConstants.engagement_range_inches() * 40 (11e: 2"). */
export function engagementRangePx(_c: AiContext): number {
  void _c;
  return engagementRangeInches(11) * PIXELS_PER_INCH;
}

/** The DamageCtx the AI's damage math reads (abilities table + codex effect env). */
export function aiDamageCtx(c: AiContext): DamageCtx {
  return { mem: c.mem, abilityEffects: c.abilityEffects, effectEnv: { ctx: c.engine, state: c.gameState.state } };
}

/** _build_phase_plan */
export function buildPhasePlan(c: AiContext, snapshot: Dict, player: number): Dict {
  const plan: Dict = { charge_intent: {}, lock_targets: [], shooting_lanes: {}, charge_target_ids: [] };
  const chargeIntent = plan.charge_intent as Dict;
  const lockTargets = plan.lock_targets as string[];
  const lanesOut = plan.shooting_lanes as Dict;
  const chargeTargetIds = plan.charge_target_ids as string[];
  const enemies = getEnemyUnits(snapshot, player);
  const friendly = getUnitsForPlayer(snapshot, player);
  if (isEmpty(enemies) || isEmpty(friendly)) return plan;

  // Step 1: dangerous enemy shooters
  const dangerous: Dict[] = [];
  for (const eid of Object.keys(enemies)) {
    const enemy = enemies[eid];
    const rs = estimateUnitRangedStrength(c, enemy);
    if (rs >= PHASE_PLAN_RANGED_STRENGTH_DANGEROUS) dangerous.push({ unit_id: eid, ranged_strength: rs, name: dn(enemy, eid) });
  }
  stableSort(dangerous, (a, b) => (a.ranged_strength as number) > (b.ranged_strength as number));
  for (const ds of dangerous) lockTargets.push(ds.unit_id as string);
  if (dangerous.length > 0) {
    c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] Identified %d dangerous enemy shooters:', [dangerous.length]));
    for (const ds of dangerous) c.log(gdFormat('  %s (ranged output: %.1f)', [ds.name, ds.ranged_strength]));
  }

  // Step 2: charge intents
  const dctx = aiDamageCtx(c);
  const erPx = engagementRangePx(c);
  for (const uid of Object.keys(friendly)) {
    const unit = friendly[uid];
    if (!unitHasMeleeWeapons(unit)) continue;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const st = get(unit, 'state', {});
    if (get(st, 'is_engaged', false)) continue;
    const unitName = dn(unit, uid);
    const moveInches = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
    const totalReachPx = (moveInches + 12.0) * PIXELS_PER_INCH;
    let bestTarget = '';
    let bestScore = 0.0;
    let bestDist = Infinity;
    let bestName = '';
    for (const eid of Object.keys(enemies)) {
      const enemy = enemies[eid];
      const ec = getUnitCentroid(enemy);
      if (ec === null) continue;
      const distPx = dist(centroid, ec);
      const distIn = distPx / PIXELS_PER_INCH;
      if (distPx > totalReachPx + erPx) continue;
      const meleeDmg = estimateMeleeDamage(dctx, unit, enemy, snapshot);
      let score = meleeDmg * 2.0;
      if (lockTargets.includes(eid)) {
        score += getParam(c.mem, 'PHASE_PLAN_LOCK_SHOOTER_BONUS');
        score += estimateUnitRangedStrength(c, enemy) * 0.3;
      }
      const objectives = getObjectives(snapshot);
      let onObj = false;
      for (const op of objectives) {
        if (unitHasModelInControlRange(c, enemy, op)) {
          onObj = true;
          break;
        }
      }
      if (getParam(c.mem, 'FIX_OBJ_AREA_ON_OBJ') >= 0.5) {
        const oao = unitOnAnyObjective(c, enemy, snapshot, objectives);
        if (oao !== onObj) c.log(gdFormat('AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] %s phase_plan_target_on_objective old=%s new=%s', [dn(enemy, str(eid)), str(onObj), str(oao)]));
        onObj = oao;
      }
      if (onObj) score *= 1.3;
      const postMove = Math.max(0.0, distIn - moveInches);
      if (postMove > 9.0) score *= 0.5;
      else if (postMove <= 6.0) score *= 1.2;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = eid;
        bestDist = distIn;
        bestName = dn(enemy, eid);
      }
    }
    if (bestScore >= getParam(c.mem, 'PHASE_PLAN_CHARGE_INTENT_THRESHOLD') && bestTarget !== '') {
      chargeIntent[uid] = { target_id: bestTarget, target_name: bestName, score: bestScore, distance_inches: bestDist };
      if (!chargeTargetIds.includes(bestTarget)) chargeTargetIds.push(bestTarget);
      c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] %s intends to charge %s (score: %.1f, dist: %.1f")', [unitName, bestName, bestScore, bestDist]));
    }
  }

  // Step 3: shooting lanes
  for (const uid of Object.keys(friendly)) {
    const unit = friendly[uid];
    if (!unitHasRangedWeapons(unit)) continue;
    if (has(chargeIntent, uid)) continue;
    const centroid = getUnitCentroid(unit);
    if (centroid === null) continue;
    const maxRange = getMaxWeaponRange(unit);
    if (maxRange <= 0.0) continue;
    const lanes: Dict[] = [];
    for (const eid of Object.keys(enemies)) {
      const ec = getUnitCentroid(enemies[eid]);
      if (ec === null) continue;
      const d = dist(centroid, ec) / PIXELS_PER_INCH;
      if (d <= maxRange) lanes.push({ target_id: eid, range_inches: d });
    }
    if (lanes.length > 0) lanesOut[uid] = lanes;
  }
  c.log(gdFormat('AIDecisionMaker: [PHASE-PLAN] Summary: %d charge intents, %d lock targets, %d units with shooting lanes', [Object.keys(chargeIntent).length, lockTargets.length, Object.keys(lanesOut).length]));
  return plan;
}

/** _get_phase_plan(player = 0): the acting player's plan when player <= 0. */
export function getPhasePlan(c: AiContext, player = 0): Dict {
  const p = player > 0 ? player : c.mem.caches.currentPlayer;
  return c.mem.caches.phasePlan.get(p) ?? {};
}

/** _is_charge_target */
export function isChargeTarget(c: AiContext, targetId: string, player = 0): boolean {
  const p = player > 0 ? player : c.mem.caches.currentPlayer;
  if (!(c.mem.caches.phasePlanBuilt.get(p) ?? false)) return false;
  return (get(c.mem.caches.phasePlan.get(p) ?? {}, 'charge_target_ids', []) as unknown[]).includes(targetId);
}

/** _get_charge_intent */
export function getChargeIntent(c: AiContext, unitId: string, player = 0): Dict {
  const p = player > 0 ? player : c.mem.caches.currentPlayer;
  if (!(c.mem.caches.phasePlanBuilt.get(p) ?? false)) return {};
  return get(get(c.mem.caches.phasePlan.get(p) ?? {}, 'charge_intent', {}), unitId, {}) as Dict;
}

/** _record_movement_intent */
export function recordMovementIntent(c: AiContext, player: number, unitId: string, intent: Dict): void {
  const m = c.mem.caches.movementIntents;
  if (!m.has(player)) m.set(player, new Map());
  m.get(player)!.set(unitId, intent);
}

/** clear_movement_intent (public; AIPlayer calls it when a staged move fails). */
export function clearMovementIntent(c: AiContext, player: number, unitId: string): void {
  c.mem.caches.movementIntents.get(player)?.delete(unitId);
}

/** _get_movement_intents: unit id -> intent, insertion order. */
export function getMovementIntents(c: AiContext, player: number): Map<string, Dict> {
  return c.mem.caches.movementIntents.get(player) ?? new Map();
}

const capitalize = (s: string): string => gdCapitalize(s);

/** String.capitalize(): snake/camel split into words, each word Capitalized, joined by spaces. */
export function gdCapitalize(s: string): string {
  // Godot 4 String::capitalize: _camelcase_to_underscore() then replace '_' with ' ', trim, title-case each word.
  const aux = stripEdges(camelToUnderscore(s).replace(/_/g, ' '));
  let cap = '';
  const slices = aux.split(' ');
  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i];
    if (sl.length > 0) {
      if (i > 0) cap += ' ';
      cap += sl.charAt(0).toUpperCase() + sl.slice(1);
    }
  }
  return cap;
}

/** String::_camelcase_to_underscore (Godot 4.4 core/string/ustring.cpp; ASCII classes suffice for AI words), lower-cased. */
function camelToUnderscore(s: string): string {
  const up = (ch: string | undefined) => ch !== undefined && ch >= 'A' && ch <= 'Z';
  const low = (ch: string | undefined) => ch !== undefined && ch >= 'a' && ch <= 'z';
  const dig = (ch: string | undefined) => ch !== undefined && ch >= '0' && ch <= '9';
  let out = '';
  let start = 0;
  for (let i = 1; i < s.length; i++) {
    const condA = low(s[i - 1]) && up(s[i]); // aA
    const condB = (up(s[i - 1]) || dig(s[i - 1])) && up(s[i]) && low(s[i + 1]); // AAa, 2Aa
    const condC = dig(s[i - 1]) && low(s[i]) && low(s[i + 1]); // 2aa
    const condD = (up(s[i - 1]) || low(s[i - 1])) && dig(s[i]); // A2, a2
    if (condA || condB || condC || condD) {
      out += s.slice(start, i) + '_';
      start = i;
    }
  }
  out += s.slice(start);
  return out.toLowerCase();
}

/** _finalize_movement_decision */
export function finalizeMovementDecision(c: AiContext, decision: Dict, snapshot: Dict, player: number): void {
  if (isEmpty(decision)) return;
  const dtype = str(get(decision, 'type', ''));
  if (!['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK', 'REMAIN_STATIONARY'].includes(dtype)) return;
  const unitId = str(get(decision, 'actor_unit_id', ''));
  if (unitId === '') return;
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(unit)) return;
  const caches = c.mem.caches;
  const unitName = dn(unit, unitId);
  const unitOc = unitAliveOc(c, unit);
  const centroid = getUnitCentroid(unit);

  let dest: V | null = centroid;
  const dests = get(decision, '_ai_model_destinations', {});
  if (dests !== null && typeof dests === 'object' && !Array.isArray(dests) && !isEmpty(dests)) {
    let sum = vec(0, 0);
    let n = 0;
    for (const mid of Object.keys(dests as Dict)) {
      const d = (dests as Dict)[mid];
      if (Array.isArray(d) && d.length >= 2) {
        sum = add(sum, vec(gdFloat(d[0]), gdFloat(d[1])));
        n += 1;
      }
    }
    if (n > 0) dest = divS(sum, n);
  }

  const assignment = get(decision, '_ai_assignment', {}) as Dict;
  const assignAction = str(get(assignment, 'action', ''));
  const assignObjId = str(get(assignment, 'objective_id', ''));

  const tmp = caches.turnMovementPlan.get(player);
  if (tmp !== undefined && has(get(tmp, 'assignments', {}), unitId)) {
    if (!has(tmp, 'consumed')) tmp.consumed = {};
    (tmp.consumed as Dict)[unitId] = true;
  }

  let objectiveId = '';
  if (assignObjId.startsWith('obj') && ['hold', 'move', 'advance'].includes(assignAction)) {
    objectiveId = assignObjId;
  } else {
    const assocRangePx = dtype === 'REMAIN_STATIONARY' ? OBJECTIVE_CONTROL_RANGE_PX : CHARGE_RANGE_PX;
    const objData = get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];
    const objectives = getObjectives(snapshot);
    let bestObjDist = Infinity;
    for (let i = 0; i < objectives.length; i++) {
      const objPos = objectives[i];
      // GODOT DEFECT AI3-4 (latent): dest can be Vector2.INF when the unit has no positioned model;
      // Godot's distance_to then yields INF. The caller never reaches here without a centroid.
      const dDest = dest === null ? Infinity : dist(dest, objPos);
      if (dDest < bestObjDist) {
        bestObjDist = dDest;
        const dNow = centroid !== null ? dist(centroid, objPos) : dDest;
        const holdingIt = dtype === 'REMAIN_STATIONARY' && unitHasModelInControlRange(c, unit, objPos);
        if (holdingIt || (dtype !== 'REMAIN_STATIONARY' && dDest <= assocRangePx && dDest <= dNow + 1.0)) {
          objectiveId = i < objData.length ? str(get(objData[i], 'id', `obj_${i}`)) : `obj_${i}`;
        } else objectiveId = '';
      }
    }
  }

  recordMovementIntent(c, player, unitId, {
    action: dtype,
    objective_id: objectiveId,
    dest,
    oc: unitOc,
    unit_name: unitName,
    description: get(decision, '_ai_description', ''),
  });

  if (!caches.movementRecordedUnits.has(player)) caches.movementRecordedUnits.set(player, new Map());
  const recorded = caches.movementRecordedUnits.get(player)!;
  if (recorded.has(unitId)) return;
  recorded.set(unitId, true);
  const unitCandidates = caches.lastMovementCandidates.get(unitId) ?? [];
  if (unitCandidates.length <= 1) return;
  let assignPassName = str(get(assignment, 'assign_pass', ''));
  if (assignPassName === '') assignPassName = assignAction === 'screen' ? 'screen' : assignAction === 'hold' ? 'hold' : 'unassigned';
  let chosenIdx = -1;
  if (assignObjId.startsWith('obj') && ['hold', 'move', 'advance'].includes(assignAction)) {
    for (let ci = 0; ci < unitCandidates.length; ci++) {
      if (get(unitCandidates[ci], 'objective_id', '') === assignObjId) {
        chosenIdx = ci;
        break;
      }
    }
  }
  const cards: Dict[] = [];
  let synthetic: Dict = {};
  if (chosenIdx < 0 && !isEmpty(assignment)) {
    let synDesc: string;
    switch (assignAction) {
      case 'attack':
        synDesc = gdFormat('Attack %s (%s)', [get(assignment, 'attack_target_name', '?'), get(assignment, 'reason', '')]);
        break;
      case 'screen':
        synDesc = gdFormat('Screen (%s)', [get(assignment, 'reason', '')]);
        break;
      default:
        synDesc = gdFormat('%s %s (%s)', [capitalize(assignAction), assignObjId, get(assignment, 'reason', '')]);
    }
    const synPos = get(assignment, 'objective_pos', null) as V | null;
    let synTerms: Dict = { ...(get(assignment, 'score_terms', {}) as Dict) };
    if (isEmpty(synTerms)) synTerms = { assignment_override: gdFloat(get(assignment, 'score', 0.0)) };
    synTerms.assigned_by = assignPassName;
    synthetic = {
      description: synDesc,
      score: get(assignment, 'score', 0.0),
      pos: synPos !== null ? [synPos.x, synPos.y] : [],
      score_breakdown: synTerms,
    };
  }
  for (let ci = 0; ci < unitCandidates.length; ci++) {
    const cand = unitCandidates[ci];
    const candVp = gdFloat(get(cand, 'vp_value', 0.0));
    const vpNote = candVp >= 1.0 ? gdFormat(' — worth ~%.0f VP', [candVp]) : '';
    let candDesc = gdFormat('%s %s (%s%s)', [capitalize(str(get(cand, 'action', 'move'))), get(cand, 'objective_id', '?'), get(cand, 'reason', ''), vpNote]);
    if (ci === chosenIdx && !isEmpty(assignment)) {
      candDesc = gdFormat('%s %s (%s%s)', [capitalize(str(get(assignment, 'action', get(cand, 'action', 'move')))), assignObjId, get(assignment, 'reason', get(cand, 'reason', '')), vpNote]);
    }
    let terms: Dict = { ...(get(cand, 'score_terms', {}) as Dict) };
    if (isEmpty(terms)) terms = { objective_priority: gdFloat(get(cand, 'score', 0.0)) };
    terms.expected_vp = candVp;
    terms.distance_inches = gdFloat(get(cand, 'distance', 0.0)) / PIXELS_PER_INCH;
    terms.turns_to_reach = gdFloat(get(cand, 'turns_to_reach', 0.0));
    if (has(cand, 'gap_inches')) terms.gap_inches = gdFloat(cand.gap_inches);
    if (gdFloat(get(cand, 'adv_chance', 0.0)) > 0.0) terms.adv_chance = gdFloat(cand.adv_chance);
    terms.assigned_by = assignPassName;
    const op = get(cand, 'objective_pos', vec(0, 0)) as V | null;
    cards.push({ description: candDesc, score: get(cand, 'score', 0.0), pos: op === null ? [Infinity, Infinity] : [op.x, op.y], score_breakdown: terms });
  }
  if (!isEmpty(synthetic)) {
    cards.unshift(synthetic);
    chosenIdx = 0;
  } else if (chosenIdx < 0) chosenIdx = 0;
  const chosenScore = gdFloat(get(cards[chosenIdx], 'score', 0.0));
  let bestOther = -Infinity;
  for (let ci = 0; ci < cards.length; ci++) if (ci !== chosenIdx) bestOther = maxf(bestOther, gdFloat(get(cards[ci], 'score', 0.0)));
  let why = '';
  if (bestOther > chosenScore + 0.01) {
    switch (assignAction) {
      case 'hold':
        why = str(get(assignment, 'reason', 'holding is worth more than the raw score shows'));
        break;
      case 'attack':
        why = 'melee seeker override — ' + str(get(assignment, 'reason', ''));
        break;
      default:
        why = has(assignment, 'coordination_note') ? str(assignment.coordination_note) : 'higher-scored objectives are already covered by other units this turn';
    }
  }
  const round = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1));
  addDecisionRecord(c.mem, 'movement', unitId, unitName, cards, chosenIdx,
    {
      WEIGHT_UNCONTROLLED_OBJ: getParam(c.mem, 'WEIGHT_UNCONTROLLED_OBJ'),
      WEIGHT_CONTESTED_OBJ: getParam(c.mem, 'WEIGHT_CONTESTED_OBJ'),
      WEIGHT_VP_PER_POINT: getParam(c.mem, 'WEIGHT_VP_PER_POINT'),
    },
    {
      phase: 'movement',
      round,
      unit_pos: centroid !== null ? [centroid.x, centroid.y] : [],
      unit_oc: Math.trunc(gdFloat(get(unitCandidates[0], 'unit_oc', 0))),
      assigned_by: assignPassName,
      assign_action: assignAction,
      override_reason: why,
      earmark: planEarmarkContext(c, unitId, player, snapshot, unitCandidates),
    });
  if (why !== '') addThinkingStep(c.mem, `  ↳ why not the top score: ${why}`);
}
