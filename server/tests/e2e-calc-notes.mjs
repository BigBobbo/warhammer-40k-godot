// End-to-end: notes on the Board (boardview.mjs notesPanel / notesCardHtml): why a unit deploys where it does and
// what it does next, with tags, per step; the plan's own line; ✎ and tags on the map; kept with a saved deployment,
// loaded in a real game, and read back on the live table. Practice (Custodes, no opponent), then v Orks, then a tablet.
//
// Run: cd server && npm run test:e2e:calc:notes   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-notes-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const CUST = readFileSync(join(here, 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');
const ORKS = readFileSync(join(here, 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const SW = readFileSync(join(here, 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');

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
  const ctx = await browser.newContext({ ...devices['Pixel 7'], permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (notes|library|undo)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  // the answers to the app's prompt / confirm dialogs, in order
  const answers = [];
  page.on('dialog', async (d) => { const a = answers.shift(); if (a === false) await d.dismiss(); else await d.accept(typeof a === 'string' ? a : undefined); });

  const board = () => page.evaluate(() => { const b = window.__calc.board(); return { layout: b.layout, cur: b.cur, steps: b.plan.steps.map(s => s?.name), plan: b.plan.name, tokens: b.tokens, all: b.plan.steps.map(s => s?.tokens ?? {}) }; });
  const lib = () => page.evaluate(() => window.__calc.state.board.lib);
  const mine = (toks) => toks.filter(t => t.tk.startsWith('A:'));
  const loadList = async (side, text) => {
    await page.tap('button[data-action="view"][data-value="armies"]');
    await page.fill(`textarea[data-side="${side}"]`, text);
    await page.tap(`button[data-action="parse"][data-side="${side}"]`);
  };
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  async function drag(t, dx, dy) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x + dx, t.y + dy);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
    await page.mouse.up();
  }

  const shot = (n) => page.screenshot({ path: join(SHOTS, n) });
  const tokAt = async (tk) => (await board()).tokens.find(t => t.tk === tk);
  async function tapTok(tk) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const t = await tokAt(tk), p = await toScreen(t.x, t.y);
    await page.mouse.click(p.x, p.y);
  }
  const noteAt = (tk, si) => page.evaluate(([k, i]) => window.__calc.board().plan.steps[i]?.tokens?.[k]?.note ?? null, [tk, si]);
  const planNote = () => page.evaluate(() => window.__calc.board().plan.note ?? null);

  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });

  // --- 1. practice: three units, a note on the first
  await loadList('A', CUST);
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  await page.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
  await page.tap('button[data-action="board-variant"][data-value="2"]');
  const names = await page.$$eval('button[data-action="board-place"][data-side="A"]', els => els.map(e => e.textContent.replace('＋', '').trim()));
  for (const n of names.slice(0, 3)) await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().tap();
  const [u0, u1] = mine((await board()).tokens).map(t => t.tk);
  await tapTok(u0);
  // (1.197.0) the notes are folded by default, like "Show around it"; once opened they stay open
  await page.waitForSelector(`#board-notes-fold:not([open]) #board-unit-notes[data-tk="${u0}"]`, { state: 'attached' });
  check('the notes fold is closed by default (the fields are hidden)', !(await page.isVisible('#board-note-why')) && /Notes/.test(await page.textContent('#board-notes-fold > summary')));
  await page.screenshot({ path: join(SHOTS, 'calc_notes_00_folded.png') });
  await page.tap('#board-notes-fold > summary');
  await page.waitForSelector(`#board-unit-notes[data-tk="${u0}"]`);
  check('the selected unit\'s panel has notes: tags, why here, next', (await page.locator('#board-unit-notes button[data-action="board-note-tag"]').count()) === 6 && await page.isVisible('#board-note-why') && await page.isVisible('#board-note-next'));
  await page.tap('#board-unit-notes button[data-tag="obj"]');
  await page.fill('#board-note-why', 'Out of sight of their Lascannons behind the ruin');
  await page.locator('#board-note-next').focus();      // leaving the field: kept, one undo step
  await page.fill('#board-note-next', 'Turn 1: onto the centre objective');
  await page.locator('#board-plan-note').focus();
  let n0 = await noteAt(u0, 0);
  check('the note is on the unit\'s Deploy position: tag, why, next', n0?.tags?.join() === 'obj' && n0.why === 'Out of sight of their Lascannons behind the ruin' && n0.next === 'Turn 1: onto the centre objective', JSON.stringify(n0));
  check('the unit has a ✎ on the map, and the notes card lists it', (await page.locator(`#board-svg [data-note-tk="${u0}"]`).count()) === 1 && (await page.locator(`#board-notes .note-row[data-note="${u0}"]`).count()) === 1 && /Lascannons/.test(await page.textContent('#board-notes')));
  check('undo says what it undoes: the note', /note on/.test(await page.getAttribute('#board-undo', 'aria-label')), await page.getAttribute('#board-undo', 'aria-label'));
  await page.fill('#board-plan-note', 'Castle left, Allarus deep strike T2, screen the right flank');
  await page.locator('#board-note-why').focus();
  check('the plan\'s note is kept', (await planNote()) === 'Castle left, Allarus deep strike T2, screen the right flank', String(await planNote()));
  // typing, then a tap on another unit: the note stays on the unit it was typed for
  await page.fill('#board-note-why', 'Out of sight of their Lascannons behind the ruin, 3" from the edge');
  await tapTok(u1);
  n0 = await noteAt(u0, 0);
  check('typed, then another unit tapped: the note stays with the first unit, none on the second', /3" from the edge/.test(n0?.why ?? '') && (await noteAt(u1, 0)) === null, JSON.stringify({ n0, n1: await noteAt(u1, 0) }));
  await page.tap('#board-unit-notes button[data-tag="screen"]');
  await page.fill('#board-note-why', 'Screens the deep-strike gap');
  await page.locator('#board-note-next').focus();
  // tags and why on the map
  await page.tap('#board-note-map');
  check('🏷 On map: tags and why under each noted unit', (await page.locator('#board-svg [data-note-lab]').count()) === 2 && /🎯/.test(await page.textContent(`#board-svg [data-note-lab="${u0}"]`)), await page.textContent('#board-svg #note-layer'));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await shot('calc_notes_1_map.png');
  await page.locator('#board-notes').scrollIntoViewIfNeeded();
  await shot('calc_notes_2_card.png');
  // a reload keeps them
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('notes survive a reload', (await noteAt(u0, 0))?.tags?.join() === 'obj' && (await noteAt(u1, 0))?.why === 'Screens the deep-strike gap' && (await planNote())?.startsWith('Castle left'));

  // --- 2. the next turn: starts without notes; what was planned is shown
  await page.tap('button[data-action="board-step-add"]');
  await tapTok(u0);
  await page.waitForSelector('#board-note-prev');
  check('Turn 1: no note yet, "Planned on Deploy" shows the next step', (await noteAt(u0, 1)) === null && /Planned on Deploy: Turn 1: onto the centre objective/.test(await page.textContent('#board-note-prev')));
  await page.fill('#board-note-why', 'Holds the centre; Allarus land behind it');
  await page.locator('#board-note-next').focus();
  check('a Turn 1 note of its own', (await noteAt(u0, 1))?.why === 'Holds the centre; Allarus land behind it' && (await noteAt(u0, 0))?.why?.startsWith('Out of sight'));
  await page.locator('#board-unit-notes').scrollIntoViewIfNeeded();
  await shot('calc_notes_3_turn1_panel.png');
  // copy as text
  await page.tap('#board-notes-copy');
  await page.waitForSelector('#board-notes-msg');
  const txt = await page.evaluate(() => globalThis.__lastNotesText);
  check('📋 Copy as text: the plan and the unit notes', /Plan: Castle left/.test(txt) && /• .*Holds the centre/.test(txt), txt);

  // --- 3. saved with the deployment and its turn
  await page.tap('button[data-action="board-step"][data-i="0"]');
  answers.push('B – Noted');
  await page.tap('#board-lib-save-turns');
  const e = (await lib()).find(x => x.name === 'B – Noted');
  check('saved: the plan\'s note and every unit note, on both steps', e?.note?.startsWith('Castle left') && Object.values(e.steps[0].tokens).filter(p => p.note).length === 2 && Object.values(e.steps[1].tokens).filter(p => p.note).length === 1, JSON.stringify(e?.steps?.map(s => Object.values(s.tokens).map(p => p.note))));
  check('the library row says so (📝 units with notes, 🧭 the plan)', /📝 2/.test(await page.textContent(`#board-lib .lib-row[data-lib="${e.id}"]`)) && /Castle left/.test(await page.textContent(`#board-lib .lib-row[data-lib="${e.id}"]`)));

  // --- 4. a real game: loaded with its notes; on the live table they are the reminder
  await page.tap('#tab-armies');
  await page.tap('#practice-end-B');
  await loadList('B', ORKS);
  await page.tap('#tab-board');
  await page.waitForSelector('#board-svg');
  await page.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
  const dA = await page.evaluate(() => document.querySelector('select[data-input="board-disp"][data-side="A"]').value);
  if (dA !== e.disp) await page.selectOption('select[data-input="board-disp"][data-side="A"]', e.disp);
  await page.tap('button[data-action="board-variant"][data-value="2"]');
  await page.tap(`#board-lib button[data-action="board-lib-load"][data-id="${e.id}"][data-turns="1"]`);
  check('loaded in the game: unit notes and the plan\'s note with it', (await noteAt(u0, 0))?.tags?.join() === 'obj' && (await noteAt(u0, 1))?.why?.startsWith('Holds the centre') && (await page.inputValue('#board-plan-note')).startsWith('Castle left'));
  await page.tap('#board-live');
  await page.waitForSelector('#board-live-bar');
  await tapTok(u0);
  await page.waitForSelector('#board-unit-notes[data-live="1"]');
  const live = await page.textContent('#board-unit-notes');
  check('live table, round 1: the unit\'s plan read back (Deploy and Turn 1), no fields to type in', /Deploy:.*Lascannons/.test(live) && /Turn 1:.*Holds the centre/.test(live) && (await page.locator('#board-note-why').count()) === 0, live);
  check('live table: the notes card is "Your plan" with the plan\'s line', /Your plan/.test(await page.textContent('#board-notes')) && /Castle left/.test(await page.textContent('#board-plan-note-read')));
  await page.locator('#board-unit-notes').scrollIntoViewIfNeeded();
  await shot('calc_notes_4_live_reminder.png');

  // --- 5. a tablet (three columns): the panel under the unit's row, ✎ in the list
  const tab = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const tp = await tab.newPage();
  tp.on('pageerror', x => errs.push(String(x)));
  tp.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await tp.goto(`${BASE}/calc/`);
  await tp.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await tp.fill('textarea[data-side="A"]', CUST); await tp.tap('button[data-action="parse"][data-side="A"]');
  await tp.tap('#practice-start-B');
  await tp.waitForSelector('#board-svg');
  await tp.locator('button[data-action="board-place-all"][data-side="A"]').first().tap();
  const tk0 = await tp.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('A:')).tk);
  await tp.tap(`.tri-list button[data-action="board-pick"][data-tk="${tk0}"]`);
  check('tablet: the notes are folded under the unit\'s row', (await tp.locator('#board-notes-fold:not([open])').count()) === 1 && !(await tp.isVisible('#board-note-why')));
  await tp.tap('#board-notes-fold > summary');
  await tp.tap('#board-unit-notes button[data-tag="hide"]');
  await tp.fill('#board-note-why', 'Hidden from the long guns');
  await tp.locator('#board-note-next').focus();
  check('tablet: a note from the unit\'s panel in its column, ✎ on its row', (await tp.locator(`.tri-list button[data-tk="${tk0}"] .note-dot`).count()) === 1 && (await tp.locator(`#board-svg [data-note-tk="${tk0}"]`).count()) === 1);
  await tp.screenshot({ path: join(SHOTS, 'calc_notes_5_tablet.png') });
  await tab.close();

  console.log(logs.join('\n'));
  check('no console errors', errs.length === 0, errs.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
