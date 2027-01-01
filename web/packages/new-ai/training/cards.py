"""What the trainers of the general models share (.llm/new-ai-general-inputs.md): the files of cards scripts/deck.ts writes, and
how any number of cards becomes numbers. A small net reads every weapon card, one every friend and enemy (pair) card, one every
unit-with-objective card; added up (and for enemies and objectives the strongest kept) they join the unit's own card, and a net reads that; the
units of a side are added up and the strongest kept, areas and objectives likewise."""
import base64, json
import numpy as np
import torch
from torch import nn

KINDS = ['weapon', 'unit', 'friend', 'foe', 'claim', 'goal', 'area', 'battle']
#: the two layers of every small net, and of the one that reads a unit
WIDTHS = dict(weapon=(24, 12), friend=(24, 12), foe=(40, 20), claim=(16, 8), goal=(16, 8), area=(16, 8), unit=(96, 32))


def spread(first, count):
    """The row numbers of many stretches, one after the other, and which stretch each belongs to."""
    count = count.astype(np.int64); own = np.repeat(np.arange(len(count)), count); begin = np.concatenate([[0], np.cumsum(count)[:-1]])
    return first[own] + np.arange(count.sum()) - begin[own], own


starts = lambda c: np.concatenate([[0], np.cumsum(c)[:-1]]).astype(np.int64)


