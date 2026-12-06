// Combat calculator engine — Warhammer 40,000 11th edition attack sequence,
// Monte Carlo. Pure module (no DOM, no dataset): the page's Web Worker and
// the node tests both import it.
//
// Rules implemented (core rules, wahapedia wh40k11ed, checked 2026-11-11):
//  05.01 Hit roll   — unmodified 1 fails, unmodified 6 (or critHit) = critical
//                     hit. Benefit of cover (13.08) WORSENS BS by 1 (a
//                     characteristic change, not capped like dice
//                     modifiers); BS/WS stays within 2+..6+.
//  05.02 Wound roll — S vs T chart 2+..6+, unmodified 1 fails, unmodified 6
//                     (or Anti-X Y+ / critWound) = critical wound.
//  02.02.01 Modifiers are cumulative; hit rolls and wound rolls "can never be
//                     modified by more than -1 or +1". Save rolls have no such
//                     limit (Sv itself cannot be better than 2+).
//  01.05 Re-rolls happen before modifiers; a die is re-rolled at most once.
//  05.03 Saves      — allocation groups (non-CHARACTER groups first, a group
//                     with a wounded model first; CHARACTER groups last); one
//                     save per wound, resolved LOWEST to HIGHEST against the
//                     current group. 05.04 Check Save Roll: an unmodified 1
//                     inflicts damage; else the result (after save-roll
//                     modifiers) against InSv; else the result modified by
//                     AP against Sv. AP never touches the InSv check.
//  05.04 Damage     — a wounded model in the group takes it first; excess
//                     damage on a destroyed model is lost; attacks past the
//                     last model are lost.
//  24.12 Feel No Pain — one roll per wound that would be lost.
//  24.10 Devastating Wounds — a critical wound ends the attack's sequence and
//                     inflicts mortal wounds equal to D, after normal damage;
//                     each critical wound damages at most ONE model (excess
//                     lost — no spill-over in 11e). The attack is never
//                     allocated, so a rule worded "each time an attack is
//                     allocated to this model, subtract 1 from the Damage
//                     characteristic" (04.02.02: step 1 of Inflict Damage)
//                     does not reduce those mortal wounds; a rule on the attack
//                     itself ("attacks that target this unit have -1 D") changes
//                     the weapon's D (04.01.04) and does.
//  02.02.01 Damage modifiers are cumulative: additions, then halving (rounded
//                     up), then subtractions; D is never less than 1.
//  06.02 Mortal wounds go to a wounded non-CHARACTER, then any
//                     non-CHARACTER, then wounded CHARACTER, then CHARACTER.
//  24.28 Precision  — the attacker selects ONE allocation group with a
//                     CHARACTER model; it is the current group until those
//                     attacks are resolved or it is destroyed, then the normal
//                     order applies (other CHARACTER groups stay last).
//                     24.28.01: Devastating Wounds mortal wounds of those
//                     attacks go to that group first.
//  24.02 Duplicated abilities are not cumulative: a granted [CLEAVE X] /
//                     [RAPID FIRE X] is not added to the weapon's own, the
//                     higher instance applies (mods.cleavePlus / rapidFirePlus
//                     are for rules worded "+1 to the value of that [CLEAVE]").
//  24.37.01 Torrent — a Torrent weapon cannot have Indirect Fire or Precision.
//  10.07 Indirect shooting — an unmodified hit roll of 1-5 fails; 1-3 when the
//                     unit remained stationary AND the target is visible to a
//                     friendly unit (mods.stationary and mods.spotted).
//  19.02 Attached units — attacks use the highest T among bodyguard models
//                     (leader models' T once only they remain).
//  Weapon abilities: Torrent, Lethal Hits, Sustained Hits X / DX, Twin-linked,
//  Devastating Wounds, Anti-X Y+, Blast X, Cleave X, Rapid Fire X, Melta X,
//  Heavy, Lance, Ignores Cover, Indirect Fire, Precision, Hazardous, Psychic.
//  24.16 Heavy      — +1 to hit when the unit is unengaged, was not set up this
//                     turn and no model moved more than 3" (mods.heavyOk; a
//                     unit that remained stationary qualifies too).
//  24.29 Psychic    — may ignore any or all modifiers to BS / WS and to the hit
//                     roll: the harmful ones are dropped (cover included).
//  24.39 Damaged    — a damaged model's attacks have -1 to hit (mods.damaged).
//  17.03 Shooting at an engaged MONSTER / VEHICLE: -1 to hit, except with
//                     close-quarters weapons of a unit engaged with it.
//  10.06 Close-quarters shooting — a MONSTER / VEHICLE model that shoots while
//                     its unit is engaged has -1 to hit, unless the attack is
//                     made with a close-quarters weapon at a unit its unit is
//                     engaged with (weapon.vm; mods.engaged, mods.engagedOther).
//  15.02 Command Re-roll on a save: one failed save re-rolled (defender).
//  15.09 Snap shooting (overwatch): hits only on an unmodified 6, no critical
//  hits, no hit re-rolls (Torrent still auto-hits).
//  22.05 Plunging Fire — a ranged attack from a terrain section 3" or more
//  high (or by a TOWERING model within 12") at a unit with models on ground
//  level IMPROVES BS by 1 (a characteristic change, like cover).

// ---------------------------------------------------------------------------
// RNG (seedable so tests are reproducible)

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Dice expressions: "3", "D6", "2D6+3", "D3+1"

export function parseDice(expr) {
  if (typeof expr === 'number') return { n: 0, sides: 0, plus: expr };
  const s = String(expr ?? '0').trim().toUpperCase().replace(/\s+/g, '');
  if (/^-?\d+$/.test(s)) return { n: 0, sides: 0, plus: parseInt(s, 10) };
  const m = s.match(/^(\d*)D(\d+)([+-]\d+)?$/);
  if (!m) return { n: 0, sides: 0, plus: parseInt(s, 10) || 0 };
  return { n: m[1] ? parseInt(m[1], 10) : 1, sides: parseInt(m[2], 10), plus: m[3] ? parseInt(m[3], 10) : 0 };
}

export function diceMean(d) {
  return d.n * (d.sides + 1) / 2 + d.plus;
}

function rollDice(d, rnd) {
  let t = d.plus;
  for (let i = 0; i < d.n; i++) t += 1 + Math.floor(rnd() * d.sides);
  return t;
}

const d6 = (rnd) => 1 + Math.floor(rnd() * 6);
const cap1 = (v) => Math.max(-1, Math.min(1, v));

export function woundThreshold(S, T) {
  if (S >= T * 2) return 2;
  if (S > T) return 3;
  if (S === T) return 4;
  if (S * 2 <= T) return 6;
  return 5;
}

