// Proactive faction / detachment stratagems + shared stratagem helpers (AIDecisionMaker.gd).
// One copy, used by the command, movement, shooting, charge and fight deciders
// (AI3's port, validated by the movement oracle, moved here by AI4 which owns it):
//   _implemented_faction_stratagems        :26305  implementedFactionStratagems
//   _faction_stratagem_usable              :26314  factionStratagemUsable
//   evaluate_proactive_faction_stratagems  :26321  evaluateProactiveFactionStratagems
//   _score_faction_stratagem_use           :26415  scoreFactionStratagemUse
//   _codex_for_strat                       :26020  codexForStrat (engine codex dispatchers)
//   _get_stratagem_cp_cost                 :26054  getStratagemCpCost
//   _p_2d6_fail                            :26061  p2d6Fail
//   _effective_leadership_for              :26065  effectiveLeadershipFor
//   _battle_shock_flip_value               :26114  battleShockFlipValue
//   _best_battle_shock_target              :26223  bestBattleShockTarget
//   _charge_success_probability            :18991  chargeSuccessProbability (one copy: phases/charge.ts)
//   _get_player_cp_from_snapshot           :28401  getPlayerCpFromSnapshot (one copy: eval/threat.ts)
//   _estimate_unit_remaining_wounds        :12425  estimateUnitRemainingWounds (one copy: phases/engaged.ts)
//   _get_max_weapon_range                  :13580  getMaxWeaponRange (one copy: phases/formations.ts)
//   evaluate_grenade_usage                 :25847  evaluateGrenadeUsage (AI1's port)
// Engine reach-ins: StratagemManager through c.stratagems (engine registry);
// the codex S-panel handlers through @w40k/engine/codex CodexDispatcher.aiScore.
// CommandPhase._get_effective_leadership (CommandPhase.gd:946-972, not exported by
// the engine) is reproduced over the engine's codex hook sites (leadership /
// ignores_ld_modifiers / leadership_penalty), the same sites Godot's function calls.

