// OrkCodexMovement.gd (1176 lines): Codex: Orks (11e) Movement-phase
// stratagems (own-turn move windows, opponent-Movement reactive moves, the two
// panel stratagems DREAD POWER / DELICIOUS EATING SQUIGS) and the public
// helpers MovementPhase / FallBackMove / DisembarkMove call.
//
// Follow-ups: reactive_normal_move {unit_id, max_inches, roll, source,
// away_from_unit_id?, goal?}, assault_disembark {transport_id, source}.
// DUBIOUS RESTRAINT: Godot writes MissionManager.secure_objective in place;
// here the mission-state writes are part of the apply diffs.

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import { GROUPS } from '../stratagem-groups.ts';
import {
  attachedGroupIds,
  battleRound,
  currentPhase,
  gbool,
  hasAnyKeyword,
  hasKeyword,
  isAlive,
  isBattleShocked,
  isOnBattlefield,
  isRiledUp,
  playerCp,
  setFlagDiffs,
  targetEntry,
  unit,
  unitName,
  units,
  withinInches,
} from '../../common.ts';
import { godotDefect } from '../../../engine/defects.ts';
import { roundi } from '../../../compat/math.ts';
import { add, distSq, f, mulS, vec } from '../../../compat/f32.ts';
import type { V } from '../../../compat/f32.ts';
import { cloneValue } from '../../../core/diff.ts';
import { attachedCoherencyOffenders, oneGroup } from '../../../rules/coherency.ts';
import { inEngagementRange, isWithinCoherency, overlapsAny } from '../../../geometry/measure.ts';
import { modelOutsideBoard, modelOverlapsAnyWall } from '../../../phases/setup/placement.ts';
import { geomModel } from '../../../missions/util.ts';
import {
  arrOr,
  baseExtentPx,
  canCharge,
  controllerOf,
  designation,
  dictOr,
  eventLog,
  flagsOf,
  gf,
  gi,
  gs,
  has,
  inObjectiveRange,
  isAttachedCharacter,
  isEmpty,
  isEngaged,
  isValidInt,
  logError,
  logInfo,
  makeRng,
  metaWeapons,
  objectiveActive,
  objectives,
  owner,
  placed,
  aliveM,
  secure,
  securedOf,
  stats,
  unitMeleeWeapons,
  unitsInEngagementRange,
  unitHasWaaaghAbility,
  waaaghActive,
  withinInchesOfObjective,
} from './deps.ts';
import type { Dict } from './deps.ts';
import { eraseFlags } from './fight.ts';

const REG = GROUPS.find((g) => g.name === 'OrkCodexMovement')!;
const IDS = REG.ids;

const W_SELECTED_TO_MOVE = 'unit_selected_to_move';
const W_DECLARES_CHARGE = 'unit_declares_charge';
const W_ENDED_NORMAL_MOVE = 'unit_ended_normal_move';
const W_ENEMY_ENDED_MOVE = 'enemy_ended_move';
const W_ENEMY_FALL_BACK = 'enemy_selected_to_fall_back';
const W_PHASE_START = 'movement_phase_start';
const W_PHASE_END = 'movement_phase_end';

export const FLAG_PLUS_MOVE = 'ork11e_plus_move';
export const FLAG_ERE_WE_GO = 'ork11e_ere_we_go';
export const FLAG_MOBILE = 'ork11e_mobile';
export const FLAG_MIND_ON_MISSION = 'ork11e_mind_on_mission';
export const FLAG_READIED_BRAWLERS = 'ork11e_readied_brawlers';
export const FLAG_WHERE_DYA_FINK = 'ork11e_where_dya_fink';
const FLAG_DUBIOUS_RESTRAINT = 'ork11e_dubious_restraint';
const FLAG_RILED_UP = 'ork11e_riled_up';
const FLAG_DREAD_POWER = 'ork11e_dread_power';
const FLAG_DREAD_POWER_ADV_SHOOT = 'ork11e_dread_power_assault';
const DREAD_POWER_SOURCE = 'Dread Power';
const KW_BOYZ_KOMMANDOS_STORMBOYZ = ['BOYZ', 'KOMMANDOS', 'STORMBOYZ'];
const PHASE_MOVEMENT = 7;

