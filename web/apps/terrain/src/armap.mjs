// Terrain Setup (/terrain/), live AR: the real table pinned from three tapped corners, and the layout card (layout.mjs:
// the Event Companion page, portrait, card inches, X to the right along the 44" edge, Y downwards along the 60" edge)
// mapped onto it. Pure maths (no DOM, no Three.js), unit-tested in tests/terrain-armap.test.mjs.
//
// THE TAPS. The person stands at ANY edge of the table and taps (1) the corner on their LEFT of the edge in front of
// them, (2) the corner on their RIGHT, (3) the FAR corner on their right: WebXR world points [x, y, z] in metres,
// y up (hit tests on the table top). Nothing assumes they got "left" and "right" the right way round, and the far
// corner on their left works as the third tap too (it is as far from the first edge).
//
// WHICH CARD CORNERS. The first edge's length says where they stand: longer than 51.4" (the geometric mean of 60"
// and 44", so a scale error of up to 14% either way cannot fool it) a long edge, else a short one. The card corners
// are then the run of three with an edge of that length first AND THE SAME TURN as the taps (clockwise or
// anticlockwise as seen from above). That makes the map a proper rotation, never a mirror image: looking straight
// down on the table (WebXR x to the right, z down the screen, like the card's X right, Y down), card and table differ
// by a rotation (and the fit's stretch) for every one of the 8 ways to tap 3 consecutive corners (4 start corners x 2
// directions); `matrix` has a positive determinant (tested).
//
// THE TWO PLACEMENTS. A table looks the same turned 180°, so two placements fit any three corners. Both are right
// for the terrain: every 11e layout is symmetric under that turn (layout.mjs, symmetric180; each footprint lands on
// its twin). The turn does swap the two deployment zones (and the home objectives), so the AR guide must not say
// whose zone is whose from the corners alone. The choice is fixed: the person's edge is the card's BOTTOM edge when it
// is a short (44") one - the way the 2D map and the printed sheet tell them to read it (app.mjs, How to measure: stand
// at either short edge and it is the bottom of the map, left and right as they see them) - and its LEFT edge when it
// is a long (60") one; opts.flip picks the other placement (their edge is the card's top / right edge). (For a
// landscape card, w > h, the same two placements on the table are its right / left and bottom / top edges: the
// portrait card is the landscape one turned 90° clockwise, which turns its right edge into the bottom one and its
// bottom edge into the left one. Tested.)
//
// FIT. Like armath.registerBoard (which this builds on): the card is stretched along both table axes onto the tapped
// corners (fit: true), which cancels most of ARCore's 1-4% scale error over the table; heights stay at true scale.

import { registerBoard, M_PER_IN } from '@w40k/geometry/armath';

/** The card (layout.mjs CARD): the Event Companion page, portrait, inches. */
const CARD = { w: 44, h: 60 };
/** The person's edge on the card, [the default placement, the other one (flip)], by the edge they stand at. */
const NEAR = (w, h) => (h >= w ? { long: ['left', 'right'], short: ['bottom', 'top'] } : { long: ['bottom', 'top'], short: ['right', 'left'] });
/** When tableFromTaps() warns: size off by more than offPct %, the second corner more than squareDeg off square, a
 *  first edge more than edgePct % from both 60" and 44", taps more than heightCm apart in height. */
export const AR_LIMITS = { offPct: 2, squareDeg: 3, edgePct: 8, heightCm: 3 };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const hyp2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const f1 = (v) => v.toFixed(1);

