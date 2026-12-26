// Orks vs Custodes in the game app ONLINE, end to end (Playwright): the z3-cmc.ts cases (z3-cmc-lib.ts) played by two
// devices joined to one room over the relay: P1 hosts on a desktop, P2 joins from the invite link on a phone
// (iPhone 13). Each case's data-prepped state is the host's new game: the scenario's fixture save with its prep
// (loaded in Node like the browser's test host does: loadSave + prepareLoadedState), started through the app's
// own PlayScreen in host mode (HostedGame: the Room, the relay, the turn timer), then transition_to_phase. Every
// step is a real click / tap / drag on the device of the seat that acts (a hot-seat `handoff` step switches the
// device); after it both screens must show the same state hash at the same result seq, with no desync.
// One case kills P2's browser mid-Command phase while its War Cry window waits, reopens the invite in a new
// browser and checks the joiner resumes at the same pending decision, then answers it. The Swift as the Eagle case
// restarts the HOST mid-Movement while P2's window waits: P1's browser closes (its storage kept, as a real browser
// restart keeps it), reopens, resumes the room from the menu's Resume list and opens a new relay code; P2 opens
// the new invite; both at the same pending decision and hash. online_turn_timer_war_cry (online only) sets the
// host's turn timer to 6 s and lets P2's War Cry window run out (NetworkManager _on_turn_timeout: declined).
// online_host_restart_no_storage: the host reopens in a fresh browser (no saved room): the menu offers no Resume
// entry and the joiner keeps waiting for a new code, cleanly. A step's `desyncGap` pins a known result-order gap
// on the joiner (it resyncs to the same hash); none is pinned now.
//   node apps/game/e2e/z3-cmc-online.ts [--only <case,...>]   (from web/; npm run test:e2e:z3-cmc-online -w apps/game)
// Screenshots + steps.md: web/test-results/game-z3-cmc-online/. SKIP_BUILD=1 reuses the last build; RELAY_URL=ws://…
// uses a real relay instead of the in-process legacy relay.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { LegacyRelay } from '@w40k/net/test-support/legacy-relay';
import { loadSave } from '@w40k/engine/state';
import { prepareLoadedState } from '@w40k/game-test/scenario';
import { CASES, arg, check, engineData, info, launchBrowser, outDirFor, preparedSave, results, runStep, say, settle, buttons, startApp } from './z3-cmc-lib.ts';
import type { Case, Dict, Page, Sc } from './z3-cmc-lib.ts';

const out = outDirFor('game-z3-cmc-online');
const srv = await startApp();
const base = srv.base;
const relay = process.env.RELAY_URL ? null : new LegacyRelay();
const relayUrl = process.env.RELAY_URL ?? `ws://127.0.0.1:${await relay!.start()}`;
say(`relay ${relayUrl}`);
const { browser, devices } = await launchBrowser();
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { ...devices['iPhone 13'] };
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });

/** The scenario's state before START_GAME, as the browser test host builds it (test-host.ts bootScenario). */
function initialState(sc: Sc): Dict {
  const bytes = preparedSave(sc);
  if (!bytes) throw new Error(`no fixture ${sc.fixture}`);
  const loaded = loadSave(bytes, { codec: { gzip: (b: Uint8Array) => new Uint8Array(gzipSync(b)), gunzip: (b: Uint8Array) => new Uint8Array(gunzipSync(b)) } } as never) as Dict;
  if (!loaded.ok) throw new Error(`fixture ${sc.fixture} did not load: ${String(loaded.error)}`);
  const state = loaded.state as Dict;
  prepareLoadedState(state as never, { disable_ai: true, steps: [], ...sc } as never, engineData as never);
  return state;
}

async function newPage(ctxOpts: Dict, name: string): Promise<{ ctx: any; page: Page }> {
  const ctx = await pinned(browser.newContext(ctxOpts));
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => say(`pageerror (${name}): ${String(e)}`));
  page.on('console', (m: any) => {
    if (String(m.text()).startsWith('Z3')) say(`console (${name}): ${m.text()}`);
  });
  return { ctx, page };
}
/** The app's menu, its relay setting pointed at the test relay (real clicks on Settings). */
async function menuWithRelay(page: Page, url = `${base}/`, timerS = 90): Promise<void> {
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.click('#btn-settings');
  await page.fill('#set-relay', relayUrl);
  await page.fill('#set-timer', String(timerS));
  await page.click('#btn-save-settings');
  if (url !== `${base}/`) await page.goto(url);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
}

interface Online { host: { ctx: any; page: Page }; guest: { ctx: any; page: Page }; invite: string; roomId: string }

