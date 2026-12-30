"""Teaches the judge to see at first sight what a long look found (.llm/new-ai-design.md section 7, training loop 3).

  python training/looks.py <looks folder> <games folder> --start weights.json --out weights.json

Two lessons at once, so that it does not forget the first: who won (finished games, as train.py), and which of several
options from one position turned out better (scripts/looks.ts). Differences within a look are what counts for choosing.
Looks are shared out by game: 20% are only for the final measurement, 10% to know when to stop.
"""
import argparse, glob, gzip, io, json, os, sys, tarfile
import numpy as np
import torch
from torch import nn

ap = argparse.ArgumentParser()
ap.add_argument('looks'); ap.add_argument('games'); ap.add_argument('--start', required=True); ap.add_argument('--out');
ap.add_argument('--epochs', type=int, default=20); ap.add_argument('--lr', type=float, default=3e-4); ap.add_argument('--threads', type=int, default=2)
ap.add_argument('--rank', type=float, default=1.0); ap.add_argument('--drop', type=float, default=0.3); ap.add_argument('--decay', type=float, default=0.03); ap.add_argument('--tune', action='store_true')
a = ap.parse_args(); torch.set_num_threads(a.threads)


def packs(folder):
    for f in sorted(glob.glob(os.path.join(folder, '**/*'), recursive=True)):
        if f.endswith('.look.gz'): yield open(f, 'rb').read()
        elif f.endswith('.tar'):
            with tarfile.open(f) as t:
                for m in t.getmembers():
                    if m.isfile() and m.name.endswith('.look.gz'): yield t.extractfile(m).read()


def unpack(raw):
    raw = gzip.decompress(raw); n = int.from_bytes(raw[:4], 'little'); h = json.loads(raw[4:4 + n])
    return h, (np.frombuffer(raw[4 + n:], dtype='<i2').reshape(len(h['names']), h['rows']).T / 1000).astype(np.float32)


# looks: one row per outcome; outcome -> option -> look
X, O_p, O_b, O_opt, O_sign, V, OPT_look, L_seed, L_phase, seen = [], [], [], [], [], [], [], [], [], set()
rows = 0
for raw in packs(a.looks):
    h, x = unpack(raw)
    if h['seed'] in seen: continue
    seen.add(h['seed']); X.append(x)
    for k in h['looks']:
        if len(k['options']) < 2: continue
        for o in k['options']:
            for p, b, r in o['o']: O_p.append(p); O_b.append(b); O_opt.append(len(V)); O_sign.append(1.0 if k['custodes'] else -1.0); 
            OPT_look.append(len(L_seed)); V.append(o['v']); seen_rows = [r + rows for _, _, r in o['o']]; 
            if 'ROW' not in globals(): ROW = []
            ROW += seen_rows
        L_seed.append(h['seed']); L_phase.append(k['phase'])
    rows += len(x)
