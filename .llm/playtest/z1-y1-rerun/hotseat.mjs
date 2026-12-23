// Y1's ask (2026-12-23): rerun hot-seat Orks vs Custodes on Y1's head and report (a) whether objective control now
// changes at phase ends, (b) whether the Beacon / War Cry hot-seat deadlock is gone.
// Real clicks throughout: New game (hot-seat), the Battle Formations form, the roll-offs, deployment by placement
// clicks (each unit as close to its seat's home objective as the zone allows), then every phase: prompts declined,
// End-phase buttons clicked, the hot-seat hand-off cover taken. Each phase change logs objective_control_state.
// A stall (the same state hash and no clickable progress for 12 passes) is reported with what the page shows.
//   node hotseat.mjs [URL] [P1 army] [P2 army] [rounds]
import { chromium } from '/home/user/warhammer-40k-godot/web/node_modules/playwright/index.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
const URL = process.argv[2] ?? 'http://127.0.0.1:19482/game/';
const P1 = process.argv[3] ?? 'orks_taktikal';
const P2 = process.argv[4] ?? 'adeptus_custodes';
const ROUNDS = Number(process.argv[5] ?? 3);
const OUT = '/tmp/claude-0/s/494198057284/scratchpad/play/y1rerun';
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => { errors.push(String(e)); if (errors.length <= 3) console.log('PAGEERROR', String(e.stack ?? e).slice(0, 800)); });
const log = [];
const say = (s) => { console.log(s); log.push(s); };
const st = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.getState())));
const ph = () => page.evaluate(() => window.__game.phase());
const av = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.availableActions())));
const shot = async (n) => { await page.screenshot({ path: `${OUT}/${n}.png` }); say(`shot ${OUT}/${n}.png`); };
async function handoff() {
  const b = page.locator('#handoff button:visible');
  if (await b.count()) { await b.first().click(); await page.waitForTimeout(250); return true; }
  return false;
}
async function toScreen(x, y) {
  return page.evaluate(([x, y]) => {
    const svg = document.querySelector('#board-host svg');
    const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
    const sp = pt.matrixTransform(svg.getScreenCTM());
    return { x: sp.x, y: sp.y };
  }, [x, y]);
}
const inside = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};
const ocLine = (s) => JSON.stringify(s.mission_manager?.objective_control_state ?? null);

// --- new game
await page.goto(URL); await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
await page.click('#btn-new'); await page.waitForSelector('#btn-start');
await page.selectOption('#mode', 'hotseat');
await page.selectOption('#p1-army', P1);
await page.selectOption('#p2-army', P2);
await page.click('#btn-start');
await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
say(`new game: hot-seat ${P1} vs ${P2}`);

// --- formations (Y1's form)
for (let i = 0; i < 12; i++) {
  await handoff();
  const p = await ph();
  if (p.name !== 'FORMATIONS') break;
  const form = page.locator('.uk-hud-prompt').filter({ hasText: 'Declare Battle Formations' }).first();
  if (!(await form.count())) { await page.waitForTimeout(400); continue; }
  const title = (await form.textContent()).slice(0, 60);
  await form.locator('[data-uk-submit="assign"]').click();
  await page.waitForTimeout(600);
  const refusal = page.locator('.uk-hud-prompt').filter({ hasText: /CONFIRM_FORMATIONS: / }).first();
  if (await refusal.count()) {
    const msg = ((await refusal.textContent()).match(/CONFIRM_FORMATIONS: ([^\n]*?must be your Warlord)/) ?? [])[1] ?? '';
    const who = (msg.match(/^(.*) has Supreme Commander/) ?? [])[1];
    say(`formations: ${title.split('Declare')[0].trim()} refused: "${msg}"`);
    if (!who) { await shot('formations-refused'); break; }
    // the player picks that CHARACTER in the WARLORD DESIGNATION dropdown (Godot FormationsDeclarationDialog)
    const f2 = page.locator('.uk-hud-prompt').filter({ hasText: 'Declare Battle Formations' }).first();
    const v = await f2.locator('select[data-uk-assign="warlord"] option', { hasText: who }).first().getAttribute('value');
    await f2.locator('select[data-uk-assign="warlord"]').selectOption(v);
    await f2.locator('[data-uk-submit="assign"]').click();
    await page.waitForTimeout(600);
    say(`formations: picked ${who} as Warlord, confirmed`);
    continue;
  }
  say(`formations: ${title.split('Declare')[0].trim()} confirmed`);
}

