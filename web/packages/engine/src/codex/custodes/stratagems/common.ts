// CustodesCommon.gd stratagem helpers (:175-441) the four Custodes stratagem
// groups share, over the live state of a HookEnv (Godot: Common.state() =
// GameState.state). Unit / flag / distance basics come from ../../common.ts
// (session U's merge of the Common files); what is here is the Custodes-only
// part: Attached-unit group queries, friendly / enemy heads, engagement,
// objectives, labels and the dice.
//
// Dice: CustodesCommon.roll_dice makes ONE RulesEngine.make_rng() per call
// (the shared test-seed counter: ctx.seeds.make()) and draws `count` d6 from
// it (D3 = ceil(d6 * 3 / 6)). The engine always injects the RNG (GODOT DEFECT
// U1: Godot's unseeded randi_range fallback is not reproduced).

import type { Change } from '../../../core/diff.ts';
import { gameLog } from '../../../core/game-log.ts';
import { roundi } from '../../../compat/math.ts';
import { str as gdStrOf } from '../../../compat/format.ts';
import { stateTerrainPieces } from '../../../missions/util.ts';
import { missionState } from '../../../missions/state.ts';
import { modelInObjectiveRange, modelWithinInchesOfObjective } from '../../../missions/objectiveRange.ts';
import { isObjectiveSecured, secureObjective } from '../../../missions/secured.ts';
import type { HookEnv } from '../../hooks.ts';
import { phaseToString } from '../../../stratagems/registry.ts';
import {
  attachedGroupIds,
  codexRollDice,
  gbool,
  gint,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  isAttachedCharacterId,
  isOnBattlefieldPlaced,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../../common.ts';
import type { Dict } from '../../common.ts';
import { custodesStratagemDeps } from './deps.ts';

export type { Dict };
export { attachedGroupIds, gbool, gint, gstr, hasKeyword, headId, isAlive, unit, unitName, units };

export const PX_PER_INCH = 40.0;
export const KW_CUSTODES = 'ADEPTUS CUSTODES';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
export const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
export const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const flagsOf = (u: Dict): Dict => dictOr(u?.flags);
/** Godot `str()` of a Variant (arrays / dicts formatted like Godot). */
export const gds = (v: unknown): string => gdStrOf(v);

/** CustodesCommon.is_on_battlefield (alive, deployed, not embarked, a placed alive model). */
export const isOnBattlefield = isOnBattlefieldPlaced;

export function isBattleShocked(u: Dict): boolean {
  return gbool(flagsOf(u).battle_shocked ?? false);
}

export function hasAnyKeyword(u: Dict, kws: readonly string[]): boolean {
  return kws.some((k) => hasKeyword(u, k));
}

export function activePlayer(s: Dict): number {
  return gint(dictOr(s?.meta).active_player, 1);
}

export function battleRound(s: Dict): number {
  return gint(dictOr(s?.meta).battle_round, 1);
}

export function currentPhase(s: Dict): number {
  return gint(dictOr(s?.meta).phase, -1);
}

/** CustodesCommon.log_info (print + DebugLogger.info). */
export function logInfo(env: HookEnv, msg: string): void {
  env.ctx.logger.info(msg);
}

/**
 * CustodesCodex*._log(player, msg): Common.log_info(line) + Common.game_log(player, msg)
 * (GameEventLog.add_player_entry). One logger line, the module's `line` (debug log unchanged),
 * plus a game_log event for the run in progress (core gameLog).
 */
export function logPlayerEntry(env: HookEnv, player: number, line: string, msg: string): void {
  gameLog(env.ctx, player, msg, line);
}

export function logError(env: HookEnv, msg: string): void {
  env.ctx.logger.error(msg);
}

/** CustodesCommon.roll_dice(count, sides). */
export function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  return codexRollDice(env.ctx.seeds.make(), count, sides);
}

// --- groups (CustodesCommon.gd:254-298) ---------------------------------------

export function groupHasKeyword(s: Dict, unitId: string, kw: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) {
    const gu = unit(s, gid);
    if (Object.keys(gu).length > 0 && hasKeyword(gu, kw)) return true;
  }
  return false;
}

