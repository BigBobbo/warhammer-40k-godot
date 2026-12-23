// Tests of the Node AI-lab runner (web/tools/ai-lab, Phase 7): the drop-in for
// 40k/autoloads/AIBenchmarkRunner.gd + 40k/tests/run_ai_benchmark.sh.
//
// Equivalence with Godot, the parts that can be checked today:
//   1. EXACT PREFIX: from a recorded Godot benchmark game's kick-off (every replay
//      bundle under engine/test/fixtures/replay*, written by AIBenchmarkRunner with
//      --bench-seed), the Node runner submits Godot's actions in order with Godot's
//      state hash after each one, for as long as the engine plays (today: up to the
//      first unported rule); when a game completes, the final state hash and the
//      result's winner / VP / battle round equal Godot's (the check turns into a
//      full-game equivalence as the remaining phases land).
//   2. SCHEMA: the result has every AIBenchmarkRunner._collect_result key; the record
//      passes AIGameRecord.validate; decision batches have AIPlayer's shape.
//   1b. KICK-OFF: from the *_predeploy SAVE with the bundle's own --bench-11e /
//      --bench-dispositions / --bench-layout (one game per save fixture), the same game as
//      from the bundle's recorded kick-off (actions, state hashes, result, decision records).
//   3. CONSUMERS: run_ai_benchmark.sh's own Python aggregation and the Node port write
//      the same report JSON / MD from the same result files; tools/ai_lab/build_index.py
//      indexes a Node-made season.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { stateHash } from '@w40k/engine/replay';
import { diffRecordedAction } from '@w40k/ai/driver/replay-oracle';
import { REPO, parseBenchArgs, playBenchGame, validateRecord, writeBenchGame, vpSummary } from '../ai-lab/bench.ts';
import { buildSummary, summaryMarkdown, writeReport } from '../ai-lab/report.ts';

const ENGINE_FIX = join(REPO, 'web', 'packages', 'engine', 'test', 'fixtures');
const BUNDLES = ['replay', 'replay-astartes'].flatMap((d) => {
  const dir = join(ENGINE_FIX, d);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort().map((f) => join(dir, f)) : [];
});
const readBundle = (p) => JSON.parse(gunzipSync(readFileSync(p)).toString('utf8'));
const tmp = () => mkdtempSync(join(tmpdir(), 'ai-lab-'));

/** AIBenchmarkRunner._collect_result's keys (40k/autoloads/AIBenchmarkRunner.gd:663-690). */
const GODOT_RESULT_KEYS = ['status', 'note', 'rules', 'dispositions', 'fixture', 'seed', 'p1_profile', 'p2_profile', 'p1_plan', 'p2_plan',
  'p1_plan_name', 'p2_plan_name', 'winner', 'vp', 'vp_diff_p2_minus_p1', 'battle_round', 'actions_taken', 'wall_seconds', 'time_scale',
  'perf_seconds', 'vp_start', 'material_start', 'material_end', 'start_round', 'rollout_overrides', 'secondary_events'];

test('parseBenchArgs: the Godot flags and defaults (AIBenchmarkRunner._ready)', () => {
  const d = parseBenchArgs([]);
  assert.equal(d.fixture, 'mirror_custodes_2000_postdeploy');
  assert.equal(d.seed, -1);
  assert.equal(d.out, 'test_results/bench/result.json');
  assert.equal(d.recordOut, 'test_results/bench/result.record.json', 'the record defaults alongside the result');
  assert.equal(d.maxSeconds, 600);
  assert.equal(d.timeScale, 3);
  const a = parseBenchArgs(['--ai-benchmark', '--bench-fixture=asym_2000_postdeploy', '--bench-seed=4242', '--bench-out=test_results/bench/x_game_1.json',
    '--bench-p1-profile=p1.json', '--bench-p2-plan=plan.json', '--bench-arm=candidate', '--bench-11e', '--bench-dispositions=a,b', '--bench-difficulty=2', '--bench-stop-round=3']);
  assert.deepEqual([a.fixture, a.seed, a.recordOut, a.p1Profile, a.p2Plan, a.arm, a.bench11e, a.dispositions, a.stopRound],
    ['asym_2000_postdeploy', 4242, 'test_results/bench/x_game_1.record.json', 'p1.json', 'plan.json', 'candidate', true, 'a,b', 3]);
  assert.deepEqual(a.ignored, ['--bench-difficulty=2'], '--bench-difficulty is accepted and ignored, as in Godot');
});

