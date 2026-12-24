// Settings (src/settings.ts) against Godot's sources: SettingsService.gd's
// defaults and every label / option / help text of SettingsMenu.gd are re-read
// at test time; key rebinding follows KeybindingManager / SettingsMenu capture.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { HOTKEY_BINDINGS, keyDisplay } from '../src/hotkeys.ts';
import { SETTINGS_DEFAULTS, SETTINGS_TABS, findConflict, formatSlider, mountSettings, rebind, resetBinding } from '../src/settings.ts';
import type { SettingsValues } from '../src/settings.ts';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../../../../40k/${p}`, import.meta.url)), 'utf8');
const SERVICE = src('autoloads/SettingsService.gd');
const MENU = src('scripts/SettingsMenu.gd');
const gdString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

test('SETTINGS_DEFAULTS are SettingsService.gd member defaults', () => {
  for (const [k, v] of Object.entries(SETTINGS_DEFAULTS)) {
    const m = SERVICE.match(new RegExp(`^var ${k}: \\w+ = ([^#\\n]+)`, 'm'));
    assert.ok(m, `${k} declared in SettingsService.gd`);
    const raw = m[1].trim();
    const gd = raw === 'true' ? true : raw === 'false' ? false : raw.startsWith('"') ? raw.slice(1, -1) : Number(raw);
    assert.equal(v, gd, k);
  }
});

test("every header / label / option / help text is SettingsMenu.gd's own string; the web build has no Display section", () => {
  const texts = SETTINGS_TABS.flatMap((t) => [t.name, ...t.items.flatMap((it) => ('text' in it ? [it.text] : 'label' in it ? [it.label, ...('options' in it ? it.options.map((o) => o[1]) : [])] : 'action' in it ? [it.action, it.keys] : []))]);
  for (const s of texts) assert.ok(MENU.includes(gdString(s)), `"${s}" in SettingsMenu.gd`);
  for (const t of ['Reset All Defaults', 'Return to Main Menu', 'Save / Load', 'Close', 'Press a key...', 'SETTINGS', 'Reset']) assert.ok(MENU.includes(gdString(t)), t);
  assert.ok(MENU.includes('if not OS.has_feature("web"):\n\t\t_add_section_header(visual_content, "Display")'), 'Display is not built on web');
  assert.ok(!texts.includes('Display') && !texts.includes('Controller'));
});

test('slider labels: "%d%%", "%.1fx", "%.2fx", rounded "%d%%"', () => {
  assert.equal(formatSlider('pct', 0.7), '70%');
  assert.equal(formatSlider('pct', 0.05), '5%');
  assert.equal(formatSlider('x1', 1), '1.0x');
  assert.equal(formatSlider('x2', 0.25), '0.25x');
  assert.equal(formatSlider('pct_round', 0.4), '40%');
});

test('rebind = find_conflict + set_binding: the conflict loses its primary key (its alternate stays), the target keeps its alternate key', () => {
  const k = (key: string, m: Partial<{ shift: boolean; ctrl: boolean }> = {}) => ({ key, shift: !!m.shift, ctrl: !!m.ctrl, alt: false, meta: false });
  assert.equal(findConflict(HOTKEY_BINDINGS, 'toggle_army_panel', k('Z', { ctrl: true })), 'undo_deployment');
  const r = rebind(HOTKEY_BINDINGS, 'camera_pan_down', k('Q'));
  assert.equal(r.cleared, 'rotate_left');
  const by = (id: string) => r.bindings.find((b) => b.id === id);
  assert.equal(keyDisplay(by('camera_pan_down')), 'Q / Down', 'alternate key kept');
  assert.equal(keyDisplay(by('rotate_left')), 'None');
  assert.equal(by('rotate_left')!.key, '', 'unbound now');
  assert.equal(keyDisplay(resetBinding(r.bindings, 'rotate_left').find((b) => b.id === 'rotate_left')), 'Q');
  assert.deepEqual(resetBinding(r.bindings), [...HOTKEY_BINDINGS]);
  const shift = rebind(HOTKEY_BINDINGS, 'toggle_army_panel', k('U', { shift: true }));
  assert.equal(shift.cleared, '');
  assert.equal(keyDisplay(shift.bindings.find((b) => b.id === 'toggle_army_panel')), 'Shift+U');
});

