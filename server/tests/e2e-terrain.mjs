// End-to-end test of Terrain Setup (/terrain/) through real taps, on a phone, a tablet in landscape (then turned
// upright), a desktop and a phone held sideways. The map is drawn upright on each, as the layout's page in the Event
// Companion (portrait: 44" across, 60" down), as large as the screen allows.
//
// Boots relay-server.js and drives the player path: both Force Dispositions -> the pairing's missions -> Layout B ->
// the map with every terrain area numbered; Measurements on (the labels of a sample piece are the numbers layout.mjs
// computes, never typed in here; on a phone no label on another, the ones that do not fit counted under the map);
// selecting a piece from the list and from the map; the objectives as 11th edition terrain objectives (the area is the
// objective); marking pieces placed (Mark as placed moves on to the next piece; kept after a reload; every area placed
// says so); units; the keyboard (the focus kept on Next and on a new screen's heading, and back on AR after its
// sheet); a deep link, a bad address (said so on the matchup), back / forward and the last set-up reopening; the
// printed sheet (print media: an A4 page held upright, the map as large as it allows; and the PDF the browser makes of
// it); AR on a browser without it (an in-page sheet, not an alert); live AR on a STAND-IN
// WebXR device (scripted hit-test points and cameras, as e2e-calc.mjs's 1.129): the three corner taps from a long edge
// on a tablet and from a short edge on a phone, the layout drawn where the physical table puts it, the readouts in the
// person's own words, the focus / Placed / layers / Turn 180° / Corners / End AR buttons and the app's state following
// (the hidden 2D page drawn again only when AR ends), taps on the AR bars kept from the table; a phone held sideways;
// offline (the service worker's cache) and a new version taking over (AR reloads into it first). No console or page
// errors anywhere.
// Screenshots go to $TERRAIN_SHOTS (default: server/tests/screenshots/) as terrain_*.png (the printed sheet also as
// terrain_print_sheet.pdf).
//
// Run: cd server && npm run test:e2e:terrain                  (every section)
//      node tests/e2e-terrain.mjs phone,print                  (some sections: phone tablet desktop deeplink print ar arlive
//                                                               landscape offline)
import { spawn } from 'child_process';
import { mkdtempSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let pw;
try { pw = await import('playwright'); } catch { pw = require('playwright'); }
const { chromium, devices } = pw;

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 19300 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const dbDir = mkdtempSync(join(tmpdir(), 'w40k-terrain-e2e-'));
const SHOTS = process.env.TERRAIN_SHOTS ?? join(here, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const PREINSTALLED = '/opt/pw-browsers/chromium';
const ALL = ['phone', 'tablet', 'desktop', 'deeplink', 'print', 'ar', 'arlive', 'landscape', 'offline'];
const want = new Set((process.argv[2] ?? process.env.TERRAIN_SECTIONS ?? ALL.join(',')).split(',').map(s => s.trim()).filter(Boolean));
for (const s of want) if (!ALL.includes(s)) { console.error(`unknown section "${s}" (sections: ${ALL.join(' ')})`); process.exit(2); }

// the expectations come from the app's own pure modules
const LAY = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const VIEW = await import(new URL('../public/terrain/mapview.mjs', import.meta.url).href);
const { TERRAIN_VERSION } = await import(new URL('../public/terrain/version.mjs', import.meta.url).href);

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const server = spawn(process.execPath, [join(here, '..', 'relay-server.js')], {
  env: { ...process.env, PORT: String(PORT), DB_PATH: join(dbDir, 'e2e.db') }, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
async function waitForServer() {
  for (let i = 0; i < 75; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('relay server did not come up:\n' + serverLog);
}

// ---------------------------------------------------------------------------------------------------------------
// helpers
const errors = [];
const shot = (page, name, opts = {}) => page.screenshot({ path: join(SHOTS, `terrain_${name}.png`), ...opts });
async function newPage(browser, label, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${label}: ${e}`));
  page.on('dialog', (d) => d.accept()); // (Clear the placed marks asks first)
  return { ctx, page };
}
const PHONE = { ...devices['Pixel 7'], deviceScaleFactor: 2, colorScheme: 'dark' };
const TABLET = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true, colorScheme: 'dark' };
const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' };
const SIDEWAYS = { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'dark' };

/** The measurement texts a piece must show (layout.mjs's anchors, in the units), as 'axis|edge|text'. */
const expectedLabels = (f, units) => f.anchors.flatMap(a => ['x', 'y'].map(axis => `${axis}|${a[axis].edge}|${LAY.fmtLen(a[axis].d, units)}`)).sort();
/** The map's labels for an owner ('f7'), as 'axis|edge|text'. */
const mapLabels = (page, owner, svg = '#map-svg') => page.$$eval(`${svg} .tm-pill`, (els, o) => els
  .filter(e => e.dataset.owner.split(' ').includes(o))
  .map(e => `${e.dataset.axis}|${e.dataset.edge}|${e.querySelector('text').textContent.replace(/^[←↑↓] /, '').replace(/ →$/, '')}`).sort(), owner);
const selKey = (page) => page.getAttribute('#sel-card', 'data-key');
const progressText = (page) => page.textContent('#progress-text');
const focusedId = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || '');
/**
 * The map's measurement labels as the browser draws them: how many, how many overlap another (by more than half a
 * pixel each way), the smallest text height in CSS px, the left-out count the map carries and the caption under it.
 */
const labelFit = (page, notes = '#map-notes') => page.evaluate((notes) => {
  const svg = document.getElementById('map-svg');
  const boxes = [...svg.querySelectorAll('.tm-pill rect')].map(r => r.getBoundingClientRect());
  let over = 0;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) over++;
    }
  }
  const cap = document.querySelector(`${notes} .map-cap`);
  return {
    drawn: boxes.length, over, tapes: Number(svg.dataset.tapes), hidden: Number(svg.dataset.hidden),
    textPx: Math.round(10 * Math.min(...[...svg.querySelectorAll('.tm-pill text')].map(t => t.getBoundingClientRect().height))) / 10,
    mapW: Math.round(svg.getBoundingClientRect().width), cap: cap?.textContent ?? '', capShown: !!cap?.checkVisibility(), sparse: svg.dataset.sparse === '1',
  };
}, notes);
const screenOf = (page) => page.evaluate(() => document.getElementById('main').className.replace('screen screen-', ''));
/**
 * Where the set-up's map, panel, selected piece's card, list and toolbar are on the screen (CSS px, rounded); split:
 * the card beside the list; mapColW: the map column's width when the map is beside the checklist ('' on one column).
 */
const setupGeo = (page) => page.evaluate(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const grid = document.querySelector('.setup-grid');
  return { map: r('#map-svg'), panel: r('.panel'), card: r('#sel-card'), list: r('#pieces'), tb: r('.toolbar'), vw: innerWidth, vh: innerHeight,
    split: grid.classList.contains('split'), mapColW: grid.style.getPropertyValue('--map-w') };
});
const samplePiece = (L) => L.footprints.find(f => !f.axisAligned && f.anchors.length === 2) ?? L.footprints[0];
async function waitScreen(page, name) {
  await page.waitForFunction((n) => document.getElementById('main')?.classList.contains(`screen-${n}`), name, { timeout: 15000 });
}

/**
 * The player path from an empty start: your Force Disposition, the opponent's (their missions appear), the three
 * layouts, then one of them. Returns the layout (cardLayout) it opened.
 */
async function pickLayout(page, { tag, a, b, letter, press, shots }) {
  await page.goto(`${BASE}/terrain/`);
  await page.waitForSelector('.opt');
  check(`${tag}: the matchup lists the five Force Dispositions for each side`, await page.locator('.opt').count() === 10);
  if (shots) await shot(page, `${shots}_01_matchup`);
  await press(`.opt[data-side="a"][data-disp="${a}"]`);
  check(`${tag}: your Force Disposition is chosen; no missions until both are`,
    (await page.getAttribute(`.opt[data-side="a"][data-disp="${a}"]`, 'aria-pressed')) === 'true' && await page.locator('.mission').count() === 0);
  await press(`.opt[data-side="b"][data-disp="${b}"]`);
  // the pair is complete: on to its layouts (the new screen's heading has the focus: a screen reader or a keyboard
  // goes on from the top of it, not from a button that has gone)
  await waitScreen(page, 'layout');
  check(`${tag}: the layouts screen opens with the focus on its heading ("Choose the layout")`,
    await page.evaluate(() => document.activeElement?.tagName === 'H1' && document.activeElement.textContent === 'Choose the layout'), await focusedId(page));
  const opts = LAY.layoutOptions(a, b), m = opts[0].missions;
  const pairing = await page.$$eval('#pairing .mission', els => els.map(e => e.textContent.trim()));
  check(`${tag}: the pairing's primary missions are shown (${m.A} vs ${m.B})`, pairing.length === 2 && pairing[0] === m.A && pairing[1] === m.B, JSON.stringify(pairing));
  const cards = await page.$$eval('.lcard', els => els.map(e => ({
    letter: e.dataset.letter, id: e.dataset.id, dep: e.querySelector('.lcard-dep').textContent.trim(),
    mini: e.querySelectorAll('.mini-map svg .tm-fp').length, count: e.querySelector('.count').textContent,
  })));
  const okCards = cards.length === 3 && cards.every((c, i) => {
    const L = LAY.cardLayout(opts[i].id);
    return c.letter === opts[i].letter && c.id === opts[i].id && c.dep === opts[i].deployment.name && c.mini === L.footprints.length
      && c.count.startsWith(`${L.footprints.length} terrain areas`);
  });
  check(`${tag}: Layouts A, B, C with their deployment maps and a mini-map of each`, okCards, JSON.stringify(cards));
  if (shots) await shot(page, `${shots}_02_layouts`, { fullPage: true });
  // back to the matchup by the steps: both choices kept, with their missions
  await press('.step[data-step="matchup"]');
  await waitScreen(page, 'matchup');
  const missions = await page.$$eval('.opt[aria-pressed="true"] .mission', els => els.map(e => e.textContent));
  check(`${tag}: back on the matchup (the steps), both choices stay with their missions and a way on`,
    missions.length === 2 && missions[0].includes(m.A) && missions[1].includes(m.B) && await page.isVisible('#pair-go'), JSON.stringify(missions));
  if (shots) await shot(page, `${shots}_03_matchup_both`);
  await press('#pair-go [data-go="layout"]');
  await waitScreen(page, 'layout');
  await press(`.lcard[data-letter="${letter}"]`);
  await waitScreen(page, 'setup');
  await page.waitForSelector('#map-svg');
  const opt = opts.find(o => o.letter === letter), L = LAY.cardLayout(opt.id);
  check(`${tag}: the address is the set-up's (#/${a}/${b}/${letter}); the focus on its heading`, new URL(page.url()).hash === `#/${a}/${b}/${letter}`
    && (await focusedId(page)) === 'ctx', `${page.url()} ${await focusedId(page)}`);
  const badges = await page.$$eval('#map-svg .tm-badge', els => els.map(e => Number(e.textContent)).sort((x, y) => x - y));
  check(`${tag}: Layout ${letter} (${opt.deployment.name}): ${L.footprints.length} numbered terrain areas on the map, walls drawn`,
    JSON.stringify(badges) === JSON.stringify(L.footprints.map(f => f.no).sort((x, y) => x - y))
    && await page.locator('#map-svg .tm-wall').count() === L.footprints.reduce((n, f) => n + f.features.length, 0), JSON.stringify(badges));
  check(`${tag}: the checklist has every piece and every objective; 0 of ${L.footprints.length} placed`,
    await page.locator('#pieces li.piece').count() === L.footprints.length && await page.locator('#objs li.piece').count() === L.objectives.length
    && (await progressText(page)) === `0 of ${L.footprints.length} placed`);
  const k = Number(await selKey(page)), selF = L.footprints.find(f => f.no === k);
  check(`${tag}: Measurements is off to start with: only the selected piece's (${k}) own measurements are on the map`,
    (await page.getAttribute('#tb-measure', 'aria-pressed')) === 'false' && !!selF
    && JSON.stringify(await mapLabels(page, `f${k}`)) === JSON.stringify(expectedLabels(selF, 'in'))
    && await page.locator('#map-svg .tm-pill').count() === 2 * selF.anchors.length);
  return L;
}

// ---------------------------------------------------------------------------------------------------------------
try {
  await waitForServer();
  console.log(`server up on :${PORT}; sections: ${[...want].join(' ')}`);

  // the address and the way in
  const r301 = await fetch(`${BASE}/terrain`, { redirect: 'manual' });
  check('/terrain redirects to /terrain/', r301.status === 301 && r301.headers.get('location') === '/terrain/', `${r301.status} ${r301.headers.get('location')}`);
  const home = await (await fetch(`${BASE}/`)).text();
  check('the site\'s front page links to Terrain Setup', home.includes('href="/terrain/"'));
  const sw = await fetch(`${BASE}/terrain/sw.js`);
  check('the service worker is served', sw.ok && (await sw.text()).includes(`w40k-terrain-${TERRAIN_VERSION}`));

  const browser = await chromium.launch(existsSync(PREINSTALLED) ? { executablePath: PREINSTALLED } : {});

  // ===== phone (portrait): the whole player path
  if (want.has('phone')) {
    console.log('phone');
    const { ctx, page } = await newPage(browser, 'phone', PHONE);
    const press = (sel) => page.tap(sel);
    const L = await pickLayout(page, { tag: 'phone', a: 'take-and-hold', b: 'disruption', letter: 'B', press, shots: 'phone' });
    const first = L.footprints[0];
    check('phone: the first piece starts selected, with its measurements in the card',
      (await selKey(page)) === String(first.no)
      && JSON.stringify(await page.$$eval('#sel-meas .meas-txt', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()))) === JSON.stringify(first.anchors.map(a => LAY.describeAnchor(a, 'in')))
      && JSON.stringify(await mapLabels(page, `f${first.no}`)) === JSON.stringify(expectedLabels(first, 'in')));
    await shot(page, 'phone_04_setup');

    // Measurements on: every piece's tapes; the sample piece's labels are layout.mjs's numbers
    const f = samplePiece(L);
    await press('#tb-measure');
    await page.waitForSelector('#map-svg.measure-all');
    const owners = await page.$$eval('#map-svg .tm-pill', els => els.map(e => e.dataset.owner));
    const everyPiece = L.footprints.every(x => owners.some(o => o.split(' ').includes(`f${x.no}`)));
    check('phone: Measurements on: every terrain area and objective has measurements on the map', everyPiece && L.objectives.every(ob => owners.some(o => o.split(' ').includes(`o:${ob.id}`))),
      `${owners.length} labels`);
    // a phone's map is too small for every label at a size that reads: no label is drawn on another; the ones left out
    // are counted under the map (the selected piece's own are always drawn, and the checklist has them all)
    const fit = await labelFit(page);
    const allTapes = VIEW.tapes(L, { measure: 'all', objectives: true, selected: first.no }).length;
    check(`phone: Measurements on (map ${fit.mapW} px wide): ${fit.drawn} labels drawn, none on another, text ${fit.textPx} px tall; the other ${fit.hidden} of ${fit.tapes} said so in the map's key`,
      fit.over === 0 && fit.drawn + fit.hidden === fit.tapes && fit.tapes === allTapes && fit.drawn >= 0.7 * fit.tapes && fit.textPx >= 9
      && (fit.hidden === 0 ? !fit.capShown : !fit.sparse && fit.capShown && fit.cap.startsWith(`${fit.tapes - fit.hidden} of ${fit.tapes} measurements are on the map; the rest would run into other labels.`)), JSON.stringify(fit));
    await shot(page, 'phone_05_measurements');
    // select the sample (a turned piece) from the list: the map (scrolled into view), its card and its labels
    await press(`#row-f${f.no} .piece-main`);
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), f.no);
    const labels = await mapLabels(page, `f${f.no}`);
    check(`phone: a turned piece (${f.no}, ${f.label}, rotated) selected from the list: its labels read ${labels.map(s => s.split('|')[2]).join(', ')}, as layout.mjs computes`,
      JSON.stringify(labels) === JSON.stringify(expectedLabels(f, 'in')), `${JSON.stringify(labels)} vs ${JSON.stringify(expectedLabels(f, 'in'))}`);
    const card = await page.evaluate(() => ({
      title: document.getElementById('sel-title').textContent, sub: document.querySelector('#sel-card .sel-title .sub').textContent,
      meas: [...document.querySelectorAll('#sel-meas .meas-txt')].map(e => e.textContent.replace(/\s+/g, ' ').trim()),
      pins: [...document.querySelectorAll('#closeup-svg .tm-pin')].map(e => e.textContent),
      mapSel: [...document.querySelectorAll('#map-svg .tm-fp.sel')].map(e => e.dataset.no),
    }));
    const turn = Math.round(Math.min(((f.angleDeg % 90) + 90) % 90, 90 - (((f.angleDeg % 90) + 90) % 90)));
    check('phone: its card: the name, size and turn, points 1 and 2 in words and on the close-up, the piece marked on the map',
      card.title.includes(f.label) && card.sub.includes(f.size) && card.sub.includes(`rotated ${turn}°`)
      && JSON.stringify(card.meas) === JSON.stringify(f.anchors.map(a => LAY.describeAnchor(a, 'in')))
      && JSON.stringify(card.pins) === '["1","2"]' && JSON.stringify(card.mapSel) === JSON.stringify([String(f.no)]), JSON.stringify(card));
    await page.waitForFunction(() => { const r = document.querySelector('.map-col').getBoundingClientRect(); return Math.abs(r.top - document.querySelector('.toolbar').getBoundingClientRect().bottom) < 12; }, null, { timeout: 5000 }).catch(() => {});
    const mapTop = await page.evaluate(() => Math.round(document.querySelector('.map-col').getBoundingClientRect().top - document.querySelector('.toolbar').getBoundingClientRect().bottom));
    check('phone: a tap on the list scrolls the map back into view, under the toolbar', Math.abs(mapTop) <= 12, `map ${mapTop}px under the toolbar`);
    await shot(page, 'phone_06_selected_turned_piece');
    // Measurements is remembered
    await page.reload();
    await page.waitForSelector('#map-svg');
    check('phone: Measurements stays on after a reload', (await page.getAttribute('#tb-measure', 'aria-pressed')) === 'true' && await page.locator('#map-svg.measure-all').count() === 1);
    await press('#tb-measure');
    await page.waitForSelector('#map-svg:not(.measure-all)');

    // select from the map: tap a piece's number
    const other = L.footprints.find(x => x.no !== f.no && x.no !== first.no);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(`#map-svg .tm-badge[data-no="${other.no}"]`).tap();
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), other.no, { timeout: 5000 }).catch(() => {});
    check(`phone: a tap on number ${other.no} on the map selects it`, (await selKey(page)) === String(other.no)
      && await page.locator(`#row-f${other.no}.sel`).count() === 1 && await page.locator(`#map-svg .tm-fp.sel[data-no="${other.no}"]`).count() === 1);
    // Previous / Next walk the pieces, then the objective markers
    const order = L.footprints.map(x => x.no), after = order[order.indexOf(other.no) + 1];
    await press('#next');
    check(`phone: Next selects the next piece (${after})`, (await selKey(page)) === String(after));
    await press('#prev');
    check('phone: Previous goes back', (await selKey(page)) === String(other.no));
    // an objective from its group: an 11th edition terrain objective (the terrain area its point is in IS the
    // objective), drawn as that area ringed, not as a marker with a 3" range
    const ob = [...L.objectives].sort((p, q) => p.x - q.x || p.y - q.y)[0];
    await press(`#row-o-${ob.id} .piece-main`);
    await page.waitForFunction((id) => document.getElementById('sel-card')?.dataset.key === id, ob.id);
    const areasWord = `area${ob.hostNos.length > 1 ? 's' : ''} ${ob.hostNos.join(' and ')}`;
    const obCard = await page.evaluate((id) => ({
      group: document.getElementById('objs-h').textContent.replace(/\s+/g, ' ').trim(), sub: document.querySelector('#sel-card .sel-title .sub').textContent,
      hint: document.querySelector('#sel-card .sel-hint')?.textContent ?? '', rings: [...document.querySelectorAll('#map-svg .tm-objarea.sel')].map(e => e.dataset.for),
      range: document.querySelectorAll('#map-svg .tm-obj-range').length, sel: document.querySelectorAll(`#map-svg .tm-obj.sel[data-obj="${id}"]`).length,
      row: document.querySelector(`#row-o-${id} .piece-meta`)?.textContent ?? '',
    }), ob.id);
    check(`phone: an objective selected from the "Objectives" group: "Terrain objective: ${areasWord}", the area ringed on the map (no 3" range), its point's own measurements`,
      obCard.group === `Objectives ${L.objectives.length}` && obCard.sub === `Terrain objective: ${areasWord}` && obCard.row === `Terrain objective: ${areasWord}`
      && obCard.hint.startsWith(`The objective is the whole of terrain ${areasWord}`) && obCard.rings.length === ob.hostNos.length && obCard.range === 0 && obCard.sel === 1
      && (await page.textContent('#sel-meas .meas-txt')).replace(/\s+/g, ' ').trim() === LAY.describeAnchor(ob.anchor, 'in'), JSON.stringify(obCard));
    // (the map scrolled back into view: the objective's area ringed, its card under the map)
    await page.waitForFunction(() => { const r = document.querySelector('.map-col').getBoundingClientRect(); return Math.abs(r.top - document.querySelector('.toolbar').getBoundingClientRect().bottom) < 12; }, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    await shot(page, 'phone_06b_objective');

    // mark three placed: two by their checkbox, one by the card's button
    const three = L.footprints.slice(0, 3).map(x => x.no);
    await page.locator(`#row-f${three[0]} .chk input`).tap();
    await page.locator(`#row-f${three[1]} .chk input`).tap();
    await press(`#row-f${three[2]} .piece-main`);
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), three[2]);
    await press('#sel-placed');
    // Mark as placed moves on to the next piece not placed yet (the core loop at the table: place, tap, the next one's
    // measurements), its card brought into view, the focus still on the button
    const nextNo = L.footprints.find(x => !three.includes(x.no) && x.no > three[2])?.no;
    const moved = await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), nextNo, { timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(400); // (the smooth scroll)
    const placedNext = await page.evaluate(() => {
      const top = document.getElementById('sel-card').getBoundingClientRect().top, tb = document.querySelector('.toolbar').getBoundingClientRect().bottom;
      return { focus: document.activeElement?.id, pressed: document.getElementById('sel-placed').getAttribute('aria-pressed'), cardTop: Math.round(top - tb), half: Math.round(innerHeight / 2 - tb) };
    });
    check(`phone: Mark as placed on ${three[2]} moves on to the next piece not placed (${nextNo}): its card's top in view, the focus kept on the button`,
      moved && placedNext.focus === 'sel-placed' && placedNext.pressed === 'false' && placedNext.cardTop >= -2 && placedNext.cardTop <= placedNext.half, JSON.stringify({ ...placedNext, sel: await selKey(page) }));
    await shot(page, 'phone_07a_next_after_placed');
    const N = L.footprints.length;
    const placedState = async () => ({
      text: await progressText(page),
      checked: await page.$$eval('#pieces .chk input', els => els.filter(e => e.checked).map(e => Number(e.dataset.key))),
      done: await page.$$eval('#map-svg .tm-badge.done', els => els.map(e => Number(e.dataset.no)).sort((x, y) => x - y)),
    });
    const s1 = await placedState();
    check(`phone: three pieces marked placed: "3 of ${N} placed", ticked in the list, green on the map`,
      s1.text === `3 of ${N} placed` && JSON.stringify(s1.checked) === JSON.stringify(three) && JSON.stringify(s1.done) === JSON.stringify(three), JSON.stringify(s1));
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'phone_07_three_placed');
    await page.reload();
    await page.waitForSelector('#map-svg');
    const s2 = await placedState();
    check(`phone: after a reload the set-up is still open with "3 of ${N} placed"`, new URL(page.url()).hash === '#/take-and-hold/disruption/B'
      && s2.text === `3 of ${N} placed` && JSON.stringify(s2.checked) === JSON.stringify(three) && JSON.stringify(s2.done) === JSON.stringify(three), JSON.stringify(s2));
    // the list, further down
    await page.locator(`#row-f${three[2]}`).scrollIntoViewIfNeeded();
    await shot(page, 'phone_08_checklist');
    // un-tick one; clear them all
    await page.locator(`#row-f${three[0]} .chk input`).tap();
    check(`phone: un-ticking one: "2 of ${N} placed"`, (await progressText(page)) === `2 of ${N} placed`
      && (await page.textContent('#progress-obj')) === `0 of ${L.objectives.length} objectives` && await page.isHidden('#done-banner'));
    // every terrain area placed: the checklist says the terrain is set up (the objectives are counted, not needed)
    for (const x of L.footprints) if (!(await page.isChecked(`#row-f${x.no} .chk input`))) await page.locator(`#row-f${x.no} .chk input`).tap();
    const banner = await page.evaluate(() => ({ shown: !!document.getElementById('done-banner')?.checkVisibility(), text: document.getElementById('done-banner').textContent.replace(/\s+/g, ' ').trim(),
      wide: document.documentElement.scrollWidth - innerWidth, head: Math.round(document.querySelector('.panel-head').getBoundingClientRect().right - document.querySelector('.panel').getBoundingClientRect().right) }));
    check(`phone: all ${N} areas ticked: "${N} of ${N} placed" and "Terrain set up." above the checklist (nothing wider than the screen)`, (await progressText(page)) === `${N} of ${N} placed` && banner.shown
      && banner.text === `Terrain set up. All ${N} areas are placed; 0 of ${L.objectives.length} objectives marked.` && banner.wide <= 0 && banner.head <= 0, JSON.stringify(banner));
    await page.locator('#progress').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -60));
    await shot(page, 'phone_09_all_placed');
    await press('#clear-placed');
    check('phone: Clear the placed marks (after asking): 0 placed, the banner gone', (await progressText(page)) === `0 of ${N} placed`
      && await page.locator('#pieces .chk input:checked').count() === 0 && await page.isHidden('#done-banner'));
    await ctx.close();
  }

  // ===== tablet, landscape: two columns, the map stays beside the checklist
  if (want.has('tablet')) {
    console.log('tablet');
    const { ctx, page } = await newPage(browser, 'tablet', TABLET);
    const press = (sel) => page.tap(sel);
    const L = await pickLayout(page, { tag: 'tablet', a: 'take-and-hold', b: 'disruption', letter: 'B', press, shots: 'tablet' });
    // the map is portrait, drawn upright as in the Event Companion (44" across, 60" down): on a landscape tablet it is
    // as tall as the screen allows, beside the checklist, and the panel is wide enough for the selected piece's card
    // beside the list (not on top of it)
    const geo = await setupGeo(page);
    check(`tablet: the map drawn upright (${geo.map.w} × ${geo.map.h} px) beside the checklist, the whole of it on the screen, as tall as the screen allows; the selected piece's card beside the list`,
      geo.map.h > 1.25 * geo.map.w && geo.panel.l >= geo.map.r - 1 && geo.map.t >= geo.tb.b && geo.map.b <= geo.vh && geo.map.h >= 0.75 * geo.vh && geo.vh - geo.map.b <= 40
      && geo.split && geo.mapColW !== '' && geo.list.l >= geo.card.r - 1 && geo.card.b <= geo.vh, JSON.stringify(geo));
    await shot(page, 'tablet_04_setup');
    // a tap on the map selects the piece and brings its row into view
    const far = L.footprints[L.footprints.length - 1];
    await page.locator(`#map-svg .tm-badge[data-no="${far.no}"]`).tap();
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), far.no);
    // (the row must come into view under the toolbar and clear of the selected piece's card: beside it on a panel this
    // wide, on top of the checklist on a narrower one)
    const rowClear = (no) => {
      const r = document.getElementById(`row-f${no}`).getBoundingClientRect(), c = document.getElementById('sel-card').getBoundingClientRect();
      return r.top >= document.querySelector('.toolbar').getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight && (r.top >= c.bottom - 1 || r.left >= c.right - 1);
    };
    await page.waitForFunction(rowClear, far.no, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300); // (the smooth scroll settles)
    const row = await page.evaluate((no) => { const r = document.getElementById(`row-f${no}`).getBoundingClientRect(), c = document.getElementById('sel-card').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), cardBottom: Math.round(c.bottom), cardRight: Math.round(c.right), tb: Math.round(document.querySelector('.toolbar').getBoundingClientRect().bottom), vh: innerHeight }; }, far.no);
    const mapStays = await page.evaluate(() => { const r = document.getElementById('map-svg').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
    check(`tablet: number ${far.no} tapped on the map: selected, its row scrolled into view clear of the selected piece's card, the map still in view`,
      row.top >= row.tb - 1 && row.bottom <= row.vh && (row.top >= row.cardBottom - 1 || row.left >= row.cardRight - 1) && mapStays && await page.locator(`#row-f${far.no}.sel`).count() === 1, JSON.stringify(row));
    // the card beside the list leaves the list the column's whole height: many rows at once, not one, and the card
    // itself whole on the screen
    const room = await page.evaluate(() => {
      const tb = document.querySelector('.toolbar').getBoundingClientRect().bottom, c = document.getElementById('sel-card').getBoundingClientRect();
      const rows = [...document.querySelectorAll('#pieces li.piece')].map(e => e.getBoundingClientRect());
      return { card: Math.round(c.height), cardTop: Math.round(c.top), cardBottom: Math.round(c.bottom), vh: innerHeight, tb: Math.round(tb),
        shown: rows.filter(r => r.top >= tb - 1 && r.bottom <= innerHeight + 1 && (r.left >= c.right - 1 || r.top >= c.bottom - 1)).length };
    });
    check(`tablet: the selected piece's card (${room.card} px, whole on the screen) beside the list: ${room.shown} rows of the checklist in view with it (four or more)`,
      room.shown >= 4 && room.cardTop >= room.tb - 1 && room.cardBottom <= room.vh, JSON.stringify(room));
    await shot(page, 'tablet_05_map_tap');
    // Measurements on: every piece; the sample piece's labels
    await press('#tb-measure');
    await page.waitForSelector('#map-svg.measure-all');
    const f = samplePiece(L);
    await press(`#row-f${f.no} .piece-main`);
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), f.no);
    check(`tablet: Measurements on, piece ${f.no} selected: its labels are layout.mjs's numbers`, JSON.stringify(await mapLabels(page, `f${f.no}`)) === JSON.stringify(expectedLabels(f, 'in')));
    check('tablet: the close-up carries the same numbers', JSON.stringify(await mapLabels(page, `f${f.no}`, '#closeup-svg')) === JSON.stringify(expectedLabels(f, 'in')));
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'tablet_06_measurements');
    // zones and objectives off and on (on a landscape screen the legend is the one beside the map, at the top of the
    // selected piece's column)
    const legendShown = () => page.evaluate(() => [...document.querySelectorAll('.legend')].filter(e => e.checkVisibility()).map(e => e.textContent));
    const leg0 = await legendShown();
    check('tablet: the legend shown is the one beside the map (one legend on the screen)', leg0.length === 1 && await page.locator('#map-notes .legend').isVisible(), JSON.stringify(leg0));
    await press('#tb-zones');
    await press('#tb-objectives');
    const leg1 = await legendShown();
    check('tablet: Zones and Objectives switch their layers off (and their legend entries)', await page.locator('#map-svg .tm-zone').count() === 0
      && await page.locator('#map-svg .tm-obj').count() === 0 && leg1.length === 1 && !leg1[0].includes('Deployment zones') && !leg1[0].includes('Objective')
      && !(await page.textContent('#legend')).includes('Deployment zones'), JSON.stringify(leg1));
    await press('#tb-zones');
    await press('#tb-objectives');
    check('tablet: ...and back on', await page.locator('#map-svg .tm-zone').count() === L.zones.length && await page.locator('#map-svg .tm-obj').count() === L.objectives.length
      && (await legendShown())[0]?.includes('Deployment zones'));
    await press('#tb-measure');

    // the tablet turned upright (portrait): one column, the map as wide as the screen and the whole of it on the screen
    // as the page opens; the panel under it still wide enough for the card beside the list
    await page.setViewportSize({ width: 800, height: 1280 });
    await page.waitForFunction(() => !document.querySelector('.setup-grid').style.getPropertyValue('--map-w') && document.getElementById('map-svg').getBoundingClientRect().width > 700, null, { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    const up = await setupGeo(page);
    check(`tablet upright (800 × 1280): one column, the map (${up.map.w} × ${up.map.h} px) as wide as the screen and whole on it; the card beside the list under the map`,
      up.mapColW === '' && up.map.h > 1.25 * up.map.w && up.map.w >= 0.9 * up.vw && up.map.t >= up.tb.b && up.map.b <= up.vh
      && up.split && up.card.t >= up.map.b && up.list.l >= up.card.r - 1 && up.list.t >= up.map.b, JSON.stringify(up));
    await shot(page, 'tablet_07_upright');
    await ctx.close();
  }

  // ===== desktop: keyboard, units
  if (want.has('desktop')) {
    console.log('desktop');
    const { ctx, page } = await newPage(browser, 'desktop', DESKTOP);
    const press = (sel) => page.click(sel);
    const L = await pickLayout(page, { tag: 'desktop', a: 'take-and-hold', b: 'disruption', letter: 'B', press, shots: 'desktop' });
    // the portrait map on the left, as tall as the window allows (not a small picture in a wide column); the card and
    // the checklist side by side on the right
    const geo = await setupGeo(page);
    check(`desktop: the map drawn upright on the left (${geo.map.w} × ${geo.map.h} px), whole on the screen and as tall as it allows; the card and the checklist side by side on the right`,
      geo.map.h > 1.25 * geo.map.w && geo.map.w >= 500 && geo.map.h >= 0.75 * geo.vh && geo.map.t >= geo.tb.b && geo.map.b <= geo.vh && geo.vh - geo.map.b <= 40
      && geo.map.l < geo.vw / 3 && geo.panel.l >= geo.map.r - 1 && geo.split && geo.card.l >= geo.panel.l && geo.list.l >= geo.card.r - 1
      && geo.card.t >= geo.tb.b && geo.card.b <= geo.vh, JSON.stringify(geo));
    await shot(page, 'desktop_04_setup');
    const k0 = Number(await selKey(page)), order = L.footprints.map(x => x.no);
    await page.keyboard.press('ArrowRight');
    const k1 = await selKey(page);
    await page.keyboard.press('ArrowLeft');
    check('desktop: the → key selects the next piece, ← the one before', k1 === String(order[order.indexOf(k0) + 1]) && (await selKey(page)) === String(k0), `${k0} -> ${k1}`);
    // the keyboard on the card's buttons: Enter on Next, and again - the card is drawn again each time, the focus
    // stays on Next; at the end of the list it moves to Previous
    await page.focus('#next');
    await page.keyboard.press('Enter');
    const fNext1 = await focusedId(page);
    await page.keyboard.press('Enter');
    check('desktop: Enter on Next twice: two pieces on, the focus still on Next', fNext1 === 'next' && (await focusedId(page)) === 'next'
      && (await selKey(page)) === String(order[order.indexOf(k0) + 2]), `${fNext1} ${await focusedId(page)} ${await selKey(page)}`);
    // (the list's own order: the pieces by number, then the objectives in reading order, down the map as the pieces
    // are numbered: layout.mjs readingOrder)
    const objKeys = await page.$$eval('#objs li.piece', els => els.map(e => e.dataset.key)), objYs = objKeys.map(id => L.objectives.find(o => o.id === id)?.y);
    const objWant = LAY.readingOrder(L.objectives, o => [o.x, o.y]).map(o => o.id);
    check('desktop: the objectives are listed in reading order, down the map (as the pieces are numbered)',
      JSON.stringify(objKeys) === JSON.stringify(objWant) && objYs.every((y, i) => y !== undefined && (i === 0 || y >= objYs[i - 1] - 1)), JSON.stringify(objKeys.map((k, i) => `${k}@${objYs[i]}`)));
    const listKeys = [...order, ...objKeys];
    await page.evaluate((last) => window.__terrain.select(last), listKeys.length > 1 ? listKeys[listKeys.length - 2] : order[0]);
    await page.focus('#next');
    await page.keyboard.press('Enter');
    check('desktop: Next onto the last item of the list: Next is off, the focus moves to Previous', (await focusedId(page)) === 'prev' && await page.isDisabled('#next'), await focusedId(page));
    // the map's buttons are a plain group (role=toolbar would promise arrow keys between them): the arrow keys there do
    // not step the pieces either
    await page.evaluate((k) => window.__terrain.select(k), k0);
    await page.focus('#tb-measure');
    await page.keyboard.press('ArrowRight');
    check('desktop: the map\'s buttons are a group; → there leaves the selection alone', (await page.getAttribute('.toolbar-in', 'role')) === 'group' && (await selKey(page)) === String(k0));
    // units: cm, then eighths, then back to tenths; remembered
    const f = samplePiece(L);
    await press(`#row-f${f.no} .piece-main`);
    for (const units of ['cm', 'in8', 'in']) {
      await page.selectOption('#tb-units', units);
      await page.waitForFunction((u) => document.getElementById('unit-ico')?.textContent === ({ in: '0.1"', in8: '⅛"', cm: 'cm' })[u], units);
      const labels = await mapLabels(page, `f${f.no}`);
      const rowTxt = await page.$$eval(`#row-f${f.no} .meas-txt`, els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
      check(`desktop: units ${units}: the labels and the list read ${labels.map(s => s.split('|')[2]).join(', ')}`,
        JSON.stringify(labels) === JSON.stringify(expectedLabels(f, units)) && JSON.stringify(rowTxt) === JSON.stringify(f.anchors.map(a => LAY.describeAnchor(a, units))),
        `${JSON.stringify(labels)} ${JSON.stringify(rowTxt)}`);
      if (units === 'cm') await shot(page, 'desktop_05_units_cm');
    }
    await page.selectOption('#tb-units', 'cm');
    await page.reload();
    await page.waitForSelector('#map-svg');
    check('desktop: the units are remembered', (await page.inputValue('#tb-units')) === 'cm' && (await mapLabels(page, `f${await selKey(page)}`)).every(s => s.endsWith(' cm')));
    await page.selectOption('#tb-units', 'in');
    await ctx.close();
  }

  // ===== deep links, a bad address, back / forward, the last set-up, corrupt saved data
  if (want.has('deeplink')) {
    console.log('deeplink');
    const { ctx, page } = await newPage(browser, 'deeplink', { ...PHONE, colorScheme: 'light' });
    const C = LAY.layoutOptions('purge-the-foe', 'reconnaissance').find(o => o.letter === 'C'), LC = LAY.cardLayout(C.id);
    await page.goto(`${BASE}/terrain/#/purge-the-foe/reconnaissance/C`);
    await page.waitForSelector('#map-svg');
    const ctxTitle = (await page.textContent('#ctx')).replace(/\s+/g, ' ');
    check(`deep link #/purge-the-foe/reconnaissance/C opens Layout C (${C.deployment.name}) with its ${LC.footprints.length} terrain areas`,
      await screenOf(page) === 'setup' && ctxTitle.includes(`Layout C`) && ctxTitle.includes(C.deployment.name)
      && await page.locator('#map-svg .tm-badge').count() === LC.footprints.length && (await page.title()).startsWith('Layout C · Purge the Foe vs Reconnaissance'), ctxTitle);
    await shot(page, 'deeplink_01_setup');
    // the steps and history: Layout -> Layout A -> back -> back -> forward
    await page.tap('.step[data-step="layout"]');
    await waitScreen(page, 'layout');
    check('deeplink: the Layout step goes back to the pairing\'s layouts', new URL(page.url()).hash === '#/purge-the-foe/reconnaissance');
    await page.tap('.lcard[data-letter="A"]');
    await waitScreen(page, 'setup');
    check('deeplink: Layout A opens', new URL(page.url()).hash === '#/purge-the-foe/reconnaissance/A' && (await page.textContent('#ctx')).includes('Layout A'));
    await page.goBack();
    await waitScreen(page, 'layout');
    check('deeplink: Back: the layouts', new URL(page.url()).hash === '#/purge-the-foe/reconnaissance');
    await page.goBack();
    await waitScreen(page, 'setup');
    check('deeplink: Back again: Layout C', (await page.textContent('#ctx')).includes('Layout C'));
    await page.goForward();
    await waitScreen(page, 'layout');
    check('deeplink: Forward: the layouts', await page.locator('.lcard').count() === 3);
    // bad addresses fall back to the matchup, saying so
    for (const bad of ['#/purge-the-foe/reconisance/C', '#/nope/reconnaissance/C', '#/purge-the-foe/reconnaissance/D', '#/purge-the-foe/reconnaissance/C/extra', '#/%E0%A4%A']) {
      await page.goto(`${BASE}/terrain/${bad}`);
      await waitScreen(page, 'matchup');
      const note = await page.evaluate(() => ({ shown: !!document.getElementById('bad-link')?.checkVisibility(), text: document.getElementById('bad-link')?.textContent ?? '' }));
      check(`deeplink: a bad address (${bad}) falls back to the matchup, with a note that the link is not a set-up this app knows`,
        await page.locator('.opt').count() === 10 && new URL(page.url()).hash === '#/' && note.shown
        && note.text.startsWith('That link is not a set-up this app knows') && note.text.includes(bad), JSON.stringify(note));
      if (bad === '#/purge-the-foe/reconisance/C') await shot(page, 'deeplink_02_bad_link');
    }
    await page.tap('.opt[data-side="a"][data-disp="purge-the-foe"]');
    check('deeplink: the note goes once a choice is made', await page.locator('#bad-link').count() === 0);
    // the last set-up opens again on the next visit (no address)
    await page.goto(`${BASE}/terrain/#/purge-the-foe/reconnaissance/C`);
    await page.waitForSelector('#map-svg');
    const p2 = await ctx.newPage();
    p2.on('console', (m) => { if (m.type() === 'error') errors.push(`deeplink 2: ${m.text()}`); });
    p2.on('pageerror', (e) => errors.push(`deeplink 2: ${e}`));
    await p2.goto(`${BASE}/terrain/`);
    await p2.waitForSelector('#map-svg');
    check('deeplink: the next visit opens the last set-up', new URL(p2.url()).hash === '#/purge-the-foe/reconnaissance/C' && (await p2.textContent('#ctx')).includes('Layout C'));
    // the same layout the other way round (you and your opponent swapped) is the last set-up too
    await page.goto(`${BASE}/terrain/#/reconnaissance/purge-the-foe/C`);
    await page.waitForFunction(() => document.getElementById('ctx')?.textContent.includes('Reconnaissance vs Purge the Foe'));
    await p2.goto(`${BASE}/terrain/#/`);
    await p2.goto(`${BASE}/terrain/`);
    await p2.waitForSelector('#map-svg');
    check('deeplink: the same layout with the sides swapped: the next visit opens it that way round', new URL(p2.url()).hash === '#/reconnaissance/purge-the-foe/C', p2.url());
    // saved data that is not JSON, or nonsense: a clean start, no errors
    for (const junk of ['{not json', JSON.stringify({ v: 1, last: { a: 'x', b: 'y', letter: 'Q' }, prefs: { units: 'furlongs', measure: 'yes' }, placed: { bad: 1, take_and_hold_vs_disruption_2: { f: ['x', 3, 3, -1], o: [5] } } })]) {
      await p2.evaluate((v) => localStorage.setItem('w40k_terrain_v1', v), junk);
      await p2.goto(`${BASE}/terrain/#/`);
      await p2.goto(`${BASE}/terrain/`);
      await waitScreen(p2, 'matchup');
      check(`deeplink: corrupt saved data (${junk.slice(0, 18)}…): a clean start on the matchup`, await p2.locator('.opt').count() === 10);
    }
    await p2.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
    await p2.waitForSelector('#map-svg');
    check('deeplink: nonsense saved marks are cleaned (the one real mark kept), units back to inches', (await progressText(p2)).startsWith('1 of ') && (await p2.inputValue('#tb-units')) === 'in');
    // what stands on a piece, as it is (11th edition 13.01-13.02): a catwalk of disruption_vs_reconnaissance_1 (GW's
    // dataset had them standing on their own; the Event Companion draws an area under each, and v1.4 redrew the card)
    // is listed as a feature of the area it stands on: no official layout has a feature standing on its own
    const catWord = { dense: 'dense', light: 'light', exposed: 'exposed' };
    const DR = LAY.layoutOptions('disruption', 'reconnaissance').find(o => o.id === 'disruption_vs_reconnaissance_1'), LD = LAY.cardLayout(DR.id);
    const cwArea = LD.footprints.find(f => f.features.some(w => w.kind === 'catwalk')), cw = cwArea.features.find(w => w.kind === 'catwalk');
    await p2.goto(`${BASE}/terrain/#/disruption/reconnaissance/${DR.letter}`);
    await p2.waitForSelector('#map-svg');
    await p2.tap(`#row-f${cwArea.no} .piece-main`);
    await p2.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), cwArea.no);
    const cwFeats = await p2.$$eval('#sel-more .sel-feats li', els => els.map(e => `${e.querySelector('.feat-name').textContent}|${e.querySelector('.feat-cat').textContent}`));
    check(`deeplink: the ${cw.label} of ${DR.id} stands on terrain area ${cwArea.no} (${cwArea.label}), listed as its ${catWord[cw.category]} feature, as the card draws it`,
      LD.footprints.every(f => f.cls === 'area') && cwFeats.some(t => t.startsWith(`${cw.label}|${catWord[cw.category]}`)), JSON.stringify(cwFeats));
    let mx = null;
    for (const o of LAY.layoutOptions('take-and-hold', 'take-and-hold')) {
      const f = LAY.cardLayout(o.id).footprints.find(f => new Set(f.features.map(w => w.category)).size > 1);
      if (f) { mx = { o, f }; break; }
    }
    if (mx) {
      await p2.goto(`${BASE}/terrain/#/take-and-hold/take-and-hold/${mx.o.letter}`);
      await p2.waitForSelector('#map-svg');
      await p2.tap(`#row-f${mx.f.no} .piece-main`);
      await p2.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), mx.f.no);
      const feats = await p2.$$eval('#sel-more .sel-feats li', els => els.map(e => `${e.querySelector('.feat-name').textContent}|${e.querySelector('.feat-cat').textContent}`));
      const want = [...new Set(mx.f.features.map(w => `${w.label}|${catWord[w.category]}${w.heightIn ? `, ${w.heightIn}" tall` : ''}`))];
      check(`deeplink: an area with dense and light features (piece ${mx.f.no}, ${mx.o.id}): each feature with its own category (${want.map(w => w.replace('|', ': ')).join('; ')})`,
        want.every(w => feats.some(g => g.replace(/^\d+ × /, '') === w)) && feats.length === want.length, JSON.stringify(feats));
    } else check('deeplink: a layout with an area of dense and light features exists', false);
    await ctx.close();
  }

  // ===== print: the sheet for the table
  if (want.has('print')) {
    console.log('print');
    const { ctx, page } = await newPage(browser, 'print', DESKTOP);
    const B = LAY.layoutOptions('take-and-hold', 'disruption').find(o => o.letter === 'B'), L = LAY.cardLayout(B.id);
    await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
    await page.waitForSelector('#map-svg');
    await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
    await page.click('#tb-print');
    check('print: Print opens the browser\'s print', (await page.evaluate(() => window.__printed)) === 1);
    // (the page as wide and tall as an A4 sheet's printable area: 190 × 277 mm, at 96 px to the inch)
    const mm = 96 / 25.4;
    await page.setViewportSize({ width: Math.round(190 * mm), height: Math.round(277 * mm) });
    await page.emulateMedia({ media: 'print' });
    const vis = await page.evaluate(() => {
      const d = (s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).display : 'missing'; };
      return { sheet: d('#print-sheet'), grid: d('.setup-grid'), header: d('.top'), toolbar: d('.toolbar'), footer: d('.foot') };
    });
    check('print: only the sheet prints (no header, toolbar, map column or footer)', vis.sheet === 'block' && vis.grid === 'none' && vis.header === 'none' && vis.toolbar === 'none' && vis.footer === 'none', JSON.stringify(vis));
    const sheet = await page.evaluate(() => ({
      h1: document.querySelector('#print-sheet h1').textContent, sub: document.querySelector('#print-sheet .ps-sub').textContent,
      pieces: document.querySelectorAll('#ps-pieces tbody tr').length, objs: document.querySelectorAll('#ps-objs tbody tr').length,
      pills: document.querySelectorAll('#print-sheet svg.measure-all .tm-pill').length,
      firstRow: [...document.querySelectorAll('#ps-pieces tbody tr:first-child td')].map(td => td.textContent),
      objHead: [...document.querySelectorAll('#ps-objs thead th')].map(th => th.textContent),
      objAreas: [...document.querySelectorAll('#ps-objs tbody tr td:nth-child(3)')].map(td => td.textContent),
      key: document.querySelector('#print-sheet .ps-key').textContent,
    }));
    const f1 = L.footprints[0], a1 = f1.anchors[0];
    // (the sheet lists the objectives as the app does: in reading order, down the map)
    const objAreas = [...L.objectives].map(ob => `Terrain area${ob.hostNos.length > 1 ? 's' : ''} ${ob.hostNos.join(' and ')}`).sort();
    check('print: the objectives are terrain objectives: "Objective | Its point | The objective", each one\'s terrain area; the key says which way up the map is, where to stand and what an objective is',
      JSON.stringify(sheet.objHead) === '["Objective","Its point","The objective"]' && JSON.stringify([...sheet.objAreas].sort()) === JSON.stringify(objAreas)
      && sheet.key.startsWith('Drawn as in the Event Companion: the short (44") edges at the top and bottom; stand at either one and it is the bottom.')
      && sheet.key.includes('(44" × 60")') && sheet.key.includes('Objectives are terrain objectives'), JSON.stringify({ h: sheet.objHead, a: sheet.objAreas, key: sheet.key }));
    check(`print: titled "Take and Hold vs Disruption · Layout B" (${B.deployment.name}); a row for each of the ${L.footprints.length} terrain areas and ${L.objectives.length} objectives; the map with every measurement`,
      sheet.h1 === 'Take and Hold vs Disruption · Layout B' && sheet.sub.includes(B.deployment.name) && sheet.pieces === L.footprints.length && sheet.objs === L.objectives.length
      && sheet.pills === VIEW.tapes(L, { measure: 'all' }).length
      && sheet.firstRow[0] === String(f1.no) && sheet.firstRow[4] === `${LAY.fmtLen(a1.x.d, 'in')} from ${a1.x.edge}, ${LAY.fmtLen(a1.y.d, 'in')} from ${a1.y.edge}`, JSON.stringify(sheet));
    // the map on the A4 page: upright (its viewBox taller than wide, as the Event Companion's page) and as large as the
    // page allows: 238 mm tall, the title, the map and the key on the first page
    const onPage = await page.evaluate(() => {
      const svg = document.querySelector('#print-sheet .ps-map svg'), r = svg.getBoundingClientRect(), [, , vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
      const drawnW = Math.min(r.width, r.height * vw / vh), drawnH = Math.min(r.height, r.width * vh / vw);
      return { boxW: Math.round(r.width), boxH: Math.round(r.height), drawnW: Math.round(drawnW), drawnH: Math.round(drawnH), vbW: vw, vbH: vh,
        keyBottom: Math.round(document.querySelector('#print-sheet .ps-key').getBoundingClientRect().bottom), tablesTop: Math.round(document.querySelector('#print-sheet .ps-tables').getBoundingClientRect().top) };
    });
    check(`print: the map upright on the A4 page, ${Math.round(onPage.drawnW / mm)} × ${Math.round(onPage.drawnH / mm)} mm (as tall as the page allows), the key under it on the same page`,
      onPage.vbH > 1.25 * onPage.vbW && onPage.drawnH >= 230 * mm && onPage.drawnH <= 238 * mm + 1 && onPage.drawnW >= 170 * mm && onPage.keyBottom <= 277 * mm, JSON.stringify(onPage));
    await shot(page, 'print_sheet', { fullPage: true });
    // the printed sheet itself (print media, the page size from the style sheet): A4 held upright, two pages (the map
    // with its key, then the tables)
    const pdf = await page.pdf({ path: join(SHOTS, 'terrain_print_sheet.pdf'), preferCSSPageSize: true, printBackground: true });
    const pdfTxt = pdf.toString('latin1'), boxes = [...pdfTxt.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map(m => [Number(m[1]), Number(m[2])]);
    const pages = (pdfTxt.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
    check(`print: the PDF is A4 portrait (${boxes[0]?.map(v => Math.round(v)).join(' × ')} pt), ${pages} pages: the map and its key, then the tables`,
      pages === 2 && boxes.length >= 1 && boxes.every(([w, h]) => Math.abs(w - 595.3) < 2 && Math.abs(h - 841.9) < 2), JSON.stringify({ pages, boxes }));
    // ...drawn at the size it prints (its labels and numbers print at their own size, not scaled down)
    check(`print: the map drawn ${await page.getAttribute('#print-sheet .ps-map svg', 'width')} px wide for ${onPage.drawnW} px on the page: its text prints at its own size`,
      Math.abs(Number(await page.getAttribute('#print-sheet .ps-map svg', 'width')) / onPage.drawnW - 1) < 0.03);
    // in centimetres (longer cells) too: still two pages, the objectives' table whole on the second
    await page.emulateMedia({ media: 'screen' });
    await page.selectOption('#tb-units', 'cm');
    await page.emulateMedia({ media: 'print' });
    const pdfCm = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
    const pagesCm = (pdfCm.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
    check(`print (cm): ${pagesCm} pages, the map and its key, then both tables`, pagesCm === 2 && (await page.textContent('#ps-pieces tbody tr td:nth-child(5)')).includes(' cm from '), String(pagesCm));
    await page.emulateMedia({ media: 'screen' });
    await page.selectOption('#tb-units', 'in');
    await page.setViewportSize(DESKTOP.viewport);
    check('print: back on screen, the set-up is as it was', await page.isVisible('#map-svg') && !(await page.isVisible('#print-sheet')));
    await ctx.close();
  }

  // ===== AR on a browser without WebXR: an in-page sheet
  if (want.has('ar')) {
    console.log('ar');
    const { ctx, page } = await newPage(browser, 'ar', PHONE);
    await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
    await page.waitForSelector('#map-svg');
    // every control a finger uses is at least 44 px each way on a touch screen (the steps, the toolbar, the card's
    // buttons, the rows and their Placed boxes, How to measure, the footer's links). (Measured here, in a fresh phone
    // context: after a full-page screenshot Playwright's Chromium stops reporting (pointer: coarse) for the context.)
    const small = await page.evaluate(() => [...document.querySelectorAll('button, a[href], summary, select, .chk')]
      .filter(e => e.checkVisibility() && !e.closest('#print-sheet, dialog, .chk'))
      .map(e => { const r = e.getBoundingClientRect(); return { el: e.id || e.getAttribute('class') || e.tagName, text: e.textContent.trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height), minH: getComputedStyle(e).minHeight }; })
      .filter(b => b.w < 44 || b.h < 44));
    check('ar (phone): every button, link and Placed box on the set-up is at least 44 px each way', small.length === 0 && await page.evaluate(() => matchMedia('(pointer: coarse)').matches), JSON.stringify(small));
    let dialogs = 0;
    page.on('dialog', () => { dialogs++; });
    await page.tap('#tb-ar');
    await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
    const s = await page.evaluate(() => ({ kind: document.getElementById('sheet').dataset.kind, text: document.getElementById('sheet').textContent.replace(/\s+/g, ' ') }));
    check('ar: AR without WebXR: an in-page sheet (not an alert) says what live AR needs', s.kind === 'ar-unsupported' && dialogs === 0
      && s.text.includes('Live AR needs Chrome on an Android phone or tablet with Google Play Services for AR.') && s.text.includes('use them with a tape measure'), JSON.stringify(s));
    await shot(page, 'ar_01_unsupported');
    await page.tap('#sheet-ok');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    check('ar: OK closes it; the map is still there, the focus back on AR', await page.isVisible('#map-svg') && (await focusedId(page)) === 'tb-ar', await focusedId(page));
    // from the keyboard: Enter on AR opens the sheet again (AR is never disabled while it starts: busy, not disabled),
    // Escape closes it, the focus back on AR
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    check('ar: from the keyboard: Enter on AR, Escape: the focus back on AR', (await focusedId(page)) === 'tb-ar' && !(await page.isDisabled('#tb-ar')), await focusedId(page));
    // How to measure, from the map's key (under the selected piece's card): a sheet with the four rules
    await page.tap('#map-notes [data-howto]');
    await page.waitForSelector('dialog#sheet[open][data-kind="howto"]', { timeout: 5000 });
    const how = await page.evaluate(() => document.getElementById('sheet').textContent.replace(/\s+/g, ' '));
    const orient = await page.textContent('#map-notes .orient');
    check('ar: in the map\'s key, which way up it is ("Drawn as in the Event Companion: the 44" edges at top and bottom."); "How to measure" there opens the rules: where to stand, square to the nearest edge, the marked points, terrain objectives',
      orient.startsWith('Drawn as in the Event Companion: the 44" edges at top and bottom.')
      && ['The map is drawn upright, as in the Event Companion: its top and bottom are the table\'s short (44") edges, its left and right the long (60") edges.',
        'Stand at either short edge and it is the bottom of the map', 'Every distance is square to the nearest table edge: "from left" and "from right" from a long (60") edge, "from top" and "from bottom" from a short (44") edge.',
        'two marked points, 1 and 2', 'Objectives are terrain objectives (11th edition)'].every(s => how.includes(s)), `${orient} | ${how.slice(0, 300)}`);
    await shot(page, 'ar_00_howto_sheet');
    await page.tap('#sheet-ok');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    check('ar: OK: the focus back on "How to measure"', await page.evaluate(() => document.activeElement?.matches('[data-howto]')));
    await ctx.close();
  }

  // ===== live AR on a STAND-IN WebXR device (as e2e-calc.mjs's 1.129: scripted hit-test points and anchors, cameras
  // set by the test, no ARCore and no camera image: the GL canvas is shown on a plain backdrop for the pictures). The
  // person stands at an edge and taps three corners; the layout must land where the PHYSICAL table puts it (each
  // piece and wall compared with armap.mjs's table and with the table laid out in the world here), never mirrored.
  if (want.has('arlive')) {
    console.log('arlive');
    const ARM = await import(new URL('../public/terrain/armap.mjs', import.meta.url).href);
    const L = LAY.cardLayout(LAY.layoutOptions('take-and-hold', 'disruption').find(o => o.letter === 'B').id);
    const N = L.footprints.length, order = L.footprints.map(f => f.no);
    const M = 0.0254;
    const fp = (no) => L.footprints.find(f => f.no === no);
    // world points (x, z) within tol metres
    const same = (a, b, tol = 0.0005) => !!a && !!b && a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < tol && Math.abs(p[2] - b[i][2]) < tol);
    const area2 = (pts) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
    // the stand-in device (an init script: no closures)
    const standIn = () => {
      window.__hit = null; window.__sessions = 0; window.__anchors = []; window.__drift = [0, 0, 0];
      const I = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      const P0 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.2, 0, 0, 0, -1, 1]);
      class FakeSession extends EventTarget {
        constructor() { super(); this.enabledFeatures = ['hit-test', 'local', 'dom-overlay', 'anchors']; this.renderState = {}; this.ended = false; }
        updateRenderState(s) { Object.assign(this.renderState, s); }
        async requestReferenceSpace() { return {}; }
        // (window.__endDuringStart: the session ends while AR is starting - the person backs out, or the system ends it)
        async requestHitTestSource() { if (window.__endDuringStart) { await this.end(); throw new DOMException('The session has ended.', 'InvalidStateError'); } return {}; }
        // (as a real session: no frame after the session ends, and a frame can be cancelled)
        requestAnimationFrame(cb) { return this.ended ? 0 : setTimeout(() => { if (!this.ended) cb(performance.now(), frame); }, 30); }
        cancelAnimationFrame(id) { clearTimeout(id); }
        async end() { if (this.ended) return; this.ended = true; this.dispatchEvent(new Event('end')); }
      }
      const frame = {
        getViewerPose: () => ({ views: [{ projectionMatrix: window.__P ?? P0, transform: { matrix: window.__V ?? I, inverse: { matrix: window.__Vi ?? I } } }] }),
        getHitTestResults: () => (window.__hit ? [{
          getPose: () => ({ transform: { position: { x: window.__hit[0], y: window.__hit[1], z: window.__hit[2] } } }),
          // an anchor where the hit is; window.__drift moves every anchor (ARCore correcting its map)
          createAnchor: async () => { const a = { anchorSpace: { at: [...window.__hit] }, deleted: false, delete() { this.deleted = true; } }; window.__anchors.push(a); return a; },
        }] : []),
        getPose: (space) => (space?.at ? { transform: { position: { x: space.at[0] + window.__drift[0], y: space.at[1] + window.__drift[1], z: space.at[2] + window.__drift[2] } } } : null),
      };
      window.XRWebGLLayer = class {
        constructor() { this.framebuffer = null; this.framebufferWidth = Math.round(innerWidth * devicePixelRatio); this.framebufferHeight = Math.round(innerHeight * devicePixelRatio); }
        getViewport() { return { x: 0, y: 0, width: this.framebufferWidth, height: this.framebufferHeight }; }
      };
      delete window.XRWebGLBinding; // (no WebXR layers on the stand-in: Three.js uses the XRWebGLLayer)
      Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async (mode, init) => { window.__init = init; window.__sessions++; return (window.__session = new FakeSession()); } }, configurable: true });
      window.__tap = () => window.__session.dispatchEvent(new Event('select'));
    };
    const BACKDROP = 'body.ar-on > #arg-canvas { display: block !important; position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 9998; background: #2f3a2c; }';
    // cameras (column-major, as WebXR gives them)
    const lookAt = (eye, at, up) => {
      const sub = (a, b) => a.map((v, i) => v - b[i]), nrm = (a) => { const l = Math.hypot(...a); return a.map(v => v / l); };
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const z = nrm(sub(eye, at)), x = nrm(cross(up, z)), y = cross(z, x);
      return { V: [...x, 0, ...y, 0, ...z, 0, ...eye, 1], Vi: [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1] };
    };
    const setCam = (page, P, { V, Vi }) => page.evaluate(([P, V, Vi]) => { window.__P = new Float32Array(P); window.__V = new Float32Array(V); window.__Vi = new Float32Array(Vi); }, [P, V, Vi]);
    // straight down, the far side up the screen: world (cx, cz) at screen (tx, ty) CSS px, s px per metre
    const topDown = async (page, [cx, , cz], s, tx, ty) => {
      const { W, H } = await page.evaluate(() => ({ W: innerWidth, H: innerHeight }));
      const w = W / s, h = H / s, n = 0.05, f = 10;
      await setCam(page, [2 / w, 0, 0, 0, 0, 2 / h, 0, 0, 0, 0, -2 / (f - n), 0, (tx / W) * 2 - 1, 1 - (ty / H) * 2, -(f + n) / (f - n), 1], lookAt([cx, 2, cz], [cx, 0, cz], [0, 0, -1]));
    };
    // a tablet held over the table, looking across it
    const perspective = async (page, eye, at, fovDeg) => {
      const { W, H } = await page.evaluate(() => ({ W: innerWidth, H: innerHeight }));
      const t = 1 / Math.tan((fovDeg * Math.PI) / 360), a = W / H, n = 0.01, f = 20;
      await setCam(page, [t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, (2 * f * n) / (n - f), 0], lookAt(eye, at, [0, 1, 0]));
    };
    // point the device at a spot and wait for a frame to read it (the ring there); tap = the screen tapped
    const aim = async (page, p) => {
      await page.evaluate((p) => { window.__hit = p; }, p);
      await page.waitForFunction((p) => { const h = window.__arg?.hit?.pos; return p ? !!h && h.every((v, i) => Math.abs(v - p[i]) < 1e-9) : !window.__arg?.hit; }, p);
    };
    const tapAt = async (page, p) => { await aim(page, p); await page.evaluate(() => window.__tap()); };
    const txt = (page, id) => page.evaluate((id) => document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() ?? null, id);
    const waitTxt = (page, id, want) => page.waitForFunction(([id, want]) => document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() === want, [id, want], { timeout: 5000 }).then(() => true, () => false);
    const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 5000 }).then(() => true, () => false);
    const corners = (page) => page.$$eval('#arg-diag [data-corner]', els => els.map(e => e.getAttribute('class').replace('arg-d-c ', '')));
    const smallButtons = (page) => page.$$eval('#arg-ov button', els => els.filter(b => b.checkVisibility()).map(b => { const r = b.getBoundingClientRect(); return { id: b.id, w: Math.round(r.width), h: Math.round(r.height) }; }).filter(b => b.w < 44 || b.h < 44));
    // the user's words for an edge, standing at the card's `near` edge (see arscene.mjs: checked there physically)
    const pillTexts = (f, units) => f.anchors.flatMap(a => [LAY.fmtLen(a.x.d, units), LAY.fmtLen(a.y.d, units)]).sort();
    // the focused piece's points in the bar (the text after each point's number)
    const flines = (page) => page.$$eval('#arg-flines .arg-fl', els => els.map(e => e.lastElementChild.textContent.replace(/\s+/g, ' ').trim()));
    const drawnAt = (page, kind, key) => page.evaluate(([kind, key]) => (kind === 'f' ? window.__arg.footprintWorld(key) : window.__arg.featureWorld(key)), [kind, key]);

    // 0. a browser with WebXR whose AR session will not start: the reason in a sheet, the page as it was
    {
      const { ctx, page } = await newPage(browser, 'arlive-fail', PHONE);
      await ctx.addInitScript(() => { Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => { throw new DOMException('The AR session was refused.', 'NotAllowedError'); } }, configurable: true }); });
      await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
      await page.waitForSelector('#map-svg');
      await page.tap('#tb-ar');
      await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
      const s = await page.evaluate(() => ({ kind: document.getElementById('sheet').dataset.kind, text: document.getElementById('sheet').textContent, on: document.body.classList.contains('ar-on'), ov: !!document.getElementById('arg-ov') }));
      check('arlive: a session that will not start: "Could not start AR" with the reason in a sheet; the page as it was', s.kind === 'ar-failed' && s.text.includes('The AR session was refused.') && !s.on && !s.ov, JSON.stringify(s));
      await ctx.close();
    }
    // 0b. a session that ends while AR is starting: nothing failed (no error sheet), the page is back as it was
    {
      const { ctx, page } = await newPage(browser, 'arlive-ended', PHONE);
      await ctx.addInitScript(standIn);
      await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
      await page.waitForSelector('#map-svg');
      await page.evaluate(() => { window.__endDuringStart = true; });
      await page.tap('#tb-ar');
      const back = await until(page, () => window.__sessions === 1 && window.__session?.ended && !window.__terrain.S.arBusy && !document.body.classList.contains('ar-on'));
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => ({ sheet: document.getElementById('sheet').open, ov: !!document.getElementById('arg-ov'), canvas: !!document.getElementById('arg-canvas'), map: !!document.getElementById('map-svg')?.checkVisibility(), ar: window.__terrain.S.ar, focus: document.activeElement?.id }));
      check('arlive: a session that ends while AR is starting: no error sheet, the overlay gone, the set-up back as it was (the focus on AR)',
        back && !s.sheet && !s.ov && !s.canvas && s.map && s.ar === false && s.focus === 'tb-ar', JSON.stringify(s));
      await ctx.close();
    }

    // 1. a tablet, from a long edge; ARCore reads the table 3% long
    {
      const k = 1.03;
      // the physical table in the world: 60" along x, 44" along z; the person stands at the z = 44" edge (a long one),
      // facing -z. tableFromTaps puts the card's left edge (X = 0, a long edge) in front of them: the card (X right along
      // the 44" edge, Y down along the 60" edge, the Event Companion's page) lies at x = Y (their left to right), z =
      // 44" - X (X from their edge to the far one)
      const W = (X, Y) => [Y * M * k, 0, (44 - X) * M * k];
      const { ctx, page } = await newPage(browser, 'arlive-tablet', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, hasTouch: true, colorScheme: 'dark' });
      await ctx.addInitScript(standIn);
      await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
      await page.waitForSelector('#map-svg');
      const sel0 = Number(await selKey(page));
      await topDown(page, W(22, 30), 380, 640, 425);
      await page.tap('#tb-ar');
      await page.waitForFunction(() => document.body.classList.contains('ar-on') && window.__arg && !window.__arg.ended);
      await page.addStyleTag({ content: BACKDROP });
      const init = await page.evaluate(() => ({ req: window.__init.requiredFeatures, opt: window.__init.optionalFeatures, root: window.__init.domOverlay?.root?.id, n: window.__sessions }));
      check('arlive: AR asks for hit-test, with dom-overlay (the buttons over the camera) and anchors when the phone has them',
        JSON.stringify(init.req) === '["hit-test"]' && init.opt.includes('dom-overlay') && init.opt.includes('anchors') && init.root === 'arg-ov' && init.n === 1, JSON.stringify(init));
      const st0 = await page.evaluate(() => ({ map: !!document.getElementById('map-svg')?.checkVisibility(), ov: !!document.getElementById('arg-ov')?.checkVisibility(), focus: window.__arg.focus, layers: window.__arg.layers }));
      check(`arlive: the page gives way to the AR overlay; it starts on the app's piece (${sel0}), walls and objectives on, measurements and zones off`,
        !st0.map && st0.ov && st0.focus === sel0 && JSON.stringify(st0.layers) === JSON.stringify({ walls: true, measurements: false, objectives: true, zones: false }), JSON.stringify(st0));
      check('arlive: step 1, find the table: "Move the phone slowly over the table"; the little map shows corner 1 next',
        (await txt(page, 'arg-big-t')) === 'Find the table' && (await txt(page, 'arg-msg')).startsWith('Move the phone slowly over the table')
        && JSON.stringify(await corners(page)) === '["next","todo","todo"]');
      await aim(page, W(0, 0));
      check('arlive: the ring on the table: "Tap corner 1 of 3", the corner on your left of the edge in front of you',
        await waitTxt(page, 'arg-big-t', 'Tap corner 1 of 3') && (await txt(page, 'arg-msg')).includes('the corner on your left of the edge in front of you'));
      // three taps in a line are not a table
      for (const Y of [0, 30, 60]) await tapAt(page, W(0, Y));
      const line = await page.evaluate(() => ({ t: !!window.__arg.table, n: window.__arg.corners.length, msg: document.getElementById('arg-msg').textContent }));
      check('arlive: three corners in a line: not a table, tap them again', !line.t && line.n === 0 && line.msg.includes('in a line'), JSON.stringify(line));
      // corner 1, then the ring on its way to corner 2: the edge being measured, live
      await tapAt(page, W(0, 0));
      await aim(page, W(0, 42));
      check(`arlive: corner 1 tapped: "Tap corner 2 of 3", the edge measured live (${LAY.fmtLen(42 * k, 'in')} from corner 1), corner 1 done on the little map`,
        await waitTxt(page, 'arg-big-t', 'Tap corner 2 of 3') && await until(page, (d) => document.getElementById('arg-msg').textContent.includes(d), `${LAY.fmtLen(42 * k, 'in')} from corner 1`)
        && JSON.stringify(await corners(page)) === '["done","next","todo"]');
      await page.waitForTimeout(150);
      await shot(page, 'ar_02_corners');
      await tapAt(page, W(0, 60));
      await tapAt(page, W(44, 60));
      await page.waitForFunction(() => !!window.__arg.table);
      const t1 = ARM.tableFromTaps(W(0, 0), W(0, 60), W(44, 60));
      const pinned = await page.evaluate(() => ({ near: window.__arg.table.near, edge: window.__arg.table.edge, table: document.getElementById('arg-table').textContent, warn: document.getElementById('arg-warn').textContent, prog: document.getElementById('arg-progress').textContent, diag: !!document.getElementById('arg-diag').checkVisibility(), live: document.getElementById('arg-live').textContent }));
      check(`arlive: 3 taps pin the table: "Table read as ${(60 * k).toFixed(1)}" × ${(44 * k).toFixed(1)}" – you are at a long edge", with a warning that it reads 3% out`,
        pinned.near === 'left' && pinned.edge === 'long' && pinned.table === `Table read as ${(60 * k).toFixed(1)}" × ${(44 * k).toFixed(1)}" – you are at a long edge`
        && pinned.warn.includes('(3% out)') && pinned.prog === `0 of ${N} placed` && !pinned.diag && pinned.live === pinned.table, JSON.stringify(pinned));
      // where everything is drawn: on armap's table, and on the physical table (the 3% fitted out)
      let fpOk = true, fpPhys = true, wallOk = true, wallPhys = true, nWalls = 0;
      for (const f of L.footprints) {
        const got = await drawnAt(page, 'f', f.no);
        fpOk &&= same(got, f.poly.map(([X, Y]) => t1.toWorld(X, Y)));
        fpPhys &&= same(got, f.poly.map(([X, Y]) => W(X, Y)), 0.001);
        for (const w of f.features) {
          const g = await drawnAt(page, 'w', w.id);
          nWalls++;
          wallOk &&= same(g, w.poly.map(([X, Y]) => t1.toWorld(X, Y)));
          wallPhys &&= same(g, w.poly.map(([X, Y]) => W(X, Y)), 0.001);
        }
      }
      check(`arlive: all ${N} terrain areas and ${nWalls} walls are drawn where armap.mjs's table puts them`, fpOk && wallOk);
      check('arlive: ... and that is where the physical table has them (to 1 mm; the 3% read error fitted out)', fpPhys && wallPhys);
      const drawn = await page.evaluate(() => ({ badges: window.__arg.labels('badge').map(Number).sort((a, b) => a - b), objectives: [...window.__arg.drawn.objectives].sort(), walls: window.__arg.drawn.walls.size }));
      check(`arlive: the numbers of the 2D map on every piece (${N}), the ${L.objectives.length} terrain objectives (each one's area ringed), every wall as a 3D ghost`,
        JSON.stringify(drawn.badges) === JSON.stringify([...order].sort((a, b) => a - b)) && JSON.stringify(drawn.objectives) === JSON.stringify(L.objectives.map(o => o.id).sort()) && drawn.walls === nWalls, JSON.stringify(drawn));
      // the outlines are FINE lines on each piece's exact edge (a thick band hid where the edge was): measure each
      // drawn ribbon's width from its first two vertices (both sides of its first segment, card inches)
      const widths = await page.evaluate(() => [...window.__arg.drawn.outlines.entries()].map(([no, m]) => {
        const a = m.geometry.attributes.position.array;
        return { no, w: Math.round(Math.hypot(a[0] - a[3], a[2] - a[5]) * 1000) / 1000, focus: no === window.__arg.focus };
      }));
      check(`arlive: every terrain area has a fine outline on its edge (${widths.length} of ${N}, the focused one ${widths.find(x => x.focus)?.w}" wide, the rest ${[...new Set(widths.filter(x => !x.focus).map(x => x.w))].join('/')}"; was 0.36" + a 1.1" halo)`,
        widths.length === N && widths.every(x => x.w > 0.05 && x.w <= 0.15), JSON.stringify(widths));
      // Where: the ring over the table, in inches from the person's own edges (10" from the left end, 20" from the far
      // edge: on the card 24" from its left edge, the person's, and 10" from its top)
      await aim(page, W(24, 10));
      check('arlive: Where: the ring at 10" from the left end and 20" from the far edge reads "10.0" from left · 20.0" from the far edge"',
        await waitTxt(page, 'arg-big-t', '10.0" from left · 20.0" from the far edge'));
      const f0 = fp(sel0);
      check(`arlive: the focused piece in the bar: "${sel0} of ${N} · ${f0.label}", where it goes in the person's words`,
        (await txt(page, 'arg-ftitle')) === `${sel0} of ${N} · ${f0.label}`
        // (at the card's left edge: the card's top is the person's left, its bottom their right, its right the far edge;
        // their left or right first)
        && JSON.stringify(await flines(page)) === JSON.stringify(f0.anchors.map(a => `${LAY.fmtLen(a.y.d, 'in')} from ${a.y.edge === 'top' ? 'left' : 'right'} · ${LAY.fmtLen(a.x.d, 'in')} from ${a.x.edge === 'left' ? 'your edge' : 'the far edge'}`)),
        JSON.stringify(await flines(page)));
      const small1 = await smallButtons(page);
      check('arlive: every button in the AR bars is at least 44 px', small1.length === 0, JSON.stringify(small1));
      // a tap on the AR bars is for the button, not the table (dom-overlay's beforexrselect cancelled there); a tap
      // anywhere else on the screen reaches the table
      const xrsel = await page.evaluate(() => {
        const fire = (id) => { const e = new Event('beforexrselect', { bubbles: true, cancelable: true }); document.getElementById(id).dispatchEvent(e); return e.defaultPrevented; };
        return { placed: fire('arg-placed'), tool: fire('arg-l-walls'), text: fire('arg-msg'), screen: fire('arg-ov') };
      });
      check('arlive: a tap on the AR bars (a button, a tool, the text) never reaches the table (beforexrselect cancelled); elsewhere on the screen it does',
        xrsel.placed && xrsel.tool && xrsel.text && !xrsel.screen, JSON.stringify(xrsel));
      // nothing changes: nothing is written to the AR bars (no restyle or repaint of the overlay with every frame)
      await until(page, () => !window.__arg.notice || window.__arg.notice.until < performance.now() - 150);
      // Watch for at least 800 ms AND until 10 frames were drawn (at most 3 s): a loaded CI runner draws the session's
      // frames slower, and a fixed 800 ms window then saw < 10 frames although the loop ran. The thresholds are the
      // same (>= 10 frames, 0 mutations); under load the mutation window only gets longer.
      const churn = await page.evaluate(() => new Promise((res) => {
        let n = 0;
        const frames0 = window.__arg.frames, t0 = performance.now();
        const mo = new MutationObserver((l) => { n += l.length; });
        mo.observe(document.getElementById('arg-ov'), { subtree: true, childList: true, attributes: true, characterData: true });
        const poll = () => {
          const ms = performance.now() - t0, frames = window.__arg.frames - frames0;
          if ((ms >= 800 && frames >= 10) || ms >= 3000) { mo.disconnect(); res({ mutations: n, frames, ms: Math.round(ms) }); } else setTimeout(poll, 50);
        };
        setTimeout(poll, 50);
      }));
      check(`arlive: the phone held still: ${churn.frames} frames drawn in ${churn.ms} ms, nothing written to the AR bars`, churn.frames >= 10 && churn.mutations === 0, JSON.stringify(churn));
      await page.waitForTimeout(150);
      await shot(page, 'ar_03_pinned');
      // the anchors: ARCore corrects its map by 2 cm, the corners follow, the layout with them
      check('arlive: each corner is anchored', await until(page, () => window.__arg.corners.length === 3 && window.__arg.corners.every(c => c.anchor)));
      await page.evaluate(() => { window.__drift = [0.02, 0, 0]; });
      const shifted = f0.poly.map(([X, Y]) => { const p = W(X, Y); return [p[0] + 0.02, 0, p[2]]; });
      const followed = await until(page, ([no, want]) => { const g = window.__arg.footprintWorld(no); return g.every((p, i) => Math.abs(p[0] - want[i][0]) < 0.001 && Math.abs(p[2] - want[i][2]) < 0.001); }, [sel0, shifted]);
      await page.evaluate(() => { window.__drift = [0, 0, 0]; });
      const back = await until(page, ([no, want]) => { const g = window.__arg.footprintWorld(no); return g.every((p, i) => Math.abs(p[0] - want[i][0]) < 0.001 && Math.abs(p[2] - want[i][2]) < 0.001); }, [sel0, f0.poly.map(([X, Y]) => W(X, Y))]);
      check('arlive: when ARCore moves the anchored corners 2 cm, the layout follows them (and back)', followed && back);

      // the focus stepper; the app's selection follows (the 2D page, hidden under AR, is not drawn again until AR ends)
      const i0 = order.indexOf(sel0), n1 = order[i0 + 1];
      await page.evaluate(() => { window.__map0 = document.getElementById('map-svg'); window.__card0 = document.getElementById('sel-card').innerHTML; });
      await page.tap('#arg-next');
      check(`arlive: ▶ focuses the next piece (${n1}); the app selects it too`, await until(page, (n) => window.__arg.focus === n && window.__terrain.S.sel === n, n1)
        && await waitTxt(page, 'arg-ftitle', `${n1} of ${N} · ${fp(n1).label}`));
      await page.tap('#arg-prev');
      check(`arlive: ◀ goes back to ${sel0}`, await until(page, (n) => window.__arg.focus === n && window.__terrain.S.sel === n, sel0));
      // Placed: marks it (saved: the checklist), and the focus moves on to the next piece not placed
      await page.tap('#arg-placed');
      const placed1 = await until(page, ([p, n, id]) => window.__arg.placed.has(p) && window.__arg.focus === n && window.__terrain.store.placed[id]?.f.includes(p)
        && window.__terrain.S.sel === n && JSON.parse(localStorage.getItem('w40k_terrain_v1')).placed[id].f.includes(p), [sel0, n1, L.id]);
      const hidden2d = await page.evaluate(() => ({ map: document.getElementById('map-svg') === window.__map0, card: document.getElementById('sel-card').innerHTML === window.__card0 }));
      check('arlive: while AR runs the hidden 2D page is not drawn again (its map and card as they were)', hidden2d.map && hidden2d.card, JSON.stringify(hidden2d));
      // (drawn again on the next frame)
      await until(page, (p) => window.__arg.drawn.numbers.get(p).userData.state === 'placed', sel0);
      const green = await page.evaluate((p) => ({ fill: window.__arg.drawn.footprints.get(p).material.color.getHexString(), badge: window.__arg.drawn.numbers.get(p).userData.state, prog: document.getElementById('arg-progress').textContent }), sel0);
      check(`arlive: Placed ✓ marks ${sel0} placed (green on the table, "1 of ${N} placed", saved in the checklist) and moves on to ${n1}`,
        placed1 && green.fill === '2e9e5b' && green.badge === 'placed' && green.prog === `1 of ${N} placed`, JSON.stringify(green));
      await page.tap('#arg-prev');
      await until(page, (n) => window.__arg.focus === n, sel0);
      const pressed = await page.getAttribute('#arg-placed', 'aria-pressed');
      await page.tap('#arg-placed');
      const unplaced = await until(page, ([p, N, id]) => !window.__arg.placed.has(p) && window.__arg.focus === p && !window.__terrain.store.placed[id].f.includes(p)
        && document.getElementById('arg-progress').textContent === `0 of ${N} placed`, [sel0, N, L.id]);
      await page.tap('#arg-placed');
      const replaced = await until(page, ([p, n]) => window.__arg.placed.has(p) && window.__arg.focus === n, [sel0, n1]);
      check('arlive: on a placed piece Placed shows pressed; a tap un-marks it (the checklist too), another marks it again', pressed === 'true' && unplaced && replaced);

      // Measurements: the focused piece's tapes from its nearest edges, the numbers of layout.mjs
      await page.tap('#arg-l-measurements');
      const f1 = fp(n1);
      await until(page, () => window.__arg.layers.measurements && window.__arg.labels('pill').length > 0);
      const m1 = await page.evaluate(() => ({ pills: window.__arg.labels('pill').sort(), pins: window.__arg.labels('pin').sort(), pressed: document.getElementById('arg-l-measurements').getAttribute('aria-pressed') }));
      check(`arlive: Measurements on: piece ${n1}'s ${2 * f1.anchors.length} tapes read ${pillTexts(f1, 'in').join(', ')} (layout.mjs), its points numbered`,
        JSON.stringify(m1.pills) === JSON.stringify(pillTexts(f1, 'in')) && JSON.stringify(m1.pins) === JSON.stringify(f1.anchors.length > 1 ? ['1', '2'] : []) && m1.pressed === 'true', JSON.stringify(m1));
      // a closer look at it from above
      // (the far edge, the card's right one, 200 px from the top of the screen; the piece a little right of the middle)
      const c1 = f1.centroid;
      await topDown(page, W(c1[0], c1[1] - 3), 700, 640, 200 + (44 - c1[0]) * 700 * M * k);
      await aim(page, W(c1[0], c1[1]));
      await page.waitForTimeout(200);
      await shot(page, 'ar_04_focus_measure');
      await topDown(page, W(22, 30), 380, 640, 425);

      // a tap on a piece on the table focuses it
      // (one on the person's half of the table: the card's left half)
      const t5 = L.footprints.find(f => f.no !== sel0 && f.no !== n1 && f.anchors.length === 1 && f.centroid[0] < 22) ?? L.footprints[4];
      await tapAt(page, W(t5.centroid[0], t5.centroid[1]));
      check(`arlive: a tap on piece ${t5.no} on the table focuses it; the app's selection follows`, await until(page, (n) => window.__arg.focus === n && window.__terrain.S.sel === n, t5.no));
      // All: no focus, every piece measured (the 2D map's measure-all tapes); again: back to the piece
      await page.tap('#arg-all');
      const allTapes = VIEW.tapes(L, { measure: 'all', objectives: true });
      const allOk = await until(page, (n) => window.__arg.focus === null && window.__arg.labels('pill').length === n, allTapes.length);
      const all = await page.evaluate(() => ({ title: document.getElementById('arg-ftitle').textContent, placedOff: document.getElementById('arg-placed').disabled, pills: window.__arg.labels('pill').sort() }));
      check(`arlive: All: "All ${N} pieces", Placed off, every piece measured (${allTapes.length} tapes, the 2D map's)`,
        allOk && all.title === `All ${N} pieces` && all.placedOff && JSON.stringify(all.pills) === JSON.stringify(allTapes.map(t => LAY.fmtLen(t.d, 'in')).sort()), JSON.stringify({ title: all.title, n: all.pills.length }));
      await page.tap('#arg-all');
      check(`arlive: All again: back to piece ${t5.no}`, await until(page, (n) => window.__arg.focus === n, t5.no));
      // the layers
      await page.tap('#arg-l-walls');
      const wallsOff = await until(page, () => !window.__arg.layers.walls && [...window.__arg.drawn.walls.values()].every(m => !m.parent.visible));
      await page.tap('#arg-l-walls');
      const wallsOn = await until(page, () => window.__arg.layers.walls && [...window.__arg.drawn.walls.values()].every(m => m.parent.visible));
      await page.tap('#arg-l-zones');
      const zonesOn = await until(page, () => window.__arg.layers.zones && document.getElementById('arg-l-zones').getAttribute('aria-pressed') === 'true');
      await page.tap('#arg-l-zones');
      await page.tap('#arg-l-objectives');
      const objOff = await until(page, () => !window.__arg.layers.objectives && document.getElementById('arg-l-objectives').getAttribute('aria-pressed') === 'false');
      await page.tap('#arg-l-objectives');
      check('arlive: the Walls, Zones and Objectives layers switch on and off', wallsOff && wallsOn && zonesOn && objOff && await until(page, () => window.__arg.layers.objectives && !window.__arg.layers.zones));
      // a tablet held over the table at the person's edge (Measurements off)
      await page.tap('#arg-l-measurements');
      // (the ring 4" to the person's right of the piece and 2" further from them)
      await aim(page, W(t5.centroid[0] + 2, t5.centroid[1] + 4));
      await perspective(page, [30 * M * k, 0.55, 44 * M * k + 0.55], W(24, 27), 60);
      await page.waitForTimeout(300);
      await shot(page, 'ar_05_perspective');
      await topDown(page, W(22, 30), 380, 640, 425);
      // Turn 180°: the layout turned on the same corners (the person's edge now the card's right one); Where still reads
      // the person's own edges
      await aim(page, W(24, 10));
      await page.tap('#arg-flip');
      await page.waitForFunction(() => window.__arg.table?.near === 'right');
      const t1f = ARM.tableFromTaps(W(0, 0), W(0, 60), W(44, 60), { flip: true });
      const turned = await drawnAt(page, 'f', sel0);
      // (the ring is read on the next frame)
      const ringTurned = await until(page, () => { const r = window.__arg.ring; return !!r && Math.abs(r[0] - 20) < 0.01 && Math.abs(r[1] - 50) < 0.01; });
      const ring = await page.evaluate(() => window.__arg.ring);
      check('arlive: Turn 180°: every piece is drawn turned (armap.mjs\'s turned table; on the physical table, (X, Y) → (44 − X, 60 − Y))',
        same(turned, f0.poly.map(([X, Y]) => t1f.toWorld(X, Y))) && same(turned, f0.poly.map(([X, Y]) => W(44 - X, 60 - Y)), 0.001));
      check('arlive: ... and Where still reads "10.0" from left · 20.0" from the far edge" (the same spot, the person\'s own edges)',
        ringTurned && await waitTxt(page, 'arg-big-t', '10.0" from left · 20.0" from the far edge'), JSON.stringify(ring));
      await page.tap('#arg-flip');
      await page.waitForFunction(() => window.__arg.table?.near === 'left');
      // ↺ Corners: tap them again
      const anchorsBefore = await page.evaluate(() => window.__anchors.length);
      await page.tap('#arg-redo');
      const redo = await until(page, () => !window.__arg.table && window.__arg.corners.length === 0 && window.__anchors.every(a => a.deleted) && /^Tap corner 1 of 3$/.test(document.getElementById('arg-big-t').textContent));
      for (const p of [W(0, 0), W(0, 60), W(44, 60)]) await tapAt(page, p);
      const again = await until(page, ([n, p]) => !!window.__arg.table && window.__arg.focus === n && window.__arg.placed.has(p), [t5.no, sel0]);
      check('arlive: ↺ Corners: the table is let go (its anchors deleted) and the three taps pin it again; the focus and the placed marks stay', anchorsBefore >= 3 && redo && again);
      // End AR: everything goes, the page comes back as the AR left it
      await page.tap('#arg-end');
      await page.waitForFunction(() => !document.body.classList.contains('ar-on'));
      const end = await page.evaluate(() => ({
        ov: !!document.getElementById('arg-ov'), canvas: !!document.getElementById('arg-canvas'), map: !!document.getElementById('map-svg')?.checkVisibility(),
        ar: window.__terrain.S.ar, ended: window.__arg.ended, anchors: window.__anchors.every(a => a.deleted), prog: document.getElementById('progress-text').textContent,
        sel: document.getElementById('sel-card').dataset.key, row: !!document.querySelector(`#row-f${window.__terrain.S.sel}.sel`), focus: document.activeElement?.id,
      }));
      check(`arlive: End AR: the overlay and the GL canvas go, every anchor deleted; the set-up is drawn again as AR left it: "1 of ${N} placed", piece ${t5.no} selected (the focus on AR)`,
        !end.ov && !end.canvas && end.map && end.ar === false && end.ended && end.anchors && end.prog === `1 of ${N} placed` && end.sel === String(t5.no) && end.row && end.focus === 'tb-ar', JSON.stringify(end));
      // and AR starts again
      await page.tap('#tb-ar');
      const restart = await until(page, () => document.body.classList.contains('ar-on') && window.__sessions === 2 && !window.__arg.ended && !window.__arg.table && !!document.getElementById('arg-diag')?.checkVisibility());
      await page.tap('#arg-end');
      check('arlive: a second AR session starts afresh (corners to tap) and ends cleanly', restart && await until(page, () => !document.body.classList.contains('ar-on') && !document.getElementById('arg-ov') && window.__terrain.S.ar === false));
      await ctx.close();
    }

    // 2. a phone in portrait, from a short edge, in centimetres, Measurements on in the app
    {
      // the physical table: 44" along x, 60" along z; the person stands at a short edge (world z = 60"), facing -z.
      // tableFromTaps puts the card's bottom edge (Y = 60, a short edge) in front of them, as the 2D map says to read it
      // (How to measure: stand at either short edge and it is the bottom of the map): the card's left edge on their
      // left, its right edge on their right; card (X, Y) lies at x = X (their left to right), z = Y
      const W = (X, Y) => [X * M, 0, Y * M];
      const { ctx, page } = await newPage(browser, 'arlive-phone', PHONE);
      await ctx.addInitScript(standIn);
      await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
      await page.waitForSelector('#map-svg');
      await page.selectOption('#tb-units', 'cm');
      await page.tap('#tb-measure');
      await page.waitForSelector('#map-svg.measure-all');
      const f2 = L.footprints.find(f => f.anchors.length === 2) ?? L.footprints[1];
      await page.tap(`#row-f${f2.no} .piece-main`);
      await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), f2.no);
      await page.evaluate(() => window.scrollTo(0, 0));
      await topDown(page, W(22, 30), 330, 206, 448);
      await page.tap('#tb-ar');
      await page.waitForFunction(() => document.body.classList.contains('ar-on') && window.__arg && !window.__arg.ended);
      await page.addStyleTag({ content: BACKDROP });
      const st = await page.evaluate(() => ({ focus: window.__arg.focus, units: window.__arg.units, m: window.__arg.layers.measurements }));
      check(`arlive (phone): AR starts on the app's piece (${f2.no}), in cm, with Measurements on as in the app`, st.focus === f2.no && st.units === 'cm' && st.m, JSON.stringify(st));
      for (const p of [W(0, 60), W(44, 60), W(44, 0)]) await tapAt(page, p);
      await page.waitForFunction(() => !!window.__arg.table);
      const t2 = await page.evaluate(() => ({ near: window.__arg.table.near, edge: window.__arg.table.edge, table: document.getElementById('arg-table').textContent, warn: document.getElementById('arg-warn').textContent }));
      check('arlive (phone): from a short edge: "Table read as 60.0" × 44.0" – you are at a short edge", no warning',
        t2.near === 'bottom' && t2.edge === 'short' && t2.table === 'Table read as 60.0" × 44.0" – you are at a short edge' && t2.warn === '', JSON.stringify(t2));
      let phys = true, kept = true, nW = 0;
      for (const f of L.footprints) {
        phys &&= same(await drawnAt(page, 'f', f.no), f.poly.map(([X, Y]) => W(X, Y)));
        for (const w of f.features) {
          const g = await drawnAt(page, 'w', w.id);
          phys &&= same(g, w.poly.map(([X, Y]) => W(X, Y)));
          // seen from above both are y-down: the same turn means the same hand (an L ruin is never mirrored)
          kept &&= Math.sign(area2(w.poly)) === Math.sign(area2(g.map(p => [p[0], p[2]])));
          nW++;
        }
      }
      check(`arlive (phone): every piece and wall (${nW}) lands where the physical table has it, and no L ruin is mirrored`, phys && kept);
      // (8" from the right side and 10" from the far edge: on the card 8" from its right edge, 10" from its top)
      await aim(page, W(36, 10));
      check(`arlive (phone): Where in cm from the person's edges: "${LAY.fmtLen(8, 'cm')} from right · ${LAY.fmtLen(10, 'cm')} from the far edge"`,
        await waitTxt(page, 'arg-big-t', `${LAY.fmtLen(8, 'cm')} from right · ${LAY.fmtLen(10, 'cm')} from the far edge`));
      // at the card's bottom edge: the card's left and right are the person's, its bottom their own edge, its top the
      // far one - the words the 2D map uses, but 'your edge' / 'the far edge' for bottom / top; their left or right first
      const word = { left: 'left', right: 'right', top: 'the far edge', bottom: 'your edge' };
      const lines = f2.anchors.map(a => `${LAY.fmtLen(a.x.d, 'cm')} from ${word[a.x.edge]} · ${LAY.fmtLen(a.y.d, 'cm')} from ${word[a.y.edge]}`);
      const m2 = { pills: await page.evaluate(() => window.__arg.labels('pill').sort()), lines: await flines(page) };
      check(`arlive (phone): piece ${f2.no}'s points in the person's words ("${lines.join('", "')}") and its tapes in cm (${pillTexts(f2, 'cm').join(', ')})`,
        JSON.stringify(m2.lines) === JSON.stringify(lines) && JSON.stringify(m2.pills) === JSON.stringify(pillTexts(f2, 'cm')), JSON.stringify(m2));
      const small2 = await smallButtons(page);
      check('arlive (phone): every button in the AR bars is at least 44 px', small2.length === 0, JSON.stringify(small2));
      // closer, over the piece (the person's edge at the bottom, their left edge on the left)
      await topDown(page, W(f2.centroid[0], f2.centroid[1]), 600, 310, 380);
      // (the ring 5" to the person's right of the piece and 7" further from them)
      await aim(page, W(f2.centroid[0] + 5, f2.centroid[1] - 7));
      await page.waitForTimeout(200);
      await shot(page, 'ar_06_phone_short_edge');
      await page.tap('#arg-end');
      check('arlive (phone): End AR: back on the set-up, in cm, the piece still selected', await until(page, (no) => !document.body.classList.contains('ar-on') && !!document.getElementById('map-svg')?.checkVisibility()
        && document.getElementById('sel-card')?.dataset.key === String(no) && document.getElementById('tb-units').value === 'cm', f2.no));
      await ctx.close();
    }
  }

  // ===== a phone held sideways: two columns, the map fits the screen
  if (want.has('landscape')) {
    console.log('landscape');
    const { ctx, page } = await newPage(browser, 'landscape', SIDEWAYS);
    const L = LAY.cardLayout(LAY.layoutOptions('take-and-hold', 'disruption').find(o => o.letter === 'B').id);
    await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
    await page.waitForSelector('#map-svg');
    // the set-up gets the whole height: no app header (the toolbar has the way back), the map as tall as the screen
    // under the toolbar, its numbers apart
    const geo = await page.evaluate(() => {
      const m = document.getElementById('map-svg').getBoundingClientRect(), p = document.querySelector('.panel').getBoundingClientRect();
      const tb = document.querySelector('.toolbar').getBoundingClientRect();
      const nums = [...document.querySelectorAll('#map-svg .tm-badge circle')].map(c => c.getBoundingClientRect());
      let touching = 0;
      for (let i = 0; i < nums.length; i++) for (let j = i + 1; j < nums.length; j++) {
        const a = nums[i], b = nums[j];
        if (Math.hypot((a.left + a.right - b.left - b.right) / 2, (a.top + a.bottom - b.top - b.bottom) / 2) < (a.width + b.width) / 2 - 0.5) touching++;
      }
      return { mapRight: Math.round(m.right), mapTop: Math.round(m.top), mapBottom: Math.round(m.bottom), mapW: Math.round(m.width), mapH: Math.round(m.height), panelLeft: Math.round(p.left), vh: innerHeight,
        tbBottom: Math.round(tb.bottom), header: getComputedStyle(document.querySelector('.top')).display, back: !!document.getElementById('tb-back')?.checkVisibility(), touching };
    });
    // (the map is portrait, drawn upright: on a screen this low its height sets its size, the whole height under the
    // toolbar)
    check(`landscape: no app header on the set-up ("Layouts" in the toolbar instead); the map drawn upright (${geo.mapW} × ${geo.mapH} px) beside the selected piece, as tall as the screen under the toolbar, whole on it, its numbers apart`,
      geo.header === 'none' && geo.back && geo.panelLeft >= geo.mapRight - 1 && geo.mapTop >= geo.tbBottom - 1 && geo.mapBottom <= geo.vh
      && geo.mapH > 1.25 * geo.mapW && geo.mapH >= 0.85 * (geo.vh - geo.tbBottom) && geo.touching === 0, JSON.stringify(geo));
    await shot(page, 'landscape_01_setup');
    // lower phones held sideways (Pixel 7, Galaxy S9, iPhone SE): the map gives way to the height - whole on the screen
    // under the toolbar, at the top of the page and at its end (it stays beside the checklist to the last row)
    {
      const mapBox = () => page.evaluate(() => { const m = document.getElementById('map-svg').getBoundingClientRect(), tb = document.querySelector('.toolbar').getBoundingClientRect(); return { top: Math.round(m.top), bottom: Math.round(m.bottom), w: Math.round(m.width), h: Math.round(m.height), tb: Math.round(tb.bottom), vh: innerHeight }; });
      const whole = (b) => b.top >= b.tb - 1 && b.bottom <= b.vh;
      const low = [];
      for (const [w, h] of [[863, 360], [740, 360], [667, 375]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForFunction(() => document.getElementById('map-svg').getBoundingClientRect().bottom <= innerHeight, null, { timeout: 5000 }).catch(() => {});
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(150);
        const top = await mapBox(page);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForTimeout(150);
        const end = await mapBox(page);
        low.push({ size: `${w}x${h}`, top, end, ok: whole(top) && whole(end) && top.h > 1.25 * top.w });
      }
      check(`landscape: lower phones held sideways (863×360, 740×360, 667×375): the map whole on the screen (${low.map(x => `${x.top.w}×${x.top.h}`).join(', ')} px), at the top of the page and at its end`,
        low.every(x => x.ok), JSON.stringify(low));
      await page.setViewportSize(SIDEWAYS.viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction((h) => Math.round(document.getElementById('map-svg').getBoundingClientRect().height) === h, geo.mapH, { timeout: 5000 }).catch(() => {});
    }
    // a row further down the checklist: the map stays beside it (sticky), the selected piece's card comes into view
    const lastNo = L.footprints[L.footprints.length - 1].no;
    await page.locator(`#row-f${lastNo} .piece-main`).scrollIntoViewIfNeeded();
    await page.tap(`#row-f${lastNo} .piece-main`);
    await page.waitForFunction((no) => document.getElementById('sel-card')?.dataset.key === String(no), lastNo);
    // (the smooth scroll back up the long list)
    await page.waitForFunction(() => { const c = document.getElementById('sel-card').getBoundingClientRect(), tb = document.querySelector('.toolbar').getBoundingClientRect(); return c.top >= tb.bottom - 1 && c.top <= tb.bottom + 24; }, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => {
      const m = document.getElementById('map-svg').getBoundingClientRect(), c = document.getElementById('sel-card').getBoundingClientRect(), tb = document.querySelector('.toolbar').getBoundingClientRect();
      return { scrolled: Math.round(scrollY), mapTop: Math.round(m.top), mapBottom: Math.round(m.bottom), cardTop: Math.round(c.top), tbBottom: Math.round(tb.bottom), vh: innerHeight };
    });
    check(`landscape: piece ${lastNo} tapped low in the checklist: the map still beside it, whole, and the piece's card scrolled into view`,
      after.scrolled > 0 && after.mapTop >= after.tbBottom - 1 && after.mapBottom <= after.vh && after.cardTop >= after.tbBottom - 1 && after.cardTop <= after.tbBottom + 24, JSON.stringify(after));
    await shot(page, 'landscape_03_row_tapped');
    // Measurements on: what fits on the map, no label on another; how many are left out heads the checklist
    await page.tap('#tb-measure');
    await page.waitForSelector('#map-svg.measure-all');
    await page.evaluate(() => window.scrollTo(0, 0));
    // (a map this small - under 6 px to the inch - would be buried under every piece's labels: only the selected
    // piece's are drawn, and the key beside it says so)
    const fit = await labelFit(page, '#map-notes');
    const selTapes = VIEW.tapes(L, { measure: 'selected', selected: Number(await selKey(page)) }).length;
    check(`landscape: Measurements on, the map ${fit.mapW} px wide: only the selected piece's ${selTapes} labels drawn (none on another, text ${fit.textPx} px), the ${fit.hidden} others said so beside it`,
      fit.sparse && fit.over === 0 && fit.drawn === selTapes && fit.drawn + fit.hidden === fit.tapes && fit.textPx >= 9
      && fit.capShown && fit.cap.startsWith('On a map this small only the selected piece\'s measurements are drawn'), JSON.stringify(fit));
    await shot(page, 'landscape_04_measurements');
    await page.tap('#tb-measure');
    // the way back: Layouts in the toolbar; the three layouts side by side
    await page.tap('#tb-back');
    await waitScreen(page, 'layout');
    const cards = await page.$$eval('.lcard', els => els.map(e => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height) }; }));
    check('landscape: "Layouts" goes back to the three layouts, side by side (one row, not one tall column)',
      cards.length === 3 && cards.every(c => Math.abs(c.top - cards[0].top) <= 1) && Math.max(...cards.map(c => c.h)) <= 412, JSON.stringify(cards));
    await shot(page, 'landscape_02_layouts');
    await page.tap('.step[data-step="matchup"]');
    await waitScreen(page, 'matchup');
    await shot(page, 'landscape_02_matchup');
    await ctx.close();
  }

  // ===== offline: the service worker keeps the whole app; with the network off it still opens
  if (want.has('offline')) {
    console.log('offline');
    const swSrc = readFileSync(join(here, '..', 'public', 'terrain', 'sw.js'), 'utf8');
    const shell = [...swSrc.slice(swSrc.indexOf('const SHELL = ['), swSrc.indexOf('];', swSrc.indexOf('const SHELL = ['))).matchAll(/'([^']+)'/g)]
      .map(m => (m[1].startsWith('/') ? m[1] : `/terrain/${m[1].slice(2)}`));
    const cacheName = `w40k-terrain-${TERRAIN_VERSION}`;
    const { ctx, page } = await newPage(browser, 'offline', PHONE);
    await page.goto(`${BASE}/terrain/#/take-and-hold/disruption/B`);
    await page.waitForSelector('#map-svg');
    check(`offline: the footer shows the version (${TERRAIN_VERSION})`, (await page.textContent('#version')) === TERRAIN_VERSION);
    let cached = [];
    for (let i = 0; i < 100; i++) {
      cached = await page.evaluate(async (name) => {
        if (!(await caches.keys()).includes(name)) return [];
        return (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname);
      }, cacheName);
      if (shell.every(f => cached.includes(f))) break;
      await page.waitForTimeout(200);
    }
    const missing = shell.filter(f => !cached.includes(f));
    check(`offline: the service worker cached every file of the app in ${cacheName}`, missing.length === 0, `missing: ${missing.join(', ')}`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('#map-svg', { timeout: 15000 });
    const L = LAY.cardLayout(LAY.layoutOptions('take-and-hold', 'disruption').find(o => o.letter === 'B').id);
    check('offline: with the network off the set-up opens, the map whole', await page.locator('#map-svg .tm-badge').count() === L.footprints.length
      && await page.evaluate(() => !!navigator.serviceWorker.controller));
    await page.tap('#tb-ar');
    await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
    // (this browser has no WebXR: a module that loaded says exactly that; one that did not load would say why not)
    const off = await page.evaluate(() => ({ kind: document.getElementById('sheet').dataset.kind, text: document.getElementById('sheet').textContent }));
    check('offline: AR loads its module from the cache too (the "not available here" sheet, not a failed load)', off.kind === 'ar-unsupported' && !/Failed to fetch|import/i.test(off.text), JSON.stringify(off));
    await page.tap('#sheet-ok');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    await ctx.setOffline(false);

    // a new version takes over this page while it is in use (a new worker; here one at another script address, as an
    // update does): a bar offers to reload, and AR reloads into the new version first (its module would not match the
    // ones this page runs)
    await page.tap('#tb-measure');
    await page.tap('#tb-measure');
    const took = await page.evaluate(async () => {
      const was = navigator.serviceWorker.controller?.scriptURL;
      await navigator.serviceWorker.register('./sw.js?takeover=1', { updateViaCache: 'none' });
      for (let i = 0; i < 100 && navigator.serviceWorker.controller?.scriptURL === was; i++) await new Promise(r => setTimeout(r, 100));
      return navigator.serviceWorker.controller?.scriptURL ?? null;
    });
    await page.waitForSelector('#update-banner', { timeout: 10000 }).catch(() => {});
    check('offline: a new version takes over the page in use: "A new version of Terrain Setup is ready." with Reload', !!took && took.includes('takeover=1')
      && (await page.textContent('#update-banner')).includes('A new version of Terrain Setup is ready.') && await page.evaluate(() => window.__terrain.S.stale), String(took));
    await page.tap('#tb-ar');
    await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
    const upd = await page.evaluate(() => ({ kind: document.getElementById('sheet').dataset.kind, title: document.getElementById('sheet-title').textContent, buttons: [...document.querySelectorAll('#sheet button')].map(b => b.textContent), on: document.body.classList.contains('ar-on') }));
    check('offline: AR after the new version: "Terrain Setup has been updated" (Reload / Not now), no AR on the old page', upd.kind === 'ar-update' && upd.title === 'Terrain Setup has been updated'
      && JSON.stringify(upd.buttons) === '["Reload","Not now"]' && !upd.on, JSON.stringify(upd));
    await shot(page, 'offline_02_update_before_ar');
    await page.tap('#sheet-ok');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    check('offline: Not now: the sheet closes, the page as it was (the focus on AR)', (await focusedId(page)) === 'tb-ar' && await page.isVisible('#map-svg'));
    // (the worker back at its own address, as it would be after a real update: the reloaded page registers it again)
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      for (let i = 0; i < 100 && !navigator.serviceWorker.controller?.scriptURL.endsWith('/terrain/sw.js'); i++) await new Promise(r => setTimeout(r, 100));
    });
    await page.tap('#tb-ar');
    await page.waitForSelector('dialog#sheet[open][data-kind="ar-update"]', { timeout: 10000 });
    await Promise.all([page.waitForEvent('load'), page.tap('#sheet-reload')]);
    await page.waitForSelector('#map-svg', { timeout: 15000 });
    const fresh = await page.evaluate(() => ({ stale: window.__terrain.S.stale, banner: !!document.getElementById('update-banner'), hash: location.hash }));
    await page.tap('#tb-ar');
    await page.waitForSelector('dialog#sheet[open]', { timeout: 10000 });
    check('offline: Reload: the same set-up on the new version, and AR goes on from there', !fresh.stale && !fresh.banner && fresh.hash === '#/take-and-hold/disruption/B'
      && (await page.getAttribute('#sheet', 'data-kind')) === 'ar-unsupported', JSON.stringify(fresh));
    await ctx.close();
  }

  check('no console errors or page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) {
  failures++;
  console.error('E2E error', e);
} finally {
  server.kill();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}
