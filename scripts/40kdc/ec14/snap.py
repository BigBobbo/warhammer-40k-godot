"""Snap twin pairs onto the guide-line dots printed at their corners (the printed dimensions measure to them)."""
import math
import cv2
import numpy as np

W, H = 44.0, 60.0


def dot_near(im, fr, v, win=0.35, loose=False):
    """Centre (inches) of a round black or white dot within `win` of v, or None."""
    px, py = fr.to_px(*v)
    rr = int(win * fr.sx) + 8
    x0, y0 = max(0, int(px - rr)), max(0, int(py - rr))
    sub = im[y0:int(py + rr), x0:int(px + rr)]
    if sub.size == 0:
        return None
    mean = sub.mean(2); sat = sub.max(2) - sub.min(2)
    best = None
    masks = ((mean < 70) & (sat < 40), (mean > 236) & (sat < 25))
    if loose:   # JPEG-softened dots on the v1.4 cards read ~220 with some chroma
        masks = ((mean < 85) & (sat < 50), (mean > 205) & (sat < 50))
    for m in masks:
        m = m.astype(np.uint8)
        d = 0.32 * fr.sx                    # nominal dot diameter
        k = max(3, int(round(d * 0.55))) | 1
        op = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
        n, lab, st, cen = cv2.connectedComponentsWithStats(op, 8)
        for i in range(1, n):
            w, h, a = st[i, 2], st[i, 3], st[i, 4]
            hi = 1.6 if loose else 1.35
            if not (0.6 * d <= w <= hi * d and 0.6 * d <= h <= hi * d) or a < 0.6 * w * h or abs(w - h) > 0.3 * max(w, h):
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


def snap_whole_inches(areas, log=print, tol=0.12, fixed=()):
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
            if (i, ax) in fixed:               # a printed label set this axis
                shift.append(0.0)
                continue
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


def _twin_of(areas, i, done):
    a = areas[i]
    return next((j for j, b in enumerate(areas) if j != i and j not in done and b['tpl'] == a['tpl'] and
                 all(min(math.dist((W - x, H - y), q) for q in b['poly']) < 0.05 for x, y in a['poly'])), None)


def snap_labels(areas, measures, log=print, corner_win=1.0, max_shift=1.0, max_turn=4.0, agree=0.1, dot_tol=0.2):
    """The printed dimensions win. Each measure ({'axis', 'edge', 'dot', 'value'} from labels.measures) is tied to the
    area corner its dot marks (the nearest corner within corner_win, and clearly nearer than any other), and gives
    that corner a place: on the measured axis the printed distance from the table edge, on the other the dot's own
    position (read off the raster, weighted half). Each twin pair is moved by one rigid motion - a translation, plus a
    turn about each piece's centre when two or more corners are tied (the twin taking the same turn and the opposite
    translation) - fitted to those places by least squares. A fit that cannot put every labelled corner within
    `agree` of its printed distance (or needs more than max_shift / max_turn) falls back to a translation of the
    labelled axes alone, reported in 'labels_not_met'. Returns the set of (area index, axis) the labels fixed, which
    whole-inch snapping leaves alone."""
    tied = {}
    corners = [(k, v) for k, a in enumerate(areas) for v in a['poly']]
    for m in measures:
        d = m['dot']
        near = sorted(((math.dist(v, d), k, v) for k, v in corners), key=lambda t: t[0])
        first = near[0] if near else None
        second = next((t for t in near[1:] if t[2] != first[2]), None) if first else None
        if first is None or first[0] > corner_win or (first[0] > 0.45 and second and second[0] < max(1.5 * first[0], first[0] + 0.3)):
            log('   label %s %s from %s at dot (%.2f,%.2f): no area corner there' % (m['label'], m['axis'], m['edge'], *d))
            continue
        ax = 0 if m['axis'] == 'x' else 1
        span = W if ax == 0 else H
        target = m['value'] if m['edge'] in ('left', 'top') else span - m['value']
        tied.setdefault(first[1], []).append((ax, first[2], target, m))
    fixed = set()
    done = set()
    for i in range(len(areas)):
        if i in done:
            continue
        tw = _twin_of(areas, i, done)
        group = [i] + ([tw] if tw is not None else [])
        done |= set(group)
        ties = [(k, ax, v, target, m) for k in group for ax, v, target, m in tied.get(k, [])]
        if not ties:
            continue
        sols = _fit_ties(areas, i, group, ties, max_shift, max_turn, agree, dot_tol)
        # twins stay point-symmetric even where a card's labels are not (p11: 21" and 18" for two twin mediums, 1"
        # apart from symmetric): the translation splits the difference, reported in labels_not_met
        sol, ok, notes = sols[0]
        if notes and notes[0].get('too_far'):
            log('   labels %s: shift (%.2f,%.2f) too far: not applied' % (areas[i]['id'], *notes[0]['too_far']))
            for k in group:
                areas[k]['labels_not_met'] = notes
            continue
        _apply(areas, i, group, sol, ties, notes, fixed, log)
    _push_clear(areas, fixed, log)
    # what moved must not now overlap another area
    for i, a in enumerate(areas):
        for j in range(i + 1, len(areas)):
            dep = _sat_depth(a['poly'], areas[j]['poly'])
            if dep > 0.02:
                log('   ! labels: %s overlaps %s by %.2f"' % (a['id'], areas[j]['id'], dep))
    return fixed


