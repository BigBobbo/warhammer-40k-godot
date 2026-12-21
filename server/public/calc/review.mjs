// Review a game (1.226.0): "would it have mattered if I had decided differently?" A game you played on the live
// table becomes a board plan, "As played", that you can branch from at any turn; each branch (an alternative move,
// or a dice outcome that went the other way) is forecast from the real game at that moment and compared with what
// you actually did, forecast from the same moment.
//
// WHERE THE GAME COMES FROM. A saved game (games.mjs), not the prediction record alone (gamelog.mjs): only the saved
// game has the two army lists (the forecast needs them), the Board's live table (the positions: one step per battle
// round, `snaps` at every Turn done), and the tracker (the score of every player turn in `log`, the models lost by
// battle round in `lossLog`, the units ticked as destroyed, the secondary cards scored in `cardLog`). A game is saved
// when the battle ends, so a finished game always has one. The prediction record of the same game (matched by
// factions, layout, side and final score, the nearest in time: matchLog) adds what the forecast said at each turn.
//
// ONE STEP PER BATTLE ROUND, NOT PER PLAYER TURN. Every board plan is "Deploy, Turn 1 ... Turn 5": step r is the table
// at the end of battle round r, each army where its own move of that round left it (the forecast reads it that way:
// at the end of the first player's turn the second player still stands at step r - 1; the Board's "By player turn"
// shows the first half of a round from the same data). Models lost are kept by battle round too. Per-player-turn
// steps would break that mapping everywhere (the forecast, planeval, the branch map, models left), so the review
// keeps round steps, and keeps the player turns in its record instead: the score after each player turn (`turns`),
// and who went first, so a unit lost in round r is lost in the other player's turn of round r (the rule the forecast
// and plantree's fates already use). A branch made "in Turn r" starts the forecast at the start of the player turn
// the branch changes - mine for a decision (◆), the attacker's (else the opponent's) for a chance outcome (●) - in
// battle round r, with the score of that moment, the units destroyed before it, and the secondary cards already
// scored. When the opponent went first in that round and the branch is my decision, their turn of round r is kept
// as it happened (their move, my losses in it); everything from my turn on is forecast.
//
// WHAT AN ALTERNATIVE IS COMPARED WITH. Not with the real result: that would hold the dice of the real game against
// the average of thousands of simulated ones, and every alternative would look better after a bad game. The path
// that happened is forecast from the same moment, with the same seed and the same rules: the actual positions of the
// turns the alternative plans (as many as it has), the losses after the start NOT forced (a unit destroyed later in
// the real game stands where it last stood, and the forecast decides whether it dies, as in the alternative). The
// real result is shown beside it (the gap to the forecast of what you did is luck, or what the forecast does not see).
//
// Stored on the "As played" root variant (boardview.mjs): variant.review = {
//   v, game (saved game id), name, built, me, first, over, rounds (battle rounds with a step),
//   turns: [{ n, round, turn, vp: { A: { primary, secondary }, B }, said: { win, margin } | null }] (one per Turn done),
//   base: the scores typed without a turn (older versions), counted from the start,
//   ready: { A, B } (Battle Ready), final: { A, B } | null (the VP totals when the battle is over),
//   lossLog (the tracker's models lost by battle round), dead: { 'A:key': round } (units ticked destroyed with no
//   models-lost record: the round they went, from the prediction record, else the last round), cards: [{ side, round,
//   turn, id, vp }] (secondary cards scored), recorded: [rounds whose positions were kept at a Turn done], notes }.
// Pure module (no DOM): tests/calc-review.test.mjs.

import { chain, branch as branchPlan, optionsAt } from './plantree.mjs';
import { summarize } from './games.mjs';

export const REVIEW_V = 1;
export const REVIEW_NAME = 'As played';
const ROUNDS = 5;
const BATTLE_READY = 10;
const other = (X) => (X === 'A' ? 'B' : 'A');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const zero = () => ({ A: { primary: 0, secondary: 0 }, B: { primary: 0, secondary: 0 } });

