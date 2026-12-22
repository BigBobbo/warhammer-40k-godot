// Codex prompts (src/codex/<faction>.ts, session Z3b) on the recorded Space
// Wolves vs Adeptus Custodes game g28 (test/codex-scenarios.ts), rendered into a
// happy-dom document through the core prompt panel. Every answer a prompt hands
// to onAction is dispatched on a copy of the state (both seats human) and must
// succeed; the state the engine leaves is checked where the codex writes one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { astartesDoctrines } from '@w40k/engine/codex';
import { CODEX_PROMPTS, codexFormationOptions } from '../src/codex/index.ts';
import { SPLIT_GROUP } from '../src/codex/space-wolves.ts';
import { formationsRequest } from '../src/forms.ts';
import { mountPrompt, offerCostText, pendingRequests } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State, UiModel } from '../src/model.ts';
import { codexScenarios } from './codex-scenarios.ts';
import type { Scenario } from './scenarios.ts';

function scenario(id: string): Scenario {
  const sc = codexScenarios().scenarios.find((s) => s.id === id);
  assert.ok(sc, `scenario ${id}`);
  return sc;
}

function mounted(sc: Scenario, req?: DecisionRequest | null): { el: HTMLElement; req: DecisionRequest; actions: Action[] } {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const actions: Action[] = [];
  const model: UiModel = { ctx: codexScenarios().human, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null };
  const p = mountPrompt(host, model, { onAction: (a) => actions.push(a) }, req);
  const r = p.request();
  assert.ok(r, `${sc.id}: a prompt`);
  return { el: p.el, req: r, actions };
}

function buttons(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll('[data-uk-action]')] as HTMLElement[];
}

/** The engine (both seats human) accepts the action on a copy of the state; the state after it. */
function accepted(sc: Scenario, a: Action): State {
  const st = cloneValue(sc.state) as State;
  const r = dispatch(codexScenarios().human, st, a);
  assert.equal(r.success, true, `${a.type} rejected: ${r.error ?? (r.errors ?? []).join('; ')}`);
  return st;
}

test('codex modules: one file per faction, each consuming only its own action types', () => {
  assert.deepEqual(CODEX_PROMPTS.map((m) => m.faction), ['Adeptus Custodes', 'Space Wolves']);
  const all = CODEX_PROMPTS.flatMap((m) => m.consumes ?? []);
  assert.equal(new Set(all).size, all.length, 'no action type is claimed twice');
});

test('offerCostText: the StratagemDialog cost label (StratagemDialog.gd:549-557)', () => {
  assert.equal(offerCostText({ kind: 'katah', cp_cost: 0 }), "KA'TAH");
  assert.equal(offerCostText({ is_ability: true, cost_text: 'Ability' }), 'Ability');
  assert.equal(offerCostText({ is_ability: true }), 'Ability');
  assert.equal(offerCostText({ rule: true }), 'FREE');
  assert.equal(offerCostText({ cp_cost: 2 }), '2 CP');
  assert.equal(offerCostText({}), '1 CP');
});

test('sw_doctrines: the COMBAT DOCTRINES block offers each doctrine and "No doctrine this turn"; each answer is accepted and recorded', () => {
  const sc = scenario('sw_doctrines');
  const { el, req, actions } = mounted(sc);
  assert.equal(req.dialog, 'SW11eDoctrinesBox');
  assert.equal(req.title, 'COMBAT DOCTRINES');
  assert.equal(req.player, 1);
  assert.deepEqual(req.options.map((o) => o.label), ['ASSAULT DOCTRINE', 'DEVASTATOR DOCTRINE', 'TACTICAL DOCTRINE']);
  assert.equal(req.decline?.label, 'No doctrine this turn');
  assert.match(el.textContent ?? '', /Select one doctrine for your units with Combat Doctrines/);
  assert.equal(pendingRequests(codexScenarios().human, sc.state).filter((r) => r.dialog === 'SW11eDoctrinesBox').length, 1, 'one block, not one dialog per offer');
  const btns = buttons(el);
  assert.equal(btns.length, 4, 'three doctrines + decline');
  for (const b of btns) b.click();
  assert.deepEqual(actions.map((a) => a.type), ['SELECT_COMBAT_DOCTRINE', 'SELECT_COMBAT_DOCTRINE', 'SELECT_COMBAT_DOCTRINE', 'SKIP_COMBAT_DOCTRINE']);
  for (const a of actions) {
    const after = accepted(sc, a);
    if (a.type === 'SELECT_COMBAT_DOCTRINE') assert.equal(astartesDoctrines.armyDoctrine(after, 1), a.doctrine_key, `${a.doctrine_key} is the army's doctrine`);
    // Once decided, the block is gone (SWArmyRules11e.gd:398-404: buttons only while undecided).
    assert.equal(pendingRequests(codexScenarios().human, after).some((r) => r.dialog === 'SW11eDoctrinesBox'), false, `${a.type}: block closed`);
  }
});

