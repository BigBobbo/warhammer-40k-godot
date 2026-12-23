// computeShootingEngagementFlags: `phase._compute_engagement_flags()` for a scenario harness
// (ShootingPhase.gd:470): every deployed unit's flags.in_engagement from the live positions,
// written on the state as Godot writes GameState directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { Phase } from '../src/state/schema.ts';
import { computeShootingEngagementFlags } from '../src/phases/shooting/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [k: string]: any };
const ctx = () => createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ freshSeed: () => 1 }), seats: { isAi: () => false, networked: false } });
const model = (id: string, x: number, y: number): Dict => ({ id, position: { x, y }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 });
const unit = (id: string, owner: number, x: number, extra: Dict = {}): Dict => ({ id, owner, status: 2, meta: { name: id, keywords: ['INFANTRY'], stats: { toughness: 4, save: 4 } }, models: [model(`${id}_m`, x, 400)], ...extra });
const board = (gapPx: number): Dict => ({
  meta: { active_player: 1, phase: Phase.SHOOTING, battle_round: 1 },
  players: { '1': { cp: 3 }, '2': { cp: 3 } },
  units: {
    U_A: unit('U_A', 1, 400, { flags: {} }),
    U_B: unit('U_B', 2, 400 + gapPx),
    U_C: unit('U_C', 2, 2000, { flags: { in_engagement: true } }),
    U_R: unit('U_R', 2, 400, { status: 1 }),
  },
  phase_state: { shooting: {} },
});

test('base to base: both units engaged; the far one cleared; a unit not deployed untouched', () => {
  const b = board(32);
  const changes = computeShootingEngagementFlags(ctx(), b as never);
  assert.equal(b.units.U_A.flags.in_engagement, true);
  assert.equal(b.units.U_B.flags.in_engagement, true, 'flags dict created, then set');
  assert.equal(b.units.U_C.flags.in_engagement, false, 'a stale true is cleared');
  assert.equal(b.units.U_R.flags, undefined, 'status != DEPLOYED: skipped');
  assert.ok(changes.some((c: Dict) => c.path === 'units.U_B.flags') && changes.some((c: Dict) => c.path === 'units.U_A.flags.in_engagement' && c.value === true));
  // A second call with nothing moved writes nothing.
  assert.deepEqual(computeShootingEngagementFlags(ctx(), b as never), []);
});

test('moved apart: both cleared', () => {
  const b = board(32);
  computeShootingEngagementFlags(ctx(), b as never);
  b.units.U_B.models[0].position.x = 1400;
  computeShootingEngagementFlags(ctx(), b as never);
  assert.equal(b.units.U_A.flags.in_engagement, false);
  assert.equal(b.units.U_B.flags.in_engagement, false);
});
