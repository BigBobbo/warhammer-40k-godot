// Mathhammer (session Z3b, for Y5): the in-game panel as an ADAPTER onto the web
// Combat Calc's attack math (web/apps/calc/src/engine.mjs) — not a port of Godot's Mathhammer.gd simulator. It reads the
// live game from the engine state and builds the calc's scenario:
//   attacker  the selected unit + its attached characters: each weapon of the phase
//             (ranged for shooting, melee for the fight) with its carriers among the
//             alive models (unit card / RulesEngine.get_unit_weapons), its profile and
//             its keywords (AbilityRegistry.from_weapon); unit state (charged, remained
//             stationary, moved, engaged) and active effects (EffectPrimitives flags:
//             lethal / sustained / devastating / +1 hit / +1 wound / re-rolls / AP / D / A …)
//   defender  one allocation group per unit of the attached unit (W, T, Sv, InSv, a
//             wounded model's wounds left, CHARACTER), keywords, and its effects (invuln,
//             cover, Stealth, FNP, -1 wound / -1 hit in melee, -D, worsen AP)
// ENGINE MODE (the default whenever the engine can resolve every selected weapon against
// the defender): each weapon's modifiers come from the engine's attack summary
// (@w40k/engine/attack attackSummaryFor — the real attack pipeline on a copy of the state,
// so every codex hook and effect is in: ka'tah stances, Combat Doctrines, Waaagh!,
// detachment / datasheet / stratagem modifiers, cover, Heavy, Indirect, Anti, Lance, half
// range): its hit threshold, net hit / wound modifiers, re-rolls, critical thresholds,
// Lethal / Sustained / Devastating / Twin-linked / Precision, S, final AP and D, the target's
// save modifier and Feel No Pain. The keywords the engine already folded in (Heavy, Lance,
// Indirect, Anti, Ignores Cover) are taken off the calc weapon so nothing applies twice, and
// the generic effect reading below is skipped (except +A effects: the calc rolls the attack
// count itself, so codex rules that add attacks are not carried over). Otherwise (the pipeline's safety net drops every model, no
// loadout resolver in the context) the adapter falls back to that generic reading:
// plus the manual rule toggles of Godot's panel (MathhammerUI._populate_rule_toggles:
// ids, names, descriptions and phase filter) mapped to calc modifiers. The calc's
// `simulate` is injected by the host (a package does not import an app); the
// result is shown as Godot's "Results Summary" + "Damage Distribution".
//
//   mountMathhammer(host, model, { attackerId, defenderId, phase }, { simulate })

import { getEffectCritHitOn, getEffectFnp, getEffectImproveApScoped, getEffectInvuln, getEffectMinusDamage, getEffectPlusAttacks, getEffectWorsenAp, hasEffectCover, hasEffectDevastatingWounds, hasEffectIgnoresCover, hasEffectLance, hasEffectLethalHits, hasEffectMinusOneHit, hasEffectMinusOneHitDefenseMelee, hasEffectMinusOneWound, hasEffectMinusOneWoundDefense, hasEffectPlusOneHit, hasEffectPlusOneWound, hasEffectPrecisionMelee, hasEffectPrecisionRanged, hasEffectStealth, hasEffectSustainedHits } from '@w40k/engine/effects';
import { fromWeapon } from '@w40k/engine/weapons';
import { attackSummaryFor } from '@w40k/engine/attack';
import type { AttackSummary } from '@w40k/engine/attack';
import { generateWeaponId } from '@w40k/engine/data';
import { Phase } from '@w40k/engine/state';
import { esc, isDict, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiModel } from './model.ts';
import { unitCardView } from './unit-card.ts';

export type MathhammerPhase = 'shooting' | 'melee';

/** MathhammerUI._populate_rule_toggles (MathhammerUI.gd:694-727): id, name, description, phase ("both" / "shooting" / "melee"). */
export const MATHHAMMER_TOGGLES: readonly { id: string; name: string; description: string; phase: 'both' | 'shooting' | 'melee' }[] = [
  { id: 'lethal_hits', name: 'Lethal Hits', description: '6s to hit automatically wound', phase: 'both' },
  { id: 'sustained_hits', name: 'Sustained Hits', description: '6s to hit generate extra hits', phase: 'both' },
  { id: 'twin_linked', name: 'Twin-linked', description: 'Re-roll all failed wound rolls (weapon keyword)', phase: 'both' },
  { id: 'devastating_wounds', name: 'Devastating Wounds', description: '6s to wound become mortal wounds', phase: 'both' },
  { id: 'cover', name: 'Target in Cover', description: 'Defender has cover bonus', phase: 'shooting' },
  { id: 'hit_plus_1', name: '+1 to Hit', description: 'Bonus to hit rolls', phase: 'both' },
  { id: 'wound_plus_1', name: '+1 to Wound', description: 'Bonus to wound rolls', phase: 'both' },
  { id: 'save_plus_1', name: '+1 to Save', description: 'Defender gets +1 to save rolls (capped at +1 per 10e rules)', phase: 'both' },
  { id: 'save_minus_1', name: '-1 to Save', description: 'Defender gets -1 to save rolls (capped at -1 per 10e rules)', phase: 'both' },
  { id: 'torrent', name: 'Torrent', description: 'Auto-hit (no hit roll, no critical hits)', phase: 'shooting' },
  { id: 'reroll_hits_ones', name: 'Re-roll 1s to Hit', description: 'Re-roll hit rolls of 1', phase: 'both' },
  { id: 'reroll_hits_failed', name: 'Re-roll All Failed Hits', description: 'Re-roll all failed hit rolls', phase: 'both' },
  { id: 'reroll_wounds_ones', name: 'Re-roll 1s to Wound', description: 'Re-roll wound rolls of 1', phase: 'both' },
  { id: 'reroll_wounds_failed', name: 'Re-roll All Failed Wounds', description: 'Re-roll all failed wound rolls (e.g. Twin-linked ability)', phase: 'both' },
  { id: 'rapid_fire', name: 'Rapid Fire Range', description: '+X attacks at half range (per model)', phase: 'shooting' },
  { id: 'lance_charged', name: 'Charged (Lance +1 Wound)', description: 'Unit charged this turn - Lance weapons get +1 to wound', phase: 'both' },
  { id: 'invuln_6', name: 'Invulnerable Save 6+', description: 'Defender has 6+ invulnerable save (ignores AP)', phase: 'both' },
  { id: 'invuln_5', name: 'Invulnerable Save 5+', description: 'Defender has 5+ invulnerable save (ignores AP)', phase: 'both' },
  { id: 'invuln_4', name: 'Invulnerable Save 4+', description: 'Defender has 4+ invulnerable save (ignores AP)', phase: 'both' },
  { id: 'invuln_3', name: 'Invulnerable Save 3+', description: 'Defender has 3+ invulnerable save (ignores AP)', phase: 'both' },
  { id: 'invuln_2', name: 'Invulnerable Save 2+', description: 'Defender has 2+ invulnerable save (ignores AP)', phase: 'both' },
  { id: 'anti_infantry_4', name: 'Anti-Infantry 4+', description: 'Critical wounds on 4+ vs INFANTRY targets', phase: 'both' },
  { id: 'anti_vehicle_4', name: 'Anti-Vehicle 4+', description: 'Critical wounds on 4+ vs VEHICLE targets', phase: 'both' },
  { id: 'anti_monster_4', name: 'Anti-Monster 4+', description: 'Critical wounds on 4+ vs MONSTER targets', phase: 'both' },
  { id: 'conversion_4', name: 'Conversion 4+', description: 'Critical hits on 4+ (assumes 12"+ range to target)', phase: 'shooting' },
  { id: 'conversion_5', name: 'Conversion 5+', description: 'Critical hits on 5+ (assumes 12"+ range to target)', phase: 'shooting' },
  { id: 'feel_no_pain_6', name: 'Feel No Pain 6+', description: 'Defender ignores wounds on 6+', phase: 'both' },
  { id: 'feel_no_pain_5', name: 'Feel No Pain 5+', description: 'Defender ignores wounds on 5+', phase: 'both' },
  { id: 'feel_no_pain_4', name: 'Feel No Pain 4+', description: 'Defender ignores wounds on 4+', phase: 'both' },
];

