// The FIGHT phase exit oracle (checklist 2.15): every FIGHT segment of the four
// codex-free games, replayed through the ENGINE from Godot's state at its entry
// (src/replay/segments.ts), matches Godot at every hash point — main hash,
// extended hash (board + managers) and the RNG test-seed counter — up to the
// exit into SCORING (not ported yet: `exact_to_exit`, no wrong exit write).
//
// No assist: the segments run with segments.ts' default context
// (segmentContext: Godot's seed counter, recorded window decisions, secondary
// deck stream; the leaving CHARGE phase's unrecorded completion — END_CHARGE,
// the Heroic Intervention decision / move — is inferred by session Y5's
// CHARGE handler). The chained CHARGE -> FIGHT replay below follows each FIGHT
// segment from the CHARGE entry before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);

test('the codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

for (const file of CF) {
  test(`every FIGHT segment of ${file} is exact (both hashes, RNG counter) up to the exit into SCORING`, () => {
    const source = load(file);
    const reps = replaySegments(source, Phase.FIGHT, { checkExtendedHash: true, beforeAction: (s) => void applyTokenLoadoutStamping(s) });
    assert.ok(reps.length >= 10, `${reps.length} FIGHT segments`);
    const bad = reps.filter((r) => r.status !== 'exact' && r.status !== 'exact_to_exit');
    assert.deepEqual(bad.map(formatSegment), []);
    for (const r of reps) {
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      if (r.exitCheck) assert.deepEqual(r.exitCheck.wrong, [], formatSegment(r));
    }
  });
}

// Chained CHARGE -> FIGHT: each FIGHT segment is followed from the entry of
// the CHARGE segment before it (CHARGE entered with the recorded writes of its
// unported SHOOTING exit), through CHARGE's actions, its unrecorded completion
// and every FIGHT hash point. Was 23/40 before Y5c's inference (2026-12-22).
import { chainedFightSegments } from './support/fight-segments.ts';

test('chained CHARGE -> FIGHT replay: all 40 FIGHT segments exact to the exit', () => {
  let exact = 0;
  let total = 0;
  const notExact: string[] = [];
  for (const file of CF) {
    const source = load(file);
    for (const r of chainedFightSegments(source, { checkExtendedHash: true, beforeAction: (s) => void applyTokenLoadoutStamping(s) })) {
      total++;
      if (r.exact) exact++;
      else notExact.push(`${r.label} FIGHT#${r.segment}: ${r.stop?.reason} at step ${r.stop?.step} ${r.stop?.detail ?? ''}`);
    }
  }
  assert.equal(total, 40);
  assert.equal(exact, 40, notExact.join('\n'));
});

// AI driver duck-type: the registered FIGHT handler exposes availableActions
// (FightPhase.get_available_actions), and every action it offers validates —
// checked at every FIGHT hash point of one codex-free game.
import { segmentContext } from '../src/replay/segments.ts';
import type { EngineContext } from '../src/core/registry.ts';

test('the registered FIGHT handler exposes availableActions / afkPlayer / timeoutAction; every offered and every timeout action validates at every FIGHT hash point (cf_g01)', () => {
  const source = load(CF[0]);
  let ctx: EngineContext | null = null;
  let points = 0;
  let offered = 0;
  let uiCues = 0;
  let y65 = 0;
  let timeoutActions = 0;
  let timeoutNull = 0;
  let timeoutRefused1208 = 0;
  const bad: string[] = [];
  const reps = replaySegments(source, Phase.FIGHT, {
    checkExtendedHash: true,
    ctxFor: (src, entry) => (ctx = segmentContext(src, entry)),
    beforeAction: (s) => void applyTokenLoadoutStamping(s),
    atHashPoint: (s, st) => {
      if (ctx === null || Number(s.meta.phase) !== Phase.FIGHT) return;
      const h = ctx.registry.get(Phase.FIGHT) as unknown as { availableActions?: (c: EngineContext, st: Obj) => Obj[]; validate: (c: EngineContext, st: Obj, a: Obj) => { valid: boolean; errors?: string[] } };
      assert.equal(typeof h.availableActions, 'function');
      points++;
      // turn timer hooks: pure, and every non-null timeout action validates
      const tt = h as unknown as { afkPlayer: (c: EngineContext, st: Obj) => number; timeoutAction: (c: EngineContext, st: Obj) => Obj | null };
      const before = JSON.stringify(s);
      const afk = tt.afkPlayer(ctx, s);
      assert.ok([0, 1, 2].includes(afk), `afkPlayer ${afk}`);
      const ta = tt.timeoutAction(ctx, s);
      assert.equal(JSON.stringify(s), before, 'the timer hooks do not write');
      if (ta === null) timeoutNull++;
      else {
        timeoutActions++;
        const tv = h.validate(ctx, s, ta);
        // as Godot (NetworkManager.gd:3141-3156): during an Engaging Consolidation's forced fights the
        // consolidating player's END_FIGHT is submitted and refused (12.08); the timer re-arms.
        if (!tv.valid && (tv.errors ?? []).join().includes('(12.08)')) timeoutRefused1208++;
        else if (!tv.valid) bad.push(`step ${st.step}: timeoutAction ${JSON.stringify(ta)} -> ${(tv.errors ?? []).join('; ')}`);
      }
      for (const a of h.availableActions!(ctx, s)) {
        offered++;
        // FightPhase.gd:4570: a UI cue (the attack-assignment panel / AIDecisionMaker builds ASSIGN_ATTACKS from it), never dispatched.
        if (a.type === 'ASSIGN_ATTACKS_UI') {
          uiCues++;
          continue;
        }
        const v = h.validate(ctx, s, a);
        if (v.valid) continue;
        // GODOT DEFECT Y6-5 (copied): END_FIGHT offered during an Engaging Consolidation's forced fights, refused by validation.
        if (a.type === 'END_FIGHT' && (v.errors ?? []).join().includes('(12.08)')) {
          y65++;
          continue;
        }
        bad.push(`step ${st.step}: ${JSON.stringify(a).slice(0, 160)} -> ${(v.errors ?? []).join('; ')}`);
      }
    },
  });
  assert.ok(reps.every((r) => r.status === 'exact' || r.status === 'exact_to_exit'));
  assert.ok(points > 50 && offered > points, `${points} hash points, ${offered} offered actions`);
  assert.deepEqual(bad, []);
  assert.ok(uiCues > 0);
  assert.equal(y65, 1, 'the one Engaging Consolidation of cf_g01 (step 918)');
  assert.ok(timeoutActions > 0 && timeoutNull > 0, `${timeoutActions} timeout actions, ${timeoutNull} null`);
  assert.equal(timeoutRefused1208, 1, 'the one Engaging Consolidation of cf_g01 (step 918)');
});
