#!/usr/bin/env python3
"""Rebuild the web apps' layouts that Event Companion v1.4 (8 Dec 2026) replaced, from its RASTER layout cards.

v1.4 lists 26 updated layouts ("LAYOUTS UPDATED", p7). Unlike v1.2's vector cards, each updated card is one flattened
picture (~300 dpi, about 29-50 px per inch), so ../rebuild-layouts-from-pdf.py (which reads vector outlines) cannot read
them. Most are new layouts, many on another deployment, so this writes WHOLE layouts (deployment, the 16 areas, their
28 walls/features, links, objectives) to server/tools/data/terrain-11e-v14-layouts.json, which
server/tools/gen-calc-terrain.mjs applies after the v1.2 corrections. The Godot game's files are not touched.

  Get the PDF (do NOT commit it):
    curl -L -o /tmp/ec14.pdf https://assets.warhammer-community.com/eng_09-12_warhammer40k_event_companion-nhuujbdwr1-bkjc4crzf4.pdf
  Run (PyMuPDF, numpy, OpenCV, SciPy):
    python3 -m venv /tmp/ecvenv && /tmp/ecvenv/bin/pip install pymupdf numpy opencv-python-headless scipy
    cd server && node tools/gen-calc-terrain.mjs --v12-json /tmp/terrain-v12.json     # donors: the v1.2 layouts
    /tmp/ecvenv/bin/python -I scripts/40kdc/ec14/rebuild-v14-layouts.py /tmp/ec14.pdf --v12 /tmp/terrain-v12.json \\
        [--pages 10,11,...] [--overlays /tmp/ov14]
    cd server && npm run gen:calc-terrain

Per card (board.py, search.py, twins.py, snap.py, features.py, icons.py, build.py):
  1. BOARD: the near-black border band; the board is its inner edge, x and y scaled separately to 44" x 60".
  2. DEPLOYMENT: red/blue zone colour sampled on a 0.25" grid against the app's six deployments, both colour
     assignments; the best match and which player red is (its scores are kept in deployment_fit).
  3. AREAS: footprint pixels (not board beige, zone red/blue or white), majority-smoothed, and the thin dark outline
     pixels, resampled to 8 px/in. Every template (6x4 medium, 10x2.5 long line, 6x2 short line, 11.5x7 large,
     11.5x8 polygon) at every 2 degrees is correlated with both maps (interior coverage, outline on the edges, little
     footprint just outside); placements are taken in 180-degree twin pairs (every card is point-symmetric about the
     centre) and the non-overlapping set that is exactly the kit with the best total is chosen.
  4. TWINS: each pair is refitted as one pose against both of its places on the card; pieces within 8 degrees of
     square are made square unless that fits clearly worse (always under 1.2 degrees).
  5. DOTS: every printed dimension ends in a dot on the corner it measures to; a pair is moved by the median offset of
     its corners to the dots found within 0.35" (at most 0.3", the dots agreeing to 0.2").
  5b. PRINTED LABELS WIN (labels.py): the numbers printed beside the guide lines are read (glyph templates cut from
     the p16 card, LABELS_AT), each tied to its line (drawn from a table edge, any colour) and the dot it ends at, and
     each twin pair is moved so its labelled corners sit at the printed distances; a piece's other axes then snap to
     whole inches when within 0.12". Every label used is kept in printed_labels; disagreeing ones in provenance.
  6. LINKS: the eye icon ("single terrain area") joins the area it sits on and those touching it; the crossed eye
     ("separate terrain areas") joins nothing. The white slash decides between the two, twins together.
  7. WALLS/FEATURES: each area takes the feature kit of an area of the same template in the v1.2 data, in the template
     symmetry whose features best cover the card's art (green = dense, yellow = light; objective icons blanked), then
     every feature is nudged (<= 0.6", <= 6 degrees) onto its art, the twin taking the 180-degree turn (both views
     averaged). Pieces keep the data's shapes: a mirrored kit swaps left/right ruins.
  8. OBJECTIVES: icons matched on the card (home red/blue, expansion diamond, centre skull); each hosted by the area
     under it, the marker at the host's centroid; a centre icon on two touching areas is one objective hosted by both
     (at the mean of their centroids), two centre icons are two objectives (each hosted the same way).
Every area and feature carries provenance in the output (fit cost, twin drift, dot snap; kit source and nudge).
"""
import argparse, hashlib, json, os, shutil, sys, tempfile, datetime
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))

import pymupdf
import cv2
import numpy as np
import icons as I, features as FE, build as BLD, labels as LB, board as B

V14_SHA = 'a71bb5889d3b254ce8e76aaee99f0a4fca9b1fe651d5fe8798ad505de135114c'
# where the reference icons sit on the v1.4 p10 card picture (1460 x 1749 px)
ICON_AT = {'home_red': (360, 300), 'home_blue': (1095, 1462), 'diamond': (1095, 345), 'centre': (728, 875),
           'eye': (726, 787), 'noeye': (390, 641)}

