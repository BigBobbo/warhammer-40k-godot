// CustodesDetachments.gd (1220 lines) — the 13 Codex: Adeptus Custodes (11e)
// detachment rules (WP-C46), each Shield Host's Favoured Ka'tah additional
// effect, and the façade the engine hooks call for the enhancements
// (enhancements.ts). Checklist 3.3.
//
// Godot's static `_magna_used` ledger lives in state.phase_state.codex.magna_used
// (codex/ledgers.ts); its on_phase_end is in index.ts (session U).

import type { Change } from '../../core/diff.ts';
import type { HookEnv } from '../hooks.ts';
import { playerDetachmentKeys } from '../../data/army/army-detachments.ts';
import { detKey } from '../../data/army/godot.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { toInt } from '../../compat/strings.ts';
import { ledgerHas, ledgerSetDiffs } from '../ledgers.ts';
import { activePlayer, attachedGroupIds, currentPhase, gbool, gint, gstr, hasKeyword, headId, isAlive, isOnBattlefieldPlaced, setFlagDiffs, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { arrOr, dictOr, engagedEnemyIds, gdFormat, isAttachedTo, isDict, isEngaged, gameLog, logError, logInfo, modelInObjRange, nearestEnemyInches, objectives } from './common.ts';
import type { Scratch } from './common.ts';
import * as E from './enhancements.ts';
import { forcedBattleShock, groupUnits, stamp } from './enhancements.ts';

export const GUARDIANS = 'guardians of the throne';
export const AQUILAN = 'aquilan shield';
export const DREAD_HOST = 'dread host';
export const EMPERORS_CHOSEN = "emperor's chosen";
export const EMISSARIES = 'emissaries imperatus';
export const SHADOWKEEPERS = 'shadowkeepers';
export const SOLAR_WATCH = 'solar watch';
export const HONOURED = 'honoured companions';
export const AURIC_CHAMPIONS = 'auric champions';
export const LIONS = 'lions of the emperor';
export const MORITOI = 'might of the moritoi';
export const GRAV_ASSAULT = 'grav-assault force';
export const NULL_MAIDEN = 'null maiden vigil';

export const RULE_NAMES: { readonly [det: string]: string } = Object.freeze({
  [GUARDIANS]: 'Martial Mastery',
  [AQUILAN]: 'Gilded Guardians',
  [DREAD_HOST]: "Instruments of the Emperor's Wrath",
  [EMPERORS_CHOSEN]: 'Magna Imperator',
  [EMISSARIES]: 'Heralds of the Throne',
  [SHADOWKEEPERS]: 'Wardens of the Dark Cells',
  [SOLAR_WATCH]: 'Talon Sortie',
  [HONOURED]: "Companion's Watch",
  [AURIC_CHAMPIONS]: 'Assemblage of Might',
  [LIONS]: 'On Gilded Wings',
  [MORITOI]: 'Moritoi Ancients',
  [GRAV_ASSAULT]: 'Flare Shields',
  [NULL_MAIDEN]: 'Silent Sisterhood',
});

/** Unique: Shield Host detachments — Favoured Ka'tah (insertion order = Godot's). */
export const FAVOURED: { readonly [det: string]: string } = Object.freeze({
  [SHADOWKEEPERS]: 'kaptaris',
  [SOLAR_WATCH]: 'calistus',
  [EMPERORS_CHOSEN]: 'rendax',
  [EMISSARIES]: 'conservai',
  [AQUILAN]: 'salvus',
  [DREAD_HOST]: 'dacatarai',
});

export const FAVOURED_TEXT: { readonly [det: string]: string } = Object.freeze({
  [SHADOWKEEPERS]: 'You can select one enemy unit engaged with your unit. That enemy unit must make a battle-shock roll, with -1 to that battle-shock roll. You cannot select the same enemy unit for this effect more than once per phase.',
  [SOLAR_WATCH]: 'Your unit has +2" M.',
  [EMPERORS_CHOSEN]: 'You can select one enemy MONSTER / VEHICLE unit engaged with your unit and roll one D6: on a 1-2, that enemy unit suffers 1 mortal wound; on a 3-5, D3 mortal wounds; on a 6, 3 mortal wounds.',
  [EMISSARIES]: 'Until the end of the turn, being selected to make an advance / fall-back move does not prevent your unit from being eligible to start an action.',
  [AQUILAN]: 'Your unit\'s ranged attacks have +6" R.',
  [DREAD_HOST]: 'When an enemy unit engaged with your unit makes a pile-in / consolidation move, -2" from that pile-in / consolidation move.',
});

export const KATAH_FLAG_PREFIX = 'cus11e_katah_';
export const RULE_PREFIX = 'cus11e_rule_';
export const RULE_MARTIAL_MASTERY = 'cus11e_rule_martial_mastery';
export const RULE_DREADFUL_FOE = 'cus11e_rule_dreadful_foe';
export const RULE_GILDED_WINGS = 'cus11e_rule_on_gilded_wings';
export const WINDOW_PHASE_START = 'cus11e_phase_start';

export const F_MARTIAL_MASTERY = 'cus11e_martial_mastery';
export const F_DREADFUL_FOE = 'cus11e_dreadful_foe_of';
export const F_SK_KAPTARIS = 'cus11e_sk_kaptaris_stamp';
export const F_CREEPING_DREAD = 'cus11e_creeping_dread';
export const F_BATTLELINE_GRANT = 'cus11e_battleline_grant';
export const CREEPING_DREAD_RANGE_IN = 12.0;

const has = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const log = (env: HookEnv, msg: string): void => logInfo(env, '[CustodesDetachments] ' + msg);
/** _log(msg) + _event(player, event): one debug line (the _log one) and the Game Log entry (CustodesDetachments.gd:263-267). */
const logEvent = (env: HookEnv, player: number, msg: string, event: string = msg): void => gameLog(env, player, event, '[CustodesDetachments] ' + msg);

// --- basics (:158-337) -----------------------------------------------------------------------------

export { detKey };

function bos(state: Dict, board?: Dict): Dict {
  return isDict(board) && has(board, 'units') ? board : state;
}

export function detachmentOf(state: Dict, player: number, board?: Dict): string {
  if (player <= 0) return '';
  let factions = dictOr(bos(state, board).factions);
  if (Object.keys(factions).length === 0 || !has(factions, String(player))) factions = dictOr(state.factions);
  return detKey(gstr(dictOr(factions[String(player)]).detachment ?? ''));
}

/**
 * player_detachment_keys, read-only, memoised per faction dictionary (perf: the OC / attack-modifier
 * hooks ask it per model). Its only inputs are the faction's `detachment` and `detachments`; an entry is
 * reused while both are the same values (`===`, item by item for the list, plain strings only), so an
 * in-place change of either recomputes. Anything else (no faction dictionary, non-string items) goes
 * to playerDetachmentKeys every time.
 */
const DET_KEYS = new WeakMap<object, { det: unknown; list: unknown; items: readonly unknown[]; keys: readonly string[] }>();
function detKeysView(player: number, factions: Dict): readonly string[] {
  const f = factions[String(player)];
  if (!isDict(f)) return playerDetachmentKeys(player, factions);
  const det = f.detachment, list = f.detachments;
  const m = DET_KEYS.get(f);
  if (m !== undefined && m.det === det && m.list === list && (list === undefined || (Array.isArray(list) && list.length === m.items.length && list.every((x, i) => x === m.items[i])))) return m.keys;
  const keys = playerDetachmentKeys(player, factions);
  const plain = (typeof det === 'string' || det === undefined) && (list === undefined || (Array.isArray(list) && list.every((x) => typeof x === 'string')));
  if (plain) DET_KEYS.set(f, { det, list, items: Array.isArray(list) ? list.slice() : [], keys });
  else DET_KEYS.delete(f);
  return keys;
}

/** Every detachment `player` selected (normalised keys, primary first). A fresh array. */
export function detachmentsOf(state: Dict, player: number, board?: Dict): string[] {
  if (player <= 0) return [];
  return detKeysView(player, dictOr(bos(state, board).factions)).slice();
}

export const hasDet = (state: Dict, player: number, det: string, board?: Dict): boolean => player > 0 && detKeysView(player, dictOr(bos(state, board).factions)).includes(det);

export function unitHasDet(state: Dict, u: Dict, det: string, board?: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  return hasDet(state, gint(u.owner, 0), det, board);
}

export function shieldHostOf(state: Dict, player: number): string {
  for (const det of detachmentsOf(state, player)) if (has(FAVOURED, det)) return det;
  return '';
}

export const ruleName = (det: string): string => RULE_NAMES[det] ?? '';
export const isCodexDetachment = (name: string): boolean => has(RULE_NAMES, detKey(name));

export function groupKw(state: Dict, u: Dict, kw: string, board?: Dict): boolean {
  for (const gu of groupUnits(state, u, board)) if (hasKeyword(gu, kw)) return true;
  return false;
}

export const groupIsMv = (state: Dict, u: Dict, board?: Dict): boolean => groupKw(state, u, 'MONSTER', board) || groupKw(state, u, 'VEHICLE', board);
export const isCustodes = (state: Dict, u: Dict, board?: Dict): boolean => groupKw(state, u, 'ADEPTUS CUSTODES', board);

export function katahActive(state: Dict, u: Dict, katahId: string, board?: Dict): boolean {
  for (const gu of groupUnits(state, u, board)) if (gbool(dictOr(gu.flags)[KATAH_FLAG_PREFIX + katahId] ?? false)) return true;
  return false;
}

function groupFlag(state: Dict, u: Dict, flag: string, board?: Dict): unknown {
  for (const gu of groupUnits(state, u, board)) {
    const v = dictOr(gu.flags)[flag];
    if (v !== null && v !== undefined && v !== false && gstr(v) !== '') return v;
  }
  return null;
}

/** A unit is within range of an objective while any of its (Attached unit's) models is. */
export function withinObjectiveRange(state: Dict, u: Dict, board?: Dict): boolean {
  const src = bos(state, board);
  let objs = arrOr(dictOr(src.board).objectives) as Dict[];
  if (objs.length === 0) objs = objectives(state);
  if (objs.length === 0) return false;
  for (const gu of groupUnits(state, u, board)) {
    for (const m0 of arrOr(gu.models)) {
      const m = dictOr(m0);
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      for (const obj of objs) if (modelInObjRange(state, m, obj)) return true;
    }
  }
  return false;
}

/** Ruling WP-C46: multi-model unit = any model destroyed; single model = lost a wound. */
export function belowStartingStrength(u: Dict): boolean {
  const models = arrOr(u.models) as Dict[];
  if (models.length === 0) return false;
  if (models.length === 1) {
    const m = models[0];
    return gbool(m.alive ?? true) && gint(m.current_wounds ?? m.wounds ?? 1) < gint(m.wounds ?? 1);
  }
  for (const m of models) if (!gbool(m.alive ?? true)) return true;
  return false;
}

/** GameState.is_below_half_strength(unit). */
export function belowHalfStrength(u: Dict): boolean {
  const models = arrOr(u.models) as Dict[];
  if (models.length === 0) return false;
  const alive = models.filter((m) => gbool(dictOr(m).alive ?? true)).length;
  if (alive === 0) return false;
  if (models.length === 1) {
    const maxW = Number(models[0].wounds ?? 1);
    return Number(models[0].current_wounds ?? maxW) * 2 < maxW;
  }
  return alive * 2 < models.length;
}

// --- FAVOURED KA'TAH API (:343-443) -------------------------------------------------------------------

export function favouredKatah(state: Dict, player: number): string {
  return FAVOURED[shieldHostOf(state, player)] ?? '';
}

export function favouredKatahText(state: Dict, player: number, katahId: string): string {
  const det = shieldHostOf(state, player);
  if ((FAVOURED[det] ?? '') !== katahId) return '';
  return `${ruleName(det)} — ${FAVOURED_TEXT[det] ?? ''}`;
}

export function favouredKatahSecondary(env: HookEnv, player: number, katahId: string, unitId: string, _ctx: Dict): Dict {
  const state = env.state;
  const det = shieldHostOf(state, player);
  const opts: Dict[] = [];
  if (det === SHADOWKEEPERS && katahId === 'kaptaris') {
    for (const eid of engagedEnemyIds(state, unitId)) {
      const head = headId(state, eid);
      if (opts.some((o) => o.id === head)) continue;
      if (gstr(dictOr(unit(state, head).flags)[F_SK_KAPTARIS] ?? '') === stamp(state)) continue;
      opts.push({ id: head, label: unitName(state, head) });
    }
    if (opts.length === 0) return {};
    return { kind: 'unit', prompt: 'KAPTARIS (Shadowkeepers): select one enemy unit engaged with your unit — it makes a battle-shock roll at -1', options: opts };
  }
  if (det === EMPERORS_CHOSEN && katahId === 'rendax') {
    for (const eid of engagedEnemyIds(state, unitId)) {
      const head = headId(state, eid);
      if (opts.some((o) => o.id === head)) continue;
      if (!groupIsMv(state, unit(state, head))) continue;
      opts.push({ id: head, label: unitName(state, head) });
    }
    if (opts.length === 0) return {};
    return { kind: 'unit', prompt: 'RENDAX (Emperor\'s Chosen): select one engaged enemy MONSTER / VEHICLE unit — roll one D6 for mortal wounds', options: opts };
  }
  return {};
}

/** The Favoured Ka'tah's additional effect, applied to the scratch state (CustodesKatah applies Godot's returned diffs). */
export function favouredKatahExtraEffect(env: HookEnv, s: Scratch, player: number, katahId: string, unitId: string, ctx: Dict): void {
  const state = s.state;
  const det = shieldHostOf(state, player);
  if ((FAVOURED[det] ?? '') !== katahId) return;
  const uname = unitName(state, unitId);
  switch (katahId) {
    case 'kaptaris': {
      let eid = gstr(ctx.secondary_id ?? '');
      if (eid === '') return;
      eid = headId(state, eid);
      if (!engagedEnemyIds(state, unitId).map((x) => headId(state, x)).includes(eid)) {
        logError(env, `[CustodesDetachments] Shadowkeepers Kaptaris: ${eid} is not engaged with ${unitId} — no battle-shock roll`);
        return;
      }
      s.apply(attachedGroupIds(state, eid).map((gid) => ({ op: 'set', path: `units.${gid}.flags.${F_SK_KAPTARIS}`, value: stamp(state) }) as Change));
      const r = forcedBattleShock(env, s, eid, -1, 'Kaptaris (Shadowkeepers)');
      logEvent(env, player, `Favoured Ka'tah (Shadowkeepers): ${unitName(state, eid)} makes a battle-shock roll at -1 — ${gbool(r.passed ?? true) ? 'passed' : 'FAILED, battle-shocked'}`);
      return;
    }
    case 'rendax': {
      let vid = gstr(ctx.secondary_id ?? '');
      if (vid === '') return;
      vid = headId(state, vid);
      if (!groupIsMv(state, unit(state, vid))) return;
      const rng = env.ctx.seeds.make();
      const roll = rng.rollD6(1)[0];
      let mw = 1;
      if (roll >= 6) mw = 3;
      else if (roll >= 3) mw = Math.trunc(Math.ceil(rng.rollD6(1)[0] / 2.0));
      const res = mortalWoundsToUnit(env, state, vid, mw, rng);
      s.apply(res.diffs);
      logEvent(env, player, `Favoured Ka'tah (Emperor's Chosen): RENDAX — ${uname} rolled ${roll}: ${unitName(state, vid)} suffers ${mw} mortal wound${mw === 1 ? '' : 's'} (${res.casualties} model${res.casualties === 1 ? '' : 's'} destroyed)`);
      return;
    }
    default:
      logEvent(env, player, `Favoured Ka'tah (${unitName(state, unitId)}): ${katahId.toUpperCase()} — ${FAVOURED_TEXT[det] ?? ''}`, `Favoured Ka'tah: ${uname} ${FAVOURED_TEXT[det] ?? ''}`);
  }
}

/** Null Maiden Vigil — Silent Sisterhood: an ANATHEMA PSYKANA CHARACTER may be the WARLORD. */
export const allowsAnathemaPsykanaWarlord = (detachment: string): boolean => detKey(detachment) === NULL_MAIDEN;

/**
 * Mortal wounds to a unit (06.02): the bodyguard first, spilling to the
 * characters; RulesEngine.apply_mortal_wounds per component on a snapshot of
 * `state` (FNP only for the first, which gets the rng). `rng` may be a factory:
 * CustodesAbilities._mortal_wounds calls make_rng() only there (no draw, no
 * counter step, when no component is alive or mw <= 0).
 */
export function mortalWoundsToUnit(env: HookEnv, state: Dict, unitId: string, mortalWounds: number, rng: DiceRng | (() => DiceRng)): { diffs: Change[]; casualties: number; wounds_applied: number } {
  const out = { diffs: [] as Change[], casualties: 0, wounds_applied: 0 };
  if (mortalWounds <= 0) return out;
  let remaining = mortalWounds;
  let first = true;
  for (const gid of attachedGroupIds(state, headId(state, unitId))) {
    if (remaining <= 0) break;
    const u = unit(state, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m0 of arrOr(u.models)) {
      const m = dictOr(m0);
      if (gbool(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1);
    }
    const res = applyMortalWounds({ ctx: env.ctx, state }, gid, remaining, state, first ? (typeof rng === 'function' ? rng() : rng) : null);
    first = false;
    out.diffs.push(...(res.diffs as Change[]));
    out.casualties += gint(res.casualties ?? 0);
    const applied = gint(res.wounds_applied ?? 0);
    out.wounds_applied += Math.min(applied, pool);
    remaining = Math.max(0, applied - pool);
  }
  return out;
}

// --- combat modifiers (:483-657) --------------------------------------------------------------------------

export function hitEffects(state: Dict, attacker: Dict, target: Dict, isMelee: boolean, board?: Dict, ctx: Dict = {}): Dict[] {
  const out: Dict[] = [];
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return out;
  if (unitHasDet(state, attacker, MORITOI, board) && hasKeyword(attacker, 'ADEPTUS CUSTODES') && hasKeyword(attacker, 'DREADNOUGHT') && belowStartingStrength(attacker)) {
    out.push({ kind: 'reroll_ones', source: 'Moritoi Ancients', note: 'DREADNOUGHT below its starting strength' });
  }
  out.push(...E.hitEffects(state, attacker, target, isMelee, board, ctx));
  return out;
}

export function woundEffects(state: Dict, attacker: Dict, target: Dict, isMelee: boolean, strength: number, toughness: number, board?: Dict, ctx: Dict = {}): Dict[] {
  const out: Dict[] = [];
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return out;
  if (gint(attacker.owner, 0) !== gint(target.owner ?? -1) && strength > toughness && isCustodes(state, target, board) && !groupIsMv(state, target, board)) {
    if (unitHasDet(state, target, AQUILAN, board) && !isMelee && withinObjectiveRange(state, target, board)) {
      out.push({ kind: 'minus_one', source: 'Gilded Guardians (Aquilan Shield)', note: gdFormat('S %d > T %d, target within range of an objective', [strength, toughness]) });
    } else if (unitHasDet(state, target, SHADOWKEEPERS, board) && isMelee && withinObjectiveRange(state, target, board)) {
      out.push({ kind: 'minus_one', source: 'Wardens of the Dark Cells (Shadowkeepers)', note: gdFormat('S %d > T %d, target within range of an objective', [strength, toughness]) });
    }
  }
  if (unitHasDet(state, attacker, HONOURED, board) && groupKw(state, attacker, 'TRUSTED SENTINEL', board) && withinObjectiveRange(state, attacker, board)) {
    out.push({ kind: 'reroll_ones', source: "Companion's Watch (Honoured Companions)", note: 'TRUSTED SENTINEL within range of an objective' });
  }
  if (unitHasDet(state, attacker, AURIC_CHAMPIONS, board) && hasKeyword(attacker, 'ADEPTUS CUSTODES') && isDreadfulFoeOf(state, target, gint(attacker.owner, 0), board) && attacksByCharacter(state, attacker, board, ctx)) {
    out.push({ kind: 'plus_one', source: 'Assemblage of Might (Auric Champions)', note: "CHARACTER model's attack vs a dreadful foe" });
  }
  if (unitHasDet(state, attacker, MORITOI, board) && hasKeyword(attacker, 'ADEPTUS CUSTODES') && hasKeyword(attacker, 'DREADNOUGHT') && belowHalfStrength(attacker)) {
    out.push({ kind: 'reroll_ones', source: 'Moritoi Ancients', note: 'DREADNOUGHT below half-strength' });
  }
  out.push(...E.woundEffects(state, attacker, target, isMelee, strength, toughness, board, ctx));
  return out;
}

export function isDreadfulFoeOf(state: Dict, target: Dict, player: number, board?: Dict): boolean {
  if (player <= 0) return false;
  for (const gu of groupUnits(state, target, board)) if (gint(dictOr(gu.flags)[F_DREADFUL_FOE] ?? 0) === player) return true;
  return false;
}

function attacksByCharacter(state: Dict, attacker: Dict, board: Dict | undefined, ctx: Dict): boolean {
  if (hasKeyword(attacker, 'CHARACTER')) {
    for (const mid of arrOr(ctx.model_ids)) if (gstr(mid).indexOf(':') > 0) return false;
    return true;
  }
  const mids2 = arrOr(ctx.model_ids);
  if (mids2.length === 0) return false;
  const all = dictOr(bos(state, board).units);
  for (const mid of mids2) {
    const s = gstr(mid);
    const sep = s.indexOf(':');
    if (sep <= 0) return false;
    if (!hasKeyword(dictOr(all[s.slice(0, sep)]), 'CHARACTER')) return false;
  }
  return true;
}

export function meleeWeaponGrants(state: Dict, attacker: Dict, _target: Dict, board?: Dict): Dict {
  const out: Dict = { sustained: '', lethal: '', devastating: '', cleave: 0, cleave_source: '' };
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return out;
  const mm = groupFlag(state, attacker, F_MARTIAL_MASTERY, board);
  if (mm !== null) {
    if (gstr(mm) === 'sustained') out.sustained = 'Martial Mastery (Guardians of the Throne)';
    else if (gstr(mm) === 'lethal') out.lethal = 'Martial Mastery (Guardians of the Throne)';
  }
  const g = E.meleeWeaponGrants(attacker);
  for (const k of ['sustained', 'lethal', 'devastating']) if (gstr(out[k]) === '' && gstr(g[k] ?? '') !== '') out[k] = gstr(g[k]);
  if (gint(g.cleave ?? 0) > gint(out.cleave)) {
    out.cleave = gint(g.cleave);
    out.cleave_source = gstr(g.cleave_source ?? '');
  }
  return out;
}

function magnaKey(state: Dict, attacker: Dict, kind: string): string {
  return `${headId(state, gstr(attacker.id ?? ''))}|${stamp(state)}|${kind}`;
}

export function magnaImperatorAvailable(state: Dict, attacker: Dict, kind: string, board?: Dict): boolean {
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return false;
  if (!unitHasDet(state, attacker, EMPERORS_CHOSEN, board) || !hasKeyword(attacker, 'ADEPTUS CUSTODES')) return false;
  return !ledgerHas(state, 'magna_used', magnaKey(state, attacker, kind));
}

export function magnaImperatorConsume(state: Dict, attacker: Dict, kind: string): Change[] {
  return ledgerSetDiffs(state, 'magna_used', magnaKey(state, attacker, kind), true);
}

export function magnaPickIndex(evals: unknown[], successKey: string): number {
  for (let i = 0; i < evals.length; i++) {
    const ev = evals[i];
    if (!isDict(ev)) continue;
    if (gbool(ev[successKey] ?? false) || gbool(ev.rerolled ?? false) || gbool(ev.auto_fail_locked ?? false)) continue;
    return i;
  }
  return -1;
}

export function noteRangedHits(env: HookEnv, actor: Dict, weaponId: string, targetUnitId: string, hits: number): Change[] {
  if (hits <= 0 || weaponId.toLowerCase().indexOf('auriferous') < 0) return [];
  return E.noteOrbHits(env, gstr(actor.id ?? ''), targetUnitId, hits);
}

export function rangeBonusInches(state: Dict, actor: Dict, weaponProfile: Dict = {}): number {
  if (!isDict(actor) || Object.keys(actor).length === 0) return 0.0;
  if (isDict(weaponProfile) && Object.keys(weaponProfile).length > 0) {
    const wtype = gstr(weaponProfile.type ?? 'Ranged').toLowerCase();
    if (wtype === 'melee' || gstr(weaponProfile.range ?? '').toLowerCase() === 'melee') return 0.0;
  }
  if (unitHasDet(state, actor, AQUILAN) && katahActive(state, actor, 'salvus')) return 6.0;
  return 0.0;
}

export function invulnSave(state: Dict, target: Dict, isMelee: boolean, board?: Dict): number {
  let best = 0;
  if (!isDict(target) || Object.keys(target).length === 0) return 0;
  if (!isMelee && unitHasDet(state, target, GRAV_ASSAULT, board) && hasKeyword(target, 'GRAV-ASSAULT')) best = 4;
  const ev = E.invulnSave(state, target);
  if (ev > 0 && (best <= 0 || ev < best)) best = ev;
  return best;
}

export function unitFnp(u: Dict): number {
  return isDict(u) && Object.keys(u).length > 0 ? E.fnp(u) : 0;
}

export function betterInvuln(env: HookEnv, current: number, target: Dict, isMelee: boolean, board?: Dict): number {
  const rule = invulnSave(env.state, target, isMelee, board);
  if (rule <= 0) return current;
  if (current <= 0 || rule < current) {
    log(env, `${gstr(target.id ?? '?')} has a ${rule}+ invulnerable save (codex rule)`);
    return rule;
  }
  return current;
}

export function ocBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0;
  if (unitHasDet(state, u, MORITOI) && hasKeyword(u, 'ADEPTUS CUSTODES') && hasKeyword(u, 'DREADNOUGHT') && isAlive(u) && !belowStartingStrength(u)) return 2;
  return 0;
}

export const hasFightsFirst = (state: Dict, u: Dict): boolean => unitHasDet(state, u, EMISSARIES) && hasKeyword(u, 'ADEPTUS CUSTODES');

export function chargeRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0) return '';
  if (unitHasDet(state, u, DREAD_HOST) && isCustodes(state, u)) return "Instruments of the Emperor's Wrath (Dread Host)";
  return E.chargeRerollSource(state, u);
}

