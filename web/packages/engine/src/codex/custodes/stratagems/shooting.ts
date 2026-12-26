// CustodesCodexShooting.gd (591 lines): the SHOOTING group (own-turn Shooting
// windows and the reactive "an enemy unit targets your unit" windows):
// handler API (:88-257), targets / checks (:264-409), effect consumers
// (:421-591).

import type { Change } from '../../../core/diff.ts';
import { applyStateChanges } from '../../../core/diff.ts';
import type { Tx } from '../../../core/tx.ts';
import { godotDefect } from '../../../engine/defects.ts';
import { queueAttackSpend } from '../../../attack/spend-queue.ts';
import { inPlaceDiffs, inPlaceDiffsOn } from '../../common.ts';
import type { CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import type { HookEnv } from '../../hooks.ts';
import { canUseStratagem } from '../../../stratagems/validate.ts';
import { getFactionStratagemsForPlayer } from '../../../stratagems/registry.ts';
import {
  KW_CUSTODES,
  arrOr,
  attachedGroupIds,
  clampf,
  ctxHeads,
  dictOr,
  eraseFlags,
  flagsOf,
  gbool,
  gds,
  gint,
  groupDistanceInches,
  groupHasKeyword,
  groupLabel,
  groupPoints,
  groupUnion,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  isBattleShocked,
  isOnBattlefield,
  logError,
  logInfo,
  logPlayerEntry,
  nearestEnemyInches,
  setFlagDiffs,
  targetEntry,
  unit,
  unitName,
  units,
} from './common.ts';
import type { Dict } from './common.ts';
import { custodesStratagemDeps } from './deps.ts';

export const IDS = [
  'psy-chaff-volley-null-maiden-vigil',
  'purgation-sweep-null-maiden-vigil',
  'prime-target-guardians-of-the-throne',
  'tip-of-the-talon-aquilan-shield',
  'advanced-stabilisers-grav-assault-force',
  'inevitable-annihilation-grav-assault-force',
  'vigil-unending-lions-of-the-emperor',
  'in-auramite-clad-guardians-of-the-throne',
  'in-auramite-clad-emperors-chosen',
] as const;

export const IMPLEMENTED: { readonly [k: string]: boolean } = Object.fromEntries(IDS.map((i) => [i, true]));

export const AI_KIND: { readonly [k: string]: string } = {
  'psy-chaff-volley-null-maiden-vigil': 'offensive',
  'purgation-sweep-null-maiden-vigil': 'offensive',
  'prime-target-guardians-of-the-throne': 'offensive',
  'tip-of-the-talon-aquilan-shield': 'offensive',
  'advanced-stabilisers-grav-assault-force': 'utility',
  'inevitable-annihilation-grav-assault-force': 'offensive',
  'vigil-unending-lions-of-the-emperor': 'defensive',
  'in-auramite-clad-guardians-of-the-throne': 'defensive',
  'in-auramite-clad-emperors-chosen': 'defensive',
};

export const W_HAS_SHOT = 'unit_has_shot';
export const W_SELECTED_TO_SHOOT = 'unit_selected_to_shoot';
export const W_TARGETS_SHOOTING = 'enemy_targets_unit_shooting';
export const W_TARGETS_FIGHT = 'enemy_targets_unit_fight';

export const FLAG_PROSECUTED = 'cus11e_prosecuted';
export const FLAG_PSY_CHAFF_TARGET = 'cus11e_psy_chaff_target';
export const FLAG_PURGATION = 'cus11e_purgation_sweep';
export const PS_PLUS_ONE = 'plus_one';
export const PS_PLUS_TWO = 'plus_two_psyker';
export const FLAG_PRIME_TARGET = 'cus11e_prime_target';
export const FLAG_TIP_OF_THE_TALON = 'cus11e_tip_of_the_talon';
export const FLAG_ADVANCED_STABILISERS = 'cus11e_advanced_stabilisers';
export const FLAG_INEVITABLE = 'cus11e_inevitable_annihilation';
export const FLAG_VIGIL = 'cus11e_vigil_unending';
export const FLAG_AURAMITE = 'cus11e_in_auramite_clad';
export const FLAG_MINUS_DAMAGE = 'effect_minus_damage';

const TIP_OF_THE_TALON_RANGE_IN = 9.0;

const csvOf = (strat: Dict): string => gstr(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const OK = (): CodexValidation => ({ ok: true, reason: '' });
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

function log(env: HookEnv, msg: string): void {
  logInfo(env, '[CustodesCodexShooting] ' + msg);
}

/** CustodesCodexShooting._log(player, msg): the module's log_info line + the player's Game Log entry. */
function logPlayer(env: HookEnv, player: number, msg: string): void {
  logPlayerEntry(env, player, '[CustodesCodexShooting] ' + msg, msg);
}

// ===========================================================================
// Handler API
// ===========================================================================

export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = csvOf(strat);
  const out: Dict[] = [];
  for (const uid of candidates(env.state, csv, player, windowId, ctx)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    out.push(targetEntry(env.state, uid, entryExtra(env.state, csv, uid, ctx)));
  }
  return out;
}

export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const csv = csvOf(strat);
  if (!(IMPLEMENTED[csv] ?? false)) return no(`${gds(strat.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') return no(`${gds(strat.name ?? '?')} needs a target unit`);
  const c = check(env, csv, player, targetUnitId, gstr(ctx.window_id ?? ''), ctx);
  if (!c.ok) return c;
  if (csv === 'psy-chaff-volley-null-maiden-vigil') {
    const sec = gstr(ctx.secondary_id ?? '');
    if (sec !== '' && !hitEnemyHeads(env.state, player, ctx).includes(sec)) return no(`PSY-CHAFF VOLLEY: ${unitName(env.state, sec)} was not hit by those attacks`);
  }
  return c;
}

export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] {
  const s = env.state;
  const csv = csvOf(strat);
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case 'psy-chaff-volley-null-maiden-vigil': {
      const hit = hitEnemyHeads(s, player, ctx);
      let enemy = gstr(ctx.secondary_id ?? '');
      if (enemy === '' && hit.length > 0) enemy = hit[0];
      if (enemy === '' || !hit.includes(enemy)) {
        logError(env, `CustodesCodexShooting: PSY-CHAFF VOLLEY — no enemy unit hit by ${head}'s attacks (${gds(hit)}); nothing prosecuted`);
        return [];
      }
      const d = setFlagDiffs(attachedGroupIds(s, enemy), FLAG_PROSECUTED, player);
      d.push(...setFlagDiffs(group, FLAG_PSY_CHAFF_TARGET, enemy));
      logPlayer(env, player, `PSY-CHAFF VOLLEY: ${groupLabel(s, enemy)} is prosecuted until the end of the turn — attacks that target it have +1 AP`);
      return d;
    }
    case 'purgation-sweep-null-maiden-vigil': {
      let v = gstr(ctx.variant_id ?? PS_PLUS_ONE);
      if (v !== PS_PLUS_TWO) v = PS_PLUS_ONE;
      logPlayer(env, player, `PURGATION SWEEP: ${label}'s [TORRENT] attacks have ${v === PS_PLUS_ONE ? '+1 A' : '+2 A against a PSYKER / battle-shocked target'}`);
      return setFlagDiffs(group, FLAG_PURGATION, v);
    }
    case 'prime-target-guardians-of-the-throne':
      logPlayer(env, player, `PRIME TARGET: ${label}'s ranged attacks can re-roll one hit roll, one wound roll and one damage roll`);
      return group.map((gid) => ({ op: 'set', path: `units.${gid}.flags.${FLAG_PRIME_TARGET}`, value: { hit: true, wound: true, damage: true } }) as Change);
    case 'tip-of-the-talon-aquilan-shield':
      logPlayer(env, player, `TIP OF THE TALON: ${label}'s ranged attacks that target an enemy unit within 9" have +1 S`);
      return setFlagDiffs(group, FLAG_TIP_OF_THE_TALON, true);
    case 'advanced-stabilisers-grav-assault-force':
      logPlayer(env, player, `ADVANCED STABILISERS: ${label}'s ranged attacks have [ASSAULT]`);
      return setFlagDiffs(group, FLAG_ADVANCED_STABILISERS, true);
    case 'inevitable-annihilation-grav-assault-force':
      logPlayer(env, player, `INEVITABLE ANNIHILATION: ${label} ignores modifiers to its BS and hit rolls`);
      return setFlagDiffs(group, FLAG_INEVITABLE, true);
    case 'vigil-unending-lions-of-the-emperor': {
      const attackers = attachedGroupIds(s, gstr(ctx.attacker_unit_id ?? ''));
      const vd: Change[] = [];
      for (const gid of group) {
        const prev = gint(flagsOf(unit(s, gid))[FLAG_MINUS_DAMAGE] ?? 0, 0);
        vd.push({ op: 'set', path: `units.${gid}.flags.${FLAG_MINUS_DAMAGE}`, value: prev + 1 } as Change);
        vd.push({ op: 'set', path: `units.${gid}.flags.${FLAG_VIGIL}`, value: { attackers: [...attackers], prev } } as Change);
      }
      logPlayer(env, player, `VIGIL UNENDING: attacks that target ${label} have -1 D until ${unitName(s, gstr(ctx.attacker_unit_id ?? ''))} has attacked`);
      return vd;
    }
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen': {
      const atk = attachedGroupIds(s, gstr(ctx.attacker_unit_id ?? ''));
      logPlayer(env, player, `IN AURAMITE CLAD: attacks that target ${label} have -1 AP until ${unitName(s, gstr(ctx.attacker_unit_id ?? ''))} has attacked`);
      return group.map((gid) => ({ op: 'set', path: `units.${gid}.flags.${FLAG_AURAMITE}`, value: { attackers: [...atk] } }) as Change);
    }
  }
  logError(env, `CustodesCodexShooting: apply() called for unimplemented ${csv}`);
  return [];
}

