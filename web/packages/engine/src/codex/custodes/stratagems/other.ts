// CustodesCodexOther.gd (573 lines): the OTHER group (Charge phase, any
// phase, Command phase and the panel stratagems): handler API (:81-209),
// targets / checks (:216-404), VICTORY BEFORE DEATH (:414-447), GILDED
// CHAMPION (:461-495), UNLEASH THE LIONS (:502-548, unit split; the new unit
// ids "<id>_L<n>" are Godot's scheme byte for byte), charge_roll_modifier
// (:559-570).

import type { Change } from '../../../core/diff.ts';
import { cloneValue } from '../../../core/diff.ts';
import type { Tx } from '../../../core/tx.ts';
import { getUsedOncePerBattleAbilities, restoreOncePerBattleUse } from '../../../abilities/unit.ts';
import { hasAbility, inPlaceDiffs } from '../../common.ts';
import type { CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import type { HookEnv } from '../../hooks.ts';
import {
  KW_CUSTODES,
  activePlayer,
  arrOr,
  attachedGroupIds,
  battleRound,
  currentPhase,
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
  hasKeyword,
  headId,
  isAttachedCharacter,
  isOnBattlefield,
  logError,
  logInfo,
  logPlayerEntry,
  nearestEnemyInches,
  objectiveController,
  objectiveLabel,
  objectives,
  secureObjectiveDiffs,
  setFlagDiffs,
  targetEntry,
  unit,
  unitName,
  units,
} from './common.ts';
import type { Dict } from './common.ts';
import { custodesStratagemDeps } from './deps.ts';
import { godotDefect } from '../../../engine/defects.ts';

export const IDS = [
  'fury-of-the-emperor-lions-of-the-emperor',
  'unleash-the-lions-lions-of-the-emperor',
  'gravimetric-grenade-solar-watch',
  'selfless-service-emissaries-imperatus',
  'superhuman-focus-guardians-of-the-throne',
  'superhuman-focus-emperors-chosen',
  'victory-before-death-grav-assault-force',
  'gilded-champion-auric-champions',
] as const;

export const IMPLEMENTED: { readonly [k: string]: boolean } = Object.fromEntries(IDS.map((i) => [i, true]));

export const AI_KIND: { readonly [k: string]: string } = {
  'fury-of-the-emperor-lions-of-the-emperor': 'utility',
  'unleash-the-lions-lions-of-the-emperor': 'utility',
  'gravimetric-grenade-solar-watch': 'defensive',
  'selfless-service-emissaries-imperatus': 'utility',
  'superhuman-focus-guardians-of-the-throne': 'utility',
  'superhuman-focus-emperors-chosen': 'utility',
  'victory-before-death-grav-assault-force': 'utility',
  'gilded-champion-auric-champions': 'utility',
};

export const W_DECLARES_CHARGE = 'unit_declares_charge';
export const W_CHARGE_START = 'charge_phase_start';
export const W_CHARGE_END = 'charge_phase_end';
export const W_PHASE_END = 'phase_end';
export const W_DESTROYED = 'unit_destroyed';

export const FLAG_FURY = 'cus11e_fury_of_the_emperor';
export const FLAG_GRAV_ON_ENEMY = 'cus11e_gravimetric_grenade';
export const FLAG_GRAV_TARGET = 'cus11e_gravimetric_target';
export const FLAG_SF_ROUND = 'cus11e_superhuman_focus_round';
export const FLAG_VBD = 'cus11e_victory_before_death';
export const FLAG_GILDED = 'cus11e_gilded_champion';
export const FLAG_UNLEASHED = 'cus11e_unleashed_from';

const FURY_BONUS = 2;
const GRAV_RANGE_IN = 12.0;
const SELFLESS_RANGE_IN = 6.0;
const PH_COMMAND = 6;

/** (Once per battle) abilities tracked with a unit flag instead of UnitAbilityManager's ledger (:461). */
export const FLAG_TRACKED_ONCE_PER_BATTLE: { readonly [ability: string]: string } = { 'Moment Shackle': 'moment_shackle_used' };

// CustodesKatah.gd:66-74, 182-205 (the three helpers SUPERHUMAN FOCUS calls; copied, not owned here).
const ABILITY_KATAH = "Martial Ka'tah";
const FLAG_READIED = 'cus11e_readied';

function katahHasMartialKatah(u: Dict): boolean {
  return hasKeyword(u, KW_CUSTODES) && hasAbility(u, ABILITY_KATAH);
}
function katahGroupHasMartialKatah(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (katahHasMartialKatah(unit(s, gid))) return true;
  return false;
}
function katahIsReadied(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gbool(flagsOf(unit(s, gid))[FLAG_READIED] ?? false)) return true;
  return false;
}
function katahReadyDiffs(s: Dict, unitId: string): Change[] {
  return setFlagDiffs(attachedGroupIds(s, unitId), FLAG_READIED, true);
}

