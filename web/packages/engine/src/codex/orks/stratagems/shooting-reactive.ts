// OrkCodexShootingReactive.gd (780 lines): GRAB IT (unit_has_shot), HULKING
// BRUTES / SPEEDIEST FREEKS / GROT SHIELDS (enemy_targets_unit_shooting),
// GUN-CRAZY SHOW-OFFS / GOADED INTO ACTION (enemy_has_shot). Follow-ups:
// reactive_normal_move (GRAB IT), shoot (GUN-CRAZY SHOW-OFFS), surge_move
// (GOADED INTO ACTION).

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import { GROUPS } from '../stratagem-groups.ts';
import { attachedGroupIds, hasAnyKeyword, hasKeyword, isOnBattlefield, isRiledUp, points, setFlagDiffs, targetEntry, unit, unitDistanceInchesById, unitName, units, withinInches } from '../../common.ts';
import { currentPositions, groupCoherent, solveReactiveMove, surgeTarget } from '../../../rules/reactive-move.ts';
import { gdFormat } from '../../../compat/format.ts';
import {
  aliveCount,
  aliveM,
  arrOr,
  dictOr,
  gapToObjectiveRangePx,
  gf,
  gi,
  gs,
  hasMeleeWeapons,
  has,
  isEmpty,
  isEngaged,
  isTorrent,
  isValidFloat,
  isValidInt,
  logError,
  logInfo,
  metaWeapons,
  moveEnv,
  objectives,
  owner,
  placed,
  unitMeleeWeapons,
  unitWeapons,
  weaponProfile,
  weaponsInRange,
} from './deps.ts';
import type { Dict } from './deps.ts';
import { eraseFlags } from './fight.ts';

const REG = GROUPS.find((g) => g.name === 'OrkCodexShootingReactive')!;

const FLAG_HULKING_BRUTES = 'ork11e_hulking_brutes';
const FLAG_SPEEDIEST_FREEKS = 'ork11e_speediest_freeks';
const FLAG_GROT_SHIELDS = 'ork11e_grot_shields';
const FLAG_GROT_SHIELDS_SOURCE = 'ork11e_grot_shields_source';
const FLAG_GRAB_IT_NO_CHARGE = 'ork11e_grab_it_no_charge';
const HULKING_BRUTES_UPGRADE = 'all_ranged';
const GRAB_IT_MOVE_INCHES = 6.0;
const GROT_SHIELDS_RANGE_INCHES = 3.0;
const GRAB_IT_KEYWORDS = ['BREAKA BOYZ', 'FLASH GITZ', 'TANKBUSTAS'];
const GUN_CRAZY_KEYWORDS = ['FLASH GITZ', 'TANKBUSTAS'];
const GRAB_IT_CHARGE_THREAT_INCHES = 12.0;