// ---------------------------------------------------------------------------
// Scenario shape (all plain JSON so it crosses the worker boundary):
//
// scenario = {
//   phase: 'shooting' | 'fight',
//   attackers: [{
//     name,
//     mods: {                       // attacker-side, per attacking unit
//       hitMod, woundMod,           // dice-roll modifiers (net capped ±1 with defender's)
//       bsMod,                      // characteristic: +1 = worse (3+ -> 4+), -1 = better
//       apMod,                      // +1 = one point better AP (-1 -> -2)
//       damageMod,                  // + to D (after dice)
//       attacksMod,                 // + attacks per weapon copy
//       strengthMod,
//       rerollHits: 'none'|'ones'|'fail'|'noncrit',
//       rerollWounds: 'none'|'ones'|'fail'|'noncrit',
//       critHit: 6, critWound: 6,
//       lethal, sustained (0..), dev, twin, ignoresCover, precision,   // granted keywords
//       cleave, rapidFire,          // granted [CLEAVE X] / [RAPID FIRE X]: not added to the weapon's own (24.02)
//       cleavePlus, rapidFirePlus,  // "+N to the value of that [CLEAVE]" / [RAPID FIRE]: only for a weapon that has it
//       precisionTarget,            // 24.28: the CHARACTER group the attacker selects (group name or index);
//                                   // absent: the one that is easiest to destroy
//       halfRange, charged, stationary, overwatch, indirect,          // situation
//       spotted,                    // indirect shooting (10.07): the target is visible to one or more friendly units
//       heavyOk,                    // moved 3" or less, unengaged, not set up this turn (24.16)
//       damaged,                    // the attacking model is damaged: -1 to hit (24.39)
//       engaged,                    // this unit is engaged (close-quarters shooting, 10.06) ...
//       engagedOther,               // ... and shoots at a unit it is NOT engaged with (a MONSTER / VEHICLE may)
//       lethalVsDev: 'auto'|'roll',  // Lethal Hits choice (default auto-wound)
//     },
//     weapons: [{
//       name, count, melee,
//       vm,                         // carried by a MONSTER / VEHICLE model (10.06)
//       A, skill, S, AP, D,         // A/D dice strings; skill = BS/WS number (null => torrent)
//       kw: { torrent, lethal, sustained, sustainedDice, dev, twin, blast, cleave,
//             rapidFire (a number or dice: 1, 'D3', 'D6+3'), melta, heavy, lance, ignoresCover, indirect, precision,
//             hazardous, anti: [{keyword, threshold}] },
//     }],
//     allVehicleMonster,            // for hazardous mortal wounds (3 instead of 1)
//   }],
//   defender: {
//     name, keywords: [...UPPER],
//     groups: [{ name, count, W, Sv, InSv, T, character, woundsLeftFirst, fnp,
//               dr, drHalf,           // damage reduction when an attack is ALLOCATED to the model: -N (summed) / halved
//               drAtk, drAtkHalf }],  // damage reduction on the attack itself (also for Devastating Wounds' mortal wounds)
//     mods: {
//       cover,                      // benefit of cover vs ranged
//       hitMod, woundMod,           // defender-side dice modifiers (e.g. -1)
//       woundModIfSGreaterT,        // e.g. -1 only when S > T
//       saveMod,                    // modifier to save rolls ("+1 to save rolls"): the InSv check and the Sv check (05.04)
//       armourSaveMod,              // "add 1 to any armour saving throw": the Sv check only
//       apReduce,                   // worsen incoming AP by N (to max 0)
//       damageReduction: 0 | 1 | 'half',   // manual: on allocation, like dr
//       fnp, fnpMortal, fnpPsychic, // thresholds (0 = none)
//       invuln,                     // override / grant InSv to all groups (0 = none)
//       engagedMV,                  // the target is an engaged MONSTER / VEHICLE (17.03)
//       rerollOneSave,              // Command Re-roll: one failed save re-rolled this phase (15.02)
//     },
//   },
//   trials: 20000, seed,
// }

// Combine two modifier sets (unit-wide + one weapon's own, or manual + rules):
// numbers add (the engine caps dice modifiers later), flags OR, re-rolls take
// the stronger, critical thresholds the lower, keyword values the higher
// (24.02: [SUSTAINED HITS X], [CLEAVE X] and [RAPID FIRE X] are not cumulative).
const REROLL_RANK = { none: 0, ones: 1, fail: 2, noncrit: 3 };
export function mergeMods(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    if (v == null) continue;
    const cur = out[k];
    if (k === 'rerollHits' || k === 'rerollWounds') out[k] = (REROLL_RANK[v] ?? 0) > (REROLL_RANK[cur] ?? 0) ? v : (cur ?? v);
    else if (k === 'rerollDamage') out[k] = cur === true || v === true ? true : (v || cur || false);   // true (all) over 'ones'
    else if (k === 'critHit' || k === 'critWound') out[k] = Math.min(cur ?? 6, v);
    else if (k === 'sustained' || k === 'cleave' || k === 'rapidFire') out[k] = Math.max(cur ?? 0, v);
    else if (Array.isArray(v)) out[k] = [...(cur ?? []), ...v];
    else if (typeof v === 'boolean') out[k] = !!cur || v;
    else if (typeof v === 'number') out[k] = (cur ?? 0) + v;
    else out[k] = v;
  }
  return out;
}

function defaults(mods) {
  return {
    hitMod: 0, woundMod: 0, bsMod: 0, apMod: 0, damageMod: 0, attacksMod: 0, strengthMod: 0,
    rerollHits: 'none', rerollWounds: 'none', critHit: 6, critWound: 6,
    lethal: false, sustained: 0, dev: false, twin: false, ignoresCover: false, precision: false,
    lance: false, cleave: 0, rapidFire: 0,  // granted: [LANCE], [CLEAVE X], [RAPID FIRE X] (24.02: not cumulative)
    cleavePlus: 0, rapidFirePlus: 0,        // "+N to the value of that [CLEAVE]" / [RAPID FIRE] of a weapon that has it
    precisionTarget: null,                  // 24.28: the CHARACTER group selected (name or index)
    rerollOneHit: false, rerollOneWound: false, rerollOneDamage: false, // e.g. Command Re-roll: one die per unit
    rerollDamage: false,                    // true: re-roll damage rolls (re-rolled when below average); 'ones': a roll of 1
    ignoreHitMods: false, ignoreWoundMods: false, // "ignore any or all modifiers" -> drop the negative ones
    halfRange: false, charged: false, stationary: false, overwatch: false, indirect: false,
    spotted: false,                         // 10.07: the target is visible to one or more friendly units
    heavyOk: false, damaged: false, engaged: false, engagedOther: false,
    plunging: false,                        // 22.05 Plunging Fire: BS improved by 1 (ranged)
    lethalVsDev: 'auto',
    ...(mods ?? {}),
  };
}

