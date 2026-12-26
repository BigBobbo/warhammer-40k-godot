// The Ork code inside ShootingPhase.gd (checklist 3.2 "Ork code in phases":
// Shooting ~0.5k), for the Shooting phase port (2.13) to call at its Godot
// sites. ShootingPhase's `_ork11e_*` names cover two kinds of code:
//
//   * the GENERIC 11e post-shot / follow-up window plumbing every codex uses
//     (queueing shooters, opening unit_has_shot / enemy_has_shot through the
//     BasePhase window queue, the human reactive-move state machine and its
//     ORK11E_REACTIVE_MOVE_* actions, event attribution of a forced shot):
//     that is phase flow and stays in the phase port, which keeps Godot's
//     phase_state.shooting field names (_ork11e_post_shot_queue, _ork11e_followup, …);
//   * the rule computations, here, as pure functions over the state and the
//     phase's own fields:
//       _ORK11E_NOT_SHOOTING_ACTIONS, _ork11e_unit_wounds    ShootingPhase.gd:5319-5336
//       _ork11e_begin_shot_tracking (as phase diffs)          :5338-5348
//       _ork11e_note_hits                                     :5350-5352
//       _ork11e_post_shot_ctx                                 :5357-5397
//       _ork11e_queue_post_shot (which shooters to queue)     :5399-5409
//       the post-shot step per shooter (hooks on_unit_has_shot, after_unit_shot,
//         the on_unit_has_attacked/on_unit_has_shot ends, the two window entries)  :5440-5466
//       _ork11e_surge_needed_inches, the AI reactive move     :5511-5572
//       GUN-CRAZY SHOW-OFFS weapon choice (_ork11e_weapon_base_name … _ork11e_forced_shoot_assignments)  :5686-5780
//   The Ork-specific CONFIRM_TARGETS step (Unpredictable Genius / Hop Splat,
//   :1660-1680) is two codex hooks (ug_on_targets_confirmed, hop_splat_window_entry /
//   hop_splat_after_window) the phase calls in that order.

import { gameLog } from '../../../core/game-log.ts';
import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { DiceRng } from '../../../rules/dice.ts';
import { currentPositions, modelToUnitInches, positionDiffs, solveReactiveMove, surgeTarget, splitKey } from '../../../rules/reactive-move.ts';
import type { Positions, ReactiveOpts } from '../../../rules/reactive-move.ts';
import type { MoveEnv } from '../../../rules/movetypes/common.ts';
import { getWeaponProfile } from '../../../weapons/catalog.ts';
import { isPistolWeapon, isMonsterOrVehicle } from '../../../weapons/keywords.ts';
import { fromWeapon, hasAbility as registryHas } from '../../../weapons/ability-registry.ts';
import { gbool, gint, gstr, unitDistanceInches, units } from '../../common.ts';
import { applyMortalWounds } from '../../../damage/mortal-wounds.ts';
import { applyDamageToUnitPool } from '../../../damage/damage.ts';
import { distIn } from '../../../rules/movetypes/common.ts';
import type { Dict } from '../../common.ts';
import { godotDefect } from '../../../engine/defects.ts';

/** ShootingPhase._ORK11E_NOT_SHOOTING_ACTIONS: actions that add the unit to units_that_shot without it having shot. */
export const NOT_SHOOTING_ACTIONS: readonly string[] = Object.freeze([
  'SKIP_UNIT',
  'PERFORM_SECONDARY_ACTION',
  'START_ACTION',
  'BURN_OBJECTIVE',
  'PERFORM_RITUAL_ACTION',
  'PERFORM_TERRAFORM_ACTION',
  'USE_THROAT_SLITTAS',
  'USE_GRENADE_STRATAGEM',
  'END_SHOOTING',
]);

const SHOOTING = 'phase_state.shooting';
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const aliveCount = (u: Dict): number => (u.models ?? []).filter((m: Dict) => gbool(dictOr(m).alive ?? true)).length;

/** ShootingPhase._ork11e_unit_wounds: wounds left over the alive models. */
export function unitWounds(u: Dict): number {
  let total = 0;
  for (const m of u.models ?? []) if (gbool(dictOr(m).alive ?? true)) total += gint(m.current_wounds ?? m.wounds ?? 1, 1);
  return total;
}

