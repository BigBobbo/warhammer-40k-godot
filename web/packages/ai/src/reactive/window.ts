// AIDecisionMaker.decide_window_stratagem (AIDecisionMaker.gd:26922-27064) and
// its scorers: _score_defensive_stratagem_target (:27066), _score_defensive_effects
// (:27155), the 11e FIRE OVERWATCH window (_snap_expected_damage_11e :27207,
// _decide_fire_overwatch_window_11e :27240), _estimate_unit_value (:28066),
// _estimate_unit_ranged_strength (:25929), _record_window_rule_pick (:26911).
// AI4. Called synchronously by the engine's window queue through the
// WindowDecider (src/reactive/window-decider.ts), never through decide().

import { gdFormat } from '@w40k/engine/compat';
import { woundProbability, saveProbability } from '@w40k/engine/attack';
import { isValidInt, toInt } from '@w40k/engine/compat';
import { stampSafeView } from '@w40k/engine/data';
import type { AiContext } from '../context.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { gdFloat, gdInt, get, has, isEmpty, truthy, type Dict } from '../gd.ts';
import { getAliveModels, getTargetInvulnerableSave, parseAverageDamage } from '../eval/damage.ts';
import { dn } from '../util.ts';
import { defaultWindowCodexAi, type WindowCodexAi } from './codex-ai.ts';
import { ai12Fixed, estimateUnitRangedStrength as threatRangedStrength } from '../eval/threat.ts';

const kwUpper = (unit: Dict): string[] => (get(get(unit, 'meta', {}), 'keywords', []) as unknown[]).map((k) => String(k).toUpperCase());

/** _estimate_unit_value */
export function estimateUnitValue(unit: Dict): number {
  const stats = get(get(unit, 'meta', {}), 'stats', {});
  const wpm = gdInt(get(stats, 'wounds', 1));
  let value = getAliveModels(unit).length * wpm * 0.5;
  for (const k of kwUpper(unit)) {
    if (k === 'CHARACTER') value += 3.0;
    else if (k === 'VEHICLE') value += 2.0;
    else if (k === 'MONSTER') value += 2.0;
  }
  return value;
}

/** _estimate_unit_ranged_strength — one copy, eval/threat.ts. `fixBs`: AI1-2 fixed (the caller's ai12Fixed(c)). */
// GODOT DEFECT AI1-2 (copied; fix plan .llm/defect-fix-plan.md): Godot's BS read (`bs`); fixed, `ballistic_skill`.
export function estimateUnitRangedStrength(unit: Dict, fixBs = false): number {
  return threatRangedStrength(undefined, unit, fixBs);
}

/** _score_defensive_effects */
export function scoreDefensiveEffects(effects: readonly unknown[], unit: Dict, fixBs = false): number {
  let score = 0.0;
  const inCover = truthy(get(get(unit, 'flags', {}), 'in_cover', false));
  for (const e of effects) {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) continue;
    switch (String(get(e, 'type', ''))) {
      case 'minus_one_wound_defense': score += 2.0; break;
      case 'minus_one_hit_defense':
      case 'minus_one_hit_defense_melee': score += 2.0; break;
      case 'grant_stealth': score += 2.0; break;
      case 'grant_cover':
      case 'benefit_of_cover_aura': score += !inCover ? 1.5 : 0.5; break;
      case 'grant_invuln': {
        const inv = gdInt(get(e, 'value', 6));
        const si = gdInt(get(get(get(unit, 'meta', {}), 'stats', {}), 'invuln', 0));
        score += si === 0 || inv < si ? 1.5 : 0.3;
        break;
      }
      case 'grant_fnp':
      case 'grant_fnp_psychic_mortal': score += 1.5; break;
      case 'swing_back_before_remove': score += Math.min(Math.max(estimateUnitRangedStrength(unit, fixBs) * 0.1 + 1.0, 1.0), 2.5); break;
      case 'remove_battle_shock': if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) score += 2.0; break;
      default: score += 0.5;
    }
  }
  return score;
}

