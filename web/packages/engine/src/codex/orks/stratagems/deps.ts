// Engine queries the Codex: Orks (11e) stratagem groups make (checklist 3.2,
// session Z2). Godot reached these through late-bound autoloads
// (OrkCodexCommon.autoload("RulesEngine" | "Measurement" | "MissionManager" |
// "TransportManager" | "FactionAbilityManager" | "PhaseManager" | "GameEventLog"),
// runtime `load()` of CommandPhase / ReactiveMove11e / AttackSequence). Here
// every query takes the HookEnv (ctx + live state) and calls the ported module;
// nothing is global.
//
// Injected through the context:
//   ctx.data.loadout   LoadoutContext (resolver + legacy tables) for
//                      RulesEngine.get_unit_weapons / get_unit_melee_weapons /
//                      get_weapon_profile. Absent -> UnportedRuleError naming it.
//   ctx.seeds          RulesEngine.make_rng() (the shared test-seed counter).
//   ctx.logger         print / DebugLogger / GameEventLog.add_player_entry.
//
// Godot defects copied as-is are marked `GODOT DEFECT` (see
// .llm/godot-defects-copied.md, section Z2).

import { gameLog } from '../../../core/game-log.ts';
import type { HookEnv } from '../../hooks.ts';
import type { Change } from '../../../core/diff.ts';
import { cloneValue } from '../../../core/diff.ts';
import { Tx } from '../../../core/tx.ts';
import { unported } from '../../../phases/unported.ts';
import type { LoadoutContext } from '../../../data/loadout/stamping.ts';
import { getUnitWeapons } from '../../../data/loadout/stamping.ts';
import { getUnitMeleeWeapons, getWeaponProfile } from '../../../weapons/catalog.ts';
import type { WeaponTables } from '../../../weapons/catalog.ts';
import { isTorrentWeapon } from '../../../weapons/keywords.ts';
import { createAttackEnv } from '../../../attack/env.ts';
import type { AttackEnv } from '../../../attack/env.ts';
import { getEligibleTargets } from '../../../rules/targeting.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../../../rules/engagement.ts';
import { unitSightLine, createTargetingMemo } from '../../../rules/visibility.ts';
import type { VisibilityDeps } from '../../../rules/visibility.ts';
import { engagementDeps } from '../../../rules/targeting-deps.ts';
import { eligibleToCharge } from '../../../rules/charge.ts';
import type { MoveEnv } from '../../../rules/movetypes/common.ts';
import { canEmbark } from '../../../rules/transports.ts';
import { modelDistancePxState } from '../../../rules/state-geometry.ts';
import { applyMortalWounds } from '../../../damage/mortal-wounds.ts';
import { forceBattleShockTest } from '../../../abilities/faction.ts';
import { stateTerrainPieces } from '../../../missions/util.ts';
import { modelGapToObjectiveRangePx, modelInObjectiveRange, modelWithinInchesOfObjective } from '../../../missions/objectiveRange.ts';
import { isObjectiveContested, objectiveController } from '../../../missions/control.ts';
import { isObjectiveSecured, secureObjective } from '../../../missions/secured.ts';
import { missionState } from '../../../missions/state.ts';
import { objectiveDesignation } from '../../../missions/objectives.ts';
import { makeShape, baseExtentPx as shapeExtentPx } from '../../../geometry/bases.ts';
import { geomModel } from '../../../missions/util.ts';
import { toFloat, toInt, isValidFloat, isValidInt } from '../../../compat/strings.ts';
import type { GodotRng } from '../../../rng/pcg32.ts';
import { attachedGroupIds, gbool, unit, units } from '../../common.ts';
import type { Dict } from '../../common.ts';

export type { Dict };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
export const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
export const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const has = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
export const isEmpty = (o: Dict): boolean => Object.keys(o).length === 0;

export const ITEM = '3.2 Ork stratagems';

// ---------------------------------------------------------------------------
// GDScript value semantics
// ---------------------------------------------------------------------------

/** Godot `int(v)`: bool 0/1, float truncated, String.to_int. */
export function gi(v: unknown, d = 0): number {
  if (v === undefined) return d;
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : v > 0 ? Number.MAX_SAFE_INTEGER : 0;
  if (typeof v === 'string') return toInt(v);
  return d;
}

/** Godot `float(v)`: bool 0/1, String.to_float. */
export function gf(v: unknown, d = 0): number {
  if (v === undefined) return d;
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return toFloat(v);
  return d;
}

