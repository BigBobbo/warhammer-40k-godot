// Settings (session Z3b, for Y5): SettingsMenu.gd as a schema — the tabs, section
// headers, rows and help texts Godot builds (SettingsMenu.gd:132-500), the
// SettingsService defaults (autoloads/SettingsService.gd), the slider value labels
// (_update_*_label), and Controls' key rebinding (_unhandled_input capture,
// KeybindingManager.find_conflict / set_binding / reset_binding / reset_all).
//
// As Godot's WEB build: no Display section (window mode / size / V-Sync) and no
// Quit to Desktop (OS.has_feature("web")). Not here: the Controller tab and
// Input Mode (gamepad is out of Phase 5). Persistence is the host's (Y1):
// onChange / onBindingsChange hand over the new values.
//
//   mountSettings(host, { values, bindings, inGame: true }, { onChange, onBindingsChange, onClose, onReturnToMenu, onSaveLoad })

import { HOTKEY_BINDINGS, HOTKEY_CATEGORIES, keyDisplay, keyLabelOfEvent } from './hotkeys.ts';
import type { HotkeyBinding } from './hotkeys.ts';
import { esc } from './model.ts';

export interface SettingsValues {
  master_volume: number;
  music_volume: number;
  sfx_volume: number;
  audio_muted: boolean;
  board_style: string;
  ruins_style: string;
  unit_visual_style: string;
  unit_color_display_mode: string;
  ui_scale: number;
  animation_speed: number;
  colorblind_mode: string;
  terrain_debug_labels: boolean;
  show_terrain_scatter: boolean;
  show_terrain_cover_labels: boolean;
  los_debug_check_out_of_range: boolean;
  auto_allocate_wounds: boolean;
  hotseat_handoff_enabled: boolean;
  tutorial_language: string;
  disable_vehicle_collision: boolean;
  autosave_on_phase_start: boolean;
  drag_clamp_to_max_range: boolean;
  placement_clamp_to_exclusion: boolean;
  menu_scroll_speed: number;
}

/** SettingsService.gd member defaults. */
export const SETTINGS_DEFAULTS: Readonly<SettingsValues> = Object.freeze({
  master_volume: 1.0,
  music_volume: 0.7,
  sfx_volume: 1.0,
  audio_muted: false,
  board_style: 'grass',
  ruins_style: 'concrete',
  unit_visual_style: 'letter',
  unit_color_display_mode: 'ring',
  ui_scale: 1.0,
  animation_speed: 1.0,
  colorblind_mode: 'none',
  terrain_debug_labels: false,
  show_terrain_scatter: true,
  show_terrain_cover_labels: false,
  los_debug_check_out_of_range: true,
  auto_allocate_wounds: false,
  hotseat_handoff_enabled: true,
  tutorial_language: 'standard',
  disable_vehicle_collision: false,
  autosave_on_phase_start: true,
  drag_clamp_to_max_range: true,
  placement_clamp_to_exclusion: true,
  menu_scroll_speed: 0.4,
});

type Key = keyof SettingsValues;
/** The slider value labels: _update_volume_label "%d%%", _update_scale_label "%.1fx", _update_speed_label "%.2fx", _update_scroll_speed_label "%d%%" (rounded). */
export type SliderFormat = 'pct' | 'x1' | 'x2' | 'pct_round';
export type SettingsItem =
  | { kind: 'header'; text: string }
  | { kind: 'slider'; key: Key; label: string; min: number; max: number; step: number; format: SliderFormat }
  | { kind: 'check'; key: Key; label: string }
  | { kind: 'dropdown'; key: Key; label: string; options: readonly (readonly [string, string])[] }
  | { kind: 'help'; text: string }
  | { kind: 'bindings' }
  | { kind: 'mouse_info'; action: string; keys: string }
  | { kind: 'reset_bindings' };

export function formatSlider(format: SliderFormat, v: number): string {
  switch (format) {
    case 'pct':
      return `${Math.trunc(v * 100 + 1e-9)}%`;
    case 'x1':
      return `${v.toFixed(1)}x`;
    case 'x2':
      return `${v.toFixed(2)}x`;
    case 'pct_round':
      return `${Math.round(v * 100)}%`;
  }
}

