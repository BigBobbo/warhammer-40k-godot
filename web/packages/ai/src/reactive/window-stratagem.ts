// Stratagem windows and FIRE OVERWATCH (AIDecisionMaker.gd):
//   decide_window_stratagem (:26922) — the synchronous AI answer for a window
//     (BasePhase.open_stratagem_window): codex rule / ka'tah picks first (through
//     the CodexPort window hooks), then FIRE OVERWATCH (11e, movement_phase_end)
//     scored by snap-shot expected damage, codex stratagems by their handler,
//     other stratagems by the defensive scorer; thresholds as in Godot.
//   _decide_fire_overwatch_window_11e (:27279), _snap_expected_damage_11e
//   evaluate_fire_overwatch (:27312, the signal-driven reactive path)
//   _score_defensive_stratagem_target / _score_defensive_effects (:27111-27230)
// Rules questions (snap assignments, weapon profiles, torrent) go to the
// engine through RulesPort; CP and stratagem rows through StratagemPort.

import { gdFormat, str } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import { addThinkingStep, recordChoice } from '../records.ts';
import { gdFloat, gdInt, get, isEmpty, truthy, type Dict } from '../gd.ts';
import { dn } from '../util.ts';
import { getAliveModels, getTargetInvulnerableSave, parseAverageDamage } from '../eval/damage.ts';
import { damageCtx } from '../eval/shooting.ts';
import { estimateUnitRangedStrength, getPlayerCpFromSnapshot } from '../eval/stratagems.ts';
import { katahAiPick, stripKatahOffers } from '../codex/custodes-katah.ts';
import { isValidFloat, isValidInt, toFloat, toInt } from '@w40k/engine/compat';
import { saveProbability, woundProbability } from '@w40k/engine/attack';

/** FO_11E_MIN_EXPECTED_DAMAGE / FO_11E_MIN_TARGET_VALUE (:27237-27240). */
export const FO_11E_MIN_EXPECTED_DAMAGE = 1.0;
export const FO_11E_MIN_TARGET_VALUE = 2.0;

/** _estimate_unit_value: alive * W * 0.5, +3 CHARACTER, +2 VEHICLE / MONSTER. */
export function estimateUnitValue(unit: Dict): number {
  const meta = get(unit, 'meta', {});
  const wpm = gdInt(get(get(meta, 'stats', {}), 'wounds', 1));
  let value = getAliveModels(unit).length * wpm * 0.5;
  for (const kw of get(meta, 'keywords', []) as unknown[]) {
    const k = str(kw).toUpperCase();
    if (k === 'CHARACTER') value += 3.0;
    else if (k === 'VEHICLE') value += 2.0;
    else if (k === 'MONSTER') value += 2.0;
  }
  return value;
}

/** _count_unit_ranged_shots: alive models x ranged attacks (variable attacks averaged). */
export function countUnitRangedShots(unit: Dict): number {
  let total = 0.0;
  const n = getAliveModels(unit).length;
  for (const w of get(get(unit, 'meta', {}), 'weapons', []) as Dict[]) {
    if (str(get(w, 'type', '')).toLowerCase() !== 'ranged') continue;
    const a = str(get(w, 'attacks', '1'));
    let attacks: number;
    if (isValidFloat(a) || isValidInt(a)) attacks = toFloat(a);
    else if (a.toLowerCase().includes('d')) attacks = parseAverageDamage(a);
    else attacks = 1.0;
    total += attacks * n;
  }
  return total;
}

/** _snap_expected_damage_11e: the exact snap assignments (15.09), each hitting on a 6 ([TORRENT] auto-hits), no re-rolls. */
export function snapExpectedDamage11e(c: AiContext, shooterId: string, targetId: string, board: Dict): number {
  const target = get(get(board, 'units', {}), targetId, {}) as Dict;
  if (isEmpty(target)) return 0.0;
  const stats = get(get(target, 'meta', {}), 'stats', {});
  const toughness = gdInt(get(stats, 'toughness', 4));
  const save = gdInt(get(stats, 'save', 4));
  const invuln = getTargetInvulnerableSave(damageCtx(c), target);
  const wpm = Math.max(1.0, gdFloat(get(stats, 'wounds', 1)));
  let total = 0.0;
  for (const a of c.rules.buildSnapAssignments11e(shooterId, targetId, board)) {
    const wid = str(get(a, 'weapon_id', ''));
    const prof = c.rules.getWeaponProfile(wid, board);
    if (isEmpty(prof)) continue;
    const attacks = parseAverageDamage(str(get(prof, 'attacks_raw', get(prof, 'attacks', '1'))));
    const pHit = c.rules.isTorrentWeapon(wid, board) ? 1.0 : 1.0 / 6.0;
    const sStr = str(get(prof, 'strength', 4));
    const strength = isValidInt(sStr) ? toInt(sStr) : 4;
    const apStr = str(get(prof, 'ap', 0));
    const ap = isValidInt(apStr) ? Math.abs(toInt(apStr)) : 0;
    const dmg = Math.min(parseAverageDamage(str(get(prof, 'damage_raw', get(prof, 'damage', '1')))), wpm);
    total += attacks * (get(a, 'model_ids', []) as unknown[]).length * pHit * woundProbability(strength, toughness) * (1.0 - saveProbability(save, ap, invuln)) * dmg;
  }
  return total;
}

