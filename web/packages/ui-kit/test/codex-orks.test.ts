// Ork codex prompts (src/codex/orks.ts) on the g03 scenarios (test/codex-orks-scenarios.ts):
// Godot's texts (CommandController.gd:748-826, ShootingController.gd:4036-4081), the answers
// dispatch through the engine for a human seat, and the block is gone afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, dispatch } from '@w40k/engine/core';
import { CODEX_PROMPTS, codexOfferOptions } from '../src/codex/index.ts';
import { BANNER_TEXT, ORKS_PROMPTS, WAAAGH_TEXT, isOrkCard } from '../src/codex/orks.ts';
import { pendingRequests, windowRequest } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { orkScenarios } from './codex-orks-scenarios.ts';

const { human, scenarios } = orkScenarios();
const scenario = (id: string): State => cloneValue(scenarios.find((s) => s.id === id)!.state) as State;
const request = (st: State, dialog: string): DecisionRequest | undefined => pendingRequests(human, st).find((r) => r.dialog === dialog);

test('the Ork prompts are registered with the codex prompt files', () => {
  assert.ok(CODEX_PROMPTS.includes(ORKS_PROMPTS));
  assert.equal(ORKS_PROMPTS.faction, 'Orks');
});

test('WAAAGH! (g03, P2 Command phase): Godot\'s block — heading, 11e description, CALL DA WAAAGH! with its tooltip', () => {
  const st = scenario('ork_waaagh');
  const r = request(st, 'OrkWaaaghBox');
  assert.ok(r, 'the WAAAGH! block');
  assert.equal(r.player, 2);
  assert.equal(r.title, 'WAAAGH!');
  assert.equal(r.body, WAAAGH_TEXT);
  assert.equal(WAAAGH_TEXT, 'Once per battle. All Ork units with the Waaagh! ability are riled up until the end of the next turn: 5+ invulnerable save, ranged attacks have [ASSAULT], advancing does not prevent charging.');
  assert.deepEqual(r.options.map((o) => o.label), ['CALL DA WAAAGH!']);
  assert.equal(r.options[0].detail, 'Declare a Waaagh! — all Ork units gain riled up: 5+ invuln, ranged [ASSAULT], advance and charge');
  // Godot's block is a Command-panel button (the player who does not press it just ends the phase): here a seat-local
  // "Not now" that only closes the prompt — no engine action (the board's WAAAGH! section keeps the button).
  assert.deepEqual(r.decline, { id: 'not_now', label: 'Not now', tone: 'decline', action: { type: '__UI_CANCEL__' } });
  assert.equal(r.panel, true, 'a Godot side-panel section: queued after the modal dialogs');
  assert.equal(r.key, `codex:ork:waaagh:2:${Number(st.meta.battle_round)}`, 'keyed per battle round: the next Command phase asks again');
  // The core no longer drops the offer silently, nor lists it elsewhere.
  assert.equal(pendingRequests(human, st).filter((x) => x.options.some((o) => o.action.type === 'CALL_WAAAGH')).length, 1);
  const res = dispatch(human, st, r.options[0].action);
  assert.equal(res.success, true, res.error);
  assert.equal(request(st, 'OrkWaaaghBox'), undefined, 'the button is gone once the Waaagh! is active (once per battle)');
});

test('Throat Slittas (g03, P2 selects a unit with enemies within 9"): Godot\'s confirmation, Use / Shoot Normally both accepted', () => {
  const st = scenario('ork_throat_slittas');
  const r = request(st, 'OrkThroatSlittasDialog');
  assert.ok(r, 'the Throat Slittas confirmation');
  assert.equal(r.title, 'Throat Slittas');
  assert.equal(r.variant, 'confirm');
  assert.equal(r.player, 2);
  assert.match(r.body ?? '', /^.+ can use Throat Slittas!\n\nRoll \d+ dice \(1 per model in range\), 5\+ = mortal wound\.\nUnit cannot shoot this phase if used\.\n\n( {2}.+: \d+ models? in range\n)+\nUse Throat Slittas\?$/);
  assert.equal(r.options[0].label, 'Use Throat Slittas');
  assert.equal(r.decline?.label, 'Shoot Normally');
  const uid = String(r.options[0].action.actor_unit_id);
  assert.ok((r.body ?? '').startsWith(`${String(st.units[uid].meta.display_name ?? st.units[uid].meta.name)} can use Throat Slittas!`));
  const used = cloneValue(st) as State;
  const u = dispatch(human, used, r.options[0].action);
  assert.equal(u.success, true, u.error);
  assert.equal(request(used, 'OrkThroatSlittasDialog'), undefined);
  const declined = cloneValue(st) as State;
  const d = dispatch(human, declined, r.decline!.action);
  assert.equal(d.success, true, d.error);
  assert.equal(request(declined, 'OrkThroatSlittasDialog'), undefined);
});

