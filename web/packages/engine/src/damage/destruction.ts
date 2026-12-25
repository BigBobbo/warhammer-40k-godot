// The kill scan and destruction cascade (checklist 2.5, rules/destruction):
// ONE function for Godot's two copies, ShootingPhase.gd:297-467 and
// FightPhase.gd:393-557 (`_check_kill_diffs` and its resolvers), parameterised
// per .llm/port-inventory/destruction-copies-diff.md:
//   D1 once-per-phase guard   opts.forgetRevived: true = Shooting (a unit alive
//                             again is un-reported), false = Fight
//   D3 Fight On Death         opts.fodIntercept: the fight caller's
//                             _ork11e_fod_intercept, run on the Deadly Demise diffs
//   D2/D4/D5 log wording      opts.phaseName / opts.useDisplayName (logs only)
//   D6 attacking unit id      not needed here (the stratagem window layer reads it)
//   D7 extra entry points     callers (FOD removal, end-of-fight triggers)
// The legacy TransportManager path (P3-32, step 3) is dead code after step 1
// cleared `embarked_units` and is not ported.
//
// Godot applies every cascade write to GameState MID-ACTION
// (PhaseManager.apply_state_changes) and reads it back; here the scan applies
// them to `env.state` (the caller's working state) in the same order and
// returns them, so the action result carries every write as a diff.
//
// Per destroyed unit, in first-seen order of the `alive=false` diffs:
//   SecondaryMissionManager.check_and_report_unit_destroyed  -> opts.reportSecondary (or result.secondary_reports)
//   all dead? once per phase (opts.reported = phase_state `_kill_reported_units`)
//   MissionManager.record_unit_destroyed(opponent of the owner)  -> src/missions/kills
//   (AIPlayer kill/loss counters: AI statistics, not state; Phase 4)
//   transport destruction (embarked units)  -> recurse on its diffs
//   Deadly Demise (held while a unit_destroyed window is open: opts.holdDeadlyDemise) -> recurse
// Each resolver draws from its own RNG (Godot: make_rng() per call): opts.rngFor.

import { arrOf, dictOf, gdIntOf, get, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { applyChanges } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { isTransportWithEmbarked } from '../rules/transports.ts';
import { recordUnitDestroyed } from '../missions/kills.ts';
import { str } from '../compat/format.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise, resolveDeadlyDemise } from './deadly-demise.ts';
import { resolveTransportDestruction } from './transport-destruction.ts';
import type { TransportDestructionOptions } from './transport-destruction.ts';

export interface KillScanOptions {
  /** The phase's `_kill_reported_units` (phase_state; cleared on phase enter). Mutated. */
  reported: { [unitId: string]: boolean };
  /** D1: true for the Shooting copy (a revived unit is reported again), false for Fight. */
  forgetRevived: boolean;
  /** get_current_player(): the kill credit when the owner is not 1 or 2. */
  currentPlayer: number;
  /** One RNG per resolver call (Godot: RulesEngine.make_rng()). Default ctx.seeds.make(). */
  rngFor?: (what: 'transport_destruction' | 'deadly_demise') => DiceRng;
  /** BasePhase._window_hold_deadly_demise: true holds the roll (a unit_destroyed window is open). */
  holdDeadlyDemise?: (unitId: string) => boolean;
  /** D3: FightPhase._ork11e_fod_intercept, rewriting the Deadly Demise diffs in place (fight only). */
  fodIntercept?: ((diffs: Change[]) => void) | null;
  /** SecondaryMissionManager.check_and_report_unit_destroyed (item 2.10); its writes are applied. */
  reportSecondary?: ((unitId: string, state: Dict) => Change[]) | null;
  /** MissionManager present (it always is in a game). */
  missionManager?: boolean;
  transport?: TransportDestructionOptions;
  /** Log wording (D2/D4/D5). */
  phaseName?: string;
  /**
   * Where the cascade's own writes go (the destroyed-unit bookkeeping, transport, Deadly Demise, secondary reports):
   * default applyChanges on env.state. A caller scanning the live state passes its Tx's apply, so the writes are
   * tracked (replays / net carry them: no write outside the engine Tx).
   */
  apply?: (diffs: readonly Change[]) => void;
  /** The writes the cascade made in place (CAREEN!: RulesEngine moves the wreck itself), to record without re-applying. */
  applied?: (diffs: readonly Change[]) => void;
}

export interface KillScanEvent {
  kind: 'unit_destroyed' | 'transport_destroyed' | 'deadly_demise';
  unit_id: string;
  [key: string]: unknown;
}

export interface KillScanResult {
  /** every write of the cascade, in application order (already applied to env.state) */
  diffs: Change[];
  /** units whose destruction was processed (kill credited), in order */
  destroyed: string[];
  /** ids passed to SecondaryMissionManager.check_and_report_unit_destroyed when no reporter is given */
  secondary_reports: string[];
  /** Deadly Demise rolls held for an open window (BasePhase `_ev_dd_held`) */
  held_deadly_demise: string[];
  events: KillScanEvent[];
  /** phase log lines (log_phase_message) */
  log: string[];
}

/** The unit ids of `set …alive = false` diffs, first-seen order, deduplicated. */
export function killedUnitIds(changes: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const diff of changes) {
    const d = dictOf(diff);
    if (get<unknown>(d, 'op', '') !== 'set') continue;
    const path = str(get(d, 'path', ''));
    if (!path.endsWith('.alive') || get<unknown>(d, 'value', true) !== false) continue;
    const parts = path.split('.');
    if (parts.length >= 2 && parts[0] === 'units' && !ids.includes(parts[1])) ids.push(parts[1]);
  }
  return ids;
}

