// Line of sight, benefit of cover and next-turn threat on the board planner,
// following the game's 11e terrain model (40k/autoloads/EnhancedLineOfSight.gd
// _check_single_line_of_sight_11e and TerrainManager.gd), in 2D:
//   13.10 Obscuring: a sight line crossing a LIGHT or DENSE terrain AREA is
//         blocked, unless one of the two models is within that area (any part
//         of its base as it lies, 01.04.01; an area = the boundary piece, its
//         features and the pieces linked to it that adjoin it - the mirror
//         image of an area across the board is another area).
//   13.11 Solid: a DENSE terrain FEATURE blocks ground-level sight lines
//         through it, unless one of the two models stands in it (base centre).
//   06.01 Fully visible: every part of the model can be seen from some part
//         of the observing model.
//   13.08 Benefit of cover vs a ranged attack: every target model is
//         INFANTRY / BEASTS / SWARM within a terrain area (any part of its
//         base), or not fully visible to the attacking MODEL (the FAQ: "For
//         each attacking model in your unit, determine whether the target
//         unit has the benefit of cover" - coverMask; `cover` is the answer
//         for all the shooting models together). Visibility does not depend
//         on the weapon's range. Datasheets print the keyword as BEASTS or
//         as BEAST: one keyword.
//   13.09 Hidden, model by model: INFANTRY / BEASTS / SWARM within an area
//         holding a LIGHT or DENSE feature (errata) is only visible to enemy
//         models within its detection range, 15", while its unit has not shot
//         this turn or the turn before.
//   13.11.01 Gone to Ground: 3" less while it is also "not fully visible to
//         the attacking model due to one or more intervening dense terrain
//         features" - a dense feature between the two models, whichever area
//         it stands in (not: a dense feature somewhere in the model's area).
//   24.24 Lone Operative (a target with `lone`: its range in inches): not
//         visible to enemy models more than 12" from the unit (not in an
//         attached unit).
// Model heights, windows and floors are not modelled: answers close to the
// line are flagged "check on the table" (see sightVerdict).
// Not modelled either, and to be said wherever the answer is shown:
//   - LIGHT terrain FEATURES (13.04: barricades, low walls) are seen through.
//     On the table one can leave a model "not fully visible ... due to one or
//     more intervening terrain features" (13.08): unitSight counts the target
//     models seen across one (lightBetween) so that it can be flagged.
//   - Models of other units never block a line (06.01 ignores only "other
//     models in the observing model's unit and in the observed model's unit").
//
// Units: { x, y, models: [{ dx, dy, fp, rot }], keywords: [...] } in inches.
// Pieces: terrain-11e.mjs layout pieces ({ id, cls, cat, parent, link, poly }).
// Pure module, unit-tested (tests/calc-sight.test.mjs).

import { edgeRadius } from '@w40k/geometry/board';
import { goesRound, walls, route } from './paths.mjs';

export const HIDDEN_RANGE = 15;       // 13.09: detection range
export const GONE_TO_GROUND = 3;      // 13.11.01
export const LONE_OPERATIVE = 12;     // 24.24
// 13.08 / 13.09: "INFANTRY/BEASTS/SWARM". GW's datasheets print the keyword both ways ("KEYWORDS: Beasts" on the
// Chaos Space Marines and Necrons sheets, "KEYWORDS: Beast" on the Chaos Daemons ones): one keyword, as in paths.mjs.
const COVER_KW = /^(INFANTRY|BEASTS?|SWARM)$/i;

// ---------------------------------------------------------------------------
// geometry

function inPoly(px, py, poly) {
  const bb = bbox(poly);
  if (px < bb[0] || px > bb[2] || py < bb[1] || py > bb[3]) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/** Segment touches the polygon: crosses an edge or starts / ends inside. */
export function segHitsPoly(a, b, poly) {
  if (inPoly(a[0], a[1], poly) || inPoly(b[0], b[1], poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (segsCross(a[0], a[1], b[0], b[1], poly[j][0], poly[j][1], poly[i][0], poly[i][1])) return true;
  }
  return false;
}

function distToSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)));
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
}

const baseR = (fp) => fp.r ?? Math.min(fp.rx ?? fp.hw ?? 0.6, fp.ry ?? fp.hh ?? 0.6);
const isOval = (fp) => fp.shape === 'oval' && fp.rx > 0 && fp.ry > 0;
const isRect = (fp) => fp.shape !== 'round' && fp.shape !== 'oval' && fp.hw > 0 && fp.hh > 0;
/** The furthest a base reaches from its centre (the long radius of an oval, the corner of a hull). */
const baseReach = (fp) => (isOval(fp) ? Math.max(fp.rx, fp.ry) : isRect(fp) ? Math.hypot(fp.hw, fp.hh) : baseR(fp));