const csvOf = (strat: Dict): string => gs(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const ok = (): CodexValidation => ({ ok: true, reason: '' });
const strArr = (a: readonly string[]): string => `[${a.map((s) => `"${s}"`).join(', ')}]`;

function displayName(csv: string): string {
  switch (csv) {
    case 'fungus-fuel-injection-war-horde': return 'FUNGUS-FUEL INJECTION';
    case 'ere-we-go-green-tide': return "'ERE WE GO";
    case 'stomping-juggernaut-dread-mob': return 'STOMPING JUGGERNAUT';
    case 'mind-mostly-on-the-mission-taktikal-brigade': return 'MIND MOSTLY ON THE MISSION';
    case 'dubious-restraint-taktikal-brigade': return 'DUBIOUS RESTRAINT';
    case 'readied-brawlers-blitz-brigade': return 'READIED BRAWLERS';
    case 'scarper-runt-swarm': return 'SCARPER!';
    case 'whirligig-evasion-flyboyz': return 'WHIRLIGIG EVASION';
    case 'where-dya-fink-youre-going-da-big-hunt': return "WHERE D'YA FINK YOU'RE GOING?";
    case 'while-their-backs-are-turned-taktikal-brigade': return 'WHILE THEIR BACKS ARE TURNED';
    case 'dread-power-dread-mob': return 'DREAD POWER';
    case 'delicious-eating-squigs-kult-of-speed': return 'DELICIOUS EATING SQUIGS';
  }
  return csv;
}

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

function candidateUnits(env: HookEnv, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  const uid = gs(ctx?.unit_id ?? '');
  switch (csv) {
    case 'fungus-fuel-injection-war-horde':
    case 'ere-we-go-green-tide':
    case 'mind-mostly-on-the-mission-taktikal-brigade':
      return windowId === W_SELECTED_TO_MOVE && uid !== '' ? [uid] : [];
    case 'stomping-juggernaut-dread-mob':
      return [W_SELECTED_TO_MOVE, W_DECLARES_CHARGE].includes(windowId) && uid !== '' ? [uid] : [];
    case 'readied-brawlers-blitz-brigade':
      return windowId === W_ENDED_NORMAL_MOVE && uid !== '' ? [uid] : [];
    case 'dubious-restraint-taktikal-brigade':
      return [W_PHASE_START, W_PHASE_END].includes(windowId) ? friendlyUnitIds(env.state, player) : [];
    case 'scarper-runt-swarm':
    case 'whirligig-evasion-flyboyz':
      return windowId === W_ENEMY_ENDED_MOVE ? friendlyUnitIds(env.state, player) : [];
    case 'where-dya-fink-youre-going-da-big-hunt':
      return windowId === W_ENEMY_FALL_BACK ? friendlyUnitIds(env.state, player) : [];
    case 'while-their-backs-are-turned-taktikal-brigade':
      return windowId === W_PHASE_END ? friendlyUnitIds(env.state, player) : [];
  }
  return [];
}

function friendlyUnitIds(state: Dict, player: number): string[] {
  const out: string[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (owner(u) !== player) continue;
    if (isAttachedCharacter(u)) continue;
    if (!isOnBattlefield(u, state)) continue;
    out.push(uid);
  }
  return out;
}

function check(env: HookEnv, csv: string, player: number, id: string, windowId: string, ctx: Dict): CodexValidation {
  const name = displayName(csv);
  const st = env.state;
  const u = unit(st, id);
  if (isEmpty(u)) return no(`${name} needs a target unit`);
  if (owner(u) !== player) return no(`${name} must target a unit from your army`);
  if (!isOnBattlefield(u, env.state)) return no(`${name}: that unit is not on the battlefield`);
  const selected = gs(ctx?.unit_id ?? '');
  switch (csv) {
    case 'fungus-fuel-injection-war-horde':
      if (!hasKeyword(u, 'ORKS') || !hasAnyKeyword(u, ['MOUNTED', 'VEHICLE'])) return no(`${name} can only target an ORKS MOUNTED/VEHICLE unit`);
      if (selected !== '' && selected !== id) return no(`${name} must target the unit that was selected to move`);
      break;
    case 'ere-we-go-green-tide':
      if (!hasAnyKeyword(u, ['BOYZ', 'BEAST SNAGGA BOYZ'])) return no(`${name} can only target a BEAST SNAGGA BOYZ/BOYZ unit`);
      if (selected !== '' && selected !== id) return no(`${name} must target the unit that was selected to move`);
      if (windowId === W_SELECTED_TO_MOVE && gs(ctx?.move_type ?? '') !== 'advance') return no(`${name} only affects advance rolls — offered when the unit advances`);
      break;
    case 'stomping-juggernaut-dread-mob':
      if (!hasKeyword(u, 'ORKS') || !hasKeyword(u, 'WALKER')) return no(`${name} can only target an ORKS WALKER unit`);
      if (selected !== '' && selected !== id) return no(`${name} must target the unit that was selected to move / declared the charge`);
      break;
    case 'mind-mostly-on-the-mission-taktikal-brigade':
      if (!hasAnyKeyword(u, KW_BOYZ_KOMMANDOS_STORMBOYZ)) return no(`${name} can only target a BOYZ/KOMMANDOS/STORMBOYZ unit`);
      if (selected !== '' && selected !== id) return no(`${name} must target the unit that was selected to move`);
      if (windowId === W_SELECTED_TO_MOVE && !['advance', 'fall_back'].includes(gs(ctx?.move_type ?? ''))) return no(`${name}: the unit must be selected to make an advance/fall-back move`);
      break;
    case 'dubious-restraint-taktikal-brigade': {
      if (!hasAnyKeyword(u, KW_BOYZ_KOMMANDOS_STORMBOYZ)) return no(`${name} can only target a BOYZ/KOMMANDOS/STORMBOYZ unit`);
      const objs = controlledObjectives(env, id, player);
      if (objs.length === 0) return no(`${name}: that unit is not controlling an objective (that is not already secured)`);
      const sec = gs(ctx?.secondary_id ?? '');
      if (sec !== '' && !objs.includes(sec)) return no(`${name}: ${sec} is not an objective that unit is controlling`);
      break;
    }
    case 'readied-brawlers-blitz-brigade':
      if (!hasKeyword(u, 'WAGON')) return no(`${name} can only target a WAGON unit`);
      if (selected !== '' && selected !== id) return no(`${name} must target the WAGON that ended the normal move`);
      if (assaultDisembarkCandidates(st, id).length === 0) return no(`${name}: no unit embarked within that WAGON can disembark`);
      break;
    case 'scarper-runt-swarm':
    case 'whirligig-evasion-flyboyz': {
      const kw = csv === 'scarper-runt-swarm' ? 'GRETCHIN' : 'DEFFKOPTAS';
      if (!hasKeyword(u, kw)) return no(`${name} can only target a ${kw} unit`);
      if (isAttachedUnitEngaged(env, id)) return no(`${name}: that unit is engaged`);
      const enemyId = gs(ctx?.enemy_unit_id ?? '');
      const enemy = unit(st, enemyId);
      if (windowId !== '' && (isEmpty(enemy) || owner(enemy) === player)) return no(`${name}: no enemy unit has just ended a move`);
      if (enemyId !== '' && !attachedWithin(st, id, enemyId, 8.0)) return no(`${name}: the enemy unit did not end its move within 8" of that unit`);
      break;
    }
    case 'where-dya-fink-youre-going-da-big-hunt': {
      if (!hasKeyword(u, 'BEAST SNAGGA')) return no(`${name} can only target a BEAST SNAGGA unit`);
      const fbId = gs(ctx?.enemy_unit_id ?? '');
      const fb = unit(st, fbId);
      if (windowId !== '' && (isEmpty(fb) || owner(fb) === player)) return no(`${name}: no enemy unit has been selected to fall back`);
      if (fbId !== '' && !unitsEngagedWithEachOther(env, id, fbId)) return no(`${name}: that enemy unit is not engaged with that BEAST SNAGGA unit`);
      break;
    }
    case 'while-their-backs-are-turned-taktikal-brigade':
      if (!hasAnyKeyword(u, KW_BOYZ_KOMMANDOS_STORMBOYZ)) return no(`${name} can only target a BOYZ/KOMMANDOS/STORMBOYZ unit`);
      if (isAttachedUnitEngaged(env, id)) return no(`${name}: that unit is engaged`);
      if (windowId !== '') {
        const engagedStart = arrOr(ctx?.engaged_at_phase_start).map(gs);
        let wasEngaged = false;
        for (const gid of attachedGroupIds(st, id)) if (engagedStart.includes(gid)) wasEngaged = true;
        if (!wasEngaged) return no(`${name}: that unit was not engaged at the start of the phase`);
      }
      break;
    case 'dread-power-dread-mob':
      if (!hasKeyword(u, 'ORKS') || !hasKeyword(u, 'WALKER')) return no(`${name} can only target an ORKS WALKER unit`);
      break;
    case 'delicious-eating-squigs-kult-of-speed':
      if (!hasKeyword(u, 'RUKKATRUKK SQUIGBUGGIES')) return no(`${name} can only target a RUKKATRUKK SQUIGBUGGIES unit`);
      if (deliciousSquigsTargets(st, id, player).length === 0) return no(`${name}: no friendly ORKS INFANTRY unit within 3"`);
      break;
    default:
      return no(`${name} is not yet mechanically implemented`);
  }
  return ok();
}

// ---------------------------------------------------------------------------
// Public geometry / state helpers
// ---------------------------------------------------------------------------

/** 19.01: an Attached unit is engaged when any component is. */
export function isAttachedUnitEngaged(env: HookEnv, unitId: string): boolean {
  for (const gid of attachedGroupIds(env.state, unitId)) if (isEngaged(env, gid)) return true;
  return false;
}

export function isAttachedUnit(state: Dict, unitId: string): boolean {
  return attachedGroupIds(state, unitId).length > 1;
}

function attachedWithin(state: Dict, a: string, b: string, inches: number): boolean {
  for (const ga of attachedGroupIds(state, a)) for (const gb of attachedGroupIds(state, b)) if (withinInches(state, ga, gb, inches)) return true;
  return false;
}

/** OrkCodexMovement.units_engaged_with_each_other(a, b, board): group ids from the live state, unit dicts from `board`. */
export function unitsEngagedWithEachOther(env: HookEnv, a: string, b: string, board: Dict = {}): boolean {
  const st = !isEmpty(dictOr(board)) ? board : env.state;
  const all = units(st);
  for (const ga of attachedGroupIds(env.state, a)) {
    for (const gb of attachedGroupIds(env.state, b)) {
      const ua = dictOr(all[ga]);
      const ub = dictOr(all[gb]);
      if (isEmpty(ua) || isEmpty(ub) || !isAlive(ua) || !isAlive(ub)) continue;
      if (unitsInEngagementRange(env, ua, ub, st)) return true;
    }
  }
  return false;
}

function ffiNormalMoveGain(env: HookEnv, id: string, player: number): boolean {
  const u = unit(env.state, id);
  if (isEmpty(u) || isEngaged(env, id)) return false;
  const m = gf(stats(u).move ?? 0);
  if (m <= 0.0) return false;
  const oc = gi(stats(u).objective_control ?? 0);
  if (oc > 0 && uncontrolledObjectiveWithin(env.state, id, player, m + 2.0 + 3.0) && !uncontrolledObjectiveWithin(env.state, id, player, m + 3.0)) return true;
  if (chargeWorthyMelee(env, id) && enemyWithin(env.state, id, player, m + 2.0 + 7.0) && !enemyWithin(env.state, id, player, m + 7.0)) return true;
  return false;
}

function chargeWorthyMelee(env: HookEnv, id: string): boolean {
  const u = unit(env.state, id);
  if (isEmpty(u)) return false;
  const profiles: Dict = {};
  for (const w of metaWeapons(u)) if (gs(w.type ?? '').toLowerCase() === 'melee') profiles[gs(w.name ?? '')] = w;
  const melee = unitMeleeWeapons(env, id);
  for (const key of Object.keys(melee)) {
    for (const wname of melee[key]) {
      const w = dictOr(profiles[gs(wname)]);
      if (isEmpty(w)) continue;
      const sStr = gs(w.strength ?? '0');
      const aStr = gs(w.attacks ?? '0').toUpperCase();
      const a = isValidInt(aStr) ? gi(aStr) : aStr === 'D3' ? 2 : 3;
      if ((isValidInt(sStr) && gi(sStr) >= 5) || a >= 3) return true;
    }
  }
  return false;
}

function chargeThreat(env: HookEnv, enemyId: string, id: string): boolean {
  if (enemyId === '') return true;
  const e = unit(env.state, enemyId);
  if (isEmpty(e) || !isOnBattlefield(e, env.state)) return false;
  if (!canCharge(env, enemyId)) return false;
  return attachedWithin(env.state, enemyId, id, 12.0);
}

function enemyWithin(state: Dict, id: string, player: number, inches: number): boolean {
  const all = units(state);
  for (const eid of Object.keys(all)) {
    const e = dictOr(all[eid]);
    if (owner(e) === player || !isOnBattlefield(e, state)) continue;
    if (attachedWithin(state, id, eid, inches)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Objectives
// ---------------------------------------------------------------------------

/** OrkCodexMovement.controlled_objectives (public). */
export function controlledObjectives(env: HookEnv, unitId: string, player: number): string[] {
  const out: string[] = [];
  const st = env.state;
  const u = unit(st, unitId);
  if (isEmpty(u) || isBattleShocked(u)) return out;
  const oc = gi(stats(u).objective_control ?? 0);
  if (oc <= 0) return out;
  for (const obj of objectives(st)) {
    const oid = gs(obj.id ?? '');
    if (oid === '') continue;
    if (!objectiveActive(st, oid)) continue;
    if (controllerOf(st, oid) !== player) continue;
    const sec = securedOf(st, oid);
    if (sec.secured && sec.player === player) continue;
    if (unitInRangeOfObjective(st, unitId, obj)) out.push(oid);
  }
  return out;
}

function unitInRangeOfObjective(state: Dict, id: string, obj: Dict): boolean {
  for (const gid of attachedGroupIds(state, id)) {
    for (const m of arrOr(unit(state, gid).models)) {
      if (!aliveM(m) || !placed(m)) continue;
      if (inObjectiveRange(state, dictOr(m), obj)) return true;
    }
  }
  return false;
}

function unitInRangeOfAnyObjective(state: Dict, id: string): boolean {
  for (const obj of objectives(state)) if (unitInRangeOfObjective(state, id, obj)) return true;
  return false;
}

function uncontrolledObjectiveWithin(state: Dict, id: string, player: number, inches: number): boolean {
  for (const obj of objectives(state)) {
    const oid = gs(obj.id ?? '');
    if (controllerOf(state, oid) === player) continue;
    for (const gid of attachedGroupIds(state, id)) {
      for (const m of arrOr(unit(state, gid).models)) {
        if (aliveM(m) && placed(m) && withinInchesOfObjective(state, dictOr(m), obj, inches)) return true;
      }
    }
  }
  return false;
}

/** OrkCodexMovement.objective_label (public). */
export function objectiveLabel(state: Dict, objId: string): string {
  const desig = designation(state, objId);
  let where = '';
  let zone = '';
  for (const obj of objectives(state)) {
    if (gs(obj.id ?? '') === objId) {
      zone = gs(obj.zone ?? '');
      const p = obj.position;
      if (p !== null && typeof p === 'object' && !Array.isArray(p)) where = `${roundi(gf(p.x ?? 0) / 40.0)}", ${roundi(gf(p.y ?? 0) / 40.0)}"`;
      break;
    }
  }
  let label = objId.replaceAll('obj_', '').toUpperCase().replaceAll('_', ' ');
  switch (zone) {
    case 'player1': label += ' [P1]'; break;
    case 'player2': label += ' [P2]'; break;
    case 'no_mans_land': label += ' [NML]'; break;
    case '': break;
    default: label += ` [${zone}]`;
  }
  if (desig !== '') label += ` (${desig})`;
  if (where !== '') label += ` at ${where}`;
  return label;
}

function dubiousRestraintApply(env: HookEnv, id: string, player: number, ctx: Dict): Change[] {
  const objs = controlledObjectives(env, id, player);
  let objId = gs(ctx?.secondary_id ?? '');
  if (objId === '' && objs.length > 0) objId = objs[0];
  if (objId === '' || !objs.includes(objId)) {
    logError(env, `OrkCodexMovement: DUBIOUS RESTRAINT — ${id} controls no objective ${objId}; nothing secured`);
    return [];
  }
  const diffs = secure(env.state, objId, player);
  logInfo(env, `OrkCodexMovement: DUBIOUS RESTRAINT — ${id} secures ${objId} for player ${player}`);
  eventLog(env, player, `DUBIOUS RESTRAINT: ${unitName(env.state, id)} secures ${objectiveLabel(env.state, objId)}`);
  return [...diffs, ...setFlagDiffs([id], FLAG_DUBIOUS_RESTRAINT, objId)];
}

// ---------------------------------------------------------------------------
// Reactive normal moves
// ---------------------------------------------------------------------------

function reactiveMoveApply(env: HookEnv, source: string, id: string, player: number, sixInch: boolean, sixReason: string, ctx: Dict, goal: string): CodexApplyResult {
  let cap = 6.0;
  let roll = 0;
  const uname = unitName(env.state, id);
  if (sixInch) {
    logInfo(env, `OrkCodexMovement: ${source} — ${id} is ${sixReason}: normal move of up to 6"`);
    eventLog(env, player, `${source}: ${uname} (${sixReason}) can make a normal move of up to 6"`);
  } else {
    // GODOT DEFECT U1 (N3): Godot falls back to the unseeded randi_range without a RulesEngine; the engine always has one.
    const rng = makeRng(env);
    roll = rng.rollD6(1)[0];
    cap = roll;
    logInfo(env, `OrkCodexMovement: ${source} — ${id} rolls D6 = ${roll}: normal move of up to ${roll}"`);
    eventLog(env, player, `${source}: ${uname} rolls D6 = ${roll} — normal move of up to ${roll}"`);
  }
  return { diffs: [], followup: { type: 'reactive_normal_move', unit_id: id, max_inches: cap, roll, source, goal, away_from_unit_id: gs(ctx?.enemy_unit_id ?? '') } };
}

// ---------------------------------------------------------------------------
// READIED BRAWLERS
// ---------------------------------------------------------------------------

/** OrkCodexMovement.assault_disembark_candidates (public; MovementPhase). */
export function assaultDisembarkCandidates(state: Dict, transportId: string): string[] {
  const out: string[] = [];
  const t = unit(state, transportId);
  if (isEmpty(t) || !isOnBattlefield(t, state)) return out;
  const tf = flagsOf(t);
  if (gbool(tf.advanced ?? false) || gbool(tf.fell_back ?? false)) return out;
  for (const uid of arrOr(dictOr(t.transport_data).embarked_units)) {
    const u = unit(state, gs(uid));
    if (isEmpty(u) || !isAlive(u)) continue;
    if (gs(u.embarked_in ?? '') !== transportId) continue;
    if (isAttachedCharacter(u)) continue;
    if (gbool(flagsOf(u).embarked_this_phase ?? false)) continue;
    out.push(gs(uid));
  }
  return out;
}

// ---------------------------------------------------------------------------
// WHERE D'YA FINK YOU'RE GOING? (FallBackMove consumers)
// ---------------------------------------------------------------------------

export function whereDyaFinkForcesDesperateEscape(env: HookEnv, unitId: string, board: Dict): boolean {
  const all = units(board);
  const u = dictOr(all[unitId]);
  if (isEmpty(u)) return false;
  const own = owner(u);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (owner(o) === own || !gbool(flagsOf(o)[FLAG_WHERE_DYA_FINK] ?? false)) continue;
    if (unitsEngagedWithEachOther(env, oid, unitId, board)) return true;
  }
  return false;
}

export function whereDyaFinkExtraHazard(env: HookEnv, unitId: string, board: Dict): { count: number; modifier: number } {
  const all = units(board);
  const u = dictOr(all[unitId]);
  if (isEmpty(u) || !whereDyaFinkForcesDesperateEscape(env, unitId, board)) return { count: 0, modifier: 0 };
  if (!hasAnyKeyword(u, ['MONSTER', 'VEHICLE'])) return { count: 0, modifier: 0 };
  const own = owner(u);
  let bsUnits = 0;
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (owner(o) === own || !hasKeyword(o, 'BEAST SNAGGA')) continue;
    if (isAttachedCharacter(o)) continue;
    if (unitsEngagedWithEachOther(env, oid, unitId, board)) bsUnits += 1;
  }
  const shocked = gbool(flagsOf(u).battle_shocked ?? false);
  return { count: 3 * bsUnits, modifier: shocked ? -1 : 0 };
}

function whereDyaFinkScore(state: Dict, enemyId: string): number {
  const e = unit(state, enemyId);
  if (isEmpty(e)) return 0.0;
  let alive = 0;
  for (const m of arrOr(e.models)) if (aliveM(m)) alive += 1;
  const mv = hasAnyKeyword(e, ['MONSTER', 'VEHICLE']);
  const perMw = mv ? 3.0 : 1.0;
  const shocked = isBattleShocked(e);
  let expected = 0.0;
  if (!shocked) expected += (alive / 3.0) * perMw;
  if (mv) {
    const pFail = shocked ? 3.0 / 6.0 : 2.0 / 6.0;
    expected += 3.0 * pFail * 3.0;
  }
  return expected > 0.0 ? 1.0 + expected : 0.0;
}

// ---------------------------------------------------------------------------
// DREAD POWER
// ---------------------------------------------------------------------------

function dreadPowerApply(env: HookEnv, id: string, player: number): Change[] {
  const diffs: Change[] = [];
  for (const gid of attachedGroupIds(env.state, id)) {
    const flags = flagsOf(unit(env.state, gid));
    diffs.push(...setFlagDiffs([gid], 'waaagh_active', true));
    diffs.push(...setFlagDiffs([gid], FLAG_RILED_UP, true));
    diffs.push(...setFlagDiffs([gid], FLAG_DREAD_POWER, true));
    diffs.push(...setFlagDiffs([gid], 'effect_advance_and_charge', true));
    if (!gbool(flags.effect_advance_and_shoot ?? false)) {
      diffs.push(...setFlagDiffs([gid], 'effect_advance_and_shoot', true));
      diffs.push(...setFlagDiffs([gid], FLAG_DREAD_POWER_ADV_SHOOT, true));
    }
    const inv = gi(flags.effect_invuln ?? 0);
    if (inv === 0 || inv > 5) {
      diffs.push(...setFlagDiffs([gid], 'effect_invuln', 5));
      diffs.push(...setFlagDiffs([gid], 'effect_invuln_source', DREAD_POWER_SOURCE));
    }
  }
  logInfo(env, `OrkCodexMovement: DREAD POWER — ${id} is riled up until the start of player ${player}'s next turn (5+ invuln, [ASSAULT], advance and charge)`);
  eventLog(env, player, `DREAD POWER: ${unitName(env.state, id)} is riled up until the start of your next turn (5+ invulnerable save, ranged [ASSAULT], can charge after advancing)`);
  return diffs;
}

function dreadPowerClear(env: HookEnv, group: readonly string[]): Change[] {
  const out: Change[] = [];
  for (const gid of group) {
    const g = unit(env.state, gid);
    if (isEmpty(g)) continue;
    const flags = flagsOf(g);
    if (!gbool(flags[FLAG_DREAD_POWER] ?? false)) continue;
    const own = owner(g);
    const armyWaaagh = waaaghActive(env.state, own) && unitHasWaaaghAbility(g);
    const erase = new Set<string>();
    if (!armyWaaagh) {
      erase.add('waaagh_active');
      erase.add('effect_advance_and_charge');
    }
    if (flags.effect_invuln_source === DREAD_POWER_SOURCE) {
      erase.add('effect_invuln');
      erase.add('effect_invuln_source');
    }
    if (gbool(flags[FLAG_DREAD_POWER_ADV_SHOOT] ?? false)) erase.add('effect_advance_and_shoot');
    erase.add(FLAG_DREAD_POWER_ADV_SHOOT);
    erase.add(FLAG_DREAD_POWER);
    erase.add(FLAG_RILED_UP);
    for (const k of erase) if (has(flags, k)) out.push({ op: 'remove', path: `units.${gid}.flags.${k}` } as Change);
    logInfo(env, `OrkCodexMovement: DREAD POWER expired on ${gid} (army Waaagh! still active: ${armyWaaagh ? 'true' : 'false'})`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// DELICIOUS EATING SQUIGS
// ---------------------------------------------------------------------------

/** OrkCodexMovement.delicious_squigs_targets (public). */
export function deliciousSquigsTargets(state: Dict, buggiesId: string, player: number): string[] {
  const out: string[] = [];
  for (const uid of friendlyUnitIds(state, player)) {
    if (uid === buggiesId) continue;
    const u = unit(state, uid);
    if (!hasKeyword(u, 'ORKS') || !hasKeyword(u, 'INFANTRY')) continue;
    if (attachedWithin(state, buggiesId, uid, 3.0)) out.push(uid);
  }
  return out;
}

function deliciousSquigsApply(env: HookEnv, buggiesId: string, player: number): Change[] {
  const diffs: Change[] = [];
  const summary: string[] = [];
  for (const uid of deliciousSquigsTargets(env.state, buggiesId, player)) {
    const res = healUnitDiffs(env, uid, 3);
    diffs.push(...res.diffs);
    let part = `${unitName(env.state, uid)} ${res.healed + res.revived}`;
    if (res.revived > 0) part += ` (${res.revived} model(s) revived, set up in coherency)`;
    if (res.no_room > 0) part += ` (${res.no_room} revive(s) lost: no legal set-up spot)`;
    summary.push(part);
    logInfo(env, `OrkCodexMovement: DELICIOUS EATING SQUIGS — ${uid} heals ${res.healed} wound(s), revives ${res.revived} model(s), ${res.no_room} revive(s) without a legal spot`);
  }
  eventLog(env, player, `DELICIOUS EATING SQUIGS (${unitName(env.state, buggiesId)}): units heal 3 wounds — ${summary.length > 0 ? summary.join(', ') : 'none'}`);
  return diffs;
}

/** OrkCodexMovement.delicious_squigs_preview (public; Main shows it to a human). */
export function deliciousSquigsPreview(env: HookEnv, buggiesId: string, player: number): Dict[] {
  return deliciousSquigsTargets(env.state, buggiesId, player).map((uid) => {
    const res = healUnitDiffs(env, uid, 3);
    return { unit_id: uid, healed: res.healed, revived: res.revived, no_room: res.no_room, placements: res.placements };
  });
}

function healableWounds(state: Dict, id: string): number {
  let n = 0;
  for (const gid of attachedGroupIds(state, id)) {
    const g = unit(state, gid);
    const isChar = hasKeyword(g, 'CHARACTER');
    for (const m of arrOr(g.models).map(dictOr)) {
      if (aliveM(m)) n += Math.max(0, gi(m.wounds ?? 1) - gi(m.current_wounds ?? m.wounds ?? 1));
      else if (!isChar) n += 1;
    }
  }
  return n;
}

interface Sim {
  uid: string;
  idx: number;
  alive: boolean;
  cur: number;
  max: number;
  char: boolean;
  touched: boolean;
  pos: V | null;
  unplaceable: boolean;
}

export interface HealResult {
  diffs: Change[];
  healed: number;
  revived: number;
  no_room: number;
  placements: Array<{ unit_id: string; model_id: string; position: V }>;
}

/** OrkCodexMovement.heal_unit_diffs(unit_id, amount) (02.02.04 heal; 01.02.03 revive set-up). */
export function healUnitDiffs(env: HookEnv, unitId: string, amount: number): HealResult {
  const sim: Sim[] = [];
  const group = attachedGroupIds(env.state, unitId);
  for (const gid of group) {
    const g = unit(env.state, gid);
    const isChar = hasKeyword(g, 'CHARACTER');
    const models = arrOr(g.models).map(dictOr);
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      sim.push({ uid: gid, idx: i, alive: gbool(m.alive ?? true), cur: gi(m.current_wounds ?? m.wounds ?? 1), max: gi(m.wounds ?? 1), char: isChar, touched: false, pos: null, unplaceable: false });
    }
  }
  let healed = 0;
  let revived = 0;
  let noRoom = 0;
  const placedRevives: Array<{ uid: string; idx: number; pos: V }> = [];
  const placements: HealResult['placements'] = [];
  for (let n = 0; n < amount; n++) {
    let done = false;
    for (const s of sim) {
      if (s.alive && s.cur < s.max) {
        s.cur += 1;
        s.touched = true;
        healed += 1;
        done = true;
        break;
      }
    }
    if (done) continue;
    let hadCandidate = false;
    for (const s of sim) {
      if (s.alive || s.char || s.unplaceable) continue;
      hadCandidate = true;
      const spot = revivePosition(env, group, s.uid, s.idx, placedRevives);
      if (spot === null) {
        s.unplaceable = true;
        noRoom += 1;
        logInfo(env, `OrkCodexMovement: revive — no legal set-up spot for ${s.uid} model ${s.idx} (01.02.03); not revived`);
        continue;
      }
      s.alive = true;
      s.cur = 1;
      s.touched = true;
      s.pos = spot;
      placedRevives.push({ uid: s.uid, idx: s.idx, pos: spot });
      const mdl = dictOr(arrOr(unit(env.state, s.uid).models)[s.idx]);
      placements.push({ unit_id: s.uid, model_id: gs(has(mdl, 'id') ? mdl.id : s.idx), position: spot });
      revived += 1;
      done = true;
      break;
    }
    if (!done) {
      if (hadCandidate) continue;
      break;
    }
  }
  const diffs: Change[] = [];
  for (const s of sim) {
    if (!s.touched) continue;
    diffs.push({ op: 'set', path: `units.${s.uid}.models.${s.idx}.current_wounds`, value: s.cur } as Change);
    if (s.pos !== null) diffs.push({ op: 'set', path: `units.${s.uid}.models.${s.idx}.position`, value: { x: s.pos.x, y: s.pos.y } } as Change);
    diffs.push({ op: 'set', path: `units.${s.uid}.models.${s.idx}.alive`, value: s.alive } as Change);
  }
  return { diffs, healed, revived, no_room: noRoom, placements };
}

const vpos = (m: Dict): V => {
  const p = m.position;
  if (p !== null && typeof p === 'object') return vec(gf(p.x ?? 0.0), gf(p.y ?? 0.0));
  return { x: 0, y: 0 };
};
const withPos = (m: Dict, p: V): Dict => ({ ...m, position: { x: p.x, y: p.y } });

function revivePosition(env: HookEnv, group: readonly string[], uid: string, idx: number, placedRevives: ReadonlyArray<{ uid: string; idx: number; pos: V }>): V | null {
  const all = units(env.state);
  const model = cloneValue(dictOr(arrOr(dictOr(all[uid]).models)[idx])) as Dict;
  // GODOT DEFECT RULE-MOVE-END (copied): INFANTRY and the like may move through walls, so Godot sets them up in one. 13.06.01: no model may stand there.
  const kws = godotDefect(env.ctx, 'RULE-MOVE-END') ? arrOr(dictOr(dictOr(all[uid]).meta).keywords) : [];
  const anchors: Dict[] = [];
  for (const gid of group) {
    const gu = dictOr(all[gid]);
    if (!isOnBattlefield(gu, env.state) || !startedPhaseOnBattlefield(env.state, gu)) continue;
    for (const m of arrOr(gu.models).map(dictOr)) if (aliveM(m) && placed(m)) anchors.push(m);
  }
  if (anchors.length === 0) return null;
  const others: Dict[] = [];
  const enemyFree: Dict[] = [];
  const myOwner = owner(dictOr(all[uid]));
  for (const ouid of Object.keys(all)) {
    const ou = dictOr(all[ouid]);
    if (!isOnBattlefield(ou, env.state)) continue;
    const isEnemy = owner(ou) !== myOwner;
    let engagedAlready = false;
    if (isEnemy) {
      for (const em of arrOr(ou.models).map(dictOr)) {
        if (!aliveM(em) || !placed(em)) continue;
        for (const am of anchors) {
          if (inEngagementRange(geomModel(am), geomModel(em))) {
            engagedAlready = true;
            break;
          }
        }
        if (engagedAlready) break;
      }
    }
    for (const om of arrOr(ou.models).map(dictOr)) {
      if (aliveM(om) && placed(om)) {
        others.push(om);
        if (isEnemy && !engagedAlready) enemyFree.push(om);
      }
    }
  }
  for (const p of placedRevives) {
    const pm = cloneValue(dictOr(arrOr(dictOr(all[p.uid]).models)[p.idx])) as Dict;
    others.push({ ...withPos(pm, p.pos), alive: true });
  }
  const deathPos = placed(model) && typeof model.position === 'object' ? vpos(model) : null;
  const ref = deathPos !== null ? deathPos : vpos(anchors[0]);
  const rM = baseExtentPx(model);
  const candidates: V[] = [];
  if (deathPos !== null) candidates.push(deathPos);
  for (const gapIn of [0.3, 0.9, 1.5]) {
    const ring: V[] = [];
    for (const am of anchors) {
      const c = vpos(am);
      const rA = baseExtentPx(am);
      const dist = rA + rM + gapIn * 40.0;
      for (let k = 0; k < 24; k++) {
        const ang = (2 * Math.PI * k) / 24.0;
        ring.push(add(c, mulS(vec(Math.cos(ang), Math.sin(ang)), dist)));
      }
    }
    const keyed = ring.map((v, i) => ({ v, i, d: distSq(v, ref) }));
    keyed.sort((a, b) => (a.d < b.d ? -1 : b.d < a.d ? 1 : a.i - b.i));
    candidates.push(...keyed.map((e) => e.v));
  }
  const othersG = others.map((o) => geomModel(o));
  const rot = has(model, 'rotation') ? gf(model.rotation) : 0;
  for (const cand of candidates) {
    const test: Dict = { ...cloneValue(model), position: { x: cand.x, y: cand.y }, alive: true };
    if (modelOutsideBoard(cand, test, env.state)) continue;
    if (overlapsAny(geomModel(test), othersG)) continue;
    if (modelOverlapsAnyWall(env.ctx, env.state as never, test, cand, rot, kws)) continue;
    let nearAnchor = false;
    for (const am of anchors) {
      if (isWithinCoherency(geomModel(test), geomModel(am))) {
        nearAnchor = true;
        break;
      }
    }
    if (!nearAnchor) continue;
    let engagesNew = false;
    for (const em of enemyFree) {
      if (inEngagementRange(geomModel(test), geomModel(em))) {
        engagesNew = true;
        break;
      }
    }
    if (engagesNew) continue;
    const components: Array<{ unit_id: string; models: Dict[] }> = [];
    for (const gid of group) {
      const ms = cloneValue(arrOr(dictOr(all[gid]).models)) as Dict[];
      for (const p of placedRevives) {
        if (p.uid === gid) {
          ms[p.idx].position = { x: p.pos.x, y: p.pos.y };
          ms[p.idx].alive = true;
        }
      }
      if (gid === uid) ms[idx] = test;
      components.push({ unit_id: gid, models: ms });
    }
    if (!attachedCoherencyOffenders(components, oneGroup(env.state)).coherent) continue;
    return cand;
  }
  return null;
}

function startedPhaseOnBattlefield(state: Dict, u: Dict): boolean {
  if (gbool(u.disembarked_this_phase ?? false)) return false;
  const arrived = gi(u.arrived_from_reserves_turn ?? -1);
  if (arrived > 0 && arrived === battleRound(state) && currentPhase(state) === PHASE_MOVEMENT) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Handler API
// ---------------------------------------------------------------------------

function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = csvOf(strat);
  const out: Dict[] = [];
  for (const uid of candidateUnits(env, csv, player, windowId, ctx)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    const extra: Dict = {};
    if (csv === 'dubious-restraint-taktikal-brigade') {
      const objs = controlledObjectives(env, uid, player);
      if (objs.length > 1) {
        extra.secondary = { kind: 'objective', prompt: 'DUBIOUS RESTRAINT — select the objective to secure', options: objs.map((oid) => ({ id: oid, label: objectiveLabel(env.state, oid) })) };
      } else if (objs.length === 1) {
        extra.label = `${unitName(env.state, uid)} (secure ${objectiveLabel(env.state, objs[0])})`;
      }
    }
    out.push(targetEntry(env.state, uid, extra));
  }
  return out;
}

function validate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  const csv = csvOf(strat);
  if (!IDS.includes(csv)) return no(`${gs(strat?.name ?? '?')} is not yet mechanically implemented`);
  const windowId = gs(ctx?.window_id ?? '');
  if (id === '') {
    if (['dread-power-dread-mob', 'delicious-eating-squigs-kult-of-speed'].includes(csv)) {
      for (const uid of Object.keys(units(env.state))) if (check(env, csv, player, uid, windowId, ctx).ok) return ok();
      return no(`${gs(strat?.name ?? '?')}: no eligible unit`);
    }
    return no(`${gs(strat?.name ?? '?')} needs a target unit`);
  }
  return check(env, csv, player, id, windowId, ctx);
}

function apply(env: HookEnv, strat: Dict, id: string, ctx: Dict): CodexApplyResult {
  const csv = csvOf(strat);
  const u = unit(env.state, id);
  const player = owner(u);
  const group = attachedGroupIds(env.state, id);
  const uname = unitName(env.state, id);
  switch (csv) {
    case 'fungus-fuel-injection-war-horde':
      logInfo(env, `OrkCodexMovement: FUNGUS-FUEL INJECTION — ${strArr(group)} has +2" M until the end of the phase`);
      eventLog(env, player, `FUNGUS-FUEL INJECTION: ${uname} has +2" M this phase`);
      return setFlagDiffs(group, FLAG_PLUS_MOVE, 2);
    case 'ere-we-go-green-tide':
      logInfo(env, `OrkCodexMovement: 'ERE WE GO — ${strArr(group)} has +2 to advance rolls until the end of the phase`);
      eventLog(env, player, `'ERE WE GO: ${uname} has +2 to advance rolls this phase`);
      return setFlagDiffs(group, FLAG_ERE_WE_GO, 2);
    case 'stomping-juggernaut-dread-mob':
      logInfo(env, `OrkCodexMovement: STOMPING JUGGERNAUT — ${strArr(group)} has MOBILE until the end of the phase`);
      eventLog(env, player, `STOMPING JUGGERNAUT: ${uname} has MOBILE (moves through dense terrain) this phase`);
      return setFlagDiffs(group, FLAG_MOBILE, true);
    case 'mind-mostly-on-the-mission-taktikal-brigade':
      logInfo(env, `OrkCodexMovement: MIND MOSTLY ON THE MISSION — ${strArr(group)}'s ${gs(ctx?.move_type ?? '?')} move does not stop it starting an action`);
      eventLog(env, player, `MIND MOSTLY ON THE MISSION: ${uname}'s ${gs(ctx?.move_type ?? '').replaceAll('_', '-')} move does not prevent it from starting an action`);
      return setFlagDiffs(group, FLAG_MIND_ON_MISSION, true);
    case 'dubious-restraint-taktikal-brigade':
      return dubiousRestraintApply(env, id, player, ctx);
    case 'readied-brawlers-blitz-brigade':
      logInfo(env, `OrkCodexMovement: READIED BRAWLERS — units embarked in ${id} can make an assault disembark move`);
      eventLog(env, player, `READIED BRAWLERS: units embarked within ${uname} can make an assault disembark move`);
      return { diffs: setFlagDiffs([id], FLAG_READIED_BRAWLERS, true), followup: { type: 'assault_disembark', transport_id: id, source: 'READIED BRAWLERS' } };
    case 'scarper-runt-swarm':
      return reactiveMoveApply(env, 'SCARPER!', id, player, isAttachedUnit(env.state, id), 'attached unit', ctx, 'away');
    case 'whirligig-evasion-flyboyz':
      return reactiveMoveApply(env, 'WHIRLIGIG EVASION', id, player, isRiledUp(u), 'riled up', ctx, 'away');
    case 'where-dya-fink-youre-going-da-big-hunt':
      logInfo(env, `OrkCodexMovement: WHERE D'YA FINK YOU'RE GOING? — enemies engaged with ${strArr(group)} must Desperate Escape this phase`);
      eventLog(env, player, `WHERE D'YA FINK YOU'RE GOING?: enemy units engaged with ${uname} must use the desperate escape mode`);
      return setFlagDiffs(group, FLAG_WHERE_DYA_FINK, true);
    case 'while-their-backs-are-turned-taktikal-brigade':
      logInfo(env, `OrkCodexMovement: WHILE THEIR BACKS ARE TURNED — ${id} can make a normal move of up to 6"`);
      eventLog(env, player, `WHILE THEIR BACKS ARE TURNED: ${uname} can make a normal move of up to 6"`);
      return { diffs: [], followup: { type: 'reactive_normal_move', unit_id: id, max_inches: 6.0, roll: 0, source: 'WHILE THEIR BACKS ARE TURNED', goal: 'objective' } };
    case 'dread-power-dread-mob':
      return dreadPowerApply(env, id, player);
    case 'delicious-eating-squigs-kult-of-speed':
      return deliciousSquigsApply(env, id, player);
  }
  logError(env, `OrkCodexMovement: apply() called for unimplemented ${csv}`);
  return [];
}

function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const st = env.state;
  const group = attachedGroupIds(st, unitId);
  switch (csvOf(strat)) {
    case 'fungus-fuel-injection-war-horde':
      logInfo(env, `OrkCodexMovement: FUNGUS-FUEL INJECTION expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_PLUS_MOVE]);
    case 'ere-we-go-green-tide':
      logInfo(env, `OrkCodexMovement: 'ERE WE GO expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_ERE_WE_GO]);
    case 'stomping-juggernaut-dread-mob':
      logInfo(env, `OrkCodexMovement: STOMPING JUGGERNAUT (MOBILE) expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_MOBILE]);
    case 'mind-mostly-on-the-mission-taktikal-brigade':
      logInfo(env, `OrkCodexMovement: MIND MOSTLY ON THE MISSION expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_MIND_ON_MISSION]);
    case 'dubious-restraint-taktikal-brigade':
      return eraseFlags(st, group, [FLAG_DUBIOUS_RESTRAINT]);
    case 'readied-brawlers-blitz-brigade':
      return eraseFlags(st, [unitId], [FLAG_READIED_BRAWLERS]);
    case 'where-dya-fink-youre-going-da-big-hunt':
      logInfo(env, `OrkCodexMovement: WHERE D'YA FINK YOU'RE GOING? expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_WHERE_DYA_FINK]);
    case 'dread-power-dread-mob':
      return dreadPowerClear(env, group);
  }
  return [];
}

function aiScore(env: HookEnv, strat: Dict, player: number, id: string, windowId: string, ctx: Dict): number {
  const csv = csvOf(strat);
  const u = unit(env.state, id);
  if (isEmpty(u)) return 0.0;
  const cp = playerCp(env.state, player);
  switch (csv) {
    case 'fungus-fuel-injection-war-horde':
    case 'ere-we-go-green-tide':
      if (cp < 2) return 0.0;
      if (gs(ctx?.move_type ?? '') === 'advance') return 2.5;
      if (csv === 'fungus-fuel-injection-war-horde' && gs(ctx?.move_type ?? '') === 'normal') return ffiNormalMoveGain(env, id, player) ? 2.5 : 0.0;
      return 0.0;
    case 'stomping-juggernaut-dread-mob':
    case 'mind-mostly-on-the-mission-taktikal-brigade':
      return 0.0;
    case 'dubious-restraint-taktikal-brigade':
      if (windowId !== W_PHASE_END || cp < 2) return 0.0;
      return controlledObjectives(env, id, player).length > 0 ? 2.5 : 0.0;
    case 'readied-brawlers-blitz-brigade':
      if (cp < 2 || assaultDisembarkCandidates(env.state, id).length === 0) return 0.0;
      return enemyWithin(env.state, id, player, 12.0) ? 2.5 : 0.0;
    case 'scarper-runt-swarm':
    case 'whirligig-evasion-flyboyz':
      if (unitInRangeOfAnyObjective(env.state, id)) return 0.0;
      return chargeThreat(env, gs(ctx?.enemy_unit_id ?? ''), id) ? 2.0 : 0.0;
    case 'where-dya-fink-youre-going-da-big-hunt':
      return whereDyaFinkScore(env.state, gs(ctx?.enemy_unit_id ?? ''));
    case 'while-their-backs-are-turned-taktikal-brigade':
      return uncontrolledObjectiveWithin(env.state, id, player, 9.0) ? 2.2 : 0.0;
    case 'dread-power-dread-mob':
      if (isRiledUp(u) || cp < 2) return 0.0;
      return 2.5;
    case 'delicious-eating-squigs-kult-of-speed': {
      let healable = 0;
      for (const iid of deliciousSquigsTargets(env.state, id, player)) healable += Math.min(3, healableWounds(env.state, iid));
      return healable;
    }
  }
  return 0.0;
}

export const MOVEMENT_GROUP: CodexStratagemGroup = {
  ...REG,
  // Every row Godot implements is ported (dispatcher guard: a Godot-implemented row missing here raises UnportedRuleError).
  ported: ["fungus-fuel-injection-war-horde", "ere-we-go-green-tide", "stomping-juggernaut-dread-mob", "mind-mostly-on-the-mission-taktikal-brigade", "dubious-restraint-taktikal-brigade", "readied-brawlers-blitz-brigade", "scarper-runt-swarm", "whirligig-evasion-flyboyz", "where-dya-fink-youre-going-da-big-hunt", "while-their-backs-are-turned-taktikal-brigade", "dread-power-dread-mob", "delicious-eating-squigs-kult-of-speed"],
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost: () => -1,
  allowsBattleShockedTarget: () => false,
  aiScore,
};

/** float32 helper re-export for tests. */
export const _f32 = f;
