// Combat Calc board planner — 11e line of sight, cover and next-turn threat.
// Run: node --test server/tests/calc-sight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import(new URL('../public/calc/sight.mjs', import.meta.url).href);
const B = await import(new URL('../public/calc/board.mjs', import.meta.url).href);

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const INF32 = B.footprint({ shape: 'round', diameter: 32 });
// a unit of n 32 mm models in a row, centred on (x, y)
const unit = (x, y, n = 1, keywords = ['INFANTRY']) => ({ x, y, keywords, models: B.formation([{ count: n, fp: INF32 }], { perRow: 5 }) });

// a dense ruin AREA (10..16 x 20..30) with a solid dense wall FEATURE inside it, and a light area elsewhere
const PIECES = [
  { id: 'ruin', cls: 'area', cat: 'dense', poly: rect(10, 20, 16, 30) },
  { id: 'wall', cls: 'feature', cat: 'dense', parent: 'ruin', poly: rect(12.8, 21, 13.2, 29) },
  { id: 'crater', cls: 'area', cat: 'exposed', poly: rect(30, 20, 36, 30) },
  { id: 'woods', cls: 'area', cat: 'light', poly: rect(20, 40, 26, 46) },
];

test('open ground: clear, no cover', () => {
  const v = S.sightVerdict(unit(5, 5, 5), unit(35, 5, 5), PIECES);
  assert.equal(v.verdict, 'clear');
  assert.equal(v.targetSeen, 5);
  assert.equal(v.cover, false);
  assert.equal(v.borderline, false);
});

test('13.10: a dense area between the units blocks sight', () => {
  const v = S.sightVerdict(unit(5, 25), unit(22, 25), PIECES);
  assert.equal(v.verdict, 'blocked');
});

test('13.10: the area does not block a model that is within it (exclusion) — but its Solid wall still does (13.11)', () => {
  // target inside the ruin, on the near side of the wall: visible, and in cover (INFANTRY within an area)
  const near = S.sightVerdict(unit(5, 25), unit(11.5, 25), PIECES);
  assert.equal(near.verdict, 'clear');
  assert.equal(near.cover, true);
  assert.equal(near.coverWhy, 'in a terrain area');
  // target inside the ruin behind the wall: the Solid feature blocks
  const behind = S.sightVerdict(unit(5, 25), unit(14.8, 25), PIECES);
  assert.equal(behind.verdict, 'blocked');
});

test('exposed areas never block sight; cover only for INFANTRY / BEASTS / SWARM within one', () => {
  const inf = S.unitSight(unit(22, 25), unit(33, 25), PIECES);
  assert.equal(S.sightClass(inf), 'clear');
  assert.equal(inf.cover, true);
  const tank = S.unitSight(unit(22, 25), unit(33, 25, 1, ['VEHICLE']), PIECES);
  assert.equal(tank.cover, false);
});

test('13.08: a target only partly visible (not fully visible) has cover even in the open', () => {
  // target just past the ruin's corner: some sight lines clip the area, some do not
  const v = S.unitSight(unit(5, 31), unit(22, 29.6, 1, ['VEHICLE']), PIECES);
  assert.equal(S.sightClass(v), 'clear');
  assert.equal(v.cover, true);
  assert.equal(v.coverWhy, 'not fully visible');
});

test('borderline: a sight line skimming an area corner is flagged "check on the table"', () => {
  // the target's lowest point is seen just over the ruin's corner (16, 30): fully visible, but half an inch lower it is not
  const v = S.sightVerdict(unit(5, 31), unit(22, 30, 1, ['VEHICLE']), PIECES);
  assert.deepEqual([v.cover, v.borderline], [false, true]);
  // an inch clear of the corner the answer no longer hangs on half an inch
  assert.equal(S.sightVerdict(unit(5, 31), unit(22, 31, 1, ['VEHICLE']), PIECES).borderline, false);
});

test('13.09: infantry in an area with a dense feature can be Hidden beyond 15"', () => {
  const far = S.unitSight(unit(40, 25), unit(11.5, 25), PIECES);
  assert.equal(far.hidden, true);
  const close = S.unitSight(unit(5, 25), unit(11.5, 25), PIECES);
  assert.equal(close.hidden, false);
});

test('range: only attacker models within range count', () => {
  const att = { ...unit(5, 5, 10), x: 5 };
  const s = S.unitSight(att, unit(30, 5), PIECES, { range: 20 });
  assert.ok(s.attackersSeeing > 0 && s.attackersSeeing < 10, `${s.attackersSeeing} of 10 in range`);
});

