// The phone's action bar (primary-actions.ts), read from the board panel's markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { primaryActions } from '../src/primary-actions.ts';

const panel = (html: string): HTMLElement => {
  const doc = new Window().document;
  doc.body.innerHTML = `<div id="p">${html}</div>`;
  return doc.querySelector('#p') as unknown as HTMLElement;
};
const show = (html: string): string[] => primaryActions(panel(html)).actions.map((a) => `${a.tone}:${a.label}${a.disabled ? ' (off)' : ''}`);
const act = (type: string, label: string, attrs = ''): string => `<button data-ui="act" data-action-type="${type}" data-idx="0" ${attrs}>${label}</button>`;

test('a selected unit: its actions without its name, the first one the main one', () => {
  const html = `<div id="actions">${act('BEGIN_NORMAL_MOVE', 'Move Boyz')}${act('BEGIN_ADVANCE', 'Advance with Boyz')}${act('REMAIN_STATIONARY', 'Boyz remains stationary')}</div>`;
  assert.deepEqual(show(html), ['primary:Move', 'plain:Advance', 'plain:Stay still']);
});

test('a move under way: End / Undo / Reset stay in place when off, and the reason it cannot end is shown', () => {
  const v = primaryActions(panel(`<div id="unit-move"><span class="hint">2 staged</span>
    <button id="undo-model">Undo</button><button id="reset-unit">Reset unit</button><button id="end-unit-move" disabled>Finish move</button>
    <div id="end-unit-move-why">out of coherency</div></div><div id="actions">${act('REMAIN_STATIONARY', 'x')}</div>`));
  assert.deepEqual(v.actions.map((a) => a.key), ['end-unit-move', 'undo-model', 'reset-unit']);
  assert.equal(v.actions[0].disabled, true);
  assert.deepEqual([v.note, v.noteTone], ['out of coherency', 'bad']);
});

test('a unit that is done: on to the next one; while it still has something to do, that comes first', () => {
  const next = '<div id="next-unit"><button data-ui="next-unit" id="next-unit-go" data-unit="U_B">Next: Battlewagon</button></div>';
  assert.deepEqual(show(next), ['primary:Next unit']);
  assert.deepEqual(show(`<div id="actions">${act('BEGIN_NORMAL_MOVE', 'Move')}</div>${next}`), ['primary:Move', 'plain:Next unit']);
  // a unit inside a transport has no token to tap: the way to the list stays beside Next
  const inside = '<div id="move-units"><button data-ui="select" data-unit="U_C" data-status="embarked">Boyz</button></div>';
  assert.deepEqual(show(next + inside), ['primary:Next unit', 'plain:Choose a unit']);
  assert.deepEqual(show(inside), ['primary:Choose a unit']);
});

test('the bar presses the panel\'s own button', () => {
  const p = panel(`<div id="phase-actions">${act('ROLL_OFF', 'Roll off')}</div>`);
  let n = 0;
  p.querySelector('button')!.addEventListener('click', () => n++);
  primaryActions(p).actions[0].button!.click();
  assert.equal(n, 1);
});

test('placing a unit: turn, undo, cancel; the status line in finger words; Confirm comes first once every model is down', () => {
  const v = primaryActions(panel(`<div id="deploy"><div id="deploy-models"><b>Placing</b> — Models: 1/5 · click to place the next model (Q / E rotate)</div>
    <button id="deploy-rotate-left">⟲</button><button id="deploy-undo">Undo</button><button data-ui="cancel-place">Cancel</button></div>`));
  assert.deepEqual(v.actions.map((a) => a.key), ['deploy-rotate-left', 'deploy-undo', 'cancel-place:2']);
  assert.equal(v.note, 'Placing — Models: 1/5 · tap to place the next model');
  assert.equal(show('<div id="deploy"><button id="deploy-undo">Undo</button><button id="deploy-confirm">Confirm Deploy</button><button data-ui="cancel-place">Cancel</button></div>')[0], 'primary:Confirm Deploy');
});

test('a refused action\'s reason comes before anything else', () => {
  const v = primaryActions(panel('<div id="error">Formation placement is not legal here</div><div id="deploy"><div id="deploy-models">1/5</div><button data-ui="cancel-place">Cancel</button></div>'));
  assert.deepEqual([v.note, v.noteTone], ['Formation placement is not legal here', 'bad']);
});

test('nobody on the board to tap yet: the way to the list of units', () => {
  const v = primaryActions(panel('<div id="offboard-units"><button data-ui="select">Boyz</button></div>'));
  assert.deepEqual([v.actions[0].label, v.actions[0].button, v.at?.id], ['Choose a unit', null, 'offboard-units']);
});

test('a choice the bar has no room for asks for the panel; inert buttons and the board tools are never offered', () => {
  assert.equal(primaryActions(panel('<div id="AttackAssignmentDialog" data-unit="U1"></div>')).attention, 'AttackAssignmentDialog:U1');
  assert.equal(primaryActions(panel('')).attention, '');
  assert.deepEqual(show(`<div id="touch-tools"><button>+</button></div><div inert><div id="actions">${act('SELECT_SHOOTER', 'x')}</div></div>`), []);
});

test('charging and shooting say what to tap until something is picked', () => {
  const declare = (n: number): string => `<div id="charge-targets" data-count="2"><button id="declare-charge"${n ? '' : ' disabled'}>Declare charge (${n})</button></div>`;
  assert.equal(primaryActions(panel(declare(0))).note, 'Tap the units to charge');
  assert.equal(primaryActions(panel(declare(1))).note, '');
  assert.deepEqual(show(declare(0)), ['primary:Declare charge (0) (off)']);
});

test('assigning melee attacks: Fight! is the main action, the way back beside it', () => {
  assert.deepEqual(show('<div id="AttackAssignmentDialog"><button id="BestKrumpButton">Best Weapons ✨</button><button id="ConfirmButton">Fight!</button><button id="BackToSelectionButton">◀ Back — Pick Another Unit</button></div>'), ['primary:Fight!', 'plain:Best weapons', 'plain:Back']);
});

test('a picked weapon row asks for its target by name', () => {
  assert.equal(primaryActions(panel('<div id="shoot-targets" data-count="1"></div><div class="weapon-row on"><button data-ui="weapon">Slugga  ×10</button></div>')).note, 'Tap a target for Slugga');
});
