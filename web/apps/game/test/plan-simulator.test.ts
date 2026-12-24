// plans/simulator-model.ts (PlanSimulator.gd's config, results and build_summary) and plans/sim-scenario.ts (the
// AI-vs-AI play-out with a plan per seat) run in-process on a real new game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNewGame } from '@w40k/board/setup';
import { playOut } from '@w40k/sim';
import type { PlayoutResult } from '@w40k/sim';
import { DRIVER } from '@w40k/sim/ai-game-browser';
import { listPlanEntries, memoryPlanFiles } from '@w40k/ai/plans/store';
import { createPlanSimScenario } from '../src/plans/sim-scenario.ts';
import { buildSummary, estimateText, gameResult, mean, normaliseSim, planAdherence, resultRow, sd, simGameConfig, simPlanOptions, statusOf } from '../src/plans/simulator-model.ts';
import type { SimGameResult } from '../src/plans/simulator-model.ts';
import { aiData, armyText, setupTables } from './support/tables.ts';

const GRIP = 'res://data/ai_plans/orks_free_grab_grip_hammer_anvil.json';

test('normaliseSim = PlanSimulator._normalise (defaults, "" plan = none, games clamped 1..20)', () => {
  const c = normaliseSim({ army1: 'recon_stomps' });
  assert.deepEqual(c, { zone_id: 'hammer_anvil', layout_id: '', mission_id: 'take_and_hold', army1: 'recon_stomps', army2: 'recon_stomps', disposition1: '', disposition2: '', plan1: 'none', plan2: 'none', games: 5, seed_base: 1000 });
  assert.equal(normaliseSim({ games: 0 }).games, 1);
  assert.equal(normaliseSim({ games: 99 }).games, 20);
  assert.equal(normaliseSim({ plan1: GRIP, plan2: '' }).plan1, GRIP);
  assert.deepEqual(simGameConfig(normaliseSim({ plan2: GRIP })), { player1_type: 'AI', player2_type: 'AI', player1_plan: 'none', player2_plan: GRIP, plan_sim: true, ai_speed: 0 });
});

test('simPlanOptions: None first, then the army\'s plans, another zone flagged', () => {
  const opts = simPlanOptions(listPlanEntries(aiData(), memoryPlanFiles()), 'recon_stomps', 'hammer_anvil');
  assert.deepEqual(opts.map((o) => o.label), ['None (no plan)', 'Orks — Da Free-Grab Grip', 'Orks — Recon Stomps on Crucible  [crucible_of_battle]', 'Orks — Recon Stomps on Hammer and Anvil']);
  assert.equal(opts[0].value, 'none');
  assert.deepEqual(simPlanOptions(listPlanEntries(aiData(), memoryPlanFiles()), 'adeptus_custodes', 'hammer_anvil').map((o) => o.value), ['none']);
});

function fakeResult(over: Partial<PlayoutResult>): PlayoutResult {
  return { index: 0, seed: 1000, stop: 'game_end', ended: true, winner: 0, vp: [0, 0], kills: [0, 0], losses: [0, 0], modelsLost: [0, 0], pointsLost: [0, 0], destroyed: [], round: 5, phase: 0, actions: 100, rejected: 0, ...over };
}

