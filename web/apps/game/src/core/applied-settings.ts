// What the game does with SettingsService's values (Godot: every system reads SettingsService directly; the web app
// passes them in). Two consumers:
//   - the board (BoardUI.setBoardSettings / setBindings): board_style -> BoardVisual.set_board_style,
//     show_terrain_scatter -> TerrainVisual scatter, show_terrain_cover_labels -> TerrainCoverOverlay,
//     drag_clamp_to_max_range -> MovementController._clamp_move_to_budget, placement_clamp_to_exclusion ->
//     DeploymentController._clamped_placement_position, los_debug_check_out_of_range -> LoSDebugVisual,
//     unit_color_display_mode -> TokenVisual._is_ring_color_mode (BoardUI.setUnitColorMode), and
//     KeybindingManager's table (Settings > Controls) -> the board's keys;
//   - the rules (EngineSettings): auto_allocate_wounds ("Computer allocates wounds") and disable_vehicle_collision.
//     These change what the engine does, so the room and every AI replica must use the same values (InActionAi.
//     engineSettings); an online guest plays the host's rules (its own values do not reach the host's room).

import { HOTKEY_BINDINGS } from '@w40k/ui-kit';
import type { HotkeyBinding } from '@w40k/ui-kit';
import { settingsMenuValues } from './settings.ts';
import type { GameMode, Settings } from './settings.ts';

/** SettingsService.board_style values (SettingsMenu's Board Texture dropdown). */
export const BOARD_STYLE_VALUES = ['grass', 'mud', 'desert', 'stone', 'felt', 'tilepack', 'none'] as const;
export type BoardStyleValue = (typeof BOARD_STYLE_VALUES)[number];

export interface AppliedBoardSettings {
  boardStyle: BoardStyleValue;
  scatter: boolean;
  coverLabels: boolean;
  dragClamp: boolean;
  placementClamp: boolean;
  losCheckOutOfRange: boolean;
}

/** The board's values from these settings (an unknown board_style falls back to Godot's default, grass). */
export function boardSettingsOf(s: Settings): AppliedBoardSettings {
  const v = settingsMenuValues(s);
  const style = (BOARD_STYLE_VALUES as readonly string[]).includes(v.board_style) ? (v.board_style as BoardStyleValue) : 'grass';
  return {
    boardStyle: style,
    scatter: v.show_terrain_scatter,
    coverLabels: v.show_terrain_cover_labels,
    dragClamp: v.drag_clamp_to_max_range,
    placementClamp: v.placement_clamp_to_exclusion,
    losCheckOutOfRange: v.los_debug_check_out_of_range,
  };
}

/** The key table the board plays with: the rebound one (Settings > Controls), else KeybindingManager's defaults. */
export function bindingsOf(s: Settings): readonly HotkeyBinding[] {
  return s.bindings ?? HOTKEY_BINDINGS;
}

/**
 * The EngineSettings a room of this mode plays with: this device's values, except an online guest, which plays the
 * host's room (the defaults here: the guest's context only previews).
 */
export function engineSettingsOf(s: Settings, mode: GameMode): { autoAllocateWounds: boolean; disableVehicleCollision: boolean } {
  if (mode === 'join') return { autoAllocateWounds: false, disableVehicleCollision: false };
  const v = settingsMenuValues(s);
  return { autoAllocateWounds: v.auto_allocate_wounds, disableVehicleCollision: v.disable_vehicle_collision };
}

/** The board calls (a board without a setter ignores it: older builds / the replay board). */
export interface SettingsBoard {
  setBoardSettings?(s: Partial<AppliedBoardSettings>): void;
  setBindings?(b: readonly HotkeyBinding[]): void;
  setCoverLabels?(on: boolean): void;
  /** SettingsService.unit_color_display_mode: 'ring' (Ring Only) / 'full' (Full Base). */
  setUnitColorMode?(mode: string): void;
}

/**
 * Push these settings to a mounted board (at mount and after every Settings change). `bindings`: the key table the
 * game plays with (the host passes ui-kit gameBindings(ctx, s.bindings): the game's profile adjusts rotate_board,
 * GODOT DEFECT Y5-UI-V); default the stored table as is.
 */
export function applySettingsToBoard(board: SettingsBoard, s: Settings, bindings: readonly HotkeyBinding[] = bindingsOf(s)): void {
  const b = boardSettingsOf(s);
  if (board.setBoardSettings) board.setBoardSettings(b);
  else board.setCoverLabels?.(b.coverLabels);
  board.setBindings?.(bindings);
  // live, also while Settings is open (the board's fit leaves the camera alone under the full-screen menu: Z2 fb12e5086)
  board.setUnitColorMode?.(String(settingsMenuValues(s).unit_color_display_mode ?? 'ring'));
}
