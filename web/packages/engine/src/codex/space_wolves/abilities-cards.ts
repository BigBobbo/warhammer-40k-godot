// Codex: Space Marines (11e) Space Wolves activated abilities (checklist 3.7,
// session Z3b): port of 40k/scripts/codex/space_wolves/SWAbilities11e.gd:1243-1842
// — the ability cards in the stratagem-window framework (window_offers /
// phase_start_entries / can_use / use), Hammer Blow's unit_has_fought window,
// healing, mortal wounds and the synchronous AI scores.
//
// use(): Godot applied the ability's diffs to GameState (and, for Haywire
// Mine, UnitAbilityManager's once-per-battle ledger) before computing the
// re-offer; here that runs on a scratch copy (custodes/common.ts withScratch)
// and every applied change is returned (the call site, stratagems/use.ts
// codexResult, applies them once). Dice: SWCommon.roll_dice makes one
// RulesEngine.make_rng() per call (ctx.seeds.make()); _mortal_wounds one for
// its first component, lazily.

import { heal } from '../heal.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { markOncePerBattleUsed } from '../../abilities/unit.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import type { HookEnv } from '../hooks.ts';
import {
  activePlayer,
  battleRound,
  codexRollDice,
  currentPhase,
  gint,
  groupLabel,
  groupTargetEntry,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  setFlagDiffs,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { enemyHeads, groupHasKeyword, isOnBattlefield, isSwArmy } from '../astartes/common.ts';
import { arrOr, dictOr, gdStr, hasLos, isDict, withScratch } from '../custodes/common.ts';
import type { Scratch } from '../custodes/common.ts';
import { mortalWoundsToUnit } from '../custodes/detachments.ts';
import { stableSort } from '../orks/abilities-helpers.ts';
import {
  F_GIFTED,
  F_GIFT_PHASE,
  F_HIGH_KING,
  F_NO_SNAP,
  F_OATH,
  F_OATH_DONE,
  F_QUARRY,
  F_QUARRY_DONE,
  F_STORM_CALLER,
  F_SUPPRESSED,
  GIFT_RANGE_IN,
  HAYWIRE_RANGE_IN,
  HURRICANE_RANGE_IN,
  KW_SW,
  OATH_KEYWORDS,
  PH_CHARGE,
  PH_COMMAND,
  PH_FIGHT,
  PH_MOVEMENT,
  PH_SHOOTING,
  PREDATORY_RANGE_IN,
  SID_PREFIX,
  ST_IN_RESERVES,
  TEMPEST_RANGE_IN,
  dist,
  display,
  engaged,
  group,
  groupHolder,
  groupShocked,
  has,
  isMv,
  isSwUnit,
  logInfo,
  phaseKey,
  phaseUseDiff,
  psychicReady,
  recordPsychicUse,
  roundUseDiff,
  sortedByDistance,
  unitOptions,
  usedInBattle,
  usedThisPhase,
  usedThisRound,
} from './abilities-core.ts';

// ---------------------------------------------------------------------------
// Window tables (:1248-1286)
// ---------------------------------------------------------------------------

export const WINDOW_ABILITIES: { readonly [windowId: string]: readonly string[] } = {
  phase_start: ['slayers_oath', 'headhunters', 'healing_balms', 'high_king_of_fenris', 'murderous_hurricane', 'tempests_wrath', 'haywire_mine'],
  unit_selected_to_move: ['gift_of_the_iron_wolf'],
  unit_ended_normal_move: ['gift_of_the_iron_wolf', 'murderous_hurricane'],
  unit_ended_advance_move: ['gift_of_the_iron_wolf', 'murderous_hurricane'],
  unit_selected_to_shoot: ['haywire_mine'],
  enemy_ended_move: ['predatory_instinct'],
  enemy_targets_unit_shooting: ['storm_caller'],
  enemy_has_shot: ['bestial_rage'],
  unit_has_fought: ['hammer_blow'],
};

export const EFFECT_TEXT: { readonly [slug: string]: string } = {
  slayers_oath: "Select one enemy CHARACTER/MONSTER/VEHICLE unit to be this unit's slayer's oath: this unit's attacks that target it ignore modifiers to BS/WS and hit rolls (Oathbound: melee +1 to hit and wound against it).",
  headhunters: "Select one enemy unit to be this unit's quarry: this unit's attacks that target it have [DEVASTATING WOUNDS] and [PRECISION]. A new quarry is selected each time it is destroyed.",
  healing_balms: 'This unit heals D3+1 wounds.',
  high_king_of_fenris: 'Once per battle round: select one friendly SPACE WOLVES unit in strategic reserves — when it makes an ingress move this phase, treat the battle round as one higher.',
  murderous_hurricane: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). Select one visible enemy unit within 12": it cannot make snap-shooting attacks this turn.',
  tempests_wrath: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). Select one visible enemy unit within 18": it is suppressed (-1 to hit) until the start of your next turn.',
  storm_caller: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). This unit has -3" detection range until the end of the phase.',
  haywire_mine: 'Once per battle: select one visible enemy unit within 6" and roll one D6 — on a 2+ it suffers D3 mortal wounds (2D3 if it is a VEHICLE).',
  gift_of_the_iron_wolf: 'Select one friendly SPACE WOLVES VEHICLE model within 3": it heals D3 wounds and its attacks ignore modifiers to hit and wound rolls until the start of your next Movement phase.',
  predatory_instinct: 'Once per battle round: that enemy unit ended a move within 8" — this unengaged unit can make a normal move of up to D6".',
  bestial_rage: 'This unit lost a wound to those attacks — it can make a surge move of up to D6+1".',
  hammer_blow: 'Select one enemy MONSTER/VEHICLE unit hit by those attacks: it is suppressed (-1 to hit) until the start of your next turn.',
};

