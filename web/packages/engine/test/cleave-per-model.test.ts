// CLEAVE-PER-MODEL (.llm/defect-fix-plan.md): 24.06 "Each time you gather attack dice for a [CLEAVE] weapon ... add X
// additional attack dice for every five models that were in the target unit": every model's weapon, not the group once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import { fightGame } from './support/fight-harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- state JSON
type Obj = { [k: string]: any };
const W = { name: 'Test Glaive', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: 'cleave 1' };
const unit = (id: string, owner: number, at: [number, number][]): Obj => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 2 }, weapons: [W] },
  models: at.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } })) });

for (const fixed of [false, true]) {
  test(`three [CLEAVE 1] weapons into five models roll ${fixed ? 'three extra dice (new games)' : 'one extra die (copied)'}`, () => {
    const g = fightGame({ A: unit('A', 1, [[400, 400], [400, 460], [400, 520]]), X: unit('X', 2, [[462, 400], [462, 460], [462, 520], [524, 430], [524, 490]]) }, { activePlayer: 1, battleRound: 2 });
    const ids = FIXED_DEFECT_IDS.filter((id) => fixed || id !== 'CLEAVE-PER-MODEL');
    (g.state.meta as Obj).rules_profile = { fixed: ids };
    (g.ctx.settings as Obj).godotDefects = godotDefectsWithout(...(ids as never[]));
    g.live((rt) => { rt.L.active_fighter_id = 'A'; });
    const exec = (a: Obj): Obj => g.exec(a as never);
    assert.ok(exec({ type: 'ASSIGN_ATTACKS', unit_id: 'A', target_id: 'X', weapon_id: 'test_glaive_melee', attacking_models: ['0', '1', '2'], player: 1 }).success);
    assert.ok(exec({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 }).success);
    const hit = exec({ type: 'ROLL_DICE', player: 1 });
    assert.equal((hit.dice as Obj[]).find((d) => d.context === 'hit_roll_melee')!.total_attacks, 6 + (fixed ? 3 : 1));
  });
}
