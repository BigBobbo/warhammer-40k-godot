// AISuggestionTestCases (src/ai-test-cases.ts): a reviewed K suggestion saved as a regression case — the signature
// (type + ids + the first main record's chosen option), the id, the three files (.w40ksave in SaveLoadManager's
// format, the .meta sidecar, the wh40k_ai_test_case JSON), and check_case's good / bad verdicts. The card's
// Good / Bad call buttons and the IndexedDB writes are driven in game-test scripts/suggest-scenarios.ts
// (ai_suggestion_save_test_case, desktop + phone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { computeStateHash, deserializeGameState, loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { aiDataFrom, requestSuggestion, suggestionCardHtml, suggestionDriver, REVIEW_HINT } from '../src/suggest.ts';
import { buildCase, caseId, checkCase, choiceId, FORMAT, sameChoice, signature } from '../src/ai-test-cases.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const AI = aiDataFrom(JSON.parse(readFileSync(new URL('../../ai/src/data/generated/ai-data.json', import.meta.url), 'utf8')));

function session(phase: number) {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_orks_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = phase;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const drv = suggestionDriver(s.ctx, s.state, AI, (a) => s.dispatch(a) as unknown as Dict);
  return { s, drv };
}

test('signature: type + the id fields + sorted targets + the first MAIN record\'s choice (side records skipped)', () => {
  const d = {
    type: 'SHOOT',
    actor_unit_id: 'U_A',
    unit_id: '',
    payload: { target_unit_ids: ['U_Z', 'U_B'] },
    _ai_decision_records: [
      { decision_type: 'proactive_stratagem', chosen_index: 0, candidates: [{ key: 'held' }] },
      { decision_type: 'shooting_target', chosen_index: 1, candidates: [{ key: 'U_X' }, { key: 'U_B' }] },
    ],
  };
  assert.deepEqual(signature(d), { type: 'SHOOT', actor_unit_id: 'U_A', targets: 'U_B,U_Z', decision: 'shooting_target', choice: 'key:U_B' });
  assert.equal(choiceId({ pos: [10.5, -2.5] }), 'pos:11,-3', 'roundi: half away from zero');
  assert.equal(choiceId({ description: 'Hold' }), 'desc:Hold');
  assert.ok(sameChoice({ type: 'A', x: '1' }, { type: 'A', x: 1 }));
  assert.ok(!sameChoice({ type: 'A' }, { type: 'A', x: '1' }), 'an extra key now is a different choice');
});

test('caseId: <YYYYMMDD_HHMMSS>_<phase>_p<player>_<verdict> (local time, like Time.get_datetime_string_from_system)', () => {
  assert.equal(caseId({ phase_name: 'Movement', player: 1 }, 'bad', new Date(2026, 11, 24, 9, 5, 7)), '20261224_090507_movement_p1_bad');
  assert.equal(caseId({}, 'good', new Date(2026, 0, 2, 3, 4, 5)), '20260102_030405_phase_p0_good');
});

test('buildCase: the .w40ksave loads back to the same state hash; the case JSON carries verdict, note and signature; nothing dispatched', async () => {
  const { s, drv } = session(7);
  const h0 = s.hash;
  const sg = requestSuggestion(drv);
  const now = new Date(2026, 11, 24, 12, 0, 0);
  const gz = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(gzipSync(b));
  const built = await buildCase(s.state as Dict, sg.decision, sg.meta, 'bad', 'should stay on the home objective', { now, gameVersion: '9.9.9', gzip: gz });
  assert.deepEqual(built.files.map((f) => f.name), [`${built.id}.w40ksave`, `${built.id}.meta`, `${built.id}.json`]);
  assert.equal(built.id, `20261224_120000_movement_p${sg.meta.player}_bad`);
  // the save: StateSerializer format (compressed past 50 KB), loads back to the same engine state
  const save = built.files[0].text;
  const back = deserializeGameState(save, { codec: { gzip: (b) => new Uint8Array(gzipSync(b)), gunzip: (b) => new Uint8Array(gunzipSync(b)) } });
  assert.ok(back.ok, String((back as Dict).error ?? ''));
  assert.equal(computeStateHash((back as Dict).state), computeStateHash(s.state as never), 'the saved position is the live one');
  const c = JSON.parse(built.files[2].text);
  assert.equal(c.format, FORMAT);
  assert.equal(c.verdict, 'bad');
  assert.equal(c.note, 'should stay on the home objective');
  assert.equal(c.game_version, '9.9.9');
  assert.equal(c.phase_name, 'Movement');
  assert.equal(c.save_file, `${built.id}.w40ksave`);
  assert.equal(c.created, '2026-12-24 12:00:00');
  assert.deepEqual(c.signature, signature(sg.decision));
  assert.equal(c.signature.type, sg.decision.type);
  assert.ok(Object.keys(c).every((k, i, a) => i === 0 || a[i - 1] < k), 'keys sorted (Godot JSON.stringify sort_keys)');
  const m = JSON.parse(built.files[1].text);
  assert.equal(m.save_info.save_type, 'ai_test_case');
  assert.equal(m.description, `AI test case ${built.id}`);
  assert.equal(m.preview.players['1'].total_units > 0, true);
  assert.equal(s.hash, h0, 'no state write');
  assert.equal(s.history.length, 0, 'nothing dispatched');
  // check_case: the same position asks the same → a good case passes, a bad one fails until the AI changes
  assert.equal(checkCase(c, requestSuggestion(drv).decision).pass, false, 'bad: FAIL while the AI repeats it');
  assert.equal(checkCase({ ...c, verdict: 'good' }, requestSuggestion(drv).decision).pass, true, 'good: PASS while it holds');
  assert.equal(checkCase({ ...c, signature: { ...c.signature, type: 'X' } }, requestSuggestion(drv).decision).pass, true, 'bad: PASS once it differs');
  await assert.rejects(buildCase(s.state as Dict, {}, sg.meta, 'good', '', { now, gameVersion: '' }), /no suggestion to save/);
});

test('the card\'s review row: NoteEdit, Good call / Bad call, ReviewStatus (default hint, saved, error)', () => {
  const { drv } = session(7);
  const sg = requestSuggestion(drv);
  const h = suggestionCardHtml(sg, { ok: true, reason: '' }, '');
  assert.match(h, /id="ai-note"/);
  assert.match(h, /data-ui="ai-case" data-verdict="good" id="ai-good-call"[^>]*>Good call</);
  assert.match(h, /data-ui="ai-case" data-verdict="bad" id="ai-bad-call"[^>]*>Bad call</);
  assert.ok(h.includes(REVIEW_HINT));
  const saved = suggestionCardHtml(sg, { ok: true, reason: '' }, '', [], new Set(), { note: '', status: 'Saved test case X\nindexeddb://ai_test_cases/X.json', ok: true, files: ['ai_test_cases/X.json'] });
  assert.match(saved, /data-ok="true"[^>]*>Saved test case X<br>indexeddb/);
  assert.match(saved, /id="ai-case-download"/);
});