/** _decide_fire_overwatch_window_11e(offer, cp): best (shooter, snap target) pair by expected damage. */
export function decideFireOverwatchWindow11e(c: AiContext, offer: Dict, cp: number): Dict {
  const out: Dict = { use: false, score: 0.0, target_unit_id: '', secondary_id: '', considered: [] as string[] };
  const considered = out.considered as string[];
  const name = str(get(offer, 'name', 'FIRE OVERWATCH'));
  if (cp < 2) {
    considered.push(`${name}: skip (CP ${cp} < 2 — snap shots hit only on unmodified 6s; keeping the CP)`);
    return out;
  }
  const board = c.gameState.state as unknown as Dict;
  const units = get(board, 'units', {}) as Dict;
  for (const t of get(offer, 'targets', []) as Dict[]) {
    const shooterId = str(get(t, 'unit_id', ''));
    const sec = get(t, 'secondary', {});
    if (sec === null || typeof sec !== 'object' || Array.isArray(sec)) continue;
    for (const opt of get(sec, 'options', []) as Dict[]) {
      const enemyId = str(get(opt, 'id', ''));
      const dmg = snapExpectedDamage11e(c, shooterId, enemyId, board);
      const value = estimateUnitValue(get(units, enemyId, {}) as Dict);
      considered.push(gdFormat('%s: %s -> %s: %.2f expected damage on 6s (target value %.1f; need %.1f / %.1f)', [name, shooterId, enemyId, dmg, value, FO_11E_MIN_EXPECTED_DAMAGE, FO_11E_MIN_TARGET_VALUE]));
      if (dmg >= FO_11E_MIN_EXPECTED_DAMAGE && value >= FO_11E_MIN_TARGET_VALUE && dmg > gdFloat(out.score)) {
        out.score = dmg;
        out.target_unit_id = shooterId;
        out.secondary_id = enemyId;
      }
    }
  }
  out.use = out.target_unit_id !== '';
  if (out.use) addThinkingStep(c.mem, gdFormat('Fire Overwatch (11e): %s snap-shoots %s — %.2f expected damage for 1 CP', [out.target_unit_id, out.secondary_id, gdFloat(out.score)]));
  return out;
}

/** _score_defensive_effects(effects, unit) */
export function scoreDefensiveEffects(effects: readonly unknown[], unit: Dict): number {
  let score = 0.0;
  for (const e of effects) {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) continue;
    const t = str(get(e, 'type', ''));
    if (t === 'minus_one_wound_defense') score += 2.0;
    else if (t === 'minus_one_hit_defense' || t === 'minus_one_hit_defense_melee') score += 2.0;
    else if (t === 'grant_stealth') score += 2.0;
    else if (t === 'grant_cover' || t === 'benefit_of_cover_aura') score += !truthy(get(get(unit, 'flags', {}), 'in_cover', false)) ? 1.5 : 0.5;
    else if (t === 'grant_invuln') {
      const inv = gdInt(get(e, 'value', 6));
      const stats = get(get(unit, 'meta', {}), 'stats', {});
      score += gdInt(get(stats, 'invuln', 0)) === 0 || inv < gdInt(get(stats, 'invuln', 0)) ? 1.5 : 0.3;
    } else if (t === 'grant_fnp' || t === 'grant_fnp_psychic_mortal') score += 1.5;
    else if (t === 'swing_back_before_remove') score += Math.min(Math.max(estimateUnitRangedStrength(unit) * 0.1 + 1.0, 1.0), 2.5);
    else if (t === 'remove_battle_shock') {
      if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) score += 2.0;
    } else score += 0.5;
  }
  return score;
}

