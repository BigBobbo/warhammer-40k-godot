// CustodesCodexMovement.gd (694 lines): the MOVEMENT group (own-turn move
// windows, the opponent's-Movement reactive windows, the ingress window):
// handler API (:109-271), targets / checks (:278-462), IMPENETRABLE BASTION
// (:472-510), NO ESCAPE's auto-resolved charge (:523-583), RAPID REACTIONS'
// forced shooting assignments (:591-634), effect consumers (:642-690).

import type { Change } from '../../../core/diff.ts';
import { inPlaceDiffs } from '../../common.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import type { HookEnv } from '../../hooks.ts';
import { boardWithPositions, currentPositions, groupIds as rmGroupIds, positionDiffs, solveReactiveMove } from '../../../rules/reactive-move.ts';
import { engagementDeps } from '../../../rules/targeting-deps.ts';
import { createTargetingMemo } from '../../../rules/visibility.ts';
import {
  KW_CUSTODES,
  arrOr,
  attachedGroupIds,
  dictOr,
  engagedEnemyIds,
  enemyHeads,
  eraseFlags,
  flagsOf,
  friendlyHeads,
  gbool,
  gds,
  gint,
  groupDistanceInches,
  groupHasKeyword,
  groupInObjectiveRange,
  groupLabel,
  groupUnion,
  gstr,
  headId,
  isAlive,
  isBattleShocked,
  isEngaged,
  isObjectiveActive,
  isOnBattlefield,
  logError,
  logInfo,
  logPlayerEntry,
  nearestEnemyInches,
  objectiveController,
  objectiveLabel,
  objectiveSecuredBy,
  objectives,
  rollDice,
  secureObjectiveDiffs,
  setFlagDiffs,
  targetEntry,
  unit,
  unitName,
  units,
} from './common.ts';
import type { Dict } from './common.ts';
import { custodesStratagemDeps } from './deps.ts';
import { chargeRollModifier } from './other.ts';

export const IDS = [
  'unstoppable-momentum-might-of-the-moritoi',
  'unceasing-onslaught-might-of-the-moritoi',
  'unlimited-endurance-guardians-of-the-throne',
  'preternatural-rapidity-dread-host',
  'swift-as-the-eagle-guardians-of-the-throne',
  'swift-as-the-eagle-honoured-companions',
  'at-spears-length-solar-watch',
  'manoeuvre-and-fire-aquilan-shield',
  'inexorable-solar-watch',
  'impenetrable-bastion-emperors-chosen',
  'no-escape-shadowkeepers',
  'rapid-reactions-aquilan-shield',
  'golden-light-of-the-moiraides-dread-host',
] as const;

export const IMPLEMENTED: { readonly [k: string]: boolean } = Object.fromEntries(IDS.map((i) => [i, true]));

export const AI_KIND: { readonly [k: string]: string } = {
  'unstoppable-momentum-might-of-the-moritoi': 'utility',
  'unceasing-onslaught-might-of-the-moritoi': 'utility',
  'unlimited-endurance-guardians-of-the-throne': 'utility',
  'preternatural-rapidity-dread-host': 'utility',
  'swift-as-the-eagle-guardians-of-the-throne': 'defensive',
  'swift-as-the-eagle-honoured-companions': 'defensive',
  'at-spears-length-solar-watch': 'utility',
  'manoeuvre-and-fire-aquilan-shield': 'utility',
  'inexorable-solar-watch': 'utility',
  'impenetrable-bastion-emperors-chosen': 'utility',
  'no-escape-shadowkeepers': 'utility',
  'rapid-reactions-aquilan-shield': 'utility',
  'golden-light-of-the-moiraides-dread-host': 'defensive',
};

export const W_SELECTED_TO_MOVE = 'unit_selected_to_move';
export const W_DECLARES_CHARGE = 'unit_declares_charge';
export const W_ENDED_ADVANCE = 'unit_ended_advance_move';
export const W_ENEMY_ENDED_MOVE = 'enemy_ended_move';
export const W_PHASE_END = 'movement_phase_end';
export const W_INGRESS = 'unit_selected_to_ingress';

