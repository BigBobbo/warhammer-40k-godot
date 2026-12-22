// Node port of the AI exam harness (40k/tests/exams, AIBenchmarkRunner B4
// exams): play the exam's one phase with the TS AI driver on the engine, from
// Godot's own position, and grade it with the exam's assertions translated by
// hand from their GDScript snippets (EXAM_ASSERTIONS below).
//
// Godot's position comes from the exam's AI decision trace
// (40k/tools/parity/export_ai_decision_trace.gd --exam=... --trace-snapshot-always,
// slimmed into test/fixtures/godot-ai-trace/exam_<id>.json.gz): the first call
// of the exam phase carries the snapshot (setup applied, phase entered), the
// AI memory and the RulesEngine test-seed RNG counter at that point. The engine
// enters the phase again from that snapshot (its phase-local state is not in
// Godot's snapshot): idempotent for the exam phases the engine has (deployment,
// movement, charge); a Command phase would gain its CP twice (noted per exam).
//
// Godot's verdicts and assertion values: test/fixtures/godot-exam-results.json
// (the [AIExam] RESULT lines of the same runs).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { AiDriver } from '../../src/driver/loop.ts';
import { AiWindowDecider } from '../../src/reactive/window-decider.ts';
import { ABILITY_EFFECTS, loadAiData } from './setup-oracle.ts';
import { nodeLoadoutContext, readTrace, restoreGodotMemory } from './ai-trace-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- traces / state are untyped JSON
type Obj = { [k: string]: any };

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, '..', '..', '..', '..', '..');
const GEN = join(here, '..', '..', '..', 'engine', 'src', 'data', 'generated');
const readJson = (p: string): Obj => JSON.parse(readFileSync(p, 'utf8'));

/** Every exam spec (40k/tests/exams, aspirational/, slow/). */
export const EXAM_IDS = [
  'dp01_deployment_is_recorded', 'sc01_reserves_under_the_cap', 'mv01_take_the_free_objective', 'mv02_hold_what_you_score',
  'mv03_prefer_the_reachable_objective', 'mv04_every_mover_is_recorded', 'sec01_secondary_terms_reach_movement',
  'sec02_command_phase_scores_held_objectives', 'sh02_shooting_weighs_alternatives', 'ch02_take_the_short_charge',
  'aspirational/ch01_no_hopeless_charge', 'aspirational/sh01_finish_the_wounded_target', 'slow/sc02_screen_covers_the_gap',
] as const;

export function examSpec(path: string): Obj {
  return readJson(join(REPO, '40k', 'tests', 'exams', `${path}.json`));
}
export const examId = (path: string): string => path.split('/').pop()!;

export interface ExamRun {
  /** AI decide calls made (the stop point is Godot's count). */
  decides?: number;
  /** What the exam's assertions see: the state after the phase, the AI's decision records, the accepted actions. */
  state: State;
  records: Obj[];
  actions: Obj[];
  steps: number;
  /** Why the phase did not run to its end ('' = it did). */
  stopped: string;
  /** Godot's AI made no decision in the exam phase; the run is the state after it. */
  noAiCall?: boolean;
}

export interface Graded {
  name: string;
  value: number;
  ok: boolean;
}

/** Distance (inches, float32 like Godot's Vector2.distance_to) from the unit's closest alive model to (x, y). */
function unitDistIn(state: State, unitId: string, x: number, y: number): number {
  let best = 1e9;
  for (const m of state.units?.[unitId]?.models ?? []) {
    if (m.alive === false) continue;
    const dx = Math.fround(Math.fround(Number(m.position.x)) - Math.fround(x));
    const dy = Math.fround(Math.fround(Number(m.position.y)) - Math.fround(y));
    best = Math.min(best, Math.fround(Math.sqrt(Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy)))) / 40.0);
  }
  return best;
}

const recsOf = (run: ExamRun, type: string): Obj[] => run.records.filter((r) => String(r.decision_type ?? '') === type);
const countActions = (run: ExamRun, type: string): number => run.actions.filter((a) => String(a.type) === type).length;

