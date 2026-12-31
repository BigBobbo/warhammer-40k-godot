// Codex: Orks (11e) datasheet abilities — the activated abilities offered
// through the stratagem-window framework, their resolution, the AI scores and
// the automatic triggers (OrkAbilities11e.gd:1381-2489 minus the expiry):
//   window_offers / _targets   offers per window ("ork11e_ab_<slug>", 0 CP)
//   use / _apply                USE_WINDOW_STRATAGEM on an ability
//   after_unit_shot             post-shot abilities with exactly one unit hit
//   ai_score                    AIDecisionMaker's score of an offer
//   on_charge_move_ended (Mobbed), on_movement_phase_end (Thievin' Scavengers),
//   on_disembark (Idol of Belligerence, Beastscent), on_advance_move_ended
//   (Shokk-boosta hazards)
//
// Godot applies its diffs to GameState inside use() / the triggers and returns
// them ("already applied"). Here nothing is written: every function returns
// the diffs for the caller to apply. Where Godot reads its own writes before
// returning (use()'s re-offer check, after_unit_shot between abilities,
// on_movement_phase_end between objectives), the read is made on a copy with
// those diffs applied, so the result is the same.

import { heal } from '../heal.ts';
import { appliedView, cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { hazardRolls } from '../../damage/hazardous.ts';
import { applyMortalWoundsToUnit } from '../../damage/mortal-wounds.ts';
import { checkAllObjectives } from '../../missions/control.ts';
import { secureObjective } from '../../missions/secured.ts';
import type { HookEnv } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, orkD3, orkD6, battleRound, currentPhase, gbool, gint, gstr, isBattleShocked, isOnBattlefield, phaseKey, points, setFlagDiffs, targetEntry, turnKey, unit, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  F_BEASTSCENT,
  F_BOSS_AMMO_RUNT,
  F_BURNA_BOMBED,
  F_BUSTED,
  F_DA_JUMP_DS,
  F_ENGINE,
  F_FOUND_EM,
  F_KNOW_WOTZ,
  F_MADCAP,
  F_NO_OVERWATCH,
  F_PULSA_TARGET,
  F_ROKKIT_CHARGE,
  F_SHOKK_BOOSTA,
  F_SQUIG_COVERED,
  F_USES,
  F_AMMO_RUNTS,
  F_WARPATH,
  armyUseDiff,
  armyUsedThisPhase,
  armyUsedThisRound,
  armyUses,
  group,
  groupHasKeyword,
  groupHeadId,
  groupHolder,
  groupRiledUp,
  has,
  hasId,
  healDiffs,
  rileUpDiffs,
  unitWoundsLost,
  useDiff,
  usedInBattle,
  usedThisPhase,
  usedThisRound,
  usedThisTurn,
} from './abilities.ts';
import {
  display,
  embarkedUnits,
  engaged,
  engagedEnemyIds,
  enemyHeads,
  eventLog,
  friendlyHeads,
  gretchinAlive,
  hasRanged,
  isMonsterOrVehicleId,
  lazyRng,
  logInfo,
  madcapEffect,
  makeRng,
  modelsEngagedWith,
  ownModelsWithin,
  postShotCandidates,
  rileValue,
  stableSort,
  targetLoneOperative,
  unitIsHidden,
  visible,
  within,
  controlledObjectivesInRange,
} from './abilities-helpers.ts';
import { battleShockRoll, clearBattleShockDiffs, engineOf, groupFlag, shokkBoostaActive, strategicReservesDiffs } from './abilities-combat.ts';
import { canUsePsychic, enhAfterUnitShot, enhAiScore, enhHandlesId, enhPsychicReroll, enhUse, enhWindowOffers, recordPsychicUse } from './abilities-bridge.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const SID_PREFIX = 'ork11e_ab_';

/** OrkAbilities11e.WINDOW_ABILITIES: window id -> slugs offered there (:1392-1409). */
export const WINDOW_ABILITIES: { readonly [w: string]: readonly string[] } = Object.freeze({
  unit_selected_to_shoot: ['boss_ammo_runt', 'ammo_runts', 'pulsa_rokkit'],
  unit_has_shot: ['rokkit_barrage', 'squig_barrage', 'bust_em', 'madcap_artillery'],
  unit_selected_to_move: ['intimidating_motivation', 'get_back_in_da_race', 'keep_huntin', 'clever_know_wotz', 'shokk_boosta', 'found_em', 'drive_by_skorchin'],
  unit_ended_normal_move: ['bomb_squigs', 'bomb_squig', 'gut_hatch', 'intimidating_motivation', 'get_back_in_da_race', 'keep_huntin', 'clever_know_wotz', 'found_em', 'drive_by_skorchin'],
  movement_phase_start: ['makari', 'da_jump'],
  movement_phase_end: ['da_jump'],
  enemy_ended_move: ['supreme_kunnin'],
  unit_selected_to_fight: ['rokkit_charge', 'warpath'],
  unit_ended_charge_move: ['krushin_impetus'],
  fight_phase_end: ['kunnin_infiltrator', 'aerial_manoover', 'burna_bomb', 'boom_bomb'],
  battle_shock_step_start: ['crude_surgery', 'fix_dat_armour_up', 'push_dat_bit_back_in', 'full_throttle', 'shokk_attack_engine'],
  unit_battle_shocked: ['thatll_learn_ya'],
});

