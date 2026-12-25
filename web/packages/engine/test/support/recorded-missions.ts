// DIAGNOSTIC STAND-IN for item 2.10 (session Y1: SecondaryMissionManager and
// MissionManager's 11e primary half), for tests only. It is NOT a port: every
// mutator copies Godot's RECORDED manager state at the hash point the engine is
// working towards (state.secondary_missions, the 2.10-owned keys of
// state.mission_manager, and — for score_primary_objectives — the players' VP
// fields), and the readers read the copied dump the way Godot's readers do.
// It lets the Command phase (2.11) be measured against the recordings on
// everything it writes itself (CP, battle-shock flags, round resets, the
// mission-core calls, stratagems, RNG) before Y1's API is wired.
//
// Godot ticks the shared test-seed counter nowhere in these calls (the
// SecondaryMissionManager deck has its own generator), so the stand-in never
// draws.
//
// Cursor: the step the engine is reproducing. ctxFor sets it to the segment's
// entry step; atHashPoint(step k) moves it to k + 1.

import { applyStateChanges, applyStrictOps, cloneValue } from '../../src/core/diff.ts';
import type { Change } from '../../src/core/diff.ts';
import type { EngineContext, State } from '../../src/core/registry.ts';
import type { Decider, DecisionRequest } from '../../src/engine/context.ts';
import type { Tx } from '../../src/core/tx.ts';
import type { CommandMissionsPort, SecondaryInteractionResponder } from '../../src/phases/command/missions-port.ts';
import { commandMissionsOf } from '../../src/phases/command/missions-port.ts';
import type { ReplayOptions, ReplaySource, ReplayStep, SegmentEntry, SegmentOptions } from '../../src/replay/index.ts';
import { engineContextFor } from '../../src/replay/engine-context.ts';
import { segmentContext } from '../../src/replay/segments.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { primeSecondaryRng } from '../../src/missions/secondary/recover.ts';

type Dict = { [key: string]: any };

/** mission_manager keys the mission core (item 2.3) writes itself; everything else there is 2.10's. */
const MISSION_CORE_KEYS = new Set(['objective_control_state', 'objective_contested_state', 'kills_this_round', 'kills_per_round', 'units_alive_at_round_start', 'sticky_objectives']);
const VP_FIELDS = ['vp', 'primary_vp', 'secondary_vp'];
/** Unit flags SecondaryMissionManager writes in place (Beacon / Marked for Death designations, SecondaryMissionManager.gd:2191-2235, 2593-2637). */
const SM_UNIT_FLAGS = ['beacon', 'marked_for_death'];

