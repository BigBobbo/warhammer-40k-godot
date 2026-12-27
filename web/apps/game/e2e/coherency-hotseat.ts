// G1 (03.03 end-of-turn coherency removal, hot-seat): the game app on scenario coherency_removal_hotseat
// (ork11e_orks_active, P1's Scoring phase; TEST SETUP: a Nobz model of P1 and a Custodian Guard model of P2 10"
// from their units). The active player presses End Turn: ONE "Out of Coherency — Remove Models (03.03)" dialog
// lists both players' units ("<unit> (Player N)" rows, Godot ScoringController not networked); the active seat
// removes the model of each unit (no hand-over to P2 for it), then the turn ends (P2's Command phase).
//   node apps/game/e2e/coherency-hotseat.ts   (screenshots: web/test-results/game/coherency-hotseat-*.png)
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped page globals
type Dict = { [key: string]: any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Playwright types are not a dependency here
type Page = any;
type Win = { __game?: { play?: { local?: { room?: { currentSeq: number; openDecisions(): Array<{ kind: string; player: number; data: Dict }>; waitingOn(): number; state: Dict; log: Array<{ seq: number; by: number; action: Dict }> } } } } };

const web = new URL('../../../', import.meta.url).pathname;
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

interface RoomView {
  open: Array<{ kind: string; player: number; owners: number[] }>;
  waiting: number;
  phase: number;
  active: number;
  round: number;
  units: { [unit: string]: number };
  log: string[];
}
const room = (page: Page): Promise<RoomView | null> =>
  page.evaluate(() => {
    const r = (window as unknown as Win).__game?.play?.local?.room;
    if (!r) return null;
    return {
      open: r.openDecisions().map((d) => ({ kind: d.kind, player: d.player, owners: [...new Set(((d.data.pending ?? []) as Dict[]).map((e) => Number(e.player)))] })),
      waiting: r.waitingOn(),
      phase: Number(r.state.meta?.phase),
      active: Number(r.state.meta?.active_player),
      round: Number(r.state.meta?.battle_round),
      units: Object.fromEntries(['U_NOBZ_A', 'U_CUSTODIAN_GUARD_C'].map((u) => [u, ((r.state.units[u]?.models ?? []) as Dict[]).filter((m) => m.alive !== false).length])),
      log: r.log.slice(-6).map((e) => `#${e.seq} P${e.by} ${String(e.action.type)}`),
    };
  });
const promptText = async (page: Page): Promise<string> => String(await page.locator('.uk-hud-prompt').textContent().catch(() => '')).replace(/\s+/g, ' ').trim();

/** Click the prompt's first "Remove …" button in the row of `who` ("(Player N)"). */
async function removeFor(page: Page, who: string): Promise<boolean> {
  return page.evaluate((w: string) => {
    const root = document.querySelector('.uk-hud-prompt');
    if (!root) return false;
    let group = '';
    for (const el of Array.from(root.querySelectorAll('*'))) {
      const t = (el.textContent ?? '').trim();
      if (el.children.length === 0 && /\(Player \d\)$/.test(t)) group = t;
      if (el instanceof HTMLButtonElement && /^Remove /.test(t) && group.endsWith(w) && !el.disabled) {
        el.click();
        return true;
      }
    }
    return false;
  }, who);
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  const ctx = await pinned(browser.newContext(ctxOpts));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  page.on('console', (m: { type(): string; text(): string }) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.goto(`${srv.url}?scenario=coherency_removal_hotseat`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  const r0 = await room(page);
  check(r0?.phase === 11 && r0.active === 1, `${name}: P1's Scoring phase, hot-seat (phase ${r0?.phase}, active P${r0?.active})`);
  // End Turn (the HUD's phase-bar End button, then its confirm if one opens)
  await page.locator('button.uk-end:not([disabled])').first().click({ timeout: 10000 }).catch((e: unknown) => say(`end click: ${String(e).split('\n')[0]}`));
  await page.waitForTimeout(500);
  if (!/Out of Coherency/.test(await promptText(page))) {
    const sure = page.locator('.uk-hud-prompt .uk-prompt button.uk-primary:not([disabled])').first();
    if (await sure.count()) {
      say(`${name}: End Turn confirm "${String(await sure.textContent()).trim()}"`);
      await sure.click();
      await page.waitForTimeout(500);
    }
  }
  await page.waitForFunction(() => /Out of Coherency/.test(document.querySelector('.uk-hud-prompt')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => undefined);
  const r1 = await room(page);
  const text = await promptText(page);
  const coh = (r1?.open ?? []).filter((d) => d.kind === 'coherency_removal');
  check(coh.length === 1 && coh[0].player === 1 && JSON.stringify(coh[0].owners.sort()) === '[1,2]', `${name}: ONE coherency_removal decision, the active player's, listing both owners (${JSON.stringify(coh)})`);
  check(/Out of Coherency — Remove Models \(03\.03\)/.test(text) && /\(Player 1\)/.test(text) && /\(Player 2\)/.test(text), `${name}: one dialog with both players' rows ("${text.slice(0, 160)}")`);
  check(r1?.waiting === 1, `${name}: the game waits on the active player (no hand-over for the removals; waitingOn P${r1?.waiting})`);
  await page.screenshot({ path: join(out, `coherency-hotseat-${name}-1-dialog.png`) });
  // the active seat removes P2's out-of-coherency model, then its own
  check(await removeFor(page, '(Player 2)'), `${name}: the active seat clicks a removal in P2's row`);
  await page.waitForTimeout(600);
  const r2 = await room(page);
  check(r2?.units.U_CUSTODIAN_GUARD_C === 4 && (r2?.open ?? []).some((d) => d.kind === 'coherency_removal'), `${name}: P2's model removed by the active seat; the dialog stays for P1's unit (${JSON.stringify(r2?.units)}; ${JSON.stringify(r2?.log)})`);
  await page.screenshot({ path: join(out, `coherency-hotseat-${name}-2-after-p2-row.png`) });
  check(await removeFor(page, '(Player 1)'), `${name}: then a removal in P1's row`);
  await page.waitForTimeout(1200);
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  const r3 = await room(page);
  check(r3?.units.U_NOBZ_A === 4 && !(r3?.open ?? []).some((d) => d.kind === 'coherency_removal') && r3?.active === 2, `${name}: both removed, the turn ended (P${r3?.active} phase ${r3?.phase} round ${r3?.round}; ${JSON.stringify(r3?.log)})`);
  await page.screenshot({ path: join(out, `coherency-hotseat-${name}-3-next-turn.png`) });
  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 } });
  await run('phone', { ...devices['iPhone 13'] });
} finally {
  await browser.close();
  await srv.close();
}
const bad = results.filter((r) => !r.ok);
say(`${results.length - bad.length}/${results.length} passed; screenshots in ${out}`);
process.exit(bad.length ? 1 : 0);
