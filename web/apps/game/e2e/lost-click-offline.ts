// A click while the guest is disconnected is never lost silently (coordinator wave 12, net lostActions 'report'): the
// game app's guest refuses it at once and tells the player ("Not sent: you are not connected to the host…"), where it
// used to vanish (the relay link sends only while connected). Desktop host + iPhone 13 guest on hi_host_decides_online
// (P2 active in the Charge phase): the phone's relay socket drops (a network blip; the host stays up), the phone taps
// End Charge Phase; the notice shows, nothing is pending, and the host's room never got the action. The top bar says
// the phone is offline ("Disconnected from server", Godot WebSocketRelay.disconnected) while it is, with Reconnect: a
// tap brings it back (caught up, and End Charge Phase then reaches the host), and a second blip recovers by itself.
// Last, the phone sleeps: its socket dies without a close (it still looks connected) while the host plays on; shown
// again, it finds the link dead, takes its seat back from the dead socket and catches up, no tap.
// Screenshots: web/test-results/game-lost-click-offline/*.png.  Run (from web/): node apps/game/e2e/lost-click-offline.ts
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
const OUT = join(web, 'test-results', 'game-lost-click-offline');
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
const outDir = join(web, '.build', 'game-e2e-lost-click-offline');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game, which ?scenario= needs (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'lost-click-offline-e2e-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.endsWith('/game/') ? u0 : `${u0.replace(/\/$/, '')}/game/`;
const { LegacyRelay } = (await import('@w40k/net/test-support/legacy-relay')) as unknown as { LegacyRelay: new () => { start(): Promise<number>; close(): Promise<void>; games: Map<string, { guest: unknown }>; dead: Set<unknown> } };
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
  check(r0.phase === 9 && r0.active === 2, `the phone (P2) has the Charge phase (phase ${r0.phase}, active P${r0.active})`);
  const seq0 = await phone.evaluate(() => (window as any).__game.play.client().seq);

  // the phone's own relay socket drops (a network blip: the guest's RelayClientLink socket closes, the host stays up).
  // The game app shows no overlay for it, so the board stays clickable — where a click used to vanish
  // (the automatic reconnect off for this part: the offline window is the test's; recovery is checked below, by the
  // top bar's Reconnect and then by the automatic retry)
  await phone.evaluate(() => { (window as any).__game.play.guest.retryMs = []; });
  await phone.evaluate(() => (window as any).__game.play.guest.link.ws.close(4000, 'network blip'));
  await phone.waitForFunction(() => (window as any).__game.play.guest.link.connected === false, null, { timeout: 10000 }).catch(() => undefined);
  check(await phone.evaluate(() => (window as any).__game.play.guest.link.connected === false), 'the phone\'s relay socket is down (the host is still up)');
  await phone.waitForSelector('#presence[data-offline="true"]', { timeout: 10000 }).catch(() => undefined);
  const off = await phone.evaluate(() => ({ offline: document.getElementById('presence')?.dataset.offline, text: document.getElementById('presence')?.textContent?.trim(), btn: !!document.getElementById('btn-guest-reconnect') }));
  check(off.offline === 'true' && /Disconnected from server/.test(String(off.text)) && off.btn, `the top bar says the phone is offline (Godot's "Disconnected from server"), with Reconnect: ${JSON.stringify(off)}`);
  await shot(phone, 'phone-0-offline-status');
  // the player taps End Charge Phase anyway (the phase bar's End, + its gate)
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
  await phone.waitForFunction(() => /Not sent: you are not connected to the host/.test(document.querySelector('.uk-hud-toast:not([hidden])')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => undefined);
  const st = await phone.evaluate(() => {
    const p = (window as any).__game.play;
    const c = p.client();
    const t = document.querySelector('.uk-hud-toast') as HTMLElement | null;
    return { seq: c.seq, lastRej: c.rejections.at(-1) ?? null, outbox: c.outbox?.length ?? 0, lost: c.lost ?? null, toast: t && !t.hidden ? t.textContent : null, pending: p.sessions?.[2]?.pending ?? null };
  });
  check(st.lastRej?.actionType === 'END_CHARGE' && /Not sent: you are not connected to the host/.test(String(st.lastRej?.reason)), `phone (${how}): END_CHARGE refused at once with the not-connected reason (${JSON.stringify(st.lastRej)})`);
  check(/Not sent: you are not connected to the host/.test(String(st.toast)), `the player sees it: "${String(st.toast).slice(0, 90)}"`);
  check(st.outbox === 0 && st.seq === seq0 && st.pending !== true, `nothing kept or pending (outbox ${st.outbox}, seq ${st.seq} = ${seq0}, board pending ${st.pending})`);
  await shot(phone, 'phone-1-click-while-disconnected');
  const r1 = await room(host);
  check(r1.phase === 9, `the host's room never got END_CHARGE (still the Charge phase: ${r1.phase})`);

  // recovery by the top bar's Reconnect: back online, the same client caught up, and the action goes through now
  await phone.click('#btn-guest-reconnect');
  await phone.waitForSelector('#presence[data-offline="false"]', { timeout: 15000 }).catch(() => undefined);
  const back = await phone.evaluate(() => { const p = (window as any).__game.play; const c = p.client(); return { offline: document.getElementById('presence')?.dataset.offline, text: document.getElementById('presence')?.textContent?.trim(), connected: p.guest.link.connected, seq: c.seq, desyncs: c.desyncs.length }; });
  const hostSeq = await host.evaluate(() => (window as any).__game.play.hosted.room.currentSeq);
  check(back.offline === 'false' && back.connected === true && /P1 online/.test(String(back.text)) && back.seq === hostSeq && back.desyncs === 0, `Reconnect: the top bar is back to "${back.text}", caught up to the host's #${hostSeq} (${JSON.stringify(back)})`);
  await shot(phone, 'phone-2-reconnected');
  const end2 = phone.locator('.uk-phase-bar .uk-end:not([disabled])').first();
  if (await end2.count()) {
    await end2.click();
    const gate = phone.locator('.uk-hud-prompt [data-uk-dialog] .uk-primary[data-uk-action]:not([disabled])').first();
    if (await gate.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false)) await gate.click();
  } else await phone.locator('button[data-action-type="END_CHARGE"]:not([disabled])').first().click({ timeout: 5000 });
  await host.waitForFunction(() => (window as any).__game.play.hosted.room.openDecisions().some((d: any) => d.kind === 'heroic_intervention'), null, { timeout: 15000 }).catch(() => undefined);
  const r2 = await room(host);
  check(r2.decisions.some(([k, p]) => k === 'heroic_intervention' && p === 1), `back online, End Charge Phase reaches the host: it waits on P1's Heroic Intervention (${JSON.stringify(r2.decisions)})`);

  // the automatic reconnect: another blip, no tap — the phone comes back by itself
  await phone.evaluate(() => { (window as any).__game.play.guest.retryMs = [500]; (window as any).__game.play.guest.link.ws.close(4000, 'network blip'); });
  await phone.waitForSelector('#presence[data-offline="true"]', { timeout: 10000 }).catch(() => undefined);
  const wentOff = await phone.evaluate(() => document.getElementById('presence')?.dataset.offline === 'true');
  await phone.waitForSelector('#presence[data-offline="false"]', { timeout: 15000 }).catch(() => undefined);
  const auto = await phone.evaluate(() => { const p = (window as any).__game.play; return { offline: document.getElementById('presence')?.dataset.offline, connected: p.guest.link.connected, desyncs: p.client().desyncs.length }; });
  check(wentOff && auto.offline === 'false' && auto.connected === true && auto.desyncs === 0, `a second blip: offline, then back by itself (automatic reconnect: ${JSON.stringify(auto)})`);

  // the phone sleeps (page hidden, the socket dead at the relay without a close) and the host answers its decision
  if (relay !== null) {
    const show = (v: string): Promise<void> => phone.evaluate((to: string) => {
      Object.defineProperty(document, 'visibilityState', { value: to, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, v);
    await show('hidden');
    relay.dead.add([...relay.games.values()].at(-1)!.guest);
    await host.locator('.uk-hud-prompt .uk-prompt button:not([disabled])', { hasText: /decline|skip|pass/i }).first().click({ timeout: 5000 });
    await phone.waitForTimeout(5500);
    const seqs = async (): Promise<{ phone: number; host: number; connected: boolean; offline: string }> => ({
      ...(await phone.evaluate(() => { const p = (window as any).__game.play; return { phone: p.client().seq, connected: p.guest.link.connected, offline: document.getElementById('presence')?.dataset.offline ?? '' }; })),
      host: await host.evaluate(() => (window as any).__game.play.hosted.room.currentSeq),
    });
    const asleep = await seqs();
    check(asleep.phone < asleep.host && asleep.connected, `asleep: the phone missed the host's play and its link still looks open (${JSON.stringify(asleep)})`);
    const t1 = Date.now();
    await show('visible');
    let up = await seqs();
    while (Date.now() - t1 < 15000 && !(up.phone === up.host && up.connected && up.offline === 'false')) {
      await phone.waitForTimeout(100);
      up = await seqs();
    }
    check(up.phone === up.host && up.connected && up.offline === 'false', `shown again: back and caught up by itself in ${((Date.now() - t1) / 1000).toFixed(1)} s (${JSON.stringify(up)})`);
    await shot(phone, 'phone-3-back-from-sleep');
    // the host's turn to sleep: its code died with its socket; shown again, it has a new one and an invite to send
    const code0: string = await host.evaluate(() => (window as any).__game.play.code);
    await host.evaluate(() => {
      const to = (v: string): void => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); };
      to('hidden');
      (window as any).__game.play.hosted.relay.ws.close(4000, 'asleep');
      setTimeout(() => to('visible'), 1000);
    });
    await host.waitForFunction((c: string) => { const g = (window as any).__game.play; return g.code !== '' && g.code !== c && g.hosted.relay.connected; }, code0, { timeout: 10000 }).catch(() => undefined);
    const h = await host.evaluate(() => ({ code: (window as any).__game.play.code, invite: (document.getElementById('invite-link') as HTMLInputElement | null)?.value ?? '', shown: document.getElementById('invite-link')?.checkVisibility() === true }));
    check(h.code !== '' && h.code !== code0 && h.shown && h.invite.includes(h.code), `the host comes back with a new code and its invite on screen (${code0} -> ${JSON.stringify(h)})`);
    await shot(host, 'host-4-back-from-sleep');
    const vp = host.viewportSize()!;
    await host.setViewportSize({ width: 375, height: 553 });
    await host.waitForTimeout(400);
    const fit = await host.evaluate(() => { const r = document.getElementById('disconnect-dialog')!.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: innerHeight, w: innerWidth }; });
    check(fit.top >= 0 && fit.bottom <= fit.h && fit.left >= 0 && fit.right <= fit.w, `the window with the invite fits an iPhone SE (${JSON.stringify(fit)})`);
    await shot(host, 'host-5-back-from-sleep-phone');
    await host.setViewportSize(vp);
  }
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
