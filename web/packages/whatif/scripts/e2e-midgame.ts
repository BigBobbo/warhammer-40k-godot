// What-if on a MID-GAME Orks vs Custodes state, played by the AI in the browser
// (plan §4 Phase 4, horizon-independent): the demo's ?scenario=40k&ai page, a Godot
// replay bundle loaded through "Load…" (the start card's file input) and a start
// picked on its timeline (default: g20 Orks vs Custodes, "R2 · P1 · MOVEMENT"),
// three options built in the UI (the AI baseline, "end movement now", a board move),
// N play-outs per option with a fixed seed base and the horizon as a parameter.
// The run is made TWICE with the same seed: the comparison tables must be identical
// (reproducible by seed). Screenshot of the comparison: whatif-midgame-compare<tag>.png.
//
//   node scripts/e2e-midgame.ts [--n 20] [--workers 4] [--horizon full|1|2|3|4|5]
//        [--seed 4020] [--bundle <path.json.gz>] [--point "R2 · P1 · MOVEMENT"] [--out DIR]
//
// The horizon defaults to the page's own default (the UI's choice is not changed here);
// pass --horizon to pick one. Output: web/test-results/whatif/ unless --out.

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
const N = Number(arg('n', '20'));
const WORKERS = Number(arg('workers', '4'));
const SEED = String(Math.trunc(Number(arg('seed', '4020'))));
const BUNDLE = resolve(arg('bundle', join(web, 'packages/engine/test/fixtures/replay/g20_ovc_purge_the_foe_vs_reconnaissance_3_4020.json.gz')));
const POINT = arg('point', 'R2 · P1 · MOVEMENT');
// '' = keep the page's default horizon; 'full' = the full game; else the battle round to stop after.
const HARG = arg('horizon', '');
const HORIZON: string | null = HARG === '' ? null : HARG === 'full' ? '' : String(Number(HARG));
const TAG = HORIZON === null ? '' : HORIZON === '' ? '-full' : `-r${HORIZON}`;
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const { demoDataPlugin } = await import('./demo-data-plugin.ts');
const root = resolve(here, '../demo');
const config = { root, logLevel: 'warn', configFile: false, plugins: [demoDataPlugin], build: { outDir: join(web, '.build', 'whatif-demo-midgame'), emptyOutDir: true, target: 'es2022', minify: false }, worker: { format: 'es' } };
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
  press(k: string): Promise<void>;
  selectOption(v: unknown): Promise<unknown>;
  setInputFiles(f: string): Promise<void>;
  inputValue(): Promise<string>;
  screenshot(o: unknown): Promise<unknown>;
}
interface Page {
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
  waitForFunction(f: string, a?: unknown, o?: unknown): Promise<unknown>;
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

/** Click a unit on the mini board, then a point 4" further toward the enemy; first unit that takes the move. */
async function boardMove(pg: Page): Promise<string> {
  const n = await pg.locator('#whatif-board g.wi-unit.pick').count();
  for (let i = 0; i < n; i++) {
    // A unit drawn under the board (e.g. not on the table) cannot take a click: try the next one.
    try {
      await pg.locator('#whatif-board g.wi-unit.pick').nth(i).click({ timeout: 3000 });
    } catch {
      continue;
    }
    const pt = await pg.evaluate<{ x: number; y: number } | null>(`(() => {
      const svg = document.querySelector('#whatif-board'); const g = svg && svg.querySelector('g.wi-unit.sel'); if (!g) return null;
      const cs = [...g.querySelectorAll('circle')]; const cx = cs.reduce((a, c) => a + Number(c.getAttribute('cx')), 0) / cs.length; const cy = cs.reduce((a, c) => a + Number(c.getAttribute('cy')), 0) / cs.length;
      const p = new DOMPoint(cx, cy + (cy < 1200 ? 160 : -160)).matrixTransform(svg.getScreenCTM()); return { x: p.x, y: p.y };
    })()`);
    if (!pt) continue;
    await pg.mouse.click(pt.x, pt.y);
    // No note: the click landed on something other than open board (terrain, another unit).
    const note = (await pg.locator('#whatif-board-note').count()) ? ((await pg.locator('#whatif-board-note').textContent()) ?? '') : '';
    if (/moves \d/.test(note)) return note;
    if (await pg.locator('[data-wi="board-clear"]').count()) await pg.locator('[data-wi="board-clear"]').click();
  }
  return '';
}

type Row = { id: string; valid: string; win: string; margin: string };
const tableRows = (pg: Page): Promise<Row[]> =>
  pg.evaluate<Row[]>(`[...document.querySelectorAll('#whatif-stats tbody tr')].map((r) => ({ id: r.dataset.option, valid: r.dataset.valid, win: r.dataset.win, margin: r.dataset.margin }))`);
const tableText = (pg: Page): Promise<string[]> =>
  pg.evaluate<string[]>(`[...document.querySelectorAll('#whatif-stats tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim()).join(' | '))`);

async function run(pg: Page): Promise<{ ms: number; rows: Row[]; text: string[]; stops: string[] }> {
  await pg.locator('#whatif-run').click();
  await pg.waitForSelector('#whatif-progress', { timeout: 20000 });
  await pg.waitForSelector('#whatif-time', { timeout: 60 * 60 * 1000 });
  const ms = Number(await pg.locator('#whatif-time').getAttribute('data-ms'));
  const stops = await pg.evaluate<string[]>(`[...document.querySelectorAll('#whatif-errors li')].map((li) => li.textContent)`);
  return { ms, rows: await tableRows(pg), text: await tableText(pg), stops };
}

let summary: { [k: string]: unknown } = {};
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1100 }, deviceScaleFactor: 2 })).newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  await page.goto(`${url}?scenario=40k&ai&fresh&workers=${WORKERS}`);
  await page.waitForSelector('#whatif-options', { timeout: 60000 });
  const defaultHorizon = await page.locator('#whatif-horizon').inputValue();

  // The start: the recording, then a round-2 point on its timeline.
  await page.locator('#whatif-file').setInputFiles(BUNDLE);
  await page.waitForFunction("document.querySelector('#whatif-message')?.textContent.includes('replay bundle')", undefined, { timeout: 60000 });
  await page.waitForSelector('#whatif-turn');
  await page.locator('#whatif-turn').selectOption({ label: `${POINT} (action ${await page.evaluate<string>(`[...document.querySelectorAll('#whatif-turn option')].find((o) => o.textContent.startsWith(${JSON.stringify(POINT)}))?.value ?? ''`)})` });
  const where = ((await page.locator('#whatif-where').textContent()) ?? '').trim();
  check(where.includes(POINT), `start: ${BUNDLE.split('/').pop()} at "${POINT}" (where: ${where})`);
  const factions = await page.evaluate<string>(`document.querySelector('#whatif-where')?.closest('.card')?.textContent ?? ''`);

  // Options: the AI baseline is there by default; add "end movement now" and a board move.
  await page.locator('#whatif-add').click();
  await page.locator('#whatif-legal .chip:text-matches("END_MOVEMENT|End Movement", "i")').first().click();
  await page.locator('#whatif-label').fill('End movement now (nobody moves)');
  await page.locator('#whatif-save-option').click();
  await page.locator('#whatif-add').click();
  const note = await boardMove(page);
  check(note !== '', `board move for the third option ("${note}")`);
  await page.locator('#whatif-label').fill('Push one unit 4" toward the enemy');
  await page.locator('#whatif-save-option').click();
  const labels = await page.evaluate<string[]>(`[...document.querySelectorAll('#whatif-options .wi-opt')].map((o) => o.textContent.trim().slice(0, 60))`);
  check(labels.length === 3 && labels[0].includes('Let the AI play'), `3 options: ${JSON.stringify(labels)}`);

  // Run parameters: N, the seed base, the horizon (only when asked; else the page's default).
  await page.locator('#whatif-n').fill(String(N));
  await page.locator('#whatif-n').press('Tab');
  await page.locator('#whatif-seed').fill(SEED);
  await page.locator('#whatif-seed').press('Tab');
  if (HORIZON !== null) {
    // The page offers the rounds from the start's round on (an R2 start: Round 2 … full game).
    const offered = await page.evaluate<Array<{ v: string; t: string }>>(`[...document.querySelectorAll('#whatif-horizon option')].map((o) => ({ v: o.value, t: o.textContent }))`);
    if (!offered.some((o) => o.v === HORIZON)) {
      check(false, `--horizon ${HARG} is not offered from ${POINT}; the choices are ${JSON.stringify(offered.map((o) => (o.v === '' ? 'full' : o.v)))}`);
      throw new Error('horizon not offered');
    }
    await page.locator('#whatif-horizon').selectOption(HORIZON);
  }
  const horizonUsed = await page.locator('#whatif-horizon').inputValue();
  const horizonLabel = await page.evaluate<string>(`document.querySelector('#whatif-horizon').selectedOptions[0].textContent`);

  const a = await run(page);
  check(a.rows.length === 3 && a.rows.every((r) => Number(r.valid) > 0), `run 1: 3 options x ${N} AI play-outs from ${POINT}, horizon "${horizonLabel}", seed ${SEED}: ${(a.ms / 1000).toFixed(1)} s (${a.rows.map((r) => `${r.id} ${r.valid} valid`).join(', ')})`);
  process.stdout.write(`table 1:\n  ${a.text.join('\n  ')}\nstops: ${JSON.stringify(a.stops)}\n`);
  // "You lose" / "They lose" are points destroyed: never negative (a Custodes UNLEASH THE LIONS split used to add points).
  const losses = await page.evaluate<string[]>(`[...document.querySelectorAll('#whatif-stats tbody tr')].flatMap((r) => [...r.querySelectorAll('td')].slice(3, 5).map((td) => td.firstChild?.textContent?.trim() ?? ''))`);
  check(losses.length === 6 && losses.every((t) => /^\d[\d,]*$/.test(t)), `points lost per side are not negative: ${JSON.stringify(losses)}`);
  await page.screenshot({ path: join(out, `whatif-midgame-compare${TAG}.png`), fullPage: true });
  await page.locator('#whatif-results').screenshot({ path: join(out, `whatif-midgame-table${TAG}.png`) });

  // The headline follows the rows' paired verdicts: better > trade-off (mixed) > worse > within the dice.
  const kinds = await page.evaluate<{ rows: string[]; verdict: string; text: string }>(`({ rows: [...document.querySelectorAll('#whatif-stats tbody td.wi-pv')].map((td) => td.dataset.paired), verdict: document.querySelector('#whatif-verdict')?.dataset.kind ?? '', text: document.querySelector('#whatif-verdict')?.textContent ?? '' })`);
  const others = kinds.rows.slice(1);
  const want = others.includes('better') ? 'better' : others.includes('mixed') ? 'mixed' : others.length > 0 && others.includes('worse') ? 'baseline' : 'close';
  check(kinds.verdict === want, `headline "${kinds.text}" (${kinds.verdict}) agrees with the rows ${JSON.stringify(kinds.rows)}`);

  // The run as the page made it (options with their actions, run settings, the report with every
  // play-out) and the pool's timing split: scripts/midgame-node.ts replays it in Node.
  const sessionDump = await page.evaluate<unknown>(`(() => { const h = window.__whatif; const s = h.session; return { options: s.options, baseline: s.baseline, run: s.run, report: s.report, stats: h.lastRunStats }; })()`);
  writeFileSync(join(out, `whatif-midgame-session${TAG}.json`), JSON.stringify({ bundle: BUNDLE, point: POINT, seconds: a.ms / 1000, ...(sessionDump as object) }));

  // Same seed again: the same table (play-outs are seeded per option and index; common random numbers).
  const b = await run(page);
  check(JSON.stringify(b.rows) === JSON.stringify(a.rows) && JSON.stringify(b.text) === JSON.stringify(a.text), `run 2 with seed ${SEED}: identical table (${b.rows.length} rows)`);
  if (JSON.stringify(b.text) !== JSON.stringify(a.text)) process.stdout.write(`table 2:\n  ${b.text.join('\n  ')}\n`);

  summary = { bundle: BUNDLE.split('/').pop(), point: POINT, where, factions: factions.slice(0, 200), options: labels, n: N, workers: WORKERS, seed: Number(SEED), horizon: horizonUsed === '' ? 'full' : Number(horizonUsed), horizonLabel, pageDefaultHorizon: defaultHorizon === '' ? 'full' : Number(defaultHorizon), seconds: [a.ms / 1000, b.ms / 1000], rows: a.rows, table: a.text, stops: a.stops, reproducible: JSON.stringify(b.text) === JSON.stringify(a.text) };
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(out, `whatif-midgame-summary${TAG}.json`), JSON.stringify(summary, null, 2));
process.stdout.write(`screenshots + summary: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
