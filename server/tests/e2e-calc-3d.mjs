// End-to-end: the Board's 3D view (🧊 3D, view3d.mjs) through real taps.
// Space Wolves (A) vs Orks: every unit placed on the Board, a second plan step; 🧊 3D opens full screen with
// WebGL (from the button on the map's corner), the layout's ruins / areas / objectives and every placed unit drawn; ‹ › walk the plan's steps, Names
// hides the labels, ⬇ Top looks straight down, dragging turns the camera, ✕ Close (or Esc) gives the Board back.
// On a phone it opens and closes too. No console errors.
// Adeptus Custodes (A) vs Orks: the Custodes stand as miniatures from the model kit (models/custodes.glb: the service
// worker keeps it for offline use, the 3D view loads it only when a datasheet of the plan is in it, not for the Space
// Wolves), each, as drawn, turned to face the nearest Ork model; the Orks keep their stand-in shapes; tapping a
// miniature (its body, from the side) picks out its unit; a lost and restored WebGL context keeps their gold lit;
// reopening draws them at once. Hulls and jetbikes: a Land Raider drawn bigger than a Rhino on the board's rough
// vehicle footprint, the jetbike Shield-Captain's banner pole behind its jetbike, bikes facing the enemy end-on. In
// live AR (a stand-in WebXR device, as in e2e-calc.mjs) the Custodes are drawn on the table too.
//
// Run: cd server && npm run test:e2e:calc:3d   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, readFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19990 + Math.floor(Math.random() * 9);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-3d-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const SW = readFileSync(join(here, 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const CUSTODES = readFileSync(join(here, 'fixtures', 'nr-custodes-1995.txt'), 'utf8');
const HULLS = readFileSync(join(here, 'fixtures', 'gw-custodes-hulls.txt'), 'utf8');
const PREINSTALLED = '/opt/pw-browsers/chromium';

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'],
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