export const fallBackAllowsCharge = (state: Dict, u: Dict): boolean => unitHasDet(state, u, SOLAR_WATCH) && isCustodes(state, u);
export const fallBackAllowsShoot = (state: Dict, u: Dict): boolean => E.fallBackAllowsShoot(state, u);
export const advanceAllowsCharge = (state: Dict, u: Dict): boolean => E.advanceAllowsCharge(state, u);

export function moveBonusInches(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  return unitHasDet(state, u, SOLAR_WATCH) && katahActive(state, u, 'calistus') ? 2.0 : 0.0;
}

export const advanceRollBonus = (state: Dict, u: Dict): number => E.advanceRollBonus(state, u);
export const chargeRollBonus = (state: Dict, u: Dict): number => E.chargeRollBonus(state, u);

export function fightMoveCap(env: HookEnv, unitId: string, baseCap: number): number {
  const state = env.state;
  if (unitId === '') return baseCap;
  let cap = E.fightMoveCap(state, unitId, baseCap);
  const owner = gint(unit(state, unitId).owner, 0);
  for (const eid of engagedEnemyIds(state, unitId)) {
    const eu = unit(state, eid);
    if (gint(eu.owner, 0) === owner) continue;
    if (unitHasDet(state, eu, DREAD_HOST) && katahActive(state, eu, 'dacatarai')) {
      const before = cap;
      cap = Math.max(0.0, cap - 2.0);
      log(env, gdFormat('Dread Host Favoured Dacatarai: %s is engaged with %s — pile-in / consolidation %.0f" -> %.0f"', [unitId, eid, before, cap]));
      break;
    }
  }
  return cap;
}

