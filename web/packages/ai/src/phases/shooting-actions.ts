// Shooting-phase alternatives to shooting (AIDecisionMaker.gd:23843-24069):
// secondary mission actions (Establish Locus, Cleanse, Deploy Teleport Homer),
// Scorched Earth burns, The Ritual and Terraform, each weighed against the
// unit's rough shooting value (_estimate_unit_shooting_value).

import { gdFormat, str, toFloat, toInt } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, truthy, type Dict } from '../gd.ts';
import { dn } from '../util.ts';
import { getAliveModels, parseAverageDamage } from '../eval/damage.ts';
import { rangedStrengthBs } from '../eval/threat.ts';

/** Is AI1-3 fixed for this AI (its engine context's switch)? */
export function ai13Fixed(c: AiContext): boolean {
  // GODOT DEFECT AI1-3: the switch of _estimate_unit_shooting_value.
  return c.engine !== undefined && !godotDefect(c.engine, 'AI1-3');
}

/**
 * _estimate_unit_shooting_value(snapshot, unit_id, player): expected unsaved wounds vs a generic T5 Sv3+ target (no model count; `player` unused in Godot too).
 * `fixed` (AI1-3 fixed): the weapon's real BS (`ballistic_skill`, eval/threat.ts rangedStrengthBs), times the unit's alive
 * models, and the attacks dice read case-insensitively ("d6", "D3+1": eval/damage.ts parseAverageDamage).
 */
// GODOT DEFECT AI1-3 (copied; fix plan .llm/defect-fix-plan.md): BS 4 for everyone, model count ignored, dice case-sensitive.
export function estimateUnitShootingValue(snapshot: Dict, unitId: string, fixed = false): number {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (Object.keys(unit).length === 0) return 0.0;
  if (fixed) return fixedShootingValue(unit);
  let total = 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const a = str(get(w, 'attacks', '1'));
    let attacks = 0.0;
    if (a.includes('D')) {
      if (a.startsWith('D')) {
        const die = toInt(a.slice(1));
        attacks = (die + 1.0) / 2.0;
      } else {
        const parts = a.split('D');
        const count = parts[0] !== '' ? toInt(parts[0]) : 1;
        const die = parts.length > 1 ? toInt(parts[1]) : 6;
        attacks = (count * (die + 1.0)) / 2.0;
      }
    } else attacks = toFloat(a);
    const bs = gdInt(get(w, 'bs', get(w, 'skill', 4)));
    const hit = (7.0 - bs) / 6.0;
    const s = gdInt(get(w, 'strength', get(w, 's', 4)));
    const wound = s >= 10 ? 5.0 / 6.0 : s >= 5 ? 4.0 / 6.0 : s >= 3 ? 3.0 / 6.0 : 1.0 / 6.0;
    const ap = Math.abs(gdInt(get(w, 'ap', 0)));
    const fail = Math.min(1.0, (3.0 + ap) / 6.0);
    total += attacks * hit * wound * fail;
  }
  return total;
}

/** AI1-3 fixed: estimateUnitShootingValue with the real BS, every alive model's shots and case-insensitive dice. */
function fixedShootingValue(unit: Dict): number {
  const models = getAliveModels(unit).length;
  let total = 0.0;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const attacks = parseAverageDamage(str(get(w, 'attacks', '1')));
    const bs = rangedStrengthBs(w, true);
    const hit = Math.max(0.0, (7.0 - bs) / 6.0);
    const s = gdInt(get(w, 'strength', get(w, 's', 4)));
    const wound = s >= 10 ? 5.0 / 6.0 : s >= 5 ? 4.0 / 6.0 : s >= 3 ? 3.0 / 6.0 : 1.0 / 6.0;
    const ap = Math.abs(gdInt(get(w, 'ap', 0)));
    const fail = Math.min(1.0, (3.0 + ap) / 6.0);
    total += attacks * hit * wound * fail * models;
  }
  return total;
}

type Eval = (c: AiContext, snapshot: Dict, at: Map<string, Dict[]>, player: number) => Dict;

