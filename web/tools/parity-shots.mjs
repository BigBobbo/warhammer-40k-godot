#!/usr/bin/env node
// Parity screenshots: the key screens of the three web apps captured from one build and compared
// pixel by pixel with another (Phase 0 S2, .llm/phase0-workspace-design.md §5.6 job "parity").
//
//   node web/tools/parity-shots.mjs capture --out DIR [--base URL] [--screens a,b]
//   node web/tools/parity-shots.mjs compare DIR_A DIR_B [--threshold 0.001] [--diff DIR]
//
// capture: opens each screen of web/tools/e2e/screens.mjs (fixed viewport, deviceScaleFactor 1,
//   reduced motion, service workers blocked), drives it to its state and writes DIR/<screen>.png
//   (the whole viewport, or only the screen's `shotOf` element).
//   Without --base a relay is started through the e2e harness.
// compare: for every PNG in DIR_A, the same file in DIR_B must exist, have the same size, and differ
//   in at most --threshold of its pixels (default 0.001 = 0.1%). A pixel differs when any channel
//   differs by more than 24 of 255 (anti-aliasing noise stays under it). --diff DIR writes
//   <screen>.diff.png for each screen that has any differing pixel (differing pixels red over a
//   faded copy of A). Exit 1 if any screen is over the threshold or missing.
//
// The pixel comparison runs in Chromium (canvas getImageData), so no image package is needed.
//
// S2 baseline: two captures of the legacy apps (server/public) compare clean; see the S2 commit.
// S6/S7: capture the legacy ref and the new dist, then compare.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchOptions, startRelay } from './e2e/harness.mjs';
import { loadPlaywright } from './e2e/playwright.mjs';
import { contextFor, pickScreens, settle } from './e2e/screens.mjs';

const [mode, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(name); if (i < 0) return undefined; const v = rest[i + 1]; rest.splice(i, 2); return v; };
const usage = () => { console.error('usage: parity-shots.mjs capture --out DIR [--base URL] [--screens a,b]\n       parity-shots.mjs compare DIR_A DIR_B [--threshold 0.001] [--diff DIR]'); process.exit(2); };

const { chromium } = await loadPlaywright();

if (mode === 'capture') {
  const outDir = opt('--out');
  const baseArg = opt('--base');
  const screens = pickScreens(opt('--screens'));
  if (!outDir || rest.length) usage();
  mkdirSync(outDir, { recursive: true });
  const server = baseArg ? null : await startRelay({ external: false });
  const base = (baseArg ?? server.base).replace(/\/+$/, '');
  let failed = 0;
  try {
    for (const screen of screens) {
      // A hung screen must not hang the run (and hold the e2e lock): give up after 5 minutes.
      const dog = setTimeout(() => { console.error(`FAIL ${screen.name}: no screenshot after 300 s; stopping`); process.exit(1); }, 300000);
      dog.unref();
      // (a browser per screen: nothing carries over from one screen to the next)
      const browser = await chromium.launch(launchOptions());
      const ctx = await browser.newContext(contextFor(screen));
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      try {
        await page.goto(base + screen.path);
        await screen.prepare(page, base);
        await settle(page);
        const file = join(outDir, `${screen.name}.png`);
        await (screen.shotOf ? page.locator(screen.shotOf) : page).screenshot({ path: file, animations: 'disabled', caret: 'hide' });
        console.log(`captured ${file}${errors.length ? ` (page errors: ${errors.join(' | ')})` : ''}`);
        if (errors.length) failed++;
      } catch (e) {
        failed++;
        console.error(`FAIL ${screen.name}: ${e.message}`);
      }
      await browser.close();
      clearTimeout(dog);
    }
  } finally {
    server?.kill();
  }
  process.exit(failed ? 1 : 0);
}

if (mode === 'compare') {
  const threshold = Number(opt('--threshold') ?? 0.001);
  const diffDir = opt('--diff');
  const [dirA, dirB] = rest;
  if (!dirA || !dirB || rest.length !== 2 || !(threshold >= 0)) usage();
  if (diffDir) mkdirSync(diffDir, { recursive: true });
  const names = readdirSync(dirA).filter(n => n.endsWith('.png') && !n.endsWith('.diff.png')).sort();
  if (!names.length) { console.error(`no PNG files in ${dirA}`); process.exit(1); }
  const browser = await chromium.launch(launchOptions());
  const page = await browser.newPage();
  let bad = 0;
  try {
    for (const n of names) {
      const fb = join(dirB, n);
      if (!existsSync(fb)) { bad++; console.log(`FAIL ${n}: missing in ${dirB}`); continue; }
      const a = readFileSync(join(dirA, n)).toString('base64'), b = readFileSync(fb).toString('base64');
      const r = await page.evaluate(async ({ a, b, wantDiff }) => {
        const load = (s) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = `data:image/png;base64,${s}`; });
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        if (ia.width !== ib.width || ia.height !== ib.height) return { size: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
        const w = ia.width, h = ia.height;
        const px = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
        const da = px(ia), db = px(ib);
        let diff = 0;
        const out = wantDiff ? new Uint8ClampedArray(da.length) : null;
        for (let i = 0; i < da.length; i += 4) {
          const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
          if (d > 24) {
            diff++;
            if (out) { out[i] = 255; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 255; }
          } else if (out) {
            const g = (da[i] + da[i + 1] + da[i + 2]) / 3;
            out[i] = out[i + 1] = out[i + 2] = 255 - (255 - g) * 0.25; out[i + 3] = 255;
          }
        }
        let png = null;
        if (out && diff) {
          const c = new OffscreenCanvas(w, h); c.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0);
          const blob = await c.convertToBlob({ type: 'image/png' });
          png = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
        }
        return { w, h, diff, png };
      }, { a, b, wantDiff: !!diffDir });
      if (r.size) { bad++; console.log(`FAIL ${n}: size ${r.size}`); continue; }
      const frac = r.diff / (r.w * r.h);
      const ok = frac <= threshold;
      if (!ok) bad++;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}: ${r.diff} of ${r.w * r.h} pixels differ (${(frac * 100).toFixed(4)}%, threshold ${(threshold * 100).toFixed(4)}%)`);
      if (r.png) writeFileSync(join(diffDir, n.replace(/\.png$/, '.diff.png')), Buffer.from(r.png, 'base64'));
    }
  } finally {
    await browser.close();
  }
  console.log(bad ? `parity-shots: ${bad} of ${names.length} screen(s) differ` : `parity-shots: all ${names.length} screens match (${resolve(dirA)} vs ${resolve(dirB)})`);
  process.exit(bad ? 1 : 0);
}

usage();
