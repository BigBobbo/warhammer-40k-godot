// Terrain Setup, live AR (public/terrain/armap.mjs): the card (portrait, 44" x 60") pinned to a real table from three
// tapped corners — every way of tapping, never mirrored, fitted through ARCore's scale error, the same placements on
// the table as a landscape card, and the warnings for bad taps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const A = await import(new URL('../public/terrain/armap.mjs', import.meta.url).href);
const T = await import(new URL('../public/terrain/layout.mjs', import.meta.url).href);
const M = 0.0254;

// A seeded random source, so a failure can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * A real table in the AR world: the card laid on it by a PROPER placement (turned phi, moved to o, AR reading every
 * distance `scale` times too long; sx / sy for a scale error that differs along the card's X and Y). Looking down
 * (x right, z down the screen), card X right / Y down is turned, never mirrored. -> (X, Y, h) -> world [x, y, z]
 */
const table = ({ phi = 0, o = [0, 0, 0], scale = 1, sx = scale, sy = scale }) => (X, Y, h = 0) => {
  const c = Math.cos(phi), s = Math.sin(phi);
  return [o[0] + (c * X * sx - s * Y * sy) * M, o[1] + h * M, o[2] + (s * X * sx + c * Y * sy) * M];
};
const K = [[0, 0], [44, 0], [44, 60], [0, 60]]; // the card's corners, clockwise
const rot180 = ([X, Y]) => [44 - X, 60 - Y];
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
/** The 8 ways to tap three consecutive corners: 4 start corners x either way round. */
const SEQUENCES = [0, 1, 2, 3].flatMap(i => [1, -1].map(dir => [K[i], K[(i + dir + 4) % 4], K[(i + 2 * dir + 4) % 4]]));
/** Top view (x, z) and full 3x3 determinants of the card -> world matrix. */
const det2 = (m) => m[0] * m[10] - m[8] * m[2];
const det3 = (m) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
const apply = (m, [x, y, z]) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
/** Which proper placement a result chose: 'A' (the true one), 'B' (turned 180°), with the worst corner error (m). */
function placement(r, W) {
  const eA = Math.max(...K.map(P => flat(r.toWorld(...P), W(...P))));
  const eB = Math.max(...K.map(P => flat(r.toWorld(...P), W(...rot180(P)))));
  return eA <= eB ? { which: 'A', err: eA, other: eB } : { which: 'B', err: eB, other: eA };
}

const LAYOUT = T.cardLayout('take_and_hold_vs_purge_the_foe_2');
const WORLDS = [
  { phi: 0.3, o: [0.4, -0.78, -1.3] },
  { phi: 2.2, o: [-1.1, -0.74, 0.2] },
  { phi: -1.4, o: [0.05, -0.8, 0.9] },
  { phi: Math.PI, o: [0, -0.7, 0] },
];

