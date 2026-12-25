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
import { acceptSuggestion, aiDataFrom, buildBreakdown, canAcceptSuggestion, overlaySummary, previewOf, requestSuggestion, suggestionCardHtml, suggestionDriver } from '../src/suggest.ts';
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
  assert.match(html, /id="ai-next"/);
  // the breakdown text (Godot's breakdown_text): sections, the UNIT-ORDER note, the records, the AI's notes
  const bt = buildBreakdown(shoot.decision, shoot.meta).text;
  assert.match(bt, /^== THE AI WOULD ==\n/);
  assert.match(bt, /\nShooting first: .+ — .+\. \d+ more queued — click a unit below \(or ◀ \/ ▶\) to see its plan\./);
  assert.match(bt, /\n> 1\. /, 'the acting unit marked in the queue');
  assert.match(bt, /\n== DEVELOPER DETAILS ==/);
  if ((shoot.decision._ai_decision_records ?? []).length) assert.match(bt, /\nPicked: /);
  if ((shoot.decision._ai_thinking_steps ?? []).length) assert.match(bt, /\n== AI'S NOTES ==\n- /);
  const full = buildBreakdown(shoot.decision, shoot.meta, new Set(), true).text;
  assert.ok(full.length > bt.length && /read as: (ledger|factors)/.test(full), 'full_text opens the developer details');
  const h = s.hash;
  const second = String(mo.order[1].unit_id);
  const f = requestSuggestion(drv, second);
  assert.equal(f.decision.actor_unit_id ?? f.decision.unit_id, second, 'focus: the plan for that unit');
  assert.equal(f.decision._ai_unit_order?.focused, true);
  assert.match(buildBreakdown(f.decision, f.meta).text, /\nShowing .* — 2nd in the order\. Not what the AI does next: it would \w+ .+ first \(/);
  assert.equal(s.hash, h, 'focus is a preview too');
});

test('breakdown records: the pick, Why not the runner-up, All options with bars, per-option details; a hovered option previews its target / point', () => {
  const { s, drv } = session(7);
  // the first suggestion is the engaged fall back; accept until a decision with scored options comes up
  let sg = requestSuggestion(drv);
  for (let i = 0; i < 12 && !((sg.decision._ai_decision_records ?? []) as Dict[]).some((r) => (r.candidates ?? []).length >= 2 && r.decision_type !== 'rule_based'); i++) {
    assert.ok(acceptSuggestion(drv, sg).success);
    sg = requestSuggestion(drv);
  }
  const ri = (sg.decision._ai_decision_records as Dict[]).findIndex((r) => (r.candidates ?? []).length >= 2 && r.decision_type !== 'rule_based');
  assert.ok(ri >= 0, `a decision with scored options (${sg.decision.type})`);
  const t = buildBreakdown(sg.decision, sg.meta).text;
  assert.match(t, /\nPicked: /);
  assert.match(t, /\nAll options( \(top \d+ of \d+ shown\))?:\n  \* .+ — picked/);
  assert.match(t, /\nWhy not ".+"\? It scored .+\.|Every other option was ruled out/);
  const rec = (sg.decision._ai_decision_records as Dict[])[ri];
  const other = (rec.candidates as Dict[]).findIndex((_, i) => i !== Number(rec.chosen_index));
  const open = buildBreakdown(sg.decision, sg.meta, new Set([`opt:${ri}:${other}`])).text;
  assert.ok(open.length > t.length && /\n      (Score made of:|Facts: |\(no values\)|[A-Z])/.test(open), 'details open under the option');
  const pv = previewOf(s.state, sg.decision, ri, other);
  assert.ok(pv === null || pv.label === String(rec.candidates[other].description ?? ''), 'the preview is the hovered option');
});

test('Accept over a session that only knows the action was sent (a room: no events in the reply) does not throw', () => {
  const { s } = session(7);
  const sent: Dict[] = [];
  // NetBoardSession.dispatch: { valid, success, pending } until the room's result arrives (no events)
  const drv = suggestionDriver(s.ctx, s.state, AI, (a) => {
    sent.push(a);
    const r = s.dispatch(a) as unknown as Dict;
    return { success: r.success, valid: r.success, pending: true, error: r.error };
  });
  const sg = requestSuggestion(drv);
  assert.match(String(sg.decision.type), /^BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)$/);
  const r = acceptSuggestion(drv, sg);
  assert.ok(r.success, r.error);
  assert.ok(sent.some((a) => a.type === sg.decision.type), `sent ${sent.map((a) => a.type).join(', ')}`);
});