export const moveKeepsActionEligibility = (state: Dict, u: Dict): boolean => unitHasDet(state, u, EMISSARIES) && katahActive(state, u, 'conservai');

export const canIngressFirstRound = (state: Dict, u: Dict): boolean => isDict(u) && Object.keys(u).length > 0 && E.canIngressFirstRound(state, u);

// --- BATTLELINE grant (:784-808) ------------------------------------------------------------------------------

/** Silent Sisterhood: BATTLELINE on every PROSECUTOR SQUAD unit (idempotent). Godot also mutates in place; the diffs carry the same writes. */
export function applyKeywordGrants(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  if (!hasDet(state, player, NULL_MAIDEN)) return diffs;
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !isProsecutorSquad(u)) continue;
    const kws = arrOr(dictOr(u.meta).keywords);
    if (kws.includes('BATTLELINE')) continue;
    diffs.push({ op: 'set', path: `units.${uid}.meta.keywords`, value: [...kws, 'BATTLELINE'] } as Change);
    diffs.push({ op: 'set', path: `units.${uid}.flags.${F_BATTLELINE_GRANT}`, value: ruleName(NULL_MAIDEN) } as Change);
    log(env, `Silent Sisterhood — ${unitName(state, uid)} (${uid}) gains BATTLELINE`);
  }
  return diffs;
}

