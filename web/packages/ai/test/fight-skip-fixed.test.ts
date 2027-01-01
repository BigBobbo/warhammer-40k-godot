// The older AI where the engine plays FIGHT-SKIP fixed (12.01 "you have to fight with all units that can"): a unit whose
// attached leader alone stands at the enemy used to be skipped; now the leader strikes, and the engine accepts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { assignFightAttacks } from '../src/phases/fight.ts';
import type { FightAiContext } from '../src/phases/fight-ports.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const CHOPPA = { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
const unit = (id: string, owner: number, at: Array<[number, number]>, more: Obj = {}): Obj => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 2 }, weapons: [CHOPPA] },
  models: at.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } })), ...more });

for (const fixed of [false, true]) {
  test(`${fixed ? 'fixed: the leader strikes' : 'faithful: the unit is skipped'}`, () => {
    const state = { meta: { phase: Phase.FIGHT, active_player: 1, battle_round: 2, turn_number: 2, rules_profile: { fixed: ['AI2-FIGHT-ER', ...(fixed ? ['FIGHT-SKIP'] : [])] } }, board: { size: { width: 44, height: 60 }, objectives: [], terrain: [], terrain_features: [], deployment_zones: [] },
      players: { 1: { cp: 0, vp: 0 }, 2: { cp: 0, vp: 0 } }, factions: {}, phase_log: [], history: [], phase_state: {},
      units: { SQUAD: unit('SQUAD', 1, [[400, 400], [400, 470]], { attachment_data: { attached_characters: ['BOSS'] } }), BOSS: unit('BOSS', 1, [[400, 330]], { attached_to: 'SQUAD' }), X: unit('X', 2, [[400, 210]]) } } as unknown as State;
    const engine = engineContextFor({ initialState: state } as never);
    const data = loadAiData();
    const c = Object.assign(createAiContext({ mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, engine, state, loadout: nodeLoadoutContext() }), { fightPorts: {} }) as unknown as FightAiContext;
    const a = assignFightAttacks(c, state as Obj, 'SQUAD', 1) as Obj;
    assert.equal(a.type, fixed ? 'ASSIGN_ATTACKS' : 'SKIP_UNIT');
    if (fixed) assert.deepEqual([a.unit_id, a.target_id, a.attacking_models], ['BOSS', 'X', ['0']]);
  });
}
