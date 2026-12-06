// The arena: a whole game played with dice, each player following a policy (a function that says what every unit
// does in a turn). It is how the app's own advice is tested: one army follows the new advice, the other the old,
// a few hundred games on real lists and real layouts, and the win rate says whether the advice got better.
//
// It is a model of the game, not the game:
//  - a unit is one body (its centre and its models' bases, in a fixed formation); it moves in a straight line (round
//    dense terrain when the policy's path does), may stand among its own army's bases (real models flow round each
//    other) and may not end a move in engagement range without a charge;
//  - an Advance adds a D6 (no shooting unless it has ASSAULT weapons, no charge, 10.05); a unit that starts its
//    turn engaged and moves has Fallen Back (no shooting, no charge, 09.07);
//  - shooting: range and line of sight from where the unit stands (sight.mjs), one target per unit, the wounds
//    drawn from the calculator's own distribution for that pair (cover, half range and standing still as the
//    turn cards count them); a unit engaged with my units is not shot at unless it is a MONSTER / VEHICLE;
//  - charges: 2D6 against the gap after the move (11.04); the chargers fight first, then the players alternate,
//    starting with the player whose turn it is not (12.03); what is left of a unit fights back;
//  - battle-shock in the Command phase at or below half-strength (08.03): OC 0 until its next Command phase;
//  - the primary mission is scored with the forecast's own rules (forecast.PRIMARY_FN) from who really controls
//    what; the secondary cards are drawn two a turn and scored from where the units really are;
//  - CP: each player gains 1 CP in every Command phase (08.02); two core stratagems are played, by either side
//    whatever its policy (opts.strats, default on): Fire Overwatch (15.08 / 15.09, 1 CP) at the end of the
//    opponent's Movement phase - one unengaged unit snap-shoots a visible unit within 24" (hits on 6s: the pair
//    table's snap-shooting share) - and Heroic Intervention, Leap to Defend (15.11, 1 CP) at the end of the
//    opponent's Charge phase - one unengaged unit within 12" of a unit that made a charge move charges it (2D6)
//    and gains Fights First (the Fights First units alternate, the player whose turn it is first);
//    each when it does enough (Overwatch: 0.3 wounds or more; Heroic Intervention: a charge of 27% or better that
//    hurts), Heroic Intervention first in line for the CP when a charge of mine is likely;
//  - not modelled: the other stratagems, reserves and transports (every unit starts on the table), pile-in and
//    consolidation moves, the model-by-model allocation of wounds, abilities outside the unit-vs-unit odds.
// Pure module (no DOM), unit-tested (tests/calc-arena.test.mjs).

import { turnThreats, myTurn, objectiveGap, engagedWith, halfStrength, ENGAGEMENT, OVERWATCH_RANGE, HEROIC_RANGE, snapShare, overwatchMay, heroicMay, unitGap as gapOf } from './nextturn.mjs';
import { turnMoves, freeSpot, unitGap } from './playout.mjs';
import { unitFacts, sideFacts, ocInRange, baseWhollyWithin } from './planeval.mjs';
import { rotateFormation } from './board.mjs';
import { PRIMARY_FN, PRIMARY_OFF_TURN, END_OF_BATTLE, holdings, mulberry32 } from './forecast.mjs';
import { SECONDARIES, SECONDARY_BY_ID, RULES } from './missions-11e.mjs';

const W = 44, H = 60;
const other = (X) => (X === 'A' ? 'B' : 'A');
const extent = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
const abs = (u, x = u.x, y = u.y) => u.models.map(m => ({ x: x + m.dx, y: y + m.dy, r: extent(m.fp) }));
const isVM = (u) => (u.keywords ?? []).some(k => /^(MONSTER|VEHICLE)$/i.test(k));
const d6 = (rnd) => 1 + Math.floor(rnd() * 6);
// P(2D6 >= n), n = 0..12
const P2D6 = Array.from({ length: 13 }, (_, n) => { let c = 0; for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b >= n) c++; return c / 36; });

/** The primary missions the arena can score from the table alone (no mission action, no marker to guess). */
export const ARENA_MISSIONS = ['Battlefield Dominance', 'Determined Acquisition', 'Immovable Object', 'Inescapable Dominion', 'Unstoppable Force', "Destroyer's Wrath", 'Meatgrinder', 'Delaying Action', 'Outmanoeuvre'];

function sampleHist(h, rnd) {
  let x = rnd();
  for (let i = 0; i < h.length; i++) { x -= h[i]; if (x <= 0) return i; }
  return h.length - 1;
}
function gauss(rnd) { return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()); }
/** Wounds removed by one attack: a draw from the calculator's distribution for the pair (hist; else a normal curve on mu0 / sd0), scaled to the mean the situation gives (muEff). */
export function sampleWounds(hist, mu0, sd0, muEff, rnd) {
  if (!(muEff > 0) || !(mu0 > 0)) return 0;
  const s = hist?.length ? sampleHist(hist, rnd) : Math.max(0, mu0 + (sd0 ?? 0) * gauss(rnd));
  const x = s * muEff / mu0, fl = Math.floor(x);
  return fl + (rnd() < x - fl ? 1 : 0);
}

/** Takes wounds off a unit: its wounds, the models left (the plain models go first, attached characters last) and its OC. */
export function hurt(u, dmg) {
  if (!(dmg > 0) || !(u.w > 0)) return;
  u.w = Math.max(0, u.w - dmg);
  const per = u.wTot / Math.max(1, u.total);
  const left = Math.max(0, Math.ceil(u.w / per - 1e-9));
  while (u.models.length > left) {
    let i = -1;
    for (let k = u.models.length - 1; k >= 0; k--) if (!u.models[k].leader) { i = k; break; }
    u.models.splice(i < 0 ? u.models.length - 1 : i, 1);
  }
  u.left = left; u.wFrac = u.w / u.wTot;
  u.oc = u.models.reduce((a, m) => a + (m.oc ?? 0), 0);
}

