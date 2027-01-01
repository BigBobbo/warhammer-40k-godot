"""The general movement model, and the setup model (deployments: `scripts/moves.ts --setup`), each trained on its own lessons: one network for any army and list (.llm/new-ai-phase-models.md, .llm/new-ai-general-inputs.md).

  python training/movement.py <files of scripts/deal-moves.ts ...> --exam <files ...> [--start judge.json] [--out weights.json] [--answers file]

It is shown a position (every card of it) and one move (all the cards of the unit as it stands and as it would stand, and the card
of the move) and answers with one number. It learns the differences between the moves of one decision: which of them did better
when they were played out. `--start`: the nets that read cards begin as the general judge's, which has seen many more positions.
`--exam`: games of their own, only for the final measurement, each move played out more often. One in ten of the other games
is only used to know when to stop. `--judge`: it is also shown the trained general judge's win estimate for the move (approved by the user
on 2026-12-31). `--check`: only the "what's missing" check, how often a random legal move beats the best listed one.
Given files of scripts/deal-acts.ts it trains the shooting, fight or command model instead (acts.py), with the same options.
"""
import argparse, base64, json, os, time
import numpy as np
import torch
from torch import nn
import acts
from cards import Cards, Deck, KINDS, Average, layers, pack, packed_scales

ap = argparse.ArgumentParser()
ap.add_argument('files', nargs='+'); ap.add_argument('--exam', nargs='*', default=[]); ap.add_argument('--start'); ap.add_argument('--out'); ap.add_argument('--answers'); ap.add_argument('--check', action='store_true')
ap.add_argument('--fold', type=int, default=2, help='which tenth of the games says when to stop'); ap.add_argument('--hold', type=int, default=-1, help='also keep this tenth of the games apart for the exam: ten runs together examine every game, each by nets that never saw it'); ap.add_argument('--judge', nargs='?', const='general-judge-2.json', help='show it the estimate of this judge, which the files were dealt with'); ap.add_argument('--trust', type=float, default=0.5, help='what the estimate is worth to the answer before any lesson'); ap.add_argument('--use', help='no training: examine these weights'); ap.add_argument('--pool', help='add what every exam decision came to to this file, to put such runs together'); ap.add_argument('--wide', type=float, default=1.0, help='the size of the nets that read the cards (with --start: as the judge)'); ap.add_argument('--members', type=int, default=1); ap.add_argument('--seed', type=int, default=0, help='the number of the first net: it sets the dice and which of the judge\'s nets it starts from'); ap.add_argument('--epochs', type=int, default=30); ap.add_argument('--lr', type=float, default=1e-3); ap.add_argument('--slower', type=float, default=0.2, help='how fast the nets of --start go on learning')
ap.add_argument('--decay', type=float, default=0.05); ap.add_argument('--drop', type=float, default=0.2); ap.add_argument('--own', type=float, default=0.3, help='how much the value at the end of the own turn counts beside the value after the enemy\'s')
ap.add_argument('--even', type=float, default=0, help='0: a decision weighs as much as its moves differ; 1: every decision weighs the same'); ap.add_argument('--pick', type=float, default=0, help='how much the pick of the harder thinking counts beside how much better each move was'); ap.add_argument('--exact', action='store_true', help='examine it on the places where the models really end, which is what today\'s expert sees'); ap.add_argument('--batch', type=int, default=64); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--without', nargs='*', default=[]); ap.add_argument('--limit', type=int, default=0); ap.add_argument('--patience', type=int, default=5)
a = ap.parse_args()
torch.set_num_threads(a.threads)
if a.use: a.start = a.use; a.members = len(json.load(open(a.use))['members'])
def arrays(files): raw = np.memmap(files[0], dtype=np.uint8, mode='r'); return [x['name'] for x in json.loads(raw[4:4 + int(np.frombuffer(raw[:4].tobytes(), '<u4')[0])].tobytes())['arrays']]
def wide_rows(files):
    """Do the files say of every move which unit it is about? Older ones only of every decision."""
    raw = np.memmap(files[0], dtype=np.uint8, mode='r'); n = int(np.frombuffer(raw[:4].tobytes(), '<u4')[0]); return next(x['shape'][1] for x in json.loads(raw[4:4 + n].tobytes())['arrays'] if x['name'] == 'moveOf') > 3