/** CustodesCommon.group_union: every component's models, merged. */
export function groupUnion(s: Dict, unitId: string): Dict {
  const models: unknown[] = [];
  const owner = gint(unit(s, unitId).owner, 0);
  for (const gid of attachedGroupIds(s, unitId)) for (const m of arrOr(unit(s, gid).models)) models.push(m);
  return { owner, models, id: headId(s, unitId) };
}

export function groupDistanceInches(s: Dict, a: string, b: string): number {
  return unitDistanceInches(groupUnion(s, a), groupUnion(s, b));
}

export function groupEngagedWith(env: HookEnv, a: string, b: string): boolean {
  const s = env.state;
  const deps = custodesStratagemDeps(env.ctx);
  for (const ga of attachedGroupIds(s, a)) {
    const ua = unit(s, ga);
    if (Object.keys(ua).length === 0 || !isAlive(ua)) continue;
    for (const gb of attachedGroupIds(s, b)) {
      const ub = unit(s, gb);
      if (Object.keys(ub).length === 0 || !isAlive(ub)) continue;
      if (deps.check_units_in_engagement_range(env, ua, ub, s)) return true;
    }
  }
  return false;
}

export function isBelowStartingStrength(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) for (const m of arrOr(unit(s, gid).models)) if (!gbool(dictOr(m).alive ?? true)) return true;
  return false;
}

export function isAttachedCharacter(s: Dict, unitId: string): boolean {
  return isAttachedCharacterId(s, unitId);
}

/** CustodesCommon.is_engaged (RulesEngine.is_unit_engaged on the id itself). */
export function isEngaged(env: HookEnv, unitId: string): boolean {
  return custodesStratagemDeps(env.ctx).is_unit_engaged(env, unitId, env.state);
}

/** CustodesCommon.engaged_enemy_ids. */
export function engagedEnemyIds(env: HookEnv, unitId: string): string[] {
  const s = env.state;
  const out: string[] = [];
  const all = units(s);
  const owner = gint(unit(s, unitId).owner, 0);
  const deps = custodesStratagemDeps(env.ctx);
  for (const gid of attachedGroupIds(s, unitId)) {
    const gu = dictOr(all[gid]);
    if (Object.keys(gu).length === 0 || !isAlive(gu)) continue;
    for (const eid of Object.keys(all)) {
      const eu = dictOr(all[eid]);
      if (gint(eu.owner, 0) === owner || !isOnBattlefield(eu) || out.includes(eid)) continue;
      if (deps.check_units_in_engagement_range(env, gu, eu, s)) out.push(eid);
    }
  }
  return out;
}

/** CustodesCommon.nearest_enemy_inches(u). */
export function nearestEnemyInches(s: Dict, u: Dict): number {
  const owner = gint(u.owner, 0);
  let best = Infinity;
  const all = units(s);
  for (const eid of Object.keys(all)) {
    const eu = dictOr(all[eid]);
    if (gint(eu.owner, 0) === owner || !isOnBattlefield(eu)) continue;
    best = Math.min(best, unitDistanceInches(u, eu));
  }
  return best;
}

export function friendlyHeads(s: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(s))) {
    const head = headId(s, uid);
    if (out.includes(head)) continue;
    const hu = unit(s, head);
    if (gint(hu.owner, 0) !== player || !isOnBattlefield(hu)) continue;
    out.push(head);
  }
  return out;
}

export function enemyHeads(s: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(s))) {
    const head = headId(s, uid);
    if (out.includes(head)) continue;
    const hu = unit(s, head);
    const o = gint(hu.owner, 0);
    if (o === player || o === 0 || !isOnBattlefield(hu)) continue;
    out.push(head);
  }
  return out;
}

export function groupLabel(s: Dict, unitId: string): string {
  const head = headId(s, unitId);
  const chars = arrOr(dictOr(unit(s, head).attachment_data).attached_characters);
  if (chars.length === 0) return unitName(s, head);
  return [unitName(s, head), ...chars.map((c) => unitName(s, gstr(c)))].join(' + ');
}

/** CustodesCommon.target_entry: {unit_id, label} merged with `extra` (extra wins). */
export function targetEntry(s: Dict, unitId: string, extra: Dict = {}): Dict {
  return { unit_id: unitId, label: unitId !== '' ? groupLabel(s, unitId) : 'Use', ...extra };
}

