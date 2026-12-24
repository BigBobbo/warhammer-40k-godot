import { open, resume } from './lib.mjs';
const { ctx, page } = await open();
await resume(page);
const d = await page.evaluate(() => {
  const room = window.__game.play?.local?.room;
  const ds = room.decisions ?? room.pendingDecisions;
  return { ds: JSON.stringify(ds).slice(0, 2500), proto: Object.getOwnPropertyNames(Object.getPrototypeOf(room)).filter((n) => /decid|decision|answer|candid/i.test(n)) };
});
console.log(d.ds); console.log(d.proto);
const html = await page.locator('#game').evaluate((g) => [...g.querySelectorAll('.decision, .uk-hud-prompt, .uk-prompt-panel')].map((x) => x.outerHTML.slice(0, 500)));
console.log(JSON.stringify(html, null, 1));
await ctx.close();
