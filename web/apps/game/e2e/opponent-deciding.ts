// MA-42 online (Main.show_reactive_stratagem_waiting / _on_stratagem_window_opened): while the OTHER seat answers a
// reactive decision, this seat's board is blocked behind "Waiting for opponent's <name> decision..." — the board does
// not live-check drags the engine would refuse ("Waiting for Player N to decide on a stratagem").
// Godot's iss15_heroic_intervention_decline_11e set-up (e2e/opponent-deciding-scenarios/hi_decline_online.json), hosted
// online: P1 hosts on a desktop context (?scenario=<id>&mode=host), P2 joins on a phone from the invite link; P1 ends
// the Charge phase (its phase bar End + gate, else the board's End button), P2's phone gets the Heroic Intervention
// prompt while the host is blocked (the overlay takes the board's clicks); P2 declines; the host's board is free again.
// Screenshots: web/test-results/game-opponent-deciding/*.png.  Run (from web/): node apps/game/e2e/opponent-deciding.ts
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
const OUT = join(web, 'test-results', 'game-opponent-deciding');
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
const outDir = join(web, '.build', 'game-e2e-opponent-deciding');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game, which ?scenario= needs (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'opponent-deciding-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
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
  await host.goto(`${base}?scenario=hi_decline_online&mode=host`);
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
  check(r0.phase === 9 && r0.active === 1 && (await host.locator('#opponent-deciding').count()) === 0, `P1 hosts the Charge phase (phase ${r0.phase}, active P${r0.active}); the phone joined; no block yet`);

  // P1 ends the Charge phase on its screen: the phase bar's End (+ its End-Phase gate), else the board's End button
  let how = '';
  const end = host.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (await end.count()) {
    await end.click();
    how = 'phase bar End';
    const gate = host.locator('.uk-hud-prompt [data-uk-dialog] .uk-primary[data-uk-action]:not([disabled])').first();
    if (await gate.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false)) {
      await gate.click();
      how += ' + gate';
    }
  } else {
    await host.locator('button[data-action-type="END_CHARGE"]:not([disabled])').first().click({ timeout: 5000 });
    how = 'board END_CHARGE';
  }
  await host.waitForSelector('#opponent-deciding', { timeout: 15000 }).catch(() => undefined);
  const r1 = await room(host);
  const blk = await host.evaluate(() => { const e = document.getElementById('opponent-deciding'); return e ? { kind: e.dataset.kind, player: e.dataset.player, text: e.textContent?.replace(/\s+/g, ' ').trim() } : null; });
  check(blk !== null && blk.kind === 'heroic_intervention' && blk.player === '2' && /Waiting for opponent's Heroic Intervention decision/.test(String(blk.text)),
    `host (${how}): the room waits on P2 (${JSON.stringify(r1.decisions)}, waitingOn P${r1.waitingOn}); the host's board is blocked: ${JSON.stringify(blk)}`);
  const top = await topAtBoard(host);
  check(top === 'opponent-deciding', `a click on the host's board lands on the overlay, not the board (${top})`);
  await shot(host, 'desktop-1-host-blocked-hi');

  // P2 decides on the phone: the Heroic Intervention prompt, Decline
  const prompt = phone.locator('.uk-hud-prompt');
  await prompt.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
  const ptext = String(await prompt.textContent().catch(() => '')).replace(/\s+/g, ' ').trim();
  check(/Heroic Intervention/i.test(ptext) && (await phone.locator('#opponent-deciding').count()) === 0, `phone (P2): the Heroic Intervention prompt, no block on the decider ("${ptext.slice(0, 90)}")`);
  await shot(phone, 'phone-1-decider-hi-prompt');
  const decline = phone.locator('.uk-hud-prompt [data-uk-action]').filter({ hasText: /Decline|No Heroic/i }).first();
  if (await decline.count()) await decline.click();
  else check(false, `phone: no Decline in the prompt (${ptext.slice(0, 120)})`);
  await host.waitForFunction(() => !document.getElementById('opponent-deciding'), null, { timeout: 15000 }).catch(() => undefined);
  const r2 = await room(host);
  const top2 = await topAtBoard(host);
  check((await host.locator('#opponent-deciding').count()) === 0 && r2.phase === 10 && top2 === 'board', `P2 declined: the host's block is gone (phase ${r2.phase}, decisions ${JSON.stringify(r2.decisions)}, board centre -> ${top2})`);
  await shot(host, 'desktop-2-host-free-fight');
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
