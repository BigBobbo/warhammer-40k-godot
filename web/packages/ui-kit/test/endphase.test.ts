// The End-Phase gate's dialogs with Godot's texts (Main.gd _show_phase_end_confirm :6590,
// _phase_end_hint_text :6791, _show_charge_confirm_first_prompt :6690; the summary dialogs
// ShootingPhaseSummaryDialog / BattleShockConfirmationDialog / DeploymentSummaryDialog /
// EndFightConfirmationDialog), from real states, through the HUD's End button.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { fightEndStatus, fightStep } from '@w40k/engine/phases/fight';
import { phaseShootingSummary, shootingFor } from '@w40k/engine/phases/shooting';
import { getUntestedBattleShockUnits } from '@w40k/engine/phases/command';
import { Phase } from '@w40k/engine/state';
import { chargeMoveInProgress, endPhaseRequest, phaseActionLabel } from '../src/endphase.ts';
import { mountHud } from '../src/hud.ts';
import { phaseActions, phaseBarView } from '../src/phase-bar.ts';
import type { Dict, State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';
import { recordedPoints } from './fixture.ts';

const docHost = (): HTMLElement => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  return host as unknown as HTMLElement;
};

const human = (): EngineContext => engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });

function ok(ctx: EngineContext, s: State, a: Action): void {
  const r = dispatch(ctx, s, a);
  assert.equal(r.success, true, `${String(a.type)} rejected: ${r.error ?? (r.errors ?? []).join('; ')}`);
}

/** Click the phase bar's End button in a mounted HUD; returns the prompt it raised and what was sent. */
function pressEnd(ctx: EngineContext, s: State, opts: Parameters<typeof mountHud>[3] = {}): { hud: ReturnType<typeof mountHud>; sent: Action[] } {
  const sent: Action[] = [];
  const hud = mountHud(docHost(), { ctx, state: s, viewer: Number(s.meta.active_player), log: [], selectedUnitId: null }, { onAction: (a) => sent.push(a) }, opts);
  const end = hud.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement | null;
  assert.ok(end, 'the End button (the viewer\'s turn)');
  end.click();
  return { hud, sent };
}

test('the plain confirm is Godot\'s "End X Phase?" with the consequence line, an OK that repeats the label, and Go Back', () => {
  const { ctx } = scenarios();
  const sc = scenarios().scenarios.find((x) => x.id === 'movement_window')!;
  const s = cloneValue(sc.state) as State;
  const end = { type: 'END_MOVEMENT', player: Number(s.meta.active_player) } as Action;
  const req = endPhaseRequest(ctx, s, end)!;
  assert.deepEqual([req.dialog, req.title, req.body, req.options.map((o) => o.label), req.decline?.label], [
    'PhaseEndConfirm',
    'End Movement Phase?',
    "Any unit you haven't selected remains stationary (09.02). Next: the Shooting phase.",
    ['End Movement Phase'],
    'Go Back',
  ]);
  assert.equal(req.options[0].action, end);
  assert.equal(phaseActionLabel({ meta: { phase: Phase.SCORING } }), 'End Turn');
  assert.equal(phaseActionLabel({ meta: { phase: Phase.COMMAND } }), 'End Command Phase');
});

test('BattleShockConfirmationDialog: Godot\'s warning, the units with their Ld, "▶  Roll them now" opens the roll call (Z2 sweep row 92), "Auto-resolve & end" sends END_COMMAND, "Back" closes', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'command')!;
  const ctx = human();
  const s = cloneValue(sc.state) as State;
  const untested = getUntestedBattleShockUnits(s) as Dict[];
  assert.ok(untested.length > 0, 'the command scenario has untested units');
  const { hud, sent } = pressEnd(ctx, s);
  const req = hud.panels.prompt.request()!;
  assert.deepEqual([req.dialog, req.title, req.options.map((o) => o.label), req.decline?.label], ['BattleShockConfirmationDialog', 'End Command Phase?', ['Auto-resolve & end', '▶  Roll them now'], 'Back']);
  const lines = req.body!.split('\n');
  assert.equal(lines[0], 'WARNING');
  assert.equal(lines[1], `${untested.length} unit(s) have not taken their Battle-shock test.`);
  for (const u of untested) assert.ok(lines.includes(`  P${Number(u.player)} - ${String(u.unit_name)} (Ld ${Number(u.leadership)})`), String(u.unit_name));
  assert.match(hud.panels.prompt.el.textContent ?? '', /Units with untaken Battle-shock tests:/);
  // "Auto-resolve & end" (the primary option): END_COMMAND.
  (hud.panels.prompt.el.querySelector('.uk-primary[data-uk-action]') as unknown as HTMLElement).click();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'END_COMMAND');
  ok(ctx, cloneValue(s) as State, sent[0]);
  hud.destroy();
  // "▶  Roll them now": nothing sent; the question closes and the phase's Battle-shock tests are the prompt.
  const again = pressEnd(ctx, cloneValue(s) as State);
  const roll = [...again.hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((b) => /Roll them now/.test(b.textContent ?? '')) as unknown as HTMLElement;
  assert.ok(roll, 'the Roll them now button');
  roll.click();
  assert.equal(again.sent.length, 0);
  // (this state still shows the drawn-missions review first, as the HUD orders the state's prompts: Continue past it)
  for (let i = 0; i < 3 && again.hud.panels.prompt.request()?.dialog === 'SecondaryMissionReviewDialog'; i++) {
    const cont = [...again.hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((b) => /^Continue$/.test((b.textContent ?? '').trim())) as unknown as HTMLElement;
    cont.click();
  }
  assert.equal(again.sent.length, 0);
  const next = again.hud.panels.prompt.request()!;
  assert.equal(next.dialog, 'BattleShockSequenceDialog');
  assert.ok(next.options.some((o) => o.action.type === 'BATTLE_SHOCK_TEST'), 'a BATTLE_SHOCK_TEST per untested unit');
  again.hud.destroy();
});