test('equivalence: from every recorded Godot benchmark kick-off, the Node runner plays Godot\'s actions with Godot\'s state hashes', () => {
  assert.ok(BUNDLES.length >= 10, `replay bundles found: ${BUNDLES.length}`);
  let totalMatched = 0;
  for (const path of BUNDLES) {
    const bundle = readBundle(path);
    const recorded = bundle.actions ?? [];
    let next = 0;
    const mismatches = [];
    const check = (st, action) => {
      const rec = recorded[next];
      if (rec === undefined) mismatches.push(`#${next}: an action past Godot's ${recorded.length}: ${action.type}`);
      else {
        const diff = diffRecordedAction(action, rec.action);
        if (diff !== '') mismatches.push(`#${next} ${rec.action.type}: ${diff}`);
        const h = stateHash(st);
        if (h !== Number(rec.state_hash_after)) mismatches.push(`#${next} ${rec.action.type}: state hash ${h} vs Godot ${rec.state_hash_after}`);
      }
      next += 1;
    };
    const observer = {
      actionTaken: check,
      // Exporter 2.1.0 (records_phase_completions): an action that completed its phase inside
      // process_action (END_COMMAND, ...) is recorded with phase_completing, hashed at its
      // unrouted action_taken (as the replayer's unroutedActionTaken). Older bundles recorded nothing there.
      unroutedActionTaken: (st, action) => {
        if (recorded[next]?.phase_completing === true) check(st, action);
      },
    };
    const args = parseBenchArgs([`--bench-fixture=bundle:${path}`, '--bench-out=test_results/bench/eq.json']);
    const game = playBenchGame(args, { observer });
    const label = path.split('/').pop();
    assert.deepEqual(mismatches.slice(0, 3), [], `${label}: Node vs Godot`);
    assert.ok(next >= 10, `${label}: ${next} actions played before the engine stopped (${game.result.note})`);
    assert.equal(game.result.seed, Number(bundle.seed.bench_seed), `${label}: the recorded seed`);
    if (game.result.status === 'completed') {
      assert.equal(stateHash(game.state), Number(bundle.final_state_hash), `${label}: final state hash`);
      const g = vpSummary(bundle.final_snapshot);
      assert.deepEqual(game.result.vp, g, `${label}: VP`);
      assert.equal(game.result.battle_round, Number(bundle.final_snapshot.meta.battle_round), `${label}: battle round`);
      assert.equal(next, recorded.length, `${label}: every recorded action`);
    } else {
      // Not completed: only an unported rule may stop it (never a stall or a refused AI action).
      assert.equal(game.result.status, 'error', `${label}: ${game.result.status} ${game.result.note}`);
      assert.match(game.result.note, /^(UnportedRuleError|NotPortedError): /, `${label}: stopped by an unported rule`);
    }
    totalMatched += next;
  }
  assert.ok(totalMatched > 0);
});