function defDefaults(mods) {
  return {
    cover: false, hitMod: 0, woundMod: 0, woundModIfSGreaterT: 0, saveMod: 0, armourSaveMod: 0, apReduce: 0,
    damageReduction: 0, fnp: 0, fnpMortal: 0, fnpPsychic: 0, invuln: 0,
    engagedMV: false, rerollOneSave: false,
    ...(mods ?? {}),
  };
}

// The instance of an ability with a value that applies to a weapon (24.02: not cumulative, the controlling player
// selects one - the higher). own: the weapon's value, a number or dice ("D3", "D6+3"); granted: a number;
// plus: added to the weapon's own value only ("+1 to the value of that [RAPID FIRE]"). -> dice, or null: none.
function abilityDice(own, granted, plus) {
  const mine = own ? parseDice(own) : null;
  if (mine) mine.plus += plus || 0;
  const g = Number(granted) || 0;
  if (mine && diceMean(mine) >= g) return mine;
  return g > 0 ? { n: 0, sides: 0, plus: g } : mine;
}

// Pre-compute everything that does not depend on the dice.
function compile(scenario) {
  const def = scenario.defender;
  const dm = defDefaults(def.mods);
  const kwSet = new Set((def.keywords ?? []).map(k => String(k).toUpperCase()));
  const groups = (def.groups ?? []).filter(g => g.count > 0).map((g, i) => ({
    idx: i,
    name: g.name,
    count: g.count,
    W: g.W,
    Sv: Math.max(2, g.Sv ?? 7),
    InSv: dm.invuln ? Math.min(dm.invuln, g.InSv || 7) : (g.InSv || 0),
    T: g.T,
    character: !!g.character,
    woundsLeftFirst: g.woundsLeftFirst ?? null,
    // per-group damage reduction (e.g. Praesidium Shield models): on allocation (dr / drHalf; 'half' as dr is the
    // older form of drHalf) and on the attack itself (drAtk / drAtkHalf)
    dr: typeof g.dr === 'number' ? g.dr : 0, drHalf: !!g.drHalf || g.dr === 'half',
    drAtk: typeof g.drAtk === 'number' ? g.drAtk : 0, drAtkHalf: !!g.drAtkHalf || g.drAtk === 'half',
    fnp: g.fnp || 0,        // per-group Feel No Pain (e.g. a leader's own FNP)
    ptsPerModel: g.ptsPerModel || 0, // for "points removed"
  }));
  const attackers = (scenario.attackers ?? []).map(a => {
    const unitMods = defaults(a.mods);
    const weapons = (a.weapons ?? []).filter(w => (w.count ?? 0) > 0).map(w => {
      const kw = w.kw ?? {};
      // per-weapon modifiers (e.g. a Leader's "this model's attacks have +1 to hit")
      const m = w.mods ? defaults(mergeMods(unitMods, w.mods)) : unitMods;
      const melee = !!w.melee;
      const torrent = !!kw.torrent || w.skill == null;
      return {
        name: w.name,
        count: w.count,
        melee,
        A: parseDice(w.A),
        D: parseDice(w.D),
        skill: kw.torrent || w.skill == null ? null : Number(w.skill),
        S: Number(w.S) + (m.strengthMod || 0),
        AP: Math.abs(Number(w.AP) || 0),
        torrent,
        lethal: !!kw.lethal || m.lethal,
        sustained: Math.max(kw.sustained || 0, m.sustained || 0),
        sustainedDice: !!kw.sustainedDice && (kw.sustained || 0) >= (m.sustained || 0),
        dev: !!kw.dev || m.dev,
        twin: !!kw.twin || m.twin,
        blast: kw.blast || 0,
        // 24.02: a granted instance is not added to the weapon's own - the higher one applies. A rule worded
        // "if that attack already has [CLEAVE], +1 to the value of that [CLEAVE]" is cleavePlus / rapidFirePlus.
        cleave: kw.cleave ? Math.max((Number(kw.cleave) || 0) + (m.cleavePlus || 0), m.cleave || 0) : (m.cleave || 0),
        rapidFire: abilityDice(kw.rapidFire, m.rapidFire, m.rapidFirePlus),   // dice, or null: [RAPID FIRE D6+3] is rolled (24.30)
        melta: kw.melta || 0,
        heavy: !!kw.heavy,
        lance: !!kw.lance || m.lance,
        ignoresCover: !!kw.ignoresCover || m.ignoresCover,
        // 24.37.01: "[TORRENT] weapons cannot have [INDIRECT FIRE] or [PRECISION]" - also not from a unit-wide grant
        indirect: !torrent && !!kw.indirect && !!m.indirect,
        precision: !torrent && (!!kw.precision || !!m.precision),
        hazardous: !!kw.hazardous,
        psychic: !!kw.psychic,
        cq: !!(kw.cq || kw.pistol),
        vm: !!w.vm,
        lead: !!w.lead,           // a weapon of an attached leader (see simulateChain: fewer models, fewer weapons)
        // [ANTI-X N+] against a target with keyword X; [ANTI-non-X/Y N+] (an.not) against one with neither
        antiCrit: (kw.anti ?? []).reduce((best, an) =>
          (an.not ? !an.not.some(k => kwSet.has(String(k).toUpperCase())) : kwSet.has(String(an.keyword).toUpperCase())) ? Math.min(best, an.threshold) : best, 7),
        m,
      };
    });
    // mortal-wound sources (Explosives, Crushing Impact, "D3 mortal wounds" abilities): attacker-level
    const mortals = (unitMods.mortals ?? []).map(src => ({
      dice: Math.max(0, Math.round(Number(src.dice) || 0)), // number of D6 rolled (0 = automatic)
      threshold: Number(src.threshold) || 0,                 // each roll >= threshold succeeds
      amount: parseDice(src.amount ?? 1),                    // mortal wounds per success
      cap: Number(src.cap) || 0,                             // max mortal wounds (0 = none)
      selfOnOne: Number(src.selfOnOne) || 0,                 // attacker suffers N MW per 1 rolled
      label: src.label ?? 'mortal wounds',
    }));
    // a.cover: the target's benefit of cover against THIS attacker (13.08 is per attacking unit: the Board's line of
    // sight with several attackers) - null: the defender's own setting (dm.cover)
    return { name: a.name, mods: unitMods, weapons, mortals, allVehicleMonster: !!a.allVehicleMonster, cover: a.cover == null ? null : !!a.cover };
  });
  return { phase: scenario.phase ?? 'shooting', attackers, groups, dm };
}

// ---------------------------------------------------------------------------
// One trial

function newTargetState(groups) {
  return groups.map(g => {
    const models = new Array(g.count).fill(g.W);
    if (g.woundsLeftFirst != null && g.count > 0) models[0] = Math.max(1, Math.min(g.W, g.woundsLeftFirst));
    return { g, models, alive: g.count };
  });
}

function aliveTotal(st) {
  let n = 0;
  for (const s of st) n += s.alive;
  return n;
}

