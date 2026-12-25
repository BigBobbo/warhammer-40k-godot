// Godot's CoherencyWarningVisual on the board (ScoringController._spawn_coherency_markers): while the 03.03 coherency
// removal choice is open, every pending offender gets the flashing red ring + its dashed 2" reach, the first (most
// isolated) offender of each unit the loud one with the OUT OF COHERENCY label. Fixture as coherency-removal (Y3):
// asym_orks_vs_custodes_postdeploy at the Scoring phase, END_SCORING raises the choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { coherencyMarkers, coherencyWarningSvg } from '../src/coherency-warning.ts';
import { engineTables } from './support/cf-g01.ts';

function atScoring() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = 11; // Phase.SCORING
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 7, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('coherency markers: none before the choice; one per pending offender after END_SCORING, rank 0 primary', () => {
  const s = atScoring();
  assert.deepEqual(coherencyMarkers(s.state), []);
  assert.equal(coherencyWarningSvg([]), '');
  const end = s.dispatch({ type: 'END_SCORING' });
  assert.ok(end.success, end.error);
  const pending = s.state.phase_state.scoring._coherency_removal_pending as Dict[];
  const marks = coherencyMarkers(s.state);
  const want = pending.flatMap((e) => (e.offenders as string[]).map((m, i) => `${e.unit_id}/${m}/${i === 0}`)).sort();
  assert.deepEqual(marks.map((k) => `${k.unitId}/${k.modelId}/${k.primary}`).sort(), want);
  for (const k of marks) {
    const m = (s.state.units[k.unitId].models as Dict[]).find((x) => String(x.id) === k.modelId)!;
    assert.deepEqual([k.x, k.y], [m.position.x, m.position.y]);
    const r = (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
    assert.ok(Math.abs(k.baseRadius - r) < 1e-9 && Math.abs(k.reachRadius - (r + 80)) < 1e-9, 'reach = base + 2"');
  }
  const svg = coherencyWarningSvg(marks);
  assert.equal((svg.match(/class="coherency-warning( primary)?"/g) ?? []).length, marks.length);
  assert.equal((svg.match(/>OUT OF COHERENCY</g) ?? []).length, 2 * pending.length, 'label (+ shadow) on each unit\'s primary only');
  assert.ok(svg.includes('stroke="rgb(242,41,41)"') && svg.includes('dur="0.45s"'), 'Color(0.95, 0.16, 0.16), 2.2 Hz flash');
  // networked: a seat sees only its own units' entries
  const owners = [...new Set(pending.map((e) => Number(e.player)))];
  for (const p of [1, 2]) assert.equal(coherencyMarkers(s.state, p).length, owners.includes(p) ? marks.filter((k) => k.player === p).length : 0);
  // removing the offenders until coherent clears them
  for (let i = 0; i < 400 && s.state.phase_state?.scoring?._awaiting_coherency_removal === true; i++) {
    const e = (s.state.phase_state.scoring._coherency_removal_pending as Dict[])[0];
    assert.ok(s.dispatch({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: e.unit_id, model_id: (e.offenders as string[])[0] }).success);
  }
  assert.deepEqual(coherencyMarkers(s.state), []);
});
