// Codex: Adeptus Custodes AI window choices (AI4): CustodesKatah.ai_pick /
// _ai_score (CustodesKatah.gd:695-744), CustodesDetachments.ai_decide
// (CustodesDetachments.gd:932-958) with _ai_dreadful_foe_pick (:1076) and
// _ai_gilded_wings_worth_it (:1165), CustodesEnhancements.ai_decide
// (CustodesEnhancements.gd:1149-1197). Engine queries only (codex common,
// engagement, mission objective range).

import { gdFormat } from '@w40k/engine/compat';
import { activePlayer, attachedGroupIds, headId as engHeadId, hasKeyword, isMonsterOrVehicle, isOnBattlefield, isBattleShocked, unit, unitDistanceInches, unitName } from '@w40k/engine/codex';
import { checkUnitsInEngagementRange } from '@w40k/engine/targeting';
import type { AiContext } from '../../context.ts';
import { NotPortedError } from '../../context.ts';
import type { CodexStratAi } from '../codex-ai.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../../gd.ts';

const KATAH_PREFIX = 'cus11e_katah_';
const KATAHS = ['conservai', 'calistus', 'salvus', 'dacatarai', 'kaptaris', 'rendax'];
const MASTER_VARIANT = 'master_of_katahs';
// CustodesKatah.KATAHS[id].name (katah_display_name): upper case, as the game log shows it.
const NAMES: { [k: string]: string } = { conservai: 'CONSERVAI', calistus: 'CALISTUS', salvus: 'SALVUS', dacatarai: 'DACATARAI', kaptaris: 'KAPTARIS', rendax: 'RENDAX' };

const st = (c: AiContext): Dict => c.gameState.state as Dict;
const isAlive = (u: Dict): boolean => (get(u, 'models', []) as Dict[]).some((m) => truthy(get(m, 'alive', true)));

function katahIdFromOffer(sid: string): string {
  return sid.startsWith(KATAH_PREFIX) && KATAHS.includes(sid.slice(KATAH_PREFIX.length)) ? sid.slice(KATAH_PREFIX.length) : '';
}
function isKatahOffer(o: Dict): boolean {
  return String(get(o, 'kind', '')) === 'katah' || katahIdFromOffer(String(get(o, 'stratagem_id', ''))) !== '';
}

/** CustodesCommon.engaged_enemy_ids */
export function engagedEnemyIds(c: AiContext, unitId: string): string[] {
  const s = st(c);
  const units = get(s, 'units', {}) as Dict;
  const owner = gdInt(get(unit(s, unitId), 'owner', 0));
  const out: string[] = [];
  for (const gid of attachedGroupIds(s, unitId)) {
    const gu = get(units, gid, {}) as Dict;
    if (isEmpty(gu) || !isAlive(gu)) continue;
    for (const eid of Object.keys(units)) {
      const eu = units[eid] as Dict;
      if (gdInt(get(eu, 'owner', 0)) === owner || !isOnBattlefield(eu) || out.includes(eid)) continue;
      if (checkUnitsInEngagementRange(gu, eu, s)) out.push(eid);
    }
  }
  return out;
}

/** CustodesCommon.nearest_enemy_inches(u) */
export function nearestEnemyInches(c: AiContext, u: Dict): number {
  const owner = gdInt(get(u, 'owner', 0));
  let best = Infinity;
  const units = get(st(c), 'units', {}) as Dict;
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if (gdInt(get(eu, 'owner', 0)) === owner || !isOnBattlefield(eu)) continue;
    best = Math.min(best, unitDistanceInches(u, eu));
  }
  return best;
}

/** CustodesKatah._group_union(head) */
function groupUnion(c: AiContext, head: string): Dict {
  const s = st(c);
  const models: unknown[] = [];
  for (const gid of attachedGroupIds(s, head)) for (const m of get(unit(s, gid), 'models', []) as unknown[]) models.push(m);
  return { owner: gdInt(get(unit(s, head), 'owner', 0)), models };
}