/**
 * Godot Mathhammer capabilities the calc adapter does not cover (MATRIX GAPS, owner "calc" unless noted):
 * the matrix lists them; tests assert the list so a newly covered one is removed here too.
 */
export const MATHHAMMER_GAPS: readonly { id: string; godot: string; why: string }[] = [
  // closed (Phase 5 row 12): waaagh_active (the attackers' waaagh_active flag on the engine-summary copy),
  // compare_weapons (compareWeapons), compare_targets (compareTargets + Select Multiple Defenders),
  // custom_defender (MathhammerOptions.defenderOverride), multi_attackers (MathhammerOptions.attackerIds)
];

// ── calc scenario (engine.mjs's documented shape) ───────────────────────────

export interface CalcWeapon {
  name: string;
  count: number;
  melee: boolean;
  A: string;
  skill: number | null;
  S: number;
  AP: number;
  D: string;
  kw: Dict;
  vm?: boolean;
  lead?: boolean;
  /** Per-weapon modifiers (the calc merges them over the unit's: engine.mjs mergeMods). */
  mods?: Dict;
}
export interface CalcScenario {
  attackers: { name: string; mods: Dict; weapons: CalcWeapon[]; allVehicleMonster?: boolean }[];
  defender: { name: string; keywords: string[]; groups: Dict[]; mods: Dict };
  trials?: number;
  seed?: number;
}
export interface CalcResult {
  trials: number;
  totalModels: number;
  totalWounds: number;
  meanKills: number;
  meanWounds: number;
  pWipe: number;
  kills: number[];
  killsAtLeast: number[];
  wounds: number[];
  woundsAtLeast: number[];
  steps: Dict;
  [k: string]: unknown;
}
export type Simulate = (s: CalcScenario) => CalcResult;