/** Who controls each objective (14.02: the greater sum of OC of the models in range; a tie is nobody's). -> { owner: { id: side | null }, oc: { id: { A, B } } } */
export function control(st, objs, pieces) {
  const owner = {}, oc = {};
  for (const o of objs) {
    const v = { A: 0, B: 0 };
    for (const X of ['A', 'B']) for (const u of st[X]) if (!u.shocked && u.models.length) v[X] += ocInRange(u, o, pieces);
    oc[o.id] = v; owner[o.id] = v.A > v.B ? 'A' : v.B > v.A ? 'B' : null;
  }
  return { owner, oc };
}

// ---------------------------------------------------------------------------
// Deployment

/**
 * Sets an army up in its deployment zone: the cheapest unit with OC on the home objective, the rest as far
 * forward as the zone allows, spread over the objectives outside it (the nearest first), bases clear of each other.
 * style: 'forward' (as far forward as the zone goes) | 'back' (the far side of the zone from the enemy: out of the
 * first turn's reach). A little chance in which of the best places a unit takes, so that games differ.
 * units: [{ ..., models }] -> the same units with x, y set, and models turned a quarter where the zone asks for it (rot: 90)
 */
export function autoDeploy(units, X, table, rnd, { style = 'forward', jitter = 3, taken = [] } = {}) {
  const zone = table.geo.zones[X], pieces = table.geo.pieces ?? [], objs = table.objs;
  const cx = zone.reduce((a, p) => a + p[0], 0) / zone.length, cy = zone.reduce((a, p) => a + p[1], 0) / zone.length;
  const zx0 = Math.max(0, Math.min(...zone.map(p => p[0]))), zx1 = Math.min(W, Math.max(...zone.map(p => p[0]))), zy0 = Math.max(0, Math.min(...zone.map(p => p[1]))), zy1 = Math.min(H, Math.max(...zone.map(p => p[1])));
  const grid = (step, off) => { const g = []; for (let x = zx0 + off; x <= zx1; x += step) for (let y = zy0 + off; y <= zy1; y += step) g.push([x, y]); return g; };
  // (taken: bases that are on the table already - [{ x, y, r }] - the Board's "Place the rest")
  const placed = [...taken], out = [];
  const fits = (models, x, y, clear = true) => {
    for (const q of models) {
      const mx = x + q.dx, my = y + q.dy, r = extent(q.fp);
      if (mx - r < 0 || my - r < 0 || mx + r > W || my + r > H) return false;
      if (!baseWhollyWithin(mx, my, r, zone)) return false;
      if (clear) for (const p of placed) if (Math.hypot(mx - p.x, my - p.y) < r + p.r + 0.25) return false;
    }
    return true;
  };
  const home = objs.find(o => o.cls === 'home' && o.side === X);
  const goals = objs.filter(o => !(o.cls === 'home')).map(o => ({ o, d: Math.hypot(o.x - cx, o.y - cy), n: 0 })).sort((a, b) => a.d - b.d);
  const holder = home ? [...units].filter(u => (u.oc ?? 0) > 0).sort((a, b) => (a.points ?? 0) - (b.points ?? 0))[0] : null;
  const order = [...units].sort((a, b) => (a === holder ? -1 : b === holder ? 1 : (b.points ?? 0) - (a.points ?? 0)));
  for (const u of order) {
    let goal = null;
    if (u === holder) goal = { o: home, hold: true };
    else { goal = goals.reduce((a, g) => (!a || g.d + 14 * g.n < a.d + 14 * a.n ? g : a), null); if (goal) goal.n++; }
    // the formation as it comes and turned a quarter (a zone can be narrower than a unit is wide); a finer grid, then
    // among its own army's bases, when nothing else fits - every unit is set up
    const shapes = [u.models, rotateFormation(u.models, 90)];
    const turned = shapes[1];
    let scored = [];
    for (const [step, off, clear] of [[1, 0.5, true], [0.5, 0.25, true], [0.5, 0.25, false]]) {
      for (const models of shapes) for (const [x, y] of grid(step, off)) {
        if (!fits(models, x, y, clear)) continue;
        const at = { ...u, models, x, y };
        const g = goal ? (goal.hold ? objectiveGap(at, goal.o, pieces) + 0.01 * Math.hypot(goal.o.x - x, goal.o.y - y) : Math.hypot(goal.o.x - x, goal.o.y - y)) : 0;
        scored.push({ x, y, models, s: style === 'back' && !goal?.hold ? g * 0.25 - Math.hypot(x - cx, y - cy) * 0.1 + (goal ? Math.abs(Math.hypot(goal.o.x - x, goal.o.y - y) - (goal.d ?? 0)) * 0.5 : 0) : g });
      }
      if (scored.length) break;
    }
    if (!scored.length) continue;
    scored.sort((a, b) => a.s - b.s);
    const pick = scored[Math.min(scored.length - 1, goal?.hold ? 0 : Math.floor(rnd() * Math.max(1, jitter)))];
    const nu = { ...u, models: pick.models, x: pick.x, y: pick.y, rot: pick.models === turned ? 90 : 0 };
    out.push(nu);
    for (const m of abs(nu)) placed.push(m);
  }
  // back in the army's own order
  const at = new Map(out.map(u => [u.key, u]));
  return units.map(u => at.get(u.key)).filter(Boolean);
}

// ---------------------------------------------------------------------------
// The secondary cards, scored from the table (missions-11e.mjs: the 11th edition deck)

const KILL_CARDS = { assassination: (u) => (u.chars ?? 0) > 0, 'bring-it-down': (u) => (u.w10 ?? 0) > 0, 'a-grievous-blow': (u) => !!u.ss13 };
/**
 * The VP a card pays now (0: its condition is not met). e: { X, r, st (units alive), own (who controls what), h
 * (X's holdings), kills (the units X destroyed this turn: { chars, w10, ss13, onObj }), acting (X's units that
 * started an action this turn), facts(unit, side), side: X's card state (tempting, beacon), objs, geo }
 */
