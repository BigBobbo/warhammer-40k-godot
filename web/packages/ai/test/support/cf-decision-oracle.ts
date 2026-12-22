// Charge / fight DECISION oracle over the Godot exporter's goldens
// (40k/tools/parity/export_ai_charge_fight_goldens.gd ->
// test/fixtures/godot-ai-charge-fight.json.gz). For every AI decision Godot
// made in a CHARGE or FIGHT stretch of a committed replay bundle, the golden
// holds what AIDecisionMaker received (available actions from the real phase
// instance, the acting player, the AI statics charge / fight code reads) and
// what it returned. The TS decider runs on Godot's own state at that action
// (rebuilt from the same bundle, test/support/cf-oracle.ts) and must return
// the same decision; separately we count how often it equals the action the
// recorded game actually took.
//
// Memory: `inject` overwrites the charge / fight statics with the golden's
// memory_before before each decision (decider parity, independent of memory
// evolution); `carry` keeps one AiMemory across the game like Godot's statics
// (memory parity: the phase plans the exporter recorded are installed at their
// recorded points, the army archetype is detected at each player's first
// recorded action, as AIPlayer's first decide() does).

import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneValue, type EngineContext } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { createAiMemory, type AiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide } from '../../src/decide.ts';
import { getArmyArchetype } from '../../src/eval/strategy.ts';
import {
  evaluateCommandRerollCharge, evaluateCounterOffensive, evaluateEpicChallenge, evaluateFireOverwatch, evaluateHeroicIntervention, evaluateTankShock,
} from '../../src/reactive/charge-fight.ts';
import { cfContext, diffDecision, walkBundle, type Obj } from './cf-oracle.ts';
import { loadAiData } from './setup-oracle.ts';

export const CF_GOLDENS = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'godot-ai-charge-fight.json.gz');

export function loadCfGoldens(): Obj | null {
  if (!existsSync(CF_GOLDENS)) return null;
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(CF_GOLDENS))));
}

export type MemoryMode = 'inject' | 'carry';

export interface DecisionCheck {
  index: number;
  phase: number;
  type: string;
  /** decide() vs a reactive evaluator */
  kind: string;
  /** TS == Godot's decision on the same inputs */
  matchesGodot: boolean;
  /** TS == the action the recorded game took */
  matchesRecorded: boolean;
  /** Godot's own decision == the recorded action (exporter) */
  godotMatchesRecorded: boolean;
  detail: string;
  stopped?: string;
}

const numKeyMap = <T>(o: unknown): Map<number, T> => new Map(Object.entries((o ?? {}) as Obj).map(([k, v]) => [Number(k), v as T]));
const strKeyMap = <T>(o: unknown): Map<string, T> => new Map(Object.entries((o ?? {}) as Obj).map(([k, v]) => [k, v as T]));

/** Install the golden's memory_before (the AI statics charge / fight code reads). */
export function injectMemory(mem: AiMemory, mb: Obj): void {
  const c = mem.caches;
  if ('_phase_plan' in mb) c.phasePlan = numKeyMap(cloneValue(mb._phase_plan));
  if ('_phase_plan_built' in mb) c.phasePlanBuilt = numKeyMap(mb._phase_plan_built);
  if ('_phase_plan_round' in mb) c.phasePlanRound = Number(mb._phase_plan_round);
  if ('_charge_coordination' in mb) c.chargeCoordination = strKeyMap(cloneValue(mb._charge_coordination));
  if ('_charge_coordination_round' in mb) c.chargeCoordinationRound = Number(mb._charge_coordination_round);
  if ('_fight_order_plan' in mb) c.fightOrderPlan = numKeyMap(cloneValue(mb._fight_order_plan));
  if ('_fight_order_plan_built' in mb) c.fightOrderPlanBuilt = numKeyMap(mb._fight_order_plan_built);
  if ('_fight_coordination' in mb) c.fightCoordination = strKeyMap(cloneValue(mb._fight_coordination));
  if ('_fight_coordination_round' in mb) c.fightCoordinationRound = Number(mb._fight_coordination_round);
  if ('_fight_attack_retry_count' in mb) c.fightAttackRetryCount = strKeyMap(mb._fight_attack_retry_count);
  if ('_fight_order_scores' in mb) mem.persist.fightOrderScores = strKeyMap(cloneValue(mb._fight_order_scores));
  if ('_last_unit_order' in mb) mem.persist.lastUnitOrder = cloneValue(mb._last_unit_order);
}