function isProsecutorSquad(u: Dict): boolean {
  if (hasKeyword(u, 'PROSECUTOR SQUAD') || hasKeyword(u, 'PROSECUTORS')) return true;
  return gstr(dictOr(u.meta).name ?? '').toLowerCase().startsWith('prosecutor');
}

// --- Creeping Dread (:819-877) ----------------------------------------------------------------------------------

/**
 * Enemy units of `activePlayer` that must make a battle-shock roll at -1.
 * Godot flags them (applied straight to GameState) and returns the ids; here
 * the ids and the flag diffs, which the call site applies.
 */
export function creepingDread(env: HookEnv, active: number): { ids: string[]; diffs: Change[] } {
  const state = env.state;
  const out: string[] = [];
  const diffs: Change[] = [];
  const opponent = active === 1 ? 2 : 1;
  if (!hasDet(state, opponent, NULL_MAIDEN)) return { ids: out, diffs };
  const all = units(state);
  const sources: Dict[] = [];
  for (const sid of Object.keys(all)) {
    const s = dictOr(all[sid]);
    if (gint(s.owner, 0) === opponent && hasKeyword(s, 'ANATHEMA PSYKANA') && isOnBattlefieldPlaced(s)) sources.push(s);
  }
  if (sources.length === 0) return { ids: out, diffs };
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== active || !isOnBattlefieldPlaced(u)) continue;
    if (gstr(u.attached_to ?? '') !== '' && u.attached_to !== null && u.attached_to !== undefined) continue;
    const grp = groupUnits(state, u);
    let psyker = false;
    for (const gu of grp) if (hasKeyword(gu, 'PSYKER')) psyker = true;
    const below = belowStartingStrength(u);
    if (!(psyker || below)) continue;
    let inRange = false;
    for (const s of sources) {
      for (const gu of grp) {
        if (unitDistanceInches(gu, s) <= CREEPING_DREAD_RANGE_IN + 0.001) {
          inRange = true;
          break;
        }
      }
      if (inRange) break;
    }
    if (!inRange) continue;
    out.push(uid);
    diffs.push({ op: 'set', path: `units.${uid}.flags.${F_CREEPING_DREAD}`, value: stamp(state) } as Change);
    log(env, `Creeping Dread (Silent Sisterhood): ${unitName(state, uid)} (${uid}) is within 12" of an ANATHEMA PSYKANA unit — battle-shock roll at -1 (${psyker ? 'PSYKER' : 'below starting strength'})`);
  }
  if (out.length > 0) gameLog(env, opponent, `Creeping Dread: ${out.length} enemy unit(s) must make a battle-shock roll at -1`);
  return { ids: out, diffs };
}

