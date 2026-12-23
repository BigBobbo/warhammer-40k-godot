// SMAbilitiesB.gd (scripts/codex/space_marines, WP-M4b), part 3 of 3: the
// passive engine hooks (attack modifiers merged into RulesEngine's
// ork11e_ab_mods aggregator, defensive / OC / detection / movement / action /
// transport hooks), the phase-transition expiry, the Teleport Homer set-up
// and the registration of every SMAbilitiesB hook implementation (sources
// "SMAbilitiesB.<godot func>"). See abilities-b-core.ts for the layout.

import { selfApplied } from './group-api.ts';
import type { Change } from '../../core/diff.ts';
import { applyChanges } from '../../core/diff.ts';
import { add, dist as vdist, divS, mulS, normalized, sub, vec, ZERO } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { applyListBuild as applyListBuildData } from '../../data/army/listbuild/sm-abilities-b.ts';
import { checkAllObjectives } from '../../missions/control.ts';
import { secureObjective } from '../../missions/secured.ts';
import { checkUnitsInEngagementRange } from '../../rules/engagement.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { gameLog } from '../../core/game-log.ts';
import { activePlayer, gint, gstr, hasKeyword, inPlaceDiffsOn, isAlive, playerCp, unit, unitName, units, ADEPTUS_ASTARTES, forFaction } from '../common.ts';
import type { Dict } from '../common.ts';
import { doctrineActive, engagedEnemyIds, groupEngagedWith, groupInRangeOfAnyObjective, cloneSharingStatic, unitNumberMemo, flagHolders, holderIds, isOnBattlefield, isSmArmy, noKeys, objectiveLabel, pos } from '../astartes/common.ts';
import {
  CHAMELEOLINE_DETECTION_IN,
  F_ACUMEN,
  F_HOMER,
  F_INSV,
  F_OPTICS_COVER,
  F_OPTICS_DET,
  F_PRESCIENCE,
  F_SCANNED,
  F_SHATTERED,
  F_SIGNUM,
  F_SUPPRESSED,
  F_UNIT_DOCTRINE,
  F_UNIT_DOCTRINE_EXPIRES,
  F_VEIL,
  FIRESTORM_RANGE_IN,
  FURY_RANGE_IN,
  HOMER_REMOVE_IN,
  HOMER_SETUP_IN,
  KW_AA,
  M_INSV,
  OPTICS_DETECTION_IN,
  PH_COMMAND,
  PH_MOVEMENT,
  PH_SHOOTING,
  PRIORITY_RANGE_IN,
  PX_PER_INCH,
  WRATH_RANGE_IN,
  controlledObjectivesInRange,
  dist,
  gdStrArray,
  gflag,
  group,
  groupCharged,
  groupHas,
  groupShocked,
  has,
  head,
  isMv,
  log,
  markBattleUseDiffs,
  modelRadiusPx,
  phase,
  phaseKey,
  uidOf,
  visible,
} from './abilities-b-core.ts';
import { canUse, handlesId, phaseStartEntries, use, windowOffers } from './abilities-b-cards.ts';
import { homerToken } from './abilities-b-effects.ts';

export * from './abilities-b-effects.ts';

export * from './abilities-b-core.ts';
export { aiScore, canUse, handlesId, phaseStartEntries, sidOf, slugOf, use, windowOffers, EFFECT_TEXT, WINDOW_ABILITIES } from './abilities-b-cards.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

// ===========================================================================
// PASSIVE COMBAT MODIFIERS (:563-700) — merged into RulesEngine's aggregator
// ===========================================================================

/** SMAbilitiesB._empty_mods (:567). */
export function emptyMods(): Dict {
  return {
    hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false,
    wound_plus: false, wound_reroll: '', ignore_wound_penalties: false, ap: 0, damage: 0,
    strength: 0, attacks: 0, sustained: 0, devastating: false, precision: false,
    lethal: false, ignores_cover: false, sources: [],
  };
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

/** SMAbilitiesB._reroll_max (:576). */
export function rerollMax(a: string, b: string): string {
  const rank: { [k: string]: number } = { '': 0, ones: 1, failed: 2 };
  return (rank[a] ?? 0) >= (rank[b] ?? 0) ? a : b;
}

/** SMAbilitiesB.merge_attack_mods (:582): the M4b contribution merged INTO `m` (in place, like Godot). */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict = {}, bearerIds: unknown[] = []): void {
  const c = attackMods(env, actor, target, weaponProfile, isMelee, board, bearerIds);
  if ((c.sources as unknown[]).length === 0) return;
  m.hit_plus = Boolean(m.hit_plus ?? false) || c.hit_plus;
  m.hit_minus = Boolean(m.hit_minus ?? false) || c.hit_minus;
  m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), c.hit_reroll);
  m.ignore_hit_penalties = Boolean(m.ignore_hit_penalties ?? false) || c.ignore_hit_penalties;
  m.wound_plus = Boolean(m.wound_plus ?? false) || c.wound_plus;
  m.wound_reroll = rerollMax(gstr(m.wound_reroll ?? ''), c.wound_reroll);
  m.ignore_wound_penalties = Boolean(m.ignore_wound_penalties ?? false) || c.ignore_wound_penalties;
  m.ap = gint(m.ap, 0) + gint(c.ap, 0);
  m.damage = gint(m.damage, 0) + gint(c.damage, 0);
  m.strength = gint(m.strength, 0) + gint(c.strength, 0);
  m.attacks = gint(m.attacks, 0) + gint(c.attacks, 0);
  m.sustained = Math.max(gint(m.sustained, 0), gint(c.sustained, 0));
  m.devastating = Boolean(m.devastating ?? false) || c.devastating;
  m.precision = Boolean(m.precision ?? false) || c.precision;
  m.lethal = Boolean(m.lethal ?? false) || c.lethal;
  m.ignores_cover = Boolean(m.ignores_cover ?? false) || c.ignores_cover;
  if (!Object.hasOwn(m, 'sources')) m.sources = [];
  (m.sources as unknown[]).push(...(c.sources as unknown[]));
}

