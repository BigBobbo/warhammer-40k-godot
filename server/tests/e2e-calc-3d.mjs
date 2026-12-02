// End-to-end: the Board's 3D view (🧊 3D, view3d.mjs) through real taps.
// Space Wolves (A) vs Orks: every unit placed on the Board, a second plan step; 🧊 3D opens full screen with
// WebGL (from the button on the map's corner), the layout's ruins / areas / objectives and every placed unit drawn; ‹ › walk the plan's steps, Names
// hides the labels, ⬇ Top looks straight down, dragging turns the camera, ✕ Close (or Esc) gives the Board back.
// On a phone it opens and closes too. No console errors.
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

async function loadBoard(page) {
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', SW); await page.click('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', ORKS); await page.click('button[data-action="parse"][data-side="B"]');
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
