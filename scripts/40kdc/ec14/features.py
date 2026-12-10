"""Walls and features for the new areas: each area takes the feature kit of a donor area of the same template from the
current (v1.2-card) data, in the pose (one of the template's symmetries) whose features best cover the card's art
(green = dense, yellow = light), then each feature is nudged onto its art. Twins share the choice (180-degree turn)."""
import math
import cv2
import numpy as np
import fit as F

R = 8.0
W, H = 44.0, 60.0


def art_masks(im, fr, icons):
    r, g, b = im[:, :, 0], im[:, :, 1], im[:, :, 2]
    green = (g > r + 50) & (g > 70) & (b > r + 30) & (g >= b - 5)
    yellow = (r > 110) & (r - b > 55) & (g > b + 15) & (g < r - 10) & (r - g < 75)
    nx, ny = int(W * R), int(H * R)
    mx = (fr.x0 + (np.arange(nx) + 0.5) / R * fr.sx).astype(np.float32)
    my = (fr.y0 + (np.arange(ny) + 0.5) / R * fr.sy).astype(np.float32)
    MX, MY = np.meshgrid(mx, my)
    gb = cv2.remap(green.astype(np.float32), MX, MY, cv2.INTER_AREA if False else cv2.INTER_LINEAR)
    yb = cv2.remap(yellow.astype(np.float32), MX, MY, cv2.INTER_LINEAR)
    # objective icons are teal too: blank them (and the letter discs are part of the ruin art, kept)
    for h in icons:
        x, y = h['in']
        cv2.circle(gb, (int(x * R), int(y * R)), int(1.75 * R), 0, -1)
        cv2.circle(yb, (int(x * R), int(y * R)), int(1.75 * R), 0, -1)
    return (gb > 0.35).astype(np.float32), (yb > 0.35).astype(np.float32)


def area_pose(poly, tpl):
    """(th, tx, ty, mirror) such that F.place(TEMPLATES[tpl], ...) reproduces poly (any vertex order), + residual."""
    T = F.TEMPLATES[tpl]
    n = len(T)
    P = np.array(poly, float)
    best = None
    for mir in (False, True):
        Tm = np.array([(x, -y) if mir else (x, y) for x, y in T])
        for sh in range(n):
            for rev in (False, True):
                idx = [(sh + (-k if rev else k)) % n for k in range(n)]
                Q = P[idx]
                ms, md = Tm.mean(0), Q.mean(0)
                a, b = Tm - ms, Q - md
                th = math.atan2((a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]).sum(), (a * b).sum())
                c, s = math.cos(th), math.sin(th)
                rot = np.stack([c * a[:, 0] - s * a[:, 1], s * a[:, 0] + c * a[:, 1]], 1)
                res = np.abs(rot - b).max()
                # pose about the template origin
                t = md - np.array([c * ms[0] - s * ms[1], s * ms[0] + c * ms[1]])
                if best is None or res < best[0]:
                    best = (res, (th, t[0], t[1]), mir)
    return best


def to_local(pts, pose, mirror):
    th, tx, ty = pose
    c, s = math.cos(-th), math.sin(-th)
    out = []
    for x, y in pts:
        x0, y0 = x - tx, y - ty
        lx, ly = c * x0 - s * y0, s * x0 + c * y0
        out.append((lx, -ly if mirror else ly))
    return out


def build_donors(layouts):
    """template -> list of kits; a kit = [(kind, cat, h, height, traits, local poly)]"""
    donors = {}
    for L in layouts:
        areas = {p['id']: p for p in L['pieces'] if p['cls'] == 'area'}
        kids = {}
        for p in L['pieces']:
            if p['cls'] == 'feature' and p.get('parent') in areas:
                kids.setdefault(p['parent'], []).append(p)
        for aid, a in areas.items():
            tpl = next(t for t in F.TEMPLATES if t != 'block' and aid.startswith('area-' + t + '-'))
            res, pose, mir = area_pose(a['poly'], tpl)
            if res > 0.1:
                continue
            kit = []
            for f in kids.get(aid, []):
                kind = re_kind(f['id'])
                kit.append({'kind': kind, 'cat': f['cat'], 'h': f['h'], 'height': f['height'], 'traits': f['traits'],
                            'local': to_local(f['poly'], pose, mir), 'mirror_src': mir})
            donors.setdefault(tpl, []).append({'from': '%s/%s' % (L['id'], aid), 'kit': kit,
                                               'props': {k: a[k] for k in ('cat', 'h', 'height', 'traits')}})
    return donors


