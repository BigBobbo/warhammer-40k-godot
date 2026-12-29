// The Shooting-phase decider: AIDecisionMaker._decide_shooting (:16443-16915)
// with its record / order helpers (_emit_shooting_records :16917,
// _build_shoot_order :17051), in Godot's step order:
//   0    COMPLETE_SHOOTING_FOR_UNIT (safety net)
//   0.4  DECLINE_SWIFT_AS_THE_EAGLE (no executor for the move yet: decline)
//   0.5a USE_THROAT_SLITTAS
//   1-4  APPLY_SAVES / CONTINUE_SEQUENCE / RESOLVE_SHOOTING / CONFIRM_TARGETS
//   4.5  GRENADE (once per phase)      4.6 proactive faction stratagems
//   4.7-4.10 secondary / burn / ritual / terraform actions
//   5    SHOOT with the focus-fire plan (built once per phase), else the greedy
//        fallback; AIR-2 sanitiser; F002 hold fire to stay Hidden; records
//        END_SHOOTING when nothing is left.

import { gdFormat, str } from '@w40k/engine/compat';
import { Phase } from '@w40k/engine/state';
import type { PhaseFailure, PhasePlugin } from '../driver/interfaces.ts';
import type { AiContext } from '../context.ts';
import { getParam } from '../params.ts';
import { addDecisionRecord, addThinkingStep } from '../records.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { dn } from '../util.ts';
import { takeRolloutOverride } from '../rollout.ts';
import { estimateWeaponDamage, getClosestModelDistanceInches, withCoverMemo } from '../eval/damage.ts';
import {
  buildFocusFirePlan,
  buildUnitAssignmentsFallback,
  calculateKillThreshold,
  canShooterSeeTarget,
  damageCtx,
  generateWeaponId,
  getShootableEnemyUnits,
  hiddenForfeitCost,
  isWeaponDictPistol,
  rangedWeaponsOf,
  sanitizeShootAssignments,
  unitInEngagement,
} from '../eval/shooting.ts';
import { evaluateGrenadeUsage, evaluateProactiveFactionStratagems } from '../eval/stratagems.ts';
import { evaluateBurnObjectiveActions, evaluateMissionActions, evaluateRitualActions, evaluateSecondaryActions, evaluateTerraformActions } from './shooting-actions.ts';

/** Available actions grouped by type, in first-seen order (Godot's action_types dict). */
export function groupActionTypes(available: readonly Dict[]): Map<string, Dict[]> {
  const out = new Map<string, Dict[]>();
  for (const a of available) {
    const t = str(get(a, 'type', ''));
    if (!out.has(t)) out.set(t, []);
    out.get(t)!.push(a);
  }
  return out;
}

const roundOf = (snapshot: Dict): number => gdInt(get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)));
const actorOf = (a: Dict): string => str(get(a, 'actor_unit_id', get(a, 'unit_id', '')));

/** _decide_shooting(snapshot, available_actions, player) */
export function decideShooting(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  // One decision: cover answers are shared across its damage estimates (eval/damage.ts withCoverMemo).
  return withCoverMemo(() => decideShootingImpl(c, snapshot, available, player));
}

