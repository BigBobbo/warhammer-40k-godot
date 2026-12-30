"""Trains the movement model (.llm/new-ai-phase-models.md, step 2) on what scripts/moves.ts wrote down.

  python training/moves.py <folder> --exam <folder> --out weights/movement-1.json [--members 4] [--hidden 96,32]

The network is shown a position and one move and answers with one number. It learns the differences between the moves
of one decision: which of them did better when they were played out. `--exam`: games of their own, only for the final
measurement, each move played out more often. 10% of the other games are only used to know when to stop.
Also prints the "what's missing" check: how often a random legal move does better than the best listed one.
"""
import argparse, glob, gzip, json, os, tarfile
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('folder'); ap.add_argument('--exam'); ap.add_argument('--out'); ap.add_argument('--members', type=int, default=4); ap.add_argument('--hidden', default='96,32')
ap.add_argument('--epochs', type=int, default=60); ap.add_argument('--lr', type=float, default=1e-3); ap.add_argument('--decay', type=float, default=0.02); ap.add_argument('--drop', type=float, default=0.2)
ap.add_argument('--own', type=float, default=0.3, help='how much learning the value at the end of the own turn counts beside the value after the enemy\'s'); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--check', action='store_true')
ap.add_argument('--limit', type=int, default=0)
a = ap.parse_args()


def files(folder):
    for f in sorted(glob.glob(os.path.join(folder, '**/*'), recursive=True)):
        if f.endswith('.moves.gz'): yield open(f, 'rb').read()
        elif f.endswith('.tar'):
            with tarfile.open(f) as t:
                for m in t.getmembers():
                    if m.isfile() and m.name.endswith('.moves.gz'): yield t.extractfile(m).read()


P, M, ME, ROWS, D, seen = [], [], [], [], [], set()   # positions, moves as listed, moves as they end, (decision, tried), decisions
names = None
import itertools
EXAM = set()
for raw, exam in itertools.chain(((x, False) for x in files(a.folder)), ((x, True) for x in (files(a.exam) if a.exam else ()))):
    raw = gzip.decompress(raw); n = int.from_bytes(raw[:4], 'little'); h = json.loads(raw[4:4 + n])
    if h['seed'] in seen: continue
    seen.add(h['seed']); EXAM.update([h['seed']] if exam else []); names = names or (h['position'], h['move']); assert names == (h['position'], h['move'])
    q = np.frombuffer(raw[4 + n:], dtype='<i2').astype(np.float32) / 1000
    lens = np.array([len(h['position']) if c == '0' else len(h['move']) for c in h['lengths']]); at = np.r_[0, np.cumsum(lens)]
    for d in h['decisions']:
        k = len(d['tried']); r = d['moves']
        P.append(q[at[d['position']]:at[d['position'] + 1]])
        for i, t in enumerate(d['tried']): M.append(q[at[r + i]:at[r + i + 1]]); ME.append(q[at[r + k + i]:at[r + k + i + 1]]); ROWS.append((len(D), t))
        D.append({'seed': h['seed'], **{x: d[x] for x in ('round', 'custodes', 'unit', 'type', 'listed')}})
