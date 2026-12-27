// @w40k/ui-kit on cf_g01 engine states (test/scenarios.ts), rendered into a
// happy-dom document. Each panel's markup is pinned by an HTML snapshot
// (test/__snapshots__/<scenario>.<panel>.html; UPDATE_SNAPSHOTS=1 rewrites
// them), and the behaviour is checked against the engine: every action a
// prompt / panel hands to onAction is dispatched on a copy of the state and
// must succeed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { getVpSummary } from '@w40k/engine/missions/primary';
import { getActiveMissions } from '@w40k/engine/missions/secondary';
import { heroicInterventionEligibleUnits11e } from '@w40k/engine/stratagems';
import { Phase, phaseName } from '@w40k/engine/state';
import { DIALOGS, DIALOG_HELPERS, NOT_DIALOGS, SCRIPT_DIALOGS, dialogById, dialogForAction } from '../src/dialogs.ts';
import * as forms from '../src/forms.ts';
import * as prompt from '../src/prompt.ts';
import { mountHud } from '../src/hud.ts';
import { unitCardHtml, unitCardView } from '../src/unit-card.ts';
import { stratagemListView } from '../src/stratagems.ts';
import { endPhaseRequest } from '../src/endphase.ts';
import type { Hud } from '../src/hud.ts';
import { mountPrompt, pendingRequests, promptHtml, requestFromResult, windowRequest } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State, UiEvents, UiModel } from '../src/model.ts';
import { redispatch, scenarios } from './scenarios.ts';
import { recordedPoints } from './fixture.ts';
import { phaseBarView } from '../src/phase-bar.ts';
import type { Scenario } from './scenarios.ts';

// Snapshots are keyed by the recording they render (final hash + step count: a re-export of the same
// game, e.g. exporter 2.1.0 recording phase-completing actions, renumbers the log): its own set.
const SNAP_DIR = fileURLToPath(new URL(`./__snapshots__/${scenarios().source.finalHash ?? 'unhashed'}-${scenarios().source.steps.length}/`, import.meta.url));
const DIALOG_DIR = fileURLToPath(new URL('../../../../40k/dialogs/', import.meta.url));

function snapshot(name: string, html: string): void {
  const file = `${SNAP_DIR}${name}.html`;
  const pretty = html.replace(/></g, '>\n<').trim() + '\n';
  if (process.env.UPDATE_SNAPSHOTS === '1' || !existsSync(file)) {
    mkdirSync(SNAP_DIR, { recursive: true });
    writeFileSync(file, pretty);
    return;
  }
  assert.equal(pretty, readFileSync(file, 'utf8'), `snapshot ${name} differs (UPDATE_SNAPSHOTS=1 to accept)`);
}

function documentOf(width = 1440, height = 900): { win: Window; host: HTMLElement } {
  const win = new Window({ width, height });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  return { win, host: host as unknown as HTMLElement };
}

function modelFor(sc: Scenario): UiModel {
  const { ctx } = scenarios();
  return { ctx, state: sc.state, viewer: sc.viewer, log: sc.log, selectedUnitId: sc.selectedUnitId };
}

function mounted(id: string, width = 1440): { sc: Scenario; hud: Hud; actions: Action[]; selected: Array<string | null>; win: Window } {
  const sc = scenarios().scenarios.find((s) => s.id === id)!;
  const { win, host } = documentOf(width);
  const actions: Action[] = [];
  const selected: Array<string | null> = [];
  const events: UiEvents = { onAction: (a) => actions.push(a), onSelectUnit: (u) => selected.push(u) };
  const hud = mountHud(host, modelFor(sc), events);
  return { sc, hud, actions, selected, win };
}

const click = (el: Element | null): void => {
  assert.ok(el, 'element to click');
  (el as unknown as HTMLElement).click();
};

/** The engine accepts the action on a copy of the state. */
function accepted(sc: Scenario, a: Action, human = false): void {
  const { source } = scenarios();
  const ctx = human ? engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } }) : engineContextFor(source);
  const r = dispatch(ctx, cloneValue(sc.state), a);
  assert.equal(r.success, true, `${a.type} rejected: ${r.error ?? (r.errors ?? []).join('; ')}`);
}

// ── dialogs table ────────────────────────────────────────────────────────

test('DIALOGS maps each of the 33 Godot dialogs (40k/dialogs minus the plan tools) to one variant', () => {
  const files = readdirSync(DIALOG_DIR).filter((f) => f.endsWith('.gd')).map((f) => f.slice(0, -3));
  const expected = files.filter((f) => !NOT_DIALOGS.includes(f)).sort();
  assert.equal(expected.length, 33);
  assert.deepEqual(DIALOGS.map((d) => d.id).sort(), expected);
  assert.equal(new Set(DIALOGS.map((d) => d.id)).size, 33);
  for (const d of DIALOGS) {
    assert.ok(['confirm', 'choose', 'multi', 'stratagem', 'assign', 'dice', 'board'].includes(d.variant), d.id);
    for (const t of [...d.use, ...d.decline]) assert.ok(dialogForAction(t) !== null, `${t} (${d.id}) resolves to a dialog`);
  }
});