test('threat next turn: shooting envelope and charge odds after a normal move', () => {
  const enemy = unit(20, 5), me = unit(20, 25);
  const gap = 20 - 32 / 25.4; // centre gap minus two 16 mm radii
  const t = S.threatTo(enemy, me, { move: 6, ranges: [12, 18], melee: true });
  assert.ok(Math.abs(t.gap - gap) < 1e-9);
  assert.ok(t.shoot && Math.abs(t.shoot.margin - (24 - gap)) < 1e-9, 'M6 + 18" reaches');
  // 11.04: the roll must be at least what is left after the move. 18.74" - 6" = 12.74": more than 12", no charge
  assert.equal(t.charge, null, String(t.charge));
  // with an 8" move 10.74" are left: an 11 on 2D6 = 3/36 (the old "gap - 2" rule gave a 9: 28%)
  const t8 = S.threatTo(enemy, me, { move: 8, ranges: [], melee: true });
  assert.ok(Math.abs(t8.charge - 3 / 36) < 1e-12, String(t8.charge));
  // a normal move cannot end engaged: more than 2" are always left, so at least a 3 is needed
  const close = S.threatTo(unit(20, 5), unit(20, 5 + 32 / 25.4 + 4), { move: 10, ranges: [], melee: true });
  assert.ok(Math.abs(close.gap - 4) < 1e-9 && Math.abs(close.charge - 35 / 36) < 1e-12 && !close.engaged, JSON.stringify(close));
  // already engaged: no charge needed
  const eng = S.threatTo(unit(20, 5), unit(20, 5 + 32 / 25.4 + 1.5), { move: 6, ranges: [], melee: true });
  assert.ok(eng.engaged && eng.charge === 1, JSON.stringify(eng));
  assert.equal(S.threatTo(enemy, me, { move: 6, ranges: [12] }).shoot, null, '6 + 12 = 18 < gap');
  assert.equal(S.p2d6(7), 21 / 36);
  assert.equal(S.chargeReach(6, 0.8), 6 + 5, '2D6 >= 5 is 83%: targets up to 5" from where the move ends');
  assert.equal(S.chargeReach(6, 0.4), 6 + 8, '2D6 >= 8 is 42%');
});

test('performance: 10 vs 20 models across a real GW layout in well under a second', () => {
  const l = B.LAYOUTS[0];
  const t0 = Date.now();
  const v = S.sightVerdict(unit(10, 8, 10), unit(30, 50, 20), l.pieces);
  const ms = Date.now() - t0;
  assert.ok(['clear', 'partial', 'blocked'].includes(v.verdict));
  assert.ok(ms < 1500, `${ms} ms`);
});

// ---- round 3 fixes (1.101): Hidden in light terrain, gone to ground, detection range in threats

test('13.09 with its errata: an area with a LIGHT feature hides infantry too; 13.11.01 gone to ground is 12"', () => {
  const pieces = [
    { id: 'wood', cls: 'area', cat: 'light', poly: rect(20, 20, 26, 30) },
    { id: 'trees', cls: 'feature', cat: 'light', parent: 'wood', poly: rect(22, 22, 23, 28) },
    { id: 'bare', cls: 'area', cat: 'light', poly: rect(30, 40, 36, 50) },        // an area with no feature
  ];
  const inWood = unit(21, 25);
  assert.equal(S.canHide(inWood, pieces), true, 'infantry in an area that holds a light feature');
  assert.equal(S.canHide(unit(33, 45), pieces), false, 'an area without a light or dense feature does not hide');
  assert.equal(S.canHide(unit(5, 5), pieces), false, 'open ground');
  assert.equal(S.canHide(unit(21, 25, 1, ['VEHICLE']), pieces), false, 'only INFANTRY / BEASTS / SWARM');
  const far = S.unitSight(unit(21, 5), inWood, pieces), near = S.unitSight(unit(21, 12), inWood, pieces);
  assert.deepEqual([far.hiddenCapable, far.hidden, far.detect], [true, true, 15], `${far.nearest.toFixed(1)}" away`);
  assert.deepEqual([near.hidden, near.detect], [false, 15], `${near.nearest.toFixed(1)}" away: inside the detection range`);
  // the dense ruin of PIECES: behind its wall the unit is not fully visible -> gone to ground, 3" less
  const behind = S.unitSight(unit(5, 25), unit(14.5, 25), PIECES);
  assert.deepEqual([behind.hiddenCapable, behind.goneToGround, behind.detect], [true, true, 12]);
});

test('a unit that can only be seen from close by must be approached: detection range in the threat', () => {
  const enemy = unit(20, 5), me = unit(20, 35);            // 28.7" apart
  const open = S.threatTo(enemy, me, { move: 6, ranges: [36] });
  assert.ok(open.shoot && !open.unseen, 'a 36" gun reaches after a 6" move');
  const hidden = S.threatTo(enemy, me, { move: 6, ranges: [36], detect: S.HIDDEN_RANGE });
  assert.deepEqual([hidden.shoot, hidden.unseen], [null, true], 'in range, but 6" + 15" does not bring it within the detection range');
  const close = S.threatTo(unit(20, 16), me, { move: 6, ranges: [36], detect: S.HIDDEN_RANGE });
  assert.ok(close.shoot && Math.abs(close.shoot.margin - (6 + 15 - close.gap)) < 1e-9, 'it can move to within 15"');
  assert.equal(S.threatTo(enemy, me, { move: 6, ranges: [36], detect: S.LONE_OPERATIVE }).shoot, null, 'a Lone Operative: 12"');
});

