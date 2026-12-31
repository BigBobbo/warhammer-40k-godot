"""The general judge: one network for any army and list (.llm/new-ai-general-inputs.md). Reads the cards scripts/deal.ts wrote.

  python training/general.py <deal files ...> [--out weights.json] [--epochs N] [--members M] [--without kind.group ...] [--minutes N]

How any number of cards becomes one number: a small net reads every weapon card, one every friend and enemy (pair) card, one
every unit-with-objective card; added up (and for enemies the strongest kept) they join the unit's own card, and a net reads
that; units are added up and the strongest kept, areas and objectives likewise, and with the battle card one last net gives a
number for that side. The answer is the difference of the two sides, so that both seats' chances always add up to one.

Exam: whole games never trained on (one in seven); every game counts once.
"""
import argparse, base64, glob, json, os, time
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

ap = argparse.ArgumentParser()
ap.add_argument('files', nargs='+'); ap.add_argument('--out'); ap.add_argument('--epochs', type=int, default=12); ap.add_argument('--members', type=int, default=1)
ap.add_argument('--without', nargs='*', default=[]); ap.add_argument('--minutes', type=float, default=1e9); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--limit', type=int, default=0)
ap.add_argument('--lr', type=float, default=2e-3); ap.add_argument('--decay', type=float, default=0.02); ap.add_argument('--drop', type=float, default=0.15); ap.add_argument('--batch', type=int, default=256); ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--average', type=float, default=0.995, help='what is handed in is a running average of the weights (0: the last ones)'); ap.add_argument('--smooth', type=float, default=0., help='how much of every answer is "could go either way"'); ap.add_argument('--margin', type=float, default=0.5, help='how much learning the final lead counts beside who won'); ap.add_argument('--wide', type=float, default=1.0); ap.add_argument('--answers', help='write what the nets say of the first 300 moments, to compare with src/cards/net.ts'); ap.add_argument('--all', action='store_true', help='also learn from the exam games (for the weights that are used)')
a = ap.parse_args()
torch.set_num_threads(a.threads)
KINDS = ['weapon', 'unit', 'friend', 'foe', 'claim', 'goal', 'area', 'battle']


class Deck:
    """All cards of all files. For each kind the rows, and for each unit / loadout / moment where its rows begin."""
    def __init__(self, files):
        parts = {k: [] for k in KINDS + ['unitOf', 'loadouts', 'momentOf']}; self.games = []; self.names = None
        base = dict(moment=0, loadout=0)
        for f in files:
            raw = np.memmap(f, dtype=np.uint8, mode='r'); n = int(np.frombuffer(raw[:4].tobytes(), '<u4')[0]); head = json.loads(raw[4:4 + n].tobytes()); at = 4 + n
            if not head['games']: continue
            if self.names is None: self.names = head['names']; self.fine = head['fine']
            assert self.names == head['names'], f'{f}: other cards'
            for x in head['arrays']:
                dt = np.dtype(x['type']); size = int(np.prod(x['shape'])) * dt.itemsize
                v = np.frombuffer(raw[at:at + size].tobytes(), dt).reshape(x['shape']); at += size + (-size % 4)
                if x['name'] == 'unitOf': v = v.copy(); v[:, 0] += base['moment']; v[:, 2] += base['loadout']
                if x['name'] == 'momentOf': v = v.copy(); v[:, 0] += len(self.games); m = len(v)
                if x['name'] == 'loadouts': l = len(v)
                parts[x['name']].append(v.astype(np.float16) if x['type'] == 'f4' else v)
            base['moment'] += m; base['loadout'] += l; self.games += head['games']
        for k, v in parts.items(): setattr(self, k, np.concatenate(v)); parts[k] = None
        first = lambda c: np.concatenate([[0], np.cumsum(c)[:-1]]).astype(np.int64)
        u = self.unitOf
        self.friend0, self.foe0, self.claim0 = first(u[:, 3]), first(u[:, 4]), first(u[:, 5]); self.weapon0 = first(self.loadouts[:, 0])
        self.units = np.bincount(u[:, 0], minlength=len(self.momentOf)); self.unit0 = first(self.units)
        mo = self.momentOf; self.goal0 = first(mo[:, 6] * 2); self.area0 = first(mo[:, 7] * 2)
        vp = np.array([g['vp'] for g in self.games], np.float32); self.lead = vp[:, 0] - vp[:, 1]; self.win = (np.sign(self.lead) + 1) / 2