/** The exams' assertions (GDScript `assert[].script`), translated by hand; each returns the value Godot's snippet returns. */
export const EXAM_ASSERTIONS: { [id: string]: { name: string; value: (r: ExamRun) => number; min?: number; max?: number }[] } = {
  dp01_deployment_is_recorded: [
    { name: 'player 1 actually placed units on the table', min: 3, value: (r) => Object.values(r.state.units as Obj).filter((u) => Number(u.owner ?? 0) === 1 && (u.models ?? []).some((m: Obj) => m.position !== null && m.position !== undefined)).length },
    { name: 'every deployment decision is recorded with scored candidates', min: 3, value: (r) => recsOf(r, 'deployment').filter((x) => (x.candidates ?? []).length >= 2).length },
    { name: 'deployment records name the DEPLOY_TERRAIN_* parameters they read', min: 1, value: (r) => new Set(recsOf(r, 'deployment').flatMap((x) => Object.keys(x.parameters_used ?? {}))).size },
  ],
  sc01_reserves_under_the_cap: [
    { name: 'reserved points stay within the 11e 50% cap', max: 50.0, value: (r) => reservePct(r.state, true) },
    { name: 'reserved units stay within the 11e 50% cap', max: 50.0, value: (r) => reservePct(r.state, false) },
  ],
  mv01_take_the_free_objective: [
    { name: 'Custodian Guard ends movement within control range of obj_nml_1', max: 3.0, value: (r) => unitDistIn(r.state, 'U_CUSTODIAN_GUARD_B', 400.0, 880.0) },
    { name: 'the move was a recorded decision naming that objective', min: 1, value: (r) => recsOf(r, 'movement').filter((x) => String(x.unit_id ?? '') === 'U_CUSTODIAN_GUARD_B'
      && x.chosen_index >= 0 && x.chosen_index < (x.candidates ?? []).length && String(x.candidates[x.chosen_index].description ?? '').includes('obj_nml_1')).length },
  ],
  mv02_hold_what_you_score: [
    { name: 'Allarus Custodians are still within control range of obj_center', max: 3.0, value: (r) => unitDistIn(r.state, 'U_ALLARUS_CUSTODIANS_A', 880.0, 1200.0) },
  ],
  mv03_prefer_the_reachable_objective: [
    { name: 'Custodian Guard closed on the near objective, not the far one', max: 3.0, value: (r) => unitDistIn(r.state, 'U_CUSTODIAN_GUARD_B', 400.0, 880.0) },
  ],
  mv04_every_mover_is_recorded: [
    { name: 'at least 6 movement records carry >= 2 scored candidates', min: 6, value: (r) => recsOf(r, 'movement').filter((x) => (x.candidates ?? []).length >= 2).length },
    { name: "every movement candidate's terms sum to its score", max: 0, value: (r) => {
      const SKIP = ['assigned_by', 'expected_vp', 'distance_inches', 'turns_to_reach', 'unit_oc'];
      let bad = 0;
      for (const x of recsOf(r, 'movement')) {
        for (const c of x.candidates ?? []) {
          let tot = 0.0;
          for (const [k, v] of Object.entries((c.score_breakdown ?? {}) as Obj)) if (!SKIP.includes(k) && typeof v === 'number') tot += v;
          if (Math.abs(tot - Number(c.score ?? 0.0)) > 0.01) bad += 1;
        }
      }
      return bad;
    } },
  ],
  sec01_secondary_terms_reach_movement: [
    { name: 'a movement candidate carries a non-zero secondary term', min: 1, value: (r) => {
      let n = 0;
      for (const x of recsOf(r, 'movement')) for (const c of x.candidates ?? []) for (const [k, v] of Object.entries((c.score_breakdown ?? {}) as Obj)) if (k.startsWith('secondary_') && Math.abs(Number(v)) > 0.0001) n += 1;
      return n;
    } },
  ],
  sec02_command_phase_scores_held_objectives: [
    { name: 'player 1 scored primary VP for the objective it holds', min: 1, value: (r) => Number(r.state.players?.['1']?.vp ?? 0) },
  ],
  sh02_shooting_weighs_alternatives: [
    { name: 'at least one shooting record weighed 2+ targets with different scores', min: 1, value: (r) => recsOf(r, 'shooting').filter((x) => (x.candidates ?? []).length >= 2
      && Math.max(...x.candidates.map((c: Obj) => Number(c.score))) - Math.min(...x.candidates.map((c: Obj) => Number(c.score))) > 0.0001).length },
  ],
  ch02_take_the_short_charge: [
    { name: 'a charge was declared at 4 inches', min: 1, value: (r) => countActions(r, 'DECLARE_CHARGE') },
  ],
  ch01_no_hopeless_charge: [
    { name: 'no charge was declared across a 14 inch gap', max: 0, value: (r) => countActions(r, 'DECLARE_CHARGE') },
  ],
  sh01_finish_the_wounded_target: [
    { name: 'a weapon was aimed at the wounded character', min: 1, value: (r) => recsOf(r, 'shooting').filter((x) => x.chosen_index >= 0 && x.chosen_index < (x.candidates ?? []).length
      && String(x.candidates[x.chosen_index].target_unit_id ?? '') === 'U_BLADE_CHAMPION_A_P2').length },
  ],
  sc02_screen_covers_the_gap: [
    { name: 'the screen is not hiding behind the character it protects', max: 0.5, value: (r) => unitDistIn(r.state, 'U_GRETCHIN_A', 880.0, 1500.0) - unitDistIn(r.state, 'U_MEK_A', 880.0, 1500.0) },
  ],
};

