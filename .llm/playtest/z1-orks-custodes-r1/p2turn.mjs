import { open, phase, buttons, shot, avail, state, resume, clickAct, takeHandoff } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page);
const seen = [];
let lastKey = '';
for (let i = 0; i < 60; i++) {
  await takeHandoff(page);
  const ph = await phase(page);
  const key = `${ph.name}/${ph.activePlayer}/${ph.battleRound}`;
  if (key !== lastKey) { console.log('PHASE', key); lastKey = key; }
  if (ph.activePlayer === 1 && ph.name === 'COMMAND') { console.log('reached P1 command'); break; }
  const win = page.locator('#decline-window');
  if (await win.count()) {
    const txt = await page.locator('#game').evaluate((g) => (g.querySelector('#decline-window')?.closest('div')?.textContent ?? '').trim().slice(0, 400));
    seen.push(`WINDOW @${key}: ${txt}`); console.log('WINDOW', txt);
    await win.click(); await page.waitForTimeout(400); continue;
  }
  const endConfirm = page.locator('button:visible', { hasText: /^End phase$/ }).first();
  if (await endConfirm.count()) { await endConfirm.click(); await page.waitForTimeout(600); console.log('  confirmed End phase'); continue; }
  const prompt = page.locator('button:visible', { hasText: /^(No stratagem|Decline|Don't use|Skip)$/ }).first();
  if (await prompt.count()) {
    const panel = await prompt.evaluate((b) => { let n = b; for (let i = 0; i < 6 && n.parentElement; i++) n = n.parentElement; return n.textContent.replace(/\s+/g, ' ').trim().slice(0, 500); });
    seen.push(`PROMPT @${key}: ${panel}`); console.log('PROMPT', panel.slice(0, 200));
    await prompt.click(); await page.waitForTimeout(500); continue;
  }
  const dec = page.locator('.decision.room button[data-ui="room-decide"]').first();
  if (await dec.count()) { const t = await dec.textContent(); seen.push(`DECISION @${key}: ${t}`); console.log('DECISION', t); await dec.click(); await page.waitForTimeout(400); continue; }
  const bs = await buttons(page);
  const ork = bs.filter((b) => /WAAAGH|Waaagh|Ork|SCATTER|KRUMP|Banner|Plant|Grot|Mob|Throat/i.test(b));
  if (ork.length) seen.push(`ORK BUTTONS @${key}: ${ork.join(' ; ')}`);
  const av0 = await avail(page);
  const skip = av0.find((a) => /^SKIP_/.test(a.type) && a.unit_id);
  if (skip && !(await page.locator(`#game button[data-action-type="${skip.type}"]`).count())) {
    const s0 = await state(page);
    console.log(`  ${skip.type} offered for P${s0.units[skip.unit_id].owner} ${s0.units[skip.unit_id].meta.name}`);
    seen.push(`${skip.type} @${key}: P${s0.units[skip.unit_id].owner} ${s0.units[skip.unit_id].meta.name}`);
    await page.evaluate((id) => window.__game.selectUnit(id), skip.unit_id); await page.waitForTimeout(300);
  }
  const sk = page.locator('#game button[data-action-type^="SKIP_"]:not([disabled])').first();
  if (await sk.count()) { const t = await sk.textContent(); await sk.click(); await page.waitForTimeout(500); console.log('  clicked', t.trim()); continue; }
  const endTop = page.locator('button:visible', { hasText: /^End .*Phase$/ }).first();
  if (await endTop.count() && !(await endTop.isDisabled())) { const t = await endTop.textContent(); await endTop.click(); await page.waitForTimeout(600); console.log('  clicked', t.trim()); continue; }
  const confirm = page.locator('#game button[data-action-type^="CONFIRM_"]:not([disabled])').first();
  const end = page.locator('#phase-actions button[data-action-type^="END_"]:not([disabled]), #game button[data-action-type^="END_"]:not([disabled])').first();
  if (await end.count()) { const t = await end.textContent(); await end.click(); await page.waitForTimeout(500); console.log('  clicked', t.trim()); continue; }
  if (await confirm.count()) { const t = await confirm.textContent(); await confirm.click(); await page.waitForTimeout(500); console.log('  clicked', t.trim()); continue; }
  console.log('stuck; buttons:', bs.filter((b) => !b.startsWith('|') && !/\|Use$/.test(b)).join(' ; '));
  console.log('avail:', (await avail(page)).map((a) => a.type).join(','));
  await shot(page, `p10-stuck-${i}`);
  break;
}
console.log('SEEN:\n' + seen.join('\n'));
console.log('page errors:', errors.length);
await shot(page, 'p11-p1-command');
await ctx.close();
