// GODOT DEFECT Y4-19 on the AI side (AIDecisionMaker._sanitize_shoot_assignments): the AIR-2 safety net keeps an
// assignment when the target is in the weapon's unit-level weapons_in_range (any model in range / LoS), so the AI fires a
// weapon whose bearers are all out of reach (0 attacks). Fixed: only bearers that can fire (the engine's
// getEligibleShooterModels), the assignment dropped when none can — so the fixed engine never refuses the AI's SHOOT
// (a refused SHOOT would make the driver skip the whole unit). State: human-game --active g70 seq 145 (engine fixture
// g70-busta-out-of-reach-seq145): Warbikers Beta's Busta Rokkit (m1, 24.42" from Allarus Custodians, range 24").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { sanitizeShootAssignments } from '../src/eval/shooting.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON
const D = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Obj;
const DATA = loadAiData();

function sanitize(fixed: boolean, assignments: Obj[]): Obj[] {
  const state = cloneValue(D.before.state) as Obj;
  if (fixed) state.meta.rules_profile = { fixed: ['Y4-19'] };
  const engine = engineContextFor({ initialState: cloneValue(state) } as unknown as ReplaySource);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, loadout: nodeLoadoutContext(), log: () => {} });
  return sanitizeShootAssignments(c, 'U_WARBIKERS_B', assignments, state);
}

const busta = { weapon_id: 'dual_kombi_rokkit___busta_rokkit_ranged', target_unit_id: 'U_ALLARUS_CUSTODIANS_A', model_ids: ['m1'] };

test('GODOT DEFECT Y4-19 (faithful): the AI keeps the out-of-reach Busta Rokkit assignment', () => {
  const out = sanitize(false, [busta]);
  assert.deepEqual(out.map((a) => [a.weapon_id, a.model_ids]), [[busta.weapon_id, ['m1']]]);
});

test('Y4-19 fixed: the AI drops it (no bearer in range / line of sight)', () => {
  assert.deepEqual(sanitize(true, [busta]), []);
});
