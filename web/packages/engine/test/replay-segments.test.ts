// Per-phase segment replay (src/replay/segments.ts): each stretch Godot spent in
// a phase, replayed through the ENGINE from Godot's own state at its entry.
//
//   * The harness on PORTED phases (setup, checklist 2.9) in the codex-free games:
//     FIRST_TURN_ROLLOFF is exact; SCOUT is exact up to its exit into the unported
//     COMMAND (no wrong exit write). DEPLOYMENT's exit / REDEPLOYMENT's entry stop
//     on one Godot write the engine does not make yet: MissionManager refreshes
//     mission_manager.objective_control_state when REDEPLOYMENT is entered (extended
//     hash). With exactly that write assisted, both are exact.
//   * An unported phase stops with no_handler at its first segment.
//   * The rebuilt entry state: RNG counter and AI window-decision cursor of the
//     previous hash point; a broken recording is reported as segment_setup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { PhaseRegistry, createContext, seatsFromState } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { SETUP_PHASE_HANDLERS } from '../src/phases/setup/index.ts';
import { engineRegistry, formatSegment, fromBundle, phaseSegments, PORTED_PHASE_HANDLERS, replayPhaseSegments, replaySegments, SEGMENT_PHASE_ORDER } from '../src/replay/index.ts';
import { segmentContext } from '../src/replay/segments.ts';
import type { ReplaySource, ReplayStep, SegmentOptions, SegmentReport } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(DIR).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const path = (f: string): string => fileURLToPath(new URL(f, DIR));
const load = (f: string): ReplaySource => fromBundle(readReplayFile(path(f)) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };
const ENGINE = fileURLToPath(new URL('..', import.meta.url));

/** Diagnostics only: Godot's MissionManager objective-control refresh, as recorded at each phase hash point. */
const objectiveControlAssist = (state: Obj, step: ReplayStep): void => {
  if (step.kind !== 'phase') return;
  for (const b of step.batches ?? []) {
    for (const c of b.changes) {
      const m = /^mission_manager\.objective_control_state\.([^.]+)$/.exec(c.path);
      if (m && c.op === 'set') state.mission_manager.objective_control_state[m[1]] = c.value;
    }
  }
};

const SETUP = [Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.FIRST_TURN_ROLLOFF, Phase.SCOUT];

