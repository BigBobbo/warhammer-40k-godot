// 11e 03.03 at the end of the turn (ScoringPhase._handle_end_turn -> coherency_removal_required): the
// CoherencyRemovalDialog answers. Godot save asym_orks_vs_custodes_postdeploy (AI4's app-turn fixture): the
// Ork Boyz blobs break the 9" envelope, so END_SCORING raises the 03.03 choice. Checked: flows.coherencyRemovalAnswers
// (the board's prompt) and ui-kit's coherencyRemovalRequest (the app's prompt) list exactly the phase's pending
// offenders, most isolated first per unit, with Godot's labels; every answer validates; the choice re-computes
// after each removal; once coherent, END_TURN (which ScoringController re-sends) ends the turn. The click path
// in web/apps/game is packages/game-test/scripts/app-turn.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { coherencyRemovalRequest, coherencyRemovalRequests, requestFromEvent } from '@w40k/ui-kit';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { engineTables } from './support/cf-g01.ts';

function atScoring() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = F.Phase.SCORING;
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 7, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('03.03 end-of-turn coherency removal: the prompt lists the pending offenders (Godot labels), each answer is accepted, then END_TURN ends the turn', () => {
  const s = atScoring();
  const end = s.dispatch({ type: 'END_SCORING' });
  assert.ok(end.success, end.error);
  const sc = () => (s.state.phase_state?.scoring ?? {}) as Dict;
  assert.equal(sc()._awaiting_coherency_removal, true, 'END_SCORING raised the 03.03 choice');
  const d = F.decisionsFrom(end.events as Dict[]).find((x) => x.kind === 'coherency_removal');
  assert.ok(d, 'a coherency_removal decision');
  assert.equal(F.decisionTitle(d), 'Out of Coherency — Remove Models (03.03)');
  const pending = sc()._coherency_removal_pending as Dict[];
  const offenders = pending.flatMap((e) => (e.offenders as string[]).map((m) => `${e.unit_id}/${m}`));
  assert.ok(offenders.length > 1);

  // the board's answers: one per offender, in the phase's order, each accepted
  const answers = F.decisionAnswers((a) => s.validate(a), [], d, s.state);
  assert.deepEqual(answers.map((a) => `${a.unit_id}/${a.model_id}`), offenders);
  for (const a of answers) {
    assert.equal(a.type, 'REMOVE_MODEL_FOR_COHERENCY');
    assert.equal(a.player, undefined, "the dialog's button sends no player");
  }
  const first = pending[0];
  const gap = Number((first.offender_details as Dict[]).find((x) => x.model_id === first.offenders[0])!.nearest_inches);
  assert.equal(answers[0].description, `${s.state.units[first.unit_id].meta.display_name ?? first.unit_name} (Player ${first.player}): Remove ${first.offenders[0]} — ${gap.toFixed(1)}" from nearest`);
  assert.equal(answers[1].description.endsWith(`: Remove ${first.offenders[1]}`), true);

  // the app's prompt (ui-kit): the same options, grouped by unit, Godot's title / labels, answered by the active seat
  const req = coherencyRemovalRequest(s.state as never)!;
  assert.ok(req);
  assert.equal(req.dialog, 'CoherencyRemovalDialog');
  assert.equal(req.title, 'Out of Coherency — Remove Models (03.03)');
  const ownerSet = [...new Set(pending.map((e) => Number(e.player)))];
  assert.equal(req.player, ownerSet.length === 1 ? ownerSet[0] : Number(s.state.meta.active_player), 'state only: the single owner asked, else the active player');
  assert.equal(req.grouped, true);
  assert.deepEqual(req.options.map((o) => `${(o.action as Dict).unit_id}/${(o.action as Dict).model_id}`), offenders);
  assert.equal(req.options[0].label, `Remove ${first.offenders[0]} — ${gap.toFixed(1)}" from nearest`);
  assert.equal(new Set(req.options.map((o) => o.group)).size, pending.length, 'one row per pending unit (Boyz Alpha / Beta / Gamma apart)');

  // whose prompt: the room's decision decides — today the active player for every entry; with the per-owner split
  // (Godot networked: ScoringController filters by entry.player) each owner for its own units
  const owners = [...new Set(pending.map((e) => Number(e.player)))].sort();
  assert.deepEqual(coherencyRemovalRequests(s.state as never).map((r) => r.player), owners, 'one request per owner (state only)');
  // hot-seat / vs AI (not networked): Godot's ONE dialog for the active player listing every pending unit with its owner
  const single = coherencyRemovalRequests(s.state as never, { networked: false });
  assert.equal(single.length, 1, 'one CoherencyRemovalDialog');
  assert.equal(single[0].player, owners.length === 1 ? owners[0] : Number(s.state.meta.active_player), "the only owner's, else the active player's");
  assert.deepEqual(single[0].options.map((o) => `${(o.action as Dict).unit_id}/${(o.action as Dict).model_id}`), offenders, "every owner's rows");
  assert.deepEqual([...new Set(single[0].options.map((o) => o.group))], pending.map((e) => `${String(s.state.units[e.unit_id].meta.display_name ?? e.unit_name)} (Player ${e.player})`), 'rows labelled "<unit> (Player N)"');
  const active = Number(s.state.meta.active_player);
  const asActive = requestFromEvent(s.ctx as never, s.state as never, { type: 'decision_required', kind: 'coherency_removal', player: active, data: { pending } })!;
  assert.equal(asActive.player, active, "the active player's decision: the active player's prompt, every entry");
  assert.equal(asActive.options.length, offenders.length);
  for (const o of owners) {
    const mine = pending.filter((e) => Number(e.player) === o);
    const ownerDecision = { kind: 'coherency_removal', player: o, actingPlayer: o, data: { pending: mine } };
    const r = requestFromEvent(s.ctx as never, s.state as never, { type: 'decision_required', ...ownerDecision })!;
    assert.equal(r.player, o, `P${o}'s own decision: P${o}'s prompt`);
    assert.deepEqual(r.options.map((x) => `${(x.action as Dict).unit_id}/${(x.action as Dict).model_id}`), mine.flatMap((e) => (e.offenders as string[]).map((m) => `${e.unit_id}/${m}`)));
    assert.deepEqual(F.decisionAnswers((a) => s.validate(a), [], ownerDecision, s.state).map((a) => String(a.unit_id)).filter((u, i, arr) => arr.indexOf(u) === i), mine.map((e) => String(e.unit_id)), `P${o}'s answers: its own units only`);
  }

  // END_TURN is refused until every unit is coherent; each removal re-computes the choice
  assert.equal(s.validate({ type: 'END_TURN' }).valid, false, 'END_TURN waits for the 03.03 removals');
  let removed = 0;
  for (let i = 0; i < 200 && sc()._awaiting_coherency_removal === true; i++) {
    const a: Dict = F.coherencyRemovalAnswers(s.state, d)[0];
    const { description: _d, ...clean }: Dict = a;
    assert.ok(s.dispatch(clean).success, `remove ${a.unit_id}/${a.model_id}`);
    removed++;
    const now = F.coherencyRemovalAnswers(s.state, d);
    assert.equal(now.length, ((sc()._coherency_removal_pending ?? []) as Dict[]).reduce((n, e) => n + e.offenders.length, 0), 'the answers follow the live pending list');
  }
  assert.ok(removed > 0);
  assert.equal(sc()._awaiting_coherency_removal, false, 'coherency restored');
  assert.equal(coherencyRemovalRequest(s.state as never), null, 'the prompt closes');
  assert.equal(F.decisionAnswers((a) => s.validate(a), [], d, s.state).length, 0, 'no answer left');
  const p = Number(s.state.meta.active_player);
  const et = s.dispatch({ type: 'END_TURN' });
  assert.ok(et.success, et.error);
  assert.notEqual(Number(s.state.meta.active_player), p, 'the turn ended');
});
