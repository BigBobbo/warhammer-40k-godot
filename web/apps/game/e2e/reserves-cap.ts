// 11e 20.01: reserves are capped at 50% of the army's POINTS only (RES-UNIT-CAP fixed in new games). Real form, real
// clicks, on the default armies: Player 1 (Custodes, 10 units, 2000 pts) puts seven units in reserves (1120 pts):
// refused on points; with the seventh back on the table, six units (890 pts, over half its units) are accepted.
//   node apps/game/e2e/reserves-cap.ts   (screenshots: web/test-results/game/reserves-cap-*.png; SKIP_BUILD=1 reuses .build/game-e2e)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Win { __game?: { play?: { local?: { room?: { log: Array<{ action: { type?: string; unit_id?: string; player?: number } }> } } } } }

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
  const row = (uid: string) => page.locator(`.uk-hud-prompt select[data-uk-assign="reserve:${uid}"]`);
  const put = async (uid: string, on: boolean): Promise<void> => {
    const opts = await row(uid).locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value));
    await row(uid).selectOption(on ? opts.find((v) => v !== '')! : '');
  };
  const SIX = ['U_PROSECUTOR_SQUAD_A', 'U_PROSECUTOR_SQUAD_B', 'U_WITCHSEEKER_SQUAD_A', 'U_ALLARUS_CUSTODIANS_A', 'U_AQUILON_TERMINATORS_WITH_SOLARITE_POWER_GAUNTLETS_A', 'U_TRAJANN_VALORIS_A'];
  await row(SIX[0]).waitFor({ timeout: 60000 });
  await page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]').selectOption('U_TRAJANN_VALORIS_A').catch(() => undefined);
  for (const uid of SIX) await put(uid, true);
  await row('U_AQUILON_TERMINATORS_WITH_SOLARITE_POWER_GAUNTLETS_A').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'reserves-cap-1-six-units.png') });
  await put('U_CONTEMPTOR_GALATUS_DREADNOUGHT_A', true);
  const submit = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
  await submit.click();
  const problem = page.locator('.uk-hud-prompt [data-uk-problem]');
  await page.waitForFunction(() => /reserves/.test(document.querySelector('.uk-hud-prompt [data-uk-problem]')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => undefined);
  const said = String(await problem.textContent());
  check(/Exceeds 50% reserves points limit: \d+ \+ \d+ > 1000/.test(said) && !/unit limit/.test(said), `seven units, 1120 pts: refused on points only ("${said}")`);
  await problem.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'reserves-cap-2-refused-on-points.png') });
  await put('U_CONTEMPTOR_GALATUS_DREADNOUGHT_A', false);
  await submit.click();
  await page.waitForFunction(() => (window as unknown as Win).__game?.play?.local?.room?.log.some((e) => e.action.type === 'CONFIRM_FORMATIONS'), null, { timeout: 15000 }).catch(() => undefined);
  const log = await page.evaluate(() => ((window as unknown as Win).__game?.play?.local?.room?.log ?? []).map((e) => e.action));
  const reserved = log.filter((a) => a.type === 'DECLARE_RESERVES').map((a) => String(a.unit_id)).sort();
  check(JSON.stringify(reserved) === JSON.stringify([...SIX].sort()) && log.some((a) => a.type === 'CONFIRM_FORMATIONS'), `six of ten units, 890 pts: accepted and confirmed (${reserved.length} declared)`);
  await page.screenshot({ path: join(out, 'reserves-cap-3-confirmed.png') });
  check(errors.length === 0, `no page errors (${errors.join('; ')})`);
} finally {
  await browser.close();
  await srv.close();
}
process.exit(failed === 0 ? 0 : 1);
