// "My models" (3D Board → 🧩 Models): the player's own 3D models for their units, in place of the built-in
// miniatures and stand-in shapes. From a Tabletop Simulator Workshop item (its link), a Tabletop Simulator save
// file, or model files (OBJ, STL, GLB, with a texture image). Kept on this device only (IndexedDB): never uploaded,
// not in backups or shared links. A Workshop item's save and models download from Steam's servers straight to this
// browser; the app's server only looks up which file a Workshop id is (/api/tts-workshop/<id>: Steam's API cannot be
// read from a page).
//
// A model kept: { id, sheet (the datasheet it stands in for), name, source: 'tts' | 'files', from, fp (that
// datasheet's base on the board when it was added: sizes model files whose units are not known), variants: [{ parts:
// [{ file, format: 'obj' | 'stl' | 'glb', tex, color, matrix }] }] (the models of a unit take them in turn), turn
// (degrees, the player's: which way is its front), size (the player's), added }. Its files are kept once each
// (key: the Steam link, or the file's SHA-1). models3d.mjs draws them (loadMine), scene3d.mjs sizes and places them.

import { workshopId, readSave, saveModels, steamHosted } from './tts.mjs';
import { communityRows, workshopLink, boardMatcher } from './community.mjs';

const log = (...a) => console.log('[3d] my models:', ...a);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_FILE = 64 * 1024 * 1024;   // a mesh or texture bigger than this is not kept
const TEX_MAX = 2048;                // a texture is kept at most this big (px): a 4K photoscan texture is 4x the memory

// ---- storage
const DB_NAME = 'w40k-calc-mymodels';
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('this browser keeps no local database')); return; }
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('models')) d.createObjectStore('models', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('the local database could not be opened'));
    r.onblocked = () => reject(new Error('the local database is busy in another tab'));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
async function run(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out;
    const req = fn(s);
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error ?? new Error('the local database refused it'));
    t.onabort = () => reject(t.error ?? new Error('the local database refused it (full?)'));
  });
}
let rev = 0;
/** Changes with every model added, changed or removed (models3d draws them again then). */
export const mineRev = () => rev;
/** The models kept, oldest first. [] when there is no local database. */
export async function listMine() {
  try { return ((await run('models', 'readonly', s => s.getAll())) ?? []).sort((a, b) => (a.added ?? 0) - (b.added ?? 0)); } catch (e) { log('no local database:', String(e?.message ?? e)); return []; }
}
/** A kept file: { key, data (Blob), type, name } or null. */
export async function getFile(key) { return (await run('files', 'readonly', s => s.get(key))) ?? null; }
async function putModel(rec) { await run('models', 'readwrite', s => s.put(rec)); rev++; }
async function hasFile(key) { return !!(await run('files', 'readonly', s => s.getKey(key))); }
async function putFile(f) { await run('files', 'readwrite', s => s.put(f)); }
/** Remove a model (and the files no other model uses). */
export async function removeMine(id) {
  await run('models', 'readwrite', s => s.delete(id));
  rev++;
  await dropUnused();
}
export async function clearMine() {
  await run('models', 'readwrite', s => s.clear());
  await run('files', 'readwrite', s => s.clear());
  rev++;
}
async function dropUnused() {
  const used = new Set((await listMine()).flatMap(r => r.variants.flatMap(v => v.parts.flatMap(p => [p.file, p.tex].filter(Boolean)))));
  const keys = (await run('files', 'readonly', s => s.getAllKeys())) ?? [];
  const gone = keys.filter(k => !used.has(k));
  if (gone.length) await run('files', 'readwrite', (s) => { for (const k of gone) s.delete(k); return null; });
}

// ---- getting files
const kindOf = (u8) => (u8[0] === 0x89 && u8[1] === 0x50 ? 'image/png' : u8[0] === 0xFF && u8[1] === 0xD8 ? 'image/jpeg' : u8[0] === 0x52 && u8[1] === 0x49 && u8[8] === 0x57 ? 'image/webp' : null);
async function sniff(blob) { return kindOf(new Uint8Array(await blob.slice(0, 12).arrayBuffer())); }
/** A texture no bigger than TEX_MAX (as PNG or JPEG as it came). */
async function shrinkImage(blob) {
  const type = (await sniff(blob)) ?? blob.type;
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, TEX_MAX / Math.max(bmp.width, bmp.height));
    if (k >= 1) { bmp.close?.(); return new Blob([blob], { type }); }
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    const out = await new Promise(res => c.toBlob(b => res(b), type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9));
    return out ?? new Blob([blob], { type });
  } catch (e) {
    throw new Error(`not an image this browser can read (${String(e?.message ?? e)})`);
  }
}
async function download(url) {
  const r = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  if (Number(r.headers.get('content-length')) > MAX_FILE) throw new Error('too big');
  const b = await r.blob();
  if (b.size > MAX_FILE) throw new Error('too big');
  return b;
}
async function sha1(blob) {
  const h = await crypto.subtle.digest('SHA-1', await blob.arrayBuffer());
  return Array.from(new Uint8Array(h), x => x.toString(16).padStart(2, '0')).join('');
}

