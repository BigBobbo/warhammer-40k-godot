// Host-gone while the HOST decides (coordinator wave 11; cab0ac2a4 / 1fb95a86b / d52f5fcd8): the room lives on the
// host, so when the host leaves the relay with its OWN reactive decision open, the guest must get the #host-gone
// panel (Join again / Continue in single-player), not "Waiting for opponent's ... decision" forever.
// e2e/opponent-deciding-scenarios/hi_host_decides_online.json: hi_decline_online's set-up with P2 the active player.
// P1 hosts on a desktop context (?scenario=<id>&mode=host), P2 joins on a phone; P2 ends the Charge phase; the room
// waits on P1's Heroic Intervention (the phone is blocked behind #opponent-deciding); the host's page closes; the phone
// shows #host-gone and no #opponent-deciding; Continue in single-player hands the host's side to the AI, which answers
// the Heroic Intervention offer, and the game goes on to the Fight phase on the phone.
// Screenshots: web/test-results/game-host-gone-host-deciding/*.png.  Run (from web/): node apps/game/e2e/host-gone-host-deciding.ts
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const repo = resolve(web, '..');
const SCEN = join(here, 'opponent-deciding-scenarios');
const OUT = join(web, 'test-results', 'game-host-gone-host-deciding');
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// the app build, previewed with the fixture / scenario / engine-data mounts (as e2e/shooting.ts)
const FIXTURE_DIRS = [join(repo, '40k/tests/saves'), join(repo, '40k/saves')];
const GENERATED = join(web, 'packages/engine/src/data/generated');
type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let file: string | null = null;
  let type = 'application/json';
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
  else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
    file = FIXTURE_DIRS.map((d) => join(d, `${m![1]}.w40ksave`)).find((f) => existsSync(f)) ?? null;
    type = 'application/octet-stream';
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) file = join(SCEN, `${m[1]}.json`);
  else return next();
  if (file === null || !existsSync(file)) {
    res.statusCode = 404;
    res.end('');
    return;
  }
  res.setHeader('content-type', type);
  res.end(readFileSync(file));
}
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-host-gone-host-deciding');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game, which ?scenario= needs (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'host-gone-host-deciding-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
const { LegacyRelay } = (await import('@w40k/net/test-support/legacy-relay')) as unknown as { LegacyRelay: new () => { start(): Promise<number>; close(): Promise<void> } };
const relay = process.env.RELAY_URL ? null : new LegacyRelay();
const relayUrl = process.env.RELAY_URL ?? `ws://127.0.0.1:${await relay!.start()}`;
say(`app ${base} · relay ${relayUrl}`);

