// initialize_dispositions_11e against every recorded Godot game: the bundle's
// initial snapshot is taken right after AIBenchmarkRunner's
// initialize_dispositions_11e (bench --bench-dispositions), so re-running the
// TS port on that state must reproduce Godot's 11e primary keys of the
// mission_manager dump exactly — the cards, the blank per-player state, and
// (cf_g02, Locate and Deny vs Extract Relic on a real 11e layout) the five
// auto-picked relic markers from the distance sort.
import { MISSION_CARDS } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { initializeDispositions11e } from '../src/missions/primary/index.ts';

const DIR = new URL('./fixtures/replay/', import.meta.url);
const KEYS = [
  'player_dispositions',
  'player_primary_missions',
  'primary_vp_this_turn',
  'control_at_turn_start',
  'eog_primary_scored',
  'primary_state_11e',
  'alive_at_turn_start_11e',
  'relic_markers_11e',
  'relic_setup_prompt_pending',
];

test('initializeDispositions11e reproduces the initial mission_manager primary keys of every recorded game', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz'));
  assert.ok(files.length >= 18);
  let relicGames = 0;
  for (const f of files) {
    const b = JSON.parse(gunzipSync(readFileSync(new URL(f, DIR))).toString());
    const snap = b.initial_snapshot;
    const godot = snap.mission_manager;
    const state = structuredClone(snap);
    // start from a manager that never ran the 11e init (the keys it assigns are reset)
    for (const k of KEYS) delete state.mission_manager[k];
    delete state.meta.dispositions_11e;
    const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });
    initializeDispositions11e(ctx, state, new Tx(state), godot.player_dispositions['1'], godot.player_dispositions['2']);
    for (const k of KEYS) assert.deepEqual(state.mission_manager[k], godot[k], `${f} mission_manager.${k}`);
    assert.deepEqual(state.meta.dispositions_11e, snap.meta.dispositions_11e, `${f} meta.dispositions_11e`);
    if (godot.relic_markers_11e.length > 0) relicGames += 1;
  }
  assert.ok(relicGames >= 1, 'at least one game places relic markers');
});
