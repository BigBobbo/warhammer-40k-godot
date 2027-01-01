// preview_attack (checklist 2.6, RulesEngine.gd:17717-18426): the deterministic
// expected-value forecast for one ranged weapon against one target (hover
// tooltip, weapon card, quick-assign, resolution dock, AI what-ifs). Rolls
// nothing and writes nothing except the loadout stamp get_unit_weapons makes.
// Per-die probabilities enumerate the 36 (first face, re-roll face) pairs
// through the live evaluators (src/attack/sequence.ts), as Godot does.

import { gunList } from '../rules/gun-copies.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import { gdRound } from '../compat/math.ts';
import type { DiceRng } from '../rules/dice.ts';
import { HitModifier, WoundModifier, nonCritHitRerollBits } from '../rules/modifiers.ts';
import { collectHitContext11e, attackIgnoresCover } from '../rules/modifier-stack.ts';
import { getAttachedUnitToughness, calculateWoundThreshold, getCriticalWoundThreshold, indirectHitFailBand11e, isDamagedProfileActive } from '../rules/thresholds.ts';
import { getModelEffectiveBs, resolveBearerModel, resolveBearerUnit } from '../rules/model-stats.ts';
import { countModelsInHalfRange, hasIndirectFire } from '../rules/targeting.ts';
import { getUnitWeapons } from '../data/loadout/stamping.ts';
import {
  calculateBlastBonus, countAliveModels, getConversionThreshold, getMeltaValue, getRapidFireValue, getSustainedHitsValue,
  hasDevastatingWounds, hasLethalHits, hasTwinLinked, isBlastWeapon, isLanceWeapon, isTorrentWeapon,
} from '../weapons/keywords.ts';
import { fromWeapon } from '../weapons/ability-registry.ts';
import { unitHas } from '../rules/unit-abilities.ts';
import * as EP from '../effects/query.ts';
import * as V from '../effects/vocabulary.ts';
import { evaluateHitRoll, evaluateWoundRoll } from './sequence.ts';
import { godotDefect } from '../engine/defects.ts';
import type { AttackEnv } from './env.ts';
import { profileOf } from './env.ts';
import * as F from './faction.ts';
import { isPsychicWeapon, terrainDeps } from './ranged.ts';
import { weaponIsHazardousFor } from '../damage/hazardous.ts';
import { getUnitFnp, getUnitHalfDamage } from '../damage/fnp.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;

/** RulesEngine.PREVIEW_COVER_SAMPLE_MAX */
export const PREVIEW_COVER_SAMPLE_MAX = 4;

/** average_dice_notation: "D6" 3.5, "2D3+1" 5, "" 1, unparsable "X" 1. */
export function averageDiceNotation(input: string): number {
  let s = input.trim().toUpperCase().replaceAll(' ', '');
  if (s === '') return 1.0;
  const isInt = (x: string): boolean => /^[+-]?[0-9]+$/.test(x);
  if (isInt(s)) return Number(s);
  const plus = s.indexOf('+');
  let bonus = 0.0;
  if (plus >= 0) {
    const after = s.substring(plus + 1);
    if (isInt(after)) bonus = Number(after);
    s = s.substring(0, plus);
  }
  const d = s.indexOf('D');
  if (d < 0) return 1.0 + bonus;
  const nStr = s.substring(0, d);
  const xStr = s.substring(d + 1);
  const n = isInt(nStr) ? Number(nStr) : 1;
  const x = isInt(xStr) ? Number(xStr) : 6;
  return (n * (x + 1.0)) / 2.0 + bonus;
}

/** _preview_majority_key: the key with the most weight (ties: the larger key); `fallback` when empty. */
export function previewMajorityKey(weights: Map<number, number>, fallback: number): number {
  let best = fallback;
  let most = -1.0;
  for (const [k, w] of weights) {
    if (w > most + 0.000001 || (Math.abs(w - most) <= 0.000001 && k > best)) {
      most = w;
      best = k;
    }
  }
  return best;
}

/** _PreviewDie: a d6 that always lands on `face`. */
function previewDie(face: { v: number }): DiceRng {
  const no = (): never => {
    throw new Error('_PreviewDie only rolls d6');
  };
  return { rollD6: (count: number) => Array.from({ length: count }, () => face.v), randiRange: no, randi: no, randf: no, randfRange: no };
}

const probMemo = new Map<string, { a: number; b: number }>();