interface Snap {
  sm: Dict;
  mm: Dict;
  players: Dict;
  /** unit id -> {flag: value} for SM_UNIT_FLAGS present on the unit */
  unitFlags: Dict;
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Godot's recorded manager state after every step (rebuilt from the recorded diffs). */
function snapshots(source: ReplaySource): Snap[] {
  const godot = cloneValue(source.initialState) as Dict;
  const out: Snap[] = [];
  for (const step of source.steps) {
    for (const b of step.batches ?? []) applyStateChanges(godot, b.changes);
    if (step.residual && step.residual.length > 0) applyStrictOps(godot, step.residual);
    const players: Dict = {};
    for (const p of ['1', '2']) {
      players[p] = {};
      for (const f of VP_FIELDS) if (isDict(godot.players?.[p]) && Object.prototype.hasOwnProperty.call(godot.players[p], f)) players[p][f] = godot.players[p][f];
    }
    const unitFlags: Dict = {};
    for (const uid of Object.keys(godot.units ?? {})) {
      const f = godot.units[uid]?.flags;
      if (!isDict(f)) continue;
      for (const k of SM_UNIT_FLAGS) if (Object.prototype.hasOwnProperty.call(f, k)) (unitFlags[uid] ??= {})[k] = f[k];
    }
    out.push({ sm: cloneValue(godot.secondary_missions ?? {}), mm: cloneValue(godot.mission_manager ?? {}), players, unitFlags });
  }
  return out;
}

export interface RecordedMissions {
  port: Partial<CommandMissionsPort>;
  /**
   * The AI's when-drawn answers (AIPlayer._on_secondary_requires_interaction,
   * Phase 4) taken from Godot's recorded card at the target hash point, applied
   * through the real resolve_* calls.
   */
  responder: SecondaryInteractionResponder;
  /**
   * The same recorded answers as an engine Decider (ctx.decider, the AI4 AiDecider's
   * interface): {kind:'marked_for_death'|'tempting_target'|'beacon', ...} or {kind:'none'}.
   * The draw calls it inside the draw (src/missions/secondary/deck.ts answerInteraction).
   */
  decider: Decider;
  /** SegmentOptions with the cursor-moving atHashPoint and a ctxFor that wires the stand-in (`answers`: 'responder' | 'decider'). */
  options(base?: SegmentOptions, answers?: 'responder' | 'decider'): SegmentOptions;
  /** A full engine-mode replay (replay()): the context and the cursor-moving atHashPoint. */
  replayOptions(base?: Pick<ReplayOptions, 'beforeAction' | 'atHashPoint'>): ReplayOptions;
  /** Calls made, in order (diagnostics). */
  calls: string[];
}

/**
 * scope 'none' (default): no 2.10 stand-in at all — the Command phase runs Y1's
 * real ports (src/missions/secondary, src/missions/primary); only the AI's
 * when-drawn answers (Phase 4) come from the recording (`responder`).
 * scope 'primary': stand in for MissionManager's 11e primary half only
 * (the diagnostic set-up used before the primary half shipped).
 * scope 'all': stand in for both (no 2.10 code at all).
 */
export function recordedMissions(source: ReplaySource, scope: 'none' | 'primary' | 'all' = 'none'): RecordedMissions {
  const snaps = snapshots(source);
  let cursor = 0;
  const calls: string[] = [];
  const target = (): Snap => snaps[Math.min(cursor, snaps.length - 1)];
  const ps = (state: State, player: number): Dict => state.secondary_missions?.player_state?.[String(player)] ?? {};

  /** Copy Godot's 2.10-owned manager state at the target hash point. */
  const copy = (state: State, tx: Tx, withVp: boolean): void => {
    const t = target();
    const changes: Change[] = [];
    if (scope === 'all' && JSON.stringify(state.secondary_missions ?? null) !== JSON.stringify(t.sm)) changes.push({ op: 'set', path: 'secondary_missions', value: cloneValue(t.sm) });
    for (const k of Object.keys(t.mm)) {
      if (MISSION_CORE_KEYS.has(k)) continue;
      if (JSON.stringify(state.mission_manager?.[k] ?? null) !== JSON.stringify(t.mm[k])) changes.push({ op: 'set', path: `mission_manager.${k}`, value: cloneValue(t.mm[k]) });
    }
    for (const uid of scope === 'all' ? Object.keys(state.units ?? {}) : []) {
      const f = state.units[uid]?.flags;
      for (const k of SM_UNIT_FLAGS) {
        const want = t.unitFlags[uid]?.[k];
        const has = isDict(f) && Object.prototype.hasOwnProperty.call(f, k);
        if (want === undefined && has) changes.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
        else if (want !== undefined && (!has || f[k] !== want)) changes.push({ op: 'set', path: `units.${uid}.flags.${k}`, value: want });
      }
    }
    if (withVp) {
      for (const p of ['1', '2']) for (const f of Object.keys(t.players[p])) if (state.players?.[p]?.[f] !== t.players[p][f]) changes.push({ op: 'set', path: `players.${p}.${f}`, value: t.players[p][f] });
    }
    tx.apply('mid_action', changes);
  };
  const mutator = (name: string, withVp = false) => (_ctx: EngineContext, state: State, tx: Tx): void => {
    calls.push(name);
    copy(state, tx, withVp);
  };

  const primary: Partial<CommandMissionsPort> = {
    on_turn_start_11e: mutator('on_turn_start_11e'),
    score_primary_objectives: mutator('score_primary_objectives', true),
    get_pending_condemn_choice_11e: (_c, state, p) => {
      const st = state.mission_manager?.primary_state_11e?.[String(p)];
      return isDict(st) && st.condemn_prompt_pending ? { pending: true } : {};
    },
    get_pending_relic_setup_11e: () => ({}),
    dismiss_condemn_prompt_11e: (ctx, state, tx) => {
      calls.push('dismiss_condemn_prompt_11e');
      copy(state, tx, false);
      return {};
    },
  };
  const secondary: Partial<CommandMissionsPort> = {
    is_initialized: (_c, state, p) => !!ps(state, p).initialized,
    is_fixed_mode: (_c, state, p) => String(ps(state, p).mode ?? 'tactical') === 'fixed',
    get_active_missions: (_c, state, p) => cloneValue((ps(state, p).active ?? []) as Dict[]),
    get_deck_size: (_c, state, p) => ((ps(state, p).deck ?? []) as unknown[]).length,
    setup_tactical_deck: mutator('setup_tactical_deck'),
    on_turn_start: mutator('on_turn_start'),
    draw_missions_to_hand: (ctx, state, tx, p) => {
      calls.push('draw_missions_to_hand');
      const before = new Set(((ps(state, p).active ?? []) as Dict[]).map((m) => String(m.id)));
      copy(state, tx, false);
      return cloneValue(((ps(state, p).active ?? []) as Dict[]).filter((m) => !before.has(String(m.id))));
    },
    replace_drawn_mission: (_ctx, state, tx, p, idx) => {
      calls.push('replace_drawn_mission');
      const old = ((ps(state, p).active ?? []) as Dict[])[idx];
      const before = new Set(((ps(state, p).active ?? []) as Dict[]).map((m) => String(m.id)));
      copy(state, tx, false);
      const drawn = ((ps(state, p).active ?? []) as Dict[]).filter((m) => !before.has(String(m.id)));
      return { success: true, replaced: old?.name ?? '?', replaced_id: old?.id ?? '', drawn: drawn[0]?.name ?? 'none (deck depleted)', drawn_mission: drawn[0] ?? {} };
    },
  };
  const responder: SecondaryInteractionResponder = (ctx, state, tx, drawer, mission) => {
    const id = String(mission.id ?? '');
    calls.push(`respond:${id}`);
    const rec = ((target().sm.player_state?.[String(drawer)]?.active ?? []) as Dict[]).find((m) => String(m.id) === id);
    if (rec === undefined || rec.pending_interaction) return; // Godot left it pending (a human seat answers)
    const md = isDict(rec.mission_data) ? rec.mission_data : {};
    const port = commandMissionsOf(ctx);
    if (id === 'beacon') port.resolve_beacon_unit(ctx, state, tx, drawer, String(md.beacon_unit_id ?? ''));
    else if (id === 'a_tempting_target') port.resolve_tempting_target(ctx, state, tx, drawer, String(md.tempting_target_id ?? ''));
    else if (id === 'marked_for_death') port.resolve_marked_for_death(ctx, state, tx, drawer, cloneValue((md.alpha_targets ?? []) as unknown[]), String(md.gamma_target ?? ''));
    else throw new Error(`recorded responder: unknown interaction card ${id}`);
  };
  const decider: Decider = {
    decide(_state: State, req: DecisionRequest): unknown {
      if (req.kind !== 'secondary_interaction') throw new Error(`recorded decider: unexpected kind ${req.kind}`);
      const id = String((req.data as Dict).mission_id ?? '');
      calls.push(`decide:${id}`);
      const rec = ((target().sm.player_state?.[String(req.player)]?.active ?? []) as Dict[]).find((m) => String(m.id) === id);
      if (rec === undefined || rec.pending_interaction) return { kind: 'none' };
      const md = isDict(rec.mission_data) ? rec.mission_data : {};
      if (id === 'beacon') return { kind: 'beacon', unit_id: String(md.beacon_unit_id ?? '') };
      if (id === 'a_tempting_target') return { kind: 'tempting_target', objective_id: String(md.tempting_target_id ?? '') };
      if (id === 'marked_for_death') return { kind: 'marked_for_death', alpha_targets: cloneValue((md.alpha_targets ?? []) as unknown[]), gamma_target: String(md.gamma_target ?? '') };
      throw new Error(`recorded decider: unknown interaction card ${id}`);
    },
  };
  const port: Partial<CommandMissionsPort> = scope === 'all' ? { ...secondary, ...primary } : scope === 'primary' ? primary : {};

  return {
    port,
    responder,
    decider,
    calls,
    replayOptions(base: Pick<ReplayOptions, 'beforeAction' | 'atHashPoint'> = {}): ReplayOptions {
      cursor = 0;
      const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: source.rng.counter }) : new SeedSource();
      const ctx = engineContextFor(source, { seeds, services: { CommandMissions: port, SecondaryInteractionResponder: responder } });
      if (source.rng && source.hasRecordedDiffs) primeSecondaryRng(ctx, source, 0, source.rng.testModeSeed);
      return {
        mode: 'engine',
        ctx,
        beforeAction: base.beforeAction,
        atHashPoint: (state: State, step: ReplayStep) => {
          base.atHashPoint?.(state, step);
          cursor = step.step + 1;
        },
      };
    },
    options(base: SegmentOptions = {}, answers: 'responder' | 'decider' = 'responder'): SegmentOptions {
      return {
        ...base,
        ctxFor: (src: ReplaySource, entry: SegmentEntry) => {
          cursor = entry.enterStep;
          // segments.ts segmentContext: seed counter, AI window decisions from the entry, secondary deck stream.
          if (answers === 'decider') return segmentContext(src, entry, { services: { CommandMissions: port }, decider });
          return segmentContext(src, entry, { services: { CommandMissions: port, SecondaryInteractionResponder: responder } });
        },
        atHashPoint: (state: State, step: ReplayStep) => {
          base.atHashPoint?.(state, step);
          cursor = step.step + 1;
        },
      };
    },
  };
}
