/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
// Board parity #10 (Z3) in a LIVE vs-AI game of the real app (web/apps/game production build, z3-cmc-lib's startApp):
// the AI seat (P2, the app's WorkerAiSeat in its Web Worker) plays its own turn from audit_374_kunnin (round 2, P2's
// Orks to move), and the human's board shows Godot's AI-turn visuals as the AI's results arrive:
//   * T7-52 the AI's active unit ringed (blue moving, red shooting, orange charging / fighting: AIUnitHighlight),
//   * T-049 the AI's models sliding to where its moves put them (Main._tween_token_to),
//   * T7-38 the red targeting line + "N hits, N wounds" float when an AI shot resolves (ShootingController).
// The human only answers what the app asks of P1 (the saves against the AI's shots, its reactive windows declined)
// with the HUD's own buttons. The game is booted as the online runner does (the test host's ?scenario= for window.__game,
// then a PlayScreen in vs_ai mode on the prepared state).
//
//   node apps/game/e2e/z3-vs-ai-live.ts [--device desktop|phone] [--secs 240]   (SKIP_BUILD=1 reuses the build)
//
// Screenshots: web/test-results/game-z3-vs-ai/, copied to .llm/evidence/board-parity/10-app-*.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { loadSave } from '@w40k/engine/state';
import { prepareLoadedState } from '@w40k/game-test/scenario';
import { SCENARIOS, arg, check, engineData, launchBrowser, preparedSave, results, say, startApp, web } from './z3-cmc-lib.ts';
import type { Dict } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-z3-vs-ai');
const EVIDENCE = resolve(web, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const which = arg('device', 'both');
const SECS = Number(arg('secs', '240'));
SCENARIOS.z3_vs_ai = { id: 'z3_vs_ai', fixture: 'audit_374_kunnin', rng_seed: 7 };
// the shooting half: audit_387_waaagh_energy is P2's (the AI's) Shooting phase
SCENARIOS.z3_vs_ai_shoot = { id: 'z3_vs_ai_shoot', fixture: 'audit_387_waaagh_energy', rng_seed: 7 };

/** The fixture as the test host prepares it (z3-cmc-online's initialState). */
function initialState(id = 'z3_vs_ai'): Dict {
  const sc = SCENARIOS[id]!;
  const bytes = preparedSave(sc);
  if (!bytes) throw new Error(`no fixture ${sc.fixture}`);
  const loaded = loadSave(bytes, { codec: { gzip: (b: Uint8Array) => new Uint8Array(gzipSync(b)), gunzip: (b: Uint8Array) => new Uint8Array(gunzipSync(b)) } } as never) as Dict;
  if (!loaded.ok) throw new Error(`fixture ${sc.fixture} did not load: ${String(loaded.error)}`);
  const state = loaded.state as Dict;
  prepareLoadedState(state as never, { disable_ai: true, steps: [], ...sc } as never, engineData as never);
  return state;
}

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const ctx = await pinned(browser.newContext(opts));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: any) => errors.push(String(e?.stack ?? e)));
    await page.addInitScript(() => { Error.stackTraceLimit = 60; });
    await page.goto(`${srv.base}/?scenario=z3_vs_ai`);
    await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
    const shots: { [k: string]: boolean } = {};
    let human = 0;
    const seen = (): Promise<Dict> => page.evaluate(() => (window as any).__z3seen ?? { highlight: [], slides: 0, shots: [], summaries: [] });
    const shoot = async (name: string): Promise<void> => {
      if (shots[name]) return;
      shots[name] = true;
      await page.screenshot({ path: join(OUT, `vs-ai-${name}-${dev}.png`) });
    };
    for (const [fx, done] of [['z3_vs_ai', (x: Dict): boolean => x.highlight.length > 0 && x.slides > 0 && !!shots.slide], ['z3_vs_ai_shoot', (x: Dict): boolean => x.shots.length > 0 && !!shots.shot]] as Array<[string, (x: Dict) => boolean]>) {
      // a vs-AI PlayScreen on the fixture's state (P1 human, P2 the app's AI seat)
      await page.evaluate(async ([state]: [Dict]) => {
        const g = (window as any).__game;
        const PlayScreen = g.play.constructor;
        g.play.leave();
        const ps = new PlayScreen(g.app.deps(), { mode: 'vs_ai', label: 'z3 vs AI', seed: 7, aiSeed: 8, inActionSeed: 9 }, `g-z3-vsai-${Date.now().toString(36)}`);
        g.app.play = ps;
        await ps.startNew(state);
      }, [initialState(fx)] as [Dict]);
      await page.waitForSelector('#board-host svg g.unit', { timeout: 60000 });
      await page.evaluate(() => {
        const seen = ((window as any).__z3seen ??= { highlight: [] as string[], slides: 0, shots: [] as string[], summaries: [] as string[] });
        new MutationObserver((ms) => {
          for (const m of ms) for (const n of m.addedNodes) {
            if (!(n instanceof Element)) continue;
            const pick = (sel: string): Element[] => [...(n.matches(sel) ? [n] : []), ...n.querySelectorAll(sel)];
            for (const g of pick('g.ai-highlight')) seen.highlight.push(`${g.getAttribute('data-unit')}:${g.getAttribute('data-color')}`);
            seen.slides += pick('g.token-slide').length;
            for (const g of pick('g.ai-shot')) seen.shots.push(`${g.getAttribute('data-shooter')}>${g.getAttribute('data-target')}:${g.querySelector('line.core')?.getAttribute('stroke')}`);
            for (const g of pick('g.ai-shot-summary')) seen.summaries.push(String(g.getAttribute('data-text')));
          }
        }).observe(document.querySelector('#board-host')!, { childList: true, subtree: true });
      });
      const t0 = Date.now();
      while (Date.now() - t0 < SECS * 1000) {
        const s = await seen();
        const live = await page.evaluate(() => ({ hl: !!document.querySelector('#board-host svg g.ai-highlight'), slide: !!document.querySelector('#board-host svg g.token-slide'), shot: !!document.querySelector('#board-host svg g.ai-shots'), turn: (window as any).__game.getState().meta }));
        if (live.slide) await shoot('slide');
        if (live.hl) await shoot('highlight');
        if (live.shot) await shoot('shot');
        if (done(s)) break;
        if (Number(live.turn.battle_round) > 2) break;
        // the human's own prompt: P1's windows declined (Decline / No / Skip / Not now ...), else the prompt's first
        // button (the saves against the AI's shots, a roll); P1's own turn: its End … Phase
        const prompt = await page.evaluate(() => {
          const bs = [...document.querySelectorAll('.uk-hud-prompt button')].filter((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled) as HTMLElement[];
          const dec = bs.findIndex((b) => /^(decline|no\b|skip|not now|don.t|stay embarked|cancel)/i.test(b.innerText.trim()));
          const i = dec >= 0 ? dec : bs.length > 0 ? 0 : -1;
          if (i >= 0) bs[i]!.setAttribute('data-z3-pick', '1');
          return i >= 0 ? bs[i]!.innerText.trim() : '';
        });
        if (prompt !== '') { await page.locator('.uk-hud-prompt button[data-z3-pick="1"]').first().click().catch(() => {}); human++; }
        else if (Number(live.turn.active_player) === 1) {
          const end = page.locator('button:visible', { hasText: /^End .* Phase$/ }).first();
          if ((await end.count()) > 0) { await end.click().catch(() => {}); human++; }
        }
        await page.waitForTimeout(250);
      }
    }
    say(`${dev}: history ${JSON.stringify(await page.evaluate(() => { const h = (window as any).__game.play?.mounted?.ui?.session?.history ?? []; return h.map((x: any) => `${x.by ?? '?'}:${x.action.type}${(x.signals ?? []).length ? '*' + x.signals.map((e: any) => e.name).join('+') : ''}`).slice(-60); }))}`);
    const s = await seen();
    say(`${dev}: seen ${JSON.stringify({ highlight: [...new Set(s.highlight as string[])].slice(0, 6), slides: s.slides, shots: s.shots.slice(0, 4), summaries: s.summaries.slice(0, 3) })}; human clicks ${human}`);
    check(s.highlight.some((h: string) => /rgb\(51,128,255\)$/.test(h)), `${dev}: the AI's moving unit is ringed blue (${[...new Set(s.highlight as string[])].filter((h) => /51,128,255/.test(h)).slice(0, 2).join(', ')})`);
    check(s.slides > 0, `${dev}: the AI's models slide to their new places (${s.slides} slides)`);
    check(s.shots.length > 0 && s.shots.every((x: string) => x.endsWith('rgb(255,38,26)')) && s.summaries.some((t: string) => /^\d+ hits, \d+ wounds/.test(t)), `${dev}: an AI shot draws the red targeting line and its result (${s.shots[0] ?? 'none'}; "${s.summaries[0] ?? ''}")`);
    check(s.highlight.some((h: string) => /rgb\(255,38,38\)$/.test(h)), `${dev}: the AI's shooting unit is ringed red`);
    check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
    for (const n of Object.keys(shots)) copyFileSync(join(OUT, `vs-ai-${n}-${dev}.png`), join(EVIDENCE, `10-app-vs-ai-${n}-${dev}.png`));
    await ctx.close();
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
