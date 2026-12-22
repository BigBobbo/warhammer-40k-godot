// Shooting AI parity (session AI1, Phase 4.1) against Godot's own decisions:
// every call AIPlayer made into the decision maker for the SHOOTING phase
// (decide), and every stratagem window it answered (decide_window_stratagem:
// FIRE OVERWATCH at movement_phase_end, declines), in the codex-free recorded
// games, reproduced bit-exact by the TS AI on Godot's state at that point
// (test/support/ai-trace-oracle.ts; traces from
// 40k/tools/parity/export_ai_decision_trace.gd re-playing the bundle's game,
// whose hashes match the bundle action by action). The AI layer makes no RNG
// draw in shooting; the AI stream is restored from Godot's state anyway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { TRACE_DIR, runTraceOracle, type TraceOracleResult } from './support/ai-trace-oracle.ts';
import { loadAiData } from './support/setup-oracle.ts';

const data = loadAiData();
const traced = readdirSync(TRACE_DIR).filter((f) => f.endsWith('.json.gz') && f.startsWith('cf_')).sort();
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- decision records are untyped JSON

// One run per (file, memory mode) for the whole file (each replays a game).
const runs = new Map<string, TraceOracleResult>();
function run(file: string, memory: 'row' | 'segment' = 'row'): TraceOracleResult {
  const k = `${file}|${memory}`;
  if (!runs.has(k)) runs.set(k, runTraceOracle(file, data, { memory }));
  return runs.get(k)!;
}

const fmt = (r: TraceOracleResult) => r.checks.filter((c) => !c.ok).map((c) => `#${c.seq} ${c.kind} a${c.actionIndex} ${c.type}: ${c.detail}`);

test('the codex-free games all have a Godot AI trace', () => {
  for (const g of ['cf_g01', 'cf_g02', 'cf_g06', 'cf_g08']) assert.ok(traced.some((f) => f.startsWith(g)), `no trace for ${g}`);
});

for (const file of traced) {
  test(`shooting decisions + stratagem windows match Godot (memory restored per call): ${file}`, () => {
    const r = run(file, 'row');
    assert.equal(r.stopped, null, r.stopped ?? '');
    assert.deepEqual(r.skipped, []);
    assert.deepEqual(fmt(r), []);
    const shoots = r.checks.filter((c) => c.type === 'SHOOT');
    assert.ok(shoots.length >= 15, `only ${shoots.length} SHOOT decisions checked`);
    // Every decision that became a recorded action equals it (the bundle's actions are the AI's choices).
    const vs = r.checks.filter((c) => c.vsBundle !== '-');
    assert.ok(vs.length >= shoots.length);
    assert.deepEqual(vs.filter((c) => c.vsBundle !== '').map((c) => `#${c.seq} a${c.actionIndex}: ${c.vsBundle}`), []);
  });

  test(`shooting phase segments carry the TS memory exactly (plan, grenade flag, AI RNG state): ${file}`, () => {
    const r = run(file, 'segment');
    assert.equal(r.stopped, null, r.stopped ?? '');
    assert.deepEqual(fmt(r), []);
    assert.deepEqual(r.checks.filter((c) => c.memDrift !== '').map((c) => `#${c.seq}: ${c.memDrift}`), []);
  });
}

test('the oracle covers the shooting decision kinds of the codex-free games', () => {
  const kinds = new Set<string>();
  for (const file of traced) for (const c of run(file).checks) kinds.add(c.type);
  for (const k of ['SHOOT', 'SKIP_UNIT', 'END_SHOOTING', 'USE_GRENADE_STRATAGEM', 'PERFORM_SECONDARY_ACTION', 'fire_overwatch_11e', 'decline']) assert.ok(kinds.has(k), `no ${k} decision in the traces`);
});

test('negative control: a different target-value weight changes Godot-matching decisions', () => {
  const file = traced.find((f) => f.startsWith('cf_g01'))!;
  const r = runTraceOracle(file, data, { memory: 'row', perturb: (m) => m.config.configOverrides.set('MACRO_POINTS_WEIGHT', 0.5) });
  assert.ok(r.checks.some((c) => !c.ok), 'perturbed weights still matched every decision');
});

