// fixed: PM3 — MissionManager.get_objective_control_summary counts every objective nobody controls as "contested",
// a stand-off and an empty objective alike (Godot; the faithful default). 14.02: "If both players have the same level
// of control ... that objective is not controlled by either player" — a stand-off; an objective with no OC in range is
// simply uncontrolled. Fixed: "contested" only for the stand-off (objective_contested_state), "uncontrolled" otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getObjectiveControlSummary } from '../src/missions/primary/queries.ts';
import type { State } from '../src/core/registry.ts';

/** obj_a P1, obj_b P2, obj_c a stand-off (both sides' OC tie), obj_d nobody in range, obj_e burned. */
function state(fixed?: string[]): State {
  return {
    meta: fixed ? { rules_profile: { fixed } } : {},
    mission_manager: {
      objective_control_state: { obj_a: 1, obj_b: 2, obj_c: 0, obj_d: 0, obj_e: 0 },
      objective_contested_state: { obj_a: false, obj_b: false, obj_c: true, obj_d: false, obj_e: false },
      removed_objectives: [],
      burned_objectives_arr: ['obj_e'],
    },
  } as unknown as State;
}

test('faithful: the stand-off and the empty objective both count as contested (Godot)', () => {
  const s = getObjectiveControlSummary(state());
  assert.deepEqual({ p1: s.player1_controlled, p2: s.player2_controlled, contested: s.contested }, { p1: 1, p2: 1, contested: 2 });
  assert.equal(s.uncontrolled, undefined, 'faithful output keeps its Godot shape');
});

test('fixed PM3: contested = the stand-off only; the empty objective is uncontrolled', () => {
  const s = getObjectiveControlSummary(state(['PM3']));
  assert.deepEqual({ p1: s.player1_controlled, p2: s.player2_controlled, contested: s.contested, uncontrolled: s.uncontrolled }, { p1: 1, p2: 1, contested: 1, uncontrolled: 1 });
  assert.deepEqual(Object.keys(s.objectives), ['obj_a', 'obj_b', 'obj_c', 'obj_d'], 'burned obj_e skipped in both profiles');
});