/** The player turn index: 2 per battle round from 0, the first player's turn first. */
export const turnIndex = (round, side, first) => (round - 1) * 2 + (side === first ? 0 : 1);
/** The player turn of an index: { round, turn (whose turn) }. */
export const turnAt = (n, first) => ({ round: Math.floor(n / 2) + 1, turn: n % 2 === 0 ? first : other(first) });
/** The VP total of a score ({ A: { primary, secondary } }) with Battle Ready. */
export const totalsOf = (vp, ready = {}) => ({
  A: num(vp?.A?.primary) + num(vp?.A?.secondary) + (ready?.A ? BATTLE_READY : 0),
  B: num(vp?.B?.primary) + num(vp?.B?.secondary) + (ready?.B ? BATTLE_READY : 0),
});

/**
 * The variant that holds the game as played: the live table, else a plan kept from one (a "Last game": it has the
 * positions kept at each Turn done, `snaps`), the newest. A review is never the source of another. -> index | -1
 */
export function playedIndex(variants) {
  const vs = Array.isArray(variants) ? variants : [];
  const live = vs.findIndex(v => v?.live && !v.review);
  if (live >= 0) return live;
  for (let i = vs.length - 1; i >= 0; i--) {
    const v = vs[i];
    if (v && !v.review && v.parent == null && (v.snaps?.length || v.stamp) && Array.isArray(v.steps)) return i;
  }
  return -1;
}

/**
 * The battle round each unit lost its last model in, from the models lost by battle round (the tracker's lossLog:
 * { A: { unitKey: { groupKey: { [round]: { lost, wl } } } } }) and each unit's model groups ({ A: { unitKey:
 * { groupKey: models } } }). -> { 'A:key': round } (a unit with a model left is not in it)
 */
export function deathRounds(lossLog, groups) {
  const out = {};
  for (const X of ['A', 'B']) {
    for (const [key, gs] of Object.entries(groups?.[X] ?? {})) {
      const U = lossLog?.[X]?.[key];
      if (!U || !gs || !Object.keys(gs).length) continue;
      const lostBy = (G, r) => Object.entries(G ?? {}).reduce((a, [k, e]) => a + (Number(k) <= r ? num(e?.lost) : 0), 0);
      for (let r = 0; r <= ROUNDS; r++) {
        const left = Object.entries(gs).reduce((a, [gk, count]) => a + Math.max(0, num(count) - lostBy(U[gk], r)), 0);
        if (left === 0) { out[`${X}:${key}`] = r; break; }
      }
    }
  }
  return out;
}

/**
 * The score after each player turn of the tracker (`game`: log, A, B, mark, turnsDone) with `first` the player who
 * took the first turn. Each log entry ({ round, turn, A: { primary, secondary }, B }) is what was scored in that turn;
 * scores the log does not have (typed in by an older version) are counted from the start (`base`).
 * -> { turns: [{ n, round, turn, vp }], base, unlogged (VP not in any turn) }
 */
export function vpTimeline(game, first) {
  const n = Math.max(0, Math.min(2 * ROUNDS, Math.floor(num(game?.turnsDone))));
  const log = Array.isArray(game?.log) ? game.log : [];
  const logged = zero();
  for (const e of log) for (const X of ['A', 'B']) for (const k of ['primary', 'secondary']) logged[X][k] += num(e?.[X]?.[k]);
  // the scores when the turn in progress began (what that turn has scored so far is not a turn played yet)
  const mark = game?.mark ?? { A: game?.A, B: game?.B };
  const base = zero();
  let unlogged = 0;
  for (const X of ['A', 'B']) for (const k of ['primary', 'secondary']) {
    base[X][k] = Math.max(0, num(mark?.[X]?.[k]) - logged[X][k]);
    unlogged += base[X][k];
  }
  // each entry to its player turn (an entry without a readable turn: the first turn of its round)
  const at = (e) => {
    const r = Math.max(1, Math.min(ROUNDS, Math.floor(num(e?.round)) || 1));
    return e?.turn === 'A' || e?.turn === 'B' ? turnIndex(r, e.turn, first) : (r - 1) * 2;
  };
  const cum = clone(base), turns = [];
  for (let i = 0; i < n; i++) {
    for (const e of log) if (at(e) === i) for (const X of ['A', 'B']) for (const k of ['primary', 'secondary']) cum[X][k] += num(e?.[X]?.[k]);
    turns.push({ n: i, ...turnAt(i, first), vp: clone(cum) });
  }
  return { turns, base, unlogged };
}