// ---- finding models
/** A Workshop item (link or id): { id, title, groups } (saveModels). Throws with a reason a player can read. */
export async function lookUpWorkshop(text) {
  const id = workshopId(text);
  if (!id) throw new Error('that is not a Steam Workshop link or id (it looks like …/filedetails/?id=1234567890)');
  const r = await fetch(`/api/tts-workshop/${id}`);
  const info = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(info.error ?? `the Workshop could not be asked (HTTP ${r.status})`);
  let bytes;
  try { bytes = new Uint8Array(await (await download(info.file_url)).arrayBuffer()); } catch (e) { throw new Error(`its save could not be downloaded from Steam (${e.message})`); }
  const groups = saveModels(readSave(bytes));
  log(`workshop ${id} "${info.title}": ${groups.length} models, ${groups.filter(g => g.variants.length).length} drawable`);
  return { id, title: info.title || `Workshop item ${id}`, groups };
}
/** A save file (JSON or BSON): { title, groups }. */
export async function readSaveFile(file) {
  const save = readSave(new Uint8Array(await file.arrayBuffer()));
  const groups = saveModels(save);
  log(`save "${file.name}": ${groups.length} models, ${groups.filter(g => g.variants.length).length} drawable`);
  return { title: save.SaveName || file.name, groups };
}

/**
 * Keep models of a save: picks [{ group, sheet, fp }]. Downloads each mesh and texture once (from Steam), then keeps
 * one model per pick. onProgress(done, total). Returns { added, failed: [names], files }.
 */
