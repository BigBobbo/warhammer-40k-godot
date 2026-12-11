// End-to-end: 📌 standing unit notes (unitnotes.mjs) and unit details on the Board (1.209.0): the enhancement and
// Warlord under each unit's name and on the map, the 📋 Datasheet of the selected unit, and a 📌 note that is still
// there with another opponent (a new plan) and after a reload. Default list "A" (Custodes, two Telemons) v Orks.
//
// Run: cd server && npm run test:e2e:calc:unitnotes   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const PORT = Number(process.env.E2E_PORT) || 19900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-unitnotes-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const SW = readFileSync(join(here, 'fixtures', 'gw-space-wolves-2000-v17.txt'), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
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


const PREINSTALLED = '/opt/pw-browsers/chromium';
try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (notes|datasheet)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const board = () => page.evaluate(() => { const b = window.__calc.board(); return { tokens: b.tokens }; });
  const loadList = async (side, text) => {
    await page.tap('#tab-armies');
    await page.fill(`textarea[data-side="${side}"]`, text);
    await page.tap(`button[data-action="parse"][data-side="${side}"]`);
  };
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  async function tapTok(tk) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const t = (await board()).tokens.find(x => x.tk === tk), p = await toScreen(t.x, t.y);
    await page.mouse.click(p.x, p.y);
  }
  const keyOf = (name) => page.evaluate((n) => window.__calc.state.armies.A.units.find(u => u.name === n)?.key, name);
  const toBoard = async () => {
    await page.tap('#tab-board');
    await page.waitForSelector('#board-svg');
    await page.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
    await page.tap('button[data-action="board-variant"][data-value="2"]');
  };
  const place = (name) => page.locator('button[data-action="board-place"][data-side="A"]', { hasText: name }).first().tap();

  // a fresh device: army A is list "A" (the default list)
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.waitForFunction(() => window.__calc?.state?.armies?.A?.name === 'A');
  await loadList('B', ORKS);
  await toBoard();
  const t1 = await keyOf('Telemon Heavy Dreadnought (1)'), t2 = await keyOf('Telemon Heavy Dreadnought (2)'), tr = await keyOf('Trajann Valoris + Allarus Custodians');

  // --- 1. the units to place (a phone: the Place strip): enhancement and Warlord after the name
  const chip = (k) => page.textContent(`#board-tray button[data-action="board-place"][data-key="${k}"]`);
  check('Place strip: each Telemon shows its enhancement', /\(1\) 🎖Memento/.test(await chip(t1)) && /\(2\) 🎖Augury/.test(await chip(t2)), `${await chip(t1)} | ${await chip(t2)}`);
  check('Place strip: Trajann\'s unit shows 👑', /👑/.test(await chip(tr)));
  await place('Telemon Heavy Dreadnought (1)');
  await place('Telemon Heavy Dreadnought (2)');
  await place('Trajann Valoris');
  const lab = await page.evaluate(() => [...document.querySelectorAll('#board-svg g.tok > text')].map(t => t.textContent));
  await page.locator('#board-host').screenshot({ path: join(SHOTS, 'calc_unitnotes_0_map.png') });
  check('map: the Telemons\' names end with their enhancement', lab.some(s => /\(1\) 🎖Memento/.test(s)) && lab.some(s => /\(2\) 🎖Augury/.test(s)), lab.join(' | '));

  // --- 2. the selected unit: 📋 Datasheet
  await tapTok(`A:${t2}`);
  await page.waitForSelector('#board-ds-fold', { state: 'attached' });
  check('selected unit: its enhancement under its name', /🎖 Augury Uplink/.test(await page.textContent(`[data-badge="${t2}"]`)));
  await page.tap('#board-ds-fold > summary');
  await page.waitForSelector('#board-datasheet');
  const ds = (await page.textContent('#board-datasheet')).replace(/\s+/g, ' ');
  const rows = await page.$$eval('#board-ds-stats tbody tr', trs => trs.map(r => [...r.cells].map(c => c.textContent)));
  check('datasheet: the enhancement and its rules', (await page.locator('[data-ds-enh="Augury Uplink"]').count()) === 1 && /Augury Uplink/.test(ds) && ds.length > 200, ds.slice(0, 200));
  check('datasheet: the profile (M T Sv W Ld OC)', rows.length >= 1 && rows[0].length === 7 && /\d+"/.test(rows[0][1]) && /\d\+/.test(rows[0][3]), JSON.stringify(rows));
  check('datasheet: the weapons', (await page.locator('#board-datasheet [data-ds-weapon]').count()) >= 2);
  await page.locator('#board-ds-fold').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_unitnotes_1_datasheet.png') });
  await tapTok(`A:${tr}`);
  await page.waitForSelector('#board-datasheet [data-ds-warlord]');
  check('datasheet: the Warlord (on Trajann)', /Warlord.*Trajann Valoris/.test((await page.textContent('[data-ds-warlord]')).replace(/\s+/g, ' ')));

  // --- 3. a 📌 standing note on the Augury Uplink Telemon
  await tapTok(`A:${t2}`);
  await page.waitForSelector('#board-notes-fold', { state: 'attached' });
  if (!(await page.isVisible('#board-unote'))) await page.tap('#board-notes-fold > summary');
  check('notes: a 📌 field for every plan with list "A", above this plan\'s fields', /Every plan with list “A”/.test(await page.textContent('#board-unit-notes')) && await page.isVisible('#board-unote') && await page.isVisible('#board-note-why'));
  await page.fill('#board-unote', 'Deep strike Turn 2; Augury Uplink: keep it near the Allarus');
  await page.locator('#board-note-why').focus();
  const stored = () => page.evaluate(() => JSON.stringify(window.__calc.state.board.uNotes));
  check('kept for the list and the unit', /"Adeptus Custodes\|A":\{"Telemon Heavy Dreadnought \[Augury Uplink\]":"Deep strike Turn 2; Augury Uplink: keep it near the Allarus"\}/.test(await stored()), await stored());
  check('the notes card lists it with 📌', /📌 Deep strike Turn 2/.test(await page.textContent(`#board-notes [data-unote="A:${t2}"]`)));
  check('not part of the plan (nothing on its position)', (await page.evaluate((k) => window.__calc.board().plan.steps[0].tokens[k]?.note ?? null, `A:${t2}`)) === null);

  // --- 3b. 📌 Keep for every plan: this plan's note on the other Telemon copied into its standing note
  await tapTok(`A:${t1}`);
  await page.waitForSelector(`#board-unit-notes[data-tk="A:${t1}"]`, { state: 'attached' });
  if (!(await page.isVisible('#board-unote'))) await page.tap('#board-notes-fold > summary');
  await page.tap('#board-unit-notes button[data-tag="strike"]');
  await page.fill('#board-note-why', 'Memento Moritoi: first into their line');
  await page.locator('#board-note-next').focus();
  await page.fill('#board-note-next', 'Turn 2: charge the biggest threat');
  await page.locator('#board-note-why').focus();
  await page.tap('#board-unote-keep');
  await page.waitForSelector('#board-unote-msg');
  const kept = await page.evaluate(() => window.__calc.state.board.uNotes['Adeptus Custodes|A']?.['Telemon Heavy Dreadnought [Memento Moritoi]']);
  check('📌 Keep for every plan: the plan\'s note (tag, why, next) becomes the unit\'s 📌 note', kept === 'Strike: Memento Moritoi: first into their line → Turn 2: charge the biggest threat' && (await page.inputValue('#board-unote')) === kept && /Kept for every plan with list “A”/.test(await page.textContent('#board-unote-msg')), String(kept));
  check('the plan\'s own note stays as it was', (await page.evaluate((k) => window.__calc.board().plan.steps[0].tokens[k]?.note?.why, `A:${t1}`)) === 'Memento Moritoi: first into their line');
  const fit = () => page.$eval('#board-unote', el => ({ tag: el.tagName, sh: el.scrollHeight, ch: el.clientHeight, lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)) }));
  const f = await fit();
  check('the 📌 field is multi-line and shows the whole long note (no scrolling inside it)', f.tag === 'TEXTAREA' && f.lines >= 2 && f.sh <= f.ch + 2, JSON.stringify(f));
  await page.tap('#board-unote-keep');
  await page.waitForSelector('#board-unote-msg');
  check('tapped again: not added twice', /Already in its 📌 note/.test(await page.textContent('#board-unote-msg')) && (await page.evaluate(() => window.__calc.state.board.uNotes['Adeptus Custodes|A']['Telemon Heavy Dreadnought [Memento Moritoi]'])) === kept);
  await page.evaluate(() => document.getElementById('board-unit-notes').scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, 'calc_unitnotes_4_keep.png') });

  // --- 4. another opponent: a new, blank plan, and the note is still there
  await loadList('B', SW);
  await toBoard();
  check('a new opponent: a blank plan (no unit of A on the board)', (await board()).tokens.filter(t => t.tk.startsWith('A:')).length === 0);
  await place('Telemon Heavy Dreadnought (2)');
  if ((await page.evaluate(() => window.__calc.state.board.sel)) !== `A:${t2}`) await tapTok(`A:${t2}`);   // (a unit placed is selected)
  await page.waitForSelector('#board-notes-fold', { state: 'attached' });
  if (!(await page.isVisible('#board-unote'))) await page.tap('#board-notes-fold > summary');
  check('v Space Wolves: the 📌 note on the same Telemon', (await page.inputValue('#board-unote')) === 'Deep strike Turn 2; Augury Uplink: keep it near the Allarus' && /📌/.test(await page.textContent('#board-notes-fold > summary')));
  await page.locator('#board-notes').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_unitnotes_2_new_opponent.png') });
  await page.evaluate(() => document.getElementById('board-unit-notes').scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, 'calc_unitnotes_3_panel.png') });

  // --- 5. a reload keeps it; it is in a backup
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('v Space Wolves: the kept 📌 note of the other Telemon is there too', /Strike: Memento Moritoi/.test(await stored()));
  check('survives a reload', /Telemon Heavy Dreadnought \[Augury Uplink\]/.test(await stored()));
  check('no console errors', errs.length === 0, errs.join(' | '));
  console.log(logs.slice(-6).join('\n'));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