/** CustodesKatah._ai_score */
function katahScore(c: AiContext, kid: string, uid: string, ctx: Dict): number {
  const s = st(c);
  const u = unit(s, uid);
  const engaged = engagedEnemyIds(c, uid);
  let engagedMv = false;
  for (const eid of engaged) if (isMonsterOrVehicle(unit(s, eid))) engagedMv = true;
  switch (kid) {
    case 'conservai': return 0.0;
    case 'calistus': return String(get(ctx, 'move_type', '')) === 'fall_back' ? 1.5 : 0.0;
    case 'salvus': return nearestEnemyInches(c, groupUnion(c, uid)) > 18.0 ? 1.2 : 0.0;
    case 'rendax': return engagedMv ? 2.0 : 0.0;
    case 'dacatarai':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gdInt(get(u, 'owner', 0)) === activePlayer(s) ? 1.5 : 1.0;
    case 'kaptaris':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gdInt(get(u, 'owner', 0)) !== activePlayer(s) ? 1.5 : 1.0;
  }
  return 0.0;
}

/** CustodesKatah.ai_pick */
export function katahAiPick(c: AiContext, _player: number, _windowId: string, offers: readonly Dict[], ctx: Dict): Dict {
  let best: Dict = { use: false };
  let bestScore = 0.0;
  for (const offer of offers) {
    if (offer === null || typeof offer !== 'object' || !isKatahOffer(offer)) continue;
    const kid = String(get(offer, 'katah_id', katahIdFromOffer(String(get(offer, 'stratagem_id', '')))));
    for (const t of get(offer, 'targets', []) as Dict[]) {
      const uid = String(get(t, 'unit_id', ''));
      const viaMaster = truthy(get(t, 'require_variant', false));
      const sc = katahScore(c, kid, uid, ctx);
      const need = viaMaster ? 1.5 : 1.0;
      if (sc < need || sc <= bestScore) continue;
      bestScore = sc;
      const cx: Dict = {};
      if (viaMaster) cx.variant_id = MASTER_VARIANT;
      const sec = get(t, 'secondary', {});
      if (sec !== null && typeof sec === 'object' && !Array.isArray(sec) && !isEmpty(get(sec, 'options', []))) cx.secondary_id = String(get((get(sec, 'options', []) as Dict[])[0], 'id', ''));
      best = { use: true, stratagem_id: String(get(offer, 'stratagem_id', '')), target_unit_id: uid, context: cx,
        reason: gdFormat('%s for %s (score %.1f%s)', [NAMES[kid] ?? kid.toUpperCase(), unitName(st(c), uid), sc, viaMaster ? ", Master of Ka'tahs" : '']) };
    }
  }
  return best;
}

// ------------------------------------------------------------------ detachments

const RULE_PREFIX = 'cus11e_rule_';
const RULE_MARTIAL_MASTERY = 'cus11e_rule_martial_mastery';
const RULE_DREADFUL_FOE = 'cus11e_rule_dreadful_foe';
const RULE_GILDED_WINGS = 'cus11e_rule_on_gilded_wings';

/** CustodesDetachments.group_units(u) */
function groupUnits(c: AiContext, u: Dict): Dict[] {
  const uid = String(get(u, 'id', ''));
  if (uid === '') return [u];
  const units = get(st(c), 'units', {}) as Dict;
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(st(c), uid)) {
    const gu = gid === uid ? u : (get(units, gid, {}) as Dict);
    if (!isEmpty(gu)) out.push(gu);
  }
  if (out.length === 0) out.push(u);
  return out;
}

/** GameState.is_below_half_strength */
export function isBelowHalfStrength(u: Dict): boolean {
  const models = get(u, 'models', []) as Dict[];
  if (models.length === 0) return false;
  const alive = models.filter((m) => truthy(get(m, 'alive', true))).length;
  if (alive === 0) return false;
  if (models.length === 1) {
    const maxW = get(models[0], 'wounds', 1);
    const cur = get(models[0], 'current_wounds', maxW);
    return cur * 2 < maxW;
  }
  return alive * 2 < models.length;
}