test('equivalence: the 11e kick-off on a save fixture (Godot\'s own --bench-11e / --bench-dispositions / --bench-layout) = the recorded kick-off', () => {
  // Every replay bundle was played by AIBenchmarkRunner from a *_predeploy save with these flags;
  // its kick-off (_apply_bench_layout, initialize_for_game, initialize_dispositions_11e, the
  // faction stratagem reload) now runs in the Node runner. One bundle per save fixture: the game
  // played from the SAVE must be the game played from the bundle's recorded kick-off (Godot's
  // state), action for action with the same state hash after each, the same result and record;
  // and, as far as that game matches Godot's recording (the test above), Godot's hashes.
  const seen = new Set();
  let games = 0;
  let godotActions = 0;
  for (const path of BUNDLES) {
    const bundle = readBundle(path);
    const bargs = (bundle.bench_args ?? []).map(String);
    const b = parseBenchArgs(bargs);
    if (!b.bench11e || b.layout === '' || seen.has(b.fixture)) continue;
    seen.add(b.fixture);
    const trace = (argv) => {
      const t = [];
      const tap = (st, action) => t.push(`${action.type}|${stateHash(st)}`);
      const game = playBenchGame(parseBenchArgs([...argv, '--bench-out=test_results/bench/k.json']), { observer: { actionTaken: tap, unroutedActionTaken: tap } });
      return { t, game };
    };
    const flags = bargs.filter((a) => !a.startsWith('--bench-out=') && !a.startsWith('--bench-max-seconds='));
    const fromSave = trace(flags);
    const fromBundle = trace([`--bench-fixture=bundle:${path}`]);
    const label = `${path.split('/').pop()} (from ${b.fixture})`;
    assert.equal(fromSave.game.result.rules, '11e', label);
    const k = fromSave.t.findIndex((x, n) => x !== fromBundle.t[n]);
    assert.equal(k, -1, `${label}: first difference at action #${k}: save ${fromSave.t[k]} vs recorded kick-off ${fromBundle.t[k]}`);
    assert.equal(fromSave.t.length, fromBundle.t.length, `${label}: actions`);
    const strip = (r) => ({ ...r, wall_seconds: 0, fixture: '' });
    assert.deepEqual(strip(fromSave.game.result), strip(fromBundle.game.result), `${label}: result`);
    assert.deepEqual(fromSave.game.record.decisions, fromBundle.game.record.decisions, `${label}: decision records`);
    // Godot's own hashes, up to where the recorded kick-off's game leaves Godot's recording.
    const recorded = (bundle.actions ?? []).map((a) => `${a.action?.type}|${Number(a.state_hash_after)}`);
    let n = 0;
    while (n < recorded.length && n < fromSave.t.length && fromSave.t[n] === recorded[n]) n += 1;
    assert.ok(n >= 100, `${label}: ${n} actions equal to Godot's recording`);
    godotActions += n;
    games += 1;
  }
  assert.ok(games >= 10, `save fixtures covered: ${games}`);
  assert.ok(godotActions > 0);
});

test('schema: the result has every _collect_result key, the record passes AIGameRecord.validate, decision batches have AIPlayer\'s shape', () => {
  const path = BUNDLES[0];
  const ud = tmp();
  process.env.AI_LAB_USERDATA = ud;
  try {
    const args = parseBenchArgs([`--bench-fixture=bundle:${path}`, '--bench-out=test_results/bench/s_game_1.json', '--bench-arm=baseline', '--bench-git-sha=abc1234']);
    const game = playBenchGame(args);
    for (const k of GODOT_RESULT_KEYS) assert.ok(Object.hasOwn(game.result, k), `result.${k}`);
    assert.deepEqual(Object.keys(game.result.vp), ['player1', 'player2']);
    assert.deepEqual(Object.keys(game.result.vp.player1), ['total', 'primary', 'secondary'], 'MissionManager.get_vp_summary shape');
    assert.deepEqual(validateRecord(game.record), []);
    assert.equal(game.record.schema, 'wh40k_ai_game_record');
    assert.equal(game.record.schema_version, 1);
    assert.equal(game.record.game_id, 's_game_1');
    assert.equal(game.record.outcome, game.result, 'outcome = the result verbatim');
    assert.equal(game.record.provenance.arm, 'baseline');
    assert.equal(game.record.provenance.git_sha, 'abc1234');
    assert.match(game.record.provenance.fixture_sha256, /^[0-9a-f]{64}$/);
    assert.ok(game.record.decisions.length > 0, 'decision batches recorded');
    for (const b of game.record.decisions) {
      assert.deepEqual(Object.keys(b), ['round', 'phase_name', 'player', 'records', 'thinking_steps', 'actions'], 'AIPlayer.gd:2353 batch keys');
      assert.ok(b.records.length > 0);
      for (const r of b.records) assert.ok(Object.hasOwn(r, 'decision_type') && Object.hasOwn(r, 'candidates') && Object.hasOwn(r, 'chosen_index'));
    }
    assert.equal(game.record.decision_batches_total, game.record.decisions.length);
    assert.equal(game.record.decision_batches_dropped, 0);
    assert.equal(game.result.actions_taken, game.record.action_log.length, 'actions_taken = _action_log.size()');
    // _append_action_log's shape; record_window_stratagem_use's entries add stratagem_id / window_id (AIPlayer.gd:756-763).
    for (const e of game.record.action_log) {
      const keys = e.action_type === 'USE_WINDOW_STRATAGEM' ? ['phase', 'action_type', 'description', 'player', 'stratagem_id', 'window_id'] : ['phase', 'action_type', 'description', 'player'];
      assert.deepEqual(Object.keys(e), keys);
    }
    const { resultPath, recordPath } = writeBenchGame(args, game);
    assert.equal(resultPath, join(ud, 'test_results', 'bench', 's_game_1.json'), 'user:// = the user-data dir');
    assert.equal(recordPath, join(ud, 'test_results', 'bench', 's_game_1.record.json'));
    assert.deepEqual(JSON.parse(readFileSync(resultPath, 'utf8')), JSON.parse(JSON.stringify(game.result)));
  } finally {
    delete process.env.AI_LAB_USERDATA;
  }
});