/** OrkAbilities11e.EFFECT_TEXT (:1411-1445). */
export const EFFECT_TEXT: { readonly [slug: string]: string } = Object.freeze({
  boss_ammo_runt: "Once per battle: this model's ranged attacks have +1 to hit rolls.",
  ammo_runts: "Once per battle: this unit's ranged attacks have +1 to hit rolls.",
  pulsa_rokkit: 'Once per battle: select one enemy MONSTER/VEHICLE unit within 24". This unit\'s attacks that target that unit have +1 AP and [LETHAL HITS].',
  bomb_squigs: 'Once per turn, twice per battle: select one visible enemy unit within 12" and roll one D6 — on a 3+ it suffers D3 mortal wounds.',
  bomb_squig: 'Once per battle: select one visible enemy unit within 12" and roll one D6 — on a 3+ it suffers D3 mortal wounds.',
  rokkit_charge: 'This unit made a charge move: its melee attacks have +1 A and S and [HAZARDOUS].',
  krushin_impetus: 'Select one enemy unit engaged with this unit: roll one D6 per model in this unit engaged with it — each 3+ inflicts 1 mortal wound.',
  intimidating_motivation: 'Once per battle round, per army: one friendly ORKS unit within 6" is no longer battle-shocked and is riled up until the start of your next turn.',
  get_back_in_da_race: 'Once per battle round, per army: one friendly SPEED FREEKS unit within 6" (and units embarked in it) is no longer battle-shocked and is riled up until the start of your next turn.',
  keep_huntin: 'Once per battle round, per army: one friendly BEAST SNAGGA unit within 6" is no longer battle-shocked and is riled up until the start of your next turn.',
  clever_know_wotz: 'One friendly ORKS VEHICLE model (excluding AIRCRAFT/TITANIC) within 3" heals D3 wounds; its attacks have +1 to hit rolls until the start of your next Movement phase.',
  makari: 'Once per battle, per army: select up to as many friendly ORKS units as the battle round number — they are riled up until the start of your next turn.',
  found_em: 'Select one enemy unit within 12": it has +3" detection range until the end of the turn.',
  drive_by_skorchin: 'Select one visible enemy unit (excluding MONSTER/VEHICLE) within 6": it cannot be targeted with the Fire Overwatch stratagem until the end of the turn.',
  gut_hatch: 'Units embarked within this unit can make an assault disembark move.',
  shokk_boosta: 'This advance roll is a 6 and this unit can move through all types of model; when it ends that advance move, make a hazard roll for each of its models.',
  supreme_kunnin: 'Once per phase, per army: this unit makes a normal move of up to D6" (or up to 5" if it is riled up).',
  warpath: 'Psychic roll (D6, on a 1 this unit is battle-shocked). Melee attacks gain the Warpath effect and [PSYCHIC].',
  da_jump: 'Psychic roll (D6, on a 1 this unit is battle-shocked). Place this unit in strategic reserves; it has Deep Strike.',
  kunnin_infiltrator: 'Every model in this unit is hidden and unengaged: place this unit in strategic reserves.',
  aerial_manoover: 'This unit is unengaged: place this unit in strategic reserves.',
  burna_bomb: 'Select one visible enemy unit (excluding Lone Operative and MONSTER/VEHICLE) within 36" and roll one D6 — on a 2+: D3 mortal wounds, it cannot be hidden and ranged attacks that target it have [IGNORES COVER] until the end of your next turn.',
  boom_bomb: 'Select one visible enemy unit (excluding Lone Operative) within 24" and roll one D6 — 1-3: D3 mortal wounds; 4-5: 3 mortal wounds; 6: D3+3 mortal wounds.',
  rokkit_barrage: 'Select one enemy unit hit by this unit\'s attacks: it makes a battle-shock roll with -1.',
  squig_barrage: "Select one enemy unit (excluding MONSTER/VEHICLE) hit by this unit's Squig Launchas: until the start of your next turn its attacks have -1 to hit rolls.",
  bust_em: "Select one enemy unit hit by this unit's attacks: until the end of the turn, friendly SPEED FREEKS units' attacks that target it have [LETHAL HITS].",
  madcap_artillery: "Select one enemy unit hit by this unit's attacks: until the start of your next turn it is wobbled / zapped / smashed / grounded (by the Mek Gunz' weapon).",
  crude_surgery: 'This unit heals 3 wounds (Catch Dat Red Bit, once per battle: +D3).',
  fix_dat_armour_up: 'Once per battle: this unit heals 3 wounds.',
  push_dat_bit_back_in: 'Once per battle: one friendly BEAST SNAGGA unit within 6" heals 3 wounds.',
  full_throttle: 'Select one Throttlerokkit Shokka Engine ability; this unit has it until the start of your next Command phase.',
  shokk_attack_engine: 'This unit is unengaged: place it in strategic reserves.',
  thatll_learn_ya: 'Once per battle round: roll one D3 — that many Gretchin models in this unit are destroyed and this unit is no longer battle-shocked.',
});

/** Windows that re-open after a use with what is still on offer (:1935-1939). */
export const REOFFER_WINDOWS: readonly string[] = ['battle_shock_step_start', 'movement_phase_start', 'movement_phase_end', 'fight_phase_end'];
export const REOFFER_IF_ABILITY_LEFT: readonly string[] = ['unit_selected_to_shoot', 'unit_selected_to_move', 'unit_ended_normal_move', 'unit_has_shot'];

export const PSY_DA_JUMP = 'Da Jump (psychic level 1)';
export const PSY_WARPATH = 'Warpath (psychic level 1)';
export const PSY_BEASTSCENT = 'Beastscent (psychic level 1)';

export function handlesId(sid: string): boolean {
  return String(sid).startsWith(SID_PREFIX);
}
export function slugOf(sid: string): string {
  return String(sid).slice(SID_PREFIX.length);
}
export function sidOf(slug: string): string {
  return SID_PREFIX + slug;
}

/** The state after `diffs` (Godot's GameState once apply_state_changes ran), as a new env (read-only: core/diff.ts appliedView). */
function withApplied(env: HookEnv, diffs: readonly Change[]): HookEnv {
  if (diffs.length === 0) return env;
  return { ctx: env.ctx, state: appliedView(env.state, diffs) };
}

// --- offers (:1461-1500) ------------------------------------------------------------

/** OrkAbilities11e.window_offers(player, window_id, ctx) (+ the enhancement offers, WP-O5). */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  for (const slug of WINDOW_ABILITIES[windowId] ?? []) {
    const tg = targets(env, slug, player, windowId, ctx);
    if (tg.length === 0) continue;
    offers.push({
      stratagem_id: sidOf(slug),
      name: display(slug),
      cp_cost: 0,
      cost_text: 'Ability',
      effect_text: EFFECT_TEXT[slug] ?? '',
      type: 'Datasheet ability',
      is_ability: true,
      targets: tg,
    });
  }
  if (offers.length > 0) logInfo(env, `OrkAbilities11e: window ${windowId} P${player} — ability offers [${offers.map((o) => `"${o.name}"`).join(', ')}]`);
  offers.push(...enhWindowOffers(env, player, windowId, ctx)); // WP-O5 activated enhancements
  return offers;
}

export function entry(state: Dict, unitId: string, extra: Dict = {}): Dict {
  return targetEntry(state, unitId, extra);
}

export function unitOptions(state: Dict, ids: readonly string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: unitName(state, uid) })) };
}

/** OrkAbilities11e._ctx_holder. */
function ctxHolder(state: Dict, slug: string, player: number, ctx: Dict): string {
  const uid = gstr(ctx.unit_id ?? '');
  if (uid === '') return '';
  const u = unit(state, uid);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player) return '';
  return groupHolder(state, uid, slug);
}

const byPointsDesc = (state: Dict) => (a: string, b: string): boolean => points(unit(state, a)) > points(unit(state, b));

/**
 * (a, b) => rileValue(state, a) > rileValue(state, b), each unit's value computed once per sort
 * (perf, not in Godot): rileValue is a pure query (no state writes, no log lines), so the
 * comparator gives the same answers and the sort the same order, without the per-comparison
 * distance scans. (AI2, lever L3.)
 */
function byRileValue(state: Dict): (a: string, b: string) => boolean {
  const memo = new Map<string, number>();
  const rv = (id: string): number => {
    let v = memo.get(id);
    if (v === undefined) memo.set(id, (v = rileValue(state, id)));
    return v;
  };
  return (a, b) => rv(a) > rv(b);
}

/** OrkAbilities11e._psychic_budget_ok. */
function psychicBudgetOk(env: HookEnv, unitId: string, abilityName: string): boolean {
  return canUsePsychic(env, unitId, abilityName);
}

