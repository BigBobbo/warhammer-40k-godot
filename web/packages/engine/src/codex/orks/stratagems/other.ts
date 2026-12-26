// OrkCodexOther.gd (797 lines): Command / Charge / any-phase Ork stratagems:
// MOB MENTALITY (battle_shock_step_start), BREAKIN' HEADS (unit_battle_shocked),
// IMPENDING KRUNCH (unit_ended_charge_move), FLYIN' HEADBUTT (unit_destroyed),
// INFESTED WAR ZONE (enemy_unit_has_attacked; new_reserve_unit follow-up).
//
// Dice: BREAKIN' HEADS and FLYIN' HEADBUTT make one RulesEngine.make_rng()
// each (D3 / eight D6, then FNP of the mortal wounds with the same generator);
// IMPENDING KRUNCH draws through FactionAbilityManager.force_battle_shock_test
// (one make_rng per unit that actually rolls).

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import { GROUPS } from '../stratagem-groups.ts';
import { gdFormat } from '../../../compat/format.ts';
import { UnitStatus } from '../../../state/schema.ts';
import {
  attachedGroupIds,
  hasKeyword,
  headId,
  isAlive,
  isBattleShocked,
  isOnBattlefield,
  playerCp,
  points,
  setFlagDiffs,
  targetEntry,
  unit,
  unitDistanceInchesById,
  unitName,
  units,
} from '../../common.ts';
import type { GodotRng } from '../../../rng/pcg32.ts';
import {
  aliveM,
  arrOr,
  battleShockImmune,
  dictOr,
  effectiveLeadership,
  eventLog,
  forcedBattleShockTest,
  gi,
  gs,
  has,
  hasSightLine,
  isEmpty,
  logError,
  logInfo,
  makeRng,
  modelInches,
  mortalWoundsOnSnapshot,
  owner,
  placed,
  stats,
  unitsInEngagementRange,
} from './deps.ts';
import type { Dict } from './deps.ts';
import { eraseFlags } from './fight.ts';

const REG = GROUPS.find((g) => g.name === 'OrkCodexOther')!;

const FLAG_MOB_MENTALITY = 'ork11e_mob_mentality';
const FLAG_MOB_MENTALITY_SELECTED = 'ork11e_mob_mentality_selected';
const FLAG_NO_DEADLY_DEMISE = 'ork11e_no_deadly_demise';
const FLAG_FLYIN_HEADBUTT = 'ork11e_flyin_headbutt';
const FLAG_BREAKIN_HEADS = 'ork11e_breakin_heads';
const FLAG_IMPENDING_KRUNCH = 'ork11e_impending_krunch';
const FLAG_INFESTED_WAR_ZONE = 'ork11e_infested_war_zone';
const MOB_MENTALITY_MIN_MODELS = 13;
const MOB_MENTALITY_RANGE = 12.0;
const FLYIN_HEADBUTT_RANGE = 12.0;
const FLYIN_HEADBUTT_DICE = 8;