/** _preview_hit_probs: P(hit), P(crit) over the 36 face pairs. */
export function previewHitProbs(bs: number, bits: number, critThreshold: number, failBand = 1): { hit: number; crit: number } {
  const key = `h${bs}|${bits}|${critThreshold}|${failBand}`;
  let m = probMemo.get(key);
  if (m === undefined) {
    const face = { v: 1 };
    const die = previewDie(face);
    let pHit = 0.0;
    let pCrit = 0.0;
    for (let first = 1; first <= 6; first++) {
      for (let re = 1; re <= 6; re++) {
        face.v = re;
        const ev = evaluateHitRoll(first, bs, bits, critThreshold, die, failBand);
        if (ev.is_hit) {
          pHit += 1.0 / 36.0;
          if (ev.is_crit) pCrit += 1.0 / 36.0;
        }
      }
    }
    m = { a: pHit, b: pCrit };
    probMemo.set(key, m);
  }
  return { hit: m.a, crit: m.b };
}

/** _preview_wound_probs: P(wound), P(crit wound) over the 36 face pairs. */
export function previewWoundProbs(bits: number, woundThreshold: number, critThreshold: number, fixI1 = false): { wound: number; crit: number } {
  const key = `w${bits}|${woundThreshold}|${critThreshold}${fixI1 ? '|I1' : ''}`;
  let m = probMemo.get(key);
  if (m === undefined) {
    const face = { v: 1 };
    const die = previewDie(face);
    let pW = 0.0;
    let pC = 0.0;
    for (let first = 1; first <= 6; first++) {
      for (let re = 1; re <= 6; re++) {
        face.v = re;
        const ev = evaluateWoundRoll(first, bits, woundThreshold, critThreshold, die, fixI1);
        if (ev.is_wound) {
          pW += 1.0 / 36.0;
          if (ev.is_crit) pC += 1.0 / 36.0;
        }
      }
    }
    m = { a: pW, b: pC };
    probMemo.set(key, m);
  }
  return { wound: m.a, crit: m.b };
}

export interface PreviewOptions {
  /** forecast this many bearers (a split-fire slice) */
  model_count_override?: number;
  /** "<target>|<bearer>" -> covered, shared across calls for one target */
  cover_cache?: Map<string, boolean>;
}

