// GODOT DEFECT Y5-UI-V (ui-kit hotkeys.ts gameBindings): Godot binds V to rotate_board and toggle_vp_timeline and the timeline wins,
// so no key turns the board. Faithful: rotate_board unbound; fixed: Shift+V. A player's own rotate_board key stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GODOT_DEFECT_IDS } from '@w40k/engine/engine';
import { HOTKEY_BINDINGS, gameBindings, hotkeyActions } from '../src/hotkeys.ts';

const faithful = { settings: {} } as never;
const fixed = { settings: { godotDefects: new Set(GODOT_DEFECT_IDS.filter((id) => id !== 'Y5-UI-V')) } } as never;
const rot = (list: ReturnType<typeof gameBindings>) => list.find((b) => b.id === 'rotate_board')!;
const key = (k: string, shift = false) => ({ code: `Key${k}`, key: shift ? k : k.toLowerCase(), shiftKey: shift, ctrlKey: false, altKey: false, metaKey: false });

test('faithful (Godot): V is only the VP Timeline; rotate_board has no key', () => {
  const b = gameBindings(faithful);
  assert.equal(rot(b).key, '');
  assert.deepEqual(hotkeyActions(key('V'), b).filter((a) => a === 'rotate_board' || a === 'toggle_vp_timeline'), ['toggle_vp_timeline']);
  assert.equal(b.length, HOTKEY_BINDINGS.length, 'every other binding as is');
});

test('fixed: rotate_board on Shift+V; plain V stays the VP Timeline', () => {
  const b = gameBindings(fixed);
  assert.deepEqual({ key: rot(b).key, mods: rot(b).mods }, { key: 'V', mods: { shift: true } });
  assert.ok(hotkeyActions(key('V', true), b).includes('rotate_board'), 'Shift+V turns the board');
  assert.ok(!hotkeyActions(key('V'), b).includes('rotate_board'), 'V alone does not');
});

test("a player's own rotate_board key is kept in both profiles", () => {
  const mine = HOTKEY_BINDINGS.map((x) => (x.id === 'rotate_board' ? { ...x, key: 'O' } : x));
  assert.equal(rot(gameBindings(faithful, mine)).key, 'O');
  assert.equal(rot(gameBindings(fixed, mine)).key, 'O');
});
