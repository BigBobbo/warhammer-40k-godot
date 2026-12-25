// Board parity #12 (the player toggles, toggles.ts): A aura rings (Main._refresh_aura_rings + RangeCircle), G 1" grid
// (Main._toggle_grid_overlay), Tab threat view (ThreatOverlay), X LoS probe (LineOfSightManager + LineOfSightVisual)
// and the cover shields (TerrainCoverOverlay). Fixtures: Godot save custodes_lions_pretrigger (auras on both sides:
// Captain-General, Lord of Deceit, Ghazghkull's Waaagh! Banner) and cf_g01's live shooting. The keys are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { checkVisibility, coverTypeOf } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import { terrainFeaturesMemo } from '@w40k/engine/rules/wall-overlap';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { godotDefectsWithout } from '@w40k/engine/engine';
import { B, engineTables } from './support/cf-g01.ts';
import { auraRings, auraRingsSvg, boardRectPx, coverIcons, coverIconsSvg, gridSvg, longestRangedWeaponInches, losProbe, losProbeSvg, matchFaction, playerColor, threatRings, threatSvg, threatViewer, uncoveredArcs, unionOutline } from '../src/toggles.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict };
const lions = (): Live => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/custodes_lions_pretrigger.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'reenter' } as never) as unknown as Live;
};
const shooting = (): Live => liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' }) as unknown as Live;