test('PLANT DA WAAAGH! BANNER (g03 Command phase, banner-bearer edit): one "Plant Banner: <unit>" per eligible unit', () => {
  const st = scenario('ork_banner');
  const r = request(st, 'OrkPlantBannerBox');
  assert.ok(r, 'the banner block');
  assert.equal(r.title, 'PLANT DA WAAAGH! BANNER');
  assert.equal(r.body, BANNER_TEXT);
  assert.equal(BANNER_TEXT, 'Once per battle per unit. Grants Waaagh! effects, 4+ invuln, OC 5.');
  assert.equal(r.options.length, 1);
  const uid = String(r.options[0].action.unit_id);
  assert.equal(r.options[0].label, `Plant Banner: ${String(st.units[uid].meta.name)}`);
  assert.equal(r.options[0].detail, `Plant the Waaagh! Banner with ${String(st.units[uid].meta.name)}`);
  const res = dispatch(human, st, r.options[0].action);
  assert.equal(res.success, true, res.error);
  assert.equal(request(st, 'OrkPlantBannerBox'), undefined, 'once per battle per unit');
});

test('Ork cards: faction_ork_* / ork11e_* ids; DAKKASTORM (no secondary pick) stays the core card', () => {
  assert.ok(isOrkCard('faction_ork_kult_of_speed_dakkastorm') && isOrkCard('ork11e_rule_roar_of_mork') && !isOrkCard('sw11e_ab_high_king_of_fenris') && !isOrkCard('cus11e_katah_rendax'));
  const st = scenario('ork_dakkastorm');
  const w = windowRequest(st);
  assert.ok(w);
  const card = w.options.find((o) => o.action.stratagem_id === 'faction_ork_kult_of_speed_dakkastorm');
  assert.ok(card, 'the DAKKASTORM card');
  assert.equal(card.group, 'DAKKASTORM · 1 CP');
  const offer = ((st.phase_state?.base?._window_pending ?? {}) as { offers?: Array<Record<string, unknown>> }).offers?.find((o) => o.stratagem_id === 'faction_ork_kult_of_speed_dakkastorm');
  assert.ok(offer, 'the pending window offer');
  const target = ((offer.targets ?? []) as Array<Record<string, unknown>>)[0] ?? {};
  assert.equal(codexOfferOptions({ state: st, player: 2, windowId: 'unit_selected_to_shoot', offer, target, group: card.group ?? '', base: card.label, make: () => card }), null, 'no secondary pick: the core renders the card');
  const res = dispatch(human, st, card.action);
  assert.equal(res.success, true, res.error);
});

test('Prompt order (AI2 tutorial gap 12): the WAAAGH! block is a Command-panel button in Godot, so the phase\'s mission dialogs come first (g03 P2 Command: Punishment\'s Condemn before WAAAGH!)', () => {
  const st = scenario('ork_waaagh');
  const dialogs = pendingRequests(human, st).map((r) => r.dialog);
  assert.ok(dialogs.includes('CondemnChoiceDialog') && dialogs.includes('OrkWaaaghBox'), JSON.stringify(dialogs));
  assert.ok(dialogs.indexOf('CondemnChoiceDialog') < dialogs.indexOf('OrkWaaaghBox'), `the mission dialog first: ${JSON.stringify(dialogs)}`);
  assert.equal(dialogs[0], 'CondemnChoiceDialog', 'the HUD raises the Condemn choice, not the WAAAGH! button');
  // the WAAAGH! button is still offered once the dialog is answered
  assert.ok(request(st, 'OrkWaaaghBox'));
});

test('tutorial gap #12 (T7): a modal mission dialog (Burden of Trust GuardDialog) comes before the WAAAGH! panel prompt, which can be put off', () => {
  const st = scenario('ork_waaagh');
  const p = String(st.meta.active_player);
  // P2 holds Burden of Trust with its guards prompt pending (CommandController._show_guard_dialog, a modal popup)
  const sm = (st.secondary_missions ??= {}) as State;
  const ps = ((sm.player_state ??= {}) as State);
  const mine = (ps[p] ??= {}) as State;
  mine.active = [...((mine.active ?? []) as State[]), { id: 'burden_of_trust', name: 'Burden of Trust', mission_data: { guards_prompt_pending: true, guards: {} } }];
  const order = pendingRequests(human, st).filter((r) => r.player === Number(p)).map((r) => r.dialog);
  assert.ok(order.includes('GuardDialog'), `the guards dialog is pending (${order.join(', ')})`);
  assert.ok(order.indexOf('GuardDialog') < order.indexOf('OrkWaaaghBox'), `GuardDialog before OrkWaaaghBox: ${order.join(', ')}`);
  // "Not now" sends nothing to the engine; CALL_WAAAGH is still offered for the board's WAAAGH! section
  const r = request(st, 'OrkWaaaghBox')!;
  assert.equal(r.decline?.action.type, '__UI_CANCEL__');
  assert.ok(ORKS_PROMPTS.consumes?.includes('CALL_WAAAGH'));
});
