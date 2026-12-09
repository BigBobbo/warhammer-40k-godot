"""Global template search for the 16 terrain areas of a raster layout card (no component splitting).

Board-space maps at R px/inch: fg (footprint-ish pixels, majority smoothed) and edge (thin dark outline pixels).
For every template and angle the placement score at every position is
    coverage(interior) - 0.35 * fg(outer ring) + 0.6 * edge(outline band)
computed by correlation. Twin pairs (x, y, th) / (W-x, H-y, th+180) are collected per template (top 24 by score, non-max suppressed), then
the non-overlapping set that is exactly the kit (1 trapezoid pair, 2 large, 1 long-line, 2 medium and 2 short-line
pairs) with the best total score is chosen (branch and bound): a smaller template nested in a bigger piece cannot win,
because the bigger piece's own template then has nowhere else to go.
"""
import math
import cv2
import numpy as np
import fit as F
import mask as M

R = 8.0
W, H = 44.0, 60.0
ORDER = ['trapezoid', 'large', 'long-line', 'medium', 'short-line']


def board_maps(im, fr):
    fg = M.fg_mask(im).astype(np.float32)
    k = max(3, int(round(fr.sx * 0.2))) | 1
    fg = (cv2.blur(fg, (k, k)) > 0.5).astype(np.float32)
    mean = im.mean(2); sat = im.max(2) - im.min(2)
    dark = ((mean < 110) & (sat < 45)).astype(np.float32)
    # resample into board inches at R px/in
    nx, ny = int(W * R), int(H * R)
    mx = (fr.x0 + (np.arange(nx) + 0.5) / R * fr.sx).astype(np.float32)
    my = (fr.y0 + (np.arange(ny) + 0.5) / R * fr.sy).astype(np.float32)
    MX, MY = np.meshgrid(mx, my)
    fgb = cv2.remap(cv2.blur(fg, (3, 3)), MX, MY, cv2.INTER_LINEAR)
    # dark outlines are 1-2 px wide: max-pool before sampling so none is lost
    kk = max(1, int(fr.sx / R))
    dk = cv2.dilate(dark, np.ones((kk, kk), np.uint8))
    dkb = cv2.remap(dk, MX, MY, cv2.INTER_LINEAR)
    # keep inside the board
    m = np.zeros_like(fgb)
    b = max(1, int(round(0.12 * R)))
    m[b:-b, b:-b] = 1
    return fgb * m, dkb * m


def kernels(name, th, mirror):
    poly = F.place(F.TEMPLATES[name], (th, 0, 0), mirror)
    xs = [p[0] for p in poly]; ys = [p[1] for p in poly]
    ext = max(max(abs(v) for v in xs), max(abs(v) for v in ys)) + 0.6
    n = int(math.ceil(ext * R)) * 2 + 1
    c = n // 2
    pts = np.array([[c + x * R, c + y * R] for x, y in poly], np.float32)

    def fill(p):
        im = np.zeros((n, n), np.uint8)
        cv2.fillPoly(im, [np.round(p * 16).astype(np.int32)], 1, shift=4)
        return im
    full = fill(pts)
    inner = cv2.erode(full, np.ones((3, 3), np.uint8), iterations=max(1, int(0.15 * R)))
    outer = cv2.dilate(full, np.ones((3, 3), np.uint8), iterations=int(0.4 * R))
    near = cv2.dilate(full, np.ones((3, 3), np.uint8), iterations=int(0.12 * R))
    ring = (outer > 0) & ~(near > 0)
    band = cv2.dilate(full, np.ones((3, 3), np.uint8), iterations=1).astype(bool) & ~cv2.erode(full, np.ones((3, 3), np.uint8), iterations=1).astype(bool)
    f = lambda a: (a.astype(np.float32) / max(1, a.sum()))
    return f(inner > 0), f(ring), f(band)


def score_maps(fg, dk, name, th, mirror):
    ki, kr, kb = kernels(name, th, mirror)
    cov = cv2.filter2D(fg, -1, ki, borderType=cv2.BORDER_CONSTANT)
    ring = cv2.filter2D(fg, -1, kr, borderType=cv2.BORDER_CONSTANT)
    edge = cv2.filter2D(dk, -1, kb, borderType=cv2.BORDER_CONSTANT)
    return cov, cov - 0.35 * ring + 0.6 * edge


def poses(name):
    step = math.radians(2.0)
    full = name == 'trapezoid'
    n = int(round((2 * math.pi if full else math.pi) / step))
    out = []
    for mir in ((False, True) if full else (False,)):
        for i in range(n):
            out.append((i * step, mir))
    return out


