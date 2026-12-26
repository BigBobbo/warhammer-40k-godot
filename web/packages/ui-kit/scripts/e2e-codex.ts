// ui-kit codex prompts e2e (src/codex/<faction>.ts, session Z3b): build the demo
// with Vite (the g28 Space Wolves vs Adeptus Custodes scenarios of
// test/codex-scenarios.ts, written by scripts/make-demo-states.ts), then in
// headless Chromium at a desktop and a phone viewport, for each scenario:
//   1. the HUD mounts with the codex prompt (doctrines, High King, Conservai, Calistus / Salvus /
//      Rendax ka'tah, Countercharge HI, unit splits) (dialog, headings, buttons as Godot shows them);
//   2. clicking an answer dispatches it through the engine in the page (status ok);
//   3. the prompt that follows reflects the new state (block closed, split section gone);
//   4. no page errors; a screenshot before and after each answer.
//
//   npm run test:e2e:codex -w @w40k/ui-kit [-- --out DIR]
// Output: web/test-results/ui-kit-codex/ (git-ignored) unless --out.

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
const out = resolve(arg('out', join(web, 'test-results', 'ui-kit-codex')));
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
      await page.locator(`.uk-hud-prompt [data-uk-action]:has-text(${JSON.stringify(label)})`).first().click();
      return status();
    };

    // 1. Space Wolves Command phase: COMBAT DOCTRINES (SWArmyRules11e.build_command_ui).
    let p = await open('sw_doctrines');
    check(p.dialog === 'SW11eDoctrinesBox', `${vp.name} sw_doctrines: prompt ${p.dialog}`);
    check(/COMBAT DOCTRINES/.test(p.text) && /Select one doctrine for your units with Combat Doctrines/.test(p.text), `${vp.name} sw_doctrines: title and status line`);
    check(JSON.stringify(p.buttons) === JSON.stringify(['ASSAULT DOCTRINE', 'DEVASTATOR DOCTRINE', 'TACTICAL DOCTRINE', 'No doctrine this turn']), `${vp.name} sw_doctrines: buttons ${JSON.stringify(p.buttons)}`);
    await shot('sw_doctrines');
    let st = await answer('ASSAULT DOCTRINE');
    check(st.ok === 'true' && /SELECT_COMBAT_DOCTRINE: ok/.test(st.text), `${vp.name} Assault Doctrine selected (${st.text})`);
    p = await prompt();
    check(p.dialog !== 'SW11eDoctrinesBox', `${vp.name} doctrines block closed after the choice (now ${p.dialog})`);
    await shot('sw_doctrines-answered');

    // 2. Movement phase start: HIGH KING OF FENRIS with its secondary pick (Main.gd:16420-16446).
    p = await open('sw_high_king');
    check(p.dialog === 'StratagemDialog', `${vp.name} sw_high_king: prompt ${p.dialog}`);
    check(/High King of Fenris · Ability/.test(p.text), `${vp.name} sw_high_king: card heading with its cost text`);
    check(p.buttons.includes('Logan Grimnar → Thunderwolf Cavalry Alpha') && p.buttons.includes('No stratagem'), `${vp.name} sw_high_king: buttons ${JSON.stringify(p.buttons)}`);
    await shot('sw_high_king');
    st = await answer('Logan Grimnar → Thunderwolf Cavalry Alpha');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} High King of Fenris used with the reserve unit (${st.text})`);
    await shot('sw_high_king-answered');

    // 2b. Custodes Command phase: UNLEASH THE LIONS (Lions of the Emperor; g28's recorded state before P2's use).
    p = await open('cus_unleash');
    check(p.dialog === 'UnleashTheLions', `${vp.name} cus_unleash: prompt ${p.dialog}`);
    check(/UNLEASH THE LIONS/.test(p.text) && /split an Allarus \/ Aquilon unit into single-model units/.test(p.text), `${vp.name} cus_unleash: title and rule text`);
    check(p.buttons.includes('Unleash the Lions: split Allarus Custodians into 3 single-model units (1 CP)'), `${vp.name} cus_unleash: the Allarus row (${p.buttons.join(' | ')})`);
    await shot('cus_unleash');
    st = await answer('Unleash the Lions: split Allarus Custodians into 3 single-model units (1 CP)');
    check(st.ok === 'true' && /USE_UNLEASH_THE_LIONS: ok/.test(st.text), `${vp.name} Unleash the Lions used (${st.text})`);
    await shot('cus_unleash-answered');

    // 3. Custodes Command phase: the CONSERVAI ka'tah card (StratagemDialog.gd:549-551).
    p = await open('cus_conservai');
    check(p.dialog === 'StratagemDialog', `${vp.name} cus_conservai: prompt ${p.dialog}`);
    check(/CONSERVAI · KA'TAH/.test(p.text) && !/CONSERVAI · 0 CP/.test(p.text), `${vp.name} cus_conservai: costed KA'TAH`);
    check(p.buttons.includes('Allarus Custodians'), `${vp.name} cus_conservai: one button per readied unit (${p.buttons.length})`);
    await shot('cus_conservai');
    st = await answer('Allarus Custodians');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Conservai used (${st.text})`);
    await shot('cus_conservai-answered');

    // 4. Ka'tah cards when a Custodes unit is selected to move / shoot / fight (StratagemDialog kind "katah").
    for (const [id, card, win] of [['cus_calistus', 'CALISTUS', 'Unit Selected To Move'], ['cus_salvus', 'SALVUS', 'Unit Selected To Shoot'], ['cus_rendax', 'RENDAX', 'Unit Selected To Fight']]) {
      p = await open(id);
      check(p.dialog === 'StratagemDialog' && p.text.includes(win), `${vp.name} ${id}: ${win} window (${p.dialog})`);
      check(p.text.includes(`${card} · KA'TAH`), `${vp.name} ${id}: ${card} costed KA'TAH`);
      await shot(id);
      await page.locator('.uk-hud-prompt [data-uk-action]').first().click();
      st = await status();
      check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} ${card} used (${st.text})`);
      await shot(`${id}-answered`);
    }

    // 5. Heroic Intervention with the Space Wolves Countercharge discount (HeroicInterventionDialog.gd:157-190).
    p = await open('sw_hi_countercharge');
    check(p.dialog === 'HeroicInterventionDialog', `${vp.name} sw_hi_countercharge: prompt ${p.dialog}`);
    check(/less for some units: see each button/.test(p.text), `${vp.name} sw_hi_countercharge: the cost line notes the discount`);
    const free = p.buttons.find((b) => / \(0 CP\)$/.test(b));
    check(free !== undefined && p.buttons.some((b) => / \(1 CP\)$/.test(b)), `${vp.name} sw_hi_countercharge: 0 CP and 1 CP buttons (${p.buttons.slice(0, 4).join(' | ')})`);
    await shot('sw_hi_countercharge');
    st = await answer(free ?? 'Leap to Defend (0 CP)');
    check(st.ok === 'true' && /USE_HEROIC_INTERVENTION: ok/.test(st.text), `${vp.name} free Heroic Intervention used (${st.text})`);
    await shot('sw_hi_countercharge-answered');

    // 5a. The Custodes phase_end window (BasePhase.cus11e_open_phase_end_window): END_SHOOTING held on SUPERHUMAN FOCUS (g68).
    p = await open('cus_phase_end');
    check(p.dialog === 'StratagemDialog' && /Phase End — Player 1/.test(p.text), `${vp.name} cus_phase_end: Phase End window (${p.dialog})`);
    check(/SUPERHUMAN FOCUS/.test(p.text) && p.buttons.includes('No stratagem'), `${vp.name} cus_phase_end: SUPERHUMAN FOCUS card + No stratagem (${p.buttons.join(' | ')})`);
    await shot('cus_phase_end');
    st = await answer('No stratagem');
    check(st.ok === 'true' && /DECLINE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} phase_end declined (${st.text})`);
    await shot('cus_phase_end-answered');

    // 5a'. IMPENETRABLE BASTION (Emperor's Chosen, faction_ac_*): one row per unit × objective it controls (Main.gd:16420-16446).
    p = await open('cus_bastion');
    check(p.dialog === 'StratagemDialog' && /IMPENETRABLE BASTION/.test(p.text), `${vp.name} cus_bastion: IMPENETRABLE BASTION card (${p.dialog})`);
    const bastionRows = p.buttons.filter((b) => / → (HOME|CENTER|OBJ|NML)/i.test(b));
    check(bastionRows.length >= 1 && bastionRows.length === p.buttons.length - 1, `${vp.name} cus_bastion: every card row names its objective (${p.buttons.join(' | ')})`);
    await shot('cus_bastion');
    st = await answer(bastionRows[0] ?? '');
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} cus_bastion: the objective row is accepted (${st.text})`);
    await shot('cus_bastion-answered');

    // 5b. Sweeping Advance (SweepingAdvanceDialog.gd) for the Shield-Captain on Dawneagle Jetbike (g68, engine FIGHT state).
    p = await open('cus_sweeping_advance');
    check(p.dialog === 'SweepingAdvanceDialog', `${vp.name} cus_sweeping_advance: prompt ${p.dialog}`);
    check(/SWEEPING ADVANCE · \[ ONCE PER BATTLE \]/.test(p.text) && /may make a Normal Move \(up to 12"\)/.test(p.text), `${vp.name} cus_sweeping_advance: header, badge and move line`);
    check(JSON.stringify(p.buttons) === JSON.stringify(['Confirm Move', 'Decline']), `${vp.name} cus_sweeping_advance: buttons ${JSON.stringify(p.buttons)}`);
    await shot('cus_sweeping_advance');
    st = await answer('Decline');
    check(st.ok === 'true' && /DECLINE_SWEEPING_ADVANCE: ok/.test(st.text), `${vp.name} Sweeping Advance declined (${st.text})`);
    await page.goto('about:blank'); // same-hash navigation does not reload the demo
    p = await open('cus_sweeping_advance');
    st = await answer('Confirm Move');
    check(st.ok === 'true' && /SWEEPING_ADVANCE: ok/.test(st.text), `${vp.name} Sweeping Advance confirmed (no models dragged: a 0" move) (${st.text})`);
    await shot('cus_sweeping_advance-answered');

    // 6. Declare Battle Formations: UNIT SPLITS (SPACE WOLVES) first (FormationsDeclarationDialog.gd:102-108).
    p = await open('sw_formations');
    check(p.dialog === 'FormationsDeclarationDialog', `${vp.name} sw_formations: prompt ${p.dialog}`);
    check(/UNIT SPLITS \(SPACE WOLVES\)/.test(p.text), `${vp.name} sw_formations: the split section`);
    check(p.buttons[0] === 'Split — Grey Hunters (10 models) — Old Greymanes', `${vp.name} sw_formations: split row first (${p.buttons[0]})`);
    await shot('sw_formations');
    st = await answer('Split — Grey Hunters (10 models) — Old Greymanes');
    check(st.ok === 'true' && /SW11E_SPLIT_UNIT: ok/.test(st.text), `${vp.name} Grey Hunters split (${st.text})`);
    p = await prompt();
    check(p.dialog === 'FormationsDeclarationDialog' && !/UNIT SPLITS/.test(p.text), `${vp.name} the form is rebuilt without the split section`);
    // The core declarations are the form's rows now (forms.ts formationsRequest): both halves appear in it.
    check((p.text.match(/Grey Hunters/g) ?? []).length >= 2, `${vp.name} both Grey Hunters halves are listed (${(p.text.match(/Grey Hunters[^)]*\)/g) ?? []).slice(0, 4).join(' | ')})`);
    await shot('sw_formations-answered');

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
process.stdout.write('ui-kit codex e2e: all checks passed\n');
