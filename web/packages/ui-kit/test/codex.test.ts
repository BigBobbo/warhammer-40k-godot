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
import { Phase } from '@w40k/engine/state';
import { CODEX_PROMPTS, codexFormationOptions, codexOfferOptions, custodesStepRoute } from '../src/codex/index.ts';
import { SPLIT_GROUP } from '../src/codex/space-wolves.ts';
import { isCustodesCard } from '../src/codex/custodes.ts';
import { formationsRequest } from '../src/forms.ts';
import { mountPrompt, offerCostText, pendingRequests, windowRequest } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { Dict, State, UiModel } from '../src/model.ts';
import { G28, G11, bastionScenario, codexScenarios, fightStatesKatahAssist, humanContext, phaseEndScenario, recordedStates, sweepingAdvanceScenario, withDetachments } from './codex-scenarios.ts';
import { stateHash } from '@w40k/engine/replay';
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
  assert.deepEqual(CODEX_PROMPTS.map((m) => m.faction), ['Adeptus Custodes', 'Space Wolves', 'Space Marines', 'Orks']);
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

// ── Custodes step routing (Main.gd:3097-3112, FightController.gd:2984-2992) ──
// Recorded states before a Custodes PILE_IN / CONSOLIDATE (g28) and PLACE_REINFORCEMENT
// (g11, Custodes mirror), with the REAL CustodesCodex11e.player_has_window_stratagem (Z4).
// The recorded armies (Lions of the Emperor) have no unit_selected_to_* stratagem, so the
// positive cases make a labelled ARMY-LIST EDIT (withDetachments): Dread Host (LIGHTNING
// WRATH, pile-in; GOLDEN LIGHT OF THE MOIRAIDES, ingress) / Honoured Companions (EMPEROR'S
// DOMAIN, consolidation). Pile-in / consolidation dispatch on the ENGINE's FIGHT state (the
// fight sequencer is phase-local), from the FIGHT segment replay with the ka'tah assist.
// The SMCodex11e case keeps a labelled STUB (no Space Marines army in these games).

function before(path: string, pred: (a: Dict, st: State) => boolean): { st: State; action: Dict } {
  const { source, states } = recordedStates(path);
  for (let i = 1; i < source.steps.length; i++) {
    const a = source.steps[i].action as Dict | undefined;
    if (source.steps[i].kind === 'action' && a && pred(a, states[i - 1])) return { st: cloneValue(states[i - 1]) as State, action: a };
  }
  throw new Error(`${path}: no such recorded action`);
}
const custodesUnit = (st: State, uid: unknown): boolean => /CUSTOD/.test(JSON.stringify(st.units?.[String(uid)]?.meta?.keywords ?? []));

function stubbed(source: Parameters<typeof humanContext>[0], script: string, windows: readonly string[]): ReturnType<typeof humanContext> {
  const ctx = humanContext(source);
  // STUB (not Godot data): `script`'s player_has_window_stratagem says yes for `windows`.
  ctx.codex.register('player_has_window_stratagem', (_e, _p, w) => windows.includes(String(w)), `${script}.player_has_window_stratagem`);
  return ctx;
}

test('custodesStepRoute: no unit_selected_to_* stratagem in the recorded army -> no routing (the move starts at once)', () => {
  const { source } = recordedStates(G28);
  const ctx = humanContext(source);
  const pile = before(G28, (a, st) => a.type === 'PILE_IN' && custodesUnit(st, a.unit_id ?? a.actor_unit_id));
  const cons = before(G28, (a, st) => a.type === 'CONSOLIDATE' && custodesUnit(st, a.unit_id ?? a.actor_unit_id));
  assert.equal(custodesStepRoute(ctx, pile.st, 'pile_in', String(pile.action.unit_id ?? pile.action.actor_unit_id)), null);
  assert.equal(custodesStepRoute(ctx, cons.st, 'consolidate', String(cons.action.unit_id ?? cons.action.actor_unit_id)), null);
});

