// The replayer (src/replay/) on recorded Godot games.
//
//   * engine mode, today: no phase handler is ported, so every game stops at its
//     first action with a report naming the action, the phase and why.
//   * recorded mode: Godot's own phase writes replayed inside the REAL core
//     (pipeline, phase machine, turn order, phase log, game end): a whole
//     876-action game must hit every Godot hash (per action, per phase change, final),
//     from the diff goldens and from bundle v2 (there with the extended hash too).
//     The 17 batch bundles: test/replay-recorded-batch.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createContext, PhaseRegistry, seatsFromState } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';
import { engineRegistry, formatReport, fromBundle, fromDiffGoldens, machineOwnedNet, recordedContext, replay } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const read = (name: string): Obj => JSON.parse(gunzipSync(readFileSync(fixture(name))).toString('utf8'));
const BUNDLE = read('replay-bundle-asym-1001.json.gz');
const GOLD = read('godot-diff-goldens-asym-1001.json.gz');

/** The committed bundle read as format 1 (no diffs): fromBundle ignores every v2 field. */
const BUNDLE_V1 = { ...BUNDLE, version: 1 };

test('sources: bundle v1, bundle v2 and diff goldens normalize to the same game (actions, phase changes, hashes)', () => {
  const a = fromBundle(BUNDLE_V1, 'bundle v1');
  const v2 = fromBundle(BUNDLE, 'bundle v2');
  const b = fromDiffGoldens(GOLD, 'gold');
  assert.equal(a.hasRecordedDiffs, false);
  assert.equal(v2.hasRecordedDiffs, true);
  assert.equal(b.hasRecordedDiffs, true);
  assert.equal(a.initialHash, b.initialHash);
  assert.equal(v2.initialHash, b.initialHash);
  const sig = (s: typeof a): string[] => s.steps.filter((x) => x.kind !== 'tail').map((x) => `${x.kind}:${x.action?.type ?? x.phase}:${x.hashAfter}`);
  assert.deepEqual(sig(a), sig(b));
  assert.deepEqual(sig(v2), sig(b));
  // v2: the phase result (_replay_diffs) is a recorded batch, never part of the dispatched action.
  const acts = v2.steps.filter((x) => x.kind === 'action');
  assert.ok(acts.every((x) => x.action && !('_replay_diffs' in x.action)));
  assert.ok(acts.every((x) => x.batches?.map((bt) => bt.src).join() === 'replay_diffs,unrecorded_diffs'));
  assert.ok(acts.every((x) => typeof x.extendedHashAfter === 'number'));
  assert.equal(v2.initialExtendedHash, BUNDLE.initial_extended_state_hash);
});

test('engine mode with the ported registry stops at the first action and says why', () => {
  for (const source of [fromBundle(BUNDLE, 'bundle'), fromDiffGoldens(GOLD, 'gold')]) {
    const ctx = createContext({ registry: engineRegistry(), seats: seatsFromState(source.initialState) });
    const r = replay(source, { mode: 'engine', ctx });
    assert.equal(r.status, 'stopped');
    assert.equal(r.actionsReplayed, 0);
    assert.equal(r.phaseChangesMatched, 1, 'the harness re-entry of DEPLOYMENT changes nothing hashed');
    assert.deepEqual(
      { index: r.stop?.index, actionType: r.stop?.actionType, phase: r.stop?.phase, phaseName: r.stop?.phaseName, reason: r.stop?.reason },
      { index: 0, actionType: 'DEPLOY_UNIT', phase: Phase.DEPLOYMENT, phaseName: 'DEPLOYMENT', reason: 'no_handler' },
    );
    assert.equal(r.totalActions, 876);
    assert.equal(r.actionTypes.DEPLOY_UNIT, 22);
    assert.match(formatReport(r), /STOPPED at action 0 DEPLOY_UNIT in DEPLOYMENT \(1\): no_handler/);
  }
});

test('engine mode: a handler without the action type stops with unported_action', () => {
  const source = fromBundle(BUNDLE, 'bundle');
  const deploy = { phase: Phase.DEPLOYMENT, actionTypes: new Set<string>(['PLACE_IN_RESERVES']), validate: () => ({ valid: true }), process: () => ({ success: true }) };
  const ctx = createContext({ registry: new PhaseRegistry([deploy]), seats: seatsFromState(source.initialState) });
  const r = replay(source, { mode: 'engine', ctx });
  assert.equal(r.stop?.reason, 'unported_action');
  assert.equal(r.stop?.actionType, 'DEPLOY_UNIT');
});

test('recorded mode: the real core replays the whole Godot game hash for hash', (t) => {
  const r = replay(fromDiffGoldens(GOLD, 'gold'), { mode: 'recorded' });
  t.diagnostic(formatReport(r));
  assert.equal(r.stop, null, formatReport(r));
  assert.equal(r.actionsReplayed, 876);
  assert.equal(r.phaseChangesMatched, 64);
});

test('recorded mode needs recorded diffs', () => {
  assert.throws(() => replay(fromBundle(BUNDLE_V1, 'bundle'), { mode: 'recorded' }), /recorded diffs/);
});

