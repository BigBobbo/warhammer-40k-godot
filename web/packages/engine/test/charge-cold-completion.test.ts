// The Charge phase's unrecorded completion from a COLD start: a segment replay
// that begins at a FIGHT entry starts from Godot's recorded state, where
// ChargePhase's members (phase_state.charge) do not exist. Godot records
// END_CHARGE only when it did not complete the phase (the 11e end-of-phase
// Heroic Intervention offer stayed open), and USE_HEROIC_INTERVENTION only when
// its roll succeeded (the move is pending); the action that then completed the
// phase was never recorded. chargeUnrecordedCompletion rebuilds the members the
// recorded actions left and infers that action:
//   cf_g01 FIGHT#3  END_CHARGE recorded -> the AI declined HI (unrecorded DECLINE)
//   cf_g01 FIGHT#4  END_CHARGE recorded -> the AI used HI, the roll failed (unrecorded USE, CP + usage in the phase step)
//   cf_g01 FIGHT#2  USE_HEROIC_INTERVENTION recorded -> unrecorded APPLY_HEROIC_INTERVENTION_MOVE; ChargePhase
//                   completes the phase BEFORE the move diffs are applied, so they land in the next action's
//                   unrecorded diffs (laterChanges) — the move is read from there
//   g11 FIGHT#1     same, where the 2D6 (rebuilt from the test seed) and the mode decide 11.04
// With a FIGHT stub (enter draws FightPhase's entry RNG, writes nothing) the engine's state at the
// FIGHT entry must equal Godot's except for FightPhase's own entry flags, the RNG counter included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import type { PhaseHandler } from '../src/core/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { PORTED_PHASE_HANDLERS, formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import { segmentContext } from '../src/replay/segments.ts';
import type { ReplaySource, SegmentOptions } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { stateHashView, extendedStateHashView } from '../src/state/hash.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { canonicalizeNumbers } from '../src/state/canonical.ts';

type Obj = { [key: string]: any };

