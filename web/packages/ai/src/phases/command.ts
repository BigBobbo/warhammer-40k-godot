// AIDecisionMaker._decide_command (AIDecisionMaker.gd:6351-6744),
// _select_combat_doctrine (:6748-6788), _evaluate_insane_bravery (:26240-26305)
// and _waaagh_effects_summary (:3281) — AI4.

import { Phase } from '@w40k/engine/state';
import { add, dist, divS, gdFormat, vec, type V } from '@w40k/engine/compat';
import type { PhasePlugin } from '../driver/interfaces.ts';
import type { AiContext } from '../context.ts';
import { NotPortedError } from '../context.ts';
import { swAiCommandAction } from '@w40k/engine/codex';
import { godotDefect } from '@w40k/engine/engine';
import { secondarySwapped } from '@w40k/engine/phases/command';
import { getParam } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { getAliveModels, getUnitCentroid } from '../eval/damage.ts';
import { unitHasModelInControlRange, unitOnAnyObjective } from '../eval/objectives.ts';
import { PIXELS_PER_INCH, dn, getEnemyUnits, getObjectives, getUnitsForPlayer } from '../util.ts';
import { getNearestEnemyForCharge } from '../decide.ts';
import { estimateUnitRemainingWounds, evaluateProactiveFactionStratagems, getPlayerCpFromSnapshot, getStratagemCpCost, p2d6Fail } from '../eval/stratagems.ts';
import { buildPrimaryAwareness, buildSecondaryAwareness, evaluateMissionAchievability } from '../eval/missions.ts';

/** _waaagh_effects_summary (FactionAbilityManager.waaagh_effects_summary at 11e). */
export function waaaghEffectsSummary(): string {
  return 'riled up: 5+ invuln, ranged [ASSAULT], advance and charge';
}

const roundOf = (snapshot: Dict): number => get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;

/** _evaluate_insane_bravery(snapshot, use_strat_actions, player) */
export function evaluateInsaneBravery(c: AiContext, snapshot: Dict, actions: readonly Dict[], _player: number): Dict {
  void _player;
  let bestAction: Dict = {};
  let bestScore = 0.0;
  const battleRound = roundOf(snapshot);
  const objectives = getObjectives(snapshot);
  const units = get(snapshot, 'units', {}) as Dict;
  for (const action of actions) {
    const uid = String(get(action, 'target_unit_id', ''));
    const unit = get(units, uid, {}) as Dict;
    if (isEmpty(unit)) continue;
    const name = dn(unit, uid);
    const ld = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'leadership', 7));
    const pFail = p2d6Fail(ld);
    let value = 0.0;
    let onObjective = false;
    if (getUnitCentroid(unit) !== null) {
      for (const op of objectives) {
        if (unitHasModelInControlRange(c, unit, op)) {
          onObjective = true;
          break;
        }
      }
    }
    if (getParam(c.mem, 'FIX_OBJ_AREA_ON_OBJ', AI_CONSTS.FIX_OBJ_AREA_ON_OBJ.value as number) >= 0.5) {
      const oao = unitOnAnyObjective(c, unit, snapshot, objectives);
      if (oao !== onObjective) c.log(`AIDecisionMaker: [FIX_OBJ_AREA_ON_OBJ] ${name} insane_bravery_on_objective old=${onObjective} new=${oao}`);
      onObjective = oao;
    }
    if (onObjective) value += 3.0;
    value += gdFloat(get(get(unit, 'meta', {}), 'points', 0)) / 100.0;
    if (battleRound >= 3) value += 1.0;
    const score = pFail * value;
    addThinkingStep(c.mem, gdFormat('Insane Bravery check for %s: fail chance %.0f%% (Ld %d), value %.1f → score %.2f', [name, pFail * 100.0, ld, value, score]));
    if (score > bestScore) {
      bestScore = score;
      bestAction = action;
    }
  }
  if (bestScore >= 1.2 && !isEmpty(bestAction)) {
    const uid = String(get(bestAction, 'target_unit_id', ''));
    const name = dn(get(units, uid, {}), uid);
    addThinkingStep(c.mem, gdFormat('Using INSANE BRAVERY on %s (score %.2f ≥ 1.2) — auto-pass the battle-shock test', [name, bestScore]));
    const sid = String(get(bestAction, 'stratagem_id', 'insane_bravery'));
    return { type: 'USE_STRATAGEM', stratagem_id: sid, target_unit_id: uid, cp_cost: getStratagemCpCost(c, sid, 1),
      _ai_description: `AI uses INSANE BRAVERY on ${name} (auto-pass battle-shock)` };
  }
  if (bestScore > 0.0) addThinkingStep(c.mem, gdFormat("Holding INSANE BRAVERY (once per battle): best score %.2f < 1.2 — the risk doesn't justify it yet", [bestScore]));
  return {};
}

