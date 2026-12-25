import { chromium } from '/home/user/warhammer-40k-godot/web/node_modules/playwright/index.mjs';
const BASE = 'http://localhost:19480';
const NAME = process.env.ARMY || 'Z1_Taktikal_Orks';
const fold = (s) => String(s ?? '').replace(/[‘’]/g, "'");
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.locator('.topbar-config select').first().selectOption('orks');
await page.locator('.topbar-config select').nth(1).selectOption('taktikal-brigade');
async function addUnit(nameRe, search) {
  await page.locator('.search').fill(search);
  const u = page.locator('.browser-unit').filter({ has: page.locator('.bu-name', { hasText: nameRe }) }).first();
  if (!(await u.count())) { console.log('NOT FOUND', search); return false; }
  await u.click(); return true;
}
const want = [[/^Warboss$/, 'Warboss'], [/^Boyz$/, 'Boyz'], [/^Boyz$/, 'Boyz'], [/^Nobz$/, 'Nobz'], [/^Kommandos$/, 'Kommandos'], [/^Battlewagon$/, 'Battlewagon'], [/^Deffkoptas$/, 'Deffkoptas'], [/^Lootas$/, 'Lootas'], [/^Big Mek with Shokk Attack Gun$/, 'Shokk'], [/^Weirdboy$/, 'Weirdboy'], [/^Painboy$/, 'Painboy'], [/^Gretchin$/, 'Gretchin']];
for (const [re, s] of want) await addUnit(re, s);
console.log('roster:', (await page.locator('.roster-unit').allTextContents()).map((t) => t.trim().slice(0, 40)).join(' | '));
// Warboss: warlord + Kill Kommanda; Kommandos: Throat-slittas
await page.locator('.roster-unit', { hasText: 'Warboss' }).first().click();
await page.locator('.field-row', { hasText: 'Warlord' }).locator('input[type=checkbox]').check();
const pick = async (prefix) => {
  const row = page.locator('.field-row', { hasText: 'Enhancement' });
  if (!(await row.count())) return console.log('no enhancement row for', prefix);
  const label = (await row.locator('select option').allTextContents()).find((o) => fold(o).startsWith(prefix));
  if (label) await row.locator('select').selectOption({ label }); else console.log('not offered', prefix);
};
await pick('Kill Kommanda');
await page.locator('.roster-unit', { hasText: 'Kommandos' }).first().click();
await pick('Throat-slittas');
console.log('points:', await page.locator('.topbar').textContent().then((t) => (t.match(/\d+\s*\/\s*\d+\s*pts|\d+ pts/) ?? [''])[0]));
await page.locator('button', { hasText: 'Export / Save' }).click();
await page.locator('#export-name').fill(NAME);
await page.locator('.modal button', { hasText: 'Save to cloud' }).click();
await page.waitForSelector('.toast-ok', { timeout: 5000 });
await page.screenshot({ path: '/tmp/claude-0/s/494198057284/scratchpad/play/builder-saved.png' });
const saved = await (await fetch(`${BASE}/api/armies/${NAME}`)).json();
const army = typeof saved.army_data === 'string' ? JSON.parse(saved.army_data) : saved.army_data;
console.log('saved units:', Object.values(army.units).map((u) => u.meta.name + (u.meta.enhancements?.length ? `[${u.meta.enhancements}]` : '')).join(', '));
console.log('faction:', JSON.stringify({ d: army.faction.detachment, p: army.faction.points }));
await browser.close();
