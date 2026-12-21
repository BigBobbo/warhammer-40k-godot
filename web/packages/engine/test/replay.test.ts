// The replayer (src/replay/) on recorded Godot games.
//
//   * engine mode, today: no phase handler is ported, so every game stops at its
//     first action with a report naming the action, the phase and why.
//   * recorded mode: Godot's own phase writes replayed inside the REAL core
//     (pipeline, phase machine, turn order, phase log, game end): a whole
//     876-action game must hit every Godot hash (per action, per phase change, final).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createContext, PhaseRegistry, seatsFromState } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';
import { engineRegistry, formatReport, fromBundle, fromDiffGoldens, recordedContext, replay } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const read = (name: string): Obj => JSON.parse(gunzipSync(readFileSync(fixture(name))).toString('utf8'));
const BUNDLE = read('replay-bundle-asym-1001.json.gz');
const GOLD = read('godot-diff-goldens-asym-1001.json.gz');

test('sources: bundle v1 and diff goldens normalize to the same game (actions, phase changes, hashes)', () => {
  const a = fromBundle(BUNDLE, 'bundle');
  const b = fromDiffGoldens(GOLD, 'gold');
  assert.equal(a.hasRecordedDiffs, false);
  assert.equal(b.hasRecordedDiffs, true);
  assert.equal(a.initialHash, b.initialHash);
  const sig = (s: typeof a): string[] => s.steps.filter((x) => x.kind !== 'tail').map((x) => `${x.kind}:${x.action?.type ?? x.phase}:${x.hashAfter}`);
  assert.deepEqual(sig(a), sig(b));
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
  assert.throws(() => replay(fromBundle(BUNDLE, 'bundle'), { mode: 'recorded' }), /recorded diffs/);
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

test('provisional bundle v2 (recorded diffs on actions and phase events) replays in recorded mode', () => {
  // Build a v2 bundle from the diff goldens in the provisional shape fromBundle() reads.
  const actions: Obj[] = [];
  const events: Obj[] = [];
  let last = -1;
  for (const s of GOLD.steps) {
    if (s.kind === 'action') {
      actions.push({ index: s.action_index, action: s.action, phase: s.phase, state_hash_after: s.hash_after, diffs: s.batches, residual: s.residual });
      last = s.action_index;
    } else if (s.kind === 'phase') {
      events.push({ after_action_index: last, phase: s.to_phase, state_hash: s.hash_after, changes: s.batches, residual: s.residual });
    }
  }
  const v2 = { ...BUNDLE, version: 2, actions, phase_events: events, initial_snapshot: GOLD.initial_state, initial_state_hash: GOLD.initial_hash };
  const source = fromBundle(v2, 'v2');
  assert.equal(source.hasRecordedDiffs, true);
  const r = replay(source, { mode: 'recorded' });
  assert.equal(r.stop, null, formatReport(r));
  assert.equal(r.actionsReplayed, 876);
});

test('CLI prints one progress line per file and a summary', () => {
  const cli = fileURLToPath(new URL('../src/replay/cli.ts', import.meta.url));
  const out = execFileSync(process.execPath, [cli, fileURLToPath(fixture('replay-bundle-asym-1001.json.gz')), fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' });
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^replay-bundle-asym-1001\.json\.gz \[engine, w40k-replay-bundle v1\]: 0\/876 actions.*STOPPED at action 0 DEPLOY_UNIT in DEPLOYMENT \(1\): no_handler/);
  assert.match(lines[2], /2 files: 0 complete, 2 stopped/);
  const json = JSON.parse(execFileSync(process.execPath, [cli, '--mode=recorded', '--json', fileURLToPath(fixture('godot-diff-goldens-asym-1001.json.gz'))], { encoding: 'utf8' }));
  assert.equal(json[0].status, 'complete');
});
