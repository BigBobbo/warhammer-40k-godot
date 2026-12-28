// Formations decider (AIDecisionMaker.gd:4223-5051): plan declarations first
// (PM-2b), then leader attachments by ability synergy, transport
// embarkations (FORM-2), reserves declarations (FORM-3, with the COORD-6
// board-presence guard), warlord designation, CONFIRM_FORMATIONS.
//
// Codex reach-in: Godot prices a reserves declaration with
// OrkDetachments11e.reserves_points_value (Skyborne Loons: AIRCRAFT are free).
// Here that is the engine's FormationsPhase / DeploymentPhase query
// setupQueries.reservesPointsValue, which runs the `reserves_points_value`
// codex hook — unit points until session U registers the Ork detachment.

import { gdClamp, gdFormat, gdMax, isValidFloat, isValidInt, str } from '@w40k/engine/compat';
import { findSupremeCommanderUnit, setupQueries } from '@w40k/engine/phases/setup';
import { UnitStatus } from '@w40k/engine/state';
import { godotDefect } from '@w40k/engine/engine';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, isEmpty, stableSort, stripEdges, truthy, type Dict } from '../gd.ts';
import { getParam, getParamInt } from '../params.ts';
import { addThinkingStep, recordChoice, tAdd, tMul } from '../records.ts';
import { getDefensiveMultiplier, getLeaderBonuses, getOffensiveMultiplierMelee, getOffensiveMultiplierRanged } from '../eval/abilities.ts';
import { planFormationsAction, planLogOnce, planOwnsReserves, planPlacementFor, planReserveUnits, resolvePlanFor } from '../plans/consume.ts';
import { dn, getObjectives, unitHasMeleeWeapons, unitHasRangedWeapons } from '../util.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);
const unitsOf = (s: Dict): Dict => get(s, 'units', {}) as Dict;
const metaOf = (u: unknown): Dict => get(u, 'meta', {}) as Dict;
const aliveCount = (u: unknown): number => (get(u, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true))).length;

/** _decide_formations */
export function decideFormations(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const attach: Dict[] = [], transport: Dict[] = [], reserves: Dict[] = [], undeclare: Dict[] = [], warlord: Dict[] = [];
  let hasConfirm = false;
  for (const a of available) {
    switch (get(a, 'type', '')) {
      case 'DECLARE_LEADER_ATTACHMENT': attach.push(a); break;
      case 'DECLARE_TRANSPORT_EMBARKATION': transport.push(a); break;
      case 'DECLARE_RESERVES': reserves.push(a); break;
      case 'UNDECLARE_RESERVES': undeclare.push(a); break;
      case 'DESIGNATE_WARLORD': warlord.push(a); break;
      case 'CONFIRM_FORMATIONS': hasConfirm = true; break;
      default: break;
    }
  }
  const plan = resolvePlanFor(c, player, snapshot);
  if (!isEmpty(plan)) {
    const planned = planFormationsAction(c, plan, snapshot, player, attach, transport, reserves);
    if (!isEmpty(planned)) return planned;
  }
  if (attach.length > 0) {
    const best = evaluateBestLeaderAttachment(c, snapshot, attach);
    if (!isEmpty(best)) return best;
  }
  if (transport.length > 0) {
    const embark = evaluateTransportEmbarkation(c, snapshot, transport, player, plan, reserves);
    if (!isEmpty(embark)) return embark;
  }
  if (reserves.length > 0 && !planOwnsReserves(plan)) {
    const r = evaluateReservesDeclarations(c, snapshot, reserves, undeclare, player);
    if (!isEmpty(r)) return r;
  }
  if (warlord.length > 0) {
    const w = chooseWarlord(c, snapshot, warlord, player);
    if (!isEmpty(w)) return w;
  }
  if (hasConfirm) return { type: 'CONFIRM_FORMATIONS', player, _ai_description: 'AI confirms battle formations (all declarations done)' };
  return {};
}

