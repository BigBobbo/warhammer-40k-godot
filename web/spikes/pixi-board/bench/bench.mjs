// Board renderer benchmark: renderers x device profiles x CPU throttle.
// Each run: load dist/<page>?bench=1, warm up, then a scripted interaction through real CDP input
// (mouse on desktop, touch on tablets so pointer events have pointerType "touch"):
//   drag      5 s  one model swept across the board (ruler + 1" ring + coherency/engagement per frame)
//   unitDrag  3 s  a 20-model unit (Shift-drag on desktop, long-press then drag on touch)
//   zoom      3 s  zoom in to 8x and back (wheel on desktop, two-finger pinch on tablets)
// Frame times come from requestAnimationFrame timestamps in the page (src/shell.js).
// Usage: node bench/bench.mjs [--gl headless,headed-gl] [--renderers pixi,pixi-noaa,svg,svg-cull] [--profiles desktop,ipad,tab-s4] [--throttle 1,4] [--out bench-results]
// headed-gl needs a display (run under xvfb-run in a container; on a desktop it uses the real GPU).
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serveDist, chromium, devices } from './serve.mjs';

const root = resolve(import.meta.dirname, '..');
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return (i > 0 ? process.argv[i + 1] : def).split(','); };

const RENDERERS = { pixi: 'pixi.html', 'pixi-noaa': 'pixi.html?aa=0', svg: 'svg.html', 'svg-cull': 'svg.html?cull=1' };
const PROFILES = {
  desktop: { label: 'Desktop 1920×1080 @1x', input: 'mouse', ctx: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  ipad: { label: 'iPad (gen 7) landscape 1080×810 @2x', input: 'touch', ctx: devices['iPad (gen 7) landscape'] },
  'tab-s4': { label: 'Galaxy Tab S4 landscape 1138×712 @2.25x', input: 'touch', ctx: devices['Galaxy Tab S4 landscape'] },
};
const renderers = arg('renderers', 'pixi,pixi-noaa,svg,svg-cull');
const profiles = arg('profiles', 'desktop,ipad,tab-s4');
const throttles = arg('throttle', '1,4').map(Number);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DRAG_MODEL = 30;   // first Kasrkin (28.5 mm), mid bottom of the board
const UNIT_MODEL = 0;    // 20-model Infantry Squad, bottom left

// ---------- input drivers (CDP Input domain) ----------
function inputDriver(cdp, kind) {
  if (kind === 'mouse') {
    const m = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
    return {
      down: (p, shift) => m('mousePressed', p.x, p.y, { modifiers: shift ? 8 : 0 }),
      move: (p, shift) => m('mouseMoved', p.x, p.y, { modifiers: shift ? 8 : 0 }),
      up: (p) => m('mouseReleased', p.x, p.y),
      zoomStep: (c, dz) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c.x, y: c.y, deltaX: 0, deltaY: -dz / 0.0015 }),
    };
  }
  const tp = (pts) => pts.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 2, radiusY: 2, force: 1 }));
  return {
    down: (p) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp([p]) }),
    move: (p) => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp([p]) }),
    up: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    pinchStart: (pts) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(pts) }),
    pinchMove: (pts) => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(pts) }),
  };
}

/** Drive `fn(t)` for `ms` milliseconds of wall time, ~120 Hz (Chrome coalesces moves to one per frame). */
async function timed(ms, fn) {
  const t0 = Date.now();
  for (let t = 0; t < ms; t = Date.now() - t0) { await fn(t / ms); await sleep(8); }
  await fn(1);
}

