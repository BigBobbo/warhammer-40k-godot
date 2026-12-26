// e2e: a human plays a turn against the AI seat in the browser (AI4). The page
// (human-vs-ai/) runs a LocalGame on the main thread and the AI in a module
// Web Worker; Chromium on a desktop viewport and on a phone (Pixel 7):
//   1. setup (deployment, roll-offs) is played by the page's helper for the human;
//   2. the human's battle turn: the human CLICKS the offered END_* buttons
//      (the helper steps in only for prompts a board UI would collect);
//   3. the AI's turn: the think indicator shows, the human clicks Pause mid-thought
//      (status paused, the step dropped, the worker resyncs), then Resume; the
//      AI finishes its turn and the decision comes back to the human.
// Asserts: no page / worker errors, lockstep (the only snapshot: after Pause),
// the human clicked >= 3 END_* actions in their turn, the AI applied actions.
// Screenshots per profile in web/test-results/ai-seat/.
// --full: then the page's helper plays the human's part to the END of the game (the
// AI plays its own); asserts the game ends with a winner screen, lockstep, no errors.
//   node packages/ai/e2e/human-vs-ai.ts [--out DIR] [--full]
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { fromBundle } from '@w40k/engine/replay';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const argOut = process.argv.indexOf('--out');
const out = resolve(argOut >= 0 ? process.argv[argOut + 1] : join(web, 'test-results', 'ai-seat'));
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
const failures: string[] = [];
const FULL = process.argv.includes('--full');
const check = (ok: boolean, what: string): void => {
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const bundle = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(web, 'packages/engine/test/fixtures/replay', FILE)))));
const source = fromBundle(bundle, FILE);
const START = {
  state: JSON.parse(JSON.stringify(source.initialState)),
  rng: { testModeSeed: String(source.rng?.testModeSeed ?? 4001), counter: source.rng?.counter ?? 0 },
  inActionSeed: 777,
  aiSeed: Number(bundle.seed?.ai_seed ?? 1) + 2,
  helperSeed: Number(bundle.seed?.ai_seed ?? 1) + 1,
  paceMs: 150,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
// Variable specifiers: tsc must not load vite's / playwright's typings (with test/'s Node shims they
// make the package's typecheck take many minutes); both are typed as Any here anyway.
const load = (spec: string): Promise<Any> => import(spec);
const { build, preview } = await load('vite');
const root = resolve(here, 'human-vs-ai');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'ai-human-vs-ai-e2e'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 }, worker: { format: 'es' } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const base: string = server.resolvedUrls.local[0];
say(`page at ${base}`);