test('all 8 tap sequences, long and short edges, any world turn: every card corner on a real corner, never mirrored', () => {
  const rnd = rng(42);
  const noise = (p) => { const a = rnd() * 2 * Math.PI, r = rnd() * 0.005; return [p[0] + r * Math.cos(a), p[1] + (rnd() - 0.5) * 0.004, p[2] + r * Math.sin(a)]; };
  let worst = 0, seen = { long: 0, short: 0 };
  for (const world of WORLDS) for (const seq of SEQUENCES) {
    const W = table({ ...world, scale: 1.03 }); // ARCore reading the table 3% long
    const taps = seq.map(P => noise(W(...P)));
    const r = A.tableFromTaps(...taps);
    const where = `phi ${world.phi}, taps ${JSON.stringify(seq)}`;
    // the edge they stand at, from the first edge's length
    const firstLen = Math.hypot(seq[1][0] - seq[0][0], seq[1][1] - seq[0][1]);
    assert.equal(r.edge, firstLen === 60 ? 'long' : 'short', where);
    seen[r.edge]++;
    // the person's edge on the card: a long edge is its left edge, a short one its bottom edge, as the 2D map is read
    // from a short edge (flip: right / top)
    assert.equal(r.near, r.edge === 'long' ? 'left' : 'bottom', where);
    // the matched card corners: the person's edge first, same turn as the taps
    assert.ok(r.corners.every(c => K.some(k => k[0] === c[0] && k[1] === c[1])), where);
    // one of the two proper placements, the same for all four corners (the other is a whole table away)
    const p = placement(r, W);
    worst = Math.max(worst, p.err);
    assert.ok(p.err < 0.025, `${where}: corners ${p.err.toFixed(4)} m off`);
    assert.ok(p.other > 0.5, where);
    // never mirrored: positive determinants, top view and 3D
    assert.ok(det2(r.matrix) > 0 && det3(r.matrix) > 0, `${where}: det ${det2(r.matrix)}`);
    // the first tap is the first matched corner
    const c0 = r.toCard(taps[0]);
    assert.ok(Math.hypot(c0[0] - r.corners[0][0], c0[1] - r.corners[0][1]) < 0.5, `${where}: ${c0}`);
    // a footprint lands on itself (placement A) or on its 180° twin (B) — the same kind of piece in the same place
    for (const f of LAYOUT.footprints) {
      const g = p.which === 'A' ? f : LAYOUT.footprints[f.twin - 1];
      const got = f.poly.map(P => r.toWorld(...P)), want = g.poly.map(P => W(...P));
      const gap = Math.max(...got.map(q => Math.min(...want.map(w => flat(q, w)))));
      assert.ok(gap < 0.025 && g.kind === f.kind, `${where}: footprint ${f.no} lands ${gap.toFixed(4)} m off`);
    }
    // back and forth
    for (const P of [[12, 7], [41.5, 50.25], [22, 30]]) {
      const q = r.toCard(r.toWorld(...P));
      assert.ok(Math.hypot(q[0] - P[0], q[1] - P[1]) < 1e-9, where);
    }
  }
  assert.deepEqual(seen, { long: 16, short: 16 });
  assert.ok(worst > 0 && worst < 0.025, `worst corner ${worst}`);
});

test('exact taps: the mapping is exact, both placements are reachable with flip, the turn is reported', () => {
  const W = table({ phi: 0.9, o: [0.2, -0.75, -1.1], scale: 1.03 });
  for (const seq of SEQUENCES) {
    const taps = seq.map(P => W(...P));
    const r = A.tableFromTaps(...taps), f = A.tableFromTaps(...taps, { flip: true });
    const p = placement(r, W), q = placement(f, W);
    assert.ok(p.err < 1e-9 && q.err < 1e-9, `${JSON.stringify(seq)}: ${p.err} ${q.err}`);
    assert.notEqual(p.which, q.which, 'flip gives the other placement');
    assert.equal(f.near, r.edge === 'long' ? 'right' : 'top');
    assert.equal(f.flipped, true);
    // the corners of the person's edge are on that card edge
    const onEdge = { bottom: c => c[1] === 60, top: c => c[1] === 0, left: c => c[0] === 0, right: c => c[0] === 44 };
    for (const res of [r, f]) assert.ok(onEdge[res.near](res.corners[0]) && onEdge[res.near](res.corners[1]), res.near);
    // seen from above, the taps and the matched card corners turn the same way
    const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const tapTurn = (taps[1][0] - taps[0][0]) * (taps[2][2] - taps[1][2]) - (taps[1][2] - taps[0][2]) * (taps[2][0] - taps[1][0]);
    assert.equal(Math.sign(turn(...r.corners)), Math.sign(tapTurn));
    assert.equal(r.turn, tapTurn > 0 ? 'clockwise' : 'anticlockwise');
    // perfect taps on a table read 3% long: fitted, so measured lengths 3% long and a warning about it
    assert.ok(Math.abs(r.stretch[0] - 1.03) < 1e-9 && Math.abs(r.stretch[1] - 1.03) < 1e-9 && Math.abs(r.offPct - 3) < 1e-6);
    assert.ok(r.squareDeg < 1e-6);
  }
  // as instructed (left, right, far right) from a long edge: the person at the card's left edge, facing right
  const r = A.tableFromTaps(W(0, 0), W(0, 60), W(44, 60));
  assert.deepEqual(r.corners, [[0, 0], [0, 60], [44, 60]]);
  assert.deepEqual([r.edge, r.near, r.turn], ['long', 'left', 'anticlockwise']);
  // ...and from a short edge: the person at the card's bottom edge, facing up the map - the map's left on their left,
  // as the 2D map and the printed sheet say to read it
  const s = A.tableFromTaps(W(0, 60), W(44, 60), W(44, 0));
  assert.deepEqual(s.corners, [[0, 60], [44, 60], [44, 0]]);
  assert.deepEqual([s.edge, s.near, s.turn], ['short', 'bottom', 'anticlockwise']);
  // (tapped from the other short edge the same way, the layout is laid the other way round: their edge is again the
  // card's bottom)
  const s2 = A.tableFromTaps(W(44, 0), W(0, 0), W(0, 60));
  assert.deepEqual(s2.corners, [[0, 60], [44, 60], [44, 0]]);
  assert.equal(s2.near, 'bottom');
});