X = np.concatenate(X); ROW = np.array(ROW); O_p, O_b, O_sign = (np.array(v, dtype=np.float32) for v in (O_p, O_b, O_sign)); O_opt = np.array(O_opt); OPT_look = np.array(OPT_look); L_seed = np.array(L_seed); L_phase = np.array(L_phase)
VM = np.array([np.mean(v) for v in V], dtype=np.float32); VN = np.array([np.std(v, ddof=1) / len(v) ** .5 if len(v) > 1 else 0 for v in V])
part = (L_seed * 7919 // 7) % 10; te_l, va_l = part < 2, part == 2; tr_l = ~(te_l | va_l)
nl, no = len(L_seed), len(V)
print(f'{nl} looks from {len(set(L_seed))} games, {no} options, {len(X)} pictures; throw-to-throw error of a value {np.mean(VN):.3f}')

# finished games, as train.py reads them
sys.argv = ['train.py', a.games]; src = open(os.path.join(os.path.dirname(__file__), 'train.py')).read(); env = {'__file__': os.path.join(os.path.dirname(__file__), 'train.py')}
exec(src[:src.index('# games are shared out by seed')], env)
GX, GG, GY = env['X'], env['G'], env['D']['win'][env['G']]; seed = env['D']['seed'][GG]; gp = (seed * 7919 // 7) % 10
gw = (1 / np.bincount(GG)[GG]).astype(np.float32); gtr, gva, gte = gp > 2, gp == 2, gp < 2

# it starts from what the judge already knows
K = json.load(open(a.start)); assert len(K['use']) == GX.shape[1]; mu, sd = np.array(K['mean'], dtype=np.float32), np.array(K['scale'], dtype=np.float32)
z = lambda q: torch.tensor(np.clip((q - mu) / sd, -5, 5).astype(np.float32))
Z, GZ = z(X[ROW]), z(GX); T = lambda v: torch.tensor(np.asarray(v))
tp, tb, ts, topt, tv, tl = T(O_p), T(O_b), T(O_sign), T(O_opt), T(VM), T(OPT_look); GYt, GW = T(GY.astype(np.float32)), T(gw / gw.mean())
first = np.searchsorted(OPT_look, np.arange(nl)); ofirst = np.searchsorted(O_opt, np.arange(no + 1)); oend = np.r_[first[1:], no]


class Net(nn.Module):
    def __init__(self, m):
        super().__init__(); self.layers = nn.ModuleList(); n = Z.shape[1]
        for l in m['layers']:
            f = nn.Linear(n, l['n']); f.weight.data = torch.tensor(l['w']).reshape(l['n'], n); f.bias.data = torch.tensor(l['b']); self.layers.append(f); n = l['n']
        self.straight = nn.Linear(Z.shape[1], 1, bias=False); self.straight.weight.data = torch.tensor(m['straight']).reshape(1, -1)

    def forward(self, q):
        v = q
        for i, l in enumerate(self.layers):
            v = nn.functional.dropout(v, a.drop, self.training) if i else v
            v = l(v); v = torch.relu(v) if i < len(self.layers) - 1 else v
        return (v + self.straight(q))[:, 0]


def options(odds, out, base):
    """Win chance of each option for the seat that chooses."""
    return torch.zeros(int(base)).index_add_(0, out[1], out[0] * (torch.sigmoid(odds * out[2]) + out[3]))


def batch(ls):
    opts = np.concatenate([np.arange(first[l], oend[l]) for l in ls]); outs = np.concatenate([np.arange(ofirst[o], ofirst[o + 1]) for o in opts])
    re = np.full(no, -1); re[opts] = np.arange(len(opts)); lk = np.repeat(np.arange(len(ls)), oend[ls] - first[ls])
    return torch.tensor(outs), torch.tensor(re[O_opt[outs]]), torch.tensor(opts), torch.tensor(lk), len(ls)


def centred(v, lk, n): c = torch.bincount(lk, minlength=n).float(); return v - (torch.zeros(n).index_add_(0, lk, v) / c)[lk]


def regret(pick_from, ls):
    """How much win chance (by the long look) the first choice gives away against the best option of the look."""
    r = []
    for l in ls: s = slice(first[l], oend[l]); r.append(VM[s].max() - VM[s][np.argmax(pick_from[s])])
    return np.array(r)


def value(nets, ls):
    outs, re, opts, lk, n = batch(ls)
    with torch.no_grad(): od = torch.stack([m(Z[outs]) for m in nets]).mean(0); v = options(od, (tp[outs], re, ts[outs], tb[outs]), len(opts))
    full = np.full(no, -9.0); full[opts.numpy()] = v.numpy(); return full


def game_loss(nets, i):
    with torch.no_grad(): p = torch.sigmoid(torch.stack([m(GZ[torch.tensor(np.flatnonzero(i))]) for m in nets]).mean(0)).numpy()
    y, w = GY[i], gw[i]; p = np.clip(p, 1e-4, 1 - 1e-4); return -(w * (y * np.log(p) + (1 - y) * np.log(1 - p))).sum() / w.sum()


def rank_loss(nets, ls):
    """How far off the differences between the options of a look are (smooth, unlike the regret: used to know when to stop)."""
    outs, re, opts, lk, n = batch(ls)
    with torch.no_grad(): v = options(torch.stack([m(Z[outs]) for m in nets]).mean(0), (tp[outs], re, ts[outs], tb[outs]), len(opts)); return float(((centred(v, lk, n) - centred(tv[opts], lk, n)) ** 2).mean())


def fit(s):
    torch.manual_seed(s); rng = np.random.default_rng(s); net = Net(K['members'][s]); opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.decay)
    L, GI = np.flatnonzero(tr_l), np.flatnonzero(gtr); net.eval(); bad = 0; best = game_loss([net], gva) + a.rank * 100 * rank_loss([net], np.flatnonzero(va_l)); state = {k: t.clone() for k, t in net.state_dict().items()}; bce = nn.functional.binary_cross_entropy_with_logits
    vl = np.flatnonzero(va_l); steps = max(1, len(L) // 64)
    for e in range(a.epochs):
        net.train(); rng.shuffle(L)
        for k in range(steps):
            i = torch.tensor(rng.choice(GI, 512)); loss = (bce(net(GZ[i]), GYt[i], reduction='none') * GW[i]).mean()
            outs, re, opts, lk, n = batch(L[k * 64:(k + 1) * 64]); v = options(net(Z[outs]), (tp[outs], re, ts[outs], tb[outs]), len(opts))
            loss = loss + a.rank * 100 * ((centred(v, lk, n) - centred(tv[opts], lk, n)) ** 2).mean()
            opt.zero_grad(); loss.backward(); opt.step()
        net.eval(); g = game_loss([net], gva); r = rank_loss([net], vl); m = g + a.rank * 100 * r
        if m < best: best, state, bad = m, {k: t.clone() for k, t in net.state_dict().items()}, 0
        else:
            bad += 1
            if bad > 4: break
        if e % 4 == 0: print(f'  {s}.{e}: games {g:.4f} differences {r * 1e4:.3f}', flush=True)
    net.load_state_dict(state); net.eval(); return net


old = [Net(m).eval() for m in K['members']]; nets = [fit(s) for s in range(len(K['members']))]
use = va_l if a.tune else te_l; ls = np.flatnonzero(use); q = regret(value(nets, ls), ls)
# what the judge it started from would choose, and a blind pick
b = regret(value(old, ls), ls); blind = np.array([VM[first[l]:oend[l]].max() - VM[first[l]:oend[l]].mean() for l in ls])
rg = np.random.default_rng(1); d = b - q; boot = np.sort([d[rg.integers(0, len(d), len(d))].mean() for _ in range(2000)])
print(f'given away per decision on {len(ls)} unseen looks: before {b.mean():.4f}, taught {q.mean():.4f} (better by {d.mean():.4f}, 95% {boot[50]:.4f} to {boot[1949]:.4f}), blind {blind.mean():.4f}')
for p in sorted(set(L_phase[ls])): i = L_phase[ls] == p; print(f'  phase {p}: {i.sum()} looks, before {b[i].mean():.4f}, taught {q[i].mean():.4f}, blind {blind[i].mean():.4f}')
print('who wins, unseen games: loss', round(float(game_loss(old, gva if a.tune else gte)), 4), 'before,', round(float(game_loss(nets, gva if a.tune else gte)), 4), 'taught')
if a.out:
    r = lambda t: [float(f'{v:.4g}') for v in t.detach().numpy().reshape(-1)]
    json.dump(dict(games=int(GG.max() + 1), looks=nl, numbers=GX.shape[1], use=list(range(GX.shape[1])), mean=[float(f'{v:.5g}') for v in mu], scale=[float(f'{v:.5g}') for v in sd],
                   members=[dict(straight=r(m.straight.weight), layers=[dict(n=l.out_features, w=r(l.weight), b=r(l.bias)) for l in m.layers]) for m in nets]), open(a.out, 'w')); print('wrote', a.out)
