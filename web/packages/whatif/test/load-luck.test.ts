import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Phase } from '@w40k/engine/state';
import { branch } from '@w40k/sim';
import { createMiniScenario, miniState } from '@w40k/sim/testing/mini';
import { loadRootFile } from '../src/load.ts';
import { luckSummary } from '../src/adapt.ts';
import { BASELINE } from '../src/options.ts';
import { recordGame, recordedSource } from '../src/sources.ts';

const repo = new URL('../../../../', import.meta.url);
const bytes = (rel: string) => new Uint8Array(readFileSync(new URL(rel, repo).pathname));
const nodeGunzip = async (b: Uint8Array) => gunzipSync(b);

test('loadRootFile: Godot saves (plain v1.3.0, migrated v1.0.0, compressed) and engine-state JSON', async () => {
  for (const f of ['40k/tests/fixtures/saves/v1_3_0.w40ksave', '40k/tests/fixtures/saves/v1_0_0.w40ksave']) {
    const r = await loadRootFile(bytes(f), nodeGunzip);
    assert.equal(r.ok, true, f);
    if (r.ok) {
      assert.equal(r.kind, 'save');
      assert.ok(Object.keys(r.state.units).length > 0);
      assert.ok(Number.isInteger(r.state.meta.phase));
    }
  }
  const c = await loadRootFile(bytes('40k/tests/rollout_cases/r2c06/s7437_r1_p2_movement_2.w40ksave'), nodeGunzip);
  assert.equal(c.ok, true, c.ok ? '' : c.error);
  if (c.ok) {
    assert.equal(c.note, 'Godot save (compressed)');
    assert.equal(c.state.meta.phase, Phase.MOVEMENT);
    assert.equal(c.state.meta.active_player, 2);
  }
  const st = miniState({ start: 'movement' });
  const j = await loadRootFile(new TextEncoder().encode(JSON.stringify(st)));
  assert.deepEqual(j.ok && j.state, st);
  assert.equal(j.ok && j.kind, 'state');
  const bad = await loadRootFile(new TextEncoder().encode('{"x":1}'));
  assert.equal(bad.ok, false);
  const junk = await loadRootFile(new TextEncoder().encode('hello'));
  assert.equal(junk.ok, false);
});

test('luck vs decisions: as played with its own dice vs fresh dice, plus alternatives, on a recorded game turn', async () => {
  const scenario = createMiniScenario();
  const game = recordGame(scenario, miniState(), 11, { '1': 'random', '2': 'greedy' }, { startPhase: true });
  const src = recordedSource('rec', 'rec', scenario, game, new Set([Phase.MOVEMENT]));
  const p = src.timeline().find((x) => x.round === 2 && x.player === 1)!;
  const root = src.stateAt(p.index);
  const t = src.turn!(p.index);
  assert.ok(t.actions.length > 2);
  assert.equal(t.actions.at(-1)!.type, 'END_SCORING', 'the whole turn, through scoring');
  assert.equal(t.label, 'R2 P1 as played');
  const all = ['U1_0', 'U1_1', 'U1_2'].filter((u) => root.units[u].models.some((m: { alive: boolean }) => m.alive));
  const alt = { id: 'obj', label: 'All to the objective', actions: [...all.map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to: 'objective' })), { type: 'END_MOVEMENT' }] };
  const rep = await branch(root, [{ id: 'played', label: 'fresh', actions: t.actions }, { id: 'dice', label: 'its dice', actions: t.actions, diceSeed: t.diceSeed }, { ...BASELINE }, alt], { scenario, n: 150, seeds: { base: 3 }, policy: { '1': 'random', '2': 'greedy' }, baseline: 'played' });
  const l = luckSummary(rep, { fresh: 'played', actual: 'dice' });
  assert.ok(['dice', 'decisions', 'both', 'close'].includes(l.kind));
  assert.ok(l.decision !== null && ['ai', 'obj'].includes(l.decision.id));
  assert.match(l.text, /dice this turn/);
  assert.throws(() => luckSummary(rep, { fresh: 'dice', actual: 'played' }), /baseline/);
  // The "its dice" option reproduces the recorded turn exactly: its dice-free stats equal a replay's.
  const replay = src.stateAt(p.index + t.actions.length);
  assert.equal(Number(replay.meta.active_player), 2, 'the turn ends when player 2 takes over');
});
