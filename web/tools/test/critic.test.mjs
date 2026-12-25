// The LLM critic's Node collect / verify (web/tools/ai-lab/critic-collect.ts, critic-verify.ts;
// .llm/critic-web-port.md): the files and keys critic.py's later stages read (capture.gd's bundle,
// roster / terrain / mission, the AISuggestionTestCases case + its save), that the suggestion
// previews leave the played game unchanged, and that verify reloads a case and writes Godot's
// ai_case_results_current.json shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stateHash } from '@w40k/engine/replay';
import { requestDriverSuggestion } from '@w40k/ai/suggest';
import { REPO, parseBenchArgs, playBenchGame } from '../ai-lab/bench.ts';
import { sameChoice, signature } from '../ai-lab/critic-case.ts';

const WEB = join(REPO, 'web');
const BUNDLE = 'bundle:cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE_KEYS = ['id', 'player', 'phase', 'round', 'suggestion', 'action_type', 'decision_type', 'unit_name', 'unit_id', 'context', 'line_of_sight', 'options', 'options_total', 'ai_reasoning', 'case_json', 'save_path', 'seed', 'board'];
const CASE_KEYS = ['format', 'version', 'id', 'created', 'game_version', 'verdict', 'note', 'player', 'phase_name', 'round', 'difficulty', 'difficulty_level', 'focus_unit_id', 'suggestion', 'chosen_option', 'signature', 'save_file', 'source'];

test('signature: type + id fields + sorted targets + the main record choice (AISuggestionTestCases.signature)', () => {
  const d = {
    type: 'DECLARE_CHARGE', actor_unit_id: 'U_A', weapon_id: '', payload: { target_unit_ids: ['U_Z', 'U_B'] },
    _ai_decision_records: [
      { decision_type: 'proactive_stratagem', chosen_index: 0, candidates: [{ key: 'side' }] },
      { decision_type: 'charge', chosen_index: 1, candidates: [{ key: 'a' }, { pos: [10.5, 20.4] }] },
    ],
  };
  const sig = signature(d);
  assert.deepEqual(sig, { type: 'DECLARE_CHARGE', actor_unit_id: 'U_A', targets: 'U_B,U_Z', decision: 'charge', choice: 'pos:11,20' });
  assert.equal(sameChoice(sig, { ...sig }), true);
  assert.equal(sameChoice(sig, { ...sig, choice: 'pos:11,21' }), false);
  assert.equal(sameChoice(sig, { ...sig, extra: 'x' }), false);
});

test('suggestion previews leave the played game unchanged', () => {
  const a = parseBenchArgs([`--bench-fixture=${BUNDLE}`, '--bench-seed=4001', '--bench-stop-round=2']);
  const plain = playBenchGame(a);
  let n = 0;
  const probed = playBenchGame(a, { beforeStep: (_s, d) => { if (n++ % 2 === 0) requestDriverSuggestion(d); } });
  assert.ok(n > 50);
  assert.equal(probed.submitted.length, plain.submitted.length);
  assert.equal(stateHash(probed.state), stateHash(plain.state));
});