const num = (v: unknown, d = 0): number => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : d;
};
const flagsOf = (u: Dict | undefined): Dict => (isDict(u?.flags) ? (u as Dict).flags : {});
const kwOf = (u: Dict | undefined): string[] => ((u?.meta?.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase());

/** The weapon's keywords (AbilityRegistry.from_weapon entries) as the calc's kw. */
export function calcKeywords(weapon: Dict): Dict {
  const kw: Dict = {};
  const anti: Dict[] = [];
  for (const e of fromWeapon(weapon)) {
    switch (String(e.id ?? '')) {
      case 'torrent': kw.torrent = true; break;
      case 'lethal_hits': kw.lethal = true; break;
      case 'sustained_hits': kw.sustained = Number(e.x ?? 1); if (e.dice) kw.sustainedDice = true; break;
      case 'devastating_wounds': kw.dev = true; break;
      case 'twin_linked': kw.twin = true; break;
      case 'blast': kw.blast = 1; break;
      case 'cleave': kw.cleave = Number(e.x ?? 1); break;
      case 'rapid_fire': kw.rapidFire = Number(e.x ?? 1); break;
      case 'melta': kw.melta = Number(e.x ?? 1); break;
      case 'heavy': kw.heavy = true; break;
      case 'lance': kw.lance = true; break;
      case 'ignores_cover': kw.ignoresCover = true; break;
      case 'indirect_fire': kw.indirect = true; break;
      case 'precision': kw.precision = true; break;
      case 'hazardous': kw.hazardous = true; break;
      case 'psychic': kw.psychic = true; break;
      case 'pistol': kw.pistol = true; break;
      case 'close_quarters': kw.cq = true; break;
      case 'anti': anti.push({ keyword: String(e.keyword ?? ''), threshold: Number(e.threshold ?? 6) }); break;
      default: break;
    }
  }
  if (anti.length > 0) kw.anti = anti;
  return kw;
}

export interface MathhammerOptions {
  attackerId: string;
  /** Godot "Attackers (select multiple)": further attacking units (each with its attached characters). */
  attackerIds?: readonly string[];
  defenderId: string;
  /** Godot "Custom Defender Stats": the defender as one group of these stats, null / absent = the live unit. */
  defenderOverride?: DefenderOverride | null;
  /** Godot "Waaagh! Active" (MathhammerRuleModifiers): absent = auto (on when an attacker is ORKS). */
  waaagh?: boolean;
  phase: MathhammerPhase;
  /** Godot toggle id -> on. */
  toggles?: { readonly [id: string]: boolean };
  /** weapon key ("unitId|name|type") -> attack count (default: its carriers). */
  counts?: { readonly [key: string]: number };
  trials?: number;
  seed?: number;
}

export interface MathhammerWeaponRow {
  key: string;
  unitId: string;
  name: string;
  profile: string;
  carriers: number;
  count: number;
  keywords: string;
}

export interface MathhammerBuild {
  scenario: CalcScenario;
  weapons: MathhammerWeaponRow[];
  /** What the adapter read from the engine state (shown under the toggles). */
  live: string[];
}

/** The attacking unit's group (itself + attached characters), alive models only. */
function groupIds(state: State, id: string): string[] {
  const u = state.units?.[id] as Dict | undefined;
  const ad = isDict(u?.attachment_data) ? u!.attachment_data : {};
  return [id, ...((ad.attached_characters ?? []) as unknown[]).map(String)].filter((x) => isDict(state.units?.[x]));
}

const REROLL: { readonly [k: string]: string } = { none: 'none', ones: 'ones', ones_twos: 'ones', fail: 'fail', noncrit: 'noncrit' };

/** The engine's effective profile of a weapon of `uid` against `defenderId` (attackSummaryFor), or null when it does not resolve. */
export function engineWeaponSummary(model: UiModel, uid: string, defenderId: string, name: string, type: string, melee: boolean): AttackSummary | null {
  if (!isDict((model.ctx?.data as Dict | undefined)?.loadout)) return null;
  const ids = [...new Set([generateWeaponId(name, type), generateWeaponId(name)])];
  for (const wid of ids) {
    try {
      const s = attackSummaryFor(model.ctx, model.state as Dict, uid, defenderId, wid, { melee });
      if (s.ok) return s;
    } catch {
      // not resolvable in this context (e.g. an unported rule): the generic reading applies
    }
  }
  return null;
}

/** The calc weapon for an engine summary: profile values and per-weapon mods from the engine, folded keywords removed. */
export function engineCalcWeapon(base: CalcWeapon, s: AttackSummary): CalcWeapon {
  const kw: Dict = { ...base.kw };
  for (const k of ['heavy', 'lance', 'indirect', 'anti', 'ignoresCover']) delete kw[k];
  kw.lethal = s.hit.lethal;
  if (s.hit.sustained.value > 0) {
    kw.sustained = s.hit.sustained.value;
    if (s.hit.sustained.dice) kw.sustainedDice = true;
  } else {
    delete kw.sustained;
    delete kw.sustainedDice;
  }
  kw.dev = s.wound.devastating || s.save.devastating;
  kw.twin = s.wound.twin_linked;
  kw.precision = s.save.precision;
  kw.torrent = s.hit.torrent;
  for (const k of ['lethal', 'dev', 'twin', 'precision', 'torrent']) if (kw[k] !== true) delete kw[k];
  const shown = Number.parseInt(s.hit.threshold, 10);
  const mods: Dict = {
    hitMod: s.hit.modifier,
    woundMod: s.wound.modifier,
    rerollHits: REROLL[s.hit.reroll] ?? 'none',
    rerollWounds: REROLL[s.wound.reroll] ?? 'none',
    critHit: s.hit.critical_threshold,
    critWound: s.wound.critical_threshold,
  };
  if (s.attacks.models_in_half_range > 0) mods.halfRange = true;
  return {
    ...base,
    skill: s.hit.torrent ? null : Number.isFinite(shown) ? shown : base.skill,
    S: s.wound.strength ?? base.S,
    AP: s.save.reached ? Math.abs(s.save.ap) : base.AP,
    D: s.save.damage !== '' ? s.save.damage : base.D,
    kw,
    mods,
  };
}

/** One live line per engine ledger entry ("source: detail"), de-duplicated. */
function ledgerLines(s: AttackSummary): string[] {
  const out: string[] = [];
  for (const e of [...s.hit.ledger, ...s.wound.ledger] as Dict[]) {
    const line = `engine: ${String(e.source ?? '')} — ${String(e.detail ?? e.effect ?? '')}`;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/** MathhammerUI "Custom Defender Stats" (MathhammerUI.gd:290 / _build_defender_config overrides): one group of these. */
export interface DefenderOverride {
  toughness: number;
  save: number;
  wounds: number;
  models: number;
  /** 0 = none */
  invuln: number;
  /** 0 = none */
  fnp: number;
}

/** The attacking units: the selected one, then the other selected attackers (Godot "Attackers (select multiple)"), never the defender. */
export function mathhammerAttackers(state: State, o: MathhammerOptions): string[] {
  const out: string[] = [];
  for (const id of [o.attackerId, ...(o.attackerIds ?? [])]) if (id && id !== o.defenderId && isDict(state.units?.[id]) && !out.includes(id)) out.push(id);
  return out;
}

/** Waaagh! Active (MathhammerRuleModifiers "waaagh_active", auto-detected for ORKS attackers, MathhammerUI.gd:956): the option, else auto. */
export function mathhammerWaaagh(state: State, o: MathhammerOptions): boolean {
  if (typeof o.waaagh === 'boolean') return o.waaagh;
  return mathhammerAttackers(state, o).some((id) => kwOf(state.units?.[id] as Dict | undefined).includes('ORKS'));
}

/** Build the calc scenario for the attacker(s) attacking `defenderId` in `phase` from the live engine state. */
export function mathhammerScenario(model: UiModel, o: MathhammerOptions): MathhammerBuild {
  const state = model.state;
  const melee = o.phase === 'melee';
  const t = o.toggles ?? {};
  const live: string[] = [];
  const attackerIds = mathhammerAttackers(state, o);
  const def = state.units?.[o.defenderId] as Dict | undefined;
  const dFlags = flagsOf(def);
  // Waaagh! Active: the engine reads it as the attackers' waaagh_active flag (codex isRiledUp), so the summaries run on a copy with it set
  const waaagh = mathhammerWaaagh(state, o);
  let emodel: UiModel = model;
  if (waaagh) {
    const copy = structuredClone(state) as State;
    for (const aid of attackerIds) {
      if (!kwOf(copy.units?.[aid] as Dict | undefined).includes('ORKS')) continue;
      for (const gid of groupIds(copy, aid)) {
        const u = copy.units[gid] as Dict;
        u.flags = { ...(isDict(u.flags) ? u.flags : {}), waaagh_active: true };
      }
    }
    emodel = { ...model, state: copy };
    if (attackerIds.some((aid) => kwOf(state.units?.[aid] as Dict | undefined).includes('ORKS'))) live.push('Waaagh! active');
  }
  const weapons: MathhammerWeaponRow[] = [];
  const attackers: CalcScenario['attackers'] = [];
  let first: AttackSummary | null = null;
  for (const attackerId of attackerIds) {
    const att = state.units?.[attackerId] as Dict | undefined;
    const aFlags = flagsOf(att);
    const calcWeapons: CalcWeapon[] = [];
    const summaries: (AttackSummary | null)[] = [];
    /** The Anti-X toggles per calc weapon: what-ifs on top of the engine's (which has the weapon's own Anti folded in). */
    const toggleAnti: Dict[][] = [];
    for (const uid of groupIds(state, attackerId)) {
      const card = unitCardView({ ...model, selectedUnitId: uid }, uid);
      const raw = ((state.units[uid]?.meta?.weapons ?? []) as Dict[]).filter(isDict);
      const lead = uid !== attackerId;
      for (const w of card.weapons) {
        if ((w.type === 'Melee') !== melee) continue;
        const rw = raw.find((r) => String(r.name ?? r.weapon_name ?? '') === w.name && (String(r.type ?? '').toLowerCase() === 'melee') === melee) ?? {};
        const kw = calcKeywords(rw);
        if (t.torrent && !melee) kw.torrent = true;
        const anti = [['anti_infantry_4', 'INFANTRY'], ['anti_vehicle_4', 'VEHICLE'], ['anti_monster_4', 'MONSTER']].filter(([id]) => t[id]).map(([, k]) => ({ keyword: k, threshold: 4 }));
        if (anti.length > 0) kw.anti = [...((kw.anti ?? []) as Dict[]), ...anti];
        toggleAnti.push(anti);
        const carriers = w.carriers ?? card.aliveModels;
        const key = `${uid}|${w.name}|${w.type}`;
        const count = Math.max(0, Math.trunc(o.counts?.[key] ?? carriers));
        const skill = kw.torrent ? null : num(w.skill, 4);
        weapons.push({ key, unitId: uid, name: w.name, profile: `A ${w.attacks} · ${melee ? 'WS' : 'BS'} ${w.skill} · S ${w.strength} · AP ${w.ap} · D ${w.damage}`, carriers, count, keywords: w.rules });
        if (count <= 0) toggleAnti.pop();
        if (count > 0) {
          calcWeapons.push({ name: w.name, count, melee, A: String(w.attacks), skill, S: num(w.strength, 4), AP: Math.abs(num(w.ap, 0)), D: String(w.damage), kw, ...(lead ? { lead: true } : {}) });
          summaries.push(engineWeaponSummary(emodel, uid, o.defenderId, w.name, String(rw.type ?? w.type), melee));
        }
      }
    }
    // engine mode: every selected weapon resolved by the engine against the defender
    const engine = calcWeapons.length > 0 && summaries.every((x) => x !== null);
    const tag = attackerIds.length > 1 ? `${unitLabel(state, attackerId)}: ` : '';
    if (engine) {
      for (let i = 0; i < calcWeapons.length; i++) {
        const sm = summaries[i]!;
        const cw = engineCalcWeapon(calcWeapons[i], sm);
        if (toggleAnti[i].length > 0) cw.kw.anti = toggleAnti[i];
        if (t.torrent && !melee) { cw.kw.torrent = true; cw.skill = null; }
        calcWeapons[i] = cw;
        for (const l of ledgerLines(sm)) if (!live.includes(tag + l)) live.push(tag + l);
      }
      if (first === null) first = summaries[0]!;
      live.unshift(`${tag}modifiers: engine attack summary (codex rules and effects included)`);
    } else if (calcWeapons.length > 0) {
      live.unshift(`${tag}modifiers: generic effects (the engine could not resolve every weapon against this target)`);
    }
    // attacker mods: unit state + effects, then the manual toggles
    const mods: Dict = {};
    const add = (k: string, n: number): void => {
      mods[k] = Number(mods[k] ?? 0) + n;
    };
    if (aFlags.charged_this_turn === true) { mods.charged = true; live.push(`${tag}charged this turn`); }
    if (aFlags.remained_stationary === true) { mods.stationary = true; mods.heavyOk = true; live.push(`${tag}remained stationary`); }
    else if (aFlags.moved !== true && aFlags.advanced !== true) mods.heavyOk = true;
    if (!engine) {
      if (att && hasEffectLethalHits(att as never) || (melee && aFlags.effect_lethal_hits_melee)) { mods.lethal = true; live.push(`${tag}effect: Lethal Hits`); }
      if (att && hasEffectSustainedHits(att as never) || (melee && aFlags.effect_sustained_hits_melee)) { mods.sustained = Math.max(1, Number(mods.sustained ?? 0)); live.push(`${tag}effect: Sustained Hits 1`); }
      if (att && hasEffectDevastatingWounds(att as never)) { mods.dev = true; live.push(`${tag}effect: Devastating Wounds`); }
      if (att && hasEffectIgnoresCover(att as never)) { mods.ignoresCover = true; live.push(`${tag}effect: Ignores Cover`); }
      if (att && hasEffectLance(att as never)) { mods.lance = true; live.push(`${tag}effect: Lance`); }
      if (att && (melee ? hasEffectPrecisionMelee(att as never) : hasEffectPrecisionRanged(att as never))) { mods.precision = true; live.push(`${tag}effect: Precision`); }
      if (att && hasEffectPlusOneHit(att as never)) { add('hitMod', 1); live.push(`${tag}effect: +1 to hit`); }
      if (!melee && aFlags.effect_plus_one_hit_ranged === true) { add('hitMod', 1); live.push(`${tag}effect: +1 to hit (ranged)`); }
      if (att && hasEffectMinusOneHit(att as never)) { add('hitMod', -1); live.push(`${tag}effect: -1 to hit`); }
      if (att && hasEffectPlusOneWound(att as never)) { add('woundMod', 1); live.push(`${tag}effect: +1 to wound`); }
      if (att && hasEffectMinusOneWound(att as never)) { add('woundMod', -1); live.push(`${tag}effect: -1 to wound`); }
      const ap = att ? getEffectImproveApScoped(att as never, melee ? 'melee' : 'ranged') : 0;
      if (ap > 0) { add('apMod', ap); live.push(`${tag}effect: AP improved by ${ap}`); }
      const ch = att ? getEffectCritHitOn(att as never) : 0;
      if (ch > 0 && ch < 6) { mods.critHit = ch; live.push(`${tag}effect: critical hits on ${ch}+`); }
      if (melee && Number(aFlags.effect_plus_strength_melee ?? 0) > 0) { add('strengthMod', Number(aFlags.effect_plus_strength_melee)); live.push(`${tag}effect: +${aFlags.effect_plus_strength_melee} S (melee)`); }
      if (typeof aFlags.effect_reroll_hits === 'string' || aFlags.effect_reroll_hits === true) { mods.rerollHits = aFlags.effect_reroll_hits === 'ones' ? 'ones' : 'fail'; live.push(`${tag}effect: re-roll hits (${String(mods.rerollHits)})`); }
      if (typeof aFlags.effect_reroll_wounds === 'string' || aFlags.effect_reroll_wounds === true) { mods.rerollWounds = aFlags.effect_reroll_wounds === 'ones' ? 'ones' : 'fail'; live.push(`${tag}effect: re-roll wounds (${String(mods.rerollWounds)})`); }
    }
    // +A effects: the summary does not split the attack count per weapon (the calc rolls A), so they are read in both modes
    const pa = att ? getEffectPlusAttacks(att as never) : 0;
    if (pa > 0) { add('attacksMod', pa); live.push(`${tag}effect: +${pa} attacks`); }
    // manual toggles (Godot's panel)
    if (t.lethal_hits) mods.lethal = true;
    if (t.sustained_hits) mods.sustained = Math.max(1, Number(mods.sustained ?? 0));
    if (t.twin_linked) mods.twin = true;
    if (t.devastating_wounds) mods.dev = true;
    if (t.hit_plus_1) add('hitMod', 1);
    if (t.wound_plus_1) add('woundMod', 1);
    if (t.reroll_hits_ones && mods.rerollHits !== 'fail') mods.rerollHits = 'ones';
    if (t.reroll_hits_failed) mods.rerollHits = 'fail';
    if (t.reroll_wounds_ones && mods.rerollWounds !== 'fail') mods.rerollWounds = 'ones';
    if (t.reroll_wounds_failed) mods.rerollWounds = 'fail';
    if (t.rapid_fire && !melee) mods.halfRange = true;
    if (t.lance_charged) mods.charged = true;
    if (!melee && t.conversion_4) mods.critHit = Math.min(Number(mods.critHit ?? 6), 4);
    else if (!melee && t.conversion_5) mods.critHit = Math.min(Number(mods.critHit ?? 6), 5);
    attackers.push({ name: unitLabel(state, attackerId), mods, weapons: calcWeapons });
  }
  const engine = first !== null;
  // defender: one group per unit of the attached unit
  const dmods: Dict = {};
  let groups: Dict[] = [];
  const groupUids: string[] = [];
  const keywords = new Set<string>();
  for (const uid of groupIds(state, o.defenderId)) {
    const card = unitCardView({ ...model, selectedUnitId: uid }, uid);
    const u = state.units[uid] as Dict;
    for (const k of kwOf(u)) keywords.add(k);
    const alive = card.models.filter((m) => m.alive);
    if (alive.length === 0) continue;
    const stats = (u.meta?.stats ?? {}) as Dict;
    const wounded = alive.find((m) => m.wounds < m.maxWounds);
    const eInv = getEffectInvuln(u as never);
    const inv = [num(stats.invuln, 0), eInv].filter((x) => x > 0);
    groupUids.push(uid);
    groups.push({
      name: unitLabel(state, uid),
      count: alive.length,
      W: Math.max(...alive.map((m) => m.maxWounds), 1),
      T: num(stats.toughness, 4),
      Sv: num(stats.save, 7),
      InSv: inv.length > 0 ? Math.min(...inv) : 0,
      character: kwOf(u).includes('CHARACTER'),
      woundsLeftFirst: wounded ? wounded.wounds : null,
      fnp: getEffectFnp(u as never) || 0,
    });
  }
  const ov = o.defenderOverride ?? null;
  if (!engine) {
    if (def && !melee && hasEffectCover(def as never)) { dmods.cover = true; live.push('defender: in cover (effect)'); }
    if (def && !melee && hasEffectStealth(def as never)) { dmods.hitMod = Number(dmods.hitMod ?? 0) - 1; live.push('defender: Stealth (-1 to hit)'); }
    if (def && melee && hasEffectMinusOneHitDefenseMelee(def as never)) { dmods.hitMod = Number(dmods.hitMod ?? 0) - 1; live.push('defender: -1 to hit (melee)'); }
    if (def && hasEffectMinusOneWoundDefense(def as never)) { dmods.woundMod = -1; live.push('defender: -1 to wound'); }
  }
  const md = def ? getEffectMinusDamage(def as never) : 0;
  if (md > 0) { dmods.damageReduction = md; live.push(`defender: -${md} damage`); }
  const wa = def && !engine ? getEffectWorsenAp(def as never) : 0;
  if (wa > 0) { dmods.apReduce = wa; live.push(`defender: AP worsened by ${wa}`); }
  if (ov === null && groups.some((g) => Number(g.fnp) > 0)) live.push(`defender: Feel No Pain ${Math.min(...groups.map((g) => Number(g.fnp) || 7))}+ (effect)`);
  if (!melee && t.cover) dmods.cover = true;
  if (engine) {
    // the target's save modifier and Feel No Pain as the engine resolves them (codex save_roll_bonus / FNP rules)
    const tg0 = groups[groupUids.indexOf(o.defenderId)];
    if (ov === null && tg0 && first!.wound.toughness !== null && first!.wound.toughness !== tg0.T) { live.push(`defender: T ${first!.wound.toughness} (engine; datasheet ${tg0.T})`); tg0.T = first!.wound.toughness; }
    if (first!.save.save_modifier !== 0) { dmods.saveMod = first!.save.save_modifier; live.push(`defender: save modifier ${first!.save.save_modifier > 0 ? '+' : ''}${first!.save.save_modifier} (engine)`); }
    if (ov === null && first!.save.fnp > 0) {
      const tg = groups[groupUids.indexOf(o.defenderId)];
      if (tg && (Number(tg.fnp) === 0 || first!.save.fnp < Number(tg.fnp))) { tg.fnp = first!.save.fnp; live.push(`defender: Feel No Pain ${first!.save.fnp}+ (engine)`); }
    }
  }
  if (ov !== null) {
    // Custom Defender Stats: the defender is one group of these (Godot replaces the live models' stats)
    groups = [{ name: `${unitLabel(state, o.defenderId)} (custom)`, count: Math.max(1, Math.trunc(ov.models)), W: Math.max(1, Math.trunc(ov.wounds)), T: Math.max(1, Math.trunc(ov.toughness)), Sv: Math.max(2, Math.trunc(ov.save)), InSv: ov.invuln > 0 ? Math.trunc(ov.invuln) : 0, character: false, woundsLeftFirst: null, fnp: ov.fnp > 0 ? Math.trunc(ov.fnp) : 0 }];
    live.push(`defender: custom stats (T ${ov.toughness}, Sv ${ov.save}+, W ${ov.wounds}, ${ov.models} models${ov.invuln > 0 ? `, ${ov.invuln}++` : ''}${ov.fnp > 0 ? `, FNP ${ov.fnp}+` : ''})`);
  }
  const sm = (t.save_plus_1 ? 1 : 0) - (t.save_minus_1 ? 1 : 0) + Number(dmods.saveMod ?? 0);
  delete dmods.saveMod;
  if (sm !== 0) dmods.saveMod = sm;
  const invT = [2, 3, 4, 5, 6].find((n) => t[`invuln_${n}`]);
  if (invT !== undefined) dmods.invuln = invT;
  const fnpT = [4, 5, 6].find((n) => t[`feel_no_pain_${n}`]);
  if (fnpT !== undefined) dmods.fnp = fnpT;
  if (dFlags.in_engagement === true && (keywords.has('MONSTER') || keywords.has('VEHICLE'))) dmods.engagedMV = true;
  return {
    scenario: {
      attackers,
      defender: { name: unitLabel(state, o.defenderId), keywords: [...keywords], groups, mods: dmods },
      trials: o.trials ?? 10000,
      seed: o.seed,
    },
    weapons,
    live,
  };
}

/** One row of a comparison (Compare Weapons / Compare Targets). */
export interface MathhammerComparisonRow {
  key: string;
  label: string;
  meanWounds: number;
  meanKills: number;
  totalModels: number;
  pWipe: number;
  /** P(at least one model destroyed) */
  pKill: number;
}

function comparisonRow(key: string, label: string, r: CalcResult): MathhammerComparisonRow {
  return { key, label, meanWounds: r.meanWounds, meanKills: r.meanKills, totalModels: r.totalModels, pWipe: r.pWipe, pKill: Number(r.killsAtLeast?.[1] ?? 0) };
}

/**
 * MathhammerUI "Compare Weapons" (_on_compare_weapons_pressed, MathhammerUI.gd:2216): every selected weapon (count > 0)
 * simulated alone against the defender, the others at 0.
 */
export function compareWeapons(model: UiModel, o: MathhammerOptions, simulate: Simulate): MathhammerComparisonRow[] {
  const rows = mathhammerScenario(model, o).weapons.filter((w) => w.count > 0);
  return rows.map((w) => {
    const counts: { [k: string]: number } = {};
    for (const x of mathhammerScenario(model, o).weapons) counts[x.key] = x.key === w.key ? w.count : 0;
    return comparisonRow(w.key, `${w.name} ×${w.count}`, simulate(mathhammerScenario(model, { ...o, counts }).scenario));
  });
}

/**
 * MathhammerUI "Compare Targets" (_on_compare_targets_pressed, MathhammerUI.gd:2605; "Select Multiple Defenders"): the
 * same attack against each defender (2+), best first as Godot sorts its breakdown by expected damage.
 */
export function compareTargets(model: UiModel, o: MathhammerOptions, defenderIds: readonly string[], simulate: Simulate): MathhammerComparisonRow[] {
  return defenderIds
    .filter((d) => isDict(model.state.units?.[d]) && !mathhammerAttackers(model.state, { ...o, defenderId: '' }).includes(d))
    .map((d) => comparisonRow(d, unitLabel(model.state, d), simulate(mathhammerScenario(model, { ...o, defenderId: d, defenderOverride: null }).scenario)))
    .sort((a, b) => b.meanWounds - a.meanWounds);
}

// ── result view ────────────────────────────────────────────────────────────

export interface MathhammerResultView {
  summary: string[];
  /** MathhammerUI "Damage Distribution": "Mean: %.1f wounds  |  %d unique outcomes", then a bar per outcome. */
  subtitle: string;
  /** tone: _get_histogram_bar_color — 'avg' within 0.5 of the mean (gold), 'below' (blue), 'above' (green). */
  bars: { wounds: number; p: number; label: string; tone: 'below' | 'avg' | 'above' }[];
}

/**
 * Godot's percentage labels (MathhammerUI.gd:1617-1625, :1678): a vertical chart (≤ 20 bars) shows "%.0f%%" from 1%,
 * "%.1f%%" from 0.1% when there are ≤ 15 bars, else nothing; a horizontal chart (> 20 bars) always "%.1f%%".
 */
export function distributionLabel(p: number, bars: number): string {
  const v = p * 100;
  if (bars > 20) return `${v.toFixed(1)}%`;
  if (v >= 1) return `${v.toFixed(0)}%`;
  if (v >= 0.1 && bars <= 15) return `${v.toFixed(1)}%`;
  return '';
}

export function mathhammerResultView(r: CalcResult): MathhammerResultView {
  const outcomes = r.wounds.map((p, w) => ({ w, p })).filter((x) => x.p > 0);
  return {
    summary: [
      `Average wounds: ${r.meanWounds.toFixed(2)} of ${r.totalWounds}`,
      `Average models destroyed: ${r.meanKills.toFixed(2)} of ${r.totalModels}`,
      `Unit destroyed: ${(r.pWipe * 100).toFixed(1)}%`,
      `Per trial: ${Number(r.steps.attacks ?? 0).toFixed(1)} attacks → ${Number(r.steps.hits ?? 0).toFixed(1)} hits → ${Number(r.steps.wounds ?? 0).toFixed(1)} wounds → ${Number(r.steps.unsaved ?? 0).toFixed(1)} unsaved`,
      `${r.trials} trials`,
    ],
    subtitle: `Mean: ${r.meanWounds.toFixed(1)} wounds  |  ${outcomes.length} unique outcomes`,
    bars: outcomes.map((x) => ({ wounds: x.w, p: x.p, label: distributionLabel(x.p, outcomes.length), tone: Math.abs(x.w - r.meanWounds) < 0.5 ? 'avg' : x.w < r.meanWounds ? 'below' : 'above' })),
  };
}

// ── the panel ──────────────────────────────────────────────────────────────

export interface Mathhammer {
  el: HTMLElement;
  /** The panel's current choices (phase, toggles, counts, trials): carried over when the host re-mounts it. */
  options(): MathhammerOptions;
  build(): MathhammerBuild;
  run(): MathhammerResultView;
  /** Compare Weapons: each selected weapon alone, best first. */
  compareWeapons(): MathhammerComparisonRow[];
  /** Compare Targets: the attack against each defender ticked under Select Multiple Defenders, best first. */
  compareTargets(): MathhammerComparisonRow[];
  destroy(): void;
}

/** Units with an alive model, by owner (the panel's attacker / defender lists). */
function unitsOf(state: State, owner: number): string[] {
  return Object.entries((state.units ?? {}) as Dict)
    .filter(([, u]) => isDict(u) && Number((u as Dict).owner ?? 0) === owner && (((u as Dict).models ?? []) as Dict[]).some((m) => m?.alive !== false))
    .map(([id]) => id);
}

/** Godot _populate_override_from_defender: the custom stats start from the defender's datasheet. */
export function defenderOverrideFrom(state: State, defenderId: string): DefenderOverride {
  const u = (state.units?.[defenderId] ?? {}) as Dict;
  const stats = (u.meta?.stats ?? {}) as Dict;
  const alive = ((u.models ?? []) as Dict[]).filter((m) => m?.alive !== false);
  return { toughness: num(stats.toughness, 4), save: num(stats.save, 4), wounds: num(stats.wounds, 1), models: Math.max(1, alive.length), invuln: num(stats.invuln, 0), fnp: 0 };
}

/** The "🎲 Mathhammer Analysis" panel: units, phase, weapon counts, rule toggles, trials, Run Simulation, comparisons, results. */
/**
 * deps.unitSelection false: the host draws Godot's Unit Selection (attacker / defender selects) itself
 * (mountMathhammerPanel, the HUD's Mathhammer tab): the panel leaves out its own two selects (one control each).
 */
export function mountMathhammer(host: HTMLElement, model: UiModel, init: MathhammerOptions, deps: { simulate: Simulate; unitSelection?: boolean }): Mathhammer {
  const el = host.ownerDocument.createElement('section');
  el.className = 'uk-panel uk-mathhammer';
  host.appendChild(el);
  let o: MathhammerOptions = { ...init, toggles: { ...(init.toggles ?? {}) }, counts: { ...(init.counts ?? {}) } };
  let result: MathhammerResultView | null = null;
  let comparison: { title: string; rows: MathhammerComparisonRow[] } | null = null;
  let multiDef = false;
  let defenders: string[] = [];
  const owner = (id: string): number => Number((model.state.units?.[id] as Dict | undefined)?.owner ?? 0);
  const paint = (): void => {
    const b = mathhammerScenario(model, o);
    const toggles = MATHHAMMER_TOGGLES.filter((x) => x.phase === 'both' || x.phase === o.phase);
    const me = owner(o.attackerId);
    const friends = unitsOf(model.state, me);
    const enemies = unitsOf(model.state, me === 1 ? 2 : 1);
    const attackers = mathhammerAttackers(model.state, o);
    const orks = attackers.some((id) => kwOf(model.state.units?.[id] as Dict | undefined).includes('ORKS'));
    const ov = o.defenderOverride ?? null;
    const opt = (id: string, sel: boolean): string => `<option value="${esc(id)}"${sel ? ' selected' : ''}>${esc(unitLabel(model.state, id))}</option>`;
    const ovInput = (k: keyof DefenderOverride, label: string, min: number, max: number): string => `<label>${label} <input type="number" min="${min}" max="${max}" value="${ov ? ov[k] : 0}" data-uk-mh-ov="${k}"></label>`;
    el.innerHTML =
      `<div class="uk-mh-title">🎲 Mathhammer Analysis</div>` +
      (deps.unitSelection === false ? '' : `<label class="uk-mh-row">Attacker: <select data-uk-mh-attacker>${friends.map((id) => opt(id, id === o.attackerId)).join('')}</select></label>`) +
      (friends.length > 1 ? `<details class="uk-mh-multi"${(o.attackerIds ?? []).length ? ' open' : ''}><summary>Attackers (select multiple)</summary>${friends.filter((id) => id !== o.attackerId).map((id) => `<label><input type="checkbox" data-uk-mh-attackers="${esc(id)}"${(o.attackerIds ?? []).includes(id) ? ' checked' : ''}> ${esc(unitLabel(model.state, id))}</label>`).join('')}</details>` : '') +
      (deps.unitSelection === false ? '' : `<label class="uk-mh-row">Defender: <select data-uk-mh-defender>${enemies.map((id) => opt(id, id === o.defenderId)).join('')}</select></label>`) +
      `<div class="uk-mh-units"><b>${esc(attackers.map((id) => unitLabel(model.state, id)).join(' + '))}</b> → <b>${esc(unitLabel(model.state, o.defenderId))}</b></div>` +
      `<label class="uk-mh-row"><input type="checkbox" data-uk-mh-multidef${multiDef ? ' checked' : ''}> Select Multiple Defenders</label>` +
      (multiDef ? `<div class="uk-mh-defenders">${enemies.map((id) => `<label><input type="checkbox" data-uk-mh-def="${esc(id)}"${defenders.includes(id) ? ' checked' : ''}> ${esc(unitLabel(model.state, id))}</label>`).join('')}<div class="uk-muted uk-tiny">Select 2+ defenders, then press Compare Targets</div></div>` : '') +
      `<label class="uk-mh-row"><input type="checkbox" data-uk-mh-override${ov ? ' checked' : ''}> Custom Defender Stats</label>` +
      (ov ? `<div class="uk-mh-override">${ovInput('toughness', 'T', 1, 20)}${ovInput('save', 'Sv', 2, 7)}${ovInput('wounds', 'W', 1, 30)}${ovInput('models', 'Models', 1, 40)}${ovInput('invuln', 'Invuln (0 = none)', 0, 6)}${ovInput('fnp', 'FNP (0 = none)', 0, 6)}</div>` : '') +
      `<label class="uk-mh-row">Phase: <select data-uk-mh-phase><option value="shooting"${o.phase === 'shooting' ? ' selected' : ''}>Shooting</option><option value="melee"${o.phase === 'melee' ? ' selected' : ''}>Melee</option></select></label>` +
      `<div class="uk-mh-head">Weapon Selection</div>` +
      (b.weapons.length === 0 ? `<div class="uk-muted">  (no ${o.phase === 'melee' ? 'melee' : 'ranged'} weapons)</div>` : '') +
      b.weapons.map((w) => `<label class="uk-mh-weapon" data-uk-mh-weapon="${esc(w.key)}"><span>${esc(w.name)}<span class="uk-muted uk-tiny"> ${esc(w.profile)}${w.keywords ? ` · ${esc(w.keywords)}` : ''}</span></span><input type="number" min="0" max="99" value="${w.count}" data-uk-mh-count="${esc(w.key)}"><span class="uk-muted"> attacks (base: ${w.carriers})</span></label>`).join('') +
      `<div class="uk-mh-head">Rule Modifiers</div>` +
      (b.live.length > 0 ? `<div class="uk-mh-live uk-tiny">From the game: ${esc(b.live.join(' · '))}</div>` : '') +
      (orks ? `<label class="uk-mh-row" title="Ork faction ability active (auto-detected for ORKS)"><input type="checkbox" data-uk-mh-waaagh${mathhammerWaaagh(model.state, o) ? ' checked' : ''}> Waaagh! Active</label>` : '') +
      `<div class="uk-mh-toggles">${toggles.map((x) => `<label title="${esc(x.description)}"><input type="checkbox" data-uk-mh-toggle="${x.id}"${o.toggles?.[x.id] ? ' checked' : ''}> ${esc(x.name)}</label>`).join('')}</div>` +
      `<label class="uk-mh-row">Trials: <input type="number" min="100" max="100000" step="100" value="${o.trials ?? 10000}" data-uk-mh-trials></label>` +
      `<div class="uk-mh-actions"><button type="button" class="uk-btn uk-primary" data-uk-mh-run>Run Simulation</button><button type="button" class="uk-btn" data-uk-mh-compare-weapons${b.weapons.filter((w) => w.count > 0).length < 2 ? ' disabled' : ''}>Compare Weapons</button><button type="button" class="uk-btn" data-uk-mh-compare-targets${defenders.length < 2 ? ' disabled' : ''}>Compare Targets</button><button type="button" class="uk-btn" data-uk-mh-clear>Clear Results</button></div>` +
      (comparison === null
        ? ''
        : `<div class="uk-mh-head">${esc(comparison.title)}</div><table class="uk-mh-compare" data-uk-mh-compare><thead><tr><th></th><th>Avg wounds</th><th>Avg models destroyed</th><th>≥1 destroyed</th><th>Wiped</th></tr></thead><tbody>${comparison.rows.map((r, i) => `<tr data-uk-mh-compare-row="${esc(r.key)}"${i === 0 ? ' class="uk-mh-best"' : ''}><td>${esc(r.label)}</td><td>${r.meanWounds.toFixed(2)}</td><td>${r.meanKills.toFixed(2)} / ${r.totalModels}</td><td>${(r.pKill * 100).toFixed(1)}%</td><td>${(r.pWipe * 100).toFixed(1)}%</td></tr>`).join('')}</tbody></table>`) +
      `<div class="uk-mh-head">Results Summary</div>` +
      (result === null
        ? '<div class="uk-muted" data-uk-mh-results>Run a simulation to see results...</div>'
        : `<div data-uk-mh-results>${result.summary.map((x) => `<div>${esc(x)}</div>`).join('')}</div>` +
          `<div class="uk-mh-head">Damage Distribution</div><div class="uk-muted uk-tiny" data-uk-mh-subtitle>${esc(result.subtitle)}</div>` +
          `<div class="uk-mh-legend uk-tiny"><span class="uk-mh-below">■ Below avg</span> <span class="uk-mh-avg">■ Average</span> <span class="uk-mh-above">■ Above avg</span></div><div class="uk-mh-bars">${result.bars.map((x) => `<div class="uk-mh-bar uk-mh-${x.tone}" data-uk-mh-bar="${x.wounds}"><span class="uk-mh-bar-k">${x.wounds}</span><span class="uk-mh-bar-v" style="width:${(x.p * 100).toFixed(1)}%"></span><span class="uk-mh-bar-p">${esc(x.label)}</span></div>`).join('')}</div>`);
  };
  const api: Mathhammer = {
    el,
    options: () => ({ ...o, toggles: { ...o.toggles }, counts: { ...o.counts } }),
    build: () => mathhammerScenario(model, o),
    run() {
      result = mathhammerResultView(deps.simulate(mathhammerScenario(model, o).scenario));
      paint();
      return result;
    },
    compareWeapons() {
      comparison = { title: 'Weapon Comparison', rows: compareWeapons(model, o, deps.simulate).sort((a, b) => b.meanWounds - a.meanWounds) };
      paint();
      return comparison.rows;
    },
    compareTargets() {
      comparison = { title: 'Target Comparison', rows: compareTargets(model, o, defenders, deps.simulate) };
      paint();
      return comparison.rows;
    },
    destroy() {
      el.remove();
    },
  };
  const reset = (): void => {
    result = null;
    comparison = null;
    paint();
  };
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const checked = (t as HTMLInputElement).checked;
    if (t.hasAttribute('data-uk-mh-phase')) o = { ...o, phase: t.value as MathhammerPhase };
    else if (t.hasAttribute('data-uk-mh-attacker')) o = { ...o, attackerId: t.value, attackerIds: (o.attackerIds ?? []).filter((x) => x !== t.value), counts: {} };
    else if (t.hasAttribute('data-uk-mh-attackers')) {
      const id = String(t.getAttribute('data-uk-mh-attackers'));
      o = { ...o, attackerIds: checked ? [...(o.attackerIds ?? []), id] : (o.attackerIds ?? []).filter((x) => x !== id) };
    } else if (t.hasAttribute('data-uk-mh-defender')) o = { ...o, defenderId: t.value, defenderOverride: o.defenderOverride ? defenderOverrideFrom(model.state, t.value) : null };
    else if (t.hasAttribute('data-uk-mh-multidef')) {
      multiDef = checked;
      defenders = multiDef ? [o.defenderId] : [];
    } else if (t.hasAttribute('data-uk-mh-def')) {
      const id = String(t.getAttribute('data-uk-mh-def'));
      defenders = checked ? [...defenders.filter((x) => x !== id), id] : defenders.filter((x) => x !== id);
    } else if (t.hasAttribute('data-uk-mh-override')) o = { ...o, defenderOverride: checked ? defenderOverrideFrom(model.state, o.defenderId) : null };
    else if (t.hasAttribute('data-uk-mh-ov') && o.defenderOverride) o = { ...o, defenderOverride: { ...o.defenderOverride, [String(t.getAttribute('data-uk-mh-ov'))]: Math.max(0, Number(t.value) || 0) } };
    else if (t.hasAttribute('data-uk-mh-waaagh')) o = { ...o, waaagh: checked };
    else if (t.hasAttribute('data-uk-mh-toggle')) o = { ...o, toggles: { ...o.toggles, [String(t.getAttribute('data-uk-mh-toggle'))]: checked } };
    else if (t.hasAttribute('data-uk-mh-count')) o = { ...o, counts: { ...o.counts, [String(t.getAttribute('data-uk-mh-count'))]: Number(t.value) } };
    else if (t.hasAttribute('data-uk-mh-trials')) o = { ...o, trials: Math.min(100000, Math.max(100, Number(t.value) || 10000)) };
    else return;
    reset();
  });
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest?.('button');
    if (b?.hasAttribute('data-uk-mh-run')) api.run();
    else if (b?.hasAttribute('data-uk-mh-compare-weapons')) api.compareWeapons();
    else if (b?.hasAttribute('data-uk-mh-compare-targets')) api.compareTargets();
    else if (b?.hasAttribute('data-uk-mh-clear')) reset();
  });
  paint();
  return api;
}

