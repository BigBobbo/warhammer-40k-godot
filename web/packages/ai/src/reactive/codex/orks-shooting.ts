// Codex: Orks (11e) shooting stratagem group AI (OrkCodexShooting.gd:249-520):
// ai_kind / ai_score for the unit_selected_to_shoot window — AI4. Reached
// through OrkCodex11e.ai_kind / ai_score (group by csv_id, implemented check).

import { hasAnyKeyword, hasKeyword, isOnBattlefield, unit, unitDistanceInches, withinInches } from '@w40k/engine/codex';
import type { AiContext } from '../../context.ts';
import { NotPortedError } from '../../context.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../../gd.ts';
import type { CodexStratAi } from '../codex-ai.ts';

const WINDOW = 'unit_selected_to_shoot';
const VA_LETHAL = 'lethal_hits';
const VA_SUSTAINED = 'sustained_hits';
const VA_OVERCHARGE = 'overcharge';

/** OrkCodexShooting.IDS (= IMPLEMENTED, = AI_KIND "offensive"). */
const SHOOTING_IDS: readonly string[] = [
  'close-range-dakka-war-horde', 'vindictive-artillerists-madcap-meks', 'drive-by-bustin-wreckas', 'kustom-dakka-shoota-boyz',
  'glowin-dakka-shoota-boyz', 'never-enough-dakka-shoota-boyz', 'long-uncontrolled-bursts-flyboyz', 'dakkastorm-kult-of-speed',
];

const st = (c: AiContext): Dict => c.gameState.state as Dict;

function weapons(c: AiContext, unitId: string): Dict {
  return c.rules.getUnitWeapons(unitId, st(c));
}
function profile(c: AiContext, wid: string): Dict {
  return c.rules.getWeaponProfile(wid, st(c));
}

function longestRange(c: AiContext, unitId: string): number {
  let best = 0.0;
  const w = weapons(c, unitId);
  for (const mid of Object.keys(w)) for (const wid of w[mid] as unknown[]) best = Math.max(best, gdFloat(get(profile(c, String(wid)), 'range', 0)));
  return best;
}

/** _ranged_profile -> {attacks, hit_p} */
function rangedProfile(c: AiContext, unitId: string): { attacks: number; hit_p: number } {
  let attacks = 0.0;
  let hw = 0.0;
  const w = weapons(c, unitId);
  for (const mid of Object.keys(w)) {
    for (const wid of w[mid] as unknown[]) {
      const p = profile(c, String(wid));
      if (isEmpty(p) || String(get(p, 'type', 'Ranged')).toLowerCase() === 'melee') continue;
      const a = gdFloat(get(p, 'attacks', 1));
      const bs = Math.min(Math.max(gdInt(get(p, 'bs', 4)), 2), 6);
      attacks += a;
      hw += (a * (7.0 - bs)) / 6.0;
    }
  }
  return { attacks, hit_p: attacks > 0.0 ? hw / attacks : 0.0 };
}

/** _ai_targets(unit_id, ctx) */
function aiTargets(c: AiContext, unitId: string, ctx: Dict): string[] {
  const planned = get(ctx, 'planned_target_unit_ids', []) as unknown[];
  if (planned.length > 0) return planned.map(String);
  const out: string[] = [];
  const u = unit(st(c), unitId);
  const reach = longestRange(c, unitId);
  if (reach <= 0.0) return out;
  const units = get(st(c), 'units', {}) as Dict;
  for (const tid of Object.keys(units)) {
    const t = unit(st(c), tid);
    if (gdInt(get(t, 'owner', 0)) === gdInt(get(u, 'owner', 0)) || !isOnBattlefield(t)) continue;
    if (unitDistanceInches(u, t) <= reach) out.push(tid);
  }
  return out;
}

function bearersWithinHalfRange(c: AiContext, unitId: string, targets: readonly string[]): number {
  const u = unit(st(c), unitId);
  const w = weapons(c, unitId);
  let count = 0;
  for (const mid of Object.keys(w)) {
    let model: Dict = {};
    for (const m of get(u, 'models', []) as Dict[]) if (String(get(m, 'id', '')) === mid.split('@')[0]) model = m;
    if (isEmpty(model) || !truthy(get(model, 'alive', true))) continue;
    for (const wid of w[mid] as unknown[]) {
      const half = gdFloat(get(profile(c, String(wid)), 'range', 0)) / 2.0;
      if (half <= 0.0) continue;
      let near = false;
      for (const tid of targets) {
        for (const tm of get(unit(st(c), tid), 'models', []) as Dict[]) {
          if (!truthy(get(tm, 'alive', true))) continue;
          // Measurement.model_to_model_distance_inches (one model each).
          if (unitDistanceInches({ models: [model] }, { models: [tm] }) <= half) {
            near = true;
            break;
          }
        }
        if (near) break;
      }
      if (near) count += 1;
    }
  }
  return count;
}

