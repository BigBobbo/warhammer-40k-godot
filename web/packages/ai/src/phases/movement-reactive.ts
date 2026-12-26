// Movement-phase reactive AI decisions:
//   evaluate_command_reroll_advance (AIDecisionMaker.gd:28159) evaluateCommandRerollAdvance
//   evaluate_rapid_ingress          (:28184)                  evaluateRapidIngress
//   AIPlayer._on_movement_rapid_ingress_opportunity +
//   _execute_rapid_ingress_sequence (AIPlayer.gd:1295-1395)    rapidIngressSequence
// The command re-roll window handler itself (AIPlayer._on_command_reroll_opportunity
// :1570) is shared by charge / battle-shock / advance rolls and belongs to the
// reactive driver; it calls evaluateCommandRerollAdvance for "advance_roll".

import { gdFormat, str } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import { formationCentroid } from '../util.ts';
import type { AiContext } from '../context.ts';
import { get, isEmpty, stableSort, type Dict } from '../gd.ts';
import { addThinkingStep } from '../records.ts';
import { dn, generateFormationPositions, getAllDeployedModelPositions, getEnemyUnits, getObjectives, resolveFormationCollisions } from '../util.ts';
import { getPlayerCpFromSnapshot } from '../eval/threat.ts';
import { formationReallyOverlaps } from '../move/collision.ts';
import {
  computeReinforcementPositions,
  getEnemyModelPositionsFromSnapshot,
  getReinforcementZoneBounds,
  isValidReinforcementPosition,
  scoreReservesDeployment,
} from './reserves.ts';
import type { Submit } from '../driver/deploy-fallback.ts';

/** evaluate_command_reroll_advance */
export function evaluateCommandRerollAdvance(c: AiContext, player: number, advanceRoll: number, snapshot: Dict): boolean {
  if (advanceRoll <= 1) {
    addThinkingStep(c.mem, 'Command Re-roll on the advance: a 1 is the floor — re-rolling can only help');
    return true;
  }
  if (advanceRoll <= 2) {
    const cp = getPlayerCpFromSnapshot(c, snapshot, player);
    if (cp >= 3) {
      addThinkingStep(c.mem, gdFormat('Command Re-roll on the advance: rolled %d with %d CP banked — trying for more', [advanceRoll, cp]));
      return true;
    }
  }
  if (advanceRoll <= 2) addThinkingStep(c.mem, gdFormat('Keeping the advance roll of %d — not worth CP for ~1" expected gain', [advanceRoll]));
  return false;
}

