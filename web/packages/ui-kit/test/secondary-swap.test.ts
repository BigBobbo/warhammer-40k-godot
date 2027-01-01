// SECONDARY-SWAP fixed (.llm/defect-fix-plan.md): "(Once per battle) At the end of your Command phase, you can spend 1CP to
// discard one of your active Secondary Mission cards and draw one new Secondary Mission card." (Warhammer Event Companion).
// The player is told when the cards are drawn and asked when they press End Command Phase (after the battle-shock tests).
// On g03's Command phase with 3 untested units, as battle-shock-roll-call.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { rulesProfileChange } from '@w40k/engine/engine';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { getUntestedBattleShockUnits } from '@w40k/engine/phases/command';
import { mountHud } from '../src/hud.ts';
import { pendingRequests } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const G03 = new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url);

function table() {
  const src = loadSource(G03.pathname);
  let found: State | null = null;
  replaySegments(src, Phase.COMMAND, { assistUnportedEntry: true, atHashPoint: (st) => { if (found === null && (getUntestedBattleShockUnits(st) as unknown[]).length >= 3) found = cloneValue(st) as State; } });
  const state = found as unknown as State;
  const fixed = rulesProfileChange(['SECONDARY-SWAP', 'SHOCK-REROLL'])[0]!.value;
  (state.meta as { rules_profile?: unknown }).rules_profile = fixed;
  const source = { ...src, initialState: { ...src.initialState, meta: { ...src.initialState.meta, rules_profile: fixed } } } as typeof src;
  const ctx = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const win = new Window({ width: 1440, height: 900 });
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const viewer = Number(state.meta.active_player);
  const model = () => ({ ctx, state, viewer, log: [], selectedUnitId: null });
  const sent: Action[] = [];
  const hud: ReturnType<typeof mountHud> = mountHud(el as unknown as HTMLElement, model(), { onAction: (a) => {
    sent.push(a);
    const r = dispatch(ctx, state, a);
    assert.equal(r.success, true, `${a.type}: ${String(r.error)}`);
    hud.prompt(null);
    hud.update(model());
  } });
  const ask = () => hud.panels.prompt.request();
  const click = (re: RegExp): void => {
    const b = [...hud.panels.prompt.el.querySelectorAll('[data-uk-action]')].find((x) => re.test((x.textContent ?? '').trim())) as unknown as HTMLElement;
    assert.ok(b, `a "${re}" button in ${ask()?.dialog}`);
    b.click();
  };
  const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
  const end = () => (hud.panels.phaseBar.el.querySelector('.uk-end') as unknown as HTMLElement).click();
  return { ctx, state, viewer, hud, sent, ask, click, settle, end, mine: () => (state.secondary_missions as { player_state: Record<string, { active: { id: string; name: string }[]; discard: string[] }> }).player_state[String(viewer)]! };
}

test('the review of the drawn cards offers no swap, and says when it can be made', () => {
  const t = table();
  const review = pendingRequests(t.ctx, t.state).find((r) => r.dialog === 'SecondaryMissionReviewDialog')!;
  assert.equal(review.options.length, 0);
  assert.match(review.body!, /Once per battle, at the end of your Command phase, you may spend 1 CP to discard one of your secondary cards and draw a new one/);
  t.hud.destroy();
});

test('End Command Phase: the tests first, then the question with a swap for every active card; the swap is made, and the phase ends on the next press', async () => {
  const t = table();
  t.end();
  assert.equal(t.ask()?.dialog, 'BattleShockConfirmationDialog');
  assert.match(t.ask()!.body!, /To swap a secondary card for 1 CP \(once per battle\), roll the tests first/);
  t.click(/Roll them now/);
  await t.settle();
  for (let i = 0; i < 20 && (getUntestedBattleShockUnits(t.state) as unknown[]).length > 0; i++) {
    const d = t.ask()?.dialog;
    t.click(d === 'BattleShockSequenceDialog' ? /^Battle-shock test for / : d === 'CondemnChoiceDialog' ? /^Keep Current Picks$/ : /^(Continue|Not now|Decline|Keep)/);
    await t.settle();
  }
  assert.ok(!t.sent.some((a) => a.type === 'END_COMMAND'), 'the phase is not ended over the player\'s head');
  const ask = t.ask()!;
  assert.deepEqual([ask.dialog, ask.title], ['PhaseEndConfirm', 'End Command Phase?']);
  const active = t.mine().active.map((m) => ({ id: m.id, name: m.name }));
  assert.deepEqual(ask.options.map((o) => o.label), ['End Command Phase', ...active.map((m) => `Swap "${m.name}" (1 CP)`)]);
  t.click(new RegExp(`^Swap "${active[0]!.name}"`));
  await t.settle();
  assert.equal(t.sent[t.sent.length - 1]!.type, 'REPLACE_SECONDARY_MISSION');
  assert.ok(t.mine().discard.includes(active[0]!.id), 'the card is discarded');
  assert.equal(Number(t.state.meta.phase), Phase.COMMAND);
  t.end();
  assert.deepEqual(t.ask()!.options.map((o) => o.label), ['End Command Phase'], 'once per battle');
  t.click(/^End Command Phase$/);
  await t.settle();
  assert.notEqual(Number(t.state.meta.phase), Phase.COMMAND);
  t.hud.destroy();
});
