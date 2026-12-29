// The mission cards' own actions (START_ACTION, offered in games with the published cards: GODOT DEFECT MISSION-CARDS
// fixed): taken by the unit that gives up the least, and only when it would complete as things stand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMissionActions } from '../src/phases/shooting-actions.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const c = { log: () => {} } as never;
const gun = { type: 'Ranged', attacks: '20', bs: 2, strength: 10, ap: -3 };
const unit = (weapons: Dict[]): Dict => ({ meta: { name: 'u', weapons }, models: [{ id: 'm1', alive: true, position: { x: 0, y: 0 } }] });
const snapshot = { units: { SHOOTY: unit([gun]), IDLE: unit([]) } } as never;
const offer = (id: string, vp: number, onTrack: boolean): Dict => ({ type: 'START_ACTION', actor_unit_id: id, payload: { action_id: 'mission_secure_asset_p1', target_id: 'obj_center_1', action_name: 'Secure Asset', vp_value: vp, on_track: onTrack } });
const pick = (...offers: Dict[]): Dict => evaluateMissionActions(c, snapshot, new Map([['START_ACTION', offers]]) as never, 1 as never) as Dict;

test('the unit with nothing to shoot does it, not the big gun', () => assert.equal(pick(offer('SHOOTY', 4, true), offer('IDLE', 4, true)).actor_unit_id, 'IDLE'));
test('not when it would not complete, nor when it adds no points', () => assert.deepEqual([pick(offer('IDLE', 4, false)), pick(offer('IDLE', 0, true))], [{}, {}]));
test('the target goes along', () => assert.equal(pick(offer('IDLE', 7, true)).payload.target_id, 'obj_center_1'));