def re_kind(fid):
    import re
    return re.sub(r'-\d+$', '', fid)


MIRROR_KIND = {'corner-ruin-left': 'corner-ruin-right', 'corner-ruin-right': 'corner-ruin-left',
               'corner-ruin-balanced-left': 'corner-ruin-balanced-right', 'corner-ruin-balanced-right': 'corner-ruin-balanced-left'}


def variants(tpl):
    """Template symmetries as (extra turn, flip local y). A flip mirrors the kit (left/right ruins swap)."""
    if tpl == 'trapezoid':
        return [(0.0, False)]
    return [(0.0, False), (math.pi, False), (0.0, True), (math.pi, True)]


def kit_world(kit, area_pose_, area_mirror, var):
    turn, flip = var
    th, tx, ty = area_pose_
    out = []
    for f in kit:
        loc = f['local']
        if flip:
            loc = [(x, -y) for x, y in loc]
        if turn:
            loc = [(-x, -y) for x, y in loc]
        world = F.place(loc, (th, tx, ty), area_mirror)
        kind = f['kind']
        flipped = bool(flip) ^ bool(area_mirror) ^ bool(f['mirror_src'])
        if flipped:
            kind = MIRROR_KIND.get(kind, kind)
        out.append(dict(f, kind=kind, poly=world, flipped=flipped))
    return out


OFF = [0.0, 0.0]


def raster(shape, poly):
    im = np.zeros(shape, np.uint8)
    cv2.fillPoly(im, [np.round(np.array([[(x - OFF[0]) * R, (y - OFF[1]) * R] for x, y in poly]) * 16).astype(np.int32)], 1, shift=4)
    return im.astype(np.float32)


def crop(gm, ym, area_polys, pad=1.5):
    xs = [x for p in area_polys for x, _ in p]; ys = [y for p in area_polys for _, y in p]
    x0, y0 = max(0.0, min(xs) - pad), max(0.0, min(ys) - pad)
    x1, y1 = min(W, max(xs) + pad), min(H, max(ys) + pad)
    i0, j0, i1, j1 = int(x0 * R), int(y0 * R), int(math.ceil(x1 * R)), int(math.ceil(y1 * R))
    OFF[0], OFF[1] = i0 / R, j0 / R
    return gm[j0:j1, i0:i1], ym[j0:j1, i0:i1]


def kit_score(feats, gm, ym, area_poly):
    """Art covered by the kit's features minus feature area off the art, per colour, inside the area (+0.5")."""
    shape = gm.shape
    am = cv2.dilate(raster(shape, area_poly), np.ones((3, 3), np.uint8), iterations=int(0.5 * R))
    s = 0.0
    for colour, m in (('dense', gm), ('light', ym)):
        r = np.zeros(shape, np.float32)
        for f in feats:
            if f['cat'] == colour:
                r = np.maximum(r, raster(shape, f['poly']))
        rd = cv2.dilate(r, np.ones((3, 3), np.uint8), iterations=2)
        art = m * am
        md = cv2.dilate(art, np.ones((3, 3), np.uint8), iterations=2)
        a_tot = art.sum()
        covered = (art * rd).sum() / max(1.0, a_tot)
        off = (r * (1 - md)).sum() / max(1.0, r.sum())
        if a_tot < 2 and r.sum() < 2:
            continue
        s += covered - off
    return s


def _seg(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / max(1e-12, dx * dx + dy * dy)))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def _inside(x, y, poly):
    ins = False
    n = len(poly)
    for i in range(n):
        x0, y0 = poly[i]; x1, y1 = poly[(i + 1) % n]
        if (y0 > y) != (y1 > y) and x < (x1 - x0) * (y - y0) / (y1 - y0) + x0:
            ins = not ins
    return ins


def overhang(poly, area):
    """How far the feature's worst corner is outside the area (0 when all inside)."""
    return max(0.0 if _inside(x, y, area) else min(_seg((x, y), area[i - 1], area[i]) for i in range(len(area))) for x, y in poly)