import { dist, gdFormat, str, type V } from '@w40k/engine/compat';
import { codexDispatcherFor, codexDispatchers } from '@w40k/engine/codex';
import { getUsedOncePerBattleAbilities } from '@w40k/engine/abilities';
import type { AiContext } from '../context.ts';
import type { HookEnv } from '@w40k/engine/codex';
import { gdFloat, gdInt, get, has, isEmpty, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { dn, getEnemyUnits, getObjectives, getUnitsForPlayer, isMeleeFocusedUnit, PIXELS_PER_INCH } from '../util.ts';
import { getAliveModels, getClosestModelDistanceInches, getUnitCentroid } from './damage.ts';
import { aiModelInObjectiveRange, estimateObjectiveVpValue, getOcAtPosition, unitHasModelInControlRange, unitOcAtPosition } from './objectives.ts';
import { estimateUnitRangedStrength, getPlayerCpFromSnapshot as threatPlayerCp } from './threat.ts';
import { godotDefect } from '@w40k/engine/engine';
import { getMaxWeaponRange } from '../phases/formations.ts';
import { getNearestEnemyForCharge } from '../decide.ts';
import { estimateUnitRemainingWounds as engagedRemainingWounds, getEngagingEnemyUnits } from '../phases/engaged.ts';
import { chargeSuccessProbability } from '../phases/charge.ts';
import { getTargetWoundsPerModel } from './damage.ts';
import { engagementRangePx } from './turn-plan.ts';

const kwOf = (u: unknown): unknown[] => get(get(u, 'meta', {}), 'keywords', []) as unknown[];
const flagsOf = (u: unknown): Dict => get(u, 'flags', {}) as Dict;

/** _implemented_faction_stratagems */
export function implementedFactionStratagems(c: AiContext, player: number): Dict[] {
  return c.stratagems.getImplementedFactionStratagemsForPlayer(player) as Dict[];
}

/** _faction_stratagem_usable */
export function factionStratagemUsable(c: AiContext, player: number, strat: Dict, targetUnitId: string): boolean {
  return Boolean(get(c.stratagems.canUseStratagem(player, str(get(strat, 'id', '')), targetUnitId), 'can_use', false));
}

let dispatcherCache: ReturnType<typeof codexDispatchers> | null = null;

/** _codex_for_strat: the codex dispatcher (Orks, Custodes, Space Wolves, Space Marines order) that owns `strat`, or null. */
export function codexForStrat(c: AiContext, strat: Dict): ReturnType<typeof codexDispatcherFor> {
  if (dispatcherCache === null) {
    const core = get(c.engine.data, 'stratagems', null);
    dispatcherCache = codexDispatchers(core === null ? undefined : (get(core, 'core', undefined) as never));
  }
  return codexDispatcherFor(strat, dispatcherCache);
}

export { chargeSuccessProbability, getMaxWeaponRange };

/** _p_2d6_fail(needed): P(2D6 < needed). */
export function p2d6Fail(needed: number): number {
  return 1.0 - chargeSuccessProbability(needed);
}

const hookEnv = (c: AiContext): HookEnv => ({ ctx: c.engine, state: c.gameState.state });

/**
 * CommandPhase._get_effective_leadership(unit_id) (CommandPhase.gd:946-972):
 * the highest Ld among the Attached unit's models (SMAbilitiesC.leadership on
 * each), improved by flags.effect_improve_leadership, then (11e, unless the
 * unit ignores Ld modifiers — CustodesAbilities) worsened by
 * OrkAbilities11e.leadership_penalty. Reads the live GameState.
 */
export function getEffectiveLeadership(c: AiContext, unitId: string): number {
  const units = get(c.gameState.state, 'units', {});
  const env = hookEnv(c);
  const unit = get(units, unitId, {}) as Dict;
  let ld = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'leadership', 7));
  ld = gdInt(c.engine.codex.fold('leadership', env, unit, ld)); // WP-M4c Seeker of the Unfound
  for (const charId of get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[]) {
    const charUnit = get(units, str(charId), {}) as Dict;
    if (isEmpty(charUnit)) continue;
    let charLd = gdInt(get(get(get(charUnit, 'meta', {}), 'stats', {}), 'leadership', 7));
    charLd = gdInt(c.engine.codex.fold('leadership', env, charUnit, charLd));
    if (charLd > ld) ld = charLd;
  }
  // HUGE SHOW-OFFS (More Dakka!): 'improve the Leadership characteristic by 1'.
  ld -= gdInt(get(get(unit, 'flags', {}), 'effect_improve_leadership', 0));
  // MADCAP ARTILLERY 'zapped': worsen Leadership by 1 — ignored by a Vexilla.
  const edition: number = c.engine.edition;
  if (edition >= 11 && !c.engine.codex.any('ignores_ld_modifiers', env, unitId)) {
    ld += gdInt(c.engine.codex.sum('leadership_penalty', env, unitId));
  }
  return ld;
}

/** _effective_leadership_for(unit_id, unit, snapshot): the Ld the battle-shock roll is taken against. */
export function effectiveLeadershipFor(c: AiContext, unitId: string, unit: Dict, snapshot: Dict): number {
  // Godot prefers CommandPhase._get_effective_leadership whenever the unit is in the live GameState.
  if (unitId !== '' && has(get(c.gameState.state, 'units', {}), unitId)) {
    return gdInt(getEffectiveLeadership(c, unitId));
  }
  // Snapshot-only fallback (headless tests, hypothetical states).
  let ld = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'leadership', 7));
  for (const charId of get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[]) {
    const charUnit = get(get(snapshot, 'units', {}), str(charId), {}) as Dict;
    if (isEmpty(charUnit)) continue;
    const charLd = gdInt(get(get(get(charUnit, 'meta', {}), 'stats', {}), 'leadership', 0));
    if (charLd > ld) ld = charLd;
  }
  return ld;
}

export interface FlipValue { vp: number; p_fail: number; score: number; objectives: string[] }

