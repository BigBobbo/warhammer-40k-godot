// Keyboard shortcuts (session Z3b, for Y5): KeybindingManager's registry
// (autoloads/KeybindingManager.gd:32-153, the 74 default bindings in
// registration order) and the "KEYBOARD SHORTCUTS" card (scripts/
// HotkeyHelpOverlay.gd: Shift+/ or ?, Esc closes). The card is built from the
// bindings exactly as Godot's _build_sections does: the "Universal & Mouse"
// rows, the curated sections in SECTION_DEFS order, then a catch-all pass that
// files every other binding under its category's section — so no registered
// binding can be missing (missingActionIds()).
//
// The pad hint of the footer (PadRouteHint) is not rendered: gamepad input is
// out of Phase 5. Rebinding (Settings › Controls) passes its own bindings in.
//
//   const help = mountHotkeyHelp(host);          // hidden; Shift+/ or ? toggles, Esc closes
//   help.toggle();                                // a host button (phones have no keyboard)
//   hotkeyActions(event)                          // KeyboardEvent -> matching action ids (host dispatch)

import { godotDefect } from '@w40k/engine/engine';
import type { EngineContext } from '@w40k/engine/engine';
import { esc } from './model.ts';

export interface HotkeyBinding {
  id: string;
  /** display_name. */
  name: string;
  category: string;
  /** Godot's _keycode_to_string of the key ('' = KEY_NONE, unbound). */
  key: string;
  mods?: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean };
  /** The alternate key (alt_key), no modifiers. */
  alt?: string;
}

/**
 * KeybindingManager._register_defaults (KeybindingManager.gd:32-153), in registration order. One web deviation
 * (.llm/web-deviations.md #1): save_slot_1..5 default to Alt+1..5, not Godot's Ctrl+1..5 — Chrome / Edge keep
 * Ctrl+1..8 for switching tabs and never hand them to the page. Matched on the key code (Digit1..5), so Option+1..5
 * on a Mac works too; rebindable in Settings › Controls like every other binding.
 */
/** The web's departures from KeybindingManager's modifiers (.llm/web-deviations.md #1): id -> [Godot's, the web's]. */
export const WEB_BINDING_DEVIATIONS: { readonly [id: string]: readonly [godot: HotkeyBinding['mods'], web: HotkeyBinding['mods']] } = Object.fromEntries(
  [1, 2, 3, 4, 5].map((n) => [`save_slot_${n}`, [{ ctrl: true }, { alt: true }]] as const),
);

