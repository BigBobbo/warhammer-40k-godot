// SettingsService.board_style on the board (W12-1): BoardVisual.set_board_style's surfaces, drawn by renderBoardSvg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_STYLES, styledSurfaceSvg, grassSurfaceSvg } from '../src/board-surface.ts';
import { renderBoardSvg } from '../src/svg.ts';
import { resolveAnchor, stateAtAction } from '../src/index.ts';
import { B } from './support/cf-g01.ts';

test('every board_style draws its own surface; grass and tilepack use the grass texture', () => {
  assert.deepEqual([...BOARD_STYLES], ['grass', 'mud', 'desert', 'stone', 'felt', 'tilepack', 'none']);
  assert.equal(styledSurfaceSvg('grass'), grassSurfaceSvg);
  assert.equal(styledSurfaceSvg('tilepack'), grassSurfaceSvg);
  // the shaders' base_color (mud 0.18,0.13,0.08 / desert 0.45,0.35,0.20 / stone 0.25,0.24,0.22) and BoardBackground's 0.10,0.20,0.08
  const base: { [k: string]: string } = { mud: 'rgb(46,33,20)', desert: 'rgb(115,89,51)', stone: 'rgb(64,61,56)', felt: 'rgb(26,51,20)', none: 'rgb(26,51,20)' };
  for (const [style, rgb] of Object.entries(base)) {
    const svg = styledSurfaceSvg(style as never)(1760, 2640);
    assert.match(svg, new RegExp(`class="battlefield" data-surface="${style}"`), style);
    assert.ok(svg.includes(rgb), `${style}: ${rgb}`);
  }
  // felt / none are solid; the speckled ones carry a pattern
  assert.ok(!styledSurfaceSvg('none')(100, 100).includes('<pattern'));
  assert.ok(styledSurfaceSvg('mud')(100, 100).includes('<pattern id="w40k-surface-mud"'));
});

test('renderBoardSvg: a style surface keeps the grass board frame and grid; flat stays the plain sand map', () => {
  const st = stateAtAction(B, resolveAnchor(B, 'first-turn'));
  const desert = renderBoardSvg(st as never, { surface: 'desert' });
  assert.ok(desert.includes('data-surface="desert"'));
  assert.ok(desert.includes('class="board-frame"'));
  assert.ok(!desert.includes('data-surface="grass"'));
  const flat = renderBoardSvg(st as never, { surface: 'flat' });
  assert.ok(!flat.includes('data-surface='));
});