/** _score_defensive_stratagem_target(unit, stratagem: Dict | id) */
export function scoreDefensiveStratagemTarget(unit: Dict, stratagem: Dict | string): number {
  const alive = getAliveModels(unit);
  if (alive.length === 0) return 0.0;
  let sid = '';
  let effects: unknown[] = [];
  if (typeof stratagem === 'string') sid = stratagem;
  else {
    sid = str(get(stratagem, 'id', ''));
    effects = get(stratagem, 'effects', []) as unknown[];
  }
  const meta = get(unit, 'meta', {});
  const stats = get(meta, 'stats', {});
  const wpm = gdInt(get(stats, 'wounds', 1));
  const save = gdInt(get(stats, 'save', 4));
  let base = 0.0;
  let inv = 0;
  for (const m of alive) {
    let mi = get(m, 'invuln', 0);
    if (typeof mi === 'string') mi = isValidInt(mi) ? toInt(mi) : 0;
    if (gdFloat(mi) > 0) inv = gdInt(mi);
    break;
  }
  if (inv === 0) inv = gdInt(get(stats, 'invuln', 0));
  const inCover = truthy(get(get(unit, 'flags', {}), 'in_cover', false));
  if (sid === 'go_to_ground') {
    base += inv > 0 && inv <= 5 ? 0.5 : 1.5;
    if (!inCover) base += save >= 5 ? 1.0 : 0.5;
  } else if (sid === 'smokescreen' || sid === 'smokescreen_11e') {
    base += 2.0;
    if (!inCover) base += 0.5;
  } else if (sid === 'defiant-to-the-last-lions-of-the-emperor') {
    base += 2.5;
  } else base += scoreDefensiveEffects(effects, unit);
  base *= 1.0 + 0.1 * (wpm * alive.length);
  for (const kw of get(meta, 'keywords', []) as unknown[]) {
    const k = str(kw).toUpperCase();
    if (k === 'CHARACTER') base += 1.0;
    if (k === 'LEADER') base += 0.5;
  }
  if (alive.length === 1 && wpm > 1) {
    if (gdFloat(get(alive[0], 'wounds', wpm)) <= 1) base *= 0.3;
  }
  return base;
}

