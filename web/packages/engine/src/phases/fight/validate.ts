// FightPhase.gd validators (validate_action, 556-625, and the _validate_*
// functions), 11e only.

import type { Validation } from '../../core/registry.ts';
import { godotDefect, godotDefectOn } from '../../engine/defects.ts';
import { attachedUnitModels, attachedUnitTargetId, isAttachedCharacter } from '../../rules/attached.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import type { ConsolidationMove, PileInMove } from '../../rules/movetypes/fight-moves.ts';
import { eligibleMeleeModelIndices, modelsEngagedWithTarget } from '../../rules/fight.ts';
import { eligibleToFight, groupEligibleToFight, nextSelection } from '../../rules/fight-sequencer.ts';
import { isCounterOffensiveAvailable, isEpicChallengeAvailable } from '../../stratagems/core/charge-fight.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { profileOf } from '../../attack/env.ts';
import { getUnitMeleeWeapons } from '../../weapons/catalog.ts';
import { stagedDieAlreadyRerolled } from '../../attack/reroll.ts';
import { oneGroup } from '../../rules/coherency.ts';
import { checkUnitCoherency, geomModel, coercePos } from '../setup/placement.ts';
// Perf (not in Godot): the state's converted terrain reused while it cannot have changed.
import { modelOverlapsAnyWallMemo } from '../../rules/wall-overlap.ts';
import { unitSkipsCollision } from '../setup/queries.ts';
import { modelsOverlap } from '../../geometry/measure.ts';
import { dist, toIn, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import type { FightRt, Dict } from './runtime.ts';
import { MOVEMENT_CAP_EPSILON, STEP_ACTIVE, STEP_DONE, STEP_NOT_STARTED, get, gdInt, isEmpty, metaName, modelsOf, aliveModel } from './runtime.ts';
import {
  attachedCharIds, attachedDisplayName, attackingModelRefs, fightIsAttachedCharacter, foldedBoard, groupIds, hasKw, inActiveFightGroup, isUnitInCombat, modelIndexForKey,
  moveGroupIds, movementsFromAction, payloadForModel, resolveFightModel, rotationsFromAction, splitMoveKey, unitsInER,
} from './helpers.ts';
import { consolidationEligibleUnits, consolidationObjectiveLabel, endFightStatus, epicCharacters, findOneWeaponRuleConflict, forcedFightsPending, legalStrikes, pileInEligibleUnits } from './flow.ts';
import { engagedIfPossible, selections, stillEngaged } from './move-rules.ts';

const ok: Validation = { valid: true, errors: [] };
const bad = (...errors: string[]): Validation => ({ valid: false, errors });

/** Measurement.distance_inches(Vector2, Vector2): float32 px distance / 40. */
function distanceInches(a: V, b: V): number {
  return dist(a, b) / 40.0;
}

/** _get_model_position(unit_id, model_id) as float32 px; (0,0) when missing (Godot's Vector2.ZERO). */
function modelPosition(rt: FightRt, unitId: string, modelKey: string): V {
  const models = modelsOf(rt.unit(unitId));
  for (let i = 0; i < models.length; i++) {
    if (String(i) === modelKey || String(get(models[i], 'id', '')) === modelKey) {
      const p = get(models[i], 'position', null);
      if (p === null || p === undefined) return vec(0, 0);
      return coercePos(p);
    }
  }
  return vec(0, 0);
}

export function validateSelectFighter(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  if (uid === '') return bad('Missing unit_id');
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad('Unit not found');
  if (rt.L.pile_in_step_11e === STEP_ACTIVE) return bad('The Pile In step (12.02) must finish before units are selected to fight');
  // GODOT DEFECT Y6-18: _validate_select_fighter has no check for an open COUNTER-OFFENSIVE offer (only the modal
  // CounterOffensiveDialog stops a selection), so a fighter selected while it is open fights with the offer left
  // standing: awaiting_counter_offensive stays true and its unit list goes stale. Fixed: refused until it is answered.
  if (rt.L.awaiting_counter_offensive && !godotDefect(rt.ctx, 'Y6-18')) return bad(`Waiting for Player ${gdInt(rt.L.counter_offensive_player)}'s COUNTER-OFFENSIVE decision — use or decline it first (15.12)`); // GODOT DEFECT Y6-18 fixed
  const seq = rt.L.sequencer_11e;
  if (seq === null) return bad('Fight sequencer not initialized');
  // Godot's validator calls next_selection, which advances picker/step on the RefCounted (FightSequencer.gd).
  const ns = nextSelection(rt.moveEnv, seq, rt.state);
  rt.L.sequencer_11e = ns.state;
  const sel = ns.selection;
  if (sel.done) return bad('Fight step is over (no eligible units, 12.04)');
  if (gdInt(get(unit, 'owner', 0)) !== sel.player) return bad(`Not your selection (Player ${sel.player} picks, 12.04 ${sel.step} step)`);
  if (!sel.candidates.includes(uid)) {
    if (isAttachedCharacter(uid, rt.state)) {
      const host = attachedUnitTargetId(uid, rt.state);
      return bad(`${metaName(unit, uid)} fights as part of ${attachedDisplayName(rt, host)} — select the Attached unit, it swings as one (19.03)`);
    }
    return bad(`Unit not eligible to fight in the ${sel.step} step (12.04)`);
  }
  return ok;
}

export function validateCancelFighterSelection(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', rt.L.active_fighter_id));
  if (rt.L.active_fighter_id === '') return bad('No fighter is selected');
  if (uid !== rt.L.active_fighter_id) return bad(`${uid} is not the active fighter (${rt.L.active_fighter_id})`);
  if (rt.L.pending_attacks.length > 0 || rt.L.confirmed_attacks.length > 0) return bad('Attacks are already assigned — resolve or skip the activation');
  if (!isEmpty(rt.L.staged_fight_state) || rt.L.awaiting_melee_saves) return bad('The fight is already being resolved');
  if ((rt.L.units_that_fought as string[]).includes(uid)) return bad(`${uid} has already fought`);
  return ok;
}

export function validateSelectMeleeWeapon(rt: FightRt, action: Dict): Validation {
  const wid = String(get(action, 'weapon_id', ''));
  const uid = String(get(action, 'unit_id', ''));
  const errors: string[] = [];
  if (wid === '') errors.push('Missing weapon_id');
  if (uid === '') errors.push('Missing unit_id');
  if (!inActiveFightGroup(rt, uid)) errors.push('Can only select weapons for active fighter');
  const mw = getUnitMeleeWeapons(uid, rt.state, rt.loadout);
  if (!Object.prototype.hasOwnProperty.call(mw, wid)) errors.push('Weapon not available for this unit: ' + wid);
  return { valid: errors.length === 0, errors };
}

/**
 * _validate_assign_attacks. GODOT DEFECT Y6-9: no stage check, so ASSIGN_ATTACKS is accepted while a staged
 * activation's hits / wounds are paused after ROLL_DICE; the stale pending_attacks then keeps CONFIRM_AND_RESOLVE_ATTACKS
 * listed after the activation (refused: no active fighter) and in the next activation. Godot-run: G-FIGHT late_assign_after_roll_dice.
 */
export function validateAssignAttacks(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const tid = String(get(action, 'target_id', ''));
  const wid = String(get(action, 'weapon_id', ''));
  const errors: string[] = [];
  if (!inActiveFightGroup(rt, uid)) return bad('Not the active fighter');
  // GODOT DEFECT Y6-9 fixed: attacks are assigned before they are rolled (04.01): refused once the activation rolled
  if (!godotDefect(rt.ctx, 'Y6-9') && !isEmpty(rt.L.staged_fight_state)) return bad('The attacks have been rolled — assign attacks before rolling (04.01)'); // GODOT DEFECT Y6-9 fixed
  if (tid === '') errors.push('Missing target_id');
  if (wid === '') errors.push('Missing weapon_id');
  if (errors.length > 0) return { valid: false, errors };
  const unit = rt.unit(uid);
  const target = rt.unit(tid);
  if (isEmpty(unit)) errors.push('Unit not found: ' + uid);
  if (isEmpty(target)) errors.push('Target unit not found: ' + tid);
  if (errors.length > 0) return { valid: false, errors };
  if (get(unit, 'owner', 0) == get(target, 'owner', 0)) errors.push('Cannot fight units from the same army');
  if (isAttachedCharacter(tid, rt.state)) {
    const bg = attachedUnitTargetId(tid, rt.state);
    const an = String(get(get(target, 'meta', {}), 'display_name', get(get(target, 'meta', {}), 'name', tid)));
    errors.push(`Cannot target '${an}' — attached character; fight '${metaName(rt.unit(bg), bg)}' (the Attached unit) instead`);
  }
  if (!unitsInER(rt, unit, { models: attachedUnitModels(tid, rt.state) })) {
    const al = metaName(unit, uid);
    const tl = metaName(target, tid);
    if (groupIds(rt, uid).length > 1 || fightIsAttachedCharacter(rt, uid)) errors.push(`'${al}' is not within Engagement Range of '${tl}' — another part of its Attached unit is, but each model can only attack what IT is engaged with`);
    else errors.push(`'${al}' is not within Engagement Range of '${tl}'`);
  }
  const prof = profileOf(rt.attackEnv, wid, rt.state);
  if (isEmpty(prof)) errors.push('Weapon not found: ' + wid);
  else if (String(get(prof, 'type', '')).toLowerCase() !== 'melee') errors.push('Weapon is not a melee weapon: ' + wid);
  const am = attackingModelRefs(rt, uid, (get(action, 'attacking_models', []) ?? []) as unknown[]);
  const conflict = findOneWeaponRuleConflict(rt, wid, am, uid);
  if (conflict !== '') errors.push(`Each model fights with only ONE melee weapon per activation — '${conflict}' is already assigned for these models ([EXTRA ATTACKS] weapons are the exception)`);
  if (am.length > 0) {
    const eligible = eligibleMeleeModelIndices(unit, rt.state);
    const models = modelsOf(unit);
    const ids: string[] = [];
    for (const i of eligible) if (i >= 0 && i < models.length && String(get(models[i], 'id', '')) !== '') ids.push(String(get(models[i], 'id', '')));
    for (const e of am) {
      const s = String(e);
      let m = ids.includes(s);
      if (!m && /^[+-]?\d+$/.test(s) && eligible.includes(Number(s))) m = true;
      if (!m) {
        errors.push(`Model ${s} is not eligible to fight (not in engagement range${godotDefectOn(rt.state, 'FIGHT-SECOND-RANK') ? ' and not in base-to-base contact with a friendly model that is' : ' of an enemy model'})`); // GODOT DEFECT FIGHT-SECOND-RANK
        break;
      }
    }
    // GODOT DEFECT FIGHT-MODEL-TARGET fixed: 04.02 "Each target must be engaged with the model that has that weapon"
    if (errors.length === 0 && !godotDefect(rt.ctx, 'FIGHT-MODEL-TARGET')) { // GODOT DEFECT FIGHT-MODEL-TARGET fixed
      const near = modelsEngagedWithTarget(unit, tid, rt.state);
      const far = am.filter((e) => !near.includes(Number(e)) && !near.some((i) => String(get(models[i], 'id', '')) === String(e)));
      if (far.length > 0) errors.push(`Model ${far.map(String).join(', ')} of '${metaName(unit, uid)}' is not engaged with '${metaName(target, tid)}' — each model strikes only what it is itself within 2" of (04.02)`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateConfirm(rt: FightRt): Validation {
  const errors: string[] = [];
  if (rt.L.pending_attacks.length === 0) errors.push('No attacks assigned');
  if (rt.L.active_fighter_id === '') errors.push('No active fighter selected');
  return { valid: errors.length === 0, errors };
}

// GODOT DEFECT Y6-13: like FightPhase._validate_roll_dice (FightPhase.gd:1382), the activation's stage is not
// checked, so a ROLL_DICE while a staged activation is paused restarts it with fresh hit dice.
export function validateRollDice(rt: FightRt): Validation {
  // GODOT DEFECT Y6-13 fixed: each attack is resolved once (04.03); a re-roll is only COMMAND RE-ROLL (15.02)
  if (!godotDefect(rt.ctx, 'Y6-13') && !isEmpty(rt.L.staged_fight_state)) return bad('The attacks are already rolled — continue the resolution (04.03)'); // GODOT DEFECT Y6-13 fixed
  const errors: string[] = [];
  if (rt.L.confirmed_attacks.length === 0) errors.push('No confirmed attacks to resolve');
  if (rt.L.active_fighter_id === '') errors.push('No active fighter');
  return { valid: errors.length === 0, errors };
}

export function validateSkipUnit(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const seq = rt.L.sequencer_11e;
  if (seq === null) return bad('Fight sequencer not initialized');
  if (uid !== '' && uid === rt.L.active_fighter_id) {
    // GODOT DEFECT FIGHT-SKIP: the selected fighter may always be skipped. 12.01: "you have to fight with all units that
    // can". Fixed: refused while one of its models can strike (flow.ts ends the activation itself when none can).
    const strikes = godotDefect(rt.ctx, 'FIGHT-SKIP') ? [] : legalStrikes(rt, uid); // GODOT DEFECT FIGHT-SKIP fixed
    if (strikes.length > 0) return bad(`${attachedDisplayName(rt, uid)} can strike ${metaName(rt.unit(String(strikes[0].target_id)), String(strikes[0].target_id))} — a unit that can fight must fight (12.01): assign its attacks`);
    return ok;
  }
  if (eligibleToFight(rt.moveEnv, seq, uid, rt.state)) return bad(`${metaName(rt.unit(uid), uid)} must be selected to fight — eligible units cannot be skipped (12.04)`);
  return bad(`Unit ${uid} has no fight to skip`);
}

/** _validate_no_overlaps_for_movement (`keys`: the moved models to look at; default all) */
function validateNoOverlaps(rt: FightRt, unitId: string, movements: Dict, keys: readonly string[] = Object.keys(movements)): string[] {
  const errors: string[] = [];
  const units = rt.units();
  const proposed = new Map<string, V>();
  for (const gid of moveGroupIds(rt, unitId)) {
    const gm = modelsOf((get(units, gid, {}) ?? {}) as Dict);
    for (let i = 0; i < gm.length; i++) {
      const np = payloadForModel(unitId, movements, gid, i, gm[i]);
      if (np !== null && np !== undefined) proposed.set(`${gid}|${i}`, coercePos(np));
    }
  }
  for (const key of keys) {
    const route = splitMoveKey(unitId, key);
    const ru = (get(units, route.unit_id, {}) ?? {}) as Dict;
    const models = modelsOf(ru);
    const kws = (get(get(ru, 'meta', {}), 'keywords', []) ?? []) as unknown[];
    const mi = modelIndexForKey(models, route.model_key);
    if (mi < 0) continue;
    const np = coercePos(movements[key]);
    const check = geomModel(models[mi], np);
    const moverSkips = unitSkipsCollision(rt.ctx, rt.state, route.unit_id);
    for (const cid of Object.keys(units)) {
      if (moverSkips || unitSkipsCollision(rt.ctx, rt.state, cid)) continue;
      const cms = modelsOf(units[cid]);
      for (let i = 0; i < cms.length; i++) {
        if (cid === route.unit_id && i === mi) continue;
        if (!aliveModel(cms[i])) continue;
        const op = proposed.get(`${cid}|${i}`) ?? modelPosition(rt, cid, String(i));
        if (modelsOverlap(check, geomModel(cms[i], op))) errors.push(`Model ${key} would overlap with ${cid}/${i}`);
      }
    }
    if (modelOverlapsAnyWallMemo(rt.ctx, rt.state, models[mi], np, Number(get(models[mi], 'rotation', 0)), kws)) errors.push(`Model ${key} would overlap with walls`);
  }
  return errors;
}

/** _validate_unit_coherency (19.03: the Attached unit's models together). */
function validateCoherency(rt: FightRt, unitId: string, movements: Dict): string[] {
  const all: Dict[] = [];
  for (const gid of moveGroupIds(rt, unitId)) {
    const ms = modelsOf(rt.unit(gid));
    for (let i = 0; i < ms.length; i++) {
      const np = payloadForModel(unitId, movements, gid, i, ms[i]);
      if (np !== null && np !== undefined) all.push({ ...ms[i], position: np });
      else if (get(ms[i], 'position', null) !== null) all.push(ms[i]);
    }
  }
  if (all.length <= 1) return [];
  const r = checkUnitCoherency(all, oneGroup(rt.state));
  if (r.coherent) return [];
  return [`Unit coherency broken: ${r.offenders.length} model(s) out of coherency — every model must be within 2" of a mate AND within 9" of every other model in the unit`];
}

/** _simulate_fight_board_with_movements */
function simulateBoard(rt: FightRt, unitId: string, movements: Dict, rotations: Dict): Dict {
  // Path copy (only the moving group's units and models are new objects): the callers read `sim` only
  // (afterMovingConditions / foldedBoard), so this is the deep clone's result without copying the state.
  const units: Dict = { ...((rt.state.units ?? {}) as Dict) };
  for (const gid of moveGroupIds(rt, unitId)) {
    const u = units[gid] as Dict | undefined;
    if (u === undefined || u === null) continue;
    const ms = modelsOf(u).map((m) => ({ ...m }));
    units[gid] = { ...u, models: ms };
    for (let i = 0; i < ms.length; i++) {
      const np = payloadForModel(unitId, movements, gid, i, ms[i]);
      if (np !== null && np !== undefined) {
        const p = coercePos(np);
        ms[i].position = { x: p.x, y: p.y };
      }
      const nr = payloadForModel(unitId, rotations, gid, i, ms[i]);
      if (nr !== null && nr !== undefined) ms[i].rotation = Number(nr);
    }
  }
  return { ...(rt.state as Dict), units };
}

/** _fight_pivot_cost_for_model. GODOT DEFECT R1 (second copy of rules/movement.ts fightPivotCostForModel): the 10e 2"
 * pivot cost on pile-in / consolidation at 11e (03.01: rotating a model does not count towards its move). */
function pivotCost(unit: Dict, model: Dict): number {
  const kws = (get(get(unit, 'meta', {}), 'keywords', []) ?? []) as unknown[];
  if (kws.includes('AIRCRAFT')) return 0.0;
  if (String(get(model, 'base_type', 'circular')) !== 'circular') return 2.0;
  if (gdInt(get(model, 'base_mm', 32)) > 32 && get(model, 'flying_stem', false) && kws.includes('VEHICLE')) return 2.0;
  return 0.0;
}

/** _fight_base_move_cap: 3", or the Custodes-adjusted cap (CustodesDetachments.fight_move_cap, WP-C46). */
function baseMoveCap(rt: FightRt, unitId: string, base = 3.0): number {
  if (unitId === '') return base;
  return Number(rt.ctx.codex.fold('fight_move_cap', rt.env, unitId, base));
}

/** _fight_effective_move_cap */
export function effectiveMoveCap(rt: FightRt, unit: Dict, model: Dict, rotations: Dict, key: string, baseCap = 3.0): number {
  let cap = baseMoveCap(rt, String(get(unit, 'id', '')), baseCap);
  const nr = Object.prototype.hasOwnProperty.call(rotations, key) ? rotations[key] : null;
  if (nr !== null && nr !== undefined) {
    // GODOT DEFECT R1 fixed: no pivot cost at 11e (03.01)
    if (godotDefect(rt.ctx, 'R1') && Math.abs(Number(nr) - Number(get(model, 'rotation', 0.0))) > 0.001) cap -= pivotCost(unit, model); // GODOT DEFECT R1
  }
  return Math.max(0.0, cap);
}

/** The per-model distance / template checks shared by pile-in and consolidation. */
function moveModelChecks(rt: FightRt, unitId: string, movements: Dict, rotations: Dict, ctx: Dict, tmpl: PileInMove, baseCap: number, what: string): string[] {
  const errors: string[] = [];
  const attached = attachedCharIds(rt, unitId);
  for (const key of Object.keys(movements)) {
    const route = splitMoveKey(unitId, key);
    if (route.unit_id !== unitId && !attached.includes(route.unit_id)) {
      errors.push(`Model key ${key} does not address ${unitId} or one of its attached characters`);
      continue;
    }
    const old = modelPosition(rt, route.unit_id, route.model_key);
    const np = coercePos(movements[key]);
    if (old.x === 0 && old.y === 0) {
      errors.push(`Model ${key} position not found`);
      continue;
    }
    const d = distanceInches(old, np);
    const mm = resolveFightModel(rt, route.unit_id, route.model_key);
    const cap = effectiveMoveCap(rt, rt.unit(route.unit_id), mm, rotations, key, baseCap);
    if (d > cap + MOVEMENT_CAP_EPSILON) {
      if (cap < baseMoveCap(rt, route.unit_id, baseCap)) errors.push(`Model ${key} ${what} exceeds ${cap.toFixed(0)}" limit after pivot cost (${d.toFixed(1)}")`);
      else if (cap !== 3.0) errors.push(`Model ${key} ${what} exceeds ${cap.toFixed(0)}" limit (${d.toFixed(1)}")`);
      else errors.push(`Model ${key} ${what} exceeds ${baseCap.toFixed(0)}" limit (${d.toFixed(1)}")`);
    }
    if (d > 0.01) {
      const r = tmpl.modelMoveAllowed(rt.moveEnv, unitId, mm, { x: np.x, y: np.y }, rt.state, ctx);
      if (!r.allowed) errors.push(`Model ${key}: ${r.reason}`);
    }
  }
  return errors;
}

/**
 * GODOT DEFECT FIGHT-MOVE-MODELS: 12.03 / 12.08 are checked for the unit as a whole. Fixed: a legal-looking move is also
 * read model by model (move-rules.ts): still engaged with what it was engaged with, and engaged if that was possible.
 */
function modelErrors(rt: FightRt, uid: string, movements: Dict, rotations: Dict, targets: readonly string[], kind: 'pile in' | 'ongoing' | 'engaging', baseCap: number, check: (mv: Dict) => string[]): string[] {
  if (godotDefect(rt.ctx, 'FIGHT-MOVE-MODELS')) return []; // GODOT DEFECT FIGHT-MOVE-MODELS
  const rule = kind === 'pile in' ? '12.03' : '12.08';
  // 12.08 asks it of an Ongoing Consolidation only (an Engaging one starts unengaged, or by an ability's free choice)
  const lost = (mv: Dict): string[] => (kind === 'engaging' ? [] : stillEngaged(rt, uid, mv, rotations, rule));
  const left = lost(movements);
  if (left.length > 0) return left;
  return engagedIfPossible(rt, uid, movements, rotations, rule, targets, (route, model, key) => effectiveMoveCap(rt, rt.unit(route), model, rotations, key, baseCap),
    (mv, key) => validateNoOverlaps(rt, uid, mv, [key]).length === 0 && check(mv).length === 0 && lost(mv).length === 0);
}

/** _validate_pile_in_11e */
export function validatePileIn(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', get(action, 'actor_unit_id', '')));
  const movements = movementsFromAction(action);
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad(`Unit ${uid} not found`);
  if (fightIsAttachedCharacter(rt, uid)) return bad(`${uid} is an attached character — the Attached unit piles in as one unit through its bodyguard (19.03)`);
  if (rt.L.pile_in_step_11e === STEP_ACTIVE) {
    if (gdInt(get(unit, 'owner', 0)) !== rt.L.piling_in_player_11e) return bad(`Not your half of the Pile In step — Player ${rt.L.piling_in_player_11e} piles in first (12.02)`);
    if (rt.L.units_that_piled_in[uid]) return bad(`${uid} has already made its pile-in move this step (12.02)`);
  } else if (!(uid === rt.L.active_fighter_id && uid === rt.L.overrun_pile_in_unit_11e)) {
    return bad("Pile-in happens in the Pile In step at the start of the Fight phase (12.02), or as an Overrun fight's additional move (12.06)");
  }
  if (hasKw(unit, 'AIRCRAFT')) return Object.keys(movements).length > 0 ? bad('AIRCRAFT units cannot Pile In') : ok;
  const tmpl = getMoveType('pile_in') as PileInMove;
  const folded = foldedBoard(rt, uid, rt.state);
  const el = tmpl.eligible(rt.moveEnv, uid, folded);
  if (!el.eligible) return { valid: false, errors: el.reasons };
  if (Object.keys(movements).length === 0) return ok;
  const ctx = tmpl.beforeMoving(rt.moveEnv, uid, folded, null, {});
  if (Object.prototype.hasOwnProperty.call(ctx, 'error')) return bad(String(ctx.error));
  const rotations = rotationsFromAction(action);
  const baseCap = rt.L.pile_in_step_11e === STEP_ACTIVE ? Math.max(3.0, Number(rt.ctx.codex.sum('pile_in_inches', rt.env, uid))) : 3.0;
  const checked = (mv: Dict, c: Dict): string[] => {
    const errors = moveModelChecks(rt, uid, mv, rotations, c, tmpl, baseCap, 'pile in');
    errors.push(...validateNoOverlaps(rt, uid, mv));
    errors.push(...validateCoherency(rt, uid, mv));
    const sim = simulateBoard(rt, uid, mv, rotations);
    const after = tmpl.afterMovingConditions(rt.moveEnv, uid, foldedBoard(rt, uid, sim), c);
    if (!after.ok) errors.push(...after.violations);
    return errors;
  };
  const all = get(ctx, 'pile_in_targets', []) as string[];
  const free = ((get(ctx, 'started_engaged_with', []) ?? []) as unknown[]).length === 0 && !godotDefect(rt.ctx, 'CONSOLIDATE-CHOICE'); // GODOT DEFECT CONSOLIDATE-CHOICE fixed
  const errors = firstLegal(free ? selections(rt, all, action) : [all], (targets) => {
    const c = { ...ctx, pile_in_targets: targets };
    const found = checked(movements, c);
    return found.length > 0 ? found : modelErrors(rt, uid, movements, rotations, targets, 'pile in', baseCap, (mv) => checked(mv, c));
  });
  return { valid: errors.length === 0, errors };
}

/**
 * GODOT DEFECT CONSOLIDATE-CHOICE: 12.08 Engaging: "select one or more of those enemy units"; 12.03 for an unengaged unit:
 * "select one or more enemy units within 5"". Godot takes every one of them and refuses a legal move at one of two. Fixed: a
 * move is legal if it is legal for one of the choices (the sender's `chosen_targets`, if it names any). The errors are the first choice's.
 */
function firstLegal(choices: readonly string[][], check: (targets: string[]) => string[]): string[] {
  let first: string[] | null = null;
  for (const c of choices) {
    const errors = check(c);
    if (errors.length === 0) return errors;
    first ??= errors;
  }
  return first ?? [];
}

/** _validate_consolidate_11e */
export function validateConsolidate(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', get(action, 'actor_unit_id', '')));
  const movements = movementsFromAction(action);
  if (rt.L.consolidation_step_11e !== STEP_ACTIVE) return bad('Consolidation happens in the Consolidate step at the end of the Fight phase (12.07) — finish the Fight step first');
  if (forcedFightsPending(rt)) return bad('Fights forced by an Engaging Consolidation must be resolved first (12.08)');
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad(`Unit ${uid} not found`);
  if (fightIsAttachedCharacter(rt, uid)) return bad(`${uid} is an attached character — the Attached unit consolidates as one unit through its bodyguard (19.03)`);
  if (gdInt(get(unit, 'owner', 0)) !== rt.L.consolidating_player_11e) return bad(`Not your half of the Consolidate step — Player ${rt.L.consolidating_player_11e} consolidates first (12.07)`);
  if (rt.L.units_that_consolidated_11e[uid]) return bad(`${uid} has already made its consolidation move this step (12.07)`);
  if (hasKw(unit, 'AIRCRAFT')) return Object.keys(movements).length > 0 ? bad('AIRCRAFT units cannot Consolidate') : ok;
  const tmpl = getMoveType('consolidation') as ConsolidationMove;
  const folded = foldedBoard(rt, uid, rt.state);
  const el = tmpl.eligible(rt.moveEnv, uid, folded);
  if (!el.eligible) return { valid: false, errors: el.reasons };
  const sel = tmpl.selectMode(rt.moveEnv, uid, folded, { chosen_mode: String(get(action, 'chosen_mode', '')) });
  const mode = String(sel.mode);
  if (Object.keys(movements).length === 0) return ok;
  if (mode === '') return bad('no consolidation mode applies — the unit cannot move (12.08)');
  // GODOT DEFECT CONSOLIDATE-OTHERWISE: a mode named in the action that does not apply is silently replaced. Fixed: 12.08
  // "you must select this mode" -- the move is refused
  const named = String(get(action, 'chosen_mode', ''));
  if (!godotDefect(rt.ctx, 'CONSOLIDATE-OTHERWISE') && named !== '' && named !== mode && sel.mandatory && String(get(sel, 'free_choice_source', '')) === '') { // GODOT DEFECT CONSOLIDATE-OTHERWISE fixed
    return bad(`This unit must make ${mode === 'objective' ? 'an Objective' : mode === 'engaging' ? 'an Engaging' : 'an Ongoing'} Consolidation, not ${named} (12.08)`);
  }
  const chosen = String(get(action, 'chosen_objective', ''));
  const ctx = tmpl.beforeMoving(rt.moveEnv, uid, folded, null, { mode, chosen_objective: chosen });
  if (Object.prototype.hasOwnProperty.call(ctx, 'error')) return bad(String(ctx.error));
  if (mode === 'objective' && chosen !== '' && chosen !== String(get(ctx, 'objective', ''))) {
    return bad(`${consolidationObjectiveLabel(chosen)} is not within 3" of ${uid} — select one of: ${JSON.stringify(get(ctx, 'objective_candidates', []))} (12.08)`);
  }
  const rotations = rotationsFromAction(action);
  const checked = (mv: Dict, c: Dict): string[] => {
    const errors = moveModelChecks(rt, uid, mv, rotations, c, tmpl, 3.0, 'consolidation');
    errors.push(...validateNoOverlaps(rt, uid, mv));
    const sim = simulateBoard(rt, uid, mv, rotations);
    const after = tmpl.afterMovingConditions(rt.moveEnv, uid, foldedBoard(rt, uid, sim), c);
    if (!after.ok) errors.push(...after.violations);
    return errors;
  };
  if (mode === 'objective') {
    const errors = checked(movements, ctx);
    return { valid: errors.length === 0, errors };
  }
  const all = get(ctx, 'targets', []) as string[];
  const free = mode === 'engaging' && !godotDefect(rt.ctx, 'CONSOLIDATE-CHOICE'); // GODOT DEFECT CONSOLIDATE-CHOICE fixed
  const errors = firstLegal(free ? selections(rt, all, action) : [all], (targets) => {
    const c = { ...ctx, targets };
    const found = checked(movements, c);
    return found.length > 0 ? found : modelErrors(rt, uid, movements, rotations, targets, mode === 'ongoing' ? 'ongoing' : 'engaging', 3.0, (mv) => checked(mv, c));
  });
  return { valid: errors.length === 0, errors };
}

export function validateUseEpicChallenge(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const player = gdInt(get(action, 'player', rt.L.current_selecting_player));
  if (uid === '') return bad('No unit specified for Epic Challenge');
  const c = isEpicChallengeAvailable(rt.ctx, rt.state, player, uid);
  const named = String(get(action, 'character_id', '') ?? '');
  // GODOT DEFECT EPIC-ONE-MODEL fixed: the CHARACTER the player names must be one of this unit's
  if (c.available && named !== '' && !godotDefect(rt.ctx, 'EPIC-ONE-MODEL') && !epicCharacters(rt, uid).includes(named)) return bad(`${metaName(rt.unit(named), named)} is not a CHARACTER in ${attachedDisplayName(rt, uid)} (15.03)`); // GODOT DEFECT EPIC-ONE-MODEL fixed
  return c.available ? ok : bad(c.reason);
}

export function validateUseCounterOffensive(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const player = gdInt(get(action, 'player', rt.L.counter_offensive_player));
  if (!rt.L.awaiting_counter_offensive) return bad('Not awaiting Counter-Offensive decision');
  if (uid === '') return bad('No unit specified for Counter-Offensive');
  const c = isCounterOffensiveAvailable(rt.ctx, rt.state, player);
  if (!c.available) return bad(c.reason);
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad(`Unit not found: ${uid}`);
  if (gdInt(get(unit, 'owner', 0)) !== player) return bad(`Unit does not belong to player ${player}`);
  if (fightIsAttachedCharacter(rt, uid)) return bad(`${uid} is an attached character — select its bodyguard; the Attached unit counter-offensives as one (19.01)`);
  for (const gid of groupIds(rt, uid)) if ((rt.L.units_that_fought as string[]).includes(gid)) return bad('Unit has already fought this phase');
  const seq = rt.L.sequencer_11e;
  if (seq !== null) {
    if (!groupEligibleToFight(rt.moveEnv, seq, uid, rt.state)) return bad('Unit is not eligible to fight (12.04)');
  } else if (!isUnitInCombat(rt, unit)) return bad('Unit is not in engagement range');
  return ok;
}

export function validateEndFight(rt: FightRt, action: Dict): Validation {
  const scoped = Object.prototype.hasOwnProperty.call(action, 'player') && rt.ctx.seats.networked;
  if (rt.L.pile_in_step_11e === STEP_ACTIVE) {
    if (scoped && gdInt(action.player) !== rt.L.piling_in_player_11e) return bad(`Not your half of the Pile In step — Player ${rt.L.piling_in_player_11e} is piling in (12.02)`);
    return ok;
  }
  if (rt.L.consolidation_step_11e === STEP_ACTIVE) {
    if (forcedFightsPending(rt)) return bad('Fights forced by an Engaging Consolidation must be resolved first (12.08)');
    if (scoped && gdInt(action.player) !== rt.L.consolidating_player_11e) return bad(`Not your half of the Consolidate step — Player ${rt.L.consolidating_player_11e} is consolidating (12.07)`);
    return ok;
  }
  if (rt.L.consolidation_step_11e === STEP_DONE || rt.L.sequencer_11e === null) return ok;
  if (rt.L.pile_in_step_11e === STEP_NOT_STARTED) return bad('Resolve the start-of-phase choices first — the Pile In step (12.02) has not begun');
  if (rt.L.active_fighter_id !== '') return bad(`${attachedDisplayName(rt, rt.L.active_fighter_id)} is still fighting — finish its fight first (12.04)`);
  const st = endFightStatus(rt);
  if (st.step_over) return ok;
  const player = gdInt(get(action, 'player', st.selecting_player));
  if (player !== gdInt(st.selecting_player)) return bad(`Player ${st.selecting_player} must select a unit to fight next — the Fight step cannot end while eligible units remain (12.04)`);
  if (st.can_pass) return ok;
  const names = (st.owed_units as Dict[]).map((e) => String(e.unit_name));
  return bad(`Every eligible unit must fight (12.04). Still to fight: ${names.join(', ')}. You may only pass when all of your eligible units are more than 5" from every enemy unit.`);
}

export function validateEndPileIn(rt: FightRt, action: Dict): Validation {
  if (rt.L.pile_in_step_11e !== STEP_ACTIVE) return bad('The Pile In step is not in progress (12.02)');
  const p = gdInt(get(action, 'player', rt.L.piling_in_player_11e));
  if (p !== rt.L.piling_in_player_11e) return bad(`Not your half of the Pile In step — Player ${rt.L.piling_in_player_11e} piles in first (12.02)`);
  return ok;
}

export function validateEndConsolidation(rt: FightRt, action: Dict): Validation {
  if (rt.L.consolidation_step_11e !== STEP_ACTIVE) return bad('The Consolidate step is not in progress (12.07)');
  if (forcedFightsPending(rt)) return bad('Fights forced by an Engaging Consolidation must be resolved first (12.08)');
  const p = gdInt(get(action, 'player', rt.L.consolidating_player_11e));
  if (p !== rt.L.consolidating_player_11e) return bad(`Not your half of the Consolidate step — Player ${rt.L.consolidating_player_11e} is consolidating (12.07)`);
  return ok;
}

export function validateCusStepUnit(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad(`Unit ${uid} not found`);
  if (String(get(action, 'type', '')) === 'CUS11E_SELECT_PILE_IN_UNIT') {
    if (rt.L.pile_in_step_11e !== STEP_ACTIVE) return bad('Not in the Pile In step');
    if (gdInt(get(unit, 'owner', 0)) !== rt.L.piling_in_player_11e) return bad(`Not your half of the Pile In step (Player ${rt.L.piling_in_player_11e} piles in)`);
    if (!pileInEligibleUnits(rt, rt.L.piling_in_player_11e).includes(uid)) return bad(`${uid} cannot pile in now`);
  } else {
    if (rt.L.consolidation_step_11e !== STEP_ACTIVE) return bad('Not in the Consolidate step');
    if (gdInt(get(unit, 'owner', 0)) !== rt.L.consolidating_player_11e) return bad(`Not your half of the Consolidate step (Player ${rt.L.consolidating_player_11e} consolidates)`);
    if (!consolidationEligibleUnits(rt, rt.L.consolidating_player_11e).includes(uid)) return bad(`${uid} cannot consolidate now`);
  }
  return ok;
}

function validateEscapeMove(rt: FightRt, action: Dict, awaiting: boolean, what: string, maxDist: number): Validation {
  const uid = String(get(action, 'unit_id', ''));
  const movements = (get(action, 'movements', {}) ?? {}) as Dict;
  if (uid === '') return bad(`No unit_id provided for ${what}`);
  if (!awaiting) return bad(`No ${what} is pending`);
  const unit = rt.unit(uid);
  if (isEmpty(unit)) return bad(`Unit ${uid} not found`);
  const errors: string[] = [];
  const models = modelsOf(unit);
  for (const k of Object.keys(movements)) {
    const idx = /^[+-]?\d+/.test(k) ? parseInt(k, 10) : 0;
    if (idx < 0 || idx >= models.length) {
      errors.push(`Invalid model index: ${k}`);
      continue;
    }
    if (!aliveModel(models[idx])) {
      errors.push(`Cannot move destroyed model ${k}`);
      continue;
    }
    const d = distanceInches(coercePos(get(models[idx], 'position', {})), coercePos(movements[k]));
    if (d > maxDist + 0.1) errors.push(what === 'Sweeping Advance' ? `Model ${k} exceeds move distance (${d.toFixed(1)}" > ${maxDist.toFixed(0)}")` : `Model ${k} exceeds Acrobatic Escape distance (${d.toFixed(1)}" > ${maxDist.toFixed(0)}")`);
  }
  return { valid: errors.length === 0, errors };
}

export function validateSweepingAdvance(rt: FightRt, action: Dict): Validation {
  const unit = rt.unit(String(get(action, 'unit_id', '')));
  return validateEscapeMove(rt, action, rt.L.awaiting_sweeping_advance, 'Sweeping Advance', Number(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6)));
}

export function validateAcrobaticEscape(rt: FightRt, action: Dict): Validation {
  const uid = String(get(action, 'unit_id', ''));
  let md = 6.0;
  for (const p of rt.L.acrobatic_escape_pending_units as Dict[]) {
    if (p.unit_id === uid) {
      md = Number(p.move_distance);
      break;
    }
  }
  return validateEscapeMove(rt, action, rt.L.awaiting_acrobatic_escape, 'Acrobatic Escape', md);
}

export function validateApplyMeleeSaves(rt: FightRt): Validation {
  return rt.L.awaiting_melee_saves ? ok : bad('Not awaiting melee saves');
}

export function validateStagedContinue(rt: FightRt, action: Dict): Validation {
  const t = String(get(action, 'type', ''));
  const stage = String(get(rt.L.staged_fight_state, 'stage', ''));
  if (t === 'CONTINUE_TO_WOUNDS' && stage !== 'hits_pending') return bad('Not awaiting continue-to-wounds');
  if (t === 'CONTINUE_TO_SAVES' && stage !== 'wounds_pending') return bad('Not awaiting continue-to-saves');
  if (t === 'USE_FIGHT_REROLL') {
    const s = String(get(get(action, 'payload', {}), 'stage', ''));
    const exp = s === 'hits' ? 'hits_pending' : s === 'wounds' ? 'wounds_pending' : '';
    if (exp === '' || stage !== exp) return bad('No re-roll available at this stage');
    const ctx = (s === 'hits' ? get(rt.L.staged_fight_state, 'hit_context', {}) : get(rt.L.staged_fight_state, 'wound_context', {})) as Dict;
    void stagedDieAlreadyRerolled(ctx, s, gdInt(get(get(action, 'payload', {}), 'die_index', -1)));
  }
  return ok;
}

export function validateUseStratagem(rt: FightRt, action: Dict): Validation {
  const sid = String(get(action, 'stratagem_id', ''));
  if (sid === '') return bad('Missing stratagem_id');
  const player = gdInt(get(action, 'player', rt.currentPlayer()));
  const v = canUseStratagem(rt.ctx, rt.state, player, sid, String(get(action, 'target_unit_id', '')));
  return v.can_use ? ok : bad(v.reason);
}

/** _validate_batch_fight_actions: only sub-action 0 strictly (the rest depends on earlier ones). */
export function validateBatch(rt: FightRt, action: Dict, validateSub: (rt: FightRt, sub: Dict) => Validation): Validation {
  const subs = (get(action, 'sub_actions', []) ?? []) as Dict[];
  if (subs.length === 0) return bad('BATCH_FIGHT_ACTIONS requires non-empty sub_actions array');
  const first = { ...subs[0] };
  if (!Object.prototype.hasOwnProperty.call(first, 'player')) first.player = get(action, 'player', 0);
  const r = validateSub(rt, first);
  if (!r.valid) return { valid: false, errors: r.errors ?? ['Sub-action 0 failed validation'] };
  return ok;
}

export { toIn };
