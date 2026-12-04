// The coach: what every unit of mine should do this turn, chosen by what it is worth in victory points.
//
// The turn cards of 1.136-1.173 (nextturn.myTurn, playout.turnMoves) follow fixed rules: keep what I hold, take what
// I can, then shoot the best target. Played out with dice (arena.mjs) that advice is passive: an army that wins by
// charging sits on objectives and is shot off them. The coach weighs every action of every unit in the same
// currency, victory points over the rest of the game:
//   - an objective: what the PRIMARY MISSION really pays for it (forecast.PRIMARY_FN) - at the end of my turn, in
//     my next Command phase if I still control it after their turn (how much they can bring, how likely my holder
//     is destroyed), and what it takes from them in THEIR next Command phase, which is scored on the table as I
//     leave it; plus the cards in both hands that pay for control;
//   - a unit destroyed: its points for the turns still to come (PPV points to a victory point), the VP the mission
//     and my cards pay for a kill, the objective it holds;
//   - a unit of mine at risk: the same, seen from their side, times the chance they destroy it next turn;
//   - a charge: the chance of the roll (11.04) times what the fight does, less what fights back.
// Every unit gets the action worth most, one after the other (the one with most at stake first), then each is
// looked at again with the others fixed. The targets are then chosen for the positions the plan gives, pair by pair
// (nextturn.killPlan). No search of the opponent's replies: their next turn is in the risk and "keep" figures.
// Pure module (no DOM), unit-tested (tests/calc-coach.test.mjs); the arena plays it against the old advice.

import { turnThreats, killPlan, killChance, objectiveSwing, objectiveGap, engagedWith, moveCandidates, safeSpot, reachFacts, unitGap, ENGAGEMENT } from './nextturn.mjs';
import { towards } from './playout.mjs';
import { threatTo } from './sight.mjs';
import { ocInRange, unitFacts } from './planeval.mjs';
import { PRIMARY_FN, holdings } from './forecast.mjs';

const W = 44, H = 60;
const other = (X) => (X === 'A' ? 'B' : 'A');
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const share = (u) => (u.total > 0 && u.left != null ? clamp01(u.left / u.total) : 1);
const wshare = (u) => (u.wFrac != null ? clamp01(u.wFrac) : share(u));
const isVM = (u) => (u.keywords ?? []).some(k => /^(MONSTER|VEHICLE)$/i.test(k));

/** What the coach assumes; the arena is where these are tuned (tools/arena/run.mjs --p 'v2:{"ppv":40}'). */
export const COACH = {
  ppv: 32,            // points of a unit that count as one victory point over a whole game
  riskW: 0.8,         // how much of a unit's risk (their attacks shared out over what they can reach) is counted
  keepSure: 0.95,     // P(I still control an objective after their turn) when nothing of theirs can match my OC there
  keepPush: 0.7,      // ... when only an Advance, a charge or reserves can
  keepMove: 0.3,      // ... when a normal move of theirs can
  keepTied: 0.2,      // ... when they are level or ahead already (I do not control it now)
  chargeMin: 0.27,    // a charge is weighed from this chance of the roll (a 9 on 2D6)
  stage: 0.3,         // the share of an objective's worth counted for a move that only gets nearer to it
  kill: 0.45,         // an attack's worth: this share is the chance the target is destroyed, the rest the wounds it removes
  backW: 1,           // how much of what fights back at a unit of mine is counted against its charge
  wear: 0.6,          // a unit's risk: this share is the wounds it is expected to lose, the rest the chance it is destroyed
  counter: 0.5,       // what a unit of mine does to a unit of theirs that comes into combat with it, as a share of the same damage done in my own turn
  removal: 0.9,       // how much of a unit of theirs my attacks remove counts against what it does in their turn
  lock: 0.8,          // how much of a unit of theirs is out of their turn once I am in combat with it (it fights me, or Falls Back and does not shoot or charge)
  progress: 0.5,      // the share of a flip counted for OC that does not yet flip the objective
  deny5: 0.5,         // their round-5 Command part is scored at the end of their turn: my denial counts this much
};

const NOROLL = () => 0.99;
/** The primary mission's two parts for these holdings in battle round r: { C (Command phase), EOT (end of turn) }. Mission actions are not counted. */
export function primaryParts(mission, r, h, hOpp, { newly = 0, kills = 0, lostPrev = 0 } = {}) {
  const fn = PRIMARY_FN[mission];
  const generic = { C: r >= 2 ? 4 * h.nonHome + (h.home ? 1 : 0) : 0, EOT: 0 };
  if (!fn) return generic;
  try {
    const v = fn({ r, h, hOpp, hC: h, hOppC: hOpp, kills: Array.from({ length: kills }, () => ({ onObj: false })), lostPrev, newly, pAct: 0, ms: {}, rnd: NOROLL, fObj: 0, enemyAlive: 9, pos: null, rate: {}, ease: 1, units: 9, cardPlay: 1 });
    return { C: v.C ?? 0, EOT: v.EOT ?? 0 };
  } catch { return generic; }
}