export const FLAG_MOBILE = 'ork11e_mobile';
export const FLAG_UNSTOPPABLE = 'cus11e_unstoppable_momentum';
export const FLAG_UNCEASING = 'cus11e_unceasing_onslaught';
export const FLAG_UNLIMITED = 'cus11e_unlimited_endurance';
export const FLAG_PRETERNATURAL = 'cus11e_preternatural_rapidity';
export const FLAG_SPEARS_LENGTH = 'cus11e_at_spears_length';
export const FLAG_MANOEUVRE = 'cus11e_manoeuvre_and_fire';
export const FLAG_INEXORABLE = 'cus11e_inexorable';
export const FLAG_BASTION = 'cus11e_impenetrable_bastion';
export const FLAG_NO_ESCAPE = 'cus11e_no_escape';
export const FLAG_GOLDEN_LIGHT = 'cus11e_golden_light';

const SWIFT_RANGE_IN = 8.0;
const NO_ESCAPE_RANGE_IN = 6.0;

const csvOf = (strat: Dict): string => gstr(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const OK = (): CodexValidation => ({ ok: true, reason: '' });

function log(env: HookEnv, msg: string): void {
  logInfo(env, '[CustodesCodexMovement] ' + msg);
}

/** CustodesCodexMovement._log(player, msg): the module's log_info line + the player's Game Log entry. */
function logPlayer(env: HookEnv, player: number, msg: string): void {
  logPlayerEntry(env, player, '[CustodesCodexMovement] ' + msg, msg);
}

// ===========================================================================
// Handler API
// ===========================================================================

export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = csvOf(strat);
  const out: Dict[] = [];
  for (const uid of candidates(env.state, csv, player, windowId, ctx)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    out.push(targetEntry(env.state, uid, entryExtra(env.state, csv, uid, player)));
  }
  return out;
}

export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const csv = csvOf(strat);
  if (!(IMPLEMENTED[csv] ?? false)) return no(`${gds(strat.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') return no(`${gds(strat.name ?? '?')} needs a target unit`);
  const c = check(env, csv, player, targetUnitId, gstr(ctx.window_id ?? ''), ctx);
  if (!c.ok) return c;
  if (csv === 'impenetrable-bastion-emperors-chosen') {
    const sec = gstr(ctx.secondary_id ?? '');
    if (sec !== '' && !controlledObjectives(env.state, headId(env.state, targetUnitId), player).includes(sec)) {
      return no(`IMPENETRABLE BASTION: ${unitName(env.state, targetUnitId)} is not controlling ${objectiveLabel(env.state, sec)}`);
    }
  }
  return c;
}

export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): CodexApplyResult {
  const s = env.state;
  const csv = csvOf(strat);
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case 'unstoppable-momentum-might-of-the-moritoi': {
      const d = setFlagDiffs(group, FLAG_MOBILE, true);
      d.push(...setFlagDiffs(group, FLAG_UNSTOPPABLE, true));
      logPlayer(env, player, `UNSTOPPABLE MOMENTUM: ${label} has MOBILE (this phase)`);
      return d;
    }
    case 'unceasing-onslaught-might-of-the-moritoi':
      logPlayer(env, player, `UNCEASING ONSLAUGHT: ${label}'s ranged attacks have [ASSAULT] and its advance move does not prevent it from declaring a charge (this turn)`);
      return setFlagDiffs(group, FLAG_UNCEASING, true);
    case 'unlimited-endurance-guardians-of-the-throne':
      logPlayer(env, player, `UNLIMITED ENDURANCE: ${label}'s ranged attacks have [ASSAULT] and its advance move does not prevent it from declaring a charge (this turn)`);
      return setFlagDiffs(group, FLAG_UNLIMITED, true);
    case 'preternatural-rapidity-dread-host':
      logPlayer(env, player, `PRETERNATURAL RAPIDITY: ${label}'s advance move does not prevent it from declaring a charge (this turn)`);
      return setFlagDiffs(group, FLAG_PRETERNATURAL, true);
    case 'swift-as-the-eagle-guardians-of-the-throne':
    case 'swift-as-the-eagle-honoured-companions': {
      const roll = gint(rollDice(env, 1, 3)[0]);
      const cap = roll + 3;
      logPlayer(env, player, `SWIFT AS THE EAGLE: ${label} rolls D3 = ${roll} — it can make a normal move of up to ${roll + 3}"`);
      return {
        diffs: [],
        followup: { type: 'reactive_normal_move', unit_id: head, max_inches: cap, roll, source: 'SWIFT AS THE EAGLE', goal: '', away_from_unit_id: gstr(ctx.enemy_unit_id ?? '') },
      };
    }
    case 'at-spears-length-solar-watch':
      logPlayer(env, player, `AT SPEAR'S LENGTH: ${label}'s fall-back move does not prevent it from shooting (this turn)`);
      return setFlagDiffs(group, FLAG_SPEARS_LENGTH, true);
    case 'manoeuvre-and-fire-aquilan-shield':
      logPlayer(env, player, `MANOEUVRE AND FIRE: ${label}'s fall-back move does not prevent it from shooting or declaring a charge (this turn)`);
      return setFlagDiffs(group, FLAG_MANOEUVRE, true);
    case 'inexorable-solar-watch':
      logPlayer(env, player, `INEXORABLE: ${label} ignores modifiers to its M, advance rolls and charge rolls (this turn)`);
      return setFlagDiffs(group, FLAG_INEXORABLE, true);
    case 'impenetrable-bastion-emperors-chosen':
      return bastionApply(env, head, player, ctx);
    case 'no-escape-shadowkeepers': {
      const enemy = headId(s, gstr(ctx.enemy_unit_id ?? ''));
      logPlayer(env, player, `NO ESCAPE: ${label} declares a charge against the units that fell back this phase`);
      return { diffs: [], followup: { type: 'cus11e_reactive_charge', unit_id: head, target_ids: fellBackEnemyHeads(s, player), preferred_target_id: enemy, source: 'NO ESCAPE' } };
    }
    case 'rapid-reactions-aquilan-shield': {
      const foe = headId(s, gstr(ctx.enemy_unit_id ?? ''));
      logPlayer(env, player, `RAPID REACTIONS: ${label} shoots ${groupLabel(s, foe)} (normal shooting; it can only target that unit)`);
      return { diffs: [], followup: { type: 'cus11e_shoot', unit_id: head, forced_target_id: foe, source: 'RAPID REACTIONS' } };
    }
    case 'golden-light-of-the-moiraides-dread-host':
      logPlayer(env, player, `GOLDEN LIGHT OF THE MOIRAIDES: until the start of Player ${player}'s next turn, attacks that target ${label} have -1 to hit and enemy units cannot target it with snap shooting`);
      return setFlagDiffs(group, FLAG_GOLDEN_LIGHT, true);
  }
  logError(env, `CustodesCodexMovement: apply() called for unimplemented ${csv}`);
  return [];
}