# the printed dimension labels on the v1.4 p16 card picture (1460 x 2180 px), read by eye: centre (inches) -> number.
# Their glyphs, cut from the card at run time, are the templates the other cards' labels are read with.
LABELS_AT = [((5.9, 3.2), '4'), ((13.0, 3.2), '4'), ((4.1, 4.8), '5'), ((35.1, 5.2), '7'), ((37.5, 7.8), '8'), ((40.9, 12.2), '4'),
             ((1.3, 14.9), '30'), ((25.8, 20.1), '21'), ((28.3, 21.8), '17'), ((14.2, 22.0), '23'), ((7.8, 27.2), '9'), ((3.9, 33.2), '5'),
             ((6.2, 36.0), '26'), ((41.2, 35.3), '4'), ((38.7, 37.4), '24'), ((30.6, 43.2), '18'), ((42.6, 44.9), '30'), ((29.0, 46.9), '16'),
             ((24.4, 50.3), '21'), ((14.7, 52.1), '9'), ((22.0, 52.1), '9')]


def card_picture(doc, pno1):
    """The page's layout picture (the largest CMYK image, not the page background), as RGB."""
    page = doc[pno1 - 1]
    best = None
    for im in page.get_images(full=True):
        if im[2] > 1000 and im[3] > 1000 and im[5] != 'DeviceN':
            if best is None or im[2] * im[3] > best[2] * best[3]:
                best = im
    if best is None:
        return None
    pix = pymupdf.Pixmap(doc, best[0])
    if pix.n - pix.alpha >= 4:
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
    return pix


def is_raster_card(doc, pno1):
    return len(doc[pno1 - 1].get_drawings()) < 20 and card_picture(doc, pno1) is not None


def header(doc, pno1):
    txt = [l.strip() for l in doc[pno1 - 1].get_text().splitlines() if l.strip()]
    disp = [t for t in txt if t.upper() in ('TAKE AND HOLD', 'PURGE THE FOE', 'DISRUPTION', 'RECONNAISSANCE', 'PRIORITY ASSETS')]
    letter = next((t.split()[-1] for t in txt if t.upper().startswith('LAYOUT ')), '?')
    return '%s vs %s %s' % (disp[0] if disp else '?', disp[-1] if len(disp) > 1 else '?', letter)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('pdf')
    ap.add_argument('--v12', required=True, help='the bundle with the v1.2 corrections only: gen-calc-terrain.mjs --v12-json FILE')
    ap.add_argument('--pages', default=None, help='comma list; default every raster layout card in 9-53')
    ap.add_argument('--out', default=os.path.join(REPO, 'server', 'tools', 'data', 'terrain-11e-v14-layouts.json'))
    ap.add_argument('--fresh', action='store_true', help='drop the entries of pages not rebuilt (default: keep them)')
    ap.add_argument('--overlays', default=None, help='write <page>.png overlays (areas magenta, dense red, light cyan)')
    ap.add_argument('--verbose', action='store_true', help='print every step of every card')
    args = ap.parse_args()
    raw = open(args.pdf, 'rb').read()
    sha = hashlib.sha256(raw).hexdigest()
    if sha != V14_SHA:
        print('warning: not the v1.4 PDF this tool was written against (sha256 %s)' % sha, file=sys.stderr)
    doc = pymupdf.open(args.pdf)
    data = json.load(open(args.v12))
    fix12 = json.load(open(os.path.join(REPO, 'server', 'tools', 'data', 'terrain-11e-pdf-layouts.json')))
    page_id = {v['page']: k for k, v in fix12['layouts'].items()}
    donors = FE.unique_kits(FE.build_donors(data['LAYOUTS']))
    tmp = tempfile.mkdtemp(prefix='ec14-')
    # reference icons, cut from the p10 card
    p10 = card_picture(doc, 10)
    if (p10.width, p10.height) != (1460, 1749):
        raise SystemExit('p10 card picture is %dx%d, not the v1.4 card the icon positions were read from' % (p10.width, p10.height))
    p10.save(os.path.join(tmp, 'p10.png'))
    im10 = cv2.imread(os.path.join(tmp, 'p10.png'))
    for k, (x, y) in ICON_AT.items():
        cv2.imwrite(os.path.join(tmp, 'icon_%s.png' % k), im10[y - 70:y + 70, x - 70:x + 70])
    I.REF_DIR = tmp
    # glyph templates for the printed dimensions, cut from the p16 card
    p16 = card_picture(doc, 16)
    if (p16.width, p16.height) != (1460, 2180):
        raise SystemExit('p16 card picture is %dx%d, not the v1.4 card the labels were read from' % (p16.width, p16.height))
    p16.save(os.path.join(tmp, 'p16.png'))
    im16 = B.load(os.path.join(tmp, 'p16.png'))
    glyphs = LB.templates(im16, B.Frame(B.find_board(im16)[0]), LABELS_AT)
    pages = [int(p) for p in args.pages.split(',')] if args.pages else [p for p in range(9, 54) if is_raster_card(doc, p)]
    out = {'layouts': {}}
    if os.path.exists(args.out) and not args.fresh:
        out = json.load(open(args.out))
    for pn in pages:
        lid = page_id[pn]
        pix = card_picture(doc, pn)
        png = os.path.join(tmp, 'p%d.png' % pn)
        pix.save(png)
        logs = []
        lg = lambda *a: logs.append(' '.join(str(x) for x in a))
        L = BLD.build(png, lid, data, donors, lg, glyphs=glyphs)
        L['page'] = pn
        if args.verbose:
            print('\n'.join(logs), file=sys.stderr)
        L['card'] = header(doc, pn)
        L['notes'] = [l.strip() for l in logs if '!' in l or 'not applied' in l or 'WARNING' in l or 'NOT MET' in l]
        nA = sum(1 for p in L['pieces'] if p['cls'] == 'area')
        print('p%-3d %-36s %-20s areas %d features %d objectives %s %s' % (pn, lid, L['deployment'], nA, len(L['pieces']) - nA,
              [o['id'] for o in L['objectives']], L['notes']), file=sys.stderr)
        out['layouts'][lid] = {k: L[k] for k in ('page', 'card', 'deployment', 'deployment_fit', 'pieces', 'objectives', 'area_icons', 'printed_labels', 'notes', 'provenance')}
        if args.overlays:
            os.makedirs(args.overlays, exist_ok=True)
            imr = B.load(png); fr = B.Frame(B.find_board(imr)[0])
            ov = imr[:, :, ::-1].astype(np.uint8).copy()
            for p in L['pieces']:
                col = (255, 0, 255) if p['cls'] == 'area' else ((0, 0, 255) if p['cat'] == 'dense' else (255, 255, 0))
                cv2.polylines(ov, [fr.poly_px(p['poly']).astype(np.int32)], True, col, 3 if p['cls'] == 'area' else 2)
            for m in L['printed_labels']:
                v = m['value'] if m['edge'] in ('left', 'top') else (44 - m['value'] if m['axis'] == 'x' else 60 - m['value'])
                if m['axis'] == 'x':
                    a, b = fr.to_px(v, 0), fr.to_px(v, 60)
                else:
                    a, b = fr.to_px(0, v), fr.to_px(44, v)
                cv2.line(ov, (int(a[0]), int(a[1])), (int(b[0]), int(b[1])), (0, 140, 255), 1)
            for o in L['objectives']:
                x, y = fr.to_px(o['x'], o['y'])
                cv2.drawMarker(ov, (int(x), int(y)), (0, 255, 255), cv2.MARKER_TILTED_CROSS, 40, 5)
            cv2.imwrite(os.path.join(args.overlays, 'p%d.png' % pn), ov)
    out['_comment'] = ('GENERATED by scripts/40kdc/ec14/rebuild-v14-layouts.py from the RASTER layout cards of the Warhammer Event '
                       'Companion v1.4 (the 26 layouts it lists as updated). Whole layouts (deployment, areas, walls/features, '
                       'links, objectives) that server/tools/gen-calc-terrain.mjs puts in place of the v1.2 geometry for these '
                       'ids. Do not edit by hand: re-run the tool.')
    out['source'] = {'pdf': 'Warhammer Event Companion v1.4', 'sha256': sha, 'rebuilt': datetime.date.today().isoformat(),
                     'tool': 'scripts/40kdc/ec14/rebuild-v14-layouts.py'}
    dump(out, args.out)
    print('wrote %s (%d layouts)' % (args.out, len(out['layouts'])), file=sys.stderr)
    shutil.rmtree(tmp, ignore_errors=True)