export const REOFFER_WINDOWS: readonly string[] = ['phase_start'];
export const REOFFER_IF_ABILITY_LEFT: readonly string[] = ['unit_selected_to_move', 'unit_ended_normal_move', 'unit_ended_advance_move', 'unit_selected_to_shoot', 'enemy_has_shot'];

/** handles_id (:1273). */
export const handlesId = (sid: string): boolean => gstr(sid).startsWith(SID_PREFIX);
export const slugOf = (sid: string): string => gstr(sid).slice(SID_PREFIX.length);
export const sidOf = (slug: string): string => SID_PREFIX + slug;

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** SWCommon.roll_dice: one make_rng per call. */
function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  return codexRollDice(env.ctx.seeds.make(), count, sides);
}

// ---------------------------------------------------------------------------
// Offers (:1288-1330)
// ---------------------------------------------------------------------------

/** window_offers (:1288). Godot's static offers_suppressed = ctx.settings.offersSuppressed. */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  if (env.ctx.settings.offersSuppressed || !isSwArmy(env.state, player)) return offers;
  for (const slug of own(WINDOW_ABILITIES, windowId) ? WINDOW_ABILITIES[windowId] : []) {
    const targets = targetsFor(env, slug, player, windowId, ctx);
    if (targets.length === 0) continue;
    offers.push({
      stratagem_id: sidOf(slug),
      name: display(slug),
      cp_cost: 0,
      cost_text: 'Ability',
      effect_text: own(EFFECT_TEXT, slug) ? EFFECT_TEXT[slug] : '',
      type: 'Datasheet ability',
      is_ability: true,
      targets,
    });
  }
  if (offers.length > 0) logInfo(env, `SWAbilities11e: window ${windowId} P${player} — ability offers ${gdStr(offers.map((o) => o.name))}`);
  return offers;
}

const PHASE_NAMES: { readonly [p: number]: string } = { [PH_COMMAND]: 'command', [PH_MOVEMENT]: 'movement', [PH_SHOOTING]: 'shooting', [PH_CHARGE]: 'charge', [PH_FIGHT]: 'fight' };

/**
 * phase_start_entries (:1313): players with a phase_start offer, active player
 * first; `existing` = entries queued so far (BasePhase.gd:86 passes
 * _ev_deferred), so a player is never queued twice. Not in networked games
 * (NetworkManager: the engine is never networked).
 */