export function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const csv = csvOf(strat);
  const group = attachedGroupIds(env.state, unitId);
  const diffs = inPlaceDiffs(env.state, (work) => {
    const all = units(work);
    switch (csv) {
      case 'unstoppable-momentum-might-of-the-moritoi':
        for (const gid of group) {
          const f = dictOr(dictOr(all[gid]).flags);
          if (Object.hasOwn(f, FLAG_UNSTOPPABLE)) {
            delete f[FLAG_MOBILE];
            delete f[FLAG_UNSTOPPABLE];
          }
        }
        break;
      case 'unceasing-onslaught-might-of-the-moritoi': eraseFlags(work, group, [FLAG_UNCEASING]); break;
      case 'unlimited-endurance-guardians-of-the-throne': eraseFlags(work, group, [FLAG_UNLIMITED]); break;
      case 'preternatural-rapidity-dread-host': eraseFlags(work, group, [FLAG_PRETERNATURAL]); break;
      case 'at-spears-length-solar-watch': eraseFlags(work, group, [FLAG_SPEARS_LENGTH]); break;
      case 'manoeuvre-and-fire-aquilan-shield': eraseFlags(work, group, [FLAG_MANOEUVRE]); break;
      case 'inexorable-solar-watch': eraseFlags(work, group, [FLAG_INEXORABLE]); break;
      case 'impenetrable-bastion-emperors-chosen': eraseFlags(work, group, [FLAG_BASTION]); break;
      case 'no-escape-shadowkeepers':
        for (const gid of group) {
          const f2 = dictOr(dictOr(all[gid]).flags);
          if (gbool(f2[FLAG_NO_ESCAPE] ?? false)) {
            delete f2.charged_this_turn;
            delete f2.fights_first;
          }
          delete f2[FLAG_NO_ESCAPE];
        }
        break;
      case 'golden-light-of-the-moiraides-dread-host': eraseFlags(work, group, [FLAG_GOLDEN_LIGHT]); break;
    }
  });
  logInfo(env, `CustodesCodexMovement: ${gds(strat.name ?? csv)} expired on ${gds(group)}`);
  return diffs;
}

export function variantCpCost(): number {
  return -1;
}

export function allowsBattleShockedTarget(): boolean {
  return false;
}