/** OrkAbilities11e._targets(slug, player, window_id, ctx): eligible target entries (:1504-1791). */
export function targets(env: HookEnv, slug: string, player: number, _windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const ownTurn = player === activePlayer(state);
  const allIds = (): string[] => Object.keys(units(state));
  switch (slug) {
    case 'boss_ammo_runt':
    case 'ammo_runts': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || usedInBattle(state, h, slug) >= 1) return [];
      return [entry(state, h)];
    }
    case 'pulsa_rokkit': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || usedInBattle(state, h, slug) >= 1) return [];
      const cands = enemyHeads(state, player, (eid) => isMonsterOrVehicleId(state, eid) && within(state, h, eid, 24.0));
      if (cands.length === 0) return [];
      stableSort(cands, byPointsDesc(state));
      return [entry(state, h, { secondary: unitOptions(state, cands, 'PULSA ROKKIT: select one enemy MONSTER/VEHICLE unit within 24"') })];
    }
    case 'bomb_squigs':
    case 'bomb_squig': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn) return [];
      const cap = slug === 'bomb_squigs' ? 2 : 1;
      if (usedInBattle(state, h, slug) >= cap || usedThisTurn(state, h, slug)) return [];
      const cands = enemyHeads(state, player, (eid) => within(state, h, eid, 12.0) && visible(env, h, eid));
      if (cands.length === 0) return [];
      stableSort(cands, byPointsDesc(state));
      return [entry(state, h, { secondary: unitOptions(state, cands, `${display(slug).toUpperCase()}: select one visible enemy unit within 12"`) })];
    }
    case 'rokkit_charge': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !gbool(dictOr(unit(state, h).flags).charged_this_turn ?? false)) return [];
      if (groupFlag(state, h, F_ROKKIT_CHARGE) !== null) return [];
      return [entry(state, h)];
    }
    case 'warpath': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || isBattleShocked(unit(state, h)) || groupFlag(state, h, F_WARPATH) !== null) return [];
      if (!psychicBudgetOk(env, h, PSY_WARPATH)) return [];
      return [entry(state, h)];
    }
    case 'krushin_impetus': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || usedThisPhase(state, h, slug)) return [];
      const cands = engagedEnemyIds(state, h);
      if (cands.length === 0) return [];
      return [entry(state, h, { secondary: unitOptions(state, cands, "KRUSHIN' IMPETUS: select one enemy unit engaged with this unit") })];
    }
    case 'intimidating_motivation':
    case 'get_back_in_da_race':
    case 'keep_huntin': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || armyUsedThisRound(state, player, slug)) return [];
      const kw = ({ intimidating_motivation: 'ORKS', get_back_in_da_race: 'SPEED FREEKS', keep_huntin: 'BEAST SNAGGA' } as Dict)[slug] as string;
      const cands = friendlyHeads(state, player, (fid) => groupHasKeyword(state, fid, kw) && (groupHeadId(state, fid) === groupHeadId(state, h) || within(state, h, fid, 6.0)));
      if (cands.length === 0) return [];
      stableSort(cands, byRileValue(state));
      return [entry(state, h, { secondary: unitOptions(state, cands, `${display(slug).toUpperCase()}: select one friendly ${kw} unit within 6"`) })];
    }
    case 'clever_know_wotz': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || usedThisPhase(state, h, slug)) return [];
      const cands = friendlyHeads(
        state,
        player,
        (fid) =>
          groupHasKeyword(state, fid, 'ORKS') && groupHasKeyword(state, fid, 'VEHICLE') && !groupHasKeyword(state, fid, 'AIRCRAFT') && !groupHasKeyword(state, fid, 'TITANIC') && ownModelsWithin(state, h, fid, 3.0),
      );
      if (cands.length === 0) return [];
      stableSort(cands, (a, b) => unitWoundsLost(state, a) > unitWoundsLost(state, b));
      return [entry(state, h, { secondary: unitOptions(state, cands, 'CLEVER KNOW-WOTZ: select one friendly ORKS VEHICLE model within 3"') })];
    }
    case 'shokk_boosta': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || gstr(ctx.move_type ?? '') !== 'advance' || shokkBoostaActive(state, h)) return [];
      return [entry(state, h)];
    }
    case 'found_em': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || usedThisPhase(state, h, slug)) return [];
      const cands = enemyHeads(state, player, (eid) => within(state, h, eid, 12.0) && groupFlag(state, eid, F_FOUND_EM) === null);
      if (cands.length === 0) return [];
      stableSort(cands, (a, b) => (unitIsHidden(env, a) ? 1 : 0) > (unitIsHidden(env, b) ? 1 : 0));
      return [entry(state, h, { secondary: unitOptions(state, cands, "FOUND 'EM!: select one enemy unit within 12\"") })];
    }
    case 'drive_by_skorchin': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || usedThisPhase(state, h, slug)) return [];
      const cands = enemyHeads(state, player, (eid) => !isMonsterOrVehicleId(state, eid) && within(state, h, eid, 6.0) && visible(env, h, eid));
      if (cands.length === 0) return [];
      stableSort(cands, byPointsDesc(state));
      return [entry(state, h, { secondary: unitOptions(state, cands, "DRIVE-BY SKORCHIN': select one visible enemy unit within 6\"") })];
    }
    case 'gut_hatch': {
      const uid = gstr(ctx.unit_id ?? '');
      if (uid === '' || !ownTurn || !hasId(state, uid, 'gut_hatch') || gint(unit(state, uid).owner, 0) !== player) return [];
      if (embarkedUnits(state, uid).length === 0) return [];
      return [entry(state, uid)];
    }
    case 'makari': {
      if (!ownTurn) return [];
      const used = armyUses(state, player, 'makari');
      const picks = gint(used.picks ?? 0);
      const continuing = gint(used.battle ?? 0) >= 1 && gstr(used.phase_key ?? '') === phaseKey(state) && picks < battleRound(state);
      if (gint(used.battle ?? 0) >= 1 && !continuing) return [];
      let ghaz = '';
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) === player && has(state, u, 'makari') && isOnBattlefield(u, state)) {
          ghaz = uid;
          break;
        }
      }
      if (ghaz === '') return [];
      const already: unknown[] = continuing ? (used.picked ?? []) : [];
      const cands = friendlyHeads(state, player, (fid) => groupHasKeyword(state, fid, 'ORKS') && !already.includes(fid));
      if (cands.length === 0) return [];
      stableSort(cands, byRileValue(state));
      const left = continuing ? battleRound(state) - picks : battleRound(state);
      return [
        entry(state, ghaz, {
          label: `Ghazghkull Thraka (${left} unit${left === 1 ? '' : 's'} left)`,
          secondary: unitOptions(state, cands, `MAKARI, HOIST DAT BANNER!: select a friendly ORKS unit to rile up (${left} left)`),
        }),
      ];
    }
    case 'da_jump': {
      if (!ownTurn || armyUsedThisRound(state, player, 'da_jump')) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, 'da_jump') || !isOnBattlefield(u, state)) continue;
        if (isBattleShocked(u) || engaged(state, uid) || !psychicBudgetOk(env, uid, PSY_DA_JUMP)) continue;
        out.push(entry(state, uid));
      }
      return out;
    }
    case 'supreme_kunnin': {
      if (ownTurn || armyUsedThisPhase(state, player, slug)) return [];
      const enemy = gstr(ctx.enemy_unit_id ?? '');
      if (enemy === '') return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, 'supreme_kunnin') || !isOnBattlefield(u, state)) continue;
        const hid = groupHeadId(state, uid);
        if (engaged(state, hid) || !within(state, hid, enemy, 8.0)) continue;
        const vs: Dict[] = [{ id: 'd6', label: 'Normal move up to D6"', cp_cost: 0 }];
        if (groupRiledUp(state, hid)) vs.push({ id: 'riled5', label: 'Riled up: normal move up to 5"', cp_cost: 0 });
        out.push(entry(state, hid, { variants: vs, require_variant: true, ai_variant: groupRiledUp(state, hid) ? 'riled5' : 'd6' }));
      }
      return out;
    }
    case 'kunnin_infiltrator':
    case 'aerial_manoover': {
      if (ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isOnBattlefield(u, state)) continue;
        const hid = groupHeadId(state, uid);
        if (engaged(state, hid)) continue;
        if (slug === 'kunnin_infiltrator' && !unitIsHidden(env, hid)) continue;
        out.push(entry(state, hid));
      }
      return out;
    }
    case 'burna_bomb':
    case 'boom_bomb': {
      if (ownTurn) return [];
      const out: Dict[] = [];
      const rngIn = slug === 'burna_bomb' ? 36.0 : 24.0;
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isOnBattlefield(u, state)) continue;
        if (usedThisPhase(state, uid, slug)) continue;
        const bid = uid;
        const cands = enemyHeads(
          state,
          player,
          (eid) => within(state, bid, eid, rngIn) && visible(env, bid, eid) && !targetLoneOperative(env, eid) && (slug === 'boom_bomb' || !isMonsterOrVehicleId(state, eid)),
        );
        if (cands.length === 0) continue;
        stableSort(cands, byPointsDesc(state));
        out.push(entry(state, bid, { secondary: unitOptions(state, cands, `${display(slug).toUpperCase()}: select one visible enemy unit within ${Math.trunc(rngIn)}"`) }));
      }
      return out;
    }
    case 'rokkit_barrage':
    case 'squig_barrage':
    case 'bust_em':
    case 'madcap_artillery': {
      const h = ctxHolder(state, slug, player, ctx);
      if (h === '' || !ownTurn || usedThisPhase(state, h, slug)) return [];
      const cands = postShotCandidates(state, slug, h, ctx);
      if (cands.length < 2) return []; // 0 = nothing hit; 1 = resolved automatically (after_unit_shot)
      if (slug === 'madcap_artillery' && madcapEffect(env, h) === '') return [];
      return [entry(state, h, { secondary: unitOptions(state, cands, `${display(slug).toUpperCase()}: select one enemy unit hit by those attacks`) })];
    }
    case 'crude_surgery': {
      if (!ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, 'crude_surgery') || !isOnBattlefield(u, state)) continue;
        if (usedThisPhase(state, uid, 'crude_surgery') || unitWoundsLost(state, uid) <= 0) continue;
        const vs: Dict[] = [{ id: 'heal3', label: 'Heal 3 wounds', cp_cost: 0 }];
        if (has(state, u, 'catch_dat_red_bit') && usedInBattle(state, uid, 'catch_dat_red_bit') === 0) vs.push({ id: 'heal3_d3', label: 'Heal 3 + D3 wounds (Catch Dat Red Bit, once per battle)', cp_cost: 0 });
        out.push(entry(state, uid, { variants: vs, require_variant: true, ai_variant: unitWoundsLost(state, uid) >= 4 && vs.length > 1 ? 'heal3_d3' : 'heal3' }));
      }
      return out;
    }
    case 'fix_dat_armour_up': {
      if (!ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isOnBattlefield(u, state)) continue;
        if (usedInBattle(state, uid, slug) >= 1 || unitWoundsLost(state, uid) <= 0) continue;
        out.push(entry(state, uid));
      }
      return out;
    }
    case 'push_dat_bit_back_in': {
      if (!ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isOnBattlefield(u, state)) continue;
        if (usedInBattle(state, uid, slug) >= 1) continue;
        const pid = uid;
        const cands = friendlyHeads(
          state,
          player,
          (fid) => groupHasKeyword(state, fid, 'BEAST SNAGGA') && unitWoundsLost(state, fid) > 0 && (groupHeadId(state, fid) === groupHeadId(state, pid) || within(state, pid, fid, 6.0)),
        );
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => unitWoundsLost(state, a) > unitWoundsLost(state, b));
        out.push(entry(state, pid, { secondary: unitOptions(state, cands, 'PUSH DAT BIT BACK IN: select one friendly BEAST SNAGGA unit within 6"') }));
      }
      return out;
    }
    case 'full_throttle': {
      if (!ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isOnBattlefield(u, state)) continue;
        if (usedThisPhase(state, uid, slug)) continue;
        const vs: Dict[] = [];
        const SL: Dict = { turbo: 'turbo_engine', shokk: 'shokk_attack_engine', pulse: 'pulse_jet' };
        for (const e of [['turbo', 'Turbo Engine'], ['shokk', 'Shokk Attack Engine'], ['pulse', 'Pulse Jet']]) {
          if (has(state, u, SL[e[0]])) vs.push({ id: e[0], label: e[1], cp_cost: 0 });
        }
        if (vs.length === 0) continue;
        out.push(entry(state, uid, { variants: vs, require_variant: true, ai_variant: 'turbo' }));
      }
      return out;
    }
    case 'shokk_attack_engine': {
      if (!ownTurn) return [];
      const out: Dict[] = [];
      for (const uid of allIds()) {
        const u = unit(state, uid);
        if (gint(u.owner, 0) !== player || !isOnBattlefield(u, env.state) || engineOf(state, uid) !== 'shokk') continue;
        if (usedThisPhase(state, uid, slug) || engaged(state, uid)) continue;
        out.push(entry(state, uid));
      }
      return out;
    }
    case 'thatll_learn_ya': {
      const uid = gstr(ctx.unit_id ?? '');
      const h = uid !== '' ? groupHolder(state, uid, slug) : '';
      if (h === '' || gint(unit(state, h).owner, 0) !== player || usedThisRound(state, h, slug)) return [];
      if (gretchinAlive(state, uid).length < 4) return [];
      return [entry(state, groupHeadId(state, uid))];
    }
  }
  return [];
}