function groupWounded(s) {
  return s.models.some(w => w > 0 && w < s.g.W);
}

// 19.02: highest T among alive bodyguard models, else among the models of the leader / support units (their
// CHARACTER models and, flagged `retinue`, the other models of a leader's datasheet).
function currentT(st) {
  let bg = 0, ch = 0;
  for (const s of st) {
    if (s.alive <= 0) continue;
    if (s.g.character || s.g.retinue) ch = Math.max(ch, s.g.T); else bg = Math.max(bg, s.g.T);
  }
  return bg || ch || 1;
}

function effSave(g, ap, saveMod, armourMod = 0) {
  // probability-free ordering key: the roll needed - the better of armour (after AP) and InSv. A save-roll
  // modifier counts for both checks, an "armour saving throw" one for the Sv check only (05.04)
  const armour = g.Sv + ap - saveMod - armourMod;
  return Math.min(armour, g.InSv ? g.InSv - saveMod : 7);
}

// 24.28 Precision: "the active player can select ONE allocation group that contains one of those visible
// CHARACTER models". want: the attacker's choice (mods.precisionTarget: the group's name, or its index among the
// groups that have models). Without one we model an attacker who selects the CHARACTER group that is easiest to
// destroy: the fewest wounds left for each save it is expected to fail (then the more points, then the first).
function precisionGroup(st, ap, saveMod, armourMod, want) {
  const chars = st.filter(s => s.alive > 0 && s.g.character);
  if (chars.length < 2) return chars[0] ?? null;
  if (want != null && want !== '') {
    const hit = chars.find(s => s.g.name === want) ?? chars.find(s => s.g.idx === Number(want));
    if (hit) return hit;
  }
  const cost = (s) => {
    const pFail = Math.min(1, Math.max(1 / 6, (effSave(s.g, ap, saveMod, armourMod) - 1) / 6));
    return s.models.reduce((a, w) => a + Math.max(0, w), 0) / pFail;
  };
  return chars.slice().sort((a, b) => cost(a) - cost(b) || (b.g.ptsPerModel || 0) - (a.g.ptsPerModel || 0))[0];
}

// Allocation order (05.03): non-character groups before character groups; a
// group with a wounded model first. Among the rest the defender picks; we
// model a defender who puts the group with the best effective save forward
// (most models as a tie-break). sel: the ONE group selected for Precision
// attacks (24.28) - the current group until it is destroyed; the others keep
// their normal place (a second CHARACTER group stays behind the bodyguard).
function allocationOrder(st, ap, saveMod, armourMod, sel) {
  const live = st.filter(s => s.alive > 0);
  const key = (s) => [
    s === sel ? 0 : 1,
    s.g.character ? 1 : 0,
    groupWounded(s) ? 0 : 1,
    effSave(s.g, ap, saveMod, armourMod),
    -s.alive,
  ];
  return live.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return 0;
  });
}

function pickModel(s) {
  // a wounded model first, else any alive model
  let any = -1;
  for (let i = 0; i < s.models.length; i++) {
    const w = s.models[i];
    if (w <= 0) continue;
    if (w < s.g.W) return i;
    if (any < 0) any = i;
  }
  return any;
}

function applyFnp(dmg, fnp, rnd) {
  if (!fnp || fnp > 6) return dmg;
  let lost = 0;
  for (let i = 0; i < dmg; i++) if (d6(rnd) < fnp) lost++;
  return lost;
}

// Apply `dmg` to one model of group-state s. Returns wounds actually lost.
function damageModel(s, idx, dmg, out) {
  const before = s.models[idx];
  const lost = Math.min(before, dmg);
  s.models[idx] = before - lost;
  out.woundsLost += lost;
  if (s.models[idx] <= 0) {
    s.alive--;
    out.kills++;
    out.killsByGroup[s.g.idx]++;
  }
  return lost;
}

function mortalTarget(st, sel) {
  // 24.28.01: Devastating Wounds mortal wounds of Precision attacks are "first applied to the CHARACTER group that
  // was selected for those [PRECISION] attacks (if that group is not already destroyed)"; then the 06.02 priority
  if (sel && sel.alive > 0) return sel;
  const order = [];
  // the defender picks among equal-priority models: we model one who loses the cheapest
  // (then lowest-wound) models first
  const cheapest = (a, b) => (a.g.ptsPerModel || 0) - (b.g.ptsPerModel || 0) || a.g.W - b.g.W;
  const nonChar = st.filter(s => s.alive > 0 && !s.g.character).sort(cheapest);
  const chars = st.filter(s => s.alive > 0 && s.g.character).sort(cheapest);
  for (const s of nonChar) if (groupWounded(s)) order.push(s);
  order.push(...nonChar);
  for (const s of chars) if (groupWounded(s)) order.push(s);
  order.push(...chars);
  return order[0] ?? null;
}

// Per-batch hit/wound parameters (computed once per weapon profile, not per die).
function hitParams(w, m, ctx) {
  // 24.29: a psychic attack can ignore any or all modifiers to BS / WS and to the hit roll (the harmful ones)
  const ignore = m.ignoreHitMods || w.psychic;
  // 24.16 Heavy: unengaged, not set up this turn, no model moved more than 3"
  const heavy = w.heavy && (m.stationary || m.heavyOk) ? 1 : 0;
  // the target is a unit this unit is engaged with (close-quarters shooting at it)
  const atOwn = m.engaged && !m.engagedOther;
  // 17.03: a ranged attack at an engaged MONSTER / VEHICLE has -1 to hit, unless it is made with a
  // close-quarters weapon by a unit engaged with it
  const engaged = !w.melee && ctx.engagedMV && !(w.cq && atOwn) ? -1 : 0;
  // 10.06: a MONSTER / VEHICLE model that shoots while its unit is engaged has -1 to hit, unless the attack is made
  // with a close-quarters weapon at a unit its unit is engaged with
  const cqShooter = !w.melee && m.engaged && w.vm && !(w.cq && atOwn) ? -1 : 0;
  // 24.39 Damaged: -1 to hit
  const damaged = m.damaged ? -1 : 0;
  return {
    torrent: w.torrent,
    snap: !!m.overwatch,
    bs: w.torrent ? 0 : Math.min(6, Math.max(2, w.skill + (ignore ? Math.min(0, m.bsMod) : m.bsMod + ctx.coverBs) - (ctx.plungeBs ?? 0))),
    // 10.07: "An unmodified hit roll of 1-5 fails, unless your unit remained stationary this turn and the target is
    // visible to one or more friendly units, in which case an unmodified hit roll of 1-3 fails instead."
    failBand: w.indirect ? (m.stationary && m.spotted ? 3 : 5) : 1,
    critAt: m.overwatch ? 7 : Math.min(m.critHit || 6, 6),
    mod: ignore
      ? cap1(Math.max(0, m.hitMod) + Math.max(0, ctx.defHitMod) + heavy)
      : cap1(m.hitMod + ctx.defHitMod + heavy + engaged + cqShooter + damaged),
    reroll: m.overwatch || w.indirect ? 'none' : m.rerollHits,
    canRerollOne: !m.overwatch && !w.indirect,
  };
}

