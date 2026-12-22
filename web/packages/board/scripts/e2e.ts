// Board demo e2e (plan Phase 5.1): build the demo with Vite, open it in
// headless Chromium at a few actions of cf_g01, check the SVG is drawn from
// the state (units, ovals, objectives, terrain, the slider moves the board),
// screenshot it.
//   npm run test:e2e -w @w40k/board [-- --out DIR]
// Output: web/test-results/board/ (git-ignored) unless --out.
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'board')));
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, '../demo');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'board-demo'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  count(): Promise<number>;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  click(): Promise<void>;
}
interface Mouse {
  move(x: number, y: number, o?: unknown): Promise<void>;
  down(): Promise<void>;
  up(): Promise<void>;
}
interface Page {
  mouse: Mouse;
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

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
  if (!ok) failures.push(what);
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });

  await page.goto(`${url}?action=30`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  check((await page.locator('#board').getAttribute('data-action')) === '30', '?action=30 selects action 30');
  check(((await page.locator('#label').textContent()) ?? '').includes('CONFIRM_FIRST_TURN'), 'label names the action');
  const units = await page.locator('#board svg g.unit').count();
  const ovals = await page.locator('#board svg ellipse').count();
  check(units > 10, `units drawn (${units})`);
  check(ovals > 0, `oval bases drawn as ellipses (${ovals})`);
  check((await page.locator('#board svg circle.objective').count()) > 0, 'objectives drawn');
  check((await page.locator('#board svg polygon.terrain-piece').count()) > 0, 'terrain drawn');
  check((await page.locator('#board svg polygon.zone').count()) === 2, 'two deployment zones');
  check((await page.locator('#offboard li').count()) > 0, 'reserves listed off the board');
  await page.screenshot({ path: join(out, 'board-cf_g01-action30.png'), fullPage: true });

  await page.goto(`${url}?action=720`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  const before = await page.locator('#board svg g.model').count();
  check(((await page.locator('#label').textContent()) ?? '').includes('END_FIGHT'), 'action 720 is END_FIGHT');
  check(before > 0, `models at action 720 (${before})`);
  await page.screenshot({ path: join(out, 'board-cf_g01-action720.png'), fullPage: true });

  await page.locator('#next').click();
  check((await page.locator('#board').getAttribute('data-action')) === '721', 'the ▶ button steps one action');

  // ---- Phase 5.2: live engine from cf_g01's first MOVEMENT action ----
  await page.goto(`${url}?live=movement`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  check(((await page.locator('#where').textContent()) ?? '').includes('MOVEMENT'), 'live engine: R1 P1 MOVEMENT');
  check(((await page.locator('#label').textContent()) ?? '').includes('#31'), 'live from before action #31 (first MOVEMENT action)');
  const entryHash = await page.locator('#board').getAttribute('data-hash');

  /** Screen point of a model centre (board px -> client px through the SVG CTM). */
  const screenOf = (unit: string, dx = 0, dy = 0): Promise<{ x: number; y: number }> =>
    page.evaluate(
      ([u, ddx, ddy]: [string, number, number]) => {
        const svg = document.querySelector('#board svg') as SVGSVGElement;
        const m = (window as any).__board.session.state.units[u].models.find((q: any) => q.alive !== false);
        const p = new DOMPoint(m.position.x + ddx, m.position.y + ddy).matrixTransform(svg.getScreenCTM()!);
        return { x: p.x, y: p.y };
      },
      [unit, dx, dy],
    );
  const drag = async (unit: string, dx: number, dy: number, during?: () => Promise<void>): Promise<void> => {
    const a = await screenOf(unit);
    const b = await screenOf(unit, dx, dy);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.waitForFunction(() => { const g = document.querySelector('#board svg g.ghost'); return !!g && g.getAttribute('data-valid') !== ''; }, undefined, { timeout: 10000 });
    if (during) await during();
    await page.mouse.up();
  };

  // select -> highlight + available actions (MOVEMENT has none in the engine yet unless the handler carries them)
  const LEGAL = 'U_PROSECUTORS_A';
  const p0 = await screenOf(LEGAL);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await page.mouse.up();
  check((await page.locator('#sel').getAttribute('data-unit')) === LEGAL, `click selects ${LEGAL}`);
  check((await page.locator('#board svg g.unit.selected').count()) === 1, 'selected unit highlighted');
  const avail = await page.locator('#actions').getAttribute('data-available');
  const avText = (await page.locator('#actions').textContent()) ?? '';
  check(avail === 'true' || avText.includes('not available'), `available actions shown (${avail === 'true' ? 'engine list' : '"not available" for MOVEMENT'})`);

  // a legal drag: search a delta the engine accepts (same trial the ghost uses)
  const delta = await page.evaluate((u: string) => {
    const { session, unitMoveActions } = (window as any).__board;
    for (const r of [80, 120, 160, 60])
      for (let a = 0; a < 16; a++) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 8));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 8));
        if (session.trial(unitMoveActions(session.state, u, dx, dy, true)).valid) return [dx, dy];
      }
    return null;
  }, LEGAL);
  check(delta !== null, `a legal move exists for ${LEGAL} (${JSON.stringify(delta)})`);
  if (delta) {
    await drag(LEGAL, delta[0], delta[1], async () => {
      check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'true', 'legal drag: green ghost (engine trial valid)');
      await page.screenshot({ path: join(out, 'board-live-legal-drag.png'), fullPage: true });
    });
    check((await page.locator('#move-result').getAttribute('data-dispatched')) === 'true', 'drop dispatched the move');
    const h1 = await page.locator('#board').getAttribute('data-hash');
    check(!!h1 && h1 !== entryHash, `state hash changed ${entryHash} -> ${h1}`);
    check(((await page.locator('#history li').count()) ?? 0) >= 3, 'history lists BEGIN / STAGE / CONFIRM with hashes');
    const moved = await page.evaluate(([u, dx]: [string, number]) => {
      const s = (window as any).__board.session;
      const e = s.entry.units[u].models[0].position.x;
      return Math.abs(s.state.units[u].models[0].position.x - (e + dx)) < 0.05;
    }, [LEGAL, delta[0]]);
    check(moved, 'models moved by the drag delta in the engine state');
    await page.screenshot({ path: join(out, 'board-live-legal-moved.png'), fullPage: true });
  }

  // an illegal drag: far beyond the movement cap
  const ILLEGAL = 'U_CUSTODIAN_GUARD_A';
  const hBefore = await page.locator('#board').getAttribute('data-hash');
  await drag(ILLEGAL, 60, 900, async () => {
    check((await page.locator('#board svg g.ghost').getAttribute('data-valid')) === 'false', 'illegal drag: red ghost while dragging');
  });
  check((await page.locator('#move-result').getAttribute('data-valid')) === 'false', 'illegal drop rejected');
  const reason = (await page.locator('#board svg g.ghost text.ghost-reason').textContent()) ?? '';
  check(reason.length > 5, `engine reason on the ghost: "${reason}"`);
  check(((await page.locator('#move-result').textContent()) ?? '').includes(reason), 'reason in the panel');
  check((await page.locator('#board').getAttribute('data-hash')) === hBefore, 'state unchanged by the illegal move');
  await page.screenshot({ path: join(out, 'board-live-illegal.png'), fullPage: true });

  // undo = rebuild from history
  await page.locator('#undo').click();
  check((await page.locator('#board').getAttribute('data-hash')) === entryHash, 'Undo rebuilds back to the entry hash');
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