/** SettingsMenu._build_ui / _build_controls_tab, web build, without the Controller tab. */
export const SETTINGS_TABS: readonly { name: string; items: readonly SettingsItem[] }[] = [
  {
    name: 'Audio',
    items: [
      { kind: 'header', text: 'Audio' },
      { kind: 'slider', key: 'master_volume', label: 'Master Volume:', min: 0, max: 1, step: 0.05, format: 'pct' },
      { kind: 'slider', key: 'music_volume', label: 'Music Volume:', min: 0, max: 1, step: 0.05, format: 'pct' },
      { kind: 'slider', key: 'sfx_volume', label: 'SFX Volume:', min: 0, max: 1, step: 0.05, format: 'pct' },
      { kind: 'check', key: 'audio_muted', label: 'Mute All Audio' },
    ],
  },
  {
    name: 'Visual',
    items: [
      { kind: 'header', text: 'Visual' },
      { kind: 'dropdown', key: 'board_style', label: 'Board Texture:', options: [['grass', 'Grass'], ['mud', 'Mud'], ['desert', 'Desert'], ['stone', 'Stone'], ['felt', 'Felt'], ['tilepack', 'Tilepack'], ['none', 'None (Solid)']] },
      { kind: 'dropdown', key: 'ruins_style', label: 'Ruins Texture:', options: [['concrete', 'Concrete'], ['marble', 'Marble'], ['brick', 'Brick'], ['weathered_stone', 'Weathered Stone'], ['none', 'None (Solid)']] },
      { kind: 'dropdown', key: 'unit_visual_style', label: 'Unit Style:', options: [['letter', 'Letter (Default)'], ['enhanced', 'Enhanced'], ['style_a', 'Silhouettes'], ['style_b', 'Faction Glyphs'], ['classic', 'Classic']] },
      { kind: 'dropdown', key: 'unit_color_display_mode', label: 'Unit Color:', options: [['full', 'Full Base'], ['ring', 'Ring Only']] },
      { kind: 'slider', key: 'ui_scale', label: 'UI Scale:', min: 0.5, max: 2.0, step: 0.1, format: 'x1' },
      { kind: 'slider', key: 'animation_speed', label: 'Animation Speed:', min: 0.25, max: 3.0, step: 0.25, format: 'x2' },
      { kind: 'dropdown', key: 'colorblind_mode', label: 'Colorblind Mode:', options: [['none', 'None'], ['protanopia', 'Protanopia (Red-Green)'], ['deuteranopia', 'Deuteranopia (Green-Red)'], ['tritanopia', 'Tritanopia (Blue-Yellow)']] },
      { kind: 'check', key: 'terrain_debug_labels', label: 'Terrain Debug Labels (internal ids + LoS badges)' },
      { kind: 'check', key: 'show_terrain_scatter', label: 'Terrain Scatter Props (crates, sandbags, trees)' },
      { kind: 'check', key: 'show_terrain_cover_labels', label: 'Terrain Cover Labels (LB / +2 / +1 chips on terrain)' },
      { kind: 'help', text: 'A shield at the centre of each terrain piece shows its category: +1 = exposed (Infantry, Beasts and Swarms inside it get cover), +2 = light (cover, and no line of sight can be drawn across it), LB = dense (as light, and its solid walls block line of sight).' },
      { kind: 'check', key: 'los_debug_check_out_of_range', label: 'LoS Debug: include units out of weapon range' },
      { kind: 'help', text: 'Affects the line-of-sight overlay (hold L). On by default: enemies no weapon in the selected unit could reach are still checked and drawn dashed amber, labelled "is out of range" — that is what explains a squad you can plainly see but cannot select. Turn it off to skip them entirely, for a quieter board and a faster overlay on a crowded one.' },
    ],
  },
  {
    name: 'Gameplay',
    items: [
      { kind: 'header', text: 'Wound Allocation' },
      { kind: 'check', key: 'auto_allocate_wounds', label: 'Computer allocates wounds (auto-remove models)' },
      { kind: 'help', text: 'When enabled, the computer chooses which wounded models are removed instead of asking you to click each one. The defending player normally makes this choice.' },
      { kind: 'header', text: 'Play and Pass (local 2-player)' },
      { kind: 'check', key: 'hotseat_handoff_enabled', label: 'Show "Pass the device" screen between player turns' },
      { kind: 'help', text: 'On by default. In local Human-vs-Human games, hides the board and asks the next player to take the controls at each turn change (and before secret battle-formation picks). Has no effect in online or vs-AI games.' },
      { kind: 'header', text: 'Tutorial' },
      { kind: 'dropdown', key: 'tutorial_language', label: 'Tutorial Language', options: [['standard', 'Plain English'], ['orky', 'Orky (Da Boss)']] },
      { kind: 'help', text: "How the tutorial instructor talks. Plain English (default) keeps the lessons easy to follow; Orky is Da Boss's own dialect for the full greenskin experience. Applies immediately, mid-lesson too." },
      { kind: 'header', text: 'Model Collision' },
      { kind: 'check', key: 'disable_vehicle_collision', label: 'Ignore collisions for VEHICLE models (Stompa, Knights, tanks)' },
      { kind: 'help', text: 'Off by default. Huge bases — a Stompa is 280x210mm — often have nowhere legal to stand: every spot clips a neighbouring base or a ruin, so the model cannot be deployed, moved, charged or piled in at all. Turn this on and the game stops rejecting a position because a VEHICLE base overlaps another model or terrain, in every phase. Board edges, move distances, engagement range and all other rules still apply.' },
      { kind: 'header', text: 'Auto-Save' },
      { kind: 'check', key: 'autosave_on_phase_start', label: 'Auto-save at the start of each phase' },
      { kind: 'help', text: 'On by default. Saves the game automatically at the start of every phase, named after the two armies and the phase that is starting (e.g. "Space Marines vs Orks - Movement"). Works in the browser build on itch.io too.' },
    ],
  },
  {
    name: 'Controls',
    items: [
      { kind: 'bindings' },
      { kind: 'header', text: 'Mouse' },
      { kind: 'mouse_info', action: 'Zoom In / Out', keys: 'Mouse Wheel' },
      { kind: 'check', key: 'drag_clamp_to_max_range', label: 'Stop model drags at their maximum move range' },
      { kind: 'help', text: 'On: dragging a model further than it can move holds it on its green range circle, so you drag roughly the right direction and it takes the full legal distance. Off: the drag follows the cursor past the circle and the over-range drop is rejected. Controller carries are always clamped.' },
      { kind: 'check', key: 'placement_clamp_to_exclusion', label: 'Hold Deep Strike placement outside the 9" exclusion zone' },
      { kind: 'help', text: 'On: aiming a Deep Strike / Reserves / Infiltrators drop inside the 9" enemy exclusion zone parks the model on the boundary — as close to the enemy as the rules allow — with a dashed line back to your cursor. Off: the ghost follows the cursor into the zone, turns red, and the drop is rejected. Controller placement is always clamped.' },
      { kind: 'slider', key: 'menu_scroll_speed', label: 'Menu Scroll Speed:', min: 0.1, max: 1.0, step: 0.05, format: 'pct_round' },
      { kind: 'help', text: 'Speed of mouse-wheel / trackpad scrolling in menus, lists and panels (100% = default). Does not affect board zoom.' },
      { kind: 'reset_bindings' },
    ],
  },
];

