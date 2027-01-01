"""The general judge: one network for any army and list (.llm/new-ai-general-inputs.md). Reads the cards scripts/deal.ts wrote.

  python training/general.py <deal files ...> [--out weights.json] [--epochs N] [--members M] [--without kind.group ...] [--minutes N]

How any number of cards becomes numbers: training/cards.py. With the battle card one last net makes one number of them for each side. The answer is the difference of the two sides, so that both seats' chances always add up to one.

Exam: whole games never trained on (one in seven); every game counts once.
"""
import argparse, base64, json, os, time
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F
from cards import Average, Cards, Deck, KINDS, layers, packed_scales

ap = argparse.ArgumentParser()
ap.add_argument('files', nargs='+'); ap.add_argument('--out'); ap.add_argument('--epochs', type=int, default=12); ap.add_argument('--members', type=int, default=1)
ap.add_argument('--without', nargs='*', default=[]); ap.add_argument('--minutes', type=float, default=1e9); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--limit', type=int, default=0)
ap.add_argument('--lr', type=float, default=2e-3); ap.add_argument('--decay', type=float, default=0.02); ap.add_argument('--drop', type=float, default=0.15); ap.add_argument('--batch', type=int, default=256); ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--average', type=float, default=0.995, help='what is handed in is a running average of the weights (0: the last ones)'); ap.add_argument('--smooth', type=float, default=0., help='how much of every answer is "could go either way"'); ap.add_argument('--margin', type=float, default=0.5, help='how much learning the final lead counts beside who won'); ap.add_argument('--wide', type=float, default=1.0); ap.add_argument('--answers', help='write what the nets say of the first 300 moments, to compare with src/cards/net.ts'); ap.add_argument('--all', action='store_true', help='also learn from the exam games (for the weights that are used)')
ap.add_argument('--fold', type=int, default=0, help='which seventh of the games is the exam; settings are chosen on another one than the final measurement')
ap.add_argument('--beside', help='also examine these weights, on the same exam')
a = ap.parse_args()
torch.set_num_threads(a.threads)
deck = Deck(sorted(a.files)); names = deck.names
size = {k: len(names[k]) for k in KINDS}
print(f'{len(deck.games)} games, {len(deck.momentOf)} moments, {len(deck.unitOf)} unit cards; cards {size}', flush=True)
rng = np.random.default_rng(a.seed); scale, keep = deck.scales(KINDS, a.without, a.seed)
if a.without: print('left out:', a.without, {k: int((keep[k] == 0).sum()) for k in KINDS})
AT = {n: names['battle'].index('battle.' + n) for n in ('round', 'lead')}


class General(Cards):
    def __init__(self, scale=scale, keep=keep, wide=a.wide):
        super().__init__(scale, keep, wide); h = max(4, int(64 * wide))
        self.head = nn.Sequential(nn.Dropout(a.drop), nn.Linear(4 * self.n + self.places + size['battle'], h), nn.ReLU(), nn.Dropout(a.drop), nn.Linear(h, 1)); self.lead = nn.Linear(h, 1)
        # a short cut from the points to the answer, one number per round: a lead late in the game settles it whatever the table says
        self.points = nn.Parameter(torch.tensor([.2, .3, .5, .9, 1.8]))

    def forward(self, b):
        x = self.head[:-1](self.table(b, self.units(b))); raw = b['battle']
        v, l = self.head[-1](x)[:, 0] + self.points[(raw[:, AT['round']] * 5).round().long().clamp(1, 5) - 1] * raw[:, AT['lead']], self.lead(x)[:, 0]
        return v[0::2] - v[1::2], l[0::2] - l[1::2]


def nets_of(file):
    """The nets of a weights file, to examine them again."""
    f = json.load(open(file)); un = lambda s: np.frombuffer(base64.b64decode(s), '<f4').copy(); assert f['names'] == names, 'trained on other cards'
    sc = {k: [un(x) for x in f['scale'][k]] for k in KINDS}; out = []
    for m in f['members']:
        net = General({k: v[:2] for k, v in sc.items()}, {k: v[2] for k, v in sc.items()}, m['unit'][-1]['n'] / 32)
        with torch.no_grad():
            for k in ('weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit', 'head'):
                for l, x in zip([l for l in getattr(net, k) if isinstance(l, nn.Linear)], m[k]): l.weight.copy_(torch.tensor(un(x['w'])).reshape(x['n'], -1)); l.bias.copy_(torch.tensor(un(x['b'])))
            net.points.copy_(torch.tensor(m['points']))
        out.append(net)
    return out


gameOf = deck.momentOf[:, 0]; seeds = np.array([g['seed'] for g in deck.games])
exam = (seeds * 2654435761 % 2 ** 32) % 7 == a.fold
if a.limit: exam_ok = exam; use = np.flatnonzero(~exam)[:a.limit]; train_g = np.zeros(len(seeds), bool); train_g[use] = True
else: train_g = ~exam
if a.all: train_g = np.ones(len(seeds), bool)
if not exam.any(): exam[-1] = True; train_g &= ~exam
tr, ex = np.flatnonzero(train_g[gameOf]), np.flatnonzero(exam[gameOf])
sd = max(1., deck.lead.std()); print(f'{train_g.sum()} games to learn from, {exam.sum()} for the exam; seat 1 wins {deck.win.mean():.3f}, spread of the lead {sd:.1f}', flush=True)


