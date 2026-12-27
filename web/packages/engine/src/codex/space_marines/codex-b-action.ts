// SMCodexBAction.gd (scripts/codex/space_marines, 815 lines): the Codex:
// Space Marines (11e) generic detachment stratagems that MOVE units, roll
// dice, force battle-shock tests, secure objectives or change OC (WP-M3b).
// Facade: SMCodexB (codex-b.ts).
//
//   GUNSHIP EXTRACTION (Terminator Storm Force)   fight_phase_end (opponent's): follow-up strategic_reserves
//   ARMOURED IMPACT (Gravis Linebreaker Force)    unit_ended_charge_move: D6 per engaged GRAVIS model, 3+ = 1 MW
//   PURGATION PUSH (Gravis Linebreaker Force)     unit_has_shot: 5" normal move ending within range of an objective
//   HAIL OF VENGEANCE (Devastator Brethren, 2CP)  enemy_has_shot: follow-up `shoot` at that enemy unit
//   SUPPRESSION VOLLEYS (Gravis Siege Force)      unit_has_shot: one enemy unit hit makes a battle-shock roll at -1
//   STAND UNYIELDING (Gravis Siege Force)         movement_phase_end: a controlled objective becomes secured
//   DOMINATION FIRE (Tactical Brethren)           unit_has_shot: one enemy unit hit is suppressed (-1 to hit)
//   MASTERFUL TACTICS (Tactical Brethren)         enemy_ended_move: D6" (6" tactical doctrine) normal move
//   ADAMANTINE TERROR (Ironclad Champions)        fight_phase_start: engaged enemies battle-shock at -1
//   UPSTOPPABLE ADVANCE (Ironclad Champions)      unit_selected_to_move / unit_declares_charge: MOBILE this phase
//   FOR THE EMPEROR! (Tacticus Firestorm Force)   command_phase_main / command_phase_opponent: +1 OC this turn
//
// Godot's in-place writes (clear; MissionManager.secure_objective) are diffs
// here; dice come from env.ctx.seeds (RulesEngine.make_rng()); the Game Log
// line (Common.game_log) is core gameLog, keeping the module's logger line.

import { snapshotSharingStatic } from '../../core/shared-snapshot.ts';
import type { Change } from '../../core/diff.ts';
import { toInt } from '../../compat/strings.ts';
import { vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { applyMortalWounds, applyMortalWoundsSpilling } from '../../damage/mortal-wounds.ts';
import { godotDefect } from '../../engine/defects.ts';
import { canMoveThrough11e } from '../../geometry/terrain.ts';
import { engagementRangeInches } from '../../geometry/measure.ts';
import { modelGapToObjectiveRangePx } from '../../missions/objectiveRange.ts';
import { secureObjective } from '../../missions/secured.ts';
import { missionState } from '../../missions/state.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { terrainFeatures } from '../../phases/setup/placement.ts';
import { createAttackEnv } from '../../attack/env.ts';
import { forceBattleShockTest } from '../../abilities/faction.ts';
import { commandPhaseQueries, withScratch } from '../custodes/common.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { getEligibleTargets } from '../../rules/targeting.ts';
import type { HookEnv } from '../hooks.ts';
import { PX_PER_INCH, activePlayer, attachedGroupIds, battleRound, codexRollDice, gbool, gint, gstr, groupLabel, groupTargetEntry, headId, inPlaceDiffs, isAlive, isBattleShocked, setFlagDiffs, unit, unitName } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  doctrineActiveId,
  engagedEnemyIds,
  enemyHeads,
  eraseFlagsInPlace,
  friendlyHeads,
  groupDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupIn,
  groupInObjectiveRange,
  groupInRangeOfAnyObjective,
  groupPoints,
  groupUnion,
  isEngaged,
  isOnBattlefield,
  logInfo,
  loadoutOf,
  nearestEnemyInches,
  objectiveController,
  objectiveLabel,
  objectiveSecuredBy,
  objectives,
  pos,
} from '../astartes/common.ts';
import type { SmCodexGroup } from './group-api.ts';
import { gameLog } from '../../core/game-log.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Godot str() of an int Array. */
const gdIntArr = (a: readonly number[]): string => `[${a.join(', ')}]`;
const ITEM = '3.6 Space Marines stratagems';

export const CSV_GUNSHIP = 'gunship-extraction-terminator-storm-force';
export const CSV_IMPACT = 'armoured-impact-gravis-linebreaker-force';
export const CSV_PUSH = 'purgation-push-gravis-linebreaker-force';
export const CSV_HAIL = 'hail-of-vengeance-devastator-brethren';
export const CSV_SUPPRESSION = 'suppression-volleys-gravis-siege-force';
export const CSV_STAND = 'stand-unyielding-gravis-siege-force';
export const CSV_DOMINATION = 'domination-fire-tactical-brethren';
export const CSV_MASTERFUL = 'masterful-tactics-tactical-brethren';
export const CSV_ADAMANTINE = 'adamantine-terror-ironclad-champions';
export const CSV_UPSTOPPABLE = 'upstoppable-advance-ironclad-champions';
export const CSV_EMPEROR = 'for-the-emperor-tacticus-firestorm-force';

export const W_FIGHT_END = 'fight_phase_end';
export const W_FIGHT_START = 'fight_phase_start';
export const W_ENDED_CHARGE = 'unit_ended_charge_move';
export const W_HAS_SHOT = 'unit_has_shot';
export const W_ENEMY_HAS_SHOT = 'enemy_has_shot';
export const W_MOVEMENT_END = 'movement_phase_end';
export const W_ENEMY_ENDED_MOVE = 'enemy_ended_move';
export const W_SELECTED_TO_MOVE = 'unit_selected_to_move';
export const W_DECLARES_CHARGE = 'unit_declares_charge';
export const W_COMMAND = 'command_phase_main';
/** New window (WP-M3b): the opponent's Command phase. */
export const W_COMMAND_OPPONENT = 'command_phase_opponent';

