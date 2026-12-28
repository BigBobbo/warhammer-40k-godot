// ui-kit panels e2e (session Z3b, non-codex Phase 5 rows taken from Y5): build the
// demo with Vite, then in headless Chromium at a desktop and a phone viewport:
//   1. keyboard shortcuts card (hotkeys.ts / HotkeyHelpOverlay.gd): Shift+/ opens it
//      (desktop), the header link opens it (phone), every binding listed, Esc / × close;
//   2. game over (game-over.ts / GameOverDialog.gd) on cf_g01's final state: banner, reason,
//      FINAL SCORE, Battle Rounds, VP Progression chart, Return to Menu;
//   3. settings (settings.ts / SettingsMenu.gd): tabs, Music Volume default, Mute / auto-allocate
//      emitted, 74 key rows, a rebind with its conflict cleared (desktop), Esc / Close;
//   4. Mathhammer (mathhammer.ts, the web Combat Calc adapter, engine attack summary mode) on g28's state before the first shot:
//      weapons, the 29 shooting-phase toggles, Run Simulation -> Damage Distribution from the calc, toggle clears;
//   5. no page errors; screenshots.
//
//   npm run test:e2e:panels -w @w40k/ui-kit [-- --out DIR]
// Output: web/test-results/ui-kit-panels/ (git-ignored) unless --out.

import { pinned } from '../src/testing.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'ui-kit-panels')));
mkdirSync(out, { recursive: true });

