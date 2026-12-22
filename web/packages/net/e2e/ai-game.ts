// Phase 6 EXIT e2e ("two browsers play a full game; kill and restart a client
// mid-game and it rejoins"): a Room for cf_g01 (codex-free root; SQLite store,
// shared test-mode seeds, AI seats with lockstep in-action deciders) behind a
// WsRoomHost in this process; two Chromium pages (ai-game/), each seat played
// by AI4's AiDriver in the browser over a lockstep replica, every action sent
// through @w40k/net's NetClient. Mid-game: page 2 is RELOADED (rejoins by
// token from a snapshot, new replica + AI memory); later the ROOM HOST is
// restarted from SQLite (both pages reconnect and catch up). Asserts: game end
// reached; the final state hash is identical on both pages and the room;
// 0 desyncs; screenshots of both pages at the reload, the restart and the end.
//   node packages/net/e2e/ai-game.ts [--out DIR]     (needs @w40k/ai's driver + @w40k/board)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '@w40k/engine/core';
import { fromBundle, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { Room, stateHashes } from '../src/index.ts';
import { WsRoomHost } from '../src/ws-host.ts';
import { openNodeSqliteStore } from '../src/node-sqlite.ts';
import { lockstepContext } from './ai-game/seat.ts';

declare const process: { argv: string[]; env: { [k: string]: string | undefined }; stdout: { write(s: string): void }; exitCode: number; exit(n: number): never };

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'net')));
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// ---- the room (Node)
const bundle = JSON.parse(gunzipSync(readFileSync(join(web, 'packages/engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'))).toString());
const source = fromBundle(bundle, 'cf_g01');
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
const IN_ACTION = { aiData, seed: 777 };
const localEffect = (s: any): void => void stampTokenLoadouts(s, tables.loadout);
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };
const rng0 = source.rng ? { testModeSeed: String(source.rng.testModeSeed), counter: source.rng.counter } : null;
const dir = mkdtempSync(join(tmpdir(), 'w40k-exit-'));
const dbFile = join(dir, 'rooms.db');
let store = openNodeSqliteStore(dbFile);
const roomOpts = { rngSeeds: 'none' as const, localEffect, shareRng: true, snapshotEvery: 50, keepResults: 300 };
let room = Room.create({ room: 'cf_g01', ctx: lockstepContext(tables, source.initialState, rng0, IN_ACTION), state: cloneValue(source.initialState), tokens: TOKENS, store, config: { root: 'cf_g01' }, ...roomOpts });
let host = new WsRoomHost({ rooms: (c) => (c === room.id ? room : null) });
const port = await host.start();

