// The game app's Godot panels mounted from ui-kit, by real clicks on desktop and iPhone 13 (production build):
//   1 Settings (main menu): Godot's SettingsMenu under the Online fields; a Visual change is saved at once and kept
//     across a reload; the Controls tab rebinds keys
//   2 New game > "Secondary Missions:" (MainMenu P2-85): P1 Fixed; Start is held and opens P1's
//     FixedMissionSelectionDialog; two picks -> "A + B"; the game starts with P1's two fixed missions active, and its
//     Battle Formations prompt fits the screen with Confirm in view
//   3 (a scenario game in its Movement phase for the in-game checks)
//   4 In the game: ⚙ opens the SettingsMenu over the board (Return to Main Menu, no Save / Load); Terrain Cover
//     Labels is stored
//   4b Hotkey help: Shift+/ or ? (the ? button on a phone) shows the shortcuts card, Esc closes it
//   5 Phone: the board frame does not cover the sheet's tab bar or the board panel's first line (Z2's overlap)
//   node apps/game/e2e/hud-extras.ts   (screenshots: web/test-results/game/hud-extras-*.png)
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

type Dict = { [k: string]: unknown };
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

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const ready = (page: Page) => page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
const stored = (page: Page): Promise<Dict> => page.evaluate(() => JSON.parse(localStorage.getItem('w40k-game:settings') ?? '{}'));
const takeHandoff = async (page: Page): Promise<void> => {
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
};

