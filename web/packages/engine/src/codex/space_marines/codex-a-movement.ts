// SMCodexAMovement.gd (scripts/codex/space_marines, 823 lines): Codex: Space
// Marines (11e) generic detachment stratagems that MOVE units, embark /
// redeploy them or change the fight order (WP-M3a). Dispatcher: codex.ts.
//
//   RESPONSIVE TACTICS   (Gladius) enemy_ended_move: unengaged INFANTRY/MOUNTED
//                        within 8" makes a normal move of up to D6" (follow-up
//                        reactive_normal_move, D6 rolled here).
//   TRANSHUMAN REACTIONS (Phobos Shock Force) enemy_ended_move: the same for a
//                        PHOBOS unit; 6" with the tactical doctrine active.
//   WIND-SWIFT EVASION   (Stormlance) fight_phase_end: a MOUNTED unit that was
//                        eligible to fight makes a normal / fall-back move
//                        (follow-up sm11e_fight_move, run by the fight_move_*
//                        hooks below).
//   SUDDEN ONSLAUGHT     (Stormlance) unit_selected_to_move (advance): roll a 6.
//   DUTY IS NEVER DONE   (Gauntlet) fight_phase_end: embark (follow-up embark).
//   AGGRESSIVE DISEMBARKATION (Gauntlet) unit_selected_to_move (disembark).
//   TACTICAL WITHDRAWAL  (Phobos Shadow Force) fight_phase_end (opponent's):
//                        strategic reserves (follow-up strategic_reserves).
//   TACTICAL FOCUS       (Tacticus Attack Force) unit_selected_to_consolidate: D3+3".
//   TRANSHUMAN SWIFTNESS (Tacticus Attack Force) enemy_has_fought: Fights First
//                        and must be the next unit its player selects to fight.
//
// The WIND-SWIFT EVASION move in progress (Godot: FightPhase's member var
// `sm11e_fight_move`, FightPhase.gd:59) lives in
// state.phase_state.fight.sm11e_fight_move: this module writes only that
// phase_state field itself; every GameState write of the move (fell_back,
// desperate-escape wounds, the AI's positions) goes through the phase
// (SmFightMovePhase.applySyncDiffs), as Godot's apply_state_changes +
// _window_sync_diffs did. Positions in phase_state are {x, y} px.

import type { Change } from '../../core/diff.ts';
import { add, divS, dist, length, mulS, normalized, sub, vec, ZERO } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { gdFormat } from '../../compat/format.ts';
import { applyMortalWounds11e } from '../../damage/allocation.ts';
import { engineAutoPreference } from '../../damage/casualty-preference.ts';
import { getUnitFnpVs, mortalWoundsAfterFnp } from '../../damage/fnp.ts';
import { baseExtentPx, makeShape } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { modelGapToObjectiveRangePx } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { checkUnitsInEngagementRange, isTargetWithinRangeInches, isUnitEngaged, isUnitUnengaged } from '../../rules/engagement.ts';
import { groupEligibleToFight } from '../../rules/fight-sequencer.ts';
import { unitMove } from '../../rules/movement.ts';
import type { MoveEnv } from '../../rules/movetypes/common.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import { currentPositions, positionDiffs, rotatedF32, validateReactiveMove } from '../../rules/reactive-move.ts';
import type { Positions } from '../../rules/reactive-move.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { canEmbark } from '../../rules/transports.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { PX_PER_INCH, activePlayer, attachedGroupIds, battleRound, codexRollDice, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, headId, setFlagDiffs, unit, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  doctrineActiveId,
  engagedEnemyIds,
  enemyHeads,
  friendlyHeads,
  groupDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupInRangeOfAnyObjective,
  groupPoints,
  groupUnion,
  isAttachedCharacter,
  isEngaged,
  isOnBattlefield,
  logInfo,
  nearestEnemyInches,
  objectives,
  pos,
} from '../astartes/common.ts';
import type { SmCodexGroup } from './group-api.ts';
import { gameLog } from '../../core/game-log.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_RESPONSIVE = 'responsive-tactics-gladius-task-force';
export const CSV_REACTIONS = 'transhuman-reactions-phobos-shock-force';
export const CSV_WINDSWIFT = 'wind-swift-evasion-stormlance-task-force';
export const CSV_ONSLAUGHT = 'sudden-onslaught-stormlance-task-force';
export const CSV_DUTY = 'duty-is-never-done-gauntlet-task-force';
export const CSV_AGGRESSIVE = 'aggressive-disembarkation-gauntlet-task-force';
export const CSV_WITHDRAWAL = 'tactical-withdrawal-phobos-shadow-force';
export const CSV_FOCUS = 'tactical-focus-tacticus-attack-force';
export const CSV_SWIFTNESS = 'transhuman-swiftness-tacticus-attack-force';

const W_ENEMY_ENDED_MOVE = 'enemy_ended_move';
const W_FIGHT_END = 'fight_phase_end';
const W_SELECTED_TO_MOVE = 'unit_selected_to_move';
const W_CONSOLIDATE = 'unit_selected_to_consolidate';
const W_ENEMY_HAS_FOUGHT = 'enemy_has_fought';

export const FLAG_ONSLAUGHT = 'sm11e_sudden_onslaught';
export const FLAG_AGGRESSIVE = 'sm11e_aggressive_disembark';
export const FLAG_FOCUS = 'sm11e_tactical_focus';
export const FLAG_FOCUS_PREV = 'sm11e_focus_prev_max';
export const FLAG_CONSOLIDATE_MAX = 'effect_consolidate_max';
export const FLAG_SWIFTNESS = 'sm11e_transhuman_swiftness';
export const FLAG_SWIFTNESS_HAD_FF = 'sm11e_swiftness_had_ff';
export const FLAG_FIGHTS_FIRST = 'fights_first';
export const FLAG_WAS_ELIGIBLE = 'was_eligible_to_fight';

const KW_AA = 'ADEPTUS ASTARTES';
const REACT_RANGE_IN = 8.0;
const DUTY_RANGE_IN = 6.0;
const TACTICAL_REACTION_IN = 6.0;

