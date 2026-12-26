// GODOT DEFECT D-STRAT-2 (wave 13, fixed): StratagemManager.execute_tank_shock validates the 11e CRUSHING IMPACT
// ("tank_shock" -> crushing_impact, 15.06) but records the use under the retired id "tank_shock" with the 10e entry's
// cost, so the 15.01 rule ("each player cannot use the same Stratagem more than once in the same phase") never sees it.
// Godot-faithful profile: copied (usage "tank_shock"; a second CRUSHING IMPACT in the phase is allowed); fixed profile:
// the use is recorded under "crushing_impact" with that entry's cost, and a second use in the phase is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { State } from '../src/core/registry.ts';
import { startPhase } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { engineDataTables } from '../src/replay/engine-data.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { CHARGE_PHASE_HANDLER } from '../src/phases/charge/index.ts';
import { executeTankShock } from '../src/stratagems/core/charge-fight.ts';
import { canUseStratagem } from '../src/stratagems/validate.ts';
import { usageHistory } from '../src/stratagems/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';

type Dict = { [key: string]: any };
function makeCtx(fixed: boolean): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([CHARGE_PHASE_HANDLER]), data: engineDataTables(), seeds: new SeedSource({ testModeSeed: 77 }), codex: new CodexHooks(), settings: { godotDefects: fixed ? godotDefectsWithout('D-STRAT-2') : GODOT_FAITHFUL } as never });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}
const model = (id: string, x: number, y: number, w = 1, base = 32): Dict => ({ id, alive: true, current_wounds: w, wounds: w, base_mm: base, base_type: 'circular', position: { x, y } });
const unit = (id: string, owner: number, models: Dict[], keywords: string[], toughness = 4): Dict => ({ id, squad_id: id, owner, status: UnitStatus.DEPLOYED, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords, stats: { move: 6, toughness, save: 4, wounds: models[0]?.wounds ?? 1 } }, models, embarked_in: null });

function scenario(fixed: boolean): { ctx: EngineContext; state: State } {
  const vehicle = unit('U_VEHICLE_A', 1, [model('m1', 200, 200, 12, 100)], ['VEHICLE'], 9);
  vehicle.flags.charged_this_turn = true;
  // a second VEHICLE that charged this turn (the per-unit 15.01 clause is not what is tested)
  const vehicleB = unit('U_VEHICLE_B', 1, [model('m1', 600, 200, 12, 100)], ['VEHICLE'], 9);
  vehicleB.flags.charged_this_turn = true;
  const close = unit('U_ENEMY_CLOSE', 2, Array.from({ length: 5 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 230)), ['INFANTRY']);
  const state = {
    meta: { phase: Phase.CHARGE, active_player: 1, battle_round: 2, turn_number: 2, game_id: 'dstrat2' },
    units: { U_VEHICLE_A: vehicle, U_VEHICLE_B: vehicleB, U_ENEMY_CLOSE: close },
    players: { '1': { cp: 5, vp: 0 }, '2': { cp: 5, vp: 0 } },
    board: { terrain: [], objectives: [{ id: 'obj_far', position: { x: 3000, y: 3000 }, radius_mm: 40 }] },
    phase_log: [],
  } as State;
  const ctx = makeCtx(fixed);
  assert.ok(startPhase(ctx, state).success);
  return { ctx, state };
}

for (const fixed of [false, true]) {
  const profile = fixed ? 'fixed' : 'faithful';
  test(`D-STRAT-2 ${profile}: CRUSHING IMPACT is recorded under "${fixed ? 'crushing_impact' : 'tank_shock'}"; a second use in the phase (another VEHICLE) is ${fixed ? 'refused (15.01)' : 'allowed (Godot copied)'}`, () => {
    const { ctx, state } = scenario(fixed);
    const r = executeTankShock(ctx, state, new Tx(state), 1, 'U_VEHICLE_A', 'U_ENEMY_CLOSE');
    assert.ok(r.success, JSON.stringify(r));
    assert.equal(state.players['1'].cp, 4, 'one CP paid (CRUSHING IMPACT and the 10e entry both cost 1)');
    const ids = usageHistory(state, 1).map((u) => u.stratagem_id);
    assert.deepEqual(ids, [fixed ? 'crushing_impact' : 'tank_shock']);
    const again = canUseStratagem(ctx, state, 1, 'tank_shock', 'U_VEHICLE_B');
    assert.equal(again.can_use, !fixed, JSON.stringify(again));
    if (fixed) assert.match(String(again.reason), /already been used this phase|once per phase|more than once/i, String(again.reason));
  });
}