test('a scale error different along the two table axes is fitted out; true size when fit is off', () => {
  // AR reads the long (60") edges 3.5% long and the short ones 1.5% short
  const W = table({ phi: -0.6, o: [0.3, -0.8, 0.4], sx: 0.985, sy: 1.035 });
  const r = A.tableFromTaps(W(0, 0), W(0, 60), W(44, 60));
  assert.ok(placement(r, W).err < 1e-9);
  assert.ok(Math.abs(r.stretch[0] - 1.035) < 1e-9 && Math.abs(r.stretch[1] - 0.985) < 1e-9, String(r.stretch));
  const P = [17.25, 9.5];
  assert.ok(flat(r.toWorld(...P), W(...P)) < 1e-9);
  const t = A.tableFromTaps(W(0, 0), W(0, 60), W(44, 60), { fit: false });
  assert.deepEqual(t.stretch, [1, 1]);
  // at true size from the first corner: the far corners fall short of the long-reading table
  assert.ok(flat(t.toWorld(0, 0), W(0, 0)) < 1e-9);
  assert.ok(flat(t.toWorld(0, 60), W(0, 60)) > 0.04);
});

test('edge detection holds through a 10% scale error either way', () => {
  for (const scale of [0.9, 1.1]) for (const seq of SEQUENCES) {
    const W = table({ phi: 1.3, o: [0, -0.8, 0], scale });
    const r = A.tableFromTaps(...seq.map(P => W(...P)));
    const firstLen = Math.hypot(seq[1][0] - seq[0][0], seq[1][1] - seq[0][1]);
    assert.equal(r.edge, firstLen === 60 ? 'long' : 'short', `${scale} ${JSON.stringify(seq)}`);
    assert.ok(placement(r, W).err < 1e-9);
  }
});

test('heights at true scale; the matrix draws (X, height, Y) where toWorld puts them, lifted 2 mm', () => {
  const W = table({ phi: 2.5, o: [1, -0.72, 0.3], scale: 1.04 });
  const r = A.tableFromTaps(W(44, 60), W(0, 60), W(0, 0));
  for (const [X, Y, h] of [[0, 0, 0], [44, 60, 0], [12.5, 30, 5], [37, 44, 3]]) {
    const w = r.toWorld(X, Y, h), m = apply(r.matrix, [X, h, Y]);
    assert.ok(Math.abs(w[1] - r.toWorld(X, Y)[1] - h * M) < 1e-12, 'true-scale height');
    assert.ok(Math.hypot(m[0] - w[0], m[1] - (w[1] + 0.002), m[2] - w[2]) < 1e-6, `${X},${Y},${h}`);
  }
  assert.ok(Math.abs(r.tableY - -0.72) < 1e-12);
  const flatLift = A.tableFromTaps(W(44, 60), W(0, 60), W(0, 0), { lift: 0 });
  const m = apply(flatLift.matrix, [22, 0, 30]), w = flatLift.toWorld(22, 30);
  assert.ok(Math.hypot(m[0] - w[0], m[1] - w[1], m[2] - w[2]) < 1e-6);
  // a point above the table reads where it is over the table
  const above = r.toWorld(20, 10, 8);
  const back = r.toCard(above);
  assert.ok(Math.hypot(back[0] - 20, back[1] - 10) < 1e-9);
  // the AR readout: a hit on the table -> where it is from the edges
  const at = T.whereOnTable(r.toCard(W(8, 56)));
  assert.ok(at.inside && ['left', 'right'].includes(at.x.edge) && Math.abs(at.x.d - 8) < 1e-6 && Math.abs(at.y.d - 4) < 1e-6);
});

