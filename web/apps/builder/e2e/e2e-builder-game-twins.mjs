// End-to-end: the web game halves of two Godot builder scenarios (the builder half is the existing builder e2e,
// run here against the same relay, as Godot's builder_e2e driver does):
//
//   multi_detachment_builder_cloud_army (40k/tests/scenarios/sp/): e2e-multi-detachment.mjs saves
//     MULTI_DET_E2E_Custodes (Lions of the Emperor + Solar Watch + Null Maiden Vigil, 3 / 3 DP; the Shield-Captain
//     takes Sally Forth, a Solar Watch enhancement). Game half, by real clicks in the web game's New Game screen:
//       step 5   Refresh Cloud Armies lists it
//       step 8   P1 Force Disposition follows the army: Reconnaissance selected; Take and Hold / Purge the Foe /
//                Priority Assets greyed out (none of the three detachments gives them), Disruption offered
//       step 16  the cloud army carries faction.detachment Lions, faction.detachments [the three], Σ dp_cost 3
//       step 17  no construction warning mentioning DP or "is not a" (constructionProblems)
//       step 18  the in-game Shield-Captain carries Sally Forth
//       step 19  factions["1"].detachment is Lions of the Emperor
//       step 20  factions["1"].detachments are the three; playerHasDetachment Solar Watch / Null Maiden Vigil
//       step 21  P1's faction stratagems include UNLEASH THE LIONS, INEXORABLE, PURGATION SWEEP
//       step 22  the Favoured Ka'tah is Calistus (Solar Watch)
//       step 26  the Shield-Captain's datasheet (I) shows the Sally Forth enhancement
//   w3_builder_codex_datasheets (40k/tests/scenarios/sp/): e2e-codex-datasheets.mjs saves WPW3_E2E_Custodes.
//       step 11  the cloud army's faction.data_source is the codex import ("40kdc-data 1.4.5 … Wahapedia 11e codex import")
//       step 12  the in-game Shield-Captain: W8 (unit and model), T7, M8, 205 pts, Praesidium Shield, Warlord
//       step 13  the Custodian Guard Sodality: 3 models, W [5,5,5], OC 3, 240 pts
//       step 17  the Shield-Captain's datasheet (I) statline reads W 8, T 7, M 8
//
// Run: cd web && npm run test:e2e:builder-twins   (SKIP_BUILD=1 reuses .build/game-e2e-twins)
//   (E2E_SHOT_DIR=/some/dir to keep screenshots elsewhere)

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../../..');
const MDET_ARMY = 'MULTI_DET_E2E_Custodes';
const W3_ARMY = 'WPW3_E2E_Custodes';
const P2_ARMY = 'custodes_web_built_repro';
const SHOT_DIR = process.env.E2E_SHOT_DIR || join(web, 'test-results', 'screenshots', 'e2e-builder-game-twins');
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

/** A builder e2e (the builder half) against the shared relay; resolves to its exit code. */
function builderHalf(script, env) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [join(here, script)], { stdio: 'inherit', env: { ...process.env, ...env } });
    p.on('exit', (code) => res(code ?? 1));
  });
}