const csvOf = (strat: Dict): string => gstr(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const OK = (): CodexValidation => ({ ok: true, reason: '' });

function log(env: HookEnv, msg: string): void {
  logInfo(env, '[CustodesCodexOther] ' + msg);
}

/** CustodesCodexOther._log(player, msg): the module's log_info line + the player's Game Log entry. */
function logPlayer(env: HookEnv, player: number, msg: string): void {
  logPlayerEntry(env, player, '[CustodesCodexOther] ' + msg, msg);
}

// ===========================================================================
// Handler API
// ===========================================================================

export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = csvOf(strat);
  const out: Dict[] = [];
  for (const uid of candidates(env.state, csv, player, windowId, ctx)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    out.push(targetEntry(env.state, uid, entryExtra(env, csv, uid, player)));
  }
  return out;
}

export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const s = env.state;
  const csv = csvOf(strat);
  if (!(IMPLEMENTED[csv] ?? false)) return no(`${gds(strat.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') {
    if (csv === 'unleash-the-lions-lions-of-the-emperor' || csv === 'gilded-champion-auric-champions') {
      for (const uid of panelCandidates(s, csv, player)) if (check(env, csv, player, uid, '', ctx).ok) return OK();
      return no(panelNoneReason(csv));
    }
    return no(`${gds(strat.name ?? '?')} needs a target unit`);
  }
  const c = check(env, csv, player, targetUnitId, gstr(ctx.window_id ?? ''), ctx);
  if (!c.ok) return c;
  if (csv === 'gravimetric-grenade-solar-watch') {
    const sec = gstr(ctx.secondary_id ?? '');
    if (sec !== '' && !gravEnemyOptions(env, headId(s, targetUnitId)).includes(sec)) return no(`GRAVIMETRIC GRENADE: ${unitName(s, sec)} is not a visible enemy unit within 12"`);
  } else if (csv === 'victory-before-death-grav-assault-force') {
    const vsec = gstr(ctx.secondary_id ?? '');
    if (vsec !== '' && !vbdObjectives(s, headId(s, targetUnitId), player).includes(vsec)) return no(`VICTORY BEFORE DEATH: ${objectiveLabel(s, vsec)} does not qualify`);
  }
  return c;
}

export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] | { diffs: Change[]; followup: Dict } {
  const s = env.state;
  const csv = csvOf(strat);
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case 'fury-of-the-emperor-lions-of-the-emperor':
      logPlayer(env, player, `FURY OF THE EMPEROR: ${label} has +2 to charge rolls`);
      return setFlagDiffs(group, FLAG_FURY, FURY_BONUS);
    case 'unleash-the-lions-lions-of-the-emperor':
      return unleashApply(env, head, player);
    case 'gravimetric-grenade-solar-watch': {
      const opts = gravEnemyOptions(env, head);
      let enemy = gstr(ctx.secondary_id ?? '');
      if (enemy === '' && opts.length > 0) enemy = opts[0];
      if (enemy === '' || !opts.includes(enemy)) {
        logError(env, `CustodesCodexOther: GRAVIMETRIC GRENADE — no visible enemy unit within 12" of ${head}; nothing marked`);
        return [];
      }
      const d = setFlagDiffs(attachedGroupIds(s, enemy), FLAG_GRAV_ON_ENEMY, player);
      d.push(...setFlagDiffs(group, FLAG_GRAV_TARGET, enemy));
      logPlayer(env, player, `GRAVIMETRIC GRENADE: when ${groupLabel(s, enemy)} declares a charge this phase it has -1 to its charge roll`);
      return d;
    }
    case 'selfless-service-emissaries-imperatus':
      logPlayer(env, player, `SELFLESS SERVICE: ${label} declares a charge (charge roll capped at 6; targets: enemy units within 6")`);
      return { diffs: [], followup: { type: 'cus11e_selfless_service', unit_id: head, source: 'SELFLESS SERVICE' } };
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen': {
      const sd = katahReadyDiffs(s, head);
      sd.push(...setFlagDiffs(group, FLAG_SF_ROUND, battleRound(s)));
      logPlayer(env, player, `SUPERHUMAN FOCUS: ${label} is readied`);
      return sd;
    }
    case 'victory-before-death-grav-assault-force':
      return vbdApply(env, head, player, ctx);
    case 'gilded-champion-auric-champions':
      return gildedApply(env, head, player);
  }
  logError(env, `CustodesCodexOther: apply() called for unimplemented ${csv}`);
  return [];
}

