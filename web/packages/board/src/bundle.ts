// A recorded game's state at any action, rebuilt from the bundle's own diffs
// (initial_snapshot, then per action `_replay_diffs` + `unrecorded_diffs`, the
// phase events' `state_diffs` in between) — the exporter's replay order, so the
// result is Godot's state (the tests check it against the recorded hashes).
// Browser-safe: core diff application only (no file access, no engine context).

import { applyStateChanges } from '@w40k/engine/core';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

/** What a replay bundle carries that this module reads. */
export interface BundleLike {
  initial_snapshot: Dict;
  actions: Array<{ action?: Dict; unrecorded_diffs?: unknown[]; state_hash_after?: number; phase?: number; battle_round?: number; active_player?: number; [k: string]: unknown }>;
  phase_events?: Array<{ after_action_index: number; state_diffs?: unknown[]; phase?: number; [k: string]: unknown }>;
}

/** Number of actions in the bundle. */
export function actionCount(b: BundleLike): number {
  return b.actions.length;
}

/**
 * The state right after action `n` (1-based count of actions applied; 0 =
 * the initial snapshot), at Godot's hash point for that action: after its
 * diffs, before the phase event that followed it. A deep copy.
 */
export function stateAtAction(b: BundleLike, n: number): Dict {
  const state: Dict = structuredClone(b.initial_snapshot);
  const events = b.phase_events ?? [];
  const upto = Math.max(0, Math.min(n, b.actions.length));
  let ei = 0;
  for (let ai = 0; ai < upto; ai++) {
    // phase events recorded after the previous action (after_action_index == ai - 1)
    while (ei < events.length && Number(events[ei].after_action_index) <= ai - 1) applyStateChanges(state, (events[ei++].state_diffs ?? []) as unknown[]);
    const a = b.actions[ai];
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
  }
  if (upto === 0) while (ei < events.length && Number(events[ei].after_action_index) < 0) applyStateChanges(state, (events[ei++].state_diffs ?? []) as unknown[]);
  return state;
}

/**
 * The state action `k` (1-based) is dispatched from: everything before it,
 * including the phase events recorded after action k - 1 (a live engine
 * continues from here; stateAtAction(k - 1) stops before those events).
 */
export function stateBeforeAction(b: BundleLike, k: number): Dict {
  const upto = Math.max(1, Math.min(k, b.actions.length + 1));
  const state = stateAtAction(b, upto - 1);
  for (const e of b.phase_events ?? []) if (Number(e.after_action_index) === upto - 2) applyStateChanges(state, (e.state_diffs ?? []) as unknown[]);
  return state;
}

/** 1-based index of the first action recorded in `phase` (GameStateData.Phase int), or -1. */
export function firstActionInPhase(b: BundleLike, phase: number): number {
  return b.actions.findIndex((a) => Number(a.phase) === phase) + 1 || -1;
}

/** 1-based index of the `nth` action matching `pred` (after action `from`, 1-based), or -1. */
export function findAction(b: BundleLike, pred: (a: Dict, entry: BundleLike['actions'][number]) => boolean, nth = 1, from = 0): number {
  let k = 0;
  for (let i = Math.max(0, from); i < b.actions.length; i++) if (pred(b.actions[i].action ?? {}, b.actions[i]) && ++k === nth) return i + 1;
  return -1;
}

/**
 * The phase an action ran in: exporter 2.1.0 records a phase-completing action after the next phase's entry, with that
 * phase in `phase` and the one it ran in as `processed_in_phase` (engine replay actionPhase, R1's g28 finding).
 */
export function bundleActionPhase(e: { phase?: unknown; phase_completing?: unknown; processed_in_phase?: unknown } | undefined): number {
  if (!e) return NaN;
  return e.phase_completing === true && e.processed_in_phase !== undefined ? Number(e.processed_in_phase) : Number(e.phase);
}

/**
 * The first action (1-based) of the RECORDED phase run that contains action `k` (by `phase`: the anchors the demo and
 * the e2e use are defined on it; a 2.1.0 phase-completing action recorded after the next phase's entry belongs to
 * that run — see phaseBoundary for the phase it ran in).
 */
export function segmentStart(b: BundleLike, k: number): number {
  if (k < 1) return -1;
  let i = k - 1;
  const ph = Number(b.actions[i].phase);
  while (i > 0 && Number(b.actions[i - 1].phase) === ph) i--;
  return i + 1;
}

/**
 * A phase boundary between two consecutive actions: the recorded phase or the phase they ran in changes. Both count:
 * a 2.1.0 phase-completing action (g28 #260, g03 #427) is recorded after the next phase's entry — its recorded phase
 * starts the new phase's state, the action after it starts the new phase's play.
 */
export function phaseBoundary(prev: Parameters<typeof bundleActionPhase>[0], next: Parameters<typeof bundleActionPhase>[0]): boolean {
  return Number(prev?.phase) !== Number(next?.phase) || bundleActionPhase(prev) !== bundleActionPhase(next);
}

/**
 * Named places in a recording, found by CONTENT (action types, units, rounds), so they
 * survive re-recordings that shift action numbers (exporter 2.1.0 records the
 * phase-completing actions 2.0.0 left out). The ones the demo / tests use on cf_g01.
 */
