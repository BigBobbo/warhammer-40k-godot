// W12 game-app player features, by real clicks on desktop and iPhone 13 (production build):
//   1 MainMenu's first-run tutorial nudge (TM4, TutorialNudgePanel): shown once on a fresh profile; Not now retires it;
//     "Show me the ropes" starts the full course (lesson 1); a real game started from the menu retires it too
//     (note_real_game_started). The app offers it to an automated browser only with ?nudge.
//   2 MainMenu._create_data_attribution_credit: "Powered by 40kdc-data — 40kdc.alpacasoft.dev" (licence requirement)
//   3 New game: Human / AI per seat (MainMenu playerN_type) kept in step with the Mode; an AI Plan picker under each AI
//     seat (watch: both); P1 / P2 name fields. A human plays P2 against an AI P1 (the board is P2's, the AI seat is P1,
//     game_config player1_plan); the hot-seat "Pass the device" cover shows "<name> (Player N) — <faction>".
//   4 The board's view toggles: B the left roster strip (LeftRosterStrip), Z the deployment zones outside Deployment,
//     N the unit labels; the player-turn border (PlayerTurnBorder) flashes in the new player's colour on a turn swap.
//   5 W12-B Settings › Visual / Gameplay reach the game: Unit Style (classic: Godot's slot colours + model numbers;
//     enhanced), Unit Color (full base), Colorblind Mode (P1 triangle / P2 square badges), UI Scale (the HUD zooms),
//     Animation Speed (the board's Confirm-pulse speed), and the phase-start autosave ("R<n> - <army> vs <army> -
//     <Phase>" in the browser's saves, "Game autosaved"); with Auto-save off, a phase change saves nothing.
//   node apps/game/e2e/z3-w12-player.ts   (screenshots: web/test-results/game/w12-*.png)
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';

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
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});

const ready = (page: Page) => page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
const progress = (page: Page): Promise<Dict> => page.evaluate(() => JSON.parse(localStorage.getItem('w40k.tutorial.progress') ?? '{}'));

