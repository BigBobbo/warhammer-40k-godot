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
// A whole plan is valued at once (valueOfState): what the table pays as my turn leaves it, my attacks target by
// target (several units on one target counted together), less what their best reply then takes from me (focusPlan
// on my planned positions: their units on the targets worth most to them). The plan is found greedily - the unit
// that gains most by doing something else changes first, then each unit is looked at again with the others fixed -
// from two starting plans ("everybody stays", "everybody attacks what it can"); the better is kept. The targets are
// then chosen for the positions the plan gives (focusPlan). No tree search of the opponent's replies.
// The plan follows the turn: c.phase (movement / shooting / charge / fight) and c.done (what has moved, shot,
// charged, fought) leave out what is over, so the rest of the turn is planned again from the table as the dice left it.
// Pure module (no DOM), unit-tested (tests/calc-coach.test.mjs); the arena plays it against the old advice.

import { turnThreats, stageSpots, killPlan, killChance, objectiveSwing, objectiveGap, engagedWith, moveCandidates, safeSpot, reachFacts, unitGap, ENGAGEMENT, OVERWATCH_RANGE, HEROIC_RANGE, snapShare, overwatchMay, ingressMay, CLOSE_QUARTERS_SHARE, EXPLOSIVES_RANGE, explosivesAtLeast } from './nextturn.mjs';
import { towards, wayTo } from './playout.mjs';
import { route, along, goesRound } from './paths.mjs';
import { threatTo, unitSight } from './sight.mjs';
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
  holdCharge: 1,      // a unit on an objective may also charge from where it stands (a failed roll leaves it there)
  failOc: 1,          // a unit whose charge fails still counts on the objectives where its move ended
  stage: 0.3,         // the share of an objective's worth counted for a move that only gets nearer to it
  kill: 0.45,         // an attack's worth: this share is the chance the target is destroyed, the rest the wounds it removes
  backW: 1,           // how much of what fights back at a unit of mine is counted against its charge
  wear: 0.6,          // a unit's risk: this share is the wounds it is expected to lose, the rest the chance it is destroyed
  counter: 0.5,       // what a unit of mine does to a unit of theirs that comes into combat with it, as a share of the same damage done in my own turn
  removal: 0.9,       // how much of a unit of theirs my attacks remove counts against what it does in their turn
  lock: 0.8,          // how much of a unit of theirs is out of their turn once I am in combat with it (it fights me, or Falls Back and does not shoot or charge; the guns of a MONSTER / VEHICLE are not: 10.06)
  progress: 0.5,      // the share of a flip counted for OC that does not yet flip the objective
  deny5: 0.5,         // their round-5 Command part is scored at the end of their turn: my denial counts this much
  stageLive: 1,       // a move towards an objective for a later turn counts by the share of the unit still there after their turn
  expose: 0.6,        // how much of what an objective left open would pay them (taken in their turn, scored after) is counted
  exposeHold: 0.6,    // ... the chance they still hold it in their Command phase after (I do not take it back)
  holdW: 0.5,         // in their reply a unit of mine on an objective is worth this share of the objective more (by its share of my OC there): they go for what holds
  stagePlan: 1,       // 1: a move towards an objective counts less when the plan itself takes that objective this turn; 0: only when it is mine already
  heldAll: 1,         // 1: what they can bring against an objective counts the charges at a unit of mine standing on it also before mine is there (the plan is the same once its moves are made); 0: only at units on it now
  replyBest: 1,       // 1: their reply is the better for them of two ways to choose targets (cheapest to destroy first, worth most first); 0: cheapest first only
  hedge: 0.5,         // their turn is theirs to play: this share of a unit's risk is their attacks spread (each unit of theirs on one of the units it reaches, the likelier the more it gets there), the rest their focused reply
  keepAlive: 1,       // 1: an objective is kept by the OC still alive after their turn (the biggest unit there alive or not, the rest by what is left of them); 0: by all my OC there, less for the biggest unit's risk
  fightOrder: 1,      // 1: my fights are put in the order to fight them (fightOrder: where striking first saves most); 0: no order is given
  legal: 1,           // 1: no move ends within engagement range of their models (09.05, 09.06; 03.04) - beside them or short of them; 0: where the line ends
  apart: 1,           // 1: units of mine do not end their moves on each other (the later one ends beside the earlier); 0: they may
  shortMin: 0.6,      // a unit with no room beside the others stops short on its way only when that is still this share of its move
  alpha: 0,           // next turn's charges: this share of what my units placed to charge next turn would do together is counted now (0: not at all - no staging). Measured (600 games each, arena): 0.6 against 0 won 49.8% head to head, 62.9% / 62.5% against berserk; with nextKill 1, 51.4%; none outside the noise (about 4 points), and the coach is half as slow again - so off until a form of it wins
  stageMin: 0.3,      // ... a charge next turn counts from this chance of getting in (a move and the roll)
  nextKill: 0,        // 1: next turn's charges count only by the chance the target is destroyed (a strike together), not by the wounds removed besides
  drift: 0,           // the share of the target's own Move it is taken to go further off in their turn (0: it stays where it is)
  nextCost: 0,        // 1: next turn's charges are counted less what the target strikes back and what the chargers are open to where the charges end (as this turn's are)
  intent: 0,          // 1: the units that waited for a target last turn (c.intent: last plan's `next`) are also tried charging it together
  groupStart: 0,      // 1: the plan is also searched from "the charges go in together" (focus fire over the charges); 0: not
  overrun: 0,         // 1: counts the overrun fight (12.05) of a second unit charged into a target the first destroys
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
 * (12.04) Which of my fights first. My units do not all fight before theirs: units that charged fight first, a
 * Counteroffensive puts one of theirs straight after my first unit, and in fights that were on already the players pick
 * turn about. The unit that fights first strikes at full strength and what it leaves of its target strikes back weaker;
 * the one that waits may be struck first. So the fight where both sides hit hardest comes first:
 *   gain = frac x back x (loss + worth) - the share of its target it removes x the share of it the target would remove,
 *   over what both are worth (the strike it spares me, and the strike of my own it keeps whole).
 * Units that charged come before the others (they have Fights First: the rule, not a choice).
 * rows: [{ key, target, first (it charged this turn), frac, back, loss, worth }] -> the rows in the order to fight them,
 * each with { order (1..), gain }.
 */