/** The VP a kill pays at once, beyond the unit itself: the mission (a share: most pay for the first kill of a turn only) and my cards. */
function killVp(t, mission, hand, onObj) {
  let vp = 0;
  if (/^(Unstoppable Force|Meatgrinder|Destroyer's Wrath|Search and Scour|Vanguard Operation|Secure Asset)$/.test(mission ?? '')) vp += 1.5;
  else if (mission === 'Delaying Action') vp += 2;
  else if (mission === 'Purge and Secure' || mission === 'Locate and Deny' || mission === 'Extract Relic') vp += onObj ? 2 : 0.5;
  else if (mission === 'Reconnaissance Sweep') vp += 1;
  else if (mission === 'Punishment') vp += 1.5;
  for (const id of hand ?? []) {
    if (id === 'assassination' && (t.chars ?? 0) > 0) vp += 5;
    else if (id === 'bring-it-down' && (t.w10 ?? 0) > 0) vp += 5;
    else if (id === 'a-grievous-blow' && t.ss13) vp += 5;
    else if (id === 'no-prisoners') vp += 2;
    else if (id === 'overwhelming-force' && onObj) vp += 3;
  }
  return vp;
}

/**
 * Who attacks what, a target at a time (focus fire). For every target the attackers that hurt it most are added
 * until it is destroyed `enough` of the time, or nothing more reaches it; the target worth most for the attackers it
 * takes is attacked first, then the next with the attackers that are left. An attacker that is left over at the end
 * attacks what it hurts most. (nextturn.killPlan adds one attacker at a time for the most gained: a target that only
 * several units together can destroy never gets its first attacker there.)
 * hits: turnThreats rows [{ key, name, points, wounds, by: [{ key, name, part: { mu, v, p }, mu, shoot, charge, engaged }] }];
 * worth(t): what destroying it is worth. -> [{ key, name, points, p, by, value, mu (wounds removed on average), wounds }], best first
 */
export function focusPlan(hits, worth, { enough = 0.85, part = 0.3 } = {}) {
  const free = new Set(hits.flatMap(t => t.by.map(b => b.key)));
  const left = hits.filter(t => t.wounds > 0 && t.by.length), sent = new Map();
  const pOf = (t, list) => killChance(list.map(b => b.part), t.wounds);
  // what an attack is worth: the chance it destroys the target, and a share for the wounds it removes when it does not
  const valueOf = (t, list, p = pOf(t, list)) => { const w = worth(t); return p * w + part * (1 - p) * Math.min(1, list.reduce((a, b) => a + b.part.mu, 0) / t.wounds) * w; };
  while (free.size) {
    let top = null;
    for (const t of left) {
      if (sent.has(t.key)) continue;
      const cand = t.by.filter(b => free.has(b.key) && b.part.mu > 0).sort((a, b) => b.part.mu - a.part.mu);
      if (!cand.length) continue;
      const used = [];
      let p = 0;
      for (const b of cand) { used.push(b); p = pOf(t, used); if (p >= enough) break; }
      const value = valueOf(t, used, p), score = value / Math.sqrt(used.length);
      if (!top || score > top.score) top = { t, used, score, value };
    }
    if (!top || !(top.value > 1e-9)) break;
    sent.set(top.t.key, top.used);
    for (const b of top.used) free.delete(b.key);
  }
  for (const k of free) {
    let top = null;
    for (const t of left) { const b = t.by.find(x => x.key === k); if (b && b.part.mu > 0) { const g = valueOf(t, [...(sent.get(t.key) ?? []), b]) - (sent.has(t.key) ? valueOf(t, sent.get(t.key)) : 0); if (!top || g > top.g) top = { t, b, g }; } }
    if (top) { if (!sent.has(top.t.key)) sent.set(top.t.key, []); sent.get(top.t.key).push(top.b); }
  }
  return left.filter(t => sent.has(t.key)).map(t => { const by = sent.get(t.key), p = pOf(t, by); return { key: t.key, name: t.name, points: t.points, p, by, value: valueOf(t, by, p), mu: by.reduce((a, b) => a + b.part.mu, 0), wounds: t.wounds }; })
    .sort((a, b) => b.value - a.value);
}

/**
 * The shared picture of a turn: who stands on what, what control is worth, what a kill is worth.
 * c: as nextturn.myTurn, plus mission, theirMission, theirHand, theirTurnsLeft, theirRound, rounds, tempting.
 */
export function coachContext(c, params = {}) {
  const P = { ...COACH, ...params };
  const me = c.me, opp = other(me), pieces = c.geo?.pieces ?? [], objs = c.objs ?? [];
  const r = c.round ?? 1, rounds = c.rounds ?? 5;
  const theirTurnsLeft = c.theirTurnsLeft ?? Math.max(0, rounds - r), theirRound = c.theirRound ?? r;
  const myTurnsLeft = rounds - r;                                 // my turns after this one
  const ocNow = (u, o) => (u.shocked ? 0 : ocInRange(u, o, pieces));
  const theirOc = {}, myOcNow = {};
  for (const o of objs) { theirOc[o.id] = c.theirs.reduce((a, t) => a + ocNow(t, o), 0); myOcNow[o.id] = c.mine.reduce((a, u) => a + ocNow(u, o), 0); }
  const owner0 = Object.fromEntries(objs.map(o => [o.id, myOcNow[o.id] > theirOc[o.id] ? me : theirOc[o.id] > myOcNow[o.id] ? opp : null]));
  const isMyHome = (o) => o.cls === 'home' && o.side === me;
  // what they can bring to each objective in their next turn (nextturn.objectiveSwing, from my side)
  const danger = theirTurnsLeft > 0 ? objectiveSwing(c.mine, c.theirs, objs, pieces, { me, secured: c.secured ?? {}, round: theirRound, enemyZone: c.geo?.zones?.[me] ?? null }) : [];
  const dOf = new Map(danger.map(d => [d.id, d]));
  const memo = new Map();
  const H_ = (owner, X) => { const k = X + objs.map(o => owner[o.id] ?? '-').join(''); let h = memo.get(k); if (!h) { h = holdings(objs, owner, X); memo.set(k, h); } return h; };
  const pmemo = new Map();
  const parts = (mission, rr, owner, X, extra = {}) => { const k = `${mission}|${rr}|${X}|${objs.map(o => owner[o.id] ?? '-').join('')}|${extra.newly ?? 0}`; let v = pmemo.get(k); if (!v) { v = primaryParts(mission, rr, H_(owner, X), H_(owner, other(X)), extra); pmemo.set(k, v); } return v; };
  const hand = c.hand ?? [], theirHand = c.theirHand ?? [];
  const has = (id) => hand.includes(id), theyHave = (id) => theirHand.includes(id);
  /**
   * What a state of control at the end of my turn is worth to me, in VP: owner { id: side | null }, keep { id: P(I still
   * control it in my next Command phase) }.
   */
  const stateValue = (owner, keep) => {
    const hMe = H_(owner, me), hTh = H_(owner, opp);
    let v = 0;
    const newly = hMe.ids.filter(id => owner0[id] !== me && !isMyHome(objs.find(o => o.id === id))).length;
    v += parts(c.mission, r, owner, me, { newly }).EOT;
    if (r >= rounds) v += parts(c.mission, r, owner, me).C;                      // round 5: the Command part is scored at the end of the turn
    else {
      const full = parts(c.mission, r + 1, owner, me).C;
      for (const id of hMe.ids) v += (keep[id] ?? 0.5) * (full - parts(c.mission, r + 1, { ...owner, [id]: null }, me).C);
    }
    if (theirTurnsLeft > 0) v -= parts(c.theirMission ?? c.mission, theirRound, owner, opp).C * (theirRound >= rounds ? P.deny5 : 1);
    // the cards that pay for control: mine at the end of this turn, theirs "at the end of the opponent's turn" (now)
    if (has('secure-no-mans-land') && hMe.nml >= 2) v += 5;
    if (has('forward-position')) { const exps = objs.filter(o => o.cls === 'exp'); if (hMe.oppHome || (exps.length >= 2 && exps.every(o => owner[o.id] === me))) v += 5; }
    if (has('a-tempting-target') && c.tempting && owner[c.tempting] === me) v += 5;
    if (has('burden-of-trust')) v += Math.min(5, 2 * hMe.ids.reduce((a, id) => a + (keep[id] ?? 0.5), 0));
    if (has('defend-stronghold') && theirRound >= 2 && hMe.home) v += 4 * (keep[objs.find(isMyHome)?.id] ?? 0.5);
    if (theyHave('burden-of-trust')) v -= Math.min(5, 2 * hTh.total);
    if (theyHave('defend-stronghold') && r >= 2 && hTh.home) v -= 4;
    return v;
  };
  /** P(I still control it after their turn) with `oc` of mine on it, the unit that holds it destroyed with chance `risk`. */
  const keepOf = (o, oc, risk = 0) => {
    if (!(theirTurnsLeft > 0)) return 1;
    const d = dOf.get(o.id);
    if (!d) return P.keepSure;
    if (!(oc > theirOc[o.id])) return 0;
    const base = oc > d.maxAll ? P.keepSure : oc > d.max ? P.keepPush : oc > d.theirs ? P.keepMove : P.keepTied;
    return base * (1 - 0.8 * clamp01(risk));
  };
  const onObjT = new Map(c.theirs.map(t => [t.key, objs.filter(o => ocNow(t, o) > 0)]));
  const decayT = Math.min(1, (theirTurnsLeft + 0.35) / 3.5), decayM = Math.min(1, (myTurnsLeft + 0.35) / 3.5);
  /** What destroying a unit of theirs is worth (VP), the objective it holds apart. */
  const killValue = (t) => (t.points ?? 0) * wshare(t) ** 0.5 / P.ppv * decayT + killVp(t, c.mission, hand, (onObjT.get(t.key) ?? []).length > 0);
  /** What losing a unit of mine costs (VP). */
  const lossValue = (u) => (u.points ?? 0) * wshare(u) ** 0.5 / P.ppv * decayM + killVp(u, c.theirMission ?? c.mission, theirHand, objs.some(o => ocNow(u, o) > 0));
  return { P, me, opp, pieces, objs, r, rounds, theirTurnsLeft, theirRound, myTurnsLeft, theirOc, myOcNow, owner0, danger, dOf, stateValue, keepOf, killValue, lossValue, onObjT, isMyHome, hand, theirHand };
}

/**
 * The plan of a turn.
 * -> { moves: [{ unit, name, kind: 'hold' | 'take' | 'advance' | 'charge' | 'shoot' | 'stay' | 'fight' | 'wait', label, x, y, dist, obj, target,
 *               adv, action, chargeP, why: [text], value, alt: [{ label, value }] }] (in the army's order; playout.turnMoves' shape),
 *      targets: Map(unitKey -> targetKey), kills (nextturn.killPlan), value (what the plan is worth, VP), ctx }
 */
export function coachPlan(c, params = {}) {
  const K = coachContext(c, params), { P, me, pieces, objs } = K;
  const mine = c.mine, theirs = c.theirs, pair = c.pair;
  const byT = new Map(theirs.map(t => [t.key, t]));
  const swing = objectiveSwing(theirs, mine, objs, pieces, { me: K.opp, secured: c.secured ?? {}, round: K.r, enemyZone: c.geo?.zones?.[K.opp] ?? null });
  const cands0 = moveCandidates(mine, swing, pieces, { max: Infinity });
  const objOf = new Map(objs.map(o => [o.id, o]));
  const onObjs = (u, x, y) => { const m = { ...u, x, y }; return objs.filter(o => objectiveGap(m, o, pieces) <= 0); };
  // what they can do to a unit of mine standing at (x, y): the row of nextturn.turnThreats (who reaches it, with what)
  const tcache = new Map();
  const NOROW = { focus: 0, wounds: 0, by: [] };
  const rowAt = (u, x, y, skip = null) => {
    if (!(K.theirTurnsLeft > 0)) return NOROW;
    const k = `${u.key}|${x.toFixed(1)}|${y.toFixed(1)}|${skip ?? ''}`;
    if (!tcache.has(k)) tcache.set(k, turnThreats([{ ...u, x, y }], skip ? theirs.filter(t => t.key !== skip) : theirs, pair, { pieces })[0] ?? NOROW);
    return tcache.get(k);
  };
  const at1 = (u, x, y, skip = null) => [{ row: rowAt(u, x, y, skip), w: 1 }];
  // what a unit of theirs on an objective is worth beyond itself: the objective, by how much of their OC there it is
  const objWorth = {};
  for (const o of objs) {
    const mineIt = { ...K.owner0, [o.id]: me }, theirIt = { ...K.owner0, [o.id]: K.opp };
    const keep = Object.fromEntries(objs.map(q => [q.id, 0.6]));
    objWorth[o.id] = Math.max(0, K.stateValue(mineIt, keep) - K.stateValue(theirIt, keep));
  }
  const holderWorth = (t) => (K.onObjT.get(t.key) ?? []).reduce((a, o) => a + (K.owner0[o.id] === K.opp ? 0.5 * objWorth[o.id] * Math.min(1, (t.oc ?? 0) / Math.max(1, K.theirOc[o.id])) : 0), 0);
  const worthOf = new Map(theirs.map(t => [t.key, K.killValue(t) + holderWorth(t)]));
  const lossOf = new Map(mine.map(u => [u.key, K.lossValue(u)]));
  const unitOf = new Map(mine.map(u => [u.key, u]));
  // what an attack on a target is worth: the chance it is destroyed, and a share for the wounds removed when it is not
  const dealt = (parts, W) => { const mu = parts.reduce((a, x) => a + x.mu, 0), frac = Math.min(1, mu / Math.max(0.5, W)), pk = parts.length ? killChance(parts, W) : 0; return { frac, pk, v: (1 - P.kill) * frac + P.kill * pk }; };
  /** The targets a unit can shoot from (x, y), the best few: [{ t, part: { mu, v, p }, W }]. */
  const shotsFrom = (u, x, y, dist, only = null) => {
    if (!(u.ranges ?? []).length) return [];
    const fz = { ...u, x, y, move: 0, moveLeft: 0, shootMove: 0, movedFar: dist > 3, noCharge: true };
    const out = [];
    for (const row of turnThreats(only ? theirs.filter(t => t.key === only) : theirs, [fz], pair, { pieces })) {
      const sp = row.by[0]?.sp;
      if (!row.by[0]?.shoot?.now || !sp || !(sp.mu > 0) || !(row.wounds > 0)) continue;
      const t = byT.get(row.key);
      if (engagedWith(t, mine.filter(q => q.key !== u.key)).length && !isVM(t)) continue;       // (04.02) an engaged unit is no target
      out.push({ t: t.key, part: sp, W: row.wounds, v: dealt([sp], row.wounds).v * worthOf.get(t.key) });
    }
    return out.sort((p, q) => q.v - p.v).slice(0, 4);
  };

  // ---- what each unit could do
  // an option: { id, kind, x, y, dist, objs (the objectives its OC counts on), p (the chance it gets there), shots: [{ t, part, W }]
  // (what it can shoot from there), melee: { t, p (the chance it gets into the fight), part (what it does there), W, first (it
  // charged: it fights first), back (the wounds the target removes from it at full strength), Wu } | null, threat: [{ row, w }]
  // (what reaches it in their turn), fixed (VP of its own) }
  const options = new Map();
  for (const u of mine) {
    const M = u.move ?? 6, list = [], eng = engagedWith(u, theirs);
    const add = (o) => { o.objs = (o.objs ?? onObjs(u, o.ex ?? o.x, o.ey ?? o.y).map(q => q.id)); list.push(o); };
    const meleeOn = (t, p, first) => {
      const pr = pair?.[u.key]?.[t.key], bk = pair?.[t.key]?.[u.key];
      if (!((pr?.fMu ?? 0) > 0)) return null;
      const Wt = (pr.W ?? 1) * wshare(t), Wu = (bk?.W ?? 1) * wshare(u), mu = pr.fMu * share(u);
      return { t: t.key, p, first, W: Wt, Wu, part: { mu, v: ((pr.fSd ?? 0) * share(u)) ** 2, p: share(u) >= 1 && wshare(t) >= 1 ? pr.fight : undefined }, back: (bk?.fMu ?? 0) * share(t), backSd: (bk?.fSd ?? 0) * share(t) };
    };
    if (eng.length) {
      // it is fighting: stay in the fight (against the unit it does most to), or Fall Back (no shooting or charge after, 09.07)
      let best = null;
      for (const t of eng) { const m = meleeOn(t, 1, false); if (m) { const v = dealt([m.part], m.W).v * worthOf.get(t.key); if (!best || v > best.v) best = { v, m, t }; } }
      add({ id: 'fight', kind: 'fight', x: u.x, y: u.y, dist: 0, target: best?.t.key ?? eng[0].key, label: (best?.t ?? eng[0]).name, melee: best?.m ?? null, locks: eng.map(t => t.key), threat: at1(u, u.x, u.y), why: ['stays in the fight'] });
      for (const o of swing) {
        if (!o.movers.some(m => m.key === u.key && m.via === 'fallback')) continue;
        const cd = moveCandidates([u], [{ ...o, movers: [{ key: u.key, via: 'move' }] }], pieces, { max: 1 })[0];
        if (cd) add({ id: `fb:${o.id}`, kind: 'take', obj: o.id, label: o.label, x: cd.x, y: cd.y, dist: cd.dist, fallback: true, threat: at1(u, cd.x, cd.y), why: ['Falls Back onto it: no shooting or charge after'] });
      }
      options.set(u.key, list); continue;
    }
    const here = shotsFrom(u, u.x, u.y, 0);
    add({ id: 'stay', kind: 'stay', x: u.x, y: u.y, dist: 0, shots: here, threat: at1(u, u.x, u.y), why: [] });
    for (const cd of cands0) {
      if (cd.unit !== u.key || cd.kind !== 'obj') continue;
      add({ id: `obj:${cd.obj}`, kind: 'take', obj: cd.obj, label: cd.label, x: cd.x, y: cd.y, dist: cd.dist, shots: shotsFrom(u, cd.x, cd.y, cd.dist), threat: at1(u, cd.x, cd.y), why: [] });
    }
    for (const o of objs) {
      const g = objectiveGap(u, o, pieces);
      if (g <= 0 || !((u.oc ?? 0) > 0) || list.some(x => x.obj === o.id)) continue;
      const need = g + 0.75 - M;
      if (need <= 6) {
        // an Advance gets there on a roll (10.05): no charge after, only ASSAULT weapons shoot
        const pa = clamp01((7 - Math.max(1, Math.ceil(need - 1e-9))) / 6), tw = towards(u, o.x, o.y, g + 0.75, pieces);
        add({ id: `adv:${o.id}`, kind: 'advance', obj: o.id, label: o.label, x: tw.x, y: tw.y, dist: tw.dist, adv: true, p: pa, objs: [o.id], threat: at1(u, tw.x, tw.y), why: [`an Advance gets there on a ${Math.max(1, Math.ceil(need - 1e-9))}+`] });
      }
      // nearer to it for a later turn: a normal move (it still shoots), or an Advance when it has nothing to shoot
      const tw = towards(u, o.x, o.y, Math.min(M, g + 0.75), pieces);
      if (tw.dist > 0.5) add({ id: `go:${o.id}`, kind: 'advance', stage: o.id, left: Math.max(0, g - tw.dist), label: o.label, x: tw.x, y: tw.y, dist: tw.dist, objs: [], shots: shotsFrom(u, tw.x, tw.y, tw.dist), threat: at1(u, tw.x, tw.y), why: [] });
      if (need > 6 && !here.some(x => x.v > 0.3)) { const rn = towards(u, o.x, o.y, M + 3.5, pieces); add({ id: `run:${o.id}`, kind: 'advance', stage: o.id, left: Math.max(0, g - rn.dist), label: o.label, x: rn.x, y: rn.y, dist: rn.dist, adv: true, objs: [], threat: at1(u, rn.x, rn.y), why: [] }); }
    }
    if (u.melee) for (const t of theirs) {
      const th = threatTo(u, t, { move: M, ranges: [], melee: true });
      if (th.engaged || !((th.charge ?? 0) >= P.chargeMin)) continue;
      const m = meleeOn(t, th.charge, true);
      if (!m) continue;
      // the move part (up to its Move, short of engagement range), where the charge ends, and what it can shoot on the way in
      const mv = towards(u, t.x, t.y, Math.min(M, Math.max(0, th.gap - 2.4)), pieces), end = towards(u, t.x, t.y, Math.max(0, th.gap - 0.5), pieces);
      const d1 = dealt([m.part], m.W);
      // what it is exposed to after: where the charge ends if the roll comes off - the others of theirs in reach, and what is
      // left of the target, which fights on in their turn - else where the move ended
      const rowIn = rowAt(u, end.x, end.y, t.key), stays = m.back * (1 - d1.frac) * (1 - d1.pk);
      const inRow = stays > 0.05 ? { ...rowIn, wounds: rowIn.wounds || m.Wu, by: [...rowIn.by, { key: t.key, name: t.name, engaged: true, mu: stays, p: 0, part: { mu: stays, v: (m.backSd * (1 - d1.frac)) ** 2 } }] } : rowIn;
      add({ id: `chg:${t.key}`, kind: 'charge', target: t.key, label: t.name, x: end.x, y: end.y, mx: mv.x, my: mv.y, ex: end.x, ey: end.y, dist: end.dist, p: th.charge, chargeP: th.charge, melee: m, shots: shotsFrom(u, mv.x, mv.y, mv.dist),
        threat: [{ row: inRow, w: th.charge }, { row: rowAt(u, mv.x, mv.y), w: 1 - th.charge }], why: [] });
    }
    // a step into range of something it cannot shoot from here
    if ((u.ranges ?? []).length && !here.length) {
      const reach = Math.max(...u.ranges);
      for (const t of theirs) {
        const g = unitGap(u, t), want = g - Math.max(1, reach - 1);
        if (!(want > 0) || want > M) continue;
        const tw = towards(u, t.x, t.y, want, pieces), sh = shotsFrom(u, tw.x, tw.y, tw.dist);
        if (sh.length) add({ id: `sht:${t.key}`, kind: 'shoot', label: t.name, x: tw.x, y: tw.y, dist: tw.dist, shots: sh, threat: at1(u, tw.x, tw.y), why: [] });
      }
    }
    // out of their reach, when where it stands is dangerous
    const stayOpt = list[0], hereRisk = stayOpt.threat[0].row.focus ?? 0;
    if (hereRisk >= 0.25) {
      const keepObj = stayOpt.objs.length ? objOf.get(stayOpt.objs[0]) : null;
      for (const ko of keepObj ? [keepObj, null] : [null]) {
        const sp = safeSpot(u, theirs, pair, pieces, ko);
        if (sp) add({ id: ko ? 'safe+obj' : 'safe', kind: 'advance', label: ko ? `out of reach, still on ${ko.label}` : 'out of their reach', x: sp.x, y: sp.y, dist: sp.dist, shots: shotsFrom(u, sp.x, sp.y, sp.dist), threat: at1(u, sp.x, sp.y), why: [`${Math.round(sp.here * 100)}% destroyed where it stands if everything in reach attacks it, ${Math.round(sp.risk * 100)}% there`] });
      }
    }
    options.set(u.key, list);
  }

  // ---- what a whole plan is worth
  let chosen = new Map();
  /**
   * My attacks, target by target: the units that shoot it (each shooter at the target where it adds most), then the units that
   * fight it. Several units on one target are counted together - what only two units can destroy is worth sending both -
   * and what is left of it fights back at the unit of mine it costs most.
   * -> { total (VP), rem: Map(target -> the share of its strength left for their turn), shot: Map(unit -> target), on: Map(target -> { frac, pk, by }) }
   */
  const attacks = () => {
    const T = new Map();
    const get = (tk, W) => { let x = T.get(tk); if (!x) { x = { W, parts: [], fights: [], by: [] }; T.set(tk, x); } return x; };
    for (const [k, o] of chosen) if (o.melee) { const x = get(o.melee.t, o.melee.W), m = o.melee; x.fights.push({ k, m }); x.by.push(k);
      x.parts.push(m.p >= 0.999 ? m.part : { mu: m.p * m.part.mu, v: m.p * (m.part.v ?? 0) + m.p * (1 - m.p) * m.part.mu ** 2, p: m.part.p == null ? undefined : m.p * m.part.p }); }
    const shot = new Map();
    for (const [k, o] of chosen) {
      if (!o.shots?.length) continue;
      let top = null;
      for (const sh of o.shots) {
        const x = T.get(sh.t), w = worthOf.get(sh.t);
        const g = x ? (dealt([...x.parts, sh.part], x.W).v - dealt(x.parts, x.W).v) * w : sh.v;
        if (!top || g > top.g + 1e-9) top = { sh, g };
      }
      const x = get(top.sh.t, top.sh.W); x.parts.push(top.sh.part); x.by.push(k); shot.set(k, top.sh.t);
    }
    let total = 0;
    const rem = new Map(), on = new Map();
    for (const [tk, x] of T) {
      const d = dealt(x.parts, x.W);
      total += d.v * worthOf.get(tk);
      rem.set(tk, 1 - P.removal * d.frac);
      on.set(tk, { frac: d.frac, pk: d.pk, by: x.by });
      if (!x.fights.length) continue;
      // what is left of it fights back (12.04): after my chargers, or blow for blow in a fight that was on already
      const pIn = 1 - x.fights.reduce((a, f) => a * (1 - f.m.p), 1), first = x.fights.some(f => f.m.first);
      let cost = 0;
      for (const f of x.fights) cost = Math.max(cost, f.m.p * Math.min(1, f.m.back * (1 - (first ? 1 : 0.5) * d.frac) / Math.max(0.5, f.m.Wu)) * lossOf.get(f.k));
      total -= P.backW * pIn * (1 - d.pk) * cost / Math.max(1e-9, Math.max(...x.fights.map(f => f.m.p)));
    }
    return { total, rem, shot, on };
  };
  // The risk of a unit of mine: the chance it is destroyed when they attack as they would - their units on the
  // targets worth most to them, several on one where it takes several (not "everything in reach attacks it", which
  // counts each of their units against every unit of mine at once).
  const risks = (rem) => {
    // what my own turn takes away from theirs: a unit of theirs I destroy does not attack (the share of it my attacks
    // remove), and one I am in combat with fights what it is in combat with - a unit that Falls Back does not shoot or charge (09.07)
    const lock = new Map();
    for (const [, o] of chosen) {
      if (o.kind === 'charge') lock.set(o.target, 1 - (1 - (lock.get(o.target) ?? 0)) * (1 - P.lock * (o.p ?? 0)));
      for (const tk of o.locks ?? []) lock.set(tk, Math.max(lock.get(tk) ?? 0, P.lock));
    }
    const free = (o, b) => ((o.kind === 'charge' && o.target === b.key) ? 1 : (rem.get(b.key) ?? 1) * (o.locks?.includes(b.key) ? 1 : 1 - (lock.get(b.key) ?? 0)));
    // their turn as they would play it: the targets worth most to them first, with what it takes (focusPlan)
    const rows = [];
    for (const [k, o] of chosen) {
      const th = o.threat.length > 1 && (o.p ?? 0) < 0.5 ? o.threat[1] : o.threat[0];
      if (!th.row.by.length || !(th.row.wounds > 0)) continue;
      const by = [];
      for (const b of th.row.by) { const sc = free(o, b); if (sc * b.part.mu > 1e-6) by.push({ key: b.key, melee: b.engaged ? 1 : (b.charge ?? 0), part: sc > 0.98 ? b.part : { mu: b.part.mu * sc, v: (b.part.v ?? 0) * sc + sc * (1 - sc) * b.part.mu ** 2 } }); }
      if (by.length) rows.push({ key: k, wounds: th.row.wounds, by });
    }
    // what a unit of mine loses: the chance it is destroyed, and a share for the wounds it loses when it is not (as my own
    // attacks on their units are counted: a unit worn down to half is half the unit)
    const out = new Map();
    let counter = 0;
    for (const x of focusPlan(rows, (t) => lossOf.get(t.key))) {
      const loss = clamp01((1 - P.wear) * x.p + P.wear * Math.min(1, x.mu / Math.max(0.5, x.wounds)));
      out.set(x.key, loss);
      // a unit of theirs that comes into combat with mine is fought back by what is left of mine (12.04)
      const u = unitOf.get(x.key);
      if (u.melee) for (const b of x.by) {
        if (!(b.melee > 0)) continue;
        const t = byT.get(b.key), pr = pair?.[u.key]?.[b.key];
        if (!t || !((pr?.fMu ?? 0) > 0)) continue;
        counter += b.melee * (rem.get(b.key) ?? 1) * Math.min(1, pr.fMu * share(u) * (1 - loss) / Math.max(0.5, (pr.W ?? 1) * wshare(t))) * worthOf.get(b.key);
      }
    }
    out.counter = counter;
    return out;
  };
  const ocPlan = (rk) => {
    const oc = Object.fromEntries(objs.map(o => [o.id, 0])), risk = Object.fromEntries(objs.map(o => [o.id, 0])), top = Object.fromEntries(objs.map(o => [o.id, 0]));
    for (const [k, o] of chosen) {
      const u = unitOf.get(k);
      if (u.shocked) continue;
      for (const id of o.objs) { const v = (u.oc ?? 0) * (o.p ?? 1); oc[id] += v; if (v > top[id]) { top[id] = v; risk[id] = rk.get(k) ?? 0; } }
    }
    return { oc, risk };
  };
  const staged = new Map();           // objective -> how many units are already walking towards it
  // what a move that only gets nearer to an objective is worth: a share of the objective, less the further it still is and the more of mine go there
  const own = (u, o) => {
    let v = o.fixed ?? 0;
    if (o.stage) {
      const ob = objOf.get(o.stage), turns = Math.max(1, Math.ceil(o.left / Math.max(1, u.move ?? 6)));
      if (turns <= K.myTurnsLeft && (u.oc ?? 0) > 0) v += P.stage * objWorth[o.stage] * (K.owner0[ob.id] === me ? 0.3 : 1) / turns / (1 + (staged.get(o.stage) ?? 0));
    }
    return v;
  };
  const valueOfState = () => {
    const att = attacks(), rk = risks(att.rem), { oc, risk } = ocPlan(rk);
    const owner = {}, keep = {};
    let prog = 0, loss = 0;
    for (const o of objs) {
      const th = K.theirOc[o.id];
      owner[o.id] = oc[o.id] > th ? me : th > oc[o.id] ? K.opp : null;
      keep[o.id] = K.keepOf(o, oc[o.id], risk[o.id]);
      // OC that does not flip it yet still counts for something (a second unit completes it)
      if (owner[o.id] !== me && oc[o.id] > 0 && th > 0) prog += P.progress * objWorth[o.id] * Math.min(1, oc[o.id] / (th + 1));
    }
    for (const [k, r] of rk) loss += r * lossOf.get(k);
    return K.stateValue(owner, keep) + prog + att.total - P.riskW * loss + P.counter * (rk.counter ?? 0);
  };

  // ---- choose: from a starting plan, the unit that gains most by doing something else changes first; then each unit is
  // looked at again with the others fixed. Twice: from "everybody stays" and from "everybody attacks what it can" (what
  // only several units together can do is not found one unit at a time), and the better plan is kept.
  const order = [...mine].sort((a, b) => (b.points ?? 0) - (a.points ?? 0));
  const pick = (u) => {
    const before = chosen.get(u.key), bs = before?.stage;
    if (bs) staged.set(bs, Math.max(0, (staged.get(bs) ?? 0) - 1));
    let best = null;
    const scored = [];
    for (const o of options.get(u.key)) {
      chosen.set(u.key, o);
      const v = own(u, o) + valueOfState();
      scored.push({ o, v });
      if (!best || v > best.v + 1e-9) best = { o, v };
    }
    chosen.set(u.key, before);
    if (bs) staged.set(bs, (staged.get(bs) ?? 0) + 1);
    return { best, scored };
  };
  const setTo = (u, o) => {
    const cur = chosen.get(u.key);
    if (cur?.stage) staged.set(cur.stage, Math.max(0, (staged.get(cur.stage) ?? 0) - 1));
    chosen.set(u.key, o);
    if (o.stage) staged.set(o.stage, (staged.get(o.stage) ?? 0) + 1);
  };
  const totalOf = () => valueOfState() + mine.reduce((a, u) => a + own(u, chosen.get(u.key)), 0);
  const solve = (init) => {
    chosen = new Map(); staged.clear();
    for (const u of mine) chosen.set(u.key, init(u));
    const fixed = new Set();
    for (let n = 0; n < mine.length; n++) {
      let top = null;
      for (const u of order) {
        if (fixed.has(u.key)) continue;
        const { best, scored } = pick(u);
        const gain = best.v - scored.find(x => x.o === chosen.get(u.key)).v;
        if (!top || gain > top.gain + 1e-9) top = { u, best, gain };
      }
      if (!top) break;
      setTo(top.u, top.best.o); fixed.add(top.u.key);
    }
    const detail = new Map();
    for (let pass = 0; pass < 2; pass++) for (const u of order) { const { best, scored } = pick(u); setTo(u, best.o); detail.set(u.key, scored); }
    return { chosen: new Map(chosen), staged: new Map(staged), detail, total: totalOf() };
  };
  const eager = (u) => {
    let top = null;
    for (const o of options.get(u.key)) { const v = o.melee ? o.melee.p * dealt([o.melee.part], o.melee.W).v * worthOf.get(o.melee.t) : 0; if (v > (top?.v ?? 0.05)) top = { o, v }; }
    return top?.o ?? options.get(u.key)[0];
  };
  const runs = [solve((u) => options.get(u.key)[0])];
  if (mine.some(u => eager(u) !== options.get(u.key)[0])) runs.push(solve(eager));
  const bestRun = runs.reduce((a, r) => (r.total > a.total + 1e-9 ? r : a));
  chosen = bestRun.chosen; staged.clear(); for (const [k, v] of bestRun.staged) staged.set(k, v);
  const detail = bestRun.detail;

  // ---- the targets, for the positions the plan gives
  const { kills, targets } = coachTargets({ ...c, mine: mine.map(u => {
    const o = chosen.get(u.key);
    return { ...u, x: o.mx ?? o.x, y: o.my ?? o.y, move: 0, moveLeft: 0, shootMove: 0, movedFar: o.dist > 3, noShoot: !!(o.fallback || (o.adv && !(u.assaultRanges?.length))), noCharge: o.kind !== 'charge', chargeOnly: o.kind === 'charge' ? new Set([o.target]) : null };
  }) }, params, K);

  const att = attacks(), rkEnd = risks(att.rem), { oc } = ocPlan(rkEnd);
  const moves = mine.map(u => {
    const o = chosen.get(u.key), sc = detail.get(u.key) ?? [];
    const mineV = sc.find(x => x.o === o)?.v ?? 0;
    const alt = sc.filter(x => x.o !== o).sort((a, b) => b.v - a.v).slice(0, 2).map(x => ({ id: x.o.id, kind: x.o.kind, label: x.o.label ?? '', value: x.v - mineV }));
    const why = [...(o.why ?? [])];
    if (o.melee) {
      const j = att.on.get(o.melee.t), d1 = dealt([o.melee.part], o.melee.W), others = (j?.by ?? []).filter(k => k !== u.key).length;
      const backShare = (1 - d1.pk) * Math.min(1, o.melee.back * (1 - (o.melee.first ? 1 : 0.5) * d1.frac) / Math.max(0.5, o.melee.Wu));
      why.push(`${o.kind === 'charge' ? `charge ${Math.round(o.melee.p * 100)}%: ` : ''}${Math.round(d1.pk * 100)}% destroyed in the fight on its own${others && j ? `, ${Math.round(j.pk * 100)}% with the ${others} other${others > 1 ? 's' : ''} on it` : ''}${backShare > 0.15 ? `; about ${Math.round(backShare * 100)}% of it lost to what fights back` : ''}`);
    }
    const holds = o.objs.map(id => objOf.get(id)).filter(Boolean);
    for (const ob of holds) {
      const th = K.theirOc[ob.id], d = K.dOf.get(ob.id);
      why.push(`${ob.label}: ${Math.round(oc[ob.id])} OC against ${Math.round(th)}${d && d.max > th ? `; they can bring ${Math.round(d.max)}` : ''}`);
    }
    const kind = o.kind === 'stay' ? (holds.length ? 'hold' : 'stay') : o.kind;
    return { unit: u.key, name: u.name, kind, label: o.label ?? holds[0]?.label ?? '', x: o.x, y: o.y, dist: o.dist ?? 0, ...(o.obj ? { obj: o.obj } : holds[0] && kind === 'hold' ? { obj: holds[0].id } : {}),
      ...(o.target ? { target: o.target } : {}), ...(o.adv ? { adv: true } : {}), ...(o.chargeP != null ? { chargeP: o.chargeP } : {}), ...(o.fallback ? { fallback: true } : {}), ...(o.mx != null ? { mx: o.mx, my: o.my } : {}),
      holds: holds.map(h => h.id), risk: rkEnd.get(u.key) ?? 0, value: mineV - (sc[0]?.v ?? mineV), why, alt, shoot: targets.get(u.key) ?? null };
  });
  return { moves, targets, kills, value: totalOf(), ctx: K, on: att.on };
}

/**
 * Who shoots (and charges) what from where the units stand: nextturn.killPlan with the coach's worth of each kill.
 * c.mine: the units as they stand after their moves (moveLeft 0; noShoot / noCharge / chargeOnly as the turn left them).
 * -> { kills, targets: Map(unitKey -> targetKey) }
 */
export function coachTargets(c, params = {}, K = coachContext(c, params)) {
  const pieces = K.pieces, theirs = c.theirs;
  const hits = turnThreats(theirs, c.mine, c.pair, { pieces });
  for (const row of hits) row.by = row.by.filter(b => (b.shoot?.now && b.sp) || b.charge > 0 || b.engaged);
  // (04.02) a unit engaged with other units of mine is no target for shooting, a MONSTER / VEHICLE excepted
  for (const row of hits) {
    const t = theirs.find(q => q.key === row.key), locked = t ? engagedWith(t, c.mine) : [];
    if (locked.length && !isVM(t)) row.by = row.by.filter(b => b.engaged || b.charge > 0 || locked.some(q => q.key === b.key));
  }
  const myOc = Object.fromEntries(K.objs.map(o => [o.id, c.mine.reduce((a, u) => a + (u.shocked ? 0 : ocInRange(u, o, pieces)), 0)]));
  const bonus = {}, why = {}, halfWorth = {};
  for (const t of theirs) {
    let vp = K.killValue(t) - (t.points ?? 0) * wshare(t) ** 0.5 / K.P.ppv * Math.min(1, (K.theirTurnsLeft + 0.35) / 3.5);      // the VP part (killPlan counts the points itself)
    for (const o of K.onObjT.get(t.key) ?? []) {
      const th = K.theirOc[o.id], mineOc = myOc[o.id], left = th - (t.shocked ? 0 : ocInRange(t, o, pieces));
      const owner = { ...K.owner0 }, keep = Object.fromEntries(K.objs.map(q => [q.id, 0.6]));
      const now = mineOc > th ? K.me : th > mineOc ? K.opp : null, then = mineOc > left ? K.me : left > mineOc ? K.opp : null;
      const dv = K.stateValue({ ...owner, [o.id]: then }, keep) - K.stateValue({ ...owner, [o.id]: now }, keep);
      if (dv > 0) { vp += dv; (why[t.key] ??= []).push(`holds ${o.label}`); }
      if (!t.shocked) halfWorth[t.key] = (halfWorth[t.key] ?? 0) + Math.max(0, dv) * K.P.ppv;
    }
    bonus[t.key] = vp * K.P.ppv;
  }
  const pf = Math.max(0.02, Math.min(1, (K.theirTurnsLeft + 0.35) / 3.5));
  const kills = focusPlan(hits, (t) => Math.max(1, t.points ?? 1) * pf + (bonus[t.key] ?? 0)).map(k => ({ ...k, why: why[k.key] ?? [],
    by: k.by.map(b => ({ key: b.key, name: b.name, shoot: b.shoot, charge: b.charge, engaged: b.engaged, mu: b.mu })) }));
  const targets = new Map();
  for (const k of kills) for (const b of k.by) if (b.shoot) targets.set(b.key, k.key);
  return { kills, targets };
}

/** The coach as an arena policy. */
export function coachPolicy(params = {}) {
  return {
    name: 'v2',
    plan: (c) => coachPlan(c, params).moves,
    targets: (c) => coachTargets(c, params).targets,
  };
}
