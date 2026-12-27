// AI1 audit row 13: the THREAT OVERLAY (Godot scripts/ThreatOverlay.gd, T10) in the REAL game app (web/apps/game at
// /game/, built and served by game-test's startAppServer), desktop + phone. Godot's own scenario T10_threat_overlay
// (40k/tests/scenarios/visual/T10_threat_overlay.json: fixture co_pretrigger, Shooting, P2 Orks active, 8 P1 units on
// the table). For every ENEMY unit of the viewer: its shooting reach (yellow, the longest ranged weapon + base extent,
// edge to edge) and its 12" charge reach (red, dashed), one union outline per unit, clipped to the battlefield.
//   desktop: Tab held -> the view (a Shooting-phase hold > 0.2 s; a tap still cycles the shooter), released -> gone.
//   phone: no Tab key — the board panel's touch row has Threat (WEB DEVIATION: Godot's phone toolbar has no button for
//     it): a tap shows the view and keeps it, a second tap hides it. The other keyboard-only tools on the same row
//     (Probe: a tap on the board moves it, Rings, Grid) are tapped too.
//
//   node packages/game-test/scripts/threat-overlay-app.ts [--device desktop|phone]   (both by default)
// Screenshots: web/test-results/board/game-app-threat-*.png, copied to .llm/evidence/board-parity/threat-*-{desktop,phone}.png.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import type { Page } from 'playwright';
import { startAppServer } from './host-server.ts';

