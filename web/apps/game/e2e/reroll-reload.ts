// A Command Re-roll left unanswered across a reload (Z1's web-game deadlock, 2026-12-23): the
// game app rebuilds the prompt from the room's open decision, not only from the last result's
// events, so the seat can still answer it and play on. Real clicks, desktop and iPhone 13:
//   1 the game app (production build + game-test mounts) loads scenario movement_lock_mode
//     (fixture audit_baseline_postdeploy, MOVEMENT) as a hot-seat game
//   2 the active player taps a unit and presses Advance -> the room opens a command_reroll
//     decision and the HUD shows Godot's Command Re-roll prompt
//   3 the page is left and the game resumed from the menu's Resume list (the result that
//     carried the event is gone) -> the prompt is shown again
//   4 Decline is clicked -> the decision closes; the advance goes on (the unit dragged 2", confirmed on
//     the drop) and End Movement is accepted
//   node apps/game/e2e/reroll-reload.ts   (screenshots: web/test-results/game/reroll-*.png)
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

type Dict = { [k: string]: unknown };
interface RoomView { log: Array<{ seq: number; by: number; action: { type?: string } }>; decisions?: unknown; openDecisions(): Array<{ kind: string; player: number }>; currentSeq: number; state: { meta?: { phase?: number; active_player?: number } } }
interface Win { __game?: { availableActions(): Dict[]; play?: { local?: { room?: RoomView } } } }

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// game-test's app server (the production build + its /scenarios and /fixtures mounts); a script outside this project
const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const room = (page: Page) => page.evaluate(() => {
  const r = (window as unknown as Win).__game?.play?.local?.room;
  return r ? { seq: r.currentSeq, open: r.openDecisions().map((d) => `${d.kind}:P${d.player}`), log: r.log.slice(-4).map((e) => `#${e.seq} P${e.by} ${e.action.type}`), phase: r.state.meta?.phase, active: r.state.meta?.active_player } : null;
});
const promptText = async (page: Page): Promise<string> => String(await page.locator('.uk-hud-prompt').textContent().catch(() => '')).replace(/\s+/g, ' ').trim();

/** A real click (a tap on touch devices) on the unit's first alive model. */
async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { models: Array<{ alive?: boolean; position?: { x: number; y: number } }> } } } } }).__game.getState();
    const m = (st.units[u]?.models ?? []).find((q) => q.alive !== false && q.position);
    if (!m?.position) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (!p) return;
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.goto(`${srv.url}?scenario=movement_lock_mode`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  // the active player's unit that may Advance (the engine's offer), tapped, then its Advance button
  const unit = await page.evaluate(() => String((window as unknown as Win).__game!.availableActions().find((a) => a.type === 'BEGIN_ADVANCE')?.actor_unit_id ?? ''));
  check(unit !== '', `${name}: a unit may Advance (${unit})`);
  await tapUnit(page, unit);
  await page.locator('#actions button[data-action-type="BEGIN_ADVANCE"]').first().click({ timeout: 5000 }).catch((e: unknown) => say(`advance click: ${String(e).split('\n')[0]}`));
  await page.waitForFunction(() => /Re-roll/i.test(document.querySelector('.uk-hud-prompt')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => undefined);
  const r1 = await room(page);
  check((r1?.open ?? []).some((d) => d.startsWith('command_reroll')) && /Re-roll/i.test(await promptText(page)), `${name}: Advance opens the Command Re-roll decision and its prompt (${JSON.stringify(r1?.open)}; "${(await promptText(page)).slice(0, 80)}")`);
  await page.screenshot({ path: join(out, `reroll-${name}-1-offered.png`) });
  // leave: a fresh page load of the app (no scenario), then the menu's Resume list
  await page.goto(srv.url);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.locator('#resume button[data-resume]').first().click({ timeout: 10000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  await page.waitForFunction(() => /Re-roll/i.test(document.querySelector('.uk-hud-prompt')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => undefined);
  const r2 = await room(page);
  const shown = /Re-roll/i.test(await promptText(page));
  check(shown && (r2?.open ?? []).some((d) => d.startsWith('command_reroll')), `${name}: after the reload the resumed game shows the Command Re-roll prompt again (open ${JSON.stringify(r2?.open)}; "${(await promptText(page)).slice(0, 80)}")`);
  await page.screenshot({ path: join(out, `reroll-${name}-2-after-reload.png`) });
  // answer it (Decline), then End Movement goes through
  await page.locator('.uk-hud-prompt button[data-uk-action].uk-ghost').first().click({ timeout: 5000 }).catch((e: unknown) => say(`decline click: ${String(e).split('\n')[0]}`));
  await page.waitForTimeout(500);
  const r3 = await room(page);
  check(!(r3?.open ?? []).some((d) => d.startsWith('command_reroll')) && (r3?.log ?? []).some((l) => /DECLINE_COMMAND_REROLL/.test(l)), `${name}: Decline answers it (${JSON.stringify(r3?.log)})`);
  // the advance goes on with the kept roll: the player drags the unit 2" (the drop stages it; End Movement auto-confirms it, as Godot)
  const from = await page.evaluate((u: string) => {
    const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { models: Array<{ position?: { x: number; y: number } }> } } } } }).__game.getState();
    const m = st.units[u].models[0].position!;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const a = new DOMPoint(m.x, m.y).matrixTransform(svg.getScreenCTM()!);
    const b = new DOMPoint(m.x, m.y + 80).matrixTransform(svg.getScreenCTM()!);
    return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
  }, unit);
  await page.mouse.move(from.a.x, from.a.y);
  await page.mouse.down();
  await page.mouse.move(from.b.x, from.b.y, { steps: 8 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(500);
  // the drop staged the move: the board's unit-move panel (End This Unit's Move) is up, nothing confirmed yet
  const um = page.locator('#board-host #unit-move[data-staged]');
  check((await um.count()) === 1 && Number(await um.getAttribute('data-staged')) > 0 && (await page.locator('#board-host #end-unit-move').count()) === 1, `${name}: the drop staged the move (the unit-move panel with End This Unit's Move is shown)`);
  await page.screenshot({ path: join(out, `reroll-${name}-2b-staged.png`) });
  // End Movement: the HUD's phase-bar End button (the board leaves END_* to the host's HUD), then its confirm if one opens
  const end = page.locator('#phase-actions button[data-action-type="END_MOVEMENT"], button.uk-end:not([disabled])').first();
  if (await end.count()) await end.click({ timeout: 5000 }).catch(() => undefined);
  await page.waitForTimeout(500);
  const sure = page.locator('.uk-hud-prompt .uk-prompt button.uk-primary:not([disabled])').first();
  if ((await room(page))?.log?.every((l: string) => !/END_MOVEMENT/.test(l)) && (await sure.count())) {
    say(`End Movement confirm: "${String(await sure.textContent().catch(() => '')).trim()}"`);
    await sure.click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
  const r4 = await room(page);
  check((r4?.log ?? []).some((l) => /END_MOVEMENT/.test(l)), `${name}: the advance goes on (unit dragged) and End Movement is accepted (${JSON.stringify(r4?.log)}, phase ${r4?.phase})`);
  await page.screenshot({ path: join(out, `reroll-${name}-3-played-on.png`) });
  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 } });
  await run('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
