// The Ork code inside FightPhase.gd (checklist 3.2 "Ork code in phases": Fight
// ~0.24k), for the Fight phase port (2.15) to call at its Godot sites:
//   _ork11e_group_selected_to_fight              FightPhase.gd:3056-3060
//   _ork11e_fod_intercept (Fight On Death; the    :3068-3175  every melee kill batch
//     Custodes / SM / SW variants share it)
//   _ork11e_fod_remove / _ork11e_fod_remove_all   :3179-3215  the unit's activation / end of phase
//   _ork11e_embark_followup_diffs                 :5574-5600  KEEP IT RUNNIN' follow-up
//   _ork11e_strategic_reserves_followup_diffs     :5606-5630  INSTINCTIVE HUNTERS follow-up
// The start-of-Fight window entries (OrkDetachments11e.fight_start_window_entries,
// :229-233) and on_phase_end("fight") (:257) are codex hooks.
//
// Phase-local state is state.phase_state.fight (Godot's FightPhase members,
// same names: _ork11e_selected_to_fight, _ork11e_fod_rolled,
// _ork11e_fod_destroyer, units_that_fought, active_fighter_id); every write
// to it is returned as diffs. Log lines (log_phase_message / GameEventLog /
// dice_log) are returned for the phase to emit.

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { DiceRng } from '../../../rules/dice.ts';
import { getModelDisplayLabel } from '../../../rules/model-stats.ts';
import { canEmbark, getAttachedUnitGroup } from '../../../rules/transports.ts';
import { UnitStatus } from '../../../state/schema.ts';
import { gbool, gint, gstr, units } from '../../common.ts';
import type { Dict } from '../../common.ts';

// OrkCodexFight.gd:119-122 (the Fight On Death flags; the stratagem bodies are src/codex/orks/stratagems).
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';
export const FLAG_FOD_PENDING = 'ork11e_fod_pending';
export const FOD_PASS = 4;
// OrkDetachments11e.ARD_AS_NAILS_MODE / ARD_AS_NAILS_PASS ('Ard as Nails, Brute Bosses).
export const ARD_AS_NAILS_MODE = 'ard_as_nails';
export const ARD_AS_NAILS_PASS = 3;

const FIGHT = 'phase_state.fight';
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

function fightLocal(state: Dict): Dict {
  return dictOr(dictOr(state.phase_state).fight);
}

/** RulesEngine.attached_unit_group via the Fight phase's _fight_group_ids (the unit and its Attached unit). */
export type FightGroupIds = (unitId: string) => string[];

/** FightPhase._ork11e_group_selected_to_fight(unit_id). */
export function groupSelectedToFight(state: Dict, unitId: string, fightGroupIds: FightGroupIds): boolean {
  const local = fightLocal(state);
  const selected = dictOr(local._ork11e_selected_to_fight);
  const fought: unknown[] = local.units_that_fought ?? [];
  for (const gid of fightGroupIds(unitId)) if (Object.prototype.hasOwnProperty.call(selected, gid) || fought.includes(gid)) return true;
  return false;
}

export interface FodInterceptResult {
  /** `changes` with kept models' alive=false rewritten to true, ork11e_fod_rolled markers, and the appended FLAG_FOD_PENDING / FLAG_FOD_SOURCE sets. */
  changes: Change[];
  /** phase_state.fight writes (_ork11e_fod_rolled, _ork11e_fod_destroyer). */
  phase_diffs: Change[];
  /** log_phase_message lines, in order. */
  log: string[];
  /** The lines Godot also adds to the Game Log (GameEventLog.add_combat_result("  " + msg)), in order. */
  gel: string[];
  /** dice_log blocks (also emitted as dice_rolled). */
  dice: Dict[];
}

/** RNG source: RulesEngine.make_rng() per roll (one fresh RNG per model rolled for). */
export type MakeRng = () => DiceRng;

const ARD_SCRIPTS = ['OrkDetachments11e'];

/**
 * FightPhase._ork11e_fod_intercept(changes): roll for every model `changes`
 * destroys whose unit is under a Fight On Death rule and has not been
 * selected to fight this phase. Godot rewrites the diffs in place; here a
 * rewritten copy is returned.
 */
