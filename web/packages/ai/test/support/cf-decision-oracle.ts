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
import { applyStateChanges, cloneValue, type EngineContext } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { createAiMemory, type AiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide, invalidatePhaseCaches } from '../../src/decide.ts';
import { reactiveHandlerFor, type ReactiveDriver } from '../../src/driver/reactive.ts';
import { Phase } from '@w40k/engine/state';
import { getArmyArchetype } from '../../src/eval/strategy.ts';
import {
  evaluateCommandRerollCharge, evaluateCounterOffensive, evaluateEpicChallenge, evaluateFireOverwatch, evaluateHeroicIntervention, evaluateTankShock,
} from '../../src/reactive/charge-fight.ts';
import { canon, cfContext, diffDecision, walkBundle, type Obj } from './cf-oracle.ts';
import { loadAiData } from './setup-oracle.ts';

export const CF_GOLDENS = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'godot-ai-charge-fight.json.gz');

/** Same exporter, run with --only=g over the 14 codex bundles (Orks / Custodes). */
export const CF_GOLDENS_CODEX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'godot-ai-charge-fight-codex.json.gz');

export function loadCfGoldens(file: string = CF_GOLDENS): Obj | null {
  if (!existsSync(file)) return null;
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(file))));
}

/** Action types AIPlayer submits from a phase-signal handler, without a decide() call (exporter REACTIVE_TYPES). */
const REACTIVE_TYPES = new Set(['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL', 'USE_ABILITY_REROLL', 'DECLINE_ABILITY_REROLL',
  'USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE', 'USE_EPIC_CHALLENGE', 'DECLINE_EPIC_CHALLENGE',
  'USE_FIRE_OVERWATCH', 'DECLINE_FIRE_OVERWATCH', 'USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS',
  'USE_REACTIVE_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM']);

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
  /** carry mode: TS memory == the golden's memory_before at this decision */
  memoryMatches?: boolean;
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
  // fn = the AIPlayer signal handler (exporter naming); args = what it passed its evaluator.
  switch (String(r.fn)) {
    case 'command_reroll': {
      if (String(a.evaluator) !== 'evaluate_command_reroll_charge') throw new Error(`reactive command_reroll: evaluator ${String(a.evaluator)} is AI4's (not charge / fight)`);
      return evaluateCommandRerollCharge(c, Number(a.player), Number(a.rolled), Number(a.required), snapshot);
    }
    case 'ability_reroll': {
      // AIPlayer._on_ability_reroll_opportunity (AI4's driver/reactive.ts). The golden records required =
      // ceil(max(0, min_distance - 0.02")); min_distance = required reproduces it exactly.
      let submitted: Obj = {};
      const drv = { c, isAi: () => true, submitReactive: (_p: number, d: Obj) => void (submitted = d) } as unknown as ReactiveDriver;
      reactiveHandlerFor('ability_reroll', Phase.CHARGE)!(drv, Number(a.player), {
        player: a.player, unit_id: a.unit_id, roll_context: { total: Number(a.rolled), min_distance: Number(a.required) },
      });
      return submitted.type === 'USE_ABILITY_REROLL';
    }
    case 'counter_offensive': return evaluateCounterOffensive(c, Number(a.player), a.eligible_units ?? [], snapshot);
    case 'epic_challenge': return evaluateEpicChallenge(c, Number(a.player), String(a.unit_id), snapshot);
    case 'fire_overwatch': return evaluateFireOverwatch(c, Number(a.player), a.eligible_units ?? [], String(a.enemy_unit_id ?? ''), snapshot);
    case 'heroic_intervention': return evaluateHeroicIntervention(c, Number(a.player), String(a.charging_unit_id ?? ''), snapshot);
    case 'tank_shock': return evaluateTankShock(c, Number(a.player), String(a.vehicle_unit_id ?? ''), snapshot);
    default: throw new Error(`no TS port wired for reactive ${String(r.fn)}`);
  }
}

/**
 * The state Godot's AI saw: the bundle state rebuilt to the previous hash
 * point, plus the writes Godot made after it that the exporter lists in
 * pre_state_paths (e.g. an unrecorded Heroic Intervention move, which the
 * bundle carries in this action's net unrecorded_diffs). Only those paths are
 * applied, from this action's unrecorded_diffs.
 */
