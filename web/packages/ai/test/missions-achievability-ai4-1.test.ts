// GODOT DEFECT AI4-1 (.llm/godot-defects-copied.md): _evaluate_mission_achievability's while-active branch
// (AIDecisionMaker.gd:23177) counts enemy units with status >= 3 as "DESTROYED or later", but UnitStatus 3 is MOVED and a
// destroyed unit keeps its last status: units that moved / shot count as kills, destroyed ones never do.
//   - faithful (Godot): a moved enemy is a kill; a destroyed one still at DEPLOYED is not;
//   - fixed (new games): a unit is destroyed when it has models and none is alive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { evaluateMissionAchievability } from '../src/eval/missions.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const DATA = loadAiData();
const tables = nodeEngineData();
const DEPLOYED = 2;
const MOVED = 3;
const model = (alive: boolean): Dict => ({ id: 'm', alive, current_wounds: alive ? 1 : 0, wounds: 1, base_mm: 32, position: { x: 400, y: 400 } });
const unit = (owner: number, status: number, alive: boolean[]): Dict => ({ owner, status, meta: { name: 'U', keywords: ['INFANTRY'] }, models: alive.map(model), flags: {} });
const NO_PRISONERS = { id: 'no_prisoners', scoring: { when: 'while_active' } };

function achievability(fixed: boolean, units: Dict): number {
  const state = { meta: { phase: 6, active_player: 1, battle_round: 3 }, units, players: {}, board: {}, phase_state: {} } as unknown as State;
  const engine = createEngineContext(tables, { initialState: state }, fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-1') } } : {});
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state, log: () => {} });
  return evaluateMissionAchievability(c, { units } as Dict, NO_PRISONERS, 1, 3);
}

test('a moved enemy unit (status MOVED, models alive): faithful counts it as a kill; fixed does not', () => {
  const units = { E1: unit(2, MOVED, [true, true]), F1: unit(1, DEPLOYED, [true]) };
  assert.equal(achievability(false, units), 0.85, 'faithful (Godot): status >= 3 is "destroyed"');
  assert.equal(achievability(true, units), 0.15, 'fixed: 0 enemy units destroyed by round 3');
});

test('a destroyed enemy unit that kept status DEPLOYED: faithful never counts it; fixed does', () => {
  const units = { E1: unit(2, DEPLOYED, [false, false]), E2: unit(2, DEPLOYED, [true, true]), F1: unit(1, DEPLOYED, [true]) };
  assert.equal(achievability(false, units), 0.15, 'faithful (Godot): the dead unit is not a kill');
  assert.equal(achievability(true, units), 0.85, 'fixed: one enemy unit destroyed');
});

test('below-half-strength enemies are still reported in both profiles when nothing is destroyed', () => {
  const units = { E1: unit(2, DEPLOYED, [true, false, false]), F1: unit(1, DEPLOYED, [true]) };
  assert.equal(achievability(false, units), 0.40);
  assert.equal(achievability(true, units), 0.40);
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-1', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-1'));
});