/** _battle_shock_flip_value */
export function battleShockFlipValue(c: AiContext, target: Dict, targetId: string, snapshot: Dict, player: number, rollModifier = 0): FlipValue {
  const empty: FlipValue = { vp: 0.0, p_fail: 0.0, score: 0.0, objectives: [] };
  if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT') <= 0.0) return empty;
  if (isEmpty(target)) return empty;
  if (get(flagsOf(target), 'battle_shocked', false)) return empty;
  const targetOc = gdInt(get(get(get(target, 'meta', {}), 'stats', {}), 'objective_control', 0));
  if (targetOc <= 0) return empty;
  const friendly = getUnitsForPlayer(snapshot, player);
  const enemies = getEnemyUnits(snapshot, player);
  const objectives = getObjectives(snapshot);
  let myHolds = 0;
  let theirHolds = 0;
  for (const op of objectives) {
    const f = getOcAtPosition(c, op, friendly, player, true);
    const e = getOcAtPosition(c, op, enemies, player, false);
    if (f > e) myHolds += 1;
    else if (e > f) theirHolds += 1;
  }
  let totalVp = 0.0;
  const flipped: string[] = [];
  if (getUnitCentroid(target) === null) return empty;
  for (let i = 0; i < objectives.length; i++) {
    const op = objectives[i];
    let contributes = false;
    for (const m of get(target, 'models', []) as Dict[]) {
      if (!get(m, 'alive', true)) continue;
      if (aiModelInObjectiveRange(c, m, op)) {
        contributes = true;
        break;
      }
    }
    if (!contributes) continue;
    const fOc = getOcAtPosition(c, op, friendly, player, true);
    const eOc = getOcAtPosition(c, op, enemies, player, false);
    const eAfter = Math.max(0, eOc - unitOcAtPosition(c, op, targetId, target, enemies));
    const flipsToUs = fOc >= 1 && fOc <= eOc && fOc > eAfter;
    const deniesThem = eOc > fOc && eAfter <= fOc;
    if (!(flipsToUs || deniesThem)) continue;
    let zone = '';
    const boardObjs = get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];
    if (i < boardObjs.length) zone = str(get(boardObjs[i], 'zone', ''));
    const isHome = (player === 1 && zone === 'player1') || (player === 2 && zone === 'player2');
    const isEnemyHome = (player === 1 && zone === 'player2') || (player === 2 && zone === 'player1');
    const r = estimateObjectiveVpValue(c, { is_home: isHome, is_enemy_home: isEnemyHome, is_central: !isHome && !isEnemyHome, is_held_by_me: flipsToUs }, player, myHolds, theirHolds);
    let objVp = gdFloat(r.vp);
    if (!flipsToUs) objVp *= 0.5;
    totalVp += objVp;
    flipped.push(gdFormat('obj%d (%+.1f VP)', [i, objVp]));
  }
  if (totalVp <= 0.0) return empty;
  const ld = effectiveLeadershipFor(c, targetId, target, snapshot);
  const pFail = p2d6Fail(ld - rollModifier);
  const weight = getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT');
  return { vp: totalVp, p_fail: pFail, score: totalVp * pFail * weight, objectives: flipped };
}

/** _best_battle_shock_target(snapshot, player, roll_modifier, filter(unit_id, unit)) */
export function bestBattleShockTarget(c: AiContext, snapshot: Dict, player: number, rollModifier: number, filter: (id: string, unit: Dict) => boolean): Dict {
  let best: Dict = {};
  let bestScore = 0.0;
  const units = get(snapshot, 'units', {}) as Dict;
  for (const eid of Object.keys(getEnemyUnits(snapshot, player))) {
    const enemy = units[eid] as Dict;
    if (getAliveModels(enemy).length === 0) continue;
    if (!filter(eid, enemy)) continue;
    const v = battleShockFlipValue(c, enemy, eid, snapshot, player, rollModifier);
    if (v.score > bestScore) {
      bestScore = v.score;
      best = { enemy_id: eid, enemy_name: dn(enemy, eid), eval: v };
    }
  }
  return best;
}

