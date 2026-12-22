// window.__game in a real browser, driven the way Playwright MCP drives a page
// (browser_evaluate = page.evaluate): test/browser/debug-page.ts (the engine with
// its data tables, no Node APIs) is bundled with Vite's library build, loaded into
// Chromium, booted on a recorded Godot game's start, and played through the API.
// The browser's hashes must equal the same API's hashes in Node (same engine,
// same seed): the page exposes the game exactly as the engine computes it.
// Skipped when Playwright's Chromium is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../../src/core/index.ts';
import { createGameDebug } from '../../src/debug/index.ts';
import { engineContextFor, fromBundle } from '../../src/replay/index.ts';

type Obj = { [key: string]: any };

const BUNDLE = new URL('../fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const bundle: Obj = JSON.parse(gunzipSync(readFileSync(BUNDLE)).toString('utf8'));
const send = (a: Obj): Obj => Object.fromEntries(Object.entries(a).filter(([k]) => !['timestamp', '_log_text', '_replay_diffs'].includes(k)));
const ACTIONS = (bundle.actions as Obj[]).slice(0, 10).map((r) => send(r.action));

/** The repo's e2e convention (web/tools/e2e/harness.mjs launchOptions): PW_CHROMIUM, else the pre-installed binary. */
const PREINSTALLED = '/opt/pw-browsers/chromium';
const CHROMIUM = process.env.PW_CHROMIUM || (existsSync(PREINSTALLED) ? PREINSTALLED : undefined);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- optional dependency
let chromium: any = null;
try {
  ({ chromium } = await import('playwright'));
} catch {
  chromium = null;
}

test('window.__game in Chromium: phase, availableActions, validate, dispatch, hash, history — equal to Node', { skip: chromium === null && 'playwright not installed', timeout: 180000 }, async () => {
  const { build } = await import('vite');
  const outDir = mkdtempSync(join(tmpdir(), 'w40k-debug-page-'));
  await build({
    configFile: false, logLevel: 'warn',
    build: { write: true, outDir, emptyOutDir: true, minify: false, lib: { entry: new URL('./debug-page.ts', import.meta.url).pathname, formats: ['iife'], name: 'W40kDebugPage', fileName: () => 'page.js' } },
  });
  // Node: the same API over the same engine (engineContextFor = the Node data tables).
  const source = fromBundle(bundle, 'cf_g01');
  const nodeState = cloneValue(source.initialState) as Obj;
  const node = createGameDebug({ ctx: engineContextFor(source), state: nodeState });
  const nodeHashes = ACTIONS.map((a) => node.dispatch(a)).map((r) => [r.success, r.hash]);

  const browser = await chromium.launch(CHROMIUM !== undefined ? { executablePath: CHROMIUM } : {});
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await page.setContent('<!doctype html><title>w40k debug</title>');
    await page.addScriptTag({ path: join(outDir, 'page.js') });
    await page.evaluate(([s, seed]: [Obj, number]) => (globalThis as Obj).__bootGame(s, seed), [source.initialState, Number(bundle.seed.bench_seed)]);
    // What an agent does over Playwright MCP, one browser_evaluate per call:
    const g = (expr: string): Promise<any> => page.evaluate(expr);
    assert.equal(await g('typeof window.__game'), 'object');
    assert.equal(await g('window.__game.version'), 1);
    assert.equal(await g('window.__game.hash()'), Number(bundle.initial_state_hash), 'the start hash = Godot\'s initial_state_hash');
    assert.deepEqual(await g('window.__game.phase()'), { phase: 1, name: 'DEPLOYMENT', battle_round: Number(bundle.initial_snapshot.meta.battle_round ?? 1), active_player: Number(bundle.initial_snapshot.meta.active_player), game_over: false });
    const avail = await g('window.__game.availableActions()');
    assert.ok(Array.isArray(avail) && avail.some((a: Obj) => a.type === 'DEPLOY_UNIT'), JSON.stringify(avail).slice(0, 300));
    const browserHashes: unknown[] = [];
    for (const a of ACTIONS) {
      const v = await page.evaluate((x: Obj) => (globalThis as Obj).__game.validate(x), a);
      assert.equal(v.valid, true, `${a.type} ${a.unit_id}: ${JSON.stringify(v)}`);
      const r = await page.evaluate((x: Obj) => (globalThis as Obj).__game.dispatch(x), a);
      browserHashes.push([r.success, r.hash]);
    }
    assert.deepEqual(browserHashes, nodeHashes, 'every dispatch: same success and state hash as Node');
    const hist = await g('window.__game.history()');
    assert.equal(hist.length, ACTIONS.length);
    const unit = ACTIONS[0].unit_id;
    assert.equal(await g(`window.__game.get('units.${unit}.status')`), nodeState.units[unit].status, 'get(path) reads the live game');
    assert.equal(await g('window.__game.undo()'), true);
    assert.equal(await g('window.__game.hash()'), nodeHashes.at(-2)![1], 'undo: back to the previous hash');
    assert.deepEqual(errors, [], 'no page errors');
  } finally {
    await browser.close();
  }
});
