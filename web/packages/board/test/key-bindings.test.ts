// Row 75 (Z2 gap sweep): the board's keys go through KeybindingManager bindings (Godot's defaults, rebindable).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOTKEY_BINDINGS } from '@w40k/ui-kit';
import { BOARD_KEY_ACTIONS, BoardKeys, keyLabel } from '../src/key-bindings.ts';
import type { KeyEv } from '../src/key-bindings.ts';

const ev = (code: string, key: string, mods: Partial<Pick<KeyEv, 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>> = {}): KeyEv => ({ code, key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

test('every board action is one of KeybindingManager\'s, bound by default', () => {
  const ids = new Set(HOTKEY_BINDINGS.map((b) => b.id));
  for (const id of BOARD_KEY_ACTIONS) assert.ok(ids.has(id), id);
});

test('Godot\'s defaults: B roster, N labels, Z zones, W / Up pan up, = zoom (Shift+= too), Shift+F selection vs F board', () => {
  const k = new BoardKeys();
  assert.ok(k.is(ev('KeyB', 'b'), 'toggle_roster_strip'));
  assert.ok(k.is(ev('KeyN', 'n'), 'toggle_unit_labels'));
  assert.ok(k.is(ev('KeyZ', 'z'), 'toggle_deploy_zones'));
  assert.equal(k.pan(ev('KeyW', 'w')), 'up');
  assert.equal(k.pan(ev('ArrowUp', 'ArrowUp')), 'up');
  assert.equal(k.pan(ev('KeyW', 'W', { shiftKey: true })), 'up', 'pan ignores Shift');
  assert.ok(k.is(ev('Equal', '+', { shiftKey: true }), 'zoom_in'));
  assert.ok(k.is(ev('KeyF', 'F', { shiftKey: true }), 'fit_view_selection'));
  assert.ok(!k.is(ev('KeyF', 'f'), 'fit_view_selection'), 'Shift+F needs Shift');
  assert.ok(k.is(ev('KeyA', 'a', { ctrlKey: true }), 'select_all'));
  assert.ok(k.is(ev('KeyA', 'a', { metaKey: true }), 'select_all'), 'Cmd on a Mac');
  assert.ok(!k.is(ev('KeyA', 'a'), 'select_all'));
  assert.ok(k.is(ev('KeyZ', 'z', { ctrlKey: true }), 'undo_deployment'));
  assert.ok(!k.is(ev('KeyZ', 'z', { ctrlKey: true, shiftKey: true }), 'undo_deployment'), 'exact modifiers');
  assert.ok(k.is(ev('Space', ' '), 'shoot_confirm_targets') && k.is(ev('Enter', 'Enter'), 'shoot_confirm_targets'), 'Space, alternate Enter');
});

test('a rebound key works and the old one stops; other actions keep their defaults', () => {
  const k = new BoardKeys([{ id: 'toggle_roster_strip', name: 'Toggle Roster Strip', category: 'Panels & Overlays', key: 'O' }, { id: 'camera_pan_up', name: 'Pan Up', category: 'Camera', key: 'I', alt: '' }]);
  assert.ok(k.is(ev('KeyO', 'o'), 'toggle_roster_strip'), 'O now opens the roster strip');
  assert.ok(!k.is(ev('KeyB', 'b'), 'toggle_roster_strip'), 'B no longer does');
  assert.equal(k.pan(ev('KeyI', 'i')), 'up');
  assert.equal(k.pan(ev('ArrowUp', 'ArrowUp')), undefined, 'the alternate cleared too');
  assert.ok(k.is(ev('KeyN', 'n'), 'toggle_unit_labels'), 'N unchanged');
  // a partial binding (only the key) keeps the default's other fields; a modifier binding needs its modifier
  const k2 = new BoardKeys([{ id: 'fit_view_selection', name: '', category: '', key: 'G', mods: { ctrl: true } }]);
  assert.ok(k2.is(ev('KeyG', 'g', { ctrlKey: true }), 'fit_view_selection'));
  assert.ok(!k2.is(ev('KeyG', 'g'), 'fit_view_selection'));
  // unbound never matches
  assert.ok(!new BoardKeys([{ id: 'toggle_deploy_zones', name: '', category: '', key: '' }]).is(ev('KeyZ', 'z'), 'toggle_deploy_zones'));
});

test('keyLabel: KeyboardEvent.code first, else the key', () => {
  assert.equal(keyLabel({ code: 'KeyQ', key: 'q' }), 'Q');
  assert.equal(keyLabel({ code: '', key: 'ArrowLeft' }), 'Left');
  assert.equal(keyLabel({ code: '', key: ' ' }), 'Space');
  assert.equal(keyLabel({ code: '', key: 'x' }), 'X');
});