export function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const csv = csvOf(strat);
  const group = attachedGroupIds(env.state, unitId);
  const diffs = inPlaceDiffs(env.state, (work) => {
    const all = units(work);
    switch (csv) {
      case 'psy-chaff-volley-null-maiden-vigil':
        for (const gid of group) {
          const f = dictOr(dictOr(all[gid]).flags);
          const enemy = gstr(f[FLAG_PSY_CHAFF_TARGET] ?? '');
          if (enemy !== '') eraseFlags(work, attachedGroupIds(work, enemy), [FLAG_PROSECUTED]);
          delete f[FLAG_PSY_CHAFF_TARGET];
        }
        break;
      case 'purgation-sweep-null-maiden-vigil': eraseFlags(work, group, [FLAG_PURGATION]); break;
      case 'prime-target-guardians-of-the-throne': eraseFlags(work, group, [FLAG_PRIME_TARGET]); break;
      case 'tip-of-the-talon-aquilan-shield': eraseFlags(work, group, [FLAG_TIP_OF_THE_TALON]); break;
      case 'advanced-stabilisers-grav-assault-force': eraseFlags(work, group, [FLAG_ADVANCED_STABILISERS]); break;
      case 'inevitable-annihilation-grav-assault-force': eraseFlags(work, group, [FLAG_INEVITABLE]); break;
      case 'vigil-unending-lions-of-the-emperor':
        for (const gid of group) endVigil(work, gid);
        break;
      case 'in-auramite-clad-guardians-of-the-throne':
      case 'in-auramite-clad-emperors-chosen':
        eraseFlags(work, group, [FLAG_AURAMITE]);
        break;
    }
  });
  logInfo(env, `CustodesCodexShooting: ${gds(strat.name ?? csv)} expired on ${gds(group)}`);
  return diffs;
}