function evalHit(hp, r) {
  if (hp.snap) return r === 6 ? 1 : 0;
  if (r <= hp.failBand) return 0;
  if (r >= hp.critAt) return 2;
  return r + hp.mod >= hp.bs ? 1 : 0;
}

function rollHit(hp, rnd, one) {
  // returns 0 miss, 1 hit, 2 critical hit
  if (hp.torrent) return 1;
  const r = d6(rnd);
  const res = evalHit(hp, r);
  const p = hp.reroll;
  if ((p === 'ones' && r === 1) || (p === 'fail' && res === 0) || (p === 'noncrit' && res < 2)) {
    return evalHit(hp, d6(rnd));
  }
  // "re-roll one hit roll" (Command Re-roll ...): spend it on the first miss
  if (res === 0 && one?.hit && hp.canRerollOne) { one.hit = false; return evalHit(hp, d6(rnd)); }
  return res;
}

function woundParams(w, m, ctx) {
  return {
    thr: woundThreshold(w.S, ctx.T),
    critAt: Math.min(m.critWound || 6, w.antiCrit, 6),
    mod: m.ignoreWoundMods
      ? cap1(Math.max(0, m.woundMod) + (w.lance && m.charged ? 1 : 0))
      : cap1(m.woundMod + (w.lance && m.charged ? 1 : 0) + ctx.defWoundMod +
        (w.S > ctx.T ? ctx.defWoundModIfSgtT : 0)),
    reroll: w.twin && m.rerollWounds !== 'noncrit' ? 'fail' : m.rerollWounds,
  };
}

function evalWound(wp, r) {
  if (r === 1) return 0;
  if (r >= wp.critAt) return 2;
  return r + wp.mod >= wp.thr ? 1 : 0;
}

function rollWound(wp, rnd, one) {
  // returns 0 fail, 1 wound, 2 critical wound
  const r = d6(rnd);
  const res = evalWound(wp, r);
  const p = wp.reroll;
  if ((p === 'ones' && r === 1) || (p === 'fail' && res === 0) || (p === 'noncrit' && res < 2)) {
    return evalWound(wp, d6(rnd));
  }
  if (res === 0 && one?.wound) { one.wound = false; return evalWound(wp, d6(rnd)); }
  return res;
}

// mortal: the mortal wounds of a Devastating Wounds critical wound (24.10) - the weapon's D, with the modifiers on the
// attack itself but not those that act when an attack is allocated to a model (the sequence ended before that)
function rollDamage(w, m, dm, g, rnd, one, mortal = false) {
  let base = rollDice(w.D, rnd);
  if (w.D.n > 0 && base < diceMean(w.D)) {
    // re-roll a below-average damage roll: always with "re-roll damage rolls", once with "re-roll one damage roll"
    // ... and "re-roll a Damage roll of 1" ('ones') only when the one die shows a 1
    if (m.rerollDamage === 'ones') { if (w.D.n === 1 && base - w.D.plus === 1) base = rollDice(w.D, rnd); else if (one?.damage) { one.damage = false; base = rollDice(w.D, rnd); } }
    else if (m.rerollDamage) base = rollDice(w.D, rnd);
    else if (one?.damage) { one.damage = false; base = rollDice(w.D, rnd); }
  }
  let d = base + (w.melta && m.halfRange ? w.melta : 0) + (m.damageMod || 0);
  // 02.02.01: all modifiers are cumulative; divisions come before subtractions, fractions round up, D is at least 1
  const half = g.drAtkHalf || (!mortal && (g.drHalf || dm.damageReduction === 'half'));
  const sub = (g.drAtk || 0) + (mortal ? 0 : (g.dr || 0) + (typeof dm.damageReduction === 'number' ? dm.damageReduction : 0));
  if (half) d = Math.ceil(d / 2);
  return Math.max(1, d - sub);
}

function fnpFor(w, dm, g, mortal) {
  let t = Math.min(dm.fnp || 7, g.fnp || 7);
  if (mortal && dm.fnpMortal) t = Math.min(t, dm.fnpMortal);
  if (w.psychic && dm.fnpPsychic) t = Math.min(t, dm.fnpPsychic);
  return t >= 7 ? 0 : t;
}

/** A count scaled by a share of survivors: 9 weapons at 0.5 -> 4 or 5 (the half is drawn). */
function scaled(n, k, rnd) {
  if (k >= 1) return n;
  const x = n * Math.max(0, k);
  return Math.floor(x) + (rnd() < x - Math.floor(x) ? 1 : 0);
}

/** The share of a unit's models that are left, for its own models and for attached leaders. */
function survivors(st) {
  let b = 0, B = 0, l = 0, L = 0;
  for (const s of st) { if (s.g.character) { l += s.alive; L += s.g.count; } else { b += s.alive; B += s.g.count; } }
  // a unit of characters only (a lone character): its weapons are not "leader" weapons
  return { body: B ? b / B : (L ? l / L : 0), lead: L ? l / L : (B ? b / B : 0) };
}

/** n mortal wounds on a unit (06.02): one at a time, a wounded non-CHARACTER first; Feel No Pain per wound. */
function mortalWounds(st, n, rnd, dm, out) {
  for (let i = 0; i < n; i++) {
    const s = mortalTarget(st, null);
    if (!s) break;
    const fnp = Math.min(dm.fnp || 7, dm.fnpMortal || 7, s.g.fnp || 7);
    if (fnp < 7 && d6(rnd) >= fnp) continue;
    const idx = pickModel(s);
    if (idx >= 0) damageModel(s, idx, 1, out);
  }
}

