"""Puts the examined decisions of several runs of movement.py (--pool) together: python3 training/pool.py <files>"""
import json, lzma, sys
import numpy as np

R = [json.loads(l) for f in sys.argv[1:] for l in (lzma.open(f, 'rt') if f.endswith('.xz') else open(f))]


def spread(x, g):
    """mean and 95% range with the games, not the decisions, as the unit"""
    x = np.array(x, float); m = x.mean(); d = {}
    for v, k in zip(x, g): d.setdefault(k, []).append(v)
    s = sum((sum(v) - m * len(v)) ** 2 for v in d.values()) ** .5 / len(x)
    return f'{100 * m:+.2f} ({100 * (m - 1.96 * s):+.2f} to {100 * (m + 1.96 * s):+.2f})'


kinds = sorted({r['type'] for r in R})
for name, kind in [(n, k) for n in sorted({r['group'] for r in R}) for k in ([None] + kinds if len(kinds) > 1 else [None])]:
    Q = [r for r in R if r['group'] == name and kind in (None, r['type'])]; name += f', {kind}' * bool(kind)
    if not Q: continue
    g = [r['seed'] for r in Q]; v = lambda k, i: np.array([r[k][i] for r in Q])
    print(f'{name}: {len(Q)} decisions, {len(set(g))} games; any move {100 * v("any", 0).mean():.1f}%, all in %')
    for k, what in (('today', "today's expert"), ('first', 'first impression'), ('model', 'the model'), ('both', 'best three of the model, then the judge')):
        print(f'   {what:40s} same choice {100 * v(k, 0).mean():5.1f}, against today {spread(v(k, 0) - v("today", 0), g):26s} | above the average move {100 * v(k, 1).mean():+.2f}, against today {spread(v(k, 1) - v("today", 1), g)}')
