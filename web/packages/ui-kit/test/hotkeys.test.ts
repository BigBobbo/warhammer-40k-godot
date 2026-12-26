// Keyboard shortcuts (src/hotkeys.ts) against Godot's own sources: the binding
// table is re-read from 40k/autoloads/KeybindingManager.gd at test time (a
// drift in either is a failure), and the card follows HotkeyHelpOverlay.gd.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { HOTKEY_BINDINGS, WEB_BINDING_DEVIATIONS, hotkeyActions, hotkeyColumns, hotkeyHelpView, hotkeySections, keyDisplay, mountHotkeyHelp } from '../src/hotkeys.ts';

const GD = readFileSync(fileURLToPath(new URL('../../../../40k/autoloads/KeybindingManager.gd', import.meta.url)), 'utf8');

test("HOTKEY_BINDINGS is KeybindingManager._register_defaults: ids, names, categories, keys, modifiers, alternate keys, in order", () => {
  const body = GD.slice(GD.indexOf('func _register_defaults'), GD.indexOf('func _register('));
  const cats: Record<string, string> = { CATEGORY_CAMERA: 'Camera', CATEGORY_GAMEPLAY: 'Gameplay', CATEGORY_MODEL: 'Model', CATEGORY_PANELS: 'Panels & Overlays', CATEGORY_AI: 'AI', CATEGORY_DEBUG: 'Debug', CATEGORY_REPLAY: 'Replay Playback' };
  const gd = [...body.matchAll(/_register\("([^"]+)", "([^"]+)", (CATEGORY_\w+), KEY_(\w+)(?:, \{([^}]*)\})?(?:, KEY_(\w+))?\)/g)].map((m) => ({ id: m[1], name: m[2], category: cats[m[3]], key: m[4], mods: (m[5] ?? '').match(/\w+(?=": true)/g) ?? [], alt: m[6] ?? '' }));
  assert.equal(gd.length, 74);
  const label: Record<string, string> = { NONE: '', SPACE: 'Space', SLASH: '/', COMMA: ',', PERIOD: '.', MINUS: '-', EQUAL: '=', BRACKETLEFT: '[', BRACKETRIGHT: ']', UP: 'Up', DOWN: 'Down', LEFT: 'Left', RIGHT: 'Right', ESCAPE: 'Esc', TAB: 'Tab', ENTER: 'Enter', HOME: 'Home', END: 'End' };
  // the web's one departure (web-deviations #1): save_slot_1..5 on Alt instead of Godot's Ctrl, nothing else
  assert.deepEqual(Object.keys(WEB_BINDING_DEVIATIONS), ['save_slot_1', 'save_slot_2', 'save_slot_3', 'save_slot_4', 'save_slot_5']);
  for (const [id, [godot, web]] of Object.entries(WEB_BINDING_DEVIATIONS)) {
    assert.deepEqual(gd.find((g) => g.id === id)?.mods, Object.keys(godot ?? {}), `${id}: Godot's modifiers are still ${JSON.stringify(godot)}`);
    assert.deepEqual(web, { alt: true });
  }
  assert.deepEqual(
    HOTKEY_BINDINGS.map((b) => ({ id: b.id, name: b.name, category: b.category, key: b.key, mods: Object.keys(b.mods ?? {}), alt: b.alt ?? '' })),
    gd.map((g) => ({ ...g, key: label[g.key] ?? g.key, mods: WEB_BINDING_DEVIATIONS[g.id] ? Object.keys(WEB_BINDING_DEVIATIONS[g.id][1] ?? {}) : g.mods, alt: g.alt === '' ? '' : (label[g.alt] ?? g.alt) })),
  );
});

test('keyDisplay is get_key_display_name ("Ctrl+Shift+K", " / alt")', () => {
  const by = (id: string) => HOTKEY_BINDINGS.find((b) => b.id === id);
  assert.equal(keyDisplay(by('camera_pan_up')), 'W / Up');
  assert.equal(keyDisplay(by('fit_view_selection')), 'Shift+F');
  assert.equal(keyDisplay(by('undo_deployment')), 'Ctrl+Z');
  assert.equal(keyDisplay(by('hotkey_help')), 'Shift+/');
  assert.equal(keyDisplay(by('shoot_confirm_targets')), 'Space / Enter');
  assert.equal(keyDisplay(by('ai_export_log')), 'F10');
  assert.equal(keyDisplay(undefined), '???');
});

test('the card: Universal & Mouse first, curated sections, catch-all by category; every binding rendered; 79 bound + 3 unbound rows', () => {
  const v = hotkeyHelpView();
  assert.deepEqual(v.sections.map((s) => s.title), ['Universal & Mouse', 'Camera & View', 'Board & Measuring', 'Model & Deployment', 'Phase Actions', 'Panels & Overlays', 'AI', 'Replay Playback', 'Save & Load', 'Debug']);
  assert.deepEqual(v.missingActionIds, []);
  assert.equal(v.rowCount, 8 + 74);
  assert.deepEqual(v.sections.flatMap((s) => s.rows).filter((r) => r.unbound).map((r) => [r.actionId, r.keys]), [['focus_p2_zone', 'Unbound'], ['weapon_range_panel', 'Unbound'], ['toggle_reserves_tray', 'Unbound']]);
  assert.equal(v.bound, 79, 'HotkeyHelpOverlay.gd:33-35: "it fits all 79 rows"');
  // Catch-all: Gameplay leftovers land in Board & Measuring after the curated rows (registration order).
  const board = hotkeySections().find((s) => s.title === 'Board & Measuring')!;
  assert.deepEqual(board.rows.slice(11).map((r) => r.actionId), ['los_vision_map']);
  assert.ok(v.shortcutsText.startsWith('[Universal & Mouse]\n  Enter — Advance phase / confirm action'));
  assert.ok(v.shortcutsText.includes('  Shift+/ — Show / hide this card'), 'DESC_OVERRIDES');
  assert.equal(v.closeKey, 'Shift+/');
});

test('hotkeyActions is matches_action: strict modifiers (also for the alternate key); unbound never matches', () => {
  const ev = (code: string, key: string, m: { shift?: boolean; ctrl?: boolean } = {}) => ({ code, key, shiftKey: !!m.shift, ctrlKey: !!m.ctrl, altKey: false, metaKey: false });
  assert.deepEqual(hotkeyActions(ev('Slash', '?', { shift: true })), ['shortcut_overlay', 'hotkey_help']);
  assert.deepEqual(hotkeyActions(ev('KeyF', 'f')), ['fit_view_board']);
  assert.deepEqual(hotkeyActions(ev('KeyF', 'F', { shift: true })), ['fit_view_selection']);
  assert.deepEqual(hotkeyActions(ev('ArrowUp', 'ArrowUp')), ['camera_pan_up']);
  assert.deepEqual(hotkeyActions(ev('ArrowUp', 'ArrowUp', { shift: true })), []);
  assert.deepEqual(hotkeyActions(ev('KeyZ', 'z', { ctrl: true })), ['undo_deployment']);
  assert.deepEqual(hotkeyActions(ev('Space', ' ')), ['shoot_confirm_targets', 'ai_step_continue', 'replay_play_pause']);
});

test('mountHotkeyHelp: hidden; Shift+/ opens, Esc closes, "?" toggles, × closes; columns by viewport width', () => {
  assert.deepEqual([1920, 1440, 1000, 390].map(hotkeyColumns), [4, 3, 2, 1]);
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const help = mountHotkeyHelp(host);
  assert.equal(help.isOpen(), false);
  const key = (init: Record<string, unknown>) => win.document.dispatchEvent(new win.KeyboardEvent('keydown', init as never) as never);
  key({ code: 'Slash', key: '?', shiftKey: true });
  assert.equal(help.isOpen(), true);
  assert.equal(help.el.querySelectorAll('[data-uk-hk-action]').length, 74);
  assert.equal(help.el.querySelectorAll('.uk-hk-row').length, 82);
  assert.match(help.el.textContent ?? '', /KEYBOARD SHORTCUTS/);
  assert.match(help.el.textContent ?? '', /79 SHORTCUTS/);
  assert.match((help.el.querySelector('.uk-hk-cols') as unknown as HTMLElement).getAttribute('style') ?? '', /column-count:3/);
  key({ code: 'Escape', key: 'Escape' });
  assert.equal(help.isOpen(), false);
  key({ code: 'Slash', key: '?', shiftKey: true });
  (help.el.querySelector('[data-uk-hk-close]') as unknown as HTMLElement).click();
  assert.equal(help.isOpen(), false);
  help.destroy();
  key({ code: 'Slash', key: '?', shiftKey: true });
  assert.equal(host.querySelector('.uk-hotkey-help'), null);
});
