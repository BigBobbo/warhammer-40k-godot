// The game app end to end in Chromium, desktop and phone (Playwright), against the
// production build (vite build + preview at /game/) and a relay (the legacy relay
// protocol, net/test/support/legacy-relay.ts; RELAY_URL=ws://… for a real relay-server.js):
//   1 main menu: version badge = version_history.json head, What's New, "Got it" persists
//   2 settings persist (relay URL, turn timer) across a reload
//   3 hot-seat game: board + HUD mounted, P1's Battle Formations form (FormationsDeclarationDialog: a leader by
//     dropdown, Confirm Formations), handoff cover between seats, a reload resumes
//     it from the Resume list at the same result, surrender -> confirm -> game over
//   3b hot-seat with the cover off in Settings: after P1's formations P2 is shown at once and declares its own
//   4 vs AI: the AI seat plays in a Web Worker (results by P2 arrive); topbar status + Pause/Resume AI
//     the AI wins the deployment roll-off (Custodes vs tutorial Orks, seed 1): the human acknowledges, it deploys second
//   5 online: desktop hosts (code + invite link), a PHONE joins from the invite link; the host's and then the
//     phone's Battle Formations forms; the
//     turn timer HUD counts; the phone closes -> the host gets the disconnect dialog with the
//     60 s grace; the phone resumes from its menu -> the dialog closes; the phone
//     surrenders -> both show the game over
//   6 PWA: manifest + service worker; offline reload of the menu works
// Screenshots: web/test-results/game/*.png.
import { topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, ConsoleMessage, Page } from 'playwright';
import { LegacyRelay } from '@w40k/net/test-support/legacy-relay';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { pressEndPhase } from './end-phase.ts';

/** What the page exposes to tests (main.ts: window.__game = the App), as read inside page.evaluate. */
interface GameWindow {
  __game?: { lines?: string[]; play?: { ai?: { worker?: unknown }; local?: { room?: { lastResult(): { by?: number } | null | undefined; log?: Array<{ by?: number; action?: { type?: string; choice?: string; player?: number } }>; state: { meta?: { phase?: number; roll_off_winner?: number } } } } } };
}
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
let logPages: Page[] = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) for (const pg of logPages) void pg.evaluate(() => ((window as unknown as GameWindow).__game?.lines ?? []).slice(-25).join('\n')).then((l: string) => say(`app log:\n${l}`), () => undefined);
};
/** Godot's SettingsMenu (ui-kit mountSettings) on the Settings screen: open `tab`, set the `key` checkbox (saved on the change). */
async function menuCheck(page: Page, tab: string, key: string, on: boolean): Promise<void> {
  await page.click(`[data-uk-set-tab="${tab}"]`);
  const box = page.locator(`[data-uk-set="${key}"]`);
  if (on) await box.check();
  else await box.uncheck();
}
/** The seat's next move through the board: the phase-moving buttons first (confirm / end), then a room decision. */
async function advance(page: Page): Promise<boolean> {
  if (await page.locator('button[data-action-type="CONFIRM_FORMATIONS"]').count()) {
    await page.locator('button[data-action-type="CONFIRM_FORMATIONS"]').first().click({ timeout: 3000 }).catch(() => undefined);
    return true;
  }
  // END_*: the ui-kit phase bar's End (and its End-Phase gate), not a board button (end-phase.ts).
  if ((await pressEndPhase(page)) !== '') return true;
  for (const sel of ['.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])']) {
    const b = page.locator(sel).first();
    if (await b.count()) {
      await b.click({ timeout: 3000 }).catch(() => undefined);
      return true;
    }
  }
  return false;
}
/**
 * Godot's FormationsDeclarationDialog on the seat's screen: the form is shown ("Player N — Declare Battle Formations"),
 * the first LEADER ATTACHMENTS row is set to its first bodyguard by a real <select> pick, then "Confirm Formations".
 * Returns what was shown and picked (the caller checks the room's log).
 */
async function declareFormations(page: Page, name: string): Promise<{ shown: boolean; title: string; character: string; bodyguard: string }> {
  const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
  await form.waitFor({ state: 'visible', timeout: 20000 }).catch(() => undefined);
  const title = String(await page.locator('.uk-hud-prompt').textContent().catch(() => '')).replace(/\s+/g, ' ').trim();
  const shown = (await form.count()) > 0 && /Declare Battle Formations/.test(title);
  let character = '';
  let bodyguard = '';
  const row = page.locator('.uk-hud-prompt select[data-uk-assign^="leader:"]').first();
  if (await row.count()) {
    character = String(await row.getAttribute('data-uk-assign')).slice('leader:'.length);
    bodyguard = String(await row.locator('option').nth(1).getAttribute('value'));
    await row.selectOption(bodyguard);
  }
  await shot(page, name);
  if (shown) await form.click({ timeout: 5000 });
  // the form refuses with the engine's message (e.g. "<X> has Supreme Commander and must be your Warlord"): the player
  // picks a Warlord from the dropdown, as the message says, and confirms again
  const problem = page.locator('.uk-hud-prompt [data-uk-problem]');
  const warlord = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
  if (shown && /Warlord/.test(String(await problem.textContent().catch(() => ''))) && (await warlord.count())) {
    const named = String(await problem.textContent()).match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
    const opts = await warlord.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
    const pick = opts.find((o) => o.v !== '' && named !== '' && o.t.includes(named)) ?? opts.find((o) => o.v !== '');
    if (pick) {
      await warlord.selectOption(pick.v);
      await form.click({ timeout: 5000 });
    }
  }
  return { shown, title: title.slice(0, 80), character, bodyguard };
}
/** The room's results of `player` whose action type is `type` (a page holding the Room: hot-seat / vs AI play.local, host play.hosted). */
async function roomActions(page: Page, player: number, type: string): Promise<Array<{ [k: string]: unknown }>> {
  return page.evaluate(([p, t]: [number, string]) => {
    type R = { room?: { log?: Array<{ by?: number; action?: { [k: string]: unknown } }> } };
    const play = (window as unknown as { __game?: { play?: { local?: R; hosted?: R } } }).__game?.play;
    const log = (play?.local ?? play?.hosted)?.room?.log ?? [];
    return log.filter((r) => r.by === p && r.action?.type === t).map((r) => r.action ?? {});
  }, [player, type] as [number, string]);
}
const history = JSON.parse(readFileSync(join(web, '..', '40k', 'data', 'version_history.json'), 'utf8')) as { releases: Array<{ version: string }> };
const VERSION = history.releases[0].version;

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game (release builds leave it out)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const relay = process.env.RELAY_URL ? null : new LegacyRelay();
const relayUrl = process.env.RELAY_URL ?? `ws://127.0.0.1:${await relay!.start()}`;
say(`app ${base}/ · relay ${relayUrl}`);