async function loadBoard(page, a = SW, b = ORKS) {
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', a); await page.click('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', b); await page.click('button[data-action="parse"][data-side="B"]');
  await page.click('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
}
const frames = (p) => p.evaluate(() => window.__v3d?.state.frames ?? -1);
async function waitFrames(p, n = 3) {
  const f0 = await frames(p);
  await p.waitForFunction((f) => (window.__v3d?.state.frames ?? -1) >= f, f0 + n, { timeout: 30000 });
}

try {
  await waitForServer();
  console.log(`server up on :${PORT}`);
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const errors = [];

  // --- tablet, landscape
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  const logs = [];
  page.on('console', m => { if (/^\[3d\]|\[board\] 3D/.test(m.text())) logs.push(m.text()); });
  await loadBoard(page);
  // every unit of both armies on the board (each lands on the first free spot in its deployment zone)
  for (const side of ['A', 'B']) {
    const n = await page.locator(`button[data-action="board-place"][data-side="${side}"]`).count();
    for (let i = 0; i < n; i++) await page.locator(`button[data-action="board-place"][data-side="${side}"]`).first().click();
  }
  await page.click('button[data-action="board-step-add"]');
  await page.waitForSelector('#board-3d');
  const onMap = await page.evaluate(() => { const b = document.getElementById('board-3d').getBoundingClientRect(), m = document.getElementById('board-host').getBoundingClientRect(); return b.top >= m.top && b.right <= m.right && b.top - m.top < 20 && m.right - b.right < 20; });
  check('Board: a 🧊 3D button sits on the map\'s top-right corner', (await page.textContent('#board-3d')).includes('3D') && onMap);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_00_board_2d.png') });

  await page.click('#board-3d');
  await page.waitForSelector('#v3d canvas');
  await waitFrames(page, 5);
  const st = await page.evaluate(() => window.__v3d.state);
  console.log(`  3D state: ${JSON.stringify({ ...st, units: st.units.length })}`);
  const gl = await page.evaluate(() => { const c = document.getElementById('v3d-canvas'); return { w: c.width, h: c.height, gl: !!(c.getContext('webgl2') || c.getContext('webgl')) }; });
  check('🧊 3D opens full screen with a WebGL canvas that is drawing', gl.w >= 1280 && gl.h >= 800 && st.frames >= 5, JSON.stringify(gl));
  check('the layout is drawn: ruin walls, area plates, objectives', st.walls > 5 && st.plates > 5 && st.objectives >= 4, JSON.stringify(st));
  check('the step on screen is the plan\'s (Turn 1 after ＋ Next turn), ‹ › can go back', st.steps.length === 2 && st.step === 1 && /Turn 1/.test(await page.textContent('#v3d-step')));
  const sides = { A: st.units.filter(u => u.side === 'A').length, B: st.units.filter(u => u.side === 'B').length };
  check('every placed unit of both armies is drawn', sides.A >= 8 && sides.B >= 5 && st.models >= 40, JSON.stringify(sides) + ` models ${st.models}`);
  const kinds = new Set(st.units.flatMap(u => u.kinds));
  check('stand-in shapes from keywords and bases: troopers, riders (bikes, Thunderwolves) and a vehicle hull (Battlewagon)', kinds.has('trooper') && kinds.has('rider') && kinds.has('hull'), [...kinds].join(','));
  const bw = st.units.find(u => /Battlewagon/.test(u.name));
  check('the Battlewagon is a vehicle hull', bw?.kinds.includes('hull'), JSON.stringify(bw));
  check('no datasheet of the plan is in a model kit: the 3D view does not load the kit, every model a stand-in shape', st.kit.status === 'idle' && st.kitModels === 0 && logs.some(l => /no datasheet of this plan is in a model kit/.test(l)), JSON.stringify(st.kit));
  await page.screenshot({ path: join(SHOTS, 'calc_3d_01_oblique.png') });

  // telling units apart: each unit of an army its own accent (rims, heads, the dot on its name); characters per model
  for (const side of ['A', 'B']) {
    const us = st.units.filter(u => u.side === side);
    check(`army ${side}: every unit has an accent of its own (${us.length} units)`, new Set(us.map(u => u.accent)).size === us.length, us.map(u => `${u.name}=${u.accent}`).join(', '));
  }
  const wbz = st.units.find(u => /Warboss \+ Boyz/.test(u.name)), logan = st.units.find(u => /Logan Grimnar/.test(u.name)), gh = st.units.find(u => u.name === 'Grey Hunters');
  check('Warboss + Boyz: only the Warboss is a character, not the Boyz', wbz?.characters === 1 && wbz.characterNames[0] === 'Warboss', JSON.stringify(wbz));
  check('Logan Grimnar + Ancient + Terminators: the two leaders are the characters', logan?.characters === 2 && logan.characterNames.some(n => /Logan/.test(n)) && logan.characterNames.some(n => /Ancient/.test(n)), JSON.stringify(logan));
  check('Grey Hunters: no characters, the Pack Leader is their sergeant', gh?.characters === 0 && gh.sergeants === 1 && gh.sergeantNames[0] === 'Grey Hunter Pack Leader', JSON.stringify(gh));
  check('Warboss + Boyz: the Boyz\' Nob is a sergeant (the Warboss a character)', wbz?.sergeants === 1 && wbz.sergeantNames[0] === 'Nob', JSON.stringify(wbz));
  const sgtUnits = st.units.filter(u => u.sergeants > 0).map(u => u.name);
  check('sergeants in every squad that has one (Scouts, Terminators, Outriders, Thunderwolves, Flash Gitz...)', ['Scout Squad (1)', 'Thunderwolf Cavalry (1)', 'Flash Gitz'].every(n => sgtUnits.includes(n)) && sgtUnits.some(n => /Terminator Assault Squad/.test(n)) && sgtUnits.some(n => /Outrider/.test(n)) && !sgtUnits.includes('Meganobz') && !sgtUnits.includes('Battlewagon'), sgtUnits.join(', '));
  check('from far away the characters\' own names are hidden', (await page.evaluate(() => window.__v3d.state.charLabels)) === 0);
  // close up on the Space Wolves' deployment, where their units stand side by side
  await page.evaluate(({ x, y }) => { const v = window.__v3d; v.controls.target.set(x, 0, y); v.camera.position.set(x + 9, 10, y + 13); v.controls.update(); }, { x: logan.cx, y: logan.cy });
  await waitFrames(page, 4);
  const near = await page.evaluate(() => window.__v3d.state);
  check('close up, the characters and sergeants show their own names', near.charLabels >= 2 && near.sgtLabels >= 1, JSON.stringify({ c: near.charLabels, s: near.sgtLabels }));
  await page.screenshot({ path: join(SHOTS, 'calc_3d_06_units_apart.png') });
  await page.evaluate(({ x, y }) => { const v = window.__v3d; v.controls.target.set(x, 0, y); v.camera.position.set(x - 8, 9, y - 10); v.controls.update(); }, { x: wbz.cx, y: wbz.cy });
  await waitFrames(page, 4);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_07_warboss.png') });

  // close-up: turn and zoom on the Orks with the camera controls (a mouse drag turns the view)
  const cam0 = await page.evaluate(() => window.__v3d.camera.position.toArray());
  await page.mouse.move(640, 450); await page.mouse.down(); await page.mouse.move(820, 420, { steps: 8 }); await page.mouse.up();
  await waitFrames(page, 4);
  const cam1 = await page.evaluate(() => window.__v3d.camera.position.toArray());
  check('dragging turns the camera', Math.hypot(cam1[0] - cam0[0], cam1[2] - cam0[2]) > 2, JSON.stringify({ cam0, cam1 }));
  await page.evaluate(() => {
    const st = window.__v3d.state, v = window.__v3d;
    // look at Ork deployment from close by (as a player zooming in)
    v.controls.target.set(22, 0, 52); v.camera.position.set(4, 16, 36); v.controls.update();
  });
  await waitFrames(page, 4);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_02_closeup.png') });

  // --- pick out a unit: tap one of its models (from the top, names off so the tap lands on a model)
  await page.click('#v3d-top'); await page.click('#v3d-labels'); await waitFrames(page, 4);
  const at = await page.evaluate((k) => window.__v3d.screenOf(k), gh.key);
  await page.mouse.click(at.x, at.y);
  await waitFrames(page, 3);
  const sel1 = await page.evaluate(() => window.__v3d.state.selected);
  const panel1 = (await page.textContent('#v3d-sel')).replace(/\s+/g, ' ');
  check('tapping a Grey Hunter picks out Grey Hunters: the panel names them and their Pack Leader', sel1 === gh.key && /Grey Hunters/.test(panel1) && /10 models/.test(panel1) && /Grey Hunter Pack Leader/.test(panel1) && (await page.inputValue('#v3d-find')) === gh.key, `${sel1} | ${panel1}`);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_08_tap_select_top.png') });
  // a tap off the board clears it
  await page.mouse.click(30, 400); await waitFrames(page, 2);
  check('a tap on empty table clears the selection', (await page.evaluate(() => window.__v3d.state.selected)) === null && await page.isHidden('#v3d-sel'));
  // a drag does not pick
  await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 60, at.y + 10, { steps: 5 }); await page.mouse.up(); await waitFrames(page, 2);
  check('a drag turns the camera without picking a unit', (await page.evaluate(() => window.__v3d.state.selected)) === null);
  await page.click('#v3d-labels'); await waitFrames(page, 2);
  // --- Find a unit: the list picks it out and brings the camera to it
  await page.selectOption('#v3d-find', wbz.key);
  await waitFrames(page, 4);
  const sel2 = await page.evaluate(() => ({ s: window.__v3d.state.selected, t: window.__v3d.controls.target.toArray(), d: window.__v3d.camera.position.distanceTo(window.__v3d.controls.target) }));
  const panel2 = (await page.textContent('#v3d-sel')).replace(/\s+/g, ' ');
  check('Find a unit → Warboss + Boyz: picked out, the camera comes to it, the panel names the Warboss (★) and the Nob (▲)', sel2.s === wbz.key && Math.hypot(sel2.t[0] - wbz.cx, sel2.t[2] - wbz.cy) < 0.5 && sel2.d <= 24.5 && /★ Warboss/.test(panel2) && /▲ Nob/.test(panel2), JSON.stringify(sel2) + ' ' + panel2);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_09_find_warboss.png') });
  await page.click('#v3d-prev'); await waitFrames(page, 2);
  check('the selection stays on the Deploy step', (await page.evaluate(() => window.__v3d.state.selected)) === wbz.key);
  await page.click('#v3d-next'); await waitFrames(page, 2);
  // close up on a sergeant: the Boyz' Nob, in the open at the side of the mob (silver crest, silver ring inside its
  // rim, its own name), next to the Warboss (gold rim, banner)
  const wb2 = (await page.evaluate(() => window.__v3d.state)).units.find(u => u.key === wbz.key);
  await page.selectOption('#v3d-find', wb2.key);
  // (the camera over the mob, looking out at the Nob: the ruins round the mob are then behind the camera)
  await page.evaluate(({ at: [x, y], c }) => { const v = window.__v3d, dx = c[0] - x, dy = c[1] - y, l = Math.hypot(dx, dy) || 1; v.controls.target.set(x, 0.6, y); v.camera.position.set(x + dx / l * 3.6, 3.4, y + dy / l * 3.6); v.controls.update(); }, { at: wb2.sergeantAt[0], c: [wb2.cx, wb2.cy] });
  await waitFrames(page, 4);
  check('close up on the Nob: its own name is on', (await page.evaluate(() => window.__v3d.state)).sgtLabels >= 1);
  await page.screenshot({ path: join(SHOTS, 'calc_3d_10_sergeant_closeup.png') });
  await page.click('#v3d-sel-clear'); await waitFrames(page, 2);
  check('✕ on the panel clears the selection', (await page.evaluate(() => window.__v3d.state.selected)) === null && await page.isHidden('#v3d-sel') && (await page.inputValue('#v3d-find')) === '');
  await page.click('#v3d-top');
  await waitFrames(page, 4);
  const top = await page.evaluate(() => window.__v3d.camera.position.toArray());
  check('⬇ Top looks straight down on the board', top[1] > 60 && Math.abs(top[0] - 22) < 0.5, JSON.stringify(top));
  await page.screenshot({ path: join(SHOTS, 'calc_3d_03_top.png') });

  await page.click('#v3d-labels');
  await waitFrames(page, 2);
  const noLab = await page.evaluate(() => window.__v3d.state);
  check('Names off: the labels go, the units stay', !noLab.labels && noLab.meshes === st.meshes && (await page.getAttribute('#v3d-labels', 'aria-pressed')) === 'false');
  await page.click('#v3d-reset');
  await page.click('#v3d-prev');
  await waitFrames(page, 2);
  check('‹ goes to the Deploy step', (await page.evaluate(() => window.__v3d.state.step)) === 0 && /Deploy/.test(await page.textContent('#v3d-step')) && await page.isDisabled('#v3d-prev'));
  await page.screenshot({ path: join(SHOTS, 'calc_3d_04_deploy_nolabels.png') });

  await page.click('#v3d-close');
  await page.waitForFunction(() => !document.getElementById('v3d') && !document.body.classList.contains('v3d-on'));
  check('✕ Close gives the Board back', (await page.locator('#board-svg').count()) === 1 && (await page.evaluate(() => window.__v3d)) === null);
  // again, closed with Esc
  await page.click('#board-3d');
  await page.waitForSelector('#v3d canvas'); await waitFrames(page, 2);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('v3d'));
  check('Esc closes the 3D view too', true);
  check('the debug log says what was drawn', logs.some(l => /\[3d\] open: layout .*walls.*units/.test(l)) && logs.some(l => /\[3d\] ready in \d+ ms/.test(l)), logs.join(' | '));
  await ctx.close();

  // --- Adeptus Custodes as miniatures (the custodes model kit) vs Orks (stand-ins)
  const kctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
  const kp = await kctx.newPage();
  kp.on('console', m => { if (m.type() === 'error') errors.push(`kit: ${m.text()}`); });
  kp.on('pageerror', e => errors.push(`kit: ${e}`));
  const klogs = [];
  kp.on('console', m => { if (/^\[3d\]/.test(m.text())) klogs.push(m.text()); });
  await loadBoard(kp, CUSTODES, ORKS);
  for (const side of ['A', 'B']) {
    const n = await kp.locator(`button[data-action="board-place"][data-side="${side}"]`).count();
    for (let i = 0; i < n; i++) await kp.locator(`button[data-action="board-place"][data-side="${side}"]`).first().click();
  }
  await kp.click('#board-3d');
  await kp.waitForSelector('#v3d canvas');
  await kp.waitForFunction(() => window.__v3d?.state.kit.status === 'ready' && window.__v3d.state.kitModels > 0, null, { timeout: 30000 });
  await waitFrames(kp, 4);
  const ks = await kp.evaluate(() => window.__v3d.state);
  const kA = ks.units.filter(u => u.side === 'A'), kB = ks.units.filter(u => u.side === 'B');
  const nA = kA.reduce((a, u) => a + u.models, 0);
  console.log(`  kit: ${JSON.stringify(ks.kit)}, ${ks.kitModels} of ${ks.models} models; ${kA.map(u => `${u.name}[${u.kits}]`).join(', ')}`);
  check('Custodes: the model kit loads (custodes.glb, 30+ models) and every Custodes model stands as its miniature', ks.kit.status === 'ready' && ks.kit.models >= 30 && ks.kitModels === nA && nA >= 15, JSON.stringify({ kit: ks.kit, kitModels: ks.kitModels, nA }));
  check('the Orks keep their stand-in shapes', kB.length >= 5 && kB.every(u => u.kits.length === 0));
  const ids = new Set(kA.flatMap(u => u.kits));
  check('each datasheet its own miniature: Trajann, Shield-Captain, Allarus, Sentinel Guard, Prosecutors, Telemon', ['trajann', 'shield_captain', 'allarus', 'sentinel_guard', 'prosecutor', 'telemon'].every(i => ids.has(i)), [...ids].join(','));
  // each miniature, as drawn (its mesh's world matrix, not the spec), faces the nearest Ork model from where it stands
  // (their bases are round)
  const bearingTo = (p, models) => { let t = null, best = Infinity; for (const q of models) { const dd = Math.hypot(q[0] - p.x, q[1] - p.y); if (dd >= 0.5 && dd < best) { best = dd; t = q; } } return Math.atan2(t[1] - p.y, t[0] - p.x) * 180 / Math.PI; };
  const angOff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  const orkAt = kB.flatMap(u => u.at), minis = kA.flatMap(u => u.minis);
  const off = minis.map(p => angOff(p.drawn, bearingTo(p, orkAt)));
  check('the miniatures, as drawn, each face the nearest enemy model', minis.length === nA && off.every(o => o < 1), `${minis.length} of ${nA}: ` + off.map(o => o.toFixed(1)).join(','));
  check('the debug log: the kit loaded and the units drawn again as miniatures', klogs.some(l => /models: custodes: \d+ models from custodes\.glb/.test(l)) && klogs.some(l => new RegExp(`miniatures in: ${nA} of \\d+ models`).test(l)) && klogs.some(l => /kit models: \d+ custodes/.test(l)), klogs.filter(l => /models|miniatures|kit/.test(l)).join(' | '));
  const tr = kA.find(u => u.kits.includes('trajann')) ?? kA[0];
  await kp.evaluate(({ x, y }) => { const v = window.__v3d; v.controls.target.set(x, 0.8, y); v.camera.position.set(x + 7, 6, y + 9); v.controls.update(); }, { x: tr.cx, y: tr.cy });
  await waitFrames(kp, 4);
  await kp.screenshot({ path: join(SHOTS, 'calc_3d_11_custodes_miniatures.png') });
  // a lost and restored WebGL context (a phone taking the GPU back): the reflections are made again, the gold stays lit
  // (before 1.174.1 the metal drew near black until the view was reopened)
  const goldPx = () => kp.evaluate(() => {
    const c = document.getElementById('v3d-canvas'), t = document.createElement('canvas'); t.width = c.width >> 2; t.height = c.height >> 2;
    const g = t.getContext('2d'); g.drawImage(c, 0, 0, t.width, t.height);
    const px = g.getImageData(0, 0, t.width, t.height).data; let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 150 && px[i + 1] > 95 && px[i] - px[i + 2] > 80) n++;
    return n;
  });
  const gold0 = await goldPx();
  await kp.evaluate(() => new Promise((res) => {
    const c = document.getElementById('v3d-canvas'), ext = (c.getContext('webgl2') ?? c.getContext('webgl')).getExtension('WEBGL_lose_context');
    c.addEventListener('webglcontextrestored', () => setTimeout(res, 50), { once: true });
    ext.loseContext(); setTimeout(() => ext.restoreContext(), 250);
  }));
  await waitFrames(kp, 6);
  const gold1 = await goldPx();
  check('a lost and restored WebGL context: the reflections are made again, the miniatures\' gold is still lit', gold0 > 300 && gold1 > gold0 * 0.85 && klogs.some(l => /context was restored, the reflections are made again/.test(l)), JSON.stringify({ gold0, gold1 }));
  await kp.screenshot({ path: join(SHOTS, 'calc_3d_11b_custodes_context_restored.png') });
  const tel = kA.find(u => u.kits.includes('telemon'));
  if (tel) {
    // from in front of it (it faces the Orks), at the angle where ruin walls hide the least of it: of a grid of points
    // over it on screen (6 heights, 3 across), the most that are the Telemon itself (its head counts: it must be one)
    const CAMS = [[0, 4.5], [25, 4.5], [-25, 4.5], [0, 7], [45, 6], [-45, 6], [70, 8], [-70, 8], [0, 10]];
    const aim = (cam) => kp.evaluate(({ x, y, f, side, up, key }) => {
      const v = window.__v3d, a = (f + side) * Math.PI / 180;
      v.controls.target.set(x, 1.6, y); v.camera.position.set(x + 6.5 * Math.cos(a), up, y + 6.5 * Math.sin(a)); v.controls.update();
      v.camera.updateMatrixWorld();
      let hits = 0, head = false;
      for (const k of [0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) {
        const p = v.screenOf(key, k);
        for (const dx of [-40, 0, 40]) {
          const u = v.pickAt(p.x + dx, p.y), it = u.what === 'miniature' && u.key === key;
          if (it) hits++;
          if (it && k === 0.8 && dx === 0) head = true;
        }
      }
      return { hits, head };
    }, { x: tel.cx, y: tel.cy, f: tel.face, side: cam[0], up: cam[1], key: tel.key });
    let best = null;
    for (const cam of CAMS) {
      const r = await aim(cam);
      if (r.head && (!best || r.hits > best.hits)) best = { cam, hits: r.hits };
    }
    if (best) await aim(best.cam);
    const seen = best && { side: best.cam[0], up: best.cam[1], visible: `${best.hits}/18` };
    console.log(`  Telemon close-up from ${JSON.stringify(seen)}`);
    await waitFrames(kp, 4);
    await kp.screenshot({ path: join(SHOTS, 'calc_3d_12_custodes_closeup.png') });
  }
  // tap a miniature on its body (from the side and above, names off: near its head, off its base): its unit is picked
  // out. (What is under the tap must be the miniature itself: a tap that only found its base would pass otherwise.)
  const sgd = kA.find(u => u.kits.includes('sentinel_guard')) ?? kA[0];
  await kp.click('#v3d-labels');
  await kp.evaluate(({ x, y }) => { const v = window.__v3d; v.controls.target.set(x, 1.0, y); v.camera.position.set(x + 3, 8, y + 5); v.controls.update(); }, { x: sgd.cx, y: sgd.cy });
  await waitFrames(kp, 4);
  const kat = await kp.evaluate((k) => window.__v3d.screenOf(k, 0.9), sgd.key);
  const under = await kp.evaluate(({ x, y }) => window.__v3d.pickAt(x, y), kat);
  await kp.mouse.click(kat.x, kat.y); await waitFrames(kp, 3);
  check(`tapping a miniature on its body picks out its unit (${sgd.name})`, under.what === 'miniature' && under.key === sgd.key && (await kp.evaluate(() => window.__v3d.state.selected)) === sgd.key, JSON.stringify(under));
  await kp.screenshot({ path: join(SHOTS, 'calc_3d_12b_custodes_tap_selected.png') });
  await kp.click('#v3d-close');
  await kp.waitForFunction(() => !document.getElementById('v3d'));
  // opened again: the kit is in, the miniatures are drawn at once (not fetched again)
  const nLoads = klogs.filter(l => /models: custodes: \d+ models/.test(l)).length;
  await kp.click('#board-3d'); await kp.waitForSelector('#v3d canvas'); await waitFrames(kp, 2);
  const ks2 = await kp.evaluate(() => window.__v3d.state);
  check('opened again: the miniatures are drawn at once, the kit is not loaded again', ks2.kitModels === nA && klogs.filter(l => /models: custodes: \d+ models/.test(l)).length === nLoads, JSON.stringify({ k: ks2.kitModels, nLoads }));
  await kp.keyboard.press('Escape');
  await kp.waitForFunction(() => !document.getElementById('v3d'));
  await kctx.close();

  // --- hulls and jetbikes: a Land Raider and a Rhino on the board's rough vehicle footprint, a jetbike Shield-Captain
  // (a character: a banner), Gyrfalcon jetbikes (long oval bases)
  const hctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true });
  const hp = await hctx.newPage();
  hp.on('console', m => { if (m.type() === 'error') errors.push(`hulls: ${m.text()}`); });
  hp.on('pageerror', e => errors.push(`hulls: ${e}`));
  await loadBoard(hp, HULLS, ORKS);
  for (const side of ['A', 'B']) {
    const n = await hp.locator(`button[data-action="board-place"][data-side="${side}"]`).count();
    for (let i = 0; i < n; i++) await hp.locator(`button[data-action="board-place"][data-side="${side}"]`).first().click();
  }
  await hp.click('#board-3d');
  await hp.waitForSelector('#v3d canvas');
  await hp.waitForFunction(() => window.__v3d?.state.kit.status === 'ready' && window.__v3d.state.kitModels > 0, null, { timeout: 30000 });
  await waitFrames(hp, 4);
  const hs = await hp.evaluate(() => window.__v3d.state);
  const hA = hs.units.filter(u => u.side === 'A'), hB = hs.units.filter(u => u.side === 'B');
  const mini = (id) => hA.flatMap(u => u.minis).find(m => m.kit === id);
  const lr = mini('land_raider'), rh = mini('rhino'), cg = mini('custodian_guard'), cap = mini('captain_jetbike'), bikes = hA.flatMap(u => u.minis).filter(m => m.kit === 'vertus_praetor');
  console.log(`  hulls: ${JSON.stringify({ lr: lr?.size, rh: rh?.size, cg: cg?.size, cap: cap && { size: cap.size, pole: cap.pole }, bikes: bikes.length })}`);
  const len = (m) => m.size.front - m.size.back;
  const gyr = hA.find(u => u.kits.includes('vertus_praetor'));
  check('every model of the list is a miniature (Land Raider, Rhino, Custodian Guard, the jetbike Shield-Captain, Gyrfalcons)', !!(lr && rh && cg && cap && gyr) && bikes.length === gyr.models && bikes.length >= 2 && hs.kitModels === hA.reduce((a, u) => a + u.models, 0), JSON.stringify(hA.map(u => `${u.name}[${u.kits}] ${u.models}`)));
  check('on the board\'s rough vehicle footprint the Land Raider keeps its built size: longer, wider and taller than the Rhino, its roof over a Custodian\'s head', lr && rh && cg && Math.abs(len(lr) - 7.25) < 0.4 && len(lr) > len(rh) + 1.5 && lr.size.side > rh.size.side + 0.4 && lr.size.top > rh.size.top + 0.4 && lr.size.top > cg.size.top, JSON.stringify({ lr: lr?.size, rh: rh?.size, cg: cg?.size }));
  check('the jetbike Shield-Captain\'s banner pole stands behind its jetbike, not through it', cap && cap.pole != null && cap.pole + 0.045 < cap.size.back, JSON.stringify(cap));
  const hOrkAt = hB.flatMap(u => u.at), longOff = [cap, ...bikes].filter(Boolean).map(p => angOff(p.drawn, bearingTo(p, hOrkAt)));
  // (a long base keeps the line it was placed on: of its two ends, the one towards the enemy is the front, so it is at
  // most 90 degrees off the enemy: side-on when placed across the enemy's line)
  check('jetbikes keep their bases\' line and face the end towards the nearest enemy model', longOff.length === 1 + bikes.length && longOff.every(o => o <= 90.001), longOff.map(o => o.toFixed(1)).join(','));
  const hMid = [(lr.x + rh.x + cg.x) / 3, (lr.y + rh.y + cg.y) / 3];
  await hp.click('#v3d-labels');
  await hp.evaluate(({ at: [x, y] }) => { const v = window.__v3d; v.controls.target.set(x, 1.2, y); v.camera.position.set(x + 4, 7.5, y + 13); v.controls.update(); }, { at: hMid });
  await waitFrames(hp, 4);
  await hp.screenshot({ path: join(SHOTS, 'calc_3d_14_custodes_hulls.png') });
  // the jetbike Shield-Captain from its side: the pole behind the jetbike
  const ch = (cap.drawn + 90) * Math.PI / 180;
  await hp.evaluate(({ x, y, c, s }) => { const v = window.__v3d; v.controls.target.set(x, 1.3, y); v.camera.position.set(x + 4.5 * c, 2.6, y + 4.5 * s); v.controls.update(); }, { x: cap.x, y: cap.y, c: Math.cos(ch), s: Math.sin(ch) });
  await waitFrames(hp, 4);
  await hp.screenshot({ path: join(SHOTS, 'calc_3d_15_jetbike_captain_banner.png') });
  await hp.keyboard.press('Escape');
  await hp.waitForFunction(() => !document.getElementById('v3d'));
  await hctx.close();

  // --- live AR with the Custodes (a stand-in WebXR device: scripted hit-test points, a camera looking down at the
  // table from the side; see e2e-calc.mjs, 1.129): the plan's Custodes are miniatures on the table too
  const actx = await browser.newContext({ viewport: { width: 600, height: 820 }, deviceScaleFactor: 1, hasTouch: true });
  await actx.addInitScript(() => {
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
    // a perspective camera (looking down from 1 m over the table's middle until the test aims it)
    const f = 1 / Math.tan((50 * Math.PI / 180) / 2), asp = 600 / 820, n = 0.01, fr = 20;
    window.__V = new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0.56, 1.0, 0.76, 1]);
    window.__Vi = new Float32Array([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, -0.56, 0.76, -1.0, 1]);
    window.__P = new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (fr + n) / (n - fr), -1, 0, 0, (2 * fr * n) / (n - fr), 0]);
    window.XRWebGLLayer = class { constructor() { this.framebuffer = null; this.framebufferWidth = 600; this.framebufferHeight = 820; } getViewport() { return { x: 0, y: 0, width: 600, height: 820 }; } };
    delete window.XRWebGLBinding;
    Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => (window.__session = new FakeSession()) }, configurable: true });
    window.__tap = () => window.__session.dispatchEvent(new Event('select'));
  });
  const ap = await actx.newPage();
  ap.on('pageerror', e => errors.push(`ar: ${e}`));
  ap.on('console', m => { if (m.type() === 'error') errors.push(`ar: ${m.text()}`); });
  await loadBoard(ap, CUSTODES, ORKS);
  for (const side of ['A', 'B']) {
    const n = await ap.locator(`button[data-action="board-place"][data-side="${side}"]`).count();
    for (let i = 0; i < n; i++) await ap.locator(`button[data-action="board-place"][data-side="${side}"]`).first().click();
  }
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
  await ap.waitForFunction(() => window.__ar.meshes.plan?.some(o => o.userData.kit), null, { timeout: 30000 });
  // the stand-in camera: from the Orks' side of the Custodes, looking at them (as a tablet held over the table)
  const aimed = await ap.evaluate(() => {
    const pos = (o) => [o.matrixWorld.elements[12], o.matrixWorld.elements[13], o.matrixWorld.elements[14]];
    const mid = (os) => { const ps = os.map(pos); return [0, 1, 2].map(i => ps.reduce((a, p) => a + p[i], 0) / ps.length); };
    const kit = window.__ar.meshes.plan.filter(o => o.userData.kit), other = window.__ar.meshes.plan.filter(o => !o.userData.kit);
    const at = mid(kit), to = mid(other), dx = to[0] - at[0], dz = to[2] - at[2], l = Math.hypot(dx, dz) || 1;
    const eye = [at[0] + dx / l * 0.42, at[1] + 0.3, at[2] + dz / l * 0.42], up = [0, 1, 0];
    const sub = (a, b) => a.map((v, i) => v - b[i]), nrm = (a) => { const n = Math.hypot(...a); return a.map(v => v / n); };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const z = nrm(sub(eye, at)), x = nrm(cross(up, z)), y = cross(z, x);
    window.__V = new Float32Array([...x, 0, ...y, 0, ...z, 0, ...eye, 1]);
    window.__Vi = new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
    window.__hit = null;
    return { at, eye };
  });
  console.log(`  AR camera: ${JSON.stringify(aimed)}`);
  await ap.waitForTimeout(300);
  const ar = await ap.evaluate(() => ({ plan: window.__ar.meshes.plan.length, kit: window.__ar.meshes.plan.filter(o => o.userData.kit).length, summary: window.__ar.summary }));
  check('AR: the plan\'s Custodes are miniatures on the table too (the Orks stand-ins)', ar.kit === nA && ar.plan > ar.kit && /kit models: \d+ custodes/.test(ar.summary), JSON.stringify(ar));
  await ap.screenshot({ path: join(SHOTS, 'calc_3d_13_ar_custodes_stub.png') });
  await ap.click('#ar-end');
  await ap.waitForFunction(() => !document.body.classList.contains('ar-on') && !document.getElementById('ar-ov'));
  check('AR: End AR puts the Board back', await ap.isVisible('#board-svg'));
  await actx.close();

  // --- phone
  const pctx = await browser.newContext({ ...devices['Pixel 7'] });
  const pp = await pctx.newPage();
  pp.on('console', m => { if (m.type() === 'error') errors.push(`phone: ${m.text()}`); });
  pp.on('pageerror', e => errors.push(`phone: ${e}`));
  await loadBoard(pp);
  for (const n of ['Grey Hunters', 'Thunderwolf Cavalry']) await pp.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  await pp.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Battlewagon' }).first().tap();
  await pp.tap('#board-3d');
  await pp.waitForSelector('#v3d canvas'); await waitFrames(pp, 4);
  const ps = await pp.evaluate(() => window.__v3d.state);
  const bar = await pp.evaluate(() => { const r = document.querySelector('.v3d-bar').getBoundingClientRect(); return { w: r.width, right: r.right, vw: innerWidth }; });
  check('phone: 🧊 3D opens with the 3 placed units, the bar fits the screen', ps.units.length === 3 && bar.right <= bar.vw + 1, JSON.stringify({ units: ps.units.length, bar }));
  await pp.screenshot({ path: join(SHOTS, 'calc_3d_05_phone.png') });
  await pp.tap('#v3d-close');
  await pp.waitForFunction(() => !document.getElementById('v3d'));
  check('phone: ✕ Close', true);
  await pctx.close();

  check('no console errors', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) {
  failures++;
  console.error('E2E error', e);
} finally {
  server.kill();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}