execFileSync(process.execPath, [join(here, 'make-demo-states.ts')], { stdio: 'inherit' });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const demo = resolve(here, '../demo');
const config = { configFile: join(demo, 'vite.config.ts'), root: demo, logLevel: 'warn', build: { outDir: join(web, '.build', 'ui-kit-demo'), emptyOutDir: true } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  click(o?: unknown): Promise<void>;
  count(): Promise<number>;
  nth(i: number): Loc;
  first(): Loc;
  last(): Loc;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  isVisible(): Promise<boolean>;
  selectOption(v: string): Promise<unknown>;
  waitFor(o?: unknown): Promise<void>;
  locator(s: string): Loc;
  allTextContents(): Promise<string[]>;
}
interface Page {
  keyboard: { press(k: string): Promise<void> };
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { message?: string; text?(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForFunction(f: string, a?: unknown, o?: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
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

const VIEWPORTS = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];

try {
  for (const vp of VIEWPORTS) {
    const context = await pinned(browser.newContext(vp));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.message ?? e)));
    page.on('console', (m) => {
      if (m.type?.() === 'error') errors.push(m.text?.() ?? '');
    });
    const shot = (n: string): Promise<unknown> => page.screenshot({ path: join(out, `${vp.name}-${n}.png`), fullPage: false });
    await page.goto(`${url}#command`);
    await page.waitForFunction('window.__ukReady === true');

    // 1. Keyboard shortcuts card.
    const card = page.locator('.uk-hotkey-help');
    check(!(await card.isVisible()), `${vp.name} shortcuts card hidden at start`);
    if (vp.name === 'desktop') await page.keyboard.press('Shift+Slash');
    else await page.locator('#demo-shortcuts').click();
    check(await card.isVisible(), `${vp.name} shortcuts card opens (${vp.name === 'desktop' ? 'Shift+/' : 'header link'})`);
    const text = (await card.textContent()) ?? '';
    check(/KEYBOARD SHORTCUTS/.test(text) && /79 SHORTCUTS/.test(text) && /Shift\+\/ TO CLOSE/.test(text), `${vp.name} card header (title, 79 SHORTCUTS, close key)`);
    check((await card.locator('[data-uk-hk-action]').count()) === 74, `${vp.name} every registered binding has a row`);
    check((await card.locator('.uk-hk-section').count()) === 10, `${vp.name} 10 sections`);
    await shot('shortcuts');
    if (vp.name === 'desktop') {
      await page.keyboard.press('Escape');
      check(!(await card.isVisible()), 'desktop Esc closes the card');
      await page.keyboard.press('Shift+Slash');
    }
    await card.locator('[data-uk-hk-close]').click();
    check(!(await card.isVisible()), `${vp.name} × closes the card`);

    // 2. Game over (game-over.ts / GameOverDialog.gd) on cf_g01's final recorded state.
    await page.goto(`${url}#game_over`);
    await page.waitForFunction('window.__ukReady === true');
    const go = page.locator('.uk-game-over');
    await go.waitFor();
    const gt = (await go.textContent()) ?? '';
    check(/Adeptus Custodes \(codex-free\) Wins!/.test(gt) && /All 5 battle rounds completed/.test(gt), `${vp.name} game over: banner + reason`);
    check(/FINAL SCORE/.test(gt) && /: 87 VP {2}\(Primary 45 \+ Secondary 42\)/.test(gt) && /: 44 VP {2}\(Primary 20 \+ Secondary 24\)/.test(gt), `${vp.name} game over: final score lines`);
    check(/Battle Rounds: 5 \/ 5/.test(gt) && (await go.locator('circle.uk-vp-p1').count()) === 6, `${vp.name} game over: rounds + VP Progression chart (6 points)`);
    await shot('game_over');
    await go.locator('[data-uk-go-menu]').click();
    const gs = (await page.locator('#demo-status').textContent()) ?? '';
    check(/Return to Menu requested/.test(gs), `${vp.name} game over: Return to Menu`);
    // Behind the dialog the HUD is inert: the strip says the game is over, End Turn is off, no stratagem is usable.
    const turn = ((await page.locator('.uk-phase-bar .uk-bar-turn').first().textContent()) ?? '').trim();
    const endOff = (await page.locator('.uk-phase-bar .uk-end').count()) === 0 || (await page.locator('.uk-phase-bar .uk-end').first().getAttribute('disabled')) !== null;
    const stratOn = await page.locator('[data-uk-tabpane="stratagems"] [data-uk-action]:not([disabled])').count();
    check(/^Game over — (Player [12] wins|draw)$/.test(turn) && endOff && stratOn === 0, `${vp.name} game over: strip "${turn}", End Turn off, no stratagem usable`);

    // 3. Settings (settings.ts / SettingsMenu.gd): tabs, a slider, a checkbox, a key rebind (desktop), Close / Esc.
    await page.goto(`${url}#command`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('#demo-settings').click();
    const set = page.locator('.uk-settings');
    await set.waitFor();
    check((await set.locator('[data-uk-set-tab]').count()) === 4 && /SETTINGS/.test((await set.textContent()) ?? ''), `${vp.name} settings: title + 4 tabs`);
    check(/70%/.test((await set.locator('[data-uk-set-val="music_volume"]').textContent()) ?? ''), `${vp.name} settings: Music Volume default 70%`);
    await shot('settings-audio');
    await set.locator('[data-uk-set="audio_muted"]').click();
    check(/setting audio_muted = true/.test((await page.locator('#demo-status').textContent()) ?? ''), `${vp.name} settings: Mute All Audio emitted`);
    await set.locator('[data-uk-set-tab="Gameplay"]').click();
    check(/Computer allocates wounds \(auto-remove models\)/.test((await set.textContent()) ?? ''), `${vp.name} settings: Gameplay tab`);
    await set.locator('[data-uk-set="auto_allocate_wounds"]').click();
    check(/setting auto_allocate_wounds = true/.test((await page.locator('#demo-status').textContent()) ?? ''), `${vp.name} settings: auto-allocate wounds emitted`);
    await set.locator('[data-uk-set-tab="Controls"]').click();
    check((await set.locator('[data-uk-bind]').count()) === 74, `${vp.name} settings: 74 key rows`);
    if (vp.name === 'desktop') {
      await set.locator('[data-uk-bind-key="camera_pan_down"]').click();
      check(((await set.locator('[data-uk-bind-key="camera_pan_down"]').textContent()) ?? '') === 'Press a key...', 'desktop settings: capture armed');
      await page.keyboard.press('KeyQ');
      check(((await set.locator('[data-uk-bind-key="camera_pan_down"]').textContent()) ?? '') === 'Q / Down' && ((await set.locator('[data-uk-bind-key="rotate_left"]').textContent()) ?? '') === 'None', 'desktop settings: Q rebound, Rotate Model Left cleared');
      await shot('settings-rebind');
      await page.keyboard.press('Escape');
      check((await page.locator('.uk-settings').count()) === 0, 'desktop settings: Esc closes');
    } else {
      await shot('settings-controls');
      await set.locator('[data-uk-set-close]').click();
      check((await page.locator('.uk-settings').count()) === 0, 'phone settings: Close');
    }

    // 4. Mathhammer (mathhammer.ts): the calc adapter on g28's recorded state before the first shot.
    await page.goto(`${url}#mathhammer`);
    await page.waitForFunction('window.__ukReady === true && window.__ukCalc === true');
    await page.locator('#demo-mathhammer').click();
    const mh = page.locator('.uk-mathhammer');
    await mh.waitFor();
    check(/🎲 Mathhammer Analysis/.test((await mh.textContent()) ?? '') && (await mh.locator('[data-uk-mh-weapon]').count()) >= 1, `${vp.name} mathhammer: panel with the attacker's ranged weapons`);
    check(/From the game: modifiers: engine attack summary/.test((await mh.locator('.uk-mh-live').textContent()) ?? ''), `${vp.name} mathhammer: modifiers from the engine attack summary (not the generic fallback)`);
    check((await mh.locator('[data-uk-mh-toggle]').count()) === 29, `${vp.name} mathhammer: the 29 rule toggles of the shooting phase (none is melee-only)`);
    await mh.locator('[data-uk-mh-run]').click();
    await mh.locator('[data-uk-mh-subtitle]').waitFor();
    const sub = (await mh.locator('[data-uk-mh-subtitle]').textContent()) ?? '';
    check(/^Mean: \d+\.\d wounds {2}\| {2}\d+ unique outcomes$/.test(sub) && (await mh.locator('[data-uk-mh-bar]').count()) >= 1, `${vp.name} mathhammer: Damage Distribution (${sub})`);
    check(/5000 trials/.test((await mh.locator('[data-uk-mh-results]').textContent()) ?? ''), `${vp.name} mathhammer: summary from the calc (5000 trials)`);
    await shot('mathhammer');
    await mh.locator('[data-uk-mh-toggle="cover"]').click();
    check((await mh.locator('[data-uk-mh-bar]').count()) === 0 && /Run a simulation to see results/.test((await mh.textContent()) ?? ''), `${vp.name} mathhammer: a toggle clears the results`);

    check(errors.length === 0, `${vp.name} no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`${failures.length} failure(s)\n`);
  process.exit(1);
}
process.stdout.write('ui-kit panels e2e: all checks passed\n');