/** The engine's MOBILE grant (13.06 terrain checks). */
export const FLAG_MOBILE = 'ork11e_mobile';
export const FLAG_UPSTOPPABLE = 'sm11e_upstoppable_advance';
export const FLAG_UPSTOPPABLE_HAD = 'sm11e_upstoppable_had_mobile';
/** Turn stamp: not eligible to embark this turn. */
export const FLAG_NO_EMBARK = 'sm11e_no_embark';
/** Engine flag, cleared at the end of the turn. */
export const FLAG_CANNOT_CHARGE = 'cannot_charge';
/** On the ENEMY: {player, round}. */
export const FLAG_SUPPRESSED = 'sm11e_suppressed';
export const FLAG_DOMINATION_TARGET = 'sm11e_domination_target';
/** Turn stamp: +1 OC this turn. */
export const FLAG_EMPEROR = 'sm11e_for_the_emperor';
export const FLAG_STAND = 'sm11e_stand_unyielding';

const KW_AA = 'ADEPTUS ASTARTES';
export const PUSH_INCHES = 5.0;
export const MASTERFUL_RANGE_IN = 8.0;
export const IMPACT_PASS = 3;
const MOVE_TYPES = ['normal', 'advance', 'fall_back'];

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SMCodexBAction: ${msg}`);
}

/** SMCodexBAction._name (:659). */
export function stratName(csv: string): string {
  switch (csv) {
    case CSV_GUNSHIP: return 'GUNSHIP EXTRACTION';
    case CSV_IMPACT: return 'ARMOURED IMPACT';
    case CSV_PUSH: return 'PURGATION PUSH';
    case CSV_HAIL: return 'HAIL OF VENGEANCE';
    case CSV_SUPPRESSION: return 'SUPPRESSION VOLLEYS';
    case CSV_STAND: return 'STAND UNYIELDING';
    case CSV_DOMINATION: return 'DOMINATION FIRE';
    case CSV_MASTERFUL: return 'MASTERFUL TACTICS';
    case CSV_ADAMANTINE: return 'ADAMANTINE TERROR';
    case CSV_UPSTOPPABLE: return 'UPSTOPPABLE ADVANCE';
    case CSV_EMPEROR: return 'FOR THE EMPEROR!';
  }
  return csv;
}

function doctrine(state: Dict, unitId: string, d: string): boolean {
  for (const gid of attachedGroupIds(state, headId(state, unitId))) if (doctrineActiveId(state, gid, d)) return true;
  return false;
}

/**
 * SMCodexBAction._shock_immune (:672): CommandPhase._has_battle_shock_immunity
 * (FEARLESS / And They Shall Know No Fear) over the unit's meta, through
 * ctx.services.CommandPhase (2.11).
 */
function shockImmune(env: HookEnv, state: Dict, unitId: string): boolean {
  const meta = dictOr(unit(state, unitId).meta);
  return commandPhaseQueries(env)._has_battle_shock_immunity(arrOr(meta.keywords), arrOr(meta.abilities));
}

/** SMCodexBAction._engaged_enemy_heads (:694). */
export function engagedEnemyHeads(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  for (const eid of engagedEnemyIds(state, unitId)) {
    const h = headId(state, eid);
    if (h !== '' && !out.includes(h)) out.push(h);
  }
  return out;
}

/** SMCodexBAction._models_engaged_with (:704): "component:index" keys of unitId's models within ER of any enemy model. */
export function modelsEngagedWith(state: Dict, unitId: string, enemyId: string): string[] {
  const out: string[] = [];
  const erIn = engagementRangeInches();
  for (const gid of attachedGroupIds(state, unitId)) {
    const models: Dict[] = unit(state, gid).models ?? [];
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      let engaged = false;
      for (const eg of attachedGroupIds(state, headId(state, enemyId))) {
        for (const em of unit(state, eg).models ?? []) {
          if (!gbool(em.alive ?? true) || em.position === null || em.position === undefined) continue;
          if (modelDistancePxState(m, em) / PX_PER_INCH <= erIn + 0.001) {
            engaged = true;
            break;
          }
        }
        if (engaged) break;
      }
      if (engaged) out.push(`${gid}:${i}`);
    }
  }
  return out;
}

/** SMCodexBAction._hit_enemy_heads (:727): enemy heads in ctx.hit_unit_ids (the post-shot window). */
export function hitEnemyHeads(state: Dict, player: number, ctx: Dict): string[] {
  const out: string[] = [];
  for (const tid of ctx?.hit_unit_ids ?? []) {
    const h = headId(state, gstr(tid));
    const hu = unit(state, h);
    if (Object.keys(hu).length === 0 || gint(hu.owner, 0) === player || out.includes(h) || !isOnBattlefield(hu)) continue;
    out.push(h);
  }
  return out;
}

function pickHit(state: Dict, player: number, ctx: Dict): string {
  const hit = hitEnemyHeads(state, player, ctx);
  const sec = headId(state, gstr(ctx?.secondary_id ?? ''));
  if (sec !== '' && hit.includes(sec)) return sec;
  return hit.length > 0 ? hit[0] : '';
}

/** SMCodexBAction._weapons_in_range (:743): RulesEngine.get_eligible_targets(shooter)[target].weapons_in_range. */
function weaponsInRange(env: HookEnv, shooterId: string, targetId: string): string[] {
  if (targetId === '') return [];
  const deps = createAttackEnv(env.ctx, env.state, loadoutOf(env)).targeting;
  const elig = getEligibleTargets(shooterId, env.state, deps);
  return Object.hasOwn(elig, targetId) ? elig[targetId].weapons_in_range : [];
}

/**
 * SMCodexBAction._mortal_wounds (:752): the bodyguard first, spilling to the
 * Attached unit's characters (RulesEngine.apply_mortal_wounds on a fresh
 * snapshot each; FNP only for the first component: Godot passes make_rng()
 * for the first and null after).
 */
export function mortalWounds(env: HookEnv, unitId: string, mw: number): { diffs: Change[]; casualties: number } {
  const out = { diffs: [] as Change[], casualties: 0 };
  if (mw <= 0) return out;
  // GODOT DEFECT Z5-A1 (copied: FNP for the first component only, post-FNP spill); fixed (!godotDefect): every component
  // resolves the wounds it takes with its own FNP, the rest spill (damage/mortal-wounds.ts applyMortalWoundsSpilling).
  if (!godotDefect(env.ctx, 'Z5-A1')) return applyMortalWoundsSpilling(env, attachedGroupIds(env.state, headId(env.state, unitId)), mw, snapshotSharingStatic(env.state));
  let remaining = mw;
  let first = true;
  for (const gid of attachedGroupIds(env.state, headId(env.state, unitId))) {
    if (remaining <= 0) break;
    const u = unit(env.state, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m of u.models ?? []) if (gbool(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1, 1);
    const board = snapshotSharingStatic(env.state);
    const res = applyMortalWounds({ ctx: env.ctx, state: board }, gid, remaining, board, first ? env.ctx.seeds.make() : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += res.casualties;
    remaining = Math.max(0, res.wounds_applied - pool);
  }
  return out;
}

/** SMCodexBAction._objective_gap_inches (:781): smallest distance a model must cover to be within range of an objective. */
export function objectiveGapInches(state: Dict, unitId: string): number {
  const features = stateTerrainPieces(state);
  let best = Infinity;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      for (const obj of objectives(state)) best = Math.min(best, modelGapToObjectiveRangePx(m, obj, features) / PX_PER_INCH);
    }
  }
  return best;
}

/** SMCodexBAction._centroid (:795) in float32 px (Vector2.INF when no model). */
function centroid(state: Dict, unitId: string): V | null {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) {
        const p = pos(m);
        const s = vec(sx + Math.fround(p.x), sy + Math.fround(p.y));
        sx = s.x;
        sy = s.y;
        n += 1;
      }
    }
  }
  return n > 0 ? vec(sx / n, sy / n) : null;
}

/** SMCodexBAction._mobile_helps (:807): dense terrain blocks the straight line and MOBILE lets the unit through. */
export function mobileHelps(state: Dict, unitId: string, destUnitId: string): boolean {
  let dest = destUnitId;
  if (dest === '') {
    let best = Infinity;
    for (const eid of enemyHeads(state, gint(unit(state, unitId).owner, 0))) {
      const d = groupDistanceInches(state, unitId, eid);
      if (d < best) {
        best = d;
        dest = eid;
      }
    }
  }
  if (dest === '') return false;
  const a = centroid(state, unitId);
  const b = centroid(state, headId(state, dest));
  if (a === null || b === null) return false;
  const kws: string[] = (dictOr(unit(state, unitId).meta).keywords ?? []).map((k: unknown) => gstr(k));
  // TerrainManager.terrain_features with the traversal fields (height / dense / walls):
  // missions/util stateTerrainPieces keeps only id/class/polygon (no dense blocker).
  const features = terrainFeatures(state);
  const ain = { x: a.x / PX_PER_INCH, y: a.y / PX_PER_INCH };
  const bin = { x: b.x / PX_PER_INCH, y: b.y / PX_PER_INCH };
  if (canMoveThrough11e(kws, ain, bin, features).allowed) return false;
  return canMoveThrough11e(kws, ain, bin, features, ['MOBILE']).allowed;
}

/** MissionManager.is_objective_active (MissionManager.gd:3395): not removed and not burned. */
function isObjectiveActive(state: Dict, objId: string): boolean {
  const ms = missionState(state);
  return !(ms.removed_objectives ?? []).includes(objId) && !(ms.burned_objectives_arr ?? []).includes(objId);
}

/**
 * SMCodexBAction.controlled_objectives (:609): objectives the unit is
 * controlling — within range of one its player controls, OC >= 1, not
 * battle-shocked; already-secured ones excluded.
 */
export function controlledObjectives(state: Dict, unitId: string, player: number): string[] {
  const out: string[] = [];
  const head = headId(state, unitId);
  const u = unit(state, head);
  if (Object.keys(u).length === 0 || isBattleShocked(u)) return out;
  const oc = gint(dictOr(dictOr(u.meta).stats).objective_control ?? 0, 0);
  if (oc <= 0) return out;
  for (const obj of objectives(state)) {
    const oid = gstr(dictOr(obj).id ?? '');
    if (oid === '') continue;
    if (!isObjectiveActive(state, oid)) continue;
    if (objectiveController(state, oid) !== player) continue;
    if (objectiveSecuredBy(state, oid) === player) continue;
    if (groupInObjectiveRange(state, head, obj)) out.push(oid);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Engine consumers (reached through SMCodexB's hooks)
// ---------------------------------------------------------------------------

/** SMCodexBAction.turn_stamp (:337): "<battle round>:<active player>". */
export function turnStamp(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}`;
}

