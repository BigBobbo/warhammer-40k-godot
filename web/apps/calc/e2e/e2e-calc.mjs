// End-to-end test of the combat calculator (/calc/) on an emulated phone.
//
// Boots relay-server.js, opens /calc/ as a Pixel 7, pastes two GW-app lists,
// then drives the player path through real taps: load armies -> Attack tab ->
// pick a target -> add two attacking units -> toggle a modifier -> read the
// sticky result bar -> open the results sheet -> swap attacker/defender ->
// fight phase. Asserts the numbers against the engine run headlessly on the
// same scenario, and that no console errors fired. Screenshots go to
// $CALC_SHOTS (default: web/test-results/screenshots/).
//
// Run: cd web && npm run test:e2e:calc   (builds web/dist and the 9.9.9 release fixture web/dist-next first)
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, cpSync, copyFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname, basename } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { startRelay, launchOptions, shotDir, WEB_SHOT_DIR, DIST, REPO_ROOT } from '../../../tools/e2e/harness.mjs';

/** The SHELL list of a generated sw.js (the same slice and quote regex as web/tools/check-dist.mjs parseShell). */
const parseShell = (sw) => { const i = sw.indexOf('const SHELL = ['); return [...sw.slice(i, sw.indexOf('];', i)).matchAll(/'([^']+)'/g)].map(m => m[1]); };

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-e2e-'));
const overDir = join(dbDir, 'override');
// Shards: `E2E_SHARD=k/n` runs one of n parts of the suite (tests/e2e-calc-parallel.mjs runs them side by side,
// each with a server of its own). Part 0 has the main flow (one page from the first load to the plans); the
// blocks that start from a page of their own are dealt out to the part with the least work so far, by `sec(weight)`
// (weight: about the seconds the block takes; every part deals the same hand, so each block runs exactly once).
const [SHARD, SHARDS] = (process.env.E2E_SHARD ?? '0/1').split('/').map(Number);
// `E2E_ONLY=49,50` runs just those blocks (numbered as the "shard" line at the end prints them), without the main flow.
const ONLY = (process.env.E2E_ONLY ?? '').split(',').map(Number).filter(Boolean);
const MAIN = SHARD === 0 && !ONLY.length;
const MAIN_WEIGHT = Number(process.env.E2E_MAIN_WEIGHT ?? 1300);
const loads = Array.from({ length: SHARDS }, (_, k) => (k === 0 ? MAIN_WEIGHT : 0));
const secTimes = [];
let secNo = 0;
function sec(weight) {
  let k = 0;
  for (let i = 1; i < SHARDS; i++) if (loads[i] < loads[k]) k = i;
  loads[k] += weight;
  secNo++;
  if (ONLY.length ? !ONLY.includes(secNo) : k !== SHARD) return false;
  secTimes.push({ no: secNo, t0: Date.now() });
  if (secTimes.length > 1) secTimes.at(-2).t1 ??= Date.now();
  return true;
}
const FOLDS_KEY = 'w40k_calc_board_folds_v1';
const FOLDS_OPEN = JSON.stringify({ rings: true, pos: true, pair: true, threats: true, transport: true, scout: true, hull: true });
const SHOTS = shotDir('CALC_SHOTS', { fallback: WEB_SHOT_DIR });

let failures = 0;
// Scroll a card into view. The cards of the live table are drawn again as their odds, forecasts and the Coach's plan come
// in, so the element can be replaced while Playwright waits for it to hold still: look it up again and retry.
async function intoView(loc) {
  for (let i = 0; ; i++) {
    try { await loc.scrollIntoViewIfNeeded({ timeout: 5000 }); return; }
    catch (e) { if (i >= 5 || !/not attached|not stable|Timeout/i.test(String(e?.message ?? e))) throw e; await new Promise(r => setTimeout(r, 300)); }
  }
}
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

// (always a relay of its own, even with E2E_BASE set: the release checks publish files through its STATIC_OVERRIDE_DIR)
const server = await startRelay({
  dbPath: join(dbDir, 'e2e.db'), external: false,
  // (CALC_ADVISE_MOCK: "Ask for a plan" answers with a fixed text, no API call)
  env: { CALC_ADVISE_MOCK: '1', STATIC_OVERRIDE_DIR: overDir },
});
const BASE = server.base;

const SW_LIST = readFileSync(join(here, '..', 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');
const ORK_LIST = readFileSync(join(here, '..', 'fixtures', 'gw-orks-1000.txt'), 'utf8');
const BCP_LIST = readFileSync(join(here, '..', 'fixtures', 'bcp-iron-hands-2000.txt'), 'utf8');
// the Space Wolves list with every price as in the Munitorum Field Manual v1.7 (9 Dec 2026), the calculator's points
const SW17_LIST = readFileSync(join(here, '..', 'fixtures', 'gw-space-wolves-2000-v17.txt'), 'utf8');

// a board point on screen, scrolled into the band a tap can reach (below the sticky header, above a phone's bottom dock)
const SCREEN_PT = ([bx, by]) => {
  const svg = document.getElementById('board-svg');
  const at = () => { const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; return pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); };
  let q = at();
  const top = (document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0) + 8;
  const dock = document.querySelector('#board-dock .dock-in'), dr = dock && dock.offsetParent ? dock.getBoundingClientRect() : null;
  const bottom = (dr && dr.height ? dr.top : innerHeight) - 8;
  if (q.y < top || q.y > bottom) { window.scrollBy(0, q.y - (top + bottom) / 2); q = at(); }
  return { x: q.x, y: q.y };
};
// Play's tracker (1.193.0: Play is the live table; 📋 Tracker in the game bar opens the tracker in a sheet over the
// map; in table mode, or with no layout, Play is the tracker alone)
// (1.194.0) the Coach card on Play: 🧭 Plan, 🔮 Odds (their next turn and yours) and 📈 From here, as tabs
async function coachTab(pg, k) {
  const sel = `#board-coach-tab-${k}`;
  await pg.waitForSelector(sel, { timeout: 120000 });
  if ((await pg.getAttribute(sel, 'aria-selected')) !== 'true') await pg.tap(sel);
  await pg.waitForSelector(`${sel}[aria-selected="true"]`);
}
// (1.200.0) Play does not start a game by itself: with no game on the table yet, start one the way a player does
// (Go to Plan, ▶ Start the game from the plan on screen), then back to Play
async function startOnPlay(pg) {
  await pg.tap('button[data-action="view"][data-value="play"]');
  if (!(await pg.locator('#play-no-table').count())) return;
  await pg.tap('#play-to-plan');
  await pg.tap('#board-live');
  await pg.waitForSelector('#board-live-bar');
}
async function toScore(pg) {
  await startOnPlay(pg);
  if (await pg.locator('#game-bar-tracker[aria-expanded="false"]').count()) await pg.tap('#game-bar-tracker');
  await pg.waitForSelector('#play-turn-done');
}
// Play: the live table on the map, the tracker sheet closed
async function toTable(pg) {
  await startOnPlay(pg);
  if (await pg.locator('#tracker-close').count()) await pg.tap('#tracker-close');
}
async function settle(page) {
  // wait for the worker's final pass
  await page.waitForFunction(() => {
    const s = window.__calc?.state;
    return s && !s.busy && s.result;
  }, null, { timeout: 30000 });
}

const kpi = async (page) => page.$$eval('.resultbar .kpi b', els => els.map(e => e.textContent.trim()));

try {
  console.log(`server up on :${server.port}`);
  const browser = await chromium.launch(launchOptions());
  // 1.157.0: the selected unit's sections on the Board start folded; the tests that use them start with them open
  // (as a player who opened them before), the fold check itself clears this first
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const c = await newContext(...a);
    await c.addInitScript(([k, v]) => { if (localStorage.getItem(k) == null) localStorage.setItem(k, v); }, [FOLDS_KEY, FOLDS_OPEN]);
    return c;
  };
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push(String(e)));
  const hintLogs = [];   // the app's own account of the stratagem hints (what it tried, what it found)
  page.on('console', m => { if (/board stratagem hints/.test(m.text())) hintLogs.push(m.text()); });
  const bootLogs = [];   // the [calc] lines of the first load, in order (the module order check below)
  page.on('console', m => { if (/^\[calc\] /.test(m.text())) bootLogs.push(m.text()); });

  let toScreen, targetValue;
  if (MAIN) {
  // --- /calc redirects / serves its own index
  const res = await page.goto(`${BASE}/calc`);
  check('/calc serves the calculator', res.ok() && (await page.title()) === '40K Combat Calc');
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  // --- one builder store per page, with the calc's data refresh on it (Phase 0 S7, design §5.4 "builder-store identity";
  // D1: the bundle must not split store.js into two instances). The Army Builder keeps the bundle's 60 points for
  // Termagants (tests/calc-data.test.mjs, a process with the store alone); the calc's store has the MFM 55, and the
  // adapter module the page runs reads the same instance.
  const storeId = await page.evaluate(async () => {
    const S = await window.__calc.mod('store'), A = await window.__calc.mod('adapter');
    const t = S.dc.RAW_DATA.units.find(u => u.faction_id === 'tyranids' && u.id === 'termagants');
    return { termagants: t?.points?.[0]?.cost ?? null, dataset: S.dc.DATASET_VERSION, adapterDataset: A.DATASET_VERSION, again: (await window.__calc.mod('store')) === S };
  });
  check('the calc page has one builder store, with the calc\'s points (Termagants 55, the builder\'s 60)', storeId.termagants === 55 && storeId.again && storeId.dataset === storeId.adapterDataset, JSON.stringify(storeId));
  // --- the modules run in the order the unbundled app ran them (Phase 0 S7: the bundle is built without rolldown's
  // strictExecutionOrder, see web/tools/vite/app-preset.mjs): the [calc] boot lines come as they did, the builder data
  // refreshed (rules data, printed datasheets, MFM points) before the default list is loaded and priced
  {
    const want = [/^\[calc\] rules data: /, /^\[calc\] printed datasheets /, /^\[calc\] points: Munitorum Field Manual /, /^\[calc\] attacker slot empty: loaded the default list /, /^\[calc\] army A: /];
    const got = bootLogs.slice(0, want.length);
    check('the [calc] boot log is in the unbundled order: data refresh (rules data, printed datasheets, points), then the default list', got.length === want.length && want.every((re, i) => re.test(got[i])), JSON.stringify(bootLogs.slice(0, 7)));
  }

  // --- load both armies through the UI
  await page.fill('textarea[data-side="A"]', SW_LIST);
  await page.tap('button[data-action="parse"][data-side="A"]');
  await page.fill('textarea[data-side="B"]', ORK_LIST);
  await page.tap('button[data-action="parse"][data-side="B"]');
  const titles = await page.$$eval('.card .title', els => els.map(e => e.textContent));
  check('army A parsed as Space Wolves', titles.includes('Space Wolves'), titles.join(','));
  check('army B parsed as Orks', titles.includes('Orks'), titles.join(','));
  await page.screenshot({ path: join(SHOTS, 'calc_01_armies.png') });

  await page.tap('button[data-action="view"][data-value="attack"]');
  await page.waitForSelector('select[data-input="target"]');

  // --- target: Warboss + Boyz (attached unit)
  targetValue = await page.$eval('select[data-input="target"]', (sel) =>
    [...sel.options].find(o => /Warboss \+ Boyz/.test(o.textContent))?.value);
  check('attached Warboss + Boyz offered as one target', !!targetValue);
  await page.selectOption('select[data-input="target"]', targetValue);
  const stats = await page.$$eval('.stats .stat', els => els.map(e => `${e.querySelector('b').textContent} ${e.querySelector('span').textContent}`));
  check('target stat line shows T5 / Sv5+ / W1 / 21 models', ['5 T', '5+ Sv', '1 W', '21 Models'].every(x => stats.includes(x)), stats.join(' | '));

  // --- add Grey Hunters and Thunderwolf Cavalry (1)
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Grey Hunters")');
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Thunderwolf Cavalry (1)")');
  check('two attacker cards', (await page.locator('[data-attacker]').count()) === 2);
  await settle(page);
  const bar1 = await kpi(page);
  check('result bar shows kills / wipe / damage', bar1.length === 3 && bar1.every(Boolean), bar1.join(' '));

  // the same scenario headlessly (oracle): numbers must match exactly (same seed, same trials)
  const sc = await page.evaluate(() => window.__calc.scenario());
  const E = await import(new URL('../src/engine.mjs', import.meta.url).href);
  const oracle = E.simulate({ ...sc, trials: 20000 });
  const uiResult = await page.evaluate(() => window.__calc.state.result);
  check('UI result equals the engine on the same scenario', Math.abs(uiResult.meanKills - oracle.meanKills) < 1e-9,
    `${uiResult.meanKills} vs ${oracle.meanKills}`);
  check('scenario carries 2 attackers vs 3 allocation groups (Nob/Boyz merged? no: W differs)',
    sc.attackers.length === 2 && sc.defender.groups.length === 3, JSON.stringify(sc.defender.groups.map(g => g.name)));

  // --- toggle "Half range" on the Grey Hunters: rapid fire -> more kills
  const before = uiResult.meanKills;
  await page.locator('[data-attacker]').first().locator('button[data-key="halfRange"]').tap();
  await settle(page);
  const after = await page.evaluate(() => window.__calc.state.result.meanKills);
  check('half range raises expected kills', after > before, `${before} -> ${after}`);
  await page.screenshot({ path: join(SHOTS, 'calc_02_attack.png'), fullPage: false });

  // --- "Plunging fire" (22.05, +1 BS from a tall terrain section): more hits; off again afterwards
  const plungeChip = page.locator('[data-attacker]').first().locator('button[data-key="plunging"]');
  await plungeChip.tap();
  await settle(page);
  const plunged = await page.evaluate(() => ({ kills: window.__calc.state.result.meanKills, hits: window.__calc.state.result.steps.hits }));
  const hitsBefore = (await page.evaluate(() => window.__calc.scenario())).attackers[0].mods.plunging;
  check('plunging fire chip is on in the scenario and raises expected kills', hitsBefore === true && plunged.kills > after, `${after} -> ${plunged.kills}`);
  await page.screenshot({ path: join(SHOTS, 'calc_36_plunging_fire.png'), fullPage: false });
  await plungeChip.tap();
  await settle(page);
  check('plunging fire off: back to the half-range result', Math.abs((await page.evaluate(() => window.__calc.state.result.meanKills)) - after) < 1e-9);

  // --- results sheet
  await page.tap('button[data-action="open-results"]');
  await page.waitForSelector('.sheet #chart svg');
  const nBars = await page.locator('#chart .hit').count();
  check('histogram rendered', nBars > 3, `${nBars} bars`);
  await page.locator('#chart .hit').nth(Math.min(5, nBars - 1)).tap();
  const tip = await page.locator('#readout').textContent();
  check('tapping a bar shows its odds', /exactly .* at least/.test(tip), tip);
  check('odds table rendered', (await page.locator('table.dist tbody tr').count()) > 2);
  await page.screenshot({ path: join(SHOTS, 'calc_03_results.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- attached characters: defender side (detach the Warboss, attach the Beastboss)
  const boyzKey = await page.$eval('select[data-input="target"]', sel => sel.value);
  await page.tap('button[data-action="detach"]:has-text("Warboss")');
  let tgtName = await page.$eval('select[data-input="target"]', sel => sel.selectedOptions[0].textContent);
  check('detaching the Warboss leaves Boyz (20) as the target', /^Boyz \(20\)/.test(tgtName), tgtName);
  check('Warboss is now its own target option', await page.$eval('select[data-input="target"]', sel => [...sel.options].some(o => /^Warboss \(1\)/.test(o.textContent))));
  await page.tap('button[data-action="open-attach"]');
  await page.waitForSelector('.sheet .pick');
  const attachList = await page.$$eval('.sheet .pick .title', els => els.map(e => e.textContent));
  check('attach sheet lists the army characters', attachList.includes('Beastboss') && attachList.includes('Warboss'), attachList.join(','));
  await page.tap('.sheet .pick:has-text("Beastboss")');
  tgtName = await page.$eval('select[data-input="target"]', sel => sel.selectedOptions[0].textContent);
  check('target is now Beastboss + Boyz (21)', /^Beastboss \+ Boyz \(21\)/.test(tgtName), tgtName);
  check('target key kept (still the Boyz unit)', (await page.$eval('select[data-input="target"]', sel => sel.value)) === boyzKey);
  await settle(page);
  const scB = await page.evaluate(() => window.__calc.scenario());
  check('Beastboss reaches the engine as a character group (W6, T6 kept off the bodyguard T)',
    scB.defender.groups.some(g => g.character && g.name === 'Beastboss' && g.W === 6) && scB.defender.groups.filter(g => !g.character).every(g => g.T === 5),
    JSON.stringify(scB.defender.groups.map(g => [g.name, g.character, g.T, g.W])));
  const statB = await page.$$eval('.stats .stat span', els => els.map(e => e.textContent));
  check("the Beastboss's own FNP is not shown as the unit's", !statB.includes('FNP'), statB.join(','));
  check('chip says the FNP is the Beastboss only', await page.locator('button[data-action="rule"]', { hasText: 'Beastboss only' }).count() === 1);
  await page.screenshot({ path: join(SHOTS, 'calc_06_defender_attach.png') });

  // --- attached characters: attacker side (the Captain on Bike joins the Grey Hunters)
  const gh = page.locator('[data-attacker]').first();
  await gh.locator('button[data-action="open-attach"]').tap();
  await page.waitForSelector('.sheet .pick');
  await page.tap('.sheet .pick:has-text("Captain on Bike")');
  const ghTitle = await page.locator('[data-attacker]').first().locator('.title').textContent();
  check('attacker card becomes Captain on Bike + Grey Hunters', ghTitle === 'Captain on Bike + Grey Hunters', ghTitle);
  await settle(page);
  const scA = await page.evaluate(() => window.__calc.scenario());
  check("the Captain's guns join the attack", scA.attackers[0].weapons.some(w => /^Captain on Bike: /.test(w.name)),
    JSON.stringify(scA.attackers[0].weapons.map(w => w.name)));
  await page.screenshot({ path: join(SHOTS, 'calc_07_attacker_attach.png') });
  // detach again via the chip on the attacker card
  await page.locator('[data-attacker]').first().locator('button[data-action="detach"]').tap();
  check('detach restores Grey Hunters', (await page.locator('[data-attacker]').first().locator('.title').textContent()) === 'Grey Hunters');

  // --- Armies tab overview: the Captain goes back to the Wulfen via the select
  await page.tap('button[data-action="view"][data-value="armies"]');
  const capSel = page.locator('select[data-input="attach"][data-side="A"]').filter({ has: page.locator('option', { hasText: 'Wulfen with Storm Shields' }) });
  check('armies tab lists attachable characters', (await page.locator('select[data-input="attach"][data-side="A"]').count()) >= 4);
  const capIdx = await page.$$eval('select[data-input="attach"][data-side="A"]', sels => sels.findIndex(s => s.closest('.modrow').textContent.includes('Captain on Bike')));
  const sel = page.locator('select[data-input="attach"][data-side="A"]').nth(capIdx);
  const wulfenVal = await sel.evaluate(s => [...s.options].find(o => /Wulfen/.test(o.textContent)).value);
  await sel.selectOption(wulfenVal);
  await page.tap('button[data-action="view"][data-value="attack"]');
  await page.tap('button[data-action="swap"]');
  const opts = await page.$$eval('select[data-input="target"] option', os => os.map(o => o.textContent));
  check('swapped: Captain on Bike + Wulfen is a target again', opts.some(o => /^Captain on Bike \+ Wulfen/.test(o)), opts.join(' | '));
  await page.tap('button[data-action="swap"]');

  // --- Intel tab: enemy cheat sheet, search, jump to target
  await page.tap('button[data-action="view"][data-value="intel"]');
  await page.waitForSelector('#intel-list');
  check('intel opens with the matchup brief, then the defending army (Orks)', (await page.locator('.card .title').first().textContent()) === 'Matchup brief' && (await page.locator('.card:not(.brief-card) .title').first().textContent()) === 'Orks');
  check('intel lists the detachment rule', (await page.locator('summary', { hasText: 'Detachment rule' }).count()) === 1);
  await page.fill('input[data-input="intel-search"]', 'meganob');
  check('search narrows to Meganobz', (await page.locator('#intel-list .intel-unit').count()) === 1);
  await page.locator('#intel-list .intel-unit summary').first().tap();
  const intelText = await page.locator('#intel-list .intel-unit').first().textContent();
  check('cheat sheet shows stats, defences and weapons', /Meganob/.test(intelText) && /2\+/.test(intelText) && /-1 AP \(incoming\)/.test(intelText) && /Power Klaw/i.test(intelText), intelText.slice(0, 160));
  await page.screenshot({ path: join(SHOTS, 'calc_10_intel.png') });
  await page.locator('#intel-list button[data-action="target-this"]').first().tap();
  await page.waitForSelector('select[data-input="target"]');
  const tgtAfterIntel = await page.$eval('select[data-input="target"]', sel => sel.selectedOptions[0].textContent);
  check('"Calculate attacks into this unit" sets the target', /^Meganobz/.test(tgtAfterIntel), tgtAfterIntel);

  // --- casualties & damage on the target
  await page.locator('details[data-details="casualties"] > summary').tap();
  await page.tap('#target-losses button[data-action="loss"][data-field="count"][data-delta="-1"]');
  await page.tap('#target-losses button[data-action="loss"][data-field="woundsLeftFirst"][data-delta="-1"]');
  await page.tap('#target-losses button[data-action="loss"][data-field="woundsLeftFirst"][data-delta="-1"]');
  await settle(page);
  const scD = await page.evaluate(() => window.__calc.scenario());
  const megaG = scD.defender.groups[0];
  check('casualties reach the engine (2 Meganobz left, one on 1 wound)', megaG.count === 2 && megaG.woundsLeftFirst === 1, JSON.stringify(megaG));
  const rD = await page.evaluate(() => window.__calc.state.result);
  check('result counts 2 models / 4 wounds', rD.totalModels === 2 && rD.totalWounds === 4, `${rD.totalModels} models, ${rD.totalWounds} W`);
  await page.screenshot({ path: join(SHOTS, 'calc_11_casualties.png') });

  // --- models in range on the first attacker (Grey Hunters: 10 models)
  const ghCard = page.locator('[data-attacker]').first();
  for (let i = 0; i < 5; i++) await ghCard.locator('button[data-action="inrange"][data-delta="-1"]').tap();
  await settle(page);
  const scR = await page.evaluate(() => window.__calc.scenario());
  const carb = scR.attackers[0].weapons.find(w => /Bolt Carbine/.test(w.name));
  check('5 of 10 Grey Hunters in range -> 5 bolt carbines fire', carb?.count === 5, JSON.stringify(scR.attackers[0].weapons.map(w => [w.name, w.count])));

  // --- charge odds
  await page.tap('button[data-action="open-charge"]');
  await page.waitForSelector('#charge-need');
  for (let g = Number((await page.evaluate(() => window.__calc.state.charge.gap))); g < 9; g += 0.5) await page.tap('button[data-action="charge-gap"][data-delta="0.5"]');
  for (let g = Number((await page.evaluate(() => window.__calc.state.charge.gap))); g > 9; g -= 0.5) await page.tap('button[data-action="charge-gap"][data-delta="-0.5"]');
  // 11.04: the target must be within the charge roll before the unit moves: 9" needs a 9 (28%), not a 7 (58%)
  check('9" gap needs a 9 (28%)', (await page.textContent('#charge-need')) === '9+' && (await page.textContent('#charge-p')) === '28%', `${await page.textContent('#charge-need')} ${await page.textContent('#charge-p')}`);
  await page.tap('button[data-action="charge-reroll"]');
  check('with a re-roll: 48%', (await page.textContent('#charge-p')) === '48%', await page.textContent('#charge-p'));
  // modifiers add up (02.02.01): +2 makes it a 7+ (58%; 83% with the re-roll)
  await page.tap('button[data-action="charge-mod"][data-value="2"]');
  check('+2 to the charge roll: 83% with the re-roll', (await page.textContent('#charge-p')) === '83%', await page.textContent('#charge-p'));
  await page.tap('button[data-action="charge-mod"][data-value="0"]');
  check('the charge tool states the rule (11.04) and lists "over 12" as not chargeable', /11\.04/.test(await page.textContent('#charge-rule')) && /over 12"\s*—\s*cannot be charged/.test((await page.textContent('#sheet')).replace(/\s+/g, ' ')), (await page.textContent('#sheet')).replace(/\s+/g, ' ').slice(-400));
  await page.screenshot({ path: join(SHOTS, 'calc_12_charge.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- matchup grid (Space Wolves shooting at Orks)
  await page.tap('button[data-action="open-grid"]');
  await page.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 60000 });
  const g = await page.evaluate(() => { const g = window.__calc.state.grid; return { rows: g.rows.length, cols: g.cols.length, total: g.total, cells: Object.keys(g.cells).length }; });
  check('grid filled every matchup', g.cells === g.total && g.total === g.rows * g.cols && g.rows >= 5 && g.cols === 5, JSON.stringify(g));
  check('grid cells rendered as buttons', (await page.locator('#grid-host .cell').count()) === g.total);
  // a cell equals the engine on the same default scenario (oracle)
  const cellCheck = await page.evaluate(() => {
    const c = window.__calc; const g = c.state.grid;
    const atk = c.atkArmy().units.find(u => u.key === g.rows[0].key);
    const def = c.defArmy().units.find(u => u.key === g.cols[0].key);
    return { cell: g.cells[`${atk.key}|${def.key}`], sc: c.defaultScenario(atk, def) };
  });
  const oracleCell = E.simulate({ ...cellCheck.sc, trials: 2000 });
  check('grid cell = engine on the same scenario', Math.abs(oracleCell.meanWounds - cellCheck.cell.meanWounds) < 1e-9, `${cellCheck.cell.meanWounds} vs ${oracleCell.meanWounds}`);
  await page.tap('button[data-action="grid-metric"][data-value="wipe"]');
  check('metric switch to wipe %', /%/.test(await page.locator('#grid-host .cell').first().textContent()));
  await page.tap('button[data-action="grid-metric"][data-value="damage"]');
  await page.screenshot({ path: join(SHOTS, 'calc_13_grid.png') });
  const pick = page.locator('#grid-host .cell').nth(1);
  const pickDef = await pick.getAttribute('data-def');
  const pickAtk = await pick.getAttribute('data-atk');
  await pick.tap();
  await page.waitForSelector('select[data-input="target"]');
  const scP = await page.evaluate(() => ({ t: window.__calc.state.setups['A:shooting'].targetKey, a: window.__calc.state.setups['A:shooting'].attackers.map(x => x.unitKey) }));
  check('tapping a cell opens that matchup', scP.t === pickDef && scP.a.length === 1 && scP.a[0] === pickAtk, JSON.stringify(scP));
  await settle(page);

  // --- saved scenarios
  await page.tap('button[data-action="open-saved"]');
  await page.fill('input[data-input="save-name"]', 'E2E matchup');
  await page.tap('button[data-action="save-scenario"]');
  check('scenario saved', await page.evaluate(() => window.__calc.state.saved.some(s => s.name === 'E2E matchup')));
  await page.tap('.sheet button[data-action="close-sheet"]');
  await page.locator('[data-attacker] button[data-action="remove"]').first().tap();
  check('attacker removed before reload of scenario', (await page.locator('[data-attacker]').count()) === 0);
  await page.tap('button[data-action="open-saved"]');
  await page.locator('.sheet .pick', { hasText: 'E2E matchup' }).locator('button[data-action="load-scenario"]').tap();
  await page.waitForSelector('[data-attacker]');
  const scL = await page.evaluate(() => ({ t: window.__calc.state.setups['A:shooting'].targetKey, a: window.__calc.state.setups['A:shooting'].attackers.map(x => x.unitKey) }));
  check('loading the scenario restores target and attacker', scL.t === pickDef && scL.a[0] === pickAtk, JSON.stringify(scL));
  await settle(page);
  await page.tap('button[data-action="open-saved"]');
  await page.screenshot({ path: join(SHOTS, 'calc_14_saved.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- points efficiency in the results sheet
  await page.tap('button[data-action="open-results"]');
  await page.waitForSelector('#pts-removed');
  const ptsTxt = [await page.textContent('#pts-removed'), await page.textContent('#pts-eff')];
  const rP = await page.evaluate(() => window.__calc.state.result);
  check('results show points destroyed and per-100-pts efficiency', rP.totalPoints > 0 && /^\d+$/.test(ptsTxt[0]) && /^\d+$/.test(ptsTxt[1]), JSON.stringify({ ptsTxt, mp: rP.meanPoints, tp: rP.totalPoints }));
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- Explosives (core stratagem): mortal wounds from a Thunderwolf Cavalry unit (EXPLOSIVES keyword)
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Thunderwolf Cavalry (2)")');
  const twc2 = page.locator('[data-attacker]').last();
  const expl = twc2.locator('button[data-action="arule"]', { hasText: 'EXPLOSIVES' });
  check('Explosives offered as a stratagem to an EXPLOSIVES unit', (await expl.count()) === 1 && (await expl.getAttribute('aria-pressed')) === 'false');
  await expl.tap();
  await settle(page);
  const scX = await page.evaluate(() => window.__calc.scenario());
  const rX = await page.evaluate(() => window.__calc.state.result);
  check('Explosives reaches the engine (6D6, 4+) and inflicts mortal wounds', scX.attackers.at(-1).mods.mortals?.[0]?.dice === 6 && rX.steps.abilityMortals > 2.5 && rX.steps.abilityMortals < 3.5,
    JSON.stringify({ m: scX.attackers.at(-1).mods.mortals, mw: rX.steps.abilityMortals }));
  await twc2.locator('button[data-action="remove"]').tap();

  // --- grid: points efficiency metric
  await page.tap('button[data-action="open-grid"]');
  await page.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 60000 });
  await page.tap('button[data-action="grid-metric"][data-value="eff"]');
  const effTxt = await page.locator('#grid-host .cell').first().textContent();
  check('grid shows points destroyed per 100 pts', /^\d+$/.test(effTxt.trim()), effTxt);
  await page.screenshot({ path: join(SHOTS, 'calc_15_grid_efficiency.png') });
  await page.tap('button[data-action="grid-metric"][data-value="damage"]');
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- swap: Orks attack Space Wolves; fight phase; Thunderwolf storm shields auto-on
  await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="phase"][data-value="fight"]');
  await page.waitForSelector('select[data-input="target"]');
  const tw = await page.$eval('select[data-input="target"]', (sel) =>
    [...sel.options].find(o => /Thunderwolf Cavalry \(1\)/.test(o.textContent))?.value);
  await page.selectOption('select[data-input="target"]', tw);
  const ruleChip = page.locator('button[data-action="rule"]', { hasText: '4+ invulnerable save' });
  check('Storm Shield 4+ invuln detected and on', (await ruleChip.getAttribute('aria-pressed')) === 'true');
  const invStat = await page.$$eval('.stats .stat', els => els.map(e => `${e.querySelector('b').textContent} ${e.querySelector('span').textContent}`));
  check('stat line shows the enabled 4+ InSv', invStat.includes('4+ InSv'), invStat.join(' | '));
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Meganobz")');
  await settle(page);
  const scF = await page.evaluate(() => window.__calc.scenario());
  check('fight phase uses the power klaws', scF.phase === 'fight' && scF.attackers[0].weapons.some(w => /Power Klaw/i.test(w.name)),
    JSON.stringify(scF.attackers[0].weapons.map(w => w.name)));
  check('storm shield invuln reaches the engine', scF.defender.groups.every(g => g.InSv === 4), JSON.stringify(scF.defender.groups));
  const withShield = await page.evaluate(() => window.__calc.state.result.meanWounds);
  await ruleChip.tap();
  await settle(page);
  const noShield = await page.evaluate(() => window.__calc.state.result.meanWounds);
  check('turning the invuln off increases damage (AP-2 vs Sv3: 5+ armour < 4++)', noShield > withShield, `${withShield} -> ${noShield}`);
  await ruleChip.tap();
  await settle(page);
  await page.screenshot({ path: join(SHOTS, 'calc_04_swap_fight.png') });

  // --- abilities, detachment rule and stratagems (Meganobz into Thunderwolves, fight)
  const mega = page.locator('[data-attacker]').first();
  const gsi = mega.locator('button[data-action="arule"]', { hasText: 'Get Stuck In' });
  check('War Horde detachment rule (Sustained Hits 1) is on automatically', (await gsi.getAttribute('aria-pressed')) === 'true');
  const scG = await page.evaluate(() => window.__calc.scenario());
  check('Get Stuck In reaches the engine', scG.attackers[0].mods.sustained === 1, JSON.stringify(scG.attackers[0].mods));
  const hitEm = mega.locator('button[data-action="arule"]', { hasText: "HIT 'EM HARDER" });
  check("Hit 'Em Harder offered, off until used", (await hitEm.count()) === 1 && (await hitEm.getAttribute('aria-pressed')) === 'false');
  check('vehicle-only Mow ’Em Down not offered to Meganobz', (await mega.locator('button[data-action="arule"]', { hasText: "MOW 'EM DOWN" }).count()) === 0);
  // (1.215.0) their attacks (the Orks: army B) assume their best stratagem by default, until one is used by hand
  check('their attack assumes their best stratagem until one is used by hand (the setting, 1.215.0)', (await page.evaluate(() => window.__calc.state.result.strat)) != null && /the setting assumes the best one/.test(await mega.locator('[data-assumed-strat]').textContent()), await mega.locator('[data-assumed-strat]').textContent());
  // the rest of this block is about stratagems used by hand: their attacks set to "Abilities" (nothing assumed)
  await page.evaluate(() => { window.__calc.state.assume.opp = 'abilities'; window.__calc.runCalc(); });
  await settle(page);
  const beforeStrat = await page.evaluate(() => window.__calc.state.result.meanWounds);
  await hitEm.tap();
  await settle(page);
  const scH = await page.evaluate(() => window.__calc.scenario());
  const afterStrat = await page.evaluate(() => window.__calc.state.result.meanWounds);
  check("using Hit 'Em Harder grants Lethal Hits and raises damage", scH.attackers[0].mods.lethal === true && afterStrat > beforeStrat, `${beforeStrat} -> ${afterStrat}`);
  // defender stratagem: Armour of Contempt (-1 AP) on the Thunderwolves
  const aoc = page.locator('button[data-action="rule"]', { hasText: 'ARMOUR OF CONTEMPT' });
  check('Armour of Contempt offered to the defender, off', (await aoc.count()) === 1 && (await aoc.getAttribute('aria-pressed')) === 'false');
  await aoc.tap();
  await settle(page);
  const withAoc = await page.evaluate(() => window.__calc.state.result.meanWounds);
  const scAoc = await page.evaluate(() => window.__calc.scenario());
  check('Armour of Contempt reaches the engine (-1 AP)', scAoc.defender.mods.apReduce === 1, JSON.stringify(scAoc.defender.mods));
  // vs the 4++ Storm Shield, AP-2 -> AP-1 still leaves 4+ as the best save: no change (correct)
  check('vs a 4++ the -1 AP changes nothing', Math.abs(withAoc - afterStrat) < 1e-9, `${afterStrat} -> ${withAoc}`);
  await ruleChip.tap(); await settle(page);
  const noShieldAoc = await page.evaluate(() => window.__calc.state.result.meanWounds);
  await aoc.tap(); await settle(page);
  const noShieldNoAoc = await page.evaluate(() => window.__calc.state.result.meanWounds);
  check('without the shield, Armour of Contempt lowers the damage', noShieldAoc < noShieldNoAoc, `${noShieldNoAoc} -> ${noShieldAoc}`);
  await aoc.tap(); await ruleChip.tap(); await settle(page);
  await page.screenshot({ path: join(SHOTS, 'calc_08_stratagems.png') });
  await page.tap('button[data-action="open-results"]');
  await page.waitForSelector('.sheet #chart svg');
  const applied = await page.locator('.sheet .section', { hasText: 'Rules applied' }).textContent();
  check('results list the rules applied and 2CP spent', /2CP/.test(applied) && /HIT 'EM HARDER/.test(applied) && /ARMOUR OF CONTEMPT/.test(applied), applied.slice(0, 200));
  await page.tap('.sheet button[data-action="close-sheet"]');
  await page.evaluate(() => { window.__calc.state.assume.opp = 'max'; });
  // Thunderous Charge follows the Charged chip (Thunderwolves attacking, fight)
  await page.tap('button[data-action="swap"]');
  await page.waitForSelector('select[data-input="target"]');
  const mnz = await page.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /^Meganobz/.test(o.textContent))?.value);
  await page.selectOption('select[data-input="target"]', mnz);
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Thunderwolf Cavalry (1)")');
  const twCard = page.locator('[data-attacker]').last();
  const tc = twCard.locator('button[data-action="arule"]', { hasText: 'Thunderous Charge' });
  check('Thunderous Charge off before charging', (await tc.getAttribute('aria-pressed')) === 'false');
  await twCard.locator('button[data-key="charged"]').tap();
  // choice stratagem: picking the second option switches the first off
  const gwm1 = twCard.locator('button[data-action="arule"]', { hasText: 'GENE-WROUGHT MIGHT' }).first();
  const gwm2 = twCard.locator('button[data-action="arule"]', { hasText: 'or: ' }).filter({ hasText: 'GENE-WROUGHT MIGHT' });
  await gwm1.tap();
  check('choice option 1 on', (await twCard.locator('button[data-action="arule"]', { hasText: 'GENE-WROUGHT MIGHT' }).first().getAttribute('aria-pressed')) === 'true');
  await page.locator('[data-attacker]').last().locator('button[data-action="arule"]', { hasText: 'or: ' }).filter({ hasText: 'GENE-WROUGHT MIGHT' }).tap();
  const gw = page.locator('[data-attacker]').last().locator('button[data-action="arule"]', { hasText: 'GENE-WROUGHT MIGHT' });
  check('picking "or:" option 2 switches option 1 off', (await gw.nth(0).getAttribute('aria-pressed')) === 'false' && (await gw.nth(1).getAttribute('aria-pressed')) === 'true');
  await gw.nth(1).tap();
  check('Thunderous Charge on after ticking Charged', (await twCard.locator('button[data-action="arule"]', { hasText: 'Thunderous Charge' }).getAttribute('aria-pressed')) === 'true');
  await settle(page);
  await page.screenshot({ path: join(SHOTS, 'calc_09_thunderous_charge.png') });
  await page.tap('button[data-action="open-add"]');
  await page.tap('.pick:has-text("Grey Hunters")');
  const ghF = page.locator('[data-attacker]').last();
  const objChip = ghF.locator('button[data-action="amod-toggle"][data-key="onObjective"]');
  const cunning = () => ghF.locator('button[data-action="arule"]', { hasText: 'Cunning Hunters' });
  check('"On an objective" chip offered because Cunning Hunters needs it', (await objChip.count()) === 1 && (await cunning().getAttribute('aria-pressed')) === 'false');
  await objChip.tap();
  check('ticking "On an objective" switches Cunning Hunters on', (await cunning().getAttribute('aria-pressed')) === 'true');
  await settle(page);
  await page.screenshot({ path: join(SHOTS, 'calc_16_situation.png') });
  await ghF.locator('button[data-action="remove"]').tap();
  await page.tap('button[data-action="swap"]');

  // --- state survives a reload (localStorage)
  await page.reload();
  await page.waitForSelector('[data-attacker]', { timeout: 30000 });
  check('setup restored after reload', (await page.locator('[data-attacker]').count()) === 1);
  check('saved scenarios survive a reload', await page.evaluate(() => window.__calc.state.saved.length) === 1);
  check('used stratagem remembered after reload', (await page.locator('[data-attacker]').first().locator('button[data-action="arule"]', { hasText: "HIT 'EM HARDER" }).getAttribute('aria-pressed')) === 'true');
  const unitsB = await page.evaluate(() => window.__calc.state.armies.B.units.map(u => u.name));
  check('edited attachments survive a reload', unitsB.includes('Beastboss + Boyz') && unitsB.includes('Warboss'), unitsB.join(' | '));

  // --- offline (PWA): once the service worker has cached the shell + dataset, a reload with no network still works
  await page.evaluate(() => navigator.serviceWorker.ready);
  // (the worker is active only once its whole set of files is in this version's cache: every file of the build's SHELL,
  // dist/calc/sw.js as the relay serves it)
  const { CALC_VERSION } = await import(new URL('../src/version.mjs', import.meta.url).href);
  const SHELL = parseShell(readFileSync(join(DIST, 'calc', 'sw.js'), 'utf8'));
  const cachedFiles = await page.evaluate(async (name) => (await caches.has(name)) ? (await (await caches.open(name)).keys()).length : 0, `w40k-calc-${CALC_VERSION}`);
  check('the whole app is saved for offline use under its version', SHELL.length > 10 && cachedFiles === SHELL.length, `${cachedFiles} files cached, SHELL ${SHELL.length}`);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('[data-attacker]', { timeout: 30000 });
  await settle(page);
  check('works offline after first visit', (await kpi(page)).every(Boolean));
  await ctx.setOffline(false);

  // version shown; a release is taken as one whole set: the page that is open keeps running the version it loaded,
  // the new set is downloaded, and an untouched page reloads into it. The release is web/dist-next/calc, the calc built
  // as 9.9.9 (npm run build:release-fixture; ensure-built builds it with web/dist). Two phases (design §4.4):
  //   A. every file of the release except sw.js is on the server: the page still runs its own complete set;
  //   B. sw.js too (the release is complete): the new version is installed whole. Only the files that changed are
  //      downloaded: the ./assets/ chunks whose hashed names the old version already has (the data-* chunks) are
  //      copied from its cache (S9, design §4.1).
  check('header shows the app version (under the icon on a phone)', (await page.textContent('#app-version-mini')).trim() === `v${CALC_VERSION}` && await page.isVisible('#app-version-mini'));
  // ("the server" here is this run's override directory: the real files stay as they are for the other shards)
  const NEXT = join(REPO_ROOT, 'web', 'dist-next', 'calc');
  if (!existsSync(join(NEXT, 'sw.js'))) throw new Error(`${NEXT} is missing: build the 9.9.9 release fixture (cd web && npm run build:release-fixture, or run through npm run test:e2e:calc*, which builds it)`);
  check('the release fixture is release 9.9.9', readFileSync(join(NEXT, 'sw.js'), 'utf8').includes("const CACHE = 'w40k-calc-9.9.9';"));
  const overCalc = join(overDir, 'calc');
  const shown = (v) => page.waitForFunction((want) => document.querySelector('#app-version-mini')?.textContent.trim() === want, `v${v}`, { timeout: 30000 }).then(() => true, () => false);
  try {
    // A: the release without its sw.js (half a release): the page still runs its own complete set
    cpSync(NEXT, overCalc, { recursive: true, filter: (f) => basename(f) !== 'sw.js' });
    await page.reload();
    await page.waitForSelector('#app-version-mini');
    await page.waitForTimeout(1500);
    check('a page never mixes in a file of another version', (await page.textContent('#app-version-mini')).trim() === `v${CALC_VERSION}`, await page.textContent('#app-version-mini'));
    // B: the release is complete: sw.js names the new version
    // (the service worker's own network requests while 9.9.9 installs: Chromium reports them on the context, with
    // request.serviceWorker() set; the page's requests the worker answers from its cache never reach the network)
    const swFetched = [];
    const onSwRequest = (r) => { if (r.serviceWorker()) swFetched.push(new URL(r.url()).pathname); };
    ctx.on('request', onSwRequest);
    copyFileSync(join(NEXT, 'sw.js'), join(overCalc, 'sw.js'));
    await page.reload();
    check('a new version is downloaded whole and an untouched page reloads into it', await shown('9.9.9'), await page.textContent('#app-version-mini'));
    await page.waitForSelector('[data-attacker]', { timeout: 30000 });
    const caches9 = await page.evaluate(() => caches.keys());
    check('the old version\'s offline copy is removed', caches9.filter(k => k.startsWith('w40k-calc-')).join() === 'w40k-calc-9.9.9', caches9.join());
    const SHELL9 = parseShell(readFileSync(join(NEXT, 'sw.js'), 'utf8'));
    const cached9 = await page.evaluate(async () => (await (await caches.open('w40k-calc-9.9.9')).keys()).length);
    check('the new version is saved whole for offline use', cached9 === SHELL9.length, `${cached9} files cached, SHELL ${SHELL9.length}`);
    ctx.off('request', onSwRequest);
    // S9: a release downloads only changed code. The old version's ./assets/ files are content-hashed, so a name in
    // both SHELLs is the same bytes and is copied from the old cache; only the names new in 9.9.9 are fetched.
    const assetsOf = (shell) => shell.filter(u => u.startsWith('./assets/'));
    const oldAssets = new Set(assetsOf(SHELL));
    const newAssets = assetsOf(SHELL9);
    const changed = newAssets.filter(u => !oldAssets.has(u)).map(u => '/calc/' + u.slice(2)).sort();
    const fetchedAssets = [...new Set(swFetched.filter(p => p.startsWith('/calc/assets/')))].sort();
    const dataChunks = newAssets.filter(u => u.startsWith('./assets/data-'));
    console.log(`  release 9.9.9 install: ${newAssets.length} ./assets/ files, ${changed.length} new names, fetched ${fetchedAssets.length}: ${fetchedAssets.map(p => basename(p)).join(' ')}`);
    check('a release downloads no data-* chunk again (unchanged hashed chunks are copied from the old version\'s cache)',
      dataChunks.length > 0 && dataChunks.every(u => oldAssets.has(u)) && !fetchedAssets.some(p => p.startsWith('/calc/assets/data-')),
      `${dataChunks.length} data chunks; fetched ${fetchedAssets.join(' ')}`);
    check('a release downloads exactly the ./assets/ files whose names changed', changed.length > 0 && JSON.stringify(fetchedAssets) === JSON.stringify(changed),
      `changed ${changed.join(' ')} | fetched ${fetchedAssets.join(' ')}`);
    // a page in use is not reloaded under the player's hands: it offers to
    await page.keyboard.press('Shift');
    rmSync(overCalc, { recursive: true, force: true });
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    const bar = await page.waitForSelector('#update-banner', { timeout: 30000 }).then(() => true, () => false);
    check('a page already in use shows the New version bar instead of reloading', bar && (await page.textContent('#app-version-mini')).trim() === 'v9.9.9', await page.textContent('#app-version-mini'));
    if (bar) await page.tap('#update-reload');
    check('Reload on the bar opens the new version', await shown(CALC_VERSION), await page.textContent('#app-version-mini'));
  } finally {
    rmSync(overCalc, { recursive: true, force: true });
  }
  await page.waitForSelector('[data-attacker]', { timeout: 30000 });

  // --- board planner: official GW layout, tokens, rings, gap -> calculator, steps, ruler, export
  toScreen = (x, y) => page.evaluate(SCREEN_PT, [x, y]);
  const tokens = () => page.evaluate(() => window.__calc.board().tokens);
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  const missionTxt = (await page.textContent('#board-mission')).replace(/\s+/g, ' ');
  check('board picks the mission from both lists (Take and Hold vs Take and Hold)', /Battlefield Dominance/.test(missionTxt) && /Tipping Point/.test(missionTxt), missionTxt);
  check('official layout drawn (terrain + zones)', (await page.locator('#board-svg polygon').count()) > 40);
  await page.tap('button[data-action="board-variant"][data-value="2"]');
  check('layout 2 uses Search and Destroy (Event Companion v1.4)', /Search and Destroy/.test(await page.textContent('#board-mission')));
  await page.tap('button[data-action="board-variant"][data-value="1"]');
  await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
  await page.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Beastboss + Boyz' }).first().tap();
  let bTk = await tokens();
  const bGh = bTk.find(t => t.tk.startsWith('A:')), bBoyz = bTk.find(t => t.tk.startsWith('B:'));
  check('two units placed in their own deployment zones', bTk.length === 2 && bGh.y < 30 && bBoyz.y > 30, JSON.stringify(bTk));
  // drag the Grey Hunters 12" towards the Orks
  await intoView(page.locator('#board-host'));
  let p0 = await toScreen(bGh.x, bGh.y), p1 = await toScreen(bGh.x, bGh.y + 12);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x, p0.y + (p1.y - p0.y) * i / 6);
  await page.mouse.up();
  bTk = await tokens();
  const bGh2 = bTk.find(t => t.tk === bGh.tk);
  check('dragging moves the unit (~12")', Math.abs(bGh2.y - bGh.y - 12) < 0.5, `${bGh.y} -> ${bGh2.y}`);
  // select it (tap) and show its 24" range
  const empty = await toScreen(40, 30);
  await page.mouse.click(empty.x, empty.y); // tap empty board: clear the selection
  p0 = await toScreen(bGh2.x, bGh2.y);
  await page.mouse.click(p0.x, p0.y);
  check('tap selects the unit', (await page.evaluate(() => window.__calc.board().sel)) === bGh.tk);
  // the selected unit's actions are pinned at the bottom of the phone screen: the map stays put
  check('phone: a dock with the selected unit\'s actions is pinned to the bottom, map still in view', (await page.isVisible('#board-dock .dock-in')) && (await page.evaluate(() => window.scrollY)) < 200 && /Grey Hunters/.test(await page.textContent('#board-dock')));
  await page.locator('#board-dock button[data-action="board-ring"]', { hasText: 'Range 24"' }).tap();
  check('24" range ring drawn', (await page.locator('#board-svg [data-ring="r24"]').count()) === 1);
  // tap the Boyz: gap + Shoot -> calculator with that distance
  const b0 = await toScreen(bBoyz.x, bBoyz.y);
  const setupsBefore = await page.evaluate(() => JSON.stringify([window.__calc.state.setups, window.__calc.state.side, window.__calc.state.phase, window.__calc.state.chain ?? null]));
  await page.mouse.click(b0.x, b0.y);
  const gapTxt = await page.textContent('#board-gap');
  const gapIn = parseFloat(gapTxt.match(/([\d.]+)"/)[1]);
  check('second tap measures the gap between the units', gapIn > 0 && gapIn < 40, gapTxt);
  // the matchup card answers on the Board: shoot / fight / shoot-charge-fight odds, no trip to the Attack tab
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  const odds = await page.evaluate(() => {
    const row = (id) => { const el = document.getElementById(`board-odds-${id}`); return el ? { kills: Number(el.dataset.kills), wipe: Number(el.dataset.wipe), text: el.textContent } : null; };
    return { view: window.__calc.state.view, shoot: row('shoot'), fight: row('fight'), chain: row('chain'), charge: document.getElementById('board-odds-charge')?.textContent ?? '', dock: document.getElementById('dock-odds')?.textContent ?? '' };
  });
  const sightNow = await page.getAttribute('#board-sight', 'data-verdict').catch(() => null);
  check('board matchup card answers inline (still on the Board): shooting follows the line of sight, fight odds with a number',
    odds.view === 'board' && odds.shoot && (sightNow === 'blocked' ? /can see it in range/.test(odds.shoot.text) : odds.shoot.kills > 0) && odds.fight && odds.fight.kills > 0 && odds.chain && !/NaN/.test(odds.chain.text), JSON.stringify({ sightNow, odds }));
  check('…the chain row says the charge odds or that the gap is too long, and the phone dock repeats the headline',
    (gapIn > 12 ? /too far to charge/.test(odds.charge) : /charge lands/.test(odds.charge)) && /⚔/.test(odds.dock), JSON.stringify({ charge: odds.charge, dock: odds.dock, gapIn }));
  const setupsAfter = await page.evaluate(() => JSON.stringify([window.__calc.state.setups, window.__calc.state.side, window.__calc.state.phase, window.__calc.state.chain ?? null]));
  check('working out the odds leaves the Attack tab as it was', setupsAfter === setupsBefore);
  await intoView(page.locator('#board-pair'));
  await page.screenshot({ path: join(SHOTS, 'calc_19b_board_odds.png') });
  await page.screenshot({ path: join(SHOTS, 'calc_19_board.png') });
  await page.tap('button[data-action="board-attack"][data-phase="shooting"]');
  await page.waitForSelector('select[data-input="target"]');
  const fromBoard = await page.evaluate(() => { const st = window.__calc.state.setups['A:shooting']; return { t: st.targetKey, a: st.attackers.map(x => [x.unitKey, x.mods.distance]) }; });
  check('"Shoot →" opens the calculator: that unit into that target at the measured distance',
    fromBoard.t === bBoyz.tk.split(':')[1] && fromBoard.a.some(([k, d]) => k === bGh.tk.split(':')[1] && Math.abs(d - gapIn) <= 0.51), JSON.stringify({ fromBoard, gapIn, boyz: bBoyz.tk, gh: bGh.tk }));
  // plan steps: Turn 1 copies Deploy; moving in Turn 1 leaves Deploy untouched
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await page.tap('button[data-action="board-step-add"]');
  await intoView(page.locator('#board-host'));
  p0 = await toScreen(bGh2.x, bGh2.y); p1 = await toScreen(bGh2.x + 6, bGh2.y);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 4; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 4, p0.y);
  await page.mouse.up();
  const t1 = (await tokens()).find(t => t.tk === bGh.tk);
  await page.tap('button[data-action="board-step"][data-i="0"]');
  const d0 = (await tokens()).find(t => t.tk === bGh.tk);
  check('Turn 1 is its own step (Deploy keeps the old position)', Math.abs(t1.x - bGh2.x - 6) < 0.5 && Math.abs(d0.x - bGh2.x) < 0.01, JSON.stringify({ t1, d0 }));
  // rotate the Grey Hunters 90° (two 45° taps): rows of 5 become a column; then a 10-wide line
  await intoView(page.locator('#board-host'));
  p0 = await toScreen(bGh2.x, bGh2.y);
  await page.mouse.click(p0.x, p0.y);
  await page.tap('button[data-action="board-rotate"][data-deg="45"]');
  await page.tap('button[data-action="board-rotate"][data-deg="45"]');
  const spread = () => page.evaluate((tk) => {
    const g = document.querySelector(`#board-svg [data-tok="${tk}"]`).getBBox();
    return { w: g.width, h: g.height };
  }, bGh.tk);
  const rotated = await spread();
  check('rotating 90° turns the formation (taller than wide)', rotated.h > rotated.w && /Facing 90°/.test(await page.textContent('#board-panel')), JSON.stringify(rotated));
  await page.tap('button[data-action="board-rotate"][data-deg="-45"]');
  await page.tap('button[data-action="board-rotate"][data-deg="-45"]');
  await page.tap('button[data-action="board-formation"][data-value="10"]');
  const line = await spread();
  check('formation of 10 per row = a single line', line.w > 3 * line.h, JSON.stringify(line));
  // 1.210.0: turned 45° (a diagonal line), the unit can be picked up on its models only - the empty corners of the box
  // round it belong to whatever is under them (no more one big box round the whole formation)
  await page.tap('button[data-action="board-rotate"][data-deg="45"]');
  // (the first [data-tok]: the calc's token; on BoardUI's board its bases and letters carry the key too)
  await page.locator(`#board-svg [data-tok="${bGh.tk}"]`).first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  const grab = await page.evaluate((tk) => {
    const g = document.querySelector(`#board-svg [data-tok="${tk}"]`), r = g.getBoundingClientRect();
    const owner = (x, y) => document.elementFromPoint(x, y)?.closest('[data-tok]')?.dataset.tok ?? null;
    const pads = [...g.querySelectorAll('.tok-grab > :not(path)')];
    const onModels = pads.every(c => { const q = c.getBoundingClientRect(); return owner(q.x + q.width / 2, q.y + q.height / 2) === tk; });
    // the two corners of the box away from the line (the line runs corner to corner one way or the other)
    const cs = [[r.left + r.width * 0.1, r.top + r.height * 0.1], [r.right - r.width * 0.1, r.top + r.height * 0.1], [r.left + r.width * 0.1, r.bottom - r.height * 0.1], [r.right - r.width * 0.1, r.bottom - r.height * 0.1]];
    return { pads: pads.length, rect: g.querySelectorAll(':scope > rect').length, onModels, corners: cs.map(([x, y]) => owner(x, y)), w: r.width, h: r.height };
  }, bGh.tk);
  check('1.210.0: a diagonal line is picked up on its models (a pad round each), not anywhere in the box round it',
    grab.pads === 10 && grab.rect === 0 && grab.onModels && grab.corners.filter(o => o !== bGh.tk).length >= 2 && grab.w > 40 && grab.h > 40, JSON.stringify(grab));
  await page.screenshot({ path: join(SHOTS, 'calc_210_grab_pads.png') });
  await page.tap('button[data-action="board-rotate"][data-deg="-45"]');
  await page.tap('button[data-action="board-formation"][data-value="5"]');
  // zoom out past the board: whole board in view, centred, and the board fits the screen
  for (let i = 0; i < 4; i++) await page.tap('button[data-action="board-zoom"][data-z="1.4"]');
  // (the view in table inches: the calc's own board draws in inches, BoardUI's at 40 px an inch)
  const zo = await page.evaluate(() => { const svg = document.getElementById('board-svg'), k = document.getElementById('board-ui-host') ? 40 : 1; const [x, y, w] = svg.getAttribute('viewBox').split(' ').map(Number).map(v => v / k); return { x, w, h: svg.getBoundingClientRect().height, vh: innerHeight }; });
  check('zooming out goes past the whole board and keeps it centred', zo.w > 45 && Math.abs(zo.x + (zo.w - 44) / 2) < 0.6 && zo.h <= zo.vh, JSON.stringify(zo));
  await page.tap('button[data-action="board-zoom"][data-z="0"]');

  // ruler: 20" straight down
  await page.tap('button[data-action="board-mode"][data-value="ruler"]');
  await intoView(page.locator('#board-host'));
  p0 = await toScreen(4, 20); p1 = await toScreen(4, 40);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(p0.x, p0.y + (p1.y - p0.y) * i / 5);
  await page.mouse.up();
  const rulerTxt = await page.locator('#board-svg #ruler-label text').textContent();
  check('ruler measures 20.0"', rulerTxt === '20.0"', rulerTxt);
  await page.tap('button[data-action="board-mode"][data-value="move"]');
  // export the plan as an image (download on desktop browsers)
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.tap('button[data-action="board-share"]')]);
  check('plan exports as a PNG', /\.png$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  await dl.saveAs(join(SHOTS, 'calc_20_board_export.png'));
  await page.reload();
  await page.waitForSelector('#board-svg');
  check('board plan survives a reload (2 steps, 2 units)', await page.evaluate(() => { const b = window.__calc.board(); return b.plan.steps.length === 2 && b.tokens.length === 2; }));

  // --- table photo: a synthetic photo of the table taken from one end (perspective), corners tapped
  // anticlockwise (must not mirror), flattened under the map; a magenta "model" at board (30, 45)
  // must land at (30, 45)
  const PC = [[330, 140], [1080, 150], [1340, 930], [70, 915]]; // table corners in the 1400x1000 photo
  const photoB64 = await page.evaluate(async (pc) => {
    const { boardSvg } = await window.__calc.mod('boardview');
    const P = await window.__calc.mod('photo');
    const svgText = boardSvg({ forExport: true }).replace(/viewBox="[^"]*"/, 'viewBox="0 0 44 60"');
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    await img.decode();
    const bc = document.createElement('canvas'); bc.width = 880; bc.height = 1200;
    const bg = bc.getContext('2d'); bg.drawImage(img, 0, 0, 880, 1200);
    bg.fillStyle = '#ff00ff'; bg.beginPath(); bg.arc(30 * 20, 45 * 20, 15, 0, 7); bg.fill();
    const H = P.homography(pc, [[0, 0], [880, 0], [880, 1200], [0, 1200]]);
    const out = P.warpToBoard(bg.getImageData(0, 0, 880, 1200), H, { w: 1400, h: 1000 }, 1);
    for (let i = 0; i < out.data.length; i += 4) if (out.data[i + 3] === 0) { out.data[i] = 60; out.data[i + 1] = 45; out.data[i + 2] = 35; out.data[i + 3] = 255; }
    const c = document.createElement('canvas'); c.width = 1400; c.height = 1000;
    c.getContext('2d').putImageData(new ImageData(out.data, 1400, 1000), 0, 0);
    return c.toDataURL('image/jpeg', 0.92).split(',')[1];
  }, PC);
  const photoFile = join(SHOTS, 'calc_synthetic_table_photo.jpg');
  writeFileSync(photoFile, Buffer.from(photoB64, 'base64'));
  // (the page may be drawn again while the reloaded plan settles: scroll by id, not by a handle on the old element)
  await page.waitForSelector('#board-photo-bar');
  await page.evaluate(() => document.getElementById('board-photo-bar')?.scrollIntoView({ block: 'center' }));
  await page.setInputFiles('input[data-input="board-photo"]', photoFile);
  await page.waitForSelector('.photo-ov #photo-svg image');
  const imgToScreen = (x, y) => page.evaluate(([ix, iy]) => {
    const svg = document.getElementById('photo-svg');
    const pt = svg.createSVGPoint(); pt.x = ix; pt.y = iy;
    const q = pt.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, [x, y]);
  // the downscale keeps 1400 px (under the 1600 cap), so photo px = image px
  for (const i of [0, 3, 2, 1]) { const q = await imgToScreen(...PC[i]); await page.mouse.click(q.x, q.y); }
  check('corner screen: 4 corners placed, "Use photo" enabled', await page.isEnabled('.photo-ov [data-ov="ok"]'));
  // drag a corner a little and back: the loupe shows while the finger is down
  let q0 = await imgToScreen(...PC[2]);
  await page.mouse.move(q0.x, q0.y); await page.mouse.down(); await page.mouse.move(q0.x - 6, q0.y - 6);
  check('loupe shows while dragging a corner', await page.evaluate(() => [...document.querySelectorAll('#photo-svg g[clip-path]')].some(g => g.getAttribute('visibility') === 'visible')));
  await page.screenshot({ path: join(SHOTS, 'calc_22_photo_corners.png') });
  await page.mouse.move(q0.x, q0.y); await page.mouse.up();
  await page.tap('.photo-ov [data-ov="ok"]');
  await page.waitForSelector('#board-svg #board-photo', { timeout: 15000 });
  check('overlay closed after "Use photo"', (await page.locator('.photo-ov').count()) === 0);
  const samplePhoto = () => page.evaluate(async () => {
    const im = document.querySelector('#board-svg #board-photo');
    const img = new Image(); img.src = im.getAttribute('href'); await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, ppi = c.width / 44;
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const o = (y * c.width + x) * 4;
      if (d[o] > 200 && d[o + 1] < 90 && d[o + 2] > 200) { n++; sx += x; sy += y; }
    }
    const px = (bx, by) => { const o = (Math.floor(by * ppi) * c.width + Math.floor(bx * ppi)) * 4; return [d[o], d[o + 1], d[o + 2]]; };
    return { w: c.width, h: c.height, magenta: n ? { x: (sx / n + 0.5) / ppi, y: (sy / n + 0.5) / ppi, n } : null, corner: px(0.6, 0.6), farCorner: px(43.4, 59.4) };
  });
  const ph = await samplePhoto();
  const err = ph.magenta ? Math.hypot(ph.magenta.x - 30, ph.magenta.y - 45) : Infinity;
  check('photo flattened onto the board: the model at (30, 45) lands within 0.25"', err <= 0.25, JSON.stringify(ph));
  check('board corners line up (table mat, not the dark floor, at both corners)', ph.corner.reduce((a, b) => a + b) > 450 && ph.farCorner.reduce((a, b) => a + b) > 450, JSON.stringify(ph));
  console.log(`  photo trace error at the marker: ${err.toFixed(3)}" (photo ${ph.w}x${ph.h})`);
  // map over the photo: Photo only -> map hidden; back to Photo + map
  await page.tap('button[data-action="board-photo-map"][data-value="photo"]');
  check('"Photo" hides the map layer', await page.getAttribute('#board-svg #board-map', 'opacity') === '0');
  await page.tap('button[data-action="board-photo-map"][data-value="both"]');
  // wrong way round? Turn cycles which corner is the map's top-left; 4 turns = back where we started
  for (let i = 1; i <= 4; i++) {
    await page.tap('button[data-action="board-photo-turn"]');
    await page.waitForFunction((n) => window.__calc.board().photo?.turn === n % 4, i);
  }
  const ph2 = await samplePhoto();
  check('Turn x4 returns to the original photo', ph2.magenta && Math.hypot(ph2.magenta.x - 30, ph2.magenta.y - 45) <= 0.25, JSON.stringify(ph2.magenta));
  // trace: drag the Grey Hunters onto the magenta model; facing survives the drag; nudge moves 0.5"
  await intoView(page.locator('#board-host'));
  let ghPos = (await tokens()).find(t => t.tk === bGh.tk);
  if ((await page.evaluate(() => window.__calc.board().sel)) !== bGh.tk) { const q = await toScreen(ghPos.x, ghPos.y); await page.mouse.click(q.x, q.y); }
  await page.tap('button[data-action="board-rotate"][data-deg="45"]');
  await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
  p0 = await toScreen(ghPos.x, ghPos.y); p1 = await toScreen(30, 45);
  await page.mouse.move(p0.x, p0.y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
  await page.mouse.up();
  ghPos = (await tokens()).find(t => t.tk === bGh.tk);
  check('dragging keeps the unit\'s facing (45°)', ghPos.rot === 45 && Math.hypot(ghPos.x - 30, ghPos.y - 45) < 0.6, JSON.stringify(ghPos));
  if ((await page.evaluate(() => window.__calc.board().sel)) !== bGh.tk) { const q = await toScreen(ghPos.x, ghPos.y); await page.mouse.click(q.x, q.y); }
  await page.tap('button[data-action="board-nudge"][data-dx="0.5"]');
  const nud = (await tokens()).find(t => t.tk === bGh.tk);
  check('nudge → moves the unit 0.5" and shows its position', Math.abs(nud.x - ghPos.x - 0.5) < 1e-6 && /from left/.test(await page.textContent('#board-pos')), JSON.stringify({ ghPos, nud }));
  await page.tap('button[data-action="board-nudge"][data-dx="-0.5"]');
  await intoView(page.locator('#board-host'));
  await page.screenshot({ path: join(SHOTS, 'calc_23_board_photo.png') });
  await page.reload();
  await page.waitForSelector('#board-svg');
  await page.waitForSelector('#board-svg #board-photo', { timeout: 15000 });
  check('table photo survives a reload (stored on the device)', (await page.evaluate(() => window.__calc.board().photo?.taps?.length)) === 4);

  // --- line of sight + cover (11e terrain on the map), danger zones, threats, turn chain
  await page.tap('button[data-action="board-photo-map"][data-value="map"]');
  await page.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Meganobz' }).tap();
  const mnTk = (await tokens()).find(t => t.tk.startsWith('B:') && t.tk !== bBoyz.tk).tk;
  // find one spot where the Meganobz are hidden from the Grey Hunters behind terrain, and one in plain sight
  const spots = await page.evaluate(async ({ gh, mn }) => {
    const S = await window.__calc.mod('sight');
    const { LAYOUTS } = await window.__calc.mod('terrain-11e');
    const d = window.__calc.board();
    const pieces = LAYOUTS.find(l => l.id === d.layout).pieces;
    const U = Object.fromEntries(d.units.map(u => [u.tk, u]));
    const att = { ...U[gh], x: 22, y: 30, models: U[gh].models.map(m => ({ ...m })) };
    const range = Math.max(...U[gh].ranges);
    let blocked = null, clear = null;
    for (let y = 4; y <= 56 && !(blocked && clear); y += 1) for (let x = 3; x <= 41 && !(blocked && clear); x += 1) {
      const tgt = { ...U[mn], x, y };
      const v = S.sightVerdict(att, tgt, pieces, { range });
      if (!blocked && v.verdict === 'blocked' && !v.borderline && Math.hypot(x - 22, y - 30) < range) blocked = { x, y, v };
      if (!clear && v.verdict === 'clear' && !v.borderline && !v.cover && Math.hypot(x - 22, y - 30) < range - 6) clear = { x, y, v };
    }
    return { blocked, clear };
  }, { gh: bGh.tk, mn: mnTk });
  check('found a blocked and a clear spot on this layout', !!(spots.blocked && spots.clear), JSON.stringify(spots));
  const placeAt = (tk, x, y) => page.evaluate(([t, px, py]) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[t], { x: px, y: py }); }, [tk, x, y]);
  const pairUp = async () => {
    await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    const empty = await toScreen(43, 59.5); await page.mouse.click(empty.x, empty.y);
    const toks2 = await tokens();
    for (const tk of [bGh.tk, mnTk]) { const t = toks2.find(x => x.tk === tk); const q = await toScreen(t.x, t.y); await page.mouse.click(q.x, q.y); }
  };
  await page.evaluate(([t]) => { const p = window.__calc.board().plan; p.steps[p.cur].tokens[t].rot = 0; }, [bGh.tk]);
  await placeAt(bGh.tk, 22, 30);
  await placeAt(mnTk, spots.blocked.x, spots.blocked.y);
  await pairUp();
  let sightEl = page.locator('#board-sight');
  check('pair card shows line of sight: Blocked behind terrain', await sightEl.getAttribute('data-verdict') === 'blocked' && /Blocked/.test(await sightEl.textContent()), await sightEl.textContent().catch(() => 'no #board-sight'));
  await placeAt(mnTk, spots.clear.x, spots.clear.y);
  await pairUp();
  sightEl = page.locator('#board-sight');
  check('…and Clear in the open, no cover', await sightEl.getAttribute('data-verdict') === 'clear' && /Benefit of cover: no/.test(await sightEl.textContent()), await sightEl.textContent());
  await intoView(page.locator('#board-panel'));
  await page.screenshot({ path: join(SHOTS, 'calc_24_board_sight.png') });
  // danger zones from the Orks + who threatens the Grey Hunters
  await page.tap('button[data-action="board-danger"][data-value="B"]');
  check('danger zones drawn from army B (shooting + charge bands)', (await page.locator('#board-svg #danger-layer[data-from="B"] [data-dz]').count()) >= 2);
  // 1.130.0: shooting danger follows sight lines and stays on the board
  const dz = await page.evaluate(() => {
    const layer = document.querySelector('#board-svg #danger-layer'), g = layer?.querySelector('[data-dz="shoot"]');
    const rects = [...(g?.querySelectorAll('rect') ?? [])].map(r => [+r.getAttribute('x'), +r.getAttribute('y'), +r.getAttribute('width'), +r.getAttribute('height')]);
    return { clip: layer?.getAttribute('clip-path'), n: +(g?.dataset.cells ?? 0), total: +(g?.dataset.total ?? 0), inside: rects.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= 44 + 1e-6 && y + h <= 60 + 1e-6), rects: rects.length };
  });
  check('shooting danger: squares the Orks can see and reach, on the board only (terrain leaves gaps)', dz.clip === 'url(#dz-board)' && dz.inside && dz.n > 0 && dz.n < dz.total && dz.rects > 0, JSON.stringify(dz));
  check('…and the note says it follows line of sight after a move', /normal move .*then sees the square/.test(await page.textContent('#board-danger-note')));
  // 1.160.0: shooting danger = move, then sight + range from where the unit got to (not sight from where it stands)
  const dzMove = await page.evaluate(async () => {
    const S = await window.__calc.mod('sight');
    const { LAYOUTS } = await window.__calc.mod('terrain-11e');
    const d = window.__calc.board();
    const pieces = LAYOUTS.find(l => l.id === d.layout).pieces;
    const B = d.units.filter(u => u.tk.startsWith('B:') && u.ranges.length);
    const now = new Uint8Array(44 * 60), after = new Uint8Array(44 * 60);
    let far = 0;
    for (const u of B) {
      const v = S.visibleCells(u, pieces), r = Math.max(...u.ranges);
      const w = S.shotReachCells(u, pieces, { move: u.move, range: r });
      for (let k = 0; k < now.length; k++) {
        const x = Math.floor(k / 60) + 0.5, y = k % 60 + 0.5;
        if (v.cells[k] && u.models.some(m => Math.hypot(u.x + m.dx - x, u.y + m.dy - y) - 1.5 <= r)) now[k] = 1;
        if (w.cells[k]) after[k] = 1;
      }
      far = Math.max(far, u.move + r);
    }
    // a hatched square on the board that no Ork unit can see from where it stands: only a move opens it up
    const rects = [...document.querySelectorAll('#board-svg [data-dz="shoot"] rect')].map(e => [+e.getAttribute('x'), +e.getAttribute('y'), +e.getAttribute('height')]);
    const drawn = (k) => { const i = Math.floor(k / 60), j = k % 60; return rects.some(([x, y, h]) => x === i && j >= y && j < y + h); };
    let opened = -1, drawnMatches = true;
    for (let k = 0; k < after.length; k++) {
      if (after[k] !== (drawn(k) ? 1 : 0)) drawnMatches = false;
      if (opened < 0 && after[k] && !now[k]) opened = k;
    }
    return { units: B.map(u => `${u.tk} M${u.move} R${Math.max(...u.ranges)}`), seenFromWhereTheyStand: now.reduce((a, c) => a + c, 0), opened, at: opened >= 0 ? [Math.floor(opened / 60), opened % 60] : null, drawnMatches, n: after.reduce((a, c) => a + c, 0), far };
  });
  check('shooting danger counts where the Orks can move to: a square they cannot see from where they stand is hatched, and the map matches the move-then-shoot reach', dzMove.opened >= 0 && dzMove.drawnMatches && dzMove.n === dz.n, JSON.stringify(dzMove));
  console.log(`  [danger] Orks: ${dzMove.units.join(', ')}; squares in range and seen from where they stand ${dzMove.seenFromWhereTheyStand}, after a move ${dzMove.n} of 2640`);
  // the shooting overlay alone (charges off): the hatching stops at move + range and behind terrain
  check('the Orks have no Assault weapons: no after-an-Advance hatching', (await page.locator('#board-svg [data-dz="shoot-advance"]').count()) === 0);
  await page.tap('button[data-action="board-danger-kind"][data-k="charge"]');
  check('charges off: only the shooting hatching is drawn', (await page.locator('#board-svg #danger-layer [data-dz^="charge"]').count()) === 0 && (await page.locator('#board-svg #danger-layer [data-dz="shoot"]').count()) === 1);
  await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: join(SHOTS, 'calc_25b_board_danger_shooting.png') });
  // 1.160.0: from the Space Wolves - their Assault weapons (Grey Hunters 24") after an Advance (M + 6") reach more
  await page.tap('button[data-action="board-danger"][data-value="A"]');
  const dzAdv = await page.evaluate(async () => {
    const S = await window.__calc.mod('sight');
    const { LAYOUTS } = await window.__calc.mod('terrain-11e');
    const d = window.__calc.board();
    const pieces = LAYOUTS.find(l => l.id === d.layout).pieces;
    const A = d.units.filter(u => u.tk.startsWith('A:') && u.ranges.length);
    const normal = new Uint8Array(2640), adv = new Uint8Array(2640);
    for (const u of A) {
      const v = S.shotReachCells(u, pieces, { move: u.move, range: Math.max(...u.ranges) });
      for (let k = 0; k < 2640; k++) if (v.cells[k]) normal[k] = 1;
    }
    for (const u of A.filter(x => x.assaultRanges.length)) {
      const v = S.shotReachCells(u, pieces, { move: u.move + 6, range: Math.max(...u.assaultRanges) });
      for (let k = 0; k < 2640; k++) if (v.cells[k] && !normal[k]) adv[k] = 1;
    }
    const g = document.querySelector('#board-svg [data-dz="shoot-advance"]');
    const rects = [...(g?.querySelectorAll('rect') ?? [])].map(e => [+e.getAttribute('x'), +e.getAttribute('y'), +e.getAttribute('height')]);
    const drawn = (k) => { const i = Math.floor(k / 60), j = k % 60; return rects.some(([x, y, h]) => x === i && j >= y && j < y + h); };
    let matches = true;
    for (let k = 0; k < 2640; k++) if (adv[k] !== (drawn(k) ? 1 : 0)) matches = false;
    return { units: A.map(u => `${u.tk} M${u.move} R${Math.max(...u.ranges)} A${u.assaultRanges.join('/') || '-'}`), expected: adv.reduce((a, c) => a + c, 0), drawn: +(g?.dataset.cells ?? 0), matches, note: document.getElementById('board-danger-note')?.textContent ?? '' };
  });
  console.log(`  [danger] Space Wolves: ${dzAdv.units.join(', ')}; ${dzAdv.drawn} more squares after an Advance`);
  check('Space Wolves: squares only their Assault weapons reach after an Advance get their own hatching, matching M + 6" + Assault range', dzAdv.expected > 0 && dzAdv.drawn === dzAdv.expected && dzAdv.matches, JSON.stringify({ ...dzAdv, note: undefined }));
  check('…and the note explains the Advance hatching', /Assault weapons after an Advance/.test(dzAdv.note), dzAdv.note);
  await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: join(SHOTS, 'calc_25c_board_danger_advance.png') });
  await page.tap('button[data-action="board-danger"][data-value="B"]');
  await page.tap('button[data-action="board-danger-kind"][data-k="charge"]');
  check('Grey Hunters list the Ork units that threaten them next turn', /charge \d+%|🎯/.test(await page.textContent('#board-threats')), await page.textContent('#board-threats'));
  // 1.157.0: every section of the selected unit folds away (▾ / ▴), all shut at first; what the player opens stays open
  // (the other tests start with them open: FOLDS_OPEN below). Back to a first visit: no fold remembered.
  await page.evaluate((k) => { localStorage.removeItem(k); window.__calc.state.board.folds = null; }, FOLDS_KEY);
  const redraw = () => page.tap('button[data-action="board-danger"][data-value="B"]');   // re-draws the panel, the danger overlay stays on B
  await redraw();
  const fold = () => page.evaluate(() => ({ all: [...document.querySelectorAll('#board-panel details.board-fold')].map(d => `${d.dataset.key}:${d.open ? 'open' : 'shut'}`),
    thr: document.getElementById('board-threats-fold')?.open, rings: document.getElementById('board-rings-fold')?.open, pair: document.getElementById('board-pair-fold')?.open,
    sum: document.querySelector('#board-threats-fold > summary')?.textContent ?? '', vis: !!document.getElementById('board-threats')?.checkVisibility() }));
  const f0 = await fold();
  check('first visit: every section of the selected unit is folded (Show around, Position, Models left, the matchup, Threatened next turn by)',
    f0.all.length >= 5 && f0.all.every(x => x.endsWith(':shut')) && ['rings', 'pos', 'pair', 'threats'].every(k => f0.all.includes(`${k}:shut`)) && !f0.vis, JSON.stringify(f0));
  check('…the folded threats still say how many can reach it', /Threatened next turn by · \d+ units?/.test(f0.sum), f0.sum);
  await intoView(page.locator('#board-panel'));
  await page.screenshot({ path: join(SHOTS, 'calc_24a_board_all_folded.png') });
  await page.tap('#board-threats-fold > summary');
  await page.tap('#board-rings-fold > summary');
  await redraw();
  const f1 = await fold();
  const kept = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), FOLDS_KEY);
  check('…▾ opens a section; it stays open through a re-draw and is remembered for next time, the others stay shut', f1.thr && f1.vis && f1.rings && !f1.pair && kept.threats === true && kept.rings === true, JSON.stringify({ f1, kept }));
  await intoView(page.locator('#board-threats-fold'));
  await page.screenshot({ path: join(SHOTS, 'calc_24b_board_folds.png') });
  await page.tap('#board-rings-fold > summary');
  await redraw();
  check('…▴ folds it again, through a re-draw too', (await fold()).rings === false);
  // the rest of the run works with the sections open
  await page.evaluate(([k, v]) => { localStorage.setItem(k, v); window.__calc.state.board.folds = null; }, [FOLDS_KEY, FOLDS_OPEN]);
  await redraw();
  await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: join(SHOTS, 'calc_25_board_danger.png') });
  await page.tap('button[data-action="board-danger"][data-value="off"]');
  // board -> turn chain (shoot, charge, fight) with this gap; cover + models seeing passed to the calculator
  await pairUp();
  const chainGap = parseFloat((await page.textContent('#board-gap')).match(/([\d.]+)"/)[1]);
  // in plain sight: the Board's matchup card has shooting odds too, and its whole-turn odds match the chain sheet
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  const odds2 = await page.evaluate(() => { const g = (id) => { const el = document.getElementById(`board-odds-${id}`); return el ? { kills: Number(el.dataset.kills), wipe: Number(el.dataset.wipe), text: el.textContent } : null; }; return { shoot: g('shoot'), chain: g('chain'), charge: document.getElementById('board-odds-charge')?.textContent ?? '' }; });
  check('board odds in plain sight: shooting kills, and the chain row adds the charge', odds2.shoot?.kills > 0 && odds2.chain?.kills >= odds2.shoot.kills * 0.8 && /charge lands|too far/.test(odds2.charge), JSON.stringify(odds2));
  await intoView(page.locator('#board-pair'));
  await page.screenshot({ path: join(SHOTS, 'calc_25b_board_odds_clear.png') });
  // weapons: each shooting weapon counts the models that see the target within its own range; − / + per weapon
  await page.tap('#board-pair button[data-action="board-weapons"]');
  await page.waitForSelector('#board-weapons [data-wrow]');
  const wrows = () => page.$$eval('#board-weapons [data-wrow][data-phase="shooting"]', els => els.map(el => ({ id: el.dataset.wrow, count: Number(el.dataset.count), text: el.textContent.replace(/\s+/g, ' ') })));
  let wr = await wrows();
  const outRow = wr.find(r => /0\/\d+ see it within 12"/.test(r.text) && r.count > 0), inRow = wr.find(r => /within 24"/.test(r.text) && r.count > 0);
  const warnIds = await page.$$eval('#board-weapons [data-wrow][data-warn="1"]', els => els.map(el => el.dataset.wrow));
  check(`at ${chainGap}" a 12" weapon is only flagged, not taken out (the Board is approximate); a 24" weapon is not flagged`, chainGap > 12 && outRow && inRow && warnIds.includes(outRow.id) && !warnIds.includes(inRow.id), JSON.stringify({ wr, warnIds }));
  await page.screenshot({ path: join(SHOTS, 'calc_25c_board_weapons.png') });
  const killsBefore = await page.getAttribute('#board-odds-shoot', 'data-kills');
  await page.tap(`#board-weapons button[data-action="board-wcount"][data-row="${outRow.id}"][data-delta="-1"]`);
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  wr = await wrows();
  const outRow2 = wr.find(r => r.id === outRow.id);
  check('− on the Board takes one weapon away, marks it set by hand, and the odds are worked out again', outRow2.count === outRow.count - 1 && /set by hand/.test(outRow2.text) && (await page.locator('#board-weapons button[data-action="board-wauto"]').count()) === 1, JSON.stringify({ outRow, outRow2, killsBefore }));
  // Rules & stratagems on the matchup card: situation, abilities, stratagems and the target's rules per phase
  await page.tap('#board-pair button[data-action="board-rules"]');
  await page.waitForSelector('#board-rules .board-rules-phase[data-phase="shooting"]');
  const stat = page.locator('#board-rules .board-rules-phase[data-phase="shooting"] button[data-action="board-sit"][data-key="stationary"]').first();
  check('Rules & stratagems lists the shooting situation (Remained stationary) for the attacker', (await stat.count()) === 1 && (await stat.getAttribute('aria-pressed')) === 'false');
  await stat.tap();
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  check('…tapping it switches it on for this matchup', (await page.getAttribute('#board-rules .board-rules-phase[data-phase="shooting"] button[data-action="board-sit"][data-key="stationary"]', 'aria-pressed')) === 'true');
  const stratBtn = page.locator('#board-rules .board-rules-phase[data-phase="shooting"] [data-rules-atk] button[data-action="board-rule"]', { hasText: 'CP' }).first();
  const stratId = (await stratBtn.count()) ? await stratBtn.getAttribute('data-id') : null;
  if (stratId) {
    await stratBtn.tap();
    await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
    check('…a stratagem chip switches the stratagem on, and the card says so', (await page.getAttribute(`#board-rules button[data-action="board-rule"][data-id="${stratId}"]`, 'aria-pressed')) === 'true' && /stratagems? on/.test(await page.textContent('#board-rules-btn')));
  }
  await page.waitForSelector('#board-strat-hint[data-state="done"]', { timeout: 60000 });
  const hint = (await page.textContent('#board-strat-hint')).replace(/\s+/g, ' ').trim();
  console.log(`  (stratagem hint on the card: ${hint})`);
  check('the card says which stratagem would help most, or that none would change much', /💡/.test(hint) && (/CP\)/.test(hint) || /None of your stratagems/.test(hint)), hint);
  await page.evaluate(() => document.querySelector('[data-odds-host]').scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: join(SHOTS, 'calc_25f_board_odds_hint.png') });
  // the second phase starts folded; it opens on a tap, and a doctrine is a situation chip there
  const fightPh = '#board-rules .board-rules-phase[data-phase="fight"]';
  check('the Fight phase of Rules & stratagems starts folded', (await page.getAttribute(fightPh, 'data-open')) === '0');
  await page.tap(`${fightPh} button[data-action="board-rules-phase"]`);
  await page.waitForSelector(`${fightPh}[data-open="1"]`);
  const doc = page.locator(`${fightPh} button[data-action="board-sit"][data-key^="doctrine:"]`).first();
  if (await doc.count()) {
    await doc.tap();
    await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
    const dk = await doc.getAttribute('data-key');
    check('a combat doctrine can be switched on from the Board (the stratagems that need it then apply)', (await page.getAttribute(`${fightPh} button[data-key="${dk}"]`, 'aria-pressed')) === 'true', dk);
    await page.tap(`${fightPh} button[data-key="${dk}"]`);
    await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  }
  await intoView(page.locator('#board-rules'));
  await page.screenshot({ path: join(SHOTS, 'calc_25e_board_rules.png') });
  await page.tap(`${fightPh} button[data-action="board-rules-phase"]`);
  // Shooting details -> the Attack tab fires the same count, and its 12" weapons say no model reaches
  await page.tap('#board-pair button[data-action="board-attack"][data-phase="shooting"]');
  await page.waitForSelector(`[data-attacker] .weapon[data-row="${outRow.id}"]`);
  const atkRow = await page.textContent(`[data-attacker] .weapon[data-row="${outRow.id}"] .val`);
  const atk12 = await page.$$eval('[data-attacker] .weapon[data-row]', els => els.filter(el => /^\s*12"/.test(el.querySelector('.wstats')?.textContent ?? '')).map(el => ({ val: el.querySelector('.val')?.textContent, text: el.textContent.replace(/\s+/g, ' ') })));
  check('Shooting details → the Attack tab fires the count set on the Board, and its 12" weapons say no model sees the target within 12"', atkRow.startsWith(`${outRow.count - 1}/`) && atk12.length >= 1 && atk12.every(r => /0\/\d+ models? see the target within 12"/.test(r.text)), JSON.stringify({ atkRow, atk12 }));
  await page.screenshot({ path: join(SHOTS, 'calc_25d_attack_from_board_weapons.png') });
  const atkE = await page.evaluate(([u]) => { const e = window.__calc.state.setups['A:shooting'].attackers.find(x => x.unitKey === u); return { mods: e.mods, ro: e.ruleOverrides ?? {} }; }, [bGh.tk.split(':')[1]]);
  check('…and takes the situation and stratagem set on the Board with it', atkE.mods.stationary === true && (!stratId || atkE.ro[stratId] === true), JSON.stringify({ atkE, stratId }));
  // back as it was for the rest of the run: through the Attack tab's own chips
  await page.tap('[data-attacker] button[data-action="amod-toggle"][data-key="stationary"]');
  if (stratId) await page.tap(`[data-attacker] button[data-action="arule"][data-id="${stratId}"]`);
  await page.tap('[data-attacker] button[data-action="count-auto"]').catch(() => {});
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await pairUp();
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
  await page.tap('#board-pair button[data-action="board-weapons"]');
  await page.tap('#board-pair button[data-action="board-rules"]');
  await page.tap('button[data-action="board-attack"][data-phase="chain"]');
  await page.waitForSelector('#chain-total', { timeout: 60000 });
  await page.waitForFunction(() => window.__calc.state.chainResult && !window.__calc.state.chainBusy, null, { timeout: 60000 });
  { const r = await page.evaluate(() => ({ k: window.__calc.state.chainResult.meanKills, w: window.__calc.state.chainResult.pWipe }));
    check('…and those whole-turn odds match the Attack tab\'s chain sheet opened from it', Math.abs(r.k - odds2.chain.kills) <= 0.1 * Math.max(1, r.k) + 0.2 && Math.abs(r.w - odds2.chain.wipe) <= 0.05, JSON.stringify({ board: odds2.chain, sheet: r })); }
  const ch = await page.evaluate(() => ({ r: window.__calc.state.chainResult, c: window.__calc.state.chain, setup: window.__calc.state.setups[`${window.__calc.state.side}:shooting`] }));
  check('turn chain opens from the board: Grey Hunters shoot, charge and fight the Meganobz', ch.c.chargerKey === bGh.tk.split(':')[1] && ch.setup.targetKey === mnTk.split(':')[1] && ch.c.gap >= chainGap - 0.06 && ch.c.gap - chainGap < 0.56 && ch.c.gap * 2 === Math.round(ch.c.gap * 2), JSON.stringify({ c: ch.c, t: ch.setup.targetKey }));
  check('chain result: total = shooting + fight, odds in range', ch.r && Math.abs(ch.r.meanKills - ch.r.meanShoot - ch.r.meanFight) < 1e-9 && ch.r.pChargeGivenSurvive >= 0 && ch.r.pChargeGivenSurvive <= 1 && ch.r.pWipe <= 1, JSON.stringify(ch.r && { s: ch.r.meanShoot, f: ch.r.meanFight, p: ch.r.pChargeGivenSurvive }));
  check('board passed cover = no for a target in plain sight', ch.setup.defManual?.cover === false);
  // 11.04: the target must be within 12" and within the charge roll - from more than 12" there is no charge
  if (ch.c.gap > 12) check(`${ch.c.gap}" on the board: the chain says the charge cannot be made`, ch.r.pChargeGivenSurvive === 0 && ch.r.meanFight === 0 && /more than 12": cannot be charged/.test(await page.textContent('#chain-need')), await page.textContent('#chain-need'));
  // at 9" it is a 9+ on 2D6: 28% (the old "gap - 2" rule made it 58%)
  for (let g = ch.c.gap; g > 9; g -= 0.5) await page.tap('button[data-action="chain-gap"][data-delta="-0.5"]');
  for (let g = ch.c.gap; g < 9; g += 0.5) await page.tap('button[data-action="chain-gap"][data-delta="0.5"]');
  await page.waitForFunction(() => { const s = window.__calc.state; return s.chain.gap === 9 && s.chainResult && !s.chainBusy; }, null, { timeout: 60000 });
  const p0Charge = await page.evaluate(() => window.__calc.state.chainResult.pChargeGivenSurvive);
  check('a 9" charge in the chain lands about 28% of the time (9+ on 2D6)', Math.abs(p0Charge - 10 / 36) < 0.02 && /9\+ on 2D6/.test(await page.textContent('#chain-need')), `${p0Charge} | ${await page.textContent('#chain-need')}`);
  for (let i = 0; i < 4; i++) await page.tap('button[data-action="chain-gap"][data-delta="0.5"]');
  await page.waitForFunction((p) => { const s = window.__calc.state; return s.chain.gap === 11 && s.chainResult && !s.chainBusy && s.chainResult.pChargeGivenSurvive < p; }, p0Charge, { timeout: 60000 });
  check('a longer charge lowers the odds', true);
  await page.screenshot({ path: join(SHOTS, 'calc_26_turn_chain.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  // several attackers into one target: ＋ Add attacker, then tap another of your units
  {
    const before = new Set((await tokens()).map(t => t.tk));
    const placeBtn = page.locator('button[data-action="board-place"][data-side="A"]').first();
    const xName = (await placeBtn.textContent()).replace(/[＋+].*$/, '').replace(/\s+/g, ' ').trim();
    await placeBtn.tap();
    const xTk = (await tokens()).find(t => !before.has(t.tk) && t.tk.startsWith('A:')).tk;
    await placeAt(xTk, 32, 27);
    await pairUp();
    await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
    const k1 = Number(await page.getAttribute('#board-odds-shoot', 'data-kills'));
    await page.tap('#board-pair button[data-action="board-add-attacker"]');
    check('＋ Add attacker asks for another of your units', /Tap another of your units/.test(await page.textContent('#board-adding')));
    await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    const xt = (await tokens()).find(t => t.tk === xTk), xq = await toScreen(xt.x, xt.y);
    await page.mouse.click(xq.x, xq.y);
    await page.waitForSelector('#board-extras [data-extra]', { timeout: 5000 }).catch(async () => console.log('  debug: add attacker tap', JSON.stringify({ xTk, xt, gh: (await tokens()).find(t => t.tk === bGh.tk), b: await page.evaluate(() => { const b = window.__calc.board(); return { sel: b.sel, sel2: b.sel2, selMore: b.selMore }; }) })));
    await page.waitForSelector('#board-extras [data-extra]');
    await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
    const multi = await page.evaluate(() => ({ title: document.querySelector('#board-pair-fold > summary').textContent, b: window.__calc.board(), shoot: document.getElementById('board-odds-shoot')?.textContent ?? '', kills: Number(document.getElementById('board-odds-shoot')?.dataset.kills ?? NaN), dock: document.getElementById('dock-gap')?.textContent ?? '' }));
    check('the matchup card is now both units into the target, the odds are the two together, and the dock says +1',
      multi.title.includes('Grey Hunters') && multi.title.includes(' + ') && multi.b.sel === bGh.tk && multi.b.sel2 === mnTk && /All shoot/.test(multi.shoot) && multi.kills >= k1 * 0.9 && /\+1/.test(multi.dock), JSON.stringify({ title: multi.title, xName, k1, kills: multi.kills, shoot: multi.shoot, dock: multi.dock }));
    // the charge: by default the melee unit closest to the target; the chips pick another
    const xGap = (await tokens()).length && await page.evaluate(([x]) => document.querySelector(`#board-extras [data-extra="${x}"]`)?.textContent ?? '', [xTk]);
    const chg = await page.evaluate(() => ({ on: document.querySelector('#board-charger .chip.on')?.textContent ?? '', n: document.querySelectorAll('#board-charger .chip').length, charge: document.getElementById('board-odds-charge')?.textContent ?? '' }));
    const xg = parseFloat((xGap.match(/([\d.]+)"/) ?? [])[1]);
    if (chg.n > 1) check('with two melee units the closer one charges by default (the chips pick another)', xg < chainGap ? chg.on.includes(`${xg.toFixed(1)}"`) && (xg <= 12 ? /charge lands/.test(chg.charge) : true) : true, JSON.stringify({ chg, xg, chainGap }));
    await page.waitForSelector('#board-strat-hint[data-state="done"]', { timeout: 90000 });
    const mh = (await page.textContent('#board-strat-hint')).replace(/\s+/g, ' ').trim();
    console.log(`  (stratagem hint, two attackers: ${mh})`);
    await page.evaluate(() => document.getElementById('board-pair').scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: join(SHOTS, 'calc_26b_board_two_attackers.png') });
    // Shooting details -> the Attack tab has both units attacking that target, and the same combined odds
    await page.tap('#board-pair button[data-action="board-attack"][data-phase="shooting"]');
    await page.waitForSelector('select[data-input="target"]');
    await page.waitForFunction(() => window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
    const at = await page.evaluate(() => { const st = window.__calc.state.setups['A:shooting']; return { t: st.targetKey, a: st.attackers.map(e => e.unitKey), k: window.__calc.state.result.meanKills }; });
    check('Shooting details → both units attack that target on the Attack tab, with the same combined odds',
      at.t === mnTk.split(':')[1] && at.a.length === 2 && at.a.includes(bGh.tk.split(':')[1]) && at.a.includes(xTk.split(':')[1]) && Math.abs(at.k - multi.kills) <= 0.15 * Math.max(1, at.k) + 0.2, JSON.stringify({ at, board: multi.kills }));
    await page.tap('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-svg');
    // a stratagem on each unit together: "Use all" (when together beats the best one alone) - against the 21 Boyz,
    // where two stratagems are worth more than one (tap the Boyz: same two attackers, new target)
    await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    { const bt = (await tokens()).find(t => t.tk === bBoyz.tk), bq = await toScreen(bt.x, bt.y); await page.mouse.click(bq.x, bq.y); }
    await page.waitForSelector('#board-extras [data-extra]');
    await page.waitForSelector('#board-strat-hint[data-state="done"]', { timeout: 90000 });
    console.log(`  (two attackers into the Boyz: ${(await page.textContent('#board-strat-hint')).replace(/\s+/g, ' ').trim()} | app log: ${hintLogs.at(-1) ?? 'none'})`);
    const combo = page.locator('#board-strat-hint button[data-action="board-rule-combo"]').first();
    if (await combo.count()) {
      const pairs = JSON.parse(await combo.getAttribute('data-pairs'));
      await combo.tap();
      await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
      const st = await page.evaluate((pp) => pp.map(([a, id]) => ({ a, id, on: Object.entries(window.__calc.state.boardCounts).some(([k, v]) => k.includes(`:${a}>`) && v.rules?.[id] === true) })), pairs);
      check('“Use all” switches on a stratagem on each unit together', pairs.length > 1 && st.every(x => x.on), JSON.stringify(st));
      await page.evaluate(() => document.getElementById('board-pair').scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(SHOTS, 'calc_26c_board_combo_used.png') });
      // (clean-up for the rest of the run: the matchup's stratagems off again)
      await page.evaluate((pp) => { for (const [k, v] of Object.entries(window.__calc.state.boardCounts)) for (const [a, id] of pp) if (k.includes(`:${a}>`) && v.rules) delete v.rules[id]; }, pairs);
    } else {
      check('two attackers: the stratagem hint is worked out for the attack together', /💡/.test(mh), mh);
      // these armies never make a combination worth it: feed one in (real stratagems of each unit, made-up odds) to
      // check how it reads and that "Use all" really switches both on (the toggling is the real path)
      await page.tap('#board-pair button[data-action="board-rules"]');
      await page.waitForSelector('#board-rules [data-rules-atk]');
      // (the Terminator Assault Squad has no guns: the combination is in the fight)
      if ((await page.getAttribute('#board-rules .board-rules-phase[data-phase="fight"]', 'data-open')) === '0') await page.tap('#board-rules .board-rules-phase[data-phase="fight"] button[data-action="board-rules-phase"]');
      await page.waitForSelector('#board-rules .board-rules-phase[data-phase="fight"][data-open="1"]');
      const picks = await page.$$eval('#board-rules .board-rules-phase[data-phase="fight"] [data-rules-atk]', (els) => {
        const used = new Set(), out = [];
        for (const el of els) {
          // (one stratagem, once: its options "…:alt1" are the same stratagem)
          const sk = (x) => x.dataset.id.replace(/:alt\d+$/, '');
          const b = [...el.querySelectorAll('button[data-action="board-rule"]')].find(x => /CP/.test(x.textContent) && !used.has(sk(x)) && x.getAttribute('aria-pressed') === 'false');
          if (b) { used.add(sk(b)); out.push({ attacker: el.dataset.rulesAtk, id: b.dataset.id, name: b.textContent.split('·').pop().trim(), unit: el.textContent.trim().split('\n')[0] }); }
        }
        return out;
      });
      if (picks.length > 1) {
        await page.evaluate((pk) => window.__calc.board().showHints([{ phase: 'fight', combo: pk.map(p => ({ ...p, cp: 1 })), cp: pk.length, score: 30, base: { pWipe: 0.1, meanWounds: 2 }, with: { pWipe: 0.4, meanWounds: 5 } }]), picks);
        const line = (await page.textContent('#board-strat-hint')).replace(/\s+/g, ' ');
        check('a combination reads "Together: A on X + B on Y (2CP)" with Use all', /Together:/.test(line) && / \+ /.test(line) && /\(2CP\)/.test(line), line);
        await page.evaluate(() => document.getElementById('board-pair').scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: join(SHOTS, 'calc_26c_board_combo_hint.png') });
        await page.tap('#board-strat-hint button[data-action="board-rule-combo"]');
        await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000 });
        const on = await page.$$eval('#board-rules button[data-action="board-rule"][aria-pressed="true"]', els => els.map(e => e.dataset.id));
        check('“Use all” switches the stratagem on for each unit (Rules & stratagems shows both on)', picks.every(p => on.includes(p.id)), JSON.stringify({ picks: picks.map(p => p.id), on }));
        await page.evaluate((pp) => { for (const [k, v] of Object.entries(window.__calc.state.boardCounts)) for (const p of pp) if (k.includes(`:${p.attacker}>`) && v.rules) delete v.rules[p.id]; }, picks);
      } else check('two attackers: no two different stratagems to combine', true);
      await page.tap('#board-pair button[data-action="board-rules"]');
    }
    await page.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    { const mt = (await tokens()).find(t => t.tk === mnTk), mq = await toScreen(mt.x, mt.y); await page.mouse.click(mq.x, mq.y); }
    await page.waitForSelector('#board-extras [data-extra]');
    await page.tap('#board-pair button[data-action="board-extra-remove"]');
    check('✕ takes the added unit out of the attack again', (await page.locator('#board-extras [data-extra]').count()) === 0 && !(await page.textContent('#board-pair-fold > summary')).includes(' + '));
    // off the board again, so the rest of the run sees the board as it was
    await page.evaluate(([t]) => { const p = window.__calc.board().plan; delete p.steps[p.cur].tokens[t]; }, [xTk]);
    await page.tap('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-svg');
  }

  // --- Mission tab: forecast for both players, objective plan, secondary card sheet, in-game tracker
  await page.tap('button[data-action="view"][data-value="setup"]');
  await page.tap('button[data-action="view"][data-value="forecast"]');
  await page.waitForSelector('#fc-win', { timeout: 60000 });
  await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.levers?.length >= 4; }, null, { timeout: 60000 });
  let mi = await page.evaluate(() => window.__calc.mission());
  // (the primaries are named in the Set-up checklist)
  await page.tap('button[data-action="view"][data-value="setup"]');
  const missionNames = await page.textContent('#mission-names');
  await page.tap('button[data-action="view"][data-value="forecast"]');
  check('mission tab names both primaries and classifies the objectives (2 homes, centre, expansions)', /plays/.test(missionNames)
    && mi.objectives.filter(o => o.cls === 'home').length === 2 && mi.objectives.some(o => o.cls === 'central'), JSON.stringify(mi.objectives));
  check('forecast: a VP range for each player, win chance and lead by round', mi.result.A.p10 <= mi.result.A.p50 && mi.result.A.p50 <= mi.result.A.p90
    && Math.abs(mi.result.pWinA + mi.result.pWinB + mi.result.pDraw - 1) < 1e-9 && (await page.locator('#fc-lead .cell').count()) === 5, JSON.stringify({ A: mi.result.A.mean, B: mi.result.B.mean }));
  check('caps respected (each player at most 100 VP; 15 per round per source)', ['A', 'B'].every(X => mi.result[X].p90 <= 100 && mi.result[X].prim.every(v => v <= 15) && mi.result[X].sec.every(v => v <= 15)));
  check('what-ifs listed (objectives, trading)', (await page.locator('#fc-levers tbody tr').count()) >= 4);
  await page.screenshot({ path: join(SHOTS, 'calc_27_mission_forecast.png') });
  // the forecast knows the armies: the 2,000-point list is the clear favourite over the 665-point one,
  // and its units destroyed per turn come from the calculator. (Read once the unit-vs-unit odds are in:
  // until then the forecast on screen uses the same default kill rate for both armies.)
  await page.waitForFunction(() => window.__calc.mission().pairsReady && !window.__calc.mission().busy, null, { timeout: 120000 });
  mi = await page.evaluate(() => window.__calc.mission());
  check('forecast favours the much bigger army (was a coin flip before 1.92)', mi.result.pWinA > 0.85 && mi.result.A.mean > mi.result.B.mean + 20, JSON.stringify({ win: mi.result.pWinA, A: mi.result.A.mean, B: mi.result.B.mean }));
  check('units destroyed per turn come from the calculator for both armies', mi.killRate.A.from === 'calc' && mi.killRate.B.from === 'calc' && mi.killRate.A.rate > mi.killRate.B.rate && mi.params.players.A.killRate === null && !!mi.params.fracs,
    JSON.stringify(mi.killRate));
  check('units left by round and wipe-out chance are shown', (await page.locator('#fc-units tbody tr').count()) === 2 && mi.result.B.pTabled > mi.result.A.pTabled && mi.result.B.unitsLeft[4] < mi.result.B.unitsLeft[0]);
  check('first / second turn split is shown for a roll-off', /going first/.test(await page.textContent('#fc-first')));
  await page.locator('#fc-basis summary').tap();
  const basis = await page.textContent('#fc-basis');
  check('"What this forecast is built from" names rules, your input, the calculator, real games and assumptions',
    ['Rules', 'Your input', 'Calculator', 'Real games', 'Assumption'].every(k => basis.includes(k)) && /94,739 real 11th edition/.test(basis) && /18,790 recorded 10th edition games/.test(basis), basis.slice(0, 200));
  await intoView(page.locator('#fc-basis'));
  await page.screenshot({ path: join(SHOTS, 'calc_37_forecast_basis.png') });
  await intoView(page.locator('#fc-win'));
  // plan: give A the centre from round 2 -> A scores more primary than B by a wider gap
  const winBefore = mi.result.pWinA;
  const gapBefore = mi.result.A.primMean - mi.result.B.primMean;
  const centre = mi.objectives.find(o => o.cls === 'central').id;
  for (let r = 2; r <= 5; r++) {
    // cycle the cell until it shows A
    for (let k = 0; k < 3 && (await page.evaluate(([rr, o]) => window.__calc.mission().plan[rr][o], [r, centre])) !== 'A'; k++) {
      await page.tap(`button[data-action="mission-plan"][data-r="${r}"][data-o="${centre}"]`);
    }
  }
  await page.waitForFunction((c) => { const m = window.__calc.mission(); return m.result && !m.busy && [2, 3, 4, 5].every(r => m.params.plan[r][c] === 'A'); }, centre, { timeout: 60000 });
  await page.waitForTimeout(400);
  await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 60000 });
  {
    // (this matchup is one-sided already, so the effect is small here; the size of the effect in an
    // even game is checked in tests/calc-forecast.test.mjs "plan uncertainty")
    const fcAfter = await page.evaluate(() => window.__calc.mission().result);
    check('the plan change reaches the forecast: A\'s primary lead does not shrink, win chance holds', fcAfter.A.primMean - fcAfter.B.primMean > gapBefore - 0.3 && fcAfter.pWinA >= winBefore - 0.02,
      `primary gap ${gapBefore.toFixed(1)} -> ${(fcAfter.A.primMean - fcAfter.B.primMean).toFixed(1)}, win ${winBefore.toFixed(2)} -> ${fcAfter.pWinA.toFixed(2)}`);
  }
  // the forecast headline stays pinned in every Mission view
  await page.tap('button[data-action="view"][data-value="setup"]');
  check('the top bar has the steps (Game … Play), Set-up has Set-up / Cards, and the forecast headline is pinned', (await page.locator('#steps .tab').count()) === 6 && (await page.locator('#tools .tool-btn').count()) === 4 && (await page.locator('#mission-top .seg button[data-action="mission-tab"]').count()) === 2 && /you win/.test(await page.textContent('#fc-mini')));
  // secondary card sheet (Cards view)
  await page.tap('button[data-action="mission-tab"][data-value="cards"]');
  await page.waitForSelector('#mission-cards tr.card-row');
  check('Cards view keeps the headline and starts at the top', /you win/.test(await page.textContent('#fc-mini')) && (await page.evaluate(() => window.scrollY)) < 5);
  check('card sheet lists all 18 secondaries', (await page.locator('#mission-cards tr.card-row').count()) === 18);
  await page.tap('#mission-cards button[data-action="mission-card"][data-id="behind-enemy-lines"]');
  check('tapping a card shows its rules text', /deployment zone/.test(await page.textContent('#mission-cards tr.card-detail')));
  check('keep-ready list and hit list are filled', (await page.locator('#mission-keep li').count()) >= 3 && (await page.locator('[id^="mission-hit-"] li').count()) >= 1);
  await page.screenshot({ path: join(SHOTS, 'calc_28_mission_cards.png') });
  {
    // Fixed or Tactical? (chosen in secret before deployment): Tactical and every pair of Fixed cards that has
    // targets in this enemy army, best first, with what each does to the secondary score and the win chance
    await page.waitForSelector('#fc-modes tbody tr', { timeout: 120000 });
    const readModes = () => page.evaluate(() => [...document.querySelectorAll('#fc-modes tbody tr, #fc-modes-all tbody tr')].map(r => ({ key: r.dataset.mode, sec: parseFloat(r.children[1].textContent), chosen: /Chosen/.test(r.textContent) })));
    const modes = await readModes();
    check('Fixed or Tactical: Tactical and each pair of live Fixed cards, best first, my choice marked', modes.some(x => x.key === 'mode:tactical' && x.chosen) && modes.length >= 2
      && modes.every((x, i) => i === 0 || x.sec <= modes[i - 1].sec) && modes.every(x => x.sec >= 0 && x.sec <= 45) && /Tactical|Fixed/.test(await page.textContent('#mode-verdict')), JSON.stringify(modes));
    check('Fixed or Tactical: only the best two are on the page, the other pairs are behind a fold', (await page.locator('#fc-modes tbody tr').count()) === Math.min(2, modes.length)
      && (modes.length <= 2 || !(await page.locator('#fc-modes-all').isVisible())));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(SHOTS, 'calc_48_fixed_or_tactical.png') });
    // "Use" on a Fixed pair takes those two cards (the table stays: it does not depend on what is chosen now)
    const pair = modes.find(x => x.key !== 'mode:tactical');
    const useBtn = page.locator(`tr[data-mode="${pair.key}"] button[data-action="mission-mode-use"]`);
    if (!(await useBtn.isVisible())) await page.locator('details[data-details="mission-modes"] summary').tap();
    await useBtn.tap();
    await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 120000 });
    const took = await page.evaluate(() => ({ modes: window.__calc.state.mission.modes.A, sec: window.__calc.mission().result.A.secMean }));
    check('Fixed or Tactical: "Use" takes that pair as my Fixed cards and the forecast follows the table', took.modes.mode === 'fixed' && `mode:${took.modes.fixed.join('+')}` === pair.key
      && Math.abs(took.sec - pair.sec) < 2.5 && (await readModes()).find(x => x.key === pair.key)?.chosen === true, JSON.stringify({ took, pair }));
    const tacBtn = page.locator('tr[data-mode="mode:tactical"] button[data-action="mission-mode-use"]');
    if (!(await tacBtn.isVisible())) await page.locator('details[data-details="mission-modes"] summary').tap();
    await tacBtn.tap();
    await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 120000 });
    check('Fixed or Tactical: back to Tactical', await page.evaluate(() => window.__calc.state.mission.modes.A.mode === 'tactical'));
    if (await page.evaluate(() => document.querySelector('details[data-details="mission-modes"]')?.open)) await page.locator('details[data-details="mission-modes"] summary').tap();
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  {
    // position cards: the default is the real-game rate of the equivalent card, or "no data" — never a silent guess
    const cg = await page.textContent('#mission-cards tr.card-row[data-card="centre-ground"]');
    const bc = await page.textContent('#mission-cards tr.card-row[data-card="beacon"]');
    check('position cards show where their default comes from (real-game rate / no data)', /Real-game rate/.test(cg) && /No data/.test(bc), `${cg} | ${bc}`);
    await page.tap('#mission-cards button[data-action="mission-card"][data-id="centre-ground"]');
    const det = await page.textContent('#mission-cards tr.card-detail');
    check('card details quote the real-game numbers and their source', /Area Denial card was scored 62% \/ 64% \/ 60% \/ 60% \/ 65%/.test(det) && /18,790 recorded 10th edition games/.test(det), det.slice(0, 300));
    await page.waitForFunction(() => !window.__calc.mission().busy, null, { timeout: 60000 });
    await intoView(page.locator('#mission-cards tr.card-detail'));
    await page.screenshot({ path: join(SHOTS, 'calc_38_card_real_rate.png') });
  }
  // your own estimate of a card's VP if drawn (max shown), and the Assumptions buttons work
  // the VP-if-drawn number itself is the control: pick 3 for Assassination, then back to the app's
  const estPick = '#mission-cards tr.card-row[data-card="assassination"] select[data-input="mission-est-pick"]';
  check('the VP-if-drawn number is a picker from 0 to the max (5)', (await page.locator(`${estPick} option`).count()) === 12 && await page.isVisible(estPick));
  await page.selectOption(estPick, '3');
  await page.waitForFunction(() => { const m = window.__calc.mission(); return !m.busy && m.result && Math.abs((m.result[m.me].cards.assassination?.perDraw ?? 0) - 3) < 0.35; }, null, { timeout: 60000 });
  check('picking 3 in the VP-if-drawn cell sets your estimate and the forecast uses it', (await page.inputValue(estPick)) === '3'
    && /Your estimate/.test(await page.textContent('#mission-cards tr.card-row[data-card="assassination"]')));
  await intoView(page.locator(estPick));
  await page.screenshot({ path: join(SHOTS, 'calc_34_card_estimate_pick.png') });
  // (the app re-draws itself when the screen crosses the two-pane width)
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  await intoView(page.locator(estPick));
  check('wide screen: the Cards view is two panes (sheet left; Fixed or Tactical, keep-ready and hit list right)', await page.evaluate(() => {
    const a = document.querySelector('.mlay.cards .a-sheet').getBoundingClientRect(), b = document.querySelector('.mlay.cards .a-mode').getBoundingClientRect(), c = document.querySelector('.mlay.cards .a-side').getBoundingClientRect();
    return b.left > a.right - 2 && Math.abs(a.top - b.top) < 40 && a.width > 400 && b.width > 400 && c.top >= b.bottom - 2 && Math.abs(c.left - b.left) < 2;
  }));
  check('phone order is kept in the markup: Fixed or Tactical first, then the sheet', await page.evaluate(() => getComputedStyle(document.querySelector('.a-mode')).order === '1' && getComputedStyle(document.querySelector('.a-sheet')).order === '2'));
  await page.screenshot({ path: join(SHOTS, 'calc_35_card_estimate_pick_laptop.png') });
  await page.setViewportSize({ width: 412, height: 839 });
  await page.waitForTimeout(400);
  await page.selectOption(estPick, '');
  check('picking "app" goes back to the app\'s estimate', await page.evaluate(() => window.__calc.state.mission.est[window.__calc.state.mission.me].assassination === undefined));
  await page.tap('#mission-cards button[data-action="mission-card"][data-id="assassination"]');
  check('card sheet shows each card\'s max (5)', (await page.textContent('#mission-cards tr.card-row[data-card="assassination"]')).includes('5'));
  for (let i = 0; i < 12; i++) await page.tap('#mission-cards button[data-action="mission-est"][data-id="assassination"][data-delta="-0.5"]');
  for (let i = 0; i < 6; i++) await page.tap('#mission-cards button[data-action="mission-est"][data-id="assassination"][data-delta="0.5"]');
  await page.waitForFunction(() => { const m = window.__calc.mission(); return !m.busy && m.result && Math.abs((m.result[m.me].cards.assassination?.perDraw ?? 0) - 3) < 0.35; }, null, { timeout: 60000 });
  check('setting Assassination to 3 / 5 makes the forecast use 3 VP if drawn', /3\.0/.test(await page.textContent(`#est-${(await page.evaluate(() => window.__calc.mission().me))}-assassination`))
    && /Your estimate/.test(await page.textContent('#mission-cards tr.card-row[data-card="assassination"]')));
  await page.screenshot({ path: join(SHOTS, 'calc_33_card_estimate.png') });
  await page.tap('#mission-cards button[data-action="mission-est-auto"][data-id="assassination"]');
  check('"Use the app\'s" clears your estimate', await page.evaluate(() => window.__calc.state.mission.est[window.__calc.state.mission.me].assassination === undefined));
  await page.tap('button[data-action="view"][data-value="forecast"]');
  await page.locator('details.more summary', { hasText: 'Assumptions' }).tap();
  await page.tap('button[data-action="mission-mode"][data-value="fixed"]');
  await page.tap('button[data-action="mission-kills"][data-value="2"]');
  const asm = await page.evaluate(() => ({ mode: window.__calc.state.mission.modes.A.mode, kills: window.__calc.state.mission.killRate.A }));
  check('Assumptions buttons change the setting (Fixed, trading)', asm.mode === 'fixed' && asm.kills === 2, JSON.stringify(asm));
  await page.tap('button[data-action="mission-mode"][data-value="tactical"]');
  {
    // a manual rate replaces the calculator's; "Auto" brings it back
    const manual = await page.evaluate(() => window.__calc.mission().params.players.A.killRate);
    await page.tap('.modrow[data-side="A"] button[data-action="mission-kills"][data-value="auto"], button[data-action="mission-kills"][data-value="auto"]');
    const auto = await page.evaluate(() => ({ kr: window.__calc.mission().params.players.A.killRate, auto: window.__calc.state.mission.killAuto.A, label: document.querySelector('button[data-action="mission-kills"][data-value="auto"]').textContent }));
    check('units destroyed per turn: your own rate (2) replaces the calculator; Auto restores it and shows its number', manual === 2 && auto.kr === null && auto.auto === true && /Auto \d\.\d/.test(auto.label), JSON.stringify({ manual, auto }));
    // who is the stronger player
    await page.tap('button[data-action="mission-edge"][data-value="-0.43"]');
    const edged = await page.evaluate(() => window.__calc.mission().params.edge);
    await page.tap('button[data-action="mission-edge"][data-value="0"]');
    check('"Who is the stronger player?" sets the forecast edge (Opp ++ = -0.43 for me = A)', edged === -0.43 && (await page.evaluate(() => window.__calc.mission().params.edge)) === 0, String(edged));
  }

  // Play view (in-game tracker): A drew Assassination and Secure No Man's Land in round 2, scored one for 5; primary 9
  await toScore(page);
  await page.waitForSelector('#play-bar');
  await page.tap('button[data-action="mission-round"][data-value="2"]');
  await page.selectOption('select[data-input="mission-draw"][data-side="A"]', 'assassination');
  await page.selectOption('select[data-input="mission-draw"][data-side="A"]', 'secure-no-mans-land');
  await page.selectOption('select[data-input="mission-draw"][data-side="A"]', 'no-prisoners');
  check('drawn cards show in hand with what each can pay (No Prisoners: +2 / +4 / +5)', (await page.locator('#hand-A .hand-row').count()) === 3
    && (await page.locator('#hand-A .hand-row[data-card="no-prisoners"] button[data-do="scored"]').allTextContents()).join() === '+2,+4,+5');
  await page.tap('#hand-A .hand-row[data-card="assassination"] button[data-do="scored"][data-vp="5"]');
  await page.tap('#hand-A .hand-row[data-card="no-prisoners"] button[data-do="discard"]');
  check('scoring a card adds its VP to the secondary score; a discard adds nothing', (await page.inputValue('input[data-input="mission-score"][data-side="A"][data-k="secondary"]')) === '5');
  // steppers: +5 +1 +1 +1 +1 = 9 primary; typing still works without a re-draw between boxes
  await page.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
  for (let i = 0; i < 5; i++) await page.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="1"]');
  await page.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="-1"]');
  check('score steppers (+5, +1, -1) and the running total', (await page.inputValue('input[data-input="mission-score"][data-side="A"][data-k="primary"]')) === '9' && (await page.textContent('#play-total-A')).trim() === '24');
  await page.fill('input[data-input="mission-score"][data-side="B"][data-k="primary"]', '4');
  await page.fill('input[data-input="mission-score"][data-side="B"][data-k="secondary"]', '3');
  await page.locator('#play-turn').tap();
  await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.game.A.primary === 9 && m.game.A.secondary === 5 && m.game.B.primary === 4 && m.game.B.secondary === 3 && m.result.A.prim[0] === 0; }, null, { timeout: 60000 });
  check('both score boxes keep what was typed (no re-render between them)', (await page.inputValue('input[data-input="mission-score"][data-side="B"][data-k="primary"]')) === '4' && (await page.inputValue('input[data-input="mission-score"][data-side="B"][data-k="secondary"]')) === '3');
  mi = await page.evaluate(() => window.__calc.mission());
  check('tracker: scored and discarded cards are out of the deck, the forecast restarts from round 2 with the score carried', mi.game.A.used.includes('assassination') && mi.game.A.used.includes('no-prisoners') && mi.game.A.hand.join() === 'secure-no-mans-land'
    && mi.result.A.cards['assassination'] === undefined && mi.result.A.mean >= 9 + 5 && /15 cards left/.test(await page.textContent('#odds-A')) && /from round 2/.test(await page.textContent('#fc-mini')), JSON.stringify({ g: mi.game.A, odds: await page.textContent('#odds-A') }));
  {
    // cards in hand: how often each still scores from here, what it is worth, and when to let it go
    const adv = await page.textContent('#hand-A [data-advice="secure-no-mans-land"]');
    check('a card in hand says how often it still scores and its VP from here', /\d+% to score by the end · \d\.\d VP/.test(adv), adv);
    check('the tracker counts the cards drawn this turn (the forecast draws the rest)', /Drawn this turn: 2 of 2/.test(await page.textContent('#drawn-A')), await page.textContent('#drawn-A').catch(() => 'none'));
    // B holds Assassination and Bring It Down; then every unit of A is destroyed
    await page.selectOption('select[data-input="mission-draw"][data-side="B"]', 'assassination');
    await page.selectOption('select[data-input="mission-draw"][data-side="B"]', 'bring-it-down');
    const winAll = await page.evaluate(() => window.__calc.mission().result.pWinA);
    await page.locator('details[data-details="mission-dead-A"] summary').tap();
    const nA = await page.locator('details[data-details="mission-dead-A"] button[data-action="mission-dead"]').count();
    for (let i = 0; i < nA; i++) await page.locator('details[data-details="mission-dead-A"] button[data-action="mission-dead"]').nth(i).tap();
    await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 60000 });
    {
      // units marked destroyed leave that army in the forecast: A has nothing left to hold objectives or to kill with
      const d = await page.evaluate(() => { const m = window.__calc.mission(); return { win: m.result.pWinA, own: m.params.players.A.start.destroyed.length, theirs: m.params.players.B.start.destroyed.length, left: m.result.A.unitsLeft, aPrim: m.result.A.prim, bPrim: m.result.B.prim }; });
      check('units marked destroyed reach the forecast: with all of A destroyed, A scores no more primary and its win chance falls', d.own === nA && d.theirs === 0 && d.win < winAll - 0.3
        && d.aPrim.slice(2).every(v => v < 0.5) && d.left.filter(v => v != null).every(v => v === 0), JSON.stringify({ winAll, ...d }));
      console.log('  all of A destroyed in round 2:', JSON.stringify({ winBefore: +winAll.toFixed(2), winAfter: +d.win.toFixed(2), aPrim: d.aPrim.map(v => +v.toFixed(1)), bPrim: d.bPrim.map(v => +v.toFixed(1)) }));
    }
    const advA = await page.textContent('#hand-B [data-advice="assassination"]'), advB = await page.textContent('#hand-B [data-advice="bring-it-down"]');
    check('Assassination in hand with every enemy CHARACTER destroyed: it scores 5 VP (not "discard")', /Every enemy CHARACTER is destroyed: it scores 5 VP/.test(advA), advA);
    check('Bring It Down in hand with no W10+ model left: discard it (draw a new card when drawn, 1CP later)', /No targets left: when you draw it you can discard it and draw a new card\. Later, discard it at the end of your turn for 1CP/.test(advB), advB);
    await intoView(page.locator('#hand-B'));
    await page.screenshot({ path: join(SHOTS, 'calc_49_cards_in_hand.png') });
    // put it back: A's units alive, B's two cards out of the hand and back in the deck
    for (let i = 0; i < nA; i++) await page.locator('details[data-details="mission-dead-A"] button[data-action="mission-dead"]').nth(i).tap();
    await page.locator('details[data-details="mission-dead-A"] summary').tap();
    await page.evaluate(() => { const g = window.__calc.state.mission.game; g.B.hand = []; g.B.used = []; });
    await page.tap('button[data-action="mission-round"][data-value="2"]');
    await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 60000 });
    check('tracker restored for the next checks', await page.evaluate(() => { const g = window.__calc.state.mission.game; return g.A.destroyed.length === 0 && g.B.hand.length === 0 && g.A.hand.join() === 'secure-no-mans-land'; }));
  }
  {
    // "Turn done": first to the other player, then (after the second turn) to the next battle round
    await page.tap('.a-bar button[data-action="mission-first"][data-value="A"]');
    await page.tap('button[data-action="mission-next"][data-value="A"]');
    await page.tap('#play-turn-done');
    const t1 = await page.evaluate(() => ({ r: window.__calc.state.mission.game.round, n: window.__calc.state.mission.game.next }));
    await page.tap('#play-turn-done');
    const t2 = await page.evaluate(() => ({ r: window.__calc.state.mission.game.round, n: window.__calc.state.mission.game.next }));
    check('"Turn done" moves A -> B in the round, then to round 3 with A to play', t1.r === 2 && t1.n === 'B' && t2.r === 3 && t2.n === 'A', JSON.stringify({ t1, t2 }));
    await page.tap('button[data-action="mission-round"][data-value="2"]');
    await page.tap('button[data-action="view"][data-value="setup"]');
    await page.tap('button[data-action="mission-first"][data-value="roll"]');
    await toScore(page);
  }
  await intoView(page.locator('[data-player="A"]'));
  await page.screenshot({ path: join(SHOTS, 'calc_29_mission_tracker.png') });

  // --- board plans drive the forecast: copy a plan, put the Grey Hunters in B's deployment zone
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await page.tap('button[data-action="board-plan-copy"]');
  check('Copy plan adds an "Aggressive" plan', (await page.locator('#board-variants .chip', { hasText: 'Aggressive' }).count()) === 1);
  // find a spot where the whole unit (every base) fits inside B's zone, and put it there in every step
  const into = await page.evaluate(async (gh) => {
    const { boardContext, boardPlans } = await window.__calc.mod('boardview');
    const { baseWhollyWithin } = await window.__calc.mod('planeval');
    const bc = boardContext();
    const z = bc.deployment.zones.find(q => q.player === bc.zoneB).poly;
    const p = window.__calc.board().plan;
    for (const st of p.steps) if (st.tokens[gh]) Object.assign(st.tokens[gh], { rot: 0, per: 5 });
    const u = boardPlans()[1].steps.flatMap(st => st.A).find(x => x.key === gh);
    const r = (fp) => fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0);
    for (let y = 1; y < 60; y += 0.5) for (let x = 1; x < 44; x += 0.5) {
      if (u.models.every(m => baseWhollyWithin(x + m.dx, y + m.dy, r(m.fp), z))) {
        for (const st of p.steps) if (st.tokens[gh]) Object.assign(st.tokens[gh], { x, y });
        return { x, y };
      }
    }
    return null;
  }, bGh.tk);
  // the board shows who controls each objective in this step (OC of units in range)
  const centreObj = await page.evaluate(async (gh) => {
    const { boardContext } = await window.__calc.mod('boardview');
    const o = boardContext().layout.objectives.find(x => x.role === 'central');
    const p = window.__calc.board().plan;
    const keep = { ...p.steps[p.cur].tokens[gh] };
    Object.assign(p.steps[p.cur].tokens[gh], { x: o.x, y: o.y });
    return { id: o.id, keep };
  }, bGh.tk);
  await page.tap(`button[data-action="board-step"][data-i="${await page.evaluate(() => window.__calc.board().plan.cur)}"]`);
  const ctl = await page.evaluate((id) => { const g = document.querySelector(`#obj-control [data-obj="${id}"]`); return g && { control: g.dataset.control, oca: +g.dataset.oca, ocb: +g.dataset.ocb }; }, centreObj.id);
  check('board: the centre objective shows A in control with the Grey Hunters\' OC', ctl?.control === 'A' && ctl.oca >= 10, JSON.stringify(ctl));
  await intoView(page.locator('#board-host'));
  await page.screenshot({ path: join(SHOTS, 'calc_34_board_objective_control.png') });
  await page.evaluate(([gh, keep]) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[gh], keep); }, [bGh.tk, centreObj.keep]);
  await page.tap('button[data-action="view"][data-value="setup"]');
  await page.tap('button[data-action="view"][data-value="forecast"]');
  // (by name: a live table made by opening Play is a variant too, and is not offered here)
  await page.locator('button[data-action="mission-source"]', { hasText: 'Aggressive' }).waitFor();
  check('Forecast offers the plans, not the live table', (await page.locator('button[data-action="mission-source"]', { hasText: 'Live table' }).count()) === 0);
  await page.locator('button[data-action="mission-source"]', { hasText: 'Aggressive' }).tap();
  await page.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.pairsReady && m.board && (m.compare?.length ?? 0) >= 3; }, null, { timeout: 120000 });
  mi = await page.evaluate(() => window.__calc.mission());
  const ghFacts = mi.board.rounds[1].A?.find(u => /Grey Hunters/.test(u.name))?.f;
  check('board plan: the Grey Hunters are measured wholly inside B\'s deployment zone', ghFacts?.inEnemyDZ === true, JSON.stringify({ ghFacts, into }));
  await page.tap('button[data-action="view"][data-value="setup"]');
  await page.tap('button[data-action="mission-tab"][data-value="cards"]');
  check('position cards say "Board plan" instead of a rating', /Board plan/.test(await page.textContent('#mission-cards tr.card-row[data-card="behind-enemy-lines"]')));
  await page.tap('button[data-action="view"][data-value="forecast"]');
  check('plans compared side by side (grid, Main, Aggressive)', (await page.locator('#fc-compare tbody tr').count()) === 3);
  check('a board plan with units missing says so in the comparison', /of 8 units placed/.test(await page.textContent('#fc-compare')), await page.textContent('#fc-compare'));
  const bel = mi.result[mi.me].cards['behind-enemy-lines'];
  const ghName = mi.board.rounds[1].A.find(u => /Grey Hunters/.test(u.name)).name;
  // what the Orks can do to the Grey Hunters from where they stand, per round (wounds they remove of the unit's total)
  const ghThreat = [1, 2, 3, 4, 5].map(r => (mi.board.threats[r]?.B?.cur ?? []).map(a => a.opts.find(o => o.t === ghName)).filter(Boolean).reduce((t, o) => t + o.mu, 0));
  console.log('  Grey Hunters in their zone: wounds the Orks can remove each round', JSON.stringify(ghThreat.map(v => +v.toFixed(1))), 'BEL', JSON.stringify(bel));
  check('board plan: the forecast knows what each unit threatens from its planned position (step 0 = deployment)', !!mi.board.rounds[0] && !!mi.board.threats[1]?.A && !!mi.board.threats[1]?.B && ghThreat.some(v => v > 0), JSON.stringify(ghThreat));
  check('Behind Enemy Lines scores from the plan (while the unit survives there)', bel && bel.perDraw > 0, JSON.stringify(bel));
  await intoView(page.locator('#mission-board-note'));
  await page.screenshot({ path: join(SHOTS, 'calc_31_mission_board_plan.png') });
  await intoView(page.locator('#fc-compare'));
  await page.screenshot({ path: join(SHOTS, 'calc_32_mission_plans_compared.png') });
  await page.tap('button[data-action="mission-source"][data-value="grid"]');
  await toScore(page);
  await page.tap('button[data-action="mission-reset"]');
  await page.tap('button[data-action="view"][data-value="setup"]');
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');

  // --- threat view: what in the Ork army hurts the Grey Hunters most
  await page.tap('button[data-action="view"][data-value="intel"]');
  await page.tap('button[data-action="intel-side"][data-value="A"]');
  await page.fill('input[data-input="intel-search"]', 'grey hunters');
  await page.locator('#intel-list .intel-unit summary').first().tap();
  await page.locator('#intel-list button[data-action="open-threats"]').first().tap();
  await page.waitForFunction(() => window.__calc.state.threats?.done, null, { timeout: 60000 });
  const thr = await page.evaluate(() => { const t = window.__calc.state.threats; return { n: Object.keys(t.cells).length, total: t.total, units: t.units.length }; });
  check('threat view ran every enemy unit in both phases', thr.n === thr.total && thr.total >= thr.units, JSON.stringify(thr));
  const firstVals = await page.$$eval('.sheet table.threats tbody tr', trs => trs.map(tr => Math.max(...[...tr.querySelectorAll('.cell')].map(b => parseInt(b.textContent, 10) || 0))));
  check('threats sorted, biggest first', firstVals.every((v, i) => i === 0 || v <= firstVals[i - 1]), firstVals.join(','));
  await page.screenshot({ path: join(SHOTS, 'calc_17_threats.png') });
  await page.locator('.sheet table.threats .cell').first().tap();
  await page.waitForSelector('select[data-input="target"]');
  const scT = await page.evaluate(() => ({ side: window.__calc.state.side, t: window.__calc.scenario()?.defender?.name }));
  check('tapping a threat opens that matchup (Orks attacking the Grey Hunters)', scT.side === 'B' && scT.t === 'Grey Hunters', JSON.stringify(scT));

  // --- list library: save both lists, load one into the other slot
  await page.tap('button[data-action="view"][data-value="armies"]');
  await page.tap('button[data-action="open-library"][data-side="A"]');
  await page.fill('input[data-input="lib-name"]', 'R1 – Wolves');
  await page.tap('button[data-action="lib-save"][data-side="A"]');
  check('saved list shows in the library sheet', (await page.locator('.sheet .pick', { hasText: 'R1 – Wolves' }).count()) === 1);
  await page.tap('.sheet button[data-action="close-sheet"]');
  await page.tap('button[data-action="open-library"][data-side="B"]');
  await page.fill('input[data-input="lib-name"]', 'R2 – Orks');
  await page.tap('button[data-action="lib-save"][data-side="B"]');
  check('library holds both lists', await page.evaluate(() => window.__calc.state.library.map(l => l.name).join('|')) === 'R2 – Orks|R1 – Wolves');
  await page.screenshot({ path: join(SHOTS, 'calc_18_library.png') });
  await page.locator('.sheet .pick', { hasText: 'R1 – Wolves' }).locator('button[data-action="lib-load"][data-side="B"]').tap();
  check('loading from the library replaces army B', await page.evaluate(() => window.__calc.state.armies.B.faction) === 'Space Wolves');
  await page.reload();
  await page.waitForSelector('textarea[data-side="A"]');
  check('library survives a reload', await page.evaluate(() => window.__calc.state.library.length) === 2);

  // --- backup and other devices: save a file, send everything to a tablet with a code, undo, restore from the file
  {
    await page.tap('#tab-game');
    await page.locator('#backup-card > summary').tap();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.tap('button[data-action="backup-save"]')]);
    const backupPath = join(dbDir, dl.suggestedFilename());
    await dl.saveAs(backupPath);
    const saved = JSON.parse(readFileSync(backupPath, 'utf8'));
    const BK = await import(new URL('../src/backup.mjs', import.meta.url).href);
    const info = BK.describeBackup(saved);
    check('backup file holds the lists, the library and the board plans', /^combat-calc-backup-\d{4}-\d{2}-\d{2}\.json$/.test(dl.suggestedFilename()) && info.ok && info.counts.lists === 2 && info.counts.library === 2 && info.counts.plans >= 1, JSON.stringify(info));
    check('the card says the backup was saved and what it holds', /Backup saved as combat-calc-backup/.test(await page.textContent('#backup-msg')) && /Last backup:/.test(await page.textContent('#backup-card')));
    await page.tap('button[data-action="backup-send"]');
    await page.waitForSelector('#backup-code-out b');
    const code = (await page.textContent('#backup-code-out b')).trim();
    check('"Send to another device" gives a 6-character code', BK.CODE_RE.test(code), code);
    await intoView(page.locator('#backup-code-out'));
    await page.screenshot({ path: join(SHOTS, 'calc_43_backup_send.png') });
    // the tablet: nothing on it; type the code, confirm, and the lists and plans are there
    const tctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const t2 = await tctx.newPage();
    const asked = [];
    t2.on('dialog', (d) => { asked.push(d.message()); d.accept(); });
    await t2.goto(`${BASE}/calc/`);
    await t2.tap('#tab-game');
    await t2.waitForSelector('#backup-card');
    await t2.locator('#backup-card > summary').tap();
    await t2.fill('#backup-code', code.toLowerCase());
    await Promise.all([t2.waitForNavigation(), t2.tap('button[data-action="backup-receive"]')]);
    await t2.waitForFunction(() => window.__calc?.state.armies.A && window.__calc.state.armies.B);
    const got = await t2.evaluate(() => ({ a: window.__calc.state.armies.A.faction, b: window.__calc.state.armies.B.faction, lib: window.__calc.state.library.length, plans: Object.keys(window.__calc.state.board?.plans ?? JSON.parse(localStorage.getItem('w40k_calc_board_v1') ?? '{}').plans ?? {}).length }));
    check('tablet: the code brings over both lists, the library and the board plans (after a confirm that says what it holds)',
      !!got.a && !!got.b && got.lib === 2 && got.plans >= 1 && /Replace everything on this device/.test(asked[0] ?? '') && /2 loaded lists/.test(asked[0] ?? ''), JSON.stringify({ got, asked }));
    await t2.tap('#tab-game');
    await t2.locator('#backup-card > summary').tap();
    await t2.screenshot({ path: join(SHOTS, 'calc_44_backup_tablet.png') });
    // undo: back to the empty tablet
    await Promise.all([t2.waitForNavigation(), t2.tap('button[data-action="backup-undo"]')]);
    await t2.waitForSelector('#backup-card');   // (it stays on the Game step, where the backup card is)
    // what was there: a fresh tablet, i.e. the default attacker list (default-list.mjs) and no army B
    check('tablet: "Undo the last restore" puts back what was there (the default list, no army B)', await t2.evaluate(() => window.__calc.state.armies.A?.name === 'A' && !window.__calc.state.armies.B && !localStorage.getItem('w40k_calc_before_restore_v1')));
    // restore from the file
    await t2.tap('#tab-game');
    await t2.locator('#backup-card > summary').tap();
    await Promise.all([t2.waitForNavigation(), t2.setInputFiles('input[data-input="backup-file"]', backupPath)]);
    await t2.waitForFunction(() => window.__calc?.state.armies.A && window.__calc.state.armies.B);
    check('tablet: restore from the backup file works too', await t2.evaluate(() => window.__calc.state.library.length === 2));
    // a wrong code: a clear message, nothing changed
    await t2.tap('#tab-game');
    await t2.locator('#backup-card > summary').tap();
    await t2.fill('#backup-code', 'ZZZZZZ');
    await t2.tap('button[data-action="backup-receive"]');
    await t2.waitForFunction(() => /No backup with this code/.test(document.getElementById('backup-msg')?.textContent ?? ''));
    check('a wrong code says so and changes nothing', await t2.evaluate(() => window.__calc.state.library.length === 2));
    await tctx.close();
  }

  // --- event: opponents' lists, layout letter per round, one tap to start a round, the matchup brief, my deployment reused
  {
    await page.tap('button[data-action="view"][data-value="armies"]');
    // the list as it comes (1.113 remembers attachments per list: the Captain on Bike set on the Grey Hunters above
    // would come back, and the board plans made with it would count as this list's planned layouts)
    await page.evaluate(() => localStorage.removeItem('w40k_calc_attach_v1'));
    await page.fill('textarea[data-side="A"]', SW_LIST);
    await page.tap('button[data-action="parse"][data-side="A"]');
    await page.locator('#event-card > summary').tap();
    const before = await page.evaluate(() => window.__calc.state.library.length);
    await page.fill('#event-paste', `${ORK_LIST}\n\n${readFileSync(join(here, '..', 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8')}`);
    await page.tap('button[data-action="event-add"]');
    let evd = await page.evaluate(() => window.__calc.event());
    const cust = evd.roster.find(r => /Custodes/.test(r.name)), orks = evd.roster.find(r => /Calc Test Waaagh/.test(r.name));
    check('pasting two lists at once adds both opponents, with faction and Force Disposition read from the list', evd.roster.length === before + 2 && cust?.faction === 'Adeptus Custodes' && orks?.faction === 'Orks' && cust.disp === 'take-and-hold' && /2 lists added/.test(await page.textContent('#event-msg')), JSON.stringify(evd.roster.map(r => [r.name, r.faction, r.disp])));
    check('each opponent shows the primaries and the three deployments of that pairing', /You: Battlefield Dominance · they: Battlefield Dominance/.test(await page.textContent(`#event-roster [data-opp="${cust.id}"]`)) && /A Tipping Point · B Search and Destroy · C Dawn of War/.test(await page.textContent(`#event-roster [data-opp="${cust.id}"]`)));
    // round 2 is on layout B against the Custodes
    await page.tap('#event-rounds [data-round="2"] button[data-action="event-layout"][data-value="2"]');
    await page.selectOption('#event-rounds [data-round="2"] select[data-input="event-opp"]', String(cust.id));
    check('the round row says what the round will be', /You: Battlefield Dominance · they: Battlefield Dominance · Search and Destroy/.test(await page.textContent('#event-rounds [data-round="2"]')));
    await intoView(page.locator('#event-rounds'));
    await page.screenshot({ path: join(SHOTS, 'calc_45_event.png') });
    await page.tap('#event-rounds [data-round="2"] button[data-action="event-start"]');
    await page.waitForSelector('#brief');
    const started = await page.evaluate(() => ({ view: window.__calc.state.view, b: window.__calc.state.armies.B.faction, layout: window.__calc.board().layout, round: window.__calc.event().round }));
    check('"Start" loads the opponent as army B, sets the round\'s layout and opens the matchup brief', started.view === 'intel' && started.b === 'Adeptus Custodes' && /^take_and_hold_mirror_2$/.test(started.layout) && started.round === 2
      && /Round 2 · Layout B/.test(await page.textContent('#brief-round')) && /Search and Destroy · Layout B/.test(await page.textContent('#brief-deploy')), JSON.stringify(started));
    await page.waitForSelector('#brief-threats tbody tr', { timeout: 120000 });
    await page.waitForFunction(() => /you win/.test(document.getElementById('brief-forecast')?.textContent ?? ''), null, { timeout: 120000 });
    const brief = await page.evaluate(() => ({ threats: [...document.querySelectorAll('#brief-threats tbody tr')].map(r => r.textContent.replace(/\s+/g, ' ').trim()), answers: document.querySelectorAll('#brief-answers tbody tr').length, text: document.getElementById('brief-host').textContent }));
    check('brief: their biggest threats (with reach), my best answers, dead cards, the forecast headline',
      brief.threats.length >= 2 && /Caladius|Contemptor|Shield-Captain/.test(brief.threats[0]) && /M\d+"/.test(brief.threats[0]) && brief.answers >= 3 && /Dead for (you|them)|No dead cards/.test(brief.text) && /you win/.test(brief.text), JSON.stringify(brief.threats));
    await intoView(page.locator('#brief'));
    await page.screenshot({ path: join(SHOTS, 'calc_46_matchup_brief.png'), fullPage: true });
    // plan my deployment for this layout, then meet another opponent on the same layout: it is offered again
    await page.tap('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-svg');
    await page.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    const ghPos = (await tokens()).find(t => t.tk.startsWith('A:'));
    await page.tap('button[data-action="view"][data-value="armies"]');
    await page.tap('#event-rounds [data-round="3"] button[data-action="event-layout"][data-value="2"]');
    await page.selectOption('#event-rounds [data-round="3"] select[data-input="event-opp"]', String(orks.id));
    check('preparation table marks layout B against Take and Hold as planned', (await page.locator('#event-coverage button.cov.done').count()) === 1 && /deployment planned/.test(await page.getAttribute('#event-coverage button.cov.done', 'aria-label')));
    await page.tap('#event-rounds [data-round="3"] button[data-action="event-start"]');
    await page.waitForSelector('#brief');
    await page.tap('button[data-action="view"][data-value="board"]');
    await page.waitForSelector('#board-reuse');
    check('new opponent, same layout: the board offers my deployment from the other game', /against Adeptus Custodes/.test(await page.textContent('#board-reuse')) && (await tokens()).length === 0, await page.textContent('#board-reuse'));
    await page.screenshot({ path: join(SHOTS, 'calc_47_reuse_deployment.png') });
    await page.tap('button[data-action="board-reuse"]');
    const reused = (await tokens()).find(t => t.tk === ghPos.tk);
    check('"Use my deployment" puts my units where I planned them', !!reused && Math.abs(reused.x - ghPos.x) < 0.01 && Math.abs(reused.y - ghPos.y) < 0.01 && (await page.locator('#board-reuse').count()) === 0, JSON.stringify({ ghPos, reused }));
  }

  }

  // --- table tools on the Play view: command points, the score of each turn, undo, the clock, table mode, screen on
  if (sec(189)) {
    const tctx = await browser.newContext({ ...devices['Pixel 7'] });
    // the Screen Wake Lock API is refused in a headless browser: a stand-in that counts the calls
    await tctx.addInitScript(() => {
      window.__wake = { requests: 0, releases: 0 };
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async (type) => { window.__wake.requests++; return { type, release: async () => { window.__wake.releases++; }, addEventListener() {} }; } } });
    });
    const tp2 = await tctx.newPage();
    const terrs = [];
    tp2.on('console', m => { if (m.type() === 'error') terrs.push(m.text()); });
    tp2.on('pageerror', e => terrs.push(String(e)));
    await tp2.goto(`${BASE}/calc/`);
    await tp2.fill('textarea[data-side="A"]', SW_LIST);
    await tp2.tap('button[data-action="parse"][data-side="A"]');
    await tp2.fill('textarea[data-side="B"]', ORK_LIST);
    await tp2.tap('button[data-action="parse"][data-side="B"]');
    await tp2.tap('button[data-action="view"][data-value="setup"]');
    const idle = () => tp2.waitForFunction(() => { const m = window.__calc.mission(); return m.table || (m.result && !m.busy); }, null, { timeout: 120000 });
    await idle();
    await toScore(tp2);
    await tp2.waitForSelector('#play-bar');
    const gs = () => tp2.evaluate(() => { const s = window.__calc.state.mission, g = s.game; return { round: g.round, next: g.next, first: s.first, cp: [g.A.cp, g.B.cp], over: !!g.over, undo: s.undo.length, A: [g.A.primary, g.A.secondary], B: [g.B.primary, g.B.secondary], handA: g.A.hand.length }; });
    let st = await gs();
    check('a new game starts with 1CP each (the first Command phase) and nothing to undo', st.cp.join() === '1,1' && st.undo === 0 && await tp2.isDisabled('#play-undo') && (await tp2.textContent('#cp-A')).trim() === '1', JSON.stringify(st));
    check('the phone Play view stays short with the tools folded (under 2.8 screens; the Score | Table switch is a row of its own)', await tp2.evaluate(() => document.documentElement.scrollHeight < 2.8 * innerHeight), String(await tp2.evaluate(() => document.documentElement.scrollHeight / innerHeight)));
    await tp2.screenshot({ path: join(SHOTS, 'calc_51_play_tools.png'), fullPage: true });

    // A's first turn: two cards, one scored, one discarded for a CP
    await tp2.selectOption('select[data-input="mission-draw"][data-side="A"]', 'assassination');
    await tp2.selectOption('select[data-input="mission-draw"][data-side="A"]', 'behind-enemy-lines');
    await tp2.tap('#hand-A .hand-row[data-card="behind-enemy-lines"] button[data-action="mission-hand-info"]');
    check('the name of a card in hand opens its rules text', /wholly within the enemy deployment zone/.test(await tp2.textContent('#hand-A [data-text="behind-enemy-lines"]')));
    await tp2.tap('#hand-A .hand-row[data-card="assassination"] button[data-do="scored"][data-vp="5"]');
    check('"scored this turn" follows the tracker', /Round 1, A's turn — scored this turn: A \+5 secondary · B nothing yet/.test((await tp2.textContent('#play-turn')).replace(/\s+/g, ' ')), await tp2.textContent('#play-turn'));
    await tp2.tap('#hand-A .hand-row[data-card="behind-enemy-lines"] button[data-do="discard"]');
    check('a discard in your own turn offers the CP for it', (await tp2.textContent('#cp-discard-A')).trim() === '+1CP for the discard');
    await tp2.tap('#cp-discard-A');
    st = await gs();
    check('the discard CP is added once', st.cp.join() === '2,1' && (await tp2.locator('#cp-discard-A').count()) === 0, JSON.stringify(st));
    // Turn done: the first player is known from it; B's Command phase gives 1CP each
    await tp2.tap('#play-turn-done');
    st = await gs();
    check('"Turn done" passes to B, works out who went first, and adds 1CP each for the Command phase', st.round === 1 && st.next === 'B' && st.first === 'A' && st.cp.join() === '3,2' && (await tp2.locator('#play-bar button[data-action="mission-first"]').count()) === 0, JSON.stringify(st));
    await tp2.tap('button[data-action="mission-score-step"][data-side="B"][data-k="primary"][data-delta="5"]');
    await tp2.tap('#play-turn-done');
    st = await gs();
    check('after the second turn: battle round 2, A to play', st.round === 2 && st.next === 'A' && st.cp.join() === '4,3', JSON.stringify(st));
    // Undo steps back through the changes, a turn included
    await tp2.tap('#play-undo');
    st = await gs();
    check('Undo takes back "Turn done" (round, turn and CP), keeping what was scored before it', st.round === 1 && st.next === 'B' && st.cp.join() === '3,2' && st.B[0] === 5, JSON.stringify(st));
    await tp2.tap('#play-undo');
    check('Undo again takes back the score', (await gs()).B[0] === 0);
    await tp2.tap('button[data-action="mission-score-step"][data-side="B"][data-k="primary"][data-delta="5"]');
    await tp2.tap('#play-turn-done');
    // a typed score is one undo step, and the turn line follows it without a re-draw
    await tp2.fill('input[data-input="mission-score"][data-side="A"][data-k="primary"]', '12');
    check('typing a score updates "scored this turn" in place', /A \+12 primary/.test(await tp2.textContent('#play-turn')) && (await tp2.inputValue('input[data-input="mission-score"][data-side="A"][data-k="primary"]')) === '12');
    // one extra CP per battle round: a second discard in round 2 gives none
    for (const id of ['cleanse', 'outflank']) await tp2.selectOption('select[data-input="mission-draw"][data-side="A"]', id);
    await tp2.tap('#hand-A .hand-row[data-card="cleanse"] button[data-do="discard"]');
    await tp2.tap('#cp-discard-A');
    await tp2.tap('#hand-A .hand-row[data-card="outflank"] button[data-do="discard"]');
    st = await gs();
    check('a second discard in the same battle round gives no CP (Event Companion: 1CP a round besides the Command phase)', st.cp.join() === '5,3' && /No CP for this discard: the one extra CP of round 2 is taken/.test(await tp2.textContent('#cp-discard-A')), JSON.stringify(st));
    // the once-per-battle card swap, and CP spent by hand
    await tp2.tap('#swap-A');
    await tp2.tap('button[data-action="mission-cp"][data-side="A"][data-delta="-1"]');
    st = await gs();
    check('card swap: 1CP, once per battle; − spends a CP', st.cp.join() === '3,3' && await tp2.isDisabled('#swap-A') && /Card swap used \(round 2\)/.test(await tp2.textContent('#swap-A')), JSON.stringify(st));
    // score sheet: per battle round, sums to the totals
    await tp2.locator('details[data-details="mission-sheet"] summary').tap();
    // (1.194.0: on the live table a Plan column follows; the tracker's own columns are the first five)
    const rows = await tp2.$$eval('#play-sheet tbody tr', trs => trs.map(r => [...r.children].slice(0, 5).map(c => c.textContent.trim())));
    check('score sheet: round 1 = A 5 secondary, B 5 primary; round 2 = A 12 primary; totals', rows[0].join() === '1,–,5,5,–' && rows[1].join() === '2,12,–,–,–' && rows[5].join() === 'Total,12,5,5,–' && /A 27 – B 15/.test(await tp2.textContent('#play-sheet summary')), JSON.stringify(rows));
    check('the score sheet is drawn in its own card (not over the page)', await tp2.evaluate(() => { const t = document.querySelector('#play-sheet table').getBoundingClientRect(), c = document.querySelector('#play-sheet').getBoundingClientRect(); return t.top >= c.top && t.bottom <= c.bottom + 1 && getComputedStyle(document.querySelector('#play-sheet table')).position === 'static'; }));
    await intoView(tp2.locator('#play-sheet'));
    await tp2.screenshot({ path: join(SHOTS, 'calc_54_score_sheet.png') });
    await tp2.locator('details[data-details="mission-checklist"] summary').tap();
    check('turn checklist: the steps in rules order and both primary missions', /Draw 2 secondary cards \(2 of 2 entered\)/.test(await tp2.textContent('#play-checklist')) && /Both players gain 1CP/.test(await tp2.textContent('#play-checklist'))
      && /A · Battlefield Dominance:/.test(await tp2.textContent('details[data-details="mission-checklist"]')), await tp2.textContent('#play-checklist'));
    await tp2.locator('details[data-details="mission-checklist"] summary').tap();

    // round timer with the Grand Tournament milestones
    await tp2.tap('button[data-action="mission-clock-mode"][data-value="round"]');
    check('round timer: 3 hours, with the Grand Tournament milestones', (await tp2.textContent('#clock-round')).trim() === '3:00:00' && /2:35 deployed · 1:55 round 1 · 1:15 round 2 · 0:45 round 3 · 0:25 round 4/.test(await tp2.textContent('#clock-milestones')));
    await tp2.tap('#clock-go');
    await tp2.waitForFunction(() => document.querySelector('#clock-round').textContent.trim() !== '3:00:00', null, { timeout: 5000 });
    check('the clock runs and is on the pinned line; on pace in round 2', /^2:59:5\d$/.test((await tp2.textContent('#clock-round')).trim()) && /⏱ 2:59:5\d/.test(await tp2.textContent('#mini-clock')) && /On pace: finish battle round 2/.test(await tp2.textContent('#clock-pace')), await tp2.textContent('#clock-pace'));
    for (let i = 0; i < 22; i++) await tp2.tap('button[data-action="mission-clock"][data-do="minus"]');
    await tp2.waitForFunction(() => /behind/.test(document.querySelector('#clock-pace').textContent), null, { timeout: 5000 });
    check('with 1:10 left in battle round 2 the clock says how far behind the game is', /^1:09:\d\d$/.test((await tp2.textContent('#clock-round')).trim()) && /[56] min behind: battle round 2 should be done with 1:15 left/.test(await tp2.textContent('#clock-pace')), `${await tp2.textContent('#clock-round')} | ${await tp2.textContent('#clock-pace')}`);
    await intoView(tp2.locator('#play-clock'));
    await tp2.screenshot({ path: join(SHOTS, 'calc_52_clock_behind.png') });
    // it is kept as an end time: a reload does not stop or reset it
    await tp2.reload();
    await tp2.waitForSelector('#clock-round');
    check('the clock keeps running through a reload', /^1:0\d:\d\d$/.test((await tp2.textContent('#clock-round')).trim()) && (await tp2.evaluate(() => window.__calc.mission().clock.endsAt)) > Date.now(), await tp2.textContent('#clock-round'));
    st = await gs();
    check('the tracker (CP, round, undo steps) is kept through a reload', st.round === 2 && st.cp.join() === '3,3' && st.undo > 5, JSON.stringify(st));

    // chess clock: only the running player loses time; "Turn done" passes it
    await tp2.tap('button[data-action="mission-clock-mode"][data-value="chess"]');
    check('chess clock: 1:25 each (UKTC)', (await tp2.textContent('#clock-A')).trim() === '1:25:00' && (await tp2.textContent('#clock-B')).trim() === '1:25:00');
    await tp2.tap('button[data-action="mission-clock"][data-do="run"][data-side="A"]');
    await tp2.waitForFunction(() => document.querySelector('#clock-A').textContent.trim() !== '1:25:00', null, { timeout: 5000 });
    check('A\'s clock runs, B\'s waits', (await tp2.textContent('#clock-B')).trim() === '1:25:00' && /^1:24:5\d$/.test((await tp2.textContent('#clock-A')).trim()));
    await tp2.tap('#play-turn-done');
    await tp2.waitForFunction(() => document.querySelector('#clock-B').textContent.trim() !== '1:25:00', null, { timeout: 5000 });
    check('"Turn done" passes the clock to the next player', (await tp2.evaluate(() => window.__calc.mission().clock.running)) === 'B' && (await tp2.getAttribute('button[data-action="mission-clock"][data-do="run"][data-side="B"]', 'aria-pressed')) === 'true');
    await intoView(tp2.locator('#play-clock'));
    await tp2.screenshot({ path: join(SHOTS, 'calc_53_chess_clock.png') });
    await tp2.tap('button[data-action="mission-clock"][data-do="chess-pause"]');

    // the screen stays on in the Play view only
    const w1 = await tp2.evaluate(() => ({ ...window.__wake, on: window.__calc.mission().wake }));
    await tp2.tap('button[data-action="view"][data-value="armies"]');
    await tp2.waitForFunction(() => window.__wake.releases >= 1, null, { timeout: 5000 });
    await toScore(tp2);
    await tp2.waitForFunction(() => window.__calc.mission().wake === true, null, { timeout: 5000 });
    await tp2.tap('button[data-action="mission-awake"]');
    await tp2.waitForFunction(() => window.__calc.mission().wake === false, null, { timeout: 5000 });
    check('screen wake lock: held on the Play view, released on another tab, off with the "Screen stays on" switch', w1.requests >= 1 && w1.on === true && (await tp2.evaluate(() => window.__wake.releases)) >= 2, JSON.stringify(w1));
    await tp2.tap('button[data-action="mission-awake"]');

    // table mode: the tracker only
    await tp2.selectOption('select[data-input="mission-draw"][data-side="B"]', 'secure-no-mans-land');
    await idle();
    check('before table mode: the card in hand has advice and the forecast is shown', (await tp2.locator('#hand-B [data-advice]').count()) === 1 && (await tp2.locator('#fc-mini-win').count()) === 1);
    await tp2.tap('button[data-action="mission-table"]');
    const tm = await tp2.evaluate(() => ({ flag: !!document.querySelector('#table-flag'), score: document.querySelector('#score-mini')?.textContent.replace(/\s+/g, ' ').trim(), forecast: !!document.querySelector('#mission-forecast'), win: !!document.querySelector('#fc-mini-win'),
      advice: document.querySelectorAll('[data-advice]').length, attackOff: document.querySelector('button[data-action="view"][data-value="attack"]').dataset.locked === '1', boardOff: document.querySelector('button[data-action="view"][data-value="board"]').dataset.locked === '1', tabs: document.querySelectorAll('button[data-action="mission-tab"]').length, hand: document.querySelectorAll('#hand-B .hand-row').length }));
    check('table mode: score instead of the forecast, no card advice, Plan / Cards / Attack / Board closed, the tracker stays', tm.flag && /Score 27 – 15 VP/.test(tm.score) && !tm.forecast && !tm.win && tm.advice === 0 && tm.attackOff && tm.boardOff && tm.tabs === 0 && tm.hand === 1, JSON.stringify(tm));
    await tp2.evaluate(() => window.scrollTo(0, 0));
    await tp2.screenshot({ path: join(SHOTS, 'calc_55_table_mode.png'), fullPage: true });
    await tp2.tap('button[data-action="view"][data-value="intel"]');
    check('table mode on Intel: datasheets only (no brief, no calculator links)', /Table mode: datasheets, abilities and stratagems only/.test(await tp2.textContent('#intel-table-note')) && (await tp2.locator('#brief-host').count()) === 0 && (await tp2.locator('button[data-action="target-this"]').count()) === 0 && (await tp2.locator('.intel-unit').count()) > 3);
    await toScore(tp2);
    await tp2.tap('button[data-action="mission-score-step"][data-side="B"][data-k="secondary"][data-delta="5"]');
    check('table mode: no forecast is worked out', await tp2.evaluate(() => window.__calc.mission().busy === false) && /Score 27 – 20 VP/.test((await tp2.textContent('#score-mini')).replace(/\s+/g, ' ')));
    // a tap on a closed tab stays on the tracker and says why; "Leave table mode" is at the top of the page
    await tp2.tap('button[data-action="view"][data-value="attack"]');
    check('table mode: a tap on Attack stays on the tracker and says the calculator is closed', (await tp2.locator('#play-bar').count()) === 1 && /The calculator is closed in table mode/.test(await tp2.textContent('#table-locked')) && (await tp2.locator('select[data-input="target"]').count()) === 0);
    await tp2.tap('button[data-action="view"][data-value="board"]');
    check('table mode: the same for Board', /The board planner is closed in table mode/.test(await tp2.textContent('#table-locked')) && (await tp2.locator('#board-svg').count()) === 0);
    await tp2.screenshot({ path: join(SHOTS, 'calc_58_table_mode_locked.png') });
    await tp2.tap('#table-leave');
    await idle();
    check('"Leave table mode" at the top: the forecast and the tabs are back', (await tp2.locator('#fc-mini-win').count()) === 1 && (await tp2.locator('#steps .tab:not(.locked)').count()) === 6 && (await tp2.getAttribute('button[data-action="view"][data-value="attack"]', 'data-locked')) === null && (await tp2.locator('#table-leave').count()) === 0);

    // play to the end of the battle
    let guard = 0;
    while (!(await gs()).over && guard++ < 12) await tp2.tap('#play-turn-done');
    st = await gs();
    check('the battle ends after the second turn of round 5: final score, no more turns', st.over && st.round === 5 && await tp2.isDisabled('#play-turn-done') && /Battle over/.test(await tp2.textContent('#play-turn-done')) && /Final 27 – 20 VP/.test((await tp2.textContent('#score-mini')).replace(/\s+/g, ' ')) && /Battle over\. Final score: A 27 – B 20/.test(await tp2.textContent('#play-turn')), JSON.stringify(st));
    await idle();
    // (the last forecast may still be on its way when the battle ends: wait for the one made after it, up to 30 s)
    await tp2.waitForFunction(() => { const m = window.__calc.mission(); return !m.busy && m.result?.pWinA === 1; }, null, { timeout: 30000 }).catch(() => {});
    const fin = await tp2.evaluate(() => { const r = window.__calc.mission().result; return { a: r.A.mean, b: r.B.mean, w: r.pWinA }; });
    check('after the battle the forecast is the final score', fin.a === 27 && fin.b === 20 && fin.w === 1, JSON.stringify(fin));
    await tp2.tap('#play-reset');
    st = await gs();
    check('New game clears the tracker (1CP each, first turn open again) and can be undone', st.round === 1 && !st.over && st.cp.join() === '1,1' && st.first === null && st.A.join() === '0,0' && !(await tp2.isDisabled('#play-undo')), JSON.stringify(st));
    await tp2.tap('#play-undo');
    check('Undo brings the finished game back', (await gs()).over === true && (await gs()).A.join() === '12,5');
    check('table tools: no console errors', terrs.length === 0, terrs.slice(0, 3).join(' | '));

    // before any turn is done, the turn picker is the "First turn" question: B goes first
    await tp2.tap('#play-reset');
    check('at the start the turn picker asks for the first turn (no separate question)', /First turn/.test(await tp2.textContent('#play-bar')) && (await tp2.locator('#play-bar button[data-action="mission-first"]').count()) === 0);
    await tp2.tap('button[data-action="mission-next"][data-value="B"]');
    await tp2.tap('#play-turn-done');
    st = await gs();
    check('picking B for the first turn makes B the first player: after B\'s turn it is still round 1, A to play', st.first === 'B' && st.round === 1 && st.next === 'A' && st.cp.join() === '2,2', JSON.stringify(st));
    await tp2.tap('#play-turn-done');
    check('and after A\'s turn: battle round 2, B to play', (await gs()).round === 2 && (await gs()).next === 'B');

    // tablet: the turn bar across the top, both players side by side under it, the time on the line above it
    // (1.193.0: all of it in the tracker sheet over the map)
    await tp2.tap('#play-reset');
    await tp2.setViewportSize({ width: 1280, height: 800 });
    await tp2.waitForTimeout(400);
    await tp2.tap('button[data-action="mission-clock-mode"][data-value="round"]');
    await tp2.tap('#clock-go');
    await idle();
    await tp2.evaluate(() => window.scrollTo(0, 0));
    await tp2.waitForTimeout(200);
    const lay = await tp2.evaluate(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width) }; };
      return { bar: r('.mlay.play .a-bar'), me: r('.mlay.play .a-me'), opp: r('.mlay.play .a-opp'), clock: r('.mlay.play .a-clock'), cpA: r('#cp-A'), cpB: r('#cp-B'), mini: r('#mini-clock'), vh: innerHeight, vw: innerWidth, pages: +(document.documentElement.scrollHeight / innerHeight).toFixed(2) }; });
    check('tablet Play: the turn bar spans the screen, the two players are side by side under it with scores and CP on screen, the clock is on the pinned line',
      lay.bar.w > lay.vw * 0.9 && lay.me.t >= lay.bar.b - 2 && Math.abs(lay.me.t - lay.opp.t) < 3 && lay.opp.l > lay.me.l + 300 && lay.cpA.b < lay.vh && lay.cpB.b < lay.vh && lay.mini.t > 0 && lay.mini.b <= lay.bar.t + 2 && lay.clock.t >= lay.me.t, JSON.stringify(lay));
    await tp2.screenshot({ path: join(SHOTS, 'calc_56_tablet_play_tools.png') });
    await tctx.close();
  }

  // --- how current the rules data is: where each army's datasheets come from and from when, and the
  // points in the pasted list against the data (the Space Wolves list is a real export of the official app)
  if (sec(45)) {
    const dctx = await browser.newContext({ ...devices['Pixel 7'] });
    const dp = await dctx.newPage();
    await dp.goto(`${BASE}/calc/`);
    await dp.fill('textarea[data-side="A"]', SW17_LIST);
    await dp.tap('button[data-action="parse"][data-side="A"]');
    await dp.fill('textarea[data-side="B"]', ORK_LIST);
    await dp.tap('button[data-action="parse"][data-side="B"]');
    const txt = async (q) => (await dp.textContent(q)).replace(/\s+/g, ' ').trim();
    check('Armies: each army says which rules data it uses and its date', /Rules data: Codex: Space Marines \(Wahapedia\), 21 Oct 2026 \(stat lines, abilities and weapon profiles as printed: Wahapedia export of \d+ \w+ 2026\) — all 12 datasheets\./.test(await txt('#data-A')) && /Rules data: Codex: Orks \(Wahapedia\), 16 Oct 2026 \(stat lines, abilities and weapon profiles as printed: Wahapedia export of \d+ \w+ 2026\) — all 6 datasheets\./.test(await txt('#data-B')), `${await txt('#data-A')} | ${await txt('#data-B')}`);
    check('Armies: a real list from the official app costs what the data says, datasheet by datasheet', /✓ Points: all 12 datasheets cost what the rules data says\./.test(await txt('#points-A')), await txt('#points-A'));
    check('Armies: other points in the list than in the data are named with both numbers', /4 of 6 datasheets cost something else in your list than in the rules data — Warboss 70 \(data 100\), Meganobz 100 \(data 105 or 145\), Flash Gitz 80 \(data 110 or 150\), Battlewagon 160 \(data 170 or 190\)\./.test(await txt('#points-B')), await txt('#points-B'));
    check('Armies: the footer names the dataset, the refresh and the newest date', /rules data: 40kdc 1\.4\.5 with codex datasheets and the points and weapon profiles of 1\.5\.1, newest 21 Oct 2026/.test(await txt('#data-footer')) && /stat lines, abilities, weapon profiles, detachment rules and stratagems as printed: Wahapedia export of \d+ \w+ 2026, for 9\d\d datasheets/.test(await txt('#data-printed'))
      && /points: Games Workshop Munitorum Field Manual v1\.7 of 9 Dec 2026, for 9\d\d datasheets/.test(await txt('#data-points')), await txt('#data-footer'));
    check('Armies: the dataset credit and its link are shown (licence of the data)', /Powered by 40kdc-data/.test(await txt('#data-credit')) && (await dp.getAttribute('#data-credit a', 'href')) === 'https://40kdc.alpacasoft.dev');
    await intoView(dp.locator('#data-B'));
    await dp.screenshot({ path: join(SHOTS, 'calc_57_rules_data.png') });
    await dp.tap('button[data-action="view"][data-value="intel"]');
    await dp.tap('button[data-action="intel-side"][data-value="B"]');
    const stamps = await dp.$$eval('.intel-unit [data-stamp]', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    check('Intel: every unit shows the date of its datasheet; the ones with other points are flagged', stamps.length === 5 && stamps.every(t => /^Rules data: Codex: Orks \(Wahapedia\), 16 Oct 2026 \(stat lines, abilities and weapon profiles as printed: Wahapedia export of \d+ \w+ 2026\)\./.test(t)) && stamps.filter(t => /pts in your list/.test(t)).length === 4
      && stamps.some(t => /Warboss: 70 pts in your list, 100 in the data — check this datasheet/.test(t)), JSON.stringify(stamps));
    {
      // a faction without a codex import here: its points and weapon profiles are those of the newer
      // dataset release (calculator only), and the stamp says which part is older
      await dp.tap('button[data-action="view"][data-value="armies"]');
      const TYR = (pts) => `Hive (500 points)\n\nTyranids\nInvasion Fleet\nIncursion (1000 points)\n\nHive Tyrant (195 points)\n\nTermagants (${pts} points)\n  • 10x Termagant\n`;
      await dp.fill('textarea[data-side="B"]', TYR(55));
      await dp.tap('button[data-action="parse"][data-side="B"]');
      check('a faction without a codex import shows the newer release for its points, and that its stat lines, abilities and weapons are the printed ones',
        /Rules data: 40kdc 1\.5\.1 points, 14 Oct 2026 \(stat lines, abilities and weapon profiles as printed: Wahapedia export of \d+ \w+ 2026\)/.test(await txt('#data-B')) && /✓ Points: all 2 datasheets cost what the rules data says/.test(await txt('#points-B')), await txt('#data-B'));
      await dp.fill('textarea[data-side="B"]', TYR(60));
      await dp.tap('button[data-action="parse"][data-side="B"]');
      check('the points check uses the refreshed points (Termagants: 55 for ten, 60 before the refresh)', /Termagants 60 \(data 55\)/.test(await txt('#points-B')), await txt('#points-B'));
      const refresh = await dp.evaluate(async () => { const A = await window.__calc.mod('adapter'); return A.ERRATA_RESULT; });
      check('the refresh was applied in the browser: every entry, none skipped', refresh.from === '1.5.1' && refresh.points > 150 && refresh.weapons > 90 && refresh.skipped.length === 0, JSON.stringify({ ...refresh, skipped: refresh.skipped.length }));
      await intoView(dp.locator('#data-B'));
      await dp.screenshot({ path: join(SHOTS, 'calc_59_rules_data_refresh.png') });
      await dp.fill('textarea[data-side="B"]', ORK_LIST);
      await dp.tap('button[data-action="parse"][data-side="B"]');
    }
    await dp.tap('button[data-action="view"][data-value="setup"]');
    await dp.tap('button[data-action="view"][data-value="forecast"]');
    await dp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 120000 });
    await dp.locator('details[data-details="mission-basis"] summary').tap();
    check('"What this forecast is built from" names the datasheet dates of both armies', /A: Codex: Space Marines \(Wahapedia\), 21 Oct 2026\. B: Codex: Orks \(Wahapedia\), 16 Oct 2026 \(⚠ 4 datasheets with other points/.test(await txt('#fc-basis li.basis.stamp')), await txt('#fc-basis li.basis.stamp'));
    await dctx.close();
  }

  // --- the official points (1.208.0): every datasheet, wargear price and enhancement as in Games Workshop's Munitorum
  // Field Manual v1.7 (9 Dec 2026). A list written before it (the double-Telemon Custodes list at 2000) is flagged unit by
  // unit and re-priced (2035: over the limit); the same list fixed to the new points checks clean.
  if (sec(12)) {
    const mctx = await browser.newContext({ ...devices['Pixel 7'] });
    const mp = await mctx.newPage();
    mp.on('pageerror', e => consoleErrors.push(`mfm: ${e}`));
    mp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`mfm: ${m.text()}`); });
    await mp.goto(`${BASE}/calc/`); await mp.waitForSelector('textarea[data-side="A"]');
    const mtxt = async (q) => (await mp.textContent(q)).replace(/\s+/g, ' ').trim();
    await mp.fill('textarea[data-side="A"]', readFileSync(join(here, '..', 'fixtures', 'custodes-double-telemon-pre-v17.txt'), 'utf8'));
    await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.waitForSelector('#points-A');
    check('MFM points: the army card says its points are the Munitorum Field Manual v1.7 of 9 Dec 2026',
      /^Points: Games Workshop Munitorum Field Manual v1\.7, 9 Dec 2026\.$/.test(await mtxt('#points-source-A')), await mtxt('#points-source-A'));
    const old = await mtxt('#points-A');
    check('MFM points: a list priced before the update names each re-priced unit with both numbers (Trajann 280, Galatus 230, Telemon 290 + Augury Uplink 40)',
      /⚠ Points: 5 of \d+ datasheets cost something else in your list than in the rules data — Trajann Valoris 265 \(data 280\), Contemptor-Galatus Dreadnought 220 \(data 230 or 260\), Contemptor-Galatus Dreadnought 220 \(data 230 or 260\), Telemon Heavy Dreadnought 310 \(data 320 or 350\), Telemon Heavy Dreadnought 340 \(data 330 or 360\)\./.test(old), old);
    check('MFM points: with today\u2019s points the 2000-point list costs 2035, over the limit by 35',
      /With today’s points the list costs 2035 of 2000 \(listed 2000\) — over the limit by 35\./.test(await mtxt('#points-now-A')), await mtxt('#points-now-A'));
    await intoView(mp.locator('#data-A'));
    await mp.evaluate(() => window.scrollBy(0, -120));
    await mp.screenshot({ path: join(SHOTS, 'calc_99c_mfm_points_old_list.png') });
    await mp.fill('textarea[data-side="A"]', readFileSync(join(here, '..', 'fixtures', 'custodes-double-telemon-v17.txt'), 'utf8'));
    await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.waitForFunction(() => /✓ Points/.test(document.querySelector('#points-A')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
    check('MFM points: the list fixed to the new points (2 Allarus at 2, 3 Prosecutors, 2 Witchseekers) costs exactly what the data says',
      /✓ Points: all \d+ datasheets cost what the rules data says\./.test(await mtxt('#points-A')), await mtxt('#points-A'));
    const now = await mp.evaluate(async () => { const A = await window.__calc.mod('adapter'); const r = A.listPointsNow(window.__calc.state.armies.A); return { now: r.now, over: r.over, mfm: A.MFM_RESULT.version, date: A.MFM_RESULT.date, units: A.MFM_RESULT.units }; });
    check('MFM points: applied in the browser (v1.7, 9 Dec 2026, 900+ datasheets); the fixed list is 2000 of 2000',
      now.mfm === 'v1.7' && now.date === '2026-12-09' && now.units > 900 && now.now === 2000 && now.over === false, JSON.stringify(now));
    await intoView(mp.locator('#data-A'));
    await mp.evaluate(() => window.scrollBy(0, -120));
    await mp.screenshot({ path: join(SHOTS, 'calc_99d_mfm_points_v17_list.png') });
    await mctx.close();
  }

  // --- no view is wider than the screen (a page that pans sideways is hard to use one-handed):
  // every view at 360 px (most Android phones) and 412 px
  if (sec(28)) {
    const small = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 740 } });
    const sp = await small.newPage();
    await sp.goto(`${BASE}/calc/`);
    await sp.fill('textarea[data-side="A"]', SW_LIST);
    await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST);
    await sp.tap('button[data-action="parse"][data-side="B"]');
    const wide = [];
    for (const w of [360, 412]) {
      await sp.setViewportSize({ width: w, height: 740 });
      await sp.waitForTimeout(300);
      for (const [v, t] of [['game'], ['armies'], ['intel'], ['attack'], ['board'], ['setup'], ['setup', 'cards'], ['forecast'], ['play']]) {
        await sp.tap(`button[data-action="view"][data-value="${v}"]`);
        if (t) await sp.tap(`button[data-action="mission-tab"][data-value="${t}"]`);
        if (['setup', 'forecast', 'play'].includes(v)) { await sp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 120000 }); }
        if (v === 'board') await sp.waitForSelector('#board-svg');
        await sp.waitForTimeout(150);
        const m = await sp.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, tabs: [...document.querySelectorAll('.tabs .tab')].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth + 0.5; }) }));
        if (m.sw > m.vw + 1 || !m.tabs) wide.push(`${w}px ${v}${t ? '/' + t : ''}: ${m.sw} > ${m.vw}${m.tabs ? '' : ' (tabs cut off)'}`);
      }
    }
    check('no view is wider than the screen at 360 px and 412 px, and all six tabs are on screen', wide.length === 0, wide.join('; '));
    await sp.setViewportSize({ width: 360, height: 740 });
    await sp.tap('button[data-action="view"][data-value="setup"]');
    await sp.tap('button[data-action="mission-tab"][data-value="cards"]');
    await sp.waitForSelector('#fc-modes tbody tr', { timeout: 120000 });
    await sp.screenshot({ path: join(SHOTS, 'calc_50_phone_360.png') });
    await small.close();
  }

  if (MAIN) {
  // --- tablet layout
  const tab = await browser.newContext({ ...devices['Galaxy Tab S4'], colorScheme: 'dark' });
  const tp = await tab.newPage();
  await tp.goto(`${BASE}/calc/`);
  await tp.fill('textarea[data-side="A"]', SW_LIST);
  await tp.tap('button[data-action="parse"][data-side="A"]');
  await tp.fill('textarea[data-side="B"]', ORK_LIST);
  await tp.tap('button[data-action="parse"][data-side="B"]');
  await tp.tap('button[data-action="view"][data-value="attack"]');
  await tp.selectOption('select[data-input="target"]', targetValue);
  await tp.tap('button[data-action="open-add"]');
  await tp.tap('.pick:has-text("Grey Hunters")');
  await tp.waitForFunction(() => window.__calc?.state.result && !window.__calc.state.busy);
  await tp.screenshot({ path: join(SHOTS, 'calc_05_tablet_dark.png') });
  const land = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
  const lp = await land.newPage();
  await lp.goto(`${BASE}/calc/`);
  await lp.fill('textarea[data-side="A"]', SW_LIST);
  await lp.tap('button[data-action="parse"][data-side="A"]');
  await lp.fill('textarea[data-side="B"]', ORK_LIST);
  await lp.tap('button[data-action="parse"][data-side="B"]');
  await lp.tap('button[data-action="view"][data-value="board"]');
  await lp.waitForSelector('#board-svg');
  const fitL = await lp.evaluate(() => ({ h: document.getElementById('board-svg').getBoundingClientRect().height, vh: innerHeight }));
  check('landscape tablet: the whole board fits on screen', fitL.h <= fitL.vh, JSON.stringify(fitL));
  await intoView(lp.locator('#board-host'));
  await lp.screenshot({ path: join(SHOTS, 'calc_21_board_tablet_landscape.png') });
  {
    // --- three columns on a landscape tablet (1.127.0): my army | the map | the opponent, no pinned dock
    await lp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    const rects = await lp.evaluate(() => {
      const r = (q) => { const e = document.querySelector(q); const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
      return { map: r('#board-host'), me: r('#board-army-A'), opp: r('#board-army-B'), panel: r('#board-army-A #board-panel'), vw: innerWidth, vh: innerHeight, dock: !!document.getElementById('board-dock') };
    });
    check('tablet Board: my army left of the map, the opponent right of it, the selected unit\'s panel in my column, all on screen',
      rects.me.r <= rects.map.l + 2 && rects.opp.l >= rects.map.r - 2 && rects.map.b <= rects.vh && rects.panel.t < rects.vh && rects.map.w > 350 && !rects.dock, JSON.stringify(rects));
    await lp.screenshot({ path: join(SHOTS, 'calc_39_tablet_board.png') });
    await lp.tap('button[data-action="view"][data-value="setup"]');
    await lp.tap('button[data-action="view"][data-value="forecast"]');
    await lp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy; }, null, { timeout: 120000 });
    const pl = await lp.evaluate(() => {
      const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, w: b.width }; };
      return { hero: r('.mlay.plan .a-hero'), grid: r('.mlay.plan .a-grid'), h: document.documentElement.scrollHeight, vh: innerHeight, rounds: document.querySelector('[data-details="mission-rounds"]').open };
    });
    check('tablet Mission: forecast on the left, objective plan on the right, round-by-round open, under 2.2 screens (was 4.7)',
      pl.grid.l >= pl.hero.r - 2 && pl.grid.w > 350 && pl.rounds === true && pl.h < 2.2 * pl.vh, JSON.stringify(pl));
    await lp.screenshot({ path: join(SHOTS, 'calc_40_tablet_mission.png') });
    await toScore(lp);
    await lp.waitForSelector('#play-bar');
    await lp.screenshot({ path: join(SHOTS, 'calc_41_tablet_play.png') });
    await lp.tap('button[data-action="view"][data-value="attack"]');
    await lp.selectOption('select[data-input="target"]', targetValue);
    await lp.tap('button[data-action="open-add"]');
    await lp.tap('.pick:has-text("Grey Hunters")');
    await lp.waitForFunction(() => window.__calc?.state.result && !window.__calc.state.busy);
    await lp.waitForSelector('#attack-pane #chart svg');
    const ap = await lp.evaluate(() => ({ pane: document.getElementById('attack-pane').getBoundingClientRect().left, bar: document.querySelector('#resultbar .resultbar') != null, sheet: document.querySelector('.sheet') != null, vw: innerWidth }));
    check('tablet Attack: the full result (chart, odds) sits beside the set-up, no bottom bar or sheet', ap.pane > ap.vw * 0.4 && !ap.bar && !ap.sheet, JSON.stringify(ap));
    await lp.locator('#attack-pane #chart .hit').nth(3).tap();
    check('tablet Attack: tapping a bar in the side pane shows its odds', /exactly .* at least/.test(await lp.textContent('#attack-pane #readout')));
    await lp.screenshot({ path: join(SHOTS, 'calc_42_tablet_attack.png') });
  }
  await land.close();
  // GW app list with U+2011 non-breaking hyphens (Contemptor‑Galatus, Grav‑Tank) imports cleanly
  await tp.tap('button[data-action="view"][data-value="armies"]');
  await tp.fill('textarea[data-side="B"]', readFileSync(join(here, '..', 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8'));
  await tp.tap('button[data-action="parse"][data-side="B"]');
  const custodes = await tp.evaluate(() => ({ units: window.__calc.state.armies.B.units.map(u => u.name), warnings: window.__calc.state.armies.B.warnings }));
  check('non-breaking-hyphen units resolve (Caladius, 2x Contemptor-Galatus)',
    custodes.units.includes('Caladius Annihilator Grav-Tank') && custodes.units.filter(n => /^Contemptor-Galatus/.test(n)).length === 2 &&
    !custodes.warnings.some(w => /unresolved|not recognised/.test(w)), JSON.stringify(custodes));

  }

  // --- board and mission rules (1.101): control per model, Hidden, coherency, reserves, territory, Move bonus
  if (sec(131)) {
    const bctx = await browser.newContext({ ...devices['Pixel 7'] });
    const bp = await bctx.newPage();
    bp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`board rules: ${m.text()}`); });
    bp.on('pageerror', e => consoleErrors.push(`board rules: ${e}`));
    await bp.goto(`${BASE}/calc/`);
    await bp.waitForSelector('textarea[data-side="A"]');
    await bp.fill('textarea[data-side="A"]', SW_LIST); await bp.tap('button[data-action="parse"][data-side="A"]');
    await bp.fill('textarea[data-side="B"]', ORK_LIST); await bp.tap('button[data-action="parse"][data-side="B"]');
    await bp.tap('button[data-action="view"][data-value="board"]');
    await bp.waitForSelector('#board-svg');
    const bTokens = () => bp.evaluate(() => window.__calc.board().tokens);
    const bScreen = (x, y) => bp.evaluate(SCREEN_PT, [x, y]);
    const bPlace = (tk, x, y) => bp.evaluate(([t, px, py]) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[t], { x: px, y: py, rot: 0 }); }, [tk, x, y]);
    const bSelect = async (tk) => {
      await bp.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
      const e = await bScreen(43.5, 59.5); await bp.mouse.click(e.x, e.y);        // clear the selection (and redraw)
      const t = (await bTokens()).find(x => x.tk === tk); const q = await bScreen(t.x, t.y); await bp.mouse.click(q.x, q.y);
    };
    await bp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    const gh = (await bTokens()).find(t => t.tk.startsWith('A:'));
    // 14.02: the OC of the models within range. Find a spot where only part of the ten Grey Hunters reach an objective
    const spot = await bp.evaluate(async (tk) => {
      const E = await window.__calc.mod('planeval');
      const { LAYOUTS } = await window.__calc.mod('terrain-11e');
      const d = window.__calc.board();
      const l = LAYOUTS.find(x => x.id === d.layout);
      const u = d.units.find(x => x.tk === tk);
      for (const o of l.objectives) for (let dy = 2; dy <= 9; dy += 0.25) for (const sx of [0, 1.5, -1.5]) {
        const cand = { x: o.x + sx, y: o.y - dy, models: u.models };
        if (cand.y < 2 || cand.y > 58) continue;
        const total = u.models.reduce((a, m) => a + m.oc, 0);
        const oc = E.ocInRange({ ...cand, oc: total }, o, l.pieces);
        const others = l.objectives.filter(z => z.id !== o.id).some(z => E.inRange(cand, z, l.pieces));
        if (oc > 0 && oc < total && !others) return { o: o.id, x: cand.x, y: cand.y, oc, total, each: u.models[0].oc };
      }
      return null;
    }, gh.tk);
    check('found a spot where only some of the Grey Hunters are in range of an objective', !!spot, JSON.stringify(spot));
    await bPlace(gh.tk, spot.x, spot.y);
    await bSelect(gh.tk);
    const ctl = await bp.evaluate((id) => { const g = document.querySelector(`#board-svg [data-obj="${id}"]`); return g ? { a: Number(g.dataset.oca), b: Number(g.dataset.ocb), ctl: g.dataset.control, text: g.textContent.trim() } : null; }, spot.o);
    check(`objective control counts the models in range: ${spot.oc} (${spot.oc / spot.each} models x OC ${spot.each}), not the whole unit's ${spot.total}`, ctl && ctl.a === spot.oc && ctl.a < spot.total && ctl.ctl === 'A' && ctl.text === `A ${spot.oc} · B 0`, JSON.stringify({ ctl, spot }));
    await bp.screenshot({ path: join(SHOTS, 'calc_63_board_oc_models.png') });
    // 03.03 coherency: the starting formation is legal; ten in one line is not, and the board says so
    check('the starting formation is in coherency (no warning)', (await bp.locator('#board-coherency').count()) === 0);
    await bp.locator('#board-panel button[data-action="board-formation"]', { hasText: 'Line' }).tap();
    await bp.waitForSelector('#board-coherency');
    check('ten models in one line: "Not in coherency" with the distance', /Not in coherency: two models are \d+\.\d" apart \(every model must be within 9" of every other\)/.test(await bp.textContent('#board-coherency')), await bp.textContent('#board-coherency'));
    await intoView(bp.locator('#board-panel'));
    await bp.screenshot({ path: join(SHOTS, 'calc_64_board_coherency.png') });
    await bp.locator('#board-panel button[data-action="board-formation"][data-value="5"]').tap();
    check('back to rows of five: in coherency again', (await bp.locator('#board-coherency').count()) === 0);
    // 13.09 (errata): infantry in an area with a LIGHT feature can be Hidden - the threat list says who can still shoot it
    await bp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Scout Squad (1)' }).tap();
    const sc1 = (await bTokens()).find(t => t.tk.startsWith('A:') && t.tk !== gh.tk);
    const hide = await bp.evaluate(async (tk) => {
      const S = await window.__calc.mod('sight');
      const { LAYOUTS } = await window.__calc.mod('terrain-11e');
      const d = window.__calc.board();
      const l = LAYOUTS.find(x => x.id === d.layout);
      const u = d.units.find(x => x.tk === tk);
      const groups = S.areaGroups(l.pieces);
      const lightOnly = new Set(l.pieces.filter(p => p.cls === 'feature' && p.cat === 'light').map(p => groups.get(p.id)));
      const dense = new Set(l.pieces.filter(p => p.cls === 'feature' && p.cat === 'dense').map(p => groups.get(p.id)));
      let any = null;
      for (const a of l.pieces.filter(p => p.cls === 'area')) {
        const cx = a.poly.reduce((s, q) => s + q[0], 0) / a.poly.length, cy = a.poly.reduce((s, q) => s + q[1], 0) / a.poly.length;
        for (const per of [5, 3, 2, 1]) {
          const B = await window.__calc.mod('board');
          const members = [{ count: u.models.length, fp: u.models[0].fp }];
          const cand = { x: cx, y: cy, keywords: u.keywords, models: B.coherentFormation(members, { perRow: per, keepRows: true }) };
          if (!S.canHide(cand, l.pieces)) continue;
          const g = groups.get(a.id);
          const res = { x: cx, y: cy, per, light: lightOnly.has(g) && !dense.has(g) };
          if (res.light) return res;
          any ??= res;
        }
      }
      return any;
    }, sc1.tk);
    check('found a terrain area where the Scouts can be Hidden', !!hide, JSON.stringify(hide));
    await bPlace(sc1.tk, hide.x, hide.y);
    await bp.evaluate(([t, per]) => { const p = window.__calc.board().plan; p.steps[p.cur].tokens[t].per = per; }, [sc1.tk, hide.per]);
    await bp.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Flash Gitz' }).tap();
    const gitz = (await bTokens()).find(t => t.tk.startsWith('B:'));
    // the Flash Gitz stand 30" away: in range after a move, but not within 15"
    const far = { x: Math.max(4, Math.min(40, hide.x)), y: hide.y > 30 ? hide.y - 30 : hide.y + 30 };
    await bPlace(gitz.tk, far.x, far.y);
    await bSelect(sc1.tk);
    await bp.waitForSelector('#board-threats', { state: 'attached' });
    const thr = await bp.evaluate(() => { const el = document.getElementById('board-threats'); return { hide: el.dataset.hide, text: el.textContent.replace(/\s+/g, ' ').trim() }; });
    check(`Hidden${hide.light ? ' in LIGHT terrain' : ''}: the board says the unit can be Hidden here and that the Flash Gitz cannot shoot it while it is`, thr.hide === '1' && /Can be Hidden here/.test(thr.text) && /only models within 15" can see it \(13\.09\)/.test(thr.text) && (/not while Hidden/.test(thr.text) || !/Flash Gitz/.test(thr.text)), JSON.stringify(thr));
    await intoView(bp.locator('#board-panel'));
    await bp.screenshot({ path: join(SHOTS, 'calc_65_board_hidden.png') });
    // Stormlance "+2" M" for Mounted units reaches the board
    await bp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Thunderwolf Cavalry' }).first().tap();
    const tw = (await bTokens()).find(t => t.tk.startsWith('A:') && t.tk !== gh.tk && t.tk !== sc1.tk);
    await bSelect(tw.tk);
    const moveChip = await bp.locator('#board-panel button[data-action="board-ring"]', { hasText: 'Move' }).first().textContent();
    check('Thunderwolf Cavalry move 14" on the board: 12" + 2" from the Stormlance detachment rule', /Move 14" \(\+2" Lightning-fast Strike\)/.test(moveChip), moveChip);
    // reserves: a unit that first appears in "Turn 2"
    await bp.tap('button[data-action="board-step-add"]');
    await bp.tap('button[data-action="board-step-add"]');
    check('two more steps: Turn 1 and Turn 2', (await bp.evaluate(() => window.__calc.board().plan.steps.map(s => s.name).join(','))) === 'Deploy,Turn 1,Turn 2', await bp.evaluate(() => window.__calc.board().plan.steps.map(s => s.name).join(',')));
    await bp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Scout Squad (2)' }).tap();
    await bp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Logan Grimnar' }).tap();
    const toks3 = await bTokens();
    const names = await bp.evaluate(() => Object.fromEntries(window.__calc.board().units.map(u => [u.tk, (window.__calc.state.armies[u.tk[0]].units.find(x => `${u.tk[0]}:${x.key}` === u.tk) ?? {}).name])));
    const scoutTk = toks3.find(t => /Scout Squad \(2\)/.test(names[t.tk] ?? ''))?.tk, loganTk = toks3.find(t => /Logan/.test(names[t.tk] ?? ''))?.tk;
    check('Scouts and the Terminators (Deep Strike) are placed only in Turn 2: they arrive from reserves', !!scoutTk && !!loganTk, JSON.stringify(names));
    // both in the middle of the board, far from any edge and from the enemy
    const mid = await bp.evaluate(async () => {
      const { LAYOUTS } = await window.__calc.mod('terrain-11e');
      const d = window.__calc.board();
      const en = d.tokens.filter(t => t.tk.startsWith('B:'));
      const ok = (x, y) => en.every(e => Math.hypot(e.x - x, e.y - y) > 16);
      const out = [];
      for (let y = 22; y <= 38 && out.length < 2; y += 4) for (let x = 12; x <= 32 && out.length < 2; x += 10) if (ok(x, y) && out.every(o => Math.hypot(o.x - x, o.y - y) > 9)) out.push({ x, y });
      return out;
    });
    await bPlace(scoutTk, mid[0].x, mid[0].y);
    await bPlace(loganTk, mid[1].x, mid[1].y);
    await bSelect(scoutTk);
    await bp.waitForSelector('#board-warnings');
    const warns = await bp.$$eval('#board-warnings li', els => els.map(e => ({ unit: e.dataset.unit, text: e.textContent.replace(/\s+/g, ' ').trim() })));
    check('the Scouts (no Deep Strike) are warned: reserves are set up wholly within 6" of a battlefield edge (20.04)', warns.some(w => /Scout Squad \(2\)/.test(w.unit) && /more than 6" from a battlefield edge/.test(w.text)), JSON.stringify(warns));
    check('the Terminators (every model has Deep Strike) are not warned in the same place (24.09)', !warns.some(w => /Logan/.test(w.unit)), JSON.stringify(warns));
    await intoView(bp.locator('#board-warnings'));
    await bp.screenshot({ path: join(SHOTS, 'calc_66_board_reserves.png') });
    await bctx.close();
  }

  // --- stratagem limits, shooting type, Heavy / Damaged, engaged targets, rules for named weapons (1.102)
  if (sec(91)) {
    const sctx = await browser.newContext({ ...devices['Pixel 7'] });
    const sp = await sctx.newPage();
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`attack rules: ${m.text()}`); });
    sp.on('pageerror', e => consoleErrors.push(`attack rules: ${e}`));
    await sp.goto(`${BASE}/calc/`);
    await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.tap('button[data-action="parse"][data-side="B"]');
    await sp.tap('button[data-action="view"][data-value="attack"]');
    const done = () => sp.waitForFunction(() => { const s = window.__calc?.state; return s && !s.busy && s.result; }, null, { timeout: 30000 });
    const target = async (re) => { const v = await sp.$eval('select[data-input="target"]', (sel, src) => [...sel.options].find(o => new RegExp(src).test(o.textContent))?.value, re.source); await sp.selectOption('select[data-input="target"]', v); };
    const add = async (name) => { await sp.tap('button[data-action="open-add"]'); await sp.tap(`.pick:has-text("${name}")`); await done(); };
    const rowsOf = (card) => card.locator('.weapon[data-row]').evaluateAll(els => els.map(e => ({ name: e.querySelector('.wname').textContent.trim(), val: e.querySelector('.stepper .val').textContent.trim(), blocked: e.querySelector('.tag.warn')?.textContent.trim() ?? null, off: [...e.querySelectorAll('.tag.off')].map(t => t.textContent.trim()) })));
    const row = (rows, re) => rows.find(r => re.test(r.name));
    const wounds = () => sp.evaluate(() => window.__calc.state.result.meanWounds);
    await target(/Battlewagon/);
    await add('Scout Squad (1)');
    const card = () => sp.locator('[data-attacker]').last();
    // shooting type (10.04 - 10.06)
    let rs = await rowsOf(card());
    check('normal shooting: shotguns, krak missile and sniper rifle fire, pistols stay out', row(rs, /Shotgun/).val === '3/3' && row(rs, /Krak/).val === '1/1' && row(rs, /Sniper/).val === '1/1' && row(rs, /Bolt Pistol/).val === '0/5', JSON.stringify(rs));
    await card().locator('button[data-action="shooting-type"][data-value="assault"]').tap(); await done();
    rs = await rowsOf(card());
    check('after an advance only the Assault weapons shoot (the shotguns)', row(rs, /Shotgun/).val === '3/3' && row(rs, /Krak/).val === '0/1' && row(rs, /Krak/).blocked === 'After an advance only Assault weapons shoot' && row(rs, /Sniper/).val === '0/1', JSON.stringify(rs));
    await card().locator('button[data-action="shooting-type"][data-value="cq"]').tap(); await done();
    rs = await rowsOf(card());
    check('engaged: only the close-quarters weapons shoot (5 bolt pistols)', row(rs, /Bolt Pistol/).val === '5/5' && row(rs, /Shotgun/).blocked === 'Engaged: only Close-quarters weapons shoot', JSON.stringify(rs));
    await card().locator('button[data-action="shooting-type"][data-value="normal"]').tap(); await done();
    // Heavy (24.16): +1 to hit when no model moved more than 3"
    const w0 = await wounds();
    const heavy = card().locator('button[data-key="heavyOk"]');
    check('a unit with Heavy weapons has the "Moved 3" or less" chip', (await heavy.count()) === 1 && /Heavy: \+1 to hit/.test(await heavy.textContent()));
    await heavy.tap(); await done();
    const w1 = await wounds();
    const heavyOn = await sp.evaluate(() => window.__calc.scenario().attackers[0].mods.heavyOk);
    check('Heavy +1 to hit reaches the engine and raises the damage of the Heavy weapon in use (the sniper rifle)', heavyOn === true && w1 > w0 * 1.01, `${w0} -> ${w1}`);
    await sp.evaluate(() => document.querySelector('[data-attacker]').scrollIntoView());
    await sp.screenshot({ path: join(SHOTS, 'calc_67_shooting_type_heavy.png') });
    // an engaged Monster / Vehicle: -1 to hit for shooting, no Blast (17.03)
    await sp.locator('details.more', { hasText: 'Defender modifiers' }).locator('summary').tap();
    await sp.locator('button[data-action="defmod-toggle"][data-key="engaged"]').tap(); await done();
    const w2 = await wounds();
    const sc = await sp.evaluate(() => window.__calc.scenario());
    check('target engaged in melee: the engine gets -1 to hit for shooting at it', sc.defender.mods.engagedMV === true && w2 < w1 * 0.9, `${w1} -> ${w2}`);
    await target(/Warboss \+ Boyz/); await done();
    check('the "Engaged in melee" option is only for a Monster or Vehicle target', (await sp.locator('button[data-action="defmod-toggle"][data-key="engaged"]').count()) === 0);
    // stratagems: one on a unit in a phase, each once in a phase (15.01)
    await sp.tap('button[data-action="phase"][data-value="fight"]');
    await target(/Battlewagon/);
    await add('Thunderwolf Cavalry (1)');
    const strats = (c) => c.locator('.modrow', { hasText: 'Stratagems (tap to use)' }).locator('button[data-action="arule"]');
    const onNames = async (c) => strats(c).evaluateAll(els => els.filter(e => e.getAttribute('aria-pressed') === 'true').map(e => e.textContent.trim().slice(0, 60)));
    const c1 = card();
    const n = await strats(c1).count();
    check('Thunderwolf Cavalry have several stratagems to choose from in the Fight phase', n >= 3, String(n));
    const names = await strats(c1).evaluateAll(els => els.map(e => e.textContent.trim()));
    const idxA = names.findIndex(t => /COMMAND RE-ROLL/.test(t)), idxB = names.findIndex(t => !/COMMAND RE-ROLL/.test(t) && !/^or:/.test(t));
    await strats(c1).nth(idxB).tap(); await done();
    check('one stratagem on', (await onNames(card())).length === 1, JSON.stringify(await onNames(card())));
    await strats(card()).nth(idxA).tap(); await done();
    const after = await onNames(card());
    check('a second stratagem on the same unit switches the first off (one on a unit in a phase)', after.length === 1 && /COMMAND RE-ROLL/.test(after[0]), JSON.stringify(after));
    check('the card states the rule', /One stratagem on a unit in a phase, and each stratagem once in a phase \(15\.01\)/.test(await card().locator('[data-strat-note]').textContent()));
    // the same stratagem on a second unit: off on the first (each stratagem once in a phase)
    await add('Grey Hunters');
    const c2 = sp.locator('[data-attacker]').last(), c1b = sp.locator('[data-attacker]').first();
    await strats(c2).filter({ hasText: 'COMMAND RE-ROLL' }).first().tap(); await done();
    const first = await onNames(sp.locator('[data-attacker]').first()), second = await onNames(sp.locator('[data-attacker]').last());
    check('Command Re-roll on the second unit takes it from the first (the same stratagem once in a phase)', first.length === 0 && second.length === 1 && /COMMAND RE-ROLL/.test(second[0]), JSON.stringify({ first, second }));
    await intoView(sp.locator('[data-attacker]').last().locator('[data-strat-note]'));
    await sp.screenshot({ path: join(SHOTS, 'calc_68_stratagem_limit.png') });
    // the defender can re-roll one save with Command Re-roll (15.02)
    const dStrat = sp.locator('button[data-action="rule"]', { hasText: 'Re-roll one save' });
    check('the target has "Re-roll one save" (Command Re-roll) among its stratagems', (await dStrat.count()) === 1 && /COMMAND RE-ROLL \(1CP\)/.test(await dStrat.textContent()), await dStrat.textContent().catch(() => 'missing'));
    const before = await wounds();
    await dStrat.tap(); await done();
    const sc2 = await sp.evaluate(() => window.__calc.scenario());
    check('it reaches the engine and lowers the damage a little', sc2.defender.mods.rerollOneSave === true && (await wounds()) < before, `${before} -> ${await wounds()}`);
    // rules for named weapons: Terminators after a charge - Sustained Hits on the hammers against a Vehicle
    await sp.locator('[data-attacker]').last().locator('button[data-action="remove"]').tap();
    await sp.locator('[data-attacker]').last().locator('button[data-action="remove"]').tap();
    await add('Logan Grimnar');
    await card().locator('button[data-key="charged"]').tap(); await done();
    const chips = await card().locator('button[data-action="arule"]').evaluateAll(els => els.map(e => ({ t: e.textContent.replace(/\s+/g, ' ').trim(), on: e.getAttribute('aria-pressed') === 'true' })));
    const th = chips.find(c => /^Thunder Hammer: Sustained Hits 1/.test(c.t)), lc = chips.find(c => /^Lightning Claws: Sustained Hits 1/.test(c.t));
    check('Terminatus Assault after a charge: Sustained Hits 1 on the thunder hammers against the Battlewagon, not on the lightning claws', th?.on === true && lc?.on === false, JSON.stringify({ th, lc }));
    const sc3 = await sp.evaluate(() => window.__calc.scenario());
    const hammers = sc3.attackers[0].weapons.find(w => w.name === 'Thunder Hammer'), claws = sc3.attackers[0].weapons.find(w => /Lightning Claws/.test(w.name));
    check('the engine gets it on the hammers only', hammers?.mods?.sustained === 1 && !claws?.mods?.sustained, JSON.stringify({ hammers: hammers?.mods, claws: claws?.mods }));
    await sctx.close();
  }

  // --- the exchange (1.103): the target fights back, overwatch, Deadly Demise; battle-shock odds
  if (sec(66)) {
    const xctx = await browser.newContext({ ...devices['Pixel 7'] });
    const xp = await xctx.newPage();
    xp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`exchange: ${m.text()}`); });
    xp.on('pageerror', e => consoleErrors.push(`exchange: ${e}`));
    await xp.goto(`${BASE}/calc/`);
    await xp.waitForSelector('textarea[data-side="A"]');
    await xp.fill('textarea[data-side="A"]', SW_LIST); await xp.tap('button[data-action="parse"][data-side="A"]');
    await xp.fill('textarea[data-side="B"]', ORK_LIST); await xp.tap('button[data-action="parse"][data-side="B"]');
    await xp.tap('button[data-action="view"][data-value="attack"]');
    const xdone = () => xp.waitForFunction(() => { const s = window.__calc?.state; return s && !s.busy && s.result; }, null, { timeout: 30000 });
    const xtarget = async (re) => { const v = await xp.$eval('select[data-input="target"]', (sel, src) => [...sel.options].find(o => new RegExp(src).test(o.textContent))?.value, re.source); await xp.selectOption('select[data-input="target"]', v); };
    const chainReady = () => xp.waitForFunction(() => { const s = window.__calc.state; return s.chainResult && !s.chainBusy; }, null, { timeout: 60000 });
    const txt = async (q) => (await xp.textContent(q)).replace(/\s+/g, ' ').trim();
    // battle-shock odds on the result of a plain attack: Thunderwolf Cavalry into the Boyz
    await xp.tap('button[data-action="phase"][data-value="fight"]');
    await xtarget(/Warboss \+ Boyz/);
    await xp.tap('button[data-action="open-add"]'); await xp.tap('.pick:has-text("Thunderwolf Cavalry (1)")'); await xdone();
    await xp.locator('[data-attacker]').last().locator('button[data-key="charged"]').tap(); await xdone();
    await xp.tap('button[data-action="open-results"]');
    await xp.waitForSelector('.sheet #shock-target');
    const res = await xp.evaluate(() => { const r = window.__calc.state.result; return { half: r.killsAtLeast[21 - 10], wipe: r.pWipe }; });
    const shock = await txt('.sheet #shock-target');
    const m = shock.match(/half strength, and still on the table, (\d+|<1|>99)% of the time\. In its next Command phase it then tests on Ld (\d)\+ and fails (\d+)% of the time: battle-shocked (\d+|<1)%/);
    check('the result says how often the target is left at or below half strength, and how often it then fails its battle-shock test', !!m && Math.abs(Number(m[1]) / 100 - (res.half - res.wipe)) < 0.011 && ['6', '7'].includes(m[2]), JSON.stringify({ shock, res }));
    // 21 models (20 Boyz + the Warboss): half strength is 10 or fewer left = 11 or more destroyed
    check('half strength counts the attached Warboss: 11 of 21 models destroyed', res.half > 0 && res.half < 1, JSON.stringify(res));
    await intoView(xp.locator('.sheet #shock-target'));
    await xp.screenshot({ path: join(SHOTS, 'calc_69_battle_shock.png') });
    await xp.tap('.sheet button[data-action="close-sheet"]');
    // the turn chain with the enemy's part: the Meganobz fight back
    await xtarget(/Meganobz/); await xdone();
    await xp.tap('button[data-action="open-chain"]');
    await xp.waitForSelector('#chain-total', { timeout: 60000 });
    const twKey = await xp.evaluate(() => window.__calc.atkArmy().units.find(u => /Thunderwolf Cavalry \(1\)/.test(u.name)).key);
    await xp.selectOption('select[data-input="chain-charger"]', twKey);
    for (let g = await xp.evaluate(() => window.__calc.state.chain.gap); g > 6; g -= 0.5) await xp.tap('button[data-action="chain-gap"][data-delta="-0.5"]');
    for (let g = await xp.evaluate(() => window.__calc.state.chain.gap); g < 6; g += 0.5) await xp.tap('button[data-action="chain-gap"][data-delta="0.5"]');
    await chainReady();
    await xp.waitForSelector('#chain-own');
    const c1 = await xp.evaluate(() => { const s = window.__calc.state; return { charger: window.__calc.atkArmy().units.find(u => u.key === s.chain.chargerKey)?.name, own: s.chainResult.own, kills: s.chainResult.meanKills, pCharge: s.chainResult.pCharge }; });
    check('the chain reports what the charge costs the charging unit: the Meganobz fight back', /Thunderwolf Cavalry/.test(c1.charger) && c1.own && c1.own.totalModels === 6 && c1.own.meanBack > 0.05 && Math.abs(c1.own.meanLost - c1.own.meanBack) < 1e-9, JSON.stringify(c1));
    check('"What it costs Thunderwolf Cavalry": models lost and the chance the unit is destroyed', /What it costs Thunderwolf Cavalry/.test(await txt('#chain-own')) && (await txt('#chain-own-lost')) === c1.own.meanLost.toFixed(1) && /avg models lost of 6/.test(await txt('#chain-own')), await txt('#chain-own'));
    check('points traded are shown', /Points: you destroy \d+ and lose \d+ on average/.test(await txt('#chain-trade')), await txt('#chain-own'));
    await intoView(xp.locator('#chain-own'));
    await xp.screenshot({ path: join(SHOTS, 'calc_70_chain_exchange.png') });
    // without the fight back nothing is lost; with Overwatch the unit loses models before it charges
    await xp.tap('button[data-action="chain-back"]'); await chainReady();
    check('"The target fights back" off: no report for your unit', (await xp.locator('#chain-own').count()) === 0);
    await xp.tap('button[data-action="chain-back"]');
    await xp.tap('button[data-action="chain-overwatch"]'); await chainReady();
    await xp.waitForSelector('#chain-own-ow');
    const c2 = await xp.evaluate(() => window.__calc.state.chainResult);
    check('Fire Overwatch (1CP) on: snap shots (6s to hit) at the charging unit, counted before the charge', c2.own.meanOverwatch >= 0 && c2.own.meanOverwatch < 1.5 && c2.own.meanLost >= c1.own.meanLost - 0.05 && /Overwatch/.test(await txt('#chain-own')), JSON.stringify(c2.own));
    await xp.tap('button[data-action="chain-overwatch"]');
    // Deadly Demise: the Battlewagon (D6)
    await xp.tap('.sheet button[data-action="close-sheet"]');
    await xtarget(/Battlewagon/); await xdone();
    await xp.tap('button[data-action="open-chain"]');
    await xp.waitForSelector('#chain-total', { timeout: 60000 });
    await chainReady();
    await xp.waitForSelector('#chain-own-dd');
    check('the charging unit chosen before is kept for the next target', /Thunderwolf Cavalry/.test(await txt('#chain-own')), await txt('#chain-own'));
    const c3 = await xp.evaluate(() => window.__calc.state.chainResult);
    check('a Battlewagon destroyed in the fight: Deadly Demise D6 can hit the charging unit', /Deadly Demise D6/.test(await txt('#chain-own')) && c3.own.meanDemise >= 0 && c3.own.meanDemise <= c3.pWipe, JSON.stringify({ dd: c3.own.meanDemise, wipe: c3.pWipe }));
    await xctx.close();
  }

  // --- weapon choice (choose.mjs): the best legal weapons and profiles against the target, whatever the unit
  if (sec(109)) {
    const wctx = await browser.newContext({ ...devices['Pixel 7'] });
    const wp = await wctx.newPage();
    wp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`choice: ${m.text()}`); });
    wp.on('pageerror', e => consoleErrors.push(`choice: ${e}`));
    await wp.goto(`${BASE}/calc/`);
    await wp.waitForSelector('textarea[data-side="A"]');
    await wp.fill('textarea[data-side="A"]', SW_LIST); await wp.tap('button[data-action="parse"][data-side="A"]');
    await wp.fill('textarea[data-side="B"]', ORK_LIST); await wp.tap('button[data-action="parse"][data-side="B"]');
    await wp.tap('button[data-action="view"][data-value="attack"]');
    await wp.tap('button[data-action="phase"][data-value="fight"]');
    const pickTarget = async (re) => {
      const v = await wp.$eval('select[data-input="target"]', (sel, src) => [...sel.options].find(o => new RegExp(src).test(o.textContent))?.value, re.source);
      await wp.selectOption('select[data-input="target"]', v);
    };
    const rowsOf = (card) => card.locator('.weapon[data-row]').evaluateAll(els => els.map(e => ({
      name: e.querySelector('.wname').textContent.trim(), val: e.querySelector('.stepper .val').textContent.trim(),
      auto: !!e.querySelector('.tag.auto'), hand: !!e.querySelector('.tag.byhand'), blocked: e.querySelector('.tag.warn')?.textContent.trim() ?? null,
      why: e.querySelector('.choice-why')?.textContent.trim() ?? null })));
    const row = (rows, re) => rows.find(r => re.test(r.name));
    // Wulfen against Boyz: before 1.100 the app picked the Hunter profile, blocked it, and no hammer attacked
    await pickTarget(/Warboss \+ Boyz/);
    await wp.tap('button[data-action="open-add"]');
    await wp.tap('.pick:has-text("Wulfen with Storm Shields")');
    await settle(wp);
    const wulfen = wp.locator('[data-attacker]').last();
    let rs = await rowsOf(wulfen);
    check('Wulfen vs Boyz: all 10 thunder hammers attack with the normal profile (chosen by the app)',
      row(rs, /Hammer – Melee/).val === '10/10' && row(rs, /Hammer – Melee/).auto && row(rs, /Hammer – Hunter/).val === '0/10', JSON.stringify(rs));
    check('the Hunter profile says why it is not used: it only targets Monster or Vehicle units',
      row(rs, /Hammer – Hunter/).blocked === 'Hunter profile: only targets Monster or Vehicle units', JSON.stringify(row(rs, /Hunter/)));
    const scW = await wp.evaluate(() => window.__calc.scenario());
    check('the engine gets the 10 hammers (2 attacks each)', scW.attackers[0].weapons.some(w => /Thunder Hammer – Melee/.test(w.name) && w.count === 10), JSON.stringify(scW.attackers[0].weapons.map(w => [w.name, w.count])));
    const killsBoyz = await wp.evaluate(() => window.__calc.state.result.meanKills);
    check('Wulfen now kill well over 5 Boyz on average (it was 2.6 with the Captain alone)', killsBoyz > 5, String(killsBoyz));
    await wp.evaluate(() => document.querySelector('[data-attacker]').scrollIntoView());
    await wp.screenshot({ path: join(SHOTS, 'calc_60_choice_wulfen_boyz.png') });
    // the same unit against a Vehicle: the Hunter profile, without the user doing anything
    await pickTarget(/Battlewagon/);
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('Wulfen vs Battlewagon: the Hunter profile is used for all 10 (chosen by the app)',
      row(rs, /Hammer – Hunter/).val === '10/10' && row(rs, /Hammer – Hunter/).auto && row(rs, /Hammer – Melee/).val === '0/10' && /at least as good in every way/.test(row(rs, /Hammer – Melee/).why ?? ''), JSON.stringify(rs));
    await wp.screenshot({ path: join(SHOTS, 'calc_61_choice_wulfen_wagon.png') });
    // by hand: one model takes the normal profile -> the Hunter count goes down with it (10 hammers in all)
    await wp.locator('[data-attacker]').last().locator('.weapon', { hasText: 'Hammer – Melee' }).locator('button[data-delta="1"]').tap();
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('by hand: +1 on the normal profile takes one from the Hunter profile (1 + 9), both marked "set by hand"',
      row(rs, /Hammer – Melee/).val === '1/10' && row(rs, /Hammer – Hunter/).val === '9/10' && row(rs, /Hammer – Melee/).hand && row(rs, /Hammer – Hunter/).hand, JSON.stringify(rs));
    // a count set by hand is for that target: against the Boyz the app chooses again (no "0 hammers" trap)
    await pickTarget(/Warboss \+ Boyz/);
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('a new target: the app chooses again (10 normal), the hand-set split is not carried over',
      row(rs, /Hammer – Melee/).val === '10/10' && row(rs, /Hammer – Melee/).auto, JSON.stringify(rs));
    await pickTarget(/Battlewagon/);
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('back on the Battlewagon the hand-set split is still there, with the way back to "auto"',
      row(rs, /Hammer – Melee/).val === '1/10' && (await wp.locator('button[data-action="count-auto"]').count()) === 1, JSON.stringify(rs));
    await wp.tap('button[data-action="count-auto"]');
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('"Let the app choose again" restores the choice', row(rs, /Hammer – Hunter/).val === '10/10' && row(rs, /Hammer – Hunter/).auto, JSON.stringify(rs));
    // Logan Grimnar: Sweep against the horde, Strike against the vehicle - with the numbers behind it
    await wp.locator('[data-attacker]').last().locator('button[data-action="remove"]').tap();
    await pickTarget(/Warboss \+ Boyz/);
    await wp.tap('button[data-action="open-add"]');
    await wp.tap('.pick:has-text("Logan Grimnar")');
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    const sweep = row(rs, /Sweep/), strike = row(rs, /Strike/);
    const num = (s) => Number((s ?? '').match(/about ([\d.]+) wounds/)?.[1]);
    check('Logan vs Boyz: Sweep is used, Strike is not, and both rows show what they would do',
      sweep.val === '1/1' && sweep.auto && strike.val === '0/1' && /^Used/.test(sweep.why) && /^Not used/.test(strike.why) && num(sweep.why) > num(strike.why) + 2, JSON.stringify({ sweep, strike }));
    check('his squad is not part of that choice: 9 hammers and the lightning claws attack', row(rs, /^Thunder Hammer$/).val === '9/9' && row(rs, /Lightning Claws/).val === '1/1' && !row(rs, /^Thunder Hammer$/).auto, JSON.stringify(rs));
    await wp.evaluate(() => document.querySelector('[data-attacker]').scrollIntoView());
    await wp.screenshot({ path: join(SHOTS, 'calc_62_choice_logan_boyz.png') });
    await pickTarget(/Battlewagon/);
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('Logan vs Battlewagon: Strike', row(rs, /Strike/).val === '1/1' && row(rs, /Strike/).auto && row(rs, /Sweep/).val === '0/1', JSON.stringify(rs));
    // shooting: krak at the vehicle, frag at the horde
    await wp.tap('button[data-action="phase"][data-value="shooting"]');
    await pickTarget(/Battlewagon/);
    await wp.tap('button[data-action="open-add"]');
    await wp.tap('.pick:has-text("Scout Squad (1)")');
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('Scouts vs Battlewagon: the missile launcher fires krak', row(rs, /Krak/).val === '1/1' && row(rs, /Frag/).val === '0/1', JSON.stringify(rs));
    await pickTarget(/Warboss \+ Boyz/);
    await settle(wp);
    rs = await rowsOf(wp.locator('[data-attacker]').last());
    check('Scouts vs Boyz: frag; pistols stay out while the other weapons fire (24.07)', row(rs, /Frag/).val === '1/1' && row(rs, /Krak/).val === '0/1' && row(rs, /Bolt Pistol/).val === '0/5', JSON.stringify(rs));
    check('the card explains the choice once', /uses the option that removes the most wounds from this target/.test(await wp.locator('[data-attacker]').last().locator('.choice-foot').textContent()));
    // the matchup grid makes the same choice (in the worker)
    await wp.tap('button[data-action="phase"][data-value="fight"]');
    const cell = await wp.evaluate(async () => {
      const { simulate } = await window.__calc.mod('engine');
      const { resolveScenario } = await window.__calc.mod('choose');
      const st = window.__calc.state;
      const wulfen = st.armies.A.units.find(u => /Wulfen/.test(u.name)), boyz = st.armies.B.units.find(u => /Boyz/.test(u.name));
      const sc = window.__calc.defaultScenario(wulfen, boyz);
      const out = resolveScenario(sc);
      return { deferred: !!sc.attackers[0].choice || sc.attackers[0].weapons.some(w => /– Melee/.test(w.name)), weapons: out.attackers[0].weapons.map(w => [w.name, w.count]), kills: simulate({ ...out, trials: 2000 }).meanKills };
    });
    check('grid / forecast odds: Wulfen vs Boyz use the 10 hammers too', cell.weapons.some(([n, c]) => /Thunder Hammer – Melee/.test(n) && c === 10) && cell.kills > 5, JSON.stringify(cell));
    await wctx.close();
  }

  // --- my army, phase by phase (1.104): Intel > By phase, once-per-battle ticks
  if (sec(94)) {
    const pctx = await browser.newContext({ ...devices['Pixel 7'] });
    const pp = await pctx.newPage();
    pp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`phase sheet: ${m.text()}`); });
    pp.on('pageerror', e => consoleErrors.push(`phase sheet: ${e}`));
    await pp.goto(`${BASE}/calc/`);
    await pp.waitForSelector('textarea[data-side="A"]');
    await pp.fill('textarea[data-side="A"]', SW_LIST); await pp.tap('button[data-action="parse"][data-side="A"]');
    await pp.fill('textarea[data-side="B"]', ORK_LIST); await pp.tap('button[data-action="parse"][data-side="B"]');
    await pp.tap('button[data-action="view"][data-value="intel"]');
    await pp.waitForSelector('#intel-mode');
    const txt = async (q) => (await pp.textContent(q)).replace(/\s+/g, ' ').trim();
    const names = (phase, strat = false) => pp.$$eval(`.phase-card[data-phase="${phase}"] ${strat ? 'details' : ':scope > '} .sheet-entry > b`.replace(':scope >  ', ''), els => els.map(e => e.textContent.trim()));
    // the datasheets are the enemy's (as before); the army rule is now on its card
    // the matchup brief: what their list has that you plan around
    const trick = await txt('#brief-tricks');
    check('brief: "Plan around" names the Ork unit with a Torrent weapon and its range', /Torrent in overwatch Meganobz \(.* 6"\)/.test(trick) && /hit automatically \(24\.37\)/.test(trick) && (await pp.locator('#brief-tricks [data-trick]').count()) === 1 && /Plan around \(1\)/.test(await txt('details[data-details="brief-tricks"] > summary')), trick);
    await intoView(pp.locator('#brief-tricks'));
    await pp.screenshot({ path: join(SHOTS, 'calc_74_brief_tricks.png') });
    check('Intel opens on the enemy datasheets, with its army rule', /B · Orks/.test(await txt('.seg button.on[data-action="intel-side"]')) && /Army rule: Waaagh!/.test(await txt('#intel-army-rule > summary')), await txt('#intel-army-rule > summary'));
    await pp.tap('button[data-action="intel-mode"][data-value="phase"]');
    await pp.waitForSelector('#phase-sheet');
    check('"By phase" shows YOUR army first', /A · Space Wolves/.test(await txt('.seg button.on[data-action="intel-side"]')) && /Space Wolves, phase by phase/.test(await txt('#phase-sheet .title')), await txt('#phase-sheet .title'));
    const strip = await pp.$$eval('#phase-strip .chip', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    check('a chip per phase with the number of rules', strip.length === 9 && /^All 52$/.test(strip[0]) && /^Command 6$/.test(strip[2]) && /^Fight 16$/.test(strip[6]) && /^Opp\. turn 17$/.test(strip[7]), strip.join(' | '));
    // once per battle: the three doctrines and the extra Assault doctrine of Assault Mastery; then what the printed
    // datasheets and stratagems limit to once per battle - the Terminators' Teleport Homer ("(Once per battle, per
    // unit)" beside its name), Insane Bravery (15.04 RESTRICTIONS) and New Orders
    const ticks = await pp.$$eval('#once-card .chip.tick', els => els.map(e => e.textContent.trim()));
    check('once per battle: each combat doctrine, plus the additional Assault doctrine from Assault Mastery', ticks.slice(0, 4).join('|') === 'Assault doctrine|Assault doctrine (Assault Mastery)|Devastator doctrine|Tactical doctrine' && /7 of 7/.test(await txt('#once-left')), ticks.join('|'));
    check('once per battle: a printed limit beside an ability\'s name and a stratagem\'s RESTRICTIONS are listed too (Teleport Homer, Insane Bravery, New Orders)',
      ticks.length === 7 && ticks[4] === 'Terminator Assault Squad' && /Teleport Homer/.test(await txt('#once-card')) && /INSANE BRAVERY/.test(await txt('#once-card')) && /NEW ORDERS/.test(await txt('#once-card')), `${ticks.join('|')} :: ${(await txt('#once-card')).slice(0, 300)}`);
    // one phase at a time
    await pp.tap('#phase-strip button[data-value="fight"]');
    await pp.waitForFunction(() => document.querySelectorAll('.phase-card').length === 1);
    const fight = await pp.$$eval('.phase-card[data-phase="fight"] > .sheet-entry > b', els => els.map(e => e.textContent.trim()));
    check('Fight phase: the rules that work after a charge are there, with their units', ['Thunderous Charge', 'Terminatus Assault', 'Full-throttle Assault', 'Into the Fray', 'Legendary Slayers (Saga of the Beastslayer)'].every(n => fight.includes(n)) && /Thunderwolf Cavalry/.test(await txt('.sheet-entry[data-entry="ab:thunderous-charge"]')), fight.join(' | '));
    const fstr = await pp.$$eval('.phase-card[data-phase="fight"] details .sheet-entry > b', els => els.map(e => e.textContent.trim()));
    check('Fight phase stratagems are open when one phase is shown', fstr.includes('EPIC CHALLENGE') && fstr.includes('ARMOUR OF CONTEMPT') && await pp.$eval('.phase-card[data-phase="fight"] details', d => d.open), fstr.join(' | '));
    await pp.screenshot({ path: join(SHOTS, 'calc_71_phase_fight.png') });
    await pp.tap('#phase-strip button[data-value="enemy"]');
    await pp.waitForSelector('.phase-card[data-phase="enemy"]');
    const opp = await pp.$$eval('.phase-card[data-phase="enemy"] details .sheet-entry > b', els => els.map(e => e.textContent.trim()));
    check('the opponent’s turn: reactions in the order of their turn', opp[0] === 'FIRE OVERWATCH' && opp.includes('COUNTEROFFENSIVE') && opp.includes('HEROIC INTERVENTION') && opp.indexOf('FIRE OVERWATCH') < opp.indexOf('SMOKESCREEN') && opp.indexOf('SMOKESCREEN') < opp.indexOf('COUNTEROFFENSIVE'), opp.join(' | '));
    // ticks: used ones are kept with the game, and a new game clears them
    await pp.tap('#phase-strip button[data-value="command"]');
    await pp.waitForSelector('.phase-card[data-phase="command"]');
    check('Command phase: the army rule first, with its ticks in place', (await pp.$$eval('.phase-card[data-phase="command"] > .sheet-entry > b', els => els.map(e => e.textContent.trim())))[0] === 'Combat Doctrines' && (await pp.locator('.phase-card[data-phase="command"] .sheet-entry[data-entry="army:combat-doctrines"] .chip.tick').count()) === 4 && /ASSAULT DOCTRINE: When this unit/.test(await txt('.sheet-entry[data-entry="army:combat-doctrines"] .ruletext')));
    await pp.locator('.phase-card[data-phase="command"] .chip.tick', { hasText: 'Devastator doctrine' }).tap();
    await pp.waitForFunction(() => /6 of 7/.test(document.querySelector('#once-left')?.textContent ?? ''));
    const pressed = await pp.$$eval('#once-card .chip.tick', els => els.map(e => e.getAttribute('aria-pressed')));
    check('a tick marks the doctrine as used, in the list at the top too', pressed.join() === 'false,false,true,false,false,false,false' && (await pp.locator('#once-reset').count()) === 1, pressed.join());
    await pp.evaluate(() => window.scrollTo(0, 0));
    await pp.screenshot({ path: join(SHOTS, 'calc_72_phase_once.png') });
    await pp.reload();
    await pp.waitForSelector('#phase-sheet');
    check('after a reload: still "By phase", the Command phase, and the tick', /6 of 7/.test(await txt('#once-left')) && (await pp.locator('.phase-card').count()) === 1 && (await pp.getAttribute('.phase-card', 'data-phase')) === 'command');
    // the opponent's army: Waaagh! once per battle
    await pp.tap('button[data-action="intel-side"][data-value="B"]');
    await pp.waitForFunction(() => /Orks, phase by phase/.test(document.querySelector('#phase-sheet .title')?.textContent ?? ''));
    check('the enemy army by phase: Waaagh! is once per battle (and the Ammo Runts, as printed)', /Waaagh!/.test(await txt('#once-card')) && /Ammo Runt/.test(await txt('#once-card')) && /(\d+) of \1\b/.test(await txt('#once-left')), `${await txt('#once-left')} :: ${(await txt('#once-card')).slice(0, 240)}`);
    await pp.tap('#phase-strip button[data-value="enemy"]');
    await pp.waitForSelector('.phase-card[data-phase="enemy"]');
    const def = await pp.$$eval('.phase-card[data-phase="enemy"] > .sheet-entry > b', els => els.map(e => e.textContent.trim()));
    check('what protects the Orks when you attack them', ['Arrogant Invulnerability', 'Mobile Fortress', 'Deadly Demise D6', 'Feel No Pain 6+'].every(n => def.includes(n)), def.join(' | '));
    await pp.tap('button[data-action="intel-side"][data-value="A"]');
    await pp.waitForFunction(() => /Space Wolves, phase by phase/.test(document.querySelector('#phase-sheet .title')?.textContent ?? ''));
    // seen from the other side of the table: the Space Wolves list has three things to plan around
    await pp.tap('button[data-action="view"][data-value="setup"]');
    await pp.waitForSelector('button[data-action="mission-me"][data-value="B"]');
    await pp.tap('button[data-action="mission-me"][data-value="B"]');
    await pp.tap('button[data-action="view"][data-value="intel"]');
    await pp.tap('button[data-action="intel-mode"][data-value="units"]');
    await pp.waitForSelector('#brief-tricks');
    const tr2 = await pp.$$eval('#brief-tricks [data-trick]', els => els.map(e => `${e.dataset.trick}: ${e.querySelector('.tiny').textContent.trim()}`));
    check('as the Ork player: Deep Strike, Infiltrators and Scouts of the Space Wolves list', tr2.join(' | ') === 'deepStrike: Logan Grimnar + Ancient in Terminator Armour + Terminator Assault Squad | infiltrators: Scout Squad ×2 | scouts: Scout Squad 6" ×2', tr2.join(' | '));
    await intoView(pp.locator('#brief-tricks'));
    await pp.screenshot({ path: join(SHOTS, 'calc_75_brief_tricks_sw.png') });
    await pp.tap('button[data-action="view"][data-value="setup"]');
    await pp.tap('button[data-action="mission-me"][data-value="A"]');
    await pp.tap('button[data-action="view"][data-value="intel"]');
    await pp.tap('button[data-action="intel-mode"][data-value="phase"]');
    await pp.waitForSelector('#phase-sheet');
    // a new game clears the ticks
    await pp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(pp);
    await pp.waitForSelector('#play-reset');
    await intoView(pp.locator('#play-reset'));
    pp.once('dialog', d => d.accept());
    await pp.tap('#play-reset');
    await pp.tap('button[data-action="view"][data-value="intel"]');
    await pp.waitForSelector('#phase-sheet');
    check('a new game clears the once-per-battle ticks', /7 of 7/.test(await txt('#once-left')) && (await pp.locator('#once-reset').count()) === 0, await txt('#once-left'));
    // table mode keeps the sheet (rules reference), all phases
    await pp.tap('#phase-strip button[data-value="all"]');
    await pp.waitForFunction(() => document.querySelectorAll('.phase-card').length === 8);
    check('all phases: 8 cards, stratagems folded', (await pp.locator('.phase-card').count()) === 8 && !(await pp.$eval('.phase-card[data-phase="fight"] details', d => d.open)));
    await pctx.close();
  }
  // tablet, landscape: the sheet uses the width
  if (sec(14)) {
    const tctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const tp = await tctx.newPage();
    tp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`phase sheet tablet: ${m.text()}`); });
    tp.on('pageerror', e => consoleErrors.push(`phase sheet tablet: ${e}`));
    await tp.goto(`${BASE}/calc/`);
    await tp.waitForSelector('textarea[data-side="A"]');
    await tp.fill('textarea[data-side="A"]', SW_LIST); await tp.tap('button[data-action="parse"][data-side="A"]');
    await tp.tap('button[data-action="view"][data-value="intel"]');
    await tp.tap('button[data-action="intel-mode"][data-value="phase"]');
    await tp.waitForSelector('#phase-sheet');
    check('one army loaded: the sheet works without an opponent', /Space Wolves, phase by phase/.test(await tp.textContent('#phase-sheet .title')) && (await tp.locator('.phase-card').count()) === 8);
    await tp.screenshot({ path: join(SHOTS, 'calc_73_phase_tablet.png') });
    await tctx.close();
  }

  // --- board overlays (1.105): where reserves can arrive, and from how far a hidden unit is seen
  if (sec(99)) {
    const octx = await browser.newContext({ ...devices['Pixel 7'] });
    const op = await octx.newPage();
    op.on('console', m => { if (m.type() === 'error') consoleErrors.push(`board overlays: ${m.text()}`); });
    op.on('pageerror', e => consoleErrors.push(`board overlays: ${e}`));
    await op.goto(`${BASE}/calc/`);
    await op.waitForSelector('textarea[data-side="A"]');
    await op.fill('textarea[data-side="A"]', SW_LIST); await op.tap('button[data-action="parse"][data-side="A"]');
    await op.fill('textarea[data-side="B"]', ORK_LIST); await op.tap('button[data-action="parse"][data-side="B"]');
    await op.tap('button[data-action="view"][data-value="board"]');
    await op.waitForSelector('#board-svg');
    const oTokens = () => op.evaluate(() => window.__calc.board().tokens);
    const oScreen = (x, y) => op.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const oPlace = (tk, x, y) => op.evaluate(([t, px, py]) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[t], { x: px, y: py, rot: 0 }); }, [tk, x, y]);
    const oSelect = async (tk) => {
      await op.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
      const e = await oScreen(43.5, 59.5); await op.mouse.click(e.x, e.y);
      const t = (await oTokens()).find(x => x.tk === tk); const q = await oScreen(t.x, t.y); await op.mouse.click(q.x, q.y);
    };
    const otxt = async (q) => (await op.textContent(q)).replace(/\s+/g, ' ').trim();
    // every Ork unit on the board; of the Space Wolves the Grey Hunters and a Scout Squad (the Terminators stay in reserves)
    for (const n of ['Warboss + Boyz', 'Beastboss', 'Meganobz', 'Flash Gitz', 'Battlewagon']) await op.locator('button[data-action="board-place"][data-side="B"]', { hasText: n }).first().tap();
    await op.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    await op.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Scout Squad (1)' }).tap();
    const toks = await oTokens();
    const sc = toks.filter(t => t.tk.startsWith('A:'))[1];
    check('7 units placed', toks.length === 7, String(toks.length));
    // where the reserves of A (Space Wolves) can arrive
    await op.locator('button[data-action="board-arrive"][data-value="A"]').tap();
    await op.waitForSelector('#board-svg #arrive-layer[data-for="A"]');
    const lay = await op.$eval('#arrive-layer', g => ({ round: g.dataset.round, closed: g.dataset.closed, blocked: Number(g.dataset.blocked), ds: !!g.querySelector('[data-arr="deep-strike"]'), edge: !!g.querySelector('[data-arr="edge"]') }));
    check('overlay for the Space Wolves at Deploy: battle round 2, edge band and Deep Strike area, the Ork zone still closed, 8" around each of the 31 Ork models', lay.round === '2' && lay.closed === '1' && lay.ds && lay.edge && lay.blocked === 31, JSON.stringify(lay));
    const note = await otxt('#board-arrive-note');
    check('the note names the rules and the units still in reserves, Deep Strike marked', /Battle round 2 \(the first round reserves can arrive\)/.test(note) && /wholly within 6" of an edge/.test(note) && /not in B's deployment zone before round 3 \(20\.04\)/.test(note) && /anywhere for a Deep Strike unit \(24\.09\)/.test(note) && /Not on the board in this step: .*Logan Grimnar.*\(Deep Strike\)/.test(note), note);
    // the drawing agrees with the rule: next to an Ork model nothing arrives; far from them a Deep Strike unit does
    const probe = await op.evaluate(async () => {
      const E = await window.__calc.mod('planeval');
      const d = window.__calc.board();
      const ork = d.units.find(u => u.tk.startsWith('B:'));
      const m = ork.models[0], r = 0.63;
      const z = d.arrive.zones;
      // the point of the board farthest from every Ork model, on a 1" grid
      let far = null;
      for (let x = 1; x < 44; x++) for (let y = 1; y < 60; y++) { const dmin = Math.min(...z.blocked.map(b => Math.hypot(x - b.x, y - b.y) - b.r)); if (!far || dmin > far.d) far = { x, y, d: dmin }; }
      return { near: E.canArrive(ork.x + m.dx + 4, ork.y + m.dy, r, z, { deepStrike: true, enemyZone: d.arrive.zone }), far: E.canArrive(far.x, far.y, r, z, { deepStrike: true, enemyZone: d.arrive.zone }), farD: far.d,
        inZone: (() => { const zc = d.arrive.zone; const cx = zc.reduce((s, q) => s + q[0], 0) / zc.length, cy = zc.reduce((s, q) => s + q[1], 0) / zc.length; return { x: cx, y: cy }; })() };
    });
    check('4" from an Ork model: no; the spot farthest from all of them: yes for a Deep Strike unit', probe.near.ok === false && /within 8"/.test(probe.near.why) && probe.far.ok === true && probe.farD > 0, JSON.stringify(probe));
    await op.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    await op.screenshot({ path: join(SHOTS, 'calc_76_board_arrive.png') });
    // three turns on: round 3, the enemy deployment zone opens to units without Deep Strike
    for (let i = 0; i < 3; i++) await op.locator('button[data-action="board-step-add"]').tap();
    await op.waitForFunction(() => document.querySelector('#arrive-layer')?.dataset.round === '3');
    check('Turn 3: battle round 3, the enemy deployment zone is open', (await op.getAttribute('#arrive-layer', 'data-closed')) === '0' && !/before round 3/.test(await otxt('#board-arrive-note')), await otxt('#board-arrive-note'));
    // the Orks have no Deep Strike unit and are all on the board
    await op.locator('button[data-action="board-arrive"][data-value="B"]').tap();
    await op.waitForSelector('#board-svg #arrive-layer[data-for="B"]');
    const noteB = await otxt('#board-arrive-note');
    check('for the Orks: edge band only, and the note says why', (await op.locator('#arrive-layer [data-arr="deep-strike"]').count()) === 0 && (await op.locator('#arrive-layer [data-arr="edge"]').count()) === 1 && /B has no Deep Strike unit/.test(noteB) && /All of B's units are on the board in this step/.test(noteB), noteB);
    await op.locator('button[data-action="board-arrive"][data-value="off"]').tap();
    await op.waitForFunction(() => !document.querySelector('#arrive-layer'));
    check('Off removes the overlay', (await op.locator('#board-arrive-note').count()) === 0);
    // from how far a unit that can be Hidden is seen: the Scouts in a terrain area with a light or dense feature
    const hide = await op.evaluate(async (tk) => {
      const S = await window.__calc.mod('sight');
      const B = await window.__calc.mod('board');
      const { LAYOUTS } = await window.__calc.mod('terrain-11e');
      const d = window.__calc.board();
      const l = LAYOUTS.find(x => x.id === d.layout);
      const u = d.units.find(x => x.tk === tk);
      for (const a of l.pieces.filter(p => p.cls === 'area')) {
        const cx = a.poly.reduce((s, q) => s + q[0], 0) / a.poly.length, cy = a.poly.reduce((s, q) => s + q[1], 0) / a.poly.length;
        for (const per of [5, 3, 2, 1]) {
          const cand = { x: cx, y: cy, keywords: u.keywords, models: B.coherentFormation([{ count: u.models.length, fp: u.models[0].fp }], { perRow: per, keepRows: true }) };
          if (S.canHide(cand, l.pieces)) return { x: cx, y: cy, per };
        }
      }
      return null;
    }, sc.tk);
    await oPlace(sc.tk, hide.x, hide.y);
    await op.evaluate(([t, per]) => { const p = window.__calc.board().plan; p.steps[p.cur].tokens[t].per = per; }, [sc.tk, hide.per]);
    await oSelect(sc.tk);
    await op.waitForSelector('#board-panel button[data-action="board-ring"][data-k="detect"]');
    check('a unit that can be Hidden offers its detection ring', /Seen only within 15" while Hidden/.test(await otxt('#board-panel button[data-action="board-ring"][data-k="detect"]')));
    await op.locator('#board-panel button[data-action="board-ring"][data-k="detect"]').tap();
    await op.waitForSelector('#board-svg [data-ring="detect"]');
    const ring = await op.$eval('#board-svg [data-ring="detect"]', g => ({ r: g.dataset.r, n: g.querySelectorAll('circle').length, radius: Number(g.querySelector('circle').getAttribute('r')) }));
    const scBase = await op.evaluate((tk) => window.__calc.board().units.find(x => x.tk === tk).models[0].fp.r, sc.tk);
    check('the ring is drawn 15" from the base of every model of the unit', ring.r === '15' && ring.n === 5 && Math.abs(ring.radius - (15 + scBase)) < 0.01, JSON.stringify({ ...ring, base: scBase }));
    await op.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    await op.screenshot({ path: join(SHOTS, 'calc_77_board_detect.png') });
    // the Grey Hunters in the open have no such ring
    const ghTk = toks.filter(t => t.tk.startsWith('A:'))[0].tk;
    await oPlace(ghTk, 22, 30);
    await oSelect(ghTk);
    await op.waitForSelector('#board-panel');
    const canHideGh = await op.evaluate(async (tk) => { const S = await window.__calc.mod('sight'); const { LAYOUTS } = await window.__calc.mod('terrain-11e'); const d = window.__calc.board(); const u = d.units.find(x => x.tk === tk); return S.canHide(u, LAYOUTS.find(x => x.id === d.layout).pieces); }, ghTk);
    check('a unit that cannot be Hidden where it stands has no detection ring', canHideGh || (await op.locator('#board-panel button[data-action="board-ring"][data-k="detect"]').count()) === 0, `canHide=${canHideGh}`);
    await octx.close();
  }

  // --- going first / going second (1.105): two versions of a board plan from one deployment
  if (sec(70)) {
    const sctx = await browser.newContext({ ...devices['Pixel 7'] });
    const sp = await sctx.newPage();
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`plan versions: ${m.text()}`); });
    sp.on('pageerror', e => consoleErrors.push(`plan versions: ${e}`));
    await sp.goto(`${BASE}/calc/`);
    await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.tap('button[data-action="parse"][data-side="B"]');
    await sp.tap('button[data-action="view"][data-value="board"]');
    await sp.waitForSelector('#board-svg');
    const stxt = async (q) => (await sp.textContent(q)).replace(/\s+/g, ' ').trim();
    for (const n of ['Grey Hunters', 'Thunderwolf Cavalry (1)', 'Scout Squad (1)']) await sp.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).tap();
    for (const n of ['Warboss + Boyz', 'Meganobz', 'Flash Gitz']) await sp.locator('button[data-action="board-place"][data-side="B"]', { hasText: n }).first().tap();
    await sp.locator('button[data-action="board-step-add"]').tap();          // Turn 1
    await sp.locator('button[data-action="board-step"][data-i="0"]').tap();  // back to Deploy
    // one tap: this plan is the going-first version, a copy is the going-second version
    await intoView(sp.locator('#board-plan-split'));
    await sp.locator('#board-plan-split').tap();
    await sp.waitForSelector('#board-split-note');
    const chips = await sp.$$eval('#board-variants button[data-action="board-plan-pick"]', els => els.map(e => `${e.textContent.trim()}${e.classList.contains('on') ? '*' : ''}`));
    check('the plan is split into "Going first" (kept on screen) and "Going second"', chips.join('|') === 'Going first*|Going second' && (await sp.locator('#board-plan-split').count()) === 0, chips.join('|'));
    check('both versions start from the same deployment, and the note says why', (await sp.getAttribute('#board-split-note', 'data-same')) === '1' && /you deploy before the roll-off for the first turn/.test(await stxt('#board-split-note')), await stxt('#board-split-note'));
    // the going-second version: move a unit in its Deploy step -> the deployments differ -> one tap makes them the same
    await sp.locator('#board-variants button[data-action="board-plan-pick"][data-i="1"]').tap();
    const moved = await sp.evaluate(() => { const p = window.__calc.board().plan; const tk = Object.keys(p.steps[0].tokens).find(k => k.startsWith('A:')); p.steps[0].tokens[tk].x += 3; return { tk, x: p.steps[0].tokens[tk].x }; });
    await sp.locator('button[data-action="board-step"][data-i="0"]').tap();
    await sp.waitForSelector('#board-split-note[data-same="0"]');
    check('a different deployment in the second version is flagged', /⚠ The deployment differs/.test(await stxt('#board-split-note')) && (await sp.locator('#board-plan-sync').count()) === 1, await stxt('#board-split-note'));
    await intoView(sp.locator('#board-split-note'));
    await sp.screenshot({ path: join(SHOTS, 'calc_78_plan_versions.png') });
    await sp.locator('#board-plan-sync').tap();
    await sp.waitForSelector('#board-split-note[data-same="1"]');
    await sp.locator('#board-variants button[data-action="board-plan-pick"][data-i="0"]').tap();
    const firstX = await sp.evaluate((tk) => window.__calc.board().plan.steps[0].tokens[tk].x, moved.tk);
    check('"Use this deployment in both" copies it to the going-first version', Math.abs(firstX - moved.x) < 1e-9, `${firstX} vs ${moved.x}`);
    // Turn 1 differs: going second, the Thunderwolves hold back 6"
    await sp.locator('#board-variants button[data-action="board-plan-pick"][data-i="1"]').tap();
    await sp.locator('button[data-action="board-step"][data-i="1"]').tap();
    await sp.evaluate(() => { const p = window.__calc.board().plan; for (const [k, t] of Object.entries(p.steps[1].tokens)) if (k.startsWith('A:')) t.y = Math.max(3, t.y - 2); });
    await sp.locator('button[data-action="board-step"][data-i="1"]').tap();
    // Mission: each version is forecast with its own first turn, and the roll-off row is their average
    await sp.tap('button[data-action="view"][data-value="setup"]');
    await sp.tap('button[data-action="view"][data-value="forecast"]');
    await sp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.pairsReady && (m.compare?.length ?? 0) >= 3; }, null, { timeout: 180000 });
    await sp.waitForSelector('#fc-compare tr[data-when="second"]');
    const cmp = await sp.evaluate(() => {
      const m = window.__calc.mission();
      const row = (w) => { const tr = document.querySelector(`#fc-compare tr[data-when="${w}"]`); return { text: tr.textContent.replace(/\s+/g, ' ').trim(), key: tr.dataset.plan }; };
      const win = (key) => m.compare.find(c => c.key === key).result.pWinA;
      const f = row('first'), s = row('second');
      return { f, s, wf: win(f.key), ws: win(s.key), roll: Number(document.querySelector('#fc-rolloff').dataset.win), rollText: document.querySelector('#fc-rolloff').textContent.replace(/\s+/g, ' ').trim(), note: document.querySelector('#fc-rolloff-note').textContent };
    });
    check('"Your plans compared" marks each version with its first turn', /Board: Going first · you go first/.test(cmp.f.text) && /Board: Going second · you go second/.test(cmp.s.text), JSON.stringify([cmp.f.text, cmp.s.text]));
    check('the roll-off row is the average of the two versions', Math.abs(cmp.roll - (cmp.wf + cmp.ws) / 2) < 1e-4 && /Roll-off: half your games each way/.test(cmp.rollText) && /winner of the roll-off takes the first turn/.test(cmp.note), JSON.stringify(cmp));
    // with the going-first version as the source of the forecast, the forecast has me take the first turn
    await intoView(sp.locator('button[data-action="mission-source"][data-value="0"]'));
    await sp.locator('button[data-action="mission-source"][data-value="0"]').tap();
    await sp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.params?.first === 'A'; }, null, { timeout: 120000 });
    check('forecast from the going-first version: I take the first turn, and the page says so', /your going first version: the forecast has you take the first turn/.test(await stxt('#fc-first-tag')) && (await sp.locator('#fc-first').count()) === 0, await stxt('#fc-first-tag'));
    await sp.locator('button[data-action="mission-source"][data-value="1"]').tap();
    await sp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.params?.first === 'B'; }, null, { timeout: 120000 });
    check('forecast from the going-second version: the opponent takes the first turn', /your going second version: the forecast has your opponent take the first turn/.test(await stxt('#fc-first-tag')));
    await intoView(sp.locator('#fc-compare'));
    await sp.screenshot({ path: join(SHOTS, 'calc_79_plan_versions_forecast.png') });
    // once the first turn is known (set on Set-up), it wins over the label of the plan
    await sp.tap('button[data-action="view"][data-value="setup"]');
    await sp.locator('button[data-action="mission-first"][data-value="A"]').first().tap();
    await sp.tap('button[data-action="view"][data-value="forecast"]');
    await sp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.first === 'A' && m.params?.first === 'A' && (m.compare?.length ?? 0) >= 3; }, null, { timeout: 120000 });
    check('first turn known (A): no roll-off row, the versions keep a plain label', (await sp.locator('#fc-rolloff').count()) === 0 && /made for going second/.test(await stxt('#fc-compare tr[data-when="second"]')) && (await sp.locator('#fc-first-tag').count()) === 0, await stxt('#fc-compare'));
    await sctx.close();
  }

  // --- event aids (1.106): layout cycle, each round's result, 15VP per round, Fixed cards, the chess clock pause
  if (sec(111)) {
    const ectx = await browser.newContext({ ...devices['Pixel 7'] });
    const ep = await ectx.newPage();
    ep.on('console', m => { if (m.type() === 'error') consoleErrors.push(`event aids: ${m.text()}`); });
    ep.on('pageerror', e => consoleErrors.push(`event aids: ${e}`));
    const dialogs = [];
    let answer = true;
    ep.on('dialog', d => { dialogs.push(d.message()); if (answer) d.accept(); else d.dismiss(); });
    await ep.goto(`${BASE}/calc/`);
    await ep.waitForSelector('textarea[data-side="A"]');
    await ep.fill('textarea[data-side="A"]', SW_LIST); await ep.tap('button[data-action="parse"][data-side="A"]');
    const etxt = async (q) => (await ep.textContent(q)).replace(/\s+/g, ' ').trim();
    const mission = () => ep.evaluate(() => window.__calc.mission());
    await ep.locator('#event-card > summary').tap();
    const letters = await ep.$$eval('#event-rounds .event-round', rows => rows.map(r => r.querySelector('button[data-action="event-layout"].on').textContent.trim()).join(''));
    check('a new event starts on layouts A, B, C, A, B (the cycle of GW events)', letters === 'ABCAB', letters);
    await ep.tap('button[data-action="event-round-add"]');
    check('a sixth round continues the cycle with C', (await ep.$eval('#event-rounds [data-round="6"] button[data-action="event-layout"].on', b => b.textContent.trim())) === 'C');
    await ep.tap('button[data-action="event-round-del"]');
    // two opponents: the Orks in round 1, the same Ork list again in round 2 (a result needs a game, not a new list)
    await ep.fill('#event-paste', ORK_LIST);
    await ep.tap('button[data-action="event-add"]');
    const oid = await ep.evaluate(() => String(window.__calc.event().roster.find(r => /Waaagh/.test(r.name)).id));
    await ep.selectOption('#event-rounds [data-round="1"] select[data-input="event-opp"]', oid);
    await ep.selectOption('#event-rounds [data-round="2"] select[data-input="event-opp"]', oid);
    await ep.tap('#event-rounds [data-round="1"] button[data-action="event-start"]');
    await ep.waitForSelector('#brief');
    // Fixed Missions for me: Assassination and Bring It Down
    await ep.tap('button[data-action="view"][data-value="setup"]');
    await ep.tap('button[data-action="view"][data-value="forecast"]');
    await ep.waitForSelector('details[data-details="mission-assume"] > summary');
    await ep.locator('details[data-details="mission-assume"] > summary').tap();
    await ep.locator('.seg[data-side="A"] button[data-action="mission-mode"][data-value="fixed"]').tap();
    const picked = await ep.evaluate(() => window.__calc.state.mission.modes.A.fixed);
    for (const id of picked) if (!['assassination', 'bring-it-down'].includes(id)) await ep.locator(`button[data-action="mission-fixed"][data-side="A"][data-id="${id}"]`).tap();
    for (const id of ['assassination', 'bring-it-down']) if (!(await ep.evaluate((x) => window.__calc.state.mission.modes.A.fixed.includes(x), id))) await ep.locator(`button[data-action="mission-fixed"][data-side="A"][data-id="${id}"]`).tap();
    check('Fixed Missions chosen for A: Assassination and Bring It Down', (await ep.evaluate(() => window.__calc.state.mission.modes.A.fixed.slice().sort().join())) === 'assassination,bring-it-down');
    await toScore(ep);
    await ep.waitForSelector('#fixed-A [data-fixed="assassination"]');
    const fx0 = await etxt('#fixed-A');
    check('Play: the two Fixed cards stay on the table, with what each pays at a time', /Assassination 0 of 20 VP \+3\+4 −1/.test(fx0) && /Bring It Down 0 of 20 VP \+4 −1/.test(fx0), fx0);
    await ep.locator('#fixed-A [data-fixed="assassination"] button[data-vp="4"]').tap();
    let g = (await mission()).game;
    check('a tap adds the VP to the card and to the secondary VP', g.A.fixedVp.assassination === 4 && g.A.secondary === 4 && /4 of 20 VP/.test(await etxt('#fixed-A [data-fixed-vp="assassination"]')) && (await etxt('#play-total-A')) === '14', JSON.stringify(g.A));
    for (let i = 0; i < 5; i++) await ep.locator('#fixed-A [data-fixed="assassination"] button[data-vp="4"]').tap({ force: true });
    g = (await mission()).game;
    check('a Fixed card stops at 20VP: the buttons close and the sixth tap adds nothing', g.A.fixedVp.assassination === 20 && g.A.secondary === 20 && /20 of 20 VP · full/.test(await etxt('#fixed-A [data-fixed-vp="assassination"]')) && await ep.locator('#fixed-A [data-fixed="assassination"] button[data-vp="4"]').isDisabled(), JSON.stringify(g.A));
    await ep.locator('#fixed-A [data-fixed="assassination"] button[data-vp="-1"]').tap();
    g = (await mission()).game;
    check('−1 takes a mistake back', g.A.fixedVp.assassination === 19 && g.A.secondary === 19);
    await intoView(ep.locator('#fixed-A'));
    await ep.screenshot({ path: join(SHOTS, 'calc_80_fixed_cards.png') });
    // 15VP per battle round: 19 secondary VP in round 1 is over the limit
    const cap = await etxt('#play-cap-warn');
    check('more than 15 secondary VP in a battle round is flagged, with how many do not count', /A has 19 secondary VP in battle round 1: the limit is 15 per battle round, so 4 of them do not count/.test(cap), cap);
    // typed into the box: the warning follows without the page being redrawn
    await ep.fill('input[data-input="mission-score"][data-side="B"][data-k="primary"]', '16');
    await ep.locator('input[data-input="mission-score"][data-side="B"][data-k="primary"]').blur();
    await ep.waitForSelector('#play-cap-warn [data-cap="B:1:primary"]');
    check('a typed score over the limit is flagged too', /B has 16 primary VP in battle round 1.*so 1 of them do not count/.test(await etxt('#play-cap-warn [data-cap="B:1:primary"]')));
    await ep.fill('input[data-input="mission-score"][data-side="B"][data-k="primary"]', '15');
    await ep.locator('input[data-input="mission-score"][data-side="B"][data-k="primary"]').blur();
    await ep.waitForFunction(() => !document.querySelector('#play-cap-warn [data-cap="B:1:primary"]'));
    check('15 is the limit, not over it', (await ep.locator('#play-cap-warn [data-cap]').count()) === 1);
    await ep.evaluate(() => window.scrollTo(0, 0));
    await ep.screenshot({ path: join(SHOTS, 'calc_81_cap_warning.png') });
    // the chess clock: the pause is locked
    await intoView(ep.locator('button[data-action="mission-clock-mode"][data-value="chess"]'));
    await ep.locator('button[data-action="mission-clock-mode"][data-value="chess"]').tap();
    await ep.locator('button.clock-tile[data-side="A"]').tap();
    check('the chess clock starts with the pause locked', (await mission()).clock.running === 'A' && /🔒 Pause \(referee\)/.test(await etxt('#chess-pause')) && (await ep.getAttribute('#chess-lock', 'aria-pressed')) === 'true' && /only a referee may pause the clock \(UKTC\)/.test(await etxt('#chess-note')));
    await ep.locator('button.clock-tile[data-side="A"]').tap();
    check('a tap on the running clock does not pause it', (await mission()).clock.running === 'A');
    await ep.locator('button.clock-tile[data-side="B"]').tap();
    check('a tap on the other player passes the clock', (await mission()).clock.running === 'B');
    answer = false; dialogs.length = 0;
    await ep.locator('#chess-pause').tap();
    check('Pause asks first, and "Cancel" leaves the clock running', dialogs.length === 1 && /only a referee may pause it \(UKTC\)/.test(dialogs[0]) && (await mission()).clock.running === 'B', dialogs.join(' | '));
    answer = true;
    await ep.locator('#chess-pause').tap();
    check('the referee pauses it: "OK" stops the clock', (await mission()).clock.running == null);
    await intoView(ep.locator('#play-clock'));
    await ep.screenshot({ path: join(SHOTS, 'calc_82_chess_lock.png') });
    await ep.locator('#chess-lock').tap();
    await ep.locator('button.clock-tile[data-side="A"]').tap();
    await ep.locator('button.clock-tile[data-side="A"]').tap();
    check('with the lock off, a tap on the running clock pauses it as before', (await mission()).clock.running == null && (await etxt('#chess-pause')) === 'Pause' && /A tap on the running clock pauses it/.test(await etxt('#chess-note')));
    // results of the event: round 1 ends 29 - 25 (19 + 10 Battle Ready against 15 + 10); starting round 2 keeps it
    await ep.tap('button[data-action="view"][data-value="armies"]');
    await ep.waitForSelector('#event-rounds');
    check('the round in play offers its score from the Play view', /From Play: 29 – 25/.test(await etxt('#event-take-1')));
    dialogs.length = 0;
    await ep.tap('#event-rounds [data-round="2"] button[data-action="event-start"]');
    await ep.waitForSelector('#brief');
    check('starting round 2 says that the score of round 1 is kept', dialogs.length === 1 && /its score is kept as the result of round 1/.test(dialogs[0]), dialogs.join(' | '));
    await ep.tap('button[data-action="view"][data-value="armies"]');
    await ep.waitForSelector('#event-rounds');
    const r1 = await ep.evaluate(() => window.__calc.event().rounds[0].score);
    check('round 1 has its result (29 - 25, a win) and the record counts it', r1.me === 29 && r1.opp === 25 && /Win/.test(await etxt('#event-rounds [data-round="1"] [data-result="0"]')) && /Record: 1 win · 0 losses · 29 VP for, 25 against \(1 game\)/.test(await etxt('#event-record')) && /round 2 · 1–0/.test(await etxt('#event-card > summary')), `${JSON.stringify(r1)} | ${await etxt('#event-record')} | ${await etxt('#event-card > summary')}`);
    // round 2 by hand: 61 - 74
    await ep.fill('#event-rounds [data-round="2"] input[data-k="me"]', '61');
    await ep.locator('#event-rounds [data-round="2"] input[data-k="me"]').blur();
    await ep.fill('#event-rounds [data-round="2"] input[data-k="opp"]', '74');
    await ep.locator('#event-rounds [data-round="2"] input[data-k="opp"]').blur();
    await ep.waitForFunction(() => /2 games/.test(document.getElementById('event-record')?.textContent ?? ''));
    check('a typed result: loss, and the record adds up', /Loss/.test(await etxt('#event-rounds [data-round="2"] [data-result="1"]')) && /Record: 1 win · 1 loss · 90 VP for, 99 against \(2 games\)/.test(await etxt('#event-record')), await etxt('#event-record'));
    await intoView(ep.locator('#event-rounds'));
    await ep.screenshot({ path: join(SHOTS, 'calc_83_event_results.png') });
    await ep.reload();
    await ep.waitForSelector('#event-card');
    check('the results are kept over a reload', (await ep.evaluate(() => JSON.stringify(window.__calc.event().rounds.slice(0, 2).map(r => r.score)))) === '[{"me":29,"opp":25},{"me":61,"opp":74}]');
    await ectx.close();
  }
  // an event saved by an older version (every round on Layout A, never used) gets the cycle once; one in use is left alone
  if (sec(13)) {
    const mctx = await browser.newContext({ ...devices['Pixel 7'] });
    const mp = await mctx.newPage();
    mp.on('pageerror', e => consoleErrors.push(`event migration: ${e}`));
    await mp.addInitScript(() => { if (!localStorage.getItem('w40k_calc_event_v1')) localStorage.setItem('w40k_calc_event_v1', JSON.stringify({ name: 'Old', rounds: [1, 2, 3, 4, 5].map(() => ({ layout: 1, opp: null })), round: null, open: false })); });
    await mp.goto(`${BASE}/calc/`);
    await mp.waitForSelector('#event-card');
    check('an untouched event from an older version moves to A, B, C, A, B', (await mp.evaluate(() => window.__calc.event().rounds.map(r => r.layout).join(''))) === '12312');
    await mp.evaluate(() => localStorage.setItem('w40k_calc_event_v1', JSON.stringify({ name: 'Used', rounds: [{ layout: 1, opp: 5 }, { layout: 1, opp: null }, { layout: 1, opp: null }], round: 1, open: false })));
    await mp.reload();
    await mp.waitForSelector('#event-card');
    check('an event that is in use keeps the layouts it has', (await mp.evaluate(() => window.__calc.event().rounds.map(r => r.layout).join(''))) === '111');
    await mctx.close();
  }

  // --- ease of use (1.107): the Play view runs a light forecast, rotation, legibility, rules in force
  const AGG_LIST = `Update Test (500 points)

Space Marines
Ultramarines
Gladius Task Force (1 Detachment Points)
Take and Hold
Incursion (1000 points)

BATTLELINE

Intercessor Squad (80 points)
  • 1x Intercessor Sergeant
    • 1x Bolt Pistol
      1x Bolt Rifle
  • 4x Intercessor
    • 4x Bolt Pistol
      4x Bolt Rifle

OTHER DATASHEETS

Aggressor Squad (95 points)
  • 1x Aggressor Sergeant
    • 1x Auto Boltstorm Gauntlets
      1x Fragstorm Grenade Launcher
      1x Twin Power Fists
  • 2x Aggressor
    • 2x Auto Boltstorm Gauntlets
      2x Fragstorm Grenade Launcher
      2x Twin Power Fists
`;
  if (sec(59)) {
    const zctx = await browser.newContext({ ...devices['Pixel 7'] });
    const zp = await zctx.newPage();
    zp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`ease of use: ${m.text()}`); });
    zp.on('pageerror', e => consoleErrors.push(`ease of use: ${e}`));
    await zp.goto(`${BASE}/calc/`);
    await zp.waitForSelector('textarea[data-side="A"]');
    await zp.fill('textarea[data-side="A"]', SW_LIST); await zp.tap('button[data-action="parse"][data-side="A"]');
    await zp.fill('textarea[data-side="B"]', ORK_LIST); await zp.tap('button[data-action="parse"][data-side="B"]');
    const ztxt = async (q) => (await zp.textContent(q)).replace(/\s+/g, ' ').trim();
    const mission = () => zp.evaluate(() => { const m = window.__calc.mission(); return { trials: m.result?.trials, busy: m.busy, levers: m.levers?.length ?? 0, compare: m.compare?.length ?? 0, primary: m.game.A.primary }; });
    // rules in force, today (before the announced update)
    const line = await ztxt('#rules-line');
    check('Armies: the rules-in-force line says what the rules were checked against, the data release and the next change',
      /Rules in force\. Checked on 20 Nov 2026 against the core rules and rules appendix, Event Companion v1\.3, the GW Grand Tournament pack 2026 and UKTC policies/.test(line) && /newest release \(40kdc 1\.5\.1, 13 Nov 2026\)/.test(line)
      && /World Championships rules updates, November 2026 \(UKTC events use it\): 5 of its 8 weapon changes are not in the numbers/.test(line) && (new Date() < new Date(2026, 11, 7)
        ? /Next rules change: the quarterly balance update, the week beginning 7 December 2026 \(Warhammer Community, 29 Oct 2026\)/.test(line) && (await zp.locator('#rules-due').count()) === 0
        // from the week of the update: its points are in the app (MFM v1.7), its rules changes are not checked
        : /⚠ The quarterly balance update came out on 9 December 2026: its points are in the app \(Games Workshop Munitorum Field Manual v1\.7\)\. Its rules changes \(errata, FAQs, datasheet changes\) were not checked against the app/.test(line) && (await zp.locator('#rules-due[data-points-in="1"]').count()) === 1), line);
    await intoView(zp.locator('#rules-line'));
    await zp.screenshot({ path: join(SHOTS, 'calc_84_rules_in_force.png') });
    // the installed app may turn with the device
    const manifest = await (await zp.request.get(`${BASE}/calc/manifest.webmanifest`)).json();
    check('the app manifest no longer locks the screen to portrait', manifest.orientation === 'any', manifest.orientation);
    // Mission: a full run on Plan, a light run after a tap on Play
    await zp.tap('button[data-action="view"][data-value="setup"]');
    await zp.tap('button[data-action="view"][data-value="forecast"]');
    await zp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.pairsReady && m.levers?.length >= 4; }, null, { timeout: 180000 });
    const full = await mission();
    check('Forecast: the full forecast (4,000 games, what-ifs, plan comparison)', full.trials === 4000 && full.levers >= 4 && full.compare >= 1, JSON.stringify(full));
    // (quiet first: a run still on its way from the page settling is not a run started by opening Play)
    await zp.waitForTimeout(1500);
    await zp.waitForFunction(() => !window.__calc.mission().busy, null, { timeout: 60000 });
    await toScore(zp);
    await zp.waitForSelector('#play-bar');
    await zp.waitForTimeout(700);
    const same = await mission();
    check('opening Play does not run the forecast again: the full one is still good', same.trials === 4000 && !same.busy, JSON.stringify(same));
    await zp.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
    await zp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.game.A.primary === 5 && m.result.trials === 1000; }, null, { timeout: 120000 });
    const lite = await mission();
    // (1.194.0) the forecast from here is the Coach card's 📈 From here tab on the table
    await toTable(zp); await coachTab(zp, 'here');
    check('a tap on Play runs the light forecast (1,000 games, no what-ifs worked out)', lite.trials === 1000 && lite.levers === full.levers && /1,000 simulated games/.test(await ztxt('#board-coach #mission-forecast')), JSON.stringify(lite));
    await coachTab(zp, 'mine'); await toScore(zp);
    // the controls on Play: nothing under 36 px
    const small = await zp.evaluate(() => [...document.querySelectorAll('#tracker-sheet button, #tracker-sheet input, #tracker-sheet select, #tracker-sheet summary, #game-bar button')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && Math.min(r.width, r.height) < 35.5; }).map(e => `${e.tagName}.${e.className}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`));
    check('Play: every control is at least 36 px wide and high', small.length === 0, small.slice(0, 8).join(' | '));
    await zp.evaluate(() => window.scrollTo(0, 0));
    await zp.screenshot({ path: join(SHOTS, 'calc_85_play_controls.png') });
    // back on Plan the what-ifs are worked out again for the new score
    await zp.tap('button[data-action="view"][data-value="forecast"]');
    await zp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.result.trials === 4000; }, null, { timeout: 180000 });
    check('back on Forecast: the full forecast for the new score', (await mission()).trials === 4000);
    // the rule that lets a unit arrive a round early is in the overlay's note
    await zp.tap('button[data-action="view"][data-value="board"]');
    await zp.waitForSelector('#board-svg');
    await intoView(zp.locator('button[data-action="board-arrive"][data-value="A"]'));
    await zp.locator('button[data-action="board-arrive"][data-value="A"]').tap();
    await zp.waitForSelector('#board-arrive-early');
    check('Board: the reserves overlay names High King of Fenris (one unit a turn arrives a battle round early)', /High King of Fenris \(Logan Grimnar\): one unit a turn arrives as if the battle round were one higher, so it can come in battle round 1/.test(await ztxt('#board-arrive-early')), await ztxt('#board-arrive-early'));
    // the ruling of the November update on Combat Doctrines, in the phase sheet
    await zp.tap('button[data-action="view"][data-value="intel"]');
    await zp.tap('button[data-action="intel-mode"][data-value="phase"]');
    await zp.waitForSelector('#phase-sheet');
    await zp.tap('#phase-strip button[data-value="command"]');
    await zp.waitForSelector('[data-ruling="army:combat-doctrines"]');
    check('By phase: Combat Doctrines carries the ruling of the November update', /Nov 2026 update \(UKTC events use it\): A doctrine made active for one unit by Strategic Acumen/.test(await ztxt('[data-ruling="army:combat-doctrines"]')));
    await zctx.close();
  }
  // light theme, and a date after the announced update: readable grey text, and the warning that the rules may be behind
  if (sec(40)) {
    const lctx = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'light' });
    const lp = await lctx.newPage();
    lp.on('pageerror', e => consoleErrors.push(`ease of use (light): ${e}`));
    await lp.addInitScript(() => {
      const Real = Date, shift = new Real(2026, 11, 9, 12).getTime() - Real.now();
      globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); } static now() { return Real.now() + shift; } };
    });
    await lp.goto(`${BASE}/calc/`);
    await lp.waitForSelector('textarea[data-side="A"]');
    await lp.fill('textarea[data-side="A"]', AGG_LIST); await lp.tap('button[data-action="parse"][data-side="A"]');
    await lp.fill('textarea[data-side="B"]', ORK_LIST); await lp.tap('button[data-action="parse"][data-side="B"]');
    const ltxt = async (q) => (await lp.textContent(q)).replace(/\s+/g, ' ').trim();
    check('after 7 December: the rules line says the December points are in and its rules were not checked', (await lp.getAttribute('#rules-line', 'data-due')) === '1' && (await lp.getAttribute('#rules-due', 'data-points-in')) === '1' && /came out on 9 December 2026: its points are in the app \(Games Workshop Munitorum Field Manual v1\.7\)\. Its rules changes .* were not checked against the app/.test(await ltxt('#rules-due')) && (await lp.locator('#rules-next').count()) === 0, await ltxt('#rules-line'));
    check('a list with a datasheet the November update changes says so under the list', /Nov 2026 update \(UKTC events use it\), not in the numbers: Aggressor Squad \(Auto boltstorm gauntlets: remove \[CLOSE-QUARTERS\]\)/.test(await ltxt('#update-A')), await ltxt('#data-A'));
    await intoView(lp.locator('#rules-line'));
    await lp.screenshot({ path: join(SHOTS, 'calc_86_rules_due_light.png') });
    await lp.tap('button[data-action="view"][data-value="intel"]');
    await lp.tap('button[data-action="intel-side"][data-value="A"]');
    await lp.waitForSelector('.intel-unit');
    await lp.locator('.intel-unit', { hasText: 'Aggressor Squad' }).locator('summary').first().tap();
    check('Intel: the datasheet carries the note', /⚠ Nov 2026 update \(UKTC events use it\): Auto boltstorm gauntlets: remove \[CLOSE-QUARTERS\] — not in the numbers here/.test(await ltxt('.update-note')), await ltxt('.update-note'));
    // grey text against what is behind it, light theme
    const low = await lp.evaluate(() => {
      const lum = (c) => { const [r, g, b] = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const parse = (s) => { const m = /rgba?\(([^)]+)\)/.exec(s); if (!m) return null; const a = m[1].split(/[,\s/]+/).map(Number); return { rgb: a.slice(0, 3), a: a[3] ?? 1 }; };
      const bgOf = (el) => { let base = [255, 255, 255]; const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e); for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) base = c.rgb.map((v, i) => v * c.a + base[i] * (1 - c.a)); } return base; };
      const out = [];
      for (const el of document.querySelectorAll('#app *')) {
        if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        const cs = getComputedStyle(el); const fg = parse(cs.color); if (!fg || el.closest('button:disabled')) continue;
        const bg = bgOf(el), f = fg.rgb.map((v, i) => v * fg.a + bg[i] * (1 - fg.a));
        const L1 = lum(f), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        if (ratio < 4.5) out.push(`${ratio.toFixed(2)} ${el.className || el.tagName} "${el.textContent.trim().slice(0, 20)}"`);
      }
      return out;
    });
    check('light theme, Intel: no text under 4.5:1 contrast', low.length === 0, low.slice(0, 6).join(' | '));
    await lctx.close();
  }

  // --- saved games (1.108): save the game on the tracker, play another, load the first one back
  if (sec(99)) {
    const { readFileSync } = await import('fs');
    const CUST = readFileSync(join(here, '..', 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8');
    const gctx = await browser.newContext({ ...devices['Pixel 7'] });
    const gp = await gctx.newPage();
    gp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`saved games: ${m.text()}`); });
    gp.on('pageerror', e => consoleErrors.push(`saved games: ${e}`));
    const dialogs = [];
    gp.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await gp.goto(`${BASE}/calc/`);
    await gp.waitForSelector('textarea[data-side="A"]');
    const gtxt = async (q) => (await gp.textContent(q)).replace(/\s+/g, ' ').trim();
    const mission = () => gp.evaluate(() => { const s = window.__calc.state; const g = s.mission.game; return { savedId: s.mission.savedId ?? null, round: g.round, next: g.next, A: { p: g.A.primary, s: g.A.secondary, cp: g.A.cp, hand: g.A.hand }, B: { p: g.B.primary, cp: g.B.cp }, over: !!g.over, clock: s.mission.clock, lists: [s.armies.A?.faction, s.armies.B?.faction], games: s.games.map(x => x.name) }; });
    await gp.fill('textarea[data-side="A"]', SW_LIST); await gp.tap('button[data-action="parse"][data-side="A"]');
    await gp.fill('textarea[data-side="B"]', ORK_LIST); await gp.tap('button[data-action="parse"][data-side="B"]');
    check('Armies: points to the Game step for saved games', (await gp.locator('#armies-to-game').count()) === 1);
    await gp.tap('#tab-game');
    check('Game: a Saved games list, empty at first, and the current game (both armies, not saved yet)', /Saved games \(0\)/.test(await gtxt('#game-saved h2')) && /Space Wolves v Orks/.test(await gtxt('#game-current .title')) && /not saved yet/.test(await gtxt('#game-current-status')));
    // a board plan: the Grey Hunters on the board
    await gp.tap('button[data-action="view"][data-value="board"]');
    await gp.waitForSelector('#board-svg');
    await gp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    await gp.evaluate(() => { const p = window.__calc.board().plan; const tk = Object.keys(p.steps[0].tokens)[0]; Object.assign(p.steps[0].tokens[tk], { x: 12.5, y: 8.5 }); });
    await intoView(gp.locator('button[data-action="board-variant"][data-value="2"]'));
    // the game: A scores 5 primary, draws a card, turn done; a chess clock runs
    await gp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(gp);
    await gp.waitForSelector('#play-bar');
    await gp.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
    await gp.selectOption('select[data-input="mission-draw"][data-side="A"]', 'assassination');
    await gp.tap('#play-turn-done');
    await gp.locator('button[data-action="mission-clock-mode"][data-value="chess"]').tap();
    await gp.locator('button.clock-tile[data-side="B"]').tap();
    await gp.waitForTimeout(2200);
    check('Play: the game is not saved yet', /This game is not saved yet/.test(await gtxt('#game-status')) && (await gp.inputValue('#game-name')) === 'Space Wolves v Orks');
    await gp.fill('#game-name', 'Practice game 1');
    await intoView(gp.locator('#game-save'));
    await gp.tap('#game-save');
    let st = await mission();
    const order = await gp.evaluate(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top; return { bar: y('#play-bar'), games: y('#play-games'), opts: y('#play-options') }; });
    check('Play: the Saved games card sits at the end of the Play view, after the options', order.games > order.opts && order.opts > order.bar, JSON.stringify(order));
    check('Save: the game is in the list under its name, and the tracker is linked to it', st.games.join('|') === 'Practice game 1' && !!st.savedId && /Saved: “Practice game 1”/.test(await gtxt('#game-msg-play')) && /^Saved /.test(await gtxt('#game-status')), JSON.stringify(st.games));
    const saved1 = await gp.evaluate(() => window.__calc.state.games[0]);
    check('the saved game holds the lists, the board plan, the tracker and a stopped clock', saved1.armies.A === 'Space Wolves' && saved1.armies.B === 'Orks' && saved1.mission.game.A.primary === 5 && saved1.mission.game.A.hand[0] === 'assassination' && saved1.mission.game.next === 'B'
      && Object.keys(saved1.board.plans).length === 1 && saved1.mission.clock.running == null && saved1.mission.clock.left.B < 85 * 60000 && saved1.mission.clock.left.B > 84 * 60000, JSON.stringify({ plans: Object.keys(saved1.board.plans), clock: saved1.mission.clock }));
    await intoView(gp.locator('#play-games'));
    await gp.screenshot({ path: join(SHOTS, 'calc_87_saved_game.png') });
    // a change: "Changes since the last save"
    await gp.tap('button[data-action="mission-score-step"][data-side="B"][data-k="primary"][data-delta="5"]');
    check('a change since saving is shown', /Changes not saved yet/.test(await gtxt('#game-status')));
    // another opponent: the Custodes as army B, and a new game against them
    await gp.tap('button[data-action="view"][data-value="armies"]');
    await gp.fill('textarea[data-side="B"]', CUST); await gp.tap('button[data-action="parse"][data-side="B"]');
    await gp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(gp);
    await gp.waitForSelector('#play-reset');
    st = await mission();
    const g1 = await gp.evaluate(() => window.__calc.state.games[0]);
    check('loading another list saves the game first (with the change made after saving), and a new game starts on the tracker', st.games.length === 1 && st.savedId === null && st.A.p === 0 && st.B.p === 0 && g1.mission.game.B.primary === 5 && g1.name === 'Practice game 1' && g1.armies.B === 'Orks' && /This game is not saved yet/.test(await gtxt('#game-status')) && /a list changed, so a new game starts/.test(await gtxt('#game-msg-play')), JSON.stringify({ st, B: g1.mission.game.B, armies: g1.armies }));
    await gp.tap('button[data-action="mission-score-step"][data-side="A"][data-k="secondary"][data-delta="5"]');
    // load the first game back from the Game step
    await gp.tap('#tab-game');
    check('Game: the saved game is listed with its score and state', /Practice game 1 Space Wolves v Orks · Round 1, B's turn · 15–15 VP/.test(await gtxt('#game-list-game')), await gtxt('#game-list-game'));
    await gp.locator('#game-list-game .game-row', { hasText: 'Practice game 1' }).locator('button[data-action="game-load"]').tap();
    await gp.waitForSelector('#play-bar');
    st = await mission();
    check('Load: the Orks list, the score, the card in hand, the CP and the turn come back, on the Play view', st.lists.join('|') === 'Space Wolves|Orks' && st.A.p === 5 && st.B.p === 5 && st.A.hand[0] === 'assassination' && st.next === 'B' && st.A.cp === 2 && st.B.cp === 2 && st.round === 1, JSON.stringify(st));
    const cg = await gp.evaluate(() => window.__calc.state.games.filter(g => /Custodes/.test(g.name)).map(g => ({ n: g.name, sec: g.mission.game.A.secondary })));
    check('… the game that was on the tracker (vs Custodes, A 5 secondary) was saved first, as its own game', cg.length === 1 && cg[0].sec === 5 && /saved as “Space Wolves v Adeptus Custodes”/.test(await gtxt('#game-msg-play')), JSON.stringify(cg) + ' | ' + await gtxt('#game-msg-play'));
    check('… the chess clock is back, stopped, with B\'s time as it was', st.clock.mode === 'chess' && st.clock.running == null && st.clock.left.B < 85 * 60000 && st.clock.left.B > 84 * 60000);
    await gp.tap('button[data-action="view"][data-value="board"]');
    await gp.waitForSelector('#board-svg');
    const tok = await gp.evaluate(() => window.__calc.board().tokens);
    check('… and the board plan: the Grey Hunters where they were', tok.length === 1 && Math.abs(tok[0].x - 12.5) < 0.01 && Math.abs(tok[0].y - 8.5) < 0.01, JSON.stringify(tok));
    // kept over a reload
    await gp.reload();
    await gp.waitForSelector('#app-version-mini');
    await gp.tap('#tab-game');
    await gp.waitForSelector('#game-saved');
    check('saved games are kept over a reload', (await gp.evaluate(() => window.__calc.state.games.length)) === 2 && /Saved games \(2\)/.test(await gtxt('#game-saved h2')));
    check('Game: the loaded game is the current one, and reads as saved', (await gp.inputValue('#game-cur-name')) === 'Practice game 1' && !/not saved/.test(await gtxt('#game-current-status')), await gtxt('#game-current-status'));
    // the end of the battle saves it
    await gp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(gp);
    await gp.waitForSelector('#play-bar');
    await gp.tap('button[data-action="mission-round"][data-value="5"]');
    for (let i = 0; i < 3 && !(await mission()).over; i++) await gp.tap('#play-turn-done');
    const over = await gp.evaluate(() => window.__calc.state.games.find(g => g.name === 'Practice game 1'));
    check('the end of the battle saves the game', over.mission.game.over === true && /Battle over/.test(await gtxt('#game-status').catch(() => '')) === false, JSON.stringify(over.mission.game.round));
    // delete
    await gp.tap('#tab-game');
    dialogs.length = 0;
    await gp.locator('#game-list-game .game-row', { hasText: 'Adeptus Custodes' }).first().locator('button[data-action="game-delete"]').tap();
    check('delete asks first, then removes it', /Delete the saved game “Space Wolves v Adeptus Custodes”/.test(dialogs[0] ?? '') && (await gp.evaluate(() => window.__calc.state.games.map(g => g.name).join('|'))) === 'Practice game 1');
    await intoView(gp.locator('#game-saved'));
    await gp.screenshot({ path: join(SHOTS, 'calc_88_saved_games_armies.png') });
    // New game: the game that is loaded is kept, then both lists, the board plans and the tracker are cleared
    await gp.fill('#new-game-name', 'Club night v Dave');
    await gp.tap('#game-new-btn');
    await gp.waitForSelector('textarea[data-side="A"]');
    const ng = await gp.evaluate(() => { const s = window.__calc.state; return { A: s.armies.A, B: s.armies.B, tA: s.texts.A, tB: s.texts.B, saved: s.mission.savedId ?? null, p: s.mission.game.A.primary, name: s.gameName, games: s.games.map(g => g.name) }; });
    check('New game: lists, tracker cleared; the old game is still saved; the new name is kept for the next save', !ng.A && !ng.B && !ng.tA && !ng.tB && ng.saved === null && ng.p === 0 && ng.name === 'Club night v Dave' && ng.games.join('|') === 'Practice game 1', JSON.stringify(ng));
    check('New game: the Armies tab is open, with a note that says so', (await gp.locator('button.tab.on[data-value="armies"]').count()) === 1);
    await gp.reload();
    await gp.waitForSelector('#game-saved');
    check('with nothing loaded and a saved game, the app opens on the Game step', (await gp.locator('button.tab.on[data-value="game"]').count()) === 1);
    await gp.screenshot({ path: join(SHOTS, 'calc_88b_game_step.png') });
    // a backup carries the saved games
    const bk = await gp.evaluate(async () => { const B = await window.__calc.mod('backup'); return B.describeBackup(B.makeBackup(localStorage)).summary; });
    check('a backup (and a transfer code) carries the saved games', /1 saved game/.test(bk), bk);
    await gctx.close();
  }

  // --- matchup grid (1.108.1): Shooting / Fight in the grid; a tapped cell opens the matchup on the Attack tab
  if (sec(38)) {
    const mctx = await browser.newContext({ ...devices['Pixel 7'] });
    const mp = await mctx.newPage();
    mp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`grid: ${m.text()}`); });
    mp.on('pageerror', e => consoleErrors.push(`grid: ${e}`));
    await mp.goto(`${BASE}/calc/`); await mp.waitForSelector('textarea[data-side="A"]');
    await mp.fill('textarea[data-side="A"]', SW_LIST); await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.fill('textarea[data-side="B"]', ORK_LIST); await mp.tap('button[data-action="parse"][data-side="B"]');
    const st = () => mp.evaluate(() => { const s = window.__calc.state; const su = s.setups[`${s.side}:${s.phase}`]; return { view: s.view, sheet: s.sheet, phase: s.phase, side: s.side, target: su?.targetKey ?? null, attackers: (su?.attackers ?? []).map(a => a.unitKey), grid: s.grid ? { phase: s.grid.phase, done: s.grid.done } : null }; });
    // from the Intel brief
    await mp.tap('button[data-action="view"][data-value="intel"]');
    await mp.waitForSelector('button[data-action="brief-grid"]');
    await mp.tap('button[data-action="brief-grid"]');
    await mp.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 120000 });
    check('the grid has a Shooting / Fight switch, on Shooting', (await mp.locator('#grid-phase button[data-value="shooting"].on').count()) === 1 && (await mp.textContent('#grid-host th.corner')).trim() === 'Shooting');
    await mp.tap('#grid-phase button[data-value="fight"]');
    await mp.waitForFunction(() => { const g = window.__calc.state.grid; return g?.phase === 'fight' && g.done; }, null, { timeout: 120000 });
    let s = await st();
    check('Fight: the grid is worked out again for the Fight phase', s.phase === 'fight' && s.sheet === 'grid' && (await mp.textContent('#grid-host th.corner')).trim() === 'Fight' && (await mp.locator('#grid-phase button[data-value="fight"].on').count()) === 1, JSON.stringify(s));
    await mp.screenshot({ path: join(SHOTS, 'calc_89_grid_phase.png') });
    const cell = mp.locator('#grid-host button.cell').first();
    const want = { atk: await cell.getAttribute('data-atk'), def: await cell.getAttribute('data-def') };
    await cell.tap();
    await mp.waitForFunction(() => { const s = window.__calc.state; return s.view === 'attack' && s.result && !s.busy; }, null, { timeout: 60000 });
    s = await st();
    check('a tapped cell (opened from the Intel brief) opens that matchup on the Attack tab, in the Fight phase', s.view === 'attack' && s.sheet === null && s.phase === 'fight' && s.target === want.def && s.attackers.join() === want.atk && (await mp.locator('button[data-action="phase"][data-value="fight"].on').count()) === 1, JSON.stringify({ s, want }));
    await mp.evaluate(() => window.scrollTo(0, 0));
    await mp.screenshot({ path: join(SHOTS, 'calc_90_grid_opened.png') });
    // back on Shooting from the Attack tab's grid
    await mp.tap('button[data-action="open-grid"]');
    await mp.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 120000 });
    await mp.tap('#grid-phase button[data-value="shooting"]');
    await mp.waitForFunction(() => { const g = window.__calc.state.grid; return g?.phase === 'shooting' && g.done; }, null, { timeout: 120000 });
    await mp.locator('#grid-host button.cell').nth(2).tap();
    await mp.waitForFunction(() => window.__calc.state.sheet === null, null, { timeout: 10000 });
    s = await st();
    check('… and from the Attack tab, a Shooting cell opens a shooting matchup', s.view === 'attack' && s.phase === 'shooting' && !!s.target && s.attackers.length === 1, JSON.stringify(s));
    await mctx.close();
  }

  // --- branching plans (1.109): decisions and chances after a turn; the forecast of each branch
  if (sec(107)) {
    const tctx = await browser.newContext({ ...devices['Pixel 7'] });
    const tp = await tctx.newPage();
    tp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`branches: ${m.text()}`); });
    tp.on('pageerror', e => consoleErrors.push(`branches: ${e}`));
    tp.on('dialog', d => d.accept());
    await tp.goto(`${BASE}/calc/`); await tp.waitForSelector('textarea[data-side="A"]');
    await tp.fill('textarea[data-side="A"]', SW_LIST); await tp.tap('button[data-action="parse"][data-side="A"]');
    await tp.fill('textarea[data-side="B"]', ORK_LIST); await tp.tap('button[data-action="parse"][data-side="B"]');
    const ttxt = async (q) => (await tp.textContent(q)).replace(/\s+/g, ' ').trim();
    const dbg = () => tp.evaluate(() => { const d = window.__calc.board(); return { tokens: d.tokens, v: window.__calc.state.board.plans, steps: [...document.querySelectorAll('button[data-action="board-step"]')].map(b => `${b.textContent.trim()}${b.classList.contains('on') ? '*' : ''}`) }; });
    const pos = async (tk) => (await tp.evaluate(() => window.__calc.board().tokens)).find(t => t.tk === tk);
    const setPos = (tk, x, y) => tp.evaluate(([t, px, py]) => { const toks = window.__calc.board().stepTokens; toks[t] = { ...(toks[t] ?? {}), x: px, y: py }; }, [tk, x, y]);
    const redraw = () => tp.evaluate(() => document.querySelector('button[data-action="board-step"].on')?.click());
    await tp.tap('button[data-action="view"][data-value="board"]');
    await tp.waitForSelector('#board-svg');
    await tp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    await tp.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Meganobz' }).tap();
    const toks = await tp.evaluate(() => window.__calc.board().tokens.map(t => t.tk));
    const GH = toks.find(t => t.startsWith('A:')), MN = toks.find(t => t.startsWith('B:'));
    await setPos(GH, 22, 26); await setPos(MN, 22, 36);
    await tp.locator('button[data-action="board-step-add"]').tap();          // Turn 1
    // ⑂ after Turn 1: my decision, go left or go right
    await tp.locator('#board-branch').tap();
    await tp.waitForSelector('#board-tree .tsplit');
    let d = await dbg();
    check('⑂ Branch here: a second path that starts at Turn 2, both paths have Turn 2', d.steps.join('|') === 'Deploy|Turn 1|Turn 2*' && (await tp.locator('#board-tree .topt').count()) === 2 && /After Turn 1/.test(await ttxt('#board-tree .tsplit')), d.steps.join('|'));
    const opts = tp.locator('#board-tree .tsplit').first().locator(':scope > .topt');
    await opts.nth(0).locator('input.tlabel').fill('Go left'); await opts.nth(0).locator('input.tlabel').blur();
    await opts.nth(1).locator('input.tlabel').fill('Go right'); await opts.nth(1).locator('input.tlabel').blur();
    await tp.waitForTimeout(300);
    check('the branch shows its path: Main ▸ Go right', /◉ is on the board: Main ▸ Go right/.test(await ttxt('#board-tree')));
    // in "Go right", Turn 2: the Grey Hunters go right
    await setPos(GH, 36, 28); await redraw();
    // a shared turn: move the Meganobz in Turn 1 of "Go right" -> it is the same Turn 1 in "Go left"
    await tp.locator('button[data-action="board-step"][data-i="1"]').tap();
    await setPos(MN, 20, 34); await redraw();
    await tp.locator('#board-tree .topt').first().locator('button[data-action="board-branch-view"]').tap();
    const onLeft = /◉ is on the board: Main ▸ Go left(?! ▸)/.test(await ttxt('#board-tree'));
    await tp.locator('button[data-action="board-step"][data-i="1"]').tap();
    const leftT1 = await pos(MN);
    await tp.locator('button[data-action="board-step"][data-i="2"]').tap();
    const leftGh = await pos(GH);
    check('turns before the split are shared: Turn 1 moved in one branch is moved in the other; Turn 2 is each branch’s own', onLeft && Math.abs(leftT1.x - 20) < 0.01 && Math.abs(leftGh.x - 22) < 0.01, JSON.stringify({ onLeft, leftT1, leftGh }));
    // on "Go left", after Turn 2: a chance - their charge destroys the Grey Hunters
    await setPos(MN, 22, 33); await redraw();       // the Meganobz end Turn 2 about 5" from the Grey Hunters
    await tp.locator('#board-branch').tap();
    await tp.waitForFunction(() => document.querySelectorAll('#board-tree .tsplit').length === 2);
    const inner = tp.locator('#board-tree .tsplit').nth(1);
    await inner.locator('button[data-action="board-split-kind"][data-value="chance"]').tap();
    await tp.locator('#board-tree .tsplit').nth(1).locator('button[data-action="board-split-auto"][data-value="wipe"]').tap();
    const in2 = () => tp.locator('#board-tree .tsplit').nth(1);
    await in2().locator('select[data-input="board-split-atk"]').selectOption(MN);
    await in2().locator('select[data-input="board-split-def"]').selectOption(GH);
    await in2().locator('button[data-action="board-split-how"][data-value="charge"]').tap();
    await tp.waitForFunction(() => /From the calculator: \d+%/.test(document.querySelectorAll('#board-tree .tsplit')[1]?.textContent ?? ''), null, { timeout: 120000 });
    const why = await in2().locator('[data-auto-why]').textContent();
    const labels = await in2().locator(':scope > .topt input.tlabel').evaluateAll(els => els.map(e => e.value));
    const ph = await in2().locator(':scope > .topt input[data-input="board-branch-p"]').evaluateAll(els => els.map(e => e.placeholder));
    check('a chance from the calculator: their charge (2D6 odds of the gap) × the Grey Hunters destroyed in the fight', /From the calculator: \d+% \(charge [\d.]+" needs \d+\+: \d+% × destroyed in the fight \d+%\)/.test(why) && labels.join('|') === 'Grey Hunters survives|Grey Hunters destroyed' && Number(ph[0]) + Number(ph[1]) === 100, `${why} | ${labels} | ${ph}`);
    // the "destroyed" branch: the Grey Hunters are off the board from Turn 3
    await in2().locator(':scope > .topt').nth(1).locator('button[data-action="board-branch-view"]').tap();
    d = await dbg();
    check('in the "destroyed" branch the Grey Hunters are off the board from Turn 3', d.steps.join('|') === 'Deploy|Turn 1|Turn 2|Turn 3*' && !d.tokens.some(t => t.tk === GH) && d.tokens.some(t => t.tk === MN), JSON.stringify(d.steps));
    // my own chance: 50%
    await in2().locator(':scope > .topt').nth(1).locator('input[data-input="board-branch-p"]').fill('50');
    await in2().locator(':scope > .topt').nth(1).locator('input[data-input="board-branch-p"]').blur();
    await tp.waitForFunction(() => document.querySelectorAll('#board-tree .tsplit')[1]?.querySelector('.topt input[data-input="board-branch-p"]')?.placeholder === '50');
    check('a typed chance replaces the calculator’s (50 / 50)', (await in2().locator(':scope > .topt').nth(0).locator('input[data-input="board-branch-p"]').getAttribute('placeholder')) === '50');
    await intoView(tp.locator('#board-tree'));
    await tp.screenshot({ path: join(SHOTS, 'calc_91_branches_board.png') });
    // Mission: each branch forecast, the best decision
    await tp.tap('button[data-action="view"][data-value="setup"]');
    await tp.tap('button[data-action="view"][data-value="forecast"]');
    await tp.waitForFunction(() => { const m = window.__calc.mission(); return m.result && !m.busy && m.pairsReady && (m.compare?.length ?? 0) >= 4; }, null, { timeout: 240000 });
    await tp.waitForSelector('.fc-tree');
    const res = await tp.evaluate(() => {
      const m = window.__calc.mission();
      const w = (k) => m.compare.find(c => c.key === k)?.result.pWinA;
      return { rows: m.compare.map(c => c.label), w: Object.fromEntries(m.compare.map(c => [c.key, w(c.key)])), head: document.querySelector('.fc-tree .small').textContent.replace(/\s+/g, ' ').trim(), items: [...document.querySelectorAll('.fc-tree li')].map(li => li.firstElementChild.textContent.replace(/\s+/g, ' ').trim() + ' = ' + li.querySelector(':scope > b').textContent) };
    });
    const v = res.w;
    const leftVal = 0.5 * v.plan0 + 0.5 * v.plan2;
    const best = Math.max(leftVal, v.plan1);
    const shown = Number(/you win (\d+)%/.exec(res.head)?.[1]);
    check('Mission compares each path by name (Main ▸ Go right …)', res.rows.includes('Board: Main ▸ Go right') && res.rows.includes('Board: Main ▸ Go left ▸ Grey Hunters destroyed') && res.rows.includes('Board: Main ▸ Go left ▸ Grey Hunters survives'), JSON.stringify(res.rows));
    check('the plan is worth its best decision: Go left = 50% × survives + 50% × destroyed, against Go right', Math.abs(shown - Math.round(best * 100)) <= 1 && new RegExp(`best: ${leftVal >= v.plan1 ? 'Go left' : 'Go right'}`).test(res.head), JSON.stringify({ head: res.head, leftVal, right: v.plan1, items: res.items }));
    await intoView(tp.locator('.fc-tree'));
    await tp.screenshot({ path: join(SHOTS, 'calc_92_branches_forecast.png') });
    // at the table: the charge came in and destroyed the Grey Hunters
    await tp.tap('button[data-action="view"][data-value="board"]');
    await tp.waitForSelector('#board-tree');
    await in2().locator(':scope > .topt').nth(1).locator('button[data-action="board-branch-chosen"]').tap();
    await tp.waitForSelector('#board-tree .topt.gone');
    check('"Happened": the other outcome is greyed, the board shows the branch that happened', /✓ Happened/.test(await ttxt('#board-tree')) && (await tp.locator('#board-tree .topt.gone').count()) === 1 && /Main ▸ Go left ▸ Grey Hunters destroyed|Main ▸ Grey Hunters destroyed/.test(await ttxt('#board-tree')), await ttxt('#board-tree'));
    await tp.tap('button[data-action="view"][data-value="setup"]');
    await tp.tap('button[data-action="view"][data-value="forecast"]');
    await tp.waitForSelector('.fc-tree');
    const after = await tp.evaluate(() => [...document.querySelectorAll('.fc-tree li')].map(li => li.className + ':' + li.firstElementChild.textContent.replace(/\s+/g, ' ').trim()));
    check('Mission: only what happened counts in that branch now', after.some(x => /✓ Grey Hunters destroyed/.test(x)) && after.some(x => /^ ?gone.*Grey Hunters survives/.test(x.trim())), JSON.stringify(after));
    // kept over a reload; delete a branch
    await tp.reload(); await tp.waitForSelector('#app-version-mini');
    await tp.tap('button[data-action="view"][data-value="board"]');
    await tp.waitForSelector('#board-tree');
    check('branches are kept over a reload', (await tp.locator('#board-tree .tsplit').count()) >= 1);
    await tp.locator('#board-tree .topt', { has: tp.locator('input[value="Go right"]') }).locator('button[data-action="board-branch-delete"]').tap();
    await tp.waitForFunction(() => ![...document.querySelectorAll('#board-tree input.tlabel')].some(i => i.value === 'Go right'));
    check('a branch can be deleted', (await tp.evaluate(() => Object.values(window.__calc.state.board.plans)[0].variants.length)) === 2);
    await tctx.close();
  }

  // --- branch map (1.110): every path at a glance above the board; tap to switch; win chances; compare positions
  if (sec(93)) {
    const mctx = await browser.newContext({ ...devices['Pixel 7'] });
    const mp = await mctx.newPage();
    mp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`branch map: ${m.text()}`); });
    mp.on('pageerror', e => consoleErrors.push(`branch map: ${e}`));
    mp.on('dialog', d => d.accept());
    await mp.goto(`${BASE}/calc/`); await mp.waitForSelector('textarea[data-side="A"]');
    await mp.fill('textarea[data-side="A"]', SW_LIST); await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.fill('textarea[data-side="B"]', ORK_LIST); await mp.tap('button[data-action="parse"][data-side="B"]');
    const mtxt = async (q) => (await mp.textContent(q)).replace(/\s+/g, ' ').trim();
    const mset = (tk, x, y) => mp.evaluate(([t, px, py]) => { const toks = window.__calc.board().stepTokens; toks[t] = { ...(toks[t] ?? {}), x: px, y: py }; document.querySelector('button[data-action="board-step"].on')?.click(); }, [tk, x, y]);
    const mstate = () => mp.evaluate(() => { const d = window.__calc.board(); return { cur: d.cur, steps: [...document.querySelectorAll('button[data-action="board-step"]')].map(b => b.textContent.trim()), path: document.querySelector('.tm-row.on .tm-lab')?.textContent.trim(), tokens: d.tokens }; });
    await mp.tap('button[data-action="view"][data-value="board"]');
    await mp.waitForSelector('#board-svg');
    check('no branch map until the plan has a branch', (await mp.locator('#board-treemap').count()) === 0);
    await mp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    await mp.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Meganobz' }).tap();
    const mt = await mp.evaluate(() => window.__calc.board().tokens.map(t => t.tk));
    const GH = mt.find(t => t.startsWith('A:')), MN = mt.find(t => t.startsWith('B:'));
    await mset(GH, 22, 26); await mset(MN, 22, 36);
    await mp.locator('button[data-action="board-step-add"]').tap();                  // Turn 1
    await mp.locator('#board-branch').tap();                                          // after Turn 1: a decision
    await mp.waitForSelector('#board-treemap');
    const o1 = mp.locator('#board-tree .tsplit').first().locator(':scope > .topt');
    await o1.nth(0).locator('input.tlabel').fill('Go left'); await o1.nth(0).locator('input.tlabel').blur();
    await o1.nth(1).locator('input.tlabel').fill('Go right'); await o1.nth(1).locator('input.tlabel').blur();
    await mset(GH, 40, 28);                                                           // Go right, Turn 2
    await mp.locator('#board-tree .topt').first().locator('button[data-action="board-branch-view"]').tap();
    await mset(MN, 22, 31);                                                           // Go left, Turn 2: the Meganobz close in
    await mp.locator('#board-branch').tap();                                          // after Turn 2: a chance
    await mp.waitForFunction(() => document.querySelectorAll('#board-tree .tsplit').length === 2);
    const in2 = () => mp.locator('#board-tree .tsplit').nth(1);
    await in2().locator('button[data-action="board-split-kind"][data-value="chance"]').tap();
    await in2().locator(':scope > .topt').nth(0).locator('input.tlabel').fill('Hunters survive'); await in2().locator(':scope > .topt').nth(0).locator('input.tlabel').blur();
    await in2().locator(':scope > .topt').nth(1).locator('input.tlabel').fill('Hunters wiped'); await in2().locator(':scope > .topt').nth(1).locator('input.tlabel').blur();
    await in2().locator(':scope > .topt').nth(1).locator('input[data-input="board-branch-p"]').fill('40'); await in2().locator(':scope > .topt').nth(1).locator('input[data-input="board-branch-p"]').blur();
    await mp.evaluate(([gh]) => { const toks = window.__calc.board().stepTokens; delete toks[gh]; document.querySelector('button[data-action="board-step"].on')?.click(); }, [GH]); // wiped: off the board at Turn 3
    await mp.waitForTimeout(300);
    // the map: three paths, the one on the board highlighted
    const rows = await mp.$$eval('#board-treemap .tm-row', els => els.map(e => e.querySelector('.tm-lab').textContent.trim()));
    check('the branch map lists every path, in tree order, with the chance to get there', rows.length === 3 && /^Hunters survive 60%$/.test(rows[0]) && /^Hunters wiped 40%$/.test(rows[1]) && /^Go right$/.test(rows[2]), JSON.stringify(rows));
    check('each path names the choices before it (“after Go left”)', (await mp.$$eval('#board-treemap .tm-sub', els => els.map(e => e.textContent.trim()))).join('|') === 'after Go left|after Go left');
    check('the path on the board is highlighted on the map, at the turn on screen', /Hunters wiped/.test((await mstate()).path ?? '') && (await mp.locator('#board-treemap .tm-here').count()) === 1);
    // tap a turn on another path: that path at that turn is on the board
    const goRight = await mp.evaluate(() => Object.values(window.__calc.state.board.plans)[0].variants.find(v => v.branch?.label === 'Go right').id);
    await mp.locator(`#board-treemap g.tm-go[data-vid="${goRight}"][data-i="2"]`).tap();
    let s = await mstate();
    check('tap a turn on the map: that path, at that turn, is on the board', s.path === 'Go right' && s.cur === 2 && Math.abs(s.tokens.find(t => t.tk === GH).x - 40) < 0.01, JSON.stringify({ path: s.path, cur: s.cur }));
    // tap a path's name: the same turn on that path
    await mp.locator('#board-treemap .tm-row').nth(0).tap();
    s = await mstate();
    check('tap a path’s name: that path at the same turn', /^Hunters survive/.test(s.path) && s.cur === 2 && Math.abs(s.tokens.find(t => t.tk === MN).y - 31) < 0.01, JSON.stringify({ path: s.path, cur: s.cur }));
    // win chances worked out from here
    check('⚡ Work out win chances is offered before any forecast', (await mp.locator('#board-tree-forecast').count()) === 1);
    await mp.locator('#board-tree-forecast').tap();
    // (with the unit-vs-unit odds in and nothing running: their arrival works every path out once more)
    await mp.waitForFunction(() => window.__calc.mission().pairsReady && !window.__calc.mission().busy && [...document.querySelectorAll('#board-treemap .tm-win')].every(t => /^\d+%$/.test(t.textContent.trim())), null, { timeout: 240000 });
    const wins = await mp.evaluate(() => { const m = window.__calc.mission(); return Object.fromEntries(m.compare.map(c => [c.key, Math.round(c.result.pWinA * 100)])); });
    const shown = await mp.$$eval('#board-treemap .tm-win', els => els.map(e => Number(e.textContent.replace('%', ''))));
    const head = await mtxt('#board-treemap .small');
    const left = 0.6 * wins.plan0 + 0.4 * wins.plan2;
    const best = left >= wins.plan1 ? 'Go left' : 'Go right';
    const starred = await mp.$$eval('#board-treemap .tm-lab', els => els.map(e => e.textContent.trim().startsWith('★')));
    check('each path shows its win chance (the same as Mission → Plan), the plan’s worth and the best decision now', shown.join() === [wins.plan0, wins.plan2, wins.plan1].join() && new RegExp(`best now: ${best}`).test(head) && Math.abs(Number(/You win (\d+)%/.exec(head)?.[1]) - Math.max(left, wins.plan1)) <= 1.01 && (best === 'Go left' ? starred.join() === 'true,true,false' : starred.join() === 'false,false,true'), JSON.stringify({ shown, wins, head, starred }));
    await intoView(mp.locator('#board-treemap'));
    await mp.screenshot({ path: join(SHOTS, 'calc_93_branch_map.png') });
    // the map folds to one line (the board moves up) and opens again
    await mp.locator('#board-tree-fold').tap();
    await mp.waitForSelector('#board-treemap[data-shut="1"]');
    check('the branch map folds to one line: the path on the board and the plan’s win chance', /On the board: Main ▸ Go left ▸ Hunters survive · you win \d+%/.test(await mtxt('#board-treemap')) && (await mp.locator('#board-treemap svg').count()) === 0, await mtxt('#board-treemap'));
    await mp.locator('#board-tree-fold').tap();
    await mp.waitForSelector('#board-treemap svg');
    // compare: Go right's positions as ghost bases at this turn
    await mp.selectOption('#board-cmp', goRight);
    await mp.waitForSelector('#board-ghosts [data-ghost]');
    const info = await mtxt('#board-cmp-info');
    check('compare with another path: its units at this turn as dashed bases, and how far apart', /Dashed bases: Main ▸ Go right at Turn 2\./.test(info) && /Grey Hunters [\d.]+" away/.test(info) && /Meganobz [\d.]+" away/.test(info) && (await mp.locator('#board-ghosts [data-ghost]').count()) === 2, info);
    await mp.screenshot({ path: join(SHOTS, 'calc_94_branch_compare.png') });
    // at Turn 3, the wiped path: the Grey Hunters are gone there, a cross over them
    const wiped = await mp.evaluate(() => Object.values(window.__calc.state.board.plans)[0].variants.find(v => v.branch?.label === 'Hunters wiped').id);
    await mp.locator('#board-treemap .tm-row').nth(0).tap();
    await mp.locator('button[data-action="board-step"][data-i="3"]').tap();
    await mp.selectOption('#board-cmp', wiped);
    await mp.waitForSelector('#board-ghosts [data-ghost-gone]');
    check('a unit destroyed in the other path is crossed out', /Grey Hunters is not on the board there/.test(await mtxt('#board-cmp-info')));
    // moving a path after the forecast: its win chance is not shown until worked out again
    // (the unit-vs-unit odds arriving start a forecast of their own, which works every path out again: wait for them
    //  first, so that the check is about the move alone - they take longer since 1.152.0, the in-cover odds)
    await mp.waitForFunction(() => window.__calc.mission().pairsReady && !window.__calc.mission().busy, null, { timeout: 90000 });
    await mset(MN, 30, 31);
    await mp.waitForTimeout(200);
    // (a forecast still running shows "…" in every row: the check is about what stays once nothing is running.
    //  Read 200 ms after the move, it failed 1 run in 7 when the Mission forecast was still at work.)
    await mp.waitForFunction(() => !window.__calc.mission().busy, null, { timeout: 30000 });
    const after = await mp.$$eval('#board-treemap .tm-win', els => els.map(e => e.textContent.trim()));
    check('a path changed after the forecast loses its win chance (no stale numbers); ⚡ is offered again', after[0] === '' && /^\d+%$/.test(after[2]) && (await mp.locator('#board-tree-forecast').count()) === 1, JSON.stringify(after));
    await mctx.close();
  }

  // --- points with an enhancement priced apart (1.110.1): a New Recruit / WTC list
  if (sec(15)) {
    const qctx = await browser.newContext({ ...devices['Pixel 7'] });
    const qp = await qctx.newPage();
    qp.on('pageerror', e => consoleErrors.push(`points: ${e}`));
    qp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`points: ${m.text()}`); });
    await qp.goto(`${BASE}/calc/`); await qp.waitForSelector('textarea[data-side="A"]');
    // the list priced as in the Munitorum Field Manual v1.7 (9 Dec 2026)
    await qp.fill('textarea[data-side="A"]', readFileSync(join(here, '..', 'fixtures', 'nr-custodes-v17.txt'), 'utf8'));
    await qp.tap('button[data-action="parse"][data-side="A"]');
    await qp.waitForSelector('#points-A');
    const t = (await qp.textContent('#points-A')).replace(/\s+/g, ' ').trim();
    check('a list that prices enhancements apart: every datasheet costs what the data says (Telemon 290 + 40 = 330)', /✓ Points: all 9 datasheets cost what the rules data says/.test(t), t);
    await intoView(qp.locator('#points-A'));
    await qp.evaluate(() => window.scrollBy(0, -260));
    await qp.screenshot({ path: join(SHOTS, 'calc_96_points_enhancement.png') });
    await qctx.close();
  }

  // --- set-up path (1.124.0): checklist on Mission, the Board's set-up locked during a game, disposition overrides shown
  if (sec(87)) {
    const uctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const up = await uctx.newPage();
    up.on('pageerror', e => consoleErrors.push(`setup: ${e}`));
    up.on('console', m => { if (m.type() === 'error') consoleErrors.push(`setup: ${m.text()}`); });
    // the page's last console lines, for the forensics of the intermittent preparation-table tap below
    const upLog = [];
    up.on('console', m => { upLog.push(`${m.type()} ${m.text()}`.slice(0, 300)); if (upLog.length > 40) upLog.shift(); });
    up.on('crash', () => upLog.push('PAGE CRASHED'));
    up.on('dialog', d => { upLog.push(`dialog ${d.type()}: ${d.message()}`); d.accept(); });
    const utxt = async (q) => (await up.textContent(q)).replace(/\s+/g, ' ').trim();
    const settings = () => up.evaluate(() => ({ ...window.__calc.state.board.settings, layout: window.__calc.board().layout }));
    await up.goto(`${BASE}/calc/`); await up.waitForSelector('textarea[data-side="A"]');
    await up.fill('textarea[data-side="A"]', SW_LIST); await up.tap('button[data-action="parse"][data-side="A"]');
    await up.fill('textarea[data-side="B"]', ORK_LIST); await up.tap('button[data-action="parse"][data-side="B"]');
    // the checklist on Mission > Plan, open before the game
    await up.tap('button[data-action="view"][data-value="setup"]');
    await up.waitForSelector('#setup-plan');
    const rows = await up.$$eval('#setup-list-plan .setup-row', els => els.map(e => `${e.dataset.step}:${e.classList.contains('ok') ? 'ok' : e.classList.contains('warn') ? 'warn' : 'todo'}`));
    check('Mission > Plan: a set-up checklist in order (armies, dispositions, primaries, layout, deployment, secondaries, first turn), open',
      rows.join(',') === 'armies:ok,disp:ok,primary:ok,layout:ok,deploy:todo,cards:ok,first:todo' && await up.$eval('#setup-plan', d => d.open), rows.join(','));
    check('the checklist says what is left and names both primaries', /^Set-up: 2 to do/.test(await utxt('#setup-plan > summary')) && /A plays .+ · B plays/.test(await utxt('#mission-names')) && /0 of \d+ units placed/.test(await utxt('#setup-list-plan [data-step="deploy"]')));
    await up.screenshot({ path: join(SHOTS, 'calc_121_setup_checklist.png') });
    // its Board button goes to the Board; a disposition changed there is flagged on both tabs
    await up.tap('#setup-list-plan [data-step="disp"] button[data-value="board"]');
    await up.waitForSelector('#board-setup');
    await up.selectOption('select[data-input="board-disp"][data-side="B"]', 'purge-the-foe');
    await up.waitForSelector('#board-disp-override-B');
    check('Board: a disposition that is not the list\'s is flagged, with the list\'s offered back', /B is set to Purge the Foe here, but B's list says Take and Hold/.test(await utxt('#board-disp-override-B')));
    await up.tap('button[data-action="view"][data-value="setup"]');
    await toScore(up);
    check('Play shows the checklist too while something needs checking', /1 to check/.test(await utxt('#setup-play > summary')));
    await up.tap('button[data-action="view"][data-value="setup"]');
    check('…and the checklist marks dispositions to check', /⚠/.test(await utxt('#setup-list-plan [data-step="disp"]')) && /list: Take and Hold/.test(await utxt('#setup-list-plan [data-step="disp"]')) && /1 to check/.test(await utxt('#setup-plan > summary')));
    await up.tap('button[data-action="view"][data-value="board"]');
    await up.tap('#board-disp-override-B button[data-action="board-disp-list"]');
    check('"Use the list\'s" puts B back on its list\'s disposition', (await up.locator('#board-disp-override-B').count()) === 0 && (await settings()).dispB === undefined);
    // after deployment (Turn 1 on), the set-up card is gone: only Share image and a pointer to the Deploy step
    await up.tap('button[data-action="board-step-add"]');
    await up.waitForSelector('#board-setup-turn');
    check('Board, Turn 1: no dispositions / layout / zones card, Share image stays', (await up.locator('#board-setup').count()) === 0 && (await up.locator('select[data-input="board-disp"]').count()) === 0
      && (await up.locator('#board-setup-turn button[data-action="board-share"]').count()) === 1 && (await up.evaluate(() => window.__calc.board().cur)) === 1);
    await intoView(up.locator('#board-setup-turn'));
    await up.screenshot({ path: join(SHOTS, 'calc_124_board_turn_no_setup.png') });
    await up.tap('button[data-action="board-step"][data-i="0"]');
    check('…and back on the Deploy step it is there again', (await up.locator('#board-setup').count()) === 1 && (await up.locator('select[data-input="board-disp"]').count()) === 2);
    await up.tap('button[data-action="board-step"][data-i="1"]');
    await up.tap('button[data-action="view"][data-value="setup"]');
    await up.tap('#setup-list-plan [data-step="layout"] button[data-value="board"]');
    await up.waitForSelector('#board-setup');
    check('the checklist\'s Board button opens the Deploy step (where the set-up is)', (await up.evaluate(() => window.__calc.board().cur)) === 0);
    // the event preparation table overrides B's disposition: flagged, and a new B list drops it
    await up.tap('button[data-action="view"][data-value="armies"]');
    await up.locator('#event-card > summary').tap();
    await up.fill('#event-paste', ORK_LIST); await up.tap('button[data-action="event-add"]');
    // this tap once hung inside the touch dispatch ("performing tap action", nothing after; AI2, 2026-12-24, not
    // reproduced in 3 x 962 runs): if it fails, say whether the handler ran ([event] coverage line) and whether the
    // page still answers (a blocked main thread / a renderer that never acks the touch), then fail as before
    try {
      await up.locator('#event-coverage button.cov[data-disp="reconnaissance"][data-v="2"]').tap();
    } catch (err) {
      const answers = await Promise.race([up.evaluate(() => ({ view: window.__calc?.state?.view, dispB: window.__calc?.state?.board?.settings?.dispB, now: performance.now() })).then(v => JSON.stringify(v)), new Promise(r => setTimeout(() => r('NO ANSWER in 5 s (main thread blocked?)'), 5000))]);
      console.error(`[forensics] preparation-table tap failed: ${String(err).split('\n')[0]}\n  page evaluate: ${answers}\n  last console lines:\n    ${upLog.join('\n    ')}`);
      await up.screenshot({ path: join(SHOTS, 'calc_122_setup_override_TAP_FAILED.png'), timeout: 10000 }).catch(e => console.error(`[forensics] screenshot failed: ${e}`));
      throw err;
    }
    await up.waitForSelector('#board-disp-override-B');
    check('a tap on the preparation table: Board with B on that disposition, and it says so', (await settings()).dispB === 'reconnaissance' && /B is set to Reconnaissance here/.test(await utxt('#board-disp-override-B')));
    await up.screenshot({ path: join(SHOTS, 'calc_122_setup_override.png') });
    await up.tap('button[data-action="view"][data-value="armies"]');
    await up.fill('textarea[data-side="B"]', readFileSync(join(here, '..', 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8'));
    await up.tap('button[data-action="parse"][data-side="B"]');
    check('a different list loaded as B takes its own disposition again (the override is dropped)', (await settings()).dispB === undefined);
    // a game on the tracker: the set-up is locked on the Board
    await up.tap('button[data-action="view"][data-value="setup"]');
    await toScore(up);
    await up.waitForSelector('#play-bar');
    await up.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
    check('Play: no checklist when nothing needs checking (the tracker stays short)', (await up.locator('#setup-play').count()) === 0);
    await up.tap('button[data-action="view"][data-value="setup"]');
    await up.waitForSelector('#setup-plan');
    check('Plan: the checklist says the set-up is locked during the game', /🔒 locked during the game/.test(await utxt('#setup-plan > summary')) && /locked while this game is on the tracker/.test(await utxt('#setup-plan')));
    await up.tap('button[data-action="view"][data-value="board"]');
    await up.waitForSelector('#board-setup-lock');
    const before = await settings();
    const disabled = await up.evaluate(() => ({ sel: document.querySelector('select[data-input="board-disp"][data-side="A"]').matches(':disabled'), lay: document.querySelector('button[data-action="board-variant"][data-value="3"]').matches(':disabled'), swap: document.querySelector('button[data-action="board-swap-zones"]').disabled }));
    await up.locator('button[data-action="board-variant"][data-value="3"]').tap({ force: true });
    check('Board during a game: dispositions, layout and zones are locked and a tap on a layout changes nothing',
      disabled.sel && disabled.lay && disabled.swap && (await settings()).layout === before.layout && /a game is on the tracker \(round 1\)/.test(await utxt('#board-setup-lock')), JSON.stringify(disabled));
    await intoView(up.locator('#board-setup'));
    await up.screenshot({ path: join(SHOTS, 'calc_123_setup_locked.png') });
    // the preparation table cannot change the game's mission either
    await up.tap('button[data-action="view"][data-value="armies"]');
    await up.locator('#event-coverage button.cov[data-disp="disruption"][data-v="1"]').tap();
    check('preparation table during a game: nothing changes, it says why', (await up.evaluate(() => window.__calc.state.view)) === 'armies' && (await settings()).dispB === undefined && /A game is on the tracker/.test(await utxt('#event-card')));
    // "Change anyway" unlocks it (after a confirm)
    await up.tap('button[data-action="view"][data-value="board"]');
    await up.tap('#board-setup-unlock');
    await up.tap('button[data-action="board-variant"][data-value="3"]');
    check('"Change anyway": the layout can be changed during the game', (await up.locator('#board-setup-lock').count()) === 0 && /_3$/.test((await settings()).layout), (await settings()).layout);
    await uctx.close();
  }

  // --- movement rings stay where the unit started the turn (1.111.0): drag it, the Move ring does not follow
  if (sec(52)) {
    const rctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const rp = await rctx.newPage();
    rp.on('pageerror', e => consoleErrors.push(`rings: ${e}`));
    rp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`rings: ${m.text()}`); });
    const rScreen = (x, y) => rp.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const rTok = (tk) => rp.evaluate((k) => window.__calc.board().tokens.find(t => t.tk === k), tk);
    // the centre of the first circle of a ring (the first model's), in board inches
    const ringAt = (k) => rp.evaluate((kk) => { const c = document.querySelector(`#board-svg [data-ring="${kk}"] circle`); const g = c?.parentNode; return c ? { x: +c.getAttribute('cx'), y: +c.getAttribute('cy'), from: g.dataset.from } : null; }, k);
    const drag = async (from, dy) => {
      const p0 = await rScreen(from.x, from.y), p1 = await rScreen(from.x, from.y + dy);
      await rp.mouse.move(p0.x, p0.y); await rp.mouse.down();
      for (let i = 1; i <= 6; i++) await rp.mouse.move(p0.x, p0.y + (p1.y - p0.y) * i / 6);
      await rp.mouse.up();
    };
    await rp.goto(`${BASE}/calc/`); await rp.waitForSelector('textarea[data-side="A"]');
    await rp.fill('textarea[data-side="A"]', SW_LIST); await rp.tap('button[data-action="parse"][data-side="A"]');
    await rp.fill('textarea[data-side="B"]', ORK_LIST); await rp.tap('button[data-action="parse"][data-side="B"]');
    await rp.tap('button[data-action="view"][data-value="board"]');
    await rp.waitForSelector('#board-svg');
    await rp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    const gh = (await rp.evaluate(() => window.__calc.board().tokens))[0];
    // Turn 1: select it, show its Move ring
    await rp.tap('button[data-action="board-step-add"]');
    await intoView(rp.locator('#board-host'));
    // (placing a unit selects it; a tap on a selected unit clears the selection)
    if ((await rp.evaluate(() => window.__calc.board().sel)) !== gh.tk) { const s0 = await rScreen(gh.x, gh.y); await rp.mouse.click(s0.x, s0.y); }
    await rp.locator('#board-panel button[data-action="board-ring"][data-k="move"]').tap();
    await rp.locator('#board-panel button[data-action="board-ring"][data-k="r24"]').tap();
    const m0 = await ringAt('move');
    // move trails (1.159.0): a dotted line from where the unit started the turn, with the inches moved
    const trail = (k) => rp.evaluate((kk) => { const g = document.querySelector(`#board-svg [data-trail="${kk}"]`); return g ? { dist: +g.dataset.dist, over: g.dataset.over, how: g.dataset.how, text: g.textContent, dashed: !!g.querySelector('line[stroke-dasharray]') } : null; }, k);
    check('"⋯ Moves" toggle is under the map on a turn step, off by default', (await rp.locator('#board-trails-chip').count()) === 1 && (await rp.locator('#board-trails-chip').getAttribute('aria-pressed')) === 'false');
    await rp.locator('#board-trails-chip').tap();
    check('"⋯ Moves" on: pressed, and no line yet for a unit that has not moved', (await rp.locator('#board-trails-chip').getAttribute('aria-pressed')) === 'true' && (await trail(gh.tk)) === null);
    // drag it 5" forward, and again 3" (two drops in the same turn)
    await drag(gh, 5);
    const g1 = await rTok(gh.tk);
    { const t1 = await trail(gh.tk); check('after a 5" move: a dotted line labelled ~5" in the side colour (within Move)', t1 && t1.dashed && Math.abs(t1.dist - 5) < 0.6 && t1.over === '0' && /^5\.\d"$/.test(t1.text.trim()), JSON.stringify(t1)); }
    await drag(g1, 3);
    const g2 = await rTok(gh.tk), m2 = await ringAt('move'), r2 = await ringAt('r24');
    check('dragging the unit in Turn 1 moves it (~8" in two drags)', Math.abs(g2.y - gh.y - 8) < 0.6, `${gh.y} -> ${g2.y}`);
    check('the Move ring stays where the unit ended the Deploy step (it does not follow the drop)', m0 && m2 && m2.from === 'start' && Math.abs(m2.x - m0.x) < 0.01 && Math.abs(m2.y - m0.y) < 0.01, JSON.stringify({ m0, m2 }));
    check('a weapon range ring follows the unit (shooting is after the move)', r2 && r2.from === 'here' && Math.abs(r2.y - m2.y - (g2.y - gh.y)) < 0.05, JSON.stringify({ r2, m2 }));
    check('the start of the turn is outlined (dashed) once the unit has moved', (await rp.locator(`#board-svg [data-start="${gh.tk}"]`).count()) === 1);
    // past its Move: marked Advanced for you (1.187.0), so the line reads "Adv" and is red only past Move + 6"
    { const t2 = await trail(gh.tk); check('after a second drag: the line still runs from the turn start, ~8", past its Move: marked Adv, "Adv M"+N"" (not red within M + 6")', t2 && Math.abs(t2.dist - 8) < 0.6 && t2.how === 'adv' && t2.over === '0' && /^Adv \d+"\+\d"$/.test(t2.text.trim()), JSON.stringify(t2)); }
    await intoView(rp.locator('#board-host'));
    await rp.screenshot({ path: join(SHOTS, 'calc_159_move_trails.png') });
    await rp.locator('#board-trails-chip').tap();
    check('"⋯ Moves" off: the lines are gone', (await rp.locator('#board-svg #board-trails').count()) === 0);
    await rp.locator('#board-trails-chip').tap();
    await rp.locator('#board-panel button[data-action="board-ring"][data-k="r24"]').tap();
    await intoView(rp.locator('#board-host'));
    await rp.screenshot({ path: join(SHOTS, 'calc_125_move_ring_pinned.png') });
    // Turn 2: the Move ring starts from where it ended Turn 1
    await rp.tap('button[data-action="board-step-add"]');
    const m3 = await ringAt('move');
    check('Turn 2: a new turn starts with no move lines (the toggle stays on)', (await rp.locator('#board-trails-chip').getAttribute('aria-pressed')) === 'true' && (await trail(gh.tk)) === null);
    check('Turn 2: the Move ring is measured from where the unit ended Turn 1', m3 && Math.abs(m3.y - m0.y - (g2.y - gh.y)) < 0.05 && (await rp.locator(`#board-svg [data-start="${gh.tk}"]`).count()) === 0, JSON.stringify({ m0, m3 }));
    // Deploy: no previous turn, the ring is around the unit
    await rp.tap('button[data-action="board-step"][data-i="0"]');
    { const s1 = await rScreen(gh.x, gh.y); await rp.mouse.click(s1.x, s1.y); } // a new step clears the selection
    const md = await ringAt('move');
    check('Deploy step: no "⋯ Moves" toggle (nothing to measure from)', (await rp.locator('#board-trails-chip').count()) === 0);
    check('Deploy step: the Move ring is around the unit where it stands', md && md.from === 'here' && Math.abs(md.y - m0.y) < 0.01, JSON.stringify(md));
    await rctx.close();
  }

  // --- lists in the game (1.111): load a list from the game's army store; send army A / B there
  if (sec(48)) {
    const gctx = await browser.newContext({ ...devices['Pixel 7'] });
    const gp = await gctx.newPage();
    gp.on('pageerror', e => consoleErrors.push(`game lists: ${e}`));
    gp.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push(`game lists: ${m.text()}`); });
    gp.on('dialog', d => d.accept());
    await gp.goto(`${BASE}/calc/`); await gp.waitForSelector('textarea[data-side="A"]');
    await gp.fill('textarea[data-side="A"]', SW_LIST); await gp.tap('button[data-action="parse"][data-side="A"]');
    const gtxt = async (sel) => (await gp.textContent(sel)).replace(/\s+/g, ' ').trim();
    // someone else's list already in the game
    const other = await gp.evaluate(async () => (await fetch('/api/armies/Taken', { method: 'PUT', headers: { 'X-Player-ID': 'someone-else-0001', 'Content-Type': 'application/json' }, body: JSON.stringify({ army_data: { faction: { name: 'Orks', points: 500 }, units: { U_A: { meta: { name: 'Warboss', points: 70, wargear: [], enhancements: [] }, models: [{}] } } } }) })).status);
    check('(set-up) another player’s list “Taken” is in the game', other === 200);
    await gp.tap('button[data-action="open-library"][data-side="A"]');
    await gp.tap('#game-lists-btn');
    await gp.waitForSelector('[data-game-list="Taken"]');
    check('📚 → Show the game’s lists: the lists in the game, to load into A or B', (await gp.locator('#game-lists .pick').count()) === 1 && (await gp.locator('[data-game-list="Taken"] button[data-action="store-load"]').count()) === 2);
    // send army A under a name someone else uses: refused
    await gp.fill('input[data-input="store-send-name"]', 'Taken');
    await gp.tap('button[data-action="store-send"]');
    await gp.waitForSelector('#game-send-msg');
    check('a name someone else uses in the game is refused (the game finds lists by name)', /already in the game .* Pick another name/.test(await gtxt('#game-send-msg')), await gtxt('#game-send-msg'));
    // send it as "Gaelcon Wolves"
    await gp.fill('input[data-input="store-send-name"]', 'Gaelcon Wolves');
    await gp.tap('button[data-action="store-send"]');
    await gp.waitForSelector('#game-send-msg.ok');
    const stored = await gp.evaluate(async () => (await (await fetch('/api/armies/Gaelcon_Wolves')).json()).army_data);
    check('⇪ Send: army A is in the game as “Gaelcon_Wolves”, in the game’s format (12 units, its faction and detachments)', /Sent: the game lists army A as “Gaelcon_Wolves” \(12 units\)/.test(await gtxt('#game-send-msg')) && Object.keys(stored.units).length === 12 && stored.faction.name === 'Space Wolves' && (stored.detachments ?? stored.faction.detachments).length === 3 && (await gp.locator('[data-game-list="Gaelcon_Wolves"]').count()) === 1, JSON.stringify(stored.faction));
    await intoView(gp.locator('#game-send'));
    await gp.screenshot({ path: join(SHOTS, 'calc_97_game_lists.png') });
    // sending the same name again from this phone replaces it (after a confirm)
    await gp.tap('button[data-action="store-send"]');
    await gp.waitForSelector('#game-send-msg.ok');
    check('the same phone can replace a list it sent', (await gp.locator('[data-game-list="Gaelcon_Wolves"]').count()) === 1);
    // load it from the game into B
    await gp.locator('[data-game-list="Gaelcon_Wolves"] button[data-action="store-load"][data-side="B"]').tap();
    await gp.waitForSelector('#points-B');
    const b = await gp.evaluate(() => ({ faction: window.__calc.state.armies.B?.faction, n: window.__calc.state.armies.B?.units.length, tas: window.__calc.state.armies.B?.roster.units.find(u => u.ref?.raw_name === 'Terminator Assault Squad') }));
    check('→ B: the game’s list is army B — Space Wolves, every datasheet priced as the rules data says, enhancements kept', b.faction === 'Space Wolves' && /✓ Points: all 12 datasheets cost what the rules data says/.test(await gtxt('#points-B')) && b.tas?.enhancement?.raw_name === 'Furious Assault' && b.tas?.model_count === 10, JSON.stringify({ f: b.faction, n: b.n, pts: await gtxt('#points-B') }));
    await intoView(gp.locator('#points-B'));
    await gp.screenshot({ path: join(SHOTS, 'calc_98_game_list_loaded.png') });
    // no connection to the server: says so
    await gp.route('**/api/armies', r => r.abort());
    await gp.evaluate(() => { window.__calc.state.gameLists = null; });
    await gp.tap('button[data-action="open-library"][data-side="A"]');
    await gp.tap('#game-lists-btn');
    await gp.waitForSelector('#game-error');
    check('offline: the library says the game’s lists need a connection', /need a connection/.test(await gtxt('#game-error')));
    await gctx.close();
  }

  // --- 1.112: event Start says what is missing / what it set up; the page behind a sheet stays put; cards drawn as cards
  if (sec(71)) {
    const xctx = await browser.newContext({ ...devices['Pixel 7'] });
    // a device that has used the calc before (a fresh one starts with the default attacker list)
    await xctx.addInitScript(() => { if (location.pathname.startsWith('/calc') && !localStorage.getItem('w40k_calc_v1')) localStorage.setItem('w40k_calc_v1', '{}'); });
    const xp = await xctx.newPage();
    xp.on('pageerror', e => consoleErrors.push(`1.112: ${e}`));
    xp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`1.112: ${m.text()}`); });
    xp.on('dialog', d => d.accept());
    await xp.goto(`${BASE}/calc/`); await xp.waitForSelector('textarea[data-side="A"]');
    const xt = async (sel) => (await xp.textContent(sel)).replace(/\s+/g, ' ').trim();
    // the event card: Start with nothing loaded says what to do (it used to be greyed out)
    await xp.locator('summary', { hasText: 'Event' }).first().click();
    await xp.locator('.event-round[data-round="1"] button[data-action="event-start"]').tap();
    await xp.waitForSelector('#event-msg');
    check('Event: Start ▶ with no list loaded says to load your list as army A', /load your own list as army A/.test(await xt('#event-msg')), await xt('#event-msg'));
    // an opponent in the library, my list as A
    await xp.fill('textarea[data-side="B"]', ORK_LIST); await xp.tap('button[data-action="parse"][data-side="B"]');
    await xp.tap('button[data-action="open-library"][data-side="B"]');
    await xp.fill('input[data-input="lib-name"]', 'R1 Orks'); await xp.tap('button[data-action="lib-save"]');
    await xp.tap('.sheet button[data-action="close-sheet"]');
    await xp.fill('textarea[data-side="A"]', SW_LIST); await xp.tap('button[data-action="parse"][data-side="A"]');
    if (!(await xp.locator('.event-round').count())) await xp.locator('summary', { hasText: 'Event' }).first().click();
    await xp.locator('.event-round[data-round="1"] button[data-action="event-start"]').tap();
    await xp.waitForFunction(() => /pick its opponent/.test(document.querySelector('#event-msg')?.textContent ?? ''));
    check('Event: Start ▶ with no opponent picked says to pick it', true);
    await xp.selectOption('select[data-input="event-opp"][data-r="0"]', { label: 'R1 Orks' });
    await xp.locator('.event-round[data-round="1"] button[data-action="event-layout"][data-value="3"]').tap();
    await xp.locator('.event-round[data-round="1"] button[data-action="event-start"]').tap();
    await xp.waitForSelector('#round-started');
    const lay = await xp.evaluate(() => window.__calc.board().layout);
    check('Event: Start ▶ opens Intel at the top, saying what it set up (round, opponent, layout, missions); the Board has that layout', /Round 1 started against R1 Orks \(army B\) on Layout C/.test(await xt('#round-started')) && /_3$/.test(lay) && (await xp.evaluate(() => window.__calc.state.view)) === 'intel' && (await xp.evaluate(() => window.scrollY)) === 0 && (await xp.locator('#round-started').boundingBox()).y < 400, `${await xt('#round-started')} | ${lay} | scrollY ${await xp.evaluate(() => window.scrollY)}`);
    await xp.screenshot({ path: join(SHOTS, 'calc_99_round_started.png') });
    await xp.locator('#round-started button[data-value="board"]').tap();
    await xp.waitForSelector('#board-svg');
    check('the banner’s Board → opens the board on that layout', (await xp.evaluate(() => window.__calc.board().layout)) === lay);
    // the matchup grid: a scroll inside it does not move the page behind
    await xp.tap('button[data-action="view"][data-value="attack"]');
    await xp.tap('button[data-action="open-grid"]');
    await xp.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 60000 });
    // a long page behind the open sheet (the Attack view with nothing picked fits one screen): a spacer, scrolled to 300
    await xp.evaluate(() => { const d = document.createElement('div'); d.id = 'test-spacer'; d.style.height = '3000px'; document.body.appendChild(d); window.scrollTo(0, 300); });
    const before = await xp.evaluate(() => window.scrollY);
    const locked = await xp.evaluate(() => getComputedStyle(document.documentElement).overflow + '/' + getComputedStyle(document.querySelector('.grid-wrap')).overscrollBehaviorY);
    const box = await xp.locator('#grid-host').boundingBox();
    for (let k = 0; k < 6; k++) await xp.mouse.wheel(0, 900, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await xp.waitForTimeout(300);
    const after = await xp.evaluate(() => window.scrollY);
    check('matchup grid: the page behind stays put while the grid scrolls (the scroll stops at the grid’s edge)', before === 300 && after === before && locked.endsWith('/contain'), JSON.stringify({ before, after, locked }));
    await xp.tap('.sheet button[data-action="close-sheet"]');
    check('closing the sheet unlocks the page', (await xp.evaluate(() => document.documentElement.classList.contains('sheet-open'))) === false);
    // the secondary cards as cards
    await xp.tap('button[data-action="view"][data-value="setup"]');
    await xp.tap('button[data-action="mission-tab"][data-value="cards"]');
    await xp.waitForSelector('#mission-cards .card-row');
    await xp.locator('.card-row[data-card="engage-on-all-fronts"] button[data-action="mission-card"]').tap();
    await xp.waitForSelector('.card-detail [data-cardface="engage-on-all-fronts"]');
    const face = await xt('.card-detail [data-cardface="engage-on-all-fronts"]');
    check('tap a card: it is drawn as a card — name, Tactical / Fixed, when it scores, a VP badge per line, the Fixed version', /Engage on All Fronts/i.test(face) && /Tactical\s*Fixed/.test(face) && /End of your turn/.test(face) && (await xp.locator('.card-detail .cf-vp').count()) === 4 && /Fixed mission/.test(face), face);
    await intoView(xp.locator('.card-detail .cf'));
    await xp.screenshot({ path: join(SHOTS, 'calc_100_card_face.png') });
    await xp.tap('button[data-action="mission-cards-look"][data-value="faces"]');
    await xp.waitForSelector('#card-faces .cf');
    check('🂠 Cards: every secondary card drawn as a card, with the app’s numbers under it', (await xp.locator('#card-faces .cf').count()) === 18 && (await xp.locator('#card-faces .cf-foot').count()) === 18, String(await xp.locator('#card-faces .cf').count()));
    await intoView(xp.locator('#card-faces'));
    await xp.screenshot({ path: join(SHOTS, 'calc_101_card_gallery.png') });
    await xp.tap('button[data-action="mission-cards-look"][data-value="list"]');
    // the hand on Play
    await toScore(xp);
    await xp.selectOption('select[data-input="mission-draw"][data-side="A"]', 'behind-enemy-lines');
    await xp.locator('.hand-row[data-card="behind-enemy-lines"] button[data-action="mission-hand-info"]').tap();
    await xp.waitForSelector('.hand-row [data-cardface="behind-enemy-lines"]');
    check('a card in hand opens as a card, “When drawn” included', /When drawn/.test(await xt('.hand-row [data-cardface="behind-enemy-lines"]')));
    await xctx.close();
  }

  // --- attachments during army set-up (1.113): ask when the list says none, suggest, remember per list
  if (sec(47)) {
    const actx = await browser.newContext({ ...devices['Pixel 7'] });
    const ap = await actx.newPage();
    ap.on('pageerror', e => consoleErrors.push(`attach: ${e}`));
    ap.on('console', m => { if (m.type() === 'error') consoleErrors.push(`attach: ${m.text()}`); });
    ap.on('dialog', d => d.accept());
    const CUST = readFileSync(join(here, '..', 'fixtures', 'nr-custodes-1995.txt'), 'utf8');
    const at = async (sel) => (await ap.textContent(sel)).replace(/\s+/g, ' ').trim();
    await ap.goto(`${BASE}/calc/`); await ap.waitForSelector('textarea[data-side="A"]');
    await ap.fill('textarea[data-side="A"]', CUST); await ap.tap('button[data-action="parse"][data-side="A"]');
    await ap.waitForSelector('#attach-ask-A');
    check('a list that does not say who leads which unit: the Attached characters fold is open and asks', (await ap.locator('#attach-A[open]').count()) === 1 && /⚠ Attached characters · 0 of 3 attached/.test(await at('#attach-A summary')) && /does not say which characters lead which units/.test(await at('#attach-ask-A')));
    await intoView(ap.locator('#attach-A'));
    await ap.screenshot({ path: join(SHOTS, 'calc_102_attach_ask.png') });
    await ap.tap('#attach-suggest-A');
    await ap.waitForFunction(() => /3 of 3 attached/.test(document.querySelector('#attach-A summary')?.textContent ?? ''));
    const units = await ap.evaluate(() => window.__calc.state.armies.A.units.map(u => u.name));
    check('✨ Suggest: every character joins a unit it may lead (9 datasheets -> 6 units)', units.length === 6 && units.some(n => /Trajann Valoris \+ Allarus Custodians/.test(n)) && units.filter(n => /Shield-Captain \+ Sentinel Guard Sodality/.test(n)).length === 2, JSON.stringify(units));
    // change one by hand: Trajann to the 2-model Allarus unit
    const sel = ap.locator('select[data-input="attach"]').filter({ has: ap.locator('option[selected]', { hasText: 'Allarus' }) }).first();
    const opts = await sel.locator('option').evaluateAll(os => os.map(o => [o.value, o.textContent]));
    const small = opts.find(([, t]) => /Allarus Custodians \(2\)/.test(t));
    await sel.selectOption(small[0]);
    await ap.waitForFunction(() => window.__calc.state.armies.A.units.some(u => /Trajann Valoris \+ Allarus Custodians/.test(u.name) && u.models === 3));
    check('a choice changed by hand', true);
    await intoView(ap.locator('#attach-A'));
    await ap.screenshot({ path: join(SHOTS, 'calc_103_attach_set.png') });
    check('it says the choice is remembered for this list', /Remembered for this list/.test(await at('#attach-remembered-A')));
    // the same list again: clear, then from the library, and as a fresh paste
    await ap.tap('button[data-action="open-library"][data-side="A"]');
    await ap.fill('input[data-input="lib-name"]', 'My Custodes'); await ap.tap('button[data-action="lib-save"]');
    await ap.tap('.sheet button[data-action="close-sheet"]');
    await ap.tap('button[data-action="clear"][data-side="A"]');
    await ap.tap('button[data-action="open-library"][data-side="B"]');
    await ap.locator('.sheet .pick', { hasText: 'My Custodes' }).locator('button[data-action="lib-load"][data-side="B"]').tap();
    await ap.waitForFunction(() => window.__calc.state.armies.B?.units.length === 6);
    const b = await ap.evaluate(() => window.__calc.state.armies.B.units.map(u => `${u.name}:${u.models}`));
    check('the same list loaded again (from the library, as army B) keeps the attachments set for it', b.includes('Trajann Valoris + Allarus Custodians:3') && b.filter(x => /Shield-Captain \+ Sentinel Guard Sodality/.test(x)).length === 2, JSON.stringify(b));
    await ap.reload(); await ap.waitForSelector('#app-version-mini');
    await ap.fill('textarea[data-side="A"]', CUST + '\n'); await ap.tap('button[data-action="parse"][data-side="A"]');
    await ap.waitForFunction(() => window.__calc.state.armies.A?.units.length === 6);
    check('…and pasted again after a reload', true);
    // a list that says its attachments: no question asked, the list's own kept
    await ap.fill('textarea[data-side="A"]', SW_LIST); await ap.tap('button[data-action="parse"][data-side="A"]');
    await ap.waitForSelector('#attach-A');
    check('a GW app list that names its attachments: no question, 4 of 4 attached from the list', (await ap.locator('#attach-ask-A').count()) === 0 && /4 of 4 attached/.test(await at('#attach-A summary')));
    await actx.close();
  }

  // --- 1.114: gap between bases, a letter on every base, transports, stratagems in full
  if (sec(68)) {
    const kctx = await browser.newContext({ ...devices['Pixel 7'] });
    const kp = await kctx.newPage();
    kp.on('pageerror', e => consoleErrors.push(`1.114: ${e}`));
    kp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`1.114: ${m.text()}`); });
    kp.on('dialog', d => d.accept());
    await kp.goto(`${BASE}/calc/`); await kp.waitForSelector('textarea[data-side="A"]');
    await kp.fill('textarea[data-side="A"]', SW_LIST); await kp.tap('button[data-action="parse"][data-side="A"]');
    await kp.fill('textarea[data-side="B"]', ORK_LIST); await kp.tap('button[data-action="parse"][data-side="B"]');
    const kt = async (sel) => (await kp.textContent(sel)).replace(/\s+/g, ' ').trim();
    // Intel: every stratagem they can use in my turn, in full
    await kp.tap('button[data-action="view"][data-value="intel"]');
    await kp.waitForSelector('#brief');
    const watch = await kp.evaluate(() => { const f = [...document.querySelectorAll('details')].find(d => /They can do this in your turn/.test(d.querySelector('summary')?.textContent ?? '')); if (f) f.open = true; return f ? { head: f.querySelector('summary').textContent.trim(), items: [...f.querySelectorAll('[data-watch]')].map(e => e.textContent.replace(/\s+/g, ' ').trim()) } : null; });
    check('"They can do this in your turn": every one, the When and the Effect in full (no “…”)', watch && watch.items.length >= 5 && watch.items.every(t => !/…$/.test(t) && /When:.*Effect:/.test(t)) && Math.max(...watch.items.map(t => t.length)) > 260, JSON.stringify(watch?.items.map(t => t.length)));
    // Board
    await kp.tap('button[data-action="view"][data-value="board"]');
    await kp.waitForSelector('#board-svg');
    const place = async (side, name) => { await kp.locator(`button[data-action="board-place"][data-side="${side}"]`, { hasText: name }).first().tap(); };
    const toks = () => kp.evaluate(() => window.__calc.board().units);
    const setPos = (tk, x, y) => kp.evaluate(([t, px, py]) => { const s = window.__calc.board().stepTokens; s[t] = { ...(s[t] ?? {}), x: px, y: py }; document.querySelector('button[data-action="board-step"].on')?.click(); }, [tk, x, y]);
    await place('B', 'Battlewagon'); await place('B', 'Meganobz'); await place('B', 'Warboss + Boyz');
    let u = await toks();
    const W = u.find(t => /B:/.test(t.tk) && t.models.length === 1 && t.keywords.includes('TRANSPORT'))?.tk ?? u.find(t => t.tk.startsWith('B:') && t.models.length === 1).tk;
    const MN = u.find(t => t.models.length === 3).tk, BOYZ = u.find(t => t.models.length === 21).tk;
    await setPos(W, 22, 14); await setPos(MN, 30, 14); await setPos(BOYZ, 14, 20);
    // a letter on every base: Meganobz M, Boyz B, the attached Warboss W
    const letters = await kp.evaluate(([mn, bz]) => ({ mn: [...document.querySelectorAll(`[data-tok="${mn}"] .tok-letters text`)].map(t => t.textContent), bz: [...document.querySelectorAll(`[data-tok="${bz}"] .tok-letters text`)].map(t => t.textContent) }), [MN, BOYZ]);
    check('a letter on every base: the first letter of its datasheet (Meganobz M ×3; Boyz B ×20 and the attached Warboss W)', letters.mn.join('') === 'MMM' && letters.bz.filter(x => x === 'B').length === 20 && letters.bz.filter(x => x === 'W').length === 1, JSON.stringify(letters));
    // gap between bases: the Boyz, touching
    const bzSel = async () => { await kp.evaluate((t) => { window.__calc.state.board.sel = t; window.__calc.state.board.sel2 = null; document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); }, BOYZ); await kp.waitForSelector('#board-spacing'); };
    await bzSel();
    const nearest = (ms) => Math.min(...ms.map((a, i) => Math.min(...ms.filter((_, j) => j !== i).map(b => Math.hypot(a.dx - b.dx, a.dy - b.dy) - a.fp.r - b.fp.r))));
    const g0 = nearest((await toks()).find(t => t.tk === BOYZ).models);
    await kp.locator('#board-spacing button[data-value="0"]').tap();
    await kp.waitForFunction((t) => window.__calc.board().stepTokens[t]?.gap === 0, BOYZ);
    const g1 = nearest((await toks()).find(t => t.tk === BOYZ).models);
    await intoView(kp.locator('#board-spacing'));
    check('Gap between bases → Touching: the Boyz close up (nearest bases from about 1" apart to touching)', g0 > 0.4 && Math.abs(g1) < 0.02, JSON.stringify({ g0, g1 }));
    await intoView(kp.locator('#board-host'));
    await kp.screenshot({ path: join(SHOTS, 'calc_104_board_letters_gap.png') });
    // transport: select the Battlewagon, embark the Meganobz
    await kp.evaluate((t) => { window.__calc.state.board.sel = t; window.__calc.state.board.sel2 = null; document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); }, W);
    await kp.waitForSelector('#board-transport');
    check('a transport shows its passengers: 0 of 22 spaces, Orks Infantry, Mega Armour take 2', /0 of 22 spaces used/.test(await kt('#board-transport')) && /Carries Orks Infantry models/.test(await kt('#board-transport')) && /Mega Armour take 2/.test(await kt('#board-transport')));
    await kp.selectOption('select[data-input="board-embark"]', MN);
    await kp.waitForFunction((t) => window.__calc.board().stepTokens[t]?.in, MN);
    const after = await kp.evaluate(([mn, w]) => ({ onBoard: window.__calc.board().tokens.some(t => t.tk === mn), label: document.querySelector(`[data-tok="${w}"]`)?.textContent ?? '', panel: document.getElementById('board-transport')?.textContent.replace(/\s+/g, ' ') }), [MN, W]);
    check('embark: the Meganobz leave the board, the Battlewagon shows 🚚+1 and 6 of 22 spaces (Mega Armour ×2)', !after.onBoard && /🚚\+1/.test(after.label) && /6 of 22 spaces used/.test(after.panel) && /Meganobz/.test(after.panel), JSON.stringify(after));
    // a unit not placed yet can deploy inside
    const fgOpt = await kp.locator('select[data-input="board-embark"] option', { hasText: 'Flash Gitz' }).getAttribute('value');
    await kp.selectOption('select[data-input="board-embark"]', fgOpt);
    await kp.waitForFunction((t) => window.__calc.board().stepTokens[t]?.in, fgOpt);
    check('a unit not on the board can start inside (Flash Gitz): it leaves the units to place', (await kp.locator('button[data-action="board-place"]', { hasText: 'Flash Gitz' }).count()) === 0 && /11 of 22 spaces used/.test(await kt('#board-transport')));
    await intoView(kp.locator('#board-transport'));
    await kp.screenshot({ path: join(SHOTS, 'calc_105_transport.png') });
    // next turn: still inside, moves with the transport
    await kp.locator('button[data-action="board-step-add"]').tap();
    await setPos(W, 22, 24);
    check('next turn: still embarked', await kp.evaluate((t) => !!window.__calc.board().stepTokens[t]?.in, MN));
    await kp.evaluate((t) => { window.__calc.state.board.sel = t; document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); }, W);
    await kp.waitForSelector(`[data-passenger="${MN}"] button[data-action="board-disembark"]`);
    await kp.locator(`[data-passenger="${MN}"] button[data-action="board-disembark"]`).tap();
    await kp.waitForFunction((t) => window.__calc.board().tokens.some(x => x.tk === t), MN);
    const gap = await kp.evaluate(([mn, w]) => { const u = window.__calc.board().units; const a = u.find(t => t.tk === mn), b = u.find(t => t.tk === w); const r = (m) => m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.ry ?? 0, m.fp.hw ?? 0, m.fp.hh ?? 0); let best = 99; for (const x of a.models) for (const y of b.models) best = Math.min(best, Math.hypot(a.x + x.dx - b.x - y.dx, a.y + x.dy - b.y - y.dy) - r(x) - r(y)); return best; }, [MN, W]);
    const warn = await kp.textContent('#board-warnings').catch(() => '');
    check('disembark: set up within 3" of the transport, not flagged as a reserve arrival (noted as disembarking)', gap >= 0 && gap <= 3 && /disembarks from Battlewagon/.test(warn ?? '') && !/arrives/.test(warn ?? ''), JSON.stringify({ gap, warn }));
    await kctx.close();
  }

  // --- 1.115: the score shown to the opponent, a random draw they can see, stratagems usable now + the log
  if (sec(58)) {
    const pctx = await browser.newContext({ ...devices['Pixel 7'] });
    const pp = await pctx.newPage();
    pp.on('pageerror', e => consoleErrors.push(`1.115: ${e}`));
    pp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`1.115: ${m.text()}`); });
    pp.on('dialog', d => d.accept());
    await pp.goto(`${BASE}/calc/`); await pp.waitForSelector('textarea[data-side="A"]');
    await pp.fill('textarea[data-side="A"]', SW_LIST); await pp.tap('button[data-action="parse"][data-side="A"]');
    await pp.fill('textarea[data-side="B"]', ORK_LIST); await pp.tap('button[data-action="parse"][data-side="B"]');
    const pt = async (sel) => (await pp.textContent(sel)).replace(/\s+/g, ' ').trim();
    await pp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(pp);
    await pp.waitForSelector('#play-bar');
    await pp.tap('button[data-action="mission-first"][data-value="A"]').catch(() => {});
    // a random draw, full screen
    await pp.tap('#draw-random-A');
    await pp.waitForSelector('#show-draw .cf');
    const drawn = await pp.evaluate(() => window.__calc.mission().game?.A?.hand ?? []);
    const shown = await pp.getAttribute('#show-draw [data-cardface]', 'data-cardface');
    check('🎲 Draw at random: a card from the deck goes into A’s hand and is shown full screen as a card', drawn.length === 1 && drawn[0] === shown && /A · Space Wolves drew at random/.test(await pt('#show-draw .show-head')) && /From the 18 cards left/.test(await pt('#show-draw')), JSON.stringify({ drawn, shown }));
    await pp.screenshot({ path: join(SHOTS, 'calc_106_draw_random.png') });
    await pp.tap('#show-draw-again');
    await pp.waitForFunction(() => window.__calc.mission().game.A.hand.length === 2);
    check('“Draw another”: the second card of the turn, then no more offered', (await pp.locator('#show-draw-again').count()) === 0);
    await pp.tap('#show-draw button[data-action="mission-show-close"]');
    // score something, then show it to the opponent
    await pp.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
    await pp.tap('#play-show');
    await pp.waitForSelector('#show-score');
    check('📺 Show: both scores, CP and the cards in hand, the score sheet by round, nothing about odds', /5/.test(await pt('#show-total-A')) && /In hand:/.test(await pt('[data-show-side="A"]')) && /CP/.test(await pt('[data-show-side="B"]')) && /Battle round 1/.test(await pt('#show-score .show-head')) && !/%/.test(await pt('#show-score')), await pt('#show-score'));
    await pp.tap('#show-flip');
    check('↻ turns the screen to face the opponent', await pp.evaluate(() => !!document.querySelector('#show-score .show-inner.flip')));
    await pp.screenshot({ path: join(SHOTS, 'calc_107_show_opponent.png') });
    await pp.tap('#show-score button[data-action="mission-show-flip"]');
    await pp.tap('#show-close');
    // stratagems usable now: A's Shooting phase
    await pp.locator('#play-strats > summary').tap();
    await pp.tap('button[data-action="mission-phase"][data-value="shooting"]');
    await pp.waitForSelector('#play-strats[open] .strat-now');
    const sum = await pt('#play-strats > summary');
    const rowsA = await pp.$$eval('#play-strats .strat-now[data-side="A"]', els => els.map(e => e.getAttribute('data-strat')));
    const rowsB = await pp.$$eval('#play-strats .strat-now[data-side="B"]', els => els.map(e => e.getAttribute('data-strat')));
    check('Stratagems now: only the ones usable in this phase, for the player whose turn it is and for the opponent', /Shooting: A \d+, B \d+ usable/.test(sum) && rowsA.length > 0 && rowsB.length > 0, JSON.stringify({ sum, rowsA, rowsB }));
    const cpB = await pp.evaluate(() => window.__calc.mission().game.B.cp);
    const name = rowsB[0];
    await pp.locator(`#play-strats .strat-now[data-side="B"][data-strat="${name}"] button[data-action="mission-strat"]`).tap();
    await pp.waitForFunction((n) => window.__calc.mission().game.strats?.some(s => s.name === n), name);
    const after = await pp.evaluate(() => ({ cp: window.__calc.mission().game.B.cp, log: window.__calc.mission().game.strats }));
    const btn = pp.locator(`#play-strats .strat-now[data-side="B"][data-strat="${name}"] button[data-action="mission-strat"]`);
    check('Use: B spends the CP, it is logged (round, turn, phase), and it shows ✓ Used for the rest of the phase', after.cp < cpB && after.log.length === 1 && after.log[0].phase === 'shooting' && after.log[0].turn === 'A' && /✓ Used/.test(await btn.textContent()) && await btn.isDisabled(), JSON.stringify(after));
    await pp.locator('#play-strats details[data-details="mission-strat-log"] > summary').tap();
    check('the stratagem log lists it', new RegExp(`B ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(await pt('#strat-log')));
    await intoView(pp.locator('#play-strats'));
    await pp.screenshot({ path: join(SHOTS, 'calc_108_strats_now.png') });
    await pp.tap('#play-undo');
    await pp.waitForFunction(() => (window.__calc.mission().game.strats ?? []).length === 0);
    check('Undo takes it back (the CP too)', (await pp.evaluate(() => window.__calc.mission().game.B.cp)) === cpB);
    await pctx.close();
  }

  // --- 1.116: layouts stamped and measured for set-up, how an attack usually goes, saved lists against today's points
  if (sec(46)) {
    const vctx = await browser.newContext({ ...devices['Pixel 7'] });
    const vp = await vctx.newPage();
    vp.on('pageerror', e => consoleErrors.push(`1.116: ${e}`));
    vp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`1.116: ${m.text()}`); });
    vp.on('dialog', d => d.accept());
    await vp.goto(`${BASE}/calc/`); await vp.waitForSelector('textarea[data-side="A"]');
    // the library: an old Ork list (10th edition prices) against today's points
    await vp.fill('textarea[data-side="B"]', ORK_LIST); await vp.tap('button[data-action="parse"][data-side="B"]');
    check('army card: what the list costs with today’s points', /With today’s points the list costs 740 of 1000 \(listed 665\)/.test((await vp.textContent('#points-now-B')).replace(/\s+/g, ' ')));
    await vp.tap('button[data-action="open-library"][data-side="B"]');
    await vp.fill('input[data-input="lib-name"]', 'Old Orks'); await vp.tap('button[data-action="lib-save"]');
    const lp = vp.locator('.sheet .pick', { hasText: 'Old Orks' }).locator('[data-lib-points]');
    await lp.locator('summary').tap();
    const lt = (await lp.textContent()).replace(/\s+/g, ' ');
    check('📚 library: each saved list says which units cost something else now, and its total today', /4 units cost something else now: 665 → 740 of 1000/.test(lt) && /Warboss: 70 → 100/.test(lt), lt);
    await vp.screenshot({ path: join(SHOTS, 'calc_109_library_points.png') });
    await vp.tap('.sheet button[data-action="close-sheet"]');
    await vp.fill('textarea[data-side="A"]', SW_LIST); await vp.tap('button[data-action="parse"][data-side="A"]');
    // Attack: 9 in 10 / 1 in 2 / 1 in 10
    await vp.tap('button[data-action="view"][data-value="attack"]');
    await vp.waitForSelector('select[data-input="target"]');
    const tv = await vp.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /Warboss \+ Boyz/.test(o.textContent))?.value);
    await vp.selectOption('select[data-input="target"]', tv);
    await vp.tap('button[data-action="open-add"]');
    await vp.tap('.pick:has-text("Grey Hunters")');
    await vp.waitForFunction(() => !!window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
    await vp.tap('button[data-action="open-results"]');
    await vp.waitForSelector('#res-spread');
    const sp = await vp.$$eval('#res-spread tbody tr', trs => trs.map(tr => [...tr.cells].map(c => c.textContent.trim())));
    const ok = sp.length === 2 && sp.every(r => { const [a, b, c] = r.slice(1).map(x => Number(x.replace('+', ''))); return a <= b && b <= c; });
    check('Attack details: at least … 9 in 10 / 1 in 2 / 1 in 10, for models destroyed and damage (in order)', ok, JSON.stringify(sp));
    await intoView(vp.locator('#res-spread'));
    await vp.screenshot({ path: join(SHOTS, 'calc_110_attack_spread.png') });
    await vp.tap('.sheet button[data-action="close-sheet"]');
    // Board: the layout's source, and the set-up measurements
    await vp.tap('button[data-action="view"][data-value="board"]');
    await vp.waitForSelector('#board-svg');
    check('Board: the layouts’ source is stated (Event Companion v1.4, 26 redrawn, how they were checked)', /Layouts: Event Companion v1\.4 \(December 2026; 26 of the 45 layouts redrawn\)\. Checked 10 December 2026: all 45 rebuilt from the official PDF’s layout cards \(terrain areas, walls and objectives\), the printed distances first, and re-checked against them/.test((await vp.textContent('#board-layout-source')).replace(/\s+/g, ' ')));
    await vp.tap('#board-measure-chip');
    await vp.waitForSelector('#board-measure');
    const ms = await vp.evaluate(() => ({ pieces: document.querySelectorAll('#board-measure [data-measure]').length, objs: document.querySelectorAll('#board-measure [data-measure-obj]').length, first: document.querySelector('#board-measure [data-measure] text')?.textContent, n: window.__calc.board().layout }));
    check('📏 Table set-up measurements: every terrain piece and objective labelled in inches from the nearest edges', ms.pieces >= 10 && ms.objs >= 5 && /^↔[\d½¼¾]+" ↕[\d½¼¾]+"$/.test(ms.first ?? ''), JSON.stringify(ms));
    await intoView(vp.locator('#board-host'));
    await vp.screenshot({ path: join(SHOTS, 'calc_111_setup_measure.png') });
    await vctx.close();
  }

  // --- 1.117: exposure heat map — how much of the enemy can reach each square next turn; tap a square for who
  if (sec(31)) {
    const hctx = await browser.newContext({ ...devices['Pixel 7'] });
    const hp = await hctx.newPage();
    hp.on('pageerror', e => consoleErrors.push(`heat: ${e}`));
    hp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`heat: ${m.text()}`); });
    await hp.goto(`${BASE}/calc/`); await hp.waitForSelector('textarea[data-side="A"]');
    await hp.fill('textarea[data-side="A"]', SW_LIST); await hp.tap('button[data-action="parse"][data-side="A"]');
    await hp.fill('textarea[data-side="B"]', ORK_LIST); await hp.tap('button[data-action="parse"][data-side="B"]');
    await hp.tap('button[data-action="view"][data-value="board"]');
    await hp.waitForSelector('#board-svg');
    for (const n of ['Meganobz', 'Flash Gitz']) await hp.locator('button[data-action="board-place"][data-side="B"]', { hasText: n }).first().tap();
    const toks = await hp.evaluate(() => window.__calc.board().units.map(u => ({ tk: u.tk, n: u.models.length })));
    const MN = toks.find(t => t.n === 3).tk, FG = toks.find(t => t.n === 5).tk;
    await hp.evaluate(([mn, fg]) => { const s = window.__calc.board().stepTokens; s[mn] = { ...s[mn], x: 22, y: 20 }; s[fg] = { ...s[fg], x: 30, y: 14 }; document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); }, [MN, FG]);
    await hp.tap('button[data-action="board-danger"][data-value="B"]');
    await hp.tap('#board-heat-chip');
    await hp.waitForSelector('#heat-layer');
    const h = await hp.evaluate(() => ({ cells: document.querySelectorAll('#heat-layer rect').length, max: Number(document.getElementById('heat-layer').dataset.max) }));
    check('🔥 Heat map: every square the Orks can reach next turn is shaded, darkest where most of them can (shoot + charge chance)', h.cells > 200 && h.max > 1.5 && h.max <= 4, JSON.stringify(h));
    // tap an empty square next to the Meganobz (5" away): who can reach it
    await hp.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'center' }));
    const box = await hp.locator('#board-svg').boundingBox();
    const vb = await hp.evaluate(() => { const v = document.getElementById('board-svg').viewBox.baseVal, k = document.getElementById('board-ui-host') ? 40 : 1; return { x: v.x / k, y: v.y / k, w: v.width / k, h: v.height / k }; });   // table inches (BoardUI: 40 px an inch)
    const sx = box.x + (22 - vb.x) / vb.w * box.width, sy = box.y + (26 - vb.y) / vb.h * box.height;
    await hp.mouse.click(sx, sy);
    await hp.waitForSelector('#heat-at');
    const info = (await hp.textContent('#board-heat-info')).replace(/\s+/g, ' ');
    check('tap a square: the units that can reach it, with each one’s charge chance', /At 2\d" across, 2\d" down:/.test(info) && /Meganobz [^·]*charge \d+%/.test(info) && /Flash Gitz shoot/.test(info), info);
    await intoView(hp.locator('#board-host'));
    await hp.screenshot({ path: join(SHOTS, 'calc_112_heat_map.png') });
    await hctx.close();
  }

  // --- 1.160.0: a unit's own Advance rules on the danger overlay and the heat map (Njal Stormcaller's Wind Walker:
  // every gun has [ASSAULT], and it can change the Advance roll to a 6)
  if (sec(20)) {
    const actx = await browser.newContext({ ...devices['Pixel 7'] });
    const ap = await actx.newPage();
    const logs = [];
    ap.on('pageerror', e => consoleErrors.push(`advance: ${e}`));
    ap.on('console', m => { if (m.type() === 'error') consoleErrors.push(`advance: ${m.text()}`); else logs.push(m.text()); });
    await ap.goto(`${BASE}/calc/`); await ap.waitForSelector('textarea[data-side="A"]');
    const NJAL = 'Wind test (85 points)\n\nSpace Marines\nSpace Wolves\nStormlance Task Force (1 Detachment Points)\nTake and Hold\nStrike Force (2000 points)\n\nCharacters\n\nNjal Stormcaller (85 points)\n  • Warlord\n  • 1x Bolt Pistol\n';
    await ap.fill('textarea[data-side="A"]', NJAL); await ap.tap('button[data-action="parse"][data-side="A"]');
    await ap.fill('textarea[data-side="B"]', ORK_LIST); await ap.tap('button[data-action="parse"][data-side="B"]');
    await ap.tap('button[data-action="view"][data-value="board"]');
    await ap.waitForSelector('#board-svg');
    await ap.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Njal' }).first().tap();
    const nj = await ap.evaluate(() => window.__calc.board().units.find(u => u.tk.startsWith('A:')));
    await ap.evaluate(([t]) => { const s = window.__calc.board().stepTokens; s[t] = { ...s[t], x: 22, y: 50 }; document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); }, [nj.tk]);
    check('Njal Stormcaller: Wind Walker read as every gun after an Advance and a roll it can change to a 6', nj.advance?.shootAll === true && nj.advance?.six === true && JSON.stringify(nj.assaultRanges) === JSON.stringify(nj.ranges), JSON.stringify({ a: nj.advance, r: nj.ranges, ar: nj.assaultRanges }));
    await ap.tap('button[data-action="board-danger"][data-value="A"]');
    await ap.tap('button[data-action="board-danger-kind"][data-k="charge"]');
    await ap.waitForSelector('#board-svg [data-dz="shoot-advance"]');
    const adv = await ap.evaluate(async () => {
      const S = await window.__calc.mod('sight');
      const { LAYOUTS } = await window.__calc.mod('terrain-11e');
      const d = window.__calc.board(), u = d.units.find(x => x.tk.startsWith('A:'));
      const pieces = LAYOUTS.find(l => l.id === d.layout).pieces;
      const n = S.shotReachCells(u, pieces, { move: u.move, range: Math.max(...u.ranges) }).cells;
      const a = S.shotReachCells(u, pieces, { move: u.move + S.advanceMax(u.advance), range: Math.max(...u.assaultRanges) }).cells;
      let exp = 0; for (let k = 0; k < a.length; k++) if (a[k] && !n[k]) exp++;
      return { drawn: +document.querySelector('#board-svg [data-dz="shoot-advance"]').dataset.cells, exp, gun: Math.max(...u.ranges) };
    });
    check(`…its Advance hatching uses its longest gun (${adv.gun}") as if Assault: ${adv.drawn} more squares`, adv.drawn > 0 && adv.drawn === adv.exp, JSON.stringify(adv));
    check('…and the board log names the rule', logs.some(l => /shooting danger from A: .*Njal Stormcaller \(Advance up to 6", \d+" any gun - Wind Walker/.test(l)), logs.filter(l => /shooting danger/.test(l)).join(' / '));
    await ap.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    await ap.screenshot({ path: join(SHOTS, 'calc_25d_board_danger_wind_walker.png') });
    // heat map: a square only an Advance gets it to - with a roll it can change to a 6, a sure thing
    await ap.tap('#board-heat-chip');
    await ap.waitForSelector('#heat-layer');
    const ext = 0.5, ty = 50 - (7 + adv.gun + 3 + ext);
    await ap.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'center' }));
    const box = await ap.locator('#board-svg').boundingBox();
    const vb = await ap.evaluate(() => { const v = document.getElementById('board-svg').viewBox.baseVal, k = document.getElementById('board-ui-host') ? 40 : 1; return { x: v.x / k, y: v.y / k, w: v.width / k, h: v.height / k }; });   // table inches (BoardUI: 40 px an inch)
    await ap.mouse.click(box.x + (22 - vb.x) / vb.w * box.width, box.y + (ty - vb.y) / vb.h * box.height);
    await ap.waitForSelector('#heat-at');
    const info = (await ap.textContent('#board-heat-info')).replace(/\s+/g, ' ');
    check('🔥 heat map: a square past M + range lists Njal’s chance to Advance far enough and shoot (100%: a roll of 6)', /Njal Stormcaller Advance \+ shoot 100%/.test(info) && /chance to Advance far enough/.test(info), info);
    await intoView(ap.locator('#board-host'));
    await ap.screenshot({ path: join(SHOTS, 'calc_25e_heat_advance.png') });
    await ap.locator('#board-heat-info').screenshot({ path: join(SHOTS, 'calc_25f_heat_advance_info.png') });
    await actx.close();
  }

  // --- 1.117: my statistics from saved games
  if (sec(31)) {
    const sctx = await browser.newContext({ ...devices['Pixel 7'] });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`stats: ${e}`));
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`stats: ${m.text()}`); });
    sp.on('dialog', d => d.accept());
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.tap('button[data-action="parse"][data-side="B"]');
    await sp.tap('#tab-game');
    check('no finished game yet: the stats say how they will appear', /appear here once a saved game has ended/.test(await sp.textContent('#my-stats')));
    // a game: A goes first, scores, the battle is ended (it saves itself)
    await toScore(sp);
    await sp.tap('button[data-action="mission-table"]').catch(() => {});
    await sp.tap('button[data-action="view"][data-value="play"]').catch(() => {});
    await sp.waitForSelector('#play-bar');
    await sp.tap('button[data-action="mission-first"][data-value="A"]').catch(() => {});
    for (const [side, k] of [['A', 'primary'], ['A', 'primary'], ['A', 'secondary'], ['B', 'primary']]) await sp.tap(`button[data-action="mission-score-step"][data-side="${side}"][data-k="${k}"][data-delta="5"]`);
    for (let i = 0; i < 10; i++) { if (await sp.isDisabled('#play-turn-done')) break; await sp.tap('#play-turn-done'); }
    await sp.waitForFunction(() => window.__calc.mission().game?.over === true || window.__calc.state.mission?.game?.over === true);
    await sp.waitForFunction(() => window.__calc.state.games.length === 1);
    await sp.tap('#tab-game');
    await sp.waitForSelector('#game-saved');
    await sp.tap('#my-stats > summary');
    const txt = (await sp.textContent('#my-stats')).replace(/\s+/g, ' ');
    const byOpp = await sp.$$eval('#my-stats [data-stats="oppFaction"] tbody tr', trs => trs.map(t => [...t.cells].map(c => c.textContent.trim()).join(' ')));
    check('📊 My statistics: the finished game counted — 1 game, 1-0-0, the score with Battle Ready, by opponent / mission / layout / going first', /1 game, 1-0-0 \(100%\)/.test(txt) && /Average score 25–15/.test(txt) && byOpp.length === 1 && /Orks 1 1-0-0 100% 25–15/.test(byOpp[0]) && /Going first/.test(txt) && /By mission \(my primary\)/.test(txt), `${txt} | ${byOpp}`);
    await intoView(sp.locator('#my-stats'));
    await sp.screenshot({ path: join(SHOTS, 'calc_113_my_stats.png') });
    await sctx.close();
  }

  // --- 1.118: deployment drop-order drill — one unit at a time from the Defender, in a plan of its own
  if (sec(58)) {
    const dctx = await browser.newContext({ ...devices['Pixel 7'] });
    const dp = await dctx.newPage();
    dp.on('pageerror', e => consoleErrors.push(`drill: ${e}`));
    dp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`drill: ${m.text()}`); });
    await dp.goto(`${BASE}/calc/`); await dp.waitForSelector('textarea[data-side="A"]');
    await dp.fill('textarea[data-side="A"]', SW_LIST); await dp.tap('button[data-action="parse"][data-side="A"]');
    await dp.fill('textarea[data-side="B"]', ORK_LIST); await dp.tap('button[data-action="parse"][data-side="B"]');
    await dp.tap('button[data-action="view"][data-value="board"]');
    await dp.waitForSelector('#board-svg');
    // the real deployment: one Space Wolves unit already placed
    await dp.locator('button[data-action="board-place"][data-side="A"]').first().tap();
    const realTk = await dp.evaluate(() => window.__calc.board().units[0]?.tk);
    const n = await dp.evaluate(() => ({ A: window.__calc.state.armies.A.units.length, B: window.__calc.state.armies.B.units.length }));
    await dp.tap('#board-drill-ask');
    await dp.waitForSelector('#board-drill-start');
    await dp.tap('#board-drill-start button[data-first="B"]');
    await dp.waitForSelector('#board-drill');
    const t1 = (await dp.textContent('#board-drill-turn')).replace(/\s+/g, ' ');
    const sides1 = await dp.$$eval('#board-drill-tray button[data-action="board-place"]', bs => [...new Set(bs.map(b => b.dataset.side))]);
    const empty = await dp.evaluate(() => window.__calc.board().units.length);
    check('🎯 Drop drill: the Defender (B) sets up first; only B’s units are offered; the drill board starts empty', /Drop 1: B/.test(t1) && sides1.join() === 'B' && empty === 0, `${t1} | ${sides1} | on board ${empty}`);
    const left0 = (await dp.textContent('#board-drill-left')).replace(/\s+/g, ' ');
    check('units left per side, and who finishes first', left0.includes(`A ${n.A} · B ${n.B}`) && /finishes first/.test(left0), left0);
    await dp.locator('#board-drill-tray button[data-action="board-place"]').first().tap();
    const t2 = (await dp.textContent('#board-drill-turn')).replace(/\s+/g, ' ');
    const sides2 = await dp.$$eval('#board-drill-tray button[data-action="board-place"]', bs => [...new Set(bs.map(b => b.dataset.side))]);
    check('after B’s drop it is A’s turn (A’s units only)', /Drop 2: A/.test(t2) && sides2.join() === 'A', `${t2} | ${sides2}`);
    // A puts a unit in reserves: it is not set up, so A has one fewer drop; still A's turn
    await dp.locator('#board-drill-tray button[data-action="board-drill-res"]').first().tap();
    const left1 = (await dp.textContent('#board-drill-left')).replace(/\s+/g, ' ');
    const t3 = (await dp.textContent('#board-drill-turn')).replace(/\s+/g, ' ');
    check('⤓ reserves: that unit is not set up (A has one fewer to set up); still A’s drop', left1.includes(`A ${n.A - 1} · B ${n.B - 1}`) && /Drop 2: A/.test(t3) && await dp.locator('#board-drill-res button').count() === 1, `${left1} | ${t3}`);
    await dp.locator('#board-drill-tray button[data-action="board-place"]').first().tap();
    await dp.locator('#board-drill-tray button[data-action="board-place"]').first().tap();
    const t4 = (await dp.textContent('#board-drill-turn')).replace(/\s+/g, ' ');
    const log = await dp.$$eval('#board-drill-log li', ls => ls.map(l => l.textContent.trim()[0]));
    check('the order so far: B, A, B — and A to set up next', /Drop 4: A/.test(t4) && log.join('') === 'BAB', `${t4} | ${log.join('')}`);
    await dp.tap('#board-drill-undo');
    const t5 = (await dp.textContent('#board-drill-turn')).replace(/\s+/g, ' ');
    const on5 = await dp.evaluate(() => window.__calc.board().units.length);
    check('↶ Undo takes the last unit back off the board and gives that player the drop again', /Drop 3: B/.test(t5) && on5 === 2, `${t5} | on board ${on5}`);
    // reload: the drill is kept with the plan
    await dp.reload(); await dp.waitForSelector('#board-svg');
    const t6 = await dp.textContent('#board-drill-turn').catch(() => '');
    check('the drill survives a reload', /Drop 3: B/.test(t6 ?? ''), t6);
    await dp.locator('#board-drill-tray button[data-action="board-place"]').first().tap();
    await dp.evaluate(() => document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click());
    await dp.screenshot({ path: join(SHOTS, 'calc_114_drop_drill.png') });
    // the real deployment is untouched
    await dp.locator('#board-variants button[data-action="board-plan-pick"]').first().tap();
    const main = await dp.evaluate(() => window.__calc.board().units.map(u => u.tk));
    check('your real deployment (the first plan) is untouched by the drill', main.length === 1 && main[0] === realTk, JSON.stringify(main));
    await dp.locator('#board-variants button[data-action="board-plan-pick"]', { hasText: 'Drop drill' }).tap();
    await dp.tap('#board-drill-end');
    const ended = await dp.evaluate(() => ({ drill: !!document.getElementById('board-drill'), units: window.__calc.board().units.length }));
    check('End drill: the set-up stays as a plan of its own', !ended.drill && ended.units === 3, JSON.stringify(ended));
    await dctx.close();
  }

  // --- 1.119: read-only share links — the lists, the attack set-up and the board plan inside the link
  if (sec(81)) {
    const mk = async (tag) => {
      const c = await browser.newContext({ ...devices['Pixel 7'] });
      const pg = await c.newPage();
      pg.on('pageerror', e => consoleErrors.push(`${tag}: ${e}`));
      pg.on('console', m => { if (m.type() === 'error') consoleErrors.push(`${tag}: ${m.text()}`); });
      pg.on('dialog', d => d.accept());
      return { c, pg };
    };
    // the sharer: both lists, two units on the board
    const { c: c1, pg: s1 } = await mk('share-from');
    await s1.goto(`${BASE}/calc/`); await s1.waitForSelector('textarea[data-side="A"]');
    await s1.fill('textarea[data-side="A"]', SW_LIST); await s1.tap('button[data-action="parse"][data-side="A"]');
    await s1.fill('textarea[data-side="B"]', ORK_LIST); await s1.tap('button[data-action="parse"][data-side="B"]');
    await s1.tap('button[data-action="view"][data-value="board"]');
    await s1.waitForSelector('#board-svg');
    await s1.locator('button[data-action="board-place"][data-side="A"]').first().tap();
    await s1.locator('button[data-action="board-place"][data-side="B"]').first().tap();
    const mine = await s1.evaluate(() => window.__calc.board().units.map(u => `${u.tk}@${u.x},${u.y}`).sort());
    await s1.tap('#share-board');
    await s1.waitForSelector('#share-link-url');
    const url = await s1.inputValue('#share-link-url');
    const box = (await s1.textContent('#share-link-box')).replace(/\s+/g, ' ');
    check('🔗 Board → Share link: a link with the lists and plan inside it (no server)', url.startsWith(`${BASE}/calc/#s=`) && url.length < 12000 && /board plan/.test(box), `${url.length} chars | ${box.slice(0, 120)}`);
    await intoView(s1.locator('#share-link-box'));
    await s1.screenshot({ path: join(SHOTS, 'calc_115_share_link.png') });
    // the attack set-up can be shared too (Saved sheet)
    await s1.tap('button[data-action="view"][data-value="attack"]');
    await s1.waitForSelector('select[data-input="target"]');
    const tv = await s1.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /Warboss \+ Boyz/.test(o.textContent))?.value);
    await s1.selectOption('select[data-input="target"]', tv);
    await s1.tap('button[data-action="open-add"]');
    await s1.tap('.pick:has-text("Grey Hunters")');
    await s1.tap('button[data-action="open-saved"]');
    const hasAtk = await s1.locator('#share-attack').count();
    let atkUrl = '';
    if (hasAtk) { await s1.tap('#share-attack'); await s1.waitForSelector('#share-link-url'); atkUrl = await s1.inputValue('#share-link-url'); }
    check('Attack → 💾 Saved → share this set-up as a link', hasAtk === 1 && atkUrl.includes('#s='), `${hasAtk} ${atkUrl.length}`);
    await c1.close();

    // the viewer has their own list loaded; opening the link must not change it
    const { c: c2, pg: v } = await mk('share-to');
    await v.goto(`${BASE}/calc/`); await v.waitForSelector('textarea[data-side="A"]');
    await v.fill('textarea[data-side="A"]', ORK_LIST); await v.tap('button[data-action="parse"][data-side="A"]');
    const before = await v.evaluate(() => ({ main: localStorage.getItem('w40k_calc_v1'), board: localStorage.getItem('w40k_calc_board_v1') }));
    await v.goto(url);
    await v.waitForSelector('#shared-banner #shared-keep');
    await v.waitForSelector('#board-svg');
    const seen = await v.evaluate(() => window.__calc.board().units.map(u => `${u.tk}@${u.x},${u.y}`).sort());
    const banner = (await v.textContent('#shared-banner')).replace(/\s+/g, ' ');
    check('opening the link: the Board with the same units in the same places, under a read-only banner', JSON.stringify(seen) === JSON.stringify(mine) && /Shared: .*Space Wolves.*vs.*Orks.*board plan/.test(banner) && /Read-only/.test(banner), `${JSON.stringify(seen)} vs ${JSON.stringify(mine)} | ${banner.slice(0, 140)}`);
    await v.screenshot({ path: join(SHOTS, 'calc_116_shared_view.png') });
    // try something in the view (place another unit): nothing is saved
    await v.locator('button[data-action="board-place"]').first().tap();
    const during = await v.evaluate(() => ({ main: localStorage.getItem('w40k_calc_v1'), board: localStorage.getItem('w40k_calc_board_v1') }));
    check('while viewing, nothing is written to this device (own lists and plans untouched)', during.main === before.main && during.board === before.board);
    await v.tap('#shared-close');
    await v.waitForSelector('textarea[data-side="A"]');
    const after = await v.evaluate(() => ({ hash: location.hash, A: window.__calc.state.armies.A?.faction ?? null, B: window.__calc.state.armies.B?.faction ?? null, banner: !!document.getElementById('shared-banner') }));
    check('Close: back to your own lists (Orks in A, nothing in B), the link gone', after.hash === '' && /Ork/.test(after.A ?? '') && after.B === null && !after.banner, JSON.stringify(after));
    // open again and keep a copy: saved, and still there after a reload
    await v.goto(url);
    await v.waitForSelector('#shared-keep');
    await v.tap('#shared-keep');
    await v.waitForFunction(() => !document.getElementById('shared-banner'));
    await v.goto(`${BASE}/calc/`);
    // (once in CI, 2026-12-27, the tap went through and the board was not there 30 s later; cause not found, not reproduced
    // in 24 runs: tap once more, and if that does not help either, say what the page was showing)
    const openKept = async () => {
      await v.tap('button[data-action="view"][data-value="board"]').catch(() => {});
      return v.waitForSelector('#board-svg', { timeout: 10000 }).then(() => true, () => false);
    };
    const keptState = () => v.evaluate(() => JSON.stringify({ view: window.__calc?.state?.view, A: window.__calc?.state?.armies?.A?.faction ?? null, B: window.__calc?.state?.armies?.B?.faction ?? null, viewing: !!window.__calc?.state?.viewing, hash: location.hash.slice(0, 12) })).catch(e => String(e));
    if (!(await openKept())) {
      console.error(`[forensics] kept copy: no board after the first tap: ${await keptState()}`);
      if (!(await openKept())) {
        await v.screenshot({ path: join(SHOTS, 'calc_116_kept_copy_NO_BOARD.png') }).catch(() => {});
        throw new Error(`kept copy: the Board did not open after two taps: ${await keptState()}`);
      }
    }
    const kept = await v.evaluate(() => window.__calc.board().units.map(u => `${u.tk}@${u.x},${u.y}`).sort());
    check('Keep a copy: the lists and the plan are saved on this device', JSON.stringify(kept) === JSON.stringify(mine), JSON.stringify(kept));
    // a cut-short link says so
    await v.goto(url.slice(0, url.indexOf('#s=') + 40));
    await v.waitForSelector('#shared-error');
    check('a link cut short when copied says so (and changes nothing)', /incomplete or damaged/.test(await v.textContent('#shared-error')));
    // the attack link opens on the Attack tab with the same attacker and target
    await v.goto(atkUrl);
    await v.waitForSelector('#shared-keep');
    await v.waitForSelector('[data-attacker]');
    const atk = await v.evaluate(() => ({ view: window.__calc.state.view, n: document.querySelectorAll('[data-attacker]').length, txt: document.querySelector('[data-attacker]')?.textContent ?? '', tgt: document.querySelector('select[data-input="target"]')?.selectedOptions[0]?.textContent ?? '' }));
    check('an attack link opens on Attack with the same attacker and target', atk.view === 'attack' && atk.n === 1 && /Grey Hunters/.test(atk.txt) && /Warboss \+ Boyz/.test(atk.tgt), JSON.stringify({ ...atk, txt: atk.txt.slice(0, 40) }));
    await c2.close();
  }

  // --- 1.120: Scout moves planned on the Deploy step — a dashed ghost you drag, checked against 24.32
  if (sec(36)) {
    const sctx = await browser.newContext({ ...devices['Pixel 7'] });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`scout: ${e}`));
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`scout: ${m.text()}`); });
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.tap('button[data-action="parse"][data-side="B"]');
    await sp.tap('button[data-action="view"][data-value="board"]');
    await sp.waitForSelector('#board-svg');
    await sp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Scout Squad (1)' }).tap();
    await sp.waitForSelector('#board-scout');
    const head = (await sp.textContent('#board-scout')).replace(/\s+/g, ' ');
    await sp.tap('#board-scout-chip');
    await sp.waitForSelector('[data-scout]');
    const s1 = await sp.evaluate(() => ({ ok: document.querySelector('[data-scout]').dataset.ok, label: document.querySelector('[data-scout] text').textContent, panel: document.getElementById('board-scout').textContent.replace(/\s+/g, ' ') }));
    check('🏃 Scout Squad: “Plan a Scout move” draws a dashed ghost up to its Scouts distance toward the middle, legal', /Scouts \d+"/.test(head) && s1.ok === '1' && /^Scout \d\.\d"\/\d+"$/.test(s1.label) && /✓/.test(s1.panel), `${head.slice(0, 60)} | ${JSON.stringify(s1)}`);
    // drag the ghost a long way: too far, flagged
    await sp.evaluate(() => { document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); document.getElementById('board-host').scrollIntoView({ block: 'center' }); });
    const gb = await sp.locator('[data-scout] rect.scout-grab').boundingBox();
    const box = await sp.locator('#board-svg').boundingBox();
    const cx = gb.x + gb.width / 2, cy = gb.y + gb.height / 2, inch = box.width / 44;
    await sp.mouse.move(cx, cy); await sp.mouse.down();
    for (let i = 1; i <= 8; i++) await sp.mouse.move(cx, cy + i * 1.2 * inch);
    await sp.mouse.up();
    await sp.waitForFunction(() => document.querySelector('[data-scout]')?.dataset.ok === '0');
    const warn = (await sp.textContent('#board-warnings').catch(() => '')).replace(/\s+/g, ' ');
    check('dragged further than its Scout move: the ghost turns red and the step check says by how much', /Scout move: moves \d+\.\d": more than its \d+" Scout move/.test(warn), warn.slice(0, 200));
    await sp.screenshot({ path: join(SHOTS, 'calc_117_scout_move.png') });
    const scoutPos = await sp.evaluate(() => { const k = Object.keys(window.__calc.board().stepTokens).find(t => window.__calc.board().stepTokens[t].scout); return { k, ...window.__calc.board().stepTokens[k].scout }; });
    await sp.tap('button[data-action="board-step-add"]');
    const t1 = await sp.evaluate((k) => window.__calc.board().stepTokens[k], scoutPos.k);
    check('＋ Next turn: Turn 1 starts where the Scout move ends', Math.abs(t1.x - scoutPos.x) < 0.01 && Math.abs(t1.y - scoutPos.y) < 0.01 && !t1.scout, JSON.stringify({ t1, scoutPos }));
    const ghostT1 = await sp.locator('[data-scout]').count();
    check('no Scout ghosts on Turn 1 (pre-game only)', ghostT1 === 0, String(ghostT1));
    await sctx.close();
  }

  // --- 1.121: list gap-finder — the whole list against eight fixed reference targets
  if (sec(18)) {
    const gctx = await browser.newContext({ ...devices['Pixel 7'] });
    const gp = await gctx.newPage();
    gp.on('pageerror', e => consoleErrors.push(`gaps: ${e}`));
    gp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`gaps: ${m.text()}`); });
    await gp.goto(`${BASE}/calc/`); await gp.waitForSelector('textarea[data-side="A"]');
    await gp.fill('textarea[data-side="A"]', SW_LIST); await gp.tap('button[data-action="parse"][data-side="A"]');
    await gp.tap('#gaps-A');
    await gp.waitForSelector('#gaps-host');
    await gp.waitForFunction(() => /matchups · 1,000 rolls each/.test(document.getElementById('gaps-progress')?.textContent ?? ''), null, { timeout: 180000 });
    const rows = await gp.$$eval('.gap-row', rs => rs.map(r => ({ id: r.dataset.gap, level: r.dataset.level, txt: r.textContent.replace(/\s+/g, ' ').trim() })));
    const num = (r) => Number(r.txt.match(/A turn removes ([\d.]+) of these/)?.[1]);
    const horde = rows.find(r => r.id === 'horde'), knight = rows.find(r => r.id === 'knight');
    check('🔍 What is this list missing: eight reference targets, each with what a turn removes and the best units', rows.length === 8 && rows.every(r => /A turn removes [\d.]+ of these: shooting [\d.]+ · fight [\d.]+/.test(r.txt)) && /Best: /.test(horde.txt), JSON.stringify(rows.map(r => `${r.id}:${r.level}:${num(r)}`)));
    check('a horde of light infantry comes off far more easily than a Knight (sanity of the numbers)', num(horde) > 1.5 * num(knight) && num(knight) > 0, `${num(horde)} vs ${num(knight)}`);
    check('the weakest matchup is flagged', rows.filter(r => / · weakest/.test(r.txt)).length >= 1, rows.map(r => r.txt.slice(0, 30)).join(' | '));
    await gp.screenshot({ path: join(SHOTS, 'calc_118_list_gaps.png') });
    await gctx.close();
  }

  // --- 1.122: printable game-day sheet (Intel → 🖨): their units, tricks, stratagems, my army by phase; no rule text
  if (sec(31)) {
    const pctx = await browser.newContext({ ...devices['Pixel 7'] });
    const pp = await pctx.newPage();
    pp.on('pageerror', e => consoleErrors.push(`print: ${e}`));
    pp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`print: ${m.text()}`); });
    await pp.goto(`${BASE}/calc/`); await pp.waitForSelector('textarea[data-side="A"]');
    await pp.fill('textarea[data-side="A"]', SW_LIST); await pp.tap('button[data-action="parse"][data-side="A"]');
    await pp.fill('textarea[data-side="B"]', ORK_LIST); await pp.tap('button[data-action="parse"][data-side="B"]');
    await pp.tap('button[data-action="view"][data-value="intel"]');
    await pp.tap('#open-print');
    await pp.waitForSelector('#print-preview .ps');
    const pv = await pp.evaluate(() => {
      const el = document.getElementById('print-preview');
      return { nB: window.__calc.state.armies.B.units.length, txt: el.textContent.replace(/\s+/g, ' '), units: el.querySelectorAll('.ps-t tbody tr').length, boxes: el.querySelectorAll('.ps-box').length, h2: [...el.querySelectorAll('h2')].map(h => h.textContent) };
    });
    check('🖨 Intel → Game-day sheet: their units (one row each), plan-around notes, their stratagems by turn, your army by phase', pv.units === pv.nB && pv.h2.includes('Their units') && pv.h2.includes('Their stratagems in your turn') && pv.h2.includes('Your army, phase by phase') && /Warboss \+ Boyz/.test(pv.txt) && /M6" T5 Sv5\+ W1 OC2/.test(pv.txt), JSON.stringify({ units: pv.units, h2: pv.h2, sample: pv.txt.slice(0, 200) }));
    // no rule text: the stratagem "When:" / "Effect:" lines of the Intel tab are not on the sheet
    const strats = await pp.evaluate(() => window.__calc.state.armies.B && document.querySelector('#print-preview').textContent);
    check('names, costs and phases only: no “When:” / “Effect:” rule text on the sheet; once-per-battle rules get a ☐', !/When:|Effect:/.test(strats) && pv.boxes >= 1, `boxes ${pv.boxes}`);
    await pp.screenshot({ path: join(SHOTS, 'calc_119_print_sheet.png') });
    // the printed page: only the sheet (print media)
    await pp.evaluate(() => { window.print = () => { window.__printed = true; }; });
    await pp.tap('#print-go');
    await pp.emulateMedia({ media: 'print' });
    const printed = await pp.evaluate(() => ({ called: !!window.__printed, root: getComputedStyle(document.getElementById('print-root')).display, app: getComputedStyle(document.getElementById('app') ?? document.querySelector('main')).display, rows: document.querySelectorAll('#print-root .ps-t tbody tr').length }));
    check('Print: only the sheet is printed (the app is hidden in print)', printed.called && printed.root === 'block' && printed.rows === pv.nB, JSON.stringify(printed));
    const pdf = await pp.pdf({ format: 'A4' }).catch(() => null);
    check('it prints as a PDF', !!pdf && pdf.length > 5000, String(pdf?.length));
    if (pdf) { const { writeFileSync } = await import('fs'); writeFileSync(join(SHOTS, 'calc_119_print_sheet.pdf'), pdf); }
    await pp.emulateMedia({ media: 'screen' });
    await pctx.close();
  }

  // --- 1.123: what a unit can see (shaded squares) and hull sizes you measured
  if (sec(31)) {
    const vctx = await browser.newContext({ ...devices['Pixel 7'] });
    const vp = await vctx.newPage();
    vp.on('pageerror', e => consoleErrors.push(`see: ${e}`));
    vp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`see: ${m.text()}`); });
    await vp.goto(`${BASE}/calc/`); await vp.waitForSelector('textarea[data-side="A"]');
    await vp.fill('textarea[data-side="A"]', SW_LIST); await vp.tap('button[data-action="parse"][data-side="A"]');
    await vp.fill('textarea[data-side="B"]', ORK_LIST); await vp.tap('button[data-action="parse"][data-side="B"]');
    await vp.tap('button[data-action="view"][data-value="board"]');
    await vp.waitForSelector('#board-svg');
    await vp.locator('button[data-action="board-place"][data-side="A"]', { hasText: 'Grey Hunters' }).tap();
    await vp.tap('button[data-action="board-ring"][data-k="see"]');
    await vp.waitForSelector('#see-layer');
    const note = await vp.textContent('#board-see-note').catch(() => '');
    const seen = await vp.evaluate(() => ({ n: Number(document.getElementById('see-layer').dataset.seen), rects: document.querySelectorAll('#see-layer rect').length }));
    check('👁 What it can see: the squares where a model would be visible to the unit are shaded (terrain hides the rest)', seen.n > 200 && seen.n < 2640 && seen.rects > 10 && /not a table ruling/.test(note), JSON.stringify(seen));
    await vp.evaluate(() => { document.querySelector('button[data-action="board-zoom"][data-z="0"]')?.click(); document.getElementById('board-host').scrollIntoView({ block: 'start' }); });
    await vp.screenshot({ path: join(SHOTS, 'calc_120_what_it_sees.png') });
    // hull: the Battlewagon has no hull size in the data; enter the one you measured
    await vp.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Battlewagon' }).tap();
    await vp.waitForSelector('#board-hull');
    const before = (await vp.textContent('#board-hull')).replace(/\s+/g, ' ');
    const inp = vp.locator('#board-hull input[data-dim="l"]');
    await inp.fill('9'); await inp.dispatchEvent('change');
    await vp.waitForFunction(() => /your measurement/.test(document.getElementById('board-hull')?.textContent ?? ''));
    const fp = await vp.evaluate(() => { const u = window.__calc.board().units.find(t => t.tk.startsWith('B:') && t.models[0]?.fp?.shape === 'rect'); return u?.models[0]?.fp ?? null; });
    check('Hull: “rough size” until you enter your model’s length × width; the board then measures from it', /rough size/.test(before) && fp?.measured && Math.abs(fp.hw - 4.5) < 0.01, JSON.stringify({ before: before.slice(0, 80), fp }));
    await vp.reload(); await vp.waitForSelector('#board-svg');
    const kept = await vp.evaluate(() => JSON.parse(localStorage.getItem('w40k_calc_hulls_v1') ?? '{}'));
    check('the hull size is kept on this device', Object.values(kept).some(h => h.l === 9), JSON.stringify(kept));
    await vctx.close();
  }

  // --- tablet Board in three columns (1.127.0): me | map | opponent; portrait: map on top, armies below
  if (sec(85)) {
    const tctx3 = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const tp3 = await tctx3.newPage();
    tp3.on('pageerror', e => consoleErrors.push(`tri: ${e}`));
    tp3.on('console', m => { if (m.type() === 'error') consoleErrors.push(`tri: ${m.text()}`); });
    const t3 = async (q) => (await tp3.textContent(q)).replace(/\s+/g, ' ').trim();
    const bs = () => tp3.evaluate(() => ({ sel: window.__calc.board().sel, sel2: window.__calc.board().sel2, danger: window.__calc.state.board.danger ?? null, arrive: window.__calc.state.board.arrive ?? null }));
    const rect = (q) => tp3.evaluate((qq) => { const b = document.querySelector(qq)?.getBoundingClientRect(); return b ? { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width } : null; }, q);
    await tp3.goto(`${BASE}/calc/`); await tp3.waitForSelector('textarea[data-side="A"]');
    await tp3.fill('textarea[data-side="A"]', SW_LIST); await tp3.tap('button[data-action="parse"][data-side="A"]');
    await tp3.fill('textarea[data-side="B"]', ORK_LIST); await tp3.tap('button[data-action="parse"][data-side="B"]');
    await tp3.tap('button[data-action="view"][data-value="board"]');
    await tp3.waitForSelector('#board-tri');
    // Deploy: each army's disposition and its units to place, in its own column
    check('tablet Board: three columns — my army (A) left, the map in the middle, B right; no dock',
      (await tp3.locator('#board-army-A.tri-l').count()) === 1 && (await tp3.locator('#board-army-B.tri-r').count()) === 1 && (await tp3.locator('#board-dock').count()) === 0);
    check('Deploy step: each column has its Force Disposition and the units still to place',
      (await tp3.locator('#board-army-A select[data-input="board-disp"]').count()) === 1 && (await tp3.locator('#board-army-B select[data-input="board-disp"]').count()) === 1
      && /Plays Battlefield Dominance/.test(await t3('#board-army-B')) && (await tp3.locator('#board-army-A button.tri-unit[data-action="board-place"]').count()) === 8);
    await tp3.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    await tp3.locator('#board-army-B button[data-action="board-place"]', { hasText: 'Warboss + Boyz' }).tap();
    await tp3.evaluate(() => window.scrollTo(0, 0));
    await tp3.screenshot({ path: join(SHOTS, 'calc_126_tablet_deploy.png') });
    await tp3.tap('button[data-action="board-step-add"]');
    // the lists select units: mine, then theirs as the target -> the matchup card in their column
    const gh = await tp3.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('A:')).tk);
    const wb = await tp3.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('B:')).tk);
    // placing the Warboss selected it: a tap on its row again clears the selection (as on the map)
    { const cur = (await bs()).sel; if (cur) await tp3.locator(`button[data-action="board-pick"][data-tk="${cur}"]`).tap(); }
    check('a tap on the selected unit\'s row clears the selection', (await bs()).sel === null);
    await tp3.locator(`#board-army-A button[data-action="board-pick"][data-tk="${gh}"]`).tap();
    check('a tap on my unit in my list selects it: its panel opens under its row, rings first, position folded',
      (await bs()).sel === gh && (await tp3.locator('#board-army-A .tri-selbox #board-panel button[data-action="board-ring"][data-k="move"]').count()) === 1 && (await tp3.locator('#board-pos-box').count()) === 0);
    await tp3.tap('#board-pos-toggle');
    check('"Position · facing · formation" unfolds the facing, nudge and formation controls', (await tp3.locator('#board-pos-box button[data-action="board-rotate"]').count()) === 4 && (await tp3.locator('#board-pos-box button[data-action="board-formation"]').count()) > 0);
    await tp3.locator('#board-pos-box button[data-action="board-rotate"][data-deg="45"]').tap();
    check('…and stays open while I use them', (await tp3.locator('#board-pos-box').count()) === 1 && /Facing 45°/.test(await t3('#board-pos-box')));
    await tp3.tap('#board-pos-toggle');
    await tp3.locator('#board-panel button[data-action="board-ring"][data-k="move"]').tap();
    await tp3.locator(`#board-army-B button[data-action="board-pick"][data-tk="${wb}"]`).tap();
    const st3 = await bs();
    check('a tap on their unit in their list makes it the target: the matchup card is at the top of their column, with Shoot → / Fight →',
      st3.sel === gh && st3.sel2 === wb && (await tp3.locator('#board-army-B #board-pair #board-gap').count()) === 1 && (await tp3.locator('#board-army-B #board-pair button[data-action="board-attack"]').count()) >= 2
      && (await tp3.locator('#board-army-A #board-pair').count()) === 0 && (await tp3.locator('#board-army-B .tri-unit.tgt').count()) === 1, JSON.stringify(st3));
    await tp3.evaluate(() => window.scrollTo(0, 0));
    await tp3.screenshot({ path: join(SHOTS, 'calc_127_tablet_turn.png') });
    // per-army overlays
    await tp3.tap('#board-danger-B');
    check('"⚠ Danger" in B\'s column shows where B can reach next turn, with its options in that column', (await bs()).danger === 'B' && (await tp3.locator('#board-svg #danger-layer[data-from="B"]').count()) === 1 && (await tp3.locator('#board-army-B #board-heat-chip').count()) === 1);
    await tp3.tap('#board-danger-B');
    await tp3.tap('#board-arrive-A');
    check('"⇣ Reserves" in my column shows where my reserves can arrive', (await bs()).arrive === 'A' && (await tp3.locator('#board-army-A #board-arrive-note').count()) === 1);
    await tp3.tap('#board-arrive-A');
    check('…and off again', (await bs()).danger === null && (await bs()).arrive === null);
    const lay = { map: await rect('#board-host'), l: await rect('#board-army-A'), r: await rect('#board-army-B'), vh: await tp3.evaluate(() => innerHeight) };
    check('the map sits between the two armies and fits on screen', lay.l.r <= lay.map.l + 2 && lay.r.l >= lay.map.r - 2 && lay.map.b <= lay.vh && lay.map.w > 400, JSON.stringify(lay));
    // "I am B" on the Mission tab: my army moves to the left
    await tp3.tap('button[data-action="view"][data-value="setup"]');
    await tp3.tap('button[data-action="view"][data-value="setup"]');
    await tp3.tap('button[data-action="mission-me"][data-value="B"]');
    await tp3.tap('button[data-action="view"][data-value="board"]');
    await tp3.waitForSelector('#board-tri');
    check('"I am B": B is the left column, marked (me)', (await tp3.locator('#board-army-B.tri-l').count()) === 1 && (await tp3.locator('#board-army-A.tri-r').count()) === 1 && /\(me\)/.test(await t3('#board-army-B')));
    await tp3.tap('button[data-action="view"][data-value="setup"]');
    await tp3.tap('button[data-action="mission-me"][data-value="A"]');
    // portrait tablet: the map on top, the two armies side by side below it
    await tp3.setViewportSize({ width: 712, height: 1138 });
    await tp3.tap('button[data-action="view"][data-value="board"]');
    await tp3.waitForSelector('#board-tri');
    const por = { map: await rect('#board-host'), l: await rect('#board-army-A'), r: await rect('#board-army-B') };
    check('portrait tablet: the map on top, my army and theirs side by side under it', por.l.t >= por.map.b - 2 && Math.abs(por.l.t - por.r.t) < 2 && por.l.r <= por.r.l + 2 && por.map.w > 500, JSON.stringify(por));
    await intoView(tp3.locator('#board-army-A'));
    await tp3.evaluate(() => window.scrollBy(0, -380));
    await tp3.screenshot({ path: join(SHOTS, 'calc_128_tablet_portrait.png') });
    await tctx3.close();
    // phones keep the one-column board with the dock
    const pctx3 = await browser.newContext({ ...devices['Pixel 7'] });
    const pp3 = await pctx3.newPage();
    await pp3.goto(`${BASE}/calc/`); await pp3.waitForSelector('textarea[data-side="A"]');
    await pp3.fill('textarea[data-side="A"]', SW_LIST); await pp3.tap('button[data-action="parse"][data-side="A"]');
    await pp3.fill('textarea[data-side="B"]', ORK_LIST); await pp3.tap('button[data-action="parse"][data-side="B"]');
    await pp3.tap('button[data-action="view"][data-value="board"]');
    await pp3.waitForSelector('#board-svg');
    check('phone: the board stays one column (no army columns), with its tray of units to place', (await pp3.locator('#board-tri').count()) === 0 && (await pp3.locator('#board-tray').count()) === 1);
    await pctx3.close();
  }

  // --- 1.125: 📐 base-to-base measuring on a table photo. A synthetic tablet photo of the table taken from one end
  // (perspective, 2400 px wide) with a 32 mm base at (12, 20) and a 40 mm base at (24, 34): truth 17.02" edge to edge.
  if (MAIN) {
    const { writeFileSync } = await import('fs');
    const mctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: true });
    const mp = await mctx.newPage();
    mp.on('pageerror', e => consoleErrors.push(`meas: ${e}`));
    mp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`meas: ${m.text()}`); });
    await mp.goto(`${BASE}/calc/`); await mp.waitForSelector('textarea[data-side="A"]');
    await mp.fill('textarea[data-side="A"]', SW_LIST); await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.fill('textarea[data-side="B"]', ORK_LIST); await mp.tap('button[data-action="parse"][data-side="B"]');
    await mp.tap('button[data-action="view"][data-value="board"]');
    await mp.waitForSelector('#board-svg');
    const A = { x: 12, y: 20, mm: 32 }, Bb = { x: 24, y: 34, mm: 40 };
    const truth = Math.hypot(Bb.x - A.x, Bb.y - A.y) - (A.mm + Bb.mm) / 25.4 / 2;
    const PC = [[620, 260], [1780, 270], [2330, 1640], [80, 1620]]; // table corners in the 2400x1700 photo
    const b64 = await mp.evaluate(async ([pc, a, b]) => {
      const P = await window.__calc.mod('photo');
      const K = 40; // px per inch on the flat table image
      const bc = document.createElement('canvas'); bc.width = 44 * K; bc.height = 60 * K;
      const g = bc.getContext('2d');
      g.fillStyle = '#7d8f5a'; g.fillRect(0, 0, bc.width, bc.height);              // mat
      g.fillStyle = '#6b5b4a'; g.fillRect(16 * K, 26 * K, 8 * K, 5 * K);           // a ruin footprint
      const base = (p, col) => { g.fillStyle = '#222'; g.beginPath(); g.arc(p.x * K, p.y * K, p.mm / 25.4 / 2 * K, 0, 7); g.fill(); g.fillStyle = col; g.beginPath(); g.arc(p.x * K, p.y * K, p.mm / 25.4 / 2 * K * 0.8, 0, 7); g.fill(); };
      base(a, '#ff00ff'); base(b, '#00ffff');
      const H = P.homography(pc, [[0, 0], [44 * K, 0], [44 * K, 60 * K], [0, 60 * K]]);
      const out = P.warpToBoard(g.getImageData(0, 0, bc.width, bc.height), H, { w: 2400, h: 1700 }, 1);
      for (let i = 0; i < out.data.length; i += 4) if (out.data[i + 3] === 0) { out.data[i] = 50; out.data[i + 1] = 40; out.data[i + 2] = 32; out.data[i + 3] = 255; }
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1700;
      c.getContext('2d').putImageData(new ImageData(out.data, 2400, 1700), 0, 0);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, [PC, A, Bb]);
    const file = join(SHOTS, 'calc_synthetic_measure_photo.jpg');
    writeFileSync(file, Buffer.from(b64, 'base64'));
    await intoView(mp.locator('#board-photo-bar'));
    await mp.setInputFiles('input[data-input="board-photo"]', file);
    await mp.waitForSelector('.photo-ov #photo-svg image');
    const imgToScreen = (x, y) => mp.evaluate(([ix, iy]) => { const svg = document.getElementById('photo-svg'); const pt = svg.createSVGPoint(); pt.x = ix; pt.y = iy; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    for (const i of [0, 1, 2, 3]) { const q = await imgToScreen(...PC[i]); await mp.mouse.click(q.x, q.y); }
    await mp.click('.photo-ov [data-ov="ok"]');
    await mp.waitForSelector('#board-svg #board-photo', { timeout: 20000 });
    await mp.click('button[data-action="board-photo-map"][data-value="photo"]');
    // where the bases show on the flattened photo (what you line the circles up with)
    const seen = await mp.evaluate(async () => {
      const im = document.querySelector('#board-svg #board-photo');
      const img = new Image(); img.src = im.getAttribute('href'); await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data, ppi = c.width / 44;
      const cen = (test) => { let n = 0, sx = 0, sy = 0; for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const o = (y * c.width + x) * 4; if (test(d[o], d[o + 1], d[o + 2])) { n++; sx += x; sy += y; } } return n ? { x: (sx / n + 0.5) / ppi, y: (sy / n + 0.5) / ppi } : null; };
      return { a: cen((r, gg, b) => r > 190 && gg < 110 && b > 190), b: cen((r, gg, b) => r < 110 && gg > 190 && b > 190) };
    });
    await mp.click('button[data-action="board-mode"][data-value="meas"]');
    await mp.evaluate(() => document.getElementById('board-host').scrollIntoView({ block: 'start' }));
    const toScreen = (x, y) => mp.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const pa = await toScreen(seen.a.x, seen.a.y); await mp.mouse.click(pa.x, pa.y);
    const pb = await toScreen(seen.b.x, seen.b.y); await mp.mouse.click(pb.x, pb.y);
    await mp.click('#board-meas-mm-b button[data-value="40"]');
    await mp.waitForSelector('#board-meas-edge');
    const edgeTxt = (await mp.textContent('#board-meas-edge')).replace(/\s+/g, ' ');
    const val = Number(edgeTxt.match(/([\d.]+)"/)?.[1]), pm = Number(edgeTxt.match(/± ([\d.]+)"/)?.[1]);
    check(`📐 Bases on a table photo: base to base ${val}" ± ${pm}" — the real distance (${truth.toFixed(2)}") is inside it`, Number.isFinite(val) && Number.isFinite(pm) && Math.abs(val - truth) <= pm + 0.05 && pm < 0.6, JSON.stringify({ edgeTxt, truth, seen }));
    const lab = await mp.textContent('#meas-label');
    check('the distance is on the map too, between the two base circles', /\d+\.\d" ±\d\.\d/.test(lab), lab);
    // Point: measuring to a spot drops the base radius
    await mp.click('#board-meas-mm-b button[data-value="0"]');
    const pt = Number((await mp.textContent('#board-meas-edge')).match(/([\d.]+)"/)?.[1]);
    check('“Point” for B measures to the spot (40 mm radius no longer taken off: +0.8")', Math.abs(pt - val - 40 / 25.4 / 2) < 0.15, `${pt} vs ${val}`);
    await mp.click('#board-meas-mm-b button[data-value="40"]');
    await mp.evaluate(() => { document.querySelector('button[data-action="board-zoom"][data-z="0.7"]')?.click(); });
    await mp.screenshot({ path: join(SHOTS, 'calc_121_photo_measure.png') });
    await mctx.close();
  }

  // --- 1.126: AR measuring test page (/calc/ar-test.html). Real AR needs a device with ARCore: here (1) a browser
  // without AR must say so, and (2) with a STAND-IN WebXR device (scripted hit-test points; no camera, no ARCore)
  // the page's own logic must measure, record and drift-test correctly. (2) is not a test of real AR accuracy.
  if (sec(59)) {
    const actx = await browser.newContext({ ...devices['Pixel 7'] });
    const ap = await actx.newPage();
    ap.on('pageerror', e => consoleErrors.push(`ar: ${e}`));
    await ap.goto(`${BASE}/calc/ar-test.html`);
    await ap.waitForFunction(() => !/Checking/.test(document.getElementById('support').textContent));
    const sup = (await ap.textContent('#support')).replace(/\s+/g, ' ');
    check('AR test page: on a browser without AR it says so, and Start AR stays off', /✗/.test(sup) && await ap.isDisabled('#start'), sup.slice(0, 160));
    await actx.close();

    const sctx = await browser.newContext({ ...devices['Pixel 7'] });
    await sctx.addInitScript(() => {
      // a stand-in WebXR device: hit-test returns window.__hit (metres); select is fired by window.__tap()
      const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      window.__hit = [0, 0, -0.5];
      class FakeSession extends EventTarget {
        constructor() { super(); this.enabledFeatures = ['hit-test', 'local', 'dom-overlay']; this.renderState = {}; this.ended = false; this.inputSources = []; this.environmentBlendMode = 'alpha-blend'; }
        updateRenderState(s) { Object.assign(this.renderState, s); }
        async requestReferenceSpace() { return {}; }
        async requestHitTestSource() { return {}; }
        requestAnimationFrame(cb) { if (!this.ended) setTimeout(() => cb(performance.now(), frame), 16); return 1; }
        async end() { this.ended = true; this.dispatchEvent(new Event('end')); }
      }
      const frame = {
        getViewerPose: () => ({ views: [{ projectionMatrix: I, transform: { inverse: { matrix: I } } }] }),
        getHitTestResults: () => [{ getPose: () => ({ transform: { position: { x: window.__hit[0], y: window.__hit[1], z: window.__hit[2] } } }) }],
        getPose: () => null,
      };
      window.XRWebGLLayer = class { constructor() { this.framebuffer = null; } getViewport() { return { x: 0, y: 0, width: 100, height: 100 }; } };
      Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => (window.__session = new FakeSession()) }, configurable: true });
      window.__tap = () => window.__session.dispatchEvent(new Event('select'));
    });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`ar-stub: ${e}`));
    await sp.goto(`${BASE}/calc/ar-test.html`);
    await sp.waitForFunction(() => !document.getElementById('start').disabled);
    await sp.tap('#start');
    await sp.waitForFunction(() => document.getElementById('ov').classList.contains('on'));
    // a 24" tape: 0 at x = 0, the 24" mark at x = 0.6096 m; the stand-in reads 24.2"
    const M = 0.0254;
    await sp.evaluate(() => { window.__hit = [0, 0, -0.5]; });
    await sp.waitForTimeout(80); await sp.evaluate(() => window.__tap());
    await sp.evaluate((m) => { window.__hit = [24.2 * m, 0, -0.5]; }, M);
    await sp.waitForTimeout(80); await sp.evaluate(() => window.__tap());
    await sp.waitForFunction(() => /24\.20"/.test(document.getElementById('ov-dist').textContent));
    await sp.fill('#ov-true', '24');
    await sp.click('#ov-record');
    // drift: the same spot marked twice, 0.3" apart
    await sp.click('#ov-drift');
    await sp.evaluate(() => { window.__hit = [0.2, 0, -0.4]; }); await sp.waitForTimeout(80); await sp.evaluate(() => window.__tap());
    await sp.evaluate((m) => { window.__hit = [0.2 + 0.3 * m, 0, -0.4]; }, M); await sp.waitForTimeout(80); await sp.evaluate(() => window.__tap());
    await sp.waitForTimeout(80);
    await sp.screenshot({ path: join(SHOTS, 'calc_122_ar_test_stub.png') });
    await sp.click('#ov-end');
    await sp.waitForFunction(() => !document.getElementById('ov').classList.contains('on'));
    const res = await sp.evaluate(() => JSON.parse(localStorage.getItem('w40k_calc_artest_v1')));
    const sum = (await sp.textContent('#summary')).replace(/\s+/g, ' ');
    check('stand-in AR: 2 taps on a 24" tape read 24.20", Record logs +0.20"; a drift test logs 0.30"', res.length === 2 && res[0].kind === 'distance' && Math.abs(res[0].errIn - 0.2) < 0.01 && res[1].kind === 'drift' && Math.abs(res[1].measIn - 0.3) < 0.01 && /average error 0\.20"/.test(sum), JSON.stringify({ res, sum }));
    await sctx.close();
  }

  // --- 1.129: live AR on the Board (🥽 AR). Without AR: a clear message. With a STAND-IN WebXR device (scripted
  // hit-test points, a camera looking straight down; no ARCore, no camera image): corners pin the board, the
  // readouts are in board inches, measuring and rings work, and the overlay is drawn where the table is.
  if (sec(93)) {
    // 1. no AR on this browser
    const nctx = await browser.newContext({ ...devices['Pixel 7'] });
    const np = await nctx.newPage();
    np.on('pageerror', e => consoleErrors.push(`arlive: ${e}`));
    await np.goto(`${BASE}/calc/`); await np.waitForSelector('textarea[data-side="A"]');
    await np.fill('textarea[data-side="A"]', SW_LIST); await np.tap('button[data-action="parse"][data-side="A"]');
    await np.fill('textarea[data-side="B"]', ORK_LIST); await np.tap('button[data-action="parse"][data-side="B"]');
    await np.tap('button[data-action="view"][data-value="board"]');
    await np.waitForSelector('#board-ar');
    const msg = await new Promise((res) => { np.once('dialog', async d => { res(d.message()); await d.dismiss(); }); np.tap('#board-ar'); });
    check('🥽 AR on a browser without AR: says what it needs and points to 📐 Bases', /cannot run AR/.test(msg) && /ARCore/.test(msg) && /Bases/.test(msg), msg);
    await nctx.close();

    // 2. stand-in AR device
    const M = 0.0254;
    const sctx = await browser.newContext({ viewport: { width: 600, height: 820 }, deviceScaleFactor: 1, hasTouch: true });
    await sctx.addInitScript(() => {
      // camera straight down over a table lying on y = 0 (x across, z down the 60" edge), orthographic
      const x0 = -0.05, x1 = 1.17, z0 = -0.05, z1 = 1.57, xr = x1 - x0, zr = z1 - z0;
      const P = new Float32Array([2 / xr, 0, 0, 0, 0, 0, 0, 0, 0, -2 / zr, 0, 0, -(x0 + x1) / xr, (z0 + z1) / zr, 0, 1]);
      const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      window.__hit = [0.5, 0, 0.5];
      class FakeSession extends EventTarget {
        constructor() { super(); this.enabledFeatures = ['hit-test', 'local', 'dom-overlay']; this.renderState = {}; this.ended = false; }
        updateRenderState(s) { Object.assign(this.renderState, s); }
        async requestReferenceSpace() { return {}; }
        async requestHitTestSource() { return {}; }
        // (as a real session: no frame after the session ends, and a frame can be cancelled)
        requestAnimationFrame(cb) { return this.ended ? 0 : setTimeout(() => { if (!this.ended) cb(performance.now(), frame); }, 30); }
        cancelAnimationFrame(id) { clearTimeout(id); }
        async end() { this.ended = true; this.dispatchEvent(new Event('end')); }
      }
      const frame = {
        // (window.__P / __V / __Vi: another camera, for a picture from the side)
        getViewerPose: () => ({ views: [{ projectionMatrix: window.__P ?? P, transform: { matrix: window.__V ?? I, inverse: { matrix: window.__Vi ?? I } } }] }),
        getHitTestResults: () => (window.__hit ? [{ getPose: () => ({ transform: { position: { x: window.__hit[0], y: window.__hit[1], z: window.__hit[2] } } }) }] : []),
        getPose: () => null,
      };
      window.XRWebGLLayer = class { constructor() { this.framebuffer = null; this.framebufferWidth = 600; this.framebufferHeight = 820; } getViewport() { return { x: 0, y: 0, width: 600, height: 820 }; } };
      delete window.XRWebGLBinding;   // (no WebXR layers on the stand-in: Three.js uses the XRWebGLLayer)
      Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => (window.__session = new FakeSession()) }, configurable: true });
      window.__tap = () => window.__session.dispatchEvent(new Event('select'));
    });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`arlive-stub: ${e}`));
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`arlive-stub: ${m.text()}`); });
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.click('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.click('button[data-action="parse"][data-side="B"]');
    await sp.click('button[data-action="view"][data-value="board"]');
    await sp.waitForSelector('#board-svg');
    for (const n of ['Grey Hunters', 'Thunderwolf Cavalry (1)']) await sp.locator('button[data-action="board-place"][data-side="A"]', { hasText: n }).first().click();
    await sp.locator('button[data-action="board-place"][data-side="B"]').first().click();
    await sp.click('#board-ar');
    await sp.waitForFunction(() => document.body.classList.contains('ar-on') && window.__ar);
    // show the GL canvas under the overlay (the stand-in has no camera image)
    await sp.addStyleTag({ content: 'body.ar-on > #ar-canvas { display: block !important; position: fixed; inset: 0; z-index: 9998; background: #3a4a2a; }' });
    await sp.evaluate(() => { const c = document.getElementById('ar-canvas'); c.width = 600; c.height = 820; });
    // point the stand-in at a spot, and wait for a frame to read it (the reticle there) before tapping
    const aim = async (pt) => {
      await sp.evaluate(([a, b]) => { window.__hit = [a, 0, b]; }, pt);
      await sp.waitForFunction(([a, b]) => { const h = window.__ar?.hit?.pos; return h && Math.abs(h[0] - a) < 1e-6 && Math.abs(h[2] - b) < 1e-6; }, pt);
    };
    const diag = await sp.evaluate(() => !!document.querySelector('#ar-diag svg'));
    // tap the three corners (table 3% long in AR, as ARCore might read it)
    const k = 1.03;
    for (const [x, y] of [[0, 0], [44, 0], [44, 60]]) {
      await aim([x * M * k, y * M * k]); await sp.evaluate(() => window.__tap()); await sp.waitForTimeout(60);
    }
    await sp.waitForFunction(() => !!window.__ar.reg && /Corners/.test(document.getElementById('ar-q').textContent));
    const q = await sp.textContent('#ar-q');
    check('corners: the little map shows which corner to tap; 3 taps pin the board; it reports the corners as AR read them (45.3" × 61.8")', diag && /Corners 45\.3" × 61\.8"/.test(q) && /more than 2% out/.test(q), q);
    // Where: the reticle over board (10, 20)
    await aim([10 * M * k, 20 * M * k]);
    await sp.waitForFunction(() => /10\.0" · 20\.0"/.test(document.getElementById('ar-big').textContent));
    check('⌖ Where: the reticle reads in board inches (10.0" · 20.0"), the 3% AR stretch fitted out', true);
    // Measure: 32 mm bases 10" apart centre to centre -> 8.7" base to base
    await sp.click('#ar-t-measure');
    await sp.click('#ar-mm-32');
    await sp.evaluate(() => window.__tap()); await sp.waitForTimeout(60);
    await aim([20 * M * k, 20 * M * k]); await sp.evaluate(() => window.__tap());
    await sp.waitForFunction(() => /^8\.7"$/.test(document.getElementById('ar-big').textContent.trim()));
    check('📐 Measure: two 32 mm bases 10" apart read 8.7" base to base', true);
    // Rings around a spot
    await sp.click('#ar-t-rings');
    await aim([30 * M * k, 40 * M * k]); await sp.evaluate(() => window.__tap());
    await sp.waitForFunction(() => window.__ar.meshes.tool?.length === 7);
    const st = await sp.evaluate(() => ({ ring: window.__ar.ring, tool: window.__ar.meshes.tool.length, plan: window.__ar.meshes.plan.length, zones: window.__ar.meshes.zones.length, obj: window.__ar.meshes.objectives.length, steps: window.__ar.data.steps.length }));
    check('◎ Rings at the tapped spot (30, 40): 6 rings drawn; zones, objectives and the plan\'s units are on the table', Math.abs(st.ring[0] - 30) < 0.01 && Math.abs(st.ring[1] - 40) < 0.01 && st.tool === 7 && st.plan > 10 && st.zones >= 4 && st.obj >= 8, JSON.stringify(st));
    // the overlay is drawn where the table is: sample the canvas at the centre of A's zone corner and outside the table
    await sp.waitForTimeout(150);
    await sp.screenshot({ path: join(SHOTS, 'calc_123_ar_live_stub.png') });
    // 1.162: the plan's units are the 3D Board's models; Terrain cycles Outline → 3D ruins → On the table → Off
    const ar1 = await sp.evaluate(() => ({ parts: window.__ar.meshes.plan[0]?.children.length ?? 0, terrain: window.__ar.terrain, label: document.getElementById('ar-terrain')?.textContent, frames: window.__ar.frames }));
    check('AR: the plan\'s units are 3D models (base, rim, body, head), terrain starts as Outline', ar1.parts >= 4 && ar1.terrain === 'outline' && /Terrain: Outline/.test(ar1.label) && ar1.frames > 5, JSON.stringify(ar1));
    await sp.click('#ar-terrain');
    await sp.waitForFunction(() => window.__ar.builtTerrain === '3d');
    const ar3d = await sp.evaluate(() => ({ n: window.__ar.meshes.terrain.length, occ: window.__ar.meshes.occluders.length, label: document.getElementById('ar-terrain').textContent }));
    check('Terrain → 3D ruins (no terrain on the table): the ruins are drawn', ar3d.n > 20 && ar3d.occ === 0 && /3D ruins/.test(ar3d.label), JSON.stringify(ar3d));
    // a picture from the side, as a tablet held over the table would see it (rings off, Where tool)
    await sp.click('#ar-t-where');
    await sp.evaluate(() => {
      const eye = [0.62, 0.5, 2.05], at = [0.58, 0.02, 1.25], up = [0, 1, 0];
      const sub = (a, b) => a.map((v, i) => v - b[i]), nrm = (a) => { const l = Math.hypot(...a); return a.map(v => v / l); };
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const z = nrm(sub(eye, at)), x = nrm(cross(up, z)), y = cross(z, x);
      window.__V = new Float32Array([...x, 0, ...y, 0, ...z, 0, ...eye, 1]);
      window.__Vi = new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
      const f = 1 / Math.tan((50 * Math.PI / 180) / 2), a = 600 / 820, n = 0.01, fr = 20;
      window.__P = new Float32Array([f / a, 0, 0, 0, 0, f, 0, 0, 0, 0, (fr + n) / (n - fr), -1, 0, 0, (2 * fr * n) / (n - fr), 0]);
    });
    await sp.waitForTimeout(300);
    await sp.screenshot({ path: join(SHOTS, 'calc_124_ar_3d_ruins_stub.png') });
    await sp.click('#ar-terrain');
    await sp.waitForFunction(() => window.__ar.builtTerrain === 'table');
    const arT = await sp.evaluate(() => ({ occ: window.__ar.meshes.occluders.length, cw: window.__ar.meshes.occluders[0]?.material.colorWrite, label: document.getElementById('ar-terrain').textContent }));
    check('Terrain → On the table (real ruins): the ruins are drawn into depth only (no colour), so they hide the models behind them', arT.occ > 10 && arT.cw === false && /On the table/.test(arT.label), JSON.stringify(arT));
    await sp.waitForTimeout(200);
    await sp.screenshot({ path: join(SHOTS, 'calc_125_ar_on_the_table_stub.png') });
    await sp.click('#ar-terrain');
    await sp.waitForFunction(() => window.__ar.builtTerrain === 'off');
    check('Terrain → Off: no terrain drawn; the choice is remembered for next time', (await sp.evaluate(() => window.__ar.meshes.terrain.length)) === 0 && (await sp.evaluate(() => localStorage.getItem('w40k_calc_ar_terrain_v1'))) === 'off');
    await sp.click('#ar-terrain');
    await sp.waitForFunction(() => window.__ar.builtTerrain === 'outline');
    await sp.evaluate(() => { window.__P = window.__V = window.__Vi = null; });
    // layers switch off; End AR returns to the board
    await sp.click('#ar-l-zones');
    const zonesOff = await sp.evaluate(() => window.__ar.layers.zones === false);
    await sp.click('#ar-end');
    await sp.waitForFunction(() => !document.body.classList.contains('ar-on') && !document.getElementById('ar-ov'));
    check('layers toggle; End AR puts the Board back', zonesOff && await sp.isVisible('#board-svg'));
    await sctx.close();
  }

  // --- Board undo / redo (1.128.0): ↶ ↷ next to Move / Ruler; every plan change, across turns; Ctrl+Z
  if (sec(82)) {
    const uctx2 = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const up2 = await uctx2.newPage();
    up2.on('pageerror', e => consoleErrors.push(`undo: ${e}`));
    up2.on('console', m => { if (m.type() === 'error') consoleErrors.push(`undo: ${m.text()}`); });
    const scr = (x, y) => up2.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const tok = (tk) => up2.evaluate((k) => window.__calc.board().tokens.find(t => t.tk === k) ?? null, tk);
    const lab = async (id) => ({ dis: await up2.isDisabled(id), t: await up2.getAttribute(id, 'title') });
    const drag = async (from, dy) => {
      await intoView(up2.locator('#board-host'));
      const p0 = await scr(from.x, from.y), p1 = await scr(from.x, from.y + dy);
      await up2.mouse.move(p0.x, p0.y); await up2.mouse.down();
      for (let i = 1; i <= 6; i++) await up2.mouse.move(p0.x, p0.y + (p1.y - p0.y) * i / 6);
      await up2.mouse.up();
    };
    await up2.goto(`${BASE}/calc/`); await up2.waitForSelector('textarea[data-side="A"]');
    await up2.fill('textarea[data-side="A"]', SW_LIST); await up2.tap('button[data-action="parse"][data-side="A"]');
    await up2.fill('textarea[data-side="B"]', ORK_LIST); await up2.tap('button[data-action="parse"][data-side="B"]');
    await up2.tap('button[data-action="view"][data-value="board"]');
    await up2.waitForSelector('#board-undo');
    await up2.waitForSelector('#board-svg');   // (the board itself: BoardUI's is mounted once its code has loaded)
    const row = await up2.evaluate(() => { const u = document.getElementById('board-undo').getBoundingClientRect(), m = document.querySelector('button[data-action="board-mode"][data-value="move"]').getBoundingClientRect(); return { du: Math.abs(u.top - m.top), left: u.right <= m.left + 1 }; });
    check('Board: ↶ and ↷ sit in the turn row, next to Move / Ruler; nothing to undo yet', row.du < 12 && row.left && (await lab('#board-undo')).dis && (await lab('#board-redo')).dis, JSON.stringify(row));
    await up2.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    const tk = await up2.evaluate(() => window.__calc.board().tokens[0].tk);
    check('placing a unit can be undone ("Undo: placed Grey Hunters")', /Undo: placed Grey Hunters/.test((await lab('#board-undo')).t));
    const p0 = await tok(tk);
    await drag(p0, 6);
    const p1 = await tok(tk);
    check('a drag can be undone, and the button says how far', Math.abs(p1.y - p0.y - 6) < 0.6 && /Undo: moved Grey Hunters \d+\.\d"/.test((await lab('#board-undo')).t), JSON.stringify({ p0, p1, t: (await lab('#board-undo')).t }));
    if ((await up2.evaluate(() => window.__calc.board().sel)) !== tk) await up2.locator(`button[data-action="board-pick"][data-tk="${tk}"]`).tap();
    await up2.tap('#board-pos-toggle');
    await up2.locator('#board-pos-box button[data-action="board-rotate"][data-deg="45"]').tap();
    check('turning it is a change too', (await tok(tk)).rot === 45 && /Undo: turned Grey Hunters/.test((await lab('#board-undo')).t));
    await up2.tap('#board-undo');
    check('↶ undoes the turn; ↷ offers it back; the row says what was undone', (await tok(tk)).rot === 0 && /Redo: turned Grey Hunters/.test((await lab('#board-redo')).t) && /Undid: turned Grey Hunters/.test(await up2.textContent('#board-undo-note')));
    await up2.tap('#board-undo');
    const p2 = await tok(tk);
    check('↶ again puts it back where it was before the drag', Math.abs(p2.x - p0.x) < 0.01 && Math.abs(p2.y - p0.y) < 0.01, JSON.stringify({ p0, p2 }));
    await up2.tap('#board-redo');
    const p3 = await tok(tk);
    check('↷ moves it again', Math.abs(p3.y - p1.y) < 0.01 && /Redo: turned Grey Hunters/.test((await lab('#board-redo')).t));
    await intoView(up2.locator('#board-host'));
    await up2.evaluate(() => window.scrollTo(0, 0));
    await up2.screenshot({ path: join(SHOTS, 'calc_129_board_undo.png') });
    // a new change after an undo: nothing left to redo
    await up2.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Scout Squad (1)' }).tap();
    check('a new change after an undo clears redo', (await lab('#board-redo')).dis && /Undo: placed Scout Squad \(1\)/.test((await lab('#board-undo')).t));
    // a change in Turn 1, undone from the Deploy step: the board goes to Turn 1 and puts the unit back there
    await up2.tap('button[data-action="board-step-add"]');
    const t1a = await tok(tk);
    await drag(t1a, 5);
    const t1b = await tok(tk);
    await up2.tap('button[data-action="board-step"][data-i="0"]');
    check('moving between turns is not a change', /Undo: moved Grey Hunters/.test((await lab('#board-undo')).t));
    await up2.tap('#board-undo');
    const back = await up2.evaluate((k) => ({ cur: window.__calc.board().cur, sel: window.__calc.board().sel, t: window.__calc.board().tokens.find(t => t.tk === k) }), tk);
    check('undoing a Turn 1 move from the Deploy step shows Turn 1, with the unit back and selected', back.cur === 1 && back.sel === tk && Math.abs(back.t.y - t1a.y) < 0.01 && Math.abs(t1b.y - t1a.y - 5) < 0.6, JSON.stringify({ back, t1a, t1b }));
    // keyboard
    await up2.keyboard.press('Control+Shift+Z');
    check('Ctrl+Shift+Z redoes', Math.abs((await tok(tk)).y - t1b.y) < 0.01);
    await up2.keyboard.press('Control+Z');
    check('Ctrl+Z undoes', Math.abs((await tok(tk)).y - t1a.y) < 0.01);
    await uctx2.close();
    // phone: the same buttons in the turn row above the map
    const pctx4 = await browser.newContext({ ...devices['Pixel 7'] });
    const pp4 = await pctx4.newPage();
    pp4.on('pageerror', e => consoleErrors.push(`undo phone: ${e}`));
    await pp4.goto(`${BASE}/calc/`); await pp4.waitForSelector('textarea[data-side="A"]');
    await pp4.fill('textarea[data-side="A"]', SW_LIST); await pp4.tap('button[data-action="parse"][data-side="A"]');
    await pp4.fill('textarea[data-side="B"]', ORK_LIST); await pp4.tap('button[data-action="parse"][data-side="B"]');
    await pp4.tap('button[data-action="view"][data-value="board"]');
    await pp4.waitForSelector('#board-undo');
    await pp4.locator('#board-tray button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    const n1 = await pp4.evaluate(() => window.__calc.board().tokens.length);
    await pp4.tap('#board-undo');
    const n0 = await pp4.evaluate(() => window.__calc.board().tokens.length);
    check('phone: ↶ in the turn row takes back placing a unit', n1 === 1 && n0 === 0 && !(await pp4.isDisabled('#board-redo')), `${n1} -> ${n0}`);
    const prow = await pp4.evaluate(() => { const u = document.getElementById('board-redo').getBoundingClientRect(), m = document.querySelector('button[data-action="board-mode"][data-value="move"]').getBoundingClientRect(), last = document.querySelector('button[data-action="board-mode"][data-value="meas"]').getBoundingClientRect(); return { du: Math.abs(u.top - m.top), left: u.right <= m.left + 1, fits: last.right <= innerWidth }; });
    check('phone: ↶ ↷ next to Move / Ruler, all on screen', prow.du < 12 && prow.left && prow.fits, JSON.stringify(prow));
    await pp4.evaluate(() => window.scrollTo(0, 0));
    await pp4.screenshot({ path: join(SHOTS, 'calc_130_board_undo_phone.png') });
    await pctx4.close();
  }

  // --- models left (1.131.0): one record per unit, by battle round — attacker (fewer weapons), target, Board turns
  if (sec(127)) {
    const lctx = await browser.newContext({ ...devices['Pixel 7'] });
    const lp = await lctx.newPage();
    lp.on('pageerror', e => consoleErrors.push(`losses: ${e}`));
    lp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`losses: ${m.text()}`); });
    const ltxt = async (q) => (await lp.textContent(q)).replace(/\s+/g, ' ').trim();
    const losses = () => lp.evaluate(() => ({ A: {}, B: Object.fromEntries(window.__calc.state.armies.B.units.map(u => [u.key, window.__calc.losses('B', u.key)])) }));
    const fresh = async () => { await lp.waitForFunction(() => { const s = window.__calc?.state; return s && !s.busy && s.result; }, null, { timeout: 30000 }); return lp.evaluate(() => window.__calc.state.result.meanKills); };
    // the stepper row of a unit's biggest model group: tap − n times
    const biggest = async (scope) => lp.evaluate((sc) => { const rows = [...document.querySelectorAll(`${sc} [data-loss-group]`)]; const best = rows.map(r => ({ k: r.dataset.lossGroup, n: Number(r.querySelector('.val').textContent.split('/')[1]) })).sort((a, b) => b.n - a.n)[0]; return best; }, scope);
    const minus = async (scope, key, n) => { for (let i = 0; i < n; i++) await lp.locator(`${scope} [data-loss-group="${key}"] button[data-field="count"][data-delta="-1"]`).tap(); };
    await lp.goto(`${BASE}/calc/`); await lp.waitForSelector('textarea[data-side="A"]');
    await lp.fill('textarea[data-side="A"]', SW_LIST); await lp.tap('button[data-action="parse"][data-side="A"]');
    await lp.fill('textarea[data-side="B"]', ORK_LIST); await lp.tap('button[data-action="parse"][data-side="B"]');
    await lp.tap('button[data-action="view"][data-value="attack"]');
    await lp.waitForSelector('select[data-input="target"]');
    const tv = await lp.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /Warboss \+ Boyz/.test(o.textContent))?.value);
    await lp.selectOption('select[data-input="target"]', tv);
    await lp.tap('button[data-action="open-add"]');
    await lp.tap('.pick:has-text("Grey Hunters")');
    const k0 = await fresh();
    const uid = await lp.getAttribute('[data-attacker]', 'data-attacker');
    const w0 = await lp.$$eval('[data-attacker] .weapon[data-row] .val', els => els.reduce((a, e) => a + Number(e.textContent.split('/')[0]), 0));
    // the attacker loses half its models
    await lp.locator(`#atk-losses-${uid} > summary`).tap();
    const gh = await biggest(`#atk-losses-${uid}`);
    await minus(`#atk-losses-${uid}`, gh.k, Math.floor(gh.n / 2));
    const k1 = await fresh();
    const w1 = await lp.$$eval('[data-attacker] .weapon[data-row] .val', els => els.reduce((a, e) => a + Number(e.textContent.split('/')[0]), 0));
    const head = await ltxt('[data-attacker] .attacker-head');
    check('Attack tab: half the Grey Hunters gone → the card says so, its weapons and its kills drop by about half',
      /of \d+ models left/.test(head) && w1 < w0 * 0.75 && k1 < k0 * 0.75, JSON.stringify({ k0, k1, w0, w1, head }));
    await intoView(lp.locator(`#atk-losses-${uid}`));
    await lp.screenshot({ path: join(SHOTS, 'calc_131_attack_models_left.png') });
    // the target loses models too (the same record)
    const t0 = await fresh();
    if (!(await lp.$eval('#target-losses', d => d.open))) await lp.locator('#target-losses > summary').tap();
    const boyz = await biggest('#target-losses');
    await minus('#target-losses', boyz.k, 10);
    const t1 = await fresh();
    const L1 = await losses();
    check('the target: 10 Boyz gone → kept in the game\'s record, the stat line and the odds follow',
      L1.B?.[tv]?.[boyz.k]?.count === boyz.n - 10 && /Models left & damage · \d+\/\d+/.test(await ltxt('#target-losses > summary')) && t1 !== t0, JSON.stringify({ L1, t0, t1 }));
    // swap: the Orks attack the Grey Hunters — the same Grey Hunters are gone
    await lp.tap('button[data-action="swap"]');
    const sel2 = await lp.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /Grey Hunters/.test(o.textContent))?.value);
    await lp.selectOption('select[data-input="target"]', sel2);
    await lp.waitForSelector('#target-losses');
    check('swap sides: as the target, the Grey Hunters are still at half strength (one record per unit)', (await ltxt(`#target-losses [data-loss-group="${gh.k}"] .val`)) === `${gh.n - Math.floor(gh.n / 2)}/${gh.n}`, await ltxt('#target-losses'));
    await lp.tap('button[data-action="swap"]');
    // the tracker's Undo takes a model back
    await lp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(lp);
    await lp.tap('#play-undo');
    const L2 = await losses();
    check('Mission → Play: ↶ Undo gives the last model back', L2.B?.[tv]?.[boyz.k]?.count === boyz.n - 9, JSON.stringify(L2));
    await lctx.close();
    // Board (tablet): the unit shows the models left; none left = off the board, "destroyed ↺" in its list
    const bctx2 = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const bp2 = await bctx2.newPage();
    bp2.on('pageerror', e => consoleErrors.push(`losses board: ${e}`));
    await bp2.goto(`${BASE}/calc/`); await bp2.waitForSelector('textarea[data-side="A"]');
    await bp2.fill('textarea[data-side="A"]', SW_LIST); await bp2.tap('button[data-action="parse"][data-side="A"]');
    await bp2.fill('textarea[data-side="B"]', ORK_LIST); await bp2.tap('button[data-action="parse"][data-side="B"]');
    await bp2.tap('button[data-action="view"][data-value="board"]');
    await bp2.waitForSelector('#board-tri');
    await bp2.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    const ghTk = await bp2.evaluate(() => window.__calc.board().sel);
    const nOn = () => bp2.evaluate((k) => window.__calc.board().units.find(u => u.tk === k)?.models.length ?? 0, ghTk);
    const n10 = await nOn();
    await bp2.tap('button[data-action="board-step-add"]');
    await bp2.tap('button[data-action="board-step-add"]');
    const pick = async () => { if ((await bp2.evaluate(() => window.__calc.board().sel)) !== ghTk) await bp2.locator(`button[data-action="board-pick"][data-tk="${ghTk}"]`).tap(); };
    const step = async (i) => { await bp2.tap(`button[data-action="board-step"][data-i="${i}"]`); return nOn(); };
    // Turn 2: half of them are lost
    await pick();
    await bp2.locator('#board-losses > summary').tap();
    const bg = await bp2.evaluate(() => { const rows = [...document.querySelectorAll('#board-losses [data-loss-group]')]; return rows.map(r => ({ k: r.dataset.lossGroup, n: Number(r.querySelector('.val').textContent.split('/')[1]) })).sort((a, b) => b.n - a.n)[0]; });
    for (let i = 0; i < 5; i++) await bp2.locator(`#board-losses [data-loss-group="${bg.k}"] button[data-field="count"][data-delta="-1"]`).tap();
    check('Board, Turn 2: 5 Grey Hunters lost → 5 bases, the panel and its row say so',
      (await nOn()) === n10 - 5 && /5 of 10 models left/.test(await bp2.textContent('#board-panel')) && /5\/10/.test(await bp2.textContent(`button[data-action="board-pick"][data-tk="${ghTk}"]`)) && /Lost in Turn 2/.test(await bp2.textContent('#board-losses')), `${n10} -> ${await nOn()}`);
    await bp2.evaluate(() => window.scrollTo(0, 0));
    await bp2.screenshot({ path: join(SHOTS, 'calc_132_board_models_left.png') });
    const byTurn = { deploy: await step(0), t1: await step(1), t2: await step(2) };
    await bp2.tap('button[data-action="board-step-add"]');
    byTurn.t3 = await nOn();
    check('turn by turn: Deploy and Turn 1 still show all 10; Turn 2 and the turns after show the 5 left', byTurn.deploy === 10 && byTurn.t1 === 10 && byTurn.t2 === 5 && byTurn.t3 === 5, JSON.stringify(byTurn));
    // a loss in Turn 1 is carried into the later turns
    await step(1); await pick();
    if (!(await bp2.$eval('#board-losses', d => d.open))) await bp2.locator('#board-losses > summary').tap();
    await bp2.locator(`#board-losses [data-loss-group="${bg.k}"] button[data-field="count"][data-delta="-1"]`).tap();
    const carry = { t1: await nOn(), deploy: await step(0), t2: await step(2), t3: await step(3) };
    check('one more lost in Turn 1: 9 in Turn 1, 4 in Turns 2 and 3, still 10 at deployment', carry.t1 === 9 && carry.t2 === 4 && carry.t3 === 4 && carry.deploy === 10, JSON.stringify(carry));
    // the calculator from a Board turn uses that turn's models
    await step(1);
    const s1 = await bp2.evaluate(() => window.__calc.board().tokens);
    await bp2.locator('#board-army-B button[data-action="board-place"]', { hasText: 'Warboss + Boyz' }).tap();
    await bp2.tap('button[data-action="board-step"][data-i="1"]');
    await pick();
    const wbTk = await bp2.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('B:')).tk);
    await bp2.locator(`button[data-action="board-pick"][data-tk="${wbTk}"]`).tap();
    await bp2.locator('#board-pair button[data-action="board-attack"][data-phase="shooting"]').tap();
    await bp2.waitForSelector('#atk-round');
    check('Shoot → from Turn 1: the Attack tab uses Turn 1\'s models (9 of 10 Grey Hunters) and says so', /as of Turn 1/.test(await bp2.textContent('#atk-round')) && /9 of 10 models left/.test(await bp2.textContent('[data-attacker] .attacker-head')), await bp2.textContent('[data-attacker] .attacker-head'));
    await bp2.tap('button[data-action="atk-round-now"]');
    check('"Use now": back to the tracker\'s battle round (round 1: 9 left — the Turn 2 losses are not there yet)', (await bp2.locator('#atk-round').count()) === 0 && /9 of 10 models left/.test(await bp2.textContent('[data-attacker] .attacker-head')));
    await bp2.tap('button[data-action="view"][data-value="board"]');
    await bp2.waitForSelector('#board-tri');
    await step(3); await pick();
    if (!(await bp2.$eval('#board-losses', d => d.open))) await bp2.locator('#board-losses > summary').tap();
    // the rest, every model group: none left (the last tap takes the unit off the board, panel and all)
    for (;;) {
      const nxt = await bp2.evaluate(() => [...document.querySelectorAll('#board-losses [data-loss-group]')].map(r => ({ k: r.dataset.lossGroup, left: Number(r.querySelector('.val').textContent.split('/')[0]) })).find(g => g.left > 0) ?? null);
      if (!nxt) break;
      await bp2.locator(`#board-losses [data-loss-group="${nxt.k}"] button[data-field="count"][data-delta="-1"]`).tap();
    }
    const gone = await bp2.evaluate((k) => ({ on: window.__calc.board().units.some(u => u.tk === k), dead: !!document.querySelector(`[data-dead="${k}"]`) }), ghTk);
    check('none left in Turn 3: off the board and its row says destroyed; Turn 2 still has it', !gone.on && gone.dead && (await step(2)) === 4, JSON.stringify(gone));
    await step(3);
    await bp2.locator(`[data-dead="${ghTk}"] button[data-action="loss-reset"]`).tap();
    check('"destroyed ↺" brings it back at full strength (every turn)', (await nOn()) === 10 && (await step(2)) === 10);
    // a different list for A clears A's record
    await bp2.tap('button[data-action="view"][data-value="armies"]');
    await bp2.fill('textarea[data-side="B"]', readFileSync(join(here, '..', 'fixtures', 'gw-custodes-nbhyphen.txt'), 'utf8'));
    await bp2.tap('button[data-action="parse"][data-side="B"]');
    check('loading a different list for B clears B\'s models-left record', Object.keys(await bp2.evaluate(() => window.__calc.state.mission.game.lossLog?.B ?? {})).length === 0);
    await bctx2.close();
  }

  // --- models left: the whole unit loses its plain models first; sergeants, special weapons and characters last (1.132.0)
  if (sec(42)) {
    const kctx = await browser.newContext({ ...devices['Pixel 7'] });
    const kp = await kctx.newPage();
    kp.on('pageerror', e => consoleErrors.push(`keep: ${e}`));
    kp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`keep: ${m.text()}`); });
    const groupsOf = (scope) => kp.evaluate((sc) => Object.fromEntries([...document.querySelectorAll(`${sc} [data-loss-group]`)].map(r => [r.querySelector('.wname').textContent.replace(/\s+/g, ' ').trim(), r.querySelector('.val').textContent.trim()])), scope);
    const weapons = () => kp.$$eval('[data-attacker] .weapon[data-row]', els => Object.fromEntries(els.map(e => [e.querySelector('.wname').textContent.trim(), e.querySelector('.val').textContent.trim()])));
    await kp.goto(`${BASE}/calc/`); await kp.waitForSelector('textarea[data-side="A"]');
    await kp.fill('textarea[data-side="A"]', SW_LIST); await kp.tap('button[data-action="parse"][data-side="A"]');
    await kp.fill('textarea[data-side="B"]', ORK_LIST); await kp.tap('button[data-action="parse"][data-side="B"]');
    await kp.tap('button[data-action="view"][data-value="attack"]');
    await kp.waitForSelector('select[data-input="target"]');
    const tv = await kp.$eval('select[data-input="target"]', (sel) => [...sel.options].find(o => /Warboss \+ Boyz/.test(o.textContent))?.value);
    await kp.selectOption('select[data-input="target"]', tv);
    await kp.tap('button[data-action="open-add"]');
    await kp.tap('.pick:has-text("Grey Hunters")');
    await kp.waitForFunction(() => { const s = window.__calc?.state; return s && !s.busy && s.result; });
    const uid = await kp.getAttribute('[data-attacker]', 'data-attacker');
    await kp.locator(`#atk-losses-${uid} > summary`).tap();
    for (let i = 0; i < 9; i++) await kp.locator(`#atk-losses-${uid} button[data-action="loss-unit"][data-delta="-1"]`).tap();
    const g9 = await groupsOf(`#atk-losses-${uid}`), w9 = await weapons();
    check('Grey Hunters, whole unit −9: the 9 Grey Hunters go, the Pack Leader stays — and with him the plasma pistol',
      g9['Grey Hunter'] === '0/9' && g9['Grey Hunter Pack Leader'] === '1/1' && /\/1$/.test(Object.entries(w9).find(([k]) => /Plasma Pistol/.test(k))?.[1] ?? '') && /\d+\/1$/.test(w9['Bolt Carbine'] ?? ''), JSON.stringify({ g9, w9 }));
    await intoView(kp.locator(`#atk-losses-${uid}`));
    await kp.screenshot({ path: join(SHOTS, 'calc_133_plain_models_first.png') });
    await kp.locator(`#atk-losses-${uid} button[data-action="loss-unit"][data-delta="1"]`).tap();
    check('+ gives a model back to the group that lost the last one (a Grey Hunter)', (await groupsOf(`#atk-losses-${uid}`))['Grey Hunter'] === '1/9');
    // Terminators with Logan Grimnar and an Ancient attached: hammers first, the claws Terminator and the sergeant after, characters last
    await kp.tap('button[data-action="phase"][data-value="fight"]');
    await kp.tap('button[data-action="open-add"]');
    await kp.tap('.pick:has-text("Logan Grimnar")');
    await kp.waitForFunction(() => document.querySelectorAll('[data-attacker]').length >= 1);
    const tuid = await kp.evaluate(() => [...document.querySelectorAll('[data-attacker]')].find(c => /Logan/.test(c.textContent))?.dataset.attacker);
    await kp.locator(`#atk-losses-${tuid} > summary`).tap();
    const names = Object.keys(await groupsOf(`#atk-losses-${tuid}`));
    check('two groups both called "Terminator" are told apart by their weapons', names.some(n => /^Terminator \(.*Hammer/i.test(n)) && names.some(n => /^Terminator \(.*claw/i.test(n)), names.join(' | '));
    for (let i = 0; i < 10; i++) await kp.locator(`#atk-losses-${tuid} button[data-action="loss-unit"][data-delta="-1"]`).tap();
    const t10 = await groupsOf(`#atk-losses-${tuid}`);
    const by = (re) => Object.entries(t10).find(([k]) => re.test(k))?.[1];
    check('whole unit −10: the 8 hammer Terminators, then the sergeant and the claws Terminator; Logan and the Ancient still there',
      by(/Hammer/i) === '0/8' && by(/Sergeant/) === '0/1' && by(/claw/i) === '0/1' && by(/Logan/) === '1/1' && by(/Ancient/) === '1/1', JSON.stringify(t10));
    await kctx.close();
  }

  // --- move models one by one (1.133.0): double-tap a unit, drag a base; Done; the block keeps their spacing
  if (sec(110)) {
    const mctx3 = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const mp3 = await mctx3.newPage();
    mp3.on('pageerror', e => consoleErrors.push(`models: ${e}`));
    mp3.on('console', m => { if (m.type() === 'error') consoleErrors.push(`models: ${m.text()}`); });
    mp3.on('dialog', d => d.accept());
    const scr = (x, y) => mp3.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const unit = (tk) => mp3.evaluate((k) => { const u = window.__calc.board().units.find(t => t.tk === k); return u ? { x: u.x, y: u.y, ms: u.models.map(m => [u.x + m.dx, u.y + m.dy]), rs: u.models.map(m => m.fp.r ?? 0) } : null; }, tk);
    const dragFrom = async (a, dx, dy, holdCheck) => {
      const p0 = await scr(a[0], a[1]), p1 = await scr(a[0] + dx, a[1] + dy);
      await mp3.mouse.move(p0.x, p0.y); await mp3.mouse.down();
      for (let i = 1; i <= 6; i++) await mp3.mouse.move(p0.x + (p1.x - p0.x) * i / 6, p0.y + (p1.y - p0.y) * i / 6);
      const y0 = await mp3.evaluate(() => scrollY);
      const seen = holdCheck ? await holdCheck() : null;
      // (the check scrolls the page for its screenshot: back where the drag was before the release, which drops the
      // base where the pointer is lifted on BoardUI's board, as in Godot)
      await mp3.evaluate((y) => window.scrollTo(0, y), y0);
      await mp3.mouse.up();
      return seen;
    };
    await mp3.goto(`${BASE}/calc/`); await mp3.waitForSelector('textarea[data-side="A"]');
    await mp3.fill('textarea[data-side="A"]', SW_LIST); await mp3.tap('button[data-action="parse"][data-side="A"]');
    await mp3.fill('textarea[data-side="B"]', ORK_LIST); await mp3.tap('button[data-action="parse"][data-side="B"]');
    await mp3.tap('button[data-action="view"][data-value="board"]');
    await mp3.waitForSelector('#board-tri');
    await mp3.waitForSelector('#board-svg');   // (the board itself: BoardUI's is mounted once its code has loaded)
    await mp3.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    const tk = await mp3.evaluate(() => window.__calc.board().sel);
    await mp3.tap('button[data-action="board-step-add"]');
    await intoView(mp3.locator('#board-host'));
    const u0 = await unit(tk);
    // double-tap the unit: models mode
    const c0 = await scr(u0.ms[0][0], u0.ms[0][1]);
    await mp3.mouse.click(c0.x, c0.y); await mp3.mouse.click(c0.x, c0.y);
    await mp3.waitForSelector('#board-models-bar');
    check('double-tap a unit: models mode — a bar says so, each base is a handle, other units dimmed', (await mp3.locator(`#board-svg [data-tok="${tk}"][data-models] [data-model]`).count()) === u0.ms.length && /drag a base/.test(await mp3.textContent('#board-models-bar')));
    // drag model 0 three inches right: the label shows how far it moved against Move 7"
    // zoomed in on the unit, to see the bases
    for (let z = 0; z < 2; z++) await mp3.locator('button[data-action="board-zoom"][data-z="0.7"]').tap();
    // (tapping the zoom buttons under the map scrolls the page: the map back in view, not under the sticky header)
    await intoView(mp3.locator('#board-host'));
    // out away from the rest of the squad (nothing in the way)
    const cen = u0.ms.reduce((a, m) => [a[0] + m[0] / u0.ms.length, a[1] + m[1] / u0.ms.length], [0, 0]);
    const out = [u0.ms[0][0] - cen[0], u0.ms[0][1] - cen[1]], ol = Math.hypot(...out) || 1, ox = 3 * out[0] / ol, oy = 3 * out[1] / ol;
    const seen = await dragFrom((await unit(tk)).ms[0], ox, oy, async () => {
      await mp3.evaluate(() => window.scrollTo(0, 0));
      await mp3.screenshot({ path: join(SHOTS, 'calc_134_models_one_by_one.png') });   // mid-drag: the label is on
      return mp3.evaluate(() => { const l = document.getElementById('model-drag-label'); return l ? { moved: Number(l.dataset.moved), coh: l.dataset.coherent, text: l.textContent } : null; });
    });
    const u1 = await unit(tk);
    const others = u1.ms.slice(1).every((m, i) => Math.hypot(m[0] - u0.ms[i + 1][0], m[1] - u0.ms[i + 1][1]) < 0.01);
    check('drag one base: only that model moves; while dragging it says 3.0" / 7" from where it ended last turn',
      Math.abs(u1.ms[0][0] - u0.ms[0][0] - ox) < 0.2 && Math.abs(u1.ms[0][1] - u0.ms[0][1] - oy) < 0.2 && others && seen && Math.abs(seen.moved - 3) < 0.2 && /\/ 7"/.test(seen.text), JSON.stringify({ seen, a: u0.ms[0], b: u1.ms[0] }));
    await mp3.locator('button[data-action="board-zoom"][data-z="0"]').tap();
    await mp3.tap('#board-undo');
    // dropped right on top of the next model: it stops at that base's edge instead (bases never overlap)
    await intoView(mp3.locator('#board-host'));
    await dragFrom(u0.ms[0], u0.ms[1][0] - u0.ms[0][0], u0.ms[1][1] - u0.ms[0][1]);
    const uo = await unit(tk), R = 32 / 25.4 / 2;
    const minGap = Math.min(...uo.ms.slice(1).map(m => Math.hypot(m[0] - uo.ms[0][0], m[1] - uo.ms[0][1]))) - 2 * R;
    check('a base dropped onto another one stops at its edge: no overlap, touching', minGap > -0.03 && minGap < 0.35 && Math.hypot(uo.ms[0][0] - u0.ms[0][0], uo.ms[0][1] - u0.ms[0][1]) > 0.3, `closest gap ${minGap.toFixed(3)}"`);
    await mp3.tap('#board-undo');
    // …and onto another unit's base
    await mp3.locator('#board-army-A button[data-action="board-place"]', { hasText: 'Scout Squad (1)' }).tap();
    const sk = await mp3.evaluate(() => window.__calc.board().sel);
    await mp3.locator(`button[data-action="board-pick"][data-tk="${tk}"]`).tap();
    if ((await mp3.locator('#board-models-bar').count()) === 0) await mp3.locator('#board-models-btn').tap();
    const sc = await unit(sk), g0 = (await unit(tk)).ms[0];
    await intoView(mp3.locator('#board-host'));
    await dragFrom(g0, sc.ms[0][0] - g0[0], sc.ms[0][1] - g0[1]);
    const g1 = (await unit(tk)).ms[0];
    const gR = (await unit(tk)).rs[0];
    const gapS = Math.min(...sc.ms.map((m, j) => Math.hypot(m[0] - g1[0], m[1] - g1[1]) - sc.rs[j] - gR));
    check('a base dropped onto another unit\'s base stops at its edge too', gapS > -0.03 && gapS < 0.6, `gap ${gapS.toFixed(3)}" (moved ${Math.hypot(g1[0] - g0[0], g1[1] - g0[1]).toFixed(1)}")`);
    await mp3.tap('#board-undo');
    await mp3.tap('#board-undo');   // the Scouts off again
    await mp3.locator(`button[data-action="board-pick"][data-tk="${tk}"]`).tap().catch(() => {});
    if ((await mp3.locator('#board-models-bar').count()) === 0) await mp3.locator('#board-models-btn').tap();
    check('↶ puts that model back', Math.hypot((await unit(tk)).ms[0][0] - u0.ms[0][0], (await unit(tk)).ms[0][1] - u0.ms[0][1]) < 0.01);
    // too far from the others: not in coherency, said while dragging and after
    await intoView(mp3.locator('#board-host'));
    const far = await dragFrom(u0.ms[0], 0, 8, () => mp3.evaluate(() => document.getElementById('model-drag-label')?.dataset.coherent));
    check('a model dragged 8" from the rest: ⚠ coherency while dragging and in the unit\'s panel', far === '0' && (await mp3.locator('#board-coherency').count()) === 1);
    await mp3.tap('#board-undo');
    await intoView(mp3.locator('#board-host'));
    await dragFrom(u0.ms[0], 2, 0);
    const u2 = await unit(tk);
    // Done: the block again; a block move keeps the models' spacing
    await mp3.tap('#board-models-done');
    check('Done: back to moving the unit as a block', (await mp3.locator('#board-models-bar').count()) === 0 && (await mp3.locator(`#board-svg [data-tok="${tk}"][data-models]`).count()) === 0);
    await intoView(mp3.locator('#board-host'));
    await dragFrom(u2.ms[3], 0, 5);
    const u3 = await unit(tk);
    const kept = u3.ms.every((m, i) => Math.abs(m[0] - u2.ms[i][0]) < 0.05 && Math.abs(m[1] - u2.ms[i][1] - 5) < 0.6);
    check('moving the whole unit keeps the spacing of the models moved one by one', kept && Math.abs((u3.ms[0][0] - u3.ms[1][0]) - (u2.ms[0][0] - u2.ms[1][0])) < 0.01, JSON.stringify({ u2: u2.ms.slice(0, 2), u3: u3.ms.slice(0, 2) }));
    // turning the unit turns them too; ↺ Formation puts them back in rows
    const d0 = Math.hypot(u3.ms[0][0] - u3.x, u3.ms[0][1] - u3.y);
    if ((await mp3.evaluate(() => window.__calc.board().sel)) !== tk) await mp3.locator(`button[data-action="board-pick"][data-tk="${tk}"]`).tap();
    await mp3.tap('#board-pos-toggle');
    await mp3.locator('#board-pos-box button[data-action="board-rotate"][data-deg="45"]').tap();
    const u4 = await unit(tk);
    check('turning the unit 45° turns the moved model with it (same distance from the centre)', Math.abs(Math.hypot(u4.ms[0][0] - u4.x, u4.ms[0][1] - u4.y) - d0) < 0.05 && Math.hypot(u4.ms[0][0] - u3.ms[0][0], u4.ms[0][1] - u3.ms[0][1]) > 0.5);
    await mp3.locator('button[data-action="board-models-reset"]').first().tap();
    check('↺ Formation: the models back in rows', !(await mp3.evaluate((k) => !!window.__calc.board().plan.steps[1].tokens[k].mo, tk)));
    await mctx3.close();
    // phone: the ☝ button in the unit's panel does the same
    const pctx5 = await browser.newContext({ ...devices['Pixel 7'] });
    const pp5 = await pctx5.newPage();
    pp5.on('pageerror', e => consoleErrors.push(`models phone: ${e}`));
    await pp5.goto(`${BASE}/calc/`); await pp5.waitForSelector('textarea[data-side="A"]');
    await pp5.fill('textarea[data-side="A"]', SW_LIST); await pp5.tap('button[data-action="parse"][data-side="A"]');
    await pp5.fill('textarea[data-side="B"]', ORK_LIST); await pp5.tap('button[data-action="parse"][data-side="B"]');
    await pp5.tap('button[data-action="view"][data-value="board"]');
    await pp5.waitForSelector('#board-svg');   // (the board itself: BoardUI's is mounted once its code has loaded)
    await pp5.locator('#board-tray button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    await pp5.locator('#board-models-btn').tap();
    check('phone: "☝ Move models one by one" in the unit\'s panel turns models mode on', (await pp5.locator('#board-models-bar').count()) === 1 && (await pp5.locator('#board-svg [data-models] [data-model]').count()) === 10);
    await pctx5.close();
  }

  // --- the live table and "Their next turn" (1.135.0): the real table follows the tracker; what the opponent can do next
  if (sec(359)) {
    const lctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const lp = await lctx.newPage();
    lp.on('pageerror', e => consoleErrors.push(`live: ${e}`));
    lp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`live: ${m.text()}`); });
    lp.on('dialog', d => d.accept());
    const scr = (x, y) => lp.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const unit = (tk) => lp.evaluate((k) => { const u = window.__calc.board().units.find(t => t.tk === k); return u ? { x: u.x, y: u.y, ms: u.models.map(m => [u.x + m.dx, u.y + m.dy]) } : null; }, tk);
    const moveTo = async (tk, x, y) => {
      await intoView(lp.locator('#board-host'));
      const u = await unit(tk), a = u.ms[0];
      const p0 = await scr(a[0], a[1]), p1 = await scr(a[0] + x - u.x, a[1] + y - u.y);
      await lp.mouse.move(p0.x, p0.y); await lp.mouse.down();
      for (let i = 1; i <= 8; i++) await lp.mouse.move(p0.x + (p1.x - p0.x) * i / 8, p0.y + (p1.y - p0.y) * i / 8);
      await lp.mouse.up();
    };
    const live = () => lp.evaluate(() => window.__calc.board().live);
    const next = () => lp.evaluate(() => window.__calc.board().next);
    const ready = () => lp.waitForSelector('#board-next[data-state="ready"]', { timeout: 60000 });
    // (the card is drawn again when the moves have been weighed and when the stratagems have been looked at)
    const weighed = () => lp.waitForFunction(() => window.__calc.board().next?.moves?.state === 'done' && window.__calc.board().next?.strats?.state !== 'pending', null, { timeout: 90000 });
    await lp.goto(`${BASE}/calc/`); await lp.waitForSelector('textarea[data-side="A"]');
    await lp.fill('textarea[data-side="A"]', SW_LIST); await lp.tap('button[data-action="parse"][data-side="A"]');
    await lp.fill('textarea[data-side="B"]', ORK_LIST); await lp.tap('button[data-action="parse"][data-side="B"]');
    await lp.tap('button[data-action="view"][data-value="board"]');
    await lp.waitForSelector('#board-tri');
    for (const [X, name] of [['A', 'Logan Grimnar'], ['A', 'Grey Hunters'], ['B', 'Warboss + Boyz'], ['B', 'Meganobz'], ['B', 'Flash Gitz']]) await lp.locator(`#board-army-${X} button[data-action="board-place"]`, { hasText: name }).first().tap();
    const tkOf = (X, re) => lp.evaluate(([s, src]) => { const u = window.__calc.state.armies[s].units.find(x => new RegExp(src).test(x.name)); return `${s}:${u.key}`; }, [X, re]);
    const gh = await tkOf('A', 'Grey Hunters'), boyz = await tkOf('B', 'Boyz'), mega = await tkOf('B', 'Meganobz'), gitz = await tkOf('B', 'Flash Gitz');
    check('a plan has no live bar and no "Their next turn" card', (await lp.locator('#board-live-bar').count()) === 0 && (await lp.locator('#board-next').count()) === 0);
    // 🔴 Live table: a plan of its own made from the plan on screen, at the tracker's round
    await lp.tap('#board-live');
    await lp.waitForSelector('#board-live-bar');
    await coachTab(lp, 'odds');
    const l0 = await live();
    check('🔴 Live table: starts from the plan on screen, at battle round 1 (Deploy, Turn 1), not yet confirmed',
      l0?.on && l0.steps.join() === 'Deploy,Turn 1' && l0.cur === 1 && l0.stamp == null && l0.from === 'Main' && /come from your plan/.test(await lp.textContent('#board-live-note')) && (await lp.getAttribute('#board-live-bar', 'data-fresh')) === '0', JSON.stringify(l0));
    check('the live table has no "＋ Next turn" or "Branch": its steps follow the tracker', (await lp.locator('button[data-action="board-step-add"]').count()) === 0 && (await lp.locator('#board-branch').count()) === 0);
    // the Grey Hunters on the centre, the Orks a move away
    await moveTo(gh, 22, 28); await moveTo(boyz, 22, 39); await moveTo(gitz, 30, 40); await moveTo(mega, 14, 40);
    await ready();
    const n0 = await next();
    const ghRow = n0.res.threats.find(t => t.key === gh), centre = n0.res.swing.find(o => o.label === 'Centre');
    check('Their next turn: the unit on the centre is in reach of the Boyz (shooting and a charge) and likely destroyed',
      n0.opp === 'B' && ghRow.likely > 0.5 && ghRow.focus >= ghRow.likely && ghRow.by.some(b => b.key === boyz && b.shoot && b.charge > 0.5) && n0.res.threats[0].key === gh, JSON.stringify(ghRow));
    check('Their next turn: I hold the centre and they can take it with a normal move', centre.holder === 'me' && centre.verdict === 'lose' && centre.max > centre.mine && centre.holders.some(h => h.key === gh && h.risk > 0.5)
      && (await lp.getAttribute('#board-next-objs [data-obj="' + centre.id + '"]', 'data-verdict')) === 'lose' && /They can take it/.test(await lp.textContent('#board-next-objs')), JSON.stringify(centre));
    check('the card names what it does not count (the Battlewagon is not on the table) and has no cards yet', /Battlewagon/.test(await lp.textContent('#board-next-off')) && (await lp.locator('#board-next-nocards').count()) === 1 && (await lp.locator('#board-next-stale').count()) === 1);
    // (1.194.0) one Coach card: 🧭 Plan, 🔮 Odds (the two turn cards above) and 📈 From here (the forecast from the tracker)
    {
      const tabs = await lp.$$eval('#board-coach-tabs button', els => els.map(e => `${e.dataset.value}${e.getAttribute('aria-selected') === 'true' ? '*' : ''}`));
      const inCoach = await lp.evaluate(() => !!document.querySelector('#board-coach #board-next') && !!document.querySelector('#board-coach #board-my') && !document.querySelector('#board-update-host #board-next'));
      check('the Coach card on Play has three tabs, and the two turn cards are its 🔮 Odds tab (not under the map)', tabs.join() === 'mine,odds*,here' && inCoach, JSON.stringify({ tabs, inCoach }));
      await coachTab(lp, 'here');
      await lp.waitForSelector('#board-coach[data-tab="here"] #mission-forecast #fc-win', { timeout: 120000 });
      check('📈 From here: the forecast from the tracker, in the Coach card (and no turn cards on screen)', /you win/.test(await lp.textContent('#board-coach #mission-forecast')) && (await lp.locator('#board-next').count()) === 0 && (await lp.locator('#mission-forecast').count()) === 1);
      await intoView(lp.locator('#board-coach'));
      await lp.locator('#board-army-A').screenshot({ path: join(SHOTS, 'calc_190_coach_from_here.png') });
      await coachTab(lp, 'odds');
      await ready();
      // 📐 vs plan: where the plan behind the table has my units at the end of this round, as dashed bases
      check('📐 vs plan is off to start with (no dashed bases on the live table)', (await lp.getAttribute('#board-vs-plan', 'aria-pressed')) === 'false' && (await lp.locator('#board-ghosts').count()) === 0);
      await lp.tap('#board-vs-plan');
      await lp.waitForSelector('#board-ghosts[data-vs-plan="1"]');
      const vp = await lp.evaluate(() => ({ ghosts: [...document.querySelectorAll('#board-ghosts [data-ghost]')].map(e => e.dataset.ghost), info: document.getElementById('board-vs-plan-info')?.textContent.replace(/\s+/g, ' ').trim(),
        plan: document.getElementById('board-vs-plan-vp')?.dataset.plan ?? null }));
      check('📐 vs plan: the plan\'s positions of my units only, as dashed bases; the bar says which units are away from the plan and the VP the plan has by the end of the round',
        vp.ghosts.length >= 1 && vp.ghosts.every(t => t.startsWith('A:')) && vp.ghosts.includes(gh) && /Dashed bases: your plan “Main”/.test(vp.info) && /Grey Hunters [\d.]+" away/.test(vp.info) && vp.plan != null && /the plan has \d+ by the end of round 1/.test(vp.info), JSON.stringify(vp));
      // (the live bar under the map, with the dashed bases above it)
      await lp.evaluate(() => { const r = document.getElementById('board-live-bar').getBoundingClientRect(); window.scrollBy(0, r.bottom - (innerHeight - 110)); });
      await lp.screenshot({ path: join(SHOTS, 'calc_191_vs_plan.png') });
      // the tracker: the plan's VP beside the VP scored
      await toScore(lp);
      if ((await lp.locator('#play-sheet[open]').count()) === 0) await lp.tap('#play-sheet > summary');
      const sh = await lp.evaluate(() => ({ th: document.querySelector('#play-sheet th.sc-plan')?.textContent, cells: document.querySelectorAll('#play-sheet td.sc-plan').length, line: document.getElementById('play-vs-plan')?.textContent.replace(/\s+/g, ' ').trim() }));
      check('the tracker\'s score sheet: a Plan column beside the VP scored, and a line with the plan\'s VP by now against yours', sh.th === 'Plan A' && sh.cells >= 6 && /Your plan “Main” has \d+ VP by the end of round 1; you have 0/.test(sh.line ?? ''), JSON.stringify(sh));
      await intoView(lp.locator('#play-sheet'));
      await lp.screenshot({ path: join(SHOTS, 'calc_192_tracker_vs_plan.png') });
      await toTable(lp);
      await lp.tap('#board-vs-plan');
      await lp.waitForFunction(() => !document.getElementById('board-ghosts'));
      await coachTab(lp, 'odds');
    }
    // ✓ Positions are current
    await lp.tap('#board-live-confirm');
    check('✓ Positions are current: confirmed for this round and turn; the card drops its warning', (await lp.getAttribute('#board-live-bar', 'data-fresh')) === '1' && (await live()).stamp.round === 1 && (await live()).stamp.turn === 'A' && (await lp.locator('#board-next-stale').count()) === 0);
    // the tracker: their cards, then Turn done
    await lp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(lp);
    for (const c of ['secure-no-mans-land', 'no-prisoners', 'assassination', 'engage-on-all-fronts']) await lp.selectOption('select[data-input="mission-draw"][data-side="B"]', c);
    await lp.tap('#play-turn-done');
    await toTable(lp);
    await ready();
    const l1 = await live();
    check('Turn done on the tracker: the live table keeps the table of that turn and says the positions are from the turn before',
      l1.snaps.length === 1 && l1.snaps[0].round === 1 && l1.snaps[0].turn === 'A' && l1.snaps[0].units === 5 && (await lp.getAttribute('#board-live-bar', 'data-turn')) === 'B' && (await lp.getAttribute('#board-live-bar', 'data-fresh')) === '0' && /Last confirmed in round 1, A's turn/.test(await lp.textContent('#board-live-note')), JSON.stringify(l1));
    const n1 = await next();
    const card = (id) => n1.res.cards.find(c => c.id === id);
    check('their cards from the tracker: Secure No Man\'s Land by moving alone (5 VP), No Prisoners only by destroying, Engage on All Fronts not this turn',
      /Their turn now/.test(await lp.textContent('#board-next-title')) && card('secure-no-mans-land').verdict === 'yes' && card('secure-no-mans-land').vp === 5 && card('no-prisoners').verdict === 'kill' && card('no-prisoners').p > 0.5
      && card('engage-on-all-fronts').verdict === 'no' && n1.res.vpAtStake === 5 && (await lp.getAttribute('#board-next', 'data-vp')) === '5' && (await lp.getAttribute('#board-next-cards [data-card="secure-no-mans-land"]', 'data-verdict')) === 'yes', JSON.stringify(n1.res.cards));
    await lp.tap('#board-live-confirm');
    await lp.evaluate(() => window.scrollTo(0, 0));
    await lp.screenshot({ path: join(SHOTS, 'calc_135_live_table_next_turn.png'), fullPage: true });
    // "Your turn" (1.136.0): a suggestion per unit of mine, the targets, my cards
    {
      const my0 = (await next()).my;
      const order0 = await lp.$$eval('#board-next-host > .card', els => els.map(e => e.id));
      check('Their turn on the tracker: "Their turn now" comes first, "Your next turn" below it', order0.filter(x => x === 'board-next' || x === 'board-my').join() === 'board-next,board-my' && (await lp.locator('#board-update-host #board-log').count()) === 1 && /Your next turn/.test(await lp.textContent('#board-my-title')));
      const ghU = my0.units.find(u => u.key === gh), ghK = my0.kills.find(k => k.key === ghU.attack?.key);
      check('Your turn: the Grey Hunters on the centre hold it, they have a target (an Ork unit, with the odds it is destroyed), and the row flags that they are likely destroyed',
        ghU.job.kind === 'hold' && ghU.job.label === 'Centre' && [boyz, gitz, mega].includes(ghU.attack?.key) && ghU.attack.p > 0.3 && ghU.risk > 0.5 && ghK && ghK.by.some(b => b.key === gh) && Math.abs(ghK.p - ghU.attack.p) < 1e-9
        && (await lp.getAttribute(`#board-my-units [data-unit="${gh}"]`, 'data-target')) === ghU.attack.key
        && (await lp.getAttribute(`#board-my-units [data-unit="${gh}"]`, 'data-job')) === 'hold' && /Hold Centre/.test(await lp.textContent(`#board-my-units [data-unit="${gh}"]`)) && /destroyed in their turn/.test(await lp.textContent(`#board-my-units [data-unit="${gh}"]`)), JSON.stringify({ ghU, ghK }));
      // my cards on the tracker
      await toScore(lp);
      for (const c of ['assassination', 'no-prisoners', 'behind-enemy-lines']) await lp.selectOption('select[data-input="mission-draw"][data-side="A"]', c);
      await toTable(lp);
      await lp.waitForSelector('#board-my[data-state="ready"]');
      await ready();
      const my1 = (await next()).my;
      const mc = (id) => my1.cards.find(c => c.id === id);
      check('Your cards from the tracker: Assassination and No Prisoners only by a kill (with odds), Behind Enemy Lines not this turn; said about "you", not "they"',
        mc('assassination').verdict === 'kill' && mc('assassination').p > 0 && mc('no-prisoners').verdict === 'kill' && mc('behind-enemy-lines').verdict === 'no' && /none of your units/.test(mc('behind-enemy-lines').why)
        && /Warboss/.test(mc('assassination').why) && /if you destroy/.test(mc('assassination').why) && (await lp.locator('#board-my-cards .next-card').count()) === 3 && (await lp.locator('#board-my-kills [data-kill]').first().getAttribute('data-kill')) === my1.kills[0].key, JSON.stringify(my1.cards));
      // 1.152.0: suggestions that follow the turn sequence and play to the score
      {
        const kTop = my1.kills.find(k => /Warboss/.test(k.name));
        check('targets are valued in victory points and say why: the Warboss unit is worth more for my Assassination and No Prisoners',
          kTop && kTop.why.some(w => /Assassination/.test(w)) && kTop.why.some(w => /No Prisoners/.test(w)) && /Worth more than its points: .*Assassination/.test(await lp.textContent(`#board-my-kills [data-kill="${kTop.key}"]`)), JSON.stringify(my1.kills.map(k => [k.name, k.why])));
        check('Your turn carries what the cards now work out: the same objectives in their next turn, their cards, and what they can answer with',
          my1.danger.length === my1.swing.length && Array.isArray(my1.warnings) && my1.theirCards.length === 4 && (await lp.locator('#board-my-warnings [data-warn]').count()) === my1.warnings.length, JSON.stringify({ w: my1.warnings, tc: my1.theirCards.map(c => c.id) }));
        check('Their turn: reserves are named with the round they count from (not in battle round 1), and the objectives have a 🔒 chip each',
          /In reserves ⤓: .*Battlewagon/.test(await lp.textContent('#board-next-off')) && /cannot arrive before battle round 2/.test(await lp.textContent('#board-next-off')) && (await lp.locator('#board-next-objs button[data-action="board-secure"]').count()) === (await next()).res.swing.length);
        // 🔒 secured: none -> you -> them -> none
        const cid = (await next()).res.swing.find(o => o.label === 'Centre').id, chip = `#board-next-objs [data-obj="${cid}"] button[data-action="board-secure"]`;
        await intoView(lp.locator(chip));
        await lp.tap(chip); await ready();
        const s1 = (await next()).res.swing.find(o => o.id === cid);
        check('🔒 on the centre: secured by you (14.03), kept on the live table', s1.secured === 'me' && (await live()).secured[cid] === 'A' && /Secured by you/.test(await lp.textContent(chip)), JSON.stringify(s1.secured));
        await lp.tap(chip); await ready();
        check('🔒 again: secured by them', (await next()).res.swing.find(o => o.id === cid).secured === 'them' && /Secured by them/.test(await lp.textContent(chip)));
        await lp.tap(chip); await ready();
        check('🔒 a third time: not secured', (await next()).res.swing.find(o => o.id === cid).secured == null && Object.keys((await live()).secured).length === 0 && /Not secured/.test(await lp.textContent(chip)));
        // a unit locked in combat: the Meganobz dragged into the Grey Hunters fight them and threaten nobody else
        const megaAt = await unit(mega), ghAt = await unit(gh);
        await moveTo(mega, ghAt.x, ghAt.y + 3.2); await ready();
        const n2 = await next(), logan = await tkOf('A', 'Logan'), megaOnGh = n2.res.threats.find(t => t.key === gh).by.find(b => b.key === mega);
        check('a unit in engagement range: the Meganobz are in combat with the Grey Hunters and are not counted against Logan (they would have to Fall Back first)',
          megaOnGh?.engaged === true && !(n2.res.threats.find(t => t.key === logan)?.by ?? []).some(b => b.key === mega) && /⚔ in combat/.test(await lp.textContent(`#board-next-units [data-unit="${gh}"]`)), JSON.stringify(megaOnGh));
        const ghNow = n2.my.units.find(u => u.key === gh);
        check('Your turn with the Grey Hunters in combat on the centre: they hold it and fight (no shooting at another unit), with the chance they are destroyed when the target fights back',
          ghNow.job.kind === 'hold' && /fight/.test(ghNow.attack?.how ?? '') && !/shoot/.test(ghNow.attack.how) && ghNow.attack.key === mega && ghNow.attack.back >= 0 && /from the objective/.test(await lp.textContent(`#board-my-units [data-unit="${gh}"]`)), JSON.stringify(ghNow));
        await intoView(lp.locator('#board-my'));
        await lp.screenshot({ path: join(SHOTS, 'calc_152_turn_suggestions.png'), fullPage: true });
        await moveTo(mega, megaAt.x, megaAt.y); await ready();
        check('the Meganobz back where they were: the Grey Hunters shoot again', /shoot/.test((await next()).my.units.find(u => u.key === gh).attack?.how ?? ''));
        // 1.153.0: a unit off the table is in reserves, or (⤓) not in this game at all
        {
          const resRows = async () => (await next()).my.units.filter(u => u.reserve).length;
          const r0 = await resRows(), outBtn = lp.locator('#board-army-A button[data-action="board-out"]').first();
          await intoView(outBtn); const outTk = await outBtn.getAttribute('data-tk');
          await outBtn.tap(); await ready();
          check('⤓ next to a unit that is not on the live table: marked as not in this game, it is no longer counted as arriving from reserves',
            r0 >= 2 && (await resRows()) === r0 - 1 && (await live()).out[outTk] === true && !(await next()).my.units.some(u => u.key === outTk) && (await lp.getAttribute(`#board-army-A [data-off="${outTk}"]`, 'data-out')) === '1' && /not counted/.test(await lp.textContent(`#board-army-A [data-off="${outTk}"]`)), `${r0} -> ${await resRows()}`);
          await lp.locator(`#board-army-A [data-off="${outTk}"] button[data-action="board-out"]`).tap(); await ready();
          check('⤓ again: in reserves and counted', (await resRows()) === r0 && Object.keys((await live()).out).length === 0);
          await lp.waitForFunction(() => window.__calc.mission().pairsMore, null, { timeout: 120000 }); await ready();
          const cells = await lp.evaluate(() => Object.values(window.__calc.mission().pairs ?? {}).flatMap(r => Object.values(r)));
          check('the in-cover, standing-still and half-range odds arrive after the first ones: every pair that shoots has in-cover odds, and units with such weapons the other two',
            cells.some(c => c.sMuC != null) && cells.filter(c => c.sMu > 0).every(c => c.sMuC != null && c.sMuC <= c.sMu * 1.15 + 0.3) && cells.some(c => c.sMuR != null && c.sMuR >= c.sMu) && cells.every(c => c.sMuH == null || c.sMuH >= c.sMu * 0.85 - 0.3), `${cells.length} cells, ${cells.filter(c => c.sMuC != null).length} cover, ${cells.filter(c => c.sMuH != null).length} heavy, ${cells.filter(c => c.sMuR != null).length} half`);
        }
        // the prompt for Claude carries the stats, the rules and the wider ACTIONS forms
        const pr = await lp.evaluate(() => window.__calc.board().next.advise.prompt());
        check('the prompt for Claude: unit stats and weapons, mission scoring, turn order, objective positions, distances, and the new ACTIONS forms',
          /"stats":\["[^"]*M\d+(\\")? T\d+ Sv\d\+/.test(pr) && /"weapons":\["\d+x /.test(pr) && /"myMissionScoring":"/.test(pr) && /"firstTurnEachRound":"(me|them)"/.test(pr) && /"inchesToNearestEnemies":\{/.test(pr) && /"name":"Centre","at":\[\d+,\d+\]/.test(pr)
          && /CHARGE \| unit \| enemy unit/.test(pr) && /STRATAGEM \| stratagem name \| unit/.test(pr), pr.slice(0, 200));
      }
      // moves weighed with the mission forecast (1.137.0; 1.138.0: the table counts for the round in progress only)
      {
        await moveTo(gh, 22, 20);
        await weighed();
        await lp.waitForSelector('#board-my[data-moves="done"] #board-my-moves[data-state="done"]');
        const mvs = (await next()).moves;
        check('forecast, battle round 1: every candidate move was weighed; only moves worth 3+ VP over standing still are suggested, and the line says how many',
          mvs.n >= 1 && mvs.best.every(x => x.dVp >= 2) && mvs.kept.moves.every(x => mvs.best.some(y => y.key === x.key)) && (await lp.getAttribute('#board-my-moves', 'data-kept')) === String(mvs.kept.moves.length)
          && (mvs.kept.moves.length ? /you win \d+% of games instead of \d+%/ : /none of the \d+ moves? tried beats standing still by 2 VP/).test(await lp.textContent('#board-my-moves')), JSON.stringify(mvs).slice(0, 600));
        // the live table counts for the round in progress only: not the frozen-table forecast
        const frozen = await lp.evaluate(async () => { const M = await window.__calc.mod('missionview'), F = await window.__calc.mod('forecast'), B = await window.__calc.mod('boardview'); const plan = B.boardPlans().find(x => x.name === 'Live table');
          const vp = (o) => { const r = F.forecast(M.forecastParams({ boardSteps: plan, trials: 1500, ...o })); return r.A.mean + r.B.mean; }; return { frozen: vp({}), round: vp({ boardUntil: M.liveUntil() }), until: M.liveUntil(), now: M.missionState().game.round }; });
        check('the forecast counts the table for this battle round and the next (1.147.0), not for the whole game: far more VP are scored in the rest of the game than with every unit frozen where it stands; the card says so', frozen.until === Math.min(5, frozen.now + 1) && frozen.round > frozen.frozen + 20 && /count for the battle round in progress and the one after it/.test(await lp.textContent('#board-my-how')), JSON.stringify(frozen));
        await moveTo(gh, 22, 28);     // back on the centre for the checks below
        await weighed();
      }
      await intoView(lp.locator('#board-my'));
      await lp.screenshot({ path: join(SHOTS, 'calc_137_your_turn.png'), fullPage: true });
      await lp.tap('button[data-action="board-my-toggle"]');
      check('▴ folds the Your turn card', (await lp.locator('#board-my-units').count()) === 0 && (await lp.getAttribute('#board-my', 'data-open')) === '0');
      await lp.tap('button[data-action="board-my-toggle"]');
    }
    // ⚡ battle-shocked: no OC
    await lp.locator(`button[data-action="board-pick"][data-tk="${gh}"]`).first().tap();
    await lp.tap('#board-shock');
    await ready();
    const c2 = (await next()).res.swing.find(o => o.label === 'Centre');
    check('⚡ Battle-shocked on the unit holding the centre: it brings no OC, they control it', c2.mine === 0 && c2.verdict === 'theirs' && (await live()).shock[gh] === true && /⚡/.test(await lp.textContent(`#board-svg [data-tok="${gh}"]`)), JSON.stringify(c2));
    // the second turn of the round ends: battle round 2 gets its step; my battle-shock ends as my turn starts
    await toScore(lp);
    await lp.tap('#play-turn-done');
    await toTable(lp);
    const l2 = await live();
    check('the round ends: the live table gets a Turn 2 step and is on it; the battle-shock of the player whose turn starts is over',
      l2.steps.join() === 'Deploy,Turn 1,Turn 2' && l2.cur === 2 && l2.snaps.length === 2 && l2.snaps[1].turn === 'B' && !l2.shock[gh] && (await lp.getAttribute('#board-live-bar', 'data-round')) === '2', JSON.stringify(l2));
    // battle round 2, my turn: a move onto the centre now scores, and the forecast suggests it
    {
      await moveTo(gh, 22, 20);
      await weighed();
      await lp.waitForSelector('#board-my[data-moves="done"] #board-my-moves[data-state="done"]');
      const mvs = (await next()).moves;
      const ghMove = mvs.kept.moves.find(x => x.unit === gh);
      check('forecast, battle round 2: moving the Grey Hunters onto an objective in reach beats standing still by 3+ VP and is the suggestion on their row',
        ghMove && ghMove.kind === 'obj' && ghMove.dist <= 7.01 && ghMove.addVp >= 3 && mvs.kept.vp > mvs.base.vp + 3
        && mvs.best.every(x => x.riskThere >= 0 && x.riskThere <= 1 && x.riskHere >= 0)   // (1.141.0) how exposed the unit is where the move ends
        && (await lp.getAttribute(`#board-my-units [data-unit="${gh}"] [data-move]`, 'data-move')) === ghMove.obj && new RegExp(`Move [\\d¼½¾]+" (into|to) ${ghMove.label} · \\+\\d+ VP`).test(await lp.textContent(`#board-my-units [data-unit="${gh}"]`)), JSON.stringify(mvs).slice(0, 900));
      check('one line sums the moves up: win % with them against win % as it stands, the table counting for this battle round', /you win \d+% of games instead of \d+%/.test(await lp.textContent('#board-my-moves')) && /counts for this battle round and the next/.test(await lp.textContent('#board-my-moves')));
      // (1.139.0) tap the suggestion: the unit ringed on the map, the move as a dashed arrow to dashed bases, the attack as an arrow
      if (ghMove) {
        await lp.locator(`#board-my-units [data-unit="${gh}"]`).tap();
        const hint = await lp.evaluate(() => ({ h: window.__calc.board().next.hint, text: window.__calc.board().next.hintText, sel: window.__calc.board().sel, layer: [...document.querySelectorAll('#hint-layer [data-hint]')].map(e => e.dataset.hint),
          ghost: document.querySelector('#hint-layer [data-hint="ghost"]')?.getAttribute('transform'), ringTk: document.querySelector('#hint-layer [data-hint="ring"]')?.dataset.tk }));
        const at = /translate\(([\d.-]+),([\d.-]+)\)/.exec(hint.ghost ?? '');
        check('tap a suggestion: that unit is selected and ringed on the map, its move drawn as a dashed arrow to dashed bases where it would end, its attack as an arrow',
          hint.h?.kind === 'my-unit' && hint.h.tk === gh && hint.sel === gh && hint.ringTk === gh && hint.layer.includes('ghost') && hint.layer.includes('move') && hint.layer.includes('hit')
          && at && Math.abs(Number(at[1]) - ghMove.x) < 0.02 && Math.abs(Number(at[2]) - ghMove.y) < 0.02 && (await lp.locator(`#board-my-units [data-unit="${gh}"].on`).count()) === 1, JSON.stringify(hint));
        check('a line above the map says it in full names, with the distance and what counts as in range', /Grey Hunters: move [\d¼½¾]+" into the terrain area of /.test(hint.text) && /counts as in range/.test(await lp.textContent('#board-hint-bar')), hint.text);
        await lp.evaluate(() => window.scrollTo(0, 0));
        await lp.screenshot({ path: join(SHOTS, 'calc_140_suggestion_on_map.png') });
        // a target: everything sent at it points to it; one of my units under Their next turn: who can reach it
        await lp.locator('#board-my-kills .next-obj').first().tap();
        const kh = await lp.evaluate(() => ({ h: window.__calc.board().next.hint, hits: document.querySelectorAll('#hint-layer [data-hint="hit"]').length, by: window.__calc.board().next.my.kills[0].by.filter(x => !x.reserve).length }));
        check('tap a target: an arrow from each unit sent at it', kh.h.kind === 'my-kill' && kh.hits === kh.by && kh.hits >= 1, JSON.stringify(kh));
        await lp.locator('#board-next-units .next-unit').first().tap();
        const th = await lp.evaluate(() => ({ h: window.__calc.board().next.hint, hits: document.querySelectorAll('#hint-layer [data-hint="hit"]').length }));
        check('tap one of my units under Their next turn: an arrow from each enemy unit that can reach it', th.h.kind === 'their-unit' && th.hits >= 1, JSON.stringify(th));
        await lp.tap('#board-hint-clear');
        check('✕ clears the suggestion from the map', (await lp.locator('#hint-layer').count()) === 0 && (await lp.locator('#board-hint-bar').count()) === 0);
      }
      // (1.149.0) stratagems in the odds, and the other player's reply in the weighed moves
      {
        await lp.waitForFunction(() => window.__calc.board().next?.strats?.state === 'done', null, { timeout: 90000 });
        const sx = await lp.evaluate(() => { const b = window.__calc.board().next; return { n: b.strats.n ?? 0, best: Object.values(b.strats.best ?? {}).map(x => ({ name: x.name, cp: x.cp, p0: x.p0, p1: x.p1, w0: x.w0, w1: x.w1 })), rows: [...document.querySelectorAll('#board-my-kills [data-strat]')].map(e => ({ name: e.dataset.strat, p0: Number(e.dataset.p0), p1: Number(e.dataset.p1), text: e.textContent })), kills: b.my.kills.length, reply: b.moves?.reply, turn: window.__calc.mission().game?.next }; });
        check('stratagems: each attack on my targets is run again with each of the attacker\'s stratagems; one is named only where it adds to the attack, with its CP cost',
          (sx.kills === 0 || sx.n >= 1) && sx.best.every(x => x.cp >= 0 && (x.p1 - x.p0 >= 0.05 - 1e-9 || x.w1 - x.w0 >= 1 - 1e-9)) && sx.rows.length === Math.min(sx.best.length, 4) && sx.rows.every(r => /\(\d CP/.test(r.text) && /(destroyed on its own instead of|wounds on average instead of)/.test(r.text)), JSON.stringify(sx).slice(0, 700));
        const how = await lp.textContent('#board-my-moves');
        check('weighed moves: in my own turn the other player\'s likely reply is played in, and the line says so', sx.reply === true ? /reply/.test(how) : !/reply/.test(how), `${sx.reply} ${how.slice(0, 200)}`);
      }
      // (1.145.0) play the game out: both players follow the cards every turn to round 5, scored by the forecast,
      // shown NEXT TO the usual forecast line (which stays), and put on the board as a plan of its own
      {
        const usual = await lp.textContent('#board-my-moves');
        check('Play the game out is offered on Your turn, as a second opinion', (await lp.locator('#board-playout-run').count()) === 1 && /second opinion next to the forecast/.test(await lp.textContent('#board-playout')));
        await intoView(lp.locator('#board-playout-run'));
        await lp.tap('#board-playout-run');
        await lp.waitForFunction(() => window.__calc.board().next?.play?.state === 'done', null, { timeout: 120000 });
        const pl = await lp.evaluate(() => { const m = window.__calc.board().next.play, g = window.__calc.mission(); return { win: m.out.win, base: m.base.win, vp: m.vp, from: m.from, rounds: m.steps.map(x => x.round), turns: m.log.map(l => `${l.round}${l.side}`), moved: m.log.reduce((a, l) => a + l.moves.filter(x => x.dist > 0).length, 0), kinds: [...new Set(m.log.flatMap(l => l.moves.map(x => x.kind)))], round: g.game?.round }; });
        check('the game is played to the end of round 5, turn by turn, both players moving', pl.rounds.at(-1) === 5 && pl.rounds[0] === pl.from && pl.turns.length >= pl.rounds.length && ['A', 'B'].every(X => pl.turns.some(t => t.endsWith(X))) && pl.moved >= 2, JSON.stringify(pl));
        const line = await lp.textContent('#board-playout');
        check('the card gives its win chance and average score, and the usual forecast beside it', /Played out to the end of the game: you win \d+% of games, \d+ – \d+ VP on average/.test(line) && /forecast of the table as it stands says \d+%/.test(line) && pl.win >= 0 && pl.win <= 1, line.slice(0, 260));
        const rws = await lp.evaluate(() => [...document.querySelectorAll('#board-playout-rounds tbody tr')].map(e => ({ r: Number(e.dataset.round), h: Number(e.dataset.half), mover: e.dataset.mover, me: Number(e.dataset.me), opp: Number(e.dataset.opp), ahead: Number(e.dataset.ahead) })));
        check('a row per player turn still to play (1.149.0): whose turn, the score after it, how often I am ahead, units left; scores only grow and the last row is the final score',
          rws.length >= pl.rounds.length && rws.length <= 2 * pl.rounds.length && rws.at(-1).r === 5 && rws.at(-1).h === 1 && rws.every((x, i) => ['A', 'B'].includes(x.mover) && (i === 0 || ((x.r > rws[i - 1].r || x.h > rws[i - 1].h) && x.mover !== rws[i - 1].mover && x.me >= rws[i - 1].me - 0.06 && x.opp >= rws[i - 1].opp - 0.06)) && x.ahead >= 0 && x.ahead <= 1)
          && Math.abs(rws.at(-1).me - pl.vp.me) < 0.06 && Math.abs(rws.at(-1).opp - pl.vp.opp) < 0.06 && /Units left/.test(await lp.textContent('#board-playout-rounds')), JSON.stringify(rws));
        // (1.155.0) VP this turn: each row's score less the row before (the first row: less the score the forecast started
        // from), never negative, and the gains add up to the final score
        const gains = await lp.evaluate(() => { const m = window.__calc.board().next.play; return { rows: [...document.querySelectorAll('#board-playout-rounds tbody tr')].map((e, i) => ({ gm: Number(e.dataset.gainMe), go: Number(e.dataset.gainOpp), me: m.rounds[i]?.me, opp: m.rounds[i]?.opp, cell: e.querySelector('.pl-gain')?.textContent ?? '' })), head: document.querySelector('#board-playout-rounds thead')?.textContent ?? '', vp: m.vp, start: m.rounds.length ? { me: m.rounds[0].me - m.rounds[0].gain.me, opp: m.rounds[0].opp - m.rounds[0].gain.opp } : null }; });
        check('play-out: a VP this turn column, one gain per player turn for each side, that adds up to the final score (1.155.0)',
          /VP this turn/.test(gains.head) && gains.rows.length === rws.length && gains.rows.every((x, i) => Number.isFinite(x.gm) && Number.isFinite(x.go) && x.gm >= -0.06 && x.go >= -0.06 && /^\+\d+\.\d – \+\d+\.\d$/.test(x.cell.trim())
            && (i === 0 || (Math.abs(x.gm - (x.me - gains.rows[i - 1].me)) < 0.02 && Math.abs(x.go - (x.opp - gains.rows[i - 1].opp)) < 0.02)))
          && gains.start && gains.start.me >= 10 - 1e-6 && Math.abs(gains.start.me + gains.rows.reduce((a, x) => a + x.gm, 0) - gains.vp.me) < 0.1 && Math.abs(gains.start.opp + gains.rows.reduce((a, x) => a + x.go, 0) - gains.vp.opp) < 0.1, JSON.stringify(gains).slice(0, 700));
        check('the usual forecast line is still there, unchanged', (await lp.textContent('#board-my-moves')) === usual && (await lp.getAttribute('#board-my-moves', 'data-state')) === 'done');
        check('it says plainly how simple the rule is', /nobody plans ahead/.test(await lp.textContent('#board-playout-how')) && /go round dense terrain/.test(await lp.textContent('#board-playout-how')));
        // (1.148.0) the walk itself: nobody on anybody else, reserves come on, likely casualties take no further part
        const walk = await lp.evaluate(() => { const m = window.__calc.board().next.play, ext = (fp) => fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, fp.ry ?? 0, fp.hh ?? 0);
          let overlaps = 0; const which = []; const start = new Set([...m.steps[0].A, ...m.steps[0].B].map(u => u.key));
          // (two units the test itself set down on each other, neither of which moves in the play-out, are not its doing)
          const at0 = new Map([...m.steps[0].A, ...m.steps[0].B].map(u => [u.key, `${u.x},${u.y}`])), still = (st, k) => { const u = [...st.A, ...st.B].find(q => q.key === k); return !!u && at0.get(k) === `${u.x},${u.y}`; };
          for (const st of m.steps.slice(1)) { const all = [...st.A, ...st.B].flatMap(u => u.models.map(md => ({ k: u.key, x: u.x + md.dx, y: u.y + md.dy, r: ext(md.fp) })));
            for (const p of all) for (const q of all) if (p.k < q.k && Math.hypot(p.x - q.x, p.y - q.y) < p.r + q.r - 0.05 && !(still(st, p.k) && still(st, q.k))) { overlaps++; if (which.length < 6) which.push(`r${st.round}:${p.k}/${q.k}`); } }
          const arrive = m.log.flatMap(l => l.moves.filter(x => x.kind === 'arrive').map(x => ({ unit: x.unit, round: l.round })));
          const lost = m.log.flatMap(l => (l.lost ?? []).map(x => ({ unit: x.unit, round: l.round, p: x.p })));
          const actsAfter = lost.filter(x => m.log.some(l => l.round > x.round && l.moves.some(mv => mv.unit === x.unit))).length;
          return { overlaps, which, kinds: m.log.flatMap(l => l.moves.map(x => `r${l.round}${l.side}:${x.unit}:${x.kind}`)).slice(0, 60), arrive, lost: lost.length, actsAfter, gone: Object.keys(m.gone ?? {}).length, last: m.steps.at(-1).A.length + m.steps.at(-1).B.length, first: start.size }; });
        check('play-out: from round 2 on no base ends on another base', walk.overlaps === 0, JSON.stringify(walk));
        check('play-out: reserves come on from round 2 (never round 1), and are on the table from then on', walk.arrive.every(x => x.round >= 2 && x.round <= 3) && walk.last >= walk.first, JSON.stringify(walk));
        check('play-out: a unit that is likely destroyed takes no further part, and the log says so', walk.actsAfter === 0 && walk.lost <= walk.gone, JSON.stringify(walk));
        await lp.tap('#board-playout-log-btn');
        const logText = await lp.textContent('#board-playout-log');
        check('Show who did what: a block per player turn with each unit\'s action', /Round \d · /.test(logText) && /(takes|holds|walks towards|charges|shoots) /.test(logText) && (await lp.locator('#board-playout-log > div').count()) === pl.turns.length, logText.slice(0, 200));
        // (1.155.0) who attacked what: a line per target with each attacker and how it attacked, this turn's chance and
        // the chance by now, as the play-out counted them; and the units that attacked nothing
        const atk = await lp.evaluate(() => { const m = window.__calc.board().next.play;
          return { memo: m.log.flatMap(l => (l.attacks ?? []).map(a => ({ t: `${l.round}${l.side}`, unit: a.unit, p: a.p, now: a.now, by: a.by.map(b => `${b.key}:${b.how}`).join(',') }))),
            dom: [...document.querySelectorAll('#board-playout-log [data-attack]')].map(e => ({ t: e.closest('[data-turn]')?.dataset.turn, unit: e.dataset.attack, p: Number(e.dataset.p), now: Number(e.dataset.now), by: e.dataset.by, text: e.textContent })),
            idle: document.querySelectorAll('#board-playout-log [data-idle]').length, heads: [...document.querySelectorAll('#board-playout-log i')].map(e => e.textContent) }; });
        check('Show who did what: an Attacks part per turn, each target with who attacked it and how, its chance this turn and by now (1.155.0)',
          atk.memo.length >= 1 && atk.dom.length === atk.memo.length && atk.dom.every((d, i) => d.t === atk.memo[i].t && d.unit === atk.memo[i].unit && d.by === atk.memo[i].by && Math.abs(d.p - atk.memo[i].p) < 0.001
            && /⚔ .+ (shoots|fights|charges).* → .+: (\d+%|under 1%) destroyed this turn/.test(d.text) && d.now >= d.p - 1e-9 && (d.now - d.p > 0.005 ? / · \d+% by now/.test(d.text) : !/by now/.test(d.text)))
          && atk.heads.includes('Attacks') && atk.heads.includes('Moves'), JSON.stringify(atk).slice(0, 900));
        await intoView(lp.locator('#board-playout'));
        await lp.screenshot({ path: join(SHOTS, 'calc_145_play_out.png') });
        await intoView(lp.locator('#board-playout-log'));
        await lp.screenshot({ path: join(SHOTS, 'calc_155_play_out_attacks.png') });
        await lp.tap('#board-playout-log-btn');
        const liveTokens = await lp.evaluate(() => JSON.stringify(window.__calc.board().stepTokens));
        await lp.tap('#board-playout-plan');
        await lp.waitForFunction(() => !window.__calc.board().live?.on);
        const pv = await lp.evaluate(() => ({ plans: [...document.querySelectorAll('[data-action="board-plan-pick"]')].map(e => [e.textContent.trim(), e.classList.contains('on')]), steps: window.__calc.board().plan.steps.map(x => x.name), rounds: [...document.querySelectorAll('.b-steps .pt-pair')].map(e => e.dataset.round) }));
        check('See it on the board: a plan "Played out" of its own, with a step per battle round to Turn 5', pv.plans.some(x => /Played out/.test(x[0]) && x[1]) && pv.steps.at(-1) === 'Turn 5' && pv.rounds.join() === '1,2,3,4,5', JSON.stringify(pv));
        await lp.evaluate(() => window.scrollTo(0, 0));
        await lp.tap('.pt-pair[data-round="5"] [data-h="0"]');
        await lp.screenshot({ path: join(SHOTS, 'calc_145_played_out_turn5.png') });
        // (1.156.0) what happened, on the map: for the player turn on screen, a move arrow per unit that moved, an
        // attack arrow per attacker, a result per target, ✕ on what is likely destroyed, a charge with its chance;
        // the same in words above the map; grey ☠ in the turns after
        {
          const kept = await lp.evaluate(() => { const p = window.__calc.board().plan; return { log: p.log ?? null, first: p.first }; });
          check('the plan "Played out" keeps what happened in each player turn (moves with where they started, attacks, losses)', Array.isArray(kept.log) && kept.log.length === pl.turns.length && kept.log.some(l => l.moves.some(m => m.fx != null && m.dist > 0)), JSON.stringify(kept).slice(0, 300));
          const busy = kept.log.filter(l => !l.done && l.attacks.length).sort((a, b) => b.attacks.length + b.moves.length - a.attacks.length - a.moves.length)[0];
          const goTo = async (l) => { await lp.evaluate(() => window.scrollTo(0, 0)); await lp.tap(`.pt-pair[data-round="${l.round}"] [data-h="${l.side === kept.first ? 1 : 0}"]`); };
          check('play-out map: a player turn with attacks to look at', !!busy, JSON.stringify(kept.log.map(l => [l.round, l.side, l.attacks.length])));
          if (busy) {
            await goTo(busy);
            const drawn = await lp.evaluate(() => { const g = document.querySelector('#playout-layer'); const q = (s) => [...(g?.querySelectorAll(s) ?? [])];
              return { turns: g?.dataset.turns ?? null, moves: q('[data-po="move"]').map(e => e.dataset.tk), charges: q('[data-po="charge"]').map(e => ({ tk: e.dataset.tk, cp: Number(e.dataset.cp), text: e.textContent })), attacks: q('[data-po="attack"]').map(e => `${e.dataset.tk}>${e.dataset.target}:${e.dataset.how}`),
                results: q('[data-po="result"]').map(e => ({ t: e.dataset.target, dead: e.dataset.dead, text: e.textContent })), arrive: q('[data-po="arrive"]').length,
                lines: [...document.querySelectorAll('#board-po-turn [data-po-line]')].map(e => ({ t: e.dataset.poLine, text: e.textContent })), head: document.querySelector('#board-po-turn')?.dataset.turns ?? null,
                placed: window.__calc.board().tokens.map(t => t.tk) }; });
            const on = new Set(drawn.placed);
            const wantAtk = busy.attacks.flatMap(a => a.by.filter(b => on.has(b.key) && on.has(a.unit)).map(b => `${b.key}>${a.unit}:${b.how}`)).sort();
            const wantMoves = busy.moves.filter(m => m.kind !== 'charge' && m.kind !== 'arrive' && m.fx != null && on.has(m.unit) && m.dist > 0.3).map(m => m.unit);
            check('play-out map: the turn on screen is the one picked, on the map and in the words above it', drawn.turns === `${busy.round}${busy.side}` && drawn.head === drawn.turns, JSON.stringify(drawn).slice(0, 400));
            check('play-out map: an arrow from each attacker to its target, coloured by how it attacked (shoot, fight, charge), as the play-out counted them', JSON.stringify([...drawn.attacks].sort()) === JSON.stringify(wantAtk), JSON.stringify({ drawn: drawn.attacks, wantAtk }));
            check('play-out map: on each target the chance it is destroyed this turn, about how many models it loses, ✕ ☠ when it is likely destroyed',
              drawn.results.length === busy.attacks.filter(a => on.has(a.unit)).length && drawn.results.every(r => /(\d+%|<1%) destroyed/.test(r.text) && (r.dead === '1') === busy.lost.some(x => x.unit === r.t) && (r.dead !== '1' || /☠/.test(r.text))), JSON.stringify(drawn.results));
            check('play-out map: a move arrow from where each unit stood (moves of 0.3" and more)', wantMoves.every(u => drawn.moves.includes(u)), JSON.stringify({ drawn: drawn.moves, wantMoves }));
            check('play-out map: the words above the map give each target with who attacked it, how, and the result', drawn.lines.length === busy.attacks.length && drawn.lines.every(x => /→ .+: (\d+%|under 1%) destroyed this turn/.test(x.text) && /(shoots|fights|charges)/.test(x.text)), JSON.stringify(drawn.lines).slice(0, 500));
            await intoView(lp.locator('#board-po-turn'));
            await lp.screenshot({ path: join(SHOTS, 'calc_156_played_out_on_map.png') });
            await intoView(lp.locator('#board-svg'));
            await lp.locator('#board-svg').screenshot({ path: join(SHOTS, 'calc_156_played_out_map.png') });
            // a charge, where the play-out made one: orange, with the chance the roll comes off
            const ch = kept.log.find(l => !l.done && l.moves.some(m => m.kind === 'charge' && on.has(m.unit)));
            if (ch) {
              await goTo(ch);
              const cd = await lp.evaluate(() => ({ map: [...document.querySelectorAll('#playout-layer [data-po="charge"]')].map(e => ({ tk: e.dataset.tk, cp: Number(e.dataset.cp), text: e.textContent })), words: [...document.querySelectorAll('#board-po-turn [data-po-charge]')].map(e => e.textContent) }));
              const want = ch.moves.filter(m => m.kind === 'charge');
              check('play-out map: each charge drawn in orange with the chance its roll comes off, and said in words', cd.words.length === want.length && cd.words.every(w => /charges .+: (the charge roll comes off \d+%|in reach without a roll)/.test(w)) && cd.map.every(x => /charge (\d+% to make it|\(in reach\))/.test(x.text)), JSON.stringify(cd));
              await intoView(lp.locator('#board-po-turn'));
              await lp.screenshot({ path: join(SHOTS, 'calc_156_played_out_charge.png') });
              await intoView(lp.locator('#board-svg'));
              await lp.locator('#board-svg').screenshot({ path: join(SHOTS, 'calc_156_played_out_charge_map.png') });
            } else console.log('  (note) the play-out made no charge in this test game: the charge drawing is covered by the unit tests only');
            // grey ☠ in a later turn on a unit likely destroyed before
            const lostAt = kept.log.find(l => (l.lost ?? []).some(x => on.has(x.unit)));
            const later = lostAt ? kept.log.find(l => 2 * l.round + (l.side === kept.first ? 0 : 1) > 2 * lostAt.round + (lostAt.side === kept.first ? 0 : 1)) : null;
            if (later) {
              await goTo(later);
              const gone = await lp.evaluate(() => [...document.querySelectorAll('#playout-layer [data-po="gone"]')].map(e => ({ tk: e.dataset.tk, text: e.textContent })));
              const want = lostAt.lost.filter(x => on.has(x.unit)).map(x => x.unit);
              check('play-out map: a unit likely destroyed stays marked ☠ (grey, with the round) in the turns after', want.every(u => gone.some(g => g.tk === u && /☠ round \d/.test(g.text))), JSON.stringify({ gone, want }));
            } else console.log('  (note) no unit was likely destroyed before the last player turn in this test game');
            // 🗺 On the map takes the drawing off and puts it back
            await lp.tap('#board-po-map');
            const offN = await lp.locator('#playout-layer').count();
            await lp.tap('#board-po-map');
            check('play-out map: 🗺 On the map takes the drawing off and puts it back', offN === 0 && (await lp.locator('#playout-layer').count()) === 1);
            await lp.tap('.pt-pair[data-round="5"] [data-h="0"]');
          }
        }
        // (1.146.0) a battle round by player turn: after the first player's turn the other player's units still stand
        // where the round before left them; ◀ ▶ step a player turn at a time; a unit moved there is moved in its own step
        {
          const half = () => lp.evaluate(() => { const b = window.__calc.board(), st = b.plan.steps, r = b.cur, F = b.first; const same = (t, o) => !!o && Math.abs(t.x - o.x) < 1e-6 && Math.abs(t.y - o.y) < 1e-6;
            const o = { cur: r, half: b.half, first: F, firstAtR: 0, nFirst: 0, otherAtR: 0, otherAtPrev: 0, nOther: 0, differ: 0, pos: Number(document.getElementById('board-half-row')?.dataset.pos ?? -1) };
            for (const t of b.tokens) { if (t.tk.startsWith(F + ':')) { o.nFirst++; o.firstAtR += same(t, st[r].tokens[t.tk]); } else { o.nOther++; o.otherAtR += same(t, st[r].tokens[t.tk]); o.otherAtPrev += same(t, st[r - 1].tokens[t.tk]); if (!same(st[r].tokens[t.tk], st[r - 1].tokens[t.tk])) o.differ++; } }
            return o; });
          const endV = await half();
          const chips = await lp.evaluate(() => ({ pairs: [...document.querySelectorAll('.b-steps .pt-pair')].map(e => e.textContent.replace(/\s+/g, '')), plain: [...document.querySelectorAll('.b-steps [data-action="board-step"]')].map(e => e.textContent.trim()), on: document.querySelector('.b-steps .chip.pt.on')?.dataset }));
          check('with it on each round is a pair of chips, the first player then the other, in one row with Deploy (1.147.0)',
            chips.pairs.length === 5 && chips.pairs.every((x, k) => x === `${k + 1}${endV.first}${endV.first === 'A' ? 'B' : 'A'}`) && chips.plain.join() === 'Deploy' && chips.on?.i === '5' && chips.on?.h === '0', JSON.stringify(chips));
          check('the line under the chips says what is on the board; the end of round 5 is the last player turn', ['A', 'B'].includes(endV.first) && endV.half === false && endV.otherAtR === endV.nOther && endV.pos === 10 && /Round 5, after .* has moved too \(the end of the round\)/.test(await lp.textContent('#board-half-note')) && await lp.isDisabled('#board-half-next'), JSON.stringify(endV));
          // a round in which the second player moved: look at it after the first player's turn
          let hv = endV;
          for (let k = 0; k < 9 && !(hv.half && hv.differ > 0); k++) { await lp.tap('#board-half-prev'); hv = await half(); }
          check('after the first player\'s turn: the first player\'s units as at the end of the round, the other player\'s still where the round before left them',
            hv.half && hv.differ > 0 && hv.firstAtR === hv.nFirst && hv.otherAtPrev === hv.nOther && hv.otherAtR < hv.nOther && /still stands where (round \d|deployment) left it/.test(await lp.textContent('#board-half-note'))
            && (await lp.getAttribute(`.pt-pair[data-round="${hv.cur}"] [data-h="1"]`, 'aria-pressed')) === 'true', JSON.stringify(hv));
          await lp.evaluate(() => window.scrollTo(0, 0));
          await lp.screenshot({ path: join(SHOTS, 'calc_147_by_player_turn.png') });
          // a unit of the other player moved in this view: that is where it stood at the end of the round before
          const S = hv.first === 'A' ? 'B' : 'A';
          const tkS = await lp.evaluate((X) => window.__calc.board().tokens.find(t => t.tk.startsWith(X + ':')).tk, S), tkF = await lp.evaluate((X) => window.__calc.board().tokens.find(t => t.tk.startsWith(X + ':')).tk, hv.first);
          const tokAt = (tk) => lp.evaluate((k) => { const b = window.__calc.board(), st = b.plan.steps; return { r: [st[b.cur].tokens[k].x, st[b.cur].tokens[k].y], prev: [st[b.cur - 1].tokens[k].x, st[b.cur - 1].tokens[k].y] }; }, tk);
          const s0 = await tokAt(tkS), f0 = await tokAt(tkF), uS = await unit(tkS), uF = await unit(tkF);
          await moveTo(tkS, uS.x + 1.5, uS.y); await moveTo(tkF, uF.x - 1.5, uF.y);
          const s1 = await tokAt(tkS), f1 = await tokAt(tkF);
          check('a unit moved in this view is moved in the step it belongs to: the other player\'s in the round before, the first player\'s in this round',
            Math.abs(s1.prev[0] - s0.prev[0]) > 0.5 && s1.r[0] === s0.r[0] && Math.abs(f1.r[0] - f0.r[0]) > 0.5 && f1.prev[0] === f0.prev[0], JSON.stringify({ s0, s1, f0, f1 }));
          await lp.tap('#board-half-next');
          const nx = await half();
          check('▶ goes on a player turn: the end of the same round', nx.cur === hv.cur && nx.half === false && nx.pos === hv.pos + 1 && nx.otherAtR === nx.nOther, JSON.stringify(nx));
          await lp.tap('.pt-pair[data-round="1"] [data-h="1"]');
          const r1 = await half();
          check('a tap on a chip picks the round and the player turn at once: round 1, after the first player', r1.cur === 1 && r1.half === true && r1.pos === 1, JSON.stringify(r1));
          await lp.tap('.pt-pair[data-round="5"] [data-h="0"]');
        }
        // the live table is untouched; the plan is removed again
        await lp.tap('button[data-action="board-plan-delete"]');
        await lp.tap('#tab-play'); await lp.waitForSelector('#board-live-bar');   // (1.192.0) the game is on Play: no way into it from Plan once it is under way
        check('the live table is as it was', (await lp.evaluate(() => JSON.stringify(window.__calc.board().stepTokens))) === liveTokens && (await lp.locator('[data-action="board-plan-pick"]', { hasText: 'Played out' }).count()) === 0);
        await weighed();
      }
      // (1.142.0) by hand, with no API key: copy the prompt, paste it into Claude, paste the answer back
      {
        await lctx.grantPermissions(['clipboard-read', 'clipboard-write']);
        const posts = [];
        const onReq = (r) => { if (r.url().endsWith('/api/calc-advise') && r.method() === 'POST') posts.push(1); };
        lp.on('request', onReq);
        check('Plan from Claude: 📋 Copy prompt for Claude is there next to the direct route', (await lp.locator('#board-advise-copy').count()) === 1 && /Copy prompt for Claude/.test(await lp.textContent('#board-advise-copy')));
        await lp.tap('#board-advise-copy');
        await lp.waitForSelector('#board-advise-pastebox');
        const clip = await lp.evaluate(() => navigator.clipboard.readText());
        const want = await lp.evaluate(() => window.__calc.board().next.advise.prompt());
        check('the prompt is on the clipboard: the instructions, both armies and the game now; nothing was sent to the server',
          clip === want && clip.startsWith('You advise a Warhammer 40,000 (11th edition) player') && /BOTH ARMIES \(the same all game\):\n\{/.test(clip) && /THE GAME NOW:\n\{/.test(clip) && /"faction":"Orks"/.test(clip) && posts.length === 0
          && /Prompt copied \([\d,]+ characters\)/.test(await lp.textContent('#board-advise-copied')) && (await lp.getAttribute('#board-advise-pastebox a', 'href')) === 'https://claude.ai/new', `${clip.length} chars`);
        // (1.143.0) Show the plan with nothing pasted says so; what is pasted stays over a redraw
        await lp.tap('#board-advise-show');
        check('Show the plan with an empty box: it says to paste the answer first', /Paste Claude’s answer into the box first/.test(await lp.textContent('#board-advise-paste-error')) && (await lp.locator('#board-advise-text').count()) === 0);
        const PASTED = '## Plan\n**Hold** the centre with the Grey Hunters.\n\n1. Grey Hunters: stay on the objective.\n\n**ACTIONS**\nHOLD | Grey Hunters | Centre\nATTACK | Grey Hunters | Flash Gitz\nMOVE | Grey Hunters | The Moon';
        await lp.fill('#board-advise-paste', PASTED);
        await lp.locator(`button[data-action="board-pick"][data-tk="${gh}"]`).first().tap();
        check('the Board redraws (a unit tapped) while the answer is in the box: the pasted text is still there', (await lp.inputValue('#board-advise-paste')) === PASTED);
        await intoView(lp.locator('#board-advise-pastebox'));
        await lp.screenshot({ path: join(SHOTS, 'calc_142_copy_prompt_paste_answer.png') });
        await lp.tap('#board-advise-show');
        await lp.waitForSelector('#board-advise-text');
        check('paste the answer, Show the plan: shown without the chat markdown, marked as pasted in for this round and turn, kept with the live table',
          (await lp.textContent('#board-advise-text')) === 'Plan\nHold the centre with the Grey Hunters.\n\n1. Grey Hunters: stay on the objective.' && (await lp.getAttribute('#board-advise-text', 'data-pasted')) === '1' && (await lp.locator('#board-advise-paste-error').count()) === 0
          && /Pasted in for round 2, A’s turn/.test(await lp.textContent('#board-advise-note')) && (await lp.evaluate(() => window.__calc.board().next.advise.kept?.text ?? '')).startsWith('Plan\nHold') && posts.length === 0);
        // (1.143.0) the plan's ACTIONS lines drawn on the map
        const drawn = await lp.evaluate(() => ({ layer: [...document.querySelectorAll('#plan-layer [data-plan]')].map(e => [e.dataset.plan, e.dataset.tk, e.dataset.target ?? '']), nums: [...document.querySelectorAll('#plan-layer [data-plan-n]')].map(e => e.dataset.planN), list: [...document.querySelectorAll('#board-plan-actions li')].map(e => [e.dataset.kind, e.dataset.ok, e.textContent.replace(/\s+/g, ' ').trim()]) }));
        check('the plan is drawn on the map: a ring on the unit that holds, an arrow to its target, numbered as in the list; a line naming no objective is listed as not drawn',
          drawn.layer.length === 2 && drawn.layer[0][0] === 'hold' && drawn.layer[0][1] === gh && drawn.layer[1][0] === 'attack' && drawn.layer[1][2] === gitz && drawn.nums.join() === '1,2'
          && drawn.list.length === 3 && drawn.list[2][1] === '0' && /not drawn: no objective is called “The Moon”/.test(drawn.list[2][2]), JSON.stringify(drawn));
        // what to look at: the Board goes to the map; the line saying the plan is drawn there is under it (1.173.0: the map keeps its place)
        await lp.waitForTimeout(700);
        const inView = (id) => lp.evaluate((id) => { const r = document.getElementById(id)?.getBoundingClientRect(); return !!r && r.top >= 0 && r.top < innerHeight; }, id);
        check('after Show the plan: the map is in view, with the line saying Claude’s plan is drawn on it (2 steps) under it',
          (await inView('board-host')) && (await lp.evaluate(() => document.getElementById('board-plan-bar').getBoundingClientRect().top >= document.getElementById('board-host').getBoundingClientRect().bottom)) && /Claude’s plan is drawn on the map: 2 steps/.test((await lp.textContent('#board-plan-bar')).replace(/\s+/g, ' ')) && /This is the plan you pasted\. Its steps are drawn on the map above/.test(await lp.textContent('#board-advise-here')));
        await lp.screenshot({ path: join(SHOTS, 'calc_143_plan_on_the_map.png') });
        await lp.tap('#board-plan-read'); await lp.waitForTimeout(700);
        check('Read the plan ↓ goes to the plan’s text', await inView('board-advise-here'));
        await lp.locator('#board-plan-actions li').nth(1).tap(); await lp.waitForTimeout(700);
        check('tap a step in the list: only that one stays in full on the map, the line about the plan (under the map on Play › Table) names it, the map is in view',
          (await lp.getAttribute('#board-plan-bar', 'data-focus')) === '2' && /step 2 of 3, Grey Hunters attacks Flash Gitz/.test((await lp.textContent('#board-plan-bar')).replace(/\s+/g, ' ')) && (await lp.locator('#plan-layer [data-dim]').count()) === 1 && (await lp.locator('#board-plan-actions li.on').count()) === 1 && (await inView('board-host')));
        await lp.tap('#board-plan-all');
        check('Show all steps: every step in full again', (await lp.locator('#plan-layer [data-dim]').count()) === 0 && (await lp.getAttribute('#board-plan-bar', 'data-focus')) === '');
        await lp.tap('#board-plan-map');
        check('🗺 On the map off: the drawing goes, the plan and its list stay', (await lp.locator('#plan-layer').count()) === 0 && (await lp.locator('#board-plan-actions li').count()) === 3);
        await lp.tap('#board-plan-map');
        await lp.reload(); await lp.waitForSelector('#board-advise-text');
        check('the pasted plan is still there after a reload', /^Plan\nHold the centre/.test(await lp.textContent('#board-advise-text')) && (await lp.getAttribute('#board-advise-text', 'data-stale')) === '0');
        await weighed();
        await lp.tap('#board-advise-clear');
        check('Clear takes the plan away (from the live table too)', (await lp.locator('#board-advise-text').count()) === 0 && (await lp.evaluate(() => window.__calc.board().next.advise.kept)) === null && (await lp.locator('#board-advise-copy').count()) === 1);
        // (1.150.0) back in the app with the answer on the clipboard: the plan is shown without another tap
        await lp.tap('#board-advise-copy'); await lp.waitForSelector('#board-advise-pastebox');
        await lp.evaluate((t) => navigator.clipboard.writeText(t), PASTED);
        await lp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        const backOk = await lp.waitForFunction(() => window.__calc.board().next.advise.state === 'done' && window.__calc.board().next.advise.pasted, null, { timeout: 8000 }).then(() => true, () => false);
        check('copy the prompt, come back with Claude\'s answer on the clipboard: the plan is shown and drawn without a tap', backOk && (await lp.locator('#board-plan-bar').count()) === 1 && (await lp.locator('#board-advise-pastebox').count()) === 0);
        // the clipboard still holding the prompt (nothing copied in Claude yet) is not taken for an answer
        await lp.tap('#board-advise-clear'); await lp.tap('#board-advise-copy'); await lp.waitForSelector('#board-advise-pastebox');
        await lp.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await lp.waitForTimeout(500);
        check('the prompt itself on the clipboard is not taken for an answer', (await lp.locator('#board-advise-pastebox').count()) === 1 && (await lp.evaluate(() => window.__calc.board().next.advise.state)) !== 'done');
        await lp.tap('[data-action="board-advise-paste-cancel"]');
        check('a share target is declared for the installed app, and ⇪ Send to Claude is offered where the device can share', (await lp.evaluate(async () => (await (await fetch('/calc/manifest.webmanifest')).json()).share_target?.params?.text)) === 'share_text'
          && (await lp.locator('#board-advise-share').count()) === (await lp.evaluate(() => (navigator.share ? 1 : 0))));
        // text shared to the app (Android share target): it opens on the Board with the plan drawn
        await lp.goto(`${BASE}/calc/?share_text=${encodeURIComponent(PASTED)}`);
        await lp.waitForSelector('#board-live-bar', { timeout: 30000 });
        const sharedOk = await lp.waitForFunction(() => window.__calc.board().next?.advise?.state === 'done' && window.__calc.board().next.advise.pasted, null, { timeout: 20000 }).then(() => true, () => false);
        check('a plan shared to the app opens on the live table, drawn on the map; the address is cleaned', sharedOk && (await lp.locator('#board-plan-bar').count()) === 1 && !/share_text/.test(lp.url()), lp.url().slice(0, 80));
        await lp.tap('#board-advise-clear');
        await weighed();
        lp.off('request', onReq);
      }
      // (1.140.0) Ask Claude for a plan: told what is sent and asked once, then the plan under the cards; marked when the table changes
      {
        const adv = () => lp.evaluate(() => { const a = window.__calc.board().next.advise; return { info: a.info, state: a.state, text: a.text, agreed: a.agreed, size: a.size }; });
        const a0 = await adv();
        check('Ask for a plan: on because the server says so; the request is built from the cards (armies apart from the game)', a0.info?.enabled === true && a0.state == null && a0.size.static > 2000 && a0.size.dynamic > 1000 && a0.size.static < 80000 && a0.size.dynamic < 40000 && (await lp.locator('#board-advise').count()) === 1, JSON.stringify(a0));
        const sent = [];
        lp.on('request', (r) => { if (r.url().endsWith('/api/calc-advise') && r.method() === 'POST') sent.push(r.postDataJSON()); });
        await lp.tap('#board-advise');
        check('the first tap sends nothing: it says what would be sent and asks', sent.length === 0 && (await lp.locator('#board-advise-consent').count()) === 1 && /Both army lists and the units on this table are sent to Anthropic/.test(await lp.textContent('#board-advise-consent')));
        await lp.locator('button[data-action="board-advise-cancel"]').tap();
        check('Not now: nothing sent, the button is back', sent.length === 0 && (await lp.locator('#board-advise-consent').count()) === 0 && (await lp.locator('#board-advise').count()) === 1);
        await lp.tap('#board-advise'); await lp.tap('#board-advise-agree');
        await lp.waitForSelector('#board-advise-text');
        const a1 = await adv();
        check('Send and ask: one request with both armies and the game; the plan is shown with the round and turn it was written for',
          sent.length === 1 && sent[0].static?.me?.units?.length >= 2 && sent[0].static.them.faction === 'Orks' && sent[0].dynamic?.game?.round === 2 && Array.isArray(sent[0].dynamic.computed?.myUnitSuggestions)
          && a1.state === 'done' && /^Plan: /.test(a1.text) && /Written for round 2, A’s turn/.test(await lp.textContent('#board-advise-note')) && (await lp.getAttribute('#board-advise-text', 'data-stale')) === '0', JSON.stringify({ n: sent.length, a1 }).slice(0, 400));
        await intoView(lp.locator('#board-advise-text'));
        await lp.screenshot({ path: join(SHOTS, 'calc_141_plan_from_claude.png') });
        await moveTo(gh, 22, 21);
        await weighed();
        await lp.waitForSelector('#board-advise-text[data-stale="1"]');
        check('a unit moves: the plan stays but is marked as written for another table', /The table has changed since this plan was written/.test(await lp.textContent('#board-advise-note')));
        await lp.tap('#board-advise');
        await lp.waitForSelector('#board-advise-text[data-stale="0"]');
        check('Ask again: asked at once this time (already agreed), a second request', sent.length === 2 && (await lp.locator('#board-advise-consent').count()) === 0);
        await moveTo(gh, 22, 20);
        await weighed();
      }
      await intoView(lp.locator('#board-my'));
      await lp.screenshot({ path: join(SHOTS, 'calc_138_moves_by_forecast.png'), fullPage: true });
      if (ghMove) {
        await moveTo(gh, ghMove.x, ghMove.y);
        await weighed();
        const after = (await next()).moves;
        check('the move made on the table: not suggested again; the forecast as it stands has gained what the move promised (within 3 VP)',
          !after.kept.moves.some(x => x.unit === gh && x.obj === ghMove.obj) && Math.abs((after.base.vp - mvs.base.vp) - ghMove.dVp) < 3, JSON.stringify({ before: mvs.base, promised: ghMove.dVp, after: after.base }));
      }
    }
    await lp.locator('button[data-action="board-step"][data-i="1"]').tap();
    check('an earlier turn of the live table: "how the table stood then", with Go to now', /how the table stood then/.test(await lp.textContent('#board-live-note')) && (await lp.locator('#board-live-now').count()) === 1);
    await lp.tap('#board-live-now');
    check('Go to now: back on the step of the round in progress', (await lp.evaluate(() => window.__calc.board().cur)) === 2);
    // it is saved; the Plan tab goes back to the plan it came from (1.192.0: no way back on the live table but the tab)
    await lp.reload(); await lp.waitForSelector('#board-live-bar');
    check('the live table is kept over a reload', (await live()).snaps.length === 2 && (await live()).steps.length === 3);
    await lp.tap('#tab-board');
    check('the Plan tab: back to the plan (no live bar, no card); the plan itself is unchanged', (await lp.locator('#board-live-bar').count()) === 0 && (await lp.locator('#board-next').count()) === 0 && (await lp.locator('#board-my').count()) === 0 && (await lp.evaluate(() => window.__calc.board().plan.name)) === 'Main' && (await lp.evaluate(() => window.__calc.board().plan.steps.length)) === 1);
    // a new game on the tracker: the live table that was played on stays as an ordinary plan; 🔴 starts afresh
    await toScore(lp);
    await lp.tap('#play-reset');
    const after = await lp.evaluate(() => { const ps = window.__calc.state.board.plans; return Object.values(ps)[0].variants.map(v => [v.name, !!v.live, v.steps.length]); });
    // (1.193.0: Play is the live table, so a new one starts at once - from the plan the last game came from, not from the game itself)
    const fresh = await live();
    check('New game on the tracker: the live table of the game before stays as the plan "Last game" (3 steps); the new game\'s table starts afresh from Main',
      after.some(v => v[0] === 'Last game' && !v[1] && v[2] === 3) && after.some(v => v[0] === 'Main') && after.filter(v => v[1]).length <= 1 && (!fresh || (fresh.from === 'Main' && !fresh.stamp && fresh.snaps.length === 0)), JSON.stringify({ after, fresh }));
    await lctx.close();
    // phone: the same bar and card in the one-column Board
    const pctx6 = await browser.newContext({ ...devices['Pixel 7'] });
    const pp6 = await pctx6.newPage();
    pp6.on('pageerror', e => consoleErrors.push(`live phone: ${e}`));
    await pp6.goto(`${BASE}/calc/`); await pp6.waitForSelector('textarea[data-side="A"]');
    await pp6.fill('textarea[data-side="A"]', SW_LIST); await pp6.tap('button[data-action="parse"][data-side="A"]');
    await pp6.fill('textarea[data-side="B"]', ORK_LIST); await pp6.tap('button[data-action="parse"][data-side="B"]');
    await pp6.tap('button[data-action="view"][data-value="board"]');
    await pp6.locator('#board-tray button[data-action="board-place"]', { hasText: 'Grey Hunters' }).tap();
    await pp6.locator('#board-tray button[data-action="board-place"]', { hasText: 'Flash Gitz' }).tap();
    await pp6.locator('#board-tray button[data-action="board-place"]', { hasText: 'Thunderwolf Cavalry' }).first().tap();
    await pp6.tap('#board-live');
    await coachTab(pp6, 'odds');
    await pp6.waitForSelector('#board-next[data-state="ready"]', { timeout: 60000 });
    check('phone: 🔴 Live table shows the live bar under the map (the map keeps its place) and, below the unit panel, what changed this turn then the two cards (Your turn first)', (await pp6.locator('#board-live-bar').count()) === 1 && (await pp6.evaluate(() => document.getElementById('board-live-bar').getBoundingClientRect().top >= document.getElementById('board-host').getBoundingClientRect().bottom)) && (await pp6.$$eval('#board-next-host > .card', els => els.map(e => e.id))).join() === 'board-my,board-next' && (await pp6.$$eval('#board-update-host > .card', els => els.map(e => e.id))).join() === 'board-upd-list,board-log' && (await pp6.locator('#board-next-units').count()) === 1 && (await pp6.locator('#board-next-objs .next-obj').count()) >= 3);
    // (the cards under the map are drawn again as their forecasts and the Coach's plan come in: scroll once those are in)
    await pp6.waitForSelector('#board-next[data-state="ready"]', { timeout: 120000 });
    await pp6.evaluate(() => document.getElementById('board-next')?.scrollIntoView({ block: 'nearest' }));
    await pp6.screenshot({ path: join(SHOTS, 'calc_136_next_turn_phone.png') });
    // (1.150.0) Update the table: only what changed this turn; place by tapping, one unit after the other
    {
      await pp6.waitForSelector('#board-upd[data-open="1"]');
      const upd = () => pp6.evaluate(() => ({ todo: Number(document.getElementById('board-upd-count')?.dataset.todo), n: Number(document.getElementById('board-upd-count')?.dataset.n), placing: document.getElementById('board-upd-placing')?.dataset.tk ?? null,
        rows: [...document.querySelectorAll('#board-upd-rows [data-upd]')].map(e => [e.dataset.upd, e.dataset.state]), above: document.getElementById('board-upd').getBoundingClientRect().top >= document.getElementById('board-host').getBoundingClientRect().bottom - 1,
        below: document.getElementById('board-upd-list').getBoundingClientRect().top >= document.getElementById('board-host').getBoundingClientRect().bottom - 1 }));
      const u0 = await upd();
      check('live table, positions not confirmed: "Update the table" lists the units of the player whose turn it is, none looked at yet; the card and its list under the map (the map keeps its place)',
        u0.n === 2 && u0.todo === 2 && u0.rows.every(r => r[0].startsWith('A:') && r[1] === 'todo') && u0.above && u0.below && /0 of 2 units looked at/.test(await pp6.textContent('#board-upd-count')), JSON.stringify(u0));
      await pp6.tap('#board-upd-guide');
      const u1 = await upd();
      check('📍 Place by tapping names the first unit to place', u1.placing === u0.rows[0][0] && /Tap the map where/.test(await pp6.textContent('#board-upd-placing')), JSON.stringify(u1));
      await intoView(pp6.locator('#board-host'));
      const at = await pp6.evaluate(() => { const svg = document.getElementById('board-svg'); const q = svg.createSVGPoint(); q.x = 30; q.y = 40; const r = q.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: r.x, y: r.y }; });
      await pp6.touchscreen.tap(at.x, at.y);
      await pp6.waitForFunction((tk) => document.getElementById('board-upd-placing')?.dataset.tk !== tk, u1.placing);
      const u2 = await upd(), pos = await pp6.evaluate((tk) => { const t = window.__calc.board().tokens.find(x => x.tk === tk); return [t.x, t.y]; }, u1.placing);
      check('a tap on the map puts that unit there and goes on to the next one', Math.abs(pos[0] - 30) < 0.6 && Math.abs(pos[1] - 40) < 0.6 && u2.todo === 1 && u2.placing === u0.rows[1][0] && u2.rows[0][1] === 'moved', JSON.stringify({ u2, pos }));
      await intoView(pp6.locator('#board-upd'));
      await pp6.screenshot({ path: join(SHOTS, 'calc_150_update_table_phone.png') });
      await pp6.tap('#board-upd-placing [data-action="board-upd-same"]');
      const u3 = await upd();
      check('✓ It has not moved: looked at, nothing left to place, and the card says to confirm', u3.todo === 0 && u3.placing === null && u3.rows[1][1] === 'same' && /confirm the positions/.test(await pp6.textContent('#board-upd')), JSON.stringify(u3));
      await intoView(pp6.locator('#board-upd-loss')); await pp6.tap('#board-upd-loss');
      const left0 = await pp6.$$eval('#board-upd-losses [data-left]', els => els.map(e => Number(e.dataset.left)));
      await pp6.locator('#board-upd-losses [data-action="loss-unit"][data-delta="-1"]').first().tap();
      await pp6.waitForFunction((n) => Number(document.querySelector('#board-upd-losses [data-left]')?.dataset.left) === n - 1, left0[0]);
      const tot = await pp6.evaluate(() => window.__calc.board().units.map(u => u.left ?? null));
      check('☠ Models lost this turn: − takes a model off a unit on either side (the same count as the tracker)', left0.length === 3 && (await pp6.$$eval('#board-upd-losses [data-left]', els => Number(els[0].dataset.left))) === left0[0] - 1, JSON.stringify({ left0, tot }));
      await pp6.locator('#board-upd-losses [data-action="loss-unit"][data-delta="1"]').first().tap();
      await intoView(pp6.locator('#board-live-confirm')); await pp6.tap('#board-live-confirm');
      check('once the positions are confirmed the update card folds away', (await pp6.getAttribute('#board-upd', 'data-open')) === '0' && (await pp6.locator('#board-upd-list').count()) === 0);
    }
    await pctx6.close();
  }

  // --- the prediction record (1.151.0): a game played through on the live table is kept turn by turn, closed
  // with the final score, read against what happened, and sent only when the player has turned sending on
  if (sec(40)) {
    const gctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const gp = await gctx.newPage();
    gp.on('pageerror', e => consoleErrors.push(`record: ${e}`));
    gp.on('dialog', d => d.accept());
    const logs = [];
    gp.on('console', m => { if (/prediction record/.test(m.text())) logs.push(m.text()); });
    await gp.goto(`${BASE}/calc/`); await gp.waitForSelector('textarea[data-side="A"]');
    await gp.fill('textarea[data-side="A"]', SW_LIST); await gp.tap('button[data-action="parse"][data-side="A"]');
    await gp.fill('textarea[data-side="B"]', ORK_LIST); await gp.tap('button[data-action="parse"][data-side="B"]');
    await gp.tap('button[data-action="view"][data-value="board"]');
    for (const X of ['A', 'B']) for (let i = 0; i < 3; i++) await gp.locator(`#board-army-${X} button[data-action="board-place"]`).first().tap();
    await gp.tap('#board-live'); await gp.waitForSelector('#board-live-bar');
    await gp.waitForFunction(() => window.__calc.board().next?.moves?.state === 'done' && window.__calc.board().next?.strats?.state !== 'pending', null, { timeout: 120000 });
    // (the later odds redraw the turn cards once: wait for them, so that the card is not swapped while it is scrolled to)
    await gp.waitForFunction(() => window.__calc.mission().pairsMore, null, { timeout: 120000 });
    // (and the redraws after it: wait until the card has stayed the same element for 2 s)
    await gp.evaluate(() => new Promise((res) => { let el = document.getElementById('board-log'), t = setTimeout(done, 2000); function done() { o.disconnect(); res(); }
      const o = new MutationObserver(() => { const now = document.getElementById('board-log'); if (now !== el) { el = now; clearTimeout(t); t = setTimeout(done, 2000); } }); o.observe(document.body, { childList: true, subtree: true }); }));
    await intoView(gp.locator('#board-log'));
    check('live table: a Prediction record card, folded, nothing kept yet', (await gp.getAttribute('#board-log', 'data-open')) === '0' && (await gp.getAttribute('#board-log-count', 'data-turns')) === '0' && (await gp.getAttribute('#board-log-count', 'data-games')) === '0');
    await gp.tap('[data-action="board-log-toggle"]');
    check('it says what is kept, and that the record stays on this device unless sending is turned on', /At each Turn done/.test(await gp.textContent('#board-log')) && /Off: the record stays on this device/.test(await gp.textContent('#board-log-privacy')) && (await gp.getAttribute('#board-log-optin', 'aria-pressed')) === 'false');
    const games0 = (await (await gp.request.get(`${BASE}/api/calc-log`)).json()).games;
    await gp.tap('#board-log-optin');
    check('sending on: the card says what a sent game holds and what it does not', (await gp.getAttribute('#board-log-optin', 'aria-pressed')) === 'true' && /On: when a battle ends/.test(await gp.textContent('#board-log-privacy')) && /does not hold your list/.test(await gp.textContent('#board-log-privacy')));
    // the game on the tracker, turn after turn to the end of the battle
    await gp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(gp); await gp.waitForSelector('#play-turn-done');
    await gp.tap('#play-turn-done');
    const one = await gp.evaluate(() => JSON.parse(localStorage.getItem('w40k_calc_gamelog_v1') ?? '{}'));
    check('Turn done keeps that turn: the score, where the units stood, the forecast said at its start, and what the cards expect of the next turn',
      one.current?.turns.length === 1 && one.current.turns[0].round === 1 && one.current.turns[0].units.length === 6 && one.current.turns[0].units.every(u => Number.isFinite(u.x) && u.left > 0) && one.current.turns[0].forecast?.win >= 0 && one.current.turns[0].ahead?.side !== one.current.turns[0].turn, JSON.stringify(one.current?.turns?.[0] ?? one ?? null).slice(0, 500) + ' | ' + logs.join(' | ').slice(0, 300));
    let taps = 1;
    for (; taps < 12 && !(await gp.evaluate(() => window.__calc.mission().game.over)); taps++) { await gp.tap('#play-turn-done'); await gp.waitForTimeout(150); }
    const store = await gp.evaluate(() => JSON.parse(localStorage.getItem('w40k_calc_gamelog_v1')));
    check('End the battle closes the record: 10 turns, the final score, kept with the finished games', taps === 10 && store.current === null && store.done.length === 1 && store.done[0].turns.length === 10 && Number.isFinite(store.done[0].final.A) && store.done[0].turns.map(t => t.round).join('') === '1122334455', JSON.stringify({ taps, n: store.done?.[0]?.turns.length, final: store.done?.[0]?.final }));
    await gp.waitForFunction(() => true); await gp.waitForTimeout(600);
    const games1 = (await (await gp.request.get(`${BASE}/api/calc-log`)).json()).games;
    check('with sending on, the finished game reached the server (once)', games1 === games0 + 1 && logs.some(l => /prediction record sent: 201/.test(l)), `${games0} -> ${games1} | ${logs.slice(-2).join(' | ')}`);
    const bad = await gp.request.post(`${BASE}/api/calc-log`, { data: { format: 'combat-calc-gamelog', v: 1, turns: [], final: { A: 1, B: 2 } } });
    check('the server takes only a finished, well-formed record', bad.status() === 400 && (await (await gp.request.get(`${BASE}/api/calc-log`)).json()).games === games1);
    await toTable(gp);
    await coachTab(gp, 'odds');
    await gp.waitForSelector('#board-next[data-state="ready"]', { timeout: 60000 });
    await gp.waitForFunction(() => window.__calc.board().next?.moves?.state !== 'pending' && window.__calc.board().next?.strats?.state !== 'pending', null, { timeout: 120000 });
    if ((await gp.getAttribute('#board-log', 'data-open')) === '0') await gp.tap('[data-action="board-log-toggle"]');
    await gp.waitForSelector('#board-log[data-open="1"]');
    await gp.evaluate(() => document.getElementById('board-log').scrollIntoView({ block: 'center' }));
    const card = await gp.textContent('#board-log');
    check('the card reads the finished game back: the result, what the forecast said at each turn end, and the calls added up', (await gp.getAttribute('#board-log-count', 'data-games')) === '1' && /Your last game: (won|lost|drawn) \d+ – \d+/.test(card) && /the forecast said you win \d+%/.test(card) && /Forecast: you win · \d+ calls?/.test(card), card.slice(0, 400));
    await gp.screenshot({ path: join(SHOTS, 'calc_151_prediction_record.png') });
    const dl = gp.waitForEvent('download');
    await gp.tap('#board-log-export');
    const file = await (await dl).path(), saved = JSON.parse(readFileSync(file, 'utf8'));
    check('⇩ Save the record as a file: the finished games as JSON', saved.format === 'combat-calc-gamelog-file' && saved.done.length === 1 && saved.done[0].turns.length === 10);
    await gp.tap('#board-log-clear');
    check('Delete the record empties it (the sending switch stays as it was)', (await gp.getAttribute('#board-log-count', 'data-games')) === '0' && (await gp.evaluate(() => JSON.parse(localStorage.getItem('w40k_calc_gamelog_v1')).optIn)) === true);
    await gctx.close();
  }

  // --- the steps of a game in the top bar (1.167.0); Intel / Attack as tools over a step; Play's Score | Table (1.168.0)
  if (sec(25)) {
    const fctx = await browser.newContext({ ...devices['Pixel 7'] });
    const fp = await fctx.newPage();
    fp.on('pageerror', e => consoleErrors.push(`flow: ${e}`));
    fp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`flow: ${m.text()}`); });
    await fp.goto(`${BASE}/calc/`); await fp.waitForSelector('textarea[data-side="A"]');
    await fp.fill('textarea[data-side="A"]', SW_LIST); await fp.tap('button[data-action="parse"][data-side="A"]');
    await fp.fill('textarea[data-side="B"]', ORK_LIST); await fp.tap('button[data-action="parse"][data-side="B"]');
    const flow = () => fp.evaluate(() => ({ view: window.__calc.state.view, step: document.querySelector('#steps .tab.on')?.id ?? null, live: !!window.__calc.board().plan?.live, pane: document.querySelector('#play-panes .on')?.id ?? (document.getElementById('game-bar') ? 'game-bar' : null) }));
    check('the top bar: Game, Armies, Set-up, Plan, Forecast, Play, then the Rules, Score, Intel and Attack tools', (await fp.locator('#steps .tab').allInnerTexts()).join('|') === 'Game|Armies|Set-up|Plan|Forecast|Play' && (await fp.locator('#tools .tool-btn').count()) === 4 && (await fp.locator('#tools .tool-btn').first().getAttribute('id')) === 'tool-rules');
    await fp.tap('#armies-next');
    await fp.waitForSelector('#setup-plan');
    check('Armies → Next: Set-up opens the set-up checklist', (await flow()).step === 'tab-setup');
    // a tool over a step: Attack opens over Set-up, ✕ goes back to it
    await fp.tap('#tool-attack');
    await fp.waitForSelector('#tool-bar');
    const overSetup = await fp.textContent('#tool-bar');
    check('🎯 Attack opens over the step, which stays lit; the bar says so', (await flow()).view === 'attack' && (await flow()).step === 'tab-setup' && /Attack · over Set-up/.test(overSetup.replace(/\s+/g, ' ')) && (await fp.locator('select[data-input="target"]').count()) === 1, overSetup);
    await fp.screenshot({ path: join(SHOTS, 'calc_160_attack_tool.png') });
    await fp.tap('#tool-close');
    check('✕ Back to Set-up: back on the checklist', (await flow()).view === 'mission' && (await fp.locator('#setup-plan').count()) === 1);
    await fp.tap('button[data-action="view"][data-value="forecast"]');
    await fp.tap('#tool-intel'); await fp.waitForSelector('#tool-bar');
    await fp.tap('#tool-close');
    check('🔍 Intel over Forecast: ✕ goes back to the Forecast', (await flow()).step === 'tab-forecast' && (await fp.locator('#mission-forecast').count()) === 1);
    // Plan (the tab was Deploy before 1.192.0): the plans; ▶ Start the game from this plan opens Play › Table
    await fp.tap('button[data-action="view"][data-value="board"]');
    await fp.waitForSelector('#board-svg');
    for (const X of ['A', 'B']) for (let i = 0; i < 3; i++) await fp.locator(`button[data-action="board-place"][data-side="${X}"]`).first().tap();
    check('Plan shows a plan, with ▶ Start the game from this plan', !(await flow()).live && /Start the game/.test(await fp.textContent('#board-live')) && (await fp.getAttribute('#board-live', 'aria-label')) === 'Start the game from this plan');
    await fp.screenshot({ path: join(SHOTS, 'calc_160b_plan_start_game.png') });
    // (1.200.0) Play never starts a game by itself: before ▶ Start the game it is the tracker, which says how to start one
    const nLive = () => fp.evaluate(async () => (await window.__calc.mod('boardview')).boardPlans().filter(x => x.name === 'Live table').length);
    await fp.tap('button[data-action="view"][data-value="play"]');
    await fp.waitForSelector('#play-no-table');
    check('(1.200.0) Play before ▶ Start the game: no live table is made from the plan on screen; Play says to pick a plan and Start', (await nLive()) === 0 && (await flow()).view === 'mission' && /pick a plan on Plan and tap ▶ Start the game/.test(await fp.textContent('#play-no-table')));
    await fp.screenshot({ path: join(SHOTS, 'calc_160c_play_no_table.png') });
    await fp.tap('#play-to-plan');
    check('… Go to Plan: the plans, with ▶ Start the game', (await flow()).view === 'board' && (await fp.locator('#board-live').count()) === 1);
    await fp.tap('#board-live');
    await fp.waitForSelector('#board-live-bar');
    // not begun yet (no turn done, nothing confirmed or scored): Plan still offers ▶ Start the game, which makes the table again
    await fp.tap('button[data-action="view"][data-value="board"]');
    check('(1.200.0) Plan while the game has not begun: ▶ Start the game is still there (no "Game on")', (await fp.locator('#board-live').count()) === 1 && (await fp.locator('#board-game-on').count()) === 0);
    await fp.tap('#board-live');
    await fp.waitForSelector('#board-live-bar');
    check('… and starts it again from the plan on screen: still one live table', (await nLive()) === 1 && (await flow()).live);
    let f = await flow();
    check('▶ Start the game: the live table on Play › Table, with the game bar along the bottom; no way back to the plans there but the Plan tab', f.view === 'table' && f.step === 'tab-play' && f.live && f.pane === 'game-bar' && (await fp.locator('#board-live').count()) === 0, JSON.stringify(f));
    // (1.173.0) the map keeps one size: on screen whole, above the game bar; opening the bar does not move it
    await fp.evaluate(() => window.scrollTo(0, 0));
    const mapBox = () => fp.evaluate(() => { const r = document.getElementById('board-svg').getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)].join(); });
    const m0 = await mapBox();
    check('Play › Table: the whole map is on screen, above the game bar; the live cards are under it', await fp.evaluate(() => { const r = document.getElementById('board-svg').getBoundingClientRect(), bar = document.getElementById('game-bar').getBoundingClientRect(); return r.bottom <= bar.top + 1 && r.top >= document.querySelector('.top').getBoundingClientRect().bottom && document.getElementById('board-live-bar').getBoundingClientRect().top >= r.bottom; }));
    await fp.screenshot({ path: join(SHOTS, 'calc_161_play_table.png') });
    await fp.tap('#game-bar-toggle'); await fp.waitForSelector('#game-bar-more');
    check('▴ opens the scoring over the map (the map does not move)', (await mapBox()) === m0 && (await fp.locator('#game-bar-more button[data-action="mission-score-step"]').count()) === 6);
    const vp0 = await fp.evaluate(() => window.__calc.mission().game.A.primary);
    await fp.tap('#game-bar-more button[data-action="mission-score-step"][data-k="primary"][data-delta="5"]');
    check('+5 primary in the bar scores for the player whose turn it is', (await fp.evaluate(() => window.__calc.mission().game.A.primary)) === vp0 + 5 && /A\s*· me\s*15/.test(await fp.textContent('#game-bar-toggle')), await fp.textContent('#game-bar-toggle'));
    await fp.screenshot({ path: join(SHOTS, 'calc_162_game_bar_open.png') });
    await fp.tap('#game-bar-toggle');
    // (1.193.0) Play is one screen: 📋 Tracker opens the full tracker in a sheet over the lower part of the map
    check('Play has no Score | Table switch any more', (await fp.locator('#play-panes').count()) === 0 && (await fp.locator('#play-pane-score').count()) === 0);
    await fp.tap('#game-bar-tracker');
    await fp.waitForSelector('#tracker-sheet #play-turn-done');
    f = await flow();
    const sheetBox = await fp.evaluate(() => { const s = document.getElementById('tracker-sheet').getBoundingClientRect(), bar = document.getElementById('game-bar').getBoundingClientRect(), map = document.getElementById('board-svg').getBoundingClientRect(); return { sTop: Math.round(s.top), sBottom: Math.round(s.bottom), barTop: Math.round(bar.top), mapTop: Math.round(map.top), vh: innerHeight }; });
    check('📋 Tracker: the tracker in a sheet over the map, above the game bar; still on Play, the live table under it', f.view === 'table' && f.step === 'tab-play' && f.live && sheetBox.sBottom <= sheetBox.barTop && sheetBox.sTop > sheetBox.mapTop && (await fp.locator('#tracker-sheet .a-me').count()) === 1 && (await fp.getAttribute('#game-bar-tracker', 'aria-expanded')) === 'true', JSON.stringify({ f, sheetBox }));
    await fp.screenshot({ path: join(SHOTS, 'calc_162b_play_tracker_sheet.png') });
    await fp.tap('#tracker-sheet #play-turn-done');
    check('Turn done in the sheet: B\'s turn; the sheet stays open', (await fp.evaluate(() => window.__calc.mission().game.next)) === 'B' && (await fp.locator('#tracker-sheet').count()) === 1);
    const undoN = await fp.locator('#tracker-sheet button[data-action="mission-undo"]').count();
    await fp.tap('#tracker-sheet #play-undo');
    check('↶ Undo in the sheet: A\'s turn again (the turn before any was done)', ((await fp.evaluate(() => window.__calc.mission().game.next)) ?? 'A') === 'A' && /A\b/.test(await fp.textContent('#game-bar-toggle .gb-when')), JSON.stringify({ undoN, next: await fp.evaluate(() => window.__calc.mission().game.next), undo: await fp.evaluate(() => window.__calc.mission().undo) }));
    await fp.tap('#tracker-close');
    check('✕ Map closes the sheet: the map and the game bar', (await fp.locator('#tracker-sheet').count()) === 0 && (await flow()).view === 'table');
    await fp.waitForSelector('#game-bar-turn-done');
    await fp.tap('#game-bar-turn-done');
    check('Turn done in the game bar: B\'s turn, on the tracker and the live table, and the table stays on screen', (await fp.getAttribute('#board-live-bar', 'data-turn')) === 'B' && (await fp.evaluate(() => window.__calc.mission().game.next)) === 'B' && (await flow()).view === 'table');
    // Plan again: the plans, and the live table is not among them; Play is the live table
    await fp.tap('button[data-action="view"][data-value="board"]');
    f = await flow();
    check('Plan: the plan again (no live bar), the live table is not a plan chip there', f.view === 'board' && !f.live && (await fp.locator('#board-live-bar').count()) === 0 && (await fp.locator('[data-action="board-plan-pick"]', { hasText: 'Live table' }).count()) === 0, JSON.stringify(f));
    check('Plan, with a game under way: no second way into it, it says the game is on Play', (await fp.locator('#board-live').count()) === 0 && /Game on: Play/.test(await fp.textContent('#board-game-on')));
    await fp.screenshot({ path: join(SHOTS, 'calc_163_plan_game_on.png') });
    await fp.tap('button[data-action="view"][data-value="play"]');
    await fp.waitForSelector('#board-live-bar');
    check('Play is the live table', (await flow()).view === 'table');
    await fp.reload(); await fp.waitForSelector('#board-live-bar');
    check('… and so does a reload', (await flow()).view === 'table');
    // (1.200.0) New game: the next game starts from a plan, so it opens Plan with ▶ Start the game
    await toScore(fp);
    await fp.tap('#tracker-sheet #play-reset');
    await fp.waitForSelector('#play-no-table');
    check('(1.200.0) New game on the tracker: no game on the table (the last one kept as a plan); Play says to start one from a plan', (await flow()).view === 'mission' && (await nLive()) === 0 && !(await fp.isDisabled('#play-undo')));
    await fp.tap('#play-to-plan');
    check('… Go to Plan: ▶ Start the game, no "Game on"', (await fp.locator('#board-live').count()) === 1 && (await fp.locator('#board-game-on').count()) === 0);
    await fp.tap('#board-live'); await fp.waitForSelector('#board-live-bar');
    // table mode (tracker only): no Table pane, and the steps that are closed say so
    await toScore(fp);
    await fp.tap('button[data-action="mission-table"]');
    check('table mode: the tracker alone; Set-up, Plan, Forecast and Attack are closed', (await flow()).view === 'mission' && (await fp.locator('#tracker-sheet').count()) === 0 && (await fp.locator('#play-panes').count()) === 0 && (await fp.locator('#steps .tab.locked').count()) === 3 && (await fp.getAttribute('#tool-attack', 'data-locked')) === '1');
    await fp.tap('button[data-action="view"][data-value="forecast"]');
    check('a tap on Forecast in table mode says it is closed', /The forecast is closed in table mode/.test(await fp.textContent('#table-locked')));
    await fp.tap('#table-leave');
    await fctx.close();
  }

  // --- Intel › Their army (1.220.0): the opponent's crib sheet - biggest threats, best units, gotchas
  if (sec(10)) {
    const octx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
    const op = await octx.newPage();
    op.on('pageerror', e => consoleErrors.push(`their-army: ${e}`));
    op.on('console', m => { if (m.type() === 'error') consoleErrors.push(`their-army: ${m.text()}`); });
    await op.goto(`${BASE}/calc/`); await op.waitForSelector('textarea[data-side="A"]');
    await op.fill('textarea[data-side="A"]', SW_LIST); await op.tap('button[data-action="parse"][data-side="A"]');
    await op.fill('textarea[data-side="B"]', ORK_LIST); await op.tap('button[data-action="parse"][data-side="B"]');
    await op.tap('#tool-intel'); await op.waitForSelector('#intel-mode');
    check('(1.220.0) Intel has a Their army tab beside Datasheets and By phase', (await op.locator('#intel-mode button').allInnerTexts()).map(t => t.trim()).join('|') === 'Datasheets|By phase|Their army');
    await op.tap('#intel-mode button[data-value="opp"]');
    await op.waitForSelector('#opp-threats', { timeout: 120000 });
    const o = await op.evaluate(() => ({
      title: document.querySelector('#opp-sheet .title').textContent,
      threats: [...document.querySelectorAll('#opp-threats .opp-row')].map(e => e.textContent.replace(/\s+/g, ' ').trim()),
      best: [...document.querySelectorAll('#opp-best .opp-row')].map(e => ({ t: e.textContent.replace(/\s+/g, ' ').trim(), n: Number(e.dataset.answers) })),
      tricks: [...document.querySelectorAll('[data-gotcha^="trick-"]')].map(e => e.dataset.gotcha),
      core: document.querySelector('[data-gotcha="core"]')?.textContent ?? '',
      rules: [...document.querySelectorAll('[data-gotcha="rule"] summary b')].map(e => e.textContent),
    }));
    check('Their army: the opponent (Orks, against my Space Wolves), their biggest threats with what each does to which of my units and how far it reaches',
      /^Orks: what to watch for/.test(o.title) && o.threats.length >= 3 && o.threats.every(t => /Removes \d+% of your .+ (in a fight|shooting)/.test(t) && /M\d+"/.test(t)) && /^1\. Warboss \+ Boyz/.test(o.threats[0]), JSON.stringify(o.threats));
    check('… their best units: defences (T, saves, W), what each takes off me, and how many of my units take half of it off in one attack',
      o.best.length === 5 && o.best.every(b => /T\d+ · Sv\d\+/.test(b.t) && /of your 8 units take|None of your units/.test(b.t) && Number.isFinite(b.n)) && !o.best.some(b => /FNP 6\+ · Feel No Pain 6\+/.test(b.t)), JSON.stringify(o.best));
    check('… gotchas: the Torrent overwatch trick, the core stratagems in one line, and their rules that work in my turn (Mobile Fortress, Arrogant Invulnerability)',
      o.tricks.includes('trick-torrent') && /Core, every army: .*Fire overwatch 1CP/.test(o.core) && o.rules.includes('Mobile Fortress') && o.rules.includes('Arrogant Invulnerability'), JSON.stringify(o));
    await op.screenshot({ path: join(SHOTS, 'calc_201_their_army.png'), fullPage: true });
    await op.tap('#opp-to-phase'); await op.waitForSelector('#phase-sheet');
    check('"All their rules, phase by phase" opens By phase on the opponent\'s army', /^Orks, phase by phase/.test(await op.textContent('#phase-sheet .title')) && (await op.getAttribute('#intel-mode button[data-value="phase"]', 'aria-pressed')) !== 'false');
    await octx.close();
    // (1.218.0) a Best Coast Pairings list: faction, Force Disposition and detachments all on one header line
    const bctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
    const bp = await bctx.newPage();
    bp.on('pageerror', e => consoleErrors.push(`bcp-list: ${e}`));
    bp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`bcp-list: ${m.text()}`); });
    await bp.goto(`${BASE}/calc/`); await bp.waitForSelector('textarea[data-side="A"]');
    await bp.fill('textarea[data-side="A"]', SW_LIST); await bp.tap('button[data-action="parse"][data-side="A"]');
    await bp.fill('textarea[data-side="B"]', BCP_LIST); await bp.tap('button[data-action="parse"][data-side="B"]');
    await bp.tap('#tool-intel'); await bp.waitForSelector('#intel-mode');
    await bp.tap('#intel-mode button[data-value="opp"]');
    await bp.waitForSelector('#opp-threats', { timeout: 120000 });
    const bh = await bp.evaluate(() => ({
      title: document.querySelector('#opp-sheet .title').textContent,
      sub: document.querySelector('#opp-sheet .muted.small').textContent.replace(/\s+/g, ' '),
      strats: [...document.querySelectorAll('[data-gotcha="strat"] summary')].map(e => e.textContent.replace(/\s+/g, ' ').trim()),
      text: document.getElementById('opp-host').textContent,
    }));
    check('(1.218.0) a Best Coast Pairings list (one-line header) gives Their army its faction and both detachments, and the nicknamed characters are read',
      /^Iron Hands: what to watch for/.test(bh.title) && /^Medusa's Wrath, Phobos Shadow Force · 18 units · 2000 pts/.test(bh.sub) && !/No detachment found/.test(bh.text), JSON.stringify(bh).slice(0, 800));
    await bp.screenshot({ path: join(SHOTS, 'calc_218_bcp_their_army.png'), fullPage: true });
    await bctx.close();
  }

  // --- 🏆 Event lists (1.224.0): a tournament's lists built into the List library: search, then load one into B
  if (sec(6)) {
    const kctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
    const kp = await kctx.newPage();
    kp.on('pageerror', e => consoleErrors.push(`event-pack: ${e}`));
    kp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`event-pack: ${m.text()}`); });
    await kp.goto(`${BASE}/calc/`); await kp.waitForSelector('textarea[data-side="A"]');
    await kp.fill('textarea[data-side="A"]', SW_LIST); await kp.tap('button[data-action="parse"][data-side="A"]');
    await kp.tap('button[data-action="open-library"][data-side="B"]');
    await kp.tap('#pack-btn-everwinter-2026'); await kp.waitForSelector('#pack-rows .pick');
    const pk = JSON.parse(readFileSync(join(here, '..', 'public', 'events', 'everwinter-2026.json'), 'utf8'));
    const all = await kp.locator('#pack-rows .pick').count();
    check('(1.224.0) the List library has the Everwinter 2026 lists built in: every list, each with player, faction and detachments',
      all === pk.lists.length && /^\d+ lists$/.test((await kp.textContent('#pack-count')).trim()), `${all} rows, ${pk.lists.length} in the pack`);
    const pick = pk.lists.find(l => l.faction === 'Iron Hands') ?? pk.lists[0];
    await kp.fill('#pack-q', `${pick.player} ${pick.faction}`);
    const rows = await kp.evaluate(() => [...document.querySelectorAll('#pack-rows .pick')].map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    check('… searching by player and faction narrows it to that list, and the search box keeps focus while typing',
      rows.length >= 1 && rows.every(r => r.includes(pick.player)) && (await kp.evaluate(() => document.activeElement?.id)) === 'pack-q', JSON.stringify(rows));
    await kp.screenshot({ path: join(SHOTS, 'calc_224_event_lists.png') });
    await kp.locator('#pack-rows button[data-action="pack-load"][data-side="B"]').first().tap();
    await kp.waitForFunction(() => !document.getElementById('pack-rows'));
    const b = await kp.evaluate(() => window.__calc.state.armies.B && { faction: window.__calc.state.armies.B.faction, units: window.__calc.state.armies.B.units.length });
    check('… → B loads that player\'s list into army B and closes the library', b?.faction === pick.faction && b.units === pick.units, JSON.stringify(b));
    await kctx.close();
  }

  // --- ⇢ Move to plan (1.202.0): on the live table, my units go where the plan has them at the end of the round
  if (sec(12)) {
    const mctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, hasTouch: true });
    const mp = await mctx.newPage();
    mp.on('pageerror', e => consoleErrors.push(`to-plan: ${e}`));
    mp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`to-plan: ${m.text()}`); });
    await mp.goto(`${BASE}/calc/`); await mp.waitForSelector('textarea[data-side="A"]');
    await mp.fill('textarea[data-side="A"]', SW_LIST); await mp.tap('button[data-action="parse"][data-side="A"]');
    await mp.fill('textarea[data-side="B"]', ORK_LIST); await mp.tap('button[data-action="parse"][data-side="B"]');
    await mp.tap('button[data-action="view"][data-value="board"]'); await mp.waitForSelector('#board-svg');
    for (const X of ['A', 'B']) for (let i = 0; i < 3; i++) await mp.locator(`button[data-action="board-place"][data-side="${X}"]`).first().tap();
    const scr = (x, y) => mp.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform((document.getElementById('board-rot') ?? svg).getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const at = (tk) => mp.evaluate((k) => { const u = window.__calc.board().units.find(t => t.tk === k); return u ? { x: Math.round(u.x * 100) / 100, y: Math.round(u.y * 100) / 100, m: [u.x + u.models[0].dx, u.y + u.models[0].dy] } : null; }, tk);
    const moveBy = async (tk, dx, dy) => {
      const a = (await at(tk)).m, p0 = await scr(a[0], a[1]), p1 = await scr(a[0] + dx, a[1] + dy);
      await mp.mouse.move(p0.x, p0.y); await mp.mouse.down();
      for (let i = 1; i <= 8; i++) await mp.mouse.move(p0.x + (p1.x - p0.x) * i / 8, p0.y + (p1.y - p0.y) * i / 8);
      await mp.mouse.up();
    };
    const mine = await mp.evaluate(() => window.__calc.board().units.map(u => u.tk).filter(t => t.startsWith('A:')));
    const theirs = await mp.evaluate(() => window.__calc.board().units.map(u => u.tk).filter(t => t.startsWith('B:')));
    // the plan: Turn 1 has two of my units moved on from where they deployed
    await mp.tap('button[data-action="board-step-add"]');
    await moveBy(mine[0], 0, 5); await moveBy(mine[1], 3, 4);
    const planned = [await at(mine[0]), await at(mine[1])], them0 = await at(theirs[0]);
    await mp.tap('#board-live'); await mp.waitForSelector('#board-live-bar');
    const start = [await at(mine[0]), await at(mine[1])];
    check('(1.202.0) the live table starts from the deployment; ⇢ Move to plan counts my units that are not where the plan has them at the end of Turn 1',
      start[0].y < planned[0].y - 4 && (await mp.getAttribute('#board-to-plan', 'data-n')) === '2' && /Move to plan \(2\)/.test(await mp.textContent('#board-to-plan')), JSON.stringify({ start, planned }));
    await mp.tap('#board-to-plan');
    await mp.waitForSelector('#board-to-plan-note');
    const moved = [await at(mine[0]), await at(mine[1])];
    const same = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 0.05;
    check('⇢ Move to plan: my units go where the plan has them; the opponent\'s stay; the bar says what moved and that Undo puts them back; nothing left to move',
      same(moved[0], planned[0]) && same(moved[1], planned[1]) && same(await at(theirs[0]), them0) && /Moved 2 units to where “Main” has them at the end of Turn 1.*Undo puts them back/.test(await mp.textContent('#board-to-plan-note'))
      && (await mp.isDisabled('#board-to-plan')) && (await mp.getAttribute('#board-to-plan', 'data-n')) === '0', JSON.stringify({ moved, planned }));
    check('… the Update the table card counts them as moved this turn', ((await mp.textContent('#board-update-host')).match(/✓ moved \d/g) ?? []).length === 2, (await mp.textContent('#board-update-host')).replace(/\s+/g, ' ').slice(0, 300));
    await intoView(mp.locator('#board-live-bar'));
    await mp.screenshot({ path: join(SHOTS, 'calc_200_move_to_plan.png') });
    await mp.evaluate(() => window.scrollTo(0, 0));
    await mp.tap('#board-undo');
    const back = [await at(mine[0]), await at(mine[1])];
    check('↶ Undo puts them back where they were, and the note goes', same(back[0], start[0]) && same(back[1], start[1]) && (await mp.locator('#board-to-plan-note').count()) === 0 && (await mp.getAttribute('#board-to-plan', 'data-n')) === '2', JSON.stringify(back));
    await mctx.close();
  }

  // --- the Coach (1.174.0): my turn planned a phase at a time beside the map, from the table as it stands
  if (sec(150)) {
    const cctx = await browser.newContext({ ...devices['Galaxy Tab S4 landscape'] });
    const cp = await cctx.newPage();
    const coachLogs = [];
    cp.on('pageerror', e => consoleErrors.push(`coach: ${e}`));
    cp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`coach: ${m.text()}`); if (/\[board\] (coach|place)/.test(m.text())) coachLogs.push(m.text()); });
    cp.on('dialog', d => d.accept());
    const coach = () => cp.evaluate(() => { const c = window.__calc.board().coach; return { state: c.state, fresh: c.fresh, phase: c.phase, myTurn: c.myTurn, done: c.done, plan: c.plan }; });
    const tok = (tk) => cp.evaluate((k) => { const t = window.__calc.board().tokens.find(x => x.tk === k); return t ? { x: t.x, y: t.y } : null; }, tk);
    const planned = (extra = '') => cp.waitForSelector(`#board-coach[data-state="ready"]${extra}`, { timeout: 120000 });
    // a unit set down elsewhere, and "my turn starts from here" tapped: the plan is made again from the table as it stands
    const settle = async () => {
      // (the page again, as after any tap: the card is hidden and shown; the unit shows as moved, and the turn is started from here)
      await cp.tap('#board-coach button[data-action="board-coach-toggle"]'); await cp.tap('#board-coach button[data-action="board-coach-toggle"]');
      await cp.waitForSelector('#board-coach-restart', { timeout: 120000 });
      await cp.tap('#board-coach-restart');
      await cp.waitForFunction(() => { const c = window.__calc.board().coach; return c.complete && c.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready' && !document.querySelector('#board-coach-moved') && !Object.keys(c.done?.moved ?? {}).length; }, null, { timeout: 120000 });
    };
    const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;
    // (1.177.0) where the plan in hand ends its moves: the gap of every mover to their units (09.05, 09.06: more than engagement
    // range), and the units of mine a mover would end on (bases as circles, as the planner has them)
    const planEnds = () => cp.evaluate(async () => {
      const N = await window.__calc.mod('nextturn');
      const c = window.__calc.board().coach, inp = c.input(), plan = c.plan;
      const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
      const at = (m) => ({ ...inp.mine.find(x => x.key === m.unit), x: m.mx ?? m.x, y: m.my ?? m.y });
      const movers = plan.moves.filter(m => !m.fixed && ((m.kind === 'charge' ? m.moveDist ?? 0 : m.dist) > 0.05));
      const foe = movers.map(m => ({ unit: m.unit, kind: m.kind, gap: Math.min(...inp.theirs.map(t => N.unitGap(at(m), t))) }));
      const over = (a, b) => a.models.some(p => b.models.some(q => Math.hypot(a.x + p.dx - b.x - q.dx, a.y + p.dy - b.y - q.dy) < ext(p.fp) + ext(q.fp) - 1e-6));
      const pairs = (pl) => { const e = pl.moves.map(m => ({ ...inp.mine.find(x => x.key === m.unit), x: m.mx ?? m.x, y: m.my ?? m.y })), out = []; for (let i = 0; i < e.length; i++) for (let j = i + 1; j < e.length; j++) if (over(e[i], e[j])) out.push([e[i].key, e[j].key]); return out; };
      // (the same table planned without the rule that sets units apart: what it would have stacked)
      const CO = await window.__calc.mod('coach'), loose = CO.plainPlan(CO.coachPlan(inp, { apart: 0 }));
      const stacked = pairs(plan), crowd = plan.moves.filter(m => m.crowd).map(m => m.unit), apart = plan.moves.filter(m => m.apart).map(m => m.unit);
      return { movers: movers.length, engagement: N.ENGAGEMENT, minGap: Math.min(99, ...foe.map(f => f.gap)), near: foe.filter(f => f.gap <= N.ENGAGEMENT), stacked, stackedLoose: pairs(loose), apart, crowd,
        // a pair of units left on each other has a unit whose row says it has no room there (so a unit set apart
        // stands on no other, unless that other is one of those)
        told: stacked.every(p => p.some(k => crowd.includes(k))) };
    });
    // (the units of one army on the map now that stand on each other)
    const stackedNow = () => cp.evaluate(() => {
      const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
      const us = window.__calc.board().units.filter(u => u.tk.startsWith('A:')), out = [];
      const over = (a, b) => a.models.some(p => b.models.some(q => Math.hypot(a.x + p.dx - b.x - q.dx, a.y + p.dy - b.y - q.dy) < ext(p.fp) + ext(q.fp) - 1e-6));
      for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) if (over(us[i], us[j])) out.push([us[i].tk, us[j].tk]);
      return out;
    });
    // (1.176.0) the Shoot section as it stands: every target with the units that shoot it, in the order shown
    let shotByTwo = 0;
    const shootOrder = async (c, when) => {
      const so = await cp.evaluate(() => ({ note: document.getElementById('board-coach-shootorder')?.textContent ?? null,
        groups: [...document.querySelectorAll('#board-coach .coach-sec[data-sec="shooting"] .coach-group')].map(g => ({ tk: g.dataset.group, rows: [...g.querySelectorAll('.coach-row')].map(r => ({ unit: r.dataset.unit, ord: r.querySelector('.coach-ord')?.dataset.order ?? null, solo: /nothing else in its sights/.test(r.textContent) })) })) }));
      const byOf = (tk, unit) => c.plan.kills.find(k => k.key === tk)?.by.find(b => b.key === unit);
      const multi = so.groups.filter(g => g.rows.length > 1);
      shotByTwo += multi.length;
      check(`Shoot (${when}): the units that shoot one target stand in the order to shoot it, numbered from 1 - the unit with nothing else in its sights first`,
        so.groups.every(g => g.rows.every((r, i) => { const b = byOf(g.tk, r.unit); return !!b && r.ord === (g.rows.length > 1 ? String(i + 1) : null) && (i === 0 || byOf(g.tk, g.rows[i - 1].unit).order <= b.order) && (i === 0 || byOf(g.tk, g.rows[i - 1].unit).alt <= b.alt + 1e-9) && r.solo === (g.rows.length > 1 && !(b.alt > 0)); }))
        && (multi.length ? /in the order given: the unit with nothing else in its sights first/.test(so.note ?? '') : so.note === null),
        JSON.stringify({ note: (so.note ?? '').slice(0, 60), groups: so.groups.map(g => [g.tk, g.rows.map(r => { const b = byOf(g.tk, r.unit); return [r.unit, r.ord, r.solo, b?.order, b ? +b.alt.toFixed(2) : null]; })]) }).slice(0, 700));
      return multi;
    };
    await cp.goto(`${BASE}/calc/`); await cp.waitForSelector('textarea[data-side="A"]');
    await cp.fill('textarea[data-side="A"]', SW_LIST); await cp.tap('button[data-action="parse"][data-side="A"]');
    await cp.fill('textarea[data-side="B"]', ORK_LIST); await cp.tap('button[data-action="parse"][data-side="B"]');
    await cp.tap('button[data-action="view"][data-value="board"]');
    await cp.waitForSelector('#board-tri');
    const nA = await cp.evaluate(() => window.__calc.state.armies.A.units.length), nB = await cp.evaluate(() => window.__calc.state.armies.B.units.length);
    // ⚡ Place the rest: a whole army set up in its deployment zone in one tap
    check('Deploy: "⚡ Place the rest (n)" is offered for both armies', new RegExp(`Place the rest \\(${nA}\\)`).test(await cp.textContent('#board-place-all-A')) && new RegExp(`\\(${nB}\\)`).test(await cp.textContent('#board-place-all-B')), `${await cp.textContent('#board-place-all-A')} / ${await cp.textContent('#board-place-all-B')}`);
    // (1.179.1) the units line of my army as the tablet shows it: one line, the button beside it or under it, inside the column
    const unitsLab = await cp.evaluate(() => {
      const e = document.getElementById('board-units-lab-A'), b = document.getElementById('board-place-all-A'), col = e?.closest('.tri-army');
      const r = e?.getBoundingClientRect(), q = b?.getBoundingClientRect();
      return { h: r?.height ?? 0, fs: e ? parseFloat(getComputedStyle(e).fontSize) : 0, bottom: r?.bottom ?? 0, right: r?.right ?? 0, colRight: col?.getBoundingClientRect().right ?? 0, btn: q ? { top: q.top, right: q.right } : null, text: e?.textContent ?? '' };
    });
    {
      // the set-up tip: under my army only, with the figures of the test games (1.179.0)
      const tip = await cp.evaluate(() => { const els = [...document.querySelectorAll('#board-deploy-tip')]; return { n: els.length, text: els[0]?.textContent ?? '', side: els[0]?.closest('.tri-army')?.dataset.side ?? null, shown: !!els[0] && els[0].getBoundingClientRect().height > 10 }; });
      check('Deploy: under my army (and only mine) a tip says how to set up, with the figures of the test games', tip.n === 1 && tip.side === 'A' && tip.shown && /Set up forward/.test(tip.text) && /Place the rest/.test(tip.text) && /won 46% of 600 games against itself set up forward \(4 VP a game fewer\), and 55% instead of 62%/.test(tip.text), JSON.stringify(tip).slice(0, 400));
      await cp.screenshot({ path: join(SHOTS, 'calc_179_deploy_tip.png') });
    }
    await cp.tap('#board-place-all-A');
    const zoneOk = () => cp.evaluate(() => { const b = window.__calc.board(); return b.units.every(u => u.models.every(m => { const x = u.x + m.dx, y = u.y + m.dy; return x > 0 && x < 44 && y > 0 && y < 60; })); });
    const sideN = (X) => cp.evaluate((s) => window.__calc.board().tokens.filter(t => t.tk.startsWith(`${s}:`)).length, X);
    check('⚡ Place the rest: every unit of mine is on the table and the button is gone', (await sideN('A')) === nA && (await cp.locator('#board-place-all-A').count()) === 0 && (await zoneOk()) && coachLogs.some(l => /place the rest: \d+ of \d+ units of A/.test(l)), `${await sideN('A')} of ${nA}`);
    {
      // no two units on top of each other: the closest pair of models of different units keeps a gap
      const clash = await cp.evaluate(() => {
        const us = window.__calc.board().units, ext = (fp) => fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, fp.ry ?? 0, fp.hh ?? 0), small = (fp) => fp.r ?? Math.min(fp.rx ?? fp.hw ?? 0, fp.ry ?? fp.hh ?? 0);
        let worst = null;
        for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) for (const a of us[i].models) for (const b of us[j].models) {
          const d = Math.hypot(us[i].x + a.dx - us[j].x - b.dx, us[i].y + a.dy - us[j].y - b.dy) - small(a.fp) - small(b.fp);
          if (!worst || d < worst.d) worst = { d, a: us[i].tk, b: us[j].tk };
        }
        return worst;
      });
      check('⚡ Place the rest: no unit is set up on top of another', clash && clash.d > -0.05, JSON.stringify(clash));
    }
    check('… and the tip goes when my army is on the table', (await cp.locator('#board-deploy-tip').count()) === 0);
    check('… and the units line was on one line on the tablet, ⚡ Place the rest under it', unitsLab.h > 0 && unitsLab.h <= unitsLab.fs * 1.9 && !!unitsLab.btn && unitsLab.btn.top >= unitsLab.bottom - 1 && unitsLab.btn.right <= unitsLab.colRight + 1, JSON.stringify(unitsLab));
    await cp.tap('#board-place-all-B');
    check('… and the same for the opponent: both armies are on the table', (await sideN('B')) === nB && (await cp.locator('#board-place-all-B').count()) === 0 && (await zoneOk()), `${await sideN('B')} of ${nB}`);
    check('a plan (not the live table) has no Coach card', (await cp.locator('#board-coach').count()) === 0);
    await cp.screenshot({ path: join(SHOTS, 'calc_174_place_the_rest.png') });

    // 🔴 Live table: the Coach plans my turn
    await cp.tap('#board-live'); await cp.waitForSelector('#board-live-bar');
    await planned();
    // (the plan is worked out twice: with the first odds, then with the in-cover / standing-still / half-range ones when
    //  they arrive. The checks below read the second, so that a plan read here is still the plan when a row is tapped)
    await cp.waitForFunction(() => { const c = window.__calc.board().coach; return c.complete && c.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready'; }, null, { timeout: 120000 });
    const c0 = await coach();
    const lay0 = await cp.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
      // (the map: its column, #board-host. The calc's own svg fills it and letterboxes the board; BoardUI's svg is the board's own shape, centred in it)
      return { coach: r('#board-coach'), col: r('#board-army-A'), map: r('#board-host'), inCol: !!document.querySelector('#board-army-A #board-coach'), first: document.querySelector('#board-army-A')?.firstElementChild?.id, vw: innerWidth, vh: innerHeight, sx: document.documentElement.scrollWidth };
    });
    check('tablet: the Coach sits on top of my army\'s column, beside the map (both on screen, nothing wider than the screen)',
      lay0.inCol && lay0.first === 'board-coach-host' && lay0.coach.r <= lay0.map.x + 1 && lay0.map.y < lay0.vh - 200 && lay0.map.w >= 380 && lay0.coach.w >= 280 && lay0.sx <= lay0.vw + 1, JSON.stringify(lay0));
    const steps0 = await cp.$$eval('#board-coach-steps .coach-step', els => els.map(e => `${e.dataset.value}${e.classList.contains('on') ? '*' : ''}`));
    check('my turn: the card is live, on the Movement phase, with the four phases as steps', c0.myTurn === true && c0.phase === 'movement' && (await cp.getAttribute('#board-coach', 'data-live')) === '1' && (await cp.getAttribute('#board-coach', 'data-phase')) === 'movement' && steps0.join() === 'movement*,shooting,charge,fight' && /your turn · round 1/.test(await cp.textContent('#board-coach-title')), `${steps0.join()} ${JSON.stringify({ t: c0.myTurn, p: c0.phase })}`);
    // (the tick box is 32 px with a ::after that widens what a finger hits: the target is the box and that margin)
    const rows0 = await cp.$$eval('#board-coach .coach-sec[data-sec="movement"] .coach-row', els => els.map(e => { const t = e.querySelector('.coach-tick'); return { unit: e.dataset.unit, kind: e.dataset.kind, tick: !!t, h: t ? t.getBoundingClientRect().height - 2 * parseFloat(getComputedStyle(t, '::after').top) : 0 }; }));
    check('Move: one row for each unit of mine on the table, each with a tick box big enough for a finger (44 px or more)', rows0.length === nA && c0.plan.moves.length === nA && new Set(rows0.map(r => r.unit)).size === nA && rows0.every(r => r.tick && r.h >= 44) && (await cp.getAttribute('#board-coach', 'data-units')) === String(nA), JSON.stringify(rows0.slice(0, 3)));
    const nObj = await cp.evaluate(() => window.__calc.mission().objectives.length);
    check('"As this leaves the table": every objective with who holds it, the primary it pays, and their best reply', c0.plan.objectives.length === nObj && (await cp.locator('#board-coach-objs .coach-obj').count()) === nObj && Number.isFinite(c0.plan.score.now) && Number.isFinite(c0.plan.score.next) && /Primary:/.test(await cp.textContent('#board-coach-score')) && /Their turn: what you stand to lose/.test(await cp.textContent('#board-coach-reply-lab')), JSON.stringify({ o: c0.plan.objectives.length, nObj, s: c0.plan.score }));
    {
      // what I stand to lose in their turn: the rows are the plan's (20% of a unit or more, the first four), each names who; the
      // figure is their best reply and a spread one mixed (1.179.0), so no unit in their reach is called safe outright
      const rows = await cp.evaluate(() => [...document.querySelectorAll('#board-coach .coach-sec[data-sec="end"] .coach-threat')].map(el => ({ tk: el.dataset.tk, loss: +el.dataset.loss, text: el.textContent.replace(/\s+/g, ' ').trim() })));
      const want = c0.plan.threats.filter(t => t.loss >= 0.2).slice(0, 4);
      check('their turn: the units that stand to lose a fifth or more are listed with the plan\'s own figures and who does it', rows.length === want.length && rows.every((r, i) => r.tk === want[i].unit && Math.abs(r.loss - want[i].loss) < 0.001 && /lost to \S/.test(r.text)) && c0.plan.threats.every(t => t.by.length >= 1 && t.loss > 0 && t.loss <= 1 && t.p >= 0 && t.p <= t.loss + 0.4),
        JSON.stringify({ rows: rows.map(r => [r.tk, r.loss, r.text.slice(0, 50)]), want: want.map(t => [t.unit, +t.loss.toFixed(3)]), all: c0.plan.threats.map(t => [t.unit, +t.loss.toFixed(2), t.by.length]) }).slice(0, 700));
      const how = await cp.evaluate(() => document.getElementById('board-coach-how-risk')?.textContent ?? '');
      check('"How the coach decides" says the loss is two answers mixed, and what the dice said of each', /two answers mixed half and half/.test(how) && /called units safe that then lost 16% of their wounds/.test(how) && /the plan says 21% lost where the dice take 25%/.test(how) && /against a player who charges everything \(about 33% said, 42% lost/.test(how) && /against a player who plays the objectives the figure is about right \(34% said, 37% lost in 80 games\)/.test(how), how.slice(0, 300));
    }
    const movers0 = c0.plan.moves.filter(m => !m.fixed && (m.kind === 'charge' ? m.moveDist : m.dist) > 0.05);
    const ends0 = await planEnds();
    check('round 1: no move of the plan ends within engagement range of a unit of theirs; units of mine sent to the same ground are set apart where there is room (fewer stand on each other than without the rule), and a row says so where there is none',
      ends0.movers === movers0.length && ends0.near.length === 0 && ends0.apart.length >= 1 && ends0.told && ends0.stacked.length < ends0.stackedLoose.length, JSON.stringify(ends0));
    const notes0 = c0.plan.moves.filter(m => m.note);
    const noteRows = await Promise.all(notes0.map(m => cp.textContent(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${m.unit}"]`)));
    check('… and a unit set down beside the others (or cut short by them) says so on its Move row', notes0.length >= 1 && notes0.length === new Set([...ends0.apart, ...ends0.crowd]).size && notes0.every((m, i) => noteRows[i].includes(m.note)), JSON.stringify(notes0.map((m, i) => [m.unit, m.note, noteRows[i].slice(0, 160)])));
    check('the plan moves units (round 1: towards the objectives) and says how far', movers0.length >= 2 && new RegExp(`${movers0.length} to move`).test(await cp.textContent('#board-coach .coach-sec[data-sec="movement"] h4')), `${movers0.length} movers`);
    check('the card says what the coach does not count and how it was tested', /Not counted:/.test(await cp.innerHTML('#board-coach-how')) && /simulated/.test(await cp.innerHTML('#board-coach-how')) && /95% of 80 games/.test(await cp.innerHTML('#board-coach-how')) && /62% of 600 \(66% of 400 with four other pairs of armies\)/.test(await cp.innerHTML('#board-coach-how')) && /Where the army starts counts too/.test(await cp.innerHTML('#board-coach-how')));
    await cp.screenshot({ path: join(SHOTS, 'calc_174_coach_plan.png') });
    {
      // (1.179.0) the fold opened: what the test games said, as a player reads it under the plan
      await cp.tap('#board-coach-how > summary');
      await cp.evaluate(() => document.getElementById('board-coach-how-risk').scrollIntoView({ block: 'center' }));
      check('"How the coach decides" opens under the plan: the mixed risk, the test games and the set-up are on screen', (await cp.locator('#board-coach-how[open]').count()) === 1 && (await cp.locator('#board-coach-how li').count()) >= 7 && (await cp.locator('#board-coach-how-risk').isVisible()),
        `${await cp.locator('#board-coach-how li').count()} lines`);
      await cp.screenshot({ path: join(SHOTS, 'calc_179_coach_how.png') });
      await cp.tap('#board-coach-how > summary');
      await cp.waitForFunction(() => !document.getElementById('board-coach-how')?.open);
      await cp.evaluate(() => { window.scrollTo(0, 0); document.getElementById('board-coach').scrollIntoView({ block: 'start' }); });
    }
    {
      // (1.175.0) an Advance that needs its roll to get onto an objective: the odds, and what a Command Re-roll makes of them.
      // (1.179.0: with their turn counted as two answers mixed, the round-1 plan of this table has no such Advance of its own,
      //  so the case is made when it is missing: a unit of mine is set down a move and a few inches short of an objective - the
      //  planner itself is asked which unit and where - "my turn starts from here" is tapped, the row is read, and the unit
      //  is put back where it stood, which gives the plan the checks below were written for)
      const advOf = (c) => c.plan.moves.filter(m => m.advRoll && m.advP > 0.02 && m.advP < 0.9);
      let cA = c0, made = null;
      if (!advOf(c0).length) {
        made = await cp.evaluate(async () => {
          const N = await window.__calc.mod('nextturn'), CO = await window.__calc.mod('coach');
          const b = window.__calc.board(), inp = b.coach.input();
          const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
          const onTable = (u) => u.models.every(m => { const r = ext(m.fp), X = u.x + m.dx, Y = u.y + m.dy; return X - r >= 0.5 && Y - r >= 0.5 && X + r <= 43.5 && Y + r <= 59.5; });
          const home = inp.objs.find(o => o.cls === 'home' && o.side === inp.me), a0 = Math.atan2((home?.y ?? 0) < 30 ? -1 : 1, 0);   // towards my table edge
          const objs = [...inp.objs].sort((p, q) => Math.hypot(p.x - 22, p.y - 30) - Math.hypot(q.x - 22, q.y - 30));
          let tried = 0;
          for (const u of [...inp.mine].sort((p, q) => p.models.length - q.models.length))
            for (const o of objs) for (const extra of [4.5, 5.5, 3.5, 6.5]) for (const da of [0, 0.5, -0.5, 1, -1]) {
              const d = (u.move ?? 6) + extra, at = { ...u, x: o.x + Math.cos(a0 + da) * d, y: o.y + Math.sin(a0 + da) * d };
              if (tried >= 48 || !onTable(at) || inp.theirs.some(q => N.unitGap(at, q) < 9)) continue;
              tried++;
              const row = CO.coachPlan({ ...inp, mine: inp.mine.map(x => x.key === u.key ? at : x) }, {}).moves.find(x => x.unit === u.key);
              if (!(row?.advRoll && row.advP > 0.02 && row.advP < 0.9)) continue;
              const p = b.plan; Object.assign(p.steps[p.cur].tokens[u.key], { x: at.x, y: at.y });
              const now = window.__calc.board().tokens.find(x => x.tk === u.key);
              return { unit: u.key, from: { x: u.x, y: u.y }, at: { x: at.x, y: at.y }, obj: o.id, roll: row.advRoll, p: row.advP, tried, set: !!now && Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6 };
            }
          return { set: false, tried };
        });
        if (made?.set) { await settle(); cA = await coach(); }
      }
      const adv = advOf(cA);
      const rr = await cp.$$eval('#board-coach .coach-sec[data-sec="movement"] .coach-row', els => els.map(e => ({ unit: e.dataset.unit, rr: e.querySelector('.coach-cp')?.dataset.reroll ?? null, sub: e.querySelector('.coach-sub')?.textContent.replace(/\s+/g, ' ').trim() ?? '' })));
      check('an Advance that needs its roll to reach an objective shows the roll, its odds and what a Command Re-roll (1 CP) makes of them (the one dice again)',
        adv.length >= 1 && (!made || adv.some(m => m.unit === made.unit)) && adv.every(m => { const r = rr.find(x => x.unit === m.unit); return r && r.rr != null && Math.abs(Number(r.rr) - (1 - (1 - m.advP) ** 2)) < 0.002 && new RegExp(`on a ${m.advRoll}\\+ \\(${Math.round(m.advP * 100)}%\\) · Command Re-roll \\(1 CP\\): ${Math.round((1 - (1 - m.advP) ** 2) * 100)}%`).test(r.sub); })
        && rr.filter(r => r.rr != null).length === adv.length, JSON.stringify({ made, adv: adv.map(m => [m.unit, m.advRoll, +m.advP.toFixed(3)]), rr: rr.filter(r => r.rr != null) }));
      if (made?.set) {
        await cp.evaluate((k) => { window.scrollTo(0, 0); document.querySelector(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${k}"]`)?.scrollIntoView({ block: 'center' }); }, made.unit);
        await cp.screenshot({ path: join(SHOTS, 'calc_179_coach_advance_roll.png') });
        await cp.evaluate(({ unit, from }) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[unit], { x: from.x, y: from.y }); }, made);
        await settle();
        const cB = await coach();
        check('… and with the unit put back where it stood and "my turn starts from here" tapped, the plan is the one it was', JSON.stringify(cB.plan.moves) === JSON.stringify(c0.plan.moves) && (await cp.locator('#board-coach-moved').count()) === 0,
          JSON.stringify({ was: c0.plan.moves.map(m => [m.unit, m.kind, +m.dist.toFixed(2)]), now: cB.plan.moves.map(m => [m.unit, m.kind, +m.dist.toFixed(2)]) }).slice(0, 700));
        await cp.evaluate(() => { window.scrollTo(0, 0); document.getElementById('board-coach').scrollIntoView({ block: 'start' }); });
      }
    }

    // a row tapped: the move drawn on the map, the reasons under the row; the page does not jump
    const m0 = movers0[0];
    const sel0 = await cp.evaluate(() => window.__calc.board().sel), y0 = await cp.evaluate(() => window.scrollY);
    await cp.locator(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${m0.unit}"] .coach-body`).tap();
    await cp.waitForSelector('#hint-layer[data-kind="coach"]');
    check('a row tapped: its move is drawn on the map (a ghost at the end), the reasons open under it, and neither the page nor the selection moves',
      (await cp.getAttribute('#hint-layer', 'data-tk')) === m0.unit && (await cp.locator(`#hint-layer [data-hint="ghost"][data-tk="${m0.unit}"]`).count()) === 1 && (await cp.locator(`#board-coach .coach-row.on[data-unit="${m0.unit}"] .coach-why li`).count()) >= 1
      && (await cp.evaluate(() => window.scrollY)) === y0 && (await cp.evaluate(() => window.__calc.board().sel)) === sel0 && (await cp.locator('#board-hint-bar').count()) === 1, `${await cp.getAttribute('#hint-layer', 'data-tk')} / ${m0.unit}`);
    // 📍 Move it there on the map
    await cp.locator(`#board-coach .coach-row.on[data-unit="${m0.unit}"] button[data-action="board-coach-apply"]`).tap();
    await cp.waitForFunction((k) => window.__calc.board().coach.fresh && window.__calc.board().coach.done?.moved?.[k] > 0.05 && document.querySelector('#board-coach')?.dataset.state === 'ready', m0.unit, { timeout: 120000 });
    const t1 = await tok(m0.unit), c1 = await coach(), m1 = c1.plan.moves.find(m => m.unit === m0.unit);
    check('📍 Move it there on the map: the unit stands where the plan put it, counts as moved, and the rest of the turn is planned again from there',
      near(t1.x, m0.mx ?? m0.x) && near(t1.y, m0.my ?? m0.y) && m1.fixed === true && near(c1.done.moved[m0.unit], m0.kind === 'charge' ? m0.moveDist : m0.dist, 0.3) && /✓ moved/.test(await cp.textContent(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${m0.unit}"]`)) && /1 unit is not where it stood/.test(await cp.textContent('#board-coach-moved')),
      JSON.stringify({ t1, to: [m0.mx ?? m0.x, m0.my ?? m0.y], fixed: m1.fixed, moved: c1.done.moved[m0.unit], dist: m0.dist }));
    // 🗺 Plan on map
    await cp.tap('#board-coach-all');
    await cp.waitForSelector('#hint-layer[data-kind="coach-all"]');
    const movers1 = c1.plan.moves.filter(m => !m.fixed && (m.kind === 'charge' ? m.moveDist : m.dist) > 0.05);
    check('🗺 Plan on map: every move still to make is drawn at once', (await cp.locator('#hint-layer [data-hint="ghost"]').count()) === movers1.length && (await cp.getAttribute('#board-coach-all', 'aria-pressed')) === 'true', `${await cp.locator('#hint-layer [data-hint="ghost"]').count()} ghosts, ${movers1.length} movers`);
    await cp.screenshot({ path: join(SHOTS, 'calc_174_coach_plan_on_map.png') });
    // a tick without moving: the unit stays where it is
    const stay = c1.plan.moves.find(m => !m.fixed && m.unit !== m0.unit);
    await cp.locator(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${stay.unit}"] .coach-tick`).tap();
    await cp.waitForFunction((k) => window.__calc.board().coach.fresh && window.__calc.board().coach.done?.moved?.[k] === 0 && document.querySelector('#board-coach')?.dataset.state === 'ready', stay.unit, { timeout: 120000 });
    const c2 = await coach();
    check('a tick on a unit that has not moved: it stays where it is for this turn (no move for it in the plan)', c2.plan.moves.find(m => m.unit === stay.unit).fixed === true && (await cp.getAttribute(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${stay.unit}"] .coach-tick`, 'aria-pressed')) === 'true' && near((await tok(stay.unit)).x, (await cp.evaluate((k) => window.__calc.board().coach.input().mine.find(u => u.key === k).x, stay.unit))));
    // 📍 Move all … as suggested
    const left = c2.plan.moves.filter(m => !m.fixed && (m.kind === 'charge' ? m.moveDist : m.dist) > 0.05);
    if (left.length > 1) {
      await cp.tap('#board-coach-apply-all');
      await cp.waitForFunction((n) => { const c = window.__calc.board().coach; return c.fresh && Object.values(c.done?.moved ?? {}).filter(v => v > 0.05).length >= n && document.querySelector('#board-coach')?.dataset.state === 'ready'; }, left.length + 1, { timeout: 120000 });
      const c3 = await coach();
      const at = await Promise.all(left.map(async m => ({ m, t: await tok(m.unit) })));
      check('📍 Move all on the map as suggested: every unit stands where the plan put it; nothing is left to move', at.every(({ m, t }) => near(t.x, m.mx ?? m.x) && near(t.y, m.my ?? m.y)) && c3.plan.moves.every(m => m.fixed || !((m.kind === 'charge' ? m.moveDist : m.dist) > 0.05)),
        JSON.stringify(c3.plan.moves.filter(m => !m.fixed).map(m => [m.unit, m.kind, m.dist])));
      const st3 = await stackedNow();
      await cp.screenshot({ path: join(SHOTS, 'calc_177_coach_units_apart.png') });
      check('… and with the moves made, the only units of mine on each other on the map are those the plan said it had no room for', st3.every(p => p.some(k => ends0.crowd.includes(k) || c1.plan.moves.find(m => m.unit === k)?.crowd)), JSON.stringify({ st3, crowd: ends0.crowd }));
    } else check('📍 Move all on the map as suggested (fewer than two moves were left)', (await cp.locator('#board-coach-apply-all').count()) === 0);
    // Move done → Shoot
    await cp.tap('#board-coach-next');
    await planned('[data-phase="shooting"]');
    const c4 = await coach();
    const steps4 = await cp.$$eval('#board-coach-steps .coach-step', els => els.map(e => `${e.dataset.value}${e.classList.contains('on') ? '*' : ''}${e.classList.contains('past') ? '✓' : ''}`));
    check('"Move done → Shoot": the tracker is on the Shooting phase, the card follows, no unit moves any more',
      (await cp.evaluate(() => window.__calc.mission().game.phase)) === 'shooting' && c4.phase === 'shooting' && steps4.join() === 'movement✓,shooting*,charge,fight' && c4.plan.moves.every(m => m.fixed) && (await cp.locator('#board-coach .coach-sec.past[data-sec="movement"]').count()) === 1 && (await cp.locator('#board-coach .coach-sec.now[data-sec="shooting"]').count()) === 1, steps4.join());
    const shooters4 = c4.plan.moves.filter(m => m.shoot);
    if (shooters4.length) {
      const s0 = shooters4[0];
      const grp = await cp.$$eval('#board-coach .coach-sec[data-sec="shooting"] .coach-group', els => els.map(e => ({ tk: e.dataset.group, rows: [...e.querySelectorAll('.coach-row')].map(r => r.dataset.unit), text: e.querySelector('.coach-target').textContent.replace(/\s+/g, ' ') })));
      check('Shoot: a target at a time with everything that shoots it, the odds it is destroyed and the wounds to expect', grp.length >= 1 && grp.some(g => g.tk === s0.shoot && g.rows.includes(s0.unit)) && grp.every(g => /shooting: \d+% destroyed, about [\d.]+ of its \d+ wounds/.test(g.text)), JSON.stringify(grp).slice(0, 400));
      await shootOrder(c4, 'round 1, the Shooting phase');
      // a target's casualties from the card
      const lossBtn = cp.locator(`#board-coach .coach-group[data-group="${s0.shoot}"] .coach-loss button[data-delta="-1"]`).first();
      const lost0 = await cp.evaluate(([k]) => { const [s, key] = [k.slice(0, 1), k.slice(2)]; return window.__calc.losses(s, key); }, [s0.shoot]);
      if (await lossBtn.count()) {
        await lossBtn.tap();
        await cp.waitForFunction(() => window.__calc.board().coach.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready', null, { timeout: 120000 });
        const lost1 = await cp.evaluate(([k]) => { const [s, key] = [k.slice(0, 1), k.slice(2)]; return window.__calc.losses(s, key); }, [s0.shoot]);
        check('a casualty recorded from the target\'s row is a loss in the tracker (and the plan is made again)', JSON.stringify(lost1) !== JSON.stringify(lost0), `${JSON.stringify(lost0)} -> ${JSON.stringify(lost1)}`);
      } else check('the target\'s row has a casualty stepper', false, 'no .coach-loss button');
      // tick the shooter: it has shot (the casualty can destroy the only target in range - then it is taken back first, on the
      // army's list as a player would, which gives the plan its shooter again: the tick is checked wherever the bases stand)
      let s1 = (await coach()).plan.moves.find(m => m.shoot);
      if (!s1) {
        await cp.locator(`button[data-action="loss-reset"][data-side="${s0.shoot.slice(0, 1)}"][data-unit="${s0.shoot.slice(2)}"]`).first().tap({ timeout: 10000 });
        await planned();
        s1 = (await coach()).plan.moves.find(m => m.shoot);
      }
      if (s1) {
        await cp.locator(`#board-coach .coach-sec[data-sec="shooting"] .coach-row[data-unit="${s1.unit}"] .coach-tick`).tap();
        await cp.waitForFunction((k) => window.__calc.board().coach.fresh && window.__calc.board().coach.done?.shot?.[k] && document.querySelector('#board-coach')?.dataset.state === 'ready', s1.unit, { timeout: 120000 });
        const c5 = await coach();
        check('a shooter ticked off: it has shot, the plan gives it no target any more and lists it as done', !c5.plan.moves.find(m => m.unit === s1.unit).shoot && (await cp.locator(`#board-coach .coach-sec[data-sec="shooting"] .coach-row[data-unit="${s1.unit}"]`).count()) === 0 && /✓ shot:/.test(await cp.textContent('#board-coach .coach-sec[data-sec="shooting"]')));
      }
    } else check('Shoot: nothing in range is said plainly', /Nothing in range/.test(await cp.textContent('#board-coach .coach-sec[data-sec="shooting"]')));
    await cp.screenshot({ path: join(SHOTS, 'calc_174_coach_shoot.png') });
    await cp.locator('#board-army-A').screenshot({ path: join(SHOTS, 'calc_174_coach_column.png') });
    // the old turn card says where the plan now is
    await coachTab(cp, 'odds');
    check('"Your turn" in the 🔮 Odds tab points to the Coach for the plan', (await cp.locator('#board-my-coachnote').count()) === 1 && /Coach/.test(await cp.textContent('#board-my-coachnote')));
    await coachTab(cp, 'mine');
    await cp.waitForSelector('#board-coach[data-state="ready"]', { timeout: 120000 });
    // Charge and Fight phases from the stepper
    await cp.locator('#board-coach-steps .coach-step[data-value="charge"]').tap();
    await planned('[data-phase="charge"]');
    const c6 = await coach();
    check('the Charge phase: no unit shoots any more; charges show the roll they need', c6.phase === 'charge' && c6.plan.moves.every(m => !m.shoot) && c6.plan.moves.filter(m => m.kind === 'charge').every(m => m.need >= 2 && m.need <= 12) && (await cp.locator('#board-coach .coach-sec.now[data-sec="charge"]').count()) === 1, JSON.stringify(c6.plan.moves.filter(m => m.kind === 'charge').map(m => [m.unit, m.need])));
    // their turn: a preview of my next turn, no tick boxes
    await cp.tap('#board-live-confirm');
    await toScore(cp);
    await cp.tap('#play-turn-done');
    await toTable(cp);
    await cp.waitForSelector('#board-coach[data-state="ready"][data-live="0"]', { timeout: 120000 });
    const c7 = await coach();
    check('their turn: the Coach shows my next turn as the table stands, with nothing to tick', c7.myTurn === false && (await cp.locator('#board-coach-preview').count()) === 1 && (await cp.locator('#board-coach .coach-tick').count()) === 0 && (await cp.locator('#board-coach-steps').count()) === 0 && /your next turn/.test(await cp.textContent('#board-coach-title')) && Object.keys(c7.done?.moved ?? {}).length === 0, JSON.stringify({ t: c7.myTurn, d: c7.done }));
    // ... and on top, their turn as it is played: my units in their reach, with my losses to record as they happen
    {
      const inReach = await cp.evaluate(() => window.__calc.board().next.res.threats.filter(t => t.by.length).map(t => ({ key: t.key, likely: t.likely })));
      const rows = await cp.$$eval('#board-coach .coach-sec[data-sec="theirs"] .coach-reach', els => els.map(e => ({ tk: e.dataset.tk, likely: Number(e.dataset.likely), step: !!e.parentElement.querySelector(`.coach-loss[data-loss-tk="${e.dataset.tk}"] button[data-delta="-1"]`) })));
      check('their turn: "Their turn now" lists my units in their reach, the likeliest to be destroyed first, each with its losses to record',
        (await cp.getAttribute('#board-coach .coach-sec[data-sec="theirs"]', 'data-n')) === String(inReach.length) && rows.length === Math.min(5, inReach.length) && rows.every((r, i) => r.tk === inReach[i].key && r.step) && rows.every((r, i) => i === 0 || r.likely <= rows[i - 1].likely + 1e-9), JSON.stringify({ rows, inReach: inReach.slice(0, 5) }));
      {
        // the steppers of a row: its models and the wounds of its damaged model side by side, each button a full touch target
        const st = await cp.$$eval('#board-coach .coach-sec[data-sec="theirs"] .coach-loss', els => els.map(e => { const m = [...e.querySelectorAll('.mini-step')].map(x => x.getBoundingClientRect()); const b = [...e.querySelectorAll('.mini-step button')].map(x => x.getBoundingClientRect()); const col = e.closest('.coach').getBoundingClientRect(); return { n: m.length, tops: m.map(r => Math.round(r.top)), right: Math.max(0, ...m.map(r => r.right)) - col.right, minW: Math.min(99, ...b.map(r => r.width)), minH: Math.min(99, ...b.map(r => r.height)), labs: [...e.querySelectorAll('.mini-step')].map(x => x.dataset.lab) }; }));
        const two = st.filter(x => x.n === 2);
        check('their turn: models and wounds are stepped side by side on one line, inside the column, with 40 px buttons',
          st.every(x => x.right <= 0 && (x.n === 0 || (x.minW >= 40 && x.minH >= 40))) && two.every(x => x.tops[0] === x.tops[1] && x.labs.join() === 'models,wounds'), JSON.stringify(st.slice(0, 4)));
      }
      if (rows.length) {
        const k0 = rows[0].tk, lost0 = await cp.evaluate((k) => window.__calc.losses(k.slice(0, 1), k.slice(2)), k0);
        await cp.locator(`#board-coach .coach-sec[data-sec="theirs"] .coach-loss[data-loss-tk="${k0}"] button[data-delta="-1"]`).first().tap();
        await cp.waitForFunction(() => window.__calc.board().coach.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready', null, { timeout: 120000 });
        const lost1 = await cp.evaluate((k) => window.__calc.losses(k.slice(0, 1), k.slice(2)), k0);
        check('their turn: a loss of mine recorded from that row is in the tracker', JSON.stringify(lost1) !== JSON.stringify(lost0), `${JSON.stringify(lost0)} -> ${JSON.stringify(lost1)}`);
        await cp.locator(`#board-coach .coach-sec[data-sec="theirs"] .coach-reach[data-tk="${k0}"]`).tap();
        await cp.waitForSelector('#hint-layer[data-kind="their-unit"]');
        check('their turn: a row tapped shows on the map what reaches that unit', (await cp.getAttribute('#hint-layer', 'data-tk')) === k0);
      }
      await cp.screenshot({ path: join(SHOTS, 'calc_174_coach_their_turn.png') });
    }
    // (1.175.0) round 1, their turn: a turn closed with "Turn done" is a game under way - my next turn is round 2, the CP are known
    {
      const g1 = await cp.evaluate(() => { const g = window.__calc.mission().game; return { round: g.round, turn: g.next, turnsDone: g.turnsDone, cpA: g.A.cp, cpB: g.B.cp }; });
      const inp = await cp.evaluate(() => { const c = window.__calc.board().coach.input(); return { round: c.round, cp: c.cp }; });
      check('round 1, their turn (nothing scored yet): the game counts as under way - my next turn is round 2 and the Coach knows both players\' CP',
        g1.round === 1 && g1.turn === 'B' && g1.turnsDone === 1 && inp.round === 2 && inp.cp.me === g1.cpA && inp.cp.them === g1.cpB && /your next turn · round 2/.test(await cp.textContent('#board-coach-title')), JSON.stringify({ g1, inp, title: await cp.textContent('#board-coach-title') }));
      // what I can answer with in their turn (the core stratagems, by my CP) opens "Their turn now"
      const ans = await cp.evaluate(() => (window.__calc.board().next.res.answers ?? []).map(a => ({ kind: a.kind, text: a.text })));
      const dom = await cp.$$eval('#board-coach-answers .coach-answer', els => els.map(e => ({ kind: e.dataset.answer, text: e.textContent.replace(/\s+/g, ' ').trim(), head: e.querySelector('b')?.textContent ?? '' })));
      const box = await cp.evaluate(() => { const e = document.getElementById('board-coach-answers'), sec = document.querySelector('#board-coach .coach-sec[data-sec="theirs"]'); return e ? { who: e.dataset.who, n: e.dataset.n, lab: e.querySelector('.coach-lab').textContent, first: sec.querySelector('h4').nextElementSibling === e } : null; });
      check('their turn: "You can answer with" opens the card - the core stratagems I have the CP for, each named in bold with what it does here',
        ans.length >= 1 && dom.length === ans.length && dom.every((d, i) => d.kind === ans[i].kind && d.text === ans[i].text.replace(': ', ' ') && /^[A-Z][A-Za-z -]+ \(\d CP\)$/.test(d.head))
        && box && box.who === 'me' && box.n === String(ans.length) && box.first && new RegExp(`You can answer with · you have ${g1.cpA} CP`).test(box.lab) && ans.every(a => (/\(2 CP\)/.test(a.text) ? g1.cpA >= 2 : g1.cpA >= 1)), JSON.stringify({ ans, dom, box, cp: g1.cpA }));
      await cp.evaluate(() => { window.scrollTo(0, 0); document.getElementById('board-coach').scrollIntoView({ block: 'start' }); });
      await cp.screenshot({ path: join(SHOTS, 'calc_175_coach_their_turn_answers.png') });
      {
        // (1.176.0) Smokescreen (1 CP): a SMOKE unit of mine set down in the open, in the sights of one of their guns
        const sk = await cp.evaluate(async () => {
          const N = await window.__calc.mod('nextturn'), S = await window.__calc.mod('sight');
          const b = window.__calc.board(), c = b.coach.input(), pieces = c.geo?.pieces ?? [];
          const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
          const onTable = (u) => u.models.every(m => { const r = ext(m.fp), X = u.x + m.dx, Y = u.y + m.dy; return X - r >= 0.5 && Y - r >= 0.5 && X + r <= 43.5 && Y + r <= 59.5; });
          const dirs = [[0, -1], [1, 0], [-1, 0], [0, 1], [0.7071, -0.7071], [-0.7071, -0.7071], [0.7071, 0.7071], [-0.7071, 0.7071]];
          for (const sm of c.mine.filter(u => (u.keywords ?? []).some(k => /^SMOKE$/i.test(k))))
            for (const t of c.theirs.filter(x => Math.max(0, ...(x.ranges ?? [])) >= 18 && !N.engagedWith(x, c.mine).length))
              for (const d of [12, 11, 13, 10, 14, 9, 15]) for (const [ux, uy] of dirs) {
                const at = { ...sm, x: t.x + ux * d, y: t.y + uy * d }, gap = N.unitGap(at, t);
                if (gap < 7 || gap > 14 || !onTable(at)) continue;
                if (c.theirs.some(o => N.unitGap(at, o) < 4) || c.mine.some(o => o.key !== sm.key && N.unitGap(at, o) < 0.5)) continue;
                const v = pieces.length ? S.unitSight(t, at, pieces, { range: 24 }) : { attackersSeeing: 1, cover: false };
                if (!(v.attackersSeeing > 0) || v.cover) continue;
                const p = b.plan; Object.assign(p.steps[p.cur].tokens[sm.key], { x: at.x, y: at.y });
                const now = window.__calc.board().tokens.find(x => x.tk === sm.key);
                return { unit: sm.key, gun: t.key, x: at.x, y: at.y, gap, set: !!now && Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6 };
              }
          return null;
        });
        if (sk?.set) {
          // (the page again, as after any tap: the card is hidden and shown)
          await cp.tap('#board-coach button[data-action="board-coach-toggle"]'); await cp.tap('#board-coach button[data-action="board-coach-toggle"]');
          await cp.waitForFunction(() => { const b = window.__calc.board(); return b.coach.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready'; }, null, { timeout: 120000 });
          const ans2 = await cp.evaluate(() => (window.__calc.board().next.res.answers ?? []).map(a => ({ kind: a.kind, text: a.text, unit: a.unit ?? null, by: a.by ?? null })));
          const dom2 = await cp.$$eval('#board-coach-answers .coach-answer', els => els.map(e => ({ kind: e.dataset.answer, text: e.textContent.replace(/\s+/g, ' ').trim(), head: e.querySelector('b')?.textContent ?? '' })));
          const sm = ans2.find(a => a.kind === 'smokescreen'), ord = { overwatch: 0, 'rapid-ingress': 1, smokescreen: 2, heroic: 3, counteroffensive: 4 };
          check('their turn: Smokescreen (1 CP) is offered for a SMOKE unit of mine in the open in their sights (their shots at it hit one worse), and my answers stand in the order they are played',
            !!sm && /^Smokescreen \(1 CP\): .+ gets the benefit of cover against their shooting this phase \(.+ hits? it one worse\)$/.test(sm.text) && Array.isArray(sm.by) && sm.by.length >= 1
            && dom2.length === ans2.length && dom2.every((d, i) => d.kind === ans2[i].kind && d.text === ans2[i].text.replace(': ', ' ')) && dom2.find(d => d.kind === 'smokescreen')?.head === 'Smokescreen (1 CP)'
            && ans2.every((a, i) => i === 0 || ord[ans2[i - 1].kind] <= ord[a.kind]), JSON.stringify({ sk, ans2, dom2 }).slice(0, 900));
          await cp.evaluate(() => { window.scrollTo(0, 0); document.getElementById('board-coach').scrollIntoView({ block: 'start' }); });
          await cp.screenshot({ path: join(SHOTS, 'calc_176_coach_smokescreen.png') });
        } else check('Smokescreen: a SMOKE unit of mine and a spot in the open in the sights of one of their guns', false, JSON.stringify(sk));
      }
      // a unit of mine brought to half strength in their turn (its models stepped down on its row) ...
      const mineNow = await cp.evaluate(() => window.__calc.board().coach.input().mine.map(u => ({ key: u.key, left: u.left, total: u.total, ld: u.ld })));
      const shown = await cp.$$eval('#board-coach .coach-sec[data-sec="theirs"] .coach-reach', els => els.map(e => e.dataset.tk));
      const cand = mineNow.filter(u => shown.includes(u.key) && u.total >= 2 && u.ld >= 2).map(u => ({ ...u, taps: Math.max(0, u.left - Math.floor(u.total / 2)) })).sort((a, b) => a.taps - b.taps)[0];
      if (cand) {
        for (let i = 0; i < cand.taps; i++) {
          await cp.locator(`#board-coach .coach-sec[data-sec="theirs"] .coach-loss[data-loss-tk="${cand.key}"] .mini-step[data-lab="models"] button[data-delta="-1"]`).tap();
          await cp.waitForFunction(([k, n]) => { const c = window.__calc.board().coach; return c.fresh && c.input().mine.find(u => u.key === k)?.left === n && document.querySelector('#board-coach')?.dataset.state === 'ready'; }, [cand.key, cand.left - i - 1], { timeout: 120000 });
        }
        // ... and my turn comes: its battle-shock roll is due in my Command phase
        if (await cp.locator('#board-live-confirm').count()) await cp.tap('#board-live-confirm');
        await toScore(cp); await cp.tap('#play-turn-done'); await toTable(cp);
        await cp.waitForSelector('#board-coach[data-state="ready"][data-live="1"]', { timeout: 120000 });
        await cp.waitForFunction(() => window.__calc.board().coach.fresh && document.querySelector('#board-coach')?.dataset.state === 'ready', null, { timeout: 120000 });
        const g2 = await cp.evaluate(() => { const g = window.__calc.mission().game; return { round: g.round, turn: g.next, phase: g.phase, cpA: g.A.cp, cpB: g.B.cp }; });
        if (await cp.locator('#board-coach-problems button[data-action="board-coach-more"]').count()) { await cp.locator('#board-coach-problems button[data-action="board-coach-more"]').tap(); await cp.waitForSelector('#board-coach[data-state="ready"]'); }
        const probs = await cp.$$eval('#board-coach-problems .coach-problem', els => els.map(e => ({ tk: e.dataset.tk ?? null, text: e.textContent.replace(/\s+/g, ' ').trim() })));
        const c8 = await coach(), half = (await cp.evaluate(() => window.__calc.board().coach.input().mine.map(u => ({ key: u.key, left: u.left, total: u.total, ld: u.ld })))).find(u => u.key === cand.key);
        const shock = probs.find(q => q.tk === cand.key && /battle-shock roll/.test(q.text));
        const holds = (c8.plan.moves.find(m => m.unit === cand.key)?.holds ?? []).length > 0;
        // (01.07) the roll fails on less than its Leadership on 2D6
        const failP = (ld) => { let n = 0; for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b < ld) n++; return n / 36; };
        check('my Command phase, round 2: a unit of mine at half strength is told its battle-shock roll (its Leadership, how often it fails; Insane Bravery when it holds an objective)',
          g2.round === 2 && g2.turn === 'A' && g2.phase === 'command' && half && half.left * 2 <= half.total && !!shock && new RegExp(`battle-shock roll on ${half.ld}\\+ now \\(fails ${Math.round(failP(half.ld) * 100)}%`).test(shock.text) && /Insane Bravery \(1 CP\)/.test(shock.text) === (holds && g2.cpA > 0),
          JSON.stringify({ g2, half, holds, shock, probs: probs.slice(0, 5) }));
        check('a new turn starts with a clean map: the row drawn on it in the turn before is gone', (await cp.locator('#hint-layer[data-kind="their-unit"]').count()) === 0 && (await cp.evaluate(() => window.__calc.board().hint ?? null)) === null, JSON.stringify(await cp.evaluate(() => window.__calc.board().hint ?? null)));
        await cp.evaluate(() => { window.scrollTo(0, 0); document.getElementById('board-coach').scrollIntoView({ block: 'start' }); });
        await cp.screenshot({ path: join(SHOTS, 'calc_175_coach_battle_shock.png') });
        // what they can answer my plan with stands with the phase of mine it is played in
        const want = ['movement', 'shooting', 'charge', 'fight'].map(w => ({ when: w, rows: (c8.plan.answers ?? []).filter(a => a.when === w) })).filter(x => x.rows.length);
        const got = await cp.$$eval('#board-coach .coach-answers[data-who="them"]', els => els.map(e => ({ when: e.dataset.when, sec: e.closest('.coach-sec')?.dataset.sec ?? null, lab: e.querySelector('.coach-lab').textContent, rows: [...e.querySelectorAll('.coach-answer')].map(r => ({ kind: r.dataset.answer, text: r.textContent.replace(/\s+/g, ' ').trim() })) })));
        check('my turn: what they can answer with (Fire Overwatch, Heroic Intervention, Counteroffensive, by their CP) stands in the phase it is played in',
          want.length >= 1 && got.length === want.length && want.every((w, i) => got[i].when === w.when && got[i].sec === w.when && got[i].rows.length === w.rows.length && w.rows.every((a, j) => got[i].rows[j].kind === a.kind && got[i].rows[j].text === a.text.replace(': ', ' ')))
          && got.every(x => new RegExp(`they have ${g2.cpB} CP`).test(x.lab)) && (c8.plan.answers ?? []).every(a => a.cp <= g2.cpB) && (await cp.locator('#board-coach-answers').count()) === 0, JSON.stringify({ want: want.map(w => [w.when, w.rows.map(a => a.kind)]), got, cpB: g2.cpB }));
        // a charge or an Advance that is no sure thing: what a Command Re-roll makes of it
        const chg = c8.plan.moves.filter(m => m.kind === 'charge');
        const rr = await cp.$$eval('#board-coach .coach-sec[data-sec="charge"] .coach-row', els => els.map(e => ({ unit: e.dataset.unit, rr: e.querySelector('.coach-cp')?.dataset.reroll ?? null, text: e.querySelector('.coach-sub')?.textContent.replace(/\s+/g, ' ').trim() ?? '' })));
        const unsure = chg.filter(m => m.chargeP > 0.02 && m.chargeP < 0.9);
        check('a charge that is no sure thing shows what a Command Re-roll (1 CP) makes of it: 1 − (1 − p)², the whole roll again',
          g2.cpA > 0 && unsure.length >= 1 && chg.every(m => { const r = rr.find(x => x.unit === m.unit), on = m.chargeP > 0.02 && m.chargeP < 0.9; return r && (on ? r.rr != null && Math.abs(Number(r.rr) - (1 - (1 - m.chargeP) ** 2)) < 0.002 && /Command Re-roll \(1 CP\): \d+%/.test(r.text) : r.rr == null); }),
          JSON.stringify({ cpA: g2.cpA, chg: chg.map(m => [m.unit, +m.chargeP.toFixed(3)]), rr }));
        if (unsure.length) await intoView(cp.locator(`#board-coach .coach-sec[data-sec="charge"] .coach-row[data-unit="${unsure[0].unit}"]`));
        await cp.screenshot({ path: join(SHOTS, 'calc_175_coach_stratagems.png') });
        await cp.locator('#board-army-A').screenshot({ path: join(SHOTS, 'calc_175_coach_stratagems_column.png') });
        {
          // (1.176.0) the order of my fights: units that charged first, then where striking first saves most (12.04)
          const fo = await cp.evaluate(() => { const n = document.getElementById('board-coach-fightorder'); return { note: n?.textContent ?? null, first: n?.dataset.first ?? null, ch: Number(n?.dataset.chargers ?? -1), on: Number(n?.dataset.ongoing ?? -1),
            rows: [...document.querySelectorAll('#board-coach .coach-sec[data-sec="fight"] .coach-row')].map(r => ({ unit: r.dataset.unit, ord: r.querySelector('.coach-ord')?.dataset.order ?? null })) }; });
          const wantF = c8.plan.moves.filter(m => m.fight?.order != null).sort((a, b) => a.fight.order - b.fight.order);
          const co = (c8.plan.answers ?? []).find(a => a.kind === 'counteroffensive');
          check('Fight: my fights are numbered in the order to fight them (units that charged first, then where striking first saves most), with who picks when (12.04)',
            wantF.length >= 2 && fo.rows.map(r => r.unit).join() === wantF.map(m => m.unit).join() && fo.rows.every((r, i) => r.ord === String(i + 1)) && fo.first === wantF[0].unit && c8.plan.fightFirst === wantF[0].unit
            && fo.ch === wantF.filter(m => m.fight.first).length && fo.on === wantF.filter(m => !m.fight.first).length && /^Fight in this order: /.test(fo.note ?? '') && (fo.ch > 0 ? /your units that charged/.test(fo.note) : /you pick first/.test(fo.note))
            && wantF.every((m, i) => i === 0 || (wantF[i - 1].fight.first ? 1 : 0) >= (m.fight.first ? 1 : 0)) && wantF.every((m, i) => i === 0 || wantF[i - 1].fight.first !== m.fight.first || wantF[i - 1].fight.gain >= m.fight.gain - 1e-9)
            && (!co || (co.unit === wantF[0].unit && /Fight first with /.test(co.text))), JSON.stringify({ fo, want: wantF.map(m => [m.unit, m.fight.order, m.fight.first, +m.fight.gain.toFixed(2)]), co }));
          await cp.evaluate(() => document.querySelector('#board-coach .coach-sec[data-sec="fight"]').scrollIntoView({ block: 'start' }));
          await cp.screenshot({ path: join(SHOTS, 'calc_176_coach_fight_order.png') });
        }
        {
          // (1.177.0) round 2, the armies close: every move ends clear of their units, and the units of mine apart
          const ends8 = await planEnds();
          check('round 2 (the armies have closed): no move of the plan ends within engagement range of a unit of theirs (09.05, 09.06), charges included (their move part); units of mine are set apart where there is room',
            ends8.movers >= 2 && ends8.near.length === 0 && ends8.minGap > ends8.engagement && ends8.told && ends8.stacked.length <= ends8.stackedLoose.length, JSON.stringify(ends8));
          {
            // (1.178.0) a charge made for what it stops: the Charge row says whom it ties up and what that saves
            // (when the plan of this table has none, the case is made, as for the Advance above: the planner is asked which unit of
            //  mine, set down where, charges a unit of theirs to tie it up; it is put back after)
            const tiesOf = (c) => c.plan.moves.filter(m => m.kind === 'charge' && m.tie?.length);
            let c9 = await coach(), madeTie = null;
            const was9 = JSON.stringify(c9.plan.moves);
            if (!tiesOf(c9).length) {
              madeTie = await cp.evaluate(async () => {
                const N = await window.__calc.mod('nextturn'), CO = await window.__calc.mod('coach');
                const b = window.__calc.board(), inp = b.coach.input();
                const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
                const onTable = (u) => u.models.every(m => { const r = ext(m.fp), X = u.x + m.dx, Y = u.y + m.dy; return X - r >= 0.5 && Y - r >= 0.5 && X + r <= 43.5 && Y + r <= 59.5; });
                let tried = 0;
                for (const d of [9, 11, 7]) for (const t of inp.theirs) for (const u of inp.mine) for (let k = 0; k < 8; k += 2) {
                  const at = { ...u, x: t.x + Math.cos(k * Math.PI / 4) * d, y: t.y + Math.sin(k * Math.PI / 4) * d };
                  if (tried >= 90 || !onTable(at) || inp.theirs.some(q => N.unitGap(at, q) < 3) || inp.mine.some(q => q.key !== u.key && N.unitGap(at, q) < 0.5)) continue;
                  tried++;
                  if (!CO.coachPlan({ ...inp, mine: inp.mine.map(x => x.key === u.key ? at : x) }, {}).moves.some(m => m.kind === 'charge' && m.tie?.length)) continue;
                  const p = b.plan; Object.assign(p.steps[p.cur].tokens[u.key], { x: at.x, y: at.y });
                  const now = window.__calc.board().tokens.find(x => x.tk === u.key);
                  return { unit: u.key, from: { x: u.x, y: u.y }, at: { x: at.x, y: at.y }, tried, set: !!now && Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6 };
                }
                return { set: false, tried };
              });
              if (madeTie?.set) { await settle(); c9 = await coach(); }
            }
            const ties = tiesOf(c9);
            const tieRows = await cp.$$eval('#board-coach .coach-sec[data-sec="charge"] .coach-row', els => els.map(e => ({ unit: e.dataset.unit, tie: e.querySelector('.coach-tie')?.textContent ?? null })));
            check(`Charge: a charge that keeps their unit off my others says "ties them up" with what it saves, and no other charge says so (${ties.length} such charge${ties.length === 1 ? '' : 's'} in this plan)`,
              ties.length >= 1 && tieRows.length >= 1 && tieRows.every(r => (r.tie != null) === ties.some(m => m.unit === r.unit)) && ties.every(m => /^ties them up: .+ \d+% → \d+% lost in their turn/.test(tieRows.find(r => r.unit === m.unit)?.tie ?? '') && /^it ties .+ up \(in combat it does not shoot or charge your others, 09\.07\)/.test(m.why.find(w => /^it ties /.test(w)) ?? '') && m.tie.every(x => x.was - x.now >= 0.08)),
              JSON.stringify({ madeTie, ties: ties.map(m => [m.unit, m.target, m.tie]), tieRows }));
            if (ties.length) { await intoView(cp.locator(`#board-coach .coach-sec[data-sec="charge"] .coach-row[data-unit="${ties[0].unit}"]`)); await cp.screenshot({ path: join(SHOTS, 'calc_178_coach_ties_up.png') }); }
            if (madeTie?.set) {
              await cp.evaluate(({ unit, from }) => { const p = window.__calc.board().plan; Object.assign(p.steps[p.cur].tokens[unit], { x: from.x, y: from.y }); }, madeTie);
              await settle();
              check('… and with the unit put back where it stood, the plan is the one it was', JSON.stringify((await coach()).plan.moves) === was9);
            }
          }
          // (1.176.0) the order to shoot in, in the plan of round 2 (more is in range than in round 1)
          const multi = await shootOrder(c8, 'round 2, the plan of the turn');
          check('Shoot: in round 1 or 2 a target was shot by two units or more (so the numbering was on the page)', shotByTwo >= 1, `${shotByTwo} such targets`);
          if (multi.length) { await intoView(cp.locator(`#board-coach .coach-sec[data-sec="shooting"] .coach-group[data-group="${multi[0].tk}"]`)); await cp.screenshot({ path: join(SHOTS, 'calc_176_coach_shoot_order.png') }); }
        }
        {
          // (1.176.0) Explosives (1 CP), my Shooting phase: a unit of theirs set down about 5" from an EXPLOSIVES / GRENADES unit of mine
          // (in the open, in its sight, engaged with nothing), and that unit of mine told to stay where it is
          const ex = await cp.evaluate(async () => {
            const N = await window.__calc.mod('nextturn'), S = await window.__calc.mod('sight');
            const b = window.__calc.board(), c = b.coach.input(), pieces = c.geo?.pieces ?? [];
            const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
            const onTable = (u) => u.models.every(m => { const r = ext(m.fp), X = u.x + m.dx, Y = u.y + m.dy; return X - r >= 0.5 && Y - r >= 0.5 && X + r <= 43.5 && Y + r <= 59.5; });
            for (const g of c.mine.filter(u => (u.keywords ?? []).some(k => /^(EXPLOSIVES|GRENADES)$/i.test(k)) && !N.engagedWith(u, c.theirs).length))
              for (const t of c.theirs.filter(x => !N.engagedWith(x, c.mine).length))
                for (let d = 4; d <= 14; d += 0.25) for (const [ux, uy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
                  const at = { ...t, x: g.x + ux * d, y: g.y + uy * d }, gap = N.unitGap(g, at);
                  if (gap < 4.5 || gap > 6 || !onTable(at)) continue;
                  if (c.mine.some(o => o.key !== g.key && N.unitGap(at, o) < 2.6) || c.theirs.some(o => o.key !== t.key && N.unitGap(at, o) < 0.5)) continue;
                  if (pieces.length && !(S.unitSight(g, at, pieces, { range: 8 }).attackersSeeing > 0)) continue;
                  const p = b.plan; Object.assign(p.steps[p.cur].tokens[t.key], { x: at.x, y: at.y });
                  const now = window.__calc.board().tokens.find(x => x.tk === t.key);
                  return { g: g.key, t: t.key, x: at.x, y: at.y, gap, set: !!now && Math.abs(now.x - at.x) < 1e-6 && Math.abs(now.y - at.y) < 1e-6 };
                }
            return null;
          });
          if (ex?.set) {
            await cp.locator(`#board-coach .coach-sec[data-sec="movement"] .coach-row[data-unit="${ex.g}"] .coach-tick`).tap();
            await cp.waitForFunction((k) => { const c = window.__calc.board().coach; return c.fresh && c.done?.moved?.[k] != null && document.querySelector('#board-coach')?.dataset.state === 'ready'; }, ex.g, { timeout: 120000 });
            const c9 = await coach(), tr = c9.plan.tricks ?? [];
            const far = tr.length ? await cp.evaluate(async ([u, on]) => { const N = await window.__calc.mod('nextturn'); const c = window.__calc.board().coach, i = c.input(), m = c.plan.moves.find(x => x.unit === u), a = i.mine.find(x => x.key === u), t = i.theirs.find(x => x.key === on);
              return { gap: N.unitGap({ ...a, x: m.mx ?? m.x, y: m.my ?? m.y }, t), adv: !!m.adv, engaged: N.engagedWith(t, i.mine).length }; }, [tr[0].unit, tr[0].on]) : null;
            const dom = await cp.evaluate(() => { const e = document.querySelector('#board-coach .coach-answers[data-who="mine"]'); return e ? { when: e.dataset.when, sec: e.closest('.coach-sec')?.dataset.sec ?? null, lab: e.querySelector('.coach-lab').textContent, rows: [...e.querySelectorAll('.coach-answer')].map(r => ({ kind: r.dataset.answer, head: r.querySelector('b')?.textContent ?? '', text: r.textContent.replace(/\s+/g, ' ').trim() })) } : null; });
            const cpNow = await cp.evaluate(() => window.__calc.mission().game.A.cp);
            check('Shoot: Explosives (1 CP) is offered when a unit of mine that carries them ends its move within 8" of an unengaged unit of theirs it can see - six dice, a mortal wound on each 4+, with what that does to the target',
              tr.length === 1 && tr[0].kind === 'explosives' && tr[0].when === 'shooting' && tr[0].cp === 1 && cpNow >= 1 && !!far && far.gap <= 8 + 1e-6 && !far.adv && far.engaged === 0
              && /^Explosives \(1 CP\): .+ on .+, within 8" - six dice, a mortal wound on each 4\+ \((3 of its \d+ wounds on average(, destroys it \d+% of the time)?|it has \d wounds? left: destroyed \d+% of the time)\)$/.test(tr[0].text)
              && !!dom && dom.when === 'shooting' && dom.sec === 'shooting' && dom.rows.length === 1 && dom.rows[0].kind === 'explosives' && dom.rows[0].head === 'Explosives (1 CP)' && dom.rows[0].text === tr[0].text.replace(': ', ' ')
              && new RegExp(`^Worth a command point · you have ${cpNow} CP`).test(dom.lab), JSON.stringify({ ex, tr, far, dom, cpNow }).slice(0, 900));
            await cp.evaluate(() => document.querySelector('#board-coach .coach-answers[data-who="mine"]')?.scrollIntoView({ block: 'center' }));
            await cp.screenshot({ path: join(SHOTS, 'calc_176_coach_explosives.png') });
          } else check('Explosives: a unit of mine with EXPLOSIVES / GRENADES and a free spot 5" from it for a unit of theirs', false, JSON.stringify(ex));
        }
      } else check('their turn: a unit of mine of two models or more is in their reach (to bring to half strength)', false, JSON.stringify({ shown, mineNow }));
    }
    // hide / show
    await cp.tap('#board-coach button[data-action="board-coach-toggle"]');
    check('▴ hides the plan (the card keeps its title), ▾ brings it back', (await cp.getAttribute('#board-coach', 'data-open')) === '0' && (await cp.locator('#board-coach .coach-sec').count()) === 0);
    await cp.tap('#board-coach button[data-action="board-coach-toggle"]');
    await cp.waitForSelector('#board-coach[data-state="ready"]');
    await cctx.close();

    // a phone: the same card above the turn cards, below the map
    const pctx = await browser.newContext({ ...devices['Pixel 7'] });
    const pp = await pctx.newPage();
    pp.on('pageerror', e => consoleErrors.push(`coach phone: ${e}`));
    pp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`coach phone: ${m.text()}`); });
    pp.on('dialog', d => d.accept());
    await pp.goto(`${BASE}/calc/`); await pp.waitForSelector('textarea[data-side="A"]');
    await pp.fill('textarea[data-side="A"]', SW_LIST); await pp.tap('button[data-action="parse"][data-side="A"]');
    await pp.fill('textarea[data-side="B"]', ORK_LIST); await pp.tap('button[data-action="parse"][data-side="B"]');
    await pp.tap('button[data-action="view"][data-value="board"]');
    await pp.waitForSelector('#board-svg');
    await pp.tap('#board-place-all-A'); await pp.tap('#board-place-all-B');
    check('phone: "⚡ All of …" in the tray sets up both armies', (await pp.evaluate(() => window.__calc.board().tokens.length)) === nA + nB, `${await pp.evaluate(() => window.__calc.board().tokens.length)} of ${nA + nB}`);
    await pp.tap('#board-live'); await pp.waitForSelector('#board-live-bar');
    await pp.waitForSelector('#board-coach[data-state="ready"]', { timeout: 120000 });
    const pl = await pp.evaluate(() => {
      const host = document.getElementById('board-coach-host'), nxt = document.getElementById('board-update-host'), svg = document.getElementById('board-svg');
      const cr = document.getElementById('board-coach').getBoundingClientRect();
      return { before: !!(host.compareDocumentPosition(nxt) & Node.DOCUMENT_POSITION_FOLLOWING), afterMap: !!(svg.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING), w: cr.width, vw: innerWidth, sx: document.documentElement.scrollWidth, rows: document.querySelectorAll('#board-coach .coach-sec[data-sec="movement"] .coach-row').length };
    });
    check('phone: the Coach comes after the map and before the turn cards, full width, nothing wider than the screen', pl.before && pl.afterMap && pl.w > pl.vw - 40 && pl.sx <= pl.vw + 1 && pl.rows === nA, JSON.stringify(pl));
    await intoView(pp.locator('#board-coach'));
    await pp.screenshot({ path: join(SHOTS, 'calc_174_coach_phone.png') });
    await pctx.close();
  }

  // --- the rules as printed (1.180): ability texts and their conditions, close-quarters shooting (10.06), no core
  // ability among the attack rules, a defence against ranged attacks in the Shooting phase only
  // (1.195.0) 🗺 Layouts on Plan: every layout and mission my disposition can meet, a copy of a plan moved by
  // objective role, a ghost of another layout's plan, and the lock while a game is on
  if (sec(30)) {
    const yctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, hasTouch: true });
    const yp = await yctx.newPage();
    yp.on('pageerror', e => consoleErrors.push(`layouts: ${e}`));
    yp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`layouts: ${m.text()}`); });
    await yp.goto(`${BASE}/calc/`); await yp.waitForSelector('textarea[data-side="A"]');
    await yp.fill('textarea[data-side="A"]', SW_LIST); await yp.tap('button[data-action="parse"][data-side="A"]');
    await yp.fill('textarea[data-side="B"]', ORK_LIST); await yp.tap('button[data-action="parse"][data-side="B"]');
    await yp.tap('button[data-action="view"][data-value="board"]');
    await yp.waitForSelector('#board-lay-pick');
    const ytxt = async (q) => (await yp.textContent(q)).replace(/\s+/g, ' ').trim();
    const yb = () => yp.evaluate(() => window.__calc.board());
    check('Plan: 🗺 Layout A in the steps row (the map keeps its place: nothing above it until it is opened)', /🗺 Layout A/.test(await ytxt('#board-lay-pick')) && (await yp.locator('#board-lay-bar').count()) === 0 && /Layout A · .+ · you play .+ v .+/.test(await yp.getAttribute('#board-lay-pick', 'title')), await yp.getAttribute('#board-lay-pick', 'title'));
    await yp.tap('#board-place-all-A'); await yp.tap('#board-place-all-B');
    const home = (await yb()).layout, homeToks = JSON.stringify((await yb()).tokens);
    await yp.tap('#board-lay-pick');
    check('opened: the map and both primaries named above the picker', /Layout A · .+ · you .+ v .+/.test(await ytxt('#board-lay-now')), await ytxt('#board-lay-now'));
    // (1.198.0) the layouts panel is under the map, brought into view when the 🗺 chip opens it
    await yp.waitForTimeout(400);
    const lpos = await yp.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { bar: r('#board-lay-bar').top, map: r('#board-host').bottom, vh: innerHeight }; });
    check('the layouts panel is under the map, scrolled into view when opened', lpos.bar >= lpos.map - 1 && lpos.bar >= 0 && lpos.bar < lpos.vh, JSON.stringify(lpos));
    const pick = await yp.evaluate(() => ({ groups: [...document.querySelectorAll('#board-lay-picker .lay-grp')].map(g => ({ disp: g.dataset.disp, head: g.querySelector('.lay-grp-h').textContent.replace(/\s+/g, ' ').trim(), n: g.querySelectorAll('.lay-btn').length })),
      ids: [...document.querySelectorAll('#board-lay-picker .lay-btn')].map(b => b.dataset.layout), on: [...document.querySelectorAll('#board-lay-picker .lay-btn[aria-pressed="true"]')].map(b => b.dataset.layout) }));
    check('🗺 Layouts: 5 rows (each disposition they could bring, with the two primaries it makes), 3 maps each, all different; theirs first, the map on screen marked',
      pick.groups.length === 5 && pick.groups.every(g => g.n === 3 && / v /.test(g.head)) && /their list/.test(pick.groups[0].head) && new Set(pick.ids).size === 15 && pick.on.length === 1 && pick.on[0] === home, JSON.stringify(pick));
    await yp.locator('#board-lay-picker').screenshot({ path: join(SHOTS, 'calc_193_layouts_picker.png') });
    // another disposition, layout B: a new map and mission, with no plan yet
    const target = yp.locator('#board-lay-picker .lay-grp').nth(2).locator('.lay-btn').nth(1);
    const tid = await target.getAttribute('data-layout'), tdisp = await target.getAttribute('data-disp');
    await target.tap();
    await yp.waitForSelector('#board-lay-carry');
    check('a tap on a map: it is on the board with its own (empty) plan; the opponent\'s disposition follows; the copy is offered',
      (await yb()).layout === tid && (await yb()).tokens.length === 0 && (await yp.evaluate(() => window.__calc.state.board.settings.dispB)) === tdisp && /Layout B/.test(await ytxt('#board-lay-now')), JSON.stringify({ tid, tdisp, now: await ytxt('#board-lay-now') }));
    await yp.tap('#board-lay-copy');
    await yp.waitForSelector('#board-lay-note');
    const cp1 = await yb();
    check('Copy it here: every unit of both armies placed, none on top of another; the note says to check the units it had to move',
      cp1.tokens.length === JSON.parse(homeToks).length && cp1.bases.overlaps.length === 0 && /Copied from Layout A/.test(await ytxt('#board-lay-note')) && (await yp.locator('#board-lay-carry').count()) === 0, JSON.stringify({ n: cp1.tokens.length, ov: cp1.bases.overlaps, note: await ytxt('#board-lay-note') }));
    check('… and the 🗺 chip now says Layout B', /Layout B/.test(await ytxt('#board-lay-pick')));
    await yp.evaluate(() => document.getElementById('board-lay-bar')?.scrollIntoView({ block: 'start' }));
    await yp.screenshot({ path: join(SHOTS, 'calc_194_layout_copied.png') });
    await yp.tap('#board-undo');
    check('↶ Undo takes the copy back (the plan is empty again)', (await yb()).tokens.length === 0);
    await yp.tap('#board-redo');
    check('↷ Redo puts it back', (await yb()).tokens.length === cp1.tokens.length);
    // back to the first map: its plan is as it was
    await yp.tap('#board-lay-pick');
    await yp.locator(`#board-lay-picker .lay-btn[data-layout="${home}"]`).tap();
    check('back on the first map: its plan is exactly as it was, and their list\'s disposition is back (no override kept)',
      (await yb()).layout === home && JSON.stringify((await yb()).tokens) === homeToks && (await yp.evaluate(() => window.__calc.state.board.settings.dispB)) === undefined);
    // 👻 the copied layout's plan, moved here (picked in the open picker; the line stays while it is on)
    await yp.tap('#board-lay-pick');
    await yp.selectOption('#board-lay-ghost', { index: 1 });
    await yp.waitForSelector('#board-lay-ghost-info');
    check('👻 Ghost: another layout\'s plan drawn here as dashed bases (my units), with a line that says which', (await yp.locator('#board-ghosts[data-lay-ghost]').count()) === 1 && /Dashed bases: your plan on Layout B/.test(await ytxt('#board-lay-ghost-info')), await ytxt('#board-lay-ghost-info'));
    await yp.tap('#board-lay-close');
    check('closed, the ghost and its line stay (with its switch)', (await yp.locator('#board-ghosts[data-lay-ghost]').count()) === 1 && (await yp.locator('#board-lay-ghost').count()) === 1 && (await yp.locator('#board-lay-picker').count()) === 0);
    await yp.selectOption('#board-lay-ghost', { index: 0 });
    check('… and off again: no ghost, and nothing above the map', (await yp.locator('#board-ghosts').count()) === 0 && (await yp.locator('#board-lay-bar').count()) === 0);
    // a game on the tracker: the switcher is locked like the set-up
    await yp.tap('button[data-action="view"][data-value="setup"]');
    await toScore(yp);
    await yp.tap('button[data-action="mission-score-step"][data-side="A"][data-k="primary"][data-delta="5"]');
    await yp.tap('#tab-board');
    await yp.waitForSelector('#board-lay-pick');
    if ((await yp.getAttribute('#board-lay-pick', 'aria-expanded')) !== 'true') await yp.tap('#board-lay-pick');
    const lk = await yp.evaluate(() => ({ lock: !!document.getElementById('board-lay-lock'), off: document.querySelectorAll('#board-lay-picker .lay-btn:disabled').length, n: document.querySelectorAll('#board-lay-picker .lay-btn').length }));
    check('a game on the tracker: 🗺 Layouts says it is locked and only the map on screen can be tapped', lk.lock && lk.off === lk.n - 1, JSON.stringify(lk));
    await yctx.close();
    // phone: the bar and the picker fit the screen
    const yph = await browser.newContext({ ...devices['Pixel 7'] });
    const pp = await yph.newPage();
    pp.on('pageerror', e => consoleErrors.push(`layouts phone: ${e}`));
    await pp.goto(`${BASE}/calc/`); await pp.waitForSelector('textarea[data-side="A"]');
    await pp.fill('textarea[data-side="A"]', SW_LIST); await pp.tap('button[data-action="parse"][data-side="A"]');
    await pp.fill('textarea[data-side="B"]', ORK_LIST); await pp.tap('button[data-action="parse"][data-side="B"]');
    await pp.tap('button[data-action="view"][data-value="board"]');
    await pp.waitForSelector('#board-lay-pick');
    await pp.tap('#board-lay-pick');
    const fitP = await pp.evaluate(() => ({ sx: document.documentElement.scrollWidth, vw: innerWidth, btn: Math.min(...[...document.querySelectorAll('#board-lay-picker .lay-btn')].map(b => b.getBoundingClientRect().height)) }));
    check('phone: the picker fits the screen (nothing wider) and every map is a big enough target (44 px or more)', fitP.sx <= fitP.vw + 1 && fitP.btn >= 44, JSON.stringify(fitP));
    await pp.locator('#board-lay-bar').screenshot({ path: join(SHOTS, 'calc_195_layouts_phone.png') });
    await yph.close();
  }
  // --- 📜 Rules (1.203.0): the army's rules on one crib sheet, a tool at the top like Intel
  if (sec(15)) {
    for (const [nm, opts] of [['desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, hasTouch: true }], ['phone', devices['Pixel 7']]]) {
      const cctx = await browser.newContext(opts);
      const cp = await cctx.newPage();
      cp.on('pageerror', e => consoleErrors.push(`rules ${nm}: ${e}`));
      cp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`rules ${nm}: ${m.text()}`); });
      await cp.goto(`${BASE}/calc/`); await cp.waitForSelector('textarea[data-side="A"]');
      await cp.fill('textarea[data-side="A"]', readFileSync(join(here, '..', 'fixtures', 'nr-custodes-1995.txt'), 'utf8')); await cp.tap('button[data-action="parse"][data-side="A"]');
      await cp.fill('textarea[data-side="B"]', ORK_LIST); await cp.tap('button[data-action="parse"][data-side="B"]');
      check(`${nm}: 📜 Rules is the first tool at the top`, (await cp.locator('#tools .tool-btn').first().getAttribute('id')) === 'tool-rules');
      await cp.tap('#tool-rules');
      await cp.waitForSelector('#crib-sheet');
      const crib = await cp.evaluate(() => ({
        side: document.querySelector('#rules-head .seg button.on, #rules-head .seg button[aria-pressed="true"]')?.textContent ?? '',
        blocks: [...document.querySelectorAll('[data-crib-block]')].map(e => e.dataset.cribBlock + (e.classList.contains('fav') ? '*' : '')),
        phases: [...document.querySelectorAll('[data-crib="strats"] [data-crib-phase]')].map(e => e.dataset.cribPhase),
        enh: document.querySelectorAll('[data-crib="enhancements"] .crib-card').length, units: document.querySelectorAll('.crib-unit').length,
        core: document.querySelector('#crib-core')?.open, w: document.documentElement.scrollWidth, vw: innerWidth,
      }));
      check(`${nm}: my army (Custodes): the six ka’tah as cards, Dacatarai starred (Dread Host’s favoured), then detachment rules, enhancements, stratagems by phase and the units`,
        /Custodes/.test(crib.side) && crib.blocks.join() === 'CONSERVAI,CALISTUS,SALVUS,DACATARAI*,KAPTARIS,RENDAX' && crib.phases.join() === 'command,movement,shooting,charge,fight' && crib.enh === 2 && crib.units >= 6 && crib.core === false && crib.w <= crib.vw + 1, JSON.stringify(crib));
      await cp.screenshot({ path: join(SHOTS, `calc_203_rules_${nm}.png`) });
      // 1.205.0: each unit's stat line as labelled boxes and its weapon profiles, ranged then melee
      const tr = cp.locator('.crib-unit[data-crib-unit="Trajann Valoris"]');
      const unitTabs = await tr.evaluate((u) => ({
        head: [...u.querySelectorAll('.crib-stat th')].map(t => t.textContent).join(),
        vals: [...u.querySelectorAll('.crib-stat td')].map(t => t.textContent).join(),
        wpn: [...u.querySelectorAll('.crib-wpn tr[data-crib-weapon]')].map(r => [...r.cells].map(c => c.childNodes[0].textContent.trim()).join('|')),
        wide: u.scrollWidth <= u.clientWidth + 1,
      }));
      check(`${nm}: 📜 Rules: Trajann's stat line in boxes (M T Sv Inv W Ld OC) and both weapon profiles`,
        unitTabs.head === 'M,T,Sv,Inv,W,Ld,OC' && unitTabs.vals === '8",7,2+,4++,10,5+,2' && /^Eagle.s Scream\|24"\|2\|2\+\|6\|-2\|2$/.test(unitTabs.wpn[0]) && /^Watcher.s Axe\|Melee\|6\|2\+\|12\|-3\|4$/.test(unitTabs.wpn[1]) && unitTabs.wide, JSON.stringify(unitTabs));
      await tr.scrollIntoViewIfNeeded();
      await tr.screenshot({ path: join(SHOTS, `calc_205_rules_unit_${nm}.png`) });
      await cp.locator('#crib-jump button[data-to="crib-core"]').tap();
      const inView = await cp.waitForFunction(() => { const d = document.getElementById('crib-core'), r = d.getBoundingClientRect(); return d.open && r.top < innerHeight && r.bottom > 0; }, null, { timeout: 4000 }).then(() => true, () => false);
      check(`${nm}: the jump row opens the core stratagems and brings them into view`, inView, JSON.stringify(await cp.evaluate(() => { const d = document.getElementById('crib-core'), r = d.getBoundingClientRect(); return { open: d.open, top: r.top, bottom: r.bottom, vh: innerHeight, y: scrollY }; })));
      await cp.tap('#rules-head button[data-value="B"]');
      await cp.waitForSelector('#crib-sheet');
      check(`${nm}: B: the Orks' sheet`, /Orks/.test(await cp.textContent('.crib-title')) && (await cp.locator('[data-crib-block="DACATARAI"]').count()) === 0);
      await cp.tap('#tool-close');
      check(`${nm}: ✕ Back: the step it was opened over`, await cp.evaluate(() => window.__calc.state.view !== 'rules'));
      await cctx.close();
    }
  }
  // --- 1.206.0: a single model the Board says cannot see the target opens the Attack tab at 0 weapons; + must still
  // add one (it was held at 0 by "models in range" 0/1, and that stepper was hidden for one-model units)
  if (sec(6)) {
    const actx = await browser.newContext({ viewport: { width: 1000, height: 1300 }, hasTouch: true });
    const ap = await actx.newPage();
    ap.on('pageerror', e => consoleErrors.push(`one-model count: ${e}`));
    ap.on('console', m => { if (m.type() === 'error') consoleErrors.push(`one-model count: ${m.text()}`); });
    ap.on('dialog', d => d.accept());
    await ap.goto(`${BASE}/calc/`); await ap.waitForSelector('textarea[data-side="A"]');
    await ap.fill('textarea[data-side="A"]', readFileSync(join(here, '..', 'fixtures', 'nr-custodes-1995.txt'), 'utf8')); await ap.tap('button[data-action="parse"][data-side="A"]');
    await ap.fill('textarea[data-side="B"]', ORK_LIST); await ap.tap('button[data-action="parse"][data-side="B"]');
    await ap.evaluate(([k, v]) => localStorage.setItem(k, v), [FOLDS_KEY, FOLDS_OPEN]);
    await ap.tap('button[data-action="view"][data-value="board"]'); await ap.waitForSelector('#board-place-all-A');
    for (const X of ['A', 'B']) { await ap.tap(`#board-place-all-${X}`); await ap.waitForTimeout(300); }
    const tel = await ap.evaluate(() => [...document.querySelectorAll('[data-action="board-pick"]')].find(e => /Telemon/.test(e.textContent))?.dataset.tk);
    await ap.tap(`[data-action="board-pick"][data-tk="${tel}"]`);
    await ap.tap('[data-action="board-pick"][data-tk="B:u2"]');
    await ap.waitForSelector('#board-sight');
    const blocked = await ap.getAttribute('#board-sight', 'data-verdict');
    await ap.tap('#board-pair button[data-action="board-attack"][data-phase="shooting"]');
    const card = ap.locator('[data-attacker]').first();
    await card.locator('button[data-action="count"]').first().waitFor();
    const val = () => card.locator('.weapon').first().locator('.val').textContent();
    const v0 = await val();
    await card.locator('button[data-action="count"][data-delta="1"]').first().tap();
    await settle(ap);
    const v1 = await val();
    const fired = await ap.evaluate(() => window.__calc.scenario().attackers[0].weapons.map(w => [w.name, w.count]));
    const rangeVal = await card.locator('button[data-action="inrange"]').count();
    check('a one-model unit the Board says cannot see the target: + on a weapon takes it from 0/1 to 1/1 and it fires; "Models in range" shows so it can be put back',
      blocked === 'blocked' && v0 === '0/1' && v1 === '1/1' && fired.some(([n, c]) => /Spiculus/.test(n) && c === 1) && rangeVal === 2, JSON.stringify({ blocked, v0, v1, fired, rangeVal }));
    await card.locator('.weapon').first().scrollIntoViewIfNeeded();
    await ap.screenshot({ path: join(SHOTS, 'calc_206_one_model_count.png') });
    await actx.close();
  }
  // --- Wounds left on a one-model attacker (1.212.0): below starting / half strength and Damaged follow from it, and
  // with them the Might of the Moritoi re-rolls (the default list A is Custodes with that detachment)
  if (sec(12)) {
    const wctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
    const wp = await wctx.newPage();
    wp.on('pageerror', e => consoleErrors.push(`wounds: ${e}`));
    wp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`wounds: ${m.text()}`); });
    await wp.goto(`${BASE}/calc/`); await wp.waitForSelector('textarea[data-side="B"]');
    await wp.fill('textarea[data-side="B"]', ORK_LIST); await wp.click('button[data-action="parse"][data-side="B"]');
    await wp.click('#tool-attack');
    await wp.click('button[data-action="open-add"]'); await wp.click('.pick:has-text("Telemon Heavy Dreadnought (1)")');
    { const sel = wp.locator('select[data-input="target"]'); const v = await sel.evaluate(x => [...x.options].map(o => o.value).find(Boolean)); await sel.selectOption(v); }
    const at = () => wp.locator('[data-attacker]').last();
    const state = async () => {
      const chips = await at().locator('button[data-action="arule"], button[data-action="amod-toggle"]').evaluateAll(bs => bs.map(b => [b.textContent.trim().replace(/\s+/g, ' '), b.getAttribute('aria-pressed') === 'true']));
      const on = (re) => chips.some(([t, o]) => re.test(t) && o);
      const mods = await wp.evaluate(() => window.__calc.scenario()?.attackers.at(-1)?.mods ?? null);
      return { sum: (await at().locator('details[data-details="atk-losses"] > summary').textContent()).trim(), start: on(/Re-roll hit 1s · Moritoi/), half: on(/Re-roll hit 1s, Re-roll wound 1s · Moritoi/), damaged: on(/^Damaged/), mods };
    };
    const s0 = await state();
    check('1.212.0 wounds left: a Telemon at full wounds has neither Moritoi re-roll nor Damaged on', /^Wounds left$/.test(s0.sum) && !s0.start && !s0.half && !s0.damaged && !s0.mods?.rerollHits, JSON.stringify(s0));
    await at().locator('details[data-details="atk-losses"] > summary').click();
    const minus = () => at().locator('button[data-field="woundsLeftFirst"][data-delta="-1"]');
    check('…the Wounds left stepper is under its weapons (14 wounds)', (await minus().count()) === 1 && /14\/14/.test(await at().locator('details[data-details="atk-losses"]').textContent()));
    await minus().click();
    await wp.waitForFunction(() => /13\/14/.test(document.querySelector('[data-attacker]:last-of-type details[data-details="atk-losses"] > summary')?.textContent ?? ''));
    const s1 = await state();
    check('…one wound lost: below starting strength, re-roll hit 1s (Moritoi) on by itself',
      /13\/14 · below starting strength/.test(s1.sum) && s1.start && !s1.half && !s1.damaged && s1.mods?.rerollHits === 'ones' && !s1.mods?.rerollWounds, JSON.stringify(s1));
    for (let i = 0; i < 7; i++) await minus().click();
    await wp.waitForFunction(() => /6\/14/.test(document.querySelector('[data-attacker]:last-of-type details[data-details="atk-losses"] > summary')?.textContent ?? ''));
    const s2 = await state();
    check('…6 of 14 left: below half-strength, re-roll hit and wound 1s, not yet Damaged',
      /below half/.test(s2.sum) && s2.half && !s2.damaged && s2.mods?.rerollHits === 'ones' && s2.mods?.rerollWounds === 'ones' && !s2.mods?.damaged, JSON.stringify(s2));
    await minus().click();
    await wp.waitForFunction(() => /5\/14/.test(document.querySelector('[data-attacker]:last-of-type details[data-details="atk-losses"] > summary')?.textContent ?? ''));
    const s3 = await state();
    check('…5 left: Damaged (−1 to hit) on by itself as well', s3.damaged && s3.half && s3.mods?.damaged === true, JSON.stringify(s3));
    await at().locator('details[data-details="atk-losses"]').scrollIntoViewIfNeeded();
    await at().screenshot({ path: join(SHOTS, 'calc_212_wounds_left.png') });
    await at().locator('button[data-action="loss-reset"]').click();
    const s4 = await state();
    check('…Back to full strength: all of it off again', !s4.start && !s4.half && !s4.damaged && !s4.mods?.rerollHits, JSON.stringify(s4));
    await wctx.close();
  }

  // --- 🏆 Score (1.220.0): a one-page tracker of both players (VP, CP, secondary cards with their text), the same game
  // record as Play, kept through a reload
  if (sec(12)) {
    const sctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`score: ${e}`));
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`score: ${m.text()}`); });
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('textarea[data-side="B"]');
    check('Score: the 🏆 tool is there and open before any list is read', await sp.locator('#tool-score').isEnabled());
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.click('button[data-action="parse"][data-side="B"]');
    await sp.click('#tool-score'); await sp.waitForSelector('#score-view');
    const num = async (sel) => Number((await sp.locator(sel).textContent()).replace(/\D+/g, ''));
    check('…both players side by side, each with VP and CP', await sp.locator('[data-score-side="A"]').count() === 1 && await sp.locator('[data-score-side="B"]').count() === 1 && await num('#sc-total-A') === 10 && await num('#sc-cp-A') === 1, `${await num('#sc-total-A')} ${await num('#sc-cp-A')}`);
    // (1.223.0) the primary from both Force Dispositions, as a checklist of the card's lines for this turn
    await sp.selectOption('#sc-disp-A', 'take-and-hold'); await sp.selectOption('#sc-disp-B', 'priority-assets');
    check('…Take and Hold vs Priority Assets: A\'s primary is Inescapable Dominion', (await sp.textContent('#sc-primary-A')).trim() === 'Inescapable Dominion', await sp.textContent('#sc-primary-A'));
    check('…round 1, A\'s turn: the one line that scores then (4 VP for 3+ objectives); nothing for B', /4 VP if you control 3 or more objectives/.test(await sp.locator('#sc-prim-list-A').innerText()) && await sp.locator('#sc-prim-list-A [data-action="mission-sc-prim"]').count() === 1 && await sp.locator('#sc-prim-none-B').count() === 1);
    await sp.click('[data-sc-prim="A:0"]');
    check('…ticked: +4 primary (A 14 VP)', /14/.test(await sp.textContent('#sc-total-A')) && await sp.getAttribute('[data-sc-prim="A:0"]', 'aria-pressed') === 'true');
    await sp.click('[data-sc-prim="A:0"]');
    check('…tapped again: off (A 10 VP)', /10/.test(await sp.textContent('#sc-total-A')));
    await sp.selectOption('#sc-draw-A', 'assassination');
    await sp.selectOption('#sc-draw-A', 'behind-enemy-lines');
    await sp.selectOption('#sc-draw-B', 'no-prisoners');
    check('…a card drawn shows in the hand with a button for each VP it can pay', await sp.locator('[data-sc-card="A:assassination"] button[data-do="scored"]').count() >= 1 && await sp.locator('[data-sc-card="B:no-prisoners"]').count() === 1);
    await sp.click('[data-action="mission-sc-info"][data-side="B"][data-id="no-prisoners"]');
    check('…a tap on the name shows the card text (the opponent\'s card too)', await sp.locator('[data-sc-text="B:no-prisoners"] [data-cardface="no-prisoners"]').count() === 1);
    await sp.click('[data-sc-card="A:assassination"] button[data-do="scored"][data-vp="5"]');
    await sp.click('details[data-details="mission-sc-other-A"] > summary');
    await sp.click('[data-score-side="A"] button[data-k="primary"][data-delta="3"]');
    await sp.click('[data-score-side="B"] button[data-action="mission-cp"][data-delta="-1"]');
    check('…+5 on the card and +3 primary: A has 18 VP (10 Battle Ready)', await num('#sc-total-A') === 18, String(await num('#sc-total-A')));
    check('…the scored card is listed with its round and VP', /R1\s*Assassination\s*\+5/.test(await sp.locator('#sc-scored-A').innerText()), await sp.locator('#sc-scored-A').innerText());
    check('…and the round-1 row of the table names it', /Assassination 5/.test(await sp.locator('#sc-rounds tr[data-sc-round="1"]').innerText()));
    await sp.click('#sc-turn-done');
    check('…Turn done: 1CP each (A 2, B 1) and B\'s turn', await num('#sc-cp-A') === 2 && await num('#sc-cp-B') === 1 && await sp.locator('[data-score-side="B"].sc-turn').count() === 1, `${await num('#sc-cp-A')} ${await num('#sc-cp-B')}`);
    check('…round 1 over for A: B\'s turn, nothing on A\'s card scores now', await sp.locator('#sc-prim-none-A').count() === 1);
    await sp.click('details#sc-cplog > summary');
    check('…the CP log has the spend and the Command phase CP', /spent\s*-1/.test(await sp.locator('#sc-cplog').innerText()) && /Command phase\s*\+1/.test(await sp.locator('#sc-cplog').innerText()));
    await sp.locator('#sc-head').scrollIntoViewIfNeeded();
    await sp.screenshot({ path: join(SHOTS, 'calc_220_score.png'), fullPage: false });
    // the same record as Play
    const tot = await sp.evaluate(() => { const g = window.__calc?.state?.mission?.game ?? JSON.parse(localStorage.getItem('w40k_calc_mission_v1')).game; return { pA: g.A.primary, sA: g.A.secondary, cpB: g.B.cp, log: (g.cardLog ?? []).length }; });
    check('…kept in the game record Play uses (primary 3, secondary 5, B 1CP, one card logged)', tot.pA === 3 && tot.sA === 5 && tot.cpB === 1 && tot.log === 1, JSON.stringify(tot));
    await sp.reload(); await sp.waitForSelector('#tool-score');
    if (!(await sp.locator('#score-view').count())) await sp.click('#tool-score');
    await sp.waitForSelector('#score-view');
    check('…through a reload: still A 18 VP and B 1CP', await num('#sc-total-A') === 18 && await num('#sc-cp-B') === 1);
    // Fixed: pick two cards, a Fixed card pays at most 20
    await sp.click('[data-score-side="B"] [data-action="mission-mode"][data-value="fixed"]');
    await sp.click('[data-score-side="B"] [data-action="mission-fixed"][data-id="assassination"]');
    await sp.click('[data-score-side="B"] [data-action="mission-fixed"][data-id="bring-it-down"]');
    for (let i = 0; i < 6; i++) { const b = sp.locator('[data-sc-card="B:bring-it-down"] button[data-vp="4"]'); if (await b.isEnabled()) await b.click(); }
    check('…Fixed: a card stops at 20 VP', /20\/20/.test(await sp.locator('[data-sc-fixed-vp="B:bring-it-down"]').textContent()) && await sp.locator('[data-sc-card="B:bring-it-down"] button[data-vp="4"]').isDisabled());
    await sp.click('#sc-turn-done');
    await sp.click('[data-sc-prim="A:1"]'); await sp.click('[data-sc-prim="A:2"]');
    check('…round 2, A\'s Command phase lines: 5 VP for 2+ objectives and 4 VP for more than the opponent: A 27 VP', /27/.test(await sp.textContent('#sc-total-A')) && /Command phase/.test(await sp.locator('#sc-prim-list-A').innerText()), await sp.textContent('#sc-total-A'));
    await sp.locator('#sc-primary-A').scrollIntoViewIfNeeded();
    await sp.screenshot({ path: join(SHOTS, 'calc_223_score_primary.png'), fullPage: false });
    await sp.click('#sc-undo');
    check('…Undo takes the last line back (A 23 VP)', /23/.test(await sp.textContent('#sc-total-A')));
    await sp.click('[data-sc-prim="A:2"]');
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('#tab-play');
    await sp.click('#tab-play');
    const playA = await sp.evaluate(() => document.querySelector('#play-total-A')?.textContent ?? document.querySelector('[data-gb="A"] .n')?.textContent ?? null);
    check('…Play shows the same A total (27)', Number(playA) === 27, String(playA));
    await sctx.close();
  }

  // --- 👁 Sight (1.200.0): any one model on the board, what it can see; a tap on it again lets it go
  if (sec(25)) {
    const sctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, hasTouch: true });
    const sp = await sctx.newPage();
    sp.on('pageerror', e => consoleErrors.push(`sight: ${e}`));
    sp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`sight: ${m.text()}`); });
    await sp.goto(`${BASE}/calc/`); await sp.waitForSelector('textarea[data-side="A"]');
    await sp.fill('textarea[data-side="A"]', SW_LIST); await sp.tap('button[data-action="parse"][data-side="A"]');
    await sp.fill('textarea[data-side="B"]', ORK_LIST); await sp.tap('button[data-action="parse"][data-side="B"]');
    await sp.tap('button[data-action="view"][data-value="board"]');
    await sp.waitForSelector('#board-svg');
    await sp.tap('#board-place-all-A'); await sp.tap('#board-place-all-B');
    const sScreen = (x, y) => sp.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(document.getElementById('board-rot').getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
    const sTok = (tk) => sp.evaluate((k) => window.__calc.board().tokens.find(t => t.tk === k), tk);
    // Turn 1: a unit moved into the open middle of the table (in Move mode)
    await sp.tap('button[data-action="board-step-add"]');
    await intoView(sp.locator('#board-host'));
    const mover = await sp.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('A:')));
    { const p0 = await sScreen(mover.x, mover.y), p1 = await sScreen(30, 32); await sp.mouse.move(p0.x, p0.y); await sp.mouse.down(); for (let k = 1; k <= 8; k++) await sp.mouse.move(p0.x + (p1.x - p0.x) * k / 8, p0.y + (p1.y - p0.y) * k / 8); await sp.mouse.up(); }
    const moved = await sTok(mover.tk);
    check('Sight setup: a unit dragged into the middle on Turn 1', Math.abs(moved.x - 30) < 0.6 && Math.abs(moved.y - 32) < 0.6, JSON.stringify(moved));
    check('👁 Sight under the map, off by default', (await sp.locator('#board-sight-chip').count()) === 1 && (await sp.getAttribute('#board-sight-chip', 'aria-pressed')) === 'false');
    await sp.tap('#board-sight-chip');
    check('👁 Sight on: pressed, and it asks for a model', (await sp.getAttribute('#board-sight-chip', 'aria-pressed')) === 'true' && /Tap a model/.test(await sp.textContent('#board-sight-info')));
    { const q = await sScreen(moved.x, moved.y); await sp.mouse.click(q.x, q.y); }
    await sp.waitForSelector('#sight-layer');
    const lay = await sp.evaluate(() => { const g = document.getElementById('sight-layer'); return { tk: g.dataset.tk, seen: +g.dataset.seen, total: +g.dataset.total, lines: g.querySelectorAll('line[data-sight]').length, none: g.querySelectorAll('[data-sight="none"]').length, shade: +document.getElementById('sight-shade').dataset.seen }; });
    const info = (await sp.textContent('#board-sight-info')).replace(/\s+/g, ' ');
    check('a tap on a model: a line to each enemy model it sees, a grey ring on the rest, its view shaded, and the count per unit',
      lay.tk === mover.tk && lay.total > 20 && lay.seen > 0 && lay.lines === lay.seen && lay.none === lay.total - lay.seen && lay.shade > 0 && new RegExp(`sees ${lay.seen} of ${lay.total} enemy models`).test(info), JSON.stringify({ lay, info: info.slice(0, 200) }));
    check('…and the tap did not move the unit', JSON.stringify(await sTok(mover.tk)) === JSON.stringify(moved));
    // 1.204.0: the fine edge (1/8") follows the 1" squares, without another tap
    await sp.waitForFunction(() => document.getElementById('sight-shade')?.dataset.fine === '1', null, { timeout: 8000 });
    const fine = await sp.evaluate(() => { const g = document.getElementById('sight-shade'); const im = g.querySelector('image[data-sight-img]'); return { step: +g.dataset.step, seen: +g.dataset.seen, img: im?.dataset.sightImg, w: +im?.getAttribute('width') }; });
    check('1.204.0 Sight: the shading is worked out to 1/8" at its edge a moment later, drawn as one picture of 352 × 480 squares',
      fine.step === 0.125 && fine.seen > 640 && fine.img === '352x480' && fine.w === 44, JSON.stringify(fine));
    const lines = await sp.evaluate(() => [...document.querySelectorAll('#sight-layer line[data-sight]')].map(l => ['x1', 'y1', 'x2', 'y2'].map(a => +l.getAttribute(a))));
    const toks = await sp.evaluate(() => window.__calc.board().tokens);
    const ring = await sp.evaluate(() => { const c = [...document.querySelectorAll('#sight-layer circle')].pop(); return [+c.getAttribute('cx'), +c.getAttribute('cy')]; });
    check('1.204.0 Sight: each line is a clear line found: from the base of the model picked to a unit of the other army',
      lines.length === lay.seen && lines.every(([x1, y1, x2, y2]) => Math.hypot(x1 - ring[0], y1 - ring[1]) < 0.75 && toks.some(t => !t.tk.startsWith('A:') && Math.hypot(t.x - x2, t.y - y2) < 6)), JSON.stringify({ ring, lines: lines.slice(0, 3) }));
    const nm = (await sp.textContent('#board-sight-info')).match(/model (\d+) of (\d+)/);
    if (nm && +nm[2] > 1) {
      const k0 = +nm[1], k1 = k0 % +nm[2] + 1;
      await sp.tap('#board-sight-next');
      await sp.waitForFunction((k) => document.getElementById('sight-layer')?.dataset.i === String(k - 1), k1);
      check('1.204.0 Sight: ▶ steps to the next model of the unit (◀ back), one at a time',
        new RegExp(`model ${k1} of`).test(await sp.textContent('#board-sight-info')) && (await sp.locator('#sight-layer').count()) === 1, nm[0]);
      await sp.waitForFunction(() => document.getElementById('sight-shade')?.dataset.fine === '1', null, { timeout: 8000 });
      { const a = await sp.locator('#board-host').boundingBox(), z = await sp.locator('#board-sight-info').boundingBox(); await sp.screenshot({ path: join(SHOTS, 'calc_204_sight_fine.png'), clip: { x: a.x, y: Math.max(0, a.y), width: a.width, height: Math.min(900 - Math.max(0, a.y), z.y + z.height - a.y + 6) } }); }
      await sp.tap('#board-sight-prev');
      await sp.waitForFunction((k) => document.getElementById('sight-layer')?.dataset.i === String(k - 1), k0);
      check('…◀ back to the one tapped', new RegExp(`model ${k0} of`).test(await sp.textContent('#board-sight-info')));
    } else check('1.204.0 Sight: the unit picked has more than one model to step through', false, nm?.[0] ?? 'no "model k of n"');
    { const a = await sp.locator('#board-host').boundingBox(), z = await sp.locator('#board-sight-info').boundingBox(); await sp.screenshot({ path: join(SHOTS, 'calc_200_sight.png'), clip: { x: a.x, y: Math.max(0, a.y), width: a.width, height: Math.min(900 - Math.max(0, a.y), z.y + z.height - a.y + 6) } }); }
    // a model of the other army: it is the one looked from now (one at a time)
    const ork = await sp.evaluate(() => window.__calc.board().tokens.find(t => t.tk.startsWith('B:')));
    { const q = await sScreen(ork.x, ork.y); await sp.mouse.click(q.x, q.y); }
    check('a tap on another model (either army): that one instead, one at a time', (await sp.locator('#sight-layer').count()) === 1 && (await sp.getAttribute('#sight-layer', 'data-tk')) === ork.tk);
    { const q = await sScreen(ork.x, ork.y); await sp.mouse.click(q.x, q.y); }
    check('a tap on it again lets it go', (await sp.locator('#sight-layer').count()) === 0 && /Tap a model/.test(await sp.textContent('#board-sight-info')));
    await sp.tap('#board-sight-chip');
    check('👁 Sight off: back to moving units, nothing drawn', (await sp.getAttribute('#board-sight-chip', 'aria-pressed')) === 'false' && (await sp.locator('#sight-shade').count()) === 0 && (await sp.locator('#board-sight-info').count()) === 0);
    await sctx.close();
  }
  if (sec(40)) {
    const rctx = await browser.newContext({ ...devices['Pixel 7'] });
    const rp = await rctx.newPage();
    rp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`printed rules: ${m.text()}`); });
    rp.on('pageerror', e => consoleErrors.push(`printed rules: ${e}`));
    await rp.goto(`${BASE}/calc/`);
    await rp.waitForSelector('textarea[data-side="A"]');
    const KANZ = 'Kanz (500 points)\n\nOrks\nWar Horde (1 Detachment Point)\nTake and Hold\nIncursion (1000 points)\n\nOTHER DATASHEETS\n\nKilla Kans (125 points)\n  • 3x Killa Kan\n    • 3x Kan klaw\n      3x Big shoota\n\nBattlewagon (160 points)\n  • 1x Big shoota\n    1x Deff rolla\n    1x Kannon\n';
    await rp.fill('textarea[data-side="A"]', KANZ); await rp.tap('button[data-action="parse"][data-side="A"]');
    await rp.fill('textarea[data-side="B"]', ORK_LIST); await rp.tap('button[data-action="parse"][data-side="B"]');
    const rtxt = (sel) => rp.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim());
    check('the footer says which datasheets are read as printed, and from when', /as printed: Wahapedia export of \d+ \w+ 2026, for 9\d\d datasheets/.test(await rtxt('#data-printed')), await rtxt('#data-printed'));
    await rp.tap('button[data-action="view"][data-value="attack"]');
    const done = () => rp.waitForFunction(() => { const s = window.__calc?.state; return s && !s.busy && s.result; }, null, { timeout: 30000 });
    const target = async (re) => { const v = await rp.$eval('select[data-input="target"]', (sel, src) => [...sel.options].find(o => new RegExp(src).test(o.textContent))?.value, re.source); await rp.selectOption('select[data-input="target"]', v); };
    const add = async (name) => { await rp.tap('button[data-action="open-add"]'); await rp.tap(`.pick:has-text("${name}")`); await done(); };
    const card = () => rp.locator('[data-attacker]').last();
    const spt = () => card().locator('button[data-action="arule"]', { hasText: 'Spiteful Power Trip' });
    // the ability as printed, and its condition read from the target's Toughness
    await target(/Boyz/);
    await add('Killa Kans');
    check('an ability is shown with its printed text (Spiteful Power Trip)', (await spt().getAttribute('title')) === 'This unit’s attacks that target a unit that has no models with a T of 7+ have +1 to hit rolls.', await spt().getAttribute('title'));
    check('"no models with a T of 7+": on against Boyz (T5)', (await spt().getAttribute('aria-pressed')) === 'true');
    const wBoyz = await rp.evaluate(() => window.__calc.state.result.steps.hits);
    check('no core ability among the attack rules (Deadly Demise has its own place in the turn chain)', (await card().locator('button[data-action="arule"]', { hasText: 'Deadly Demise' }).count()) === 0);
    await intoView(card());
    await rp.screenshot({ path: join(SHOTS, 'calc_180_printed_rule_on.png') });
    await target(/Battlewagon/); await done();
    check('... and off against a Battlewagon (T10), with the reason on the chip', (await spt().getAttribute('aria-pressed')) === 'false' && /target T below 7/.test(await spt().textContent()), await spt().textContent());
    await intoView(card());
    await rp.screenshot({ path: join(SHOTS, 'calc_180_printed_rule_off.png') });
    check('the hits against Boyz had the +1 (3 big shootas, BS5+ with +1: more than 3 hits of 9 shots on average)', wBoyz > 3.5, String(wBoyz));
    // a defence "against ranged attacks": the target's Mobile Fortress counts in the Shooting phase, not in the Fight phase
    const mf = () => rp.locator('button[data-action="rule"]', { hasText: 'Mobile Fortress' });
    check('the target’s printed defence is on in the Shooting phase (Mobile Fortress: ranged attacks have -1 D)', (await mf().getAttribute('aria-pressed')) === 'true' && !/\bdim\b/.test(await mf().getAttribute('class')) && (await mf().getAttribute('title')) === 'Ranged attacks that target this unit have -1 D.', `${await mf().getAttribute('class')} | ${await mf().getAttribute('title')}`);
    await rp.tap('button[data-action="phase"][data-value="fight"]');
    await rp.waitForFunction(() => window.__calc?.state?.phase === 'fight');
    await target(/Battlewagon/);     // (each phase keeps its own target)
    await rp.waitForSelector('button[data-action="rule"]');
    check('... and greyed out in the Fight phase', /\bdim\b/.test(await mf().getAttribute('class')), await mf().getAttribute('class'));
    await rp.tap('button[data-action="phase"][data-value="shooting"]');
    await rp.waitForFunction(() => window.__calc?.state?.phase === 'shooting');
    // close-quarters shooting by a VEHICLE (10.06)
    await target(/Meganobz/);
    await card().locator('button[data-action="remove"]').tap();        // the Killa Kans leave: the Battlewagon shoots alone
    await rp.waitForFunction(() => document.querySelectorAll('[data-attacker]').length === 0);
    await add('Battlewagon');
    await card().locator('button[data-action="shooting-type"][data-value="cq"]').tap(); await done();
    const cqRow = card().locator('[data-cq-target]');
    check('an engaged VEHICLE that shoots: the rule (10.06) and the choice of target are shown', (await cqRow.count()) === 1 && /10\.06/.test(await cqRow.textContent()) && /−1 to hit/.test(await cqRow.textContent()), (await cqRow.count()) ? await cqRow.textContent() : 'no row');
    const blocked = () => card().locator('.weapon[data-row]').evaluateAll(els => els.map(e => `${e.querySelector('.wname').textContent.trim()}: ${e.querySelector('.tag.warn')?.textContent.trim() ?? 'shoots'}`));
    const own = await blocked();
    check('at the unit it is engaged with: its Blast weapon is out', own.some(t => /Frag.*Blast weapons cannot target a unit this unit is engaged with/.test(t)), own.join(' | '));
    const own106 = await rp.evaluate(() => { const st = window.__calc.state.result.steps; return st.hits / st.attacks; });
    check('its other weapons hit on 6s there: BS5+ with -1 to hit (10.06)', Math.abs(own106 - 1 / 6) < 0.03, String(own106));
    await intoView(cqRow);
    await rp.screenshot({ path: join(SHOTS, 'calc_180_cq_target.png') });
    await cqRow.locator('button[data-action="cq-target"][data-value="other"]').tap(); await done();
    const oth = await blocked();
    check('at another unit: every weapon may shoot, all at -1 to hit', oth.every(t => !/Blast weapons cannot/.test(t)), oth.join(' | '));
    const oth106 = await rp.evaluate(() => { const st = window.__calc.state.result.steps; return st.hits / st.attacks; });
    check('... and at another unit too (no close-quarters weapon is spared)', Math.abs(oth106 - 1 / 6) < 0.03, String(oth106));
    await rctx.close();
  }

  // --- 1.222.0: event lists in the layouts players post (checked against all 127 lists of a BCP event). Each of these
  // was "could not read this list", or lost units, points or its disposition. Written for the test, not players' lists.
  if (sec(8)) {
    const fctx = await browser.newContext({ ...devices['Pixel 7'] });
    const fp = await fctx.newPage();
    fp.on('console', m => { if (m.type() === 'error') consoleErrors.push(`event formats: ${m.text()}`); });
    fp.on('pageerror', e => consoleErrors.push(`event formats: ${e}`));
    await fp.goto(`${BASE}/calc/`);
    await fp.waitForSelector('textarea[data-side="A"]');
    await fp.fill('textarea[data-side="A"]', ORK_LIST); await fp.tap('button[data-action="parse"][data-side="A"]');
    await fp.tap('button[data-action="view"][data-value="armies"]');
    await fp.locator('#event-card > summary').tap();
    const WE = 'Officer its stock\nWorld Eaters · Berzerker Warband · Vessels of Wrath\nMission: Purge the Foe\n1025/2000 pts\n\nATTACHED UNIT A [295 pts]\n  Khârn the Betrayer [115 pts]\n    Plasma pistol + Gorechild\n  Khorne Berzerkers [180 pts] (10 models)\n    8× Chainblade / 3× Plasma pistol\n\nEPIC HEROES [350 pts]\n  Angron [350 pts] - Warlord\n\nLEADERS & CHARACTERS [140 pts]\n  Lord on Juggernaut [140 pts]\n    Enhancement: Berzerker Glaive (+35 pts)\n\nVEHICLES, MONSTERS [240 pts]\n  Helbrute A [120 pts]\n  Helbrute B [120 pts]\n';
    const DG = 'Plague list (945 Points)\n\nDeath Guard\nParagons of Putrescence and Shamblerot Vectorium (3 Detachment Points)\nPriority Assets\nStrike Force (2,000 Points)\n\nCHARACTERS\n\nMortarion (390 pts): Warlord, Lantern, Rotwind, Silence\n\nMalignant Plaguecaster (85 pts): Bolt pistol, Corrupted staff, Plague Wind\n  Enhancement: Sorrowsyphon (+10 pts)\n\nOTHER UNITS\n\n20x Poxwalkers (140 pts): 20 with Improvised weapons\n1x Defiler (330 pts): Hades battle cannon, Shearing claws\n';
    const LF = '+++++++++++++++++++++++++++++++\nList Name: Terminators\nFactions Used: Heretic Astartes\nArmy Points: 930\nDisposition: Reconnaissance\nDetachment(s): Cabal of Chaos, Fellhammer Siege-host\n+++++++++++++++++++++++++++++++\n\nATTACHED UNITS:\nSorcerer in Terminator Armour + Chaos Terminator Squad (485 pts)\n  Sorcerer in Terminator Armour (95 pts)\n    • Force weapon\n  Chaos Terminator Squad (390 pts)\n    • 10x Chaos Terminator\n\nCHARACTERS:\nHeretic Astartes Daemon Prince (170 pts)\n\nBATTLELINE:\nCultist Mob (50 pts)\n\nOTHER DATASHEETS:\nChaos Bikers (75 pts)\nChaos Bikers (75 pts)\nChaos Rhino (75 pts)\n';
    await fp.fill('#event-paste', [WE, DG, LF].join('\n-----\n'));
    await fp.tap('button[data-action="event-add"]');
    await fp.waitForFunction(() => /3 lists added/.test(document.getElementById('event-msg')?.textContent ?? ''));
    const rows = await fp.$$eval('#event-roster [data-opp]', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    const row = (re) => rows.find(r => re.test(r)) ?? '';
    check('hand-written "[N pts]" list: World Eaters, Purge the Foe, every point (Helbrute A/B, the enhancement)', /World Eaters · Purge the Foe · 1025 pts/.test(row(/World Eaters/)) && !/could not read/.test(row(/World Eaters/)), rows.join(' | '));
    check('New Recruit lines under a GW app header: Death Guard, Priority Assets, Mortarion and all 945 pts', /Death Guard · Priority Assets · 945 pts/.test(row(/Death Guard/)), rows.join(' | '));
    check('ListForge with "A + B" groups: Reconnaissance (was Disruption), 930 pts (the group was counted twice)', /Chaos Space Marines · Reconnaissance · 930 pts/.test(row(/Chaos Space Marines/)), rows.join(' | '));
    const lib = await fp.evaluate(() => window.__calc.event().roster.map(r => [r.faction, r.disp, r.points, r.units, r.error ?? null]));
    check('no list in the roster failed to read', lib.length === 3 && lib.every(r => !r[4]), JSON.stringify(lib));
    await intoView(fp.locator('#event-roster'));
    await fp.screenshot({ path: join(SHOTS, 'calc_214_event_formats.png') });
    await fctx.close();
  }

  if (secTimes.length) secTimes.at(-1).t1 ??= Date.now();
  console.log(`  shard ${SHARD}/${SHARDS}: blocks ${secTimes.map(x => `#${x.no} ${Math.round((x.t1 - x.t0) / 1000)}s`).join(', ') || '-'}`);
  check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error('E2E error:', err);
} finally {
  server.kill();
  rmSync(dbDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
console.log(`screenshots: ${SHOTS}`);
process.exit(failures ? 1 : 0);
