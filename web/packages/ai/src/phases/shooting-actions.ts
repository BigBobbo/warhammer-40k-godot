// Shooting-phase alternatives to shooting (AIDecisionMaker.gd:23843-24069):
// secondary mission actions (Establish Locus, Cleanse, Deploy Teleport Homer),
// Scorched Earth burns, The Ritual and Terraform, each weighed against the
// unit's rough shooting value (_estimate_unit_shooting_value).

import { gdFormat, str, toFloat, toInt } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, truthy, type Dict } from '../gd.ts';
import { dn } from '../util.ts';

/** _estimate_unit_shooting_value(snapshot, unit_id, player): expected unsaved wounds vs a generic T5 Sv3+ target (no model count; `player` unused in Godot too). */
// GODOT DEFECT AI1-3 (copied; fix plan .llm/defect-fix-plan.md): BS 4 for everyone, model count ignored, dice case-sensitive.
export function estimateUnitShootingValue(snapshot: Dict, unitId: string): number {
  const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
  if (Object.keys(unit).length === 0) return 0.0;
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
    const sv = estimateUnitShootingValue(snapshot, uid);
    const score = gdFloat(vp) * 1.5 - sv;
    c.log(gdFormat('AIDecisionMaker: [SecondaryAction] %s — %s: VP=%d, shooting_value=%.1f, score=%.1f', [dn(get(get(snapshot, 'units', {}), uid, {}), uid), name, vp, sv, score]));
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
    const sv = estimateUnitShootingValue(snapshot, uid);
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
    const sv = estimateUnitShootingValue(snapshot, uid);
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
    const sv = estimateUnitShootingValue(snapshot, uid);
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