/** SMAbilitiesB.attack_mods (:609). */
export function attackMods(env: HookEnv, actor: Dict, target: Dict, _weaponProfile: Dict, isMelee: boolean, _board: Dict = {}, _bearerIds: unknown[] = []): Dict {
  const m = emptyMods();
  const actorId = uidOf(actor);
  if (actorId === '' || !isDict(actor) || Object.keys(actor).length === 0) return m;
  const targetId = uidOf(target);
  const targetOk = targetId !== '' && isDict(target) && Object.keys(target).length > 0;
  const targetHead = targetOk ? head(env, targetId) : '';
  const owner = gint(actor.owner, 0);

  // --- any attacker: suppressed (Suppression Fire) ---
  const sup = gflag(env, actorId, F_SUPPRESSED);
  if (isDict(sup)) {
    m.hit_minus = true;
    src(m, gstr(sup.source ?? 'Suppression Fire'), 'hit', 'minus_one', 'this unit is suppressed (-1 to hit)');
  }
  // --- any attacker: effects on the TARGET ---
  if (targetOk) {
    if (groupHas(env, targetHead, 'icon_of_obstinacy')) {
      m.hit_minus = true;
      src(m, 'Icon of Obstinacy', 'hit', 'minus_one', 'attacks that target this unit have -1 to hit');
    }
    const tOwner = gint(unit(env.state, targetHead).owner, 0);
    if (!isMelee && tOwner !== owner) {
      const scanned = gflag(env, targetHead, F_SCANNED);
      if (isDict(scanned) && gint(scanned.player, 0) === owner) {
        m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
        src(m, 'Divinator-class Auspexes', 'hit', 'reroll_ones', 'the target is scanned: ranged attacks re-roll hit rolls of 1');
      }
      const signum = gflag(env, targetHead, F_SIGNUM);
      if (isDict(signum)) {
        m.ignores_cover = true;
        src(m, 'Signum Array', 'other', 'ignores_cover', 'the target cannot have the benefit of cover');
      }
      const shattered = gflag(env, targetHead, F_SHATTERED);
      if (isDict(shattered) && gint(shattered.player, 0) === owner && hasKeyword(actor, KW_AA)) {
        m.ap += 1;
        src(m, 'Shattered Defences', 'other', 'ap', 'friendly ADEPTUS ASTARTES ranged attacks vs that unit +1 AP');
      }
    }
  }
  if (!isSmArmy(env.state, owner)) return m;
  const charged = groupCharged(env, actorId) || Boolean(dictOr(actor.flags).charged_this_turn ?? false);
  const targetMv = targetOk && isMv(env, targetHead);
  const d = targetOk ? dist(env, actorId, targetHead) : Infinity;
  const ownShooting = phase(env) === PH_SHOOTING && activePlayer(env.state) === owner;

  // --- "this model" abilities ---
  if (targetOk && has(env, actor, 'siege_captain') && (targetMv || groupHasKw(env, targetHead, 'FORTIFICATION'))) {
    m.strength += 2;
    m.ap += 2;
    m.damage += 2;
    src(m, 'Siege Captain', 'other', 'strength', 'target is a FORTIFICATION/MONSTER/VEHICLE unit: +2 S, AP and D');
  }
  // --- "this unit" abilities ---
  if (!isMelee && ownShooting && groupHas(env, actorId, 'bolter_discipline')) {
    if (groupInRangeOfAnyObjective(env.state, actorId) || (targetOk && groupInRangeOfAnyObjective(env.state, targetHead))) {
      m.hit_plus = true;
      src(m, 'Bolter Discipline', 'hit', 'plus_one', 'your Shooting phase: this unit or the target is within range of an objective');
    }
  }
  if (isMelee && groupHas(env, actorId, 'deeds_of_legend') && groupInRangeOfAnyObjective(env.state, actorId)) {
    m.attacks += 1;
    src(m, 'Deeds of Legend', 'other', 'attacks', 'within range of an objective: melee +1 A');
  }
  if (isMelee && charged && groupHas(env, actorId, 'litany_of_hate')) {
    m.wound_plus = true;
    src(m, 'Litany of Hate', 'wound', 'plus_one', '[LANCE]: made a charge move this turn');
  }
  if (targetOk && d <= FURY_RANGE_IN + 0.001 && groupHas(env, actorId, 'fury_of_the_first')) {
    m.ap += 1;
    src(m, 'Fury of the First', 'other', 'ap', 'target within 9": +1 AP');
  }
  if (targetOk && !targetMv && groupHas(env, actorId, 'tactical_precision')) {
    m.lethal = true;
    src(m, 'Tactical Precision', 'other', 'lethal_hits', '[LETHAL HITS] vs a non-MONSTER/VEHICLE unit');
  }
  if (isMelee && charged && groupHas(env, actorId, 'targeted_intercession')) {
    m.strength += 1;
    m.ap += 1;
    src(m, 'Targeted Intercession', 'other', 'strength', 'made a charge move this turn: melee +1 S and +1 AP');
  }
  if (!isMelee && targetMv && groupHas(env, actorId, 'thunderstrike')) {
    m.wound_plus = true;
    src(m, 'Thunderstrike', 'wound', 'plus_one', 'ranged attacks vs a MONSTER/VEHICLE unit +1 to wound');
  }
  if (!isMelee && targetOk && !targetMv && groupHas(env, actorId, 'reaping_tally')) {
    m.ap += 1;
    src(m, 'Reaping Tally', 'other', 'ap', 'ranged attacks vs a non-MONSTER/VEHICLE unit +1 AP');
  }
  if (!isMelee && targetOk && d <= PRIORITY_RANGE_IN + 0.001 && groupHas(env, actorId, 'priority_target_acquisition')) {
    m.strength += 1;
    src(m, 'Priority Target Acquisition', 'other', 'strength', 'ranged attacks vs a unit within 12" +1 S');
  }
  if (targetOk && d <= FIRESTORM_RANGE_IN + 0.001 && groupHas(env, actorId, 'close_quarters_firestorm')) {
    m.strength += 1;
    src(m, 'Close-quarters Firestorm', 'other', 'strength', 'target within 9": +1 S');
  }
  if (isMelee && groupHas(env, actorId, 'unto_the_anvil')) {
    let assault = false;
    for (const gid of group(env, actorId)) if (doctrineActive(env.state, unit(env.state, gid), 'assault')) assault = true;
    m.wound_reroll = rerollMax(m.wound_reroll, assault ? 'failed' : 'ones');
    src(m, 'Unto the Anvil', 'wound', assault ? 'reroll_failed' : 'reroll_ones', assault ? 'assault doctrine active: re-roll wound rolls' : 'melee attacks re-roll wound rolls of 1');
  }
  if (!isMelee && targetOk && !targetMv && d <= WRATH_RANGE_IN + 0.001 && groupHas(env, actorId, 'wrath_of_the_machine_spirit')) {
    m.devastating = true;
    src(m, 'Wrath of the Machine Spirit', 'other', 'devastating_wounds', 'target within 12" (not MONSTER/VEHICLE): [DEVASTATING WOUNDS]');
  }
  if (!isMelee && groupHas(env, actorId, 'veteran_marksmen')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    src(m, 'Veteran Marksmen', 'hit', 'reroll_ones', 'ranged attacks re-roll hit rolls of 1');
  }
  if (!isMelee && targetOk && groupHas(env, actorId, 'targeter_optics') && visible(env, actorId, targetHead)) {
    m.ignores_cover = true;
    src(m, 'Targeter Optics', 'other', 'ignores_cover', 'ranged attacks vs a visible enemy unit [IGNORES COVER]');
  }
  if (!isMelee && gflag(env, actorId, F_OPTICS_COVER) !== undefined) {
    m.ignores_cover = true;
    src(m, 'Special-issue Optics and Ammunition', 'other', 'ignores_cover', 'ranged attacks [IGNORES COVER] (selected when this unit was selected to shoot)');
  }
  return m;
}