/** MathhammerUI._populate_unit_selectors: every unit of the game as "<name> (Player N)", attacker and defender lists alike. */
export function mathhammerUnitOptions(state: State): { id: string; label: string; owner: number }[] {
  return Object.keys(state.units ?? {}).map((id) => {
    const u = state.units[id] as Dict;
    const owner = Number(u.owner ?? 0);
    return { id, owner, label: `${String(u.meta?.name ?? id)} (Player ${owner})` };
  });
}

/** The panel's first pick: the selected unit (else the viewer's first) against the first unit of another player. */
export function mathhammerDefaults(model: UiModel): MathhammerOptions | null {
  const units = mathhammerUnitOptions(model.state);
  const sel = model.selectedUnitId !== null && model.selectedUnitId !== undefined ? units.find((u) => u.id === model.selectedUnitId) : undefined;
  const attacker = sel ?? units.find((u) => u.owner === model.viewer) ?? units[0];
  if (attacker === undefined) return null;
  const defender = units.find((u) => u.owner !== attacker.owner);
  if (defender === undefined) return null;
  // Godot's phase toggle starts on Shooting; in the Fight phase the melee weapons are the ones in play.
  const phase: MathhammerPhase = Number(model.state.meta?.phase) === Phase.FIGHT ? 'melee' : 'shooting';
  return { attackerId: attacker.id, defenderId: defender.id, phase };
}