/** _score_faction_stratagem_use: {unit_id, unit_name, score, reason, context} or {}. */
export function scoreFactionStratagemUse(c: AiContext, stratName: string, strat: Dict, snapshot: Dict, player: number, phaseName: string,
  friendly: Dict, enemies: Dict, battleRound: number): Dict {
  const panel = codexForStrat(c, strat);
  if (panel !== null) {
    let cbest: Dict = {};
    const env = { ctx: c.engine, state: c.gameState.state };
    for (const cuid of Object.keys(friendly)) {
      const cscore = panel.aiScore(env, strat, player, cuid, '', { phase: phaseName });
      if (cscore > gdFloat(get(cbest, 'score', 0.0)) && factionStratagemUsable(c, player, strat, cuid)) {
        cbest = { unit_id: cuid, unit_name: dn(friendly[cuid], cuid), score: cscore, reason: gdFormat('codex heuristic (%.1f)', [cscore]) };
      }
    }
    // GODOT DEFECT AI1-7 (copied; fix plan .llm/defect-fix-plan.md): the codex panel scores GILDED CHAMPION 0.0, so the
    // named heuristic below (2.4 / 2.0 for a CHARACTER with a spent once-per-battle ability) is dead and the AI never
    // uses it. Fixed: when the panel finds nothing for GILDED CHAMPION, the named heuristic scores it.
    if (!(isEmpty(cbest) && stratName === 'GILDED CHAMPION' && !godotDefect(c.engine, 'AI1-7'))) return cbest;
  }
  const units = get(snapshot, 'units', {}) as Dict;
  switch (stratName) {
    case "'ERE WE GO": {
      if (phaseName !== 'movement') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0 || get(flagsOf(unit), 'moved', false)) continue;
        if (!isMeleeFocusedUnit(unit)) continue;
        const nearest = getNearestEnemyForCharge(c, unit, enemies);
        if (isEmpty(nearest)) continue;
        const d = gdFloat(get(nearest, 'distance_inches', 99.0));
        const moveIn = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
        const gap = d - moveIn;
        if (gap >= 6.0 && gap <= 13.0) {
          const power = getAliveModels(unit).length;
          const s = 2.0 + power * 0.15 + (gap >= 8.0 ? 2.0 : 1.0);
          if (s > bestScore) {
            bestScore = s;
            best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('+2 Advance/Charge closes an %.0f" gap', [gap]) };
          }
        }
      }
      return best;
    }
    case 'MOB RULE': {
      if (phaseName !== 'command') return {};
      const mobs: [string, Dict][] = [];
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length >= 10 && kwOf(unit).includes('MOB')) mobs.push([uid, unit]);
      }
      if (mobs.length === 0) return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (!get(flagsOf(unit), 'battle_shocked', false)) continue;
        if (!kwOf(unit).includes('INFANTRY')) continue;
        const up = getUnitCentroid(unit);
        for (const [, mob] of mobs) {
          const mp = getUnitCentroid(mob);
          if (up !== null && mp !== null && dist(up, mp) <= 6.0 * PIXELS_PER_INCH) {
            let mobId = '';
            for (const mUid of Object.keys(friendly)) {
              if (friendly[mUid] === mob) {
                mobId = mUid;
                break;
              }
            }
            const pts = gdFloat(get(get(unit, 'meta', {}), 'points', 0));
            return { unit_id: mobId, unit_name: dn(mob, mobId), score: 2.5 + pts / 100.0, reason: `unshocks ${dn(unit, uid)} (regains OC + stratagem access)`, context: { battle_shock_target_id: uid } };
          }
        }
      }
      return {};
    }
    case "SQUIG FLINGIN'": {
      if (phaseName !== 'movement') return {};
      if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT') <= 0.0) return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const flinger = friendly[uid] as Dict;
        if (getAliveModels(flinger).length === 0) continue;
        const fc = getUnitCentroid(flinger);
        if (fc === null) continue;
        const inRange = (_eid: string, enemy: Dict): boolean => {
          const ec = getUnitCentroid(enemy);
          return ec !== null && dist(fc, ec) <= 9.0 * PIXELS_PER_INCH;
        };
        const pick = bestBattleShockTarget(c, snapshot, player, -1, inRange);
        if (isEmpty(pick)) continue;
        const ev = pick.eval as FlipValue;
        const s = ev.score;
        if (s > bestScore) {
          bestScore = s;
          best = {
            unit_id: uid,
            unit_name: dn(flinger, uid),
            score: s,
            reason: gdFormat("battle-shocks %s (%.0f%% fail vs Ld) — OC drops to '-' on %s", [pick.enemy_name, ev.p_fail * 100.0, ev.objectives.join(', ')]),
            context: { enemy_unit_id: pick.enemy_id },
          };
        }
      }
      return best;
    }
    case 'IMPENDING CRUNCH': {
      if (phaseName !== 'charge') return {};
      if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT') <= 0.0) return {};
      let best: Dict = {};
      let bestScore = 0.0;
      const erIn = engagementRangePx(c) / PIXELS_PER_INCH;
      for (const uid of Object.keys(friendly)) {
        const charger = friendly[uid] as Dict;
        if (getAliveModels(charger).length === 0) continue;
        if (!get(flagsOf(charger), 'charged_this_turn', false)) continue;
        let total = 0.0;
        const names: string[] = [];
        for (const eid of Object.keys(enemies)) {
          const enemy = enemies[eid] as Dict;
          if (getClosestModelDistanceInches(charger, enemy) > erIn) continue;
          const v = battleShockFlipValue(c, enemy, eid, snapshot, player, -1);
          if (v.score > 0.0) {
            total += v.score;
            names.push(gdFormat('%s (%.0f%%)', [dn(enemy, eid), v.p_fail * 100.0]));
          }
        }
        if (total > bestScore) {
          bestScore = total;
          best = { unit_id: uid, unit_name: dn(charger, uid), score: total, reason: `battle-shocks ${names.join(', ')} — OC drops to '-' while they hold objectives`, context: {} };
        }
      }
      return best;
    }
    case 'GRAB AND BASH': {
      if (phaseName !== 'command') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (get(flagsOf(unit), 'waaagh_active', false)) continue;
        if (!isMeleeFocusedUnit(unit) || getAliveModels(unit).length === 0) continue;
        const nearest = getNearestEnemyForCharge(c, unit, enemies);
        if (isEmpty(nearest)) continue;
        const d = gdFloat(get(nearest, 'distance_inches', 99.0));
        const moveIn = gdFloat(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
        if (d <= moveIn + 14.0) {
          const s = 2.0 + getAliveModels(unit).length * 0.2;
          if (s > bestScore) {
            bestScore = s;
            best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('Waaagh! buffs before a %.0f" engagement', [d]) };
          }
        }
      }
      return best;
    }
    case 'ARCHEOTECH MUNITIONS': {
      if (phaseName !== 'shooting') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (get(flagsOf(unit), 'has_shot', false) || getAliveModels(unit).length === 0) continue;
        const strength = estimateUnitRangedStrength(c, unit);
        if (strength < 4.0) continue;
        let inRange = false;
        const centroid = getUnitCentroid(unit);
        const maxRange = getMaxWeaponRange(unit);
        if (centroid !== null) {
          for (const eUid of Object.keys(enemies)) {
            const ep = getUnitCentroid(enemies[eUid] as Dict);
            if (ep !== null && dist(centroid, ep) <= maxRange * PIXELS_PER_INCH) {
              inRange = true;
              break;
            }
          }
        }
        if (!inRange) continue;
        const s = 1.0 + strength * 0.25;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('Lethal Hits on ranged output %.1f before it shoots', [strength]) };
        }
      }
      return best;
    }
    case 'AVENGE THE FALLEN': {
      if (phaseName !== 'fight') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        const alive = getAliveModels(unit).length;
        if (alive === 0 || get(flagsOf(unit), 'fought_this_phase', false)) continue;
        const starting = (get(unit, 'models', []) as unknown[]).length;
        if (alive >= starting) continue;
        if (getEngagingEnemyUnits(c, unit, uid, enemies).length === 0) continue;
        const belowHalf = alive * 2 <= starting;
        const bonus = (belowHalf ? 2 : 1) * alive;
        const s = 1.0 + bonus * 0.35;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat('+%d melee attacks (%s)', [bonus, belowHalf ? 'below half' : 'below strength']) };
        }
      }
      return best;
    }
    case 'UNBRIDLED CARNAGE': {
      if (phaseName !== 'fight') return {};
      let best: Dict = {};
      let bestScore = 0.0;
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        const alive = getAliveModels(unit).length;
        if (alive === 0 || get(flagsOf(unit), 'fought_this_phase', false)) continue;
        if (getEngagingEnemyUnits(c, unit, uid, enemies).length === 0) continue;
        const s = 0.5 + alive * 0.3;
        if (s > bestScore) {
          bestScore = s;
          best = { unit_id: uid, unit_name: dn(unit, uid), score: s, reason: gdFormat("crit on 5+ across %d models' melee attacks", [alive]) };
        }
      }
      return best;
    }
    case 'MULTIPOTENTIALITY': {
      if (phaseName !== 'movement') return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (!get(flagsOf(unit), 'fell_back', false)) continue;
        if (getAliveModels(unit).length === 0) continue;
        const strength = estimateUnitRangedStrength(c, unit);
        return { unit_id: uid, unit_name: dn(unit, uid), score: 1.5 + strength * 0.2, reason: 'fell back but can still shoot/charge' };
      }
      return {};
    }
    case 'GILDED CHAMPION': {
      if (battleRound >= 5 || isEmpty(enemies)) return {};
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0) continue;
        if (!kwOf(unit).includes('CHARACTER')) continue;
        const spent = getUsedOncePerBattleAbilities(c.gameState.state, uid);
        if (spent.length === 0) continue;
        if (!factionStratagemUsable(c, player, strat, uid)) continue;
        return { unit_id: uid, unit_name: dn(unit, uid), score: battleRound <= 3 ? 2.4 : 2.0, reason: `restores spent '${str(spent[0])}' for one more use` };
      }
      return {};
    }
    case 'VIGILANCE ETERNAL': {
      if (phaseName !== 'movement' || battleRound < 2) return {};
      const objectives = getObjectives(snapshot);
      for (const uid of Object.keys(friendly)) {
        const unit = friendly[uid] as Dict;
        if (getAliveModels(unit).length === 0) continue;
        if (!kwOf(unit).includes('BATTLELINE')) continue;
        if (get(flagsOf(unit), 'moved', false)) continue;
        if (getUnitCentroid(unit) === null) continue;
        for (const op of objectives) {
          if (unitHasModelInControlRange(c, unit, op)) {
            const eOc = getOcAtPosition(c, op, units, player, false);
            if (eOc === 0) return { unit_id: uid, unit_name: dn(unit, uid), score: 2.2, reason: 'locks the objective so the holder can push out' };
          }
        }
      }
      return {};
    }
    default:
      return {};
  }
}

