import { open, resume, settle, phase, avail, shot } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page); console.log('settled', await settle(page, 1));
let ph = await phase(page); console.log(JSON.stringify(ph));
const want = process.argv[2];
if (ph.name !== want) {
  const end = page.locator('button:visible', { hasText: /^End .*Phase$/ }).first();
  if (await end.count()) { await end.click(); await page.waitForTimeout(500); const ep = page.locator('button:visible', { hasText: /^End phase$/ }).first(); if (await ep.count()) await ep.click(); await page.waitForTimeout(800); }
  console.log('settled', await settle(page, 1));
}
ph = await phase(page); console.log(JSON.stringify(ph));
console.log('AVAIL:', (await avail(page)).map((a) => `${a.type} ${a.unit_id ?? a.actor_unit_id ?? ''}`).join(' | ').slice(0, 1500));
await shot(page, `p20-${ph.name}`);
console.log('errors', errors.length);
await ctx.close();
