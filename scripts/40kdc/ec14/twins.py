"""Twin pieces (180-degree point symmetry about the board centre) share one pose, fitted against both of their places
on the card at once; a piece within 8 degrees of square is tried exactly square and kept square unless that fits clearly
worse (always under 1.2 degrees: the cards' paired labels draw such pieces square)."""
import math
import fit as F


def poly_of(p):
    return F.place(F.TEMPLATES[p['tpl']], p['pose'], p['mirror'])


def rot_pose(pose):
    th, tx, ty = pose
    return (th + math.pi, 44 - tx, 60 - ty)


def symmetrize2(ft, pieces, log=print):
    """Twin pieces share one pose, fitted against both of their places on the card at once."""
    from scipy.optimize import minimize
    def cen(p):
        q = poly_of(p)
        return (sum(x for x, _ in q) / len(q), sum(y for _, y in q) / len(q))
    used, out = set(), []
    for i, p in enumerate(pieces):
        if i in used:
            continue
        ci = cen(p)
        tw = (44 - ci[0], 60 - ci[1])
        best = None
        for j, q in enumerate(pieces):
            if j in used or q['tpl'] != p['tpl'] or j == i:
                continue
            d = math.dist(cen(q), tw)
            if best is None or d < best[0]:
                best = (d, j)
        if best is None or best[0] > 5.0:
            used.add(i)
            log('   ! no twin for %s at (%.2f,%.2f)' % (p['tpl'], *ci))
            out.append(dict(p, twin=None, poly=poly_of(p)))
            continue
        j = best[1]
        used |= {i, j}
        q = pieces[j]
        n = p['tpl']
        def joint(v, mir):
            a = (v[0], v[1], v[2])
            return ft.cost(n, a, mir) + ft.cost(n, rot_pose(a), mir)
        cands = []
        for src in (p, q):
            # the twin's pose turned into this piece's place; for a mirror-symmetric rect both turns
            for start in (src['pose'], rot_pose(src['pose'])):
                if math.dist(start[1:], p['pose'][1:]) > 5.0:
                    continue
                cands.append((start, src['mirror']))
                sq = round(start[0] / (math.pi / 2)) * (math.pi / 2)
                cands.append(((sq, start[1], start[2]), src['mirror']))
                cands.append(((sq + math.pi / 2, start[1], start[2]), src['mirror']))
        bestfit = None
        for start, mir in cands:
            r = minimize(lambda v: joint(v, mir), list(start), method='Powell', options={'xtol': 1e-3, 'ftol': 1e-6, 'maxfev': 3000})
            if bestfit is None or r.fun < bestfit[0]:
                bestfit = (r.fun, tuple(r.x), mir)
        # a piece drawn near square to the table: try it exactly square (translation re-fitted)
        th = bestfit[1][0]
        sq = round(th / (math.pi / 2)) * (math.pi / 2)
        if abs(th - sq) < math.radians(8.0) and abs(th - sq) > 1e-6:
            mir = bestfit[2]
            r = minimize(lambda v: joint((sq, v[0], v[1]), mir), list(bestfit[1][1:]), method='Powell', options={'xtol': 1e-3, 'ftol': 1e-6})
            if r.fun <= bestfit[0] + 0.01 or abs(th - sq) < math.radians(1.2):
                log('   squared %s at (%.1f,%.1f): %.2f deg -> %.0f (cost %.4f -> %.4f)' % (n, bestfit[1][1], bestfit[1][2], math.degrees(th), math.degrees(sq), bestfit[0], r.fun))
                bestfit = (r.fun, (sq, r.x[0], r.x[1]), mir)
            else:
                log('   kept %s at (%.1f,%.1f) at %.2f deg: square costs %.4f vs %.4f' % (n, bestfit[1][1], bestfit[1][2], math.degrees(th), r.fun, bestfit[0]))
        pose, mir = bestfit[1], bestfit[2]
        drift = (math.dist(cen(p), cen(dict(p, pose=pose, mirror=mir))), math.dist(cen(q), cen(dict(q, pose=rot_pose(pose), mirror=mir))))
        a = dict(p, pose=pose, mirror=mir, twin_drift=round(max(drift), 3), joint_cost=round(bestfit[0], 4))
        b = dict(q, pose=rot_pose(pose), mirror=mir, twin_drift=round(max(drift), 3), joint_cost=round(bestfit[0], 4))
        a['poly'] = poly_of(a); b['poly'] = poly_of(b)
        out += [a, b]
    return out
