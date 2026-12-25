import { chromium } from '/home/user/warhammer-40k-godot/web/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:19482/game/'); await page.waitForSelector('body[data-ready="1"]');
await page.click('#btn-new'); await page.waitForSelector('#btn-start');
await page.selectOption('#mode', 'hotseat'); await page.selectOption('#p1-army', 'orks_taktikal'); await page.selectOption('#p2-army', 'adeptus_custodes');
await page.click('#btn-start'); await page.waitForSelector('#game #board-host svg');
// formations via dispatch for speed of the probe
for (const p of [1, 2]) {
  const s = await page.evaluate(() => window.__game.getState());
  if (p === 1) await page.evaluate(() => window.__game.dispatch({ type: 'DESIGNATE_WARLORD', unit_id: 'U_GHAZGHKULL_THRAKA_A', player: 1 }));
  console.log(JSON.stringify(await page.evaluate((p) => window.__game.dispatch({ type: 'CONFIRM_FORMATIONS', player: p }), p)).slice(0, 200));
}
for (let i = 0; i < 6; i++) { const a = await page.evaluate(() => window.__game.availableActions()); const r = a.find((x) => /ROLL_OFF|CHOOSE|DEPLOY_FIRST/.test(x.type)); if (!r) break; console.log(r.type, JSON.stringify(await page.evaluate((r) => window.__game.dispatch(r), r)).slice(0, 150)); }
const s = await page.evaluate(() => window.__game.getState());
console.log('phase', JSON.stringify(await page.evaluate(() => window.__game.phase())));
const z = s.board.deployment_zones.map((z) => [z.player, JSON.stringify(z.poly).slice(0, 200)]); console.log(z);
console.log('objs', JSON.stringify(s.board.objectives.map((o) => [o.id, o.position])));
const a = await page.evaluate(() => window.__game.availableActions()); console.log('deploy', JSON.stringify(a.find((x) => x.type === 'DEPLOY_UNIT')).slice(0, 300));
await browser.close();