/** The card corners in a run of three consecutive ones: the 8 runs (4 starts x clockwise / anticlockwise on the card). */
function cornerRuns(w, h) {
  const K = [[0, 0], [w, 0], [w, h], [0, h]]; // clockwise on the card (y down)
  const edgeOf = (a, b) => (a[1] === 0 && b[1] === 0 ? 'top' : a[1] === h && b[1] === h ? 'bottom' : a[0] === 0 && b[0] === 0 ? 'left' : 'right');
  const runs = [];
  for (let i = 0; i < 4; i++) for (const dir of [1, -1]) {
    const C = [K[i], K[(i + dir + 4) % 4], K[(i + 2 * dir + 4) % 4]];
    runs.push({ C, clockwise: dir === 1, edge: hyp2(C[0], C[1]) === Math.max(w, h) ? 'long' : 'short', near: edgeOf(C[0], C[1]) });
  }
  return runs;
}

/**
 * The table from three tapped corners (see the header). p1, p2, p3: world points [x, y, z], metres.
 * opts: { flip = false (the other of the two placements), fit = true (stretch onto the corners), lift = 0.002 (metres:
 * `matrix` draws the card this far above the table top), w = 44, h = 60 (the card, inches) }.
 * -> null when the taps do not make a table (two within 2" of each other, or all three in a line), else
 * { edge: 'long'|'short' (the edge they stand at), near: 'left'|'right'|'top'|'bottom' (that edge on the card: left
 *   or right at a long edge, top or bottom at a short one),
 *   turn: 'clockwise'|'anticlockwise' (the taps, seen from above), flipped,
 *   far: 'right'|'left' (which far corner the third tap was: the one asked for, or the one across from p1, which works
 *     the same),
 *   corners: [[X, Y] x 3] (the card corners matched to p1, p2, p3),
 *   toWorld(X, Y, h = 0) -> [x, y, z] (card inches, h inches above the table top -> world metres; no lift),
 *   toCard(p) -> [X, Y] (a world point, dropped onto the table top -> card inches),
 *   matrix: Float32Array(16), column-major: card (X, heightInches, Y) -> world metres, for a Three.js Group with
 *     matrixAutoUpdate = false (heights at true scale, the card `lift` metres above the table top),
 *   edgeIn, sideIn (the first edge and the far corner's distance from it, as AR measured them, inches),
 *   stretch: [along the first edge, across] (measured / true; 1 when fit is off), offPct (the worse of the two, % off),
 *   squareDeg (the corner at p2 - at p1 when the third tap was the far corner on the left - off square), heightCm
 *   (spread of the taps' heights), tableY (the table top, world y),
 *   warnings: [plain-English strings] }
 */