/**
 * The battle round units ticked as destroyed on the tracker went in, when the models-lost record does not say
 * (destroyed: { A: [names] }; known: { 'A:key': round } from deathRounds). From the prediction record (`log`: the
 * units on the table at each turn end) the round of the first turn end it is gone at after it was on the table; else
 * the last round played (`rounds`), and the unit is listed in `unknown`.
 * units: { A: [{ key, name }] } -> { dead: { 'A:key': round }, unknown: ['A:key'] }
 */
export function namedDeaths({ destroyed, known = {}, units, log = null, rounds = ROUNDS }) {
  const dead = {}, unknown = [];
  const turns = Array.isArray(log?.turns) ? [...log.turns].sort((a, b) => (a.round - b.round) || 0) : [];
  for (const X of ['A', 'B']) {
    const used = new Set();
    for (const name of destroyed?.[X] ?? []) {
      // (two units of the same name: the first one not taken yet)
      const u = (units?.[X] ?? []).find(x => x.name === name && !used.has(x.key));
      if (!u) continue;
      used.add(u.key);
      const tk = `${X}:${u.key}`;
      if (known[tk] != null) continue;
      let seen = false, r = null;
      for (const t of turns) {
        const here = (t.units ?? []).find(x => x.tk === tk);
        if (here && here.left !== 0) seen = true;
        else if (seen) { r = t.round; break; }
      }
      if (r == null) { r = rounds; unknown.push(tk); }
      dead[tk] = r;
    }
  }
  return { dead, unknown };
}

/**
 * The prediction record of a saved game: same factions, side, layout and final score (the ones that are known), the
 * nearest in time. g: { factions: { A, B }, me, layout, final: { A, B } | null, at (ms) } -> record | null
 */
export function matchLog(records, g) {
  let best = null, bestD = Infinity;
  for (const r of records ?? []) {
    if (!r || r.format !== 'combat-calc-gamelog' || !Array.isArray(r.turns) || !r.turns.length) continue;
    if ((r.factions?.A ?? '') !== (g?.factions?.A ?? '') || (r.factions?.B ?? '') !== (g?.factions?.B ?? '')) continue;
    if (g?.me && r.me && r.me !== g.me) continue;
    if (g?.layout && r.layout && r.layout !== g.layout) continue;
    if (g?.final && r.final && (num(r.final.A) !== num(g.final.A) || num(r.final.B) !== num(g.final.B))) continue;
    const t = r.final?.at ?? r.turns[r.turns.length - 1]?.at ?? r.started ?? 0;
    const d = Number.isFinite(g?.at) ? Math.abs(t - g.at) : 0;
    if (d < bestD) { best = r; bestD = d; }
  }
  return best;
}

/**
 * The saved game a finished prediction record belongs to (the 📒 card's "Review this game"): same factions and side,
 * the same final score when the game was ended, the one saved nearest to the end of the record. -> id | null
 */
export function gameForRecord(games, rec) {
  if (!rec?.final) return null;
  let best = null, bestD = Infinity;
  for (const g of games ?? []) {
    const s = summarize(g);
    if (s.factions.A !== (rec.factions?.A || '?') || s.factions.B !== (rec.factions?.B || '?') || s.me !== (rec.me ?? 'A')) continue;
    if (!s.over || s.score.A !== num(rec.final.A) || s.score.B !== num(rec.final.B)) continue;
    const d = Math.abs((Date.parse(g.saved) || 0) - num(rec.final.at));
    if (d < bestD) { best = g.id; bestD = d; }
  }
  return best;
}

/**
 * The steps of "As played": Deploy and Turn 1 ... Turn R, the table at the end of each battle round, from the live
 * table's steps; a round it has no step for comes from the last position kept in that round (snaps), else from the
 * prediction record's positions, else stays as the round before left it. Units destroyed are NOT taken out: their
 * token stays where it last stood (the Board and the forecast take them off by the models lost by that round, and an
 * alternative can bring them back: they are not destroyed in a branch before the forecast says so).
 * -> { steps, recorded: [rounds whose positions were kept at a Turn done], missing: [rounds with no positions] }
 */
