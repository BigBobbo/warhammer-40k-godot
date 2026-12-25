// The Stratagem panel's Use as Godot routes it (Main._on_stratagem_panel_use_requested, Main.gd:15968-16300), on
// the Orks / Custodes scenarios that stop at /root/Main/HUD_Bottom/HBoxContainer/StratagemPanelButton (Y2's cuts
// doc): each run through the engine scenario harness to that click, then the HUD's Stratagems pane -> Use ->
// StratagemTargetDialog (Pick_<uid> as the scenario expects) [-> ReviveSetupDialog Confirm] -> the use, which the
// engine accepts, with the same result as Godot's direct StratagemManager.use_stratagem.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { ScenarioRun, SCENARIO_FIXTURES_DIR } from '@w40k/engine/testing/scenarios';
import { Tx, cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { useStratagem } from '@w40k/engine/stratagems';
import { getPendingStratagemWindowDecider } from '@w40k/engine/engine/windows';
import { shootingPendingWindowDecider } from '@w40k/engine/phases/shooting';
import { Phase } from '@w40k/engine/state';
import { mountHud } from '../src/hud.ts';
import { stratagemPanelNext, stratagemPanelRoute } from '../src/stratagem-panel.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

type Step = { act: string; node?: string; _i?: number };
const converted = JSON.parse(readFileSync(`${SCENARIO_FIXTURES_DIR}converted.json`, 'utf8')) as Array<{ id: string; options: object; steps: Step[] }>;
const raw = (id: string): Step[] => JSON.parse(readFileSync(new URL(`../../../../40k/tests/scenarios/sp/${id}.json`, import.meta.url), 'utf8')).steps as Step[];

/**
 * The scenario's state at the panel's Use click. The converted steps now carry the S panel itself (s_panel_toggle /
 * s_panel_use / pick_window_secondary, the engine harness's S panel classes), so the prefix stops at the first
 * s_panel_use: from there this test drives the HUD's own Stratagems pane instead.
 */
function atPanel(id: string, stopAt: (act: string) => boolean = () => false): { ctx: EngineContext; state: State } {
  const c = converted.find((x) => x.id === id)!;
  const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as never, null);
  // The harness now maps the panel (s_panel_* acts, played with the run-all hook): stop where the panel click is.
  for (const s of c.steps) {
    if (s.act.startsWith('s_panel_') || stopAt(s.act)) break;
    assert.equal(run.step(s as never).status, 'pass', `${id} step ${String(s._i)}`);
  }
  return { ctx: run.ctx, state: run.state as State };
}

const tail = (node: string | undefined, sep: string): string => String(node ?? '').split(sep).pop() ?? '';

const CASES: Array<{ id: string; title: string; body: string; revive?: string }> = [
  { id: 'cus11e_gilded_champion', title: 'GILDED CHAMPION', body: 'Select your unit' },
  { id: 'cus11e_honoured_interred', title: 'HONOURED INTERRED', body: 'Select your unit' },
  { id: 'cus11e_unleash_the_lions', title: 'UNLEASH THE LIONS', body: 'Select your unit' },
  { id: 'ork11e_dread_power', title: 'DREAD POWER', body: 'Select your unit' },
  { id: 'ork11e_delicious_eating_squigs', title: 'DELICIOUS EATING SQUIGS', body: 'Select your unit: every ORKS INFANTRY unit within 3" of it heals 3 wounds', revive: 'Kommandos: 2 model(s) revived' },
];

