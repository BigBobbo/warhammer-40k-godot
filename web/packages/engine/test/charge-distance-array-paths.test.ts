// GODOT DEFECT R2 (wave 13, fixed): Measurement.distance_polyline_inches sums only Vector2 points, so a charge path of
// [x, y] arrays (every AI / network / replay payload) measures 0" and the 2D6 cap (11.02 / 11.04: "the result is the
// maximum distance for the charge move") never applies. Godot-faithful profile: copied (an over-long [x, y] path is
// accepted); fixed profile: the path is measured, so one longer than the roll is refused — at the live APPLY_CHARGE_MOVE
// validator (ChargePhase._validate_charge_movement_constraints) and at RulesEngine.validate_charge_paths. A path within
// the roll passes in both; {x, y} dict paths measure the same in both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { Action, State } from '../src/core/registry.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { GodotRng } from '../src/rng/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { engineDataTables } from '../src/replay/engine-data.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { CHARGE_PHASE_HANDLER } from '../src/phases/charge/index.ts';
import { chargeEnv } from '../src/phases/charge/queries.ts';
import { chargePathInches, validateChargePaths } from '../src/rules/charge.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';

type Dict = { [key: string]: any };
const PX = 40.0;
const R32 = ((32.0 / 25.4) * 40.0) / 2.0;
const SEED_BY_TOTAL: { [total: number]: number } = {};
for (let s = 0; s < 200; s++) {
  const d = new GodotRng(s).rollD6(2);
  const t = d[0] + d[1];
  if (!(t in SEED_BY_TOTAL)) SEED_BY_TOTAL[t] = s;
}

function makeCtx(fixed: boolean): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([CHARGE_PHASE_HANDLER]), data: engineDataTables(), seeds: new SeedSource(), codex: new CodexHooks(), settings: { godotDefects: fixed ? godotDefectsWithout('R2') : GODOT_FAITHFUL } as never });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}
const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
const unit = (id: string, owner: number, pos: [number, number]): Dict => ({ id, squad_id: id, owner, status: UnitStatus.DEPLOYED, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 1 } }, models: [model('m1', pos[0], pos[1])], embarked_in: null });

const ORIGIN: [number, number] = [700.0, 1200.0];
// the target's base edge 5" from the charger's
const TARGET: [number, number] = [ORIGIN[0] + 5 * PX + 2 * R32, ORIGIN[1]];
const END: [number, number] = [ORIGIN[0] + 4.95 * PX, ORIGIN[1]];
// 4" up, then to the end point: 4" + 6.36" = 10.36", longer than a roll of 6
const DETOUR: Array<[number, number]> = [ORIGIN, [ORIGIN[0], ORIGIN[1] - 4 * PX], END];

function rolled(fixed: boolean, total = 6): { ctx: EngineContext; state: State } {
  const ctx = makeCtx(fixed);
  const state: State = {
    meta: { phase: Phase.CHARGE, active_player: 2, battle_round: 2, turn_number: 2, game_id: 'r2_test' },
    units: { U_CHG: unit('U_CHG', 2, ORIGIN), U_TGT: unit('U_TGT', 1, TARGET) },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    board: { terrain: [], objectives: [{ id: 'obj_far', position: { x: 3000, y: 3000 }, radius_mm: 40 }] },
    phase_log: [],
  } as State;
  assert.ok(startPhase(ctx, state).success);
  assert.ok(dispatch(ctx, state, { type: 'DECLARE_CHARGE', actor_unit_id: 'U_CHG', payload: { target_unit_ids: ['U_TGT'] } } as Action).success);
  assert.ok(dispatch(ctx, state, { type: 'CHARGE_ROLL', actor_unit_id: 'U_CHG', payload: { rng_seed: SEED_BY_TOTAL[total] } } as Action).success);
  return { ctx, state };
}
const move = (path: unknown[]): Action => ({ type: 'APPLY_CHARGE_MOVE', actor_unit_id: 'U_CHG', payload: { target_unit_ids: ['U_TGT'], per_model_paths: { m1: path }, per_model_rotations: {} } }) as Action;

test('R2: chargePathInches — faithful measures an [x, y] array path as 0", fixed measures it; {x, y} the same in both', () => {
  const faithful = { ctx: makeCtx(false) };
  const fixed = { ctx: makeCtx(true) };
  assert.equal(chargePathInches(faithful, DETOUR), 0);
  assert.ok(Math.abs(chargePathInches(fixed, DETOUR) - 10.364) < 0.01, String(chargePathInches(fixed, DETOUR)));
  const dicts = DETOUR.map(([x, y]) => ({ x, y }));
  assert.ok(Math.abs(chargePathInches(faithful, dicts) - chargePathInches(fixed, dicts)) < 1e-9);
  assert.ok(Math.abs(chargePathInches(fixed, dicts) - 10.364) < 0.01);
});

for (const fixed of [false, true]) {
  const profile = fixed ? 'fixed' : 'faithful';
  test(`R2 ${profile}: APPLY_CHARGE_MOVE with a 10.4" [x, y] path on a roll of 6 is ${fixed ? 'refused (exceeds charge distance)' : 'accepted (Godot copied: 0")'}`, () => {
    const { ctx, state } = rolled(fixed);
    const r = dispatch(ctx, state, move(DETOUR));
    if (fixed) {
      assert.equal(r.success, false);
      assert.ok((r.errors ?? []).some((e: string) => e === 'Model m1 path exceeds charge distance: 10.4" > 6"'), JSON.stringify(r.errors ?? r.error));
      assert.deepEqual(state.units.U_CHG.models[0].position, { x: ORIGIN[0], y: ORIGIN[1] }, 'nothing moved');
    } else {
      assert.equal(r.success, true, JSON.stringify(r.errors ?? r.error));
    }
  });
  test(`R2 ${profile}: a straight 4.95" [x, y] path on a roll of 6 is accepted`, () => {
    const { ctx, state } = rolled(fixed);
    const r = dispatch(ctx, state, move([ORIGIN, END]));
    assert.equal(r.success, true, JSON.stringify(r.errors ?? r.error));
  });
  test(`R2 ${profile}: RulesEngine.validate_charge_paths ${fixed ? 'refuses' : 'accepts'} the over-long array path`, () => {
    const { ctx, state } = rolled(fixed);
    const v = validateChargePaths(chargeEnv(ctx, state), 'U_CHG', ['U_TGT'], 6, { m1: DETOUR }, state as Dict);
    const distErr = v.reasons.some((e) => /exceeds charge distance/.test(e));
    assert.equal(distErr, fixed, JSON.stringify(v.reasons));
  });
}
