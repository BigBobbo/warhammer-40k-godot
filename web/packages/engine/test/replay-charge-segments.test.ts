// Checklist 2.14 exit oracle: per-phase SEGMENT replay of CHARGE in the four
// codex-free games (src/replay/segments.ts), both hashes and the RNG counter at
// every hash point.
//
// The entry: Godot enters CHARGE by completing SHOOTING. Until SHOOTING is ported
// (item 2.13) the engine has no ShootingPhase._on_phase_exit, which removes
// has_shot / performed_action and the Shooting kill bookkeeping, so the
// unassisted entry differs from Godot ONLY on those paths (asserted below). The
// ASSISTED run stands in for that exit with Godot's recorded writes of the entry
// phase step (a registry entry for the outgoing phase whose exit applies them);
// CHARGE's own enter then runs as usual. With it every CHARGE segment of the
// four games is exact through every action and the exit into FIGHT (no wrong
// exit write; FIGHT's entry is item 2.15).
//
// The exit: Godot never records an action that completed the phase inside
// process_action (END_CHARGE, the decision closing the end-of-phase HEROIC
// INTERVENTION window); the replayer dispatches the one
// CHARGE_PHASE_HANDLER.unrecordedCompletion infers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import type { PhaseHandler } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { PORTED_PHASE_HANDLERS, engineContextFor, formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions, SegmentReport } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { stateHashView, extendedStateHashView } from '../src/state/hash.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { canonicalizeNumbers } from '../src/state/canonical.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(DIR).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

/** The outgoing phase's exit, when the engine has no handler for it: Godot's recorded writes of the entry step. */
const assistedEntry: SegmentOptions['ctxFor'] = (src, entry) => {
  const step = src.steps[entry.enterStep];
  const handlers: PhaseHandler[] = [...PORTED_PHASE_HANDLERS];
  if (!handlers.some((h) => h.phase === entry.fromPhase)) {
    handlers.push({
      phase: entry.fromPhase,
      actionTypes: new Set(),
      validate: () => ({ valid: false }),
      process: () => ({ success: false }),
      exit: (_ctx, _state, tx) => {
        for (const b of step.batches ?? []) tx.apply('assisted_exit', b.changes.filter((c) => c.path !== 'meta.phase'));
      },
    });
  }
  return engineContextFor(src, { seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: entry.rngCounter }), registry: new PhaseRegistry(handlers) });
};

test('the four codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

const ok = (r: SegmentReport): boolean => r.status === 'exact' || r.status === 'exact_to_exit';

for (const file of CF) {
  test(`CHARGE segments are exact through the exit in ${file} (assisted SHOOTING exit)`, () => {
    const source = load(file);
    const reps = replaySegments(source, Phase.CHARGE, { ...UI, ctxFor: assistedEntry });
    assert.equal(reps.length, 10, 'ten Charge phases');
    for (const r of reps) {
      assert.ok(ok(r), formatSegment(r));
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      if (r.exitCheck) assert.deepEqual(r.exitCheck.wrong, [], formatSegment(r));
    }
  });

  test(`CHARGE without assistance: only the unported SHOOTING exit differs at the entry in ${file}`, () => {
    const source = load(file);
    const snaps = new Map<number, Obj>();
    const reps = replaySegments(source, Phase.CHARGE, { ...UI, atHashPoint: (s, st) => void snaps.set(st.step, cloneValue(s)) });
    const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(canonicalizeNumbers(sanitizeForJson(v) as Obj)));
    const diff = (a: unknown, b: unknown, path: string, out: string[]): void => {
      if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
        for (const k of new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)])) diff((a as Obj)[k], (b as Obj)[k], path ? `${path}.${k}` : k, out);
        return;
      }
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path);
    };
    // ShootingPhase._on_phase_exit (_clear_phase_flags, kill bookkeeping) and Godot's UI loadout stamping.
    const SHOOTING_EXIT = /^(units\.[^.]+\.flags\.(has_shot|performed_action)|units\.[^.]+\._loadout_(version|checked)|X\.mission_manager\.kills_(per_round|this_round)\b.*|X\.secondary_missions\.units_destroyed_this_turn\b.*|X\.stratagem_manager\.active_effects\b.*)$/;
    for (const r of reps) {
      if (ok(r)) continue;
      assert.equal(r.stop?.step, r.entry.enterStep, `stops only at the entry: ${formatSegment(r)}`);
      const godot = cloneValue(source.initialState);
      for (let i = 0; i <= r.entry.enterStep; i++) {
        const s = source.steps[i];
        for (const b of s.batches ?? []) applyStateChanges(godot, b.changes);
        if (s.residual?.length) applyStrictOps(godot, s.residual);
      }
      const eng = snaps.get(r.entry.enterStep)!;
      const out: string[] = [];
      diff(norm(stateHashView(eng)), norm(stateHashView(godot)), '', out);
      diff(norm(extendedStateHashView(eng)), norm(extendedStateHashView(godot)), 'X', out);
      assert.ok(out.length > 0, formatSegment(r));
      for (const p of out) assert.match(p, SHOOTING_EXIT, `${formatSegment(r)}: ${p}`);
    }
  });
}