def nudge(f, m, area_poly, shape):
    """Move one feature (<= 0.6", <= 6 degrees) onto its art, never further off its area than the kit had it (and at
    most 0.6": catwalks overhang their short line by 0.5" by design)."""
    allow = max(0.05, min(0.6, overhang(f['poly'], area_poly) + 0.02))
    best = None
    am = raster(shape, area_poly)
    xs = [p[0] for p in f['poly']]; ys = [p[1] for p in f['poly']]
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    for dth in (-6, -3, 0, 3, 6):
        c, s = math.cos(math.radians(dth)), math.sin(math.radians(dth))
        rp = [(cx + c * (x - cx) - s * (y - cy), cy + s * (x - cx) + c * (y - cy)) for x, y in f['poly']]
        for dx in np.arange(-0.6, 0.61, 0.125):
            for dy in np.arange(-0.6, 0.61, 0.125):
                p = [(x + dx, y + dy) for x, y in rp]
                if overhang(p, area_poly) > allow:
                    continue
                r = raster(shape, p)
                tot = r.sum()
                if tot < 1:
                    continue
                on = (r * m).sum() / tot
                inside = (r * am).sum() / tot
                v = on - 0.02 * (abs(dx) + abs(dy)) - 0.002 * abs(dth) - 2.0 * max(0.0, 0.97 - inside)
                if best is None or v > best[0]:
                    best = (v, p, (dx, dy, dth), on)
    return best


def unique_kits(donors):
    out = {}
    for tpl, lst in donors.items():
        seen = {}
        for d in lst:
            key = tuple(sorted((f['kind'], tuple(round(v * 2) / 2 for xy in f['local'] for v in xy)) for f in d['kit']))
            if key not in seen:
                seen[key] = dict(d, n=1)
            else:
                seen[key]['n'] += 1
        out[tpl] = list(seen.values())
    return out


# every card carries the same 28 walls and features (a ruin and its mirror image are one piece)
KIT_COUNTS = {'barricade': 4, 'catwalk': 2, 'corner-ruin': 4, 'corner-ruin-balanced': 4, 'corner-short': 6,
              'corner-tiny': 2, 'gantry': 2, 'generator': 2, 'pipe': 2}
_CLASSES = sorted(KIT_COUNTS)


def piece_class(kind):
    import re
    return re.sub(r'-(left|right)$', '', kind)


def _signature(kit, n):
    c = [0] * len(_CLASSES)
    for f in kit:
        c[_CLASSES.index(piece_class(f['kind']))] += n
    return tuple(c)


def choose_kits(per_pair, log=print):
    """per_pair: [[(score, donor, var, feats_all, signature)]] -> one choice per pair, best total score such that the
    card carries exactly KIT_COUNTS (a kit scored alone can take a long ruin's art for a balanced one's: both are L's)."""
    target = tuple(KIT_COUNTS[k] for k in _CLASSES)
    states = {tuple([0] * len(_CLASSES)): (0.0, [])}
    for cands in per_pair:
        best_sig = {}
        for c in cands:
            if c[4] not in best_sig or c[0] > best_sig[c[4]][0]:
                best_sig[c[4]] = c
        nxt = {}
        for st, (sc, ch) in states.items():
            for sig, c in best_sig.items():
                ns = tuple(a + b for a, b in zip(st, sig))
                if any(a > t for a, t in zip(ns, target)):
                    continue
                v = sc + c[0]
                if ns not in nxt or v > nxt[ns][0]:
                    nxt[ns] = (v, ch + [c])
        states = nxt
    if target in states:
        free = sum(max(cands, key=lambda c: c[0])[0] for cands in per_pair)
        log('   kits chosen for the card\'s 28 pieces: score %.2f (each area\'s own best %.2f)' % (states[target][0], free))
        return states[target][1]
    log('   WARNING: no kit choice gives the card\'s 28 pieces: each area keeps its own best kit')
    return [max(cands, key=lambda c: c[0]) for cands in per_pair]


