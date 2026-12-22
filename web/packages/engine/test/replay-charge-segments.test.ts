// Checklist 2.14 exit oracle: per-phase SEGMENT replay of CHARGE in the four
// codex-free games (src/replay/segments.ts), both hashes and the RNG counter at
// every hash point.
//
// The entry: Godot enters CHARGE by completing SHOOTING. Until SHOOTING is ported
// (item 2.13) the engine has no ShootingPhase._on_phase_exit, which removes
// has_shot / performed_action and the Shooting kill bookkeeping, so the
// unassisted entry differs from Godot ONLY on those paths (asserted below). The
// ASSISTED run (SegmentOptions.assistUnportedEntry, CLI --assist-entry) stands in
// for that exit with Godot's recorded writes of the entry phase step; CHARGE's
// own enter then runs as usual. With it every CHARGE segment of the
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
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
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

test('the four codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

const ok = (r: SegmentReport): boolean => r.status === 'exact' || r.status === 'exact_to_exit';
const getIn = (o: unknown, path: string): any => path.split('.').reduce((v: any, k) => (v === null || v === undefined ? undefined : v[k]), o);

// Since FIGHT (2.15, session Y6) is registered, the exit is no longer an
// exit check (only wrong writes failed it) but Godot's FIGHT entry hash, both
// views. Measured 2026-12-22 (Y6 merge of e19768e): 28 of 40 CHARGE segments
// are exact through it. The other 12 all end with an AI Heroic Intervention
// that Godot took in UNRECORDED actions (no USE_HEROIC_INTERVENTION step):
// chargeUnrecordedCompletion answers the pending offer with
// DECLINE_HEROIC_INTERVENTION, so at the FIGHT entry the engine has not spent
// the CP and has no heroic_intervention_11e use. Asserted exactly (those two
// paths and nothing else) so the gap is visible and any other drift fails.
const HI_GAP_PER_GAME: { [file: string]: number } = {
  'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz': 3,
  'cf_g02_ovo_disruption_vs_priority_assets_3_4002.json.gz': 2,
  'cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz': 1,
  'cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz': 6,
};

function pathDiff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)])) pathDiff((a as Obj)[k], (b as Obj)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path);
}

for (const file of CF) {
  test(`CHARGE segments are exact through the exit in ${file} (assisted SHOOTING exit; FIGHT entry hash checked)`, () => {
    const source = load(file);
    const snaps = new Map<number, Obj>();
    const reps = replaySegments(source, Phase.CHARGE, { ...UI, assistUnportedEntry: true, atHashPoint: (s, st) => void snaps.set(st.step, cloneValue(s)) });
    assert.equal(reps.length, 10, 'ten Charge phases');
    const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(canonicalizeNumbers(sanitizeForJson(v) as Obj)));
    let hiGap = 0;
    for (const r of reps) {
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      if (r.exitCheck) assert.deepEqual(r.exitCheck.wrong, [], formatSegment(r));
      if (ok(r)) continue;
      // the unrecorded Heroic Intervention gap, at the FIGHT entry and nowhere else
      assert.equal(r.stop?.step, r.exitStep, `stops only at the FIGHT entry: ${formatSegment(r)}`);
      assert.equal(r.stop?.reason, 'hash_mismatch', formatSegment(r));
      const godot = cloneValue(source.initialState);
      for (let i = 0; i <= r.exitStep!; i++) {
        const st = source.steps[i];
        for (const b of st.batches ?? []) applyStateChanges(godot, b.changes);
        if (st.residual?.length) applyStrictOps(godot, st.residual);
      }
      const eng = snaps.get(r.exitStep!)!;
      const out: string[] = [];
      pathDiff(norm(stateHashView(eng)), norm(stateHashView(godot)), '', out);
      pathDiff(norm(extendedStateHashView(eng)), norm(extendedStateHashView(godot)), 'X', out);
      assert.equal(out.length, 2, `${formatSegment(r)}: ${out.join(', ')}`);
      const cp = out.find((p) => /^players\.[12]\.cp$/.test(p));
      const use = out.find((p) => /^X\.stratagem_manager\.usage_history\.[12]\.\d+$/.test(p));
      assert.ok(cp !== undefined && use !== undefined, `${formatSegment(r)}: ${out.join(', ')}`);
      const player = cp.split('.')[1];
      assert.equal(use.split('.')[3], player, 'the same player');
      assert.equal(Number(getIn(eng, cp)), Number(getIn(godot, cp)) + 1, 'the engine did not spend the 1 CP');
      assert.equal(String(getIn(godot, use.slice(2))?.stratagem_id), 'heroic_intervention_11e');
      assert.equal(getIn(eng, use.slice(2)), undefined);
      hiGap++;
    }
    assert.equal(hiGap, HI_GAP_PER_GAME[file], 'segments with the unrecorded Heroic Intervention gap');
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
