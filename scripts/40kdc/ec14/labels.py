"""The printed dimension labels of a v1.4 raster layout card: found, read and attached to the guide line
and the dot they measure.

A card prints its dimensions as a number with an inch mark ('4"', '17"') beside a thin straight guide line (white on
the deployment zones, black elsewhere) that runs from a battlefield edge, square to it, to a dot at a terrain piece's
corner. The digits are read by matching templates cut from a reference card (rebuild-v14-layouts.py: LABELS_AT);
find_labels() returns every label it can read; measures() pairs each with its line and dot: the dot's distance
from that edge is the printed number (checked against the drawn length of the line).
"""
import math
import cv2
import numpy as np

W, H = 44.0, 60.0


def _text_masks(im, fr=None):
    """(white text mask, black text mask): near-white / near-black, unsaturated pixels, without the long straight
    lines (guide lines, outlines square to the table) a label may touch."""
    mean = im.mean(2).astype(np.float32)
    sat = im.max(2) - im.min(2)
    # (against the local background: white text on the zones' red / blue, black text on the grey and beige)
    kb = int(1.2 * fr.sx) | 1 if fr is not None else 41
    bg = cv2.medianBlur(np.clip(mean, 0, 255).astype(np.uint8), kb).astype(np.float32)
    out = []
    for m in ((mean > 190) & (sat < 70) & (mean - bg > 70), (mean < 90) & (sat < 50) & (bg - mean > 70)):
        m = m.astype(np.uint8)
        if fr is not None:
            k = int(1.6 * fr.sx)
            lh = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((1, k), np.uint8))
            lv = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((k, 1), np.uint8))
            keep = m & (1 - (lh | lv))
            # a line through a label (p16's 26") cuts its strokes: bridge the cut, on the line only
            t = max(3, int(0.15 * fr.sx)) | 1
            m = keep | (cv2.morphologyEx(keep, cv2.MORPH_CLOSE, np.ones((t, 1), np.uint8)) & lh) \
                | (cv2.morphologyEx(keep, cv2.MORPH_CLOSE, np.ones((1, t), np.uint8)) & lv)
        out.append(m)
    return out


def _glyphs(mask, fr):
    """Connected components of glyph size (a digit ~0.85" tall at the cards' scale), as (x, y, w, h) boxes in px."""
    n, lab, st, _ = cv2.connectedComponentsWithStats(mask, 8)
    s = fr.sx
    out = []
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if 0.7 * s <= h <= 1.15 * s and 0.15 * s <= w <= 0.85 * s and a >= 0.2 * w * h and a <= 0.95 * w * h:
            out.append((x, y, w, h))
    return out


def _words(glyphs, fr):
    """Glyphs on one baseline, side by side, grouped into words (boxes in px)."""
    s = fr.sx
    gs = sorted(glyphs, key=lambda g: g[0])
    words = []
    for g in gs:
        for wd in words:
            x, y, w, h = wd['box']
            if abs(g[1] - y) < 0.25 * s and abs((g[1] + g[3]) - (y + h)) < 0.25 * s and 0 <= g[0] - (x + w) < 0.3 * s:
                nx0, ny0 = min(x, g[0]), min(y, g[1])
                nx1, ny1 = max(x + w, g[0] + g[2]), max(y + h, g[1] + g[3])
                wd['box'] = (nx0, ny0, nx1 - nx0, ny1 - ny0)
                wd['n'] += 1
                break
        else:
            words.append({'box': g, 'n': 1})
    return words


def _inch_mark(mask, box, fr):
    """The inch mark right after a word: one or two short strokes at its top right. -> its right edge (px) or None."""
    s = fr.sx
    x, y, w, h = box
    x0, x1 = x + w, min(mask.shape[1], int(x + w + 0.55 * s))
    y0, y1 = max(0, int(y - 0.1 * s)), int(y + 0.5 * h)
    sub = mask[y0:y1, x0:x1]
    if sub.size == 0:
        return None
    n, lab, st, _ = cv2.connectedComponentsWithStats(sub, 8)
    strokes = [st[i] for i in range(1, n) if 0.15 * s <= st[i][3] <= 0.5 * s and st[i][2] <= 0.35 * s and st[i][1] <= 0.25 * s]
    if not strokes:
        return None
    return x0 + max(t[0] + t[2] for t in strokes)