test('collect writes critic.py\'s run files; verify reloads the cases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'critic-'));
  const run = join(dir, 'run');
  const user = join(dir, 'user');
  const c = spawnSync('node', ['tools/ai-lab/critic-collect.ts', '--run-dir', run, '--user-dir', user, '--seed', '4001', '--fixture', BUNDLE, '--max-round', '1', '--max-captures', '4'], { cwd: WEB, encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const captured = Number(/CAPTURED (\d+)/.exec(c.stdout)?.[1] ?? -1);
  assert.ok(captured >= 2 && captured <= 4, c.stdout);
  for (const f of ['roster_s4001.json', 'terrain_s4001.json', 'mission_s4001.json']) assert.ok(existsSync(join(run, f)), f);
  const mission = JSON.parse(readFileSync(join(run, 'mission_s4001.json'), 'utf8'));
  assert.equal(mission['1'].disposition, 'disruption');
  assert.ok(mission['1'].card_id !== '');
  const bundles = readFileSync(join(run, 'bundles.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(bundles.length, captured);
  const cases = [];
  for (const b of bundles) {
    for (const k of BUNDLE_KEYS) assert.ok(k in b, `bundle ${b.id} lacks ${k}`);
    assert.ok(b.options.length >= 2 && b.options.filter((o) => o.chosen).length === 1, b.id);
    assert.ok(b.line_of_sight.length > 0 && b.line_of_sight.every((l) => typeof l.has_los === 'boolean'), b.id);
    assert.ok(b.board.objectives.length > 0 && b.board.units.length > 0, b.id);
    const kase = JSON.parse(readFileSync(b.case_json, 'utf8'));
    for (const k of CASE_KEYS) assert.ok(k in kase, `case ${b.id} lacks ${k}`);
    assert.equal(kase.format, 'wh40k_ai_test_case');
    assert.equal(kase.verdict, 'pending');
    assert.ok(existsSync(b.save_path));
    cases.push(b.case_json);
  }
  const ud = join(dir, 'userdata');
  const v = spawnSync('node', ['tools/ai-lab/critic-verify.ts', ...cases], { cwd: WEB, encoding: 'utf8', env: { ...process.env, AI_LAB_USERDATA: ud } });
  assert.ok(v.status === 0 || v.status === 1, v.stderr);
  const res = JSON.parse(readFileSync(join(ud, 'ai_case_results_current.json'), 'utf8'));
  assert.equal(Object.keys(res).length, captured);
  for (const b of bundles) {
    const r = res[`ai_case_${b.id}`];
    assert.ok(r && typeof r.same === 'boolean' && typeof r.now_description === 'string' && Array.isArray(r.now_options), b.id);
  }
  // The first capture of the game is the decision the AI faces on load: it reproduces.
  assert.equal(res[`ai_case_${bundles[0].id}`].same, true);
});

test('PlanSimulator start: the game from army lists / zone / layout / mission / dispositions (plan-sim-start.ts)', async () => {
  const { buildPlanSimStart, resolveArmy } = await import('../ai-lab/plan-sim-start.ts');
  assert.equal(resolveArmy('no_such_army_xyz'), null);
  assert.ok('error' in buildPlanSimStart({ army1: 'no_such_army_xyz' }));
  const s = buildPlanSimStart({ army1: 'custodes_lions', army2: 'orks', layout: '', disposition1: 'disruption', disposition2: 'purge_the_foe', layoutVariant: 2 });
  assert.ok(!('error' in s));
  const gc = s.state.meta.game_config;
  assert.equal(gc.terrain, 'disruption_vs_purge_the_foe_2');
  assert.equal(s.state.board.terrain_layout, 'disruption_vs_purge_the_foe_2');
  assert.deepEqual([gc.player1_type, gc.player2_type, gc.plan_sim, gc.deployment, gc.mission], ['AI', 'AI', true, 'hammer_anvil', 'take_and_hold']);
  assert.equal(s.state.meta.phase, 0); // Formations
  // a new game: this build's rules fixes, stamped as the web app stamps its new games (faithful: none)
  const { FIXED_DEFECT_IDS } = await import('@w40k/engine/engine');
  assert.deepEqual(s.state.meta.rules_profile, { fixed: [...FIXED_DEFECT_IDS].sort() });
  const f = buildPlanSimStart({ army1: 'custodes_lions', faithful: true });
  assert.equal(f.state.meta.rules_profile, undefined);
  const owners = new Set(Object.values(s.state.units).map((u) => u.owner));
  assert.deepEqual([...owners].sort(), [1, 2]);
  // Godot's defaults: custodes_lions mirror, hammer_anvil, take_and_hold_mirror_1; played from Formations by the bench.
  const dir = mkdtempSync(join(tmpdir(), 'critic-ps-'));
  const c = spawnSync('node', ['tools/ai-lab/critic-collect.ts', '--run-dir', join(dir, 'run'), '--user-dir', join(dir, 'user'), '--seed', '7001', '--army1', 'custodes_lions', '--layout', 'take_and_hold_mirror_1', '--max-round', '1', '--max-captures', '2'], { cwd: WEB, encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /=== seed 7001: custodes_lions vs custodes_lions \(hammer_anvil, take_and_hold_mirror_1, take_and_hold/);
  assert.match(c.stdout, /CAPTURED 2/);
  assert.ok(existsSync(join(dir, 'user', 'start_s7001.w40ksave')));
});
