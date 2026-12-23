// SMCodexACommand.gd (scripts/codex/space_marines, 609 lines): Codex: Space
// Marines (11e) generic detachment stratagems used in YOUR Command phase or at
// the END OF YOUR Movement phase (WP-M3a). Dispatcher: codex.ts (SMCodex11e).
//
//   ADAPTIVE STRATEGY    (Gladius) command_phase_main: one combat doctrine (variant)
//                        for the unit until the start of your next Command phase
//                        (the SWCommon per-unit doctrine keys + marker).
//   MIGHT OF THE MACHINE SPIRIT (Ironstorm) command_phase_main: the VEHICLE ignores
//                        harmful modifiers to its M, BS, hit and wound rolls.
//   STORM AND SECURE     (Gauntlet) movement_phase_end: a TRANSPORT with an embarked
//                        ADEPTUS ASTARTES BATTLELINE unit secures an objective (14.03).
//   MORTIS SNARES        (Phobos Shadow Force) movement_phase_end: snare an objective;
//                        the first enemy unit that ENDS a move within range rolls a
//                        D6 (2+: D6 mortal wounds). factions[p].sm11e_snared_objectives.
//
// Godot's statics _snare_settled / _snare_action_type live in
// state.phase_state.codex (ledgers.ts, written by diffs); `_snare_state`
// (is_same on the live GameState: a loaded save starts a fresh baseline) is
// dropped — the baseline belongs to the state it is stored in. Godot's
// in-place writes (clear, MissionManager.secure_objective, the snare's
// mortal wounds) are returned as diffs. GameEventLog lines are core gameLog.

import { snapshotSharingStatic } from '../../core/shared-snapshot.ts';
import type { Change } from '../../core/diff.ts';
import { applyStateChanges } from '../../core/index.ts';
import { createAttackEnv } from '../../attack/env.ts';
import { terrainDeps } from '../../attack/ranged.ts';
import { applyMortalWoundsToUnit } from '../../damage/mortal-wounds.ts';
import { getLevelOfControl } from '../../missions/oc.ts';
import { isObjectiveSecured, secureObjective } from '../../missions/secured.ts';
import { missionState } from '../../missions/state.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import * as ML from '../../rules/modifier-ledger.ts';
import { codexLedgers, snareBaselineDiffs } from '../ledgers.ts';
import type { HookEnv } from '../hooks.ts';
import { activePlayer, attachedGroupIds, codexRollDice, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, headId, isAlive, isBattleShocked, setFlagDiffs, unit, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  DOCTRINE_LABELS,
  doctrineActiveId,
  enemyHeads,
  friendlyHeads,
  groupDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupInObjectiveRange,
  groupUnion,
  hasCombatDoctrines,
  isEngaged,
  isOnBattlefield,
  loadoutOf,
  logInfo,
  nearestEnemyInches,
  objectiveById,
  objectiveLabel,
  objectives,
  pos,
} from '../astartes/common.ts';
import type { SmCodexGroup } from './group-api.ts';
import { gameLog } from '../../core/game-log.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_ADAPTIVE = 'adaptive-strategy-gladius-task-force';
export const CSV_MACHINE = 'might-of-the-machine-spirit-ironstorm-spearhead';
export const CSV_SECURE = 'storm-and-secure-gauntlet-task-force';
export const CSV_SNARES = 'mortis-snares-phobos-shadow-force';

const W_COMMAND = 'command_phase_main';
const W_MOVE_END = 'movement_phase_end';

export const FLAG_ADAPTIVE = 'sm11e_adaptive_strategy';
export const FLAG_DOCTRINE = 'sw11e_doctrine';
export const FLAG_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const FLAG_MACHINE = 'sm11e_machine_spirit';
export const FLAG_SECURED = 'sm11e_storm_and_secure';
export const FLAG_SNARED = 'sm11e_mortis_snares';
export const FK_SNARED = 'sm11e_snared_objectives';

const KW_AA = 'ADEPTUS ASTARTES';
const SNARE_PASS = 2;