const csvOf = (strat: Dict): string => gs(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const ok = (): CodexValidation => ({ ok: true, reason: '' });

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function groupModelCount(state: Dict, id: string): number {
  let n = 0;
  for (const gid of attachedGroupIds(state, id)) for (const m of arrOr(unit(state, gid).models)) if (aliveM(m)) n += 1;
  return n;
}

function groupHasKeywords(state: Dict, id: string, keywords: readonly string[]): boolean {
  for (const gid of attachedGroupIds(state, id)) {
    const u = unit(state, gid);
    let all = true;
    for (const kw of keywords) {
      if (!hasKeyword(u, kw)) {
        all = false;
        break;
      }
    }
    if (all) return true;
  }
  return false;
}

function sameUnit(state: Dict, a: string, b: string): boolean {
  if (a === '' || b === '') return false;
  return a === b || headId(state, a) === headId(state, b) || attachedGroupIds(state, b).includes(a);
}

function groupDistance(state: Dict, a: string, b: string): number {
  let best = Infinity;
  for (const ga of attachedGroupIds(state, a)) for (const gb of attachedGroupIds(state, b)) best = Math.min(best, unitDistanceInchesById(state, ga, gb));
  return best;
}

function groupVisible(env: HookEnv, a: string, b: string): boolean {
  if (sameUnit(env.state, a, b)) return true;
  for (const ga of attachedGroupIds(env.state, a)) for (const gb of attachedGroupIds(env.state, b)) if (hasSightLine(env, ga, gb)) return true;
  return false;
}

function wasOnBattlefield(u: Dict): boolean {
  if (isEmpty(u)) return false;
  const status = gi(has(u, 'status') ? u.status : UnitStatus.DEPLOYED);
  if (status === UnitStatus.IN_RESERVES || status === UnitStatus.UNDEPLOYED) return false;
  return u.embarked_in === null || u.embarked_in === undefined || gs(u.embarked_in) === '';
}

function isDestroyed(u: Dict): boolean {
  return !isEmpty(u) && !isAlive(u);
}

/** OrkCodexOther._roll_d3: one D6 halved, rounding up. */
function rollD3(rng: GodotRng): number {
  return Math.ceil(rng.rollD6(1)[0] / 2.0);
}

/**
 * OrkCodexOther._mortal_wounds_to_unit (06.02): the Attached unit's bodyguard
 * first; wounds that exceed what a component can lose spill to the next. FNP
 * only for the first component (rng given only to it). Each component's
 * RulesEngine.apply_mortal_wounds runs on a fresh GameState snapshot.
 */
function mortalWoundsToUnit(env: HookEnv, unitId: string, mortalWounds: number, rng: GodotRng): { diffs: Change[]; casualties: number; wounds_applied: number } {
  const out = { diffs: [] as Change[], casualties: 0, wounds_applied: 0 };
  if (mortalWounds <= 0) return out;
  let remaining = mortalWounds;
  let first = true;
  for (const gid of attachedGroupIds(env.state, headId(env.state, unitId))) {
    if (remaining <= 0) break;
    const u = unit(env.state, gid);
    if (isEmpty(u) || !isAlive(u)) continue;
    let pool = 0;
    for (const m of arrOr(u.models).map(dictOr)) if (aliveM(m)) pool += gi(m.current_wounds ?? m.wounds ?? 1);
    const res = mortalWoundsOnSnapshot(env, gid, remaining, first ? rng : null);
    first = false;
    out.diffs.push(...((res.diffs ?? []) as Change[]));
    out.casualties += gi(res.casualties ?? 0);
    const applied = gi(res.wounds_applied ?? 0);
    out.wounds_applied += Math.min(applied, pool);
    remaining = Math.max(0, applied - pool);
  }
  return out;
}

/** Probability that 2D6 + modifier fails against Ld (roll < Ld fails). */
function failProbability(ld: number, modifier: number): number {
  let fails = 0;
  for (let a = 1; a < 7; a++) for (let b = 1; b < 7; b++) if (a + b + modifier < ld) fails += 1;
  return fails / 36.0;
}

// ---------------------------------------------------------------------------
// MOB MENTALITY
// ---------------------------------------------------------------------------

function mobMentalityTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'battle_shock_step_start') return [];
  const needing = arrOr(ctx?.units_needing_test);
  if (needing.length === 0) return [];
  const out: Dict[] = [];
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (owner(u) !== player || headId(env.state, uid) !== uid) continue;
    if (!mobMentalityValidate(env, player, uid, {}).ok) continue;
    const options = mobMentalityOptions(env, uid, player, needing);
    if (options.length === 0) continue;
    out.push(
      targetEntry(env.state, uid, {
        label: `${unitName(env.state, uid)} (${groupModelCount(env.state, uid)} models)`,
        secondary: { kind: 'unit', prompt: 'MOB MENTALITY: select one visible friendly ORKS unit within 12" — its battle-shock rolls are automatically successful', options },
      }),
    );
  }
  return out;
}

