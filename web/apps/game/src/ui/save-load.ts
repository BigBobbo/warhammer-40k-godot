// Save & Load in the game app (session Z3): @w40k/ui-kit's SaveLoadDialog (Godot's SaveLoadDialog) over the
// browser's IndexedDB plus the relay's cloud saves (core/cloud-saves.ts; Godot's desktop dual-write: a save is written
// here, then a copy uploaded; the list merges the cloud's), opened from the game's topbar (Main's Save/Load menu entry) and from the main menu's
// "Load game" (MainMenu._on_load_button_pressed), with Main._unhandled_input's hotkeys while a game runs:
// "[" quick save, "]" quick load, Alt+1..5 save to a slot (Godot: Ctrl+1..5, which Chrome / Edge keep for their tabs:
// web-deviations #1), Shift+1..5 load one — all as rebound in Settings › Controls (`bindings`).
// A load replaces the current game with a new local one (hot-seat, or vs AI when the save's P2 is the AI) started
// from the loaded state; the game's settings (seed, label) ride in the save's metadata (web_game). As in Godot (Main.
// _refresh_after_load -> PhaseManager.transition_to_phase(saved phase)), the new game enters the saved phase again
// (the Room's START_GAME): the state handed over is the saved one (hash logged), the phase entry runs on it.

import { computeExtendedStateHash, computeStateHash } from '@w40k/engine/state';
import { SaveLoadDialog, idbSaveStore, saveLoadHotkey } from '@w40k/ui-kit/save-load';
import type { CloudSaveStore, SaveRecord } from '@w40k/ui-kit/save-load';
import type { HotkeyBinding } from '@w40k/ui-kit';
import { isAiPlayer } from '../core/seats.ts';
import type { GameConfig } from './play.ts';

type Dict = { [key: string]: unknown };

export interface SaveLoadHost {
  /** where the dialog mounts (it is position: fixed, z-index 2000) */
  root: HTMLElement;
  /** the game's state now (null: no game) */
  current(): Dict | null;
  /** the running game's settings (saved as metadata.web_game) */
  config?: GameConfig;
  /** false for an online game (SAVE-8 / not ported for the host): the load buttons hide */
  canLoad(): boolean;
  loadRefusedText?: string;
  /** start a new local game from a loaded state */
  startLoaded(state: Dict, cfg: GameConfig): Promise<void>;
  mainMenu?: () => void;
  /** the key table in force (Settings › Controls; default HOTKEY_BINDINGS) */
  bindings?: () => readonly HotkeyBinding[];
  /** the relay's cloud saves (Settings › relay URL; absent: this browser's saves only) */
  cloud?: () => CloudSaveStore | null;
  log(line: string): void;
}

let noticeTimer = 0;

/**
 * Main._show_save_notification: a short line on the page that is up when the save / load ends (after a load, the
 * NEW game's HUD toast; on the menu a fixed #save-load-toast), gone after 3 s.
 * `quiet` ("Game autosaved", every phase): it never takes the place of a notice that is up (such as why a
 * stratagem is refused), and a phone does not show it over its small board (Save/Load lists the autosaves).
 */
export function pageNotice(text: string, tone: 'info' | 'ok' | 'error', o: { quiet?: boolean } = {}): void {
  let t = document.querySelector('#board-host .uk-hud-toast') as HTMLElement | null;
  if (t === null) {
    t = document.getElementById('save-load-toast');
    if (t === null) {
      t = document.createElement('div');
      t.id = 'save-load-toast';
      t.setAttribute('role', 'status');
      t.className = 'uk-hud-toast';
      t.hidden = true;
      t.style.cssText = 'position:fixed;z-index:2100';
      document.body.appendChild(t);
    }
  }
  if (o.quiet === true && (!t.hidden || document.querySelector('#board-host .uk-phone') !== null)) return;
  t.textContent = text;
  t.dataset.tone = tone;
  t.hidden = false;
  window.clearTimeout(noticeTimer);
  const el = t;
  noticeTimer = window.setTimeout(() => {
    if (el.textContent === text) el.hidden = true; // (else a newer notice is up: its own timer ends it)
  }, 3000);
}

export interface MountedSaveLoad {
  dialog: SaveLoadDialog;
  destroy(): void;
}

/** The new game's settings for a loaded save: its own web_game, else hot-seat / vs AI from the save's seat types. */
export function configOfSave(rec: SaveRecord, state: Dict): GameConfig {
  const w = (rec.metadata as Dict).web_game as Partial<GameConfig> | undefined;
  const gc = ((state.meta as Dict | undefined)?.game_config ?? {}) as Dict;
  const vsAi = isAiPlayer(gc, 2) || w?.mode === 'vs_ai';
  const seed = Number.isFinite(Number(w?.seed)) ? Math.trunc(Number(w?.seed)) : 0;
  return {
    mode: vsAi ? 'vs_ai' : 'hotseat',
    label: `${w?.label ?? rec.name} (loaded)`.replace(/( \(loaded\))+$/, ' (loaded)'),
    seed,
    aiSeed: w?.aiSeed ?? seed + 1,
    inActionSeed: w?.inActionSeed ?? seed + 2,
    ...(vsAi && w?.aiSeat === 1 ? { aiSeat: 1 as const } : {}),
    ...(vsAi && w?.aiKinds !== undefined ? { aiKinds: w.aiKinds } : {}),
  };
}

const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

export function mountSaveLoad(h: SaveLoadHost, opts: { hotkeys: boolean } = { hotkeys: true }): MountedSaveLoad {
  const dialog = new SaveLoadDialog(h.root, {
    store: idbSaveStore(indexedDB),
    current: () => h.current(),
    customMetadata: () => (h.config ? { web_game: { ...h.config } } : {}),
    canLoad: () => h.canLoad(),
    loadRefusedText: h.loadRefusedText,
    load: async (state, rec) => {
      const cfg = configOfSave(rec, state as Dict);
      // the hand-over point (SaveLoadManager._load_game_from_path returned; Main then re-enters the saved phase:
      // _refresh_after_load -> PhaseManager.transition_to_phase, here the new game's START_GAME)
      h.log(`save-load: loading '${rec.name}' as ${cfg.mode} (seed ${cfg.seed}) state hash ${computeStateHash(state as never)} extended ${computeExtendedStateHash(state as never)}`);
      await h.startLoaded(state as Dict, cfg);
    },
    mainMenu: h.mainMenu,
    cloud: h.cloud,
    log: (line) => h.log(line),
    notify: (text, tone, o) => {
      h.log(`save-load: ${text}`);
      pageNotice(text, tone, o);
    },
  });
  const onKey = (e: KeyboardEvent): void => {
    if (dialog.visible || typing(e.target)) return;
    const k = saveLoadHotkey(e, h.bindings?.());
    if (k === null) return;
    e.preventDefault();
    e.stopPropagation();
    void dialog.hotkey(k).catch((err) => h.log(`save-load hotkey ${k.kind}: ${String(err)}`));
  };
  if (opts.hotkeys) document.addEventListener('keydown', onKey, true);
  return {
    dialog,
    destroy: () => {
      document.removeEventListener('keydown', onKey, true);
      dialog.hide();
      dialog.el.remove();
    },
  };
}
