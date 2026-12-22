// End-to-end (1.221.0): every unit on the 📜 Rules sheet links to its Wahapedia 11e datasheet, and tapping the
// link opens it in a new tab. wahapedia.ru is stubbed (no network needed): the test checks the URL the tab opens.
//
// Run: cd server && node tests/e2e-calc-wahapedia.mjs   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { mkdtempSync } from 'fs';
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
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-wahapedia-'));
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = await startRelay({ dbPath: join(dbDir, 'e2e.db') });
const BASE = server.base;

const W = 'https://wahapedia.ru/wh40k11ed/factions';
try {
  const browser = await chromium.launch(launchOptions());
  for (const [nm, opts] of [['phone', devices['Pixel 7']], ['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, hasTouch: true }]]) {
    const ctx = await browser.newContext(opts);
    const opened = [];
    await ctx.route('https://wahapedia.ru/**', (r) => { opened.push(r.request().url()); return r.fulfill({ contentType: 'text/html', body: '<title>Wahapedia stub</title>' }); });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push(String(e)));
    // a fresh device: army A is list "A" (Custodes, Trajann Valoris attached to Custodian Guard, two Telemons)
    await page.goto(`${BASE}/calc/`);
    await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
    await page.waitForFunction(() => window.__calc?.state?.armies?.A?.name === 'A');
    await page.tap('#tool-rules');
    await page.waitForSelector('#crib-sheet');
    const units = await page.$$eval('.crib-unit', us => us.map(u => ({
      unit: u.dataset.cribUnit,
      links: [...u.querySelectorAll('.crib-h a[data-wahapedia]')].map(a => ({ name: a.dataset.wahapedia, href: a.href, text: a.textContent, target: a.target, rel: a.rel, exact: a.dataset.exact })),
    })));
    console.log(units.map(u => `${u.unit}: ${u.links.map(l => `${l.text} -> ${l.href}`).join(' , ')}`).join('\n'));
    check(`${nm}: every unit on the Rules sheet has a Wahapedia link`, units.length >= 3 && units.every(u => u.links.length >= 1), JSON.stringify(units.filter(u => !u.links.length)));
    check(`${nm}: the links are Wahapedia 11e Custodes datasheets that open in a new tab`,
      units.every(u => u.links.every(l => l.href.startsWith(`${W}/adeptus-custodes/`) && l.target === '_blank' && /noopener/.test(l.rel) && l.exact === '1')), JSON.stringify(units));
    const tel = units.find(u => /^Telemon Heavy Dreadnought/.test(u.unit));
    check(`${nm}: the Telemon links to its datasheet`, tel?.links.length === 1 && tel.links[0].href === `${W}/adeptus-custodes/Telemon-Heavy-Dreadnought` && /^Wahapedia ↗$/.test(tel.links[0].text), JSON.stringify(tel));
    const att = units.find(u => u.links.some(l => l.name === 'Trajann Valoris'));
    check(`${nm}: Trajann's attached unit links both datasheets by name`, att?.links.length === 2 && att.links.some(l => l.href === `${W}/adeptus-custodes/Trajann-Valoris` && l.text === 'Trajann Valoris ↗'), JSON.stringify(att));
    // tap it: a new tab opens on the datasheet, the calc stays where it was
    const card = page.locator('.crib-unit[data-crib-unit^="Telemon Heavy Dreadnought"]').first();
    await card.scrollIntoViewIfNeeded();
    const [tab] = await Promise.all([ctx.waitForEvent('page'), card.locator('a[data-wahapedia]').first().tap()]);
    await tab.waitForLoadState();
    check(`${nm}: tapping it opens the datasheet in a new tab`, tab.url() === `${W}/adeptus-custodes/Telemon-Heavy-Dreadnought` && opened.includes(tab.url()), `${tab.url()} / ${opened}`);
    check(`${nm}: the calc stays on the Rules sheet`, page.url().startsWith(`${BASE}/calc/`) && await page.locator('#crib-sheet').isVisible());
    await tab.close();
    if (att) {
      const a = page.locator('.crib-unit', { has: page.locator('a[data-wahapedia="Trajann Valoris"]') }).first();
      await a.scrollIntoViewIfNeeded();
      await a.screenshot({ path: join(SHOTS, `calc_221_wahapedia_attached_${nm}.png`) });
    }
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, `calc_221_wahapedia_${nm}.png`) });
    const fit = await page.evaluate(() => ({ sx: document.documentElement.scrollWidth, vw: innerWidth, h: Math.min(...[...document.querySelectorAll('.crib-waha a')].map(a => a.getBoundingClientRect().height)) }));
    check(`${nm}: nothing wider than the screen; links tall enough to tap`, fit.sx <= fit.vw + 1 && fit.h >= 24, JSON.stringify(fit));
    check(`${nm}: no console errors`, errs.length === 0, errs.join(' | '));
    await ctx.close();
  }
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