/** _score_defensive_stratagem_target(unit, stratagem: Dictionary | String) */
export function scoreDefensiveStratagemTarget(unit: Dict, stratagem: Dict | string, fixBs = false): number {
  const alive = getAliveModels(unit);
  const n = alive.length;
  if (n === 0) return 0.0;
  let sid = '';
  let effects: unknown[] = [];
  if (typeof stratagem === 'string') sid = stratagem;
  else {
    sid = String(get(stratagem, 'id', ''));
    effects = get(stratagem, 'effects', []) as unknown[];
  }
  const stats = get(get(unit, 'meta', {}), 'stats', {});
  const wpm = gdInt(get(stats, 'wounds', 1));
  const save = gdInt(get(stats, 'save', 4));
  let base = 0.0;
  let existingInvuln = 0;
  for (const m of alive) {
    let mi = get(m, 'invuln', 0);
    if (typeof mi === 'string') mi = isValidInt(mi) ? toInt(mi) : 0;
    if (mi > 0) existingInvuln = mi;
    break;
  }
  if (existingInvuln === 0) existingInvuln = gdInt(get(stats, 'invuln', 0));
  const inCover = truthy(get(get(unit, 'flags', {}), 'in_cover', false));
  switch (sid) {
    case 'go_to_ground':
      base += existingInvuln > 0 && existingInvuln <= 5 ? 0.5 : 1.5;
      if (!inCover) base += save >= 5 ? 1.0 : 0.5;
      break;
    case 'smokescreen':
    case 'smokescreen_11e':
      base += 2.0;
      if (!inCover) base += 0.5;
      break;
    case 'defiant-to-the-last-lions-of-the-emperor':
      base += 2.5;
      break;
    default:
      base += scoreDefensiveEffects(effects, unit, fixBs);
  }
  base *= 1.0 + 0.1 * (wpm * n);
  for (const k of kwUpper(unit)) {
    if (k === 'CHARACTER') base += 1.0;
    if (k === 'LEADER') base += 0.5;
  }
  if (n === 1 && wpm > 1) {
    const cur = get(alive[0], 'wounds', wpm);
    if (cur <= 1) base *= 0.3;
  }
  return base;
}

const FO_11E_MIN_EXPECTED_DAMAGE = 1.0;
const FO_11E_MIN_TARGET_VALUE = 2.0;

/** _snap_expected_damage_11e(shooter_id, target_id, board) */
export function snapExpectedDamage11e(c: AiContext, shooterId: string, targetId: string, board: Dict): number {
  const target = get(get(board, 'units', {}), targetId, {}) as Dict;
  if (isEmpty(target)) return 0.0;
  const stats = get(get(target, 'meta', {}), 'stats', {});
  const toughness = gdInt(get(stats, 'toughness', 4));
  const save = gdInt(get(stats, 'save', 4));
  const invuln = getTargetInvulnerableSave({ mem: c.mem, abilityEffects: c.abilityEffects }, target);
  const wpm = Math.max(1.0, gdFloat(get(stats, 'wounds', 1)));
  let total = 0.0;
  for (const a of c.rules.buildSnapAssignments11e(shooterId, targetId, board) as Dict[]) {
    const wid = String(get(a, 'weapon_id', ''));
    const prof = c.rules.getWeaponProfile(wid, board);
    if (isEmpty(prof)) continue;
    const attacks = parseAverageDamage(String(get(prof, 'attacks_raw', get(prof, 'attacks', '1'))));
    const pHit = c.rules.isTorrentWeapon(wid, board) ? 1.0 : 1.0 / 6.0;
    const sRaw = String(get(prof, 'strength', 4));
    const strength = isValidInt(sRaw) ? toInt(sRaw) : 4;
    const apRaw = String(get(prof, 'ap', 0));
    const ap = isValidInt(apRaw) ? Math.abs(toInt(apRaw)) : 0;
    const dmg = Math.min(parseAverageDamage(String(get(prof, 'damage_raw', get(prof, 'damage', '1')))), wpm);
    const pWound = woundProbability(strength, toughness);
    const pUnsaved = 1.0 - saveProbability(save, ap, invuln);
    total += attacks * (get(a, 'model_ids', []) as unknown[]).length * pHit * pWound * pUnsaved * dmg;
  }
  return total;
}

interface FoOut { use: boolean; score: number; target_unit_id: string; secondary_id: string; considered: string[] }

/**
 * _decide_fire_overwatch_window_11e(offer, cp). Godot reads gs.create_snapshot() (a deep
 * copy): the snap-shot queries resolve loadouts lazily and stamp them into the unit they
 * read, which lands in that copy, never in GameState. stampSafeView gives the same
 * board with the not-yet-stamped units copied, so the live state is left untouched
 * (test/fire-overwatch-window-readonly.test.ts).
 */