function runReactive(c: ReturnType<typeof cfContext>, r: Obj, snapshot: Obj): unknown {
  const a = (r.args ?? {}) as Obj;
  switch (String(r.fn)) {
    case 'evaluate_command_reroll_charge': return evaluateCommandRerollCharge(c, Number(a.player), Number(a.rolled_distance), Number(a.required_distance), snapshot);
    case 'evaluate_counter_offensive': return evaluateCounterOffensive(c, Number(a.player), a.eligible_units ?? [], snapshot);
    case 'evaluate_epic_challenge': return evaluateEpicChallenge(c, Number(a.player), String(a.unit_id), snapshot);
    case 'evaluate_fire_overwatch': return evaluateFireOverwatch(c, Number(a.defending_player ?? a.player), a.eligible_units ?? [], String(a.enemy_unit_id ?? ''), snapshot);
    case 'evaluate_heroic_intervention': return evaluateHeroicIntervention(c, Number(a.defending_player ?? a.player), String(a.charging_unit_id ?? ''), snapshot);
    case 'evaluate_tank_shock': return evaluateTankShock(c, Number(a.player), String(a.vehicle_unit_id ?? ''), snapshot);
    default: throw new Error(`no TS port wired for reactive ${String(r.fn)}`);
  }
}

/** Run the decision oracle over one bundle entry of the goldens. */
export function runCfDecisionOracle(entry: Obj, opts: { mode?: MemoryMode; data?: AiData; log?: (m: string) => void; phases?: number[] } = {}): DecisionCheck[] {
  const data = opts.data ?? loadAiData();
  const mode = opts.mode ?? 'inject';
  const file = String(entry.file);
  const byIndex = new Map<number, Obj>();
  for (const d of entry.decisions as Obj[]) if (opts.phases === undefined || opts.phases.includes(Number(d.phase))) byIndex.set(Number(d.index), d);
  const plansAt = new Map<number, Obj[]>();
  for (const p of (entry.phase_plans ?? []) as Obj[]) {
    const k = Number(p.index);
    if (!plansAt.has(k)) plansAt.set(k, []);
    plansAt.get(k)!.push(p);
  }
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const out: DecisionCheck[] = [];
  let engine: EngineContext | null = null;
  const seenPlayer = new Set<number>();
  walkBundle(file, (v) => {
    engine ??= engineContextFor(fromBundle(v.bundle, file));
    if (v.index === 0) setAiSeed(mem, Number(v.bundle.seed.ai_seed));
    const player = Number(v.action.player);
    if (mode === 'carry' && !seenPlayer.has(player) && (player === 1 || player === 2)) {
      seenPlayer.add(player);
      getArmyArchetype(cfContext(mem, data, engine, v.state), cloneValue(v.state) as Obj, player);
    }
    if (mode === 'carry') {
      for (const p of plansAt.get(v.index) ?? []) {
        mem.caches.phasePlan.set(Number(p.player), cloneValue(p.plan));
        mem.caches.phasePlanBuilt.set(Number(p.player), true);
        mem.caches.phasePlanRound = Number(p.round);
      }
    }
    const d = byIndex.get(v.index);
    if (d === undefined) return;
    if (mode === 'inject') injectMemory(mem, d.memory_before ?? {});
    const c = cfContext(mem, data, engine, v.state, opts.log);
    const snapshot = cloneValue(v.state) as Obj;
    const check: DecisionCheck = {
      index: v.index, phase: Number(d.phase), type: String(d.recorded?.type ?? v.action.type), kind: d.reactive ? `reactive:${d.reactive.fn}` : 'decide',
      matchesGodot: false, matchesRecorded: false, godotMatchesRecorded: Boolean(d.matches_recorded), detail: '',
    };
    try {
      if (d.reactive) {
        const mine = runReactive(c, d.reactive, snapshot);
        check.matchesGodot = JSON.stringify(mine) === JSON.stringify(d.reactive.result) || diffDecision(mine as Obj, d.reactive.result as Obj) === '';
        if (!check.matchesGodot) check.detail = `reactive ${d.reactive.fn}: ts ${JSON.stringify(mine).slice(0, 300)} vs godot ${JSON.stringify(d.reactive.result).slice(0, 300)}`;
        check.matchesRecorded = check.matchesGodot && Boolean(d.matches_recorded);
      } else {
        const acting = Number(d.acting_player ?? player);
        const mine = decide(c, Number(d.phase), snapshot, d.available as Obj[], acting) as Obj;
        if (Object.keys(mine).length > 0) {
          mine.player = acting;
          if ('_ai_player_override' in mine) mine.player = Number(mine._ai_player_override);
        }
        const g = d.godot_decision as Obj | null;
        const dg = g === null ? 'godot decision missing' : diffDecision(mine, g);
        check.matchesGodot = dg === '';
        const dr = diffDecision(mine, v.action);
        check.matchesRecorded = dr === '';
        check.detail = dg !== '' ? `vs godot: ${dg}` : dr !== '' ? `vs recorded: ${dr}` : '';
      }
    } catch (e) {
      check.stopped = (e as Error).message;
      check.detail = `threw: ${(e as Error).message}`;
    }
    out.push(check);
  });
  return out;
}

export function summarize(checks: readonly DecisionCheck[]): { n: number; godot: number; recorded: number; godotRecorded: number; threw: number } {
  return {
    n: checks.length,
    godot: checks.filter((c) => c.matchesGodot).length,
    recorded: checks.filter((c) => c.matchesRecorded).length,
    godotRecorded: checks.filter((c) => c.godotMatchesRecorded).length,
    threw: checks.filter((c) => c.stopped !== undefined).length,
  };
}