test('sw_high_king: the HIGH KING OF FENRIS card asks for the unit in reserves (Main.gd:16420-16446) and sends it as context.secondary_id', () => {
  const sc = scenario('sw_high_king');
  const { el, req, actions } = mounted(sc);
  assert.equal(req.dialog, 'StratagemDialog');
  assert.equal(req.variant, 'stratagem');
  const hk = req.options.filter((o) => o.action.stratagem_id === 'sw11e_ab_high_king_of_fenris');
  const sec = sc.state.phase_state.base._window_pending.offers.find((o: { stratagem_id: string }) => o.stratagem_id === 'sw11e_ab_high_king_of_fenris').targets[0].secondary;
  assert.equal(hk.length, sec.options.length, 'one option per unit in strategic reserves');
  assert.equal(hk[0].group, 'High King of Fenris · Ability');
  assert.equal(hk[0].label, 'Logan Grimnar → Thunderwolf Cavalry Alpha');
  assert.equal(hk[0].detail, sec.prompt);
  assert.deepEqual(hk[0].highlight, ['U_LOGAN_GRIMNAR_A', 'U_THUNDERWOLF_CAVALRY_A']);
  assert.match(el.textContent ?? '', /High King of Fenris · Ability/);
  const btns = buttons(el);
  btns[0].click();
  btns[btns.length - 1].click();
  assert.equal(actions[0].type, 'USE_WINDOW_STRATAGEM');
  assert.deepEqual(actions[0].context, { secondary_id: 'U_THUNDERWOLF_CAVALRY_A' });
  assert.equal(actions[1].type, 'DECLINE_WINDOW_STRATAGEM');
  const after = accepted(sc, actions[0]);
  assert.ok(after.units.U_THUNDERWOLF_CAVALRY_A.flags.sw11e_ab_high_king, 'the reserve unit carries the High King flag');
  accepted(sc, actions[1]);
  // Without the secondary the engine refuses the card (SWAbilities11e.use: needs a valid target unit).
  const bare = { ...actions[0] };
  delete bare.context;
  const r = dispatch(codexScenarios().human, cloneValue(sc.state), { ...bare, context: {} });
  assert.equal(r.success, false, 'a High King card without the reserve unit is refused');
});

test("cus_conservai: the ka'tah card is costed KA'TAH (StratagemDialog.gd:549-551), one option per readied unit, each accepted", () => {
  const sc = scenario('cus_conservai');
  const { el, req, actions } = mounted(sc);
  assert.equal(req.dialog, 'StratagemDialog');
  assert.equal(req.player, 2);
  const offer = sc.state.phase_state.base._window_pending.offers.find((o: { stratagem_id: string }) => o.stratagem_id === 'cus11e_katah_conservai');
  const cards = req.options.filter((o) => o.action.stratagem_id === 'cus11e_katah_conservai');
  assert.equal(cards.length, offer.targets.length);
  assert.ok(cards.every((o) => o.group === "CONSERVAI · KA'TAH"));
  assert.match(el.textContent ?? '', /CONSERVAI · KA'TAH/);
  assert.doesNotMatch(el.textContent ?? '', /CONSERVAI · 0 CP/);
  buttons(el)[0].click();
  const after = accepted(sc, actions[0]);
  assert.equal(after.units[String(actions[0].target_unit_id)].flags?.cus11e_readied ?? false, false, 'the unit is no longer readied');
});

test('sw_formations: the UNIT SPLITS (SPACE WOLVES) rows come first (FormationsDeclarationDialog.gd:102-108) and split the unit', () => {
  const sc = scenario('sw_formations');
  const req = formationsRequest(codexScenarios().human, sc.state, 1);
  assert.ok(req);
  assert.equal(req.options[0].group, SPLIT_GROUP);
  const splits = req.options.filter((o) => o.action.type === 'SW11E_SPLIT_UNIT');
  assert.deepEqual(splits.map((o) => o.label), ['Split — Grey Hunters (10 models) — Old Greymanes']);
  assert.ok(splits.every((o) => o.group === SPLIT_GROUP));
  const { el, actions } = mounted(sc, req);
  assert.match(el.textContent ?? '', /UNIT SPLITS \(SPACE WOLVES\)/);
  buttons(el).find((b) => /Grey Hunters \(10 models\) — Old Greymanes/.test(b.textContent ?? ''))?.click();
  assert.equal(actions[0]?.type, 'SW11E_SPLIT_UNIT', 'the Split button sends the split');
  const after = accepted(sc, actions[0]);
  const sib = String(after.units.U_GREY_HUNTERS_A.split_sibling_id ?? '');
  assert.ok(sib !== '' && after.units.U_GREY_HUNTERS_A.models.length === 5 && after.units[sib].models.length === 5, 'Old Greymanes: 10 -> 5 + 5');
  // After the split, no unit can split again: the section is gone.
  assert.equal(formationsRequest(codexScenarios().human, after, 1)?.options.some((o) => o.group === SPLIT_GROUP), false);
  // Rows no codex claims keep the core's shape and order.
  const core = req.options.filter((o) => o.group !== SPLIT_GROUP);
  assert.deepEqual(codexFormationOptions(sc.state, core), core);
});