test("custodesStepRoute: pile-in / consolidation route CUS11E_SELECT_* with the real CustodesCodex11e hook (Dread Host / Honoured Companions: army-list edit); pile-in opens LIGHTNING WRATH, consolidation (no eligible unit) answers ready", () => {
  const { source } = recordedStates(G28);
  const human = humanContext(source);
  const { states: fight } = fightStatesKatahAssist(source);
  const found: Dict = {};
  for (const [k, base] of [...fight].sort((x, y) => x[0] - y[0])) {
    const a = source.steps[k + 1]?.action as Dict | undefined;
    if (source.steps[k + 1]?.kind !== 'action' || a === undefined || !(a.type === 'PILE_IN' || a.type === 'CONSOLIDATE')) continue;
    const step = a.type === 'PILE_IN' ? 'pile_in' : 'consolidate';
    if (found[step] !== undefined || !custodesUnit(base, a.unit_id ?? a.actor_unit_id)) continue;
    const uid = String(a.unit_id ?? a.actor_unit_id);
    const owner = Number(base.units[uid].owner);
    const recorded = cloneValue(base) as State;
    assert.equal(custodesStepRoute(human, recorded, step, uid), null, `${step}: the recorded army has no card`);
    const st = withDetachments(human, cloneValue(base) as State, owner, [step === 'pile_in' ? 'Dread Host' : 'Honoured Companions']);
    const route = custodesStepRoute(human, st, step, uid);
    assert.deepEqual(route, { type: step === 'pile_in' ? 'CUS11E_SELECT_PILE_IN_UNIT' : 'CUS11E_SELECT_CONSOLIDATION_UNIT', unit_id: uid, player: owner });
    if (Number(st.players[String(owner)].cp) < 1) continue;
    const r = dispatch(human, st, route!);
    assert.equal(r.success, true, `${step}: ${r.error ?? ''}`);
    const w = windowRequest(st);
    if (step === 'pile_in') {
      assert.ok(w !== null && /Unit Selected To Pile In/.test(w.title) && w.options.some((o) => String(o.action.stratagem_id ?? '').includes('lightning_wrath')), `pile_in: the window offers LIGHTNING WRATH (${w?.title ?? 'no window'})`);
    } else {
      // EMPEROR'S DOMAIN needs a TRUSTED SENTINEL unit with an objective within 3": not this one, so (as in
      // Godot, which routes without checking eligibility) no window opens and the unit is ready to consolidate.
      assert.equal(w, null, 'consolidate: no card for this unit, no window');
      assert.deepEqual((r.result as Dict | undefined)?.cus11e_step_unit_ready, { kind: 'consolidate', unit_id: uid, max_inches: 3 });
    }
    found[step] = k;
  }
  assert.deepEqual(Object.keys(found).sort(), ['consolidate', 'pile_in'], 'both steps found on engine FIGHT states');
  // SMCodex11e also opens them (FightController.gd:2986-2988: TACTICAL FOCUS) — STUB, no SM army here.
  const pile = before(G28, (a, st) => a.type === 'PILE_IN' && custodesUnit(st, a.unit_id ?? a.actor_unit_id));
  const uid = String(pile.action.unit_id ?? pile.action.actor_unit_id);
  const sm = stubbed(source, 'SMCodex11e', ['unit_selected_to_consolidate']);
  assert.equal(custodesStepRoute(sm, pile.st, 'pile_in', uid), null);
  assert.equal(custodesStepRoute(sm, pile.st, 'consolidate', uid)?.type, 'CUS11E_SELECT_CONSOLIDATION_UNIT');
});