/** P1 hosts the scenario's state; P2 (a phone) joins from the invite link. */
async function openOnline(sc: Sc): Promise<Online> {
  const host = await newPage(DESKTOP, 'host');
  // ?scenario= boots the test host (window.__game, the app's tables); its hot-seat game is left for the hosted one
  await menuWithRelay(host.page, `${base}/?scenario=${sc.id}`, sc.turn_timer_s ?? 90);
  await host.page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  const tag = `${sc.id.replace(/[^a-z0-9]/gi, '').slice(0, 12)}${Date.now().toString(36)}`;
  await host.page.evaluate(
    async ([state, cfg, roomId, tokens, optIn]: [Dict, Dict, string, Dict, boolean]) => {
      const g = (window as any).__game;
      const PlayScreen = g.play.constructor;
      g.play.leave();
      const ps = new PlayScreen(g.app.deps(), cfg, roomId);
      g.app.play = ps;
      await ps.startNew(state, { tokens });
      // ScenarioRunner's hermetic settings (test-host.ts): ability-card offers off unless the scenario opts in
      ps.hosted.room.ctx.settings.offersSuppressed = !optIn;
    },
    [initialState(sc), { mode: 'host', label: `scenario ${sc.id}`, seed: sc.rng_seed ?? 1, aiSeed: (sc.rng_seed ?? 1) + 1, inActionSeed: (sc.rng_seed ?? 1) + 2 }, `g-z3-${tag}`, { 1: `h${tag}`, 2: `j${tag}` }, sc.custodes_abilities === true] as const,
  );
  await host.page.waitForSelector('#lobby-code', { timeout: 30000 });
  const invite = String(await host.page.inputValue('#invite-link'));
  const guest = await newPage(PHONE, 'guest');
  await joinFromInvite(guest.page, invite);
  await host.page.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 });
  if (typeof sc.transition_to_phase === 'number') await host.page.evaluate((p: number) => (window as any).__game.transitionToPhase(p), sc.transition_to_phase);
  if (sc.martial_katah !== true) throw new Error('online: the katah policy (martial_katah false) is not applied by this runner');
  return { host, guest, invite, roomId: `g-z3-${tag}` };
}
async function joinFromInvite(page: Page, invite: string): Promise<void> {
  await menuWithRelay(page, invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

/** Both screens at the host room's seq, the same state hash, no desync (waits up to ~8 s for the relay). */
async function inSync(o: Online, base = 0): Promise<{ ok: boolean; why: string; seq: number; hash: string; desyncs: number; gaps: boolean }> {
  const read = async (page: Page): Promise<{ seq: number; hash: string; desyncs: number; mode: string }> =>
    page.evaluate(() => {
      const c = (window as any).__game.play.client();
      return { seq: c?.seq ?? -1, hash: document.getElementById('state-hash')?.textContent ?? '', desyncs: c?.desyncs?.length ?? -1, mode: document.getElementById('net-strip')?.dataset.mode ?? '' };
    });
  let h = await read(o.host.page);
  let g = await read(o.guest.page);
  for (let k = 0; k < 40; k++) {
    const roomSeq = await o.host.page.evaluate(() => (window as any).__game.play.hosted.room.currentSeq);
    if (h.seq === roomSeq && g.seq === roomSeq && h.hash !== '' && h.hash === g.hash) break;
    await o.host.page.waitForTimeout(200);
    h = await read(o.host.page);
    g = await read(o.guest.page);
  }
  const ok = h.seq === g.seq && h.hash !== '' && h.hash === g.hash && g.desyncs === base && h.mode === 'host' && g.mode === 'join';
  const gaps = await o.guest.page.evaluate((b: number) => ((window as any).__game.play.client().desyncs as Array<{ kind: string }>).slice(b).every((d) => d.kind === 'gap'), base);
  if (g.desyncs > base) say(`     phone desyncs: ${await o.guest.page.evaluate(() => JSON.stringify((window as any).__game.play.client().desyncs).slice(0, 1500))}; host log ${JSON.stringify((await info(o.host.page)).log)}`);
  return { ok, why: `host #${h.seq} ${h.hash} (${h.mode}) · phone #${g.seq} ${g.hash} (${g.mode}, desyncs ${g.desyncs})`, seq: h.seq, hash: h.hash, desyncs: g.desyncs, gaps };
}

const table: Array<{ kase: string; step: string; seat: number; ok: boolean; seq: number; hash: string; shot: string }> = [];
async function runCase(c: Case): Promise<void> {
  const o = await openOnline(c.sc);
  let seat = 1;
  const page = (): Page => (seat === 1 ? o.host.page : o.guest.page);
  let n = 0;
  let known = 0; // the phone's desyncs a pinned gap step accounted for
  const snap = async (label: string, ok: boolean, gap?: string): Promise<void> => {
    let s = await inSync(o, known);
    if (gap !== undefined) {
      // a pinned result-order gap: the joiner resynced to the same state (hash + seq), every new desync a 'gap'
      const pinned = s.desyncs > known && s.gaps && /phone #(\d+) (\d+)/.exec(s.why)?.slice(1).join(' ') === `${s.seq} ${s.hash}`;
      check(pinned, `[online] ${c.id}: ${gap}${pinned ? '' : ` — GAP FIXED? (${s.why})`}`);
      known = s.desyncs;
      s = await inSync(o, known);
    }
    check(s.ok, `[online] ${c.id}: after "${label}" both screens in sync: ${s.why}`);
    const name = `${c.id}-${String(n++).padStart(2, '0')}-P${seat}-${label.replace(/[^\w]+/g, '_').slice(0, 40)}`;
    await shot(page(), name);
    // the other device too, at the same result (it shows the opponent's view of the step)
    await shot(seat === 1 ? o.guest.page : o.host.page, `${name}-other`);
    table.push({ kase: c.id, step: label, seat, ok: ok && s.ok, seq: s.seq, hash: s.hash, shot: `${name}.png` });
  };
  await snap('entry', true);
  for (const st of c.steps) {
    if (st.mode === 'hotseat' || 'diff' in st) continue;
    if ('dump' in st) {
      say(`  [online ${c.id}] ${st.dump} P${seat}: ${JSON.stringify(await info(page()))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page()))}`);
      continue;
    }
    if ('handoff' in st) {
      seat = seat === 1 ? 2 : 1;
      continue;
    }
    const label = st.label ?? ('expect' in st ? st.what : JSON.stringify(st).slice(1, 50));
    if ('wait' in st) {
      await page().waitForTimeout(st.wait * 1000);
      await snap(label, true);
      continue;
    }
    if ('restartHost' in st) {
      // a browser restart keeps the page's storage (the saved room): the context's storage state carries it
      const storage = await o.host.ctx.storageState();
      await o.host.ctx.close();
      await o.guest.page.waitForFunction(() => /host left/.test(document.getElementById('presence')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
      check(/host left/.test(String(await o.guest.page.locator('#presence').textContent())), `[online] ${c.id}: P1's browser closed -> the phone shows "host left — waiting for a new code"`);
      await shot(o.guest.page, `${c.id}-${String(n++).padStart(2, '0')}-P2-host_left`);
      if (st.emptyStorage) {
        // the cannot-resume path: a fresh browser has no saved room — the menu must come up with no Resume entry
        // for it (not hang on "Resuming…"), and the joiner keeps waiting for a new code
        o.host = await newPage(DESKTOP, 'host-fresh');
        await o.host.page.goto(`${base}/`);
        const up = await o.host.page.waitForSelector('#btn-new', { timeout: 30000 }).then(() => true, () => false);
        const entries = await o.host.page.locator('[data-resume]').count();
        check(up && entries === 0, `[online] ${c.id}: the fresh host browser shows the menu with no Resume entry (${entries} entr${entries === 1 ? 'y' : 'ies'})`);
        await shot(o.host.page, `${c.id}-${String(n++).padStart(2, '0')}-P1-fresh_menu_no_resume`);
        await o.guest.page.waitForTimeout(3000);
        const waiting = /host left/.test(String(await o.guest.page.locator('#presence').textContent()));
        const errs = await o.guest.page.evaluate(() => (window as any).__game?.errors?.() ?? []);
        check(waiting && errs.length === 0, `[online] ${c.id}: the phone still waits for a new code, no error (${String(await o.guest.page.locator('#presence').textContent())})`);
        await shot(o.guest.page, `${c.id}-${String(n++).padStart(2, '0')}-P2-still_waiting`);
        table.push({ kase: c.id, step: label, seat, ok: up && entries === 0 && waiting, seq: -1, hash: '', shot: '' });
        break;
      }
      o.host = await newPage({ ...DESKTOP, storageState: storage }, 'host-restarted');
      say(`     host restart: ${base}/ · ${storage.origins?.length ?? 0} origin(s) stored`);
      await o.host.page.goto(`${base}/`);
      await o.host.page.waitForSelector(`[data-resume="${o.roomId}"][data-role="host"]`, { timeout: 30000 });
      await shot(o.host.page, `${c.id}-${String(n++).padStart(2, '0')}-P1-menu_resume`);
      await o.host.page.click(`[data-resume="${o.roomId}"][data-role="host"]`);
      await o.host.page.waitForSelector('#lobby-code', { timeout: 30000 });
      o.invite = String(await o.host.page.inputValue('#invite-link'));
      say(`     resumed host invite: ${o.invite}`);
      // the scenario's hermetic setting, as at the start (a resumed room builds a fresh context)
      await o.host.page.evaluate((optIn: boolean) => ((window as any).__game.play.hosted.room.ctx.settings.offersSuppressed = !optIn), c.sc.custodes_abilities === true);
      // the phone's "The host left the relay … Join again": the menu, Join online game, paste the new invite, Join
      await o.guest.page.locator('#host-gone button[data-act="menu"]').click();
      await o.guest.page.click('#btn-join');
      await o.guest.page.fill('#join-invite', o.invite);
      await o.guest.page.click('#btn-join-go');
      await o.guest.page.waitForSelector('#game #board-host svg', { timeout: 60000 });
      await o.host.page.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
      check((await o.host.page.locator('#lobby-panel').count()) === 0, `[online] ${c.id}: P2 tapped Join again and pasted the resumed host's new invite -> back in the game`);
      await settle(o.guest.page);
      await snap(label, true);
      continue;
    }
    if ('rejoin' in st) {
      await o.guest.ctx.close();
      await o.host.page.waitForSelector('#disconnect-dialog', { timeout: 15000 }).catch(() => undefined);
      check((await o.host.page.locator('#disconnect-dialog').count()) === 1, `[online] ${c.id}: P2's browser closed -> the host shows the disconnect dialog`);
      await shot(o.host.page, `${c.id}-${String(n++).padStart(2, '0')}-P1-disconnect_dialog`);
      o.guest = await newPage(PHONE, 'guest-rejoined');
      await joinFromInvite(o.guest.page, o.invite);
      await o.host.page.waitForFunction(() => !document.getElementById('disconnect-dialog'), null, { timeout: 15000 }).catch(() => undefined);
      check((await o.host.page.locator('#disconnect-dialog').count()) === 0, `[online] ${c.id}: P2 rejoined from the invite -> the dialog closes`);
      await settle(o.guest.page);
      await snap(label, true);
      continue;
    }
    if ('expect' in st) {
      const src = st.online === undefined ? st.expect : st.online;
      if (src === null) continue;
      // i: the acting device's view, with the room's log and open decisions (the host holds the Room)
      const room = await info(o.host.page);
      const i = { ...(await info(page())), log: room.log, decisions: room.decisions };
      const ok = await page().evaluate(([s, ii]: [string, Dict]) => {
        try {
          return !!new Function('st', 'i', `return (${s});`)((window as any).__game.play.client().state, ii);
        } catch {
          return false;
        }
      }, [src, i]);
      check(ok, `[online] ${c.id} (P${seat}'s screen): ${st.what}${!ok && st.what.startsWith('GAP') ? ' — GAP FIXED? play this step for real now' : ''}`);
      if (!ok) say(`     info: ${JSON.stringify(i)}`);
      table.push({ kase: c.id, step: `✓ ${st.what}`, seat, ok, seq: -1, hash: '', shot: '' });
      continue;
    }
    try {
      await runStep(page(), st);
      await settle(page());
      await snap(label, true, st.desyncGap);
    } catch (e) {
      check(false, `[online] ${c.id}: P${seat} step ${label}: ${String(e).split('\n')[0]}`);
      say(`     info: ${JSON.stringify(await info(page()))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page()))}`);
      await snap(`FAILED ${label}`, false);
      break;
    }
  }
  for (const [who, pg] of [['host', o.host.page], ['phone', o.guest.page]] as const) {
    const errs = await pg.evaluate(() => (window as any).__game?.errors?.() ?? []).catch(() => []);
    check(errs.length === 0, `[online] ${c.id}: no app errors on the ${who}${errs.length ? ` (${JSON.stringify(errs).slice(0, 300)})` : ''}`);
  }
  await o.guest.ctx.close();
  await o.host.ctx.close();
}

const only = arg('only', '');
try {
  for (const c of CASES) if (!only || only.split(',').some((x) => c.id.startsWith(x))) await runCase(c);
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
  await relay?.close();
}
writeFileSync(join(out, 'steps.md'), ['| case | step | seat | ok | seq | hash (both screens) | screenshot |', '|---|---|---|---|---|---|---|', ...table.map((r) => `| ${r.kase} | ${r.step} | P${r.seat} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.seq >= 0 ? r.seq : ''} | ${r.hash} | ${r.shot} |`)].join('\n') + '\n');
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots + steps.md in ${out}`);
process.exit(failed.length ? 1 : 0);
