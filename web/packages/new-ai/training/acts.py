"""The shooting, fight and command models (.llm/new-ai-phase-models.md, src/models/general-action.ts): one shape, one weights file for each phase.
training/movement.py does the training and the examining; what is different for these lessons (scripts/acts.ts, scripts/deal-acts.ts) is here: a move has a
unit that acts, or none, and any number of targets, each with its own cards."""
import numpy as np
import torch
from torch import nn
from cards import Cards, Deck, add, layers, spread, starts, top

#: the net that reads a target
TARGET = (32, 16)


def load(files):
    """The lessons. Rows that are not there are -1."""
    small = {2: '#actFoe', 3: '#actFoe', 4: '#actFriend', 5: '#actFriend', 6: '#actGoal', 7: '#actClaim', 8: '#actArea'}
    deck = Deck(files, dict(actOf={0: 'decision', 1: 'unit', 2: 'loose'}, decisionOf={0: 'moment', 2: 'unit'}, targetOf={0: 'unit', 1: 'loose', **small}), ['decisions'])
    deck.target0 = starts(deck.actOf[:, 3])
    return deck


class Acts(Cards):
    """What the act is (MS: how the numbers of a move are brought to size, TS: those of a target)."""
    def __init__(self, scale, keep, wide, drop, MS, TS):
        super().__init__(scale, keep, wide); s = 32; w = lambda k: getattr(self, k)[-2].out_features; self.MS, self.TS = MS, TS
        self.position = nn.Sequential(nn.Dropout(drop), nn.Linear(4 * self.n + self.places + len(keep['battle']), 64), nn.ReLU(), nn.Linear(64, s), nn.ReLU())
        self.target = nn.Sequential(nn.Dropout(drop), nn.Linear(3 * self.n + 2 * w('foe') + 2 * w('friend') + w('goal') + w('claim') + w('area') + len(TS[2]), TARGET[0]), nn.ReLU(), nn.Linear(*TARGET), nn.ReLU())
        self.head = nn.Sequential(nn.Dropout(drop), nn.Linear(s + 3 * self.n + 2 * TARGET[1] + len(MS[2]), 64), nn.ReLU(), nn.Dropout(drop), nn.Linear(64, 2))

    def forward(self, deck, ds, start, n_dec):
        """All moves of some decisions: the two answers, which decision each belongs to, and which move it is."""
        T = torch.from_numpy; sized = lambda x, S: ((T(x.astype(np.float32)) - S[0]) / S[1]).clamp(-5, 5) * S[2]
        ms, at = np.unique(deck.decisionOf[ds, 0], return_inverse=True); b = deck.positions(ms); u = self.units(b); p = self.position(self.table(b, u))
        r = np.concatenate([np.arange(start[d], start[d + 1]) for d in ds]); g = np.repeat(np.arange(len(ds)), n_dec[ds]); A = deck.actOf[r]
        t, own = spread(deck.target0[r], A[:, 3]); X = deck.targetOf[t]
        # every unit as it is expected to be, read once
        rows = np.unique(np.r_[A[:, 2], X[:, 1]]); rows = rows[rows >= 0]; then = self.units(deck.thoughts(rows)) if len(rows) else torch.zeros(1, self.n)
        def among(table, known, want):
            """The rows wanted out of a table of the known ones; nothing (-1) is zeros."""
            ok = T((want >= 0).astype(np.float32))[:, None]; i = np.searchsorted(known, want).clip(0, len(table) - 1); return table[T(i)] * ok
        both = lambda a, z: (a, z, z - a)
        head = [p[T(at.reshape(-1) * 2 + deck.decisionOf[ds, 1] - 1)][T(g)], *both(among(u, b['row'], A[:, 1]), among(then, rows, A[:, 2]))]
        if len(t):
            def small(k, c):
                v = deck.__dict__['act' + k.capitalize()]; known = np.unique(X[:, c]); known = known[known >= 0]; z = getattr(self, k)[-2].out_features
                return among(getattr(self, k)(self.norm(k, deck.rows('act' + k.capitalize(), known))), known, X[:, c]) if len(known) and len(v) else torch.zeros(len(X), z)
            y = self.target(torch.cat([*both(among(u, b['row'], X[:, 0]), among(then, rows, X[:, 1])), small('foe', 2), small('foe', 3), small('friend', 4), small('friend', 5), small('goal', 6), small('claim', 7), small('area', 8), sized(deck.target[t], self.TS)], 1))
            head += [add(y, T(own), len(r)), top(y, T(own), len(r))]
        else: head += [torch.zeros(len(r), 2 * TARGET[1])]
        return self.head(torch.cat([*head, sized(deck.act[r], self.MS)], 1)), T(g), r

    def packed(self): return {**super().packed(), 'target': layers(self.target)}
