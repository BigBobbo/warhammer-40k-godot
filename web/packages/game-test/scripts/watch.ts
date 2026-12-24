// Watch mode (Godot's AI-vs-AI watch mode) in web/apps/game, on desktop and a phone: New game -> Mode
// "Watch AI vs AI" -> both seats are AI Web Workers (ai-worker.ts) on the local room; the topbar has Pause /
// Step / Speed. The player only watches: the board's session is a spectator (it sends nothing).
//
//   1. both AIs play: the room's log has actions by P1 and P2 (roll-offs, deployment, ...);
//   2. Pause: no new action for 3 s, the status reads "Paused", Step is enabled;
//   3. Step: exactly one more action (by the seat the game waits on), then paused again;
//   4. a board action from the watcher is refused (spectator), the room unchanged;
//   5. Speed Slow + Resume: the AIs play on.
//
// Screenshots + report: web/test-results/game-test-watch/<viewport>/ (git-ignored).
//
//   node packages/game-test/scripts/watch.ts [--viewport desktop|phone|both] [--out DIR]

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-watch')));
const VIEWPORTS = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  selectOption(selector: string, v: string): Promise<unknown>;
  waitForSelector(selector: string, o?: { timeout?: number; state?: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
};
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> }; devices: { [name: string]: Record<string, unknown> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const server = await startAppServer();
const CONTEXTS: { [name: string]: Record<string, unknown> } = { desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, phone: { ...pw.devices['Pixel 7'] } };

const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

/** The local room as the page sees it: seq, the actions per seat, the phase, the seat it waits on. */
const room = (page: Page): Promise<{ seq: number; by: { [p: string]: number }; phase: number; round: number; waitingOn: number; ended: boolean; last: string }> =>
  page.evaluate(() => {
    const p = (globalThis as unknown as { __game: Dict }).__game.play;
    const r = p?.local?.room;
    const log = (r?.log ?? []) as Dict[];
    const by: { [p: string]: number } = {};
    for (const e of log) by[String(e.by)] = (by[String(e.by)] ?? 0) + 1;
    const m = r?.state?.meta ?? {};
    const last = log.at(-1);
    return { seq: Number(r?.currentSeq ?? -1), by, phase: Number(m.phase ?? -1), round: Number(m.battle_round ?? 0), waitingOn: Number(p?.local?.waitingOn?.() ?? 0), ended: m.game_ended === true, last: last ? `P${last.by} ${String(last.action?.type ?? '')}` : '' };
  });
const status = (page: Page): Promise<{ status: string; text: string; seats: string; pause: string; stepDisabled: boolean }> =>
  page.evaluate(() => {
    const el = document.querySelector('#ai-status') as HTMLElement | null;
    const ais = ((globalThis as unknown as { __game: Dict }).__game.play?.ais ?? new Map()) as Map<number, Dict>;
    const seats = [...ais.entries()].map(([p, a]) => `P${p} ${a.status?.status} steps ${a.status?.steps} last ${a.status?.lastActions}`).join(', ');
    return { status: el?.dataset.status ?? '', text: el?.textContent ?? '', seats, pause: document.querySelector('#btn-watch-pause')?.textContent ?? '', stepDisabled: (document.querySelector('#btn-watch-step') as HTMLButtonElement | null)?.disabled ?? true };
  });

const results: Dict[] = [];
try {
  for (const vp of VIEWPORTS) {
    const out = join(OUT, vp);
    mkdirSync(out, { recursive: true });
    const r: Dict = { viewport: vp, status: 'fail', steps: [], screenshots: [] };
    const ctx = await browser.newContext(CONTEXTS[vp]);
    const bad: string[] = [];
    try {
      const page = await ctx.newPage();
      const d = new GameDriver(page);
      const step = (s: string): void => {
        r.steps.push(s);
        log(`[${vp}] ${s}`);
      };
      const shot = async (label: string): Promise<void> => {
        r.screenshots.push(await d.screenshot(join(out, `${String(r.screenshots.length + 1).padStart(2, '0')}_${label}.png`)));
      };
      const until = async (what: string, f: () => Promise<boolean>, ms: number): Promise<boolean> => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          if (await f()) return true;
          await page.waitForTimeout(250);
        }
        bad.push(`timed out: ${what}`);
        return false;
      };
      await page.goto(server.url);
      await page.click('#btn-new');
      await page.waitForSelector('#btn-start', { timeout: 60_000 });
      const modes = await page.evaluate(() => [...document.querySelectorAll('#mode option')].map((o) => `${(o as HTMLOptionElement).value}=${o.textContent}`));
      step(`modes: ${modes.join(' | ')}`);
      if (!modes.some((m) => m.startsWith('watch='))) throw new Error('no watch mode in the New game form');
      await page.selectOption('#mode', 'watch');
      await page.click('#btn-start');
      await page.waitForSelector('#game #board-host svg', { timeout: 120_000 });
      await d.ready();
      const marker = await d.mark('watch mode');
      step(`game: ${await page.evaluate(() => document.querySelector('#presence')?.textContent ?? '')}; surrender button ${await page.evaluate(() => document.querySelector('#btn-surrender') !== null)}`);
      // 1. both AIs play (Fast)
      await page.selectOption('#watch-speed', '0');
      await until('actions by both P1 and P2', async () => {
        const v = await room(page);
        return (v.by['1'] ?? 0) > 0 && (v.by['2'] ?? 0) > 0 && v.seq >= 8;
      }, 240_000);
      const v1 = await room(page);
      step(`both AIs play: seq ${v1.seq}, actions ${JSON.stringify(v1.by)}, phase ${v1.phase}, last ${v1.last}; status "${(await status(page)).text}"`);
      await shot('playing');
      // 2. Pause
      await page.click('#btn-watch-pause');
      await until('paused', async () => (await status(page)).status === 'paused', 30_000);
      await page.waitForTimeout(1500); // an action in flight lands
      const p0 = await room(page);
      await page.waitForTimeout(3000);
      const p1 = await room(page);
      const sp = await status(page);
      step(`paused: seq ${p0.seq} -> ${p1.seq} over 3 s; status "${sp.text}" (${sp.seats}), button "${sp.pause}", Step ${sp.stepDisabled ? 'disabled' : 'enabled'}`);
      if (p1.seq !== p0.seq) bad.push(`paused but the room moved ${p0.seq} -> ${p1.seq}`);
      if (sp.pause !== 'Resume' || sp.stepDisabled) bad.push(`paused controls: "${sp.pause}", Step disabled ${sp.stepDisabled}`);
      await shot('paused');
      // 3. Step: one action, then paused again
      const waited = p1.waitingOn;
      await page.click('#btn-watch-step');
      await until('Step took an action', async () => (await room(page)).seq > p1.seq, 60_000);
      await page.waitForTimeout(3000);
      const s1 = await room(page);
      step(`step (game waited on P${waited}): seq ${p1.seq} -> ${s1.seq}, last ${s1.last}; status "${(await status(page)).text}" (${(await status(page)).seats})`);
      if (s1.seq !== p1.seq + 1) bad.push(`Step: seq ${p1.seq} -> ${s1.seq} (want +1)`);
      await shot('stepped');
      // 4. the watcher cannot play (spectator session)
      const refused = await page.evaluate(() => {
        const s = (globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session;
        const st = s?.state?.meta ?? {};
        const out = s?.dispatch?.({ type: 'END_' + 'PHASE_PROBE', player: Number(st.active_player ?? 1) });
        return { spectator: s?.spectator === true, out };
      });
      await page.waitForTimeout(500);
      const s2 = await room(page);
      step(`watcher dispatch: spectator ${refused.spectator}, ${JSON.stringify(refused.out)}; seq ${s1.seq} -> ${s2.seq}`);
      if (!refused.spectator || refused.out?.success !== false || s2.seq !== s1.seq) bad.push('the watcher\'s session is not a spectator');
      // 5. Slow + Resume
      await page.selectOption('#watch-speed', '1200');
      await page.click('#btn-watch-pause');
      await until('resumed and playing', async () => (await room(page)).seq >= s2.seq + 2, 120_000);
      const s3 = await room(page);
      step(`resumed (Slow): seq ${s2.seq} -> ${s3.seq}, last ${s3.last}; status "${(await status(page)).text}"`);
      await shot('resumed_slow');
      const v = await d.verify({ sinceMarker: marker });
      r.verify = v.verdict;
      if (v.verdict !== 'PASS') bad.push(`verify: ${v.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | ')}`);
    } catch (e) {
      bad.push(e instanceof Error ? e.message : String(e));
    } finally {
      await ctx.close();
    }
    r.problems = bad;
    r.status = bad.length === 0 ? 'pass' : 'fail';
    writeFileSync(join(out, 'report.json'), JSON.stringify(r, null, 2));
    results.push(r);
    log(`[${vp}] ${r.status.toUpperCase()}${bad.length ? ` — ${bad.join('; ')}` : ''}`);
  }
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.status !== 'pass');
log(`\n${results.length - failed.length}/${results.length} passed; output ${OUT}`);
if (failed.length > 0) process.exitCode = 1;