/** RulesEngine.HitModifier.MINUS_ONE / WoundModifier.MINUS_ONE (pinned by the test). */
const HIT_MINUS_ONE = 4;
const WOUND_MINUS_ONE = 8;

/** Action types that STAGE a move (the move has not ended yet): MORTIS SNARES waits. */
export const STAGING_ACTIONS: readonly string[] = ['STAGE_MODEL_MOVE', 'SET_MODEL_DEST', 'UNDO_LAST_MODEL_MOVE', 'RESET_UNIT_MOVE', 'ORK11E_REACTIVE_MOVE_STAGE', 'ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_RESET'];
/** Repositioning without a move (a debug teleport): the baseline follows, nothing triggers. */
export const NOT_A_MOVE_ACTIONS: readonly string[] = ['DEBUG_MOVE'];

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SMCodexACommand: ${msg}`);
}

const gdArr = (a: readonly unknown[]): string => `[${a.map((x) => `"${gstr(x)}"`).join(', ')}]`;

/** Common.roll_dice(1, sides)[0]: a fresh RulesEngine.make_rng() per call. */
function rollDie(env: HookEnv, sides = 6): number {
  return codexRollDice(env.ctx.seeds.make(), 1, sides)[0];
}

// ===========================================================================
// Handler API
// ===========================================================================

/** SMCodexACommand.eligible_targets (:86). */
function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const out: Dict[] = [];
  const okWindow = csv === CSV_ADAPTIVE || csv === CSV_MACHINE ? W_COMMAND : W_MOVE_END;
  if (windowId !== okWindow) return out;
  for (const uid of friendlyHeads(s, player)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    let extra: Dict = {};
    if (csv === CSV_ADAPTIVE) {
      const variants: Dict[] = [];
      for (const d of DOCTRINES) variants.push({ id: d, label: `${groupLabel(s, uid)}: ${DOCTRINE_LABELS[d]}`, cp_cost: gint(strat?.cp_cost ?? 1, 1) });
      extra = { require_variant: true, ai_variant: aiDoctrine(env, uid), variants };
    } else if (csv === CSV_SECURE || csv === CSV_SNARES) {
      const opts: Dict[] = [];
      for (const oid of controlledObjectives(env, uid, player, csv === CSV_SECURE)) opts.push({ id: oid, label: objectiveLabel(s, oid) });
      const verb = csv === CSV_SECURE ? 'secured' : 'snared';
      extra = { secondary: { kind: 'objective', prompt: `${stratName(csv)}: select one objective ${groupLabel(s, uid)} is controlling — it becomes ${verb}`, options: opts } };
    }
    out.push(groupTargetEntry(s, uid, extra));
  }
  return out;
}

/** SMCodexACommand.validate (:114). */
function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): Check {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  if (!smCodexACommand.implemented[csv]) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
  const c = check(env, csv, player, targetUnitId, gstr(ctx?.window_id ?? ''), ctx);
  if (!c.ok) return c;
  if (csv === CSV_ADAPTIVE) {
    const v = gstr(ctx?.variant_id ?? '');
    if (v !== '' && !(DOCTRINES as readonly string[]).includes(v)) return no(`ADAPTIVE STRATEGY: unknown combat doctrine '${v}'`);
  } else if (csv === CSV_SECURE || csv === CSV_SNARES) {
    const sec = gstr(ctx?.secondary_id ?? '');
    if (sec !== '' && !controlledObjectives(env, headId(s, targetUnitId), player, csv === CSV_SECURE).includes(sec)) {
      return no(`${stratName(csv)}: ${groupLabel(s, targetUnitId)} is not controlling ${objectiveLabel(s, sec)}`);
    }
  }
  return c;
}

/** SMCodexACommand.apply (:135). */
function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] | { diffs: Change[]; followup: Dict } {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  const diffs: Change[] = [];
  switch (csv) {
    case CSV_ADAPTIVE: {
      let doctrine = gstr(ctx?.variant_id ?? '');
      if (!(DOCTRINES as readonly string[]).includes(doctrine)) {
        doctrine = aiDoctrine(env, head);
        logInfo(env, `SMCodexACommand: ADAPTIVE STRATEGY used without a doctrine choice — ${doctrine} picked`);
      }
      diffs.push(...setFlagDiffs(group, FLAG_DOCTRINE, doctrine));
      diffs.push(...setFlagDiffs(group, FLAG_DOCTRINE_EXPIRES, player));
      diffs.push(...setFlagDiffs(group, FLAG_ADAPTIVE, doctrine));
      log(env, player, `ADAPTIVE STRATEGY: the ${DOCTRINE_LABELS[doctrine] ?? doctrine} is active for ${label} until the start of Player ${player}'s next Command phase`);
      break;
    }
    case CSV_MACHINE:
      diffs.push(...setFlagDiffs(group, FLAG_MACHINE, true));
      log(env, player, `MIGHT OF THE MACHINE SPIRIT: ${label} ignores modifiers to its M, BS, hit rolls and wound rolls until the start of Player ${player}'s next Command phase`);
      break;
    case CSV_SECURE: {
      const objs = controlledObjectives(env, head, player, true);
      let objId = gstr(ctx?.secondary_id ?? '');
      if (objId === '' && objs.length > 0) objId = objs[0];
      if (objId === '' || !objs.includes(objId)) {
        env.ctx.logger.error(`SMCodexACommand: STORM AND SECURE — ${head} controls no objective ${objId}; nothing secured`);
        return [];
      }
      // 14.03: secured by the ARMY (no source unit). Godot: MissionManager.secure_objective in place.
      const sec = secureObjective(s, objId, player, '');
      log(env, player, `STORM AND SECURE: ${label} secures ${objectiveLabel(s, objId)}`);
      return [...sec, ...setFlagDiffs([head], FLAG_SECURED, objId)];
    }
    case CSV_SNARES: {
      const sobjs = controlledObjectives(env, head, player, false);
      let sobj = gstr(ctx?.secondary_id ?? '');
      if (sobj === '' && sobjs.length > 0) sobj = sobjs[0];
      if (sobj === '' || !sobjs.includes(sobj)) {
        env.ctx.logger.error(`SMCodexACommand: MORTIS SNARES — ${head} controls no objective ${sobj}; nothing snared`);
        return [];
      }
      const snared = [...snaredObjectives(s, player)];
      if (!snared.includes(sobj)) snared.push(sobj);
      diffs.push({ op: 'set', path: `factions.${player}.${FK_SNARED}`, value: snared } as Change);
      diffs.push(...setFlagDiffs([head], FLAG_SNARED, sobj));
      log(env, player, `MORTIS SNARES: ${label} snares ${objectiveLabel(s, sobj)} — the first enemy unit that ends a move within range of it rolls a D6 (2+: D6 mortal wounds)`);
      return diffs;
    }
    default:
      env.ctx.logger.error(`SMCodexACommand: apply() called for unimplemented ${csv}`);
      return [];
  }
  if (gstr(ctx?.window_id ?? '') === W_COMMAND) {
    // Offer the Command-phase window again: the other stratagem may still be used this phase.
    return { diffs, followup: { type: 'ork11e_reoffer', player, window_id: W_COMMAND, ctx: { phase: 'command' } } };
  }
  return diffs;
}

