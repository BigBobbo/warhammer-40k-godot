// W12-B: SettingsService's token look on the board (unit-styles.ts): unit_visual_style, unit_color_display_mode and
// colorblind_mode, as TokenVisual._draw paints them, on a recorded Custodes (P1) vs Orks (P2) game (cf_g01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { renderBoardSvg } from '../src/svg.ts';
import { resolveAnchor, stateAtAction } from '../src/index.ts';
import { UNIT_STYLES, classicColors, colorblindBadgeSvg, factionGlyphSvg, fullModeColors } from '../src/unit-styles.ts';
import { B } from './support/cf-g01.ts';

const st = stateAtAction(B, resolveAnchor(B, 'first-turn'));
const parse = (svg: string): Document => {
  const w = new Window();
  return new w.DOMParser().parseFromString(svg.startsWith('<svg') ? svg : `<svg xmlns="http://www.w3.org/2000/svg">${svg}</svg>`, 'image/svg+xml') as unknown as Document;
};
const models = (d: Document, unit: string): Element[] => [...d.querySelectorAll(`g.model[data-unit="${unit}"]:not(.dead)`)];
const baseOf = (m: Element): Element => m.firstElementChild!;

test('the Unit Style dropdown: SettingsMenu order; the default (letter, ring, no badge) draws exactly as before', () => {
  assert.deepEqual([...UNIT_STYLES], ['letter', 'enhanced', 'style_a', 'style_b', 'classic']);
  const before = renderBoardSvg(st as never, { unitVisuals: true });
  assert.equal(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: 'letter', unitColorMode: 'ring', colorblind: false }), before);
  assert.ok(before.includes('class="faction-ring"'));
  assert.ok(!before.includes('class="model-number"'));
});

test('classic: Godot\'s player-slot base (P1 dark blue-grey + gold, P2 crimson + bone, 3.5 px), the model number, no squad ring or silhouette', () => {
  const d = parse(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: 'classic' }));
  assert.equal(d.querySelector('g.units')?.getAttribute('data-unit-style'), 'classic');
  assert.equal(d.querySelectorAll('.faction-ring').length, 0);
  assert.equal(d.querySelectorAll('use.silhouette').length, 0);
  const p1 = models(d, 'U_BLADE_CHAMPION_A')[0];
  assert.deepEqual([baseOf(p1).getAttribute('fill'), baseOf(p1).getAttribute('stroke'), baseOf(p1).getAttribute('stroke-width')], ['rgb(51,64,115)', 'rgb(212,150,97)', '3.5']);
  const orks = [...d.querySelectorAll('g.unit[data-owner="2"]')].find((u) => u.querySelectorAll('g.model:not(.dead)').length >= 3)!;
  const p2 = orks.querySelector('g.model:not(.dead)')!;
  assert.deepEqual([baseOf(p2).getAttribute('fill'), baseOf(p2).getAttribute('stroke')], ['rgb(128,31,26)', 'rgb(217,204,166)']);
  // TokenVisual._draw_model_number: 1, 2, 3 … through the unit
  const nums = [...orks.querySelectorAll('g.model:not(.dead) .model-number')].map((g) => g.getAttribute('data-number'));
  assert.deepEqual(nums.slice(0, 3), ['1', '2', '3']);
  assert.deepEqual(classicColors(1), { fill: 'rgb(51,64,115)', border: 'rgb(212,150,97)', borderRgb: [0.83, 0.59, 0.38] });
});

