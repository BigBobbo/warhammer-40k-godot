// Checklist 2.13 exit oracle: per-phase SEGMENT replay of SHOOTING in the four
// codex-free games (src/replay/segments.ts), every hash point (state hash,
// extended hash, test-seed RNG counter) of every action checked.
//
//   * entryFrom 'after': each segment starts from Godot's own state AFTER the
//     MOVEMENT -> SHOOTING transition and re-enters SHOOTING on it (its one
//     construction draw, `var _rng = RulesEngine.make_rng()`, put back): all
//     40 segments are exact through every action AND the exit into CHARGE
//     (session Y5's handler enters it).
//   * entryFrom 'complete' (the harness default, with the 2.10 recorded-missions
//     stand-in): the engine itself completes MOVEMENT (session Y3) and enters
//     SHOOTING. All 40 are exact end to end, on the exporter 2.1.0 corpus and
//     on the 2.0.0 recordings (replay-legacy-2.0) alike. Before the segment
//     replay rebuilt the leaving MOVEMENT phase's members (SegmentReport.
//     leavingLocal) it was 36 on 2.1.0 / 33 on 2.0.0: the entry started from
//     Godot's state right after the last RECORDED MOVEMENT action stopped there
//     at END_MOVEMENT (g01#2; on 2.0.0 also g01#4, g02#4/#5: a second
//     END_MOVEMENT was inferred) or USE_RAPID_INGRESS (g01#6, g02#6, g08#6: the
//     unrecorded set-up was not made). On 2.1.0 the rebuilt MOVEMENT stretch
//     starts with COMMAND's recorded END_COMMAND (recorded after the MOVEMENT
//     entry step), applied from the recording (drive entryCompletionPending).
//     The rebuild and the inferred unrecorded Rapid Ingress set-up are Y3 47da358 /
//     03437cd.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';
import { cloneValue } from '../src/core/diff.ts';
import type { EngineContext, PhaseHandler } from '../src/core/registry.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

test('four codex-free games', () => assert.equal(CF.length, 4));

let completeExact = 0;
for (const file of CF) {
  test(`SHOOTING segments of ${file}: every action exact, through the CHARGE entry`, () => {
    const source = load(file);
    const after = replaySegments(source, Phase.SHOOTING, { ...UI, entryFrom: 'after', entryDraws: 1 });
    assert.equal(after.length, 10);
    for (const r of after) {
      assert.equal(r.status, 'exact', formatSegment(r));
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      assert.equal(r.exitPhase, Phase.CHARGE, formatSegment(r));
    }
    const complete = replaySegments(source, Phase.SHOOTING, recordedMissions(source).options(UI));
    for (const r of complete) {
      if (r.status === 'exact') {
        completeExact++;
        assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
        continue;
      }
      // Only the MOVEMENT -> SHOOTING transition (session Y3's exit) may stop a segment, before any SHOOTING action.
      assert.equal(r.actionsReplayed, 0, formatSegment(r));
      assert.ok(r.stop?.phase === Phase.MOVEMENT || /after entering SHOOTING/.test(r.stop?.detail ?? ''), formatSegment(r));
    }
  });
}

// 36 (2.1.0; 33 on 2.0.0) before the segment replay rebuilt the leaving MOVEMENT
// phase's members (SegmentReport.leavingLocal): its unrecorded END_MOVEMENT now
// sees them, so the MOVEMENT -> SHOOTING transition no longer stops any segment.
test('with MOVEMENT completed by the engine, 40 of 40 SHOOTING segments are exact end to end', () => {
  assert.equal(completeExact, 40);
});

test('the registered SHOOTING handler exposes availableActions, and every offered action validates (cf games, every SHOOTING hash point)', () => {
  type Avail = { availableActions?: (c: EngineContext, s: Obj) => Obj[] };
  let points = 0;
  let stamped = 0;
  const types = new Map<string, number>();
  for (const file of CF) {
    const source = load(file);
    let ctx: EngineContext | null = null;
    const opts = recordedMissions(source).options({
      ...UI,
      atHashPoint: (s: Obj) => {
        if (ctx === null || Number(s.meta?.phase) !== Phase.SHOOTING) return;
        const h = ctx.registry.get(Phase.SHOOTING) as unknown as PhaseHandler & Avail;
        assert.equal(typeof h.availableActions, 'function');
        const st = cloneValue(s);
        const direct = cloneValue(s);
        const offered = h.availableActions!(ctx, st);
        assert.deepEqual(offered, availableActions(shootingFor(ctx, direct, null)), `${file}: handler = ShootingPhase.get_available_actions`);
        // Godot's get_available_actions runs on the live GameState and its queries stamp lazily
        // resolved loadouts into it (hashed): the handler must leave exactly the same writes.
        assert.deepEqual(st, direct, `${file}: availableActions writes the caller's state as Godot's get_available_actions does`);
        if (JSON.stringify(st) !== JSON.stringify(s)) stamped++;
        for (const a of offered) {
          const v = h.validate(ctx, st, a as never);
          assert.equal(v.valid, true, `${file}: offered ${JSON.stringify(a)} does not validate: ${(v.errors ?? []).join('; ')}`);
          types.set(String(a.type), (types.get(String(a.type)) ?? 0) + 1);
        }
        points++;
      },
    });
    const ctxFor = opts.ctxFor!;
    replaySegments(source, Phase.SHOOTING, { ...opts, ctxFor: (src, entry) => (ctx = ctxFor(src, entry)) });
  }
  assert.ok(points > 100, `${points} hash points`);
  assert.ok(stamped > 0, 'some hash point had loadouts left to stamp (the live-state write is exercised)');
  for (const t of ['SELECT_SHOOTER', 'SKIP_UNIT', 'END_SHOOTING']) assert.ok((types.get(t) ?? 0) > 0, `${t} offered: ${JSON.stringify([...types])}`);
});