/** The phase_state path of the move in progress (FightPhase.gd:59 `sm11e_fight_move`). */
export const FIGHT_MOVE_PATH = 'phase_state.fight.sm11e_fight_move';

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SMCodexAMovement: ${msg}`);
}

const gdArr = (a: readonly unknown[]): string => `[${a.map((x) => `"${gstr(x)}"`).join(', ')}]`;

/** The MoveEnv the movement rules read (engagement from rules/engagement.ts, as the live game). */
function moveEnv(env: HookEnv): MoveEnv {
  return {
    ctx: env.ctx,
    state: env.state,
    eng: {
      checkUnitsInEngagementRange: (u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board),
      isUnitEngaged: (id: string, board: Dict) => isUnitEngaged(id, board),
      isUnitUnengaged: (id: string, board: Dict) => isUnitUnengaged(id, board),
      isTargetWithinRangeInches: (a: Dict, t: Dict, inches: number) => isTargetWithinRangeInches(a, t, inches),
    } as MoveEnv['eng'],
  };
}

// ===========================================================================
// Handler API
// ===========================================================================

/** SMCodexAMovement.eligible_targets (:108). */
function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const out: Dict[] = [];
  for (const uid of candidates(env, csv, player, windowId, ctx)) {
    if (uid === '' || !check(env, csv, player, uid, windowId, ctx).ok) continue;
    const extra: Dict = {};
    if (csv === CSV_DUTY) {
      const transports = dutyTransports(env, player, uid);
      if (transports.length === 1) extra.label = `${groupLabel(s, uid)} → ${unitName(s, transports[0])}`;
      else {
        const options: Dict[] = transports.map((tid) => ({ id: tid, label: unitName(s, tid) }));
        extra.secondary = { kind: 'unit', prompt: `DUTY IS NEVER DONE: embark ${groupLabel(s, uid)} within which TRANSPORT?`, options };
      }
    }
    out.push(groupTargetEntry(s, uid, extra));
  }
  return out;
}

/** SMCodexAMovement.validate (:128). */
function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): Check {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  if (!smCodexAMovement.implemented[csv]) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
  const c = check(env, csv, player, targetUnitId, gstr(ctx?.window_id ?? ''), ctx);
  if (!c.ok) return c;
  if (csv === CSV_DUTY) {
    const chosen = gstr(ctx?.secondary_id ?? '');
    if (chosen !== '' && !dutyTransports(env, player, headId(s, targetUnitId)).includes(chosen)) return no(`DUTY IS NEVER DONE: ${unitName(s, targetUnitId)} cannot embark within ${unitName(s, chosen)}`);
  }
  return c;
}

/** SMCodexAMovement.apply (:144). */
function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] | { diffs: Change[]; followup: Dict } {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case CSV_RESPONSIVE:
    case CSV_REACTIONS: {
      const sname = stratName(csv);
      const fixed = csv === CSV_REACTIONS && doctrineActiveId(s, head, 'tactical');
      let roll = 0;
      let inches = TACTICAL_REACTION_IN;
      if (fixed) log(env, player, `${sname}: the tactical doctrine is active for ${label} — it can make a normal move of up to 6"`);
      else {
        roll = codexRollDice(env.ctx.seeds.make(), 1, 6)[0];
        inches = roll;
        log(env, player, `${sname}: ${label} rolls D6 = ${roll} — it can make a normal move of up to ${roll}"`);
      }
      return { diffs: [], followup: { type: 'reactive_normal_move', unit_id: head, max_inches: inches, roll, source: sname, goal: '', away_from_unit_id: gstr(ctx?.enemy_unit_id ?? '') } };
    }
    case CSV_WINDSWIFT: {
      const engaged = isEngaged(s, head);
      const kind = engaged ? 'fall_back' : 'normal';
      const mIn = unitMoveInches(env, head);
      log(env, player, `WIND-SWIFT EVASION: ${label} is ${engaged ? 'engaged' : 'unengaged'} — it can make a ${engaged ? 'fall-back' : 'normal'} move (up to ${gdFormat('%.0f', [mIn])}")`);
      return { diffs: [], followup: { type: 'sm11e_fight_move', unit_id: head, kind, max_inches: mIn, source: 'WIND-SWIFT EVASION' } };
    }
    case CSV_ONSLAUGHT:
      log(env, player, `SUDDEN ONSLAUGHT: ${label}'s advance roll is changed to a 6`);
      return setFlagDiffs(group, FLAG_ONSLAUGHT, true);
    case CSV_DUTY: {
      let transport = gstr(ctx?.secondary_id ?? '');
      if (transport === '') {
        const ts = dutyTransports(env, player, head);
        transport = ts.length > 0 ? ts[0] : '';
      }
      if (transport === '') {
        env.ctx.logger.error(`SMCodexAMovement: DUTY IS NEVER DONE — no TRANSPORT for ${head} at apply time`);
        return [];
      }
      log(env, player, `DUTY IS NEVER DONE: ${label} embarks within ${unitName(s, transport)}`);
      return { diffs: [], followup: { type: 'embark', unit_id: head, transport_id: transport, source: 'DUTY IS NEVER DONE' } };
    }
    case CSV_AGGRESSIVE:
      log(env, player, `AGGRESSIVE DISEMBARKATION: ${label}'s models can be set up within (not wholly within) the set-up distance of its TRANSPORT`);
      return setFlagDiffs(group, FLAG_AGGRESSIVE, true);
    case CSV_WITHDRAWAL:
      log(env, player, `TACTICAL WITHDRAWAL: ${label} is placed in strategic reserves`);
      return { diffs: [], followup: { type: 'strategic_reserves', unit_id: head, source: 'TACTICAL WITHDRAWAL' } };
    case CSV_FOCUS: {
      const d3 = codexRollDice(env.ctx.seeds.make(), 1, 3)[0];
      const inches = d3 + 3;
      const diffs: Change[] = [];
      for (const gid of group) {
        const prev = Number(dictOr(unit(s, gid).flags)[FLAG_CONSOLIDATE_MAX] ?? 0.0);
        diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_FOCUS_PREV}`, value: prev } as Change);
        diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_CONSOLIDATE_MAX}`, value: Math.max(prev, inches) } as Change);
      }
      diffs.push(...setFlagDiffs(group, FLAG_FOCUS, inches));
      log(env, player, `TACTICAL FOCUS: ${label} rolls D3 = ${d3} — its consolidation move can be up to ${inches}"`);
      return diffs;
    }
    case CSV_SWIFTNESS: {
      const d: Change[] = [];
      for (const gid of group) {
        const hadFf = gbool(dictOr(unit(s, gid).flags)[FLAG_FIGHTS_FIRST] ?? false);
        d.push({ op: 'set', path: `units.${gid}.flags.${FLAG_SWIFTNESS_HAD_FF}`, value: hadFf } as Change);
      }
      d.push(...setFlagDiffs(group, FLAG_FIGHTS_FIRST, true));
      d.push(...setFlagDiffs(group, FLAG_SWIFTNESS, true));
      log(env, player, `TRANSHUMAN SWIFTNESS: ${label} has Fights First and must be the next unit Player ${player} selects to fight`);
      return d;
    }
  }
  env.ctx.logger.error(`SMCodexAMovement: apply() called for unimplemented ${csv}`);
  return [];
}