export function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const csv = csvOf(strat);
  const group = attachedGroupIds(env.state, unitId);
  const diffs = inPlaceDiffs(env.state, (work) => {
    const all = units(work);
    switch (csv) {
      case 'fury-of-the-emperor-lions-of-the-emperor': eraseFlags(work, group, [FLAG_FURY]); break;
      case 'gravimetric-grenade-solar-watch':
        for (const gid of group) {
          const f = dictOr(dictOr(all[gid]).flags);
          const enemy = gstr(f[FLAG_GRAV_TARGET] ?? '');
          if (enemy !== '') eraseFlags(work, attachedGroupIds(work, enemy), [FLAG_GRAV_ON_ENEMY]);
          delete f[FLAG_GRAV_TARGET];
        }
        break;
      case 'victory-before-death-grav-assault-force': eraseFlags(work, group, [FLAG_VBD]); break;
    }
  });
  logInfo(env, `CustodesCodexOther: ${gds(strat.name ?? csv)} expired on ${gds(group)}`);
  return diffs;
}

export function variantCpCost(): number {
  return -1;
}

export function allowsBattleShockedTarget(): boolean {
  return false;
}

export function aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const s = env.state;
  const uid = headId(s, targetUnitId);
  switch (csvOf(strat)) {
    case 'fury-of-the-emperor-lions-of-the-emperor': return 2.5;
    case 'gravimetric-grenade-solar-watch': return gravEnemyOptions(env, uid).length > 0 ? 1.6 : 0.0;
    case 'selfless-service-emissaries-imperatus': return 2.2;
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen':
      return nearestEnemyInches(s, groupUnion(s, uid)) <= 6.0 ? 2.1 : 0.0;
    case 'victory-before-death-grav-assault-force': return vbdObjectives(s, uid, player).length > 0 ? 2.5 : 0.0;
    case 'unleash-the-lions-lions-of-the-emperor':
    // GODOT DEFECT AI1-7 (copied; fix plan .llm/defect-fix-plan.md): the AI never uses GILDED CHAMPION. The 0.0 stays (the
    // custodes stratagem goldens pin it); fixed, ai/src/eval/stratagems.ts scoreFactionStratagemUse falls through to the named heuristic.
    case 'gilded-champion-auric-champions':
      return 0.0;
  }
  return 0.0;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

function candidates(s: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  switch (csv) {
    case 'fury-of-the-emperor-lions-of-the-emperor':
      return windowId === W_DECLARES_CHARGE ? [headId(s, gstr(ctx.unit_id ?? ''))] : [];
    case 'gravimetric-grenade-solar-watch':
      return windowId === W_CHARGE_START ? friendlyHeads(s, player) : [];
    case 'selfless-service-emissaries-imperatus':
      return windowId === W_CHARGE_END ? friendlyHeads(s, player) : [];
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen':
      return windowId === W_PHASE_END ? friendlyHeads(s, player) : [];
    case 'victory-before-death-grav-assault-force':
      return windowId === W_DESTROYED ? [gstr(ctx.unit_id ?? '')] : [];
  }
  return [];
}

function panelCandidates(s: Dict, csv: string, player: number): string[] {
  const out: string[] = [];
  const all = units(s);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !isOnBattlefield(u)) continue;
    if (csv === 'unleash-the-lions-lions-of-the-emperor' && isAttachedCharacter(s, uid)) continue;
    out.push(uid);
  }
  return out;
}

function panelNoneReason(csv: string): string {
  if (csv === 'unleash-the-lions-lions-of-the-emperor') return 'UNLEASH THE LIONS: no friendly ADEPTUS CUSTODES TERMINATOR unit with 2+ models (your Command phase)';
  return 'GILDED CHAMPION: no friendly ADEPTUS CUSTODES CHARACTER has used a (Once per battle, per unit) datasheet ability';
}