GLYPH = (24, 40)          # a digit, normalised (w, h) px


def _glyph_img(m, g):
    x, y, w, h = g
    return cv2.resize(m[y:y + h, x:x + w].astype(np.float32), GLYPH, interpolation=cv2.INTER_AREA)


def candidates(im, fr):
    """Words of one to three digit-sized glyphs followed by an inch mark: [{'colour', 'px' box, 'glyphs': [img]}]."""
    s = fr.sx
    out = []
    for colour, m in zip(('white', 'black'), _text_masks(im, fr)):
        gl = _glyphs(m, fr)
        for wd in _words(gl, fr):
            x, y, w, h = wd['box']
            if wd['n'] > 3:
                continue
            right = _inch_mark(m, wd['box'], fr)
            if right is None:
                continue
            gs = sorted([g for g in gl if g[0] >= x and g[0] + g[2] <= x + w and g[1] >= y - 1 and g[1] + g[3] <= y + h + 1], key=lambda g: g[0])
            out.append({'colour': colour, 'px': (x, y, right - x, h), 'glyphs': [_glyph_img(m, g) for g in gs],
                        'widths': [g[2] / g[3] for g in gs]})
    return out


def _at(fr, px):
    x, y, w, h = px
    a, b = fr.to_in(x, y), fr.to_in(x + w, y + h)
    return (a[0], a[1], b[0] - a[0], b[1] - a[1]), ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def templates(im, fr, known):
    """Digit templates from a card whose labels were read by eye: known = [((x, y) inches near the label, '17')].
    -> {digit: [img]}"""
    cands = candidates(im, fr)
    T = {}
    for (kx, ky), text in known:
        best = min(cands, key=lambda c: math.dist(_at(fr, c['px'])[1], (kx, ky)))
        if math.dist(_at(fr, best['px'])[1], (kx, ky)) > 1.0 or len(best['glyphs']) != len(text):
            raise SystemExit('reference label %s at (%.1f, %.1f) not found on the reference card' % (text, kx, ky))
        for ch, g in zip(text, best['glyphs']):
            T.setdefault(ch, []).append(g)
    return T


def _classify(g, T):
    """-> (digit, score, margin over the next digit): normalised correlation with each digit's templates."""
    def ncc(a, b):
        a = a - a.mean(); b = b - b.mean()
        return float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))
    sc = sorted(((max(ncc(g, t) for t in ts), d) for d, ts in T.items()), reverse=True)
    return sc[0][1], sc[0][0], sc[0][0] - (sc[1][0] if len(sc) > 1 else 0.0)


def find_labels(im, fr, T, min_score=0.8, min_margin=0.05):
    """Every dimension label read with confidence: [{'value', 'text', 'box' (inches), 'at', 'colour', 'score'}]."""
    out = []
    for c in candidates(im, fr):
        if not c['glyphs']:
            continue
        read = [_classify(g, T) for g in c['glyphs']]
        if any(r[1] < min_score or r[2] < min_margin for r in read):
            continue
        text = ''.join(r[0] for r in read)
        box, at = _at(fr, c['px'])
        out.append({'value': float(text), 'text': text + '"', 'colour': c['colour'], 'box': box, 'at': at,
                    'score': round(min(r[1] for r in read), 3)})
    return out


def dots(im, fr):
    """Centres (inches) of the round black or white dots the cards mark measured points with."""
    mean = im.mean(2); sat = im.max(2) - im.min(2)
    d = 0.32 * fr.sx
    k = max(3, int(round(d * 0.55))) | 1
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    out = []
    for m in ((mean < 85) & (sat < 50), (mean > 205) & (sat < 50)):
        op = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, ker)
        n, lab, st, cen = cv2.connectedComponentsWithStats(op, 8)
        for i in range(1, n):
            w, h, a = st[i, 2], st[i, 3], st[i, 4]
            if not (0.6 * d <= w <= 1.6 * d and 0.6 * d <= h <= 1.6 * d) or a < 0.6 * w * h or abs(w - h) > 0.3 * max(w, h):
                continue
            out.append(tuple(fr.to_in(*cen[i])))
    return out


