// GODOT DEFECT AI4-RI-NULLPOS (.llm/godot-defects-copied.md): MovementPhase._validate_place_rapid_ingress_reinforcement
// skips a null position (`if pos == null: continue`) and checks coherency over the placed models only, so a
// PLACE_RAPID_INGRESS_REINFORCEMENT whose model_positions are all null passes, and the unit "arrives" with no model on
// the table (Z2's human-game, g70 seq 439: Deffkoptas B, six nulls from the AI's formation that did not fit).
//   - faithful (Godot): the all-null set-up is accepted;
//   - fixed (AI4-RI-NULLPOS, new games): refused, naming the models without a position; a full set-up still validates
//     as before (same verdict as faithful).
// The ri_pretrigger save of movement-rapid-ingress-stuck.test.ts: END_MOVEMENT opens P1's Rapid Ingress, USE selects
// U_CALADIUS_GRAV-TANK_E.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { Phase } from '../src/state/schema.ts';
import { gunzipSync } from 'node:zlib';
import { rapidIngressEligibleUnits } from '../src/phases/movement/end.ts';
import { createEngineContext } from '../src/replay/context.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const UNIT = 'U_CALADIUS_GRAV-TANK_E';

function selected(fixed: boolean): { ctx: EngineContext; st: State } {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 1, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks(),
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RI-NULLPOS') } } : {}) });
  ctx.stratagemRules = liveStratagemRules(ctx);
  const r = loadSave(readFileSync(new URL('ri_pretrigger.w40ksave', SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'load');
  const st = r.state as State;
  st.meta.phase = Phase.MOVEMENT;
  startPhase(ctx, st);
  for (let i = 0; i < 4 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action).success);
  }
  assert.ok(dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action).success);
  const use = dispatch(ctx, st, { type: 'USE_RAPID_INGRESS', unit_id: UNIT, player: 1 } as Action);
  assert.ok(use.success, `USE: ${use.error}`);
  return { ctx, st };
}

const allNull = (st: State): Action => {
  const n = ((st.units[UNIT] as Dict).models as unknown[]).length;
  return { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: UNIT, player: 1, model_positions: Array(n).fill(null), model_rotations: Array(n).fill(0) } as Action;
};

test('faithful (Godot): an all-null Rapid Ingress set-up passes validation', () => {
  const { ctx, st } = selected(false);
  const v = ctx.registry.get(Phase.MOVEMENT)!.validate(ctx, st, allNull(st));
  assert.equal(v.valid, true, JSON.stringify(v.errors));
});

test('fixed: the all-null set-up is refused, naming the models without a position; the unit stays in reserves', () => {
  const { ctx, st } = selected(true);
  const r = dispatch(ctx, st, allNull(st));
  assert.equal(r.success, false);
  assert.match(String(r.error ?? r.errors), /Every model must be set up: no position for model\(s\) 0.* of U_CALADIUS_GRAV-TANK_E/);
  assert.notEqual(Number((st.units[UNIT] as Dict).status), 1, 'not deployed');
});

test('fixed: a set-up with a position for every alive model gets the same verdict as faithful (only the null rule changed)', () => {
  const pos = { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', unit_id: UNIT, player: 1, model_positions: [{ x: 1700, y: 1200 }], model_rotations: [0] } as Action;
  const f = selected(false);
  const x = selected(true);
  const vf = f.ctx.registry.get(Phase.MOVEMENT)!.validate(f.ctx, f.st, pos);
  const vx = x.ctx.registry.get(Phase.MOVEMENT)!.validate(x.ctx, x.st, pos);
  assert.equal(((x.st.units[UNIT] as Dict).models as unknown[]).length, 1, 'a one-model unit');
  assert.deepEqual([vx.valid, vx.errors], [vf.valid, vf.errors]);
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-RI-NULLPOS', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-RI-NULLPOS'));
});

// Z2's human-game (cf_g01, human P2, seq 439): P2's Deffkoptas B and Warbikers C / D were destroyed in reserves (every
// model dead, status still IN_RESERVES). Godot's _get_rapid_ingress_eligible_units offers them anyway.
test('offer: faithful (Godot) offers reserve units with no model left; fixed offers none (Z2 seq 439 fixture)', () => {
  const FIX = JSON.parse(gunzipSync(readFileSync(new URL('../../ai/test/fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz', import.meta.url))).toString()) as Dict;
  for (const fixed of [false, true]) {
    const s = structuredClone(FIX.state) as State;
    const ctx = createEngineContext(nodeEngineData(), { initialState: s } as never, fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RI-NULLPOS') } } : {});
    const ids = rapidIngressEligibleUnits({ ctx, state: s, tx: { apply: () => undefined }, log: () => undefined } as never, 2).map((e) => String(e.unit_id));
    assert.deepEqual(ids, fixed ? [] : ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D'], fixed ? 'fixed' : 'faithful');
  }
});