// scale: { body, lead } - the attackers' weapons are reduced to these shares (a unit that has lost models)
function runTrial(C, rnd, rec, init = null, scale = null) {
  const st = init ?? newTargetState(C.groups);  // init: a target already damaged earlier this turn (simulateChain)
  const dm = C.dm;
  const totalStart = aliveTotal(st);
  const perAttacker = [];
  let hazardMW = 0;
  const steps = { attacks: 0, hits: 0, wounds: 0, unsaved: 0, mortals: 0, abilityMortals: 0 };
  const out = { kills: 0, woundsLost: 0, killsByGroup: new Array(C.groups.length).fill(0) };
  const save1 = { left: !!dm.rerollOneSave };

  for (const a of C.attackers) {
    const killsBefore = out.kills, woundsBefore = out.woundsLost;
    // one-die re-rolls are per attacking unit; any weapon carrying the flag may spend them
    const one = {
      hit: a.weapons.some(w => w.m.rerollOneHit),
      wound: a.weapons.some(w => w.m.rerollOneWound),
      damage: a.weapons.some(w => w.m.rerollOneDamage),
    };
    // mortal wounds from abilities / stratagems: 06.02 — one at a time, a wounded
    // non-CHARACTER first, spilling over to the next model; FNP per wound
    for (const src of a.mortals) {
      let mw = 0;
      if (src.dice === 0) mw = rollDice(src.amount, rnd);
      else for (let i = 0; i < src.dice; i++) {
        const r = d6(rnd);
        if (r === 1 && src.selfOnOne) hazardMW += src.selfOnOne;
        if (r >= src.threshold) mw += rollDice(src.amount, rnd);
      }
      if (src.cap) mw = Math.min(mw, src.cap);
      steps.abilityMortals += mw;
      mortalWounds(st, mw, rnd, dm, out);
    }
    const startAlive = aliveTotal(st);
    const counts = a.weapons.map(w => (scale ? scaled(w.count, w.lead ? scale.lead : scale.body, rnd) : w.count));
    for (const [wi, w] of a.weapons.entries()) {
      if (aliveTotal(st) <= 0) break;
      const wCount = counts[wi];
      if (wCount <= 0) continue;
      const m = w.m;
      const ranged = !w.melee;
      const ctx = {
        T: currentT(st),
        coverBs: ranged && ((a.cover ?? dm.cover) || w.indirect) && !w.ignoresCover ? 1 : 0,
        plungeBs: ranged && m.plunging ? 1 : 0,
        defHitMod: dm.hitMod,
        engagedMV: !!dm.engagedMV,
        defWoundMod: dm.woundMod,
        defWoundModIfSgtT: dm.woundModIfSGreaterT,
      };
      // --- attack dice
      let dice = 0;
      for (let c = 0; c < wCount; c++) {
        let n = rollDice(w.A, rnd) + (m.attacksMod || 0);
        if (w.rapidFire && m.halfRange && ranged) n += rollDice(w.rapidFire, rnd);   // X can be dice: rolled for each weapon
        if (w.blast && ranged) n += w.blast * Math.floor(startAlive / 5);
        if (w.cleave && !ranged) n += w.cleave * Math.floor(startAlive / 5);
        dice += Math.max(0, n);
      }
      steps.attacks += dice;
      // --- hits
      let hits = 0, autoWounds = 0;
      const hp = hitParams(w, m, ctx);
      for (let i = 0; i < dice; i++) {
        const h = rollHit(hp, rnd, w.m.rerollOneHit ? one : null);
        if (h === 0) continue;
        if (h === 2) {
          if (w.lethal && !(w.dev && m.lethalVsDev === 'roll')) autoWounds++; else hits++;
          if (w.sustained) hits += w.sustainedDice ? 1 + Math.floor(rnd() * w.sustained) : w.sustained;
        } else hits++;
      }
      steps.hits += hits + autoWounds;
      // --- wounds
      let normalWounds = autoWounds;
      const devCrits = [];
      const wp = woundParams(w, m, ctx);
      for (let i = 0; i < hits; i++) {
        const r = rollWound(wp, rnd, w.m.rerollOneWound ? one : null);
        if (r === 0) continue;
        if (r === 2 && w.dev) devCrits.push(1); else normalWounds++;
      }
      steps.wounds += normalWounds + devCrits.length;
      // --- saves (one per wound, lowest first, against the current group)
      const ap = Math.max(0, w.AP + (m.apMod || 0) - (dm.apReduce || 0));
      const saveMod = dm.saveMod || 0;          // no ±1 limit on save rolls (02.02.01)
      const armourMod = dm.armourSaveMod || 0;  // "add 1 to any armour saving throw": the Sv check only
      const rolls = [];
      for (let i = 0; i < normalWounds; i++) rolls.push(d6(rnd));
      rolls.sort((x, y) => x - y);
      // 24.28: ONE CHARACTER group is selected for this weapon's Precision attacks
      const sel = w.precision ? precisionGroup(st, ap, saveMod, armourMod, m.precisionTarget) : null;
      let order = allocationOrder(st, ap, saveMod, armourMod, sel);
      let gi = 0;
      for (const r of rolls) {
        while (gi < order.length && order[gi].alive <= 0) gi++;
        if (gi >= order.length) break;
        const s = order[gi];
        const g = s.g;
        // 05.04 Check Save Roll: an unmodified 1 inflicts damage; then "the result" (after save-roll modifiers)
        // against InSv; then the result modified by AP against Sv
        const saves = (x) => x !== 1 && ((g.InSv && x + saveMod >= g.InSv) || (x + saveMod + armourMod - ap >= g.Sv));
        let saved = saves(r);
        // 15.02 Command Re-roll: one failed save re-rolled, once in the phase (where a save is possible at all)
        if (!saved && save1.left && effSave(g, ap, saveMod, armourMod) <= 6) { save1.left = false; saved = saves(d6(rnd)); }
        if (saved) continue;
        steps.unsaved++;
        const dmg = rollDamage(w, m, dm, g, rnd, w.m.rerollOneDamage ? one : null);
        const lost = applyFnp(dmg, fnpFor(w, dm, g, false), rnd);
        const idx = pickModel(s);
        if (lost > 0 && idx >= 0) damageModel(s, idx, lost, out);
      }
      // --- devastating wounds: after normal damage, one model each
      for (let i = 0; i < devCrits.length; i++) {
        const s = mortalTarget(st, sel);
        if (!s) break;
        steps.mortals++;
        const mw = rollDamage(w, m, dm, s.g, rnd, w.m.rerollOneDamage ? one : null, true);
        const lost = applyFnp(mw, fnpFor(w, dm, s.g, true), rnd);
        const idx = pickModel(s);
        if (lost > 0 && idx >= 0) damageModel(s, idx, lost, out);
      }
    }
    // --- hazardous (24.15): after the unit has resolved all of its attacks, one hazard roll for each
    // [HAZARDOUS] weapon SELECTED - also for a weapon whose target was destroyed before it attacked
    for (const [wi, w] of a.weapons.entries()) {
      if (w.hazardous) for (let c = 0; c < counts[wi]; c++) if (d6(rnd) <= 2) hazardMW += a.allVehicleMonster ? 3 : 1;
    }
    perAttacker.push({ kills: out.kills - killsBefore, wounds: out.woundsLost - woundsBefore });
  }
  rec.kills = out.kills;
  rec.woundsLost = out.woundsLost;
  rec.wiped = totalStart > 0 && aliveTotal(st) === 0;
  rec.killsByGroup = out.killsByGroup;
  let pts = 0;
  for (let i = 0; i < C.groups.length; i++) pts += out.killsByGroup[i] * (C.groups[i].ptsPerModel || 0);
  rec.points = pts;
  rec.perAttacker = perAttacker;
  rec.hazardMW = hazardMW;
  rec.steps = steps;
}