test('what a unit can see (visibleCells): the same answer as unitSight for a model on each square, on a real layout', () => {
  const l = B.LAYOUTS[0];
  const u = unit(22, 8, 5);
  const v = S.visibleCells(u, l.pieces, { step: 4 });
  assert.equal(v.cols, 11); assert.equal(v.rows, 15);
  const groups = S.areaGroups(l.pieces);
  let seen = 0;
  for (let i = 0; i < v.cols; i++) for (let j = 0; j < v.rows; j++) {
    const s = S.unitSight(u, unit((i + 0.5) * 4, (j + 0.5) * 4, 1, []), l.pieces, { groups });
    assert.equal(v.cells[i * v.rows + j], s.targetSeen > 0 ? 1 : 0, `square ${i},${j}`);
    seen += v.cells[i * v.rows + j];
  }
  assert.ok(seen > 10 && seen < v.cells.length, `some squares seen, some hidden: ${seen}`);
});

test('seeGap: each attacker model\'s gap to the closest target model it can see (per-weapon range on the Board)', () => {
  // a 5-wide row (models ~1.26" apart) facing a lone model further along the same line, in the open
  const att = unit(40, 5, 5), tgt = unit(52, 5);
  const v = S.unitSight(att, tgt, [], { range: 24 });
  assert.equal(v.seeGap.length, 5);
  assert.ok(v.seeGap.every(g => Number.isFinite(g) && g > 0 && g <= 24));
  const sorted = [...v.seeGap].sort((a, b) => a - b);
  assert.ok(sorted[4] - sorted[0] > 4, 'the far end of the row is further away');
  // a model that cannot see the target (beyond the range given) has no gap
  const short = S.unitSight(att, tgt, [], { range: sorted[2] });
  assert.equal(short.seeGap.filter(Number.isFinite).length, short.seeingMask.filter(Boolean).length);
  assert.ok(short.seeGap.some(g => g === Infinity));
});

// ---- where a unit can shoot next turn (shotReachCells): move, then see + range from where it got to
const count = (v) => v.cells.reduce((a, c) => a + c, 0);
const at = (v, x, y) => v.cells[Math.floor(x / v.step) * v.rows + Math.floor(y / v.step)];

test('shotReachCells, open board: move + range, measured base edge to the middle of the square', () => {
  const u = unit(22, 30, 1);
  const v = S.shotReachCells(u, [], { move: 6, range: 12 });
  assert.equal(at(v, 22.5, 30.5 - 17), 1, '17" away: in reach after the move');
  assert.equal(at(v, 22.5, 30.5 - 20), 0, '20" away: out of reach');
  const still = S.shotReachCells(u, [], { move: 0, range: 12 });
  assert.equal(at(still, 22.5, 30.5 - 14), 0, 'no move: only its range');
  assert.ok(count(v) > count(still));
  assert.equal(count(S.shotReachCells(u, [], { move: 6, range: 0 })), 0, 'no gun, nothing');
});

test('shotReachCells: a unit behind terrain can step out and shoot what it cannot see from where it stands', () => {
  // a dense area in front of it: from where it stands it cannot see past it; a few inches on it is in the area
  // (13.10: it then sees out of it) or round its side
  const pieces = [{ id: 'block', cls: 'area', cat: 'dense', poly: rect(14, 20, 30, 25) }];
  const u = unit(22, 29, 1);
  const now = S.visibleCells(u, pieces);
  assert.equal(at(now, 22.5, 10.5), 0, 'hidden from where it stands');
  const v = S.shotReachCells(u, pieces, { move: 10, range: 24 });
  assert.equal(at(v, 22.5, 10.5), 1, 'after moving round the block it can shoot there');
  const short = S.shotReachCells(u, pieces, { move: 2, range: 24 });
  assert.equal(at(short, 22.5, 10.5), 0, 'a 2" move does not get it out from behind the block');
});

test('shotReachCells: a vehicle goes round a wall, infantry go through it (13.06)', () => {
  // a long solid wall (dense FEATURE, 5" high) between the unit and the squares north of it
  const pieces = [{ id: 'wall', cls: 'feature', cat: 'dense', h: 5, poly: rect(0, 20, 38, 21) }];
  const inf = S.shotReachCells(unit(10, 24, 1, ['INFANTRY']), pieces, { move: 6, range: 4 });
  const veh = S.shotReachCells(unit(10, 24, 1, ['VEHICLE']), pieces, { move: 6, range: 4 });
  assert.equal(at(inf, 10.5, 16.5), 1, 'infantry climb over and shoot beyond the wall');
  assert.equal(at(veh, 10.5, 16.5), 0, 'the vehicle cannot get round the wall in 6"');
  assert.ok(count(veh) < count(inf));
});