function entryExtra(env: HookEnv, csv: string, unitId: string, player: number): Dict {
  const s = env.state;
  switch (csv) {
    case 'gravimetric-grenade-solar-watch': {
      const opts = gravEnemyOptions(env, unitId).map((eid) => ({ id: eid, label: groupLabel(s, eid) }));
      return { secondary: { kind: 'unit', prompt: `GRAVIMETRIC GRENADE: select one visible enemy unit within 12" of ${unitName(s, unitId)} — it has -1 to its charge roll this phase`, options: opts } };
    }
    case 'victory-before-death-grav-assault-force': {
      const vopts = vbdObjectives(s, unitId, player).map((oid) => ({ id: oid, label: objectiveLabel(s, oid) }));
      return { secondary: { kind: 'objective', prompt: `VICTORY BEFORE DEATH: select one objective ${unitName(s, unitId)} was controlling — it becomes secured`, options: vopts } };
    }
  }
  return {};
}

function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, _ctx: Dict): CodexValidation {
  const s = env.state;
  const name = displayName(csv);
  const uid = csv === 'victory-before-death-grav-assault-force' ? targetUnitId : headId(s, targetUnitId);
  const u = unit(s, uid);
  if (Object.keys(u).length === 0) return no(`${name}: unit ${targetUnitId} not found`);
  if (gint(u.owner, 0) !== player) return no(`${name}: ${unitName(s, uid)} is not your unit`);
  if (csv !== 'victory-before-death-grav-assault-force' && !isOnBattlefield(u)) return no(`${name}: ${unitName(s, uid)} is not on the battlefield`);
  switch (csv) {
    case 'fury-of-the-emperor-lions-of-the-emperor':
      if (windowId !== '' && windowId !== W_DECLARES_CHARGE) return no(`${name} is used when a TERMINATOR unit declares a charge`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'TERMINATOR'))) return no(`${name} can only target an ADEPTUS CUSTODES TERMINATOR unit`);
      if (!madeIngressThisTurn(s, uid)) return no(`${name}: ${unitName(s, uid)} did not make an ingress move this turn`);
      break;
    case 'unleash-the-lions-lions-of-the-emperor':
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'TERMINATOR'))) return no(`${name} can only target an ADEPTUS CUSTODES TERMINATOR unit`);
      if (currentPhase(s) !== PH_COMMAND || player !== activePlayer(s)) return no(`${name} can only be used in your Command phase`);
      if (aliveModelCount(s, uid) < 2) return no(`${name}: ${unitName(s, uid)} does not have 2+ models`);
      break;
    case 'gravimetric-grenade-solar-watch':
      if (windowId !== '' && windowId !== W_CHARGE_START) return no(`${name} is used at the start of your opponent's Charge phase`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (engagedEnemyIds(env, uid).length > 0) return no(`${name}: ${unitName(s, uid)} is engaged`);
      if (gravEnemyOptions(env, uid).length === 0) return no(`${name}: no visible enemy unit within 12" of ${unitName(s, uid)}`);
      break;
    case 'selfless-service-emissaries-imperatus':
      if (windowId !== '' && windowId !== W_CHARGE_END) return no(`${name} is used at the end of your opponent's Charge phase`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (groupHasKeyword(s, uid, 'VEHICLE') && !(groupHasKeyword(s, uid, 'CHARACTER') || groupHasKeyword(s, uid, 'WALKER'))) return no(`${name}: a VEHICLE unit can only be selected if it is a CHARACTER or WALKER unit`);
      if (engagedEnemyIds(env, uid).length > 0) return no(`${name}: ${unitName(s, uid)} is engaged`);
      if (nearestEnemyInches(s, groupUnion(s, uid)) > SELFLESS_RANGE_IN + 0.001) return no(`${name}: no enemy unit within 6" of ${unitName(s, uid)}`);
      if (groupHasKeyword(s, uid, 'AIRCRAFT')) return no(`${name}: AIRCRAFT cannot declare a charge`);
      break;
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen':
      if (windowId !== '' && windowId !== W_PHASE_END) return no(`${name} is used at the end of a phase`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (!katahGroupHasMartialKatah(s, uid)) return no(`${name}: ${unitName(s, uid)} does not have the Martial Ka'tah ability`);
      if (katahIsReadied(s, uid)) return no(`${name}: ${unitName(s, uid)} is already readied`);
      for (const gid of attachedGroupIds(s, uid)) {
        if (gint(flagsOf(unit(s, gid))[FLAG_SF_ROUND] ?? -1, -1) === battleRound(s)) return no(`${name}: ${unitName(s, uid)} was already targeted by SUPERHUMAN FOCUS this battle round`);
      }
      break;
    case 'victory-before-death-grav-assault-force':
      if (windowId !== '' && windowId !== W_DESTROYED) return no(`${name} is used when a GRAV-ASSAULT unit is destroyed`);
      if (!groupHasKeyword(s, uid, 'GRAV-ASSAULT')) return no(`${name} can only target a GRAV-ASSAULT unit`);
      if (vbdObjectives(s, uid, player).length === 0) return no(`${name}: no objective ${unitName(s, uid)} was controlling that has no enemy units within range`);
      break;
    case 'gilded-champion-auric-champions':
      if (!(hasKeyword(u, KW_CUSTODES) && hasKeyword(u, 'CHARACTER'))) return no(`${name} can only target an ADEPTUS CUSTODES CHARACTER model`);
      if (Object.hasOwn(flagsOf(u), FLAG_GILDED)) return no(`${name} has already been used on ${unitName(s, uid)} this battle`);
      if (spentAbility(s, uid) === '') return no(`${name}: ${unitName(s, uid)} has not used a (Once per battle, per unit) datasheet ability`);
      break;
    default:
      return no(`${name} is not yet mechanically implemented`);
  }
  return OK();
}

export function displayName(csv: string): string {
  switch (csv) {
    case 'fury-of-the-emperor-lions-of-the-emperor': return 'FURY OF THE EMPEROR';
    case 'unleash-the-lions-lions-of-the-emperor': return 'UNLEASH THE LIONS';
    case 'gravimetric-grenade-solar-watch': return 'GRAVIMETRIC GRENADE';
    case 'selfless-service-emissaries-imperatus': return 'SELFLESS SERVICE';
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen':
      return 'SUPERHUMAN FOCUS';
    case 'victory-before-death-grav-assault-force': return 'VICTORY BEFORE DEATH';
    case 'gilded-champion-auric-champions': return 'GILDED CHAMPION';
  }
  return csv;
}

function aliveModelCount(s: Dict, unitId: string): number {
  let n = 0;
  for (const gid of attachedGroupIds(s, unitId)) for (const m of arrOr(unit(s, gid).models)) if (gbool(dictOr(m).alive ?? true)) n += 1;
  return n;
}

function madeIngressThisTurn(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gbool(flagsOf(unit(s, gid)).arrived_from_reserves ?? false)) return true;
  return false;
}