function groupHasKw(env: HookEnv, unitId: string, kw: string): boolean {
  for (const gid of group(env, unitId)) {
    const gu = unit(env.state, gid);
    if (Object.keys(gu).length > 0 && hasKeyword(gu, kw)) return true;
  }
  return false;
}

// ===========================================================================
// DEFENSIVE / MOVEMENT / MISC passive hooks (:703-918)
// ===========================================================================

/** Never Shall the Standard Fall (:707): within range of an objective, S > T -> -1 to wound. */
export function incomingWoundPenaltySource(env: HookEnv, target: Dict, strength: number, toughness: number): string {
  if (strength <= toughness) return '';
  const tid = uidOf(target);
  if (tid === '' || !groupHas(env, tid, 'never_shall_the_standard_fall')) return '';
  if (!groupInRangeOfAnyObjective(env.state, tid)) return '';
  return 'Never Shall the Standard Fall';
}

export function incomingWoundPenalty(env: HookEnv, target: Dict, strength: number, toughness: number): boolean {
  return incomingWoundPenaltySource(env, target, strength, toughness) !== '';
}

/** Hood of Hellfire / Psychic Hood (:727): FNP 4+ (0 = none). */
export function conditionalFnp(env: HookEnv, u: Dict, isPsychic: boolean, isMortal: boolean): number {
  if (!isDict(u) || Object.keys(u).length === 0 || (!isPsychic && !isMortal)) return 0;
  const uid = uidOf(u);
  if (uid === '') return 0;
  if (groupHas(env, uid, 'hood_of_hellfire')) return 4;
  if (isPsychic && groupHas(env, uid, 'psychic_hood')) return 4;
  return 0;
}