/** _choose_warlord: only when no warlord is designated; attached characters first, then wounds. */
export function chooseWarlord(c: AiContext, snapshot: Dict, actions: readonly Dict[], player: number): Dict {
  const all = unitsOf(snapshot);
  // GODOT DEFECT AI4-SUPREME: Godot's _choose_warlord ignores Supreme Commander ("This model must be your
  // Warlord", FormationsPhase._validate_designate_warlord / CONFIRM_FORMATIONS), so an army with one
  // (Ghazghkull Thraka, Trajann Valoris) whose warlord the AI scored elsewhere — or that came with another
  // warlord already set — can never confirm (R1-7: FORMATIONS-start games loop on CONFIRM_FORMATIONS).
  // Fixed: the AI designates the Supreme Commander whenever it is offered.
  const supreme = godotDefect(c.engine, 'AI4-SUPREME') ? '' : findSupremeCommanderUnit(snapshot as never, player);
  if (supreme !== '' && !truthy(get(metaOf(get(all, supreme, {}) as Dict), 'is_warlord', false))) {
    const a = actions.find((x) => str(get(x, 'unit_id', '')) === supreme);
    if (a !== undefined) {
      const name = dn(get(all, supreme, {}) as Dict, supreme);
      c.log(`AIDecisionMaker: Warlord designation — ${name} (Supreme Commander: must be the Warlord)`);
      return { ...a, _ai_description: `AI designates ${name} as Warlord (Supreme Commander)` };
    }
  }
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    if (gdInt(get(u, 'owner', 0)) === player && truthy(get(metaOf(u), 'is_warlord', false))) return {};
  }
  let best: Dict = {};
  let bestScore = -1.0;
  const scored: Dict[] = [];
  for (const a of actions) {
    const uid = str(get(a, 'unit_id', ''));
    const unit = get(all, uid, {}) as Dict;
    const wounds = gdFloat(get(get(metaOf(unit), 'stats', {}), 'wounds', 4));
    let score = wounds;
    let attachedBonus = 0.0;
    const att = get(unit, 'attachment_data', {});
    if (str(get(att, 'attached_to', '')) !== '') {
      attachedBonus = getParam(c.mem, 'WARLORD_ATTACHED_BONUS');
      score += attachedBonus;
    }
    scored.push({ description: `Warlord: ${dn(unit, uid)}`, score, key: uid, score_breakdown: { wounds, attached_to_bodyguard: attachedBonus } });
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  if (isEmpty(best)) return {};
  const charName = dn(get(all, str(get(best, 'unit_id', '')), {}), 'unknown');
  recordChoice(c.mem, 'warlord', str(get(best, 'unit_id', '')), charName, scored, str(get(best, 'unit_id', '')), { phase: 'formations' });
  best._ai_description = `AI designates ${charName} as Warlord`;
  c.log(gdFormat('AIDecisionMaker: Warlord designation — %s (score=%.1f)', [charName, bestScore]));
  return best;
}

