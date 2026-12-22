// AIDecisionMaker._codex_for_strat (:26020) and the codex handlers' AI hooks
// (ai_kind / ai_score) decide_window_stratagem and the proactive faction pass
// call. Ownership (`handles`, group, implemented, ai_kind) comes from the
// engine's codex dispatchers (src/codex/stratagem-dispatchers.ts, Godot's order:
// Orks, Custodes, Space Wolves, Space Marines). ai_score is AI code living in
// each Godot group script; ported here per group:
//   OrkCodexShooting (scripts/stratagems/ork_codex/OrkCodexShooting.gd:276-511)
// Any other group stops with a NotPortedError naming it.

import { str } from '@w40k/engine/compat';
import { codexDispatcherFor, codexDispatchers, isOnBattlefield, unit, unitDistanceInchesById, hasKeyword, hasAnyKeyword, type CodexDispatcher } from '@w40k/engine/codex';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { NotPortedError, type AiContext, type CodexStratHandler } from '../context.ts';
import { gdFloat, gdInt, get, truthy, type Dict } from '../gd.ts';

/** The engine dispatcher owning `strat` (Godot's _codex_for_strat order), or null for a core / generic faction row. */
export function codexDispatcherOf(c: AiContext, strat: Dict): CodexDispatcher | null {
  const core = get(get(c.engine.data, 'stratagems', {}), 'core', undefined);
  return codexDispatcherFor(strat, codexDispatchers(core as never));
}

/** _codex_for_strat(strat) as a CodexStratHandler (ai_kind from the engine, ai_score from the ported group scorers). */
export function codexHandlerFor(c: AiContext, strat: Dict): CodexStratHandler | null {
  const d = codexDispatcherOf(c, strat);
  if (d === null) return null;
  return {
    aiKind: (s) => d.aiKind(s),
    aiScore: (s, player, tid, windowId, ctx) => {
      const g = d.groupFor(s);
      if (g === null || !d.isImplemented(s)) return 0.0;
      if (g.name === 'OrkCodexShooting') return orkShootingAiScore(c, s, player, tid, windowId, ctx);
      throw new NotPortedError('U (codex / faction & unit abilities)', `${g.name}.ai_score (${str(get(s, 'csv_id', ''))}) — codex AI scorer not ported`);
    },
  };
}

// ------------------------------------------------------------- OrkCodexShooting

const ORK_SHOOT_WINDOW = 'unit_selected_to_shoot';
const VA_LETHAL = 'lethal_hits';
const VA_SUSTAINED = 'sustained_hits';
const VA_OVERCHARGE = 'overcharge';

function state(c: AiContext): Dict {
  return c.gameState.state as unknown as Dict;
}
function weaponsOf(c: AiContext, unitId: string): { [mid: string]: string[] } {
  return c.rules.getUnitWeapons(unitId, state(c));
}
function profileOf(c: AiContext, wid: string): Dict {
  return c.rules.getWeaponProfile(wid, state(c));
}

/** _longest_range */
function longestRange(c: AiContext, unitId: string): number {
  let best = 0.0;
  const w = weaponsOf(c, unitId);
  for (const mid of Object.keys(w)) for (const wid of w[mid]) best = Math.max(best, gdFloat(get(profileOf(c, str(wid)), 'range', 0)));
  return best;
}

/** _ai_targets: planned targets, else enemies on the battlefield within the longest range. */
function aiTargets(c: AiContext, unitId: string, ctx: Dict): string[] {
  const planned = get(ctx, 'planned_target_unit_ids', []) as unknown[];
  if (planned.length > 0) return planned.map(str);
  const out: string[] = [];
  const st = state(c);
  const u = unit(st, unitId);
  const reach = longestRange(c, unitId);
  if (reach <= 0.0) return out;
  for (const tid of Object.keys(get(st, 'units', {}) as Dict)) {
    const t = unit(st, tid);
    if (gdInt(get(t, 'owner', 0)) === gdInt(get(u, 'owner', 0)) || !isOnBattlefield(t)) continue;
    if (unitDistanceInchesById(st, unitId, tid) <= reach) out.push(tid);
  }
  return out;
}

/** _ranged_profile: total attacks and the attack-weighted hit chance. */
function rangedProfile(c: AiContext, unitId: string): { attacks: number; hit_p: number } {
  let attacks = 0.0, weighted = 0.0;
  const w = weaponsOf(c, unitId);
  for (const mid of Object.keys(w)) {
    for (const wid of w[mid]) {
      const p = profileOf(c, str(wid));
      if (Object.keys(p).length === 0 || str(get(p, 'type', 'Ranged')).toLowerCase() === 'melee') continue;
      const a = gdFloat(get(p, 'attacks', 1));
      const bs = Math.min(Math.max(gdInt(get(p, 'bs', 4)), 2), 6);
      attacks += a;
      weighted += (a * (7.0 - bs)) / 6.0;
    }
  }
  return { attacks, hit_p: attacks > 0.0 ? weighted / attacks : 0.0 };
}

