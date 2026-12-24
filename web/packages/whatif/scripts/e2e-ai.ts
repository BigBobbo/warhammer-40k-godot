// The what-if panel with the AI policy IN THE BROWSER (plan §4 Phase 4 exit):
// the demo's ?scenario=40k&ai page — a Combat Calc live table as the start,
// the option builder on the engine's legal actions and the mini board, and
// the play-outs played by AI4's AiDriver (both seats) in Chromium Web Workers
// (@w40k/sim/ai-game-browser: engine data + AI data fetched by URL).
//
//   node scripts/e2e-ai.ts [--n 50] [--workers 4] [--horizon default|full|1|2|3] [--source calc-live-orks-vs-custodes] [--out DIR]
//
// Builds 3 options (the AI baseline, "straight to movement", a board move),
// runs N play-outs per option, and prints: wall time, play-outs/s (and per
// worker), the furthest point reached and where the play-outs stopped. Takes
// whatif-ai-compare.png (desktop) and whatif-ai-phone.png (390 x 844).
// Output: web/test-results/whatif/ unless --out.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'whatif')));
const N = Number(arg('n', '50'));
const WORKERS = Number(arg('workers', '4'));
const SOURCE = arg('source', 'calc-live-orks-vs-custodes');
// --horizon: 'default' (the default) keeps the page's own default, which must be the end of the
// start's round ("Round N (fastest)", DEFAULT_HORIZON = 1 clamped to the start's round); 'full' = the
// full game; N = the battle round to stop after. HORIZON is the Horizon select's value to pick
// ('' = the full game), null = leave the default.
const HARG = arg('horizon', 'default');
const HORIZON: string | null = HARG === 'default' ? null : HARG === 'full' ? '' : String(Number(HARG));
// --nowarm: the page skips the pool warm-up (cold first shards inside the measured run).
const WARM = !process.argv.includes('--nowarm');
const TAG = `${HORIZON === null ? '' : HORIZON === '' ? '-full' : `-r${HORIZON}`}${WARM ? '' : '-nowarm'}`;
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const { demoDataPlugin } = await import('./demo-data-plugin.ts');
const root = resolve(here, '../demo');
const config = { root, logLevel: 'warn', configFile: false, plugins: [demoDataPlugin], build: { outDir: join(web, '.build', 'whatif-demo-ai'), emptyOutDir: true, target: 'es2022', minify: false }, worker: { format: 'es' } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  click(o?: unknown): Promise<void>;
  count(): Promise<number>;
  nth(i: number): Loc;
  first(): Loc;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  fill(v: string): Promise<void>;
  inputValue(): Promise<string>;
  press(k: string): Promise<void>;
  selectOption(v: string): Promise<unknown>;
}
interface Page {
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
  evaluate<T>(f: string): Promise<T>;
  mouse: { click(x: number, y: number): Promise<void> };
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

/** Select the i-th pickable unit: a click on its group, else (the group's centre is open board) on its first model. */
async function selectUnit(pg: Page, i: number): Promise<boolean> {
  for (const sel of [`#whatif-board g.wi-unit.pick >> nth=${i}`, `#whatif-board g.wi-unit.pick >> nth=${i} >> circle >> nth=0`]) {
    try {
      await pg.locator(sel).click({ timeout: 3000 });
      if (await pg.locator('#whatif-board g.wi-unit.sel').count()) return true;
    } catch {
      // the board background (or another token) takes the click: try the next way
    }
  }
  return false;
}

/**
 * A 4" board move for the third option: the first pickable unit and target the engine accepts. Targets,
 * in board pixels (40 per inch) from the unit's centre: 4" toward the board's middle, 4" away, 4" left, right.
 */
async function boardMove(pg: Page): Promise<string> {
  const n = await pg.locator('#whatif-board g.wi-unit.pick').count();
  const offsets = [[0, 1], [0, -1], [-1, 0], [1, 0]] as const;
  for (let i = 0; i < n; i++) {
    for (const [ox, oy] of offsets) {
      if (!(await selectUnit(pg, i))) {
        process.stdout.write(`board move: unit ${i} takes no click\n`);
        break;
      }
      const pt = await pg.evaluate<{ x: number; y: number } | null>(`(() => {
        const svg = document.querySelector('#whatif-board'); const g = svg && svg.querySelector('g.wi-unit.sel'); if (!g) return null;
        const cs = [...g.querySelectorAll('circle')]; const cx = cs.reduce((a, c) => a + Number(c.getAttribute('cx')), 0) / cs.length; const cy = cs.reduce((a, c) => a + Number(c.getAttribute('cy')), 0) / cs.length;
        const toMiddle = cy < 1200 ? 1 : -1;
        const p = new DOMPoint(cx + ${ox} * 160, cy + ${oy} * toMiddle * 160).matrixTransform(svg.getScreenCTM()); return { x: p.x, y: p.y };
      })()`);
      if (!pt) break;
      await pg.mouse.click(pt.x, pt.y);
      // No note: the click landed on something other than open board (terrain, another unit).
      const note = (await pg.locator('#whatif-board-note').count()) ? ((await pg.locator('#whatif-board-note').textContent()) ?? '') : '';
      if (/moves \d/.test(note)) return note;
      process.stdout.write(`board move: unit ${i} to (${pt.x.toFixed(0)}, ${pt.y.toFixed(0)}): "${note}"\n`);
      if (await pg.locator('[data-wi="board-clear"]').count()) await pg.locator('[data-wi="board-clear"]').click();
    }
  }
  return '';
}

const chipTexts = (pg: Page): Promise<string[]> => pg.evaluate<string[]>(`[...document.querySelectorAll('#whatif-legal .chip')].map((c) => c.textContent)`);

/**
 * The option builder's "end the root's phase": End Command on a Command-phase root (Orks vs Custodes).
 * A root paused at a stratagem window first declines it (Iron Hands vs Space Wolves opens at the
 * Command phase's phase-start window), then ends the phase.
 */
async function endPhase(pg: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const chips = await chipTexts(pg);
    process.stdout.write(`legal chips (${SOURCE}): ${JSON.stringify(chips.slice(0, 12).map((t) => (t ?? '').slice(0, 60)))}\n`);
    if (chips.some((t) => /^END_[A-Z_]+|^End /i.test(t ?? ''))) {
      await pg.locator('#whatif-legal .chip:text-matches("^(END_[A-Z_]+|End )", "i")').first().click();
      return;
    }
    if (!chips.some((t) => /^DECLINE_/.test(t ?? ''))) break;
    await pg.locator('#whatif-legal .chip:text-matches("^DECLINE_")').first().click();
  }
  throw new Error(`no phase-end action reachable from ${SOURCE}`);
}