export function playedSteps(played, rounds, log = null) {
  const R = Math.max(0, Math.min(ROUNDS, Math.floor(num(rounds))));
  const snaps = Array.isArray(played?.snaps) ? played.snaps : [];
  const steps = [], missing = [];
  const recorded = [...new Set(snaps.map(s => s.round).filter(r => Number.isInteger(r) && r >= 1 && r <= R))].sort((a, b) => a - b);
  for (let r = 0; r <= R; r++) {
    let tokens = played?.steps?.[r]?.tokens;
    if (!tokens || typeof tokens !== 'object') {
      const snap = [...snaps].reverse().find(s => s.round === r && s.tokens);
      tokens = snap?.tokens ?? null;
    }
    if (!tokens) {
      const ts = (log?.turns ?? []).filter(t => t.round === r && Array.isArray(t.units));
      const t = ts[ts.length - 1];
      if (t?.units.length) tokens = Object.fromEntries(t.units.filter(u => u?.tk && Number.isFinite(u.x) && Number.isFinite(u.y)).map(u => [u.tk, { x: u.x, y: u.y }]));
    }
    if (!tokens) { missing.push(r); tokens = steps[r - 1]?.tokens ?? {}; }
    steps.push({ name: r === 0 ? 'Deploy' : `Turn ${r}`, tokens: clone(tokens) });
  }
  return { steps, recorded, missing };
}

/**
 * The review of a game: the steps of "As played" and its record (see the header), or why there is none.
 * input: { id, name, me, first, mission game (the tracker: log, lossLog, destroyed, cardLog, round, over, turnsDone,
 *   mark, A, B), ready: { A, B } (Battle Ready), played (the live table's variant), units: { A: [{ key, name }] },
 *   lossDead: { 'A:key': round } (deathRounds), log (the prediction record of this game) | null, now (Date) }
 * -> { ok: true, steps, review, notes } | { ok: false, why }
 */
export function buildReview({ id = null, name = '', me = 'A', first = null, game, ready = {}, played, units = {}, lossDead = {}, log = null, now = new Date() }) {
  const g = game ?? {};
  const done = Math.floor(num(g.turnsDone));
  if (!done && !g.over) return { ok: false, why: 'No turn of this game was ended on the tracker (Turn done), so there is nothing to review yet.' };
  if (!played || !Array.isArray(played.steps) || !played.steps.length) return { ok: false, why: 'This game was played without the Board’s live table (▶ Start the game on Plan), so no positions were kept: there is no turn to branch from. The score and the units destroyed are on the tracker.' };
  const notes = [];
  const fst = first === 'A' || first === 'B' ? first : null;
  if (!fst) notes.push('Who took the first turn was not recorded: taken as A.');
  const F = fst ?? 'A';
  // the battle rounds with a step: every round played (the one in progress too: the table as it stands)
  const R = Math.max(1, Math.min(ROUNDS, g.over ? ROUNDS : Math.floor(num(g.round)) || 1));
  const ps = playedSteps(played, R, log);
  const firstKept = ps.recorded[0];
  if (firstKept > 1) notes.push(`${firstKept === 2 ? 'Turn 1' : `Turns 1–${firstKept - 1}`}: no positions were kept on the table (the live table started later), so they are where your plan${played.liveFrom ? ` “${played.liveFrom}”` : ''} had them.`);
  for (const r of ps.missing) notes.push(`No positions for ${r === 0 ? 'the deployment' : `Turn ${r}`}: the units stay where the turn before left them.`);
  if (!g.over) notes.push(`The battle is not over (battle round ${R}): “${REVIEW_NAME}” ends with the table as it stands.`);
  const tl = vpTimeline(g, F);
  if (tl.unlogged) notes.push(`${tl.unlogged} VP were scored without a turn (an older version or a score typed in): counted from the start.`);
  const said = (round, turn) => {
    const t = (log?.turns ?? []).find(x => x.round === round && x.turn === turn);
    // (the record's win chance is its own `me`'s: the same side as this game's, matchLog checks it)
    return t?.forecast ? { win: num(t.forecast.win), margin: num(t.forecast.margin) } : null;
  };
  const turns = tl.turns.map(t => ({ ...t, said: said(t.round, t.turn) }));
  const nd = namedDeaths({ destroyed: g.A || g.B ? { A: g.A?.destroyed ?? [], B: g.B?.destroyed ?? [] } : {}, known: lossDead, units, log, rounds: R });
  if (nd.unknown.length) {
    const nm = (tk) => { const [X, k] = tk.split(':'); return units?.[X]?.find(u => u.key === k)?.name ?? tk; };
    notes.push(`Destroyed, but when was not recorded: ${nd.unknown.map(nm).join(', ')} (taken as destroyed in battle round ${R}).`);
  }
  const out = Object.entries(played.out ?? {}).filter(([, v]) => v).map(([tk]) => tk);
  if (out.length) notes.push(`${out.length} unit${out.length === 1 ? ' was' : 's were'} marked “not in this game” on the table: the forecast still counts ${out.length === 1 ? 'it' : 'them'} as part of the army.`);
  const cards = (Array.isArray(g.cardLog) ? g.cardLog : []).filter(e => (e?.side === 'A' || e?.side === 'B') && e.id && num(e.vp))
    .map(e => ({ side: e.side, round: Math.floor(num(e.round)) || 1, turn: e.turn === 'A' || e.turn === 'B' ? e.turn : null, id: e.id, vp: num(e.vp) }));
  const review = {
    v: REVIEW_V, game: id, name: String(name ?? '').slice(0, 80), built: now.toISOString(), me: me === 'B' ? 'B' : 'A', first: F, over: !!g.over, rounds: R,
    turns, base: tl.base, ready: { A: !!ready?.A, B: !!ready?.B },
    final: g.over ? totalsOf({ A: g.A, B: g.B }, ready) : null,
    lossLog: clone(g.lossLog ?? { A: {}, B: {} }), dead: nd.dead, cards, recorded: ps.recorded,
    log: log ? { started: log.started ?? null } : null, notes,
  };
  return { ok: true, steps: ps.steps, review, notes };
}