/** Does the segment p-q touch the box [-hw, hw] x [-hh, hh]? */
function segHitsBox(p, q, hw, hh) {
  let t0 = 0, t1 = 1;
  const d = [q[0] - p[0], q[1] - p[1]], h = [hw, hh];
  for (let k = 0; k < 2; k++) {
    if (Math.abs(d[k]) < 1e-12) { if (Math.abs(p[k]) > h[k]) return false; continue; }
    const a = (-h[k] - p[k]) / d[k], b = (h[k] - p[k]) / d[k];
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * A model's base overlaps the polygon. 01.04.01: "A model is within a specified distance if any part of its base
 * is within that distance" - the base as it lies: an oval or a hull with its real outline, turned by `rot`.
 * m: { x, y, fp, rot }.
 */
function baseInPoly(m, poly) {
  if (inPoly(m.x, m.y, poly)) return true;
  const fp = m.fp, oval = isOval(fp), box = isRect(fp), r = baseR(fp);
  const a = (-(m.rot ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  // a corner of the polygon as the base sees it (the base at the origin, not turned)
  const loc = (q) => { const dx = q[0] - m.x, dy = q[1] - m.y; return oval || box ? [dx * c - dy * s, dx * s + dy * c] : [dx, dy]; };
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p = loc(poly[j]), q = loc(poly[i]);
    if (oval ? distToSeg(0, 0, p[0] / fp.rx, p[1] / fp.ry, q[0] / fp.rx, q[1] / fp.ry) <= 1
      : box ? segHitsBox(p, q, fp.hw, fp.hh)
        : distToSeg(0, 0, p[0], p[1], q[0], q[1]) <= r) return true;
  }
  return false;
}

/**
 * Points a sight line may be drawn from / to on one base: centre + 4 near the rim (85% out). `rim` > 4 (the Plan's
 * 👁 Sight tool, 1.204.0): that many points 95% out, evenly round the base, for a finer "any part of it".
 */
export function sightPoints(x, y, fp, rot = 0, rim = 4) {
  const pts = [[x, y]], k = rim > 4 ? 0.95 : 0.85;
  for (let n = 0; n < rim; n++) {
    const deg = (360 * n) / rim, a = ((deg + rot) * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
    const r = edgeRadius(fp, ux, uy, rot) * k;
    pts.push([x + ux * r, y + uy * r]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// terrain areas

// A polygon's bounding box [x0, y0, x1, y1], worked out once per polygon (the layouts' polygons never change).
const BBOX = new WeakMap();
function bbox(poly) {
  let b = BBOX.get(poly);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of poly) { if (q[0] < b[0]) b[0] = q[0]; if (q[1] < b[1]) b[1] = q[1]; if (q[0] > b[2]) b[2] = q[0]; if (q[1] > b[3]) b[3] = q[1]; }
    BBOX.set(poly, b);
  }
  return b;
}

/**
 * Area group key per piece (13.01): a piece, the features placed in it (parent) and the pieces that share its link
 * name AND adjoin it (the two halves of one area). The layouts give both mirror images of a linked area the same
 * link name: those are two areas, a board apart, and only the one a model is within is left out of 13.10
 * ("excluding obscuring terrain areas that one or both of those models are within").
 * Kept per layout (the same pieces array gives the same map).
 */
const GROUPS = new WeakMap();
export function areaGroups(pieces) {
  let g = GROUPS.get(pieces);
  if (!g) { g = areaGroupsOf(pieces); GROUPS.set(pieces, g); }
  return g;
}
const LINK_GAP = 0.5;   // linked pieces at most this far apart are parts of one area (the layouts: 0.1" at most, or 6.5" and more)
function areaGroupsOf(pieces) {
  const up = new Map();
  const find = (id) => { while (up.has(id) && up.get(id) !== id) id = up.get(id); return id; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) up.set(b, a); };
  for (const p of pieces) up.set(p.id, p.id);
  for (const p of pieces) if (p.parent) { if (!up.has(p.parent)) up.set(p.parent, p.parent); join(p.parent, p.id); }
  const linked = pieces.filter(p => p.link && p.poly?.length >= 3);
  for (let i = 0; i < linked.length; i++) for (let j = i + 1; j < linked.length; j++) {
    if (linked[i].link === linked[j].link && polyGap(linked[i].poly, linked[j].poly) <= LINK_GAP) join(linked[i].id, linked[j].id);
  }
  return new Map(pieces.map(p => [p.id, `id:${find(p.id)}`]));
}

/** The gap between two polygons (0 when they touch or overlap). */
function polyGap(a, b) {
  if (a.some(q => inPoly(q[0], q[1], b)) || b.some(q => inPoly(q[0], q[1], a))) return 0;
  let d = Infinity;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) for (let k = 0, l = b.length - 1; k < b.length; l = k++) {
    if (segsCross(a[j][0], a[j][1], a[i][0], a[i][1], b[l][0], b[l][1], b[k][0], b[k][1])) return 0;
    d = Math.min(d, distToSeg(a[i][0], a[i][1], b[l][0], b[l][1], b[k][0], b[k][1]), distToSeg(b[k][0], b[k][1], a[j][0], a[j][1], a[i][0], a[i][1]));
  }
  return d;
}

const obscures = (p) => p.cls !== 'feature' && (p.cat === 'light' || p.cat === 'dense');
const solid = (p) => p.cls !== 'area' && p.cat === 'dense';

function modelAbs(u, m) {
  return { x: u.x + m.dx, y: u.y + m.dy, fp: m.fp, rot: m.rot ?? 0, r: baseR(m.fp), reach: baseReach(m.fp) };
}

/** Which areas / features a model is in: groups (any part of base) and features it stands in (centre). */
function modelTerrain(m, pieces, groups) {
  const g = new Set(), f = new Set(), rr = m.reach ?? baseReach(m.fp);
  for (const p of pieces) {
    if (p.poly.length < 3) continue;
    // (a base that does not reach the piece's bounding box is not in it: the same answer, far fewer edge tests)
    const bb = bbox(p.poly);
    if (m.x + rr < bb[0] || m.x - rr > bb[2] || m.y + rr < bb[1] || m.y - rr > bb[3]) continue;
    const centre = inPoly(m.x, m.y, p.poly);
    if (centre || baseInPoly(m, p.poly)) {
      g.add(groups.get(p.id));
      if (centre) f.add(p.id);
    }
  }
  return { g, f };
}

/** Is one sight line blocked, given the pair's exclusions? */
export function lineBlocked(a, b, pieces, groups, exGroups, exFeats) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  for (const p of pieces) {
    // (a line whose bounding box misses the piece's cannot touch it)
    const bb = bbox(p.poly);
    if (x1 < bb[0] || x0 > bb[2] || y1 < bb[1] || y0 > bb[3]) continue;
    const ob = obscures(p) && !exGroups.has(groups.get(p.id));
    const so = solid(p) && !exFeats.has(p.id);
    if ((ob || so) && segHitsPoly(a, b, p.poly)) return true;
  }
  return false;
}

/**
 * Can model a see model b: { any: some part of b is seen, full: every part of b is seen }. 06.01: a line of sight
 * runs "from any part of that model to any part of the model being observed", and b is fully visible "if every
 * part of another model that is facing the observing model is visible to the observing model" - so a part of b
 * counts as seen when ANY part of a has a clear line to it (not when every part of a has).
 * why.dense: also { dense: b is not fully visible to a, and a dense terrain feature lies across a line to a part
 *   of it that a does not see } (13.11.01 - the feature may stand in any area, or in none).
 * why.light: also { light: a part of b is only seen across a light terrain feature } (not modelled: on the table
 *   that feature can leave b not fully visible, 13.08).
 */
export function modelSight(ma, mb, pieces, groups, ta, tb, why = {}) {
  const exG = new Set([...ta.g, ...tb.g]), exF = new Set([...ta.f, ...tb.f]);
  const rim = why.rim ?? 4, pa = sightPoints(ma.x, ma.y, ma.fp, ma.rot, rim), pb = sightPoints(mb.x, mb.y, mb.fp, mb.rot, rim);
  const feats = why.dense || why.light ? featuresOf(pieces) : null;
  let seen = 0, dense = false, light = false, line = null;
  for (const b of pb) {
    // why.light: a part of b counts as seen clear of light features when one of the clear lines to it crosses none
    let clear = false, clean = false;
    for (const a of pa) {
      if (lineBlocked(a, b, pieces, groups, exG, exF)) continue;
      clear = true;
      if (!line) line = [a, b];
      if (!why.light || !feats.light.length || !crossesAny(a, b, feats.light, exF)) { clean = true; break; }
    }
    if (clear) { seen++; if (!clean) light = true; }
    // why.dense (13.11.01): a part of b that no part of a sees, with a dense feature across a line to it
    else if (why.dense && !dense) dense = pa.some(a => crossesAny(a, b, feats.dense, exF));
  }
  return { any: seen > 0, full: seen === pb.length, dense, light, line };
}

/**
 * The terrain FEATURES of a layout by category (kept per layout): dense ones (13.11.01 gone to ground: "not fully
 * visible to the attacking model due to one or more intervening dense terrain features") and light ones (13.04,
 * which the sight lines pass through: see the head of this file).
 */
const FEATS = new WeakMap();
function featuresOf(pieces) {
  let f = FEATS.get(pieces);
  if (!f) {
    const of = (cat) => pieces.filter(p => p.cls === 'feature' && p.cat === cat && p.poly?.length >= 3);
    f = { dense: pieces.filter(p => solid(p) && p.poly?.length >= 3), light: of('light') };
    FEATS.set(pieces, f);
  }
  return f;
}

/** Does the line a-b touch one of these pieces (but for the features a model of the pair stands in)? */
function crossesAny(a, b, list, exFeats) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  for (const p of list) {
    if (exFeats.has(p.id)) continue;
    const bb = bbox(p.poly);
    if (x1 < bb[0] || x0 > bb[2] || y1 < bb[1] || y0 > bb[3]) continue;
    if (segHitsPoly(a, b, p.poly)) return true;
  }
  return false;
}

const gapBetween = (ma, mb) => {
  const d = Math.hypot(mb.x - ma.x, mb.y - ma.y);
  if (d === 0) return 0;
  const ux = (mb.x - ma.x) / d, uy = (mb.y - ma.y) / d;
  return Math.max(0, d - edgeRadius(ma.fp, ux, uy, ma.rot) - edgeRadius(mb.fp, -ux, -uy, mb.rot));
};

/**
 * Sight from one unit to another.
 * opts.range: attacker models only count as seeing (attackersSeeing, seeingMask, seeGap) when within this many
 *   inches (base to base) of a target model they see. Visibility itself does not depend on the range: targetSeen
 *   and the benefit of cover are worked out on every target model, however far away it is.
 * opts.lone (default: tgt.lone): the target's Lone Operative range in inches, 0 = none (24.24: "this unit is not
 *   visible to enemy models unless they are within 12" of this unit").
 * -> { targetSeen, targetTotal, attackersSeeing, attackerTotal, seeingMask, seeGap,
 *      cover (13.08: the target has the benefit of cover against EVERY shooting model), coverWhy,
 *      coverMask (13.08 FAQ, per attacker model: the target has the benefit of cover against that model's attacks),
 *      coverShooters of coverOf (the shooting models whose attacks are into cover), coverSplit (some, not all: the
 *        dice of those models are rolled apart, with the BS worsened by 1),
 *      lightBetween (not modelled: the target models seen in full across a light terrain feature - check on the table),
 *      hiddenCapable (every model can be Hidden), hiddenModels (how many can),
 *      goneToGround (13.11.01: a dense feature is between every model that can be Hidden and every attacker model,
 *        and leaves it not fully visible), detect, nearest,
 *      hidden (no model is visible to any attacker model while the unit holds its fire, because of 13.09),
 *      quiet: { targetSeen, attackersSeeing, seeingMask, seeGap } (the same counts while the target has not shot
 *        this turn or the turn before: its hidden models are seen from within their detection range only),
 *      lone, loneUnseen (a Lone Operative with no attacker model within its range) }
 */
export function unitSight(att, tgt, pieces, { range = Infinity, groups = areaGroups(pieces), lone = tgt.lone || 0 } = {}) {
  const A = att.models.map(m => modelAbs(att, m)), T = tgt.models.map(m => modelAbs(tgt, m));
  const tA = A.map(m => modelTerrain(m, pieces, groups)), tT = T.map(m => modelTerrain(m, pieces, groups));
  const kwCover = (tgt.keywords ?? []).some(k => COVER_KW.test(k));
  // 13.09, model by model: "That model has the INFANTRY/BEASTS/SWARM keyword and is within a terrain area that
  // contains one or more light/dense terrain features"
  const hideG = hideGroups(pieces, groups);
  const hides = T.map((m, j) => kwCover && [...tT[j].g].some(g => hideG.has(g)));
  const inArea = T.map((m, j) => tT[j].g.size > 0);
  const G = A.map(ma => T.map(mb => gapBetween(ma, mb)));
  // 24.24: an attacker model further than `lone` from the unit (its closest model) sees none of it
  const loneOut = A.map((ma, i) => lone > 0 && Math.min(...G[i]) > lone + 1e-9);
  const NONE = { any: false, full: false, dense: false, light: false };
  // per pair, also: dense (13.11.01, for a model that can be Hidden: "not fully visible to the attacking model due
  // to one or more intervening dense terrain features") and light (for a model that has no cover from its area: it
  // is seen across a light feature) - a model too far from a Lone Operative sees nothing, whatever stands between
  const S = A.map((ma, i) => T.map((mb, j) => {
    if (loneOut[i] && !hides[j]) return NONE;
    const s = modelSight(ma, mb, pieces, groups, tA[i], tT[j], { dense: hides[j], light: !(kwCover && inArea[j]) });
    return loneOut[i] ? { ...NONE, dense: s.dense } : s;
  }));
  // seeing[i]: attacker model i sees a target model within `range`; seeGap: each attacker model's gap to the
  // closest target model it can see (Infinity: none) - for the weapons of shorter range than `range` (a 12"
  // plasma gun among 24" bolt guns); seen[j]: target model j is visible to some attacker model (at any distance)
  const tally = (sees) => {
    const seeing = A.map(() => false), seeGap = A.map(() => Infinity), seen = T.map(() => false);
    for (let i = 0; i < A.length; i++) for (let j = 0; j < T.length; j++) {
      if (!sees(i, j)) continue;
      seen[j] = true;
      if (G[i][j] > range) continue;
      seeing[i] = true;
      if (G[i][j] < seeGap[i]) seeGap[i] = G[i][j];
    }
    return { targetSeen: seen.filter(Boolean).length, attackersSeeing: seeing.filter(Boolean).length, seeingMask: seeing, seeGap };
  };
  const now = tally((i, j) => S[i][j].any);
  // 13.09: "While a model is hidden, it can only be visible to enemy models that are within its detection range";
  // 13.11.01: 3" less against an attacker model it is "not fully visible to ... due to one or more intervening
  // dense terrain features" (S[i][j].dense, model by model on both sides)
  const det = (i, j) => HIDDEN_RANGE - (hides[j] && S[i][j].dense ? GONE_TO_GROUND : 0);
  const quiet = tally((i, j) => S[i][j].any && (!hides[j] || G[i][j] <= det(i, j)));
  // 13.08: every target model in a terrain area (if it has the keyword; any part of its base, 01.04.01) or not
  // fully visible - to the attacker models that can shoot (those that see the unit within range; all of them
  // when none does), whatever the distance to that one target model
  const shooters = now.seeingMask.some(Boolean) ? now.seeingMask : A.map(() => true);
  const full = T.map((m, j) => A.some((ma, i) => shooters[i] && S[i][j].full));
  const coverEach = T.map((m, j) => (kwCover && inArea[j]) || !full[j]);
  const cover = T.length > 0 && coverEach.every(Boolean);
  const coverWhy = !cover ? '' : T.every((m, j) => kwCover && inArea[j]) ? 'in a terrain area' : T.every((m, j) => !full[j]) ? 'not fully visible' : 'in a terrain area / not fully visible';
  // 13.08 FAQ: "For each attacking model in your unit, determine whether the target unit has the benefit of cover
  // ... the target unit will likely have the benefit of cover against some of the attacking models, but not all."
  // coverMask[i]: against attacker model i every target model is in a terrain area (with the keyword) or not fully
  // visible to THAT model. `cover` above is true when this holds for every shooting model; when it holds for some
  // of them only (coverSplit), their dice are rolled apart from the others' ("you will collect dice for attacks made
  // by models against which the target unit has the benefit of cover separately").
  const coverMask = A.map((ma, i) => T.length > 0 && T.every((m, j) => (kwCover && inArea[j]) || !S[i][j].full));
  const coverOf = shooters.filter(Boolean).length;
  const coverShooters = shooters.filter((on, i) => on && coverMask[i]).length;
  const coverSplit = coverShooters > 0 && coverShooters < coverOf;
  // not modelled (see the head of this file): the target models without cover from their area that a shooting model
  // sees in full, but only across a light terrain feature - on the table that can be "not fully visible" (13.08)
  const lightBetween = T.filter((m, j) => A.some((ma, i) => shooters[i] && S[i][j].full && S[i][j].light)).length;
  const hiddenModels = hides.filter(Boolean).length;
  const hiddenCapable = T.length > 0 && hiddenModels === T.length;
  // 13.11.01: gone to ground, for the unit as a whole - every model that can be Hidden has a dense feature between
  // it and every attacker model that leaves it not fully visible (model by model: det above)
  const goneToGround = hiddenModels > 0 && A.length > 0 && T.every((m, j) => !hides[j] || A.every((ma, i) => S[i][j].dense));
  const detect = HIDDEN_RANGE - (goneToGround ? GONE_TO_GROUND : 0);
  const nearest = Math.min(...G.flat());
  // hidden: while it holds its fire no attacker model sees any of its models - each model that can be Hidden is
  // beyond its detection range from every attacker model, and the others are out of sight
  const hidden = hiddenModels > 0 && A.every((ma, i) => T.every((mb, j) => (hides[j] ? G[i][j] > det(i, j) : !S[i][j].any)));
  return {
    ...now, targetTotal: T.length, attackerTotal: A.length,
    cover, coverWhy, coverMask, coverShooters, coverOf, coverSplit, lightBetween,
    hiddenCapable, hiddenModels, goneToGround, detect, nearest, hidden, quiet,
    lone, loneUnseen: lone > 0 && A.length > 0 && loneOut.every(Boolean),
  };
}

/**
 * What a unit can see: for each square of a grid over the battlefield, could any of its models see a model on a
 * 32 mm base standing in the middle of it (the same sight lines as unitSight, so the same answer, ~7x faster: a
 * bounding-box test first, and it stops at the first clear line). Geometric only: no rule that changes visibility.
 * -> { cols, rows, step, cells: Uint8Array (col-major: cells[i * rows + j] = 1 if seen) }
 */
export function visibleCells(u, pieces, { step = 1, w = 44, h = 60, r = 32 / 25.4 / 2, groups = areaGroups(pieces), rim = 4 } = {}) {
  const g = sightGrid(pieces, { step, w, h, r, groups, rim });
  const cells = new Uint8Array(g.cols * g.rows);
  const obs = u.models.map(m => g.observer(modelAbs(u, m)));
  for (let k = 0; k < cells.length; k++) if (obs.some(o => g.sees(o, k))) cells[k] = 1;
  return { cols: g.cols, rows: g.rows, step, cells };
}

/**
 * visibleCells, fine (1.204.0, the Plan's 👁 Sight tool): the same squares at `step`, then each square on the edge of
 * what is seen (a neighbour differs) split in four, `levels` times over, so
 * the edge is drawn to step / 2^levels (1/8" by default) without working out every small square. `rim` sight points
 * round each base (see sightPoints). A shadow thinner than `step` that falls between the middles of two squares that
 * are both seen is not found.
 * -> { cols, rows, step (the fine step), cells (col-major, as visibleCells), evals (squares worked out) }
 */
export function visibleCellsFine(u, pieces, { step = 1, levels = 3, rim = 8, w = 44, h = 60, r = 32 / 25.4 / 2, groups = areaGroups(pieces) } = {}) {
  const N = 1 << levels, C0 = Math.round(w / step), R0 = Math.round(h / step), FC = C0 * N, FR = R0 * N;
  const F = new Uint8Array(FC * FR);
  let evals = 0, cand = null;
  for (let L = 0; L <= levels; L++) {
    const s = step / (1 << L), cols = C0 << L, rows = R0 << L, B = N >> L;   // B: fine squares per side of one at L
    const g = sightGrid(pieces, { step: s, w, h, r, groups, rim });
    const obs = u.models.map(m => g.observer(modelAbs(u, m)));
    const todo = L === 0 ? null : cand;
    const one = (ci, cj) => {
      evals++;
      const v = obs.some(o => g.sees(o, ci * rows + cj)) ? 1 : 0;
      for (let a = 0; a < B; a++) F.fill(v, (ci * B + a) * FR + cj * B, (ci * B + a) * FR + cj * B + B);
    };
    if (!todo) { for (let ci = 0; ci < cols; ci++) for (let cj = 0; cj < rows; cj++) one(ci, cj); }
    else for (const k of todo) { const pi = Math.floor(k / (rows >> 1)), pj = k % (rows >> 1); for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) one(pi * 2 + di, pj * 2 + dj); }
    if (L === levels) break;
    // the squares at L to split: on an edge of what is seen (a neighbour, side or corner, differs). Splitting the
    // squares crossed by terrain edges as well found next to nothing more (<0.02% of the fine squares) at ten times the cost.
    const at = (ci, cj) => F[(ci * B) * FR + cj * B];
    const mark = new Uint8Array(cols * rows);
    for (let ci = 0; ci < cols; ci++) for (let cj = 0; cj < rows; cj++) {
      const v = at(ci, cj);
      for (let di = -1; di <= 1 && !mark[ci * rows + cj]; di++) for (let dj = -1; dj <= 1; dj++) {
        const ni = ci + di, nj = cj + dj;
        if (ni >= 0 && nj >= 0 && ni < cols && nj < rows && at(ni, nj) !== v) { mark[ci * rows + cj] = 1; break; }
      }
    }
    cand = [];
    for (let k = 0; k < mark.length; k++) if (mark[k]) cand.push(k);
  }
  return { cols: FC, rows: FR, step: step / N, cells: F, evals };
}

