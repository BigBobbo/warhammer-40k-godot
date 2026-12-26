// cover.ts: what covers the board on screen (BoardUI #fitView). A fake screen: the board from y 100 to 900, x 0..600.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardUnderOverlay, coverTop } from '../src/cover.ts';

const TOP = 100;
const BOTTOM = 900;
const COLS = [60, 180, 300, 420, 540];
/** A panel over the screen rect [x0, x1] x [y0, y1]; everything else shows the board. */
const panel = (x0: number, x1: number, y0: number, y1: number) => (x: number, y: number): boolean => !(x >= x0 && x <= x1 && y >= y0 && y <= y1);

test('coverTop: nothing over the board -> the bottom edge', () => {
  assert.equal(coverTop(() => true, 300, TOP, BOTTOM), BOTTOM);
});

test('coverTop: a panel flush with the bottom edge -> its top', () => {
  const c = coverTop(panel(0, 600, 500, 900), 300, TOP, BOTTOM);
  assert.ok(c >= 500 && c < 510, String(c));
});

test('coverTop: a panel 6 px short of the bottom edge (Y6: the desktop Pile In prompt) still covers from its top', () => {
  const c = coverTop(panel(0, 600, 500, 893), 300, TOP, BOTTOM);
  assert.ok(c >= 500 && c < 510, String(c));
});

test('coverTop: a small chip far above an uncovered bottom strip is not a cover of the bottom', () => {
  assert.equal(coverTop(panel(0, 600, 300, 340), 300, TOP, BOTTOM), BOTTOM);
});

test('boardUnderOverlay: a full-screen menu (the in-game Settings, Y5 wave 12) -> true', () => {
  assert.equal(boardUnderOverlay(panel(-1000, 5000, -1000, 5000), COLS, TOP, BOTTOM), true);
});

test('boardUnderOverlay: a bottom prompt, a side panel or nothing -> false', () => {
  assert.equal(boardUnderOverlay(panel(0, 600, 500, 893), COLS, TOP, BOTTOM), false);
  assert.equal(boardUnderOverlay(panel(0, 200, -1000, 5000), COLS, TOP, BOTTOM), false);
  assert.equal(boardUnderOverlay(() => true, COLS, TOP, BOTTOM), false);
});

test('boardUnderOverlay: a page header over the board\'s top edge (the calc\'s sticky tabs, board scrolled under them) -> false', () => {
  // the header covers every column from above the board down to TOP + 40: the top probe is covered, the middle is not
  assert.equal(boardUnderOverlay(panel(-1000, 5000, -1000, TOP + 40), COLS, TOP, BOTTOM), false);
});
