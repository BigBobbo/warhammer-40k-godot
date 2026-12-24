// End-to-end (one board, S6): the calc → 🔮 Simulate (the what-if on the table the player set up) → ▶ Play this
// branch → the calc's live game (an engine game on @w40k/board's BoardUI / LiveSession). Two armies set up on the Board,
// a turn step, then: the Simulate chip opens the what-if on that table (its start: the step, at the Command phase of
// round 1), a run of 10 AI play-outs to the end of round 1 gives a result row, "Play this branch" opens the live game on
// the board: both armies, and the calc's own objectives (the official Event Companion layout, D2); its Command phase
// ends through the engine (Movement), Undo takes that back, Close returns to the calc. Phone (Pixel 7), then a desktop.
//
// Run: cd web && npm run test:e2e:calc:simulate   (screenshots to $CALC_SHOTS, default web/test-results/screenshots/)
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { startRelay, launchOptions, shotDir, WEB_SHOT_DIR } from '../../../tools/e2e/harness.mjs';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-simulate-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });
const fx = (n) => readFileSync(join(here, '..', 'fixtures', n), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = await startRelay({ dbPath: join(dbDir, 'e2e.db') });
const BASE = server.base;

async function run(browser, dev, tag) {
  const ctx = await browser.newContext(dev ? { ...devices[dev] } : { viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[whatif\]|\[livegame\]/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const tap = (sel) => (dev ? page.locator(sel).first().tap() : page.locator(sel).first().click());
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', fx('gw-orks-1000.txt'));
  await tap('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', fx('nr-custodes-1995.txt'));
  await tap('button[data-action="parse"][data-side="B"]');
  await tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  const placeAll = async (X) => { if (await page.locator(`button[data-action="board-place-all"][data-side="${X}"]`).count()) await tap(`button[data-action="board-place-all"][data-side="${X}"]`); };
  // the board's box on the page (not the viewport: a tap may scroll) and its row of tools
  const boardBox = () => page.evaluate(() => { const r = document.getElementById('board-host').getBoundingClientRect(); return { y: Math.round(r.top + window.scrollY), height: Math.round(r.height) }; });
  await placeAll('A');
  check(`${tag}: no 🔮 Simulate while one army is not on the board`, (await page.locator('#board-whatif').count()) === 0);
  const box0 = await boardBox();
  await placeAll('B');
  const box1 = await boardBox();
  const onMap = await page.evaluate(() => { const b = document.getElementById('board-whatif')?.getBoundingClientRect(), t = document.getElementById('board-3d').getBoundingClientRect(), m = document.getElementById('board-host').getBoundingClientRect(); return !!b && b.top >= t.bottom && b.right <= m.right && m.right - b.right < 20 && b.top - m.top < 100; });
  check(`${tag}: 🔮 Simulate appears on the map under 🧊 3D when the second army lands`, onMap);
  check(`${tag}: the map keeps its size when Simulate appears (it takes no row)`, box1.height === box0.height, JSON.stringify({ box0, box1 }));
  await tap('button[data-action="board-step-add"]');
  const calc = await page.evaluate(() => { const b = window.__calc.board(); return { units: b.units.length, objectives: b.objectives.map(o => o.id) }; });
  check(`${tag}: both armies on the board (${calc.units} units)`, calc.units >= 4);
  check(`${tag}: 🔮 Simulate offered`, (await page.locator('#board-whatif').count()) === 1 && await page.locator('#board-whatif').isEnabled());

  // 🔮 Simulate: the what-if on this table
  await tap('#board-whatif');
  await page.waitForSelector('#whatif-ov');
  await page.waitForSelector('#whatif-run', { timeout: 120000 });
  check(`${tag}: the what-if opened on the step (start: round 1, player 1, Command)`, /R1 · P1 · COMMAND/.test(await page.textContent('#whatif-body')), (await page.textContent('#whatif-body')).slice(0, 200));
  check(`${tag}: its start is named after the step and the layout`, /Turn 1 · /.test(await page.textContent('#whatif-source')));
  // ＋ Option: the builder's board in the calc's look (flat mat, no scatter props; boardOptions) and its caption
  await tap('#whatif-add');
  await page.waitForSelector('#whatif-board svg', { timeout: 60000 });
  const builderLook = await page.evaluate(() => ({
    grass: document.querySelectorAll('#whatif-board [data-surface="grass"]').length,
    flat: document.querySelectorAll('#whatif-board rect.battlefield').length,
    text: document.querySelector('#whatif-board')?.textContent ?? '',
    // the calc's map look (calcTheme): its mat colour, the features by category (data-cat), one #board-map only
    mat: document.querySelector('#whatif-board rect.battlefield')?.getAttribute('fill'),
    calcMat: document.querySelector('#board-svg rect.battlefield, #board-svg [data-battlefield]')?.getAttribute('fill') ?? null,
    cats: document.querySelectorAll('#whatif-board [data-cat]').length,
    mapIds: document.querySelectorAll('#board-map').length,
  }));
  check(`${tag}: the option builder's board draws the calc's flat mat (no grass)`, builderLook.grass === 0 && builderLook.flat >= 1, JSON.stringify({ grass: builderLook.grass, flat: builderLook.flat }));
  check(`${tag}: the option builder's board in the calc's map look (mat ${builderLook.mat}, ${builderLook.cats} features by category, one #board-map)`, !!builderLook.mat && builderLook.mat === builderLook.calcMat && builderLook.cats > 0 && builderLook.mapIds === 1, JSON.stringify({ mat: builderLook.mat, calcMat: builderLook.calcMat, cats: builderLook.cats, mapIds: builderLook.mapIds }));
  check(`${tag}: the option builder's board is captioned with the start`, /what-if option · Turn 1 · /.test(builderLook.text), builderLook.text.slice(0, 120));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_0_${tag}_builder.png`) });
  await tap('[data-wi="cancel-option"]');
  await page.waitForSelector('#whatif-add');
  await page.selectOption('#whatif-horizon', '1');
  await page.fill('#whatif-n', '10');
  await tap('#whatif-run');
  await page.waitForFunction(() => /No clear difference|better|worse|Win/.test(document.querySelector('#whatif-body')?.textContent ?? '') && /play-outs in/.test(document.querySelector('#whatif-body')?.textContent ?? ''), null, { timeout: 300000 });
  const res = await page.textContent('#whatif-body');
  check(`${tag}: a run of 10 AI play-outs to the end of round 1 gives the option's result`, /1 options × 10 play-outs in/.test(res) && /Let the AI play/.test(res), res.slice(-300));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_1_${tag}_run.png`) });

  // ▶ Play this branch: the live game
  await tap('text=Play this branch');
  await page.waitForSelector('#calc-live-board svg', { timeout: 120000 });
  check(`${tag}: the live game opened (the overlay says so)`, (await page.textContent('#whatif-ov-title')).includes('Live game'));
  const live = await page.evaluate(() => ({
    owners: [...new Set([...document.querySelectorAll('#calc-live-board g.unit')].map(g => g.getAttribute('data-owner')))].sort(),
    objectives: [...new Set([...document.querySelectorAll('#calc-live-board [data-objective]')].map(e => e.getAttribute('data-objective')))].sort(),
    panel: document.querySelector('#calc-live-panel')?.textContent ?? '',
  }));
  check(`${tag}: the live board draws the calc's flat mat (no grass)`, (await page.locator('#calc-live-board [data-surface="grass"]').count()) === 0);
  check(`${tag}: the live board in the calc's map look (features by category)`, (await page.locator('#calc-live-board [data-cat]').count()) > 0);
  check(`${tag}: both armies on the live board`, JSON.stringify(live.owners) === '["1","2"]', JSON.stringify(live.owners));
  check(`${tag}: the calc's own objectives (the official layout: ${calc.objectives.length})`, JSON.stringify(live.objectives) === JSON.stringify([...calc.objectives].sort()), JSON.stringify({ live: live.objectives, calc: calc.objectives }));
  check(`${tag}: the game is at round 1, player 1, Command`, /Round 1 · COMMAND · P1/.test(live.panel), live.panel.slice(0, 120));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_2_${tag}_live.png`) });
  await page.locator('#calc-live-panel button', { hasText: 'End Command Phase' }).first().click();
  await page.waitForFunction(() => /MOVEMENT/.test(document.querySelector('#calc-live-panel')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
  check(`${tag}: End Command Phase: the engine moves the game to Movement`, /MOVEMENT/.test(await page.textContent('#calc-live-panel')), (await page.textContent('#calc-live-panel')).slice(0, 160));
  await page.screenshot({ path: join(SHOTS, `calc_simulate_3_${tag}_movement.png`) });
  await page.locator('#calc-live-panel button', { hasText: 'Undo' }).first().click();
  await page.waitForFunction(() => /COMMAND/.test(document.querySelector('#calc-live-panel')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
  check(`${tag}: Undo: back to the Command phase`, /COMMAND/.test(await page.textContent('#calc-live-panel')));

  await tap('#whatif-close');
  check(`${tag}: Close: back to the calc's Board`, (await page.locator('#whatif-ov').count()) === 0 && (await page.locator('#board-svg').count()) === 1);
  console.log(logs.join('\n'));
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}

try {
  const browser = await chromium.launch(launchOptions());
  await run(browser, 'Pixel 7', 'phone');
  await run(browser, null, 'desktop');
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
