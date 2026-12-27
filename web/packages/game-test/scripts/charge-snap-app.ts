// G4 / G5 in the REAL game app (web/apps/game at /game/, built and served by startAppServer): a successful
// multi-model charge made with the board's Snap to Contact is accepted, every model ends legally (the phase took the
// move), the unit stays in coherency, and the move carries the 11e targets it ends engaged with.
// Scenario charge_declare_roll (fixture audit_372_charge_modifier, Charge phase, P2 Orks): Boyz E (with +2 to charge)
// declares on the Shield-Captain and rolls, as the scenario does (its dispatch steps, through the app's test API);
// the Snap to Contact press is a real click on the board panel's button.
//
//   node packages/game-test/scripts/charge-snap-app.ts [--device desktop|phone]   (both by default)
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): Dict;
  dispatch(a: Dict): { success: boolean; error?: string };
  availableActions(): Array<{ type: string; actor_unit_id?: string }>;
  pendingWindow(): { player: number; window_id: string } | null;
}

const WEB = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const OUT = join(WEB, 'test-results', 'game');
const EVIDENCE = resolve(WEB, '..', '.llm', 'evidence', 'charge-snap');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const PARITY = resolve(WEB, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(PARITY, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const which = arg('device', 'both');
let fails = 0;
const check = (ok: boolean, what: string): void => {
  if (!ok) fails++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
};

const UNIT = 'U_BOYZ_E';
const TARGET = 'U_SHIELD_CAPTAIN_A';
const server = await startAppServer();
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${server.url}?scenario=charge_declare_roll`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    // hot-seat: the charging player (P2) takes the device (the handoff cover's button)
    const handoff = async (): Promise<void> => {
      for (let i = 0; i < 3 && (await page.locator('#handoff button').count()); i++) {
        if (!(await page.locator('#handoff button').first().isVisible().catch(() => false))) break;
        await page.locator('#handoff button').first().click();
        await page.waitForTimeout(400);
      }
    };
    await handoff();
    const tokenAt = (u: string): Promise<{ x: number; y: number } | null> =>
      page.evaluate((id: string) => {
        const m = document.querySelector(`#board-host svg g.unit[data-unit="${id}"] g.model:not(.dead)`);
        if (!m) return null;
        m.scrollIntoView({ block: 'center', inline: 'center' });
        const r = m.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, u);
    const clickToken = async (u: string): Promise<void> => {
      const p = await tokenAt(u);
      if (p) await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
    };
    // parity #1: the charger, then its charge target, picked with real clicks: the picked target is outlined yellow (chosen)
    await clickToken(UNIT);
    const strokeOf = (sel: string): Promise<string> => page.evaluate((q: string) => { const e = document.querySelector(q); if (!e) return 'none'; const c = getComputedStyle(e); return `${c.stroke} ${c.strokeWidth}`; }, sel);
    const pickedBefore = await strokeOf(`#board-host svg g.unit[data-unit="${TARGET}"] .model > :first-child`);
    await clickToken(TARGET);
    const picked = await strokeOf(`#board-host svg g.unit.chosen[data-unit="${TARGET}"] .model > :first-child`);
    check(picked.startsWith('rgb(255, 255, 0)') && picked !== pickedBefore, `${dev}: #1 the picked charge target is outlined yellow (${pickedBefore} -> ${picked})`);
    await page.screenshot({ path: join(OUT, `charge-picked-target-${dev}.png`) });
    copyFileSync(join(OUT, `charge-picked-target-${dev}.png`), join(PARITY, `1-picked-target-yellow-${dev}.png`));
    // declare with the panel's button (a real click), then the roll and the Command Re-roll decision through the test API
    const declare = page.locator('button[data-ui="declare-charge"]').first();
    if (!(await declare.isVisible().catch(() => false))) {
      const tab = page.locator('button', { hasText: /^Controls$/ }).first();
      if ((await tab.count()) && (await tab.isVisible().catch(() => false))) await tab.click();
      await page.waitForTimeout(200);
    }
    const declareShown = await declare.isVisible().catch(() => false);
    if (declareShown) await declare.click();
    await page.waitForTimeout(400);
    const rolled = await page.evaluate(([u, t]) => {
      const g = (window as unknown as { __game: GameApi }).__game;
      const pend = (): boolean => Object.keys((g.getState() as { phase_state?: { charge?: { pending_charges?: Dict } } }).phase_state?.charge?.pending_charges ?? {}).includes(u);
      const byClick = pend();
      const d = byClick ? { success: true } : g.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: u, payload: { target_unit_ids: [t] } });
      for (let i = 0; i < 4; i++) { const w = g.pendingWindow(); if (!w) break; g.dispatch({ type: 'DECLINE_WINDOW', player: w.player, window_id: w.window_id }); }
      const r = g.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: u });
      const dec = g.availableActions().find((a) => a.type === 'DECLINE_COMMAND_REROLL');
      if (dec) g.dispatch(dec as Dict);
      const st = g.getState() as { phase_state?: { charge?: { pending_charges?: { [k: string]: { distance?: number } } } }; units: { [k: string]: { models: Array<{ alive?: boolean }> } } };
      return { byClick, declared: d.success, rolled: r.success, distance: Number(st.phase_state?.charge?.pending_charges?.[u]?.distance ?? 0), models: st.units[u].models.filter((m) => m.alive !== false).length };
    }, [UNIT, TARGET]);
    check(declareShown && rolled.byClick, `${dev}: the panel's Declare Charge button declared ${UNIT} on the picked ${TARGET}`);
    check(rolled.declared && rolled.rolled && rolled.distance > 0 && rolled.models > 1, `${dev}: ${UNIT} (${rolled.models} models) declared on ${TARGET} and rolled ${rolled.distance}"`);
    await handoff();
    // select the charger on the board (a real click on its token) so the panel offers Snap to Contact
    await clickToken(UNIT);
    // phone: the board's control panel may sit behind a tab
    if (!(await page.locator('button[data-ui="snap-contact"]').isVisible().catch(() => false))) {
      const tab = page.locator('button', { hasText: /^Controls$/ }).first();
      if ((await tab.count()) && (await tab.isVisible().catch(() => false))) await tab.click();
      await page.waitForTimeout(200);
    }
    const snap = page.locator('button[data-ui="snap-contact"]').first();
    check(await snap.isVisible().catch(() => false), `${dev}: the board panel offers Snap to Contact`);
    await page.screenshot({ path: join(OUT, `charge-snap-before-${dev}.png`) });
    await snap.click();
    await page.waitForTimeout(300);
    // ChargeController's staged charge (AI2 gap 10): Snap places the models, Confirm Charge Moves makes the move
    const confirm = page.locator('button[data-ui="charge-confirm"]').first();
    const stagedOk = await page.evaluate(() => (document.querySelector('#board-host svg g.ghost.charge-stage')?.getAttribute('data-valid') ?? '') === 'true');
    const confirmOn = await confirm.isEnabled().catch(() => false);
    check(stagedOk && confirmOn, `${dev}: Snap to Contact stages the charge (green ghosts) and enables Confirm Charge Moves`);
    await page.screenshot({ path: join(OUT, `charge-snap-staged-${dev}.png`) });
    if (confirmOn) await confirm.click();
    await page.waitForTimeout(800);
    const after = await page.evaluate(([u, t]) => {
      const g = (window as unknown as { __game: GameApi }).__game;
      const st = g.getState() as { units: { [k: string]: { flags?: { charged_this_turn?: boolean }; models: Array<{ id: string; alive?: boolean; base_mm?: number; position?: { x: number; y: number } }> } }; phase_state?: { charge?: { pending_charges?: Dict; units_that_charged?: string[] } } };
      // the Attached unit: the bodyguard and its attached CHARACTERs (they charge as one unit, 19.03)
      const listed = ((st.units[u] as { attachment_data?: { attached_characters?: string[] } }).attachment_data?.attached_characters ?? []).map(String);
      const chars = [...new Set([...listed, ...Object.keys(st.units).filter((id) => (st.units[id] as { attached_to?: string | null }).attached_to === u)])];
      const ms = [u, ...chars].flatMap((id) => st.units[id].models.filter((m) => m.alive !== false && m.position));
      const r = (m: { base_mm?: number }): number => (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
      const gap = (a: (typeof ms)[number], b: (typeof ms)[number]): number => Math.hypot(a.position!.x - b.position!.x, a.position!.y - b.position!.y) - r(a) - r(b);
      // 11e unit coherency (03.03): within 2" of another model AND within 9" of every other model
      const lonely = ms.filter((a) => !ms.some((b) => b !== a && gap(a, b) <= 80 + 0.5) || ms.some((b) => b !== a && gap(a, b) > 360 + 0.5)).map((m) => m.id);
      const tgt = st.units[t].models.filter((m) => m.alive !== false && m.position);
      const engaged = ms.filter((a) => tgt.some((b) => gap(a, b) <= 40 + 0.5)).length;
      const textOf = (sel: string): string => document.querySelector(sel)?.textContent ?? '';
      return { charged: st.units[u].flags?.charged_this_turn === true, pending: Object.keys(st.phase_state?.charge?.pending_charges ?? {}).includes(u), lonely, engaged, models: ms.length, chars: chars.length, note: textOf('#charge-note'), error: textOf('#error') };
    }, [UNIT, TARGET]);
    check(after.charged && !after.pending, `${dev}: the snap was accepted — ${UNIT} has charged (${after.note || after.error})`);
    check(after.lonely.length === 0, `${dev}: the Attached unit is in coherency (${after.models} models, ${after.chars} attached character(s)${after.lonely.length ? `; out: ${after.lonely.join(',')}` : ''})`);
    check(after.engaged > 0, `${dev}: ${after.engaged} model(s) ended engaged with ${TARGET}`);
    // ChargeController Skip Charge after the roll (Y1 / AI4: a roll no legal move can use must be given up): reload,
    // declare + roll as above through the API, then a real click on the board panel's Skip Charge
    await page.goto(`${server.url}?scenario=charge_declare_roll`);
    await page.waitForFunction(() => document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    await handoff();
    const pos0 = await page.evaluate(([u, t]) => {
      const g = (window as unknown as { __game: GameApi }).__game;
      g.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: u, payload: { target_unit_ids: [t] } });
      for (let i = 0; i < 4; i++) { const w = g.pendingWindow(); if (!w) break; g.dispatch({ type: 'DECLINE_WINDOW', player: w.player, window_id: w.window_id }); }
      g.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: u });
      const dec = g.availableActions().find((a) => a.type === 'DECLINE_COMMAND_REROLL');
      if (dec) g.dispatch(dec as Dict);
      return JSON.stringify((g.getState() as { units: { [k: string]: { models: Array<{ position?: unknown }> } } }).units[u].models.map((m) => m.position));
    }, [UNIT, TARGET]);
    await handoff();
    await clickToken(UNIT);
    const skip = page.locator('button[data-ui="skip-charge"]').first();
    if (!(await skip.isVisible().catch(() => false))) {
      const tab = page.locator('button', { hasText: /^Controls$/ }).first();
      if ((await tab.count()) && (await tab.isVisible().catch(() => false))) await tab.click();
      await page.waitForTimeout(200);
    }
    const skipShown = await skip.isVisible().catch(() => false);
    if (skipShown) await skip.click();
    await page.waitForTimeout(500);
    const skipped = await page.evaluate((u: string) => {
      const st = (window as unknown as { __game: GameApi }).__game.getState() as { units: { [k: string]: { flags?: { charged_this_turn?: boolean }; models: Array<{ position?: unknown }> } }; phase_state?: { charge?: { completed_charges?: string[]; pending_charges?: Dict } } };
      return { done: (st.phase_state?.charge?.completed_charges ?? []).includes(u), pending: Object.keys(st.phase_state?.charge?.pending_charges ?? {}).includes(u), charged: st.units[u].flags?.charged_this_turn === true, pos: JSON.stringify(st.units[u].models.map((m) => m.position)) };
    }, UNIT);
    check(skipShown && skipped.done && !skipped.pending && !skipped.charged && skipped.pos === pos0, `${dev}: after the roll, the panel's Skip Charge gives the charge up (SKIP_CHARGE: no move, no charge, the unit done)`);
    check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
    // frame the charge
    const box = await page.evaluate((u: string) => { const g = document.querySelector(`#board-host svg g.unit[data-unit="${u}"]`)!; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); const pad = Math.max(r.width, r.height) * 0.8 + 30; return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: Math.min(r.width + 2 * pad, 1200), height: Math.min(r.height + 2 * pad, 900) }; }, UNIT);
    await page.screenshot({ path: join(OUT, `charge-snap-after-${dev}.png`) });
    await page.screenshot({ path: join(OUT, `charge-snap-zoom-${dev}.png`), clip: box });
    for (const f of [`charge-snap-before-${dev}`, `charge-snap-after-${dev}`, `charge-snap-zoom-${dev}`]) copyFileSync(join(OUT, `${f}.png`), join(EVIDENCE, `${f}.png`));
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