// --- roll-offs + deployment by placement clicks, near the seat's home objective
async function answerPrompt() {
  // one-button roll-off / attacker-defender choice prompts (.uk-hud-prompt), the HUD's own buttons
  const pr = page.locator('.uk-hud-prompt:visible button:visible').first();
  if (await pr.count()) { const t = (await pr.textContent()).trim(); await pr.click(); await page.waitForTimeout(400); return t; }
  return null;
}
for (let step = 0; step < 120; step++) {
  await handoff();
  const p = await ph();
  if (!['ROLL_OFF', 'DEPLOYMENT', 'FORMATIONS', 'FIRST_TURN_ROLLOFF', 'REDEPLOYMENT'].includes(p.name)) break;
  const a = await av();
  const dep = a.find((x) => x.type === 'DEPLOY_UNIT');
  if (!dep) {
    const t = await answerPrompt();
    if (t) { say(`  ${p.name}: clicked "${t}"`); continue; }
    const btn = page.locator('#game button[data-action-type]:not([disabled])').filter({ hasText: /Roll|End|Confirm|Skip|Done|first|second/i }).first();
    if (await btn.count()) { const t2 = (await btn.textContent()).trim(); await btn.click(); await page.waitForTimeout(400); say(`  ${p.name}: clicked "${t2}"`); continue; }
    say(`  ${p.name}: nothing to click; avail ${[...new Set(a.map((x) => x.type))].join(',')}`); await shot('setup-stuck'); break;
  }
  const s = await st();
  const uid = String(dep.unit_id);
  const owner = Number(s.units[uid].owner);
  await page.locator(`#offboard-units button[data-unit="${uid}"]`).click();
  await page.waitForTimeout(150);
  // Taktikal Know-wotz "Split Unit?" (Godot: before deployment): keep the unit whole
  const whole = page.locator('button:visible', { hasText: /^Deploy as \d+$/ }).first();
  if (await whole.count()) { say(`  ${s.units[uid].meta.name}: split prompt -> "${(await whole.textContent()).trim()}"`); await whole.click(); await page.waitForTimeout(300); }
  const place = page.locator('#place');
  if (await place.count()) await place.click();
  else if (!(await page.locator('#game').evaluate((g) => /Placing — move over your deployment zone/.test(g.textContent)))) { say(`  no Place button for ${uid}`); await shot('deploy-no-place'); break; }
  // deployment_zones polys are in inches, objectives / model positions in px (40 px per inch)
  const poly = s.board.deployment_zones.find((z) => z.player === owner).poly.map((q) => ({ x: q.x * 40, y: q.y * 40 }));
  const home = (s.board.objectives ?? []).filter((o) => /home/.test(o.id)).find((o) => inside(poly, o.position.x, o.position.y))
    ?? (s.board.objectives ?? []).find((o) => inside(poly, o.position.x, o.position.y));
  const cands = [];
  for (let y = 60; y < 2400; y += 50) for (let x = 60; x < 1760; x += 50) if (inside(poly, x, y)) cands.push({ x, y, d: home ? Math.hypot(x - home.position.x, y - home.position.y) : 0 });
  cands.sort((p, q) => p.d - q.d);
  // skip spots next to models already set up (the board places the whole unit around the cursor)
  const placed = Object.values(s.units).flatMap((u) => (u.status !== 0 ? (u.models ?? []) : [])).filter((m) => m.alive && m.position).map((m) => m.position);
  const clear = (c, r) => placed.every((q) => Math.hypot(q.x - c.x, q.y - c.y) > r);
  const big = (s.units[uid].models ?? []).length;
  // the ghost formation spreads right / down of the cursor: keep its footprint inside the zone
  const w = big > 5 ? 280 : 120, h = big > 5 ? 160 : 80;
  const fits = (c) => inside(poly, c.x + w, c.y) && inside(poly, c.x, c.y + h) && inside(poly, c.x + w, c.y + h) && inside(poly, c.x - 40, c.y - 40);
  const pool = cands.filter((c) => fits(c) && clear(c, big > 5 ? 200 : 90));
  let ok = false;
  for (const c of [...pool, ...cands.filter(fits)].slice(0, 220)) {
    const sp = await toScreen(c.x, c.y);
    await page.mouse.move(sp.x, sp.y); await page.mouse.click(sp.x, sp.y);
    await page.waitForTimeout(80);
    const status = await page.evaluate((id) => window.__game.getState().units[id].status, uid);
    if (status !== 0) { ok = true; say(`  P${owner} deployed ${s.units[uid].meta.name} ${(c.d / 40).toFixed(1)}" from ${home?.id ?? '-'}`); break; }
  }
  if (!ok) {
    // no room found by this driver: the board's own alternative, Strategic Reserves (Godot's deployment panel offers it too)
    await page.locator('button:visible', { hasText: /^Cancel$/ }).first().click().catch(() => {});
    const res = page.locator('#game button[data-action-type="PLACE_IN_RESERVES"]:not([disabled])').first();
    if (await res.count()) { await res.click(); await page.waitForTimeout(400); say(`  P${owner} ${s.units[uid].meta.name}: no placement found -> Strategic Reserves`); continue; }
    say(`  P${owner} ${uid}: no legal placement found`); await shot('deploy-fail'); break;
  }
}
{ const s = await st(); say(`after set-up: phase ${(await ph()).name}, objective_control_state ${ocLine(s)}`); }
await shot('01-after-setup');

