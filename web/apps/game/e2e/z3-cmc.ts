// Orks vs Custodes in the game app, hot seat, end to end (Playwright, desktop + phone): the COMMAND, MOVEMENT
// and CHARGE phase stratagem / ability prompts whose effects the Godot oracles proved (session Z3:
// 40k/tools/parity/export_{command,movement,charge}_effects_goldens.gd, the engine-exact goldens). Each case
// starts from a data-prepped state (a 40k/tests/saves fixture, served as a scenario by this script's own
// preview server), then plays with real clicks / taps on the board and the @w40k/ui-kit prompt: offer shown ->
// used through its button -> the effect checked on the board / HUD / state, with a screenshot per step. Reactive
// prompts of the non-active seat are answered after the hot-seat handoff cover.
// A known UI gap is pinned by its broken behaviour (an expect whose label starts "GAP (<owner>"): it passes while
// the gap is there and fails as "GAP FIXED?" once it is gone, so that step can then be played for real:
//   Y1 room.waitingOn: after SWIFT AS THE EAGLE the hot-seat cover passes to P1 while P2 owes the reactive move;
//   Y5 ui-kit: no RapidIngressDialog request for an open rapid_ingress decision (P2 cannot answer);
//   Z2 board: a charge drop / Snap to Contact sends APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE as one batch, refused
//      when APPLY opens a unit_ended_charge_move window (IMPENDING KRUNCH).
// Phone: taps are touch taps; drags are pointer (mouse) drags on the touch-emulated viewport.
// The cases, the prepped-save server and the step driver are in z3-cmc-lib.ts (shared with z3-cmc-online.ts).
//   node apps/game/e2e/z3-cmc.ts [--only <case,...>] [--device desktop|phone|both]   (from web/; npm run test:e2e:z3-cmc -w apps/game)
// Screenshots + steps.md (the step table): web/test-results/game-z3-cmc/. SKIP_BUILD=1 reuses the last build.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CASES, arg, check, diffState, info, launchBrowser, outDirFor, results, runStep, say, settle, buttons, startApp } from './z3-cmc-lib.ts';
import type { Case, Dict, Page } from './z3-cmc-lib.ts';

const out = outDirFor('game-z3-cmc');
const srv = await startApp();
const base = srv.base;
const { browser, devices } = await launchBrowser();
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });

async function open(ctx: any, sc: string): Promise<Page> {
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => say(`pageerror: ${String(e)}`));
  page.on('console', (m: any) => { if (String(m.text()).startsWith('Z3')) say(`console: ${m.text()}`); });
  await page.goto(`${base}/?scenario=${sc}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  await page.waitForTimeout(500);
  return page;
}

const table: Array<{ dev: string; kase: string; step: string; ok: boolean; shot: string }> = [];
async function runCase(ctx: any, dev: string, c: Case): Promise<void> {
  const page = await open(ctx, c.sc.id);
  let n = 0;
  const snap = async (label: string, ok: boolean): Promise<void> => {
    const name = `${dev}-${c.id}-${String(n++).padStart(2, '0')}-${label.replace(/[^\w]+/g, '_').slice(0, 40)}`;
    await shot(page, name);
    table.push({ dev, kase: c.id, step: label, ok, shot: `${name}.png` });
  };
  await snap('entry', true);
  let prev: Dict = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.local.room.state)));
  for (const st of c.steps) {
    if (st.mode === 'online' || 'rejoin' in st || 'restartHost' in st || 'wait' in st) continue;
    if ('diff' in st) {
      const now = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__game.play.local.room.state)));
      say(`  [${dev} ${c.id}] diff ${st.diff}: ${JSON.stringify(diffState(prev, now)).slice(0, 2500)}`);
      prev = now;
      continue;
    }
    if ('dump' in st) {
      say(`  [${dev} ${c.id}] ${st.dump}: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      continue;
    }
    const label = st.label ?? ('expect' in st ? st.what : JSON.stringify(st).slice(1, 50));
    if ('expect' in st) {
      const i = await info(page);
      const ok = await page.evaluate(([src, ii]: [string, Dict]) => {
        try {
          return !!new Function('st', 'i', `return (${src});`)((window as any).__game.play.local.room.state, ii);
        } catch {
          return false;
        }
      }, [st.expect, i]);
      check(ok, `[${dev}] ${c.id}: ${st.what}${!ok && st.what.startsWith('GAP') ? ' — GAP FIXED? play this step for real now' : ''}`);
      if (!ok) say(`     info: ${JSON.stringify(i)}`);
      table.push({ dev, kase: c.id, step: `✓ ${st.what}`, ok, shot: '' });
      continue;
    }
    try {
      await runStep(page, st);
      await settle(page);
      await snap(label, true);
    } catch (e) {
      check(false, `[${dev}] ${c.id}: step ${label}: ${String(e).split('\n')[0]}`);
      say(`     info: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      await snap(`FAILED ${label}`, false);
      break;
    }
  }
  const errs = await page.evaluate(() => (window as any).__game?.errors?.() ?? []).catch(() => []);
  check(errs.length === 0, `[${dev}] ${c.id}: no app errors${errs.length ? ` (${JSON.stringify(errs).slice(0, 300)})` : ''}`);
  await page.close();
}

const only = arg('only', '');
async function runAll(dev: string, ctxOpts: Dict): Promise<void> {
  const ctx = await browser.newContext(ctxOpts);
  for (const c of CASES) if (!c.onlineOnly && (!only || only.split(',').some((o) => c.id.startsWith(o)))) await runCase(ctx, dev, c);
  await ctx.close();
}

try {
  const dev = arg('device', 'both');
  if (dev === 'desktop' || dev === 'both') await runAll('desktop', { viewport: { width: 1280, height: 800 } });
  if (dev === 'phone' || dev === 'both') await runAll('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
writeFileSync(join(out, 'steps.md'), ['| device | case | step | ok | screenshot |', '|---|---|---|---|---|', ...table.map((r) => `| ${r.dev} | ${r.kase} | ${r.step} | ${r.ok ? 'PASS' : 'FAIL'} | ${r.shot} |`)].join('\n') + '\n');
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots + steps.md in ${out}`);
process.exit(failed.length ? 1 : 0);
