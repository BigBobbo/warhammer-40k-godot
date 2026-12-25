// Z4-6 repro: hot-seat `orks` preset (Ghazghkull + a preset Warlord Warboss) vs adeptus_custodes, Formations.
import { open, ready, GAME, phase, buttons, shot, avail } from './lib.mjs';
const { ctx, page } = await open();
await page.goto(`${GAME}/`); await ready(page);
await page.click('#btn-new'); await page.waitForSelector('#btn-start');
await page.selectOption('#mode', 'hotseat');
await page.selectOption('#p1-army', 'orks');
await page.selectOption('#p2-army', 'adeptus_custodes');
await page.click('#btn-start');
await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
console.log(JSON.stringify(await phase(page)));
const av = await avail(page);
console.log('engine offers warlord:', av.filter((a) => a.type === 'DESIGNATE_WARLORD').map((a) => a.unit_id).join(','));
const bs = await buttons(page);
console.log('buttons (warlord/confirm):\n ' + bs.filter((b) => /WARLORD|CONFIRM_FORMATIONS|Warlord/i.test(b)).join('\n '));
console.log('all action buttons:', bs.filter((b) => b.split('|')[1]).length);
console.log([...new Set(bs.map((b) => b.split('|')[1]).filter(Boolean))].join(','));
await shot(page, 'ghaz-01-formations');
const off = page.locator('#offboard-units button[data-unit="U_GHAZGHKULL_THRAKA_A"]');
console.log('ghaz off-board button:', await off.count());
if (await off.count()) { await off.click(); await page.waitForTimeout(400); }
console.log('unit actions:', await page.locator('#actions').textContent());
await shot(page, 'ghaz-02-selected');
await ctx.close();