/**
 * ShootingPhase._ork11e_begin_shot_tracking(shooter_id) as phase_state.shooting
 * writes: the dice-log start index, cleared hits, every enemy unit's wounds
 * left (_ork11e_pre_shot_wounds) and alive models (_sm11e_pre_shot_alive).
 */
export function beginShotTrackingDiffs(state: Dict, shooterId: string, diceLogSize: number): Change[] {
  const all = units(state);
  const owner = gint(dictOr(all[shooterId]).owner ?? dictOr(state.meta).active_player, 0);
  const wounds: Dict = {};
  const alive: Dict = {};
  for (const uid of Object.keys(all)) {
    if (gint(all[uid].owner, 0) === owner) continue;
    wounds[uid] = unitWounds(all[uid]);
    alive[uid] = aliveCount(all[uid]);
  }
  return [
    { op: 'set', path: `${SHOOTING}._ork11e_shot_dice_start`, value: diceLogSize } as Change,
    { op: 'set', path: `${SHOOTING}._ork11e_shot_hits`, value: {} } as Change,
    { op: 'set', path: `${SHOOTING}._ork11e_pre_shot_wounds`, value: wounds } as Change,
    { op: 'set', path: `${SHOOTING}._sm11e_pre_shot_alive`, value: alive } as Change,
  ];
}

/** ShootingPhase._ork11e_note_hits(target_unit_id, hits) as a phase_state write ([] when nothing to note). */
export function noteHitsDiffs(shotHits: Dict, targetUnitId: string, hits: number): Change[] {
  if (targetUnitId === '' || hits <= 0) return [];
  return [{ op: 'set', path: `${SHOOTING}._ork11e_shot_hits.${targetUnitId}`, value: gint(shotHits[targetUnitId] ?? 0, 0) + hits } as Change];
}

export interface ShotTracking {
  _ork11e_shot_dice_start: number;
  _ork11e_shot_hits: Dict;
  _ork11e_pre_shot_wounds: Dict;
  _sm11e_pre_shot_alive: Dict;
}

/**
 * ShootingPhase._ork11e_post_shot_ctx(shooter_id): hit / wounded / targeted
 * units, hits per weapon, units that lost a model. Key order follows Godot's
 * Dictionary insertion order.
 */
export function postShotCtx(state: Dict, diceLog: readonly unknown[], tr: ShotTracking): Dict {
  const all = units(state);
  const start = Math.min(tr._ork11e_shot_dice_start, diceLog.length);
  const hit = new Map<string, true>();
  for (let i = start; i < diceLog.length; i++) {
    const db = diceLog[i];
    if (!isDict(db)) continue;
    const c = gstr(db.context ?? '');
    if ((c === 'to_hit' || c === 'hit_roll' || c === 'auto_hit') && gint(db.successes ?? 0, 0) > 0) {
      const tid = gstr(db.target_unit_id ?? '');
      if (tid !== '') hit.set(tid, true);
    }
  }
  for (const tid of Object.keys(dictOr(tr._ork11e_shot_hits))) hit.set(tid, true);
  const wounded: string[] = [];
  for (const uid of Object.keys(dictOr(tr._ork11e_pre_shot_wounds))) {
    const u = dictOr(all[uid]);
    if (Object.keys(u).length > 0 && unitWounds(u) < gint(tr._ork11e_pre_shot_wounds[uid], 0)) wounded.push(uid);
  }
  const targeted = new Map(hit);
  const hitByWeapon: Dict = {};
  for (let j = start; j < diceLog.length; j++) {
    const tb = diceLog[j];
    if (!isDict(tb) || gstr(tb.target_unit_id ?? '') === '') continue;
    targeted.set(gstr(tb.target_unit_id), true);
    if (gstr(tb.weapon_id ?? '') !== '' && gint(tb.successes ?? 0, 0) > 0) {
      const hw: string[] = hitByWeapon[gstr(tb.weapon_id)] ?? [];
      if (!hw.includes(gstr(tb.target_unit_id))) hw.push(gstr(tb.target_unit_id));
      hitByWeapon[gstr(tb.weapon_id)] = hw;
    }
  }
  const destroyed: string[] = [];
  for (const duid of Object.keys(dictOr(tr._sm11e_pre_shot_alive))) {
    const du = dictOr(all[duid]);
    if (Object.keys(du).length > 0 && aliveCount(du) < gint(tr._sm11e_pre_shot_alive[duid], 0)) destroyed.push(duid);
  }
  return {
    hit_unit_ids: [...hit.keys()],
    wounded_unit_ids: wounded,
    targeted_unit_ids: [...targeted.keys()],
    hit_by_weapon: hitByWeapon,
    models_destroyed_unit_ids: destroyed,
    destroyed_unit_ids: destroyed,
  };
}