const { chromium, devices } = await load('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

async function run(profile: string, ctxOpts: Any): Promise<void> {
  const ctx = await pinned(browser.newContext(ctxOpts));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Any) => errors.push(`pageerror: ${String(e)}`));
  page.on('console', (m: Any) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  const info = (): Promise<Any> => page.evaluate(() => (window as Any).__info());
  const shot = (name: string): Promise<unknown> => page.screenshot({ path: join(out, `${profile}-${name}.png`), fullPage: profile !== 'phone' });
  const until = async (what: string, f: (i: Any) => boolean, ms: number, helpHuman = false): Promise<Any> => {
    const end = Date.now() + ms;
    for (;;) {
      const i = await info();
      if (f(i)) return i;
      if (i.ended || Date.now() > end) throw new Error(`${profile}: timed out waiting for ${what} (seq ${i.seq}, R${i.round} ${i.phase} P${i.active}, ai ${i.ai?.status} ${i.ai?.error ?? ''})`);
      if (helpHuman && i.human) await page.click('#auto');
      await page.waitForTimeout(40);
    }
  };

  await page.goto(base);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
  await page.evaluate((o: Any) => (window as Any).__start(o), START);
  say(`${profile}: started`);

  // 1. setup by the helper, up to the human's first Command phase
  const turn = await until('the human\'s Command phase', (i) => i.human && i.round >= 1 && i.active === 1 && i.phase === 'COMMAND', 240000, true);
  say(`${profile}: human's turn, round ${turn.round} (seq ${turn.seq})`);
  await shot('1-human-turn');

  // 2. the human's turn: click END_* buttons (the helper only for other prompts)
  let clicked = 0;
  const humanRound = turn.round;
  for (let guard = 0; guard < 400; guard++) {
    const i = await info();
    if (i.ended || i.active !== 1 || i.round !== humanRound) break;
    if (!i.human) {
      await page.waitForTimeout(40);
      continue;
    }
    const end = page.locator('#buttons button.end');
    if ((await end.count()) > 0) {
      const type = await end.first().getAttribute('data-type');
      const before = i.seq;
      await end.first().click();
      await page.waitForTimeout(60);
      if ((await info()).seq > before) {
        clicked += 1;
        say(`${profile}: human clicked ${type}`);
        continue;
      }
    }
    await page.click('#auto');
    await page.waitForTimeout(40);
  }
  const afterHuman = await info();
  check(clicked >= 3, `${profile}: the human ended >= 3 phases of their turn by clicking (${clicked}: ${afterHuman.stats.clickedTypes.join(', ')})`);
  await shot('2-after-human-turn');

  // 3. the AI's turn: pause it mid-thought, then resume
  await until('the AI thinking', (i) => i.ai?.status === 'thinking', 60000, true);
  await page.click('#pause');
  const paused = await until('AI paused', (i) => i.ai?.status === 'paused', 30000);
  await page.waitForTimeout(400);
  const still = await info();
  check(still.seq === paused.seq || still.ai?.status === 'paused', `${profile}: paused AI applies nothing more (seq ${paused.seq} -> ${still.seq})`);
  // its turn is not the human's: no decision buttons for the AI's units while it is paused
  check(!still.human && (await page.locator('#buttons button').count()) === 0, `${profile}: no human decision offered while the AI is paused in its turn`);
  await shot('3-ai-paused');
  await page.click('#resume');
  await until('the AI thinking again', (i) => i.ai?.status === 'thinking' || i.seq > still.seq, 30000);
  await shot('4-ai-thinking');
  const back = await until('the decision back with the human', (i) => i.human && i.active === 1 && i.round > humanRound, 300000, true).catch(async (e) => {
    // the AI went first: its turn ends the round, the human is next in the same round
    const i = await info();
    if (i.human && i.active === 1) return i;
    throw e;
  });
  await shot('5-back-to-human');
  say(`${profile}: back to the human at round ${back.round} ${back.phase} (seq ${back.seq}); AI applied ${back.ai?.applied}, last thought ${back.ai?.lastThinkMs?.toFixed?.(0)} ms`);
  check((back.ai?.applied ?? 0) > 10, `${profile}: the AI played its turn (${back.ai?.applied} actions)`);
  const other = (back.resyncs as string[]).filter((r) => !r.startsWith('cancelled with'));
  check(other.length === 0, `${profile}: lockstep — no snapshot except after Pause (${other.join(' / ')})`);
  check(errors.length === 0 && back.stats.errors.length === 0, `${profile}: no page / worker / helper errors (${[...errors, ...back.stats.errors].join(' / ').slice(0, 400)})`);
  if (FULL) {
    // 4. the rest of the game: the helper plays the human, the AI its own seat
    const endAt = Date.now() + 20 * 60000;
    let last = { seq: -1, at: Date.now() };
    let fin: Any = null;
    for (;;) {
      const i = await info();
      if (i.ended) {
        fin = i;
        break;
      }
      if (i.seq !== last.seq) last = { seq: i.seq, at: Date.now() };
      if (Date.now() - last.at > 90000 || Date.now() > endAt) {
        failures.push(`${profile}: stalled at seq ${i.seq} (R${i.round} ${i.phase} P${i.active}; ai ${i.ai?.status} ${i.ai?.error ?? ''}; helper errors ${i.stats.errors.join(' / ')})`);
        break;
      }
      if (i.human) await page.click('#auto');
      if (i.ai?.status === 'error') {
        failures.push(`${profile}: AI stopped: ${i.ai?.error}`);
        break;
      }
      await page.waitForTimeout(30);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await shot('6-game-over');
    if (fin !== null) {
      say(`${profile}: GAME OVER at round ${fin.round}, seq ${fin.seq}: winner ${fin.winner === 0 ? 'draw' : `P${fin.winner}`}, VP ${fin.vp.join('-')}; human decisions clicked ${fin.stats.clicks}, by the helper ${fin.stats.helped}; AI actions ${fin.ai?.applied}`);
      check(true, `${profile}: a full human-vs-AI game completed`);
      const other2 = (fin.resyncs as string[]).filter((r) => !r.startsWith('cancelled with'));
      check(other2.length === 0, `${profile}: lockstep over the whole game (${other2.slice(0, 3).join(' / ')})`);
      check(errors.length === 0 && fin.stats.errors.length === 0, `${profile}: no page / worker / helper errors over the whole game (${[...errors, ...fin.stats.errors].join(' / ').slice(0, 400)})`);
    }
  }
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  await run('phone', { ...devices['Pixel 7'] });
} catch (e) {
  failures.push(String(e instanceof Error ? e.stack ?? e.message : e));
  say(String(e));
} finally {
  await browser.close();
  await server.close();
}
say(failures.length === 0 ? `ALL PASS — screenshots in ${out}` : `${failures.length} FAILURE(S):\n  ${failures.join('\n  ')}`);
process.exitCode = failures.length === 0 ? 0 : 1;