/** VIGIL UNENDING over on one component (in place on `work`): hand back the -1 D it added. */
function endVigil(work: Dict, unitId: string): void {
  const u = unit(work, unitId);
  if (Object.keys(u).length === 0 || !Object.hasOwn(flagsOf(u), FLAG_VIGIL)) return;
  const flags = u.flags as Dict;
  const marker = flags[FLAG_VIGIL];
  const prev = isDict(marker) ? gint(marker.prev ?? 0, 0) : 0;
  const cur = gint(flags[FLAG_MINUS_DAMAGE] ?? 0, 0);
  const restored = Math.max(prev, cur - 1);
  if (restored <= 0) delete flags[FLAG_MINUS_DAMAGE];
  else flags[FLAG_MINUS_DAMAGE] = restored;
  delete flags[FLAG_VIGIL];
}

export function variantCpCost(): number {
  return -1;
}

export function variantLabel(strat: Dict, variantId: string): string {
  if (csvOf(strat) === 'purgation-sweep-null-maiden-vigil') return variantId !== PS_PLUS_TWO ? '+1 A' : '+2 A vs PSYKER / battle-shocked';
  return '';
}

export function allowsBattleShockedTarget(): boolean {
  return false;
}

export function aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, _windowId: string, ctx: Dict): number {
  const s = env.state;
  const uid = headId(s, targetUnitId);
  switch (csvOf(strat)) {
    case 'psy-chaff-volley-null-maiden-vigil':
      return hitEnemyHeads(s, player, ctx).length > 0 ? 2.2 : 0.0;
    case 'purgation-sweep-null-maiden-vigil':
      return nearestEnemyInches(s, groupUnion(s, uid)) <= 12.0 ? 2.0 : 0.0;
    case 'prime-target-guardians-of-the-throne':
      return nearestEnemyInches(s, groupUnion(s, uid)) <= 24.0 ? 2.0 : 0.0;
    case 'tip-of-the-talon-aquilan-shield':
      return nearestEnemyInches(s, groupUnion(s, uid)) <= TIP_OF_THE_TALON_RANGE_IN ? 2.2 : 0.0;
    case 'advanced-stabilisers-grav-assault-force':
      return gbool(flagsOf(unit(s, uid)).advanced ?? false) ? 2.5 : 0.0;
    case 'inevitable-annihilation-grav-assault-force':
      return nearestEnemyInches(s, groupUnion(s, uid)) > 18.0 ? 2.0 : 0.0;
    case 'vigil-unending-lions-of-the-emperor':
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen':
      return clampf(groupPoints(s, uid) / 120.0, 0.0, 4.0);
  }
  return 0.0;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

function candidates(s: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  switch (csv) {
    case 'psy-chaff-volley-null-maiden-vigil':
      return windowId === W_HAS_SHOT ? [headId(s, gstr(ctx.unit_id ?? ''))] : [];
    case 'purgation-sweep-null-maiden-vigil':
    case 'prime-target-guardians-of-the-throne':
    case 'tip-of-the-talon-aquilan-shield':
    case 'advanced-stabilisers-grav-assault-force':
    case 'inevitable-annihilation-grav-assault-force':
      return windowId === W_SELECTED_TO_SHOOT ? [headId(s, gstr(ctx.unit_id ?? ''))] : [];
    case 'vigil-unending-lions-of-the-emperor':
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen': {
      if (windowId !== W_TARGETS_SHOOTING && windowId !== W_TARGETS_FIGHT) return [];
      const out: string[] = [];
      for (const tid of arrOr(ctx.target_unit_ids ?? [])) {
        const h = headId(s, gstr(tid));
        if (!out.includes(h) && gint(unit(s, h).owner, 0) === player) out.push(h);
      }
      return out;
    }
  }
  return [];
}

