"""Build one layout (the app's format) from its v1.4 raster card: areas, links, walls/features, objectives."""
import math
import board as B, twins as AR, icons as I, search as S, fit as F, mask as M, features as FE, snap as SN, labels as LB

W, H = 44.0, 60.0


def centroid(poly):
    a = cx = cy = 0.0
    n = len(poly)
    for i in range(n):
        x0, y0 = poly[i - 1]; x1, y1 = poly[i]
        f = x0 * y1 - x1 * y0
        a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f
    return (cx / (3 * a), cy / (3 * a))


def seg_dist(p, a, b):
    ax, ay = a; bx, by = b; px, py = p
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / max(1e-12, dx * dx + dy * dy)))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)


def poly_dist(p, poly):
    if B.point_in_poly(p[0], p[1], poly):
        return 0.0
    return min(seg_dist(p, poly[i - 1], poly[i]) for i in range(len(poly)))


def poly_gap(P, Q):
    return min(min(poly_dist(p, Q) for p in P), min(poly_dist(q, P) for q in Q))


def build(card_png, lid, data, donors, log, glyphs=None):
    im = B.load(card_png)
    fr = B.Frame(B.find_board(im)[0])
    pcs = S.search2(im, fr, log=log)
    ft = F.Fitter(im, fr, M.fg_mask(im))
    sym = AR.symmetrize2(ft, pcs, log=log)
    dep = B.deployment_scores(B.zone_grid(im, fr), data['DEPLOYMENTS'])[0]
    icons = I.find_icons(im, fr)
    eyes = I.find_eyes_sym(im, fr)
    # the white slash decides (twins together): template scores confuse icons drawn over ruin letter discs
    for e in eyes:
        e['slash'] = I.slash_score(im, fr, e['in'])
    for e in eyes:
        tw = [f for f in eyes if f is not e and math.dist(f['in'], (W - e['in'][0], H - e['in'][1])) < 1.5]
        s = (e['slash'] + sum(f['slash'] for f in tw)) / (1 + len(tw))
        e['kind'] = 'noeye' if s >= 0.95 else 'eye'
    # ---- areas: ids area-<tpl>-N, twins consecutive
    pairs, i = [], 0
    while i < len(sym):
        a = sym[i]
        b = sym[i + 1] if i + 1 < len(sym) and sym[i + 1]['tpl'] == a['tpl'] and abs(sym[i + 1]['pose'][1] - (W - a['pose'][1])) < 0.01 else None
        pairs.append((a, b)); i += 2 if b else 1
    n = 0
    areas = []
    for a, b in pairs:
        for p in (a, b):
            if p is None:
                continue
            n += 1
            p['id'] = 'area-%s-%d' % (p['tpl'], n)
            areas.append(p)
    # ---- printed-dimension dots at the corners pull each twin pair into place
    SN.snap_pairs(im, fr, areas, log=log)
    for p in areas:
        if 'snap' in p:
            th, tx, ty = p['pose']
            p['pose'] = (th, tx + p['snap']['shift'][0], ty + p['snap']['shift'][1])
    # ---- the printed dimensions win over the drawing: labelled corners go to the printed distances
    meas = []
    if glyphs:
        found = LB.find_labels(im, fr, glyphs)
        meas = LB.measures(im, fr, found)
        log('   %d labels read, %d tied to a line and dot' % (len(found), len(meas)))
    fixed = SN.snap_labels(areas, meas, log=log)
    SN.snap_whole_inches(areas, log=log, fixed=fixed)
    # ---- links: an eye icon joins its nearest area and the areas touching it
    links = {}
    for e in [e for e in eyes if e['kind'] == 'eye']:
        near = sorted(areas, key=lambda p: poly_dist(e['in'], p['poly']))
        A0 = near[0]
        grp = [A0] + [p for p in areas if p is not A0 and poly_gap(A0['poly'], p['poly']) <= 0.3]
        if len(grp) < 2:
            log('   ! eye at (%.1f,%.1f): %s touches nothing' % (*e['in'], A0['id']))
            continue
        name = 'Center' if all(p['tpl'] == 'trapezoid' for p in grp) else 'L%d' % (len(set(links.values())) + 1)
        for p in grp:
            if p['id'] in links:
                name = links[p['id']]
        for p in grp:
            links[p['id']] = name
        log('   linked %s (eye at %.1f,%.1f) as %s' % ([p['id'] for p in grp], *e['in'], name))
    # ---- features
    gm, ym = FE.art_masks(im, fr, icons)
    placed = FE.place_features(pairs, donors, gm, ym, log=log)
    pieces, prov = [], {}
    feat_n = len(areas)
    feats_by_area = {id(ar): fs for ar, fs in placed}
    rp = lambda poly: [[round(x, 2) + 0.0, round(y, 2) + 0.0] for x, y in poly]   # (+ 0.0: no -0.0)
    for ar in areas:
        # an area's own properties (category, height, traits) come with the kit placed on it
        pr = ar.get('props') or donors[ar['tpl']][0]['props']
        pieces.append({'id': ar['id'], 'cls': 'area', 'cat': pr['cat'], 'parent': None, 'link': links.get(ar['id']),
                       'h': pr['h'], 'height': pr['height'], 'traits': pr['traits'], 'poly': rp(ar['poly'])})
        prov[ar['id']] = {'template': ar['tpl'], 'mirrored': bool(ar['mirror']), 'turn_deg': round(math.degrees(ar['pose'][0]) % 360, 2),
                          'joint_fit_cost': ar.get('joint_cost'), 'twin_drift': ar.get('twin_drift'), 'dot_snap': ar.get('snap'), 'whole_inch': ar.get('whole_inch'),
                          'labels': ar.get('labels'), 'labels_not_met': ar.get('labels_not_met'), 'pushed_clear': ar.get('pushed_clear')}
    for ar in areas:
        for f in feats_by_area.get(id(ar), []):
            feat_n += 1
            # a ruin is named by the outline it is drawn with; a balanced ruin takes the right-hand outline (the
            # AB / CD art), on the same corner
            fam = next((k for k in ('corner-ruin-balanced', 'corner-ruin') if f['kind'].startswith(k)), None)
            if fam:
                hand = FE.ruin_hand(fam, f['poly'])
                if fam == 'corner-ruin-balanced' and hand == 'left':
                    f = dict(f, poly=FE.mirror_ruin(fam, f['poly']), to_right_hand=True)
                    hand = FE.ruin_hand(fam, f['poly'])
                if hand:
                    f = dict(f, kind='%s-%s' % (fam, hand))
                else:
                    log('   ! %s: not an L of its template' % f['kind'])
            fid = '%s-%d' % (f['kind'], feat_n)
            pieces.append({'id': fid, 'cls': 'feature', 'cat': f['cat'], 'parent': ar['id'], 'link': None,
                           'h': f['h'], 'height': f['height'], 'traits': f['traits'], 'poly': rp(f['poly'])})
            prov[fid] = {'kit_from': f.get('kit_from'), 'kit_turn_deg': f.get('kit_turn'), 'kit_flip': f.get('kit_flip'),
                         'kit_score': f.get('kit_score'), 'mirrored_from_kit': bool(f.get('flipped')),
                         'nudge': [round(v, 3) for v in f['nudge']] if f.get('nudge') else None, 'on_art': f.get('on_art')}
            if f.get('to_right_hand'):
                prov[fid]['right_hand_outline'] = True
    # ---- objectives
    red = dep['red_is_player']
    objs = []
    host_of = lambda pt: min(areas, key=lambda p: poly_dist(pt, p['poly']))
    homes = [h for h in icons if h['kind'].startswith('home')]
    exps = sorted([h for h in icons if h['kind'] == 'diamond'], key=lambda h: h['in'][1])
    cens = sorted([h for h in icons if h['kind'] == 'centre'], key=lambda h: h['in'][1])
    for h in sorted(homes, key=lambda h: (red if h['kind'] == 'home_red' else 3 - red)):
        pl = red if h['kind'] == 'home_red' else 3 - red
        A0 = host_of(h['in'])
        c = centroid(A0['poly'])
        objs.append({'id': 'obj_home_%d' % pl, 'role': 'home', 'x': round(c[0], 2), 'y': round(c[1], 2), 'zone': 'player%d' % pl, 'host': [A0['id']], 'icon': [round(v, 2) for v in h['in']]})
    for k, h in enumerate(exps):
        A0 = host_of(h['in'])
        c = centroid(A0['poly'])
        objs.append({'id': 'obj_nml_%d' % (k + 1), 'role': 'expansion', 'x': round(c[0], 2), 'y': round(c[1], 2), 'zone': 'no_mans_land', 'host': [A0['id']], 'icon': [round(v, 2) for v in h['in']]})
    # a centre icon on two touching areas is hosted by both, the marker at the mean of their centroids (p11's one
    # centre; p43's two, each across two mediums)
    for k, h in enumerate(cens):
        d = sorted(areas, key=lambda p: poly_dist(h['in'], p['poly']))
        hosts = [p for p in d[:2] if poly_dist(h['in'], p['poly']) < 0.75] or d[:1]   # (p44: 0.6"; any other: <= 0.2" or >= 3.9")
        cs = [centroid(p['poly']) for p in hosts]
        objs.append({'id': 'obj_center' if len(cens) == 1 else 'obj_center_%d' % (k + 1), 'role': 'central',
                     'x': round(sum(c[0] for c in cs) / len(cs), 2), 'y': round(sum(c[1] for c in cs) / len(cs), 2),
                     'zone': 'no_mans_land', 'host': [p['id'] for p in hosts], 'icon': [round(v, 2) for v in h['in']]})
    roles = [o['role'] for o in objs]
    if roles.count('home') != 2 or roles.count('expansion') != 2 or roles.count('central') not in (1, 2):
        log('   ! objectives %s' % roles)
    return {'id': lid, 'deployment': dep['deployment'],
            'deployment_fit': {k: dep[k] for k in ('red_is_player', 'red_precision', 'red_recall', 'blue_precision', 'blue_recall', 'score')},
            'objectives': objs, 'pieces': pieces, 'provenance': prov,
            'printed_labels': [{k: m[k] for k in ('label', 'axis', 'edge', 'value', 'drawn', 'dot')} for m in meas],
            'area_icons': [{'kind': 'single area' if e['kind'] == 'eye' else 'separate areas', 'at': [round(v, 2) for v in e['in']], 'slash': round(e['slash'], 2)} for e in eyes]}


