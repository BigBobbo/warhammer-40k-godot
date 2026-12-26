// OrkCodexShooting.gd (511 lines): Codex: Orks (11e) stratagems offered in the
// unit_selected_to_shoot window; each targets the selected unit and lasts
// until the end of the phase (unit flags read by the ranged resolvers).

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import { GROUPS } from '../stratagem-groups.ts';
import { attachedGroupIds, hasAnyKeyword, hasKeyword, isOnBattlefield, setFlagDiffs, targetEntry, unit, unitDistanceInchesById, units, withinInches } from '../../common.ts';
import { aliveM, arrOr, dictOr, flagsOf, gf, gi, gs, isEmpty, logError, logInfo, modelInches, owner, sliceAt, unitWeapons, weaponProfile } from './deps.ts';
import type { Dict } from './deps.ts';
import { eraseFlags } from './fight.ts';

const REG = GROUPS.find((g) => g.name === 'OrkCodexShooting')!;
const WINDOW = 'unit_selected_to_shoot';

const FLAG_VINDICTIVE_ARTILLERISTS = 'ork11e_vindictive_artillerists';
const FLAG_LETHAL_HITS_RANGED = 'effect_lethal_hits_ranged';
const FLAG_GRANT_HAZARDOUS = 'effect_grant_hazardous';

const VA_LETHAL = 'lethal_hits';
const VA_SUSTAINED = 'sustained_hits';
const VA_OVERCHARGE = 'overcharge';
const VA_VARIANTS = [
  { id: VA_LETHAL, label: '[LETHAL HITS]' },
  { id: VA_SUSTAINED, label: '[SUSTAINED HITS 1]' },
  { id: VA_OVERCHARGE, label: '[HAZARDOUS] + [LETHAL HITS] + [SUSTAINED HITS 1]' },
];
const VA_IDS = [VA_LETHAL, VA_SUSTAINED, VA_OVERCHARGE];

interface Spec {
  name: string;
  all_of: string[];
  any_of: string[];
  flag: string;
  kw_text: string;
}

const SPEC: { [csv: string]: Spec } = {
  'close-range-dakka-war-horde': { name: 'CLOSE-RANGE DAKKA', all_of: ['ORKS'], any_of: [], flag: 'ork11e_close_range_dakka', kw_text: 'an ORKS unit' },
  'vindictive-artillerists-madcap-meks': { name: 'VINDICTIVE ARTILLERISTS', all_of: ['MEK GUNZ'], any_of: [], flag: FLAG_VINDICTIVE_ARTILLERISTS, kw_text: 'a MEK GUNZ unit' },
  'drive-by-bustin-wreckas': { name: "DRIVE-BY BUSTIN'", all_of: ['ORKS', 'TRANSPORT'], any_of: [], flag: 'ork11e_drive_by_bustin', kw_text: 'an ORKS TRANSPORT unit' },
  'kustom-dakka-shoota-boyz': { name: 'KUSTOM DAKKA', all_of: ['ORKS', 'INFANTRY'], any_of: [], flag: 'ork11e_kustom_dakka', kw_text: 'an ORKS INFANTRY unit' },
  'glowin-dakka-shoota-boyz': { name: "GLOWIN' DAKKA", all_of: ['ORKS', 'INFANTRY'], any_of: [], flag: 'ork11e_glowin_dakka', kw_text: 'an ORKS INFANTRY unit' },
  'never-enough-dakka-shoota-boyz': { name: 'NEVER ENOUGH DAKKA', all_of: ['ORKS', 'INFANTRY'], any_of: [], flag: 'ork11e_never_enough_dakka', kw_text: 'an ORKS INFANTRY unit' },
  'long-uncontrolled-bursts-flyboyz': { name: 'LONG, UNCONTROLLED BURSTS', all_of: ['ORKS'], any_of: ['AIRCRAFT', 'DEFFKOPTAS'], flag: 'ork11e_long_uncontrolled_bursts', kw_text: 'an ORKS AIRCRAFT/DEFFKOPTAS unit' },
  'dakkastorm-kult-of-speed': { name: 'DAKKASTORM', all_of: ['SPEED FREEKS'], any_of: [], flag: 'ork11e_dakkastorm', kw_text: 'a SPEED FREEKS unit' },
};