export function aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, _windowId: string, ctx: Dict): number {
  const s = env.state;
  const uid = headId(s, targetUnitId);
  const nearest = nearestEnemyInches(s, groupUnion(s, uid));
  switch (csvOf(strat)) {
    case 'unceasing-onslaught-might-of-the-moritoi':
    case 'unlimited-endurance-guardians-of-the-throne':
    case 'preternatural-rapidity-dread-host':
      return nearest <= 12.0 ? 2.2 : 0.0;
    case 'manoeuvre-and-fire-aquilan-shield':
    case 'at-spears-length-solar-watch':
      return gstr(ctx.move_type ?? '') === 'fall_back' ? 2.0 : 0.0;
    case 'swift-as-the-eagle-guardians-of-the-throne':
    case 'swift-as-the-eagle-honoured-companions':
      return 0.0;
    case 'no-escape-shadowkeepers':
      return hasMelee(env, uid) ? 2.5 : 0.0;
    case 'rapid-reactions-aquilan-shield':
      return 2.2;
    case 'impenetrable-bastion-emperors-chosen':
      return controlledObjectives(s, uid, player).length > 0 ? 2.1 : 0.0;
    case 'golden-light-of-the-moiraides-dread-host':
      if (nearest === Infinity) return 2.4;
      return nearest <= 18.0 ? 3.2 : 0.0;
    case 'unstoppable-momentum-might-of-the-moritoi':
    case 'inexorable-solar-watch':
      return 0.0;
  }
  return 0.0;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

function candidates(s: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  const self = (): string[] => [headId(s, gstr(ctx.unit_id ?? ''))];
  switch (csv) {
    case 'unstoppable-momentum-might-of-the-moritoi':
      if (windowId !== W_SELECTED_TO_MOVE && windowId !== W_DECLARES_CHARGE) return [];
      return self();
    case 'at-spears-length-solar-watch':
    case 'manoeuvre-and-fire-aquilan-shield':
    case 'inexorable-solar-watch':
      return windowId === W_SELECTED_TO_MOVE ? self() : [];
    case 'unceasing-onslaught-might-of-the-moritoi':
    case 'unlimited-endurance-guardians-of-the-throne':
    case 'preternatural-rapidity-dread-host':
      return windowId === W_ENDED_ADVANCE ? self() : [];
    case 'swift-as-the-eagle-guardians-of-the-throne':
    case 'swift-as-the-eagle-honoured-companions':
    case 'no-escape-shadowkeepers':
    case 'rapid-reactions-aquilan-shield':
      return windowId === W_ENEMY_ENDED_MOVE ? friendlyHeads(s, player) : [];
    case 'impenetrable-bastion-emperors-chosen':
      return windowId === W_PHASE_END ? friendlyHeads(s, player) : [];
    case 'golden-light-of-the-moiraides-dread-host':
      return windowId === W_INGRESS ? self() : [];
  }
  return [];
}

function entryExtra(s: Dict, csv: string, unitId: string, player: number): Dict {
  if (csv === 'impenetrable-bastion-emperors-chosen') {
    const opts = controlledObjectives(s, unitId, player).map((oid) => ({ id: oid, label: objectiveLabel(s, oid) }));
    return { secondary: { kind: 'objective', prompt: `IMPENETRABLE BASTION: select one objective ${unitName(s, unitId)} is controlling — it becomes secured`, options: opts } };
  }
  return {};
}

function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): CodexValidation {
  const s = env.state;
  const name = displayName(csv);
  const uid = headId(s, targetUnitId);
  const u = unit(s, uid);
  if (Object.keys(u).length === 0) return no(`${name}: unit ${targetUnitId} not found`);
  if (gint(u.owner, 0) !== player) return no(`${name}: ${unitName(s, uid)} is not your unit`);
  if (csv !== 'golden-light-of-the-moiraides-dread-host' && !isOnBattlefield(u)) return no(`${name}: ${unitName(s, uid)} is not on the battlefield`);
  const moveType = gstr(ctx.move_type ?? '');
  switch (csv) {
    case 'unstoppable-momentum-might-of-the-moritoi':
      if (windowId !== '' && windowId !== W_SELECTED_TO_MOVE && windowId !== W_DECLARES_CHARGE) return no(`${name} is used when a DREADNOUGHT unit is selected to move or declares a charge`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'DREADNOUGHT'))) return no(`${name} can only target an ADEPTUS CUSTODES DREADNOUGHT unit`);
      if (windowId === W_SELECTED_TO_MOVE && !['', 'normal', 'advance', 'fall_back'].includes(moveType)) return no(`${name}: only for a normal, advance or fall-back move`);
      break;
    case 'at-spears-length-solar-watch':
    case 'manoeuvre-and-fire-aquilan-shield':
      if (windowId !== '' && windowId !== W_SELECTED_TO_MOVE) return no(`${name} is used when a unit is selected to make a fall-back move`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (windowId !== '' && moveType !== 'fall_back') return no(`${name} is only used for a fall-back move`);
      break;
    case 'inexorable-solar-watch':
      if (windowId !== '' && windowId !== W_SELECTED_TO_MOVE) return no(`${name} is used when an ADEPTUS CUSTODES unit is selected to move`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    case 'unceasing-onslaught-might-of-the-moritoi':
      if (windowId !== '' && windowId !== W_ENDED_ADVANCE) return no(`${name} is used when a DREADNOUGHT unit ends an advance move`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'DREADNOUGHT'))) return no(`${name} can only target an ADEPTUS CUSTODES DREADNOUGHT unit`);
      break;
    case 'unlimited-endurance-guardians-of-the-throne':
    case 'preternatural-rapidity-dread-host':
      if (windowId !== '' && windowId !== W_ENDED_ADVANCE) return no(`${name} is used when an ADEPTUS CUSTODES unit ends an advance move`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    case 'swift-as-the-eagle-guardians-of-the-throne':
    case 'swift-as-the-eagle-honoured-companions': {
      if (windowId !== '' && windowId !== W_ENEMY_ENDED_MOVE) return no(`${name} is used when an enemy unit ends a move within 8" of a TRUSTED SENTINEL unit`);
      if (!groupHasKeyword(s, uid, 'TRUSTED SENTINEL')) return no(`${name} can only target a TRUSTED SENTINEL unit`);
      if (isEngaged(env, uid) || engagedEnemyIds(env, uid).length > 0) return no(`${name}: ${unitName(s, uid)} is engaged`);
      const enemy = headId(s, gstr(ctx.enemy_unit_id ?? ''));
      if (windowId !== '' && (enemy === '' || groupDistanceInches(s, uid, enemy) > SWIFT_RANGE_IN + 0.001)) return no(`${name}: that enemy unit did not end its move within 8" of ${unitName(s, uid)}`);
      break;
    }
    case 'no-escape-shadowkeepers': {
      if (windowId !== '' && windowId !== W_ENEMY_ENDED_MOVE) return no(`${name} is used when an enemy unit ends a fall-back move`);
      if (windowId !== '' && moveType !== 'fall_back') return no(`${name}: that enemy unit did not make a fall-back move`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'INFANTRY'))) return no(`${name} can only target an ADEPTUS CUSTODES INFANTRY unit`);
      if (engagedEnemyIds(env, uid).length > 0) return no(`${name}: ${unitName(s, uid)} is engaged`);
      const fb = headId(s, gstr(ctx.enemy_unit_id ?? ''));
      if (windowId !== '' && (fb === '' || groupDistanceInches(s, uid, fb) > NO_ESCAPE_RANGE_IN + 0.001)) return no(`${name}: ${unitName(s, uid)} is not within 6" of that enemy unit`);
      if (gbool(flagsOf(u).charged_this_turn ?? false)) return no(`${name}: ${unitName(s, uid)} has already made a charge move this turn`);
      break;
    }
    case 'rapid-reactions-aquilan-shield': {
      if (windowId !== '' && windowId !== W_ENEMY_ENDED_MOVE) return no(`${name} is used when an enemy unit ends a fall-back move`);
      if (windowId !== '' && moveType !== 'fall_back') return no(`${name}: that enemy unit did not make a fall-back move`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'INFANTRY'))) return no(`${name} can only target an ADEPTUS CUSTODES INFANTRY unit`);
      const foe = headId(s, gstr(ctx.enemy_unit_id ?? ''));
      if (windowId !== '' && !wasEngagedAtPhaseStart(s, uid, foe, ctx)) return no(`${name}: ${unitName(s, uid)} was not engaged with that enemy unit at the start of the phase`);
      if (windowId !== '' && forcedShootAssignments(env, uid, foe).length === 0) return no(`${name}: ${unitName(s, uid)} has no ranged weapon that can target ${unitName(s, foe)}`);
      break;
    }
    case 'impenetrable-bastion-emperors-chosen':
      if (windowId !== '' && windowId !== W_PHASE_END) return no(`${name} is used at the end of your Movement phase`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (groupHasKeyword(s, uid, 'MONSTER') || groupHasKeyword(s, uid, 'VEHICLE')) return no(`${name} cannot target a MONSTER or VEHICLE unit`);
      if (controlledObjectives(s, uid, player).length === 0) return no(`${name}: ${unitName(s, uid)} is not controlling an objective (that is not already secured)`);
      break;
    case 'golden-light-of-the-moiraides-dread-host':
      if (windowId !== '' && windowId !== W_INGRESS) return no(`${name} is used when an ADEPTUS CUSTODES unit is selected to make an ingress move`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    default:
      return no(`${name} is not yet mechanically implemented`);
  }
  return OK();
}

