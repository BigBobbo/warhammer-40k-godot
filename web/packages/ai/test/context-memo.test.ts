// AiContext missions.modelOc memo (context.ts modelOcMemo): MissionManager.model_oc reused only for
// a tracked state at the same epoch and the state's own unit + model dicts. Checked here: clones and
// `{}` are asked afresh; an untracked state sees direct writes; an applied batch invalidates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PhaseRegistry, applyChanges, createContext, trackState, type EngineContext, type State } from '@w40k/engine/core';
import { modelOc } from '@w40k/engine/missions';
import { createAiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- synthetic JSON boards
type Obj = { [k: string]: any };

const data = loadAiData();
const engine: EngineContext = createContext({ registry: new PhaseRegistry([]) });

const board = (): Obj => ({
  meta: { phase: 2, battle_round: 1, active_player: 1 },
  board: { terrain_features: [] },
  units: {
    u: { id: 'u', owner: 1, meta: { name: 'U', keywords: ['INFANTRY'], stats: { objective_control: 2 } }, flags: {}, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] },
  },
});
const ocOf = (s: Obj, unit: Obj, model: Obj): number =>
  createAiContext({ mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, engine, state: s as State }).missions.modelOc(unit, model);

test('modelOc memo: untracked state sees direct writes', () => {
  const s = board();
  const c = createAiContext({ mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, engine, state: s as State });
  assert.equal(c.missions.modelOc(s.units.u, s.units.u.models[0]), 2);
  s.units.u.meta.stats.objective_control = 5;
  assert.equal(c.missions.modelOc(s.units.u, s.units.u.models[0]), 5);
});

test('modelOc memo: tracked state, reused within an epoch, invalidated by an applied batch; clones asked afresh', () => {
  const s = board();
  trackState(s);
  const c = createAiContext({ mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, engine, state: s as State });
  const u = s.units.u;
  const m = u.models[0];
  assert.equal(c.missions.modelOc(u, m), 2);
  assert.equal(c.missions.modelOc(u, m), modelOc(u, m, engine, s), 'same as the engine');
  // A clone of the unit sharing the model dict is not the state's unit: asked afresh.
  const clone = { ...u, flags: { effect_oc_override: 7 } };
  assert.equal(c.missions.modelOc(clone, m), 7);
  assert.equal(c.missions.modelOc(u, {}), 2, '{} = the statline, asked afresh');
  applyChanges(s, [{ op: 'set', path: 'units.u.flags.effect_plus_oc', value: 1 }]);
  assert.equal(c.missions.modelOc(s.units.u, s.units.u.models[0]), 3, 'an applied batch invalidates');
  assert.equal(ocOf(s, s.units.u, s.units.u.models[0]), 3);
});