test('aura rings: ABILITY_EFFECTS aura_range (else "(Aura)" -> 6"), both players, at the first positioned model, in the faction colour', () => {
  const s = lions();
  const rings = auraRings(s.ctx, s.state);
  const by = Object.fromEntries(rings.map((r) => [r.ability, r]));
  assert.deepEqual(Object.keys(by).sort(), ['Captain-General', "Ghazghkull's Waaagh! Banner (Aura)", 'Lord of Deceit (Aura)']);
  assert.equal(by['Captain-General'].inches, 6);
  assert.equal(by['Lord of Deceit (Aura)'].inches, 12);
  assert.equal(matchFaction('Adeptus Custodes'), 'custodes');
  assert.equal(by['Captain-General'].color, 'rgb(217,179,51)'); // custodes Auramite gold (0.85, 0.7, 0.2)
  assert.equal(by["Ghazghkull's Waaagh! Banner (Aura)"].color, playerColor(s.state, 2));
  const u = s.state.units[by['Captain-General'].unitId];
  const m = (u.models as Dict[]).find((q) => q.position)!;
  assert.deepEqual([by['Captain-General'].x, by['Captain-General'].y], [Number(m.position.x), Number(m.position.y)]);
  const svg = auraRingsSvg(rings);
  assert.match(svg, /class="aura-label"[^>]*>Captain-General: 6&quot;<\/text>/);
  assert.match(svg, /r="240" fill="none" stroke="rgb\(217,179,51\)" stroke-opacity="0.5" stroke-width="2" stroke-dasharray="12 /);
  assert.equal((svg.match(/<animate attributeName="opacity"/g) ?? []).length, rings.length, 'pulsing');
});

test('grid: 1" lines with 6" majors and edge rulers — hard-coded 60" x 44" (GODOT DEFECT on the 44" x 60" board)', () => {
  const svg = gridSvg(shooting().ctx, shooting().state);
  assert.equal((svg.match(/<line /g) ?? []).length, 61 + 45);
  assert.equal((svg.match(/stroke-width="4"/g) ?? []).length, 11 + 8);
  assert.match(svg, /<line x1="2400" y1="0" x2="2400" y2="1760"/);
  assert.equal((svg.match(/class="ruler"/g) ?? []).length, 11 + 7);
  assert.match(svg, />60&quot;<\/text>/);
});

test('threat view: one shoot + one charge ring per enemy unit of the viewer, base edge to base edge, union outlines', () => {
  const s = shooting();
  const viewer = threatViewer(s.state, 0);
  assert.equal(viewer, Number(s.state.meta.active_player));
  assert.equal(threatViewer(s.state, 0, (p) => p === 2), 1, 'one human against the AI: the human');
  assert.equal(threatViewer(s.state, 2), 2, 'networked: the local seat');
  const rings = threatRings(s.state, viewer);
  const units = s.state.units as Dict;
  assert.ok(rings.length > 0 && rings.length % 2 === 0);
  for (const r of rings) {
    assert.notEqual(Number(units[r.unitId].owner), viewer);
    if (r.kind === 'charge') assert.ok(r.circles.length > 0 && r.circles.every((c) => c.r > 480));
    else assert.equal(r.rangeInches, r.circles.length ? longestRangedWeaponInches(units[r.unitId]) || r.rangeInches : 0);
  }
  // two overlapping circles: one outline of two arcs, the shared lens left out
  const two = unionOutline([{ c: { x: 0, y: 0 }, r: 100 }, { c: { x: 100, y: 0 }, r: 100 }]);
  assert.equal(two.length, 2);
  for (const line of two) for (const v of line) assert.ok(Math.hypot(v.x, v.y) >= 99.999 && Math.hypot(v.x - 100, v.y) >= 99.999);
  assert.deepEqual(uncoveredArcs([]), [[0, 2 * Math.PI]]);
  const svg = threatSvg(rings, boardRectPx(s.state), 0.5, viewer);
  assert.match(svg, /<g class="threat-fill" data-kind="shoot" opacity="0.15" fill="rgb\(242,217,38\)">/);
  assert.match(svg, /<g class="threat-fill" data-kind="charge" opacity="0.1" fill="rgb\(230,51,51\)">/);
  assert.match(svg, /<rect x="0" y="0" width="1760" height="2400"\/>/);
  assert.match(svg, /stroke="rgb\(230,51,51\)" stroke-opacity="0.9" stroke-width="4" stroke-dasharray="20 12"/, 'charge outline dashed 10/6 screen px at scale 0.5');
});

test('LoS probe: the models within 72" with EnhancedLineOfSight to a 1 mm point at the cursor; target cross, lines, rings, names', () => {
  const s = shooting();
  const target = { x: 880, y: 1200 };
  const sights = losProbe(s.ctx, s.state, target);
  assert.ok(sights.length > 0);
  const features = terrainFeaturesMemo(s.state as never);
  const pt = placement.geomModel({ position: target, base_type: 'circular', base_mm: 1 });
  for (const q of sights.slice(0, 5)) {
    assert.ok(Math.hypot(q.pos.x - target.x, q.pos.y - target.y) <= 72 * 40);
    const m = (s.state.units[q.unitId].models as Dict[]).find((mm) => mm.position && Number(mm.position.x) === q.pos.x && Number(mm.position.y) === q.pos.y)!;
    assert.equal(checkVisibility(placement.geomModel(m), pt, features).hasLos, true);
  }
  const svg = losProbeSvg(target, sights);
  assert.match(svg, new RegExp(`data-visible="${sights.length}"`));
  assert.equal((svg.match(/class="probe-line"/g) ?? []).length, sights.length);
  assert.match(svg, /<g class="probe-target" stroke="rgb\(255,51,26\)"/);
  assert.match(svg, /stroke="rgb\(255,217,0\)" stroke-opacity="0.8" stroke-width="3"/);
  assert.equal(losProbeSvg(null, sights), '');
});

test('cover shields: one per terrain piece at its area centroid, "+1" / "+2" / "LB", a constant 30 x 34 screen px', () => {
  const s = shooting();
  const icons = coverIcons(s.state);
  const features = terrainFeaturesMemo(s.state as never);
  assert.equal(icons.length, features.filter((p) => String(p.id ?? '') !== '').length);
  for (const [i, ic] of icons.entries()) assert.equal(ic.label, coverTypeOf(features[i]));
  assert.ok(icons.some((i) => i.label === 'LB') && icons.some((i) => i.label === '+2'));
  const svg = coverIconsSvg(icons, 0.5);
  assert.equal((svg.match(/class="cover-shield"/g) ?? []).length, icons.length);
  assert.match(svg, /scale\(2\.0000\)/, 'counter-scaled to the screen');
});

// ---- the Godot defects fixed behind the switch (godotDefect(ctx, 'Z4-n'); faithful above)
const fixedCtx = (ctx: unknown, ...ids: Parameters<typeof godotDefectsWithout>): never => {
  const c = ctx as { settings: object };
  return { ...c, settings: { ...c.settings, godotDefects: godotDefectsWithout(...ids) } } as never;
};

test('Z4-6 fixed: the grid is the battlefield\'s own size (44" x 60"), faithful stays 60" x 44"', () => {
  const s = shooting();
  const svg = gridSvg(fixedCtx(s.ctx, 'Z4-6'), s.state);
  assert.match(svg, /data-w="44" data-h="60"/);
  assert.equal((svg.match(/<line /g) ?? []).length, 45 + 61);
  assert.match(svg, /<line x1="1760" y1="0" x2="1760" y2="2400"/, 'the last vertical line on the right edge, full height');
  assert.match(gridSvg(s.ctx, s.state), /data-w="60" data-h="44"/, 'faithful unchanged');
});

test('Z4-7 fixed: the LoS probe skips destroyed models; faithful probes them', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_ab_command.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'reenter' } as never) as unknown as Live;
  // the cursor just beside a destroyed model that kept its position
  let dead: Dict | null = null;
  for (const u of Object.values(s.state.units as Dict)) for (const m of (u as Dict).models ?? []) if (!dead && m.alive === false && m.position) dead = m;
  assert.ok(dead, 'a destroyed model with a position');
  const target = { x: Number(dead!.position.x) + 30, y: Number(dead!.position.y) };
  const faithful = losProbe(s.ctx, s.state, target);
  const fixed = losProbe(fixedCtx(s.ctx, 'Z4-7'), s.state, target);
  assert.ok(faithful.some((q) => q.dead), 'faithful: destroyed models see the cursor');
  assert.ok(fixed.length > 0 && fixed.every((q) => !q.dead), 'fixed: only alive models');
  assert.equal(fixed.length, faithful.filter((q) => !q.dead).length, 'the alive sights are the same');
  assert.match(losProbeSvg(target, faithful), /data-dead="true"/);
  assert.doesNotMatch(losProbeSvg(target, fixed), /data-dead="true"/);
});