const csvOf = (strat: Dict): string => gs(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const ok = (): CodexValidation => ({ ok: true, reason: '' });
const strArr = (a: readonly string[]): string => `[${a.map((s) => `"${s}"`).join(', ')}]`;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function headOf(state: Dict, id: string): string {
  if (id === '') return '';
  const g = attachedGroupIds(state, id);
  return g.length > 0 ? g[0] : id;
}

function groupIn(state: Dict, id: string, ids: unknown): boolean {
  if (!Array.isArray(ids)) return false;
  const list = ids.map(gs);
  for (const gid of attachedGroupIds(state, id)) if (list.includes(gid)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// HULKING BRUTES / SPEEDIEST FREEKS
// ---------------------------------------------------------------------------

function targetedUnitEntries(env: HookEnv, strat: Dict, player: number, ctx: Dict, withUpgrade: boolean): Dict[] {
  const out: Dict[] = [];
  for (const tid of arrOr(ctx?.target_unit_ids)) {
    const uid = gs(tid);
    if (!validate(env, strat, player, uid, ctx).ok) continue;
    const extra: Dict = {};
    if (withUpgrade) extra.variants = [{ id: HULKING_BRUTES_UPGRADE, label: '+1CP: -1 to wound vs ALL ranged attacks', cp_cost: gi(strat?.cp_cost ?? 1) + 1 }];
    out.push(targetEntry(env.state, uid, extra));
  }
  return out;
}

function targetedValidate(env: HookEnv, sname: string, keywords: string[], kwText: string, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no(`${sname} needs a target unit`);
  if (owner(u) !== player) return no(`${sname} must target a unit from your army`);
  if (!hasAnyKeyword(u, keywords)) return no(`${sname} can only target a ${kwText} unit`);
  if (!isOnBattlefield(u, env.state)) return no(`${sname}: that unit is not on the battlefield`);
  if (has(dictOr(ctx), 'target_unit_ids') && !groupIn(env.state, id, ctx.target_unit_ids ?? [])) return no(`${sname} must target the unit the enemy unit targeted`);
  return ok();
}

// ---------------------------------------------------------------------------
// GROT SHIELDS
// ---------------------------------------------------------------------------

function isShieldable(state: Dict, u: Dict, player: number): boolean {
  return !isEmpty(u) && owner(u) === player && hasKeyword(u, 'ORKS') && hasKeyword(u, 'INFANTRY') && !hasKeyword(u, 'GRETCHIN') && isOnBattlefield(u, state);
}

function grotShieldsCandidates(env: HookEnv, player: number, gretchinId: string, ctx: Dict): string[] {
  const out: string[] = [];
  for (const tid of arrOr(ctx?.target_unit_ids)) {
    const pid = gs(tid);
    if (pid === gretchinId || out.includes(pid)) continue;
    if (!isShieldable(env.state, unit(env.state, pid), player)) continue;
    if (attachedWithin(env.state, gretchinId, pid, GROT_SHIELDS_RANGE_INCHES)) out.push(pid);
  }
  return out;
}

export function attachedWithin(state: Dict, a: string, b: string, inches: number): boolean {
  for (const ga of attachedGroupIds(state, a)) for (const gb of attachedGroupIds(state, b)) if (withinInches(state, ga, gb, inches)) return true;
  return false;
}

function grotShieldsTargets(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  const all = units(env.state);
  for (const gid of Object.keys(all)) {
    const g = dictOr(all[gid]);
    if (owner(g) !== player || !hasKeyword(g, 'GRETCHIN') || !isOnBattlefield(g, env.state)) continue;
    const options = grotShieldsCandidates(env, player, gid, ctx);
    if (options.length === 0) continue;
    const extra: Dict = {};
    if (options.length > 1) {
      extra.secondary = { kind: 'unit', prompt: 'GROT SHIELDS: which ORKS INFANTRY unit do the Gretchin shield?', options: options.map((pid) => ({ id: pid, label: unitName(env.state, pid) })) };
    } else {
      extra.label = `${unitName(env.state, gid)} (shield ${unitName(env.state, options[0])})`;
    }
    out.push(targetEntry(env.state, gid, extra));
  }
  return out;
}

function grotShieldsProtectedId(env: HookEnv, player: number, gretchinId: string, ctx: Dict): string {
  const sec = gs(ctx?.secondary_id ?? '');
  if (sec !== '') return sec;
  let best = '';
  let bestPts = -1.0;
  for (const pid of grotShieldsCandidates(env, player, gretchinId, ctx)) {
    if (unitValue(env.state, pid) > bestPts) {
      bestPts = unitValue(env.state, pid);
      best = pid;
    }
  }
  return best;
}

function grotShieldsValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const g = unit(env.state, id);
  if (isEmpty(g)) return no('GROT SHIELDS needs a GRETCHIN unit');
  if (owner(g) !== player) return no('GROT SHIELDS must target a unit from your army');
  if (!hasKeyword(g, 'GRETCHIN')) return no('GROT SHIELDS must target a GRETCHIN unit');
  if (!isOnBattlefield(g, env.state)) return no('GROT SHIELDS: that GRETCHIN unit is not on the battlefield');
  if (!has(dictOr(ctx), 'target_unit_ids')) return no('GROT SHIELDS is used when an enemy unit targets a friendly ORKS INFANTRY unit');
  const options = grotShieldsCandidates(env, player, id, ctx);
  if (options.length === 0) return no('GROT SHIELDS: no targeted ORKS INFANTRY unit (excluding GRETCHIN) within 3" of that GRETCHIN unit');
  const protectedId = grotShieldsProtectedId(env, player, id, ctx);
  if (!options.includes(protectedId)) return no(`GROT SHIELDS: ${protectedId} is not a targeted ORKS INFANTRY unit within 3" of the Gretchin`);
  return ok();
}

function grotShieldsApply(env: HookEnv, gretchinId: string, ctx: Dict): Change[] {
  const player = owner(unit(env.state, gretchinId));
  const protectedId = grotShieldsProtectedId(env, player, gretchinId, ctx);
  const attacker = gs(ctx?.attacker_unit_id ?? '');
  const attackerIds = attacker !== '' ? attachedGroupIds(env.state, attacker) : [];
  const shield = { gretchin_unit_id: gretchinId, attacker_unit_ids: attackerIds, player };
  const diffs = setFlagDiffs(attachedGroupIds(env.state, protectedId), FLAG_GROT_SHIELDS, shield);
  diffs.push(...setFlagDiffs([gretchinId], FLAG_GROT_SHIELDS_SOURCE, protectedId));
  logInfo(env, `OrkCodexShootingReactive: GROT SHIELDS — ${gretchinId} shields ${protectedId} from ${strArr(attackerIds)}'s ranged attacks this phase`);
  return diffs;
}

// ---------------------------------------------------------------------------
// GRAB IT
// ---------------------------------------------------------------------------

/** OrkCodexShootingReactive.objective_range_gap_inches (public: ShootingPhase / AI). */
export function objectiveRangeGapInches(state: Dict, unitId: string): number {
  let best = Infinity;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of arrOr(unit(state, gid).models)) {
      if (!aliveM(m) || !placed(m)) continue;
      for (const obj of objectives(state)) best = Math.min(best, gapToObjectiveRangePx(state, dictOr(m), obj) / 40.0);
    }
  }
  return best;
}

function grabItValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('GRAB IT needs a target unit');
  if (owner(u) !== player) return no('GRAB IT must target a unit from your army');
  if (!hasAnyKeyword(u, GRAB_IT_KEYWORDS)) return no('GRAB IT can only target a BREAKA BOYZ/FLASH GITZ/TANKBUSTAS unit');
  if (!isOnBattlefield(u, env.state)) return no('GRAB IT: that unit is not on the battlefield');
  const shooter = gs(ctx?.unit_id ?? '');
  if (shooter !== '' && headOf(env.state, shooter) !== headOf(env.state, id)) return no('GRAB IT must target the unit that has just shot');
  if (isEngaged(env, id)) return no('GRAB IT: the unit must be unengaged');
  if (objectiveRangeGapInches(env.state, id) > GRAB_IT_MOVE_INCHES + 0.001) return no('GRAB IT: no objective can be reached with a 6" move');
  return ok();
}

// ---------------------------------------------------------------------------
// GUN-CRAZY SHOW-OFFS / GOADED INTO ACTION
// ---------------------------------------------------------------------------

function postShotEntries(env: HookEnv, strat: Dict, player: number, ctx: Dict, candidateIds: unknown): Dict[] {
  const out: Dict[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(candidateIds)) return out;
  for (const cid of candidateIds) {
    const uid = headOf(env.state, gs(cid));
    if (uid === '' || seen.has(uid)) continue;
    seen.add(uid);
    if (validate(env, strat, player, uid, ctx).ok) out.push(targetEntry(env.state, uid));
  }
  return out;
}