/**
 * The HUD's Mathhammer pane (Main._setup_mathhammer_ui: MathhammerUI in the HUD, toggled with H): Godot's
 * "Unit Selection" (attacker and defender lists, "⇅ Swap Attacker / Defender"), then the analysis panel. The panel
 * is re-mounted on a unit change and on each game update (it reads the live state), keeping its choices.
 */
export function mountMathhammerPanel(host: HTMLElement, model: UiModel, deps: { simulate: Simulate }): Panel & { mathhammer(): Mathhammer | null } {
  const doc = host.ownerDocument;
  const el = doc.createElement('section');
  el.className = 'uk-panel uk-mathhammer-pane';
  host.appendChild(el);
  let current = model;
  let o: MathhammerOptions | null = mathhammerDefaults(model);
  let inner: Mathhammer | null = null;
  const paint = (): void => {
    if (inner !== null) o = { ...inner.options(), attackerId: o?.attackerId ?? '', defenderId: o?.defenderId ?? '' };
    inner?.destroy();
    inner = null;
    const units = mathhammerUnitOptions(current.state);
    if (o === null || !units.some((u) => u.id === o!.attackerId) || !units.some((u) => u.id === o!.defenderId)) o = mathhammerDefaults(current);
    if (o === null) {
      el.innerHTML = '<div class="uk-muted">No units to compare.</div>';
      return;
    }
    const sel = (attr: string, pick: string): string => `<select class="uk-sel" ${attr}>${units.map((u) => `<option value="${esc(u.id)}"${u.id === pick ? ' selected' : ''}>${esc(u.label)}</option>`).join('')}</select>`;
    el.innerHTML = `<div class="uk-mh-head">Unit Selection</div><label class="uk-mh-row">Attacker: ${sel('data-uk-mh-attacker', o.attackerId)}</label><button type="button" class="uk-btn" data-uk-mh-swap title="Swap the current attacker and defender units">⇅ Swap Attacker / Defender</button><label class="uk-mh-row">Defender: ${sel('data-uk-mh-defender', o.defenderId)}</label><div data-uk-mh-slot></div>`;
    (el.querySelector('[data-uk-mh-attacker]') as HTMLSelectElement).value = o.attackerId;
    (el.querySelector('[data-uk-mh-defender]') as HTMLSelectElement).value = o.defenderId;
    inner = mountMathhammer(el.querySelector('[data-uk-mh-slot]') as HTMLElement, current, o, { ...deps, unitSelection: false });
  };
  const pick = (next: Partial<MathhammerOptions>): void => {
    if (o === null) return;
    const prev = inner?.options() ?? o;
    o = { ...prev, ...next };
    // (Y5 review) the analysis panel's own choices follow the Unit Selection: the extra attackers stay the new
    // attacker's side (never the attacker itself, never the other player's units), the custom defender stats are
    // re-read from the new defender's datasheet
    const owner = (id: string): number => Number(current.state.units?.[id]?.owner ?? 0);
    if (next.attackerId !== undefined) o.attackerIds = (o.attackerIds ?? []).filter((x) => x !== o!.attackerId && owner(x) === owner(o!.attackerId));
    if (next.defenderId !== undefined && next.defenderId !== prev.defenderId && o.defenderOverride) o.defenderOverride = defenderOverrideFrom(current.state, o.defenderId);
    inner?.destroy();
    inner = null;
    paint();
  };
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.hasAttribute?.('data-uk-mh-attacker')) pick({ attackerId: t.value, counts: {} });
    else if (t.hasAttribute?.('data-uk-mh-defender')) pick({ defenderId: t.value });
  });
  el.addEventListener('click', (e) => {
    // Swap: the sides change, so the extra attackers go (they were the old attacker's side)
    if ((e.target as HTMLElement).closest?.('[data-uk-mh-swap]') && o !== null) pick({ attackerId: o.defenderId, defenderId: o.attackerId, counts: {}, attackerIds: [] });
  });
  paint();
  return {
    el,
    mathhammer: () => inner,
    update(m) {
      current = m;
      paint();
    },
    destroy() {
      inner?.destroy();
      el.remove();
    },
  };
}