/**
 * Where path vi of a plan stands in a review: null (not a review), the root ("As played"), or a branch of it with
 * the step it leaves "As played" after (`at`: the first of its own steps is at + 1, battle round at + 1), the player
 * turn it changes (`side`: a decision is mine, a chance outcome is the attacker's, else the opponent's), where the
 * forecast starts (startRound, startTurn: 0 = the first player's turn) and, per side, the last battle round whose
 * models lost count (`cap`: a unit loses models in the other player's turn, so what it lost in round at + 1 counts
 * only when that turn comes before the start).
 */
export function reviewPath(variants, vi) {
  const vs = variants ?? [];
  if (!vs[vi]) return null;
  const c = chain(vs, vi), ri = c[0], root = vs[ri];
  if (!root?.review) return null;
  const meta = root.review;
  if (c.length === 1) return { ri, vi, meta, root: true };
  const at = vs[c[1]].from;
  if (!Number.isInteger(at) || at < 0) return null;
  const split = root.splits?.[at] ?? null;
  const side = branchSide(split, meta.me);
  const first = meta.first === 'B' ? 'B' : 'A';
  const startRound = Math.min(ROUNDS, at + 1), startTurn = side === first ? 0 : 1;
  return {
    ri, vi, meta, root: false, at, side, first, startRound, startTurn, kind: split?.kind === 'chance' ? 'chance' : 'decision',
    cap: { A: lossCap('A', startRound, startTurn, first), B: lossCap('B', startRound, startTurn, first) },
  };
}

/** Whose player turn a branch changes: my decision (◆), else the attacker of a chance split, else the opponent. */
export function branchSide(split, me) {
  if (split?.kind === 'chance') {
    const a = split.auto?.atk;
    return typeof a === 'string' && /^[AB]:/.test(a) ? a[0] : other(me);
  }
  return me === 'B' ? 'B' : 'A';
}

/** The last battle round whose losses of side X count when the forecast starts at (startRound, startTurn). */
export function lossCap(X, startRound, startTurn, first) {
  const by = other(X) === first ? 0 : 1;   // X loses models in the other player's turn
  return by < startTurn ? startRound : startRound - 1;
}

/** The key of the forecast of "As played" an alternative is compared with: its start, and how many turns it plans. */
export const refKey = (rp, last) => `rev${rp.ri}:${rp.at}:${rp.startTurn}:${last}`;