const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
async function newPage(name: string, ctxOpts: Parameters<typeof browser.newContext>[0]): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error' && !/WebSocket|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`);
  });
  return { ctx, page };
}
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const strip = async (page: Page, k: string): Promise<string> => (await page.locator('#net-strip').getAttribute(`data-${k}`)) ?? '';
/** After game over the HUD stops (Godot's game-over screen): the header says so, no turn timer, no Surrender. */
const overHud = async (page: Page): Promise<{ ok: boolean; info: string; timer: boolean; surrender: boolean }> => {
  await page.waitForTimeout(1200); // past a ticker beat: a still-running timer would re-show itself
  const info = String(await page.locator('#turn-info').textContent()).trim();
  const timer = await page.locator('#timer').isVisible();
  const surrender = await page.locator('#btn-surrender').isVisible();
  return { ok: /Game over — (Player \d wins|draw)/.test(info) && !/your move|waiting for/.test(info) && !timer && !surrender, info, timer, surrender };
};
/** ui-kit's HUD after an online game over (UiModel.gameOver from the room): the phase bar's strip says so, End is off, no stratagem Use. */
const overKit = async (page: Page): Promise<{ ok: boolean; strip: string; endOn: number; stratOn: number }> => {
  const strip = ((await page.locator('.uk-phase-bar .uk-bar-turn').first().textContent().catch(() => '')) ?? '').trim();
  const endOn = await page.locator('.uk-phase-bar .uk-end:not([disabled])').count();
  const stratOn = await page.locator('[data-uk-tabpane="stratagems"] [data-uk-action]:not([disabled])').count();
  return { ok: /^Game over — (Player [12] wins|draw)$/.test(strip) && endOn === 0 && stratOn === 0, strip, endOn, stratOn };
};