P, M, ME = np.array(P), np.array(M), np.array(ME); of = np.array([r[0] for r in ROWS]); T = [r[1] for r in ROWS]
start = np.r_[np.searchsorted(of, np.arange(len(D))), len(of)]
V = [np.array(t['v']) for t in T]; Y = np.array([v[:, -1].mean() for v in V], dtype=np.float32)   # after the enemy's turn
first, now = np.array([t['first'] for t in T]), np.array([t['now'] for t in T])
seeds = np.array([d['seed'] for d in D]); part = (seeds * 7919 // 7) % 10; te = np.array([s in EXAM for s in seeds]) if a.exam else part < 2; va = (part == 2) & ~te; tr = ~(te | va)
print(f'{len(D)} decisions from {len(seen)} games, {len(T)} moves, {P.shape[1]}+{M.shape[1]} numbers')


def ci(x): x = np.asarray(x, dtype=float); s = x.std(ddof=1) / len(x) ** .5 if len(x) > 1 else 0; return f'{x.mean():+.4f} ({x.mean() - 1.96 * s:+.4f} to {x.mean() + 1.96 * s:+.4f})'


def clustered(x, which):
    """mean and 95% range with the games, not the decisions, as the unit"""
    x = np.asarray(x, dtype=float); g = {}
    for v, s in zip(x, seeds[which]): g.setdefault(s, []).append(v)
    m = x.mean(); r = np.array([sum(v) - m * len(v) for v in g.values()]); s = (r ** 2).sum() ** .5 / len(x)
    return f'{m:+.4f} ({m - 1.96 * s:+.4f} to {m + 1.96 * s:+.4f})'


if a.check:
    # chosen on half of the throws, compared on the other half: no lucky winners
    out, wins, pair = [], [], []
    for d in range(len(D)):
        i = np.arange(start[d], start[d + 1]); src = np.array([T[j]['from'] for j in i]); rnd = i[src == 'random']; lst = i[src != 'random']
        if len(rnd) < 2 or len(lst) < 2: continue
        k = V[i[0]].shape[0] // 2; val = lambda j, s: V[j][s, -1].mean()
        diffs = []
        for s, t in ((slice(0, k), slice(k, None)), (slice(k, None), slice(0, k))):
            m = min(len(rnd), len(lst)); br = max(rnd[:m], key=lambda j: val(j, s)); bl = max(lst, key=lambda j: val(j, s)); diffs.append(val(br, t) - val(bl, t))
        out.append((d, np.mean(diffs)))
        g = lambda grp: np.mean([val(j, slice(None)) for j in grp])
        pair.append({n: g(i[[x.startswith(n) for x in src]]) - g(i) for n in ('stay', 'first', 'guide', 'grid', 'random') if any(x.startswith(n) for x in src)})
    w = np.array([o[0] for o in out]); x = np.array([o[1] for o in out])
    print(f'what is missing: {len(x)} decisions; best random minus best listed: {clustered(x, w)}; random clearly better (>0.02) in {(x > 0.02).mean():.1%}, clearly worse in {(x < -0.02).mean():.1%}')
    for ty in sorted(set(D[i]['type'] for i in w)): q = np.array([D[i]['type'] == ty for i in w]); print(f'   {ty:20s} {q.sum():5d} {ci(x[q])}')
    for n in ('stay', 'first', 'guide', 'grid', 'random'): print(f'   average of the {n:7s} moves against the average of all: {ci([p[n] for p in pair if n in p])}')
    gs = {}
    for j, t in enumerate(T):
        if t['from'].startswith('guide'): gs.setdefault(t['from'], []).append(Y[j] - Y[start[of[j]]:start[of[j] + 1]].mean())
    for k, v in sorted(gs.items()): print(f'   {k:48s} {len(v):5d} {ci(v) if len(v) > 1 else ""}')
    noise = np.mean([v[:, -1].std(ddof=1) for v in V]); print(f'   one play-out is off by {noise:.3f} (after the enemy turn), {np.mean([v[:, 0].std(ddof=1) for v in V]):.3f} (own turn)')
    raise SystemExit

import torch
from torch import nn
torch.set_num_threads(a.threads); torch.manual_seed(1)
fit = tr[of]
def scale(x): mu, sd = x.mean(0), x.std(0); use = np.where(sd > 1e-3)[0]; return use, mu[use], np.maximum(sd[use], 0.02)
pu, pm, ps = scale(P[tr]); mu, mm, ms = scale(np.concatenate([M[fit], ME[fit]]))
Zp = torch.tensor(np.clip((P[:, pu] - pm) / ps, -5, 5).astype(np.float32)); Zm = [torch.tensor(np.clip((x[:, mu] - mm) / ms, -5, 5).astype(np.float32)) for x in (M, ME)]
OF, YT = torch.tensor(of), torch.tensor(np.stack([[v[:, -1].mean() for v in V], [v[:, 0].mean() for v in V]], 1).astype(np.float32) * 10); cnt = torch.tensor(np.bincount(of, minlength=len(D)).astype(np.float32))


class Net(nn.Module):
    def __init__(self, hidden):
        super().__init__(); n = Zp.shape[1] + Zm[0].shape[1]; self.layers = nn.ModuleList()
        for q in hidden + [2]: self.layers.append(nn.Linear(n, q)); n = q

    def forward(self, p, m):
        v = nn.functional.dropout(torch.cat([p, m], 1), a.drop, self.training)
        for i, l in enumerate(self.layers): v = l(torch.relu(v) if i else v)
        return v


def centred(v, g, n): s = torch.zeros(n, v.shape[1]).index_add_(0, g, v); c = torch.zeros(n).index_add_(0, g, torch.ones(len(v))); return v - (s / c.clamp(min=1)[:, None])[g]


def rows_of(ds): return np.concatenate([np.arange(start[d], start[d + 1]) for d in ds]) if len(ds) else np.array([], dtype=int)


def loss_on(net, ds, which, train_=False):
    r = rows_of(ds); g = torch.tensor(np.repeat(np.arange(len(ds)), np.diff(start)[ds])); p = net(Zp[OF[r]], Zm[which][r])
    e = ((centred(p, g, len(ds)) - centred(YT[r], g, len(ds))) ** 2).mean(0)
    return e[0] + a.own * 3 * e[1] if train_ else e[0]


def train(seed):
    torch.manual_seed(seed); rng = np.random.default_rng(seed); net = Net([int(x) for x in a.hidden.split(',')]); opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.decay)
    tds, vds = np.where(tr)[0], np.where(va)[0]; best, keep, bad = 1e9, None, 0
    if a.limit: tds = tds[:a.limit]
    for e in range(a.epochs):
        net.train(); rng.shuffle(tds)
        for i in range(0, len(tds), 64):
            opt.zero_grad(); l = loss_on(net, tds[i:i + 64], int(rng.random() < 0.5), True); l.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1); opt.step()
        net.eval()
        with torch.no_grad(): v = float(loss_on(net, vds, 0))
        if v < best - 1e-5: best, keep, bad = v, {k: x.clone() for k, x in net.state_dict().items()}, 0
        else:
            bad += 1
            if bad >= 6: break
    net.load_state_dict(keep); net.eval(); return net, best, e