/** Visible enemy units within 12" (GRAVIMETRIC GRENADE), nearest first (stable sort: StableSort.sort). */
export function gravEnemyOptions(env: HookEnv, unitId: string): string[] {
  const s = env.state;
  const player = gint(unit(s, unitId).owner, 0);
  const deps = custodesStratagemDeps(env.ctx);
  const pairs: Array<[number, string]> = [];
  for (const eid of enemyHeads(s, player)) {
    const d = groupDistanceInches(s, unitId, eid);
    if (d > GRAV_RANGE_IN + 0.001) continue;
    let visible = false;
    for (const gid of attachedGroupIds(s, unitId)) {
      if (deps.has_los_to_target_unit(env, gid, eid, s)) {
        visible = true;
        break;
      }
    }
    if (visible) pairs.push([d, eid]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : b[0] < a[0] ? 1 : 0));
  return pairs.map((p) => p[1]);
}

// --- VICTORY BEFORE DEATH ---------------------------------------------------------

export function vbdObjectives(s: Dict, unitId: string, player: number): string[] {
  const out: string[] = [];
  for (const obj of objectives(s)) {
    const oid = gstr(obj.id ?? '');
    if (oid === '') continue;
    if (!groupInObjectiveRange(s, unitId, obj, true)) continue;
    if (objectiveController(s, oid) !== player) continue;
    let enemyInRange = false;
    for (const eid of enemyHeads(s, player)) {
      if (groupHasKeyword(s, eid, 'AIRCRAFT')) continue;
      if (groupInObjectiveRange(s, eid, obj)) {
        enemyInRange = true;
        break;
      }
    }
    if (!enemyInRange) out.push(oid);
  }
  return out;
}

