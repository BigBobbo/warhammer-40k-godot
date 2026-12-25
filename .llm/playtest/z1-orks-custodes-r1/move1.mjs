import { open, resume, settle, state, phase, avail, buttons, shot, takeHandoff, toScreen } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page); await settle(page, 1);
const uid = process.argv[2] ?? 'U_BOYZ_A';
const how = process.argv[3] ?? 'BEGIN_NORMAL_MOVE';
const dy = Number(process.argv[4] ?? -5);
await page.evaluate((id) => window.__game.selectUnit(id), uid); await page.waitForTimeout(300);
console.log('UNIT BUTTONS:', (await buttons(page)).filter((b) => !b.startsWith('|')).join(' ; '));
const b = page.locator(`#game button[data-action-type="${how}"]:visible`).first();
if (await b.count()) { await b.click(); await page.waitForTimeout(600); } else console.log('no', how, 'button');
console.log('AFTER BEGIN:', (await buttons(page)).filter((b) => !b.startsWith('|')).join(' ; '));
const extra = await page.locator('#game').evaluate((g) => [...g.querySelectorAll('#take-to-skies, #group-select, #move-info, .move-budget, [id*="advance"], .decision, .uk-prompt-panel, .dialog')].map((x) => `${x.id}: ${x.textContent.replace(/\s+/g, ' ').trim().slice(0, 200)}`));
console.log('EXTRA:', JSON.stringify(extra));
if (process.argv[5] === 'skies') { const cb = page.locator('#take-to-skies input'); if (await cb.count()) { await cb.check(); await page.waitForTimeout(300); console.log('took to the skies'); } }
// group select all then drag the first model dy inches
const all = page.locator('button[data-ui="group-all"]'); if (await all.count()) { await all.click(); await page.waitForTimeout(200); }
const s = await state(page);
const m = s.units[uid].models.find((x) => x.alive !== false);
const from = await toScreen(page, m.position.x / 40, m.position.y / 40);
const to = await toScreen(page, m.position.x / 40, m.position.y / 40 + dy);
await page.mouse.move(from.x, from.y); await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(from.x + (to.x - from.x) * i / 10, from.y + (to.y - from.y) * i / 10);
await page.mouse.up(); await page.waitForTimeout(600);
console.log('AFTER DRAG:', (await buttons(page)).filter((b) => !b.startsWith('|')).join(' ; '));
const conf = page.locator('#game button[data-action-type="CONFIRM_UNIT_MOVE"]:visible, #game button:visible', { hasText: /Confirm move|CONFIRM_UNIT_MOVE/ }).first();
if (await conf.count()) { await conf.click(); await page.waitForTimeout(600); console.log('confirmed'); }
await settle(page, 1);
const s2 = await state(page);
console.log('moved:', JSON.stringify(s.units[uid].models[0].position), '->', JSON.stringify(s2.units[uid].models[0].position), 'flags', JSON.stringify(Object.keys(s2.units[uid].flags).filter((k) => /move|advanc/.test(k))));
await shot(page, `p17-move-${uid}`);
console.log('errors', errors.length, errors.slice(0, 2));
await ctx.close();
