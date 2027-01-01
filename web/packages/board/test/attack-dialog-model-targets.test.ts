// The attack dialog and a unit split between two enemies. 04.02: "Each target must be engaged with the model that has that
// weapon." GODOT DEFECT FIGHT-MODEL-TARGET: one section for all of them, sent at either enemy. Fixed: a section per set of
// enemies its models reach, and everything Fight! sends is accepted by the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngineContext } from '@w40k/engine/engine-context';
import { Phase } from '@w40k/engine/state';
import type { State } from '@w40k/engine/core';
import { AttackAssignmentModel, attackDialogHtml } from '../src/attack-dialog.ts';
import { engineTables } from './support/cf-g01.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON
type Dict = { [k: string]: any };
const CHOPPA = { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
const TAIL = { ...CHOPPA, name: 'Test Tail', attacks: '1', special_rules: 'extra attacks' };
const unit = (id: string, owner: number, at: Array<[number, number]>, weapons: Dict[]): Dict => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 2 }, weapons },
  models: at.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } })) });

/** Four in a row: the first two stand at X, the last two at Y. */
function open(fixed: boolean): { m: AttackAssignmentModel; refused: (a: Dict) => string } {
  const state: Dict = { meta: { phase: Phase.FIGHT, active_player: 1, battle_round: 2, turn_number: 2, ...(fixed ? { rules_profile: { fixed: ['FIGHT-MODEL-TARGET'] } } : {}) }, board: { size: { width: 44, height: 60 }, objectives: [], terrain: [], terrain_features: [], deployment_zones: [] }, players: { 1: { cp: 0 }, 2: { cp: 0 } }, factions: {}, phase_log: [], history: [],
    units: { SQUAD: unit('SQUAD', 1, [[400, 400], [400, 470], [400, 540], [400, 610]], [CHOPPA, TAIL]), X: unit('X', 2, [[500, 400]], [CHOPPA]), Y: unit('Y', 2, [[500, 610]], [CHOPPA]) },
    phase_state: {} };
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const fight = ctx.registry.get(Phase.FIGHT)!;
  const m = new AttackAssignmentModel(ctx, state, 'SQUAD', { X: { name: 'X' }, Y: { name: 'Y' } });
  return { m, refused: (a) => { const v = fight.validate(ctx, state as unknown as State, a as never); return v.valid ? '' : (v.errors ?? []).join('; '); } };
}
const sent = (m: AttackAssignmentModel): string[] => (m.confirmAssignments() ?? []).map((a) => `${a.weapon} ${a.target} ${(a.models ?? []).join('')}`).sort();

test('faithful: one section, "All to Target" sends all four at X', () => {
  const { m } = open(false);
  assert.equal(m.groups.length, 1);
  m.selectTarget('X');
  m.allToTarget();
  assert.deepEqual(sent(m), ['test_choppa_melee X 0123', 'test_tail_melee X 0123']);
});

test('fixed: two sections, each at the enemy it stands at, and the engine takes every order', () => {
  const { m, refused } = open(true);
  assert.deepEqual(m.groups.map((g) => [g.models.map((k) => k.split('#')[1]).join(''), g.reach]), [['01', ['X']], ['23', ['Y']]]);
  assert.deepEqual(m.groups.map((g) => g.label), ['Models at X', 'Models at Y'], 'the two sections can be told apart');
  m.selectTarget('X');
  for (const press of [() => m.allToTarget(), () => m.cycleGroupTarget(0), () => m.toggleSplit(1), () => m.setSplitCount(1, 1, 1)]) {
    press();
    assert.deepEqual(sent(m).filter((x) => x.startsWith('test_tail')), ['test_tail_melee X 01', 'test_tail_melee Y 23']);
    for (const a of (m.confirmAction(1)!.sub_actions as Dict[]).filter((x) => x.type === 'ASSIGN_ATTACKS')) assert.doesNotMatch(refused(a), /not engaged with/);
  }
  assert.match(attackDialogHtml(m, { mine: true, breakdownOpen: false }), /Models at Y ×2/);
});

// LEADER-WEAPON: a leader's weapon with the name of one of the unit's is listed with the leader's own characteristics.
test("fixed LEADER-WEAPON: the leader's section shows its own Test Choppa", () => {
  const boss = { ...unit('BOSS', 1, [[400, 680]], [{ ...CHOPPA, attacks: '6', strength: '9' }]), attached_to: 'SQUAD' };
  const squad = { ...unit('SQUAD', 1, [[400, 610]], [CHOPPA]), attachment_data: { attached_characters: ['BOSS'] } };
  const state: Dict = { meta: { phase: Phase.FIGHT, active_player: 1, battle_round: 2, turn_number: 2, rules_profile: { fixed: ['LEADER-WEAPON'] } }, board: { size: { width: 44, height: 60 }, objectives: [], terrain: [], terrain_features: [], deployment_zones: [] }, players: { 1: { cp: 0 }, 2: { cp: 0 } }, factions: {}, phase_log: [], history: [],
    units: { SQUAD: squad, BOSS: boss, X: unit('X', 2, [[462, 645]], [CHOPPA]) }, phase_state: {} };
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const m = new AttackAssignmentModel(ctx, state, 'SQUAD', { X: { name: 'X' } });
  assert.deepEqual(m.groups.map((g) => m.weaponRowText(g.weapons[0], g.owner)), ['Test Choppa (A:2 S:4 AP:0 D:1)', 'Test Choppa (A:6 S:9 AP:0 D:1)']);
});

// CLEAVE-PER-MODEL: the panel counts the [CLEAVE] dice too.
test('fixed CLEAVE-PER-MODEL: "≈ attacks" includes every model\'s [CLEAVE] dice', () => {
  const glaive = { ...CHOPPA, special_rules: 'cleave 1' };
  const state: Dict = { meta: { phase: Phase.FIGHT, active_player: 1, battle_round: 2, turn_number: 2, rules_profile: { fixed: ['CLEAVE-PER-MODEL'] } }, board: { size: { width: 44, height: 60 }, objectives: [], terrain: [], terrain_features: [], deployment_zones: [] }, players: { 1: { cp: 0 }, 2: { cp: 0 } }, factions: {}, phase_log: [], history: [],
    units: { SQUAD: unit('SQUAD', 1, [[400, 400], [400, 470]], [glaive]), X: unit('X', 2, [[462, 400], [462, 470], [524, 400], [524, 470], [586, 430]], [CHOPPA]) }, phase_state: {} };
  const ctx = createEngineContext(engineTables(), { initialState: state as never });
  const m = new AttackAssignmentModel(ctx, state, 'SQUAD', { X: { name: 'X' } });
  m.selectTarget('X');
  m.allToTarget();
  assert.match(m.groupSummaryText(0), /^≈6 attacks/); // 2 models × (2 A + 1 Cleave)
});