export function battleShockRollModifier(state: Dict, unitId: string): number {
  return gstr(dictOr(unit(state, unitId).flags)[F_CREEPING_DREAD] ?? '') === stamp(state) ? -1 : 0;
}

// --- rule offers (:883-1174) ----------------------------------------------------------------------------------

export const isRuleOfferId = (sid: string): boolean => sid.startsWith(RULE_PREFIX);
export const isRuleOffer = (offer: Dict): boolean => gbool(offer.cus11e_rule ?? false) || isRuleOfferId(gstr(offer.stratagem_id ?? ''));

/** StratagemManager.get_window_offers hook: the free rule choices (detachment rules + enhancements). */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  if (player <= 0) return out;
  switch (windowId) {
    case 'unit_selected_to_fight':
      out.push(...martialMasteryOffers(env, player, ctx));
      break;
    case 'command_phase_main':
      out.push(...dreadfulFoeOffers(env.state, player));
      break;
    case 'fight_phase_end':
      out.push(...gildedWingsOffers(env.state, player));
      break;
  }
  out.push(...E.windowOffers(env, player, windowId, ctx));
  if (out.length > 0) log(env, `window ${windowId} (P${player}): rule offers [${out.map((o) => `"${gstr(o.name ?? '')}"`).join(', ')}]`);
  return out;
}