/** Refuse to Yield (:742): attacks allocated to this model -1 D (min 1). {damage, note}. */
export function allocatedDamage(env: HookEnv, damage: number, target: Dict, model: Dict, unitMinus = 0): Dict {
  const out: Dict = { damage, note: '' };
  if (damage <= 1 || !isDict(model) || Object.keys(model).length === 0 || unitMinus > 0) return out;
  const srcId = gstr(Object.hasOwn(model, 'cus11e_src_unit_id') ? model.cus11e_src_unit_id : uidOf(target));
  let s = unit(env.state, srcId);
  if (Object.keys(s).length === 0) s = target;
  if (!has(env, s, 'refuse_to_yield')) return out;
  out.damage = Math.max(1, damage - 1);
  out.note = `Refuse to Yield: -1 Damage (${damage} -> ${out.damage}) — attack allocated to ${unitName(env.state, srcId)}`;
  log(env, out.note);
  return out;
}

/** Unyielding in the Face of the Foe (:764): +1 to save rolls while controlling an objective. */
export function saveRollBonus(env: HookEnv, target: Dict): number {
  if (!isDict(target) || Object.keys(target).length === 0) return 0;
  const tid = uidOf(target);
  if (tid === '' || !groupHas(env, tid, 'unyielding_in_the_face_of_the_foe')) return 0;
  if (controlledObjectivesInRange(env, tid).length === 0) return 0;
  log(env, `Unyielding in the Face of the Foe — ${tid} controls an objective: +1 to save rolls`);
  return 1;
}

/** Rites of Thermal Appeasement (:777): +1 to hazard rolls (Plasma Incinerator / Plasma Pistol). */
export function hazardRollModifier(env: HookEnv, actor: Dict, weaponName: string): number {
  if (!isDict(actor) || Object.keys(actor).length === 0) return 0;
  const wn = weaponName.toLowerCase();
  if (!(wn.startsWith('plasma incinerator') || wn.startsWith('plasma pistol'))) return 0;
  return groupHas(env, uidOf(actor), 'rites_of_thermal_appeasement') ? 1 : 0;
}

/** Lord of the Pyroclasts (:787): an enemy unit engaged with Adrax has -1 OC. */
export function modelOc(env: HookEnv, u: Dict, _model: Dict, oc: number): number {
  if (!isDict(u) || noKeys(u) || oc <= 0) return oc;
  const uid = uidOf(u);
  const owner = gint(u.owner, 0);
  // Every check here is a pure read, so their order does not matter: on a tracked state only the
  // Adrax units (holderIds, cached per state epoch); otherwise the owner first, has() last.
  const lowers = (aid: string, known: boolean): boolean => {
    const a = unit(env.state, aid);
    const ao = gint(a.owner, 0);
    if (ao === owner || ao === 0 || (!known && !has(env, a, 'lord_of_the_pyroclasts')) || !isOnBattlefield(a)) return false;
    return groupEngagedWith(env.state, aid, uid);
  };
  const cached = holderIds(env.state, 'smb:lord_of_the_pyroclasts', (a) => has(env, a, 'lord_of_the_pyroclasts'));
  if (cached !== null) {
    for (const aid of cached) if (lowers(aid, true)) return Math.max(0, oc - 1);
  } else {
    const all = units(env.state);
    for (const aid in all) if (Object.hasOwn(all, aid) && lowers(aid, false)) return Math.max(0, oc - 1);
  }
  return oc;
}

/** Chameleoline Cloaks (-3") / Special-issue Optics (+6") detection range (:802). */
export function detectionRangeBonus(env: HookEnv, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  const uid = uidOf(u);
  let bonus = 0.0;
  if (uid !== '' && groupHas(env, uid, 'chameleoline_cloaks')) bonus += CHAMELEOLINE_DETECTION_IN;
  if (uid !== '' && gflag(env, uid, F_OPTICS_DET) !== undefined) bonus += OPTICS_DETECTION_IN;
  return bonus;
}

/** Tactical Mainstay (:817). */
export function actionIgnoresEngagedAndShocked(env: HookEnv, u: Dict): boolean {
  return isDict(u) && Object.keys(u).length > 0 && groupHas(env, uidOf(u), 'tactical_mainstay');
}

