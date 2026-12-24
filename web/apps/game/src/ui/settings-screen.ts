// Settings (Godot SettingsMenu.gd, ui-kit mountSettings) for the game app: the menu's Settings screen and the
// in-game ⚙ overlay. The web's own online fields (your name, the turn timer of a hosted game, the relay server,
// the sync details strip) keep their form above it, saved with "Save"; the SettingsMenu's values (audio, visual,
// gameplay, controls: SettingsService) save on every change as Godot's do. Two of them are the app's own fields:
// Gameplay > "Pass the device" is hotseatHandoff, Visual > Terrain Cover Labels is coverLabels (core/settings.ts).
import { mountSettings } from '@w40k/ui-kit';
import type { Settings as Menu } from '@w40k/ui-kit';
import { fromSettingsMenu, settingsMenuValues } from '../core/settings.ts';
import type { Settings } from '../core/settings.ts';

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface GameSettingsOptions {
  /** In a game (the ⚙ overlay): SettingsMenu's Return to Main Menu; the online form is not shown (it applies to the next game). */
  inGame: boolean;
  /** The settings now (read each time a change is saved). */
  get(): Settings;
  /** Store and apply these settings. */
  save(s: Settings): void;
  /** Back / Close. */
  close(): void;
  /** In a game: Return to Main Menu. */
  returnToMenu?(): void;
}

export interface GameSettings {
  readonly el: HTMLElement;
  readonly menu: Menu;
  destroy(): void;
}

export function mountGameSettings(host: HTMLElement, o: GameSettingsOptions): GameSettings {
  const el = document.createElement('div');
  el.id = 'settings-screen';
  el.className = o.inGame ? 'settings-overlay' : '';
  const s = o.get();
  el.innerHTML = o.inGame
    ? ''
    : `<h2>Settings</h2>
      <form id="settings-form" onsubmit="return false">
        <fieldset><legend>Online</legend>
        <label>Your name <input id="set-name" maxlength="40" value="${esc(s.playerName)}"></label>
        <label>Turn timer (seconds, 0 = off; online games you host) <input id="set-timer" type="number" min="0" max="3600" value="${s.turnTimerS}"></label>
        <label>Relay server (blank = this site) <input id="set-relay" placeholder="wss://…" value="${esc(s.relayUrl)}"></label>
        <label><input id="set-debug" type="checkbox"${s.showNetDebug ? ' checked' : ''}> Show sync details (seq, state hash)</label>
        <div class="buttons"><button id="btn-save-settings" class="primary">Save</button> <button id="btn-back">Back</button></div>
        <p id="settings-status"></p>
        </fieldset>
      </form>`;
  const menuHost = document.createElement('div');
  menuHost.id = 'settings-menu';
  el.appendChild(menuHost);
  host.appendChild(el);
  const $ = (id: string): HTMLInputElement => el.querySelector(`#${id}`) as HTMLInputElement;
  if (!o.inGame) {
    $('btn-back').addEventListener('click', () => o.close());
    $('btn-save-settings').addEventListener('click', () => {
      o.save({ ...o.get(), playerName: $('set-name').value, turnTimerS: Number($('set-timer').value), relayUrl: $('set-relay').value.trim(), showNetDebug: $('set-debug').checked });
      $('settings-status').textContent = 'Saved.';
    });
  }
  const menu = mountSettings(menuHost, { values: settingsMenuValues(s), bindings: s.bindings ?? undefined, inGame: o.inGame, saveLoad: false }, {
    onChange(values, key) {
      console.info(`[game] settings: ${String(key)} = ${JSON.stringify(values[key])}`);
      o.save(fromSettingsMenu(o.get(), values));
    },
    onBindingsChange(bindings, changed) {
      console.info(`[game] settings: key bindings changed (${changed.join(', ')})`);
      o.save({ ...o.get(), bindings });
    },
    onClose: () => o.close(),
    onReturnToMenu: () => o.returnToMenu?.(),
  });
  return {
    el,
    menu,
    destroy() {
      menu.destroy();
      el.remove();
    },
  };
}