test('warnings: none for good taps; size off 5%, a corner 6° off square, a first edge of neither length, a tap off the table top', () => {
  const W = table({ phi: 0.4, o: [0.1, -0.8, -0.9] });
  const good = A.tableFromTaps(W(0, 0), W(0, 60), W(44, 60));
  assert.deepEqual(good.warnings, []);
  assert.ok(good.offPct < 1e-9 && good.squareDeg < 1e-9 && good.heightCm < 1e-9);
  // 2% is the limit, as in the Combat Calc's AR
  assert.deepEqual(A.tableFromTaps(...[[0, 0], [0, 60], [44, 60]].map(P => table({ phi: 0.4, scale: 1.019 })(...P))).warnings, []);
  // AR reads the table 5% long
  const W5 = table({ phi: 0.4, o: [0.1, -0.8, -0.9], scale: 1.05 });
  const big = A.tableFromTaps(W5(0, 0), W5(0, 60), W5(44, 60));
  assert.equal(big.warnings.length, 1);
  assert.match(big.warnings[0], /^Your corners measure 63\.0" × 46\.2" but the table is 60" × 44" \(5% out\)/);
  // the far corner tapped 6° round from square
  const p1 = W(0, 0), p2 = W(0, 60), far = W(44, 60), a = (6 * Math.PI) / 180;
  const d = [far[0] - p2[0], far[2] - p2[2]];
  const p3 = [p2[0] + d[0] * Math.cos(a) - d[1] * Math.sin(a), far[1], p2[2] + d[0] * Math.sin(a) + d[1] * Math.cos(a)];
  const skew = A.tableFromTaps(p1, p2, p3);
  assert.ok(Math.abs(skew.squareDeg - 6) < 1e-6, String(skew.squareDeg));
  assert.ok(skew.warnings.some(w => /^The corner of your second tap is 6° off square/.test(w)), skew.warnings.join(' | '));
  // the first edge 52": neither 60" nor 44"
  const odd = A.tableFromTaps(W(0, 0), W(0, 52), W(44, 52));
  assert.ok(odd.warnings.some(w => /^The first edge measured 52\.0": neither the 60" long edge nor the 44" short edge/.test(w)), odd.warnings.join(' | '));
  // one tap on the floor, 10 cm under the table top
  const low = W(44, 60);
  low[1] -= 0.1;
  const floor = A.tableFromTaps(W(0, 0), W(0, 60), low);
  assert.ok(floor.warnings.some(w => /10 cm apart in height/.test(w)), floor.warnings.join(' | '));
  assert.deepEqual(A.AR_LIMITS, { offPct: 2, squareDeg: 3, edgePct: 8, heightCm: 3 });
});

test('taps that do not make a table: null', () => {
  const W = table({});
  assert.equal(A.tableFromTaps(W(0, 0), W(1, 0), W(44, 60)), null, 'two taps 1" apart');
  assert.equal(A.tableFromTaps(W(0, 0), W(0, 30), W(0, 60)), null, 'three taps in a line');
});

test('the far corner on the LEFT as the third tap works too: the same table, no warning, its corner reported (review G7)', () => {
  for (const world of WORLDS) {
    const W = table(world);
    for (const [P1, P2, P3] of SEQUENCES) {
      // the asked-for third tap is across from P2; the other far corner is across from P1
      const P3left = [P1[0] + P3[0] - P2[0], P1[1] + P3[1] - P2[1]];
      const right = A.tableFromTaps(W(...P1), W(...P2), W(...P3));
      const left = A.tableFromTaps(W(...P1), W(...P2), W(...P3left));
      assert.equal(right.far, 'right');
      assert.equal(left.far, 'left');
      assert.deepEqual(left.warnings, [], `${P1}->${P2}->${P3left}: ${left.warnings.join(' | ')}`);
      assert.ok(left.squareDeg < 1e-6, String(left.squareDeg));
      assert.ok(det2(left.matrix) > 0 && det3(left.matrix) > 0, 'never mirrored');
      // the same placement: every card corner (and so every piece) where the asked-for taps put it
      for (const P of K) assert.ok(flat(left.toWorld(...P), right.toWorld(...P)) < 1e-9);
      assert.deepEqual([left.edge, left.near, left.turn], [right.edge, right.near, right.turn]);
      // the card corner matched to the third tap: the one across from the first
      assert.deepEqual(left.corners[0], right.corners[0]);
      assert.deepEqual(left.corners[1], right.corners[1]);
      const c = left.corners[2];
      assert.ok(flat(left.toWorld(...c), W(...P3left)) < 1e-9 || flat(left.toWorld(...c), W(...rot180(P3left))) < 1e-9, `${c} on the third tap`);
    }
  }
  // the reviewer's case: long edge, third tap on the far left; and a far-left tap 6 degrees off square still warns,
  // naming the corner it was measured at (the first tap's)
  const W = table({});
  const r = A.tableFromTaps([0, 0, 44 * M], [60 * M, 0, 44 * M], [0, 0, 0]);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.far, 'left');
  // (from the card's left edge: taps top-left, bottom-left, then the far corner on the left, the top-right one)
  const a = (6 * Math.PI) / 180, p1 = W(0, 0), d = [44 * M, 0];
  const p3 = [p1[0] + d[0] * Math.cos(a) - d[1] * Math.sin(a), 0, p1[2] + d[0] * Math.sin(a) + d[1] * Math.cos(a)];
  const skew = A.tableFromTaps(p1, W(0, 60), p3);
  assert.equal(skew.far, 'left');
  assert.ok(Math.abs(skew.squareDeg - 6) < 1e-6, String(skew.squareDeg));
  assert.ok(skew.warnings.some(w => /^The corner of your first tap is 6° off square/.test(w)), skew.warnings.join(' | '));
});

test('the same placements on the table as the landscape card (60" x 44", the portrait one turned back 90°): only the card frame changed', () => {
  // a landscape card point -> the same point of the portrait card: the portrait card is the landscape one turned 90°
  // clockwise (its bottom edge becomes the left one, its left edge the top one)
  const toPortrait = ([X, Y]) => [44 - Y, X];
  const KL = [[0, 0], [60, 0], [60, 44], [0, 44]];
  const SEQ_L = [0, 1, 2, 3].flatMap(i => [1, -1].map(dir => [KL[i], KL[(i + dir + 4) % 4], KL[(i + 2 * dir + 4) % 4]]));
  const words = { bottom: 'left', top: 'right', left: 'top', right: 'bottom' };
  for (const world of WORLDS) {
    const W = table({ ...world, scale: 1.02 });
    // the 8 runs as asked (left, right, far right) and with the far corner on the LEFT as the third tap
    const runs = SEQ_L.flatMap(([P1, P2, P3]) => [[P1, P2, P3], [P1, P2, [P1[0] + P3[0] - P2[0], P1[1] + P3[1] - P2[1]]]]);
    for (const seq of runs) for (const flip of [false, true]) {
      const taps = seq.map(P => W(...P));
      const land = A.tableFromTaps(...taps, { flip, w: 60, h: 44 }), port = A.tableFromTaps(...taps, { flip });
      const where = `phi ${world.phi}, taps ${JSON.stringify(seq)}, flip ${flip}`;
      assert.deepEqual([land.edge, land.turn, land.far], [port.edge, port.turn, port.far], where);
      assert.equal(port.near, words[land.near], `${where}: ${land.near} -> ${port.near}`);
      assert.deepEqual(port.corners, land.corners.map(toPortrait), where);
      for (const P of [...KL, [12, 7], [41.5, 30.25], [30, 22]]) {
        assert.ok(flat(port.toWorld(...toPortrait(P), 2), land.toWorld(...P, 2)) < 1e-9, `${where}: ${P}`);
      }
      assert.ok(det2(port.matrix) > 0 && det3(port.matrix) > 0 && det2(land.matrix) > 0, where);
    }
  }
});