async function run(name: string, ctxOpts: Dict, phone: boolean): Promise<void> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.goto(srv.url);
  await ready(page);

  // ── 1 Settings screen ────────────────────────────────────────────────
  await page.click('#btn-settings');
  await page.waitForSelector('#settings-menu .uk-settings', { timeout: 10000 });
  const online = await page.locator('#settings-form #set-name').count();
  await page.click('[data-uk-set-tab="Visual"]');
  const box = page.locator('[data-uk-set="terrain_debug_labels"]');
  const before = await box.isChecked();
  await box.setChecked(!before);
  await page.screenshot({ path: join(out, `hud-extras-${name}-1-settings.png`), fullPage: true });
  await page.reload();
  await ready(page);
  await page.click('#btn-settings');
  await page.click('[data-uk-set-tab="Visual"]');
  const kept = (await page.locator('[data-uk-set="terrain_debug_labels"]').isChecked()) === !before;
  const st1 = await stored(page);
  check(online === 1 && kept && (st1.godot as Dict | undefined)?.terrain_debug_labels === !before, `${name}: Settings shows Godot's SettingsMenu under the Online fields; a Visual change is saved at once and kept across a reload (godot ${JSON.stringify(st1.godot)})`);
  // Settings > Controls: KeybindingManager's rebinding rows (Z5 twin: the old form had no Controls tab)
  await page.click('[data-uk-set-tab="Controls"]');
  const binds = await page.locator('[data-uk-bind-key]').count();
  check(binds > 20, `${name}: Settings has the Controls tab with its key rebinding rows (${binds})`);
  await page.click('#btn-back');

  // ── 2 New game: secondaries ──────────────────────────────────────────
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', 'hotseat');
  const mode = page.locator('[data-uk-sm-mode="1"]');
  check((await page.locator('#secondaries-host .uk-set-head').textContent()) === 'Secondary Missions:' && (await mode.inputValue()) === 'tactical', `${name}: the new-game form has "Secondary Missions:" (Player 1 / 2, Tactical)`);
  await mode.selectOption('fixed');
  await page.click('#btn-start');
  const dlg = page.locator('#secondaries-host [data-uk-dialog="FixedMissionSelectionDialog"]');
  await dlg.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  const held = (await dlg.count()) === 1 && (await page.locator('#game').count()) === 0;
  check(held, `${name}: Start with P1 on Fixed and no missions opens P1's FixedMissionSelectionDialog instead of starting`);
  await dlg.locator('input[value="assassination"]').check();
  await dlg.locator('input[value="bring_it_down"]').check();
  await page.screenshot({ path: join(out, `hud-extras-${name}-2-fixed-missions.png`), fullPage: true });
  await dlg.locator('[data-uk-submit="pick"]').click();
  const btnText = String(await page.locator('[data-uk-sm-select="1"]').textContent()).trim();
  check(btnText === 'Assassination + Bring it Down', `${name}: the two picks show on the button ("${btnText}")`);
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await takeHandoff(page);
  const sec = await page.evaluate(() => {
    const st = (window as unknown as { __game: { getState(): Dict } }).__game.getState() as { secondary_missions?: { player_state?: { [p: string]: { mode?: string; active?: Array<{ id: string }> } } } };
    const p1 = st.secondary_missions?.player_state?.['1'];
    return { mode: p1?.mode, active: (p1?.active ?? []).map((m) => m.id).sort() };
  });
  check(sec.mode === 'fixed' && JSON.stringify(sec.active) === JSON.stringify(['assassination', 'bring_it_down']), `${name}: the game starts with P1's two fixed missions active (${JSON.stringify(sec)})`);
  // The Battle Formations form (taller than the prompt box): the box stays on screen, the form scrolls in it and its
  // Confirm stays in view (Z5 twin: the prompt ran 355-977px on a 900px viewport)
  const submit = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
  await submit.waitFor({ state: 'attached', timeout: 20000 });
  const fit = await page.evaluate(() => {
    const panel = document.querySelector('.uk-hud-prompt > .uk-panel') as HTMLElement;
    const sub = document.querySelector('.uk-hud-prompt [data-uk-submit="assign"]') as HTMLElement;
    const pb = panel.getBoundingClientRect();
    const sb = sub.getBoundingClientRect();
    const hit = document.elementFromPoint(sb.left + sb.width / 2, sb.top + sb.height / 2);
    return { panelTop: Math.round(pb.top), panelBottom: Math.round(pb.bottom), subTop: Math.round(sb.top), subBottom: Math.round(sb.bottom), vh: innerHeight, scrolls: panel.scrollHeight > panel.clientHeight, hitIsSubmit: hit === sub || sub.contains(hit) };
  });
  check(fit.panelBottom <= fit.vh && fit.subBottom <= fit.panelBottom && fit.subTop >= fit.panelTop && fit.hitIsSubmit, `${name}: the Battle Formations prompt fits the screen (box ${fit.panelTop}-${fit.panelBottom} of ${fit.vh}px, scrolls ${fit.scrolls}) and its Confirm is in view and takes the click (${fit.subTop}-${fit.subBottom})`);
  await page.screenshot({ path: join(out, `hud-extras-${name}-2b-formations-fit.png`) });

  // ── 3 a game past its set-up dialogs (scenario movement_lock_mode, P1's Movement phase, no prompt over the HUD) ──
  await page.goto(`${srv.url}?scenario=movement_lock_mode`);
  await ready(page);
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await takeHandoff(page);

  // ── 4 ⚙ in the game ──────────────────────────────────────────────────
  await topbarClick(page, '#btn-game-settings');
  const overlay = page.locator('#settings-screen.settings-overlay .uk-settings');
  await overlay.waitFor({ state: 'visible', timeout: 5000 });
  const menuBtn = await overlay.locator('[data-uk-set-menu]').count();
  const saveLoad = await overlay.locator('[data-uk-set-saveload]').count();
  await overlay.locator('[data-uk-set-tab="Visual"]').click();
  await overlay.locator('[data-uk-set="show_terrain_cover_labels"]').setChecked(true);
  await page.screenshot({ path: join(out, `hud-extras-${name}-4-ingame-settings.png`) });
  const st4 = await stored(page);
  check(menuBtn === 1 && saveLoad === 0 && st4.coverLabels === true, `${name}: ⚙ opens the SettingsMenu over the game (Return to Main Menu, no Save / Load); Terrain Cover Labels is stored (coverLabels ${String(st4.coverLabels)})`);
  await overlay.locator('[data-uk-set-close]').click();
  check((await page.locator('#settings-screen').count()) === 0 && (await page.locator('#game #board-host svg').count()) === 1, `${name}: Close returns to the game`);

  // ── 4c Settings reach the game (W12-1/2): Board Texture, Terrain Scatter, the drag clamp and the LoS out-of-range
  //    check change the board at once; Settings > Controls rebinds the sight-line key and the board follows; the rules
  //    settings (Computer allocates wounds, VEHICLE collision) are the room's from the next game ──
  const ui = (): Promise<Dict> => page.evaluate(() => {
    const u = (window as unknown as { __game: { play: { mounted: { ui: Dict } } } }).__game.play.mounted.ui as Dict & { opts: Dict };
    const svg = document.querySelector('#board-host svg');
    return { surface: svg?.querySelector('rect.battlefield')?.getAttribute('data-surface') ?? '', scatter: svg?.querySelectorAll('g.terrain-scatter').length ?? -1, dragClamp: u.dragClamp, placementClamp: u.placementClamp, losOut: u.losCheckOutOfRange, losHeld: u.losHeld };
  });
  const b0 = await ui();
  await topbarClick(page, '#btn-game-settings');
  await overlay.waitFor({ state: 'visible', timeout: 5000 });
  await overlay.locator('[data-uk-set-tab="Visual"]').click();
  await overlay.locator('[data-uk-set="board_style"]').selectOption('desert');
  await overlay.locator('[data-uk-set="show_terrain_scatter"]').setChecked(false);
  await overlay.locator('[data-uk-set="los_debug_check_out_of_range"]').setChecked(false);
  await overlay.locator('[data-uk-set-tab="Controls"]').click();
  await overlay.locator('[data-uk-set="drag_clamp_to_max_range"]').setChecked(false);
  if (!phone) {
    // rebind Sight-Line Overlay (hold) from L to Y (Clear Measurements loses its key: SettingsMenu's conflict rule)
    await overlay.locator('[data-uk-bind-key="los_debug"]').click();
    await page.keyboard.press('y');
  }
  await overlay.locator('[data-uk-set-tab="Gameplay"]').click();
  await overlay.locator('[data-uk-set="auto_allocate_wounds"]').setChecked(true);
  await overlay.locator('[data-uk-set-close]').click();
  const b1 = await ui();
  await page.screenshot({ path: join(out, `hud-extras-${name}-4c-desert-board.png`) });
  check(b0.surface === 'grass' && Number(b0.scatter) > 0 && b0.dragClamp === true && b0.losOut === true, `${name}: the board starts with Godot's defaults (grass, ${String(b0.scatter)} scatter groups, drag clamp on, LoS out-of-range on)`);
  check(b1.surface === 'desert' && b1.scatter === 0 && b1.dragClamp === false && b1.losOut === false, `${name}: Board Texture Desert, Terrain Scatter off, drag clamp off and LoS out-of-range off reach the board at once (${JSON.stringify(b1)})`);
  if (!phone) {
    await page.mouse.move(200, 400);
    await page.keyboard.down('y');
    const yHeld = (await ui()).losHeld;
    await page.keyboard.up('y');
    await page.keyboard.down('l');
    const lHeld = (await ui()).losHeld;
    await page.keyboard.up('l');
    const st4c = await stored(page);
    const bound = ((st4c.bindings as Array<{ id: string; key: string }> | null) ?? []).find((b) => b.id === 'los_debug')?.key;
    check(yHeld === true && lHeld === false && bound === 'Y', `${name}: Settings > Controls rebinds Sight-Line Overlay to Y and the board follows (Y holds the overlay: ${String(yHeld)}, L no longer: ${String(!lHeld)}, stored ${String(bound)})`);
  }
  // the rules settings: the next game's room plays with them (Computer allocates wounds)
  await page.goto(`${srv.url}?scenario=movement_lock_mode`);
  await ready(page);
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await takeHandoff(page);
  const rules = await page.evaluate(() => {
    const g = (window as unknown as { __game: { play: { local: { room: { ctx: { settings: Dict } } } | null; mounted: { ui: Dict } } } }).__game;
    const svg = document.querySelector('#board-host svg');
    return { auto: g.play.local?.room.ctx.settings.autoAllocateWounds, veh: g.play.local?.room.ctx.settings.disableVehicleCollision, surface: svg?.querySelector('rect.battlefield')?.getAttribute('data-surface') ?? '' };
  });
  check(rules.auto === true && rules.veh === false && rules.surface === 'desert', `${name}: the next game's room plays with Computer allocates wounds on (EngineSettings ${JSON.stringify(rules)}) and keeps the desert board`);

  // ── 4d Main's panel keys (W12-3): S / M / U hide and show the Stratagems / Missions / Army panes (a phone switches to
  //    the tab and back), P the Reserves panel, V the VP Timeline, C the log's note box, R the RulerTool (drag = live
  //    inches, Shift+R private, Esc exits) ──
  const blur = (): Promise<void> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await blur();
  const paneShown = (pane: string): Promise<boolean> => page.locator(`.uk-hud-side [data-uk-tabpane="${pane}"], .uk-hud-left[data-uk-tabpane="${pane}"]`).first().isVisible();
  const tabNow = (): Promise<string> => page.locator('.uk-hud').getAttribute('data-uk-tab-active').then((v) => v ?? '');
  const toggles: string[] = [];
  for (const [key, pane] of [['s', 'stratagems'], ['m', 'missions'], ['u', 'army']] as const) {
    if (phone) {
      const t0 = await tabNow();
      await page.keyboard.press(key);
      const t1 = await tabNow();
      await page.keyboard.press(key);
      const t2 = await tabNow();
      toggles.push(`${key}:${t0}>${t1}>${t2}`);
      check(t1 === pane && t2 === t0, `${name}: ${key.toUpperCase()} switches to the ${pane} tab and back (${t0} > ${t1} > ${t2})`);
    } else {
      const v0 = await paneShown(pane);
      await page.keyboard.press(key);
      const v1 = await paneShown(pane);
      await page.keyboard.press(key);
      const v2 = await paneShown(pane);
      toggles.push(`${key}:${v0}>${v1}>${v2}`);
      check(v0 && !v1 && v2, `${name}: ${key.toUpperCase()} hides the ${pane} pane and shows it again (${v0} > ${v1} > ${v2})`);
    }
  }
  await page.keyboard.press('p');
  const res = page.locator('.uk-hud-overlay [data-uk-overlay="reserves"]');
  await res.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
  const resText = (await res.innerText().catch(() => '')).replace(/\s+/g, ' ');
  await page.screenshot({ path: join(out, `hud-extras-${name}-4d-reserves-panel.png`) });
  check(/RESERVES/.test(resText) && /Player 1 — Adeptus Custodes/.test(resText) && /Caladius Grav-tank/.test(resText) && /Reserves cannot arrive until Battle Round 2/.test(resText), `${name}: P opens the Reserves panel (both players, the Caladius in P1's column, the round-1 note): "${resText.slice(0, 160)}"`);
  await page.keyboard.press('Escape');
  check(!(await res.isVisible().catch(() => false)), `${name}: Esc closes the Reserves panel`);
  await page.keyboard.press('v');
  const vpt = page.locator('.uk-vp-timeline'); // Y5's VP Timeline panel (ui-kit vp-timeline.ts)
  await vpt.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
  const vptText = (await vpt.innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/VP Timeline/.test(vptText) && /\(no VP scored yet\)/.test(vptText) && (phone ? /Tap to close/ : /Press V to close/).test(vptText), `${name}: V opens the VP Timeline (R1: "${vptText}")`);
  await page.keyboard.press('v');
  check(!(await vpt.isVisible().catch(() => false)), `${name}: V again closes it`);
  await page.keyboard.press('c');
  const noteFocused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.classList.contains('uk-log-note-input') ?? false);
  check(noteFocused, `${name}: C puts the caret in the game log's note box`);
  await blur();
  if (phone) await page.locator('[data-uk-hud-tab="controls"]').click().catch(() => undefined);
  // RulerTool: R arms it, a drag on the board from (10", 10") to (10", 16") reads 6.0", Shift+R is private, Esc exits
  await page.keyboard.press('r');
  const pts = await page.evaluate(() => {
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const ctm = svg.getScreenCTM()!;
    const a = new DOMPoint(400, 400).matrixTransform(ctm);
    const b = new DOMPoint(400, 640).matrixTransform(ctm);
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  });
  await page.mouse.move(pts.ax, pts.ay);
  await page.mouse.down();
  await page.mouse.move(pts.bx, pts.by, { steps: 8 });
  const live = await page.evaluate(() => document.querySelector('#board-host svg g.ruler-tool')?.getAttribute('data-inches') ?? '');
  await page.mouse.up();
  await page.screenshot({ path: join(out, `hud-extras-${name}-4d-ruler.png`) });
  const r1 = await page.evaluate(() => { const r = (window as unknown as { __game: { play: { mounted: { ui: { ruler: Dict } } } } }).__game.play.mounted.ui.ruler; return { active: r.active, priv: r.private, text: document.querySelector('#board-host svg g.ruler-tool text')?.textContent ?? '' }; });
  check(live === '6.0' && r1.active === true && r1.priv === false && r1.text === '6.0"', `${name}: R arms the RulerTool and a drag reads its length live (${live}", label ${String(r1.text)}, public)`);
  await page.keyboard.press('Shift+R');
  const priv = await page.evaluate(() => (window as unknown as { __game: { play: { mounted: { ui: { ruler: Dict } } } } }).__game.play.mounted.ui.ruler.private);
  await page.keyboard.press('Escape');
  const off = await page.evaluate(() => ({ active: (window as unknown as { __game: { play: { mounted: { ui: { ruler: Dict } } } } }).__game.play.mounted.ui.ruler.active, line: document.querySelectorAll('#board-host svg g.ruler-tool').length }));
  check(priv === true && off.active === false && off.line === 0, `${name}: Shift+R makes it private; Esc puts it away and clears the line`);
  say(`  panel toggles: ${toggles.join(' ')}`);

  // ── 4b hotkey help (HotkeyHelpOverlay): Shift+/ on desktop, the ? button on a phone; Esc / again closes ──
  const help = page.locator('.uk-hotkey-help');
  if (phone) await topbarClick(page, '#btn-hotkey-help');
  else await page.keyboard.press('Shift+Slash');
  await help.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  const rows = await help.locator('.uk-hk-row').count();
  const shownHelp = await help.isVisible();
  await page.screenshot({ path: join(out, `hud-extras-${name}-4b-hotkey-help.png`) });
  if (phone) await help.locator('[data-uk-hk-close]').tap(); // (the card lies over the one-row top bar)
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check(shownHelp && rows > 10 && !(await help.isVisible()), `${name}: ${phone ? 'the ? button' : 'Shift+/'} shows the hotkey card (${rows} rows) and ${phone ? 'its ×' : 'Esc'} closes it`);
  if (!phone) {
    await page.keyboard.press('?');
    const q = await help.isVisible();
    await page.keyboard.press('?');
    check(q && !(await help.isVisible()), `${name}: "?" toggles the hotkey card too`);
  }

  // ── 5 phone layout ───────────────────────────────────────────────────
  if (phone) {
    await page.locator('.uk-tab[data-uk-hud-tab="controls"]').click();
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const box = (e: Element | null) => (e ? e.getBoundingClientRect() : null);
      // (the sheet lies over the board's lower part: the open pane, not the board, is what the tabs and the first line sit in)
      const board = box(document.querySelector('.uk-hud-board'));
      const pane = box(document.querySelector('.uk-hud-controls'));
      const tabs = box(document.querySelector('.uk-hud-side .uk-tabs'));
      const first = document.querySelector('.uk-hud-controls #where') ?? document.querySelector('.uk-hud-controls > *');
      const fb = box(first);
      const hit = fb ? document.elementFromPoint(fb.left + Math.min(20, fb.width / 2), fb.top + Math.min(6, fb.height / 2)) : null;
      return { boardBottom: board?.bottom ?? 0, paneTop: pane?.top ?? 0, paneBottom: pane?.bottom ?? 0, tabsTop: tabs?.top ?? 0, firstTop: fb?.top ?? 0, hitInPanel: !!hit && !!first && (first === hit || first.contains(hit)), text: (first?.textContent ?? '').trim().slice(0, 40) };
    });
    check(r.boardBottom <= r.tabsTop && r.paneBottom <= r.tabsTop && r.paneTop <= r.firstTop && r.hitInPanel, `${name}: the board frame (bottom ${r.boardBottom.toFixed(0)}) and the open sheet are above the tab bar (${r.tabsTop.toFixed(0)}) and the panel's first line (${r.firstTop.toFixed(0)}, "${r.text}"), which takes the touch`);
    await page.screenshot({ path: join(out, `hud-extras-${name}-5-phone-layout.png`) });
  }
  check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, false);
  await run('phone', { ...devices['iPhone 13'] }, true);
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
