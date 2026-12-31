// EMERGENCY-IN-WALL (.llm/defect-fix-plan.md). 13.06.01: INFANTRY thrown out of a destroyed transport do not end standing in a wall,
// although they may move through it. The Rhino of shooting-transport-terrain.test.ts, next to a solid ruin wall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { defaultLocals } from '../src/phases/shooting/locals.ts';
import { coercePos, modelOverlapsAnyWall } from '../src/phases/setup/placement.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { AD } from './support/allocation-goldens.ts';

type O = { [k: string]: any };

const WALL = { id: 'T_WALL', type: 'ruins', piece_class: 'feature', category: 'dense', height_inches: 5, can_move_through: { INFANTRY: true }, walls: [], polygon: [{ x: 640, y: 700 }, { x: 960, y: 700 }, { x: 960, y: 740 }, { x: 640, y: 740 }] };
const KILL: Change[] = [
  { op: 'set', path: 'units.U_RHINO.models.0.current_wounds', value: 0 },
  { op: 'set', path: 'units.U_RHINO.models.0.alive', value: false },
];

function run(fixed: boolean): { s: O; ctx: ReturnType<typeof createContext> } {
  const c = (AD.transport_destruction as O[]).find((x) => x.variant === 'base' && x.context === 'ai')!;
  const s = cloneValue(c.input) as O;
  Object.assign(s.units.U_RHINO.models[0], { alive: true, current_wounds: 10 });
  s.board = { ...(s.board ?? {}), terrain_features: [cloneValue(WALL)] };
  s.meta = { ...s.meta, phase: 8, active_player: 2, battle_round: 1 };
  s.phase_state = { base: cloneValue(BASE_DEFAULT), shooting: defaultLocals() };
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: Number(c.seed), counter: 0 }) });
  (ctx as O).settings = { ...(ctx as O).settings, godotDefects: fixed ? godotDefectsWithout('EMERGENCY-IN-WALL') : GODOT_FAITHFUL };
  const tx = new Tx(s);
  tx.apply('result', cloneValue(KILL));
  shootingFor(ctx, s, tx).checkKillDiffs(KILL);
  return { s, ctx };
}

const placed = (s: O): O[] => (s.units.U_PASS.models as O[]).filter((m) => m.alive !== false && m.position !== null && m.position !== undefined);

// without keywords every dense wall counts
const inWall = ({ s, ctx }: ReturnType<typeof run>): O[] => placed(s).filter((m) => modelOverlapsAnyWall(ctx, s, m, coercePos(m.position), Number(m.rotation ?? 0), []));

test('GODOT DEFECT EMERGENCY-IN-WALL (faithful): passengers are set up in the wall', () => { assert.ok(inWall(run(false)).length > 0); });
test('EMERGENCY-IN-WALL fixed (new games): nobody stands in a wall', () => {
  const r = run(true);
  assert.ok(placed(r.s).length > 0);
  assert.deepEqual(inWall(r).map((m) => m.id), []);
});
