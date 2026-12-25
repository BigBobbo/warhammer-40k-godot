// Marked for Death (secondary_interaction opponent_selects_units; MarkedForDeathDialog.gd): flows.markedForDeathPrompt
// reads the pending card, markedForDeathAction builds RESOLVE_MARKED_FOR_DEATH {player: drawer, alpha_targets, gamma}.
// TEST SETUP: no recorded game draws the card, so the drawn-and-pending card is planted as SMM's draw leaves it
// (createActiveMission + pending_interaction / interaction_type / interaction_details) on the Godot save
// cus11e_c5_active in the Command phase. The panel clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { engineTables } from './support/cf-g01.ts';

function session() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 6;
  const ps = r.state.secondary_missions.player_state['1'];
  ps.active = [...(ps.active ?? []), { id: 'marked_for_death', name: 'Marked for Death', number: 13, category: 'Purge the Enemy', scoring: {}, requires_action: false, action: {}, vp_scored: 0, vp_scored_this_turn: 0, achieved: false, pending_interaction: true, interaction_type: 'opponent_selects_units', interaction_details: { alpha_targets: 3, fallback_if_fewer: true }, mission_data: {} }];
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('markedForDeathPrompt: the drawer, the opponent who picks, the opponent units, 3 Alpha targets', () => {
  const s = session();
  const p = F.markedForDeathPrompt(s.state)!;
  assert.ok(p);
  assert.equal(p.drawer, 1);
  assert.equal(p.opponent, 2);
  assert.equal(p.required, 3);
  assert.ok(p.units.length >= 4 && p.units.every((u) => s.state.units[u].owner === 2), p.units.join(','));
});

test('RESOLVE_MARKED_FOR_DEATH from the picks: accepted, the card resolved, the targets marked alpha / gamma', () => {
  const s = session();
  const p = F.markedForDeathPrompt(s.state)!;
  const [a1, a2, a3, g] = p.units;
  const r = s.dispatch(F.markedForDeathAction(p, [a1, a2, a3], g));
  assert.ok(r.success, r.error);
  assert.equal(F.markedForDeathPrompt(s.state), null, 'no longer pending');
  assert.deepEqual([a1, a2, a3].map((u) => s.state.units[u].flags?.marked_for_death), ['alpha', 'alpha', 'alpha']);
  assert.equal(s.state.units[g].flags?.marked_for_death, 'gamma');
  assert.equal(s.validate(F.markedForDeathAction(p, [a1], a1)).valid, false, 'the Gamma cannot be an Alpha');
});