/**
 * Each player's state when the forecast of a branch starts (the forecast's `start`): the score of the player turn
 * before (primary and secondary, Battle Ready not in it), the units already destroyed (destroyed: { A: [names] },
 * worked out by the caller from the models lost), the secondary cards already scored (out of the deck; their VP by
 * card for Fixed Missions). The hand at that moment is not recorded: the forecast draws it.
 * -> { A: { primary, secondary, destroyed, used, hand, fixedVp }, B }
 */
export function startState(meta, startRound, startTurn, destroyed = {}) {
  const first = meta?.first === 'B' ? 'B' : 'A';
  const idx = (startRound - 1) * 2 + startTurn;
  const prev = (meta?.turns ?? []).filter(t => t.n < idx);
  const vp = prev.length ? prev[prev.length - 1].vp : (meta?.base ?? zero());
  const before = (e) => (e.turn ? turnIndex(e.round, e.turn, first) : (e.round - 1) * 2) < idx;
  const out = {};
  for (const X of ['A', 'B']) {
    const cards = (meta?.cards ?? []).filter(e => e.side === X && before(e));
    const fixedVp = {};
    for (const e of cards) fixedVp[e.id] = (fixedVp[e.id] ?? 0) + e.vp;
    out[X] = { primary: num(vp?.[X]?.primary), secondary: num(vp?.[X]?.secondary), destroyed: [...(destroyed[X] ?? [])], used: [...new Set(cards.map(e => e.id))], hand: [], fixedVp };
  }
  return out;
}

/**
 * What happened, from my side (meta.me): the result, the final score (the latest one, the battle not over), and the
 * points each side lost: in the whole game, or from player turn `from` on (a unit of X lost in battle round r is lost
 * in the other player's turn of r). points: { 'A:key': pts }; dead: { 'A:key': round } (each destroyed unit).
 * -> { over, result: 'win' | 'loss' | 'draw' | null, score: { me, them }, margin, lostMe, lostThem, unitsMe, unitsThem }
 */
export function outcome(meta, { points = {}, dead = {} } = {}, from = 0) {
  const me = meta?.me === 'B' ? 'B' : 'A', opp = other(me), first = meta?.first === 'B' ? 'B' : 'A';
  const last = meta?.turns?.[meta.turns.length - 1];
  const tot = meta?.final ?? (last ? totalsOf(last.vp, meta.ready) : totalsOf(meta?.base, meta?.ready));
  const margin = tot[me] - tot[opp];
  const lost = (X) => {
    let pts = 0, n = 0;
    for (const [tk, r] of Object.entries(dead)) {
      if (!tk.startsWith(`${X}:`) || !Number.isFinite(r)) continue;
      if (Math.max(0, turnIndex(Math.max(1, r), other(X), first)) < from) continue;
      pts += num(points[tk]); n++;
    }
    return { pts, n };
  };
  const lm = lost(me), lt = lost(opp);
  return {
    over: !!meta?.over, result: meta?.over ? (margin > 0 ? 'win' : margin < 0 ? 'loss' : 'draw') : null,
    score: { me: tot[me], them: tot[opp] }, margin, lostMe: lm.pts, lostThem: lt.pts, unitsMe: lm.n, unitsThem: lt.n,
  };
}

/**
 * A branch of a review ("⑂ What if…" in Turn at + 1): plantree's branch after step `at` of path pi, keeping only the
 * turn that changes (the copies of the later real turns would replay what happened after it: the units destroyed
 * then would be destroyed in the alternative too). The forecast plays the rest from there; more turns can be added.
 * The path it leaves is named "As played" at that split ("No change" when it is an alternative). -> the new variant
 */
export function reviewBranch(variants, pi, at) {
  const parent = variants[pi];
  const n = optionsAt(variants, pi, at).length;   // 1: the first alternative at this split
  const label = `Instead${n > 1 ? ` ${n}` : ''} (Turn ${at + 1})`;
  // (the path it leaves: "As played", or on an alternative of it, that alternative going on unchanged)
  const nb = branchPlan(variants, pi, at, { kind: 'decision', label, parentLabel: parent?.review ? REVIEW_NAME : 'No change' });
  nb.steps.length = Math.min(nb.steps.length, at + 2);
  nb.cur = at + 1;
  return nb;
}
