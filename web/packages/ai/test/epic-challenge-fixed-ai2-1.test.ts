// GODOT DEFECT AI2-1 (also listed as AI4-2): AIDecisionMaker.evaluate_epic_challenge iterates the engaging
// {enemy_id, enemy_unit} entries and then searches `enemies[eid] == enemy` — a unit dict never equals the entry, so every
// entry is skipped and EPIC CHALLENGE never finds an attached CHARACTER. Fixed: the entry's own enemy_id / enemy_unit.
// Rig: cf_g01's final snapshot (as reactive-evaluators.test.ts), Custodian Guard Delta engaged with one Ork unit, given an
// attached CHARACTER (Big Mek) and enough CP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { getEngagingEnemyUnits } from '../src/phases/engaged.ts';
import { getEnemyUnits } from '../src/util.ts';
import { evaluateEpicChallenge } from '../src/reactive/evaluators.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();
const CG = 'U_CUSTODIAN_GUARD_D';

function run(fixed: boolean): { out: Obj; steps: string[]; enemy: string; character: string } {
  const state = cloneValue(BUNDLE.final_snapshot) as Obj;
  const eng = engineContextFor(fromBundle(BUNDLE, FILE), { data: engineDataTables() as never, stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) } });
  if (fixed) withGodotDefectsFixed(eng as never, 'AI2-1');
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state: state as State, ports: enginePorts(eng, state as State, nodeLoadoutContext()) });
  const engaging = getEngagingEnemyUnits(c, state.units[CG], CG, getEnemyUnits(state, 1));
  assert.equal(engaging.length, 1, 'one engaging Ork unit');
  const enemy = engaging[0].enemy_id;
  // a CHARACTER of P2 (alive), attached to that unit
  // a P2 CHARACTER (none survives to the final snapshot: brought back at full wounds), attached to that unit
  const character = Object.keys(state.units).find((u) => state.units[u].owner === 2 && u !== enemy && ((state.units[u].meta?.keywords ?? []) as string[]).includes('CHARACTER'))!;
  assert.ok(character, 'a P2 CHARACTER to attach');
  const snap = cloneValue(state) as Obj;
  for (const m of snap.units[character].models as Obj[]) {
    m.alive = true;
    m.current_wounds = Number(m.wounds ?? m.current_wounds ?? 1);
  }
  snap.units[enemy].attachment_data = { attached_characters: [character] };
  snap.players['1'].cp = 6;
  const out = evaluateEpicChallenge(c, 1, CG, snap) as Obj;
  return { out, steps: mem.caches.thinkingSteps.splice(0), enemy, character };
}

test('AI2-1 faithful: the engaged unit\'s attached CHARACTER is never considered (Godot)', () => {
  const r = run(false);
  assert.deepEqual(r.out, {});
  assert.ok(!r.steps.some((s) => /Epic Challenge check/.test(s)), r.steps.join(' | '));
});

test('AI2-1 fixed: the attached CHARACTER is weighed as an Epic Challenge target', () => {
  const r = run(true);
  assert.ok(r.steps.some((s) => /^Epic Challenge check: .* could strike /.test(s)), `${r.character} on ${r.enemy}: ${r.steps.join(' | ')}`);
  // ~11.1 dmg vs 9 W, 85 pts: value 2.28 >= 0.8 with >= 2 damage -> used
  assert.deepEqual([r.out.type, r.out.unit_id, r.out.cp_cost], ['USE_EPIC_CHALLENGE', CG, 1]);
});
