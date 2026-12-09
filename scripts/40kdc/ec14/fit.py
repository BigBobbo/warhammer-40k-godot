"""Fit the five terrain-area templates to the footprints drawn on a raster layout card."""
import math
import cv2
import numpy as np
from scipy.optimize import minimize
from scipy.ndimage import map_coordinates, distance_transform_edt, binary_fill_holes

# local template polygons (inches), centred on their bounding box
def _c(poly):
    xs = [p[0] for p in poly]; ys = [p[1] for p in poly]
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    return [(x - cx, y - cy) for x, y in poly]

TEMPLATES = {
    'large': _c([(0, 0), (11.5, 0), (11.5, 7), (0, 7)]),
    'medium': _c([(0, 0), (6, 0), (6, 4), (0, 4)]),
    'long-line': _c([(0, 0), (10, 0), (10, 2.5), (0, 2.5)]),
    'short-line': _c([(0, 0), (6, 0), (6, 2), (0, 2)]),
    # 11.5 long, 8 tall at x=11.5, 2 tall at x=0 (long edge at the bottom)
    'trapezoid': [(5.75, 5.0), (5.75, -3.0), (-5.75, 3.0), (-5.75, 5.0)],
}
COUNTS = {'large': 4, 'trapezoid': 2, 'medium': 4, 'long-line': 2, 'short-line': 4}
AREA = {'large': 80.5, 'trapezoid': 57.5, 'medium': 24.0, 'long-line': 25.0, 'short-line': 12.0}


def place_np(tpl, pose, mirror=False):
    th, tx, ty = pose
    p = np.asarray(tpl, dtype=float)
    y = -p[:, 1] if mirror else p[:, 1]
    c, s = math.cos(th), math.sin(th)
    return np.stack([tx + c * p[:, 0] - s * y, ty + s * p[:, 0] + c * y], 1)


def place(tpl, pose, mirror=False):
    th, tx, ty = pose
    c, s = math.cos(th), math.sin(th)
    out = []
    for x, y in tpl:
        if mirror:
            y = -y
        out.append((tx + c * x - s * y, ty + s * x + c * y))
    return out


def edge_samples(poly, step=0.1):
    pts = []
    n = len(poly)
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        k = max(2, int(L / step))
        for j in range(k):
            t = j / k
            pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return pts


def interior_samples(tpl, step=0.2):
    xs = [p[0] for p in tpl]; ys = [p[1] for p in tpl]
    out = []
    from board import point_in_poly
    y = min(ys) + step / 2
    while y < max(ys):
        x = min(xs) + step / 2
        while x < max(xs):
            if point_in_poly(x, y, tpl):
                out.append((x, y))
            x += step
        y += step
    return out


class Fitter:
    def __init__(self, im, fr, fg):
        self.fr = fr
        self.fg = fg
        mean = im.mean(2); sat = im.max(2) - im.min(2)
        self.dark = (mean < 110) & (sat < 45)
        dt = distance_transform_edt(~self.dark)
        self.dt = np.minimum(dt, 5.0)
        self.fgs = cv2.GaussianBlur(fg.astype(np.float32), (0, 0), 2.0)

    def _lookup(self, arr, pts, cval=None):
        p = np.asarray(pts, dtype=float)
        px = np.stack([self.fr.x0 + p[:, 0] * self.fr.sx, self.fr.y0 + p[:, 1] * self.fr.sy], 1)
        if cval is None:
            cval = 5.0 if arr is self.dt else 0.0
        return map_coordinates(arr, [px[:, 1], px[:, 0]], order=1, mode='constant', cval=cval)

    def cost(self, name, pose, mirror, w_edge=1.0, use_mask=None):
        tpl = TEMPLATES[name]
        if not hasattr(self, '_int'):
            self._int = {}
        if name not in self._int:
            self._int[name] = interior_samples(TEMPLATES[name])
        inn = place_np(self._int[name], pose, mirror)
        cov = self._lookup(self.fgs if use_mask is None else use_mask, inn).mean()
        if not hasattr(self, '_edg'):
            self._edg = {}
        if name not in self._edg:
            self._edg[name] = edge_samples(TEMPLATES[name])
        ed = self._lookup(self.dt, place_np(self._edg[name], pose, mirror))
        # edges: the best 60% of the outline (rubble hides the rest)
        ed = np.sort(ed)[: int(len(ed) * 0.6)].mean() / 5.0
        return -cov + w_edge * ed

    def fit(self, name, pose0, mirror=False, use_mask=None):
        f = lambda v: self.cost(name, (v[0], v[1], v[2]), mirror, use_mask=use_mask)
        best = None
        for dth in (0.0,):
            r = minimize(f, [pose0[0] + dth, pose0[1], pose0[2]], method='Powell',
                         options={'xtol': 1e-3, 'ftol': 1e-5, 'maxfev': 2000})
            if best is None or r.fun < best.fun:
                best = r
        return (best.x[0], best.x[1], best.x[2]), best.fun