export const ANCHORS: { [name: string]: (b: BundleLike) => number } = {
  'first-turn': (b) => findAction(b, (a) => a.type === 'CONFIRM_FIRST_TURN'),
  movement: (b) => firstActionInPhase(b, 7),
  /** The first MOVEMENT with an engaged unit (cf_g01: R2 P2, Wazdakka Gutsmek can fall back). */
  'fall-back': (b) => segmentStart(b, findAction(b, (_a, e) => Number(e.phase) === 7 && Number(e.battle_round) === 2 && Number(e.active_player) === 2)),
  shooting: (b) => segmentStart(b, findAction(b, (a) => a.type === 'SHOOT')),
  /** cf_g01: Allarus Custodians shoot the Gretchin (Godot: 7 slain). */
  'shooting-kill': (b) => segmentStart(b, findAction(b, (a) => a.type === 'SHOOT' && a.actor_unit_id === 'U_ALLARUS_CUSTODIANS_A' && (a.payload?.assignments ?? []).some((x: Dict) => x.target_unit_id === 'U_GRETCHIN_A'))),
  charge: (b) => segmentStart(b, findAction(b, (a) => a.type === 'DECLARE_CHARGE')),
  /** cf_g01 R4 P1: the END_MOVEMENT after which P2 takes Rapid Ingress (live from before it; recorded with exporter 2.1.0). */
  'rapid-ingress': (b) => findAction(b, (a) => a.type === 'USE_RAPID_INGRESS') - 1,
  /** cf_g01 R3: P1's Custodes shoot Wazdakka Gutsmek (with P2 human: SMOKESCREEN offered to P2). The SHOOT's segment start; replay to 'smokescreen-upto'. */
  smokescreen: (b) => segmentStart(b, ANCHORS['smokescreen-shoot'](b)),
  'smokescreen-upto': (b) => ANCHORS['smokescreen-shoot'](b) - 1,
  'smokescreen-shoot': (b) => findAction(b, (a, e) => a.type === 'SHOOT' && Number(e.battle_round) === 3 && Number(e.active_player) === 1 && (a.payload?.assignments ?? []).some((x: Dict) => x.target_unit_id === 'U_WAZDAKKA_GUTSMEK_A')),
  /** The first MOVEMENT with a reserves arrival (cf_g01: R2 P2, three Strategic Reserves units may arrive). */
  reserves: (b) => segmentStart(b, findAction(b, (a) => a.type === 'PLACE_REINFORCEMENT')),
  fight: (b) => segmentStart(b, findAction(b, (a) => a.type === 'PILE_IN')),
  /** The second FIGHT phase with pile-ins. */
  'fight-2': (b) => {
    const f = ANCHORS.fight(b);
    let i = f;
    while (i <= b.actions.length && Number(b.actions[i - 1].phase) === 10) i++;
    return segmentStart(b, findAction(b, (a) => a.type === 'PILE_IN', 1, i - 1));
  },
  /** The first MOVEMENT's END_MOVEMENT when recorded (exporter 2.1.0), else the first SHOOTING action: replay up to it, then END_MOVEMENT is yours. */
  'movement-end': (b) => {
    const m = firstActionInPhase(b, 7);
    let i = m;
    while (i <= b.actions.length && Number(b.actions[i - 1].phase) === 7 && b.actions[i - 1].action?.type !== 'END_MOVEMENT') i++;
    return i;
  },
  /** The first action of the first SHOOTING phase (the movement before it fully played). */
  'shooting-entry': (b) => firstActionInPhase(b, 8),
  /** Round 4's first END_FIGHT (VP on the board by then). */
  'r4-fight': (b) => findAction(b, (a, e) => a.type === 'END_FIGHT' && Number(e.battle_round) === 4),
  /** Round 3's first END_FIGHT. */
  'r3-fight': (b) => findAction(b, (a, e) => a.type === 'END_FIGHT' && Number(e.battle_round) === 3),
};

/** An action number from a URL / test value: a number, or an ANCHORS name. */
export function resolveAnchor(b: BundleLike, v: string | number): number {
  if (typeof v === 'number') return v;
  if (/^\d+$/.test(v)) return Number(v);
  const f = ANCHORS[v];
  if (!f) throw new Error(`unknown anchor ${v} (${Object.keys(ANCHORS).join(', ')})`);
  const k = f(b);
  if (k < 1) throw new Error(`anchor ${v} not found in this recording`);
  return k;
}

/** A short label for action `n` ("#n TYPE — R2 P1 MOVEMENT"). */
export function actionLabel(b: BundleLike, n: number): string {
  if (n <= 0) return '#0 initial state';
  const a = b.actions[Math.min(n, b.actions.length) - 1];
  const type = String(a.action?.type ?? '?');
  const ph = PHASE_NAMES[Number(a.phase ?? -1)] ?? '';
  return `#${n} ${type} — R${a.battle_round ?? '?'} P${a.active_player ?? '?'} ${ph}`.trim();
}

/** GameStateData.Phase names. */
export const PHASE_NAMES: { [phase: number]: string } = {
  0: 'FORMATIONS', 1: 'DEPLOYMENT', 2: 'REDEPLOYMENT', 3: 'ROLL_OFF', 4: 'SCOUT', 5: 'SCOUT_MOVES', 6: 'COMMAND', 7: 'MOVEMENT',
  8: 'SHOOTING', 9: 'CHARGE', 10: 'FIGHT', 11: 'SCORING', 12: 'MORALE', 13: 'FIRST_TURN_ROLLOFF',
};