/** SMCodexACommand.clear (:197): in place in Godot; diffs here. */
function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const all = units(s);
  const group = attachedGroupIds(s, unitId);
  if (!group.includes(unitId)) group.push(unitId);
  const out: Change[] = [];
  const rm = (gid: string, k: string): void => {
    out.push({ op: 'remove', path: `units.${gid}.flags.${k}` } as Change);
  };
  for (const gid of group) {
    const f = dictOr(all[gid]).flags;
    if (!isDict(f)) continue;
    switch (csv) {
      case CSV_ADAPTIVE:
        if (Object.hasOwn(f, FLAG_ADAPTIVE)) {
          if (gstr(f[FLAG_DOCTRINE] ?? '') === gstr(f[FLAG_ADAPTIVE] ?? '')) {
            if (Object.hasOwn(f, FLAG_DOCTRINE)) rm(gid, FLAG_DOCTRINE);
            if (Object.hasOwn(f, FLAG_DOCTRINE_EXPIRES)) rm(gid, FLAG_DOCTRINE_EXPIRES);
          }
          rm(gid, FLAG_ADAPTIVE);
        }
        break;
      case CSV_MACHINE:
        if (Object.hasOwn(f, FLAG_MACHINE)) rm(gid, FLAG_MACHINE);
        break;
      case CSV_SECURE:
        // The secured objective itself persists (14.03): only the marker goes.
        if (Object.hasOwn(f, FLAG_SECURED)) rm(gid, FLAG_SECURED);
        break;
      case CSV_SNARES:
        // The snare persists until an enemy unit triggers it: only the marker goes.
        if (Object.hasOwn(f, FLAG_SNARED)) rm(gid, FLAG_SNARED);
        break;
    }
  }
  logInfo(env, `SMCodexACommand: ${gstr(strat?.name ?? csv)} expired on ${gdArr(group)}`);
  return out;
}