export const HOTKEY_BINDINGS: readonly HotkeyBinding[] = [
  { id: 'camera_pan_up', name: 'Pan Up', category: 'Camera', key: 'W', alt: 'Up' },
  { id: 'camera_pan_down', name: 'Pan Down', category: 'Camera', key: 'S', alt: 'Down' },
  { id: 'camera_pan_left', name: 'Pan Left', category: 'Camera', key: 'A', alt: 'Left' },
  { id: 'camera_pan_right', name: 'Pan Right', category: 'Camera', key: 'D', alt: 'Right' },
  { id: 'zoom_in', name: 'Zoom In', category: 'Camera', key: '=' },
  { id: 'zoom_out', name: 'Zoom Out', category: 'Camera', key: '-' },
  { id: 'rotate_board', name: 'Rotate Board View', category: 'Camera', key: 'V' },
  { id: 'focus_p2_zone', name: 'Focus P2 Zone', category: 'Camera', key: '' },
  { id: 'fit_view_board', name: 'Fit View to Board', category: 'Camera', key: 'F' },
  { id: 'fit_view_selection', name: 'Fit View to Selection', category: 'Camera', key: 'F', mods: { shift: true } },
  { id: 'toggle_deploy_zones', name: 'Toggle Deploy Zones', category: 'Gameplay', key: 'Z' },
  { id: 'toggle_terrain', name: 'Toggle Terrain', category: 'Gameplay', key: 'G' },
  { id: 'measuring_tape', name: 'Measuring Tape (toggle)', category: 'Gameplay', key: 'T' },
  { id: 'clear_measurements', name: 'Clear Measurements', category: 'Gameplay', key: 'Y' },
  { id: 'quick_save', name: 'Quick Save', category: 'Gameplay', key: '[' },
  { id: 'quick_load', name: 'Quick Load', category: 'Gameplay', key: ']' },
  { id: 'save_slot_1', name: 'Save Slot 1', category: 'Gameplay', key: '1', mods: { alt: true } },
  { id: 'save_slot_2', name: 'Save Slot 2', category: 'Gameplay', key: '2', mods: { alt: true } },
  { id: 'save_slot_3', name: 'Save Slot 3', category: 'Gameplay', key: '3', mods: { alt: true } },
  { id: 'save_slot_4', name: 'Save Slot 4', category: 'Gameplay', key: '4', mods: { alt: true } },
  { id: 'save_slot_5', name: 'Save Slot 5', category: 'Gameplay', key: '5', mods: { alt: true } },
  { id: 'load_slot_1', name: 'Load Slot 1', category: 'Gameplay', key: '1', mods: { shift: true } },
  { id: 'load_slot_2', name: 'Load Slot 2', category: 'Gameplay', key: '2', mods: { shift: true } },
  { id: 'load_slot_3', name: 'Load Slot 3', category: 'Gameplay', key: '3', mods: { shift: true } },
  { id: 'load_slot_4', name: 'Load Slot 4', category: 'Gameplay', key: '4', mods: { shift: true } },
  { id: 'load_slot_5', name: 'Load Slot 5', category: 'Gameplay', key: '5', mods: { shift: true } },
  { id: 'toggle_unit_labels', name: 'Toggle Unit Labels', category: 'Gameplay', key: 'N' },
  { id: 'toggle_aura_rings', name: 'Toggle Aura Rings', category: 'Gameplay', key: 'A' },
  { id: 'toggle_grid_overlay', name: 'Toggle Tactical Grid', category: 'Gameplay', key: 'G' },
  { id: 'ruler_tool', name: 'Ruler Tool (Shift = private)', category: 'Gameplay', key: 'R' },
  { id: 'threat_overlay', name: 'Threat Overlay (hold)', category: 'Gameplay', key: 'Tab' },
  { id: 'los_check', name: 'Check Line of Sight (hold)', category: 'Gameplay', key: 'X' },
  { id: 'los_debug', name: 'Sight-Line Overlay (hold)', category: 'Gameplay', key: 'L' },
  { id: 'los_vision_map', name: 'Vision Map (unit visibility shading)', category: 'Gameplay', key: 'L', mods: { shift: true } },
  { id: 'shoot_confirm_targets', name: 'Confirm Targets (Shoot)', category: 'Gameplay', key: 'Space', alt: 'Enter' },
  { id: 'shoot_cancel_target', name: 'Cancel Target (Shoot)', category: 'Gameplay', key: 'Esc' },
  { id: 'shoot_cycle_eligible_unit', name: 'Cycle Eligible Shooter', category: 'Gameplay', key: 'Tab' },
  { id: 'shoot_skip_unit', name: 'Skip Active Shooter', category: 'Gameplay', key: 'N' },
  { id: 'shoot_end_phase', name: 'End Shooting Phase', category: 'Gameplay', key: 'E' },
  { id: 'toggle_take_to_skies', name: 'Take to the Skies (FLY)', category: 'Gameplay', key: 'J' },
  { id: 'rotate_left', name: 'Rotate Model Left', category: 'Model', key: 'Q' },
  { id: 'rotate_right', name: 'Rotate Model Right', category: 'Model', key: 'E' },
  { id: 'undo_deployment', name: 'Undo Deployment', category: 'Model', key: 'Z', mods: { ctrl: true } },
  { id: 'select_all', name: 'Select All', category: 'Model', key: 'A', mods: { ctrl: true } },
  { id: 'toggle_army_panel', name: 'Toggle Army Panel', category: 'Panels & Overlays', key: 'U' },
  { id: 'toggle_stratagem_panel', name: 'Toggle Stratagems Panel', category: 'Panels & Overlays', key: 'S' },
  { id: 'toggle_missions_panel', name: 'Toggle Missions Panel', category: 'Panels & Overlays', key: 'M' },
  { id: 'toggle_replay_panel', name: 'Toggle AI Replay Panel', category: 'Panels & Overlays', key: 'R' },
  { id: 'focus_log_note', name: 'Add Note to Game Log', category: 'Panels & Overlays', key: 'C' },
  { id: 'weapon_range_panel', name: 'Toggle Weapon Range Panel', category: 'Panels & Overlays', key: '' },
  { id: 'datasheet_modal', name: 'Open Unit Datasheet', category: 'Panels & Overlays', key: 'I' },
  { id: 'toggle_roster_strip', name: 'Toggle Roster Strip', category: 'Panels & Overlays', key: 'B' },
  { id: 'toggle_reserves_panel', name: 'Toggle Reserves Panel', category: 'Panels & Overlays', key: 'P' },
  { id: 'toggle_reserves_tray', name: 'Toggle Off-Board Reserves Tray', category: 'Panels & Overlays', key: '' },
  { id: 'toggle_mathhammer', name: 'Toggle Mathhammer', category: 'Panels & Overlays', key: 'H' },
  { id: 'toggle_vp_timeline', name: 'Toggle VP Timeline', category: 'Panels & Overlays', key: 'V' },
  { id: 'toggle_visual_style', name: 'Cycle Unit Visual Style', category: 'Panels & Overlays', key: '8' },
  { id: 'shortcut_overlay', name: 'Deployment Shortcut Overlay', category: 'Panels & Overlays', key: '/', mods: { shift: true } },
  { id: 'hotkey_help', name: 'Toggle Hotkey Help', category: 'Panels & Overlays', key: '/', mods: { shift: true } },
  { id: 'ai_suggestion', name: 'AI Suggestion (hint)', category: 'Panels & Overlays', key: 'K' },
  { id: 'ai_step_continue', name: 'Step Continue', category: 'AI', key: 'Space' },
  { id: 'ai_speed_decrease', name: 'Speed Decrease', category: 'AI', key: ',' },
  { id: 'ai_speed_increase', name: 'Speed Increase', category: 'AI', key: '.' },
  { id: 'ai_speed_cycle', name: 'Speed Cycle', category: 'AI', key: '/' },
  { id: 'ai_export_log', name: 'Export AI Decision Log', category: 'AI', key: 'F10' },
  { id: 'toggle_debug_mode', name: 'Toggle Debug Mode', category: 'Debug', key: '9' },
  { id: 'objective_check', name: 'Objective Control Check', category: 'Debug', key: 'O' },
  { id: 'toggle_dev_tools', name: 'Toggle Dev Tools', category: 'Debug', key: 'D', mods: { shift: true } },
  { id: 'replay_play_pause', name: 'Play / Pause', category: 'Replay Playback', key: 'Space' },
  { id: 'replay_step_back', name: 'Step Back', category: 'Replay Playback', key: 'Left' },
  { id: 'replay_step_forward', name: 'Step Forward', category: 'Replay Playback', key: 'Right' },
  { id: 'replay_speed', name: 'Cycle Speed', category: 'Replay Playback', key: 'S' },
  { id: 'replay_jump_start', name: 'Jump to Start', category: 'Replay Playback', key: 'Home' },
  { id: 'replay_jump_end', name: 'Jump to End', category: 'Replay Playback', key: 'End' },
];