function goadedEntries(env: HookEnv, entries: Dict[]): Dict[] {
  const out: Dict[] = [];
  for (const e of entries) {
    const uid = gs(e.unit_id ?? '');
    if (uid === '') {
      out.push(e);
      continue;
    }
    const board = env.state;
    if (groupCoherent(uid, board)) {
      out.push(e);
      continue;
    }
    const origin = currentPositions(uid, board);
    const target = gs(surgeTarget(uid, board));
    const best = target !== '' ? solveReactiveMove(moveEnv(env), 'surge', uid, origin, 6.0, { surge_target: target }, board) : {};
    if (Object.keys(best).length === 0) {
      logInfo(env, `OrkCodexShootingReactive: GOADED INTO ACTION not offered for ${uid} — out of coherency and no surge of up to 6" can restore it`);
      continue;
    }
    e.label = `${unitName(env.state, uid)} (out of coherency — the surge must restore it)`;
    out.push(e);
  }
  return out;
}

function gunCrazyValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('GUN-CRAZY SHOW-OFFS needs a target unit');
  if (owner(u) !== player) return no('GUN-CRAZY SHOW-OFFS must target a unit from your army');
  if (!hasAnyKeyword(u, GUN_CRAZY_KEYWORDS)) return no('GUN-CRAZY SHOW-OFFS can only target a FLASH GITZ/TANKBUSTAS unit');
  if (!isOnBattlefield(u, env.state)) return no('GUN-CRAZY SHOW-OFFS: that unit is not on the battlefield');
  if (!groupIn(env.state, id, ctx?.hit_unit_ids ?? [])) return no("GUN-CRAZY SHOW-OFFS: that unit was not hit by the enemy unit's attacks");
  const attacker = headOf(env.state, gs(ctx?.attacker_unit_id ?? ''));
  const a = unit(env.state, attacker);
  if (isEmpty(a) || !isOnBattlefield(a, env.state) || owner(a) === player) return no('GUN-CRAZY SHOW-OFFS: the enemy unit that shot is no longer on the battlefield');
  if (isEngaged(env, id)) return no('GUN-CRAZY SHOW-OFFS: normal shooting needs an unengaged unit');
  if (gunCrazyWeaponsInRange(env, id, attacker).length === 0) return no(`GUN-CRAZY SHOW-OFFS: no ranged weapon of that unit can target ${unitName(env.state, attacker)}`);
  return ok();
}

/** OrkCodexShootingReactive.gun_crazy_weapons_in_range (public). */
export function gunCrazyWeaponsInRange(env: HookEnv, shooterId: string, targetId: string): string[] {
  return weaponsInRange(env, shooterId, targetId);
}

function goadedValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('GOADED INTO ACTION needs a target unit');
  if (owner(u) !== player) return no('GOADED INTO ACTION must target a unit from your army');
  if (!hasKeyword(u, 'BEAST SNAGGA')) return no('GOADED INTO ACTION can only target a BEAST SNAGGA unit');
  if (!isOnBattlefield(u, env.state)) return no('GOADED INTO ACTION: that unit is not on the battlefield');
  if (!groupIn(env.state, id, ctx?.wounded_unit_ids ?? [])) return no("GOADED INTO ACTION: that unit did not lose a wound to the enemy unit's attacks");
  if (isEngaged(env, id)) return no('GOADED INTO ACTION: the unit must be unengaged');
  return ok();
}

// ---------------------------------------------------------------------------
// AI scoring
// ---------------------------------------------------------------------------

function unitValue(state: Dict, id: string): number {
  const u = unit(state, id);
  return !isEmpty(u) ? points(u) : 0.0;
}

function attackerRangedStrengths(state: Dict, attackerId: string): number[] {
  const out: number[] = [];
  if (attackerId === '') return out;
  for (const gid of attachedGroupIds(state, attackerId)) {
    for (const w of metaWeapons(unit(state, gid))) {
      if (gs(w.type ?? '').toLowerCase() !== 'ranged') continue;
      const s = gs(w.strength ?? '0');
      out.push(isValidInt(s) ? gi(s) : 0);
    }
  }
  return out;
}