test('the codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

for (const file of CF) {
  test(`segment replay of the setup phases is exact in ${file}`, () => {
    const source = load(file);
    const plain = replayPhaseSegments(source, SETUP, UI);
    const assisted = replayPhaseSegments(source, SETUP, { ...UI, atHashPoint: objectiveControlAssist });
    for (const p of SETUP) assert.equal(plain.get(p)!.length, 1, `one ${p} segment`);
    const one = (m: Map<number, SegmentReport[]>, p: number): SegmentReport => m.get(p)![0];

    // FIRST_TURN_ROLLOFF: entered from Godot's state after REDEPLOYMENT, both roll-off actions, exit into SCOUT.
    const ftr = one(plain, Phase.FIRST_TURN_ROLLOFF);
    assert.equal(ftr.status, 'exact', formatSegment(ftr));
    assert.equal(ftr.actionsReplayed, ftr.actions);
    assert.equal(ftr.exitPhase, Phase.SCOUT);

    // SCOUT: auto-completes into COMMAND (2.11). COMMAND's entry runs Y1's real 2.10 ports (secondary deck,
    // 11e primary turn start) with no stand-in: the COMMAND entry hits Godot's hash point exactly.
    const scout = one(plain, Phase.SCOUT);
    assert.equal(scout.status, 'exact', formatSegment(scout));
    assert.equal(scout.phaseChangesMatched, 2, 'the SCOUT entry and the COMMAND entry');
    assert.equal(scout.exitPhase, Phase.COMMAND);
    assert.ok(scout.entry.rngCounter! >= 1, 'after the first-turn roll-off');
    const scoutRm = recordedMissions(source);
    const scoutWith = replaySegments(source, Phase.SCOUT, scoutRm.options(UI));
    assert.equal(scoutWith.length, 1);
    assert.equal(scoutWith[0].status, 'exact', formatSegment(scoutWith[0]));

    // DEPLOYMENT / REDEPLOYMENT: the engine misses only MissionManager's objective-control refresh on REDEPLOYMENT entry.
    for (const p of [Phase.DEPLOYMENT, Phase.REDEPLOYMENT]) {
      const r = one(plain, p);
      if (r.status !== 'exact') {
        assert.equal(r.stop?.reason, 'hash_mismatch', formatSegment(r));
        assert.match(r.stop!.detail, /^extended hash .* after entering REDEPLOYMENT$/, formatSegment(r));
      }
      const a = one(assisted, p);
      assert.equal(a.status, 'exact', formatSegment(a));
      assert.equal(a.actionsReplayed, a.actions);
    }
    const dep = one(assisted, Phase.DEPLOYMENT);
    assert.equal(dep.entry.prevStep, -1, 'the first phase starts from the initial snapshot');
    assert.ok(dep.actions > 10);
  });
}

test('segments: one per stretch in the phase, entry to exit phase step', () => {
  const source = load(CF[0]);
  const all = SEGMENT_PHASE_ORDER.flatMap((p) => phaseSegments(source, p));
  const phaseSteps = source.steps.filter((s) => s.kind === 'phase').length;
  assert.equal(all.length, phaseSteps, 'every phase step enters exactly one segment');
  for (const s of all) {
    assert.equal(source.steps[s.enterStep].kind, 'phase');
    if (s.exitStep !== null) {
      assert.equal(source.steps[s.exitStep].kind, 'phase');
      assert.ok(source.steps.slice(s.enterStep + 1, s.exitStep).every((x) => x.kind === 'action'));
    }
  }
  assert.equal(all.filter((s) => s.exitStep === null).length, 1, 'the game ends in one segment');
});

test('the entry continues Godot: RNG counter and AI window-decision cursor of the previous hash point', () => {
  const source = load(CF[0]);
  const shooting = replaySegments(source, Phase.SHOOTING, UI);
  assert.ok(shooting.length > 0);
  for (const r of shooting) {
    const prev = source.steps[r.entry.prevStep];
    assert.equal(r.entry.rngCounter, prev.rngCounterAfter);
    assert.equal(r.entry.fromPhase, Phase.MOVEMENT);
    assert.equal(r.entry.aiWindowDecisionCursor, prev.aiWindowDecisionsAt);
  }
  // Decision 0 is the movement_phase_end window: taken while MOVEMENT completes, i.e. AFTER the last
  // movement action's hash point and BEFORE SHOOTING's phase event. The segment entering SHOOTING must replay it.
  const d0 = source.aiWindowDecisions![0];
  assert.equal(d0.window_id, 'movement_phase_end');
  const seg = shooting.find((r) => source.steps[r.entry.prevStep].actionIndex === Number(d0.next_action_index) - 1)!;
  assert.ok(seg, 'a SHOOTING segment right after the decision');
  assert.equal(seg.entry.aiWindowDecisionCursor, 0);
  assert.equal(source.steps[seg.entry.enterStep].aiWindowDecisionsAt, 1);
});

test('an unported phase stops with no_handler at its first segment', () => {
  const source = load(CF[0]);
  const reg = engineRegistry();
  // With SHOOTING (2.13) and FIGHT (2.15) merged every phase of the recording has a ported handler.
  const unported = SEGMENT_PHASE_ORDER.filter((p) => reg.get(p) === undefined && phaseSegments(source, p).length > 0);
  assert.deepEqual(unported, [], 'every phase with segments is ported');
  // The no_handler stop itself: a registry without FIGHT stops the first FIGHT segment on entry, nothing replayed.
  const withoutFight: SegmentOptions['ctxFor'] = (src, entry) =>
    segmentContext(src, entry, { registry: new PhaseRegistry(PORTED_PHASE_HANDLERS.filter((h) => h.phase !== Phase.FIGHT)) });
  const [first] = replaySegments(source, Phase.FIGHT, { ...UI, ctxFor: withoutFight });
  assert.equal(first.status, 'stopped', formatSegment(first));
  assert.equal(first.stop?.reason, 'no_handler', formatSegment(first));
  assert.match(first.stop!.detail, /no handler to enter FIGHT/, formatSegment(first));
  assert.equal(first.actionsReplayed, 0);
  // Deterministic: a registry without SCOUT stops the SCOUT segment on entry, and FIRST_TURN_ROLLOFF on its exit.
  const ctxFor: SegmentOptions['ctxFor'] = (src, entry) =>
    createContext({
      registry: new PhaseRegistry(SETUP_PHASE_HANDLERS.filter((h) => h.phase !== Phase.SCOUT)),
      seats: seatsFromState(src.initialState),
      seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: entry.rngCounter }),
    });
  const [scout] = replaySegments(source, Phase.SCOUT, { ...UI, ctxFor });
  assert.equal(scout.stop?.reason, 'no_handler');
  assert.equal(scout.stop?.step, scout.entry.enterStep);
  assert.match(scout.stop!.detail, /no handler to enter SCOUT \(Godot entered it when FIRST_TURN_ROLLOFF completed\)/);
  const [ftr] = replaySegments(source, Phase.FIRST_TURN_ROLLOFF, { ...UI, ctxFor });
  assert.equal(ftr.status, 'exact_to_exit', formatSegment(ftr));
  assert.equal(ftr.actionsReplayed, ftr.actions);
  assert.deepEqual(ftr.exitCheck?.wrong, []);
});

