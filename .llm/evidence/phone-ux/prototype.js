(() => {
  const css = `
  #topbar{flex-wrap:nowrap!important;padding:2px 6px!important;height:44px;gap:6px!important}
  #topbar>*{flex:none} #btn-surrender,#btn-save-load,#topbar [id*=save],#net-strip,#topbar .mode,#mode-label{display:none!important}
  #topbar button{min-width:44px;min-height:40px}
  .uk-hud.uk-phone{padding:0!important;gap:0!important;grid-template-rows:36px minmax(0,1fr) auto!important}
  .uk-phone .uk-hud-top{height:36px;overflow:hidden} .uk-phone .uk-hud-top .uk-panel{border:0;padding:3px 6px!important}
  .uk-phone .uk-phase-bar{flex-wrap:nowrap!important} .uk-phone .uk-step:not(.uk-active):not([aria-current]){display:none}
  .uk-phone .uk-end,.uk-phone .uk-hud-top [class*=reserv],.uk-phone .uk-skip-overwatch{display:none!important}
  .uk-phone .uk-hud-side{position:relative;overflow:visible!important;z-index:4}
  .uk-phone .uk-hud-side .uk-tabs{order:9;overflow:hidden!important;display:flex}
  .uk-phone .uk-tab{flex:1 1 0!important;min-width:0;min-height:48px;padding:0 2px!important;font-size:12px;border-radius:0!important;overflow:hidden}
  .uk-phone .uk-tab[data-uk-hud-tab=dice],.uk-phone .uk-tab[data-uk-hud-tab=calc]{display:none}
  .uk-phone .uk-hud-pane{position:absolute;left:0;right:0;bottom:100%;max-height:46vh;background:#1b1d22;border-top:2px solid #c9a227;padding:6px;display:none!important}
  body.sheet .uk-phone .uk-hud-pane.on{display:block!important}
  .uk-phone #touch-tools{display:none!important}
  .uk-phase-banner{pointer-events:none;top:0!important;bottom:auto!important;transform:none!important} .uk-pb-rules{display:none}
  .uk-hud-toast{top:90px!important}
  #abar{order:8;display:flex;gap:6px;padding:4px 6px;overflow:hidden;background:#14161b} #abar button{flex:1 1 0;min-width:0;min-height:48px;padding:0 6px;font-size:14px;line-height:1.15} #abar button.p{background:#c9a227;color:#1b1d22;font-weight:700;flex-grow:1.6}
  #rail{position:absolute;right:6px;bottom:8px;display:flex;flex-direction:column;gap:6px;z-index:3} #rail button{width:44px;height:44px;padding:0;background:#22252dcc}
  .uk-phone #phase-frame,.uk-phone .phase-frame{display:none}
  @media (orientation:landscape){
    #topbar{height:40px} #topbar button{min-height:36px}
    .uk-hud.uk-phone{grid-template-columns:minmax(0,1fr) 250px!important;grid-template-rows:36px minmax(0,1fr)!important;grid-template-areas:'board top' 'board side'!important}
    .uk-phone .uk-hud-side{flex-direction:column;overflow:hidden!important} .uk-phone .uk-hud-pane{position:static;max-height:none;flex:1;border:0}
    .uk-phone .uk-hud-pane.on{display:block!important} .uk-phone .uk-tab{min-height:40px;font-size:10px;letter-spacing:-.03em}
    .uk-phone .uk-hud-top{font-size:11px} .uk-hud.uk-phone .uk-hud-prompt{left:auto;width:250px;right:0} #abar{flex-wrap:wrap} #abar button{min-height:44px;flex:1 1 45%}
  }`;
  const start = () => {
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    const MAIN = /^(End This Unit|Confirm|Finish|End .*Phase|Undo Model|Reset Unit|Move |Advance with|.*remains stationary|Shoot|Skip|Select .* for shooting|Declare|Roll|Fight)/;
    const ui = () => window.__game?.play?.mounted?.ui;
    const sync = () => {
      const side = document.querySelector('.uk-phone .uk-hud-side'); if (!side) return;
      for (const p of side.querySelectorAll('.uk-hud-pane')) p.classList.toggle('on', p.dataset.ukTabpane === document.querySelector('.uk-hud').dataset.ukTabActive);
      let bar = document.getElementById('abar'); if (!bar) { bar = document.createElement('div'); bar.id = 'abar'; side.append(bar); }
      const src = [...document.querySelectorAll('.uk-hud-controls button:not([disabled])')].filter(b => MAIN.test(b.innerText.trim() || b.textContent.trim())); const end = document.querySelector('.uk-end:not([disabled])');
      let list = src.sort((a, b) => /^(End This|Confirm)/.test(b.textContent.trim()) - /^(End This|Confirm)/.test(a.textContent.trim()));
      const staged = list.some(b => /^End This/.test(b.textContent.trim())); if (staged) list = list.filter(b => /^(End This|Undo|Reset)/.test(b.textContent.trim()));
      list = list.slice(0, 3); if (!list.length && end) list = [end];
      const key = list.map(b => b.textContent.trim()).join('|'); if (bar.dataset.k === key) return; bar.dataset.k = key; bar.innerHTML = '';
      for (const [i, b] of list.entries()) { const c = document.createElement('button'); c.textContent = b.textContent.trim().replace(/ with .*/, '').replace(/^Move .*/, 'Move').replace(/.*remains stationary/, 'Stay still'); if (!i) c.className = 'p'; const t = b.textContent.trim(); c.onclick = () => ([...document.querySelectorAll('.uk-hud-controls button, .uk-end')].find(x => x.textContent.trim() === t))?.click(); bar.append(c); }
      const bd = document.querySelector('.uk-hud-board'); if (!document.getElementById('rail')) { const r = document.createElement('div'); r.id = 'rail'; for (const [t, f] of [['⌖', () => ui().fitSelection()], ['⤢', () => ui().fitBoard()], ['🛠', () => {}]]) { const b = document.createElement('button'); b.textContent = t; b.onclick = f; r.append(b); } bd.append(r); }
    };
    setInterval(sync, 60);
    document.addEventListener('click', e => { const t = e.target.closest?.('.uk-tab'); if (!t) return; const n = t.dataset.ukHudTab; const same = document.body.dataset.t === n && document.body.classList.contains('sheet'); document.body.classList.toggle('sheet', !same); document.body.dataset.t = n; }, true);
    // touch slop: a press that hits no model goes to the nearest one within 22 px, the whole drag shifted by the same offset
    const SLOP = 22; let off = null;
    const re = (e, dx, dy, tgt) => { const n = new PointerEvent(e.type, { bubbles: true, cancelable: true, composed: true, pointerId: e.pointerId, pointerType: 'touch', isPrimary: e.isPrimary, button: e.button, buttons: e.buttons, clientX: e.clientX + dx, clientY: e.clientY + dy }); n.__p = 1; tgt.dispatchEvent(n); };
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) window.addEventListener(t, e => {
      if (window.__noslop || e.__p || e.pointerType !== 'touch') return;
      if (t === 'pointerdown') {
        off = null; if (!e.isPrimary || !e.target.closest?.('#board-host svg')) return;
        let best = null; for (const m of document.querySelectorAll('#board-host svg g.unit g.model')) { const r = m.getBoundingClientRect(); const cx = r.x + r.width / 2, cy = r.y + r.height / 2; const act = m.closest('g.unit').classList.contains('can-act'); const d = Math.hypot(cx - e.clientX, cy - e.clientY) - Math.min(r.width, r.height) / 2 + (act ? 0 : 6); if (d < SLOP && (!best || d < best.d)) best = { d, cx, cy, m }; }
        if (!best || e.target.closest('g.unit') === best.m.closest('g.unit')) return; off = { id: e.pointerId, dx: best.cx - e.clientX, dy: best.cy - e.clientY, m: best.m };
        e.stopImmediatePropagation(); e.preventDefault(); re(e, off.dx, off.dy, best.m.querySelector('*') ?? best.m);
      } else if (off && off.id === e.pointerId) { e.stopImmediatePropagation(); re(e, off.dx, off.dy, document.querySelector('#board-host svg')); if (t !== 'pointermove') off = null; }
    }, true);
  };
  if (document.head) start(); else addEventListener('DOMContentLoaded', start);
})();