def _fit_ties(areas, i, group, ties, max_shift, max_turn, agree, dot_tol):
    """[(solution [dx, dy, turn], ok, notes)] for one rigid motion of `group` (i first, its twin opposite) meeting ties."""
    cen = {k: np.mean(areas[k]['poly'], axis=0) for k in group}
    rows, rhs, wts, kinds = [], [], [], []
    for k, ax, v, target, m in ties:
        sgn = 1 if k == i else -1
        c = cen[k]
        # x' = x - t (y - cy) + sgn dx ; y' = y + t (x - cx) + sgn dy
        for a2, want, w, kind in ((ax, target, 1.0, 'label'), (1 - ax, m['dot'][1 - ax], 0.5, 'dot')):
            rows.append([sgn, 0, -(v[1] - c[1])] if a2 == 0 else [0, sgn, v[0] - c[0]])
            rhs.append(want - v[a2]); wts.append(w); kinds.append(kind)
    R, y, w = np.array(rows, float), np.array(rhs, float), np.array(wts)
    ncorner = len({(k, tuple(v)) for k, _, v, _, _ in ties})
    lab = np.array([k == 'label' for k in kinds])
    rigid = None
    # a translation first; a turn only when that cannot meet the labels (square pieces stay square)
    for cols in ([0, 1], [0, 1, 2]) if ncorner >= 2 else ([0, 1],):
        sol = np.zeros(3)
        sol[cols] = np.linalg.lstsq(R[:, cols] * w[:, None], y * w, rcond=None)[0]
        # then the labelled axes exactly: the mean label residual per axis goes into the translation
        for ax in (0, 1):
            sel = [n for n in range(len(rows)) if lab[n] and rows[n][ax] != 0]
            if sel:
                sol[ax] += float(np.mean([(y[n] - R[n] @ sol) / R[n][ax] for n in sel]))
        res = np.abs(R @ sol - y)
        rigid = float(res.max())
        if (res[lab].max() <= agree and (res[~lab].max() if (~lab).any() else 0) <= dot_tol
                and math.hypot(sol[0], sol[1]) <= max_shift and abs(math.degrees(sol[2])) <= max_turn):
            return [(sol, True, [])]
    # the labelled axes alone, by translation (the mean over the labels per axis)
    sol = np.zeros(3)
    for ax in (0, 1):
        vals = [(target - v[ax]) * (1 if k == i else -1) for k, a2, v, target, _ in ties if a2 == ax]
        if vals:
            sol[ax] = float(np.mean(vals))
    if math.hypot(sol[0], sol[1]) > max_shift:
        return [(sol, False, [{'too_far': [round(float(v), 3) for v in sol[:2]]}])]
    res_l = [abs(target - (v[ax] + (1 if k == i else -1) * sol[ax])) for k, ax, v, target, _ in ties]
    if max(res_l) <= agree:
        return [(sol, True, [])]
    return [(sol, False, [{'worst': round(max(res_l), 3), 'rigid_fit_residual': round(rigid, 3),
                           'labels': sorted({'%s %s from %s' % (m['label'], m['axis'], m['edge']) for *_, m in ties})}])]


