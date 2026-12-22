#!/usr/bin/env python3
"""Rebuild the web apps' 45 official 11th-edition terrain layouts from the Games Workshop Event Companion PDF.

The web apps (/calc/ and /terrain/) read web/packages/data/src/terrain-11e.mjs (@w40k/data/terrain-11e), which server/tools/gen-calc-terrain.mjs
generates from the Godot game's 40k/terrain_layouts (the 40kdc dataset). The audit (audit-layouts-vs-pdf.py,
docs/TERRAIN_LAYOUT_PDF_AUDIT.md) found every one of those 45 layouts off the official cards. This tool measures the
cards again and writes the corrected geometry for the WEB APPS ONLY, as a committed, reviewable file
(server/tools/data/terrain-11e-pdf-layouts.json) that gen-calc-terrain.mjs applies on top of the game data. The game's
own files are not touched.

  Get the PDF (do NOT commit it): Event Companion v1.2 (pages 9-53 = the 45 layout cards), see the audit's header.

  Run:
    cd server && node tools/gen-calc-terrain.mjs --base-json /tmp/terrain-base.json   # the uncorrected game data
    /tmp/ecvenv/bin/python -I scripts/40kdc/rebuild-layouts-from-pdf.py /tmp/ec.pdf --base /tmp/terrain-base.json
    cd server && npm run gen:calc-terrain        # applies server/tools/data/terrain-11e-pdf-layouts.json
    /tmp/ecvenv/bin/python -I scripts/40kdc/audit-layouts-vs-pdf.py /tmp/ec.pdf     # re-audit the result

What it does per card (one PDF page = one layout), reusing the audit's PDF reader (board border, 0.3pt footprint
outlines, 0.6pt dimension guides and their N" labels, objective icons):
  1. POSES. Every data terrain area is paired with a card outline (same template; the audit's Hungarian assignment)
     and rigidly fitted to it (rotation + translation of the data's own template polygon). A card outline with no
     data area (page 39: two short lines under the catwalks) becomes a new area of that template, fitted the same way.
  2. ORIENTATION. A rectangle's outline cannot tell 0 from 180 degrees; where the piece carries walls the wall art on
     the card decides (the features' centres vs the centres of the card's wall-art images, for both turns). Kept as
     fitted unless the art clearly prefers the turn.
  3. SYMMETRY. Every card is point-symmetric about the board centre: each area is paired with its 180-degree twin and
     both are replaced by the average (exact symmetry).
  4. CONTACTS. Pieces the card draws touching (outline edges 0.06" or closer) are recorded (drawn_contacts) and put
     back in contact after the fit and the averaging.
  5. LABELS WIN. Every printed N" dimension that runs from a board edge to a footprint is applied, all of a card's
     labels together, by least squares: each twin pair gets one turn and shift; label rows ask for the printed value,
     contact rows keep the drawn contacts (a piece a label moves takes the piece it touches along, sliding along their
     shared edge where it can). A turn is held to 1.5 degrees from the drawing (noted: the rest stays in
     label_not_met); a solution that would push a piece into one the card draws apart holds that pair touching. Each
     shift and turn is recorded; where a label is over 0.25" off the drawing the card disagrees with itself (listed).
  6. OBJECTIVES are hosted by the footprint the card's icon marks (the audit's rule: the outline the icon's disc
     overlaps), the marker at the host's centroid (the mean of both for a two-piece centre). Home objectives keep the
     player whose zone colour the icon has.
  7. LINKS (two pieces forming one terrain area) are kept only where the card draws the pieces touching.
  8. FEATURES (walls, generators, pipes, gantries, barricades, catwalks) are raster images on the cards. Each image is
     calibrated (where a piece stands relative to its image, the consensus of the data's layouts that agree), then
     every data feature is paired one to one with the card's images (same piece first, the other hand of a ruin next)
     and takes the outline its image is drawn with, on the area under it, moving with that area's final pose. Art the
     data has no piece for is added; a data piece only another piece's art can take is replaced (the fixture's
     `removed`); a feature with no art, or with art no other card uses, keeps the data's place. Features are averaged
     with their twins (a pair the card draws turned the same way keeps the first's turn), then slid onto their area
     where the template overhangs it.

Every value in the output carries its provenance (which outline, labels and twin it came from).
"""

import argparse
import hashlib
import importlib.util
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
_spec = importlib.util.spec_from_file_location('layout_pdf_audit', os.path.join(HERE, 'audit-layouts-vs-pdf.py'))
A = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(A)

W, H = A.BOARD_W, A.BOARD_H
LABEL_SNAP_MAX = 3.0      # inches: a label shift beyond this is not applied (a mis-tied label), only reported
ART_FLIP_MIN_GAIN = 1.0   # inches: total feature-to-art distance the 180-degree turn must save to be chosen
TWIN_TOL = 1.5            # inches: max vertex distance of a twin pair before averaging (larger = not twins)
SQUARE_TOL = 0.53         # degrees: a piece drawn this close to square to the table is made exactly square (the app calls
                          # a piece square within 0.5° of its rounded outline: the margin keeps no piece on that boundary)
LABEL_TURN_MAX = 1.5      # degrees: the most two printed labels on one axis may turn a piece from its drawn angle
LINK_GAP_TOL = 0.5        # inches: linked pieces further apart than this are not one area


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def r180(p):
    return (W - p[0], H - p[1])


def rnd(v, n=2):
    return round(v + 0.0, n)


def rpoly(poly, n=2):
    return [[rnd(x, n), rnd(y, n)] for x, y in poly]


def apply_pose(poly, pose, c):
    return A.transformed(poly, pose, c)


def procrustes(src, dst, c):
    """Rigid pose (phi, tx, ty) about c that maps src onto dst (same vertex order), least squares."""
    n = len(src)
    ms = (sum(p[0] for p in src) / n, sum(p[1] for p in src) / n)
    md = (sum(p[0] for p in dst) / n, sum(p[1] for p in dst) / n)
    sc = sd = 0.0
    for p, q in zip(src, dst):
        a, b = A.sub(p, ms), A.sub(q, md)
        sc += A.cross(a, b)
        sd += A.dot(a, b)
    phi = math.atan2(sc, sd)
    m = A.rot(ms, phi, c)
    return (phi, md[0] - m[0], md[1] - m[1])


def compose_shift(pose, d):
    return (pose[0], pose[1] + d[0], pose[2] + d[1])


# --------------------------------------------------------------------------------- polygon overlap (layout.mjs rule)
def clip(subject, clipper):
    """Sutherland-Hodgman: subject (any simple polygon) clipped by a convex polygon."""
    sgn = 1.0 if A.poly_area(clipper) >= 0 else -1.0
    out = list(subject)
    for a, b in A.poly_edges(clipper):
        if not out:
            break
        inp, out = out, []
        side = lambda p: sgn * A.cross(A.sub(b, a), A.sub(p, a)) >= -1e-12
        for i in range(len(inp)):
            p, q = inp[i - 1], inp[i]
            sp, sq = side(p), side(q)
            if sq:
                if not sp:
                    out.append(_isect(p, q, a, b))
                out.append(q)
            elif sp:
                out.append(_isect(p, q, a, b))
    return out


def _isect(p, q, a, b):
    d1, d2 = A.sub(q, p), A.sub(b, a)
    den = A.cross(d1, d2)
    if abs(den) < 1e-15:
        return q
    t = A.cross(A.sub(a, p), d2) / den
    return A.add(p, A.mul(d1, t))


def overlap(f, g):
    c = clip(f, g)
    return abs(A.poly_area(c)) if len(c) >= 3 else 0.0


def sat_depth(P, Q):
    """How far one convex polygon must slide to clear the other (separating axes); 0 when apart or touching. The same
    measure as layout.mjs overlapDepth (every terrain area is convex)."""
    d = float('inf')
    for R in (P, Q):
        for a, b in A.poly_edges(R):
            l = A.dist(a, b)
            if l < 1e-12:
                continue
            n = (-(b[1] - a[1]) / l, (b[0] - a[0]) / l)
            sp = [v[0] * n[0] + v[1] * n[1] for v in P]
            sq = [v[0] * n[0] + v[1] * n[1] for v in Q]
            o = min(max(sp), max(sq)) - max(min(sp), min(sq))
            if o <= 0:
                return 0.0
            d = min(d, o)
    return d


def mirror_x(poly, cx):
    """Reflect about the vertical line x = cx, vertex order reversed (keeps the winding)."""
    return [(2 * cx - x, y) for x, y in reversed(poly)]


def mirror_line(poly, c, u):
    """Reflect about the line through c along unit vector u, vertex order reversed (keeps the winding)."""
    out = []
    for p in reversed(poly):
        v = A.sub(p, c)
        k = 2 * A.dot(v, u)
        out.append((c[0] + k * u[0] - v[0], c[1] + k * u[1] - v[1]))
    return out


def fill_iou(poly, polys, step=0.1):
    """IoU of a polygon with a card outline's filled region (its sub-paths, even-odd, rubble included)."""
    pts = [p for q in polys for p in q] + list(poly)
    x0, y0, x1, y1 = A.bbox(pts)
    i = u = 0
    y = y0 + step / 2
    while y < y1:
        x = x0 + step / 2
        while x < x1:
            a, b = A.in_poly((x, y), poly), A.in_polys((x, y), polys)
            i += a and b
            u += a or b
            x += step
        y += step
    return i / u if u else 0.0


# ---------------------------------------------------------------------------------------------- card wall art
def wall_art(pg):
    """Centres (board inches) of the card's raster art that is not a footprint's base image."""
    descs = [A.descriptor(fp['segs']) for fp in pg.footprints]
    out = []
    for info in pg.page.get_image_info(xrefs=True):
        a, b, c, d, e, f = info['transform']
        w, h = math.hypot(a, b) / pg.sx, math.hypot(c, d) / pg.sy
        cen = pg.to_in((e + (a + c) / 2, f + (b + d) / 2))
        if not (0 <= cen[0] <= W and 0 <= cen[1] <= H) or w * h > 900:
            continue
        base = False
        for ds in descs:
            if A.dist(cen, ds['c']) <= 1.0:
                big, small = sorted((w, h), reverse=True), sorted((ds['w'], ds['h']), reverse=True)
                if big[0] >= 0.8 * small[0] and big[1] >= 0.8 * small[1]:
                    base = True
        if not base:
            out.append({'c': cen, 'xref': info['xref'], 'size': (w, h)})
    return out


