// Browser two-player e2e (plan Phase 6 x 5.2): a Room for cf_g01 behind a
// WsRoomHost in this process; two Chromium pages, each @w40k/board's BoardUI
// over a NetBoardSession (e2e/board-net/) — P1 on page 1, P2 on page 2.
//   1. both pages show the room's state (hash = room's);
//   2. P1 drags a legal move with the mouse on page 1 -> the room applies it
//      -> page 2's board shows the moved unit, every hash equal;
//   3. page 2 refuses to move P1's unit out of turn (the room's reason);
//   4. page 2 disconnects mid-turn, P1 moves again, page 2 reconnects ->
//      catch-up -> in sync.
// Screenshots of both pages at each stage.
//   node packages/net/e2e/board-net.ts [--out DIR]     (needs @w40k/board in the workspace)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneValue } from '@w40k/engine/core';
import { Room, stateHashes } from '../src/index.ts';
import { WsRoomHost } from '../src/ws-host.ts';
import { freshContext, loadOpening, localEffect } from '../test/support/cf-opening.ts';

declare const process: { argv: string[]; env: { [k: string]: string | undefined }; stdout: { write(s: string): void }; exitCode: number };

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'net-board')));
mkdirSync(out, { recursive: true });

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
  if (!ok) failures.push(what);
};

// ---- the room: cf_g01 played (server side, as the players' recorded actions) up to P1's first MOVEMENT action
const opening = loadOpening();
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };
const room = Room.create({ room: 'cf_g01', ctx: freshContext(opening.source), state: cloneValue(opening.source.initialState), tokens: TOKENS, rngSeeds: 'none', localEffect, keepResults: 500 });
room.start();
let k = 0;
while (k < opening.script.length && Number(room.state.meta.phase) !== 7) {
  const a = opening.script[k++].action;
  const r = room.submit(Math.trunc(Number(a.player ?? room.state.meta.active_player)), a);
  if (!r.ok) throw new Error(`setup: ${String(a.type)} refused: ${r.reason}`);
}
check(Number(room.state.meta.phase) === 7 && Number(room.state.meta.active_player) === 1, `room at R1 P1 MOVEMENT after ${k} script actions (seq ${room.currentSeq})`);
const host = new WsRoomHost({ rooms: (code) => (code === room.id ? room : null) });
const port = await host.start();

// ---- the page (Vite build + preview)
const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, 'board-net');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'net-board-e2e'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const base = server.resolvedUrls.local[0];