/** RulesEngine.preview_attack. Returns {} when the shooter, target or weapon is unknown. */
function previewAttackOwned(env: AttackEnv, shooterUnitId: string, targetUnitId: string, weaponId: string, board: Dict, opts: PreviewOptions = {}): Dict {
  const units = (get(board, 'units', {}) ?? {}) as Dict;
  const attacker = get(units, shooterUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (weaponId === '' || isEmpty(attacker) || isEmpty(target)) return {};
  const profile = profileOf(env, weaponId, board);
  if (isEmpty(profile)) return {};
  const tables = env.tables;
  const T = env.targeting;
  const tMeta = get(target, 'meta', {}) as Dict;
  const targetName = get(tMeta, 'display_name', get(tMeta, 'name', targetUnitId));
  const tStats = get(tMeta, 'stats', {}) as Dict;
  const toughness = getAttachedUnitToughness(target, board);
  const saveStat = gdIntOf(get(tStats, 'save', 4));
  const weaponName = get(profile, 'name', weaponId);
  const aFlags = (get(attacker, 'flags', {}) ?? {}) as Dict;
  const tags: string[] = [];

  const bearers: string[] = [];
  const uw = getUnitWeapons(shooterUnitId, board, env.loadout);
  for (const b of Object.keys(uw)) if (uw[b].includes(weaponId)) bearers.push(...gunList(board, shooterUnitId, weaponId, [b]));
  let modelCount = bearers.length;
  const mco = gdIntOf(opts.model_count_override ?? -1);
  if (mco > 0) modelCount = mco;

  const attacksRaw = str(get(profile, 'attacks_raw', str(get(profile, 'attacks', 1))));
  let totalAttacks = averageDiceNotation(attacksRaw) * modelCount;
  if (isBlastWeapon(weaponId, board, tables)) {
    const bb = calculateBlastBonus(weaponId, target, board, tables);
    totalAttacks += bb * modelCount;
    if (bb > 0) tags.push(gdFormat('Blast+%d', [bb]));
  }
  let rf = getRapidFireValue(weaponId, board, tables);
  const crd = F.ork11eRapidFireBonus(attacker, profile);
  if (crd > 0) {
    rf += crd;
    tags.push('Close-Range Dakka');
  }
  if (rf > 0) {
    const inHalf = countModelsInHalfRange(attacker, target, weaponId, bearers, board, T, true);
    const rfModels = Math.min(inHalf, modelCount);
    totalAttacks += rf * rfModels;
    if (rfModels >= modelCount) tags.push(gdFormat('Rapid Fire %d', [rf]));
    else if (rfModels > 0) tags.push(gdFormat('Rapid Fire %d (%d/%d in half range)', [rf, rfModels, modelCount]));
    else tags.push(gdFormat('Rapid Fire %d (out of half range)', [rf]));
  }

  // === HIT ===
  const baseBs = gdIntOf(get(profile, 'bs', 4));
  const isTorrent = isTorrentWeapon(weaponId, board, tables);
  let hitPlus = false;
  let hitMinus = false;
  let hitRr = 0;
  if (isTorrent) tags.push('Torrent');
  if (EP.hasEffectPlusOneHit(attacker)) hitPlus = true;
  if (EP.hasEffectMinusOneHit(attacker)) hitMinus = true;
  if (truthy(get(aFlags, 'reroll_hit_ones', false))) hitRr |= HitModifier.REROLL_ONES;
  if (truthy(get(aFlags, 'reroll_hits', false))) hitRr |= HitModifier.REROLL_FAILED;
  const hrs = str(get(aFlags, V.FLAG_REROLL_HITS, ''));
  if (hrs === 'ones') hitRr |= HitModifier.REROLL_ONES;
  else if (hrs === 'failed' || hrs === 'all') hitRr |= HitModifier.REROLL_FAILED;
  else if (hrs === 'non_crit') hitRr |= nonCritHitRerollBits(attacker, weaponId, board, false, T);
  if (F.ork11eDriveByBustinActive(attacker)) {
    const fd = bearers.filter((b) => F.ork11eIsFiringDeckBearer(b)).length;
    if (bearers.length > 0 && fd === bearers.length) {
      hitPlus = true;
      tags.push("Drive-by Bustin'");
    }
  }
  if (F.ork11eLongUncontrolledBurstsReroll(attacker, target)) {
    hitRr |= HitModifier.REROLL_FAILED;
    tags.push('Uncontrolled Bursts');
  }
  if (isDamagedProfileActive(attacker)) {
    hitMinus = true;
    tags.push('Damaged');
  }
  let failBand = 1;
  let indirectUnseen = false;
  if (hasIndirectFire(weaponId, board, T) && !isTorrent) {
    if (!T.hasLosToTargetUnit(shooterUnitId, targetUnitId, board)) {
      indirectUnseen = true;
      failBand = indirectHitFailBand11e(shooterUnitId, targetUnitId, board, T);
      hitRr = 0;
      tags.push(gdFormat('Indirect (fails on 1-%d)', [failBand]));
    }
  }
  const ob = F.ork11eRangedHitFailBand(target, failBand);
  if (ob > failBand) {
    failBand = ob;
    tags.push('Speediest Freeks');
  }
  const firing: Dict[] = [];
  for (const b of bearers) {
    const bm = resolveBearerModel(attacker, b, board);
    if (isEmpty(bm) || !truthy(get(bm, 'alive', true))) continue;
    firing.push({ bearer: str(b), model: bm, bs: getModelEffectiveBs(bm, resolveBearerUnit(attacker, b, board), profile), cover_weight: 0.0 });
  }
  const isPsychic = isPsychicWeapon(env, weaponId, board);
  let bsDelta = 0;
  if (!isTorrent) {
    const terrain = terrainDeps(env, board);
    const ms = collectHitContext11e(attacker, target, profile, board, { fromWeapon, unitHas, terrain, engagement: T }, { attacker_models: firing.map((f) => f.model), per_attack_cover: true });
    env.ctx.codex.concat('salvus_filter_stack', env, attacker, ms as unknown as Dict);
    env.ctx.codex.concat('filter_hit_stack', env, attacker, ms as unknown as Dict, false);
    let msBs = ms.net('bs');
    let msHit = ms.net('hit_roll');
    if (isPsychic) {
      msBs = Math.min(msBs, 0);
      msHit = Math.max(msHit, 0);
    }
    bsDelta = msBs;
    if (ms.sources('bs').includes('plunging_fire') && msBs < 0) tags.push('Plunging Fire');
    if (msHit > 0) {
      hitPlus = true;
      if (ms.sources('hit_roll').includes('heavy')) tags.push('Heavy');
    } else if (msHit < 0) {
      hitMinus = true;
      tags.push('Engaged -1');
    }
  }
  let coverFraction = 0.0;
  if (!isTorrent && !attackIgnoresCover(attacker, profile, { fromWeapon }, {}) && !isPsychic &&
    !env.ctx.codex.any('salvus_active', env, attacker) && !env.ctx.codex.any('ignores_bs_worsening', env, attacker, false)) {
    const strat = truthy(get(get(target, 'flags', {}), 'stratagem_cover', false));
    if (strat || indirectUnseen) {
      coverFraction = 1.0;
      for (const f of firing) f.cover_weight = 1.0;
    } else if (firing.length > 0) {
      // TerrainManager is always present in the live game.
      const terrain = terrainDeps(env, board);
      const cache = opts.cover_cache ?? new Map<string, boolean>();
      const nSample = Math.min(firing.length, PREVIEW_COVER_SAMPLE_MAX);
      const step = firing.length / nSample;
      const sampled = new Set<number>();
      let covered = 0;
      for (let i = 0; i < nSample; i++) {
        const idx = Math.floor(i * step);
        const f = firing[idx];
        const key = `${targetUnitId}|${f.bearer}`;
        if (!cache.has(key)) cache.set(key, terrain.unitHasCover11e(target, f.model));
        const c = cache.get(key)!;
        sampled.add(idx);
        f.cover_weight = c ? 1.0 : 0.0;
        if (c) covered += 1;
      }
      coverFraction = covered / nSample;
      for (let idx = 0; idx < firing.length; idx++) if (!sampled.has(idx)) firing[idx].cover_weight = coverFraction;
    }
  }
  const inCover = coverFraction > 0.0;
  if (inCover) {
    tags.push('Cover');
    if (coverFraction < 1.0) tags.push(gdFormat('Cover from %d%% of models', [Math.trunc(gdRound(coverFraction * 100.0))]));
  }
  const coverBsDelta = inCover ? 1 : 0;
  if (!isTorrent) {
    if (hitRr & HitModifier.REROLL_FAILED) tags.push('RR Hits');
    else if (hitRr & HitModifier.REROLL_ONES) tags.push('RR 1s Hit');
  }
  let critHit = 6;
  const conv = getConversionThreshold(weaponId, board, tables);
  if (conv > 0) {
    critHit = Math.min(critHit, conv);
    tags.push(gdFormat('Conv %d+', [conv]));
  }
  const ec = EP.getEffectCritHitOn(attacker);
  if (ec > 0) critHit = Math.min(critHit, ec);
  let hitBits = hitRr;
  if (hitPlus) hitBits |= HitModifier.PLUS_ONE;
  if (hitMinus) hitBits |= HitModifier.MINUS_ONE;
  const hitNet = (hitPlus ? 1 : 0) - (hitMinus ? 1 : 0);
  let pHit = 1.0;
  let pCrit = 0.0;
  let effBs = baseBs + bsDelta + coverBsDelta;
  let bsNoCover = baseBs + bsDelta;
  if (!isTorrent) {
    const bw = new Map<number, number>();
    const pw = new Map<number, number>();
    for (const f of firing) {
      const plain = gdIntOf(f.bs) + bsDelta;
      const cw = Number(f.cover_weight);
      if (cw < 1.0) bw.set(plain, (bw.get(plain) ?? 0.0) + (1.0 - cw));
      if (cw > 0.0) bw.set(plain + 1, (bw.get(plain + 1) ?? 0.0) + cw);
      pw.set(plain, (pw.get(plain) ?? 0.0) + 1.0);
    }
    if (bw.size === 0) bw.set(effBs, 1.0);
    effBs = previewMajorityKey(bw, effBs);
    bsNoCover = previewMajorityKey(pw, bsNoCover);
    let tw = 0.0;
    for (const w of bw.values()) tw += w;
    pHit = 0.0;
    for (const [eff, w0] of bw) {
      const w = w0 / tw;
      const p = previewHitProbs(eff, hitBits, critHit, failBand);
      pHit += w * p.hit;
      pCrit += w * p.crit;
    }
  }
  let sustainedAvg = 0.0;
  const sh = getSustainedHitsValue(weaponId, board, target, tables) as unknown as Dict;
  if (gdIntOf(get(sh, 'value', 0)) > 0 || EP.hasEffectSustainedHits(attacker) || F.ork11eRangedSustainedHits(attacker) > 0) {
    let v = gdIntOf(get(sh, 'value', 1));
    if (v === 0) v = 1;
    if (truthy(get(sh, 'is_dice', false))) {
      sustainedAvg = (v + 1.0) / 2.0;
      tags.push(gdFormat('SH D%d', [v]));
    } else {
      sustainedAvg = v;
      tags.push(gdFormat('SH %d', [v]));
    }
  }
  let hasLethal = hasLethalHits(weaponId, board, target, tables) || EP.hasEffectLethalHits(attacker);
  if (truthy(get(aFlags, 'effect_lethal_hits_ranged', false))) hasLethal = true;
  const expNormalHits = totalAttacks * Math.max(0.0, pHit - pCrit);
  const expCritHits = totalAttacks * pCrit;
  const expSustained = expCritHits * sustainedAvg;
  const expHits = expNormalHits + expCritHits + expSustained;

  // === WOUND ===
  const strength = gdIntOf(get(profile, 'strength', 4));
  const woundThreshold = calculateWoundThreshold(strength, toughness);
  let wPlus = false;
  let wMinus = false;
  let wRr = 0;
  const twin = hasTwinLinked(weaponId, board, target, tables);
  if (twin) {
    wRr |= WoundModifier.REROLL_FAILED;
    tags.push('Twin-Linked');
  }
  if (EP.hasEffectPlusOneWound(attacker)) wPlus = true;
  if (EP.hasEffectMinusOneWound(attacker)) wMinus = true;
  if (truthy(get(aFlags, 'reroll_wound_ones', false))) wRr |= WoundModifier.REROLL_ONES;
  if (truthy(get(aFlags, 'reroll_wounds', false))) wRr |= WoundModifier.REROLL_FAILED;
  const wrs = str(get(aFlags, V.FLAG_REROLL_WOUNDS, ''));
  if (wrs === 'ones') wRr |= WoundModifier.REROLL_ONES;
  else if (wrs === 'failed' || wrs === 'all') wRr |= WoundModifier.REROLL_FAILED;
  if (F.ork11eKustomDakkaWoundBonus(attacker, target) > 0) {
    wPlus = true;
    tags.push('Kustom Dakka');
  }
  if (isLanceWeapon(weaponId, board, tables) && truthy(get(aFlags, 'charged_this_turn', false))) {
    wPlus = true;
    tags.push('Lance');
  }
  if (F.ork11eRangedWoundPenalty(target, strength, toughness)) {
    wMinus = true;
    tags.push('Hulking Brutes');
  }
  if (wRr & WoundModifier.REROLL_FAILED) {
    if (!twin) tags.push('RR Wnds');
  } else if (wRr & WoundModifier.REROLL_ONES) tags.push('RR 1s Wnd');
  const critWound = getCriticalWoundThreshold(weaponId, target, board, T);
  if (critWound < 6) tags.push(gdFormat('Anti %d+', [critWound]));
  let wBits = wRr;
  if (wPlus) wBits |= WoundModifier.PLUS_ONE;
  if (wMinus) wBits |= WoundModifier.MINUS_ONE;
  const wNet = (wPlus ? 1 : 0) - (wMinus ? 1 : 0);
  // GODOT DEFECT I-1 (fixed behind the switch): the preview's wound odds follow the fixed re-roll.
  const wp = previewWoundProbs(wBits, woundThreshold, critWound, !godotDefect(env.ctx, 'I-1'));
  const hasDw = hasDevastatingWounds(weaponId, board, target, tables) || EP.hasEffectDevastatingWounds(attacker);
  let hitsNeedingRoll = expHits;
  let lethalAuto = 0.0;
  if (hasLethal) {
    lethalAuto = expCritHits;
    hitsNeedingRoll = expNormalHits + expSustained;
    tags.push('Lethal');
  }
  const expCritWounds = hitsNeedingRoll * wp.crit;
  const expRegWounds = Math.max(0.0, hitsNeedingRoll * wp.wound - expCritWounds);
  const expWounds = expRegWounds + expCritWounds + lethalAuto;
  if (weaponIsHazardousFor(shooterUnitId, weaponId, board, tables)) tags.push('Hazardous');

  // === SAVE ===
  let ap = gdIntOf(get(profile, 'ap', 0));
  const glow = F.ork11eGlowinDakkaApBonus(attacker, target, board);
  if (glow > 0) {
    ap = ap > 0 ? ap + glow : ap - glow;
    tags.push("Glowin' Dakka");
  }
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0) {
    const mag = Math.max(0, Math.abs(ap) - worsen);
    ap = mag > 0 ? -mag : 0;
    tags.push('Worsen AP');
  }
  let invuln = 0;
  for (const m of (get(target, 'models', []) ?? []) as Dict[]) {
    if (truthy(get(m, 'alive', true))) {
      invuln = gdIntOf(get(m, 'invuln', 0));
      break;
    }
  }
  const eInv = EP.getEffectInvuln(target, env);
  if (eInv > 0 && (invuln === 0 || eInv < invuln)) invuln = eInv;
  const modifiedSave = saveStat + Math.abs(ap);
  let bestSave = modifiedSave;
  if (invuln > 0 && invuln < bestSave) bestSave = invuln;
  let saveProb = 0.0;
  if (bestSave <= 6) saveProb = Math.max(0.0, (7.0 - bestSave) / 6.0);
  const unsavedProb = 1.0 - saveProb;
  let dwWounds = 0.0;
  let regSave = expWounds;
  if (hasDw) {
    dwWounds = expCritWounds;
    regSave = expRegWounds + lethalAuto;
    tags.push('Dev Wounds');
  }
  const expUnsaved = regSave * unsavedProb + dwWounds;

  // === DAMAGE ===
  const damageRaw = str(get(profile, 'damage_raw', str(get(profile, 'damage', 1))));
  let avgDmg = averageDiceNotation(damageRaw);
  const melta = getMeltaValue(weaponId, board, tables);
  if (melta > 0) {
    avgDmg += melta;
    tags.push(gdFormat('Melta +%d', [melta]));
  }
  if (getUnitHalfDamage(target)) {
    avgDmg = Math.ceil(avgDmg / 2.0);
    tags.push('Half Dmg');
  }
  const minus = EP.getEffectMinusDamage(target, env);
  if (minus > 0) {
    avgDmg = Math.max(1.0, avgDmg - minus);
    tags.push(gdFormat('-%d Dmg', [minus]));
  }
  let expDamage = expUnsaved * avgDmg;
  const fnp = getUnitFnp(target, env);
  if (fnp > 0) {
    expDamage *= 1.0 - (7.0 - fnp) / 6.0;
    tags.push(gdFormat('FNP %d+', [fnp]));
  }
  const wpm = Number(get(tStats, 'wounds', 1));
  const alive = countAliveModels(target);
  let killed = 0.0;
  let effDmg = expDamage;
  if (wpm > 0.0) {
    const keep = fnp <= 0 ? 1.0 : 1.0 - (7.0 - fnp) / 6.0;
    effDmg = expUnsaved * Math.min(avgDmg, wpm) * keep;
    killed = Math.min(effDmg / wpm, alive);
  }
  const clampi = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
  return {
    weapon_id: weaponId,
    weapon_name: weaponName,
    shooter_id: shooterUnitId,
    target_id: targetUnitId,
    target_name: targetName,
    target_owner: gdIntOf(get(target, 'owner', 0)),
    model_count: modelCount,
    total_attacks: totalAttacks,
    base_bs: baseBs,
    bs: effBs,
    bs_no_cover: bsNoCover,
    hit_modifier: hitNet,
    hit_display: isTorrent ? 'Auto' : gdFormat('%d+', [clampi(effBs - hitNet, 2, 6)]),
    is_torrent: isTorrent,
    in_cover: inCover,
    cover_fraction: coverFraction,
    cover_bs_delta: coverBsDelta,
    strength,
    toughness,
    wound_threshold: woundThreshold,
    wound_modifier: wNet,
    wound_display: gdFormat('%d+', [clampi(woundThreshold - wNet, 2, 6)]),
    ap,
    save_stat: saveStat,
    modified_save: modifiedSave,
    invuln,
    best_save: bestSave,
    fnp,
    damage_raw: damageRaw,
    damage_avg: avgDmg,
    expected_hits: expHits,
    expected_wounds: expWounds,
    expected_unsaved: expUnsaved,
    expected_damage: expDamage,
    expected_effective_damage: effDmg,
    expected_models_killed: killed,
    active_tags: tags,
  };
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
export function previewAttack(...a: Parameters<typeof previewAttackOwned>): ReturnType<typeof previewAttackOwned> {
  return withWeaponOwner(a[1], () => previewAttackOwned(...a));
}
