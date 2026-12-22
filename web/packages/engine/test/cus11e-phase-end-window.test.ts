// The Codex: Adeptus Custodes "end of any phase" window (src/engine/windows/phase-end.ts:
// PhaseManager._on_phase_completed -> BasePhase.cus11e_open_phase_end_window, BasePhase.gd:631-653).
//
// Oracle: g68 (R1: Custodes Guardians of the Throne vs Orks) recorded 30 AI phase_end decisions
// (SUPERHUMAN FOCUS offers). Replaying its battle-phase segments with the recorded decider (strict:
// window id, player and offer set must equal Godot's), the engine opens every phase_end window Godot
// opened in those segments, with Godot's offers, and no segment stops at a phase_end window.
// Human seat: completing a phase holds it on the window (SUPERHUMAN FOCUS offered); declining
// both players' windows completes the phase; the window opens once per phase; networked games skip it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { formatSegment, replayPhaseSegments, segmentContext } from '../src/replay/segments.ts';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
const url = new URL('./fixtures/replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz', import.meta.url);
const raw = JSON.parse(gunzipSync(readFileSync(url)).toString()) as Dict;
const src = fromBundle(raw, 'g68');
const BATTLE = [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT];

test("g68: the engine opens Godot's phase_end windows with Godot's offers (recorded AI decisions, strict)", () => {
  const recorded = ((raw.ai_window_decisions ?? []) as Dict[]).filter((d) => d.window_id === 'phase_end');
  assert.equal(recorded.length, 30);
  const answered: number[] = [];
  const by = replayPhaseSegments(src, BATTLE, {
    ctxFor: (s, e) => {
      const ctx = segmentContext(s, e);
      const inner = ctx.windowDecider!;
      ctx.windowDecider = {
        decide(w, offers, st) {
          const d = inner.decide(w, offers, st);
          if (w.window_id === 'phase_end') answered.push((inner as unknown as { next: number; decisions: Dict[] }).decisions[(inner as unknown as { next: number }).next - 1].seq);
          return d;
        },
      };
      return ctx;
    },
  });
  const stops: string[] = [];
  let exact = 0;
  for (const [, reps] of by) for (const r of reps) {
    if (r.status === 'exact') exact++;
    else stops.push(formatSegment(r));
  }
  assert.deepEqual(stops.filter((s) => /phase_end/.test(s)), [], 'no segment stops at a phase_end window');
  // every recorded phase_end decision inside an exact battle-phase segment was asked by the engine
  // (a leaving-phase rebuild re-runs a phase's end, so a decision can be asked again there)
  assert.deepEqual([...new Set(answered)].sort((a, b) => a - b), recorded.map((d) => Number(d.seq)).sort((a, b) => a - b), 'every recorded phase_end decision was asked by the engine');
  assert.ok(exact >= 45, `exact battle-phase segments: ${exact}`);
});

test('human seat: a phase end is held on the phase_end window (SUPERHUMAN FOCUS); declining completes the phase; once per phase; not when networked', () => {
  // the engine's SHOOTING state at the hash point before a recorded END_SHOOTING whose phase end Godot's AI was asked
  const states = new Map<number, Dict>();
  replayPhaseSegments(src, [Phase.SHOOTING], { atHashPoint: (s, step) => states.set(step.step, cloneValue(s) as Dict) });
  const human = engineContextFor(src, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  let checked = 0;
  for (const [k, base] of [...states].sort((a, b) => a[0] - b[0])) {
    // exporter 2.1.0: the phase-completing END_SHOOTING is recorded after the phase step it caused
    const next = src.steps[k + 1]?.kind === 'phase' ? src.steps[k + 2] : src.steps[k + 1];
    const a = next?.action as Dict | undefined;
    if (next?.kind !== 'action' || a?.type !== 'END_SHOOTING') continue;
    const st = cloneValue(base) as Dict;
    const r = dispatch(human, st as never, cloneValue(a) as never);
    assert.equal(r.success, true, r.error);
    if (!hasPendingStratagemWindow(st as never)) continue; // nobody had a phase_end card here
    const pend = getPendingStratagemWindow(st as never) as Dict;
    assert.equal(st.meta.phase, Phase.SHOOTING, 'the completion is held');
    assert.equal(pend.window_id, 'phase_end');
    assert.deepEqual(pend.ctx, { phase: 'shooting', window_id: 'phase_end' }, "Godot's recorded ctx (StratagemManager._phase_to_string + window_id)");
    assert.ok(((pend.offers ?? []) as Dict[]).some((o) => String(o.stratagem_id).includes('superhuman_focus')), 'SUPERHUMAN FOCUS offered');
    assert.ok(r.events.some((e) => e.type === 'phase_completion_held' && (e as Dict).reason === 'phase_end_window'));
    // decline every queued phase_end window (active player first, then the other)
    let guard = 0;
    while (hasPendingStratagemWindow(st as never) && guard++ < 4) {
      const p = getPendingStratagemWindow(st as never) as Dict;
      const d = dispatch(human, st as never, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as never);
      assert.equal(d.success, true, d.error);
    }
    assert.equal(st.meta.phase, Phase.CHARGE, 'declined: the phase completes into Charge');
    assert.equal(hasPendingStratagemWindow(st as never), false);
    // networked: no window, the phase completes at once (PhaseManager.gd:447)
    const net = engineContextFor(src, { windowDecider: null, seats: { isAi: () => false, networked: true } });
    const st2 = cloneValue(base) as Dict;
    assert.equal(dispatch(net, st2 as never, cloneValue(a) as never).success, true);
    assert.equal(st2.meta.phase, Phase.CHARGE, 'networked: no phase_end window');
    checked++;
    break;
  }
  assert.equal(checked, 1, 'a recorded END_SHOOTING with a phase_end offer');
});