/** SMCodexAMovement.clear (:215): in place in Godot; diffs here. */
function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const group = attachedGroupIds(s, unitId);
  const all = units(s);
  const out: Change[] = [];
  const rmIf = (gid: string, f: Dict, k: string): void => {
    if (Object.hasOwn(f, k)) out.push({ op: 'remove', path: `units.${gid}.flags.${k}` } as Change);
  };
  for (const gid of group) {
    const f = dictOr(all[gid]).flags;
    if (!isDict(f)) continue;
    switch (csv) {
      case CSV_ONSLAUGHT:
        rmIf(gid, f, FLAG_ONSLAUGHT);
        break;
      case CSV_AGGRESSIVE:
        rmIf(gid, f, FLAG_AGGRESSIVE);
        break;
      case CSV_FOCUS: {
        if (!Object.hasOwn(f, FLAG_FOCUS)) break;
        const prev = Number(f[FLAG_FOCUS_PREV] ?? 0.0);
        if (prev > 0.0) out.push({ op: 'set', path: `units.${gid}.flags.${FLAG_CONSOLIDATE_MAX}`, value: prev } as Change);
        else rmIf(gid, f, FLAG_CONSOLIDATE_MAX);
        rmIf(gid, f, FLAG_FOCUS);
        rmIf(gid, f, FLAG_FOCUS_PREV);
        break;
      }
      case CSV_SWIFTNESS:
        if (Object.hasOwn(f, FLAG_SWIFTNESS) && !gbool(f[FLAG_SWIFTNESS_HAD_FF] ?? false)) rmIf(gid, f, FLAG_FIGHTS_FIRST);
        rmIf(gid, f, FLAG_SWIFTNESS);
        rmIf(gid, f, FLAG_SWIFTNESS_HAD_FF);
        break;
    }
  }
  // RESPONSIVE TACTICS / TRANSHUMAN REACTIONS / WIND-SWIFT EVASION / DUTY IS
  // NEVER DONE / TACTICAL WITHDRAWAL leave no flag behind.
  logInfo(env, `SMCodexAMovement: ${gstr(strat?.name ?? csv)} expired on ${gdArr(group)}`);
  return out;
}

/** SMCodexAMovement.ai_score (:266). */
function aiScore(env: HookEnv, strat: Dict, _player: number, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const uid = headId(s, targetUnitId);
  if (uid === '') return 0.0;
  switch (csv) {
    case CSV_RESPONSIVE:
    case CSV_REACTIONS: {
      let reach = 2.0;
      if (csv === CSV_REACTIONS && doctrineActiveId(s, uid, 'tactical')) reach = TACTICAL_REACTION_IN;
      const gap = objectiveGapInches(s, uid);
      return gap > 0.0 && gap <= reach ? 2.1 : 0.0;
    }
    case CSV_WINDSWIFT: {
      if (isEngaged(s, uid)) {
        let foePts = 0;
        for (const eid of engagedEnemyIds(s, uid)) foePts += gint(dictOr(unit(s, eid).meta).points, 0);
        return foePts > groupPoints(s, uid) ? 2.1 : 0.0;
      }
      const gap = objectiveGapInches(s, uid);
      return gap > 0.0 && gap <= unitMoveInches(env, uid) - 0.5 ? 2.1 : 0.0;
    }
    case CSV_ONSLAUGHT:
      return 2.0;
    case CSV_DUTY:
      return nearestEnemyInches(s, groupUnion(s, uid)) > 9.0 && !groupInRangeOfAnyObjective(s, uid) ? 2.0 : 0.0;
    case CSV_AGGRESSIVE:
      return 0.0;
    case CSV_WITHDRAWAL:
      if (battleRound(s) >= 5) return 0.0;
      if (nearestEnemyInches(s, groupUnion(s, uid)) <= 12.0) return 0.0;
      if (groupInRangeOfAnyObjective(s, uid)) return 0.0;
      return 2.1;
    case CSV_FOCUS: {
      const gap = objectiveGapInches(s, uid);
      if (gap > 3.0 && gap <= 4.0) return 2.1;
      const near = nearestEnemyInches(s, groupUnion(s, uid));
      return near > 3.0 && near <= 4.5 && !isEngaged(s, uid) ? 2.0 : 0.0;
    }
    case CSV_SWIFTNESS:
      return isEngaged(s, uid) && groupHasMeleeWeapons(env, s, uid) ? 2.4 : 0.0;
  }
  return 0.0;
}

// ===========================================================================
// Engine consumers (SMCodex11e hooks) (:322-341)
// ===========================================================================

function advanceRollSix(env: HookEnv, unitId: string): boolean {
  return groupFlag(env.state, unitId, FLAG_ONSLAUGHT);
}

function disembarkWithin(env: HookEnv, unitId: string): boolean {
  return groupFlag(env.state, unitId, FLAG_AGGRESSIVE);
}

/** TRANSHUMAN SWIFTNESS: the unit `player` must select next, while it is still a candidate. */
function restrictFightCandidates(env: HookEnv, player: number, cands: unknown[]): unknown[] {
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !gbool(dictOr(u.flags)[FLAG_SWIFTNESS] ?? false)) continue;
    const head = headId(env.state, uid);
    if (cands.includes(head)) return [head];
  }
  return cands;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

