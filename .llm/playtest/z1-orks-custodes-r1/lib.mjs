import { chromium } from '/home/user/warhammer-40k-godot/web/node_modules/playwright/index.mjs';
export const S = '/tmp/claude-0/s/494198057284/scratchpad/play';
export const GAME = 'http://127.0.0.1:19481/game';
export async function open() {
  const ctx = await chromium.launchPersistentContext(`${S}/profile`, { executablePath: '/opt/pw-browsers/chromium', viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const page = ctx.pages()[0] ?? await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => { errors.push(String(e)); if (errors.length <= 1) console.log('PAGEERROR', String(e.stack ?? e).slice(0, 1500)); else if (errors.length % 20 === 0) console.log('PAGEERRORS so far', errors.length); });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.log('CONSOLE', m.text().slice(0, 300)); } });
  return { ctx, page, errors };
}
export const ready = (page) => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
export const state = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.getState())));
export const avail = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.availableActions())));
export const phase = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__game.phase())));
export async function buttons(page) {
  return page.locator('#game button:visible').evaluateAll((bs) => bs.map((b) => `${b.dataset.ui ?? ''}|${b.dataset.actionType ?? ''}|${b.textContent.trim().slice(0, 70)}${b.disabled ? ' (disabled)' : ''}`));
}
export async function shot(page, name) { await page.screenshot({ path: `${S}/${name}.png` }); console.log('shot', `${S}/${name}.png`); }
export async function lines(page, n = 30) { return page.evaluate((n) => (window.__game.lines ?? []).slice(-n), n); }
export async function gameLog(page) { return page.locator('#game').evaluate((g) => [...g.querySelectorAll('.log-line, .game-log li, [data-log-line]')].map((x) => x.textContent.trim()).slice(-40)); }
export async function takeHandoff(page) {
  const b = page.locator('#handoff button');
  if (await b.count()) { const t = await b.textContent(); await b.click(); await page.waitForTimeout(300); return t; }
  return null;
}
export async function resume(page) {
  await page.goto(`${GAME}/`); await ready(page);
  await page.click('#resume button[data-resume]');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForTimeout(500);
  await takeHandoff(page);
}
export async function clickAct(page, type, text, nth = 0) {
  const b = page.locator(`#game button[data-action-type="${type}"]`, { hasText: text }).nth(nth);
  if (!(await b.count())) { console.log('MISSING', type, text, nth); return false; }
  await b.click(); await page.waitForTimeout(400); await takeHandoff(page); return true;
}
/** Board inches → page coordinates (the board svg is in px, 40 px per inch). */
export async function toScreen(page, xIn, yIn) {
  return page.evaluate(([x, y]) => {
    const svg = document.querySelector('#board-host svg');
    const pt = svg.createSVGPoint(); pt.x = x * 40; pt.y = y * 40;
    const sp = pt.matrixTransform(svg.getScreenCTM());
    return { x: sp.x, y: sp.y };
  }, [xIn, yIn]);
}
export const inside = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};
/** Decline every window/prompt that belongs to Player `other` (and take the handoffs) until the page is `me`'s seat. */
export async function settle(page, me = 1) {
  for (let i = 0; i < 25; i++) {
    await takeHandoff(page);
    const who = await page.locator('#game').evaluate((g) => (g.textContent.match(/You: P(\d)/) ?? [])[1]);
    const pr = page.locator('button:visible', { hasText: /^No stratagem$/ }).first();
    if (Number(who) !== me && await pr.count()) { await pr.click(); await page.waitForTimeout(500); continue; }
    const dw = page.locator('#decline-window');
    if (Number(who) !== me && await dw.count()) { await dw.click(); await page.waitForTimeout(500); continue; }
    const waiting = await page.locator('#game').evaluate((g) => /Waiting for Player \d/.test(g.textContent));
    if (Number(who) === me && !waiting) return true;
    await page.waitForTimeout(400);
  }
  return false;
}
