"""Works out which preferences win points (.llm/new-ai-design.md section 7, training loop 3), from the games of scripts/tune.ts.

  python training/tune.py <folder with *.jsonl> [--lean leanings.json (what the games started from)] [--out leanings.json]

In every game each kind of option was nudged up or down at random for each army. All effects on the points difference are
fitted at once and pulled towards zero as far as their uncertainty asks (the more they vary beyond chance, the less).
Whether the result really plays better is for a match to say (scripts/match.ts +lean:).
"""
import argparse, glob, json, os
from collections import Counter
import numpy as np

ap = argparse.ArgumentParser(); ap.add_argument('games'); ap.add_argument('--lean'); ap.add_argument('--out'); ap.add_argument('--most', type=float, default=45); ap.add_argument('--common', type=float, default=0.25); ap.add_argument('--sure', type=float, default=0, help='only effects this many standard errors from zero'); ap.add_argument('--size', type=float, default=1, help='share of a full nudge'); a = ap.parse_args()
G = {}
for f in glob.glob(os.path.join(a.games, '**/*.jsonl'), recursive=True):
    for l in open(f):
        try: g = json.loads(l)
        except ValueError: continue
        if g.get('ended') and 'step' in g: G[g['seed']] = g
G = list(G.values()); lists = [set(g['met']) for g in G if 'met' in g]; many = Counter(k for m in lists for k in m)
keys = sorted(k for k, n in many.items() if n >= a.common * len(lists)); M = 0xffffffff


def sign(seeds, key):
    """scripts/tune.ts upOrDown, for all games at once."""
    out = np.empty(len(seeds))
    for i, s in enumerate(seeds):
        h = 0x811c9dc5
        for ch in f'{s}|{key}': h = (h ^ ord(ch)) * 0x01000193 & M
        h ^= h >> 16; h = h * 0x85ebca6b & M; h ^= h >> 13; h = h * 0xc2b2ae35 & M; h ^= h >> 16; out[i] = 1 if h & 1 else -1
    return out


seeds = [g['seed'] for g in G]; y = np.clip([g['vp'][0] - g['vp'][1] for g in G], -a.most, a.most).astype(float); step = G[0]['step']; assert all(g['step'] == step for g in G)
played = lambda k: np.array([g.get('hunter') is None or k.startswith(g['hunter']) for g in G])  # --hunt: only one army played with changes
X = np.stack([sign(seeds, k) * played(k) * (1 if k.startswith('custodes') else -1) for k in keys], 1)
D = np.array([[g['board'] == b and g['first'] == f for b in 'ABC' for f in ('custodes', 'orks')] + [g.get('hunter') == 'orks'] for g in G], dtype=float)
y = y - D @ np.linalg.lstsq(D, y, rcond=None)[0]; X = X - D @ np.linalg.lstsq(D, X, rcond=None)[0]
b, _, _, _ = np.linalg.lstsq(X, y, rcond=None); s2 = ((y - X @ b) ** 2).sum() / (len(y) - X.shape[1] - 6); se = np.sqrt(np.diag(np.linalg.inv(X.T @ X)) * s2)
real = max(0.0, (b ** 2).mean() - (se ** 2).mean()); keep = real / (real + se ** 2); good = b * keep
print(f'{len(G)} games, {len(keys)} kinds of option met in {a.common:.0%} of games or more. One effect is known to within {se.mean():.2f} points; beyond chance the effects vary by {real ** .5:.2f}. If they add up, following them gains {np.abs(good).sum():.1f} points a game')
for i in np.argsort(-np.abs(b / se))[:30]: print(f'  {b[i]:+.2f} (se {se[i]:.2f}) kept {good[i]:+.2f}  {keys[i]}')
if a.out:
    was = json.load(open(a.lean)) if a.lean else dict(games=0, add={}, bonus={}); size = np.abs(good).max() or 1
    # a full nudge for the strongest effect, less for the weaker ones: beyond the nudge nothing was measured
    # nudges learned one by one do not simply add up: after the first round small, sure steps are safer (.llm/new-ai-build-plan.md)
    for k, v, z in zip(keys, good / size, b / se):
        if abs(z) < a.sure: continue
        t, k, one = ('bonus', k[:-6], 0.25) if k.endswith('|bonus') else ('add', k, step); was[t][k] = round(was[t].get(k, 0) + float(np.sign(v) * min(1, abs(v) * 1.5)) * one * a.size, 4)
    was['games'] += len(G); json.dump(was, open(a.out, 'w'), indent=1); print('wrote', a.out)
