import { open, resume, settle, state, phase, avail, buttons, shot, takeHandoff } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page); await settle(page, 1);
const s = await state(page);
console.log('deffkoptas flags:', JSON.stringify(s.units.U_DEFFKOPTAS_A.flags), 'meta invuln', s.units.U_DEFFKOPTAS_A.meta.stats?.invuln ?? s.units.U_DEFFKOPTAS_A.meta.invuln);
await page.evaluate(() => window.__game.selectUnit('U_DEFFKOPTAS_A')); await page.waitForTimeout(300);
// reset deffkopta move
const reset = page.locator('#game button[data-action-type="RESET_UNIT_MOVE"]:visible').first(); if (await reset.count()) { await reset.click(); await page.waitForTimeout(400); }
await page.locator('button:visible', { hasText: /^End Movement Phase$/ }).first().click(); await page.waitForTimeout(500);
const ep = page.locator('button:visible', { hasText: /^End phase$/ }).first(); if (await ep.count()) await ep.click();
await page.waitForTimeout(900);
for (let i = 0; i < 6; i++) {
  await settle(page, 1);
  const prs = await page.locator('#game').evaluate((g) => [...g.querySelectorAll('.uk-prompt-panel, .dialog')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean));
  if (prs.length) console.log('PROMPT:', prs.join(' || ').slice(0, 600));
  const ph = await phase(page); console.log(JSON.stringify(ph));
  if (ph.name === 'SHOOTING') break;
  const no = page.locator('button:visible', { hasText: /^(No stratagem|Decline)$/ }).first();
  if (await no.count()) { await no.click(); await page.waitForTimeout(600); } else break;
}
console.log('AVAIL:', (await avail(page)).map((a) => `${a.type} ${a.unit_id ?? a.actor_unit_id ?? ''}`).join(' | ').slice(0, 1200));
await shot(page, 'p18-shooting-start');
console.log('errors', errors.length, errors.slice(0, 2));
await ctx.close();