async function setup(pg: Page): Promise<void> {
  await pg.goto(`${url}?scenario=40k&ai&fresh&workers=${WORKERS}${WARM ? '' : '&nowarm'}`);
  await pg.waitForSelector('#whatif-options', { timeout: 60000 });
  await pg.locator('#whatif-source').selectOption(SOURCE);
  await pg.locator('#whatif-add').click();
  await endPhase(pg);
  await pg.locator('#whatif-label').fill('Straight to movement');
  await pg.locator('#whatif-save-option').click();
  await pg.locator('#whatif-add').click();
  await endPhase(pg);
  process.stdout.write(`after the phase end (${SOURCE}): ${JSON.stringify((await chipTexts(pg)).slice(0, 12).map((t) => (t ?? '').slice(0, 60)))}, ${await pg.locator('#whatif-board g.wi-unit.pick').count()} pickable unit(s)\n`);
  const note = await boardMove(pg);
  check(note !== '', `board move for the third option ("${note}")`);
  await pg.locator('#whatif-label').fill('Push one unit 4" forward');
  await pg.locator('#whatif-save-option').click();
}

let summary: { [k: string]: unknown } = {};
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1100 }, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  await setup(page);
  check((await page.locator('#whatif-options .wi-opt').count()) === 3, '3 options (AI baseline, straight to movement, a board move)');
  check(((await page.locator('#whatif-options .wi-opt').first().textContent()) ?? '').includes('Let the AI play') && ((await page.locator('#whatif-options .wi-opt').first().textContent()) ?? '').includes('baseline'), '"Let the AI play" is the default baseline');
  const horizons = await page.evaluate<string[]>(`[...document.querySelectorAll('#whatif-horizon option')].map((o) => o.textContent)`);
  check(/^Round \d \(fastest\)$/.test(horizons[0] ?? '') && horizons.at(-1) === 'Full game (slowest)', `horizon choices ${JSON.stringify(horizons)}`);
  const defaultLabel = await page.evaluate<string>(`document.querySelector('#whatif-horizon').selectedOptions[0].textContent`);
  check(defaultLabel === horizons[0], `default horizon is the end of the start's round: "${defaultLabel}"`);
  if (HORIZON !== null) await page.locator('#whatif-horizon').selectOption(HORIZON);
  const horizonUsed = await page.locator('#whatif-horizon').inputValue();
  check(((await page.locator('#whatif-demo-note').textContent()) ?? '').includes("AI4"), 'the page runs the AI policy (AI4 driver) in the workers');
  await page.locator('#whatif-n').fill(String(N));
  await page.locator('#whatif-n').press('Tab');
  if (WARM) {
    // The pool warms itself while the page is idle (one discarded round-1 play-out per worker): wait
    // for it as a user reading the page would, so the measured run starts on warm workers.
    await page.waitForSelector('#app[data-warm-ms]', { timeout: 120000 });
    const warmMs = Number(await page.locator('#app').getAttribute('data-warm-ms'));
    check(warmMs > 0, `pool warmed before Run: ${WORKERS} workers, one play-out each, ${(warmMs / 1000).toFixed(1)} s (outside the measured run)`);
  } else check((await page.locator('#app[data-warm-ms]').count()) === 0, 'no warm-up (--nowarm)');
  await page.locator('#whatif-run').click();
  await page.waitForSelector('#whatif-progress', { timeout: 20000 });
  await page.waitForSelector('#whatif-time', { timeout: 30 * 60 * 1000 });
  const ms = Number(await page.locator('#whatif-time').getAttribute('data-ms'));
  const total = 3 * N;
  const rows = await page.evaluate<Array<{ id: string; valid: string; win: string; margin: string }>>(`[...document.querySelectorAll('#whatif-stats tbody tr')].map((r) => ({ id: r.dataset.option, valid: r.dataset.valid, win: r.dataset.win, margin: r.dataset.margin }))`);
  const stops = await page.evaluate<string[]>(`[...document.querySelectorAll('#whatif-errors li')].map((li) => li.textContent)`);
  const rate = total / (ms / 1000);
  const paired = await page.evaluate<Array<{ kind: string; text: string }>>(`[...document.querySelectorAll('#whatif-stats tbody td.wi-pv')].map((td) => ({ kind: td.dataset.paired, text: td.dataset.text }))`);
  check(paired.length === 3 && paired[0].kind === 'baseline' && paired.slice(1).every((p) => /^(better|worse|mixed|within the dice): [+-]\d+\.\d VP \([+-]\d+\.\d…[+-]\d+\.\d\)/.test(p.text)), `per-option paired verdict vs the baseline: ${JSON.stringify(paired)}`);
  const vpCells = await page.evaluate<string[]>(`[...document.querySelectorAll('#whatif-stats tbody tr td:nth-child(3)')].map((td) => td.textContent)`);
  // The table prints signs with the typographic minus (U+2212).
  check(vpCells.every((t) => /[+\u2212-]?\d+\.\d[+\u2212-]\d+\.\d…[+\u2212-]\d+\.\d/.test(t ?? '')), `per-option VP margin with its 95% CI: ${JSON.stringify(vpCells)}`);
  const rateLine = (await page.locator('#whatif-rate').textContent()) ?? '';
  check(/last run \d+\.\d play-outs\/s \((full game|to round \d)\) · this run ≈ \d+ s/.test(rateLine), `speed + estimate under the Run row: "${rateLine}"`);
  summary = { n: N, workers: WORKERS, horizon: horizonUsed === '' ? 'full' : Number(horizonUsed), defaultHorizon: defaultLabel, paired, source: SOURCE, seconds: ms / 1000, playouts: total, playoutsPerSecond: rate, perWorker: rate / WORKERS, rows, stops };
  check(rows.length === 3, `3 x ${N} AI play-outs (horizon ${horizonUsed === '' ? 'full game' : `round ${horizonUsed}`}) in ${(ms / 1000).toFixed(1)} s with ${WORKERS} workers: ${rate.toFixed(2)} play-outs/s (${(rate / WORKERS).toFixed(2)} per worker)`);
  process.stdout.write(`rows: ${JSON.stringify(rows)}\nstops: ${JSON.stringify(stops)}\n`);
  await page.screenshot({ path: join(out, `whatif-ai-compare${TAG}.png`), fullPage: true });
  // A longer horizon before the next Run: the estimate is scaled to it (rounds covered from the start's round).
  const longer = await page.evaluate<string>(`(() => { const o = [...document.querySelectorAll('#whatif-horizon option')]; const cur = document.querySelector('#whatif-horizon').value; return o[Math.min(o.length - 1, o.findIndex((x) => x.value === cur) + 2)].value; })()`);
  const lastS = Number(await page.locator('#whatif-estimate').getAttribute('data-s'));
  await page.locator('#whatif-horizon').selectOption(longer);
  const scaledS = Number(await page.locator('#whatif-estimate').getAttribute('data-s'));
  const estText = (await page.locator('#whatif-estimate').textContent()) ?? '';
  check((await page.locator('#whatif-estimate').getAttribute('data-scaled')) === '1' && scaledS > lastS && /\(estimated from the last run (to round \d|of the full game)\)/.test(estText), `estimate for horizon ${longer === '' ? 'full game' : `round ${longer}`} before Run: "${estText}" (${lastS} s at the run's horizon)`);
  await page.screenshot({ path: join(out, `whatif-ai-estimate${TAG}.png`), clip: await page.evaluate<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('.wi-run').getBoundingClientRect(); return { x: r.x - 8, y: r.y + window.scrollY - 8, width: r.width + 16, height: r.height + 16 }; })()`), fullPage: true });
  await page.locator('#whatif-horizon').selectOption(horizonUsed);

  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })).newPage();
  await phone.goto(`${url}?scenario=40k&ai&workers=${WORKERS}`);
  await phone.waitForSelector('#whatif-options', { timeout: 60000 });
  await phone.waitForSelector('#whatif-stats', { timeout: 60000 }).catch(() => undefined);
  await phone.screenshot({ path: join(out, `whatif-ai-phone${TAG}.png`), fullPage: true });
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(out, `whatif-ai-summary${TAG}.json`), JSON.stringify(summary, null, 2));
process.stdout.write(`screenshots + summary: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