test('ShootingPhaseSummaryDialog: the verdict headline, the subhead, the totals and one line per target from the phase\'s shooting log; "End Shooting Phase"', () => {
  const { ctx, before } = scenarios();
  // The recorded game's shooting phase after seven weapon resolutions.
  const s = [...before.values()].find((x) => Number(x.meta?.phase) === Phase.SHOOTING && (x.phase_state?.shooting?.phase_shooting_log ?? []).length >= 5)!;
  assert.ok(s, 'a shooting state with resolved shots');
  const sum = phaseShootingSummary(shootingFor(ctx, cloneValue(s) as never, null));
  const req = endPhaseRequest(ctx, s, { type: 'END_SHOOTING', player: Number(s.meta.active_player) })!;
  assert.deepEqual([req.dialog, req.title, req.options.map((o) => o.label), req.decline?.label], ['ShootingPhaseSummaryDialog', 'Shooting Phase Summary', ['End Shooting Phase'], 'Go Back']);
  const lines = req.body!.split('\n');
  const pl = (n: number, a: string, b: string): string => `${n} ${n === 1 ? a : b}`;
  assert.equal(lines[0], sum.totals.casualties > 0
    ? `${pl(sum.totals.casualties, 'model', 'models')} slain across ${pl(sum.targets_count, 'enemy unit', 'enemy units')}`
    : `No models slain — ${pl(sum.targets_count, 'enemy unit', 'enemy units')} under fire`);
  assert.equal(lines[1], `${pl(sum.shooters_count, 'unit', 'units')} shot · ${pl(sum.weapon_entries, 'weapon resolution', 'weapon resolutions')}`);
  assert.equal(lines[2], `Shots ${sum.totals.total_attacks} · Hits ${sum.totals.hits} · Wounds ${sum.totals.wounds} · Failed saves ${sum.totals.saves_failed} · Slain ${sum.totals.casualties}`);
  assert.equal(lines.length, 3 + sum.targets_count);
  // No shooting yet: Godot's empty state.
  const empty = cloneValue(s) as State;
  empty.phase_state.shooting.phase_shooting_log = [];
  assert.equal(endPhaseRequest(ctx, empty, { type: 'END_SHOOTING' })!.body, 'No shooting was resolved this phase.');
});

test('DeploymentSummaryDialog: Godot\'s overview line and per-player lists; "Confirm and Start Game" / "Go Back"', () => {
  const { ctx } = scenarios();
  const { points } = recordedPoints();
  const s = points.find((p) => Number(p.state.meta?.phase) === Phase.DEPLOYMENT && Object.values(p.state.units as Dict).some((u) => Number((u as Dict).status) === 2))!.state;
  const req = endPhaseRequest(ctx, s, { type: 'END_DEPLOYMENT', player: 1 })!;
  assert.deepEqual([req.dialog, req.title, req.options.map((o) => o.label), req.decline?.label], ['DeploymentSummaryDialog', 'Deployment Summary', ['Confirm and Start Game'], 'Go Back']);
  const deployed = (p: number): number => Object.values(s.units as Dict).filter((u) => Number((u as Dict).owner) === p && Number((u as Dict).status) === 2 && !(u as Dict).embarked_in && !(u as Dict).attached_to).length;
  assert.equal(req.body!.split('\n')[0], `Player 1: ${deployed(1)} units  |  Player 2: ${deployed(2)} units`);
  assert.ok(deployed(1) + deployed(2) > 0);
  assert.match(req.body!, /Player \d - Deployed Units:/);
});

