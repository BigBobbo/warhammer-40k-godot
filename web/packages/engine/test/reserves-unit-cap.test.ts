// GODOT DEFECT RES-UNIT-CAP: Godot refuses reserves over 50% of the UNITS as well as 50% of the points (last
// edition's rule). 11e 20.01 caps points only, so new games (fixed profile) take 6 of the default Custodes list's 10
// units (890 of 2000 pts); the Godot-faithful profile still stops at 5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import { REPO_ROOT } from '../src/data/build.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { declaredReservesCount, declaredReservesPoints, deploymentPhase, formationsPhase } from '../src/phases/setup/index.ts';
import type { SetupPhaseHandler } from '../src/phases/setup/index.ts';

type Obj = { [k: string]: any };
const LIST = JSON.parse(readFileSync(join(REPO_ROOT, '40k/armies/custodes_moritoi.json'), 'utf8')) as Obj;
const CHEAP = ['U_PROSECUTOR_SQUAD_A', 'U_PROSECUTOR_SQUAD_B', 'U_WITCHSEEKER_SQUAD_A', 'U_ALLARUS_CUSTODIANS_A', 'U_AQUILON_TERMINATORS_WITH_SOLARITE_POWER_GAUNTLETS_A', 'U_TRAJANN_VALORIS_A'];
const UNIT_CAP = 'Exceeds 50% reserves unit limit: 5 + 1 > 5 (of 10 total units)';

function rig(handler: SetupPhaseHandler, phase: number, fixed: boolean): { ctx: ReturnType<typeof createContext>; s: State } {
  const registry = new PhaseRegistry();
  registry.register(handler);
  const ctx = createContext({ registry, seeds: new SeedSource({ testModeSeed: 1, counter: 0 }) });
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('RES-UNIT-CAP') };
  const units: Obj = {};
  for (const [id, u] of Object.entries(LIST.units as Obj)) units[id] = { ...structuredClone(u), id, owner: 1, status: UnitStatus.UNDEPLOYED, flags: {} };
  const s = { meta: { phase, active_player: 1, battle_round: 1, turn_number: 1 }, units, board: {}, players: { '1': {}, '2': {} }, factions: {}, phase_log: [], history: [] } as unknown as State;
  return { ctx, s };
}

for (const fixed of [true, false]) {
  const profile = fixed ? 'fixed (new games)' : 'Godot-faithful';
  test(`Formations, ${profile}: the sixth cheap unit is ${fixed ? 'accepted' : 'refused on the unit count'}`, () => {
    const { ctx, s } = rig(formationsPhase, Phase.FORMATIONS, fixed);
    startPhase(ctx, s);
    const declare = (unit_id: string): Obj => dispatch(ctx, s, { type: 'DECLARE_RESERVES', unit_id, reserve_type: 'strategic_reserves', player: 1 }) as Obj;
    for (const id of CHEAP.slice(0, 5)) assert.equal(declare(id).success, true, id);
    const sixth = declare(CHEAP[5]);
    assert.equal(sixth.success, fixed, JSON.stringify(sixth.errors));
    if (!fixed) return assert.deepEqual(sixth.errors, [UNIT_CAP]);
    assert.equal(declaredReservesCount(s, 1), 6);
    assert.equal(declaredReservesPoints(ctx, s, 1), 890);
    assert.deepEqual(declare('U_CONTEMPTOR_GALATUS_DREADNOUGHT_A').errors, ['Exceeds 50% reserves points limit: 890 + 230 > 1000 (of 2000 total)'], 'the points cap still holds');
  });
  test(`Deployment, ${profile}: PLACE_IN_RESERVES for a sixth unit`, () => {
    const { ctx, s } = rig(deploymentPhase, Phase.DEPLOYMENT, fixed);
    for (const id of CHEAP.slice(0, 5)) (s.units as Obj)[id].status = UnitStatus.IN_RESERVES;
    const v = deploymentPhase.validate(ctx, s, { type: 'PLACE_IN_RESERVES', unit_id: CHEAP[5], reserve_type: 'strategic_reserves', player: 1 });
    assert.deepEqual(v, fixed ? { valid: true, errors: [] } : { valid: false, errors: [UNIT_CAP] });
  });
}

test('new games play RES-UNIT-CAP fixed', () => assert.ok(FIXED_DEFECT_IDS.includes('RES-UNIT-CAP')));
