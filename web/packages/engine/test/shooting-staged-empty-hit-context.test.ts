// G12 (AI4's UI-first e2e, .llm/phase7-test-hook.md §4): the Fast-roll sequence of a multi-weapon shooter stuck on
// "Next weapon (1 left)": CONTINUE_SEQUENCE threw "TypeError: Cannot read properties of undefined (reading 'id')".
// The first two weapons had killed the Boyz models in range, so the third (twin arachnus las-blaze) had no eligible
// model left: resolve_shoot_hits answered "No eligible models in range/LoS" with an EMPTY hit_context, and the staged
// wound roll read hit_context.actor_unit. Godot (headless, 4.4.1) logs a SCRIPT ERROR at RulesEngine.gd:3096
// (hit_context["assignment"]) and its typed resolve_shoot_wounds answers { success: true, phase: "SHOOTING",
// dice: [], log_text: "", no_wounds: false, save_data_list: [] }: the weapon ends as one that caused no wounds.
// Fixture: the live state at that click (apps/game, asym_orks_vs_custodes_postdeploy, T1 P1 Shooting, the
// Telemon Heavy Dreadnought at weapon 3 of 3, auto_continue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import { resolveShootWounds } from '../src/attack/ranged.ts';
import { ScenarioRun } from './support/scenarios/harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [key: string]: any };
const state = (): Dict => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g12-continue-sequence-state.json.gz', import.meta.url))).toString('utf8'));

test('resolve_shoot_wounds of an empty hit_context: Godot\'s answer (no dice, no save data), no throw', () => {
  // (the empty context answers before the environment or the dice are touched)
  const r = resolveShootWounds({} as never, {}, state(), { randi: () => 1 } as never);
  assert.deepEqual(r, { success: true, phase: 'SHOOTING', dice: [], log_text: '', no_wounds: false, save_data_list: [] });
});

test('G12: CONTINUE_SEQUENCE to a weapon with no eligible model left resolves it as no wounds and ends the sequence', () => {
  const run = new ScenarioRun({ id: 'g12', fixture: 'asym_orks_vs_custodes_postdeploy', rng_seed: 1, steps: [] } as never);
  const ctx = (run as unknown as { ctx: never }).ctx;
  const st = state();
  const L0 = st.phase_state.shooting;
  assert.equal(L0.active_shooter_id, 'U_TELEMON_HEAVY_DREADNOUGHT_I');
  assert.equal(L0.resolution_state.current_index, 2);
  assert.equal(L0.resolution_state.weapon_order.length, 3);
  const res = dispatch(ctx, st as never, { type: 'CONTINUE_SEQUENCE', player: 1 } as never) as Dict;
  assert.equal(res.success, true, String(res.error ?? ''));
  const L = st.phase_state.shooting;
  // the third weapon is done (no wounds, no saves pending); the shooter waits for Complete Shooting, as after any last weapon
  assert.equal(L.resolution_state.current_index, 3);
  assert.deepEqual(L.pending_save_data, []);
  assert.equal(L.active_shooter_id, 'U_TELEMON_HEAVY_DREADNOUGHT_I');
  const done = dispatch(ctx, st as never, { type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: 'U_TELEMON_HEAVY_DREADNOUGHT_I', player: 1 } as never) as Dict;
  assert.equal(done.success, true, String(done.error ?? ''));
  assert.ok(st.phase_state.shooting.units_that_shot.includes('U_TELEMON_HEAVY_DREADNOUGHT_I'));
});