export function cardVp(id, e) {
  const X = e.X, Y = other(X), mine = e.st[X], theirs = e.st[Y];
  const F = (u, Z) => e.facts(u, Z);
  switch (id) {
    case 'assassination': case 'bring-it-down': case 'a-grievous-blow': return e.kills.some(KILL_CARDS[id]) ? 5 : 0;
    case 'no-prisoners': return Math.min(5, 2 * e.kills.length);
    case 'overwhelming-force': return Math.min(5, 3 * e.kills.filter(k => k.onObj).length);
    case 'behind-enemy-lines': return Math.min(5, 3 * mine.filter(u => F(u, X).inEnemyDZ).length);
    case 'centre-ground': {
      if (!mine.some(u => F(u, X).centre3) || theirs.some(u => F(u, Y).centre3)) return 0;
      return theirs.some(u => F(u, Y).centre6) ? 3 : 5;
    }
    case 'engage-on-all-fronts': { const q = new Set(mine.map(u => F(u, X).quarter).filter(v => v >= 0)).size; return q >= 4 ? 5 : q >= 3 ? 3 : 0; }
    case 'secure-no-mans-land': return e.h.nml >= 2 ? 5 : 0;
    case 'forward-position': { const exps = e.objs.filter(o => o.cls === 'exp'); return e.h.oppHome || (exps.length >= 2 && exps.every(o => e.own[o.id] === X)) ? 5 : 0; }
    case 'defend-stronghold': return e.r >= 2 && e.h.home ? 3 + (theirs.some(u => F(u, Y).inEnemyDZany) ? 0 : 2) : 0;
    case 'outflank': { const s = sideFacts(mine.map(u => F(u, X)), null); return s.flankOpposite ? 5 : s.flank ? 3 : 0; }
    case 'display-of-might': return mine.filter(u => F(u, X).whollyNML).length > theirs.filter(u => F(u, Y).whollyNML).length ? 2 : 0;
    case 'cleanse': {
      const n = e.objs.filter(o => !(o.cls === 'home') && e.own[o.id] === X && mine.some(u => e.acting.has(u.key) && objectiveGap(u, o, e.geo.pieces) <= 0)).length;
      return n >= 2 ? 5 : n === 1 ? 2 : 0;
    }
    case 'plunder': return mine.some(u => e.acting.has(u.key) && F(u, X).terrainOutside) ? 5 : 0;
    case 'a-tempting-target': return e.side.tempting && e.own[e.side.tempting] === X ? 5 : 0;
    case 'beacon': { const u = mine.find(q => q.key === e.side.beacon); if (!u) return 0; const f = F(u, X); return f.outsideTerritory ? 5 : f.outsideDZ ? 3 : 0; }
    case 'burden-of-trust': return Math.min(5, 2 * e.h.total);
    default: return 0;
  }
}

// ---------------------------------------------------------------------------
// The policies the arena knows of itself

/** "v1": what the Board's turn cards and the play-out suggested up to 1.173 - playout.turnMoves for the moves, nextturn.myTurn for the targets. */
export const baselinePolicy = {
  name: 'v1',
  plan: (c) => turnMoves(c),
  targets: (c) => {
    const my = myTurn({ ...c, mine: c.mine.map(u => ({ ...u, move: 0, moveLeft: 0 })), reserves: null });
    return new Map(my.units.filter(u => u.attack && /shoot/.test(u.attack.how)).map(u => [u.key, u.attack.key]));
  },
};

// ---------------------------------------------------------------------------
// The game

/**
 * One game. setup: { A, B (the units, placed: autoDeploy), pair, objs, geo, first ('A' | 'B' | null: a coin),
 *   mission: { A, B } (primary mission names, ARENA_MISSIONS) }; policies: { A, B } ({ name, plan(c), targets?(c) });
 * opts: { seed, log (keep what happened in each turn), rounds }.
 * -> { vp: { A, B }, winner ('A' | 'B' | null), prim, sec, first, left: { A, B } (points still on the table), turns: [log] }
 */