const csvOf = (strat: Dict): string => gs(strat?.csv_id ?? '');
const specOf = (strat: Dict): Spec | null => SPEC[csvOf(strat)] ?? null;
const strArr = (a: readonly string[]): string => `[${a.map((s) => `"${s}"`).join(', ')}]`;

function driveByCanMatter(state: Dict, transportId: string): boolean {
  const td = dictOr(unit(state, transportId).transport_data);
  if (gi(td.firing_deck ?? 0) <= 0) return false;
  for (const eid of arrOr(td.embarked_units)) {
    const e = unit(state, gs(eid));
    if (!isEmpty(e) && !flagsOf(e).has_shot) return true;
  }
  return false;
}

function validateSelectedUnit(env: HookEnv, strat: Dict, spec: Spec, player: number, id: string, ctx: Dict): CodexValidation {
  const sname = spec.name ?? gs(strat?.name ?? '?');
  const u = unit(env.state, id);
  if (isEmpty(u)) return { ok: false, reason: `${sname} needs a target unit` };
  if (owner(u) !== player) return { ok: false, reason: `${sname} must target a unit from your army` };
  for (const kw of spec.all_of) if (!hasKeyword(u, kw)) return { ok: false, reason: `${sname} can only target ${spec.kw_text}` };
  if (spec.any_of.length > 0 && !hasAnyKeyword(u, spec.any_of)) return { ok: false, reason: `${sname} can only target ${spec.kw_text}` };
  if (!isOnBattlefield(u, env.state)) return { ok: false, reason: `${sname}: that unit is not on the battlefield` };
  const selected = gs(ctx?.unit_id ?? '');
  if (selected !== '' && selected !== id) return { ok: false, reason: `${sname} must target the unit that was selected to shoot` };
  return { ok: true, reason: '' };
}

function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const spec = specOf(strat);
  if (spec === null || windowId !== WINDOW) return [];
  const uid = gs(ctx?.unit_id ?? '');
  if (!validateSelectedUnit(env, strat, spec, player, uid, ctx).ok) return [];
  if (csvOf(strat) === 'drive-by-bustin-wreckas' && !driveByCanMatter(env.state, uid)) {
    logInfo(env, `OrkCodexShooting: DRIVE-BY BUSTIN' not offered for ${uid} — no Firing Deck weapon can be selected (firing deck ${gi(dictOr(unit(env.state, uid).transport_data).firing_deck ?? 0)}, embarked units able to shoot: none)`);
    return [];
  }
  if (csvOf(strat) === 'vindictive-artillerists-madcap-meks') {
    const cost = gi(strat?.cp_cost ?? 1);
    const variants = VA_VARIANTS.map((v) => ({ id: v.id, label: v.label, cp_cost: cost }));
    return [targetEntry(env.state, uid, { variants, require_variant: true, ai_variant: vaBestVariant(env, uid, ctx) })];
  }
  return [targetEntry(env.state, uid)];
}

function validate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  const spec = specOf(strat);
  if (spec === null) return { ok: false, reason: `${gs(strat?.name ?? '?')} is not yet mechanically implemented` };
  const check = validateSelectedUnit(env, strat, spec, player, id, ctx);
  if (!check.ok) return check;
  if (csvOf(strat) === 'vindictive-artillerists-madcap-meks') {
    const variant = gs(ctx?.variant_id ?? '');
    if (variant !== '' && !VA_IDS.includes(variant)) return { ok: false, reason: `VINDICTIVE ARTILLERISTS: unknown option '${variant}'` };
  }
  return { ok: true, reason: '' };
}

function vaLabel(variant: string): string {
  for (const v of VA_VARIANTS) if (v.id === variant) return v.label;
  return variant;
}