test('SCRIPT_DIALOGS maps every 40k/scripts/*Dialog.gd (minus the two helpers) to a builder that exists', () => {
  const dir = fileURLToPath(new URL('../../../../40k/scripts/', import.meta.url));
  const files = readdirSync(dir).filter((f) => /Dialog\.gd$/.test(f)).map((f) => f.slice(0, -3)).filter((f) => !DIALOG_HELPERS.includes(f)).sort();
  assert.equal(files.length + DIALOG_HELPERS.length, 12);
  assert.deepEqual(SCRIPT_DIALOGS.map((d) => d.id).sort(), files);
  const exported = { ...forms, ...prompt } as { [k: string]: unknown };
  for (const d of SCRIPT_DIALOGS) if (d.builder !== null) assert.equal(typeof exported[d.builder], 'function', `${d.id}: ${d.builder}`);
});

// ── prompts from engine state ───────────────────────────────────────────

test('command: the battle-shock prompt offers the queued test and INSANE BRAVERY; both are accepted by the engine', () => {
  const { sc, hud, actions } = mounted('command');
  // The drawn-missions review is up first (CommandController.set_phase); Continue (free) dismisses it.
  if (hud.panels.prompt.request()?.dialog === 'SecondaryMissionReviewDialog') {
    click([...hud.panels.prompt.el.querySelectorAll('.uk-prompt-foot [data-uk-action]')].find((b) => b.textContent === 'Continue') ?? null);
    assert.equal(actions.length, 0, 'Continue sends nothing to the engine');
  }
  const req = hud.panels.prompt.request();
  assert.equal(req?.dialog, 'BattleShockSequenceDialog');
  assert.equal(req?.variant, 'dice');
  const queued = sc.state.phase_state.command._units_needing_test as string[];
  const buttons = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')];
  assert.ok(buttons.length >= 2);
  for (const b of buttons) click(b);
  assert.ok(actions.some((a) => a.type === 'BATTLE_SHOCK_TEST' && queued.includes(String(a.unit_id))), 'the queued test');
  assert.ok(actions.some((a) => a.type === 'USE_STRATAGEM'), 'INSANE BRAVERY');
  for (const a of actions) accepted(sc, a);
  snapshot('command.prompt', hud.panels.prompt.el.innerHTML);
});

test('secondaries: the command-phase card review offers each newly drawn card; every answer is accepted', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'secondaries')!;
  const req = pendingRequests(scenarios().ctx, sc.state).find((r) => r.dialog === 'SecondaryMissionReviewDialog')!;
  assert.ok(req.options.length >= 1);
  // Human seats: a when-drawn card that needs the opponent's answer is their prompt (pendingInteractions), not the AI responder.
  for (const o of req.options) accepted(sc, o.action, true);
});

test('TemptingTargetDialog from a real draw: replacing a card on cf_g01 draws A Tempting Target; the opponent\'s prompt offers No Man\'s Land objectives (no home one) and the answer is accepted', () => {
  const { source } = scenarios();
  const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const sc = scenarios().scenarios.find((s) => s.id === 'secondaries')!;
  const review = pendingRequests(human, sc.state).find((r) => r.dialog === 'SecondaryMissionReviewDialog')!;
  let reached = 0;
  for (const o of review.options) {
    const st = cloneValue(sc.state) as State;
    assert.equal(dispatch(human, st, o.action).success, true);
    const tt = pendingRequests(human, st).find((r) => r.dialog === 'TemptingTargetDialog');
    if (tt === undefined) continue;
    reached++;
    assert.notEqual(tt.player, sc.viewer, 'the opponent answers');
    // No Man's Land objectives only (the engine's validation decides): never a home objective.
    assert.ok(tt.options.length >= 2);
    assert.ok(tt.options.every((x) => !/home/.test(x.id)), tt.options.map((x) => x.id).join());
    for (const x of tt.options) assert.equal(dispatch(human, cloneValue(st) as State, x.action).success, true, x.id);
  }
  assert.ok(reached > 0, 'some replacement draws A Tempting Target');
});

test('movement_window: the open Fire Overwatch window renders one option per target and secondary pick (the enemy to snap-shoot, Main.gd:16420-16446), and use / decline are accepted', () => {
  const { sc, hud, actions } = mounted('movement_window');
  const req = hud.panels.prompt.request()!;
  assert.equal(req.dialog, 'StratagemDialog');
  assert.equal(req.variant, 'stratagem');
  const pend = sc.state.phase_state.base._window_pending;
  type T = { secondary?: { options?: unknown[] } };
  const targets = pend.offers.reduce((n: number, o: { targets: T[] }) => n + o.targets.length, 0);
  // Godot asks the secondary (StratagemTargetDialog) for every target that has one: one option per (target, pick).
  const picks = pend.offers.reduce((n: number, o: { targets: T[] }) => n + o.targets.reduce((m: number, t: T) => m + Math.max(1, t.secondary?.options?.length ?? 0), 0), 0);
  assert.equal(req.options.length, picks);
  assert.ok(targets >= 2 && picks > targets);
  const btns = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')];
  assert.equal(btns.length, picks + 1, 'one button per target pick + decline');
  click(btns[0]);
  click(btns[btns.length - 1]);
  assert.equal(actions[0].type, 'USE_WINDOW_STRATAGEM');
  assert.equal(actions[0].stratagem_id, 'fire_overwatch_11e');
  const first = (pend.offers[0].targets[0] as { secondary: { options: Array<{ id: string }> } }).secondary.options[0].id;
  assert.equal((actions[0].context as State).secondary_id, first, 'the picked enemy unit goes as context.secondary_id');
  assert.equal(actions[1].type, 'DECLINE_WINDOW_STRATAGEM');
  for (const a of actions) accepted(sc, a, true);
  assert.match(hud.panels.prompt.el.textContent ?? '', /FIRE OVERWATCH · 1 CP/);
  snapshot('movement_window.prompt', hud.panels.prompt.el.innerHTML);
});