export function displayName(csv: string): string {
  switch (csv) {
    case 'unstoppable-momentum-might-of-the-moritoi': return 'UNSTOPPABLE MOMENTUM';
    case 'unceasing-onslaught-might-of-the-moritoi': return 'UNCEASING ONSLAUGHT';
    case 'unlimited-endurance-guardians-of-the-throne': return 'UNLIMITED ENDURANCE';
    case 'preternatural-rapidity-dread-host': return 'PRETERNATURAL RAPIDITY';
    case 'swift-as-the-eagle-guardians-of-the-throne':
    case 'swift-as-the-eagle-honoured-companions':
      return 'SWIFT AS THE EAGLE';
    case 'at-spears-length-solar-watch': return "AT SPEAR'S LENGTH";
    case 'manoeuvre-and-fire-aquilan-shield': return 'MANOEUVRE AND FIRE';
    case 'inexorable-solar-watch': return 'INEXORABLE';
    case 'impenetrable-bastion-emperors-chosen': return 'IMPENETRABLE BASTION';
    case 'no-escape-shadowkeepers': return 'NO ESCAPE';
    case 'rapid-reactions-aquilan-shield': return 'RAPID REACTIONS';
    case 'golden-light-of-the-moiraides-dread-host': return 'GOLDEN LIGHT OF THE MOIRAIDES';
  }
  return csv;
}

