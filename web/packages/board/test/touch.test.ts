// touch.ts: TouchInputAdapter's toolbar (Godot's buttons + the documented web additions) and the camera maths
// behind pinch / pan / + − / Fit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ZOOM, TOUCH_TOOLS, boardPointAt, clampView, placeAt, touchHelpHtml, touchToolbarHtml, twoFingers, viewBoxOf, viewScale, zoomAbout } from '../src/touch.ts';

const W = 1760; // 44" x 40 px
const H = 2400; // 60"
const R = { left: 0, top: 100, width: 390, height: 500 }; // a phone's board area

test('toolbar: the strip ▾ + − Fit Tape ⋯ (Godot\'s buttons + ⋯); the ⋯ panel the rest, web additions data-godot="false"', () => {
  const closed = touchToolbarHtml({ collapsed: false, on: new Set(['tape', 'grid']), hint: true, zoom: 1, more: false });
  const ids = (h: string): string[] => [...h.matchAll(/data-tool="([^"]+)" data-godot="(true|false)"/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(ids(closed), ['collapse:true', 'zoom-in:true', 'zoom-out:true', 'fit:true', 'tape:true', 'more:false']);
  assert.match(closed, /data-tool="tape"[^>]*aria-pressed="true"/);
  assert.match(closed, /data-tool="more"[^>]*aria-pressed="false" data-active="true"/, 'a tool in the panel is on (Grid): ⋯ is marked');
  assert.match(closed, /data-tool="zoom-out"[^>]*disabled/, 'nothing to zoom out of at the fit view');
  assert.doesNotMatch(closed, /data-tool="zoom-in"[^>]*disabled/);
  const open = touchToolbarHtml({ collapsed: false, on: new Set(['grid']), hint: true, zoom: 1, more: true });
  const panel = ids(open.slice(open.indexOf('board-touch-more'), open.indexOf('board-touch-bar')));
  // _build_toolbar's Info ? Esc, and the keyboard-only tools a phone could not reach: Y, L held, Shift+L, X held, A, G, Tab held, K
  assert.deepEqual(panel, ['clear:false', 'sight:false', 'vision:false', 'probe:false', 'rings:false', 'grid:false', 'threat:false', 'hint:false', 'info:true', 'help:true', 'esc:true']);
  assert.match(open, /data-tool="grid"[^>]*aria-pressed="true"/);
  assert.match(open, /data-tool="more"[^>]*aria-pressed="true"/);
  assert.equal(TOUCH_TOOLS.length, 17);
});

test('toolbar: no Hint without the AI data; collapsed leaves only ▴; zoom-in stops at the max', () => {
  assert.doesNotMatch(touchToolbarHtml({ collapsed: false, on: new Set(), hint: false, zoom: 1, more: true }), /data-tool="hint"/);
  const c = touchToolbarHtml({ collapsed: true, on: new Set(), hint: true, zoom: 1, more: true });
  assert.equal((c.match(/<button/g) ?? []).length, 1);
  assert.match(c, /data-tool="collapse"[^>]*>▴</);
  assert.match(touchToolbarHtml({ collapsed: false, on: new Set(), hint: false, zoom: MAX_ZOOM, more: false }), /data-tool="zoom-in"[^>]*disabled/);
  assert.match(touchHelpHtml(), /pinch to zoom/);
});

test('camera: a zoom about a point keeps the board point under it', () => {
  const fit = clampView({ zoom: 1, x: 0, y: 0 }, W, H, R);
  // the fit view: the whole 60" fills the height, the narrower width is centred (x < 0)
  assert.equal(fit.y, 0);
  assert.ok(fit.x < 0);
  const c = { x: 120, y: 260 };
  const b = boardPointAt(fit, W, H, R, c);
  const z = zoomAbout(fit, 2, c, W, H, R);
  assert.equal(z.zoom, 2);
  const b2 = boardPointAt(z, W, H, R, c);
  assert.ok(Math.abs(b2.x - b.x) < 1e-6 && Math.abs(b2.y - b.y) < 1e-6, `${JSON.stringify(b)} vs ${JSON.stringify(b2)}`);
  assert.ok(Math.abs(viewScale(z, W, H, R) - 2 * Math.min(R.width / W, R.height / H)) < 1e-9);
  // the viewBox has the element's aspect (the zoomed board fills it)
  const [, , w, h] = viewBoxOf(z, W, H, R);
  assert.ok(Math.abs(w / h - R.width / R.height) < 1e-9);
});

test('camera: a pinch anchor stays under the moving centroid; the view is kept on the board', () => {
  const a = { x: 100, y: 300 };
  const b = { x: 260, y: 420 };
  const g = twoFingers(a, b);
  assert.deepEqual(g.c, { x: 180, y: 360 });
  assert.equal(g.d, 200);
  const anchor = { x: 900, y: 1300 };
  const v = placeAt(anchor, { x: 200, y: 330 }, 3, W, H, R);
  const p = boardPointAt(v, W, H, R, { x: 200, y: 330 });
  assert.ok(Math.abs(p.x - anchor.x) < 1e-6 && Math.abs(p.y - anchor.y) < 1e-6);
  // a pan past the corner is held at the board's edge
  const corner = placeAt({ x: 0, y: 0 }, { x: 380, y: 590 }, 4, W, H, R);
  assert.equal(corner.x, 0);
  assert.equal(corner.y, 0);
  const far = clampView({ zoom: 4, x: 99999, y: 99999 }, W, H, R);
  const [x, y, w, h] = viewBoxOf(far, W, H, R);
  assert.ok(Math.abs(x + w - W) < 1e-6 && Math.abs(y + h - H) < 1e-6, 'the far corner is the board\'s');
  assert.equal(clampView({ zoom: 99, x: 0, y: 0 }, W, H, R).zoom, MAX_ZOOM);
});
