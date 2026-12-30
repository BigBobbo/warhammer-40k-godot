"""Teaches the movement expert which kinds of move turn out better or worse than the judge's first impression
(.llm/new-ai-design.md section 7, training loop 3).

  python training/leanings.py <looks folder> --judge weights.json [--out leanings.json] [--l2 100]

Every long look (scripts/looks.ts) compares a few options from one position. A small regression explains the differences
by the judge's first impression, the kind of move, and the kind of move for that unit. What it finds is written as a table:
so much win chance to add to an option (src/leanings.ts). It is measured on games left out of the fit, ten times over.
"""
import argparse, collections, json, os, sys
import numpy as np

ap = argparse.ArgumentParser(); ap.add_argument('looks'); ap.add_argument('--judge', required=True); ap.add_argument('--out'); ap.add_argument('--l2', type=float, default=100); ap.add_argument('--most', type=float, default=0.05)
b_ = ap.parse_args(); here = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(here, 'looks.py')).read(); env = {'__name__': 'looks', '__file__': os.path.join(here, 'looks.py')}
sys.argv = ['looks.py', b_.looks, '', '--start', b_.judge]
exec(src[src.index('import argparse'):src.index('# looks: one row per outcome')], env)

MODES = ('normal', 'advance', 'fall_back', 'end')


def kinds(label):
    """The kind of move, and the same for this unit. src/leanings.ts must agree."""
    w = [x for x in label.split(' ') if x not in ('Alpha', 'Beta', 'Gamma')]
    return (w[0] if w[0] in MODES else w[-1]), ' '.join(w)


K = json.load(open(b_.judge)); mu, sd = np.array(K['mean']), np.array(K['scale'])


def odds(x):
    z = np.clip((x[:, K['use']] - mu) / sd, -5, 5); s = 0
    for m in K['members']:
        v = z
        for i, l in enumerate(m['layers']):
            v = v @ np.reshape(l['w'], (l['n'], -1)).T + np.array(l['b']); v = np.maximum(v, 0) if i < len(m['layers']) - 1 else v
        s = s + v[:, 0] + z @ np.array(m['straight'])
    return s / len(K['members'])


look, label, V, W, P, seed, seen, n = [], [], [], [], [], [], set(), 0
for raw in env['packs'](b_.looks):
    h, x = env['unpack'](raw)
    if h['seed'] in seen: continue
    seen.add(h['seed']); q = odds(x)
    for k in h['looks']:
        if k['phase'] != 7 or len(k['options']) < 2: continue
        for o in k['options']:
            look.append(n); label.append(o['label']); V.append(np.mean(o['v'])); W.append(len(o['v'])); P.append(sum(p * (1 / (1 + np.exp(-(q[r] if k['custodes'] else -q[r]))) + b) for p, b, r in o['o']))
        seed.append(h['seed']); n += 1
look, V, W, P, seed = np.array(look), np.array(V), np.array(W, dtype=float), np.array(P), np.array(seed)
c = lambda v: v - (np.bincount(look, v * W) / np.bincount(look, W))[look]
both = [kinds(l) for l in label]; many = collections.Counter(t for k in both for t in set(k)); names = [t for t, m in many.items() if m >= 40]
X = np.stack([c(P) * 10, *[c(np.array([1.0 if t in k else 0.0 for k in both])) for t in names]], 1); y = c(V)


def fit(i): A = X[i] * W[i][:, None]; return np.linalg.solve(A.T @ X[i] + b_.l2 * np.eye(X.shape[1]) * W.mean(), A.T @ y[i])


first = np.searchsorted(look, np.arange(n)); end = np.r_[first[1:], len(look)]
def table(b): w = max(b[0] * 10, 1e-6); return {t: float(np.clip(v / w, -b_.most, b_.most)) for t, v in zip(names, b[1:])}, w
def add(t, i): k, full = both[i]; return float(np.clip(t.get(k, 0) + (t.get(full, 0) if full != k else 0), -b_.most, b_.most))


gain = np.zeros(n); part = (seed * 31) % 10
for f in range(10):
    t, _ = table(fit(part[look] != f))
    for l in np.flatnonzero(part == f):
        s = range(first[l], end[l]); old = max(s, key=lambda i: P[i]); new = max(s, key=lambda i: P[i] + add(t, i)); gain[l] = V[new] - V[old]
games = np.unique(seed); g = np.array([[gain[seed == s].sum(), (seed == s).sum()] for s in games]); rng = np.random.default_rng(1)
boot = np.sort([(lambda q: q[:, 0].sum() / q[:, 1].sum())(g[rng.integers(0, len(g), len(g))]) for _ in range(2000)])
t, w = table(fit(np.ones(len(look), bool)))
print(f'{n} looks at a move from {len(games)} games, {len(look)} options. Win chance gained per look on games left out: {gain.mean():.4f} (95% {boot[50]:.4f} to {boot[1949]:.4f}); another choice in {(gain != 0).mean():.0%}. A point of first impression is worth {w:.2f}')
for k in sorted(set(k for k in both if k[0] in names or k[1] in names), key=lambda k: t.get(k[0], 0) + t.get(k[1], 0)): print(f"  {t.get(k[0], 0) + t.get(k[1], 0):+.3f}  {k[1] if k[1] in names else k[0] + ' (any other)'}")
if b_.out: json.dump(dict(looks=n, games=len(games), most=b_.most, add={k: round(v, 4) for k, v in t.items()}), open(b_.out, 'w'), indent=1); print('wrote', b_.out)