try {
  // ── desktop: menu, settings ────────────────────────────────────────────
  const desk = await newPage('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const d = desk.page;
  logPages = [d];
  await d.goto(`${base}/`);
  await ready(d);
  const badge = await d.locator('#version').textContent();
  check(String(badge).startsWith(`v${VERSION}`), `menu shows the version from version_history.json (${badge})`);
  check(await d.locator('#whats-new.unseen .release').count() >= 1, "first run: What's New shows the newest release");
  await shot(d, 'desktop-1-menu');
  await d.click('#btn-seen');
  await d.reload();
  await ready(d);
  check(await d.locator('#whats-new.unseen').count() === 0, "\"Got it\" is remembered across a reload");

  await d.click('#btn-settings');
  await d.fill('#set-relay', relayUrl);
  await d.fill('#set-timer', '90');
  await d.click('#btn-save-settings');
  await d.reload();
  await ready(d);
  await d.click('#btn-settings');
  check((await d.inputValue('#set-relay')) === relayUrl && (await d.inputValue('#set-timer')) === '90', 'settings persist across a reload');
  // Settings > Visual > Terrain Cover Labels (Godot's SettingsMenu, ui-kit mountSettings: saved on the change; Z4
  // parity #12): on for the hot-seat game below
  await menuCheck(d, 'Visual', 'show_terrain_cover_labels', true);
  await d.reload();
  await ready(d);
  await d.click('#btn-settings');
  await d.click('[data-uk-set-tab="Visual"]');
  check(await d.isChecked('[data-uk-set="show_terrain_cover_labels"]'), 'settings: Terrain cover labels is kept');
  await shot(d, 'desktop-2-settings');
  await d.click('#btn-back');

  // ── hot-seat ───────────────────────────────────────────────────────────
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'hotseat');
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  check(true, 'hot-seat game started: board mounted inside the HUD');
  // a NEW game plays this build's rules fixes (C1 defect switch: meta.rules_profile; absent when the build has none)
  const profile = (pg: Page): Promise<unknown> => pg.evaluate(() => (window as unknown as { __game: { play: { mounted: { ui: { session: { state: { meta?: { rules_profile?: unknown } } } } } } } }).__game.play.mounted.ui.session.state.meta?.rules_profile ?? null);
  const expectProfile = FIXED_DEFECT_IDS.length ? { fixed: [...FIXED_DEFECT_IDS].sort() } : null;
  const hsProfile = await profile(d);
  check(JSON.stringify(hsProfile) === JSON.stringify(expectProfile), `new hot-seat game: meta.rules_profile ${JSON.stringify(hsProfile)} (this build's fixes: ${JSON.stringify(expectProfile)})`);
  const shields = await d.locator('#board-host svg g.cover-shields g.cover-shield').count();
  check(shields > 0, `hot-seat: Terrain cover labels on -> ${shields} cover shields on the board`);
  await d.waitForFunction(() => Number(document.getElementById('net-strip')?.dataset.seq) >= 1, null, { timeout: 30000 });
  // Battle Formations: P1's FormationsDeclarationDialog (a leader attached by a dropdown pick, Confirm Formations)
  const f1 = await declareFormations(d, 'desktop-3a-formations');
  await d.waitForTimeout(400);
  const att1 = await roomActions(d, 1, 'DECLARE_LEADER_ATTACHMENT');
  const conf1 = await roomActions(d, 1, 'CONFIRM_FORMATIONS');
  check(f1.shown && f1.character !== '' && att1.some((a) => a.character_id === f1.character && a.bodyguard_id === f1.bodyguard) && conf1.length === 1,
    `hot-seat: the Battle Formations form ("${f1.title}"): ${f1.character} -> ${f1.bodyguard} picked, Confirm Formations sent DECLARE_LEADER_ATTACHMENT + CONFIRM_FORMATIONS (${att1.length}, ${conf1.length})`);
  // play the seat on screen through its board buttons until the game waits on the other seat (handoff)
  let handoff = false;
  for (let i = 0; i < 60 && !handoff; i++) {
    if (await d.locator('#handoff').count()) {
      handoff = true;
      break;
    }
    await advance(d);
    await d.waitForTimeout(200);
  }
  check(handoff, 'hot-seat: the board is covered when the other player is to move');
  if (handoff) {
    await shot(d, 'desktop-3-hotseat-handoff');
    // the board's keys do nothing behind the cover (Shift+L: the vision map panel), and work again once it is taken
    await d.locator('#board-host svg').first().hover().catch(() => undefined);
    await d.keyboard.press('Shift+L');
    await d.waitForTimeout(200);
    const behind = await d.locator('#vision-map-panel').count();
    const who = await d.locator('#handoff button').textContent();
    await d.click('#handoff button');
    check((await strip(d, 'seat')) !== '' && !(await d.locator('#handoff').count()), `handoff taken (${who})`);
    await d.keyboard.press('Shift+L');
    await d.waitForTimeout(200);
    const after = await d.locator('#vision-map-panel').count();
    if (after) await d.keyboard.press('Shift+L');
    check(behind === 0 && after === 1, `hot-seat: board keys are blocked behind the cover (Shift+L vision map: ${behind} panel(s) behind the cover, ${after} after the handoff)`);
  }
  await shot(d, 'desktop-4-hotseat-board');
  const seqBefore = await strip(d, 'seq');
  await d.reload();
  await ready(d);
  await d.click('#resume button[data-resume]');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await d.waitForFunction((s: string) => document.getElementById('net-strip')?.dataset.seq === s, seqBefore, { timeout: 20000 }).catch(() => undefined);
  check((await strip(d, 'seq')) === seqBefore, `a reload resumes the hot-seat game from the Resume list at result #${seqBefore}`);
  if (await d.locator('#handoff button').count()) await d.click('#handoff button');
  await topbarClick(d, '#btn-surrender');
  check(await d.locator('#surrender-dialog').count() === 1, 'surrender asks for confirmation');
  await shot(d, 'desktop-5-surrender-confirm');
  await d.click('#surrender-dialog button[data-act="surrender-yes"]');
  await d.waitForSelector('#game-over', { timeout: 10000 });
  check(/Player 1 wins[\s\S]*by surrender/.test(String(await d.locator('#game-over').textContent())), `surrender ends the game (game over dialog: ${String(await d.locator('#game-over').textContent()).trim()})`);
  const hsOver = await overHud(d);
  check(hsOver.ok, `hot-seat game over: the header reads "${hsOver.info}", timer shown ${hsOver.timer}, Surrender shown ${hsOver.surrender}`);
  await d.click('#game-over button[data-act="menu"]');

  // ── hot-seat with the cover OFF (Settings): the waiting seat gets the screen at once ─────────
  await d.click('#btn-settings');
  await menuCheck(d, 'Gameplay', 'hotseat_handoff_enabled', false);
  await d.click('#btn-back');
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'hotseat');
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await d.waitForFunction(() => Number(document.getElementById('net-strip')?.dataset.seq) >= 1, null, { timeout: 30000 });
  const n1 = await declareFormations(d, 'desktop-5b-nocover-p1-formations');
  await d.waitForFunction(() => /Player 2 — Declare Battle Formations/.test(document.querySelector('.uk-hud-prompt')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
  const covered = await d.locator('#handoff').count();
  const seatNow = await strip(d, 'seat');
  const n2 = await declareFormations(d, 'desktop-5c-nocover-p2-formations');
  await d.waitForTimeout(400);
  const nc2 = (await roomActions(d, 2, 'CONFIRM_FORMATIONS')).length;
  check(n1.shown && n2.shown && covered === 0 && seatNow === '2' && nc2 === 1,
    `hot-seat, cover off: after P1 confirms, P2 is shown at once (no cover: ${covered === 0}, seat ${seatNow}) and confirms its own formations ("${n2.title}"; P1 form ${n1.shown}, P2 confirms ${nc2}, problem "${await d.locator('.uk-hud-prompt [data-uk-problem]').textContent().catch(() => '')}")`);
  // Main._run_pause_menu_cascade: Escape with nothing else open opens the in-game Settings menu, Escape again closes it;
  // with the keyboard-shortcuts card open, Escape closes only the card (the top overlay first)
  await d.locator('#game #board-host').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await d.keyboard.press('Escape');
  const escMenu = d.locator('#settings-screen.settings-overlay .uk-settings');
  await escMenu.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  const escOpened = await escMenu.isVisible();
  const escReturn = await escMenu.locator('[data-uk-set-menu]').count();
  await shot(d, 'desktop-5b-esc-settings');
  await d.keyboard.press('Escape');
  await d.waitForTimeout(250);
  const escClosed = (await d.locator('#settings-screen').count()) === 0;
  await d.keyboard.press('?');
  const helpOpen = await d.locator('.uk-hotkey-help').isVisible().catch(() => false);
  await d.keyboard.press('Escape');
  await d.waitForTimeout(250);
  const helpThenEsc = { help: await d.locator('.uk-hotkey-help').isVisible().catch(() => false), settings: await d.locator('#settings-screen').count() };
  check(escOpened && escReturn === 1 && escClosed && helpOpen && !helpThenEsc.help && helpThenEsc.settings === 0,
    `Escape: opens the in-game Settings (Return to Main Menu ${escReturn}), Escape closes it (${escClosed}); with the hotkey card open (${helpOpen}) Escape closes only the card (card ${helpThenEsc.help}, settings ${helpThenEsc.settings})`);
  await topbarClick(d, '#btn-menu');
  await d.click('#btn-settings');
  await menuCheck(d, 'Gameplay', 'hotseat_handoff_enabled', true);
  await d.click('#btn-back');

  // ── vs AI ──────────────────────────────────────────────────────────────
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'vs_ai');
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  // the human plays seat 1 through its buttons; the AI answers as seat 2 in the page
  let aiActed = false;
  for (let i = 0; i < 200 && !aiActed; i++) {
    aiActed = await d.evaluate(() => {
      const st = (window as unknown as GameWindow).__game?.play?.local?.room;
      return st ? st.lastResult()?.by === 2 || (st.log?.some((r) => r.by === 2) ?? false) : false;
    });
    if (aiActed) break;
    if ((await strip(d, 'waiting')) === '1') await advance(d);
    await d.waitForTimeout(250);
  }
  check(aiActed, 'vs AI: the AI seat (P2) acts in the page');
  // the AI thinks in a Web Worker (ai-worker.ts); the topbar shows its status and pauses it
  const aiStatus = async (): Promise<{ status: string; text: string }> => d.evaluate(() => {
    const el = document.querySelector('#ai-status') as HTMLElement | null;
    return { status: el?.dataset.status ?? '', text: el?.textContent ?? '' };
  });
  const st0 = await aiStatus();
  check(/^AI (thinking|waiting|paused|: game over)/.test(st0.text), `vs AI: the topbar shows the AI's status (${st0.text})`);
  check(await d.evaluate(() => (window as unknown as GameWindow).__game?.play?.ai?.worker instanceof Worker), 'vs AI: the AI seat runs in a Web Worker');
  await topbarClick(d, '#btn-ai-pause');
  let paused = false;
  for (let i = 0; i < 40 && !paused; i++) {
    paused = (await aiStatus()).status === 'paused';
    if (!paused) await d.waitForTimeout(250);
  }
  check(paused && (await d.locator('#btn-ai-pause').textContent()) === 'Resume AI', `vs AI: Pause AI pauses the seat (${(await aiStatus()).text})`);
  await shot(d, 'desktop-6-vs-ai-paused');
  await topbarClick(d, '#btn-ai-pause');
  let resumed = false;
  for (let i = 0; i < 40 && !resumed; i++) {
    resumed = (await aiStatus()).status !== 'paused';
    if (!resumed) await d.waitForTimeout(250);
  }
  check(resumed && (await d.locator('#btn-ai-pause').textContent()) === 'Pause AI', `vs AI: Resume AI resumes it (${(await aiStatus()).text})`);
  // Main._setup_ai_suggestion_button (AI4, Phase 5 row 10): "Suggest (K)" asks the AI what it would do for the seat that
  // owes the decision; the card shows it (nothing is dispatched); Escape closes the card (and does not open Settings)
  const sq0 = await strip(d, 'seq');
  const sugBtn = await d.locator('#ai-suggest').count();
  await d.keyboard.press('k');
  await d.waitForSelector('#ai-suggestion', { timeout: 30000 }).catch(() => undefined);
  const card = await d.evaluate(() => { const e = document.getElementById('ai-suggestion'); return e ? { type: e.dataset.type ?? '', player: e.dataset.player ?? '', candidates: e.dataset.candidates ?? '' } : null; });
  await shot(d, 'desktop-6b-vs-ai-suggest-k');
  const sameSeq = (await strip(d, 'seq')) === sq0;
  await d.keyboard.press('Escape');
  await d.waitForTimeout(250);
  check(sugBtn === 1 && card !== null && card.type !== '' && sameSeq && (await d.locator('#ai-suggestion').count()) === 0 && (await d.locator('#settings-screen').count()) === 0,
    `vs AI: Suggest (K) — button ${sugBtn}, K shows the AI's suggestion ${JSON.stringify(card)} without acting (seq unchanged ${sameSeq}); Escape closes the card, not into Settings`);
  await shot(d, 'desktop-6-vs-ai');
  await topbarClick(d, '#btn-menu');

  // ── vs AI, the AI wins the deployment roll-off (Custodes vs tutorial Orks, seed 1) ──
  // AIPlayer._ai_suppressed_for_roll_off: the AI stays out of the roll-offs while a human plays;
  // Main.gd's roll-off dialog lets the human roll for it and acknowledge its choice (deploy second).
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'vs_ai');
  await d.selectOption('#p1-army', 'adeptus_custodes');
  await d.selectOption('#p2-army', 'tutorial_orks');
  await d.fill('#seed', '1');
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  const roomView = (): Promise<{ phase: number; winner: number; chose: string }> => d.evaluate(() => {
    const r = (window as unknown as GameWindow).__game?.play?.local?.room;
    const ch = r?.log?.find((e) => e.action?.type === 'CHOOSE_DEPLOYMENT');
    return { phase: Number(r?.state.meta?.phase ?? -1), winner: Number(r?.state.meta?.roll_off_winner ?? 0), chose: ch ? `P${ch.by} ${ch.action?.choice}` : '' };
  });
  const dialogs: string[] = [];
  let shotTaken = false;
  for (let i = 0; i < 240; i++) {
    const v = await roomView();
    if (v.phase > 3 || v.chose !== '') break;
    const dlg = d.locator('#rolloff-ai');
    if (await dlg.count()) {
      const type = (await dlg.getAttribute('data-type')) ?? '';
      if (dialogs.at(-1) !== type) dialogs.push(type);
      if (type === 'CHOOSE_DEPLOYMENT' && !shotTaken) {
        shotTaken = true;
        await shot(d, 'desktop-6b-vs-ai-rolloff');
      }
      await d.click('#rolloff-ai button[data-act="rolloff-ai"]').catch(() => undefined);
    } else if ((await strip(d, 'waiting')) === '1') {
      const roll = d.locator('button[data-action-type="ROLL_OFF_DEPLOYMENT"]:not([disabled])').first();
      if (await roll.count()) await roll.click({ timeout: 3000 }).catch(() => undefined);
      else await advance(d);
    }
    await d.waitForTimeout(250);
  }
  const ro = await roomView();
  check(ro.winner === 2 && dialogs.includes('CHOOSE_DEPLOYMENT') && ro.chose === 'P2 second', `vs AI roll-off won by the AI: the human acknowledges, the AI deploys second (winner P${ro.winner}, dialogs ${dialogs.join(' > ') || 'none'}, choice ${ro.chose || 'none'}, phase ${ro.phase})`);
  await topbarClick(d, '#btn-menu');

  // ── online: desktop hosts, a phone joins ───────────────────────────────
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'host');
  await d.click('#btn-start');
  await d.waitForSelector('#lobby-code', { timeout: 30000 });
  const code = String(await d.locator('#lobby-code').textContent());
  const invite = await d.inputValue('#invite-link');
  check(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/.test(code) && invite.includes('#join='), `host shows the relay code ${code} and an invite link`);
  await shot(d, 'desktop-7-host-lobby');

  const phone = await newPage('phone', { ...devices['iPhone 13'] });
  const p = phone.page;
  logPages = [d, p];
  await p.goto(`${base}/`);
  await ready(p);
  await p.click('#btn-settings');
  await p.fill('#set-relay', relayUrl);
  await p.click('#btn-save-settings');
  await p.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await ready(p);
  await p.waitForSelector('#game #board-host svg', { timeout: 60000 });
  check((await strip(p, 'mode')) === 'join' && (await strip(p, 'seat')) === '2', 'the phone joined from the invite link as P2');
  await d.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
  check(await d.locator('#lobby-panel').count() === 0 && /P2 online/.test(String(await d.locator('#presence').textContent())), 'the host sees P2 online (lobby panel closed)');
  const onProfiles = [await profile(d), await profile(p)];
  check(onProfiles.every((x) => JSON.stringify(x) === JSON.stringify(expectProfile)), `new online game: meta.rules_profile on host ${JSON.stringify(onProfiles[0])}, phone ${JSON.stringify(onProfiles[1])}`);
  // Battle Formations over the relay: the host (P1) confirms its form, then the PHONE (P2) gets its own and declares
  const fh = await declareFormations(d, 'desktop-7b-host-formations');
  const f2 = await declareFormations(p, 'phone-0-formations');
  await d.waitForTimeout(800);
  const att2 = await roomActions(d, 2, 'DECLARE_LEADER_ATTACHMENT');
  const conf2 = await roomActions(d, 2, 'CONFIRM_FORMATIONS');
  check(fh.shown && f2.shown && (f2.character === '' || att2.some((a) => a.character_id === f2.character && a.bodyguard_id === f2.bodyguard)) && conf2.length === 1,
    `online: the phone's Battle Formations form ("${f2.title}"), ${f2.character || 'no leader row'} -> ${f2.bodyguard || '-'}, confirmed over the relay (host room: ${att2.length} attachment(s), ${conf2.length} confirm)${conf2.length === 1 ? '' : `; host seq ${await strip(d, 'seq')}, phone seq ${await strip(p, 'seq')}, host log ${JSON.stringify(await d.evaluate(() => ((window as unknown as { __game?: { play?: { hosted?: { room?: { log?: Array<{ by?: number; action?: { type?: string } }> } } } } }).__game?.play?.hosted?.room?.log ?? []).slice(-6).map((r) => `P${r.by} ${r.action?.type}`)))}, phone problem "${await p.locator('.uk-hud-prompt [data-uk-problem]').textContent().catch(() => '?')}", phone lines ${JSON.stringify(await p.evaluate(() => ((window as unknown as GameWindow).__game?.lines ?? []).slice(-6)))}`}`);
  await d.waitForSelector('#timer:not([hidden])', { timeout: 15000 }).catch(() => undefined);
  const timerText = String(await d.locator('#timer').textContent());
  check(/\d:\d\d/.test(timerText), `turn timer HUD counts on the host (${timerText})`);
  // the formations just sent: both pages settle on the same result first (the relay delivers in order)
  for (let i = 0; i < 50 && (await strip(p, 'seq')) !== (await strip(d, 'seq')); i++) await d.waitForTimeout(200);
  check((await strip(p, 'seq')) === (await strip(d, 'seq')) && (await strip(p, 'desyncs')) === '0', `phone and host at the same result (#${await strip(d, 'seq')}), no desync (phone #${await strip(p, 'seq')}, desyncs ${await strip(p, 'desyncs')}${(await strip(p, 'desyncs')) === '0' ? '' : `: ${await p.evaluate(() => JSON.stringify((window as unknown as { __game?: { play?: { client(): { desyncs: unknown[] } | null } } }).__game?.play?.client()?.desyncs ?? null))}; host log ${JSON.stringify(await d.evaluate(() => ((window as unknown as { __game?: { play?: { hosted?: { room?: { log?: Array<{ seq?: number; by?: number; action?: { type?: string } }> } } } } }).__game?.play?.hosted?.room?.log ?? []).map((r) => `#${r.seq} P${r.by} ${r.action?.type}`)))}`})`);
  await shot(p, 'phone-1-joined');
  await shot(d, 'desktop-8-host-playing');

  // the phone goes away: the host gets the P2-41 disconnect dialog
  await phone.ctx.close();
  await d.waitForSelector('#disconnect-dialog', { timeout: 15000 });
  check(/Player 2 has disconnected/.test(String(await d.locator('#disconnect-dialog').textContent())) && Number(await d.locator('#disconnect-dialog .countdown').getAttribute('data-seconds')) > 50, 'host: disconnect dialog with the 60 s reconnection grace');
  await shot(d, 'desktop-9-disconnect');
  // the phone comes back from its menu's Resume list (same browser storage: a new page of the same context is gone,
  // so the phone reopens the invite, which resumes the stored seat)
  const phone2 = await newPage('phone2', { ...devices['iPhone 13'] });
  const p2 = phone2.page;
  await p2.goto(`${base}/`);
  await ready(p2);
  await p2.click('#btn-settings');
  await p2.fill('#set-relay', relayUrl);
  await p2.click('#btn-save-settings');
  await p2.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await ready(p2);
  await p2.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await d.waitForFunction(() => !document.getElementById('disconnect-dialog'), null, { timeout: 15000 }).catch(() => undefined);
  check(await d.locator('#disconnect-dialog').count() === 0, 'the dialog closes when P2 reconnects');
  // the HOST leaves the relay: the phone waits for a new code; the host resumes from its menu (a new code and invite),
  // and the new invite link opened in the phone's SAME tab (a same-document #join= navigation) joins it (Z3)
  const seqAtLeave = await strip(d, 'seq');
  logPages = [d, p2];
  await topbarClick(d, '#btn-menu');
  // (the phone first shows the DisconnectDialog for P1, then waits for a new code: "host left" in the top bar)
  await p2.waitForFunction(() => /host left/.test(document.getElementById('presence')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
  check(/host left/.test(String(await p2.locator('#presence').textContent())) && /Player 1 has disconnected/.test(String(await p2.locator('#disconnect-dialog').textContent().catch(() => ''))),
    `phone: the host left (presence "${String(await p2.locator('#presence').textContent())}", dialog "${String(await p2.locator('#overlay').textContent()).trim().slice(0, 80)}")`);
  await shot(p2, 'phone-1b-host-gone');
  await d.click('#resume [data-resume][data-role="host"]');
  await d.waitForSelector('#lobby-code', { timeout: 30000 });
  const code2 = String(await d.locator('#lobby-code').textContent());
  const invite2 = await d.inputValue('#invite-link');
  check(code2 !== code && invite2.includes('#join='), `the host resumes with a new code ${code2} and invite link`);
  const phoneUrl = p2.url();
  await p2.goto(invite2.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await p2.waitForFunction(() => !/host left/.test(document.getElementById('presence')?.textContent ?? '') && document.querySelector('#game #board-host svg') !== null && document.querySelector('#net-strip')?.getAttribute('data-seq') !== '', null, { timeout: 60000 }).catch(() => undefined);
  await d.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
  for (let i = 0; i < 50 && (await strip(p2, 'seq')) !== (await strip(d, 'seq')); i++) await d.waitForTimeout(200);
  check(new URL(phoneUrl).pathname === new URL(p2.url()).pathname && (await p2.locator('#host-gone, #disconnect-dialog').count()) === 0 && (await strip(p2, 'mode')) === 'join' && (await strip(p2, 'seat')) === '2'
    && (await p2.evaluate(() => ((window as unknown as GameWindow).__game?.lines ?? []).some((l) => /while the host is gone: joining it/.test(l))))
    && /P2 online/.test(String(await d.locator('#presence').textContent())) && (await strip(p2, 'seq')) === (await strip(d, 'seq')) && (await strip(d, 'seq')) === seqAtLeave && (await strip(p2, 'desyncs')) === '0',
    `the new invite opened in the same tab rejoins: phone P${await strip(p2, 'seat')} at #${await strip(p2, 'seq')}, host #${await strip(d, 'seq')} (left at #${seqAtLeave}), host sees "${String(await d.locator('#presence').textContent())}", desyncs ${await strip(p2, 'desyncs')}`);
  await shot(p2, 'phone-1c-rejoined-same-tab');
  // the phone surrenders
  await topbarClick(p2, '#btn-surrender');
  await p2.click('#surrender-dialog button[data-act="surrender-yes"]');
  await p2.waitForSelector('#game-over', { timeout: 15000 });
  await d.waitForSelector('#game-over', { timeout: 15000 });
  check(/Defeat/.test(String(await p2.locator('#game-over').textContent())) && /Victory/.test(String(await d.locator('#game-over').textContent())), 'surrender over the relay: Defeat on the phone, Victory on the host');
  for (const [who, pg] of [['host', d], ['phone', p2]] as const) {
    const o = await overHud(pg);
    check(o.ok, `online game over (${who}): the header reads "${o.info}", timer shown ${o.timer}, Surrender shown ${o.surrender}`);
    const k = await overKit(pg);
    check(k.ok, `online concede (${who}): the phase bar reads "${k.strip}", End enabled ${k.endOn}, stratagem Use enabled ${k.stratOn}`);
  }
  await shot(p2, 'phone-2-game-over');
  await shot(d, 'desktop-10-game-over');
  await p2.click('#game-over button[data-act="menu"]');
  await shot(p2, 'phone-3-menu');

  // ── online turn timeout: a 3 s turn timer and nobody acts — the room ends the game ('turn_timeout', two consecutive
  // timeouts of the seat waited on); the HUD goes inert as on a concede (UiModel.gameOver)
  await d.click('#game-over button[data-act="menu"]');
  await d.click('#btn-settings');
  await d.fill('#set-timer', '3');
  await d.click('#btn-save-settings');
  await d.click('#btn-back');
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'host');
  await d.click('#btn-start');
  await d.waitForSelector('#lobby-code', { timeout: 30000 });
  const invite3 = await d.inputValue('#invite-link');
  await p2.goto(invite3.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
  await p2.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await d.waitForSelector('#game-over', { timeout: 90000 }).catch(() => undefined);
  await p2.waitForSelector('#game-over', { timeout: 15000 }).catch(() => undefined);
  const why = [String(await d.locator('#game-over').textContent().catch(() => '')), String(await p2.locator('#game-over').textContent().catch(() => ''))];
  check(why.every((t) => /on turn timeouts/.test(t)), `online turn timeout ends the game on both seats (host "${why[0].trim()}", phone "${why[1].trim()}")`);
  for (const [who, pg] of [['host', d], ['phone', p2]] as const) {
    const o = await overHud(pg);
    const k = await overKit(pg);
    check(o.ok && k.ok, `online turn timeout (${who}): header "${o.info}", timer shown ${o.timer}, Surrender shown ${o.surrender}; phase bar "${k.strip}", End enabled ${k.endOn}, stratagem Use enabled ${k.stratOn}`);
  }
  await shot(p2, 'phone-4-timeout-game-over');
  await p2.click('#game-over button[data-act="menu"]');
  await d.click('#game-over button[data-act="menu"]');
  await d.click('#btn-settings');
  await d.fill('#set-timer', '90');
  await d.click('#btn-save-settings');
  await d.click('#btn-back');

  // ── P2-41 "Continue in single-player" (AI1 audit row 4): (a) the guest leaves, the HOST continues vs the AI (AI on P2);
  // (b) the host leaves, the GUEST continues vs the AI on P1, which is to move first (Battle Formations) and must act alone
  const hostGame = async (): Promise<string> => {
    await d.click('#btn-new');
    await d.waitForSelector('#btn-start', { timeout: 60000 });
    await d.selectOption('#mode', 'host');
    await d.click('#btn-start');
    await d.waitForSelector('#lobby-code', { timeout: 30000 });
    return d.inputValue('#invite-link');
  };
  const roomInfo = (page: Page) => page.evaluate(() => {
    type R = { room?: { log?: Array<{ seq?: number; by?: number; action?: { type?: string } }>; currentSeq?: number } };
    const g = (window as unknown as { __game?: { play?: { local?: R; hosted?: R; roomId?: string; cfg?: { mode?: string; aiSeat?: number } }; lines?: string[] } }).__game;
    const room = (g?.play?.local ?? g?.play?.hosted)?.room;
    return { roomId: g?.play?.roomId ?? '', mode: g?.play?.cfg?.mode ?? '', aiSeat: g?.play?.cfg?.aiSeat ?? 0, local: g?.play?.local !== undefined && g?.play?.local !== null, seq: Number(room?.currentSeq ?? -1), firstSeq: Number(room?.log?.[0]?.seq ?? -1), log: (room?.log ?? []).map((r) => `P${r.by} ${r.action?.type}`), noted: (g?.lines ?? []).filter((l) => /Continuing in single-player/.test(l)) };
  });
  {
    const inv = await hostGame();
    const guest = await newPage('phone-sp', { ...devices['iPhone 13'] });
    const g = guest.page;
    await g.goto(`${base}/`);
    await ready(g);
    await g.click('#btn-settings');
    await g.fill('#set-relay', relayUrl);
    await g.click('#btn-save-settings');
    await g.goto(inv.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
    await g.waitForSelector('#game #board-host svg', { timeout: 60000 });
    await d.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
    const hostRoom = (await roomInfo(d)).roomId;
    const seqAtLeave = (await roomInfo(d)).seq;
    await guest.ctx.close();
    await d.waitForSelector('#disconnect-dialog button[data-act="dc-ai"]:not([disabled])', { timeout: 15000 }).catch(() => undefined);
    check(await d.locator('#disconnect-dialog button[data-act="dc-ai"]:not([disabled])').count() === 1, 'host: the disconnect dialog offers "Continue in single-player" (enabled)');
    await shot(d, 'desktop-11-disconnect-continue-offer');
    await d.click('#disconnect-dialog button[data-act="dc-ai"]');
    await d.waitForFunction(() => document.querySelector('#net-strip')?.getAttribute('data-mode') === 'vs_ai', null, { timeout: 60000 }).catch(() => undefined);
    const hf = await declareFormations(d, 'desktop-11b-continue-formations');
    for (let i = 0; i < 100 && !(await roomActions(d, 2, 'CONFIRM_FORMATIONS')).length; i++) await d.waitForTimeout(300);
    const ri = await roomInfo(d);
    const aiConf = await roomActions(d, 2, 'CONFIRM_FORMATIONS');
    // the hosted Room goes on (R1 patch c): same room id, the next result follows the online game's last one
    check((await strip(d, 'mode')) === 'vs_ai' && (await strip(d, 'seat')) === '1' && ri.local && ri.aiSeat === 2 && ri.roomId === hostRoom && ri.firstSeq === seqAtLeave + 1 && (await d.locator('#disconnect-dialog').count()) === 0
      && hf.shown && aiConf.length === 1 && ri.noted.some((l) => /Continuing in single-player — Player 2 is now AI/.test(l)),
      `host continues in single-player: mode ${await strip(d, 'mode')}, seat ${await strip(d, 'seat')}, AI seat ${ri.aiSeat}, local room ${ri.local} (${ri.roomId} from ${hostRoom}, first result #${ri.firstSeq} after #${seqAtLeave}); the human's form shown ${hf.shown}, the AI (P2) confirmed its formations ${aiConf.length}x after the human's; dialog ${await d.locator('#disconnect-dialog').count()}; noted ${JSON.stringify(ri.noted)}; room log ${JSON.stringify(ri.log.slice(-6))}`);
    await shot(d, 'desktop-12-continued-vs-ai');
    const seqAtMenu = ri.seq;
    await topbarClick(d, '#btn-menu');
    await d.waitForSelector('#btn-new', { timeout: 15000 });
    // Resume reopens the continued game (the stored room was replaced: vs AI, P2 the AI, at the same result)
    const row = d.locator(`#resume [data-resume="${hostRoom}"][data-role="host"]`);
    check(await row.count() === 1, `the Resume list holds ${hostRoom}, now the continued game`);
    if (await row.count()) {
      await row.first().click();
      await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
      await d.waitForFunction(() => document.querySelector('#net-strip')?.getAttribute('data-mode') === 'vs_ai', null, { timeout: 30000 }).catch(() => undefined);
      const rr = await roomInfo(d);
      check(rr.mode === 'vs_ai' && rr.aiSeat === 2 && rr.roomId === hostRoom && rr.seq >= seqAtMenu, `Resume reopens it as vs AI (mode ${rr.mode}, AI seat ${rr.aiSeat}, seq ${rr.seq} >= #${seqAtMenu})`);
      await topbarClick(d, '#btn-menu');
      await d.waitForSelector('#btn-new', { timeout: 15000 });
    }
  }
  {
    const inv = await hostGame();
    const guest = await newPage('phone-sp2', { ...devices['iPhone 13'] });
    const g = guest.page;
    logPages = [d, g];
    await g.goto(`${base}/`);
    await ready(g);
    await g.click('#btn-settings');
    await g.fill('#set-relay', relayUrl);
    await g.click('#btn-save-settings');
    await g.goto(inv.replace(/^https?:\/\/[^/]+/, base.replace(/\/game$/, '')));
    await g.waitForSelector('#game #board-host svg', { timeout: 60000 });
    await d.waitForFunction(() => !document.getElementById('lobby-panel'), null, { timeout: 15000 }).catch(() => undefined);
    await topbarClick(d, '#btn-menu'); // the host leaves (P1 has not declared its formations yet: P1 is to move)
    await g.waitForSelector('#overlay button[data-act="dc-ai"]', { timeout: 15000 }).catch(() => undefined);
    check(await g.locator('#overlay button[data-act="dc-ai"]:not([disabled])').count() >= 1, 'phone: the host left -> "Continue in single-player" offered');
    await shot(g, 'phone-5-host-gone-continue-offer');
    await g.locator('#overlay button[data-act="dc-ai"]').first().click();
    await g.waitForFunction(() => document.querySelector('#net-strip')?.getAttribute('data-mode') === 'vs_ai', null, { timeout: 60000 }).catch(() => undefined);
    for (let i = 0; i < 100 && !(await roomActions(g, 1, 'CONFIRM_FORMATIONS')).length; i++) await g.waitForTimeout(300);
    const p1Conf = await roomActions(g, 1, 'CONFIRM_FORMATIONS');
    const gf = await declareFormations(g, 'phone-5b-continue-formations');
    await g.waitForTimeout(800);
    const ri = await roomInfo(g);
    check((await strip(g, 'mode')) === 'vs_ai' && (await strip(g, 'seat')) === '2' && ri.aiSeat === 1 && ri.firstSeq > 1 && p1Conf.length === 1 && gf.shown && (await roomActions(g, 2, 'CONFIRM_FORMATIONS')).length === 1
      && ri.noted.some((l) => /Continuing in single-player — Player 1 is now AI/.test(l)),
      `guest continues in single-player: mode ${await strip(g, 'mode')}, seat ${await strip(g, 'seat')}, AI seat ${ri.aiSeat}; the AI (P1, to move) confirmed its formations with no input (${p1Conf.length}x), then the phone its own (form shown ${gf.shown}); noted ${JSON.stringify(ri.noted)}; room log ${JSON.stringify(ri.log.slice(-6))}`);
    await shot(g, 'phone-6-continued-vs-ai');
    await guest.ctx.close();
    logPages = [d];
  }

  // ── hot-seat on a phone: the "Pass the device" cover (AI1 audit row 2: it was asserted on desktop only) ──
  {
    const ph = await newPage('phone-hotseat', { ...devices['iPhone 13'] });
    const q = ph.page;
    await q.goto(`${base}/`);
    await ready(q);
    await q.click('#btn-new');
    await q.waitForSelector('#btn-start', { timeout: 60000 });
    await q.selectOption('#mode', 'hotseat');
    await q.click('#btn-start');
    await q.waitForSelector('#game #board-host svg', { timeout: 60000 });
    await declareFormations(q, 'phone-hotseat-formations');
    let covered = false;
    for (let i = 0; i < 60 && !covered; i++) {
      covered = (await q.locator('#handoff').count()) > 0;
      if (!covered) {
        await advance(q);
        await q.waitForTimeout(200);
      }
    }
    const btn = q.locator('#handoff button');
    const box = covered ? await btn.boundingBox() : null;
    const vp = q.viewportSize();
    const onScreen = box !== null && vp !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height;
    const label = covered ? String(await btn.textContent()) : '';
    await shot(q, 'phone-hotseat-handoff');
    check(covered && onScreen && (await q.locator('#handoff').isVisible()), `phone hot-seat: the board is covered for the other player, its button on screen ("${label}", ${box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : 'no box'} in ${vp?.width}x${vp?.height})`);
    // the cover takes every tap: the screen's corners and centre, the board's centre and the top bar land on it (the shade
    // alone is a box-shadow, which taps go through)
    const taps = covered ? await q.evaluate(() => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const bh = document.getElementById('board-host')!.getBoundingClientRect();
      const pts: Array<[string, number, number]> = [['top-left', 8, 8], ['top-right', w - 8, 8], ['bottom-left', 8, h - 8], ['bottom-right', w - 8, h - 8], ['centre', w / 2, h / 2], ['board', bh.left + bh.width / 2, bh.top + bh.height / 2], ['topbar', 40, 20]];
      return pts.map(([at, x, y]) => {
        const el = document.elementFromPoint(x, y);
        return { at, on: el === null ? 'none' : el.closest('#overlay') ? 'cover' : el.closest('#board-host') ? 'BOARD' : el.closest('#topbar') ? 'TOPBAR' : 'other' };
      });
    }) : [];
    check(covered && taps.every((t) => t.on === 'cover'), `phone hot-seat: every tap lands on the cover, none on the board or top bar (${taps.map((t) => `${t.at} ${t.on}`).join(', ')})`);
    if (covered) {
      const before = await strip(q, 'seat');
      await btn.tap();
      await q.waitForTimeout(300);
      check((await q.locator('#handoff').count()) === 0 && (await strip(q, 'seat')) !== before, `phone hot-seat: tapping "${label}" uncovers the board for that player (seat ${before} -> ${await strip(q, 'seat')})`);
    }
    await ph.ctx.close();
  }

  // ── PWA: manifest, service worker, offline ─────────────────────────────
  const man = await d.evaluate(async () => (await fetch('./manifest.webmanifest')).json());
  check(man.display === 'standalone' && man.icons?.length >= 2, 'web app manifest (standalone, icons)');
  await d.reload();
  await ready(d);
  await d.waitForFunction(async () => (await navigator.serviceWorker?.getRegistration())?.active !== undefined, null, { timeout: 30000 }).catch(() => undefined);
  await d.reload();
  await ready(d);
  const controlled = await d.evaluate(() => navigator.serviceWorker.controller !== null);
  check(controlled, 'the service worker controls the page');
  await desk.ctx.setOffline(true);
  await d.reload();
  await ready(d).catch(() => undefined);
  check(String(await d.locator('#version').textContent().catch(() => '')).startsWith(`v${VERSION}`), 'offline: the menu loads from the service worker cache');
  await shot(d, 'desktop-11-offline-menu');
  await desk.ctx.setOffline(false);
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of logPages) say(`app log (${pg === logPages[0] ? 'desktop' : 'phone'}):\n${await pg.evaluate(() => ((window as unknown as GameWindow).__game?.lines ?? []).slice(-30).join('\n')).catch(() => '?')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  await relay?.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