export function fightOrder(rows) {
  const scored = rows.map((r, i) => ({ ...r, i, gain: clamp01(r.frac ?? 0) * clamp01(r.back ?? 0) * ((r.loss ?? 0) + (r.worth ?? 0)) }));
  scored.sort((a, b) => (b.first ? 1 : 0) - (a.first ? 1 : 0) || b.gain - a.gain || a.i - b.i);
  return scored.map(({ i, ...r }, n) => ({ ...r, order: n + 1 }));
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
export function focusPlan(hits, worth, { enough = 0.85, part = 0.3, first = 'cheap' } = {}) {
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
      // (first: 'cheap' - the target that gives most for the units it takes; 'worth' - the target worth most)
      const value = valueOf(t, used, p), score = first === 'worth' ? value : value / Math.sqrt(used.length);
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
  // (c.reserves.theirs: their units that are not on the table yet - they can arrive on an objective too, 20.04 / 24.09)
  const danger = theirTurnsLeft > 0 ? objectiveSwing(c.mine, c.theirs, objs, pieces, { me, secured: c.secured ?? {}, round: theirRound, enemyZone: c.geo?.zones?.[me] ?? null, reserves: c.reserves?.theirs ?? [], held: P.heldAll > 0 }) : [];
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
    // what I leave open: an objective that is not theirs yet and that they can take in their turn pays them for taking it
    // (end of their turn) and in their Command phase after it, if I do not take it back - one I hold by how likely I lose it,
    // one nobody holds by how easily they get there
    if (theirTurnsLeft > 0 && P.expose > 0) {
      const tm = c.theirMission ?? c.mission, again = theirRound + 1 <= rounds;
      const eot0 = parts(tm, theirRound, owner, opp).EOT, c0 = again ? parts(tm, theirRound + 1, owner, opp).C : 0;
      for (const o of objs) {
        if (owner[o.id] === opp) continue;
        const d = dOf.get(o.id);
        const pTake = owner[o.id] === me ? 1 - (keep[o.id] ?? 0.5) : !d ? 0 : d.max > 0 ? 0.9 : d.maxAll > 0 ? 0.5 : 0;
        if (!(pTake > 0.02)) continue;
        const theirs = { ...owner, [o.id]: opp };
        const gain = (parts(tm, theirRound, theirs, opp, { newly: isMyHome(o) || o.cls !== 'home' ? 1 : 0 }).EOT - eot0) + (again ? P.exposeHold * (parts(tm, theirRound + 1, theirs, opp).C - c0) : 0);
        if (gain > 0) v -= P.expose * pTake * gain;
      }
    }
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
  /** The primary mission's VP for a state of control: { now (end of this turn), next (my next Command phase, with what I keep), deny (theirs, their next Command phase) }. */
  const scoreOf = (owner, keep) => {
    const hMe = H_(owner, me);
    const newly = hMe.ids.filter(id => owner0[id] !== me && !isMyHome(objs.find(o => o.id === id))).length;
    let now = parts(c.mission, r, owner, me, { newly }).EOT, next = 0;
    if (r >= rounds) now += parts(c.mission, r, owner, me).C;
    else { const full = parts(c.mission, r + 1, owner, me).C; for (const id of hMe.ids) next += (keep[id] ?? 0.5) * (full - parts(c.mission, r + 1, { ...owner, [id]: null }, me).C); }
    const deny = theirTurnsLeft > 0 ? parts(c.theirMission ?? c.mission, theirRound, owner, opp).C : 0;
    return { now, next, deny };
  };
  /** P(I still control it after their turn) with `oc` of mine on it, the unit that holds it destroyed with chance `risk`. */
  const keepOf = (o, oc, risk = 0) => {
    if (!(theirTurnsLeft > 0)) return 1;
    const d = dOf.get(o.id);
    if (!d) return P.keepSure;
    if (!(oc > theirOc[o.id])) return 0;
    // (d.maxHeld: with the charges they could make at a unit of mine standing on it, also where nobody of mine stands yet)
    const base = oc > (d.maxHeld ?? d.maxAll) ? P.keepSure : oc > d.max ? P.keepPush : oc > d.theirs ? P.keepMove : P.keepTied;
    return base * (1 - 0.8 * clamp01(risk));
  };
  const onObjT = new Map(c.theirs.map(t => [t.key, objs.filter(o => ocNow(t, o) > 0)]));
  const decayT = Math.min(1, (theirTurnsLeft + 0.35) / 3.5), decayM = Math.min(1, (myTurnsLeft + 0.35) / 3.5);
  /** What destroying a unit of theirs is worth (VP), the objective it holds apart. */
  const killValue = (t) => (t.points ?? 0) * wshare(t) ** 0.5 / P.ppv * decayT + killVp(t, c.mission, hand, (onObjT.get(t.key) ?? []).length > 0);
  /** What losing a unit of mine costs (VP). */
  const lossValue = (u) => (u.points ?? 0) * wshare(u) ** 0.5 / P.ppv * decayM + killVp(u, c.theirMission ?? c.mission, theirHand, objs.some(o => ocNow(u, o) > 0));
  return { P, me, opp, pieces, objs, r, rounds, theirTurnsLeft, theirRound, myTurnsLeft, theirOc, myOcNow, owner0, danger, dOf, stateValue, scoreOf, keepOf, killValue, lossValue, onObjT, isMyHome, hand, theirHand };
}

/**
 * The plan of a turn.
 * c: as coachContext, plus
 *   phase: 'command' | 'movement' (default: the whole turn is still to come) | 'shooting' (nothing moves any more) |
 *          'charge' (nothing shoots either) | 'fight' (only the fights are left);
 *   done: { moved: { [unitKey]: inches it has moved this turn }, shot: { [unitKey]: true }, charged: {...}, fought: {...},
 *           fellBack: { [unitKey]: true } (it began this turn engaged and has moved: 09.07, it does not shoot or charge) }.
 * -> { moves: [{ unit, name, kind: 'hold' | 'take' | 'advance' | 'charge' | 'shoot' | 'stay' | 'fight', label, x, y, dist, obj, target,
 *               adv, chargeP, need (2D6 the charge needs), mx, my (where the move part of a charge ends), fallback, fixed (it does not move
 *               any more this turn), holds: [objectiveId], risk (the share of it they are expected to remove in their turn),
 *               value (VP gained over staying), why: [text], alt: [{ id, kind, label, value }], shoot: targetKey | null,
 *               fight: { target, p (it gets into the fight), kill (target destroyed by it alone), back (the share of it lost to what fights back) } | null }]
 *               (in the army's order; playout.turnMoves' shape),
 *      targets: Map(unitKey -> targetKey), kills (focusPlan: [{ key, name, p, by, mu, wounds }]), value (what the plan is worth, VP), ctx,
 *      on: Map(targetKey -> { frac, pk, by }) (my attacks, target by target),
 *      objectives: [{ id, label, mine, theirs (OC as the plan leaves it), owner: 'me' | 'them' | null, was, keep (P I still control it
 *               after their turn), bring (the OC they can bring with normal moves), bringAll (with Advances, charges, reserves) }],
 *      threats: [{ unit, name, loss (share of the unit), p (destroyed), by: [{ key, name }] }] (their reply to the plan: their best one and a spread one mixed, COACH.hedge),
 *      score: { now (primary VP at the end of this turn), next (in my next Command phase, with what I keep), deny (theirs, next Command phase) } }
 */
export function coachPlan(c, params = {}) {
  const K = coachContext(c, params), { P, me, pieces, objs } = K;
  const mine = c.mine, theirs = c.theirs, pair = c.pair;
  const byT = new Map(theirs.map(t => [t.key, t]));
  const swing = objectiveSwing(theirs, mine, objs, pieces, { me: K.opp, secured: c.secured ?? {}, round: K.r, enemyZone: c.geo?.zones?.[K.opp] ?? null });
  const cands0 = moveCandidates(mine, swing, pieces, { max: Infinity });
  const objOf = new Map(objs.map(o => [o.id, o]));
  const onObjs = (u, x, y) => { const m = { ...u, x, y }; return objs.filter(o => objectiveGap(m, o, pieces) <= 0); };
  // Where on its way to an objective a unit first has a model in range of it, at most `most` inches on: the way round
  // dense terrain for a unit that cannot pass it, else straight from the model nearest to the marker (a slanting approach
  // needs a little more than the gap g). -> { x, y, dist, len (the whole way) } | { len } (not within `most`)
  const ext = (fp) => fp?.r ?? Math.max(fp?.rx ?? 0, fp?.hw ?? 0, fp?.ry ?? 0, fp?.hh ?? 0);
  const onTable = (u, x, y) => u.models.every(m => { const r = ext(m.fp), X = x + m.dx, Y = y + m.dy; return X - r >= 0 && Y - r >= 0 && X + r <= 44 && Y + r <= 60; });
  const reachOn = (u, o, g, most) => {
    const rt = pieces && goesRound(u) ? route(u, o.x, o.y, pieces) : null;
    let pts, len;
    if (rt && !rt.direct && !rt.blocked) { pts = rt.pts; len = rt.len; } else {
      let near = null;
      for (const m of u.models) { const dd = Math.hypot(u.x + m.dx - o.x, u.y + m.dy - o.y); if (!near || dd < near.dd) near = { dd, m }; }
      len = near.dd || 1;
      pts = [[u.x, u.y], [u.x + (o.x - (u.x + near.m.dx)), u.y + (o.y - (u.y + near.m.dy))]];
    }
    const cap = Math.min(most, len);
    for (let step = Math.min(cap, g + 0.75); step > 0; step = Math.min(cap, step + 0.5)) {
      const q = along(pts, step);
      if (objectiveGap({ ...u, x: q.x, y: q.y }, o, pieces) <= 0) return onTable(u, q.x, q.y) ? { x: q.x, y: q.y, dist: step, len } : { len };
      if (step >= cap - 1e-9) break;
    }
    return { len };
  };
  // (09.05, 09.06: after a normal or advance move the unit must be unengaged; 03.04: engagement range 2") no move ends within engagement range of their models.
  const clearAt = (u, x, y) => theirs.every(t => unitGap({ ...u, x, y }, t) > ENGAGEMENT + 0.05);
  // A move made to be somewhere (ok: in range of an objective) that would end within it: the nearest place that is clear of
  // them, is still there, and is within what the unit can move (most). -> { x, y, dist } | null (no such place)
  // (the nearest place to (x, y), within `reach` inches, on a half-inch grid, where the unit is on the table, on none of
  // `bases` and ok)
  const ringsOf = new Map();
  const rings = (reach) => {
    if (!ringsOf.has(reach)) { const l = []; for (let dx = -reach; dx <= reach + 1e-9; dx += 0.5) for (let dy = -reach; dy <= reach + 1e-9; dy += 0.5) { const d = Math.hypot(dx, dy); if (d > 1e-9 && d <= reach + 1e-9) l.push({ dx, dy, d }); } ringsOf.set(reach, l.sort((a, b) => a.d - b.d)); }
    return ringsOf.get(reach);
  };
  const beside = (u, x, y, bases, ok, reach = 4) => {
    const rel = u.models.map(m => ({ dx: m.dx, dy: m.dy, r: ext(m.fp) }));
    // (only the bases the unit could touch from anywhere in the search)
    const R = rel.reduce((a, m) => Math.max(a, Math.hypot(m.dx, m.dy) + m.r), 0) + reach, near = bases.filter(b => Math.hypot(b.x - x, b.y - y) < R + b.r);
    const fits = (px, py) => { for (const m of rel) { const ax = px + m.dx, ay = py + m.dy; for (const b of near) { const need = m.r + b.r, ddx = ax - b.x, ddy = ay - b.y; if (ddx * ddx + ddy * ddy < need * need - 1e-9) return false; } } return true; };
    for (const q of rings(reach)) if (fits(x + q.dx, y + q.dy) && onTable(u, x + q.dx, y + q.dy) && ok(x + q.dx, y + q.dy)) return { x: x + q.dx, y: y + q.dy, d: q.d };
    return null;
  };
  const legalEnd = (u, x, y, dist, { ok, most = Infinity }) => {
    // (and every model on the table: a long unit sent to an objective by the edge is set down where all of it fits)
    const clear = !(P.legal > 0) || clearAt(u, x, y);
    if (clear && onTable(u, x, y)) return { x, y, dist };
    // (what the way round terrain adds to the straight line is kept for the place beside it)
    const bent = Math.max(0, dist - Math.hypot(x - u.x, y - u.y)), far = (px, py) => Math.hypot(px - u.x, py - u.y) + bent;
    const sp = beside(u, x, y, [], (px, py) => (!(P.legal > 0) || clearAt(u, px, py)) && far(px, py) <= most + 1e-6 && ok(px, py), clear ? 6 : 4);
    return sp ? { x: sp.x, y: sp.y, dist: far(sp.x, sp.y), ...(clear ? {} : { shifted: true }) } : null;
  };
  // A move towards something (an objective for a later turn, a target, the place a charge is rolled from): `want` inches
  // along the way there, shorter until it is clear of them. -> { x, y, dist }
  const stepTo = (u, tx, ty, want) => {
    if (!(want > 0.05)) return { x: u.x, y: u.y, dist: 0 };
    const way = wayTo(u, tx, ty, pieces);
    let tw = towards(u, tx, ty, want, pieces, way);
    if (P.legal > 0) for (let d = tw.dist - 0.5; tw.dist > 0.05 && !clearAt(u, tw.x, tw.y); d -= 0.5) tw = d > 0.05 ? towards(u, tx, ty, d, pieces, way) : { x: u.x, y: u.y, dist: 0 };
    return tw;
  };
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
  // where the turn is: what is over is left out (a unit that has moved stays; in the Charge phase nothing shoots)
  const ph = c.phase ?? 'movement', done = c.done ?? {}, can = new Map();
  const moving = ph === 'command' || ph === 'movement';
  for (const u of mine) {
    const M0 = u.move ?? 6, was = done.moved?.[u.key], list = [], eng = engagedWith(u, theirs);
    // (a unit that went further than its Move made an Advance, 10.05: no charge, only ASSAULT weapons shoot)
    const advanced = was != null && was > M0 + 0.05;
    const canMove = moving && was == null, M = canMove ? M0 : 0;
    // (09.07 "After moving: ... until the end of the turn ... your unit is not eligible to shoot, declare a charge or start
    // an action") done.fellBack: the units that began this turn engaged and have moved since
    const fell = was != null && !!done.fellBack?.[u.key];
    const canShoot = (moving || ph === 'shooting') && !done.shot?.[u.key] && !(advanced && !(u.assaultRanges?.length)) && !fell;
    const canCharge = ph !== 'fight' && !done.charged?.[u.key] && !advanced && !fell;
    const canFight = !done.fought?.[u.key];
    can.set(u.key, { canMove, canShoot, canCharge, canFight, advanced, fell, was: was ?? 0 });
    const add = (o) => { o.objs = (o.objs ?? onObjs(u, o.ex ?? o.x, o.ey ?? o.y).map(q => q.id)); list.push(o); };
    const shots = (x, y, dist) => (canShoot ? shotsFrom(u, x, y, dist + (was ?? 0)) : []);
    const meleeOn = (t, p, first) => {
      const pr = pair?.[u.key]?.[t.key], bk = pair?.[t.key]?.[u.key];
      if (!((pr?.fMu ?? 0) > 0)) return null;
      const Wt = (pr.W ?? 1) * wshare(t), Wu = (bk?.W ?? 1) * wshare(u), mu = pr.fMu * share(u);
      return { t: t.key, p, first, W: Wt, Wu, part: { mu, v: ((pr.fSd ?? 0) * share(u)) ** 2, p: share(u) >= 1 && wshare(t) >= 1 ? pr.fight : undefined }, back: (bk?.fMu ?? 0) * share(t), backSd: (bk?.fSd ?? 0) * share(t) };
    };
    if (eng.length) {
      // it is fighting: stay in the fight (against the unit it does most to), or Fall Back (no shooting or charge after, 09.07)
      let best = null;
      if (canFight) for (const t of eng) { const m = meleeOn(t, 1, !!done.charged?.[u.key]); if (m) { const v = dealt([m.part], m.W).v * worthOf.get(t.key); if (!best || v > best.v) best = { v, m, t }; } }
      add({ id: 'fight', kind: 'fight', x: u.x, y: u.y, dist: 0, target: best?.t.key ?? eng[0].key, label: (best?.t ?? eng[0]).name, melee: best?.m ?? null, locks: eng.map(t => t.key), threat: at1(u, u.x, u.y), why: [canFight ? 'stays in the fight' : 'has fought'] });
      if (canMove) for (const o of swing) {
        if (!o.movers.some(m => m.key === u.key && m.via === 'fallback')) continue;
        const cd0 = moveCandidates([u], [{ ...o, movers: [{ key: u.key, via: 'move' }] }], pieces, { max: 1 })[0];
        const cd = cd0 ? legalEnd(u, cd0.x, cd0.y, cd0.dist, { most: M, ok: (px, py) => objectiveGap({ ...u, x: px, y: py }, o, pieces) <= 0 }) : null;
        if (cd) add({ id: `fb:${o.id}`, kind: 'take', obj: o.id, label: o.label, x: cd.x, y: cd.y, dist: cd.dist, fallback: true, threat: at1(u, cd.x, cd.y), why: ['Falls Back onto it: no shooting or charge after'] });
      }
      options.set(u.key, list); continue;
    }
    const here = shots(u.x, u.y, 0);
    add({ id: 'stay', kind: 'stay', x: u.x, y: u.y, dist: 0, shots: here, threat: at1(u, u.x, u.y), why: fell ? ['Fell Back this turn: no shooting or charge (09.07)'] : [] });
    const onObj = (o) => (px, py) => objectiveGap({ ...u, x: px, y: py }, o, pieces) <= 0;
    if (canMove) for (const cd0 of cands0) {
      if (cd0.unit !== u.key || cd0.kind !== 'obj') continue;
      // (their models on it: a place in range of it that is clear of them, else it is not walked onto - a charge may get there)
      const cd = legalEnd(u, cd0.x, cd0.y, cd0.dist, { most: M, ok: onObj(objOf.get(cd0.obj)) });
      if (!cd) continue;
      add({ id: `obj:${cd0.obj}`, kind: 'take', obj: cd0.obj, label: cd0.label, x: cd.x, y: cd.y, dist: cd.dist, shots: shots(cd.x, cd.y, cd.dist), threat: at1(u, cd.x, cd.y), why: cd.shifted ? ['beside their models on it: a move cannot end within engagement range'] : [] });
    }
    if (canMove) for (const o of objs) {
      const g = objectiveGap(u, o, pieces);
      if (g <= 0 || !((u.oc ?? 0) > 0) || list.some(x => x.obj === o.id)) continue;
      // how far it has to go for a model to be in range: the gap, or more when its way bends round terrain
      const rc0 = reachOn(u, o, g, M + 6), le = rc0.dist != null ? legalEnd(u, rc0.x, rc0.y, rc0.dist, { most: M + 6, ok: onObj(o) }) : null;
      const rc = le ? { ...rc0, ...le } : { len: rc0.len };
      const way = rc.dist ?? Math.max(g + 0.75, rc.len - (Math.hypot(o.x - u.x, o.y - u.y) - g) + 0.75);
      const need = way - M;
      if (rc.dist != null && need <= 1e-9) {
        // a normal move gets there after all (not among the candidates above: its way goes round terrain)
        add({ id: `obj:${o.id}`, kind: 'take', obj: o.id, label: o.label, x: rc.x, y: rc.y, dist: rc.dist, objs: [...new Set([o.id, ...onObjs(u, rc.x, rc.y).map(q => q.id)])], shots: shots(rc.x, rc.y, rc.dist), threat: at1(u, rc.x, rc.y), why: [] });
        continue;
      }
      if (rc.dist != null && need <= 6) {
        // an Advance gets there on a roll (10.05): no charge after, only ASSAULT weapons shoot
        const roll = Math.max(1, Math.ceil(need - 1e-9)), pa = clamp01((7 - roll) / 6);
        add({ id: `adv:${o.id}`, kind: 'advance', obj: o.id, label: o.label, x: rc.x, y: rc.y, dist: rc.dist, adv: true, p: pa, roll, objs: [o.id], threat: at1(u, rc.x, rc.y), why: [roll <= 1 ? 'an Advance gets there on any roll' : `an Advance gets there on a ${roll}+`] });
      }
      // nearer to it for a later turn: a normal move (it still shoots), or an Advance when it has nothing to shoot
      const tw = stepTo(u, o.x, o.y, Math.min(M, way));
      // (a normal move ends where it ends: on another objective on the way, it holds that one)
      if (tw.dist > 0.5) add({ id: `go:${o.id}`, kind: 'advance', stage: o.id, left: Math.max(0, way - 0.75 - tw.dist), label: o.label, x: tw.x, y: tw.y, dist: tw.dist, to: [o.x, o.y], shots: shots(tw.x, tw.y, tw.dist), threat: at1(u, tw.x, tw.y), why: [] });
      // (an Advance that their models stop no further on than a normal move is not one)
      if (need > 6 && !here.some(x => x.v > 0.3)) { const rn = stepTo(u, o.x, o.y, M + 3.5); if (rn.dist > Math.max(0.5, tw.dist + 0.5)) add({ id: `run:${o.id}`, kind: 'advance', stage: o.id, left: Math.max(0, way - 0.75 - rn.dist), label: o.label, x: rn.x, y: rn.y, dist: rn.dist, to: [o.x, o.y], adv: true, objs: [], threat: at1(u, rn.x, rn.y), why: [] }); }
    }
    const hereObjs = onObjs(u, u.x, u.y);
    if (u.melee && canCharge) for (const t of theirs) {
      const th = threatTo(u, t, { move: M, ranges: [], melee: true });
      if (th.engaged || !((th.charge ?? 0) >= P.chargeMin)) continue;
      // the move part (up to its Move, short of engagement range), then the charge; a unit on an objective may also
      // charge from where it stands: the roll is longer, but a failed charge costs nothing and it is still on the objective
      const th0 = M > 0 ? threatTo(u, t, { move: 0, ranges: [], melee: true }) : th;
      const vars = [{ id: `chg:${t.key}`, far: Math.min(M, Math.max(0, th.gap - 2.4)) }];
      if (P.holdCharge > 0 && hereObjs.length && vars[0].far > 0.5 && (th0.charge ?? 0) >= P.chargeMin) vars.push({ id: `hc:${t.key}`, far: 0, held: true });
      for (const v of vars) {
        // where the move ends, and the roll it needs from there: the way may bend round terrain, so the unit can end
        // further from its target than a straight move would leave it
        // (09.05: the move ends clear of every unit of theirs, the one it charges and any other on the way - shorter until it is)
        const mv = stepTo(u, t.x, t.y, v.far);
        const at = mv.dist > 0.05 ? threatTo({ ...u, x: mv.x, y: mv.y }, t, { move: 0, ranges: [], melee: true }) : th0;
        const cp = at.charge ?? 0;
        if (at.engaged || !(cp >= P.chargeMin)) continue;
        const m = meleeOn(t, cp, true);
        if (!m) continue;
        // where the charge ends (straight at the target, the bases half an inch apart), and what it can shoot on the way in
        const L = Math.hypot(t.x - mv.x, t.y - mv.y) || 1, step = Math.max(0, at.gap - 0.5);
        const end = { x: mv.x + (t.x - mv.x) / L * step, y: mv.y + (t.y - mv.y) / L * step, dist: mv.dist + step };
        const d1 = dealt([m.part], m.W);
        // (12.05) the units of theirs it could overrun into, should another unit of mine destroy this one first: within 5" of where it ends
        {
          const ov = [];
          for (const q of theirs) {
            if (q.key === t.key || unitGap({ ...u, x: end.x, y: end.y }, q) > 5) continue;
            const mq = meleeOn(q, 1, true);
            if (mq) ov.push({ t: q.key, part: mq.part, W: mq.W, v: dealt([mq.part], mq.W).v * worthOf.get(q.key) });
          }
          if (ov.length) m.over = ov.sort((a, b) => b.v - a.v).slice(0, 3);
        }
        // what it is exposed to after: where the charge ends if the roll comes off - the others of theirs in reach, and what is
        // left of the target, which fights on in their turn - else where the move ended
        const rowIn = rowAt(u, end.x, end.y, t.key), stays = m.back * (1 - d1.frac) * (1 - d1.pk);
        const inRow = stays > 0.05 ? { ...rowIn, wounds: rowIn.wounds || m.Wu, by: [...rowIn.by, { key: t.key, name: t.name, engaged: true, mu: stays, p: 0, part: { mu: stays, v: (m.backSd * (1 - d1.frac)) ** 2 } }] } : rowIn;
        // its OC: on the objectives where the charge ends if the roll comes off, where its move ended if it does not
        let ocAt = {};
        if (P.failOc > 0 || v.held) {
          const objP = {};
          for (const q of onObjs(u, end.x, end.y)) objP[q.id] = (objP[q.id] ?? 0) + cp;
          for (const q of onObjs(u, mv.x, mv.y)) objP[q.id] = (objP[q.id] ?? 0) + (1 - cp);
          ocAt = { objs: Object.keys(objP), objP };
        }
        add({ id: v.id, kind: 'charge', target: t.key, label: t.name, x: end.x, y: end.y, mx: mv.x, my: mv.y, ex: end.x, ey: end.y, dist: end.dist, moveDist: mv.dist, p: cp, chargeP: cp,
          need: Math.max(3, Math.ceil(at.gap - 1e-9)), melee: m, shots: shots(mv.x, mv.y, mv.dist), ...ocAt, ...(v.held ? { held: hereObjs[0].id } : {}),
          threat: [{ row: inRow, w: cp }, { row: rowAt(u, mv.x, mv.y), w: 1 - cp }], why: v.held ? [`charges from ${hereObjs[0].label}: if the roll fails it still holds it`] : [] });
      }
    }
    // a staging point: where it waits this turn to charge next turn - in reach of a target with its next move and the
    // roll, out of reach of their charges as far as can be (nextturn.stageSpots); short of a full move when that is
    // where it should wait. What it is worth is the plan's (valueOfState: next turn's charges, all of them together).
    if (canMove && P.alpha > 0 && u.melee && K.myTurnsLeft > 0 && !u.noCharge) {
      const route_ = pieces.length && goesRound(u);
      const okAt = (x, y) => clearAt(u, x, y) && onTable(u, x, y) && (!route_ || wayTo(u, x, y, pieces).len <= M + 0.05);
      for (const sp of stageSpots(u, theirs, pair, pieces, { move: M, next: M0, at: (x, y) => rowAt(u, x, y), ok: okAt, worth: (t) => worthOf.get(t.key), minP: P.stageMin })) {
        if (!(sp.dist > 0.5)) continue;
        const t = byT.get(sp.t);
        add({ id: `stg:${sp.t}${sp.safe ? '+' : ''}`, kind: 'advance', wait: sp.t, label: t.name, x: sp.x, y: sp.y, dist: sp.dist, to: [t.x, t.y], shots: shots(sp.x, sp.y, sp.dist), threat: at1(u, sp.x, sp.y), why: [] });
      }
    }
    // a step into range of something it cannot shoot from here
    if (canMove && canShoot && (u.ranges ?? []).length && !here.length) {
      const reach = Math.max(...u.ranges);
      for (const t of theirs) {
        const g = unitGap(u, t), want = g - Math.max(1, reach - 1);
        if (!(want > 0) || want > M) continue;
        const tw = stepTo(u, t.x, t.y, want), sh = tw.dist > 0.05 ? shots(tw.x, tw.y, tw.dist) : [];
        if (sh.length) add({ id: `sht:${t.key}`, kind: 'shoot', label: t.name, x: tw.x, y: tw.y, dist: tw.dist, to: [t.x, t.y], shots: sh, threat: at1(u, tw.x, tw.y), why: [] });
      }
    }
    // out of their reach, when where it stands is dangerous
    const stayOpt = list[0], hereRisk = stayOpt.threat[0].row.focus ?? 0;
    if (canMove && hereRisk >= 0.25) {
      const keepObj = stayOpt.objs.length ? objOf.get(stayOpt.objs[0]) : null;
      for (const ko of keepObj ? [keepObj, null] : [null]) {
        const sp = safeSpot(u, theirs, pair, pieces, ko);
        if (sp) add({ id: ko ? 'safe+obj' : 'safe', kind: 'advance', safe: true, label: ko ? `out of reach, still on ${ko.label}` : 'out of their reach', x: sp.x, y: sp.y, dist: sp.dist, shots: shots(sp.x, sp.y, sp.dist), threat: at1(u, sp.x, sp.y), why: [`${Math.round(sp.here * 100)}% destroyed where it stands if everything in reach attacks it, ${Math.round(sp.risk * 100)}% there`] });
      }
    }
    options.set(u.key, list);
  }

  // ---- what a whole plan is worth
  let chosen = new Map();
  // (the share of a unit's OC that counts on an objective: the chance it gets there - a charge may leave it on one objective
  // when it fails and on another when it comes off)
  const ocw = (o, id) => (o.objP ? o.objP[id] ?? 0 : o.p ?? 1);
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
    const rem = new Map(), on = new Map(), overKill = new Map();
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
      // (12.05) two or more into one: when the others destroy it before this one fights, this one - unengaged - overruns
      // into a unit of theirs within 5" and fights that instead (the go turn's second blow); the best such unit counts
      // (shown in the plan whatever P.overrun; counted in its value only with P.overrun)
      if (x.fights.length > 1) {
        let best = null;
        for (const f of x.fights) {
          if (!f.m.over?.length) continue;
          const rest = x.fights.filter(g => g !== f).map(g => g.m.p >= 0.999 ? g.m.part : { mu: g.m.p * g.m.part.mu, v: g.m.p * (g.m.part.v ?? 0) + g.m.p * (1 - g.m.p) * g.m.part.mu ** 2 });
          const pFirst = killChance(rest, x.W), q = f.m.over[0], v = f.m.p * pFirst * q.v;
          if (v > 1e-6 && (!best || v > best.v)) { const dq = dealt([q.part], q.W); best = { v, k: f.k, q: q.t, p: f.m.p * pFirst, frac: dq.frac, pk: dq.pk }; }
        }
        if (best) {
          on.get(tk).over = best;
          overKill.set(best.q, 1 - (1 - (overKill.get(best.q) ?? 0)) * (1 - best.p * best.pk));
          if (!(P.overrun > 0)) continue;
          total += P.overrun * best.v;
          // (what the overrun removes is gone from their turn too, by the chance it happens)
          rem.set(best.q, (rem.get(best.q) ?? 1) * (1 - P.removal * best.p * best.frac));
        }
      }
    }
    return { total, rem, shot, on, overKill };
  };
  // The risk of a unit of mine: the chance it is destroyed when they attack as they would - their units on the
  // targets worth most to them, several on one where it takes several (not "everything in reach attacks it", which
  // counts each of their units against every unit of mine at once).
  const risks = (rem, noLock = null) => {
    // what my own turn takes away from theirs: a unit of theirs I destroy does not attack (the share of it my attacks
    // remove), and one I am in combat with fights what it is in combat with - a unit that Falls Back does not shoot or charge (09.07)
    // (noLock: the same plan with that unit's charge tying nothing up - what the tie itself is worth, for its row)
    const lock = new Map();
    for (const [k, o] of chosen) {
      if (o.kind === 'charge' && k !== noLock) lock.set(o.target, 1 - (1 - (lock.get(o.target) ?? 0)) * (1 - P.lock * (o.p ?? 0)));
      for (const tk of o.locks ?? []) lock.set(tk, Math.max(lock.get(tk) ?? 0, P.lock));
    }
    // (10.06) an engaged MONSTER / VEHICLE still shoots my other units, at -1 to hit (nextturn.CLOSE_QUARTERS_SHARE of its
    // shooting, as turnThreats counts it): the tie takes its charge away (11.02: an engaged unit does not declare one), not
    // its guns. lk / P.lock is the chance it is in combat; the shooting share of what it does to this unit is b.sp of b.part.
    const free = (o, b) => {
      if (o.kind === 'charge' && o.target === b.key) return 1;
      const r = rem.get(b.key) ?? 1, lk = o.locks?.includes(b.key) ? 0 : lock.get(b.key) ?? 0;
      if (!(lk > 0)) return r;
      const sMu = b.sp?.mu ?? 0, mu = b.part?.mu ?? 0;
      if (!(sMu > 0) || !(mu > 0) || !isVM(byT.get(b.key) ?? {})) return r * (1 - lk);
      const ss = Math.min(1, sMu / mu);
      return r * (1 - lk * (1 - ss) - (lk / P.lock) * (1 - CLOSE_QUARTERS_SHARE) * ss);
    };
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
    out.rows = [];
    // (to them a unit of mine is worth more where it holds an objective, by its share of my OC there - as my attacks count theirs)
    let hold = null;
    if (P.holdW > 0) {
      const tot = {};
      for (const [k, o] of chosen) { const u = unitOf.get(k); if (!u.shocked) for (const id of o.objs) tot[id] = (tot[id] ?? 0) + (u.oc ?? 0) * ocw(o, id); }
      hold = new Map();
      for (const [k, o] of chosen) {
        const u = unitOf.get(k);
        if (u.shocked || !((u.oc ?? 0) > 0)) continue;
        let b = 0;
        for (const id of o.objs) if (tot[id] > K.theirOc[id]) b += objWorth[id] * Math.min(1, (u.oc * ocw(o, id)) / Math.max(1, tot[id]));
        if (b > 0) hold.set(k, P.holdW * b);
      }
    }
    // (their targets chosen two ways - what is cheapest to destroy first, what is worth most first - and the one that gives
    // them more is their turn: a unit of mine put in their way does not save a better one they could have had instead)
    const worthToThem = hold ? (t) => lossOf.get(t.key) + (hold.get(t.key) ?? 0) : (t) => lossOf.get(t.key);
    let reply = focusPlan(rows, worthToThem);
    if (P.replyBest > 0 && reply.length > 1) {
      const alt = focusPlan(rows, worthToThem, { first: 'worth' }), sum = (l) => l.reduce((a, x) => a + x.value, 0);
      if (sum(alt) > sum(reply) + 1e-9) reply = alt;
    }
    for (const x of reply) {
      const loss = clamp01((1 - P.wear) * x.p + P.wear * Math.min(1, x.mu / Math.max(0.5, x.wounds)));
      out.set(x.key, loss);
      out.rows.push({ unit: x.key, loss, p: x.p, by: x.by.map(q => q.key) });
      // a unit of theirs that comes into combat with mine is fought back by what is left of mine (12.04)
      const u = unitOf.get(x.key);
      if (u.melee) for (const b of x.by) {
        if (!(b.melee > 0)) continue;
        const t = byT.get(b.key), pr = pair?.[u.key]?.[b.key];
        if (!t || !((pr?.fMu ?? 0) > 0)) continue;
        counter += b.melee * (rem.get(b.key) ?? 1) * Math.min(1, pr.fMu * share(u) * (1 - loss) / Math.max(0.5, (pr.W ?? 1) * wshare(t))) * worthOf.get(b.key);
      }
    }
    // their turn is theirs to play, and they do not always put everything on the units I would: beside the focused reply,
    // the same attacks spread - each unit of theirs on one of the units of mine it reaches, the likelier the more that
    // gives it - and a unit's loss is a mix of the two (P.hedge). Played out with dice, the focused reply alone called
    // units safe that then lost a fifth of their wounds, and wrote off units that lost half.
    if (P.hedge > 0 && rows.length) {
      const lists = new Map();
      for (const r of rows) for (const b of r.by) {
        const w = Math.max(1e-6, worthToThem(r)) * Math.min(1, b.part.mu / Math.max(0.5, r.wounds));
        if (!lists.has(b.key)) lists.set(b.key, []);
        lists.get(b.key).push({ r, b, w });
      }
      const mu = new Map(), va = new Map(), who = new Map();
      for (const [bk, list] of lists) {
        const tot = list.reduce((a, x) => a + x.w, 0);
        if (!(tot > 0)) continue;
        for (const x of list) {
          const q = x.w / tot, m = q * x.b.part.mu, k = x.r.key;
          mu.set(k, (mu.get(k) ?? 0) + m);
          va.set(k, (va.get(k) ?? 0) + Math.max(0, q * ((x.b.part.v ?? 0) + x.b.part.mu ** 2) - m * m));
          if (m > 0) { if (!who.has(k)) who.set(k, []); who.get(k).push({ key: bk, m, big: m > 0.05 * x.r.wounds }); }
        }
      }
      const rowOf = new Map(out.rows.map(x => [x.unit, x]));
      for (const r of rows) {
        const m = mu.get(r.key) ?? 0;
        if (!(m > 0) && !out.has(r.key)) continue;
        const pS = m > 0 ? killChance([{ mu: m, v: va.get(r.key) ?? 0 }], r.wounds) : 0;
        const spread = clamp01((1 - P.wear) * pS + P.wear * Math.min(1, m / Math.max(0.5, r.wounds)));
        const loss = (1 - P.hedge) * (out.get(r.key) ?? 0) + P.hedge * spread;
        if (!(loss > 1e-4)) continue;
        out.set(r.key, loss);
        const row = rowOf.get(r.key);
        if (row) { row.loss = loss; row.p = (1 - P.hedge) * row.p + P.hedge * pS; }
        else { const w = (who.get(r.key) ?? []).sort((a, b) => b.m - a.m); out.rows.push({ unit: r.key, loss, p: P.hedge * pS, by: w.filter((x, i) => x.big || i === 0).map(x => x.key) }); }
      }
    }
    out.counter = counter;
    return out;
  };
  // my OC on each objective as the plan leaves it: all of it (oc), the biggest unit's (top) and its risk, and what is
  // still alive of the rest after their turn (rest)
  const ocPlan = (rk) => {
    const z = () => Object.fromEntries(objs.map(o => [o.id, 0]));
    const oc = z(), risk = z(), top = z(), alive = z();
    for (const [k, o] of chosen) {
      const u = unitOf.get(k);
      if (u.shocked) continue;
      const r = rk.get(k) ?? 0;
      for (const id of o.objs) { const v = (u.oc ?? 0) * ocw(o, id); oc[id] += v; alive[id] += v * (1 - r); if (v > top[id]) { top[id] = v; risk[id] = r; } }
    }
    const rest = z();
    for (const o of objs) rest[o.id] = Math.max(0, alive[o.id] - top[o.id] * (1 - risk[o.id]));
    return { oc, risk, top, rest };
  };
  // the chance an objective of mine is still mine after their turn
  const keepPlan = (o, p) => (P.keepAlive > 0
    ? (1 - p.risk[o.id]) * K.keepOf(o, p.rest[o.id] + p.top[o.id], 0) + p.risk[o.id] * K.keepOf(o, p.rest[o.id], 0)
    : K.keepOf(o, p.oc[o.id], p.risk[o.id]));
  // what a move that only gets nearer to an objective is worth: a share of the objective, less the further it still is
  // (an objective that is mine already - as the plan leaves the table: stageOwn - needs the next unit less)
  const stageWorth = (u, o) => {
    const turns = Math.max(1, Math.ceil(o.left / Math.max(1, u.move ?? 6)));
    return turns <= K.myTurnsLeft && (u.oc ?? 0) > 0 ? P.stage * objWorth[o.stage] / turns : 0;
  };
  const stageOwn = (id, owner) => ((P.stagePlan > 0 ? owner[id] : K.owner0[id]) === me ? 0.3 : 1);
  // a unit that has made its move this turn and stands on no objective is on its way to the one it is best placed for:
  // it counts among those walking there (so the plan does not change once its own moves are made)
  const walked = [];
  for (const u of mine) {
    const cn = can.get(u.key);
    if (!cn || cn.canMove || !(cn.was > 0.05) || u.shocked || !((u.oc ?? 0) > 0) || onObjs(u, u.x, u.y).length || engagedWith(u, theirs).length) continue;
    let top = null;
    for (const o of objs) {
      const g = objectiveGap(u, o, pieces);
      if (!(g > 0)) continue;
      const rc = reachOn(u, o, g, (u.move ?? 6) + 6), way = rc.dist ?? Math.max(g + 0.75, rc.len - (Math.hypot(o.x - u.x, o.y - u.y) - g) + 0.75);
      const w = stageWorth(u, { stage: o.id, left: Math.max(0, way - 0.75) });
      if (w > (top?.w ?? 0)) top = { k: u.key, stage: o.id, w };
    }
    if (top) walked.push(top);
  }
  // ---- next turn's charges: a unit that ends this turn in reach of one of theirs (its next move and the roll, 11.04) can
  // charge it next turn - if it is still there (rk: their turn), and not in combat already (one of theirs charged it
  // first). Several of mine in reach of one target are counted together, as my attacks this turn are (a target that
  // only three units together destroy is worth three units waiting for it, not one unit sent in alone); each unit on
  // the target where it adds most. The target as my turn leaves it (what my attacks remove now). P.alpha: the share
  // counted (their turn comes first: they move, and the dice are not rolled yet).
  const M0of = new Map(mine.map(u => [u.key, u.move ?? 6]));
  const nextOf = (k, o) => {
    if (o._next) return o._next;
    const u = unitOf.get(k), list = [];
    if (u.melee && !u.noCharge && o.kind !== 'charge' && o.kind !== 'fight') {
      const at = { ...u, x: o.x, y: o.y };
      for (const t of theirs) {
        // (P.drift: the target moves in their turn - as if it went this share of its Move further off)
        const th = threatTo(at, t, { move: M0of.get(k) - P.drift * (t.move ?? 6), ranges: [], melee: true });
        if (th.engaged || !((th.charge ?? 0) >= P.stageMin)) continue;
        const pr = pair?.[k]?.[t.key];
        if (!((pr?.fMu ?? 0) > 0)) continue;
        list.push({ t: t.key, p: th.charge, mu: pr.fMu * share(u), v: ((pr.fSd ?? 0) * share(u)) ** 2, W: (pr.W ?? 1) * wshare(t) });
      }
    }
    return (o._next = list);
  };
  // (P.nextCost) what a charge next turn costs the unit: what the target strikes back (12.04, as a share of the unit) and
  // what reaches it where the charge ends (beside the target, the others of theirs) - by the unit's worth. Where it
  // ends is taken from where the unit stands now: once per unit and target.
  const costMemo = new Map();
  const costOf = (k, tk) => {
    const key = `${k}>${tk}`;
    if (!costMemo.has(key)) {
      const u = unitOf.get(k), t = byT.get(tk), bk = pair?.[tk]?.[k];
      const back = Math.min(1, ((bk?.fMu ?? 0) * share(t)) / Math.max(0.5, (bk?.W ?? 1) * wshare(u)));
      const L = Math.hypot(t.x - u.x, t.y - u.y) || 1, g = unitGap(u, t), step = Math.max(0, g - 0.5);
      const row = rowAt(u, u.x + (t.x - u.x) / L * step, u.y + (t.y - u.y) / L * step, tk);
      costMemo.set(key, { back: P.backW * back * lossOf.get(k), open: P.riskW * (row.likely ?? row.focus ?? 0) * lossOf.get(k) });
    }
    return costMemo.get(key);
  };
  // the chance one of theirs charges it first (in combat when my turn comes): their units that reach it, less those my
  // plan ties up this turn (a unit of theirs in combat with mine declares no charge, 11.02)
  const tiedOf = (o, lock) => {
    const row = o.threat?.[0]?.row;
    return row ? 1 - row.by.reduce((a, b) => a * (1 - (b.charge ?? 0) * (1 - (lock.get(b.key) ?? 0))), 1) : 0;
  };
  const lockOf = () => {
    const lock = new Map();
    for (const [, o] of chosen) {
      if (o.kind === 'charge') lock.set(o.target, 1 - (1 - (lock.get(o.target) ?? 0)) * (1 - (o.p ?? 0)));
      for (const tk of o.locks ?? []) lock.set(tk, 1);
    }
    return lock;
  };
  // (a unit that could charge the target this turn, from where it stands now: waiting is only worth it to go in together
  // with one that cannot yet - when every unit on a target could go now, they go now, and waiting counts for nothing)
  const nowMemo = new Map();
  const canNow = (k, tk) => {
    const key = `${k}>${tk}`;
    if (!nowMemo.has(key)) {
      const u = unitOf.get(k), cn = can.get(k), t = byT.get(tk);
      nowMemo.set(key, !!(cn?.canCharge && u.melee && t && (threatTo(u, t, { move: cn.canMove ? u.move ?? 6 : 0, ranges: [], melee: true }).charge ?? 0) >= P.chargeMin));
    }
    return nowMemo.get(key);
  };
  const nextTurn = (att, rk) => {
    if (!(P.alpha > 0) || !(K.myTurnsLeft > 0)) return { total: 0, on: new Map() };
    const cands = [], lock = lockOf();
    for (const [k, o] of chosen) {
      const list = nextOf(k, o);
      if (!list.length) continue;
      o._tied = tiedOf(o, lock);
      const q0 = (1 - (rk.get(k) ?? 0)) * (1 - o._tied);
      if (q0 > 0.02) cands.push({ k, list, q0, solo: Math.max(...list.map(x => x.p * x.mu * worthOf.get(x.t))) });
    }
    const T = new Map();
    let total = 0;
    if (!cands.length) return { total, on: T };
    const tgt = (tk, W) => { let x = T.get(tk); if (!x) { const now = att.on.get(tk); x = { W: W * (1 - (now?.frac ?? 0)), worth: worthOf.get(tk) * (1 - (now?.pk ?? 0)), parts: [], by: [], cost: [] }; T.set(tk, x); } return x; };
    // (what the units on a target pay: the blow back while it lives, and what reaches them where they end)
    const paid = (g, ps, cs) => { if (!(P.nextCost > 0) || !cs.length) return 0; const pk = ps.length ? killChance(ps, g.W) : 0; return cs.reduce((a, c) => a + c.q * (c.back * (1 - pk) + c.open), 0); };
    const partOf = (q, x) => ({ mu: q * x.mu, v: q * x.v + q * (1 - q) * x.mu ** 2 });
    cands.sort((a, b) => b.solo - a.solo);
    for (const cd of cands) {
      let top = null;
      for (const x of cd.list) {
        const g = tgt(x.t, x.W);
        if (!(g.W > 0.05) || !(g.worth > 1e-9)) continue;
        const part = partOf(cd.q0 * x.p, x), val = (ps) => (!ps.length ? 0 : P.nextKill > 0 ? killChance(ps, g.W) : dealt(ps, g.W).v);
        const cs = P.nextCost > 0 ? { q: cd.q0 * x.p, ...costOf(cd.k, x.t) } : null;
        const gain = (val([...g.parts, part]) - val(g.parts)) * g.worth - (cs ? paid(g, [...g.parts, part], [...g.cost, cs]) - paid(g, g.parts, g.cost) : 0);
        if (!top || gain > top.gain + 1e-9) top = { g, part, gain, t: x.t, p: cd.q0 * x.p, cs };
      }
      if (!top || !(top.gain > 1e-9)) continue;
      top.g.parts.push(top.part); top.g.by.push({ k: cd.k, p: top.p, now: canNow(cd.k, top.t) }); if (top.cs) top.g.cost.push(top.cs);
    }
    for (const [, x] of T) {
      if (!x.parts.length) continue;
      if (!x.by.some(b => !b.now)) { x.parts = []; x.by = []; continue; }
      const d = dealt(x.parts, x.W); x.pk = d.pk; total += P.alpha * Math.max(0, (P.nextKill > 0 ? d.pk : d.v) * x.worth - paid(x, x.parts, x.cost));
    }
    return { total, on: T };
  };
  const valueOfState = (parts = false) => {
    const att = attacks(), rk = risks(att.rem), op = ocPlan(rk), { oc } = op, nx = nextTurn(att, rk);
    const owner = {}, keep = {};
    let prog = 0, loss = 0;
    for (const o of objs) {
      const th = K.theirOc[o.id];
      owner[o.id] = oc[o.id] > th ? me : th > oc[o.id] ? K.opp : null;
      keep[o.id] = keepPlan(o, op);
      // OC that does not flip it yet still counts for something (a second unit completes it)
      if (owner[o.id] !== me && oc[o.id] > 0 && th > 0) prog += P.progress * objWorth[o.id] * Math.min(1, oc[o.id] / (th + 1));
    }
    for (const [k, r] of rk) loss += r * lossOf.get(k);
    // what each unit's own choice is worth besides (a move towards an objective for a later turn): only as far as the unit
    // is still there to finish it
    // (the more of mine walk to one objective, the less each adds: the first counts in full, the second half, ...)
    let ownSum = 0;
    const walking = new Map();
    const walks = (id, k, w) => { if (!(w > 0)) return; if (!walking.has(id)) walking.set(id, []); walking.get(id).push({ k, w }); };
    for (const x of walked) walks(x.stage, x.k, x.w);
    for (const [k, o] of chosen) {
      // (a unit that ends on an objective holds that one: it is not on its way to another)
      if (o.stage && !o.objs.length) walks(o.stage, k, stageWorth(unitOf.get(k), o));
    }
    for (const [id, list] of walking) {
      if (list.length > 1) list.sort((a, b) => b.w - a.w);
      const f = stageOwn(id, owner);
      for (let i = 0; i < list.length; i++) ownSum += f * list[i].w / (1 + i) * (1 - P.stageLive * (rk.get(list[i].k) ?? 0));
    }
    const total = K.stateValue(owner, keep) + prog + att.total - P.riskW * loss + P.counter * (rk.counter ?? 0) + ownSum + nx.total;
    return parts ? { total, state: K.stateValue(owner, keep), prog, attacks: att.total, loss: -P.riskW * loss, counter: P.counter * (rk.counter ?? 0), stage: ownSum, next: nx.total, keep, owner, risks: Object.fromEntries(rk) } : total;
  };

  // ---- choose: from a starting plan, the unit that gains most by doing something else changes first; then each unit is
  // looked at again with the others fixed. Twice: from "everybody stays" and from "everybody attacks what it can" (what
  // only several units together can do is not found one unit at a time), and the better plan is kept.
  const order = [...mine].sort((a, b) => (b.points ?? 0) - (a.points ?? 0));
  const pick = (u) => {
    const before = chosen.get(u.key);
    let best = null;
    const scored = [];
    for (const o of options.get(u.key)) {
      chosen.set(u.key, o);
      const v = valueOfState();
      scored.push({ o, v });
      if (!best || v > best.v + 1e-9) best = { o, v };
    }
    chosen.set(u.key, before);
    return { best, scored };
  };
  const setTo = (u, o) => { chosen.set(u.key, o); };
  const totalOf = () => valueOfState();
  const solve = (init) => {
    chosen = new Map();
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
    return { chosen: new Map(chosen), detail, total: totalOf() };
  };
  const eager = (u) => {
    let top = null;
    for (const o of options.get(u.key)) { const v = o.melee ? o.melee.p * dealt([o.melee.part], o.melee.W).v * worthOf.get(o.melee.t) : 0; if (v > (top?.v ?? 0.05)) top = { o, v }; }
    return top?.o ?? options.get(u.key)[0];
  };
  // (and from "everybody waits where it charges best next turn": what only several units together can do next turn is
  // not found one unit at a time either)
  const ready = (u) => {
    let top = null;
    for (const o of options.get(u.key)) { if (!o.wait) continue; const x = nextOf(u.key, o).find(n => n.t === o.wait); const v = x ? x.p * (1 - tiedOf(o, new Map())) * dealt([{ mu: x.mu, v: x.v }], x.W).v * worthOf.get(x.t) : 0; if (v > (top?.v ?? 0.05)) top = { o, v }; }
    return top?.o ?? options.get(u.key)[0];
  };
  // (and from "the charges go in together": the units that can charge are shared out over the targets as focus fire is
  // (focusPlan) - several on one target where only several destroy it - each with its likeliest charge at its target.
  // Next turn's charges of units that waited for each other are found here: one unit at a time, each goes its own way)
  const group = (() => {
    if (!(P.groupStart > 0)) return null;
    const hits = new Map();
    for (const u of mine) for (const o of options.get(u.key)) {
      if (o.kind !== 'charge' || !o.melee) continue;
      const m = o.melee;
      let h = hits.get(m.t);
      if (!h) { h = { key: m.t, wounds: m.W, by: [] }; hits.set(m.t, h); }
      const prev = h.by.find(b => b.key === u.key);
      if (prev && prev.p >= m.p) continue;
      const b = { key: u.key, o, p: m.p, part: { mu: m.p * m.part.mu, v: m.p * (m.part.v ?? 0) + m.p * (1 - m.p) * m.part.mu ** 2 } };
      if (prev) Object.assign(prev, b); else h.by.push(b);
    }
    if (!hits.size) return null;
    const plan = focusPlan([...hits.values()], (t) => worthOf.get(t.key));
    const pick = new Map();
    for (const x of plan) if (x.by.length >= 2) for (const b of x.by) pick.set(b.key, b.o);
    return pick.size ? (u) => pick.get(u.key) ?? options.get(u.key)[0] : null;
  })();
  // (and from "the units that waited for a target last turn charge it together", c.intent = last plan's `next`: the
  // group is tried as a group - one unit at a time, each would go its own way)
  const intent = (() => {
    if (!(P.intent > 0) || !(c.intent ?? []).length) return null;
    const pick = new Map();
    for (const g of c.intent) {
      if (!byT.has(g.target)) continue;
      const list = (g.by ?? []).map(k => (options.get(k) ?? []).filter(o => o.kind === 'charge' && o.target === g.target).sort((a, b) => (b.p ?? 0) - (a.p ?? 0))[0] ? [k, options.get(k).filter(o => o.kind === 'charge' && o.target === g.target).sort((a, b) => (b.p ?? 0) - (a.p ?? 0))[0]] : null).filter(Boolean);
      if (list.length >= 2) for (const [k, o] of list) if (!pick.has(k)) pick.set(k, o);
    }
    return pick.size ? (u) => pick.get(u.key) ?? options.get(u.key)[0] : null;
  })();
  const runs = [solve((u) => options.get(u.key)[0])];
  if (intent) runs.push(solve(intent));
  if (mine.some(u => eager(u) !== options.get(u.key)[0])) runs.push(solve(eager));
  if (group) runs.push(solve(group));
  if (P.alpha > 0 && mine.some(u => ready(u) !== options.get(u.key)[0])) runs.push(solve(ready));
  const bestRun = runs.reduce((a, r) => (r.total > a.total + 1e-9 ? r : a));
  chosen = bestRun.chosen;
  const detail = bestRun.detail;
  // (params.trace = a unit's key: what each of its options is worth, part by part, with the rest of the plan as chosen)
  let trace = null;
  if (params.trace && options.has(params.trace)) {
    const was = chosen.get(params.trace);
    trace = options.get(params.trace).map(o => { chosen.set(params.trace, o); const v = valueOfState(true); return { id: o.id, kind: o.kind, x: o.x, y: o.y, dist: o.dist, p: o.p ?? 1, ...(o.adv ? { adv: true, roll: o.roll ?? null } : {}), why: o.why ?? [], ...(o.mx != null ? { mx: o.mx, my: o.my, moveDist: o.moveDist ?? 0, need: o.need } : {}), ...(o.objP ? { objP: o.objP } : {}), chosen: o === was, ...v }; });
    chosen.set(params.trace, was);
  }

  // ---- units of mine do not end on each other: a move that would end on the bases of a unit already settled ends beside
  // or behind them - still clear of their models, in range of the objectives it was sent to, no further from what it shoots
  // or charges, and within the same move. Settled first: what does not move; then the units sent onto an objective or into
  // a charge; then the rest, the one that ends furthest from where the army stands first (the others queue up behind it).
  // A unit is a block of bases here: where there is no room for the block within 6", the two are left on each other
  if (P.apart > 0) {
    const basesAt = (u, x, y) => u.models.map(m => ({ x: x + m.dx, y: y + m.dy, r: ext(m.fp) }));
    const going = (u) => { const o = chosen.get(u.key); return can.get(u.key).canMove && (o.mx != null ? o.moveDist ?? 0 : o.dist ?? 0) > 0.05; };
    const onOthers = (u, x, y, bases) => basesAt(u, x, y).some(a => bases.some(b => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < (a.r + b.r) ** 2 - 1e-9));
    const cx = mine.reduce((a, u) => a + u.x, 0) / Math.max(1, mine.length), cy = mine.reduce((a, u) => a + u.y, 0) / Math.max(1, mine.length);
    const tier = (u) => { const o = chosen.get(u.key); return o.mx != null || (o.objs ?? []).length ? 0 : 1; };
    const ahead = (u) => { const o = chosen.get(u.key); return Math.hypot((o.mx ?? o.x) - cx, (o.my ?? o.y) - cy); };
    // the units that stay where they are first, then those sent onto an objective or into a charge (their place is
    // the point of the move), then the rest, the ones furthest ahead first
    const base = mine.filter(going).sort((a, b) => tier(a) - tier(b) || (tier(a) === 1 ? ahead(b) - ahead(a) : 0));
    const settle = (order) => {
      const friends = [], patch = new Map(), crowd = []; let cost = 0;
      for (const u of mine) if (!going(u)) friends.push(...basesAt(u, u.x, u.y));
      for (const u of order) {
        const o = chosen.get(u.key), chg = o.mx != null, ex = chg ? o.mx : o.x, ey = chg ? o.my : o.y, dist = chg ? o.moveDist ?? 0 : o.dist ?? 0;
        let end = { x: ex, y: ey };
        if (onOthers(u, ex, ey, friends)) {
          const M = u.move ?? 6, lim = o.adv ? (o.roll ? M + o.roll : dist) : Math.max(M, dist);
          const bent = Math.max(0, dist - Math.hypot(ex - u.x, ey - u.y)), far = (px, py) => Math.hypot(px - u.x, py - u.y) + bent;
          const keep = chg ? onObjs(u, ex, ey) : o.objs.map(id => objOf.get(id)).filter(Boolean);
          const aim = byT.get(chg ? o.target : o.shots?.[0]?.t), aimGap = aim ? unitGap({ ...u, x: ex, y: ey }, aim) : 0;
          const ok = (px, py) => far(px, py) <= lim + 1e-6 && keep.every(q => objectiveGap({ ...u, x: px, y: py }, q, pieces) <= 0)
            && (!aim || unitGap({ ...u, x: px, y: py }, aim) <= (chg ? Math.max(aimGap, o.need - 1e-6) : aimGap + 1)) && clearAt(u, px, py);
          const sp = beside(u, ex, ey, friends, ok, 6);
          if (sp && chg) {
            // (the charge is rolled from the new place: straight at the target, the bases half an inch apart)
            const t = byT.get(o.target), g = unitGap({ ...u, x: sp.x, y: sp.y }, t), L = Math.hypot(t.x - sp.x, t.y - sp.y) || 1, step = Math.max(0, g - 0.5), md = far(sp.x, sp.y);
            const x = sp.x + (t.x - sp.x) / L * step, y = sp.y + (t.y - sp.y) / L * step;
            patch.set(u.key, { mx: sp.x, my: sp.y, moveDist: md, x, y, ex: x, ey: y, dist: md + step, apart: true, note: 'set down beside your other units there' });
            end = { x: sp.x, y: sp.y }; cost += sp.d;
          } else if (sp) {
            patch.set(u.key, { x: sp.x, y: sp.y, dist: far(sp.x, sp.y), apart: true, note: 'set down beside your other units there' });
            end = { x: sp.x, y: sp.y }; cost += sp.d;
          } else {
            // no room beside them: a unit on its way somewhere stops short on its line, where it stands clear
            let short = null;
            if (!chg && !keep.length && o.to) { const way = wayTo(u, o.to[0], o.to[1], pieces); for (let d = dist - 0.5; !short && d > 0.05; d -= 0.5) { const tw = towards(u, o.to[0], o.to[1], d, pieces, way); if (tw.dist > 0.05 && !onOthers(u, tw.x, tw.y, friends) && clearAt(u, tw.x, tw.y)) short = tw; } }
            // (an Advance cut to no more than its Move is a normal move: it can still shoot)
            // ... when that still makes most of the move (a unit left far behind for want of room as a block is worse
            // advice than its move with its models set where they fit: the player arranges them, the plan cannot)
            if (short && short.dist >= P.shortMin * dist) { patch.set(u.key, { x: short.x, y: short.y, dist: short.dist, apart: true, short: true, ...(o.adv && short.dist <= M + 1e-6 ? { adv: false } : {}), note: 'stops short: your other units are in the way further on' }); end = { x: short.x, y: short.y }; cost += Math.hypot(short.x - ex, short.y - ey); }
            else { patch.set(u.key, { crowd: true, note: 'tight there: fit its models in around your others' }); crowd.push(u.key); cost += short ? Math.hypot(short.x - ex, short.y - ey) : 30; }
          }
        }
        friends.push(...basesAt(u, end.x, end.y));
      }
      return { patch, crowd, cost, order };
    };
    let best = settle(base);
    // the unit pushed furthest from where the plan wanted it is set down first instead, and the others find their
    // places round it: kept while the units end nearer to where the plan wanted them
    const pushed = (r, u) => { const pt = r.patch.get(u.key), o = chosen.get(u.key); return !pt ? 0 : pt.crowd ? 30 : Math.hypot((pt.mx ?? pt.x) - (o.mx ?? o.x), (pt.my ?? pt.y) - (o.my ?? o.y)); };
    for (let n = 0; n < 3 && best.cost > 3; n++) {
      const worst = best.order.reduce((a, u) => (pushed(best, u) > pushed(best, a) ? u : a), best.order[0]);
      if (best.order[0] === worst) break;
      const next = settle([worst, ...best.order.filter(u => u !== worst)]);
      if (next.cost < best.cost - 0.5) best = next; else break;
    }
    for (const [key, pt] of best.patch) Object.assign(chosen.get(key), pt, { _next: null });
  }

  // ---- the targets, for the positions the plan gives
  const { kills, targets } = coachTargets({ ...c, mine: mine.map(u => {
    const o = chosen.get(u.key);
    return { ...u, x: o.mx ?? o.x, y: o.my ?? o.y, move: 0, moveLeft: 0, shootMove: 0, movedFar: (o.moveDist ?? o.dist) + can.get(u.key).was > 3, noShoot: !!(o.fallback || (o.adv && !(u.assaultRanges?.length)) || !can.get(u.key).canShoot), noCharge: o.kind !== 'charge', chargeOnly: o.kind === 'charge' ? new Set([o.target]) : null };
  }) }, params, K);

  const att = attacks(), rkEnd = risks(att.rem), opEnd = ocPlan(rkEnd), { oc } = opEnd, nxEnd = nextTurn(att, rkEnd);
  // next turn's charges, unit by unit: { target, p (it is still there, not in combat, and gets in), with (the others on it), pk (the target destroyed, all of them together) }
  const readyOf = new Map();
  for (const [tk, x] of nxEnd.on) for (const b of x.by) readyOf.set(b.k, { target: tk, p: b.p, with: x.by.filter(q => q.k !== b.k).map(q => q.k), pk: x.pk ?? 0 });
  // what a charge does besides its fight: their unit is in combat when their turn comes, and one that Falls Back does not
  // shoot or charge (09.07). Read off the plan itself: what my other units lose in their turn with this charge tying
  // nothing up (was) and with it (now: the plan's own figure) - everything else as it is: where the units end, what my
  // attacks remove. The plan thins their attacks by the chance of the roll; a roll that fails ties nothing up, so the
  // figure given is never under that share of what it was (64% and a 72% charge: not "0%", 18%).
  const tie = new Map();
  for (const u of mine) {
    const o = chosen.get(u.key);
    if (o.kind !== 'charge' || !(P.lock > 0)) continue;
    const off = risks(att.rem, u.key), p = Math.max(0, Math.min(1, o.p ?? 0));
    const saved = mine.filter(q => q.key !== u.key).map(q => { const was = off.get(q.key) ?? 0; return { unit: q.key, name: q.name, now: Math.max(rkEnd.get(q.key) ?? 0, (1 - p) * was), was }; })
      .filter(x => x.was - x.now >= 0.08).sort((a, b) => (b.was - b.now) - (a.was - a.now)).slice(0, 2);
    if (saved.length) tie.set(u.key, saved);
  }
  const moves = mine.map(u => {
    const o = chosen.get(u.key), sc = detail.get(u.key) ?? [];
    const mineV = sc.find(x => x.o === o)?.v ?? 0;
    const alt = sc.filter(x => x.o !== o).sort((a, b) => b.v - a.v).slice(0, 2).map(x => ({ id: x.o.id, kind: x.o.kind, label: x.o.label ?? '', value: x.v - mineV }));
    const why = [...(o.why ?? [])];
    let fight = null;
    if (o.melee) {
      // (the figures of the fight itself: "if it gets in". What all my attacks on the target do together, the chance of every
      // charge counted in, is the target's own line - on.get(target))
      const j = att.on.get(o.melee.t), d1 = dealt([o.melee.part], o.melee.W), others = (j?.by ?? []).filter(k => k !== u.key).length;
      const backShare = (1 - d1.pk) * Math.min(1, o.melee.back * (1 - (o.melee.first ? 1 : 0.5) * d1.frac) / Math.max(0.5, o.melee.Wu));
      fight = { target: o.melee.t, p: o.melee.p, kill: d1.pk, frac: d1.frac, back: backShare, others, all: j?.pk ?? d1.pk };
      why.push(`${o.kind === 'charge' ? `if the charge comes off (${Math.round(o.melee.p * 100)}%), ` : ''}it destroys the target ${Math.round(d1.pk * 100)}% of the time by itself${others && j ? `; with the ${others} other unit${others > 1 ? 's' : ''} of yours on it, charge rolls counted, ${Math.round(j.pk * 100)}%` : ''}${backShare > 0.15 ? `; about ${Math.round(backShare * 100)}% of it lost to what fights back` : ''}`);
      // (a charge that does not kill is made for what it stops: said first)
      const tied = tie.get(u.key);
      if (tied) {
        // (10.06: an engaged MONSTER / VEHICLE keeps shooting, at -1 to hit; 11.02: engaged, it declares no charge)
        const how = isVM(byT.get(o.melee.t) ?? {}) ? 'in combat it does not charge your others, 11.02; a MONSTER / VEHICLE still shoots them, at -1 to hit: 10.06' : 'in combat it does not shoot or charge your others, 09.07';
        const line = `it ties ${byT.get(o.melee.t)?.name ?? 'them'} up (${how}): ${tied.map(x => `about ${Math.round(x.now * 100)}% of ${x.name} lost in their turn, not ${Math.round(x.was * 100)}%`).join('; ')}${(o.p ?? 1) < 0.995 ? ' (the charge roll counted)' : ''}`;
        if ((j?.pk ?? d1.pk) < 0.25) why.unshift(line); else why.push(line);
      }
    }
    const holds = o.objs.map(id => objOf.get(id)).filter(Boolean);
    for (const ob of holds) {
      const th = K.theirOc[ob.id], d = K.dOf.get(ob.id);
      why.push(`${ob.label}: ${Math.round(oc[ob.id])} OC against ${Math.round(th)}${d && d.max > th ? `; they can bring ${Math.round(d.max)}` : ''}`);
    }
    // (placed to charge next turn: who, how likely, with whom)
    const rd = readyOf.get(u.key);
    if (rd) {
      const tn = byT.get(rd.target)?.name ?? rd.target, x = nextOf(u.key, o).find(n => n.t === rd.target);
      const line = `${o.wait ? 'waits here to charge' : 'in reach to charge'} ${tn} next turn: ${Math.round((x?.p ?? 0) * 100)}% it gets in (its move and the roll)${o._tied > 0.03 ? `; ${Math.round(o._tied * 100)}% they charge it first` : '; out of reach of their charges'}${rd.with.length ? `; with ${rd.with.map(k => unitOf.get(k)?.name ?? k).join(', ')}, ${tn} destroyed ${Math.round(rd.pk * 100)}% of the time` : `; ${tn} destroyed ${Math.round(rd.pk * 100)}% of the time`}`;
      if (o.wait) why.unshift(line); else why.push(line);
    }
    // (where it is set down, when not where it was first sent: after what the move is for)
    if (o.note) why.push(o.note);
    const kind = o.kind === 'stay' ? (holds.length ? 'hold' : 'stay') : o.kind;
    return { unit: u.key, name: u.name, kind, label: (o.wait && rd ? byT.get(rd.target)?.name : null) ?? o.label ?? holds[0]?.label ?? '', x: o.x, y: o.y, dist: o.dist ?? 0, ...(o.obj ? { obj: o.obj } : holds[0] && kind === 'hold' ? { obj: holds[0].id } : {}),
      ...(o.target ? { target: o.target } : {}), ...(o.adv ? { adv: true, ...(o.roll ? { advRoll: o.roll, advP: o.p } : {}) } : {}), ...(o.chargeP != null ? { chargeP: o.chargeP, need: o.need } : {}), ...(o.fallback ? { fallback: true } : {}), ...(o.mx != null ? { mx: o.mx, my: o.my, moveDist: o.moveDist ?? 0 } : {}),
      ...(o.stage ? { stage: o.stage } : {}), ...(o.wait ? { wait: rd?.target ?? o.wait } : {}), ...(rd ? { ready: rd } : {}), ...(o.safe ? { safe: true } : {}), ...(o.held ? { held: o.held } : {}), ...(o.apart ? { apart: true } : {}), ...(o.short ? { short: true } : {}), ...(o.crowd ? { crowd: true } : {}), ...(o.note ? { note: o.note } : {}), ...(tie.get(u.key) && o.melee ? { tie: tie.get(u.key).map(x => ({ unit: x.unit, now: x.now, was: x.was })) } : {}), fixed: !can.get(u.key).canMove,
      holds: holds.map(h => h.id), risk: rkEnd.get(u.key) ?? 0, value: mineV - (sc[0]?.v ?? mineV), why, alt, shoot: targets.get(u.key) ?? null, fight };
  });
  // (12.04) the order to fight in: where striking first saves most (fightOrder)
  let fightFirst = null;
  if (P.fightOrder > 0) {
    const rows = mine.filter(u => chosen.get(u.key).melee && !c.done?.fought?.[u.key]).map(u => {
      const o = chosen.get(u.key), m = o.melee;
      return { key: u.key, target: m.t, first: o.kind === 'charge' || !!m.first, frac: dealt([m.part], m.W).frac, back: m.back / Math.max(0.5, m.Wu), loss: lossOf.get(u.key), worth: worthOf.get(m.t) };
    });
    const order = fightOrder(rows), byKey = new Map(order.map(r => [r.key, r]));
    for (const m of moves) { const r = byKey.get(m.unit); if (r && m.fight) { m.fight.order = r.order; m.fight.gain = r.gain; m.fight.first = r.first; } }
    if (order.length > 1) fightFirst = order[0].key;
  }
  // the table as the plan leaves it: who controls what and how sure that is, what they do to me next, what it scores
  const owner = {}, keep = {};
  const objectives = objs.map(o => {
    const th = K.theirOc[o.id], d = K.dOf.get(o.id), side = (x) => (x === me ? 'me' : x === K.opp ? 'them' : null);
    owner[o.id] = oc[o.id] > th ? me : th > oc[o.id] ? K.opp : null;
    keep[o.id] = keepPlan(o, opEnd);
    return { id: o.id, label: o.label, mine: oc[o.id], theirs: th, owner: side(owner[o.id]), was: side(K.owner0[o.id]), keep: owner[o.id] === me ? keep[o.id] : 0, bring: d?.max ?? th, bringAll: d?.maxHeld ?? d?.maxAll ?? th,
      movers: (d?.movers ?? []).slice(0, 4).map(m => ({ key: m.key, name: m.name, oc: m.oc, via: m.via, need: m.need, p: m.p })) };
  });
  const nameOf = (k) => unitOf.get(k)?.name ?? byT.get(k)?.name ?? k;
  const threats = (rkEnd.rows ?? []).map(x => ({ unit: x.unit, name: nameOf(x.unit), loss: x.loss, p: x.p, by: x.by.map(k => ({ key: k, name: nameOf(k) })) })).sort((a, b) => b.loss * lossOf.get(b.unit) - a.loss * lossOf.get(a.unit));
  const score = K.scoreOf(owner, keep);

  // ---- what they can answer with in my turn (the core stratagems, by the CP they have: c.cp.them, unknown = any);
  // `when` is the phase of mine it is played in (Overwatch and Rapid Ingress at the end of my Movement phase, Heroic
  // Intervention at the end of my Charge phase, Counteroffensive in the fight)
  const answers = [];
  const theirCp = c.cp?.them ?? null, cpFor = (n) => theirCp == null || theirCp >= n;
  const short = (n) => String(n ?? '').split(' + ')[0];
  const endOf = (u) => { const o = chosen.get(u.key); return { ...u, x: o.mx ?? o.x, y: o.my ?? o.y }; };
  if (cpFor(1) && moving) {
    // (15.08 / 15.09) Fire Overwatch, at the end of my Movement phase: one unengaged unit of theirs snap-shoots a unit of
    // mine it can see within 24" (hits on unmodified 6s only) - the unit of mine it costs most
    // (15.08 "One friendly unengaged unit (excluding TITANIC units)"; 01.07: nor a battle-shocked unit - overwatchMay)
    const at = mine.map(endOf).filter(u => !engagedWith(u, theirs).length);
    const guns = theirs.filter(t => (t.ranges ?? []).length && overwatchMay(t) && !engagedWith(t, mine.map(endOf)).length).map(t => ({ ...t, move: 0, moveLeft: 0, shootMove: 0, noCharge: true }));
    let top = null;
    if (at.length && guns.length) for (const row of turnThreats(at, guns, pair, { pieces })) {
      const u = unitOf.get(row.key), au = at.find(q => q.key === row.key);
      for (const b of row.by) {
        const t = byT.get(b.key), mu = (b.sp?.mu ?? 0) * snapShare(pair?.[b.key]?.[row.key]);
        if (!b.shoot?.now || !(mu >= 0.3) || !t || unitGap(au, t) > OVERWATCH_RANGE) continue;
        const v = Math.min(1, mu / Math.max(0.5, row.wounds)) * lossOf.get(u.key);
        if (!top || v > top.v) top = { u, t, mu, W: row.wounds, v, moved: (chosen.get(u.key).moveDist ?? chosen.get(u.key).dist ?? 0) > 0.05 };
      }
    }
    if (top) answers.push({ kind: 'overwatch', when: 'movement', cp: 1, unit: top.u.key, by: top.t.key, mu: top.mu, wounds: top.W,
      text: `Fire Overwatch (1 CP): ${short(top.t.name)} snap-shoots ${short(top.u.name)}${top.moved ? ' where its move ends' : ''} (hits on 6s only: about ${top.mu.toFixed(1)} of its ${Math.round(top.W)} wounds)` });
    // (15.07 "One friendly unit that is in strategic reserves (excluding AIRCRAFT)")
    const ingress = (c.reserves?.theirs ?? []).filter(ingressMay);
    if ((c.round ?? 1) >= 2 && (c.round ?? 1) <= 3 && ingress.length)
      answers.push({ kind: 'rapid-ingress', when: 'movement', cp: 1, text: `Rapid Ingress (1 CP): ${ingress.slice(0, 2).map(r => short(r.name)).join(', ')}${ingress.length > 2 ? ` and ${ingress.length - 2} more` : ''} can arrive from reserves, more than 8" from your units` });
  }
  if (cpFor(1) && (ph === 'movement' || ph === 'shooting')) {
    // Smokescreen, at the start of my Shooting phase: a SMOKE unit of theirs that I mean to shoot gets the benefit of cover
    // (13.08: my Ballistic Skill against it is one worse)
    const shot = new Set(targets.values());
    // (01.07: a battle-shocked unit is not targeted with a stratagem by its player)
    const smoke = theirs.filter(t => shot.has(t.key) && !t.shocked && (t.keywords ?? []).some(k => /^SMOKE$/i.test(k)));
    if (smoke.length) answers.push({ kind: 'smokescreen', when: 'shooting', cp: 1, by: smoke[0].key, text: `Smokescreen (1 CP): ${smoke.slice(0, 2).map(t => short(t.name)).join(' or ')} gets the benefit of cover this phase: your shots at it hit one worse` });
  }
  const charging = mine.filter(u => chosen.get(u.key).kind === 'charge' && (chosen.get(u.key).p ?? 0) >= 0.25 && !c.done?.charged?.[u.key])
    .sort((p, q) => lossOf.get(q.key) - lossOf.get(p.key));
  // (where my units stand once the charges that are likelier made than not have been made)
  const charged = mine.map(u => { const o = chosen.get(u.key); return o.kind === 'charge' && (o.p ?? 0) >= 0.5 ? { ...u, x: o.x, y: o.y } : endOf(u); });
  if (cpFor(1) && ph !== 'fight') for (const u of charging) {
    // (15.11) Heroic Intervention, at the end of my Charge phase: a unit of theirs that is still unengaged then and within
    // 12" of my charger charges it (a VEHICLE only if it is a CHARACTER or a WALKER)
    const o = chosen.get(u.key), au = { ...u, x: o.x, y: o.y };
    const el = theirs.filter(e => e.key !== o.target && e.melee && !e.shocked && unitGap(e, au) <= HEROIC_RANGE && !engagedWith(e, charged).length
      && !((e.keywords ?? []).some(k => /^VEHICLE$/i.test(k)) && !(e.keywords ?? []).some(k => /^(CHARACTER|WALKER)$/i.test(k))));
    if (el.length) { answers.push({ kind: 'heroic', when: 'charge', cp: 1, unit: u.key, by: el[0].key, text: `Heroic Intervention (1 CP): ${el.slice(0, 2).map(e => short(e.name)).join(' or ')} can charge ${short(u.name)} once it has charged ${short(byT.get(o.target)?.name ?? o.label)}` }); break; }
  }
  const fighting = mine.filter(u => chosen.get(u.key).melee && !c.done?.fought?.[u.key]);
  // (15.12 "One friendly unit that is eligible to fight"; 01.07: not a battle-shocked one)
  if (cpFor(2) && fighting.length > 1 && fighting.some(u => !byT.get(chosen.get(u.key).melee.t)?.shocked)) answers.push({ kind: 'counteroffensive', when: 'fight', cp: 2, ...(fightFirst ? { unit: fightFirst } : {}),
    text: `Counteroffensive (2 CP): one of theirs fights straight after your first unit. Fight first with ${fightFirst ? short(unitOf.get(fightFirst)?.name) : 'the unit that must not be hit back'}` });

  // ---- my own core stratagems this turn, where they are worth a look (by the CP I have: c.cp.me, unknown = any)
  const tricks = [];
  const myCp = c.cp?.me ?? null, cpMine = (n) => myCp == null || myCp >= n;
  if (cpMine(1) && (ph === 'movement' || ph === 'shooting')) {
    // (15.05) Explosives, in my Shooting phase: an unengaged EXPLOSIVES / GRENADES unit that can shoot and has not Advanced picks one
    // unengaged enemy unit within 8" of and visible to one of its models - six D6, a mortal wound on each 4+
    // (01.07: not a battle-shocked unit of mine - I cannot target it with a stratagem; 09.07: not one that Fell Back)
    const ends = mine.map(endOf);
    let top = null;
    for (const u of mine) {
      const o = chosen.get(u.key);
      if (!(u.keywords ?? []).some(k => /^(EXPLOSIVES|GRENADES)$/i.test(k)) || u.shocked || o.adv || o.fallback || can.get(u.key).advanced || can.get(u.key).fell || c.done?.shot?.[u.key]) continue;
      const au = endOf(u);
      if (engagedWith(au, theirs).length) continue;
      for (const t of theirs) {
        if (unitGap(au, t) > EXPLOSIVES_RANGE || engagedWith(t, ends).length) continue;
        if (pieces?.length && !(unitSight(au, t, pieces, { range: EXPLOSIVES_RANGE }).attackersSeeing > 0)) continue;
        const Wt = Math.max(1, (pair?.[u.key]?.[t.key]?.W ?? t.wTot ?? t.total ?? 1) * wshare(t)), pk = explosivesAtLeast(Math.ceil(Wt - 1e-9));
        const v = ((1 - P.kill) * Math.min(1, 3 / Wt) + P.kill * pk) * worthOf.get(t.key);
        if (!top || v > top.v + 1e-9) top = { u, t, W: Wt, pk, v };
      }
    }
    if (top) {
      const n = Math.ceil(top.W - 1e-9), pct = Math.round(top.pk * 100);
      const how = n > 3 ? `3 of its ${n} wounds on average${top.pk >= 0.05 ? `, destroys it ${pct}% of the time` : ''}` : `it has ${n} wound${n === 1 ? '' : 's'} left: destroyed ${pct}% of the time`;
      tricks.push({ kind: 'explosives', when: 'shooting', cp: 1, unit: top.u.key, on: top.t.key, mu: Math.min(3, top.W), p: top.pk, wounds: top.W,
        text: `Explosives (1 CP): ${short(top.u.name)} on ${short(top.t.name)}, within 8" - six dice, a mortal wound on each 4+ (${how})` });
    }
  }

  // next turn's charges, target by target: { target, name, by: [unitKey], pk (destroyed, all of them together) }
  const next = [...nxEnd.on].filter(([, x]) => x.by.length).map(([tk, x]) => ({ target: tk, name: byT.get(tk)?.name ?? tk, by: x.by.map(b => b.k), pk: x.pk ?? 0 })).sort((a, b) => b.by.length - a.by.length || b.pk - a.pk);
  // ---- the go-turn check: each unit of theirs that can hit back - in reach of my units where they stood or where the
  // plan leaves them - and the answer the plan gives it: killed (likely destroyed), tied up (likely in combat with mine),
  // spaced out (in reach before, not after), or eaten (it hits back). Many "eaten" on a turn of charges: set up one more turn.
  const reachOf = (rows) => { const z = new Set(); for (const r of rows) for (const b of r.by ?? []) if ((b.part?.mu ?? b.mu ?? 0) > 1e-3) z.add(b.key); return z; };
  const before = reachOf(mine.map(u => options.get(u.key)?.[0]?.threat?.[0]?.row).filter(Boolean));
  const after = reachOf([...chosen.values()].flatMap(o => (o.threat ?? []).filter(x => x.w > 0.05).map(x => x.row)));
  const tiedP = new Map();
  for (const [, o] of chosen) {
    if (o.kind === 'charge') tiedP.set(o.target, 1 - (1 - (tiedP.get(o.target) ?? 0)) * (1 - (o.p ?? 0)));
    for (const tk of o.locks ?? []) tiedP.set(tk, 1);
  }
  const goRows = theirs.filter(t => before.has(t.key) || after.has(t.key)).map(t => {
    const pk = 1 - (1 - (att.on.get(t.key)?.pk ?? 0)) * (1 - (att.overKill.get(t.key) ?? 0)), tp = tiedP.get(t.key) ?? 0;
    const answer = pk >= 0.5 ? 'kill' : tp >= 0.5 ? 'tie' : !after.has(t.key) ? 'space' : 'eat';
    return { unit: t.key, name: t.name, answer, pk, tied: tp, worth: worthOf.get(t.key) ?? 0 };
  }).sort((a, b) => b.worth - a.worth);
  const go = { rows: goRows, charges: [...chosen.values()].filter(o => o.kind === 'charge').length, eat: goRows.filter(r => r.answer === 'eat').length,
    over: [...att.on].filter(([, x]) => x.over).map(([tk, x]) => ({ target: tk, unit: x.over.k, into: x.over.q, p: x.over.p })) };
  return { moves, targets, kills, value: totalOf(), ctx: K, on: att.on, objectives, threats, score, answers, tricks, fightFirst, next, go, ...(trace ? { trace } : {}) };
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
  const worthT = (t) => Math.max(1, t.points ?? 1) * pf + (bonus[t.key] ?? 0);
  // every target a unit of mine can shoot now, with what its shooting there is worth: the unit with nothing else in its sights
  // shoots first (if the target falls early, the units that have another target are free for it)
  const sights = new Map();
  for (const row of hits) for (const b of row.by) if (b.shoot?.now && b.sp && (b.sp.mu ?? 0) > 0.05) {
    if (!sights.has(b.key)) sights.set(b.key, []);
    sights.get(b.key).push({ key: row.key, name: row.name, v: Math.min(1, b.sp.mu / Math.max(0.5, row.wounds)) * worthT(row) });
  }
  // (shootP / shootMu: what the shooting alone does to it - the units sent to charge it are not in these two)
  const kills = focusPlan(hits, worthT).map(k => {
    const sh = k.by.filter(b => b.shoot?.now && b.sp);
    const by = k.by.map(b => {
      const alt = b.shoot?.now && b.sp ? (sights.get(b.key) ?? []).filter(x => x.key !== k.key).sort((p, q) => q.v - p.v)[0] ?? null : null;
      return { key: b.key, name: b.name, shoot: b.shoot, charge: b.charge, engaged: b.engaged, mu: b.mu, sMu: b.shoot?.now && b.sp ? b.sp.mu : 0, ...(b.shoot?.now && b.sp ? { alt: alt?.v ?? 0, altKey: alt?.key ?? null } : {}) };
    });
    // the order to shoot it in: least to do elsewhere first, the bigger shot first among equals
    const ord = by.filter(b => b.alt != null).sort((p, q) => p.alt - q.alt || q.sMu - p.sMu);
    ord.forEach((b, i) => { b.order = i + 1; });
    return { ...k, why: why[k.key] ?? [], shootP: sh.length ? killChance(sh.map(b => b.sp), k.wounds) : 0, shootMu: sh.reduce((a, b) => a + (b.sp.mu ?? 0), 0), by };
  });
  const targets = new Map();
  for (const k of kills) for (const b of k.by) if (b.shoot) targets.set(b.key, k.key);
  return { kills, targets };
}

/** A plan as plain data (it comes back from a worker: no Map, no functions). */
export function plainPlan(plan) {
  return { moves: plan.moves, kills: plan.kills, value: plan.value, objectives: plan.objectives, threats: plan.threats, score: plan.score, answers: plan.answers ?? [], tricks: plan.tricks ?? [], fightFirst: plan.fightFirst ?? null, next: plan.next ?? [], go: plan.go ?? null,
    targets: Object.fromEntries(plan.targets), on: Object.fromEntries(plan.on) };
}

/** The coach as an arena policy. */
export function coachPolicy(params = {}) {
  // (the plan of my last turn, side by side: its `next` is this turn's c.intent - a new game, or a turn missed, starts afresh)
  const last = {};
  return {
    name: 'v2',
    plan: (c) => {
      const was = last[c.me], intent = was && c.round === was.round + 1 ? was.next : null;
      const plan = coachPlan(intent && !c.intent ? { ...c, intent } : c, params);
      last[c.me] = { round: c.round, next: plan.next ?? [] };
      return plan.moves;
    },
    targets: (c) => coachTargets(c, params).targets,
  };
}