test('custodesStepRoute: ingress routes once per unit (MovementPhase._cus11e_ingress_asked) with the real CustodesCodex11e hook (Dread Host: army-list edit); the GOLDEN LIGHT window opens', () => {
  const { source } = recordedStates(G11);
  const ing = before(G11, (a, st) => a.type === 'PLACE_REINFORCEMENT' && custodesUnit(st, a.unit_id));
  const uid = String(ing.action.unit_id);
  const owner = Number(ing.st.units[uid].owner);
  const human = humanContext(source);
  assert.equal(custodesStepRoute(human, ing.st, 'ingress', uid), null, 'recorded army: no ingress stratagem');
  assert.equal(custodesStepRoute(stubbed(source, 'SMCodex11e', ['unit_selected_to_ingress']), ing.st, 'ingress', uid), null, 'Main.gd:3104 asks CustodesCodex11e only (SM stub)');
  const st = withDetachments(human, cloneValue(ing.st) as State, owner, ['Dread Host']);
  const a = custodesStepRoute(human, st, 'ingress', uid);
  assert.deepEqual(a, { type: 'CUS11E_SELECT_INGRESS_UNIT', unit_id: uid, player: owner });
  st.players[String(owner)].cp = Math.max(2, Number(st.players[String(owner)].cp)); // the recorded player had 0 CP: GOLDEN LIGHT costs 2 CP
  const r = dispatch(human, st, a!);
  assert.equal(r.success, true, `${r.error ?? ''}`);
  const w = windowRequest(st);
  assert.ok(w !== null && /Unit Selected To Ingress/.test(w.title) && w.options.some((o) => String(o.action.stratagem_id ?? '').includes('golden_light_of_the_moiraides')), `GOLDEN LIGHT window (${w?.title})`);
  assert.equal(custodesStepRoute(human, st, 'ingress', uid), null, 'asked once per unit');
});

test("cus_unleash (g28 recorded state before P2's USE_UNLEASH_THE_LIONS, human seat): the UNLEASH THE LIONS prompt; the recorded use splits the unit for 1 CP", () => {
  const sc = scenario('cus_unleash');
  const { el, req, actions } = mounted(sc);
  assert.equal(req.dialog, 'UnleashTheLions');
  assert.equal(req.player, 2);
  assert.equal(req.title, 'UNLEASH THE LIONS');
  assert.deepEqual(req.options.map((o) => o.label), ['Unleash the Lions: split Allarus Custodians into 3 single-model units (1 CP)']);
  assert.match(el.textContent ?? '', /UNLEASH THE LIONS/);
  buttons(el)[0].click();
  assert.equal(actions[0]?.type, 'USE_UNLEASH_THE_LIONS');
  const cp = Number(sc.state.players['2'].cp);
  const before0 = Object.keys(sc.state.units).length;
  const after = accepted(sc, actions[0]);
  assert.equal(Number(after.players['2'].cp), cp - 1, '1 CP');
  assert.equal(Object.keys(after.units).length, before0 + 2, 'Allarus Custodians: 3 single-model units');
  assert.ok(!pendingRequests(codexScenarios().human, after).some((r) => r.dialog === 'UnleashTheLions' && r.options.some((o) => o.action.unit_id === 'U_ALLARUS_CUSTODIANS_A')), 'no second offer for that unit');
});

for (const [id, card, window, title] of [
  ['cus_calistus', 'CALISTUS', 'unit_selected_to_move', /Unit Selected To Move/],
  ['cus_salvus', 'SALVUS', 'unit_selected_to_shoot', /Unit Selected To Shoot/],
  ['cus_rendax', 'RENDAX', 'unit_selected_to_fight', /Unit Selected To Fight/],
] as const) {
  test(`${id}: the ${card} ka'tah card in ${window} is costed KA'TAH; use and decline are accepted`, () => {
    const sc = scenario(id);
    const { el, req, actions } = mounted(sc);
    assert.equal(req.dialog, 'StratagemDialog');
    assert.match(req.title, title);
    assert.equal(sc.state.phase_state.base._window_pending.window_id, window);
    const cards = req.options.filter((o) => String(o.action.stratagem_id) === `cus11e_katah_${card.toLowerCase()}`);
    assert.ok(cards.length >= 1 && cards.every((o) => o.group === `${card} · KA'TAH`));
    assert.match(el.textContent ?? '', new RegExp(`${card} · KA'TAH`));
    const btns = buttons(el);
    btns[req.options.indexOf(cards[0])].click();
    btns[btns.length - 1].click();
    assert.deepEqual(actions.map((a) => a.type), ['USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM']);
    const after = accepted(sc, actions[0]);
    assert.equal(after.units[String(actions[0].target_unit_id)].flags?.cus11e_katah_last, card.toLowerCase(), 'the stance is recorded on the unit');
    accepted(sc, actions[1]);
  });
}