test('gameResult / buildSummary / resultRow = _collect_result / build_summary / _add_result_row', () => {
  assert.equal(statusOf('game_end'), 'completed');
  assert.equal(statusOf('stuck'), 'stalled');
  assert.equal(statusOf('max_actions'), 'timeout');
  assert.equal(statusOf('error'), 'error');
  const trace = [
    { player: 2, action: { type: 'DEPLOY_UNIT', _ai_description: "Deployed Mek from plan 'Grip'" } },
    { player: 2, action: { type: 'PLACE_IN_RESERVES', _ai_description: "Held X in strategic reserves from plan 'Grip' (arrives round 2)" } },
    { player: 2, action: { type: 'DECLARE_RESERVES', _ai_description: "Held Y in deep strike from plan 'Grip' (arrives round 2)" } },
    { player: 1, action: { type: 'DEPLOY_UNIT', _ai_description: 'Deploy Boyz (terrain-aware)' } },
  ];
  assert.deepEqual(planAdherence(trace), { 1: 0, 2: 2 }, 'deployment decisions only (formations declarations are not counted)');
  const rs: SimGameResult[] = [
    gameResult(fakeResult({ seed: 1000, vp: [60, 40], trace: trace as never }), 0, 30),
    gameResult(fakeResult({ seed: 1001, vp: [35, 50] }), 1, 50),
    gameResult(fakeResult({ seed: 1002, vp: [45, 45] }), 2, 40),
    gameResult(fakeResult({ seed: 1003, vp: [10, 0], stop: 'stuck' }), 3, 20),
  ];
  assert.equal(rs[0].winner, 1);
  assert.equal(rs[0].margin, 20);
  assert.equal(rs[0].plan_adherence_p2, 2);
  assert.equal(rs[0].headline, 'P1 60 - 40 P2 (round 5)');
  assert.equal(rs[2].winner, 0);
  assert.equal(rs[3].status, 'stalled');
  const s = buildSummary(normaliseSim({ army1: 'a', army2: 'b', games: 5 }), rs, { 1: '(no plan)', 2: 'Grip' }, true);
  assert.equal(s.games_run, 4);
  assert.equal(s.games_completed, 3);
  assert.deepEqual([s.wins_p1, s.wins_p2, s.draws, s.stalls, s.timeouts], [1, 1, 1, 1, 0]);
  assert.equal(s.mean_margin, (20 - 15 + 0) / 3);
  assert.equal(s.sd_margin, sd([20, -15, 0]));
  assert.equal(s.mean_seconds_per_game, 35);
  assert.equal(s.headline, 'P1 1 - 1 P2 (1 draw(s)) over 3 completed game(s), mean margin +1.7 ± 14.3');
  assert.equal(sd([5]), 0, 'one sample: 0, not a made-up spread');
  assert.equal(mean([]), 0);
  assert.deepEqual(resultRow(rs[0]), { cells: ['1', '1000', 'Player 1', '60 - 40', '5', '0 / 2', '30.0'], failed: false });
  assert.deepEqual(resultRow(rs[3]).cells.slice(0, 3), ['4', '1003', 'Player 1 (stalled)']);
  assert.equal(resultRow(rs[3]).failed, true);
  assert.match(estimateText([], 5, true), /^Time left is unknown until the first game finishes/);
  assert.match(estimateText([], 8, false), /^8 games is a long run/);
  assert.equal(estimateText([], 5, false), '');
  assert.equal(estimateText(rs.slice(0, 2), 5, true), 'Measured 40s per game — about 2 minutes left for the remaining 3.');
  assert.equal(estimateText(rs, 4, false), 'Measured 35s per game.');
});

test('the plan-sim scenario: a new AI-vs-AI game where seat 2 deploys from its plan and seat 1 (None) from the formula', async () => {
  const T = setupTables();
  const cfg = normaliseSim({ army1: 'recon_stomps', army2: 'recon_stomps', plan1: 'none', plan2: GRIP, zone_id: 'hammer_anvil', layout_id: 'take_and_hold_mirror_1', games: 1 });
  const { state } = buildNewGame(T, { armies: { 1: { name: 'recon_stomps', text: armyText('recon_stomps') }, 2: { name: 'recon_stomps', text: armyText('recon_stomps') } }, dispositions: { 1: 'take_and_hold', 2: 'take_and_hold' }, terrain: cfg.layout_id, deployment: cfg.zone_id, seed: cfg.seed_base, playerTypes: { 1: 'AI', 2: 'AI' } });
  Object.assign((state.meta as { game_config: object }).game_config, simGameConfig(cfg));
  const lines: string[] = [];
  const scenario = createPlanSimScenario({ data: T as never, aiData: aiData(), driver: DRIVER, log: (l) => lines.push(l) });
  // through deployment only (the budget stops it there): the plan's work is formations + deployment
  const report = await playOut(state as never, { scenario, seeds: { base: cfg.seed_base }, n: 1, startPhase: true, trace: true, maxActions: 160 });
  const r = gameResult(report.results![0], 0);
  assert.ok(lines.some((l) => l.includes("Set plan 'Orks — Da Free-Grab Grip' for player 2")), lines.slice(0, 8).join('\n'));
  assert.ok(lines.some((l) => l.includes('Suppressed plans for player 1')), 'None = suppress_player_plan (no auto-match)');
  assert.ok(r.plan_adherence_p2 >= 5, `seat 2 deployed from its plan (${r.plan_adherence_p2} plan decisions; stop ${report.results![0].stop}, ${r.actions} actions)`);
  assert.equal(r.plan_adherence_p1, 0, 'seat 1 has no plan');
});

