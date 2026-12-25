// Row 75 (Z2 gap sweep): the board's keys go through Godot's KeybindingManager bindings, so a host's Settings can rebind
// them. Godot's defaults are ui-kit's HOTKEY_BINDINGS (KeybindingManager._register_defaults); a host passes its saved
// bindings (BoardUIOptions.bindings: all of them or only the changed ones, by id) and BoardUI asks `keys.is(e, id)`.
//
// Matching (KeybindingManager.matches_action, KeybindingManager.gd:177-200): an unbound action (key '') never matches;
// the primary or the alternate key must be the one pressed. A binding WITH modifiers (Shift+F, Shift+L, Ctrl+A, Ctrl+Z)
// needs exactly those modifiers. A binding without modifiers leaves them to the caller, which keeps the checks it had
// before (camera pan ignores Shift; F is the board fit only without Shift; ...), so the defaults behave as before.

import { HOTKEY_BINDINGS, keyLabelOfEvent } from '@w40k/ui-kit';
import type { HotkeyBinding } from '@w40k/ui-kit';

export type KeyEv = Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

/** The KeybindingManager actions BoardUI handles (the rest are the host's: panels, saves, AI speed, replay, ...). */
export const BOARD_KEY_ACTIONS: readonly string[] = [
  'camera_pan_up', 'camera_pan_down', 'camera_pan_left', 'camera_pan_right', 'zoom_in', 'zoom_out', 'fit_view_board', 'fit_view_selection', 'rotate_board',
  'toggle_deploy_zones', 'measuring_tape', 'clear_measurements', 'toggle_unit_labels', 'toggle_aura_rings', 'toggle_grid_overlay',
  'threat_overlay', 'los_check', 'los_debug', 'los_vision_map', 'shoot_confirm_targets', 'shoot_cancel_target', 'shoot_cycle_eligible_unit', 'shoot_skip_unit',
  'shoot_end_phase', 'toggle_take_to_skies', 'rotate_left', 'rotate_right', 'undo_deployment', 'select_all', 'datasheet_modal',
  'toggle_roster_strip', 'ai_suggestion',
];

const NAMED: { [key: string]: string } = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Tab: 'Tab', Enter: 'Enter', Home: 'Home', End: 'End', '+': '=', '?': '/' };

/** The pressed key as HOTKEY_BINDINGS spells it (ui-kit keyLabelOfEvent; an event without a `code` falls back to `key`). */
export function keyLabel(e: Pick<KeyboardEvent, 'code' | 'key'>): string {
  if (e.code) return keyLabelOfEvent(e);
  const k = String(e.key ?? '');
  return NAMED[k] ?? (k.length === 1 ? k.toUpperCase() : k);
}

export class BoardKeys {
  readonly #by = new Map<string, HotkeyBinding>();

  /** Godot's defaults, then `bindings` over them by id (a full saved set or only the changed actions). */
  constructor(bindings: readonly HotkeyBinding[] = []) {
    for (const b of HOTKEY_BINDINGS) this.#by.set(b.id, b);
    for (const b of bindings) this.#by.set(b.id, { ...(this.#by.get(b.id) ?? {}), ...b });
  }

  binding(id: string): HotkeyBinding | undefined {
    return this.#by.get(id);
  }

  /** True when `e` is `id`'s key (see the header for the modifiers). */
  is(e: KeyEv, id: string): boolean {
    const b = this.#by.get(id);
    if (!b) return false;
    const k = keyLabel(e);
    const hit = (b.key !== '' && b.key === k) || ((b.alt ?? '') !== '' && b.alt === k);
    if (!hit) return false;
    const m = b.mods;
    if (!m || !(m.shift || m.ctrl || m.alt || m.meta)) return true;
    // Ctrl on Windows / Linux is Cmd on a Mac, as the board's Ctrl+A / Ctrl+Z always were
    const ctrl = e.ctrlKey || e.metaKey;
    return !!m.shift === e.shiftKey && !!m.alt === e.altKey && (m.ctrl || m.meta ? ctrl : !ctrl);
  }

  /** The camera pan direction of a pan key (camera_pan_*), or undefined. */
  pan(e: KeyEv): 'up' | 'down' | 'left' | 'right' | undefined {
    if (this.is(e, 'camera_pan_up')) return 'up';
    if (this.is(e, 'camera_pan_down')) return 'down';
    if (this.is(e, 'camera_pan_left')) return 'left';
    if (this.is(e, 'camera_pan_right')) return 'right';
    return undefined;
  }
}
