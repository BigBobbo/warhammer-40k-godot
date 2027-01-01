// 11e 20.01: reserves are chosen in Declare Battle Formations only (RES-UNDECLARED fixed in new games): at Deploy
// Armies a unit with room in its zone has no "Place in Reserves" button.
//   node apps/game/e2e/reserves-undeclared.ts   (screenshot: web/test-results/game/reserves-undeclared.png)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { advance } from './plan-helpers.ts';

const app = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
let failed = 0;
const check = (ok: boolean, what: string): void => {
  if (!ok) failed += 1;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
};
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const local = srv.resolvedUrls.local[0];
const base = local.replace(/\/$/, '') + (local.endsWith('/game/') ? '' : '/game');
const { chromium } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', 'hotseat');
  await page.fill('#seed', '5');
  check((await page.locator('#p1-army').inputValue()) === 'custodes_moritoi', 'Player 1 has the default Custodes list');
  await page.click('#btn-start');
  await page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]').waitFor({ timeout: 60000 });
  const deploying = page.locator('#board-host #offboard-units button[data-unit]');
  const phase = (): Promise<number> => page.evaluate(() => Number((window as unknown as { __game: { play: { mounted: { ui: { session: { state: { meta: { phase: number } } } } } } } }).__game.play.mounted.ui.session.state.meta.phase));
  for (let i = 0; i < 40 && (await phase()) !== 1; i++) {
    // hot-seat: "Pass the device" covers the board
    const pass = page.getByRole('button', { name: /^I'm Player/ });
    if (await pass.count()) await pass.first().click().catch(() => undefined);
    const warlord = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
    if (await warlord.count()) {
      const v = await warlord.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value).find((x) => x !== ''));
      await warlord.selectOption(v!).catch(() => undefined);
      await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click().catch(() => undefined);
    }
    await advance(page);
    await page.waitForTimeout(700);
  }
  const pass = page.getByRole('button', { name: /^I'm Player/ });
  await page.waitForTimeout(700);
  if (await pass.count()) await pass.first().click();
  // the roll-off says who deploys first: try each unit until one offers to be set up
  for (let i = 0; i < await deploying.count() && !(await page.locator('#board-host #deploy #place').count()); i++) {
    await deploying.nth(i).click();
    await page.waitForTimeout(200);
  }
  if (!(await page.locator('#board-host #deploy #place').count())) await page.screenshot({ path: join(out, 'reserves-undeclared-stuck.png') });
  await page.waitForSelector('#board-host #deploy #place', { timeout: 10000 });
  await page.locator('#board-host #deploy').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'reserves-undeclared.png') });
  const offered = await page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').count();
  check(offered === 0, `deployment: a unit with room to be set up has no reserves button (${offered})`);
  check(errors.length === 0, `no page errors (${errors.join('; ')})`);
} finally {
  await browser.close();
  await srv.close();
}
process.exit(failed === 0 ? 0 : 1);
