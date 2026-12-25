import { open, phase, buttons, shot, avail, state, resume, takeHandoff, settle } from './lib.mjs';
const { ctx, page, errors } = await open();
await resume(page);
if (process.argv[3] !== 'nosettle') console.log('settled as P1:', await settle(page, 1));
console.log(JSON.stringify(await phase(page)));
console.log('AVAIL:\n  ' + (await avail(page)).map((a) => `${a.type}: ${a.description ?? ''} ${a.unit_id ?? ''}`).join('\n  '));
console.log('BUTTONS:\n  ' + (await buttons(page)).filter((b) => !b.startsWith('|')).join('\n  '));
const cards = await page.locator('#game').evaluate((g) => {
  const out = [];
  for (const el of g.querySelectorAll('*')) { if (el.children.length === 0 && /^[A-Z][A-Z' !\-]{3,}$/.test(el.textContent.trim())) out.push(el.textContent.trim()); }
  return [...new Set(out)];
});
console.log('CAPS LABELS:', cards.join(' | '));
const prompt = await page.locator('#game').evaluate((g) => [...g.querySelectorAll('.uk-prompt, [data-uk-prompt], .prompt, .dialog')].map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 600)));
console.log('PROMPTS:', JSON.stringify(prompt));
await shot(page, process.argv[2] ?? 'look');
await ctx.close();