test('advanceOdds: the chance an Advance (D6) adds enough, with +1, a roll of 6 and a re-roll', () => {
  assert.equal(S.advanceOdds(0), 1);
  assert.ok(Math.abs(S.advanceOdds(3) - 4 / 6) < 1e-9, '3+ on a D6');
  assert.ok(Math.abs(S.advanceOdds(2.2) - 4 / 6) < 1e-9, '2.2" needs a 3');
  assert.equal(S.advanceOdds(7), 0, 'no D6 reaches 7');
  assert.ok(Math.abs(S.advanceOdds(7, { bonus: 1 }) - 1 / 6) < 1e-9, '+1: a 6 makes 7');
  assert.ok(Math.abs(S.advanceOdds(4, { reroll: true }) - 0.75) < 1e-9, 're-roll a miss: 1 - (1/2)^2');
  assert.equal(S.advanceOdds(6, { six: true }), 1, 'a roll it can change to a 6');
  assert.equal(S.advanceMax({ bonus: 2 }), 8);
  assert.equal(S.advanceMax(), 6);
});

// ---- rules audit (terrain and visibility): areas, fully visible, cover, the base as it lies, Hidden per model, Lone Operative
// units given model by model: [[x, y], ...]
const models = (list, keywords = ['INFANTRY'], fp = INF32, rot = 0) => ({ x: 0, y: 0, keywords, models: list.map(([dx, dy]) => ({ dx, dy, fp, rot })) });
const BIG60 = B.footprint({ shape: 'round', diameter: 60 });

test('13.10: the mirror image of a linked area is another area - a model in one does not see through the other', () => {
  // two halves that adjoin are one area; the same link name 20" away is its mirror image, a second area
  const half = (id, x0, x1, cat) => ({ id, cls: 'area', cat, link: '1', poly: rect(x0, 20, x1, 30) });
  const pieces = [half('a1', 4, 8, 'light'), half('a2', 8, 12, 'dense'), half('b1', 32, 36, 'dense'), half('b2', 36, 40, 'light'),
    { id: 'fa', cls: 'feature', cat: 'dense', parent: 'a2', poly: rect(9, 28, 11, 29) }];
  const g = S.areaGroups(pieces);
  assert.equal(g.get('a1'), g.get('a2'), 'the two halves of one area');
  assert.equal(g.get('fa'), g.get('a1'), 'a feature belongs to the area it is placed in');
  assert.equal(g.get('b1'), g.get('b2'));
  assert.notEqual(g.get('a1'), g.get('b1'), 'the mirror image is not the same area');
  // from within area a (either half) a model sees out of it (13.10 exclusion), but not through area b
  const tank = (x) => models([[x, 22]], ['VEHICLE']);
  assert.equal(S.unitSight(models([[6, 22]]), tank(20), pieces).targetSeen, 1, 'out of its own area, through its other half');
  assert.equal(S.unitSight(models([[6, 22]]), tank(43), pieces).targetSeen, 0, 'area b is between them and neither model is within it');
  assert.equal(S.unitSight(models([[34, 22]]), tank(43), pieces).targetSeen, 1);
  // the same on a GW layout: link "1" names area-short-line-12 (east) and area-short-line-13 (west), 28" apart
  // (disruption_vs_reconnaissance_1 was the example until the Event Companion v1.4 redrew it, its links named apart)
  const l = B.LAYOUTS.find(x => x.id === 'disruption_vs_disruption_2');
  const lg = S.areaGroups(l.pieces);
  assert.notEqual(lg.get('area-short-line-12'), lg.get('area-short-line-13'));
  assert.equal(lg.get('area-short-line-12'), lg.get('area-medium-16'), 'the piece that adjoins it is the same area');
  assert.equal(S.unitSight(models([[36, 28]]), models([[2, 32]], ['VEHICLE']), l.pieces).targetSeen, 0, 'from area-short-line-12, a model beyond area-short-line-13');
  // on every layout: the pieces of one area lie together (no area is spread over places more than 1" apart)
  for (const lay of B.LAYOUTS) {
    const grp = S.areaGroups(lay.pieces), by = new Map();
    for (const p of lay.pieces.filter(q => q.cls === 'area')) by.set(grp.get(p.id), [...(by.get(grp.get(p.id)) ?? []), p]);
    for (const ps of by.values()) for (const p of ps) {
      const near = ps.length === 1 || ps.some(q => q !== p && p.poly.some(a => q.poly.some((b, k) => {
        const c = q.poly[(k + 1) % q.poly.length], vx = c[0] - b[0], vy = c[1] - b[1];
        const t = Math.max(0, Math.min(1, ((a[0] - b[0]) * vx + (a[1] - b[1]) * vy) / (vx * vx + vy * vy || 1)));
        return Math.hypot(a[0] - b[0] - t * vx, a[1] - b[1] - t * vy) <= 1;
      })));
      assert.ok(near, `${lay.id}: ${p.id} is far from the rest of its area`);
    }
  }
});

