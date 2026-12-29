// GODOT DEFECT TERRAIN-FLAT-COST: Godot charges vehicles +2" per "difficult ground" piece and the piece's height
// for ending on its ground floor. 11e 13.06 has neither: only distance moved up and down is added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { checkDenseTerrainGate, movementTerrainPenaltyMp } from '../src/phases/movement/geometry.ts';
import { chargePathTerrainPenalty } from '../src/rules/charge.ts';

type Obj = { [k: string]: any };
const square = (x: number, y: number, r: number): Obj[] => [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }];
const piece = (id: string, piece_class: string, category: string, traits: string[], x: number, r: number): Obj => ({
  id, type: 'ruins', piece_class, category, traits, floor: 0, height_category: 'tall', height_inches: 5, polygon: square(x, 400, r),
  position: { x, y: 400 }, size: { x: 2 * r, y: 2 * r }, rotation: 0, can_move_through: { INFANTRY: true, VEHICLE: false, MONSTER: false },
});
const at = (x: number): { x: number; y: number } => ({ x, y: 400 });

function rig(fixed: boolean, features: Obj[]): { ctx: ReturnType<typeof createContext>; s: any } {
  const ctx = createContext({ registry: new PhaseRegistry() });
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('TERRAIN-FLAT-COST') };
  const tank = { id: 'TANK', owner: 1, flags: {}, meta: { name: 'Tank', keywords: ['VEHICLE'] }, models: [{ id: 'm1', alive: true, base_mm: 60, position: at(200) }] };
  return { ctx, s: { meta: {}, units: { TANK: tank }, board: { terrain_features: features } } };
}

for (const fixed of [true, false]) {
  const name = fixed ? 'fixed (new games)' : 'Godot-faithful';
  test(`${name}: a vehicle ending in a terrain area pays ${fixed ? 'nothing' : 'a flat cost'}`, () => {
    const { ctx, s } = rig(fixed, [piece('area', 'area', 'light', ['difficult_ground'], 600, 120)]);
    const move = movementTerrainPenaltyMp(ctx, s, at(200), at(600), 'TANK', false);
    const charge = chargePathTerrainPenalty({ ctx, state: s } as never, [at(200), at(600)] as never, false, ['VEHICLE']);
    if (fixed) assert.deepEqual([move, charge], [0, 0]);
    else assert.ok(move >= 2 && charge >= 2, `${move} ${charge}`);
  });
  test(`${name}: a vehicle still cannot cross a tall dense feature (13.06)`, () => {
    const { ctx, s } = rig(fixed, [piece('wall', 'feature', 'dense', ['obscuring'], 600, 60)]);
    const gate = checkDenseTerrainGate(ctx, s, 'TANK', {}, at(200), at(1000), s.units.TANK.models[0]) as Obj;
    assert.equal(gate.valid, false);
  });
}