/** _bearers_within_half_range */
function bearersWithinHalfRange(c: AiContext, unitId: string, targets: readonly string[]): number {
  const st = state(c);
  const u = unit(st, unitId);
  const w = weaponsOf(c, unitId);
  let count = 0;
  for (const mid of Object.keys(w)) {
    let model: Dict = {};
    for (const m of get(u, 'models', []) as Dict[]) if (str(get(m, 'id', '')) === mid.split('@')[0]) model = m;
    if (Object.keys(model).length === 0 || !truthy(get(model, 'alive', true))) continue;
    for (const wid of w[mid]) {
      const half = gdFloat(get(profileOf(c, str(wid)), 'range', 0)) / 2.0;
      if (half <= 0.0) continue;
      let near = false;
      for (const tid of targets) {
        for (const tm of get(unit(st, tid), 'models', []) as Dict[]) {
          if (!truthy(get(tm, 'alive', true))) continue;
          if (modelDistancePxState(model, tm) / 40.0 <= half) {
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

/** _firing_deck_attacks */
function firingDeckAttacks(c: AiContext, unitId: string): number {
  const st = state(c);
  const u = unit(st, unitId);
  let attacks = 0.0;
  const loans = get(get(u, 'flags', {}), 'firing_deck_weapons', []);
  if (Array.isArray(loans) && loans.length > 0) {
    for (const loan of loans) attacks += gdFloat(get(profileOf(c, str(get(loan, 'weapon_id', ''))), 'attacks', 1));
    return attacks;
  }
  const td = get(u, 'transport_data', {});
  const capacity = gdInt(get(td, 'firing_deck', 0));
  if (capacity <= 0) return 0.0;
  let slots = 0;
  for (const embId of get(td, 'embarked_units', []) as unknown[]) {
    const emb = unit(st, str(embId));
    if (Object.keys(emb).length === 0 || truthy(get(get(emb, 'flags', {}), 'has_shot', false))) continue;
    const prof = rangedProfile(c, str(embId));
    let alive = 0;
    for (const m of get(emb, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) alive += 1;
    if (alive <= 0 || prof.attacks <= 0.0) continue;
    const perModel = prof.attacks / alive;
    while (slots < capacity && alive > 0) {
      attacks += perModel;
      slots += 1;
      alive -= 1;
    }
  }
  return attacks;
}

/** _va_score (VINDICTIVE ARTILLERISTS) */
function vaScore(c: AiContext, unitId: string, variant: string, prof: { attacks: number }): number {
  const crits = prof.attacks / 6.0;
  let score = 0.0;
  if (variant === VA_SUSTAINED || variant === VA_OVERCHARGE) score += crits * 1.5;
  if (variant === VA_LETHAL || variant === VA_OVERCHARGE) score += crits * 1.2;
  if (variant === VA_OVERCHARGE) {
    const u = unit(state(c), unitId);
    let weapons = 0;
    const w = weaponsOf(c, unitId);
    for (const mid of Object.keys(w)) weapons += w[mid].length;
    let wounds = 0;
    for (const m of get(u, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) wounds += gdInt(get(m, 'current_wounds', get(m, 'wounds', 1)));
    const mw = hasAnyKeyword(u, ['MONSTER', 'VEHICLE']) ? 3.0 : 1.0;
    score -= ((weapons * (2.0 / 6.0) * mw) / Math.max(1.0, wounds)) * 6.0;
  }
  return score;
}

/** _va_best_variant */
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

/** OrkCodexShooting.ai_score(strat, player, target_unit_id, window_id, ctx) */
export function orkShootingAiScore(c: AiContext, strat: Dict, _player: number, unitId: string, windowId: string, ctx: Dict): number {
  if (windowId !== ORK_SHOOT_WINDOW) return 0.0;
  const targets = aiTargets(c, unitId, ctx);
  if (targets.length === 0) return 0.0;
  const prof = rangedProfile(c, unitId);
  if (prof.attacks <= 0.0) return 0.0;
  const st = state(c);
  switch (str(get(strat, 'csv_id', ''))) {
    case 'close-range-dakka-war-horde':
      return bearersWithinHalfRange(c, unitId, targets) * prof.hit_p * 1.2;
    case 'vindictive-artillerists-madcap-meks':
      return vaScore(c, unitId, vaBestVariant(c, unitId), prof);
    case 'drive-by-bustin-wreckas': {
      const planned = get(ctx, 'planned_bearer_ids', []) as unknown[];
      if (Object.hasOwn(ctx, 'planned_bearer_ids') && !planned.some((m) => str(m).includes('@fd'))) return 0.0;
      return (firingDeckAttacks(c, unitId) / 6.0) * 1.5;
    }
    case 'kustom-dakka-shoota-boyz':
      for (const tid of targets) if (!hasAnyKeyword(unit(st, tid), ['MONSTER', 'VEHICLE'])) return ((prof.attacks * prof.hit_p) / 6.0) * 2.0;
      return 0.0;
    case 'glowin-dakka-shoota-boyz':
      for (const tid of targets) if (unitDistanceInchesById(st, unitId, tid) <= 9.0 + 0.001) return ((prof.attacks * prof.hit_p * 0.5) / 6.0) * 2.0;
      return 0.0;
    case 'never-enough-dakka-shoota-boyz':
    case 'dakkastorm-kult-of-speed':
      return (prof.attacks / 6.0) * 1.2;
    case 'long-uncontrolled-bursts-flyboyz':
      for (const tid of targets) if (hasKeyword(unit(st, tid), 'FLY')) return prof.attacks * (1.0 - prof.hit_p) * prof.hit_p * 1.2;
      return 0.0;
  }
  return 0.0;
}