/** KeybindingManager.get_categories (KeybindingManager.gd:307). */
export const HOTKEY_CATEGORIES: readonly string[] = ['Camera', 'Gameplay', 'Model', 'Panels & Overlays', 'AI', 'Debug', 'Replay Playback'];

/** HotkeyHelpOverlay.UNIVERSAL_ENTRIES: hardcoded inputs, not registered bindings. */
export const UNIVERSAL_ENTRIES: readonly (readonly [string, string])[] = [
  ['Enter', 'Advance phase / confirm action'],
  ['Esc', 'Settings menu / close top overlay'],
  ['Left Click', 'Select unit / place model'],
  ['Right Click', 'Unit context menu / cancel'],
  ['Left Drag', 'Move / Charge: drag a model'],
  ['Mouse Wheel', 'Zoom in / out (on cursor)'],
  ['Shift + Click', 'Deployment: lift a placed model'],
  ['Mouse Wheel', 'Deployment: rotate model 15°'],
];

/** HotkeyHelpOverlay.SECTION_DEFS (title, tint class, curated actions). */
export const SECTION_DEFS: readonly { title: string; tint: string; actions: readonly string[] }[] = [
  { title: 'Camera & View', tint: 'camera', actions: ['camera_pan_up', 'camera_pan_down', 'camera_pan_left', 'camera_pan_right', 'zoom_in', 'zoom_out', 'rotate_board', 'fit_view_board', 'fit_view_selection', 'focus_p2_zone'] },
  { title: 'Board & Measuring', tint: 'board', actions: ['toggle_deploy_zones', 'toggle_terrain', 'toggle_grid_overlay', 'toggle_unit_labels', 'toggle_aura_rings', 'measuring_tape', 'clear_measurements', 'ruler_tool', 'threat_overlay', 'los_check', 'los_debug'] },
  { title: 'Model & Deployment', tint: 'model', actions: ['rotate_left', 'rotate_right', 'undo_deployment', 'select_all'] },
  { title: 'Phase Actions', tint: 'phase', actions: ['shoot_confirm_targets', 'shoot_cancel_target', 'shoot_cycle_eligible_unit', 'shoot_skip_unit', 'shoot_end_phase', 'toggle_take_to_skies'] },
  { title: 'Panels & Overlays', tint: 'panels', actions: [] },
  { title: 'AI', tint: 'ai', actions: [] },
  { title: 'Replay Playback', tint: 'replay', actions: [] },
  { title: 'Save & Load', tint: 'save', actions: ['quick_save', 'quick_load', 'save_slot_1', 'save_slot_2', 'save_slot_3', 'save_slot_4', 'save_slot_5', 'load_slot_1', 'load_slot_2', 'load_slot_3', 'load_slot_4', 'load_slot_5'] },
  { title: 'Debug', tint: 'debug', actions: [] },
];