def _apply(areas, i, group, sol, ties, notes, fixed, log):
    cen = {k: np.mean(areas[k]['poly'], axis=0) for k in group}
    ncorner = len({(k, tuple(v)) for k, _, v, _, _ in ties})
    tw = group[1] if len(group) > 1 else None
    dx, dy, turn = float(sol[0]), float(sol[1]), float(sol[2])
    axes_fixed = {ax for _, ax, *_ in ties} | ({0, 1} if turn else set())
    for k in group:
        sgn = 1 if k == i else -1
        cx, cy = cen[k]
        co, si = math.cos(turn), math.sin(turn)
        rot = lambda x, y: (cx + co * (x - cx) - si * (y - cy), cy + si * (x - cx) + co * (y - cy))
        areas[k]['poly'] = [(rx + sgn * dx, ry + sgn * dy) for rx, ry in (rot(x, y) for x, y in areas[k]['poly'])]
        th, tx, ty = areas[k]['pose']
        rx, ry = rot(tx, ty)
        areas[k]['pose'] = (th + turn, rx + sgn * dx, ry + sgn * dy)
        areas[k]['labels'] = {'shift': [round(sgn * dx, 3), round(sgn * dy, 3)], 'turn_deg': round(math.degrees(turn), 3),
                              'printed': sorted({'%s %s from %s' % (m['label'], m['axis'], m['edge']) for *_, m in ties})}
        if notes:
            areas[k]['labels_not_met'] = notes
        for ax in axes_fixed:
            fixed.add((k, ax))
    log('   labels %s%s: %d labels on %d corners, shift (%.2f,%.2f) turn %.2f deg%s' % (
        areas[i]['id'], ' + twin' if tw is not None else '', len(ties), ncorner, dx, dy, math.degrees(turn),
        (' NOT MET %s' % notes) if notes else ''))


def _push_clear(areas, fixed, log, limit=0.4):
    """A piece the labels moved into a neighbour: the neighbour (with its twin) steps aside along an axis no label
    fixes for it, the least that clears, as long as that overlaps nothing else."""
    for i in range(len(areas)):
        for j in range(len(areas)):
            if i == j or _sat_depth(areas[i]['poly'], areas[j]['poly']) <= 0.02:
                continue
            if not any((i, ax) in fixed for ax in (0, 1)):
                continue                       # i was not placed by a label: leave it to the other order
            tw = _twin_of(areas, j, set())
            group = [j] + ([tw] if tw is not None and tw != i else [])
            best = None
            for ax in (0, 1):
                if (j, ax) in fixed:
                    continue
                for sgn in (1, -1):
                    for n in range(1, int(limit / 0.01) + 1):
                        d = sgn * n * 0.01
                        mv = {}
                        for k in group:
                            ks = 1 if k == j else -1
                            mv[k] = [(x + (ks * d if ax == 0 else 0), y + (ks * d if ax == 1 else 0)) for x, y in areas[k]['poly']]
                        if all(_sat_depth(mv[k], areas[o]['poly']) <= 0.005 for k in group for o in range(len(areas)) if o not in group):
                            if best is None or abs(d) < abs(best[1]):
                                best = (ax, d, mv)
                            break
            if best is None:
                continue
            ax, d, mv = best
            for k in group:
                ks = 1 if k == j else -1
                areas[k]['poly'] = mv[k]
                th, tx, ty = areas[k]['pose']
                areas[k]['pose'] = (th, tx + (ks * d if ax == 0 else 0), ty + (ks * d if ax == 1 else 0))
                areas[k]['pushed_clear'] = {'by': areas[i]['id'], 'axis': 'xy'[ax], 'shift': round(ks * d, 3)}
            log('   pushed %s%s %.2f" along %s clear of %s' % (areas[j]['id'], ' + twin' if len(group) > 1 else '', d, 'xy'[ax], areas[i]['id']))
