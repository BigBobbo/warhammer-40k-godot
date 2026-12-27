// hudLayout: real phones upright and on their side, an upright phone with its keyboard open, tablets, small windows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hudLayout } from '../src/layout.ts';

const at = (w: number, h: number, coarse = true) => hudLayout({ width: w, viewWidth: w, viewHeight: h, coarse });

test('phones upright', () => {
  for (const [w, h] of [[375, 667], [390, 664], [412, 839]]) assert.equal(at(w, h), 'phone');
});
test('phones on their side, the large ones past 760 px too', () => {
  for (const [w, h] of [[568, 320], [667, 375], [750, 342], [863, 360], [932, 430]]) assert.equal(at(w, h), 'landscape');
});
test('an upright phone with its keyboard open keeps the phone layout', () => {
  assert.equal(at(412, 380), 'phone');
  assert.equal(at(390, 300), 'phone');
});
test('tablets and desktops', () => {
  assert.equal(at(1024, 768), 'desktop');
  assert.equal(at(820, 1180), 'desktop');
  assert.equal(at(1280, 480, false), 'desktop');
  assert.equal(at(700, 900, false), 'phone');
});