function hasMelee(env: HookEnv, unitId: string): boolean {
  const deps = custodesStratagemDeps(env.ctx);
  for (const gid of attachedGroupIds(env.state, unitId)) if (Object.keys(deps.get_unit_melee_weapons(env, gid, env.state)).length > 0) return true;
  return false;
}

/** ctx.engagement_at_phase_start (MovementPhase: unit_id -> [enemy ids]). */
function wasEngagedAtPhaseStart(s: Dict, unitId: string, enemyId: string, ctx: Dict): boolean {
  const snap = ctx.engagement_at_phase_start ?? {};
  if (snap === null || typeof snap !== 'object' || Array.isArray(snap)) return false;
  const enemyGroup = attachedGroupIds(s, enemyId);
  for (const gid of attachedGroupIds(s, unitId)) for (const e of arrOr((snap as Dict)[gid] ?? [])) if (enemyGroup.includes(gstr(e))) return true;
  return false;
}

/** Enemy heads that made a fall-back move this phase (NO ESCAPE's only legal charge targets). */
export function fellBackEnemyHeads(s: Dict, player: number): string[] {
  const out: string[] = [];
  for (const eid of enemyHeads(s, player)) {
    for (const gid of attachedGroupIds(s, eid)) {
      if (gbool(flagsOf(unit(s, gid)).fell_back ?? false)) {
        out.push(eid);
        break;
      }
    }
  }
  return out;
}

// --- IMPENETRABLE BASTION --------------------------------------------------------

/** Objectives `unitId` is controlling (OC >= 1, not battle-shocked), not already secured by its army. */
export function controlledObjectives(s: Dict, unitId: string, player: number): string[] {
  const out: string[] = [];
  const head = headId(s, unitId);
  const u = unit(s, head);
  if (Object.keys(u).length === 0 || isBattleShocked(u)) return out;
  const oc = gint(dictOr(dictOr(u.meta).stats).objective_control, 0);
  if (oc <= 0) return out;
  for (const obj of objectives(s)) {
    const oid = gstr(obj.id ?? '');
    if (oid === '') continue;
    if (!isObjectiveActive(s, oid)) continue;
    if (objectiveController(s, oid) !== player) continue;
    if (objectiveSecuredBy(s, oid) === player) continue;
    if (groupInObjectiveRange(s, head, obj)) out.push(oid);
  }
  return out;
}