// ── key rebinding (KeybindingManager) ───────────────────────────────────────

export interface CapturedKey {
  key: string;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
}

const modsOf = (b: HotkeyBinding): CapturedKey => ({ key: b.key, shift: !!b.mods?.shift, ctrl: !!b.mods?.ctrl, alt: !!b.mods?.alt, meta: !!b.mods?.meta });
const withKey = (b: HotkeyBinding, k: CapturedKey): HotkeyBinding => {
  const mods: NonNullable<HotkeyBinding['mods']> = {};
  if (k.shift) mods.shift = true;
  if (k.ctrl) mods.ctrl = true;
  if (k.alt) mods.alt = true;
  if (k.meta) mods.meta = true;
  const out: HotkeyBinding = { ...b, key: k.key };
  if (Object.keys(mods).length > 0) out.mods = mods;
  else delete out.mods;
  return out;
};

/** KeybindingManager.find_conflict: another binding with the same primary key and modifiers ('' = none; the alternate key is not compared). */
export function findConflict(bindings: readonly HotkeyBinding[], actionId: string, k: CapturedKey): string {
  for (const b of bindings) {
    if (b.id === actionId) continue;
    const m = modsOf(b);
    if (m.key === k.key && m.shift === k.shift && m.ctrl === k.ctrl && m.alt === k.alt && m.meta === k.meta) return b.id;
  }
  return '';
}

/**
 * SettingsMenu._unhandled_input capture: the conflicting binding's primary key is cleared (set_binding(conflict, 0) —
 * its alternate key stays), then `actionId` gets the captured key and modifiers (its alternate key stays). The ids
 * whose rows change are returned with the new list.
 */
export function rebind(bindings: readonly HotkeyBinding[], actionId: string, k: CapturedKey): { bindings: HotkeyBinding[]; cleared: string } {
  const cleared = findConflict(bindings, actionId, k);
  const none: CapturedKey = { key: '', shift: false, ctrl: false, alt: false, meta: false };
  return { bindings: bindings.map((b) => (b.id === cleared ? withKey(b, none) : b.id === actionId ? withKey(b, k) : b)), cleared };
}

