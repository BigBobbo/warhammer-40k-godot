// The on-demand AI suggestion (K) as state (src/suggest.ts) on the Godot save ork11e_orks_active: what the AI would
// do for the seat that owes the decision, as a pure preview (no state write), the board overlay's model
// (AISuggestionBoardOverlay: the actor ringed, one path + ghost per planned model destination, a shooting target
// ringed), and Accept (AIPlayer.accept_suggestion: the move routed and its planned positions staged + confirmed).
// The real key / button clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { acceptSuggestion, aiDataFrom, canAcceptSuggestion, overlaySummary, requestSuggestion, suggestionCardHtml } from '../src/suggest.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const AI = aiDataFrom(JSON.parse(readFileSync(new URL('../../ai/src/data/generated/ai-data.json', import.meta.url), 'utf8')));

function session(phase: number) {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_orks_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = phase;
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('Movement: a pure preview for the active seat, drawn as the actor ring + a path and ghost per planned model; the same board gives the same answer', () => {
  const s = session(7);
  const h0 = s.hash;
  const n0 = s.history.length;
  const sg = requestSuggestion(s.ctx, s.state, AI);
  assert.equal(s.hash, h0, 'no state write');
  assert.equal(s.history.length, n0, 'nothing dispatched');
  assert.equal(sg.meta.player, Number(s.state.meta.active_player));
  assert.ok(sg.meta.availableCount > 0);
  assert.match(String(sg.decision.type), /^BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)$/);
  assert.match(sg.title, /^Suggestion \(Movement\): /);
  const o = overlaySummary(s.state, sg.decision);
  assert.deepEqual(o.actors, [sg.decision.actor_unit_id]);
  assert.equal(o.moves, Object.keys(sg.decision._ai_model_destinations).length, 'one path + ghost per planned model');
  assert.ok(o.moves >= 1);
  assert.deepEqual(requestSuggestion(s.ctx, s.state, AI).decision._ai_model_destinations, sg.decision._ai_model_destinations, 'board-seeded preview: re-asking gives the same plan');
  assert.match(suggestionCardHtml(sg, canAcceptSuggestion(sg), ''), /id="ai-accept"(?! disabled)/);
});

test('Accept: the suggested move is carried out for the player (its models staged where the AI planned, the unit flagged moved)', () => {
  const s = session(7);
  const sg = requestSuggestion(s.ctx, s.state, AI);
  const uid = String(sg.decision.actor_unit_id);
  const r = acceptSuggestion(() => s.state, sg, (a) => {
    const x = s.dispatch(a);
    return { success: x.success, error: x.error, result: (x.result ?? {}) as Dict };
  });
  assert.ok(r.success, r.error);
  assert.equal(s.state.units[uid].flags?.moved, true, `${uid} moved`);
  const dests = sg.decision._ai_model_destinations as Dict;
  let placed = 0;
  for (const m of s.state.units[uid].models as Dict[]) {
    const d = dests[String(m.id)];
    if (d && Math.hypot(Number(m.position.x) - Number(d[0] ?? d.x), Number(m.position.y) - Number(d[1] ?? d.y)) < 1) placed++;
  }
  assert.ok(placed >= 1, `${placed} model(s) at the AI's planned positions`);
  const next = requestSuggestion(s.ctx, s.state, AI);
  assert.notEqual(next.decision.actor_unit_id, uid, 'the next suggestion is about another unit');
});

test('Shooting: the suggestion names its target, ringed on the board', () => {
  const s = session(8);
  const sg = requestSuggestion(s.ctx, s.state, AI);
  assert.ok(Object.keys(sg.decision).length > 0, sg.title);
  const o = overlaySummary(s.state, sg.decision);
  assert.ok(o.targets.length >= 1, `${sg.decision.type}: targets ${JSON.stringify(o)}`);
});