/** SMCodexAMovement._candidates (:348). */
function candidates(env: HookEnv, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  const s = env.state;
  switch (csv) {
    case CSV_RESPONSIVE:
    case CSV_REACTIONS:
      return windowId === W_ENEMY_ENDED_MOVE ? friendlyHeads(s, player) : [];
    case CSV_WINDSWIFT:
    case CSV_DUTY:
    case CSV_WITHDRAWAL:
      return windowId === W_FIGHT_END ? friendlyHeads(s, player) : [];
    case CSV_ONSLAUGHT:
    case CSV_AGGRESSIVE:
      return windowId === W_SELECTED_TO_MOVE ? [headId(s, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_FOCUS:
      return windowId === W_CONSOLIDATE ? [headId(s, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_SWIFTNESS:
      return windowId === W_ENEMY_HAS_FOUGHT ? friendlyHeads(s, player) : [];
  }
  return [];
}

/** SMCodexAMovement._check (:363). */
function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): Check {
  const s = env.state;
  const sname = stratName(csv);
  const head = headId(s, targetUnitId);
  const u = unit(s, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  const hasCtx = (k: string): boolean => isDict(ctx) && Object.hasOwn(ctx, k);
  if (csv === CSV_AGGRESSIVE) {
    // The unit is still embarked when it is selected to disembark.
    const e = u.embarked_in;
    if (e === null || e === undefined || gstr(e) === '' || gstr(e) === '<null>') return no('AGGRESSIVE DISEMBARKATION: that unit is not embarked within a TRANSPORT');
    if (!groupHasKeyword(s, head, KW_AA)) return no('AGGRESSIVE DISEMBARKATION can only target an ADEPTUS ASTARTES unit');
    if (windowId === W_SELECTED_TO_MOVE && hasCtx('move_type') && gstr(ctx.move_type) !== 'disembark') return no('AGGRESSIVE DISEMBARKATION: only when the unit is selected to disembark');
    const sel = gstr(ctx?.unit_id ?? '');
    if (sel !== '' && headId(s, sel) !== head) return no('AGGRESSIVE DISEMBARKATION must target the unit that was selected to move');
    return OK;
  }
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  if (!groupHasKeyword(s, head, KW_AA)) return no(`${sname} can only target an ADEPTUS ASTARTES unit`);
  const myTurn = activePlayer(s) === player;
  switch (csv) {
    case CSV_RESPONSIVE:
    case CSV_REACTIONS: {
      if (myTurn) return no(`${sname}: only in your opponent's Movement phase`);
      if (csv === CSV_RESPONSIVE && !groupHasAnyKeyword(s, head, ['INFANTRY', 'MOUNTED'])) return no('RESPONSIVE TACTICS can only target an ADEPTUS ASTARTES INFANTRY/MOUNTED unit');
      if (csv === CSV_REACTIONS && !groupHasKeyword(s, head, 'PHOBOS')) return no('TRANSHUMAN REACTIONS can only target a PHOBOS unit');
      if (isEngaged(s, head)) return no(`${sname}: the unit must be unengaged`);
      const foe = headId(s, gstr(ctx?.enemy_unit_id ?? ''));
      if (foe !== '' && groupDistanceInches(s, head, foe) > REACT_RANGE_IN + 0.001) return no(`${sname}: that enemy unit did not end its move within 8" of ${groupLabel(s, head)}`);
      break;
    }
    case CSV_WINDSWIFT:
      if (!groupHasKeyword(s, head, 'MOUNTED')) return no('WIND-SWIFT EVASION can only target an ADEPTUS ASTARTES MOUNTED unit');
      if (!groupFlag(s, head, FLAG_WAS_ELIGIBLE)) return no('WIND-SWIFT EVASION: that unit was not eligible to fight this phase');
      break;
    case CSV_DUTY:
      if (isAttachedCharacter(s, targetUnitId) && targetUnitId !== head) return no("DUTY IS NEVER DONE: select the Attached unit's bodyguard");
      if (!groupHasKeyword(s, head, 'INFANTRY')) return no('DUTY IS NEVER DONE can only target an ADEPTUS ASTARTES INFANTRY unit');
      if (isEngaged(s, head)) return no('DUTY IS NEVER DONE can only target an unengaged unit');
      if (!groupFlag(s, head, FLAG_WAS_ELIGIBLE)) return no('DUTY IS NEVER DONE: that unit was not eligible to fight this phase');
      if (dutyTransports(env, player, head).length === 0) return no('DUTY IS NEVER DONE: no friendly TRANSPORT it can embark within is wholly within 6"');
      break;
    case CSV_WITHDRAWAL:
      if (myTurn) return no('TACTICAL WITHDRAWAL: only at the end of your opponent\'s Fight phase');
      if (!groupHasAnyKeyword(s, head, ['PHOBOS', 'SCOUT SQUAD'])) return no('TACTICAL WITHDRAWAL can only target a PHOBOS / SCOUT SQUAD unit');
      if (isEngaged(s, head)) return no('TACTICAL WITHDRAWAL can only target an unengaged unit');
      break;
    case CSV_ONSLAUGHT: {
      if (!myTurn) return no('SUDDEN ONSLAUGHT: only in your Movement phase');
      if (!groupHasAnyKeyword(s, head, ['MOUNTED', 'SPEEDER'])) return no('SUDDEN ONSLAUGHT can only target an ADEPTUS ASTARTES MOUNTED/SPEEDER unit');
      const sel2 = gstr(ctx?.unit_id ?? '');
      if (sel2 !== '' && headId(s, sel2) !== head) return no('SUDDEN ONSLAUGHT must target the unit that was selected to move');
      if (windowId === W_SELECTED_TO_MOVE && hasCtx('move_type') && gstr(ctx.move_type) !== 'advance') return no('SUDDEN ONSLAUGHT: only when the unit is selected to make an advance move');
      break;
    }
    case CSV_FOCUS: {
      if (!groupHasKeyword(s, head, 'TACTICUS')) return no('TACTICAL FOCUS can only target a TACTICUS unit');
      const sel3 = gstr(ctx?.unit_id ?? '');
      if (sel3 !== '' && headId(s, sel3) !== head) return no('TACTICAL FOCUS must target the unit that was selected to consolidate');
      break;
    }
    case CSV_SWIFTNESS:
      if (!groupHasKeyword(s, head, 'TACTICUS')) return no('TRANSHUMAN SWIFTNESS can only target a TACTICUS unit');
      if (!groupInRangeOfAnyObjective(s, head)) return no('TRANSHUMAN SWIFTNESS: that unit is not within range of an objective');
      if (!eligibleToFight(env, head)) return no('TRANSHUMAN SWIFTNESS: that unit is not eligible to fight');
      break;
  }
  return OK;
}

/**
 * SMCodexAMovement.duty_transports (:454): friendly TRANSPORT ids (nearest
 * first) the unit is wholly within 6" of and can embark within
 * (TransportManager.can_embark).
 */
export function dutyTransports(env: HookEnv, player: number, unitId: string): string[] {
  const s = env.state;
  const found: Array<{ id: string; d: number }> = [];
  const group = attachedGroupIds(s, unitId);
  for (const tid of Object.keys(units(s))) {
    if (group.includes(tid)) continue;
    const t = unit(s, tid);
    if (gint(t.owner, 0) !== player || !Object.hasOwn(t, 'transport_data') || !hasKeyword(t, 'TRANSPORT')) continue;
    if (!isOnBattlefield(t)) continue;
    if (!canEmbark(env, unitId, tid).valid) continue;
    if (groupFarthestInches(s, unitId, tid) <= DUTY_RANGE_IN + 0.001) found.push({ id: tid, d: groupDistanceInches(s, unitId, tid) });
  }
  found.sort((a, b) => (a.d < b.d ? -1 : b.d < a.d ? 1 : 0)); // StableSort.sort
  return found.map((e) => e.id);
}

/** SMCodexAMovement._group_farthest_inches (:478): "wholly within" — nearest-model distance + the base's full extent. */
function groupFarthestInches(s: Dict, unitId: string, otherId: string): number {
  const other = unit(s, otherId);
  let worst = 0.0;
  let any = false;
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m of (unit(s, gid).models ?? []) as Dict[]) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      any = true;
      let best = Infinity;
      for (const om of (other.models ?? []) as Dict[]) {
        if (!gbool(om.alive ?? true) || om.position === null || om.position === undefined) continue;
        best = Math.min(best, modelDistancePxState(m, om) / PX_PER_INCH);
      }
      const extentIn = (2.0 * baseExtentPx(makeShape(m as GeomModel))) / PX_PER_INCH;
      worst = Math.max(worst, best + extentIn);
    }
  }
  return any ? worst : Infinity;
}

/** SMCodexAMovement._eligible_to_fight (:505): the Fight phase's 11e sequencer (phase_state.fight.sequencer_11e). */
function eligibleToFight(env: HookEnv, unitId: string): boolean {
  const seq = dictOr(dictOr(env.state?.phase_state).fight).sequencer_11e;
  if (!isDict(seq)) return false;
  return groupEligibleToFight(moveEnv(env), seq as never, unitId, env.state);
}

/** SMCodexAMovement.unit_move_inches (:515): MovementPhase.get_unit_movement. */
export function unitMoveInches(env: HookEnv, unitId: string): number {
  return unitMove(env, unit(env.state, unitId));
}

/** SMCodexAMovement.objective_gap_inches (:529): the smallest distance any model still has to cover to be within range of an objective. */
export function objectiveGapInches(s: Dict, unitId: string): number {
  const features = stateTerrainPieces(s);
  let best = Infinity;
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m of (unit(s, gid).models ?? []) as Dict[]) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      for (const obj of objectives(s)) best = Math.min(best, modelGapToObjectiveRangePx(m, obj, features) / PX_PER_INCH);
    }
  }
  return best;
}

