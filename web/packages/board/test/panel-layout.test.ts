// The board panel's structure (src/panel-layout.ts): the move-type switch cannot throw placed models away, the footer
// has one main button, distances read as a player reads them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { distanceHtml, inches, markMainButton, moveSwitchHtml, panelHtml } from '../src/panel-layout.ts';
import type { MoveSwitch } from '../src/panel-layout.ts';

const el = (html: string): HTMLElement => {
  const doc = new Window().document;
  doc.body.innerHTML = `<div id="p">${html}</div>`;
  return doc.querySelector('#p') as unknown as HTMLElement;
};
const offered = ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY'].map((type, idx) => ({ a: { type, actor_unit_id: 'U_GRETCHIN' }, idx }));
const base: MoveSwitch = { offered, unitId: 'U_GRETCHIN', unitName: 'Gretchin', mode: '', modeLocked: false, staged: 0, move: 6, advanceRoll: 0 };
const buttons = (s: Partial<MoveSwitch>): string[] =>
  [...el(moveSwitchHtml({ ...base, ...s })).querySelectorAll('button')].map((b) => `${b.dataset.actionType}${b.classList.contains('on') ? ' on' : ''}${(b as HTMLButtonElement).disabled ? ' off' : ''}`);

test('before the move: every way to move can be pressed, each with its distance', () => {
  assert.deepEqual(buttons({}), ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY']);
  assert.deepEqual([...el(moveSwitchHtml(base)).querySelectorAll('small')].map((x) => x.textContent), ['6"', '6" + D6', '0"']);
});

test('models placed: no move type can be pressed (a second BEGIN_NORMAL_MOVE starts over and sends every placed model back)', () => {
  assert.deepEqual(buttons({ mode: 'NORMAL', staged: 11 }), ['BEGIN_NORMAL_MOVE on off', 'BEGIN_ADVANCE off', 'REMAIN_STATIONARY off']);
  assert.match(moveSwitchHtml({ ...base, mode: 'NORMAL', staged: 11 }), /Reset the unit first/);
});

test('a mode picked with nothing placed can still be changed; one the engine locked cannot', () => {
  assert.deepEqual(buttons({ mode: 'NORMAL' }), ['BEGIN_NORMAL_MOVE on off', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY']);
  assert.deepEqual(buttons({ mode: 'ADVANCE', modeLocked: true, advanceRoll: 4 }), ['BEGIN_NORMAL_MOVE off', 'BEGIN_ADVANCE on off', 'REMAIN_STATIONARY off']);
});

test('the footer has one main button: the first that moves the step on, never a skip, an undo or a CP spend', () => {
  const main = (foot: string): string | undefined => {
    const p = el(panelHtml({ tools: [], body: ['<button data-action-type="BEGIN_ADVANCE">a</button>'], foot: [foot], dev: [] }));
    markMainButton(p);
    assert.ok(p.querySelectorAll('.bp-main').length <= 1);
    return p.querySelector('.bp-main')?.textContent ?? undefined;
  };
  assert.equal(main('<button id="undo-model">Undo</button><button id="reset-unit">Reset unit</button><button id="end-unit-move">Finish move</button>'), 'Finish move');
  assert.equal(main('<button id="undo-model">Undo</button><button id="end-unit-move" disabled>Finish move</button>'), 'Finish move', 'off, it keeps its place');
  assert.equal(main('<button data-action-type="SKIP_UNIT">Skip shooting</button>'), undefined);
  assert.equal(main('<button data-action-type="USE_EPIC_CHALLENGE">1 CP</button><button data-action-type="DECLINE_EPIC_CHALLENGE">No</button>'), undefined);
});

test('distances: no "-0.0", whole caps without decimals, the bar full when the move is spent', () => {
  assert.deepEqual([inches(-1e-9), inches(3), inches(2.5)], ['0.0', '3.0', '2.5']);
  assert.match(distanceHtml('3.0"', 6, 3), /3\.0&#34; left of 6".*width:50%/s);
  assert.match(distanceHtml('0.0"', 6, 0), /width:100%/);
});
