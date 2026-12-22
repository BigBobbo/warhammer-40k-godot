// AIPlayer._on_secondary_requires_interaction (AIPlayer.gd:3434-3560),
// _pick_tempting_target_objective (:3562), _nearest_unit_distance_px (:3590),
// _pick_beacon_unit (:3609) — AI4. When a drawn secondary needs a choice the
// AI answers it synchronously, inside the draw (Godot: a signal handler that
// calls SecondaryMissionManager.resolve_* before the next card is drawn).
// Returned as data; the engine (Y1 secondary deck) applies it through
// resolveMarkedForDeath / resolveTemptingTarget / resolveBeaconUnit.

import { dist, vec, type V } from '@w40k/engine/compat';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { beaconEligibleUnits } from '@w40k/engine/missions/secondary';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, truthy, type Dict } from '../gd.ts';
import { getDeploymentZonePolygonPixels } from '../util.ts';

export type SecondaryInteractionAnswer =
  | { kind: 'marked_for_death'; alpha_targets: string[]; gamma_target: string }
  | { kind: 'tempting_target'; objective_id: string }
  | { kind: 'beacon'; unit_id: string }
  /** No answer (a human responder, or nothing eligible): Godot leaves the card pending. */
  | { kind: 'none'; reason: string };

function posOf(p: unknown): V | null {
  if (p === null || p === undefined) return null;
  return vec(gdFloat(get(p, 'x', 0)), gdFloat(get(p, 'y', 0)));
}

/** _nearest_unit_distance_px */
function nearestUnitDistancePx(units: Dict, player: number, point: V): number {
  let best = Infinity;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (get(u, 'owner', 0) !== player) continue;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      const p = posOf(get(m, 'position', null));
      if (p === null) continue;
      best = Math.min(best, dist(p, point));
    }
  }
  return best !== Infinity ? best : 120.0 * 40.0;
}

/** _pick_tempting_target_objective(drawing_player, chooser) */
export function pickTemptingTargetObjective(state: Dict, drawing: number, chooser: number): string {
  const objectives = get(get(state, 'board', {}), 'objectives', []) as Dict[];
  const units = get(state, 'units', {}) as Dict;
  const control = get(get(state, 'mission_manager', {}), 'objective_control_state', {}) as Dict;
  let bestId = '';
  let bestScore = -Infinity;
  for (const obj of objectives) {
    if (get(obj, 'zone', '') !== 'no_mans_land') continue;
    const id = String(get(obj, 'id', ''));
    const pos = posOf(get(obj, 'position', null));
    if (id === '' || pos === null) continue;
    let score = nearestUnitDistancePx(units, drawing, pos) - 0.5 * nearestUnitDistancePx(units, chooser, pos);
    const holder = get(control, id, 0);
    if (holder === chooser) score += 24.0 * 40.0;
    else if (holder === drawing) score -= 24.0 * 40.0;
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

/** _pick_beacon_unit(player) */
export function pickBeaconUnit(state: Dict, player: number): string {
  const eligible = beaconEligibleUnits(state, player);
  if (eligible.length === 0) return '';
  const zone = getDeploymentZonePolygonPixels(state, player);
  const units = get(state, 'units', {}) as Dict;
  let bestId = '';
  let bestScore = -Infinity;
  for (const e of eligible) {
    const u = get(units, e.unit_id, {}) as Dict;
    let wounds = 0.0;
    let outside = true;
    for (const m of get(u, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true))) continue;
      wounds += gdFloat(get(m, 'current_wounds', get(m, 'wounds', 1)));
      const p = posOf(get(m, 'position', null));
      if (p === null) continue;
      if (zone.length > 0 && isPointInPolygonPx(p, zone)) outside = false;
    }
    const score = wounds + (outside && !e.embarked ? 100.0 : 0.0);
    if (score > bestScore) {
      bestScore = score;
      bestId = e.unit_id;
    }
  }
  return bestId;
}

/** _on_secondary_requires_interaction(player, mission_id, interaction_type, details) */
export function decideSecondaryInteraction(c: AiContext, isAi: (p: number) => boolean, player: number, _missionId: string, interactionType: string, details: Dict): SecondaryInteractionAnswer {
  const opponent = player === 1 ? 2 : 1;
  if (!isAi(player) && !isAi(opponent)) return { kind: 'none', reason: 'both human' };
  const state = c.gameState.state as Dict;
  switch (interactionType) {
    case 'opponent_selects_units': {
      if (!isAi(opponent)) return { kind: 'none', reason: 'human opponent selects alphas' };
      let required = gdInt(get(details, 'alpha_targets', 3));
      const units = get(state, 'units', {}) as Dict;
      const eligible: Array<{ id: string; points: number; name: string }> = [];
      for (const uid of Object.keys(units)) {
        const u = units[uid] as Dict;
        if (get(u, 'owner', 0) !== opponent || get(u, 'status', 0) < 2) continue;
        if (truthy(get(get(u, 'attachment_data', {}), 'is_leader_attached', false))) continue;
        eligible.push({ id: uid, points: get(get(u, 'meta', {}), 'points', 0), name: String(get(get(u, 'meta', {}), 'name', uid)) });
      }
      if (eligible.length === 0) {
        c.log('AIPlayer: Cannot resolve Marked for Death — no eligible targets');
        return { kind: 'none', reason: 'no eligible targets' };
      }
      if (eligible.length < required + 1) required = Math.max(0, eligible.length - 1);
      // StableSort.sort by points ascending (JS sort is stable).
      eligible.sort((a, b) => (a.points < b.points ? -1 : b.points < a.points ? 1 : 0));
      const alpha = eligible.slice(0, Math.min(required, eligible.length)).map((e) => e.id);
      if (!isAi(player)) return { kind: 'none', reason: 'human drawer selects gamma' };
      const remaining = eligible.filter((e) => !alpha.includes(e.id));
      const gamma = remaining.length > 0 ? remaining[0].id : '';
      if (alpha.length > 0 || gamma !== '') {
        c.log(`AIPlayer: [MFD] Auto-resolved Marked for Death for Player ${player} (drawing) — opponent P${opponent}'s units marked`);
        return { kind: 'marked_for_death', alpha_targets: alpha, gamma_target: gamma };
      }
      return { kind: 'none', reason: 'no valid targets' };
    }
    case 'opponent_selects_objective': {
      if (!isAi(opponent)) return { kind: 'none', reason: 'human opponent selects the objective' };
      const chosen = pickTemptingTargetObjective(state, player, opponent);
      if (chosen === '') return { kind: 'none', reason: 'no NML objectives' };
      c.log(`AIPlayer: Auto-resolved A Tempting Target for Player ${player} — opponent P${opponent} chose objective: ${chosen}`);
      return { kind: 'tempting_target', objective_id: chosen };
    }
    case 'drawer_selects_unit': {
      if (!isAi(player)) return { kind: 'none', reason: 'human drawer designates the beacon' };
      const id = pickBeaconUnit(state, player);
      if (id === '') return { kind: 'none', reason: 'no eligible friendly units' };
      c.log(`AIPlayer: Auto-resolved Beacon for Player ${player} — designated ${id}`);
      return { kind: 'beacon', unit_id: id };
    }
  }
  return { kind: 'none', reason: `unknown interaction ${interactionType}` };
}