test('charge_reroll: the Command Re-roll prompt shows the 2D6 Godot rolled and its answers are accepted', () => {
  const { sc, hud, actions } = mounted('charge_reroll');
  const req = hud.panels.prompt.request()!;
  assert.equal(req.dialog, 'CommandRerollDialog');
  // The 2D6 of the pending charge (the engine state of an exact segment replay: Godot's roll).
  const rolled = sc.state.phase_state.charge.pending_charges[sc.selectedUnitId!].dice_rolls as number[];
  assert.equal(rolled.length, 2);
  assert.deepEqual(req.dice?.[0].rolls.map((r) => r.value), rolled);
  assert.deepEqual([...hud.panels.prompt.el.querySelectorAll('.uk-die')].map((d) => d.textContent), rolled.map(String));
  for (const b of hud.panels.prompt.el.querySelectorAll('[data-uk-action]')) click(b);
  assert.deepEqual(actions.map((a) => a.type), ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
  for (const a of actions) accepted(sc, a);
  snapshot('charge_reroll.prompt', hud.panels.prompt.el.innerHTML);
});

test('charge_hi: the Heroic Intervention template becomes Leap to Defend / Into the Fray per eligible unit (HeroicInterventionDialog.gd:86-190), each accepted', () => {
  const { sc, hud, actions } = mounted('charge_hi');
  const req = hud.panels.prompt.request()!;
  assert.equal(req.dialog, 'HeroicInterventionDialog');
  const eligible = heroicInterventionEligibleUnits11e(scenarios().ctx, sc.state, sc.viewer);
  // Each 15.11 mode the engine accepts for the unit (Into the Fray needs an enemy within 6").
  const modes = eligible.flatMap((e) => (['leap_to_defend', 'into_the_fray'] as const).filter((m) => dispatch(engineContextFor(scenarios().source), cloneValue(sc.state), { type: 'USE_HEROIC_INTERVENTION', player: sc.viewer, unit_id: e.unit_id, mode: m } as Action).success).map((m) => [e.unit_id, m]));
  assert.equal(req.options.length, modes.length);
  assert.ok(modes.filter(([, m]) => m === 'leap_to_defend').length === eligible.length, 'Leap to Defend for every eligible unit');
  assert.ok(eligible.length >= 2);
  assert.match(req.body ?? '', /^Cost: 1 CP \(You have \d+ CP\)$/, 'cost line; no codex discount in cf_g01');
  assert.ok(req.options.every((o) => /^(Leap to Defend|Into the Fray) \(1 CP\)$/.test(o.label)));
  for (const b of hud.panels.prompt.el.querySelectorAll('[data-uk-action]')) click(b);
  assert.equal(actions.length, modes.length + 1);
  assert.deepEqual(actions.slice(0, -1).map((a) => [a.unit_id, a.mode]), modes);
  assert.equal(actions[actions.length - 1].type, 'DECLINE_HEROIC_INTERVENTION');
  for (const a of actions) accepted(sc, a);
  snapshot('charge_hi.prompt', hud.panels.prompt.el.innerHTML);
});

test('charge_hi: building the Heroic Intervention prompt rolls no dice: no seed drawn, and none needed (AI4 G6/G7: the app has no seed to spare)', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'charge_hi')!;
  const want = pendingRequests(scenarios().ctx, sc.state).find((r) => r.dialog === 'HeroicInterventionDialog')!;
  // Test mode: the prompt must not advance the game's dice counter (a dry-run USE_HEROIC_INTERVENTION rolls 2D6).
  const seeds = new SeedSource({ testModeSeed: 12345, counter: 7 });
  const tm = pendingRequests(engineContextFor(scenarios().source, { seeds }), sc.state).find((r) => r.dialog === 'HeroicInterventionDialog');
  assert.equal(seeds.counter, 7, 'no seed drawn to build the prompt');
  assert.deepEqual(tm?.options.map((o) => o.id), want.options.map((o) => o.id));
  // Live play without a seed to give (the app's SeedSource throws "no seed available"): the same prompt.
  const none = new SeedSource({ freshSeed: () => { throw new Error('SeedSource: no seed available'); } });
  const live = pendingRequests(engineContextFor(scenarios().source, { seeds: none }), sc.state).find((r) => r.dialog === 'HeroicInterventionDialog');
  assert.deepEqual(live?.options.map((o) => o.id), want.options.map((o) => o.id));
});