export function fodIntercept(env: HookEnv, changes: readonly Change[], fightGroupIds: FightGroupIds, makeRng: MakeRng): FodInterceptResult {
  const out: FodInterceptResult = { changes: changes.map((c) => ({ ...c }) as Change), phase_diffs: [], log: [], gel: [], dice: [] };
  if (changes.length === 0) return out;
  const { ctx, state } = env;
  const all = units(state);
  const local = fightLocal(state);
  const rolled: Dict = { ...dictOr(local._ork11e_fod_rolled) };
  const destroyer: Dict = { ...dictOr(local._ork11e_fod_destroyer) };
  let rolledChanged = false;
  let destroyerChanged = false;
  const newPending = new Map<string, unknown[]>();
  const ardSources = new Map<string, string>();
  const activeFighter = gstr(local.active_fighter_id ?? '');
  for (const diff of out.changes as Dict[]) {
    if (!isDict(diff) || gstr(diff.op ?? '') !== 'set') continue;
    const path = gstr(diff.path ?? '');
    if (!path.endsWith('.alive') || diff.value !== false) continue;
    const parts = path.split('.');
    if (parts.length !== 5 || parts[0] !== 'units' || parts[2] !== 'models') continue;
    const uid = parts[1];
    const unit = dictOr(all[uid]);
    const uflags = dictOr(unit.flags);
    let mode = gstr(uflags[FLAG_FOD_MODE] ?? '');
    // Codex: Orks (11e) Brute Bosses — 'Ard as Nails: a destroyed WARBOSS model fights on.
    const ard = mode === '' && ctx.codex.anyOf('ard_as_nails_applies', ARD_SCRIPTS, env, unit);
    if (ard) mode = ARD_AS_NAILS_MODE;
    // SWAbilities11e.fod_rule, then SMAbilitiesC.fod_rule (Honour of Ultramar).
    const idx = parseInt(parts[3], 10);
    let swFod: Dict = {};
    if (mode === '') swFod = dictOr(ctx.codex.firstOf('fod_rule', ['SWAbilities11e'], env, uid, idx));
    if (Object.keys(swFod).length === 0 && mode === '') swFod = dictOr(ctx.codex.firstOf('fod_rule', ['SMAbilitiesC'], env, uid, idx));
    if (Object.keys(swFod).length > 0) mode = 'sw11e';
    if (mode === '') continue;
    const key = `${uid}:${idx}`;
    if (Object.prototype.hasOwnProperty.call(rolled, key) || gbool(diff.ork11e_fod_rolled ?? false)) continue;
    const livePending: unknown[] = uflags[FLAG_FOD_PENDING] ?? [];
    if (livePending.some((v) => gint(v, -1) === idx)) continue;
    rolled[key] = true;
    rolledChanged = true;
    diff.ork11e_fod_rolled = true;
    let source = gstr(uflags[FLAG_FOD_SOURCE] ?? 'Fight On Death');
    if (ard) source = "'Ard as Nails";
    else if (Object.keys(swFod).length > 0) source = gstr(swFod.source ?? source);
    const models: Dict[] = unit.models ?? [];
    let label = gstr(dictOr(unit.meta).name ?? uid);
    if (idx >= 0 && idx < models.length && models.length > 1) label = `${gstr(getModelDisplayLabel(models[idx], unit))} of ${label}`;
    if (groupSelectedToFight(state, uid, fightGroupIds)) {
      out.log.push(`${source}: ${label} destroyed — its unit has already been selected to fight this phase, so no roll (removed)`);
      continue;
    }
    const rng = makeRng();
    const roll = rng.rollD6(1)[0];
    let modInfo: Dict = ard ? dictOr(ctx.codex.firstOf('ard_as_nails_roll_modifier', ARD_SCRIPTS, env, unit)) : dictOr(ctx.codex.first('fod_roll_modifier', env, uid));
    let fodPass = ard ? ARD_AS_NAILS_PASS : FOD_PASS;
    // Custodes DUTY UNTO DEATH: 3+ (+1 for a CHARACTER model).
    if (!ard && ctx.codex.anyOf('is_fod_mode', ['CustodesCodex11e'], env, mode)) {
      modInfo = dictOr(ctx.codex.firstOf('fod_roll', ['CustodesCodex11e'], env, uid, idx));
      fodPass = gint(modInfo.pass ?? fodPass, fodPass);
    }
    // Space Marines A WORTHY DEATH: 4+, no modifier (the pass is not read).
    if (!ard && ctx.codex.anyOf('is_fod_mode', ['SMCodex11e'], env, mode)) modInfo = dictOr(ctx.codex.firstOf('fod_roll', ['SMCodex11e'], env, uid, idx));
    // Space Marines DUTY IN DEATH: 4+, +1 with the assault doctrine.
    if (!ard && ctx.codex.anyOf('is_fod_mode', ['SMCodexB'], env, mode)) {
      modInfo = dictOr(ctx.codex.firstOf('fod_roll', ['SMCodexB'], env, uid, idx));
      fodPass = gint(modInfo.pass ?? fodPass, fodPass);
    }
    if (Object.keys(swFod).length > 0) {
      modInfo = { mod: 0, note: '' };
      fodPass = gint(swFod.pass ?? fodPass, fodPass);
    }
    const mod = gint(modInfo.mod ?? 0, 0);
    const total = roll + mod;
    const kept = total >= fodPass;
    const msg = `${source}: ${label} destroyed — D6 ${roll}${mod !== 0 ? ` ${gstr(modInfo.note ?? '')}` : ''} = ${total} (${fodPass}+ needed): ${
      kept ? 'NOT REMOVED — it stays on the battlefield until its unit has fought or the end of the phase' : 'removed'
    }`;
    out.log.push(msg);
    out.gel.push(msg); // FightPhase.gd:3159 gel.add_combat_result("  " + msg)
    ctx.logger.info(`FightPhase: [ork11e FOD] ${msg}`);
    const rawNeeded = Math.min(Math.max(fodPass - mod, 1), 7);
    if (kept && (ard || Object.keys(swFod).length > 0)) ardSources.set(uid, source);
    out.dice.push({
      context: 'ork11e_fight_on_death',
      stratagem: source,
      unit_id: uid,
      model_index: idx,
      rolls_raw: [roll],
      rolls_modified: [total],
      modifier: mod,
      threshold: `${rawNeeded}+`,
      successes: kept ? 1 : 0,
      kept,
      message: msg,
    });
    if (kept) {
      diff.value = true;
      if (activeFighter !== '' && gint(dictOr(all[activeFighter]).owner, 0) !== gint(unit.owner, 0)) {
        destroyer[uid] = activeFighter;
        destroyerChanged = true;
      }
      const plist = newPending.get(uid) ?? [...livePending];
      if (!plist.some((v) => gint(v, -1) === idx)) plist.push(idx);
      newPending.set(uid, plist);
    }
  }
  for (const [uid, plist] of newPending) out.changes.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_PENDING}`, value: plist } as Change);
  for (const [uid, src] of ardSources) out.changes.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_SOURCE}`, value: src } as Change);
  if (rolledChanged) out.phase_diffs.push({ op: 'set', path: `${FIGHT}._ork11e_fod_rolled`, value: rolled } as Change);
  if (destroyerChanged) out.phase_diffs.push({ op: 'set', path: `${FIGHT}._ork11e_fod_destroyer`, value: destroyer } as Change);
  return out;
}