nets = []
for s in range(a.members): net, b, e = train(s + 1); nets.append(net); print(f'net {s + 1}: {e + 1} rounds, error {b:.4f} against {float(((lambda r, g: (centred(YT[r], g, int(va.sum())) ** 2)[:, 0].mean())(rows_of(np.where(va)[0]), torch.tensor(np.repeat(np.arange(int(va.sum())), np.diff(start)[np.where(va)[0]]))))):.4f} for knowing nothing')
with torch.no_grad(): score = [torch.stack([n(Zp[OF], z) for n in nets]).mean(0)[:, 0].numpy() for z in Zm]


def measure(ds, name):
    """on games it never saw: does it pick what the harder thinking picked, and how good is what it picks?"""
    res = {k: ([], []) for k in ('model', 'today, with nudges', 'first impression', 'any move')}
    for d in ds:
        i = np.arange(start[d], start[d + 1]); y = Y[i]; top = y.max()
        for k, s in (('model', score[0]), ('today, with nudges', now), ('first impression', first)): j = i[np.argmax(s[i])]; res[k][0].append(Y[j] >= top - 1e-9); res[k][1].append(Y[j] - y.mean())
        res['any move'][0].append((y >= top - 1e-9).mean()); res['any move'][1].append(0)
    print(f'{name}: {len(ds)} decisions')
    for k, (g, v) in res.items(): print(f'   {k:20s} same choice as the harder thinking {np.mean(g):.1%}; win chance above the average move {clustered(v, ds)}')
    print(f'   model against today: same choice {clustered(np.array(res["model"][0], float) - np.array(res["today, with nudges"][0], float), ds)}; win chance {clustered(np.array(res["model"][1]) - np.array(res["today, with nudges"][1]), ds)}')


measure(np.where(va)[0], 'to know when to stop'); measure(np.where(te)[0], 'unseen games')
if a.out:
    # the second output (the value at the end of the own turn) only helped it to learn: the model answers with one number
    L = lambda net: {'layers': [{'n': 1 if l.out_features == 2 else l.out_features, 'w': [round(float(x), 5) for x in (l.weight[:1] if l.out_features == 2 else l.weight).detach().numpy().ravel()], 'b': [round(float(x), 5) for x in (l.bias[:1] if l.out_features == 2 else l.bias).detach().numpy()]} for l in net.layers]}
    N = lambda n, u, m, s: {'numbers': n, 'use': [int(x) for x in u], 'mean': [round(float(x), 5) for x in m], 'scale': [round(float(x), 5) for x in s]}
    json.dump({'kind': 'movement', 'decisions': int(tr.sum()), 'position': N(P.shape[1], pu, pm, ps), 'move': N(M.shape[1], mu, mm, ms), 'members': [L(n) for n in nets]}, open(a.out, 'w'), separators=(',', ':'))
    print(f'{a.out}: {os.path.getsize(a.out) // 1024} kB')
