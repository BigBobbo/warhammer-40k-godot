// Zoom by one tap on a phone (WEB DEVIATION, .llm/web-deviations.md "Phone layout"): "Unit" frames the selected unit
// (Godot's Shift+F), "Board" goes back to the whole board (F). They float over the board's corner, so they are only
// there when they do something, in the corner with the fewest models under them, and never under a dragging finger.
import type { BoardUI } from '@w40k/board/interact';

type Corner = 'br' | 'bl' | 'tr' | 'tl';

export interface ZoomButtons {
  sync(): void;
}

export function mountZoomButtons(ui: BoardUI, boardSlot: HTMLElement): ZoomButtons {
  const host = boardSlot.parentElement as HTMLElement;
  const el = host.ownerDocument.createElement('div');
  el.className = 'zoom-buttons';
  el.setAttribute('data-board-float', '');
  // (the icons are style.css's: an <svg> in here would be taken for the board's)
  el.innerHTML = `<button type="button" data-zoom="unit" aria-label="Zoom to the selected unit"><i></i><span>Unit</span></button><button type="button" data-zoom="board" aria-label="Show the whole board"><i></i><span>Board</span></button>`;
  host.appendChild(el);
  const unitBtn = el.querySelector('[data-zoom="unit"]') as HTMLButtonElement;
  const boardBtn = el.querySelector('[data-zoom="board"]') as HTMLButtonElement;
  // the unit the camera frames now ('' once the player moves the camera)
  let framed = '';
  const place = (): void => {
    const b = host.getBoundingClientRect();
    const me = el.getBoundingClientRect();
    if (me.width === 0) return;
    const spot: { [k in Corner]: [number, number] } = {
      br: [b.right - me.width - 6, b.bottom - me.height - 6], bl: [b.left + 6, b.bottom - me.height - 6],
      tr: [b.right - me.width - 6, b.top + 6], tl: [b.left + 6, b.top + 6],
    };
    const models = [...boardSlot.querySelectorAll('g.unit g.model')].map((m) => m.getBoundingClientRect());
    const under = ([x, y]: [number, number]): number => models.filter((m) => m.right > x && m.left < x + me.width && m.bottom > y && m.top < y + me.height).length;
    let best: Corner = 'br';
    for (const c of ['bl', 'tr', 'tl'] as const) if (under(spot[c]) < under(spot[best])) best = c;
    el.dataset.corner = best;
  };
  let queued = false;
  const sync = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const zoomed = Math.abs(ui.viewZoom - 1) > 0.01;
      const sel = ui.selected;
      if (framed !== '' && (framed !== sel || !zoomed)) framed = '';
      const placed = sel !== '' && boardSlot.querySelector(`g.unit[data-unit="${CSS.escape(sel)}"] g.model`) !== null;
      unitBtn.hidden = !placed || framed === sel;
      boardBtn.hidden = !zoomed;
      el.hidden = unitBtn.hidden && boardBtn.hidden;
      if (!el.hidden) place();
    });
  };
  el.addEventListener('click', (e) => {
    const z = (e.target as HTMLElement).closest<HTMLElement>('[data-zoom]')?.dataset.zoom;
    if (z === 'unit' && ui.fitSelection()) framed = ui.selected;
    else if (z === 'board') ui.fitBoard();
    console.info(`[game] zoom button: ${z}`);
    sync();
  });
  // (BoardUI announces every camera move: pinch, pan, the panel's own zoom buttons, the keys)
  boardSlot.addEventListener('w40k-camera', (e) => {
    if (((e as CustomEvent).detail as { gesture?: string }).gesture !== 'fit_selection') framed = '';
    sync();
  });
  sync();
  return { sync };
}