function entryExtra(s: Dict, csv: string, unitId: string, ctx: Dict): Dict {
  switch (csv) {
    case 'purgation-sweep-null-maiden-vigil':
      return {
        require_variant: true,
        ai_variant: PS_PLUS_ONE,
        variants: [
          { id: PS_PLUS_ONE, label: '+1 A', cp_cost: 1 },
          { id: PS_PLUS_TWO, label: 'Or: +2 A if those attacks target a PSYKER / battle-shocked unit', cp_cost: 1 },
        ],
      };
    case 'psy-chaff-volley-null-maiden-vigil': {
      const player = gint(unit(s, unitId).owner, 0);
      const opts = hitEnemyHeads(s, player, ctx).map((eid) => ({ id: eid, label: groupLabel(s, eid) }));
      return { secondary: { kind: 'unit', prompt: 'PSY-CHAFF VOLLEY: select one enemy unit hit by those attacks — it is prosecuted (+1 AP) until the end of the turn', options: opts } };
    }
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
  if (!isOnBattlefield(u)) return no(`${name}: ${unitName(s, uid)} is not on the battlefield`);
  switch (csv) {
    case 'psy-chaff-volley-null-maiden-vigil':
      if (windowId !== '' && windowId !== W_HAS_SHOT) return no(`${name} is used when a PROSECUTOR SQUAD unit has shot`);
      if (!groupHasKeyword(s, uid, 'PROSECUTOR SQUAD')) return no(`${name} can only target a PROSECUTOR SQUAD unit`);
      if (hitEnemyHeads(s, player, ctx).length === 0) return no(`${name}: those attacks hit no enemy unit`);
      break;
    case 'purgation-sweep-null-maiden-vigil':
      if (windowId !== '' && windowId !== W_SELECTED_TO_SHOOT) return no(`${name} is used when a WITCHSEEKER SQUAD unit is selected to shoot`);
      if (!groupHasKeyword(s, uid, 'WITCHSEEKER SQUAD')) return no(`${name} can only target a WITCHSEEKER SQUAD unit`);
      if (!hasTorrentWeapon(env, uid)) return no(`${name}: ${unitName(s, uid)} has no [TORRENT] weapon`);
      break;
    case 'prime-target-guardians-of-the-throne':
    case 'tip-of-the-talon-aquilan-shield':
      if (windowId !== '' && windowId !== W_SELECTED_TO_SHOOT) return no(`${name} is used when an ADEPTUS CUSTODES unit is selected to shoot`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    case 'advanced-stabilisers-grav-assault-force':
    case 'inevitable-annihilation-grav-assault-force':
      if (windowId !== '' && windowId !== W_SELECTED_TO_SHOOT) return no(`${name} is used when a GRAV-ASSAULT unit is selected to shoot`);
      if (!groupHasKeyword(s, uid, 'GRAV-ASSAULT')) return no(`${name} can only target a GRAV-ASSAULT unit`);
      break;
    case 'vigil-unending-lions-of-the-emperor':
      if (windowId !== '' && windowId !== W_TARGETS_SHOOTING && windowId !== W_TARGETS_FIGHT) return no(`${name} is used when an enemy unit targets one of your TERMINATOR units`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'TERMINATOR'))) return no(`${name} can only target an ADEPTUS CUSTODES TERMINATOR unit`);
      if (windowId !== '' && !ctxHeads(s, ctx.target_unit_ids ?? []).includes(uid)) return no(`${name}: ${unitName(s, uid)} is not a target of that enemy unit's attacks`);
      break;
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen':
      if (windowId !== '' && windowId !== W_TARGETS_SHOOTING && windowId !== W_TARGETS_FIGHT) return no(`${name} is used when an enemy unit targets one of your ADEPTUS CUSTODES units`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (groupHasKeyword(s, uid, 'CUSTODIAN WARDENS')) return no(`${name} cannot target a CUSTODIAN WARDENS unit`);
      if (windowId !== '' && !ctxHeads(s, ctx.target_unit_ids ?? []).includes(uid)) return no(`${name}: ${unitName(s, uid)} is not a target of that enemy unit's attacks`);
      break;
    default:
      return no(`${name} is not yet mechanically implemented`);
  }
  return OK();
}

export function displayName(csv: string): string {
  switch (csv) {
    case 'psy-chaff-volley-null-maiden-vigil': return 'PSY-CHAFF VOLLEY';
    case 'purgation-sweep-null-maiden-vigil': return 'PURGATION SWEEP';
    case 'prime-target-guardians-of-the-throne': return 'PRIME TARGET';
    case 'tip-of-the-talon-aquilan-shield': return 'TIP OF THE TALON';
    case 'advanced-stabilisers-grav-assault-force': return 'ADVANCED STABILISERS';
    case 'inevitable-annihilation-grav-assault-force': return 'INEVITABLE ANNIHILATION';
    case 'vigil-unending-lions-of-the-emperor': return 'VIGIL UNENDING';
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen':
      return 'IN AURAMITE CLAD';
  }
  return csv;
}

/** Enemy units (heads) the shot hit: ctx.hit_unit_ids of the post-shot window. */
export function hitEnemyHeads(s: Dict, player: number, ctx: Dict): string[] {
  const out: string[] = [];
  for (const tid of arrOr(ctx.hit_unit_ids ?? [])) {
    const h = headId(s, gstr(tid));
    const hu = unit(s, h);
    if (Object.keys(hu).length === 0 || gint(hu.owner, 0) === player || out.includes(h)) continue;
    if (!isAlive(hu)) continue;
    out.push(h);
  }
  return out;
}

function hasTorrentWeapon(env: HookEnv, unitId: string): boolean {
  const deps = custodesStratagemDeps(env.ctx);
  for (const gid of attachedGroupIds(env.state, unitId)) {
    const weapons = deps.get_unit_weapons(env, gid, env.state);
    for (const mid of Object.keys(weapons)) for (const wid of weapons[mid]) if (deps.is_torrent_weapon(env, gstr(wid), env.state)) return true;
  }
  return false;
}

// ===========================================================================
// Effect consumers (CustodesCodex11e engine hooks)
// ===========================================================================

/** AP of one batch: +1 AP vs a prosecuted unit, then -1 AP vs IN AURAMITE CLAD (signed 11e AP). */
export function modifyAp(env: HookEnv, ap: number, target: Dict): number {
  const flags = flagsOf(target);
  let out = ap;
  if (gint(flags[FLAG_PROSECUTED] ?? 0, 0) > 0) {
    out = out > 0 ? out + 1 : out - 1;
    log(env, `PSY-CHAFF VOLLEY: ${gds(target.id ?? '?')} is prosecuted — AP ${ap} -> ${out}`);
  }
  if (Object.hasOwn(flags, FLAG_AURAMITE) && out !== 0) {
    const before = out;
    out = out > 0 ? Math.max(0, out - 1) : Math.min(0, out + 1);
    log(env, `IN AURAMITE CLAD: attacks that target ${gds(target.id ?? '?')} have -1 AP (${before} -> ${out})`);
  }
  return out;
}

export function hitRollEffects(out: { ignore_minus: boolean; sources: string[] }, attacker: Dict, isMelee: boolean): void {
  if (!isMelee && gbool(flagsOf(attacker)[FLAG_INEVITABLE] ?? false)) {
    out.ignore_minus = true;
    out.sources.push('Inevitable Annihilation');
  }
}

export function ignoresBsWorsening(attacker: Dict, isMelee: boolean): boolean {
  return !isMelee && gbool(flagsOf(attacker)[FLAG_INEVITABLE] ?? false);
}

/** Remove the harmful BS / hit-roll entries of an 11e ModifierStack (in place). Returns the sources removed. */
export function filterHitStack(env: HookEnv, attacker: Dict, stack: unknown, isMelee: boolean): string[] {
  const removed: string[] = [];
  if (stack === null || stack === undefined || !ignoresBsWorsening(attacker, isMelee)) return removed;
  const st = stack as { entries: Dict[] };
  const kept: Dict[] = [];
  for (const e of st.entries) {
    const t = gstr(e.type ?? '');
    const v = gint(e.value ?? 0, 0);
    if ((t === 'bs' && v > 0) || (t === 'hit_roll' && v < 0)) removed.push(gstr(e.source ?? t));
    else kept.push(e);
  }
  st.entries = kept;
  if (removed.length > 0) log(env, `INEVITABLE ANNIHILATION: ignoring ${gds(removed)} for ${gds(attacker.id ?? '?')}`);
  return removed;
}

/** PURGATION SWEEP: per-model +A for [TORRENT] weapons. */
export function bonusRangedAttacksPerModel(s: Dict, attacker: Dict, target: Dict, isTorrent: boolean): number {
  if (!isTorrent) return 0;
  switch (gstr(flagsOf(attacker)[FLAG_PURGATION] ?? '')) {
    case PS_PLUS_ONE:
      return 1;
    case PS_PLUS_TWO: {
      const th = headId(s, gstr(target.id ?? ''));
      if (groupHasKeyword(s, th, 'PSYKER') || hasKeyword(target, 'PSYKER') || isBattleShocked(target) || isBattleShocked(unit(s, th))) return 2;
    }
  }
  return 0;
}

/** TIP OF THE TALON: +1 S vs a target within 9". */
export function rangedStrengthBonus(s: Dict, attacker: Dict, target: Dict): number {
  if (!gbool(flagsOf(attacker)[FLAG_TIP_OF_THE_TALON] ?? false)) return 0;
  const a = headId(s, gstr(attacker.id ?? ''));
  const t = headId(s, gstr(target.id ?? ''));
  return groupDistanceInches(s, a, t) <= TIP_OF_THE_TALON_RANGE_IN + 0.001 ? 1 : 0;
}

/**
 * An attacker dict whose PRIME TARGET spend was written through the applier after it stopped being the
 * live unit (copy-on-write of an owned unit): the state it now has, so the attack that holds it sees the
 * re-roll spent, as Godot's in-place write does.
 */
const SPENT_PRIME_TARGET = new WeakMap<object, Dict>();

function primeTargetOf(attacker: Dict): unknown {
  return SPENT_PRIME_TARGET.get(attacker) ?? flagsOf(attacker)[FLAG_PRIME_TARGET];
}

export function singleRerollAvailable(attacker: Dict, stage: string, isMelee: boolean): boolean {
  if (isMelee) return false;
  const pt = primeTargetOf(attacker);
  return isDict(pt) && gbool(pt[stage] ?? false);
}

export function singleRerollSpendDiffs(s: Dict, attackerId: string, stage: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of attachedGroupIds(s, attackerId)) {
    const pt = flagsOf(unit(s, gid))[FLAG_PRIME_TARGET];
    if (!isDict(pt)) continue;
    diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_PRIME_TARGET}`, value: { ...pt, [stage]: false } } as Change);
  }
  return diffs;
}

/** SMAbilitiesC F_AQUILON: the Aquilon Optics per-phase ledger the projection folds the grant's spends into. */
const SM_AQUILON_LEDGER = 'sm11e_abc_aquilon';

/**
 * The Aquilon Optics spend of `stage` as key-level diffs on every component of the attacker's live Attached
 * unit: the projected grant and the ledger (so undo restores both; two stages spent in one attack compose).
 */
export function aquilonSpendDiffs(s: Dict, attackerId: string, stage: string): Change[] {
  const diffs: Change[] = [];
  const ids = attachedGroupIds(s, attackerId);
  if (!ids.includes(attackerId)) ids.push(attackerId);
  for (const gid of ids) {
    const f = flagsOf(unit(s, gid));
    if (isDict(f[FLAG_PRIME_TARGET])) diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_PRIME_TARGET}.${stage}`, value: false } as Change);
    if (isDict(f[SM_AQUILON_LEDGER])) diffs.push({ op: 'set', path: `units.${gid}.flags.${SM_AQUILON_LEDGER}.${stage}`, value: false } as Change);
  }
  return diffs;
}

