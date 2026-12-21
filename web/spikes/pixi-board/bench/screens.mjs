// Mid-drag screenshots of both renderers at deviceScaleFactor 2 -> screenshots/<renderer>-mid-drag[-zoom].png
// A Kasrkin model is dragged up the board until it is ~0.6" from an enemy Loota, so the ruler,
// the 1" ring (red = in engagement range) and the distance label are all on screen.
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serveDist, chromium } from './serve.mjs';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'screenshots');
await mkdir(outDir, { recursive: true });
const { server, url } = await serveDist(resolve(root, 'dist'));
const browser = await chromium.launch();
const DRAG = 30, ENEMY = 146;
try {
  for (const r of ['pixi', 'svg']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    await page.goto(`${url}/${r}.html`);
    await page.waitForFunction(() => window.__spike?.ready);
    await page.evaluate(() => window.__spike.nextFrames(10));
    const from = await page.evaluate((id) => window.__spike.modelScreenPos(id), DRAG);
    const enemy = await page.evaluate((id) => window.__spike.modelScreenPos(id), ENEMY);
    const { scale } = await page.evaluate(() => window.__spike.camera());
    const to = { x: enemy.x - 1.5 * scale, y: enemy.y + 1.0 * scale };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 30; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 30, from.y + ((to.y - from.y) * i) / 30);
    await page.evaluate(() => window.__spike.nextFrames(3));
    await page.screenshot({ path: resolve(outDir, `${r}-mid-drag.png`) });
    // zoom in 3x around the dragged model while still holding it, then nudge so the overlay updates
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -73);
    await page.mouse.move(to.x + 1, to.y);
    await page.waitForTimeout(300); // Pixi re-rasterises labels 150 ms after zoom settles
    await page.evaluate(() => window.__spike.nextFrames(3));
    await page.screenshot({ path: resolve(outDir, `${r}-mid-drag-zoom.png`) });
    await page.mouse.up();
    console.log(`${r}: screenshots/${r}-mid-drag.png, screenshots/${r}-mid-drag-zoom.png`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