test('06.01 fully visible: a part of the target is seen when ANY part of the observer sees it - no cover for a target in the open', () => {
  const pieces = [{ id: 'A', cls: 'area', cat: 'dense', poly: rect(10, 20, 16, 30) }, { id: 'f', cls: 'feature', cat: 'dense', parent: 'A', poly: rect(12, 24, 13, 26) }];
  // a 60 mm attacker beside the area's corner: its lowest point looks into the area, its centre sees all of the target
  const a = models([[5, 30.2]], ['VEHICLE'], BIG60), t = models([[30, 31.5]], ['VEHICLE']);
  const g = S.areaGroups(pieces), none = new Set();
  const pa = S.sightPoints(5, 30.2, BIG60, 0), pb = S.sightPoints(30, 31.5, INF32, 0);
  const per = pa.map(p => pb.filter(q => !S.lineBlocked(p, q, pieces, g, none, none)).length);
  assert.equal(per[0], 5, 'the centre sees every part of the target');
  assert.ok(per.some(n => n === 0), `one of its points sees nothing: ${per}`);
  const v = S.unitSight(a, t, pieces);
  assert.deepEqual([v.targetSeen, v.cover, v.coverWhy], [1, false, '']);
  // a part of the target that NO part of the attacker sees: not fully visible (13.08)
  const part = S.unitSight(models([[5, 31]]), models([[22, 29.6]], ['VEHICLE']), pieces);
  assert.deepEqual([part.targetSeen, part.cover, part.coverWhy], [1, true, 'not fully visible']);
});

test('13.08: visibility does not depend on weapon range - target models beyond range still count as fully visible', () => {
  // 2 models in a crater, 3 of the same unit in the open further back, nothing between them and the attacker
  const crater = [{ id: 'crater', cls: 'area', cat: 'exposed', poly: rect(18, 8, 26, 14) }];
  const tgt = models([[20, 10], [22, 10], [20, 40], [22, 40], [24, 40]]), att = models([[21, 2]]);
  const all = S.unitSight(att, tgt, crater), r24 = S.unitSight(att, tgt, crater, { range: 24 });
  assert.deepEqual([all.cover, all.targetSeen], [false, 5]);
  assert.deepEqual([r24.cover, r24.targetSeen, r24.attackersSeeing], [false, 5, 1], 'not every model is in the area, and the three in the open are fully visible');
  // every model in the crater: cover, with or without a range
  assert.equal(S.unitSight(att, models([[20, 10], [22, 10]]), crater, { range: 24 }).cover, true);
  // the range still decides which attacker models count
  const two = S.unitSight(models([[21, 2], [21, -20]]), tgt, crater, { range: 24 });
  assert.deepEqual(two.seeingMask, [true, false]);
});

test('13.08 / 01.04.01: a model is within a terrain area if any part of its base is', () => {
  // woods x 20..26: a 32 mm base centred at x 26.4 reaches 0.23" into it
  // (the attacker stands east of it, in the open: nothing between them)
  const straddle = S.unitSight(unit(35, 43), unit(26.4, 43), PIECES);
  assert.deepEqual([straddle.targetSeen, straddle.cover, straddle.coverWhy], [1, true, 'in a terrain area']);
  assert.equal(S.unitSight(unit(35, 43), unit(26.7, 43), PIECES).cover, false, 'clear of the area: no cover');
  assert.equal(S.unitSight(unit(35, 43), unit(26.4, 43, 1, ['VEHICLE']), PIECES).cover, false, 'only INFANTRY / BEASTS / SWARM');
  // the same condition without an attacker (areaCover): every model, any part of its base
  assert.equal(S.areaCover(unit(26.4, 43), PIECES), true);
  assert.equal(S.areaCover(unit(26.7, 43), PIECES), false);
  assert.equal(S.areaCover(unit(26.4, 43, 1, ['VEHICLE']), PIECES), false);
  assert.equal(S.areaCover(models([[25, 43], [30, 43]]), PIECES), false, 'one model outside the area');
  assert.equal(S.areaCover(unit(26.4, 43), []), false, 'no terrain');
});

