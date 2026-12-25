// The new-game form's "Secondary Missions:" section (MainMenu P2-85, _create_secondary_mission_mode_ui): per
// player a Tactical / Fixed choice; Fixed shows "Select Missions..." (FixedMissionSelectionDialog, exactly two),
// whose text becomes "<A> + <B>" once two are chosen (_update_fixed_button_text). Start Game is held while a Fixed
// player has not chosen two, and Godot opens that player's dialog instead (_on_start_button_pressed). The host owns
// the form and the game config (Y1): it mounts this section, then folds the choices into meta.game_config with
// secondaryChoicesConfig (read by the engine's initializeSecondariesForGame).
//
//   const picker = mountSecondaryModePicker(host, ctx, { choices, state }, { onChange });
//   on Start: const p = secondaryChoicesMissing(picker.choices()); if (p !== null) picker.open(p) else start(...)

import type { EngineContext } from '@w40k/engine/core';
import { fixedMissionsButtonText, fixedMissionsRequest, withFixedMissions } from './missions.ts';
import { esc } from './model.ts';
import type { Dict, State, UiModel } from './model.ts';
import { mountPrompt } from './prompt.ts';

export type SecondaryMode = 'tactical' | 'fixed';
export interface SecondaryChoice {
  mode: SecondaryMode;
  /** The two Fixed missions (empty until chosen; cleared on Tactical). */
  missions: string[];
}
export interface SecondaryChoices {
  1: SecondaryChoice;
  2: SecondaryChoice;
}

/** Godot's defaults: both dropdowns on Tactical (index 0). */
export const DEFAULT_SECONDARY_CHOICES: Readonly<SecondaryChoices> = Object.freeze({ 1: { mode: 'tactical' as SecondaryMode, missions: [] as string[] }, 2: { mode: 'tactical' as SecondaryMode, missions: [] as string[] } });

/** MainMenu's start config: playerN_secondary_mode, and playerN_fixed_missions (empty unless Fixed). */
export function secondaryChoicesConfig(config: Dict, choices: SecondaryChoices): Dict {
  let out: Dict = { ...config };
  for (const p of [1, 2] as const) {
    const c = choices[p];
    if (c.mode === 'fixed') out = withFixedMissions(out, p, c.missions);
    else out = { ...out, [`player${p}_secondary_mode`]: 'tactical', [`player${p}_fixed_missions`]: [] };
  }
  return out;
}

/** _on_start_button_pressed's check: the first player in Fixed mode without exactly two missions, else null. */
export function secondaryChoicesMissing(choices: SecondaryChoices): 1 | 2 | null {
  for (const p of [1, 2] as const) if (choices[p].mode === 'fixed' && choices[p].missions.length !== 2) return p;
  return null;
}

export interface SecondaryModePicker {
  readonly el: HTMLElement;
  choices(): SecondaryChoices;
  /** Open player `p`'s FixedMissionSelectionDialog (the button, or Start with a Fixed player short of two). */
  open(p: 1 | 2): void;
  destroy(): void;
}

/**
 * Mount the section. `state`: the new-game state once the armies are loaded (the dialog then has the engine judge
 * a pick); without it any two fixed-eligible cards are accepted, as the dialog itself does.
 */
export function mountSecondaryModePicker(host: HTMLElement, ctx: EngineContext, opts: { choices?: SecondaryChoices; state?: State } = {}, events: { onChange?(choices: SecondaryChoices): void } = {}): SecondaryModePicker {
  const doc = host.ownerDocument;
  const el = doc.createElement('section');
  el.className = 'uk-panel uk-secondary-modes';
  host.appendChild(el);
  const src = opts.choices ?? DEFAULT_SECONDARY_CHOICES;
  let choices: SecondaryChoices = { 1: { ...src[1], missions: [...src[1].missions] }, 2: { ...src[2], missions: [...src[2].missions] } };
  let dialog: ReturnType<typeof mountPrompt> | null = null;
  const copy = (): SecondaryChoices => ({ 1: { ...choices[1], missions: [...choices[1].missions] }, 2: { ...choices[2], missions: [...choices[2].missions] } });
  const row = (p: 1 | 2): string => {
    const c = choices[p];
    return `<div class="uk-sm-row" data-uk-sm-player="${p}"><span class="uk-sm-label">Player ${p}:</span><select class="uk-sel" data-uk-sm-mode="${p}"><option value="tactical"${c.mode === 'tactical' ? ' selected' : ''}>Tactical</option><option value="fixed"${c.mode === 'fixed' ? ' selected' : ''}>Fixed</option></select><button type="button" class="uk-btn" data-uk-sm-select="${p}"${c.mode === 'fixed' ? '' : ' hidden'}>${esc(fixedMissionsButtonText(ctx, c.missions))}</button></div>`;
  };
  const paint = (): void => {
    dialog?.destroy();
    dialog = null;
    el.innerHTML = `<div class="uk-set-head">Secondary Missions:</div>${row(1)}${row(2)}<div class="uk-sm-dialog" data-uk-sm-dialog></div>`;
    for (const p of [1, 2] as const) (el.querySelector(`[data-uk-sm-mode="${p}"]`) as HTMLSelectElement).value = choices[p].mode;
  };
  const set = (p: 1 | 2, c: SecondaryChoice): void => {
    choices = { ...choices, [p]: c };
    paint();
    events.onChange?.(copy());
  };
  const close = (): void => {
    dialog?.destroy();
    dialog = null;
  };
  const api: SecondaryModePicker = {
    el,
    choices: copy,
    open(p) {
      close();
      const req = fixedMissionsRequest(ctx, p, opts.state, choices[p].missions);
      const model: UiModel = { ctx, state: (opts.state ?? { meta: {}, units: {} }) as State, viewer: p, log: [], selectedUnitId: null };
      dialog = mountPrompt(el.querySelector('[data-uk-sm-dialog]') as HTMLElement, model, {
        onAction(a) {
          if (a.type === 'SELECT_FIXED_MISSIONS') {
            // MainMenu._on_fixed_missions_selected
            console.info(`[ui-kit] new game: Player ${p} fixed missions set: ${JSON.stringify(a.mission_ids)}`);
            set(p, { mode: 'fixed', missions: ((a.mission_ids ?? []) as unknown[]).map(String) });
          } else if (a.type === '__UI_CANCEL__') close(); // _on_fixed_selection_cancelled: the choice stays as it was
        },
      }, req);
    },
    destroy() {
      close();
      el.remove();
    },
  };
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    const p = Number(t.getAttribute?.('data-uk-sm-mode')) as 1 | 2;
    if (p !== 1 && p !== 2) return;
    // _on_pN_secondary_mode_changed: Tactical clears the fixed picks; the button shows only in Fixed mode.
    const mode: SecondaryMode = t.value === 'fixed' ? 'fixed' : 'tactical';
    console.info(`[ui-kit] new game: P${p} secondary mode changed to ${mode === 'fixed' ? 'Fixed' : 'Tactical'}`);
    set(p, { mode, missions: mode === 'fixed' ? choices[p].missions : [] });
  });
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest?.('[data-uk-sm-select]');
    if (b) api.open(Number(b.getAttribute('data-uk-sm-select')) as 1 | 2);
  });
  paint();
  return api;
}
