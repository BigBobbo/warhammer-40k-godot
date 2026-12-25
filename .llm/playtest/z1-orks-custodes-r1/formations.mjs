import { open, ready, GAME, phase, buttons, shot, avail, state } from './lib.mjs';
const { ctx, page } = await open();
await page.goto(`${GAME}/`); await ready(page);
await page.click('#resume button[data-resume]');
await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
const clickAct = async (type, text, nth = 0) => {
  const b = page.locator(`#game button[data-action-type="${type}"]`, { hasText: text }).nth(nth);
  if (!(await b.count())) { console.log('MISSING', type, text, nth); return false; }
  await b.click(); await page.waitForTimeout(300); return true;
};
await clickAct('DECLARE_LEADER_ATTACHMENT', 'Attach Warboss to Nobz');
await clickAct('DECLARE_LEADER_ATTACHMENT', 'Attach Painboy to Boyz', 0);
await clickAct('DECLARE_LEADER_ATTACHMENT', 'Attach Weirdboy to Boyz', 0);
const s1 = await state(page);
console.log('formations P1:', JSON.stringify(s1.phase_state?.formations?.player_formations?.['1']));
console.log((await buttons(page)).filter((b) => /EMBARK|RESERVE|CONFIRM/.test(b)).join('\n'));
await shot(page, 'p02-formations-attached');
await clickAct('CONFIRM_FORMATIONS', 'Confirm');
await page.waitForTimeout(500);
console.log('phase', JSON.stringify(await phase(page)));
// P2 Custodes: confirm as is
console.log('P2 avail:', (await avail(page)).map((a) => a.type).join(','));
await clickAct('CONFIRM_FORMATIONS', 'Confirm');
await page.waitForTimeout(800);
console.log('phase', JSON.stringify(await phase(page)));
console.log((await buttons(page)).filter((b) => !b.startsWith('|')).slice(0, 40).join('\n'));
console.log('avail:', (await avail(page)).map((a) => a.type + ' ' + (a.description ?? '')).slice(0, 40).join('\n  '));
await shot(page, 'p03-after-formations');
await ctx.close();