test('requestFromResult: the CHARGE_ROLL result (awaiting_reroll) raises the re-roll prompt with its dice; both answers are accepted', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'charge_reroll')!;
  const { state, result, action, ctx } = redispatch(sc.step);
  assert.equal(result.success, true);
  assert.equal(action.type, 'CHARGE_ROLL');
  const req = requestFromResult(state, result.action ?? action, result.result as never);
  assert.ok(req);
  assert.equal(req.dialog, 'CommandRerollDialog');
  assert.deepEqual(req.dice?.[0].rolls.map((r) => r.value), sc.state.phase_state.charge.pending_charges[sc.selectedUnitId!].dice_rolls);
  for (const a of [req.options[0].action, req.decline!.action]) {
    const r = dispatch(ctx, cloneValue(state), a);
    assert.equal(r.success, true, `${a.type}: ${r.error ?? ''}`);
  }
  assert.equal(requestFromResult(state, { type: 'X' }, { success: true }), null);
});

test("requestFromResult: a free advance re-roll (Orks 11e Waaagh!, WP-O34) uses CommandRerollDialog's free mode", () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'charge_reroll')!;
  const st = cloneValue(sc.state);
  const uid = sc.selectedUnitId!;
  st.phase_state = { ...(st.phase_state ?? {}), movement: { _awaiting_reroll_decision: true, _reroll_pending_unit_id: uid, _reroll_pending_data: { advance_roll: 2, move_inches: 6, unit_id: uid, unit_name: 'X', free_ability: 'Waaagh!' } } };
  const req = requestFromResult(st, { type: 'BEGIN_ADVANCE', actor_unit_id: uid, player: 1 }, { awaiting_reroll: true, dice: [{ context: 'advance', n: 1, rolls: [2] }] })!;
  assert.equal(req.dialog, 'CommandRerollDialog');
  // Y5's Godot-verbatim free mode (CommandRerollDialog.gd free texts, rerollRequest).
  assert.equal(req.title, 'Waaagh! — Free Re-roll - Player 1');
  assert.equal(req.options[0].label, 'Re-roll (Free)');
  assert.match(req.body ?? '', /FREE — costs no CP/);
  assert.deepEqual([req.options[0].action.type, req.decline!.action.type], ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
  // another unit's pending re-roll data does not make this one free
  const other = requestFromResult(st, { type: 'BEGIN_ADVANCE', actor_unit_id: 'U_OTHER', player: 1 }, { awaiting_reroll: true })!;
  assert.equal(other.title, 'Command Re-roll');
});

test('requestFromResult: epic challenge and sequential pause results (Godot FightPhase / ShootingPhase payloads)', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'fight')!;
  const epic = requestFromResult(sc.state, { type: 'SELECT_FIGHTER', player: 1 }, { trigger_epic_challenge: true, epic_challenge_unit_id: 'U_CUSTODIAN_GUARD_B', epic_challenge_player: 1 })!;
  assert.deepEqual([epic.options[0].action, epic.decline!.action], [
    { type: 'USE_EPIC_CHALLENGE', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 },
    { type: 'DECLINE_EPIC_CHALLENGE', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 },
  ]);
  const seq = requestFromResult(sc.state, { type: 'SHOOT', player: 1, actor_unit_id: 'U_PROSECUTORS_A' }, { sequential_pause: true, remaining_weapons: [{}], dice: [{ context: 'to_hit', rolls: [6, 2, 3], threshold: 3, successes: 2 }] })!;
  assert.deepEqual(seq.options.map((o) => o.action.type), ['CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT']);
  assert.equal(seq.dice?.[0].rolls.length, 3);
});

test('a prompt for the other seat shows a waiting line and no answers', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'charge_hi')!;
  const req = pendingRequests(scenarios().ctx, sc.state)[0];
  const r = promptHtml(req, 1);
  assert.equal(r.actions.length, 0);
  assert.match(r.html, /Waiting for Player 2/);
});

test('multi and assign variants build their answer from the picks (component behaviour, request built by hand)', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'fight')!;
  const { host } = documentOf();
  const got: Action[] = [];
  const ids = Object.keys(sc.state.units).filter((u) => sc.state.units[u].owner === 2).slice(0, 3);
  const multi: DecisionRequest = {
    key: 'k',
    dialog: 'MarkedForDeathDialog',
    variant: 'multi',
    player: 1,
    title: 'Marked for Death',
    options: ids.map((id) => ({ id, label: id, action: { type: 'X' } })),
    pick: { min: 2, max: 2, submit: (picked) => ({ type: 'RESOLVE_MARKED_FOR_DEATH', player: 2, alpha_targets: picked.slice(0, 1), gamma_target: picked[1] }) },
  };
  const p = mountPrompt(host, modelFor(sc), { onAction: (a) => got.push(a) }, multi);
  const boxes = [...p.el.querySelectorAll('input[data-uk-pick]')] as unknown as HTMLInputElement[];
  boxes[0].checked = true;
  click(p.el.querySelector('[data-uk-submit="pick"]'));
  assert.equal(got.length, 0, 'below min: nothing sent');
  boxes[2].checked = true;
  click(p.el.querySelector('[data-uk-submit="pick"]'));
  assert.deepEqual(got[0], { type: 'RESOLVE_MARKED_FOR_DEATH', player: 2, alpha_targets: [ids[0]], gamma_target: ids[2] });
  p.destroy();
  assert.equal(host.children.length, 0);
});