/** SMCodexACommand.variant_label (:233). */
function variantLabel(strat: Dict, variantId: string): string {
  if (gstr(strat?.csv_id ?? '') === CSV_ADAPTIVE) return DOCTRINE_LABELS[variantId] ?? variantId;
  return '';
}

/** SMCodexACommand.ai_score (:243). */
function aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const uid = headId(s, targetUnitId);
  if (uid === '') return 0.0;
  const near = nearestEnemyInches(s, groupUnion(s, uid));
  switch (csv) {
    case CSV_ADAPTIVE: {
      const d = aiDoctrine(env, uid);
      if (doctrineActiveId(s, uid, d)) return 0.0; // already active through the army-wide doctrine
      if (d === 'tactical') return isEngaged(s, uid) ? 2.2 : 0.0;
      if (d === 'assault') return near > 6.0 && near <= 16.0 ? 2.2 : 0.0;
      return near <= 30.0 ? 2.1 : 0.0;
    }
    case CSV_MACHINE:
      if (!groupHasRangedWeapons(env, s, uid)) return 0.0;
      if (isDamaged(s, uid)) return 2.2;
      return enemyInCoverWithin(env, uid, 30.0) ? 2.1 : 0.0;
    case CSV_SECURE:
      return controlledObjectives(env, uid, player, true).length > 0 ? 2.1 : 0.0;
    case CSV_SNARES:
      if (controlledObjectives(env, uid, player, false).length === 0) return 0.0;
      return near <= 24.0 ? 2.1 : 0.0;
  }
  return 0.0;
}

/** SMCodexACommand.ai_doctrine (:279): the GRIMNAR'S COMMAND heuristic. */
export function aiDoctrine(env: HookEnv, unitId: string): string {
  const s = env.state;
  if (isEngaged(s, unitId)) return 'tactical';
  const near = nearestEnemyInches(s, groupUnion(s, unitId));
  if (groupHasMeleeWeapons(env, s, unitId) && near > 6.0 && near <= 16.0) return 'assault';
  if (groupHasRangedWeapons(env, s, unitId)) return 'devastator';
  return 'assault';
}

// ===========================================================================
// Engine consumers — MIGHT OF THE MACHINE SPIRIT (:294-319)
// ===========================================================================

function machine(u: Dict): boolean {
  return gbool(dictOr(u?.flags)[FLAG_MACHINE] ?? false);
}

/** Hit rolls: ignore -1 to hit (the +1s are kept). */
function hitBits(_env: HookEnv, bits: number, attacker: Dict, _target: Dict, _isMelee: boolean, ledger: unknown[]): number {
  if (!machine(attacker) || (bits & HIT_MINUS_ONE) === 0) return bits;
  ML.note(ledger, 'Might of the Machine Spirit', ML.KIND_HIT, ML.IGNORED, 'hit-roll penalties ignored');
  ML.markIgnored(ledger, ML.KIND_HIT, [ML.MINUS_ONE]);
  return bits & ~HIT_MINUS_ONE;
}