def art_score(feat_polys, art):
    if not art:
        return 0.0
    tot = 0.0
    for fp in feat_polys:
        c = A.poly_centroid(fp)
        tot += min(A.dist(c, im['c']) for im in art)
    return tot




def icon_card_hosts(ic, ctx):
    """The data areas whose card outline the icon marks (the audit's rule, copied from audit_page): the outline its
    centre is inside, else the nearest within the icon radius (plus anything within 0.3" of that)."""
    r_icon = (ic.get('size') or 3.0) / 2.0
    pfoot = ctx['pfoot']

    def d_poly(polys):
        polys = [p for p in polys if len(p) >= 3]
        if not polys:
            return None
        if any(A.in_poly(ic['c'], p) for p in polys):
            return 0.0
        return min(A.poly_boundary_dist(ic['c'], p) for p in polys)

    d_card = {}
    for aid, fb in ctx['fitted'].items():
        pf = pfoot[fb['pdf']]
        dd = [x for x in (d_poly(pf['polys']), d_poly([fb['fitted']])) if x is not None]
        if pf['segs']:
            dd.append(min(A.seg_point_dist(ic['c'], s[0], s[1]) for s in pf['segs']))
        if dd:
            d_card[aid] = 0.0 if 0.0 in dd else min(dd)
    inside = sorted(aid for aid, v in d_card.items() if v == 0.0)
    if inside:
        return inside
    near = min(d_card.values(), default=None)
    return sorted(aid for aid, v in d_card.items() if near is not None and near <= r_icon and v <= near + 0.3)


# ------------------------------------------------------------------------------- walls placed from the card's art
FEATURE_OVERHANG = 0.5    # inches: a feature may overhang its footprint this much (catwalks: 0.5" each end)


def kind_of(fid):
    return re.sub(r'-\d+$', '', fid)


def images(pg):
    """Every raster image on the board with its placement: board point = o + u*U + v*V for (u, v) in the unit square."""
    out = []
    for info in pg.page.get_image_info(xrefs=True):
        a, b, c, d, e, f = info['transform']
        o = pg.to_in((e, f))
        U = A.sub(pg.to_in((a + e, b + f)), o)
        V = A.sub(pg.to_in((c + e, d + f)), o)
        cen = A.add(o, A.mul(A.add(U, V), 0.5))
        det = A.cross(U, V)
        if not (0 <= cen[0] <= W and 0 <= cen[1] <= H) or abs(det) < 1e-9 or abs(det) > 900:
            continue
        out.append({'xref': info['xref'], 'o': o, 'U': U, 'V': V, 'c': cen, 'det': det})
    return out


def img_local(im, p):
    q = A.sub(p, im['o'])
    U, V, det = im['U'], im['V'], im['det']
    return ((q[0] * V[1] - q[1] * V[0]) / det, (U[0] * q[1] - U[1] * q[0]) / det)


def img_board(im, uv):
    return A.add(im['o'], A.add(A.mul(im['U'], uv[0]), A.mul(im['V'], uv[1])))


def outside_by(poly, host):
    return max(0.0 if A.in_poly(v, host) else A.poly_boundary_dist(v, host) for v in poly)


# The card's art for each feature kind (one image per kind, the same raster on every card; its placement - turn, mirror
# image, scale - is the image's transform). Every card carries the same 28 pieces: 2 of each ruin, 6 short corners (three
# images), 2 tiny corners, 2 generators, 2 pipes, 2 gantries, 4 barricades and 2 catwalks. Page 29 draws its short
# corners with two other images (2898, 2900); pages 29 and 32 draw no catwalk image. Other small images (5632, 5818,
# 5929, 5931) are the generators' side parts, not pieces.
ART_KIND = {5620: 'corner-ruin-left', 5618: 'corner-ruin-right', 5622: 'corner-ruin-balanced-left',
            5616: 'corner-ruin-balanced-right', 5624: 'corner-tiny', 5626: 'corner-short', 5628: 'corner-short',
            5630: 'corner-short', 2898: 'corner-short', 2900: 'corner-short', 5608: 'generator', 5610: 'pipe',
            5612: 'gantry', 5614: 'barricade', 5634: 'catwalk'}
CALIB_TOL = 0.15          # inches: samples within this of each other agree on where a piece sits in its art
CALIB_MIN = 4             # samples that must agree before an image's calibration is used
WALL_ART_TOL = 0.3        # inches: a wall placed from the art is within this of the art's calibrated outline


def kind_class(kind):
    """The piece a kind is, whatever its hand ('corner-ruin-left' and '-right' are one piece and its mirror image)."""
    return re.sub(r'-(left|right)$', '', kind)


def norm_loc(loc):
    """A polygon in an image's unit square, in a canonical vertex order (positive winding; an L from its outer corner,
    a rectangle or barricade from the vertex nearest the image's (0, 0)), so samples can be compared vertex by vertex."""
    loc = list(loc)
    if A.poly_area(loc) < 0:
        loc = loc[::-1]
    n = len(loc)
    k = min(range(n), key=lambda i: loc[i][0] + loc[i][1])
    if n == 6:
        s = A.poly_area(loc)
        for i in range(n):
            a, b, c = loc[i - 1], loc[i], loc[(i + 1) % n]
            if A.cross(A.sub(b, a), A.sub(c, b)) * s < 0:      # the reflex vertex: the outer corner is opposite it
                k = (i + 3) % n
                break
    return loc[k:] + loc[:k]


def rigid_onto(src, dst):
    """The rigid image of src (a piece's own outline, or its mirror image) that best lies on dst (same vertex count, any
    vertex order): -> (polygon in src's vertex order, max vertex residual, mirrored)."""
    n = len(src)
    if len(dst) != n:
        return None
    best = None
    for mir in (False, True):
        s = [(-x, y) for x, y in src] if mir else list(src)
        for k in range(n):
            for rev in (False, True):
                d = dst[::-1] if rev else list(dst)
                d = d[k:] + d[:k]
                c = A.poly_centroid(s)
                pose = procrustes(s, d, c)
                P = apply_pose(s, pose, c)
                err = max(A.dist(p, q) for p, q in zip(P, d))
                if best is None or err < best[1] - 1e-6:      # (as drawn, unless the mirror image fits better)
                    best = (P, err, mir)
    return best


def calibrate(builds):
    """Where each piece sits in its card art, per image: every feature that stands fully on its (well fitted) footprint,
    moved with that footprint to where the card draws it, gives a sample - its polygon in the frame of an image of its
    kind within 3" (u, v in the image's unit square). Per image: the consensus polygon of the largest set of samples
    that agree within CALIB_TOL", fitted rigidly with the kind's template (a piece's size does not change)."""
    samples = {}
    scale = {}
    for R in builds:
        for f in R.feats:
            fid = f['id']
            h = R.host.get(fid)
            if h is None or R.prov.get(fid, {}).get('mirrored_with'):
                continue
            fp = apply_pose(R.poly0[fid], R.pose_fit[h], R.cen[h])
            hp = apply_pose(R.poly0[h], R.pose_fit[h], R.cen[h])
            if outside_by(fp, hp) > 0.1 and kind_of(fid) != 'catwalk':
                continue
            fc = A.poly_centroid(fp)
            for im in R.images:
                k = ART_KIND.get(im['xref'])
                if k is None or kind_class(k) != kind_class(kind_of(fid)) or A.dist(im['c'], fc) > 3.0:
                    continue
                scale[im['xref']] = (A.norm(im['U']), A.norm(im['V']))
                samples.setdefault(im['xref'], []).append(
                    {'loc': norm_loc([img_local(im, v) for v in fp]), 'where': '%s %s' % (R.id, fid), 'poly': fp})
    calib = {}
    for xref, ss in samples.items():
        su, sv = scale[xref]
        d = lambda a, b: max(math.hypot((p[0] - q[0]) * su, (p[1] - q[1]) * sv) for p, q in zip(a['loc'], b['loc']))
        best = []
        for s0 in ss:
            near = [s1 for s1 in ss if len(s1['loc']) == len(s0['loc']) and d(s0, s1) <= CALIB_TOL]
            if len(near) > len(best):
                best = near
        if len(best) < CALIB_MIN:
            continue
        n = len(best[0]['loc'])
        loc = [(sum(s['loc'][i][0] for s in best) / len(best), sum(s['loc'][i][1] for s in best) / len(best)) for i in range(n)]
        # rigid: the kind's template laid on the consensus (in inches: the image's axes are not the same length)
        tpl = TEMPLATE_POLY.get(ART_KIND[xref])
        inch = [(u * su, v * sv) for u, v in loc]
        fit = rigid_onto(tpl, inch) if tpl else None
        if fit:
            loc = [(x / su, y / sv) for x, y in fit[0]]
        calib[xref] = {'kind': ART_KIND[xref], 'loc': loc, 'n': len(best), 'of': len(ss),
                       'template_residual': A.r2(fit[1], 3) if fit else None}
    return calib


# the data's piece templates (the same outlines /terrain/'s layout.mjs SHAPES lists), inches
_rect = lambda w, h: [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)]
TEMPLATE_POLY = {
    'catwalk': _rect(7, 2), 'generator': _rect(4, 3), 'gantry': _rect(2, 2), 'pipe': _rect(5.5, 1),
    'barricade': [(0, 0), (3.5, 0), (3.5, 1), (3, 1), (3, 0.5), (0.5, 0.5), (0.5, 1), (0, 1)],
    'corner-ruin-left': [(3, 0), (0, 0), (0, 6.5), (0.5, 6.5), (0.5, 0.5), (3, 0.5)],
    'corner-ruin-right': [(0, 0), (3, 0), (3, 6.5), (2.5, 6.5), (2.5, 0.5), (0, 0.5)],
    'corner-ruin-balanced-left': [(0, 0), (5, 0), (5, 0.5), (0.5, 0.5), (0.5, 4.5), (0, 4.5)],
    'corner-ruin-balanced-right': [(5, 0), (0, 0), (0, 0.5), (4.5, 0.5), (4.5, 4.5), (5, 4.5)],
    'corner-short': [(0, 0), (2, 0), (2, 0.5), (0.5, 0.5), (0.5, 3), (0, 3)],
    'corner-tiny': [(0, 0), (2, 0), (2, 0.5), (0.5, 0.5), (0.5, 2), (0, 2)],
}