def _line_cover(gray, fr, axis, c, a, b):
    """Share of the way from a to b (inches, along `axis`, at fixed coordinate c) where a thin line stands out from
    the pixels either side of it - a drawn guide line in any colour, over zones, no man's land or terrain."""
    a, b = sorted((a, b))
    if b - a < 0.3:
        return 1.0
    off = max(3, int(round(0.12 * fr.sx)))
    hit = tot = 0
    for t in np.arange(a, b, 1.0 / fr.sx):
        if axis == 'x':                         # horizontal line: y = c fixed, walk x
            x, y = fr.to_px(t, c)
            x = int(round(x)); y = int(round(y))
            if not (off <= y < gray.shape[0] - off) or not (0 <= x < gray.shape[1]):
                continue
            col = gray[y - 2:y + 3, x]
            side = (gray[y - off, x] + gray[y + off, x]) / 2
        else:
            x, y = fr.to_px(c, t)
            x = int(round(x)); y = int(round(y))
            if not (off <= x < gray.shape[1] - off) or not (0 <= y < gray.shape[0]):
                continue
            col = gray[y, x - 2:x + 3]
            side = (gray[y, x - off] + gray[y, x + off]) / 2
        tot += 1
        if np.abs(col - side).max() > 28:
            hit += 1
    return hit / tot if tot else 0.0


def measures(im, fr, labels, max_off=0.6, min_cover=0.7):
    """Each label paired with the guide line beside it and the dot that line runs to from a battlefield edge:
    [{'label', 'axis': 'x'|'y', 'edge': 'left'|'right'|'top'|'bottom', 'dot': (x, y), 'value', 'drawn'}], 'drawn' the
    dot's distance from that edge as the card draws it. A label whose number the drawn line does not bear out (within
    max_off), or with no line drawn from the edge to the dot, is not used."""
    gray = im.mean(2).astype(np.float32)
    D = dots(im, fr)
    out = []
    for lab in labels:
        lx, ly, lw, lh = lab['box']
        cx, cy = lx + lw / 2, ly + lh / 2
        best = None
        for d in D:
            if math.dist(d, (cx, cy)) > max(3.0, 0.0):
                pass
            for axis, edge, drawn in (('x', 'left', d[0]), ('x', 'right', W - d[0]), ('y', 'top', d[1]), ('y', 'bottom', H - d[1])):
                if abs(drawn - lab['value']) > max_off:
                    continue
                # the label beside the line: across it within 0.9", along it between the edge and the dot (+1.2")
                if axis == 'x':
                    acr, half, along, c = cy - d[1], lh / 2, cx, d[1]
                    lo, hi = (0.0, d[0]) if edge == 'left' else (d[0], W)
                else:
                    acr, half, along, c = cx - d[0], lw / 2, cy, d[0]
                    lo, hi = (0.0, d[1]) if edge == 'top' else (d[1], H)
                gap = max(0.0, abs(acr) - half)
                if gap > 0.9 or not (lo - 1.2 <= along <= hi + 1.2):
                    continue
                # a line drawn from the dot to the edge (leave the dot itself out)
                if edge in ('left', 'top'):
                    cov = _line_cover(gray, fr, axis, c, lo + 0.15, hi - 0.3)
                else:
                    cov = _line_cover(gray, fr, axis, c, lo + 0.3, hi - 0.15)
                if cov < min_cover:
                    continue
                score = abs(drawn - lab['value']) + 0.2 * gap + 0.5 * (1 - cov)
                if best is None or score < best[0]:
                    best = (score, {'label': lab['text'], 'at': [round(float(v), 2) for v in lab['at']], 'axis': axis,
                                    'edge': edge, 'dot': [round(float(v), 3) for v in d], 'value': lab['value'],
                                    'drawn': round(float(drawn), 3), 'cover': round(cov, 2)})
        if best:
            out.append(best[1])
    return out