test("sw_hi_countercharge: Heroic Intervention costs 0 CP for a CHARACTER unit (Countercharge), the cost line says so (HeroicInterventionDialog.gd:157-190); the free use is accepted and recorded", () => {
  const sc = scenario('sw_hi_countercharge');
  const { el, req, actions } = mounted(sc);
  assert.equal(req.dialog, 'HeroicInterventionDialog');
  assert.match(req.body ?? '', /^Cost: 1 CP \(You have \d+ CP\) — less for some units: see each button$/);
  const free = req.options.filter((o) => / \(0 CP\)$/.test(o.label));
  const paid = req.options.filter((o) => / \(1 CP\)$/.test(o.label));
  assert.ok(free.length >= 1 && paid.length >= 1, 'discounted and full-cost rows');
  assert.ok(free.every((o) => o.detail === "Countercharge / Grimnar's Mark: this use costs 0 CP"));
  for (const o of free) assert.ok(/CHARACTER/.test(JSON.stringify((Object.values(sc.state.units) as Dict[]).filter((u) => u.id === o.action.unit_id || u.attachment_data?.attached_to === o.action.unit_id || (sc.state.units[String(o.action.unit_id)]?.attachment_data?.attached_characters ?? []).includes(u.id)).map((u) => u.meta?.keywords))), `${o.group}: a CHARACTER in the unit`);
  assert.match(el.textContent ?? '', /less for some units/);
  buttons(el)[req.options.indexOf(free[0])].click();
  const cpBefore = Number(sc.state.players['1'].cp);
  const after = accepted(sc, actions[0]);
  assert.equal(Number(after.players['1'].cp), cpBefore, 'no CP spent');
  assert.ok((Object.values(after.units) as Dict[]).some((u) => u.flags?.sw11e_countercharge_round === Number(sc.state.meta.battle_round)), 'Countercharge used this battle round');
});