export async function addFromSave(picks, from, onProgress = () => {}) {
  const urls = [...new Set(picks.flatMap(p => p.group.variants.flatMap(v => v.parts.flatMap(pt => [pt.mesh, pt.tex].filter(Boolean)))))];
  const texUrls = new Set(picks.flatMap(p => p.group.variants.flatMap(v => v.parts.map(pt => pt.tex).filter(Boolean))));
  const bad = new Set();
  let done = 0, i = 0;
  onProgress(0, urls.length);
  const worker = async () => {
    while (i < urls.length) {
      const url = urls[i++];
      try {
        if (!(await hasFile(url))) {
          const b = await download(url);
          const tex = texUrls.has(url);
          await putFile({ key: url, data: tex ? await shrinkImage(b) : b, type: tex ? 'image' : 'model/obj', name: url });
        }
      } catch (e) { bad.add(url); log(`could not keep ${url}: ${String(e?.message ?? e)}`); }
      onProgress(++done, urls.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  let added = 0;
  const failed = [];
  for (const p of picks) {
    // a pose missing a part (its file did not come: deleted from Steam, or on a host that refuses a browser) is not
    // kept: it would be drawn without it; a texture that did not come leaves its part in the part's colour
    const variants = p.group.variants
      .filter(v => v.parts.length && v.parts.every(pt => !bad.has(pt.mesh)))
      .map(v => ({ parts: v.parts.map(pt => ({ file: pt.mesh, format: 'obj', tex: pt.tex && !bad.has(pt.tex) ? pt.tex : null, color: pt.color, matrix: pt.matrix })) }));
    if (!variants.length) { failed.push(p.group.name); continue; }
    await putModel({ id: newId(), sheet: p.sheet, name: p.group.name, source: 'tts', from, fp: p.fp ?? null, variants, turn: 0, size: 1, added: Date.now() + added });
    added++;
  }
  await dropUnused();
  log(`kept ${added} models from "${from}"${failed.length ? `; nothing could be downloaded for ${failed.join(', ')}` : ''}${bad.size ? ` (${bad.size} files failed)` : ''}`);
  return { added, failed, files: urls.length - bad.size };
}

const MESH_EXT = { obj: 'obj', stl: 'stl', glb: 'glb' };
const IMG_EXT = new Set(['png', 'jpg', 'jpeg', 'webp']);
const extOf = (n) => String(n).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
const stemOf = (n) => String(n).replace(/\.[^.]+$/, '').toLowerCase();
/**
 * Model files picked: [{ name, mesh: File, tex: File | null }] (a texture goes with the mesh of the same name, or with
 * the only mesh).
 */
export function pairFiles(files) {
  const list = [...files];
  const meshes = list.filter(f => MESH_EXT[extOf(f.name)]), imgs = list.filter(f => IMG_EXT.has(extOf(f.name)));
  return meshes.map((m) => ({
    name: m.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(),
    mesh: m,
    tex: imgs.find(i => stemOf(i.name) === stemOf(m.name)) ?? imgs.find(i => stemOf(i.name).startsWith(stemOf(m.name))) ?? (meshes.length === 1 && imgs.length === 1 ? imgs[0] : null),
  }));
}
/** Keep model files: picks [{ sheet, fp, name, mesh, tex }]; the files for one datasheet are one model (its poses). */
export async function addFiles(picks) {
  const bySheet = new Map();
  for (const p of picks) { if (!bySheet.has(p.sheet)) bySheet.set(p.sheet, []); bySheet.get(p.sheet).push(p); }
  let added = 0;
  for (const [sheet, ps] of bySheet) {
    const variants = [];
    for (const p of ps) {
      if (p.mesh.size > MAX_FILE || (p.tex && p.tex.size > MAX_FILE)) { log(`${p.mesh.name}: too big, not kept`); continue; }
      const mkey = `file:${await sha1(p.mesh)}`;
      if (!(await hasFile(mkey))) await putFile({ key: mkey, data: new Blob([p.mesh]), type: `model/${MESH_EXT[extOf(p.mesh.name)]}`, name: p.mesh.name });
      let tkey = null;
      if (p.tex) {
        const small = await shrinkImage(p.tex);
        tkey = `file:${await sha1(small)}`;
        if (!(await hasFile(tkey))) await putFile({ key: tkey, data: small, type: 'image', name: p.tex.name });
      }
      variants.push({ parts: [{ file: mkey, format: MESH_EXT[extOf(p.mesh.name)], tex: tkey, color: null, matrix: null }] });
    }
    if (!variants.length) continue;
    await putModel({ id: newId(), sheet, name: ps.map(p => p.name).join(', ').slice(0, 80), source: 'files', from: ps.map(p => p.mesh.name).join(', ').slice(0, 120), fp: ps[0].fp ?? null, variants, turn: 0, size: 1, added: Date.now() + added });
    added++;
  }
  log(`kept ${added} models from files`);
  return { added };
}
/** Change a kept model: { sheet, turn, size }. */
export async function changeMine(id, change) {
  const rec = (await listMine()).find(r => r.id === id);
  if (!rec) return null;
  Object.assign(rec, change);
  await putModel(rec);
  return rec;
}
let idn = 0;
const newId = () => `m${Date.now().toString(36)}${(idn++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// ---- the panel (over the 3D view)
/**
 * Open "My models" in `host` (the 3D view). sheets: [{ name, side, fp }] (the datasheets on the board); armies:
 * [{ side, id (faction id), name, sheets (all its datasheet names) }] (for the community's models of those armies); onChange(): a model was added,
 * changed or removed (draw the board again). Returns { close }.
 */
export function openMine(host, { sheets, armies = [], onChange = () => {} }) {
  host.querySelector('#mine-panel')?.remove();
  const el = document.createElement('div');
  el.id = 'mine-panel'; el.className = 'v3d-mine'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'My models');
  const names = sheets.map(s => s.name);
  const matchAny = boardMatcher(sheets, armies);
  const community = communityRows(armies);
  const sheetOpts = (sel) => `<option value="">— not used —</option>${sheets.map(s => `<option value="${esc(s.name)}"${s.name === sel ? ' selected' : ''}>${esc(s.name)} (${s.side === 'A' ? 'army A' : 'army B'})</option>`).join('')}`;
  el.innerHTML = `<div class="mine-head"><b>🧩 My models</b><span class="grow"></span><button class="chip" id="mine-close" aria-label="Close My models">✕</button></div>
    <p class="mine-note">Your own 3D models for your units, in place of the built-in miniatures and stand-ins: from a Tabletop Simulator Workshop item, a Tabletop Simulator save, or model files (OBJ, STL, GLB, with a texture image). They are kept on this device only: never uploaded, not in backups or shared links. Workshop models download from Steam to this browser.</p>
    ${community.length ? `<div id="mine-community" class="mine-community"><div class="mine-sub">Community models for your armies</div>${community.map(c => `
      <div class="mine-crow"><span class="grow"><b>${esc(c.army)}</b> <span class="muted">· ${esc(c.item.title)} · <a href="${esc(workshopLink(c.item.id))}" target="_blank" rel="noopener noreferrer">Steam Workshop</a></span></span><button class="chip" data-community="${esc(c.item.id)}">Look up</button></div>`).join('')}
      <div class="muted mine-small">Made by Tabletop Simulator players and shared on Steam, not by this app. Looked up, their models download from Steam to this browser and are kept here like your own.</div></div>` : ''}
    <div class="mine-row"><input id="mine-url" class="mine-input" type="url" inputmode="url" placeholder="Steam Workshop link or id" aria-label="Steam Workshop link or id"><button class="chip" id="mine-look">Look up</button></div>
    <div class="mine-row">
      <label class="chip mine-file">📄 Tabletop Simulator save…<input type="file" id="mine-save" accept=".json,.bson,application/json"></label>
      <label class="chip mine-file">📦 Model files…<input type="file" id="mine-files" multiple accept=".obj,.stl,.glb,.png,.jpg,.jpeg,.webp"></label>
    </div>
    <div id="mine-status" class="mine-status" aria-live="polite"></div>
    <div id="mine-pick"></div>
    <div id="mine-list"></div>`;
  host.appendChild(el);
  // under the 3D view's bar (on a phone it takes two or three rows)
  const place = () => {
    const bar = host.querySelector('.v3d-bar');
    if (!bar || !el.isConnected) return;
    const t = Math.round(bar.getBoundingClientRect().bottom - host.getBoundingClientRect().top + 6);
    el.style.top = `${t}px`; el.style.maxHeight = `calc(100% - ${t + 8}px)`;
  };
  place();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  ro?.observe(host);
  const $ = (s) => el.querySelector(s);
  const status = (t, bad = false) => { $('#mine-status').textContent = t; $('#mine-status').classList.toggle('bad', bad); };
  const fpOf = (sheet) => sheets.find(s => s.name === sheet)?.fp ?? null;
  let busy = false;
  const lock = async (fn) => {
    if (busy) return;
    busy = true; el.classList.add('busy');
    try { await fn(); } catch (e) { status(String(e?.message ?? e), true); log('error:', String(e?.message ?? e)); } finally { busy = false; el.classList.remove('busy'); }
  };

  // the models kept
  const drawList = async () => {
    const recs = await listMine();
    $('#mine-list').innerHTML = recs.length ? `<div class="mine-sub">Kept on this device (${recs.length})</div>${recs.map(r => `
      <div class="mine-item" data-id="${esc(r.id)}">
        <div class="mine-name"><b>${esc(r.name)}</b> <span class="muted">${r.variants.length > 1 ? `${r.variants.length} poses · ` : ''}${r.source === 'tts' ? 'Tabletop Simulator' : 'files'}${r.from ? `: ${esc(r.from)}` : ''}</span></div>
        <div class="mine-ctl">
          <select class="mine-sheet" aria-label="Datasheet for ${esc(r.name)}">${sheetOpts(r.sheet)}${r.sheet && !names.includes(r.sheet) ? `<option value="${esc(r.sheet)}" selected>${esc(r.sheet)} (not on this board)</option>` : ''}</select>
          <button class="chip" data-mine="turn" title="Turn it a quarter: which way is its front">↻ ${Number(r.turn ?? 0) % 360}°</button>
          <button class="chip" data-mine="smaller" aria-label="Smaller">−</button><span class="mine-size">${Math.round((r.size ?? 1) * 100)}%</span><button class="chip" data-mine="bigger" aria-label="Bigger">+</button>
          <button class="chip" data-mine="remove" aria-label="Remove ${esc(r.name)}">🗑</button>
        </div>
      </div>`).join('')}<div class="mine-row"><span class="grow"></span><button class="chip" id="mine-clear">Remove all</button></div>` : '<div class="mine-sub muted">No models kept yet.</div>';
    $('#mine-clear')?.addEventListener('click', () => lock(async () => {
      if (!confirm('Remove every model kept on this device?')) return;
      await clearMine(); status('All your models were removed.'); await drawList(); onChange();
    }));
  };
  $('#mine-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mine]'), id = e.target.closest('.mine-item')?.dataset.id;
    if (!b || !id) return;
    lock(async () => {
      const recs = await listMine(), r = recs.find(x => x.id === id);
      if (!r) return;
      const k = b.dataset.mine;
      if (k === 'remove') { await removeMine(id); status(`${r.name}: removed.`); } else if (k === 'turn') await changeMine(id, { turn: ((r.turn ?? 0) + 90) % 360 });
      else await changeMine(id, { size: Math.max(0.3, Math.min(3, Math.round(((r.size ?? 1) * (k === 'bigger' ? 1.1 : 1 / 1.1)) * 100) / 100)) });
      await drawList(); onChange();
    });
  });
  $('#mine-list').addEventListener('change', (e) => {
    const s = e.target.closest('select.mine-sheet'), id = e.target.closest('.mine-item')?.dataset.id;
    if (!s || !id) return;
    lock(async () => { await changeMine(id, { sheet: s.value, fp: fpOf(s.value) }); await drawList(); onChange(); });
  });

  // the models found (a Workshop item, a save, files): pick and keep
  // fix: a community item's names the matcher misses or gets wrong (tts.matchFixed); itemId: a community item's (its
  // models are matched to the datasheets of the armies it is for only)
  const showSave = ({ title, groups }, fix = null, itemId = null) => {
    const match = itemId ? boardMatcher(sheets, armies, itemId) : matchAny;
    const rows = groups.map((g, i) => ({ g, i, m: g.variants.length ? match(g.name, fix) : null }));
    const usable = rows.filter(r => r.g.variants.length), matched = usable.filter(r => r.m), rest = usable.filter(r => !r.m), bundles = rows.filter(r => !r.g.variants.length);
    // one model per datasheet is ticked: its best match (a whole one first: one with Unity asset bundle parts is
    // drawn without them, a rider without his jetbike; then one whose files are all on Steam's servers, which a
    // browser may download from: other hosts often refuse it; then the better name; then more poses); another for the same
    // datasheet waits, unticked (ticked too, the unit takes the poses of both in turn). One with asset bundle parts
    // is never ticked for the player: it can be, by hand.
    const best = new Map();
    const better = (r, b) => (!r.g.bundles !== !b.g.bundles ? !r.g.bundles : steamHosted(r.g) !== steamHosted(b.g) ? steamHosted(r.g)
      : Math.abs(r.m.score - b.m.score) > 1e-9 ? r.m.score > b.m.score : r.g.variants.length > b.g.variants.length);
    for (const r of matched) { const b = best.get(r.m.sheet); if (!b || better(r, b)) best.set(r.m.sheet, r); }
    const ticked = (r) => !!r.m && best.get(r.m.sheet) === r && !r.g.bundles;
    const row = (r) => `<label class="mine-pickrow"><input type="checkbox" data-i="${r.i}"${ticked(r) ? ' checked' : ''}> <span class="grow"><b>${esc(r.g.name)}</b>${r.g.variants.length > 1 ? ` <span class="muted">${r.g.variants.length} poses</span>` : ''}${r.g.bundles ? ' <span class="muted">(some parts are Unity asset bundles: not drawn here, so not ticked)</span>' : ''}${r.m && best.get(r.m.sheet) !== r ? ' <span class="muted">(another model for the same datasheet: tick it to add its poses)</span>' : ''}</span>
      <select data-i="${r.i}" aria-label="Datasheet for ${esc(r.g.name)}">${sheetOpts(r.m?.sheet ?? '')}</select></label>`;
    $('#mine-pick').innerHTML = `<div class="mine-sub">${esc(title)}: ${usable.length} model${usable.length === 1 ? '' : 's'} that can be drawn${matched.length ? `, ${matched.length} matched to ${best.size} of your datasheets, ${matched.filter(ticked).length} ticked` : ''}</div>
      ${matched.map(row).join('')}
      ${rest.length ? `<details class="mine-more"${matched.length ? '' : ' open'}><summary>${rest.length} more (not matched: pick a datasheet to use one)</summary>${rest.map(row).join('')}</details>` : ''}
      ${bundles.length ? `<div class="muted mine-small">Not drawn here (Unity asset bundles only): ${bundles.map(r => esc(r.g.name)).join(', ')}</div>` : ''}
      <div class="mine-row"><span class="grow"></span><button class="chip" id="mine-add">Keep the ticked models</button></div>`;
    $('#mine-pick').onchange = (e) => {
      const sel = e.target.closest('select[data-i]');
      if (sel) { const cb = $(`input[type=checkbox][data-i="${sel.dataset.i}"]`); if (cb) cb.checked = !!sel.value; }
    };
    $('#mine-add').onclick = () => lock(async () => {
      const picks = [...el.querySelectorAll('#mine-pick input[type=checkbox]:checked')].map((cb) => {
        const i = Number(cb.dataset.i), sheet = $(`#mine-pick select[data-i="${i}"]`)?.value;
        return sheet ? { group: groups[i], sheet, fp: fpOf(sheet) } : null;
      }).filter(Boolean);
      if (!picks.length) { status('Tick a model and pick its datasheet first.', true); return; }
      status(`Downloading from Steam…`);
      const r = await addFromSave(picks, title, (n, t) => status(`Downloading from Steam: ${n} of ${t} files…`));
      status(`Kept ${r.added} model${r.added === 1 ? '' : 's'} on this device${r.failed.length ? `; could not download ${r.failed.join(', ')}` : ''}.`, !!r.failed.length && !r.added);
      $('#mine-pick').innerHTML = '';
      await drawList(); onChange();
    });
  };
  const showFiles = (pairs) => {
    if (!pairs.length) { status('No model file in those (OBJ, STL or GLB).', true); return; }
    $('#mine-pick').innerHTML = `<div class="mine-sub">Model files</div>${pairs.map((p, i) => {
      const m = matchAny(p.name);
      return `<label class="mine-pickrow"><input type="checkbox" data-i="${i}"${m ? ' checked' : ''}> <span class="grow"><b>${esc(p.mesh.name)}</b>${p.tex ? ` <span class="muted">+ ${esc(p.tex.name)}</span>` : ''}</span>
        <select data-i="${i}" aria-label="Datasheet for ${esc(p.mesh.name)}">${sheetOpts(m?.sheet ?? '')}</select></label>`;
    }).join('')}<div class="mine-row"><span class="grow"></span><button class="chip" id="mine-add">Keep the ticked models</button></div>`;
    $('#mine-pick').onchange = (e) => {
      const sel = e.target.closest('select[data-i]');
      if (sel) { const cb = $(`input[type=checkbox][data-i="${sel.dataset.i}"]`); if (cb) cb.checked = !!sel.value; }
    };
    $('#mine-add').onclick = () => lock(async () => {
      const picks = [...el.querySelectorAll('#mine-pick input[type=checkbox]:checked')].map((cb) => {
        const i = Number(cb.dataset.i), sheet = $(`#mine-pick select[data-i="${i}"]`)?.value;
        return sheet ? { ...pairs[i], sheet, fp: fpOf(sheet) } : null;
      }).filter(Boolean);
      if (!picks.length) { status('Tick a file and pick its datasheet first.', true); return; }
      const r = await addFiles(picks);
      status(`Kept ${r.added} model${r.added === 1 ? '' : 's'} on this device.`);
      $('#mine-pick').innerHTML = '';
      await drawList(); onChange();
    });
  };
  const look = (text, fix = null, itemId = null) => lock(async () => {
    $('#mine-pick').innerHTML = '';
    status('Asking the Steam Workshop…');
    const found = await lookUpWorkshop(text);
    status(`${found.title}: pick the models to keep.`);
    showSave(found, fix, itemId);
  });
  $('#mine-look').onclick = () => look($('#mine-url').value);
  $('#mine-community')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-community]');
    const c = b && community.find(x => x.item.id === b.dataset.community);
    if (!c) return;
    $('#mine-url').value = workshopLink(c.item.id);
    log(`community models: ${c.army}: ${c.item.id} "${c.item.title}"`);
    look(c.item.id, c.item.fix ?? null, c.item.id);
  });
  $('#mine-url').onkeydown = (e) => { if (e.key === 'Enter') $('#mine-look').click(); };
  $('#mine-save').onchange = (e) => lock(async () => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    showSave(await readSaveFile(f));
    status('Pick the models to keep.');
  });
  $('#mine-files').onchange = (e) => lock(async () => {
    const fs = [...(e.target.files ?? [])]; e.target.value = '';
    showFiles(pairFiles(fs));
  });
  const close = () => { ro?.disconnect(); el.remove(); };
  $('#mine-close').onclick = close;
  // keys typed here are not the 3D view's (Esc closes this first; arrows move in the text box)
  el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
  drawList();
  log(`panel open: ${sheets.length} datasheets on the board${community.length ? `, community models: ${community.map(c => `${c.army} ${c.item.id}`).join(', ')}` : ''}`);
  return { close, el };
}