/**
 * The dispatch's transaction while the Shooting phase processes an action (phases/shooting/index.ts executeAction): the
 * attack envs carry no tx, and the fixed PRIME TARGET spend (Z4-1) is recorded through it.
 */
const SPEND_TX = new WeakMap<object, Tx>();

/** Run `fn` with `tx` as the dispatch transaction a PRIME TARGET spend is recorded through (fixed mode, Z4-1). */
export function withSingleRerollSpendTx<T>(ctx: object, tx: Tx, fn: () => T): T {
  const prev = SPEND_TX.get(ctx);
  SPEND_TX.set(ctx, tx);
  try {
    return fn();
  } finally {
    if (prev !== undefined) SPEND_TX.set(ctx, prev);
    else SPEND_TX.delete(ctx);
  }
}

/**
 * PRIME TARGET automatic use: take the single re-roll of `stage` if unused.
 * GODOT DEFECT Z4-1 (copied): Godot marks it spent IN PLACE on the attacker
 * dict and, when that dict is the live unit (is_same), on every component of
 * the live Attached unit, with no diff (CustodesCodexShooting.gd:520-536).
 * Fixed (RULES.md:158 "Re-roll one hit roll. Re-roll one wound roll. Re-roll one damage roll."): the spend is a change
 * of the dispatch (a recorded 'mid_action' batch, undone with the action), and it reaches the live unit when the attack
 * resolves on a board copy (the damage roll), so the once-only limit holds for the rest of the phase.
 */