/**
 * ShootingPhase._ork11e_queue_post_shot(a_type, shot_before, result): the
 * shooters (units_that_shot[shot_before..], the active player's, not queued
 * yet) to append to _ork11e_post_shot_queue.
 */
export function shootersToQueue(state: Dict, actionType: string, shotBefore: number, result: Dict, unitsThatShot: readonly unknown[], queue: readonly unknown[]): string[] {
  if (NOT_SHOOTING_ACTIONS.includes(actionType) || gbool(result.throat_slittas ?? false)) return [];
  if (unitsThatShot.length <= shotBefore) return [];
  const active = gint(dictOr(state.meta).active_player, 1);
  const out: string[] = [];
  for (let i = shotBefore; i < unitsThatShot.length; i++) {
    const sid = gstr(unitsThatShot[i]);
    if (gint(dictOr(units(state)[sid]).owner, 0) === active && !queue.includes(sid) && !out.includes(sid)) out.push(sid);
  }
  return out;
}

/**
 * The codex part of one queued shooter's post-shot step
 * (_ork11e_run_post_shot_windows :5440-5466), in Godot's order. Godot merges
 * some writes into the action result (applied after the windows) and makes
 * others in place (seen by the windows' offers):
 *   merged   OrkDetachments11e.on_unit_has_shot (Try Dat Button! / Unpredictable Genius ends)
 *   applyNow CustodesCodex11e / SWCodex11e / SMCodex11e.on_unit_has_attacked, SMAbilitiesB.on_unit_has_shot
 *   merged   OrkAbilities11e.after_unit_shot (Rokkit Barrage, Squig Barrage, Bust 'Em, Madcap Artillery)
 * `shot` is postShotCtx, computed before any of these (Godot: :5447, after
 * on_unit_has_shot's diffs were merged, not applied). The phase applies
 * `applyNow` at once, appends `merged` to the result, then opens `entries`.
 */
export function postShotStep(env: HookEnv, shooterId: string, shot: Dict): { merged: Change[]; applyNow: Change[]; entries: Dict[]; smShotEnds: Change[] } {
  const { ctx, state } = env;
  const merged: Change[] = [];
  const applyNow: Change[] = [];
  merged.push(...(ctx.codex.concatOf('on_unit_has_shot', ['OrkDetachments11e'], env, shooterId) as Change[]));
  applyNow.push(...ctx.codex.each('on_unit_has_attacked', env, shooterId));
  // smShotEnds: SMAbilitiesB.on_unit_has_shot (the Special-issue Optics ends), also returned on its own so the
  // fixed mode of GODOT DEFECT Z5-B2 can merge them after the window diffs (phases/shooting/phase.ts).
  const smShotEnds = ctx.codex.concatOf('on_unit_has_shot', ['SMAbilitiesB'], env, shooterId) as Change[];
  applyNow.push(...smShotEnds);
  merged.push(...(ctx.codex.concat('after_unit_shot', env, shooterId, shot.hit_unit_ids ?? []) as Change[]));
  return { merged, applyNow, entries: postShotEntries(state, shooterId, shot), smShotEnds };
}