/** HotkeyHelpOverlay.CATEGORY_SECTION: a category's leftovers -> section title. */
export const CATEGORY_SECTION: { readonly [category: string]: string } = {
  Camera: 'Camera & View',
  Gameplay: 'Board & Measuring',
  Model: 'Model & Deployment',
  'Panels & Overlays': 'Panels & Overlays',
  AI: 'AI',
  Debug: 'Debug',
  'Replay Playback': 'Replay Playback',
};

/** HotkeyHelpOverlay.DESC_OVERRIDES: card wording for terse display names. */
export const DESC_OVERRIDES: { readonly [id: string]: string } = {
  hotkey_help: 'Show / hide this card',
  shortcut_overlay: 'Deployment quick-reference card',
  los_debug: 'Sight lines — green clear / red blocked (hold)',
  los_check: 'What can see the cursor position (hold)',
  toggle_grid_overlay: 'Toggle 1" tactical grid overlay',
  toggle_visual_style: 'Cycle unit visuals (letter / enhanced)',
  toggle_take_to_skies: 'FLY: take to the skies (Movement)',
  toggle_missions_panel: 'Show secondary missions',
  weapon_range_panel: 'Weapon range comparison panel',
  ai_suggestion: 'AI suggestion + full reasoning breakdown',
  objective_check: 'Print objective control to the game log',
  datasheet_modal: 'Datasheet for the selected (or hovered) unit',
};