function vbdApply(env: HookEnv, unitId: string, player: number, ctx: Dict): Change[] {
  const s = env.state;
  const objs = vbdObjectives(s, unitId, player);
  let objId = gstr(ctx.secondary_id ?? '');
  if (objId === '' && objs.length > 0) objId = objs[0];
  if (objId === '' || !objs.includes(objId)) {
    logError(env, `CustodesCodexOther: VICTORY BEFORE DEATH — no qualifying objective for ${unitId} (${objId})`);
    return [];
  }
  const d = secureObjectiveDiffs(s, objId, player, '');
  logPlayer(env, player, `VICTORY BEFORE DEATH: ${unitName(s, unitId)} secures ${objectiveLabel(s, objId)}`);
  d.push(...setFlagDiffs([unitId], FLAG_VBD, objId));
  return d;
}

// --- GILDED CHAMPION -----------------------------------------------------------------

export function spentAbility(s: Dict, unitId: string): string {
  for (const ab of Object.keys(FLAG_TRACKED_ONCE_PER_BATTLE)) if (gbool(flagsOf(unit(s, unitId))[FLAG_TRACKED_ONCE_PER_BATTLE[ab]] ?? false)) return ab;
  for (const ownerId of [unitId, headId(s, unitId)]) {
    const used = getUsedOncePerBattleAbilities(s, ownerId);
    if (used.length > 0) return used[used.length - 1];
  }
  return '';
}

/** A Tx stand-in that only collects: restore_once_per_battle_use's writes are returned with the effect's diffs. */
const COLLECT_ONLY = { apply: () => {} } as unknown as Tx;

function gildedApply(env: HookEnv, unitId: string, player: number): Change[] {
  const s = env.state;
  const ability = spentAbility(s, unitId);
  if (Object.hasOwn(FLAG_TRACKED_ONCE_PER_BATTLE, ability)) {
    logPlayer(env, player, `GILDED CHAMPION: ${unitName(s, unitId)} can use ${ability} one additional time (not in this phase)`);
    const fd: Change[] = [{ op: 'remove', path: `units.${unitId}.flags.${FLAG_TRACKED_ONCE_PER_BATTLE[ability]}` } as Change];
    fd.push(...setFlagDiffs([unitId], FLAG_GILDED, ability));
    return fd;
  }
  if (ability === '') {
    logError(env, `CustodesCodexOther: GILDED CHAMPION — ${unitId} has no spent once-per-battle ability`);
    return [];
  }
  let ownerId = unitId;
  if (getUsedOncePerBattleAbilities(s, unitId).length === 0) ownerId = headId(s, unitId);
  // Godot restores the UnitAbilityManager ledger in place before returning the flag diff.
  const d = restoreOncePerBattleUse(s, COLLECT_ONLY, ownerId, ability);
  logPlayer(env, player, `GILDED CHAMPION: ${unitName(s, unitId)} can use ${ability} one additional time (not in this phase)`);
  return [...d, ...setFlagDiffs([unitId], FLAG_GILDED, ability)];
}

// --- UNLEASH THE LIONS ------------------------------------------------------------------