/** Wound rolls: ignore -1 to wound. */
function woundBits(_env: HookEnv, bits: number, attacker: Dict, _target: Dict, _isMelee: boolean, ledger: unknown[]): number {
  if (!machine(attacker) || (bits & WOUND_MINUS_ONE) === 0) return bits;
  ML.note(ledger, 'Might of the Machine Spirit', ML.KIND_WOUND, ML.IGNORED, 'wound-roll penalties ignored');
  ML.markIgnored(ledger, ML.KIND_WOUND, [ML.MINUS_ONE]);
  return bits & ~WOUND_MINUS_ONE;
}

function ignoresBsWorsening(_env: HookEnv, attacker: Dict, isMelee: boolean): boolean {
  return !isMelee && machine(attacker);
}

function ignoresMovePenalties(_env: HookEnv, u: Dict): boolean {
  return machine(u);
}

// ===========================================================================
// MORTIS SNARES — trigger (:326-446)
// ===========================================================================

/** SMCodexACommand.snared_objectives. */
export function snaredObjectives(state: Dict, player: number): string[] {
  const fac = dictOr(state?.factions)[String(player)];
  const v = isDict(fac) ? fac[FK_SNARED] ?? [] : [];
  return Array.isArray(v) ? v.map((x) => gstr(x)) : [];
}

function anySnare(state: Dict): boolean {
  return snaredObjectives(state, 1).length > 0 || snaredObjectives(state, 2).length > 0;
}

type Pos = { x: number; y: number };

/** SMCodexACommand._positions: every alive, placed model's px position, "<unit_id>:<index>". */
function positions(state: Dict): { [key: string]: Pos } {
  const out: { [key: string]: Pos } = {};
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const models: Dict[] = dictOr(all[uid]).models ?? [];
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      out[`${uid}:${i}`] = pos(m);
    }
  }
  return out;
}

/** SMCodexACommand._moved_units: a model alive and placed now that was elsewhere (or absent) before. */
function movedUnits(before: { [key: string]: Pos }, now: { [key: string]: Pos }): string[] {
  const out: string[] = [];
  for (const key of Object.keys(now)) {
    const uid = key.slice(0, key.lastIndexOf(':'));
    if (out.includes(uid)) continue;
    const b = before[key];
    if (b === undefined || Math.hypot(now[key].x - b.x, now[key].y - b.y) > 0.5) out.push(uid);
  }
  return out;
}

/** The ledger writes that clear the baseline when it holds anything (`_snare_settled = {}`). */
function clearBaselineDiffs(state: Dict): Change[] {
  const l = codexLedgers(state);
  if (Object.keys(l.snare_settled ?? {}).length === 0 && (l.snare_action_type ?? '') === '') return [];
  return snareBaselineDiffs(state, {}, '');
}

/**
 * SMCodexACommand.snare_baseline (:372; SMCodex11e.on_action_begin): remember
 * the settled positions once per outermost action. Neutral ([]) for a game
 * with no snared objective: Godot's `_snare_action_type = action_type` is
 * only read while a snare exists, so it is not written without one.
 */
export function snareBaseline(env: HookEnv, actionType: string): Change[] {
  const s = env.state;
  if (!anySnare(s)) return clearBaselineDiffs(s);
  const l = codexLedgers(s);
  const settled = l.snare_settled ?? {};
  if (Object.keys(settled).length === 0) return snareBaselineDiffs(s, positions(s), actionType);
  if ((l.snare_action_type ?? '') === actionType) return [];
  return snareBaselineDiffs(s, settled, actionType);
}

/**
 * SMCodexACommand.snare_detect (:383; SMCodex11e.on_action_applied): every
 * snared objective an enemy unit ENDED a move within range of triggers. The
 * mortal wounds are applied before the next check reads the state (Godot
 * applied them at once), here on a working copy; returns every write
 * (baseline, wounds, snared list).
 */
