import { open, phase, buttons, shot, avail, state, resume, clickAct, takeHandoff } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page);
console.log(JSON.stringify(await phase(page)));
const av = await avail(page);
console.log('avail', av.map((a) => `${a.type} ${a.unit_id ?? ''} ${a.reserve_type ?? ''}`).join(' | '));
const before = errors.length;
await page.locator('#offboard-units button[data-unit="U_SHIELD_CAPTAIN_JETBIKE_A"]').click(); await page.waitForTimeout(300);
const b = page.locator('#deploy button[data-action-type="PLACE_IN_RESERVES"]', { hasText: 'Strategic' });
console.log('reserves button:', await b.count());
if (await b.count()) { await b.click(); await page.waitForTimeout(800); }
console.log('new page errors:', errors.length - before);
await takeHandoff(page);
console.log(JSON.stringify(await phase(page)));
console.log('avail', [...new Set((await avail(page)).map((a) => a.type))].join(','));
await shot(page, 'p07-after-last-deploy');
await ctx.close();