test('01.04.01: an oval base or a hull is within an area with its real outline, as it is turned', () => {
  const pieces = [{ id: 'a', cls: 'area', cat: 'light', poly: rect(20, 20, 30, 30) }, { id: 'f', cls: 'feature', cat: 'light', parent: 'a', poly: rect(24, 24, 25, 25) }];
  const oval = B.footprint({ shape: 'oval', width: 75, length: 42 });        // rx 1.48", ry 0.83"
  // centre 1.2" outside the area: the long axis reaches 0.28" into it, the short one does not
  const along = models([[31.2, 25]], ['INFANTRY'], oval, 0), across = models([[31.2, 25]], ['INFANTRY'], oval, 90);
  assert.equal(S.canHide(along, pieces), true, 'long axis towards the area: within it');
  assert.equal(S.canHide(across, pieces), false, 'turned a quarter: 0.37" clear of it');
  // 13.10: from the far side of the area the one within it is seen (the area is left out), the other is not
  assert.equal(S.unitSight(models([[10, 25]]), along, pieces).targetSeen, 1);
  assert.equal(S.unitSight(models([[10, 25]]), across, pieces).targetSeen, 0);
  // a hull (2.6" x 1.6" half sizes): its nose 0.4" inside the area
  const hull = B.footprint(null, ['VEHICLE']);
  assert.equal(S.unitSight(models([[10, 25]]), models([[32.2, 25]], ['VEHICLE'], hull, 0), pieces).targetSeen, 1, 'nose in the area');
  assert.equal(S.unitSight(models([[10, 25]]), models([[32.2, 25]], ['VEHICLE'], hull, 90), pieces).targetSeen, 0, 'side on: 0.6" clear');
  // a corner of a turned hull reaches in where neither axis does
  assert.equal(S.unitSight(models([[10, 25]]), models([[32.5, 25]], ['VEHICLE'], hull, 30), pieces).targetSeen, 1, 'its corner is in the area');
  // what a unit can see (visibleCells) uses the same test for the viewer
  const cellAt = (v, x, y) => v.cells[Math.floor(x / v.step) * v.rows + Math.floor(y / v.step)];
  assert.equal(cellAt(S.visibleCells(along, pieces), 10.5, 25.5), 1);
  assert.equal(cellAt(S.visibleCells(across, pieces), 10.5, 25.5), 0);
});

test('13.09: Hidden is worked out model by model, on both sides', () => {
  const wood = [{ id: 'wood', cls: 'area', cat: 'light', poly: rect(20, 20, 30, 30) }, { id: 'trees', cls: 'feature', cat: 'light', parent: 'wood', poly: rect(24, 24, 25, 26) }];
  // three attacker models 12.7", 15.7" and 18.7" from a model that can be Hidden
  const h = S.unitSight(models([[25, 8], [25, 5], [25, 2]]), models([[25, 22]]), wood);
  assert.deepEqual([h.attackersSeeing, h.hidden, h.hiddenCapable], [3, false, true], 'if it has shot, all three see it');
  assert.deepEqual([h.quiet.attackersSeeing, h.quiet.targetSeen], [1, 1], 'while it holds its fire only the model within 15" sees it');
  assert.deepEqual(h.quiet.seeingMask, [true, false, false]);
  assert.ok(Math.abs(h.quiet.seeGap[0] - h.seeGap[0]) < 1e-9 && h.quiet.seeGap[1] === Infinity);
  // three models in the wood 18.7"+ away and a fourth behind the wood (obscured): nothing is seen while it holds its fire
  const mixed = models([[25, 22], [25, 24], [25, 26], [25, 31.5]]);
  const m = S.unitSight(models([[25, 2]]), mixed, wood);
  assert.deepEqual([m.targetSeen, m.hiddenCapable, m.hiddenModels], [3, false, 3], 'if it has shot: the three in the wood are seen');
  assert.deepEqual([m.hidden, m.quiet.targetSeen, m.quiet.attackersSeeing], [true, 0, 0]);
  // a model of the unit in the open is not hidden: the unit stays visible
  const open = S.unitSight(models([[25, 2]]), models([[25, 22], [40, 22]]), wood);
  assert.deepEqual([open.hidden, open.quiet.targetSeen, open.quiet.attackersSeeing], [false, 1, 1]);
  // 13.11.01, model by model too: behind the ruin's wall (not fully visible) 3" less
  const far = S.unitSight(models([[-0.5, 25]]), unit(14.5, 25), PIECES);   // 13.7" away
  assert.deepEqual([far.goneToGround, far.detect, far.hidden], [true, 12, true]);
});

test('24.24: a Lone Operative is not visible to enemy models more than 12" from it', () => {
  const lone = (x, y, r = 12) => ({ ...models([[x, y]]), lone: r });
  const far = S.sightVerdict(models([[25, 10]]), lone(25, 40), []);
  assert.deepEqual([far.verdict, far.targetSeen, far.attackersSeeing, far.loneUnseen, far.lone], ['blocked', 0, 0, true, 12], '28.7" away in the open');
  assert.equal(S.unitSight(models([[25, 10]]), models([[25, 40]]), []).targetSeen, 1, 'the same unit without the ability is seen');
  const near = S.unitSight(models([[25, 30]]), lone(25, 40), []);
  assert.deepEqual([near.targetSeen, near.attackersSeeing, near.loneUnseen], [1, 1, false], '8.7" away');
  // model by model: only the attacker models within 12" of it see it
  const two = S.unitSight(models([[25, 30], [25, 20]]), lone(25, 40), []);
  assert.deepEqual([two.seeingMask, two.seeGap[1], two.loneUnseen], [[true, false], Infinity, false]);
  // Lone Operative X", and the range given as an option
  assert.equal(S.unitSight(models([[25, 20]]), lone(25, 40, 24), []).targetSeen, 1, 'Lone Operative 24": 18.7" away is seen');
  assert.equal(S.unitSight(models([[25, 20]]), models([[25, 40]]), [], { lone: 12 }).loneUnseen, true);
});

