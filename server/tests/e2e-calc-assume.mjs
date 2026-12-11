// End-to-end: the "Assume" setting (1.215.0). List "A" (Custodes, your army) against an Iron Hands list (army B).
// Their attacks default to "all abilities + best stratagem": the grid marks the cells worked out with a stratagem
// (S), a cell equals the engine on the same scenario with the same pick, Always-on makes them smaller, your own
// attacks count abilities but no stratagem, a cell opens on the Attack tab with the same stratagem, and the
// setting is kept on reload.
//
// Run: cd server && node tests/e2e-calc-assume.mjs   (screenshots to $CALC_SHOTS, default tests/screenshots/)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;
const E = await import('../public/calc/engine.mjs');
const { pickAssumed } = await import('../public/calc/assume.mjs');
const { resolveScenario } = await import('../public/calc/choose.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-calc-assume-'));
const SHOTS = process.env.CALC_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const IH = `Iron Hands (2,000 Points)

Space Marines
Iron Hands
Strike Force (2,000 Points)
Gladius Task Force

CHARACTERS

Captain (80 Points)
• Warlord
• 1x Master-crafted Heavy Bolt Rifle

BATTLELINE

Intercessor Squad (80 Points)
• 1x Intercessor Sergeant
  ◦ 1x Bolt Pistol
  ◦ 1x Bolt Rifle
• 4x Intercessor
  ◦ 4x Bolt Pistol
  ◦ 4x Bolt Rifle

OTHER DATASHEETS

Hellblaster Squad (110 Points)
• 1x Hellblaster Sergeant
  ◦ 1x Bolt Pistol
  ◦ 1x Plasma Incinerator
• 4x Hellblaster
  ◦ 4x Bolt Pistol
  ◦ 4x Plasma Incinerator

Ballistus Dreadnought (140 Points)
• 1x Armoured Feet
• 1x Ballistus Lascannon
• 1x Ballistus Missile Launcher
`;

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('relay server did not come up:\n' + serverLog);
}
const gridDone = (page) => page.waitForFunction(() => window.__calc.state.grid?.done, null, { timeout: 120000 });
const gridState = (page) => page.evaluate(() => {
  const g = window.__calc.state.grid;
  const cells = Object.entries(g.cells);
  return { total: g.total, n: cells.length, withStrat: cells.filter(([, c]) => c.strat).length, sum: cells.reduce((a, [, c]) => a + (c.meanWounds ?? 0), 0),
    marks: document.querySelectorAll('#grid-host .cell[data-strat]').length, assumed: document.getElementById('grid-assumed')?.textContent ?? '', side: g.side };
});