export function actionKeepsShooting(env: HookEnv, u: Dict): boolean {
  return actionIgnoresEngagedAndShocked(env, u);
}

/** Flexible Asset (:827). */
export function moveKeepsActionEligibility(env: HookEnv, u: Dict): boolean {
  return isDict(u) && Object.keys(u).length > 0 && groupHas(env, uidOf(u), 'flexible_asset');
}

/** Assault Ramp (:833): after a normal move in your Movement phase -> assault disembark. */
export function transportGrantsAssaultDisembark(env: HookEnv, transport: Dict): boolean {
  if (!isDict(transport) || Object.keys(transport).length === 0 || !has(env, transport, 'assault_ramp')) return false;
  if (phase(env) !== PH_MOVEMENT || gint(transport.owner, 0) !== activePlayer(env.state)) return false;
  const fl = dictOr(transport.flags);
  return Boolean(fl.moved_this_phase ?? false) && !Boolean(fl.advanced ?? false) && !Boolean(fl.fell_back ?? false);
}

/** Rapid Disembarkation (:846): after an advance in your Movement phase -> shock disembark. */
export function transportAllowsShockDisembark(env: HookEnv, transport: Dict): boolean {
  if (!isDict(transport) || Object.keys(transport).length === 0 || !has(env, transport, 'rapid_disembarkation')) return false;
  if (phase(env) !== PH_MOVEMENT || gint(transport.owner, 0) !== activePlayer(env.state)) return false;
  const fl = dictOr(transport.flags);
  return Boolean(fl.advanced ?? false) && !Boolean(fl.fell_back ?? false);
}

/** Veil of Time (:855): this unit's advance roll this phase is a 6. */
export function veilOfTimeActive(env: HookEnv, unitId: string): boolean {
  if (unitId === '') return false;
  const v = gflag(env, unitId, F_VEIL);
  return v !== undefined && v !== null && gstr(v) === phaseKey(env);
}

/**
 * Raise the Banner (:864): at the end of your Movement phase a controlled
 * objective is secured. Godot ran MissionManager.check_all_objectives() and
 * secure_objective in place; here the diffs (control recompute first, then the
 * secures, each reading the previous writes).
 */
export function onMovementPhaseEnd(env: HookEnv, player: number): Change[] {
  const out: Change[] = [];
  // Without a Raise the Banner unit of `player` only the control recompute runs (pure): no state copy then (perf; AI3 44608c09).
  const banners = holderIds(env.state, 'smb:raise_the_banner', (u) => has(env, u, 'raise_the_banner'));
  const bannerPossible = banners !== null
    ? banners.some((uid) => gint(unit(env.state, uid).owner, 0) === player)
    : Object.keys(units(env.state)).some((uid) => {
        const u = unit(env.state, uid);
        return gint(u.owner, 0) === player && has(env, u, 'raise_the_banner');
      });
  if (!bannerPossible) return [...checkAllObjectives(env.state as Dict, env.ctx, { phaseEnd: true }).changes];
  const work = cloneSharingStatic(env.state);
  const cr = checkAllObjectives(work, env.ctx, { phaseEnd: true });
  if (cr.changes.length > 0) {
    applyChanges(work, cr.changes);
    out.push(...cr.changes);
  }
  const we: HookEnv = { ctx: env.ctx, state: work };
  for (const uid of Object.keys(units(work))) {
    const u = unit(work, uid);
    if (gint(u.owner, 0) !== player || !has(we, u, 'raise_the_banner') || !isOnBattlefield(u)) continue;
    if (groupShocked(we, uid)) continue;
    for (const oid of controlledObjectivesInRange(we, uid)) {
      const d = secureObjective(work, oid, player, '');
      applyChanges(work, d);
      out.push(...d);
      gameLog(env.ctx, player, `Raise the Banner: ${unitName(work, uid)} secures objective ${objectiveLabel(work, oid)}`);
      log(env, `Raise the Banner — ${uid} secured ${oid} for P${player} (${unitName(work, uid)} secures objective ${objectiveLabel(work, oid)})`);
    }
  }
  return out;
}

/** "Until this unit has shot" (Special-issue Optics) (:885): Godot erased the flags in place. */
export function onUnitHasShot(env: HookEnv, shooterId: string): Change[] {
  if (shooterId === '') return [];
  // Perf: only a unit holding an Optics flag can be written (copy + diff only those; none: nothing to do).
  const touch = opticsHolders(env.state);
  if (touch.size === 0) return [];
  const cleared: string[] = [];
  const diffs = inPlaceDiffsOn(env.state, touch, (work) => onUnitHasShotInPlace(env, shooterId, work, cleared));
  if (cleared.length > 0) log(env, `${shooterId} has shot — expired ${gdStrArray(cleared)}`);
  return diffs;
}