/** SMCodexBAction.oc_bonus (:341): FOR THE EMPEROR! +1 OC this turn. */
export function ocBonus(state: Dict, u: Dict): number {
  const s = dictOr(u?.flags)[FLAG_EMPEROR];
  return s !== null && s !== undefined && gstr(s) === turnStamp(state) ? 1 : 0;
}

/** SMCodexBAction.embark_blocked (:346): PURGATION PUSH, not eligible to embark this turn. */
export function embarkBlocked(state: Dict, u: Dict): boolean {
  const s = dictOr(u?.flags)[FLAG_NO_EMBARK];
  return s !== null && s !== undefined && gstr(s) === turnStamp(state);
}

/**
 * SMCodexBAction.suppressed_active (:353): DOMINATION FIRE "until the start of
 * your next turn" — active through round R and, in round R+1, until P's turn.
 */
export function suppressedActive(state: Dict, u: Dict): boolean {
  const s = dictOr(u?.flags)[FLAG_SUPPRESSED];
  if (!isDict(s)) return false;
  const p = gint(s.player, 0);
  const r = gint(s.round, 0);
  const now = battleRound(state);
  if (now === r) return true; // Same round: P's own turn (when it was used) or the opponent's turn after it.
  return now === r + 1 && activePlayer(state) !== p;
}

