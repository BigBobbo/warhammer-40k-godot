// The on-demand AI suggestion (K) on the board (src/suggest.ts over AI4's @w40k/ai/suggest) on the Godot save
// ork11e_orks_active: what the AI would do for the seat that owes the decision, as a pure preview (no state write),
// equal to the AI's own next decision; the UNIT-ORDER note with per-unit focus; the board overlay's model
// (AISuggestionBoardOverlay); and Accept (AIPlayer.accept_suggestion: routed through the board session's dispatch,
// the plan staged + confirmed). The real key / button clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { acceptSuggestion, aiDataFrom, canAcceptSuggestion, overlaySummary, requestSuggestion, suggestionCardHtml, suggestionDriver } from '../src/suggest.ts';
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

test('Movement: a pure preview for the active seat, with the UNIT-ORDER note; drawn as the actor ring + a path and ghost per planned model', () => {
  const { s, drv } = session(7);
  const h0 = s.hash;
  const sg = requestSuggestion(drv);
  assert.equal(s.hash, h0, 'no state write');
  assert.equal(s.history.length, 0, 'nothing dispatched');
  assert.equal(Number(sg.meta.player), Number(s.state.meta.active_player));
  assert.equal(sg.meta.phase_name, 'Movement');
  assert.match(String(sg.decision.type), /^BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)$/);
  const o = overlaySummary(s.state, sg.decision);
  assert.deepEqual(o.actors, [sg.decision.actor_unit_id]);
  assert.equal(o.moves, Object.keys(sg.decision._ai_model_destinations).length, 'one path + ghost per planned model');
  assert.deepEqual(requestSuggestion(drv).decision._ai_model_destinations, sg.decision._ai_model_destinations, 'the same board gives the same plan');
  assert.match(suggestionCardHtml(sg, canAcceptSuggestion(drv, sg), ''), /id="ai-accept"(?! disabled)/);
  assert.equal(s.hash, h0);
});

test('Accept: the suggested move is carried out for the player (routed through the session; the unit flagged moved)', () => {
  const { s, drv } = session(7);
  const sg = requestSuggestion(drv);
  const uid = String(sg.decision.actor_unit_id);
  const r = acceptSuggestion(drv, sg);
  assert.ok(r.success, r.error);
  assert.ok(s.history.length >= 2, `${s.history.length} action(s) in the session's history (undoable)`);
  assert.equal(s.state.units[uid].flags?.moved, true, `${uid} moved`);
  const next = requestSuggestion(drv);
  assert.notEqual(next.decision.actor_unit_id, uid, 'the next suggestion is about another unit');
  assert.equal(canAcceptSuggestion(drv, sg, true).ok, false, 'online games refuse Accept');
});

test('Shooting: the target ringed; after the grenade, the UNIT-ORDER note and per-unit focus (◀ / ▶)', () => {
  const { s, drv } = session(8);
  const sg = requestSuggestion(drv);
  assert.ok(Object.keys(sg.decision).length > 0, sg.title);
  assert.ok(overlaySummary(s.state, sg.decision).targets.length >= 1, `${sg.decision.type}: a target ringed`);
  assert.ok(acceptSuggestion(drv, sg).success);
  const shoot = requestSuggestion(drv);
  const mo = shoot.decision._ai_unit_order as Dict;
  assert.ok(mo && mo.order.length >= 2, `${shoot.decision.type}: UNIT-ORDER note with the queue`);
  assert.equal(mo.acting_unit_id, shoot.decision.actor_unit_id);
  const html = suggestionCardHtml(shoot, canAcceptSuggestion(drv, shoot), '', mo.order.map((e: Dict) => String(e.unit_id)));
  assert.match(html, /id="ai-unit-order"/);
  assert.match(html, /id="ai-next"/);
  const h = s.hash;
  const second = String(mo.order[1].unit_id);
  const f = requestSuggestion(drv, second);
  assert.equal(f.decision.actor_unit_id ?? f.decision.unit_id, second, 'focus: the plan for that unit');
  assert.equal(f.decision._ai_unit_order?.focused, true);
  assert.match(suggestionCardHtml(f, { ok: true, reason: '' }, ''), /Showing .* — 2nd in the order\. Not what the AI does next/);
  assert.equal(s.hash, h, 'focus is a preview too');
});
