// lensPlace: where the magnifier goes for a finger anywhere on a phone's screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LENS_GAP_PX, LENS_PX, lensPlace, lensScale } from '../src/loupe.ts';

test('the lens never leaves the screen and never lies under the finger', () => {
  for (const [vw, vh] of [[375, 667], [750, 342], [568, 320]]) {
    for (let x = 0; x <= vw; x += 5) for (let y = 0; y <= vh; y += 5) {
      const p = lensPlace(x, y, vw, vh);
      assert.ok(p.left >= 0 && p.top >= 0 && p.left + LENS_PX <= vw && p.top + LENS_PX <= vh, `${x},${y} on ${vw}x${vh}: ${JSON.stringify(p)}`);
      const dx = Math.max(p.left - x, 0, x - p.left - LENS_PX), dy = Math.max(p.top - y, 0, y - p.top - LENS_PX);
      assert.ok(Math.hypot(dx, dy) >= LENS_GAP_PX - 1, `${x},${y} on ${vw}x${vh}: the finger covers ${JSON.stringify(p)}`);
    }
  }
});
test('it enlarges the whole-board view several times and a zoomed one a little', () => {
  assert.equal(lensScale(0.19), 0.9);
  assert.ok(lensScale(1) > 1);
});
