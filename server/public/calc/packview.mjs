// Event packs: every list of a tournament, built into the app (events/<id>.json, made by tools/gen-event-pack.mjs
// from the event's published lists). Shown in the List library: pick a pack, search it by player, faction or
// detachment, and load any list into army A or B in one tap. The pack is fetched the first time it is opened and
// kept by the service worker for offline use at the venue.
//
// app.js owns the shared state and calls in through initPacks().

let ctx = null;            // { state, esc, renderSheet(), loadListInto(side, text), persist() }

/** The packs the app carries, newest first. `url` is relative to /calc/. */
export const PACKS = [
  { id: 'everwinter-2026', name: 'Everwinter 2026', url: 'events/everwinter-2026.json' },
];

export function initPacks(c) { ctx = c; }

const cache = new Map();   // id → { lists, ...meta } once fetched

function packState() { return (ctx.state.pack ??= { open: null, q: '', busy: false, error: null }); }

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'");

/** Lists of a pack matching the query: every word must appear in the player, faction, detachments or disposition. */
export function packMatches(lists, q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return lists;
  return lists.filter(l => {
    const hay = norm([l.player, l.faction, ...(l.detachments ?? []), l.disposition, l.name].join(' '));
    return words.every(w => hay.includes(w));
  });
}

function rowHtml(l, i) {
  const { esc } = ctx;
  const dets = (l.detachments ?? []).join(', ');
  return `<div class="pick" style="cursor:default" data-pack-list="${i}">
      <div class="grow"><div class="title">${esc(l.player)}</div>
        <div class="muted tiny">${esc(l.faction ?? '?')}${dets ? ` · ${esc(dets)}` : ''}${l.disposition ? ` · ${esc(l.disposition)}` : ''}${l.points ? ` · ${l.points} pts` : ''}</div></div>
      <button class="btn" data-action="pack-load" data-i="${i}" data-side="A" aria-label="Load ${esc(l.player)} into army A">→ A</button>
      <button class="btn" data-action="pack-load" data-i="${i}" data-side="B" aria-label="Load ${esc(l.player)} into army B">→ B</button></div>`;
}

/** The rows for the open pack and the current query (also re-drawn alone while typing). */
export function packRowsHtml() {
  const ps = packState(), p = cache.get(ps.open);
  if (!p) return '';
  const shown = packMatches(p.lists.map((l, i) => ({ ...l, i })), ps.q);
  return `<div class="tiny muted" id="pack-count" style="margin:4px 0">${shown.length === p.lists.length ? `${p.lists.length} lists` : `${shown.length} of ${p.lists.length} lists`}</div>
    ${shown.map(l => rowHtml(l, l.i)).join('') || '<p class="hint">No list matches.</p>'}`;
}

/** The List library's "Event lists" section. */
export function packSectionHtml() {
  const { esc } = ctx;
  const ps = packState();
  const open = ps.open ? PACKS.find(p => p.id === ps.open) : null;
  const p = open ? cache.get(open.id) : null;
  const buttons = PACKS.map(k => `<button class="btn${ps.open === k.id ? ' primary' : ''}" data-action="pack-open" data-id="${esc(k.id)}" id="pack-btn-${esc(k.id)}">🏆 ${esc(k.name)}${cache.get(k.id) ? ` · ${cache.get(k.id).lists.length}` : ''}</button>`).join(' ');
  const body = !open ? ''
    : ps.busy ? '<p class="hint" id="pack-busy">Loading the lists…</p>'
      : ps.error ? `<div class="warnbox" id="pack-error">${esc(ps.error)}</div>`
        : p ? `<div class="tiny muted" style="margin-top:6px">${esc(p.name)}${p.date ? ` · ${esc(p.date)}` : ''}${p.source ? ` · lists from ${esc(p.source)}` : ''}</div>
          <input class="sel" type="search" data-input="pack-q" id="pack-q" value="${esc(ps.q)}" placeholder="Search player, faction, detachment…" aria-label="Search the event's lists" style="width:100%;margin-top:6px">
          <div id="pack-rows">${packRowsHtml()}</div>` : '';
  return `<h3 style="margin-top:16px">Event lists</h3>
    <p class="hint">Every list of an event, built in. Load your opponent's list into A or B.</p>
    <div class="row" style="gap:6px;flex-wrap:wrap" id="pack-buttons">${buttons}</div>
    <div class="section" id="pack-body">${body}</div>`;
}

async function fetchPack(id) {
  const k = PACKS.find(p => p.id === id), ps = packState();
  if (!k || cache.has(id)) return;
  ps.busy = true; ps.error = null;
  try {
    const r = await fetch(k.url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    cache.set(id, data);
    console.log(`[calc] event pack "${k.name}": ${data.lists.length} lists`);
  } catch (e) {
    ps.error = `Could not load the ${k.name} lists (${e.message}). They are fetched once, then kept on this device.`;
    console.log(`[calc] event pack "${k.name}" failed: ${e.message}`);
  }
  ps.busy = false;
  if (ctx.state.sheet === 'library') ctx.renderSheet();
}

/** A click with data-action pack-*: true when handled. */
export function packAction(action, el) {
  const ps = packState();
  if (action === 'pack-open') {
    const id = el.dataset.id;
    ps.open = ps.open === id ? null : id;
    ctx.renderSheet();
    if (ps.open) fetchPack(id);
    return true;
  }
  if (action === 'pack-load') {
    const p = cache.get(ps.open), l = p?.lists[Number(el.dataset.i)];
    if (!l) return true;
    ctx.loadListInto(el.dataset.side, l.text);
    console.log(`[calc] event pack list "${l.player}" (${l.faction}) loaded into ${el.dataset.side}`);
    ctx.state.sheet = null;
    ctx.changed();
    return true;
  }
  return false;
}

/** Typing in the pack's search box: re-draws the rows only, so the box keeps focus. */
export function packInput(el) {
  if (el.dataset.input !== 'pack-q') return false;
  packState().q = el.value;
  const rows = document.getElementById('pack-rows');
  if (rows) rows.innerHTML = packRowsHtml();
  return true;
}