// --- the turns
let lastKey = '';
let lastHash = '';
let still = 0;
const ocLog = [];
for (let i = 0; i < 900; i++) {
  await handoff();
  const p = await ph();
  if (p.battleRound > ROUNDS || p.name === 'GAME_OVER') { say(`reached ${JSON.stringify(p)}`); break; }
  const key = `R${p.battleRound} P${p.activePlayer} ${p.name}`;
  if (key !== lastKey) {
    const s = await st();
    ocLog.push(`${key}: ${ocLine(s)}`);
    say(`PHASE ${key}  oc=${ocLine(s)}`);
    lastKey = key;
  }
  const hash = await page.evaluate(() => String(window.__game.getPath('meta') ? JSON.stringify(window.__game.getState()).length : ''));
  // prompts first (decline / no stratagem / keep roll / skip)
  const decline = page.locator('button:visible').filter({ hasText: /^(No stratagem|Decline|Don't use|Skip|Keep Roll|Keep roll|Keep the roll|Skip \(no action this turn\)|Continue|OK|Done)$/ }).first();
  if (await decline.count()) {
    const t = (await decline.textContent()).trim();
    const ctxt = await decline.evaluate((b) => { let n = b; for (let k = 0; k < 5 && n.parentElement; k++) n = n.parentElement; return n.textContent.replace(/\s+/g, ' ').trim().slice(0, 160); });
    say(`  [${key}] prompt "${t}": ${ctxt}`);
    await decline.click(); await page.waitForTimeout(350); still = 0; continue;
  }
  const dw = page.locator('#decline-window:visible');
  if (await dw.count()) { say(`  [${key}] decline window`); await dw.click(); await page.waitForTimeout(350); still = 0; continue; }
  const endConfirm = page.locator('button:visible', { hasText: /^End phase$/ }).first();
  if (await endConfirm.count()) { await endConfirm.click(); await page.waitForTimeout(450); still = 0; continue; }
  const end = page.locator('#game button[data-action-type^="END_"]:not([disabled]):visible').first();
  if (await end.count()) { await end.click(); await page.waitForTimeout(450); still = 0; continue; }
  const endTop = page.locator('button:visible:not([disabled])', { hasText: /^End .*Phase$/ }).first();
  if (await endTop.count()) { await endTop.click(); await page.waitForTimeout(450); still = 0; continue; }
  const confirm = page.locator('#game button[data-action-type^="CONFIRM_"]:not([disabled]):visible').first();
  if (await confirm.count()) { await confirm.click(); await page.waitForTimeout(450); still = 0; continue; }
  const skip = page.locator('#game button[data-action-type^="SKIP_"]:not([disabled]):visible').first();
  if (await skip.count()) { await skip.click(); await page.waitForTimeout(450); still = 0; continue; }
  // units the phase still asks about (battle-shock tests etc.): select the first off-list actor
  const a = await av();
  const unitAct = a.find((x) => /^(BATTLE_SHOCK_TEST|ROLL_BATTLE_SHOCK|SKIP_|REMAIN_STATIONARY)/.test(String(x.type)) && (x.unit_id || x.actor_unit_id));
  if (unitAct && !unitAct.unit_id) unitAct.unit_id = unitAct.actor_unit_id;
  if (unitAct) { await page.evaluate((id) => window.__game.selectUnit(id), unitAct.unit_id); await page.waitForTimeout(250); const b = page.locator(`#game button[data-action-type="${unitAct.type}"]:not([disabled])`).first(); if (await b.count()) { await b.click(); await page.waitForTimeout(350); still = 0; continue; } }
  if (hash === lastHash) still += 1; else still = 0;
  lastHash = hash;
  if (still >= 12) {
    const txt = await page.locator('#game').evaluate((g) => g.textContent.replace(/\s+/g, ' ').slice(0, 700));
    say(`STALL at ${key}: avail ${[...new Set(a.map((x) => x.type))].join(',')}\n  page: ${txt}`);
    const diag = await page.evaluate(() => {
      const g = window.__game;
      const pl = g.play ?? g.app?.play ?? null;
      const room = pl?.local?.room ?? pl?.local ?? g.app?.local?.room ?? null;
      let waiting = null;
      try { waiting = room && typeof room.waitingOn === 'function' ? room.waitingOn() : null; } catch (e) { waiting = 'err ' + e; }
      const st = g.getState();
      const body = document.body.innerText;
      const decs = (room?.decisions ?? room?.room?.decisions ?? null);
      return JSON.stringify({ pendingWindow: g.pendingWindow(), waiting, roomKeys: room ? Object.keys(room).slice(0, 30) : null, decisions: decs ? JSON.parse(JSON.stringify(decs)).map((d) => ({ kind: d.kind, player: d.player, data: Object.keys(d.data ?? {}) })) : null, rapidOnPage: (body.match(/[^\n]*Rapid Ingress[^\n]*/g) ?? []).slice(0, 8), prompts: [...document.querySelectorAll('.uk-hud-prompt, .decision, #decisions, [data-ui="room-decide"]')].map((e) => e.textContent.trim().slice(0, 120)), lines: (g.lines ?? []).slice(-15), seatShown: (document.body.textContent.match(/You: P(\d)/) ?? [])[1], movement: Object.fromEntries(Object.entries(st.phase_state?.movement ?? {}).filter(([k, v]) => /await|pending|window|_ork|reroll/i.test(k) && v && (typeof v !== 'object' || Object.keys(v).length))) }, null, 1);
    });
    say(`  DIAG ${diag}`);
    writeFileSync(`${OUT}/stall-state.json`, JSON.stringify(await st()));
    await shot('stall');
    break;
  }
  await page.waitForTimeout(400);
}
const s = await st();
say(`final ${JSON.stringify(await ph())} oc=${ocLine(s)} vp P1 ${s.players?.['1']?.vp} P2 ${s.players?.['2']?.vp}`);
await shot('99-final');
say(`page errors: ${errors.length}`);
writeFileSync(`${OUT}/log.txt`, log.join('\n') + '\n\nOBJECTIVE CONTROL BY PHASE\n' + ocLog.join('\n') + '\n');
writeFileSync(`${OUT}/final-state.json`, JSON.stringify(s));
await browser.close();