export function phaseStartEntries(env: HookEnv, phase: number, existing: readonly unknown[] = []): Dict[] {
  const out: Dict[] = [];
  if (![PH_COMMAND, PH_MOVEMENT, PH_SHOOTING, PH_CHARGE, PH_FIGHT].includes(phase)) return out;
  const active = activePlayer(env.state);
  const phaseName = PHASE_NAMES[phase];
  for (const p of [active, active === 1 ? 2 : 1]) {
    let dup = false;
    for (const e of existing) if (gint(dictOr(e).player ?? 0) === p && gstr(dictOr(e).window_id ?? '') === 'phase_start') dup = true;
    if (dup) continue;
    if (windowOffers(env, p, 'phase_start', { phase: phaseName, window_id: 'phase_start' }).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: phaseName } });
  }
  return out;
}

/** _holders (:1336). */
function holders(state: Dict, player: number, slug: string, onBoard = true): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isAlive(u)) continue;
    if (onBoard && !isOnBattlefield(u)) continue;
    out.push(uid);
  }
  return out;
}

/** _all_enemy_heads (:1348). */
function allEnemyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const eu = unit(state, uid);
    const o = gint(eu.owner, 0);
    if (o === player || o === 0 || !isAlive(eu) || headId(state, uid) !== uid) continue;
    out.push(uid);
  }
  return out;
}

/** needs_oath (:1359). */
export function needsOath(state: Dict, holderId: string): boolean {
  return battleRound(state) === 1 && !dictOr(unit(state, holderId).flags)[F_OATH_DONE];
}

/** needs_quarry (:1365). */
export function needsQuarry(state: Dict, holderId: string): boolean {
  const flags = dictOr(unit(state, holderId).flags);
  const q = gstr(flags[F_QUARRY] ?? '');
  if (q !== '') return !isAlive(unit(state, q));
  return battleRound(state) === 1 && !flags[F_QUARRY_DONE];
}

function healable(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) {
    for (const m0 of arrOr(unit(state, gid).models)) {
      const m = dictOr(m0);
      if (!(m.alive ?? true) || gint(m.current_wounds ?? m.wounds ?? 1) < gint(m.wounds ?? 1)) return true;
    }
  }
  return false;
}

/** _visible (:314): LOS between the two heads. */
function visible(env: HookEnv, fromId: string, toId: string): boolean {
  return hasLos(env, env.state, headId(env.state, fromId), headId(env.state, toId));
}

function enemiesInRangeVisible(env: HookEnv, fromId: string, player: number, rangeIn: number, needVisible = true): string[] {
  const state = env.state;
  const out: string[] = [];
  for (const eid of enemyHeads(state, player)) {
    if (dist(state, fromId, eid) > rangeIn + 0.001) continue;
    if (needVisible && !visible(env, fromId, eid)) continue;
    out.push(eid);
  }
  return sortedByDistance(state, fromId, out);
}

/** _threat (:1582): points (+50 per CHARACTER component). */
export function threat(state: Dict, unitId: string): number {
  let s = 0.0;
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    s += Number(dictOr(u.meta).points ?? 0);
    if (hasKeyword(u, 'CHARACTER')) s += 50.0;
  }
  return s;
}

const entry = (state: Dict, unitId: string, extra: Dict = {}): Dict => groupTargetEntry(state, unitId, extra);