function hulkingBrutesScore(env: HookEnv, id: string, ctx: Dict): number {
  const u = unit(env.state, id);
  if (isEmpty(u)) return 0.0;
  const t = gi(gf(gs(dictOr(dictOr(u.meta).stats).toughness ?? 4)));
  const strengths = attackerRangedStrengths(env.state, gs(ctx?.attacker_unit_id ?? ''));
  if (strengths.length === 0) return 0.0;
  let over = 0;
  for (const s of strengths) if (s > t) over += 1;
  if (over === 0) return 0.0;
  return (((1.0 + unitValue(env.state, id) / 100.0) * over) / strengths.length) * 1.5;
}

function speediestFreeksScore(env: HookEnv, id: string, ctx: Dict): number {
  if (attackerRangedStrengths(env.state, gs(ctx?.attacker_unit_id ?? '')).length === 0) return 0.0;
  const lost = speediestFreeksLostHitShare(env, gs(ctx?.attacker_unit_id ?? ''));
  if (lost <= 0.0) return 0.0;
  return (1.0 + unitValue(env.state, id) / 80.0) * Math.min(1.5, lost / 0.25);
}

function speediestFreeksLostHitShare(env: HookEnv, attackerId: string): number {
  if (attackerId === '') return 0.0;
  let total = 0.0;
  let lostWeighted = 0.0;
  for (const gid of attachedGroupIds(env.state, attackerId)) {
    const uw = unitWeapons(env, gid);
    for (const mid of Object.keys(uw)) {
      for (const wid of uw[mid]) {
        const prof = weaponProfile(env, gs(wid));
        if (isEmpty(prof) || gs(prof.type ?? 'Ranged').toLowerCase() === 'melee') continue;
        const attacks = avgValue(prof.attacks_raw ?? prof.attacks ?? 1);
        total += attacks;
        if (isTorrent(env, gs(wid))) continue;
        const bs = Math.min(Math.max(gi(prof.bs ?? 4), 2), 7);
        if (bs > 3) continue;
        const pHit = (7 - bs) / 6.0;
        const pLost = (4 - bs) / 6.0;
        lostWeighted += attacks * (pLost / pHit);
      }
    }
  }
  if (total <= 0.0) return 0.0;
  return lostWeighted / total;
}

function grotShieldsScore(env: HookEnv, gretchinId: string, ctx: Dict): number {
  const g = unit(env.state, gretchinId);
  const player = owner(g);
  let best = 0.0;
  for (const pid of grotShieldsCandidates(env, player, gretchinId, ctx)) best = Math.max(best, unitValue(env.state, pid));
  if (best <= 0.0) return 0.0;
  return (1.0 + best / 80.0) * Math.min(1.0, aliveCount(g) / 5.0);
}

function grabItScore(env: HookEnv, id: string): number {
  const gap = objectiveRangeGapInches(env.state, id);
  if (gap <= 0.0 || gap > GRAB_IT_MOVE_INCHES) return 0.0;
  if (grabItForfeitsCharge(env, id)) {
    logInfo(env, gdFormat('OrkCodexShootingReactive: GRAB IT AI score 0 for %s — melee unit with an enemy within %.0f" would lose its charge', [id, GRAB_IT_CHARGE_THREAT_INCHES]));
    return 0.0;
  }
  if (!grabItAutoMoveReaches(env, id)) {
    logInfo(env, `OrkCodexShootingReactive: GRAB IT AI score 0 for ${id} — the auto-move finds no legal placement within range of an objective`);
    return 0.0;
  }
  return 2.5;
}

function grabItAutoMoveReaches(env: HookEnv, id: string): boolean {
  const board = env.state;
  const origin = currentPositions(id, board);
  if (Object.keys(origin).length === 0) return false;
  const placedPos = solveReactiveMove(moveEnv(env), 'normal', id, origin, GRAB_IT_MOVE_INCHES, { end_condition: 'within_objective_range' }, board);
  return Object.keys(placedPos).length > 0;
}