/** Godot `str(v)` for the scalars these files stringify. */
export function gs(v: unknown): string {
  if (v === null) return '<null>';
  if (v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}

export { isValidFloat, isValidInt };

/** `m.get("alive", true)` truthiness. */
export const aliveM = (m: unknown): boolean => gbool(dictOr(m).alive ?? true);
/** `m.get("position", null) == null` negated. */
export const placed = (m: unknown): boolean => {
  const p = dictOr(m).position;
  return p !== null && p !== undefined;
};

export function aliveCount(u: Dict): number {
  let n = 0;
  for (const m of arrOr(u.models)) if (aliveM(m)) n++;
  return n;
}

export function owner(u: Dict): number {
  return gi(u.owner ?? 0);
}

export function flagsOf(u: Dict): Dict {
  return dictOr(u.flags);
}

export function stats(u: Dict): Dict {
  return dictOr(dictOr(u.meta).stats);
}

export function metaWeapons(u: Dict): Dict[] {
  return arrOr(dictOr(u.meta).weapons).map(dictOr);
}

/** Attached-character back-pointer (`attached_to` non-null and non-empty). */
export function isAttachedCharacter(u: Dict): boolean {
  const at = u.attached_to;
  return at !== null && at !== undefined && gs(at) !== '';
}

// ---------------------------------------------------------------------------
// Logging (print / DebugLogger / GameEventLog)
// ---------------------------------------------------------------------------

export function logInfo(env: HookEnv, msg: string): void {
  env.ctx.logger.info(msg);
}

export function logError(env: HookEnv, msg: string): void {
  env.ctx.logger.error(msg);
}

/** GameEventLog.add_player_entry (UI log, not game state): core gameLog (the logger line as before + a game_log event). */
export function eventLog(env: HookEnv, player: number, text: string): void {
  gameLog(env.ctx, player, text, `GameEventLog[player ${player}]: ${text}`);
}

// ---------------------------------------------------------------------------
// Dice (RulesEngine.make_rng)
// ---------------------------------------------------------------------------

/** RulesEngine.make_rng(): one generator from the shared seed source. */
export function makeRng(env: HookEnv): GodotRng {
  return env.ctx.seeds.make();
}

// ---------------------------------------------------------------------------
// Weapons (RulesEngine.get_unit_weapons / get_unit_melee_weapons / get_weapon_profile)
// ---------------------------------------------------------------------------

/** ctx.data.loadout: the LoadoutContext the live game resolves weapons with. */
export function loadoutOf(env: HookEnv): LoadoutContext {
  const l = (env.ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (l === undefined || l === null || l.resolver === undefined) unported(ITEM, 'RulesEngine.get_unit_weapons / get_unit_melee_weapons', 'inject the LoadoutContext as ctx.data.loadout');
  return l;
}

function tablesOf(env: HookEnv): WeaponTables {
  const l = (env.ctx.data as Dict).loadout as LoadoutContext | undefined;
  return { legacy: l?.legacy };
}

export function unitWeapons(env: HookEnv, unitId: string): { [modelId: string]: string[] } {
  return getUnitWeapons(unitId, env.state, loadoutOf(env));
}

export function unitMeleeWeapons(env: HookEnv, unitId: string): { [modelKey: string]: unknown[] } {
  return getUnitMeleeWeapons(unitId, env.state, loadoutOf(env));
}

export function weaponProfile(env: HookEnv, weaponId: string): Dict {
  return getWeaponProfile(weaponId, env.state, tablesOf(env)) as Dict;
}

export function isTorrent(env: HookEnv, weaponId: string): boolean {
  return isTorrentWeapon(weaponId, env.state, tablesOf(env));
}

/** OrkCodexCommon.has_melee_weapons. */
export function hasMeleeWeapons(env: HookEnv, unitId: string): boolean {
  return Object.keys(unitMeleeWeapons(env, unitId)).length > 0;
}

// ---------------------------------------------------------------------------
// Engagement / visibility / targeting / charge
// ---------------------------------------------------------------------------

/** OrkCodexCommon.is_engaged (RulesEngine.is_unit_engaged). */
export function isEngaged(env: HookEnv, unitId: string): boolean {
  return isUnitEngaged(unitId, env.state);
}

export function unitsInEngagementRange(env: HookEnv, a: Dict, b: Dict, board: Dict = env.state): boolean {
  return checkUnitsInEngagementRange(a, b, board);
}

function visDeps(env: HookEnv): VisibilityDeps {
  return { memo: createTargetingMemo(), env, log: (l: string) => env.ctx.logger.debug(l) };
}

/** RulesEngine.unit_sight_line(a, b, state, false).has_los. */
export function hasSightLine(env: HookEnv, a: string, b: string): boolean {
  return Boolean(unitSightLine(a, b, env.state, visDeps(env), false).has_los);
}

export function moveEnv(env: HookEnv): MoveEnv {
  return { ctx: env.ctx, state: env.state, eng: engagementDeps(visDeps(env)) };
}

/** RulesEngine.eligible_to_charge(unit_id, state). */
export function canCharge(env: HookEnv, unitId: string): boolean {
  return eligibleToCharge(moveEnv(env), unitId, env.state);
}

function attackEnv(env: HookEnv): AttackEnv {
  return createAttackEnv(env.ctx, env.state, loadoutOf(env));
}

/** RulesEngine.get_eligible_targets(shooter, state)[target].weapons_in_range. */
export function weaponsInRange(env: HookEnv, shooterId: string, targetId: string): string[] {
  const elig = getEligibleTargets(shooterId, env.state, attackEnv(env).targeting);
  return [...(elig[targetId]?.weapons_in_range ?? [])];
}

/** TransportManager.can_embark(unit_id, transport_id).valid. */
export function canEmbarkInto(env: HookEnv, unitId: string, transportId: string): boolean {
  return Boolean(canEmbark(env, unitId, transportId).valid);
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

/** Measurement.model_to_model_distance_inches. */
export function modelInches(m1: Dict, m2: Dict): number {
  return modelDistancePxState(m1, m2) / 40.0;
}

/** Measurement.base_extent_px(model). */
export function baseExtentPx(model: Dict): number {
  return shapeExtentPx(makeShape(geomModel(model)));
}

/** Common._pos: Vector2 / {x, y} -> float32 components; anything else ZERO. */
export function posOf(m: Dict): { x: number; y: number } {
  const p = m.position;
  if (isDict(p)) return { x: Math.fround(gf(p.x ?? 0.0)), y: Math.fround(gf(p.y ?? 0.0)) };
  return { x: 0, y: 0 };
}

// ---------------------------------------------------------------------------
// MissionManager
// ---------------------------------------------------------------------------

export function objectives(state: Dict): Dict[] {
  return arrOr(dictOr(state.board).objectives).map(dictOr);
}

export function inObjectiveRange(state: Dict, m: Dict, obj: Dict): boolean {
  return modelInObjectiveRange(m, obj, stateTerrainPieces(state));
}

export function withinInchesOfObjective(state: Dict, m: Dict, obj: Dict, inches: number): boolean {
  return modelWithinInchesOfObjective(m, obj, inches, stateTerrainPieces(state));
}

export function gapToObjectiveRangePx(state: Dict, m: Dict, obj: Dict): number {
  return modelGapToObjectiveRangePx(m, obj, stateTerrainPieces(state));
}

/** MissionManager.objective_control_state.get(id, 0). */
export function controllerOf(state: Dict, objId: string): number {
  return objectiveController(state, objId);
}

export function contested(state: Dict, objId: string): boolean {
  return isObjectiveContested(state, objId);
}

export function securedOf(state: Dict, objId: string): { secured: boolean; player: number } {
  return isObjectiveSecured(state, objId);
}

export function secure(state: Dict, objId: string, player: number): Change[] {
  return secureObjective(state, objId, player, '');
}

/** MissionManager.is_objective_active: not removed, not burned. */
export function objectiveActive(state: Dict, objId: string): boolean {
  const ms = missionState(state);
  return !ms.removed_objectives.includes(objId) && !ms.burned_objectives_arr.includes(objId);
}

export function designation(state: Dict, objId: string): string {
  return objectiveDesignation(state, objId);
}

// ---------------------------------------------------------------------------
// CommandPhase statics (battle-shock)
// ---------------------------------------------------------------------------

/** CommandPhase._has_battle_shock_immunity(keywords, abilities). */
export function battleShockImmune(u: Dict): boolean {
  for (const kw of arrOr(dictOr(u.meta).keywords)) {
    const k = gs(kw).toUpperCase();
    if (k === 'FEARLESS' || k === 'AND THEY SHALL KNOW NO FEAR') return true;
  }
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    const n = (isDict(ab) ? gs(ab.name ?? '') : gs(ab)).toUpperCase();
    if (n === 'FEARLESS' || n === 'AND THEY SHALL KNOW NO FEAR') return true;
  }
  return false;
}

/** CommandPhase._get_effective_leadership(unit_id) (codex hooks: SMAbilitiesC.leadership, Custodes ignores_ld_modifiers, Ork leadership_penalty). */
export function effectiveLeadership(env: HookEnv, unitId: string): number {
  const all = units(env.state);
  const u = dictOr(all[unitId]);
  let ld = gi(stats(u).leadership ?? 7);
  ld = gi(env.ctx.codex.fold('leadership', env, u as never, ld as never));
  for (const cid of arrOr(dictOr(u.attachment_data).attached_characters)) {
    const cu = dictOr(all[gs(cid)]);
    if (isEmpty(cu)) continue;
    let cld = gi(stats(cu).leadership ?? 7);
    cld = gi(env.ctx.codex.fold('leadership', env, cu as never, cld as never));
    if (cld > ld) ld = cld;
  }
  ld -= gi(flagsOf(u).effect_improve_leadership ?? 0);
  if (!env.ctx.codex.any('ignores_ld_modifiers', env, unitId as never)) ld += gi(env.ctx.codex.sum('leadership_penalty', env, unitId as never));
  return ld;
}

/**
 * FactionAbilityManager.force_battle_shock_test(unit_id, roll_modifier, source).
 * Godot writes battle_shocked in place before returning the same writes as
 * diffs; here only the diffs (applied to a scratch copy for the test's own
 * reads). The RNG is made only when dice are rolled (MOB MENTALITY auto-pass
 * returns first, as in Godot).
 */
export function forcedBattleShockTest(env: HookEnv, unitId: string, rollModifier: number, source: string): Dict {
  let rng: GodotRng | null = null;
  const lazy = {
    randi_range: (a: number, b: number): number => {
      if (rng === null) rng = makeRng(env);
      return rng.randiRange(a, b);
    },
  };
  const scratch = { ...env.state, units: cloneValue(units(env.state)) };
  const tx = new Tx(scratch);
  return forceBattleShockTest(env.ctx, scratch as never, tx, unitId, effectiveLeadership(env, unitId), lazy, rollModifier, source);
}

// ---------------------------------------------------------------------------
// Damage (RulesEngine.apply_mortal_wounds on GameState.create_snapshot())
// ---------------------------------------------------------------------------

export function mortalWoundsOnSnapshot(env: HookEnv, unitId: string, mw: number, rng: GodotRng | null): Dict {
  const board = cloneValue(env.state);
  const r = applyMortalWounds({ ctx: env.ctx, state: board }, unitId, mw, board, rng);
  return r as unknown as Dict;
}

// ---------------------------------------------------------------------------
// FactionAbilityManager (army Waaagh!)
// ---------------------------------------------------------------------------

/** FactionAbilityManager.is_waaagh_active(player) (saved as faction_ability_manager.waaagh_active). */
export function waaaghActive(state: Dict, player: number): boolean {
  return gbool(dictOr(dictOr(state.faction_ability_manager).waaagh_active)[String(player)] ?? false);
}

/** FactionAbilityManager._unit_has_waaagh_ability. */
export function unitHasWaaaghAbility(u: Dict): boolean {
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? gs(ab.name ?? '') : '';
    if (n === 'Waaagh!') return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// FightPhase (current_phase_instance)
// ---------------------------------------------------------------------------

const PHASE_FIGHT = 10;

/**
 * OrkCodexFight._group_selected_to_fight_this_phase: the live FightPhase's
 * _ork11e_group_selected_to_fight (phase_state.fight) while the current phase
 * is the Fight phase, else any component's has_fought flag.
 */
export function groupSelectedToFightThisPhase(state: Dict, unitId: string): boolean {
  const ps = dictOr(state.phase_state);
  const fight = dictOr(ps.fight);
  if (gi(ps.phase ?? -1) === PHASE_FIGHT && !isEmpty(fight)) {
    const sel = dictOr(fight._ork11e_selected_to_fight);
    const fought = arrOr(fight.units_that_fought).map(gs);
    // FightPhase._fight_group_ids: the unit + its attached characters (that exist).
    const ids = [unitId];
    for (const c of arrOr(dictOr(unit(state, unitId).attachment_data).attached_characters)) if (!isEmpty(unit(state, gs(c)))) ids.push(gs(c));
    for (const gid of ids) if (has(sel, gid) || fought.includes(gid)) return true;
    return false;
  }
  for (const gid of attachedGroupIds(state, unitId)) if (gbool(flagsOf(unit(state, gid)).has_fought ?? false)) return true;
  return false;
}

/** RulesEngine.get_unit_weapons keys: "m1", "char:m1", "m1@fd0" -> the model id part before "@" (get_slice("@", 0)). */
export function sliceAt(s: string): string {
  const i = s.indexOf('@');
  return i < 0 ? s : s.slice(0, i);
}