function bastionApply(env: HookEnv, unitId: string, player: number, ctx: Dict): Change[] {
  const s = env.state;
  const objs = controlledObjectives(s, unitId, player);
  let objId = gstr(ctx.secondary_id ?? '');
  if (objId === '' && objs.length > 0) objId = objs[0];
  if (objId === '' || !objs.includes(objId)) {
    logError(env, `CustodesCodexMovement: IMPENETRABLE BASTION — ${unitId} controls no objective ${objId}; nothing secured`);
    return [];
  }
  // 14.03: secured by the ARMY (no source unit). Godot writes MissionManager in place first.
  const d = secureObjectiveDiffs(s, objId, player, '');
  logPlayer(env, player, `IMPENETRABLE BASTION: ${groupLabel(s, unitId)} secures ${objectiveLabel(s, objId)}`);
  d.push(...setFlagDiffs([unitId], FLAG_BASTION, objId));
  return d;
}

// --- NO ESCAPE ---------------------------------------------------------------------

/** CustodesCodexMovement.resolve_reactive_charge: {diffs (not applied), success, roll, rolls, target_id, message}. */
export function resolveReactiveCharge(env: HookEnv, _player: number, followup: Dict): Dict {
  const s = env.state;
  const out: Dict = { diffs: [], success: false, roll: 0, rolls: [], target_id: '', message: '' };
  const head = headId(s, gstr(followup.unit_id ?? ''));
  const u = unit(s, head);
  const label = groupLabel(s, head);
  if (Object.keys(u).length === 0 || !isAlive(u)) {
    out.message = `NO ESCAPE: ${label} is no longer on the battlefield — no charge`;
    return out;
  }
  const rolls = rollDice(env, 2, 6);
  const raw = gint(rolls[0]) + gint(rolls[1]);
  const roll = Math.max(0, raw + gint(chargeRollModifier(env, u, 0)));
  out.rolls = rolls;
  out.roll = roll;
  const preferred = headId(s, gstr(followup.preferred_target_id ?? ''));
  let best = '';
  let bestD = Infinity;
  for (const tid of arrOr(followup.target_ids ?? [])) {
    const t = headId(s, gstr(tid));
    if (!isAlive(unit(s, t))) continue;
    const d = groupDistanceInches(s, head, t);
    if (d > roll) continue;
    if (t === preferred) {
      best = t;
      break;
    }
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  if (best === '') {
    out.message = `NO ESCAPE: ${label} charge roll ${roll} (${gint(rolls[0])} + ${gint(rolls[1])}) — no unit that fell back is within ${roll}" — the charge fails`;
    return out;
  }
  out.target_id = best;
  const eng = engagementDeps({ memo: createTargetingMemo(), env });
  const moveEnv = { ctx: env.ctx, state: s, eng };
  const origin = currentPositions(head, s);
  const solved = solveReactiveMove(moveEnv, 'surge', head, origin, roll, { surge_target: best }, s);
  let engaged = false;
  if (Object.keys(solved).length > 0) {
    const hyp = boardWithPositions(s, head, solved);
    const hypUnits = dictOr(hyp.units);
    const deps = custodesStratagemDeps(env.ctx);
    for (const gid of rmGroupIds(head, hyp)) for (const tg of rmGroupIds(best, hyp)) if (deps.units_in_engagement_range(env, dictOr(hypUnits[gid]), dictOr(hypUnits[tg]))) engaged = true;
  }
  const tlabel = groupLabel(s, best);
  if (!engaged) {
    out.message = `NO ESCAPE: ${label} charge roll ${roll} (${gint(rolls[0])} + ${gint(rolls[1])}) vs ${tlabel} — cannot end engaged with it, the charge fails`;
    return out;
  }
  const diffs: Change[] = positionDiffs(solved);
  for (const gid of attachedGroupIds(s, head)) {
    diffs.push({ op: 'set', path: `units.${gid}.flags.charged_this_turn`, value: true } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.fights_first`, value: true } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_NO_ESCAPE}`, value: true } as Change);
  }
  for (const tg of attachedGroupIds(s, best)) diffs.push({ op: 'set', path: `units.${tg}.flags.has_been_charged`, value: true } as Change);
  out.diffs = diffs;
  out.success = true;
  out.message = `NO ESCAPE: ${label} charge roll ${roll} (${gint(rolls[0])} + ${gint(rolls[1])}) — charges ${tlabel} and ends engaged with it`;
  return out;
}

// --- RAPID REACTIONS ------------------------------------------------------------------