async function runOne(browser, url, rendererKey, profileKey, throttle) {
  const profile = PROFILES[profileKey];
  const context = await browser.newContext(profile.ctx);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const sep = RENDERERS[rendererKey].includes('?') ? '&' : '?';
  await page.goto(`${url}/${RENDERERS[rendererKey]}${sep}bench=1`);
  await page.waitForFunction(() => window.__spike?.ready);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await page.evaluate(() => window.__spike.nextFrames(60)); // warm up (~1 s), shader compile, text raster
  const info = await page.evaluate(() => window.__spike.info());
  const vp = page.viewportSize();
  const center = { x: vp.width / 2, y: vp.height / 2 };
  const input = inputDriver(cdp, profile.input);
  const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

  const m0 = await metric(); const w0 = Date.now();
  await page.evaluate(() => window.__spike.startRecording('drag'));

  // 1) single-model drag: two horizontal sweeps while going up the board and back
  const p0 = await page.evaluate((id) => window.__spike.modelScreenPos(id), DRAG_MODEL);
  const dragAt = (f) => ({ x: p0.x + vp.width * 0.35 * Math.sin(2 * Math.PI * f * 2), y: p0.y - vp.height * 0.45 * Math.sin(Math.PI * f) });
  await input.down(p0);
  await timed(5000, (f) => input.move(dragAt(f)));
  await input.up(dragAt(1));

  // 2) whole-unit drag (20 models move every frame)
  const u0 = await page.evaluate((id) => window.__spike.modelScreenPos(id), UNIT_MODEL);
  await page.evaluate(() => window.__spike.segment('hold'));
  await input.down(u0, true);
  if (profile.input === 'touch') await sleep(600); // long-press
  await page.evaluate(() => window.__spike.segment('unitDrag'));
  const unitAt = (f) => ({ x: u0.x + vp.width * 0.4 * Math.sin(Math.PI * f), y: u0.y - vp.height * 0.3 * Math.sin(Math.PI * f) });
  await timed(3000, (f) => input.move(unitAt(f), true));
  await input.up(unitAt(1));

  // 3) zoom sweep: log-zoom z(f) = ln 8 * sin(pi f), i.e. fit -> 8x -> fit
  await page.evaluate(() => window.__spike.segment('zoom'));
  const z = (f) => Math.log(8) * Math.sin(Math.PI * f);
  if (profile.input === 'mouse') {
    let prev = 0;
    await timed(3000, async (f) => { const zf = z(f); await input.zoomStep(center, zf - prev); prev = zf; });
  } else {
    const pts = (f) => { const d = 50 * Math.exp(z(f)); return [{ x: center.x - d, y: center.y }, { x: center.x + d, y: center.y }]; };
    await input.pinchStart(pts(0));
    await timed(3000, (f) => input.pinchMove(pts(f)));
    await input.up();
  }
  const frames = await page.evaluate(() => window.__spike.stopRecording());
  const m1 = await metric(); const wall = (Date.now() - w0) / 1000;
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await context.close();

  const busy = (k) => +(((m1[k] - m0[k]) / wall) * 100).toFixed(1);
  const segs = {};
  for (const s of ['drag', 'unitDrag', 'zoom']) segs[s] = stats(frames.filter((f) => f.seg === s));
  return {
    renderer: rendererKey, profile: profileKey, throttle,
    overall: stats(frames.filter((f) => f.seg !== 'hold')),
    segments: segs,
    mainThreadBusyPct: busy('TaskDuration'), scriptPct: busy('ScriptDuration'), layoutPct: busy('LayoutDuration'), stylePct: busy('RecalcStyleDuration'),
    info, errors,
  };
}

/** fps = frames per 500 ms window (median and 5th percentile over windows); frame ms from raw rAF deltas. */
function stats(frames) {
  const dts = frames.map((f) => f.dt);
  if (!dts.length) return null;
  const flushes = frames.map((f) => f.flushMs).filter((x) => x > 0);
  const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
  const windows = [];
  let n = 0, sum = 0;
  for (const dt of dts) { n++; sum += dt; if (sum >= 500) { windows.push((n * 1000) / sum); n = 0; sum = 0; } }
  if (sum >= 250) windows.push((n * 1000) / sum);
  const r = (x) => +x.toFixed(1);
  return {
    frames: dts.length, seconds: r(dts.reduce((a, b) => a + b, 0) / 1000),
    medianFps: r(q(windows, 0.5)), p5Fps: r(q(windows, 0.05)),
    medianFrameMs: r(q(dts, 0.5)), p95FrameMs: r(q(dts, 0.95)), maxFrameMs: r(Math.max(...dts)),
    longFrames: dts.filter((d) => d > 50).length,
    maxZoom: r(Math.max(...frames.map((f) => f.scale)) / Math.min(...frames.map((f) => f.scale))),
    medianFlushMs: flushes.length ? +q(flushes, 0.5).toFixed(2) : 0, p95FlushMs: flushes.length ? +q(flushes, 0.95).toFixed(2) : 0,
  };
}

const pass = (o) => o.medianFps >= 50 && o.p5Fps >= 50;