interface Loc {
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  waitFor(o?: unknown): Promise<void>;
  click(o?: unknown): Promise<void>;
}
interface Page {
  mouse: { move(x: number, y: number, o?: unknown): Promise<void>; down(): Promise<void>; up(): Promise<void> };
  keyboard: { down(k: string): Promise<void>; up(k: string): Promise<void> };
  evaluate<T>(f: string | ((a: any) => T), a?: unknown): Promise<T>;
  waitForFunction(f: string | ((a: any) => unknown), a?: unknown, o?: unknown): Promise<unknown>;
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
}
const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newContext(o?: unknown): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> };
};
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const roomHash = (): string => String(stateHashes(room.state).state);
const pages: { [seat: number]: Page } = {};
try {
  for (const seat of [1, 2]) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 820 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(`page ${seat} error: ${String(e)}`));
    page.on('console', (m) => {
      if (m.type?.() === 'error') failures.push(`page ${seat} console error: ${m.text()}`);
    });
    await page.goto(`${base}?ws=${encodeURIComponent(`ws://127.0.0.1:${port}/net/v1`)}&room=cf_g01&seat=${seat}&token=${TOKENS[String(seat) as '1' | '2']}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    pages[seat] = page;
  }
  const synced = async (what: string): Promise<void> => {
    const want = { seq: String(room.currentSeq), hash: roomHash() };
    for (const seat of [1, 2]) {
      await pages[seat].waitForFunction((w: { seq: string; hash: string }) => document.getElementById('net')?.dataset.seq === w.seq && document.getElementById('board')?.dataset.hash === w.hash, want, { timeout: 15000 }).catch(() => undefined);
      const seq = await pages[seat].locator('#net').getAttribute('data-seq');
      const hash = await pages[seat].locator('#board').getAttribute('data-hash');
      check(seq === want.seq && hash === want.hash, `${what}: page ${seat} at result #${seq} hash ${hash} = room #${want.seq} ${want.hash}`);
    }
  };
  await synced('connected');
  await Promise.all([1, 2].map((s) => pages[s].screenshot({ path: join(out, `p${s}-1-connected.png`), fullPage: true })));

  /** Screen point of a model of `unit` (+ delta), through page `seat`'s SVG CTM. */
  const screenOf = (seat: number, unit: string, dx = 0, dy = 0): Promise<{ x: number; y: number }> =>
    pages[seat].evaluate(([u, ddx, ddy]: [string, number, number]) => {
      const svg = document.querySelector('#board svg') as SVGSVGElement;
      const m = (window as any).__net.session.state.units[u].models.find((q: any) => q.alive !== false);
      const p = new DOMPoint(m.position.x + ddx, m.position.y + ddy).matrixTransform(svg.getScreenCTM()!);
      return { x: p.x, y: p.y };
    }, [unit, dx, dy]);
  const legalDelta = (seat: number, unit: string): Promise<[number, number] | null> =>
    pages[seat].evaluate((u: string) => {
      const { session, unitMoveActions } = (window as any).__net;
      for (const r of [80, 120, 160, 60])
        for (let a = 0; a < 16; a++) {
          const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
          const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
          if (session.trial(unitMoveActions(session.state, u, dx, dy, true)).valid) return [dx, dy];
        }
      return null;
    }, unit);
  const drag = async (seat: number, unit: string, dx: number, dy: number, during?: () => Promise<void>): Promise<void> => {
    const page = pages[seat];
    const a = await screenOf(seat, unit);
    const b = await screenOf(seat, unit, dx, dy);
    await page.mouse.move(a.x, a.y);
    // Movement: a plain drag carries ONE model (Godot's MovementController); Shift-drag moves the whole unit
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
    if (during) await during();
    await page.mouse.up();
    // a drop only stages the models (MovementController, board cef675451): the player ends the move with
    // "End This Unit's Move" (#end-unit-move: CONFIRM_UNIT_MOVE), as on the board's player path
    const end = page.locator('#unit-move #end-unit-move:not([disabled])');
    await end.waitFor({ timeout: 10000 });
    await end.click();
  };
  const unitX = (seat: number, unit: string): Promise<number> => pages[seat].evaluate((u: string) => (window as any).__net.session.state.units[u].models[0].position.x, unit);

  // ---- 2. P1 drags a legal move on page 1; page 2 shows it
  const P1_UNITS = Object.keys(room.state.units).filter((u) => Number(room.state.units[u].owner) === 1 && room.state.units[u].models?.some((m: any) => m.alive !== false && m.position));
  let moved = '';
  let delta: [number, number] | null = null;
  for (const u of P1_UNITS) {
    delta = await legalDelta(1, u);
    if (delta) {
      moved = u;
      break;
    }
  }
  check(delta !== null, `a legal move for a P1 unit (${moved} by ${JSON.stringify(delta)})`);
  const seq0 = room.currentSeq;
  const x0 = await unitX(2, moved);
  await drag(1, moved, delta![0], delta![1], async () => {
    check((await pages[1].locator('#board svg g.ghost').getAttribute('data-valid')) === 'true', 'page 1: green ghost while dragging (local engine trial)');
    await pages[1].screenshot({ path: join(out, 'p1-2-dragging.png'), fullPage: true });
  });
  for (let t = 0; t < 150 && !(room.currentSeq > seq0 && room.lastResult().action.type === 'CONFIRM_UNIT_MOVE'); t++) await new Promise((r) => setTimeout(r, 100));
  await pages[2].waitForFunction((s: string) => Number(document.getElementById('net')?.dataset.seq) >= Number(s), String(room.currentSeq), { timeout: 15000 }).catch(() => undefined);
  check(room.currentSeq >= seq0 + 3, `the room applied the move (results #${seq0 + 1}..#${room.currentSeq})`);
  check(room.lastResult().action.type === 'CONFIRM_UNIT_MOVE' && room.lastResult().by === 1, 'last result: P1\'s CONFIRM_UNIT_MOVE');
  await synced('after P1\'s move');
  const x1 = await unitX(2, moved);
  check(Math.abs(x1 - (x0 + delta![0])) < 0.05, `page 2 shows ${moved} moved by ${delta![0]} px in x (${x0} -> ${x1})`);
  await Promise.all([1, 2].map((s) => pages[s].screenshot({ path: join(out, `p${s}-3-after-move.png`), fullPage: true })));

  // ---- 3. page 2 tries to move a P1 unit (P2 is not the active player): the room refuses
  const other = P1_UNITS.find((u) => u !== moved)!;
  const d2 = await legalDelta(2, other);
  const before = room.currentSeq;
  if (d2) {
    await pages[2].evaluate(([u, dx, dy]: [string, number, number]) => (window as any).__net.ui.moveUnit(u, dx, dy), [other, d2[0], d2[1]]);
    await pages[2].waitForFunction(() => Number(document.getElementById('net')?.dataset.rejections) > 0, undefined, { timeout: 10000 }).catch(() => undefined);
    const why = (await pages[2].locator('#net').textContent()) ?? '';
    check(room.currentSeq === before && /Not your turn|Player ID mismatch/.test(why), `page 2 moving P1's ${other}: refused by the room (${why.split('last refusal: ')[1] ?? why})`);
    check((await pages[2].locator('#move-result').getAttribute('data-valid')) === 'false', 'page 2 shows the refusal as the move result (red)');
    await pages[2].screenshot({ path: join(out, 'p2-4-refused.png'), fullPage: true });
  }

  // ---- 4. page 2 drops mid-turn, P1 moves again, page 2 reconnects and catches up
  await pages[2].evaluate(() => (window as any).__net.link.close());
  await pages[1].waitForFunction(() => document.getElementById('net')?.dataset.opponent === 'false', undefined, { timeout: 10000 }).catch(() => undefined);
  check((await pages[1].locator('#net').getAttribute('data-opponent')) === 'false', 'page 1 shows P2 disconnected');
  const seenByP2 = Number(await pages[2].locator('#net').getAttribute('data-seq'));
  const third = P1_UNITS.find((u) => u !== moved && u !== other && u !== undefined) ?? other;
  const d3 = await legalDelta(1, third);
  check(d3 !== null, `a second legal P1 move (${third})`);
  await drag(1, third, d3![0], d3![1]);
  await pages[1].waitForFunction((w: string) => document.getElementById('net')?.dataset.seq === w, String(seenByP2 + 3), { timeout: 15000 }).catch(() => undefined);
  check(room.currentSeq > seenByP2, `P1 moved while P2 was away (room #${room.currentSeq}, P2 still at #${seenByP2})`);
  await Promise.all([1, 2].map((s) => pages[s].screenshot({ path: join(out, `p${s}-5-p2-offline.png`), fullPage: true })));
  await pages[2].evaluate(() => (window as any).__net.link.reconnect());
  await synced('after page 2 reconnects');
  const caughtUp = await pages[2].evaluate(() => { const r = (window as any).__net.link.received; return r[r.length - 1]?.t ?? ''; });
  check(caughtUp === 'catch_up', `page 2 got a catch_up (${caughtUp})`);
  // the board stores each squad's token colour in its replica (GameState.unit_visuals, board 40a59d6ac: Main.gd:9788's
  // first-draw auto-assign, outside the hash, saved with the game); the room never draws, so it has none. The rest of
  // the replica must equal the room's, and the two pages must have drawn the same colours.
  const replica = await pages[2].evaluate(() => JSON.stringify((window as any).__net.link.client.state));
  const { unit_visuals: vis2, ...game2 } = JSON.parse(replica);
  const { unit_visuals: visRoom, ...gameRoom } = room.state as any;
  check(JSON.stringify(game2) === JSON.stringify(gameRoom), `page 2's whole state equals the room's (unit_visuals aside: room ${visRoom === undefined ? 'none' : 'has them'})`);
  const vis1 = await pages[1].evaluate(() => JSON.stringify((window as any).__net.link.client.state.unit_visuals ?? null));
  check(vis2 !== undefined && JSON.stringify(vis2) === vis1, `both pages drew the same squad colours (${Object.keys(vis2 ?? {}).length} units)`);
  const desyncs = await Promise.all([1, 2].map((s) => pages[s].evaluate(() => (window as any).__net.link.client.desyncs.length)));
  check(desyncs.every((d) => d === 0), `no desyncs (${desyncs.join(', ')})`);
  await Promise.all([1, 2].map((s) => pages[s].screenshot({ path: join(out, `p${s}-6-reconnected.png`), fullPage: true })));
} finally {
  await browser.close();
  await server.close();
  await host.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