/** Heads of the ids in a window ctx list, first-seen order. */
export function ctxHeads(s: Dict, ids: unknown): string[] {
  const out: string[] = [];
  for (const i of arrOr(ids)) {
    const h = headId(s, gstr(i));
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

// --- flags -------------------------------------------------------------------

export function setFlagDiffs(ids: readonly string[], flag: string, value: unknown): Change[] {
  return ids.map((uid) => ({ op: 'set', path: `units.${uid}.flags.${flag}`, value }) as Change);
}

/** CustodesCommon.erase_flags on a mutable work state (in-place, as Godot). */
export function eraseFlags(work: Dict, ids: readonly string[], names: readonly string[]): void {
  const all = units(work);
  for (const uid of ids) {
    const u = all[uid];
    if (!isDict(u) || Object.keys(u).length === 0 || !Object.hasOwn(u, 'flags') || !isDict(u.flags)) continue;
    for (const f of names) delete u.flags[f];
  }
}

// --- objectives (CustodesCommon.gd:375-441) -------------------------------------

export function objectives(s: Dict): Dict[] {
  return arrOr(dictOr(s?.board).objectives).map(dictOr);
}

export function objectiveById(s: Dict, objId: string): Dict {
  for (const o of objectives(s)) if (gstr(o.id ?? '') === objId) return o;
  return {};
}

/** CustodesCommon.group_in_objective_range (MissionManager.model_in_objective_range, 11e). */
export function groupInObjectiveRange(s: Dict, unitId: string, obj: Dict, includeDead = false): boolean {
  const features = stateTerrainPieces(s);
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m0 of arrOr(unit(s, gid).models)) {
      const m = dictOr(m0);
      if (m.position === null || m.position === undefined) continue;
      const alive = gbool(m.alive ?? true);
      if (!includeDead && !alive) continue;
      const probe = alive ? m : { ...m, alive: true };
      if (modelInObjectiveRange(probe, obj, features)) return true;
    }
  }
  return false;
}

export function groupInRangeOfAnyObjective(s: Dict, unitId: string): boolean {
  for (const o of objectives(s)) if (groupInObjectiveRange(s, unitId, o)) return true;
  return false;
}

/** MissionManager.model_within_inches_of_objective (11e). */
export function modelWithinInchesOfObj(s: Dict, model: Dict, obj: Dict, inches: number): boolean {
  return modelWithinInchesOfObjective(model, obj, inches, stateTerrainPieces(s));
}

export function objectiveController(s: Dict, objId: string): number {
  return gint(missionState(s).objective_control_state[objId] ?? 0, 0);
}

export function objectiveSecuredBy(s: Dict, objId: string): number {
  const sec = isObjectiveSecured(s, objId);
  return sec.secured ? gint(sec.player, 0) : 0;
}

/** MissionManager.is_objective_active. */
export function isObjectiveActive(s: Dict, objId: string): boolean {
  const ms = missionState(s);
  return !ms.removed_objectives.includes(objId) && !ms.burned_objectives_arr.includes(objId);
}

/** MissionManager.secure_objective (Godot in place; here its diffs). */
export function secureObjectiveDiffs(s: Dict, objId: string, player: number, src = ''): Change[] {
  return secureObjective(s, objId, player, src);
}

/** CustodesCommon.objective_label: "CENTER [NML] at 22\", 30\"". */
export function objectiveLabel(s: Dict, objId: string): string {
  const obj = objectiveById(s, objId);
  let label = objId.replace('obj_', '').toUpperCase().replaceAll('_', ' ');
  switch (gstr(obj.zone ?? '')) {
    case 'player1': label += ' [P1]'; break;
    case 'player2': label += ' [P2]'; break;
    case 'no_mans_land': label += ' [NML]'; break;
  }
  const p = obj.position;
  if (isDict(p)) label += ` at ${roundi(Number(p.x ?? 0) / PX_PER_INCH)}", ${roundi(Number(p.y ?? 0) / PX_PER_INCH)}"`;
  return label;
}

/** Points of every component (the AI scores). */
export function groupPoints(s: Dict, unitId: string): number {
  let pts = 0;
  for (const gid of attachedGroupIds(s, unitId)) pts += gint(dictOr(unit(s, gid).meta).points, 0);
  return pts;
}

/** clampf. */
export function clampf(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** StratagemManager._phase_to_string(current_phase). */
export function phaseName(s: Dict): string {
  return phaseToString(currentPhase(s));
}