def spread(first, count):
    """The row numbers of many stretches, one after the other, and which stretch each belongs to."""
    count = count.astype(np.int64); own = np.repeat(np.arange(len(count)), count); begin = np.concatenate([[0], np.cumsum(count)[:-1]])
    return first[own] + np.arange(count.sum()) - begin[own], own


deck = Deck(sorted(a.files)); names = deck.names
size = {k: len(names[k]) for k in KINDS}
print(f'{len(deck.games)} games, {len(deck.momentOf)} moments, {len(deck.unitOf)} unit cards; cards {size}', flush=True)
rng = np.random.default_rng(a.seed)

# ── how each number is brought to the same size, and which are left out ──
scale = {}
for k in KINDS:
    v = getattr(deck, k); pick = rng.choice(len(v), min(len(v), 60000), replace=False); x = v[np.sort(pick)].astype(np.float32) / (deck.fine if v.dtype == np.int8 else 1)
    sd = x.std(0); mean = x.mean(0)
    # rarely seen flags keep their own size, so that a unit nobody has met does not blow up
    scale[k] = (np.where(sd < 1e-4, 0, mean), np.where(sd < 1e-4, 1, np.maximum(sd, 0.1)))
keep = {k: np.array([0. if any(f'{k}.{n}'.startswith(w) or f'{k}' == w for w in a.without) else 1. for n in names[k]], np.float32) for k in KINDS}
for k in KINDS: keep[k] *= (np.abs(getattr(deck, k)[:: max(1, len(getattr(deck, k)) // 200000)]).max(0) > 0)
if a.without: print('left out:', a.without, {k: int((keep[k] == 0).sum()) for k in KINDS})


AT = {n: names['battle'].index('battle.' + n) for n in ('round', 'lead')}


def small(n, *w): 
    out = []
    for i, m in enumerate(w): out += [nn.Linear(n, m), nn.ReLU()]; n = m
    return nn.Sequential(*out)


class General(nn.Module):
    def __init__(self, w=1.0):
        super().__init__(); s = lambda n: max(4, int(n * w))
        self.w = dict(weapon=(s(24), s(12)), friend=(s(24), s(12)), foe=(s(40), s(20)), claim=(s(16), s(8)), goal=(s(16), s(8)), area=(s(16), s(8)))
        for k in KINDS:
            for i, v in enumerate(scale[k]): self.register_buffer(f'{k}{i}', torch.tensor(v, dtype=torch.float32))
            self.register_buffer(f'{k}K', torch.tensor(keep[k]))
        for k, v in self.w.items(): setattr(self, k, small(size[k], *v))
        e = lambda k: self.w[k][-1]
        self.unit = small(size['unit'] + e('weapon') + e('friend') + 2 * e('foe') + 2 * e('claim'), s(96), s(32))
        self.head = nn.Sequential(nn.Dropout(a.drop), nn.Linear(4 * s(32) + 2 * e('goal') + e('area') + size['battle'], s(64)), nn.ReLU(), nn.Dropout(a.drop), nn.Linear(s(64), 1))
        self.lead = nn.Linear(s(64), 1); self.n = s(32)
        # a short cut from the points to the answer, one number per round: a lead late in the game settles it whatever the table says
        self.points = nn.Parameter(torch.tensor([.2, .3, .5, .9, 1.8]))

    def norm(self, k, x): return ((x - getattr(self, k + '0')) / getattr(self, k + '1')).clamp(-5, 5) * getattr(self, k + 'K')

    def forward(self, b):
        n, U = b['moments'], len(b['unit'])
        add = lambda x, own, m: torch.zeros(m, x.shape[1]).index_add_(0, own, x)
        top = lambda x, own, m: torch.zeros(m, x.shape[1]).scatter_reduce_(0, own[:, None].expand_as(x), x, 'amax', include_self=True)
        read = lambda k: getattr(self, k)(self.norm(k, b[k]))
        w = add(read('weapon'), b['weaponOwn'], b['loadouts'])[b['loadout']]
        fr, fo, cl = read('friend'), read('foe'), read('claim')
        # sums are divided by a usual number of cards, so that they are about as large as one card
        u = self.unit(torch.cat([self.norm('unit', b['unit']), w / 2, add(fr, b['friendOwn'], U) / 6, add(fo, b['foeOwn'], U) / 6, top(fo, b['foeOwn'], U), add(cl, b['claimOwn'], U) / 4, top(cl, b['claimOwn'], U)], 1))
        side = b['side']  # moment * 2 + seat
        s, t = add(u, side, 2 * n) / 6, top(u, side, 2 * n)
        go = read('goal'); own = torch.cat([add(go, b['goalOwn'], 2 * n) / 4, top(go, b['goalOwn'], 2 * n), add(read('area'), b['areaOwn'], 2 * n) / 6, self.norm('battle', b['battle'])], 1)
        o = torch.arange(2 * n) ^ 1
        x = self.head[:-1](torch.cat([s, t, s[o], t[o], own], 1))
        raw = b['battle']; v, l = self.head[-1](x)[:, 0] + self.points[(raw[:, AT['round']] * 5).round().long().clamp(1, 5) - 1] * raw[:, AT['lead']], self.lead(x)[:, 0]
        return v[0::2] - v[1::2], l[0::2] - l[1::2]


def batch(ms):
    """The cards of some moments."""
    d = deck; t = torch.from_numpy; b = dict(moments=len(ms))
    f = lambda k, r: t(getattr(d, k)[r].astype(np.float32) / (d.fine if getattr(d, k).dtype == np.int8 else 1))
    ur, uo = spread(d.unit0[ms], d.units[ms]); u = d.unitOf[ur]
    b['unit'] = f('unit', ur); b['side'] = t(uo * 2 + u[:, 1])
    ls, li = np.unique(u[:, 2], return_inverse=True); r, o = spread(d.weapon0[ls], d.loadouts[ls, 0]); b['weapon'], b['weaponOwn'], b['loadouts'], b['loadout'] = f('weapon', r), t(o), len(ls), t(li)
    for k, c in (('friend', 3), ('foe', 4), ('claim', 5)): r, o = spread(getattr(d, k + '0')[ur], u[:, c]); b[k], b[k + 'Own'] = f(k, r), t(o)
    mo = d.momentOf[ms]
    for k, c in (('goal', 6), ('area', 7)):
        r, o = spread(getattr(d, k + '0')[ms], mo[:, c] * 2); at = r - getattr(d, k + '0')[ms][o]; b[k], b[k + 'Own'] = f(k, r), t(o * 2 + (at >= mo[o, c]))
    b['battle'] = f('battle', (ms[:, None] * 2 + np.array([0, 1])).ravel())
    return b


gameOf = deck.momentOf[:, 0]; seeds = np.array([g['seed'] for g in deck.games])
exam = (seeds * 2654435761 % 2 ** 32) % 7 == 0
if a.limit: exam_ok = exam; use = np.flatnonzero(~exam)[:a.limit]; train_g = np.zeros(len(seeds), bool); train_g[use] = True
else: train_g = ~exam
if a.all: train_g = np.ones(len(seeds), bool)
if not exam.any(): exam[-1] = True; train_g &= ~exam
tr, ex = np.flatnonzero(train_g[gameOf]), np.flatnonzero(exam[gameOf])
sd = max(1., deck.lead.std()); print(f'{train_g.sum()} games to learn from, {exam.sum()} for the exam; seat 1 wins {deck.win.mean():.3f}, spread of the lead {sd:.1f}', flush=True)


def ask(net, ms):
    net.eval(); out = []
    with torch.no_grad():
        for i in range(0, len(ms), 512): out.append(net(batch(ms[i:i + 512]))[0])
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
    torch.manual_seed(seed); r = np.random.default_rng(seed); net = General(a.wide); opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=a.decay)
    slow = {n: p.detach().clone() for n, p in net.named_parameters()}
    steps = max(1, len(tr) // a.batch) * a.epochs; t0 = time.time(); k = 0; print(f'net {seed}: {sum(p.numel() for p in net.parameters())} weights', flush=True)
    for e in range(a.epochs):
        net.train(); tot = 0; order = r.permutation(tr)
        for i in range(0, len(order) - a.batch + 1, a.batch):
            frac = max(k / steps, (time.time() - t0) / 60 / a.minutes); k += 1
            for g in opt.param_groups: g['lr'] = a.lr * min(1, k / 200) * max(0.02, 0.5 * (1 + np.cos(np.pi * min(1, frac))))
            ms = order[i:i + a.batch]; z, l = net(batch(ms)); y = torch.from_numpy(deck.win[gameOf[ms]]) * (1 - a.smooth) + a.smooth / 2; m = torch.from_numpy(deck.lead[gameOf[ms]] / sd)
            loss = F.binary_cross_entropy_with_logits(z, y) + a.margin * F.smooth_l1_loss(l, m)
            opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); tot += loss.item()
            c = min(a.average, k / (k + 20))
            with torch.no_grad():
                for n, p in net.named_parameters(): slow[n].lerp_(p, 1 - c)
        fast = {n: p.detach().clone() for n, p in net.named_parameters()}
        with torch.no_grad():
            for n, p in net.named_parameters(): p.copy_(slow[n])
        z = ask(net, ex); print(f'  epoch {e + 1}: learning {tot / max(1, len(order) // a.batch):.4f}  exam {loss_of(z, ex)[0]:.4f}  names the winner {loss_of(z, ex)[1]:.3f}  {(time.time() - t0) / 60:.1f} min', flush=True)
        if (time.time() - t0) / 60 >= a.minutes or e == a.epochs - 1: break
        with torch.no_grad():
            for n, p in net.named_parameters(): p.copy_(fast[n])
    return net, z


nets = [train(a.seed + i) for i in range(a.members)]
z = np.mean([x[1] for x in nets], 0); s = simple(tr, ex)
k, l0 = loss_of(s, ex, True); k, l1 = loss_of(z, ex, True); d = l0 - l1; boot = np.array([d[rng.integers(0, len(d), len(d))].mean() for _ in range(2000)])
print(f'exam ({len(k)} games): from the points {l0.mean():.4f}, the net {l1.mean():.4f}; better by {d.mean():.4f} (95% {np.quantile(boot, .025):.4f} to {np.quantile(boot, .975):.4f})')
print(f'names the winner: points {loss_of(s, ex)[1]:.3f}, net {loss_of(z, ex)[1]:.3f}')
for r in range(1, 6): q = deck.momentOf[ex, 1] == r; print(f'  round {r}: points {loss_of(s[q], ex[q])[0]:.4f}  net {loss_of(z[q], ex[q])[0]:.4f}')

if a.out:
    # float32 in base64: a tenth of the size of numbers in JSON
    pack = lambda x: base64.b64encode(np.asarray(x.detach().numpy() if torch.is_tensor(x) else x, '<f4').tobytes()).decode()
    lay = lambda seq: [dict(n=m.out_features, w=pack(m.weight), b=pack(m.bias)) for m in seq if isinstance(m, nn.Linear)]
    json.dump(dict(kind='general judge', games=int(train_g.sum()), names=names, left={k: [n for n, q in zip(names[k], keep[k]) if q == 0] for k in KINDS},
        scale={k: [pack(scale[k][0]), pack(scale[k][1]), pack(keep[k])] for k in KINDS},
        members=[{**{k: lay(getattr(n, k)) for k in ['weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit', 'head']}, 'points': n.points.detach().tolist()} for n, _ in nets]), open(a.out, 'w'))
    print('written', a.out, os.path.getsize(a.out) // 1024, 'KB')
if a.answers: json.dump([round(float(x), 5) for x in np.mean([ask(n, np.arange(min(300, len(gameOf)))) for n, _ in nets], 0)], open(a.answers, 'w'))
