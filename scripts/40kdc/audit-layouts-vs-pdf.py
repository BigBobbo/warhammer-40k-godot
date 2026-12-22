#!/usr/bin/env python3
"""Audit the app's 45 official 11th-edition terrain layouts against the Games Workshop PDF.

Source of truth: "Warhammer 40,000 Event Companion" (Games Workshop). v1.2 (August 2026) holds the 45 layout
cards on pages 9-53; v1.3 (October 2026) says "LAYOUTS UPDATED: None", so v1.2's cards are current.

  Get the PDF (do NOT commit it):
    curl -L -o /tmp/ec.pdf \\
      https://assets.warhammer-community.com/eng_wh40k_event_companion-pl87i44rzn-a7ieny8i9x.pdf

  Run (PyMuPDF only, no other dependency):
    python3 -m venv /tmp/ecvenv && /tmp/ecvenv/bin/pip install pymupdf
    /tmp/ecvenv/bin/python -I scripts/40kdc/audit-layouts-vs-pdf.py /tmp/ec.pdf \\
        --json scripts/40kdc/layout-pdf-audit.json --overlays /tmp/layout-overlays

  Options: --data FILE (default web/packages/data/src/terrain-11e.mjs, @w40k/data/terrain-11e since Phase 0 S7; a .json with the same LAYOUTS/DEPLOYMENTS/
  MATCHUPS keys also works, e.g. a newer dataset converted to the app's format), --pages 9-53, --only LAYOUT_ID,
  --explain FILE (default server/tools/data/terrain-11e-pdf-layouts.json when auditing terrain-11e.mjs; 'none' to
  skip): after the 2026-12-05 rebuild, say for every remaining flag whether the rebuild documented it as the card
  contradicting itself (a printed label vs its own drawing, or a piece drawn out of 180-degree symmetry with its
  twin). This only annotates: the flag rule and thresholds are unchanged and flagged items stay flagged.

What it measures, per layout card (one PDF page each):
  * board: the 2.4pt dark border rectangle, detected per page (not hard-coded); x and y scales are kept
    separate (the cards are ~0.3% anisotropic) so the border maps exactly onto 44" x 60" (portrait, origin
    top-left, y down - the app's frame).
  * footprints: the terrain-area outlines are vector paths stroked 0.3pt dark (filled light grey); their
    straight 'l' segments are the footprint edges, their Bezier curves are rubble art overhanging the edge.
    Each data area polygon is paired with one PDF outline (Hungarian assignment on position + shape), then
    rigidly fitted (rotation + translation, point-to-line ICP on that outline's straight segments).
    Reported per footprint: max corner error (|fit(v) - v| over the data corners), the per-edge
    perpendicular offsets of the PDF edges from the data edges and the corner errors they imply, rotation
    error, fit residual, edges with no straight PDF evidence, and PDF segments the data shape cannot explain.
  * frame mapping PDF -> data: identity, 180-degree rotation, left-right mirror and up-down mirror are
    scored globally (length-weighted distance of the PDF edges to the nearest collinear data edge).
  * objectives: the vector icons (red/blue castle circle = home, teal diamond = expansion, teal skull circle
    = centre) vs the data objectives (role, x, y, host footprint). In 11e the terrain area IS the objective,
    so the checks are: counts per role; the footprint the icon marks on the card (the outline its disc
    overlaps: centre inside, else the nearest outline within the icon radius - cards often draw the icon
    straddling the edge) is the data host; the icon disc overlaps the data host polygon; home icon colour
    = the colour of the zone of the data's player. The icon-to-marker distance is reported, not flagged.
  * zones: the red/blue zone fills vs DEPLOYMENTS[layout.deployment] (coarse IoU on a 0.25" grid), and which
    of the six deployments the card's zones match best.
  * dimension labels: each N" label is tied to the 0.6pt guide line it sits on (global assignment by
    distance); the line's free end is traced to the footprint (or zone/territory boundary) it touches and the
    data's value for the same distance is computed, giving label vs drawn vs data.
  * walls/features: COARSE only - raster art bounding-box centres vs data feature bounding-box centres.

Flag rule (not tuned): a footprint is flagged when it has no PDF outline, when any corner is > 0.25" from
the PDF outline fit (rigid fit, or the per-edge offsets where both edges at the corner are measured), when
the rotation error is > 1 degree, or when the fit leaves > 0.25" residual / unexplained outline edges.
"""

import argparse
import hashlib
import json
import math
import os
import re
import sys

try:
    import pymupdf
except ImportError:  # older PyMuPDF
    import fitz as pymupdf  # type: ignore

BOARD_W, BOARD_H = 44.0, 60.0
CORNER_TOL = 0.25      # inches - flag threshold for corner error / residual
ROT_TOL = 1.0          # degrees - flag threshold for rotation error
GUIDE_TOL = 0.25       # inches - label vs data
DISPOSITIONS = {
    'TAKE AND HOLD': 'take-and-hold',
    'PURGE THE FOE': 'purge-the-foe',
    'DISRUPTION': 'disruption',
    'RECONNAISSANCE': 'reconnaissance',
    'PRIORITY ASSETS': 'priority-assets',
}
# Nominal footprint templates (inches): used only to name what a PDF outline looks like.
TEMPLATES = {'large': (11.5, 7.0), 'trapezoid': (11.5, 8.0), 'medium': (6.0, 4.0),
             'long-line': (10.0, 2.5), 'short-line': (6.0, 2.0)}
FRAMES = ('identity', 'rot180', 'mirror_lr', 'mirror_ud')

RED = (0.62, 0.04, 0.06)
BLUE = (0.0, 0.24, 0.41)
TEAL_CENTRE = (0.0, 0.45, 0.38)
TEAL_EXPANSION = (0.13, 0.57, 0.52)


# ----------------------------------------------------------------------------------------------- 2D helpers
def sub(a, b): return (a[0] - b[0], a[1] - b[1])
def add(a, b): return (a[0] + b[0], a[1] + b[1])
def mul(a, k): return (a[0] * k, a[1] * k)
def dot(a, b): return a[0] * b[0] + a[1] * b[1]
def cross(a, b): return a[0] * b[1] - a[1] * b[0]
def norm(a): return math.hypot(a[0], a[1])
def dist(a, b): return math.hypot(a[0] - b[0], a[1] - b[1])


def unit(a):
    n = norm(a)
    return (a[0] / n, a[1] / n) if n > 1e-12 else (1.0, 0.0)


def rot(p, ang, c=(0.0, 0.0)):
    """Rotate p by ang radians about c (y-down board: positive = clockwise as drawn)."""
    ca, sa = math.cos(ang), math.sin(ang)
    x, y = p[0] - c[0], p[1] - c[1]
    return (c[0] + ca * x - sa * y, c[1] + sa * x + ca * y)


def r2(v, n=2):
    return None if v is None else round(v, n)


def rp(p, n=2):
    return None if p is None else [round(p[0], n), round(p[1], n)]


def frame_map(name, p):
    """The four candidate frames are isometric involutions, so one function maps PDF->data and data->PDF."""
    x, y = p
    if name == 'identity':
        return (x, y)
    if name == 'rot180':
        return (BOARD_W - x, BOARD_H - y)
    if name == 'mirror_lr':
        return (BOARD_W - x, y)
    if name == 'mirror_ud':
        return (x, BOARD_H - y)
    raise ValueError(name)


def poly_area(poly):
    a = 0.0
    for i in range(len(poly)):
        x0, y0 = poly[i - 1]
        x1, y1 = poly[i]
        a += x0 * y1 - x1 * y0
    return a / 2.0


def poly_centroid(poly):
    a = cx = cy = 0.0
    for i in range(len(poly)):
        x0, y0 = poly[i - 1]
        x1, y1 = poly[i]
        f = x0 * y1 - x1 * y0
        a += f
        cx += (x0 + x1) * f
        cy += (y0 + y1) * f
    if abs(a) < 1e-12:
        return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))
    return (cx / (3 * a), cy / (3 * a))


def poly_edges(poly):
    return [(poly[i], poly[(i + 1) % len(poly)]) for i in range(len(poly))]


def in_poly(pt, poly):
    x, y = pt
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_polys(pt, polys):
    """Even-odd over several sub-paths."""
    c = False
    for poly in polys:
        if in_poly(pt, poly):
            c = not c
    return c


def seg_point_dist(p, a, b):
    ab = sub(b, a)
    L2 = dot(ab, ab)
    if L2 < 1e-12:
        return dist(p, a)
    t = max(0.0, min(1.0, dot(sub(p, a), ab) / L2))
    return dist(p, add(a, mul(ab, t)))


def poly_boundary_dist(p, poly):
    return min(seg_point_dist(p, a, b) for a, b in poly_edges(poly))


def bezier(p0, c1, c2, p3, t):
    mt = 1 - t
    return (mt ** 3 * p0[0] + 3 * mt * mt * t * c1[0] + 3 * mt * t * t * c2[0] + t ** 3 * p3[0],
            mt ** 3 * p0[1] + 3 * mt * mt * t * c1[1] + 3 * mt * t * t * c2[1] + t ** 3 * p3[1])