test('requests are classified by the dialog table', () => {
  assert.equal(dialogForAction('USE_COMMAND_REROLL')?.id, 'CommandRerollDialog');
  assert.equal(dialogForAction('DECLINE_HEROIC_INTERVENTION')?.id, 'HeroicInterventionDialog');
  assert.equal(dialogById('StratagemDialog')?.variant, 'stratagem');
  assert.equal(dialogForAction('DECLARE_CHARGE'), null, 'board actions raise no prompt');
});

// ── panels ──────────────────────────────────────────────────────────────

test('unit card: stats, wounds and weapons of the selected unit; the datasheet toggle expands it', () => {
  const { sc, hud } = mounted('fight');
  const el = hud.panels.unit.el;
  const unit = sc.state.units[sc.selectedUnitId!];
  assert.match(el.textContent ?? '', new RegExp(unit.meta.name));
  assert.equal(el.querySelector('.uk-datasheet'), null);
  click(el.querySelector('[data-uk-toggle="uk-open"]'));
  assert.ok(el.querySelector('.uk-datasheet'), 'datasheet open');
  for (const w of unit.meta.weapons ?? []) assert.match(el.textContent ?? '', new RegExp(String(w.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  snapshot('fight.unit', el.innerHTML);
});

test('unit card: melee carriers from get_unit_melee_weapons; rendering never writes to the state', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'fight')!;
  const before = JSON.stringify(sc.state);
  const v = unitCardView(modelFor(sc), 'U_WAZDAKKA_GUTSMEK_A');
  const melee = v.weapons.filter((w) => w.type === 'Melee');
  assert.ok(melee.length >= 2);
  for (const w of melee) assert.equal(w.carriers, 1, w.name);
  for (const w of v.weapons.filter((x) => x.type === 'Ranged')) assert.equal(w.carriers, 1, w.name);
  assert.equal(JSON.stringify(sc.state), before, 'state unchanged by the loadout queries');
});

test('unit card: the effective invulnerable save (Main.gd LV-3) — an effect-granted better one with its source', () => {
  const sc = scenarios().scenarios.find((s) => s.id === 'fight')!;
  const st = cloneValue(sc.state);
  const uid = 'U_WAZDAKKA_GUTSMEK_A';
  const card = (): string | null => {
    const v = unitCardView(modelFor({ ...sc, state: st }), uid);
    return v.invuln === null ? null : v.invulnSource === null ? v.invuln : `${v.invuln} (${v.invulnSource})`;
  };
  const meta = st.units[uid].meta;
  meta.stats = { ...(meta.stats ?? {}), invuln: 6 };
  st.units[uid].flags = { ...(st.units[uid].flags ?? {}) };
  delete st.units[uid].flags.effect_invuln;
  assert.equal(card(), '6++', 'datasheet value without an effect');
  st.units[uid].flags.effect_invuln = 5;
  st.units[uid].flags.effect_invuln_source = 'Waaagh!';
  assert.equal(card(), '5++ (Waaagh!)', 'the better effect value and its source');
  st.units[uid].flags.effect_invuln = 6;
  assert.equal(card(), '6++', 'an effect no better than the datasheet: the datasheet value');
  meta.stats.invuln = 0;
  st.units[uid].flags.effect_invuln = 4;
  delete st.units[uid].flags.effect_invuln_source;
  assert.equal(card(), '4++ (effect)', 'no datasheet invuln: the effect one');
  const html = unitCardHtml(unitCardView(modelFor({ ...sc, state: st }), uid));
  assert.match(html, /data-uk-stat="invuln" title="4\+\+ \(effect\)"><dt>Inv<\/dt><dd>4\+\+<small class="uk-stat-src">effect<\/small><\/dd>/);
});

test('phase bar + army strip: current phase, CP / VP per player, strip click selects the unit', () => {
  const { sc, hud, selected } = mounted('charge_reroll');
  const bar = hud.panels.phaseBar.el;
  assert.equal(bar.querySelector('.uk-step.uk-current')?.textContent?.toUpperCase(), phaseName(sc.state.meta.phase));
  for (const p of ['1', '2']) assert.match(bar.querySelector(`[data-uk-player="${p}"]`)?.textContent ?? '', new RegExp(`${sc.state.players[p].cp} CP`));
  const vp = getVpSummary(sc.state);
  assert.ok(vp);
  click(hud.panels.army.el.querySelector('[data-uk-unit="U_WAZDAKKA_GUTSMEK_A"]'));
  assert.deepEqual(selected, ['U_WAZDAKKA_GUTSMEK_A']);
  snapshot('charge_reroll.phase-bar', bar.innerHTML);
  snapshot('charge_reroll.army', hud.panels.army.el.innerHTML);
});

test('army strip: each row\'s colour swatch and label (ArmyPanel) open the host\'s colour picker / label dialog, not a selection', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'charge_reroll')!;
  const { host } = documentOf();
  const model = modelFor(sc);
  const st = cloneValue(model.state) as typeof model.state;
  st.unit_visuals = { U_WAZDAKKA_GUTSMEK_A: { color: '#A01E1E', label: 'WZ' } };
  const selected: Array<string | null> = [];
  const asked: Array<[string, string, { x: number; y: number }]> = [];
  const hud = mountHud(host, { ...model, state: st }, { onSelectUnit: (u) => selected.push(u), onUnitVisuals: (u, kind, at) => asked.push([u, kind, at]) });
  const row = hud.panels.army.el.querySelector('[data-uk-unit="U_WAZDAKKA_GUTSMEK_A"]')!;
  const sw = row.querySelector('.uk-strip-swatch') as unknown as HTMLElement;
  assert.equal(sw.getAttribute('data-color'), 'a01e1e');
  assert.match(sw.getAttribute('style') ?? '', /background:#a01e1e/);
  assert.equal(sw.getAttribute('title'), 'Click to change color');
  assert.equal(row.querySelector('.uk-strip-label')?.textContent, 'WZ');
  // a unit with no stored colour / label: the empty swatch and "auto" (ArmyPanel's placeholder)
  const other = [...hud.panels.army.el.querySelectorAll('.uk-strip-unit')].find((li) => li.getAttribute('data-uk-unit') !== 'U_WAZDAKKA_GUTSMEK_A')!;
  assert.ok(other.querySelector('.uk-strip-swatch')!.classList.contains('uk-none'));
  assert.equal(other.querySelector('.uk-strip-label')?.textContent, 'auto');
  click(sw);
  click(row.querySelector('.uk-strip-label'));
  assert.deepEqual(asked.map(([u, k]) => [u, k]), [['U_WAZDAKKA_GUTSMEK_A', 'color'], ['U_WAZDAKKA_GUTSMEK_A', 'label']]);
  assert.ok(asked.every(([, , at]) => Number.isFinite(at.x) && Number.isFinite(at.y)));
  assert.deepEqual(selected, [], 'the swatch / label do not select the unit');
  click(row.querySelector('.uk-strip-name'));
  assert.deepEqual(selected, ['U_WAZDAKKA_GUTSMEK_A'], 'the row itself still selects');
});