#: lessons of the shooting, fight or command model (scripts/deal-acts.ts): the same training, other cards of a move (acts.py)
ACTS = 'actOf' in arrays(a.files + a.exam); move_kind = 'act' if ACTS else 'move'
if ACTS: assert not a.judge and not a.exact, 'these models are shown no estimate of a judge'
deck = acts.load(sorted(a.files) + sorted(a.exam)) if ACTS else Deck(sorted(a.files) + sorted(a.exam), dict(moveOf={0: 'decision', 1: 'loose', 2: 'loose', **({3: 'unit'} if wide_rows(a.files + a.exam) else {})}, decisionOf={0: 'moment', 2: 'unit'}), ['decisions']); D = deck.lists['decisions']
if ACTS: deck.moveOf = deck.actOf[:, [0, 1]]; deck.values = deck.values[:, [1, 0, 2, 3]]  # first impression: the judge's alone, which is what picks from the model's best
else: deck.move = deck.move.reshape(len(deck.moveOf) * 2, -1)
n_dec = deck.decisionOf[:, 3]; start = np.r_[np.cumsum(np.r_[0, n_dec[:-1]]), len(deck.moveOf)].astype(np.int64); of = deck.moveOf[:, 0]
now, first = deck.values[:, 1], deck.values[:, 0]; Y = deck.values[:, 3].astype(np.float32); Y2 = np.stack([Y, deck.values[:, 2]], 1).astype(np.float32) * 10
rowOf = deck.moveOf[:, 3] if deck.moveOf.shape[1] > 3 else np.repeat(deck.decisionOf[:, 2], n_dec)
#: what today's expert picks: the move it likes best, nudges and all; of a deployment the one it really made (the first)
today = now.copy(); today[start[:-1][np.array([d['type'] == 'DEPLOY_UNIT' for d in D])]] = 1e6
gameOf = deck.momentOf[deck.decisionOf[:, 0], 0]; seeds = np.array([g['seed'] for g in deck.games])[gameOf]
exam_seeds = set()
for f in a.exam:
    raw = np.memmap(f, dtype=np.uint8, mode='r'); n = int(np.frombuffer(raw[:4].tobytes(), '<u4')[0]); exam_seeds |= {g['seed'] for g in json.loads(raw[4:4 + n].tobytes())['games']}