// --- use (:1944-1992) ------------------------------------------------------------------

/**
 * OrkAbilities11e.use(player, sid, target_unit_id, context): the use_stratagem
 * result shape {success, diffs, stratagem_name, cp_cost, followup?, error?}.
 * Godot applies `diffs` to GameState before returning them; here the caller
 * applies them (the re-offer check below reads a copy with them applied).
 */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  if (enhHandlesId(sid)) return enhUse(env, player, sid, targetUnitId, context, windowOffers); // WP-O5 activated enhancement
  const state = env.state;
  const slug = slugOf(sid);
  const windowId = gstr(context.window_id ?? '');
  const tg = targets(env, slug, player, windowId, context);
  let ent: Dict = {};
  for (const t of tg) if (gstr(t.unit_id ?? '') === targetUnitId) ent = t;
  if (Object.keys(ent).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(context.secondary_id ?? '');
  if (Object.prototype.hasOwnProperty.call(ent, 'secondary')) {
    let ok = false;
    for (const o of dictOr(ent.secondary).options ?? []) if (gstr(o.id ?? '') === secondary) ok = true;
    if (!ok) return { success: false, error: `${display(slug)} needs a valid target unit`, diffs: [] };
  }
  const variant = gstr(context.variant_id ?? '');
  if (gbool(ent.require_variant ?? false)) {
    let vok = false;
    for (const v of ent.variants ?? []) if (gstr(v.id ?? '') === variant) vok = true;
    if (!vok) return { success: false, error: `${display(slug)} needs one of its options`, diffs: [] };
  }
  const res = apply(env, slug, player, targetUnitId, secondary, variant, context);
  const diffs: Change[] = res.diffs;
  const after = withApplied(env, diffs);
  const logText = res.log;
  if (logText !== '') {
    logInfo(env, `OrkAbilities11e: ${logText}`);
    eventLog(env, player, logText);
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup: Dict = res.followup ?? {};
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = cloneValue(context);
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    if (REOFFER_WINDOWS.includes(windowId) || windowOffers(after, player, windowId, wctx).length > 0) {
      followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
    }
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

function flagDiffsGroup(state: Dict, unitId: string, flag: string, value: unknown): Change[] {
  return setFlagDiffs(group(state, unitId), flag, value);
}

/** OrkAbilities11e._mw_diffs: RulesEngine.apply_mortal_wounds_to_unit(head, mw, state) with no rng (one is made only for FNP). */
function mwDiffs(env: HookEnv, targetId: string, mw: number): { diffs: Change[]; casualties: number } {
  if (mw <= 0) return { diffs: [], casualties: 0 };
  const r = applyMortalWoundsToUnit(env, groupHeadId(env.state, targetId), mw, env.state, lazyRng(env));
  return { diffs: r.diffs, casualties: r.casualties };
}

interface ApplyResult {
  diffs: Change[];
  log: string;
  followup?: Dict;
}

const s = (n: number): string => (n === 1 ? '' : 's');

/** OrkAbilities11e._apply(slug, player, uid, secondary, variant, ctx) (:2002-2220). Draws make_rng() first, whatever the slug. */
export function apply(env: HookEnv, slug: string, player: number, uid: string, secondary: string, variant: string, ctx: Dict): ApplyResult {
  const state = env.state;
  const rng = makeRng(env);
  const name = unitName(state, uid);
  switch (slug) {
    case 'boss_ammo_runt':
      return { diffs: [{ op: 'set', path: `units.${uid}.flags.${F_BOSS_AMMO_RUNT}`, value: true } as Change, useDiff(state, uid, slug)], log: `${name} uses Boss' Ammo Runt: its ranged attacks have +1 to hit this phase` };
    case 'ammo_runts':
      return { diffs: [{ op: 'set', path: `units.${uid}.flags.${F_AMMO_RUNTS}`, value: true } as Change, useDiff(state, uid, slug)], log: `${name} uses Ammo Runts: its ranged attacks have +1 to hit this phase` };
    case 'pulsa_rokkit':
      return {
        diffs: [{ op: 'set', path: `units.${uid}.flags.${F_PULSA_TARGET}`, value: secondary } as Change, useDiff(state, uid, slug)],
        log: `${name} fires a Pulsa Rokkit at ${unitName(state, secondary)}: attacks against it have +1 AP and [LETHAL HITS]`,
      };
    case 'bomb_squigs':
    case 'bomb_squig': {
      const roll = orkD6(rng);
      const diffs: Change[] = [useDiff(state, uid, slug)];
      let text = `${name} sends a bomb squig at ${unitName(state, secondary)}: D6 = ${roll}`;
      if (roll >= 3) {
        const mw = orkD3(rng);
        diffs.push(...mwDiffs(env, secondary, mw).diffs);
        text += ` — ${mw} mortal wound${s(mw)}`;
      } else text += ' — no effect';
      return { diffs, log: text };
    }
    case 'rokkit_charge': {
      const d: Change[] = [];
      for (const gid of group(state, uid)) {
        const had = gbool(dictOr(unit(state, gid).flags).effect_grant_hazardous_melee ?? false);
        d.push({ op: 'set', path: `units.${gid}.flags.${F_ROKKIT_CHARGE}`, value: { set_hazardous: !had } } as Change);
        if (!had) d.push({ op: 'set', path: `units.${gid}.flags.effect_grant_hazardous_melee`, value: true } as Change);
      }
      return { diffs: d, log: `${name} uses Rokkit Charge: melee attacks have +1 A and S and [HAZARDOUS]` };
    }
    case 'warpath': {
      let roll = orkD6(rng);
      roll = enhPsychicReroll(env, uid, roll, rng); // WP-O5 Warphead
      const mode = hasId(state, uid, 'wurrboy') || groupHasKeyword(state, uid, 'KILL RIG') ? 'kill_rig' : 'weirdboy';
      const d: Change[] = flagDiffsGroup(state, uid, F_WARPATH, mode);
      d.push(...recordPsychicUse(env, uid, PSY_WARPATH));
      let text = `${name} manifests Warpath (psychic roll ${roll})`;
      if (roll === 1) {
        for (const gid of group(state, uid)) d.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
        text += ' — a 1: the unit is battle-shocked';
      }
      text += `; its melee attacks have ${mode === 'kill_rig' ? '[LETHAL HITS]' : 're-roll wound rolls of 1'} and [PSYCHIC]`;
      return { diffs: d, log: text };
    }
    case 'krushin_impetus': {
      const n = modelsEngagedWith(state, uid, secondary);
      const rolls: number[] = [];
      let mw = 0;
      for (let i = 0; i < n; i++) {
        const r = orkD6(rng);
        rolls.push(r);
        if (r >= 3) mw += 1;
      }
      const d: Change[] = [useDiff(state, uid, slug)];
      d.push(...mwDiffs(env, secondary, mw).diffs);
      return { diffs: d, log: `${name} — Krushin' Impetus vs ${unitName(state, secondary)}: ${n} dice [${rolls.join(', ')}] → ${mw} mortal wound${s(mw)}` };
    }
    case 'intimidating_motivation':
    case 'get_back_in_da_race':
    case 'keep_huntin': {
      const d: Change[] = [armyUseDiff(state, player, slug)];
      const tgtIds: string[] = [secondary];
      if (slug === 'get_back_in_da_race') tgtIds.push(...embarkedUnits(state, secondary));
      for (const t of tgtIds) {
        d.push(...clearBattleShockDiffs(state, t));
        d.push(...rileUpDiffs(state, t, player, 'start_of_your_next_turn', display(slug)));
      }
      return { diffs: d, log: `${name} uses ${display(slug)}: ${unitName(state, secondary)} is no longer battle-shocked and is riled up until the start of your next turn` };
    }
    case 'clever_know_wotz': {
      const amount = orkD3(rng);
      const hd = heal(env, state, secondary, amount, () => healDiffs(state, secondary, amount));
      const d: Change[] = [useDiff(state, uid, slug), ...hd.diffs];
      for (const gid of group(state, secondary)) d.push({ op: 'set', path: `units.${gid}.flags.${F_KNOW_WOTZ}`, value: { player, set_turn_key: turnKey(state) } } as Change);
      return { diffs: d, log: `${name} uses Clever Know-wotz on ${unitName(state, secondary)}: heals ${hd.healed + hd.revived} (D3 = ${amount}) and its attacks have +1 to hit until the start of your next Movement phase` };
    }
    case 'shokk_boosta':
      return { diffs: [{ op: 'set', path: `units.${uid}.flags.${F_SHOKK_BOOSTA}`, value: true } as Change], log: `${name} uses its Shokk-boosta: the advance roll is a 6 and it can move through models (hazard rolls when the move ends)` };
    case 'found_em': {
      const d: Change[] = [useDiff(state, uid, slug), ...flagDiffsGroup(state, secondary, F_FOUND_EM, { player })];
      return { diffs: d, log: `${name} — Found 'Em!: ${unitName(state, secondary)} has +3" detection range until the end of the turn` };
    }
    case 'drive_by_skorchin': {
      const d: Change[] = [useDiff(state, uid, slug), ...flagDiffsGroup(state, secondary, F_NO_OVERWATCH, { player })];
      return { diffs: d, log: `${name} — Drive-by Skorchin': ${unitName(state, secondary)} cannot be targeted with Fire Overwatch until the end of the turn` };
    }
    case 'gut_hatch':
      return { diffs: [useDiff(state, uid, slug)], followup: { type: 'assault_disembark', transport_id: uid }, log: `${name} opens its Gut Hatch: embarked units can make an assault disembark move` };
    case 'makari': {
      const used = armyUses(state, player, 'makari');
      const continuing = gint(used.battle ?? 0) >= 1;
      const picks = (continuing ? gint(used.picks ?? 0) : 0) + 1;
      const picked: unknown[] = continuing ? [...(used.picked ?? [])] : [];
      picked.push(secondary);
      const all = dictOr(dictOr(state.players)[String(player)])[F_USES];
      const copy: Dict = isDict(all) ? cloneValue(all) : {};
      const mk: Dict = isDict(copy.makari) ? copy.makari : {};
      mk.battle = 1;
      mk.round = battleRound(state);
      mk.phase_key = phaseKey(state);
      mk.picks = picks;
      mk.picked = picked;
      copy.makari = mk;
      const d: Change[] = [{ op: 'set', path: `players.${player}.${F_USES}`, value: copy } as Change];
      d.push(...rileUpDiffs(state, secondary, player, 'start_of_your_next_turn', 'Makari'));
      return { diffs: d, log: `Makari, Hoist Dat Banner!: ${unitName(state, secondary)} is riled up until the start of your next turn (${picks}/${battleRound(state)})` };
    }
    case 'da_jump': {
      let roll = orkD6(rng);
      roll = enhPsychicReroll(env, uid, roll, rng); // WP-O5 Warphead
      const d: Change[] = [armyUseDiff(state, player, slug)];
      d.push(...recordPsychicUse(env, uid, PSY_DA_JUMP));
      let text = `${name} manifests Da Jump (psychic roll ${roll})`;
      if (roll === 1) {
        for (const gid of group(state, uid)) d.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
        text += ' — a 1: the unit is battle-shocked';
      }
      d.push(...strategicReservesDiffs(state, uid));
      for (const gid of attachedGroupIds(state, uid)) d.push({ op: 'set', path: `units.${gid}.flags.${F_DA_JUMP_DS}`, value: true } as Change);
      text += '; it is placed in strategic reserves and has Deep Strike';
      return { diffs: d, log: text };
    }
    case 'supreme_kunnin': {
      let cap = 5.0;
      let roll = 0;
      if (variant !== 'riled5') {
        roll = orkD6(rng);
        cap = roll;
      }
      return {
        diffs: [armyUseDiff(state, player, slug)],
        followup: { type: 'reactive_normal_move', unit_id: uid, max_inches: cap, roll, source: "Supreme Kunnin'", away_from_unit_id: gstr(ctx.enemy_unit_id ?? '') },
        log: `${name} uses Supreme Kunnin': a normal move of up to ${Math.trunc(cap)}"${roll > 0 ? ` (D6 = ${roll})` : ' (riled up)'}`,
      };
    }
    case 'kunnin_infiltrator':
    case 'aerial_manoover':
    case 'shokk_attack_engine': {
      const d: Change[] = [useDiff(state, uid, slug), ...strategicReservesDiffs(state, uid)];
      return { diffs: d, log: `${name} uses ${display(slug)}: placed in strategic reserves` };
    }
    case 'burna_bomb': {
      const roll = orkD6(rng);
      const d: Change[] = [useDiff(state, uid, slug)];
      let text = `${name} drops a Burna Bomb on ${unitName(state, secondary)}: D6 = ${roll}`;
      if (roll >= 2) {
        const mw = orkD3(rng);
        d.push(...mwDiffs(env, secondary, mw).diffs);
        d.push(...flagDiffsGroup(state, secondary, F_BURNA_BOMBED, { player, armed: false }));
        text += ` — ${mw} mortal wound${s(mw)}; it cannot be hidden and ranged attacks against it have [IGNORES COVER] until the end of your next turn`;
      } else text += ' — no effect';
      return { diffs: d, log: text };
    }
    case 'boom_bomb': {
      const roll = orkD6(rng);
      let mw = 0;
      if (roll <= 3) mw = orkD3(rng);
      else if (roll <= 5) mw = 3;
      else mw = orkD3(rng) + 3;
      const d: Change[] = [useDiff(state, uid, slug), ...mwDiffs(env, secondary, mw).diffs];
      return { diffs: d, log: `${name} drops a Boom Bomb on ${unitName(state, secondary)}: D6 = ${roll} — ${mw} mortal wounds` };
    }
    case 'rokkit_barrage':
    case 'squig_barrage':
    case 'bust_em':
    case 'madcap_artillery':
      return postShotApply(env, slug, player, uid, secondary, rng);
    case 'crude_surgery': {
      let amount = 3;
      const d: Change[] = [useDiff(state, uid, slug)];
      let text = `${name} uses Crude Surgery`;
      if (variant === 'heal3_d3') {
        const extra = orkD3(rng);
        amount += extra;
        d.push(useDiff(state, uid, 'catch_dat_red_bit'));
        text += ` + Catch Dat Red Bit (D3 = ${extra})`;
      }
      const hd = heal(env, state, uid, amount, () => healDiffs(state, uid, amount));
      d.push(...hd.diffs);
      text += `: heals ${hd.healed + hd.revived} of ${amount}`;
      return { diffs: d, log: text };
    }
    case 'fix_dat_armour_up': {
      const hd = heal(env, state, uid, 3, () => healDiffs(state, uid, 3));
      return { diffs: [useDiff(state, uid, slug), ...hd.diffs], log: `${name} uses Fix Dat Armour Up: heals ${hd.healed + hd.revived} of 3` };
    }
    case 'push_dat_bit_back_in': {
      const hd = heal(env, state, secondary, 3, () => healDiffs(state, secondary, 3));
      return { diffs: [useDiff(state, uid, slug), ...hd.diffs], log: `${name} uses Push Dat Bit Back In on ${unitName(state, secondary)}: heals ${hd.healed + hd.revived} of 3` };
    }
    case 'full_throttle': {
      const u = unit(state, uid);
      const flags = dictOr(u.flags);
      const d: Change[] = [useDiff(state, uid, slug)];
      const setList: string[] = [];
      const prev = flags[F_ENGINE] ?? null;
      if (isDict(prev)) for (const f of prev.set ?? []) d.push({ op: 'remove', path: `units.${uid}.flags.${gstr(f)}` } as Change);
      if (variant === 'turbo') {
        for (const f of ['effect_advance_and_charge', 'effect_fall_back_and_charge']) {
          if (!gbool(flags[f] ?? false) || (isDict(prev) && (prev.set ?? []).includes(f))) {
            d.push({ op: 'set', path: `units.${uid}.flags.${f}`, value: true } as Change);
            setList.push(f);
          }
        }
      }
      d.push({ op: 'set', path: `units.${uid}.flags.${F_ENGINE}`, value: { player, engine: variant, set: setList } } as Change);
      const label = ({ turbo: 'Turbo Engine', shokk: 'Shokk Attack Engine', pulse: 'Pulse Jet' } as Dict)[variant] ?? variant;
      return { diffs: d, log: `${name} — Full Throttle: ${label} until the start of your next Command phase` };
    }
    case 'thatll_learn_ya': {
      const roll = orkD3(rng);
      const grots = gretchinAlive(state, uid);
      const d: Change[] = [];
      const h = groupHolder(state, uid, slug);
      d.push(useDiff(state, h, slug));
      let killed = 0;
      for (let i = 0; i < Math.min(roll, grots.length); i++) {
        const gm = grots[grots.length - 1 - i];
        d.push({ op: 'set', path: `units.${gm[0]}.models.${gm[1]}.alive`, value: false } as Change);
        d.push({ op: 'set', path: `units.${gm[0]}.models.${gm[1]}.current_wounds`, value: 0 } as Change);
        killed += 1;
      }
      d.push(...clearBattleShockDiffs(state, uid));
      return { diffs: d, log: `That'll Learn Ya: D3 = ${roll} — ${killed} Gretchin destroyed; ${name} is no longer battle-shocked` };
    }
  }
  return { diffs: [], log: '' };
}

/** OrkAbilities11e._post_shot_apply (:2232-2259). */
export function postShotApply(env: HookEnv, slug: string, player: number, uid: string, target: string, rng: DiceRng): ApplyResult {
  const state = env.state;
  const name = unitName(state, uid);
  const d: Change[] = [useDiff(state, uid, slug)];
  switch (slug) {
    case 'rokkit_barrage': {
      const bs = battleShockRoll(env, target, -1, rng, 'Rokkit Barrage');
      d.push(...bs.diffs);
      return {
        diffs: d,
        log: `${name} — Rokkit Barrage: ${unitName(state, target)} battle-shock roll ${bs.roll[0]}+${bs.roll[1]} -1 = ${bs.total} vs Ld ${bs.ld}+ — ${bs.passed ? 'passed' : 'FAILED, battle-shocked'}`,
      };
    }
    case 'squig_barrage':
      d.push(...flagDiffsGroup(state, target, F_SQUIG_COVERED, { player }));
      return { diffs: d, log: `${name} — Squig Barrage: ${unitName(state, target)} is covered in Squigs (its attacks have -1 to hit until the start of your next turn)` };
    case 'bust_em':
      d.push(...flagDiffsGroup(state, target, F_BUSTED, { player }));
      return { diffs: d, log: `${name} — Bust 'Em: ${unitName(state, target)} is busted (friendly SPEED FREEKS attacks against it have [LETHAL HITS] this turn)` };
    case 'madcap_artillery': {
      const eff = madcapEffect(env, uid);
      if (eff === '') return { diffs: d, log: '' };
      d.push(...flagDiffsGroup(state, target, F_MADCAP, { player, effect: eff }));
      const what =
        ({ wobbled: 'wobbled (its targets have the benefit of cover)', zapped: 'zapped (-1 Ld)', smashed: 'smashed (-2" M)', grounded: 'grounded (cannot take to the skies)' } as Dict)[eff] ?? eff;
      return { diffs: d, log: `${name} — Madcap Artillery: ${unitName(state, target)} is ${what} until the start of your next turn` };
    }
  }
  return { diffs: d, log: '' };
}

/**
 * OrkAbilities11e.after_unit_shot(shooter_id, hit_unit_ids) (:2261-2299): the
 * post-shot abilities with exactly one enemy unit hit resolve on their own.
 * One make_rng() up front (whether or not anything fires), as Godot. Each
 * ability's diffs are visible to the next (Godot applied them in turn).
 */
export function afterUnitShot(env: HookEnv, shooterId: string, hitUnitIds: unknown[]): Change[] {
  const all: Change[] = [];
  const u = unit(env.state, shooterId);
  if (Object.keys(u).length === 0) return all;
  const player = gint(u.owner, 0);
  if (player !== activePlayer(env.state)) return all;
  const ctx: Dict = { unit_id: shooterId, hit_unit_ids: hitUnitIds };
  const rng = makeRng(env);
  let cur = env;
  for (const slug of ['rokkit_barrage', 'squig_barrage', 'bust_em', 'madcap_artillery']) {
    const h = groupHolder(cur.state, shooterId, slug);
    if (h === '' || usedThisPhase(cur.state, h, slug)) continue;
    const cands = postShotCandidates(cur.state, slug, h, ctx);
    if (cands.length !== 1) continue;
    if (slug === 'madcap_artillery' && madcapEffect(cur, h) === '') continue;
    const res = postShotApply(cur, slug, player, h, cands[0], rng);
    all.push(...res.diffs);
    cur = withApplied(cur, res.diffs);
    if (res.log !== '') {
      logInfo(env, `OrkAbilities11e: ${res.log}`);
      eventLog(env, player, res.log);
    }
  }
  all.push(...enhAfterUnitShot(cur, shooterId, hitUnitIds)); // WP-O5 Enhanced Runt-maw / Temperamental Shokka / Supa-glowy Fing
  return all;
}

// --- AI (:2301-2356) -----------------------------------------------------------------------

/** OrkAbilities11e.ai_score(player, sid, target_unit_id, window_id, ctx). */
export function aiScore(env: HookEnv, player: number, sid: string, targetUnitId: string, windowId: string, ctx: Dict): number {
  if (enhHandlesId(sid)) return enhAiScore(env, player, sid, targetUnitId, windowId, ctx);
  const state = env.state;
  const slug = slugOf(sid);
  switch (slug) {
    case 'boss_ammo_runt':
    case 'ammo_runts':
      return hasRanged(state, targetUnitId) ? 2.0 : 0.0;
    case 'pulsa_rokkit':
      return 3.0;
    case 'bomb_squigs':
    case 'bomb_squig':
    case 'krushin_impetus':
    case 'burna_bomb':
    case 'boom_bomb':
      return 3.0;
    case 'rokkit_charge':
      return 2.5;
    case 'warpath':
      return engaged(state, targetUnitId) ? 2.0 : 0.0;
    case 'intimidating_motivation':
    case 'get_back_in_da_race':
    case 'keep_huntin':
    case 'makari':
      return slug !== 'makari' || battleRound(state) >= 2 ? 2.5 : 0.0;
    case 'clever_know_wotz':
      return 2.0;
    case 'shokk_boosta':
      return 0.0;
    case 'found_em':
    case 'drive_by_skorchin':
      return 1.5;
    case 'gut_hatch':
      return 2.0;
    case 'da_jump':
      return 0.0;
    case 'supreme_kunnin':
      return 1.5;
    case 'kunnin_infiltrator':
    case 'aerial_manoover':
      return 0.0;
    case 'rokkit_barrage':
    case 'squig_barrage':
    case 'bust_em':
    case 'madcap_artillery':
      return 2.0;
    case 'crude_surgery':
    case 'fix_dat_armour_up':
    case 'push_dat_bit_back_in':
      return 2.0;
    case 'full_throttle':
      return 2.0;
    case 'shokk_attack_engine':
      return 0.0;
    case 'thatll_learn_ya':
      return gretchinAlive(state, targetUnitId).length >= 6 ? 2.0 : 0.0;
  }
  return 0.0;
}

// --- automatic triggers (:2358-2473) ------------------------------------------------------------

/** OrkAbilities11e.on_charge_move_ended (Mobbed): diffs (Godot: applied). */
export function onChargeMoveEnded(env: HookEnv, unitId: string): Change[] {
  const all: Change[] = [];
  if (unitId === '') return all;
  const state = env.state;
  const h = groupHolder(state, unitId, 'mobbed');
  if (h === '') return all;
  let count = 0;
  for (const gid of group(state, unitId)) for (const m of unit(state, gid).models ?? []) if (gbool(m.alive ?? true)) count += 1;
  const mod = count >= 13 ? -2 : -1;
  const rng = makeRng(env);
  const player = gint(unit(state, unitId).owner, 0);
  for (const eid of engagedEnemyIds(state, unitId)) {
    if (!isMonsterOrVehicleId(state, eid)) continue;
    const bs = battleShockRoll(env, eid, mod, rng, 'Mobbed');
    all.push(...bs.diffs);
    eventLog(env, player, `Mobbed: ${unitName(state, eid)} battle-shock roll ${bs.roll[0]}+${bs.roll[1]} ${mod >= 0 ? '+' : ''}${mod} = ${bs.total} vs Ld ${bs.ld}+ — ${bs.passed ? 'passed' : 'FAILED, battle-shocked'}`);
  }
  return all;
}

/**
 * OrkAbilities11e.on_movement_phase_end(player) (Thievin' Scavengers): Godot
 * runs MissionManager.check_all_objectives() and then secure_objective() per
 * controlled objective in range, in place on MissionManager. Here: the same
 * writes as mission_manager diffs, each visible to the next step.
 */
export function onMovementPhaseEnd(env: HookEnv, player: number): Change[] {
  const all: Change[] = [];
  const chk = checkAllObjectives(env.state, env.ctx);
  all.push(...(chk.changes as Change[]));
  let cur = withApplied(env, chk.changes as Change[]);
  for (const uid of Object.keys(units(cur.state))) {
    const u = unit(cur.state, uid);
    if (gint(u.owner, 0) !== player || !has(cur.state, u, 'thievin_scavengers') || !isOnBattlefield(u, cur.state)) continue;
    if (isBattleShocked(u)) continue;
    for (const oid of controlledObjectivesInRange(cur.state, uid, player)) {
      const sd = secureObjective(cur.state, oid, player, '');
      all.push(...sd);
      cur = withApplied(cur, sd);
      eventLog(env, player, `Thievin' Scavengers: ${unitName(cur.state, uid)} secures objective ${oid}`);
      logInfo(env, `OrkAbilities11e: Thievin' Scavengers — ${uid} secured ${oid} for P${player}`);
    }
  }
  return all;
}

/** OrkAbilities11e.on_disembark(unit_id, transport_id) (Idol of Belligerence, Beastscent): diffs (Godot: applied). */
export function onDisembark(env: HookEnv, unitId: string, transportId: string): Change[] {
  const all: Change[] = [];
  if (unitId === '' || transportId === '') return all;
  const state = env.state;
  if (currentPhase(state) !== PH.MOVEMENT) return all;
  const t = unit(state, transportId);
  const player = gint(t.owner, 0);
  if (player !== activePlayer(state)) return all;
  if (has(state, t, 'idol_of_belligerence')) {
    all.push(...rileUpDiffs(state, unitId, player, 'start_of_your_next_turn', 'Idol of Belligerence'));
    eventLog(env, player, `Idol of Belligerence: ${unitName(state, unitId)} disembarks from ${unitName(state, transportId)} riled up (until the start of your next turn)`);
  }
  if (has(state, t, 'beastscent') && !isBattleShocked(t) && canUsePsychic(env, transportId, PSY_BEASTSCENT)) {
    const rng = makeRng(env);
    let roll = orkD6(rng);
    roll = enhPsychicReroll(env, transportId, roll, rng); // WP-O5 Warphead
    all.push(...recordPsychicUse(env, transportId, PSY_BEASTSCENT));
    if (roll === 1) all.push({ op: 'set', path: `units.${transportId}.flags.battle_shocked`, value: true } as Change);
    all.push(...flagDiffsGroup(state, unitId, F_BEASTSCENT, { player }));
    eventLog(env, player, `Beastscent (psychic roll ${roll}${roll === 1 ? ' — the Kill Rig is battle-shocked' : ''}): ${unitName(state, unitId)}'s attacks against MONSTER/VEHICLE units have +1 to wound until the end of the turn`);
  }
  return all;
}

/** OrkAbilities11e.on_advance_move_ended (Shokk-boosta: one hazard roll per model): diffs (Godot: applied). */
export function onAdvanceMoveEnded(env: HookEnv, unitId: string): Change[] {
  const all: Change[] = [];
  const state = env.state;
  let h = '';
  for (const gid of group(state, unitId)) if (gbool(dictOr(unit(state, gid).flags)[F_SHOKK_BOOSTA] ?? false)) h = gid;
  if (h === '') return all;
  const rng = makeRng(env);
  const player = gint(unit(state, unitId).owner, 0);
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    let n = 0;
    for (const m of u.models ?? []) if (gbool(m.alive ?? true)) n += 1;
    if (n === 0) continue;
    const hz = hazardRolls(u, n, rng);
    if (hz.mortal_wounds > 0) all.push(...applyMortalWoundsToUnit(env, gid, hz.mortal_wounds, state, lazyRng(env)).diffs);
    eventLog(env, player, `Shokk-boosta: hazard rolls for ${unitName(state, gid)} [${hz.rolls.join(', ')}] — ${hz.mortal_wounds} mortal wound(s)`);
  }
  for (const gid of group(state, unitId)) all.push({ op: 'remove', path: `units.${gid}.flags.${F_SHOKK_BOOSTA}` } as Change);
  return all;
}
