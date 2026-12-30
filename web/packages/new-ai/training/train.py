"""Trains the judge on finished games and runs its checkpoint (.llm/new-ai-design.md sections 7 and 8, step 4).

  python training/train.py <games folder> [--out weights.json] [--epochs N] [--hidden 64,32] [--members 4] [--limit GAMES]

The checkpoint: on games it has never seen, does it predict the winner better than looking at who is ahead on points?
"Who is ahead" gets its best form: for every round and half round, the chance of winning as a function of the lead, fitted
on the same training games. Moments of one game are not independent, so every game counts once and the uncertainty comes
from drawing whole games again (bootstrap).
"""
import argparse, base64, glob, gzip, json, os
import numpy as np
import torch
from torch import nn

ap = argparse.ArgumentParser()
ap.add_argument('games'); ap.add_argument('--out'); ap.add_argument('--epochs', type=int, default=30); ap.add_argument('--hidden', default='64,32')
ap.add_argument('--members', type=int, default=4); ap.add_argument('--limit', type=int, default=0); ap.add_argument('--threads', type=int, default=2)
ap.add_argument('--drop', type=float, default=0.3); ap.add_argument('--decay', type=float, default=0.03); ap.add_argument('--lr', type=float, default=1e-3)
ap.add_argument('--final', action='store_true', help='after the checkpoint, train on every game for the weights that are written')
ap.add_argument('--names', help='file with the feature names, one per line'); ap.add_argument('--keep', default='', help='comma separated name prefixes to use (default all)')
a = ap.parse_args()
torch.set_num_threads(a.threads)
rng = np.random.default_rng(1)


def load(folder):
    cache = os.path.join(folder, 'cache.npz')
    files = sorted(glob.glob(os.path.join(folder, '*.json.gz')))
    if os.path.exists(cache):
        c = np.load(cache)
        if int(c['n']) == len(files):
            return {k: c[k] for k in c.files}
    xs, g, rnd, phase, turn, lead, seed, win, vp, alive = [], [], [], [], [], [], [], [], [], []
    units = None
    k = 0
    for f in files:
        try:
            d = json.load(gzip.open(f))
        except Exception as e:  # a file still being written
            print('skipped', f, e); continue
        if not d['ended'] or not d['moments']:
            continue
        mine = d['custodes']
        for m in d['moments']:
            xs.append(np.frombuffer(base64.b64decode(m['x']), dtype='<f4')); g.append(k); rnd.append(m['round']); phase.append(m['phase']); turn.append(1 if m['turn'] == mine else 0); lead.append(m['lead'])
        seed.append(d['setup']['seed']); win.append(1.0 if d['vp'][0] > d['vp'][1] else 0.0 if d['vp'][0] < d['vp'][1] else 0.5); vp.append(d['vp'])
        alive.append([1.0 if u in d['alive'] else 0.0 for u in UNITS])
        k += 1
    out = dict(n=len(files), x=np.stack(xs), g=np.array(g), round=np.array(rnd), phase=np.array(phase), turn=np.array(turn), lead=np.array(lead, dtype=np.float32), seed=np.array(seed), win=np.array(win, dtype=np.float32), vp=np.array(vp, dtype=np.float32), alive=np.array(alive, dtype=np.float32))
    np.savez(cache, **out)
    return out


src = open(os.path.join(os.path.dirname(__file__), '../src/judge/features.ts')).read()
UNITS = [w for w in src[src.index('export const UNITS'):src.index('] as const')].replace('[', ' ').replace(',', ' ').replace("'", ' ').split() if w.startswith('U_')]
D = load(a.games)
if a.limit:
    keep = D['g'] < a.limit
    for k in ('x', 'g', 'round', 'phase', 'turn', 'lead'): D[k] = D[k][keep]
    for k in ('seed', 'win', 'vp', 'alive'): D[k] = D[k][:a.limit]
