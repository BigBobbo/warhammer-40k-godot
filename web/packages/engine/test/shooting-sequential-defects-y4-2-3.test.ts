// GODOT DEFECT Y4-2 / Y4-3 (copied; fixed behind the switch). The sequential weapon path (Godot
// ShootingPhase._resolve_next_weapon / _finish_weapon_resolution):
//  - Y4-2: the two "all remaining targets destroyed" completions set has_shot but not the 13.09 HIDDEN
//    stamp (flags.last_shot_idx) every other completion writes. 13.09: hidden only while the unit "did not
//    make one or more ranged attacks during this turn or during the previous turn".
//  - Y4-3: a weapon that caused no wounds drops its [HAZARDOUS] check (only the saves path resolves
//    pending_hazardous_weapons). 24.15: the hazard rolls are made after the unit resolved its attacks,
//    whatever the attacks did.
// State: the Custodes save cus11e_c7_shoot (U_GUARD_A, guardian spear) with the phase's resolution state set
// up directly (the branch under test, then the real interactive.ts functions are called); for Y4-3 the unit
// carries the granted-[HAZARDOUS] flag a stratagem / ability sets.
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
import { finishWeaponResolution, resolveNextWeapon } from '../src/phases/shooting/interactive.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { FLAG_GRANT_HAZARDOUS } from '../src/effects/vocabulary.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const U = 'U_GUARD_A';
const W = 'guardian_spear___ranged_ranged';

function game(fixed: GodotDefectId | null): { ctx: ReturnType<typeof createEngineContext>; state: Obj } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => false, networked: false } });
  if (fixed !== null) withGodotDefectsFixed(ctx, fixed);
  assert.ok(startPhase(ctx, state as never).success);
  return { ctx, state };
}

/** Y4-2: the next weapon's target is already destroyed, so _resolve_next_weapon ends the sequence on the skip branch. */
function destroyedBranch(fixed: boolean): Obj[] {
  const { ctx, state } = game(fixed ? 'Y4-2' : null);
  for (const m of state.units.U_BOYZ_B.models as Obj[]) m.alive = false;
  const sp = shootingFor(ctx, state as never, null);
  sp.L.active_shooter_id = U;
  sp.L.resolution_state = { mode: 'sequential', weapon_order: [{ weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }], current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
  const r = resolveNextWeapon(sp) as Obj;
  assert.ok(r.success, r.error);
  assert.match(String(r.log_text ?? r.message ?? JSON.stringify(r)), /remaining targets destroyed/);
  return r.changes as Obj[];
}

/** Y4-2 (second site): a no-wound weapon with only destroyed targets ahead ends the sequence in _finish_weapon_resolution. */
function noWoundDestroyedAhead(fixed: boolean): Obj[] {
  const { ctx, state } = game(fixed ? 'Y4-2' : null);
  for (const m of state.units.U_GRETCHIN_C.models as Obj[]) m.alive = false;
  const sp = shootingFor(ctx, state as never, null);
  sp.L.active_shooter_id = U;
  const order = [{ weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }, { weapon_id: W, target_unit_id: 'U_GRETCHIN_C', model_ids: ['m1'] }];
  sp.L.resolution_state = { mode: 'sequential', weapon_order: order, current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
  const r = finishWeaponResolution(sp, order[0], W, 0, [], { successes: 0, total: 4 }, {}, 'Boyz', [], '', []) as Obj;
  assert.ok(r.success, r.error);
  assert.deepEqual(sp.L.resolution_state, {}, 'the sequence ended (remaining targets destroyed)');
  assert.equal(sp.L.active_shooter_id, '');
  return r.changes as Obj[];
}

const stamp = (changes: Obj[]): Obj | undefined => changes.find((c) => c.path === `units.${U}.flags.last_shot_idx`);
const hasShot = (changes: Obj[]): boolean => changes.some((c) => c.path === `units.${U}.flags.has_shot` && c.value === true);

test('GODOT DEFECT Y4-2 (faithful): the "remaining targets destroyed" completions set has_shot but no 13.09 last_shot_idx stamp', () => {
  for (const changes of [destroyedBranch(false), noWoundDestroyedAhead(false)]) {
    assert.ok(hasShot(changes));
    assert.equal(stamp(changes), undefined);
  }
});

test('Y4-2 fixed: both "remaining targets destroyed" completions stamp last_shot_idx (13.09: the unit made ranged attacks this turn)', () => {
  for (const changes of [destroyedBranch(true), noWoundDestroyedAhead(true)]) {
    assert.ok(hasShot(changes));
    // battle round 1, player 1 shooting: idx = round*2 + 0 (hiddenShotStamp)
    assert.ok(stamp(changes), JSON.stringify(changes));
    assert.equal(typeof stamp(changes)?.value, 'number');
  }
});

/** Y4-3: a HAZARDOUS weapon that caused no wounds, one more weapon to go (the sequential pause). */
function hazardousNoWounds(fixed: boolean): { r: Obj; sp: ReturnType<typeof shootingFor> } {
  const { ctx, state } = game(fixed ? 'Y4-3' : null);
  state.units[U].flags[FLAG_GRANT_HAZARDOUS] = true; // a granted [HAZARDOUS] (as a stratagem / ability gives it)
  const sp = shootingFor(ctx, state as never, null);
  sp.L.active_shooter_id = U;
  const order = [{ weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }, { weapon_id: W, target_unit_id: 'U_BOYZ_B', model_ids: ['m1'] }];
  sp.L.resolution_state = { mode: 'sequential', weapon_order: order, current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
  const r = finishWeaponResolution(sp, order[0], W, 0, [], { successes: 0, total: 6 }, {}, 'Boyz', [], '', [{ weapon_id: W, models_that_fired: 3 }]) as Obj;
  assert.ok(r.success, r.error);
  assert.equal(r.result?.sequential_pause ?? r.sequential_pause, true, JSON.stringify(r).slice(0, 400));
  return { r, sp };
}

const hazardDice = (sp: ReturnType<typeof shootingFor>): Obj[] => (sp.L.dice_log as Obj[]).filter((d) => d.context === 'hazardous_check');

test('GODOT DEFECT Y4-3 (faithful): a HAZARDOUS weapon that caused no wounds makes no hazard roll on the sequential path', () => {
  const { sp } = hazardousNoWounds(false);
  assert.deepEqual(hazardDice(sp), []);
  assert.deepEqual(sp.L.pending_hazardous_weapons, []);
});

test('Y4-3 fixed: a HAZARDOUS weapon that caused no wounds still makes its hazard rolls (24.15), one per model that fired', () => {
  const { sp } = hazardousNoWounds(true);
  const dice = hazardDice(sp);
  assert.equal(dice.length, 1, JSON.stringify(sp.L.dice_log).slice(0, 400));
  assert.equal(dice[0].weapon_id, W);
  assert.equal(dice[0].rolls.length, 3);
  assert.equal(dice[0].models_checked, 3);
});