/** onUnitHasShot's in-place body (on a working copy of the units); `cleared` collects the log entries. */
export function onUnitHasShotInPlace(env: HookEnv, shooterId: string, work: Dict, cleared: string[]): void {
  const shooters = new Set(group(env, shooterId));
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const flags = all[uid]?.flags;
    if (!isDict(flags)) continue;
    if (shooters.has(uid) && Object.hasOwn(flags, F_OPTICS_COVER)) {
      delete flags[F_OPTICS_COVER];
      cleared.push(`${uid}.${F_OPTICS_COVER}`);
    }
    const det = flags[F_OPTICS_DET];
    if (isDict(det) && shooters.has(gstr(det.by ?? ''))) {
      delete flags[F_OPTICS_DET];
      cleared.push(`${uid}.${F_OPTICS_DET}`);
    }
  }
}

/** The units holding a Special-issue Optics flag (the only units onUnitHasShot writes). */
export function opticsHolders(state: Dict): Set<string> {
  const out = new Set<string>();
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const flags = all[uid]?.flags;
    if (isDict(flags) && (Object.hasOwn(flags, F_OPTICS_COVER) || Object.hasOwn(flags, F_OPTICS_DET))) out.add(uid);
  }
  return out;
}

/**
 * Wargear at army load (:916): Lieutenant Storm Shield, Impulsor Shield Dome /
 * Orbital Comms Array, in place on the army unit dict (the data-layer port,
 * src/data/army/listbuild/sm-abilities-b.ts, which ArmyListManager's port calls).
 */
export function applyListBuild(env: HookEnv | null, unitId: string, u: Dict): void {
  const before = JSON.stringify(u);
  applyListBuildData(unitId, u);
  if (JSON.stringify(u) !== before) log(env, `list build applied to ${unitId} (Storm Shield / Shield Dome / Orbital Comms Array)`);
}

// ===========================================================================
// EXPIRY (:955-1063)
// ===========================================================================

const PHASE_SCOPED = [F_SCANNED, F_SHATTERED, F_SIGNUM, F_OPTICS_COVER, F_OPTICS_DET, F_VEIL];

/**
 * The units SMAbilitiesB.on_phase_transition can write: the holders of its expiring flags
 * (PHASE_SCOPED, invulnerable grants — restoreInsv writes only that unit's models —, suppressed,
 * prescience — that unit's meta.stats —, Strategic Acumen) and of a Teleport Homer token.
 */
const TRANSITION_TOUCH = [...PHASE_SCOPED, F_INSV, F_SUPPRESSED, F_PRESCIENCE, F_ACUMEN, F_HOMER];
export function phaseTransitionTouch(state: Dict): Set<string> {
  return flagHolders(state, TRANSITION_TOUCH);
}

/** SMAbilitiesB.on_phase_transition (:959): in place in Godot; here the net diffs (only the touchable units copied). */
export function onPhaseTransition(env: HookEnv, oldPhase: number, newPhase: number): Change[] {
  const cleared: string[] = [];
  const diffs = inPlaceDiffsOn(env.state, phaseTransitionTouch(env.state), phaseTransitionMutator(env, oldPhase, newPhase, cleared));
  if (cleared.length > 0) log(env, `phase ${oldPhase} -> ${newPhase} expired ${gdStrArray(cleared)}`);
  return diffs;
}

/** The in-place body of SMAbilitiesB.on_phase_transition (`cleared` collects the expired flags). */
export function phaseTransitionMutator(env: HookEnv, oldPhase: number, newPhase: number, cleared: string[]): (work: Dict) => void {
  const active = activePlayer(env.state);
  void oldPhase;
  return (work) => {
    const all = units(work);
    for (const uid of Object.keys(all)) {
      const u = all[uid];
      const flags = u?.flags;
      if (!isDict(flags) || Object.keys(flags).length === 0) continue;
      for (const fl of PHASE_SCOPED) {
        if (Object.hasOwn(flags, fl)) {
          delete flags[fl];
          cleared.push(`${uid}.${fl}`);
        }
      }
      const insv = flags[F_INSV];
      if (isDict(insv)) {
        for (const slug of Object.keys(insv)) {
          const e = dictOr(insv[slug]);
          const until = gstr(e.until ?? '');
          const expire = until === 'phase' || (until === 'next_turn' && newPhase === PH_COMMAND && gint(e.player, 0) === active);
          if (expire) {
            restoreInsv(u, slug);
            delete insv[slug];
            cleared.push(`${uid}.${F_INSV}(${slug})`);
          }
        }
        if (Object.keys(insv).length === 0) delete flags[F_INSV];
      }
      if (newPhase === PH_COMMAND) {
        const sup = flags[F_SUPPRESSED];
        if (isDict(sup) && gint(sup.player, 0) === active) {
          delete flags[F_SUPPRESSED];
          cleared.push(`${uid}.${F_SUPPRESSED}`);
        }
        const pre = flags[F_PRESCIENCE];
        if (isDict(pre) && gint(pre.player, 0) === active) {
          // Godot: u.get("meta", {}).get("stats", {}) — without a stats dict the write is lost.
          const st = dictOr(dictOr(u.meta).stats);
          st.save = gint(Object.hasOwn(pre, 'prev') ? pre.prev : (st.save ?? 7), 0);
          delete flags[F_PRESCIENCE];
          cleared.push(`${uid}.${F_PRESCIENCE}`);
        }
        if (Object.hasOwn(flags, F_ACUMEN) && gint(Object.hasOwn(flags, F_UNIT_DOCTRINE_EXPIRES) ? flags[F_UNIT_DOCTRINE_EXPIRES] : flags[F_ACUMEN], 0) === active) {
          delete flags[F_UNIT_DOCTRINE];
          delete flags[F_UNIT_DOCTRINE_EXPIRES];
          delete flags[F_ACUMEN];
          cleared.push(`${uid}.${F_UNIT_DOCTRINE}`);
        }
      }
    }
    checkHomerRemovalInPlace(env, work);
  };
}