const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const open = async (dev: object, name: string): Promise<Page> => {
  const ctx = await pinned(browser.newContext(dev));
  const pg = await ctx.newPage();
  pg.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  pg.on('console', (m: any) => { if (m.type() === 'error' && !/WebSocket|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  await pg.goto(base);
  await pg.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await pg.click('#btn-settings');
  await pg.fill('#set-relay', relayUrl);
  await pg.click('#btn-save-settings');
  return pg;
};
const shot = (pg: Page, name: string): Promise<unknown> => pg.screenshot({ path: join(OUT, `${name}.png`) });
const room = (pg: Page): Promise<{ phase: number; active: number; decisions: Array<[string, number]>; waitingOn: number }> => pg.evaluate(() => {
  const r = (window as any).__game.play.hosted.room;
  return { phase: Number(r.state.meta.phase), active: Number(r.state.meta.active_player), decisions: r.openDecisions().map((d: any) => [d.kind, d.player]), waitingOn: r.waitingOn() };
});
/** What sits on top of the board's centre (a click there lands on this element): the overlay's id, else the board's. */
const topAtBoard = (pg: Page): Promise<string> => pg.evaluate(() => {
  const b = document.querySelector('#board-host')!.getBoundingClientRect();
  const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return el?.closest('#opponent-deciding') ? 'opponent-deciding' : el?.closest('#board-host') ? 'board' : String(el?.id || el?.tagName || 'none');
});

try {
  const host = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'host');
  await host.goto(`${base}?scenario=hi_host_decides_online&mode=host`);
  await host.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
  const bootErr = await host.locator('#boot-error').textContent().catch(() => null);
  if (bootErr) throw new Error(`boot: ${bootErr}`);
  await host.waitForSelector('#invite-link', { timeout: 30000 });
  const invite = await host.inputValue('#invite-link');
  const phone = await open({ ...devices['iPhone 13'] }, 'phone');
  await phone.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game\/?$/, '')));
  await phone.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await host.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 20000 }).catch(() => undefined);
  const r0 = await room(host);
  check(r0.phase === 9 && r0.active === 2, `P1 hosts, the phone (P2) joined; the Charge phase is P2's (phase ${r0.phase}, active P${r0.active})`);

  // P2 ends the Charge phase on the phone: the phase bar's End (+ its End-Phase gate), else the board's End button
  let how = '';
  const end = phone.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (await end.count()) {
    await end.click();
    how = 'phase bar End';
    const gate = phone.locator('.uk-hud-prompt [data-uk-dialog] .uk-primary[data-uk-action]:not([disabled])').first();
    if (await gate.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false)) {
      await gate.click();
      how += ' + gate';
    }
  } else {
    await phone.locator('button[data-action-type="END_CHARGE"]:not([disabled])').first().click({ timeout: 5000 });
    how = 'board END_CHARGE';
  }
  await phone.waitForSelector('#opponent-deciding', { timeout: 15000 }).catch(() => undefined);
  const r1 = await room(host);
  const blk = await phone.evaluate(() => { const e = document.getElementById('opponent-deciding'); return e ? { kind: e.dataset.kind, player: e.dataset.player } : null; });
  check(r1.waitingOn === 1 && r1.decisions.some(([k, p]) => k === 'heroic_intervention' && p === 1) && blk?.kind === 'heroic_intervention' && blk.player === '1',
    `phone (${how}): the room waits on the HOST's Heroic Intervention (${JSON.stringify(r1.decisions)}, waitingOn P${r1.waitingOn}); the phone is blocked: ${JSON.stringify(blk)}`);
  const hp = String(await host.locator('.uk-hud-prompt').textContent({ timeout: 10000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
  check(/Heroic Intervention/i.test(hp), `the host has its Heroic Intervention prompt open ("${hp.slice(0, 80)}")`);
  const top = await topAtBoard(phone);
  check(top === 'opponent-deciding', `a tap on the phone's board lands on the overlay, not the board (${top})`);
  await shot(phone, 'phone-1-blocked-host-deciding');

  // the host leaves the relay with its own decision open
  await host.context().close();
  await phone.waitForSelector('#host-gone', { timeout: 30000 }).catch(() => undefined);
  const view = await phone.evaluate(() => ({
    gone: !!document.getElementById('host-gone'),
    text: document.getElementById('host-gone')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    deciding: !!document.getElementById('opponent-deciding'),
    join: !!document.querySelector('#host-gone button[data-act="menu"]'),
    ai: !!document.querySelector('#host-gone button[data-act="dc-ai"]'),
    presence: document.getElementById('presence')?.textContent ?? '',
  }));
  check(view.gone && !view.deciding && view.join && view.ai,
    `host left mid-decision: the phone shows #host-gone (Join again + Continue in single-player), not "Player 1 is deciding" (${JSON.stringify(view)})`);
  await shot(phone, 'phone-2-host-gone-panel');

  // Continue in single-player: the AI takes the host's side, answers its Heroic Intervention, the game goes on
  await phone.locator('#host-gone button[data-act="dc-ai"]').click();
  const phoneState = (): Promise<number> => phone.evaluate(() => { const p = (window as any).__game?.play; return Number((p?.local?.room ?? p?.hosted?.room)?.state?.meta?.phase ?? p?.guest?.link?.client?.state?.meta?.phase ?? -1); });
  for (let t = 0; t < 60 && (await phoneState()) < 10; t++) await phone.waitForTimeout(500);
  const after = await phone.evaluate(() => {
    const p = (window as any).__game?.play;
    const st = (p?.local?.room ?? p?.hosted?.room)?.state ?? p?.guest?.link?.client?.state ?? null;
    return { phase: Number(st?.meta?.phase ?? -1), local: !!p?.local, gone: !!document.getElementById('host-gone'), deciding: !!document.getElementById('opponent-deciding') };
  });
  check(after.phase === 10 && !after.gone && !after.deciding, `Continue in single-player: the AI answered the host's offer, the phone plays on in the Fight phase (${JSON.stringify(after)})`);
  await shot(phone, 'phone-3-single-player-fight');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
} catch (e) {
  check(false, `threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await relay?.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