export function tableFromTaps(p1, p2, p3, { flip = false, fit = true, lift = 0.002, w = CARD.w, h = CARD.h } = {}) {
  const first = Math.hypot(p2[0] - p1[0], p2[2] - p1[2]) / M_PER_IN;
  // turn of the taps seen from above: (x, z) is a y-down screen like the card, so a positive cross is clockwise
  const turnZ = (p2[0] - p1[0]) * (p3[2] - p2[2]) - (p2[2] - p1[2]) * (p3[0] - p2[0]);
  const across = first ? Math.abs(turnZ) / (first * M_PER_IN) / M_PER_IN : 0; // p3's distance from the first edge
  if (first < 2 || across < 2) return null;
  const edge = first >= Math.sqrt(w * h) ? 'long' : 'short';
  const clockwise = turnZ > 0;
  const near = NEAR(w, h)[edge][flip ? 1 : 0];
  const run = cornerRuns(w, h).find(r => r.edge === edge && r.clockwise === clockwise && r.near === near);
  const [C1, C2, C3] = run.C;
  const E1 = hyp2(C1, C2), E2 = hyp2(C2, C3);
  const c1 = [(C2[0] - C1[0]) / E1, (C2[1] - C1[1]) / E1], c2 = [(C3[0] - C2[0]) / E2, (C3[1] - C2[1]) / E2];
  // the board of armath: x along p1 -> p2 (E1 inches), y toward p3 (E2 inches), fitted to the corners
  const reg = registerBoard(p1, p2, p3, { w: E1, h: E2, fit, lift });
  const toWorld = (X, Y, hIn = 0) => {
    const d = [X - C1[0], Y - C1[1]];
    const q = reg.toWorld(d[0] * c1[0] + d[1] * c1[1], d[0] * c2[0] + d[1] * c2[1]);
    return [q[0], q[1] + hIn * M_PER_IN, q[2]];
  };
  const toCard = (p) => {
    const [s, t] = reg.toBoard(p);
    return [C1[0] + c1[0] * s + c2[0] * t, C1[1] + c1[1] * s + c2[1] * t];
  };
  const o = toWorld(0, 0), colX = sub(toWorld(1, 0), o), colY = sub(toWorld(0, 1), o);
  const matrix = new Float32Array([colX[0], colX[1], colX[2], 0, 0, M_PER_IN, 0, 0, colY[0], colY[1], colY[2], 0, o[0], o[1] + lift, o[2], 1]);

  // the third tap: asked for the far corner on the person's right (across from p2). The far corner on their left (across
  // from p1) gives the same table - only its distance from the first edge and its side are used - so it is taken too:
  // its corner (and the squareness check) is then the one at p1
  const e1 = [p2[0] - p1[0], p2[2] - p1[2]], e3 = [p3[0] - p1[0], p3[2] - p1[2]];
  const along = (e1[0] * e3[0] + e1[1] * e3[1]) / (first * M_PER_IN) / M_PER_IN; // p3 along the first edge from p1, inches
  const far = along < first / 2 ? 'left' : 'right';
  const atP1 = Math.acos(Math.max(-1, Math.min(1, (e1[0] * e3[0] + e1[1] * e3[1]) / ((Math.hypot(...e1) * Math.hypot(...e3)) || 1)))) * 180 / Math.PI;
  const squareDeg = far === 'right' ? reg.squareDeg : Math.abs(90 - atP1);
  const C3t = far === 'right' ? C3 : [C1[0] + C3[0] - C2[0], C1[1] + C3[1] - C2[1]];

  const edgeIn = reg.edgeIn, sideIn = reg.sideIn;
  const offPct = Math.max(Math.abs(edgeIn / E1 - 1), Math.abs(sideIn / E2 - 1)) * 100;
  const heightCm = (Math.max(p1[1], p2[1], p3[1]) - Math.min(p1[1], p2[1], p3[1])) * 100;
  const warnings = [];
  const fits = (len, want) => Math.abs(len / want - 1) * 100 <= AR_LIMITS.edgePct;
  if (!fits(first, Math.max(w, h)) && !fits(first, Math.min(w, h))) {
    warnings.push(`The first edge measured ${f1(first)}": neither the ${Math.max(w, h)}" long edge nor the ${Math.min(w, h)}" short edge. Tap the corner on your left of the edge in front of you, then the one on your right, then the far corner on your right.`);
  } else if (offPct > AR_LIMITS.offPct) {
    warnings.push(`Your corners measure ${f1(edgeIn)}" × ${f1(sideIn)}" but the table is ${E1}" × ${E2}" (${offPct.toFixed(0)}% out): tap the three corners again, right on their tips.`);
  }
  if (squareDeg > AR_LIMITS.squareDeg) warnings.push(`The corner of your ${far === 'right' ? 'second' : 'first'} tap is ${squareDeg.toFixed(0)}° off square: tap the three corners again, right on their tips.`);
  if (heightCm > AR_LIMITS.heightCm) warnings.push(`Your taps are ${heightCm.toFixed(0)} cm apart in height: tap the table top itself at each corner.`);
  return {
    edge, near, turn: clockwise ? 'clockwise' : 'anticlockwise', flipped: !!flip, far,
    corners: [C1, C2, C3t].map(c => [...c]),
    toWorld, toCard, matrix,
    edgeIn, sideIn, stretch: [reg.sx, reg.sy], offPct, squareDeg, heightCm, tableY: reg.origin[1],
    warnings,
  };
}
