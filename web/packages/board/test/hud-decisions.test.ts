// Phase 5.5: score / VP HUD view model; decision_required prompts answered with engine-validated actions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor, stateAtAction } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { scoreHtml, scoreView } from '../src/hud.ts';
import { B, engineTables } from './support/cf-g01.ts';

test('HUD: VP / CP / objectives / missions from the engine state (cf_g01 at its end)', () => {
  const v = scoreView(B.final_snapshot);
  const [p1, p2] = v.players;
  assert.equal(p1.vp, B.final_snapshot.players['1'].vp);
  assert.equal(p2.vp, B.final_snapshot.players['2'].vp);
  assert.equal(p1.primaryVp + p1.secondaryVp, p1.vp);
  assert.equal(p1.cp, B.final_snapshot.players['1'].cp);
  assert.equal(p1.primary, B.final_snapshot.mission_manager.player_primary_missions['1'].name);
  const ctl = Object.values(B.final_snapshot.mission_manager.objective_control_state as { [k: string]: number });
  assert.equal(p1.objectives + p2.objectives, ctl.filter((c) => c === 1 || c === 2).length);
  const html = scoreHtml(v);
  assert.match(html, new RegExp(`data-player="1" data-vp="${p1.vp}"`));
  const early = scoreView(stateAtAction(B, 30));
  assert.deepEqual([early.players[0].vp, early.players[1].vp], [0, 0]);
});

test('decision_required: the advance roll asks for a Command Re-roll; the answers are engine-valid USE / DECLINE', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const r = s.dispatch({ type: 'BEGIN_ADVANCE', actor_unit_id: 'U_CUSTODIAN_GUARD_B' });
  assert.ok(r.success);
  const ds = F.decisionsFrom(s.lastEvents);
  assert.deepEqual(ds.map((d) => d.kind), ['command_reroll']);
  const ans = F.decisionAnswers((a) => s.validate(a), availableActionsFor(s.ctx, s.state).actions, ds[0]);
  assert.deepEqual(ans.map((a) => a.type), ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
  assert.ok(s.dispatch(ans[1]).success);
  assert.equal(F.decisionAnswers((a) => s.validate(a), availableActionsFor(s.ctx, s.state).actions, ds[0]).length, 0, 'answered: no longer offered');
});

test('decision_required: the charge roll asks for a Command Re-roll too (first CHARGE with a declaration)', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' });
  assert.ok(s.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: 'U_CUSTODIAN_GUARD_C', payload: { target_unit_ids: ['U_WAZDAKKA_GUTSMEK_A'] } }).success);
  assert.ok(s.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: 'U_CUSTODIAN_GUARD_C' }).success);
  const ds = F.decisionsFrom(s.lastEvents);
  assert.ok(ds.some((d) => d.kind === 'command_reroll'), ds.map((d) => d.kind).join());
  const ans = F.decisionAnswers((a) => s.validate(a), availableActionsFor(s.ctx, s.state).actions, ds.find((d) => d.kind === 'command_reroll')!);
  assert.ok(ans.some((a) => a.type === 'USE_COMMAND_REROLL'));
});
