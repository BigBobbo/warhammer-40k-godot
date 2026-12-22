// Battle-shock as objective denial (finding F009): AIDecisionMaker.gd
// _effective_leadership_for (:26065-26087), _battle_shock_flip_value
// (:26113-26222) and _best_battle_shock_target (:26224-26239), plus the
// CommandPhase._get_effective_leadership it prefers (CommandPhase.gd:946-972),
// which the engine does not export: ported here over the engine's codex hooks
// (`leadership` fold, `ignores_ld_modifiers` any, `leadership_penalty` sum —
// the three codex call sites of that function, hook-sites.generated.ts).
// Used by the SQUIG FLINGIN' / IMPENDING CRUNCH faction-stratagem scorers.

import { gdFormat, str } from '@w40k/engine/compat';
import type { HookEnv } from '@w40k/engine/codex';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { getAliveModels, getUnitCentroid } from './damage.ts';
import { aiModelInObjectiveRange, estimateObjectiveVpValue, getOcAtPosition, unitOcAtPosition } from './objectives.ts';
import { p2d6Fail } from './stratagems.ts';
import { dn, getEnemyUnits, getObjectives, getUnitsForPlayer } from '../util.ts';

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

export interface BattleShockFlip {
  vp: number;
  p_fail: number;
  score: number;
  objectives: string[];
}

const emptyFlip = (): BattleShockFlip => ({ vp: 0.0, p_fail: 0.0, score: 0.0, objectives: [] });

/**
 * _battle_shock_flip_value(target_unit, target_id, snapshot, player, roll_modifier):
 * the objectives the target's OC is holding that would flip / be denied if it
 * were battle-shocked, priced in VP, times the chance the roll fails.
 */
export function battleShockFlipValue(c: AiContext, targetUnit: Dict, targetId: string, snapshot: Dict, player: number, rollModifier = 0): BattleShockFlip {
  // Kill-switch first, so a caller that forgets the guard still costs nothing.
  if (getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT') <= 0.0) return emptyFlip();
  if (isEmpty(targetUnit)) return emptyFlip();
  // Already shocked — its OC is already "-", there is nothing left to deny.
  if (truthy(get(get(targetUnit, 'flags', {}), 'battle_shocked', false))) return emptyFlip();
  const targetOc = gdInt(get(get(get(targetUnit, 'meta', {}), 'stats', {}), 'objective_control', 0));
  if (targetOc <= 0) return emptyFlip();

  const friendlyUnits = getUnitsForPlayer(snapshot, player);
  const enemyUnits = getEnemyUnits(snapshot, player);

  const objectives = getObjectives(snapshot);
  let myHolds = 0;
  let theirHolds = 0;
  for (const objPos of objectives) {
    const f = getOcAtPosition(c, objPos, friendlyUnits, player, true);
    const e = getOcAtPosition(c, objPos, enemyUnits, player, false);
    if (f > e) myHolds += 1;
    else if (e > f) theirHolds += 1;
  }

  let totalVp = 0.0;
  const flipped: string[] = [];
  const targetCentroid = getUnitCentroid(targetUnit);
  if (targetCentroid === null) return emptyFlip();

  for (let i = 0; i < objectives.length; i++) {
    const objPos = objectives[i];
    let contributes = false;
    for (const m of get(targetUnit, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      // OBJ-GAP-2: the same per-model predicate objective control uses.
      if (aiModelInObjectiveRange(c, m, objPos)) {
        contributes = true;
        break;
      }
    }
    if (!contributes) continue;

    const friendlyOc = getOcAtPosition(c, objPos, friendlyUnits, player, true);
    const enemyOc = getOcAtPosition(c, objPos, enemyUnits, player, false);
    const enemyOcAfter = Math.max(0, enemyOc - unitOcAtPosition(c, objPos, targetId, targetUnit, enemyUnits));
    const flipsToUs = friendlyOc >= 1 && friendlyOc <= enemyOc && friendlyOc > enemyOcAfter;
    const deniesThem = enemyOc > friendlyOc && enemyOcAfter <= friendlyOc;
    if (!(flipsToUs || deniesThem)) continue;

    let objZone = '';
    const boardObjs = get(get(snapshot, 'board', {}), 'objectives', []) as Dict[];
    if (i < boardObjs.length) objZone = str(get(boardObjs[i], 'zone', ''));
    const isHome = (player === 1 && objZone === 'player1') || (player === 2 && objZone === 'player2');
    const isEnemyHome = (player === 1 && objZone === 'player2') || (player === 2 && objZone === 'player1');
    const vpResult = estimateObjectiveVpValue(c, {
      is_home: isHome,
      is_enemy_home: isEnemyHome,
      is_central: !isHome && !isEnemyHome,
      is_held_by_me: flipsToUs,
    }, player, myHolds, theirHolds);
    let objVp = gdFloat(vpResult.vp);
    // Denying without taking is worth less than taking.
    if (!flipsToUs) objVp *= 0.5;
    totalVp += objVp;
    flipped.push(gdFormat('obj%d (%+.1f VP)', [i, objVp]));
  }

  if (totalVp <= 0.0) return emptyFlip();

  // Use the SAME Leadership the engine actually rolls against.
  const ld = effectiveLeadershipFor(c, targetId, targetUnit, snapshot);
  // A -1 modifier to the roll is the same as needing one more on the dice.
  const pFail = p2d6Fail(ld - rollModifier);
  const weight = getParam(c.mem, 'BATTLE_SHOCK_DENIAL_WEIGHT');
  return { vp: totalVp, p_fail: pFail, score: totalVp * pFail * weight, objectives: flipped };
}

export interface BattleShockTarget {
  enemy_id: string;
  enemy_name: string;
  eval: BattleShockFlip;
}

/** _best_battle_shock_target(snapshot, player, roll_modifier, filter): {} (null here) when no enemy scores above 0. */
export function bestBattleShockTarget(c: AiContext, snapshot: Dict, player: number, rollModifier: number,
  filter: (unitId: string, unit: Dict) => boolean): BattleShockTarget | null {
  let best: BattleShockTarget | null = null;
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
