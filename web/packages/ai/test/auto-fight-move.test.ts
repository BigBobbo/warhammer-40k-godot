// Auto Pile In / Auto Consolidate for a human (FightController.auto_pile_in_movements / auto_consolidate_movements):
// autoFightMoveDraft is the AI's own solver (computePileInAction / computeConsolidateAction) on a copy of the
// state, returned as plain {x, y} keyed like BoardUI's draft ("<index>", "<charId>:<index>"). Tutorial gap 1 (Y5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PhaseRegistry, createContext, type EngineContext, type State } from '@w40k/engine/core';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { computeConsolidateAction } from '../src/move/consolidate.ts';
import { computePileInAction } from '../src/move/pile-in.ts';
import { autoFightMoveDraft } from '../src/move/auto-fight-move.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- synthetic JSON boards
const data = loadAiData();
const engine: EngineContext = createContext({ registry: new PhaseRegistry([]) });
const PPI = 40.0;
const sword = { name: 'Power sword', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '5', ap: '-2', damage: '1' };
const model = (id: string, x: number, y: number): Obj => ({ id, alive: true, base_mm: 32, base_type: 'circular', base_dimensions: {}, position: { x, y }, wounds: 2, current_wounds: 2, rotation: 0.0 });
const unit = (id: string, owner: number, name: string, models: Obj[], extra: Obj = {}): Obj => ({
  id, owner, status: 2, flags: {}, attachment_data: { attached_characters: [] }, attached_to: null,
  meta: { name, display_name: name, points: 100, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 3, wounds: 2, strength: 4, leadership: 6, objective_control: 2 }, weapons: [sword], abilities: [] },
  models, ...extra,
});
const board = (units: Obj[], objectives: Obj[] = []): Obj => ({
  meta: { battle_round: 2, active_player: 1, phase: 10, game_config: {} },
  board: { objectives, terrain_features: [], deployment_zones: [] },
  units: Object.fromEntries(units.map((u) => [u.id, u])),
  players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
});
const solverCtx = (s: Obj) => {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  return createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state: s as State });
};
const plain = (m: Obj): Obj => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { x: Number(v.x), y: Number(v.y) }]));

test('pile in: the AI solver\'s movements, attached character keyed "<char>:<index>", the state untouched', () => {
  const bg = unit('U_BG', 1, 'Bodyguard', [model('m1', 400, 400)], { attachment_data: { attached_characters: ['U_CH'] } });
  const ch = unit('U_CH', 1, 'Captain', [model('c1', 300, 400)], { attached_to: 'U_BG' });
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400, 520), model('e2', 300, 520)]);
  const s = board([bg, ch, e]);
  const before = JSON.stringify(s);
  const got = autoFightMoveDraft(engine, s as State, 'pile_in', 'U_BG', 1, { data });
  assert.deepEqual(Object.keys(got).sort(), ['0', 'U_CH:0']);
  assert.deepEqual(got, plain(computePileInAction(solverCtx(s), structuredClone(s), 'U_BG', 1).movements as Obj));
  for (const p of Object.values(got)) assert.ok(Object.keys(p).length === 2 && Number.isFinite(p.x) && Number.isFinite(p.y));
  assert.equal(JSON.stringify(s), before, 'reads a copy');
});

test('pile in: models in base contact hold (left out); without data the defaults run', () => {
  const R32 = (32 / 2.0) * (PPI / 25.4);
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 400, 400), model('m2', 1000, 400)]);
  const e = unit('U_E', 2, 'Boyz', [model('e1', 400 + 2 * R32, 400), model('e2', 1000, 400 + 8 * PPI)]);
  const s = board([a, e]);
  assert.deepEqual(autoFightMoveDraft(engine, s as State, 'pile_in', 'U_A', 1), { '1': { x: 1000, y: 400 + 3 * PPI } });
  assert.deepEqual(autoFightMoveDraft(engine, s as State, 'pile_in', 'U_NOPE', 1), {});
});

test('consolidate: the AI solver, and a forced 12.08 objective', () => {
  const a = unit('U_A', 1, 'Assault Squad', [model('m1', 880, 1080)]);
  const obj = { id: 'obj_center', designation: 'expansion', position: { x: 880, y: 1200 }, radius_mm: 40 };
  const s = board([a], [obj]);
  const got = autoFightMoveDraft(engine, s as State, 'consolidate', 'U_A', 1, { data });
  assert.deepEqual(got, plain(computeConsolidateAction(solverCtx(s), structuredClone(s), 'U_A', 1).movements as Obj));
  assert.deepEqual(got, { '0': { x: 880, y: 1080 + 3 * PPI } });
  assert.deepEqual(autoFightMoveDraft(engine, s as State, 'consolidate', 'U_A', 1, { data, forcedObjectiveId: 'obj_center' }), got);
});