export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, ctx: Dict): Dict | undefined {
  let res: Dict;
  switch (sid) {
    case RULE_MARTIAL_MASTERY:
      res = useMartialMastery(env, player, targetUnitId, ctx);
      break;
    case RULE_DREADFUL_FOE:
      res = useDreadfulFoe(env, player, targetUnitId);
      break;
    case RULE_GILDED_WINGS:
      res = useGildedWings(env, player, targetUnitId);
      break;
    default:
      if (E.isRuleOfferId(sid)) res = E.useRuleOffer(env, player, sid, targetUnitId, ctx);
      else if (isRuleOfferId(sid)) res = { success: false, error: `unknown Codex: Adeptus Custodes rule offer ${sid}`, diffs: [] };
      else return undefined; // another codex's rule offer (shared hook name)
  }
  if (gbool(res.success ?? false)) {
    res.rule_use = true;
    if (!has(res, 'reopen_window')) res.reopen_window = true;
  }
  return res;
}

/** AIDecisionMaker.decide_window_stratagem hook: {} = no rule offer worth using. */
export function aiDecide(state: Dict, player: number, windowId: string, offers: unknown[], ctx: Dict): Dict {
  for (const o0 of offers) {
    const o = dictOr(o0);
    const sid = gstr(o.stratagem_id ?? '');
    if (!isRuleOfferId(sid)) continue;
    const targets = arrOr(o.targets) as Dict[];
    if (targets.length === 0) continue;
    switch (sid) {
      case RULE_MARTIAL_MASTERY: {
        const t = targets[0];
        return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id ?? ''), context: { variant_id: gstr(t.ai_variant ?? 'sustained') }, name: gstr(o.name ?? sid) };
      }
      case RULE_DREADFUL_FOE: {
        const pick = aiDreadfulFoePick(state, player, targets);
        if (pick !== '') return { use: true, stratagem_id: sid, target_unit_id: pick, context: {}, name: gstr(o.name ?? sid) };
        break;
      }
      case RULE_GILDED_WINGS:
        for (const t of targets) {
          const uid = gstr(t.unit_id ?? '');
          if (aiGildedWingsWorthIt(state, uid)) return { use: true, stratagem_id: sid, target_unit_id: uid, context: {}, name: gstr(o.name ?? sid) };
        }
        break;
    }
  }
  const d = E.aiDecide(state, player, windowId, offers, ctx);
  return Object.keys(d).length > 0 ? d : {};
}