export function takeSingleReroll(env: HookEnv, attacker: Dict, stage: string): boolean {
  if (!singleRerollAvailable(attacker, stage, false)) return false;
  const uid = gstr(attacker.id ?? '');
  const pt = { ...dictOr(primeTargetOf(attacker)), [stage]: false };
  // GODOT DEFECT Z5-C1 fixed (!godotDefect): the Aquilon Optics grant (SMAbilitiesC._aquilon_project) is spent
  // as diffs the attack pipeline applies (attack/spend-queue.ts), so the spend survives an attack on a board
  // copy and undo / a net peer see it. The attacker dict this attack holds reads the spend at once.
  if (gbool(pt.sm11e_aquilon ?? false) && !godotDefect(env.ctx, 'Z5-C1')) {
    queueAttackSpend(env, aquilonSpendDiffs(env.state, uid, stage));
    if (unit(env.state, uid) === attacker) SPENT_PRIME_TARGET.set(attacker, pt);
    else attacker.flags = { ...flagsOf(attacker), [FLAG_PRIME_TARGET]: pt };
    log(env, `PRIME TARGET: ${uid} uses its single ${stage} re-roll`);
    return true;
  }
  const tx = SPEND_TX.get(env.ctx);
  if (tx !== undefined && !godotDefect(env.ctx, 'Z4-1')) { // GODOT DEFECT Z4-1 fixed
    // the live unit's spend, through the dispatch (every component of its Attached unit holding the grant)
    const liveDiffs = singleRerollSpendDiffs(tx.state, uid, stage);
    if (liveDiffs.length > 0) tx.apply('mid_action', liveDiffs);
    // the attack's own board copy (the damage roll's work board) reads the spend too, as before
    if (env.state !== tx.state && unit(env.state, uid) === attacker) applyStateChanges(env.state, singleRerollSpendDiffs(env.state, uid, stage));
    // a reference that is no longer the stored unit (copied on write, or a detached dict) still reads it spent
    if (unit(env.state, uid) !== attacker) SPENT_PRIME_TARGET.set(attacker, pt);
    log(env, `PRIME TARGET: ${uid} uses its single ${stage} re-roll`);
    return true;
  }
  if (unit(env.state, uid) === attacker) {
    // The live unit: every component of the live Attached unit (the attacker is one), written through the
    // applier (C1's owned-values rule: copy on write, never into a stored value) and, as in Godot, as no diff.
    const pokes: Change[] = [];
    for (const gid of attachedGroupIds(env.state, uid)) {
      const lpt = flagsOf(unit(env.state, gid))[FLAG_PRIME_TARGET];
      if (isDict(lpt)) pokes.push({ op: 'set', path: `units.${gid}.flags.${FLAG_PRIME_TARGET}`, value: { ...lpt, [stage]: false } } as Change);
    }
    if (!pokes.some((c) => c.path === `units.${uid}.flags.${FLAG_PRIME_TARGET}`)) pokes.push({ op: 'set', path: `units.${uid}.flags.${FLAG_PRIME_TARGET}`, value: pt } as Change);
    applyStateChanges(env.state, pokes);
    // copied on write: the attack's reference still reads the spend (Godot's dict is the live one)
    if (unit(env.state, uid) !== attacker) SPENT_PRIME_TARGET.set(attacker, pt);
  } else {
    // a detached attacker dict (the attack's own copy): a flags dict of its own, not one it shares
    attacker.flags = { ...flagsOf(attacker), [FLAG_PRIME_TARGET]: pt };
  }
  log(env, `PRIME TARGET: ${uid} uses its single ${stage} re-roll`);
  return true;
}