for (const c of CASES) {
  test(`S panel ${c.id}: Use -> "${c.title}" picker (the scenario's Pick_ units) -> ${c.revive ? 'ReviveSetupDialog Confirm -> ' : ''}the use, accepted and equal to Godot's direct use_stratagem`, () => {
    const { ctx, state } = atPanel(c.id);
    const steps = raw(c.id);
    const sid = tail(steps.find((s) => s.act === 'click_node' && /StratagemPanel\/.*\/Use_/.test(String(s.node)))?.node, '/Use_');
    const pick = tail(steps.find((s) => s.act === 'click_node' && /StratagemTargetDialog\/Content\/Pick_/.test(String(s.node)))?.node, '/Pick_');
    const shown = steps.filter((s) => s.act === 'expect_node_visible' && /StratagemTargetDialog\/Content\/Pick_/.test(String(s.node))).map((s) => tail(s.node, '/Pick_'));
    const player = Number(state.meta.active_player);
    const cp = Number(state.players[String(player)].cp);
    const w = new Window({ width: 1440, height: 900 });
    const host = w.document.createElement('div');
    w.document.body.appendChild(host);
    const sent: Action[] = [];
    const hud = mountHud(host as unknown as HTMLElement, { ctx, state, viewer: player, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) });
    // The Stratagems pane: the row's Use is on (StratagemPanel's Use_<sid> disabled = false).
    const use = hud.panels.stratagems.el.querySelector(`[data-uk-strat="${sid}"] [data-uk-action]`) as unknown as HTMLElement;
    assert.ok(use && !use.hasAttribute('disabled'), `${sid}: Use is on`);
    use.click();
    assert.equal(sent.length, 0, 'nothing sent before the pick');
    const req = hud.panels.prompt.request()!;
    assert.deepEqual([req.dialog, req.title, req.body, req.decline?.label], ['StratagemTargetDialog', c.title, c.body, 'Cancel']);
    const picks = req.options.map((o) => o.id.replace(/^pick:/, ''));
    for (const u of shown) assert.ok(picks.includes(u), `${u} offered`);
    if (c.id === 'ork11e_dread_power') assert.ok(!picks.includes('U_BATTLEWAGON_A'), 'only ORKS WALKER units');
    const btn = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((b) => b.textContent?.startsWith(String(state.units[pick].meta.display_name ?? state.units[pick].meta.name))) as unknown as HTMLElement;
    assert.ok(btn, `the ${pick} button`);
    btn.click();
    if (c.revive) {
      assert.equal(sent.length, 0, 'nothing spent before the player confirms');
      const rv = hud.panels.prompt.request()!;
      assert.deepEqual([rv.dialog, rv.title, rv.options[0].label, rv.decline?.label], ['ReviveSetupDialog', 'DELICIOUS EATING SQUIGS — set up revived models', 'Confirm — use DELICIOUS EATING SQUIGS', 'Cancel']);
      assert.ok(rv.body!.split('\n').includes(c.revive), rv.body);
      (hud.panels.prompt.el.querySelector('.uk-prompt [data-uk-action]') as unknown as HTMLElement).click();
    }
    assert.equal(sent.length, 1);
    const a = sent[0];
    assert.deepEqual([a.type, a.player, a.stratagem_id, a.target_unit_id], ['USE_STRATAGEM', player, sid, pick]);
    // The panel's prompts close; the HUD shows whatever the state itself asks next (e.g. the drawn-missions review).
    assert.ok(!['StratagemTargetDialog', 'StratagemChoiceDialog', 'ReviveSetupDialog'].includes(String(hud.panels.prompt.request()?.dialog)), 'the panel prompt closes');
    hud.destroy();
    // The web path (dispatch) and Godot's (StratagemManager.use_stratagem directly) agree.
    const viaDispatch = cloneValue(state) as State;
    const r = dispatch(ctx, viaDispatch, a);
    assert.equal(r.success, true, `${String(a.type)}: ${r.error}`);
    const direct = cloneValue(state) as State;
    assert.equal(useStratagem(ctx, direct, new Tx(direct), player, sid, pick, {}).success, true);
    assert.equal(Number(viaDispatch.players[String(player)].cp), cp - 1, '1 CP');
    assert.equal(Number(direct.players[String(player)].cp), cp - 1);
    assert.deepEqual(viaDispatch.units[pick].flags, direct.units[pick].flags);
  });
}

test('S panel while a stratagem follow-up move owns the phase (no window open): refused, as Main asks the phase\'s decider (F14, Main.gd:15978; Z5: GRAB IT in Shooting)', () => {
  const { ctx } = scenarios();
  const sc = scenarios().scenarios.find((x) => Number(x.state.meta?.phase) === Phase.SHOOTING && getPendingStratagemWindowDecider(x.state) === 0)!;
  assert.ok(sc, 'a Shooting state with no window');
  const s = JSON.parse(JSON.stringify(sc.state)) as State;
  const P = Number(s.meta.active_player);
  const other = P === 1 ? 2 : 1;
  assert.notEqual(stratagemPanelRoute(ctx, s, P, 'command_re_roll_11e').kind, 'refused', 'nothing pending: not refused');
  // A reactive move in progress for the other player (ShootingPhase._ork11e_followup, e.g. GRAB IT): the phase's decider.
  (s.phase_state.shooting as State)._ork11e_followup = { player: other, unit_id: Object.keys(s.units).find((u) => Number(s.units[u].owner) === other) };
  assert.equal(getPendingStratagemWindowDecider(s), 0, 'no window: the base decider sees nothing');
  assert.equal(shootingPendingWindowDecider(ctx, s), other);
  assert.deepEqual(stratagemPanelRoute(ctx, s, P, 'command_re_roll_11e'), { kind: 'refused', text: `Finish the open stratagem decision first (Player ${other})` });
});