async function fresh(ctxOpts: Dict): Promise<{ page: Page; close(): Promise<void>; errors: string[] }> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return { page, errors, close: () => ctx.close() };
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  // ── 1a a fresh profile: the nudge and the credit ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    const nudge = page.locator('#tutorial-nudge');
    await nudge.waitFor({ state: 'visible', timeout: 10000 }).catch(() => undefined);
    const text = (await nudge.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const credit = page.locator('#data-attribution');
    const creditText = String(await credit.textContent().catch(() => '')).trim();
    const href = await credit.getAttribute('href').catch(() => '');
    await page.screenshot({ path: join(out, `w12-${name}-1-nudge.png`) });
    check(/First time here\?/.test(text) && /Basic Training/.test(text) && (await page.locator('#nudge-start').innerText()) === 'Show me the ropes' && (await page.locator('#nudge-dismiss').innerText()) === 'Not now', `${name}: a fresh profile is offered the tutorial ("${text.slice(0, 80)}…")`);
    check(creditText === 'Powered by 40kdc-data — 40kdc.alpacasoft.dev' && href === 'https://40kdc.alpacasoft.dev' && (await credit.isVisible()), `${name}: the menu shows the 40kdc-data credit linking to ${String(href)}`);
    await page.click('#nudge-dismiss');
    const gone = (await nudge.count()) === 0;
    await page.reload();
    await ready(page);
    await page.waitForTimeout(500);
    check(gone && (await nudge.count()) === 0 && (await progress(page)).nudgeShown === true, `${name}: Not now retires it for good (not shown after a reload; nudgeShown stored)`);
    check(errors.length === 0, `${name}: no page errors (nudge)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 1b "Show me the ropes" starts lesson 1 of the course ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.locator('#nudge-start').click({ timeout: 10000 });
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    const label = String(await page.locator('#game-label').textContent().catch(() => ''));
    await page.screenshot({ path: join(out, `w12-${name}-1b-ropes.png`) });
    const p = await progress(page);
    check(/^Tutorial — /.test(label) && p.nudgeShown === true && Object.keys((p.started as Dict | undefined) ?? {}).length === 1, `${name}: Show me the ropes starts the first lesson ("${label}", started ${JSON.stringify(p.started)})`);
    await close();
  }
  // ── 1c a real game from the menu retires the nudge (note_real_game_started) ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    const p = await progress(page);
    await page.goto(`${srv.url}?nudge`);
    await ready(page);
    await page.waitForTimeout(500);
    check(Number(p.realGamesStarted) === 1 && (await page.locator('#tutorial-nudge').count()) === 0, `${name}: after a real game from the menu (realGamesStarted ${String(p.realGamesStarted)}) the nudge is not offered`);
    await close();
  }
  // ── 3 New game: seats, plans, names ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    const shown = (id: string): Promise<boolean> => page.locator(`#${id}`).isVisible();
    const form = async (): Promise<string> => `mode ${await page.inputValue('#mode')} P1 ${await page.inputValue('#p1-type')} P2 ${await page.inputValue('#p2-type')} plans ${(await shown('p1-plan-row')) ? 'P1' : '-'}${(await shown('p2-plan-row')) ? 'P2' : '-'}`;
    await page.selectOption('#mode', 'hotseat');
    const hot = await form();
    await page.selectOption('#mode', 'watch');
    const watch = await form();
    await page.selectOption('#mode', 'vs_ai');
    const vsAi = await form();
    await page.selectOption('#p1-type', 'ai');
    await page.selectOption('#p2-type', 'human');
    const p1Ai = await form();
    check(hot === 'mode hotseat P1 human P2 human plans --' && watch === 'mode watch P1 ai P2 ai plans P1P2' && vsAi === 'mode vs_ai P1 human P2 ai plans -P2' && p1Ai === 'mode vs_ai P1 ai P2 human plans P1-',
      `${name}: the seats follow the Mode and the Mode follows the seats; an AI Plan under each AI seat (${hot} | ${watch} | ${vsAi} | ${p1Ai})`);
    await page.waitForFunction(() => (document.querySelector('#p1-plan') as HTMLSelectElement | null)?.options.length ? !/loading/.test((document.querySelector('#p1-plan') as HTMLSelectElement).options[0].text) : false, undefined, { timeout: 30000 }).catch(() => undefined);
    const p1Plans = await page.locator('#p1-plan option').allTextContents();
    await page.fill('#p2-name', 'Bob');
    await page.screenshot({ path: join(out, `w12-${name}-3-seats-form.png`), fullPage: true });
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 90000 });
    await page.waitForTimeout(800);
    const g = await page.evaluate(() => {
      const w = window as unknown as { __game: { play: { cfg: Dict; mounted: { ui: { session: { state: Dict } } } } } };
      const st = w.__game.play.mounted.ui.session.state as { meta: { game_config: Dict } };
      return { cfg: w.__game.play.cfg, gc: st.meta.game_config, turn: document.querySelector('#turn-info')?.textContent ?? '' };
    });
    await page.screenshot({ path: join(out, `w12-${name}-3b-human-p2-vs-ai-p1.png`) });
    check(g.cfg.mode === 'vs_ai' && g.cfg.aiSeat === 1 && /You: P2/.test(String(g.turn)) && g.gc.player1_type === 'AI' && g.gc.player2_type === 'HUMAN' && typeof g.gc.player1_plan === 'string' && g.gc.player2_name === 'Bob',
      `${name}: a human plays P2 against an AI P1 (aiSeat ${String(g.cfg.aiSeat)}, "${String(g.turn).trim()}", P1 ${String(g.gc.player1_type)} plan '${String(g.gc.player1_plan)}', P2 named ${String(g.gc.player2_name)}; ${p1Plans.length} P1 plan options)`);
    check(errors.length === 0, `${name}: no page errors (seats)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 3b hot-seat names on the "Pass the device" cover ──
  {
    const { page, close } = await fresh(ctxOpts);
    await page.goto(srv.url);
    await ready(page);
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'hotseat');
    await page.fill('#p1-name', 'Alice');
    await page.fill('#p2-name', 'Bob');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    // P1 confirms Battle Formations: the device goes to P2 (HandoffManager: the secret formation picks)
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click({ timeout: 20000 });
    const seat = page.locator('#handoff .handoff-seat');
    await seat.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    const line = String(await seat.textContent().catch(() => ''));
    const move = String(await page.locator('#handoff p').nth(1).textContent().catch(() => ''));
    await page.screenshot({ path: join(out, `w12-${name}-3c-handoff-names.png`) });
    check(/^Bob \(Player 2\) — .+/.test(line) && move === "Bob's move.", `${name}: the hot-seat cover names the seat ("${line}" / "${move}")`);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('w40k-game:settings') ?? '{}').newGame?.names);
    check(JSON.stringify(stored) === JSON.stringify({ 1: 'Alice', 2: 'Bob' }), `${name}: the names are remembered for the next game (${JSON.stringify(stored)})`);
    // PlayerTurnBorder: the swap to P2 flashed the border in P2's colour (flash_turn_swap)
    const tb = await page.evaluate(() => { const el = document.getElementById('turn-border'); return el ? { player: el.dataset.player ?? '', flash: el.dataset.flash ?? '', color: el.dataset.color ?? '', anim: getComputedStyle(el).animationName } : null; });
    await page.click('#handoff button');
    const tb2 = await page.evaluate(() => document.getElementById('turn-border')?.dataset.player ?? '');
    check(tb !== null && tb.player === '2' && tb.flash === '1' && tb.color !== '' && tb2 === '2', `${name}: the turn border flashes in P2's colour on the swap to P2 (${JSON.stringify(tb)})`);
    await close();
  }
  // ── 4 B / Z / N on the board (a game in P1's Movement phase) ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?scenario=movement_lock_mode`);
    await ready(page);
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    if (await page.locator('#handoff button').count()) await page.click('#handoff button');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const view = (): Promise<{ strip: number; rows: number; zoneOpacity: string; labels: number }> => page.evaluate(() => ({
      strip: document.querySelectorAll('#roster-strip').length,
      rows: document.querySelectorAll('#roster-strip [data-unit]').length,
      zoneOpacity: [...document.querySelectorAll('#board-host svg polygon.zone')].map((z) => z.getAttribute('fill-opacity') ?? '').join(','),
      labels: document.querySelectorAll('#board-host svg g.labels > *').length,
    }));
    const v0 = await view();
    await page.keyboard.press('b');
    const vB = await view();
    await page.screenshot({ path: join(out, `w12-${name}-4-roster-strip.png`) });
    await page.keyboard.press('b');
    const vB2 = await view();
    check(v0.strip === 0 && vB.strip === 1 && vB.rows > 0 && vB2.strip === 0, `${name}: B opens the left roster strip (${vB.rows} unit rows) and B again closes it`);
    await page.keyboard.press('z');
    const vZ = await view();
    await page.screenshot({ path: join(out, `w12-${name}-4-zones.png`) });
    await page.keyboard.press('z');
    const vZ2 = await view();
    check(vZ.zoneOpacity !== v0.zoneOpacity && vZ.zoneOpacity.split(',').every((o) => o === '0.2') && vZ2.zoneOpacity === v0.zoneOpacity, `${name}: Z shows the deployment zones outside Deployment and Z again hides them (fill-opacity ${v0.zoneOpacity} > ${vZ.zoneOpacity} > ${vZ2.zoneOpacity})`);
    await page.keyboard.press('n');
    const vN = await view();
    await page.keyboard.press('n');
    const vN2 = await view();
    check(v0.labels > 0 && vN.labels < v0.labels && vN2.labels === v0.labels, `${name}: N hides the unit labels and N again shows them (${v0.labels} > ${vN.labels} > ${vN2.labels} name plates)`);
    check(errors.length === 0, `${name}: no page errors (view toggles)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
  // ── 5 W12-B: the token look, UI scale, animation speed and the phase-start autosave (a game in P1's Movement phase) ──
  {
    const { page, close, errors } = await fresh(ctxOpts);
    await page.goto(`${srv.url}?scenario=movement_lock_mode`);
    await ready(page);
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    const takeCover = async (): Promise<void> => {
      for (let i = 0; i < 3 && (await page.locator('#handoff button').count()) > 0; i++) {
        await page.locator('#handoff button').first().click();
        await page.waitForTimeout(100);
      }
    };
    await takeCover();
    const look = (): Promise<Dict> => page.evaluate(() => {
      const units = document.querySelector('#board-host svg g.units');
      const ui = (window as unknown as { __game: { play: { mounted: { ui: { opts: Dict } } } } }).__game.play.mounted.ui.opts;
      const game = document.getElementById('game')!;
      const top = document.getElementById('topbar')!;
      return {
        style: units?.getAttribute('data-unit-style') ?? 'letter',
        color: units?.getAttribute('data-unit-color') ?? 'ring',
        numbers: document.querySelectorAll('#board-host svg g.model .model-number').length,
        rings: document.querySelectorAll('#board-host svg .faction-ring').length,
        accents: document.querySelectorAll('#board-host svg .faction-accent').length,
        tri: document.querySelectorAll('#board-host svg g.unit[data-owner="1"] .colorblind-badge[data-shape="triangle"]').length,
        sq: document.querySelectorAll('#board-host svg g.unit[data-owner="2"] .colorblind-badge[data-shape="square"]').length,
        p1fill: document.querySelector('#board-host svg g.unit[data-owner="1"] g.model:not(.dead)')?.firstElementChild?.getAttribute('fill') ?? '',
        scale: game.dataset.uiScale ?? '',
        topZoom: getComputedStyle(top).zoom,
        topH: Math.round(top.getBoundingClientRect().height),
        speed: ui.animationSpeed ?? 1,
      };
    });
    const l0 = await look();
    // zoom the board onto the middle objective (Custodes and Orks on both sides of it) so the screenshots show the tokens
    const mid = await page.evaluate(() => {
      const o = [...document.querySelectorAll('#board-host svg [data-objective]')].map((e) => e.getBoundingClientRect()).sort((a, b) => a.top - b.top)[2] ?? document.querySelector('#board-host svg')!.getBoundingClientRect();
      return { x: o.left + o.width / 2, y: o.top + o.height / 2 };
    });
    await page.mouse.move(mid.x, mid.y);
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(60);
    }
    const overlay = page.locator('#settings-screen');
    const openTab = async (tab: string): Promise<void> => {
      if (!(await overlay.isVisible().catch(() => false))) {
        await topbarClick(page, '#btn-game-settings');
        await overlay.waitFor({ state: 'visible', timeout: 5000 });
      }
      await overlay.locator(`[data-uk-set-tab="${tab}"]`).click();
    };
    await openTab('Visual');
    await overlay.locator('[data-uk-set="unit_visual_style"]').selectOption('classic');
    await overlay.locator('[data-uk-set="colorblind_mode"]').selectOption('protanopia');
    await overlay.locator('[data-uk-set="ui_scale"]').fill('1.5');
    await overlay.locator('[data-uk-set="animation_speed"]').fill('2');
    await overlay.locator('[data-uk-set-close]').click();
    const l1 = await look();
    await page.screenshot({ path: join(out, `w12b-${name}-5-classic-colorblind-scale.png`) });
    check(l0.style === 'letter' && Number(l0.rings) > 0 && l0.numbers === 0 && l0.tri === 0 && l0.scale === '' && l0.speed === 1, `${name}: the board starts with Godot's default tokens (letter style, ${String(l0.rings)} squad rings, no badges, UI scale 1)`);
    check(l1.style === 'classic' && Number(l1.numbers) > 0 && l1.rings === 0 && l1.p1fill === 'rgb(51,64,115)', `${name}: Unit Style Classic repaints every token at once (Godot's slot colours, ${String(l1.numbers)} model numbers, no squad rings; P1 base ${String(l1.p1fill)})`);
    check(Number(l1.tri) > 0 && Number(l1.sq) > 0, `${name}: Colorblind Mode puts the P1 triangle (${String(l1.tri)}) and P2 square (${String(l1.sq)}) badges on the tokens`);
    check(l1.scale === '1.5' && l1.topZoom === '1.5' && Number(l1.topH) > Number(l0.topH), `${name}: UI Scale 1.5 zooms the HUD (top bar zoom ${String(l1.topZoom)}, height ${String(l0.topH)} -> ${String(l1.topH)} px)`);
    check(l1.speed === 2, `${name}: Animation Speed x2 reaches the board (Confirm Charge Moves pulse 0.55 s a half)`);
    await openTab('Visual');
    await overlay.locator('[data-uk-set="unit_visual_style"]').selectOption('enhanced');
    await overlay.locator('[data-uk-set="ui_scale"]').fill('1');
    await overlay.locator('[data-uk-set-close]').click();
    const l2 = await look();
    await page.screenshot({ path: join(out, `w12b-${name}-5-enhanced.png`) });
    check(l2.style === 'enhanced' && Number(l2.accents) > 0 && l2.scale === '' && l2.topZoom === '1', `${name}: Unit Style Enhanced (faction gradient + accent rings: ${String(l2.accents)}); UI Scale back to 1 removes the zoom`);
    await openTab('Visual');
    await overlay.locator('[data-uk-set="unit_visual_style"]').selectOption('letter');
    await overlay.locator('[data-uk-set="unit_color_display_mode"]').selectOption('full');
    await overlay.locator('[data-uk-set="colorblind_mode"]').selectOption('none');
    await overlay.locator('[data-uk-set-close]').click();
    const l3 = await look();
    await page.screenshot({ path: join(out, `w12b-${name}-5-letter-full.png`) });
    check(l3.style === 'letter' && l3.color === 'full' && l3.tri === 0 && l3.p1fill !== l0.p1fill, `${name}: Unit Color Full fills the letter tokens with the squad colour (P1 base ${String(l0.p1fill)} -> ${String(l3.p1fill)}); Colorblind None drops the badges`);
    // the phase-start autosave: End Movement -> Shooting saves "R<n> - <army 1> vs <army 2> - Shooting"
    const autosaves = (): Promise<string[]> => page.evaluate(() => new Promise<string[]>((res) => {
      const r = indexedDB.open('w40k-game-saves', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('saves', { keyPath: 'name' });
      r.onsuccess = () => {
        const g = r.result.transaction('saves').objectStore('saves').getAll();
        g.onsuccess = () => res((g.result as Array<{ name: string; metadata: { save_info?: { save_type?: string } } }>).filter((x) => x.metadata?.save_info?.save_type === 'autosave').map((x) => x.name));
        g.onerror = () => res([]);
      };
      r.onerror = () => res([]);
    }));
    const phaseOf = (): Promise<number> => page.evaluate(() => Number((window as unknown as { __game: { play: { gameState(): Dict } } }).__game.play.gameState()?.meta && ((window as unknown as { __game: { play: { gameState(): { meta: { phase: number } } } } }).__game.play.gameState().meta.phase)));
    const endPhase = async (): Promise<void> => {
      const p0 = await phaseOf();
      for (let k = 0; k < 12 && (await phaseOf()) === p0; k++) {
        await takeCover();
        const confirm = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="PhaseEndConfirm"] button').first();
        const decline = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs) button').filter({ hasText: /^(No stratagem|Decline|Continue|Skip|Done|End \w+ Phase)$/ }).first();
        if (await confirm.count()) await confirm.click();
        else if (await decline.count()) await decline.click();
        else {
          if ((await page.locator('.uk-end:visible').count()) === 0 && name === 'phone') {
            const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
            if (await tab.count()) await tab.first().click({ force: true });
          }
          const end = page.locator('.uk-end:visible').first();
          if (await end.count()) await end.click();
        }
        await page.waitForTimeout(250);
      }
    };
    const a0 = await autosaves();
    const ph0 = await phaseOf();
    await endPhase();
    await page.waitForFunction(() => [...document.querySelectorAll('.uk-hud-toast, #save-load-toast')].some((t) => !(t as HTMLElement).hidden && /Game autosaved/.test(t.textContent ?? '')), undefined, { timeout: 5000 }).catch(() => undefined);
    const toast = await page.evaluate(() => [...document.querySelectorAll('.uk-hud-toast, #save-load-toast')].map((t) => ((t as HTMLElement).hidden ? '' : t.textContent ?? '')).filter(Boolean).join(' | '));
    const a1 = await autosaves();
    const ph1 = await phaseOf();
    const fresh1 = a1.filter((x) => !a0.includes(x));
    await page.screenshot({ path: join(out, `w12b-${name}-5-autosave.png`) });
    // (a phone does not show "Game autosaved": it would lie over the board, .llm/web-deviations.md "Phone layout")
    // the scenario loads a Command-phase save and plays into Movement: that phase change saved Movement (Godot too), the
    // loaded phase itself was not saved
    check(!a0.some((x) => / - Command$/.test(x)) && ph1 !== ph0 && fresh1.length === 1 && /^R\d+ - .+ vs .+ - Shooting$/.test(fresh1[0]) && /Game autosaved/.test(toast) === (name !== 'phone'), `${name}: entering Shooting autosaves "${String(fresh1[0])}" (toast "${toast}"); before it: ${JSON.stringify(a0)}, no save of the loaded Command phase`);
    // Auto-save off: the next phase change saves nothing
    await openTab('Gameplay');
    await overlay.locator('[data-uk-set="autosave_on_phase_start"]').setChecked(false);
    await overlay.locator('[data-uk-set-close]').click();
    await endPhase();
    await page.waitForTimeout(500);
    const a2 = await autosaves();
    const ph2 = await phaseOf();
    if (ph2 === ph1) say(`  ${name}: phase did not end; prompt: ${(await page.locator('.uk-hud-prompt').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}; end buttons: ${(await page.locator('.uk-end').allInnerTexts()).join(' / ')}`);
    say(`  ${name}: app log: ${(await page.evaluate(() => ((window as unknown as { __game: { lines: string[] } }).__game.lines ?? []).filter((l) => /autosave|START_GAME|phase/i.test(l)).slice(-12).join(' || ')))}`);
    check(ph2 !== ph1 && a2.length === a1.length, `${name}: with Auto-save off, phase ${ph1} -> ${ph2} adds no autosave (${a2.length} saved)`);
    check(errors.length === 0, `${name}: no page errors (W12-B settings)${errors.length ? `: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await close();
  }
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await run('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed === 0 ? 0 : 1);
