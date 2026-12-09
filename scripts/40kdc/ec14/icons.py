"""Objective and terrain-area icons on a v1.4 raster card, by template matching against the icons as drawn on the v1.4
p10 card (29.07 px/in; the driver cuts them from the PDF), scaled to the card at hand."""
import os
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REF_DIR = None   # set by the driver: icon_<name>.png cut from the v1.4 p10 card (see rebuild-v14-layouts.py)
REF_S = 29.068
KINDS = {'home_red': 'home', 'home_blue': 'home', 'diamond': 'expansion', 'centre': 'central'}


def _tpl(name, s):
    im = cv2.imread(os.path.join(REF_DIR, 'icon_%s.png' % name))
    c = im[70 - 46:70 + 47, 70 - 46:70 + 47]
    k = s / REF_S
    return cv2.resize(c, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)


def find_icons(im_rgb, fr, thr=0.55):
    bgr = im_rgb[:, :, ::-1].astype(np.uint8)
    hits = []
    for name in KINDS:
        t = _tpl(name, fr.sx)
        r = cv2.matchTemplate(bgr, t, cv2.TM_CCOEFF_NORMED)
        th, tw = t.shape[:2]
        rr = r.copy()
        while True:
            _, mv, _, ml = cv2.minMaxLoc(rr)
            if mv < thr:
                break
            x, y = ml
            cx, cy = x + tw / 2, y + th / 2
            hits.append({'kind': name, 'score': float(mv), 'px': (cx, cy), 'in': fr.to_in(cx, cy)})
            cv2.rectangle(rr, (int(x - tw / 2), int(y - th / 2)), (int(x + tw / 2), int(y + th / 2)), -1, -1)
    # non-max across kinds
    hits.sort(key=lambda h: -h['score'])
    out = []
    for h in hits:
        if all(np.hypot(h['in'][0] - o['in'][0], h['in'][1] - o['in'][1]) > 1.5 for o in out):
            out.append(h)
    return out


def find_eyes(im_rgb, fr, thr=0.6):
    """'Single terrain area' (eye) and 'separate terrain areas' (crossed eye) icons."""
    bgr = im_rgb[:, :, ::-1].astype(np.uint8)
    hits = []
    for name in ('eye', 'noeye'):
        raw = cv2.imread(os.path.join(REF_DIR, 'icon_%s.png' % name))
        c = raw[70 - 32:70 + 33, 70 - 34:70 + 31] if name == 'eye' else raw[70 - 32:70 + 33, 70 - 32:70 + 33]
        k = fr.sx / REF_S
        t = cv2.resize(c, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
        r = cv2.matchTemplate(bgr, t, cv2.TM_CCOEFF_NORMED)
        th, tw = t.shape[:2]
        while True:
            _, mv, _, ml = cv2.minMaxLoc(r)
            if mv < thr:
                break
            x, y = ml
            cx, cy = x + tw / 2, y + th / 2
            hits.append({'kind': name, 'score': float(mv), 'in': fr.to_in(cx, cy)})
            cv2.rectangle(r, (int(x - tw / 2), int(y - th / 2)), (int(x + tw / 2), int(y + th / 2)), -1, -1)
    hits.sort(key=lambda h: -h['score'])
    out = []
    for h in hits:
        if all(np.hypot(h['in'][0] - o['in'][0], h['in'][1] - o['in'][1]) > 1.0 for o in out):
            out.append(h)
    return out


def _eye_tpls(fr):
    out = {}
    for name in ('eye', 'noeye'):
        raw = cv2.imread(os.path.join(REF_DIR, 'icon_%s.png' % name))
        c = raw[70 - 32:70 + 33, 70 - 34:70 + 31] if name == 'eye' else raw[70 - 32:70 + 33, 70 - 32:70 + 33]
        k = fr.sx / REF_S
        out[name] = cv2.resize(c, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    return out


def eye_scores(im_rgb, fr, pt, tpls, r_in=0.5):
    bgr = im_rgb[:, :, ::-1].astype(np.uint8)
    px, py = fr.to_px(*pt)
    res = {}
    for name, t in tpls.items():
        th, tw = t.shape[:2]
        rr = int(r_in * fr.sx)
        x0, y0 = int(px - tw / 2 - rr), int(py - th / 2 - rr)
        x1, y1 = int(px + tw / 2 + rr), int(py + th / 2 + rr)
        if x0 < 0 or y0 < 0 or x1 > bgr.shape[1] or y1 > bgr.shape[0]:
            res[name] = -1.0
            continue
        r = cv2.matchTemplate(bgr[y0:y1, x0:x1], t, cv2.TM_CCOEFF_NORMED)
        res[name] = float(r.max())
    return res


def find_eyes_sym(im_rgb, fr, W=44.0, H=60.0):
    """Eye icons with the kind decided over each icon and its 180-degree twin together."""
    raw = find_eyes(im_rgb, fr)
    tpls = _eye_tpls(fr)
    out, used = [], set()
    for i, e in enumerate(raw):
        if i in used:
            continue
        tw = (W - e['in'][0], H - e['in'][1])
        j = next((j for j, f in enumerate(raw) if j != i and j not in used and np.hypot(f['in'][0] - tw[0], f['in'][1] - tw[1]) < 1.5), None)
        pts = [e['in']] + ([raw[j]['in']] if j is not None else [])
        tot = {'eye': 0.0, 'noeye': 0.0}
        for p in pts:
            s = eye_scores(im_rgb, fr, p, tpls)
            tot['eye'] += s['eye']; tot['noeye'] += s['noeye']
        kind = 'eye' if tot['eye'] > tot['noeye'] else 'noeye'
        used.add(i)
        if j is not None:
            used.add(j)
        for p in pts:
            out.append({'kind': kind, 'in': p, 'scores': {k: round(v / len(pts), 3) for k, v in tot.items()}, 'twinned': j is not None})
    return out


def slash_score(im_rgb, fr, pt, jitter=0.25):
    """Fraction of white along the icon's NW-SE diagonal, away from the eye: ~1 for a crossed eye, ~0 for an eye."""
    mean = im_rgb.mean(2)
    r = 1.0 * fr.sx
    best = 0.0
    px0, py0 = fr.to_px(*pt)
    for dx in np.linspace(-jitter, jitter, 5):
        for dy in np.linspace(-jitter, jitter, 5):
            cx, cy = px0 + dx * fr.sx, py0 + dy * fr.sy
            n = w = 0
            for sgn in (-1, 1):
                for t in np.linspace(0.5, 0.78, 8):
                    x = int(round(cx + sgn * t * r * 0.7071)); y = int(round(cy + sgn * t * r * 0.7071))
                    if 0 <= y < mean.shape[0] and 0 <= x < mean.shape[1]:
                        n += 1
                        w += mean[max(0, y - 1):y + 2, max(0, x - 1):x + 2].max() > 225
            best = max(best, w / max(1, n))
    return best