// Martial Mastery (Guardians of the Throne)
function martialMasteryOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const state = env.state;
  const uid = gstr(ctx.unit_id ?? '');
  if (uid === '') return [];
  const head = headId(state, uid);
  const u = unit(state, head);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player || !hasDet(state, player, GUARDIANS)) return [];
  if (!isCustodes(state, u) || currentPhase(state) !== 10) return [];
  if (groupFlag(state, u, F_MARTIAL_MASTERY) !== null) return [];
  return [{
    stratagem_id: RULE_MARTIAL_MASTERY,
    name: 'MARTIAL MASTERY',
    cp_cost: 0,
    cus11e_rule: true,
    rule: true,
    type: 'Detachment rule — Guardians of the Throne (free)',
    effect_text: "In the Fight phase, when a friendly ADEPTUS CUSTODES unit is selected to fight, that unit's melee attacks have: [SUSTAINED HITS 1]. Or: [LETHAL HITS].",
    targets: [{
      unit_id: head, label: unitName(state, head), require_variant: true, ai_variant: aiMartialMasteryVariant(state, head),
      variants: [
        { id: 'sustained', label: '[SUSTAINED HITS 1]', cp_cost: 0 },
        { id: 'lethal', label: '[LETHAL HITS]', cp_cost: 0 },
      ],
    }],
  }];
}

function useMartialMastery(env: HookEnv, player: number, unitId: string, ctx: Dict): Dict {
  const state = env.state;
  const variant = gstr(ctx.variant_id ?? '');
  if (!['sustained', 'lethal'].includes(variant)) return { success: false, error: 'Martial Mastery: choose [SUSTAINED HITS 1] or [LETHAL HITS]', diffs: [] };
  const head = headId(state, unitId);
  if (martialMasteryOffers(env, player, { unit_id: head }).length === 0) return { success: false, error: `Martial Mastery is not available for ${unitId}`, diffs: [] };
  const diffs = setFlagDiffs(attachedGroupIds(state, head), F_MARTIAL_MASTERY, variant);
  const msg = `MARTIAL MASTERY — ${unitName(state, head)}'s melee attacks have ${variant === 'sustained' ? '[SUSTAINED HITS 1]' : '[LETHAL HITS]'} this fight`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'Martial Mastery', message: msg };
}

function aiMartialMasteryVariant(state: Dict, unitId: string): string {
  let bestS = 0;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const w0 of arrOr(dictOr(unit(state, gid).meta).weapons)) {
      const w = dictOr(w0);
      if (gstr(w.type ?? '').toLowerCase() === 'melee') bestS = Math.max(bestS, toInt(gstr(w.strength ?? '0')));
    }
  }
  let maxT = 0;
  for (const eid of engagedEnemyIds(state, unitId)) maxT = Math.max(maxT, gint(dictOr(dictOr(unit(state, eid).meta).stats).toughness ?? 0));
  return maxT > 0 && bestS > 0 && bestS < maxT ? 'lethal' : 'sustained';
}

// Assemblage of Might (Auric Champions)
function dreadfulFoeOffers(state: Dict, player: number): Dict[] {
  if (!hasDet(state, player, AURIC_CHAMPIONS) || activePlayer(state) !== player) return [];
  if (currentPhase(state) !== 6) return [];
  const all = units(state);
  for (const uid of Object.keys(all)) if (gint(dictOr(dictOr(all[uid]).flags)[F_DREADFUL_FOE] ?? 0) === player) return [];
  const targets: Dict[] = [];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player || !isOnBattlefieldPlaced(u)) continue;
    if (isAttachedTo(u)) continue;
    targets.push({ unit_id: uid, label: unitName(state, uid) });
  }
  if (targets.length === 0) return [];
  return [{
    stratagem_id: RULE_DREADFUL_FOE,
    name: 'ASSEMBLAGE OF MIGHT — select a dreadful foe',
    cp_cost: 0,
    cus11e_rule: true,
    rule: true,
    type: 'Detachment rule — Auric Champions (free)',
    effect_text: "Select one enemy unit to be a dreadful foe until the start of your next Command phase. Friendly ADEPTUS CUSTODES CHARACTER models' attacks that target a dreadful foe unit have +1 to wound rolls.",
    targets,
  }];
}