/** SMAbilitiesB._restore_insv (:1030): undo one granted invulnerable save (in place). */
function restoreInsv(u: Dict, slug: string): void {
  for (const m of u.models ?? []) {
    const backup = m[M_INSV];
    if (!isDict(backup) || !Object.hasOwn(backup, slug)) continue;
    const prev = gint(backup[slug], 0);
    delete backup[slug];
    let best = prev;
    const insv = dictOr(u.flags)[F_INSV];
    if (isDict(insv)) {
      for (const other of Object.keys(insv)) {
        if (other === slug) continue;
        const v = gint(dictOr(insv[other]).value, 0);
        if (v > 0 && (best === 0 || v < best)) best = v;
      }
    }
    m.invuln = best;
    if (Object.keys(backup).length === 0) delete m[M_INSV];
  }
}

// ===========================================================================
// TELEPORT HOMER (:1052-1183)
// ===========================================================================

/** SMAbilitiesB._check_homer_removal (:1077): an enemy within 1" removes the token (in place on `work`). */
function checkHomerRemovalInPlace(env: HookEnv, work: Dict): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    const tok = dictOr(u?.flags)[F_HOMER];
    if (!isDict(tok)) continue;
    const tp = vec(Number(tok.x ?? 0), Number(tok.y ?? 0));
    const owner = gint(u.owner, 0);
    for (const eid of Object.keys(all)) {
      const eu = all[eid];
      const eo = gint(eu?.owner, 0);
      if (eo === owner || eo === 0 || !isOnBattlefield(eu)) continue;
      let hit = false;
      for (const m of eu.models ?? []) {
        if (!(m.alive ?? true) || m.position === null || m.position === undefined) continue;
        const r = modelRadiusPx(m);
        const p = pos(m);
        if (vdist(vec(p.x, p.y), tp) - r <= HOMER_REMOVE_IN * PX_PER_INCH + 0.01) {
          hit = true;
          break;
        }
      }
      if (hit) {
        delete u.flags[F_HOMER];
        gameLog(env.ctx, owner, `Teleport Homer: ${unitName(work, uid)}'s token was removed — ${unitName(work, eid)} is within 1" of it`);
        log(env, `Teleport Homer token of ${uid} removed (enemy ${eid} within 1")`);
        break;
      }
    }
  }
}

function toV(p: unknown): V | null {
  if (isDict(p)) return vec(Number(p.x ?? 0), Number(p.y ?? 0));
  if (Array.isArray(p) && p.length >= 2) return vec(Number(p[0]), Number(p[1]));
  return null;
}

/** SMAbilitiesB.homer_setup_ok (:1114): every model wholly within 3" of the token. */
export function homerSetupOk(env: HookEnv, unitId: string, positions: unknown[], models: unknown[] = []): boolean {
  if (unitId === '') return false;
  const tok = homerToken(env, unitId);
  if (Object.keys(tok).length === 0 || !Array.isArray(positions) || positions.length === 0) return false;
  const tp = vec(Number(tok.x ?? 0), Number(tok.y ?? 0));
  const unitModels: unknown[] = Array.isArray(models) && models.length > 0 ? models : (unit(env.state, unitId).models ?? []);
  let any = false;
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (p === null || p === undefined) continue;
    const v = toV(p);
    if (v === null) continue;
    const m = i < unitModels.length && isDict(unitModels[i]) ? (unitModels[i] as Dict) : {};
    const r = Object.keys(m).length > 0 ? modelRadiusPx(m) : (16.0 / 25.4) * PX_PER_INCH;
    if (vdist(v, tp) + r > HOMER_SETUP_IN * PX_PER_INCH + 0.5) return false;
    any = true;
  }
  return any;
}

/**
 * SMAbilitiesB.on_rapid_ingress_setup (:1150): remove the token, refund 1 CP,
 * mark the once-per-battle use (Godot wrote the UnitAbilityManager in place;
 * here its diffs lead the returned list).
 */
