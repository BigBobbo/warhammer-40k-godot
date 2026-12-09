"""Snap twin pairs onto the guide-line dots printed at their corners (the printed dimensions measure to them)."""
import math
import cv2
import numpy as np

W, H = 44.0, 60.0


def dot_near(im, fr, v, win=0.35):
    """Centre (inches) of a round black or white dot within `win` of v, or None."""
    px, py = fr.to_px(*v)
    rr = int(win * fr.sx) + 8
    x0, y0 = max(0, int(px - rr)), max(0, int(py - rr))
    sub = im[y0:int(py + rr), x0:int(px + rr)]
    if sub.size == 0:
        return None
    mean = sub.mean(2); sat = sub.max(2) - sub.min(2)
    best = None
    for m in ((mean < 70) & (sat < 40), (mean > 236) & (sat < 25)):
        m = m.astype(np.uint8)
        d = 0.32 * fr.sx                    # nominal dot diameter
        k = max(3, int(round(d * 0.55))) | 1
        op = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
        n, lab, st, cen = cv2.connectedComponentsWithStats(op, 8)
        for i in range(1, n):
            w, h, a = st[i, 2], st[i, 3], st[i, 4]
            if not (0.6 * d <= w <= 1.35 * d and 0.6 * d <= h <= 1.35 * d) or a < 0.6 * w * h or abs(w - h) > 0.3 * max(w, h):
                continue
            c = fr.to_in(x0 + cen[i][0], y0 + cen[i][1])
            dd = math.dist(c, v)
            if dd <= win and (best is None or dd < best[0]):
                best = (dd, c)
    return best[1] if best else None


def snap_pairs(im, fr, areas, log=print, max_shift=0.3):
    """areas: list of dicts with 'poly' (twins consecutive as built). Moves each twin pair by one least-squares
    translation (twin turned 180 degrees) so their corners meet the dots found next to them."""
    byid = {}
    done = set()
    for i, a in enumerate(areas):
        if i in done:
            continue
        tw = next((j for j, b in enumerate(areas) if j != i and j not in done and b['tpl'] == a['tpl'] and
                   all(min(math.dist((W - x, H - y), q) for q in b['poly']) < 0.05 for x, y in a['poly'])), None)
        group = [i] + ([tw] if tw is not None else [])
        done |= set(group)
        resid = []
        for k in group:
            sgn = 1 if k == i else -1          # the twin's shift is the opposite (180-degree turn)
            for v in areas[k]['poly']:
                d = dot_near(im, fr, v)
                if d:
                    resid.append(((d[0] - v[0]) * sgn, (d[1] - v[1]) * sgn))
        if not resid:
            continue
        dx = float(np.median([r[0] for r in resid])); dy = float(np.median([r[1] for r in resid]))
        spread = max(math.dist(r, (dx, dy)) for r in resid)
        if math.hypot(dx, dy) > max_shift or spread > 0.2:
            log('   snap %s: %d dots, shift (%.2f,%.2f) spread %.2f: not applied' % (a.get('id', a['tpl']), len(resid), dx, dy, spread))
            continue
        for k in group:
            sgn = 1 if k == i else -1
            areas[k]['poly'] = [(x + sgn * dx, y + sgn * dy) for x, y in areas[k]['poly']]
            areas[k]['snap'] = {'dots': len(resid), 'shift': [round(sgn * dx, 3), round(sgn * dy, 3)], 'spread': round(spread, 3)}
        log('   snap %s%s: %d dots, shift (%.2f,%.2f) spread %.2f' % (a.get('id', a['tpl']), ' + twin' if tw is not None else '', len(resid), dx, dy, spread))
    return areas


def _sat_depth(A, B):
    d = float('inf')
    for P in (A, B):
        for k in range(len(P)):
            a, b = P[k], P[(k + 1) % len(P)]
            l = math.dist(a, b)
            n = (-(b[1] - a[1]) / l, (b[0] - a[0]) / l)
            pa = [p[0] * n[0] + p[1] * n[1] for p in A]
            pb = [p[0] * n[0] + p[1] * n[1] for p in B]
            o = min(max(pa), max(pb)) - max(min(pa), min(pb))
            if o <= 0:
                return 0.0
            d = min(d, o)
    return d


def snap_whole_inches(areas, log=print, tol=0.12):
    """A square piece (edges along the table's) whose edge lies within tol of a whole inch from the table edge moves
    onto it, twin with it: the cards dimension square pieces in whole inches (p16's large ruin, printed 4" and 5",
    read 4.05" and 5.08" off the raster). Not where the move would push it into another area."""
    done = set()
    for i, a in enumerate(areas):
        if i in done:
            continue
        tw = next((j for j, b in enumerate(areas) if j != i and j not in done and b['tpl'] == a['tpl'] and
                   all(min(math.dist((W - x, H - y), q) for q in b['poly']) < 0.05 for x, y in a['poly'])), None)
        group = [i] + ([tw] if tw is not None else [])
        done |= set(group)
        P = a['poly']
        if not all(min(abs(P[k][0] - P[k - 1][0]), abs(P[k][1] - P[k - 1][1])) < 0.02 for k in range(len(P))):
            continue
        shift = []
        for ax in (0, 1):
            vals = [v[ax] for v in P]
            offs = [round(e) - e for e in (min(vals), max(vals))]
            o = min(offs, key=abs)
            shift.append(o if abs(o) <= tol else 0.0)
        if math.hypot(*shift) < 0.005:
            continue
        moved = {k: [(x + (1 if k == i else -1) * shift[0], y + (1 if k == i else -1) * shift[1]) for x, y in areas[k]['poly']] for k in group}
        others = [j for j in range(len(areas)) if j not in group]
        worse = [(areas[k]['id'], areas[j]['id']) for k in group for j in others
                 if _sat_depth(moved[k], areas[j]['poly']) > max(0.02, _sat_depth(areas[k]['poly'], areas[j]['poly']) + 0.005)]
        if worse:
            log('   whole-inch %s: shift (%.2f,%.2f) would overlap %s: not applied' % (a['id'], shift[0], shift[1], worse))
            continue
        for k in group:
            sgn = 1 if k == i else -1
            areas[k]['poly'] = moved[k]
            th, tx, ty = areas[k]['pose']
            areas[k]['pose'] = (th, tx + sgn * shift[0], ty + sgn * shift[1])
            areas[k]['whole_inch'] = [round(sgn * shift[0], 3), round(sgn * shift[1], 3)]
        log('   whole-inch %s%s: shift (%.2f,%.2f)' % (a['id'], ' + twin' if tw is not None else '', shift[0], shift[1]))
    return areas