CONTACT_TOL = 0.06        # inches: outlines drawn this close touch (the outline's line width)
GROUP_GAP = 0.15          # inches: pieces drawn this close move together when a label moves one of them


def seg_seg(s, t):
    """Distance between two segments (0 when they cross)."""
    (a, b), (c, d) = s, t
    def ccw(p, q, r):
        return (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0])
    if ccw(a, c, d) * ccw(b, c, d) < 0 and ccw(a, b, c) * ccw(a, b, d) < 0:
        return 0.0
    return min(A.seg_point_dist(a, c, d), A.seg_point_dist(b, c, d), A.seg_point_dist(c, a, b), A.seg_point_dist(d, a, b))


def closest_on_seg(p, a, b):
    d = A.sub(b, a)
    L = A.dot(d, d)
    t = 0.0 if L < 1e-15 else max(0.0, min(1.0, A.dot(A.sub(p, a), d) / L))
    return A.add(a, A.mul(d, t))


def signed_gap(P, Q):
    """Gap between two convex polygons (> 0 apart, < 0 the depth they overlap) and the unit direction from P to Q
    along which moving Q (or P back) changes it one for one."""
    depth = sat_depth(P, Q)
    if depth > 0:
        best = None
        for R in (P, Q):
            for a, b in A.poly_edges(R):
                l = A.dist(a, b)
                if l < 1e-12:
                    continue
                n = (-(b[1] - a[1]) / l, (b[0] - a[0]) / l)
                sp = [v[0] * n[0] + v[1] * n[1] for v in P]
                sq = [v[0] * n[0] + v[1] * n[1] for v in Q]
                o = min(max(sp), max(sq)) - max(min(sp), min(sq))
                if best is None or o < best[0]:
                    # oriented from P to Q
                    sgn = 1.0 if (sum(sq) / len(sq)) >= (sum(sp) / len(sp)) else -1.0
                    best = (o, (n[0] * sgn, n[1] * sgn))
        return -best[0], best[1]
    best = None
    for X, Y, sg in ((P, Q, 1.0), (Q, P, -1.0)):
        for v in X:
            for a, b in A.poly_edges(Y):
                q = closest_on_seg(v, a, b)
                d = A.dist(v, q)
                if best is None or d < best[0]:
                    best = (d, A.mul(A.unit(A.sub(q, v)), sg))
    return best


def off_square(P):
    e = A.sub(P[1], P[0])
    return (math.degrees(math.atan2(e[1], e[0])) + 45.0) % 90.0 - 45.0


def lstsq_n(M, b):
    """Least squares for n unknowns: normal equations, Gaussian elimination with partial pivoting."""
    n = len(M[0]) if M else 0
    if n == 0:
        return []
    N = [[sum(r[i] * r[j] for r in M) for j in range(n)] + [sum(r[i] * bb for r, bb in zip(M, b))] for i in range(n)]
    for c in range(n):
        piv = max(range(c, n), key=lambda r: abs(N[r][c]))
        if abs(N[piv][c]) < 1e-14:
            return None
        N[c], N[piv] = N[piv], N[c]
        for r in range(n):
            if r != c and N[r][c] != 0.0:
                f = N[r][c] / N[c][c]
                for k in range(c, n + 1):
                    N[r][k] -= f * N[c][k]
    return [N[i][n] / N[i][i] for i in range(n)]


