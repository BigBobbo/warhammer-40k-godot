// End-to-end: My models (3D Board → 🧩 Models, mymodels.mjs): the player's own 3D models for their units, kept on
// this device only.
// A stand-in Steam API (the relay server asks it: STEAM_API_URL) describes a Workshop item whose save (BSON, as the
// Workshop's are) and model files this test makes (tests/tts-fixture.mjs: boxes and cylinders, nobody's models) and
// the relay server serves (STATIC_OVERRIDE_DIR). Adeptus Custodes (hulls and jetbikes) vs Orks:
// - 🧩 Models opens the panel over the 3D view; a link that is no Workshop link, an item that does not exist and one
//   that is not Tabletop Simulator's are refused, each with its reason;
// - community models: the panel offers the Workshop items of community.mjs for the armies on the board (Custodes: a
//   Look up button and a link to the item on Steam; the app keeps only its id); Look up asks Steam (the stand-in) for
//   that item and lists its models, an old unit name ("Null Maiden Rhino") given to its datasheet by the item's fix;
// - the test item lists its models: the Custodian Guard (2 poses) and the Land Raider matched to the board's
//   datasheets and ticked, the asset bundle (Prosecutor) named as not drawn, the Text Tool left out;
// - Keep: its files download, 2 models are kept; the Custodian Guard are drawn as the save's figures, the bottom of
//   their own bases on the table, the two poses in turn, each facing the nearest Ork (its nose in front, its pole in
//   the hand it was made with); the Land Raider as the save's hull at its own size (7.2" long), its gun to the enemy;
//   the Orks keep their stand-ins;
// - ↻ turns a model a quarter (the nose to its side, and back), + and − size it, 🗑 removes it (the kit's back);
// - model files: an STL in mm named for the Boyz (on their bases, the nose in front: z up turned to y up) and an OBJ
//   with its texture for the Meganobz (the texture drawn);
// - a Tabletop Simulator save file (JSON) lists the same models and keeps one again (its files already kept);
// - kept on this device: closing and reopening the 3D view, and loading the page again, draw them;
// - in live AR (a stand-in WebXR device) they stand on the table too;
// - Esc closes the panel, not the 3D view; Remove all removes them all (after a confirm);
// - files that do not come (deleted, or on a host that refuses a browser): a pose missing a part is not kept, a model
//   whose texture does not come is, in its colours;
// - on a phone the panel fits the screen.
// No console errors (but the browser's own lines for the look-ups refused on purpose).
//
// Run: cd server && npm run test:e2e:calc:mymodels   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { spawn } from 'child_process';
import http from 'http';
import { mkdtempSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { encodeBSON, fixtureSave, objText, stlText, statue, baseDisc, statueOnBase, hull, pngSolid } from './tts-fixture.mjs';
import { communityFor, communityRows, workshopLink } from '../public/calc/community.mjs';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 20030 + Math.floor(Math.random() * 9);
const BASE = `http://localhost:${PORT}`;
const tmp = mkdtempSync(join(tmpdir(), 'w40k-calc-mine-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const HULLS = readFileSync(join(here, 'fixtures', 'gw-custodes-hulls.txt'), 'utf8');
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const PREINSTALLED = '/opt/pw-browsers/chromium';

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

// ---- the Workshop item's files, served by the relay server at /tts-fixture/
const GOOD = '2883787476', MISSING = '1111111111', OTHER_GAME = '2222222222', DEAD = '3333333333';
// the community item for Adeptus Custodes (community.mjs): the stand-in Steam answers for it with the test shapes and
// a model of an old unit name, which the item's fix gives to its datasheet
const COMMUNITY = communityFor('adeptus-custodes')[0];
const over = join(tmp, 'static'), fx = join(over, 'tts-fixture');
mkdirSync(fx, { recursive: true });
const SAVE = fixtureSave(`${BASE}/tts-fixture`);
const saveBson = encodeBSON(SAVE);
writeFileSync(join(fx, 'save.bson'), saveBson);
const OLD_NAME = Object.keys(COMMUNITY.fix ?? {})[0] ?? 'Null Maiden Rhino', OLD_SHEET = COMMUNITY.fix?.[OLD_NAME] ?? 'Anathema Psykana Rhino';
const communitySave = { ...JSON.parse(JSON.stringify(SAVE)), SaveName: 'Community test shapes' };
communitySave.ObjectStates.push({ ...JSON.parse(JSON.stringify(SAVE.ObjectStates[4])), Nickname: OLD_NAME });
const communityBson = encodeBSON(communitySave);
writeFileSync(join(fx, 'community.bson'), communityBson);
writeFileSync(join(fx, 'base.obj'), objText(baseDisc()));
writeFileSync(join(fx, 'statue.obj'), objText(statue(0)));
writeFileSync(join(fx, 'statue2.obj'), objText(statue(1)));
writeFileSync(join(fx, 'hull.obj'), objText(hull()));
writeFileSync(join(fx, 'gold.png'), pngSolid(16, 16, [201, 162, 39]));

// ---- a stand-in Steam API (GetPublishedFileDetails): the test item, one that is no game's of Tabletop Simulator, none
const steamAsked = [];
const steam = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.method !== 'POST' || req.url !== '/ISteamRemoteStorage/GetPublishedFileDetails/v1/') { res.writeHead(404); res.end(); return; }
    const id = decodeURIComponent(body).match(/publishedfileids\[0\]=(\d+)/)?.[1];
    steamAsked.push(id);
    const d = id === GOOD ? { publishedfileid: id, result: 1, consumer_app_id: 286160, title: 'Test shapes (My models)', file_url: `${BASE}/tts-fixture/save.bson`, file_size: saveBson.length, preview_url: '' }
      : id === COMMUNITY.id ? { publishedfileid: id, result: 1, consumer_app_id: 286160, title: 'Community test shapes', file_url: `${BASE}/tts-fixture/community.bson`, file_size: communityBson.length, preview_url: '' }
      : id === OTHER_GAME ? { publishedfileid: id, result: 1, consumer_app_id: 4000, title: 'A mod of another game', file_url: `${BASE}/tts-fixture/save.bson` }
      : id === DEAD ? { publishedfileid: id, result: 1, consumer_app_id: 286160, title: 'Dead files', file_url: `${BASE}/tts-fixture/dead.bson`, file_size: 1, preview_url: '' }
        : { publishedfileid: id, result: 9 };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ response: { result: 1, resultcount: 1, publishedfiledetails: [d] } }));
  });
});
await new Promise(r => steam.listen(0, '127.0.0.1', r));
const STEAM = `http://127.0.0.1:${steam.address().port}`;
// an item with files that do not come (on a host that answers 404, without CORS: as a file deleted from Steam, or a
// host that refuses a browser): the Custodian Guard's texture, and a part of the Land Raider
const deadSave = { SaveName: 'Dead files', ObjectStates: [JSON.parse(JSON.stringify(SAVE.ObjectStates[1])), JSON.parse(JSON.stringify(SAVE.ObjectStates[4]))] };
deadSave.ObjectStates[0].ChildObjects[0].CustomMesh.DiffuseURL = `${STEAM}/dead/missing.png`;
deadSave.ObjectStates[1].ChildObjects = [{ ...JSON.parse(JSON.stringify(SAVE.ObjectStates[4])), Nickname: '', ChildObjects: [], CustomMesh: { ...SAVE.ObjectStates[4].CustomMesh, MeshURL: `${STEAM}/dead/missing.obj`, DiffuseURL: '' } }];
writeFileSync(join(fx, 'dead.bson'), encodeBSON(deadSave));

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH: join(tmp, 'e2e.db'), STEAM_API_URL: STEAM, STATIC_OVERRIDE_DIR: over }, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('relay server did not come up:\n' + serverLog);
}