function stratName(csv: string): string {
  switch (csv) {
    case CSV_RESPONSIVE: return 'RESPONSIVE TACTICS';
    case CSV_REACTIONS: return 'TRANSHUMAN REACTIONS';
    case CSV_WINDSWIFT: return 'WIND-SWIFT EVASION';
    case CSV_ONSLAUGHT: return 'SUDDEN ONSLAUGHT';
    case CSV_DUTY: return 'DUTY IS NEVER DONE';
    case CSV_AGGRESSIVE: return 'AGGRESSIVE DISEMBARKATION';
    case CSV_WITHDRAWAL: return 'TACTICAL WITHDRAWAL';
    case CSV_FOCUS: return 'TACTICAL FOCUS';
    case CSV_SWIFTNESS: return 'TRANSHUMAN SWIFTNESS';
  }
  return csv;
}

function groupFlag(s: Dict, unitId: string, flag: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gbool(dictOr(unit(s, gid).flags)[flag] ?? false)) return true;
  return false;
}

// ===========================================================================
// WIND-SWIFT EVASION — the normal / fall-back move the Fight phase runs for
// the follow-up sm11e_fight_move (:574-823). The Fight phase routes the
// reactive-move panel's actions (ORK11E_REACTIVE_MOVE_STAGE / AUTO / RESET /
// CONFIRM / SKIP) here, judged by ReactiveMove11e.validate("normal", ...).
// ===========================================================================

/**
 * What the fight_move_* hooks need from the Fight phase (Godot: the
 * FightPhase node passed as `phase`). The Fight phase port (2.15) implements
 * it; every GameState write goes through applySyncDiffs and must be visible
 * in env.state at once (PhaseManager.apply_state_changes).
 */
export interface SmFightMovePhase {
  /** BasePhase.log_phase_message */
  logPhaseMessage(msg: string): void;
  /** BasePhase._is_ai_window_decider(player) */
  isAiWindowDecider(player: number): boolean;
  /** PhaseManager.apply_state_changes(d) + phase._window_sync_diffs.append_array(d) */
  applySyncDiffs(diffs: Change[]): void;
  /** Writes of the phase's own move record (phase_state.fight.sm11e_fight_move), applied at once (Godot: the member var). */
  applyPhaseState(diffs: Change[]): void;
  /** BasePhase.create_result(success, diffs, error, extra) */
  createResult(success: boolean, diffs: Change[], error?: string, extra?: Dict): Dict;
  /** BasePhase._finish_window_followup(diffs) */
  finishWindowFollowup(diffs: Change[]): Dict;
  /** emit_signal (ork11e_reactive_move_started / _updated / _ended): UI only, optional. */
  emitSignal?(name: string, payload: Dict): void;
}

/** The move in progress ({} = none): phase_state.fight.sm11e_fight_move. */
export function fightMoveRecord(s: Dict): Dict {
  return dictOr(dictOr(dictOr(s?.phase_state).fight).sm11e_fight_move);
}

const setRecord = (value: Dict): Change => ({ op: 'set', path: FIGHT_MOVE_PATH, value }) as Change;

/** Positions record {key: {x, y}} -> float32 vectors. */
function toPositions(rec: unknown): Positions {
  const out: Positions = {};
  for (const [k, p] of Object.entries(dictOr(rec))) out[k] = vec(Number(dictOr(p).x ?? 0), Number(dictOr(p).y ?? 0));
  return out;
}

