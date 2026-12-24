// Godot's Battle-shock roll call in the HUD (Z2 sweep row 92), on g03's Command phase with 3 untested units:
//   "Roll the rest for me" (BattleShockSequenceDialog.gd:676, CommandController._on_bs_auto_resolve_requested): every
//     remaining BATTLE_SHOCK_TEST is sent, one per update (a Command Re-roll pause declined so the roll stands);
//   "▶  Roll them now" (BattleShockConfirmationDialog -> start_battle_shock_sequence(end_phase_after = true)): the player
//     rolls them one at a time, then END_COMMAND follows the last one.
// The host here dispatches each action through the engine and updates the HUD, as the game app does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { getUntestedBattleShockUnits } from '@w40k/engine/phases/command';
import { mountHud } from '../src/hud.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const G03 = new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function rollCallState(): { ctx: ReturnType<typeof engineContextFor>; state: State } {
  const src = loadSource(G03.pathname);
  let best: State | null = null;
  replaySegments(src, Phase.COMMAND, { assistUnportedEntry: true, atHashPoint: (st) => { if (best === null && (getUntestedBattleShockUnits(st) as unknown[]).length >= 3) best = cloneValue(st) as State; } });
  assert.ok(best, 'g03: a Command phase with 3 untested battle-shock units');
  return { ctx: engineContextFor(src, { windowDecider: null, seats: { isAi: () => false, networked: false } }), state: best as State };
}

/** The host: dispatch every action, then update the HUD with the new state (the app's BoardUI.run + refresh). */
function host(ctx: ReturnType<typeof engineContextFor>, state: State) {
  const win = new Window({ width: 1440, height: 900 });
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const sent: Action[] = [];
  const viewer = Number(state.meta.active_player);
  const model = () => ({ ctx, state, viewer, log: [], selectedUnitId: null });
  const hud: ReturnType<typeof mountHud> = mountHud(el as unknown as HTMLElement, model(), {
    onAction: (a) => {
      sent.push(a);
      const r = dispatch(ctx, state, a);
      assert.equal(r.success, true, `${a.type}: ${String(r.error)}`);
      hud.update(model());
    },
  });
  const click = (re: RegExp): void => {
    const b = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((x) => re.test((x.textContent ?? '').trim())) as unknown as HTMLElement;
    assert.ok(b, `a "${re}" button in ${hud.panels.prompt.request()?.dialog}`);
    b.click();
  };
  // the drawn-missions review and g03's Condemn modal first, as in the game (Godot's battle-shock tests are a
  // Command-panel section, after the modal mission dialogs and the WAAAGH! section: Z1 ad038c288); the Condemn answer is
  // set-up, not under test
  const pastReview = (): void => {
    for (let i = 0; i < 6; i++) {
      const d = hud.panels.prompt.request()?.dialog;
      if (d === 'SecondaryMissionReviewDialog') click(/^Continue$/);
      else if (d === 'CondemnChoiceDialog') {
        click(/^Keep Current Picks$/);
        sent.splice(sent.findIndex((a) => a.type === 'DISMISS_CONDEMN'), 1);
      } else if (d === 'OrkWaaaghBox') {
        // the WAAAGH! section comes before the tests (Godot's panel order); "Not now" closes it, no engine action
        click(/^Not now$/);
        assert.ok(!sent.some((a) => String(a.type).startsWith('__UI_')), 'Not now is the HUD\'s own');
      } else break;
    }
  };
  return { hud, sent, click, pastReview };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await tick();
};

test('"Roll the rest for me": every remaining test is rolled through the engine; the phase is not ended', async () => {
  const { ctx, state } = rollCallState();
  const { hud, sent, click, pastReview } = host(ctx, state);
  pastReview();
  assert.equal(hud.panels.prompt.request()?.dialog, 'BattleShockSequenceDialog');
  click(/^Roll the rest for me$/);
  await settle();
  assert.equal((getUntestedBattleShockUnits(state) as unknown[]).length, 0, 'no test left');
  const tests = sent.filter((a) => a.type === 'BATTLE_SHOCK_TEST');
  assert.equal(tests.length, 3, JSON.stringify(sent.map((a) => a.type)));
  assert.equal(new Set(tests.map((a) => a.unit_id)).size, 3, 'each unit once');
  assert.ok(!sent.some((a) => a.type === 'END_COMMAND'), 'the phase is the player\'s to end');
  assert.equal(Number(state.meta.phase), Phase.COMMAND);
  hud.destroy();
});

test('"▶  Roll them now": nothing is rolled for the player; after the last test is rolled, END_COMMAND follows', async () => {
  const { ctx, state } = rollCallState();
  const { hud, sent, click, pastReview } = host(ctx, state);
  pastReview();
  (hud.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement).click();
  assert.equal(hud.panels.prompt.request()?.dialog, 'BattleShockConfirmationDialog');
  click(/Roll them now/);
  await settle();
  assert.equal(sent.length, 0, 'no test rolled automatically');
  // the player rolls them one at a time from the Battle-shock prompt (a failed test may pause on the Command Re-roll
  // question: the player keeps the roll); END_COMMAND waits for every answer
  for (let i = 0; i < 12 && (getUntestedBattleShockUnits(state) as unknown[]).length > 0; i++) {
    pastReview();
    const d = hud.panels.prompt.request()?.dialog;
    assert.ok(!sent.some((a) => a.type === 'END_COMMAND'), 'not ended while a test or its re-roll question is open');
    if (d === 'CommandRerollDialog') click(/^(Keep Roll|Decline|No)/);
    else {
      assert.equal(d, 'BattleShockSequenceDialog');
      click(/^Battle-shock test for /);
    }
    await settle();
  }
  assert.equal(sent.filter((a) => a.type === 'BATTLE_SHOCK_TEST').length, 3);
  assert.equal(sent[sent.length - 1].type, 'END_COMMAND', JSON.stringify(sent.map((a) => a.type)));
  assert.equal(sent.filter((a) => a.type === 'END_COMMAND').length, 1, 'once');
  assert.notEqual(Number(state.meta.phase), Phase.COMMAND, 'the Command phase ended');
  hud.destroy();
});