if ACTS: assert all(g['seed'] in exam_seeds for g in deck.games if g['exam']), 'exam games are never learned from: give their files after --exam'
te = np.isin(seeds, list(exam_seeds)) | ((seeds * 7919 // 7) % 10 == a.hold); va = ((seeds * 7919 // 7) % 10 == a.fold) & ~te
if not va.any(): va = ~te  # a trial run on a handful of games
tr = ~te & (~va | (va.sum() == (~te).sum()))
#: a question whose answers all came to the same teaches and examines nothing (a charge that is declared and then fails)
tied = np.array([np.ptp(Y2[s:e], axis=0).max() < 1e-5 for s, e in zip(start[:-1], start[1:])]); tr, va, te = tr & ~tied, va & ~tied, te & ~tied
print(f'{len(D)} decisions from {len(deck.games)} games, {len(of)} moves; to learn from {tr.sum()}, to know when to stop {va.sum()}, exam {te.sum()}; left out, all answers the same: {tied.sum()}', flush=True)


def clustered(x, which):
    """mean and 95% range with the games, not the decisions, as the unit"""
    x = np.asarray(x, dtype=float); g = {}
    for v, s in zip(x, seeds[which]): g.setdefault(s, []).append(v)
    m = x.mean(); r = np.array([sum(v) - m * len(v) for v in g.values()]); s = (r ** 2).sum() ** .5 / len(x)
    return f'{m:+.4f} ({m - 1.96 * s:+.4f} to {m + 1.96 * s:+.4f})'


if a.check:
    # chosen on half of the throws, compared on the other half: no lucky winners
    out, ty, by = [], [], {}
    for d, x in enumerate(D):
        V = np.array(x['v'])[:, :, -1]; src = np.array(x['from']); rnd, lst = np.flatnonzero(src == 'random'), np.flatnonzero(src != 'random')
        for n in ('stay', 'first', 'guide', 'grid', 'random'):
            q = np.array([s.startswith(n) for s in src])
            if q.any(): by.setdefault(n, []).append((d, V[q].mean() - V.mean()))
        if len(rnd) < 2 or len(lst) < 2 or V.shape[1] < 2: continue
        k = V.shape[1] // 2; m = min(len(rnd), len(lst)); diffs = []
        for s, t in ((slice(0, k), slice(k, None)), (slice(k, None), slice(0, k))): br, bl = max(rnd[:m], key=lambda j: V[j, s].mean()), max(lst, key=lambda j: V[j, s].mean()); diffs.append(V[br, t].mean() - V[bl, t].mean())
        out.append((d, np.mean(diffs)))
    w, x = np.array([o[0] for o in out], dtype=int), np.array([o[1] for o in out])
    print(f'what is missing: {len(x)} decisions; best random minus best listed: {clustered(x, w)}; random clearly better (>0.02) in {(x > 0.02).mean():.1%}, clearly worse in {(x < -0.02).mean():.1%}')
    for t in sorted({D[i]['type'] for i in w}): q = np.array([D[i]['type'] == t for i in w]); print(f'   {t:22s} {q.sum():5d} {clustered(x[q], w[q])}')
    for n, v in by.items(): print(f'   average of the {n:7s} moves against the average of all: {clustered([y for _, y in v], np.array([d for d, _ in v]))}')
    raise SystemExit

if a.start:
    begin = json.load(open(a.start)); a.wide = begin['members'][0]['unit'][-1]['n'] / 32; un = lambda s: np.frombuffer(base64.b64decode(s), '<f4').copy(); assert begin['names'] == {k: deck.names[k] for k in KINDS}, 'the judge was trained on other cards'
    scale = {k: tuple(un(x) for x in begin['scale'][k][:2]) for k in KINDS}; keep = {k: un(begin['scale'][k][2]) for k in KINDS}
else: scale, keep = deck.scales(KINDS, a.without)
move_scale, move_keep = deck.scales([move_kind, 'target'] if ACTS else ['move'], a.without)
if a.use:
    for k in move_scale: move_scale[k], move_keep[k] = tuple(un(x) for x in begin[k + 'Scale'][:2]), un(begin[k + 'Scale'][2])
    if ACTS: assert [begin['phase']] == deck.names['phase'] and begin['actNames'] == deck.names['act'] and begin['targetNames'] == deck.names['target'], 'these weights were trained on other cards of moves'
if a.use and 'judge' in begin: a.judge = begin['judge']['file']
if a.judge:
    # the estimate of the move as listed and as it really ends, less that of the position as it stands: one more number after those of the move
    said = deck.values[:, 4:6].astype(np.float32); sd = max(float(said[~np.repeat(te, n_dec)].std()), 1e-4)
    m, s, k = move_scale['move'][0], move_scale['move'][1], move_keep['move']
    if not a.use: move_scale = {'move': (np.r_[m, np.float32(0)], np.r_[s, np.float32(sd)])}; move_keep = {'move': np.r_[k, np.float32(1)]}
    deck.move = np.c_[deck.move.astype(np.float32), said.reshape(-1)[:len(deck.move)]]
MS = [torch.tensor(x) for x in (*move_scale[move_kind], move_keep[move_kind])]


class Movement(Cards):
    def __init__(self, member):
        super().__init__(scale, keep, a.wide); s = 32
        if a.start:
            b = begin['members'][member % len(begin['members'])]
            with torch.no_grad():
                for k in ('weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit'):
                    for l, x in zip([l for l in getattr(self, k) if isinstance(l, nn.Linear)], b[k]): l.weight.copy_(torch.tensor(un(x['w'])).reshape(x['n'], -1)); l.bias.copy_(torch.tensor(un(x['b'])))
        self.position = nn.Sequential(nn.Dropout(a.drop), nn.Linear(4 * self.n + self.places + len(keep['battle']), 64), nn.ReLU(), nn.Linear(64, s), nn.ReLU())
        self.head = nn.Sequential(nn.Dropout(a.drop), nn.Linear(s + 3 * self.n + len(move_keep['move']), 64), nn.ReLU(), nn.Dropout(a.drop), nn.Linear(64, 2))
        self.trust = nn.Parameter(torch.tensor(b['trust'] / 10 if a.use and a.judge else a.trust if a.judge else 0.), requires_grad=bool(a.judge))

        if a.use:
            with torch.no_grad():
                for k in ('position', 'head'):
                    for l, x in zip([l for l in getattr(self, k) if isinstance(l, nn.Linear)], b[k]): l.weight.copy_(torch.tensor(un(x['w'])).reshape(x['n'], -1)); l.bias.copy_(torch.tensor(un(x['b'])))

    def forward(self, ds, which):
        """All moves of some decisions; `which`: 0 as listed, 1 as they really end."""
        ms, at = np.unique(deck.decisionOf[ds, 0], return_inverse=True); at = at.reshape(-1); b = deck.positions(ms); u = self.units(b); p = self.position(self.table(b, u))
        r = np.concatenate([np.arange(start[d], start[d + 1]) for d in ds]); g = np.repeat(np.arange(len(ds)), n_dec[ds]); T = torch.from_numpy
        row = np.searchsorted(b['row'], rowOf[r]); before = u[T(row)]; after = self.units(deck.thoughts(deck.moveOf[r, 1 + which]))
        move = ((torch.from_numpy(deck.move[r * 2 + which].astype(np.float32)) - MS[0]) / MS[1]).clamp(-5, 5) * MS[2]
        out = self.head(torch.cat([p[T(at * 2 + deck.decisionOf[ds, 1] - 1)][T(g)], before, after, after - before, move], 1))
        # ten times: the answers are tenths of a win. The network only has to learn where the judge is wrong
        return (out + 10 * self.trust * torch.from_numpy(said[r, which])[:, None] if a.judge else out), T(g), r


class Acts(acts.Acts):
    """The same for a shooting, fight or command move: another net (acts.py) that begins, learns and is examined like the one above."""
    def __init__(self, member):
        super().__init__(scale, keep, a.wide, a.drop, MS, [torch.tensor(x) for x in (*move_scale['target'], move_keep['target'])])
        if not a.start: return
        b = begin['members'][member % len(begin['members'])]
        with torch.no_grad():
            for k in ('weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit', *(('position', 'target', 'head') if a.use else ())):
                for l, x in zip([l for l in getattr(self, k) if isinstance(l, nn.Linear)], b[k]): l.weight.copy_(torch.tensor(un(x['w'])).reshape(x['n'], -1)); l.bias.copy_(torch.tensor(un(x['b'])))

    def forward(self, ds, which): return super().forward(deck, ds, start, n_dec)


Net = Acts if ACTS else Movement
def centred(v, g, n): s = torch.zeros(n, v.shape[1]).index_add_(0, g, v); c = torch.zeros(n).index_add_(0, g, torch.ones(len(v))); return v - (s / c.clamp(min=1)[:, None])[g]
YT = torch.tensor(Y2)


#: the usual spread of the moves of each decision, both values
SP = np.sqrt(np.stack([np.bincount(np.repeat(np.arange(len(D)), n_dec), (Y2[:, k] - (np.bincount(np.repeat(np.arange(len(D)), n_dec), Y2[:, k]) / n_dec)[np.repeat(np.arange(len(D)), n_dec)]) ** 2) / n_dec for k in (0, 1)], 1)); USUAL = np.sqrt((SP[tr] ** 2).mean(0))
WEIGHT = torch.tensor((USUAL ** 2 / (SP ** 2 + (0.3 * USUAL) ** 2)).astype(np.float32)) ** a.even


def loss_on(net, ds, which, learning=False):
    p, g, r = net(ds, which); q, y = centred(p, g, len(ds)), YT[torch.from_numpy(r)]; e = (q - centred(y, g, len(ds))) ** 2
    if not learning: return e.mean(0)
    l = (e * WEIGHT[torch.from_numpy(ds)][g]).mean(0)
    if a.pick:
        # the chance the model gives each move against the move that came out best (shared out when several did)
        c = 4 * q; top = torch.full((len(ds), 2), -1e9).scatter_reduce_(0, g[:, None].expand_as(c), c, 'amax'); z = top + torch.log(torch.zeros(len(ds), 2).index_add_(0, g, torch.exp(c - top[g]))); most = torch.full((len(ds), 2), -1e9).scatter_reduce_(0, g[:, None].expand_as(y), y, 'amax')
        b = (y >= most[g] - 1e-5).float(); b = b / torch.zeros(len(ds), 2).index_add_(0, g, b)[g]; l = l + a.pick * (b * (z[g] - c)).sum(0) / len(ds)
    return l


def scores(net, ds, which=0):
    net.eval(); s = np.full(len(of), np.nan)
    with torch.no_grad():
        for i in range(0, len(ds), 256): p, _, r = net(ds[i:i + 256], which); s[r] = p[:, 0].numpy()
    return s


def train(seed):
    torch.manual_seed(seed); rng = np.random.default_rng(seed); net = Net(seed - 1); names = ('weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit'); old = [p for n, p in net.named_parameters() if n.split('.')[0] in names]; new = [p for n, p in net.named_parameters() if n.split('.')[0] not in names]
    opt = torch.optim.AdamW([dict(params=old, lr=a.lr * (a.slower if a.start else 1)), dict(params=new, lr=a.lr)], weight_decay=a.decay); full = [g['lr'] for g in opt.param_groups]; slow = Average(net, 0.99)
    tds, vds = np.flatnonzero(tr), np.flatnonzero(va); best, kept, bad = 1e9, None, 0; t0 = time.time(); k = 0
    if a.limit: tds = tds[:a.limit]
    for e in range(a.epochs):
        net.train(); rng.shuffle(tds); tot = []
        for i in range(0, len(tds) - 1, a.batch):
            k += 1
            for g, l in zip(opt.param_groups, full): g['lr'] = l * min(1, k / 100)
            opt.zero_grad(); l = loss_on(net, tds[i:i + a.batch], int(rng.random() < 0.5), True); l = l[0] + a.own * 3 * l[1]; l.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1); opt.step(); slow.step(); tot.append(l.item())
        slow.swap(); net.eval()
        with torch.no_grad(): v = float(np.average([loss_on(net, vds[i:i + 256], 0, bool(a.pick or a.even))[0] for i in range(0, len(vds), 256)], weights=[len(rows_of(vds[i:i + 256])) for i in range(0, len(vds), 256)]))
        if v < best - 1e-5: best, kept, bad = v, {k: x.clone() for k, x in net.state_dict().items()}, 0
        else: bad += 1
        slow.swap(); print(f'  net {seed} round {e + 1}: learning {np.mean(tot):.4f}  error {v:.4f}  {(time.time() - t0) / 60:.1f} min', flush=True)
        if bad >= a.patience: break
    net.load_state_dict(kept); net.eval(); print(f'net {seed}: error {best:.4f} against {nothing(vds):.4f} for knowing nothing', flush=True); return net


def rows_of(ds): return np.concatenate([np.arange(start[d], start[d + 1]) for d in ds])
def nothing(ds): r = rows_of(ds); g = torch.from_numpy(np.repeat(np.arange(len(ds)), n_dec[ds])); return float((centred(YT[torch.from_numpy(r)], g, len(ds)) ** 2)[:, 0].mean())


def measure(score, ds, name):
    """on games it never saw: does it pick what the harder thinking picked, and how good is what it picks?"""
    if len(ds) == 0: return
    res = {k: ([], []) for k in ('model', 'both: best three of the model, then the judge', 'today', 'first impression', 'the trained judge alone', 'any move')}
    for d in ds:
        i = np.arange(start[d], start[d + 1]); y = Y[i]; best = y.max()
        three = np.where(np.isin(i, i[np.argsort(-score[i])[:3]]), first[i] + 1e-6 * np.argsort(np.argsort(score[i])) if ACTS else now[i], -1e9); j = i[np.argmax(three)]; res['both: best three of the model, then the judge'][0].append(float(Y[j] >= best - 1e-6)); res['both: best three of the model, then the judge'][1].append(Y[j] - y.mean())
        for k, s in (('model', score), ('today', today), ('first impression', first), *([('the trained judge alone', said[:, 0])] if a.judge else [])): j = i[np.argmax(s[i])]; res[k][0].append(float(Y[j] >= best - 1e-6)); res[k][1].append(Y[j] - y.mean())
        res['any move'][0].append((y >= best - 1e-6).mean()); res['any move'][1].append(0)
    if a.pool and name.startswith('exam'):
        with open(a.pool, 'a') as f: f.writelines(json.dumps(dict(group=name[6:], seed=int(seeds[d]), type=D[d]['type'], round=D[d]['round'], **{k.split()[0].strip(':'): [float(res[k][0][n]), float(res[k][1][n])] for k in res if res[k][0]})) + '\n' for n, d in enumerate(ds))
    print(f'{name}: {len(ds)} decisions from {len(set(seeds[ds]))} games')
    for k, (g, v) in res.items():
        if g: print(f'   {k:45s} same choice as the harder thinking {np.mean(g):.1%}; win chance above the average move {clustered(v, ds)}')
    for q, n in ((0, 'same choice'), (1, 'win chance')): print(f'   model against today, {n}: {clustered(np.array(res["model"][q]) - np.array(res["today"][q]), ds)}')


nets = [Net(s) if a.use else train(a.seed + s + 1) for s in range(a.members)]
if not a.use: measure(np.mean([scores(n, np.flatnonzero(va)) for n in nets], 0), np.flatnonzero(va), 'to know when to stop')
if te.any():
    s = np.mean([scores(n, np.flatnonzero(te), int(a.exact)) for n in nets], 0); group = np.array(['default lists' if g['standard'] else 'units and armies never seen' if g['exam'] else 'mixed lists' for g in deck.games])[gameOf]
    for g in sorted(set(group[te])): measure(s, np.flatnonzero(te & (group == g)), f'exam, {g}')
if a.out:
    # the second output (the value at the end of the own turn) only helped it to learn: the game reads the first
    about = {} if not a.judge else dict(judge=dict(file=a.judge, name=f"general, learned from {json.load(open(os.path.join(os.path.dirname(a.out) or '.', a.judge)))['games']} games"))
    if ACTS: about = dict(phase=deck.names['phase'][0], targetNames=deck.names['target'], targetScale=[pack(move_scale['target'][0]), pack(move_scale['target'][1]), pack(move_keep['target'])])
    json.dump(dict(kind='general action' if ACTS else 'general movement', decisions=int(tr.sum()), **about, names={k: deck.names[k] for k in KINDS}, scale=packed_scales(scale, keep), **{move_kind + 'Names': deck.names[move_kind], move_kind + 'Scale': [pack(move_scale[move_kind][0]), pack(move_scale[move_kind][1]), pack(move_keep[move_kind])]},
        members=[{**n.packed(), 'position': layers(n.position), 'head': layers(n.head), **(dict(trust=10 * float(n.trust.detach())) if a.judge else {})} for n in nets]), open(a.out, 'w'))
    print('written', a.out, os.path.getsize(a.out) // 1024, 'KB')
if a.answers: json.dump([round(float(x), 5) for x in np.mean([scores(n, np.arange(len(D))) for n in nets], 0)], open(a.answers, 'w'))
