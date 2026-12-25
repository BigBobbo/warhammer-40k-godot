// GODOT DEFECT Y6-20: FightPhase._scan_newly_eligible_units_after_consolidation leaves out every unit stamped
// was_eligible_to_fight, so an enemy unit that was eligible this phase but never selected to fight is not forced when
// an Engaging Consolidation engages it. 12.08 AFTER MOVING: "If one or more enemy units engaged with your unit have not
// been selected to fight this phase, your opponent must select each of those units, one at a time".
//  A: the enemy was eligible earlier (its foe died) and is not engaged when the step begins: faithful raises no forced
//     selection (the sequencer still sees it, so the fight falls to the picker, with no prompt for its owner);
//  B: the enemy's player passed (p.74) and the step's start closed it (marked fought, fight_done_turn): faithful never
//     lets it fight. Fixed: both are forced, selected by their owner, then the step resumes.
// Board: the gut port test_global_consolidation_11e's layout (fight harness); U_M (P1) fought, consolidates 1.5" into U_X.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Action } from '../src/core/index.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { FIGHT_DONE_FLAG, markFought, turnKey } from '../src/rules/fight-sequencer.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { FightGame, Obj } from './support/fight-harness.ts';

function board(fixed: boolean, passed: boolean): { g: FightGame; r: Obj } {
  const g = fightGame({
    U_A: infantry('U_A', 1, 500, 500, {}, { name: 'Fighters', modelId: 'a0' }),
    U_B: infantry('U_B', 2, 560, 500, {}, { name: 'Enemy', modelId: 'b0' }),
    U_M: infantry('U_M', 1, 800, 800, {}, { name: 'Mover', modelId: 'm0' }),
    U_X: infantry('U_X', 2, 939, 800, {}, { name: 'Unselected', modelId: 'x0' }),
  });
  if (fixed) withGodotDefectsFixed(g.ctx, 'Y6-20');
  const u = g.state.units as Obj;
  // set after the phase entry, which clears the stamps: U_M fought earlier this phase, U_X was eligible but never selected
  u.U_M.flags.was_eligible_to_fight = true;
  u.U_X.flags.was_eligible_to_fight = true;
  g.exec({ type: 'END_PILE_IN', player: 1 } as Action);
  g.exec({ type: 'END_PILE_IN', player: 2 } as Action);
  g.setFp((L) => {
    let q = L.sequencer_11e!;
    for (const id of ['U_A', 'U_B', 'U_M']) q = markFought(q, id);
    L.sequencer_11e = q;
    (L.units_that_fought as string[]).push('U_A', 'U_B', 'U_M');
  });
  assert.ok(g.exec({ type: 'END_FIGHT', player: 1 } as Action).success);
  if (passed) {
    // what _begin_consolidation_step_11e leaves on a unit whose player passed (p.74): fought in the sequencer, done flag
    g.setFp((L) => { L.sequencer_11e = markFought(L.sequencer_11e!, 'U_X'); });
    u.U_X.flags[FIGHT_DONE_FLAG] = turnKey(g.state as never);
  }
  assert.equal(g.fp().consolidating_player_11e, 1);
  const r = g.exec({ type: 'CONSOLIDATE', unit_id: 'U_M', movements: { '0': { x: 860, y: 800 } }, player: 1 } as Action);
  assert.ok(r.success, JSON.stringify(r).slice(0, 300));
  return { g, r };
}

const sel = (g: FightGame): string[] => g.available().filter((a) => a.type === 'SELECT_FIGHTER').map((a) => `${String(a.unit_id)}/P${String(a.player)}`);

test('Y6-20 A: an enemy eligible earlier but never selected, engaged by the move: faithful raises no forced selection; fixed forces it', () => {
  const f = board(false, false);
  assert.ok(!f.r.forced_by_consolidation, 'faithful: the scan skips the stamped unit');
  const x = board(true, false);
  assert.equal(x.r.forced_by_consolidation, true, 'fixed: 12.08 forces it');
  assert.equal(x.g.fp().current_selecting_player, 2, 'its owner selects it');
  assert.deepEqual(sel(x.g), ['U_X/P2']);
  assert.ok(x.g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_X', player: 2 } as Action).success);
  assert.ok(x.g.exec({ type: 'SKIP_UNIT', unit_id: 'U_X', player: 2 } as Action).success);
  assert.ok(x.g.available().some((a) => a.type === 'END_CONSOLIDATION'), 'the Consolidate step resumes');
});

test('Y6-20 B: an enemy whose player passed (p.74), engaged by the move: faithful never lets it fight; fixed reopens and forces it', () => {
  const f = board(false, true);
  assert.ok(!f.r.forced_by_consolidation);
  assert.deepEqual(sel(f.g), [], 'faithful: no fight for it');
  assert.ok(f.g.available().some((a) => a.type === 'END_CONSOLIDATION' || a.type === 'CONSOLIDATE'), 'faithful: the step just goes on');
  const x = board(true, true);
  assert.equal(x.r.forced_by_consolidation, true);
  assert.equal((x.g.state.units as Obj).U_X.flags[FIGHT_DONE_FLAG], undefined, 'fixed: the done flag is cleared');
  assert.notEqual(x.g.fp().sequencer_11e!.fought.U_X, true, 'and the sequencer reopens it');
  assert.deepEqual(sel(x.g), ['U_X/P2']);
  assert.ok(x.g.exec({ type: 'SELECT_FIGHTER', unit_id: 'U_X', player: 2 } as Action).success);
  assert.ok(x.g.exec({ type: 'SKIP_UNIT', unit_id: 'U_X', player: 2 } as Action).success);
  assert.ok(x.g.available().some((a) => a.type === 'END_CONSOLIDATION'), 'the Consolidate step resumes');
});