function decideShootingImpl(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const m = c.mem;
  const caches = m.caches;
  const at = groupActionTypes(available);
  const units = get(snapshot, 'units', {}) as Dict;

  if (at.has('COMPLETE_SHOOTING_FOR_UNIT')) {
    const a = at.get('COMPLETE_SHOOTING_FOR_UNIT')![0];
    return { type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: get(a, 'actor_unit_id', ''), _ai_description: 'Complete shooting for unit' };
  }

  if (at.has('DECLINE_SWIFT_AS_THE_EAGLE')) {
    const sw = at.get('DECLINE_SWIFT_AS_THE_EAGLE')![0];
    const swId = str(get(sw, 'actor_unit_id', ''));
    const swUnit = get(units, swId, {}) as Dict;
    const swOwner = gdInt(get(sw, 'player', get(swUnit, 'owner', player)));
    addThinkingStep(m, `${dn(swUnit, swId)}: declining the post-shooting reactive move — the engine grants no movement for it yet, saving 1 CP`);
    return {
      type: 'DECLINE_SWIFT_AS_THE_EAGLE',
      actor_unit_id: swId,
      _ai_player_override: swOwner,
      _ai_description: `Decline reactive move for ${dn(swUnit, swId)} (1 CP saved)`,
    };
  }

  if (at.has('USE_THROAT_SLITTAS')) {
    const a = at.get('USE_THROAT_SLITTAS')![0];
    return { type: 'USE_THROAT_SLITTAS', actor_unit_id: get(a, 'actor_unit_id', ''), _ai_description: 'Activate Throat Slittas — mortal wounds' };
  }

  if (at.has('APPLY_SAVES')) return { type: 'APPLY_SAVES', payload: { save_results_list: [] }, _ai_description: 'Applying saves' };
  if (at.has('CONTINUE_SEQUENCE')) return { type: 'CONTINUE_SEQUENCE', _ai_description: 'Continue weapon sequence' };
  if (at.has('RESOLVE_SHOOTING')) {
    const rs = at.get('RESOLVE_SHOOTING')![0];
    return { type: 'RESOLVE_SHOOTING', actor_unit_id: get(rs, 'actor_unit_id', ''), _ai_description: 'Resolve shooting' };
  }
  if (at.has('CONFIRM_TARGETS')) return { type: 'CONFIRM_TARGETS', _ai_description: 'Confirm targets' };

  if (at.has('SELECT_SHOOTER') && !caches.grenadeEvaluated) {
    caches.grenadeEvaluated = true;
    const g = evaluateGrenadeUsage(c, snapshot, player);
    if (truthy(get(g, 'should_use', false))) {
      c.log(`AIDecisionMaker: Using GRENADE stratagem — ${str(get(g, 'description', ''))}`);
      return {
        type: 'USE_GRENADE_STRATAGEM',
        grenade_unit_id: g.grenade_unit_id,
        target_unit_id: g.target_unit_id,
        player,
        _ai_description: g.description,
      };
    }
  }

  if (at.has('SELECT_SHOOTER')) {
    const strat = evaluateProactiveFactionStratagems(c, snapshot, player, 'shooting');
    if (!isEmpty(strat)) return strat;
  }

  const sideActions: [string, (c: AiContext, s: Dict, at: Map<string, Dict[]>, p: number) => Dict, (best: Dict) => void][] = [
    ['PERFORM_SECONDARY_ACTION', evaluateSecondaryActions, (best) => {
      const name = dn(get(units, str(get(best, 'actor_unit_id', '')), {}), get(best, 'actor_unit_id', ''));
      const desc = str(get(get(best, 'payload', {}), 'action_name', ''));
      c.log(`AIDecisionMaker: ${name} performs action '${desc}' instead of shooting`);
      addThinkingStep(m, `${name} performs ${desc} (secondary mission action)`);
      best._ai_description = `${name} performs ${desc}`;
    }],
    ['START_ACTION', evaluateMissionActions, (best) => {
      const name = dn(get(units, str(get(best, 'actor_unit_id', '')), {}), get(best, 'actor_unit_id', ''));
      const desc = str(get(get(best, 'payload', {}), 'action_name', ''));
      c.log(`AIDecisionMaker: ${name} starts the mission action '${desc}' instead of shooting`);
      addThinkingStep(m, `${name} starts ${desc} (primary mission action)`);
      best._ai_description = `${name} starts ${desc}`;
    }],
    ['BURN_OBJECTIVE', evaluateBurnObjectiveActions, (best) => {
      const name = dn(get(units, str(get(best, 'actor_unit_id', '')), {}), get(best, 'actor_unit_id', ''));
      const obj = str(get(best, 'objective_id', ''));
      c.log(`AIDecisionMaker: ${name} burns objective ${obj} instead of shooting`);
      addThinkingStep(m, `${name} burns ${obj} (Scorched Earth)`);
      best._ai_description = `${name} burns ${obj}`;
    }],
    ['PERFORM_RITUAL_ACTION', evaluateRitualActions, (best) => {
      const name = dn(get(units, str(get(best, 'actor_unit_id', '')), {}), get(best, 'actor_unit_id', ''));
      const obj = str(get(best, 'objective_id', ''));
      c.log(`AIDecisionMaker: ${name} performs ritual at ${obj} instead of shooting`);
      addThinkingStep(m, `${name} performs ritual at ${obj} (The Ritual)`);
      best._ai_description = `${name} performs ritual at ${obj}`;
    }],
    ['PERFORM_TERRAFORM_ACTION', evaluateTerraformActions, (best) => {
      const name = dn(get(units, str(get(best, 'actor_unit_id', '')), {}), get(best, 'actor_unit_id', ''));
      const obj = str(get(best, 'objective_id', ''));
      const verb = truthy(get(best, 'is_flip', false)) ? 'flips' : 'terraforms';
      c.log(`AIDecisionMaker: ${name} ${verb} ${obj} instead of shooting`);
      addThinkingStep(m, `${name} ${verb} ${obj} (Terraform)`);
      best._ai_description = `${name} ${verb} ${obj}`;
    }],
  ];
  for (const [type, evaluate, annotate] of sideActions) {
    if (!at.has(type)) continue;
    const best = evaluate(c, snapshot, at, player);
    if (!isEmpty(best)) {
      annotate(best);
      return best;
    }
  }

  if (at.has('SELECT_SHOOTER')) return shoot(c, snapshot, at.get('SELECT_SHOOTER')!, player);

  caches.focusFirePlanBuilt = false;
  caches.focusFirePlan.clear();
  return { type: 'END_SHOOTING', _ai_description: 'End Shooting Phase' };
}