test('style_a: a unit-type silhouette in the border colour at 60 %; style_b: the faction glyph (aquila for Custodes, Ork skull)', () => {
  const a = parse(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: 'style_a' }));
  const sil = models(a, 'U_BLADE_CHAMPION_A')[0].querySelector('use.silhouette')!;
  assert.equal(sil.getAttribute('color'), 'rgb(212,150,97)');
  assert.equal(sil.parentElement!.getAttribute('opacity'), '0.6');
  const b = parse(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: 'style_b' }));
  assert.equal(b.querySelectorAll('use.silhouette').length, 0);
  assert.equal(models(b, 'U_BLADE_CHAMPION_A')[0].querySelector('.faction-glyph')?.getAttribute('data-glyph'), 'aquila');
  const ork = b.querySelector('g.unit[data-owner="2"] g.model:not(.dead) .faction-glyph')!;
  assert.equal(ork.getAttribute('data-glyph'), 'ork-skull');
  assert.match(ork.innerHTML, /rgba\(217,204,166,0\.6\)/);
  assert.equal(parse(factionGlyphSvg('Necrons', 20, 'rgba(1,2,3,0.6)')).querySelector('.faction-glyph')?.getAttribute('data-glyph'), 'skull');
});

test('enhanced: the faction gradient, metallic rim and accent ring, the silhouette, a chevron over CHARACTER models only', () => {
  const d = parse(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: 'enhanced' }));
  const champ = models(d, 'U_BLADE_CHAMPION_A')[0];
  // Custodes primary (0.85, 0.7, 0.2) darkened 0.45 -> (0.4675, 0.385, 0.11)
  assert.equal(champ.querySelector('.base')?.getAttribute('fill'), 'rgb(119,98,28)');
  assert.equal(champ.querySelector('.faction-accent')?.getAttribute('stroke'), 'rgba(217,179,51,0.8)');
  assert.ok(champ.querySelector('.leader-chevron'));
  assert.ok(champ.querySelector('use.silhouette'));
  const boyz = [...d.querySelectorAll('g.unit[data-owner="2"]')].find((u) => !u.querySelector('.leader-chevron'))!;
  assert.ok(boyz, 'a non-CHARACTER Ork unit has no chevron');
  assert.equal(boyz.querySelector('.faction-accent')?.getAttribute('stroke'), 'rgba(153,179,77,0.8)');
});

test('Unit Color "full": the letter style\'s base is the squad colour (border its 0.6 shade); "ring" keeps the player colour', () => {
  const ring = parse(renderBoardSvg(st as never, { unitVisuals: true }));
  const full = parse(renderBoardSvg(st as never, { unitVisuals: true, unitColorMode: 'full' }));
  assert.equal(full.querySelector('g.units')?.getAttribute('data-unit-color'), 'full');
  const ringM = models(ring, 'U_BLADE_CHAMPION_A')[0];
  const fullM = models(full, 'U_BLADE_CHAMPION_A')[0];
  const squad = fullM.querySelector('.faction-ring')!.getAttribute('data-color')!;
  assert.deepEqual([baseOf(fullM).getAttribute('fill'), baseOf(fullM).getAttribute('stroke')], [fullModeColors(squad).fill, fullModeColors(squad).stroke]);
  assert.notEqual(baseOf(ringM).getAttribute('fill'), baseOf(fullM).getAttribute('fill'));
  assert.deepEqual(fullModeColors('ff8000'), { fill: 'rgb(255,128,0)', stroke: 'rgb(153,77,0)' });
});

test('colorblind_mode: P1 tokens carry the triangle badge, P2 the square, in every style', () => {
  for (const style of UNIT_STYLES) {
    const d = parse(renderBoardSvg(st as never, { unitVisuals: true, unitStyle: style, colorblind: true }));
    const p1 = d.querySelectorAll('g.unit[data-owner="1"] g.model:not(.dead) .colorblind-badge');
    const p2 = d.querySelectorAll('g.unit[data-owner="2"] g.model:not(.dead) .colorblind-badge');
    assert.ok(p1.length > 0 && p2.length > 0, style);
    assert.ok([...p1].every((b) => b.getAttribute('data-shape') === 'triangle'), style);
    assert.ok([...p2].every((b) => b.getAttribute('data-shape') === 'square'), style);
    assert.equal(d.querySelectorAll('g.model.dead .colorblind-badge').length, 0);
  }
  // at (r + 14, r + 4), half-size 14
  assert.match(colorblindBadgeSvg(2, 20), /<rect x="20" y="10" width="28" height="28"/);
  assert.match(colorblindBadgeSvg(1, 20), /points="34,10 20,35.9 48,35.9"/);
});