class Layout:
    """One card's rebuild. Geometry is kept as (base polygon, rigid pose about the base centroid) per area; features
    ride on the area they stand on."""

    def __init__(self, pg, base, art):
        self.pg, self.base, self.art = pg, base, art
        res, ctx = A.audit_page(pg, base)
        if ctx is None:
            raise SystemExit('page %d: no data layout for this card' % (pg.pno + 1))
        self.res0, self.ctx0 = res, ctx
        self.lay = json.loads(json.dumps(ctx['lay']))
        self.id = self.lay['id']
        self.pieces = self.lay['pieces']
        self.poly0 = {p['id']: [tuple(v) for v in p['poly']] for p in self.pieces}
        self.prov = {p['id']: {} for p in self.pieces}
        self.notes = []
        self.pose, self.cen, self.host = {}, {}, {}
        self.added = []
        self.refused = set()
        self.pose_fit = {}
        self.feat_final = {}
        self.pf_added = {}
        self.contact_moves = {}

    @property
    def areas(self):
        return [p for p in self.pieces if p['cls'] == 'area']

    @property
    def feats(self):
        return [p for p in self.pieces if p['cls'] != 'area']

    def area_poly(self, aid):
        return apply_pose(self.poly0[aid], self.pose[aid], self.cen[aid])

    def built(self):
        lay = json.loads(json.dumps(self.lay))
        out = []
        for p in self.pieces:
            q = dict(p)
            pid = p['id']
            if p['cls'] == 'area':
                q['poly'] = rpoly(self.area_poly(pid))
            else:
                h = self.host[pid]
                q['poly'] = rpoly(self.feat_final[pid] if pid in self.feat_final else apply_pose(self.poly0[pid], self.pose[h], self.cen[h]))
                q['parent'] = h
            out.append(q)
        lay['pieces'] = out
        return lay

    def audit(self, lay=None):
        lay = lay or self.built()
        return A.audit_page(self.pg, {'LAYOUTS': [lay], 'DEPLOYMENTS': self.base['DEPLOYMENTS'],
                                      'MATCHUPS': self.base['MATCHUPS']})

    # ---- 1. poses
    def fit(self):
        res, ctx = self.res0, self.ctx0
        fp_res = {e['id']: e for e in res['footprints']}
        for a in self.areas:
            aid = a['id']
            fb = ctx['fitted'].get(aid)
            if fb is None:
                raise SystemExit('%s: %s has no card outline' % (self.id, aid))
            pf = ctx['pfoot'][fb['pdf']]
            pose, fitted = tuple(fb['pose']), fb['fitted']
            ev = {'rms': fp_res[aid]['fit_rms_in'], 'max': fp_res[aid]['fit_max_in']}
            if not A.is_point_symmetric(self.poly0[aid]):
                # a trapezoid's straight edges (the 11.5" base and short stubs; the diagonal is rubble) fit the data's
                # template and its mirror image equally well: the outline's filled region decides which is drawn
                cx = A.poly_centroid(self.poly0[aid])[0]
                M = mirror_x(self.poly0[aid], cx)
                pm, evm = A.fit_piece(M, pf['desc'], pf['segs'])
                i0, i1 = fill_iou(fitted, pf['polys']), fill_iou(evm['fitted'], pf['polys'])
                self.prov[aid]['handedness_iou'] = [A.r2(i0, 3), A.r2(i1, 3)]
                if i1 > i0 + 0.2:
                    self.poly0[aid] = M
                    for fid, h in self.host.items():
                        if h == aid:
                            self.poly0[fid] = mirror_x(self.poly0[fid], cx)
                            self.prov[fid]['mirrored_with'] = aid
                    pose, fitted = tuple(pm), evm['fitted']
                    ev = {'rms': A.r2(evm['rms'], 3), 'max': A.r2(evm['max'], 3)}
                    self.prov[aid]['mirrored'] = ('the card draws the mirror image of the data\'s piece (outline fill IoU '
                                                  '%.2f mirrored vs %.2f as in the data); its features mirrored with it' % (i1, i0))
            self.pose[aid] = pose
            self.cen[aid] = A.poly_centroid(self.poly0[aid])
            self.pose_fit[aid] = pose
            e = fp_res[aid]
            self.prov[aid]['outline'] = {'pdf_seq': pf['seq'], 'template': pf['template'], 'centre': A.rp(pf['desc']['c']),
                                         'size': [A.r2(pf['desc']['w']), A.r2(pf['desc']['h'])],
                                         'fit_rms': ev['rms'], 'fit_max': ev['max']}
            self.prov[aid]['data_was_off'] = {'max_corner': e['max_corner_err_in'], 'rotation_deg': e['rotation_err_deg']}
            self.prov[aid]['pdf_fit_poly'] = rpoly(fitted)

    # ---- features: on which area each one stands
    def place_features(self):
        areas = self.areas
        orphans = []
        for f in self.feats:
            fpoly = self.poly0[f['id']]
            best = None
            for a in areas:
                o = overlap(fpoly, self.poly0[a['id']])
                if best is None or o > best[1] + 1e-9:
                    best = (a['id'], o)
            if not f.get('parent') and (best is None or best[1] < 0.5 * abs(A.poly_area(fpoly))):
                orphans.append(f['id'])
                continue
            h = best[0] if best and best[1] > 1e-6 else f.get('parent')
            self.host[f['id']] = h
            if h != f.get('parent'):
                self.prov[f['id']]['parent_fixed'] = {'data': f.get('parent'), 'stands_on': h}
        return orphans

    # ---- card outlines without a data area
    def add_missing(self, orphans):
        ctx = self.ctx0
        used = {fb['pdf'] for fb in ctx['fitted'].values()}
        nums = [int(m.group(1)) for p in self.pieces for m in [re.search(r'-(\d+)$', p['id'])] if m]
        nxt = max(nums) + 1
        for j, pf in enumerate(ctx['pfoot']):
            if j in used:
                continue
            tpl, d = pf['template'], pf['desc']
            carried = [fid for fid in orphans if A.dist(A.poly_centroid(self.poly0[fid]), d['c']) <= 1.5]
            if tpl != 'short-line' or len(carried) != 1:
                raise SystemExit('%s: card outline %s (%s at %s) has no data area and no single free-standing feature on it'
                                 % (self.id, pf['seq'], tpl, A.rp(d['c'])))
            fid = carried[0]
            fpoly = self.poly0[fid]
            fc = A.poly_centroid(fpoly)
            fd = A.descriptor(A.poly_edges(fpoly))
            ang = math.radians(fd['angle'] + (90.0 if fd['h'] > fd['w'] else 0.0))
            rect = [(3.0, 1.0), (-3.0, 1.0), (-3.0, -1.0), (3.0, -1.0)]     # the data's short-line vertex order
            bpoly = [A.add(A.rot(v, ang), fc) for v in rect]
            tmpl = next(p for L in self.base['LAYOUTS'] for p in L['pieces']
                        if p['cls'] == 'area' and p['id'].startswith('area-short-line') and not p.get('link')
                        and any(q.get('parent') == p['id'] and q['id'].startswith('catwalk') for q in L['pieces']))
            aid = 'area-short-line-%d' % nxt
            nxt += 1
            newp = {'id': aid, 'cls': 'area', 'cat': tmpl['cat'], 'parent': None, 'link': None, 'h': tmpl['h'],
                    'height': tmpl['height'], 'traits': list(tmpl['traits']), 'poly': [list(v) for v in bpoly]}
            pp, ev = A.fit_piece(bpoly, d, pf['segs'])
            self.pf_added[aid] = pf
            self.pose[aid] = tuple(pp)
            self.pose_fit[aid] = tuple(pp)
            self.cen[aid] = A.poly_centroid(bpoly)
            self.poly0[aid] = bpoly
            self.prov[aid] = {
                'added': 'card outline with no data area: %s %s x %s" at %s, under %s (which stood on no area); '
                         'category/height/traits of the data\'s catwalk short lines' % (tpl, A.r2(d['w']), A.r2(d['h']), A.rp(d['c']), fid),
                'outline': {'pdf_seq': pf['seq'], 'template': tpl, 'centre': A.rp(d['c']), 'size': [A.r2(d['w']), A.r2(d['h'])],
                            'fit_rms': A.r2(ev['rms'], 3), 'fit_max': A.r2(ev['max'], 3)},
                'pdf_fit_poly': rpoly(ev['fitted'])}
            self.host[fid] = aid
            self.prov[fid]['parent_fixed'] = {'data': None, 'stands_on': aid}
            orphans.remove(fid)
            self.pieces.append(newp)
            self.added.append(aid)
        if orphans:
            raise SystemExit('%s: features standing on no area: %s' % (self.id, orphans))

    # ---- 2. which way round a rectangle lies: the wall art
    def turn_by_art(self):
        """A rectangle's outline is the same turned 180 degrees or mirrored; its walls are not. Of the four ways
        (as fitted, turned, mirrored, mirrored + turned) keep the one whose features sit on the card's wall art,
        and only move off 'as fitted' when that is clearly better."""
        kids = {a['id']: [f['id'] for f in self.feats if self.host.get(f['id']) == a['id']] for a in self.areas}
        names = ('as fitted', 'turned 180 deg', 'mirrored', 'mirrored and turned 180 deg')
        for a in self.areas:
            aid = a['id']
            if not A.is_point_symmetric(self.poly0[aid]) or not kids[aid]:
                continue
            c, p0 = self.cen[aid], self.pose[aid]
            # mirror across the rectangle's own axis, so the outline itself stays put
            ax = A.unit(A.sub(self.poly0[aid][1], self.poly0[aid][0]))
            mirror = lambda q: mirror_line(q, c, ax)
            scores = []
            for mir in (False, True):
                for turn in (0.0, math.pi):
                    pose = (p0[0] + turn, p0[1], p0[2])
                    fps = [mirror(self.poly0[f]) if mir else self.poly0[f] for f in kids[aid]]
                    scores.append(art_score([apply_pose(q, pose, c) for q in fps], self.art))
            best = min(range(4), key=lambda i: scores[i])
            self.prov[aid]['wall_art_fit_in'] = [A.r2(v) for v in scores]
            if best == 0 or not (scores[best] < scores[0] - ART_FLIP_MIN_GAIN and scores[best] < 0.8 * scores[0]):
                continue
            if best in (2, 3):
                self.poly0[aid] = mirror(self.poly0[aid])
                for fid in kids[aid]:
                    self.poly0[fid] = mirror(self.poly0[fid])
                    self.prov[fid]['mirrored_with'] = aid
            if best in (1, 3):
                self.pose[aid] = (p0[0] + math.pi, p0[1], p0[2])
                self.pose_fit[aid] = self.pose[aid]
            self.prov[aid]['features_by_art'] = ('%s: the card\'s wall art is there (feature-to-art distance %.2f" vs %.2f" '
                                                 'as fitted)' % (names[best], scores[best], scores[0]))

    # ---- 4. exact 180-degree symmetry
    def symmetrise(self):
        ids = [a['id'] for a in self.areas]
        tpl = {aid: (A.piece_template(aid) or 'x') for aid in ids}
        fc = {aid: A.poly_centroid(self.area_poly(aid)) for aid in ids}
        cost = lambda i, j: A.dist(r180(fc[ids[i]]), fc[ids[j]]) + (100 if tpl[ids[i]] != tpl[ids[j]] else 0)
        twin = {ids[i]: ids[j] for i, j in A.assign(len(ids), len(ids), cost, 50.0)}
        for aid in ids:
            if twin.get(aid) is None or twin.get(twin[aid]) != aid:
                raise SystemExit('%s: no consistent 180-degree twin for %s' % (self.id, aid))
        self.twin = twin
        done = set()
        for aid in ids:
            bid = twin[aid]
            if aid in done:
                continue
            done |= {aid, bid}
            PA, PB = self.area_poly(aid), self.area_poly(bid)
            Q = [r180(v) for v in PA]
            n = len(PB)
            if len(Q) != n:
                raise SystemExit('%s: twins %s / %s differ in shape' % (self.id, aid, bid))
            k = min(range(n), key=lambda s: max(A.dist(Q[(i + s) % n], PB[i]) for i in range(n)))
            gap = max(A.dist(Q[(i + k) % n], PB[i]) for i in range(n))
            if gap > TWIN_TOL:
                raise SystemExit('%s: %s and %s are not 180-degree twins on the card (%.2f")' % (self.id, aid, bid, gap))
            avgB = [A.mul(A.add(Q[(i + k) % n], PB[i]), 0.5) for i in range(n)]
            avgA = [None] * n
            for i in range(n):
                avgA[(i + k) % n] = r180(avgB[i])
            rd = math.degrees(procrustes([Q[(i + k) % n] for i in range(n)], PB, A.poly_centroid(PB))[0])
            for x in (aid, bid):
                self.prov[x]['twin_rotation_diff_deg'] = A.r2(abs(rd), 2)
            self.pose[aid] = procrustes(self.poly0[aid], avgA, self.cen[aid])
            self.pose[bid] = procrustes(self.poly0[bid], avgB, self.cen[bid])
            for x, y in ((aid, bid), (bid, aid)):
                self.prov[x]['twin'] = y
                self.prov[x]['twin_gap_in'] = A.r2(gap, 3)
        # pieces drawn within SQUARE_TOL of square to the table are square (the app's rule for "square": layout.mjs)
        for aid in ids:
            P = self.area_poly(aid)
            e = A.sub(P[1], P[0])
            deg = math.degrees(math.atan2(e[1], e[0]))
            d = (deg + 45.0) % 90.0 - 45.0
            if 1e-6 < abs(d) <= SQUARE_TOL:
                ph, tx, ty = self.pose[aid]
                self.pose[aid] = (ph - math.radians(d), tx, ty)
                self.prov[aid]['squared_deg'] = A.r2(-d, 3)

    def drawn_depths(self):
        """How deep each pair of areas overlaps before the labels move anything (the drawing, made symmetric): the labels
        may not push any pair deeper than that, plus 0.01" (measured against this, not the last step, so repeated
        small moves cannot creep)."""
        ids = [a['id'] for a in self.areas]
        P = {x: self.area_poly(x) for x in ids}
        self.depth0 = {}
        for i, x in enumerate(ids):
            for y in ids[i + 1:]:
                d = sat_depth(P[x], P[y])
                if d > 0:
                    self.depth0[(x, y)] = self.depth0[(y, x)] = d

    def depth_allowed(self, x, y):
        return self.depth0.get((x, y), 0.0) + 0.01

    # ---- 5a. pieces the card draws touching stay touching
    def outline_segs(self, aid):
        fb = self.ctx0['fitted'].get(aid)
        pf = self.ctx0['pfoot'][fb['pdf']] if fb is not None else self.pf_added[aid]
        return pf['segs']

    def note(self, msg):
        if msg not in self.notes:
            self.notes.append(msg)

    def find_contacts(self):
        """Pairs of areas the card draws touching (straight outline edges within CONTACT_TOL: the line width) or nearly
        touching (within GROUP_GAP), and linked pairs (one terrain area in the data) the card draws within LINK_GAP_TOL.
        Each is kept at its drawn gap (touching = 0) and moves with the other when a printed label moves it: the
        twin averaging, the labels and the rigid template fits would otherwise open gaps the card does not draw (or
        close ones it does)."""
        ids = [a['id'] for a in self.areas]
        link = {p['id']: p.get('link') for p in self.areas}
        S = {x: self.outline_segs(x) for x in ids}
        gap = {}
        for i, a in enumerate(ids):
            for b in ids[i + 1:]:
                gap[(a, b)] = gap[(b, a)] = min(seg_seg(s, t) for s in S[a] for t in S[b])
        self.contacts = []
        seen = set()
        for i, a in enumerate(ids):
            for b in ids[i + 1:]:
                ta, tb = self.twin[a], self.twin[b]
                if frozenset((a, b)) in seen:
                    continue
                # the pair and its 180-degree twin pair: one decision, the mean drawn gap (the layout is symmetric)
                g = (gap[(a, b)] + gap[(ta, tb)]) / 2 if ta != tb else gap[(a, b)]
                linked = link[a] is not None and link[a] == link[b]
                if g <= GROUP_GAP or (linked and g <= LINK_GAP_TOL):
                    for x, y in {(a, b), (ta, tb)}:
                        if frozenset((x, y)) in seen:
                            continue
                        seen.add(frozenset((x, y)))
                        self.contacts.append((x, y, g))
                        for u, v in ((x, y), (y, x)):
                            self.prov[u].setdefault('drawn_contacts', {})[v] = A.r2(gap[(x, y)], 3)

    def shift(self, x, d):
        """Move area x by d and its 180-degree twin by -d (symmetry kept)."""
        y = self.twin[x]
        self.pose[x] = compose_shift(self.pose[x], d)
        self.contact_moves[x] = A.add(self.contact_moves.get(x, (0.0, 0.0)), d)
        if y != x:
            self.pose[y] = compose_shift(self.pose[y], (-d[0], -d[1]))
            self.contact_moves[y] = A.add(self.contact_moves.get(y, (0.0, 0.0)), (-d[0], -d[1]))

    def restore_contacts(self):
        """Each drawn contact back to its drawn gap (touching: 0): the two pieces move half the error each along the
        separating direction (a piece that is its own twin cannot move: the other takes all of it). Repeated, since a
        piece can touch several others."""
        for it in range(30):
            worst = 0.0
            for a, b, g0 in self.contacts:
                target = 0.0 if g0 <= CONTACT_TOL else g0
                cur, n = signed_gap(self.area_poly(a), self.area_poly(b))
                err = cur - target
                if abs(err) < 0.005:
                    continue
                worst = max(worst, abs(err))
                fa, fb = self.twin[a] == a, self.twin[b] == b
                if self.twin[a] == b:
                    self.shift(a, A.mul(n, err / 2))
                elif fa and fb:
                    continue
                elif fa:
                    self.shift(b, A.mul(n, -err))
                elif fb:
                    self.shift(a, A.mul(n, err))
                else:
                    self.shift(a, A.mul(n, err / 2))
                    self.shift(b, A.mul(n, -err / 2))
            if worst < 0.005:
                break
        for a, b, g0 in self.contacts:
            target = 0.0 if g0 <= CONTACT_TOL else g0
            cur, _ = signed_gap(self.area_poly(a), self.area_poly(b))
            if abs(cur - target) > 0.02:
                self.notes.append('%s and %s are drawn %.2f" apart but stay %.2f" apart (their twins pull the other way)'
                                  % (a, b, g0, cur))
            for x, y in ((a, b), (b, a)):
                self.prov[x].setdefault('contact_gap_now', {})[y] = A.r2(cur, 3)

    def move_group(self, members, th, c, t):
        """Turn the members by th about c, then shift them by t."""
        for x in members:
            ph, tx, ty = self.pose[x]
            now = (self.cen[x][0] + tx, self.cen[x][1] + ty)
            nc = A.add(A.rot(now, th, c), t)
            self.pose[x] = (ph + th, nc[0] - self.cen[x][0], nc[1] - self.cen[x][1])

    def guide_targets(self, res):
        """The printed board-edge labels: (piece, axis, data point, the value the label gives that point, label)."""
        out = []
        for g in res['guides']:
            if g.get('touches') != 'footprint' or g.get('data_value') is None or not isinstance(g.get('data_piece'), str):
                continue
            m = re.match(r'board edge ([xy])=([\d.]+)', g.get('from', ''))
            if not m:
                continue
            axis, edge = m.group(1), float(m.group(2))
            k = 0 if axis == 'x' else 1
            P = tuple(g['data_point'])
            target = edge + (1.0 if P[k] >= edge else -1.0) * g['label_value']
            out.append((g['data_piece'], k, P, target, '%s %s' % (g['label'], g.get('from'))))
        return out

    # ---- 5b. the printed labels win (pieces drawn touching stay touching)
    def contact_rows(self, a, b):
        """Where a and b touch, as (piece, point on it, other piece, point on that, the other's outward normal there):
        the gap along that normal must not change, while sliding along the contact stays free. Edges of the two that
        are parallel (within 10 deg) and within 0.3" give the two ends of their common stretch; a corner of one on an
        edge of the other (not parallel) gives that corner."""
        PA, PB = self.area_poly(a), self.area_poly(b)
        out = []

        def outward(P, p, q):
            sgn = 1.0 if A.poly_area(P) > 0 else -1.0
            e = A.unit(A.sub(q, p))
            return (e[1] * sgn, -e[0] * sgn)     # y down: for a positive signed area the outside of p->q is its left
        for X, Y, PX, PY in ((a, b, PA, PB), (b, a, PB, PA)):
            for r, s in A.poly_edges(PY):
                L = A.dist(r, s)
                if L < 1e-9:
                    continue
                u = A.unit(A.sub(s, r))
                n = outward(PY, r, s)
                for p, q in A.poly_edges(PX):
                    if A.dist(p, q) < 1e-9 or seg_seg((p, q), (r, s)) > 0.3:
                        continue
                    if abs(A.cross(A.unit(A.sub(q, p)), u)) > math.sin(math.radians(10)):
                        continue
                    tp, tq = A.dot(A.sub(p, r), u), A.dot(A.sub(q, r), u)
                    lo, hi = max(min(tp, tq), 0.0), min(max(tp, tq), L)
                    if hi - lo < 0.05 or X > Y:     # (each parallel pair once: from the piece whose id sorts first)
                        continue
                    for t in (lo, hi):
                        qy = A.add(r, A.mul(u, t))
                        # the point of edge p-q across from it
                        d = A.sub(q, p)
                        w = A.dot(A.sub(qy, p), d) / A.dot(d, d)
                        px = A.add(p, A.mul(d, w))
                        out.append((X, px, Y, qy, n))
        if out:
            return out
        for X, Y, PX, PY in ((a, b, PA, PB), (b, a, PB, PA)):
            for v in PX:
                for r, s in A.poly_edges(PY):
                    d = A.sub(s, r)
                    t = A.dot(A.sub(v, r), d) / max(A.dot(d, d), 1e-12)
                    if not 0.02 < t < 0.98:
                        continue
                    c = A.add(r, A.mul(d, t))
                    if A.dist(v, c) <= 0.3:
                        out.append((X, v, Y, c, outward(PY, r, s)))
        if out:
            return out
        # corner to corner (drawn end to end): the two nearest points are held where they are, along both axes
        best = None
        for X, Y, PX, PY in ((a, b, PA, PB), (b, a, PB, PA)):
            for v in PX:
                for r, s in A.poly_edges(PY):
                    c = closest_on_seg(v, r, s)
                    if best is None or A.dist(v, c) < best[0]:
                        best = (A.dist(v, c), X, v, Y, c)
        if best and best[0] <= 0.3:
            _, X, v, Y, c = best
            out = [(X, v, Y, c, (1.0, 0.0)), (X, v, Y, c, (0.0, 1.0))]
        return out

    def solve_labels(self, labs, extra_pairs):
        """One linearised least-squares step over every area: unknowns (turn, shift) per 180-degree twin pair (the twin
        turns the same and shifts the opposite way; a piece that is its own twin only turns). Rows: each printed
        label (weight 1), each drawn contact and each pair that must not overlap more than drawn (weight 10: the gap
        along the contact's normal is the drawn gap - touching: 0), and a tiny pull to no move (turns only where labels
        need them)."""
        ids = [a['id'] for a in self.areas]
        rep = {}
        for x in ids:
            y = self.twin[x]
            rep[x] = (x, 1.0) if x <= y else (y, -1.0)
            if x == y:
                rep[x] = (x, 0.0)
        cen = {x: A.poly_centroid(self.area_poly(x)) for x in ids}
        cols = []
        for x in sorted({r for r, _ in rep.values()}):
            if x not in self.no_turn:
                cols.append((x, 'th'))
            if self.twin[x] != x:
                cols += [(x, 'tx'), (x, 'ty')]
        ci = {c: i for i, c in enumerate(cols)}
        n = len(cols)

        def coef(x, P, k):
            """d(P_k) / d(unknowns) for point P of area x along axis k."""
            r, s = rep[x]
            row = [0.0] * n
            if (r, 'th') in ci:
                v = A.sub(P, cen[x])
                row[ci[(r, 'th')]] += (-v[1], v[0])[k]
            if s != 0.0:
                row[ci[(r, 'tx' if k == 0 else 'ty')]] += s
            return row
        M, b = [], []
        for (pid, k, P, t, lab) in labs:
            if pid not in rep:
                continue
            M.append(coef(pid, P, k))
            b.append(t - P[k])
        WC = 10.0
        for a, bb, target in [(a, b0, 0.0 if g0 <= CONTACT_TOL else g0) for a, b0, g0 in self.contacts] + \
                [(a, b0, 0.0) for a, b0 in extra_pairs]:
            rows = self.contact_rows(a, bb)
            corner = len(rows) == 2 and rows[0][4] == (1.0, 0.0) and rows[1][4] == (0.0, 1.0)
            for X, v, Y, q, nn in rows:
                rv = [nn[0] * c0 + nn[1] * c1 for c0, c1 in zip(coef(X, v, 0), coef(X, v, 1))]
                rq = [nn[0] * c0 + nn[1] * c1 for c0, c1 in zip(coef(Y, q, 0), coef(Y, q, 1))]
                M.append([WC * (p - q2) for p, q2 in zip(rv, rq)])
                # the gap there (along the other's outward normal) back to the drawn gap: drift does not build up
                # (corner to corner: the corners back together when drawn touching, else held as they are)
                now = A.dot(A.sub(v, q), nn)
                b.append(WC * (((0.0 if target == 0.0 else now) if corner else target) - now))
        for (x, kind), i in ci.items():
            row = [0.0] * n
            row[i] = 0.05 if kind == 'th' else 1e-3
            M.append(row)
            b.append(0.0)
        sol = lstsq_n(M, b)
        if sol is None:
            return None
        return {c: sol[i] for c, i in ci.items()}, rep, cen

    def apply_solution(self, x, rep, cen, s=1.0):
        for a in self.areas:
            aid = a['id']
            r, sg = rep[aid]
            th = x.get((r, 'th'), 0.0) * s
            t = (x.get((r, 'tx'), 0.0) * sg * s, x.get((r, 'ty'), 0.0) * sg * s)
            self.move_group([aid], th, cen[aid], t)

    def group_labels(self):
        """Every printed N" label from a board edge to a footprint is applied: the pieces move (and turn, at most
        LABEL_TURN_MAX in all, where two labels on one axis need it; a piece exactly square to the table is not turned)
        so the labelled corners are where the labels say - while every pair the card draws touching keeps its gap
        along the contact (a label may slide a piece along its neighbour, or push the neighbour with it) and no piece
        is pushed deeper into another than the card draws it. All of it is one least-squares solve per step (exact
        where the card's labels and its drawn contacts agree, which is nearly everywhere); what is not met is recorded
        per piece (label_not_met)."""
        self.drawn_depths()
        start = {a['id']: self.area_poly(a['id']) for a in self.areas}
        start_pose = {a['id']: self.pose[a['id']] for a in self.areas}
        self.no_turn = {a['id'] for a in self.areas if abs(off_square(self.area_poly(a['id']))) < 1e-6}
        extra = set()
        turned = {}
        for it in range(16):
            res, ctx = self.audit()
            labs = self.guide_targets(res)
            out = self.solve_labels(labs, extra)
            if out is None:
                break
            x, rep, cen = out
            # turns beyond the limit: not that piece (solved again without its turn)
            over = [r for (r, k), v in x.items() if k == 'th' and abs(math.degrees(v) + turned.get(r, 0.0)) > LABEL_TURN_MAX]
            if over:
                for r in over:
                    self.no_turn.add(r)
                    self.note('the labels (with the contacts) would turn %s more than %.1f deg from its drawn angle: '
                              'kept at that angle' % (r, LABEL_TURN_MAX))
                continue
            before = {a['id']: self.pose[a['id']] for a in self.areas}
            self.apply_solution(x, rep, cen)
            # no piece pushed deeper into another than the card draws it: that pair is held at touching (and solved again)
            ids = [a['id'] for a in self.areas]
            new = set()
            for i, p in enumerate(ids):
                for q in ids[i + 1:]:
                    if (p, q) in extra or any({p, q} == {c0, c1} for c0, c1, _ in self.contacts):
                        continue
                    if sat_depth(self.area_poly(p), self.area_poly(q)) > self.depth_allowed(p, q):
                        new.add((p, q))
            if new:
                for a in self.areas:
                    self.pose[a['id']] = before[a['id']]
                for p, q in new:
                    extra.add((p, q))
                    self.note('the labels would push %s into %s, which the card draws apart: they are held touching'
                              % (p, q))
                continue
            for r, k in x:
                if k == 'th':
                    turned[r] = turned.get(r, 0.0) + math.degrees(x[(r, k)])
            moved = max([abs(v) * (10 if k == 'th' else 1) for (r, k), v in x.items()] or [0.0])
            if moved < 0.005:
                break
        self.extra_pairs = extra
        for a in self.areas:
            aid = a['id']
            c0, c1 = A.poly_centroid(start[aid]), A.poly_centroid(self.area_poly(aid))
            d = A.sub(c1, c0)
            dth = math.degrees(self.pose[aid][0] - start_pose[aid][0])
            if A.norm(d) > 0.001:
                self.prov[aid]['label_shift'] = [A.r2(d[0], 3), A.r2(d[1], 3)]
            if abs(dth) > 1e-3:
                self.prov[aid]['label_turn_deg'] = A.r2(dth, 3)
        res, ctx = self.audit()
        for (pid, k, P, t, lab) in self.guide_targets(res):
            if abs(P[k] - t) > 0.02:
                self.prov[pid].setdefault('label_not_met', []).append({'label': lab, 'data': A.r2(P[k], 3),
                                                                       'wants': A.r2(t, 3), 'off': A.r2(P[k] - t, 3)})
        return res, ctx

    # ---- 6. objectives
    def objectives(self, res, ctx):
        lay = self.built()
        base_objs = self.lay.get('objectives', [])
        icons = ctx['icons']
        red_player = (res.get('zones') or {}).get('red_is_player')
        cen = {p['id']: A.poly_centroid([tuple(v) for v in p['poly']]) for p in lay['pieces'] if p['cls'] == 'area'}
        out, prov = [], {}
        for role in ('home', 'expansion', 'central'):
            di = [o for o in base_objs if o['role'] == role]
            pi = [ic for ic in icons if ic['role'] == role]
            pos = [A.mul(tuple(map(sum, zip(*[cen[h] for h in o['host'] if h in cen]))), 1.0 / max(1, len([h for h in o['host'] if h in cen])))
                   if any(h in cen for h in o['host']) else (o['x'], o['y']) for o in di]
            if role == 'home' and red_player in (1, 2):
                def hc(i, j):
                    want = 'red' if di[i].get('zone') == 'player%d' % red_player else 'blue'
                    return (0 if pi[j]['colour'] == want else 1000) + A.dist(pos[i], pi[j]['c'])
            else:
                hc = lambda i, j: A.dist(pos[i], pi[j]['c'])
            pairs = dict(A.assign(len(di), len(pi), hc, 1e6))
            for i, o in enumerate(di):
                j = pairs.get(i)
                q = dict(o)
                if j is None:
                    q['_pending'] = True
                    out.append(q)
                    continue
                ic = pi[j]
                hosts = icon_card_hosts(ic, ctx)
                why = 'card icon at %s marks %s' % (A.rp(ic['c']), hosts)
                if role == 'central' and len(o['host']) == 2 and len(hosts) == 1:
                    # one centre objective on a linked pair: the pair is one terrain area (both halves host it)
                    linkv = next((p.get('link') for p in lay['pieces'] if p['id'] == hosts[0]), None)
                    mates = sorted(p['id'] for p in lay['pieces'] if linkv and p.get('link') == linkv and p['cls'] == 'area')
                    if len(mates) == 2:
                        hosts = mates
                        why += ', linked with its other half (one area)'
                if not hosts:
                    raise SystemExit('%s: %s icon at %s marks no footprint' % (self.id, o['id'], A.rp(ic['c'])))
                q['host'] = hosts
                prov[o['id']] = {'icon': A.rp(ic['c']), 'colour': ic.get('colour'), 'host_from': why,
                                 'data_host_was': o['host']}
                out.append(q)
        # objectives the card shows no icon for (page 44: one expansion diamond of two): the 180-degree twin
        for q in out:
            if not q.pop('_pending', False):
                continue
            mate = next((o for o in out if o is not q and o['role'] == q['role'] and not o.get('_pending')), None)
            if mate is None:
                raise SystemExit('%s: %s has no icon and no twin objective' % (self.id, q['id']))
            q['host'] = sorted(self.twin[h] for h in mate['host'])
            prov[q['id']] = {'icon': None, 'host_from': 'no icon on the card: the 180-degree twin of %s\'s host %s'
                             % (mate['id'], mate['host']), 'data_host_was': [o for o in base_objs if o['id'] == q['id']][0]['host']}
            self.notes.append('%s: the card shows no icon; placed on the 180-degree twin of %s' % (q['id'], mate['id']))
        for q in out:
            cs = [cen[h] for h in q['host']]
            q['x'] = rnd(sum(c[0] for c in cs) / len(cs))
            q['y'] = rnd(sum(c[1] for c in cs) / len(cs))
            if prov[q['id']]['data_host_was'] == q['host']:
                prov[q['id']]['host_unchanged'] = True
        # keep the data's order
        order = {o['id']: i for i, o in enumerate(base_objs)}
        out.sort(key=lambda o: order[o['id']])
        return out, prov

    # ---- 7. links
    @staticmethod
    def gap(P, Q):
        P, Q = [tuple(v) for v in P], [tuple(v) for v in Q]
        if overlap(P, Q) > 1e-6:
            return 0.0
        return min(min(A.poly_boundary_dist(v, Q) for v in P), min(A.poly_boundary_dist(v, P) for v in Q))

    def fix_links(self, lay):
        """A link joins pieces into one terrain area. Pieces the card draws apart are unlinked; a single centre
        objective whose icon marks two touching unlinked pieces links them (the data's convention for a centre pair:
        one area, one objective, both pieces its host)."""
        area = {p['id']: p for p in lay['pieces'] if p['cls'] == 'area'}
        self.link_new = {}
        groups = {}
        for p in area.values():
            if p.get('link'):
                groups.setdefault(p['link'], []).append(p['id'])
        freed = []
        for k, ids in sorted(groups.items()):
            far = [(a, b, self.gap(area[a]['poly'], area[b]['poly'])) for i, a in enumerate(ids) for b in ids[i + 1:]]
            if len(ids) == 2 and far[0][2] > LINK_GAP_TOL:
                for a in ids:
                    self.link_new[a] = None
                    self.prov[a]['link_fixed'] = {'data': k, 'now': None,
                                                  'why': 'the card draws %s and %s %.2f" apart: not one area' % (ids[0], ids[1], far[0][2])}
                freed.append(k)
                self.notes.append('link %r removed: %s and %s are %.2f" apart on the card' % (k, ids[0], ids[1], far[0][2]))
            elif len(ids) > 2:
                # the data gives both 180-degree twin clusters the same key (pre-existing, not a geometry question):
                # only report a member that touches no other member
                for a in ids:
                    g = min(self.gap(area[a]['poly'], area[b]['poly']) for b in ids if b != a)
                    if g > LINK_GAP_TOL:
                        self.notes.append('link %r: %s touches no other piece of its link group (%.2f")' % (k, a, g))
        for o in lay['objectives']:
            if o['role'] != 'central' or len(o['host']) != 2:
                continue
            a, b = o['host']
            la = self.link_new.get(a, area[a].get('link'))
            lb = self.link_new.get(b, area[b].get('link'))
            if la and la == lb:
                continue
            g = self.gap(area[a]['poly'], area[b]['poly'])
            if g > LINK_GAP_TOL or la or lb:
                self.notes.append('%s hosted by %s and %s (%.2f" apart, links %s/%s): not linked' % (o['id'], a, b, g, la, lb))
                continue
            k = freed.pop(0) if freed else 'Center'
            for x in (a, b):
                self.link_new[x] = k
                self.prov[x]['link_fixed'] = {'data': area[x].get('link'), 'now': k,
                                              'why': 'the card\'s centre objective icon marks %s and %s, drawn touching (%.2f"): one area' % (a, b, g)}
            self.notes.append('link %r set on %s + %s: the centre objective\'s pair on the card' % (k, a, b))
        for pid, k in self.link_new.items():
            next(p for p in lay['pieces'] if p['id'] == pid)['link'] = k

    # ---- 3b. every feature from the card's art
    def place_walls(self, calib, kind_tpl):
        """Every feature (ruin walls, generators, pipes, ...) is placed where the card draws it: the card's feature
        images are paired with the data's features (one to one, nearest first, a piece only with art of its own piece:
        a left-hand ruin may be drawn with the right-hand art and keeps its id - /terrain/ names a wall by its drawn
        outline), and each takes the outline its image's calibration gives, as drawn relative to the drawn footprint
        under it (its new parent), then moves with that footprint's final pose. Art the data has no piece for is
        added (pages 16, 22, 29: 4 walls each); a data piece only art of another piece can take is replaced by that
        piece (new id, the kind the card draws). A data feature with no card art at all keeps its template place. The
        features are then averaged with their 180-degree twins (exact symmetry)."""
        area_ids = [a['id'] for a in self.areas]

        def drawn(h):
            return apply_pose(self.poly0[h], self.pose_fit[h], self.cen[h])

        D = {h: drawn(h) for h in area_ids}
        feats = [f for f in self.feats]
        arts = []
        for im in self.images:
            k = ART_KIND.get(im['xref'])
            if k is None:
                continue
            c = calib.get(im['xref'])
            cand = [img_board(im, uv) for uv in c['loc']] if c else None
            cc = A.poly_centroid(cand) if cand else im['c']
            # the drawn footprint under it: the most overlap (a wall across two touching areas stands on the larger part)
            if cand:
                ov = [(overlap(cand, D[h]), h) for h in area_ids]
                o, h = max(ov)
                if o < 1e-6:
                    h = min(area_ids, key=lambda a: A.poly_boundary_dist(cc, D[a]))
            else:
                inside = [h for h in area_ids if A.in_poly(cc, D[h])]
                h = inside[0] if inside else min(area_ids, key=lambda a: A.poly_boundary_dist(cc, D[a]))
            arts.append({'im': im, 'kind': k, 'cand': cand, 'c': cc, 'host': h})
        fpos = {}
        for f in feats:
            h = self.host[f['id']]
            fpos[f['id']] = A.poly_centroid(apply_pose(self.poly0[f['id']], self.pose_fit[h], self.cen[h]))

        def cost(i, j):
            fk, ak = kind_of(feats[i]['id']), arts[j]['kind']
            if fk == ak:
                pen = 0.0
            elif kind_class(fk) == kind_class(ak):
                pen = 1.0                    # the other hand of the same piece
            elif fk.startswith('corner-') and ak.startswith('corner-'):
                pen = 200.0                  # another ruin piece: only when the counts leave no other way
            else:
                return 1e6
            return A.dist(fpos[feats[i]['id']], arts[j]['c']) + pen
        pairs = dict(A.assign(len(feats), len(arts), cost, 1e5))
        nums = [int(m.group(1)) for p in self.pieces for m in [re.search(r'-(\d+)$', p['id'])] if m]
        nxt = max(nums) + 1
        self.removed = getattr(self, 'removed', [])
        placed = {}

        def put(fid, art, why):
            h = art['host']
            fit = rigid_onto(self.poly0[fid], art['cand'])
            P = fit[0]
            # as drawn on the card relative to the drawn footprint; then it moves with the footprint like the rest
            self.poly0[fid] = [A.rot(A.sub(v, (self.pose_fit[h][1], self.pose_fit[h][2])), -self.pose_fit[h][0], self.cen[h]) for v in P]
            was = self.host[fid]
            self.host[fid] = h
            im = art['im']
            c = calib[im['xref']]
            pr = {'image_xref': im['xref'], 'image_centre': A.rp(im['c']),
                  'calibrated_from': '%d of %d samples of this image agree' % (c['n'], c['of']),
                  'moved_in': A.r2(A.dist(fpos.get(fid, A.poly_centroid(P)), A.poly_centroid(P))), 'why': why,
                  'art_poly': rpoly(P, 3)}
            if art['kind'] != kind_of(fid):
                pr['drawn_as'] = art['kind']
            if fit[2]:
                pr['mirror_image_of_data_outline'] = True
            if was != h:
                pr['host_was'] = was
            self.prov[fid]['placed_from_art'] = pr
            placed[fid] = art

        def new_piece(kind, art, why):
            nonlocal nxt
            t = kind_tpl[kind]
            fid = '%s-%d' % (kind, nxt)
            nxt += 1
            self.pieces.append({'id': fid, 'cls': t['cls'], 'cat': t['cat'], 'parent': art['host'], 'link': None,
                                'h': t['h'], 'height': t['height'], 'traits': list(t['traits']),
                                'poly': [list(v) for v in TEMPLATE_POLY[kind]]})
            self.poly0[fid] = list(TEMPLATE_POLY[kind])
            self.host[fid] = art['host']
            self.prov[fid] = {'added': why}
            self.added.append(fid)
            put(fid, art, why)
            return fid

        used = set()
        for i, f in enumerate(feats):
            fid = f['id']
            j = pairs.get(i)
            if j is None:
                self.notes.append('%s: the card draws no art for it; kept where the data has it on %s' % (fid, self.host[fid]))
                self.prov[fid]['no_card_art'] = True
                continue
            used.add(j)
            art = arts[j]
            if art['cand'] is None:
                self.notes.append('%s: its card art (image %s at %s) has no calibration; kept where the data has it'
                                  % (fid, art['im']['xref'], A.rp(art['im']['c'])))
                self.prov[fid]['art_not_calibrated'] = art['im']['xref']
                continue
            if kind_class(kind_of(fid)) != kind_class(art['kind']):
                # the data has another piece here: replaced by the piece the card draws
                why = 'the card draws a %s (image %s at %s) where the data has %s' % (art['kind'], art['im']['xref'], A.rp(art['im']['c']), fid)
                nid = new_piece(art['kind'], art, why)
                self.removed.append({'id': fid, 'replaced_by': nid, 'why': why})
                self.notes.append('%s replaced by %s: %s' % (fid, nid, why))
                continue
            put(fid, art, 'the card\'s art')
        for j, art in enumerate(arts):
            if j in used:
                continue
            if art['cand'] is None:
                self.notes.append('card art image %s at %s has no data piece and no calibration: not added' % (art['im']['xref'], A.rp(art['im']['c'])))
                continue
            why = 'the card draws a %s (image %s at %s) that the data lacks' % (art['kind'], art['im']['xref'], A.rp(art['im']['c']))
            nid = new_piece(art['kind'], art, why)
            self.notes.append('%s added: %s' % (nid, why))
        gone = {r['id'] for r in self.removed}
        self.pieces = [p for p in self.pieces if p['id'] not in gone]
        # exact symmetry: every feature averaged with its 180-degree twin (the same piece on the twin footprint)
        fin = {}
        for f in self.feats:
            fid = f['id']
            h = self.host[fid]
            fin[fid] = apply_pose(self.poly0[fid], self.pose[h], self.cen[h])
        ids = list(fin)
        fc = {x: A.poly_centroid(fin[x]) for x in ids}
        cl = {x: kind_class(kind_of(x)) for x in ids}
        tw = dict(A.assign(len(ids), len(ids), lambda i, j: A.dist(r180(fc[ids[i]]), fc[ids[j]]) + (0 if cl[ids[i]] == cl[ids[j]] else 1000), 50.0))
        done = set()
        for i, j in tw.items():
            a, b = ids[i], ids[j]
            if a in done:
                continue
            if tw.get(j) != i or cl[a] != cl[b] or a == b:
                self.notes.append('%s has no 180-degree twin feature: not averaged' % a)
                continue
            PA, PB0 = fin[a], fin[b]
            Q = [r180(v) for v in PA]
            n = len(PB0)
            if len(Q) != n:
                self.notes.append('%s / %s differ in shape: not averaged' % (a, b))
                continue
            # vertex correspondence: any start, either winding (a rectangle placed from a mirrored image runs the other way)
            gap, sh, rev = min((max(A.dist(Q[(k + s0) % n], (PB0[::-1] if rv else PB0)[k]) for k in range(n)), s0, rv)
                               for s0 in range(n) for rv in (False, True))
            PB = PB0[::-1] if rev else PB0
            if gap > TWIN_TOL:
                self.notes.append('%s / %s are %.2f" out of symmetry: not averaged' % (a, b, gap))
                continue
            avgB = [A.mul(A.add(Q[(k + sh) % n], PB[k]), 0.5) for k in range(n)]
            el = lambda P: [A.dist(P[k], P[(k + 1) % len(P)]) for k in range(len(P))]
            if max(abs(u - v) for u, v in zip(el(avgB), el(PB))) > 0.02:
                # the card draws the two turned differently (e.g. both barricades' prongs toward the same board edge):
                # their average is not the piece (it can fold flat). The first keeps its drawn turn, centred on the
                # pair's average place; its twin is its exact 180-degree turn
                d = A.mul(A.sub(r180(fc[b]), fc[a]), 0.5)
                avgA = [A.add(v, d) for v in PA]
                avgB = [r180(v) for v in avgA]
                self.notes.append('%s / %s are drawn turned differently (not 180 deg apart): %s keeps its drawn turn, '
                                  '%s is its 180-degree twin' % (a, b, a, b))
                for x in (a, b):
                    self.prov[x]['twin_turn_differs'] = {'kept_turn_of': a}
                rev = False
            else:
                avgA = [None] * n
                for k in range(n):
                    avgA[(k + sh) % n] = r180(avgB[k])
            if rev:
                avgB = avgB[::-1]
            self.feat_final[a], self.feat_final[b] = avgA, avgB
            for x, y in ((a, b), (b, a)):
                self.prov[x]['twin'] = y
                self.prov[x]['twin_gap_in'] = A.r2(gap, 3)
            done |= {a, b}
        # a wall stands on its footprint: the card's art (and the twin average) can leave a corner of a template up to
        # ~0.4" over the edge (a 2" tiny corner drawn with 1.7" art); such a piece is slid onto the areas under it, the
        # least distance that does it (its twin the same way). Catwalks overhang their short line by design.
        areas_now = {h: self.area_poly(h) for h in area_ids}
        for f in self.feats:
            fid = f['id']
            if kind_of(fid) == 'catwalk':
                continue
            h = self.host[fid]
            P = self.feat_final.get(fid) or apply_pose(self.poly0[fid], self.pose[h], self.cen[h])
            under = [a for a in area_ids if a == h or overlap(P, areas_now[a]) > 1e-6]
            total = (0.0, 0.0)
            for _ in range(6):
                worst = None
                for v in P:
                    if any(A.in_poly(v, areas_now[a]) for a in under):
                        continue
                    d, c = min((A.poly_boundary_dist(v, areas_now[a]), a) for a in under)
                    if d > 0.005 and (worst is None or d > worst[0]):
                        q = min((closest_on_seg(v, e0, e1) for e0, e1 in A.poly_edges(areas_now[c])), key=lambda z: A.dist(z, v))
                        worst = (d, A.sub(q, v))
                if worst is None:
                    break
                mv = A.mul(A.unit(worst[1]), worst[0] + 0.002)
                P = [A.add(v, mv) for v in P]
                total = A.add(total, mv)
            if A.norm(total) > 1e-6:
                self.feat_final[fid] = P
                self.prov[fid]['slid_onto_area'] = A.rp(total, 3)
        # each area as the card draws it, in its final vertex order: with a feature's art_poly, where the feature stands
        # relative to its footprint on the card (the wall-vs-art check in server/tests/terrain-pdf-layouts.test.mjs)
        for h in area_ids:
            self.prov[h]['drawn_poly'] = rpoly(drawn(h), 3)
        lay2 = self.built()
        lay2['objectives'] = self.lay_out['objectives']
        for p in lay2['pieces']:
            if p['id'] in getattr(self, 'link_new', {}):
                p['link'] = self.link_new[p['id']]
        self.lay_out = lay2
        return placed

    def run(self):
        orphans = self.place_features()
        self.fit()
        self.add_missing(orphans)
        self.turn_by_art()
        self.symmetrise()
        # how far each area is from its drawn outline before the labels are applied (the audit's own measures), so
        # a remaining flag can be attributed: to the labels, or to the card drawing a piece out of symmetry
        pre, _ = self.audit()
        for e in pre['footprints']:
            if e.get('matched'):
                self.prov[e['id']]['err_before_labels'] = {
                    'corner': max(e.get('max_corner_err_in') or 0, e.get('max_edge_corner_err_in') or 0),
                    'rotation_deg': e.get('rotation_err_deg'), 'flagged': e.get('flagged')}
        self.find_contacts()
        self.restore_contacts()
        for x, d in self.contact_moves.items():
            if A.norm(d) > 0.005:
                self.prov[x]['contact_shift'] = A.rp(d, 3)
        res, ctx = self.group_labels()
        for a, b, g0 in self.contacts:
            cur, _ = signed_gap(self.area_poly(a), self.area_poly(b))
            for x, y in ((a, b), (b, a)):
                self.prov[x].setdefault('contact_gap_final', {})[y] = A.r2(cur, 3)
        objs, oprov = self.objectives(res, ctx)
        lay = self.built()
        lay['objectives'] = objs
        self.fix_links(lay)
        # per-piece label provenance from the final audit
        for g in res['guides']:
            pid = g.get('data_piece')
            for aid in ([pid] if isinstance(pid, str) else pid or []):
                if aid in self.prov and g.get('data_value') is not None:
                    self.prov[aid].setdefault('labels', []).append(
                        {'label': g['label'], 'from': g.get('from'), 'to': g.get('to'), 'drawn': g.get('drawn_value'),
                         'data': g['data_value']})
        self.lay_out = lay
        self.oprov = oprov
        self.res_final = res
        return lay