test('a registry missing one phase replays up to that phase and stops at its first action', () => {
  const source = fromDiffGoldens(GOLD, 'gold');
  const { ctx } = recordedContext(source);
  const partial = new PhaseRegistry(ctx.registry.phases().filter((p) => p !== Phase.SHOOTING).map((p) => ctx.registry.get(p)!));
  const r = replay(source, { mode: 'engine', ctx: { ...ctx, registry: partial } });
  assert.equal(r.stop?.reason, 'no_handler');
  assert.equal(r.stop?.phase, Phase.SHOOTING);
  // Godot first enters SHOOTING after some action; the replay stops at the next action.
  const entry = source.steps.find((s) => s.kind === 'phase' && s.phase === Phase.SHOOTING)!;
  const next = source.steps.slice(entry.step).find((s) => s.kind === 'action')!;
  assert.equal(r.stop?.index, next.actionIndex);
  assert.equal(r.actionsReplayed, next.actionIndex);
  assert.match(r.stop?.detail ?? '', /no handler to enter SHOOTING/);
});

test('a wrong recorded write is caught at the step it happens', () => {
  const g = structuredClone(GOLD);
  const s = g.steps.find((x: Obj) => x.kind === 'action' && x.action.type === 'SHOOT');
  const b = s.batches.find((x: Obj) => x.changes.length > 0);
  b.changes.push({ op: 'set', path: 'players.2.cp', value: 99 });
  const r = replay(fromDiffGoldens(g, 'tampered'), { mode: 'recorded' });
  assert.equal(r.stop?.reason, 'hash_mismatch');
  assert.equal(r.stop?.index, s.action_index);
});

test('recorded mode on bundle v2: the real core replays the whole game, state and extended hash for hash', (t) => {
  const r = replay(fromBundle(BUNDLE, 'v2'), { mode: 'recorded' });
  t.diagnostic(formatReport(r));
  assert.equal(r.stop, null, formatReport(r));
  assert.equal(r.actionsReplayed, 876);
  assert.equal(r.phaseChangesMatched, 64);
});

test('bundle v2: the core regenerates the stripped writes (meta.phase, meta.active_player); the rest is checked', () => {
  // machineOwnedNet: the core's own writes in a NET diff list.
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.phase', value: 2 }, false), true);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.active_player', value: 2 }, false), true);
  assert.equal(machineOwnedNet({ op: 'remove', path: 'units.U_A.flags.embarked_this_phase' }, false), true);
  assert.equal(machineOwnedNet({ op: 'remove', path: 'units.U_A.flags.has_shot' }, false), false);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.winner', value: 1 }, false), false);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.winner', value: 1 }, true), true);
  assert.equal(machineOwnedNet({ op: 'set', path: 'meta.battle_round', value: 2 }, false), false);

  // Garbage in every stripped write changes nothing: the core wrote the real values.
  const g = structuredClone(BUNDLE);
  let poisoned = 0;
  for (const e of g.phase_events) for (const c of e.state_diffs) if (c.path === 'meta.phase') (c.value = 99), poisoned++;
  for (const a of g.actions) for (const c of a.unrecorded_diffs) if (c.path === 'meta.active_player') (c.value = 7), poisoned++;
  assert.ok(poisoned > 60, `only ${poisoned} stripped writes`);
  const ok = replay(fromBundle(g, 'poisoned-stripped'), { mode: 'recorded', maxActions: 120 });
  assert.equal(ok.stop, null, formatReport(ok));

  // A wrong write the phases own is caught where it lands, by the extended hash when the state hash cannot see it.
  const h = structuredClone(BUNDLE);
  const k = h.actions.findIndex((a: Obj) => a.unrecorded_diffs.some((c: Obj) => c.path.startsWith('mission_manager.')));
  assert.ok(k > 0);
  h.actions[k].unrecorded_diffs.push({ op: 'set', path: 'mission_manager.tampered', value: 1 });
  const bad = replay(fromBundle(h, 'tampered-manager'), { mode: 'recorded' });
  assert.equal(bad.stop?.reason, 'hash_mismatch');
  assert.equal(bad.stop?.index, k);
  assert.match(bad.stop?.detail ?? '', /extended hash/);
});

test('CLI prints one progress line per file and a summary', () => {
  const cli = fileURLToPath(new URL('../src/replay/cli.ts', import.meta.url));
  const out = execFileSync(process.execPath, [cli, fileURLToPath(fixture('replay-bundle-asym-1001.json.gz')), fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' });
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^replay-bundle-asym-1001\.json\.gz \[engine, w40k-replay-bundle v2\]: 0\/876 actions.*STOPPED at action 0 DEPLOY_UNIT in DEPLOYMENT \(1\): no_handler/);
  assert.match(lines[2], /2 files: 0 complete, 2 stopped/);
  const json = JSON.parse(execFileSync(process.execPath, [cli, '--mode=recorded', '--json', fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' }));
  assert.equal(json[0].status, 'complete');
});
