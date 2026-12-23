// 18.04 tactical disembark, then the unit's move (R1's g71 / g72, exporter 2.1.0,
// byte-identical copies of claude/w40k-r1-recordings ebd89b2f replay-extra/ g71, g72, kept in
// test/fixtures/replay-movement/ (out of the setup-offer corpus scan of replay-extra/, which
// flags a FORMATIONS DECLARE_RESERVES offer over the 50% limit in both: Y2's, reported).
// MovementPhase._process_confirm_disembark ends with call_deferred(
// "_initialize_movement_for_disembarked_unit"): Godot runs it in the idle frame after
// CONFIRM_DISEMBARK, so the AI's next action (CONFIRM_UNIT_MOVE of the disembarked unit:
// g71 action 56, g72 action 59) finds its NORMAL move open. The replay and the AI driver
// call no endOfFrame; the engine flushed the deferred set-up only in process(), after
// validation, and refused the move ('No active move for unit'). Validation and the
// available actions now see the state with the deferred set-up done.
//
// Run without the token loadout-stamping emulation (godot-ui-effects): in these AI
// recordings Godot stamps the disembarked Burna Boyz lazily, when the AI's planning first
// reads their weapons (g71 step 79, an AI move-assignment pass; g72 step 109, the CHARGE
// entry), not one hash point after they are set up as the emulation assumes (port-inventory N17).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import type { ReplaySource } from '../src/replay/source.ts';
import { formatSegment, replaySegments, segmentContext } from '../src/replay/segments.ts';
import { cloneValue } from '../src/core/diff.ts';
import type { State } from '../src/core/registry.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = new URL('./fixtures/replay-movement/', import.meta.url);
const load = (f: string): ReplaySource => toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
const G71 = 'g71_cvo_disruption_vs_reconnaissance_2_4071.json.gz';
const G72 = 'g72_ovc_priority_assets_vs_priority_assets_1_4072.json.gz';

test('g72 MOVEMENT#1: CONFIRM_DISEMBARK then the Burna Boyz CONFIRM_UNIT_MOVE (action 59) — the segment is exact', () => {
  const src = load(G72);
  const r = replaySegments(src, Phase.MOVEMENT)[1];
  assert.equal(r.status, 'exact', formatSegment(r));
  assert.equal(r.actionsReplayed, 36, formatSegment(r));
});

test('g71 MOVEMENT#1: the disembarked unit\'s move (action 56) is accepted and hash-exact; the segment runs to Godot\'s lazy loadout stamp (action 65, step 79)', () => {
  const src = load(G71);
  let afterDisembark: State | null = null;
  const reps = replaySegments(src, Phase.MOVEMENT, {
    atHashPoint: (s, st) => {
      if (st.kind === 'action' && st.action?.type === 'CONFIRM_DISEMBARK' && st.action?.actor_unit_id === 'U_BURNA_BOYZ_A') afterDisembark = cloneValue(s);
    },
  });
  const r = reps[1];
  assert.equal(r.stop?.index, 65, formatSegment(r));
  assert.equal(r.stop?.step, 79, formatSegment(r));
  assert.equal(r.stop?.reason, 'hash_mismatch', formatSegment(r));
  // Right after CONFIRM_DISEMBARK (the deferred set-up still pending in phase_state), the
  // phase offers the unit's move as Godot's get_available_actions does after the idle frame.
  assert.ok(afterDisembark !== null);
  const s = afterDisembark as State;
  assert.deepEqual((s.phase_state as { movement: { _deferred_disembark_init: string[] } }).movement._deferred_disembark_init, ['U_BURNA_BOYZ_A']);
  const ctx = segmentContext(src, r.entry);
  const offers = movementPhase.availableActions(ctx, s).filter((a) => a.actor_unit_id === 'U_BURNA_BOYZ_A').map((a) => String(a.type));
  assert.ok(offers.includes('CONFIRM_UNIT_MOVE'), offers.join(' '));
  const v = movementPhase.validate(ctx, s, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_BURNA_BOYZ_A', player: 2 });
  assert.equal(v.valid, true, JSON.stringify(v));
  // validate / availableActions read a copy: the live state still holds the pending set-up.
  assert.equal(((s.phase_state as { movement: { active_moves: object } }).movement.active_moves as Record<string, unknown>).U_BURNA_BOYZ_A, undefined);
});