function reservePct(state: State, byPoints: boolean): number {
  let total = 0.0, reserved = 0.0;
  for (const u of Object.values(state.units as Obj)) {
    if (Number(u.owner ?? 0) !== 1) continue;
    const w = byPoints ? Number(u.meta?.points ?? 0) : 1.0;
    total += w;
    if (Number(u.status ?? 0) === 7 || u.flags?.in_reserves === true) reserved += w;
  }
  return total <= 0.0 ? 0.0 : (100.0 * reserved) / total;
}

/** Grade a run with the exam's translated assertions (expect_min / expect_max as in AIBenchmarkRunner._exam_evaluate). */
export function grade(id: string, run: ExamRun): Graded[] {
  return EXAM_ASSERTIONS[id].map((a) => {
    const value = a.value(run);
    const ok = (a.min === undefined || value >= a.min) && (a.max === undefined || value <= a.max);
    return { name: a.name, value, ok };
  });
}

/** Play the exam's phase with the TS AI from Godot's position (see the header). */
/** Godot's exam results and stop points (test/fixtures/godot-exam-results.json). */
const GODOT_RESULTS: { [id: string]: Obj } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'godot-exam-results.json'), 'utf8')).results;

export function runExam(path: string, data: AiData = loadAiData()): ExamRun {
  const id = examId(path);
  const spec = examSpec(path);
  const phase = Number(spec.phase);
  const trace = readTrace(`exam_${id}`);
  if (trace === null) throw new Error(`no trace fixture exam_${id}`);
  const first = (trace.rows as Obj[]).find((r) => r.kind === 'decide' && Number(r.args.phase) === phase && r.snapshot !== undefined)
    ?? (trace.rows as Obj[]).find((r) => r.snapshot !== undefined && Number(r.game_phase) === phase);
  if (first === undefined) {
    // Godot's AI made no call in the exam phase (sc01: FORMATIONS completed by the phase
    // itself): grade the first recorded state after it, as Godot graded the state then.
    const after = (trace.rows as Obj[]).find((r) => r.snapshot !== undefined);
    if (after === undefined) throw new Error(`exam_${id}: no row with a snapshot`);
    return { state: cloneValue(after.snapshot) as State, records: [], actions: [], steps: 0, stopped: '', noAiCall: true };
  }
  const state: State = cloneValue(first.snapshot) as State;
  const source = { label: `exam_${id}`, format: 'exam-trace', initialState: state, steps: [],
    rng: first.rng_test_mode_seed !== undefined && Number(first.rng_test_mode_seed) >= 0 ? { testModeSeed: Number(first.rng_test_mode_seed), counter: Number(first.rng_test_counter) } : undefined } as unknown as ReplaySource;
  const engine = engineContextFor(source, { data: { stratagems: { faction: readJson(join(GEN, 'stratagems-faction.json')), core: readJson(join(GEN, 'stratagems-core.json')) }, abilityTables: readJson(join(GEN, 'abilities-tables.json')) } as never });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  restoreGodotMemory(mem, first.mem_before);
  const loadout = nodeLoadoutContext();
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: ABILITY_EFFECTS, loadout, engine });
  const records: Obj[] = [];
  const actions: Obj[] = [];
  let decides = 0;
  const drv = new AiDriver({ engine, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout,
    onDecision: (_p, d) => { decides += 1; records.push(...((d._ai_decision_records ?? []) as Obj[])); },
    onSubmit: (a, res) => { if (res.success) actions.push(a); } });
  // Godot grades past the exam phase (godot-exam-results.json note_godot_stop): play on until
  // the TS AI has made as many decide calls as Godot's AI had made when it graded, let that
  // decision's dispatch finish, and grade. Without a recorded stop: the exam phase only.
  const stopAt = Number(GODOT_RESULTS[id]?.godot_stop?.graded_after_decides ?? 0);
  const round = Number(state.meta?.battle_round ?? 1);
  const inExamPhase = (): boolean => Number(state.meta?.phase) === phase && Number(state.meta?.battle_round ?? 1) === round;
  let steps = 0;
  let stopped = '';
  try {
    drv.start();
    let idle = 0;
    const cap = Number(spec.max_actions ?? 400);
    while (stopAt > 0 ? decides < stopAt : inExamPhase()) {
      if (drv.gameOver()) break;
      if (inExamPhase() && drv.mem.driver.currentPhaseActions >= cap) { stopped = `action cap ${cap}`; break; }
      const out = drv.step();
      steps += 1;
      if (out === 'idle') { if (++idle >= 2) { stopped = 'idle (no AI seat can act)'; break; } } else idle = 0;
      if (steps > 20000) { stopped = 'step cap'; break; }
    }
  } catch (e) {
    stopped = `${(e as Error).name}: ${(e as Error).message}`;
  }
  return { state, records, actions, steps, stopped, decides };
}