/** Step 5: the SHOOT action (plan / fallback / sanitiser / hold fire). */
function shoot(c: AiContext, snapshot: Dict, shooters: readonly Dict[], player: number): Dict {
  const m = c.mem;
  const caches = m.caches;
  const units = get(snapshot, 'units', {}) as Dict;
  const plan = caches.focusFirePlan as Map<string, Dict[]>;

  if (!caches.focusFirePlanBuilt) {
    const ids: string[] = [];
    for (const sa of shooters) {
      const sid = actorOf(sa);
      if (sid !== '') ids.push(sid);
    }
    const built = buildFocusFirePlan(c, snapshot, ids, player);
    plan.clear();
    for (const [k, v] of built) plan.set(k, v);
    caches.focusFirePlanBuilt = true;
    c.log(gdFormat('AIDecisionMaker: Built focus fire plan for %d units, %d target assignments', [ids.length, plan.size]));
    const summary = new Map<string, number>();
    for (const [uid, asg] of plan) {
      const name = dn(get(units, uid, {}), uid);
      const targets = new Map<string, number>();
      for (const a of asg) {
        const tid = str(get(a, 'target_unit_id', ''));
        targets.set(tid, (targets.get(tid) ?? 0) + 1);
      }
      for (const [tid, n] of targets) {
        const tname = dn(get(units, tid, {}), tid);
        c.log(gdFormat('  Focus fire: %s -> %s (%d weapon(s))', [name, tname, n]));
        summary.set(tname, (summary.get(tname) ?? 0) + 1);
      }
    }
    if (!caches.focusFirePlanLogged) {
      caches.focusFirePlanLogged = true;
      if (summary.size > 0) {
        const parts = [...summary].map(([tname, n]) => gdFormat('%s (%d shooter(s))', [tname, n]));
        addThinkingStep(m, gdFormat('Focus fire plan: %d shooters coordinating — priority targets: %s', [ids.length, parts.join(', ')]));
      } else {
        addThinkingStep(m, gdFormat('Shooting plan: %d units with ranged weapons, evaluating targets', [ids.length]));
      }
    }
  }

  // ROLLOUT: a forced target for one shooter (counterfactual rollouts only).
  const roRound = roundOf(snapshot);
  for (const sa of shooters) {
    const sid = actorOf(sa);
    const ov = takeRolloutOverride(c, 'shoot', player, sid, roRound);
    if (isEmpty(ov)) continue;
    const tid = str(get(ov, 'target', ''));
    const shooter = get(units, sid, {}) as Dict;
    const target = get(units, tid, {}) as Dict;
    const weapons = rangedWeaponsOf(shooter);
    let assign: Dict[] = [];
    if (!isEmpty(target) && weapons.length > 0) {
      assign = sanitizeShootAssignments(c, sid, buildUnitAssignmentsFallback(c, shooter, weapons, { [tid]: target }, snapshot, sid), snapshot);
    }
    if (assign.length === 0) {
      ov.noop = true;
      c.log(`AIDecisionMaker: [ROLLOUT] shoot override ${sid} -> ${tid} has no valid weapon assignment — AI choice kept`);
    } else plan.set(sid, assign);
  }

  let selected = '';
  for (const sa of shooters) {
    const sid = actorOf(sa);
    if (sid === '') continue;
    if (plan.has(sid)) {
      selected = sid;
      break;
    }
  }
  if (selected === '') {
    for (const sa of shooters) {
      const sid = actorOf(sa);
      if (sid === '') continue;
      selected = sid;
      break;
    }
  }

  m.persist.lastUnitOrder = buildShootOrder(c, snapshot, shooters, selected);
  if (m.persist.suggestFocusUnitId !== '' && selected !== '') {
    for (const sa of shooters) {
      if (actorOf(sa) === m.persist.suggestFocusUnitId) {
        selected = m.persist.suggestFocusUnitId;
        c.log(`AIDecisionMaker: [UNIT-ORDER] suggestion focused on shooter ${selected}`);
        break;
      }
    }
  }

  if (selected === '') {
    caches.focusFirePlanBuilt = false;
    plan.clear();
    return { type: 'END_SHOOTING', _ai_description: 'End Shooting Phase' };
  }

  const unit = get(units, selected, {}) as Dict;
  const unitName = dn(unit, selected);
  let ranged = rangedWeaponsOf(unit);
  const engaged = unitInEngagement(unit);
  if (engaged) {
    let mv = false;
    for (const kw of get(get(unit, 'meta', {}), 'keywords', []) as unknown[]) {
      const k = str(kw).toUpperCase();
      if (k === 'MONSTER' || k === 'VEHICLE') {
        mv = true;
        break;
      }
    }
    if (!mv) {
      const pistols = ranged.filter((w) => isWeaponDictPistol(w));
      c.log(gdFormat('AIDecisionMaker: T7-48 %s in engagement range — filtered to %d pistol weapon(s) from %d ranged', [unitName, pistols.length, ranged.length]));
      ranged = pistols;
    }
  }
  if (ranged.length === 0) {
    plan.delete(selected);
    return { type: 'SKIP_UNIT', actor_unit_id: selected, _ai_description: `Skipped ${unitName} — no ranged weapons` };
  }

  const enemies = getShootableEnemyUnits(snapshot, player);
  if (isEmpty(enemies)) {
    caches.focusFirePlanBuilt = false;
    plan.clear();
    return { type: 'END_SHOOTING', _ai_description: 'End Shooting Phase (no targets)' };
  }

  let fallbackEnemies: Dict = enemies;
  if (engaged) {
    fallbackEnemies = {};
    for (const eid of Object.keys(enemies)) {
      if (getClosestModelDistanceInches(unit, enemies[eid] as Dict) <= 1.0) fallbackEnemies[eid] = enemies[eid];
    }
    if (isEmpty(fallbackEnemies)) {
      c.log(`AIDecisionMaker: T7-48 ${unitName} in engagement but no enemies within engagement range — skipping`);
      plan.delete(selected);
      return { type: 'SKIP_UNIT', actor_unit_id: selected, _ai_description: `Skipped ${unitName} — in engagement, no enemies in engagement range` };
    }
  }

  let assignments: Dict[];
  if (plan.has(selected)) {
    assignments = plan.get(selected)!;
    plan.delete(selected);
    const valid: Dict[] = [];
    for (const a of assignments) {
      const tid = str(get(a, 'target_unit_id', ''));
      if (!Object.hasOwn(enemies, tid)) {
        c.log(`AIDecisionMaker: Dropping assignment for destroyed target ${tid}`);
        continue;
      }
      const wid = str(get(a, 'weapon_id', ''));
      if (!canShooterSeeTarget(c, selected, tid, wid, snapshot)) {
        c.log(`AIDecisionMaker: Dropping assignment ${unitName} -> ${dn(enemies[tid], tid)} (no LoS)`);
        continue;
      }
      valid.push(a);
    }
    assignments = valid;
    if (assignments.length === 0 && !isEmpty(fallbackEnemies)) {
      assignments = buildUnitAssignmentsFallback(c, unit, ranged, fallbackEnemies, snapshot, selected);
      c.log(gdFormat('AIDecisionMaker: Plan targets destroyed, using fallback for %s (%d assignments)', [unitName, assignments.length]));
    } else {
      c.log(gdFormat('AIDecisionMaker: Using focus fire plan for %s (%d assignments)', [unitName, assignments.length]));
    }
  } else {
    assignments = buildUnitAssignmentsFallback(c, unit, ranged, fallbackEnemies, snapshot, selected);
    c.log(gdFormat('AIDecisionMaker: Using fallback scoring for %s (%d assignments)', [unitName, assignments.length]));
  }

  let sanitized = sanitizeShootAssignments(c, selected, assignments, snapshot);
  if (sanitized.length === 0 && assignments.length > 0 && !isEmpty(fallbackEnemies)) {
    sanitized = sanitizeShootAssignments(c, selected, buildUnitAssignmentsFallback(c, unit, ranged, fallbackEnemies, snapshot, selected), snapshot);
    c.log(gdFormat('AIDecisionMaker: [AIR-2] %s: planned assignments were all invalid — fallback gives %d', [unitName, sanitized.length]));
  }
  assignments = sanitized;
  if (assignments.length === 0) {
    return { type: 'SKIP_UNIT', actor_unit_id: selected, _ai_description: `Skipped ${unitName} — no valid targets in range` };
  }

  const dctx = damageCtx(c);
  const targetDamage = new Map<string, number>();
  const targetHp = new Map<string, number>();
  const targetNames = new Map<string, string>();
  for (const a of assignments) {
    const tid = str(get(a, 'target_unit_id', ''));
    const target = get(units, tid, {}) as Dict;
    targetNames.set(tid, dn(target, tid));
    if (!targetDamage.has(tid)) {
      targetDamage.set(tid, 0.0);
      targetHp.set(tid, calculateKillThreshold(target));
    }
    const wid = str(get(a, 'weapon_id', ''));
    for (const w of ranged) {
      if (generateWeaponId(str(get(w, 'name', '')), str(get(w, 'type', ''))) === wid) {
        targetDamage.set(tid, targetDamage.get(tid)! + estimateWeaponDamage(dctx, w, target, snapshot, unit));
        break;
      }
    }
  }
  const parts: string[] = [];
  for (const [tid, dmg] of targetDamage) {
    const hp = targetHp.get(tid)!;
    const pct = hp > 0 ? (dmg / hp) * 100.0 : 0.0;
    parts.push(gdFormat('%s — expected %.1f dmg vs %.0f HP (%.0f%% kill)', [targetNames.get(tid) ?? tid, dmg, hp, Math.min(pct, 100.0)]));
  }
  const summary = parts.length > 0 ? parts.join('; ') : 'targets';

  const hiddenCost = hiddenForfeitCost(c, unit, enemies);
  if (hiddenCost > 0.0) {
    let worth = 0.0;
    for (const [tid, dmg] of targetDamage) {
      const hp = targetHp.get(tid) ?? 0.0;
      if (hp > 0.0) worth += Math.min(dmg / hp, 1.0);
    }
    worth *= 10.0;
    addDecisionRecord(m, 'hold_fire', selected, unitName, [
      {
        description: 'Hold fire — stay Hidden',
        score: hiddenCost,
        score_breakdown: { hidden_forfeit_cost: hiddenCost, shoot_worth: worth, net: hiddenCost - worth },
      },
      {
        description: `Shoot (${summary})`,
        score: worth,
        score_breakdown: { shoot_worth: worth, hidden_forfeit_cost: hiddenCost, net: worth - hiddenCost },
      },
    ], worth < hiddenCost ? 0 : 1, { HIDDEN_FORFEIT_COST: hiddenCost }, { phase: 'shooting', round: roundOf(snapshot), targets_considered: targetDamage.size });
    if (worth < hiddenCost) {
      c.log(gdFormat('AIDecisionMaker: [F002-HIDDEN] %s holds fire — shot worth %.1f < %.1f cost of surrendering Hidden (%s)', [unitName, worth, hiddenCost, summary]));
      addThinkingStep(m, `${unitName} stays Hidden: shooting would give up the Hidden rule for this turn and the next, and the only shot on offer is ${summary} — not worth being targetable for two turns.`);
      return {
        type: 'SKIP_UNIT',
        actor_unit_id: selected,
        _ai_description: gdFormat('%s holds fire to stay Hidden (shot worth %.1f < %.1f)', [unitName, worth, hiddenCost]),
      };
    }
  }

  emitShootingRecords(c, selected, unitName, assignments, snapshot, targetDamage, targetHp, targetNames);
  return {
    type: 'SHOOT',
    actor_unit_id: selected,
    payload: { assignments },
    _ai_description: `${unitName} shoots at ${summary}`,
  };
}