const PREINSTALLED = '/opt/pw-browsers/chromium';
try {
  await waitForServer();
  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs = [], logs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); else logs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(`${BASE}/calc/`);
  await page.waitForSelector('textarea[data-side="A"]', { timeout: 30000 });
  await page.waitForFunction(() => window.__calc?.state?.armies?.A?.name === 'A');
  await page.fill('textarea[data-side="B"]', IH);
  await page.tap('button[data-action="parse"][data-side="B"]');
  await page.waitForFunction(() => window.__calc.state.armies.B?.faction === 'Iron Hands');
  check('defaults: your attacks "abilities", theirs "max"', await page.evaluate(() => JSON.stringify(window.__calc.state.assume)) === '{"me":"abilities","opp":"max"}');

  // --- their attacks (army B): the grid with their best stratagem
  await page.tap('button[data-action="view"][data-value="attack"]');
  await page.waitForSelector('button[data-action="open-grid"]');
  if (await page.evaluate(() => window.__calc.state.side) !== 'B') await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  const gMax = await gridState(page);
  console.log(`  their attacks, max: ${gMax.n}/${gMax.total} cells, ${gMax.withStrat} with a stratagem, ${gMax.sum.toFixed(1)} wounds in all`);
  check('their grid: "All abilities + best stratagem"', gMax.side === 'B' && /best stratagem/.test(gMax.assumed), gMax.assumed);
  check('their grid: cells worked out with a stratagem, marked S', gMax.withStrat > 0 && gMax.marks === gMax.withStrat, JSON.stringify(gMax));
  // oracle: a cell = the engine on the same default scenario, with the same stratagem picked
  const oc = await page.evaluate(() => {
    const c = window.__calc, g = c.state.grid;
    const [key, cell] = Object.entries(g.cells).find(([, x]) => x.strat);
    const [ak, dk] = key.split('|');
    return { key, cell, sc: c.defaultScenario(c.atkArmy().units.find(u => u.key === ak), c.defArmy().units.find(u => u.key === dk)) };
  });
  const pick = pickAssumed(oc.sc, 2000);
  const oracle = E.simulate({ ...resolveScenario(pick.sc), trials: 2000 });
  check('a cell = the engine with the same stratagem picked', pick.strat?.id === oc.cell.strat?.id && Math.abs(oracle.meanWounds - oc.cell.meanWounds) < 1e-9,
    `${oc.key}: ${oc.cell.strat?.name} ${oc.cell.meanWounds} vs ${pick.strat?.name} ${oracle.meanWounds}`);
  const sCell = page.locator('#grid-host .cell[data-strat]').first();
  check('the S cell says which stratagem (title)', /with .+ \(\dCP\)/.test(await sCell.getAttribute('title') ?? ''), await sCell.getAttribute('title'));
  await page.screenshot({ path: join(SHOTS, 'calc_assume_1_their_grid_max.png') });

  // their attacks -> Always-on (the setting, from the grid): smaller, no S
  await page.locator('#grid-assume-more > summary').tap();
  await page.locator('#assume-grid button[data-action="assume-opp"][data-value="always"]').tap();
  await gridDone(page);
  const gAlw = await gridState(page);
  console.log(`  their attacks, always-on: ${gAlw.sum.toFixed(1)} wounds in all`);
  check('Always-on: no stratagem, less damage in all', gAlw.withStrat === 0 && gAlw.marks === 0 && gAlw.sum < gMax.sum && /Always-on/.test(gAlw.assumed), `${gAlw.sum} vs ${gMax.sum} ${gAlw.assumed}`);
  await page.screenshot({ path: join(SHOTS, 'calc_assume_2_their_grid_always.png') });
  await page.locator('#assume-grid button[data-action="assume-opp"][data-value="max"]').tap();
  await gridDone(page);

  // --- your attacks (army A): abilities, no stratagem
  await page.tap('.sheet button[data-action="close-sheet"]');
  await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  const gMe = await gridState(page);
  check('your grid: "All abilities", no stratagem', gMe.side === 'A' && /^All abilities$/.test(gMe.assumed.trim()) && gMe.withStrat === 0, JSON.stringify(gMe));
  await page.screenshot({ path: join(SHOTS, 'calc_assume_3_your_grid.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');

  // --- a cell of theirs opens on the Attack tab with the same stratagem
  await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  const cell = page.locator('#grid-host .cell[data-strat]').first();
  const want = await cell.getAttribute('data-strat');
  await cell.tap();
  await page.waitForFunction(() => window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
  const res = await page.evaluate(() => window.__calc.state.result.strat);
  check('the Attack tab assumes the same stratagem as the grid cell', res?.id === want, `${res?.id} vs ${want}`);
  check('opened from the grid: the card says every condition is assumed, with a way back to the chips', (await page.locator('[data-assume-sit] button[data-action="assume-sit-off"]').count()) === 1 && await page.evaluate(() => window.__calc.state.setups['B:shooting'].attackers[0].assumeSit === true));
  check('the stratagem chips say the best one is assumed', /assumes the best one: /.test(await page.locator('[data-assumed-strat]').first().textContent()));
  await page.tap('button[data-action="open-results"]');
  await page.waitForSelector('#result-assumed');
  const ra = (await page.textContent('#result-assumed')).replace(/\s+/g, ' ');
  check('details: "Assumed for their attacks … stratagem: X (1CP)"', /Assumed for their attacks: All abilities \+ best stratagem · stratagem: .+\(\dCP\)/.test(ra), ra);
  await page.locator('#result-assumed').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_4_attack_details.png') });
  await page.tap('.sheet button[data-action="close-sheet"]');

  // a stratagem switched off by hand is not assumed: the next best one (or none)
  await page.locator(`button[data-action="arule"][data-id="${want}"]`).first().tap();   // on by hand
  await page.waitForFunction(() => !window.__calc.state.busy);
  check('a stratagem on by hand: nothing assumed on top', await page.evaluate(() => window.__calc.state.result.strat) == null);

  // --- the Board: their unit's odds on one of yours say what is assumed, and the setting is in ⚙ Rules & stratagems
  await page.tap('button[data-action="view"][data-value="board"]');
  await page.waitForSelector('#board-svg');
  await page.locator('button[data-action="board-place"][data-side="A"]').first().tap();
  await page.locator('button[data-action="board-place"][data-side="B"]', { hasText: 'Hellblaster' }).first().tap();
  const toks = await page.evaluate(() => window.__calc.board().tokens);
  const tA = toks.find(t => t.tk.startsWith('A:')), tB = toks.find(t => t.tk.startsWith('B:'));
  const toScreen = (x, y) => page.evaluate(([bx, by]) => { const svg = document.getElementById('board-svg'); const pt = svg.createSVGPoint(); pt.x = bx; pt.y = by; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, [x, y]);
  await page.locator('#board-svg').scrollIntoViewIfNeeded();
  // drag the Hellblasters to 12" of the unit (in range of their plasma)
  const dy = (tA.y + 12) - tB.y, dx = tA.x - tB.x;
  const q0 = await toScreen(tB.x, tB.y), q1 = await toScreen(tB.x + dx, tB.y + dy);
  await page.mouse.move(q0.x, q0.y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(q0.x + (q1.x - q0.x) * i / 8, q0.y + (q1.y - q0.y) * i / 8);
  await page.mouse.up();
  const tB2 = (await page.evaluate(() => window.__calc.board().tokens)).find(t => t.tk === tB.tk);
  const empty = await toScreen(5, 30); await page.mouse.click(empty.x, empty.y);
  const pB = await toScreen(tB2.x, tB2.y); await page.mouse.click(pB.x, pB.y);
  const pA = await toScreen(tA.x, tA.y); await page.mouse.click(pA.x, pA.y);
  await page.waitForSelector('#board-odds[data-state="done"]', { timeout: 60000, state: 'attached' });
  await page.waitForFunction(() => /Assumes/.test(document.getElementById('board-odds-assumed')?.textContent ?? ''), null, { timeout: 30000 });
  const bo = (await page.textContent('#board-odds-assumed')).replace(/\s+/g, ' ');
  check('Board odds (their Hellblasters on your unit): "Assumes all abilities + best stratagem: 🎯 X (1CP)"', /^Assumes all abilities \+ best stratagem: 🎯 .+\(\dCP\)/.test(bo), bo);
  const killsMax = Number(await page.getAttribute('#board-odds-shoot', 'data-kills'));
  const vis = await page.evaluate(() => { const el = document.getElementById('board-odds'); return { visible: !!el?.offsetParent, folds: [...document.querySelectorAll('details')].filter(d => d.contains(el)).map(d => [d.dataset.details, d.dataset.key, d.open]) }; });
  console.log('  board odds:', JSON.stringify(vis));
  if (!vis.visible) for (const d of await page.$$('details')) { if (await d.evaluate(x => x.contains(document.getElementById('board-odds')) && !x.open)) await (await d.$('summary')).tap(); }
  const fold = page.locator('details[data-details="board-fold"][data-key="pair"]');
  if (await fold.count() && !(await fold.evaluate(d => d.open))) await fold.locator('summary').first().tap();
  await page.waitForSelector('#board-odds-assumed', { state: 'visible' });
  await page.locator('#board-odds').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_5_board_odds.png') });
  await page.locator('button[data-action="board-rules"]').first().tap();
  await page.waitForSelector('#assume-board');
  await page.locator('#assume-board button[data-action="assume-opp"][data-value="always"]').tap();
  await page.waitForFunction(() => /^Assumes always-on rules/.test(document.getElementById('board-odds-assumed')?.textContent ?? '') && document.getElementById('board-odds')?.dataset.state === 'done', null, { timeout: 60000 });
  const killsAlw = Number(await page.getAttribute('#board-odds-shoot', 'data-kills'));
  check('Board: their attacks Always-on -> no stratagem, fewer kills', killsAlw < killsMax && !(await page.getAttribute('#board-odds-assumed', 'data-strat')), `${killsMax} -> ${killsAlw}`);
  await page.locator('#assume-board').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_6_board_rules.png') });
  await page.locator('#assume-board button[data-action="assume-opp"][data-value="max"]').tap();

  // --- kept on reload
  await page.reload();
  await page.waitForFunction(() => window.__calc?.state?.armies?.B?.faction === 'Iron Hands');
  check('the setting is kept on reload', await page.evaluate(() => JSON.stringify(window.__calc.state.assume)) === '{"me":"abilities","opp":"max"}');
  check('log: the setting changes were logged', logs.some(l => /\[calc\] assume: their attacks -> always/.test(l)));

  // --- Medusa's Wrath (1.216.0): Armoured Wrath on their units' chips; under "best stratagem" Feirros is assumed near
  await page.tap('button[data-action="view"][data-value="armies"]');
  await page.fill('textarea[data-side="B"]', IH.replace('Gladius Task Force', "Medusa's Wrath"));
  await page.tap('button[data-action="parse"][data-side="B"]');
  await page.waitForFunction(() => window.__calc.state.armies.B?.roster?.detachments?.[0]?.ref?.id === 'medusas-wrath');
  await page.tap('button[data-action="view"][data-value="attack"]');
  await page.waitForSelector('button[data-action="open-grid"]');
  if (await page.evaluate(() => window.__calc.state.side) !== 'B') await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  await page.locator('#grid-host .cell').first().tap();
  await page.waitForFunction(() => window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
  const aw = await page.locator('button.chip[data-action="arule"]').evaluateAll(bs => bs.filter(b => /Armoured Wrath/.test(b.textContent)).map(b => [b.textContent.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-pressed')]));
  console.log(`  Armoured Wrath chips: ${JSON.stringify(aw)}`);
  check("Medusa's Wrath: the Armoured Wrath options are on the card", aw.length === 4, JSON.stringify(aw));
  check('best stratagem assumed: all three re-rolls (near Feirros) on, the single re-rolls off',
    aw.filter(([, p]) => p === 'true').length === 1 && aw.some(([t, p]) => p === 'true' && /Re-roll one hit, Re-roll one wound, Re-roll one damage roll/.test(t)), JSON.stringify(aw));
  check('Methodical Brutality offered', await page.locator('button.chip[data-action="arule"]', { hasText: 'METHODICAL BRUTALITY' }).count() >= 1);
  await page.locator('button.chip[data-action="arule"]', { hasText: 'Armoured Wrath' }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_7_medusas_wrath.png') });

  // --- Ancient Fury (1.217.0): a Command-phase stratagem, offered on the Dreadnought's attacks (+1 to hit)
  await page.tap('.sheet button[data-action="close-sheet"]').catch(() => {});
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  const dk = await page.evaluate(() => window.__calc.atkArmy().units.find(u => /Ballistus/.test(u.name)).key);
  await page.locator(`#grid-host .cell[data-atk="${dk}"]`).first().tap();
  await page.waitForFunction(() => window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
  const af = page.locator('button.chip[data-action="arule"]', { hasText: 'ANCIENT FURY' });
  check('Ancient Fury on the Dreadnought: "+1 to hit · ANCIENT FURY (1CP)"', (await af.count()) === 1 && /\+1 to hit · ANCIENT FURY \(1CP\)/.test(await af.textContent()), await af.count());
  const before = await page.evaluate(() => window.__calc.state.result.meanWounds);
  const fresh = async (act) => {
    await page.evaluate(() => { window.__prevRes = window.__calc.state.result; });
    await act();
    await page.waitForFunction(() => window.__calc.state.result && window.__calc.state.result !== window.__prevRes && !window.__calc.state.busy, null, { timeout: 60000 });
  };
  const sitOff = page.locator('[data-assume-sit] button[data-action="assume-sit-off"]');
  if (await sitOff.count()) await fresh(() => sitOff.tap());
  // their attacks without a stratagem (the setting, as the results sheet's control sets it), then Ancient Fury by hand
  await fresh(() => page.evaluate(() => { window.__calc.state.assume.opp = 'abilities'; window.__calc.runCalc(); }));
  const noStrat = await page.evaluate(() => window.__calc.state.result.meanWounds);
  await fresh(() => af.tap());
  const withAF = await page.evaluate(() => ({ w: window.__calc.state.result.meanWounds, s: window.__calc.state.result.strat }));
  console.log(`  Ballistus: best strat assumed ${before.toFixed(2)}; abilities only ${noStrat.toFixed(2)}; Ancient Fury on by hand ${withAF.w.toFixed(2)}`);
  check('Ancient Fury on by hand: more damage than without it', withAF.w > noStrat && withAF.s == null && (await af.getAttribute('aria-pressed')) === 'true', JSON.stringify(withAF));
  await af.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_8_ancient_fury.png') });
  // --- Ancient Fury on the target (1.218.0): +1 T when your attacks target their Dreadnought
  await page.tap('button[data-action="swap"]');
  await page.tap('button[data-action="open-grid"]');
  await gridDone(page);
  // (list A's guns are S4-S7: they wound T10 and T11 on the same roll, so the check is the target's T in the scenario)
  await page.locator(`#grid-host .cell[data-def="${dk}"]`).first().tap();
  await page.waitForFunction(() => window.__calc.state.result && !window.__calc.state.busy, null, { timeout: 60000 });
  const afT = page.locator('button.chip[data-action="rule"]', { hasText: 'ANCIENT FURY' });
  check('their Dreadnought as the target: "+1 T · ANCIENT FURY (1CP)" offered', (await afT.count()) === 1 && /\+1 T · ANCIENT FURY \(1CP\)/.test(await afT.textContent()));
  const defT = () => page.evaluate(() => window.__calc.scenario().defender.groups.map(g => g.T).join('/'));
  if (await afT.getAttribute('aria-pressed') === 'true') await fresh(() => afT.tap());
  const tOff = await defT();
  await fresh(() => afT.tap());
  const tOn = await defT();
  console.log(`  the Ballistus as the target: T ${tOff}; with Ancient Fury T ${tOn}`);
  check('Ancient Fury on the target: T 10 -> 11 in the odds', tOff === '10' && tOn === '11' && (await afT.getAttribute('aria-pressed')) === 'true', `${tOff} -> ${tOn}`);
  await afT.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'calc_assume_9_ancient_fury_target.png') });
  await page.evaluate(() => { window.__calc.state.assume.opp = 'max'; });
  check('no console errors', errs.length === 0, errs.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error(err);
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