export function onRapidIngressSetup(env: HookEnv, unitId: string, positions: unknown[]): Change[] {
  if (!homerSetupOk(env, unitId, positions)) return [];
  const owner = gint(unit(env.state, unitId).owner, 0);
  const cp = playerCp(env.state, owner);
  const diffs: Change[] = [...markBattleUseDiffs(env, unitId, 'teleport_homer')];
  diffs.push({ op: 'remove', path: `units.${unitId}.flags.${F_HOMER}` } as Change, { op: 'set', path: `players.${owner}.cp`, value: cp + 1 } as Change);
  gameLog(env.ctx, owner, `Teleport Homer: ${unitName(env.state, unitId)} arrives within 3" of its token — RAPID INGRESS is -1 CP (1 CP refunded); the token is removed`);
  log(env, `Teleport Homer used by ${unitId} (Rapid Ingress -1 CP refunded)`);
  return diffs;
}

// ===========================================================================
// Registration
// ===========================================================================

/** Register the SMAbilitiesB hook implementations. */
export function registerSmAbilitiesB(codex: CodexHooks): CodexHooks {
  const S = 'SMAbilitiesB';
  codex.register('action_ignores_engaged_and_shocked', (env, u) => actionIgnoresEngagedAndShocked(env, u), `${S}.action_ignores_engaged_and_shocked`);
  codex.register('action_keeps_shooting', (env, u) => actionKeepsShooting(env, u), `${S}.action_keeps_shooting`);
  codex.register('allocated_damage', (env, dmg, t, m, minus) => allocatedDamage(env, dmg, t, m, minus ?? 0), `${S}.allocated_damage`);
  codex.register('apply_list_build', (env, uid, u) => applyListBuild(env, uid, u), `${S}.apply_list_build`);
  codex.register('can_use', (env, player, sid, tid, ctx) => (handlesId(sid) ? canUse(env, player, sid, tid, ctx) : undefined), `${S}.can_use`);
  codex.register('conditional_fnp', (env, u, psy, mortal) => conditionalFnp(env, u, psy, mortal), `${S}.conditional_fnp`);
  // Cached per (tracked state, epoch, unit): asked for every (model, observer) pair of the hidden test (perf).
  codex.register('detection_range_bonus', (env, u) => unitNumberMemo(env.state, 'smb:detection', u, () => detectionRangeBonus(env, u)), `${S}.detection_range_bonus`);
  codex.register('handles_id', (_env, sid) => handlesId(sid), `${S}.handles_id`);
  codex.register('hazard_roll_modifier', (env, a, w) => hazardRollModifier(env, a, w), `${S}.hazard_roll_modifier`);
  codex.register('homer_setup_ok', (env, uid, positions, models) => homerSetupOk(env, uid, positions, models ?? []), `${S}.homer_setup_ok`);
  codex.register('incoming_wound_penalty', (env, t, s, tough) => incomingWoundPenalty(env, t, s, tough), `${S}.incoming_wound_penalty`);
  codex.register('incoming_wound_penalty_source', (env, t, s, tough) => incomingWoundPenaltySource(env, t, s, tough), `${S}.incoming_wound_penalty_source`);
  codex.register('merge_attack_mods', (env, m, a, t, w, melee, board, bearers) => mergeAttackMods(env, m, a, t, w, melee, board ?? {}, bearers ?? []), `${S}.merge_attack_mods`);
  codex.register('model_oc', (env, u, m, oc) => modelOc(env, u, m, oc), `${S}.model_oc`);
  codex.register('move_keeps_action_eligibility', (env, u) => moveKeepsActionEligibility(env, u), `${S}.move_keeps_action_eligibility`);
  codex.register('on_movement_phase_end', (env, player) => onMovementPhaseEnd(env, player), `${S}.on_movement_phase_end`);
  codex.register('on_phase_transition', forFaction(ADEPTUS_ASTARTES, (env, o: number, n: number) => onPhaseTransition(env, o, n)), `${S}.on_phase_transition`);
  codex.register('on_rapid_ingress_setup', (env, uid, positions) => onRapidIngressSetup(env, uid, positions), `${S}.on_rapid_ingress_setup`);
  codex.register('on_unit_has_shot', (env, uid) => onUnitHasShot(env, uid), `${S}.on_unit_has_shot`);
  codex.register('phase_start_entries', (env, ph, existing) => phaseStartEntries(env, ph, existing ?? []), `${S}.phase_start_entries`);
  codex.register('save_roll_bonus', (env, t) => saveRollBonus(env, t), `${S}.save_roll_bonus`);
  codex.register('transport_allows_shock_disembark', (env, t) => transportAllowsShockDisembark(env, t), `${S}.transport_allows_shock_disembark`);
  codex.register('transport_grants_assault_disembark', (env, t) => transportGrantsAssaultDisembark(env, t), `${S}.transport_grants_assault_disembark`);
  codex.register('use', (env, player, sid, tid, ctx) => (handlesId(sid) ? selfApplied(use(env, player, sid, tid, ctx)) : undefined), `${S}.use`);
  codex.register('veil_of_time_active', (env, uid) => veilOfTimeActive(env, uid), `${S}.veil_of_time_active`);
  codex.register('window_offers', (env, player, windowId, ctx) => windowOffers(env, player, windowId, ctx), `${S}.window_offers`);
  return codex;
}