class Deck:
    """All cards of all files. For each kind the rows, and for each unit / loadout / moment where its rows begin. `add`: which columns
    of which other arrays count rows of what, so that several files can be put one after the other ('#name': of the array of that name; -1: of nothing)."""
    def __init__(self, files, more={}, lists=()):
        parts = {}; self.games = []; self.names = None; self.lists = {k: [] for k in lists}
        base = dict(moment=0, loadout=0, game=0, unit=0, loose=0, decision=0)
        for f in files:
            raw = np.memmap(f, dtype=np.uint8, mode='r'); n = int(np.frombuffer(raw[:4].tobytes(), '<u4')[0]); head = json.loads(raw[4:4 + n].tobytes()); at = 4 + n
            if not head['games']: continue
            if self.names is None: self.names = head['names']; self.fine = head['fine']
            assert self.names == head['names'], f'{f}: other cards'
            counts = {}; shift = {'unitOf': {0: 'moment', 2: 'loadout'}, 'momentOf': {0: 'game'}, 'looseOf': {0: 'loadout'}, **more}
            for x in head['arrays']:
                dt = np.dtype(x['type']); size = int(np.prod(x['shape'])) * dt.itemsize
                v = np.frombuffer(raw[at:at + size].tobytes(), dt).reshape(x['shape']); at += size + (-size % 4)
                if x['name'] in shift:
                    v = v.copy()
                    for c, what in shift[x['name']].items(): v[v[:, c] >= 0, c] += base.setdefault(what, 0)
                counts[x['name']] = len(v); parts.setdefault(x['name'], []).append(v.astype(np.float16) if x['type'] == 'f4' and x['name'] != 'values' else v)
            for k, a in dict(moment='momentOf', loadout='loadouts', unit='unitOf', loose='looseOf', decision='decisionOf').items(): base[k] += counts.get(a, 0)
            for k in base: base[k] += counts.get(k[1:], 0) if k[0] == '#' else 0
            base['game'] += len(head['games']); self.games += head['games']
            for k in lists: self.lists[k] += head[k]
        for k in list(parts): setattr(self, k, np.concatenate(parts[k])); parts[k] = None
        u = self.unitOf; mo = self.momentOf
        self.first = dict(friend=starts(u[:, 3]), foe=starts(u[:, 4]), claim=starts(u[:, 5]), weapon=starts(self.loadouts[:, 0]), goal=starts(mo[:, 6] * 2), area=starts(mo[:, 7] * 2))
        self.units = np.bincount(u[:, 0], minlength=len(mo)); self.unit0 = starts(self.units)
        if hasattr(self, 'looseOf'): l = self.looseOf; self.first.update(friend2=starts(l[:, 1]), foe2=starts(l[:, 2]), claim2=starts(l[:, 3]))
        vp = np.array([g['vp'] for g in self.games], np.float32); self.lead = vp[:, 0] - vp[:, 1]; self.win = (np.sign(self.lead) + 1) / 2

    def rows(self, k, r):
        v = getattr(self, k)[r]; return torch.from_numpy(v.astype(np.float32) / (self.fine if v.dtype == np.int8 else 1))

    def scales(self, kinds, without=(), seed=1, names=None):
        """How each number is brought to the same size (mean, spread), and which are left out."""
        rng = np.random.default_rng(seed); scale, keep = {}, {}; names = names or self.names
        for k in kinds:
            v = getattr(self, k); v = v if len(v) else np.zeros((1, v.shape[1]), v.dtype); pick = rng.choice(len(v), min(len(v), 60000), replace=False); x = v[np.sort(pick)].astype(np.float32) / (self.fine if v.dtype == np.int8 else 1)
            sd = x.std(0); mean = x.mean(0)
            # rarely seen flags keep their own size, so that a unit nobody has met does not blow up
            scale[k] = (np.where(sd < 1e-4, 0, mean).astype(np.float32), np.where(sd < 1e-4, 1, np.maximum(sd, 0.1)).astype(np.float32))
            keep[k] = np.array([0. if any(n.startswith(w) or k == w for w in without) else 1. for n in names[k]], np.float32) * (np.abs(v[:: max(1, len(v) // 200000)]).max(0) > 0)
        return scale, keep

    def weapons(self, b, loadout):
        ls, li = np.unique(loadout, return_inverse=True); r, o = spread(self.first['weapon'][ls], self.loadouts[ls, 0])
        b['weapon'], b['weaponOwn'], b['loadouts'], b['loadout'] = self.rows('weapon', r), torch.from_numpy(o), len(ls), torch.from_numpy(li.reshape(-1))

    def positions(self, ms):
        """The cards of some moments."""
        t = torch.from_numpy; b = dict(moments=len(ms)); ur, uo = spread(self.unit0[ms], self.units[ms]); u = self.unitOf[ur]
        b['unit'] = self.rows('unit', ur); b['side'] = t(uo * 2 + u[:, 1]); b['row'] = ur; self.weapons(b, u[:, 2])
        for k, c in (('friend', 3), ('foe', 4), ('claim', 5)): r, o = spread(self.first[k][ur], u[:, c]); b[k], b[k + 'Own'] = self.rows(k, r), t(o)
        mo = self.momentOf[ms]
        for k, c in (('goal', 6), ('area', 7)):
            r, o = spread(self.first[k][ms], mo[:, c] * 2); at = r - self.first[k][ms][o]; b[k], b[k + 'Own'] = self.rows(k, r), t(o * 2 + (at >= mo[o, c]))
        b['battle'] = self.rows('battle', (ms[:, None] * 2 + np.array([0, 1])).ravel())
        return b

    def thoughts(self, ur):
        """The cards of some units that only stand there in a thought."""
        t = torch.from_numpy; u = self.looseOf[ur]; b = {}; b['unit'] = self.rows('unit2', ur); self.weapons(b, u[:, 0])
        for k, c in (('friend', 1), ('foe', 2), ('claim', 3)): r, o = spread(self.first[k + '2'][ur], u[:, c]); b[k], b[k + 'Own'] = self.rows(k + '2', r), t(o)
        return b


def small(n, *w):
    out = []
    for m in w: out += [nn.Linear(n, m), nn.ReLU()]; n = m
    return nn.Sequential(*out)


add = lambda x, own, m: torch.zeros(m, x.shape[1]).index_add_(0, own, x)
top = lambda x, own, m: torch.zeros(m, x.shape[1]).scatter_reduce_(0, own[:, None].expand_as(x), x, 'amax', include_self=True)


class Cards(nn.Module):
    """From cards to numbers."""
    def __init__(self, scale, keep, wide=1.0):
        super().__init__(); w = {k: tuple(max(4, int(n * wide)) for n in v) for k, v in WIDTHS.items()}; self.scale, self.keep = scale, keep
        for k in scale:
            for i, v in enumerate((*scale[k], keep[k])): self.register_buffer(f'{k}_{i}', torch.tensor(v, dtype=torch.float32))
        size = {k: len(keep[k]) for k in scale}; e = lambda k: w[k][-1]
        for k in ('weapon', 'friend', 'foe', 'claim', 'goal', 'area'): setattr(self, k, small(size[k], *w[k]))
        self.unit = small(size['unit'] + e('weapon') + e('friend') + 2 * e('foe') + 2 * e('claim'), *w['unit'])
        self.n = e('unit'); self.places = 2 * e('goal') + e('area')

    def norm(self, k, x): return ((x - getattr(self, k + '_0')) / getattr(self, k + '_1')).clamp(-5, 5) * getattr(self, k + '_2')
    def read(self, b, k): return getattr(self, k)(self.norm(k, b[k]))

    def units(self, b):
        U = len(b['unit']); w = add(self.read(b, 'weapon'), b['weaponOwn'], b['loadouts'])[b['loadout']]; fr, fo, cl = (self.read(b, k) for k in ('friend', 'foe', 'claim'))
        # sums are divided by a usual number of cards, so that they are about as large as one card
        return self.unit(torch.cat([self.norm('unit', b['unit']), w / 2, add(fr, b['friendOwn'], U) / 6, add(fo, b['foeOwn'], U) / 6, top(fo, b['foeOwn'], U), add(cl, b['claimOwn'], U) / 4, top(cl, b['claimOwn'], U)], 1))

    def table(self, b, u):
        """For both sides of every moment (moment * 2 + seat): its units, the other's, the objectives and areas, the battle."""
        n = b['moments']; s, t = add(u, b['side'], 2 * n) / 6, top(u, b['side'], 2 * n); go = self.read(b, 'goal'); o = torch.arange(2 * n) ^ 1
        return torch.cat([s, t, s[o], t[o], add(go, b['goalOwn'], 2 * n) / 4, top(go, b['goalOwn'], 2 * n), add(self.read(b, 'area'), b['areaOwn'], 2 * n) / 6, self.norm('battle', b['battle'])], 1)

    def packed(self): return {k: layers(getattr(self, k)) for k in ('weapon', 'friend', 'foe', 'claim', 'goal', 'area', 'unit')}


#: float32 in base64: a tenth of the size of numbers in JSON
pack = lambda x: base64.b64encode(np.asarray(x.detach().numpy() if torch.is_tensor(x) else x, '<f4').tobytes()).decode()
layers = lambda seq: [dict(n=m.out_features, w=pack(m.weight), b=pack(m.bias)) for m in seq if isinstance(m, nn.Linear)]
packed_scales = lambda scale, keep: {k: [pack(scale[k][0]), pack(scale[k][1]), pack(keep[k])] for k in scale}


class Average:
    """A running average of the weights: steadier than the last ones."""
    def __init__(self, net, share): self.net, self.share, self.n = net, share, 0; self.slow = {n: p.detach().clone() for n, p in net.named_parameters()}
    def step(self):
        self.n += 1; c = min(self.share, self.n / (self.n + 20))
        with torch.no_grad():
            for n, p in self.net.named_parameters(): self.slow[n].lerp_(p, 1 - c)
    def swap(self):
        """Puts the average into the net, and what was there into the average's place; called twice, everything is as before."""
        with torch.no_grad():
            for n, p in self.net.named_parameters(): x = p.detach().clone(); p.copy_(self.slow[n]); self.slow[n] = x