/** The shared sight-line machinery of visibleCells / shotReachCells: terrain by bounding box, one 32 mm target per square. */
function sightGrid(pieces, { step, w, h, r, groups, rim = 4 }) {
  const P = pieces.filter(p => p.poly.length >= 3).map(p => {
    const xs = p.poly.map(q => q[0]), ys = p.poly.map(q => q[1]);
    return { p, g: groups.get(p.id), x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), ob: obscures(p), so: solid(p) };
  });
  // m: { x, y, fp, rot } - the base as it lies (an oval or a hull with its real outline)
  const terr = (m) => {
    const g = new Set(), f = new Set(), { x, y } = m, rr = baseReach(m.fp);
    for (const q of P) {
      if (x < q.x0 - rr || x > q.x1 + rr || y < q.y0 - rr || y > q.y1 + rr) continue;
      const c = inPoly(x, y, q.p.poly);
      if (c || baseInPoly(m, q.p.poly)) { g.add(q.g); if (c) f.add(q.p.id); }
    }
    return { g, f };
  };
  const blocking = P.filter(q => q.ob || q.so);
  const blocked = (a, b, exG, exF) => {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    for (const q of blocking) {
      if (q.x1 < x0 || q.x0 > x1 || q.y1 < y0 || q.y0 > y1) continue;
      if (((q.ob && !exG.has(q.g)) || (q.so && !exF.has(q.p.id))) && segHitsPoly(a, b, q.p.poly)) return true;
    }
    return false;
  };
  const fp = { shape: 'round', r };
  const cols = Math.round(w / step), rows = Math.round(h / step);
  // each square's target (sight points + the terrain it is in), worked out once and only when asked for
  const tgt = new Array(cols * rows);
  const target = (k) => {
    if (tgt[k]) return tgt[k];
    const x = (Math.floor(k / rows) + 0.5) * step, y = (k % rows + 0.5) * step;
    return (tgt[k] = { t: terr({ x, y, fp, rot: 0 }), pts: sightPoints(x, y, fp, 0, rim) });
  };
  return {
    cols, rows, step,
    /** A model as a viewer: { x, y, fp, rot } (absolute). */
    observer: (a, centreOnly = false) => ({ x: a.x, y: a.y, pts: centreOnly ? [[a.x, a.y]] : sightPoints(a.x, a.y, a.fp, a.rot ?? 0, rim), t: terr({ x: a.x, y: a.y, fp: a.fp, rot: a.rot ?? 0 }) }),
    /** Can this viewer see the model on square k (any clear line)? */
    sees(o, k) {
      const tt = target(k);
      const exG = new Set([...o.t.g, ...tt.t.g]), exF = new Set([...o.t.f, ...tt.t.f]);
      for (const a of o.pts) for (const b of tt.pts) if (!blocked(a, b, exG, exF)) return true;
      return false;
    },
  };
}

