// Settings reach the game (W12-1/2): the board's values, its key table and the rules' EngineSettings from the stored
// settings, and what a mounted board is told at mount and after a Settings change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOTKEY_BINDINGS } from '@w40k/ui-kit';
import type { HotkeyBinding } from '@w40k/ui-kit';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import type { Settings } from '../src/core/settings.ts';
import { applySettingsToBoard, autosaveHere, autosaveOn, bindingsOf, boardSettingsOf, engineSettingsOf, uiScaleOf } from '../src/core/applied-settings.ts';

const withGodot = (godot: Settings['godot'], extra: Partial<Settings> = {}): Settings => ({ ...structuredClone(DEFAULT_SETTINGS), godot, ...extra });

test('defaults are Godot SettingsService defaults: grass, scatter on, clamps on, LoS out-of-range on, cover labels off, letter / ring tokens, no colourblind badge, speed 1', () => {
  assert.deepEqual(boardSettingsOf(DEFAULT_SETTINGS), { boardStyle: 'grass', scatter: true, coverLabels: false, dragClamp: true, placementClamp: true, losCheckOutOfRange: true, unitStyle: 'letter', unitColorMode: 'ring', colorblind: false, animationSpeed: 1 });
  assert.equal(uiScaleOf(DEFAULT_SETTINGS), 1);
  assert.equal(autosaveOn(DEFAULT_SETTINGS), true);
  assert.deepEqual(engineSettingsOf(DEFAULT_SETTINGS, 'hotseat'), { autoAllocateWounds: false, disableVehicleCollision: false });
  assert.equal(bindingsOf(DEFAULT_SETTINGS), HOTKEY_BINDINGS);
});

test('each changed SettingsService value reaches the board / rules', () => {
  const s = withGodot({ board_style: 'desert', show_terrain_scatter: false, drag_clamp_to_max_range: false, placement_clamp_to_exclusion: false, los_debug_check_out_of_range: false, auto_allocate_wounds: true, disable_vehicle_collision: true, unit_visual_style: 'classic', unit_color_display_mode: 'full', colorblind_mode: 'deuteranopia', animation_speed: 2.5, ui_scale: 1.5, autosave_on_phase_start: false }, { coverLabels: true });
  assert.deepEqual(boardSettingsOf(s), { boardStyle: 'desert', scatter: false, coverLabels: true, dragClamp: false, placementClamp: false, losCheckOutOfRange: false, unitStyle: 'classic', unitColorMode: 'full', colorblind: true, animationSpeed: 2.5 });
  assert.equal(uiScaleOf(s), 1.5);
  assert.equal(autosaveOn(s), false);
  for (const mode of ['hotseat', 'vs_ai', 'watch', 'host'] as const) assert.deepEqual(engineSettingsOf(s, mode), { autoAllocateWounds: true, disableVehicleCollision: true }, mode);
  // an online guest plays the host's room: its own rules settings do not apply
  assert.deepEqual(engineSettingsOf(s, 'join'), { autoAllocateWounds: false, disableVehicleCollision: false });
});

test('an unknown board_style falls back to grass; every dropdown value is kept', () => {
  assert.equal(boardSettingsOf(withGodot({ board_style: 'lava' })).boardStyle, 'grass');
  for (const v of ['grass', 'mud', 'desert', 'stone', 'felt', 'tilepack', 'none']) assert.equal(boardSettingsOf(withGodot({ board_style: v })).boardStyle, v);
});

test('a rebound key table reaches the board; the board gets every setting in one call', () => {
  const rebound: HotkeyBinding[] = HOTKEY_BINDINGS.map((b) => (b.id === 'los_debug' ? { ...b, key: 'O' } : { ...b }));
  const s = withGodot({ board_style: 'stone' }, { bindings: rebound });
  const calls: string[] = [];
  let got: readonly HotkeyBinding[] = [];
  applySettingsToBoard({ setBoardSettings: (b) => calls.push(`settings:${b.boardStyle}:${b.scatter}`), setBindings: (b) => { got = b; calls.push(`bindings:${b.length}`); } }, s);
  assert.deepEqual(calls, ['settings:stone:true', `bindings:${HOTKEY_BINDINGS.length}`]);
  assert.equal(got.find((b) => b.id === 'los_debug')?.key, 'O');
  // a board with only the cover-label switch (older build) still gets that
  let cover: boolean | null = null;
  applySettingsToBoard({ setCoverLabels: (on) => (cover = on) }, withGodot({}, { coverLabels: true }));
  assert.equal(cover, true);
});

test('W12-B: every Unit Style / Unit Color / Colorblind value; ui_scale and animation_speed clamp to the sliders\' ranges', () => {
  for (const v of ['letter', 'enhanced', 'style_a', 'style_b', 'classic']) assert.equal(boardSettingsOf(withGodot({ unit_visual_style: v })).unitStyle, v);
  assert.equal(boardSettingsOf(withGodot({ unit_visual_style: 'retro' })).unitStyle, 'letter');
  assert.equal(boardSettingsOf(withGodot({ unit_color_display_mode: 'full' })).unitColorMode, 'full');
  assert.equal(boardSettingsOf(withGodot({ unit_color_display_mode: 'odd' })).unitColorMode, 'ring');
  for (const [v, on] of [['none', false], ['protanopia', true], ['deuteranopia', true], ['tritanopia', true]] as const) assert.equal(boardSettingsOf(withGodot({ colorblind_mode: v })).colorblind, on, v);
  // SettingsService.set_ui_scale clamps 0.5-2.0, set_animation_speed 0.25-3.0
  assert.deepEqual([0.2, 0.5, 1.3, 2, 9].map((v) => uiScaleOf(withGodot({ ui_scale: v }))), [0.5, 0.5, 1.3, 2, 2]);
  assert.deepEqual([0.1, 0.25, 1.75, 3, 9].map((v) => boardSettingsOf(withGodot({ animation_speed: v })).animationSpeed), [0.25, 0.25, 1.75, 3, 3]);
});

test('W12-B: the phase-start autosave — a local game always saves; online, only the client whose turn it is', () => {
  for (const mode of ['hotseat', 'vs_ai', 'watch'] as const) assert.deepEqual([autosaveHere(mode, 1, 1), autosaveHere(mode, 1, 2)], [true, true], mode);
  for (const mode of ['host', 'join'] as const) assert.deepEqual([autosaveHere(mode, 1, 1), autosaveHere(mode, 1, 2), autosaveHere(mode, 2, 2)], [true, false, true], mode);
});
