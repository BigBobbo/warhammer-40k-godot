// End-to-end, builder -> game: the web equivalent of the Godot windowed scenario
// 40k/tests/scenarios/sp/ork11e_enh_builder_cloud_army.json (WP-O5, Codex: Orks 11e).
//
// 1. The builder half: e2e-orks-codex.mjs, unchanged, against this script's own relay. It builds the
//    Taktikal Brigade army in the real builder page (Playwright) and saves it to the cloud as WPO5_E2E_Orks.
// 2. The game half, in the web game app (web/apps/game, production build), desktop and iPhone 13, by
//    real clicks, as the scenario does on Godot's main menu:
//      Settings → relay server = this relay → New game → "Refresh Cloud Armies" → the army is listed as
//      "WPO5 E2E Orks (Cloud)" → picked for Player 1 (hot-seat) → Start ("Downloading armies...") →
//      the game starts with the cloud army. Then the scenario's checks on the started game's state:
//      - the Warboss and the Kommandos are P1 units; P1's detachment is Taktikal Brigade;
//      - OrkEnhancements11e.has(Warboss, kill_kommanda), has(Kommandos, throat_slittas);
//      - ArmyListManager.validate_army_construction_11e: no "Codex: Orks" warning on the cloud army;
//      - OrkAbilities11e.attack_mods(Kommandos, a P2 INFANTRY unit (not MONSTER / VEHICLE), Choppa, melee)
//        has lethal (Throat-slittas);
//      - Battle Formations offers the Kommandos to the Warboss ("Attach Warboss to Kommandos"); a click on
//        it, then on Confirm Battle Formations, records player_formations[1].leader_attachments[Warboss] =
//        Kommandos. (The web game lists the FORMATIONS offers as phase-panel buttons; Godot's
//        FormationsDeclarationDialog form, ui-kit formationsRequest, is not mounted by the game app.)
//
// The relay's army GETs are shared across players (relay-server.js handleArmies), so the game lists the
// builder's army whatever player id each page has.
//
// Run:  cd web && npm run test:e2e:orks-game     (SKIP_BUILD=1 reuses the last game build)
// Screenshots: E2E_SHOT_DIR, else web/test-results/screenshots/e2e-orks-codex-game/.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const ARMY_NAME = process.env.E2E_ARMY_NAME || 'WPO5_E2E_Orks';
const ARMY_LABEL = 'WPO5 E2E Orks (Cloud)';
const SHOT_DIR = process.env.E2E_SHOT_DIR || join(web, 'test-results', 'screenshots', 'e2e-orks-codex-game');
mkdirSync(SHOT_DIR, { recursive: true });

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const server = await startRelay();
const BASE = server.base;
const RELAY_WS = BASE.replace(/^http/, 'ws');
let preview = null;
let browser = null;
let exitCode = 1;
try {
  // --- 1. builder half ----------------------------------------------------------
  console.log('[builder half] e2e-orks-codex.mjs against', BASE);
  const builderExit = await new Promise((res) => {
    const p = spawn(process.execPath, [join(here, 'e2e-orks-codex.mjs')], { stdio: 'inherit', env: { ...process.env, E2E_BASE: BASE, E2E_ARMY_NAME: ARMY_NAME, E2E_SHOT_DIR: SHOT_DIR } });
    p.on('exit', (code) => res(code ?? 1));
  });
  check('builder half passed (army saved to the cloud)', builderExit === 0, `exit ${builderExit}`);
  const listed = await (await fetch(`${BASE}/api/armies`)).json();
  check('the relay lists the saved army', (listed.armies ?? []).some((a) => a.army_name === ARMY_NAME), JSON.stringify(listed));

  // --- 2. game half: the web game app ---------------------------------------------
  const { build, preview: vitePreview } = await import('vite');
  const configFile = join(web, 'apps', 'game', 'vite.config.mjs');
  const outDir = join(web, '.build', 'game-e2e-cloud');
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  preview = await vitePreview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const url0 = preview.resolvedUrls.local[0];
  const gameUrl = url0.replace(/\/$/, '') + (url0.endsWith('/game/') ? '' : '/game');
  console.log(`[game half] web game ${gameUrl}/ · relay ${RELAY_WS}`);

  const { engineDataFromJson, ENGINE_DATA_FILES } = await import('@w40k/engine/engine-context');
  const { orks } = await import('@w40k/engine/codex');
  const readGenerated = (f) => JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@w40k/engine/data/generated/${f}`)), 'utf8'));
  const files = {};
  for (const f of ENGINE_DATA_FILES) files[f] = readGenerated(f);
  const tables = { ...engineDataFromJson(files), armyTables: readGenerated('army-40kdc.json') };
  const E = orks.orkEnhancements;

  browser = await chromium.launch(launchOptions());
  for (const [name, ctxOpts] of [['desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }], ['phone', { ...devices['iPhone 13'] }]]) {
    console.log(`[game half: ${name}]`);
    const ctx = await browser.newContext(ctxOpts);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const ready = () => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.goto(`${gameUrl}/`);
    await ready();
    // Settings → relay server (the relay the builder saved to)
    await page.click('#btn-settings');
    await page.fill('#set-relay', RELAY_WS);
    await page.click('#btn-save-settings');
    await page.reload();
    await ready();
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    check(`${name}: "Army Lists:" row with Army Builder (browser) and Refresh Cloud Armies`,
      (await page.locator('#army-lists').textContent()).includes('Army Lists:') && (await page.locator('#btn-army-builder').textContent()) === 'Army Builder (browser)' && (await page.locator('#btn-refresh-cloud').textContent()) === 'Refresh Cloud Armies');
    await page.click('#btn-refresh-cloud');
    const option = page.locator(`#p1-army option[value="${ARMY_NAME}"]`);
    await option.waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    const label = (await option.count()) ? await option.textContent() : '';
    check(`${name}: Refresh Cloud Armies lists the builder's army as "${ARMY_LABEL}"`, label === ARMY_LABEL, label);
    check(`${name}: a cloud army is listed, not auto-selected`, (await page.inputValue('#p1-army')) !== ARMY_NAME);
    await page.selectOption('#mode', 'hotseat');
    await page.selectOption('#p1-army', ARMY_NAME);
    await page.selectOption('#p2-army', 'adeptus_custodes');
    await page.screenshot({ path: join(SHOT_DIR, `${name}-1-new-game-cloud-army-selected.png`), fullPage: true });
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    check(`${name}: Start downloads the cloud army and starts the game (board mounted)`, (await page.locator('#game #board-host svg').count()) > 0, await page.locator('#setup-problems').textContent().catch(() => ''));
    const stateOf = () => page.evaluate(() => JSON.stringify(window.__game?.play?.local?.room?.state ?? null)).then((s) => JSON.parse(s));
    const state = await stateOf();
    if (state === null) {
      check(`${name}: game state readable`, false);
      await ctx.close();
      continue;
    }
    const unitsOf = (p, n) => Object.keys(state.units).filter((id) => Number(state.units[id].owner) === p && String(state.units[id].meta?.name ?? '') === n);
    const wb = unitsOf(1, 'Warboss')[0] ?? '';
    const ko = unitsOf(1, 'Kommandos')[0] ?? '';
    check(`${name}: the cloud army's Warboss and Kommandos are in the game`, wb !== '' && ko !== '', `${wb} / ${ko}`);
    check(`${name}: P1 detachment is Taktikal Brigade`, String(state.factions?.['1']?.detachment ?? '') === 'Taktikal Brigade', String(state.factions?.['1']?.detachment));
    check(`${name}: codex module recognises Kill Kommanda (Warboss) and Throat-slittas (Kommandos)`,
      wb !== '' && ko !== '' && E.has(state, state.units[wb], 'kill_kommanda') === true && E.has(state, state.units[ko], 'throat_slittas') === true,
      `${JSON.stringify(state.units[wb]?.meta?.enhancements)} / ${JSON.stringify(state.units[ko]?.meta?.enhancements)}`);
    const target = Object.values(state.units).find((t) => {
      const kw = t.meta?.keywords ?? [];
      return Number(t.owner) === 2 && kw.includes('INFANTRY') && !kw.includes('MONSTER') && !kw.includes('VEHICLE');
    });
    const ctxE = { ctx: { codex: null, data: {} }, state };
    const mods = target && ko !== '' ? orks.orkAbilitiesCombat.attackModsWithEnhancements(ctxE, state.units[ko], target, { name: 'Choppa', type: 'Melee' }, true, state, []) : {};
    check(`${name}: Throat-slittas in force: the Kommandos' melee has [LETHAL HITS] against a P2 INFANTRY unit`, mods.lethal === true, target ? JSON.stringify(mods.sources ?? []) : 'no P2 infantry');

    // Battle Formations. Godot shows FormationsDeclarationDialog (a leader dropdown per CHARACTER, then
    // "Confirm Formations"); the web game app lists the same FORMATIONS offers as action buttons in its
    // phase panel (one per leader attachment, then CONFIRM_FORMATIONS), so those are what is clicked here.
    const attach = page.locator('#game button[data-action-type="DECLARE_LEADER_ATTACHMENT"]', { hasText: 'Attach Warboss to Kommandos' });
    await attach.first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => undefined);
    const offered = await page.locator('#game button[data-action-type="DECLARE_LEADER_ATTACHMENT"]').evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
    console.log(`  leader attachments offered: ${offered.join(' | ')}`);
    check(`${name}: Battle Formations offers the Kommandos as a bodyguard for the Warboss`, (await attach.count()) === 1, offered.join(' | '));
    if ((await attach.count()) === 1) {
      await page.screenshot({ path: join(SHOT_DIR, `${name}-2-formations-offer-warboss-kommandos.png`) });
      await attach.click();
      await page.waitForFunction((args) => {
        const s = window.__game?.play?.local?.room?.state;
        return s?.phase_state?.formations?.player_formations?.['1']?.leader_attachments?.[args.wb] === args.ko;
      }, { wb, ko }, { timeout: 15000 }).catch(() => undefined);
      const confirm = page.locator('#game button[data-action-type="CONFIRM_FORMATIONS"]');
      check(`${name}: Confirm Battle Formations is offered`, (await confirm.count()) >= 1);
      if (await confirm.count()) await confirm.first().click();
      await page.waitForTimeout(500);
      const after = await stateOf();
      const la = after?.phase_state?.formations?.player_formations?.['1']?.leader_attachments ?? {};
      check(`${name}: FormationsPhase recorded P1's leader attachment Warboss -> Kommandos`, String(la[wb] ?? '') === ko, JSON.stringify(la));
      await page.screenshot({ path: join(SHOT_DIR, `${name}-3-game-started-with-cloud-army.png`) });
    } else {
      await page.screenshot({ path: join(SHOT_DIR, `${name}-2-no-formations-offer.png`) });
    }
    check(`${name}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ArmyListManager.validate_army_construction_11e on the cloud army (once; same army for both pages)
  const saved = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(ARMY_NAME)}`)).json();
  const cloudArmy = typeof saved.army_data === 'string' ? JSON.parse(saved.army_data) : saved.army_data;
  const owns = E.ownsArmyValidation(tables.armyTables, cloudArmy);
  const orkWarnings = owns ? E.validateArmy(tables.armyTables, cloudArmy).warnings.filter((w) => String(w).includes('Codex: Orks')) : [];
  check("OrkEnhancements11e owns the cloud army's validation", owns === true);
  check('no codex Ork enhancement warning (bearers legal, Upgrade on a non-CHARACTER)', orkWarnings.length === 0, JSON.stringify(orkWarnings));
  exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  await browser?.close().catch(() => undefined);
  await preview?.close().catch(() => undefined);
  server.kill();
}
console.log(failures === 0 && exitCode === 0 ? '\nE2E (Orks codex, builder -> web game): all checks passed' : `\nE2E (Orks codex, builder -> web game): ${failures} check(s) failed`);
process.exit(exitCode);