function effectSummary(csv: string): string {
  switch (csv) {
    case 'close-range-dakka-war-horde':
      return 'ranged attacks gain [RAPID FIRE 1] (+1 to an existing RAPID FIRE)';
    case 'drive-by-bustin-wreckas':
      return '+1 to hit for weapons selected for the Firing Deck ability';
    case 'kustom-dakka-shoota-boyz':
      return '+1 to wound for ranged attacks vs non-MONSTER/VEHICLE targets';
    case 'glowin-dakka-shoota-boyz':
      return '+1 AP for ranged attacks vs targets within 9"';
    case 'never-enough-dakka-shoota-boyz':
    case 'dakkastorm-kult-of-speed':
      return 'ranged attacks gain [SUSTAINED HITS 1]';
    case 'long-uncontrolled-bursts-flyboyz':
      return 're-roll hit rolls for ranged attacks vs FLY targets';
  }
  return 'effect';
}

function apply(env: HookEnv, strat: Dict, id: string, ctx: Dict): CodexApplyResult {
  const spec = specOf(strat);
  if (spec === null) {
    logError(env, `OrkCodexShooting: apply() called for unimplemented ${gs(strat?.csv_id ?? '?')}`);
    return [];
  }
  const group = attachedGroupIds(env.state, id);
  const csv = csvOf(strat);
  if (csv === 'vindictive-artillerists-madcap-meks') {
    const variant = gs(ctx?.variant_id ?? '');
    if (!VA_IDS.includes(variant)) {
      logError(env, `OrkCodexShooting: VINDICTIVE ARTILLERISTS used on ${id} without a chosen option (variant_id '${variant}') — effect NOT applied`);
      return [];
    }
    const diffs: Change[] = [...setFlagDiffs(group, FLAG_VINDICTIVE_ARTILLERISTS, variant)];
    if (variant === VA_LETHAL || variant === VA_OVERCHARGE) diffs.push(...setFlagDiffs(group, FLAG_LETHAL_HITS_RANGED, true));
    if (variant === VA_OVERCHARGE) diffs.push(...setFlagDiffs(group, FLAG_GRANT_HAZARDOUS, true));
    logInfo(env, `OrkCodexShooting: VINDICTIVE ARTILLERISTS (${variant}) — ranged attacks of ${strArr(group)} gain ${vaLabel(variant)} until the end of the phase`);
    return diffs;
  }
  logInfo(env, `OrkCodexShooting: ${spec.name} — ${effectSummary(csv)} on ${strArr(group)} until the end of the phase`);
  return setFlagDiffs(group, spec.flag, true);
}

function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const spec = specOf(strat);
  if (spec === null) return [];
  const group = attachedGroupIds(env.state, unitId);
  if (csvOf(strat) === 'vindictive-artillerists-madcap-meks') {
    const toErase = [FLAG_VINDICTIVE_ARTILLERISTS];
    const variant = gs(flagsOf(unit(env.state, unitId))[FLAG_VINDICTIVE_ARTILLERISTS] ?? '');
    if (variant === VA_LETHAL || variant === VA_OVERCHARGE) toErase.push(FLAG_LETHAL_HITS_RANGED);
    if (variant === VA_OVERCHARGE) toErase.push(FLAG_GRANT_HAZARDOUS);
    logInfo(env, `OrkCodexShooting: VINDICTIVE ARTILLERISTS expired — cleared ${strArr(toErase)} on ${strArr(group)}`);
    return eraseFlags(env.state, group, toErase);
  }
  logInfo(env, `OrkCodexShooting: ${spec.name} expired — cleared ${spec.flag} on ${strArr(group)}`);
  return eraseFlags(env.state, group, [spec.flag]);
}

function variantLabel(strat: Dict, variantId: string): string {
  if (csvOf(strat) === 'vindictive-artillerists-madcap-meks') return vaLabel(variantId);
  return '';
}

function variantCpCost(strat: Dict, variantId: string): number {
  if (csvOf(strat) === 'vindictive-artillerists-madcap-meks' && VA_IDS.includes(variantId)) return gi(strat?.cp_cost ?? 1);
  return -1;
}

// ---------------------------------------------------------------------------
// AI scoring
// ---------------------------------------------------------------------------