const load = (file: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay/${file}`, import.meta.url))) as Obj, file);
// These cold starts test the INFERRED completion (exporter 2.0.0 bundles do not record it): cf_g01's
// 2.0.0 recording (replay-legacy-2.0/). Its 2.1.0 re-recording dispatches the recorded completion,
// with the members rebuilt the same way (replay-phase-completions twin, FIGHT segment oracle).
const G01 = fromBundle(readReplayFile(fileURLToPath(oracleBundleUrl('cf_g01_cvo_disruption_vs_disruption_1_4001')!)) as Obj, 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz (2.0.0)');
const G11 = load('g11_cvc_take_and_hold_mirror_2_4011.json.gz');

// FightPhase builds one RNGService on entry; nothing else of its entry is reproduced here.
const FIGHT_STUB: PhaseHandler = { phase: Phase.FIGHT, actionTypes: new Set(), validate: () => ({ valid: false }), process: () => ({ success: false }), enter: (ctx) => void ctx.seeds.newRng() };
/** FightPhase's entry writes (the stub does not make them). */
const FIGHT_ENTRY_FLAG = /^units\.[^.]+\.flags\.(was_eligible_to_fight|is_engaged|fight_priority)$/;

const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(canonicalizeNumbers(sanitizeForJson(v) as Obj)));
function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)])) diff((a as Obj)[k], (b as Obj)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path);
}
/** Hashed (state + extended) paths where the two states differ. */
function hashedDiff(engine: Obj, godot: Obj): string[] {
  const out: string[] = [];
  for (const view of [stateHashView, extendedStateHashView]) diff(norm(view(sanitizeForJson(engine) as Obj)), norm(view(sanitizeForJson(godot) as Obj)), '', out);
  return out;
}
function godotAfter(source: ReplaySource, step: number): Obj {
  const s = cloneValue(source.initialState) as Obj;
  for (let i = 0; i <= step; i++) for (const b of source.steps[i].batches ?? []) applyChanges(s, b.changes);
  return s;
}

/** FIGHT segment `seg` with the stub: the engine's state at its entry hash point, the report. */
function enterFight(source: ReplaySource, seg: number) {
  const snaps = new Map<number, Obj>();
  // The live state object at each hash point: after replaySegments returns it holds the state the
  // segment ended with (the completing action's tail, e.g. the HI move, included).
  const live = new Map<number, Obj>();
  const ctxFor: SegmentOptions['ctxFor'] = (src, entry) =>
    segmentContext(src, entry, { registry: new PhaseRegistry([...PORTED_PHASE_HANDLERS.filter((h) => h.phase !== Phase.FIGHT), FIGHT_STUB]) });
  const rep = replaySegments(source, Phase.FIGHT, {
    ctxFor,
    beforeAction: (s) => void applyTokenLoadoutStamping(s),
    atHashPoint: (s, st) => {
      if (!snaps.has(st.step)) snaps.set(st.step, cloneValue(s) as Obj);
      live.set(st.step, s);
    },
  })[seg];
  const entryStep = rep.entry.enterStep;
  return { rep, atEntry: snaps.get(entryStep) ?? null, entryStep, beforeNext: live.get(entryStep) ?? null };
}

function checkEntry(source: ReplaySource, seg: number, hiUnit = ''): void {
  const { rep, atEntry, entryStep, beforeNext } = enterFight(source, seg);
  const line = formatSegment(rep);
  assert.ok((rep.inferredActions ?? 0) >= 1, `the completion was inferred: ${line}`);
  assert.ok(atEntry !== null, `the engine reached the FIGHT entry hash point: ${line}`);
  assert.equal(Number(atEntry!.meta.phase), Phase.FIGHT, `the engine left CHARGE: ${line}`);
  assert.notEqual(rep.stop?.phase, Phase.CHARGE, `no stop in CHARGE: ${line}`);
  assert.notEqual(rep.stop?.reason, 'rng_counter_mismatch', line);
  const d = hashedDiff(atEntry!, godotAfter(source, entryStep)).filter((p) => !FIGHT_ENTRY_FLAG.test(p));
  assert.deepEqual(d, [], `Charge-side writes at the FIGHT entry equal Godot's: ${line}`);
  if (hiUnit !== '') {
    // ChargePhase completed the phase before applying the HI move: Godot's move (and the attached
    // CHARACTERs riding it) shows up only in the next action's unrecorded diffs. The engine made it
    // in the same order: compare its state once the completing action finished with Godot's after that action, on the paths
    // Godot wrote there outside the action itself.
    assert.ok(beforeNext !== null, line);
    const next = source.steps[entryStep + 1];
    const unrecorded = (next.batches ?? []).slice(1).flatMap((b) => b.changes.map((c) => String(c.path)));
    assert.ok(unrecorded.some((p) => p.startsWith(`units.${hiUnit}.models.`)), `Godot's HI move is in the next action's unrecorded diffs: ${unrecorded}`);
    const later = hashedDiff(beforeNext!, godotAfter(source, entryStep + 1)).filter((p) => !FIGHT_ENTRY_FLAG.test(p));
    const hiPaths = later.filter((p) => unrecorded.some((u) => p === u || p.startsWith(u + '.')));
    assert.deepEqual(hiPaths, [], `the engine's HI move equals Godot's: ${line}`);
  }
}

test('cold start after a recorded END_CHARGE, the HI offer declined: cf_g01 FIGHT#3', () => checkEntry(G01, 3));
test('cold start after a recorded END_CHARGE, HI used and the roll failed (CP + usage in the phase step): cf_g01 FIGHT#4', () => checkEntry(G01, 4));
test('cold start after a recorded USE_HEROIC_INTERVENTION: the move read from the next action (cf_g01 FIGHT#2)', () => checkEntry(G01, 2, 'U_DEFFKILLA_WARTRIKE_B'));
test('cold start mid-HI where the rebuilt 2D6 / mode decide 11.04 (g11 FIGHT#1)', () => {
  const { rep } = enterFight(G11, 1);
  assert.equal((rep.stop?.detail ?? '').includes('refused'), false, formatSegment(rep));
  assert.notEqual(rep.stop?.phase, Phase.CHARGE, formatSegment(rep));
});