// The AI exams that cover shooting (40k/tests/exams: sh02, aspirational sh01;
// the other 11 are deployment / movement / charge / command / scouting): Godot
// ran each exam's setup and phase with the trace exporter (--trace-snapshot-always),
// so every shooting decision is checked on Godot's post-setup state, then the
// exam's own assertion is evaluated on the TS decision records. The exams run
// on codex fixtures (Custodes): their stratagem windows offer Custodes ka'tah
// (codex, not ported: NotPortedError U), so only the decide rows are checked.
function examRecords(r: TraceOracleResult): { [k: string]: any }[] {
  return r.decisions.flatMap((d) => (d._ai_decision_records ?? []) as { [k: string]: any }[]);
}

test('exam sh02_shooting_weighs_alternatives: decisions match Godot and the exam passes on the TS records', () => {
  const r = runTraceOracle('exam_sh02_shooting_weighs_alternatives', data, { memory: 'row', kinds: [] });
  assert.equal(r.stopped, null, r.stopped ?? '');
  assert.deepEqual(fmt(r), []);
  assert.ok(r.checks.some((c) => c.type === 'SHOOT'));
  // assert "at least one shooting record weighed 2+ targets with different scores" (expect_min 1)
  const n = examRecords(r).filter((rec) => rec.decision_type === 'shooting' && rec.candidates.length >= 2
    && Math.max(...rec.candidates.map((c: { score: number }) => c.score)) - Math.min(...rec.candidates.map((c: { score: number }) => c.score)) > 0.0001).length;
  assert.ok(n >= 1, `got ${n}`);
});

test('exam sh01_finish_the_wounded_target (aspirational): decisions match Godot; the TS AI aims at the wounded character as Godot did', () => {
  const r = runTraceOracle('exam_sh01_finish_the_wounded_target', data, { memory: 'row', kinds: [] });
  assert.equal(r.stopped, null, r.stopped ?? '');
  assert.deepEqual(fmt(r), []);
  // assert "a weapon was aimed at the wounded character" (expect_min 1). Godot's
  // run of this exam (2026-12-22, commit of the traces) PASSED it.
  const n = examRecords(r).filter((rec) => rec.decision_type === 'shooting' && rec.chosen_index >= 0
    && rec.candidates[rec.chosen_index]?.target_unit_id === 'U_BLADE_CHAMPION_A_P2').length;
  assert.ok(n >= 1, `got ${n}`);
});

// Codex games (Orks / Custodes): the same traces, slimmed with --windows=phase
// (the stratagem windows opened in the Shooting phase and FIRE OVERWATCH at
// movement_phase_end; the other phases' windows are their sessions' slices).
// Every SHOOTING decision and every kept window answer must match: ka'tah
// (CustodesKatah.ai_pick), the Ork shooting stratagems (OrkCodexShooting.ai_score)
// and the Custodes ability cards (CustodesAbilities.ai_score) are ported.
const codexTraced = readdirSync(TRACE_DIR).filter((f) => /^g\d/.test(f)).sort();
for (const file of codexTraced) {
  test(`codex game: shooting decisions and shooting / overwatch windows match Godot: ${file}`, () => {
    const r = runTraceOracle(file, data, { memory: 'row' });
    assert.equal(r.stopped, null, r.stopped ?? '');
    assert.deepEqual(r.skipped, []);
    const dec = r.checks.filter((c) => c.kind === 'decide');
    assert.ok(dec.length >= 30, `only ${dec.length} shooting decisions`);
    assert.deepEqual(dec.filter((c) => !c.ok).map((c) => `#${c.seq} ${c.type}: ${c.detail}`), []);
    assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => `#${c.seq} ${c.window}: ${c.detail}`), []);
    assert.deepEqual(dec.filter((c) => c.vsBundle !== '-' && c.vsBundle !== '').map((c) => `#${c.seq} a${c.actionIndex}: ${c.vsBundle}`), []);
  });
}