function firingDeckAttacks(c: AiContext, unitId: string): number {
  const u = unit(st(c), unitId);
  let attacks = 0.0;
  const loans = get(get(u, 'flags', {}), 'firing_deck_weapons', []);
  if (Array.isArray(loans) && loans.length > 0) {
    for (const l of loans as Dict[]) attacks += gdFloat(get(profile(c, String(get(l, 'weapon_id', ''))), 'attacks', 1));
    return attacks;
  }
  const cap = gdInt(get(get(u, 'transport_data', {}), 'firing_deck', 0));
  if (cap <= 0) return 0.0;
  let slots = 0;
  for (const eid of get(get(u, 'transport_data', {}), 'embarked_units', []) as unknown[]) {
    const emb = unit(st(c), String(eid));
    if (isEmpty(emb) || truthy(get(get(emb, 'flags', {}), 'has_shot', false))) continue;
    const prof = rangedProfile(c, String(eid));
    let alive = (get(emb, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true))).length;
    if (alive <= 0 || prof.attacks <= 0.0) continue;
    const per = prof.attacks / alive;
    while (slots < cap && alive > 0) {
      attacks += per;
      slots += 1;
      alive -= 1;
    }
  }
  return attacks;
}

function vaScore(c: AiContext, unitId: string, variant: string, prof: { attacks: number }): number {
  const crits = prof.attacks / 6.0;
  let score = 0.0;
  if (variant === VA_SUSTAINED || variant === VA_OVERCHARGE) score += crits * 1.5;
  if (variant === VA_LETHAL || variant === VA_OVERCHARGE) score += crits * 1.2;
  if (variant === VA_OVERCHARGE) {
    const u = unit(st(c), unitId);
    let nw = 0;
    const w = weapons(c, unitId);
    for (const mid of Object.keys(w)) nw += (w[mid] as unknown[]).length;
    let wounds = 0;
    for (const m of get(u, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) wounds += gdInt(get(m, 'current_wounds', get(m, 'wounds', 1)));
    const mw = hasAnyKeyword(u, ['MONSTER', 'VEHICLE']) ? 3.0 : 1.0;
    score -= ((nw * (2.0 / 6.0) * mw) / Math.max(1.0, wounds)) * 6.0;
  }
  return score;
}

function vaBestVariant(c: AiContext, unitId: string): string {
  const prof = rangedProfile(c, unitId);
  let best = VA_SUSTAINED;
  let bestScore = -Infinity;
  for (const v of [VA_SUSTAINED, VA_LETHAL, VA_OVERCHARGE]) {
    const s = vaScore(c, unitId, v, prof);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return best;
}

/** OrkCodexShooting.ai_score */
function shootingAiScore(c: AiContext, strat: Dict, tid: string, windowId: string, ctx: Dict): number {
  if (windowId !== WINDOW) return 0.0;
  const targets = aiTargets(c, tid, ctx);
  if (targets.length === 0) return 0.0;
  const prof = rangedProfile(c, tid);
  if (prof.attacks <= 0.0) return 0.0;
  switch (String(get(strat, 'csv_id', ''))) {
    case 'close-range-dakka-war-horde': return bearersWithinHalfRange(c, tid, targets) * prof.hit_p * 1.2;
    case 'vindictive-artillerists-madcap-meks': return vaScore(c, tid, vaBestVariant(c, tid), prof);
    case 'drive-by-bustin-wreckas': {
      const planned = get(ctx, 'planned_bearer_ids', []) as unknown[];
      if (Object.hasOwn(ctx, 'planned_bearer_ids') && !planned.some((m) => String(m).includes('@fd'))) return 0.0;
      return (firingDeckAttacks(c, tid) / 6.0) * 1.5;
    }
    case 'kustom-dakka-shoota-boyz':
      for (const t of targets) if (!hasAnyKeyword(unit(st(c), t), ['MONSTER', 'VEHICLE'])) return ((prof.attacks * prof.hit_p) / 6.0) * 2.0;
      return 0.0;
    case 'glowin-dakka-shoota-boyz':
      for (const t of targets) if (withinInches(st(c), tid, t, 9.0)) return ((prof.attacks * prof.hit_p * 0.5) / 6.0) * 2.0;
      return 0.0;
    case 'never-enough-dakka-shoota-boyz':
    case 'dakkastorm-kult-of-speed':
      return (prof.attacks / 6.0) * 1.2;
    case 'long-uncontrolled-bursts-flyboyz':
      for (const t of targets) if (hasKeyword(unit(st(c), t), 'FLY')) return prof.attacks * (1.0 - prof.hit_p) * prof.hit_p * 1.2;
      return 0.0;
  }
  return 0.0;
}

/** OrkCodex11e.ai_kind / ai_score, for the groups ported here (shooting); other groups stop NotPorted. */
export const ORK_CODEX_AI: CodexStratAi = {
  aiKind: (_c, strat) => {
    const id = String(get(strat, 'csv_id', ''));
    if (SHOOTING_IDS.includes(id)) return 'offensive';
    throw new NotPortedError('U (codex / faction & unit abilities)', `OrkCodex11e group AI for ${id} (only the shooting group is ported, AI4)`);
  },
  aiScore: (c, strat, _player, tid, windowId, ctx) => {
    const id = String(get(strat, 'csv_id', ''));
    if (!SHOOTING_IDS.includes(id)) throw new NotPortedError('U (codex / faction & unit abilities)', `OrkCodex11e group AI for ${id} (only the shooting group is ported, AI4)`);
    if (get(strat, 'implemented', true) === false) return 0.0;
    return shootingAiScore(c, strat, tid, windowId, ctx);
  },
};
