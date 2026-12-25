// Phase 4 exit harness, in-process and small: from each calc live-table root,
// 3 options x 4 play-outs; the furthest (round, phase) reached must not fall
// behind test/fixtures/exit-ratchet.json. It tightens as phases land (raise
// the ratchet when this test reports a further point). The full run (3 x 200,
// worker_threads + Chromium, throughput) is scripts/exit-harness.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { branch } from '@w40k/sim';
import { EXIT_FIXTURES, TRACKED_ROOTS, exitRoot, trackedRoot } from '../scripts/exit/roots.ts';
import { bundleStateAt, bundleTimeline } from '../src/bundle.ts';
import { actor, createScenario, legalActions, rapidIngressAnswers, rerollAnswers, shootingPauseFilter, windowActions } from '../scripts/exit/scenario.ts';
import { furthest, pointKey, pointLabel, stopGroups } from '../scripts/exit/report.ts';

const gen = (n: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./generated/${n}`, import.meta.resolve('@w40k/engine/data'))), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const ratchet = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/exit-ratchet.json', import.meta.url)), 'utf8')) as Record<string, { round: number; phase: number }>;

for (const name of EXIT_FIXTURES) {
  test(`exit harness ${name}: 3 options x 4 play-outs reach at least ${pointLabel(ratchet[name].round, ratchet[name].phase)}`, async () => {
    const scenario = await createScenario({ policy: 'legal' });
    const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(`./fixtures/calc-live-${name}.json.gz`, import.meta.url))))));
    const root = exitRoot(name, table, deps, scenario);
    assert.equal(root.options.length, 3);
    const rep = await branch(root.state, root.options, { scenario, n: 4, seeds: { base: 1 }, startPhase: true });
    const all = rep.options.flatMap((o) => o.results ?? []);
    assert.equal(all.length, 12);
    const f = furthest(all);
    const want = ratchet[name];
    for (const g of stopGroups(all)) console.log(`  ${name}: ${g.count} x ${g.stop} at ${g.at}: ${g.reason}`);
    assert.ok(pointKey(f.round, f.phase) >= pointKey(want.round, want.phase), `${name}: play-outs now stop at ${f.label}, before the ratchet ${pointLabel(want.round, want.phase)}`);
    if (pointKey(f.round, f.phase) > pointKey(want.round, want.phase)) console.log(`  ${name}: reached ${f.label}: raise test/fixtures/exit-ratchet.json`);
  });
}

test('exit legal policy: a pending stratagem window is answered by its owner (decline or use an offer)', () => {
  const offers = [
    { stratagem_id: 'counter_offensive', name: 'Counter-offensive', targets: [{ unit_id: 'U_A' }, { unit_id: 'U_B', require_variant: true, variants: [{ id: 'v1' }, { id: 'v2' }] }] },
  ];
  const state = { meta: { phase: 7, active_player: 1, battle_round: 1 }, phase_state: { base: { _window_pending: { player: 2, window_id: 'w_move', offers, ctx: {} } } } } as never;
  const answers = windowActions(state)!;
  assert.deepEqual(answers.map((a) => [a.type, a.target_unit_id ?? null, (a.context as { variant_id?: string } | undefined)?.variant_id ?? null]), [
    ['DECLINE_WINDOW_STRATAGEM', null, null],
    ['USE_WINDOW_STRATAGEM', 'U_A', null],
    ['USE_WINDOW_STRATAGEM', 'U_B', 'v1'],
  ]);
  assert.ok(answers.every((a) => a.player === 2 && a.window_id === 'w_move'));
  // The window holds the phase: its answers are the whole legal list, and its owner (not the active player) acts.
  assert.deepEqual(legalActions({} as never, state), answers);
  assert.equal(actor({} as never, state), 2);
  const none = { meta: { phase: 7, active_player: 1, battle_round: 1 }, phase_state: { base: {} } } as never;
  assert.equal(windowActions(none), null);
  assert.equal(actor({} as never, none), 1);
});

test('exit legal policy: a paused weapon sequence offers only continue/complete (GODOT DEFECT Y4-13: never RESOLVE_SHOOTING again)', () => {
  const t = (...types: string[]) => types.map((type) => ({ type }));
  const types = (as: { type: unknown }[]) => as.map((a) => a.type);
  assert.deepEqual(types(shootingPauseFilter(t('RESOLVE_SHOOTING', 'COMPLETE_SHOOTING_FOR_UNIT', 'SELECT_SHOOTER', 'END_SHOOTING'))), ['COMPLETE_SHOOTING_FOR_UNIT']);
  assert.deepEqual(types(shootingPauseFilter(t('RESOLVE_SHOOTING', 'CONTINUE_SEQUENCE'))), ['CONTINUE_SEQUENCE']);
  assert.deepEqual(types(shootingPauseFilter(t('RESOLVE_SHOOTING', 'SKIP_UNIT'))), ['RESOLVE_SHOOTING', 'SKIP_UNIT']);
});

test('exit legal policy: a Command Re-roll pause the phase does not list (Movement advance) is answered: use or decline', () => {
  const state = { meta: { phase: 7, active_player: 2, battle_round: 2 }, phase_state: { movement: { _awaiting_reroll_decision: true, _reroll_pending_unit_id: 'U_BIKES' } } } as never;
  assert.deepEqual(rerollAnswers(state), [
    { type: 'USE_COMMAND_REROLL', actor_unit_id: 'U_BIKES', player: 2 },
    { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_BIKES', player: 2 },
  ]);
  // The phase lists nothing for it (a stub handler offering only other actions): the answers are the whole list.
  const ctx = { registry: { get: () => ({ availableActions: () => [{ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_X' }] }) } } as never;
  assert.deepEqual(legalActions(ctx, state).map((a) => a.type), ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
  assert.equal(rerollAnswers({ meta: { phase: 7, active_player: 1 }, phase_state: { movement: { _awaiting_reroll_decision: false } } } as never), null);
});

test('exit legal policy: Movement paused on the opponent\'s Rapid Ingress: that player acts and declines (Y6\'s loop)', () => {
  const state = { meta: { phase: 7, active_player: 1, battle_round: 2 }, phase_state: { movement: { _awaiting_rapid_ingress: true, _rapid_ingress_player: 2 } } } as never;
  assert.equal(actor({} as never, state), 2);
  assert.deepEqual(rapidIngressAnswers(state), [{ type: 'DECLINE_RAPID_INGRESS', player: 2 }]);
  const ctx = { registry: { get: () => ({ availableActions: () => [{ type: 'END_MOVEMENT' }] }) } } as never;
  assert.deepEqual(legalActions(ctx, state), [{ type: 'DECLINE_RAPID_INGRESS', player: 2 }]);
  assert.equal(rapidIngressAnswers({ meta: { phase: 7, active_player: 1 }, phase_state: { movement: { _awaiting_rapid_ingress: false } } } as never), null);
});

test('tracked root g20-reserves: the recording at R2 · P1 · Movement (6 Ork units in reserves), mid-phase; baseline, End movement now, one unit remains stationary', async () => {
  const t = TRACKED_ROOTS['g20-reserves'];
  const b = JSON.parse(gunzipSync(readFileSync(fileURLToPath(new URL(`../../engine/${t.bundle}`, import.meta.url)))).toString());
  const pt = bundleTimeline(b).find((p) => p.label.startsWith(t.point))!;
  assert.ok(pt, t.point);
  const state = bundleStateAt(b, pt.index);
  const reserves = Object.values(state.units as Record<string, { owner?: number; status?: number }>).filter((u) => u.owner === 1 && u.status === 7).length;
  assert.equal(reserves, 6, 'P1 has 6 units in reserves');
  const root = trackedRoot('g20-reserves', state, pt.label, await createScenario({ policy: 'legal' }));
  assert.equal(root.startPhase, false);
  assert.equal(root.tracked, true);
  assert.deepEqual(root.options.map((o) => o.actions.map((a) => String(a.type))), [[], ['END_MOVEMENT'], ['REMAIN_STATIONARY']]);
});