function mobMentalityOptions(env: HookEnv, targetId: string, player: number, needing: unknown[]): Dict[] {
  const scored: Array<{ id: string; p: number; label: string }> = [];
  for (const nid of needing) {
    const sid = gs(nid);
    if (!mobMentalitySelectionCheck(env, targetId, player, sid).ok) continue;
    const ld = effectiveLeadership(env, sid);
    const shocked = isBattleShocked(unit(env.state, sid));
    const p = failProbability(ld, 0);
    scored.push({ id: sid, p, label: `${unitName(env.state, sid)} — Ld ${ld}, ${shocked ? 'battle-shocked, must test' : 'must test'}` });
  }
  scored.sort((a, b) => (a.p > b.p ? -1 : b.p > a.p ? 1 : 0));
  return scored.map((s) => ({ id: s.id, label: s.label }));
}

function mobMentalitySelectionCheck(env: HookEnv, targetId: string, player: number, selectedId: string): CodexValidation {
  const s = unit(env.state, selectedId);
  if (isEmpty(s) || owner(s) !== player) return no('MOB MENTALITY must select a friendly unit');
  if (!groupHasKeywords(env.state, selectedId, ['ORKS'])) return no('MOB MENTALITY must select an ORKS unit');
  if (!isOnBattlefield(s, env.state)) return no('MOB MENTALITY: the selected unit is not on the battlefield');
  if (groupDistance(env.state, targetId, selectedId) > MOB_MENTALITY_RANGE + 0.001) return no(`MOB MENTALITY: the selected unit must be within 12" of ${unitName(env.state, targetId)}`);
  if (!groupVisible(env, targetId, selectedId)) return no(`MOB MENTALITY: the selected unit must be visible to ${unitName(env.state, targetId)}`);
  return ok();
}

function mobMentalityValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('MOB MENTALITY needs a target unit');
  if (owner(u) !== player) return no('MOB MENTALITY must target a unit from your army');
  if (!groupHasKeywords(env.state, id, ['ORKS', 'INFANTRY'])) return no('MOB MENTALITY can only target an ORKS INFANTRY unit');
  if (!isOnBattlefield(u, env.state)) return no('MOB MENTALITY: that unit is not on the battlefield');
  const models = groupModelCount(env.state, id);
  if (models < MOB_MENTALITY_MIN_MODELS) return no(`MOB MENTALITY needs a unit of 13+ models (${unitName(env.state, id)} has ${models})`);
  const selected = gs(ctx?.secondary_id ?? '');
  if (selected !== '') {
    const c = mobMentalitySelectionCheck(env, id, player, selected);
    if (!c.ok) return c;
  }
  return ok();
}

function mobMentalityApply(env: HookEnv, id: string, ctx: Dict): Change[] {
  const selected = gs(ctx?.secondary_id ?? '');
  if (selected === '') {
    logError(env, 'OrkCodexOther: MOB MENTALITY used without a selected unit (context.secondary_id) — no effect');
    return [];
  }
  const diffs = [...setFlagDiffs(attachedGroupIds(env.state, selected), FLAG_MOB_MENTALITY, true), ...setFlagDiffs([id], FLAG_MOB_MENTALITY_SELECTED, selected)];
  logInfo(env, `OrkCodexOther: MOB MENTALITY — ${unitName(env.state, id)} (${groupModelCount(env.state, id)} models) selects ${unitName(env.state, selected)}: its battle-shock rolls are automatically successful until the end of the phase`);
  return diffs;
}

function mobMentalityAiScore(env: HookEnv, player: number, id: string, ctx: Dict): number {
  const options = mobMentalityOptions(env, id, player, arrOr(ctx?.units_needing_test));
  if (options.length === 0) return 0.0;
  const best = gs(options[0].id);
  return 1.0 + 5.0 * failProbability(effectiveLeadership(env, best), 0);
}

// ---------------------------------------------------------------------------
// BREAKIN' HEADS
// ---------------------------------------------------------------------------