export function snareDetect(env: HookEnv, phaseName: string): Change[] {
  const s = env.state;
  if (!anySnare(s)) return clearBaselineDiffs(s);
  const l = codexLedgers(s);
  const actionType = l.snare_action_type ?? '';
  const settled = l.snare_settled ?? {};
  if (STAGING_ACTIONS.includes(actionType)) return [];
  if (NOT_A_MOVE_ACTIONS.includes(actionType) || Object.keys(settled).length === 0) return snareBaselineDiffs(s, positions(s), actionType);
  const now = positions(s);
  const moved = movedUnits(settled, now);
  const out: Change[] = snareBaselineDiffs(s, now, actionType);
  if (moved.length === 0) return out;
  const work: Dict = snapshotSharingStatic(s); // history / board shared: never written here
  const wenv: HookEnv = { ctx: env.ctx, state: work };
  const applied: Change[] = [];
  const apply = (d: Change[]): void => {
    if (d.length === 0) return;
    applyStateChanges(work, d);
    applied.push(...d);
  };
  for (const p of [1, 2]) {
    const snared = [...snaredObjectives(work, p)];
    if (snared.length === 0) continue;
    const headsDone = new Set<string>();
    for (const uid of moved) {
      const head = headId(work, uid);
      if (headsDone.has(head)) continue;
      headsDone.add(head);
      const hu = unit(work, head);
      const owner = gint(hu.owner, 0);
      if (owner === p || owner === 0 || !isOnBattlefield(hu)) continue;
      for (const oid of [...snared]) {
        const obj = objectiveById(work, oid);
        if (Object.keys(obj).length === 0 || !groupInObjectiveRange(work, head, obj)) continue;
        apply(triggerSnare(wenv, p, oid, head, phaseName));
        snared.splice(snared.indexOf(oid), 1);
        break;
      }
    }
    if (snared.length !== snaredObjectives(work, p).length) apply([{ op: 'set', path: `factions.${p}.${FK_SNARED}`, value: snared } as Change]);
  }
  out.push(...applied);
  if (applied.length > 0) out.push(...snareBaselineDiffs(work, positions(work), actionType));
  return out;
}

/** SMCodexACommand._trigger_snare (:430): D6 2+ -> D6 mortal wounds (RulesEngine.apply_mortal_wounds_to_unit). */
function triggerSnare(env: HookEnv, player: number, objId: string, enemyHead: string, phaseName: string): Change[] {
  const s = env.state;
  const roll = rollDie(env, 6);
  const label = groupLabel(s, enemyHead);
  if (roll >= SNARE_PASS) {
    const mw = rollDie(env, 6);
    const res = applyMortalWoundsToUnit(env, enemyHead, mw, s, env.ctx.seeds.make());
    log(env, player, `MORTIS SNARES: ${label} ended a move within range of ${objectiveLabel(s, objId)} (${phaseName} phase) — D6 = ${roll}: it suffers D6 = ${mw} mortal wounds (${res.casualties} model(s) destroyed); the objective is no longer snared`);
    return res.diffs;
  }
  log(env, player, `MORTIS SNARES: ${label} ended a move within range of ${objectiveLabel(s, objId)} (${phaseName} phase) — D6 = ${roll}: no effect; the objective is no longer snared`);
  return [];
}

// ===========================================================================
// Checks / helpers
// ===========================================================================

