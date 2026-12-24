// End-to-end: a wargear option is a swap (session AI2). In the real army builder page, step a
// Custodian Wardens squad's Guardian Spears down to 0 without taking Castellan Axes: the Wargear box
// lists the "removed without a replacement" violation, the roster row carries the rule-issue mark,
// the validation panel lists it and the Export dialog counts it. Then Reset to default and take the
// Castellan Axes instead (the builder's own swap): no such violation.
//
// Run standalone:  cd web && npm run test:e2e:loadout-swap
// Or against a running server:  E2E_BASE=http://localhost:PORT E2E_SHOT_DIR=/some/dir node web/apps/builder/e2e/e2e-loadout-swap.mjs

import { mkdirSync } from 'fs';
import { join } from 'path';
import { chromium } from 'playwright';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

const SHOT_DIR = process.env.E2E_SHOT_DIR || '';
const NEEDLE = 'removed without a replacement';

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const server = await startRelay();
const BASE = server.base;

async function shot(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  const p = join(SHOT_DIR, name);
  await page.screenshot({ path: p, fullPage: false });
  console.log(`  shot ${p}`);
}

const loadoutRow = (page, name) => page.locator('.loadout-row').filter({ has: page.locator('.lo-name', { hasText: new RegExp(`^${name}$`) }) });
async function stepTo(page, name, want) {
  for (let guard = 0; guard < 20; guard++) {
    const n = Number(await loadoutRow(page, name).locator('.step-count').textContent());
    if (n === want) return n;
    await loadoutRow(page, name).locator('.step-btn', { hasText: n > want ? '−' : '+' }).click();
  }
  return Number(await loadoutRow(page, name).locator('.step-count').textContent());
}

try {
  console.log(`server up at ${BASE}`);
  const browser = await chromium.launch(launchOptions());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('.topbar-config select').first().selectOption('adeptus-custodes');
  await page.locator('.search').fill('Custodian Wardens');
  await page.locator('.browser-unit').filter({ has: page.locator('.bu-name', { hasText: /^Custodian Wardens$/ }) }).first().click();
  await page.locator('.roster-unit', { hasText: 'Custodian Wardens' }).first().click();
  check('Wargear box shows the Guardian Spear row', await loadoutRow(page, 'Guardian Spear').count() === 1);
  check('default loadout: no swap violation', !(await page.locator('.loadout-violations').allTextContents()).join(' ').includes(NEEDLE));

  // --- the reported path: spears stepped to 0, no axes taken -------------------------------
  const left = await stepTo(page, 'Guardian Spear', 0);
  check('Guardian Spears stepped down to 0', left === 0, String(left));
  check('no Castellan Axe taken', Number(await loadoutRow(page, 'Castellan Axe').locator('.step-count').textContent()) === 0);
  const lv = (await page.locator('.loadout-violations li').allTextContents()).join(' | ');
  check('Wargear box lists the violation', /Guardian Spear: \d+ removed without a replacement/.test(lv), lv);
  check('roster row carries the rule-issue mark', await page.locator('.roster-unit', { hasText: 'Custodian Wardens' }).locator('.ru-tag.issue').count() === 1);
  const panel = (await page.locator('.validation').allTextContents()).join(' ');
  check('validation panel lists it', panel.includes(NEEDLE), panel.slice(0, 300));
  await loadoutRow(page, 'Guardian Spear').scrollIntoViewIfNeeded();
  await shot(page, 'loadout_swap_01_weaponless_wardens_violation.png');

  await page.locator('button', { hasText: 'Export / Save' }).click();
  const dlg = (await page.locator('.modal').allTextContents()).join(' ');
  check('Export dialog counts the rule issue', /\d+ rule issue\(s\)/.test(dlg), dlg.slice(0, 300));
  await shot(page, 'loadout_swap_02_export_dialog_rule_issue.png');
  await page.keyboard.press('Escape');
  if (await page.locator('.modal').count()) await page.locator('.modal button', { hasText: /Close|Cancel/ }).first().click().catch(() => {});

  // --- the legal swap: reset, then take the axes ----------------------------------------------
  await page.locator('.roster-unit', { hasText: 'Custodian Wardens' }).first().click();
  await page.locator('button', { hasText: 'Reset to default' }).click();
  const axes = await stepTo(page, 'Castellan Axe', 2);
  check('Castellan Axes taken', axes === 2, String(axes));
  check('the swap handed the spears back', Number(await loadoutRow(page, 'Guardian Spear').locator('.step-count').textContent()) === 0);
  const lv2 = (await page.locator('.loadout-violations li').allTextContents()).join(' | ');
  check('no swap violation after a real swap', !lv2.includes(NEEDLE), lv2);
  await shot(page, 'loadout_swap_03_axes_swap_legal.png');

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
} catch (err) {
  failures++;
  console.error('E2E crashed:', err);
} finally {
  server.kill();
}

console.log(failures === 0 ? '\nE2E (loadout swap rule): all checks passed' : `\nE2E (loadout swap rule): ${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
