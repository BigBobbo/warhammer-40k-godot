import { open, resume, settle, state, phase, avail, buttons, shot, takeHandoff } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page); await settle(page, 1);
const uid = process.argv[2] ?? 'U_BIG_MEK_WITH_SHOKK_ATTACK_GUN_A';
const av = await avail(page);
console.log('shooters:', av.filter((a) => a.type === 'SELECT_SHOOTER').map((a) => a.actor_unit_id ?? a.unit_id).join(','));
await page.evaluate((id) => window.__game.selectUnit(id), uid); await page.waitForTimeout(300);
const sel = page.locator(`#game button[data-action-type="SELECT_SHOOTER"][data-unit="${uid}"]`).first();
if (await sel.count()) { await sel.click(); await page.waitForTimeout(600); await takeHandoff(page); }
console.log('BUTTONS:', (await buttons(page)).filter((b) => !b.startsWith('|') && !/Use$/.test(b)).join(' ; ').slice(0, 1500));
const wr = await page.locator('#game').evaluate((g) => [...g.querySelectorAll('.weapon-row, #shoot-targets, .uk-prompt-panel')].map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 300)));
console.log('WEAPONS/TARGETS:', JSON.stringify(wr, null, 1));
await shot(page, `p22-shoot-${uid}`);
console.log('errors', errors.length, errors.slice(0, 2));
await ctx.close();