/**
 * Where a unit can shoot next turn: the squares (a 32 mm model in the middle) that one of its models could SEE and
 * have within `range` (base edge to the middle of the square) from somewhere it can stand after a normal move of
 * `move` inches - where it stands now, and the points of a `moveStep` grid and a ring at full move that a model can
 * reach. A unit that has to go round dense walls (paths.goesRound) is measured along its way round them
 * (paths.route) and cannot end inside one. Other units, and engagement range, are not taken into account.
 * -> { cols, rows, step, cells, spots (the number of places it was looked from) }
 */
export function shotReachCells(u, pieces, { move = 0, range = 0, step = 1, w = 44, h = 60, r = 32 / 25.4 / 2, moveStep = 2, groups = areaGroups(pieces) } = {}) {
  const g = sightGrid(pieces, { step, w, h, r, groups });
  const cells = new Uint8Array(g.cols * g.rows);
  const abs = u.models.map(m => ({ ...modelAbs(u, m), ext: Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0) }));
  if (!abs.length || !(range > 0)) return { cols: g.cols, rows: g.rows, step, cells, spots: 0 };
  // the places it can shoot from: where its outermost models stand (every sight point of the base), then where a
  // model can move to (sight from the middle of the base: the grid is coarse, a model can shuffle along it anyway)
  const spots = outermost(abs).map(a => ({ ...a }));
  if (move > 0) {
    const round = goesRound(u), wl = round ? walls(pieces) : [];
    const inWall = (x, y) => wl.some(p => inPoly(x, y, p.poly));
    // for a unit that goes round walls the way is measured from its outermost models (paths are slow)
    const from = round ? outermost(abs) : abs;
    const reach = (x, y, rr) => {
      if (x < rr || y < rr || x > w - rr || y > h - rr || inWall(x, y)) return null;
      for (const a of from) {
        const d = Math.hypot(x - a.x, y - a.y);
        if (d > move + 1e-9) continue;
        if (round && d > 1e-9 && route({ x: a.x, y: a.y, keywords: u.keywords, models: [{ fp: a.fp }] }, x, y, pieces, { w, h }).len > move + 1e-9) continue;
        return a;
      }
      return null;
    };
    const seen = new Set();
    const add = (x, y) => {
      const key = `${x.toFixed(2)},${y.toFixed(2)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const a = reach(x, y, 0);
      if (a && x >= a.ext && y >= a.ext && x <= w - a.ext && y <= h - a.ext) spots.push({ ...a, x, y, moved: true });
    };
    // a ring at full move round the outermost models: the furthest it can get
    for (const a of outermost(abs)) for (let k = 0; k < 16; k++) {
      const ang = (k * Math.PI) / 8;
      add(a.x + Math.cos(ang) * move, a.y + Math.sin(ang) * move);
    }
    const xs = abs.map(a => a.x), ys = abs.map(a => a.y);
    for (let x = Math.floor((Math.min(...xs) - move) / moveStep) * moveStep; x <= Math.max(...xs) + move; x += moveStep) {
      for (let y = Math.floor((Math.min(...ys) - move) / moveStep) * moveStep; y <= Math.max(...ys) + move; y += moveStep) add(x, y);
    }
  }
  for (const s of spots) {
    const o = g.observer(s, !!s.moved), lim = range + s.ext;
    const i0 = Math.max(0, Math.floor((s.x - lim) / step)), i1 = Math.min(g.cols - 1, Math.floor((s.x + lim) / step));
    const j0 = Math.max(0, Math.floor((s.y - lim) / step)), j1 = Math.min(g.rows - 1, Math.floor((s.y + lim) / step));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = i * g.rows + j;
      if (cells[k] || Math.hypot((i + 0.5) * step - s.x, (j + 0.5) * step - s.y) > lim) continue;
      if (g.sees(o, k)) cells[k] = 1;
    }
  }
  return { cols: g.cols, rows: g.rows, step, cells, spots: spots.length };
}

/** Up to 6 models that mark a unit's outline: its left-, right-, top- and bottom-most, its first and its middle one. */
function outermost(ms) {
  if (ms.length <= 6) return ms;
  const by = (f) => ms.reduce((a, m) => (f(m) < f(a) ? m : a));
  return [...new Set([by(m => m.x), by(m => -m.x), by(m => m.y), by(m => -m.y), ms[0], ms[Math.floor(ms.length / 2)]])];
}

/** The area groups that hold a light or dense terrain FEATURE (13.09 with its errata); denseOnly: a dense one. */
function hideGroups(pieces, groups, denseOnly = false) {
  return new Set(pieces.filter(p => p.cls === 'feature' && (p.cat === 'dense' || (!denseOnly && p.cat === 'light'))).map(p => groups.get(p.id)));
}

/**
 * Can this unit be Hidden where it stands (13.09)? Every model is INFANTRY / BEASTS / SWARM and within
 * a terrain area that holds a light or dense feature. (It is then hidden while it has not shot this
 * turn or the turn before.)
 */
export function canHide(unit, pieces, groups = areaGroups(pieces)) {
  if (!(unit.keywords ?? []).some(k => COVER_KW.test(k)) || !unit.models?.length) return false;
  const hideG = hideGroups(pieces, groups);
  return unit.models.every(m => [...modelTerrain(modelAbs(unit, m), pieces, groups).g].some(g => hideG.has(g)));
}

/**
 * 13.08, the condition that does not depend on the attacker: every model "has the INFANTRY/BEASTS/SWARM keyword
 * and is within a terrain area" - within: any part of its base (01.04.01), as for Obscuring and Hidden.
 */
export function areaCover(unit, pieces, groups = areaGroups(pieces ?? [])) {
  if (!pieces?.length || !unit.models?.length || !(unit.keywords ?? []).some(k => COVER_KW.test(k))) return false;
  return unit.models.every(m => modelTerrain(modelAbs(unit, m), pieces, groups).g.size > 0);
}

/** Clear / partial / blocked from a unitSight result. */
export function sightClass(s) {
  if (s.targetSeen === 0 || s.attackersSeeing === 0) return 'blocked';
  return s.targetSeen === s.targetTotal ? 'clear' : 'partial';
}

/**
 * Sight with a robustness check: the answer is "borderline" when moving
 * either unit 0.5" any way changes it (model heights, windows and a
 * finger-placed token are all less precise than that).
 * -> { ...unitSight, verdict: 'clear' | 'partial' | 'blocked', borderline }
 */
export function sightVerdict(att, tgt, pieces, opts = {}) {
  const groups = areaGroups(pieces);
  const base = unitSight(att, tgt, pieces, { ...opts, groups });
  const v = sightClass(base);
  let borderline = false;
  const J = 0.5;
  for (const [dx, dy] of [[J, 0], [-J, 0], [0, J], [0, -J]]) {
    for (const which of ['att', 'tgt']) {
      const a2 = which === 'att' ? { ...att, x: att.x + dx, y: att.y + dy } : att;
      const t2 = which === 'tgt' ? { ...tgt, x: tgt.x + dx, y: tgt.y + dy } : tgt;
      const s = unitSight(a2, t2, pieces, { ...opts, groups });
      if (sightClass(s) !== v || s.cover !== base.cover) { borderline = true; break; }
    }
    if (borderline) break;
  }
  return { ...base, verdict: v, borderline };
}

// ---------------------------------------------------------------------------
// next-turn threat (ignores terrain and moving around it: a planning envelope)

/** P(2D6 >= n). */
export function p2d6(n) {
  let c = 0;
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b >= n) c++;
  return c / 36;
}

/**
 * How unit `enemy` threatens unit `me` next turn.
 * shoot: enemy's longest range reaches me after a normal move (gap <= M + range);
 * charge: P(the charge roll after a normal move is enough). 11.04: the charge
 *   target must be within the charge roll (and within 12") before the charge
 *   move, so the roll must be at least the gap that is left after the normal
 *   move — not that gap minus the 2" engagement range. A normal move cannot
 *   end engaged, so more than 2" are always left: at least a 3 is needed.
 *   Units that are already engaged (gap <= engagement) fight without a charge.
 * detect: `me` can only be seen from this many inches (Hidden 15" / gone to ground 12" / Lone
 *   Operative 12"): the enemy must get that close to shoot, whatever its range.
 * -> { gap, shoot: { range, margin } | null, unseen: in range but not close enough to see,
 *      charge: number | null, engaged: boolean }
 */
export function threatTo(enemy, me, { move, ranges = [], melee = false, engagement = 2, detect = Infinity }) {
  let gap = Infinity;
  for (const ma of enemy.models) for (const mb of me.models) gap = Math.min(gap, gapBetween(modelAbs(enemy, ma), modelAbs(me, mb)));
  const maxR = ranges.length ? Math.max(...ranges) : 0;
  const reach = Math.min(maxR, detect);
  const shoot = maxR > 0 && gap <= move + reach ? { range: maxR, margin: move + reach - gap } : null;
  const unseen = maxR > 0 && !shoot && gap <= move + maxR;
  const engaged = gap <= engagement + 1e-9;
  const need = Math.max(3, Math.ceil(gap - move - 1e-9));
  const charge = !melee ? null : engaged ? 1 : need <= 12 ? p2d6(need) : null;
  return { gap, shoot, unseen, charge, engaged };
}

/**
 * Charge reach (inches from the enemy's bases) achieved with at least probability p:
 * a normal move, then a charge roll of at least what is left (11.04).
 */
/**
 * The chance an Advance (09.06: "Advance roll + your unit's M characteristic", the roll one D6) gets at least `need` inches further than the unit's Move, with its rules
 * (adapter.advanceRules): +bonus to the roll, a roll it can change to a 6, a re-roll of a roll that falls short.
 */
export function advanceOdds(need, { bonus = 0, six = false, reroll = false } = {}) {
  if (need <= 0) return 1;
  if (six) return 6 + bonus >= need ? 1 : 0;
  const p = Math.max(0, Math.min(6, 7 - Math.ceil(need - bonus - 1e-9))) / 6;
  return reroll ? 1 - (1 - p) ** 2 : p;
}
/** The furthest an Advance can add: 6 on the dice plus its bonuses. */
export const advanceMax = (adv = {}) => 6 + (adv.bonus ?? 0);

export function chargeReach(move, p) {
  let best = null;
  for (let n = 2; n <= 12; n++) if (p2d6(n) >= p) best = n;
  return best == null ? null : move + best;
}

/**
 * Sight from ONE model (u.models[i]) to every model of the units in `targets` (1.199.0, the Plan's 👁 Sight tool):
 * the same lines as modelSight (any part to any part, through the areas and features either model stands in).
 * Geometric only: no rule that changes visibility (Hidden, Lone Operative, Stealth).
 * `rim`: sight points round each base (sightPoints; the tool uses 8). line: the first clear line found, [a, b] (null if none).
 * -> [ [ { any, full, line }, ... per model ], ... per target unit ]
 */
export function modelSees(u, i, targets, pieces, groups = areaGroups(pieces), { rim = 4 } = {}) {
  const ma = modelAbs(u, u.models[i]), ta = modelTerrain(ma, pieces, groups);
  return targets.map(t => t.models.map(m => {
    const mb = modelAbs(t, m);
    return modelSight(ma, mb, pieces, groups, ta, modelTerrain(mb, pieces, groups), { rim });
  }));
}
