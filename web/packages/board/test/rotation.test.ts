// The board's view rotation (rotate.ts; a web addition, USER DECISION 2026-12-24): the quarter-turn matrices, the
// board <-> view mapping both ways, and the markup turn (rotation 0 untouched, the HUD caption outside the group).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardToView, normRotation, rotateBoardMarkup, rotationMatrix, viewToBoard, ROTATIONS } from '../src/rotate.ts';

const W = 1760, H = 2400;

test('normRotation snaps to a clockwise quarter turn', () => {
  assert.deepEqual([0, 90, 180, 270, 360, -90, 45, 134, 271, 900].map(normRotation), [0, 90, 180, 270, 0, 270, 90, 90, 270, 180]);
});

test('board -> view -> board is the identity, for every rotation and point', () => {
  for (const r of ROTATIONS) {
    for (const [x, y] of [[0, 0], [W, 0], [0, H], [W, H], [123.5, 987.25]]) {
      const v = boardToView(r, W, H, x, y);
      const { w, h } = rotationMatrix(r, W, H);
      assert.ok(v.x >= -1e-9 && v.x <= w + 1e-9 && v.y >= -1e-9 && v.y <= h + 1e-9, `${r}: (${x},${y}) -> (${v.x},${v.y}) inside ${w}x${h}`);
      const b = viewToBoard(r, W, H, v.x, v.y);
      assert.ok(Math.abs(b.x - x) < 1e-9 && Math.abs(b.y - y) < 1e-9, `${r}: back to (${x},${y}), got (${b.x},${b.y})`);
    }
  }
});

test('90 is clockwise: the board\'s top edge is on the right of the view, its left edge at the top', () => {
  assert.deepEqual(boardToView(90, W, H, 0, 0), { x: H, y: 0 });       // top-left corner -> top-right
  assert.deepEqual(boardToView(90, W, H, W, 0), { x: H, y: W });       // top-right corner -> bottom-right
  assert.deepEqual(boardToView(90, W, H, 0, H), { x: 0, y: 0 });       // bottom-left corner -> top-left
  assert.deepEqual(rotationMatrix(90, W, H), { m: [0, 1, -1, 0, H, 0], w: H, h: W });
  assert.deepEqual(boardToView(180, W, H, 0, 0), { x: W, y: H });
  assert.deepEqual(boardToView(270, W, H, 0, 0), { x: 0, y: W });
});

test('rotateBoardMarkup: 0 leaves the markup alone; 90 turns the viewBox, wraps the board, keeps the HUD outside', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="w40k-board" data-round="1">\n<rect class="battlefield" x="0" y="0" width="${W}" height="${H}"/>\n<g class="unit" data-unit="U1"><text>U1</text></g>\n<text class="hud" x="16" y="40">Round 1 · Player 1 · Command</text>\n</svg>`;
  assert.equal(rotateBoardMarkup(svg, 0), svg);
  const t = rotateBoardMarkup(svg, 90);
  assert.match(t, /viewBox="0 0 2400 1760" data-rot="90" data-board-w="1760" data-board-h="2400"/);
  assert.match(t, /<g class="w40k-rot" data-rot="90" transform="matrix\(0 1 -1 0 2400 0\)">/);
  const g0 = t.indexOf('<g class="w40k-rot"'), g1 = t.lastIndexOf('</g>');
  assert.ok(t.indexOf('class="battlefield"') > g0 && t.indexOf('data-unit="U1"') < g1, 'the board and its units are inside the turned group');
  assert.ok(t.indexOf('class="hud"') > g1, 'the HUD caption is after the group (not turned)');
  assert.match(t, /\.w40k-board\[data-rot="90"\] g\.w40k-rot text, [^{]*g\.w40k-rot rect\.lbl, [^{]*g\.name-plate rect \{[^}]*rotate\(-90deg\)/, 'texts and their label boxes are turned back upright');
  assert.ok(t.endsWith('</svg>'));
  assert.match(rotateBoardMarkup(svg, 180), /viewBox="0 0 1760 2400"[^>]*>.*matrix\(-1 0 0 -1 1760 2400\)/s);
});