// ---- rules audit, second pass (terrain and visibility): cover per attacking model, the BEAST keyword, light
// features in the way, gone to ground because of an intervening dense feature

test('13.08 FAQ: the benefit of cover is worked out for each attacking model (coverMask); `cover` is all of them', () => {
  // "For each attacking model in your unit, determine whether the target unit has the benefit of cover ... the
  // target unit will likely have the benefit of cover against some of the attacking models, but not all."
  const pieces = [{ id: 'A', cls: 'area', cat: 'dense', poly: rect(10, 20, 16, 30) }, { id: 'f', cls: 'feature', cat: 'dense', parent: 'A', poly: rect(12, 24, 13, 26) }];
  const tank = models([[30, 31.5]], ['VEHICLE'], BIG60);
  // one model looks past the corner of the area (a part of the target is out of its sight), the other has a clear view
  const part = S.unitSight(models([[5, 29]]), tank, pieces), open = S.unitSight(models([[5, 40]]), tank, pieces);
  assert.deepEqual([part.cover, part.coverMask, part.coverSplit], [true, [true], false]);
  assert.deepEqual([open.cover, open.coverMask, open.coverSplit], [false, [false], false]);
  const both = S.unitSight(models([[5, 29], [5, 40]]), tank, pieces);
  assert.deepEqual(both.seeingMask, [true, true], 'both models can shoot');
  assert.deepEqual(both.coverMask, [true, false], 'cover against the first model\'s attacks only');
  assert.deepEqual([both.coverShooters, both.coverOf, both.coverSplit, both.cover], [1, 2, true, false], 'not against every model: the dice are split');
  // the area condition does not depend on the attacker: cover against every model
  const inArea = S.unitSight(models([[5, 29], [5, 40]]), models([[11.5, 25]]), pieces);
  assert.deepEqual([inArea.cover, inArea.coverMask, inArea.coverShooters, inArea.coverSplit], [true, [true, true], 2, false]);
  // only the models that can shoot are counted: the second one is out of range
  const ranged = S.unitSight(models([[5, 29], [-20, 40]]), tank, pieces, { range: 30 });
  assert.deepEqual([ranged.seeingMask, ranged.coverShooters, ranged.coverOf, ranged.coverSplit, ranged.cover], [[true, false], 1, 1, false, true]);
});

test('13.08 / 13.09: a datasheet that prints the keyword as BEAST is INFANTRY/BEASTS/SWARM too', () => {
  // GW prints "KEYWORDS: Beast, Chaos, Daemon, Khorne, Flesh Hounds" and "KEYWORDS: Beasts" for the same keyword
  for (const kw of ['BEASTS', 'BEAST', 'Beast']) {
    const u = unit(11.5, 25, 1, [kw]);
    assert.equal(S.canHide(u, PIECES), true, `${kw}: can be Hidden in the ruin`);
    assert.equal(S.areaCover(u, PIECES), true, `${kw}: cover within a terrain area`);
    const v = S.unitSight(unit(5, 25), u, PIECES);
    assert.deepEqual([v.cover, v.coverWhy, v.hiddenCapable], [true, 'in a terrain area', true], kw);
  }
  assert.equal(S.canHide(unit(11.5, 25, 1, ['BEASTMASTER']), PIECES), false, 'the whole keyword, not a part of another');
  assert.equal(S.areaCover(unit(11.5, 25, 1, ['MOUNTED']), PIECES), false);
});

test('13.08, not modelled: a light terrain feature in the way is seen through, and counted (lightBetween)', () => {
  // "That model is not fully visible to the attacking model due to one or more intervening terrain features": the
  // map cannot tell how much of a model a barricade or a low wall hides - the answer stays "fully visible", flagged
  const pieces = [{ id: 'area', cls: 'area', cat: 'light', poly: rect(10, 20, 20, 30) }, { id: 'lw', cls: 'feature', cat: 'light', parent: 'area', h: 5, poly: rect(14.8, 21, 15.2, 29) }];
  const tank = (x, y) => models([[x, y]], ['VEHICLE']);
  const across = S.unitSight(models([[12, 25]]), tank(18, 25), pieces);
  assert.deepEqual([across.targetSeen, across.cover, across.lightBetween], [1, false, 1], 'both in the area, its light wall between them');
  assert.equal(S.unitSight(models([[12, 22]]), tank(12, 27), pieces).lightBetween, 0, 'the same side of the wall');
  // past the end of the wall some part of the attacker sees every part of the target without crossing it
  assert.equal(S.unitSight(models([[12, 29.6]]), tank(18, 29.6), pieces).lightBetween, 0, 'round the end of the wall');
  // INFANTRY within the area have cover whatever is between: nothing to check
  const inf = S.unitSight(models([[12, 25]]), models([[18, 25]]), pieces);
  assert.deepEqual([inf.cover, inf.coverWhy, inf.lightBetween], [true, 'in a terrain area', 0]);
  // a model that is not fully visible already has cover: not counted either
  assert.equal(S.unitSight(unit(5, 31), unit(22, 29.6, 1, ['VEHICLE']), PIECES).lightBetween, 0);
  assert.equal(S.unitSight(unit(5, 5), unit(35, 5, 1, ['VEHICLE']), PIECES).lightBetween, 0, 'open ground');
});