export function decideFireOverwatchWindow11e(c: AiContext, offer: Dict, cp: number): FoOut {
  const out: FoOut = { use: false, score: 0.0, target_unit_id: '', secondary_id: '', considered: [] };
  const name = String(get(offer, 'name', 'FIRE OVERWATCH'));
  if (cp < 2) {
    out.considered.push(gdFormat('%s: skip (CP %d < 2 — snap shots hit only on unmodified 6s; keeping the CP)', [name, cp]));
    return out;
  }
  const board = stampSafeView(c.gameState.state as Dict);
  const units = get(board, 'units', {}) as Dict;
  for (const t of get(offer, 'targets', []) as Dict[]) {
    const shooterId = String(get(t, 'unit_id', ''));
    const sec = get(t, 'secondary', {});
    if (sec === null || typeof sec !== 'object' || Array.isArray(sec)) continue;
    for (const opt of get(sec, 'options', []) as Dict[]) {
      const enemyId = String(get(opt, 'id', ''));
      const dmg = snapExpectedDamage11e(c, shooterId, enemyId, board);
      const value = estimateUnitValue(get(units, enemyId, {}) as Dict);
      out.considered.push(gdFormat('%s: %s -> %s: %.2f expected damage on 6s (target value %.1f; need %.1f / %.1f)', [
        name, shooterId, enemyId, dmg, value, FO_11E_MIN_EXPECTED_DAMAGE, FO_11E_MIN_TARGET_VALUE]));
      if (dmg >= FO_11E_MIN_EXPECTED_DAMAGE && value >= FO_11E_MIN_TARGET_VALUE && dmg > out.score) {
        out.score = dmg;
        out.target_unit_id = shooterId;
        out.secondary_id = enemyId;
      }
    }
  }
  out.use = out.target_unit_id !== '';
  if (out.use) addThinkingStep(c.mem, gdFormat('Fire Overwatch (11e): %s snap-shoots %s — %.2f expected damage for 1 CP', [out.target_unit_id, out.secondary_id, out.score]));
  return out;
}

/** _record_window_rule_pick(window_id, pick, kind) */
export function recordWindowRulePick(c: AiContext, windowId: string, pick: Dict, kind: string): void {
  const why = String(get(pick, 'reason', ''));
  const label = why !== '' ? why : String(get(pick, 'name', get(pick, 'stratagem_id', kind)));
  recordChoice(c.mem, 'window_rule', String(get(pick, 'target_unit_id', '')), windowId.replaceAll('_', ' '), [
    { description: label, score: 1.0, key: 'take' },
    { description: 'Skip it', score: 0.0, key: 'skip' }], 'take',
    { window: windowId, source: kind + ' (free, taken before any paid stratagem)' });
}

const RULE_KINDS = ['Ork rule choice', 'Custodes rule choice', 'Space Wolves rule choice', 'Space Marines rule choice', 'Space Marines rule choice'];

