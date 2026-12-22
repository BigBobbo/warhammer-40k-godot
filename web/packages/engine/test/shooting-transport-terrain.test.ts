// 18.05 emergency disembark of a transport destroyed by SHOOTING on a terrain board:
// the Shooting kill scan (ShootingPhase._check_kill_diffs -> RulesEngine.resolve_transport_destruction)
// checks each set-up spot against Measurement.model_overlaps_any_wall (walls + 11e solid-terrain
// endpoints), as the Fight phase's scan does. Board: Godot's transport-destruction golden board
// (a Rhino with 10 embarked passengers) plus a wall alongside the Rhino.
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
import { AD } from './support/allocation-goldens.ts';

type O = { [k: string]: any };

const WALL = { id: 'T_WALL', polygon: [], walls: [{ start: { x: 640, y: 720 }, end: { x: 960, y: 720 } }] };
const KILL: Change[] = [
  { op: 'set', path: 'units.U_RHINO.models.0.current_wounds', value: 0 },
  { op: 'set', path: 'units.U_RHINO.models.0.alive', value: false },
];

function run(withWall: boolean): { s: O; ctx: ReturnType<typeof createContext> } {
  const c = (AD.transport_destruction as O[]).find((x) => x.variant === 'base' && x.context === 'ai')!;
  const s = cloneValue(c.input) as O;
  Object.assign(s.units.U_RHINO.models[0], { alive: true, current_wounds: 10 });
  s.board = { ...(s.board ?? {}), terrain_features: withWall ? [cloneValue(WALL)] : [] };
  s.meta = { ...s.meta, phase: 8, active_player: 2, battle_round: 1 };
  s.phase_state = { base: cloneValue(BASE_DEFAULT), shooting: defaultLocals() };
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: Number(c.seed), counter: 0 }) });
  const tx = new Tx(s);
  tx.apply('result', cloneValue(KILL));
  shootingFor(ctx, s, tx).checkKillDiffs(KILL);
  return { s, ctx };
}

const placed = (s: O): O[] => (s.units.U_PASS.models as O[]).filter((m) => m.alive !== false && m.position !== null && m.position !== undefined);

test('a transport destroyed in SHOOTING on a terrain board: passengers are never set up across a wall (18.05, Measurement.model_overlaps_any_wall)', () => {
  const open = run(false);
  const walled = run(true);
  assert.equal(walled.s.units.U_PASS.embarked_in ?? null, null, 'the passengers disembarked');
  const kw = (walled.s.units.U_PASS.meta?.keywords ?? []) as unknown[];
  for (const m of placed(walled.s)) {
    assert.equal(modelOverlapsAnyWall(walled.ctx, walled.s, m, coercePos(m.position), Number(m.rotation ?? 0), kw), false, `${m.id} set up across the wall at ${JSON.stringify(m.position)}`);
  }
  // Without the wall the same roll sets some of them up where the wall stands.
  const crossing = placed(open.s).filter((m) => modelOverlapsAnyWall(walled.ctx, walled.s, m, coercePos(m.position), Number(m.rotation ?? 0), kw));
  assert.ok(crossing.length > 0, 'the wall is in the way of the open-board set-up');
  assert.notDeepEqual(placed(walled.s).map((m) => m.position), placed(open.s).map((m) => m.position));
});
