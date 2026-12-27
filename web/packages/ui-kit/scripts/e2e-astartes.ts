// ui-kit Space Marines codex prompts e2e (src/codex/astartes.ts, session Z5): build
// the demo with Vite (the scenarios of test/codex-astartes-scenarios.ts — g25 windows
// and the sm11e_m4c_formations save — written by scripts/make-demo-states.ts), then
// in headless Chromium at a desktop and a phone viewport, for each scenario:
//   1. the HUD mounts with the prompt (dialog, headings, buttons as Godot shows them);
//   2. clicking an answer dispatches it through the engine in the page (status ok);
//   3. the prompt that follows reflects the new state (grant row gone);
//   4. no page errors; a screenshot before and after each answer.
//
//   npm run test:e2e:astartes -w @w40k/ui-kit [-- --out DIR]
// Output: web/test-results/ui-kit-astartes/ (git-ignored) unless --out.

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
const out = resolve(arg('out', join(web, 'test-results', 'ui-kit-astartes')));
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
    const status = async (): Promise<{ ok: string | null; text: string }> => ({ ok: await page.locator('#demo-status').getAttribute('data-ok'), text: (await page.locator('#demo-status').textContent()) ?? '' });
    const open = async (id: string): Promise<{ dialog: string | null; text: string; buttons: string[] }> => {
      await page.goto(`${url}#${id}`);
      await page.waitForFunction('window.__ukReady === true');
      await page.locator(`.uk-hud[data-scenario="${id}"]`).waitFor();
      return prompt();
    };
    const prompt = async (): Promise<{ dialog: string | null; text: string; buttons: string[] }> => {
      const p = page.locator('.uk-hud-prompt .uk-prompt');
      if ((await p.count()) === 0) return { dialog: null, text: '', buttons: [] };
      return { dialog: await p.first().getAttribute('data-uk-dialog'), text: (await p.first().textContent()) ?? '', buttons: (await p.first().locator('[data-uk-action]').allTextContents()).map((t) => t.trim()) };
    };
    const answer = async (label: string): Promise<{ ok: string | null; text: string }> => {
      // Exact text: "Devastator Doctrine" must not hit ADAPTIVE STRATEGY's "<unit>: Devastator Doctrine".
      await page.locator(`.uk-hud-prompt [data-uk-action]:text-is(${JSON.stringify(label)})`).first().click();
      return status();
    };

    // 1. Command phase main: STRATEGIC ACUMEN, a variant-only ability card (StratagemDialog.gd:583-642).
    let p = await open('sm_strategic_acumen');
    check(p.dialog === 'StratagemDialog', `${vp.name} sm_strategic_acumen: prompt ${p.dialog}`);
    check(/Strategic Acumen · Ability/.test(p.text), `${vp.name} sm_strategic_acumen: card heading with its cost text`);
    check(['Assault Doctrine', 'Devastator Doctrine', 'Tactical Doctrine', 'No stratagem'].every((b) => p.buttons.includes(b)), `${vp.name} sm_strategic_acumen: one button per doctrine, no CP (${p.buttons.filter((b) => /^(Assault|Devastator|Tactical) Doctrine$/.test(b)).join(' | ')})`);
    await shot('sm_strategic_acumen');
    let st = await answer('Devastator Doctrine');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Strategic Acumen used (${st.text})`);
    p = await prompt();
    check(!p.buttons.includes('Devastator Doctrine'), `${vp.name} the Strategic Acumen card is used up (${p.dialog})`);
    await shot('sm_strategic_acumen-answered');

    // 2. Phase start: TELEPORT HOMER, a plain use with its objective pick (Main.gd:16420-16446).
    p = await open('sm_teleport_homer');
    check(p.dialog === 'StratagemDialog', `${vp.name} sm_teleport_homer: prompt ${p.dialog}`);
    const homer = p.buttons.filter((b) => /^Use on .+ → On objective /.test(b));
    check(homer.length >= 2, `${vp.name} sm_teleport_homer: one button per objective (${homer.length})`);
    await shot('sm_teleport_homer');
    st = await answer(homer[0] ?? 'missing');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Teleport Homer used on ${homer[0]} (${st.text})`);
    await shot('sm_teleport_homer-answered');

    // 3. Phase start: FORCE DOME, a plain ability use.
    p = await open('sm_force_dome');
    check(p.dialog === 'StratagemDialog' && /Force Dome · Ability/.test(p.text), `${vp.name} sm_force_dome: card ${p.dialog}`);
    check(p.buttons.includes('Use on Librarian'), `${vp.name} sm_force_dome: Use on Librarian (${p.buttons.join(' | ')})`);
    await shot('sm_force_dome');
    st = await answer('Use on Librarian');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Force Dome used (${st.text})`);
    await shot('sm_force_dome-answered');

    // 4. Declare Battle Formations: THUNDERHAWK INSERTION / CEREBREX LOGIC ENGINE rows first (FormationsDeclarationDialog.gd:222-280).
    p = await open('sm_formations');
    check(p.dialog === 'FormationsDeclarationDialog', `${vp.name} sm_formations: prompt ${p.dialog}`);
    check(/Thunderhawk Insertion \(Marneus Calgar\): select a GRAVIS\/PHOBOS\/TACTICUS unit — it has Deep Strike/.test(p.text) && /Cerebrex Logic Engine \(Caanok Var\): select an INFANTRY unit — it has Scouts 6"/.test(p.text), `${vp.name} sm_formations: both grant rows`);
    check(p.buttons[0] === 'Hellblaster Squad', `${vp.name} sm_formations: the grant candidates come first (${p.buttons.slice(0, 3).join(' | ')})`);
    await shot('sm_formations');
    st = await answer('Hellblaster Squad');
    check(st.ok === 'true' && /SM11E_FORMATION_GRANT: ok/.test(st.text), `${vp.name} Thunderhawk Insertion granted to the Hellblaster Squad (${st.text})`);
    p = await prompt();
    check(p.dialog === 'FormationsDeclarationDialog' && !/Thunderhawk Insertion \(Marneus Calgar\)/.test(p.text) && /Cerebrex Logic Engine/.test(p.text), `${vp.name} the form is rebuilt without the applied row`);
    await shot('sm_formations-answered');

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
process.stdout.write('ui-kit Space Marines codex e2e: all checks passed\n');