/** evaluate_proactive_faction_stratagems: a USE_STRATAGEM action or {}. */
export function evaluateProactiveFactionStratagems(c: AiContext, snapshot: Dict, player: number, phaseName: string): Dict {
  const strats = implementedFactionStratagems(c, player);
  if (strats.length === 0) return {};
  const friendly = getUnitsForPlayer(snapshot, player);
  const enemies = getEnemyUnits(snapshot, player);
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const playerCp = threatPlayerCp(c, snapshot, player);
  let best: Dict = {};
  let bestScore = 0.0;
  const considered: string[] = [];
  const scored: Dict[] = [];
  for (const strat of strats) {
    const windows = get(get(strat, 'timing', {}), 'windows', []) as unknown[];
    if (windows.length > 0) continue;
    const stratName = str(get(strat, 'name', '')).replaceAll('’', "'").toUpperCase();
    const stratPhase = str(get(get(strat, 'timing', {}), 'phase', ''));
    if (stratPhase !== 'any' && stratPhase !== phaseName && !stratPhase.split('_or_').includes(phaseName)) continue;
    const cpCost = gdInt(get(strat, 'cp_cost', 1));
    if (playerCp < cpCost) continue;
    const pick = scoreFactionStratagemUse(c, stratName, strat, snapshot, player, phaseName, friendly, enemies, battleRound);
    if (isEmpty(pick)) continue;
    considered.push(gdFormat('%s on %s: %.1f', [stratName, get(pick, 'unit_name', '?'), get(pick, 'score', 0.0)]));
    const usable = factionStratagemUsable(c, player, strat, str(get(pick, 'unit_id', '')));
    scored.push({
      description: gdFormat('%s on %s — %s%s', [get(strat, 'name', stratName), get(pick, 'unit_name', '?'), str(get(pick, 'reason', '')), usable ? '' : ' (not usable right now)']),
      score: gdFloat(get(pick, 'score', 0.0)),
      key: `${str(get(strat, 'id', ''))}|${str(get(pick, 'unit_id', ''))}`,
      score_breakdown: { stratagem_value: gdFloat(get(pick, 'score', 0.0)), cp_cost: cpCost },
      eligible: usable,
    });
    if (gdFloat(get(pick, 'score', 0.0)) > bestScore && usable) {
      bestScore = gdFloat(get(pick, 'score', 0.0));
      best = { strat, unit_id: get(pick, 'unit_id', ''), unit_name: get(pick, 'unit_name', ''), reason: get(pick, 'reason', ''), context: get(pick, 'context', {}) };
    }
  }
  let useThreshold = 2.0;
  if (playerCp <= gdInt(get(get(best, 'strat', {}), 'cp_cost', 1))) useThreshold = 3.0;
  if (scored.length > 0) {
    const use = !isEmpty(best) && bestScore >= useThreshold;
    for (const pc of scored) (pc.score_breakdown as Dict).use_threshold = useThreshold;
    scored.push({ description: 'Hold (save the CP)', score: useThreshold, key: 'hold', score_breakdown: { use_threshold: useThreshold, cp_available: playerCp } });
    recordChoice(c.mem, 'proactive_stratagem', str(get(best, 'unit_id', '')), `${phaseName} phase stratagems`, scored,
      use ? `${str(get(get(best, 'strat', {}), 'id', ''))}|${str(get(best, 'unit_id', ''))}` : 'hold', { phase: phaseName, cp: playerCp });
  }
  if (!isEmpty(best) && bestScore >= useThreshold) {
    const strat = best.strat as Dict;
    for (const s of considered) addThinkingStep(c.mem, `  weighed ${s}`);
    addThinkingStep(c.mem, gdFormat('Using %s on %s — %s (score %.1f, %d CP)', [get(strat, 'name', '?'), best.unit_name, best.reason, bestScore, gdInt(get(strat, 'cp_cost', 1))]));
    const action: Dict = {
      type: 'USE_STRATAGEM',
      stratagem_id: get(strat, 'id', ''),
      target_unit_id: best.unit_id,
      cp_cost: gdInt(get(strat, 'cp_cost', 1)),
      _ai_description: gdFormat('AI uses %s on %s (%s)', [get(strat, 'name', '?'), best.unit_name, best.reason]),
    };
    if (!isEmpty(best.context)) action.context = best.context;
    return action;
  }
  if (considered.length > 0) {
    for (const s of considered) addThinkingStep(c.mem, `  weighed ${s}`);
    addThinkingStep(c.mem, gdFormat('Holding faction stratagems this phase: best %.1f < %.1f threshold (CP: %d)', [bestScore, useThreshold, playerCp]));
  }
  return {};
}

