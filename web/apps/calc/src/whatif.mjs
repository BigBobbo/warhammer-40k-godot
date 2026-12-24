// Play › Table › "🔀 What if…": the what-if (@w40k/whatif) over the calc, on the live table as it stands.
// Loaded on first use (boardview openWhatIf): it brings the game engine, the AI and a Web Worker pool, so the
// calc's own first load is unchanged. The live table becomes the what-if's start through liveTableFor
// (whatif-table.mjs); the panel is the what-if's own (options, Run, the comparison table).
import '@w40k/whatif/whatif.css';
import { mountCalcWhatIf } from '@w40k/whatif/calc-embed';
import { armyToGame } from './adapter.mjs';
import { liveTableFor, liveTableLabel } from './whatif-table.mjs';

let current = null; // { el, handle }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Close the what-if overlay (the pool's workers end with it). */
export function closeWhatIf() {
  if (!current) return;
  try { current.handle?.destroy(); } catch (e) { console.warn('[calc] what-if: close', e); }
  current.el.remove();
  document.body.classList.remove('whatif-open');
  current = null;
  console.log('[calc] what-if: closed');
}

/**
 * Open the what-if over the calc on the live table (boardview boardWhatIfInput) with the tracker's armies and
 * game. Returns the mounted handle (window.__calcWhatIf too, for the e2e).
 */
export async function openWhatIf(input, { armies, game, onPlayBranch } = {}) {
  closeWhatIf();
  const { table, problems } = liveTableFor(input, { armies, game, armyToGame });
  const label = liveTableLabel(armies, game);
  const el = document.createElement('div');
  el.id = 'calc-whatif';
  el.className = 'calc-whatif';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'What if…');
  el.innerHTML = `<div class="calc-whatif-bar"><b>🔀 What if…</b><span class="tiny muted grow" id="calc-whatif-start">${esc(label)} · from the start of this turn</span><button class="btn" id="calc-whatif-close" aria-label="Close the what-if">✕ Close</button></div>
    ${problems.length ? `<div class="warnbox tiny" id="calc-whatif-problems">${problems.map(esc).join('<br>')}</div>` : ''}
    <div id="calc-whatif-app" class="calc-whatif-app"><p class="muted">Loading the game engine and the AI…</p></div>`;
  document.body.appendChild(el);
  document.body.classList.add('whatif-open');
  el.querySelector('#calc-whatif-close').addEventListener('click', () => closeWhatIf());
  const onKey = (e) => { if (e.key === 'Escape' && current?.el === el) { closeWhatIf(); window.removeEventListener('keydown', onKey); } };
  window.addEventListener('keydown', onKey);
  current = { el, handle: null };
  console.log(`[calc] what-if: ${label}; ${Object.keys(table.tokens).length} tokens, ${problems.length} problem(s)`);
  try {
    const { handle, warnings } = await mountCalcWhatIf(el.querySelector('#calc-whatif-app'), { table, label, onPlayBranch });
    if (current?.el !== el) { handle.destroy(); return null; } // closed while loading
    current.handle = handle;
    if (warnings.length) {
      const w = document.createElement('div');
      w.className = 'warnbox tiny';
      w.id = 'calc-whatif-warnings';
      w.innerHTML = warnings.map(esc).join('<br>');
      el.querySelector('#calc-whatif-app').before(w);
    }
    window.__calcWhatIf = handle;
    return handle;
  } catch (e) {
    console.error('[calc] what-if: could not start', e);
    const app = el.querySelector('#calc-whatif-app');
    if (app) app.innerHTML = `<div class="warnbox" id="calc-whatif-error">The what-if could not start on this table: ${esc(e instanceof Error ? e.message : String(e))}</div>`;
    return null;
  }
}