const server = await startRelay();
const BASE = server.base;
const RELAY_WS = BASE.replace(/^http/, 'ws');
let preview = null;
let browser = null;
let exitCode = 1;
try {
  // --- 1. builder halves ---------------------------------------------------------------
  console.log('[builder half] e2e-multi-detachment.mjs against', BASE);
  const mdetExit = await builderHalf('e2e-multi-detachment.mjs', { E2E_BASE: BASE, E2E_ARMY_NAME: MDET_ARMY, E2E_SHOT_DIR: SHOT_DIR });
  check('multi-detachment builder half passed (army saved to the cloud)', mdetExit === 0, `exit ${mdetExit}`);
  console.log('[builder half] e2e-codex-datasheets.mjs against', BASE);
  const w3Exit = await builderHalf('e2e-codex-datasheets.mjs', { E2E_BASE: BASE, E2E_ARMY_NAME: W3_ARMY, E2E_SHOT_DIR: SHOT_DIR });
  check('codex-datasheets builder half passed (armies saved to the cloud)', w3Exit === 0, `exit ${w3Exit}`);
  const cloud = async (name) => {
    const saved = await (await fetch(`${BASE}/api/armies/${encodeURIComponent(name)}`)).json();
    return typeof saved.army_data === 'string' ? JSON.parse(saved.army_data) : (saved.army_data ?? {});
  };

  // --- 2. engine tables (the checks below read the live game state with the engine's own helpers) -----------
  process.env.VITE_W40K_TEST_HOOK = '1';
  const { engineDataFromJson, ENGINE_DATA_FILES } = await import('@w40k/engine/engine-context');
  const { custodes } = await import('@w40k/engine/codex');
  const { playerHasDetachment } = await import('@w40k/engine/abilities');
  const { constructionProblems } = await import('@w40k/engine/data');
  const readGenerated = (f) => JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@w40k/engine/data/generated/${f}`)), 'utf8'));
  const files = {};
  for (const f of ENGINE_DATA_FILES) files[f] = readGenerated(f);
  const tables = { ...engineDataFromJson(files), armyTables: readGenerated('army-40kdc.json') };

  // --- 3. the web game app ---------------------------------------------------------------
  const { build, preview: vitePreview } = await import('vite');
  const configFile = join(web, 'apps', 'game', 'vite.config.mjs');
  const outDir = join(web, '.build', 'game-e2e-twins');
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  preview = await vitePreview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const url0 = preview.resolvedUrls.local[0];
  const gameUrl = url0.replace(/\/$/, '') + (url0.endsWith('/game/') ? '' : '/game');
  console.log(`[game half] web game ${gameUrl}/ · relay ${RELAY_WS}`);
  browser = await chromium.launch(launchOptions());

  /** New Game with `army` as P1 (hot-seat), by clicks; `beforeStart(page)` runs on the filled-in form. Returns the page. */
  async function newGame(tag, army, beforeStart) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    const ready = () => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.goto(`${gameUrl}/`);
    await ready();
    await page.click('#btn-settings');
    await page.fill('#set-relay', RELAY_WS);
    await page.click('#btn-save-settings');
    await page.reload();
    await ready();
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.click('#btn-refresh-cloud');
    const option = page.locator(`#p1-army option[value="${army}"]`);
    await option.waitFor({ state: 'attached', timeout: 15000 }).catch(() => undefined);
    check(`${tag}: Refresh Cloud Armies lists ${army} (Cloud)`, (await option.count()) === 1 && /\(Cloud\)$/.test(String(await option.textContent())), String(await option.textContent().catch(() => '')));
    await page.selectOption('#mode', 'hotseat');
    await page.selectOption('#p2-army', P2_ARMY);
    await page.selectOption('#p1-army', army);
    if (beforeStart) await beforeStart(page);
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 }).catch(() => undefined);
    check(`${tag}: Start downloads the cloud army and starts the game (board mounted)`, (await page.locator('#game #board-host svg').count()) > 0, await page.locator('#setup-problems').textContent().catch(() => ''));
    const state = JSON.parse(await page.evaluate(() => JSON.stringify(window.__game?.play?.local?.room?.state ?? null)));
    return { ctx, page, errors, state };
  }

  /** The datasheet modal of `uid` opened as a player does: the unit selected, then I (Main T39). Returns its text. */
  async function openDatasheet(page, uid) {
    await page.evaluate((id) => { window.__game.selectUnit(id); document.activeElement?.blur?.(); }, uid);
    await page.waitForTimeout(200);
    await page.keyboard.press('i');
    const modal = page.locator(`#datasheet-modal[data-unit="${uid}"]`);
    await modal.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    if (!(await modal.count())) return { open: false, text: '', stats: {} };
    const text = String(await modal.innerText()).replace(/\s+/g, ' ');
    const stats = await modal.locator('.uk-stat').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.querySelector('dt')?.textContent ?? '', e.querySelector('dd')?.childNodes[0]?.textContent ?? ''])));
    return { open: true, text, stats };
  }
  const unitNamed = (state, name) => Object.keys(state?.units ?? {}).find((id) => Number(state.units[id].owner) === 1 && String(state.units[id].meta?.name ?? '') === name) ?? '';

  // --- 4. multi_detachment_builder_cloud_army ------------------------------------------------
  console.log('[game half] multi_detachment_builder_cloud_army');
  {
    const raw = await cloud(MDET_ARMY);
    const f = raw.faction ?? {};
    const dp = (raw.detachments ?? []).reduce((n, d) => n + Number(d.dp_cost ?? 0), 0);
    const THREE = ['Lions of the Emperor', 'Solar Watch', 'Null Maiden Vigil'];
    check('mdet step 16: the cloud army carries the three detachments and their DP (3 / 3)', f.detachment === 'Lions of the Emperor' && JSON.stringify(f.detachments) === JSON.stringify(THREE) && dp === 3, `${f.detachment} ${JSON.stringify(f.detachments)} dp=${dp}`);
    const warn = constructionProblems(tables.armyTables, raw).filter((w) => /DP|is not a/.test(w));
    check('mdet step 17: no DP-pool / foreign-enhancement construction warning', warn.length === 0, warn.join(' | '));

    let disp = null;
    const g = await newGame('mdet', MDET_ARMY, async (page) => {
      // step 8: the seat's disposition follows the army (core/dispositions.ts, MainMenu._refresh_disposition_options)
      await page.waitForFunction(() => document.querySelector('#p1-disp')?.value === 'reconnaissance', null, { timeout: 15000 }).catch(() => undefined);
      disp = await page.locator('#p1-disp').evaluate((dd) => ({ value: dd.value, off: [...dd.options].filter((o) => o.disabled).map((o) => o.value), on: [...dd.options].filter((o) => !o.disabled).map((o) => o.value), title: dd.title }));
      await page.locator('#p1-disp').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOT_DIR, 'mdet-01-menu-disposition-limited-to-detachments.png') });
    });
    check('mdet step 8: P1 Force Disposition follows the army — Reconnaissance selected', disp?.value === 'reconnaissance', JSON.stringify(disp));
    check('mdet step 8: Take and Hold / Purge the Foe / Priority Assets greyed out, Disruption offered',
      ['take_and_hold', 'purge_the_foe', 'priority_assets'].every((d) => disp?.off.includes(d)) && disp?.on.includes('disruption') && /Lions of the Emperor/.test(disp?.title ?? ''), JSON.stringify(disp));
    const { page, errors, state, ctx } = g;
    const sc = unitNamed(state, 'Shield-Captain');
    check('mdet step 18: the in-game Shield-Captain carries Sally Forth (a Solar Watch enhancement)', sc !== '' && JSON.stringify(state.units[sc].meta?.enhancements ?? []).includes('Sally Forth'), `${sc} ${JSON.stringify(state.units[sc]?.meta?.enhancements)}`);
    check('mdet step 19: the primary detachment is the game\'s active detachment', String(state.factions?.['1']?.detachment ?? '') === 'Lions of the Emperor', String(state.factions?.['1']?.detachment));
    check('mdet step 20: every selected detachment is active in game', JSON.stringify(state.factions?.['1']?.detachments) === JSON.stringify(THREE) && playerHasDetachment(state, 1, 'Solar Watch') && playerHasDetachment(state, 1, 'Null Maiden Vigil'), JSON.stringify(state.factions?.['1']?.detachments));
    const ids = (state.stratagem_manager?.player_faction_stratagems?.['1'] ?? []).map(String);
    check('mdet step 21: stratagems of all three detachments are loaded for P1 (UNLEASH THE LIONS, INEXORABLE, PURGATION SWEEP)', ['unleash_the_lions', 'inexorable', 'purgation_sweep'].every((n) => ids.some((i) => i.includes(n))), ids.join(', '));
    const katah = custodes.CustodesDetachments.favouredKatah(state, 1);
    check('mdet step 22: Solar Watch gives the Favoured Ka\'tah: Calistus', katah === 'calistus', katah);
    const ds = sc ? await openDatasheet(page, sc) : { open: false, text: '' };
    check('mdet step 26: the Shield-Captain\'s datasheet (I) shows the Sally Forth enhancement', ds.open && /Enhancements?: [^]*Sally Forth/.test(ds.text), ds.text.slice(0, 300));
    await page.screenshot({ path: join(SHOT_DIR, 'mdet-02-datasheet-sally-forth-from-second-detachment.png') });
    check('mdet: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // --- 5. w3_builder_codex_datasheets ------------------------------------------------------------
  console.log('[game half] w3_builder_codex_datasheets');
  {
    const raw = await cloud(W3_ARMY);
    const src = String(raw.faction?.data_source ?? '');
    check('w3 step 11: the cloud army is the builder export (codex data_source)', src.startsWith('40kdc-data 1.4.5') && src.includes('Wahapedia 11e codex import'), src);
    const g = await newGame('w3', W3_ARMY, async (page) => {
      await page.screenshot({ path: join(SHOT_DIR, 'w3-01-main-menu-builder-army-selected.png') });
    });
    const { page, errors, state, ctx } = g;
    const sc = unitNamed(state, 'Shield-Captain');
    const u = state?.units?.[sc] ?? {};
    const st = u.meta?.stats ?? {};
    const abil = (u.meta?.abilities ?? []).map((a) => (a && typeof a === 'object' ? String(a.name ?? '') : String(a)));
    check('w3 step 12: the Shield-Captain has the codex profile in game (W8 unit and model, T7, M8, 205 pts, Praesidium Shield, Warlord)',
      sc !== '' && Number(st.wounds) === 8 && Number(u.models?.[0]?.wounds) === 8 && Number(st.toughness) === 7 && Number(st.move) === 8 && Number(u.meta?.points) === 205 && abil.includes('Praesidium Shield') && u.meta?.is_warlord === true,
      `${sc} W${st.wounds}/${u.models?.[0]?.wounds} T${st.toughness} M${st.move} ${u.meta?.points} pts warlord=${u.meta?.is_warlord} ${abil.join(', ')}`);
    const cg = unitNamed(state, 'Custodian Guard Sodality');
    const c = state?.units?.[cg] ?? {};
    const ws = (c.models ?? []).map((m) => Number(m.wounds));
    check('w3 step 13: the Custodian Guard Sodality has 3 models, W [5,5,5], OC 3, 240 pts', cg !== '' && JSON.stringify(ws) === '[5,5,5]' && Number(c.meta?.stats?.objective_control) === 3 && Number(c.meta?.points) === 240,
      `${cg} W=${JSON.stringify(ws)} OC=${c.meta?.stats?.objective_control} ${c.meta?.points} pts`);
    const ds = sc ? await openDatasheet(page, sc) : { open: false, stats: {} };
    check('w3 step 17: the Shield-Captain\'s datasheet (I) statline reads W 8, T 7, M 8', ds.open && String(ds.stats.W) === '8' && String(ds.stats.T) === '7' && /^8/.test(String(ds.stats.M)), JSON.stringify(ds.stats));
    await page.screenshot({ path: join(SHOT_DIR, 'w3-02-datasheet-shield-captain-codex-w8.png') });
    check('w3: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  check('the run completed without throwing', false, e?.stack ?? String(e));
  exitCode = 1;
} finally {
  await browser?.close().catch(() => undefined);
  await preview?.close().catch(() => undefined);
  server.kill();
}
console.log(`\nE2E (builder -> web game twins: multi-detachment, W3 codex datasheets): ${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`);
console.log(`screenshots: ${SHOT_DIR}`);
process.exit(exitCode);