/** The unit_has_shot (active) / enemy_has_shot (opponent) window entries for one shooter. */
export function postShotEntries(state: Dict, shooterId: string, shot: Dict): Dict[] {
  const active = gint(dictOr(state.meta).active_player, 1);
  const other = active === 1 ? 2 : 1;
  return [
    {
      player: active,
      window_id: 'unit_has_shot',
      ctx: { phase: 'shooting', unit_id: shooterId, hit_unit_ids: shot.hit_unit_ids, wounded_unit_ids: shot.wounded_unit_ids, hit_by_weapon: shot.hit_by_weapon ?? {} },
    },
    {
      player: other,
      window_id: 'enemy_has_shot',
      ctx: {
        phase: 'shooting',
        attacker_unit_id: shooterId,
        hit_unit_ids: shot.hit_unit_ids,
        wounded_unit_ids: shot.wounded_unit_ids,
        targeted_unit_ids: shot.targeted_unit_ids,
        models_destroyed_unit_ids: shot.models_destroyed_unit_ids,
        destroyed_unit_ids: shot.destroyed_unit_ids ?? [],
      },
    },
  ];
}

// --- reactive moves (GRAB IT / GOADED INTO ACTION / Vengeful Surge) -----------

/** ShootingPhase._ork11e_surge_needed_inches: inches a surging unit needs to end engaged. */
export function surgeNeededInches(state: Dict, fu: Dict, engagementRangeInches: number): number {
  let best = Infinity;
  for (const key of Object.keys(dictOr(fu.origin))) {
    const [uid, idx] = splitKey(key);
    const m = dictOr((dictOr(units(state)[uid]).models ?? [])[idx]);
    best = Math.min(best, modelToUnitInches(m, gstr(fu.surge_target ?? ''), state));
  }
  return Math.max(0.0, best - engagementRangeInches);
}

/**
 * ShootingPhase._ork11e_start_reactive_move(player, kind, followup): the
 * follow-up record, and for an AI decider the whole move (surge roll, the AI
 * re-roll of a short surge, ReactiveMove11e.solve, the position diffs). A
 * human's move returns `pending` (the phase stores it as _ork11e_followup and
 * runs the ORK11E_REACTIVE_MOVE_* actions). `rng` is RulesEngine.make_rng()
 * per roll (_ork11e_roll_d6).
 */
/** GameEventLog.add_player_entry(player, text) (its DebugLogger line as GameEventLog._add_entry writes it). */
function playerEntry(env: HookEnv, player: number, text: string): void {
  gameLog(env.ctx, player, text, () => `GameEventLog: P${player}: ${text}`);
}

export function startReactiveMove(
  env: HookEnv & { readonly moveEnv: MoveEnv },
  player: number,
  kind: string,
  followup: Dict,
  isAi: boolean,
  makeRng: () => DiceRng,
  engagementRangeInches: number,
): { pending: Dict | null; diffs: Change[]; log: string[] } {
  const state = env.state;
  const unitId = gstr(followup.unit_id ?? '');
  const name = (id: string): string => gstr(dictOr(dictOr(units(state)[id]).meta).name ?? id);
  const fu: Dict = {
    player,
    kind,
    unit_id: unitId,
    source: gstr(followup.source ?? 'Stratagem'),
    origin: currentPositions(unitId, state),
    max_inches: Number(followup.max_inches ?? 0.0),
    end_condition: gstr(followup.end_condition ?? ''),
    surge_target: '',
    roll: 0,
    reroll_allowed: gbool(followup.reroll_allowed ?? false),
    rerolled: false,
    reference: {},
  };
  const log: string[] = [];
  const opts = (): Dict => ({ end_condition: fu.end_condition, surge_target: fu.surge_target, reference: fu.reference });
  if (kind === 'surge') {
    fu.surge_target = surgeTarget(unitId, state);
    fu.roll = makeRng().rollD6(1)[0];
    fu.max_inches = fu.roll + gint(followup.roll_bonus ?? 0, 0);
    log.push(`${fu.source}: ${name(unitId)} rolls D6 = ${fu.roll} — surge move of up to ${Math.trunc(fu.max_inches)}" toward ${fu.surge_target !== '' ? name(fu.surge_target) : '(no enemy unit)'}`);
    playerEntry(env, player, log[log.length - 1]); // ShootingPhase.gd:5542
    if (fu.surge_target === '') {
      log.push(`${fu.source}: no surge target on the battlefield — no move`);
      return { pending: null, diffs: [], log };
    }
  }
  if (isAi) {
    if (kind === 'surge' && fu.reroll_allowed && fu.roll < surgeNeededInches(state, fu, engagementRangeInches)) {
      fu.roll = makeRng().rollD6(1)[0];
      fu.max_inches = fu.roll;
      fu.rerolled = true;
      log.push(`${fu.source}: ${name(unitId)} is riled up — re-rolled the D6: ${fu.roll}`);
      playerEntry(env, player, log[log.length - 1]); // ShootingPhase.gd:5554
    }
    const proposed = solveReactiveMove(env.moveEnv, kind, unitId, fu.origin as Positions, fu.max_inches, opts() as unknown as ReactiveOpts, state);
    if (Object.keys(proposed).length === 0) {
      log.push(`${fu.source}: ${name(unitId)} — no legal placement found, the unit does not move`);
      return { pending: null, diffs: [], log };
    }
    log.push(`${fu.source}: ${name(unitId)} made a ${kind === 'surge' ? 'surge' : 'normal'} move (up to ${Math.round(fu.max_inches)}")`);
    playerEntry(env, player, log[log.length - 1]); // ShootingPhase.gd:5564
    return { pending: null, diffs: positionDiffs(proposed), log };
  }
  if (kind === 'surge') fu.reference = solveReactiveMove(env.moveEnv, 'surge', unitId, fu.origin as Positions, fu.max_inches, { surge_target: fu.surge_target } as unknown as ReactiveOpts, state);
  log.push(`${fu.source}: waiting for Player ${player} to make ${name(unitId)}'s ${kind} move (up to ${Math.round(fu.max_inches)}")`);
  return { pending: fu, diffs: [], log };
}