/** ADVANCED STABILISERS: an Advanced GRAV-ASSAULT unit may be selected to shoot while the stratagem could make it [ASSAULT]. */
export function maySelectAdvancedUnitToShoot(env: HookEnv, u: Dict): boolean {
  if (!gbool(flagsOf(u).advanced ?? false)) return false;
  const uid = gstr(u.id ?? '');
  if (!groupHasKeyword(env.state, uid, 'GRAV-ASSAULT')) return false;
  if (gbool(flagsOf(u)[FLAG_ADVANCED_STABILISERS] ?? false)) return true;
  const player = gint(u.owner, 0);
  for (const st of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (gstr(st.csv_id ?? '') !== 'advanced-stabilisers-grav-assault-force') continue;
    const chk = canUseStratagem(env.ctx, env.state, player, gstr(st.id ?? ''), headId(env.state, uid), { window_id: W_SELECTED_TO_SHOOT });
    return gbool(chk.can_use);
  }
  return false;
}

export function grantsRangedAssault(u: Dict): boolean {
  return gbool(flagsOf(u)[FLAG_ADVANCED_STABILISERS] ?? false);
}

/** VIGIL UNENDING / IN AURAMITE CLAD waiting for this attacker end (diffs of Godot's in-place writes). */
export function onUnitHasAttacked(env: HookEnv, attackerId: string): Change[] {
  if (attackerId === '') return [];
  // Perf: only a unit holding one of the two markers can be written (copy + diff only those; none: nothing to do).
  const touch = markerHolders(env.state);
  if (touch.size === 0) return [];
  return inPlaceDiffsOn(env.state, touch, (work) => onUnitHasAttackedInPlace(env, attackerId, work));
}