// threat.ts / engaged.ts helpers take an unused context (`_c`).
const NO_CTX = undefined as unknown as AiContext;

/** _get_player_cp_from_snapshot — eval/threat.ts's copy (no context needed). */
export function getPlayerCpFromSnapshot(snapshot: Dict, player: number): number {
  return threatPlayerCp(NO_CTX, snapshot, player);
}

/** _estimate_unit_remaining_wounds — phases/engaged.ts's copy (no context needed). */
export function estimateUnitRemainingWounds(unit: Dict): number {
  return engagedRemainingWounds(NO_CTX, unit);
}

/** _get_stratagem_cp_cost(strat_id, default) — StratagemManager.stratagems[id].cp_cost. */
export function getStratagemCpCost(c: AiContext, stratId: string, dflt = 1): number {
  const s = c.stratagems.getStratagem(stratId);
  return isEmpty(s) ? dflt : gdInt(get(s, 'cp_cost', dflt));
}

/**
 * _score_grenade_target: mortal wounds (avg 3 from 6D6 at 4+) vs remaining wounds, 1W / elite / CHARACTER bonuses.
 * `fixed` (AI1-4 fixed): the remaining wounds are each alive model's `current_wounds` (a wounded target scores higher).
 */
// GODOT DEFECT AI1-4 (copied; fix plan .llm/defect-fix-plan.md): sums the profile wounds, not current_wounds.
export function scoreGrenadeTarget(target: Dict, fixed = false): number {
  const alive = getAliveModels(target);
  if (alive.length === 0) return 0.0;
  let wpm = getTargetWoundsPerModel(target);
  const avgMw = 3.0;
  if (wpm <= 0) wpm = 1;
  let remaining = 0.0;
  for (const m of alive) remaining += gdFloat(fixed ? get(m, 'current_wounds', get(m, 'wounds', wpm)) : get(m, 'wounds', wpm));
  let score = (avgMw / Math.max(remaining, 1.0)) * 5.0;
  if (wpm === 1) score += 1.0;
  if (alive.length <= 3 && wpm >= 3) score += 1.0;
  for (const kw of get(get(target, 'meta', {}), 'keywords', []) as unknown[]) {
    if (str(kw).toUpperCase() === 'CHARACTER') {
      score += 1.5;
      break;
    }
  }
  return score;
}