/** CustodesDetachments.within_objective_range(u) — MissionManager.model_in_objective_range per model. */
function withinObjectiveRange(c: AiContext, u: Dict): boolean {
  const objectives = get(get(st(c), 'board', {}), 'objectives', []) as Dict[];
  if (objectives.length === 0) return false;
  for (const gu of groupUnits(c, u)) {
    for (const m of get(gu, 'models', []) as Dict[]) {
      if (!truthy(get(m, 'alive', true)) || get(m, 'position', null) === null) continue;
      for (const obj of objectives) if (c.missions.modelInObjectiveRange(m, obj)) return true;
    }
  }
  return false;
}

function dreadfulFoePick(c: AiContext, player: number, targets: readonly Dict[]): string {
  const units = get(st(c), 'units', {}) as Dict;
  const chars: Dict[] = [];
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (gdInt(get(u, 'owner', 0)) === player && hasKeyword(u, 'CHARACTER') && hasKeyword(u, 'ADEPTUS CUSTODES') && isOnBattlefield(u)) chars.push(u);
  }
  let best = '';
  let bestScore = -Infinity;
  for (const t of targets) {
    const eid = String(get(t, 'unit_id', ''));
    const e = unit(st(c), eid);
    let d = Infinity;
    for (const ch of chars) d = Math.min(d, unitDistanceInches(ch, e));
    const pts = gdFloat(get(get(e, 'meta', {}), 'points', 0));
    const score = pts - (d <= 18.0 ? 0.0 : 1000.0) - d;
    if (score > bestScore) {
      bestScore = score;
      best = eid;
    }
  }
  return best;
}

function gildedWingsWorthIt(c: AiContext, uid: string): boolean {
  const u = unit(st(c), uid);
  if (isEmpty(u)) return false;
  if (isBelowHalfStrength(u)) return true;
  if (withinObjectiveRange(c, u)) return false;
  return nearestEnemyInches(c, u) <= 9.0;
}

// CustodesEnhancements rule offers
const ENH_PREFIX = 'cus11e_rule_enh_';
const RULE_EAGLES_EYE = 'cus11e_rule_enh_eagles_eye';
const RULE_CADUCATRIX = 'cus11e_rule_enh_caducatrix';
const RULE_INSPIRATIONAL = 'cus11e_rule_enh_inspirational_exemplar';
const RULE_SALLY_FORTH = 'cus11e_rule_enh_sally_forth';
const RULE_HUNTRESS = 'cus11e_rule_enh_huntress_eye';
const RULE_BLINDING_LIGHT = 'cus11e_rule_enh_blinding_light';

const aiUse = (sid: string, uid: string, cx: Dict, offer: Dict): Dict => ({ use: true, stratagem_id: sid, target_unit_id: uid, context: cx, name: String(get(offer, 'name', sid)) });

/** CustodesEnhancements.ai_decide */
function enhancementsAiDecide(c: AiContext, offers: readonly Dict[]): Dict {
  for (const offer of offers) {
    const sid = String(get(offer, 'stratagem_id', ''));
    if (!sid.startsWith(ENH_PREFIX)) continue;
    const targets = get(offer, 'targets', []) as Dict[];
    if (targets.length === 0) continue;
    switch (sid) {
      case RULE_CADUCATRIX:
        for (const t of targets) {
          const u = unit(st(c), String(get(t, 'unit_id', '')));
          for (const m of get(u, 'models', []) as Dict[]) {
            if (truthy(get(m, 'alive', true)) && gdInt(get(m, 'wounds', 1)) - gdInt(get(m, 'current_wounds', 0)) >= 4) return aiUse(sid, String(get(t, 'unit_id', '')), {}, offer);
          }
        }
        break;
      case RULE_INSPIRATIONAL:
      case RULE_SALLY_FORTH: {
        let pick = '';
        for (const t of targets) {
          if (sid === RULE_SALLY_FORTH && !truthy(get(t, 'advanced', false))) continue;
          pick = String(get(t, 'unit_id', ''));
          break;
        }
        if (pick !== '') return aiUse(sid, pick, {}, offer);
        break;
      }
      case RULE_HUNTRESS:
      case RULE_BLINDING_LIGHT: {
        const t0 = targets[0];
        const opts = get(get(t0, 'secondary', {}), 'options', []) as Dict[];
        let best = '';
        let bestPts = -1.0;
        for (const o of opts) {
          const e = unit(st(c), String(get(o, 'id', '')));
          if (sid === RULE_HUNTRESS && groupUnits(c, e).some((gu) => isBattleShocked(gu))) continue;
          const pts = gdFloat(get(get(e, 'meta', {}), 'points', 0));
          if (pts > bestPts) {
            bestPts = pts;
            best = String(get(o, 'id', ''));
          }
        }
        if (best !== '') return aiUse(sid, String(get(t0, 'unit_id', '')), { secondary_id: best }, offer);
        break;
      }
      case RULE_EAGLES_EYE:
        for (const t of targets) {
          const bu = unit(st(c), String(get(t, 'unit_id', '')));
          const at = get(bu, 'attached_to', null);
          if (!(at !== null && String(at) !== '')) return aiUse(sid, String(get(t, 'unit_id', '')), {}, offer);
        }
        break;
    }
  }
  return {};
}

