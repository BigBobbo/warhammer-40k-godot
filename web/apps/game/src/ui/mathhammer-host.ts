// Godot's in-game Mathhammer panel (MathhammerUI: a toggled side panel, hotkey H "Toggle Mathhammer") in the game app:
// a "🎲 Mathhammer" toggle opening a drawer that holds @w40k/ui-kit's mountMathhammer (the panel and its adapter onto
// the Combat Calc's attack math). The calc's `simulate` is loaded on first open (@w40k/calc-engine: the calc app's
// engine.mjs, aliased in vite.config.mjs, as the ui-kit demo does). The panel reads the live game when it opens:
// attacker = the selected unit (else the first unit of the seat), defender = the first enemy unit, phase = melee
// in the Fight phase, else shooting.
import { hotkeyActions, mountMathhammer } from '@w40k/ui-kit';
import type { Mathhammer, MathhammerOptions, Simulate, UiModel } from '@w40k/ui-kit';
import { Phase } from '@w40k/engine/state';

type Dict = { [key: string]: unknown };

export interface MathhammerHost {
  /** The toggle button: the host may move it into its own bar (play.ts puts it in the top bar, beside Surrender). */
  button: HTMLButtonElement;
  toggle(): Promise<void>;
  isOpen(): boolean;
  panel(): Mathhammer | null;
  destroy(): void;
}

const alive = (u: Dict | undefined): boolean => ((u?.models ?? []) as Dict[]).some((m) => m?.alive !== false);

/** The panel's opening units: the selected unit (else the seat's first), against the first enemy unit. */
export function mathhammerDefaults(model: UiModel): MathhammerOptions | null {
  const units = (model.state.units ?? {}) as { [id: string]: Dict };
  const sel = model.selectedUnitId && alive(units[model.selectedUnitId]) ? model.selectedUnitId : '';
  const attackerId = sel || Object.keys(units).find((id) => Number(units[id].owner ?? 0) === model.viewer && alive(units[id])) || '';
  if (attackerId === '') return null;
  const own = Number(units[attackerId].owner ?? 0);
  const defenderId = Object.keys(units).find((id) => Number(units[id].owner ?? 0) !== own && Number(units[id].owner ?? 0) > 0 && alive(units[id])) ?? '';
  if (defenderId === '') return null;
  return { attackerId, defenderId, phase: Number(model.state.meta?.phase) === Phase.FIGHT ? 'melee' : 'shooting' };
}

export function mountMathhammerHost(host: HTMLElement, model: () => UiModel, loadSimulate: () => Promise<Simulate>): MathhammerHost {
  const doc = host.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'uk-btn gm-mh-toggle';
  button.setAttribute('data-gm-mh-toggle', '');
  button.title = 'Toggle Mathhammer (H)';
  button.textContent = '🎲 Mathhammer';
  const drawer = doc.createElement('aside');
  drawer.className = 'gm-mh-drawer';
  drawer.setAttribute('data-gm-mh-drawer', '');
  drawer.hidden = true;
  drawer.innerHTML = '<button type="button" class="uk-btn gm-mh-close" data-gm-mh-close title="Close (H)">✕</button><div class="gm-mh-body"></div>';
  host.append(button, drawer);
  const body = drawer.querySelector('.gm-mh-body') as HTMLElement;
  let simulate: Simulate | null = null;
  let panel: Mathhammer | null = null;
  const open = async (): Promise<void> => {
    simulate ??= await loadSimulate();
    panel?.destroy();
    panel = null;
    body.innerHTML = '';
    const m = model();
    const init = mathhammerDefaults(m);
    if (init === null) body.innerHTML = '<div class="uk-muted">No unit to analyse.</div>';
    else panel = mountMathhammer(body, m, { ...init, trials: 10000 }, { simulate });
    drawer.hidden = false;
    button.setAttribute('aria-pressed', 'true');
  };
  const close = (): void => {
    drawer.hidden = true;
    button.setAttribute('aria-pressed', 'false');
  };
  const api: MathhammerHost = {
    button,
    async toggle() {
      if (drawer.hidden) await open();
      else close();
    },
    isOpen: () => !drawer.hidden,
    panel: () => panel,
    destroy() {
      doc.removeEventListener('keydown', onKey);
      panel?.destroy();
      button.remove();
      drawer.remove();
    },
  };
  button.addEventListener('click', () => void api.toggle());
  drawer.querySelector('[data-gm-mh-close]')!.addEventListener('click', close);
  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (e.repeat || (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)))) return;
    if (hotkeyActions(e).includes('toggle_mathhammer')) {
      e.preventDefault();
      void api.toggle();
    } else if (e.key === 'Escape' && !drawer.hidden) close();
  };
  doc.addEventListener('keydown', onKey);
  return api;
}