test('13.11.01: gone to ground needs a dense feature BETWEEN the two models, wherever that feature stands', () => {
  // "That model is not fully visible to the attacking model due to one or more intervening dense terrain features."
  // (a) the target is in a ruin area whose dense wall is not in the way; the corner of a light wood hides a part
  // of it from the attacker, 13.2" away: no dense feature intervenes - its detection range stays 15"
  const a = [
    { id: 'ruin', cls: 'area', cat: 'dense', poly: rect(20, 30, 30, 40) }, { id: 'wall', cls: 'feature', cat: 'dense', parent: 'ruin', poly: rect(28, 38, 29.5, 39.5) },
    { id: 'wood', cls: 'area', cat: 'light', poly: rect(22, 19, 28, 23) }, { id: 'trees', cls: 'feature', cat: 'light', parent: 'wood', poly: rect(24, 20, 25, 21) },
  ];
  const tgt = [[27.5, 32]];
  assert.deepEqual([S.unitSight(models([[27.7, 17.5]]), models(tgt, []), a).coverWhy], ['not fully visible'], 'a part of it is out of sight');
  const va = S.unitSight(models([[27.7, 17.5]]), models(tgt), a);
  assert.ok(va.nearest > 12 && va.nearest < 15, `${va.nearest.toFixed(1)}" away`);
  assert.deepEqual([va.hiddenCapable, va.goneToGround, va.detect, va.hidden, va.quiet.targetSeen], [true, false, 15, false, 1]);
  // wholly behind the wood: still no dense feature between them
  const behindWood = S.unitSight(models([[25, 14]]), models([[25, 32]]), a);
  assert.deepEqual([behindWood.targetSeen, behindWood.goneToGround, behindWood.detect], [0, false, 15]);
  // (b) the target is in a light wood; a dense wall that stands in no area of its own hides a part of it from the
  // attacker, 13.3" away: gone to ground, 12" - it is not seen while it holds its fire
  const b = [
    { id: 'wood', cls: 'area', cat: 'light', poly: rect(20, 30, 30, 40) }, { id: 'trees', cls: 'feature', cat: 'light', parent: 'wood', poly: rect(28, 38, 29, 39) },
    { id: 'wall', cls: 'feature', cat: 'dense', parent: null, poly: rect(22, 24, 27.5, 24.4) },
  ];
  assert.deepEqual([S.unitSight(models([[26.8, 17.5]]), models(tgt, []), b).coverWhy], ['not fully visible']);
  const vb = S.unitSight(models([[26.8, 17.5]]), models(tgt), b);
  assert.ok(vb.nearest > 12 && vb.nearest < 15, `${vb.nearest.toFixed(1)}" away`);
  assert.deepEqual([vb.targetSeen, vb.goneToGround, vb.detect, vb.hidden, vb.quiet.targetSeen], [1, true, 12, true, 0]);
  // from where the wall is not in the way the same model is fully visible: 15"
  const clear = S.unitSight(models([[29.5, 17.5]]), models(tgt), b);
  assert.deepEqual([clear.goneToGround, clear.detect, clear.hidden, clear.quiet.targetSeen], [false, 15, false, 1]);
  // model by model on the attacker's side: one model has the wall in the way, the other does not - the unit is not
  // gone to ground as a whole, and only the second model sees it while it holds its fire
  const two = S.unitSight(models([[26.8, 17.5], [29.5, 17.5]]), models(tgt), b);
  assert.deepEqual([two.goneToGround, two.detect, two.hidden, two.quiet.seeingMask], [false, 15, false, [false, true]]);
  // a dense wall of another area between (that area obscures as well): gone to ground
  const c = [
    { id: 'wood', cls: 'area', cat: 'light', poly: rect(20, 30, 30, 40) }, { id: 'trees', cls: 'feature', cat: 'light', parent: 'wood', poly: rect(28, 38, 29, 39) },
    { id: 'ruin', cls: 'area', cat: 'dense', poly: rect(22, 18, 28, 22) }, { id: 'rw', cls: 'feature', cat: 'dense', parent: 'ruin', poly: rect(23, 19.8, 27, 20.2) },
  ];
  const vc = S.unitSight(models([[25, 14]]), models([[25, 32]]), c);
  assert.deepEqual([vc.targetSeen, vc.goneToGround, vc.detect], [0, true, 12]);
});
