// End-to-end: an imported list on a phone-sized screen. The whole roster is
// readable by scrolling the page (no small inner scroll box), the validation
// panel starts as one line above it, and the page footer (data attribution)
// sits below all content instead of across the middle of it.
//
// Run: cd web && npm run test:e2e:builder-phone
//   (E2E_SHOT_DIR=/some/dir to keep screenshots)

import { mkdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { chromium, devices } from 'playwright';
import { startRelay, launchOptions } from '../../../tools/e2e/harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = process.env.E2E_SHOT_DIR || '';
const LIST = readFileSync(join(here, '..', 'fixtures', 'gw-space-wolves-2000.txt'), 'utf8');

let failures = 0;
function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const server = await startRelay();

try {
  const browser = await chromium.launch(launchOptions());
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const shot = async (name) => {
    if (!SHOT_DIR) return;
    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: join(SHOT_DIR, name) });
  };
  // Page-relative geometry of the pieces that used to overlap.
  const layout = () => page.evaluate(() => {
    const box = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height };
    };
    const list = document.querySelector('.roster-list');
    return {
      footer: box('.page-footer'),
      panesBottom: Math.max(...[...document.querySelectorAll('.pane')].map(p => p.getBoundingClientRect().bottom)),
      rosterPane: box('.roster-pane'),
      editor: box('.editor-pane'),
      validation: box('.validation'),
      listClipped: list.scrollHeight - list.clientHeight,
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: window.innerHeight,
      scrollY: window.scrollY,
    };
  });

  await page.goto(server.base, { waitUntil: 'networkidle' });
  await page.locator('button', { hasText: 'Import' }).first().click();
  await page.locator('textarea.import-text').fill(LIST);
  await page.locator('.modal button', { hasText: 'Parse' }).click();
  await page.locator('.modal button.btn-primary').click();
  await page.waitForTimeout(300);
  await shot('phone_01_imported.png');

  let l = await layout();
  console.log('  after import:', JSON.stringify(l));
  check('12 units in the roster', (await page.locator('.roster-unit').count()) === 12);
  check('the import lands on the list', l.rosterPane.top >= -1 && l.rosterPane.top < l.viewport / 4, `${l.rosterPane.top}`);
  check('the list is not cut off in an inner scroll box', l.listClipped <= 1, `${l.listClipped}px hidden`);
  check('validation starts as one line', l.validation.height < 50, `${l.validation.height}px`);
  check('footer is below every pane', l.footer.top >= l.panesBottom, `footer ${l.footer.top}, panes end ${l.panesBottom}`);
  check('no sideways scroll', l.sideways <= 0, `${l.sideways}px`);

  // A second Logan Grimnar (unique) is a rule error: still one line until tapped.
  await page.locator('.roster-unit', { hasText: 'Logan Grimnar' }).locator('button[title="Duplicate"]').click();
  await page.waitForTimeout(200);
  l = await layout();
  check('the duplicate is reported as an error', /[1-9]\d* error/.test(await page.locator('.validation summary').textContent()));
  check('validation stays one line with errors', l.validation.height < 50, `${l.validation.height}px`);
  {
    await page.locator('.validation summary').click();
    l = await layout();
    check('tapping validation opens it', l.validation.height > 50, `${l.validation.height}px`);
    await shot('phone_02_validation_open.png');
    await page.locator('.validation summary').click();
  }
  await page.locator('.roster-unit', { hasText: 'Logan Grimnar' }).last().locator('button[title="Remove"]').click();

  await page.locator('.roster-unit', { hasText: 'Logan Grimnar' }).click();
  await page.waitForTimeout(300);
  l = await layout();
  check('tapping a unit brings its editor into view', l.editor.top >= -1 && l.editor.top < l.viewport / 2, `${l.editor.top}`);
  await shot('phone_03_editor.png');

  // An edit re-renders everything: the page must stay where it was.
  const before = await page.evaluate(() => window.scrollY);
  await page.locator('.editor-pane select').first().evaluate(s => s.dispatchEvent(new Event('change')));
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => window.scrollY);
  check('an edit keeps the scroll position', Math.abs(after - before) < 5, `${before} -> ${after}`);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  l = await layout();
  check('scrolled to the end: attribution is the last thing on the page',
    l.footer.top >= l.panesBottom && l.footer.bottom <= l.viewport + 1 &&
    await page.locator('.page-footer a', { hasText: '40kdc-data' }).isVisible(), JSON.stringify(l));
  await shot('phone_04_footer.png');

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
} catch (e) {
  failures++;
  console.error('E2E crashed:', e);
} finally {
  server.kill();
}

if (failures) {
  console.error(`\nE2E (builder on a phone): ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('\nE2E (builder on a phone): all checks passed');