test('phase bar: the End button comes from the phase\'s own offers (ShootingPhase handler availableActions on a recorded state)', () => {
  const { points } = recordedPoints();
  const p = points.find((x) => Number(x.state.meta?.phase) === Phase.SHOOTING && x.stepInfo.kind === 'action')!;
  const v = phaseBarView({ ctx: scenarios().ctx, state: p.state, viewer: Number(p.state.meta.active_player) });
  assert.equal(v.endAction?.type, 'END_SHOOTING');
});

test('stratagems: the viewer\'s list with CP, usable ones emit USE_STRATAGEM', () => {
  const { sc, hud, actions } = mounted('command');
  const el = hud.panels.stratagems.el;
  assert.match(el.textContent ?? '', new RegExp(`${sc.state.players[String(sc.viewer)].cp} CP`));
  assert.ok(el.querySelectorAll('li').length > 3);
  const usable = [...el.querySelectorAll('[data-uk-action]')].filter((b) => !b.hasAttribute('disabled'));
  assert.ok(usable.length >= 1, 'some stratagem usable');
  for (const b of usable) click(b);
  assert.equal(actions.length, usable.length);
  assert.ok(actions.every((a) => a.type === 'USE_STRATAGEM'));
  snapshot('command.stratagems', el.innerHTML);
});

test('secondaries: each player\'s active cards and VP', () => {
  const { sc, hud } = mounted('command');
  const el = hud.panels.secondaries.el;
  for (const p of [1, 2]) {
    const active = getActiveMissions(sc.state, p);
    assert.ok(active.length >= 1, `P${p} has active cards`);
    for (const m of active) assert.ok(el.querySelector(`[data-uk-player="${p}"] [data-uk-mission="${m.id}"]`), `P${p} ${m.id}`);
    const vps = getVpSummary(sc.state);
    const line = p === 1 ? vps.player1 : vps.player2;
    assert.equal(el.querySelector(`[data-uk-player="${p}"] .uk-vp`)?.textContent, `${Number(line.total)} VP`);
  }
  snapshot('command.secondaries', el.innerHTML);
});

test('game log + dice log: the recording\'s actions with the re-dispatched dice', () => {
  const { sc, hud } = mounted('charge_reroll');
  hud.tab('dice');
  const log = hud.panels.log.el;
  assert.ok(log.querySelectorAll('li').length > 10);
  const roll = sc.log.filter((e) => e.type === 'CHARGE_ROLL').slice(-1)[0];
  assert.ok(log.textContent?.includes(roll.text), roll.text);
  const dice = hud.panels.dice.el;
  const last = sc.log.filter((e) => e.dice).slice(-1)[0];
  assert.equal(last.type, 'CHARGE_ROLL');
  assert.match(dice.textContent ?? '', /Custodian Guard/);
  snapshot('charge_reroll.dice', dice.innerHTML);
});