// --- GUN-CRAZY SHOW-OFFS: the weapons of the forced normal shooting ----------

/** _ork11e_weapon_base_name: the profile name before " – " / " — " / " - ". */
export function weaponBaseName(weaponId: string, board: Dict): string {
  const wname = gstr(dictOr(getWeaponProfile(weaponId, board)).name ?? weaponId);
  for (const sep of [' – ', ' — ', ' - ']) {
    const idx = wname.indexOf(sep);
    if (idx > 0) return wname.slice(0, idx);
  }
  return wname;
}

const isValidFloat = (s: string): boolean => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);

/** _ork11e_avg_value: the mean of "D6+1", "2D3", "3" … */
export function avgValue(v: unknown): number {
  let s = gstr(v).toUpperCase().replace(/ /g, '');
  if (isValidFloat(s)) return parseFloat(s);
  let plus = 0.0;
  if (s.includes('+')) {
    const p = s.split('+');
    s = p[0];
    plus = isValidFloat(p[1]) ? parseFloat(p[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return plus;
  const n = d === 0 ? 1.0 : isValidFloat(s.slice(0, d)) ? parseFloat(s.slice(0, d)) : 1.0;
  const faces = isValidFloat(s.slice(d + 1)) ? parseFloat(s.slice(d + 1)) : 6.0;
  return (n * (faces + 1.0)) / 2.0 + plus;
}

/** _ork11e_profile_value: rough expected damage of one model's weapon against the target (profile pick only). */
export function profileValue(weaponId: string, targetId: string, board: Dict): number {
  const prof = dictOr(getWeaponProfile(weaponId, board));
  const t = parseFloat(gstr(dictOr(dictOr(dictOr(dictOr(board.units)[targetId]).meta).stats).toughness ?? 4));
  const sStr = gstr(prof.strength ?? 4);
  const s = isValidFloat(sStr) ? parseFloat(sStr) : 4.0;
  let pWound = 3.0 / 6.0;
  if (s >= 2.0 * t) pWound = 5.0 / 6.0;
  else if (s > t) pWound = 4.0 / 6.0;
  else if (s * 2.0 <= t) pWound = 1.0 / 6.0;
  else if (s < t) pWound = 2.0 / 6.0;
  const apStr = gstr(prof.ap ?? 0);
  const ap = isValidFloat(apStr) ? Math.abs(parseFloat(apStr)) : 0.0;
  return avgValue(prof.attacks_raw ?? prof.attacks ?? 1) * pWound * avgValue(prof.damage_raw ?? prof.damage ?? 1) * (1.0 + 0.15 * ap);
}

/** _ork11e_is_close_quarters_weapon: [PISTOL] or [CLOSE-QUARTERS]. */
export function isCloseQuartersWeapon(weaponId: string, board: Dict): boolean {
  if (isPistolWeapon(weaponId, board)) return true;
  const abilities = fromWeapon(dictOr(getWeaponProfile(weaponId, board)));
  return registryHas(abilities, 'close_quarters') || registryHas(abilities, 'pistol');
}

/** The phase's RulesEngine.get_eligible_targets / get_unit_weapons (injected: targeting deps and loadout context are the phase's). */
export interface ForcedShootHost {
  weaponsInRange(unitId: string, targetId: string, board: Dict): string[];
  unitWeapons(unitId: string, board: Dict): { [modelId: string]: string[] };
}

/** _ork11e_forced_shoot_assignments(unit_id, target_id, board). */
export function forcedShootAssignments(host: ForcedShootHost, unitId: string, targetId: string, board: Dict): Dict[] {
  const inRange = host.weaponsInRange(unitId, targetId, board);
  if (inRange.length === 0) return [];
  const unitWeapons = host.unitWeapons(unitId, board);
  const shooterIsMv = isMonsterOrVehicle(dictOr(dictOr(board.units)[unitId]));
  const modelsFor = new Map<string, string[]>();
  for (const modelId of Object.keys(unitWeapons)) {
    const bestCq = new Map<string, string>();
    const bestOther = new Map<string, string>();
    for (const wid of unitWeapons[modelId]) {
      if (!inRange.includes(wid)) continue;
      const base = weaponBaseName(wid, board);
      const bucket = isCloseQuartersWeapon(wid, board) ? bestCq : bestOther;
      if (!bucket.has(base) || profileValue(wid, targetId, board) > profileValue(bucket.get(base)!, targetId, board)) bucket.set(base, wid);
    }
    let chosen: string[];
    if (shooterIsMv) chosen = [...bestCq.values(), ...bestOther.values()];
    else {
      let cq = 0.0;
      for (const w of bestCq.values()) cq += profileValue(w, targetId, board);
      let other = 0.0;
      for (const w of bestOther.values()) other += profileValue(w, targetId, board);
      chosen = other >= cq && bestOther.size > 0 ? [...bestOther.values()] : [...bestCq.values()];
    }
    for (const c of chosen) {
      if (!modelsFor.has(c)) modelsFor.set(c, []);
      modelsFor.get(c)!.push(modelId);
    }
  }
  return [...modelsFor].map(([wid, ids]) => ({ weapon_id: wid, target_unit_id: targetId, model_ids: ids }));
}

// --- BIG BOOMS (Stompa supa-kannon; UnitAbilityManager.gd:3746-3851, ShootingPhase.gd:1553-1575, 6747-6759) ---

/** RNG.randi_range as the Big Booms code draws it (RulesEngine.RNGService / GodotRng). */
export interface RangeRng {
  randiRange(from: number, to: number): number;
}

/**
 * UnitAbilityManager.roll_big_booms_concussive_wave(actor, target, rng):
 * [{unit_id, roll, struck}] for the target and every other unit with an
 * alive model within 3" of it (actor excluded), on a 5+ struck.
 *
 * GODOT DEFECT Z1-P1 (copied): the ability check reads the unit's TOP-LEVEL
 * `abilities` (actor.get("abilities")), but abilities live in meta.abilities,
 * so for every army file the check fails and no wave is ever rolled (no draw).
 */
export function rollBigBoomsConcussiveWave(state: Dict, actorId: string, targetId: string, rng: RangeRng, faithful = true): Dict[] {
  const all = units(state);
  const actor = dictOr(all[actorId]);
  if (Object.keys(actor).length === 0) return [];
  let hasAbility = false;
  // Fixed (`faithful` false, GODOT DEFECT Z1-P1): the ability is read where army units keep it, meta.abilities
  // (the top-level list too).
  const abilityLists = faithful ? [actor.abilities] : [dictOr(actor.meta).abilities, actor.abilities];
  for (const list of abilityLists) {
    for (const ab of (list ?? []) as unknown[]) {
      const n = isDict(ab) ? gstr(ab.name ?? '') : typeof ab === 'string' ? ab : '';
      if (n === 'Big Booms') {
        hasAbility = true;
        break;
      }
    }
  }
  if (!hasAbility) return [];
  const wname = (w: unknown): string => (isDict(w) ? gstr(w.name ?? '') : typeof w === 'string' ? w : '');
  let supa = ((dictOr(actor.meta).weapons ?? []) as unknown[]).some((w) => wname(w).toLowerCase().includes('supa-kannon'));
  if (!supa) for (const m of (actor.models ?? []) as Dict[]) if (((m.weapons ?? []) as unknown[]).some((w) => wname(w).toLowerCase().includes('supa-kannon'))) supa = true;
  if (!supa) return [];
  const target = dictOr(all[targetId]);
  if (Object.keys(target).length === 0) return [];
  const candidates: string[] = [targetId];
  for (const uid of Object.keys(all)) {
    // Godot leaves out the Kannonwagon itself; the rule rolls for "every other unit within 3\" of that unit" (fixed).
    if (uid === targetId || (faithful && uid === actorId)) continue;
    const u = dictOr(all[uid]);
    if (!aliveCount(u)) continue;
    if (unitDistanceInches(target, u) <= 3.0) candidates.push(uid);
  }
  return candidates.map((uid) => {
    const roll = rng.randiRange(1, 6);
    return { unit_id: uid, roll, struck: roll >= 5 };
  });
}

/**
 * The supa-kannon target-assignment step (ShootingPhase.gd:1553-1575): a
 * supa-kannon weapon assigned by the active shooter makes the action's RNG
 * (RulesEngine.rng_for_action: it ticks the test-seed counter even though the
 * wave is never rolled, Z1-P1) and rolls the wave. `pending` is the entry for
 * _big_booms_pending (null: nothing struck / not a supa-kannon).
 */
export function bigBoomsOnAssignment(env: HookEnv, action: Dict, activeShooterId: string, weaponId: string, targetId: string): { pending: Dict | null; log: string[] } {
  if (!weaponId.toLowerCase().includes('supa-kannon') || activeShooterId === '') return { pending: null, log: [] };
  const rng = env.ctx.seeds.forAction(action as never);
  // GODOT DEFECT Z1-P1: copied by default; godotDefect false = the wave the Big Booms rule describes
  const rolls = rollBigBoomsConcussiveWave(env.state, activeShooterId, targetId, rng, godotDefect(env.ctx, 'Z1-P1'));
  if (rolls.length === 0) return { pending: null, log: [] };
  const struck = rolls.filter((r) => r.struck).map((r) => gstr(r.unit_id));
  if (struck.length === 0) return { pending: null, log: [`Big Booms concussive wave: no units struck (rolls=${JSON.stringify(rolls)})`] };
  return { pending: { target_unit_id: targetId, struck_unit_ids: struck, rolls }, log: [`Big Booms concussive wave: ${struck.length} unit(s) struck (rolls=${JSON.stringify(rolls)})`] };
}

/**
 * The end of the shooter's activation (ShootingPhase.gd:6747-6759): with
 * entries pending, one action RNG (rng_for_action), then per struck unit a
 * D3 (randi_range(1, 3)) and RulesEngine.apply_mortal_wounds on a snapshot of
 * the state. Returns the diffs (the phase appends them to the action's) and
 * clears nothing itself (the phase empties _big_booms_pending).
 */
export function bigBoomsMortalWounds(env: HookEnv, action: Dict, pending: readonly Dict[]): { diffs: Change[]; log: string[] } {
  const out = { diffs: [] as Change[], log: [] as string[] };
  if (pending.length === 0) return out;
  const board = JSON.parse(JSON.stringify(env.state)) as Dict;
  const rng = env.ctx.seeds.forAction(action as never);
  for (const entry of pending) {
    for (const struck of (entry.struck_unit_ids ?? []) as unknown[]) {
      const d3 = rng.randiRange(1, 3);
      const r = applyMortalWounds(env, gstr(struck), d3, board, rng);
      out.diffs.push(...(r.diffs as Change[]));
      out.log.push(`Big Booms: ${gstr(struck)} suffers ${d3} mortal wound(s)`);
    }
  }
  return out;
}

// ── P1-12 Throat Slittas (ShootingPhase.gd:6906-7030) ───────────────────

/** UnitAbilityManager.has_throat_slittas_ability: meta.abilities names "Throat Slittas". */
export function hasThroatSlittas(state: Dict, unitId: string): boolean {
  const u = dictOr(units(state)[unitId]);
  for (const ab of (dictOr(u.meta).abilities ?? []) as unknown[]) {
    const n = isDict(ab) ? gstr(ab.name ?? '') : typeof ab === 'string' ? ab : '';
    if (n === 'Throat Slittas') return true;
  }
  return false;
}

/**
 * _count_models_within_range (ShootingPhase.gd:6940): our alive models within
 * `rangeInches` (Measurement.model_to_model_distance_inches, edge to edge) of
 * any alive model of the enemy unit.
 */
export function countModelsWithinRange(ourModels: readonly Dict[], enemy: Dict, rangeInches: number): number {
  let count = 0;
  for (const ours of ourModels) {
    if (!gbool(ours.alive ?? true)) continue;
    for (const theirs of (enemy.models ?? []) as Dict[]) {
      if (!gbool(theirs.alive ?? true)) continue;
      if (distIn(ours, theirs) <= rangeInches) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

/** _get_throat_slittas_targets (ShootingPhase.gd:6906): every enemy unit with a model alive within 9". */
export function throatSlittasTargets(state: Dict, unitId: string): Dict[] {
  const all = units(state);
  const unit = dictOr(all[unitId]);
  if (Object.keys(unit).length === 0) return [];
  const owner = gint(unit.owner ?? 0);
  const ourModels = (unit.models ?? []) as Dict[];
  const out: Dict[] = [];
  for (const otherId of Object.keys(all)) {
    const other = dictOr(all[otherId]);
    if (gint(other.owner ?? 0) === owner) continue;
    if (!((other.models ?? []) as Dict[]).some((m) => gbool(m.alive ?? true))) continue;
    const n = countModelsWithinRange(ourModels, other, 9.0);
    if (n > 0) out.push({ target_unit_id: otherId, target_name: dictOr(other.meta).name ?? otherId, models_in_range: n });
  }
  return out;
}

/**
 * _resolve_throat_slittas (ShootingPhase.gd:6967): per target within 9", one
 * D6 per model in range from the phase's persistent _rng (5+: a mortal
 * wound), applied with RulesEngine.apply_damage_to_unit_pool against the live
 * state (each target independently, as Godot's game_state_snapshot is not
 * updated between targets).
 */
export function resolveThroatSlittas(state: Dict, unitId: string, rng: RangeRng): { diffs: Change[]; total_mortal_wounds: number; total_casualties: number; per_target: Dict[]; unit_name: unknown; log: string[] } {
  const unit = dictOr(units(state)[unitId]);
  const unitName = dictOr(unit.meta).name ?? unitId;
  const diffs: Change[] = [];
  const perTarget: Dict[] = [];
  const log: string[] = [];
  let totalMw = 0;
  let totalCas = 0;
  for (const t of throatSlittasTargets(state, unitId)) {
    const tid = gstr(t.target_unit_id);
    const rolls: number[] = [];
    let mw = 0;
    for (let i = 0; i < gint(t.models_in_range); i++) {
      const roll = rng.randiRange(1, 6);
      rolls.push(roll);
      if (roll >= 5) mw += 1;
    }
    log.push(`Throat Slittas target ${gstr(t.target_name)}: ${gint(t.models_in_range)} models in range, rolls ${JSON.stringify(rolls)} -> ${mw} mortal wound(s)`);
    const tr: Dict = { target_unit_id: tid, target_name: t.target_name, models_in_range: t.models_in_range, rolls, mortal_wounds: mw, casualties: 0 };
    if (mw > 0) {
      const models = JSON.parse(JSON.stringify(dictOr(units(state)[tid]).models ?? [])) as Dict[];
      const dr = applyDamageToUnitPool(tid, mw, models, state);
      diffs.push(...(dr.diffs as Change[]));
      tr.casualties = dr.casualties;
      totalCas += dr.casualties;
    }
    totalMw += mw;
    perTarget.push(tr);
  }
  log.push(`Throat Slittas (${gstr(unitName)}): ${totalMw} mortal wound(s), ${totalCas} casualt${totalCas === 1 ? 'y' : 'ies'}`);
  return { diffs, total_mortal_wounds: totalMw, total_casualties: totalCas, per_target: perTarget, unit_name: unitName, log };
}