def place_mask(shape, name, pose, mirror, grow=0.0):
    poly = F.place(F.TEMPLATES[name], pose, mirror)
    im = np.zeros(shape, np.uint8)
    cv2.fillPoly(im, [np.round(np.array([[x * R, y * R] for x, y in poly]) * 16).astype(np.int32)], 1, shift=4)
    if grow > 0:
        im = cv2.dilate(im, np.ones((3, 3), np.uint8), iterations=int(grow * R))
    return im > 0


def candidates(fg, dk, name, n=24, min_cov=0.80):
    """Top twin-pair placements of one template: per position the best angle, then non-max suppression."""
    best = None
    for th, mir in poses(name):
        cov, sc = score_maps(fg, dk, name, th, mir)
        if name == 'trapezoid':
            cov2, sc2 = score_maps(fg, dk, name, th + math.pi, mir)
        else:
            cov2, sc2 = cov, sc
        ok = (cov >= min_cov) & (cov2[::-1, ::-1] >= min_cov)
        pair = np.where(ok, np.minimum(sc, sc2[::-1, ::-1]), -9).astype(np.float32)
        if best is None:
            best = [pair, np.full(pair.shape, th, np.float32), np.full(pair.shape, mir, bool), cov.copy()]
        else:
            upd = pair > best[0]
            best[0][upd] = pair[upd]; best[1][upd] = th; best[2][upd] = mir; best[3][upd] = cov[upd]
    pair, ths, mirs, covs = best
    out = []
    p = pair.copy()
    rad = int(1.2 * R)
    while len(out) < n:
        j, i = np.unravel_index(np.argmax(p), p.shape)
        v = p[j, i]
        if v < -1:
            break
        x, y = (i + 0.5) / R, (j + 0.5) / R
        th, mir = float(ths[j, i]), bool(mirs[j, i])
        a = {'tpl': name, 'pose': (th, x, y), 'mirror': mir, 'search_score': round(float(v), 3), 'cov': round(float(covs[j, i]), 3)}
        b = {'tpl': name, 'pose': (th + math.pi, W - x, H - y), 'mirror': mir, 'search_score': round(float(v), 3)}
        p[max(0, j - rad):j + rad + 1, max(0, i - rad):i + rad + 1] = -9
        jj, ii = p.shape[0] - 1 - j, p.shape[1] - 1 - i
        p[max(0, jj - rad):jj + rad + 1, max(0, ii - rad):ii + rad + 1] = -9
        out.append((float(v), [a, b]))
    return out


def select(fg, dk, log=print):
    shape = fg.shape
    cands = {}
    for name in ORDER:
        cands[name] = candidates(fg, dk, name)
        log('   %s: %d candidate pairs, best %s' % (name, len(cands[name]), [round(c[0], 3) for c in cands[name][:4]]))
    masks = {}
    def mk(name, k):
        if (name, k) not in masks:
            v, pr = cands[name][k]
            masks[(name, k)] = [place_mask(shape, name, q['pose'], q['mirror']) for q in pr]
        return masks[(name, k)]
    def conflict(m1, m2):
        for a in m1:
            for b in m2:
                inter = (a & b).sum()
                if inter > 0.12 * min(a.sum(), b.sum()):
                    return True
        return False
    slots = []
    for name in ORDER:
        slots += [name] * (F.COUNTS[name] // 2)
    best = [None]
    ub = [max([c[0] for c in cands[nm]] or [-9]) for nm in slots]
    def rec(si, chosen, total, minidx):
        if best[0] is not None and total + sum(ub[si:]) <= best[0][0]:
            return
        if si == len(slots):
            best[0] = (total, list(chosen))
            return
        name = slots[si]
        start = minidx if si > 0 and slots[si - 1] == name else 0
        for k in range(start, len(cands[name])):
            v, pr = cands[name][k]
            m = mk(name, k)
            # the pair's own two pieces must not overlap (a piece on the centre is not a pair)
            if conflict([m[0]], [m[1]]):
                continue
            if any(conflict(m, mk(n2, k2)) for n2, k2 in chosen):
                continue
            chosen.append((name, k))
            rec(si + 1, chosen, total + v, k + 1)
            chosen.pop()
    rec(0, [], 0.0, 0)
    if best[0] is None:
        log('   ! no non-overlapping selection meets the kit counts')
        return []
    out = []
    for name, k in best[0][1]:
        v, pr = cands[name][k]
        log('   chose %s (%.2f,%.2f) %.0f deg%s score %.3f' % (name, pr[0]['pose'][1], pr[0]['pose'][2], math.degrees(pr[0]['pose'][0]), ' mirrored' if pr[0]['mirror'] else '', v))
        out += [dict(q) for q in pr]
    return out


def search2(im, fr, log=print):
    fg, dk = board_maps(im, fr)
    return select(fg, dk, log)