/** KeybindingManager.get_key_display_name: "Ctrl+Shift+Alt+Meta+K" (+ " / <alt key>"); "???" for an unknown id. */
export function keyDisplay(b: HotkeyBinding | undefined): string {
  if (b === undefined) return '???';
  const parts: string[] = [];
  if (b.mods?.ctrl) parts.push('Ctrl');
  if (b.mods?.shift) parts.push('Shift');
  if (b.mods?.alt) parts.push('Alt');
  if (b.mods?.meta) parts.push('Meta');
  parts.push(b.key === '' ? 'None' : b.key);
  let out = parts.join('+');
  if (b.alt) out += ` / ${b.alt}`;
  return out;
}

export interface HotkeyRow {
  keys: string;
  desc: string;
  /** '' for a Universal & Mouse row. */
  actionId: string;
  unbound: boolean;
}
export interface HotkeySection {
  title: string;
  tint: string;
  rows: HotkeyRow[];
}

/** HotkeyHelpOverlay._row_for. */
function rowFor(b: HotkeyBinding): HotkeyRow {
  const unbound = b.key === '' && (b.alt ?? '') === '';
  return { keys: unbound ? 'Unbound' : keyDisplay(b), desc: DESC_OVERRIDES[b.id] ?? b.name, actionId: b.id, unbound };
}

/** HotkeyHelpOverlay._build_sections: the card's sections in order (empty ones dropped). */
export function hotkeySections(bindings: readonly HotkeyBinding[] = HOTKEY_BINDINGS): HotkeySection[] {
  const byId = new Map(bindings.map((b) => [b.id, b] as const));
  const used = new Set<string>();
  const sections: HotkeySection[] = [{ title: 'Universal & Mouse', tint: 'universal', rows: UNIVERSAL_ENTRIES.map(([keys, desc]) => ({ keys, desc, actionId: '', unbound: false })) }];
  const byTitle = new Map<string, HotkeySection>();
  for (const def of SECTION_DEFS) {
    const sec: HotkeySection = { title: def.title, tint: def.tint, rows: [] };
    for (const id of def.actions) {
      const b = byId.get(id);
      if (b === undefined) continue;
      sec.rows.push(rowFor(b));
      used.add(id);
    }
    byTitle.set(sec.title, sec);
    sections.push(sec);
  }
  const extra = (title: string): HotkeySection => {
    let s = byTitle.get(title);
    if (s === undefined) {
      s = { title, tint: 'panels', rows: [] };
      byTitle.set(title, s);
      sections.push(s);
    }
    return s;
  };
  // Catch-all: get_categories order, then get_actions_in_category (registration order).
  for (const cat of HOTKEY_CATEGORIES) {
    for (const b of bindings) {
      if (b.category !== cat || used.has(b.id)) continue;
      extra(CATEGORY_SECTION[cat] ?? cat).rows.push(rowFor(b));
      used.add(b.id);
    }
  }
  for (const b of bindings) {
    if (used.has(b.id)) continue;
    extra('Other').rows.push(rowFor(b));
    used.add(b.id);
  }
  return sections.filter((s) => s.rows.length > 0);
}

export interface HotkeyHelpView {
  title: string;
  /** "N SHORTCUTS": the rendered rows with a key (HotkeyHelpOverlay._build_header). */
  bound: number;
  closeKey: string;
  subtitle: string;
  sections: HotkeySection[];
  rowCount: number;
  /** HotkeyHelpOverlay.shortcuts_text: "[Section]" then "  keys — desc" lines. */
  shortcutsText: string;
  /** HotkeyHelpOverlay.missing_action_ids: registered bindings with no row (always empty by construction). */
  missingActionIds: string[];
}