function fromPositions(p: Positions): Dict {
  const out: Dict = {};
  for (const k of Object.keys(p)) out[k] = { x: p[k].x, y: p[k].y };
  return out;
}

/**
 * SMCodexAMovement.fight_move_start (:588): true when the move waits for a
 * human (the phase pauses until CONFIRM / SKIP), false when it resolved (AI,
 * or no move).
 */
export function fightMoveStart(env: HookEnv, phase: SmFightMovePhase, player: number, followup: Dict): boolean {
  let s = env.state;
  const unitId = headId(s, gstr(followup?.unit_id ?? ''));
  const kind = gstr(followup?.kind ?? 'normal');
  const source = gstr(followup?.source ?? 'WIND-SWIFT EVASION');
  const maxIn = Number(followup?.max_inches ?? 0.0);
  const u = unit(s, unitId);
  if (Object.keys(u).length === 0 || !isOnBattlefield(u) || maxIn <= 0.0) {
    phase.logPhaseMessage(`${source}: no move for ${unitId} (unit gone or 0")`);
    return false;
  }
  const pre: Change[] = [];
  if (kind === 'fall_back') {
    pre.push(...fallBackBeforeMoving(env, phase, unitId, source));
    for (const gid of attachedGroupIds(s, unitId)) pre.push({ op: 'set', path: `units.${gid}.flags.fell_back`, value: true } as Change);
  }
  if (pre.length > 0) phase.applySyncDiffs(pre);
  s = env.state;
  if (!isOnBattlefield(unit(s, unitId))) {
    phase.logPhaseMessage(`${source}: ${unitId} was destroyed by its desperate escape — no move`);
    return false;
  }
  const label = `${source} (${kind === 'fall_back' ? 'fall-back' : 'normal'} move)`;
  const origin = currentPositions(unitId, s);
  if (phase.isAiWindowDecider(player)) {
    const proposed = solveFightMove(env, unitId, origin, maxIn, kind);
    if (Object.keys(proposed).length === 0) {
      phase.logPhaseMessage(`${label}: ${groupLabel(s, unitId)} — no legal placement found, the unit does not move`);
      return false;
    }
    phase.applySyncDiffs(positionDiffs(proposed));
    log(env, player, `${label}: ${groupLabel(env.state, unitId)} made its move (up to ${gdFormat('%.0f', [maxIn])}")`);
    return false;
  }
  const fu: Dict = { player, kind: 'normal', move_kind: kind, unit_id: unitId, source: label, origin: fromPositions(origin), max_inches: maxIn, translation: { x: 0, y: 0 } };
  phase.applyPhaseState([setRecord(fu)]);
  phase.logPhaseMessage(`${label}: waiting for Player ${player} to move ${groupLabel(s, unitId)} (up to ${gdFormat('%.0f', [maxIn])}")`);
  phase.emitSignal?.('ork11e_reactive_move_started', fightMoveInfo(env, phase));
  return true;
}

/** SMCodexAMovement._fall_back_before_moving (:628): the desperate-escape hazard rolls (09.07). */
function fallBackBeforeMoving(env: HookEnv, phase: SmFightMovePhase, unitId: string, source: string): Change[] {
  const s = env.state;
  const diffs: Change[] = [];
  const tmpl = getMoveType('fall_back');
  if (tmpl === null) return diffs;
  const menv = moveEnv(env);
  const sel = tmpl.selectMode(menv, unitId, s);
  const mode = gstr(sel.mode ?? 'ordered_retreat');
  phase.logPhaseMessage(`[11e] ${source} fall-back mode for ${unitId}: ${mode}`);
  if (mode !== 'desperate_escape') return diffs;
  const mctx = tmpl.beforeMoving(menv, unitId, s, env.ctx.seeds.make(), { mode });
  const hz = dictOr(mctx.hazard);
  const rolls = Array.isArray(hz.rolls) ? hz.rolls : [];
  phase.logPhaseMessage(`[11e] ${source} desperate escape hazard rolls for ${unitId}: [${rolls.join(', ')}] (${gint(hz.failures, 0)} failure(s))`);
  if (gint(hz.failures, 0) <= 0) return diffs;
  const u = unit(s, unitId);
  let mw = gint(hz.mortal_wounds, 0);
  // RulesEngine.mortal_wounds_after_fnp(unit, mw, null, ...): a null rng becomes make_rng() only when an FNP applies.
  if (mw > 0 && getUnitFnpVs(u, false, true, env) > 0) mw = mortalWoundsAfterFnp(u, mw, env.ctx.seeds.make(), [], env, false, 'desperate_escape');
  const out = applyMortalWounds11e(u, mw, engineAutoPreference(u, { ctx: env.ctx, state: s }));
  for (const [ridx, w] of out.remaining) diffs.push({ op: 'set', path: `units.${unitId}.models.${ridx}.current_wounds`, value: w } as Change);
  for (const di of out.models_destroyed) {
    diffs.push({ op: 'set', path: `units.${unitId}.models.${di}.alive`, value: false } as Change);
    diffs.push({ op: 'set', path: `units.${unitId}.models.${di}.current_wounds`, value: 0 } as Change);
  }
  return diffs;
}

/** SMCodexAMovement.fight_move_info (:657): the move in progress for the panel ({} = none). */
export function fightMoveInfo(env: HookEnv, _phase: unknown, positions: Dict = {}): Dict {
  const s = env.state;
  const fu = fightMoveRecord(s);
  if (Object.keys(fu).length === 0) return {};
  const unitId = gstr(fu.unit_id);
  const origin = toPositions(fu.origin);
  const current: Positions = Object.keys(dictOr(positions)).length > 0 ? toPositions(positions) : currentPositions(unitId, s);
  let moved = 0.0;
  for (const key of Object.keys(origin)) if (Object.hasOwn(current, key)) moved = Math.max(moved, dist(origin[key], current[key]) / PX_PER_INCH);
  const chk = validateReactiveMove(moveEnv(env), 'normal', unitId, origin, current, Number(fu.max_inches), {}, s);
  const tr = dictOr(fu.translation);
  return {
    player: fu.player,
    kind: 'normal',
    move_kind: fu.move_kind,
    unit_id: unitId,
    unit_name: groupLabel(s, unitId),
    source: fu.source,
    max_inches: fu.max_inches,
    moved_inches: moved,
    roll: 0,
    reroll_available: false,
    surge_target: '',
    surge_target_name: '',
    end_condition: '',
    valid: chk.ok,
    violations: chk.violations,
    translation: { x: Number(tr.x ?? 0), y: Number(tr.y ?? 0) },
  };
}