# ------------------------------------------------------------------------------------------------ output
def piece_record(p, base_p):
    r = {'poly': p['poly']}
    if base_p is None or p.get('parent') != base_p.get('parent'):
        r['parent'] = p.get('parent')
    if base_p is not None and p.get('link') != base_p.get('link'):
        r['link'] = p.get('link')
    return r


def dump(out, path):
    """JSON, one line per piece / objective / provenance entry, so a review reads one line per change."""
    L = ['{']
    L.append('"_comment": %s,' % json.dumps(out['_comment']))
    L.append('"source": %s,' % json.dumps(out['source']))
    L.append('"layouts": {')
    lids = list(out['layouts'])
    for n, lid in enumerate(lids):
        e = out['layouts'][lid]
        L.append(' %s: {' % json.dumps(lid))
        L.append('  "page": %d, "card": %s,' % (e['page'], json.dumps(e['card'])))
        L.append('  "pieces": {')
        ks = list(e['pieces'])
        for i, k in enumerate(ks):
            L.append('   %s: %s%s' % (json.dumps(k), json.dumps(e['pieces'][k], separators=(',', ':')), ',' if i < len(ks) - 1 else ''))
        L.append('  },')
        L.append('  "added": [%s],' % ','.join('\n   ' + json.dumps(a, separators=(',', ':')) for a in e['added']))
        L.append('  "removed": [%s],' % ','.join('\n   ' + json.dumps(a, separators=(',', ':')) for a in e['removed']))
        L.append('  "objectives": [%s\n  ],' % ','.join('\n   ' + json.dumps(o, separators=(',', ':')) for o in e['objectives']))
        L.append('  "label_vs_drawing": [%s],' % ','.join('\n   ' + json.dumps(o, separators=(',', ':')) for o in e['label_vs_drawing']))
        L.append('  "notes": %s,' % json.dumps(e['notes']))
        L.append('  "provenance": {')
        ks = list(e['provenance'])
        for i, k in enumerate(ks):
            L.append('   %s: %s%s' % (json.dumps(k), json.dumps(e['provenance'][k], separators=(',', ':')), ',' if i < len(ks) - 1 else ''))
        L.append('  }')
        L.append(' }%s' % (',' if n < len(lids) - 1 else ''))
    L.append('}')
    L.append('}')
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L) + '\n')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('pdf', help='Event Companion PDF (v1.2), see audit-layouts-vs-pdf.py for the URL')
    ap.add_argument('--base', required=True, help='uncorrected layouts: node server/tools/gen-calc-terrain.mjs --base-json FILE')
    ap.add_argument('--out', default=os.path.join(REPO, 'server', 'tools', 'data', 'terrain-11e-pdf-layouts.json'))
    ap.add_argument('--pages', default='9-53')
    args = ap.parse_args()
    with open(args.pdf, 'rb') as f:
        sha = hashlib.sha256(f.read()).hexdigest()
    doc = A.pymupdf.open(args.pdf)
    base = A.load_data(args.base)
    base_by_id = {L['id']: L for L in base['LAYOUTS']}
    out = {'_comment': 'GENERATED by scripts/40kdc/rebuild-layouts-from-pdf.py from the Warhammer 40,000 Event Companion '
                       'v1.2 layout cards (pages 9-53). The web apps\' corrected geometry for the 45 official 11e layouts: '
                       'server/tools/gen-calc-terrain.mjs applies it on top of 40k/terrain_layouts (the game data is not '
                       'changed). Per layout: every piece\'s polygon (and its parent where that changed), areas the data '
                       'lacked, the objectives, printed labels that disagree with the card\'s own drawing, and the '
                       'provenance of every value. Do not edit by hand: re-run the tool.',
           'source': {'pdf': 'Warhammer 40,000 Event Companion v1.2', 'sha256': sha, 'pages': args.pages,
                      'rebuilt': '2026-12-05', 'tool': 'scripts/40kdc/rebuild-layouts-from-pdf.py'},
           'layouts': {}}
    builds = []
    for pno1 in A.parse_pages(args.pages, doc.page_count):
        pg = A.Page(doc, pno1 - 1)
        art = wall_art(pg)
        R = Layout(pg, base, art)
        R.images = images(pg)
        R.run()
        builds.append((pno1, R))
    calib = calibrate([R for _, R in builds])
    for xref, c in sorted(calib.items()):
        log('art calibration image %-5s %-28s %d of %d samples agree (template residual %s")' % (xref, c['kind'], c['n'], c['of'], c['template_residual']))
    kind_tpl = {}
    for L in base['LAYOUTS']:
        for p in L['pieces']:
            if p['cls'] != 'area':
                kind_tpl.setdefault(kind_of(p['id']), p)
    for pno1, R in builds:
        placed = R.place_walls(calib, kind_tpl)
        lay = R.lay_out
        log('p%-3d %s: %d features placed from the card\'s art' % (pno1, R.id, len(placed)))
        bl = base_by_id[R.id]
        bp = {p['id']: p for p in bl['pieces']}
        pieces = {p['id']: piece_record(p, bp[p['id']]) for p in lay['pieces'] if p['id'] in bp}
        added = [p for p in lay['pieces'] if p['id'] not in bp]
        # labels whose card drawing disagrees with the printed value (> 0.25"): the label was applied
        lvd = []
        for g in R.res_final['guides']:
            if g.get('drawn_value') is None or g.get('data_value') is None:
                continue
            if abs(g['drawn_value'] - g['label_value']) > A.GUIDE_TOL:
                lvd.append({'label': g['label'], 'from': g.get('from'), 'piece': g.get('data_piece'),
                            'drawn': g['drawn_value'], 'data': g['data_value']})
        prov = {k: v for k, v in R.prov.items() if v}
        for k, v in R.oprov.items():
            prov['objective:' + k] = v
        hdr = R.res0
        out['layouts'][R.id] = {
            'page': pno1, 'card': '%s vs %s %s' % (hdr['pdf_matchup'][0], hdr['pdf_matchup'][1], hdr['letter']),
            'pieces': pieces, 'added': added, 'removed': getattr(R, 'removed', []), 'objectives': lay['objectives'], 'label_vs_drawing': lvd,
            'notes': R.notes, 'provenance': prov}
        fl = [e for e in R.res_final['footprints'] if e.get('flagged')]
        gl = [g for g in R.res_final['guides'] if g.get('flagged')]
        log('p%-3d %-40s areas %2d (+%d) flagged-fp %d flagged-labels %d label-vs-drawing %d notes %d' % (
            pno1, R.id, len([p for p in lay['pieces'] if p['cls'] == 'area']), len(added), len(fl), len(gl), len(lvd), len(R.notes)))
        for n in R.notes:
            log('      note: ' + n)
        for e in fl:
            log('      flagged %s: %s (label shift %s)' % (e['id'], '; '.join(e['reasons']), R.prov.get(e['id'], {}).get('label_shift')))
        for g in gl:
            log('      label %s %s -> %s: data %s' % (g['label'], g.get('from'), g.get('data_piece'), g.get('data_value')))
    dump(out, args.out)
    log('wrote %s (%d layouts)' % (args.out, len(out['layouts'])))


if __name__ == '__main__':
    main()