function markdown(meta, runs) {
  const L = [];
  L.push('# Board renderer benchmark', '');
  L.push(`- Date: ${meta.date}`, `- Browser: ${meta.browser}, ${meta.cores} CPU cores, no GPU in the container`);
  for (const [mode, r] of Object.entries(meta.webgl)) L.push(`- WebGL in \`${mode}\` mode: \`${r}\``);
  L.push('- **Every GL mode here is software rendering** (SwiftShader / Mesa llvmpipe), so the Pixi numbers are pessimistic for a real tablet GPU. SVG raster is also on the CPU here (Skia), but Chrome only re-rasters the damaged tiles of an SVG, while a WebGL canvas redraws every pixel every frame, which is cheap on a GPU and expensive in software.');
  L.push('- CPU throttle uses `Emulation.setCPUThrottlingRate`, which slows the page main thread only, not the GPU/raster process.');
  L.push('- Scene: 150 models / 21 units, 12 ruins, 5 objectives. Interaction: 5 s model drag + 3 s 20-model unit drag + 3 s zoom sweep (fit → 8× → fit), real CDP mouse/touch input.');
  L.push('- fps = frames per 500 ms window (median, 5th percentile); frame ms from raw rAF deltas; long = frames > 50 ms; busy = main-thread task time / wall time; flush = JS time of our per-frame update (for Pixi includes issuing the WebGL draw).');
  L.push('- Pass = median ≥ 50 fps **and** p5 ≥ 50 fps (sustained, not just on average).', '');
  L.push('| GL mode | Renderer | Profile | CPU | Median fps | p5 fps | p95 frame ms | Long frames | Main thread busy | flush ms p95 | drag / unit / zoom median fps | Pass |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const o = r.overall, s = r.segments;
    L.push(`| ${r.gl} | ${r.renderer} | ${r.profile} | ${r.throttle}× | ${o.medianFps} | ${o.p5Fps} | ${o.p95FrameMs} | ${o.longFrames} | ${r.mainThreadBusyPct}% | ${o.p95FlushMs} | ${s.drag?.medianFps} / ${s.unitDrag?.medianFps} / ${s.zoom?.medianFps} | ${pass(o) ? 'PASS' : 'FAIL'} |`);
  }
  L.push('', 'Profiles: ' + Object.entries(PROFILES).filter(([k]) => profiles.includes(k)).map(([k, p]) => `\`${k}\` = ${p.label}`).join('; ') + '.');
  L.push('Renderers: `pixi` = PixiJS 8 WebGL, MSAA on; `pixi-noaa` = same without MSAA; `svg` = plain SVG DOM; `svg-cull` = SVG hiding off-screen tokens.');
  return L.join('\n') + '\n';
}

const GL = {
  // Default headless Chromium. In a container with no GPU this is ANGLE on SwiftShader (software Vulkan).
  headless: { headless: true, args: [] },
  // Headed Chromium on the host's OpenGL driver: the real GPU on a desktop, Mesa llvmpipe under xvfb-run.
  'headed-gl': { headless: false, args: ['--ignore-gpu-blocklist', '--use-angle=gl', '--enable-gpu-rasterization'] },
};
const glModes = arg('gl', process.env.DISPLAY ? 'headless,headed-gl' : 'headless');
const out = arg('out', 'bench-results')[0];
const { server, url } = await serveDist(resolve(root, 'dist'));
const runs = [];
const meta = { date: new Date().toISOString(), cores: (await import('node:os')).cpus().length, webgl: {}, passRule: 'medianFps >= 50 && p5Fps >= 50' };
try {
  for (const g of glModes) {
    const browser = await chromium.launch(GL[g]);
    meta.browser = `Chromium ${browser.version()}`;
    try {
      for (const p of profiles) for (const r of renderers) for (const t of throttles) {
        const res = { gl: g, ...(await runOne(browser, url, r, p, t)) };
        runs.push(res);
        meta.webgl[g] ??= res.info.webglRenderer;
        const o = res.overall;
        console.log(`${g.padEnd(9)} ${r.padEnd(9)} ${p.padEnd(7)} ${t}x  median ${o.medianFps} fps  p5 ${o.p5Fps}  p95 ${o.p95FrameMs} ms  long ${o.longFrames}  busy ${res.mainThreadBusyPct}%  flush p95 ${o.p95FlushMs} ms${res.errors.length ? `  ERRORS: ${res.errors.join(' | ')}` : ''}`);
      }
    } finally { await browser.close(); }
  }
} finally { server.close(); }
await writeFile(resolve(root, `${out}.json`), JSON.stringify({ meta, runs }, null, 2) + '\n');
await writeFile(resolve(root, `${out}.md`), markdown(meta, runs));
console.log(`\n${Object.entries(meta.webgl).map(([k, v]) => `${k}: ${v}`).join('\n')}\nwrote ${out}.json and ${out}.md`);
