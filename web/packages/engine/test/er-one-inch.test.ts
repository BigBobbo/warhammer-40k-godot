// ER-ONE-INCH (.llm/defect-fix-plan.md). 03.04: "A model's engagement range is the area of the battlefield within 2"
// horizontally and 5" vertically of it." Two places still measured 1".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { endTurnRedeployEligible } from '../src/phases/scoring/scoring.ts';
import { engagedModelCount } from '../src/codex/space_marines/abilities-c.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test state

/** One model each, 32 mm bases, `gap` inches apart edge to edge. */
function apart(gap: number, fixed: boolean) {
  const across = 32 / 25.4;
  const unit = (owner: number, x: number, abilities: Dict[] = []): Dict => ({ owner, status: UnitStatus.DEPLOYED, meta: { name: `U${owner}`, keywords: ['INFANTRY'], abilities }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x, y: 400 } }], flags: {} });
  const state: Dict = { meta: {}, units: { A: unit(1, 400, [{ name: 'From Golden Light' }]), B: unit(2, 400 + (gap + across) * 40) }, factions: {} };
  const ctx = createContext({ registry: new PhaseRegistry([]), seeds: new SeedSource({ testModeSeed: 1 }), data: DATA, settings: { godotDefects: fixed ? godotDefectsWithout('ER-ONE-INCH') : GODOT_FAITHFUL } } as never);
  return {
    mayLeave: endTurnRedeployEligible(ctx, state as never, 2).length > 0,
    engaged: engagedModelCount({ ctx, state } as never, 'A', 'B'),
  };
}

test('GODOT DEFECT ER-ONE-INCH (faithful): a unit 1.5" from the enemy counts as unengaged', () => {
  assert.deepEqual(apart(1.5, false), { mayLeave: true, engaged: 0 });
});
test('ER-ONE-INCH fixed: it is engaged up to 2"', () => {
  assert.deepEqual(apart(1.5, true), { mayLeave: false, engaged: 1 });
  assert.deepEqual(apart(2.5, true), { mayLeave: true, engaged: 0 });
});
