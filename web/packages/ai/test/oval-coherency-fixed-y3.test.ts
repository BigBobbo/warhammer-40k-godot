// GODOT DEFECT AI3-MOVE-OVAL-COHERENCY (wave 13, Y3; whatif ai-refusal-sweep ironhands-vs-wolves fixed seed 1, fixture
// refusal-sweep/y3-oval-coherency-advance.json.gz): the move planner's coherency tests treat a base as a circle of
// base_mm, so three Outriders on 52x90 mm ovals are planned 192 px apart (under the planner's 221 px) and the
// Advance's CONFIRM_UNIT_MOVE is refused for coherency (the phase checks the real bases). Fixed: the planned unit must
// also pass the engine's exact coherency test. The Advance is re-planned on the dumped state for its cap
// (recomputeDestinationsForCap), staged and confirmed as the driver does (movement-planner-fixed-ai3.test.ts pattern).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { recomputeDestinationsForCap } from '../src/driver/movement.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DATA = loadAiData();
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep', 'y3-oval-coherency-advance.json.gz');
const ID: GodotDefectId = 'AI3-MOVE-OVAL-COHERENCY';

function replan(defects: ReadonlySet<GodotDefectId>): { dests: Obj; errors: string[]; confirmed: boolean } {
  const d = JSON.parse(gunzipSync(readFileSync(FIX)).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const uid = String(d.aiAction.actor_unit_id);
  const player = Number(d.aiAction.player);
  const am = state.phase_state.movement.active_moves[uid] as Obj;
  assert.equal(am.mode, 'ADVANCE');
  am.staged_moves = [];
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, { settings: { godotDefects: defects } } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = player;
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const snap = cloneValue(state) as Obj;
  const decision = [...(state.phase_log as Obj[])].reverse().find((a) => String(a.type).startsWith('BEGIN_') && a.actor_unit_id === uid) as Obj;
  const dests = recomputeDestinationsForCap(c, player, uid, snap.units[uid], decision, Number(am.move_cap_inches), snap);
  const errors: string[] = [];
  for (const [mid, p] of Object.entries(dests)) {
    const r = dispatch(engine, state as State, { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player, payload: { model_id: mid, dest: p, rotation: 0 } } as Action);
    if (!r.success) errors.push(String(r.error ?? (r.errors ?? []).join(' | ')));
  }
  const conf = dispatch(engine, state as State, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, player } as Action);
  if (!conf.success) errors.push(String(conf.error ?? (conf.errors ?? []).join(' | ')));
  return { dests, errors, confirmed: conf.success };
}

// The refusal is the engine's old check too: it measured the bases as they were turned before the move (COHERENCY-LEADER-MOVE).
const BEFORE = FIXED_DEFECT_IDS.filter((x) => x !== ID && x !== 'COHERENCY-LEADER-MOVE');
test('copied (every other fix on): the Outriders are planned out of coherency on their real oval bases; the confirm is refused', () => {
  const o = replan(godotDefectsWithout(...BEFORE));
  assert.ok(o.errors.some((e) => /Unit coherency broken/.test(e)), JSON.stringify(o.errors));
});

test('with the bases measured as the move turned them (COHERENCY-LEADER-MOVE) the same plan is in coherency: confirmed', () => {
  const o = replan(godotDefectsWithout(...BEFORE, 'COHERENCY-LEADER-MOVE'));
  assert.deepEqual([o.errors, o.confirmed], [[], true]);
});

test('fixed (every fix on): the planned Advance passes the exact coherency test; staged and confirmed', () => {
  const o = replan(godotDefectsWithout(...FIXED_DEFECT_IDS));
  assert.ok(Object.keys(o.dests).length > 0, 'the planner finds a move');
  assert.deepEqual(o.errors, []);
  assert.ok(o.confirmed);
});