export function forcedShootAssignments(env: HookEnv, unitId: string, targetId: string): Dict[] {
  const s = env.state;
  const deps = custodesStratagemDeps(env.ctx);
  const assignments: Dict[] = [];
  for (const shooter of attachedGroupIds(s, unitId)) {
    let inRange = arrOr(dictOr(dictOr(deps.get_eligible_targets(env, shooter, s))[targetId]).weapons_in_range).map(gstr);
    if (inRange.length === 0) {
      for (const tg of attachedGroupIds(s, targetId)) {
        inRange = arrOr(dictOr(dictOr(deps.get_eligible_targets(env, shooter, s))[tg]).weapons_in_range).map(gstr);
        if (inRange.length > 0) break;
      }
    }
    if (inRange.length === 0) continue;
    const unitWeapons = deps.get_unit_weapons(env, shooter, s);
    const modelsFor = new Map<string, string[]>();
    for (const modelId of Object.keys(unitWeapons)) {
      const best = new Map<string, string>();
      for (const wid of unitWeapons[modelId]) {
        if (!inRange.includes(gstr(wid))) continue;
        const base = weaponBaseName(env, gstr(wid));
        if (!best.has(base)) best.set(base, gstr(wid));
      }
      for (const chosen of best.values()) {
        if (!modelsFor.has(chosen)) modelsFor.set(chosen, []);
        modelsFor.get(chosen)!.push(modelId);
      }
    }
    for (const [wid, mids] of modelsFor) assignments.push({ weapon_id: wid, target_unit_id: targetId, model_ids: mids, _shooter: shooter });
  }
  return assignments;
}

function weaponBaseName(env: HookEnv, weaponId: string): string {
  const wname = gstr(custodesStratagemDeps(env.ctx).get_weapon_profile(env, weaponId, env.state).name ?? weaponId);
  for (const sep of [' – ', ' — ', ' - ']) {
    const idx = wname.indexOf(sep);
    if (idx > 0) return wname.slice(0, idx);
  }
  return wname;
}

// ===========================================================================
// Effect consumers (CustodesCodex11e engine hooks)
// ===========================================================================

export function goldenLightOn(s: Dict, target: Dict): boolean {
  if (gbool(flagsOf(target)[FLAG_GOLDEN_LIGHT] ?? false)) return true;
  const tid = gstr(target.id ?? '');
  if (tid === '') return false;
  for (const gid of attachedGroupIds(s, tid)) if (gbool(flagsOf(unit(s, gid))[FLAG_GOLDEN_LIGHT] ?? false)) return true;
  return false;
}

export function hitRollEffects(s: Dict, out: { minus: boolean; sources: string[] }, target: Dict): void {
  if (goldenLightOn(s, target)) {
    out.minus = true;
    out.sources.push('Golden Light of the Moiraides');
  }
}

export function ignoresMovePenalties(s: Dict, u: Dict): boolean {
  if (gbool(flagsOf(u)[FLAG_INEXORABLE] ?? false)) return true;
  const uid = gstr(u.id ?? '');
  if (uid === '') return false;
  for (const gid of attachedGroupIds(s, uid)) if (gbool(flagsOf(unit(s, gid))[FLAG_INEXORABLE] ?? false)) return true;
  return false;
}

export function grants(u: Dict, what: string): boolean {
  const f = flagsOf(u);
  const b = (k: string): boolean => gbool(f[k] ?? false);
  switch (what) {
    case 'advance_and_charge': return b(FLAG_UNCEASING) || b(FLAG_UNLIMITED) || b(FLAG_PRETERNATURAL);
    case 'advance_and_shoot': return b(FLAG_UNCEASING) || b(FLAG_UNLIMITED);
    case 'fall_back_and_shoot': return b(FLAG_SPEARS_LENGTH) || b(FLAG_MANOEUVRE);
    case 'fall_back_and_charge': return b(FLAG_MANOEUVRE);
  }
  return false;
}

export const custodesCodexMovement: CodexStratagemGroup = {
  name: 'CustodesCodexMovement',
  ids: IDS,
  implemented: IMPLEMENTED,
  // Every row this group's rule functions answer (all of Godot's IMPLEMENTED; the stratagem goldens cover each).
  // Written out, not IDS: a row added to IDS later is unported until it is listed here (dispatcher guard).
  ported: ["unstoppable-momentum-might-of-the-moritoi", "unceasing-onslaught-might-of-the-moritoi", "unlimited-endurance-guardians-of-the-throne", "preternatural-rapidity-dread-host", "swift-as-the-eagle-guardians-of-the-throne", "swift-as-the-eagle-honoured-companions", "at-spears-length-solar-watch", "manoeuvre-and-fire-aquilan-shield", "inexorable-solar-watch", "impenetrable-bastion-emperors-chosen", "no-escape-shadowkeepers", "rapid-reactions-aquilan-shield", "golden-light-of-the-moiraides-dread-host"],
  aiKind: AI_KIND,
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  allowsBattleShockedTarget,
  aiScore,
};