const MOVE_ACTIONS = ['ORK11E_REACTIVE_MOVE_STAGE', 'ORK11E_REACTIVE_MOVE_AUTO', 'ORK11E_REACTIVE_MOVE_RESET', 'ORK11E_REACTIVE_MOVE_CONFIRM', 'ORK11E_REACTIVE_MOVE_SKIP'];

/** SMCodexAMovement.fight_move_gate (:675): FightPhase.validate_action gate; {} = not this move's business. */
export function fightMoveGate(env: HookEnv, _phase: unknown, action: Dict): Dict {
  const fu = fightMoveRecord(env.state);
  const t = gstr(action?.type ?? '');
  if (t.startsWith('ORK11E_REACTIVE_MOVE_')) {
    if (Object.keys(fu).length === 0) return { valid: false, errors: ['No move is in progress'] };
    if (isDict(action) && Object.hasOwn(action, 'player') && gint(action.player, 0) !== gint(fu.player, 0)) {
      return { valid: false, errors: [`Player ${gint(fu.player, 0)} is making this move, not Player ${gint(action.player, 0)}`] };
    }
    if (!MOVE_ACTIONS.includes(t)) return { valid: false, errors: [`Unknown action type: ${t}`] };
    return { valid: true, errors: [] };
  }
  if (Object.keys(fu).length > 0 && !t.startsWith('DEBUG_')) return { valid: false, errors: [`Waiting for Player ${gint(fu.player, 0)} to finish the ${gstr(fu.source)}`] };
  return {};
}

/** SMCodexAMovement.fight_move_action (:693): FightPhase.process_action for the ORK11E_REACTIVE_MOVE_* actions. */
export function fightMoveAction(env: HookEnv, phase: SmFightMovePhase, action: Dict): Dict {
  const s = env.state;
  const fu = fightMoveRecord(s);
  const unitId = gstr(fu.unit_id);
  const origin = toPositions(fu.origin);
  const maxIn = Number(fu.max_inches);
  const t = gstr(action?.type ?? '');
  let positions: Positions = {};
  switch (t) {
    case 'ORK11E_REACTIVE_MOVE_STAGE': {
      const payload = dictOr(action.payload);
      if (Object.hasOwn(payload, 'model_positions')) {
        positions = { ...origin };
        const mp = dictOr(payload.model_positions);
        for (const key of Object.keys(mp)) if (Object.hasOwn(positions, key)) positions[key] = vec(Number(dictOr(mp[key]).x ?? 0), Number(dictOr(mp[key]).y ?? 0));
      } else {
        const tr = dictOr(payload.translation);
        let v = vec(Number(tr.x ?? 0.0), Number(tr.y ?? 0.0));
        const maxPx = maxIn * PX_PER_INCH;
        if (length(v) > maxPx) v = mulS(normalized(v), maxPx);
        phase.applyPhaseState([{ op: 'set', path: `${FIGHT_MOVE_PATH}.translation`, value: { x: v.x, y: v.y } } as Change]);
        positions = {};
        for (const key of Object.keys(origin)) positions[key] = add(origin[key], v);
      }
      break;
    }
    case 'ORK11E_REACTIVE_MOVE_AUTO':
      positions = solveFightMove(env, unitId, origin, maxIn, gstr(fu.move_kind));
      if (Object.keys(positions).length === 0) return phase.createResult(false, [], `${gstr(fu.source)}: no legal placement found for ${groupLabel(s, unitId)} — move it by hand or choose Don't move`);
      break;
    case 'ORK11E_REACTIVE_MOVE_RESET':
      phase.applyPhaseState([{ op: 'set', path: `${FIGHT_MOVE_PATH}.translation`, value: { x: 0, y: 0 } } as Change]);
      positions = { ...origin };
      break;
    case 'ORK11E_REACTIVE_MOVE_CONFIRM': {
      const current = currentPositions(unitId, s);
      const chk = validateReactiveMove(moveEnv(env), 'normal', unitId, origin, current, maxIn, {}, s);
      if (!chk.ok) return phase.createResult(false, [], `${gstr(fu.source)}: ${chk.violations.join('; ')}`);
      return finishFightMove(env, phase, positionDiffs(current), true);
    }
    case 'ORK11E_REACTIVE_MOVE_SKIP':
      return finishFightMove(env, phase, positionDiffs(origin), false);
  }
  const diffs = positionDiffs(positions);
  const info = fightMoveInfo(env, phase, fromPositions(positions));
  phase.emitSignal?.('ork11e_reactive_move_updated', info);
  return phase.createResult(true, diffs, '', { ork11e_reactive_move: info });
}

/** SMCodexAMovement._finish_fight_move (:737). */
function finishFightMove(env: HookEnv, phase: SmFightMovePhase, diffs: Change[], moved: boolean): Dict {
  const s = env.state;
  const fu = fightMoveRecord(s);
  const msg = `${gstr(fu.source)}: ${groupLabel(s, gstr(fu.unit_id))} ${moved ? 'made its move' : 'did not move'}`;
  log(env, gint(fu.player, 0), msg);
  phase.logPhaseMessage(msg);
  const ended = { player: fu.player, unit_id: fu.unit_id, source: fu.source, moved };
  phase.applyPhaseState([setRecord({})]);
  phase.emitSignal?.('ork11e_reactive_move_ended', ended);
  const result = phase.finishWindowFollowup(diffs);
  result.ork11e_reactive_move_ended = ended;
  return result;
}

/** Vector2.INF stand-in. */
const NO_POS: V | null = null;

/** SMCodexAMovement._centroid (:815): float32 sum / n of the placed models; null (Vector2.INF) when none. */
function centroid(s: Dict, unitId: string): V | null {
  let sum: V = ZERO;
  let n = 0;
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m of (unit(s, gid).models ?? []) as Dict[]) {
      if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) {
        const p = pos(m);
        sum = add(sum, vec(p.x, p.y));
        n += 1;
      }
    }
  }
  return n > 0 ? divS(sum, n) : NO_POS;
}