/** evaluate_rapid_ingress(defending_player, eligible_units [{unit_id, ...}], snapshot) */
export function evaluateRapidIngress(c: AiContext, defendingPlayer: number, eligibleUnits: readonly Dict[], snapshot: Dict): Dict {
  const battleRound = get(get(snapshot, 'meta', {}), 'battle_round', get(snapshot, 'battle_round', 1)) as number;
  const cp = getPlayerCpFromSnapshot(c, snapshot, defendingPlayer);
  c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Evaluating for player %d (%d eligible units, %d CP, Round %d)', [defendingPlayer, eligibleUnits.length, cp, battleRound]));
  if (cp < 1) {
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Not enough CP (%d) — declining', [cp]));
    return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (insufficient CP)' };
  }
  if (cp <= 1 && battleRound < 4) {
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Only 1 CP remaining and Round %d — declining (save CP)', [battleRound]));
    return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (saving CP)' };
  }
  const objectives = getObjectives(snapshot);
  const enemies = getEnemyUnits(snapshot, defendingPlayer);
  const enemyModelPositions = getEnemyModelPositionsFromSnapshot(c, snapshot, defendingPlayer);
  const scored: Dict[] = [];
  for (const entry of eligibleUnits) {
    const unitId = str(get(entry, 'unit_id', ''));
    const unit = get(get(snapshot, 'units', {}), unitId, {}) as Dict;
    if (isEmpty(unit)) continue;
    const unitName = dn(unit, unitId);
    const reserveType = str(get(unit, 'reserve_type', 'strategic_reserves'));
    let score = scoreReservesDeployment(c, unit, unitId, reserveType, objectives, enemies, snapshot, defendingPlayer, battleRound);
    if (battleRound >= 4) score += 3.0;
    else if (battleRound >= 3) score += 1.0;
    score -= 1.0;
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS]   %s (%s) — score: %.1f', [unitName, reserveType, score]));
    scored.push({ unit_id: unitId, unit, reserve_type: reserveType, score, name: unitName });
  }
  stableSort(scored, (a, b) => (a.score as number) > (b.score as number));
  const MIN_SCORE = 3.0;
  for (const cand of scored) {
    if ((cand.score as number) < MIN_SCORE) {
      c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS]   %s score %.1f below threshold %.1f — skipping', [cand.name, cand.score, MIN_SCORE]));
      continue;
    }
    const unitId = cand.unit_id as string;
    const unit = cand.unit as Dict;
    const reserveType = cand.reserve_type as string;
    const unitName = cand.name as string;
    let types = [reserveType];
    if (reserveType === 'strategic_reserves') {
      let hasDs = false;
      for (const ab of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
        if (ab !== null && typeof ab === 'object' && !Array.isArray(ab) && get(ab, 'name', '') === 'Deep Strike') {
          hasDs = true;
          break;
        } else if (typeof ab === 'string' && ab === 'Deep Strike') {
          hasDs = true;
          break;
        }
      }
      if (hasDs) {
        types = ['deep_strike', 'strategic_reserves'];
        c.log(`AIDecisionMaker: [RAPID INGRESS] P2-80 — ${unitName} has Deep Strike from Strategic Reserves, trying both placement types`);
      }
    }
    let best: Dict = {};
    for (const tryType of types) {
      const positions = computeReinforcementPositions(c, unit, unitId, tryType, snapshot, defendingPlayer, objectives, enemies, enemyModelPositions, battleRound);
      if (positions.length === 0) {
        c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${tryType}) — no valid placement found`);
        continue;
      }
      const models = get(unit, 'models', []) as Dict[];
      let alive = 0;
      for (const m of models) if (get(m, 'alive', true)) alive += 1;
      const first = models.length > 0 ? models[0] : {};
      const baseMm = get(first, 'base_mm', 32) as number;
      const baseType = get(first, 'base_type', 'circular') as string;
      const baseDims = get(first, 'base_dimensions', {}) as Dict;
      const bounds = getReinforcementZoneBounds(c, tryType, defendingPlayer, snapshot, battleRound);
      let mp = generateFormationPositions(positions[0], alive, baseMm, bounds);
      const deployed = getAllDeployedModelPositions(snapshot);
      mp = resolveFormationCollisions(c, mp, baseMm, deployed, bounds, baseType, baseDims);
      // GODOT DEFECT AI4-RI-NULLPOS (copied): a formation that resolveFormationCollisions could not fit (fewer positions
      // than alive models, even none) passes the per-position checks below (they loop over what is there), and the
      // placement carries null positions (Z2 g70 seq 439: six nulls). Fixed behind the switch: every alive model placed.
      // ... and a unit with no alive model (destroyed in reserves, still offered by Godot) has no formation at all.
      const placesAll = (p: readonly unknown[]): boolean => godotDefect(c.engine, 'AI4-RI-NULLPOS') || (alive > 0 && p.length >= alive);
      let allValid = placesAll(mp);
      for (const p of mp) {
        if (!isValidReinforcementPosition(c, p, baseMm, enemyModelPositions, tryType, bounds, snapshot, defendingPlayer, battleRound)) {
          allValid = false;
          break;
        }
      }
      if (allValid && formationReallyOverlaps(c, mp, baseMm, baseType, baseDims, deployed)) {
        c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${tryType}) — formation at candidate 0 still overlaps models, trying alternates`);
        allValid = false;
      }
      if (!allValid) {
        let found = false;
        for (let pi = 1; pi < positions.length; pi++) {
          mp = generateFormationPositions(positions[pi], alive, baseMm, bounds);
          mp = resolveFormationCollisions(c, mp, baseMm, deployed, bounds, baseType, baseDims);
          let valid = placesAll(mp);
          for (const p of mp) {
            // GODOT DEFECT AI3-1: Godot validates the alternates with the unit's own reserve_type, not the type being
            // tried; fixed (24.09 DEEP STRIKE vs 20.04 INGRESS MOVE): each alternate is judged by the rules it is placed under.
            const altType = godotDefect(c.engine, 'AI3-1') ? reserveType : tryType;
            if (!isValidReinforcementPosition(c, p, baseMm, enemyModelPositions, altType, bounds, snapshot, defendingPlayer, battleRound)) {
              valid = false;
              break;
            }
          }
          if (valid && formationReallyOverlaps(c, mp, baseMm, baseType, baseDims, deployed)) valid = false;
          if (valid) {
            found = true;
            break;
          }
        }
        if (!found) {
          c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} (${tryType}) — no valid formation placement`);
          continue;
        }
      }
      const full: unknown[] = [];
      let ai = 0;
      for (let i = 0; i < models.length; i++) {
        if (get(models[i], 'alive', true) && ai < mp.length) {
          full.push(mp[ai]);
          ai += 1;
        } else full.push(null);
      }
      const rotations = models.map(() => 0.0);
      // GODOT DEFECT AI3-2 (log only): "centroid" is candidate 0 even when an alternate placement was used.
      // Fixed: the centroid of the formation actually placed.
      const centroidUsed = godotDefect(c.engine, 'AI3-2') ? positions[0] : formationCentroid(mp as Parameters<typeof formationCentroid>[0], positions[0] as Parameters<typeof formationCentroid>[1]);
      best = { full_positions: full, rotations, placement_type: tryType, centroid: centroidUsed };
      break;
    }
    if (isEmpty(best)) {
      c.log(`AIDecisionMaker: [RAPID INGRESS]   ${unitName} — no valid placement with any placement type`);
      continue;
    }
    const chosen = best.placement_type as string;
    const label = chosen === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves';
    addThinkingStep(c.mem, gdFormat('Rapid Ingress: bringing %s in early via %s (score %.1f) — it arrives before my opponent can screen next turn', [unitName, label, cand.score]));
    const ce = best.centroid as { x: number; y: number };
    c.log(gdFormat('AIDecisionMaker: [RAPID INGRESS] Using Rapid Ingress for %s via %s at (%.0f, %.0f)', [unitName, label, ce.x, ce.y]));
    if (chosen !== reserveType) c.log(`AIDecisionMaker: [RAPID INGRESS] P2-80 — Used ${label} rules instead of ${reserveType === 'strategic_reserves' ? 'Strategic Reserves' : 'Deep Strike'}`);
    const placement: Dict = {
      type: 'PLACE_RAPID_INGRESS_REINFORCEMENT',
      unit_id: unitId,
      model_positions: best.full_positions,
      model_rotations: best.rotations,
      _ai_description: `Rapid Ingress placement — ${unitName} via ${label}`,
    };
    if (chosen !== reserveType) placement.placement_type = chosen;
    return { type: 'USE_RAPID_INGRESS', unit_id: unitId, _ai_description: `AI uses Rapid Ingress — ${unitName} arrives from ${label}`, _placement_action: placement };
  }
  if (scored.length > 0) {
    addThinkingStep(c.mem, gdFormat('Declining Rapid Ingress: best reserve unit %s scored %.1f (need ≥ 3.0) — arriving on my own turn is fine', [scored[0].name, scored[0].score]));
  }
  c.log('AIDecisionMaker: [RAPID INGRESS] No suitable unit found — declining');
  return { type: 'DECLINE_RAPID_INGRESS', _ai_description: 'AI declines Rapid Ingress (no worthwhile targets)' };
}

/**
 * AIPlayer._on_movement_rapid_ingress_opportunity + _execute_rapid_ingress_sequence:
 * decide, then submit DECLINE, or USE_RAPID_INGRESS followed by the placement.
 * Returns the submitted actions in order.
 */
export function rapidIngressSequence(c: AiContext, defendingPlayer: number, eligibleUnits: readonly Dict[], snapshot: Dict, submit: Submit): Dict[] {
  const out: Dict[] = [];
  let decision = evaluateRapidIngress(c, defendingPlayer, eligibleUnits, snapshot);
  if (isEmpty(decision)) decision = { type: 'DECLINE_RAPID_INGRESS', player: defendingPlayer, _ai_description: 'AI declines Rapid Ingress' };
  decision.player = defendingPlayer;
  const drv = c.mem.driver;
  if (decision.type === 'DECLINE_RAPID_INGRESS') {
    out.push(decision);
    submit(decision);
    return out;
  }
  const placement = (get(decision, '_placement_action', {}) as Dict);
  delete decision._placement_action;
  drv.actionLog.push({ phase: 0, action_type: str(decision.type), description: str(get(decision, '_ai_description', 'AI uses Rapid Ingress')), player: defendingPlayer });
  drv.currentPhaseActions += 1;
  out.push(decision);
  const r = submit(decision);
  if (!r.success) {
    const msg = str(get(r, 'error', 'Unknown error'));
    drv.currentPhaseActions += 1;
    const dec = { type: 'DECLINE_RAPID_INGRESS', player: defendingPlayer, _ai_description: `AI declines Rapid Ingress (USE failed: ${msg})` };
    out.push(dec);
    submit(dec);
    return out;
  }
  placement.player = defendingPlayer;
  drv.actionLog.push({ phase: 0, action_type: str(placement.type), description: str(get(placement, '_ai_description', 'Rapid Ingress placement')), player: defendingPlayer });
  drv.currentPhaseActions += 1;
  out.push(placement);
  const pr = submit(placement);
  if (!pr.success) c.log(`AIPlayer: Rapid Ingress PLACEMENT failed: ${str(get(pr, 'error', 'Unknown error'))}`);
  return out;
}