/** SMCodexACommand._check (:453). */
function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, _ctx: Dict): Check {
  const s = env.state;
  const sname = stratName(csv);
  const head = headId(s, targetUnitId);
  const u = unit(s, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  if (!groupHasKeyword(s, head, KW_AA)) return no(`${sname} can only target an ADEPTUS ASTARTES unit`);
  if (activePlayer(s) !== player) return no(`${sname}: only in your own ${csv === CSV_ADAPTIVE || csv === CSV_MACHINE ? 'Command' : 'Movement'} phase`);
  switch (csv) {
    case CSV_ADAPTIVE:
      if (!hasCombatDoctrines(s, u)) return no('ADAPTIVE STRATEGY: that unit does not have the Combat Doctrines ability');
      break;
    case CSV_MACHINE:
      if (!groupHasKeyword(s, head, 'VEHICLE') || groupHasAnyKeyword(s, head, ['DEDICATED TRANSPORT', 'FLY', 'WALKER'])) {
        return no('MIGHT OF THE MACHINE SPIRIT can only target an ADEPTUS ASTARTES VEHICLE unit (excluding DEDICATED TRANSPORT/FLY/WALKER units)');
      }
      break;
    case CSV_SECURE:
      if (windowId !== '' && windowId !== W_MOVE_END) return no('STORM AND SECURE is used at the end of your Movement phase');
      if (!groupHasKeyword(s, head, 'TRANSPORT')) return no('STORM AND SECURE can only target an ADEPTUS ASTARTES TRANSPORT unit');
      if (!hasBattlelineEmbarked(s, head)) return no(`STORM AND SECURE: no ADEPTUS ASTARTES BATTLELINE unit is embarked within ${unitName(s, head)}`);
      if (controlledObjectives(env, head, player, true).length === 0) return no(`STORM AND SECURE: ${unitName(s, head)} is not controlling an objective (that is not already secured)`);
      break;
    case CSV_SNARES:
      if (windowId !== '' && windowId !== W_MOVE_END) return no('MORTIS SNARES is used at the end of your Movement phase');
      if (!groupHasAnyKeyword(s, head, ['PHOBOS', 'SCOUT SQUAD'])) return no('MORTIS SNARES can only target a PHOBOS / SCOUT SQUAD unit');
      if (isEngaged(s, head)) return no('MORTIS SNARES can only target an unengaged unit');
      if (controlledObjectives(env, head, player, false).length === 0) return no(`MORTIS SNARES: ${groupLabel(s, head)} is not controlling an objective (that is not already snared)`);
      break;
  }
  return OK;
}

/** SMCodexACommand._has_battleline_embarked (:495). */
function hasBattlelineEmbarked(s: Dict, transportId: string): boolean {
  const t = unit(s, transportId);
  const ids: string[] = [...((dictOr(t.transport_data).embarked_units ?? []) as unknown[]).map((x) => gstr(x))];
  for (const uid of Object.keys(units(s))) {
    const u = unit(s, uid);
    if (gstr(u.embarked_in ?? '') === transportId && !ids.includes(uid)) ids.push(uid);
  }
  for (const eid of ids) {
    const eu = unit(s, eid);
    if (Object.keys(eu).length > 0 && isAlive(eu) && hasKeyword(eu, KW_AA) && hasKeyword(eu, 'BATTLELINE')) return true;
  }
  return false;
}

/** MissionManager.is_objective_active: not removed and not burned. */
function isObjectiveActive(s: Dict, objId: string): boolean {
  const ms = missionState(s);
  return !ms.removed_objectives.includes(objId) && !ms.burned_objectives_arr.includes(objId);
}

/** MissionManager.is_objective_secured(oid) -> its player (0 = not secured). */
function securedBy(s: Dict, objId: string): number {
  const sec = isObjectiveSecured(s, objId);
  return sec.secured ? gint(sec.player, 0) : 0;
}

/**
 * SMCodexACommand.controlled_objectives (:516): objectives the (Attached)
 * unit is CONTROLLING right now (in range, OC > 0, not battle-shocked, its
 * player's live level of control higher than the opponent's, or secured by
 * its player). exclude_secured: STORM AND SECURE skips the ones already
 * secured by the player; MORTIS SNARES skips the ones already snared.
 */
export function controlledObjectives(env: HookEnv, unitId: string, player: number, excludeSecured: boolean): string[] {
  const s = env.state;
  const out: string[] = [];
  const head = headId(s, unitId);
  const u = unit(s, head);
  if (Object.keys(u).length === 0 || isBattleShocked(u)) return out;
  const snared = snaredObjectives(s, player);
  const features = stateTerrainPieces(s);
  for (const obj of objectives(s)) {
    const oid = gstr(dictOr(obj).id ?? '');
    if (oid === '') continue;
    if (!isObjectiveActive(s, oid)) continue;
    if (!groupInObjectiveRange(s, head, obj)) continue;
    if (!groupHasOc(s, head)) continue;
    if (excludeSecured && securedBy(s, oid) === player) continue;
    if (!excludeSecured && snared.includes(oid)) continue;
    let controls = securedBy(s, oid) === player;
    if (!controls) {
      const lvl = getLevelOfControl(obj, s, env.ctx, features);
      const mine = player === 1 ? lvl[1] : lvl[2];
      const theirs = player === 1 ? lvl[2] : lvl[1];
      controls = mine > theirs;
    }
    if (controls) out.push(oid);
  }
  return out;
}

function groupHasOc(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gint(dictOr(dictOr(unit(s, gid).meta).stats).objective_control, 0) > 0) return true;
  return false;
}