export interface FodRemoveResult {
  diffs: Change[];
  phase_diffs: Change[];
  /** BasePhase._ev_destroyed_by entries Godot sets (unit -> the destroyer recorded at the roll). */
  destroyed_by: Dict;
  log: string[];
  /** The lines Godot also adds to the Game Log (GameEventLog.add_combat_result("  " + msg)). */
  gel: string[];
}

/** FightPhase._ork11e_fod_remove(unit_ids, reason): removal diffs for the models Fight On Death kept. */
export function fodRemove(state: Dict, unitIds: readonly unknown[], reason: string): FodRemoveResult {
  const out: FodRemoveResult = { diffs: [], phase_diffs: [], destroyed_by: {}, log: [], gel: [] };
  const all = units(state);
  const local = fightLocal(state);
  const rolled: Dict = { ...dictOr(local._ork11e_fod_rolled) };
  const destroyer = dictOr(local._ork11e_fod_destroyer);
  let rolledChanged = false;
  for (const raw of unitIds) {
    const uid = gstr(raw);
    const unit = dictOr(all[uid]);
    const pending: unknown[] = dictOr(unit.flags)[FLAG_FOD_PENDING] ?? [];
    if (pending.length === 0) continue;
    const models: Dict[] = unit.models ?? [];
    const labels: string[] = [];
    for (const idxRaw of pending) {
      const idx = gint(idxRaw, -1);
      if (idx < 0 || idx >= models.length) continue;
      rolled[`${uid}:${idx}`] = true;
      rolledChanged = true;
      out.diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.alive`, value: false } as Change);
      labels.push(gstr(getModelDisplayLabel(models[idx], unit)));
    }
    out.diffs.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_PENDING}`, value: [] } as Change);
    if (Object.prototype.hasOwnProperty.call(destroyer, uid)) out.destroyed_by[uid] = gstr(destroyer[uid]);
    const source = gstr(dictOr(unit.flags)[FLAG_FOD_SOURCE] ?? 'Fight On Death');
    const removed = `${source}: ${labels.length} model(s) of ${gstr(dictOr(unit.meta).name ?? uid)} removed from the battlefield (${reason}): ${labels.join(', ')}`;
    out.log.push(removed);
    out.gel.push(removed); // FightPhase.gd:3206 gel.add_combat_result("  " + msg)
  }
  if (rolledChanged) out.phase_diffs.push({ op: 'set', path: `${FIGHT}._ork11e_fod_rolled`, value: rolled } as Change);
  return out;
}