test("cus_sweeping_advance (g68, engine FIGHT state at Godot's hash point): SweepingAdvanceDialog.gd's prompt; Confirm Move with the dragged positions and Decline are accepted", () => {
  const { source, human, scenario: sc, assisted } = sweepingAdvanceScenario();
  assert.equal(stateHash(sc.state as never), source.steps[sc.step].hashAfter, 'the engine state equals Godot\'s at the offer point');
  assert.equal(String(source.steps[sc.step].action?.type), 'CONSOLIDATE', 'after the Jetbike consolidated (action 521)');
  // Since epic-bell cp3 the engine's ka'tah offers match Godot's here, so the assist may apply nothing;
  // when it does apply something, it is only recorded ka'tah decisions (the hash check above holds either way).
  assert.ok(assisted.every((m) => /cus11e_katah_/.test(m)), 'the ASSIST only applied recorded ka\'tah decisions');
  const reqs = pendingRequests(human, sc.state);
  assert.deepEqual(reqs.map((r) => r.dialog), ['SweepingAdvanceDialog'], 'one prompt, not the core table\'s generic one');
  const req = reqs[0];
  assert.equal(req.player, 1);
  assert.equal(req.title, 'Sweeping Advance: Shield-Captain on Dawneagle Jetbike');
  assert.equal(req.body, 'SWEEPING ADVANCE · [ ONCE PER BATTLE ] · Shield-Captain on Dawneagle Jetbike is not within Engagement Range of any enemy. This unit may make a Normal Move (up to 12"). · Drag models on the battlefield to move them · Normal Move: Move up to 12" — cannot move within Engagement Range of enemies');
  assert.deepEqual(req.options.map((o) => o.label), ['Confirm Move']);
  assert.equal(req.decline?.label, 'Decline');
  // rendered
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const sent: Action[] = [];
  const p = mountPrompt(host, { ctx: human, state: sc.state, viewer: 1, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
  assert.match(p.el.textContent ?? '', /\[ ONCE PER BATTLE \]/);
  assert.deepEqual(buttons(p.el).map((b) => b.textContent?.trim()), ['Confirm Move', 'Decline']);
  buttons(p.el)[0].click();
  assert.equal(sent[0]?.type, 'SWEEPING_ADVANCE');
  // the host merges the dragged positions: Godot's recorded ones (action 522)
  const rec = source.steps.find((s) => s.kind === 'action' && s.action?.type === 'SWEEPING_ADVANCE')!.action as Dict;
  const moved = cloneValue(sc.state) as State;
  const r = dispatch(human, moved, { ...sent[0], movements: rec.movements } as Action);
  assert.equal(r.success, true, r.error);
  const pos = moved.units.U_SHIELD_CAPTAIN_JETBIKE_A.models[0].position;
  assert.deepEqual([pos.x, pos.y], [rec.movements['0'].x, rec.movements['0'].y], 'the Jetbike at Godot\'s recorded position');
  assert.ok(!pendingRequests(human, moved).some((x) => x.dialog === 'SweepingAdvanceDialog'), 'offer closed');
  const declined = cloneValue(sc.state) as State;
  assert.equal(dispatch(human, declined, req.decline!.action).success, true);
  assert.deepEqual(declined.units.U_SHIELD_CAPTAIN_JETBIKE_A.models[0].position, sc.state.units.U_SHIELD_CAPTAIN_JETBIKE_A.models[0].position, 'declined: not moved');
  assert.ok(!pendingRequests(human, declined).some((x) => x.dialog === 'SweepingAdvanceDialog'));
});

test("cus_phase_end (g68): END_SHOOTING for a human seat holds on the Custodes phase_end window — StratagemDialog with SUPERHUMAN FOCUS; using it, then declining the rest, completes into Charge", () => {
  const { human, scenario: sc } = phaseEndScenario();
  assert.equal(sc.state.meta.phase, Phase.SHOOTING, 'the completion is held');
  const req = windowRequest(sc.state)!;
  assert.equal(req.dialog, 'StratagemDialog');
  assert.equal(req.title, 'Phase End — Player 1');
  assert.ok(req.options.length >= 1 && req.options.every((o) => String(o.action.stratagem_id ?? '').includes('superhuman_focus')), 'SUPERHUMAN FOCUS rows');
  assert.equal(req.decline?.label, 'No stratagem');
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const sent: Action[] = [];
  const p = mountPrompt(host, { ctx: human, state: sc.state, viewer: 1, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
  assert.match(p.el.textContent ?? '', /SUPERHUMAN FOCUS/);
  buttons(p.el)[0].click();
  assert.equal(sent[0]?.type, 'USE_WINDOW_STRATAGEM');
  const st = cloneValue(sc.state) as State;
  const cp = Number(st.players['1'].cp);
  const r = dispatch(human, st, sent[0]);
  assert.equal(r.success, true, r.error);
  assert.ok(Number(st.players['1'].cp) < cp, 'CP spent');
  let guard = 0;
  while (windowRequest(st) !== null && guard++ < 4) {
    const w = windowRequest(st)!;
    assert.equal(dispatch(human, st, w.decline!.action).success, true);
  }
  assert.equal(st.meta.phase, Phase.CHARGE, 'the phase completed into Charge');
  // declining at once completes too
  const st2 = cloneValue(sc.state) as State;
  guard = 0;
  while (windowRequest(st2) !== null && guard++ < 4) assert.equal(dispatch(human, st2, windowRequest(st2)!.decline!.action).success, true);
  assert.equal(st2.meta.phase, Phase.CHARGE);
});

test("cus_bastion (g68 + Emperor's Chosen, END_MOVEMENT): IMPENETRABLE BASTION (faction_ac_*) asks for the objective (Main.gd:16420-16446) and sends it as context.secondary_id; the engine secures that objective", () => {
  const { human, scenario: sc } = bastionScenario();
  const offer = (sc.state.phase_state.base._window_pending.offers as Dict[]).find((o) => /^faction_ac_.*impenetrable_bastion$/.test(String(o.stratagem_id)))!;
  assert.ok(offer, 'the IMPENETRABLE BASTION offer');
  const targets = (offer.targets ?? []) as Dict[];
  const picks = targets.flatMap((t) => (((t.secondary as Dict).options ?? []) as Dict[]).map((o) => [String(t.unit_id), String(o.id)]));
  assert.ok(picks.length >= 1 && targets.every((t) => (t.secondary as Dict).kind === 'objective'), 'every target carries its objective pick');
  const req = windowRequest(sc.state)!;
  const rows = req.options.filter((o) => o.action.stratagem_id === offer.stratagem_id);
  assert.deepEqual(rows.map((o) => [String(o.action.target_unit_id), String((o.action.context as Dict | undefined)?.secondary_id)]), picks, 'one row per unit × objective, the objective in context.secondary_id');
  for (const o of rows) {
    const t = targets.find((x) => x.unit_id === o.action.target_unit_id)!;
    assert.equal(o.detail, (t.secondary as Dict).prompt, 'the pick prompt is the row detail');
    assert.match(o.label, / → /, 'the row names the objective');
  }
  const { el, actions } = mounted(sc, req);
  assert.match(el.textContent ?? '', /HOME 1|CENTER/);
  const btn = buttons(el).find((b) => (b.textContent ?? '').includes(rows[0].label));
  assert.ok(btn, 'the first row is a button');
  btn.click();
  assert.deepEqual(actions[0].context, { secondary_id: picks[0][1] });
  const st = cloneValue(sc.state) as State;
  const r = dispatch(human, st, actions[0]);
  assert.equal(r.success, true, r.error);
  assert.equal(st.units[picks[0][0]].flags.cus11e_impenetrable_bastion, picks[0][1], 'the chosen objective is the one secured');
});

test('Custodes cards: cus11e_* / faction_ac_* expand a target\'s secondary pick; other cards and pick-less targets stay the core card', () => {
  assert.ok(isCustodesCard('faction_ac_emperor’s_chosen_impenetrable_bastion') && isCustodesCard('cus11e_katah_rendax') && !isCustodesCard('fire_overwatch_11e') && !isCustodesCard('faction_ork_kult_of_speed_dakkastorm'));
  const { scenario: sc } = bastionScenario();
  const offer = (sc.state.phase_state.base._window_pending.offers as Dict[])[0];
  const target = { unit_id: 'U_X', secondary: { kind: 'objective', prompt: 'pick', options: [{ id: 'obj_a', label: 'A' }, { id: 'obj_b', label: 'B' }] } };
  const made: string[] = [];
  const make = (_v: string, label: string, sec?: Dict) => { made.push(`${label}|${String(sec?.id ?? '')}`); return { id: label, label, action: { type: 'X' } }; };
  const args = { state: sc.state, player: 1, windowId: 'phase_end', offer, target, group: 'g', base: 'Unit', make };
  assert.equal(codexOfferOptions(args)?.length, 2, 'two objectives, two rows');
  assert.deepEqual(made, ['Unit → A|obj_a', 'Unit → B|obj_b']);
  assert.equal(codexOfferOptions({ ...args, target: { unit_id: 'U_X' } }), null, 'no secondary: the core card');
});
