// W12 game-app player features, by real clicks on desktop and iPhone 13 (production build):
//   1 MainMenu's first-run tutorial nudge (TM4, TutorialNudgePanel): shown once on a fresh profile; Not now retires it;
//     "Show me the ropes" starts the full course (lesson 1); a real game started from the menu retires it too
//     (note_real_game_started). The app offers it to an automated browser only with ?nudge.
//   2 MainMenu._create_data_attribution_credit: "Powered by 40kdc-data — 40kdc.alpacasoft.dev" (licence requirement)
//   node apps/game/e2e/z3-w12-player.ts   (screenshots: web/test-results/game/w12-*.png)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';

type Dict = { [k: string]: unknown };
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});

const ready = (page: Page) => page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
const progress = (page: Page): Promise<Dict> => page.evaluate(() => JSON.parse(localStorage.getItem('w40k.tutorial.progress') ?? '{}'));

async function fresh(ctxOpts: Dict): Promise<{ page: Page; close(): Promise<void>; errors: string[] }> {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return { page, errors, close: () => ctx.close() };
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  // ── 1a a fresh profile: the nudge and the credit ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    const nudge = page.locator('#tutorial-nudge');
    await nudge.waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    const text = (await nudge.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const credit = page.locator('#data-attribution');
    const creditText = String(await credit.textContent().catch(() => '')).trim();
    const href = await credit.getAttribute('href').catch(() => '');
    await page.screenshot({ path: join(out, `w12-${name}-1-nudge.png`) });
    check(/First time here\?/.test(text) && /Basic Training/.test(text) && (await page.locator('#nudge-start').innerText()) === 'Show me the ropes' && (await page.locator('#nudge-dismiss').innerText()) === 'Not now', `${name}: a fresh profile is offered the tutorial ("${text.slice(0, 80)}…")`);
    check(creditText === 'Powered by 40kdc-data — 40kdc.alpacasoft.dev' && href === 'https://40kdc.alpacasoft.dev' && (await credit.isVisible()), `${name}: the menu shows the 40kdc-data credit linking to ${String(href)}`);
    await page.click('#nudge-dismiss');
    const gone = (await nudge.count()) === 0;
    await page.reload();
    await ready(page);
    await page.waitForTimeout(500);
    check(gone && (await nudge.count()) === 0 && (await progress(page)).nudgeShown === true, `${name}: Not now retires it for good (not shown after a reload; nudgeShown stored)`);
    check(errors.length === 0, `${name}: no page errors (nudge)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 1b "Show me the ropes" starts lesson 1 of the course ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.locator('#nudge-start').click({ timeout: 10000 });
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    const label = String(await page.locator('#game-label').textContent().catch(() => ''));
    await page.screenshot({ path: join(out, `w12-${name}-1b-ropes.png`) });
    const p = await progress(page);
    check(/^Tutorial — /.test(label) && p.nudgeShown === true && Object.keys((p.started as Dict | undefined) ?? {}).length === 1, `${name}: Show me the ropes starts the first lesson ("${label}", started ${JSON.stringify(p.started)})`);
    await close();
  }
  // ── 1c a real game from the menu retires the nudge (note_real_game_started) ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    const p = await progress(page);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.waitForTimeout(500);
    check(Number(p.realGamesStarted) === 1 && (await page.locator('#tutorial-nudge').count()) === 0, `${name}: after a real game from the menu (realGamesStarted ${String(p.realGamesStarted)}) the nudge is not offered`);
    await close();
  }
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await run('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