names = open(a.names).read().split() if a.names else [str(i) for i in range(D['x'].shape[1])]
use = np.array([not a.keep or any(n.startswith(p) for p in a.keep.split(',')) for n in names])
X = D['x'][:, use]; G = D['g']; N = len(D['win'])
# games are shared out by seed: 20% are only ever used for the checkpoint, 10% to know when to stop
part = np.array([(int(s) * 7919) % 10 for s in D['seed']])
is_test, is_val = part < 2, part == 2
tr, va, te = ~(is_test | is_val)[G], is_val[G], is_test[G]
count = np.bincount(G, minlength=N)
weight = (1 / count[G]).astype(np.float32)
Y = D['win'][G]
print(f"{N} games, {len(X)} moments, {X.shape[1]} numbers each; test {is_test.sum()} games. Custodes win {D['win'].mean():.1%}; by board and seat not shown")


def nll(p, y): p = np.clip(p, 1e-4, 1 - 1e-4); return -(y * np.log(p) + (1 - y) * np.log(1 - p))


def logistic(F, y, w, l2=1e-3, steps=60):
    F = np.c_[F, np.ones(len(F))]; b = np.zeros(F.shape[1])
    for _ in range(steps):
        p = 1 / (1 + np.exp(-F @ b)); r = w * np.maximum(p * (1 - p), 1e-6)
        H = (F * r[:, None]).T @ F + l2 * np.eye(F.shape[1]) * w.sum() / 100; s = np.linalg.solve(H, F.T @ (w * (p - y)) + l2 * b * w.sum() / 100); b -= s
        if np.abs(s).max() < 1e-7: break
    return b


half = D['round'] * 2 + D['turn']
half = np.where(D['phase'] < 6, 0, half)


def by_half(col):
    """Chance of winning as a function of one number, fitted for every half round (its own offset: who usually wins from there)."""
    p = np.zeros(len(X))
    for h in np.unique(half):
        i = half == h; j = i & tr
        if j.sum() < 5: p[i] = Y[tr].mean(); continue
        b = logistic(col[j][:, None], Y[j], weight[j]); p[i] = 1 / (1 + np.exp(-(np.c_[col[i], np.ones(i.sum())] @ b)))
    return p


ahead = by_half(D['lead'] / 20)
hand = by_half(D['x'][:, names.index('margin')]) if a.names else None

mu = X[tr].mean(0); sd = X[tr].std(0); sd[sd < 1e-3] = 1.0
Z = torch.tensor(np.clip((X - mu) / sd, -5, 5).astype(np.float32))
Yt = torch.tensor(Y); W = torch.tensor(weight / weight.mean())
VP = torch.tensor((D['vp'][G] / 50).astype(np.float32)); AL = torch.tensor(D['alive'][G])
sizes = [int(h) for h in a.hidden.split(',') if h]


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        layers, n = [], Z.shape[1]
        for i, h in enumerate(sizes): layers += [nn.Dropout(a.drop if i else a.drop / 2), nn.Linear(n, h), nn.ReLU()]; n = h
        self.body = nn.Sequential(*layers); self.win = nn.Linear(n, 1); self.vp = nn.Linear(n, 2); self.alive = nn.Linear(n, len(UNITS))

    def forward(self, z): h = self.body(z); return self.win(h)[:, 0], self.vp(h), self.alive(h)


def fit(train, stop, seed, epochs):
    torch.manual_seed(seed); net = Net()
    opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.decay)
    idx = np.flatnonzero(train); best, state, at = 9e9, None, 0
    bce = nn.functional.binary_cross_entropy_with_logits
    for e in range(epochs):
        net.train(); np.random.default_rng(seed * 100 + e).shuffle(idx)
        for s in range(0, len(idx), 512):
            i = torch.tensor(idx[s:s + 512]); w, v, al = net(Z[i]); wt = W[i]
            loss = (bce(w, Yt[i], reduction='none') * wt).mean() + 0.5 * (((v - VP[i]) ** 2).mean(1) * wt).mean() + 0.2 * (bce(al, AL[i], reduction='none').mean(1) * wt).mean()
            opt.zero_grad(); loss.backward(); opt.step()
        if stop is not None:
            net.eval()
            with torch.no_grad(): p = torch.sigmoid(net(Z[torch.tensor(stop)])[0]).numpy()
            v = (nll(p, Y[stop]) * weight[stop]).sum() / weight[stop].sum()
            if v < best: best, state, at = v, {k: t.clone() for k, t in net.state_dict().items()}, e
            elif e - at > 6: break
    if state: net.load_state_dict(state)
    net.eval(); return net, at + 1


