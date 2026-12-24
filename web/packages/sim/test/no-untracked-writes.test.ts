// Every write the engine makes in a dispatch is in the dispatch's batches (its Tx): a full AI game, and after every
// dispatch the state before it + its batches (applied in order) must equal the live state. The net Room and the
// recorders ship any difference as an extra "untracked" batch (room.ts, sim-record.ts); this test keeps it empty.
// Fixed at the source (C1): the Fight kill scan's own writes (kills_per_round / kills_this_round, transport,
// Deadly Demise, CAREEN!) go through the Tx (damage/destruction.ts KillScanOptions apply / applied), and the
// loadout a query stamps in place (_loadout_version / _loadout_checked / models) is recorded as a 'loadout_stamp'
// batch (core/pipeline.ts). Seed 1000 on cf_g01 is the game the plan simulator showed both in (AI1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, applyStrictOps, cloneValue } from '@w40k/engine/core';
import type { Action, DispatchResult, State } from '@w40k/engine/core';
import { runPlayout } from '../src/index.ts';
import { AiDriverMissingError, createAiGameScenario } from '../src/ai-game.ts';
import type { DriveEnv, Scenario } from '../src/scenario.ts';
import { bundleInitialState } from './support/ai-setup-policy.ts';

type Dict = { [k: string]: unknown };
const isObj = (v: unknown): v is Dict => v !== null && typeof v === 'object';

/** Paths (to depth 4) where two states differ, as plain JSON. */
function diffPaths(a: unknown, b: unknown, path = '', depth = 0, out: string[] = []): string[] {
  if (out.length >= 10) return out;
  const ja = JSON.stringify(a), jb = JSON.stringify(b);
  if (ja === jb) return out;
  if (depth >= 4 || !isObj(a) || !isObj(b) || Array.isArray(a) !== Array.isArray(b)) {
    out.push(path || '(root)');
    return out;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[k], b[k], path ? `${path}.${k}` : k, depth + 1, out);
  return out;
}

/** Canonical JSON (sorted keys): key order is not state. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (isObj(x) && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

test('a full AI game: every engine write is in its dispatch\'s batches (no write outside the Tx)', async (t) => {
  let sc: Scenario;
  try {
    sc = await createAiGameScenario();
  } catch (e) {
    if (e instanceof AiDriverMissingError) return t.skip('AI4 driver not merged');
    throw e;
  }
  const untracked: Array<{ n: number; type: string; paths: string[] }> = [];
  let checked = 0;
  const wrapped: Scenario = {
    ...sc,
    drive: (env: DriveEnv) => sc.drive!({
      ...env,
      dispatch: (a: Action): DispatchResult => {
        const shadow = cloneValue(env.state) as State;
        const r = env.dispatch(a);
        if (!r.success) return r;
        for (const b of r.batches) {
          if (b.strict && b.strict.length > 0) applyStrictOps(shadow, b.strict);
          else applyChanges(shadow, b.changes);
        }
        checked += 1;
        if (canon(shadow) !== canon(env.state)) untracked.push({ n: checked, type: String(a.type), paths: diffPaths(JSON.parse(JSON.stringify(shadow)), JSON.parse(JSON.stringify(env.state))) });
        return r;
      },
    }),
  };
  const root = bundleInitialState('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
  const res = runPlayout(wrapped, root, null, 1000, 0, undefined, { startPhase: true, maxActions: 20000 });
  assert.equal(res.stop, 'game_end', `the game ran to its end (${res.stop}${res.error ? `: ${res.error}` : ''})`);
  assert.ok(checked > 500, `dispatches checked: ${checked}`);
  assert.deepEqual(untracked, [], `writes outside the engine Tx: ${JSON.stringify(untracked.slice(0, 5))}`);
});