function aiTargets(env: HookEnv, id: string, ctx: Dict): string[] {
  const planned = arrOr(ctx?.planned_target_unit_ids);
  if (planned.length > 0) return planned.map(gs);
  const out: string[] = [];
  const u = unit(env.state, id);
  const reach = longestRange(env, id);
  if (reach <= 0.0) return out;
  for (const tid of Object.keys(units(env.state))) {
    const t = unit(env.state, tid);
    if (owner(t) === owner(u) || !isOnBattlefield(t, env.state)) continue;
    if (unitDistanceInchesById(env.state, id, tid) <= reach) out.push(tid);
  }
  return out;
}

function longestRange(env: HookEnv, id: string): number {
  let best = 0.0;
  const weapons = unitWeapons(env, id);
  for (const mid of Object.keys(weapons)) for (const wid of weapons[mid]) best = Math.max(best, gf(weaponProfile(env, gs(wid)).range ?? 0));
  return best;
}

export function rangedProfile(env: HookEnv, id: string): { attacks: number; hit_p: number } {
  let attacks = 0.0;
  let hitWeighted = 0.0;
  const weapons = unitWeapons(env, id);
  for (const mid of Object.keys(weapons)) {
    for (const wid of weapons[mid]) {
      const p = weaponProfile(env, gs(wid));
      if (isEmpty(p) || gs(p.type ?? 'Ranged').toLowerCase() === 'melee') continue;
      const a = gf(p.attacks ?? 1);
      const bs = Math.min(Math.max(gi(p.bs ?? 4), 2), 6);
      attacks += a;
      hitWeighted += (a * (7.0 - bs)) / 6.0;
    }
  }
  return { attacks, hit_p: attacks > 0.0 ? hitWeighted / attacks : 0.0 };
}

function bearersWithinHalfRange(env: HookEnv, id: string, targets: string[]): number {
  const u = unit(env.state, id);
  const weapons = unitWeapons(env, id);
  let count = 0;
  for (const mid of Object.keys(weapons)) {
    let model: Dict = {};
    for (const m of arrOr(u.models).map(dictOr)) if (gs(m.id ?? '') === sliceAt(mid)) model = m;
    if (isEmpty(model) || !aliveM(model)) continue;
    for (const wid of weapons[mid]) {
      const half = gf(weaponProfile(env, gs(wid)).range ?? 0) / 2.0;
      if (half <= 0.0) continue;
      let near = false;
      for (const tid of targets) {
        for (const tm of arrOr(unit(env.state, tid).models).map(dictOr)) {
          if (!aliveM(tm)) continue;
          if (modelInches(model, tm) <= half) {
            near = true;
            break;
          }
        }
        if (near) break;
      }
      if (near) count += 1;
    }
  }
  return count;
}

function firingDeckAttacks(env: HookEnv, id: string): number {
  const u = unit(env.state, id);
  let attacks = 0.0;
  const loans = flagsOf(u).firing_deck_weapons ?? [];
  if (Array.isArray(loans) && loans.length > 0) {
    for (const loan of loans) attacks += gf(weaponProfile(env, gs(dictOr(loan).weapon_id ?? '')).attacks ?? 1);
    return attacks;
  }
  const td = dictOr(u.transport_data);
  const capacity = gi(td.firing_deck ?? 0);
  if (capacity <= 0) return 0.0;
  let slots = 0;
  for (const embId of arrOr(td.embarked_units)) {
    const emb = unit(env.state, gs(embId));
    if (isEmpty(emb) || flagsOf(emb).has_shot) continue;
    const prof = rangedProfile(env, gs(embId));
    let alive = 0;
    for (const m of arrOr(emb.models)) if (aliveM(m)) alive += 1;
    if (alive <= 0 || prof.attacks <= 0.0) continue;
    const perModel = prof.attacks / alive;
    while (slots < capacity && alive > 0) {
      attacks += perModel;
      slots += 1;
      alive -= 1;
    }
  }
  return attacks;
}