/** _emit_shooting_records: one record per weapon that fired (the scorer's captured field), else a per-target summary. */
export function emitShootingRecords(c: AiContext, unitId: string, unitName: string, assignments: readonly Dict[], snapshot: Dict,
  targetDamage: Map<string, number>, targetHp: Map<string, number>, targetNames: Map<string, string>): void {
  const m = c.mem;
  const round = roundOf(snapshot);
  const params: Dict = {
    OVERKILL_TOLERANCE: getParam(m, 'OVERKILL_TOLERANCE'),
    KILL_BONUS_MULTIPLIER: getParam(m, 'KILL_BONUS_MULTIPLIER'),
    MICRO_MODEL_KILL_VALUE: getParam(m, 'MICRO_MODEL_KILL_VALUE'),
    MICRO_MARGINAL_KILL_BONUS: getParam(m, 'MICRO_MARGINAL_KILL_BONUS'),
    MICRO_OVERKILL_DECAY: getParam(m, 'MICRO_OVERKILL_DECAY'),
  };
  const perWeapon = (m.persist.shootingAlternatives.get(unitId) ?? {}) as Dict;
  m.persist.shootingAlternatives.delete(unitId);
  let emitted = 0;
  for (const a of assignments) {
    const wid = str(get(a, 'weapon_id', ''));
    if (!Object.hasOwn(perWeapon, wid)) continue;
    const entry = perWeapon[wid] as Dict;
    const cands = get(entry, 'candidates', []) as Dict[];
    if (cands.length === 0) continue;
    addDecisionRecord(m, 'shooting', unitId, unitName, cands, gdInt(get(entry, 'chosen_index', 0)), params,
      { phase: 'shooting', round, weapon_id: wid, source: str(get(entry, 'source', '')), alternatives_considered: cands.length });
    emitted += 1;
  }
  if (emitted > 0) return;
  const fb: Dict[] = [];
  for (const [tid, dmg] of targetDamage) {
    const hp = targetHp.get(tid) ?? 0.0;
    fb.push({
      description: `Shoot at ${targetNames.get(tid) ?? tid}`,
      score: dmg,
      target_unit_id: tid,
      score_breakdown: { expected_damage: dmg, target_hp: hp, kill_fraction: hp > 0.0 ? dmg / hp : 0.0 },
    });
  }
  if (fb.length === 0) return;
  let best = 0;
  for (let i = 0; i < fb.length; i++) if (gdFloat(fb[i].score) > gdFloat(fb[best].score)) best = i;
  addDecisionRecord(m, 'shooting', unitId, unitName, fb, best, params, { phase: 'shooting', round, source: 'plan_summary', alternatives_considered: fb.length });
}

