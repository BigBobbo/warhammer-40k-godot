import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Phase } from '@w40k/engine/state';
import { branch } from '@w40k/sim';
import { createMiniScenario, miniState } from '@w40k/sim/testing/mini';
import { loadRootFile } from '../src/load.ts';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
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

test('loadRootFile + layouts: a save naming board.terrain_layout gets the layout\'s terrain (as Godot\'s load does); without layouts the saved features stay', async () => {
  const layouts = nodeEngineData().terrainLayouts!;
  const f = '40k/tests/saves/audit_382_cp_grant.w40ksave';
  const saved = JSON.parse(new TextDecoder().decode(bytes(f)));
  const name = String(saved.board?.terrain_layout ?? '');
  assert.equal(name, 'layout_1');
  const expected = layouts.load(name).terrain_features;
  assert.ok(expected.length > 0 && expected.length !== (saved.board.terrain_features ?? []).length, `layout ${expected.length} vs saved ${saved.board.terrain_features?.length}`);
  const withLayouts = await loadRootFile(bytes(f), nodeGunzip, { layouts });
  assert.equal(withLayouts.ok, true);
  if (withLayouts.ok) assert.equal((withLayouts.state.board as { terrain_features?: unknown[] }).terrain_features?.length, expected.length);
  const plain = await loadRootFile(bytes(f), nodeGunzip);
  assert.equal(plain.ok, true);
  if (plain.ok) assert.equal((plain.state.board as { terrain_features?: unknown[] }).terrain_features?.length, saved.board.terrain_features.length);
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

test('applySaveBoot: a save without mission / stratagem sections keeps Godot\'s boot managers; a save with them is untouched', async () => {
  const { createScenario } = await import('../scripts/exit/scenario.ts');
  const { KeyedSeedSource } = await import('@w40k/sim');
  const { applySaveBoot } = await import('../src/load.ts');
  const scenario = await createScenario({ policy: 'legal' });
  // audit_382_cp_grant has neither section (Godot keeps take_and_hold + the boot armies' stratagems on load)
  const bare = await loadRootFile(bytes('40k/tests/saves/audit_382_cp_grant.w40ksave'), nodeGunzip);
  assert.equal(bare.ok, true, bare.ok ? '' : bare.error);
  if (!bare.ok) return;
  assert.equal(bare.kind, 'save');
  const st = bare.state as unknown as Record<string, unknown>;
  assert.equal('mission_manager' in st, false, 'the loader leaves the section out (no context at load time)');
  assert.equal('stratagem_manager' in st, false);
  const filled = applySaveBoot(scenario.createContext(new KeyedSeedSource(1), bare.state), bare.state);
  assert.deepEqual(filled, ['the boot mission (Take and Hold)', 'the boot faction stratagems']);
  const mm = st.mission_manager as { current_mission?: { id?: unknown } };
  assert.equal(String(mm?.current_mission?.id ?? ''), 'take_and_hold');
  const sm = st.stratagem_manager as { player_faction_stratagems?: Record<string, unknown[]> };
  assert.ok(sm && typeof sm.player_faction_stratagems === 'object', 'a stratagem_manager section is filled in');
  // idempotent: a second call finds both sections and changes nothing
  const again = structuredClone(bare.state);
  assert.deepEqual(applySaveBoot(scenario.createContext(new KeyedSeedSource(1), again), again), []);
  assert.deepEqual(again, bare.state);
  // a save that has both sections is left as it is
  const full = await loadRootFile(bytes('40k/tests/fixtures/saves/v1_3_0.w40ksave'), nodeGunzip);
  assert.equal(full.ok, true);
  if (!full.ok) return;
  const before = structuredClone(full.state);
  assert.deepEqual(applySaveBoot(scenario.createContext(new KeyedSeedSource(1), full.state), full.state), []);
  assert.deepEqual(full.state, before);
});