def dump(out, path):
    """Readable JSON: one piece / objective / provenance entry per line."""
    def num(o):
        if isinstance(o, (np.floating, np.integer)):
            return o.item()
        if isinstance(o, np.bool_):
            return bool(o)
        raise TypeError(type(o))
    j = lambda v: json.dumps(v, separators=(',', ':'), default=num)
    L = ['{', '"_comment": %s,' % json.dumps(out['_comment']), '"source": %s,' % j(out['source']), '"layouts": {']
    ids = sorted(out['layouts'], key=lambda k: out['layouts'][k]['page'])
    for n, lid in enumerate(ids):
        e = out['layouts'][lid]
        L.append(' %s: {' % json.dumps(lid))
        L.append('  "page": %d, "card": %s, "deployment": %s, "deployment_fit": %s,' % (e['page'], json.dumps(e['card']), j(e['deployment']), j(e['deployment_fit'])))
        for key in ('pieces', 'objectives', 'area_icons', 'printed_labels'):
            L.append('  "%s": [' % key)
            L += ['   %s%s' % (j(x), ',' if i < len(e[key]) - 1 else '') for i, x in enumerate(e[key])]
            L.append('  ],')
        L.append('  "notes": %s,' % j(e['notes']))
        L.append('  "provenance": {')
        ks = list(e['provenance'])
        L += ['   %s: %s%s' % (json.dumps(k), j(e['provenance'][k]), ',' if i < len(ks) - 1 else '') for i, k in enumerate(ks)]
        L.append('  }')
        L.append(' }%s' % (',' if n < len(ids) - 1 else ''))
    L += ['}', '}']
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L) + '\n')


if __name__ == '__main__':
    main()
