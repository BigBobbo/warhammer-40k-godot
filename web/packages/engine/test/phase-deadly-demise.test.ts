// The generic BasePhase._resolve_deadly_demise_if_applicable (engine/windows/events.ts
// resolveDeadlyDemiseIfApplicable) — the path of every phase without its own Deadly
// Demise override (here MOVEMENT) — against Godot's own
// (40k/tools/parity/export_phase_deadly_demise_goldens.gd): the allocation goldens'
// Deadly Demise boards (base / careen; D6, D3, 1, 3) x 20 test seeds, the RNG counter
// at 0 at the call. Compared: every unit's models after, the RNG counter, and the
// pending stratagem window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { BASE_DEFAULT } from '../src/phases/state.generated.ts';
import { getPendingStratagemWindow, resolveDeadlyDemiseIfApplicable, windowCtx } from '../src/engine/windows/index.ts';
import { MOVEMENT_WINDOW_SPEC } from '../src/phases/movement/spec.ts';
import { movementDefaults } from '../src/phases/movement/local.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import { AD } from './support/allocation-goldens.ts';

type O = { [k: string]: any };

const GOLDEN = new URL('./fixtures/godot-phase-deadly-demise.json.gz', import.meta.url);
const golden: O | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as O;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: O = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}

function unitsView(s: O): O {
  const out: O = {};
  for (const uid of Object.keys(s.units)) out[uid] = { models: (s.units[uid].models ?? []).map((m: O) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })) };
  return out;
}

test('generic phase Deadly Demise (BasePhase._resolve_deadly_demise_if_applicable, MOVEMENT) matches Godot', { skip: golden === null ? 'golden not exported' : false }, () => {
  const boards = new Map<string, O>();
  for (const c of AD.deadly_demise as O[]) {
    const key = `${c.variant}/${c.dd}`;
    if (!boards.has(key)) boards.set(key, c.input);
  }
  const codex = registerCodexModules();
  let triggered = 0;
  for (const c of (golden as O).cases as O[]) {
    const label = `${c.board} seed ${c.seed}`;
    const s = cloneValue(boards.get(c.board)!) as O;
    s.meta = { phase: 7, active_player: 2, battle_round: 1, turn_number: 1 };
    s.phase_state = { base: cloneValue(BASE_DEFAULT), movement: movementDefaults() };
    const seeds = new SeedSource({ testModeSeed: c.seed, counter: 0 });
    const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex, seeds });
    const w = windowCtx(ctx, s, new Tx(s), MOVEMENT_WINDOW_SPEC);
    resolveDeadlyDemiseIfApplicable(w, 'U_TANK');
    assert.equal(seeds.counter, c.rng_counter, `${label}: RNG counter`);
    assert.deepEqual(norm(unitsView(s)), norm(c.units), `${label}: units after`);
    assert.deepEqual(norm(getPendingStratagemWindow(s) ?? {}), norm(c.window_pending), `${label}: pending window`);
    for (const [uid, u] of Object.entries(c.units as O)) if (uid !== 'U_TANK' && (u.models as O[]).some((m) => m.alive === false)) { triggered++; break; }
  }
  assert.ok(triggered >= 20, `${triggered} cases with Deadly Demise casualties`);
});
