// Board parity #5 (shooting aids, shooting-aids.ts) on cf_g01's first live SHOOTING (human seats): the range circles
// and distance labels are the engine's rangeBands (ShootingController._show_range_indicators /
// _highlight_enemies_by_range), the chips follow the declaration order, the LoS line is the engine's sight line and
// cover verdict, and the shooting line is one line per confirmed target. The real clicks / hover are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { rangeBands } from '@w40k/engine/preview/shooting';
import { LOS_COLORS, SHOT_EFFECT_MS, TARGET_CHIP_COLORS, TargetChipLetters, losLine, shootingAids, shootingAidsOverSvg, shootingAidsUnderSvg, shotEffectSvg, shotLines, targetChips } from '../src/shooting-aids.ts';
import { B, engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict; validate(a: Dict): { valid: boolean }; dispatch(a: Dict): { success: boolean } };

/** cf_g01's first live SHOOTING, the first offered shooter with eligible targets selected (SELECT_SHOOTER). */
function selectShooter(): { s: Live; shooter: string } {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' }) as unknown as Live;
  const u = Object.keys(s.state.units).find((id) => s.validate({ type: 'SELECT_SHOOTER', actor_unit_id: id }).valid && F.shootingTargets(s.ctx, s.state, id).length > 0)!;
  assert.ok(u, 'a shooter with targets');
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: u }).success);
  return { s, shooter: u };
}

test('range circles + distance labels = the engine rangeBands (one ring per weapon, RF / melta dashed), Godot label text', () => {
  const { s, shooter } = selectShooter();
  const aids = shootingAids(s.ctx, s.state, { letters: new TargetChipLetters() });
  assert.equal(aids.shooter, shooter);
  const bands = rangeBands(s.ctx, s.state, shooter);
  assert.ok(bands.reference && bands.weapons.length > 0);
  const want = bands.weapons.reduce((k, w) => k + 1 + (w.rapid_fire_range_inches !== null ? 1 : 0) + (w.melta_range_inches !== null ? 1 : 0), 0);
  assert.equal(aids.rings.length, want);
  for (const r of aids.rings) {
    assert.deepEqual([r.x, r.y], [bands.reference.x, bands.reference.y]);
    assert.equal(r.dashed, r.kind !== 'range');
    assert.match(r.label, /: \d+"$/);
  }
  const w0 = bands.weapons[0];
  const ring0 = aids.rings.find((r) => r.kind === 'range' && r.weaponId === w0.weapon_id)!;
  assert.equal(ring0.r, w0.range_inches * 40);
  assert.equal(ring0.label, `${w0.name}: ${w0.range_inches.toFixed(0)}"`);
  // one label per enemy unit with a distance, text %.1f", colour by the in-range verdict
  const enemies = bands.enemies.filter((e) => e.min_distance_px !== null);
  assert.equal(aids.labels.length, enemies.length);
  for (const l of aids.labels) {
    const e = enemies.find((x) => x.unit_id === l.unitId)!;
    assert.equal(l.text, `${(e.min_distance_px! / 40).toFixed(1)}"`);
    assert.equal(l.inRange, e.in_range);
  }
  const svg = shootingAidsUnderSvg(aids);
  assert.equal((svg.match(/class="range-ring"/g) ?? []).length, aids.rings.length);
  assert.equal((svg.match(/class="range-label"/g) ?? []).length, aids.labels.length);
  // the opponent's seat sees no circles / labels (the selecting player's screen)
  const other = Number(s.state.meta.active_player) === 1 ? 2 : 1;
  const theirs = shootingAids(s.ctx, s.state, { seat: other, letters: new TargetChipLetters() });
  assert.deepEqual([theirs.rings.length, theirs.labels.length], [0, 0]);
});

test('target chips: A, B... in declaration order with TARGET_CHIP_COLORS; letters stable when a target is dropped', () => {
  const { s, shooter } = selectShooter();
  const targets = F.shootingTargets(s.ctx, s.state, shooter);
  const letters = new TargetChipLetters();
  letters.forShooter(shooter);
  for (const a of F.shootingAssignActions(s.ctx, s.state, shooter, targets[0])) assert.ok(s.dispatch(a).success);
  const chips = targetChips(s.state, letters);
  assert.deepEqual(chips.map((c) => [c.unitId, c.letter, c.color, c.emphasis]), [[targets[0], 'A', TARGET_CHIP_COLORS[0], 'normal']]);
  const a0 = (s.state.units[targets[0]].models as Dict[]).find((m) => m.alive !== false)!.position;
  assert.deepEqual([chips[0].x, chips[0].y], [a0.x + 20, a0.y - 74]);
  // a letter, once given, is kept by the activation; a new shooter starts over
  letters.letterOf('SOME_OTHER_TARGET');
  assert.equal(letters.letters.get(targets[0]), 'A');
  assert.equal(letters.forShooter('ANOTHER').letters.size, 0);
});

test('hover LoS line: the engine sight-line pair, Godot colour for the verdict, the closest range at its midpoint', () => {
  const { s, shooter } = selectShooter();
  const enemy = Object.keys(s.state.units).find((u) => Number(s.state.units[u].owner) !== Number(s.state.meta.active_player) && (s.state.units[u].models as Dict[]).some((m) => m.alive !== false && m.position))!;
  const line = losLine(s.ctx, s.state, shooter, enemy)!;
  assert.ok(line);
  assert.ok(['clear', 'obscured', 'blocked'].includes(line.state));
  assert.match(line.rangeText, /^\d+\.\d"$/);
  const aids = shootingAids(s.ctx, s.state, { hover: enemy, letters: new TargetChipLetters() });
  assert.deepEqual(aids.los, line);
  const svg = shootingAidsOverSvg(aids, 1);
  assert.ok(svg.includes(`data-los="${line.state}"`) && svg.includes(LOS_COLORS[line.state]));
  // hovering a friendly unit draws nothing
  assert.equal(shootingAids(s.ctx, s.state, { hover: shooter, letters: new TargetChipLetters() }).los, null);
});

test('shooting line: one line per confirmed target after CONFIRM_TARGETS; the effect ends after 4.4 s', () => {
  const { s, shooter } = selectShooter();
  assert.equal(shotLines(s.ctx, s.state), null);
  const t = F.shootingTargets(s.ctx, s.state, shooter)[0];
  for (const a of F.shootingAssignActions(s.ctx, s.state, shooter, t)) assert.ok(s.dispatch(a).success);
  assert.ok(s.dispatch({ type: 'CONFIRM_TARGETS', actor_unit_id: shooter }).success);
  const sl = shotLines(s.ctx, s.state);
  assert.ok(sl && sl.lines.length === 1 && sl.lines[0].targetId === t && sl.lines[0].weapon !== '');
  const fx = { key: sl.key, shooter, start: 0, animate: true, lines: sl.lines };
  const svg = shotEffectSvg(fx, 100);
  assert.ok(svg.includes('class="shooting-line"') && svg.includes('class="muzzle"') && svg.includes(sl.lines[0].weapon));
  assert.equal(shotEffectSvg(fx, SHOT_EFFECT_MS), '');
  assert.ok(!shotEffectSvg({ ...fx, animate: false }, 0).includes('class="muzzle"'), 'a remote seat: the static line');
});

