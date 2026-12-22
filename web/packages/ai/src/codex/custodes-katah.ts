// The AI side of Codex: Adeptus Custodes (11e) Martial Ka'tah
// (40k/scripts/codex/custodes/CustodesKatah.gd): ai_pick (:695) and _ai_score
// (:720), which decide_window_stratagem asks first in every window (a ka'tah
// is free: it costs the unit's readied state). Unit / attachment / distance
// helpers come from the engine's codex common port (src/codex/common.ts,
// Custodes variants); engagement from the engine's targeting port.

import { gdFormat, str } from '@w40k/engine/compat';
import { attachedGroupIds, isAlive, isMonsterOrVehicle, isOnBattlefieldPlaced, unit, unitDistanceInches, unitName } from '@w40k/engine/codex';
import { checkUnitsInEngagementRange } from '@w40k/engine/targeting';
import type { AiContext } from '../context.ts';
import { gdInt, get, truthy, type Dict } from '../gd.ts';

export const KATAH_OFFER_PREFIX = 'cus11e_katah_';
export const KATAH_MASTER_VARIANT = 'master_of_katahs';
const KATAH_NAMES: ReadonlyMap<string, string> = new Map([
  ['conservai', 'CONSERVAI'], ['calistus', 'CALISTUS'], ['salvus', 'SALVUS'],
  ['dacatarai', 'DACATARAI'], ['kaptaris', 'KAPTARIS'], ['rendax', 'RENDAX'],
]);

/** CustodesKatah.is_katah_offer_id / is_katah_offer / katah_id_from_offer */
export function isKatahOfferId(sid: string): boolean {
  return sid.startsWith(KATAH_OFFER_PREFIX) && KATAH_NAMES.has(sid.slice(KATAH_OFFER_PREFIX.length));
}
export function isKatahOffer(offer: Dict): boolean {
  return str(get(offer, 'kind', '')) === 'katah' || isKatahOfferId(str(get(offer, 'stratagem_id', '')));
}
export function katahIdFromOffer(sid: string): string {
  return isKatahOfferId(sid) ? sid.slice(KATAH_OFFER_PREFIX.length) : '';
}
export function stripKatahOffers(offers: readonly Dict[]): Dict[] {
  return offers.filter((o) => o !== null && typeof o === 'object' && !Array.isArray(o) && !isKatahOffer(o));
}

/** CustodesCommon.engaged_enemy_ids: enemies in Engagement Range of any component of the unit's Attached group. */
function engagedEnemyIds(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  const units = get(state, 'units', {}) as Dict;
  const owner = gdInt(get(unit(state, unitId), 'owner', 0));
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = get(units, gid, {}) as Dict;
    if (Object.keys(gu).length === 0 || !isAlive(gu)) continue;
    for (const eid of Object.keys(units)) {
      const eu = units[eid] as Dict;
      if (gdInt(get(eu, 'owner', 0)) === owner || !isOnBattlefieldPlaced(eu) || out.includes(eid)) continue;
      if (checkUnitsInEngagementRange(gu, eu, state)) out.push(eid);
    }
  }
  return out;
}

/** CustodesCommon.nearest_enemy_inches(u) over the unit's group models (_group_union). */
export function nearestEnemyInchesOfGroup(state: Dict, head: string): number {
  const models: unknown[] = [];
  const owner = gdInt(get(unit(state, head), 'owner', 0));
  for (const gid of attachedGroupIds(state, head)) models.push(...(get(unit(state, gid), 'models', []) as unknown[]));
  const u: Dict = { owner, models };
  let best = Infinity;
  const units = get(state, 'units', {}) as Dict;
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if (gdInt(get(eu, 'owner', 0)) === owner || !isOnBattlefieldPlaced(eu)) continue;
    best = Math.min(best, unitDistanceInches(u, eu));
  }
  return best;
}

