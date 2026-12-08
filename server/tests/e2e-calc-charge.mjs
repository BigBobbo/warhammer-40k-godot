// End-to-end: a move, then a charge, in one turn (boardview.mjs pos.ch / chargeMarksSvg / trailsSvg / howHtml):
// "⚔ Then charged…" freezes where the move ended (dashed bases there), the next drag is the charge; the map shows two
// lines - the move from the turn start, then "⚔ 4.0" 4+" from the end of the move - and ⚔ before the unit's name.
// Taking the charge back puts the unit where its move ended. Phone (practice), then a tablet.
//
// Run: cd server && npm run test:e2e:calc:charge   (screenshots to $CALC_SHOTS, default tests/screenshots/)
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-charge-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const CUST = readFileSync(join(here, 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');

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

async function run(browser, dev, tag) {
  const ctx = await browser.newContext({ ...devices[dev] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (/\[board\] (charge|move type)/.test(m.text())) logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.fill('textarea[data-side="A"]', CUST); await page.tap('button[data-action="parse"][data-side="A"]');
  await page.tap('#practice-start-B');
  await page.waitForSelector('#board-svg');
  await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
  const dbg = () => page.evaluate(() => window.__calc.board());
  const u0 = (await dbg()).units[0];
  const tk = u0.tk, M = u0.move;
  await page.tap('button[data-action="board-step-add"]');
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const g = document.getElementById('board-rot') ?? svg; const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(g.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  const pos = async () => (await dbg()).units.find(u => u.tk === tk);
  async function drag(dy) {
    await page.locator('#board-host').scrollIntoViewIfNeeded();
    const t = await pos();
    const p0 = await toScreen(t.x, t.y), p1 = await toScreen(t.x, t.y + dy);
    await page.mouse.move(p0.x, p0.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 8, p0.y + (p1.y - p0.y) * i / 8);
    await page.mouse.up();
  }
  await page.locator('#board-trails-chip').tap();
  const lines = () => page.evaluate((k) => {
    const m = document.querySelector(`#board-svg [data-trail="${k}"]`), c = document.querySelector(`#board-svg [data-charge-trail="${k}"]`);
    return { move: m ? { dist: +m.dataset.dist, how: m.dataset.how, over: m.dataset.over } : null, charge: c ? { dist: +c.dataset.dist, need: +c.dataset.need, over: c.dataset.over, text: c.querySelector('text').textContent } : null, end: !!document.querySelector(`#board-svg [data-move-end="${k}"]`) };
  }, tk);
  const name = () => page.evaluate((k) => document.querySelector(`#board-svg .tok[data-tok="${k}"] > text`)?.textContent ?? '', tk);

  await drag(5);
  if (!(await page.locator('#board-charge-btn').count())) await drag(0);
  check(`${tag}: Turn 1, after a 5" move: "⚔ Then charged…" offered, off`, (await page.getAttribute('#board-charge', 'data-on')) === '0');
  const moveEnd = await pos();
  await page.tap('#board-charge-btn');
  let l = await lines();
  check(`${tag}: on: the end of the move is marked (dashed bases), ⚔ before its name`, l.end && (await name()).includes('⚔') && (await page.getAttribute('#board-charge', 'data-on')) === '1', JSON.stringify(l));
  // the charge: 4" further, from the end of the move
  await drag(4);
  l = await lines();
  check(`${tag}: the move line stays ~5" (normal: the charge is not counted as an Advance)`, l.move && Math.abs(l.move.dist - 5) < 0.3 && l.move.how === '' && l.move.over === '0', JSON.stringify(l));
  check(`${tag}: a second line for the charge: ~4", "⚔ 4.0" 4+"`, l.charge && Math.abs(l.charge.dist - 4) < 0.3 && l.charge.need === 4 && /^⚔ 4\.\d" 4\+$/.test(l.charge.text), JSON.stringify(l));
  check(`${tag}: the panel says the charge needs 4+ on 2D6 with the odds`, /needs 4\+ on 2D6 \(\d+%\)/.test(await page.textContent('#board-charge-note')));
  await page.locator('#board-host').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `calc_charge_1_${tag}.png`) });
  // too far: more than 12" of charge
  await drag(10);
  l = await lines();
  check(`${tag}: a 14" charge: flagged "> 12""`, l.charge?.over === '1' && /> 12"/.test(l.charge.text) && /too far/.test(await page.textContent('#board-charge-note')), JSON.stringify(l));
  // take the charge back: where its move ended
  await page.tap('#board-charge-btn');
  const back = await pos();
  l = await lines();
  check(`${tag}: charge taken back: the unit is where its move ended, one line again`, Math.abs(back.x - moveEnd.x) < 0.01 && Math.abs(back.y - moveEnd.y) < 0.01 && !l.charge && !l.end && !(await name()).includes('⚔'), JSON.stringify({ back, moveEnd, l }));
  // Advanced, then a charge: allowed, with a warning
  await page.locator('#board-how button[data-action="board-how"][data-value="adv"]').tap();
  await page.tap('#board-charge-btn');
  await drag(3);
  check(`${tag}: Advanced then charged: warned that Advanced units cannot charge`, /Advanced units cannot charge/.test(await page.textContent('#board-charge-note')));
  check(`${tag}: ⏩ and ⚔ both before its name`, /⏩ ⚔ /.test(await name()), await name());
  if (tag === 'phone') {
    check('phone: the bar under the map says ⚔ Charged', /Charged/.test(await page.textContent('#dock-charge')));
  }
  // a new turn starts with no charge
  await page.tap('button[data-action="board-step-add"]');
  check(`${tag}: Turn 2: no charge marked`, !(await name()).includes('⚔') && (await page.locator('#board-svg [data-move-end]').count()) === 0);
  await page.tap('button[data-action="board-step"][data-i="1"]');
  check(`${tag}: back on Turn 1: the charge is kept`, (await name()).includes('⚔') && (await lines()).charge != null);
  console.log(logs.join('\n'));
  check(`${tag}: no console errors`, errs.length === 0, errs.join(' | '));
  await ctx.close();
}

try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  await run(browser, 'Pixel 7', 'phone');
  await run(browser, 'iPad Pro 11 landscape', 'tablet');
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