test('a recording that does not rebuild hash-exact is reported as segment_setup', () => {
  const source = load(CF[0]);
  const [ftr] = phaseSegments(source, Phase.FIRST_TURN_ROLLOFF);
  // Corrupt a write before the segment: the rebuilt state no longer hashes like Godot's.
  const step = source.steps.slice(0, ftr.enterStep).reverse().find((s) => s.kind === 'action')!;
  step.batches![1].changes.push({ op: 'set', path: 'meta.corrupted', value: 1 });
  const [r] = replaySegments(source, Phase.FIRST_TURN_ROLLOFF, UI);
  assert.equal(r.status, 'setup_failed');
  assert.equal(r.stop?.reason, 'segment_setup');
  assert.match(r.stop!.detail, /does not hash like step/);
});

test('segment replay needs recorded diffs', () => {
  const b = readReplayFile(path(CF[0])) as Obj;
  assert.throws(() => replaySegments(fromBundle({ ...b, version: 1 }, 'v1'), Phase.SCOUT), /needs recorded diffs/);
});

test('CLI --segments and replay:coverage --by-phase', () => {
  const f = path(CF[0]);
  const out = execFileSync(process.execPath, ['src/replay/cli.ts', '--segments=FIRST_TURN_ROLLOFF,scout', f], { cwd: ENGINE, encoding: 'utf8' });
  assert.match(out, /FIRST_TURN_ROLLOFF#0 .* — EXACT\n/);
  assert.match(out, /SCOUT#0 .* — EXACT\n/);
  assert.match(out, /FIRST_TURN_ROLLOFF: 1\/1 segments exact/);
  const json = JSON.parse(execFileSync(process.execPath, ['src/replay/cli.ts', '--json', '--segments=SCOUT', f], { cwd: ENGINE, encoding: 'utf8' }));
  assert.equal(json.length, 1);
  assert.equal(json[0].status, 'exact');
  const matrix = execFileSync(process.execPath, ['src/replay/coverage.ts', '--by-phase', f], { cwd: ENGINE, encoding: 'utf8' });
  assert.match(matrix, /^game\s+DEPLOYMENT\s+REDEPLOYMENT\s+FIRST_TURN_ROLLOFF\s+SCOUT\s+COMMAND\s+MOVEMENT/);
  assert.match(matrix, /TOTAL \(1 games\)/);
  assert.match(matrix, /first stop per game and phase:/);
  const rows = JSON.parse(execFileSync(process.execPath, ['src/replay/coverage.ts', '--by-phase', '--json', f], { cwd: ENGINE, encoding: 'utf8' }));
  assert.deepEqual({ exact: rows[0].phases.FIRST_TURN_ROLLOFF.exact, total: rows[0].phases.FIRST_TURN_ROLLOFF.total }, { exact: 1, total: 1 });
  assert.deepEqual({ exact: rows[0].phases.SCOUT.exact, total: rows[0].phases.SCOUT.total }, { exact: 1, total: 1 });
  // COMMAND runs the real 2.10 missions; its first stop is the Phase 4 AI answer to a when-drawn card.
  assert.match(rows[0].phases.COMMAND.firstStop, /unported_rule .*4 AI \(session AI4\)\): AIPlayer\._on_secondary_requires_interaction/);
});