/** evaluate_grenade_usage(snapshot, player) -> {should_use, grenade_unit_id, target_unit_id, description}. */
// GODOT DEFECT AI1-1 (copied; fix plan .llm/defect-fix-plan.md): grenade target list uses model centres only (no LoS, no bases, engaged targets kept).
export function evaluateGrenadeUsage(c: AiContext, snapshot: Dict, player: number): Dict {
  const eligible = c.stratagems.getGrenadeEligibleUnits(player);
  if (eligible.length === 0) return { should_use: false };
  let best = 0.0;
  let bestUnit = '', bestTarget = '', bestUnitName = '', bestTargetName = '';
  for (const entry of eligible) {
    const uid = str(entry.unit_id);
    const unit = get(get(snapshot, 'units', {}), uid, {}) as Dict;
    if (isEmpty(unit)) continue;
    const strength = estimateUnitRangedStrength(c, unit);
    const targets = c.rules.getGrenadeEligibleTargets(uid, snapshot);
    if (targets.length === 0) continue;
    for (const ti of targets) {
      const tid = str(ti.unit_id);
      const target = get(get(snapshot, 'units', {}), tid, {}) as Dict;
      if (isEmpty(target)) continue;
      // GODOT DEFECT AI1-4: fixed, the target's remaining wounds are its models' current_wounds.
      let score = scoreGrenadeTarget(target, !godotDefect(c.engine, 'AI1-4'));
      if (strength > 4.0) score *= 0.3;
      else if (strength > 2.0) score *= 0.7;
      if (score > best) {
        best = score;
        bestUnit = uid;
        bestTarget = tid;
        bestUnitName = str(get(entry, 'unit_name', uid));
        bestTargetName = str(get(ti, 'unit_name', tid));
      }
    }
  }
  if (best >= 2.0 && bestUnit !== '' && bestTarget !== '') {
    return { should_use: true, grenade_unit_id: bestUnit, target_unit_id: bestTarget, description: `${bestUnitName} throws GRENADE at ${bestTargetName}` };
  }
  return { should_use: false };
}

export type { V };
