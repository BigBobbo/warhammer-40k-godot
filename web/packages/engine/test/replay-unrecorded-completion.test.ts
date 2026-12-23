// The replayer branch for Godot's unrecorded phase-completing actions
// (PhaseHandler.unrecordedCompletion, src/replay/replayer.ts drive()): an action
// that completes the phase inside process_action never reaches a bundle
// (PhaseManager disconnects action_taken first), so the replayer dispatches the
// action the handler infers. The inference is verified by the next hash point
// (the phase-entry state); a wrong one stops the replay loudly, and inferred
// completions are counted in the report.
//
// Fixture: cf_g01 CHARGE#0 (R1 P1): six SKIP_CHARGE, then an unrecorded
// END_CHARGE (no Heroic Intervention window) enters FIGHT with only meta.phase
// written. A stub FIGHT handler (enter writes nothing, draws FightPhase's entry RNG) makes that entry a hash point.
// With SHOOTING (2.13) ported the segment itself is entered by completing SHOOTING#0 with its
// own inferred, hash-verified END_SHOOTING (no entry assist), so every count below includes that one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import type { Action, PhaseHandler } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { PORTED_PHASE_HANDLERS, engineContextFor, formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions, SegmentReport } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { CHARGE_PHASE_HANDLER } from '../src/phases/charge/index.ts';

type Obj = { [key: string]: any };

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
// The exporter 2.0.0 recording (test/fixtures/replay-legacy-2.0/, byte-identical to the bundle this
// was written against): the 2.1.0 re-recording in test/fixtures/replay/ records the completing
// END_CHARGE / END_SHOOTING (phaseCompleting), so nothing is inferred there.
const source: ReplaySource = fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay-legacy-2.0/${FILE}`, import.meta.url))) as Obj, FILE);

// FightPhase builds one RNGService on entry (one test-seed counter tick, 11 -> 12 in the bundle); nothing else is hashed here.
const FIGHT_STUB: PhaseHandler = { phase: Phase.FIGHT, actionTypes: new Set(), validate: () => ({ valid: false }), process: () => ({ success: false }), enter: (ctx) => void ctx.seeds.newRng() };

/** CHARGE#0 replayed with `charge` as the Charge handler (and the FIGHT stub). */
function segment0(charge: PhaseHandler): SegmentReport {
  const ctxFor: SegmentOptions['ctxFor'] = (src, entry) =>
    engineContextFor(src, {
      seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: entry.rngCounter }),
      registry: new PhaseRegistry([...PORTED_PHASE_HANDLERS.filter((h) => h.phase !== Phase.CHARGE && h.phase !== Phase.FIGHT), charge, FIGHT_STUB]),
    });
  return replaySegments(source, Phase.CHARGE, { ctxFor, assistUnportedEntry: true })[0];
}

const withInference = (f: PhaseHandler['unrecordedCompletion']): PhaseHandler => ({ ...CHARGE_PHASE_HANDLER, unrecordedCompletion: f });

test('the fixture: CHARGE#0 ends in FIGHT after the last recorded SKIP_CHARGE', () => {
  const r = segment0(CHARGE_PHASE_HANDLER);
  assert.equal(r.exitPhase, Phase.FIGHT);
  assert.equal(r.actions, 6);
});

test('the inferred END_CHARGE completes the phase and every hash point matches; it is counted', () => {
  const r = segment0(CHARGE_PHASE_HANDLER);
  assert.equal(r.status, 'exact', formatSegment(r));
  assert.equal(r.actionsReplayed, 6);
  // the entry's END_SHOOTING + the END_CHARGE
  assert.equal(r.inferredActions, 2);
  assert.equal(r.entryAssisted, undefined);
  assert.match(formatSegment(r), /6\/6 actions, 2 inferred/);
});

test('no inference (null): the missing phase change stops the replay', () => {
  const r = segment0(withInference(() => null));
  assert.equal(r.status, 'stopped');
  assert.equal(r.stop?.reason, 'phase_mismatch', formatSegment(r));
  // only the entry's END_SHOOTING
  assert.equal(r.inferredActions, 1);
});

test('without the hook at all the replay stops the same way (opt-in per phase)', () => {
  const { unrecordedCompletion: _drop, ...plain } = CHARGE_PHASE_HANDLER;
  const r = segment0(plain as PhaseHandler);
  assert.equal(r.stop?.reason, 'phase_mismatch', formatSegment(r));
});

test('an inferred action that does not complete the phase fails loudly', () => {
  const r = segment0(withInference(() => ({ type: 'END_SHOOTING' }) as Action));
  assert.equal(r.status, 'stopped', formatSegment(r));
  assert.ok(r.stop!.reason === 'hash_mismatch' || r.stop!.reason === 'phase_mismatch', formatSegment(r));
  // only the entry's END_SHOOTING: the wrong END_CHARGE-slot inference is not counted
  assert.equal(r.inferredActions, 1);
});

test('an inferred action the phase rejects fails loudly', () => {
  const r = segment0(withInference(() => ({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: 'U_NOT_CHARGING' }) as Action));
  assert.equal(r.stop?.reason, 'rejected', formatSegment(r));
  assert.match(r.stop!.detail, /unrecorded COMPLETE_UNIT_CHARGE inferred after action \d+ \(SKIP_CHARGE\) was refused/);
});

test('a wrong inference that completes the phase is caught by the phase-entry hash point', () => {
  // A Heroic Intervention "decline" with no window open is rejected; instead corrupt the
  // completion: END_CHARGE after writing a unit flag Godot never wrote.
  const r = segment0(
    withInference((_ctx, state) => {
      state.units.U_PROSECUTORS_A.flags.bogus = true;
      return { type: 'END_CHARGE' } as Action;
    }),
  );
  assert.equal(r.status, 'stopped');
  assert.equal(r.stop?.reason, 'hash_mismatch', formatSegment(r));
  assert.match(r.stop!.detail, /after entering FIGHT/);
});
