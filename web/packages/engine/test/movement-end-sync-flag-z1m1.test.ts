// GODOT DEFECT Z1-M1 (src/phases/movement/end.ts completeMovementPhase, .llm/godot-defects-copied.md):
// an AI (synchronous) movement_phase_end stratagem use is applied inside END_MOVEMENT, whose
// phase_completed (StratagemManager.on_phase_end -> the codex clear) runs before Godot applies the
// action's result again after the transition. So the effect flag the use set survives the phase exit:
// g110's Ork AI used DUBIOUS RESTRAINT at both its movement ends and Godot's END_MOVEMENT result
// (`_replay_diffs`) carries `units.<id>.flags.ork11e_dubious_restraint`, still set in the Shooting phase.
// Standalone pin for the end.ts change: warm entry before each recorded END_MOVEMENT, the recorded AI
// decisions, then the flag must be in the result and still set in the state after the transition.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fromBundle } from '../src/replay/source.ts';
import { warmEntryBeforeAction } from '../src/replay/segments.ts';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
const url = new URL('./fixtures/replay-coverage/g110_cvo_priority_assets_vs_reconnaissance_1_5110.json.gz', import.meta.url);
const raw = JSON.parse(gunzipSync(readFileSync(url)).toString()) as Dict;
const src = fromBundle(raw, 'g110');
const FLAG = 'ork11e_dubious_restraint';

const uses = ((raw.ai_window_decisions ?? []) as Dict[]).filter((d) => d.ctx?.window_id === 'movement_phase_end' && d.decision?.use === true && d.decision?.name === 'DUBIOUS RESTRAINT');

test('g110 records two AI DUBIOUS RESTRAINT uses at movement_phase_end, each on an END_MOVEMENT whose Godot result sets the flag', () => {
  assert.equal(uses.length, 2);
  for (const d of uses) {
    const a = raw.actions[d.next_action_index].action as Dict;
    assert.equal(a.type, 'END_MOVEMENT');
    const godot = (a._replay_diffs as Dict[]).find((c) => c.path === `units.${d.decision.target_unit_id}.flags.${FLAG}`);
    assert.ok(godot && godot.op === 'set' && typeof godot.value === 'string', `Godot's END_MOVEMENT result sets ${FLAG} on ${d.decision.target_unit_id}`);
  }
});

for (const d of uses) {
  const idx = Number(d.next_action_index);
  const uid = String(d.decision.target_unit_id);
  test(`Z1-M1: a synchronous DUBIOUS RESTRAINT (${uid}, action ${idx}) keeps its flag after the movement phase exits`, () => {
    const a = raw.actions[idx].action as Dict;
    const godot = (a._replay_diffs as Dict[]).find((c) => c.path === `units.${uid}.flags.${FLAG}`) as Dict;
    const we = warmEntryBeforeAction(src, idx);
    assert.equal(we.state.meta.phase, Phase.MOVEMENT);
    assert.equal((we.state.units[uid].flags ?? {})[FLAG], undefined, 'not set before END_MOVEMENT');
    const action = Object.fromEntries(Object.entries(cloneValue(a) as Dict).filter(([k]) => !k.startsWith('_') && k !== 'timestamp'));
    const r = dispatch(we.ctx, we.state, action as never);
    assert.equal(r.success, true, r.error);
    assert.ok(!hasPendingStratagemWindow(we.state), 'the AI answered the window synchronously');
    assert.equal(we.state.meta.phase, Phase.SHOOTING, 'the phase exited');
    assert.ok(r.changes.some((c) => c.op === 'set' && c.path === `units.${uid}.flags.${FLAG}` && c.value === godot.value), 'the flag is in the END_MOVEMENT result, as in Godot');
    assert.equal(we.state.units[uid].flags[FLAG], godot.value, 'the flag is still set after the transition (Godot defect Z1-M1)');
  });
}