/** KeybindingManager.reset_binding (one) / reset_all (every) to HOTKEY_BINDINGS. */
export function resetBinding(bindings: readonly HotkeyBinding[], actionId?: string): HotkeyBinding[] {
  return bindings.map((b) => (actionId === undefined || b.id === actionId ? (HOTKEY_BINDINGS.find((d) => d.id === b.id) ?? b) : b));
}

/** A KeyboardEvent as a captured key; null for a bare modifier (ignored, keep listening). */
export function capturedKey(e: Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): CapturedKey | null {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return null;
  return { key: keyLabelOfEvent(e), shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
}

// ── the panel ───────────────────────────────────────────────────────────────

export interface SettingsOptions {
  values?: Partial<SettingsValues>;
  bindings?: readonly HotkeyBinding[];
  /** In a game: Return to Main Menu and Save / Load are shown (show_return_to_menu). */
  inGame?: boolean;
  /** In a game: show "Save / Load" (default true). A host without an in-game save / load turns it off. */
  saveLoad?: boolean;
  tab?: string;
}
export interface SettingsEvents {
  onChange?(values: SettingsValues, key: keyof SettingsValues): void;
  onBindingsChange?(bindings: HotkeyBinding[], changed: string[]): void;
  onClose?(): void;
  onReturnToMenu?(): void;
  onSaveLoad?(): void;
}

function itemHtml(it: SettingsItem, v: SettingsValues, bindings: readonly HotkeyBinding[], capturing: string): string {
  switch (it.kind) {
    case 'header':
      return `<div class="uk-set-head">${esc(it.text)}</div>`;
    case 'slider': {
      const val = Number(v[it.key]);
      return `<label class="uk-set-row"><span>${esc(it.label)}</span><input type="range" data-uk-set="${it.key}" min="${it.min}" max="${it.max}" step="${it.step}" value="${val}"><span class="uk-set-val" data-uk-set-val="${it.key}">${esc(formatSlider(it.format, val))}</span></label>`;
    }
    case 'check':
      return `<label class="uk-set-row uk-set-check"><input type="checkbox" data-uk-set="${it.key}"${v[it.key] ? ' checked' : ''}><span>${esc(it.label)}</span></label>`;
    case 'dropdown':
      return `<label class="uk-set-row"><span>${esc(it.label)}</span><select data-uk-set="${it.key}">${it.options.map(([val, lab]) => `<option value="${esc(val)}"${String(v[it.key]) === val ? ' selected' : ''}>${esc(lab)}</option>`).join('')}</select></label>`;
    case 'help':
      return `<div class="uk-set-help uk-muted">${esc(it.text)}</div>`;
    case 'mouse_info':
      return `<div class="uk-set-row"><span>${esc(it.action)}</span><span class="uk-hk-key">${esc(it.keys)}</span></div>`;
    case 'reset_bindings':
      return `<div class="uk-set-center"><button type="button" class="uk-btn" data-uk-set-reset-all>Reset All Defaults</button></div>`;
    case 'bindings':
      return HOTKEY_CATEGORIES.map((cat) =>
        `<div class="uk-set-head">${esc(cat)}</div>` +
        bindings.filter((b) => b.category === cat).map((b) =>
          `<div class="uk-set-row uk-set-bind" data-uk-bind="${esc(b.id)}"><span>${esc(b.name)}</span><button type="button" class="uk-btn${capturing === b.id ? ' uk-set-capturing' : ''}" data-uk-bind-key="${esc(b.id)}">${esc(capturing === b.id ? 'Press a key...' : keyDisplay(b))}</button><button type="button" class="uk-btn uk-ghost" data-uk-bind-reset="${esc(b.id)}">Reset</button></div>`).join('')).join('');
  }
}

export function settingsHtml(tab: string, v: SettingsValues, bindings: readonly HotkeyBinding[], capturing: string, inGame: boolean, saveLoad = true): string {
  const t = SETTINGS_TABS.find((x) => x.name === tab) ?? SETTINGS_TABS[0];
  return (
    `<div class="uk-set-title">SETTINGS</div>` +
    `<div class="uk-set-tabs" role="tablist">${SETTINGS_TABS.map((x) => `<button type="button" role="tab" class="uk-btn${x.name === t.name ? ' uk-primary' : ''}" aria-selected="${x.name === t.name}" data-uk-set-tab="${esc(x.name)}">${esc(x.name)}</button>`).join('')}</div>` +
    `<div class="uk-set-body" data-uk-set-panel="${esc(t.name)}">${t.items.map((it) => itemHtml(it, v, bindings, capturing)).join('')}</div>` +
    `<div class="uk-set-foot">${inGame ? `<button type="button" class="uk-btn" data-uk-set-menu>Return to Main Menu</button>${saveLoad ? '<button type="button" class="uk-btn" data-uk-set-saveload>Save / Load</button>' : ''}` : ''}<button type="button" class="uk-btn uk-primary" data-uk-set-close>Close</button></div>`
  );
}

export interface Settings {
  el: HTMLElement;
  values(): SettingsValues;
  bindings(): HotkeyBinding[];
  tab(name: string): void;
  destroy(): void;
}

export function mountSettings(host: HTMLElement, opts: SettingsOptions = {}, events: SettingsEvents = {}): Settings {
  const doc = host.ownerDocument;
  const el = doc.createElement('section');
  el.className = 'uk-panel uk-settings';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Settings');
  host.appendChild(el);
  let values: SettingsValues = { ...SETTINGS_DEFAULTS, ...(opts.values ?? {}) };
  let bindings: HotkeyBinding[] = [...(opts.bindings ?? HOTKEY_BINDINGS)];
  let tab = opts.tab ?? SETTINGS_TABS[0].name;
  let capturing = '';
  const paint = (): void => {
    el.innerHTML = settingsHtml(tab, values, bindings, capturing, opts.inGame === true, opts.saveLoad !== false);
  };
  const setValue = (key: keyof SettingsValues, raw: string | boolean): void => {
    const cur = values[key];
    const next = typeof cur === 'boolean' ? Boolean(raw) : typeof cur === 'number' ? Number(raw) : String(raw);
    values = { ...values, [key]: next } as SettingsValues;
    const item = SETTINGS_TABS.flatMap((t) => t.items).find((it) => it.kind === 'slider' && it.key === key);
    const lab = el.querySelector(`[data-uk-set-val="${key}"]`);
    if (item?.kind === 'slider' && lab) lab.textContent = formatSlider(item.format, Number(next));
    events.onChange?.(values, key);
  };
  const onInput = (e: Event): void => {
    const t = e.target as HTMLInputElement | HTMLSelectElement | null;
    const key = t?.getAttribute?.('data-uk-set') as keyof SettingsValues | null;
    if (!t || !key) return;
    setValue(key, t instanceof doc.defaultView!.HTMLInputElement && t.type === 'checkbox' ? t.checked : t.value);
  };
  const onClick = (e: Event): void => {
    const t = (e.target as HTMLElement | null)?.closest?.('button') as HTMLElement | null;
    if (!t) return;
    const tabName = t.getAttribute('data-uk-set-tab');
    if (tabName !== null) {
      tab = tabName;
      capturing = '';
      paint();
      return;
    }
    const bindKey = t.getAttribute('data-uk-bind-key');
    if (bindKey !== null) {
      capturing = bindKey; // _on_keybinding_button_pressed: "Press a key..." (another capture is cancelled)
      paint();
      return;
    }
    const reset = t.getAttribute('data-uk-bind-reset');
    if (reset !== null) {
      bindings = resetBinding(bindings, reset);
      paint();
      events.onBindingsChange?.(bindings, [reset]);
      return;
    }
    if (t.hasAttribute('data-uk-set-reset-all')) {
      bindings = resetBinding(bindings);
      paint();
      events.onBindingsChange?.(bindings, bindings.map((b) => b.id));
      return;
    }
    if (t.hasAttribute('data-uk-set-close')) events.onClose?.();
    else if (t.hasAttribute('data-uk-set-menu')) events.onReturnToMenu?.();
    else if (t.hasAttribute('data-uk-set-saveload')) events.onSaveLoad?.();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (capturing === '') {
      // ui_cancel closes the menu (SettingsMenu._unhandled_input).
      if (e.key === 'Escape' && el.isConnected) {
        events.onClose?.();
        e.preventDefault();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      capturing = ''; // Escape cancels the capture
      paint();
      return;
    }
    const k = capturedKey(e);
    if (k === null) return; // bare modifier: keep listening
    const id = capturing;
    const r = rebind(bindings, id, k);
    bindings = r.bindings;
    capturing = '';
    paint();
    events.onBindingsChange?.(bindings, r.cleared !== '' ? [r.cleared, id] : [id]);
  };
  el.addEventListener('input', onInput);
  el.addEventListener('change', onInput);
  el.addEventListener('click', onClick);
  doc.addEventListener('keydown', onKey, true);
  paint();
  return {
    el,
    values: () => values,
    bindings: () => bindings,
    tab(name) {
      tab = name;
      capturing = '';
      paint();
    },
    destroy() {
      el.removeEventListener('input', onInput);
      el.removeEventListener('change', onInput);
      el.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onKey, true);
      el.remove();
    },
  };
}
