// GODOT DEFECT ATTACHED-ENGAGED: only the attached leader stands within 2" of an enemy. 19.01: the Attached unit is one
// unit, so all of it is engaged; Godot measures the bodyguard unit alone and calls it unengaged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUnitEngaged, isTargetInFriendlyEngagement, checkUnitsInEngagementRange } from '../src/rules/engagement.ts';
import { isUnitEngagedForPlayer, isUnitEngagedMp } from '../src/phases/movement/geometry.ts';
import { unitInEngagementRange } from '../src/phases/charge/queries.ts';
import { unitInEngagementRangeForCharge } from '../src/rules/charge.ts';

type Obj = { [k: string]: any };
const unit = (id: string, owner: number, xs: number[], more: Obj = {}): Obj => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'] }, models: xs.map((x, i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, position: { x, y: 400 } })), ...more });

function board(fixed: boolean): any {
  return {
    meta: { active_player: 1, battle_round: 2, ...(fixed ? { rules_profile: { fixed: ['ATTACHED-ENGAGED'] } } : {}) },
    board: { terrain_features: [] },
    units: {
      SQUAD: unit('SQUAD', 1, [200, 260], { attachment_data: { attached_characters: ['LEADER'] } }),
      LEADER: unit('LEADER', 1, [400], { attached_to: 'SQUAD' }),
      FOE: unit('FOE', 2, [500]),
      FAR: unit('FAR', 2, [1500]),
    },
  };
}

for (const fixed of [true, false]) {
  test(`${fixed ? 'fixed (new games)' : 'Godot-faithful'}: a unit is ${fixed ? '' : 'not '}engaged through its leader`, () => {
    const s = board(fixed);
    assert.equal(isUnitEngaged('SQUAD', s), fixed);
    assert.equal(isUnitEngaged('LEADER', s), true);
    assert.equal(isUnitEngaged('FAR', s), false);
    assert.equal(checkUnitsInEngagementRange(s.units.SQUAD, s.units.FOE, s), fixed);
    assert.equal(checkUnitsInEngagementRange(s.units.FOE, s.units.SQUAD, s), fixed);
    assert.equal(isUnitEngagedMp(s, 'SQUAD'), fixed);
    assert.equal(isUnitEngagedForPlayer(s, 'SQUAD', 1), fixed);
    assert.equal(unitInEngagementRange(s, s.units.SQUAD, 1), fixed);
    assert.equal(unitInEngagementRangeForCharge(s.units.SQUAD, s), fixed);
    // the enemy's view: SQUAD is locked with FOE, so FAR may not shoot at it (04.02 "Unengaged")
    assert.equal(isTargetInFriendlyEngagement('SQUAD', 'FAR', 2, s.units, s), fixed);
  });
}
