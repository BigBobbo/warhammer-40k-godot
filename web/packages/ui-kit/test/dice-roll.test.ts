// The animated dice tray (DiceRollVisual.gd): Godot's labels and colours per dice block, re-rolled dice settled on
// their new face; the HUD rolls the dice of a step that arrives after it is up (not the history), each die cycling
// then settling, and with prefers-reduced-motion shows the results at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { engineContextFor } from '@w40k/engine/replay';
import { mountHud } from '../src/hud.ts';
import { diceRollView, dieTone } from '../src/dice-roll.ts';
import type { LogEntry } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

test('DiceRollVisual.show_dice_roll: labels, thresholds, skipped contexts, re-rolls; _get_die_color tones', () => {
  assert.equal(diceRollView({ context: 'to_hit', threshold: '3+', rolls_raw: [1, 3, 6, 2] })!.label, 'Hit Rolls (need 3+)');
  assert.deepEqual(diceRollView({ context: 'to_hit', threshold: '3+', rolls_raw: [1, 3, 6, 2] })!.dice.map((d) => d.tone), ['fumble', 'success', 'crit', 'fail']);
  assert.equal(diceRollView({ context: 'to_wound', threshold: '4+', rolls_raw: [4], wound_modifier_net: -1 })!.label, 'Wound Rolls (need 4+, -1 to wound)');
  assert.equal(diceRollView({ context: 'save_roll', threshold: '2+', rolls_raw: [2] })!.label, 'Save Rolls (need 2+)');
  const fnp = diceRollView({ context: 'feel_no_pain', fnp_value: 5, rolls_raw: [5, 4] })!;
  assert.equal(fnp.label, 'Feel No Pain (5+)');
  assert.deepEqual(fnp.dice.map((d) => d.tone), ['success', 'fail']);
  // the engine's charge block carries `rolls` (ChargeController maps them to rolls_raw, no threshold)
  const fromEngine = diceRollView({ context: 'charge_roll', unit_id: 'U', rolls: [6, 2], total: 8, threshold: '9+' })!;
  assert.deepEqual(fromEngine.dice.map((d) => d.value), [6, 2]);
  assert.equal(fromEngine.threshold, 0);
  assert.equal(diceRollView({ context: 'charge_roll', rolls: [3, 3], command_reroll: true, original_rolls: [1, 2] })!.label, 'Charge Roll (2D6) — re-rolled from 1, 2');
  const charge = diceRollView({ context: 'charge_roll', rolls_raw: [4, 6] })!;
  assert.equal(charge.label, 'Charge Roll (2D6)');
  assert.deepEqual(charge.dice.map((d) => d.tone), ['neutral', 'crit'], 'no threshold: blue, 6 gold');
  assert.equal(diceRollView({ context: 'advance_roll', rolls_raw: [3] })!.label, 'Advance Roll');
  assert.equal(diceRollView({ context: 'battle_shock_test', threshold: '7+', rolls_raw: [3, 2] })!.label, 'Battle Shock Test (need 7+)');
  for (const c of ['resolution_start', 'weapon_progress', 'variable_damage', 'auto_hit']) assert.equal(diceRollView({ context: c, rolls_raw: [1] }), null);
  assert.equal(diceRollView({ context: 'to_hit', rolls_raw: [] }), null);
  const rr = diceRollView({ context: 'to_hit', threshold: '3+', rolls_raw: [1, 5], rerolls: [{ original: 1, rerolled_to: 4 }] })!;
  assert.equal(rr.label, 'Hit Rolls (need 3+) — re-rolled 1→4');
  assert.deepEqual(rr.dice, [{ value: 4, rerolled: true, tone: 'success' }, { value: 5, rerolled: false, tone: 'success' }]);
  assert.equal(dieTone(4, 0), 'neutral');
});

const sc = scenarios().scenarios.find((x) => x.id === 'movement_window')!;
const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const entry = (seq: number, dice: object[]): LogEntry => ({ seq, round: 1, phase: 8, player: 1, type: 'RESOLVE_WEAPON_SEQUENCE', text: 'shot', dice: dice as never });

function hudWith(reduce: boolean) {
  const win = new Window({ width: 1440, height: 900 });
  (win as unknown as { matchMedia(q: string): { matches: boolean } }).matchMedia = (q: string) => ({ matches: reduce && q.includes('reduce') });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const log: LogEntry[] = [entry(1, [{ context: 'to_hit', threshold: '3+', rolls_raw: [6, 6] }])];
  const model = () => ({ ctx, state: sc.state, viewer: sc.viewer, log: [...log], selectedUnitId: null });
  const hud = mountHud(host as unknown as HTMLElement, model());
  return { hud, log, model, tray: hud.el.querySelector('.uk-dice-tray') as unknown as HTMLElement };
}

test('HUD: the history does not roll; a new step\'s dice roll (cycling, then settled faces and tones)', async () => {
  const { hud, log, model, tray } = hudWith(false);
  hud.update(model());
  assert.equal(tray.hidden, true, 'the dice already in the log at mount do not roll');
  log.push(entry(2, [{ context: 'to_hit', threshold: '3+', rolls_raw: [1, 3, 6] }, { context: 'to_wound', threshold: '4+', rolls_raw: [5] }]));
  hud.update(model());
  assert.equal(tray.hidden, false);
  assert.deepEqual([...tray.querySelectorAll('.uk-droll-label')].map((l) => l.textContent), ['Hit Rolls (need 3+)', 'Wound Rolls (need 4+)']);
  assert.equal(tray.querySelectorAll('.uk-rdie-rolling').length, 4, 'rolling at first');
  await new Promise((r) => setTimeout(r, 700));
  const dice = [...tray.querySelectorAll('[data-uk-die]')];
  assert.deepEqual(dice.map((d) => d.textContent), ['1', '3', '6', '5'], 'settled on the rolls');
  assert.deepEqual(dice.map((d) => [...d.classList].find((c) => /^uk-rdie-(crit|fumble|success|fail|neutral)$/.test(c))), ['uk-rdie-fumble', 'uk-rdie-success', 'uk-rdie-crit', 'uk-rdie-success']);
  hud.destroy();
});

test('HUD with prefers-reduced-motion: the results show at once (no rolling faces)', () => {
  const { hud, log, model, tray } = hudWith(true);
  log.push(entry(2, [{ context: 'charge_roll', rolls_raw: [2, 5] }]));
  hud.update(model());
  assert.equal(tray.hidden, false);
  assert.equal(tray.querySelectorAll('.uk-rdie-rolling').length, 0);
  assert.deepEqual([...tray.querySelectorAll('[data-uk-die]')].map((d) => d.textContent), ['2', '5']);
  hud.destroy();
});