/** _build_shoot_order (UNIT-ORDER, K card): the selected shooter, then the planned ones, then the rest. */
export function buildShootOrder(c: AiContext, snapshot: Dict, shooters: readonly Dict[], firstUid: string): Dict {
  const units = get(snapshot, 'units', {}) as Dict;
  const plan = c.mem.caches.focusFirePlan as Map<string, Dict[]>;
  const planned: string[] = [];
  const unplanned: string[] = [];
  for (const sa of shooters) {
    const sid = actorOf(sa);
    if (sid === '' || planned.includes(sid) || unplanned.includes(sid) || sid === firstUid) continue;
    if (plan.has(sid)) planned.push(sid);
    else unplanned.push(sid);
  }
  const ids = [...(firstUid !== '' ? [firstUid] : []), ...planned, ...unplanned];
  const entries: Dict[] = [];
  for (const sid of ids) {
    const tnames: string[] = [];
    for (const a of plan.get(sid) ?? []) {
      const tid = str(get(a, 'target_unit_id', ''));
      const tn = dn(get(units, tid, {}), tid);
      if (!tnames.includes(tn)) tnames.push(tn);
    }
    entries.push({ unit_id: sid, name: dn(get(units, sid, {}), sid), action: 'shoot', target: tnames.join(', '), tag: plan.has(sid) ? '' : 'no target planned' });
  }
  let reason: string;
  if (entries.length === 1) reason = 'it is the only unit left to shoot';
  else if (plan.has(firstUid)) reason = 'the focus-fire plan picks every shooter\'s target up front, so the firing order only follows the army list — this is the first planned shooter';
  else reason = 'no unit has a planned target, so the AI takes the first unit in the army list';
  return { order: entries, first_reason: reason, focused: false, first_label: 'Shooting first', verb: 'shoot with' };
}