/** SMCodexBAction.merge_attack_mods (:367): a suppressed attacker's attacks have -1 to hit. */
export function mergeAttackMods(state: Dict, m: Dict, actor: Dict): void {
  if (suppressedActive(state, actor)) {
    m.hit_minus = true;
    if (!Object.hasOwn(m, 'sources')) m.sources = [];
    (m.sources as Dict[]).push({ name: 'Domination Fire', kind: 'hit', effect: 'minus_one', note: 'attacker is suppressed' });
  }
}

/** SMCodexBAction.opponent_command_window_entries (:377): only when the non-active player has a stratagem in that window. */
export function opponentCommandWindowEntries(activePl: number, hasWindowStrat: (player: number, windowId: string) => boolean): Dict[] {
  const other = activePl === 1 ? 2 : 1;
  if (!hasWindowStrat(other, W_COMMAND_OPPONENT)) return [];
  return [{ player: other, window_id: W_COMMAND_OPPONENT, ctx: { phase: 'command', header: `Player ${activePl}'s Command phase — your stratagems` } }];
}

// ---------------------------------------------------------------------------
// Targets / checks (:390-540)
// ---------------------------------------------------------------------------

function candidates(state: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  const selected = (): string[] => [headId(state, gstr(ctx?.unit_id ?? ''))];
  switch (csv) {
    case CSV_GUNSHIP:
      return windowId === W_FIGHT_END ? friendlyHeads(state, player) : [];
    case CSV_IMPACT:
      return windowId === W_ENDED_CHARGE ? selected() : [];
    case CSV_PUSH: case CSV_SUPPRESSION: case CSV_DOMINATION:
      return windowId === W_HAS_SHOT ? selected() : [];
    case CSV_HAIL: {
      if (windowId !== W_ENEMY_HAS_SHOT) return [];
      const out: string[] = [];
      for (const tid of ctx?.destroyed_unit_ids ?? []) {
        const h = headId(state, gstr(tid));
        if (h !== '' && !out.includes(h)) out.push(h);
      }
      return out;
    }
    case CSV_STAND:
      return windowId === W_MOVEMENT_END ? friendlyHeads(state, player) : [];
    case CSV_MASTERFUL:
      return windowId === W_ENEMY_ENDED_MOVE ? friendlyHeads(state, player) : [];
    case CSV_ADAMANTINE:
      return windowId === W_FIGHT_START ? friendlyHeads(state, player) : [];
    case CSV_UPSTOPPABLE:
      if (windowId !== W_SELECTED_TO_MOVE && windowId !== W_DECLARES_CHARGE) return [];
      return selected();
    case CSV_EMPEROR:
      return windowId === W_COMMAND || windowId === W_COMMAND_OPPONENT ? friendlyHeads(state, player) : [];
  }
  return [];
}

function entryExtra(state: Dict, csv: string, player: number, unitId: string, ctx: Dict): Dict {
  const opts: Dict[] = [];
  switch (csv) {
    case CSV_IMPACT: {
      for (const eid of engagedEnemyHeads(state, unitId)) opts.push({ id: eid, label: `${groupLabel(state, eid)} (${modelsEngagedWith(state, unitId, eid).length} of your models engaged)` });
      // StableSort.sort(opts, a > b on the count after "("): descending, stable.
      const n = (o: Dict): number => toInt(gstr(o.label).split('(')[1] ?? '');
      opts.sort((a, b) => n(b) - n(a));
      return { secondary: { kind: 'unit', prompt: `ARMOURED IMPACT: select one enemy unit engaged with ${unitName(state, unitId)} — one D6 per engaged model, 3+ = 1 mortal wound`, options: opts } };
    }
    case CSV_SUPPRESSION: case CSV_DOMINATION: {
      for (const eid of hitEnemyHeads(state, player, ctx)) opts.push({ id: eid, label: groupLabel(state, eid) });
      const what = csv === CSV_SUPPRESSION ? 'it makes a battle-shock roll at -1' : 'it is suppressed (-1 to hit) until the start of your next turn';
      return { secondary: { kind: 'unit', prompt: `${stratName(csv)}: select one enemy unit hit by those attacks — ${what}`, options: opts } };
    }
    case CSV_STAND:
      for (const oid of controlledObjectives(state, unitId, player)) opts.push({ id: oid, label: objectiveLabel(state, oid) });
      return { secondary: { kind: 'objective', prompt: `STAND UNYIELDING: select one objective ${unitName(state, unitId)} is controlling — it becomes secured`, options: opts } };
  }
  return {};
}