/** CustodesDetachments.ai_decide (then CustodesEnhancements.ai_decide). */
export function custodesRuleAiDecide(c: AiContext, player: number, _windowId: string, offers: readonly Dict[]): Dict {
  for (const offer of offers) {
    const sid = String(get(offer, 'stratagem_id', ''));
    if (!sid.startsWith(RULE_PREFIX)) continue;
    const targets = get(offer, 'targets', []) as Dict[];
    if (targets.length === 0) continue;
    switch (sid) {
      case RULE_MARTIAL_MASTERY: {
        const t = targets[0];
        return { use: true, stratagem_id: sid, target_unit_id: String(get(t, 'unit_id', '')), context: { variant_id: String(get(t, 'ai_variant', 'sustained')) }, name: String(get(offer, 'name', sid)) };
      }
      case RULE_DREADFUL_FOE: {
        const pick = dreadfulFoePick(c, player, targets);
        if (pick !== '') return { use: true, stratagem_id: sid, target_unit_id: pick, context: {}, name: String(get(offer, 'name', sid)) };
        break;
      }
      case RULE_GILDED_WINGS:
        for (const t of targets) {
          const uid = String(get(t, 'unit_id', ''));
          if (gildedWingsWorthIt(c, uid)) return { use: true, stratagem_id: sid, target_unit_id: uid, context: {}, name: String(get(offer, 'name', sid)) };
        }
        break;
    }
  }
  return enhancementsAiDecide(c, offers);
}

// ------------------------------------------------------------------ codex stratagem groups + ability cards


const OTHER_KIND: { [csv: string]: string } = {
  'fury-of-the-emperor-lions-of-the-emperor': 'utility', 'unleash-the-lions-lions-of-the-emperor': 'utility', 'gravimetric-grenade-solar-watch': 'defensive',
  'selfless-service-emissaries-imperatus': 'utility', 'superhuman-focus-guardians-of-the-throne': 'utility', 'superhuman-focus-emperors-chosen': 'utility',
  'victory-before-death-grav-assault-force': 'utility', 'gilded-champion-auric-champions': 'utility',
};
const SHOOTING_KIND: { [csv: string]: string } = {
  'psy-chaff-volley-null-maiden-vigil': 'offensive', 'purgation-sweep-null-maiden-vigil': 'offensive', 'prime-target-guardians-of-the-throne': 'offensive',
  'tip-of-the-talon-aquilan-shield': 'offensive', 'advanced-stabilisers-grav-assault-force': 'utility', 'inevitable-annihilation-grav-assault-force': 'offensive',
  'vigil-unending-lions-of-the-emperor': 'defensive', 'in-auramite-clad-guardians-of-the-throne': 'defensive', 'in-auramite-clad-emperors-chosen': 'defensive',
};
const TIP_OF_THE_TALON_RANGE_IN = 9.0;

const nearestOfGroup = (c: AiContext, uid: string): number => nearestEnemyInches(c, groupUnion(c, uid));
const notPortedGroup = (csv: string): never => {
  throw new NotPortedError('U (codex / faction & unit abilities)', `CustodesCodex11e group AI for ${csv} (AI4)`);
};