/** onUnitHasAttacked's in-place body (on a working copy of the units). */
export function onUnitHasAttackedInPlace(env: HookEnv, attackerId: string, work: Dict): void {
  const attackers = attachedGroupIds(env.state, attackerId);
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    for (const fname of [FLAG_VIGIL, FLAG_AURAMITE]) {
      const m = flags[fname];
      if (!isDict(m)) continue;
      let hit = false;
      for (const a of arrOr(m.attackers)) if (attackers.includes(gstr(a))) hit = true;
      if (!hit) continue;
      if (fname === FLAG_VIGIL) {
        endVigil(work, uid);
        log(env, `VIGIL UNENDING on ${uid} ended — ${attackerId} has attacked`);
      } else {
        delete flags[FLAG_AURAMITE];
        log(env, `IN AURAMITE CLAD on ${uid} ended — ${attackerId} has attacked`);
      }
    }
  }
}

export function markerHolders(state: Dict): Set<string> {
  const out = new Set<string>();
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (Object.hasOwn(flags, FLAG_VIGIL) || Object.hasOwn(flags, FLAG_AURAMITE)) out.add(uid);
  }
  return out;
}

export const custodesCodexShooting: CodexStratagemGroup = {
  name: 'CustodesCodexShooting',
  ids: IDS,
  implemented: IMPLEMENTED,
  // Every row this group's rule functions answer (all of Godot's IMPLEMENTED; the stratagem goldens cover each).
  // Written out, not IDS: a row added to IDS later is unported until it is listed here (dispatcher guard).
  ported: ["psy-chaff-volley-null-maiden-vigil", "purgation-sweep-null-maiden-vigil", "prime-target-guardians-of-the-throne", "tip-of-the-talon-aquilan-shield", "advanced-stabilisers-grav-assault-force", "inevitable-annihilation-grav-assault-force", "vigil-unending-lions-of-the-emperor", "in-auramite-clad-guardians-of-the-throne", "in-auramite-clad-emperors-chosen"],
  aiKind: AI_KIND,
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  variantLabel,
  allowsBattleShockedTarget,
  aiScore,
};