function vaBestVariant(env: HookEnv, id: string, _ctx: Dict): string {
  const prof = rangedProfile(env, id);
  let best = VA_SUSTAINED;
  let bestScore = -Infinity;
  for (const v of [VA_SUSTAINED, VA_LETHAL, VA_OVERCHARGE]) {
    const s = vaScore(env, id, v, prof);
    if (s > bestScore) {
      bestScore = s;
      best = v;
    }
  }
  return best;
}

function vaScore(env: HookEnv, id: string, variant: string, prof: { attacks: number }): number {
  const crits = prof.attacks / 6.0;
  let score = 0.0;
  if (variant === VA_SUSTAINED || variant === VA_OVERCHARGE) score += crits * 1.5;
  if (variant === VA_LETHAL || variant === VA_OVERCHARGE) score += crits * 1.2;
  if (variant === VA_OVERCHARGE) {
    const u = unit(env.state, id);
    let weapons = 0;
    const w = unitWeapons(env, id);
    for (const mid of Object.keys(w)) weapons += w[mid].length;
    let wounds = 0;
    for (const m of arrOr(u.models).map(dictOr)) if (aliveM(m)) wounds += gi(m.current_wounds ?? m.wounds ?? 1);
    const mw = hasAnyKeyword(u, ['MONSTER', 'VEHICLE']) ? 3.0 : 1.0;
    const expectedMw = weapons * (2.0 / 6.0) * mw;
    score -= (expectedMw / Math.max(1.0, wounds)) * 6.0;
  }
  return score;
}

function aiScore(env: HookEnv, strat: Dict, _player: number, id: string, windowId: string, ctx: Dict): number {
  if (windowId !== WINDOW) return 0.0;
  const targets = aiTargets(env, id, ctx);
  if (targets.length === 0) return 0.0;
  const prof = rangedProfile(env, id);
  if (prof.attacks <= 0.0) return 0.0;
  switch (csvOf(strat)) {
    case 'close-range-dakka-war-horde':
      return bearersWithinHalfRange(env, id, targets) * prof.hit_p * 1.2;
    case 'vindictive-artillerists-madcap-meks':
      return vaScore(env, id, vaBestVariant(env, id, ctx), prof);
    case 'drive-by-bustin-wreckas': {
      const planned = arrOr(ctx?.planned_bearer_ids);
      if (ctx !== null && typeof ctx === 'object' && Object.prototype.hasOwnProperty.call(ctx, 'planned_bearer_ids') && !planned.some((m) => gs(m).indexOf('@fd') !== -1)) return 0.0;
      return (firingDeckAttacks(env, id) / 6.0) * 1.5;
    }
    case 'kustom-dakka-shoota-boyz':
      for (const tid of targets) if (!hasAnyKeyword(unit(env.state, tid), ['MONSTER', 'VEHICLE'])) return ((prof.attacks * prof.hit_p) / 6.0) * 2.0;
      return 0.0;
    case 'glowin-dakka-shoota-boyz':
      for (const tid of targets) if (withinInches(env.state, id, tid, 9.0)) return ((prof.attacks * prof.hit_p * 0.5) / 6.0) * 2.0;
      return 0.0;
    case 'never-enough-dakka-shoota-boyz':
    case 'dakkastorm-kult-of-speed':
      return (prof.attacks / 6.0) * 1.2;
    case 'long-uncontrolled-bursts-flyboyz':
      for (const tid of targets) if (hasKeyword(unit(env.state, tid), 'FLY')) return prof.attacks * (1.0 - prof.hit_p) * prof.hit_p * 1.2;
      return 0.0;
  }
  return 0.0;
}

export const SHOOTING_GROUP: CodexStratagemGroup = {
  ...REG,
  // Every row Godot implements is ported (dispatcher guard: a Godot-implemented row missing here raises UnportedRuleError).
  ported: ["close-range-dakka-war-horde", "vindictive-artillerists-madcap-meks", "drive-by-bustin-wreckas", "kustom-dakka-shoota-boyz", "glowin-dakka-shoota-boyz", "never-enough-dakka-shoota-boyz", "long-uncontrolled-bursts-flyboyz", "dakkastorm-kult-of-speed"],
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  variantLabel,
  allowsBattleShockedTarget: () => false,
  aiScore,
};