/** _evaluate_secondary_actions: best PERFORM_SECONDARY_ACTION by vp * 1.5 - shooting value (> 0). */
export const evaluateSecondaryActions: Eval = (c, snapshot, at) => {
  const actions = at.get('PERFORM_SECONDARY_ACTION') ?? [];
  let best: Dict = {};
  let bestScore = 0.0;
  for (const a of actions) {
    const uid = str(get(a, 'actor_unit_id', ''));
    const payload = get(a, 'payload', {});
    const vp = get(payload, 'vp_value', 0);
    const name = str(get(payload, 'action_name', ''));
    if (uid === '' || gdFloat(vp) <= 0) continue;
    const sv = estimateUnitShootingValue(snapshot, uid, ai13Fixed(c)); // GODOT DEFECT AI1-3: fixed, the real shooting value
    const score = gdFloat(vp) * 1.5 - sv;
    c.log(gdFormat('AIDecisionMaker: [SecondaryAction] %s — %s: VP=%d, shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), name, vp, sv, score]));
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore > 0 ? structuredClone(best) : {};
};

/**
 * GODOT DEFECT MISSION-CARDS fixed (new games): the mission cards' own actions (START_ACTION, offered per target by the
 * engine). Weighed like a secondary action; one that would not complete as things stand is not worth the shots.
 */
export const evaluateMissionActions: Eval = (c, snapshot, at) => {
  let best: Dict = {};
  let bestScore = 0.0;
  for (const a of at.get('START_ACTION') ?? []) {
    const uid = str(get(a, 'actor_unit_id', ''));
    const payload = get(a, 'payload', {}) as Dict;
    // a marker that stays goes on paying: half of it, for the turns the opponent may spoil
    const vp = gdFloat(get(payload, 'vp_value', 0)) + gdFloat(get(payload, 'vp_later', 0)) * 0.5 * Math.max(0, 5 - Number(get(get(snapshot, 'meta', {}), 'battle_round', 5)));
    if (uid === '' || vp <= 0 || !truthy(get(payload, 'on_track', false))) continue;
    const sv = estimateUnitShootingValue(snapshot, uid, ai13Fixed(c));
    const score = vp * 1.5 - sv;
    c.log(gdFormat('AIDecisionMaker: [MissionAction] %s — %s: VP=%d, shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), str(get(payload, 'action_name', '')), vp, sv, score]));
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore > 0 ? structuredClone(best) : {};
};

/** _evaluate_burn_objective_actions: burn_vp * 2 - shooting value (> 0). */
export const evaluateBurnObjectiveActions: Eval = (c, snapshot, at) => {
  let best: Dict = {};
  let bestScore = -999.0;
  for (const a of at.get('BURN_OBJECTIVE') ?? []) {
    const uid = str(get(a, 'actor_unit_id', ''));
    const vp = get(a, 'burn_vp', 0);
    const obj = str(get(a, 'objective_id', ''));
    if (uid === '' || gdFloat(vp) <= 0) continue;
    const sv = estimateUnitShootingValue(snapshot, uid, ai13Fixed(c)); // GODOT DEFECT AI1-3: fixed, the real shooting value
    const score = gdFloat(vp) * 2.0 - sv;
    c.log(gdFormat('AIDecisionMaker: [BurnObjective] %s — %s: burn_vp=%d, shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), obj, vp, sv, score]));
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore > 0 ? structuredClone(best) : {};
};

/** _evaluate_ritual_actions: 10 - shooting value (> 0). */
export const evaluateRitualActions: Eval = (c, snapshot, at) => {
  let best: Dict = {};
  let bestScore = -999.0;
  for (const a of at.get('PERFORM_RITUAL_ACTION') ?? []) {
    const uid = str(get(a, 'actor_unit_id', ''));
    const obj = str(get(a, 'objective_id', ''));
    if (uid === '') continue;
    const sv = estimateUnitShootingValue(snapshot, uid, ai13Fixed(c)); // GODOT DEFECT AI1-3: fixed, the real shooting value
    const score = 10.0 - sv;
    c.log(gdFormat('AIDecisionMaker: [RitualAction] %s — %s: estimated_value=10.0, shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), obj, sv, score]));
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore > 0 ? structuredClone(best) : {};
};

/** _evaluate_terraform_actions: 4 (8 for a flip) - shooting value (> 0). */
export const evaluateTerraformActions: Eval = (c, snapshot, at) => {
  let best: Dict = {};
  let bestScore = -999.0;
  for (const a of at.get('PERFORM_TERRAFORM_ACTION') ?? []) {
    const uid = str(get(a, 'actor_unit_id', ''));
    const obj = str(get(a, 'objective_id', ''));
    const flip = truthy(get(a, 'is_flip', false));
    if (uid === '') continue;
    const sv = estimateUnitShootingValue(snapshot, uid, ai13Fixed(c)); // GODOT DEFECT AI1-3: fixed, the real shooting value
    const value = flip ? 8.0 : 4.0;
    const score = value - sv;
    c.log(gdFormat('AIDecisionMaker: [TerraformAction] %s — %s: value=%.1f (flip=%s), shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), obj, value, flip ? 'true' : 'false', sv, score]));
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore > 0 ? structuredClone(best) : {};
};