function isAttachedUnit(state: Dict, id: string): boolean {
  const head = headId(state, id);
  if (head !== id) return true;
  for (const cid of arrOr(dictOr(unit(state, head).attachment_data).attached_characters)) if (isAlive(unit(state, gs(cid)))) return true;
  return false;
}

function breakinHeadsTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'unit_battle_shocked') return [];
  const uid = headId(env.state, gs(ctx?.unit_id ?? ''));
  if (!breakinHeadsValidate(env, player, uid, ctx).ok) return [];
  return [targetEntry(env.state, uid)];
}

function breakinHeadsValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const st = env.state;
  const u = unit(st, id);
  if (isEmpty(u)) return no("BREAKIN' HEADS needs a target unit");
  if (owner(u) !== player) return no("BREAKIN' HEADS must target a unit from your army");
  if (!isAttachedUnit(st, id)) return no("BREAKIN' HEADS can only target an attached unit");
  if (!groupHasKeywords(st, id, ['ORKS', 'INFANTRY'])) return no("BREAKIN' HEADS can only target an ORKS INFANTRY unit");
  if (!isOnBattlefield(unit(st, headId(st, id)), env.state)) return no("BREAKIN' HEADS: that unit is not on the battlefield");
  let shocked = false;
  for (const gid of attachedGroupIds(st, id)) if (isBattleShocked(unit(st, gid))) shocked = true;
  if (!shocked) return no("BREAKIN' HEADS: that unit is not battle-shocked");
  const eventUnit = gs(ctx?.unit_id ?? '');
  if (eventUnit !== '' && !sameUnit(st, eventUnit, id)) return no("BREAKIN' HEADS must target the unit that just became battle-shocked");
  return ok();
}

function breakinHeadsApply(env: HookEnv, id: string): Change[] {
  const head = headId(env.state, id);
  const rng = makeRng(env);
  const d3 = rollD3(rng);
  const mw = mortalWoundsToUnit(env, head, d3, rng);
  const diffs: Change[] = [...mw.diffs];
  diffs.push(...setFlagDiffs(attachedGroupIds(env.state, head), 'battle_shocked', false));
  diffs.push(...setFlagDiffs([head], FLAG_BREAKIN_HEADS, { d3, casualties: mw.casualties }));
  logInfo(env, `OrkCodexOther: BREAKIN' HEADS — ${unitName(env.state, head)} rolls D3 = ${d3}: ${d3} mortal wound(s) (${mw.casualties} model(s) destroyed) and is no longer battle-shocked`);
  eventLog(env, owner(unit(env.state, head)), `BREAKIN' HEADS: ${unitName(env.state, head)} suffers ${d3} mortal wound(s) (D3) and is no longer battle-shocked`);
  return diffs;
}

function breakinHeadsAiScore(state: Dict, id: string): number {
  const head = headId(state, id);
  let wounds = 0;
  let oc = 0;
  for (const gid of attachedGroupIds(state, head)) {
    const u = unit(state, gid);
    const unitOc = gi(stats(u).objective_control ?? 1);
    for (const m of arrOr(u.models).map(dictOr)) {
      if (aliveM(m)) {
        wounds += gi(m.current_wounds ?? m.wounds ?? 1);
        oc += unitOc;
      }
    }
  }
  if (wounds <= 3) return 0.0;
  return oc >= 6 ? 2.5 : 1.0;
}

// ---------------------------------------------------------------------------
// IMPENDING KRUNCH
// ---------------------------------------------------------------------------

function engagedEnemyUnits(env: HookEnv, id: string): string[] {
  const u = unit(env.state, id);
  if (isEmpty(u)) return [];
  const own = owner(u);
  const out: string[] = [];
  const all = units(env.state);
  for (const eid of Object.keys(all)) {
    const e = dictOr(all[eid]);
    if (owner(e) === own || !isOnBattlefield(e, env.state)) continue;
    if (unitsInEngagementRange(env, u, e)) {
      const head = headId(env.state, eid);
      if (!out.includes(head)) out.push(head);
    }
  }
  return out;
}

function impendingKrunchTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'unit_ended_charge_move') return [];
  const uid = gs(ctx?.unit_id ?? '');
  if (!impendingKrunchValidate(env, player, uid, ctx).ok) return [];
  const engaged = engagedEnemyUnits(env, uid);
  if (engaged.length === 0) return [];
  return [targetEntry(env.state, uid, { label: `${unitName(env.state, uid)} (${engaged.length} engaged enemy unit${engaged.length === 1 ? '' : 's'})` })];
}

function impendingKrunchValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('IMPENDING KRUNCH needs a target unit');
  if (owner(u) !== player) return no('IMPENDING KRUNCH must target a unit from your army');
  if (!hasKeyword(u, 'WAGON')) return no('IMPENDING KRUNCH can only target a WAGON unit');
  if (!isOnBattlefield(u, env.state)) return no('IMPENDING KRUNCH: that unit is not on the battlefield');
  const moved = gs(ctx?.unit_id ?? '');
  if (moved !== '' && moved !== id) return no('IMPENDING KRUNCH must target the WAGON unit that just ended a charge move');
  return ok();
}

function impendingKrunchApply(env: HookEnv, id: string): Change[] {
  const diffs: Change[] = [];
  const results: Dict[] = [];
  for (const eid of engagedEnemyUnits(env, id)) {
    const e = unit(env.state, eid);
    if (battleShockImmune(e)) {
      logInfo(env, `OrkCodexOther: IMPENDING KRUNCH — ${unitName(env.state, eid)} is immune to battle-shock, no roll`);
      results.push({ unit_id: eid, immune: true });
      continue;
    }
    const r = forcedBattleShockTest(env, eid, -1, 'IMPENDING KRUNCH');
    diffs.push(...((r.diffs ?? []) as Change[]));
    const passed = r.passed ?? true;
    results.push({ unit_id: eid, dice: r.dice ?? [], total: gi(r.total ?? 0), leadership: gi(r.leadership ?? 0), passed: Boolean(passed) });
    logInfo(env, `OrkCodexOther: IMPENDING KRUNCH — ${unitName(env.state, eid)} battle-shock roll ${JSON.stringify(r.dice ?? [])} -1 = ${gi(r.total ?? 0)} vs Ld ${gi(r.leadership ?? 0)}: ${passed ? 'passed' : 'FAILED (battle-shocked)'}`);
  }
  diffs.push(...setFlagDiffs([id], FLAG_IMPENDING_KRUNCH, results));
  return diffs;
}

function impendingKrunchAiScore(env: HookEnv, id: string): number {
  let score = 0.0;
  for (const eid of engagedEnemyUnits(env, id)) {
    const e = unit(env.state, eid);
    if (isBattleShocked(e) || battleShockImmune(e)) continue;
    score += 5.0 * failProbability(effectiveLeadership(env, eid), -1);
  }
  return score;
}

// ---------------------------------------------------------------------------
// FLYIN' HEADBUTT
// ---------------------------------------------------------------------------

function wreckDistance(state: Dict, wreckId: string, enemyId: string): number {
  let best = Infinity;
  for (const wm of arrOr(unit(state, wreckId).models).map(dictOr)) {
    if (!placed(wm)) continue;
    for (const gid of attachedGroupIds(state, enemyId)) {
      for (const em of arrOr(unit(state, gid).models).map(dictOr)) {
        if (!aliveM(em) || !placed(em)) continue;
        best = Math.min(best, modelInches(wm, em));
      }
    }
  }
  return best;
}

function flyinHeadbuttOptions(state: Dict, wreckId: string, player: number): Dict[] {
  const scored: Array<{ id: string; value: number; label: string }> = [];
  const all = units(state);
  for (const eid of Object.keys(all)) {
    const e = dictOr(all[eid]);
    if (owner(e) === player || headId(state, eid) !== eid || !isOnBattlefield(e, state)) continue;
    const d = wreckDistance(state, wreckId, eid);
    if (d > FLYIN_HEADBUTT_RANGE + 0.001) continue;
    scored.push({ id: eid, value: flyinHeadbuttValue(state, eid), label: gdFormat('%s (%.1f")', [unitName(state, eid), d]) });
  }
  scored.sort((a, b) => (a.value > b.value ? -1 : b.value > a.value ? 1 : 0));
  return scored.map((s) => ({ id: s.id, label: s.label }));
}

