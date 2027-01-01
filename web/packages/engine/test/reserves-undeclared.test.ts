// GODOT DEFECT RES-UNDECLARED: 11e 20.01 selects reserves in Declare Battle Formations only. At Deploy Armies a unit with
// a legal place must be set up; one with none may go to reserves, so that the game can go on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { REPO_ROOT } from '../src/data/build.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { deploymentPhase, findDeploymentPlace } from '../src/phases/setup/index.ts';

type Obj = { [k: string]: any };
const LIST = JSON.parse(readFileSync(join(REPO_ROOT, '40k/armies/custodes_moritoi.json'), 'utf8')) as Obj;
const ID = 'U_PROSECUTOR_SQUAD_A';

function rig(fixed: boolean, depth: number): { ctx: ReturnType<typeof createContext>; s: State } {
  const registry = new PhaseRegistry();
  registry.register(deploymentPhase);
  const ctx = createContext({ registry, seeds: new SeedSource({ testModeSeed: 1, counter: 0 }) });
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('RES-UNDECLARED') };
  const units: Obj = {};
  for (const [id, u] of Object.entries(LIST.units as Obj)) units[id] = { ...structuredClone(u), owner: 1, status: UnitStatus.UNDEPLOYED };
  const zone = [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: depth }, { x: 0, y: depth }];
  const s = { meta: { phase: Phase.DEPLOYMENT, active_player: 1 }, units, factions: {}, board: { size: { width: 44, height: 60 }, deployment_zones: [{ player: 1, poly: zone }], terrain_features: [] } } as unknown as State;
  return { ctx, s };
}
const reserve = (unit_id: string) => ({ type: 'PLACE_IN_RESERVES', unit_id, reserve_type: 'strategic_reserves', player: 1 });

test('a unit with room to be set up cannot be put in reserves', () => {
  const { ctx, s } = rig(true, 12);
  assert.ok(findDeploymentPlace(ctx, s, ID));
  const v = deploymentPhase.validate(ctx, s, reserve(ID));
  assert.equal(v.valid, false);
  assert.match(String(v.errors?.[0]), /Declare Battle Formations/);
  assert.equal(deploymentPhase.validate(ctx, s, { ...reserve(ID), stuck_unit_fallback: true }).valid, false);
  // an AI that says it is stuck is held to the same rule
  const ai = { ...ctx, seats: { ...ctx.seats, isAi: () => true } };
  assert.equal(deploymentPhase.validate(ai, s, { ...reserve(ID), stuck_unit_fallback: true }).valid, false);
});

test('the place found is accepted by DEPLOY_UNIT', () => {
  const { ctx, s } = rig(true, 12);
  const at = findDeploymentPlace(ctx, s, ID)!;
  const v = deploymentPhase.validate(ctx, s, { type: 'DEPLOY_UNIT', unit_id: ID, model_positions: at.positions, model_rotations: at.rotations, player: 1 });
  assert.deepEqual(v.errors, []);
});

test('a unit with no legal place may go to reserves', () => {
  const { ctx, s } = rig(true, 0.5);
  assert.equal(findDeploymentPlace(ctx, s, ID), null);
  assert.equal(deploymentPhase.validate(ctx, s, reserve(ID)).valid, true);
  const ai = { ...ctx, seats: { ...ctx.seats, isAi: () => true } };
  assert.equal(deploymentPhase.validate(ai, s, { ...reserve(ID), stuck_unit_fallback: true }).valid, true);
});

test('an AIRCRAFT over the caps still goes to reserves: it cannot be set up at all (23.01)', () => {
  const { ctx, s } = rig(true, 12);
  const u = (s.units as Obj)[ID];
  u.meta.keywords = [...u.meta.keywords, 'AIRCRAFT'];
  u.meta.points = 100000;
  assert.equal(deploymentPhase.validate(ctx, s, reserve(ID)).valid, true);
});

test('faithful (Godot): reserves up to the caps', () => {
  const { ctx, s } = rig(false, 12);
  assert.equal(deploymentPhase.validate(ctx, s, reserve(ID)).valid, true);
});
