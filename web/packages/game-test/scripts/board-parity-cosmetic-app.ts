// Board parity #13 (cosmetic) in the REAL game app (web/apps/game, built and served by startAppServer):
//   #4  TokenVisual T15 unit-type silhouettes: every live token carries its category glyph, tinted with the base
//       fill's contrast colour (FactionPalettes.get_contrast_text_color), white on the dark faction fills;
//   #31 Main._setup_board_border's gothic border;
//   #34 TerrainVisual's scatter props (crates / sandbags in the ruins, Godot's seeded positions);
//   #29 BoardVisual's default grass surface: the battlefield is filled with the tiled grass texture, the 6" grid in
//       Godot's green and the wood / gold frame drawn over it.
// (#33 terrain walls: only legacy saves carry walls, and the app's scenarios load the 11e layouts, which have none;
// the board demo's e2e checks them on save audit_383_battleshock_shoot.)
// Scenario charge_declare_roll (fixture audit_372_charge_modifier: Orks with vehicles, walkers, characters and
// mounted units, Custodes): the board as it loads.
//
//   node packages/game-test/scripts/board-parity-cosmetic-app.ts [--device desktop|phone]   (both by default)
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: unknown };
interface GameApi {
  getState(): Dict;
}

const WEB = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const OUT = join(WEB, 'test-results', 'game');
const PARITY = resolve(WEB, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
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
    await page.waitForFunction(() => document.querySelector('[data-ready="true"]') !== null, null, { timeout: 90000 });
    await page.waitForSelector('#board-host svg g.unit g.model', { timeout: 60000 });
    // hot-seat: the active player takes the device (the handoff cover dims the board until then)
    for (let i = 0; i < 3 && (await page.locator('#handoff button').first().isVisible().catch(() => false)); i++) {
      await page.locator('#handoff button').first().click();
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const st = (window as unknown as { __game: GameApi }).__game.getState() as { units: { [k: string]: { meta?: { keywords?: string[] }; models: Array<{ alive?: boolean; position?: unknown }> } } };
      const svg = document.querySelector('#board-host svg')!;
      // the live models the board draws (a unit in reserves keeps stale positions but is not on the table)
      const live = svg.querySelectorAll('g.model:not(.dead)').length;
      const uses = [...svg.querySelectorAll('g.model:not(.dead) use.silhouette')];
      const cats = [...new Set(uses.map((u) => u.getAttribute('data-silhouette')))].sort();
      // each glyph's 64 x 64 box is 2 * 0.66 of the token's radius across (the base's smaller extent / 2), and it paints
      const sized = uses.every((u) => {
        const w = Number(u.getAttribute('width'));
        const base = (u.parentElement!.firstElementChild as SVGGraphicsElement).getBBox();
        const r = Math.min(base.width, base.height) / 2;
        return Math.abs(w - 2 * 0.66 * r) < 0.1 && (u as SVGGraphicsElement).getBBox().width > 0;
      });
      const tints = [...new Set(uses.map((u) => getComputedStyle(u).color))];
      const keyword = (k: string): string[] => Object.entries(st.units).filter(([, u]) => (u.meta?.keywords ?? []).includes(k) && u.models.some((m) => m.alive !== false && m.position)).map(([id]) => id);
      const tankOf = keyword('VEHICLE').filter((id) => !(st.units[id].meta?.keywords ?? []).some((k) => ['WALKER', 'AIRCRAFT', 'MOUNTED', 'CAVALRY'].includes(k)));
      const tankGlyph = tankOf.filter((id) => svg.querySelector(`g.unit[data-unit="${id}"] g.model`)).every((id) => svg.querySelector(`g.unit[data-unit="${id}"] use.silhouette`)?.getAttribute('data-silhouette') === 'tank');
      const field = svg.querySelector('rect.battlefield');
      const grid = svg.querySelector('g.grid');
      return {
        live,
        uses: uses.length,
        cats,
        sized,
        tints,
        tankGlyph: tankOf.length > 0 && tankGlyph,
        tanks: tankOf.length,
        surface: field?.getAttribute('data-surface') ?? '',
        fill: field?.getAttribute('fill') ?? '',
        pattern: svg.querySelector('pattern#w40k-grass image') !== null,
        grid: grid ? `${grid.getAttribute('stroke')} ${grid.getAttribute('stroke-opacity')}` : '',
        frame: svg.querySelectorAll('g.board-frame rect').length,
        gothic: svg.querySelectorAll('g.gothic-border line').length,
        // #34: TerrainVisual's scatter on every ruins piece (clampi(area / 6, 3, 8) props, inside its footprint, under the walls)
        scatter: (() => {
          const st2 = (window as unknown as { __game: GameApi }).__game.getState() as { board?: { terrain_features?: Array<{ id: string; type: string; size: { x: number; y: number } }> } };
          const ruins = (st2.board?.terrain_features ?? []).filter((t) => t.type === 'ruins');
          const bad = ruins.filter((t) => {
            const want = Math.max(3, Math.min(8, Math.trunc(((t.size.x / 40) * (t.size.y / 40)) / 6)));
            const got = svg.querySelectorAll(`g.terrain-scatter[data-terrain="${t.id}"] image.scatter-prop`).length;
            return got > want || got === 0;
          });
          const g = svg.querySelector('g.terrain-scatter');
          const order = g ? !!(g.compareDocumentPosition(svg.querySelector('g.terrain polygon.terrain-piece')!) & Node.DOCUMENT_POSITION_PRECEDING) : false;
          return { ruins: ruins.length, groups: svg.querySelectorAll('g.terrain-scatter').length, props: svg.querySelectorAll('image.scatter-prop').length, bad: bad.length, overFills: order };
        })(),
      };
    });
    check(r.uses === r.live && r.live > 0, `${dev}: #4 every live token carries a silhouette (${r.uses}/${r.live}: ${r.cats.join(', ')})`);
    check(r.cats.length >= 4, `${dev}: #4 the unit types get their own glyphs (${r.cats.length} categories)`);
    check(r.sized, `${dev}: #4 each glyph is 2 x 0.66 x the token radius across (TokenVisual.T15_GLYPH_SCALE)`);
    check(r.tints.length > 0 && r.tints.every((t) => t === 'rgb(242, 242, 242)' || t === 'rgb(13, 13, 13)'), `${dev}: #4 the glyphs take the base's contrast colour (${r.tints.join(' / ')})`);
    check(r.tankGlyph, `${dev}: #4 the ${r.tanks} VEHICLE unit(s) without a WALKER / AIRCRAFT / MOUNTED keyword show the tank glyph`);
    check(r.surface === 'grass' && r.fill === 'url(#w40k-grass)' && r.pattern, `${dev}: #29 the battlefield is the grass texture (${r.fill})`);
    check(r.grid === 'rgb(51,115,51) 0.2' && r.frame === 2, `${dev}: #29 Godot's grid colour (${r.grid}) and the wood + gold frame (${r.frame} rects)`);
    check(r.gothic === 24, `${dev}: #31 the gothic border: edges, corner brackets and midpoint ticks (${r.gothic} lines)`);
    check(r.scatter.ruins > 0 && r.scatter.groups === r.scatter.ruins && r.scatter.bad === 0 && r.scatter.overFills, `${dev}: #34 every ruin carries its scatter props over its fill (${r.scatter.props} props on ${r.scatter.groups} ruins)`);
    check(errors.length === 0, `${dev}: no page errors (${errors.join(' | ')})`);
    await page.screenshot({ path: join(OUT, `cosmetic-board-${dev}.png`) });
    // the Ork corner, close up: the glyphs and the grass under them
    const box = await page.evaluate(() => {
      const g = document.querySelector('#board-host svg g.unit:has(use[data-silhouette="tank"])');
      if (!g) return null;
      g.scrollIntoView({ block: 'center', inline: 'center' });
      const b = g.getBoundingClientRect();
      return { x: Math.max(0, b.x - 140), y: Math.max(0, b.y - 160), width: Math.min(560, window.innerWidth - Math.max(0, b.x - 140)), height: 380 };
    });
    if (box) await page.screenshot({ path: join(OUT, `cosmetic-zoom-${dev}.png`), clip: box });
    copyFileSync(join(OUT, `cosmetic-board-${dev}.png`), join(PARITY, `13-silhouettes-grass-board-${dev}.png`));
    if (box) copyFileSync(join(OUT, `cosmetic-zoom-${dev}.png`), join(PARITY, `13-silhouettes-grass-zoom-${dev}.png`));

  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(fails ? `FAILED: ${fails}\n` : 'ALL PASS\n');
process.exit(fails ? 1 : 0);