def predict(nets):
    with torch.no_grad(): return torch.sigmoid(torch.stack([n(Z)[0] for n in nets]).mean(0)).numpy()


fits = [fit(tr, np.flatnonzero(va), s, a.epochs) for s in range(a.members)]
nets = [n for n, _ in fits]; P = predict(nets)
print('epochs', [e for _, e in fits])


def score(p, i): w = weight[i]; return (nll(p[i], Y[i]) * w).sum() / w.sum(), (((p[i] - Y[i]) ** 2) * w).sum() / w.sum(), (((p[i] > .5) == (Y[i] > .5)) * (Y[i] != .5) * w).sum() / (w * (Y[i] != .5)).sum()


def per_game(p, i): return np.bincount(G[i], nll(p[i], Y[i]) * weight[i], minlength=N) / np.maximum(np.bincount(G[i], weight[i], minlength=N), 1e-9)


models = [('ahead on points', ahead)] + ([('hand-written judge', hand)] if hand is not None else []) + [('learned judge', P)]
rows = [('all moments', te), *[(f'round {r}', te & (D['round'] == r) & (D['phase'] >= 6)) for r in range(1, 6)], ('before round 1', te & (D['phase'] < 6))]
print(f"{'on unseen games':18}" + ''.join(f'{n:>34}' for n, _ in models) + f"{'learned better than ahead by':>34}")
for label, i in rows:
    if i.sum() == 0: continue
    gi = np.unique(G[i]); d = (per_game(ahead, i) - per_game(P, i))[gi]
    boot = np.sort([d[rng.integers(0, len(d), len(d))].mean() for _ in range(2000)])
    print(f'{label:18}' + ''.join('{:>34}'.format('loss {:.3f} brier {:.3f} right {:.1%}'.format(*score(p, i))) for _, p in models) + f'{d.mean():>14.3f} (95%: {boot[50]:+.3f} to {boot[1949]:+.3f})')
if hand is not None:
    i = te; gi = np.unique(G[i]); d = (per_game(hand, i) - per_game(P, i))[gi]; boot = np.sort([d[rng.integers(0, len(d), len(d))].mean() for _ in range(2000)])
    print(f'learned better than the hand-written judge by {d.mean():.3f} (95%: {boot[50]:+.3f} to {boot[1949]:+.3f})')
# is 70% really 70%?
q = np.clip((P[te] * 10).astype(int), 0, 9)
print('said -> happened: ' + ', '.join(f"{(P[te][q == b] * weight[te][q == b]).sum() / weight[te][q == b].sum():.0%}->{(Y[te][q == b] * weight[te][q == b]).sum() / weight[te][q == b].sum():.0%}" for b in range(10) if (q == b).sum() > 50))

if a.out:
    if a.final:
        n = max(1, round(np.mean([e for _, e in fits]))); nets = [fit(np.ones(len(X), bool), None, 50 + s, n)[0] for s in range(a.members)]
    r = lambda t: [float(f'{v:.5g}') for v in t.detach().numpy().reshape(-1)]
    out = dict(games=N, numbers=int(use.size), use=np.flatnonzero(use).tolist(), mean=[float(f'{v:.5g}') for v in mu], scale=[float(f'{v:.5g}') for v in sd],
               members=[dict(layers=[dict(n=l.out_features, w=r(l.weight), b=r(l.bias)) for l in [*[m for m in net.body if isinstance(m, nn.Linear)], net.win]]) for net in nets])
    json.dump(out, open(a.out, 'w')); print('wrote', a.out, os.path.getsize(a.out) // 1024, 'KB')