export function playGame(setup, policies, { seed = 1, log = false, rounds = RULES.rounds, strats = true, rollFirst = true, fight11 = true } = {}) {
  const rnd = mulberry32(seed);
  const pieces = setup.geo?.pieces ?? [], objs = setup.objs, geo = setup.geo, pair = setup.pair;
  const st = { A: [], B: [] };
  for (const X of ['A', 'B']) st[X] = setup[X].map(u => ({ ...u, models: u.models.slice(), w: u.wTot ?? u.models.length, wTot: u.wTot ?? u.models.length, wFrac: 1, left: u.models.length, total: u.total ?? u.models.length, shocked: false }));
  const first = setup.first ?? (rnd() < 0.5 ? 'A' : 'B');
  const S = {};
  for (const X of ['A', 'B']) {
    const deck = SECONDARIES.map(c => c.id);
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    S[X] = { X, cp: 0, mission: setup.mission?.[X] ?? 'Unstoppable Force', deck, hand: [], prim: Array(rounds).fill(0), sec: Array(rounds).fill(0), primTotal: 0, secTotal: 0, primEnd: 0, lostPrev: 0, ms: {}, tempting: null, beacon: null, scored: [], start: setup[X].reduce((a, u) => a + (u.points ?? 0), 0) };
  }
  const addPrimary = (s, r, vp) => { const g = Math.max(0, Math.min(RULES.primaryRoundCap - s.prim[r - 1], RULES.primaryCap - s.primTotal, vp)); s.prim[r - 1] += g; s.primTotal += g; return g; };
  const addPrimaryEnd = (s, vp) => { const g = Math.max(0, Math.min(RULES.primaryCap - s.primTotal, vp ?? 0)); s.primEnd += g; s.primTotal += g; return g; };
  const addSecondary = (s, r, vp) => { const g = Math.max(0, Math.min(RULES.secondaryRoundCap - s.sec[r - 1], RULES.secondaryCap - s.secTotal, vp)); s.sec[r - 1] += g; s.secTotal += g; return g; };
  const total = (X) => S[X].primTotal + S[X].secTotal + RULES.battleReady;
  const alive = (X) => st[X];
  const objById = Object.fromEntries(objs.map(o => [o.id, o]));
  const turns = [];
  const onAnyObj = (u) => objs.some(o => objectiveGap(u, o, pieces) <= 0);
  const kill = (X, t, rec) => { st[other(X)] = st[other(X)].filter(u => u !== t); rec.kills.push({ key: t.key, name: t.name, points: t.points ?? 0, chars: t.chars ?? 0, w10: t.w10 ?? 0, ss13: !!t.ss13, onObj: rec.onObj.has(t.key) }); };

  // a card as it is drawn: the redraws the cards allow, and the picks two of them ask for
  const draw = (X, r) => {
    const s = S[X], Y = other(X);
    for (let n = 0; n < RULES.drawPerTurn && s.deck.length; n++) {
      let id = s.deck.shift(), guard = 0;
      const dead = (c) => (KILL_CARDS[c] && !st[Y].some(KILL_CARDS[c])) || (r === 1 && (c === 'defend-stronghold' || c === 'behind-enemy-lines' || c === 'forward-position'));
      while (dead(id) && s.deck.length && guard++ < 6) { if (!KILL_CARDS[id]) s.deck.push(id); id = s.deck.shift(); }
      s.hand.push(id);
      if (id === 'a-tempting-target') {
        // the opponent picks the objective in No Man's Land that is hardest for me: the one nearest to their units
        const c = control(st, objs, pieces);
        const nml = objs.filter(o => o.cls !== 'home');
        s.tempting = nml.map(o => ({ o, v: (c.oc[o.id][X] - c.oc[o.id][Y]) * 3 + Math.min(...st[Y].map(u => objectiveGap(u, o, pieces)), 99) - Math.min(...st[X].map(u => objectiveGap(u, o, pieces)), 99) })).sort((a, b) => a.v - b.v)[0]?.o.id ?? null;
      }
      if (id === 'beacon') s.beacon = [...st[X]].sort((a, b) => b.w - a.w)[0]?.key ?? null;
    }
  };

  const factsMemo = new Map();
  const facts = (u, Z) => { const k = `${u.key}|${u.x.toFixed(2)}|${u.y.toFixed(2)}|${u.models.length}`; let f = factsMemo.get(k); if (!f) { f = unitFacts(u, Z, geo); factsMemo.set(k, f); } return f; };

  const scoreCards = (X, r, timing, e) => {
    const s = S[X], got = [];
    for (const id of [...s.hand]) {
      const card = SECONDARY_BY_ID[id];
      if (!card || !(card.timing === 'any' || card.timing === timing)) continue;
      const vp = cardVp(id, { ...e, X, r, side: s });
      if (!(vp > 0)) continue;
      const g = addSecondary(s, r, vp);
      s.hand = s.hand.filter(x => x !== id);
      got.push({ id, vp: g });
      s.scored.push({ id, r, vp: g });
    }
    return got;
  };

  const ctxFor = (X, r, extra = {}) => {
    const Y = other(X), iFirst = first === X;
    return { me: X, mine: alive(X).map(u => ({ ...u })), theirs: alive(Y).map(u => ({ ...u })), pair, objs, geo, round: r, hand: [...S[X].hand], theirHand: [...S[Y].hand],
      mission: S[X].mission, theirMission: S[Y].mission, vp: { me: total(X), them: total(Y) }, first, theirTurnsLeft: iFirst ? rounds - r + 1 : rounds - r, theirRound: iFirst ? r : r + 1,
      tempting: S[X].tempting, beacon: S[X].beacon, theirTempting: S[Y].tempting, theirBeacon: S[Y].beacon, prim: { me: S[X].prim.slice(), them: S[Y].prim.slice() }, lostPrev: S[X].lostPrev, rounds, ...extra };
  };

  const playTurn = (X, r, lastTurn) => {
    const Y = other(X), sx = S[X], sy = S[Y];
    const rec = { round: r, side: X, moves: [], shots: [], charges: [], fights: [], kills: [], lost: [], onObj: new Set(), vp: null, cards: [], strats: [], consolidations: [] };
    const recY = { kills: [], onObj: new Set() };       // what Y destroys in X's turn (it fights back)
    // ---- Command phase: battle-shock (08.03), the cards, the Command-phase part of the primary
    // (08.02) both players gain 1 CP in every Command phase
    sx.cp += 1; sy.cp += 1;
    for (const u of st[X]) u.shocked = false;
    for (const u of st[X]) if (halfStrength(u) && u.ld >= 2 && d6(rnd) + d6(rnd) < u.ld) u.shocked = true;
    draw(X, r);
    const c0 = control(st, objs, pieces);
    const hC = holdings(objs, c0.owner, X), hOppC = holdings(objs, c0.owner, Y);
    for (const u of st[Y]) if (onAnyObj(u)) rec.onObj.add(u.key);
    for (const u of st[X]) if (onAnyObj(u)) recY.onObj.add(u.key);

    // ---- Movement phase
    const c = ctxFor(X, r);
    const moves = policies[X].plan(c) ?? [];
    const flags = new Map(st[X].map(u => [u.key, { advanced: false, fellBack: false, action: false, charge: null, moved: 0 }]));
    const engagedStart = new Map(st[X].map(u => [u.key, engagedWith(u, st[Y]).length > 0]));
    // (a unit is a block of bases here; real models flow round each other, so only the other player's bases are in the way)
    const bases = () => st[Y].flatMap(u => abs(u).map(m => ({ ...m, foe: true })));
    const clearOfFoes = (u, x, y) => st[Y].every(t => unitGap({ ...u, x, y }, t) > ENGAGEMENT + 0.05);
    const rank = { hold: 0, fight: 0, shoot: 1, take: 2, charge: 3, advance: 4, stay: 5, wait: 5 };
    for (const m of [...moves].filter(Boolean).sort((a, b) => (rank[a.kind] ?? 4) - (rank[b.kind] ?? 4))) {
      const u = st[X].find(q => q.key === m.unit);
      if (!u) continue;
      const f = flags.get(u.key), M = u.move ?? 6;
      if (m.action || m.act) f.action = true;
      if (m.fight?.order != null) f.fightRank = m.fight.order;
      // (whom the plan has it fight: the target of its charge, or of the fight it is in)
      if (m.fight?.target ?? (m.kind === 'charge' ? m.target : null)) f.fightTarget = m.fight?.target ?? m.target;
      const fx = u.x, fy = u.y;
      const line = Math.hypot((m.x ?? fx) - fx, (m.y ?? fy) - fy);
      if (m.kind === 'charge' && m.target) {
        if (engagedStart.get(u.key)) continue;                      // it is fighting already
        f.charge = { target: m.target, x: m.x, y: m.y };
        // the normal move part: where the policy ends it (mx, my: it may charge from where it stands), else up to its Move
        // towards where the charge would end, short of engagement range
        const own = m.mx != null && m.my != null, tx = own ? m.mx : m.x, ty = own ? m.my : m.y, far = own ? Math.hypot(tx - fx, ty - fy) : line;
        let part = own ? Math.min(M, far) : Math.min(M, Math.max(0, line - 2.6));
        for (; part > 0.05; part -= 0.5) { const x = fx + (tx - fx) * part / far, y = fy + (ty - fy) * part / far; if (clearOfFoes(u, x, y)) { const sp = freeSpot(u, x, y, bases(u.key), { reach: 2 }); if (sp && clearOfFoes(u, sp.x, sp.y)) { u.x = sp.x; u.y = sp.y; break; } } }
        f.moved = Math.hypot(u.x - fx, u.y - fy);
        rec.moves.push({ unit: u.key, name: u.name, kind: 'move', label: m.label, fx, fy, x: u.x, y: u.y });
        continue;
      }
      if (!(line > 0.05)) continue;
      let max = M;
      if (m.adv) { max = M + d6(rnd); f.advanced = true; }
      const path = Math.max(line, m.dist ?? 0);
      const k = path > max + 1e-6 ? max / path : 1;
      let x = fx + (m.x - fx) * k, y = fy + (m.y - fy) * k;
      const o = m.obj ? objById[m.obj] : null;
      const sp = freeSpot(u, x, y, bases(u.key), { ok: o && k === 1 ? (px, py) => objectiveGap({ ...u, x: px, y: py }, o, pieces) <= 0 : null });
      if (sp) { x = sp.x; y = sp.y; }
      // a normal or advance move cannot end in engagement range (09.05, 09.06 "After moving: your unit must be unengaged"; 03.04): back along the line until it is clear
      let ok = clearOfFoes(u, x, y);
      for (let t = 1; !ok && t <= 24; t++) { const q = 1 - t / 24; const bx = fx + (x - fx) * q, by = fy + (y - fy) * q; if (clearOfFoes(u, bx, by)) { x = bx; y = by; ok = true; } }
      if (!ok) { f.advanced = false; continue; }                    // nowhere to go: it stays (and fights if it is engaged)
      if (engagedStart.get(u.key)) f.fellBack = true;
      u.x = x; u.y = y; f.moved = Math.hypot(x - fx, y - fy);
      rec.moves.push({ unit: u.key, name: u.name, kind: f.fellBack ? 'fallback' : f.advanced ? 'advance' : 'move', label: m.label, fx, fy, x, y });
    }

    // ---- (15.08 / 15.09) Fire Overwatch, at the end of my Movement phase: one unengaged unit of theirs (not TITANIC, not
    // battle-shocked) snap-shoots one visible unit of mine within 24" - the shot that costs me most. A CP is kept back for
    // Heroic Intervention when a charge of mine is planned and they have only one.
    const planned = moves.some(m => m?.kind === 'charge');
    if (strats && sy.cp >= 1 && !(planned && sy.cp < 2 && st[Y].some(u => u.melee && heroicMay(u)))) {
      let top = null;
      for (const a of st[Y]) {
        if (!(a.ranges ?? []).length || !overwatchMay(a) || engagedWith(a, st[X]).length) continue;
        const fa = { ...a, move: 0, moveLeft: 0, shootMove: 0, movedFar: true, noCharge: true };
        for (const row of turnThreats(st[X].filter(u => gapOf(a, u) <= OVERWATCH_RANGE), [fa], pair, { pieces })) {
          const b = row.by[0];
          if (!b?.shoot?.now || !b.sp || !(b.sp.mu > 0)) continue;
          const t = st[X].find(q => q.key === row.key), pr = pair?.[a.key]?.[t.key], mu = b.sp.mu * snapShare(pr);
          const value = Math.min(1, mu / Math.max(0.5, t.w)) * Math.max(1, t.points ?? 1);
          if (mu >= 0.3 && (!top || value > top.value)) top = { a, t, pr, mu, value };
        }
      }
      if (top) {
        sy.cp -= 1;
        const dmg = sampleWounds(top.pr?.sH, top.pr?.sMu, top.pr?.sSd, top.mu, rnd);
        hurt(top.t, dmg);
        rec.strats.push({ kind: 'overwatch', side: Y, unit: top.a.key, target: top.t.key, dmg, dead: top.t.w <= 0 });
        if (top.t.w <= 0) kill(Y, top.t, recY);
      }
    }

    // ---- Shooting phase
    const frozen = (u) => { const f = flags.get(u.key) ?? {}; const adv = f.advanced && (u.assaultRanges?.length ?? 0) > 0;
      return { ...u, move: 0, moveLeft: 0, shootMove: 0, movedFar: (f.moved ?? 0) > 3, noCharge: true,
        ...(adv ? { ranges: u.assaultRanges, bands: (u.bands ?? []).filter(b => u.assaultRanges.includes(b.range)) } : {}),
        noShoot: !!(f.fellBack || f.action || (f.advanced && !adv)) }; };
    let want = null;
    try { want = policies[X].targets?.(ctxFor(X, r, { mine: st[X].map(frozen), flags })) ?? null; } catch (e) { want = null; }
    const shootOrder = [...st[X]];
    for (const a of shootOrder) {
      if (!st[X].includes(a) || !st[Y].length) continue;
      const fa = frozen(a);
      if (fa.noShoot || !(a.ranges ?? []).length) continue;
      const rows = turnThreats(st[Y], [fa], pair, { pieces });
      let best = null;
      for (const row of rows) {
        const b = row.by[0];
        if (!b?.shoot?.now || !b.sp || !(b.sp.mu > 0)) continue;
        const t = st[Y].find(q => q.key === row.key);
        // (a unit engaged with my units is not shot at, unless it is a MONSTER or VEHICLE; a unit that is itself engaged shoots only what it is engaged with)
        const locked = engagedWith(t, st[X]);
        if (locked.length && !isVM(t) && !locked.includes(a)) continue;
        const wantIt = want?.get(a.key) === t.key;
        const value = (wantIt ? 1e9 : 0) + Math.min(1, b.sp.mu / Math.max(0.5, t.w)) * Math.max(1, t.points ?? 1) + 1e-3 * b.sp.mu;
        if (!best || value > best.value) best = { t, b, value };
      }
      if (!best) continue;
      const pr = pair?.[a.key]?.[best.t.key];
      const dmg = sampleWounds(pr?.sH, pr?.sMu, pr?.sSd, best.b.sp.mu, rnd);
      hurt(best.t, dmg);
      rec.shots.push({ unit: a.key, name: a.name, target: best.t.key, tname: best.t.name, dmg, dead: best.t.w <= 0 });
      if (best.t.w <= 0) kill(X, best.t, rec);
    }

    // ---- Charge phase (11.04)
    const chargers = [];
    for (const u of [...st[X]]) {
      const f = flags.get(u.key);
      if (!f?.charge || f.advanced || f.fellBack || f.action) continue;
      const t = st[Y].find(q => q.key === f.charge.target);
      if (!t) continue;
      let g = unitGap(u, t), need = Math.max(3, Math.ceil(g - 1e-9)), tgt = t, alt = false;
      const roll = d6(rnd) + d6(rnd);
      let ok = g <= 12 && roll >= need;
      // (11.04) the roll comes first, the targets after: a roll short of the unit planned for still charges another
      // enemy unit within 12" and within the roll, the one it hurts most for what it is worth (none it cannot hurt)
      if (!ok && rollFirst) {
        let best = null;
        for (const q of st[Y]) {
          const gq = unitGap(u, q), nq = Math.max(3, Math.ceil(gq - 1e-9));
          if (gq > 12 || roll < nq) continue;
          const pr = pair?.[u.key]?.[q.key], mu = (pr?.fMu ?? 0) * Math.max(0, Math.min(1, u.left / Math.max(1, u.total)));
          if (!(mu > 0)) continue;
          const value = Math.min(1, mu / Math.max(0.5, q.w)) * Math.max(1, q.points ?? 1);
          if (!best || value > best.value) best = { q, gq, nq, value };
        }
        if (best) { tgt = best.q; g = best.gq; need = best.nq; ok = true; alt = true; }
      }
      rec.charges.push({ unit: u.key, name: u.name, target: tgt.key, tname: tgt.name, need, roll, ok, ...(alt ? { planned: t.key } : {}) });
      if (!ok) continue;
      if (alt) f.fightTarget = tgt.key;
      // into engagement range: towards the target until the nearest bases are about half an inch apart
      const len = Math.hypot(tgt.x - u.x, tgt.y - u.y) || 1, step = Math.max(0, g - 0.5);
      const sp = freeSpot(u, u.x + (tgt.x - u.x) / len * step, u.y + (tgt.y - u.y) / len * step, bases(u.key), { engage: true, reach: 3 });
      if (sp && unitGap({ ...u, x: sp.x, y: sp.y }, tgt) <= ENGAGEMENT) { u.x = sp.x; u.y = sp.y; chargers.push(u); }
      else { u.x += (tgt.x - u.x) / len * Math.max(0, g - 1.5); u.y += (tgt.y - u.y) / len * Math.max(0, g - 1.5); chargers.push(u); }
    }

    // ---- (15.11) Heroic Intervention, Leap to Defend, at the end of my Charge phase: one unengaged unit of theirs within
    // 12" of a unit of mine that made a charge move charges it (2D6; a VEHICLE only if a CHARACTER / WALKER; not
    // battle-shocked). Like any charger, the intervening unit gains Fights First (the players alternate those, me first).
    const heroes = [];
    if (strats && sy.cp >= 1 && chargers.length) {
      let top = null;
      for (const e of st[Y]) {
        if (!e.melee || !heroicMay(e) || engagedWith(e, st[X]).length) continue;
        for (const u of chargers) {
          if (!st[X].includes(u)) continue;
          const g = gapOf(e, u);
          if (g > HEROIC_RANGE) continue;
          const need = Math.max(3, Math.ceil(g - 1e-9)), p = need <= 12 ? P2D6[need] : 0, pr = pair?.[e.key]?.[u.key];
          const mu = (pr?.fMu ?? 0) * Math.max(0, Math.min(1, e.left / Math.max(1, e.total)));
          if (!(p >= 0.27) || !(mu > 0)) continue;
          const value = p * Math.min(1, mu / Math.max(0.5, u.w)) * Math.max(1, u.points ?? 1);
          if (!top || value > top.value) top = { e, u, g, need, value };
        }
      }
      if (top) {
        sy.cp -= 1;
        const { e, u, g, need } = top, roll = d6(rnd) + d6(rnd), ok = roll >= need;
        rec.strats.push({ kind: 'heroic', side: Y, unit: e.key, target: u.key, need, roll, ok });
        if (ok) {
          const len = Math.hypot(u.x - e.x, u.y - e.y) || 1, step = Math.max(0, g - 0.5);
          const others = st[X].flatMap(q => abs(q).map(m => ({ ...m, foe: true })));
          const sp = freeSpot(e, e.x + (u.x - e.x) / len * step, e.y + (u.y - e.y) / len * step, others, { engage: true, reach: 3 });
          if (sp && gapOf({ ...e, x: sp.x, y: sp.y }, u) <= ENGAGEMENT) { e.x = sp.x; e.y = sp.y; } else { e.x += (u.x - e.x) / len * Math.max(0, g - 1.5); e.y += (u.y - e.y) / len * Math.max(0, g - 1.5); }
          heroes.push(e);
        }
      }
    }

    // ---- Fight phase (12): the chargers first (Fights First), then the players alternate
    const fought = new Set();
    // (12.03) eligible to fight: engaged, engaged at the start of the step, or charged (my chargers, their intervening unit)
    const eligible = new Set([...chargers, ...heroes].map(u => u.key));
    for (const Z of [X, Y]) for (const u of st[Z]) if (engagedWith(u, st[other(Z)]).length) eligible.add(u.key);
    const foeBases = (Z) => st[other(Z)].flatMap(q => abs(q).map(m => ({ ...m, foe: true })));
    // move a unit up to `reach` towards q until engaged with it (a pile-in / consolidation); true when it ends engaged
    const closeIn = (a, Z, q, reach) => {
      const g = gapOf(a, q);
      if (g <= ENGAGEMENT) return true;
      if (g > reach + ENGAGEMENT) return false;
      const len = Math.hypot(q.x - a.x, q.y - a.y) || 1, step = Math.min(reach, Math.max(0, g - 0.5));
      const sp = freeSpot(a, a.x + (q.x - a.x) / len * step, a.y + (q.y - a.y) / len * step, foeBases(Z), { engage: true, reach: 2 });
      if (!sp || gapOf({ ...a, x: sp.x, y: sp.y }, q) > ENGAGEMENT || Math.hypot(sp.x - a.x, sp.y - a.y) > reach + 0.75) return false;
      a.x = sp.x; a.y = sp.y;
      return true;
    };
    const overrunOf = (a, Z) => {
      if (!fight11 || !eligible.has(a.key) || engagedWith(a, st[other(Z)]).length) return null;
      let best = null;
      for (const q of st[other(Z)]) {
        if (gapOf(a, q) > 5) continue;
        const pr = pair?.[a.key]?.[q.key], mu = (pr?.fMu ?? 0) * Math.max(0, Math.min(1, a.left / Math.max(1, a.total)));
        if (!(mu > 0)) continue;
        const value = Math.min(1, mu / Math.max(0.5, q.w)) * Math.max(1, q.points ?? 1) + 1e-3 * mu;
        if (!best || value > best.value) best = { q, value };
      }
      return best?.q ?? null;
    };
    const fightOne = (a, Z) => {
      const foes = st[other(Z)];
      fought.add(a.key);
      if (!st[Z].includes(a) || !a.melee) return;
      // (12.05) an overrun fight: a unit selected to fight that is not engaged (its foe is gone) piles in up to 3"
      // towards an enemy unit within 5" and fights it
      let over = false;
      if (!engagedWith(a, foes).length) { const q = overrunOf(a, Z); if (!q || !closeIn(a, Z, q, 3)) return; over = true; }
      // a unit of the player whose turn it is fights the unit its plan sent it at, when that one is in engagement range
      // (the plan weighed that fight); else, and for the other player's units, the fight that removes most points
      const want = Z === X ? flags.get(a.key)?.fightTarget : null;
      let best = null;
      for (const t of engagedWith(a, foes)) {
        const pr = pair?.[a.key]?.[t.key];
        const mu = (pr?.fMu ?? 0) * Math.max(0, Math.min(1, a.left / Math.max(1, a.total)));
        if (!(mu > 0)) continue;
        const value = (t.key === want ? 1e9 : 0) + Math.min(1, mu / Math.max(0.5, t.w)) * Math.max(1, t.points ?? 1) + 1e-3 * mu;
        if (!best || value > best.value) best = { t, pr, mu, value };
      }
      if (!best) return;
      const dmg = sampleWounds(best.pr.fH, best.pr.fMu, best.pr.fSd, best.mu, rnd);
      hurt(best.t, dmg);
      rec.fights.push({ unit: a.key, name: a.name, side: Z, target: best.t.key, tname: best.t.name, dmg, dead: best.t.w <= 0, ...(over ? { overrun: true } : {}) });
      if (best.t.w <= 0) kill(Z, best.t, Z === X ? rec : recY);
    };
    // (the order a policy gives its fights - move.fight.order - is followed; without one: its chargers as they come, then by points)
    const rankOf = (u) => flags.get(u.key)?.fightRank ?? 99;
    // (12.03) Fights First units: the players alternate, the player whose turn it is first (my chargers; their intervening unit)
    const ffX = [...chargers].sort((a, b) => rankOf(a) - rankOf(b)), ffY = [...heroes];
    while (ffX.length || ffY.length) {
      if (ffX.length) fightOne(ffX.shift(), X);
      if (ffY.length) fightOne(ffY.shift(), Y);
    }
    // (12.04) the remaining combats start with the player who could not pick a Fights First unit when none was left: the
    // other player once my chargers have fought, the player whose turn it is when nobody charged
    const turnOrder = chargers.length || heroes.length ? [Y, X] : [X, Y];
    for (let guard = 0; guard < 80; guard++) {
      let any = false;
      for (const Z of turnOrder) {
        const el = st[Z].filter(u => !fought.has(u.key) && u.melee && (engagedWith(u, st[other(Z)]).length || overrunOf(u, Z)));
        if (!el.length) continue;
        fightOne(el.sort((a, b) => (Z === X ? rankOf(a) - rankOf(b) : 0) || (b.points ?? 0) - (a.points ?? 0))[0], Z); any = true;
      }
      if (!any) break;
    }
    // (12.06) consolidation, up to 3", for each unit that was eligible to fight (mine first): still engaged, it stays;
    // else into engagement with an enemy unit within 3" (one that has not fought yet fights now); else into range of an
    // objective within 3"
    if (fight11) for (const Z of [X, Y]) for (const a of [...st[Z]]) {
      if (!eligible.has(a.key) || !st[Z].includes(a) || engagedWith(a, st[other(Z)]).length) continue;
      const near = st[other(Z)].map(q => ({ q, g: gapOf(a, q) })).filter(x => x.g <= 3 + ENGAGEMENT).sort((x, y) => x.g - y.g);
      if (near.length) {
        if (closeIn(a, Z, near[0].q, 3)) {
          rec.consolidations.push({ unit: a.key, side: Z, into: near[0].q.key });
          for (const q of engagedWith(a, st[other(Z)])) if (!fought.has(q.key)) fightOne(q, other(Z));
        }
        continue;
      }
      const o = objs.map(o => ({ o, g: objectiveGap(a, o, pieces) })).filter(x => x.g > 0 && x.g <= 3).sort((x, y) => x.g - y.g)[0]?.o;
      if (!o) continue;
      const len = Math.hypot(o.x - a.x, o.y - a.y) || 1;
      for (const step of [3, 2, 1]) {
        const sp = freeSpot(a, a.x + (o.x - a.x) / len * step, a.y + (o.y - a.y) / len * step, foeBases(Z), { reach: 1 });
        if (sp && Math.hypot(sp.x - a.x, sp.y - a.y) <= 3.25 && objectiveGap({ ...a, x: sp.x, y: sp.y }, o, pieces) <= 0) { a.x = sp.x; a.y = sp.y; rec.consolidations.push({ unit: a.key, side: Z, onto: o.id }); break; }
      }
    }

    // ---- the end of the turn: the primary mission and the cards
    const c1 = control(st, objs, pieces);
    const h = holdings(objs, c1.owner, X), hOpp = holdings(objs, c1.owner, Y);
    const newly = h.ids.filter(id => c0.owner[id] !== X && !(objById[id].cls === 'home' && objById[id].side === X)).length;
    const lastRound = r === rounds;
    const fn = PRIMARY_FN[sx.mission];
    let gained = 0;
    const pctx = { fObj: 0.45, r, h, hOpp, hC: lastRound ? h : hC, hOppC: lastRound ? hOpp : hOppC, kills: rec.kills, lostPrev: sx.lostPrev, newly, pAct: 0.5, ms: sx.ms, rnd, enemyAlive: st[Y].length };
    if (fn) { const v = fn(pctx); gained += addPrimary(sx, r, (v.C ?? 0) + (v.EOT ?? 0)); if (lastTurn) gained += addPrimaryEnd(sx, END_OF_BATTLE[sx.mission]?.(pctx) ?? 0); }
    const off = PRIMARY_OFF_TURN[sy.mission];
    if (off) addPrimary(sy, r, off({ kills: recY.kills, enemyAlive: st[X].length, rnd }));
    const acting = new Set([...flags].filter(([, f]) => f.action).map(([k]) => k));
    const env = { st, own: c1.owner, objs, geo, facts };
    rec.cards = scoreCards(X, r, 'own', { ...env, h, kills: rec.kills, acting });
    const oppCards = scoreCards(Y, r, 'opp', { ...env, h: hOpp, kills: recY.kills, acting: new Set() });
    if (lastTurn) {
      // the end of the battle: the player who went first scores the end-of-battle part too, and the second player's "end of the opponent's turn" cards are looked at once more
      const fy = PRIMARY_FN[sy.mission];
      if (fy) addPrimaryEnd(sy, END_OF_BATTLE[sy.mission]?.({ r, h: hOpp, hOpp: h, hC: hOpp, hOppC: h, kills: [], lostPrev: 0, newly: 0, pAct: 0.5, ms: sy.ms, rnd, enemyAlive: st[X].length }) ?? 0);
      scoreCards(X, r, 'opp', { ...env, h, kills: [], acting: new Set() });
    }
    sy.lostPrev = rec.kills.length; sx.lostPrev = recY.kills.length;
    rec.lost = recY.kills; rec.oppCards = oppCards;
    rec.vp = { A: total('A'), B: total('B') }; rec.own = c1.owner; rec.primGain = gained;
    delete rec.onObj;
    if (log) { rec.table = { A: st.A.map(u => ({ key: u.key, x: u.x, y: u.y, left: u.left, w: u.w })), B: st.B.map(u => ({ key: u.key, x: u.x, y: u.y, left: u.left, w: u.w })) }; turns.push(rec); }
  };

  for (let r = 1; r <= rounds; r++) for (const [i, X] of [first, other(first)].entries()) playTurn(X, r, r === rounds && i === 1);
  const vp = { A: total('A'), B: total('B') };
  return { vp, winner: vp.A > vp.B ? 'A' : vp.B > vp.A ? 'B' : null, first, prim: { A: S.A.primTotal, B: S.B.primTotal }, sec: { A: S.A.secTotal, B: S.B.secTotal },
    left: { A: st.A.reduce((a, u) => a + (u.points ?? 0) * u.wFrac, 0), B: st.B.reduce((a, u) => a + (u.points ?? 0) * u.wFrac, 0) }, units: { A: st.A.length, B: st.B.length },
    scored: { A: S.A.scored, B: S.B.scored }, turns };
}