/** OrkCodexShootingReactive._avg_value: average of "3", "D6", "D3+2", "2D6". */
export function avgValue(v: unknown): number {
  let s = gs(v).toUpperCase().replaceAll(' ', '');
  if (isValidFloat(s)) return gf(s);
  let plus = 0.0;
  if (s.includes('+')) {
    const p = s.split('+');
    s = p[0];
    plus = isValidFloat(p[1]) ? gf(p[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return plus;
  const head = s.substring(0, d);
  const n = d === 0 ? 1.0 : isValidFloat(head) ? gf(head) : 1.0;
  const tail = s.substring(d + 1);
  const faces = isValidFloat(tail) ? gf(tail) : 6.0;
  return (n * (faces + 1.0)) / 2.0 + plus;
}

function grabItForfeitsCharge(env: HookEnv, id: string): boolean {
  const u = unit(env.state, id);
  if (isEmpty(u)) return false;
  const own = owner(u);
  let near = false;
  for (const eid of Object.keys(units(env.state))) {
    const e = unit(env.state, eid);
    if (owner(e) === own || !isOnBattlefield(e, env.state)) continue;
    if (unitDistanceInchesById(env.state, id, eid) <= GRAB_IT_CHARGE_THREAT_INCHES) {
      near = true;
      break;
    }
  }
  if (!near) return false;
  const byName: Dict = {};
  for (const w of metaWeapons(u)) byName[gs(w.name ?? '')] = w;
  const ranged = unitWeapons(env, id);
  const melee = unitMeleeWeapons(env, id);
  let rangedOut = 0.0;
  let meleeOut = 0.0;
  for (const mid of Object.keys(ranged)) {
    let best = 0.0;
    for (const wid of ranged[mid]) {
      const prof = weaponProfile(env, gs(wid));
      best = Math.max(best, avgValue(prof.attacks_raw ?? prof.attacks ?? 1) * avgValue(prof.damage_raw ?? prof.damage ?? 1));
    }
    rangedOut += best;
  }
  for (const mid of Object.keys(melee)) {
    let bestM = 0.0;
    for (const wname of melee[mid]) {
      const w = dictOr(byName[gs(wname)]);
      bestM = Math.max(bestM, avgValue(w.attacks ?? 1) * avgValue(w.damage ?? 1));
    }
    meleeOut += bestM;
  }
  return meleeOut > rangedOut;
}

function gunCrazyScore(env: HookEnv, id: string, ctx: Dict): number {
  const attacker = headOf(env.state, gs(ctx?.attacker_unit_id ?? ''));
  const n = gunCrazyWeaponsInRange(env, id, attacker).length;
  return n === 0 ? 0.0 : 2.0 + Math.min(1.0, 0.25 * n);
}

function goadedScore(env: HookEnv, id: string): number {
  const u = unit(env.state, id);
  if (isEmpty(u)) return 0.0;
  const own = owner(u);
  let best = Infinity;
  for (const eid of Object.keys(units(env.state))) {
    const e = unit(env.state, eid);
    if (owner(e) === own || !isOnBattlefield(e, env.state)) continue;
    best = Math.min(best, unitDistanceInchesById(env.state, id, eid));
  }
  return best <= 6.0 && hasMeleeWeapons(env, id) ? 2.5 : 0.0;
}

// ---------------------------------------------------------------------------
// Handler API
// ---------------------------------------------------------------------------

function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  switch (csvOf(strat)) {
    case 'hulking-brutes-bully-boyz':
      return windowId !== 'enemy_targets_unit_shooting' ? [] : targetedUnitEntries(env, strat, player, ctx, true);
    case 'speediest-freeks-kult-of-speed':
      return windowId !== 'enemy_targets_unit_shooting' ? [] : targetedUnitEntries(env, strat, player, ctx, false);
    case 'grot-shields-runt-swarm':
      return windowId !== 'enemy_targets_unit_shooting' ? [] : grotShieldsTargets(env, player, ctx);
    case 'grab-it-wreckas': {
      if (windowId !== 'unit_has_shot') return [];
      const uid = gs(ctx?.unit_id ?? '');
      if (!grabItValidate(env, player, uid, ctx).ok) return [];
      return [targetEntry(env.state, uid)];
    }
    case 'gun-crazy-show-offs-wreckas':
      return windowId !== 'enemy_has_shot' ? [] : postShotEntries(env, strat, player, ctx, ctx?.hit_unit_ids ?? []);
    case 'goaded-into-action-da-big-hunt':
      return windowId !== 'enemy_has_shot' ? [] : goadedEntries(env, postShotEntries(env, strat, player, ctx, ctx?.wounded_unit_ids ?? []));
  }
  return [];
}

function validate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  switch (csvOf(strat)) {
    case 'hulking-brutes-bully-boyz':
      return targetedValidate(env, 'HULKING BRUTES', ['MEGANOBZ', 'NOBZ'], 'MEGANOBZ/NOBZ', player, id, ctx);
    case 'speediest-freeks-kult-of-speed':
      return targetedValidate(env, 'SPEEDIEST FREEKS', ['SPEED FREEKS'], 'SPEED FREEKS', player, id, ctx);
    case 'grot-shields-runt-swarm':
      return grotShieldsValidate(env, player, id, ctx);
    case 'grab-it-wreckas':
      return grabItValidate(env, player, id, ctx);
    case 'gun-crazy-show-offs-wreckas':
      return gunCrazyValidate(env, player, id, ctx);
    case 'goaded-into-action-da-big-hunt':
      return goadedValidate(env, player, id, ctx);
  }
  return no(`${gs(strat?.name ?? '?')} is not yet mechanically implemented`);
}

function apply(env: HookEnv, strat: Dict, id: string, ctx: Dict): CodexApplyResult {
  switch (csvOf(strat)) {
    case 'hulking-brutes-bully-boyz': {
      const mode = gs(ctx?.variant_id ?? '') === HULKING_BRUTES_UPGRADE ? 'all' : 's_gt_t';
      const group = attachedGroupIds(env.state, id);
      logInfo(env, `OrkCodexShootingReactive: HULKING BRUTES on ${strArr(group)} — ${mode === 'all' ? 'every ranged attack that targets the unit has -1 to wound (+1CP)' : 'ranged attacks with S > T that target the unit have -1 to wound'}`);
      return setFlagDiffs(group, FLAG_HULKING_BRUTES, mode);
    }
    case 'speediest-freeks-kult-of-speed': {
      const group = attachedGroupIds(env.state, id);
      logInfo(env, `OrkCodexShootingReactive: SPEEDIEST FREEKS on ${strArr(group)} — ranged attacks that target the unit fail on an unmodified hit roll of 1-3`);
      return setFlagDiffs(group, FLAG_SPEEDIEST_FREEKS, true);
    }
    case 'grot-shields-runt-swarm':
      return grotShieldsApply(env, id, ctx);
    case 'grab-it-wreckas': {
      const group = attachedGroupIds(env.state, id);
      logInfo(env, `OrkCodexShootingReactive: GRAB IT — ${strArr(group)} can make a normal move of up to 6" ending within range of an objective; not eligible to declare a charge until the end of the turn`);
      return {
        diffs: setFlagDiffs(group, FLAG_GRAB_IT_NO_CHARGE, true),
        followup: { type: 'reactive_normal_move', unit_id: id, max_inches: GRAB_IT_MOVE_INCHES, end_condition: 'within_objective_range', source: 'GRAB IT' },
      };
    }
    case 'gun-crazy-show-offs-wreckas': {
      const forced = headOf(env.state, gs(ctx?.attacker_unit_id ?? ''));
      logInfo(env, `OrkCodexShootingReactive: GUN-CRAZY SHOW-OFFS — ${id} shoots (normal shooting) and can only target ${forced}`);
      return { diffs: [], followup: { type: 'shoot', unit_id: id, forced_target_id: forced, source: 'GUN-CRAZY SHOW-OFFS' } };
    }
    case 'goaded-into-action-da-big-hunt': {
      const riled = isRiledUp(unit(env.state, id));
      logInfo(env, `OrkCodexShootingReactive: GOADED INTO ACTION — ${id} can make a surge move of up to D6"${riled ? ' (riled up: the D6 can be re-rolled)' : ''}`);
      return { diffs: [], followup: { type: 'surge_move', unit_id: id, dice: 'D6', reroll_allowed: riled, source: 'GOADED INTO ACTION' } };
    }
  }
  logError(env, `OrkCodexShootingReactive: apply() called for unimplemented ${gs(strat?.csv_id ?? '?')}`);
  return [];
}

function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const st = env.state;
  switch (csvOf(strat)) {
    case 'hulking-brutes-bully-boyz':
      logInfo(env, `OrkCodexShootingReactive: HULKING BRUTES expired on ${unitId}`);
      return eraseFlags(st, attachedGroupIds(st, unitId), [FLAG_HULKING_BRUTES]);
    case 'speediest-freeks-kult-of-speed':
      logInfo(env, `OrkCodexShootingReactive: SPEEDIEST FREEKS expired on ${unitId}`);
      return eraseFlags(st, attachedGroupIds(st, unitId), [FLAG_SPEEDIEST_FREEKS]);
    case 'grot-shields-runt-swarm': {
      const all = units(st);
      const shielded = gs(dictOr(dictOr(all[unitId]).flags)[FLAG_GROT_SHIELDS_SOURCE] ?? '');
      const out: Change[] = [];
      for (const uid of Object.keys(all)) {
        const f = dictOr(dictOr(all[uid]).flags)[FLAG_GROT_SHIELDS];
        if (f !== null && typeof f === 'object' && !Array.isArray(f) && gs(f.gretchin_unit_id ?? '') === unitId) out.push({ op: 'remove', path: `units.${uid}.flags.${FLAG_GROT_SHIELDS}` } as Change);
      }
      out.push(...eraseFlags(st, [unitId], [FLAG_GROT_SHIELDS_SOURCE]));
      logInfo(env, `OrkCodexShootingReactive: GROT SHIELDS expired (Gretchin ${unitId}, shielded ${shielded})`);
      return out;
    }
    case 'grab-it-wreckas':
      logInfo(env, `OrkCodexShootingReactive: GRAB IT charge lock expired on ${unitId}`);
      return eraseFlags(st, attachedGroupIds(st, unitId), [FLAG_GRAB_IT_NO_CHARGE]);
  }
  return [];
}

