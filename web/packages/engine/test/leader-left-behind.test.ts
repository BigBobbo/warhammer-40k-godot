// GODOT DEFECT LEADER-LEFT-BEHIND: the last bodyguard is removed for coherency (03.03) and its leader lives on. Published leader
// text: when the Bodyguard unit is destroyed, its leaders become separate units. Godot leaves the leader tied to the dead unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges } from '../src/core/diff.ts';
import { resetBaseDiffs } from '../src/engine/windows/state.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { enforceCoherencyHook } from '../src/phases/scoring/turn-end.ts';
import { scoringPhase } from '../src/phases/scoring/scoring.ts';

type Obj = { [k: string]: any };
const model = (x: number, alive = true): Obj => ({ id: `m${x}`, alive, current_wounds: alive ? 1 : 0, base_mm: 32, position: { x, y: 400 } });

function table(fixed: boolean, waiting: boolean): { ctx: any; state: any; tx: any } {
  const unit = (id: string, more: Obj): Obj => ({ id, owner: 1, status: 2, attached_to: null, embarked_in: null, flags: {}, meta: { name: id, keywords: [], abilities: [] }, ...more });
  const state: Obj = {
    meta: { active_player: 1, phase: 11, battle_round: 2, ...(fixed ? { rules_profile: { fixed: ['COHERENCY-ONE-GROUP', 'LEADER-LEFT-BEHIND'] } } : { rules_profile: { fixed: ['COHERENCY-ONE-GROUP'] } }) },
    players: {},
    phase_state: { base: {}, scoring: waiting ? { _awaiting_coherency_removal: true, _coherency_removal_pending: [] } : {} },
    units: {
      SQUAD: unit('SQUAD', { attachment_data: { attached_characters: ['LEADER'] }, models: [model(100, false), model(900)] }),
      LEADER: unit('LEADER', { attached_to: 'SQUAD', models: [model(200)] }),
    },
  };
  applyChanges(state as never, resetBaseDiffs());
  const ctx = createEngineContext(nodeEngineData(), { initialState: state as never });
  const tx = { apply: (_b: string, c: any) => applyChanges(state as never, c), emit() {} };
  return { ctx, state, tx };
}

for (const fixed of [true, false]) {
  const name = fixed ? 'fixed (new games)' : 'Godot-faithful';
  const check = (state: Obj): void => {
    assert.equal(state.units.SQUAD.models.some((m: Obj) => m.alive), false);
    assert.equal(state.units.LEADER.models[0].alive, true);
    assert.equal(state.units.LEADER.attached_to, fixed ? null : 'SQUAD');
    assert.deepEqual(state.units.SQUAD.attachment_data.attached_characters, fixed ? [] : ['LEADER']);
  };

  test(`${name}: the player removes the last bodyguard, the leader ${fixed ? 'is a unit of its own' : 'stays tied to it'}`, () => {
    const { ctx, state, tx } = table(fixed, true);
    const r = scoringPhase.process(ctx, state, { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: 'SQUAD', model_id: 'm900', player: 1 } as never, tx);
    assert.equal(r.success, true, JSON.stringify(r));
    check(state);
  });

  test(`${name}: the end of the turn removes the last bodyguard, the leader ${fixed ? 'is a unit of its own' : 'stays tied to it'}`, () => {
    const { ctx, state, tx } = table(fixed, false);
    state.units.LEADER.models.push(model(260)); // the larger group stays
    enforceCoherencyHook(ctx, state, 1, tx);
    check(state);
  });

  test(`${name}: the last bodyguard dies outside an attack (a bomb run): when the phase ends the leader ${fixed ? 'is a unit of its own' : 'stays tied to it'}`, () => {
    const { ctx, state, tx } = table(fixed, false);
    state.units.SQUAD.models[1].alive = false;
    ctx.hooks.onPhaseExit(ctx, state, 7, 8, tx);
    check(state);
  });
}
