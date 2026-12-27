// The key screens of the three web apps, shared by url-inventory.mjs (which URLs each one requests)
// and parity-shots.mjs (what each one looks like), Phase 0 S2.
//
// Each screen: { name, app, device, path, prepare(page, base), shotOf? }. `device` is a Playwright context
// option set with deviceScaleFactor 1, a fixed colour scheme and reduced motion, so two runs of the
// same build draw the same pixels. `prepare` drives the page from `path` to the state to record and
// resolves when it is settled. `shotOf` (a selector) limits the parity screenshot to that element, for a
// screen whose other parts differ from the legacy release on purpose. Inputs come from the committed test fixtures, never the network.
//
// S6/S7 (parity job) may add screens; a screen's name is its identity across runs, so rename only
// with care.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './harness.mjs';

const fixture = (name) => readFileSync(join(REPO_ROOT, 'web', 'apps', 'calc', 'fixtures', name), 'utf8');

const PHONE = { viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: 'dark' };
const TABLET = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: true, colorScheme: 'dark' };
const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light' };
export const DEVICES = { PHONE, TABLET, DESKTOP };

/** Let the page finish: no network for a moment, fonts loaded, two frames drawn. */
export async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

const builderReady = (page) => page.waitForSelector('.topbar', { timeout: 60000 });
const calcReady = (page) => page.waitForFunction(() => window.__calc?.atkArmy?.(), null, { timeout: 60000 });
const terrainReady = (page) => page.waitForFunction(() => window.__terrain?.S, null, { timeout: 60000 });

/** Calc with the default attacker (A) and the 1000-point Orks list as B. */
async function calcTwoArmies(page) {
  await calcReady(page);
  await page.fill('textarea[data-side="B"]', fixture('gw-orks-1000.txt'));
  await page.click('button[data-action="parse"][data-side="B"]');
  await page.waitForFunction(() => window.__calc.state.armies?.B?.units?.length > 0, null, { timeout: 60000 });
}

export const SCREENS = [
  // ---- army builder (/)
  { name: 'builder-home-desktop', app: 'builder', device: DESKTOP, path: '/', prepare: builderReady },
  // Top bar only: since 1.236.1 the one-column layout below it is intentionally not the legacy one (the page grows
  // with its content, validation is one line above the list). apps/builder/e2e/e2e-phone-import.mjs covers that part.
  { name: 'builder-home-phone', app: 'builder', device: PHONE, path: '/', prepare: builderReady, shotOf: '.topbar' },
  {
    name: 'builder-orks-desktop', app: 'builder', device: DESKTOP, path: '/',
    prepare: async (page) => {
      await builderReady(page);
      await page.locator('.topbar-config select').first().selectOption('orks');
      await page.locator('.topbar-config select').nth(1).selectOption('war-horde');
    },
  },
  // ---- Combat Calc (/calc/)
  { name: 'calc-armies-phone', app: 'calc', device: PHONE, path: '/calc/', prepare: calcReady },
  { name: 'calc-two-armies-phone', app: 'calc', device: PHONE, path: '/calc/', prepare: calcTwoArmies },
  {
    // ?board=legacy: the Board that is meant to match the legacy release, the calc's own board (boardview.mjs BOARD_UI).
    // Since wave 11 the calc's default Board is @w40k/board's BoardUI (one board, P5): an intended new look, covered by
    // the calc e2e, not by this legacy parity (the legacy app ignores the parameter).
    name: 'calc-board-tablet', app: 'calc', device: TABLET, path: '/calc/?board=legacy',
    prepare: async (page) => {
      await calcTwoArmies(page);
      await page.click('button[data-action="view"][data-value="board"]');
      await page.waitForSelector('#board-svg', { timeout: 60000 });
    },
  },
  // ---- Terrain Setup (/terrain/)
  { name: 'terrain-home-phone', app: 'terrain', device: PHONE, path: '/terrain/', prepare: terrainReady },
  { name: 'terrain-layouts-phone', app: 'terrain', device: PHONE, path: '/terrain/#/take-and-hold/disruption', prepare: terrainReady },
  { name: 'terrain-setup-tablet', app: 'terrain', device: TABLET, path: '/terrain/#/take-and-hold/disruption/B', prepare: terrainReady },
  { name: 'terrain-setup-desktop', app: 'terrain', device: DESKTOP, path: '/terrain/#/take-and-hold/disruption/B', prepare: terrainReady },
];

/** Context options for a screen: its device, reduced motion, service workers as given. */
export function contextFor(screen, { serviceWorkers = 'block' } = {}) {
  return { ...screen.device, reducedMotion: 'reduce', serviceWorkers };
}

/** Pick screens by comma-separated names or app ids ('calc,terrain-home-phone'); empty = all. */
export function pickScreens(filter) {
  if (!filter) return SCREENS;
  const want = new Set(filter.split(',').map(s => s.trim()).filter(Boolean));
  const out = SCREENS.filter(s => want.has(s.name) || want.has(s.app));
  const known = new Set(SCREENS.flatMap(s => [s.name, s.app]));
  const unknown = [...want].filter(w => !known.has(w));
  if (unknown.length) throw new Error(`unknown screen(s) ${unknown.join(', ')} (known: ${SCREENS.map(s => s.name).join(', ')})`);
  return out;
}