test('set-up errors are fatal and named (AIBenchmarkRunner._finish_with_error)', () => {
  const play = (...flags) => playBenchGame(parseBenchArgs(['--bench-out=test_results/bench/e.json', ...flags]));
  let g = play('--bench-fixture=no_such_fixture', '--bench-seed=1');
  assert.deepEqual([g.result.status, g.exitCode], ['error', 2]);
  assert.match(g.result.note, /fixture load failed: no_such_fixture/);
  assert.deepEqual(Object.keys(g.result), ['status', 'note', 'fixture', 'seed'], 'the minimal error dict');
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', '--bench-11e', '--bench-layout=take_and_hold_mirror_1');
  assert.match(g.result.note, /--bench-layout needs a predeploy fixture; U_\S+ has placed models/, '_apply_bench_layout on placed models');
  g = play('--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=1', '--bench-layout=no_such_layout');
  assert.match(g.result.note, /--bench-layout: unknown 11e layout 'no_such_layout'/);
  g = play('--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=1', '--bench-layout=take_and_hold_mirror_1', '--bench-deployment=no_such_deployment');
  assert.match(g.result.note, /--bench-deployment: unknown deployment type 'no_such_deployment'/);
  g = play('--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=1', '--bench-dispositions=take_and_hold');
  assert.match(g.result.note, /bad --bench-dispositions: take_and_hold/);
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', '--bench-p1-profile=missing/profile.json');
  assert.match(g.result.note, /profile for P1 could not be resolved/);
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy');
  assert.match(g.result.note, /needs --bench-seed/);
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', '--bench-override=/no/such/override.json');
  assert.match(g.result.note, /--bench-override: \/no\/such\/override.json is not a JSON array/, 'AIBenchmarkRunner._kick_off: an unreadable override is fatal');
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', '--bench-p1-ai=V0');
  assert.match(g.result.note, /AI version for P1 could not be loaded: V0 \(not found\)/, 'AIBenchmarkRunner._kick_off: a seat version that cannot be loaded is fatal');
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', `--bench-p2-ai=${tmp()}`);
  assert.match(g.result.note, /AI version for P2 could not be loaded: .* \(no decide.ts in it/, 'a directory that is not a copy of @w40k/ai: fatal');
  g = play('--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=1', '--exam=x.json');
  assert.match(g.result.note, /not supported by the Node runner yet: --exam=x.json/, 'B4 exams asked for and not honoured: fatal');
  assert.deepEqual(validateRecord(g.record), [], 'an errored game still writes a valid record');
});

test('a save fixture plays from its loaded state (both seats AI, profiles inline in the record)', () => {
  const dir = tmp();
  const prof = join(dir, 'p1.json');
  writeFileSync(prof, JSON.stringify({ format: 'wh40k_ai_profile', version: 1, name: 't', parameters: { WEIGHT_CONTESTED_OBJ: 9.0 }, rules: [] }));
  // The pre-deployment fixture: the AI deploys its own army (a post-deployment one starts at
  // round 1 Command, where today's engine stops at once on the unported 11e primary missions).
  const g = playBenchGame(parseBenchArgs(['--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=1001', '--bench-out=test_results/bench/f.json', `--bench-p1-profile=${prof}`]));
  assert.ok(['completed', 'error'].includes(g.result.status), `${g.result.status}: ${g.result.note}`);
  if (g.result.status !== 'completed') assert.match(g.result.note, /^(UnportedRuleError|NotPortedError): /, `only an unported rule stops it: ${g.result.note}`);
  assert.ok(g.result.actions_taken > 0, `actions: ${g.result.actions_taken} (${g.result.note})`);
  assert.ok(g.record.decisions.length > 0, 'deployment decision batches');
  assert.equal(g.record.provenance.p1_profile.inline.parameters.WEIGHT_CONTESTED_OBJ, 9.0, 'the profile inline in the provenance');
  assert.equal(g.record.provenance.fixture, 'mirror_custodes_2000_predeploy');
  assert.ok(g.record.provenance.fixture_path.endsWith('mirror_custodes_2000_predeploy.w40ksave'));
});

test('plan-game.ts (the LLM commander on Node): a SNAPSHOT per commanded round, the PLAN reaches the AI, VERIFY counts it', () => {
  const ud = tmp();
  const plan = { name: 't', earmarks: [{ unit: 'U_CUSTODIAN_GUARD_A', verb: 'HOLD_OBJECTIVE', target: 'obj_center' }, { unit: 'U_ALLARUS_CUSTODIANS_A', verb: 'PUSH_CENTER' }] };
  const r = spawnSync('node', [join(REPO, 'web', 'tools', 'ai-lab', 'plan-game.ts'), '--command-seat=1', '--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=5001',
    '--bench-11e', '--bench-layout=take_and_hold_mirror_1', '--bench-dispositions=take_and_hold,take_and_hold', '--bench-out=test_results/bench/pg.json'],
  { input: `PLAN ${JSON.stringify(plan)}\n`.repeat(6), env: { ...process.env, AI_LAB_USERDATA: ud }, encoding: 'utf8', maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const snaps = lines.filter((l) => l.startsWith('SNAPSHOT ')).map((l) => JSON.parse(l.slice(9)));
  assert.deepEqual(snaps.map((s) => s.round), [1, 2, 3, 4, 5], 'one snapshot per battle round');
  for (const s of snaps) {
    assert.deepEqual(Object.keys(s), ['round', 'phase', 'active_player', 'vp', 'cp', 'objectives', 'units'], 'snapshot.gd keys');
    assert.equal(s.phase, 'COMMAND');
    assert.equal(s.active_player, 1);
    assert.ok(s.objectives.length > 0 && s.units.length > 0);
  }
  const verify = JSON.parse(lines.find((l) => l.startsWith('VERIFY ')).slice(7));
  assert.ok(verify.with_earmark > 0 && verify.bias_terms > 0, `the plan's earmarks reach the movement decisions: ${JSON.stringify(verify)}`);
  assert.deepEqual(verify.rounds_commanded, [1, 2, 3, 4, 5]);
});

test('loop_match.ts (the AI loops on Node): the GAME: line is the result file\'s', () => {
  const ud = tmp();
  const r = spawnSync('node', [join(REPO, 'tools', 'ai_lab', 'loop_match.ts'), '--bench-fixture=mirror_custodes_2000_predeploy', '--bench-seed=5002',
    '--bench-11e', '--bench-layout=take_and_hold_mirror_1', `--log=${join(ud, 'm.log')}`], { env: { ...process.env, AI_LAB_USERDATA: ud }, encoding: 'utf8', maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  const game = r.stdout.trim().split('\n').pop();
  const res = JSON.parse(readFileSync(join(ud, 'test_results', 'bench', 'loop_5002.json'), 'utf8'));
  const w = res.winner === 1 ? 'P1' : res.winner === 2 ? 'P2' : 'DRAW';
  assert.match(game, new RegExp(`^GAME: winner=${w} p1_vp=${res.vp.player1.total} p2_vp=${res.vp.player2.total} kills=\\d+ p1_secondaries=\\d+ p2_secondaries=\\d+$`));
  assert.ok(readFileSync(join(ud, 'm.log'), 'utf8').trimEnd().endsWith(game), 'the log ends with the GAME line');
});

test('--bench-override: the rollout override forces the decision, is marked used and is reported (AIDecisionMaker ROLLOUT)', () => {
  const dir = tmp();
  const ov = join(dir, 'override.json');
  // critic case s7454 (round 3, P2 Movement): Gamma advances to the centre instead of flipping obj_nml_1 alone.
  writeFileSync(ov, JSON.stringify([{ kind: 'move', unit: 'U_CUSTODIAN_GUARD_C_P2', objective: 'obj_center', mode: 'advance', round: 3, player: 2 }]));
  const run = (extra) => playBenchGame(parseBenchArgs(['--bench-fixture=critic_lone_flip_s7454_r3', '--bench-seed=5001', '--bench-stop-round=4', '--bench-out=test_results/bench/ro.json', ...extra]));
  const a = run([]);
  const b = run([`--bench-override=${ov}`]);
  assert.deepEqual(a.result.rollout_overrides, [], 'none armed: [] (AIDecisionMaker._rollout_overrides)');
  assert.equal(b.result.status, 'completed', b.result.note);
  assert.equal(b.result.rollout_overrides.length, 1);
  assert.equal(b.result.rollout_overrides[0].used, true, 'the override fired');
  const gamma = (g) => g.record.action_log.find((e) => e.player === 2 && String(e.description).startsWith('Custodian Guard Sodality Gamma'));
  assert.match(gamma(b).description, /obj_center/, `B: ${gamma(b).description}`);
  assert.doesNotMatch(gamma(a).description, /obj_center/, `A (the AI's own choice): ${gamma(a).description}`);
});

test('postdeploy save start = the Godot game (the saved Command phase entered twice; Rapid Ingress in the action log)', () => {
  // Godot reference: AIBenchmarkRunner at d3ed05750, mirror_custodes_2000_postdeploy --bench-11e
  // (tools/ai_lab/ai_versions.py run, AI_LAB_RUNNER=godot): action log fingerprint
  // sha256(JSON of {phase, action_type, description, player}), length and VP margin per seed.
  // Main._ready restores the saved COMMAND phase (a CommandPhase node: make_rng()), then
  // _kick_off transitions to it again; one entry left the dice one RNG behind from round 1
  // (the first advance roll 3, Godot's 4). The AI's Rapid Ingress USE + placement
  // (_execute_rapid_ingress_sequence's _append_action_log) were missing from the log.
  const godot = { 9101: [712, -28, '5b1f0dd82db5d57a49fae1a1cbebc2a4f91dfcf801df033aee96acdb7daac45b'], 9102: [683, 16, '006cf91d56ebb1415e983c2b748065f3fcabe0778deb106eddbbdb5c25519941'] };
  for (const [seed, [n, margin, sha]] of Object.entries(godot)) {
    const g = playBenchGame(parseBenchArgs(['--bench-fixture=mirror_custodes_2000_postdeploy', `--bench-seed=${seed}`, '--bench-11e', `--bench-out=test_results/bench/postdeploy_${seed}.json`]));
    assert.equal(g.result.status, 'completed', g.result.note);
    const al = g.record.action_log;
    if (seed === '9101') {
      assert.deepEqual(al[9], { phase: 7, action_type: 'USE_COMMAND_REROLL', description: 'AI uses Command Re-roll on advance_roll', player: 1 }, 'the re-roll on the advance Godot rolled 2');
      assert.deepEqual(al.slice(109, 111).map((e) => e.action_type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
    }
    assert.equal(al.length, n, `seed ${seed}: actions`);
    assert.equal(g.result.vp_diff_p2_minus_p1 ?? g.record.outcome.vp_diff_p2_minus_p1, margin, `seed ${seed}: margin`);
    const fp = createHash('sha256').update(JSON.stringify(al.map((e) => ({ phase: e.phase, action_type: e.action_type, description: e.description, player: e.player })))).digest('hex');
    assert.equal(fp, sha, `seed ${seed}: the action log is Godot's`);
  }
});

test('AB-SEAT --bench-p2-ai: P2 decides with the copy (decide + window stratagems, never for P1); a copy of the current code plays the same game', () => {
  // A copy of @w40k/ai's src under ai_versions/ (gitignored; the copy's bare imports resolve to
  // the current engine, as ai_versions.py extract lays it out), instrumented to count its calls.
  const dir = join(REPO, 'web', 'tools', 'ai-lab', 'ai_versions', `_test_${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(REPO, 'web', 'packages', 'ai', 'src'), join(dir, 'src'), { recursive: true });
  try {
    const dec = join(dir, 'src', 'decide.ts');
    const head = 'export function decide(c: AiContext, phase: number, snapshot: Dict, available: readonly Dict[], player: number): Dict {';
    const src = readFileSync(dec, 'utf8');
    assert.ok(src.includes(head), 'decide() signature');
    writeFileSync(dec, src.replace(head, `${head}\n  const g = globalThis as { abSeat?: number[] }; (g.abSeat ??= []).push(player);`));
    const win = join(dir, 'src', 'reactive', 'window.ts');
    const whead = 'codexAi: WindowCodexAi = defaultWindowCodexAi()): Dict {';
    const wsrc = readFileSync(win, 'utf8');
    assert.ok(wsrc.includes(whead), 'decideWindowStratagem() signature');
    writeFileSync(win, wsrc.replace(whead, `${whead}\n  const g = globalThis as { abSeatWin?: number[] }; (g.abSeatWin ??= []).push(player);`));
    const run = (extra) => playBenchGame(parseBenchArgs(['--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=9101', '--bench-11e', '--bench-stop-round=2', '--bench-out=test_results/bench/abseat.json', ...extra]));
    const base = run([]);
    assert.equal(globalThis.abSeat, undefined, 'no seat version: the copy is never called');
    const lines = [];
    const seat = playBenchGame(parseBenchArgs(['--bench-fixture=mirror_custodes_2000_postdeploy', '--bench-seed=9101', '--bench-11e', '--bench-stop-round=2', '--bench-out=test_results/bench/abseat.json', `--bench-p2-ai=${dir}`]), { log: (m) => lines.push(m) });
    assert.equal(seat.result.status, 'completed', seat.result.note);
    assert.ok(lines.some((l) => l === `AIPlayer: AB-SEAT P2 plays with ${join(dir, 'src')}`), 'AIPlayer.set_seat_decision_maker log line');
    assert.ok(globalThis.abSeat.length > 50, `P2's decisions go through the copy (${globalThis.abSeat.length})`);
    assert.deepEqual([...new Set(globalThis.abSeat)], [2], 'only P2 decides with the copy');
    assert.ok((globalThis.abSeatWin ?? []).length > 0, "P2's window stratagem decisions go through the copy (BasePhase._ai_dm / AIPlayer._dm)");
    assert.deepEqual([...new Set(globalThis.abSeatWin)], [2]);
    assert.deepEqual(seat.record.action_log, base.record.action_log, 'the same code in a copy (own memory, RNG seeded with the game seed) plays the same game');
    assert.deepEqual(seat.result.final_vp ?? null, base.result.final_vp ?? null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    delete globalThis.abSeat;
    delete globalThis.abSeatWin;
  }
});

/** run_ai_benchmark.sh's embedded aggregation (its python3 heredoc), run as written. */
function godotAggregator() {
  const sh = readFileSync(join(REPO, '40k', 'tests', 'run_ai_benchmark.sh'), 'utf8');
  const m = /<<'PYEOF'\n([\s\S]*?)\nPYEOF/.exec(sh);
  assert.ok(m !== null, 'the Python aggregation in run_ai_benchmark.sh');
  return m[1];
}

const hasPython = spawnSync('python3', ['--version']).status === 0;

test('report: the Node aggregation writes the same JSON and MD as run_ai_benchmark.sh\'s Python', { skip: !hasPython && 'python3 not installed' }, () => {
  const dir = tmp();
  const games = [
    { status: 'completed', winner: 1, vp: { player1: { total: 45 }, player2: { total: 30 } }, vp_diff_p2_minus_p1: -15, seed: 1001, battle_round: 5, actions_taken: 812, wall_seconds: 41.27, note: '' },
    { status: 'completed', winner: 2, vp: { player1: { total: 20 }, player2: { total: 33 } }, vp_diff_p2_minus_p1: 13, seed: 1002, battle_round: 5, actions_taken: 790, wall_seconds: 39.95, note: '' },
    { status: 'stalled', winner: 0, vp: { player1: { total: 5 }, player2: { total: 5 } }, vp_diff_p2_minus_p1: 0, seed: 1003, battle_round: 2, actions_taken: 120, wall_seconds: 12.0, note: 'no progress' },
    { status: 'completed', winner: 0, vp: { player1: { total: 10 }, player2: { total: 10 } }, vp_diff_p2_minus_p1: 0, seed: 1004, battle_round: 5, actions_taken: 701, wall_seconds: 30.05, note: '' },
  ];
  const paths = games.map((g, i) => { const p = join(dir, `g${i}.json`); writeFileSync(p, JSON.stringify(g, null, 2)); return p; });
  paths.push(join(dir, 'missing.json'));
  const py = join(dir, 'agg.py');
  writeFileSync(py, godotAggregator());
  execFileSync('python3', [py, join(dir, 'godot_report'), ...paths], { stdio: 'pipe' });
  writeReport(join(dir, 'node_report'), paths);
  const gj = JSON.parse(readFileSync(join(dir, 'godot_report.json'), 'utf8'));
  const nj = JSON.parse(readFileSync(join(dir, 'node_report.json'), 'utf8'));
  // The missing file's note is the Python / Node exception text: compare it by kind.
  gj.per_game.at(-1).note = nj.per_game.at(-1).note = '<io error>';
  assert.deepEqual(nj, gj);
  const strip = (s) => s.split('\n').filter((l) => !l.startsWith('| None | missing'));
  assert.deepEqual(strip(readFileSync(join(dir, 'node_report.md'), 'utf8')), strip(readFileSync(join(dir, 'godot_report.md'), 'utf8')), 'the MD report, line for line');
  // And the JSON text itself (Python floats keep their '.0').
  const raw = (p) => readFileSync(p, 'utf8').replace(/"note": "[^"]*No such file[^"]*"|"note": "ENOENT[^"]*"/g, '"note": "<io error>"');
  assert.equal(raw(join(dir, 'node_report.json')), raw(join(dir, 'godot_report.json')));
  assert.deepEqual(summaryMarkdown(buildSummary(games)).slice(0, 5), strip(readFileSync(join(dir, 'godot_report.md'), 'utf8')).slice(0, 5).map((l) => l.replace('Games: 5 (completed 3, stalled/error 2)', 'Games: 4 (completed 3, stalled/error 1)')));
});

test('consumers: tools/ai_lab/build_index.py indexes a Node-made season', { skip: !hasPython && 'python3 not installed' }, () => {
  const season = tmp();
  const ud = tmp();
  process.env.AI_LAB_USERDATA = ud;
  try {
    for (const [i, path] of BUNDLES.slice(0, 2).entries()) {
      const args = parseBenchArgs([`--bench-fixture=bundle:${path}`, `--bench-out=test_results/bench/n_game_${i + 1}.json`, '--bench-arm=baseline']);
      const g = playBenchGame(args);
      writeFileSync(join(season, `n_game_${i + 1}.record.json.gz`), gzipSync(JSON.stringify(g.record)));
    }
  } finally {
    delete process.env.AI_LAB_USERDATA;
  }
  mkdirSync(join(season, '_index'), { recursive: true });
  const out = execFileSync('python3', [join(REPO, 'tools', 'ai_lab', 'build_index.py'), season], { encoding: 'utf8' });
  assert.match(out, /records found: 2\s+skipped: 0/, out);
  assert.match(out, /games\s+2 rows/, out);
  const m = /decisions\s+(\d+) rows/.exec(out);
  assert.ok(m !== null && Number(m[1]) > 0, out);
});