async function loadBoard(page, a = HULLS, b = ORKS) {
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', a); await page.click('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', b); await page.click('button[data-action="parse"][data-side="B"]');
  await page.click('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
}
/** The page again (loaded anew, or a second page of the same browser): the app may come back on its Board (it keeps
 * the lists and the view); else the lists are read again. */
async function boardAgain(page, reload = true) {
  if (reload) await page.reload(); else await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('#board-svg, textarea[data-side="A"]', { state: 'visible', timeout: 30000 });
  if (!(await page.isVisible('#board-svg'))) {
    await page.fill('textarea[data-side="A"]', HULLS); await page.click('button[data-action="parse"][data-side="A"]');
    await page.fill('textarea[data-side="B"]', ORKS); await page.click('button[data-action="parse"][data-side="B"]');
    await page.click('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-svg');
  }
}
async function placeAll(page) {
  for (const side of ['A', 'B']) {
    const n = await page.locator(`button[data-action="board-place"][data-side="${side}"]`).count();
    for (let i = 0; i < n; i++) await page.locator(`button[data-action="board-place"][data-side="${side}"]`).first().click();
  }
}
const frames = (p) => p.evaluate(() => window.__v3d?.state.frames ?? -1);
async function waitFrames(p, n = 3) {
  const f0 = await frames(p);
  await p.waitForFunction((f) => (window.__v3d?.state.frames ?? -1) >= f, f0 + n, { timeout: 30000 });
}
const state = (p) => p.evaluate(() => window.__v3d.state);
const unitOf = (s, re) => s.units.find(u => re.test(u.name));
const bearingTo = (p, models) => { let t = null, best = Infinity; for (const q of models) { const dd = Math.hypot(q[0] - p.x, q[1] - p.y); if (dd >= 0.5 && dd < best) { best = dd; t = q; } } return Math.atan2(t[1] - p.y, t[0] - p.x) * 180 / Math.PI; };
const angOff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
/**
 * The vertices of a unit's miniatures as drawn, between heights lo and hi (in the model's own inches, from the bottom
 * of the model: the world height over the miniature's foot, over its scale): each as [forward, left] in the model's
 * own inches, from where it stands along the way it faces (+x of the miniature as drawn). And how many of its meshes
 * have a texture.
 */
const band = (p, key, lo, hi) => p.evaluate(([key, lo, hi]) => {
  const out = [];
  window.__v3d.scene.traverse((o) => {
    if (o.userData.unitKey !== key || !o.userData.kit) return;
    const mini = o.children.find(c => c.userData.kit);
    if (!mini) return;
    o.updateWorldMatrix(true, true);
    const me = mini.matrixWorld.elements, sx = Math.hypot(me[0], me[1], me[2]), sy = Math.hypot(me[4], me[5], me[6]);
    const h = Math.atan2(me[2], me[0]), ch = Math.cos(h), sh = Math.sin(h), pts = [];
    let maps = 0;
    mini.traverse((n) => {
      if (!n.isMesh) return;
      if (n.material?.map) maps++;
      const e = n.matrixWorld.elements, a = n.geometry.attributes.position;
      for (let i = 0; i < a.count; i++) {
        const x = a.getX(i), y = a.getY(i), z = a.getZ(i);
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
        const up = (wy - me[13]) / sy;
        if (up < lo || up > hi) continue;
        const dx = wx - me[12], dz = wz - me[14];
        pts.push([(dx * ch + dz * sh) / sx, (dx * sh - dz * ch) / sx]);
      }
    });
    out.push({ kit: o.userData.kit, pose: Number(String(o.userData.kit).split(':')[2]), pts, maps, foot: mini.position.y });
  });
  return out;
}, [key, lo, hi]);
const range = (pts, i) => [Math.min(...pts.map(q => q[i])), Math.max(...pts.map(q => q[i]))];

let steps = 0;
const errors = [];
function watch(p, tag, logs) {
  // (the look-ups refused on purpose answer 404 / 422: the browser logs those itself)
  p.on('console', (m) => {
    if (m.type() === 'error' && !(/Failed to load resource/.test(m.text()) && new RegExp(`/api/tts-workshop/(${MISSING}|${OTHER_GAME})`).test(m.location()?.url ?? ''))
      && !`${m.text()} ${m.location()?.url ?? ''}`.includes(`${STEAM}/dead/`)) errors.push(`${tag}: ${m.text()}`);
    if (logs && /\[3d\]/.test(m.text())) logs.push(m.text());
  });
  p.on('pageerror', e => errors.push(`${tag}: ${e}`));
}
const shot = async (p, name) => { await p.screenshot({ path: join(SHOTS, name) }); steps++; };

try {
  await waitForServer();
  console.log(`server up on :${PORT} (Steam stand-in ${STEAM})`);
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});

  // --- tablet, landscape
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  const logs = [];
  watch(page, 'tablet', logs);
  const changes = () => logs.filter(l => /my models changed/.test(l)).length;
  /** Do `fn` (a tap in the panel that changes a model) and wait for the board to be drawn again with it. */
  const changed = async (fn) => {
    const n = changes();
    await fn();
    for (let i = 0; i < 300 && changes() <= n; i++) await page.waitForTimeout(50);
    if (changes() <= n) throw new Error('the board was not drawn again after a change to my models');
    await waitFrames(page, 2);
  };
  await loadBoard(page);
  await placeAll(page);
  await page.click('#board-3d');
  await page.waitForSelector('#v3d canvas');
  await page.waitForFunction(() => window.__v3d?.state.kit.status === 'ready', null, { timeout: 30000 });
  await waitFrames(page, 3);
  const s0 = await state(page);
  check('a dot on 🧩 Models: community models for an army on the board (the Custodes), none of mine kept yet', s0.dot && s0.community[0] === COMMUNITY.id && await page.evaluate(() => getComputedStyle(document.querySelector('#v3d-mine'), '::after').content !== 'none') && /community models for Adeptus Custodes/.test(await page.getAttribute('#v3d-mine', 'title')), JSON.stringify({ dot: s0.dot, community: s0.community }));
  const guard0 = unitOf(s0, /Custodian Guard/), lr0 = unitOf(s0, /Land Raider/), boyz0 = unitOf(s0, /Boyz/);
  check('before: the Custodian Guard and the Land Raider are the kit\'s miniatures, no model of mine', guard0 && lr0 && guard0.mine === 0 && lr0.mine === 0 && guard0.kits.length && lr0.kits.length && s0.mine.models === 0, JSON.stringify({ g: guard0?.kits, lr: lr0?.kits, mine: s0.mine }));

  // the panel
  await page.click('#v3d-mine');
  await page.waitForSelector('#mine-panel');
  const panelText = await page.textContent('#mine-panel');
  check('🧩 Models opens My models over the 3D view (kept on this device only, never uploaded)', /kept on this device only/.test(panelText) && /never uploaded/.test(panelText) && await page.isVisible('#mine-url') && /No models kept yet/.test(panelText));
  const statusIs = async (re) => { await page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#mine-status')?.textContent ?? ''), re.source, { timeout: 30000 }); return page.evaluate(() => ({ text: document.querySelector('#mine-status').textContent, bad: document.querySelector('#mine-status').classList.contains('bad') })); };

  // community models: the items of community.mjs for the armies on the board (Custodes v Orks), each with Look up
  const wantRows = communityRows([{ side: 'A', id: 'adeptus-custodes', name: 'Adeptus Custodes' }, { side: 'B', id: 'orks', name: 'Orks' }]);
  const crows = await page.evaluate(() => [...document.querySelectorAll('#mine-community .mine-crow')].map(r => ({ text: r.textContent.replace(/\s+/g, ' ').trim(), id: r.querySelector('button[data-community]')?.dataset.community, href: r.querySelector('a')?.href, target: r.querySelector('a')?.target, rel: r.querySelector('a')?.rel })));
  check('community models: the panel offers the Workshop items for the armies on the board, each with Look up and its Steam page', crows.length === wantRows.length && wantRows.every((w, i) => crows[i].id === w.item.id && crows[i].text.startsWith(w.army) && crows[i].text.includes(w.item.title) && crows[i].href === workshopLink(w.item.id) && crows[i].target === '_blank' && /noopener/.test(crows[i].rel)) && /Made by Tabletop Simulator players/.test(await page.textContent('#mine-community')), JSON.stringify({ crows, want: wantRows.map(w => [w.army, w.item.id]) }));
  check('… the Custodes item first (Custodes are army A)', crows[0]?.id === COMMUNITY.id && /^Adeptus Custodes/.test(crows[0]?.text ?? ''), JSON.stringify(crows[0]));
  await page.click(`#mine-community button[data-community="${COMMUNITY.id}"]`);
  await page.waitForFunction(() => /^Community test shapes/.test(document.querySelector('#mine-pick .mine-sub')?.textContent ?? ''), null, { timeout: 30000 });
  const cpicks = await page.evaluate(() => [...document.querySelectorAll('#mine-pick .mine-pickrow')].map(r => ({ name: r.querySelector('b').textContent, ticked: r.querySelector('input').checked, sheet: r.querySelector('select').value })));
  const cold = cpicks.find(p => p.name === OLD_NAME);
  check('… Look up asks Steam for that item (the link put in the box) and lists its models, matched and ticked', steamAsked.includes(COMMUNITY.id) && await page.inputValue('#mine-url') === workshopLink(COMMUNITY.id) && cpicks.some(p => p.name === 'Custodian Guard' && p.ticked) && cpicks.some(p => p.name === 'Venerable Land Raider' && p.ticked), JSON.stringify(cpicks));
  check(`… an old unit name ("${OLD_NAME}") given to its datasheet (${OLD_SHEET}) by the item's fix, and ticked`, cold?.ticked && cold.sheet === OLD_SHEET && logs.some(l => new RegExp(`community models: Adeptus Custodes: ${COMMUNITY.id}`).test(l)), JSON.stringify(cold));
  await shot(page, 'calc_mine_00_community.png');
  await page.fill('#mine-url', 'my army please');
  await page.click('#mine-look');
  let st = await statusIs(/not a Steam Workshop link/);
  check('a text that is no Workshop link: refused, with what one looks like', st.bad && /filedetails\/\?id=/.test(st.text), st.text);
  await page.fill('#mine-url', `https://steamcommunity.com/sharedfiles/filedetails/?id=${MISSING}`);
  await page.click('#mine-look');
  st = await statusIs(/no such Workshop item/);
  check('a Workshop item that does not exist: refused (the relay server asked Steam)', st.bad && steamAsked.includes(MISSING), st.text);
  await page.fill('#mine-url', OTHER_GAME);
  await page.press('#mine-url', 'Enter');
  st = await statusIs(/not for Tabletop Simulator/);
  check('an item of another game: refused; Enter in the box looks it up', st.bad && steamAsked.includes(OTHER_GAME), st.text);
  check('typing in the panel does not reach the 3D view (it is still open)', await page.isVisible('#v3d canvas'));

  // the test item
  await page.fill('#mine-url', `https://steamcommunity.com/sharedfiles/filedetails/?id=${GOOD}&searchtext=`);
  await page.click('#mine-look');
  await page.waitForSelector('#mine-pick .mine-pickrow', { timeout: 30000 });
  const picks = await page.evaluate(() => [...document.querySelectorAll('#mine-pick .mine-pickrow')].map(r => ({ name: r.querySelector('b').textContent, ticked: r.querySelector('input').checked, sheet: r.querySelector('select').value, more: !!r.closest('details'), poses: /2 poses/.test(r.textContent) })));
  const pickText = await page.textContent('#mine-pick');
  const pg = picks.find(p => p.name === 'Custodian Guard'), plr = picks.find(p => p.name === 'Venerable Land Raider');
  check('the item\'s models: the Custodian Guard (2 poses) and the Land Raider, matched to the board\'s datasheets and ticked', picks.length === 2 && pg?.ticked && /Custodian Guard/.test(pg.sheet) && pg.poses && plr?.ticked && /Land Raider/.test(plr.sheet) && !pg.more && !plr.more, JSON.stringify(picks));
  check('the asset bundle is named as not drawn here; a tool (the Text Tool) is not listed', /Not drawn here[^]*Prosecutor/.test(pickText) && !/Text Tool/.test(pickText) && /Test shapes \(My models\): 2 models that can be drawn, 2 matched to 2 of your datasheets, 2 ticked/.test(pickText), pickText.replace(/\s+/g, ' ').slice(0, 300));
  await shot(page, 'calc_mine_01_workshop_pick.png');
  const sheetOpts = await page.evaluate(() => [...document.querySelectorAll('#mine-pick select')[0].options].map(o => o.textContent));
  check('a model can be given to any datasheet on the board, of either army', sheetOpts.some(t => /Boyz \(army B\)/.test(t)) && sheetOpts.some(t => /Custodian Guard.*\(army A\)/.test(t)), sheetOpts.join(' | '));

  await changed(async () => {
    await page.click('#mine-add');
    st = await statusIs(/Kept \d+ model/);
  });
  check('Keep: 2 models kept on this device (its 5 files downloaded once each)', /Kept 2 models on this device\./.test(st.text) && !st.bad && logs.some(l => /my models: kept 2 models from "Test shapes \(My models\)"/.test(l)), st.text);
  await page.waitForFunction(() => window.__v3d.state.mine.models === 3, null, { timeout: 30000 });
  const s1 = await state(page);
  check('… the dot goes once a model of mine is kept', !s1.dot && await page.evaluate(() => getComputedStyle(document.querySelector('#v3d-mine'), '::after').content === 'none'));
  const g1 = unitOf(s1, /Custodian Guard/), lr1 = unitOf(s1, /Land Raider/), rh1 = unitOf(s1, /Rhino/), orks1 = s1.units.filter(u => u.side === 'B');
  check('the kept models are listed with their source', (await page.locator('#mine-list .mine-item').count()) === 2 && /Kept on this device \(2\)/.test(await page.textContent('#mine-list')) && /2 poses · Tabletop Simulator: Test shapes/.test(await page.textContent('#mine-list')));
  check('the Custodian Guard are my models now, the two poses in turn', g1.mine === g1.models && g1.minis.length === g1.models && g1.minis.every((m, i) => m.kit.endsWith(`:${i % 2}`)), JSON.stringify(g1.minis.map(m => m.kit)));
  check('… each standing on its own base: the bottom of its base on the table (foot 0)', g1.minis.every(m => m.foot === 0), JSON.stringify(g1.minis.map(m => m.foot)));
  const orkAt = orks1.flatMap(u => u.at);
  const offG = g1.minis.map(p => angOff(p.drawn, bearingTo(p, orkAt)));
  check('… each facing the nearest Ork model', offG.every(o => o < 1), offG.map(o => o.toFixed(1)).join(','));
  // the figure's nose (its front, made at +z) is in front of it as drawn; its pole is in its right hand (pose 1: left)
  const noses = await band(page, g1.key, 1.55, 1.75), poles = await band(page, g1.key, 2.2, 3);
  const noseOk = noses.length === g1.models && noses.every(n => n.pts.length && range(n.pts, 0)[0] > 0.1 && range(n.pts, 0)[1] < 0.3 && Math.abs(range(n.pts, 1)[0]) < 0.1);
  check('… its front (the nose made on the figure) to the enemy: the model turned as it was made', noseOk, JSON.stringify(noses.map(n => [n.pts.length, range(n.pts, 0).map(v => v.toFixed(2)), range(n.pts, 1).map(v => v.toFixed(2))])));
  const poleOk = poles.length === g1.models && poles.every(p => p.pts.length && p.pts.every(q => (p.pose === 0 ? q[1] < -0.25 : q[1] > 0.25)));
  check('… its pole in its right hand (the other pose: the left), as made: not mirrored', poleOk, JSON.stringify(poles.map(p => [p.pose, range(p.pts, 1).map(v => v.toFixed(2))])));
  check('… the size of its base on the board (the save\'s 37 mm base on a 40 mm one: 2.75" tall made, ~2.8" drawn)', g1.minis.every(m => m.size.top > 2.7 && m.size.top < 2.9), g1.minis.map(m => m.size.top.toFixed(2)).join(','));
  const lrm = lr1.minis[0], guns = await band(page, lr1.key, 2.3, 2.7);
  check('the Land Raider is the save\'s hull at its own size (7.2" long, 4.4" wide)', lr1.mine === 1 && Math.abs(lrm.size.front - lrm.size.back - 7.2) < 0.05 && Math.abs(lrm.size.side - 2.2) < 0.05, JSON.stringify(lrm.size));
  check('… its gun (made at its front) to the enemy', guns[0]?.pts.length && range(guns[0].pts, 0)[0] > 0.4 && angOff(lrm.drawn, bearingTo(lrm, orkAt)) < 90, JSON.stringify({ gun: guns[0] && range(guns[0].pts, 0), off: angOff(lrm.drawn, bearingTo(lrm, orkAt)) }));
  check('the other datasheets keep theirs: the Rhino the kit\'s, the Orks their stand-ins', rh1.mine === 0 && rh1.kits.length && orks1.every(u => u.mine === 0 && !u.kits.length));
  check('the 3D view\'s debug log: my models read and drawn', logs.some(l => /my models: 3 \(Custodian Guard[^×]*×2, Venerable Land Raider ×1\) in \d+ ms/.test(l)) && logs.some(l => /my models changed: 3 models/.test(l)), logs.filter(l => /my models/.test(l)).join(' | '));
  await page.click('#mine-close');
  check('✕ closes the panel', !(await page.isVisible('#mine-panel')));
  // (the camera: from the nearest Ork's side of the unit, looking at the fronts of its models)
  const aimFrom = async (u, at, dist = 9, h = 5) => {
    const e = at.reduce((a, q) => (Math.hypot(q[0] - u.cx, q[1] - u.cy) < Math.hypot(a[0] - u.cx, a[1] - u.cy) ? q : a));
    await page.evaluate(({ x, y, e, dist, h }) => {
      const v = window.__v3d, dx = e[0] - x, dy = e[1] - y, l = Math.hypot(dx, dy) || 1;
      v.controls.target.set(x, 1.2, y); v.camera.position.set(x + dx / l * dist + dy / l * 3, h, y + dy / l * dist - dx / l * 3); v.controls.update();
    }, { x: u.cx, y: u.cy, e, dist, h });
  };
  await aimFrom(g1, orkAt);
  await waitFrames(page, 4);
  await shot(page, 'calc_mine_02_workshop_models_on_board.png');

  // ↻, + and −, 🗑 (a kept model's row, by its name: the other rows' datasheet lists name its datasheet too)
  const item = (name) => page.locator('#mine-list .mine-item').filter({ has: page.locator('.mine-name', { hasText: name }) });
  await page.click('#v3d-mine');
  await page.waitForSelector('#mine-list .mine-item');
  await changed(() => item('Custodian Guard').locator('button[data-mine="turn"]').click());
  const side = await band(page, g1.key, 1.55, 1.75);
  check('↻ turns a model a quarter: its nose to its side', side.every(n => n.pts.length && Math.abs(range(n.pts, 0)[0]) < 0.1 && range(n.pts, 1).every(v => Math.abs(v) > 0.1)) && /↻ 90°/.test(await item('Custodian Guard').textContent()), JSON.stringify(side.slice(0, 2).map(n => [range(n.pts, 0), range(n.pts, 1)])));
  for (let i = 0; i < 3; i++) await changed(() => item('Custodian Guard').locator('button[data-mine="turn"]').click());
  const back = await band(page, g1.key, 1.55, 1.75);
  check('… four times: back to the front', back.every(n => range(n.pts, 0)[0] > 0.1) && /↻ 0°/.test(await item('Custodian Guard').textContent()));
  for (let i = 0; i < 2; i++) await changed(() => item('Custodian Guard').locator('button[data-mine="bigger"]').click());
  const g2 = unitOf(await state(page), /Custodian Guard/);
  const k2 = g2.minis[0].size.top / g1.minis[0].size.top;
  check('+ twice: 121%, drawn 1.21 times as big', /121%/.test(await item('Custodian Guard').textContent()) && Math.abs(k2 - 1.21) < 0.01, k2.toFixed(3));
  for (let i = 0; i < 2; i++) await changed(() => item('Custodian Guard').locator('button[data-mine="smaller"]').click());
  const g3 = unitOf(await state(page), /Custodian Guard/);
  check('− twice: back to 100%', /100%/.test(await item('Custodian Guard').textContent()) && Math.abs(g3.minis[0].size.top - g1.minis[0].size.top) < 1e-6);
  await changed(() => item('Land Raider').locator('button[data-mine="remove"]').click());
  const s4 = await state(page), lr4 = unitOf(s4, /Land Raider/);
  check('🗑 removes a model: the Land Raider is the kit\'s again', lr4.mine === 0 && lr4.kits.length === 1 && !lr4.kits[0].startsWith('mine:') && lr4.kits[0] === lr0.kits[0] && (await page.locator('#mine-list .mine-item').count()) === 1 && s4.mine.models === 2, JSON.stringify({ kits: lr4.kits, mine: s4.mine }));

  // model files: an STL in mm (z up, front -y: as 3D printing files are) for the Boyz, an OBJ and its texture for the
  // Meganobz (the texture goes with the mesh of the same name)
  const stl = Buffer.from(stlText(statueOnBase())), obj = Buffer.from(objText(statueOnBase())), png = pngSolid(8, 8, [40, 160, 60]);
  await page.setInputFiles('#mine-files', [
    { name: 'Boyz.stl', mimeType: 'model/stl', buffer: stl },
    { name: 'Meganobz.obj', mimeType: 'model/obj', buffer: obj },
    { name: 'Meganobz.png', mimeType: 'image/png', buffer: png },
  ]);
  await page.waitForSelector('#mine-pick .mine-pickrow');
  const fpicks = await page.evaluate(() => [...document.querySelectorAll('#mine-pick .mine-pickrow')].map(r => ({ text: r.textContent.replace(/\s+/g, ' ').trim(), ticked: r.querySelector('input').checked, sheet: r.querySelector('select').value })));
  check('model files: each mesh with its texture, matched to a datasheet by its name and ticked', fpicks.length === 2 && fpicks[0].ticked && fpicks[0].sheet === 'Boyz' && !/\+/.test(fpicks[0].text) && fpicks[1].ticked && fpicks[1].sheet === 'Meganobz' && /Meganobz\.obj \+ Meganobz\.png/.test(fpicks[1].text), JSON.stringify(fpicks));
  await changed(async () => { await page.click('#mine-add'); st = await statusIs(/Kept \d+ model/); });
  await page.waitForFunction(() => window.__v3d.state.mine.models === 4, null, { timeout: 30000 });
  const s5 = await state(page), boyz5 = unitOf(s5, /Boyz/), mega5 = unitOf(s5, /Meganobz/);
  const boyzSheet = boyz5.minis.length;
  check('kept: the Boyz and the Meganobz are drawn as the files\' models', /Kept 2 models/.test(st.text) && boyz5.mine > 0 && boyz5.mine === boyz5.minis.length && mega5.mine === mega5.models, JSON.stringify({ boyz: [boyz5.mine, boyz5.models], mega: [mega5.mine, mega5.models], st: st.text }));
  const bn = await band(page, boyz5.key, 1.55, 1.75), mb = await band(page, mega5.key, 0, 9);
  const bTop = boyz5.minis[0].size.top, bExpect = 1.8 * (0.63 / ((1.46 * 25.4 / 0.94) / 25.4 / 2));
  check('the STL: its mm read as mm (the size of a Boy\'s 32 mm base), stood up (z up), its front to the enemy', bn.every(n => n.pts.length && range(n.pts, 0)[0] > 0.1) && boyz5.minis.every(m => m.foot === 0) && Math.abs(bTop - bExpect) < 0.05, JSON.stringify({ top: bTop, bExpect, nose: bn[0] && range(bn[0].pts, 0) }));
  check('the OBJ: drawn with its texture', mb.length === mega5.models && mb.every(m => m.maps > 0), JSON.stringify(mb.map(m => m.maps)));
  check('the STL\'s normals (0 0 0 in the file, as many STL files have them) worked out from its faces: lit, not black', logs.some(l => /normals are missing or 0 0 0/.test(l)) && await page.evaluate((key) => {
    let ok = 0, all = 0;
    window.__v3d.scene.traverse((o) => { if (o.userData.unitKey !== key || !o.userData.kit) return; o.traverse((n) => { if (!n.isMesh) return; all++; const a = n.geometry.attributes.normal; let z = 0; for (let i = 0; i < a.count; i++) if (Math.hypot(a.getX(i), a.getY(i), a.getZ(i)) < 0.5) z++; if (!z) ok++; }); });
    return all > 0 && ok === all;
  }, boyz5.key));
  check('the Boyz\' Warboss (another datasheet) keeps its stand-in', s5.units.filter(u => u.side === 'B' && !/Boyz|Meganobz/.test(u.name)).every(u => u.mine === 0) && boyzSheet > 0);
  await page.click('#mine-close');
  await page.evaluate(({ a, b }) => {
    const v = window.__v3d, x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    v.controls.target.set(x, 0.8, y); v.camera.position.set(x - dy / l * 11, 7, y + dx / l * 11); v.controls.update();
  }, { a: [boyz5.cx, boyz5.cy], b: [mega5.cx, mega5.cy] });
  await waitFrames(page, 4);
  await shot(page, 'calc_mine_03_model_files.png');

  // a save file (JSON, as Tabletop Simulator writes one): the same models; the Land Raider kept again (its texture is
  // kept already: only its mesh is downloaded again, dropped when it was removed)
  await page.click('#v3d-mine');
  await page.waitForSelector('#mine-panel');
  // (this save has a second model for the Custodian Guard, of one pose: its name as good a match ("Sodality" is a
  // filler word), the model with more poses is the one ticked; the other waits, unticked, its datasheet picked. And a
  // Rhino whose turret is a Unity asset bundle: listed, its datasheet picked, not ticked: it would be drawn without it)
  const save2 = JSON.parse(JSON.stringify(SAVE));
  save2.ObjectStates.push({ ...JSON.parse(JSON.stringify(SAVE.ObjectStates[1])), Nickname: 'Custodian Guard Sodality' });
  save2.ObjectStates.push({ ...JSON.parse(JSON.stringify(SAVE.ObjectStates[4])), Nickname: 'Anathema Psykana Rhino', ChildObjects: [{ Name: 'Custom_Assetbundle', Nickname: '', Transform: SAVE.ObjectStates[4].Transform, CustomAssetbundle: { AssetbundleURL: `${BASE}/tts-fixture/turret.unity3d` } }] });
  await page.setInputFiles('#mine-save', { name: 'Test shapes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(save2, null, 2)) });
  await page.waitForSelector('#mine-pick .mine-pickrow');
  const spicks = await page.evaluate(() => [...document.querySelectorAll('#mine-pick .mine-pickrow')].map(r => ({ name: r.querySelector('b').textContent, ticked: r.querySelector('input').checked, sheet: r.querySelector('select').value, note: /another model for the same datasheet/.test(r.textContent) })));
  const sg = spicks.find(p => p.name === 'Custodian Guard'), sgs = spicks.find(p => p.name === 'Custodian Guard Sodality');
  check('a save file (JSON) lists its models', spicks.map(p => p.name).join(',') === 'Custodian Guard,Venerable Land Raider,Custodian Guard Sodality,Anathema Psykana Rhino', JSON.stringify(spicks));
  const srh = spicks.find(p => p.name === 'Anathema Psykana Rhino');
  check('… a model with an asset bundle part: its datasheet picked, not ticked (it would be drawn without that part)', srh && !srh.ticked && /Rhino/.test(srh.sheet) && /asset bundles: not drawn here, so not ticked/.test(await page.textContent('#mine-pick')), JSON.stringify(srh));
  check('… two for one datasheet: one ticked (as good a name, more poses), the other unticked (its datasheet picked, a tick away)', sg?.ticked && !sg.note && sgs && !sgs.ticked && sgs.note && sg.sheet === sgs.sheet && /Custodian Guard/.test(sg.sheet) && /4 models that can be drawn, 4 matched to 3 of your datasheets, 2 ticked/.test(await page.textContent('#mine-pick')), JSON.stringify(spicks));
  await page.locator('#mine-pick .mine-pickrow').filter({ has: page.locator('b', { hasText: /^Custodian Guard$/ }) }).locator('input[type=checkbox]').uncheck();
  await changed(async () => { await page.click('#mine-add'); st = await statusIs(/Kept \d+ model/); });
  await page.waitForFunction(() => window.__v3d.state.mine.models === 5, null, { timeout: 30000 });
  check('… keeps the ticked one only: the Land Raider mine again', /Kept 1 model on this device\./.test(st.text) && unitOf(await state(page), /Land Raider/).mine === 1, st.text);

  // Esc in the panel closes it, not the 3D view
  await page.focus('#mine-url');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('mine-panel'));
  check('Esc in the panel closes the panel, the 3D view stays', await page.isVisible('#v3d canvas'));

  // kept on this device: closing and opening the 3D view again; loading the page again
  await page.click('#v3d-close');
  await page.waitForFunction(() => !document.getElementById('v3d'));
  await page.click('#board-3d');
  await page.waitForSelector('#v3d canvas');
  await page.waitForFunction(() => !!window.__v3d);
  const s6 = await state(page);
  check('the 3D view opened again draws my models at once', unitOf(s6, /Custodian Guard/).mine === g1.models && unitOf(s6, /Land Raider/).mine === 1 && unitOf(s6, /Boyz/).mine === boyz5.mine, JSON.stringify(s6.mine));
  await page.click('#v3d-close');
  await page.waitForFunction(() => !document.getElementById('v3d'));
  logs.length = 0;
  await boardAgain(page);
  await placeAll(page);
  await page.click('#board-3d');
  await page.waitForSelector('#v3d canvas');
  await page.waitForFunction(() => window.__v3d?.state.mine.models === 5, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__v3d.state.units.some(u => /Custodian Guard/.test(u.name) && u.mine > 0 && u.minis.length === u.models), null, { timeout: 30000 });
  const s7 = await state(page);
  check('the page loaded again: my models are still kept on this device and drawn', unitOf(s7, /Custodian Guard/).mine === g1.models && unitOf(s7, /Land Raider/).mine === 1 && unitOf(s7, /Boyz/).mine === boyz5.mine && unitOf(s7, /Meganobz/).mine === mega5.models, JSON.stringify(s7.units.map(u => [u.name, u.mine])));
  const kept = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('w40k-calc-mymodels', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = (s) => new Promise((res) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); });
    const [models, files] = [await all('models'), await all('files')];
    db.close();
    return { models: models.map(m => ({ name: m.name, sheet: m.sheet, source: m.source, poses: m.variants.length })), files: files.map(f => ({ key: f.key.replace(/^https?:\/\/[^/]+/, ''), size: f.data.size })) };
  });
  check('on this device: 4 models, each file once (4 meshes and a texture from the save, 2 model files and a texture)', kept.models.length === 4 && kept.files.length === 8 && new Set(kept.files.map(f => f.key)).size === 8, JSON.stringify(kept));

  // live AR (a stand-in WebXR device, as e2e-calc-3d.mjs's): my models on the table too
  const ap = await ctx.newPage();
  await ap.setViewportSize({ width: 600, height: 820 });
  watch(ap, 'ar');
  await ap.addInitScript(() => {
    const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    window.__hit = [0.5, 0, 0.5];
    class FakeSession extends EventTarget {
      constructor() { super(); this.enabledFeatures = ['hit-test', 'local', 'dom-overlay']; this.renderState = {}; this.ended = false; }
      updateRenderState(s) { Object.assign(this.renderState, s); }
      async requestReferenceSpace() { return {}; }
      async requestHitTestSource() { return {}; }
      requestAnimationFrame(cb) { return this.ended ? 0 : setTimeout(() => { if (!this.ended) cb(performance.now(), frame); }, 30); }
      cancelAnimationFrame(id) { clearTimeout(id); }
      async end() { this.ended = true; this.dispatchEvent(new Event('end')); }
    }
    const frame = {
      getViewerPose: () => ({ views: [{ projectionMatrix: window.__P, transform: { matrix: window.__V ?? I, inverse: { matrix: window.__Vi ?? I } } }] }),
      getHitTestResults: () => (window.__hit ? [{ getPose: () => ({ transform: { position: { x: window.__hit[0], y: window.__hit[1], z: window.__hit[2] } } }) }] : []),
      getPose: () => null,
    };
    const f = 1 / Math.tan((50 * Math.PI / 180) / 2), asp = 600 / 820, n = 0.01, fr = 20;
    window.__V = new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0.56, 1.0, 0.76, 1]);
    window.__Vi = new Float32Array([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, -0.56, 0.76, -1.0, 1]);
    window.__P = new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (fr + n) / (n - fr), -1, 0, 0, (2 * fr * n) / (n - fr), 0]);
    window.XRWebGLLayer = class { constructor() { this.framebuffer = null; this.framebufferWidth = 600; this.framebufferHeight = 820; } getViewport() { return { x: 0, y: 0, width: 600, height: 820 }; } };
    delete window.XRWebGLBinding;
    Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => (window.__session = new FakeSession()) }, configurable: true });
    window.__tap = () => window.__session.dispatchEvent(new Event('select'));
  });
  await boardAgain(ap, false);
  await placeAll(ap);
  await ap.click('#board-ar');
  await ap.waitForFunction(() => document.body.classList.contains('ar-on') && window.__ar);
  await ap.addStyleTag({ content: 'body.ar-on > #ar-canvas { display: block !important; position: fixed; inset: 0; z-index: 9998; background: #3a4a2a; }' });
  await ap.evaluate(() => { const c = document.getElementById('ar-canvas'); c.width = 600; c.height = 820; });
  const M = 0.0254;
  for (const [x, y] of [[0, 0], [44, 0], [44, 60]]) {
    await ap.evaluate(([a, b]) => { window.__hit = [a, 0, b]; }, [x * M, y * M]);
    await ap.waitForFunction(([a, b]) => { const h = window.__ar?.hit?.pos; return h && Math.abs(h[0] - a) < 1e-6 && Math.abs(h[2] - b) < 1e-6; }, [x * M, y * M]);
    await ap.evaluate(() => window.__tap()); await ap.waitForTimeout(60);
  }
  await ap.waitForFunction(() => !!window.__ar.reg);
  await ap.waitForFunction(() => window.__ar.meshes.plan?.some(o => String(o.userData.kit).startsWith('mine:')), null, { timeout: 30000 });
  // the stand-in camera: from the Orks' side of the Custodian Guard, looking at them
  await ap.evaluate(() => {
    const pos = (o) => [o.matrixWorld.elements[12], o.matrixWorld.elements[13], o.matrixWorld.elements[14]];
    const mid = (os) => { const ps = os.map(pos); return [0, 1, 2].map(i => ps.reduce((a, p) => a + p[i], 0) / ps.length); };
    const plan = window.__ar.meshes.plan, mine = plan.filter(o => String(o.userData.kit).startsWith('mine:') && o.userData.unitKey === plan.find(q => String(q.userData.kit).endsWith(':1'))?.userData.unitKey);
    const at = mid(mine.length ? mine : plan), to = mid(plan.filter(o => !o.userData.kit)), dx = to[0] - at[0], dz = to[2] - at[2], l = Math.hypot(dx, dz) || 1;
    const eye = [at[0] + dx / l * 0.3, at[1] + 0.2, at[2] + dz / l * 0.3], up = [0, 1, 0];
    const sub = (a, b) => a.map((v, i) => v - b[i]), nrm = (a) => { const n = Math.hypot(...a); return a.map(v => v / n); };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const z = nrm(sub(eye, at)), x = nrm(cross(up, z)), y = cross(z, x);
    window.__V = new Float32Array([...x, 0, ...y, 0, ...z, 0, ...eye, 1]);
    window.__Vi = new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
    window.__hit = null;
  });
  await ap.waitForTimeout(300);
  const ar = await ap.evaluate(() => ({ plan: window.__ar.meshes.plan.length, mine: window.__ar.meshes.plan.filter(o => String(o.userData.kit).startsWith('mine:')).length, summary: window.__ar.summary }));
  const nMine = s7.units.reduce((a, u) => a + u.mine, 0);
  check('live AR: my models stand on the table too', ar.mine === nMine && /\d+ mine/.test(ar.summary ?? ''), JSON.stringify({ ...ar, nMine }));
  await shot(ap, 'calc_mine_04_ar.png');
  await ap.click('#ar-end');
  await ap.waitForFunction(() => !document.body.classList.contains('ar-on') && !document.getElementById('ar-ov'));
  await ap.close();

  // Remove all (after a confirm): the board's own models back
  await page.click('#v3d-mine');
  await page.waitForSelector('#mine-clear');
  let asked = '';
  page.once('dialog', (dlg) => { asked = dlg.message(); dlg.accept(); });
  await changed(async () => { await page.click('#mine-clear'); await statusIs(/All your models were removed/); });
  const s8 = await state(page);
  check('Remove all (after a confirm): none kept, the kit\'s miniatures and stand-ins back', /Remove every model kept on this device/.test(asked) && s8.mine.models === 0 && s8.units.every(u => u.mine === 0) && unitOf(s8, /Custodian Guard/).kits.join() === guard0.kits.join() && /No models kept yet/.test(await page.textContent('#mine-list')), JSON.stringify({ asked, mine: s8.mine }));
  check('… and the dot on 🧩 Models is back', s8.dot === true);

  // files that do not come: a pose missing a part is not kept (it would be drawn without it); a texture that does not
  // come leaves the model, in its colours
  await page.fill('#mine-url', DEAD);
  await page.click('#mine-look');
  await page.waitForFunction(() => /^Dead files/.test(document.querySelector('#mine-pick .mine-sub')?.textContent ?? ''), null, { timeout: 30000 });
  await changed(async () => { await page.click('#mine-add'); st = await statusIs(/Kept \d+ model/); });
  const keptDead = await page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('w40k-calc-mymodels');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const q = r.result.transaction('models').objectStore('models').getAll(); q.onerror = () => rej(q.error); q.onsuccess = () => { res(q.result.map(m => ({ name: m.name, poses: m.variants.map(v => v.parts.map(p => ({ file: p.file.split('/').pop(), tex: p.tex }))) }))); r.result.close(); }; };
  }));
  check('a file that does not come: the Land Raider (a part missing) is not kept, the Custodian Guard (its texture missing) is, in its colours', /Kept 1 model on this device; could not download Venerable Land Raider/.test(st.text) && keptDead.length === 1 && keptDead[0].name === 'Custodian Guard' && keptDead[0].poses.length === 1 && keptDead[0].poses[0].length === 2 && keptDead[0].poses[0].every(p => p.tex === null) && logs.some(l => /could not keep .*\/dead\/missing\.obj/.test(l)) && logs.some(l => /could not keep .*\/dead\/missing\.png/.test(l)), JSON.stringify({ st, keptDead }));
  page.once('dialog', (dlg) => dlg.accept());
  await changed(async () => { await page.click('#mine-clear'); await statusIs(/All your models were removed/); });
  await ctx.close();

  // --- phone: the panel fits the screen
  const pctx = await browser.newContext({ ...devices['Pixel 7'] });
  const pp = await pctx.newPage();
  watch(pp, 'phone');
  await loadBoard(pp);
  await pp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Custodian Guard' }).first().tap();
  await pp.tap('#board-3d');
  await pp.waitForSelector('#v3d canvas');
  await pp.tap('#v3d-mine');
  await pp.waitForSelector('#mine-panel');
  const fit = await pp.evaluate(() => { const r = document.getElementById('mine-panel').getBoundingClientRect(), u = document.getElementById('mine-url').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, url: u.width }; });
  check('phone: the panel fits the screen, its link box usable', fit.l >= 0 && fit.r <= fit.w && fit.t >= 0 && fit.b <= fit.h && fit.url > 150, JSON.stringify(fit));
  await shot(pp, 'calc_mine_05_phone_panel.png');
  await pp.tap('#mine-close');
  check('phone: ✕ closes it', !(await pp.isVisible('#mine-panel')));
  await pctx.close();

  check('no console errors', errors.length === 0, errors.join(' | '));
  check(`the relay server logged the look-ups (${steamAsked.length})`, /tts-workshop \d+: 200 "Test shapes \(My models\)"/.test(serverLog) && /tts-workshop \d+: 404/.test(serverLog) && /tts-workshop \d+: 422/.test(serverLog), serverLog.split('\n').filter(l => /tts-workshop/.test(l)).join(' | '));
  await browser.close();
} catch (e) {
  failures++;
  console.error('  FAIL (exception)', e);
} finally {
  server.kill();
  steam.close();
}
console.log(`\n${failures ? 'FAILED' : 'passed'}: ${failures} failure(s), ${steps} screenshots in ${SHOTS}`);
process.exit(failures ? 1 : 0);