function flyinHeadbuttValue(state: Dict, enemyId: string): number {
  const u = unit(state, enemyId);
  let alive = 0;
  let total = 0;
  let wpm = 1;
  for (const m of arrOr(u.models).map(dictOr)) {
    total += 1;
    if (aliveM(m)) {
      alive += 1;
      wpm = Math.max(1, gi(m.wounds ?? 1));
    }
  }
  if (alive === 0) return 0.0;
  const killed = Math.min(alive, 4.0 / wpm);
  return (killed * points(u)) / Math.max(1, total);
}

function flyinHeadbuttTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'unit_destroyed') return [];
  const uid = gs(ctx?.unit_id ?? '');
  if (!flyinHeadbuttValidate(env, player, uid, ctx).ok) return [];
  const options = flyinHeadbuttOptions(env.state, uid, player);
  if (options.length === 0) return [targetEntry(env.state, uid, { label: `${unitName(env.state, uid)} (no enemy unit within 12" — removes Deadly Demise)` })];
  return [targetEntry(env.state, uid, { secondary: { kind: 'unit', prompt: "FLYIN' HEADBUTT: select one enemy unit within 12\" — roll eight D6, 1 mortal wound per 4+", options } })];
}

function flyinHeadbuttValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const st = env.state;
  const u = unit(st, id);
  if (isEmpty(u)) return no("FLYIN' HEADBUTT needs a target unit");
  if (owner(u) !== player) return no("FLYIN' HEADBUTT must target a unit from your army");
  if (!hasKeyword(u, 'ORKS') || !hasKeyword(u, 'AIRCRAFT')) return no("FLYIN' HEADBUTT can only target an ORKS AIRCRAFT unit");
  if (!isDestroyed(u)) return no("FLYIN' HEADBUTT: that unit has not been destroyed");
  if (!wasOnBattlefield(u)) return no("FLYIN' HEADBUTT: that unit was not on the battlefield");
  const destroyed = gs(ctx?.unit_id ?? '');
  if (destroyed !== '' && destroyed !== id) return no("FLYIN' HEADBUTT must target the unit that was just destroyed");
  const enemy = gs(ctx?.secondary_id ?? '');
  if (enemy !== '') {
    const e = unit(st, enemy);
    if (isEmpty(e) || owner(e) === player || !isOnBattlefield(e, env.state)) return no("FLYIN' HEADBUTT must select an enemy unit on the battlefield");
    if (wreckDistance(st, id, enemy) > FLYIN_HEADBUTT_RANGE + 0.001) return no(`FLYIN' HEADBUTT: ${unitName(st, enemy)} is not within 12" of your unit`);
  }
  return ok();
}

function flyinHeadbuttApply(env: HookEnv, id: string, ctx: Dict): Change[] {
  const diffs: Change[] = [...setFlagDiffs([id], FLAG_NO_DEADLY_DEMISE, true)];
  const enemy = headId(env.state, gs(ctx?.secondary_id ?? ''));
  let record: Dict = { enemy_unit_id: enemy, rolls: [], mortal_wounds: 0, casualties: 0 };
  if (enemy !== '') {
    const rng = makeRng(env);
    const rolls = rng.rollD6(FLYIN_HEADBUTT_DICE);
    let hits = 0;
    for (const r of rolls) if (r >= 4) hits += 1;
    const mw = mortalWoundsToUnit(env, enemy, hits, rng);
    diffs.push(...mw.diffs);
    record = { enemy_unit_id: enemy, rolls, mortal_wounds: hits, casualties: mw.casualties };
    logInfo(env, `OrkCodexOther: FLYIN' HEADBUTT — ${unitName(env.state, id)} rams ${unitName(env.state, enemy)}: 8D6 [${rolls.join(', ')}] → ${hits} mortal wound(s), ${mw.casualties} model(s) destroyed; no Deadly Demise`);
    eventLog(env, owner(unit(env.state, id)), `FLYIN' HEADBUTT: ${unitName(env.state, id)} rams ${unitName(env.state, enemy)} — 8D6 [${rolls.join(', ')}]: ${hits} mortal wound(s)`);
  } else {
    logInfo(env, `OrkCodexOther: FLYIN' HEADBUTT — ${unitName(env.state, id)} loses Deadly Demise (no enemy unit within 12" selected)`);
  }
  diffs.push(...setFlagDiffs([id], FLAG_FLYIN_HEADBUTT, record));
  return diffs;
}