function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): Check {
  const state = env.state;
  const sname = stratName(csv);
  const head = headId(state, targetUnitId);
  const u = unit(state, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  const myTurn = activePlayer(state) === player;
  const has = (k: string): boolean => Object.hasOwn(ctx ?? {}, k);
  switch (csv) {
    case CSV_GUNSHIP:
      if (!(groupHasKeyword(state, head, KW_AA) && groupHasKeyword(state, head, 'TERMINATOR'))) return no('GUNSHIP EXTRACTION can only target an ADEPTUS ASTARTES TERMINATOR unit');
      if (myTurn) return no("GUNSHIP EXTRACTION: only at the end of your opponent's Fight phase");
      if (isEngaged(state, head)) return no('GUNSHIP EXTRACTION can only target an unengaged unit');
      break;
    case CSV_IMPACT:
      if (!groupHasKeyword(state, head, 'GRAVIS')) return no('ARMOURED IMPACT can only target a GRAVIS unit');
      if (!myTurn) return no('ARMOURED IMPACT: only in your Charge phase');
      if (engagedEnemyHeads(state, head).length === 0) return no('ARMOURED IMPACT: your unit is not engaged with an enemy unit');
      break;
    case CSV_PUSH:
      if (!groupHasKeyword(state, head, 'GRAVIS')) return no('PURGATION PUSH can only target a GRAVIS unit');
      if (!myTurn) return no('PURGATION PUSH: only in your Shooting phase');
      if (isEngaged(state, head)) return no('PURGATION PUSH: your unit must be unengaged');
      if (objectiveGapInches(state, head) > PUSH_INCHES + 0.001) return no('PURGATION PUSH: no objective within reach of a 5" move (the move must end within range of one)');
      break;
    case CSV_HAIL: {
      if (!groupHasKeyword(state, head, KW_AA)) return no('HAIL OF VENGEANCE can only target an ADEPTUS ASTARTES unit');
      if (myTurn) return no("HAIL OF VENGEANCE: only in your opponent's Shooting phase");
      if (has('destroyed_unit_ids') && !groupIn(state, head, ctx.destroyed_unit_ids ?? [])) return no('HAIL OF VENGEANCE: those attacks destroyed no model in that unit');
      const attacker = headId(state, gstr(ctx?.attacker_unit_id ?? ''));
      const a = unit(state, attacker);
      if (Object.keys(a).length === 0 || !isOnBattlefield(a) || gint(a.owner, 0) === player) return no('HAIL OF VENGEANCE: the enemy unit that shot is no longer on the battlefield');
      if (isEngaged(state, head)) return no('HAIL OF VENGEANCE: normal shooting needs an unengaged unit');
      if (weaponsInRange(env, head, attacker).length === 0) return no(`HAIL OF VENGEANCE: no ranged weapon of that unit can target ${unitName(state, attacker)}`);
      break;
    }
    case CSV_SUPPRESSION: case CSV_DOMINATION: {
      if (csv === CSV_SUPPRESSION && !groupHasKeyword(state, head, 'GRAVIS')) return no('SUPPRESSION VOLLEYS can only target a GRAVIS unit');
      if (csv === CSV_DOMINATION && !groupHasKeyword(state, head, KW_AA)) return no('DOMINATION FIRE can only target an ADEPTUS ASTARTES unit');
      if (!myTurn) return no(`${sname}: only in your Shooting phase`);
      const selected = gstr(ctx?.unit_id ?? '');
      if (selected !== '' && headId(state, selected) !== head) return no(`${sname} must target the unit that has shot`);
      if (has('hit_unit_ids') && hitEnemyHeads(state, player, ctx).length === 0) return no(`${sname}: those attacks hit no enemy unit`);
      break;
    }
    case CSV_STAND:
      if (!groupHasKeyword(state, head, 'GRAVIS')) return no('STAND UNYIELDING can only target a GRAVIS unit');
      if (!myTurn) return no('STAND UNYIELDING: only at the end of your Movement phase');
      if (controlledObjectives(state, head, player).length === 0) return no(`STAND UNYIELDING: ${unitName(state, head)} is not controlling an objective (that is not already secured)`);
      break;
    case CSV_MASTERFUL: {
      if (!(groupHasKeyword(state, head, KW_AA) && groupHasAnyKeyword(state, head, ['INFANTRY', 'MOUNTED']))) return no('MASTERFUL TACTICS can only target an ADEPTUS ASTARTES INFANTRY/MOUNTED unit');
      if (myTurn) return no("MASTERFUL TACTICS: only in your opponent's Movement phase");
      if (isEngaged(state, head)) return no('MASTERFUL TACTICS: the unit must be unengaged');
      const enemy = headId(state, gstr(ctx?.enemy_unit_id ?? ''));
      if (has('enemy_unit_id')) {
        if (enemy === '' || Object.keys(unit(state, enemy)).length === 0) return no('MASTERFUL TACTICS: no enemy unit ended a move');
        if (groupDistanceInches(state, head, enemy) > MASTERFUL_RANGE_IN + 0.001) return no('MASTERFUL TACTICS: the enemy unit did not end its move within 8" of that unit');
      }
      break;
    }
    case CSV_ADAMANTINE:
      if (!groupHasKeyword(state, head, 'DREADNOUGHT')) return no('ADAMANTINE TERROR can only target a DREADNOUGHT unit');
      if (engagedEnemyHeads(state, head).length === 0) return no('ADAMANTINE TERROR: no enemy unit is engaged with your unit');
      break;
    case CSV_UPSTOPPABLE: {
      if (!groupHasKeyword(state, head, 'DREADNOUGHT')) return no('UPSTOPPABLE ADVANCE can only target a DREADNOUGHT unit');
      if (!myTurn) return no('UPSTOPPABLE ADVANCE: only in your Movement or Charge phase');
      const selectedU = gstr(ctx?.unit_id ?? '');
      if (selectedU !== '' && headId(state, selectedU) !== head) return no('UPSTOPPABLE ADVANCE must target the unit that was selected to move / declared a charge');
      if (windowId === W_SELECTED_TO_MOVE && has('move_type') && !MOVE_TYPES.includes(gstr(ctx.move_type ?? ''))) return no(`UPSTOPPABLE ADVANCE: not for a ${gstr(ctx.move_type ?? '')} move`);
      break;
    }
    case CSV_EMPEROR:
      if (!groupHasKeyword(state, head, 'TACTICUS')) return no('FOR THE EMPEROR! can only target a TACTICUS unit');
      if (!groupInRangeOfAnyObjective(state, head)) return no('FOR THE EMPEROR!: that unit is not within range of an objective');
      if (windowId === W_COMMAND && !myTurn) return no('FOR THE EMPEROR!: the Command phase window of the active player');
      if (windowId === W_COMMAND_OPPONENT && myTurn) return no("FOR THE EMPEROR!: the opponent's Command phase window");
      break;
  }
  return OK;
}

// ---------------------------------------------------------------------------
// Effects (:545-605)
// ---------------------------------------------------------------------------

/** SMCodexBAction._armoured_impact (:545). */
function armouredImpact(env: HookEnv, player: number, head: string, ctx: Dict): Change[] {
  const state = env.state;
  const enemies = engagedEnemyHeads(state, head);
  let enemy = headId(state, gstr(ctx?.secondary_id ?? ''));
  if (enemy === '' || !enemies.includes(enemy)) {
    let best = -1;
    for (const eid of enemies) {
      const n = modelsEngagedWith(state, head, eid).length;
      if (n > best) {
        best = n;
        enemy = eid;
      }
    }
  }
  if (enemy === '') {
    env.ctx.logger.error(`SMCodexBAction: ARMOURED IMPACT — ${head} is engaged with no enemy unit; no roll`);
    return [];
  }
  const nModels = modelsEngagedWith(state, head, enemy).length;
  const rolls = codexRollDice(env.ctx.seeds.make(), nModels, 6);
  let mw = 0;
  for (const r of rolls) if (r >= IMPACT_PASS) mw += 1;
  const res = mortalWounds(env, enemy, mw);
  log(env, player, `ARMOURED IMPACT: ${groupLabel(state, head)} rolls ${nModels} D6 (one per model engaged with ${groupLabel(state, enemy)}) [${rolls.join(', ')}] — ${mw} x 3+ = ${mw} mortal wound(s), ${res.casualties} model(s) destroyed`);
  return res.diffs;
}

/**
 * SMCodexBAction._battle_shock_diffs (:581): battle-shock rolls at -1 for each
 * unit (immune units make no roll) through
 * FactionAbilityManager.force_battle_shock_test, Leadership from
 * CommandPhase._get_effective_leadership (ctx.services.CommandPhase, 2.11).
 * Godot applied each failed roll to GameState before the next unit's test:
 * the tests run on a scratch copy and the hook returns every applied change.
 * One RulesEngine.make_rng() per roll, made after the MOB MENTALITY return.
 */
function battleShockDiffs(env: HookEnv, player: number, unitIds: string[], source: string): Change[] {
  const lines: string[] = [];
  const { diffs } = withScratch(env.state, (s) => {
    for (const eid of unitIds) {
      let line = `${source}: ${groupLabel(s.state, eid)}`;
      if (shockImmune(env, s.state, eid)) line += ' is immune to battle-shock — no roll';
      else {
        const ld = commandPhaseQueries(env)._get_effective_leadership(s.state, eid);
        let g: ReturnType<HookEnv['ctx']['seeds']['make']> | null = null;
        const rng = { randi_range: (a: number, b: number): number => (g ??= env.ctx.seeds.make()).randiRange(a, b) };
        const r = forceBattleShockTest(env.ctx, s.state, s.tx, eid, ld, rng, -1, source);
        const dice = arrOr(r.dice) as number[];
        if (gbool(r.auto_passed ?? false)) env.ctx.logger.info(`FactionAbilityManager: ${source} — forced Battle-shock test for ${eid} AUTO-PASSED (MOB MENTALITY)`);
        else env.ctx.logger.info(`FactionAbilityManager: ${source} — forced Battle-shock test for ${eid}: ${dice[0]}+${dice[1]}-1=${gint(r.total ?? 0)} vs Ld ${gint(r.leadership ?? 0)} -> ${gbool(r.passed ?? true) ? 'PASSED' : 'FAILED (battle-shocked)'}${gstr(r.rerolled_by ?? '') !== '' ? ` (re-rolled: ${gstr(r.rerolled_by)})` : ''}`);
        line += ` makes a battle-shock roll: ${gdIntArr(arrOr(r.dice) as number[])} -1 = ${gint(r.total ?? 0)} vs Ld ${gint(r.leadership ?? 0)} — ${gbool(r.passed ?? true) ? 'passed' : 'FAILED, battle-shocked'}`;
      }
      lines.push(line);
    }
  });
  for (const line of lines) log(env, player, line);
  return diffs;
}

/** SMCodexBAction._stand_apply (:583): MissionManager.secure_objective (army-level, 14.03) + the marker. */
function standApply(env: HookEnv, head: string, player: number, ctx: Dict): Change[] {
  const state = env.state;
  const objs = controlledObjectives(state, head, player);
  let objId = gstr(ctx?.secondary_id ?? '');
  if (objId === '' && objs.length > 0) objId = objs[0];
  if (objId === '' || !objs.includes(objId)) {
    env.ctx.logger.error(`SMCodexBAction: STAND UNYIELDING — ${head} controls no objective ${objId}; nothing secured`);
    return [];
  }
  // 14.03: secured by the ARMY (no source unit): it stays under the player's control even if this unit leaves or is destroyed.
  const diffs = secureObjective(state, objId, player, '');
  log(env, player, `STAND UNYIELDING: ${groupLabel(state, head)} secures ${objectiveLabel(state, objId)}`);
  diffs.push(...setFlagDiffs([head], FLAG_STAND, objId));
  return diffs;
}

// ---------------------------------------------------------------------------
// Handler API (:112-332)
// ---------------------------------------------------------------------------

export const smCodexBAction: SmCodexGroup = {
  name: 'SMCodexBAction',
  ids: [CSV_GUNSHIP, CSV_IMPACT, CSV_PUSH, CSV_HAIL, CSV_SUPPRESSION, CSV_STAND, CSV_DOMINATION, CSV_MASTERFUL, CSV_ADAMANTINE, CSV_UPSTOPPABLE, CSV_EMPEROR],
  implemented: { [CSV_GUNSHIP]: true, [CSV_IMPACT]: true, [CSV_PUSH]: true, [CSV_HAIL]: true, [CSV_SUPPRESSION]: true, [CSV_STAND]: true, [CSV_DOMINATION]: true, [CSV_MASTERFUL]: true, [CSV_ADAMANTINE]: true, [CSV_UPSTOPPABLE]: true, [CSV_EMPEROR]: true },
  aiKind: {
    [CSV_GUNSHIP]: 'utility', [CSV_IMPACT]: 'offensive', [CSV_PUSH]: 'utility', [CSV_HAIL]: 'offensive', [CSV_SUPPRESSION]: 'offensive', [CSV_STAND]: 'utility',
    [CSV_DOMINATION]: 'offensive', [CSV_MASTERFUL]: 'utility', [CSV_ADAMANTINE]: 'offensive', [CSV_UPSTOPPABLE]: 'utility', [CSV_EMPEROR]: 'utility',
  },

  /** :112 */
  eligibleTargets(env, strat, player, windowId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    const out: Dict[] = [];
    for (const uid of candidates(env.state, csv, player, windowId, ctx)) {
      if (check(env, csv, player, uid, windowId, ctx).ok) out.push(groupTargetEntry(env.state, uid, entryExtra(env.state, csv, player, uid, ctx)));
    }
    return out;
  },

  /** :121 */
  validate(env, strat, player, targetUnitId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    if (!(this.implemented[csv] ?? false)) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
    if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
    const windowId = gstr(ctx?.window_id ?? '');
    const c = check(env, csv, player, targetUnitId, windowId, ctx);
    if (!c.ok) return c;
    const sec = gstr(ctx?.secondary_id ?? '');
    if (sec !== '') {
      const head = headId(state, targetUnitId);
      switch (csv) {
        case CSV_IMPACT:
          if (!engagedEnemyIds(state, head).includes(sec) && !engagedEnemyHeads(state, head).includes(headId(state, sec))) return no(`ARMOURED IMPACT: ${unitName(state, sec)} is not engaged with your unit`);
          break;
        case CSV_SUPPRESSION: case CSV_DOMINATION:
          if (!hitEnemyHeads(state, player, ctx).includes(headId(state, sec))) return no(`${stratName(csv)}: ${unitName(state, sec)} was not hit by those attacks`);
          break;
        case CSV_STAND:
          if (!controlledObjectives(state, head, player).includes(sec)) return no(`STAND UNYIELDING: your unit is not controlling ${objectiveLabel(state, sec)}`);
          break;
      }
    }
    return c;
  },

  /** :147 */
  apply(env, strat, targetUnitId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const head = headId(state, targetUnitId);
    const group = attachedGroupIds(state, head);
    const player = gint(unit(state, head).owner, 0);
    const label = groupLabel(state, head);
    switch (csv) {
      case CSV_GUNSHIP:
        log(env, player, `GUNSHIP EXTRACTION: ${label} is placed in strategic reserves`);
        return { diffs: [], followup: { type: 'strategic_reserves', unit_id: head, source: 'GUNSHIP EXTRACTION' } };
      case CSV_IMPACT:
        return armouredImpact(env, player, head, ctx);
      case CSV_PUSH: {
        const stamp = turnStamp(state);
        const pd = setFlagDiffs(group, FLAG_CANNOT_CHARGE, true);
        pd.push(...setFlagDiffs(group, FLAG_NO_EMBARK, stamp));
        log(env, player, `PURGATION PUSH: ${label} can make a normal move of up to 5" that must end within range of an objective — it is not eligible to declare a charge or embark this turn`);
        return { diffs: pd, followup: { type: 'reactive_normal_move', unit_id: head, max_inches: PUSH_INCHES, end_condition: 'within_objective_range', source: 'PURGATION PUSH' } };
      }
      case CSV_HAIL: {
        const forced = headId(state, gstr(ctx?.attacker_unit_id ?? ''));
        log(env, player, `HAIL OF VENGEANCE: ${label} shoots (normal shooting) and can only target ${groupLabel(state, forced)}`);
        return { diffs: [], followup: { type: 'shoot', unit_id: head, forced_target_id: forced, source: 'HAIL OF VENGEANCE' } };
      }
      case CSV_SUPPRESSION: {
        const enemy = pickHit(state, player, ctx);
        if (enemy === '') {
          env.ctx.logger.error(`SMCodexBAction: SUPPRESSION VOLLEYS — no enemy unit hit by ${head}'s attacks; no roll`);
          return [];
        }
        return battleShockDiffs(env, player, [enemy], 'SUPPRESSION VOLLEYS');
      }
      case CSV_STAND:
        return standApply(env, head, player, ctx);
      case CSV_DOMINATION: {
        const target = pickHit(state, player, ctx);
        if (target === '') {
          env.ctx.logger.error(`SMCodexBAction: DOMINATION FIRE — no enemy unit hit by ${head}'s attacks; nothing suppressed`);
          return [];
        }
        const dd = setFlagDiffs(attachedGroupIds(state, target), FLAG_SUPPRESSED, { player, round: battleRound(state) });
        dd.push(...setFlagDiffs(group, FLAG_DOMINATION_TARGET, target));
        log(env, player, `DOMINATION FIRE: ${groupLabel(state, target)} is suppressed until the start of Player ${player}'s next turn — its attacks have -1 to hit`);
        return dd;
      }
      case CSV_MASTERFUL: {
        const tactical = doctrine(state, head, 'tactical');
        let inches = 6;
        let roll = 0;
        if (!tactical) {
          roll = codexRollDice(env.ctx.seeds.make(), 1, 6)[0];
          inches = roll;
        }
        log(env, player, `MASTERFUL TACTICS: ${label} ${tactical ? 'has the tactical doctrine' : `rolls D6 = ${roll}`} — it can make a normal move of up to ${inches}"`);
        return { diffs: [], followup: { type: 'reactive_normal_move', unit_id: head, max_inches: inches, roll, source: 'MASTERFUL TACTICS' } };
      }
      case CSV_ADAMANTINE: {
        const enemies = engagedEnemyHeads(state, head);
        if (enemies.length === 0) {
          env.ctx.logger.error(`SMCodexBAction: ADAMANTINE TERROR — no enemy unit engaged with ${head}; no roll`);
          return [];
        }
        return battleShockDiffs(env, player, enemies, 'ADAMANTINE TERROR');
      }
      case CSV_UPSTOPPABLE: {
        const diffs: Change[] = [];
        for (const gid of group) diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_UPSTOPPABLE_HAD}`, value: gbool(dictOr(unit(state, gid).flags)[FLAG_MOBILE] ?? false) } as Change);
        diffs.push(...setFlagDiffs(group, FLAG_MOBILE, true));
        diffs.push(...setFlagDiffs(group, FLAG_UPSTOPPABLE, true));
        log(env, player, `UPSTOPPABLE ADVANCE: ${label} has MOBILE (moves through dense terrain) this phase`);
        return diffs;
      }
      case CSV_EMPEROR: {
        const ed = setFlagDiffs(group, FLAG_EMPEROR, turnStamp(state));
        log(env, player, `FOR THE EMPEROR!: ${label} has +1 OC until the end of the turn`);
        const wid = gstr(ctx?.window_id ?? '');
        // Offer the Command-phase window again: another stratagem may still be used.
        if (wid === W_COMMAND || wid === W_COMMAND_OPPONENT) return { diffs: ed, followup: { type: 'ork11e_reoffer', player, window_id: wid, ctx: { phase: 'command' } } };
        return ed;
      }
    }
    env.ctx.logger.error(`SMCodexBAction: apply() called for unimplemented ${csv}`);
    return [];
  },

  /** :227 (Godot: in place). */
  clear(env, strat, unitId) {
    const csv = gstr(strat?.csv_id ?? '');
    const group = attachedGroupIds(env.state, unitId);
    const diffs = inPlaceDiffs(env.state, (work) => {
      switch (csv) {
        case CSV_UPSTOPPABLE:
          for (const gid of group) {
            const f = dictOr(work.units?.[gid]).flags;
            if (!isDict(f)) continue;
            if (Object.hasOwn(f, FLAG_UPSTOPPABLE) && !gbool(f[FLAG_UPSTOPPABLE_HAD] ?? false)) delete f[FLAG_MOBILE];
            delete f[FLAG_UPSTOPPABLE];
            delete f[FLAG_UPSTOPPABLE_HAD];
          }
          break;
        case CSV_EMPEROR:
          eraseFlagsInPlace(work, group, [FLAG_EMPEROR]);
          break;
        case CSV_DOMINATION:
          // The phase-scoped expiry fires at the end of the Shooting phase; the suppression itself
          // lasts until the start of your next turn (suppressed_active is self-expiring) — only the marker goes.
          eraseFlagsInPlace(work, group, [FLAG_DOMINATION_TARGET]);
          break;
        case CSV_STAND:
          // The secured objective itself persists (14.03) — only the marker goes.
          eraseFlagsInPlace(work, group, [FLAG_STAND]);
          break;
      }
    });
    const g = `[${group.map((x) => `"${x}"`).join(', ')}]`;
    if (csv === CSV_UPSTOPPABLE) logInfo(env, `SMCodexBAction: UPSTOPPABLE ADVANCE (MOBILE) expired on ${g}`);
    else if (csv === CSV_EMPEROR) logInfo(env, `SMCodexBAction: FOR THE EMPEROR! (+1 OC) expired on ${g}`);
    return diffs;
  },

  /** :262 */
  variantCpCost() {
    return -1;
  },

  /** :266 */
  variantLabel() {
    return '';
  },

  /** :270 */
  allowsBattleShockedTarget() {
    return false;
  },

  /** :274 */
  aiScore(env, strat, player, targetUnitId, _windowId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const uid = headId(state, targetUnitId);
    if (uid === '') return 0.0;
    switch (csv) {
      case CSV_GUNSHIP:
        // Redeploy a unit that is doing nothing: no enemy near, no objective held.
        if (battleRound(state) >= 5) return 0.0;
        if (nearestEnemyInches(state, groupUnion(state, uid)) <= 12.0 || groupInRangeOfAnyObjective(state, uid)) return 0.0;
        return 2.1;
      case CSV_IMPACT: {
        // Expected mortal wounds: engaged models x 2/3.
        let best = 0;
        for (const eid of engagedEnemyHeads(state, uid)) best = Math.max(best, modelsEngagedWith(state, uid, eid).length);
        return best >= 2 ? 1.2 + 0.4 * best : 0.0;
      }
      case CSV_PUSH: {
        const gap = objectiveGapInches(state, uid);
        return gap > 0.0 && gap <= PUSH_INCHES ? 2.2 : 0.0;
      }
      case CSV_HAIL: {
        const n = weaponsInRange(env, uid, headId(state, gstr(ctx?.attacker_unit_id ?? ''))).length;
        return n === 0 ? 0.0 : 3.0 + Math.min(1.0, 0.25 * n);
      }
      case CSV_SUPPRESSION: {
        const e = pickHit(state, player, ctx);
        return e !== '' && !isBattleShocked(unit(state, e)) && !shockImmune(env, state, e) ? 2.1 : 0.0;
      }
      case CSV_STAND:
        return controlledObjectives(state, uid, player).length > 0 ? 2.3 : 0.0;
      case CSV_DOMINATION: {
        const d = pickHit(state, player, ctx);
        if (d === '' || isBattleShocked(unit(state, d))) return 0.0;
        // -1 to hit on a unit that will attack before the start of your next turn.
        return groupPoints(state, d) >= 80 ? 2.1 : 0.0;
      }
      case CSV_MASTERFUL: {
        const g = objectiveGapInches(state, uid);
        return g > 0.0 && g <= (doctrine(state, uid, 'tactical') ? 6.0 : 2.0) ? 2.2 : 0.0;
      }
      case CSV_ADAMANTINE:
        for (const eid of engagedEnemyHeads(state, uid)) if (!isBattleShocked(unit(state, eid)) && !shockImmune(env, state, eid)) return 2.2;
        return 0.0;
      case CSV_UPSTOPPABLE: {
        const targets = ctx?.target_unit_ids;
        const dest = Array.isArray(targets) && targets.length > 0 ? gstr(targets[0]) : '';
        return mobileHelps(state, uid, dest) ? 2.2 : 0.0;
      }
      case CSV_EMPEROR:
        // +1 OC matters on a contested objective (enemy within 6" of the unit).
        if (!groupInRangeOfAnyObjective(state, uid)) return 0.0;
        return nearestEnemyInches(state, groupUnion(state, uid)) <= 9.0 ? 2.1 : 0.0;
    }
    return 0.0;
  },
};
