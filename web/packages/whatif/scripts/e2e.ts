// What-if panel e2e (plan §4 Phase 4 exit, on the demo scenario): build the
// demo page with Vite, then in headless Chromium:
//   1. add 2 options (engine actions picked from the legal-action list) next to the baseline;
//   2. run 3 options x 200 play-outs in the Web Worker pool: every row has 200
//      valid play-outs, the run takes < 60 s, the verdict is shown;
//   3. run again: identical figures (reproducible by seed);
//   4. "Play this branch": the state after the option is handed over (download) and the median play-out is listed;
//   5. pick another start from a recorded game's timeline;
//   6. screenshots.
//
//   npm run test:e2e -w @w40k/whatif [-- --out DIR] [-- --n 200]
// Output: web/test-results/whatif/ (git-ignored) unless --out.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardAction, boardDrag } from './board-drive.ts';
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'whatif')));
const N = Number(arg('n', '200'));
mkdirSync(out, { recursive: true });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(here, '../demo');
const { demoDataPlugin } = await import('./demo-data-plugin.ts');
const config = { root, logLevel: 'warn', configFile: false, plugins: [demoDataPlugin], build: { outDir: join(web, '.build', 'whatif-demo'), emptyOutDir: true, target: 'es2022', minify: false }, worker: { format: 'es' } };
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
  setInputFiles(f: string): Promise<void>;
  selectOption(v: string | { label?: string; index?: number }): Promise<unknown>;
  waitFor(o?: unknown): Promise<void>;
  locator(s: string): Loc;
  screenshot(o: unknown): Promise<unknown>;
}
interface Page {
  goto(u: string): Promise<unknown>;
  evaluate<T>(f: string | ((a: unknown) => unknown), a?: unknown): Promise<T>;
  mouse: { click(x: number, y: number): Promise<void>; move(x: number, y: number, o?: { steps?: number }): Promise<void>; down(): Promise<void>; up(): Promise<void> };
  keyboard: { down(key: string): Promise<void>; up(key: string): Promise<void> };
  locator(s: string): Loc;
  on(e: string, f: (x: { text(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForEvent(e: string, o?: unknown): Promise<{ path(): Promise<string | null>; suggestedFilename(): string }>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
  waitForFunction(f: string, a?: unknown, o?: unknown): Promise<unknown>;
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

async function rows(page: Page): Promise<Array<{ id: string; win: string; margin: string; valid: string }>> {
  const tr = page.locator('#whatif-stats tbody tr');
  const k = await tr.count();
  const outRows = [];
  for (let i = 0; i < k; i++) {
    const r = tr.nth(i);
    outRows.push({ id: (await r.getAttribute('data-option')) ?? '', win: (await r.getAttribute('data-win')) ?? '', margin: (await r.getAttribute('data-margin')) ?? '', valid: (await r.getAttribute('data-valid')) ?? '' });
  }
  return outRows;
}

async function addOption(page: Page, label: string, picks: string[]): Promise<void> {
  await page.locator('#whatif-add').click();
  for (const p of picks) await page.locator(`#whatif-legal .chip:text-is("${p}")`).first().click();
  await page.locator('#whatif-label').fill(label);
  await page.locator('#whatif-save-option').click();
}

async function runAndWait(page: Page): Promise<number> {
  await page.locator('#whatif-run').click();
  await page.waitForSelector('#whatif-progress', { timeout: 10000 });
  await page.waitForSelector('#whatif-time', { timeout: 120000 });
  return Number(await page.locator('#whatif-time').getAttribute('data-ms'));
}

try {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 1300 }, deviceScaleFactor: 2, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type?.() === 'error') failures.push(`console error: ${m.text()}`);
  });
  await page.goto(`${url}?fresh`);
  await page.waitForSelector('#whatif-options');
  check((await page.locator('#whatif-where').textContent())?.includes('R1 · P1 · MOVEMENT') ?? false, 'start: round 1, player 1, movement');

  await addOption(page, 'Everyone onto the objective', ['MINI_MOVE to=objective unit_id=U1_0', 'MINI_MOVE to=objective unit_id=U1_1', 'MINI_MOVE to=objective unit_id=U1_2', 'END_MOVEMENT']);
  await addOption(page, 'Only U1_0 into the open', ['MINI_MOVE to=open unit_id=U1_0', 'END_MOVEMENT']);
  check((await page.locator('#whatif-options .wi-opt').count()) === 3, 'three options (baseline + 2)');
  await page.locator('#whatif-n').fill(String(N));
  await page.locator('#whatif-n').press('Tab'); // blur -> change

  const ms1 = await runAndWait(page);
  const r1 = await rows(page);
  check(r1.length === 3, '3 rows in the comparison table');
  check(r1.every((r) => r.valid === String(N)), `every option has ${N} valid play-outs (${r1.map((r) => r.valid).join(', ')})`);
  check(ms1 < 60000, `3 x ${N} play-outs in under a minute (${(ms1 / 1000).toFixed(1)} s)`);
  const verdict = await page.locator('#whatif-verdict').textContent();
  check(!!verdict && verdict.length > 10, `verdict: ${verdict}`);
  check((await page.locator('#whatif-stats .d.up, #whatif-stats .d.down').count()) > 0, 'paired differences beyond the dice are marked');
  await page.screenshot({ path: join(out, 'whatif-compare.png'), fullPage: true });

  const ms2 = await runAndWait(page);
  const r2 = await rows(page);
  check(JSON.stringify(r1) === JSON.stringify(r2), `re-run gives identical figures (${(ms2 / 1000).toFixed(1)} s)`);

  const dl = page.waitForEvent('download', { timeout: 20000 });
  await page.locator('[data-wi="play"][data-id="opt1"]').click();
  const d = await dl;
  const saved = await d.path();
  const after = saved ? JSON.parse(readFileSync(saved, 'utf8')) : null;
  check(after?.meta?.phase === 8, `"Play this branch" hands over the state after the option (phase ${after?.meta?.phase}, file ${d.suggestedFilename()})`);
  await page.waitForSelector('#whatif-trace');
  check(((await page.locator('#whatif-trace li').count()) ?? 0) > 10, 'median play-out of the option is listed');
  await page.screenshot({ path: join(out, 'whatif-play-branch.png'), fullPage: true });

  // The handed-over state loads back as a start (round trip).
  if (saved) {
    await page.locator('#whatif-file').setInputFiles(saved);
    await page.waitForSelector('#whatif-message');
    check((await page.locator('#whatif-where').textContent())?.includes('R1 · P1 · SHOOTING') ?? false, 'the downloaded branch state loads back as a start (R1 · P1 · SHOOTING)');
    check((await page.locator('#whatif-source').textContent())?.includes('File: ') ?? false, 'loaded file listed as a source');
  }
  // A real (compressed) Godot save loads through the engine's loadSave; the demo's mini scenario cannot play 40k, and says so.
  await page.locator('#whatif-file').setInputFiles(resolve(web, '../40k/tests/rollout_cases/r2c06/s7437_r1_p2_movement_2.w40ksave'));
  await page.waitForFunction("document.querySelector('#whatif-message')?.textContent.includes('s7437')", undefined, { timeout: 20000 });
  const msg = (await page.locator('#whatif-message').textContent()) ?? '';
  check(msg.includes('Godot save (compressed)'), `Godot .w40ksave (compressed) loaded: "${msg.slice(0, 160)}"`);
  check((await page.locator('#whatif-where').textContent())?.includes('R1 · P2 · MOVEMENT') ?? false, 'the save starts at its own turn (R1 · P2 · MOVEMENT)');

  await page.locator('#whatif-source').selectOption('mini-rec');
  await page.waitForSelector('#whatif-turn');
  await page.locator('#whatif-turn').selectOption({ label: 'R2 · P2 · MOVEMENT' });
  check((await page.locator('#whatif-where').textContent())?.includes('R2 · P2 · MOVEMENT') ?? false, 'start picked from a recorded game timeline (R2 · P2 · MOVEMENT)');
  check((await page.locator('#whatif-results').textContent())?.includes('another start') ?? false, 'results of another start are flagged stale');

  // Luck vs decisions for that turn: as played (its dice / fresh dice) against the options.
  await page.locator('#whatif-turn').selectOption({ label: 'R2 · P1 · MOVEMENT' });
  await page.locator('#whatif-luck-run').click();
  await page.waitForSelector('#whatif-luck-summary:not([data-kind="provisional"])', { timeout: 120000 });
  const luckKind = await page.locator('#whatif-luck-summary').getAttribute('data-kind');
  const luckText = (await page.locator('#whatif-luck-summary').textContent()) ?? '';
  check(['dice', 'decisions', 'both', 'close'].includes(luckKind ?? '') && luckText.includes('dice this turn'), `luck vs decisions verdict (${luckKind}): ${luckText}`);
  check((await page.locator('#whatif-luck-stats tbody tr').count()) >= 3, 'luck table: its dice, fresh dice and the alternatives');
  await page.locator('#whatif-luck').screenshot({ path: join(out, 'whatif-luck.png') });

  // ── The 40k engine (?scenario=40k): calc live table start, grouped picker, a move on the board, a run ──
  const p40 = await (await browser.newContext({ viewport: { width: 1280, height: 1100 }, deviceScaleFactor: 2, acceptDownloads: true })).newPage();
  p40.on('pageerror', (e) => failures.push(`40k page error: ${String(e)}`));
  await p40.goto(`${url}?scenario=40k&fresh`);
  await p40.waitForSelector('#whatif-options', { timeout: 60000 });
  check((await p40.locator('#whatif-source').textContent())?.includes('Calc live table') ?? false, '40k: calc live tables listed as starts');
  await p40.locator('#whatif-add').click();
  await p40.waitForSelector('#whatif-board svg');
  // The option builder is @w40k/board (BoardUI on a LiveSession from the start): one board for calc, game, what-if.
  check((await p40.locator('#whatif-board svg g.unit').count()) > 10, '40k: the builder board (@w40k/board) shows the armies');
  check((await p40.locator('#whatif-board-panel #where').textContent())?.includes('COMMAND') ?? false, '40k: the board panel shows the phase (COMMAND)');
  check(await boardAction(p40, 'END_COMMAND'), '40k: End Command from the board panel');
  check((await p40.locator('#whatif-builder').textContent())?.includes('MOVEMENT') ?? false, '40k: after End Command the option is in the Movement phase');
  const moved = await boardDrag(p40, 3);
  check(moved !== '', `40k: a unit dragged 3" on the board, checked and dispatched by the engine (${moved})`);
  const stepsText = (await p40.locator('#whatif-steps').textContent()) ?? '';
  check(/END_COMMAND|End Command/i.test(stepsText) && /CONFIRM_UNIT_MOVE|Confirm/i.test(stepsText), `40k: the option's steps are the board's history (${stepsText.slice(0, 120)}…)`);
  check((await p40.locator('#whatif-builder-error').count()) === 0, '40k: the sim replays the board steps (no builder error)');
  await p40.locator('#whatif-label').fill('Advance one unit 3"');
  await p40.screenshot({ path: join(out, 'whatif-40k-builder.png'), fullPage: true });
  await p40.locator('#whatif-save-option').click();
  await p40.locator('#whatif-add').click();
  await p40.waitForSelector('#whatif-board svg');
  await boardAction(p40, 'END_COMMAND');
  await p40.locator('#whatif-label').fill('Straight to movement');
  await p40.locator('#whatif-save-option').click();
  check((await p40.locator('#whatif-options .wi-opt').count()) === 3, '40k: three options');
  await p40.locator('#whatif-n').fill('20');
  await p40.locator('#whatif-n').press('Tab');
  await runAndWait(p40);
  const r40 = await rows(p40);
  const failed = (await p40.locator('#whatif-errors').count()) > 0;
  check(r40.length === 3 || failed, `40k: 3 options x 20 play-outs ran (${r40.length} rows${failed ? '; play-outs that stopped are listed' : ''})`);
  await p40.screenshot({ path: join(out, 'whatif-40k-run.png'), fullPage: true });
  // A Godot save with no mission / stratagem sections: Godot keeps its boot managers (take_and_hold, the boot armies'
  // faction stratagems; AI3 7602ab3d8 / 819d5d0b8), and so does the what-if once the save is loaded (applySaveBoot).
  await p40.locator('#whatif-file').setInputFiles(resolve(web, '../40k/tests/saves/audit_382_cp_grant.w40ksave'));
  await p40.waitForFunction("document.querySelector('#whatif-message')?.textContent.includes('audit_382')", undefined, { timeout: 30000 });
  const bootMsg = (await p40.locator('#whatif-message').textContent()) ?? '';
  check(/no mission or stratagem sections: the boot mission \(Take and Hold\) and the boot faction stratagems apply, as in Godot/.test(bootMsg), `a save without mission / stratagem sections keeps Godot's boot managers: "${bootMsg.slice(0, 200)}"`);
  await p40.screenshot({ path: join(out, 'whatif-save-boot.png'), fullPage: true });
  // A Godot replay bundle at action N as the start.
  await p40.locator('#whatif-file').setInputFiles(resolve(web, 'packages/engine/test/fixtures/replay/g11_cvc_take_and_hold_mirror_2_4011.json.gz'));
  await p40.waitForFunction("document.querySelector('#whatif-message')?.textContent.includes('replay bundle')", undefined, { timeout: 30000 });
  await p40.locator('#whatif-action').fill('300');
  await p40.locator('#whatif-action').press('Tab');
  await p40.waitForFunction("document.querySelector('#whatif-action')?.value === '300'", undefined, { timeout: 10000 });
  const w300 = (await p40.locator('#whatif-where').textContent()) ?? '';
  check(/R\d · P\d/.test(w300), `bundle: the start is Godot's state before action 300 (${w300.trim()})`);
  await p40.locator('#whatif-add').click();
  await p40.waitForSelector('#whatif-board svg');
  check((await p40.locator('#whatif-board svg g.unit').count()) > 5, 'bundle: the board shows the recorded game at that point');
  await p40.screenshot({ path: join(out, 'whatif-bundle.png'), fullPage: true });

  // ── Phone (390 x 844, touch): the mini compare and the 40k builder ──
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, acceptDownloads: true });
  const pm = await phone.newPage();
  pm.on('pageerror', (e) => failures.push(`phone page error: ${String(e)}`));
  await pm.goto(`${url}?fresh`);
  await pm.waitForSelector('#whatif-options');
  await addOption(pm, 'Everyone onto the objective', ['MINI_MOVE to=objective unit_id=U1_0', 'MINI_MOVE to=objective unit_id=U1_1', 'MINI_MOVE to=objective unit_id=U1_2', 'END_MOVEMENT']);
  await runAndWait(pm);
  const pr = await rows(pm);
  check(pr.length === 2 && pr.every((r) => r.valid === '200'), `phone: compare ran (${pr.map((r) => r.valid).join(', ')} play-outs)`);
  const overflow = await pm.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  check(overflow <= 1, `phone: no sideways page scroll (${overflow}px; the table scrolls inside its card)`);
  await pm.screenshot({ path: join(out, 'whatif-phone-compare.png'), fullPage: true });
  const pb = await phone.newPage();
  await pb.goto(`${url}?scenario=40k&fresh`);
  await pb.waitForSelector('#whatif-options', { timeout: 60000 });
  await pb.locator('#whatif-add').click();
  await pb.waitForSelector('#whatif-board svg');
  await boardAction(pb, 'END_COMMAND');
  const pmoved = await boardDrag(pb, 3);
  check(pmoved !== '', `phone: a board drag by touch, checked by the engine (${pmoved})`);
  const pgeo = await pb.evaluate<{ bw: number; vw: number }>(`(() => { const b = document.querySelector('#whatif-board svg').getBoundingClientRect(); return { bw: b.width, vw: window.innerWidth }; })()`);
  check(pgeo.bw <= pgeo.vw && pgeo.bw > pgeo.vw * 0.75, `phone: the board fits the width (${Math.round(pgeo.bw)} of ${pgeo.vw}px)`);
  await pb.screenshot({ path: join(out, 'whatif-phone-board.png'), fullPage: true });
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`FAILED:\n- ${failures.join('\n- ')}\n`);
  process.exitCode = 1;
}