def bbox(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return (min(xs), min(ys), max(xs), max(ys))


def solve3(A, b):
    """Gaussian elimination for a 3x3 system."""
    M = [list(A[i]) + [b[i]] for i in range(3)]
    for c in range(3):
        piv = max(range(c, 3), key=lambda r: abs(M[r][c]))
        if abs(M[piv][c]) < 1e-12:
            return None
        M[c], M[piv] = M[piv], M[c]
        for r in range(3):
            if r != c:
                f = M[r][c] / M[c][c]
                for k in range(c, 4):
                    M[r][k] -= f * M[c][k]
    return [M[i][3] / M[i][i] for i in range(3)]


def hungarian(cost):
    """Min-cost assignment for a square matrix (Kuhn-Munkres with potentials). Returns row -> col."""
    n = len(cost)
    INF = float('inf')
    u = [0.0] * (n + 1)
    v = [0.0] * (n + 1)
    p = [0] * (n + 1)
    way = [0] * (n + 1)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = [INF] * (n + 1)
        used = [False] * (n + 1)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta = INF
            j1 = 0
            for j in range(1, n + 1):
                if not used[j]:
                    cur = cost[i0 - 1][j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j] = cur
                        way[j] = j0
                    if minv[j] < delta:
                        delta = minv[j]
                        j1 = j
            for j in range(n + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    res = [-1] * n
    for j in range(1, n + 1):
        if p[j]:
            res[p[j] - 1] = j - 1
    return res


def assign(n_rows, n_cols, costfn, unmatched_cost):
    """Rectangular assignment where leaving a row and a column unmatched costs 2*unmatched_cost.
    Returns list of (row, col) pairs."""
    N = n_rows + n_cols
    if N == 0:
        return []
    big = [[0.0] * N for _ in range(N)]
    for i in range(N):
        for j in range(N):
            if i < n_rows and j < n_cols:
                big[i][j] = costfn(i, j)
            elif i < n_rows or j < n_cols:
                big[i][j] = unmatched_cost
    res = hungarian(big)
    return [(i, j) for i, j in enumerate(res) if i < n_rows and 0 <= j < n_cols and big[i][j] < 2 * unmatched_cost]


def colour_close(c, ref, tol=0.06):
    return c is not None and len(c) >= 3 and all(abs(c[k] - ref[k]) <= tol for k in range(3))


def is_dark(c):
    return c is not None and len(c) >= 3 and max(c[:3]) < 0.35


def is_white(c):
    return c is not None and len(c) >= 3 and min(c[:3]) > 0.85


# ------------------------------------------------------------------------------------------- data loading
def load_data(path):
    with open(path, encoding='utf-8') as f:
        txt = f.read()
    if path.endswith('.json'):
        return json.loads(txt)
    out = {}
    for m in re.finditer(r'^export const (\w+) = (.*);\s*$', txt, re.M):
        try:
            out[m.group(1)] = json.loads(m.group(2))
        except ValueError:      # e.g. BOARD = { w: 44, h: 60 } (not JSON; the board size is fixed here)
            pass
    if 'LAYOUTS' not in out:
        raise SystemExit('no "export const LAYOUTS = ...;" line in %s' % path)
    return out


def piece_template(pid):
    for t in ('large', 'trapezoid', 'medium', 'long-line', 'short-line'):
        if pid.startswith('area-' + t):
            return t
    return None


# -------------------------------------------------------------------------------------------- PDF parsing
class Page:
    """Everything the audit needs from one layout page, in board inches of the PDF frame."""

    def __init__(self, doc, pno):
        self.pno = pno
        self.page = doc[pno]
        self.drawings = self.page.get_drawings()
        self.board_pt = self._find_board()
        if self.board_pt is None:
            raise ValueError('no board border on page %d' % (pno + 1))
        X0, Y0, X1, Y1 = self.board_pt
        self.sx = (X1 - X0) / BOARD_W
        self.sy = (Y1 - Y0) / BOARD_H
        self.header = self._parse_header()
        self.footprints = self._footprints()
        self.guides, self.dots = self._guides()
        self.zone_fills = self._zone_fills()
        self.icons = self._icons()
        self.labels = self._labels()
        self.images = self._images()

    # --- coordinates
    def to_in(self, pt):
        X0, Y0, _, _ = self.board_pt
        return ((pt[0] - X0) / self.sx, (pt[1] - Y0) / self.sy)

    def to_pt(self, p):
        X0, Y0, _, _ = self.board_pt
        return (X0 + p[0] * self.sx, Y0 + p[1] * self.sy)

    def rect_in(self, r):
        a = self.to_in((r.x0, r.y0))
        b = self.to_in((r.x1, r.y1))
        return (a[0], a[1], b[0], b[1])

    def _find_board(self):
        best = None
        for d in self.drawings:
            w = d.get('width') or 0
            if d['type'] not in ('s', 'fs') or not is_dark(d.get('color')) or not (1.8 <= w <= 3.2):
                continue
            r = d['rect']
            if r.width < 250 or r.height < 340:
                continue
            if best is None or r.width * r.height > (best[2] - best[0]) * (best[3] - best[1]):
                best = (r.x0, r.y0, r.x1, r.y1)
        return best

    # --- header text: dispositions, missions, layout letter
    def _parse_header(self):
        lines = []
        for b in self.page.get_text('dict')['blocks']:
            for ln in b.get('lines', []):
                txt = ' '.join(s['text'].strip() for s in ln['spans'] if s['text'].strip())
                if txt:
                    x0, y0, x1, y1 = ln['bbox']
                    lines.append({'text': re.sub(r'\s+', ' ', txt).strip(), 'bbox': (x0, y0, x1, y1)})
        disp = sorted([l for l in lines if l['text'].upper() in DISPOSITIONS], key=lambda l: l['bbox'][0])
        letter = None
        for l in lines:
            m = re.fullmatch(r'LAYOUT\s+([A-Z])', l['text'].upper())
            if m:
                letter = m.group(1)
        missions = []
        for l in sorted([l for l in lines if l['text'].upper() == 'MISSION'], key=lambda l: l['bbox'][0]):
            below = [o for o in lines if o['bbox'][1] >= l['bbox'][3] - 1 and o['bbox'][1] < l['bbox'][3] + 30
                     and o['bbox'][0] < l['bbox'][2] + 40 and o['bbox'][2] > l['bbox'][0] - 40
                     and o['text'].upper() not in ('MISSION',)]
            below.sort(key=lambda o: o['bbox'][1])
            missions.append(below[0]['text'] if below else None)
        return {
            'left': DISPOSITIONS[disp[0]['text'].upper()] if len(disp) >= 1 else None,
            'right': DISPOSITIONS[disp[-1]['text'].upper()] if len(disp) >= 2 else None,
            'left_name': disp[0]['text'] if disp else None,
            'right_name': disp[-1]['text'] if len(disp) >= 2 else None,
            'missions': missions,
            'letter': letter,
        }

    # --- paths
    def _path(self, items):
        """Straight segments ('l', 're', 'qu') and flattened sub-path polylines, in PDF-frame inches."""
        segs, polys, cur = [], [], []

        def push(p):
            if not cur or dist(cur[-1], p) > 1e-6:
                cur.append(p)

        for it in items:
            op = it[0]
            if op == 'l':
                a, b = self.to_in(it[1]), self.to_in(it[2])
                if cur and dist(cur[-1], a) > 1e-3:
                    polys.append(cur)
                    cur = []
                push(a)
                push(b)
                segs.append((a, b))
            elif op == 'c':
                p0, c1, c2, p3 = (self.to_in(it[k]) for k in range(1, 5))
                if cur and dist(cur[-1], p0) > 1e-3:
                    polys.append(cur)
                    cur = []
                push(p0)
                for k in range(1, 9):
                    push(bezier(p0, c1, c2, p3, k / 8.0))
            elif op in ('re', 'qu'):
                if op == 're':
                    r = it[1]
                    pts = [(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1)]
                else:
                    q = it[1]
                    pts = [q.ul, q.ur, q.lr, q.ll]
                pts = [self.to_in(p) for p in pts]
                if cur:
                    polys.append(cur)
                    cur = []
                polys.append(pts)
                segs += poly_edges(pts)
        if cur:
            polys.append(cur)
        return segs, [p for p in polys if len(p) >= 2]

    def _inside_board(self, p, margin=0.0):
        return -margin <= p[0] <= BOARD_W + margin and -margin <= p[1] <= BOARD_H + margin

    def _footprints(self):
        out = []
        for d in self.drawings:
            w = d.get('width') or 0
            if d['type'] not in ('s', 'fs') or not (0.2 <= w <= 0.45) or not is_dark(d.get('color')):
                continue
            segs, polys = self._path(d['items'])
            pts = [p for poly in polys for p in poly]
            if not pts:
                continue
            bb = bbox(pts)
            c = ((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2)
            if not self._inside_board(c):
                continue
            straight = [s for s in segs if dist(*s) >= 0.2]
            if not straight:
                continue
            out.append({'seq': d.get('seqno'), 'segs': straight, 'polys': polys, 'bbox': bb})
        return out

    def _guides(self):
        guides, dots = [], []
        for d in self.drawings:
            w = d.get('width') or 0
            col = d.get('color')
            fill = d.get('fill')
            if d['type'] == 'f' and fill is not None and (is_dark(fill) or is_white(fill)):
                r = self.rect_in(d['rect'])
                if 0.25 <= r[2] - r[0] <= 0.55 and 0.25 <= r[3] - r[1] <= 0.55 and \
                        all(it[0] == 'c' for it in d['items']):
                    dots.append(((r[0] + r[2]) / 2, (r[1] + r[3]) / 2))
                continue
            if d['type'] != 's' or not (0.45 <= w <= 0.8) or d.get('dashes') not in (None, '[] 0'):
                continue
            if not (is_dark(col) or is_white(col)):
                continue
            for it in d['items']:
                if it[0] != 'l':
                    continue
                a, b = self.to_in(it[1]), self.to_in(it[2])
                L = dist(a, b)
                if L < 0.6:
                    continue
                if abs(a[1] - b[1]) < 0.06:
                    axis = 'x'      # horizontal line: measures along x
                elif abs(a[0] - b[0]) < 0.06:
                    axis = 'y'
                else:
                    continue
                guides.append({'a': a, 'b': b, 'axis': axis, 'colour': 'white' if is_white(col) else 'dark',
                               'seq': d.get('seqno')})
        return guides, dots

    def _zone_fills(self):
        zones = {'red': [], 'blue': []}
        for d in self.drawings:
            if d['type'] != 'f' or d.get('fill') is None:
                continue
            key = 'red' if colour_close(d['fill'], RED) else 'blue' if colour_close(d['fill'], BLUE) else None
            if key is None:
                continue
            r = self.rect_in(d['rect'])
            if r[2] - r[0] < 5 or r[3] - r[1] < 5:
                continue
            c = ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
            if not self._inside_board(c):
                continue
            _, polys = self._path(d['items'])
            zones[key] += [p for p in polys if len(p) >= 3]
        return zones

    def _icons(self):
        icons = []
        for d in self.drawings:
            if d['type'] != 'f' or d.get('fill') is None:
                continue
            r = self.rect_in(d['rect'])
            w, h = r[2] - r[0], r[3] - r[1]
            if not (2.4 <= w <= 4.6 and 2.4 <= h <= 4.6 and abs(w - h) < 0.4):
                continue
            c = ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
            if not self._inside_board(c):
                continue
            kinds = [it[0] for it in d['items']]
            fill = d['fill']
            role = colour = None
            if kinds.count('c') >= 4 and colour_close(fill, RED):
                role, colour = 'home', 'red'
            elif kinds.count('c') >= 4 and colour_close(fill, BLUE):
                role, colour = 'home', 'blue'
            elif kinds.count('c') >= 4 and colour_close(fill, TEAL_CENTRE):
                role = 'central'
            elif kinds.count('l') == 4 and colour_close(fill, TEAL_EXPANSION):
                role = 'expansion'
            if role:
                icons.append({'role': role, 'colour': colour, 'c': c, 'size': r2(w)})
        return icons

    def _labels(self):
        out = []
        for w in self.page.get_text('words'):
            m = re.fullmatch(r'(\d+(?:\.\d+)?)["”″]', w[4])
            if not m:
                continue
            a = self.to_in((w[0], w[1]))
            b = self.to_in((w[2], w[3]))
            out.append({'text': w[4], 'value': float(m.group(1)), 'bbox': (a[0], a[1], b[0], b[1])})
        return out

    def _images(self):
        out = []
        for info in self.page.get_image_info(xrefs=True):
            r = self.rect_in(pymupdf.Rect(info['bbox']))
            w, h = r[2] - r[0], r[3] - r[1]
            c = ((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
            if w * h > 900 or not self._inside_board(c):
                continue
            out.append({'xref': info.get('xref'), 'bbox': r, 'c': c, 'w': w, 'h': h,
                        'px': (info.get('width'), info.get('height'))})
        return out


# --------------------------------------------------------------------------------------- shape descriptor
def dominant_angle(segs):
    """Angle (degrees, [0, 90)) carrying the most straight-edge length (mod 90), refined by a weighted mean."""
    bins = [0.0] * 180
    data = []
    for a, b in segs:
        L = dist(a, b)
        ang = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 90.0
        data.append((ang, L))
        bins[int(ang * 2) % 180] += L
    best = max(range(180), key=lambda i: sum(bins[(i + k) % 180] for k in range(-4, 5)))
    centre = best / 2.0 + 0.25
    num = den = 0.0
    for ang, L in data:
        d = (ang - centre + 45.0) % 90.0 - 45.0
        if abs(d) <= 3.0:
            num += d * L
            den += L
    return (centre + (num / den if den else 0.0)) % 90.0


def descriptor(segs):
    """(angle, w, h, centre) of the straight-edge bounding box in the dominant direction."""
    th = dominant_angle(segs)
    t = math.radians(th)
    pts = [p for s in segs for p in s]
    rpts = [rot(p, -t) for p in pts]
    x0, y0, x1, y1 = bbox(rpts)
    c = rot(((x0 + x1) / 2, (y0 + y1) / 2), t)
    return {'angle': th, 'w': x1 - x0, 'h': y1 - y0, 'c': c}


def shape_dist(d1, d2):
    return min(abs(d1['w'] - d2['w']) + abs(d1['h'] - d2['h']), abs(d1['w'] - d2['h']) + abs(d1['h'] - d2['w']))


def guess_template(desc):
    best = None
    for name, (a, b) in TEMPLATES.items():
        s = min(abs(desc['w'] - a) + abs(desc['h'] - b), abs(desc['w'] - b) + abs(desc['h'] - a))
        if best is None or s < best[1]:
            best = (name, s)
    return best[0] if best and best[1] < 1.5 else None


# ----------------------------------------------------------------------------------------------- rigid fit
def transformed(poly, pose, c):
    phi, tx, ty = pose
    return [add(rot(v, phi, c), (tx, ty)) for v in poly]


def edge_info(poly):
    """Edges with unit direction, outward normal and length (outward = away from the centroid)."""
    cen = poly_centroid(poly)
    out = []
    for a, b in poly_edges(poly):
        e = sub(b, a)
        L = norm(e)
        u = unit(e)
        n = (u[1], -u[0])
        if dot(n, sub(mul(add(a, b), 0.5), cen)) < 0:
            n = (-n[0], -n[1])
        out.append({'a': a, 'b': b, 'u': u, 'n': n, 'L': L})
    return out


def sample(seg, step=0.5):
    a, b = seg
    L = dist(a, b)
    k = max(2, int(math.ceil(L / step)) + 1)
    return [add(a, mul(sub(b, a), i / (k - 1))) for i in range(k)], L / k


def associate(segs, edges, R, max_ang=6.0):
    """For each PDF straight segment pick the nearly-collinear, overlapping data edge within R."""
    s_ang = math.sin(math.radians(max_ang))
    out = []
    for s in segs:
        a, b = s
        L = dist(a, b)
        us = unit(sub(b, a))
        best = None
        for k, e in enumerate(edges):
            if abs(cross(us, e['u'])) > s_ang:
                continue
            p0 = dot(sub(a, e['a']), e['u'])
            p1 = dot(sub(b, e['a']), e['u'])
            lo, hi = min(p0, p1), max(p0, p1)
            ov = min(hi, e['L'] + 0.3) - max(lo, -0.3)
            if ov < min(0.5 * L, 0.15 + 0.4 * L):
                continue
            d0 = dot(e['n'], sub(a, e['a']))
            d1 = dot(e['n'], sub(b, e['a']))
            if max(abs(d0), abs(d1)) > R:
                continue
            score = (abs(d0) + abs(d1)) / 2
            if best is None or score < best[1]:
                best = (k, score)
        out.append(best[0] if best else None)
    return out


def icp(poly, segs, init_pose, radii=(1.5, 1.0, 0.6, 0.6)):
    c = poly_centroid(poly)
    pose = list(init_pose)
    for R in radii:
        for _ in range(12):
            edges = edge_info(transformed(poly, pose, c))
            cc = add(c, (pose[1], pose[2]))
            asg = associate(segs, edges, R)
            AtA = [[0.0] * 3 for _ in range(3)]
            Atb = [0.0] * 3
            npts = 0
            for s, k in zip(segs, asg):
                if k is None:
                    continue
                e = edges[k]
                pts, w = sample(s)
                for q in pts:
                    n = e['n']
                    Jn = (-n[1], n[0])
                    row = (dot(Jn, sub(q, cc)), -n[0], -n[1])
                    b0 = dot(n, sub(q, e['a']))
                    for i in range(3):
                        Atb[i] += w * row[i] * b0
                        for j in range(3):
                            AtA[i][j] += w * row[i] * row[j]
                    npts += 1
            if npts < 3:
                break
            for i in range(3):
                AtA[i][i] += 1e-4
            x = solve3(AtA, [-v for v in Atb])
            if x is None:
                break
            pose = [pose[0] + x[0], pose[1] + x[1], pose[2] + x[2]]
            if abs(x[0]) < 1e-6 and abs(x[1]) < 1e-5 and abs(x[2]) < 1e-5:
                break
    return pose


def is_point_symmetric(poly):
    c = poly_centroid(poly)
    for v in poly:
        r = (2 * c[0] - v[0], 2 * c[1] - v[1])
        if min(dist(r, w) for w in poly) > 0.02:
            return False
    return True


def evaluate_fit(poly, segs, pose, R=0.6):
    c = poly_centroid(poly)
    fitted = transformed(poly, pose, c)
    fedges = edge_info(fitted)
    asg = associate(segs, fedges, R)
    resid = []
    unexplained = []
    tot = una = 0.0
    for s, k in zip(segs, asg):
        L = dist(*s)
        tot += L
        if k is None:
            una += L
            if L >= 0.75:
                # nearest collinear fitted edge at any distance, for the report
                kk = associate([s], fedges, 99.0)[0]
                dd = None
                if kk is not None:
                    e = fedges[kk]
                    dd = (dot(e['n'], sub(s[0], e['a'])) + dot(e['n'], sub(s[1], e['a']))) / 2
                unexplained.append({'from': rp(s[0]), 'to': rp(s[1]), 'length': r2(L),
                                    'offset_from_fit': r2(dd)})
            continue
        e = fedges[k]
        pts, _ = sample(s)
        resid += [dot(e['n'], sub(q, e['a'])) for q in pts]
    rms = math.sqrt(sum(r * r for r in resid) / len(resid)) if resid else None
    mx = max(abs(r) for r in resid) if resid else None
    score = (sum(abs(r) for r in resid) / len(resid) if resid else 9.0) + 1.0 * (una / tot if tot else 1.0)
    return {'asg': asg, 'rms': rms, 'max': mx, 'unexplained': unexplained, 'unassoc_frac': una / tot if tot else 1.0,
            'score': score, 'fitted': fitted}


def fit_piece(poly, pdesc, segs):
    """Best rigid pose (rotation about the data centroid + translation) mapping the data polygon onto the
    PDF outline. Several initial rotations are tried so a turned piece is found, not just nudged."""
    c = poly_centroid(poly)
    ddesc = descriptor(poly_edges(poly))
    d0 = (pdesc['angle'] - ddesc['angle'] + 45.0) % 90.0 - 45.0
    best = None
    for extra in (0.0, 90.0, 180.0, 270.0):
        phi = math.radians(d0 + extra)
        rc = add(rot(ddesc['c'], phi, c), (0, 0))
        t = sub(pdesc['c'], rc)
        pose = icp(poly, segs, (phi, t[0], t[1]))
        ev = evaluate_fit(poly, segs, pose)
        if best is None or ev['score'] < best[1]['score'] - 1e-9:
            best = (pose, ev)
    pose, ev = best
    # normalise the rotation; a point-symmetric outline (rectangle) cannot tell 0 from 180 degrees
    phi = (pose[0] + math.pi) % (2 * math.pi) - math.pi
    if is_point_symmetric(poly) and abs(phi) > math.pi / 2:
        phi2 = phi - math.copysign(math.pi, phi)
        # same outline: keep the translation of the centroid
        pose = [phi2, pose[1], pose[2]]
        ev = evaluate_fit(poly, segs, pose)
    else:
        pose = [phi, pose[1], pose[2]]
    return pose, ev


def piece_metrics(poly, segs, pose, ev):
    """Corner errors (rigid), per-edge offsets of the PDF edges from the data edges, and the corner errors
    those offsets imply."""
    c = poly_centroid(poly)
    fitted = ev['fitted']
    rigid = [dist(v, f) for v, f in zip(poly, fitted)]
    edges = edge_info(poly)
    # offsets measured against the data edges, using the association found at the fitted pose
    off = []
    for k, e in enumerate(edges):
        num = den = cov = 0.0
        for s, kk in zip(segs, ev['asg']):
            if kk != k:
                continue
            pts, w = sample(s)
            for q in pts:
                num += w * dot(e['n'], sub(q, e['a']))
                den += w
            p0 = dot(sub(s[0], e['a']), e['u'])
            p1 = dot(sub(s[1], e['a']), e['u'])
            cov += max(0.0, min(max(p0, p1), e['L']) - max(min(p0, p1), 0.0))
        off.append({'offset': num / den if den else None, 'coverage': cov / e['L'] if e['L'] else 0.0,
                    'covered': cov})
    edge_corner = []
    for i in range(len(poly)):
        e0, e1 = edges[i - 1], edges[i]          # edges meeting at vertex i
        o0, o1 = off[i - 1], off[i]
        ok = all(o['offset'] is not None and o['covered'] >= min(0.75, 0.3 * e['L'])
                 for o, e in ((o0, e0), (o1, e1)))
        det = cross(e0['n'], e1['n'])
        if not ok or abs(det) < 0.2:
            edge_corner.append(None)
            continue
        # solve n0.d = o0, n1.d = o1
        dx = (o0['offset'] * e1['n'][1] - o1['offset'] * e0['n'][1]) / det
        dy = (e0['n'][0] * o1['offset'] - e1['n'][0] * o0['offset']) / det
        edge_corner.append(math.hypot(dx, dy))
    return rigid, off, edge_corner


# --------------------------------------------------------------------------------------------- audit core
def frame_score(pdf_segs, data_polys, frame):
    edges = [e for poly in data_polys for e in edge_info(poly)]
    s_ang = math.sin(math.radians(5))
    tot = wsum = 0.0
    for s in pdf_segs:
        a, b = frame_map(frame, s[0]), frame_map(frame, s[1])
        L = dist(a, b)
        if L < 0.5:
            continue
        m = mul(add(a, b), 0.5)
        u = unit(sub(b, a))
        best = 3.0
        for e in edges:
            if abs(cross(u, e['u'])) > s_ang:
                continue
            t = dot(sub(m, e['a']), e['u'])
            if t < -0.5 or t > e['L'] + 0.5:
                continue
            best = min(best, abs(dot(e['n'], sub(m, e['a']))))
        tot += L * best
        wsum += L
    return tot / wsum if wsum else None


def grid_iou(polys_a, polys_b, step=0.25):
    """Coarse IoU of two regions (each a list of sub-path polygons, even-odd) over the board."""
    inter = uni = 0
    na = nb = 0
    y = step / 2
    while y < BOARD_H:
        x = step / 2
        while x < BOARD_W:
            ia = in_polys((x, y), polys_a) if polys_a else False
            ib = in_polys((x, y), polys_b) if polys_b else False
            na += ia
            nb += ib
            inter += ia and ib
            uni += ia or ib
            x += step
        y += step
    cell = step * step
    return {'iou': inter / uni if uni else None, 'pdf_area': na * cell, 'data_area': nb * cell,
            'mismatch_area': (uni - inter) * cell}


def audit_page(pg, data, frame_override=None):
    hdr = pg.header
    layouts = data['LAYOUTS']
    issues = []
    res = {'page': pg.pno + 1, 'letter': hdr['letter'], 'pdf_matchup': [hdr['left_name'], hdr['right_name']],
           'pdf_missions': hdr['missions']}
    # ---- which data layout is this card?
    lay = None
    if hdr['left'] and hdr['right'] and hdr['letter']:
        variant = 'ABC'.index(hdr['letter']) + 1 if hdr['letter'] in 'ABC' else None
        for mid in ('%s-vs-%s' % (hdr['left'], hdr['right']), '%s-vs-%s' % (hdr['right'], hdr['left'])):
            for l in layouts:
                if l['matchup'] == mid and l['variant'] == variant:
                    lay = l
                    break
            if lay:
                break
    if lay is None:
        res.update({'id': None, 'flagged': True, 'issues': ['no data layout for this card (%s vs %s, layout %s)'
                                                            % (hdr['left'], hdr['right'], hdr['letter'])]})
        return res, None
    res['id'] = lay['id']
    res['data_matchup'] = lay['matchup']
    res['variant'] = lay['variant']
    res['data_deployment'] = lay['deployment']
    # mission names cross-check (MATCHUPS: mine-vs-theirs -> mission)
    mm = {m['id']: m['mission'] for m in data.get('MATCHUPS', [])}
    if mm and len(hdr['missions']) == 2:
        exp = [mm.get('%s-vs-%s' % (hdr['left'], hdr['right'])), mm.get('%s-vs-%s' % (hdr['right'], hdr['left']))]
        norm = lambda t: (t or '').replace('\u2019', "'").replace('\u2018', "'").upper()   # card: typographic apostrophe
        ok = all(e and m and norm(e) == norm(m) for e, m in zip(exp, hdr['missions']))
        res['missions_match_data'] = ok
        if not ok:
            issues.append('mission names on the card %s != data %s' % (hdr['missions'], exp))

    areas = [p for p in lay['pieces'] if p['cls'] == 'area']
    features = [p for p in lay['pieces'] if p['cls'] != 'area']
    data_polys = [[tuple(v) for v in p['poly']] for p in areas]
    all_segs = [s for fp in pg.footprints for s in fp['segs']]

    # ---- frame mapping
    scores = {f: frame_score(all_segs, data_polys, f) for f in FRAMES}
    best = min(FRAMES, key=lambda f: scores[f])
    res['frame_scores'] = {f: r2(v, 3) for f, v in scores.items()}
    tie = abs(scores['identity'] - scores['rot180']) <= 0.02 + 0.05 * min(scores['identity'], scores['rot180'])
    res['frame_identity_rot180_tie'] = tie
    frame = frame_override or best
    if best in ('identity', 'rot180') and tie and not frame_override:
        frame = 'identity'      # geometry cannot tell them apart; zones below say which colour is which player
    res['frame'] = frame
    fm = lambda p: frame_map(frame, p)

    # PDF geometry into the data frame
    pfoot = []
    for fp in pg.footprints:
        segs = [(fm(a), fm(b)) for a, b in fp['segs']]
        polys = [[fm(p) for p in poly] for poly in fp['polys']]
        d = descriptor(segs)
        pfoot.append({'seq': fp['seq'], 'segs': segs, 'polys': polys, 'desc': d, 'template': guess_template(d),
                      'bbox': bbox([p for s in segs for p in s])})

    # ---- footprint assignment + fit
    ddesc = [descriptor(poly_edges(poly)) for poly in data_polys]

    dtpl = [piece_template(p['id']) or guess_template(d) for p, d in zip(areas, ddesc)]

    def cost(i, j):
        sd = shape_dist(ddesc[i], pfoot[j]['desc'])
        pt = pfoot[j]['template']
        # a footprint can only be matched to an outline of the same template (large 11.5x7 and trapezoid
        # 11.5x8 differ by 1" only, so the template name, not a size tolerance, decides)
        bad = (pt is not None and dtpl[i] is not None and pt != dtpl[i]) or sd > 1.5
        return dist(ddesc[i]['c'], pfoot[j]['desc']['c']) + 3 * sd + (100 if bad else 0)

    pairs = dict(assign(len(areas), len(pfoot), cost, 40.0))
    fps = []
    fitted_by_area = {}
    for i, (p, poly) in enumerate(zip(areas, data_polys)):
        entry = {'id': p['id'], 'template': piece_template(p['id']), 'data_bbox': [r2(v) for v in bbox(poly)]}
        j = pairs.get(i)
        if j is None:
            entry.update({'matched': False, 'flagged': True, 'reasons': ['no PDF outline for this data footprint']})
            fps.append(entry)
            continue
        pf = pfoot[j]
        pose, ev = fit_piece(poly, pf['desc'], pf['segs'])
        rigid, off, ecorner = piece_metrics(poly, pf['segs'], pose, ev)
        fitted_by_area[p['id']] = {'pose': pose, 'c': poly_centroid(poly), 'poly': poly, 'pdf': j,
                                   'fitted': ev['fitted']}
        rot_deg = math.degrees(pose[0])
        maxc = max(rigid)
        maxe = max([v for v in ecorner if v is not None], default=None)
        reasons = []
        if maxc > CORNER_TOL:
            reasons.append('corner %.2f" from the PDF outline fit' % maxc)
        if maxe is not None and maxe > CORNER_TOL:
            reasons.append('edge offsets put a corner %.2f" out' % maxe)
        if abs(rot_deg) > ROT_TOL:
            reasons.append('rotated %.1f deg vs PDF' % rot_deg)
        if ev['max'] is not None and ev['max'] > CORNER_TOL:
            reasons.append('fit residual %.2f" (PDF outline is not this shape)' % ev['max'])
        if ev['unexplained']:
            reasons.append('%d PDF outline edge(s) not explained by the data shape' % len(ev['unexplained']))
        entry.update({
            'matched': True,
            'pdf_outline_seq': pf['seq'],
            'pdf_template': pf['template'],
            'pdf_bbox': [r2(v) for v in pf['bbox']],
            'pdf_size': [r2(pf['desc']['w']), r2(pf['desc']['h'])],
            'translation': [r2(pose[1], 3), r2(pose[2], 3)],
            'rotation_err_deg': r2(rot_deg, 2),
            'max_corner_err_in': r2(maxc, 3),
            'corner_errs_in': [r2(v, 3) for v in rigid],
            'edge_offsets_in': [r2(o['offset'], 3) for o in off],
            'edge_coverage': [r2(o['coverage'], 2) for o in off],
            'max_edge_corner_err_in': r2(maxe, 3),
            'fit_rms_in': r2(ev['rms'], 3),
            'fit_max_in': r2(ev['max'], 3),
            'unexplained_pdf_edges': ev['unexplained'],
            'fitted_poly': [rp(v) for v in ev['fitted']],
            'flagged': bool(reasons),
            'reasons': reasons,
        })
        fps.append(entry)
    res['footprints'] = fps
    used = set(pairs.values())
    missing = []
    for j, pf in enumerate(pfoot):
        if j in used:
            continue
        d = pf['desc']
        missing.append({'pdf_outline_seq': pf['seq'], 'template': pf['template'], 'centre': rp(d['c']),
                        'size': [r2(d['w']), r2(d['h'])], 'angle_deg': r2(d['angle'], 1),
                        'bbox': [r2(v) for v in pf['bbox']]})
    res['pdf_outlines_without_data'] = missing
    res['n_pdf_outlines'] = len(pfoot)
    res['n_data_areas'] = len(areas)
    for m in missing:
        issues.append('PDF footprint outline with no data area: %s %s" at %s' % (m['template'], m['size'], m['centre']))
    for e in fps:
        if e['flagged']:
            issues.append('%s: %s' % (e['id'], '; '.join(e['reasons'])))

    # ---- zones
    dep = data.get('DEPLOYMENTS', {}).get(lay['deployment'])
    red = [[fm(p) for p in poly] for poly in pg.zone_fills['red']]
    blue = [[fm(p) for p in poly] for poly in pg.zone_fills['blue']]
    zres = {'deployment': lay['deployment']}
    if dep:
        z = {zz['player']: [[tuple(v) for v in zz['poly']]] for zz in dep['zones']}
        a = (grid_iou(red, z.get(1)), grid_iou(blue, z.get(2)))
        b = (grid_iou(red, z.get(2)), grid_iou(blue, z.get(1)))
        sa = (a[0]['iou'] or 0) + (a[1]['iou'] or 0)
        sb = (b[0]['iou'] or 0) + (b[1]['iou'] or 0)
        if sa >= sb:
            zres.update({'red_is_player': 1, 'iou_red': r2(a[0]['iou'], 3), 'iou_blue': r2(a[1]['iou'], 3),
                         'mismatch_sq_in': r2(a[0]['mismatch_area'] + a[1]['mismatch_area'], 1)})
        else:
            zres.update({'red_is_player': 2, 'iou_red': r2(b[0]['iou'], 3), 'iou_blue': r2(b[1]['iou'], 3),
                         'mismatch_sq_in': r2(b[0]['mismatch_area'] + b[1]['mismatch_area'], 1)})
        # which deployment do the card's zones look like?
        bestdep = None
        for k, dd in data.get('DEPLOYMENTS', {}).items():
            zz = {q['player']: [[tuple(v) for v in q['poly']]] for q in dd['zones']}
            s1 = (grid_iou(red, zz.get(1), 0.5)['iou'] or 0) + (grid_iou(blue, zz.get(2), 0.5)['iou'] or 0)
            s2 = (grid_iou(red, zz.get(2), 0.5)['iou'] or 0) + (grid_iou(blue, zz.get(1), 0.5)['iou'] or 0)
            s = max(s1, s2) / 2
            if bestdep is None or s > bestdep[1]:
                bestdep = (k, s)
        zres['pdf_deployment'] = bestdep[0]
        zres['pdf_deployment_iou'] = r2(bestdep[1], 3)
        zres['ok'] = bool(bestdep[0] == lay['deployment'] and min(zres['iou_red'] or 0, zres['iou_blue'] or 0) >= 0.9)
        if not zres['ok']:
            issues.append('zones: card looks like %s (IoU %.2f), data says %s (IoU red %.2f blue %.2f)' % (
                bestdep[0], bestdep[1], lay['deployment'], zres['iou_red'] or 0, zres['iou_blue'] or 0))
    else:
        zres['ok'] = False
        issues.append('no DEPLOYMENTS entry for %s' % lay['deployment'])
    res['zones'] = zres
    red_player = zres.get('red_is_player')

    # ---- objectives
    icons = [dict(ic, c=fm(ic['c'])) for ic in pg.icons]
    objs = lay.get('objectives', [])
    area_by_id = {p['id']: [tuple(v) for v in p['poly']] for p in areas}
    ores = []
    counts = {}
    for role in ('home', 'expansion', 'central'):
        di = [o for o in objs if o['role'] == role]
        pi = [ic for ic in icons if ic['role'] == role]
        counts[role] = {'pdf': len(pi), 'data': len(di)}
        if len(pi) != len(di):
            issues.append('objectives: card shows %d %s, data has %d' % (len(pi), role, len(di)))
        pairs_o = dict(assign(len(di), len(pi), lambda i, j: dist((di[i]['x'], di[i]['y']), pi[j]['c']), 8.0))
        for i, o in enumerate(di):
            j = pairs_o.get(i)
            e = {'id': o['id'], 'role': role, 'data': [o['x'], o['y']], 'host': o.get('host', [])}
            if j is None:
                e.update({'pdf': None, 'flagged': True, 'note': 'no matching icon on the card'})
                ores.append(e)
                continue
            ic = pi[j]
            # The card draws each objective icon ON its terrain area, sometimes straddling the outline (e.g. a
            # centre skull on the edge of a linked pair). So an icon marks a footprint when its disc overlaps
            # it: icon centre inside, or within the icon radius of the outline (nearest outline wins).
            r_icon = (ic.get('size') or 3.0) / 2.0

            def d_poly(polys):
                polys = [p for p in polys if len(p) >= 3]
                if not polys:
                    return None
                if any(in_poly(ic['c'], p) for p in polys):
                    return 0.0
                return min(poly_boundary_dist(ic['c'], p) for p in polys)

            hosts = [area_by_id[h] for h in o.get('host', []) if h in area_by_id]
            d_host = d_poly(hosts)
            in_host = d_host is not None and d_host <= r_icon
            in_area = [pid for pid, poly in area_by_id.items() if in_poly(ic['c'], poly)]
            # On the card, which footprint carries the icon? (the outline it marks, named by the data piece
            # that outline was matched to). The objective IS its terrain area (11e 14.01), so this is the
            # check that matters; the marker's x,y inside the area is only a location point.
            d_card = {}
            for aid, fb in fitted_by_area.items():
                pf = pfoot[fb['pdf']]
                dd = [x for x in (d_poly(pf['polys']), d_poly([fb['fitted']])) if x is not None]
                if pf['segs']:
                    dd.append(min(seg_point_dist(ic['c'], s[0], s[1]) for s in pf['segs']))
                if dd:
                    d_card[aid] = 0.0 if 0.0 in dd else min(dd)
            inside = [aid for aid, v in d_card.items() if v == 0.0]
            if inside:
                on_card = inside
            else:
                near = min(d_card.values(), default=None)
                on_card = [aid for aid, v in d_card.items() if near is not None and near <= r_icon and v <= near + 0.3]
            host_ids = [h for h in o.get('host', [])]
            on_pdf_host = bool(set(on_card) & set(host_ids)) if on_card else False
            flag = not in_host or not on_pdf_host
            colour_ok = None
            if role == 'home' and red_player in (1, 2):
                want = 'red' if o.get('zone') == 'player%d' % red_player else 'blue'
                colour_ok = ic['colour'] == want
                flag = flag or not colour_ok
            e.update({'pdf': rp(ic['c']), 'pdf_colour': ic.get('colour'), 'dist_in': r2(dist((o['x'], o['y']), ic['c'])),
                      'icon_radius_in': r2(r_icon), 'icon_to_data_host_in': r2(d_host),
                      'icon_in_data_host': in_host, 'icon_in_data_areas': in_area,
                      'card_host_matched_to': on_card, 'icon_on_matched_pdf_outline': on_pdf_host,
                      'home_colour_ok': colour_ok, 'flagged': flag})
            if flag:
                why = []
                if not in_host:
                    why.append('it is %s from its data host %s, beyond the icon radius %.2f" (icon centre inside %s; data marker '
                               '%.2f" away)' % ('%.2f"' % d_host if d_host is not None else 'no polygon', host_ids, r_icon,
                                                in_area or 'no data area', dist((o['x'], o['y']), ic['c'])))
                if not on_pdf_host:
                    why.append('on the card it marks the outline matched to %s, not the data host %s' % (on_card or 'no outline', host_ids))
                if colour_ok is False:
                    why.append('the wrong colour for its zone')
                issues.append('objective %s: card icon at %s: %s' % (o['id'], rp(ic['c']), '; '.join(why)))
            ores.append(e)
        used_i = set(pairs_o.values())
        for j, ic in enumerate(pi):
            if j not in used_i:
                ores.append({'id': None, 'role': role, 'pdf': rp(ic['c']), 'pdf_colour': ic.get('colour'),
                             'flagged': True, 'note': 'icon on the card with no data objective',
                             'icon_in_data_areas': [pid for pid, poly in area_by_id.items() if in_poly(ic['c'], poly)]})
    res['objectives'] = ores
    res['objective_counts'] = counts
    res['max_objective_dist_in'] = r2(max([o['dist_in'] for o in ores if o.get('dist_in') is not None], default=None))

    # ---- dimension labels on guide lines
    res['guides'] = audit_guides(pg, fm, pfoot, fitted_by_area, areas, dep, issues)

    # ---- what the card's labels say about each footprint
    for e in fps:
        lab = [g for g in res['guides'] if g.get('data_value') is not None and
               (g.get('data_piece') == e['id'] or (isinstance(g.get('data_piece'), list) and e['id'] in g['data_piece']))]
        e['labels'] = [{'label': g['label'], 'drawn': g.get('drawn_value'), 'data': g['data_value'],
                        'ok': not g.get('flagged')} for g in lab]
        bad = sum(1 for g in lab if g.get('flagged'))
        if not e['flagged']:
            e['category'] = 'ok'
        elif not e.get('matched'):
            e['category'] = 'no_pdf_outline'
        elif bad:
            e['category'] = 'contradicts_card_labels'
        elif lab:
            e['category'] = 'labels_agree_drawing_differs'
        else:
            e['category'] = 'drawing_only_differs'

    # ---- walls / features (coarse)
    res['features_coarse'] = audit_features(pg, fm, pfoot, features)
    # ---- walls / features on their footprint vs the card's art of their piece; footprints drawn touching
    res['walls'] = audit_walls(pg, fm, fitted_by_area, areas, features)
    res['contacts'] = audit_contacts(pfoot, fitted_by_area, areas)
    for x in res['walls']['flagged']:
        issues.append('%s %s: %s' % (x['kind'], x['id'], x['why']))
    for c in res['contacts']:
        if c['flagged']:
            issues.append('%s and %s: drawn touching (%.2f"), %.2f" apart in the data' % (c['pair'][0], c['pair'][1], c['drawn_gap'], c['data_gap']))

    # ---- flag
    fp_flag = any(e['flagged'] for e in fps) or bool(missing)
    obj_flag = any(o.get('flagged') for o in ores) or any(c['pdf'] != c['data'] for c in counts.values())
    guide_flag = any(g.get('flagged') for g in res['guides'])
    res['footprints_flagged'] = fp_flag
    res['objectives_flagged'] = obj_flag
    res['guides_flagged'] = guide_flag
    res['walls_flagged'] = bool(res['walls']['flagged'])
    res['contacts_flagged'] = any(c['flagged'] for c in res['contacts'])
    res['flagged'] = bool(fp_flag or obj_flag or not zres.get('ok') or guide_flag or res['walls_flagged'] or res['contacts_flagged'])
    res['max_footprint_err_in'] = r2(max([max(e.get('max_corner_err_in') or 0, e.get('max_edge_corner_err_in') or 0)
                                         for e in fps if e.get('matched')], default=None), 3)
    res['footprints_matched'] = sum(1 for e in fps if e.get('matched'))
    res['footprints_flagged_ids'] = [e['id'] for e in fps if e['flagged']]
    cats = {}
    for e in fps:
        cats[e['category']] = cats.get(e['category'], 0) + 1
    res['footprint_categories'] = cats
    res['issues'] = issues
    return res, {'frame': frame, 'pfoot': pfoot, 'fitted': fitted_by_area, 'icons': icons, 'lay': lay}


def board_edge_end(p, axis):
    """If p lies on (or beyond) a board edge in the guide's measuring axis, return that edge coordinate."""
    v = p[0] if axis == 'x' else p[1]
    hi = BOARD_W if axis == 'x' else BOARD_H
    if v <= 0.3:
        return 0.0
    if v >= hi - 0.3:
        return hi
    return None


def audit_guides(pg, fm, pfoot, fitted_by_area, areas, dep, issues):
    guides = []
    for g in pg.guides:
        a, b = fm(g['a']), fm(g['b'])
        axis = g['axis']
        guides.append({'a': a, 'b': b, 'axis': axis, 'colour': g['colour']})
    labels = [dict(l, bbox=(lambda p, q: (min(p[0], q[0]), min(p[1], q[1]), max(p[0], q[0]), max(p[1], q[1])))(
        fm((l['bbox'][0], l['bbox'][1])), fm((l['bbox'][2], l['bbox'][3])))) for l in pg.labels]

    # label -> guide: the label sits beside its line (overlapping it along the line's direction)
    def lcost(i, j):
        l, g = labels[i], guides[j]
        x0, y0, x1, y1 = l['bbox']
        a, b = g['a'], g['b']
        if g['axis'] == 'x':      # horizontal line
            lo, hi = min(a[0], b[0]), max(a[0], b[0])
            ov = (min(x1, hi) - max(x0, lo)) / max(x1 - x0, 1e-6)
            gap = max(0.0, y0 - a[1], a[1] - y1)
            off = abs((y0 + y1) / 2 - a[1])
        else:
            lo, hi = min(a[1], b[1]), max(a[1], b[1])
            ov = (min(y1, hi) - max(y0, lo)) / max(y1 - y0, 1e-6)
            gap = max(0.0, x0 - a[0], a[0] - x1)
            off = abs((x0 + x1) / 2 - a[0])
        if ov < 0.4 or gap > 1.2:
            return 100.0
        return gap + 0.1 * off

    pairs = dict(assign(len(labels), len(guides), lcost, 20.0))
    zone_polys = []
    if dep:
        for z in dep.get('zones', []):
            zone_polys.append(('zone P%d' % z['player'], [tuple(v) for v in z['poly']]))
        for t in dep.get('territories', []):
            zone_polys.append(('territory P%d' % t['player'], [tuple(v) for v in t['poly']]))
    area_by_id = {p['id']: [tuple(v) for v in p['poly']] for p in areas}
    pdf_to_area = {v['pdf']: k for k, v in fitted_by_area.items()}

    def touch_footprint(p):
        best = None
        for j, pf in enumerate(pfoot):
            d = min(seg_point_dist(p, s[0], s[1]) for s in pf['segs'])
            for poly in pf['polys']:
                d = min(d, min(seg_point_dist(p, poly[k], poly[k + 1]) for k in range(len(poly) - 1)) if len(poly) > 1 else d)
            if d <= 0.35 and (best is None or d < best[1]):
                best = (j, d)
        return best

    def data_point_for(p, j):
        """The data-polygon point that corresponds to PDF point p on outline j (via that piece's rigid fit)."""
        aid = pdf_to_area.get(j)
        if aid is None:
            return None, None
        fb = fitted_by_area[aid]
        phi, tx, ty = fb['pose']
        q = rot(sub(p, (tx, ty)), -phi, fb['c'])      # inverse rigid transform
        poly = fb['poly']
        vbest = min(poly, key=lambda v: dist(v, q))
        if dist(vbest, q) <= 0.6:
            return vbest, aid
        # project onto the nearest edge
        best = None
        for a, b in poly_edges(poly):
            ab = sub(b, a)
            t = max(0.0, min(1.0, dot(sub(q, a), ab) / max(dot(ab, ab), 1e-12)))
            pp = add(a, mul(ab, t))
            if best is None or dist(pp, q) < dist(best, q):
                best = pp
        return best, aid

    def zone_value(p, axis, edge):
        """Distance along the guide from the board edge to the nearest zone/territory boundary near p."""
        best = None
        for name, poly in zone_polys:
            for a, b in poly_edges(poly):
                if axis == 'y':
                    x = min(max(p[0], 0.05), BOARD_W - 0.05)
                    if (a[0] - x) * (b[0] - x) > 0 or abs(a[0] - b[0]) < 1e-9:
                        continue
                    y = a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])
                    d = abs(y - p[1])
                    v = abs(y - edge)
                else:
                    y = min(max(p[1], 0.05), BOARD_H - 0.05)
                    if (a[1] - y) * (b[1] - y) > 0 or abs(a[1] - b[1]) < 1e-9:
                        continue
                    x = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
                    d = abs(x - p[0])
                    v = abs(x - edge)
                if d <= 1.0 and (best is None or d < best[0]):
                    best = (d, v, name)
        return best

    out = []
    for i, l in enumerate(labels):
        j = pairs.get(i)
        e = {'label': l['text'], 'label_value': l['value'], 'label_at': rp(((l['bbox'][0] + l['bbox'][2]) / 2,
                                                                          (l['bbox'][1] + l['bbox'][3]) / 2))}
        if j is None:
            e.update({'guide': None, 'note': 'label not tied to a guide line'})
            out.append(e)
            continue
        g = guides[j]
        axis = g['axis']
        ends = [g['a'], g['b']]
        ec = [board_edge_end(p, axis) for p in ends]
        e.update({'guide': [rp(g['a']), rp(g['b'])], 'axis': axis})
        if ec[0] is not None and ec[1] is not None:
            e['note'] = 'guide spans edge to edge'
            out.append(e)
            continue
        if ec[0] is not None or ec[1] is not None:
            k = 0 if ec[0] is not None else 1
            edge = ec[k]
            m = ends[1 - k]
            coord = m[0] if axis == 'x' else m[1]
            drawn = abs(coord - edge)
            e['from'] = 'board edge %s=%g' % (axis, edge)
            far = (BOARD_W if axis == 'x' else BOARD_H) - edge
            if abs(drawn - l['value']) > 1.0 and abs(abs(coord - far) - l['value']) < 0.5:
                # The line is drawn to the near board edge but the printed value is the distance from the
                # OPPOSITE edge (e.g. p26: two 26" labels on lines that end at x=44, corner at x=26.06).
                # Decided from the card alone (label vs drawing), never from the data.
                e['from'] = 'board edge %s=%g (label measures from the opposite edge; line drawn to %s=%g)' % (
                    axis, far, axis, edge)
                edge = far
                drawn = abs(coord - edge)
            e['to'] = rp(m)
            e['drawn_value'] = r2(drawn)
            t = touch_footprint(m)
            if t is not None:
                dp, aid = data_point_for(m, t[0])
                e['touches'] = 'footprint'
                e['pdf_outline_seq'] = pfoot[t[0]]['seq']
                e['data_piece'] = aid
                if dp is not None:
                    e['data_point'] = rp(dp)
                    e['data_value'] = r2(abs((dp[0] if axis == 'x' else dp[1]) - edge))
            else:
                zv = zone_value(m, axis, edge)
                if zv:
                    e['touches'] = zv[2]
                    e['data_value'] = r2(zv[1])
                else:
                    e['touches'] = None
        else:
            # piece-to-piece (or line-to-line) distance
            vals = []
            for m in ends:
                t = touch_footprint(m)
                dp = data_point_for(m, t[0])[0] if t else None
                vals.append((t, dp))
            e['from'], e['to'] = rp(ends[0]), rp(ends[1])
            e['drawn_value'] = r2(dist(ends[0], ends[1]))
            if all(v[0] for v in vals):
                e['touches'] = 'footprint-footprint'
                e['data_piece'] = [pdf_to_area.get(v[0][0]) for v in vals]
                if all(v[1] is not None for v in vals):
                    a, b = vals[0][1], vals[1][1]
                    e['data_value'] = r2(abs((a[0] - b[0]) if axis == 'x' else (a[1] - b[1])))
        if e.get('data_value') is not None:
            e['label_minus_data'] = r2(l['value'] - e['data_value'])
            e['flagged'] = abs(l['value'] - e['data_value']) > GUIDE_TOL
            if e['flagged']:
                issues.append('guide %s (%s, %s): card says %s, data gives %s"' % (
                    l['text'], e.get('touches'), e.get('data_piece'), l['text'], e['data_value']))
        if e.get('drawn_value') is not None and abs(e['drawn_value'] - l['value']) > 0.5:
            e['label_vs_drawn_note'] = 'drawn line differs from its label by %.2f"' % (e['drawn_value'] - l['value'])
        out.append(e)
    return out


def audit_features(pg, fm, pfoot, features):
    """COARSE: raster wall/feature art vs data features, by bounding-box centres. The art carries rubble and
    padding, so a centre offset of ~0.5" is normal; only gross differences mean anything."""
    imgs = []
    for im in pg.images:
        a, b = fm((im['bbox'][0], im['bbox'][1])), fm((im['bbox'][2], im['bbox'][3]))
        bb = (min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]))
        imgs.append(dict(im, bbox=bb, c=((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2)))

    def iou(r, s):
        ix = max(0.0, min(r[2], s[2]) - max(r[0], s[0]))
        iy = max(0.0, min(r[3], s[3]) - max(r[1], s[1]))
        inter = ix * iy
        u = (r[2] - r[0]) * (r[3] - r[1]) + (s[2] - s[0]) * (s[3] - s[1]) - inter
        return inter / u if u > 0 else 0.0

    # each footprint outline has one base-art image (ground + rubble): the best-overlapping image of its
    # whole outline (rubble included); every other image on the board is wall/feature art
    base_idx = set()
    for pf in pfoot:
        ob = bbox([p for poly in pf['polys'] for p in poly])
        cand = [(iou(im['bbox'], ob), k) for k, im in enumerate(imgs) if k not in base_idx]
        cand = [c for c in cand if c[0] >= 0.5]
        if cand:
            base_idx.add(max(cand)[1])
    base = [im for k, im in enumerate(imgs) if k in base_idx]
    art = [im for k, im in enumerate(imgs) if k not in base_idx]
    fpolys = [[tuple(v) for v in f['poly']] for f in features]
    fbb = [bbox(p) for p in fpolys]
    fc = [((b[0] + b[2]) / 2, (b[1] + b[3]) / 2) for b in fbb]
    pairs = dict(assign(len(features), len(art), lambda i, j: dist(fc[i], art[j]['c']), 1.5))
    rows = []
    for i, f in enumerate(features):
        j = pairs.get(i)
        rows.append({'id': f['id'], 'parent': f.get('parent'), 'data_centre': rp(fc[i]),
                     'pdf_xref': art[j]['xref'] if j is not None else None,
                     'pdf_centre': rp(art[j]['c']) if j is not None else None,
                     'dist_in': r2(dist(fc[i], art[j]['c'])) if j is not None else None})
    used = set(pairs.values())
    extra = [{'xref': im['xref'], 'centre': rp(im['c']), 'size': [r2(im['w']), r2(im['h'])]}
             for j, im in enumerate(art) if j not in used]
    far = [r for r in rows if r['dist_in'] is None or r['dist_in'] > 1.25]
    return {'n_data_features': len(features), 'n_pdf_feature_images': len(art), 'n_pdf_base_images': len(base),
            'max_dist_in': r2(max([r['dist_in'] for r in rows if r['dist_in'] is not None], default=None)),
            'data_features_far_or_unmatched': far, 'pdf_images_without_data_feature': extra, 'rows': rows}


# --------------------------------------------------------------------------------------- walls / features vs art
# The image each piece is drawn with (the same raster on every card; see rebuild-layouts-from-pdf.py ART_KIND). Page 29
# draws two of its short corners with 2898 / 2900; pages 29 and 32 draw no catwalk image. A piece and its mirror image
# (left / right) are one class.
ART_CLASS = {5620: 'corner-ruin', 5618: 'corner-ruin', 5622: 'corner-ruin-balanced', 5616: 'corner-ruin-balanced',
             5624: 'corner-tiny', 5626: 'corner-short', 5628: 'corner-short', 5630: 'corner-short', 2898: 'corner-short',
             2900: 'corner-short', 5608: 'generator', 5610: 'pipe', 5612: 'gantry', 5614: 'barricade', 5634: 'catwalk'}
WALL_BOX_MARGIN = 0.5     # inches around an art image's box (a pipe is 5.5" long, its art 4.8"; twins are averaged)
WALL_MIN_FRAC = 0.5       # of a feature's corners inside its art's box


def feature_class(fid):
    return re.sub(r'-(left|right)$', '', re.sub(r'-\d+$', '', fid))


def audit_walls(pg, fm, fitted_by_area, areas, features):
    """Each data feature against the card's art of its piece. The feature is first moved by its footprint's offset from
    that footprint's drawn outline (the centroid of the data area vs the data area fitted to the card's outline), so
    what is measured is where the feature stands ON its footprint, not where the footprint is (the footprints are
    audited above). It matches an art image of its own piece when at least WALL_MIN_FRAC of its corners are inside the
    image's box (+ WALL_BOX_MARGIN", its centroid too); images and features are paired one to one. Flagged: a data feature on no art of
    its piece, and art no data feature stands on."""
    imgs = []
    for im in pg.images:
        cls = ART_CLASS.get(im['xref'])
        if cls is None:
            continue
        a, b = fm((im['bbox'][0], im['bbox'][1])), fm((im['bbox'][2], im['bbox'][3]))
        imgs.append({'xref': im['xref'], 'cls': cls, 'bbox': (min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]))})
    area_poly = {p['id']: [tuple(v) for v in p['poly']] for p in areas}
    pos = []
    for f in features:
        h = f.get('parent')
        off = (0.0, 0.0)
        if h in fitted_by_area and h in area_poly:
            off = sub(poly_centroid(fitted_by_area[h]['fitted']), poly_centroid(area_poly[h]))
        pos.append([add(tuple(v), off) for v in f['poly']])

    def frac(i, j):
        if feature_class(features[i]['id']) != imgs[j]['cls']:
            return 0.0
        x0, y0, x1, y1 = imgs[j]['bbox']
        m = WALL_BOX_MARGIN
        c = poly_centroid(pos[i])
        if not (x0 - m <= c[0] <= x1 + m and y0 - m <= c[1] <= y1 + m):
            return 0.0
        return sum(1 for v in pos[i] if x0 - m <= v[0] <= x1 + m and y0 - m <= v[1] <= y1 + m) / len(pos[i])

    def cost(i, j):
        fr = frac(i, j)
        if fr < WALL_MIN_FRAC:
            return 100.0
        bb = imgs[j]['bbox']
        return 1.0 - fr + 0.01 * dist(poly_centroid(pos[i]), ((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2))
    pairs = dict(assign(len(features), len(imgs), cost, 10.0))
    rows, flagged = [], []
    for i, f in enumerate(features):
        j = pairs.get(i)
        r = {'id': f['id'], 'parent': f.get('parent'), 'art_xref': imgs[j]['xref'] if j is not None else None,
             'corners_on_art': r2(frac(i, j)) if j is not None else 0.0, 'flagged': j is None}
        rows.append(r)
        if j is None:
            flagged.append({'kind': 'feature', 'id': f['id'], 'why': 'stands on no card art of its piece (%s) relative to its '
                            'footprint' % feature_class(f['id'])})
    used = set(pairs.values())
    for j, im in enumerate(imgs):
        if j not in used:
            bb = im['bbox']
            flagged.append({'kind': 'art', 'id': 'image %d at %s' % (im['xref'], rp(((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2))),
                            'why': 'card art of a %s with no data feature on it' % im['cls']})
    return {'n_features': len(features), 'n_art': len(imgs), 'rows': rows, 'flagged': flagged}


def poly_gap(P, Q):
    """Distance between two polygons' boundaries; 0 when they cross or one holds the other."""
    if any(in_poly(v, Q) for v in P) or any(in_poly(v, P) for v in Q):
        return 0.0
    return min(min(poly_boundary_dist(v, Q) for v in P), min(poly_boundary_dist(v, P) for v in Q))


def seg_gap(S, T):
    best = float('inf')
    for a, b in S:
        for c, d in T:
            def ccw(p, q, r):
                return (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0])
            if ccw(a, c, d) * ccw(b, c, d) < 0 and ccw(a, b, c) * ccw(a, b, d) < 0:
                return 0.0
            best = min(best, seg_point_dist(a, c, d), seg_point_dist(b, c, d), seg_point_dist(c, a, b), seg_point_dist(d, a, b))
    return best


CONTACT_DRAWN = 0.06      # inches: outlines drawn this close touch (the line width)
CONTACT_TOL = 0.1         # inches: a touching pair further apart than this in the data is flagged


def audit_contacts(pfoot, fitted_by_area, areas):
    """Pairs of footprints the card draws touching (straight outline edges within CONTACT_DRAWN): flagged when the data
    has them more than CONTACT_TOL" apart."""
    ids = [p['id'] for p in areas if p['id'] in fitted_by_area]
    poly = {p['id']: [tuple(v) for v in p['poly']] for p in areas}
    out = []
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            sa, sb = pfoot[fitted_by_area[a]['pdf']]['segs'], pfoot[fitted_by_area[b]['pdf']]['segs']
            g = seg_gap(sa, sb)
            if g > CONTACT_DRAWN:
                continue
            dg = poly_gap(poly[a], poly[b])
            out.append({'pair': [a, b], 'drawn_gap': r2(g, 3), 'data_gap': r2(dg, 3), 'flagged': dg > CONTACT_TOL})
    return out


# ------------------------------------------------------------------------------------- rebuild annotations
def explain_flags(res, fix):
    """Annotate each remaining flag with what the rebuild (scripts/40kdc/rebuild-layouts-from-pdf.py) recorded about
    it. Does not change any flag. A flag is 'documented' only when the card contradicts itself:
      label_vs_drawing - a printed N" label on this piece or its 180-degree twin whose guide line the card draws more
                         than 0.25" from the printed value (labels win, so the piece sits where the label says);
      labels_move_piece - the piece was within 0.25" of its drawn outline (after the twin averaging) and is flagged only
                         because its printed labels were applied exactly (labels win; the card's drawing and its own
                         numbers differ), or the labels moved it more than 0.25";
      twin_asymmetric  - the card draws this piece and its 180-degree twin more than 0.25" (or 1 degree) out of point
                         symmetry (every layout is point-symmetric; the twins are averaged, or the labelled twin wins);
      contact_kept     - the piece was moved to keep a contact the card draws (two pieces drawn touching);
      moved_with_group - the printed labels of a piece drawn touching it moved it with that piece (one rigid group);
      outline_not_template - the card's outline of this piece is not the piece's shape (no placement fits it within
                         0.25": straight rubble edges), a property of the card alone;
      single_icon      - the card shows one icon of a symmetric pair (page 44's expansion objectives);
      no_card_art / art_not_calibrated - a feature the card draws no art for, or draws with an image no other card uses
                         (it keeps the data's place on its footprint);
      contact_not_kept / label_limited - a pair the card draws touching that the rebuild could not keep touching, with
                         its reason recorded.
    Anything else is 'UNEXPLAINED'."""
    e = fix.get(res.get('id'))
    out = []
    if not e:
        return out
    prov = e.get('provenance', {})
    lvd = e.get('label_vs_drawing', [])

    def lvd_on(pid):
        return [x for x in lvd if x.get('piece') == pid or (isinstance(x.get('piece'), list) and pid in x['piece'])]

    for fp in res.get('footprints', []):
        if not fp.get('flagged'):
            continue
        pid = fp['id']
        pr = prov.get(pid, {})
        tw = pr.get('twin')
        why = []
        for q in (pid, tw):
            for x in lvd_on(q) if q else []:
                why.append('label_vs_drawing: %s %s on %s is drawn %s' % (x['label'], x.get('from'), q, x['drawn']))
        pre = pr.get('err_before_labels') or {}
        sh = pr.get('label_shift')
        if pre and not pre.get('flagged') and sh:
            why.append('labels_move_piece: within %.2f" of its drawn outline before the printed labels were applied exactly '
                       '(shift %.2f, %.2f"); %.2f" after' % (pre['corner'], sh[0], sh[1],
                                                           max(fp.get('max_corner_err_in') or 0, fp.get('max_edge_corner_err_in') or 0)))
        elif sh and math.hypot(sh[0], sh[1]) > CORNER_TOL:
            why.append('labels_move_piece: the printed labels move it (%.2f, %.2f)" from its drawn outline' % (sh[0], sh[1]))
        cs = pr.get('contact_shift')
        if cs and math.hypot(cs[0], cs[1]) > 0.05:
            why.append('contact_kept: moved (%.2f, %.2f)" to keep the contact the card draws with %s (the twin averaging or '
                       'the template fit had opened or closed it)' % (cs[0], cs[1], ', '.join(sorted(pr.get('drawn_contacts', {})))))
        mw = pr.get('moved_with')
        if mw and sh and math.hypot(sh[0], sh[1]) > 0.05:
            why.append('moved_with_group: the printed labels of the pieces drawn touching it (%s) moved it with them' % ', '.join(mw))
        if ((pr.get('outline') or {}).get('fit_max') or 0) > CORNER_TOL:
            why.append('outline_not_template: the card\'s own outline is not this piece\'s shape (best rigid fit leaves '
                       '%.2f"; straight rubble edges)' % pr['outline']['fit_max'])
        if (pr.get('twin_gap_in') or 0) > CORNER_TOL or (pr.get('twin_rotation_diff_deg') or 0) > ROT_TOL:
            why.append('twin_asymmetric: the card draws it %.2f" / %.1f deg out of symmetry with %s' % (
                pr.get('twin_gap_in') or 0, pr.get('twin_rotation_diff_deg') or 0, tw))
        out.append({'kind': 'footprint', 'id': pid, 'flag': fp.get('reasons'), 'documented': bool(why),
                    'why': why or ['UNEXPLAINED']})
    for g in res.get('guides', []):
        if not g.get('flagged'):
            continue
        doc = [x for x in lvd if x.get('label') == g.get('label') and x.get('from') == g.get('from')]
        out.append({'kind': 'label', 'id': '%s %s' % (g.get('label'), g.get('from')), 'documented': bool(doc),
                    'why': ['label_vs_drawing: drawn %s' % doc[0]['drawn']] if doc else ['UNEXPLAINED']})
    counts = res.get('objective_counts', {})
    for role, c in counts.items():
        if c['pdf'] != c['data']:
            single = any(isinstance(v, dict) and v.get('icon') is None and 'no icon' in (v.get('host_from') or '')
                         for k, v in prov.items() if k.startswith('objective:'))
            out.append({'kind': 'objective_count', 'id': role, 'documented': single and c['pdf'] == c['data'] - 1,
                        'why': ['single_icon: the card shows %d %s icon(s) for %d symmetric objectives; the other is on '
                                'the twin of the shown one\'s host' % (c['pdf'], role, c['data'])] if single else ['UNEXPLAINED']})
    for x in (res.get('walls') or {}).get('flagged', []):
        pr = prov.get(x['id'], {}) if x['kind'] == 'feature' else {}
        why = []
        if pr.get('no_card_art'):
            why.append('no_card_art: the card draws no art image for this piece; it keeps the data\'s place on its footprint')
        if pr.get('art_not_calibrated'):
            why.append('art_not_calibrated: the card draws it with image %s, which no other card uses (too few samples to '
                       'place it from); it keeps the data\'s place on its footprint' % pr['art_not_calibrated'])
        out.append({'kind': x['kind'], 'id': x['id'], 'documented': bool(why), 'why': why or ['UNEXPLAINED: ' + x['why']]})
    for c in res.get('contacts') or []:
        if not c['flagged']:
            continue
        a, b = c['pair']
        why = ['contact_not_kept: %s' % n for n in e.get('notes', []) if a in n and b in n and 'apart' in n]
        for q in (a, b):
            for lim in prov.get(q, {}).get('label_limited', []):
                why.append('label_limited: the labels moved %s only %.0f%% of the way (it would push into %s)' % (q, 100 * lim['applied_fraction'], lim['by']))
        out.append({'kind': 'contact', 'id': '%s~%s' % (a, b), 'documented': bool(why),
                    'why': why or ['UNEXPLAINED: drawn %.2f" apart, %.2f" in the data' % (c['drawn_gap'], c['data_gap'])]})
    for o in res.get('objectives', []):
        if o.get('flagged'):
            op = prov.get('objective:%s' % o.get('id'), {})
            single = o.get('pdf') is None and op and op.get('icon') is None
            out.append({'kind': 'objective', 'id': o.get('id'), 'documented': bool(single),
                        'why': ['single_icon: %s' % op.get('host_from')] if single else ['UNEXPLAINED: %s' % o.get('note', '')]})
    return out


# ---------------------------------------------------------------------------------------------- overlays
def draw_overlay(doc, pno, pg, res, ctx, path):
    page = doc[pno]
    frame = ctx['frame']
    tp = lambda p: pg.to_pt(frame_map(frame, p))
    shape = page.new_shape()
    lay = ctx['lay']
    flagged = {e['id'] for e in res['footprints'] if e.get('flagged')}
    for p in lay['pieces']:
        pts = [tp(tuple(v)) for v in p['poly']]
        if p['cls'] != 'area':
            shape.draw_polyline(pts + [pts[0]])
            shape.finish(color=(0.0, 0.75, 1.0), width=0.5, closePath=True)
    for p in lay['pieces']:
        if p['cls'] != 'area':
            continue
        pts = [tp(tuple(v)) for v in p['poly']]
        shape.draw_polyline(pts + [pts[0]])
        bad = p['id'] in flagged
        shape.finish(color=(1.0, 0.45, 0.0) if bad else (1.0, 0.0, 1.0), width=1.6 if bad else 0.9, closePath=True)
    for o in lay.get('objectives', []):
        c = tp((o['x'], o['y']))
        rr = 0.5 * pg.sx
        shape.draw_circle(c, rr)
        shape.draw_line((c[0] - rr * 1.4, c[1]), (c[0] + rr * 1.4, c[1]))
        shape.draw_line((c[0], c[1] - rr * 1.4), (c[0], c[1] + rr * 1.4))
        shape.finish(color=(1.0, 0.0, 1.0), width=0.9)
    shape.commit()
    for e in res['footprints']:
        if not e.get('flagged'):
            continue
        p = next(q for q in lay['pieces'] if q['id'] == e['id'])
        c = tp(poly_centroid([tuple(v) for v in p['poly']]))
        txt = '%s %s' % (e['id'], ('%.2f"' % e['max_corner_err_in']) if e.get('max_corner_err_in') is not None else 'unmatched')
        page.insert_text((c[0] - 30, c[1]), txt, fontsize=5.5, color=(1.0, 0.45, 0.0))
    for m in res.get('pdf_outlines_without_data', []):
        c = tp(tuple(m['centre']))
        page.insert_text((c[0] - 25, c[1]), 'NO DATA AREA', fontsize=6, color=(1.0, 0.0, 0.0))
    legend = ('%s  p%d  frame=%s  magenta=data footprint/objective, orange=flagged footprint, cyan=data walls; '
              'max footprint err %s"' % (res['id'], res['page'], frame, res.get('max_footprint_err_in')))
    page.insert_text((20, 18), legend, fontsize=7, color=(0.8, 0.0, 0.8))
    if res.get('issues'):
        y = 28
        for t in res['issues'][:8]:
            page.insert_text((20, y), t[:150], fontsize=6, color=(0.9, 0.3, 0.0))
            y += 8
    page.get_pixmap(dpi=150).save(path)


# ------------------------------------------------------------------------------------------------- main
def parse_pages(s, n):
    out = []
    for part in s.split(','):
        if '-' in part:
            a, b = part.split('-')
            out += list(range(int(a), int(b) + 1))
        else:
            out.append(int(part))
    return [p for p in out if 1 <= p <= n]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    repo = os.path.dirname(os.path.dirname(here))
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('pdf', help='Event Companion PDF (v1.2 or later), see the header for the URL')
    ap.add_argument('--data', default=os.path.join(repo, 'web', 'packages', 'data', 'src', 'terrain-11e.mjs'))
    ap.add_argument('--json', default=None, help='write the machine-readable result here')
    ap.add_argument('--overlays', default=None, help='directory for <layoutId>.png overlays (150 dpi)')
    ap.add_argument('--pages', default='9-53')
    ap.add_argument('--only', default=None, help='audit only this layout id')
    ap.add_argument('--frame', default=None, choices=FRAMES, help='force a frame instead of the best-scoring one')
    ap.add_argument('--explain', default=None, help="the rebuild's corrections file (see the header); 'none' to skip")
    args = ap.parse_args()
    fixfile = args.explain or os.path.join(repo, 'server', 'tools', 'data', 'terrain-11e-pdf-layouts.json')
    fix = {}
    if args.explain != 'none' and (args.explain or args.data.endswith('terrain-11e.mjs')) and os.path.exists(fixfile):
        with open(fixfile, encoding='utf-8') as f:
            fix = json.load(f)['layouts']

    with open(args.pdf, 'rb') as f:
        sha = hashlib.sha256(f.read()).hexdigest()
    doc = pymupdf.open(args.pdf)
    odoc = pymupdf.open(args.pdf) if args.overlays else None
    if args.overlays:
        os.makedirs(args.overlays, exist_ok=True)
    data = load_data(args.data)
    results = []
    for pno1 in parse_pages(args.pages, doc.page_count):
        pg = Page(doc, pno1 - 1)
        res, ctx = audit_page(pg, data, args.frame)
        if args.only and res.get('id') != args.only:
            continue
        if fix:
            res['flag_explanations'] = explain_flags(res, fix)
        res['board_pt'] = [r2(v) for v in pg.board_pt]
        res['scale_pt_per_in'] = [r2(pg.sx, 4), r2(pg.sy, 4)]
        results.append(res)
        if odoc is not None and ctx is not None:
            draw_overlay(odoc, pno1 - 1, pg, res, ctx, os.path.join(args.overlays, '%s.png' % res['id']))
        fp = res.get('footprints') or []
        print('p%-3d %-40s %s frame=%-8s fp %2d/%2d max %5s" flagged=%-3s obj %s zones %s %s' % (
            res['page'], res.get('id'), res.get('letter'), res.get('frame'),
            res.get('footprints_matched', 0), len(fp), res.get('max_footprint_err_in'),
            len(res.get('footprints_flagged_ids', [])), 'FLAG' if res.get('objectives_flagged') else 'ok',
            'ok' if (res.get('zones') or {}).get('ok') else 'FLAG', 'FLAGGED' if res.get('flagged') else ''))
        for t in res.get('issues', []):
            print('      - ' + t)
        for x in res.get('flag_explanations', []):
            print('      = %s %s: %s' % (x['kind'], x['id'], ' | '.join(x['why'])))
    ids = [r.get('id') for r in results]
    summary = {
        'pdf': {'file': os.path.basename(args.pdf), 'sha256': sha, 'pages': doc.page_count,
                'metadata_creation': doc.metadata.get('creationDate')},
        'data': os.path.relpath(args.data, repo) if args.data.startswith(repo) else args.data,
        'thresholds': {'corner_in': CORNER_TOL, 'rotation_deg': ROT_TOL, 'guide_label_vs_data_in': GUIDE_TOL},
        'layouts_audited': len(results),
        'layouts_flagged': sum(1 for r in results if r.get('flagged')),
        'footprints_flagged': sum(len(r.get('footprints_flagged_ids', [])) for r in results),
        'pdf_outlines_without_data': sum(len(r.get('pdf_outlines_without_data', [])) for r in results),
        'footprint_categories': {k: sum(r.get('footprint_categories', {}).get(k, 0) for r in results) for k in
                                 ('ok', 'contradicts_card_labels', 'labels_agree_drawing_differs', 'drawing_only_differs', 'no_pdf_outline')},
        'layouts_with_objective_issues': [r.get('id') for r in results if r.get('objectives_flagged')],
        'layouts_with_zone_issues': [r.get('id') for r in results if not (r.get('zones') or {}).get('ok')],
        'frames': {f: sum(1 for r in results if r.get('frame') == f) for f in FRAMES},
        'frame_identity_rot180_ties': sum(1 for r in results if r.get('frame_identity_rot180_tie')),
        'duplicate_ids': sorted({i for i in ids if ids.count(i) > 1 and i}),
        'labels_flagged': sum(sum(1 for g in r.get('guides', []) if g.get('flagged')) for r in results),
        'features_flagged': sum(sum(1 for x in (r.get('walls') or {}).get('flagged', []) if x['kind'] == 'feature') for r in results),
        'card_art_without_feature': sum(sum(1 for x in (r.get('walls') or {}).get('flagged', []) if x['kind'] == 'art') for r in results),
        'features_on_card_art': '%d of %d' % (sum(sum(1 for x in (r.get('walls') or {}).get('rows', []) if not x['flagged']) for r in results),
                                              sum((r.get('walls') or {}).get('n_features', 0) for r in results)),
        'contacts_drawn': sum(len(r.get('contacts') or []) for r in results),
        'contacts_flagged': sum(sum(1 for c in r.get('contacts') or [] if c['flagged']) for r in results),
        'flags_documented_by_rebuild': sum(sum(1 for x in r.get('flag_explanations', []) if x['documented']) for r in results) if fix else None,
        'flags_unexplained': sum(sum(1 for x in r.get('flag_explanations', []) if not x['documented']) for r in results) if fix else None,
        'data_layouts_not_on_any_page': sorted({l['id'] for l in data['LAYOUTS']} - set(ids)) if not args.only else [],
    }
    print(json.dumps(summary, indent=1))
    if args.json:
        # summary pretty-printed; one compact line per layout (diffable per card, ~40% smaller than indented)
        with open(args.json, 'w', encoding='utf-8') as f:
            f.write('{\n"summary": %s,\n"layouts": [\n' % json.dumps(summary, indent=1))
            f.write(',\n'.join(json.dumps(r, separators=(',', ':')) for r in results))
            f.write('\n]\n}\n')


if __name__ == '__main__':
    main()