/** decide_window_stratagem(player, window_id, offers, ctx) -> {use: false} | {use, stratagem_id, target_unit_id, context, name} */
export function decideWindowStratagem(c: AiContext, player: number, windowId: string, offersIn: readonly Dict[], ctx: Dict,
  codexAi: WindowCodexAi = defaultWindowCodexAi()): Dict {
  const decline: Dict = { use: false };
  const katah = codexAi.katahPick(c, player, windowId, offersIn, ctx);
  if (truthy(get(katah, 'use', false))) {
    addThinkingStep(c.mem, `Ka'tah in ${windowId}: ${String(get(katah, 'reason', ''))}`);
    recordWindowRulePick(c, windowId, katah, "Ka'tah stance");
    return katah;
  }
  let offers = offersIn.filter((o) => o !== null && typeof o === 'object' && !Array.isArray(o) && !codexAi.isKatahOffer(o));
  if (offers.length === 0) return decline;
  for (let i = 0; i < codexAi.ruleDeciders.length; i++) {
    const pick = codexAi.ruleDeciders[i](c, player, windowId, offers, ctx);
    if (!isEmpty(pick)) {
      const lead = i === 0 ? 'Rule choice' : 'Codex rule choice';
      addThinkingStep(c.mem, `${lead} in ${windowId}: ${String(get(pick, 'name', ''))} on ${String(get(pick, 'target_unit_id', ''))}`);
      recordWindowRulePick(c, windowId, pick, RULE_KINDS[i]);
      return pick;
    }
  }
  offers = offers.filter((o) => !codexAi.isOrkRuleOffer(o));
  if (offers.length === 0) {
    addThinkingStep(c.mem, `Window ${windowId}: declining its rule choice(s)`);
    return decline;
  }
  const cp = gdInt(c.stratagems.getPlayerCp(player));
  const units = get(c.gameState.state, 'units', {}) as Dict;
  let best: Dict = {};
  let bestScore = 0.0;
  const considered: string[] = [];
  const wScored: Dict[] = [];
  for (const offer of offers) {
    const sid = String(get(offer, 'stratagem_id', ''));
    const strat = c.stratagems.getStratagem(sid);
    const cost = gdInt(get(offer, 'cp_cost', get(strat, 'cp_cost', 1)));
    if (sid === 'fire_overwatch_11e') {
      const fo = decideFireOverwatchWindow11e(c, offer, cp);
      considered.push(...fo.considered);
      const sh = fo.target_unit_id;
      const tg = fo.secondary_id;
      wScored.push({
        description: `${String(get(offer, 'name', sid))}: ${sh !== '' ? dn(get(units, sh, {}), sh) : '(no shooter)'} shoots ${tg !== '' ? dn(get(units, tg, {}), tg) : '(no target)'}`,
        score: fo.use ? fo.score : 0.0, key: `${sid}|${sh}`,
        score_breakdown: { stratagem_value: fo.score, cp_cost: gdInt(get(offer, 'cp_cost', 1)) }, eligible: fo.use,
      });
      if (fo.use && fo.score > bestScore) {
        bestScore = fo.score;
        best = { use: true, stratagem_id: sid, target_unit_id: sh, context: { secondary_id: tg }, name: String(get(offer, 'name', sid)) };
      }
      continue;
    }
    const codex = codexAi.codexForStrat(strat);
    const isAbility = truthy(get(offer, 'is_ability', false));
    let kind = codex !== null ? codex.aiKind(c, strat) : 'defensive';
    if (isAbility) kind = 'ability';
    for (const t of get(offer, 'targets', []) as Dict[]) {
      const tid = String(get(t, 'unit_id', ''));
      let score = 0.0;
      if (isAbility) score = codexAi.abilityScore(c, player, sid, tid, windowId, ctx);
      else if (codex !== null) score = codex.aiScore(c, strat, player, tid, windowId, ctx);
      // GODOT DEFECT AI1-2: fixed, the swing-back bonus rates the unit's ranged strength at its real BS.
      else if (has(units, tid)) score = scoreDefensiveStratagemTarget(units[tid] as Dict, strat, ai12Fixed(c));
      let threshold = 2.0;
      if (kind === 'ability') threshold = 1.0;
      else if (kind === 'offensive') {
        if (cp < 2) {
          considered.push(gdFormat('%s on %s: skip (CP %d < 2, keeping one for reactions)', [get(offer, 'name', sid), tid, cp]));
          wScored.push({ description: gdFormat('%s on %s (not considered: keeping 1 CP for reactions)', [get(offer, 'name', sid), dn(get(units, tid, {}), tid)]),
            score: 0.0, key: `${sid}|${tid}`, score_breakdown: { stratagem_value: score, cp_cost: cost }, eligible: false });
          continue;
        }
      } else if (kind === 'defensive') threshold = 1.5 * Math.max(1, cost);
      considered.push(gdFormat('%s on %s: %.1f (need %.1f)', [get(offer, 'name', sid), tid, score, threshold]));
      const rank = score - (cost > 0 ? 1.0 : 0.0);
      const terms: Dict = { stratagem_value: score, cp_cost: cost, use_threshold: threshold };
      if (cost > 0) terms.paid_cp_penalty = -1.0;
      wScored.push({ description: gdFormat('%s on %s%s', [get(offer, 'name', sid), dn(get(units, tid, {}), tid), score >= threshold ? '' : ' (below the bar to use it)']),
        score: rank, key: `${sid}|${tid}`, score_breakdown: terms, eligible: score >= threshold });
      if (score >= threshold && rank > bestScore) {
        bestScore = rank;
        const ctxOut: Dict = {};
        const sec = get(t, 'secondary', {});
        if (sec !== null && typeof sec === 'object' && !Array.isArray(sec) && !isEmpty(get(sec, 'options', []))) {
          ctxOut.secondary_id = String(get((get(sec, 'options', []) as Dict[])[0], 'id', ''));
        }
        const variants = get(t, 'variants', []) as Dict[];
        if (truthy(get(t, 'require_variant', false)) && variants.length > 0) {
          let pick = String(get(variants[0], 'id', ''));
          for (const v of variants) if (String(get(v, 'id', '')) === String(get(t, 'ai_variant', ''))) pick = String(get(v, 'id', ''));
          ctxOut.variant_id = pick;
        }
        best = { use: true, stratagem_id: sid, target_unit_id: tid, context: ctxOut, name: String(get(offer, 'name', sid)) };
      }
    }
  }
  for (const s of considered) addThinkingStep(c.mem, `  window ${windowId}: ${s}`);
  if (wScored.length > 0) {
    wScored.push({ description: 'Decline (save the CP)', score: 0.0, key: 'decline', score_breakdown: { cp_available: cp } });
    recordChoice(c.mem, 'stratagem_window', String(get(best, 'target_unit_id', '')), windowId.replaceAll('_', ' '), wScored,
      !isEmpty(best) ? `${String(get(best, 'stratagem_id', ''))}|${String(get(best, 'target_unit_id', ''))}` : 'decline', { window: windowId, cp });
  }
  if (isEmpty(best)) {
    addThinkingStep(c.mem, `Stratagem window ${windowId}: declining (no offer worth the CP)`);
    return decline;
  }
  addThinkingStep(c.mem, gdFormat('Stratagem window %s: using %s on %s (score %.1f)', [windowId, best.name, best.target_unit_id, bestScore]));
  return best;
}