/**
 * AIPlayer._execute_next_action failure branch for SHOOT (AIPlayer.gd:2596-2619):
 * skip the unit so the same activation is not retried, naming the engine's
 * (deduplicated) errors in the description.
 */
export const shootFailed: PhaseFailure = (drv, player, decision, result) => {
  const uid = str(get(decision, 'actor_unit_id', ''));
  if (uid === '') return;
  const name = str(get(get(get(get(drv.state, 'units', {}), uid, {}), 'meta', {}), 'name', uid));
  drv.c.log(`AIPlayer: Shooting failed for ${uid}, sending SKIP_UNIT`);
  let reason: string;
  const errs = result.errors;
  if (Array.isArray(errs) && errs.length > 0) {
    const unique: string[] = [];
    for (const e of errs) if (!unique.includes(e)) unique.push(e);
    reason = unique.join('; ');
  } else reason = str(result.error ?? (Array.isArray(errs) ? '[]' : 'Unknown error'));
  drv.c.mem.driver.currentPhaseActions += 1;
  drv.submit({ type: 'SKIP_UNIT', actor_unit_id: uid, player, _ai_description: `Skipped ${name} — ${reason}` });
};

/** The SHOOTING plug-in (src/phases/register.ts, AI1 slot). */
export const shootingPlugin: PhasePlugin = { phase: Phase.SHOOTING, owner: 'AI1', decide: decideShooting, failures: { SHOOT: shootFailed } };