test('charge passed but not moved: "Finish the charge move first" (button off) — with the board\'s staged move, "Confirm your charge move first" sends that move', () => {
  const sc = scenarios().scenarios.find((x) => x.id === 'charge_reroll')!;
  // The recorded game's context at the recorded re-roll (its dice: the re-roll passes). Pinned to the recording's
  // RNG counter, not the shared scenarios().ctx, whose counter depends on what earlier tests rolled.
  const { source } = scenarios();
  const ctx = engineContextFor(source, { seeds: new SeedSource({ testModeSeed: source.rng?.testModeSeed, counter: source.steps[sc.step].rngCounterAfter ?? 0 }) });
  assert.equal(source.steps[sc.step + 1]?.action?.type, 'USE_COMMAND_REROLL', 'the recording used the re-roll next');
  const s = cloneValue(sc.state) as State;
  assert.equal(chargeMoveInProgress(s), null, 'a roll waiting on its re-roll decision is not an open charge');
  ok(ctx, s, phaseActions(ctx, s).find((a) => a.type === 'USE_COMMAND_REROLL') as Action);
  const uid = chargeMoveInProgress(s);
  assert.ok(uid, 'the re-rolled charge passed: a move is owed');
  const name = String(s.units[uid].meta.name);
  assert.equal(phaseBarView({ ctx, state: s, viewer: Number(s.meta.active_player), log: [], selectedUnitId: null }).endLabel, 'End Charge Phase');
  // Nothing staged on the board.
  let { hud, sent } = pressEnd(ctx, s);
  let req = hud.panels.prompt.request()!;
  assert.deepEqual([req.dialog, req.title, req.options[0].label, req.options[0].disabled, req.decline?.label], ['ChargeConfirmFirstDialog', 'Finish the charge move first', 'Confirm Charge Moves', true, 'Go Back']);
  assert.equal(req.body, `${name} passed its charge roll but no model has been moved yet. Drag its models into engagement range, or click 'Snap to Contact', then confirm. Ending the Charge phase now would throw the charge away.`);
  assert.equal(sent.length, 0, 'END_CHARGE not sent');
  hud.destroy();
  // The board staged the move (its APPLY_CHARGE_MOVE): the primary button is that move.
  const staged = phaseActions(ctx, s).find((a) => a.type === 'APPLY_CHARGE_MOVE' && a.actor_unit_id === uid) as Action;
  ({ hud, sent } = pressEnd(ctx, s, { stagedChargeMove: () => staged }));
  req = hud.panels.prompt.request()!;
  assert.deepEqual([req.title, req.options[0].disabled, req.options[0].action], ['Confirm your charge move first', false, staged]);
  assert.match(req.body!, new RegExp(`^${name} has a charge move staged but not committed`));
  (hud.panels.prompt.el.querySelector('.uk-opt-row [data-uk-action], .uk-prompt-head ~ * [data-uk-action]') as unknown as HTMLElement).click();
  assert.deepEqual(sent, [staged]);
  hud.destroy();
});

test('EndFightConfirmationDialog: the p.74 pass ("Pass (Unable to Fight)" on the bar) lists the units >5" away; Pass sends the END_FIGHT pass the engine accepts', async () => {
  const { loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  const { SeedSource } = await import('@w40k/engine/rng');
  // ork11e_o34_hunt with the active player down to one unit that charged and is now far from every enemy.
  const s = loadGodotSave('ork11e_o34_hunt');
  const P = Number(s.meta.active_player);
  const mine = Object.keys(s.units).filter((id) => Number(s.units[id].owner) === P);
  const keep = mine.find((id) => !s.units[id].attached_to && !s.units[id].embarked_in && s.units[id].models?.[0]?.position)!;
  for (const id of mine) if (id !== keep) delete s.units[id];
  s.units[keep].flags = { ...(s.units[keep].flags ?? {}), charged_this_turn: true };
  (s.units[keep].models as Dict[]).forEach((m, i) => { m.position = { x: 60 + (i % 5) * 40, y: 60 + Math.floor(i / 5) * 40 }; });
  const ctx = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 34, counter: 0 }) });
  s.meta.phase = Phase.FIGHT;
  startPhase(ctx, s);
  for (let i = 0; i < 2 && fightStep(s) === 'PILE_IN'; i++) ok(ctx, s, phaseActions(ctx, s).find((a) => a.type === 'END_PILE_IN') as Action);
  assert.equal(fightStep(s), 'FIGHT');
  const st = fightEndStatus(ctx, s) as Dict;
  assert.equal(st.can_pass, true);
  assert.equal(phaseBarView({ ctx, state: s, viewer: P, log: [], selectedUnitId: null }).endLabel, 'Pass (Unable to Fight)');
  const { hud, sent } = pressEnd(ctx, s);
  const req = hud.panels.prompt.request()!;
  assert.deepEqual([req.dialog, req.title, req.options.map((o) => o.label), req.decline?.label], ['EndFightConfirmationDialog', 'Pass?', ['Pass'], 'Cancel']);
  const name = String(s.units[keep].meta.name);
  assert.deepEqual(req.body!.split('\n'), [
    'UNABLE TO FIGHT',
    '1 unit(s) are eligible to fight but more than 5" from every enemy unit. Pass the selection to your opponent? If both players pass, or your opponent has no units left to fight, the Fight step ends and these units do not fight.',
    'Units unable to fight:',
    `  P${P} - ${name} (Remaining Combats)`,
  ]);
  (hud.panels.prompt.el.querySelector('.uk-opt-row [data-uk-action], .uk-prompt-head ~ * [data-uk-action]') as unknown as HTMLElement).click();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].type, sent[0].pass], ['END_FIGHT', true]);
  ok(ctx, s, sent[0]);
  hud.destroy();
});