function unitName(state: Dict, unitId: string): string {
  const meta = dictOf(get(dictOf(get(dictOf(get(state, 'units', {})), unitId, {})), 'meta', {}));
  return str(get(meta, 'display_name', get(meta, 'name', unitId)));
}

/**
 * ShootingPhase/FightPhase._check_kill_diffs: scan `changes` for destroyed
 * units and run the destruction cascade on env.state (mutated).
 */
export function checkKillDiffs(env: HookEnv, changes: readonly unknown[], opts: KillScanOptions): KillScanResult {
  const res: KillScanResult = { diffs: [], destroyed: [], secondary_reports: [], held_deadly_demise: [], events: [], log: [] };
  scan(env, changes, opts, res);
  return res;
}

function apply(env: HookEnv, res: KillScanResult, diffs: readonly Change[], to?: (diffs: readonly Change[]) => void): void {
  if (diffs.length === 0) return;
  if (to) to(diffs);
  else applyChanges(env.state, diffs);
  res.diffs.push(...diffs);
}

function scan(env: HookEnv, changes: readonly unknown[], opts: KillScanOptions, res: KillScanResult): void {
  const state = env.state;
  const rngFor = opts.rngFor ?? (() => env.ctx.seeds.make());
  for (const unitId of killedUnitIds(changes)) {
    if (opts.reportSecondary) apply(env, res, opts.reportSecondary(unitId, state), opts.apply);
    else res.secondary_reports.push(unitId);
    if (opts.missionManager === false) continue;
    const unit = dictOf(get(dictOf(get(state, 'units', {})), unitId, {}));
    if (Object.keys(unit).length === 0) continue;
    let allDead = true;
    for (const m of arrOf(get(unit, 'models', []))) {
      if (truthy(get(m, 'alive', true))) {
        allDead = false;
        break;
      }
    }
    if (opts.forgetRevived) {
      if (!allDead) delete opts.reported[unitId];
      else if (opts.reported[unitId]) {
        env.ctx.logger.info(`${opts.phaseName ?? 'ShootingPhase'}: kill of ${unitId} already processed this phase — skipping repeat (no second kill credit / Deadly Demise)`);
        continue;
      }
    } else if (allDead && opts.reported[unitId]) {
      continue;
    }
    if (!allDead) continue;
    opts.reported[unitId] = true;
    const owner = gdIntOf(get(unit, 'owner', 0));
    const destroyedBy = owner === 1 || owner === 2 ? (owner === 1 ? 2 : 1) : opts.currentPlayer;
    apply(env, res, recordUnitDestroyed(state, destroyedBy), opts.apply);
    res.destroyed.push(unitId);
    res.events.push({ kind: 'unit_destroyed', unit_id: unitId, destroyed_by: destroyedBy });

    // P1-60 transport destruction (before Deadly Demise)
    if (isTransportWithEmbarked(env, unitId)) {
      const name = unitName(state, unitId);
      res.log.push(`Transport ${name} destroyed! Embarked units must emergency disembark!`);
      const tr = resolveTransportDestruction(env, unitId, state, rngFor('transport_destruction'), opts.transport ?? {});
      if (tr.all_diffs.length > 0) {
        apply(env, res, tr.all_diffs, opts.apply);
        for (const u of tr.per_unit) {
          const mw = gdIntOf(get(u, 'mortal_wounds', 0));
          const dm = gdIntOf(get(u, 'models_destroyed', 0));
          const un = str(get(u, 'unit_name', 'Unknown'));
          const unplaceable = gdIntOf(get(u, 'models_unplaceable', 0));
          if (mw > 0) res.log.push(`  ${un}: ${mw} ${mw === 1 ? 'mortal wound' : 'mortal wounds'}, ${dm} ${dm === 1 ? 'model' : 'models'} destroyed`);
          else if (unplaceable === 0) res.log.push(`  ${un}: disembarked safely`);
          if (unplaceable > 0) res.log.push(`  ${un}: ${unplaceable} model(s) could not be set up wholly within 6" of the transport and were destroyed (18.05)`);
        }
        res.events.push({ kind: 'transport_destroyed', unit_id: unitId, result: tr });
        scan(env, tr.all_diffs, opts, res);
      }
    }

    // P1-13 Deadly Demise
    if (opts.holdDeadlyDemise && opts.holdDeadlyDemise(unitId)) {
      res.held_deadly_demise.push(unitId);
      continue;
    }
    if (!hasDeadlyDemise(state, unitId)) continue;
    const ddValue = getDeadlyDemiseValue(state, unitId);
    if (ddValue === '') continue;
    const name = unitName(state, unitId);
    res.log.push(`Deadly Demise ${ddValue} triggered for ${name}!`);
    const careen: Change[] = [];
    const dd = resolveDeadlyDemise(env, unitId, ddValue, state, rngFor('deadly_demise'), careen);
    res.diffs.push(...careen); // already in env.state (D-DMG-3)
    if (careen.length > 0) opts.applied?.(careen);
    if (dd.triggered) {
      const diffs = [...dd.diffs];
      if (opts.fodIntercept) opts.fodIntercept(diffs);
      res.events.push({ kind: 'deadly_demise', unit_id: unitId, result: dd });
      if (diffs.length > 0) {
        apply(env, res, diffs, opts.apply);
        res.log.push(`Deadly Demise ${ddValue}: ${dd.total_mortal_wounds} mortal wound(s) dealt to ${dd.per_target.length} unit(s)`);
        scan(env, diffs, opts, res);
      }
    } else {
      res.log.push(`Deadly Demise ${ddValue}: roll of ${dd.trigger_roll} — did not trigger (needed 6)`);
    }
  }
}
