// GODOT DEFECT Y4-9 / Y4-15 (copied; fixed behind the switch).
//  - Y4-9: ShootingPhase.get_available_actions lists COMPLETE_SHOOTING_FOR_UNIT twice when a finished sequence is
//    also awaiting confirmation (the sequential safety net and the awaiting_confirmation one both push it).
//  - Y4-15: the sequence's weapon names come from RulesEngine.get_weapon_profile with no board, so a datasheet
//    weapon shows its id. Fixed: the live board's profile (its datasheet name).
// State: the Custodes save cus11e_c7_shoot (U_GUARD_A, guardian spear) with the phase's resolution state set up
// directly, then the real queries / interactive functions called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '../src/replay/context.ts';
import { startPhase } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';
import { finishWeaponResolution } from '../src/phases/shooting/interactive.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const U = 'U_GUARD_A';
const W = 'guardian_spear___ranged_ranged';

function phase(fixed: GodotDefectId | null): ReturnType<typeof shootingFor> {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => false, networked: false } });
  if (fixed !== null) withGodotDefectsFixed(ctx, fixed);
  assert.ok(startPhase(ctx, state as never).success);
  const sp = shootingFor(ctx, state as never, null);
  sp.L.active_shooter_id = U;
  return sp;
}

function completeOffers(fixed: boolean): number {
  const sp = phase(fixed ? 'Y4-9' : null);
  sp.L.resolution_state = { mode: 'sequential', weapon_order: [{ weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1'] }], current_index: 1, completed_weapons: [], phase: 'awaiting_confirmation' };
  return availableActions(sp).filter((a: Obj) => a.type === 'COMPLETE_SHOOTING_FOR_UNIT').length;
}

test('GODOT DEFECT Y4-9 (faithful): COMPLETE_SHOOTING_FOR_UNIT is listed twice (sequence finished and awaiting confirmation)', () => {
  assert.equal(completeOffers(false), 2);
});

test('Y4-9 fixed: COMPLETE_SHOOTING_FOR_UNIT is listed once', () => {
  assert.equal(completeOffers(true), 1);
});

function sequenceWeaponName(fixed: boolean): string {
  const sp = phase(fixed ? 'Y4-15' : null);
  const order = [{ weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }];
  sp.L.resolution_state = { mode: 'sequential', weapon_order: order, current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
  const saves = [{ target_unit_id: 'U_BOYZ_B', target_unit_name: 'Boyz', wounds_to_save: 2 }];
  const r = finishWeaponResolution(sp, order[0], W, 0, [], { successes: 2, total: 6 }, { successes: 2 }, 'Boyz', saves, '', []) as Obj;
  assert.ok(r.success, r.error);
  return String((saves[0] as Obj).sequence_context.weapon_name);
}

test('GODOT DEFECT Y4-15 (faithful): the sequence\'s weapon name is the weapon id (profile read with no board)', () => {
  assert.equal(sequenceWeaponName(false), W);
});

test('Y4-15 fixed: the sequence\'s weapon name is the datasheet name', () => {
  assert.equal(sequenceWeaponName(true), 'Guardian Spear – Ranged');
});