// ---------------------------------------------------------------------------
// INFESTED WAR ZONE
// ---------------------------------------------------------------------------

function infestedWarZoneTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'enemy_unit_has_attacked') return [];
  const out: Dict[] = [];
  for (const did of arrOr(ctx?.destroyed_unit_ids)) {
    const uid = gs(did);
    if (infestedWarZoneValidate(env, player, uid, ctx).ok) out.push(targetEntry(env.state, uid));
  }
  return out;
}

function infestedWarZoneValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no('INFESTED WAR ZONE needs a target unit');
  if (owner(u) !== player) return no('INFESTED WAR ZONE must target a unit from your army');
  if (!hasKeyword(u, 'GRETCHIN')) return no('INFESTED WAR ZONE can only target a GRETCHIN unit');
  if (!isDestroyed(u)) return no('INFESTED WAR ZONE: that unit has not been destroyed');
  const just = arrOr(ctx?.destroyed_unit_ids).map(gs);
  if (has(dictOr(ctx), 'destroyed_unit_ids') && !just.includes(id)) return no('INFESTED WAR ZONE must target a unit that was just destroyed');
  return ok();
}

function infestedWarZoneApply(env: HookEnv, id: string): CodexApplyResult {
  logInfo(env, `OrkCodexOther: INFESTED WAR ZONE — a new ${unitName(env.state, id)} joins the army in Strategic Reserves at starting strength`);
  eventLog(env, owner(unit(env.state, id)), `INFESTED WAR ZONE: a new ${unitName(env.state, id)} is added to Strategic Reserves`);
  return { diffs: setFlagDiffs([id], FLAG_INFESTED_WAR_ZONE, true), followup: { type: 'new_reserve_unit', source_unit_id: id } };
}

function infestedWarZoneAiScore(state: Dict, player: number, id: string): number {
  let score = points(unit(state, id)) / 15.0;
  if (playerCp(state, player) - 2 < 1) score *= 0.6;
  return score;
}

// ---------------------------------------------------------------------------
// Handler API
// ---------------------------------------------------------------------------

function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  switch (csvOf(strat)) {
    case 'mob-mentality-green-tide':
      return mobMentalityTargets(env, player, windowId, ctx);
    case 'breakin-heads-war-horde':
      return breakinHeadsTargets(env, player, windowId, ctx);
    case 'impending-krunch-blitz-brigade':
      return impendingKrunchTargets(env, player, windowId, ctx);
    case 'flyin-headbutt-flyboyz':
      return flyinHeadbuttTargets(env, player, windowId, ctx);
    case 'infested-war-zone-runt-swarm':
      return infestedWarZoneTargets(env, player, windowId, ctx);
  }
  return [];
}

function validate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  switch (csvOf(strat)) {
    case 'mob-mentality-green-tide':
      return mobMentalityValidate(env, player, id, ctx);
    case 'breakin-heads-war-horde':
      return breakinHeadsValidate(env, player, id, ctx);
    case 'impending-krunch-blitz-brigade':
      return impendingKrunchValidate(env, player, id, ctx);
    case 'flyin-headbutt-flyboyz':
      return flyinHeadbuttValidate(env, player, id, ctx);
    case 'infested-war-zone-runt-swarm':
      return infestedWarZoneValidate(env, player, id, ctx);
  }
  return no(`${gs(strat?.name ?? '?')} is not yet mechanically implemented`);
}