test('hud: desktop vs phone layout, tabs, update() and destroy()', () => {
  const desk = mounted('fight', 1440);
  assert.ok(!desk.hud.el.classList.contains('uk-phone'));
  assert.equal(desk.hud.panels.army.el.parentElement?.className, 'uk-hud-left');
  const phone = mounted('fight', 390);
  assert.ok(phone.hud.el.classList.contains('uk-phone'));
  assert.ok(phone.hud.panels.army.el.parentElement?.classList.contains('uk-hud-army-sheet'));
  click(phone.hud.el.querySelector('[data-uk-hud-tab="stratagems"]'));
  assert.equal(phone.hud.el.getAttribute('data-uk-tab-active'), 'stratagems');
  // update to another state re-renders every panel (and raises its prompt).
  const next = scenarios().scenarios.find((s) => s.id === 'charge_hi')!;
  phone.hud.update(modelFor(next));
  assert.equal(phone.hud.panels.prompt.request()?.dialog, 'HeroicInterventionDialog');
  assert.ok(phone.hud.el.classList.contains('uk-has-prompt'));
  phone.hud.destroy();
  assert.equal(phone.win.document.querySelector('.uk-hud'), null);
});

test('phone: the panel is a sheet, closed until its tab is tapped; a second tap, ▾ or a new prompt closes it', () => {
  const { hud } = mounted('fight', 390);
  const open = (): boolean => hud.el.classList.contains('uk-sheet-open');
  const tap = (tab: string): void => click(hud.el.querySelector(`[data-uk-hud-tab="${tab}"]`));
  assert.equal(open(), false);
  tap('log');
  assert.deepEqual([open(), hud.sheet(), hud.el.getAttribute('data-uk-tab-active')], [true, true, 'log']);
  tap('dice');
  assert.equal(open(), true, 'another tab: the sheet stays');
  tap('dice');
  assert.equal(open(), false);
  tap('dice');
  click(hud.el.querySelector('[data-uk-sheet-close]'));
  assert.equal(open(), false);
  hud.sheet(true);
  hud.update(modelFor(scenarios().scenarios.find((s) => s.id === 'charge_hi')!));
  assert.equal(open(), false, 'a new question is not left behind the sheet');
  const desk = mounted('fight', 1440).hud;
  desk.tab('log');
  assert.equal(desk.sheet(true), false, 'a desktop has no sheet');
});

test('phone: the action bar shows the host\'s actions, keeps its buttons across redraws and folds the rest behind More', () => {
  const { hud } = mounted('fight', 390);
  const pressed: string[] = [];
  const list = (keys: string[]): Parameters<typeof hud.setActions>[0] => keys.map((key, i) => ({ key, label: key, tone: i === 0 ? 'primary' : 'plain', disabled: false, press: () => void pressed.push(key) }));
  const btns = (): string[] => [...hud.el.querySelectorAll('.uk-act')].map((b) => (b as unknown as HTMLElement).textContent ?? '');
  hud.setActions(list(['move', 'advance']), 'why', 'bad');
  assert.deepEqual(btns(), ['move', 'advance']);
  assert.equal(hud.el.querySelector('.uk-acts-note.uk-bad')?.textContent, 'why');
  const first = hud.el.querySelector('.uk-act');
  hud.setActions(list(['move', 'advance']));
  assert.equal(hud.el.querySelector('.uk-act'), first, 'the same button: a finger on it is not lost');
  click(first);
  assert.deepEqual(pressed, ['move']);
  hud.setActions(list(['a', 'b', 'c', 'd', 'e']));
  assert.deepEqual(btns(), ['a', 'b', 'c', 'More…']);
  click([...hud.el.querySelectorAll('.uk-act')][3]);
  assert.equal(hud.sheet(), true);
  hud.setActions([]);
  assert.equal(hud.el.classList.contains('uk-has-acts'), false);
});

// ── End-Phase gate (Godot Main.gd _phase_action_needs_confirm) ──────────

test('End Phase: the phase bar asks Godot\'s question first; Go Back / Back closes it, End sends the END action the engine accepts', () => {
  for (const [id, dialog] of [['command', 'BattleShockConfirmationDialog'], ['secondaries', null], ['shooting', 'ShootingPhaseSummaryDialog']] as const) {
    const { sc, hud, actions } = mounted(id);
    const end = hud.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement | null;
    assert.ok(end, `${id}: End button (the viewer's turn)`);
    click(end);
    const req = hud.panels.prompt.request()!;
    assert.ok(req, `${id}: a question first`);
    if (dialog) assert.equal(req.dialog, dialog);
    else assert.ok(['PhaseEndConfirm', 'BattleShockConfirmationDialog'].includes(req.dialog), req.dialog);
    assert.equal(actions.length, 0, 'nothing sent yet');
    // Go Back: the prompt closes (the HUD handles __UI_CANCEL__), nothing is sent.
    click(hud.panels.prompt.el.querySelector('.uk-prompt-foot [data-uk-action]'));
    assert.equal(actions.length, 0);
    assert.notEqual(hud.panels.prompt.request()?.dialog, req.dialog);
    // End: the END action goes out; the engine accepts it.
    click(hud.panels.phaseBar.el.querySelector('.uk-end'));
    click(hud.panels.prompt.el.querySelector('.uk-prompt-head ~ * [data-uk-action], .uk-opt-row [data-uk-action]'));
    assert.equal(actions.length, 1, `${id}: END sent`);
    assert.match(String(actions[0].type), /^END_/);
    accepted(sc, actions[0], true);
  }
});