/** CustodesKatah._ai_score(player, katah_id, unit_id, window_id, ctx) */
export function katahAiScore(state: Dict, kid: string, uid: string, ctx: Dict): number {
  const u = unit(state, uid);
  const engaged = engagedEnemyIds(state, uid);
  let engagedMv = false;
  for (const eid of engaged) if (isMonsterOrVehicle(unit(state, eid))) engagedMv = true;
  const active = gdInt(get(get(state, 'meta', {}), 'active_player', 1));
  switch (kid) {
    case 'conservai': return 0.0;
    case 'calistus': return str(get(ctx, 'move_type', '')) === 'fall_back' ? 1.5 : 0.0;
    case 'salvus': return nearestEnemyInchesOfGroup(state, uid) > 18.0 ? 1.2 : 0.0;
    case 'rendax': return engagedMv ? 2.0 : 0.0;
    case 'dacatarai':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gdInt(get(u, 'owner', 0)) === active ? 1.5 : 1.0;
    case 'kaptaris':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gdInt(get(u, 'owner', 0)) !== active ? 1.5 : 1.0;
  }
  return 0.0;
}

/** CustodesKatah.ai_pick(player, window_id, offers, ctx) -> {use: false} or {use, stratagem_id, target_unit_id, context, reason}. */
export function katahAiPick(c: AiContext, _player: number, _windowId: string, offers: readonly Dict[], ctx: Dict): Dict {
  const state = c.gameState.state as unknown as Dict;
  let best: Dict = { use: false };
  let bestScore = 0.0;
  for (const offer of offers) {
    if (offer === null || typeof offer !== 'object' || Array.isArray(offer) || !isKatahOffer(offer)) continue;
    const kid = str(get(offer, 'katah_id', katahIdFromOffer(str(get(offer, 'stratagem_id', '')))));
    for (const t of get(offer, 'targets', []) as Dict[]) {
      const uid = str(get(t, 'unit_id', ''));
      const viaMaster = truthy(get(t, 'require_variant', false));
      const sc = katahAiScore(state, kid, uid, ctx);
      const need = viaMaster ? 1.5 : 1.0;
      if (sc < need || sc <= bestScore) continue;
      bestScore = sc;
      const cx: Dict = {};
      if (viaMaster) cx.variant_id = KATAH_MASTER_VARIANT;
      const sec = get(t, 'secondary', {});
      if (sec !== null && typeof sec === 'object' && !Array.isArray(sec) && (get(sec, 'options', []) as unknown[]).length > 0) {
        cx.secondary_id = str(get((get(sec, 'options', []) as Dict[])[0], 'id', ''));
      }
      best = {
        use: true, stratagem_id: str(get(offer, 'stratagem_id', '')), target_unit_id: uid, context: cx,
        reason: gdFormat('%s for %s (score %.1f%s)', [KATAH_NAMES.get(kid) ?? kid.toUpperCase(), unitName(state, uid), sc, viaMaster ? ", Master of Ka'tahs" : '']),
      };
    }
  }
  return best;
}

// ------------------------------------------------------------- CustodesAbilities (WP-C7)

export const CUSTODES_ABILITY_PREFIX = 'cus11e_ab_';

/** CustodesAbilities.ai_score(player, sid, target_unit_id, window_id, ctx) (CustodesAbilities.gd:1316). */
export function custodesAbilityAiScore(state: Dict, sid: string, targetUnitId: string): number {
  const slug = sid.slice(CUSTODES_ABILITY_PREFIX.length);
  switch (slug) {
    case 'sword_of_the_throne': case 'neutronium_cascade_mine': case 'infernus_firebombs': case 'sanctified_flames':
      return 3.0;
    case 'moment_shackle':
      if (gdInt(get(get(state, 'meta', {}), 'phase', 0)) === 10) return nearestEnemyInchesOfGroup(state, targetUnitId) <= 6.0 ? 2.5 : 0.0;
      return 0.0;
    case 'vengeful_surge':
      return 2.0;
    case 'purity_of_execution':
      return 0.0;
  }
  return 0.0;
}