const WEB = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const OUT = join(WEB, 'test-results', 'board');
const EVIDENCE = resolve(WEB, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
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

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the app's state, read in the page
const SVG = '#board-host svg';

/** The threat view as drawn: viewer, ring count, and per enemy unit the kinds it has. */
const threat = (page: Page): Promise<{ on: boolean; viewer: number; rings: number; units: Dict }> =>
  page.evaluate((sel: string) => {
    const g = document.querySelector(`${sel} g.threat-overlay`);
    const units: { [u: string]: string[] } = {};
    for (const r of g ? [...g.querySelectorAll('g.threat-ring')] : []) (units[r.getAttribute('data-unit') ?? ''] ??= []).push(`${r.getAttribute('data-kind')}:${r.getAttribute('data-inches')}`);
    return { on: !!g, viewer: Number(g?.getAttribute('data-viewer') ?? 0), rings: Number(g?.getAttribute('data-rings') ?? 0), units };
  }, SVG);

/** The viewer's enemy units on the table (the state's own answer). */
const enemiesOnTable = (page: Page, viewer: number): Promise<string[]> =>
  page.evaluate((v: number) => {
    const st = ((window as unknown as { __game: { getState(): Dict } }).__game.getState()) as Dict;
    return Object.keys(st.units).filter((u) => Number(st.units[u].owner) !== v && (st.units[u].models ?? []).some((m: Dict) => m.alive !== false && m.position)).sort();
  }, viewer);

const server = await startAppServer();
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const phone = dev === 'phone';
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    // the boot record of Godot's T10_threat_overlay (fixture, phase), served to the app by this script
    await page.route('**/scenarios/T10_threat_overlay.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 'T10_threat_overlay', fixture: 'co_pretrigger', transition_to_phase: 8, ported_from: '40k/tests/scenarios/visual/T10_threat_overlay.json' }) }));
    await page.goto(`${server.url}?scenario=T10_threat_overlay`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector(`${SVG} g.unit g.model`, { timeout: 60000 });
    // hot-seat handoff: P2 is active — take the device as Player 2 (Godot T10's viewer)
    const handoff = page.getByRole('button', { name: /I'm Player 2/ });
    if (await handoff.count()) await handoff.first().click();
    check((await handoff.count()) === 0, `${dev}: the device is handed to Player 2 (the active player, Godot T10's viewer)`);
    const shot = async (name: string): Promise<void> => {
      await page.screenshot({ path: join(OUT, `game-app-threat-${name}-${dev}.png`) });
      copyFileSync(join(OUT, `game-app-threat-${name}-${dev}.png`), join(EVIDENCE, `threat-${name}-${dev}.png`));
    };
    const enemies = await enemiesOnTable(page, 2);
    check(enemies.length === 8, `${dev}: P2's enemies on the table: ${enemies.length} P1 units (Godot T10: 8)`);
    const off = await threat(page);
    check(!off.on, `${dev}: the threat view is off by default (Godot: a permanent overlay is an anti-pattern)`);

    // the view, as each device turns it on
    const tapTool = async (id: string): Promise<void> => {
      // the board panel may sit behind the HUD's Controls tab on a phone
      if (!(await page.locator(`#touch-tools button[data-touch="${id}"]`).first().isVisible().catch(() => false))) {
        const tab = page.locator('button', { hasText: /^Controls$/ }).first();
        if ((await tab.count()) && (await tab.isVisible().catch(() => false))) await tab.tap();
        await page.waitForTimeout(200);
      }
      await page.locator(`#touch-tools button[data-touch="${id}"]`).first().tap();
      await page.waitForTimeout(250);
    };
    if (phone) {
      check((await page.locator('#touch-tools button[data-touch="threat"]').count()) === 1, `${dev}: the board panel's touch row has Threat (a phone has no Tab key)`);
      await tapTool('threat');
    } else {
      check((await page.locator('#touch-tools').count()) === 0, `${dev}: no touch row with a mouse: the view is Tab held, as Godot`);
      const c = await page.evaluate((sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, SVG);
      await page.mouse.move(c.x, c.y);
      await page.keyboard.down('Tab');
      await page.waitForSelector(`${SVG} g.threat-overlay`, { timeout: 3000 }).catch(() => undefined);
    }
    const on = await threat(page);
    const kinds = Object.values(on.units).flat();
    const allPairs = enemies.every((u) => (on.units[u] ?? []).some((k: string) => k.startsWith('charge:12')));
    const shooters = Object.keys(on.units).filter((u) => (on.units[u] as string[]).some((k) => k.startsWith('shoot:') && !k.endsWith(':0')));
    check(on.on && on.viewer === 2 && on.rings === 2 * enemies.length && Object.keys(on.units).sort().join() === enemies.join() && allPairs,
      `${dev}: ${phone ? 'Threat tapped' : 'Tab held'}: the threat view for P2 — ${on.rings} rings (2 x ${enemies.length} enemy units), a 12" charge ring for each; ${shooters.length} with a shooting ring (${kinds.filter((k) => k.startsWith('shoot:')).map((k) => k.split(':')[1] + '"').join(', ')})`);
    const geo = await page.evaluate((sel: string) => {
      const g = document.querySelector(`${sel} g.threat-overlay`);
      const shoot = g?.querySelector('g.threat-ring[data-kind="shoot"] polyline');
      const charge = g?.querySelector('g.threat-ring[data-kind="charge"] polyline');
      const unit = document.querySelector(`${sel} g.unit`);
      return { shootStroke: shoot?.getAttribute('stroke') ?? '', chargeDash: charge?.getAttribute('stroke-dasharray') ?? '', under: !!g && !!unit && !!(g.compareDocumentPosition(unit) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }, SVG);
    check(geo.chargeDash !== '' && geo.shootStroke !== '' && geo.under, `${dev}: shooting rings solid (${geo.shootStroke}), charge rings dashed (${geo.chargeDash}), the view drawn under the tokens`);
    await shot('on');
    if (phone) {
      check((await page.locator('#touch-tools button[data-touch="threat"]').getAttribute('aria-pressed')) === 'true', `${dev}: Threat stays pressed (a toggle: there is no key to hold)`);
      await tapTool('threat');
    } else {
      await page.keyboard.up('Tab');
    }
    check(!(await threat(page)).on, `${dev}: ${phone ? 'Threat tapped again' : 'Tab released'}: the view goes`);

    if (phone) {
      // the rest of the row's keyboard-only tools: Probe (a tap on the board moves it), Rings, Grid
      await tapTool('probe');
      const p0 = await page.locator(`${SVG} g.los-probe`).getAttribute('data-x').catch(() => null);
      const spot = await page.evaluate((sel: string) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        for (let fy = 0.3; fy < 0.7; fy += 0.04) for (let fx = 0.3; fx < 0.7; fx += 0.04) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          const el = document.elementFromPoint(x, y);
          if (el && el.closest(sel) && !el.closest('g.unit') && y < window.innerHeight - 10) return { x, y };
        }
        return null;
      }, SVG);
      const h0 = await page.evaluate(() => ((window as unknown as { __game: { getState(): Dict } }).__game.getState() as Dict).meta?.phase);
      if (spot) await page.touchscreen.tap(spot.x, spot.y);
      await page.waitForTimeout(250);
      const probe = await page.evaluate((sel: string) => { const g = document.querySelector(`${sel} g.los-probe`); return { x: g?.getAttribute('data-x') ?? null, vis: Number(g?.getAttribute('data-visible') ?? -1) }; }, SVG);
      const want = spot ? await page.evaluate(([sel, x, y]) => { const p = new DOMPoint(Number(x), Number(y)).matrixTransform((document.querySelector(String(sel)) as SVGSVGElement).getScreenCTM()!.inverse()); return Math.round(p.x); }, [SVG, spot.x, spot.y] as const) : -1;
      const h1 = await page.evaluate(() => ((window as unknown as { __game: { getState(): Dict } }).__game.getState() as Dict).meta?.phase);
      check(p0 !== null && probe.x !== null && Math.abs(Number(probe.x) - want) <= 1 && h0 === h1, `${dev}: Probe shows the LoS probe; a tap on the board moves it there (x ${p0} -> ${probe.x}; ${probe.vis} model(s) see it)`);
      await shot('probe');
      await tapTool('probe');
      check((await page.locator(`${SVG} g.los-probe`).count()) === 0, `${dev}: Probe again ends it`);
      await tapTool('rings');
      await tapTool('grid');
      const rg = { rings: await page.locator(`${SVG} g.aura-rings g.aura-ring`).count(), grid: await page.locator(`${SVG} g.tactical-grid`).count() };
      check(rg.rings > 0 && rg.grid === 1, `${dev}: Rings (${rg.rings} aura rings) and Grid by tap`);
      await tapTool('rings');
      await tapTool('grid');
      check((await page.locator(`${SVG} g.aura-rings, ${SVG} g.tactical-grid`).count()) === 0, `${dev}: tapped again, both go`);
    }
    check(errors.length === 0, `${dev}: no page errors (${errors.join(' | ')})`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