test('mountSettings: tabs, sliders / checkboxes / dropdowns emit the new values, key capture (Esc cancels, bare modifiers ignored), Reset, in-game buttons, Esc closes', () => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const changes: Array<[keyof SettingsValues, unknown]> = [];
  const bindChanges: string[][] = [];
  const calls: string[] = [];
  const s = mountSettings(host, { inGame: true, values: { music_volume: 0.5 } }, {
    onChange: (v, key) => changes.push([key, v[key]]),
    onBindingsChange: (_b, ids) => bindChanges.push(ids),
    onClose: () => calls.push('close'),
    onReturnToMenu: () => calls.push('menu'),
    onSaveLoad: () => calls.push('saveload'),
  });
  const q = (sel: string) => s.el.querySelector(sel) as unknown as HTMLElement;
  assert.deepEqual([...s.el.querySelectorAll('[data-uk-set-tab]')].map((b) => b.textContent), ['Audio', 'Visual', 'Gameplay', 'Controls']);
  assert.equal(q('[data-uk-set-val="music_volume"]').textContent, '50%');
  const slider = q('[data-uk-set="master_volume"]') as unknown as HTMLInputElement;
  slider.value = '0.35';
  slider.dispatchEvent(new win.Event('input', { bubbles: true }) as never);
  assert.equal(q('[data-uk-set-val="master_volume"]').textContent, '35%');
  const mute = q('[data-uk-set="audio_muted"]') as unknown as HTMLInputElement;
  mute.checked = true;
  mute.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  q('[data-uk-set-tab="Visual"]').click();
  const cb = q('[data-uk-set="colorblind_mode"]') as unknown as HTMLSelectElement;
  cb.value = 'tritanopia';
  cb.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.deepEqual(changes, [['master_volume', 0.35], ['audio_muted', true], ['colorblind_mode', 'tritanopia']]);
  assert.equal(s.values().colorblind_mode, 'tritanopia');
  // Controls: every binding has a row; capture Q for Pan Down.
  q('[data-uk-set-tab="Controls"]').click();
  assert.equal(s.el.querySelectorAll('[data-uk-bind]').length, 74);
  q('[data-uk-bind-key="camera_pan_down"]').click();
  assert.equal(q('[data-uk-bind-key="camera_pan_down"]').textContent, 'Press a key...');
  const key = (init: Record<string, unknown>) => win.document.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, ...init } as never) as never);
  key({ key: 'Shift', code: 'ShiftLeft', shiftKey: true });
  assert.equal(q('[data-uk-bind-key="camera_pan_down"]').textContent, 'Press a key...', 'bare modifier ignored');
  key({ key: 'q', code: 'KeyQ' });
  assert.equal(q('[data-uk-bind-key="camera_pan_down"]').textContent, 'Q / Down');
  assert.equal(q('[data-uk-bind-key="rotate_left"]').textContent, 'None');
  assert.deepEqual(bindChanges.at(-1), ['rotate_left', 'camera_pan_down']);
  q('[data-uk-bind-key="zoom_in"]').click();
  key({ key: 'Escape', code: 'Escape' });
  assert.equal(q('[data-uk-bind-key="zoom_in"]').textContent, '=', 'Escape cancels the capture');
  assert.deepEqual(calls, [], 'the cancelling Escape does not close the menu');
  q('[data-uk-set-reset-all]').click();
  assert.equal(q('[data-uk-bind-key="rotate_left"]').textContent, 'Q');
  q('[data-uk-set-menu]').click();
  q('[data-uk-set-saveload]').click();
  q('[data-uk-set-close]').click();
  key({ key: 'Escape', code: 'Escape' });
  assert.deepEqual(calls, ['menu', 'saveload', 'close', 'close']);
  s.destroy();
  const out = mountSettings(host, {});
  assert.equal(out.el.querySelector('[data-uk-set-menu]'), null, 'no Return to Main Menu outside a game');
  out.destroy();
  // A host without an in-game save / load (the web game: games resume from the menu) turns the button off.
  const noSl = mountSettings(host, { inGame: true, saveLoad: false });
  assert.ok(noSl.el.querySelector('[data-uk-set-menu]'), 'Return to Main Menu stays');
  assert.equal(noSl.el.querySelector('[data-uk-set-saveload]'), null);
  noSl.destroy();
});