/**
 * SMCodexAMovement.solve_fight_move (:755): translate the whole unit (formation
 * kept) — a fall-back away from the engaged enemies, a normal move toward the
 * nearest objective it is not within range of (else away from the nearest
 * enemy); the shortest legal distance first for a fall-back, the longest for
 * a normal move. {} = no legal placement. Float32 Vector2 maths.
 */
export function solveFightMove(env: HookEnv, unitId: string, origin: Positions, maxInches: number, kind: string): Positions {
  const keys = Object.keys(origin);
  if (keys.length === 0) return {};
  const board = env.state;
  let c: V = ZERO;
  for (const key of keys) c = add(c, origin[key]);
  c = divS(c, keys.length);
  const player = gint(unit(board, unitId).owner, 0);
  let dir: V = ZERO;
  if (kind === 'fall_back') {
    let away: V = ZERO;
    for (const eid of engagedEnemyIds(board, unitId)) {
      const ec = centroid(board, headId(board, eid));
      if (ec !== null) away = add(away, normalized(sub(c, ec)));
    }
    dir = normalized(away);
  } else {
    const gap = objectiveGapInches(board, unitId);
    if (gap > 0.0 && gap < Infinity) {
      let bestD = Infinity;
      for (const obj of objectives(board)) {
        const p = dictOr(dictOr(obj).position);
        const op = vec(Number(p.x ?? 0), Number(p.y ?? 0));
        const d = dist(op, c);
        if (d < bestD) {
          bestD = d;
          dir = normalized(sub(op, c));
        }
      }
    }
    if (dir.x === 0 && dir.y === 0) {
      let nearC: V | null = null;
      let nearD = Infinity;
      for (const eid of enemyHeads(board, player)) {
        const ec2 = centroid(board, eid);
        if (ec2 !== null && dist(ec2, c) < nearD) {
          nearD = dist(ec2, c);
          nearC = ec2;
        }
      }
      if (nearC !== null) dir = normalized(sub(c, nearC));
    }
  }
  if (dir.x === 0 && dir.y === 0) dir = vec(0, player === 2 ? 1 : -1);
  const steps: number[] = [];
  let st = 0.5;
  while (st <= maxInches - 0.05 + 0.001) {
    steps.push(st);
    st += 0.5;
  }
  steps.push(Math.max(0.1, maxInches - 0.05));
  if (kind !== 'fall_back') steps.reverse();
  const menv = moveEnv(env);
  for (const d of steps) {
    for (const ang of [0.0, 20.0, -20.0, 40.0, -40.0, 60.0, -60.0, 90.0, -90.0]) {
      // dir.rotated(deg_to_rad(ang)) * float(dist) * PX_PER_INCH (Vector2 * float: float32 products)
      const v = mulS(mulS(rotatedF32(dir, (ang * Math.PI) / 180.0), d), PX_PER_INCH);
      const proposed: Positions = {};
      for (const key of keys) proposed[key] = add(origin[key], v);
      if (validateReactiveMove(menv, 'normal', unitId, origin, proposed, maxInches, {}, board).ok) return proposed;
    }
  }
  return {};
}

/** Register the hooks SMCodexAMovement.gd implements itself (sources "SMCodexAMovement.<godot func>"). */
export function registerSmCodexAMovement(codex: CodexHooks): CodexHooks {
  const S = 'SMCodexAMovement';
  codex.register('fight_move_start', (env, phase, player, followup) => fightMoveStart(env, phase as SmFightMovePhase, player, followup), `${S}.fight_move_start`);
  codex.register('fight_move_info', (env, phase, positions) => fightMoveInfo(env, phase, positions ?? {}), `${S}.fight_move_info`);
  codex.register('fight_move_gate', (env, phase, action) => fightMoveGate(env, phase, action), `${S}.fight_move_gate`);
  codex.register('fight_move_action', (env, phase, action) => fightMoveAction(env, phase as SmFightMovePhase, action), `${S}.fight_move_action`);
  return codex;
}

/** scripts/codex/space_marines/SMCodexAMovement.gd:66 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexAMovement: SmCodexGroup = {
  name: "SMCodexAMovement",
  ids: ["responsive-tactics-gladius-task-force", "transhuman-reactions-phobos-shock-force", "wind-swift-evasion-stormlance-task-force", "sudden-onslaught-stormlance-task-force", "duty-is-never-done-gauntlet-task-force", "aggressive-disembarkation-gauntlet-task-force", "tactical-withdrawal-phobos-shadow-force", "tactical-focus-tacticus-attack-force", "transhuman-swiftness-tacticus-attack-force"],
  implemented: {"responsive-tactics-gladius-task-force": true, "transhuman-reactions-phobos-shock-force": true, "wind-swift-evasion-stormlance-task-force": true, "sudden-onslaught-stormlance-task-force": true, "duty-is-never-done-gauntlet-task-force": true, "aggressive-disembarkation-gauntlet-task-force": true, "tactical-withdrawal-phobos-shadow-force": true, "tactical-focus-tacticus-attack-force": true, "transhuman-swiftness-tacticus-attack-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["responsive-tactics-gladius-task-force", "transhuman-reactions-phobos-shock-force", "wind-swift-evasion-stormlance-task-force", "sudden-onslaught-stormlance-task-force", "duty-is-never-done-gauntlet-task-force", "aggressive-disembarkation-gauntlet-task-force", "tactical-withdrawal-phobos-shadow-force", "tactical-focus-tacticus-attack-force", "transhuman-swiftness-tacticus-attack-force"],
  aiKind: {"responsive-tactics-gladius-task-force": "utility", "transhuman-reactions-phobos-shock-force": "utility", "wind-swift-evasion-stormlance-task-force": "utility", "sudden-onslaught-stormlance-task-force": "utility", "duty-is-never-done-gauntlet-task-force": "utility", "aggressive-disembarkation-gauntlet-task-force": "utility", "tactical-withdrawal-phobos-shadow-force": "utility", "tactical-focus-tacticus-attack-force": "utility", "transhuman-swiftness-tacticus-attack-force": "offensive"},

  eligibleTargets,
  validate,
  apply,
  clear,
  /** SMCodexAMovement.variant_cp_cost (:254). */
  variantCpCost: () => -1,
  /** SMCodexAMovement.variant_label (:258). */
  variantLabel: () => '',
  /** SMCodexAMovement.allows_battle_shocked_target (:262). */
  allowsBattleShockedTarget: () => false,
  aiScore,
  advanceRollSix,
  disembarkWithin,
  restrictFightCandidates,
};
