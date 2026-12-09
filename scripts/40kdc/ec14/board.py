"""Board frame, colour masks and deployment detection for the raster layout cards of Event Companion v1.4."""
import json, math
import cv2
import numpy as np

W, H = 44.0, 60.0


def load(path):
    im = cv2.imread(path)[:, :, ::-1].astype(np.int16)
    return im


def neutral_dark(im):
    mx, mn = im.max(2), im.min(2)
    return (mx < 75) & (mx - mn < 40)


def _bands(prof, thr):
    idx = np.where(prof > thr)[0]
    out, s = [], None
    for i in range(len(idx)):
        if s is None:
            s = idx[i]
        if i == len(idx) - 1 or idx[i + 1] != idx[i] + 1:
            out.append((s, idx[i]))
            s = None
    return out


def find_board(im):
    """The thick near-black board border: returns (x0, y0, x1, y1) of its centre line, in pixels."""
    d = neutral_dark(im)
    cols = _bands(d.mean(0), 0.45)
    rows = _bands(d.mean(1), 0.45)
    cols = [b for b in cols if b[1] - b[0] >= 3]
    rows = [b for b in rows if b[1] - b[0] >= 3]
    best = None
    for a in cols:
        for b in cols:
            if b[0] <= a[1] + 200:
                continue
            for c in rows:
                for e in rows:
                    if e[0] <= c[1] + 200:
                        continue
                    # the board is inside the border band (its inner edges)
                    x0, x1 = a[1] + 0.5, b[0] - 0.5
                    y0, y1 = c[1] + 0.5, e[0] - 0.5
                    ar = (x1 - x0) / (y1 - y0)
                    err = abs(ar - W / H)
                    if err < 0.01 and (best is None or (x1 - x0) * (y1 - y0) > best[4]):
                        best = (x0, y0, x1, y1, (x1 - x0) * (y1 - y0), (a, b, c, e))
    if best is None:
        raise ValueError('no board border (cols %s rows %s)' % (cols, rows))
    return best[:4], best[5]


class Frame:
    def __init__(self, rect):
        self.x0, self.y0, self.x1, self.y1 = rect
        self.sx = (self.x1 - self.x0) / W
        self.sy = (self.y1 - self.y0) / H

    def to_in(self, px, py):
        return ((px - self.x0) / self.sx, (py - self.y0) / self.sy)

    def to_px(self, x, y):
        return (self.x0 + x * self.sx, self.y0 + y * self.sy)

    def poly_px(self, poly):
        return np.array([self.to_px(x, y) for x, y in poly], dtype=np.float32)


def red_mask(im):
    r, g, b = im[:, :, 0], im[:, :, 1], im[:, :, 2]
    return (r > 120) & (r - g > 70) & (r - b > 60)


def blue_mask(im):
    r, g, b = im[:, :, 0], im[:, :, 1], im[:, :, 2]
    return (b > 70) & (b - r > 60) & (b > g + 10) & (r < 90)


def zone_grid(im, fr, step=0.25):
    """Per sample point of the board (step inches): 'r', 'b' or '' by the majority colour of a small window."""
    rm, bm = red_mask(im), blue_mask(im)
    nx, ny = int(W / step), int(H / step)
    out = np.zeros((ny, nx), dtype='<U1')
    rad = max(2, int(fr.sx * step / 2))
    for j in range(ny):
        for i in range(nx):
            px, py = fr.to_px((i + 0.5) * step, (j + 0.5) * step)
            px, py = int(px), int(py)
            wr = rm[py - rad:py + rad + 1, px - rad:px + rad + 1].mean()
            wb = bm[py - rad:py + rad + 1, px - rad:px + rad + 1].mean()
            out[j, i] = 'r' if wr > 0.35 and wr > wb else 'b' if wb > 0.35 else ''
    return out


def point_in_poly(x, y, poly):
    ins = False
    n = len(poly)
    for i in range(n):
        x0, y0 = poly[i]
        x1, y1 = poly[(i + 1) % n]
        if (y0 > y) != (y1 > y) and x < (x1 - x0) * (y - y0) / (y1 - y0) + x0:
            ins = not ins
    return ins


def deployment_scores(grid, deployments, step=0.25):
    """IoU of the card's red/blue samples vs every deployment, both colour assignments. Samples covered by terrain
    ('' inside a zone) only lower the score evenly, so the best match is still clear."""
    ny, nx = grid.shape
    res = []
    for did, d in deployments.items():
        z = {zz['player']: zz['poly'] for zz in d['zones']}
        m = {1: np.zeros_like(grid, dtype=bool), 2: np.zeros_like(grid, dtype=bool)}
        for j in range(ny):
            for i in range(nx):
                x, y = (i + 0.5) * step, (j + 0.5) * step
                for p in (1, 2):
                    if point_in_poly(x, y, z[p]):
                        m[p][j, i] = True
        R, B = grid == 'r', grid == 'b'
        for red in (1, 2):
            blue = 3 - red
            def iou(a, b):
                return (a & b).sum() / max(1, (a | b).sum())
            # count only coloured samples against the zone: terrain covers part of a zone
            pr = (R & m[red]).sum() / max(1, R.sum())
            rr = (R & m[red]).sum() / max(1, m[red].sum())
            pb = (B & m[blue]).sum() / max(1, B.sum())
            rb = (B & m[blue]).sum() / max(1, m[blue].sum())
            res.append({'deployment': did, 'red_is_player': red, 'red_precision': round(pr, 3), 'red_recall': round(rr, 3),
                        'blue_precision': round(pb, 3), 'blue_recall': round(rb, 3),
                        'score': round(min(pr, pb) * 0.5 + min(rr, rb) * 0.5, 3), 'iou_red': round(iou(R, m[red]), 3)})
    res.sort(key=lambda r: -r['score'])
    return res