function useDreadfulFoe(env: HookEnv, player: number, enemyId: string): Dict {
  const state = env.state;
  const head = headId(state, enemyId);
  let ok = false;
  for (const o of dreadfulFoeOffers(state, player)) for (const t of o.targets as Dict[]) if (gstr(t.unit_id) === head) ok = true;
  if (!ok) return { success: false, error: `Assemblage of Might: ${enemyId} cannot be selected as a dreadful foe`, diffs: [] };
  const diffs = setFlagDiffs(attachedGroupIds(state, head), F_DREADFUL_FOE, player);
  const msg = `ASSEMBLAGE OF MIGHT — ${unitName(state, head)} is a dreadful foe until the start of your next Command phase (CHARACTER attacks +1 to wound)`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'Assemblage of Might', message: msg, reopen_window: true };
}

function aiDreadfulFoePick(state: Dict, player: number, targets: Dict[]): string {
  const chars: Dict[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasKeyword(u, 'CHARACTER') && hasKeyword(u, 'ADEPTUS CUSTODES') && isOnBattlefieldPlaced(u)) chars.push(u);
  }
  let best = '';
  let bestScore = -Infinity;
  for (const t of targets) {
    const eid = gstr(t.unit_id ?? '');
    const e = unit(state, eid);
    let d = Infinity;
    for (const c of chars) d = Math.min(d, unitDistanceInches(c, e));
    const pts = Number(dictOr(e.meta).points ?? 0);
    const score = pts - (d <= 18.0 ? 0.0 : 1000.0) - d;
    if (score > bestScore) {
      bestScore = score;
      best = eid;
    }
  }
  return best;
}

// On Gilded Wings (Lions of the Emperor)
function gildedWingsOffers(state: Dict, player: number): Dict[] {
  if (!hasDet(state, player, LIONS) || activePlayer(state) === player) return [];
  const all = units(state);
  const targets: Dict[] = [];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !isOnBattlefieldPlaced(u)) continue;
    if (isAttachedTo(u)) continue;
    if (!(isCustodes(state, u) && groupKw(state, u, 'TERMINATOR'))) continue;
    let engaged = false;
    for (const gid of attachedGroupIds(state, uid)) if (isEngaged(state, gid)) engaged = true;
    if (engaged) continue;
    targets.push({ unit_id: uid, label: unitName(state, uid) });
  }
  if (targets.length === 0) return [];
  return [{
    stratagem_id: RULE_GILDED_WINGS,
    name: 'ON GILDED WINGS',
    cp_cost: 0,
    cus11e_rule: true,
    rule: true,
    type: 'Detachment rule — Lions of the Emperor (free)',
    effect_text: "At the end of your opponent's Fight phase, if a friendly ADEPTUS CUSTODES TERMINATOR unit is unengaged, you can place that unit in strategic reserves.",
    targets,
  }];
}

function useGildedWings(env: HookEnv, player: number, unitId: string): Dict {
  const state = env.state;
  const head = headId(state, unitId);
  let ok = false;
  for (const o of gildedWingsOffers(state, player)) for (const t of o.targets as Dict[]) if (gstr(t.unit_id) === head) ok = true;
  if (!ok) return { success: false, error: `On Gilded Wings: ${unitId} cannot be placed in strategic reserves now`, diffs: [] };
  const diffs = strategicReservesDiffs(state, head);
  const msg = `ON GILDED WINGS — ${unitName(state, head)} is placed in strategic reserves`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'On Gilded Wings', message: msg };
}

/** 20.02: the whole Attached unit into strategic reserves. */
export function strategicReservesDiffs(state: Dict, unitId: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of attachedGroupIds(state, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.status`, value: 7 } as Change); // UnitStatus.IN_RESERVES
    diffs.push({ op: 'set', path: `units.${gid}.reserve_type`, value: 'strategic_reserves' } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.repositioned_to_reserves`, value: true } as Change);
    const models = arrOr(unit(state, gid).models);
    for (let i = 0; i < models.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  return diffs;
}

function aiGildedWingsWorthIt(state: Dict, uid: string): boolean {
  const u = unit(state, uid);
  if (Object.keys(u).length === 0) return false;
  if (belowHalfStrength(u)) return true;
  if (withinObjectiveRange(state, u)) return false;
  return nearestEnemyInches(state, u) <= 9.0;
}

// --- lifecycle (:1182-1199) --------------------------------------------------------------------------------

/**
 * Start of `player`'s Command phase: their dreadful foe expires; BATTLELINE
 * grants refreshed; then CustodesEnhancements.on_command_phase_start. Godot
 * applies each step straight to GameState (the keyword grant in place).
 */
export function onCommandPhaseStart(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const all = units(state);
  const diffs: Change[] = [];
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (has(flags, F_DREADFUL_FOE) && gint(flags[F_DREADFUL_FOE] ?? 0) === player) diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_DREADFUL_FOE}` } as Change);
  }
  if (diffs.length > 0) log(env, `start of P${player}'s Command phase — dreadful foe expired (${diffs.length} op(s))`);
  diffs.push(...applyKeywordGrants(env, player));
  diffs.push(...E.onCommandPhaseStart(env, state, player));
  return diffs;
}

// --- the façade (hook `enh`) ---------------------------------------------------------------------------------

export { enhancementsApi } from './enhancements.ts';