// ---------------------------------------------------------------------------
// Public: simulate

export function simulate(scenario) {
  const C = compile(scenario);
  const trials = Math.max(1, scenario.trials ?? 20000);
  const rnd = mulberry32(scenario.seed ?? 0x40C0FFEE);
  const totalModels = C.groups.reduce((s, g) => s + g.count, 0);
  const totalWounds = C.groups.reduce((s, g) => s + (g.count - (g.woundsLeftFirst != null ? 1 : 0)) * g.W +
    (g.woundsLeftFirst != null ? Math.min(g.W, g.woundsLeftFirst) : 0), 0);
  const killHist = new Array(totalModels + 1).fill(0);
  const woundHist = new Array(totalWounds + 1).fill(0);
  const groupKills = new Array(C.groups.length).fill(0);
  const perAttacker = C.attackers.map(a => ({ name: a.name, kills: 0, wounds: 0 }));
  const steps = { attacks: 0, hits: 0, wounds: 0, unsaved: 0, mortals: 0, abilityMortals: 0 };
  let wipes = 0, hazard = 0, sumKills = 0, sumWounds = 0, sumPoints = 0;
  const totalPoints = C.groups.reduce((acc, g) => acc + g.count * (g.ptsPerModel || 0), 0);
  const rec = {};
  for (let t = 0; t < trials; t++) {
    runTrial(C, rnd, rec);
    killHist[rec.kills]++;
    woundHist[Math.min(rec.woundsLost, totalWounds)]++;
    sumKills += rec.kills;
    sumWounds += rec.woundsLost;
    sumPoints += rec.points;
    if (rec.wiped) wipes++;
    hazard += rec.hazardMW;
    for (let i = 0; i < groupKills.length; i++) groupKills[i] += rec.killsByGroup[i];
    for (let i = 0; i < perAttacker.length; i++) {
      perAttacker[i].kills += rec.perAttacker[i]?.kills ?? 0;
      perAttacker[i].wounds += rec.perAttacker[i]?.wounds ?? 0;
    }
    for (const k in steps) steps[k] += rec.steps[k];
  }
  const norm = (arr) => arr.map(c => c / trials);
  const atLeast = (hist) => {
    const p = norm(hist);
    const out = new Array(p.length).fill(0);
    let acc = 0;
    for (let i = p.length - 1; i >= 0; i--) { acc += p[i]; out[i] = acc; }
    return out;
  };
  for (const k in steps) steps[k] /= trials;
  return {
    trials,
    totalModels,
    totalWounds,
    meanKills: sumKills / trials,
    meanWounds: sumWounds / trials,
    pWipe: wipes / trials,
    kills: norm(killHist),
    killsAtLeast: atLeast(killHist),
    wounds: norm(woundHist),
    woundsAtLeast: atLeast(woundHist),
    groupKills: C.groups.map((g, i) => ({ name: g.name, character: g.character, count: g.count, mean: groupKills[i] / trials })),
    perAttacker: perAttacker.map(p => ({ name: p.name, kills: p.kills / trials, wounds: p.wounds / trials })),
    steps,
    hazardMW: hazard / trials,
    meanPoints: sumPoints / trials,   // expected points of models destroyed (0 when the lists carry no points)
    totalPoints,
  };
}

// ---------------------------------------------------------------------------
// Public: one turn against one target — shoot, then charge, then fight —
// and what it costs the charging unit.
//
// chain: {
//   shoot: scenario | null,   // shooting attacks first (any units)
//   fight: scenario,          // the charging unit's fight (mods.charged set by the caller)
//   charge: { gap, mod, reroll },  // 2D6 (+mod) >= gap, and the gap is 12" or less (see chargeRollNeeded)
//   overwatch: scenario | null,    // the enemy snap-shoots the charging unit (attackers: the enemy unit with
//                                  // mods.overwatch; defender: the charging unit)
//   back: scenario | null,         // the target fights back (attackers: the target; defender: the charging unit)
//   demise: 'D3' | '1' | ... | null,  // the target's Deadly Demise X
//   trials, seed,
// }
// Order of a turn (11e):
//  1. End of my Movement phase: Fire Overwatch (15.08) - the enemy unit, at full strength, shoots the unit
//     that will charge (hits on unmodified 6s only).
//  2. My Shooting phase: the target's casualties and damaged model carry into the fight; a target
//     destroyed by shooting is not charged.
//  3. Charge. A charging unit has Fights First and, in its own turn, fights before any enemy unit (12.04).
//     Models it lost to overwatch do not attack: its weapons are scaled by its survivors.
//  4. The target's survivors fight back (12.08: every enemy unit engaged with mine fights), with the
//     weapons of the models that are left.
//  5. Deadly Demise (24.08): for each target model destroyed in the fight, a D6; on a 6 the charging unit
//     (within 6") suffers X mortal wounds.
// `own` in the result is the charging unit: models lost and where.
function carryState(st, groups) {
  const next = newTargetState(groups);
  for (const s2 of next) {
    const s1 = st.find(x => x.g.name === s2.g.name && x.g.W === s2.g.W && x.models.length === s2.models.length);
    if (s1) { s2.models = s1.models.slice(); s2.alive = s1.alive; }
  }
  return next;
}