/** decide_window_stratagem(player, window_id, offers, ctx) -> {use: false} or {use, stratagem_id, target_unit_id, context, name}. */
export function decideWindowStratagem(c: AiContext, player: number, windowId: string, offersIn: readonly Dict[], ctx: Dict): Dict {
  const m = c.mem;
  const decline: Dict = { use: false };
  // Codex: Adeptus Custodes ka'tah first (free; the window is re-offered afterwards).
  const katah = katahAiPick(c, player, windowId, offersIn, ctx);
  if (truthy(get(katah, 'use', false))) {
    addThinkingStep(m, `Ka'tah in ${windowId}: ${str(get(katah, 'reason', ''))}`);
    recordWindowRulePick(c, windowId, katah, "Ka'tah stance");
    return katah;
  }
  let offers = stripKatahOffers(offersIn);
  if (offers.length === 0) return decline;
  // Free codex rule choices (Orks, Custodes, Space Wolves, Space Marines A / B ai_decide), in Godot's order.
  const rulePick = c.codex.windowRulePick(player, windowId, offers, ctx);
  if (!isEmpty(get(rulePick, 'pick', {}))) {
    const pick = rulePick.pick as Dict;
    addThinkingStep(m, `${str(rulePick.step_prefix)} in ${windowId}: ${str(get(pick, 'name', ''))} on ${str(get(pick, 'target_unit_id', ''))}`);
    recordWindowRulePick(c, windowId, pick, str(rulePick.kind));
    return pick;
  }
  offers = offers.filter((o) => !isOrkRuleOffer(o));
  if (offers.length === 0) {
    addThinkingStep(m, `Window ${windowId}: declining its rule choice(s)`);
    return decline;
  }
  const cp = c.stratagems.getPlayerCp(player);
  const units = get(c.gameState.state as unknown as Dict, 'units', {}) as Dict;
  let best: Dict = {};
  let bestScore = 0.0;
  const considered: string[] = [];
  const scored: Dict[] = [];
  for (const offer of offers) {
    const sid = str(get(offer, 'stratagem_id', ''));
    const strat = c.stratagems.getStratagem(sid);
    const cost = gdInt(get(offer, 'cp_cost', get(strat, 'cp_cost', 1)));
    if (sid === 'fire_overwatch_11e') {
      const fo = decideFireOverwatchWindow11e(c, offer, cp);
      considered.push(...(fo.considered as string[]));
      const sh = str(get(fo, 'target_unit_id', ''));
      const tg = str(get(fo, 'secondary_id', ''));
      scored.push({
        description: `${str(get(offer, 'name', sid))}: ${sh !== '' ? dn(get(units, sh, {}), sh) : '(no shooter)'} shoots ${tg !== '' ? dn(get(units, tg, {}), tg) : '(no target)'}`,
        score: fo.use ? gdFloat(fo.score) : 0.0,
        key: `${sid}|${sh}`,
        score_breakdown: { stratagem_value: gdFloat(fo.score), cp_cost: gdInt(get(offer, 'cp_cost', 1)) },
        eligible: truthy(fo.use),
      });
      if (fo.use && gdFloat(fo.score) > bestScore) {
        bestScore = gdFloat(fo.score);
        best = { use: true, stratagem_id: sid, target_unit_id: str(fo.target_unit_id), context: { secondary_id: str(fo.secondary_id) }, name: str(get(offer, 'name', sid)) };
      }
      continue;
    }
    const codex = c.codex.codexForStrat(strat);
    const isAbility = truthy(get(offer, 'is_ability', false));
    let kind = codex !== null ? codex.aiKind(strat) : 'defensive';
    if (isAbility) kind = 'ability';
    for (const t of get(offer, 'targets', []) as Dict[]) {
      const tid = str(get(t, 'unit_id', ''));
      let score = 0.0;
      if (isAbility) score = c.codex.abilityAiScore(player, sid, tid, windowId, ctx);
      else if (codex !== null) score = codex.aiScore(strat, player, tid, windowId, ctx);
      else if (Object.hasOwn(units, tid)) score = scoreDefensiveStratagemTarget(units[tid] as Dict, strat);
      let threshold = 2.0;
      if (kind === 'ability') threshold = 1.0;
      else if (kind === 'offensive') {
        if (cp < 2) {
          considered.push(`${str(get(offer, 'name', sid))} on ${tid}: skip (CP ${cp} < 2, keeping one for reactions)`);
          scored.push({ description: `${str(get(offer, 'name', sid))} on ${dn(get(units, tid, {}), tid)} (not considered: keeping 1 CP for reactions)`,
            score: 0.0, key: `${sid}|${tid}`, score_breakdown: { stratagem_value: score, cp_cost: cost }, eligible: false });
          continue;
        }
      } else if (kind === 'defensive') threshold = 1.5 * Math.max(1, cost);
      considered.push(gdFormat('%s on %s: %.1f (need %.1f)', [get(offer, 'name', sid), tid, score, threshold]));
      const rank = score - (cost > 0 ? 1.0 : 0.0);
      const terms: Dict = { stratagem_value: score, cp_cost: cost, use_threshold: threshold };
      if (cost > 0) terms.paid_cp_penalty = -1.0;
      scored.push({ description: `${str(get(offer, 'name', sid))} on ${dn(get(units, tid, {}), tid)}${score >= threshold ? '' : ' (below the bar to use it)'}`,
        score: rank, key: `${sid}|${tid}`, score_breakdown: terms, eligible: score >= threshold });
      if (score >= threshold && rank > bestScore) {
        bestScore = rank;
        const ctxOut: Dict = {};
        const sec = get(t, 'secondary', {});
        if (sec !== null && typeof sec === 'object' && !Array.isArray(sec) && !isEmpty(get(sec, 'options', []))) {
          ctxOut.secondary_id = str(get((get(sec, 'options', []) as Dict[])[0], 'id', ''));
        }
        const variants = get(t, 'variants', []) as Dict[];
        if (truthy(get(t, 'require_variant', false)) && variants.length > 0) {
          let pick = str(get(variants[0], 'id', ''));
          for (const v of variants) if (str(get(v, 'id', '')) === str(get(t, 'ai_variant', ''))) pick = str(get(v, 'id', ''));
          ctxOut.variant_id = pick;
        }
        best = { use: true, stratagem_id: sid, target_unit_id: tid, context: ctxOut, name: str(get(offer, 'name', sid)) };
      }
    }
  }
  for (const s of considered) addThinkingStep(m, `  window ${windowId}: ${s}`);
  if (scored.length > 0) {
    scored.push({ description: 'Decline (save the CP)', score: 0.0, key: 'decline', score_breakdown: { cp_available: cp } });
    recordChoice(m, 'stratagem_window', str(get(best, 'target_unit_id', '')), windowId.split('_').join(' '), scored,
      !isEmpty(best) ? `${str(get(best, 'stratagem_id', ''))}|${str(get(best, 'target_unit_id', ''))}` : 'decline', { window: windowId, cp });
  }
  if (isEmpty(best)) {
    addThinkingStep(m, `Stratagem window ${windowId}: declining (no offer worth the CP)`);
    return decline;
  }
  addThinkingStep(m, gdFormat('Stratagem window %s: using %s on %s (score %.1f)', [windowId, best.name, best.target_unit_id, bestScore]));
  return best;
}