/** _evaluate_best_leader_attachment: score every offered pairing, take the best. */
export function evaluateBestLeaderAttachment(c: AiContext, snapshot: Dict, actions: readonly Dict[]): Dict {
  const all = unitsOf(snapshot);
  let bestScore = -1.0;
  let best: Dict = {};
  const scored: Dict[] = [];
  for (const a of actions) {
    const charId = str(get(a, 'character_id', ''));
    const bgId = str(get(a, 'bodyguard_id', ''));
    const score = scoreLeaderBodyguardPairing(c, charId, bgId, all);
    scored.push({ description: `${dn(get(all, charId, {}), charId)} leads ${dn(get(all, bgId, {}), bgId)}`, score, key: `${charId}|${bgId}`, score_breakdown: { pairing_synergy: score } });
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  if (isEmpty(best)) return {};
  const charName = dn(get(all, str(get(best, 'character_id', '')), {}), 'unknown');
  const bgId = str(get(best, 'bodyguard_id', ''));
  const bgName = dn(get(all, bgId, {}), 'unknown');
  recordChoice(c.mem, 'leader_attachment', str(get(best, 'character_id', '')), charName, scored, `${str(get(best, 'character_id', ''))}|${bgId}`, { phase: 'formations' });
  best._ai_description = gdFormat('AI attaches %s to %s (synergy: %.2f)', [charName, bgName, bestScore]);
  c.log(gdFormat('AIDecisionMaker: Leader attachment - %s -> %s (score=%.2f)', [charName, bgName, bestScore]));
  if (bgId !== '' && !c.mem.caches.bodyguardsWithLeaders.includes(bgId)) c.mem.caches.bodyguardsWithLeaders.push(bgId);
  return best;
}

/** _score_leader_bodyguard_pairing: simulated attachment's ability multipliers, scaled by models and points. */
export function scoreLeaderBodyguardPairing(c: AiContext, charId: string, bgId: string, all: Dict): number {
  const bg = get(all, bgId, {}) as Dict;
  const ch = get(all, charId, {}) as Dict;
  if (isEmpty(bg) || isEmpty(ch)) return 0.0;
  const sim: Dict = { ...bg, attachment_data: { attached_characters: [charId] } };
  const fx = c.abilityEffects;
  const offR = getOffensiveMultiplierRanged(fx, bgId, sim, all as never);
  const offM = getOffensiveMultiplierMelee(fx, bgId, sim, all as never);
  const def = getDefensiveMultiplier(fx, bgId, sim, all as never);
  const b = getLeaderBonuses(fx, bgId, sim, all as never) as unknown as Dict;
  let tactical = 0.0;
  if (truthy(get(b, 'fall_back_and_charge', false))) tactical += 0.15;
  if (truthy(get(b, 'fall_back_and_shoot', false))) tactical += 0.10;
  if (truthy(get(b, 'advance_and_charge', false))) tactical += 0.15;
  if (truthy(get(b, 'advance_and_shoot', false))) tactical += 0.10;
  const models = aliveCount(bg);
  const synergy = (offR + offM + def) / 3.0 + tactical;
  const modelScale = 1.0 + (models - 1) * 0.05;
  const points = gdFloat(get(metaOf(bg), 'points', 100));
  const pointsScale = 1.0 + (points - 50.0) / 400.0;
  const score = synergy * modelScale * pointsScale;
  c.log(gdFormat('AIDecisionMaker: Score %s -> %s: off_r=%.2f off_m=%.2f def=%.2f tac=%.2f models=%d pts=%d => %.2f', [dn(ch, charId), dn(bg, bgId), offR, offM, def, tactical, models, points, score]));
  return score;
}

/** _get_max_weapon_range */
export function getMaxWeaponRange(unit: Dict): number {
  let max = 0.0;
  for (const w of get(metaOf(unit), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const r = str(get(w, 'range', '0'));
    if (isValidFloat(r)) max = gdMax(max, gdFloat(r));
    else if (isValidInt(r)) max = gdMax(max, gdInt(r));
  }
  return max;
}

/** _evaluate_transport_embarkation (FORM-2, PM-F5): one transport's best greedy load, or {}. */
export function evaluateTransportEmbarkation(c: AiContext, snapshot: Dict, actions: readonly Dict[], player: number, plan: Dict = {}, reservesActions: readonly Dict[] = []): Dict {
  const all = unitsOf(snapshot);
  const planReserved = new Set<string>();
  if (!isEmpty(plan)) for (const e of planReserveUnits(c, plan, snapshot, player)) planReserved.add(e.unit);
  const stillUndeclared = new Set(reservesActions.map((a) => str(get(a, 'unit_id', ''))));
  const declaredAboard = new Set<string>();
  for (const a of actions) for (const uid of get(a, 'declared_unit_ids', []) as unknown[]) declaredAboard.add(str(uid));
  const candidates: string[] = [];
  for (const uid of Object.keys(all)) {
    const u = all[uid] as Dict;
    if (get(u, 'owner', 0) !== player) continue;
    if (declaredAboard.has(uid)) continue;
    if (reservesActions.length > 0 && !stillUndeclared.has(uid)) continue;
    if (Object.hasOwn(u, 'transport_data')) continue;
    if (get(u, 'embarked_in', null) !== null) continue;
    const kw = get(metaOf(u), 'keywords', []) as unknown[];
    if (kw.includes('CHARACTER') && !isEmpty(get(get(metaOf(u), 'leader_data', {}), 'can_lead', []))) continue;
    let bodyguard = false;
    for (const ab of get(metaOf(u), 'abilities', []) as unknown[]) {
      const n = isDict(ab) ? str(get(ab, 'name', '')).toLowerCase() : typeof ab === 'string' ? ab.toLowerCase() : '';
      if (n === 'bodyguard') { bodyguard = true; break; }
    }
    if (bodyguard) {
      c.log(`AIDecisionMaker: [FORM-2] Skipping ${uid} for transport — has BODYGUARD ability (needed on board)`);
      continue;
    }
    if (c.mem.caches.bodyguardsWithLeaders.includes(uid)) {
      c.log(`AIDecisionMaker: [FORM-2] Skipping ${uid} for transport — has leader attached (needed on board)`);
      continue;
    }
    if (!isEmpty(plan)) {
      let claim = '';
      if (!isEmpty(planPlacementFor(plan, uid, player, snapshot))) claim = 'places it on the board';
      else if (planReserved.has(uid)) claim = 'holds it in reserves';
      if (claim !== '') {
        planLogOnce(c, `${player}:${uid}:embark_suppressed`, `Player ${player} NOT embarking ${uid} — plan '${str(get(plan, 'name', '?'))}' ${claim}`);
        continue;
      }
    }
    candidates.push(uid);
  }
  if (candidates.length === 0) return {};
  let bestScore = 0.0;
  let best: Dict = {};
  for (const a of actions) {
    const tid = str(get(a, 'transport_id', ''));
    const t = get(all, tid, {}) as Dict;
    if (isEmpty(t) || !Object.hasOwn(t, 'transport_data')) continue;
    const td = get(t, 'transport_data', {});
    const capacity = gdInt(get(td, 'capacity', 0));
    const capKw = get(td, 'capacity_keywords', []) as unknown[];
    const aboard = (get(td, 'embarked_units', []) as unknown[]).slice();
    for (const uid of get(a, 'declared_unit_ids', []) as unknown[]) if (!aboard.includes(uid)) aboard.push(uid);
    let embarkedModels = 0;
    for (const eid of aboard) embarkedModels += aliveCount(get(all, str(eid), {}));
    const remaining = capacity - embarkedModels;
    if (remaining <= 0) continue;
    const scored: { unit_id: string; score: number; model_count: number }[] = [];
    for (const uid of candidates) {
      const u = get(all, uid, {}) as Dict;
      const kw = get(metaOf(u), 'keywords', []) as unknown[];
      if (capKw.length > 0 && !capKw.every((k) => kw.includes(k))) continue;
      const n = aliveCount(u);
      if (n === 0 || n > remaining) continue;
      const score = scoreUnitForEmbarkation(c, u, uid, n);
      if (score > 0.0) scored.push({ unit_id: uid, score, model_count: n });
    }
    if (scored.length === 0) continue;
    stableSort(scored, (x, y) => x.score > y.score);
    const selected: string[] = [];
    let used = 0;
    for (const cand of scored) {
      if (used + cand.model_count <= remaining) {
        selected.push(cand.unit_id);
        used += cand.model_count;
      }
    }
    if (selected.length === 0) continue;
    let total = 0.0;
    for (const cand of scored) if (selected.includes(cand.unit_id)) total += cand.score;
    if (total > bestScore) {
      bestScore = total;
      const names = selected.map((uid) => dn(get(all, uid, {}), uid));
      best = {
        type: 'DECLARE_TRANSPORT_EMBARKATION',
        transport_id: tid,
        unit_ids: selected,
        player,
        _ai_description: gdFormat('AI embarks %s in %s (score: %.2f, %d/%d capacity)', [names.join(', '), dn(t, tid), total, used, capacity]),
      };
    }
  }
  if (!isEmpty(best)) c.log(`AIDecisionMaker: [FORM-2] ${str(get(best, '_ai_description', ''))}`);
  return best;
}

/** _score_unit_for_embarkation */
export function scoreUnitForEmbarkation(c: AiContext, unit: Dict, unitId: string, modelCount: number): number {
  const m = c.mem;
  let score = 0.0;
  const kw = get(metaOf(unit), 'keywords', []) as unknown[];
  const stats = get(metaOf(unit), 'stats', {});
  const t = gdInt(get(stats, 'toughness', 4));
  const sv = gdInt(get(stats, 'save', 4));
  const w = gdInt(get(stats, 'wounds', 1));
  const mv = gdInt(get(stats, 'move', 6));
  const points = gdFloat(get(metaOf(unit), 'points', 100));
  if (t <= 4) score += getParam(m, 'EMBARK_LOW_TOUGHNESS');
  if (sv >= 5) score += getParam(m, 'EMBARK_POOR_SAVE');
  if (w === 1) score += getParam(m, 'EMBARK_SINGLE_WOUND');
  if (modelCount <= 5) score += getParam(m, 'EMBARK_SMALL_UNIT');
  else if (modelCount <= 10) score += getParam(m, 'EMBARK_MEDIUM_UNIT');
  if (unitHasRangedWeapons(unit)) {
    const r = getMaxWeaponRange(unit);
    if (r <= 12.0) score += getParam(m, 'EMBARK_SHORT_RANGE');
    else if (r <= 24.0) score += getParam(m, 'EMBARK_MID_RANGE');
  }
  if (unitHasMeleeWeapons(unit)) score += getParam(m, 'EMBARK_MELEE');
  if (mv <= 5) score += getParam(m, 'EMBARK_VERY_SLOW');
  else if (mv <= 6) score += getParam(m, 'EMBARK_SLOW');
  if (points >= 150) score += getParam(m, 'EMBARK_EXPENSIVE');
  else if (points >= 100) score += getParam(m, 'EMBARK_COSTLY');
  if (kw.includes('INFANTRY')) score += getParam(m, 'EMBARK_INFANTRY');
  const oc = gdInt(get(stats, 'objective_control', get(stats, 'oc', 1)));
  if (oc >= 2) score += getParam(m, 'EMBARK_OC_PER_POINT') * oc;
  c.log(gdFormat('AIDecisionMaker: [FORM-2] Score %s for transport: %.2f (T%d, Sv%d+, W%d, M%d", %d models, %dpts)', [dn(unit, unitId), score, t, sv, w, mv, modelCount, points]));
  return score;
}

/** _reserve_riders: the CHARACTERs that go into reserves with the action's unit (not already in reserves). */
export function reserveRiders(action: Dict, all: Dict): string[] {
  const out: string[] = [];
  let ids = get(action, 'attached_character_ids', []) as unknown[];
  if (ids.length === 0) ids = get(get(get(all, str(get(action, 'unit_id', '')), {}), 'attachment_data', {}), 'attached_characters', []) as unknown[];
  for (const cid0 of ids) {
    const cid = str(cid0);
    if (cid === '' || out.includes(cid)) continue;
    const cu = get(all, cid, {}) as Dict;
    if (isEmpty(cu)) continue;
    const st = get(cu, 'status', -1);
    if (typeof st === 'string') {
      if (st === 'IN_RESERVES') continue;
    } else if (gdInt(st) === UnitStatus.IN_RESERVES) continue;
    out.push(cid);
  }
  return out;
}

/** _evaluate_reserves_declarations (FORM-3 + COORD-6): one DECLARE_RESERVES per call, or {}. */
export function evaluateReservesDeclarations(c: AiContext, snapshot: Dict, actions: readonly Dict[], undeclare: readonly Dict[], player: number): Dict {
  const all = unitsOf(snapshot);
  const live = c.gameState.state;
  const rpv = (u: Dict): number => setupQueries.reservesPointsValue(c.engine, live, u);
  let totalPoints = 0, totalUnits = 0;
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    if (get(u, 'owner', 0) === player) {
      totalPoints += gdFloat(get(metaOf(u), 'points', 0));
      totalUnits += 1;
    }
  }
  const maxPoints = gdInt(totalPoints * 0.5);
  const maxUnits = Math.trunc(totalUnits / 2); // the AI's own caution here, not a rule (11e 20.01 caps points only)
  let curPoints = 0, curCount = 0;
  for (const a of undeclare) {
    const u = get(all, str(get(a, 'unit_id', '')), {}) as Dict;
    curPoints += rpv(u);
    curCount += 1;
    for (const cid of reserveRiders(a, all)) {
      curPoints += gdFloat(get(metaOf(get(all, cid, {})), 'points', 0));
      curCount += 1;
    }
  }
  c.log(gdFormat('AIDecisionMaker: [FORM-3] Reserves budget: %d/%d pts used, %d/%d units used (army: %d pts, %d units)', [curPoints, maxPoints, curCount, maxUnits, totalPoints, totalUnits]));
  if (curCount >= maxUnits) {
    c.log('AIDecisionMaker: [FORM-3] At unit limit for reserves — skipping');
    return {};
  }
  const bestPerUnit = new Map<string, Dict>();
  for (const a of actions) {
    const uid = str(get(a, 'unit_id', ''));
    const rt = get(a, 'reserve_type', 'strategic_reserves');
    if (!bestPerUnit.has(uid)) bestPerUnit.set(uid, a);
    else if (rt === 'deep_strike') bestPerUnit.set(uid, a);
  }
  const objectivesOnBoard = getObjectives(snapshot).length;
  const minBoardUnits = objectivesOnBoard + 2;
  const comfortSr = gdInt(totalPoints * 0.25);
  const cands: Dict[] = [];
  const resScored: Dict[] = [];
  for (const [uid, a] of bestPerUnit) {
    const u = get(all, uid, {}) as Dict;
    if (isEmpty(u)) continue;
    const rt = str(get(a, 'reserve_type', 'strategic_reserves'));
    const riders = reserveRiders(a, all);
    let unitPoints = rpv(u);
    for (const cid of riders) unitPoints += gdFloat(get(metaOf(get(all, cid, {})), 'points', 0));
    const slots = 1 + riders.length;
    if (curPoints + unitPoints > maxPoints) continue;
    if (curCount + slots > maxUnits) continue;
    const terms: Dict = {};
    let score = scoreUnitForReserves(c, u, uid, rt, terms);
    let penalty = 0.0;
    const boardAfter = totalUnits - curCount - slots;
    if (boardAfter < minBoardUnits) penalty += (minBoardUnits - boardAfter) * 1.5;
    if (rt === 'strategic_reserves') {
      const srAfter = curPoints + unitPoints;
      if (srAfter > comfortSr) penalty += (srAfter - comfortSr) / 100.0;
    }
    if (penalty > 0.0 && score > 0.0) {
      c.log(gdFormat('AIDecisionMaker: [FORM-3/COORD-6] %s: board-presence penalty -%.1f (board units after: %d/%d min, SR pts: %d, comfort: %d)', [
        dn(u, uid), penalty, boardAfter, minBoardUnits, rt === 'strategic_reserves' ? curPoints + unitPoints : curPoints, comfortSr]));
      score -= penalty;
    }
    resScored.push({
      description: `${dn(u, uid)} -> ${rt === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves'}`,
      score, key: uid,
      score_breakdown: { ...terms, ...Object.fromEntries(Object.entries({ board_presence_penalty: -penalty, points: unitPoints }).filter(([k]) => !Object.hasOwn(terms, k))) },
    });
    if (score > 0.0) cands.push({ action: a, score, unit_id: uid, reserve_type: rt, points: unitPoints });
  }
  if (cands.length === 0) {
    c.log('AIDecisionMaker: [FORM-3] No suitable reserves candidates found');
    return {};
  }
  stableSort(cands, (x, y) => (x.score as number) > (y.score as number));
  const best = cands[0];
  if ((best.score as number) < 2.0) {
    c.log(gdFormat('AIDecisionMaker: [FORM-3] Best candidate score %.1f below threshold — deploying all on table', [best.score]));
    if (curCount > 0) addThinkingStep(c.mem, `Reserves capped at ${curCount} unit(s) / ${gdFormat('%d', [curPoints])} pts — keeping the rest on the board to cover ${objectivesOnBoard} objectives`);
    return {};
  }
  const action = best.action as Dict;
  const name = dn(get(all, str(best.unit_id), {}), 'unknown');
  recordChoice(c.mem, 'reserves', str(best.unit_id), name, resScored, str(best.unit_id), {
    phase: 'formations', reserve_type: str(best.reserve_type), reserved_points_before: curPoints, cap_points: maxPoints,
  });
  action._ai_description = gdFormat('AI declares %s in %s (score: %.1f, %dpts)', [name, best.reserve_type === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves', best.score, best.points]);
  c.log(`AIDecisionMaker: [FORM-3] ${str(action._ai_description)}`);
  return action;
}

/** _score_unit_for_reserves */
export function scoreUnitForReserves(c: AiContext, unit: Dict, unitId: string, reserveType: string, terms: Dict = {}): number {
  const m = c.mem;
  let score = 0.0;
  const kw = get(metaOf(unit), 'keywords', []) as unknown[];
  const points = gdFloat(get(metaOf(unit), 'points', 0));
  const hasRanged = unitHasRangedWeapons(unit);
  const hasMelee = unitHasMeleeWeapons(unit);
  const maxRange = getMaxWeaponRange(unit);
  if (kw.includes('CHARACTER') && !isEmpty(get(get(metaOf(unit), 'leader_data', {}), 'can_lead', []))) {
    c.log(`AIDecisionMaker: [FORM-3] Skip ${dn(unit, unitId)} — CHARACTER with leader data (should attach)`);
    return 0.0;
  }
  if (kw.includes('FORTIFICATION')) return 0.0;
  if (get(unit, 'embarked_in', null) !== null) return 0.0;
  let hasDs = false;
  for (const ab of get(metaOf(unit), 'abilities', []) as unknown[]) {
    if ((isDict(ab) && get(ab, 'name', '') === 'Deep Strike') || ab === 'Deep Strike') {
      hasDs = true;
      break;
    }
  }
  if (reserveType === 'deep_strike' && hasDs) {
    if (hasMelee && !hasRanged) score += tAdd(terms, 'res_deep_strike_fit', getParam(m, 'RESERVES_DS_PURE_MELEE'));
    else if (hasMelee) score += tAdd(terms, 'res_deep_strike_fit', getParam(m, 'RESERVES_DS_MIXED_MELEE'));
    else if (hasRanged && maxRange <= 18) score += tAdd(terms, 'res_deep_strike_fit', getParam(m, 'RESERVES_DS_SHORT_RANGE'));
    else if (hasRanged && maxRange <= 24) score += tAdd(terms, 'res_deep_strike_fit', getParam(m, 'RESERVES_DS_MID_RANGE'));
    else score += tAdd(terms, 'res_deep_strike_fit', getParam(m, 'RESERVES_DS_LONG_RANGE'));
    score += tAdd(terms, 'res_points', gdClamp(points / getParam(m, 'RESERVES_DS_POINTS_DIVISOR'), 0.0, getParam(m, 'RESERVES_DS_POINTS_CAP')));
  } else if (reserveType === 'strategic_reserves') {
    if (hasMelee && !hasRanged) score += tAdd(terms, 'res_flank_fit', getParam(m, 'RESERVES_SR_PURE_MELEE'));
    else if (hasMelee) score += tAdd(terms, 'res_flank_fit', getParam(m, 'RESERVES_SR_MIXED_MELEE'));
    else if (hasRanged && maxRange <= 18) score += tAdd(terms, 'res_flank_fit', getParam(m, 'RESERVES_SR_SHORT_RANGE'));
    else score += tAdd(terms, 'res_flank_fit', getParam(m, 'RESERVES_SR_RANGED'));
    let movement = 0;
    for (const md of get(unit, 'models', []) as Dict[]) {
      let ms = get(get(md, 'stats', {}), 'M', '6');
      if (typeof ms === 'string') {
        ms = stripEdges(ms.replaceAll('"', ''));
        if (isValidInt(ms as string)) movement = gdMax(movement, gdInt(ms));
        else if (isValidFloat(ms as string)) movement = gdMax(movement, gdInt(gdFloat(ms)));
      } else if (typeof ms === 'number') movement = gdMax(movement, gdInt(ms));
    }
    if (movement >= 12) score += tAdd(terms, 'res_speed', getParam(m, 'RESERVES_SR_MOVE_12'));
    else if (movement >= 10) score += tAdd(terms, 'res_speed', getParam(m, 'RESERVES_SR_MOVE_10'));
    else if (movement >= 8) score += tAdd(terms, 'res_speed', getParam(m, 'RESERVES_SR_MOVE_8'));
    if (hasMelee) score += tAdd(terms, 'res_points', gdClamp(points / getParam(m, 'RESERVES_SR_POINTS_DIVISOR'), 0.0, getParam(m, 'RESERVES_SR_POINTS_CAP')));
  }
  if (kw.includes('VEHICLE') || kw.includes('MONSTER')) {
    if (!hasMelee || hasRanged) score = tMul(terms, 'res_vehicle_monster', score, getParam(m, 'RESERVES_VEHICLE_RANGED_PENALTY'));
    else score = tMul(terms, 'res_vehicle_monster', score, getParam(m, 'RESERVES_VEHICLE_MELEE_PENALTY'));
  }
  if (hasRanged && !hasMelee && maxRange >= 36) score = tMul(terms, 'res_long_range', score, getParam(m, 'RESERVES_LONG_RANGE_PENALTY'));
  if (points <= getParamInt(m, 'SCREEN_CHEAP_UNIT_POINTS') && !hasDs) score = tMul(terms, 'res_cheap_screen', score, getParam(m, 'RESERVES_CHEAP_SCREEN_PENALTY'));
  c.log(gdFormat('AIDecisionMaker: [FORM-3] Score %s (%s): %.1f (melee=%s, ranged=%s, range=%.0f", pts=%d)', [dn(unit, unitId), reserveType === 'deep_strike' ? 'DS' : 'SR', score, hasMelee, hasRanged, maxRange, points]));
  return score;
}