/** _select_combat_doctrine(doctrine_actions, battle_round) */
export function selectCombatDoctrine(c: AiContext, actions: readonly Dict[], battleRound: number): Dict {
  const keys = new Map<string, Dict>();
  for (const a of actions) keys.set(String(get(a, 'doctrine_key', '')), a);
  const order = battleRound <= 2 ? ['assault', 'tactical', 'devastator'] : battleRound <= 3 ? ['tactical', 'assault', 'devastator'] : ['devastator', 'tactical', 'assault'];
  for (const k of order) {
    if (keys.has(k)) {
      c.log(`AIDecisionMaker: P2-27 Combat Doctrine selected: ${k} (round ${battleRound})`);
      return { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: k, _ai_description: `Combat Doctrines: activate ${k} (round ${battleRound} priority)` };
    }
  }
  if (actions.length > 0) {
    const k = String(get(actions[0], 'doctrine_key', ''));
    return { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: k, _ai_description: `Combat Doctrines: activate ${k} (fallback)` };
  }
  return {};
}

/** _decide_command(snapshot, available_actions, player) */
export function decideCommand(c: AiContext, snapshot: Dict, available: readonly Dict[], player: number): Dict {
  const caches = c.mem.caches;
  for (const a of available) {
    const t = get(a, 'type', null);
    if (t === 'USE_COMMAND_REROLL' || t === 'DECLINE_COMMAND_REROLL') {
      return { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: get(a, 'actor_unit_id', get(a, 'unit_id', '')), _ai_description: 'Decline Command Re-roll (command phase fallback)' };
    }
  }
  const ib = available.filter((a) => get(a, 'type', null) === 'USE_STRATAGEM' && String(get(a, 'stratagem_id', '')).startsWith('insane_bravery'));
  if (ib.length > 0) {
    const d = evaluateInsaneBravery(c, snapshot, ib, player);
    if (!isEmpty(d)) return d;
  }
  for (const a of available) {
    if (get(a, 'type', null) === 'BATTLE_SHOCK_TEST') return { type: 'BATTLE_SHOCK_TEST', unit_id: get(a, 'unit_id', ''), _ai_description: 'Battle-shock test' };
  }
  const units = get(snapshot, 'units', {}) as Dict;

  for (const a of available) {
    if (get(a, 'type', null) !== 'CALL_WAAAGH') continue;
    const wr = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
    const rangePx = 22.0 * PIXELS_PER_INCH;
    const friendly = getUnitsForPlayer(snapshot, player) as Dict;
    const enemies = getEnemyUnits(snapshot, player) as Dict;
    let inRange = 0;
    let totalAlive = 0;
    for (const fid of Object.keys(friendly)) {
      const fu = friendly[fid] as Dict;
      if (getAliveModels(fu).length === 0) continue;
      if ((get(get(fu, 'meta', {}), 'keywords', []) as unknown[]).includes('UNKNOWN')) continue;
      totalAlive += 1;
      const fp = getUnitCentroid(fu);
      if (fp === null) continue;
      for (const eid of Object.keys(enemies)) {
        const eu = enemies[eid] as Dict;
        if (getAliveModels(eu).length === 0) continue;
        const ep = getUnitCentroid(eu);
        if (ep === null) continue;
        if (dist(fp, ep) < rangePx) {
          inRange += 1;
          break;
        }
      }
    }
    let should = false;
    let reason = '';
    if (wr >= 2) {
      should = true;
      reason = wr >= 3 ? `round ${wr} (use-it-or-lose-it)` : `round 2, ${inRange} units in range (early aggression)`;
    } else if (wr === 1 && inRange >= 1) {
      should = true;
      reason = `round 1, ${inRange} units in range (alpha strike)`;
    }
    if (should) {
      addThinkingStep(c.mem, `Calling WAAAGH! — ${reason} (${waaaghEffectsSummary()} for the army)`);
      c.log(`AIDecisionMaker: [WAAAGH] Calling WAAAGH! (${reason}) — ${waaaghEffectsSummary()}`);
      return { type: 'CALL_WAAAGH', _ai_description: `WAAAGH! — ${reason}` };
    }
    addThinkingStep(c.mem, `Holding WAAAGH!: round ${wr} with only ${inRange}/${totalAlive} units within ~22" of the enemy — the buff would be wasted this turn`);
    c.log(`AIDecisionMaker: [WAAAGH] Holding WAAAGH! (round ${wr}, ${inRange}/${totalAlive} units in range — waiting for better timing)`);
  }

  for (const a of available) {
    if (get(a, 'type', null) !== 'PLANT_WAAAGH_BANNER') continue;
    const pr = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
    const pu = get(units, String(get(a, 'unit_id', '')), {}) as Dict;
    const nearest = getNearestEnemyForCharge(c, pu, getEnemyUnits(snapshot, player) as Dict);
    const pd = !isEmpty(nearest) ? gdFloat(get(nearest, 'distance_inches', 99.0)) : 99.0;
    if (pr >= 2 || pd <= 18.0) {
      addThinkingStep(c.mem, gdFormat('Planting the Waaagh! Banner (round %d, nearest enemy %.0f") — free buff, no reason to wait', [pr, pd]));
      return { type: 'PLANT_WAAAGH_BANNER', unit_id: get(a, 'unit_id', ''), _ai_description: 'Plant the Waaagh! Banner (Waaagh! effects, 4+ invuln, OC 5)' };
    }
    addThinkingStep(c.mem, gdFormat('Holding the Waaagh! Banner: round 1 and nearest enemy %.0f" away — the buff would be wasted', [pd]));
  }

  for (const a of available) {
    if (get(a, 'type', null) !== 'USE_DA_KAPTIN') continue;
    const uid = String(get(a, 'target_unit_id', ''));
    const u = get(units, uid, {}) as Dict;
    const pts = gdFloat(get(get(u, 'meta', {}), 'points', 0));
    const name = dn(u, uid);
    let onObj = false;
    if (getUnitCentroid(u) !== null) {
      for (const op of getObjectives(snapshot)) {
        if (unitHasModelInControlRange(c, u, op)) {
          onObj = true;
          break;
        }
      }
    }
    if (pts >= 100.0 || onObj) {
      addThinkingStep(c.mem, gdFormat('Da Kaptin unshocks %s (%d pts%s) — D3 MW is a fair price for its OC back', [name, Math.trunc(pts), onObj ? ', on objective' : '']));
      return { type: 'USE_DA_KAPTIN', target_unit_id: uid, _ai_description: `Da Kaptin: ${name} is no longer Battle-shocked (D3 MW)` };
    }
    addThinkingStep(c.mem, gdFormat('Skipping Da Kaptin on %s: %d pts and off-objective — not worth D3 MW or the once-per-battle', [name, Math.trunc(pts)]));
  }

  for (const a of available) {
    if (get(a, 'type', null) !== 'USE_UNLEASH_THE_LIONS') continue;
    const ur = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
    const ucp = getPlayerCpFromSnapshot(snapshot, player);
    // AI-07: ask can_use_stratagem for THIS unit (StratagemManager.find_faction_stratagem_by_name).
    const sid = findFactionStratagemByName(c, player, 'UNLEASH THE LIONS');
    const auid = String(get(a, 'unit_id', ''));
    if (sid !== '') {
      const cu = c.stratagems.canUseStratagem(player, sid, auid);
      if (!truthy(get(cu, 'can_use', false))) {
        addThinkingStep(c.mem, `Unleash the Lions not usable on ${auid} right now (${String(get(c.stratagems.canUseStratagem(player, sid, auid), 'reason', ''))})`);
        continue;
      }
    }
    if (ur >= 2 && ucp >= 2) {
      addThinkingStep(c.mem, `Unleash the Lions (round ${ur}, ${ucp} CP): splitting into single models to cover more objectives`);
      return { type: 'USE_UNLEASH_THE_LIONS', unit_id: auid, cp_cost: 1, _ai_description: get(a, 'description', 'Unleash the Lions — split into single-model units') };
    }
    addThinkingStep(c.mem, `Holding Unleash the Lions: round ${ur} / ${ucp} CP — want round 2+ with CP to spare`);
  }

  for (const a of available) {
    if (get(a, 'type', null) !== 'USE_PSYCHIC_VEIL') continue;
    const uid = String(get(a, 'unit_id', ''));
    const u = get(units, uid, {}) as Dict;
    const w = estimateUnitRemainingWounds(u);
    if (w >= 3.0) {
      addThinkingStep(c.mem, `Psychic Veil on ${dn(u, uid)}: 5/6 chance of an 18" targeting shield vs 1/6 of D3 MW — casting`);
      return { type: 'USE_PSYCHIC_VEIL', unit_id: uid, _ai_description: get(a, 'description', 'Psychic Veil') };
    }
    addThinkingStep(c.mem, gdFormat('Skipping Psychic Veil: caster is at %.0f wounds — a rolled 1 (D3 MW) could kill it', [w]));
  }

  const loot = available.filter((a) => get(a, 'type', null) === 'SELECT_LOOT_OBJECTIVE');
  if (loot.length > 0) {
    let centroid: V = vec(0, 0);
    let n = 0;
    const mine = getUnitsForPlayer(snapshot, player) as Dict;
    for (const uid of Object.keys(mine)) {
      const cc = getUnitCentroid(mine[uid] as Dict);
      if (cc !== null) {
        centroid = add(centroid, cc);
        n += 1;
      }
    }
    if (n > 0) centroid = divS(centroid, n);
    let bestLoot = loot[0];
    let bestD = Infinity;
    const byId = new Map<string, V>();
    for (const obj of get(get(snapshot, 'board', {}), 'objectives', []) as Dict[]) {
      const raw = get(obj, 'position', null);
      if (raw !== null) byId.set(String(get(obj, 'id', '')), vec(gdFloat(get(raw, 'x', 0)), gdFloat(get(raw, 'y', 0))));
    }
    for (const a of loot) {
      const oid = String(get(a, 'objective_id', ''));
      if (!byId.has(oid)) continue;
      const d = dist(centroid, byId.get(oid)!);
      if (d < bestD) {
        bestD = d;
        bestLoot = a;
      }
    }
    addThinkingStep(c.mem, `Here Be Loot: marking ${String(get(bestLoot, 'objective_id', '?'))} (closest to the army's mass)`);
    return { type: 'SELECT_LOOT_OBJECTIVE', objective_id: get(bestLoot, 'objective_id', ''), _ai_description: get(bestLoot, 'description', 'Here Be Loot objective selected') };
  }

  // Space Wolves Combat Doctrines / Howling Onslaught (AIDecisionMaker.gd:6582-6596): the engine's
  // port (Z3b) checks the sw11e guard and asks SWArmyRules11e then SWDetachments11e.
  const swPick = swAiCommandAction({ ctx: c.engine, state: c.gameState.state }, player, available);
  if (!isEmpty(swPick)) {
    addThinkingStep(c.mem, String(get(swPick, '_ai_description', 'Space Wolves Command-phase rule')));
    return swPick;
  }

  const doctrines = available.filter((a) => get(a, 'type', null) === 'SELECT_COMBAT_DOCTRINE');
  if (doctrines.length > 0) {
    const d = selectCombatDoctrine(c, doctrines, get(get(snapshot, 'meta', {}), 'battle_round', 1) as number);
    if (!isEmpty(d)) return d;
  }

  // T7-25: secondary awareness (built once per round per player; decide() resets it on a new round).
  const awareness = player === 1 ? caches.secondaryAwarenessP1 : caches.secondaryAwarenessP2;
  if (isEmpty(awareness)) {
    const built = buildSecondaryAwareness(c, snapshot, player);
    if (player === 1) {
      caches.secondaryAwarenessP1 = built;
      caches.secondaryAwarenessRoundP1 = roundOf(snapshot);
    } else {
      caches.secondaryAwarenessP2 = built;
      caches.secondaryAwarenessRoundP2 = roundOf(snapshot);
    }
  }
  const cmdRound = roundOf(snapshot);
  const prim = player === 1 ? caches.primaryAwarenessP1 : caches.primaryAwarenessP2;
  const primRound = player === 1 ? caches.primaryAwarenessRoundP1 : caches.primaryAwarenessRoundP2;
  if (isEmpty(prim) || primRound !== cmdRound) {
    const built = buildPrimaryAwareness(c, snapshot, player);
    if (player === 1) {
      caches.primaryAwarenessP1 = built;
      caches.primaryAwarenessRoundP1 = cmdRound;
    } else {
      caches.primaryAwarenessP2 = built;
      caches.primaryAwarenessRoundP2 = cmdRound;
    }
  }

  const replace = available.filter((a) => get(a, 'type', null) === 'REPLACE_SECONDARY_MISSION');
  // GODOT DEFECT SECONDARY-SWAP: Godot swaps a card, then looks at the stratagems. Fixed: the swap is the last thing in the
  // Command phase, so the stratagems come before it and none after it (the phase refuses them).
  const swapLast = !godotDefect(c.engine, 'SECONDARY-SWAP');
  if (swapLast) {
    const first = secondarySwapped(c.engine, c.gameState.state) ? {} : evaluateProactiveFactionStratagems(c, snapshot, player, 'command');
    if (!isEmpty(first)) return first;
  }
  if (replace.length > 0) {
    const rr = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
    if (c.secondaries.isInitialized(player)) {
      const active = c.secondaries.getActiveMissions(player) as Dict[];
      const cpR = gdInt(get(get(get(snapshot, 'players', {}), String(player), {}), 'cp', 0));
      const scored: Dict[] = [];
      for (const a of replace) {
        const idx = get(a, 'mission_index', -1) as number;
        if (idx >= 0 && idx < active.length) {
          const mission = active[idx];
          const mName = String(get(mission, 'name', 'Unknown'));
          const score = evaluateMissionAchievability(c, snapshot, mission, player, rr);
          c.log(gdFormat("AIDecisionMaker: [REPLACE-MISSION] Evaluating newly drawn '%s': achievability = %.2f", [mName, score]));
          scored.push({ description: `Replace '${mName}'`, score: -score, key: String(idx), score_breakdown: { achievability: score } });
          if (score <= 0.25 && cpR >= 1) {
            c.log(gdFormat("AIDecisionMaker: [REPLACE-MISSION] Replacing bad draw '%s' (score=%.2f, CP=%d)", [mName, score, cpR]));
            scored.push({ description: 'Keep the draw', score: -0.25, key: 'keep', score_breakdown: { discard_threshold: 0.25, cp_available: cpR } });
            recordChoice(c.mem, 'replace_secondary', '', 'new secondary draw', scored, String(idx), { phase: 'command', round: rr });
            return { type: 'REPLACE_SECONDARY_MISSION', mission_index: idx, _ai_description: gdFormat("Replace bad draw '%s' (achievability %.2f)", [mName, score]) };
          }
          c.log(gdFormat("AIDecisionMaker: [REPLACE-MISSION] Keeping '%s' (score=%.2f)", [mName, score]));
        }
      }
      if (scored.length > 0) {
        scored.push({ description: 'Keep the draw' + (cpR < 1 ? ' (no CP to replace)' : ''), score: -0.25, key: 'keep', score_breakdown: { discard_threshold: 0.25, cp_available: cpR } });
        recordChoice(c.mem, 'replace_secondary', '', 'new secondary draw', scored, 'keep', { phase: 'command', round: rr });
      }
    }
  }

  const newOrders = available.filter((a) => get(a, 'type', null) === 'USE_NEW_ORDERS');
  if (newOrders.length > 0) {
    const br = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
    if (c.secondaries.isInitialized(player)) {
      const active = c.secondaries.getActiveMissions(player) as Dict[];
      let worstIdx = -1;
      let worstScore = Infinity;
      let worstName = '';
      for (let i = 0; i < active.length; i++) {
        const score = evaluateMissionAchievability(c, snapshot, active[i], player, br);
        const mname = String(get(active[i], 'name', 'Unknown'));
        c.log(gdFormat("AIDecisionMaker: [NEW-ORDERS] Mission '%s': achievability = %.2f", [mname, score]));
        if (score < worstScore) {
          worstScore = score;
          worstIdx = i;
          worstName = mname;
        }
      }
      const cp = gdInt(get(get(get(snapshot, 'players', {}), String(player), {}), 'cp', 0));
      const thr = br >= 3 ? 0.30 : 0.45;
      const scored: Dict[] = [];
      for (let i = 0; i < active.length; i++) {
        const na = gdFloat(evaluateMissionAchievability(c, snapshot, active[i], player, br));
        scored.push({ description: `New Orders: swap '${String(get(active[i], 'name', 'Unknown'))}'`, score: -na, key: String(i), score_breakdown: { achievability: na } });
      }
      const swap = worstIdx >= 0 && worstScore < thr && cp >= 1;
      if (scored.length > 0) {
        scored.push({ description: 'Keep every secondary' + (cp < 1 ? ' (no CP)' : ''), score: -thr, key: 'keep', score_breakdown: { discard_threshold: thr, cp_available: cp } });
        recordChoice(c.mem, 'new_orders', '', 'secondaries', scored, swap ? String(worstIdx) : 'keep', { phase: 'command', round: br });
      }
      if (swap) {
        for (const a of newOrders) {
          if (get(a, 'mission_index', null) === worstIdx) {
            c.log(gdFormat("AIDecisionMaker: [NEW-ORDERS] Using New Orders to swap '%s' (score=%.2f < %.2f, CP=%d)", [worstName, worstScore, thr, cp]));
            return { type: 'USE_NEW_ORDERS', mission_index: worstIdx, _ai_description: `New Orders: swap unachievable '${worstName}' for new mission` };
          }
        }
      } else {
        c.log(gdFormat("AIDecisionMaker: [NEW-ORDERS] Keeping missions (worst='%s' score=%.2f, threshold=%.2f, CP=%d)", [worstName, worstScore, thr, cp]));
      }
    }
  }

  const strat = swapLast ? {} : evaluateProactiveFactionStratagems(c, snapshot, player, 'command');
  if (!isEmpty(strat)) return strat;
  return { type: 'END_COMMAND', _ai_description: 'End Command Phase' };
}

/** StratagemManager.find_faction_stratagem_by_name(player, name). */
function findFactionStratagemByName(c: AiContext, player: number, name: string): string {
  if (c.stratagems.findFactionStratagemByName === undefined) throw new NotPortedError('S (stratagems)', 'StratagemManager.find_faction_stratagem_by_name');
  return c.stratagems.findFactionStratagemByName(player, name);
}

export const commandPlugin: PhasePlugin = { phase: Phase.COMMAND, owner: 'AI4', decide: decideCommand };