// ---- the pages
const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, 'ai-game');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'net-ai-game-e2e'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const base = server.resolvedUrls.local[0];
interface Page {
  goto(u: string): Promise<unknown>;
  reload(): Promise<unknown>;
  evaluate<T>(f: string | ((a: any) => T), a?: unknown): Promise<T>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
  waitForFunction(f: string | ((a: any) => unknown), a?: unknown, o?: unknown): Promise<unknown>;
  locator(s: string): { getAttribute(n: string): Promise<string | null> };
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
}
const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newContext(o?: unknown): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> };
};
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const pages: { [seat: number]: Page } = {};
const attr = async (seat: number, n: string): Promise<string> => (await pages[seat].locator('#net').getAttribute(n)) ?? '';
const shot = (name: string): Promise<unknown> => Promise.all([1, 2].map((s) => pages[s].screenshot({ path: join(out, `exit-p${s}-${name}.png`), fullPage: true })));
let finalCheck = false;
try {
  for (const seat of [1, 2]) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 820 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(`page ${seat} error: ${String(e)}`));
    page.on('console', (m) => {
      if (m.type?.() === 'error' && !m.text().includes('WebSocket')) failures.push(`page ${seat} console error: ${m.text()}`);
    });
    await page.goto(`${base}?ws=${encodeURIComponent(`ws://127.0.0.1:${port}/net/v1`)}&room=cf_g01&seat=${seat}&token=${TOKENS[String(seat) as '1' | '2']}&aiSeed=${Number(bundle.seed?.ai_seed ?? 1) + seat}&inActionSeed=${IN_ACTION.seed}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    pages[seat] = page;
  }
  say(`pages ready; starting the game (room seq ${room.currentSeq})`);
  room.start();

  // ---- play; reload page 2 mid-game, restart the host later
  let reloadedAt = -1;
  let restartedAt = -1;
  let last = { seq: -1, at: Date.now() };
  for (;;) {
    await new Promise((r) => setTimeout(r, 250));
    const seq = room.currentSeq;
    if (seq !== last.seq) last = { seq, at: Date.now() };
    if (Date.now() - last.at > 60000) {
      failures.push(`stalled at seq ${seq} (phase ${room.state.meta.phase}, R${room.state.meta.battle_round}, active P${room.state.meta.active_player}, decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))})`);
      break;
    }
    if (reloadedAt < 0 && seq > 250) {
      reloadedAt = seq;
      await shot('1-before-reload');
      say(`reloading page 2 at seq ${seq}`);
      await pages[2].reload();
      await pages[2].waitForSelector('body[data-ready="1"]', { timeout: 120000 });
      say(`page 2 back at #${await attr(2, 'data-seq')}`);
    }
    if (restartedAt < 0 && reloadedAt > 0 && seq > 500) {
      restartedAt = seq;
      say(`restarting the room host at seq ${seq} (SQLite)`);
      await host.close();
      store.close();
      await new Promise((r) => setTimeout(r, 1500));
      await shot('2-host-down');
      store = openNodeSqliteStore(dbFile);
      room = Room.restore(store, 'cf_g01', () => lockstepContext(tables, source.initialState, rng0, IN_ACTION), roomOpts);
      host = new WsRoomHost({ port, rooms: (c) => (c === room.id ? room : null) });
      await host.start();
      say(`room restored from SQLite at seq ${room.currentSeq}`);
    }
    if (room.state.meta?.game_ended === true || room.gameOver !== null) break;
  }
  check(reloadedAt > 0, `page 2 reloaded mid-game (seq ${reloadedAt})`);
  check(restartedAt > 0, `room host restarted from SQLite mid-game (seq ${restartedAt})`);
  check(room.state.meta?.game_ended === true, `game end reached: round ${room.state.meta?.battle_round}, winner P${room.state.meta?.winner}, ${room.currentSeq} results`);
  const want = { seq: String(room.currentSeq), hash: String(computeStateHash(room.state as never)) };
  for (const s of [1, 2]) {
    await pages[s].waitForFunction((w: { seq: string; hash: string }) => { const n = document.getElementById('net')!; return n.dataset.seq === w.seq && n.dataset.hash === w.hash; }, want, { timeout: 20000 }).catch(() => undefined);
    const [seq, hash, desyncs, ended] = await Promise.all(['data-seq', 'data-hash', 'data-desyncs', 'data-ended'].map((n) => attr(s, n)));
    check(seq === want.seq && hash === want.hash, `page ${s}: final result #${seq}, state hash ${hash} = room #${want.seq} ${want.hash}`);
    check(desyncs === '0', `page ${s}: 0 desyncs`);
    check(ended === 'true', `page ${s} shows the game over`);
  }
  const ext = await Promise.all([1, 2].map((s) => pages[s].evaluate(() => JSON.stringify((window as any).__seat.link.client.hashes()))));
  check(ext[0] === ext[1] && ext[0] === JSON.stringify(stateHashes(room.state)), `state + extended hashes equal on both pages and the room (${ext[0]})`);
  for (const s of [1, 2]) {
    const why = await pages[s].evaluate(() => JSON.stringify({ resyncs: (window as any).__seat.ai.replica.resyncs, fallbacks: (window as any).__seat.ai.fallbacks, mismatches: (window as any).__seat.ai.replica.mismatches }));
    say(`page ${s} replica: ${why}`);
  }
  await new Promise((r) => setTimeout(r, 600));
  await shot('3-final');
  finalCheck = true;
} finally {
  await browser.close();
  await server.close();
  await host.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
say(`screenshots: ${out}`);
if (failures.length || !finalCheck) {
  say(`FAILED:\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
