// The FIGHT phase exit oracle (checklist 2.15): every FIGHT segment of the four
// codex-free games, replayed through the ENGINE from Godot's state at its entry
// (src/replay/segments.ts), matches Godot at every hash point — main hash,
// extended hash (board + managers) and the RNG test-seed counter — up to the
// exit into SCORING (not ported yet: `exact_to_exit`, no wrong exit write).
//
// The one assist (test/support/fight-segments.ts, logged and asserted below):
// a CHARGE phase that ends with an AI Heroic Intervention completes inside its
// own unrecorded action (USE_HEROIC_INTERVENTION / APPLY_HEROIC_INTERVENTION_MOVE),
// whose CP spend + seed land before FIGHT's entry hash and whose move lands after
// it. That is CHARGE / AI-driver work, not FIGHT's: the assist copies exactly
// those writes (cp, stratagem usage, RNG counter; the HI unit's charge flags and
// positions) and nothing else. Segments with no Heroic Intervention run unassisted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { fightSegmentOptions } from './support/fight-segments.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);

const ALLOWED_ASSIST = /^(players\.[12]\.cp|stratagem_manager\.usage_history|rng counter \d+ -> \d+|units\.[^.]+\.flags\.(charged_this_turn|heroic_intervention|fights_first)|units\.[^.]+\.models\.\d+\.(position|rotation))$/;

test('the codex-free games are in the corpus', () => {
  assert.equal(CF.length, 4, CF.join());
});

for (const file of CF) {
  test(`every FIGHT segment of ${file} is exact (both hashes, RNG counter) up to the exit into SCORING`, () => {
    const source = load(file);
    const o = fightSegmentOptions(source, true);
    const hiBefore = o.beforeAction!;
    const reps = replaySegments(source, Phase.FIGHT, {
      ...o,
      beforeAction: (s) => {
        applyTokenLoadoutStamping(s);
        hiBefore(s);
      },
    });
    assert.ok(reps.length >= 10, `${reps.length} FIGHT segments`);
    const bad = reps.filter((r) => r.status !== 'exact' && r.status !== 'exact_to_exit');
    assert.deepEqual(bad.map(formatSegment), []);
    for (const r of reps) {
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      if (r.exitCheck) assert.deepEqual(r.exitCheck.wrong, [], formatSegment(r));
    }
    // the assist only ever copied the Heroic Intervention writes
    for (const e of o.hi.log) for (const p of e.paths) assert.match(p, ALLOWED_ASSIST, `step ${e.step}`);
  });
}

test('segments without a preceding Heroic Intervention need no assist', () => {
  let unassisted = 0;
  for (const file of CF) {
    const source = load(file);
    const o = fightSegmentOptions(source, true);
    const reps = replaySegments(source, Phase.FIGHT, o);
    for (const r of reps) {
      if (o.hi.segments.has(r.entry.enterStep)) continue;
      unassisted++;
      assert.ok(r.status === 'exact' || r.status === 'exact_to_exit', formatSegment(r));
    }
  }
  assert.equal(unassisted, 22, `${unassisted} unassisted segments (of 40; 18 follow a Heroic Intervention)`);
});

// Chained CHARGE -> FIGHT, no Heroic Intervention assist: each FIGHT segment is
// followed from the entry of the CHARGE segment before it, so session Y5's
// CHARGE handler replays the charge phase and infers the unrecorded completing
// action from its own phase_state (PhaseHandler.unrecordedCompletion). Measured
// 2026-12-22 on e19768e: 23 of 40 reach the FIGHT exit exact. The 17 others all
// follow an AI Heroic Intervention (each one is assisted above), and stop at the
// FIGHT entry hash or at FIGHT's first actions:
//   * an unrecorded USE_HEROIC_INTERVENTION: chargeUnrecordedCompletion answers
//     the pending offer with DECLINE_HEROIC_INTERVENTION (the recorded phase step
//     shows the heroic_intervention_11e use and its CP), so the engine enters
//     FIGHT with 1 CP more and without the HI move;
//   * the HI move's writes Godot applies after the FIGHT transition (BasePhase
//     applies result.changes after process_action completed the phase) — the
//     engine applies them before the FIGHT entry hash.
// Both are CHARGE / AI-driver behaviour (Y5), reported; the number is asserted
// so a change either way is noticed.
import { chainedFightSegments } from './support/fight-segments.ts';

test('chained CHARGE -> FIGHT replay without the Heroic Intervention assist: 23 of 40 FIGHT segments exact to the exit', () => {
  let exact = 0;
  let total = 0;
  const notExact: string[] = [];
  for (const file of CF) {
    const source = load(file);
    const hi = fightSegmentOptions(source, true).hi;
    for (const r of chainedFightSegments(source, { checkExtendedHash: true, beforeAction: (s) => void applyTokenLoadoutStamping(s) })) {
      total++;
      if (r.exact) exact++;
      else {
        notExact.push(`${r.label} FIGHT#${r.segment}: ${r.stop?.reason} at step ${r.stop?.step}`);
        assert.ok(hi.planned.has(r.fightEnterStep), `${r.label} FIGHT#${r.segment} does not follow a Heroic Intervention but is not exact: ${r.stop?.reason} ${r.stop?.detail}`);
      }
    }
  }
  assert.equal(total, 40);
  assert.equal(exact, 23, notExact.join('\n'));
});

// AI driver duck-type: the registered FIGHT handler exposes availableActions
// (FightPhase.get_available_actions), and every action it offers validates —
// checked at every FIGHT hash point of one codex-free game.
import { fightSegmentCtx } from './support/fight-segments.ts';
import type { EngineContext } from '../src/core/registry.ts';

test('the registered FIGHT handler exposes availableActions / afkPlayer / timeoutAction; every offered and every timeout action validates at every FIGHT hash point (cf_g01)', () => {
  const source = load(CF[0]);
  const o = fightSegmentOptions(source, true);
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
    ...o,
    ctxFor: (src, entry) => (ctx = o.ctxFor!(src, entry)),
    beforeAction: (s) => {
      applyTokenLoadoutStamping(s);
      o.beforeAction!(s);
    },
    atHashPoint: (s, st) => {
      o.atHashPoint!(s, st);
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
