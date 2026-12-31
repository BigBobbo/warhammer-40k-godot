// GODOT DEFECT COHERENCY-LEADER-MOVE: 03.03, 19.01 a move ends with the whole Attached unit in coherency, leader included, with the
// bases as they were turned. Godot looks at the unit's own models only, finds them by id alone and forgets the turning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { validateConfirmUnitMove } from '../src/phases/movement/moves.ts';

type Obj = { [k: string]: any };
const oval = { base_mm: 75, base_type: 'oval', base_dimensions: { length: 42, width: 75 } }; // 75 mm along y until it is turned
const model = (id: string, x: number, y = 400, more: Obj = {}): Obj => ({ id, alive: true, current_wounds: 1, base_mm: 32, position: { x, y }, rotation: 0, ...more });
const stage = (unit: string, id: string, from: number, x: number, y = 400, rotation = 0): Obj => ({ model_id: id, model_source_unit_id: unit, from: { x: from, y: 400 }, dest: { x, y }, rotation });

function confirms(fixed: boolean, squad: Obj[], leader: Obj, staged: Obj[]): boolean {
  const unit = (id: string, more: Obj): Obj => ({ id, owner: 1, status: 2, attached_to: null, embarked_in: null, flags: {}, meta: { name: id, keywords: [], abilities: [] }, ...more });
  const state: Obj = {
    meta: { active_player: 1, phase: 7, battle_round: 2, rules_profile: { fixed: ['COHERENCY-ONE-GROUP', ...(fixed ? ['COHERENCY-LEADER-MOVE'] : [])] } },
    players: {},
    phase_state: { base: {}, movement: { active_moves: { SQUAD: { mode: 'NORMAL', completed: false, staged_moves: staged, model_moves: [] } } } },
    units: { SQUAD: unit('SQUAD', { attachment_data: { attached_characters: ['LEADER'] }, models: squad }), LEADER: unit('LEADER', { attached_to: 'SQUAD', models: [leader] }) },
  };
  const ctx = createEngineContext(nodeEngineData(), { initialState: state as never });
  return validateConfirmUnitMove({ ctx, state, tx: { apply() {}, emit() {} } } as never, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'SQUAD', player: 1 } as never).valid as boolean;
}

for (const fixed of [true, false]) {
  const name = fixed ? 'fixed (new games)' : 'Godot-faithful';
  const squad = (): Obj[] => [model('m1', 100), model('m2', 160)];

  test(`${name}: a leader left behind ${fixed ? 'breaks' : 'does not break'} coherency`, () => {
    const away = [stage('SQUAD', 'm1', 100, 500), stage('SQUAD', 'm2', 160, 560)];
    assert.equal(confirms(fixed, squad(), model('c1', 40), [...away, stage('LEADER', 'c1', 40, 40)]), !fixed);
    assert.equal(confirms(true, squad(), model('m1', 40), away), true, 'a leader nobody placed goes along');
    assert.equal(confirms(true, squad(), model('m1', 40), [...away, stage('LEADER', 'm1', 40, 440)]), true);
  });

  test(`${name}: the leader's m1 is ${fixed ? 'not' : 'taken for'} the unit's own m1`, () => {
    // the leader steps aside; the unit's own m1 holds the unit together from the middle
    assert.equal(confirms(fixed, [model('m1', 200), model('m2', 100), model('m3', 300)], model('m1', 20), [stage('SQUAD', 'm3', 300, 300, 401), stage('LEADER', 'm1', 20, 20, 380)]), fixed);
  });

  test(`${name}: a unit nobody placed ${fixed ? 'goes along with its leader' : 'counts where it stood'}`, () => {
    assert.equal(confirms(fixed, squad(), model('m1', 40), [stage('LEADER', 'm1', 40, 640)]), fixed);
  });

  test(`${name}: a base counts as it ${fixed ? 'was turned' : 'stood before the move'}`, () => {
    // 190 px between the middles: within 2" lengthwise only
    const bikes = [model('m1', 100, 400, { ...oval, rotation: Math.PI / 2 }), model('m2', 190, 400, { ...oval, rotation: Math.PI / 2 })];
    assert.equal(confirms(fixed, bikes, model('m1', 40), [stage('SQUAD', 'm1', 100, 100, 600), stage('SQUAD', 'm2', 190, 100, 790), stage('LEADER', 'm1', 40, 40, 535)]), fixed);
  });
}