export function hotkeyHelpView(bindings: readonly HotkeyBinding[] = HOTKEY_BINDINGS): HotkeyHelpView {
  const sections = hotkeySections(bindings);
  const rows = sections.flatMap((s) => s.rows);
  const rendered = new Set(rows.map((r) => r.actionId).filter((id) => id !== ''));
  const lines: string[] = [];
  for (const s of sections) {
    lines.push(`[${s.title}]`);
    for (const r of s.rows) lines.push(`  ${r.keys} — ${r.desc}`);
  }
  const help = bindings.find((b) => b.id === 'hotkey_help');
  return {
    title: 'KEYBOARD SHORTCUTS',
    bound: rows.filter((r) => !r.unbound).length,
    closeKey: help ? keyDisplay(help) : 'Shift+/',
    subtitle: 'Every key bound in this build, read live from your bindings — rebind any of them in Settings (Esc) › Controls.',
    sections,
    rowCount: rows.length,
    shortcutsText: lines.join('\n'),
    missingActionIds: bindings.map((b) => b.id).filter((id) => !rendered.has(id)),
  };
}

// ── key matching ─────────────────────────────────────────────────────────

/** KeyboardEvent.code -> Godot's key label (as HOTKEY_BINDINGS spells it). */
export function keyLabelOfEvent(e: Pick<KeyboardEvent, 'code' | 'key'>): string {
  const c = e.code ?? '';
  if (/^Key[A-Z]$/.test(c)) return c.slice(3);
  if (/^Digit[0-9]$/.test(c)) return c.slice(5);
  if (/^F[0-9]{1,2}$/.test(c)) return c;
  const named: { [code: string]: string } = {
    Space: 'Space', Comma: ',', Period: '.', Slash: '/', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Tab: 'Tab', Enter: 'Enter', NumpadEnter: 'Enter', Home: 'Home', End: 'End',
  };
  if (named[c] !== undefined) return named[c];
  return e.key === '?' ? '/' : String(e.key ?? '').toUpperCase();
}

/**
 * The bindings a key press matches, in registration order — KeybindingManager.matches_action
 * (KeybindingManager.gd:177-200): unbound never matches; the modifiers must match exactly (for the
 * alternate key too); then the primary or the alternate key. The host decides which one the current
 * phase / focus means (Godot's _input routing).
 */
export function hotkeyActions(e: Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>, bindings: readonly HotkeyBinding[] = HOTKEY_BINDINGS): string[] {
  const k = keyLabelOfEvent(e);
  const out: string[] = [];
  for (const b of bindings) {
    if (b.key === '' && (b.alt ?? '') === '') continue;
    const m = b.mods ?? {};
    if (!!m.shift !== e.shiftKey || !!m.ctrl !== e.ctrlKey || !!m.alt !== e.altKey || !!m.meta !== e.metaKey) continue;
    if ((b.key !== '' && b.key === k) || ((b.alt ?? '') !== '' && b.alt === k)) out.push(b.id);
  }
  return out;
}

// ── the card ─────────────────────────────────────────────────────────────

/** HotkeyHelpOverlay._column_count_for_viewport: 4 / 3 / 2 / 1 columns by the viewport width minus 2×32 px. */
export function hotkeyColumns(viewportWidth: number): number {
  const avail = viewportWidth - 64;
  if (avail >= 1540) return 4;
  if (avail >= 1180) return 3;
  if (avail >= 840) return 2;
  return 1;
}