function variantCpCost(strat: Dict, variantId: string): number {
  if (csvOf(strat) === 'hulking-brutes-bully-boyz' && variantId === HULKING_BRUTES_UPGRADE) return gi(strat?.cp_cost ?? 1) + 1;
  return -1;
}

function aiScore(env: HookEnv, strat: Dict, _player: number, id: string, _windowId: string, ctx: Dict): number {
  switch (csvOf(strat)) {
    case 'hulking-brutes-bully-boyz':
      return hulkingBrutesScore(env, id, ctx);
    case 'speediest-freeks-kult-of-speed':
      return speediestFreeksScore(env, id, ctx);
    case 'grot-shields-runt-swarm':
      return grotShieldsScore(env, id, ctx);
    case 'grab-it-wreckas':
      return grabItScore(env, id);
    case 'gun-crazy-show-offs-wreckas':
      return gunCrazyScore(env, id, ctx);
    case 'goaded-into-action-da-big-hunt':
      return goadedScore(env, id);
  }
  return 0.0;
}

export const SHOOTING_REACTIVE_GROUP: CodexStratagemGroup = {
  ...REG,
  // Every row Godot implements is ported (dispatcher guard: a Godot-implemented row missing here raises UnportedRuleError).
  ported: ["grab-it-wreckas", "grot-shields-runt-swarm", "hulking-brutes-bully-boyz", "speediest-freeks-kult-of-speed", "gun-crazy-show-offs-wreckas", "goaded-into-action-da-big-hunt"],
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  allowsBattleShockedTarget: () => false,
  aiScore,
};
