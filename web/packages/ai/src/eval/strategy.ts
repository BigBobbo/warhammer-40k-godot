// Round strategy (T7-43), army archetype (T7-41) and tempo (T7-24) modifiers
// (AIDecisionMaker.gd:17450-17705). decide() reads the round and archetype
// modifiers on every call (the archetype is cached in AiMemory.persist from
// the FIRST snapshot it sees, ai.md §3).

import { logf } from '../memory.ts';
import { gdFormat } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { getParam, getParamInt } from '../params.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { gdFloat, gdInt, get, type Dict } from '../gd.ts';
import { getAliveModels, parseAverageDamage } from './damage.ts';
import { getUnitsForPlayer } from '../util.ts';

export interface StrategyModifiers {
  aggression: number;
  objective_priority: number;
  survival: number;
  charge_threshold: number;
  label: string;
}

/** _get_round_strategy_modifiers(battle_round) */
export function getRoundStrategyModifiers(c: AiContext, battleRound: number): StrategyModifiers {
  const m = c.mem;
  if (battleRound <= 2) {
    return {
      aggression: getParam(m, 'STRATEGY_EARLY_AGGRESSION'),
      objective_priority: getParam(m, 'STRATEGY_EARLY_OBJECTIVE'),
      survival: getParam(m, 'STRATEGY_EARLY_SURVIVAL'),
      charge_threshold: getParam(m, 'STRATEGY_EARLY_CHARGE'),
      label: 'AGGRESSIVE',
    };
  }
  if (battleRound === 3) return { aggression: 1.0, objective_priority: 1.0, survival: 1.0, charge_threshold: 1.0, label: 'BALANCED' };
  return {
    aggression: getParam(m, 'STRATEGY_LATE_AGGRESSION'),
    objective_priority: getParam(m, 'STRATEGY_LATE_OBJECTIVE'),
    survival: getParam(m, 'STRATEGY_LATE_SURVIVAL'),
    charge_threshold: getParam(m, 'STRATEGY_LATE_CHARGE'),
    label: 'OBJECTIVE/SURVIVAL',
  };
}

/** enum ArmyArchetype */
export const ArmyArchetype = { MELEE: 0, SHOOTING: 1, ELITE: 2, BALANCED: 3 } as const;

const K = (name: keyof typeof AI_CONSTS): number => AI_CONSTS[name].value as number;

/** _make_archetype_result */
export function makeArchetypeResult(archetype: number): Dict {
  switch (archetype) {
    case ArmyArchetype.MELEE:
      return { archetype, label: 'MELEE', modifiers: { aggression: K('ARCHETYPE_MELEE_AGGRESSION'), objective_priority: K('ARCHETYPE_MELEE_OBJECTIVE'), survival: K('ARCHETYPE_MELEE_SURVIVAL'), charge_threshold: K('ARCHETYPE_MELEE_CHARGE') } };
    case ArmyArchetype.SHOOTING:
      return { archetype, label: 'SHOOTING', modifiers: { aggression: K('ARCHETYPE_SHOOTING_AGGRESSION'), objective_priority: K('ARCHETYPE_SHOOTING_OBJECTIVE'), survival: K('ARCHETYPE_SHOOTING_SURVIVAL'), charge_threshold: K('ARCHETYPE_SHOOTING_CHARGE') } };
    case ArmyArchetype.ELITE:
      return { archetype, label: 'ELITE', modifiers: { aggression: K('ARCHETYPE_ELITE_AGGRESSION'), objective_priority: K('ARCHETYPE_ELITE_OBJECTIVE'), survival: K('ARCHETYPE_ELITE_SURVIVAL'), charge_threshold: K('ARCHETYPE_ELITE_CHARGE') } };
    default:
      return { archetype: ArmyArchetype.BALANCED, label: 'BALANCED', modifiers: { aggression: 1.0, objective_priority: 1.0, survival: 1.0, charge_threshold: 1.0 } };
  }
}