function apply(env: HookEnv, strat: Dict, id: string, ctx: Dict): CodexApplyResult {
  switch (csvOf(strat)) {
    case 'mob-mentality-green-tide':
      return mobMentalityApply(env, id, ctx);
    case 'breakin-heads-war-horde':
      return breakinHeadsApply(env, id);
    case 'impending-krunch-blitz-brigade':
      return impendingKrunchApply(env, id);
    case 'flyin-headbutt-flyboyz':
      return flyinHeadbuttApply(env, id, ctx);
    case 'infested-war-zone-runt-swarm':
      return infestedWarZoneApply(env, id);
  }
  logError(env, `OrkCodexOther: apply() called for unimplemented ${gs(strat?.csv_id ?? '?')}`);
  return [];
}

function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const st = env.state;
  switch (csvOf(strat)) {
    case 'mob-mentality-green-tide': {
      const selected = gs(dictOr(unit(st, unitId).flags)[FLAG_MOB_MENTALITY_SELECTED] ?? '');
      const out: Change[] = [];
      if (selected !== '') out.push(...eraseFlags(st, attachedGroupIds(st, selected), [FLAG_MOB_MENTALITY]));
      // Godot erases in place in sequence: a unit in both lists is removed once.
      for (const d of eraseFlags(st, attachedGroupIds(st, unitId), [FLAG_MOB_MENTALITY_SELECTED])) if (!out.some((o) => o.path === d.path)) out.push(d);
      logInfo(env, `OrkCodexOther: MOB MENTALITY expired — ${selected !== '' ? selected : unitId}'s battle-shock rolls are no longer automatically successful`);
      return out;
    }
    case 'breakin-heads-war-horde':
      return eraseFlags(st, attachedGroupIds(st, unitId), [FLAG_BREAKIN_HEADS]);
    case 'impending-krunch-blitz-brigade':
      return eraseFlags(st, [unitId], [FLAG_IMPENDING_KRUNCH]);
    case 'flyin-headbutt-flyboyz':
      return eraseFlags(st, [unitId], [FLAG_NO_DEADLY_DEMISE, FLAG_FLYIN_HEADBUTT]);
    case 'infested-war-zone-runt-swarm':
      return eraseFlags(st, [unitId], [FLAG_INFESTED_WAR_ZONE]);
  }
  return [];
}

function aiScore(env: HookEnv, strat: Dict, player: number, id: string, _windowId: string, ctx: Dict): number {
  switch (csvOf(strat)) {
    case 'mob-mentality-green-tide':
      return mobMentalityAiScore(env, player, id, ctx);
    case 'breakin-heads-war-horde':
      return breakinHeadsAiScore(env.state, id);
    case 'impending-krunch-blitz-brigade':
      return impendingKrunchAiScore(env, id);
    case 'flyin-headbutt-flyboyz':
      return flyinHeadbuttOptions(env.state, id, player).length > 0 ? 4.0 : 0.0;
    case 'infested-war-zone-runt-swarm':
      return infestedWarZoneAiScore(env.state, player, id);
  }
  return 0.0;
}

const BATTLE_SHOCKED_OK = ['breakin-heads-war-horde', 'flyin-headbutt-flyboyz', 'infested-war-zone-runt-swarm'];

export const OTHER_GROUP: CodexStratagemGroup = {
  ...REG,
  // Every row Godot implements is ported (dispatcher guard: a Godot-implemented row missing here raises UnportedRuleError).
  ported: ["mob-mentality-green-tide", "breakin-heads-war-horde", "impending-krunch-blitz-brigade", "flyin-headbutt-flyboyz", "infested-war-zone-runt-swarm"],
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost: () => -1,
  allowsBattleShockedTarget: (_env, strat) => BATTLE_SHOCKED_OK.includes(csvOf(strat)),
  aiScore,
};
