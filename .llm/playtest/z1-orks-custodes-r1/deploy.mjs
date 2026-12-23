import { open, phase, buttons, shot, avail, state, resume, clickAct, takeHandoff, toScreen, inside } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page);
const notes = [];
for (let step = 0; step < 80; step++) {
  await takeHandoff(page);
  const ph = await phase(page);
  const av = await avail(page);
  const types = [...new Set(av.map((a) => a.type))];
  if (ph.name !== 'ROLL_OFF' && ph.name !== 'DEPLOYMENT') { console.log('left deployment:', JSON.stringify(ph), types.join(',')); break; }
  if (types.includes('ROLL_OFF_DEPLOYMENT')) { await clickAct(page, 'ROLL_OFF_DEPLOYMENT', 'Roll'); continue; }
  const dep = av.find((a) => a.type === 'DEPLOY_UNIT');
  if (!dep) {
    const other = av.find((a) => /^(END_|CONFIRM_|CHOOSE)/.test(a.type));
    console.log('no DEPLOY_UNIT; types:', types.join(','));
    if (other && await clickAct(page, other.type, '')) continue;
    break;
  }
  const s = await state(page);
  const uid = String(dep.unit_id);
  const u = s.units[uid];
  const p = Number(u.owner);
  // select the unit from the Off the board list
  await page.locator(`#offboard-units button[data-unit="${uid}"]`).click();
  await page.waitForTimeout(200);
  const extras = await page.locator('#deploy button[data-ui="act"]').evaluateAll((bs) => bs.map((b) => `${b.dataset.actionType}: ${b.textContent.trim()}`));
  if (p === 1 && extras.length) notes.push(`${u.meta.name}: deploy extras = ${extras.join(' | ')}`);
  await page.click('#place');
  const poly = s.board.deployment_zones.find((z) => z.player === p).poly;
  let ok = false;
  for (let y = 3; y < 58 && !ok; y += 2.5) for (let x = 3; x < 42 && !ok; x += 2.5) {
    if (!inside(poly, x, y)) continue;
    const sp = await toScreen(page, x, y);
    await page.mouse.move(sp.x, sp.y);
    await page.mouse.click(sp.x, sp.y);
    await page.waitForTimeout(120);
    const st = await page.evaluate((id) => window.__game.getState().units[id].status, uid);
    if (st !== 0 && st !== 'UNDEPLOYED') ok = true;
  }
  console.log(`P${p} ${u.meta.name} (${uid}) deployed=${ok}`);
  if (!ok) { await shot(page, `p05-deploy-fail-${uid}`); break; }
}
console.log('NOTES:\n' + notes.join('\n'));
console.log('phase', JSON.stringify(await phase(page)));
console.log((await buttons(page)).filter((b) => !b.startsWith('|') && !/\|Use$/.test(b)).slice(0, 30).join('\n'));
await shot(page, 'p06-after-deployment');
console.log('errors:', errors.length);
await ctx.close();