test('Watch game k: a recorded re-run of a seed is the same game as the row (same result and final hash), and the recording replays to it frame-exact', async () => {
  const { runPlayoutState } = await import('@w40k/sim');
  const { computeStateHash } = await import('@w40k/engine/state');
  const { SimRecorder, finalStateOf } = await import('../src/plans/sim-record.ts');
  const T = setupTables();
  const cfg = normaliseSim({ army1: 'recon_stomps', army2: 'recon_stomps', plan1: 'none', plan2: GRIP, zone_id: 'hammer_anvil', layout_id: 'take_and_hold_mirror_1', games: 1 });
  const { state } = buildNewGame(T, { armies: { 1: { name: 'recon_stomps', text: armyText('recon_stomps') }, 2: { name: 'recon_stomps', text: armyText('recon_stomps') } }, dispositions: { 1: 'take_and_hold', 2: 'take_and_hold' }, terrain: cfg.layout_id, deployment: cfg.zone_id, seed: cfg.seed_base, playerTypes: { 1: 'AI', 2: 'AI' } });
  Object.assign((state.meta as { game_config: object }).game_config, simGameConfig(cfg));
  const seed = 1000;
  const t0 = Date.now();
  const plain = runPlayoutState(createPlanSimScenario({ data: T as never, aiData: aiData(), driver: DRIVER }), state as never, null, seed, 0, undefined, { startPhase: true, hash: true });
  const t1 = Date.now();
  const rec = new SimRecorder();
  const recorded = runPlayoutState(createPlanSimScenario({ data: T as never, aiData: aiData(), driver: DRIVER, record: rec }), state as never, null, seed, 0, undefined, { startPhase: true, hash: true });
  const t2 = Date.now();
  process.stdout.write(`# full game: plain ${t1 - t0} ms, recorded ${t2 - t1} ms, ${rec.entries.length} entries, ${rec.untracked.length} untracked write batch(es)\n`);
  for (const u of rec.untracked) process.stdout.write(`#   untracked (writes outside the engine Tx, recorded as the Room does) at #${u.seq} ${u.type}: ${u.paths.slice(0, 4).join(', ')}\n`);
  assert.equal(plain.result.stop, 'game_end');
  assert.deepEqual([recorded.result.vp, recorded.result.round, recorded.result.actions, recorded.result.hash], [plain.result.vp, plain.result.round, plain.result.actions, plain.result.hash], 'recording does not change the game');
  const r = rec.replay('sim-1000', 'Simulator game 1 · seed 1000', 0);
  assert.equal(r.format, 'w40k-web-replay');
  assert.equal(r.entries.length, recorded.result.actions);
  const last = finalStateOf(r);
  assert.equal(computeStateHash(last as never), plain.result.hash, 'the replay ends in the row\'s final state (hash)');
  assert.deepEqual([r.meta.vp[1], r.meta.vp[2]], plain.result.vp);
  assert.equal(r.meta.status, 'complete');
  assert.equal(r.meta.title, 'Orks vs Orks');
});