def ask(net, ms):
    net.eval(); out = []
    with torch.no_grad():
        for i in range(0, len(ms), 512): out.append(net(deck.positions(ms[i:i + 512]))[0])
    return torch.cat(out).numpy()


def loss_of(z, ms, per=False):
    """Mean over games of the log loss; and the share of moments where the better side is named right."""
    y = deck.win[gameOf[ms]]; l = np.logaddexp(0, z) - y * z; g = gameOf[ms]; k = np.unique(g)
    m = np.array([l[g == i].mean() for i in k]); 
    if per: return k, m
    dec = y != 0.5
    return m.mean(), ((z > 0) == (y > 0.5))[dec].mean()


def simple(tr, ex):
    """What the points say: the chance to win from the lead, the round and whose turn it is, fitted on the same games."""
    mo = deck.momentOf
    def f(ms): r = mo[ms, 1]; l = (mo[ms, 4] - mo[ms, 5]) / 10; return np.stack([l * (r == i) for i in range(1, 6)] + [(r == i) * 1. for i in range(1, 6)] + [(mo[ms, 3] == 1) * 1.], 1).astype(np.float32)
    x, y = torch.tensor(f(tr)), torch.tensor(deck.win[gameOf[tr]]); lin = nn.Linear(x.shape[1], 1); opt = torch.optim.LBFGS(lin.parameters(), max_iter=100)
    def go(): opt.zero_grad(); l = F.binary_cross_entropy_with_logits(lin(x)[:, 0], y); l.backward(); return l
    opt.step(go); return lin(torch.tensor(f(ex)))[:, 0].detach().numpy()


def train(seed):
    torch.manual_seed(seed); r = np.random.default_rng(seed); net = General(); opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.decay)
    slow = Average(net, a.average)
    steps = max(1, len(tr) // a.batch) * a.epochs; t0 = time.time(); k = 0; print(f'net {seed}: {sum(p.numel() for p in net.parameters())} weights', flush=True)
    for e in range(a.epochs):
        net.train(); tot = 0; order = r.permutation(tr)
        for i in range(0, len(order) - a.batch + 1, a.batch):
            frac = max(k / steps, (time.time() - t0) / 60 / a.minutes); k += 1
            for g in opt.param_groups: g['lr'] = a.lr * min(1, k / 200) * max(0.02, 0.5 * (1 + np.cos(np.pi * min(1, frac))))
            ms = order[i:i + a.batch]; z, l = net(deck.positions(ms)); y = torch.from_numpy(deck.win[gameOf[ms]]) * (1 - a.smooth) + a.smooth / 2; m = torch.from_numpy(deck.lead[gameOf[ms]] / sd)
            loss = F.binary_cross_entropy_with_logits(z, y) + a.margin * F.smooth_l1_loss(l, m)
            opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); tot += loss.item()
            slow.step()
        slow.swap()
        z = ask(net, ex); print(f'  epoch {e + 1}: learning {tot / max(1, len(order) // a.batch):.4f}  exam {loss_of(z, ex)[0]:.4f}  names the winner {loss_of(z, ex)[1]:.3f}  {(time.time() - t0) / 60:.1f} min', flush=True)
        if (time.time() - t0) / 60 >= a.minutes or e == a.epochs - 1: break
        slow.swap()
    return net, z


nets = [train(a.seed + i) for i in range(a.members)]
z = np.mean([x[1] for x in nets], 0); s = simple(tr, ex)
k, l0 = loss_of(s, ex, True); k, l1 = loss_of(z, ex, True); d = l0 - l1; boot = np.array([d[rng.integers(0, len(d), len(d))].mean() for _ in range(2000)])
print(f'exam ({len(k)} games): from the points {l0.mean():.4f}, the net {l1.mean():.4f}; better by {d.mean():.4f} (95% {np.quantile(boot, .025):.4f} to {np.quantile(boot, .975):.4f})')
print(f'names the winner: points {loss_of(s, ex)[1]:.3f}, net {loss_of(z, ex)[1]:.3f}')
for r in range(1, 6): q = deck.momentOf[ex, 1] == r; print(f'  round {r}: points {loss_of(s[q], ex[q])[0]:.4f}  net {loss_of(z[q], ex[q])[0]:.4f}')

if a.beside:
    o = np.mean([ask(n, ex) for n in nets_of(a.beside)], 0); k, l2 = loss_of(o, ex, True); d = l2 - l1; boot = np.array([d[rng.integers(0, len(d), len(d))].mean() for _ in range(2000)])
    print(f'{a.beside} on the same exam: {l2.mean():.4f}, names the winner {loss_of(o, ex)[1]:.3f}; the new net is better by {d.mean():.4f} (95% {np.quantile(boot, .025):.4f} to {np.quantile(boot, .975):.4f})')

if a.out:
    json.dump(dict(kind='general judge', games=int(train_g.sum()), names=names, left={k: [n for n, q in zip(names[k], keep[k]) if q == 0] for k in KINDS}, scale=packed_scales(scale, keep),
        members=[{**n.packed(), 'head': layers(n.head), 'points': n.points.detach().tolist()} for n, _ in nets]), open(a.out, 'w'))
    print('written', a.out, os.path.getsize(a.out) // 1024, 'KB')
if a.answers: json.dump([round(float(x), 5) for x in np.mean([ask(n, np.arange(min(300, len(gameOf)))) for n, _ in nets], 0)], open(a.answers, 'w'))
