// Hazard rolls, leadership rolls and battle-shock tests (11e 06.03, 01.06-01.07,
// 08.03; checklist 2.7): AttackSequence.gd:143-228. Every die is drawn from the
// injected RNGService (GodotRng.rollD6), in Godot's order.

import { truthy } from '../core/queries.ts';

type Dict = { [key: string]: any };

const has = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d as Dict, k);
const get = (d: unknown, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);

export interface D6Rng {
  rollD6(count: number): number[];
}

export interface HazardResult {
  rolls: number[];
  failures: number;
  mortal_wounds: number;
  /** 3 when every alive model is a MONSTER/VEHICLE, else 1 */
  per_model_mw: number;
}

/**
 * AttackSequence.hazard_rolls(unit, count, rng, roll_modifier): `count`
 * simultaneous D6; each fails on (roll + modifier) <= 2 and inflicts 1 mortal
 * wound, or 3 when every alive model is a MONSTER/VEHICLE (unit keyword or the
 * model's own `keywords`). count <= 0 draws nothing.
 */
export function hazardRolls(unit: Dict, count: number, rng: D6Rng, rollModifier = 0): HazardResult {
  const out: HazardResult = { rolls: [], failures: 0, mortal_wounds: 0, per_model_mw: 1 };
  if (count <= 0) return out;
  let allMv = true;
  let anyAlive = false;
  const unitKw = (get(get(unit, 'meta', {}), 'keywords', []) ?? []) as unknown[];
  const unitIsMv = unitKw.includes('MONSTER') || unitKw.includes('VEHICLE');
  for (const model of (get(unit, 'models', []) ?? []) as Dict[]) {
    if (!truthy(get(model, 'alive', true))) continue;
    anyAlive = true;
    const kw = (get(model, 'keywords', []) ?? []) as unknown[];
    const modelIsMv = unitIsMv || kw.includes('MONSTER') || kw.includes('VEHICLE');
    if (!modelIsMv) {
      allMv = false;
      break;
    }
  }
  if (anyAlive && allMv) out.per_model_mw = 3;
  out.rolls = rng.rollD6(count);
  for (const roll of out.rolls) if (roll + rollModifier <= 2) out.failures += 1;
  out.mortal_wounds = out.failures * out.per_model_mw;
  return out;
}

export interface LeadershipRoll {
  dice: number[];
  total: number;
  threshold: number;
  success: boolean;
}

/** AttackSequence.leadership_roll(unit, rng): 2D6 >= Ld (`meta.stats.leadership`, default 7). */
export function leadershipRoll(unit: Dict, rng: D6Rng): LeadershipRoll {
  let threshold = 7;
  const st = get(get(unit, 'meta', {}), 'stats', {});
  if (has(st, 'leadership')) threshold = Math.trunc(Number(st.leadership));
  const dice = rng.rollD6(2);
  const total = dice[0] + dice[1];
  return { dice, total, threshold, success: total >= threshold };
}

/** AttackSequence.battleshock_test_required (11e 08.03): battle-shocked, below half or at half strength. */
export function battleshockTestRequired(isBattleShocked: boolean, belowHalf: boolean, atHalf: boolean): boolean {
  return isBattleShocked || belowHalf || atHalf;
}

/** AttackSequence.battleshock_outcome: pass -> not shocked (11e recovery), fail -> shocked. */
export function battleshockOutcome(rollSuccess: boolean): boolean {
  return !rollSuccess;
}