/** _detect_army_archetype */
export function detectArmyArchetype(c: AiContext, snapshot: Dict, player: number): Dict {
  const friendly = getUnitsForPlayer(snapshot, player);
  if (Object.keys(friendly).length === 0) return makeArchetypeResult(ArmyArchetype.BALANCED);
  let melee = 0.0, ranged = 0.0, models = 0, wounds = 0, points = 0.0, unitCount = 0, meleeOnly = 0, rangedOnly = 0;
  for (const id of Object.keys(friendly)) {
    const unit = friendly[id];
    const meta = get(unit, 'meta', {});
    const stats = get(meta, 'stats', {});
    const n = getAliveModels(unit).length;
    if (n === 0) continue;
    unitCount += 1;
    models += n;
    wounds += gdInt(get(stats, 'wounds', 1)) * n;
    points += gdFloat(get(meta, 'points', 0));
    let hasMelee = false, hasRanged = false, uMelee = 0.0, uRanged = 0.0;
    for (const w of get(meta, 'weapons', []) as Dict[]) {
      const t = String(get(w, 'type', '')).toLowerCase();
      const attacks = parseAverageDamage(String(get(w, 'attacks', '1')));
      const avg = parseAverageDamage(get(w, 'damage', '1') as string);
      const out = attacks * avg * n;
      if (t === 'melee') { hasMelee = true; uMelee += out; } else if (t === 'ranged') { hasRanged = true; uRanged += out; }
    }
    melee += uMelee;
    ranged += uRanged;
    if (hasMelee && !hasRanged) meleeOnly += 1;
    else if (hasRanged && !hasMelee) rangedOnly += 1;
  }
  if (unitCount === 0 || models === 0) return makeArchetypeResult(ArmyArchetype.BALANCED);
  const total = melee + ranged;
  const meleeRatio = melee / Math.max(total, 1.0);
  const rangedRatio = ranged / Math.max(total, 1.0);
  const avgWounds = wounds / models;
  const avgPoints = points / models;
  c.log(gdFormat('AIDecisionMaker: [T7-41] Army analysis for player %d: %d units, %d models', [player, unitCount, models]));
  c.log(gdFormat('AIDecisionMaker: [T7-41]   Melee output: %.1f (%.0f%%), Ranged output: %.1f (%.0f%%)', [melee, meleeRatio * 100, ranged, rangedRatio * 100]));
  c.log(gdFormat('AIDecisionMaker: [T7-41]   Melee-only units: %d, Ranged-only units: %d', [meleeOnly, rangedOnly]));
  c.log(gdFormat('AIDecisionMaker: [T7-41]   Avg wounds/model: %.1f, Avg points/model: %.1f', [avgWounds, avgPoints]));
  if (avgWounds >= K('ARCHETYPE_ELITE_AVG_WOUNDS') && avgPoints >= K('ARCHETYPE_ELITE_AVG_POINTS')) {
    c.log(gdFormat('AIDecisionMaker: [T7-41] Detected ELITE archetype (avg W=%.1f, avg pts=%.1f)', [avgWounds, avgPoints]));
    return makeArchetypeResult(ArmyArchetype.ELITE);
  }
  if (meleeRatio >= K('ARCHETYPE_MELEE_THRESHOLD')) {
    c.log(gdFormat('AIDecisionMaker: [T7-41] Detected MELEE archetype (melee=%.0f%%)', [meleeRatio * 100]));
    return makeArchetypeResult(ArmyArchetype.MELEE);
  }
  if (rangedRatio >= K('ARCHETYPE_SHOOTING_THRESHOLD')) {
    c.log(gdFormat('AIDecisionMaker: [T7-41] Detected SHOOTING archetype (ranged=%.0f%%)', [rangedRatio * 100]));
    return makeArchetypeResult(ArmyArchetype.SHOOTING);
  }
  c.log('AIDecisionMaker: [T7-41] Detected BALANCED archetype');
  return makeArchetypeResult(ArmyArchetype.BALANCED);
}

/** _get_army_archetype: detected on first call per game, cached in persist (not cleared by a load). */
export function getArmyArchetype(c: AiContext, snapshot: Dict, player: number): Dict {
  const p = c.mem.persist;
  if (!p.armyArchetypeDetected || !p.armyArchetypeCache.has(player)) {
    p.armyArchetypeCache.set(player, detectArmyArchetype(c, snapshot, player));
    p.armyArchetypeDetected = true;
  }
  return p.armyArchetypeCache.get(player) as Dict;
}

/** _get_army_strategy_modifiers */
export function getArmyStrategyModifiers(c: AiContext, snapshot: Dict, player: number): StrategyModifiers {
  const a = getArmyArchetype(c, snapshot, player);
  const mods = get(a, 'modifiers', {});
  return {
    aggression: get(mods, 'aggression', 1.0),
    objective_priority: get(mods, 'objective_priority', 1.0),
    survival: get(mods, 'survival', 1.0),
    charge_threshold: get(mods, 'charge_threshold', 1.0),
    label: get(a, 'label', 'BALANCED'),
  };
}

/** _apply_army_archetype_to_strategy */
export function applyArmyArchetypeToStrategy(r: StrategyModifiers, a: StrategyModifiers): StrategyModifiers {
  return {
    aggression: r.aggression * a.aggression,
    objective_priority: r.objective_priority * a.objective_priority,
    survival: r.survival * a.survival,
    charge_threshold: r.charge_threshold * a.charge_threshold,
    label: `${r.label}+${a.label}`,
  };
}

/** _calculate_tempo_modifier: > 1 when behind on VP (more aggressive), < 1 when ahead. */
export function calculateTempoModifier(c: AiContext, snapshot: Dict, player: number): number {
  const m = c.mem;
  const players = get(snapshot, 'players', {});
  const myVp = gdInt(get(get(players, String(player), {}), 'vp', 0));
  const oppVp = gdInt(get(get(players, player === 1 ? '2' : '1', {}), 'vp', 0));
  const diff = myVp - oppVp;
  const round = get(get(snapshot, 'meta', {}), 'battle_round', 1) as number;
  let mod = 1.0;
  if (diff < 0) {
    mod += Math.min(Math.abs(diff) * getParam(m, 'TEMPO_VP_DIFF_WEIGHT'), getParam(m, 'TEMPO_BEHIND_AGGRESSION_BOOST') - 1.0);
  } else if (diff > 0) {
    mod -= Math.min(diff * getParam(m, 'TEMPO_VP_DIFF_WEIGHT') * 0.5, 1.0 - getParam(m, 'TEMPO_AHEAD_CONSERVATION'));
  }
  if (round >= getParamInt(m, 'TEMPO_DESPERATION_ROUND') && diff < 0) {
    const roundsLeft = getParamInt(m, 'TEMPO_MAX_ROUNDS') - round + 1;
    const urgency = 1.0 + Math.abs(diff) * getParam(m, 'TEMPO_VP_DIFF_WEIGHT') * (3.0 / Math.max(roundsLeft, 1.0));
    mod = Math.max(mod, Math.min(urgency, getParam(m, 'TEMPO_DESPERATION_MULTIPLIER')));
  }
  logf(c.log, () => gdFormat('AIDecisionMaker: [TEMPO] VP: %d vs %d (diff=%+d), round=%d, modifier=%.2f', [myVp, oppVp, diff, round, mod]));
  return mod;
}