/** FightPhase._ork11e_fod_remove_all(reason): every unit still holding kept models. */
export function fodRemoveAll(state: Dict, reason: string): FodRemoveResult {
  const all = units(state);
  const ids = Object.keys(all).filter((uid) => (dictOr(all[uid].flags)[FLAG_FOD_PENDING] ?? []).length > 0);
  return fodRemove(state, ids, reason);
}

/**
 * FightPhase._ork11e_embark_followup_diffs(unit_id, transport_id): 18.02 embark
 * of the unit and its attached characters (TransportManager.can_embark
 * re-checked). {diffs, error?, log?}; `source` is _ork11e_embark_source.
 */
export function embarkFollowupDiffs(env: HookEnv, unitId: string, transportId: string, source = "KEEP IT RUNNIN'"): { diffs: Change[]; error?: string; log?: string } {
  const check = canEmbark(env, unitId, transportId) as Dict;
  if (!gbool(check.valid ?? false)) return { diffs: [], error: `embark follow-up: ${unitId} cannot embark within ${transportId} — ${gstr(check.reason ?? '?')}` };
  const all = units(env.state);
  const transport = dictOr(all[transportId]);
  const embarked: unknown[] = [...(dictOr(transport.transport_data).embarked_units ?? [])];
  const diffs: Change[] = [];
  for (const gid of getAttachedUnitGroup(env, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.embarked_in`, value: transportId } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.embarked_this_phase`, value: true } as Change);
    if (!embarked.includes(gid)) embarked.push(gid);
    const gm: unknown[] = dictOr(all[gid]).models ?? [];
    for (let i = 0; i < gm.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  diffs.push({ op: 'set', path: `units.${transportId}.transport_data.embarked_units`, value: embarked } as Change);
  const log = `${source}: ${gstr(dictOr(dictOr(all[unitId]).meta).name ?? unitId)} embarks within ${gstr(dictOr(transport.meta).name ?? transportId)}`;
  return { diffs, log };
}

/** FightPhase._ork11e_strategic_reserves_followup_diffs(unit_id, source): 20.02 into strategic reserves. */
export function strategicReservesFollowupDiffs(env: HookEnv, unitId: string, source = 'INSTINCTIVE HUNTERS'): { diffs: Change[]; error?: string; log?: string } {
  const all = units(env.state);
  const u = dictOr(all[unitId]);
  if (Object.keys(u).length === 0) return { diffs: [], error: `strategic_reserves follow-up: unknown unit ${unitId}` };
  const diffs: Change[] = [];
  for (const gid of getAttachedUnitGroup(env, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.status`, value: UnitStatus.IN_RESERVES } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.reserve_type`, value: 'strategic_reserves' } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.repositioned_to_reserves`, value: true } as Change);
    const gm: unknown[] = dictOr(all[gid]).models ?? [];
    for (let i = 0; i < gm.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  return { diffs, log: `${source}: ${gstr(dictOr(u.meta).name ?? unitId)} is placed in strategic reserves` };
}
