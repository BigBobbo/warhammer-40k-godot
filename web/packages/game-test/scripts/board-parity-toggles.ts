// Board parity #12 (the player toggles, @w40k/board toggles.ts) in the REAL game app (web/apps/game at /game/, built
// and served by game-test's startAppServer), desktop + phone. Scenario T10_threat_overlay (Godot's own threat-view
// scenario: fixture co_pretrigger, FIGHT, P2 Orks active; Kaptin Badrukk's Ded Glowy Ammo (Aura); 8 P1 units on the table).
//   A  aura rings (Main.gd:15451-15526 + RangeCircle.gd)      G  1" grid (Main.gd:15531-15583)
//   Tab held: the threat view (ThreatOverlay.gd:240-660); in the Shooting phase a Tab tap still cycles the shooter
//   X held: the LoS probe at the cursor (LineOfSightManager + LineOfSightVisual.gd:40-165)
//   cover shields: Settings > Visual > Terrain Cover Labels (TerrainCoverOverlay.gd:100-220), set through the board UI
//
//   node packages/game-test/scripts/board-parity-toggles.ts [--device desktop|phone]   (both by default)
// Screenshots: web/test-results/board/game-app-12-*.png, copied to .llm/evidence/board-parity/12-*-{desktop,phone}.png.
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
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
    // the boot record of Godot's T10_threat_overlay (fixture, phase), served to the app by this script: game-test's
    // scenarios/ folder holds only the scenarios its own e2e runs end to end
    await page.route('**/scenarios/T10_threat_overlay.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 'T10_threat_overlay', fixture: 'co_pretrigger', transition_to_phase: 8, ported_from: '40k/tests/scenarios/visual/T10_threat_overlay.json' }) }));
    await page.goto(`${server.url}?scenario=T10_threat_overlay`);
    await page.waitForFunction(() => document.getElementById('app')?.dataset.ready === 'true' || document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    // hot-seat handoff: P2 is active, so the "Pass the device" cover is up — take the device as Player 2 (a real click)
    const handoff = page.getByRole('button', { name: /I'm Player 2/ });
    if (await handoff.count()) await handoff.first().click();
    check((await handoff.count()) === 0, `${dev}: the device is handed to Player 2 (the active player, Godot T10's viewer)`);
    const shot = async (name: string): Promise<void> => {
      await page.screenshot({ path: join(OUT, `game-app-12-${name}-${dev}.png`) });
      copyFileSync(join(OUT, `game-app-12-${name}-${dev}.png`), join(EVIDENCE, `12-${name}-${dev}.png`));
    };
    const svg = '#board-host svg';
    const centre = await page.evaluate(() => {
      const el = document.querySelector('#board-host svg')!;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth, vh = window.innerHeight;
      return { x: Math.min(r.left + r.width / 2, vw / 2), y: Math.min(Math.max(r.top + 40, r.top + r.height / 2), vh / 2) };
    });
    await page.mouse.move(centre.x, centre.y);
    // A
    await page.keyboard.press('a');
    const auras = await page.locator(`${svg} g.aura-rings g.aura-ring`).evaluateAll((gs) => gs.map((g) => `${g.getAttribute('data-ability')} ${g.getAttribute('data-inches')}"`));
    check(auras.length > 0, `${dev}: A shows the aura rings (${auras.join(', ')})`);
    await shot('aura');
    await page.keyboard.press('a');
    check((await page.locator(`${svg} g.aura-rings`).count()) === 0, `${dev}: A again hides them`);
    // G
    await page.keyboard.press('g');
    check((await page.locator(`${svg} g.tactical-grid line`).count()) === 106, `${dev}: G shows the 1" grid`);
    await shot('grid');
    await page.keyboard.press('g');
    // Tab held: the threat view (T10_threat_overlay: P2 views, 2 rings x 8 P1 units on the table = 16)
    await page.keyboard.down('Tab');
    await page.waitForSelector(`${svg} g.threat-overlay`, { timeout: 3000 }).catch(() => undefined);
    const rings = Number((await page.locator(`${svg} g.threat-overlay`).getAttribute('data-rings').catch(() => '0')) ?? 0);
    const viewer = await page.locator(`${svg} g.threat-overlay`).getAttribute('data-viewer').catch(() => null);
    check(rings === 16 && viewer === '2', `${dev}: Tab held shows the threat view for P${viewer}: ${rings} rings (Godot T10: 2 x 8 enemy units = 16)`);
    await shot('threat');
    await page.keyboard.up('Tab');
    check((await page.locator(`${svg} g.threat-overlay`).count()) === 0, `${dev}: Tab released, the threat view goes`);
    // X: the LoS probe at the cursor — just beside a model (the first P2 token on screen)
    const near = await page.evaluate(() => {
      const m = document.querySelector('#board-host svg g.unit g.model:not(.dead)')!;
      m.scrollIntoView({ block: 'center', inline: 'center' });
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width + 12, y: r.y + r.height / 2 };
    });
    await page.mouse.move(near.x, near.y, { steps: 3 });
    await page.keyboard.down('x');
    const vis = Number((await page.locator(`${svg} g.los-probe`).getAttribute('data-visible').catch(() => '-1')) ?? -1);
    check(vis > 0 && (await page.locator(`${svg} g.los-probe g.probe-line`).count()) === vis && (await page.locator(`${svg} g.los-probe g.probe-target`).count()) === 1, `${dev}: X held probes the cursor (${vis} model(s) see it)`);
    await shot('los-probe');
    await page.keyboard.up('x');
    check((await page.locator(`${svg} g.los-probe`).count()) === 0, `${dev}: X released, the probe goes`);
    // cover shields: the setting, through the mounted board UI
    await page.evaluate(() => (window as unknown as { __game: { play: { mounted: { ui: { setCoverLabels(on: boolean): void } } } } }).__game.play.mounted.ui.setCoverLabels(true));
    const shields = await page.locator(`${svg} g.cover-shields g.cover-shield`).count();
    check(shields > 0, `${dev}: Terrain Cover Labels on -> ${shields} cover shields`);
    await shot('cover');
    check(errors.length === 0, `${dev}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