/** CustodesCodexOther.ai_score */
function otherScore(c: AiContext, csv: string, tid: string): number {
  const uid = engHeadId(st(c), tid);
  switch (csv) {
    case 'fury-of-the-emperor-lions-of-the-emperor': return 2.5;
    case 'selfless-service-emissaries-imperatus': return 2.2;
    case 'superhuman-focus-guardians-of-the-throne':
    case 'superhuman-focus-emperors-chosen':
      return nearestOfGroup(c, uid) <= 6.0 ? 2.1 : 0.0;
    case 'unleash-the-lions-lions-of-the-emperor':
    case 'gilded-champion-auric-champions':
      return 0.0;
    case 'gravimetric-grenade-solar-watch':
    case 'victory-before-death-grav-assault-force':
      return notPortedGroup(csv);
  }
  return 0.0;
}

/** CustodesCodexShooting.ai_score */
function shootingScore(c: AiContext, csv: string, tid: string): number {
  const uid = engHeadId(st(c), tid);
  switch (csv) {
    case 'psy-chaff-volley-null-maiden-vigil': return notPortedGroup(csv);
    case 'purgation-sweep-null-maiden-vigil': return nearestOfGroup(c, uid) <= 12.0 ? 2.0 : 0.0;
    case 'prime-target-guardians-of-the-throne': return nearestOfGroup(c, uid) <= 24.0 ? 2.0 : 0.0;
    case 'tip-of-the-talon-aquilan-shield': return nearestOfGroup(c, uid) <= TIP_OF_THE_TALON_RANGE_IN ? 2.2 : 0.0;
    case 'advanced-stabilisers-grav-assault-force': return truthy(get(get(unit(st(c), uid), 'flags', {}), 'advanced', false)) ? 2.5 : 0.0;
    case 'inevitable-annihilation-grav-assault-force': return nearestOfGroup(c, uid) > 18.0 ? 2.0 : 0.0;
    case 'vigil-unending-lions-of-the-emperor':
    case 'in-auramite-clad-guardians-of-the-throne':
    case 'in-auramite-clad-emperors-chosen': {
      let pts = 0;
      for (const gid of attachedGroupIds(st(c), uid)) pts += gdInt(get(get(unit(st(c), gid), 'meta', {}), 'points', 0));
      return Math.min(Math.max(pts / 120.0, 0.0), 4.0);
    }
  }
  return 0.0;
}

/** CustodesCodex11e.ai_kind / ai_score for the Other and Shooting groups (the Fight / Movement groups stop NotPorted). */
export const CUSTODES_CODEX_AI: CodexStratAi = {
  aiKind: (_c, strat) => {
    const csv = String(get(strat, 'csv_id', ''));
    if (Object.hasOwn(OTHER_KIND, csv)) return OTHER_KIND[csv];
    if (Object.hasOwn(SHOOTING_KIND, csv)) return SHOOTING_KIND[csv];
    return notPortedGroup(csv);
  },
  aiScore: (c, strat, _player, tid) => {
    const csv = String(get(strat, 'csv_id', ''));
    if (get(strat, 'implemented', true) === false) return 0.0;
    if (Object.hasOwn(OTHER_KIND, csv)) return otherScore(c, csv, tid);
    if (Object.hasOwn(SHOOTING_KIND, csv)) return shootingScore(c, csv, tid);
    return notPortedGroup(csv);
  },
};

/** CustodesAbilities.ai_score (CustodesAbilities.gd:1316) for "cus11e_ab_*" offers; null = not a Custodes ability id. */
export function custodesAbilityScore(c: AiContext, _player: number, sid: string, tid: string): number | null {
  if (!sid.startsWith('cus11e_ab_')) return null;
  switch (sid.slice('cus11e_ab_'.length)) {
    case 'sword_of_the_throne': case 'neutronium_cascade_mine': case 'infernus_firebombs': case 'sanctified_flames':
      return 3.0;
    case 'moment_shackle':
      return gdInt(get(get(st(c), 'meta', {}), 'phase', -1)) === 10 ? (nearestOfGroup(c, tid) <= 6.0 ? 2.5 : 0.0) : 0.0;
    case 'vengeful_surge':
      return 2.0;
    default:
      return 0.0;
  }
}