export function hotkeyHelpHtml(v: HotkeyHelpView, columns: number): string {
  const sec = (s: HotkeySection): string =>
    `<div class="uk-hk-section uk-hk-${esc(s.tint)}" data-uk-hk-section="${esc(s.title)}"><div class="uk-hk-sec-head"><b>${esc(s.title)}</b><span class="uk-hk-count">${s.rows.length}</span></div>` +
    s.rows.map((r) => `<div class="uk-hk-row"${r.actionId ? ` data-uk-hk-action="${esc(r.actionId)}"` : ''}><span class="uk-hk-key${r.unbound ? ' uk-hk-unbound' : ''}">${esc(r.keys)}</span><span class="uk-hk-desc">${esc(r.desc)}</span></div>`).join('') +
    '</div>';
  return (
    `<div class="uk-hk-head"><div class="uk-hk-title">${esc(v.title)}</div><span class="uk-hk-badge">${v.bound} SHORTCUTS</span><span class="uk-hk-badge uk-hk-close-badge">${esc(v.closeKey)} TO CLOSE</span>` +
    `<button type="button" class="uk-btn uk-ghost uk-hk-close" data-uk-hk-close aria-label="Close">×</button><div class="uk-hk-sub uk-muted">${esc(v.subtitle)}</div></div>` +
    `<div class="uk-hk-cols" style="column-count:${columns}">${v.sections.map(sec).join('')}</div>` +
    `<div class="uk-hk-foot uk-muted">${esc(v.closeKey)} or ESC to close</div>`
  );
}

export interface HotkeyHelp {
  el: HTMLElement;
  view: HotkeyHelpView;
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): void;
  destroy(): void;
}

/**
 * Mount the card (hidden) under `host`. Shift+/ (the hotkey_help binding) or "?" toggles it, Esc closes it
 * (Main.gd:7095-7098; the card consumes Esc while open), the × button closes it. `bindings` defaults to the
 * Godot defaults (a host with rebinding passes the player's).
 */
export function mountHotkeyHelp(host: HTMLElement, bindings: readonly HotkeyBinding[] = HOTKEY_BINDINGS): HotkeyHelp {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const el = doc.createElement('section');
  el.className = 'uk-panel uk-hotkey-help';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Keyboard shortcuts');
  el.hidden = true;
  host.appendChild(el);
  const view = hotkeyHelpView(bindings);
  const paint = (): void => {
    el.innerHTML = hotkeyHelpHtml(view, hotkeyColumns(win?.innerWidth ?? 1920));
  };
  const api: HotkeyHelp = {
    el,
    view,
    isOpen: () => !el.hidden,
    open() {
      paint();
      el.hidden = false;
    },
    close() {
      el.hidden = true;
    },
    toggle() {
      if (el.hidden) api.open();
      else api.close();
    },
    destroy() {
      doc.removeEventListener('keydown', onKey);
      win?.removeEventListener('resize', onResize);
      el.remove();
    },
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (hotkeyActions(e, bindings).includes('hotkey_help') || e.key === '?') {
      api.toggle();
      e.preventDefault();
    } else if (e.key === 'Escape' && api.isOpen()) {
      api.close();
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onResize = (): void => {
    if (api.isOpen()) paint();
  };
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('[data-uk-hk-close]')) api.close();
  });
  doc.addEventListener('keydown', onKey);
  win?.addEventListener('resize', onResize);
  return api;
}

/**
 * The key bindings a game plays with: the player's (Settings › Controls; default Godot's), with the board's rotate_board
 * per GODOT DEFECT Y5-UI-V. Godot binds V to both rotate_board and toggle_vp_timeline (KeybindingManager.gd:40 / :128)
 * and Main._input takes the timeline first, so no key turns the board (its Board / Rotate board button does).
 * - faithful: rotate_board unbound (V is the HUD's VP Timeline only);
 * - fixed: rotate_board on Shift+V (agreed with C1, 2026-12-24).
 * A player who rebound rotate_board away from V keeps their key.
 */
export function gameBindings(ctx: Pick<EngineContext, 'settings'>, player?: readonly HotkeyBinding[] | null): HotkeyBinding[] {
  const faithful = godotDefect(ctx, 'Y5-UI-V'); // GODOT DEFECT Y5-UI-V
  return (player ?? HOTKEY_BINDINGS).map((b) => {
    if (b.id !== 'rotate_board' || b.key !== 'V' || Object.values(b.mods ?? {}).some(Boolean)) return b;
    return faithful ? { ...b, key: '', alt: '' } : { ...b, key: 'V', mods: { shift: true } };
  });
}