export function simulateChain(chain) {
  const C1 = chain.shoot ? compile(chain.shoot) : null;
  const C2 = compile(chain.fight);
  const Cow = chain.overwatch ? compile(chain.overwatch) : null;
  const Cback = chain.back ? compile(chain.back) : null;
  const demise = chain.demise ? parseDice(chain.demise) : null;
  const trials = Math.max(1, chain.trials ?? 20000);
  const rnd = mulberry32(chain.seed ?? 0x5EED);
  const need = chargeRollNeeded(chain.charge?.gap ?? 0);
  const cmod = chain.charge?.mod ?? 0;
  const groups0 = (C1 ?? C2).groups;
  const totalModels = groups0.reduce((a, g) => a + g.count, 0);
  const hist = new Array(totalModels + 1).fill(0);
  let sumShoot = 0, sumFight = 0, sumPts = 0, wipedShoot = 0, wipedEnd = 0, survived = 0, charged = 0;
  // the charging unit
  const ownGroups = (Cow ?? Cback)?.groups ?? null;
  const ownModels = ownGroups ? ownGroups.reduce((a, g) => a + g.count, 0) : 0;
  const ownHist = new Array(ownModels + 1).fill(0);
  let ownOw = 0, ownBack = 0, ownDemise = 0, ownWiped = 0, ownPts = 0, owStops = 0;
  const lostOf = (st) => ownModels - aliveTotal(st);
  const ptsLost = (st) => st.reduce((a, x) => a + (x.g.count - x.alive) * (x.g.ptsPerModel || 0), 0);
  const rec = {};
  for (let t = 0; t < trials; t++) {
    let st = newTargetState(groups0);
    let own = ownGroups ? newTargetState(ownGroups) : null;
    let kills = 0, pts = 0;
    // 1. overwatch on the unit that will charge
    if (Cow) { runTrial(Cow, rnd, rec, own); ownOw += rec.kills; }
    // 2. shooting
    if (C1) {
      runTrial(C1, rnd, rec, st);
      kills += rec.kills; sumShoot += rec.kills; pts += rec.points;
    }
    if (aliveTotal(st) === 0) {
      wipedShoot++; wipedEnd++;
    } else {
      survived++;
      // more than 12": not a legal charge target (the dice are still rolled, so the seed stream stays the same)
      const roll = () => Math.min(CHARGE_MAX, d6(rnd) + d6(rnd) + cmod) >= need && need <= CHARGE_MAX;
      let ok = roll();
      if (!ok && chain.charge?.reroll) ok = roll();
      if (own && aliveTotal(own) === 0) { ok = false; owStops++; }      // nothing left to charge with
      if (ok) {
        charged++;
        // 3. my fight, with the weapons of the models overwatch left
        st = carryState(st, C2.groups);
        runTrial(C2, rnd, rec, st, own ? survivors(own) : null);
        kills += rec.kills; sumFight += rec.kills; pts += rec.points;
        const killedInFight = rec.kills;
        if (aliveTotal(st) === 0) wipedEnd++;
        // 4. the survivors fight back
        if (Cback && aliveTotal(st) > 0) {
          own = carryState(own, Cback.groups);
          const before = aliveTotal(own);
          runTrial(Cback, rnd, rec, own, survivors(st));
          ownBack += before - aliveTotal(own);
        }
        // 5. Deadly Demise of the models destroyed next to my unit
        if (demise && own && killedInFight > 0) {
          const before = aliveTotal(own);
          const out = { kills: 0, woundsLost: 0, killsByGroup: new Array(own.length).fill(0) };
          for (let k = 0; k < killedInFight; k++) if (d6(rnd) === 6) mortalWounds(own, Math.max(0, rollDice(demise, rnd)), rnd, (Cback ?? Cow).dm, out);
          ownDemise += before - aliveTotal(own);
        }
      }
    }
    hist[Math.min(kills, totalModels)]++;
    sumPts += pts;
    if (own) {
      const lost = lostOf(own);
      ownHist[Math.min(lost, ownModels)]++;
      if (lost >= ownModels) ownWiped++;
      ownPts += ptsLost(own);
    }
  }
  const exact = hist.map(c => c / trials);
  const atLeast = new Array(exact.length).fill(0);
  for (let i = exact.length - 1, acc = 0; i >= 0; i--) { acc += exact[i]; atLeast[i] = acc; }
  const ownExact = ownHist.map(c => c / trials);
  const ownAtLeast = new Array(ownExact.length).fill(0);
  for (let i = ownExact.length - 1, acc = 0; i >= 0; i--) { acc += ownExact[i]; ownAtLeast[i] = acc; }
  return {
    trials, totalModels, need,
    meanShoot: sumShoot / trials,
    meanFight: sumFight / trials,
    meanKills: (sumShoot + sumFight) / trials,
    meanPoints: sumPts / trials,
    pWipeShoot: wipedShoot / trials,
    pWipe: wipedEnd / trials,
    pChargeGivenSurvive: survived ? charged / survived : 0,
    pCharge: charged / trials,
    kills: exact, killsAtLeast: atLeast,
    // the charging unit: what the turn costs it
    own: ownGroups ? {
      totalModels: ownModels,
      meanLost: ownExact.reduce((a, p, k) => a + p * k, 0),
      meanOverwatch: ownOw / trials, meanBack: ownBack / trials, meanDemise: ownDemise / trials,
      pWipe: ownWiped / trials, pStoppedByOverwatch: owStops / trials,
      meanPoints: ownPts / trials,
      lost: ownExact, lostAtLeast: ownAtLeast,
    } : null,
  };
}

// ---------------------------------------------------------------------------
// Analytic helpers (used by tests as an independent oracle and by the UI to
// rank melee weapon choices cheaply).

export function pHitSingle(skill, hitMod = 0, critHit = 6) {
  // P(hit) for one die, no re-rolls
  let p = 0;
  for (let r = 2; r <= 6; r++) if (r >= critHit || r + cap1(hitMod) >= skill) p++;
  return p / 6;
}

export function expectedDamageQuick(w, T, Sv, InSv) {
  // rough mean damage per weapon copy vs a generic target (no re-rolls, no FNP)
  const A = diceMean(parseDice(w.A));
  const ph = w.kw?.torrent || w.skill == null ? 1 : pHitSingle(Number(w.skill));
  const thr = woundThreshold(Number(w.S), T);
  const pw = (7 - thr) / 6;
  const ap = Math.abs(Number(w.AP) || 0);
  const need = Math.min(Sv + ap, InSv || 7);
  const pf = Math.min(1, Math.max(1 / 6, (need - 1) / 6));
  return A * ph * pw * pf * diceMean(parseDice(w.D));
}

// ---------------------------------------------------------------------------
// Charge odds (11e 11.02-11.04; modifiers 02.02.01).
//
// The 2D6 charge roll is the MAXIMUM DISTANCE of the charge move, and a charge
// target must be within 12" of the unit AND within that maximum distance
// BEFORE the unit moves (11.04, "Before moving"). Example B of 11.04: a unit
// more than 7" away cannot be selected on a roll of 7, "even though the
// charging unit could end its charge move within 2" of this unit". So a gap
// of G" needs a roll of at least G (rounded up) — not G minus the 2"
// engagement range — and a target more than 12" away cannot be charged.
//
// Modifiers to the charge roll are cumulative: the ±1 limit is for hit rolls
// and wound rolls only (02.02.01). "Charge rolls cannot be greater than 12."
// A re-roll (e.g. Command Re-roll) re-rolls the whole charge roll.

export const ENGAGEMENT_RANGE = 2;
/** A charge target must be within 12" (11.04), and a charge roll cannot be more than 12 (02.02.01). */
export const CHARGE_MAX = 12;

/** The 2D6 roll (after modifiers) a charge over a gap of `gapInches` needs; more than CHARGE_MAX = cannot be charged. */
export function chargeRollNeeded(gapInches) {
  return Math.max(2, Math.ceil(gapInches - 1e-9));
}

/** Exact P(success) for a 2D6 charge needing `need`, with the sum of the modifiers and an optional full re-roll. */
export function chargeOdds(need, { mod = 0, reroll = false } = {}) {
  if (need > CHARGE_MAX) return 0;
  let p = 0;
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (Math.min(CHARGE_MAX, a + b + mod) >= need) p++;
  p /= 36;
  return reroll ? p + (1 - p) * p : p;
}