/** SMCodexACommand._is_damaged (:558): the remaining wounds are within the unit's "Damaged: 1-N" band. */
function isDamaged(s: Dict, unitId: string): boolean {
  const u = unit(s, unitId);
  for (const a of (dictOr(u.meta).abilities ?? []) as unknown[]) {
    const n = isDict(a) ? gstr(a.name ?? '') : gstr(a);
    if (!n.toLowerCase().startsWith('damaged:')) continue;
    const digits = n.toLowerCase().replace('damaged:', '').trim().split(' ')[0]; // "1-4"
    const hi = digits.includes('-') ? gint(digits.split('-').at(-1), 0) : gint(digits, 0);
    let w = 0;
    for (const m of (u.models ?? []) as Dict[]) if (gbool(m.alive ?? true)) w += gint(m.current_wounds ?? m.wounds ?? 1, 1);
    return w > 0 && w <= hi;
  }
  return false;
}

/** SMCodexACommand._enemy_in_cover_within (:574): TerrainManager.unit_has_cover_11e vs the first placed model. */
function enemyInCoverWithin(env: HookEnv, unitId: string, rangeIn: number): boolean {
  const s = env.state;
  let shooterModel: Dict = {};
  for (const m of (unit(s, unitId).models ?? []) as Dict[]) {
    if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) {
      shooterModel = m;
      break;
    }
  }
  if (Object.keys(shooterModel).length === 0) return false;
  const player = gint(unit(s, unitId).owner, 0);
  const tdeps = terrainDeps(createAttackEnv(env.ctx, s, loadoutOf(env)), s);
  for (const eid of enemyHeads(s, player)) {
    if (groupDistanceInches(s, unitId, eid) > rangeIn) continue;
    if (tdeps.unitHasCover11e(unit(s, eid), shooterModel)) return true;
  }
  return false;
}

function stratName(csv: string): string {
  switch (csv) {
    case CSV_ADAPTIVE: return 'ADAPTIVE STRATEGY';
    case CSV_MACHINE: return 'MIGHT OF THE MACHINE SPIRIT';
    case CSV_SECURE: return 'STORM AND SECURE';
    case CSV_SNARES: return 'MORTIS SNARES';
  }
  return csv;
}

/** scripts/codex/space_marines/SMCodexACommand.gd:41 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexACommand: SmCodexGroup = {
  name: "SMCodexACommand",
  ids: ["adaptive-strategy-gladius-task-force", "might-of-the-machine-spirit-ironstorm-spearhead", "storm-and-secure-gauntlet-task-force", "mortis-snares-phobos-shadow-force"],
  implemented: {"adaptive-strategy-gladius-task-force": true, "might-of-the-machine-spirit-ironstorm-spearhead": true, "storm-and-secure-gauntlet-task-force": true, "mortis-snares-phobos-shadow-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["adaptive-strategy-gladius-task-force", "might-of-the-machine-spirit-ironstorm-spearhead", "storm-and-secure-gauntlet-task-force", "mortis-snares-phobos-shadow-force"],
  aiKind: {"adaptive-strategy-gladius-task-force": "utility", "might-of-the-machine-spirit-ironstorm-spearhead": "utility", "storm-and-secure-gauntlet-task-force": "utility", "mortis-snares-phobos-shadow-force": "utility"},

  eligibleTargets,
  validate,
  apply,
  clear,
  /** SMCodexACommand.variant_cp_cost (:229). */
  variantCpCost: () => -1,
  variantLabel,
  /** SMCodexACommand.allows_battle_shocked_target (:239). */
  allowsBattleShockedTarget: () => false,
  aiScore,
  hitBits,
  woundBits,
  ignoresBsWorsening,
  ignoresMovePenalties,
};