/** Split the unit into one-model units "<id>_L<n>" (n from 2, skipping taken ids), as Godot. */
// GODOT DEFECT SIM-1 (fix plan .llm/defect-fix-plan.md §E): Godot's split units each keep the whole unit's meta.points
// (src.duplicate(true)). Fixed: the source's points are shared over the alive models (an integer share per split unit,
// the remainder on the source, so the side's total stays the unit's points; as the Space Wolves split, abilities-core.ts).
export function unleashApply(env: HookEnv, unitId: string, player: number): Change[] {
  const s = env.state;
  const all = units(s);
  const src = dictOr(all[unitId]);
  if (Object.keys(src).length === 0) return [];
  const diffs: Change[] = [];
  const models = arrOr(src.models).map(dictOr);
  const aliveIdx: number[] = [];
  for (let i = 0; i < models.length; i++) if (gbool(models[i].alive ?? true)) aliveIdx.push(i);
  if (aliveIdx.length < 2) return [];
  const meta = dictOr(src.meta);
  const baseName = gstr(Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : unitId);
  const newIds: string[] = [];
  // GODOT DEFECT SIM-1: faithful = every split unit keeps the whole unit's points (Godot); fixed = they share them.
  const sharePoints = !godotDefect(env.ctx, 'SIM-1');
  const totalPts = gint(meta.points ?? 0, 0);
  const share = Math.floor(totalPts / aliveIdx.length);
  let n = 2;
  for (let k = 1; k < aliveIdx.length; k++) {
    let newId = `${unitId}_L${n}`;
    while (Object.hasOwn(all, newId) || newIds.includes(newId)) {
      n += 1;
      newId = `${unitId}_L${n}`;
    }
    const nu: Dict = cloneValue(src);
    nu.id = newId;
    if (Object.hasOwn(nu, 'squad_id')) nu.squad_id = newId;
    nu.models = [cloneValue(models[aliveIdx[k]])];
    nu.attachment_data = { attached_characters: [] };
    nu.attached_to = null;
    const nmeta = dictOr(nu.meta);
    nmeta.display_name = `${baseName} #${n}`;
    if (sharePoints && Object.hasOwn(nmeta, 'points')) nmeta.points = share;
    nu.meta = nmeta;
    const nflags: Dict = cloneValue(dictOr(nu.flags));
    nflags[FLAG_UNLEASHED] = unitId;
    nu.flags = nflags;
    diffs.push({ op: 'set', path: `units.${newId}`, value: nu } as Change);
    newIds.push(newId);
    n += 1;
  }
  diffs.push({ op: 'set', path: `units.${unitId}.models`, value: [cloneValue(models[aliveIdx[0]])] } as Change);
  if (sharePoints && Object.hasOwn(meta, 'points')) diffs.push({ op: 'set', path: `units.${unitId}.meta.points`, value: totalPts - share * (aliveIdx.length - 1) } as Change);
  const chars = arrOr(dictOr(src.attachment_data).attached_characters);
  for (const cid of chars) diffs.push({ op: 'set', path: `units.${gstr(cid)}.attached_to`, value: null } as Change);
  if (chars.length > 0) diffs.push({ op: 'set', path: `units.${unitId}.attachment_data`, value: { attached_characters: [] } } as Change);
  logPlayer(env, player, `UNLEASH THE LIONS: ${baseName} splits into ${newIds.length + 1} one-model units (${[unitId, ...newIds].join(', ')})`);
  if (sharePoints && Object.hasOwn(meta, 'points')) log(env, `UNLEASH THE LIONS: ${totalPts} pts shared — ${share} per split unit, ${totalPts - share * (aliveIdx.length - 1)} on ${unitId} (SIM-1 fixed)`);
  return diffs;
}

// ===========================================================================
// Effect consumers
// ===========================================================================

/** FURY OF THE EMPEROR +2, GRAVIMETRIC GRENADE -1, INEXORABLE drops the harmful part; returns the total to add. */
export function chargeRollModifier(env: HookEnv, u: Dict, baseBonus: number): number {
  const flags = flagsOf(u);
  let plus = Math.max(0, baseBonus);
  let minus = Math.min(0, baseBonus);
  if (gint(flags[FLAG_FURY] ?? 0, 0) > 0) plus += gint(flags[FLAG_FURY] ?? 0, 0);
  if (gint(flags[FLAG_GRAV_ON_ENEMY] ?? 0, 0) > 0) minus -= 1;
  if (minus < 0 && gbool(flags.cus11e_inexorable ?? false)) {
    log(env, `INEXORABLE: ${gds(u.id ?? '?')} ignores a ${minus} charge-roll penalty`);
    minus = 0;
  }
  return plus + minus;
}

export const custodesCodexOther: CodexStratagemGroup = {
  name: 'CustodesCodexOther',
  ids: IDS,
  implemented: IMPLEMENTED,
  // Every row this group's rule functions answer (all of Godot's IMPLEMENTED; the stratagem goldens cover each).
  // Written out, not IDS: a row added to IDS later is unported until it is listed here (dispatcher guard).
  ported: ["fury-of-the-emperor-lions-of-the-emperor", "unleash-the-lions-lions-of-the-emperor", "gravimetric-grenade-solar-watch", "selfless-service-emissaries-imperatus", "superhuman-focus-guardians-of-the-throne", "superhuman-focus-emperors-chosen", "victory-before-death-grav-assault-force", "gilded-champion-auric-champions"],
  aiKind: AI_KIND,
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  allowsBattleShockedTarget,
  aiScore,
};