def place_features(area_pairs, donors, gm_full, ym_full, log=print):
    """area_pairs: [(a, b or None)] with a/b = {'tpl','pose','mirror','poly'}. Returns [(area, [features])]."""
    out = []
    per_pair = []
    for a, b in area_pairs:
        group = [a] + ([b] if b else [])
        cands = []
        for d in donors[a['tpl']]:
            for var in variants(a['tpl']):
                tot = 0.0
                feats_all = []
                for ar in group:
                    gm, ym = crop(gm_full, ym_full, [ar['poly']])
                    fs = kit_world(d['kit'], ar['pose'], ar['mirror'], var)
                    tot += kit_score(fs, gm, ym, ar['poly'])
                    feats_all.append(fs)
                cands.append((tot, d, var, feats_all, _signature(d['kit'], len(group))))
        per_pair.append(cands)
    chosen = choose_kits(per_pair, log=log)
    for (a, b), best in zip(area_pairs, chosen):
        group = [a] + ([b] if b else [])
        tot, d, var, feats_all, _ = best
        for ar in group:
            ar['props'] = d['props']   # the area's own category / height / traits come with its kit
        for fs in feats_all:
            for f in fs:
                f['kit_from'] = d['from']; f['kit_turn'] = round(math.degrees(var[0])); f['kit_flip'] = bool(var[1]); f['kit_score'] = round(tot / len(group), 3)
        log('   %s at (%.1f,%.1f): kit of %s (x%d) turn %d flip %d score %.2f' % (a['tpl'], a['pose'][1], a['pose'][2], d['from'], d['n'], round(math.degrees(var[0])), var[1], tot / len(group)))
        # nudge each feature of the first area onto its art; its twin gets the 180-degree turn of the result
        gm, ym = crop(gm_full, ym_full, [a['poly']])
        fa = []
        for f in feats_all[0]:
            m = gm if f['cat'] == 'dense' else ym
            r = nudge(f, m, a['poly'], gm.shape)
            if r and len(group) > 1:
                # the twin's view must agree: score the move on both
                pass
            moved = r[1] if r else f['poly']
            fa.append(dict(f, poly=moved, nudge=r[2] if r else None, on_art=round(r[3], 2) if r else None))
        # twin check: nudge the twin's copy independently and keep the move both agree on (average)
        if b:
            gm2, ym2 = crop(gm_full, ym_full, [b['poly']])
            fb = []
            for f, f0 in zip(fa, feats_all[1]):
                m2 = gm2 if f['cat'] == 'dense' else ym2
                r2 = nudge(f0, m2, b['poly'], gm2.shape)
                pa = f['poly']
                pb = [(W - x, H - y) for x, y in (r2[1] if r2 else f0['poly'])]
                avg = [((x1 + x2) / 2, (y1 + y2) / 2) for (x1, y1), (x2, y2) in zip(pa, pb)]
                f['poly'] = avg
                fb.append(dict(f0, poly=[(W - x, H - y) for x, y in avg], on_art=round(r2[3], 2) if r2 else None))
            out.append((b, fb))
        out.append((a, fa))
    return out


# ---- ruin outlines by hand: the card art decides (v1.2 audit: AB and CD art is always the right-hand balanced
# outline; EF and GH art either hand). A ruin is an L; its hand is the turn from its long leg to its short leg.
RUIN_LEGS = {'corner-ruin': (6.5, 3.0), 'corner-ruin-balanced': (5.0, 4.5)}


def _ruin_corner(poly, legs):
    """(outer corner, unit long-leg direction, unit short-leg direction) of an L outline, or None."""
    n = len(poly)
    L, S = legs
    for i in range(n):
        c, a, b = np.array(poly[i]), np.array(poly[i - 1]), np.array(poly[(i + 1) % n])
        la, lb = np.linalg.norm(a - c), np.linalg.norm(b - c)
        for lo, sh, ll in ((b, a, lb), (a, b, la)):
            ls = la + lb - ll
            if abs(ll - L) < 0.15 and abs(ls - S) < 0.15:
                return c, (lo - c) / ll, (sh - c) / ls
    return None


def ruin_hand(kind_family, poly):
    """'left' / 'right' as the app's SHAPES draw it (board inches, y down), or None if not an L of that family."""
    r = _ruin_corner(poly, RUIN_LEGS[kind_family])
    if r is None:
        return None
    _, lo, sh = r
    cross = lo[0] * sh[1] - lo[1] * sh[0]
    if kind_family == 'corner-ruin-balanced':
        return 'right' if cross < 0 else 'left'
    return 'left' if cross < 0 else 'right'


def mirror_ruin(kind_family, poly):
    """The other hand's outline on the same corner: reflected across the L's bisector (legs swap); winding kept."""
    c, lo, sh = _ruin_corner(poly, RUIN_LEGS[kind_family])
    u = lo + sh
    u = u / np.linalg.norm(u)
    R = 2 * np.outer(u, u) - np.eye(2)
    out = [tuple(c + R @ (np.array(p) - c)) for p in poly]
    return out[::-1]