test('S panel while a stratagem window is open: refused with Godot\'s toast, nothing sent (Main: "Finish the open stratagem decision first (Player N)")', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'movement_window')!;
  const { ctx } = scenarios();
  const s = sc.state;
  const decider = getPendingStratagemWindowDecider(s);
  assert.ok(decider > 0, 'a window is pending');
  const route = stratagemPanelRoute(ctx, s, Number(s.meta.active_player), 'command_re_roll_11e');
  assert.deepEqual(route, { kind: 'refused', text: `Finish the open stratagem decision first (Player ${decider})` });
  // In the HUD: the toast, no prompt, nothing sent.
  const w = new Window({ width: 1440, height: 900 });
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const sent: Action[] = [];
  const notes: string[] = [];
  const viewer = Number(s.meta.active_player);
  const hud = mountHud(host as unknown as HTMLElement, { ctx, state: s, viewer, log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a), onNotice: (t) => notes.push(t) });
  // In this real state every row is off (can_use_stratagem refuses while the window waits), so no click reaches Main's
  // gate here. To exercise the HUD's toast wiring the test switches one Use button on in the DOM (a manual set-up: the
  // route itself is the real one asserted above).
  const row = hud.panels.stratagems.el.querySelector('[data-uk-strat="command_re_roll_11e"] [data-uk-action]') as unknown as HTMLElement;
  assert.ok(row, 'COMMAND RE-ROLL row');
  row.removeAttribute('disabled');
  row.click();
  assert.deepEqual(sent, []);
  assert.deepEqual(notes, [route.text]);
  const toast = hud.el.querySelector('.uk-hud-toast') as unknown as HTMLElement;
  assert.equal(toast.textContent, route.text);
  assert.equal(toast.hidden, false);
  hud.destroy();
});

test('step options carry the next prompt, not an action to send', () => {
  const { ctx, state } = atPanel('ork11e_dread_power');
  const route = stratagemPanelRoute(ctx, state, 1, 'faction_ork_dread_mob_dread_power');
  assert.equal(route.kind, 'prompt');
  const o = (route as { request: { options: Array<{ action: Action }> } }).request.options[0];
  assert.equal(o.action.type, '__UI_STRATAGEM_NEXT__');
  assert.equal(stratagemPanelNext(o.action)?.kind, 'use');
  assert.equal(stratagemPanelNext({ type: 'USE_STRATAGEM' }), null);
});

test('S panel: nothing to pick is not a toast (Main only print()s "no eligible friendly unit / enemy target"); only the pending-window refusal is', () => {
  // ork11e_delicious_eating_squigs_after_move before its first group drag (drag_board_controller needs the board's
  // group-drag clamp, which run-all injects and ui-kit cannot import): no Rukkatrukk Squigbuggies has an ORKS
  // INFANTRY unit within 3", so the route has nothing to pick.
  const { ctx, state } = atPanel('ork11e_delicious_eating_squigs_after_move', (act) => act === 'drag_board_controller');
  const sid = 'faction_ork_kult_of_speed_delicious_eating_squigs';
  const route = stratagemPanelRoute(ctx, state, Number(state.meta.active_player), sid);
  assert.deepEqual(route, { kind: 'none', text: 'DELICIOUS EATING SQUIGS — no eligible friendly unit' });
  const w = new Window({ width: 1440, height: 900 });
  const host = w.document.createElement('div');
  w.document.body.appendChild(host);
  const sent: Action[] = [];
  const notes: string[] = [];
  const hud = mountHud(host as unknown as HTMLElement, { ctx, state, viewer: Number(state.meta.active_player), log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a), onNotice: (t) => notes.push(t) });
  // The row is off here (can_use_stratagem refuses); the test switches it on in the DOM to reach the route (manual set-up).
  const use = hud.panels.stratagems.el.querySelector(`[data-uk-strat="${sid}"] [data-uk-action]`) as unknown as HTMLElement;
  assert.ok(use, 'the DELICIOUS EATING SQUIGS row');
  use.removeAttribute('disabled');
  use.click();
  assert.deepEqual([sent, notes], [[], []], 'no action, no toast');
  assert.equal((hud.el.querySelector('.uk-hud-toast') as unknown as HTMLElement).hidden, true);
  assert.notEqual(hud.panels.prompt.request()?.dialog, 'StratagemTargetDialog');
  hud.destroy();
});