/** OrkDetachments11e.is_rule_offer: a free rule choice ("rule": true or an ork11e_rule_ id). */
export function isOrkRuleOffer(o: Dict): boolean {
  return truthy(get(o, 'rule', false)) || str(get(o, 'stratagem_id', '')).startsWith('ork11e_rule_');
}

/** _record_window_rule_pick: a free choice recorded as take / skip. */
function recordWindowRulePick(c: AiContext, windowId: string, pick: Dict, kind: string): void {
  const why = str(get(pick, 'reason', ''));
  const label = why !== '' ? why : str(get(pick, 'name', get(pick, 'stratagem_id', kind)));
  recordChoice(c.mem, 'window_rule', str(get(pick, 'target_unit_id', '')), windowId.split('_').join(' '), [
    { description: label, score: 1.0, key: 'take' },
    { description: 'Skip it', score: 0.0, key: 'skip' }], 'take',
  { window: windowId, source: `${kind} (free, taken before any paid stratagem)` });
}

/** _decline_fire_overwatch */
export function declineFireOverwatch(player: number): Dict {
  return { type: 'DECLINE_FIRE_OVERWATCH', player, _ai_description: 'AI declines Fire Overwatch' };
}

/** evaluate_fire_overwatch(defending_player, eligible_units, enemy_unit_id, snapshot): the reactive (signal) path. */
export function evaluateFireOverwatch(c: AiContext, player: number, eligible: readonly unknown[], enemyUnitId: string, snapshot: Dict): Dict {
  const m = c.mem;
  const cp = getPlayerCpFromSnapshot(snapshot, player);
  if (cp < 2) {
    addThinkingStep(m, `Declining Fire Overwatch: only ${cp} CP — snap shots (6s only) aren't worth my last CP`);
    return declineFireOverwatch(player);
  }
  const enemy = get(get(snapshot, 'units', {}), enemyUnitId, {}) as Dict;
  if (isEmpty(enemy)) return declineFireOverwatch(player);
  const value = estimateUnitValue(enemy);
  let bestId = '', bestName = '';
  let bestHits = 0.0;
  const scored: Dict[] = [];
  for (const entry of eligible) {
    let uid = '', uname = '';
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      uid = str(get(entry, 'unit_id', ''));
      uname = str(get(entry, 'unit_name', uid));
    } else if (typeof entry === 'string') {
      uid = entry;
      uname = entry;
    }
    const unit = get(get(snapshot, 'units', {}), uid, {}) as Dict;
    if (isEmpty(unit)) continue;
    const shots = countUnitRangedShots(unit);
    const hits = shots / 6.0;
    scored.push({ description: `Overwatch with ${uname}`, score: hits, key: uid, eligible: hits >= 0.5 && value >= 2.0,
      score_breakdown: { ow_shots: shots, ow_expected_hits: hits, ow_target_value: value } });
    if (hits > bestHits) {
      bestHits = hits;
      bestId = uid;
      bestName = uname;
    }
  }
  const ename = dn(enemy, enemyUnitId);
  if (scored.length > 0) {
    const use = bestHits >= 0.5 && value >= 2.0 && bestId !== '';
    scored.push({ description: 'Decline (needs 0.5+ expected hits on a target worth 2+)', score: 0.5, key: 'decline',
      score_breakdown: { ow_hits_bar: 0.5, ow_value_bar: 2.0, ow_target_value: value } });
    recordChoice(m, 'fire_overwatch', use ? bestId : '', `Overwatch at ${ename}`, scored, use ? bestId : 'decline', { phase: 'overwatch' });
  }
  if (bestHits >= 0.5 && value >= 2.0 && bestId !== '') {
    addThinkingStep(m, gdFormat('Fire Overwatch with %s at %s: %.1f expected hits on snap 6s, target value %.1f — firing', [bestName, ename, bestHits, value]));
    return {
      type: 'USE_FIRE_OVERWATCH',
      unit_id: bestId,
      player,
      cp_cost: c.stratagems.stratagemCpCost('fire_overwatch_11e', 1),
      _ai_description: gdFormat('AI fires overwatch with %s at %s (%.1f expected hits)', [bestName, ename, bestHits]),
    };
  }
  if (bestId !== '') {
    if (bestHits < 0.5) addThinkingStep(m, gdFormat('Declining Fire Overwatch at %s: best shooter %s expects only %.1f snap hits — not worth 1 CP', [ename, bestName, bestHits]));
    else addThinkingStep(m, gdFormat('Declining Fire Overwatch at %s: target value %.1f too low to spend CP on', [ename, value]));
  }
  return declineFireOverwatch(player);
}