/** _targets (:1395). */
export function targetsFor(env: HookEnv, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const out: Dict[] = [];
  const phase = currentPhase(state);
  const ownTurn = activePlayer(state) === player;
  const c = dictOr(ctx);
  switch (slug) {
    case 'slayers_oath': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(state, player, slug, false)) {
        if (!needsOath(state, hid)) continue;
        const cands: string[] = [];
        for (const eid of allEnemyHeads(state, player)) {
          let ok = false;
          for (const kw of OATH_KEYWORDS) if (groupHasKeyword(state, eid, kw)) ok = true;
          if (ok) cands.push(eid);
        }
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => threat(state, a) > threat(state, b));
        out.push(entry(state, hid, { label: groupLabel(state, hid), secondary: unitOptions(state, cands, `Slayer's Oath: select one enemy CHARACTER/MONSTER/VEHICLE unit to be ${groupLabel(state, hid)}'s slayer's oath`) }));
      }
      break;
    }
    case 'headhunters': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(state, player, slug, false)) {
        if (!needsQuarry(state, hid)) continue;
        const cands = allEnemyHeads(state, player);
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => threat(state, a) > threat(state, b));
        out.push(entry(state, hid, { label: groupLabel(state, hid), secondary: unitOptions(state, cands, `Headhunters: select one enemy unit to be ${groupLabel(state, hid)}'s quarry`) }));
      }
      break;
    }
    case 'healing_balms': {
      if (windowId !== 'phase_start' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug) || !healable(state, hid)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'high_king_of_fenris': {
      if (windowId !== 'phase_start' || phase !== PH_MOVEMENT || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisRound(state, hid, slug)) continue;
        const res: string[] = [];
        for (const uid of Object.keys(units(state))) {
          const u = unit(state, uid);
          if (gint(u.owner, 0) !== player || gint(u.status ?? 0) !== ST_IN_RESERVES || !isAlive(u)) continue;
          if (headId(state, uid) !== uid || !groupHasKeyword(state, uid, KW_SW)) continue;
          if (u.embarked_in !== null && u.embarked_in !== undefined && gstr(u.embarked_in) !== '') continue;
          res.push(uid);
        }
        if (res.length === 0) continue;
        out.push(entry(state, hid, { label: unitName(state, hid), secondary: unitOptions(state, res, 'High King of Fenris: select one friendly SPACE WOLVES unit in strategic reserves') }));
      }
      break;
    }
    case 'murderous_hurricane':
    case 'tempests_wrath': {
      if (!ownTurn) return out;
      const wantPhase = slug === 'murderous_hurricane' ? PH_MOVEMENT : PH_SHOOTING;
      if (phase !== wantPhase) return out;
      if (windowId !== 'phase_start') {
        const mover = gstr(c.unit_id ?? '');
        if (mover === '' || groupHolder(state, mover, slug) === '') return out;
      }
      const rangeIn = slug === 'murderous_hurricane' ? HURRICANE_RANGE_IN : TEMPEST_RANGE_IN;
      for (const hid of holders(state, player, slug)) {
        if (windowId !== 'phase_start' && headId(state, hid) !== headId(state, gstr(c.unit_id ?? ''))) continue;
        if (!psychicReady(state, hid, slug)) continue;
        const cands = enemiesInRangeVisible(env, hid, player, rangeIn);
        if (cands.length === 0) continue;
        out.push(entry(state, headId(state, hid), { holder: hid, label: groupLabel(state, hid), secondary: unitOptions(state, cands, `${display(slug)}: select one visible enemy unit within ${Math.trunc(rangeIn)}"`) }));
      }
      break;
    }
    case 'storm_caller': {
      if (windowId !== 'enemy_targets_unit_shooting' || ownTurn) return out;
      const targeted = arrOr(c.target_unit_ids).map((x) => gstr(x));
      for (const hid of holders(state, player, slug)) {
        let hitMe = false;
        for (const gid of group(state, hid)) if (targeted.includes(gid) || targeted.includes(headId(state, gid))) hitMe = true;
        if (!hitMe || !psychicReady(state, hid, slug)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'haywire_mine': {
      if (!ownTurn || phase !== PH_SHOOTING) return out;
      if (windowId === 'unit_selected_to_shoot') {
        const shooter = gstr(c.unit_id ?? '');
        if (shooter === '' || groupHolder(state, shooter, slug) === '') return out;
      }
      for (const hid of holders(state, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && headId(state, hid) !== headId(state, gstr(c.unit_id ?? ''))) continue;
        if (usedInBattle(state, hid, slug)) continue;
        const cands = enemiesInRangeVisible(env, hid, player, HAYWIRE_RANGE_IN);
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => Number(groupHasKeyword(state, a, 'VEHICLE')) > Number(groupHasKeyword(state, b, 'VEHICLE')));
        out.push(entry(state, headId(state, hid), { holder: hid, secondary: unitOptions(state, cands, 'Haywire Mine: select one visible enemy unit within 6" (2D3 mortal wounds vs a VEHICLE)') }));
      }
      break;
    }
    case 'gift_of_the_iron_wolf': {
      if (!ownTurn || phase !== PH_MOVEMENT) return out;
      const mover = gstr(c.unit_id ?? '');
      const hid = mover !== '' ? groupHolder(state, mover, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || usedThisPhase(state, hid, slug)) return out;
      const cands: string[] = [];
      for (const vid of Object.keys(units(state))) {
        const v = unit(state, vid);
        if (gint(v.owner, 0) !== player || !hasKeyword(v, 'VEHICLE') || !isSwUnit(state, v) || !isOnBattlefield(v)) continue;
        if (gstr(dictOr(v.flags)[F_GIFT_PHASE] ?? '') === phaseKey(state)) continue;
        if (unitDistanceInches(unit(state, hid), v) <= GIFT_RANGE_IN + 0.001) cands.push(vid);
      }
      if (cands.length === 0) return out;
      out.push(entry(state, headId(state, mover), { holder: hid, secondary: unitOptions(state, cands, `Gift of the Iron Wolf: select one friendly SPACE WOLVES VEHICLE model within 3" of ${unitName(state, hid)}`) }));
      break;
    }
    case 'predatory_instinct': {
      if (windowId !== 'enemy_ended_move' || ownTurn || phase !== PH_MOVEMENT) return out;
      const mover = gstr(c.enemy_unit_id ?? '');
      if (mover === '') return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisRound(state, hid, slug) || engaged(state, hid)) continue;
        if (dist(state, hid, mover) > PREDATORY_RANGE_IN + 0.001) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'bestial_rage': {
      if (windowId !== 'enemy_has_shot' || ownTurn || phase !== PH_SHOOTING) return out;
      const wounded = arrOr(c.wounded_unit_ids).map((x) => gstr(x));
      for (const hid of holders(state, player, slug)) {
        let lost = false;
        for (const gid of group(state, hid)) if (wounded.includes(gid)) lost = true;
        if (!lost || engaged(state, hid) || groupShocked(state, hid) || usedThisPhase(state, hid, slug)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'hammer_blow': {
      if (windowId !== 'unit_has_fought' || phase !== PH_FIGHT) return out;
      const fighter = gstr(c.unit_id ?? '');
      const hid = fighter !== '' ? groupHolder(state, fighter, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || usedThisPhase(state, hid, slug)) return out;
      const cands: string[] = [];
      for (const tid of arrOr(c.hit_unit_ids)) {
        const h = headId(state, gstr(tid));
        const hu = unit(state, h);
        if (gint(hu.owner, 0) === player || !isAlive(hu) || cands.includes(h) || !isMv(state, h)) continue;
        cands.push(h);
      }
      if (cands.length === 0) return out;
      stableSort(cands, (a, b) => threat(state, a) > threat(state, b));
      out.push(entry(state, headId(state, fighter), { holder: hid, secondary: unitOptions(state, cands, 'Hammer Blow: select one enemy MONSTER/VEHICLE unit hit by those attacks — it is suppressed') }));
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hammer Blow window (FightPhase hooks, :1591-1617)
// ---------------------------------------------------------------------------

/** unit_has_fought_entries (:1581). Godot's static offers_suppressed = ctx.settings.offersSuppressed. */
export function unitHasFoughtEntries(env: HookEnv, unitId: string, hitUnitIds: readonly unknown[]): Dict[] {
  if (env.ctx.settings.offersSuppressed || unitId === '' || groupHolder(env.state, unitId, 'hammer_blow') === '') return [];
  logInfo(env, `SWAbilities11e: Hammer Blow — ${unitId} has fought; enemy units hit by those attacks: ${gdStr(hitUnitIds)}`);
  const owner = gint(unit(env.state, unitId).owner, 0);
  const ctx: Dict = { phase: 'fight', unit_id: unitId, hit_unit_ids: hitUnitIds.slice() };
  const c: Dict = structuredClone(ctx);
  c.window_id = 'unit_has_fought';
  if (windowOffers(env, owner, 'unit_has_fought', c).length === 0) return [];
  return [{ player: owner, window_id: 'unit_has_fought', ctx }];
}

/** melee_hit_unit_ids (:1606). */
export function meleeHitUnitIds(assignments: readonly unknown[], dice: readonly unknown[]): string[] {
  const hitWeapons = new Set<string>();
  let anyHitDice = false;
  for (const d of dice) {
    if (!isDict(d) || gstr(d.context ?? '') !== 'hit_roll_melee') continue;
    anyHitDice = true;
    if (gint(d.successes ?? 0) > 0) hitWeapons.add(gstr(d.weapon ?? ''));
  }
  const out: string[] = [];
  for (const a of assignments) {
    if (!isDict(a)) continue;
    const tid = gstr(a.target ?? a.target_unit_id ?? '');
    if (tid === '' || out.includes(tid)) continue;
    if (anyHitDice && !hitWeapons.has(gstr(a.weapon ?? '')) && !hitWeapons.has('')) continue;
    out.push(tid);
  }
  return out;
}

// ---------------------------------------------------------------------------
// can_use / use (:1619-1680)
// ---------------------------------------------------------------------------

/** can_use (:1619). */
export function canUse(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const slug = slugOf(sid);
  for (const t of targetsFor(env, slug, player, gstr(dictOr(context).window_id ?? ''), dictOr(context))) if (gstr(t.unit_id ?? '') === targetUnitId) return { can_use: true, reason: '' };
  return { can_use: false, reason: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now` };
}

/** use (:1627). */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const state = env.state;
  const ctx = dictOr(context);
  const slug = slugOf(sid);
  const windowId = gstr(ctx.window_id ?? '');
  let ent: Dict = {};
  for (const t of targetsFor(env, slug, player, windowId, ctx)) if (gstr(t.unit_id ?? '') === targetUnitId) ent = t;
  if (Object.keys(ent).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(ctx.secondary_id ?? '');
  if (own(ent, 'secondary')) {
    if (!arrOr(dictOr(ent.secondary).options).some((o) => gstr(dictOr(o).id ?? '') === secondary)) return { success: false, error: `${display(slug)} needs a valid target unit`, diffs: [] };
  }
  const holder = gstr(ent.holder ?? targetUnitId);
  let res: Dict = {};
  const { diffs } = withScratch(state, (s) => {
    res = applyAbility(env, s, slug, player, targetUnitId, holder, secondary);
    s.apply(arrOr(res.diffs) as Change[]);
  });
  const logText = gstr(res.log ?? '');
  if (logText !== '') {
    logInfo(env, `SWAbilities11e: ${logText}`);
    gameLog(env.ctx, player, logText, logText); // _event_log: the logger line as before
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup = dictOr(res.followup);
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = structuredClone(ctx);
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    // Godot re-reads GameState after applying: the offers left are computed on the post-use state.
    const left = withScratch(state, (s) => {
      s.apply(diffs);
      const e2: HookEnv = { ctx: env.ctx, state: s.state };
      let l: Dict[] = windowOffers(e2, player, windowId, wctx);
      if (REOFFER_WINDOWS.includes(windowId) && l.length === 0) l = getAllWindowOffers(env.ctx, s.state, player, windowId, wctx) as Dict[];
      return l;
    }).result;
    if (left.length > 0) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

/** heal_diffs (:1712): a wounded model first; with none wounded, a destroyed (placed) model returns with 1 wound. */
export function healDiffs(state: Dict, unitId: string, amount: number): Dict {
  const diffs: Change[] = [];
  let healed = 0;
  let revived = 0;
  const sim = new Map<string, { gid: string; idx: number; alive: boolean; cw: number }>();
  const comps = group(state, unitId);
  const stOf = (gid: string, idx: number, m: Dict) => sim.get(`${gid}:${idx}`) ?? { gid, idx, alive: Boolean(m.alive ?? true), cw: gint(m.current_wounds ?? m.wounds ?? 1) };
  for (let i = 0; i < amount; i++) {
    let done = false;
    for (const gid of comps) {
      const models = arrOr(unit(state, gid).models) as Dict[];
      for (let idx = 0; idx < models.length; idx++) {
        const m = dictOr(models[idx]);
        const st = stOf(gid, idx, m);
        if (st.alive && st.cw < gint(m.wounds ?? 1)) {
          st.cw += 1;
          sim.set(`${gid}:${idx}`, st);
          healed += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (done) continue;
    for (const gid of comps) {
      const models = arrOr(unit(state, gid).models) as Dict[];
      for (let idx = 0; idx < models.length; idx++) {
        const m = dictOr(models[idx]);
        const st = stOf(gid, idx, m);
        if (!st.alive && m.position !== null && m.position !== undefined) {
          st.alive = true;
          st.cw = 1;
          sim.set(`${gid}:${idx}`, st);
          revived += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) break;
  }
  for (const st of sim.values()) {
    diffs.push({ op: 'set', path: `units.${st.gid}.models.${st.idx}.current_wounds`, value: st.cw } as Change);
    diffs.push({ op: 'set', path: `units.${st.gid}.models.${st.idx}.alive`, value: st.alive } as Change);
  }
  return { diffs, healed, revived };
}

/** _psychic_roll (:487): the D6 (a 1: battle-shocked) + the budget diffs. */
function psychicRoll(env: HookEnv, state: Dict, holderId: string, slug: string): Dict {
  const roll = gint(rollDice(env, 1)[0]);
  const diffs: Change[] = recordPsychicUse(env, state, holderId, slug);
  let note = `psychic roll ${roll}`;
  if (roll === 1) {
    for (const gid of group(state, holderId)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
    note += ' — a 1: the unit is battle-shocked';
  }
  return { roll, diffs, note };
}

/** _apply (:1764), on the scratch state (Haywire Mine's ledger write lands there first, as in Godot). */
function applyAbility(env: HookEnv, s: Scratch, slug: string, player: number, uid: string, holder: string, secondary: string): Dict {
  const state = s.state;
  const name = groupLabel(state, uid);
  switch (slug) {
    case 'slayers_oath': {
      const diffs = setFlagDiffs([holder], F_OATH, secondary);
      diffs.push(...setFlagDiffs([holder], F_OATH_DONE, true));
      return { diffs, log: `Slayer's Oath: ${groupLabel(state, secondary)} is ${unitName(state, holder)}'s slayer's oath — attacks against it ignore modifiers to BS/WS and hit rolls (Oathbound: melee +1 to hit and wound)` };
    }
    case 'headhunters': {
      const diffs = setFlagDiffs([holder], F_QUARRY, secondary);
      diffs.push(...setFlagDiffs([holder], F_QUARRY_DONE, true));
      return { diffs, log: `Headhunters: ${groupLabel(state, secondary)} is ${groupLabel(state, holder)}'s quarry — their attacks against it have [DEVASTATING WOUNDS] and [PRECISION]` };
    }
    case 'healing_balms': {
      const d3 = gint(rollDice(env, 1, 3)[0]);
      const amount = d3 + 1;
      const h = heal(env, state, uid, amount, () => healDiffs(state, uid, amount));
      const diffs = h.diffs as Change[];
      diffs.push(phaseUseDiff(state, holder, slug));
      return { diffs, log: `Healing Balms: ${name} heals D3+1 = ${d3}+1 = ${amount} wound(s) (${gint(h.healed)} wound(s) restored, ${gint(h.revived)} model(s) returned)` };
    }
    case 'high_king_of_fenris': {
      const diffs = setFlagDiffs(group(state, secondary), F_HIGH_KING, { round: battleRound(state), player });
      diffs.push(roundUseDiff(state, holder, slug));
      return { diffs, log: `High King of Fenris: when ${groupLabel(state, secondary)} makes an ingress move this phase, the battle round counts as ${battleRound(state) + 1}` };
    }
    case 'murderous_hurricane': {
      const pr = psychicRoll(env, state, holder, slug);
      const diffs = pr.diffs as Change[];
      diffs.push(...setFlagDiffs(group(state, secondary), F_NO_SNAP, { player }));
      return { diffs, log: `Murderous Hurricane (${unitName(state, holder)}): ${gstr(pr.note)} — ${groupLabel(state, secondary)} cannot make snap-shooting attacks this turn` };
    }
    case 'tempests_wrath': {
      const pr = psychicRoll(env, state, holder, slug);
      const diffs = pr.diffs as Change[];
      diffs.push(...setFlagDiffs(group(state, secondary), F_SUPPRESSED, { player, source: "Tempest's Wrath" }));
      return { diffs, log: `Tempest's Wrath (${unitName(state, holder)}): ${gstr(pr.note)} — ${groupLabel(state, secondary)} is suppressed (-1 to hit) until the start of your next turn` };
    }
    case 'storm_caller': {
      const pr = psychicRoll(env, state, holder, slug);
      const diffs = pr.diffs as Change[];
      diffs.push(...setFlagDiffs(group(state, holder), F_STORM_CALLER, true));
      return { diffs, log: `Storm Caller (${unitName(state, holder)}): ${gstr(pr.note)} — ${name} has -3" detection range until the end of the phase` };
    }
    case 'haywire_mine': {
      // _mark_battle_use: UnitAbilityManager wrote its ledger in place (applied to the scratch state now).
      markOncePerBattleUsed(state, s.tx, holder, display(slug));
      const roll = gint(rollDice(env, 1)[0]);
      if (roll < 2) return { diffs: [], log: `Haywire Mine: ${name} rolls ${roll} — no effect on ${groupLabel(state, secondary)}` };
      const vehicle = groupHasKeyword(state, secondary, 'VEHICLE');
      const dice = rollDice(env, vehicle ? 2 : 1, 3);
      let mw = 0;
      for (const d of dice) mw += gint(d);
      const res = mortalWoundsToUnit(env, state, secondary, mw, () => env.ctx.seeds.make());
      return { diffs: res.diffs, log: `Haywire Mine: ${name} rolls ${roll} — ${groupLabel(state, secondary)} suffers ${vehicle ? `2D3 ${gdStr(dice)}` : `D3 ${gdStr(dice)}`} = ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'gift_of_the_iron_wolf': {
      const d3 = gint(rollDice(env, 1, 3)[0]);
      const h = heal(env, state, secondary, d3, () => healDiffs(state, secondary, d3));
      const diffs = h.diffs as Change[];
      diffs.push(phaseUseDiff(state, holder, slug));
      diffs.push(...setFlagDiffs([secondary], F_GIFT_PHASE, phaseKey(state)));
      diffs.push(...setFlagDiffs([secondary], F_GIFTED, { player, phase_key: phaseKey(state) }));
      return { diffs, log: `Gift of the Iron Wolf (${unitName(state, holder)}): ${unitName(state, secondary)} heals D3 = ${d3} (${gint(h.healed)} wound(s) restored); its attacks ignore modifiers to hit and wound rolls until the start of your next Movement phase` };
    }
    case 'predatory_instinct': {
      const r = gint(rollDice(env, 1)[0]);
      return {
        diffs: [roundUseDiff(state, holder, slug)],
        followup: { type: 'reactive_normal_move', unit_id: headId(state, uid), max_inches: r, source: 'Predatory Instinct' },
        log: `Predatory Instinct: ${name} rolls D6 = ${r} — normal move of up to ${r}"`,
      };
    }
    case 'bestial_rage':
      return {
        diffs: [phaseUseDiff(state, holder, slug)],
        followup: { type: 'surge_move', unit_id: headId(state, uid), source: 'Bestial Rage', roll_bonus: 1 },
        log: `Bestial Rage: ${name} makes a surge move of up to D6+1"`,
      };
    case 'hammer_blow': {
      const diffs = setFlagDiffs(group(state, secondary), F_SUPPRESSED, { player, source: 'Hammer Blow' });
      diffs.push(phaseUseDiff(state, holder, slug));
      return { diffs, log: `Hammer Blow: ${groupLabel(state, secondary)} is suppressed (-1 to hit) until the start of your next turn` };
    }
  }
  return { diffs: [] };
}

// ---------------------------------------------------------------------------
// AI — synchronous scores (:1828)
// ---------------------------------------------------------------------------

/** ai_score (:1828): AIDecisionMaker.decide_window_stratagem uses abilities scoring >= 1.0. */
export function aiScore(_player: number, sid: string, _targetUnitId: string, _windowId: string, _ctx: Dict): number {
  switch (slugOf(sid)) {
    case 'slayers_oath':
    case 'headhunters':
    case 'healing_balms':
    case 'haywire_mine':
    case 'hammer_blow':
    case 'tempests_wrath':
      return 3.0;
    case 'gift_of_the_iron_wolf':
      return 2.0;
    case 'murderous_hurricane':
      return 1.5;
    default:
      return 0.0;
  }
}