export function preDecisionState(state: Obj, d: Obj, recordedAction: Obj): Obj {
  const paths = new Set(((d.pre_state_paths ?? []) as string[]).map((p) => p.replace(/ \(extra\)$/, '').replace(/: .*$/, '')));
  if (paths.size === 0) return state;
  const changes = ((recordedAction?.unrecorded_diffs ?? []) as Obj[]).filter((ch) => paths.has(String(ch.path)));
  if (changes.length === 0) return state;
  const out = cloneValue(state) as Obj;
  applyStateChanges(out, changes);
  return out;
}

/** Run the decision oracle over one bundle entry of the goldens. */
export function runCfDecisionOracle(entry: Obj, opts: { mode?: MemoryMode; data?: AiData; log?: (m: string) => void; phases?: number[] } = {}): DecisionCheck[] {
  const data = opts.data ?? loadAiData();
  const mode = opts.mode ?? 'inject';
  const file = String(entry.file);
  const wanted = (d: Obj): boolean => opts.phases === undefined || opts.phases.includes(Number(d.phase));
  const byIndex = new Map<number, Obj>();
  const stretchIndices = new Set<number>((entry.decisions as Obj[]).filter((d) => d.index !== null && d.index !== undefined).map((d) => Number(d.index)));
  // Decisions Godot made that the bundle never recorded (an action that completed its phase): decided on the state after `unrecorded_after_action`.
  const unrecordedAfter = new Map<number, Obj[]>();
  for (const d of entry.decisions as Obj[]) {
    if (!wanted(d)) continue;
    if (d.index !== null && d.index !== undefined) byIndex.set(Number(d.index), d);
    else if (d.unrecorded_after_action !== undefined) {
      const k = Number(d.unrecorded_after_action);
      if (!unrecordedAfter.has(k)) unrecordedAfter.set(k, []);
      unrecordedAfter.get(k)!.push(d);
    }
  }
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

  const checkOne = (d: Obj, state: Obj, index: number, recorded: Obj | null): void => {
    const eng = engine!;
    const memoryDiff = mode === 'carry' ? diffMemory(mem, d.memory_before ?? {}) : '';
    if (mode === 'inject') injectMemory(mem, d.memory_before ?? {});
    const c = cfContext(mem, data, eng, state, opts.log);
    const snapshot = cloneValue(state) as Obj;
    const type = String(d.recorded?.type ?? d.godot_decision?.type ?? recorded?.type ?? '');
    const check: DecisionCheck = {
      index, phase: Number(d.phase), type, kind: d.reactive ? `reactive:${d.reactive.fn}` : recorded === null ? 'decide:unrecorded' : 'decide',
      matchesGodot: false, matchesRecorded: false, godotMatchesRecorded: recorded === null ? true : Boolean(d.matches_recorded), detail: '',
    };
    if (mode === 'carry') check.memoryMatches = memoryDiff === '';
    try {
      if (d.reactive) {
        const mine = runReactive(c, d.reactive, snapshot);
        check.matchesGodot = JSON.stringify(mine) === JSON.stringify(d.reactive.result) || diffDecision(mine as Obj, d.reactive.result as Obj) === '';
        if (!check.matchesGodot) check.detail = `reactive ${d.reactive.fn}: ts ${JSON.stringify(mine).slice(0, 300)} vs godot ${JSON.stringify(d.reactive.result).slice(0, 300)}`;
        check.matchesRecorded = check.matchesGodot && Boolean(d.matches_recorded);
      } else {
        const acting = Number(d.acting_player ?? recorded?.player);
        const mine = decide(c, Number(d.phase), snapshot, d.available as Obj[], acting) as Obj;
        if (Object.keys(mine).length > 0) {
          mine.player = acting;
          if ('_ai_player_override' in mine) mine.player = Number(mine._ai_player_override);
        }
        const g = d.godot_decision as Obj | null;
        const dg = g === null ? 'godot decision missing' : diffDecision(mine, g);
        check.matchesGodot = dg === '';
        // Unrecorded decisions: the bundle has no action to compare with; Godot's own decision stands in for it.
        const dr = recorded === null ? dg : diffDecision(mine, recorded);
        check.matchesRecorded = dr === '';
        check.detail = dg !== '' ? `vs godot: ${dg}` : dr !== '' ? `vs recorded: ${dr}` : '';
      }
    } catch (e) {
      check.stopped = (e as Error).message;
      check.detail = `threw: ${(e as Error).message}`;
    }
    if (memoryDiff !== '') check.detail = `${check.detail}${check.detail === '' ? '' : '; '}memory: ${memoryDiff}`;
    out.push(check);
  };

  walkBundle(file, (v) => {
    engine ??= engineContextFor(fromBundle(v.bundle, file));
    if (v.index === 0) {
      setAiSeed(mem, Number(v.bundle.seed.ai_seed));
      // GODOT DEFECT AI2-2: reset_caches() (run per game load) leaves _fight_order_scores and _last_unit_order,
      // so the exporter's later bundles start with the previous bundle's values (one Godot process). The TS
      // memory is per game: carry mode starts from the first golden's values (they feed decision records and
      // the unit-order card only, never a decision).
      const mb0 = ((entry.decisions as Obj[]).find((d) => d.memory_before !== undefined)?.memory_before ?? {}) as Obj;
      if (mode === 'carry' && mb0._fight_order_scores !== undefined) mem.persist.fightOrderScores = strKeyMap(cloneValue(mb0._fight_order_scores));
      if (mode === 'carry' && mb0._last_unit_order !== undefined) mem.persist.lastUnitOrder = cloneValue(mb0._last_unit_order);
    }
    const player = Number(v.action.player);
    if (mode === 'carry' && !seenPlayer.has(player) && (player === 1 || player === 2)) {
      seenPlayer.add(player);
      getArmyArchetype(cfContext(mem, data, engine, v.state), cloneValue(v.state) as Obj, player);
    }
    if (mode === 'carry' && !stretchIndices.has(v.index)) {
      // Outside the charge / fight stretches the exporter emulates decide()'s preamble for every AI action (not reactive responses).
      const e = v.bundle.actions[v.index] as Obj;
      if (!REACTIVE_TYPES.has(String(v.action.type))) invalidatePhaseCaches(mem, Number(e.phase), { meta: { battle_round: Number(e.battle_round ?? 1) } }, player);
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
    checkOne(d, preDecisionState(v.state as Obj, d, v.bundle.actions[v.index] as Obj), v.index, v.action);
  }, (v) => {
    for (const d of unrecordedAfter.get(v.index) ?? []) checkOne(d, v.state as Obj, v.index, null);
  });
  return out;
}

/** The charge / fight statics of `mem` against a golden memory_before (the keys injectMemory installs). '' when equal. */
export function diffMemory(mem: AiMemory, mb: Obj): string {
  const c = mem.caches;
  const asObj = (m: Map<unknown, unknown>): Obj => Object.fromEntries([...m].map(([k, v]) => [String(k), v]));
  const mine: Obj = {
    _phase_plan: asObj(c.phasePlan), _phase_plan_built: asObj(c.phasePlanBuilt), _phase_plan_round: c.phasePlanRound,
    _charge_coordination: asObj(c.chargeCoordination), _charge_coordination_round: c.chargeCoordinationRound,
    _fight_order_plan: asObj(c.fightOrderPlan), _fight_order_plan_built: asObj(c.fightOrderPlanBuilt),
    _fight_coordination: asObj(c.fightCoordination), _fight_coordination_round: c.fightCoordinationRound,
    _fight_attack_retry_count: asObj(c.fightAttackRetryCount),
    _fight_order_scores: asObj(mem.persist.fightOrderScores), _last_unit_order: mem.persist.lastUnitOrder,
  };
  for (const k of Object.keys(mine).sort()) {
    if (!(k in mb)) continue;
    const x = canon(mine[k]);
    const y = canon(mb[k]);
    if (x !== y) return `${k}: ts ${x.slice(0, 4000)} vs godot ${y.slice(0, 4000)}`;
  }
  return '';
}

export function summarize(checks: readonly DecisionCheck[]): { n: number; godot: number; recorded: number; godotRecorded: number; threw: number; memory: number } {
  return {
    memory: checks.filter((c) => c.memoryMatches === true).length,
    n: checks.length,
    godot: checks.filter((c) => c.matchesGodot).length,
    recorded: checks.filter((c) => c.matchesRecorded).length,
    godotRecorded: checks.filter((c) => c.godotMatchesRecorded).length,
    threw: checks.filter((c) => c.stopped !== undefined).length,
  };
}
