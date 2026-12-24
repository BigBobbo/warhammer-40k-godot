// Z4-6: the `orks` preset (Ghazghkull: SUPREME COMMANDER; the preset's Warlord is a Warboss) in a hot-seat web game.
// Godot (FormationsDeclarationDialog, FormationsPhase._validate_warlord_designation): CONFIRM_FORMATIONS is refused
// with "Ghazghkull Thraka has Supreme Commander and must be your Warlord" until the player picks him in the
// WARLORD DESIGNATION dropdown. Same on the web form: refusal, then pick + confirm passes.
import { chromium } from '/home/user/warhammer-40k-godot/web/node_modules/playwright/index.mjs';
const URL = process.argv[2] ?? 'http://127.0.0.1:19482/game/';
const OUT = '/tmp/claude-0/s/494198057284/scratchpad/play';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL); await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
await page.click('#btn-new'); await page.waitForSelector('#btn-start');
await page.selectOption('#mode', 'hotseat');
await page.selectOption('#p1-army', 'orks');
await page.selectOption('#p2-army', 'adeptus_custodes');
await page.click('#btn-start');
await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
const ho = page.locator('#handoff button'); if (await ho.count()) await ho.click();
const prompt = page.locator('.uk-hud-prompt').filter({ hasText: 'Declare Battle Formations' }).first();
await prompt.waitFor({ timeout: 20000 });
console.log('form title:', (await prompt.locator('h2, h3, .uk-hud-title, [class*=title]').first().textContent())?.trim());
const wl = prompt.locator('select[data-uk-assign="warlord"]');
console.log('warlord options:', (await wl.locator('option').allTextContents()).join(' | '));
// 1) Confirm with "(Auto-select)": Godot's refusal.
await prompt.locator('[data-uk-submit="assign"]').click();
await page.waitForTimeout(800);
const body = await page.locator('body').textContent();
const refused = /Ghazghkull Thraka has Supreme Commander and must be your Warlord/.test(body);
console.log('refusal shown:', refused, '| phase', await page.evaluate(() => window.__game.phase().name));
await page.screenshot({ path: `${OUT}/ghaz-y1-1-refused.png` });
// 2) Pick Ghazghkull, confirm.
const p2 = page.locator('.uk-hud-prompt').filter({ hasText: 'Declare Battle Formations' }).first();
const ghaz = await p2.locator('select[data-uk-assign="warlord"] option', { hasText: 'Ghazghkull' }).getAttribute('value');
await p2.locator('select[data-uk-assign="warlord"]').selectOption(ghaz);
await p2.locator('[data-uk-submit="assign"]').click();
await page.waitForTimeout(1200);
const st = await page.evaluate(() => JSON.parse(JSON.stringify(window.__game.getState())));
const p1ok = st.phase_state?.formations?.confirmed?.['1'] ?? st.meta?.formations_confirmed?.['1'];
console.log('Ghazghkull is_warlord:', st.units.U_GHAZGHKULL_THRAKA_A.meta.is_warlord, '| Warboss B is_warlord:', st.units.U_WARBOSS_B.meta.is_warlord);
console.log('P1 confirmed:', JSON.stringify(p1ok ?? Object.keys(st.phase_state?.formations ?? {})));
const ho2 = page.locator('#handoff button'); if (await ho2.count()) await ho2.click();
await page.waitForTimeout(500);
console.log('next prompt:', (await page.locator('.uk-hud-prompt').first().textContent().catch(() => ''))?.slice(0, 80));
await page.screenshot({ path: `${OUT}/ghaz-y1-2-confirmed.png` });
console.log('page errors:', errors.length);
await browser.close();
