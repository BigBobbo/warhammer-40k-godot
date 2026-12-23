// Exporter 2.1.0 records a phase-completing action (phase_completing: true, processed_in_phase) AFTER the next phase's
// entry, carrying the next phase in `phase`: g28 #260 (APPLY_HEROIC_INTERVENTION_MOVE, run in CHARGE) is recorded with
// phase 10. liveSessionFromBundle's re-entry prologue also breaks where the phase an action RAN in changes
// (phaseBoundary; bundleActionPhase = engine replay actionPhase), so a live session at g28 #261 — the first FIGHT action
// — re-enters the Fight phase (11e Pile In step live). segmentStart keeps the recorded runs (the anchors). R1's finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { bundleActionPhase, liveSessionFromBundle, phaseBoundary, segmentStart } from '../src/index.ts';
import { availableActionsFor } from '../src/actions.ts';
import type { Dict } from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';

const G28 = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', import.meta.url))))) as Dict;

test('bundleActionPhase: a 2.1.0 phase-completing action belongs to the phase it ran in', () => {
  const e = G28.actions[259];
  assert.equal(e.phase_completing, true);
  assert.equal(Number(e.phase), 10);
  assert.equal(bundleActionPhase(e), 9);
  assert.equal(bundleActionPhase(G28.actions[260]), 10);
  assert.equal(phaseBoundary(G28.actions[259], G28.actions[260]), true, '#261 starts the FIGHT play (the action before it ran in CHARGE)');
  assert.equal(phaseBoundary(G28.actions[260], G28.actions[261]), false);
  assert.equal(segmentStart(G28 as never, 261), 260, 'the recorded run (anchors) still starts at the recorded entry');
});

test('liveSessionFromBundle at g28 #261 re-enters the Fight phase: the 11e Pile In step is live and the recorded PILE_IN reproduces Godot', () => {
  const s = liveSessionFromBundle(G28 as never, engineTables(), 261, { seats: 'human' });
  assert.equal(s.state.phase_state?.fight?.pile_in_step_11e, 1);
  const types = (availableActionsFor(s.ctx, s.state).actions as Dict[]).map((a) => a.type);
  assert.ok(types.includes('PILE_IN') && types.includes('END_PILE_IN'), types.join(','));
  const rec = { ...(G28.actions[260].action as Dict) };
  for (const k of Object.keys(rec)) if (k.startsWith('_')) delete rec[k];
  const r = s.dispatch(rec);
  assert.ok(r.success, r.error);
  const want = G28.actions[260].state_hash_after;
  if (want !== undefined) assert.equal(s.hash, Number(want), 'Godot hash after the recorded PILE_IN');
});