test('End Phase gate per phase: no question at the roll-offs; the deployment summary at deployment', () => {
  const { points } = recordedPoints();
  const fightPile = scenarios().scenarios.find((s) => s.id === 'fight')!;
  const ctx = scenarios().ctx;
  assert.equal(endPhaseRequest(ctx, { ...fightPile.state, meta: { ...fightPile.state.meta, phase: Phase.ROLL_OFF } }, { type: 'END_X' }), null);
  // The deployment start: Godot's deployment summary.
  assert.equal(endPhaseRequest(ctx, points[0].state, { type: 'END_DEPLOYMENT', player: 1 })?.dialog, 'DeploymentSummaryDialog');
});

test('window card labels follow StratagemDialog.gd:601-640 (hand-built offers: a pure text rule; ADAPTIVE STRATEGY itself needs Z5\'s SM ports)', () => {
  const s = cloneValue(scenarios().scenarios[0].state) as State;
  const uid = Object.keys(s.units)[0];
  const name = unitCardView(modelFor(scenarios().scenarios[0]), uid).name;
  const offers = [
    { stratagem_id: 'adaptive', name: 'ADAPTIVE STRATEGY', cp_cost: 1, targets: [{ unit_id: uid, require_variant: true, variants: [{ id: 'assault', label: 'Assault Doctrine' }, { id: 'tactical', label: '+1CP: Tactical Doctrine', cp_cost: 2 }] }] },
    { stratagem_id: 'hulking', name: 'HULKING BRUTES', cp_cost: 1, targets: [{ unit_id: uid, variants: [{ id: 'up', label: '+1CP: also gains [LANCE]', cp_cost: 2 }] }] },
    { stratagem_id: 'rule', name: 'RULE', rule: true, targets: [{ unit_id: uid, require_variant: true, variants: [{ id: 'a', label: 'Option A' }] }] },
  ];
  s.phase_state = { ...(s.phase_state ?? {}), base: { ...(s.phase_state?.base ?? {}), _window_pending: { player: 1, window_id: 'w', offers } } };
  const labels = windowRequest(s)!.options.map((o) => o.label);
  assert.deepEqual(labels, [
    'Assault Doctrine (1 CP)', 'Tactical Doctrine (2 CP)',
    `${name} (1 CP)`, `Upgrade on ${name} (2 CP): also gains [LANCE]`,
    'Option A',
  ]);
});

test('window card secondary for ANY card (Main.gd:16420-16446): a faction_ac_* objective pick with 2 options gives one option each, sending context.secondary_id', () => {
  const s = cloneValue(scenarios().scenarios[0].state) as State;
  const uid = Object.keys(s.units)[0];
  const offers = [
    { stratagem_id: 'faction_ac_impenetrable_bastion', name: 'IMPENETRABLE BASTION', cp_cost: 1, targets: [{ unit_id: uid, secondary: { kind: 'objective', prompt: 'Choose an objective you control', options: [{ id: 'obj_home_1', label: 'Objective Home 1' }, { id: 'obj_nml_1', label: 'Objective NML 1' }] } }] },
    { stratagem_id: 'plain', name: 'PLAIN CARD', cp_cost: 1, targets: [{ unit_id: uid }] },
  ];
  s.phase_state = { ...(s.phase_state ?? {}), base: { ...(s.phase_state?.base ?? {}), _window_pending: { player: 1, window_id: 'w', offers } } };
  const req = windowRequest(s)!;
  const bastion = req.options.filter((o) => o.action.stratagem_id === 'faction_ac_impenetrable_bastion');
  assert.equal(bastion.length, 2, bastion.map((o) => o.label).join(' | '));
  assert.deepEqual(bastion.map((o) => (o.action.context as State).secondary_id), ['obj_home_1', 'obj_nml_1']);
  assert.ok(bastion.every((o) => / → Objective (Home 1|NML 1)$/.test(o.label)), bastion.map((o) => o.label).join(' | '));
  assert.equal(bastion[0].detail, 'Choose an objective you control');
  // A card without a secondary keeps its single option and no context.
  const plain = req.options.filter((o) => o.action.stratagem_id === 'plain');
  assert.equal(plain.length, 1);
  assert.equal(plain[0].action.context, undefined);
});

test('stratagem list: no row twice — the 10e core rows retired at 11e (edition_max) are left out; each listed name is unique per group', () => {
  for (const sc of scenarios().scenarios) {
    const v = stratagemListView(modelFor(sc));
    for (const g of v.groups) {
      const names = g.rows.map((r) => r.name);
      assert.equal(new Set(names).size, names.length, `${sc.id} ${g.name}: ${names.join(', ')}`);
    }
    const all = v.groups.flatMap((g) => g.rows.map((r) => r.id));
    for (const id of ['command_re_roll', 'insane_bravery', 'heroic_intervention']) assert.ok(!all.includes(id) || !all.includes(`${id}_11e`), `${sc.id}: ${id} and ${id}_11e both listed`);
  }
});
