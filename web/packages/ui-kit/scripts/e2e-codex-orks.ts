// ui-kit Ork codex prompts e2e (src/codex/orks.ts, session Z1): the demo states of
// scripts/make-demo-states.ts plus the g03 Ork scenarios of test/codex-orks-scenarios.ts,
// built with Vite, then in headless Chromium at a desktop and a phone viewport:
//   1. the HUD mounts with the Ork prompt (WAAAGH!, Throat Slittas, Plant da Waaagh! Banner,
//      the DAKKASTORM card) with Godot's headings, texts and buttons;
//   2. clicking an answer dispatches it through the engine in the page (status ok);
//   3. the prompt that follows reflects the new state (the block is gone);
//   4. no page errors; a screenshot before and after each answer.
//
//   node scripts/e2e-codex-orks.ts [--out DIR]
// Output: web/test-results/ui-kit-codex-orks/ (git-ignored) unless --out.

import { pinned } from '../src/testing.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { orkScenarios } from '../test/codex-orks-scenarios.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'ui-kit-codex-orks')));
mkdirSync(out, { recursive: true });

// The demo's own states (its gallery needs the cf_g01 ones), then the Ork scenarios.
execFileSync(process.execPath, [join(here, 'make-demo-states.ts')], { stdio: 'inherit' });
const statesFile = resolve(here, '../demo/public/states.json');
const states = JSON.parse(readFileSync(statesFile, 'utf8')) as Array<{ id: string }>;
const orks = orkScenarios().scenarios.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g03' }));
writeFileSync(statesFile, JSON.stringify([...states.filter((s) => !s.id.startsWith('ork_')), ...orks]));
process.stdout.write(`added ${orks.length} Ork scenarios to ${statesFile}\n`);

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const demo = resolve(here, '../demo');
const config = { configFile: join(demo, 'vite.config.ts'), root: demo, logLevel: 'warn', build: { outDir: join(web, '.build', 'ui-kit-demo-orks'), emptyOutDir: true } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  click(o?: unknown): Promise<void>;
  count(): Promise<number>;
  first(): Loc;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  waitFor(o?: unknown): Promise<void>;
  locator(s: string): Loc;
  allTextContents(): Promise<string[]>;
}
interface Page {
  goto(u: string): Promise<unknown>;
  locator(s: string): Loc;
  on(e: string, f: (x: { message?: string; text?(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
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
    const status = async (): Promise<{ ok: string | null; text: string }> => ({ ok: await page.locator('#demo-status').getAttribute('data-ok'), text: (await page.locator('#demo-status').textContent()) ?? '' });
    const prompt = async (): Promise<{ dialog: string | null; text: string; buttons: string[] }> => {
      const p = page.locator('.uk-hud-prompt .uk-prompt');
      if ((await p.count()) === 0) return { dialog: null, text: '', buttons: [] };
      return { dialog: await p.first().getAttribute('data-uk-dialog'), text: (await p.first().textContent()) ?? '', buttons: (await p.first().locator('[data-uk-action]').allTextContents()).map((t) => t.trim()) };
    };
    const open = async (id: string): Promise<{ dialog: string | null; text: string; buttons: string[] }> => {
      await page.goto('about:blank'); // the same #hash again would not reload the scenario
      await page.goto(`${url}#${id}`);
      await page.waitForFunction('window.__ukReady === true');
      await page.locator(`.uk-hud[data-scenario="${id}"]`).waitFor();
      return prompt();
    };
    const answer = async (label: string): Promise<{ ok: string | null; text: string }> => {
      await page.locator(`.uk-hud-prompt [data-uk-action]:has-text(${JSON.stringify(label)})`).first().click();
      return status();
    };

    // 1. WAAAGH! (CommandController._setup_waaagh_subsection). A Command-panel button in Godot, so the phase's mission
    // dialog comes first (AI2 tutorial gap 12; test/codex-orks.test.ts "Prompt order"): g03 P2 Command holds
    // Punishment's Condemn choice. Answer it, then the WAAAGH! block, with Z1's seat-local "Not now".
    let p = await open('ork_waaagh');
    check(p.dialog === 'CondemnChoiceDialog', `${vp.name} ork_waaagh: the mission dialog first (${p.dialog})`);
    const keep = await answer('Keep Current Picks');
    check(keep.ok === 'true', `${vp.name} ork_waaagh: Condemn answered (${keep.text})`);
    p = await prompt();
    check(p.dialog === 'OrkWaaaghBox', `${vp.name} ork_waaagh: prompt ${p.dialog}`);
    check(/WAAAGH!/.test(p.text) && /All Ork units with the Waaagh! ability are riled up until the end of the next turn/.test(p.text), `${vp.name} ork_waaagh: heading and 11e description`);
    check(JSON.stringify(p.buttons) === JSON.stringify(['CALL DA WAAAGH!', 'Not now']), `${vp.name} ork_waaagh: buttons ${JSON.stringify(p.buttons)}`);
    await shot('ork_waaagh');
    let st = await answer('CALL DA WAAAGH!');
    check(st.ok === 'true' && /CALL_WAAAGH: ok/.test(st.text), `${vp.name} WAAAGH! called (${st.text})`);
    p = await prompt();
    check(p.dialog !== 'OrkWaaaghBox', `${vp.name} the WAAAGH! block is gone once active (now ${p.dialog})`);
    await shot('ork_waaagh-answered');

    // 2. Throat Slittas (ShootingController._on_throat_slittas_available).
    p = await open('ork_throat_slittas');
    check(p.dialog === 'OrkThroatSlittasDialog', `${vp.name} ork_throat_slittas: prompt ${p.dialog}`);
    check(/can use Throat Slittas!/.test(p.text) && /1 per model in range\), 5\+ = mortal wound\./.test(p.text) && /Unit cannot shoot this phase if used\./.test(p.text) && /models? in range/.test(p.text), `${vp.name} ork_throat_slittas: Godot's text`);
    check(p.buttons.includes('Use Throat Slittas') && p.buttons.includes('Shoot Normally'), `${vp.name} ork_throat_slittas: buttons ${JSON.stringify(p.buttons)}`);
    await shot('ork_throat_slittas');
    st = await answer('Use Throat Slittas');
    check(st.ok === 'true' && /USE_THROAT_SLITTAS: ok/.test(st.text), `${vp.name} Throat Slittas used (${st.text})`);
    p = await prompt();
    check(p.dialog !== 'OrkThroatSlittasDialog', `${vp.name} the Throat Slittas confirmation closed (now ${p.dialog})`);
    await shot('ork_throat_slittas-answered');
    p = await open('ork_throat_slittas');
    st = await answer('Shoot Normally');
    check(st.ok === 'true' && /DECLINE_THROAT_SLITTAS: ok/.test(st.text), `${vp.name} Throat Slittas declined (${st.text})`);

    // 3. PLANT DA WAAAGH! BANNER: shown after the WAAAGH! block, as Godot lists the sections.
    p = await open('ork_banner');
    // the same g03 Command phase: Punishment's Condemn first (as ork_waaagh above), then the WAAAGH! block
    check(p.dialog === 'CondemnChoiceDialog', `${vp.name} ork_banner: the mission dialog first (${p.dialog})`);
    const kept = await answer('Keep Current Picks');
    check(kept.ok === 'true', `${vp.name} ork_banner: Condemn answered (${kept.text})`);
    p = await prompt();
    check(p.dialog === 'OrkWaaaghBox', `${vp.name} ork_banner: the WAAAGH! block first (${p.dialog})`);
    st = await answer('CALL DA WAAAGH!');
    check(st.ok === 'true', `${vp.name} ork_banner: WAAAGH! called (${st.text})`);
    p = await prompt();
    check(p.dialog === 'OrkPlantBannerBox' && /PLANT DA WAAAGH! BANNER/.test(p.text) && /Once per battle per unit\. Grants Waaagh! effects, 4\+ invuln, OC 5\./.test(p.text), `${vp.name} ork_banner: the banner block (${p.dialog})`);
    const plant = p.buttons.find((b) => b.startsWith('Plant Banner: '));
    check(plant !== undefined, `${vp.name} ork_banner: buttons ${JSON.stringify(p.buttons)}`);
    await shot('ork_banner');
    st = await answer(plant ?? 'Plant Banner: ');
    check(st.ok === 'true' && /PLANT_WAAAGH_BANNER: ok/.test(st.text), `${vp.name} banner planted (${st.text})`);
    p = await prompt();
    check(p.dialog !== 'OrkPlantBannerBox', `${vp.name} the banner block is gone (now ${p.dialog})`);
    await shot('ork_banner-answered');

    // 4. An Ork card (DAKKASTORM, Kult of Speed) in the core stratagem window.
    p = await open('ork_dakkastorm');
    check(p.dialog === 'StratagemDialog' && /DAKKASTORM · 1 CP/.test(p.text) && /Unit Selected To Shoot/.test(p.text), `${vp.name} ork_dakkastorm: the card (${p.dialog})`);
    await shot('ork_dakkastorm');
    await page.locator('.uk-hud-prompt [data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} DAKKASTORM used (${st.text})`);
    await shot('ork_dakkastorm-answered');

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
process.stdout.write('ui-kit Ork codex e2e: all checks passed\n');
