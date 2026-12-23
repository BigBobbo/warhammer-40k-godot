// Codex: Orks (11e) Kommandos "Taktikal Know-wotz": the engine action
// ORK11E_SPLIT_UNIT (Deployment phase, codex/orks/split.ts) against Godot's own
// GameState.split_unit_at_deployment (tools/parity/export_ork_split_goldens.gd:
// the function DeploymentController calls when the player answers "Split"; Godot
// has no action for it). Each case dispatches the action on Godot's board
// through the real pipeline: refused exactly where Godot returns "", and where
// Godot splits, every unit afterwards equals Godot's, key order included (the
// sibling's id, its renumbered models 5-9, the split markers, the Bomb Squig /
// Found 'Em! flags and display names, the _SPLIT1 id on a collision).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { createContext, dispatch, PhaseRegistry } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { deploymentPhase } from '../src/phases/setup/index.ts';
import { ORK11E_SPLIT_UNIT, splitCandidates } from '../src/codex/orks/split.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const GOLDEN = new URL('./fixtures/godot-ork-split-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

test('ORK11E_SPLIT_UNIT = Godot GameState.split_unit_at_deployment (Kommandos 5 + 5; refusals)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const seen: string[] = [];
  for (const c of (golden as Obj).cases as Obj[]) {
    const s = cloneValue(c.state) as State;
    const ctx = createContext({ registry: new PhaseRegistry([deploymentPhase]), seeds: new SeedSource({ testModeSeed: 7 }) });
    const r = dispatch(ctx, s, { type: ORK11E_SPLIT_UNIT, unit_id: c.unit_id, player: 1 });
    const godotSplit = c.sibling_id !== '';
    assert.equal(r.success, godotSplit, `${c.name}: accepted iff Godot splits (${JSON.stringify(r.error ?? r.errors ?? '')})`);
    // A refused split leaves the units as Godot's (untouched); an accepted one leaves them exactly as Godot's.
    assert.deepEqual(Object.keys(s.units), Object.keys(c.units_after), `${c.name}: unit ids (order)`);
    for (const uid of Object.keys(c.units_after)) assert.equal(JSON.stringify((s.units as Obj)[uid]), JSON.stringify(c.units_after[uid]), `${c.name}: ${uid}`);
    if (godotSplit) assert.ok(Object.prototype.hasOwnProperty.call(s.units, c.sibling_id), `${c.name}: sibling ${c.sibling_id}`);
    seen.push(`${c.name}:${godotSplit ? c.sibling_id : 'refused'}`);
  }
  assert.deepEqual(seen, [
    'split:U_KOMMANDOS_A_SPLIT', 'no_flags:U_KOMMANDOS_A_SPLIT', 'collision:U_KOMMANDOS_A_SPLIT1',
    'dead_model:refused', 'deployed:refused', 'no_ability:refused', 'resplit:refused',
  ]);
});

test('ORK11E_SPLIT_UNIT: only the deploying player\'s eligible units (the prompt\'s candidates)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const c = ((golden as Obj).cases as Obj[]).find((x) => x.name === 'split') as Obj;
  const s = cloneValue(c.state) as State;
  assert.deepEqual(splitCandidates(s, 1), ['U_KOMMANDOS_A']);
  assert.deepEqual(splitCandidates(s, 2), [], 'P2 has none (and P1\'s are not P2\'s to split)');
  const ctx = createContext({ registry: new PhaseRegistry([deploymentPhase]), seeds: new SeedSource({ testModeSeed: 7 }) });
  assert.equal(dispatch(ctx, s, { type: ORK11E_SPLIT_UNIT, unit_id: 'U_KOMMANDOS_A', player: 2 }).success, false, 'not the owner');
  (s.meta as Obj).active_player = 2;
  assert.equal(dispatch(ctx, s, { type: ORK11E_SPLIT_UNIT, unit_id: 'U_KOMMANDOS_A', player: 1 }).success, false, 'not the deploying player');
  (s.meta as Obj).active_player = 1;
  assert.equal(dispatch(ctx, s, { type: ORK11E_SPLIT_UNIT, unit_id: 'U_KOMMANDOS_A', player: 1 }).success, true);
  assert.deepEqual(splitCandidates(s, 1), [], 'the halves are not offered again');
});
