// Codex prompt scenarios (session Z3b) on the recorded Space Wolves (P1) vs
// Adeptus Custodes (P2) game g28 (R1, engine/test/fixtures/replay-astartes): the
// recording's own state at a step (initial state + recorded diffs, as
// test/fixture.ts does for cf_g01), then, for a window, the recorded transition
// dispatched in the ENGINE for a HUMAN seat (no AI window decider), so the window
// the AI answered in Godot stays open for the player:
//   sw_doctrines    P1 Command phase: the COMBAT DOCTRINES block (SWArmyRules11e)
//   sw_high_king    P1 END_COMMAND -> Movement phase_start: HIGH KING OF FENRIS,
//                   whose secondary pick is the unit in strategic reserves
//   cus_unleash     P2's recorded USE_UNLEASH_THE_LIONS (Lions of the Emperor): the UNLEASH THE LIONS prompt
//   cus_conservai   P2 END_COMMAND -> command_phase_main: the CONSERVAI ka'tah card
//   sw_formations   Formations (the initial state, unconfirmed): the UNIT SPLITS rows (SW11E_SPLIT_UNIT)
//   cus_calistus    P2's recorded BEGIN_* move -> unit_selected_to_move: the CALISTUS ka'tah card
//   cus_salvus      P2's recorded SHOOT -> unit_selected_to_shoot: the SALVUS ka'tah card
//   cus_rendax      P2's recorded SELECT_FIGHTER -> unit_selected_to_fight: the RENDAX ka'tah card;
//                   the fight sequencer is phase-local (not in Godot's state), so this state is the
//                   ENGINE's at the recorded hash point (FIGHT segment replay), as test/scenarios.ts does
//   sw_hi_countercharge  P1's Heroic Intervention offer at the end of a Charge phase (engine state at a
//                   CHARGE hash point) with a CHARACTER among the eligible units. ARMY-LIST EDIT (labelled):
//                   g28's Space Wolves list gains the Champions of Fenris detachment, whose Countercharge
//                   makes Heroic Intervention on an ADEPTUS ASTARTES CHARACTER unit 1 CP cheaper; no
//                   recorded SW list takes it, and no engine action changes an army list.
//   cus_phase_end   g68: the end-of-Shooting phase_end window (SUPERHUMAN FOCUS) for a human seat (phaseEndScenario)
//   cus_sweeping_advance  g68 (R1: Custodes vs Orks, the Shield-Captain on Dawneagle Jetbike): P1's
//                   SWEEPING ADVANCE offer after the Jetbike's consolidation (FightPhase awaiting_sweeping_advance;
//                   SweepingAdvanceDialog) — the ENGINE's state at the recorded hash point after action 521 (FIGHT
//                   segment replay, every action hash-exact). ASSIST (labelled): the segment's entry runs on Godot's
//                   state AFTER the entry step, which already holds the AI's fight_phase_start ka'tah picks, so the
//                   engine's ka'tah offer lacks the picked unit and the recorded decision would stop the replay
//                   (segment-entry rebuild, owner Y6/replay infra). Only for a ka'tah window, that one recorded
//                   decision is applied as recorded instead of stopping.
// Scenarios are FOUND by what the engine offers, not pinned to step numbers.

import { applyChanges, applyStateChanges, applyStrictOps, cloneValue, dispatch } from '@w40k/engine/core';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import type { EngineContext } from '@w40k/engine/core';
import { engineContextFor, replaySegments, segmentContext } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { fileURLToPath } from 'node:url';
import { formationsRequest } from '../src/forms.ts';
import { pendingRequests, windowRequest } from '../src/prompt.ts';
import type { Dict, State } from '../src/model.ts';
import { loadSource } from './fixture.ts';
import type { Scenario } from './scenarios.ts';

export const G28 = fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', import.meta.url));

export interface CodexScenarios {
  source: ReplaySource;
  /** The engine with both seats human (no window decider): what a player is asked. */
  human: EngineContext;
  scenarios: Scenario[];
}

let cache: CodexScenarios | null = null;
const recorded = new Map<string, { source: ReplaySource; states: State[] }>();

/** Custodes mirror (both seats Custodes, cf corpus): Custodes reserves arriving. */
export const G11 = fileURLToPath(new URL('../../engine/test/fixtures/replay/g11_cvc_take_and_hold_mirror_2_4011.json.gz', import.meta.url));

export const G68 = fileURLToPath(new URL('../../engine/test/fixtures/replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz', import.meta.url));

/**
 * The engine's FIGHT segment states of `path` at every recorded hash point, with the ka'tah-entry ASSIST of the header
 * (cus_sweeping_advance). `assisted` lists each recorded ka'tah decision applied past an offer difference.
 */
export function fightStatesKatahAssist(source: ReplaySource): { states: Map<number, State>; assisted: string[] } {
  const states = new Map<number, State>();
  const assisted: string[] = [];
  replaySegments(source, Phase.FIGHT, {
    assistUnportedEntry: true,
    atHashPoint: (s, step) => states.set(step.step, cloneValue(s) as State),
    ctxFor: (src, e) => {
      const ctx = segmentContext(src, e);
      const inner = ctx.windowDecider!;
      ctx.windowDecider = {
        decide(w, offers, st) {
          try {
            return inner.decide(w, offers, st);
          } catch (err) {
            const m = String((err as Error).message);
            const rec = (inner as unknown as { decisions: Array<{ decision: never }>; next: number });
            if (/the engine's offers differ|which the engine did not offer/.test(m) && /cus11e_katah_/.test(m) && rec.decisions[rec.next - 1] !== undefined) {
              assisted.push(m.slice(0, 120));
              return structuredClone(rec.decisions[rec.next - 1].decision);
            }
            throw err;
          }
        },
      };
      return ctx;
    },
  });
  return { states, assisted };
}

/**
 * ARMY-LIST EDIT (labelled; tests only): `player`'s army also takes the `detachments` (with its own kept), and its
 * faction stratagems are reloaded as StratagemManager.load_all_faction_stratagems does at game start — for rules
 * no recorded army fields (e.g. the Dread Host / Honoured Companions unit_selected_to_* stratagems).
 */
export function withDetachments(ctx: EngineContext, st: State, player: number, detachments: readonly string[]): State {
  const f = st.factions?.[String(player)] as { detachment?: string; detachments?: string[] } | undefined;
  if (f === undefined) throw new Error(`no faction for P${player}`);
  const own = Array.isArray(f.detachments) && f.detachments.length > 0 ? f.detachments : f.detachment ? [f.detachment] : [];
  f.detachments = [...own, ...detachments.filter((d) => !own.includes(d))];
  applyChanges(st as never, loadAllFactionStratagemsDiffs(ctx, st as never));
  return st;
}

let sweeping: { source: ReplaySource; human: EngineContext; scenario: Scenario; assisted: string[] } | null = null;

/** cus_sweeping_advance (see the header), with the context of its own game (g68). */
export function sweepingAdvanceScenario(): { source: ReplaySource; human: EngineContext; scenario: Scenario; assisted: string[] } {
  if (sweeping !== null) return sweeping;
  const source = loadSource(G68);
  const human = humanContext(source);
  const { states, assisted } = fightStatesKatahAssist(source);
  for (const [k, st] of [...states].sort((x, y) => x[0] - y[0])) {
    const req = pendingRequests(human, st).find((r) => r.dialog === 'SweepingAdvanceDialog');
    if (req === undefined) continue;
    sweeping = { source, human, assisted, scenario: { id: 'cus_sweeping_advance', title: 'Adeptus Custodes — Sweeping Advance (Shield-Captain on Dawneagle Jetbike)', step: k, viewer: req.player, selectedUnitId: String(req.options[0]?.action.unit_id ?? '') || null, state: cloneValue(st) as State, log: [] } };
    return sweeping;
  }
  throw new Error('g68: no Sweeping Advance offer in the FIGHT segment states');
}

let phaseEnd: { source: ReplaySource; human: EngineContext; scenario: Scenario } | null = null;

/**
 * cus_phase_end (g68, Custodes Guardians of the Throne): the engine's SHOOTING state at the hash point before a recorded
 * END_SHOOTING, dispatched for a HUMAN seat: the completion holds on the "end of any phase" window
 * (BasePhase.cus11e_open_phase_end_window) offering SUPERHUMAN FOCUS — Godot's AI answered it there.
 */
export function phaseEndScenario(): { source: ReplaySource; human: EngineContext; scenario: Scenario } {
  if (phaseEnd !== null) return phaseEnd;
  const source = loadSource(G68);
  const human = humanContext(source);
  const states = new Map<number, State>();
  replaySegments(source, Phase.SHOOTING, { atHashPoint: (s, step) => states.set(step.step, cloneValue(s) as State) });
  for (const [k, base] of [...states].sort((x, y) => x[0] - y[0])) {
    // exporter 2.1.0: the phase-completing END_SHOOTING is recorded after the phase step it caused
    const next = source.steps[k + 1]?.kind === 'phase' ? source.steps[k + 2] : source.steps[k + 1];
    if (next?.kind !== 'action' || next.action?.type !== 'END_SHOOTING') continue;
    const st = cloneValue(base) as State;
    if (!dispatch(human, st, cloneValue(next.action) as never).success) continue;
    const w = windowRequest(st);
    if (w === null || w.title.indexOf('Phase End') < 0) continue;
    phaseEnd = { source, human, scenario: { id: 'cus_phase_end', title: 'Adeptus Custodes — end of the Shooting phase (SUPERHUMAN FOCUS)', step: k, viewer: w.player, selectedUnitId: null, state: st, log: [] } };
    return phaseEnd;
  }
  throw new Error('g68: no phase_end window at a recorded END_SHOOTING');
}

let bastion: { source: ReplaySource; human: EngineContext; scenario: Scenario } | null = null;

/**
 * cus_bastion (g68 with Emperor's Chosen added to P1's detachments, as withDetachments): a recorded END_MOVEMENT
 * of P1's, dispatched for a HUMAN seat, whose "end of any phase" window offers IMPENETRABLE BASTION
 * (faction_ac_*: CustodesStratagems11e.impenetrable-bastion-emperors-chosen) on a unit controlling an objective — its
 * target carries the objective pick (targets[].secondary, kind 'objective').
 */
export function bastionScenario(): { source: ReplaySource; human: EngineContext; scenario: Scenario } {
  if (bastion !== null) return bastion;
  const source = loadSource(G68);
  const human = humanContext(source);
  const states = new Map<number, State>();
  replaySegments(source, Phase.MOVEMENT, { atHashPoint: (s, step) => states.set(step.step, cloneValue(s) as State) });
  let best: { k: number; st: State; n: number } | null = null;
  for (const [k, base] of [...states].sort((x, y) => x[0] - y[0])) {
    const next = source.steps[k + 1]?.kind === 'phase' ? source.steps[k + 2] : source.steps[k + 1];
    if (next?.kind !== 'action' || next.action?.type !== 'END_MOVEMENT' || Number(base.meta?.active_player) !== 1) continue;
    const st = withDetachments(human, cloneValue(base) as State, 1, ["Emperor's Chosen"]);
    if (!dispatch(human, st, cloneValue(next.action) as never).success) continue;
    const offers = ((st.phase_state?.base?._window_pending ?? {}) as { offers?: Dict[] }).offers ?? [];
    const card = offers.find((o) => /^faction_ac_.*bastion/.test(String(o.stratagem_id ?? '')));
    if (card === undefined) continue;
    const n = Math.max(0, ...((card.targets ?? []) as Dict[]).map((t) => ((t.secondary as Dict | undefined)?.options as unknown[] | undefined)?.length ?? 0));
    if (best === null || n > best.n) best = { k, st, n };
    if (n >= 2) break;
  }
  if (best === null) throw new Error("g68 + Emperor's Chosen: no IMPENETRABLE BASTION offer at a recorded END_MOVEMENT of P1");
  const w = windowRequest(best.st)!;
  bastion = { source, human, scenario: { id: 'cus_bastion', title: "Adeptus Custodes — end of the Movement phase (IMPENETRABLE BASTION, Emperor's Chosen)", step: best.k, viewer: w.player, selectedUnitId: null, state: best.st, log: [] } };
  return bastion;
}

/** The recording's own state after every step (initial state + recorded diffs), cached per file. */
export function recordedStates(path: string): { source: ReplaySource; states: State[] } {
  const hit = recorded.get(path);
  if (hit) return hit;
  const source = loadSource(path);
  const states: State[] = [];
  const state = cloneValue(source.initialState) as State;
  for (const s of source.steps) {
    for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
    states.push(cloneValue(state) as State);
  }
  const r = { source, states };
  recorded.set(path, r);
  return r;
}

/** The engine with both seats human (no window decider). */
export function humanContext(source: ReplaySource): EngineContext {
  return engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
}

function offered(st: State, pattern: RegExp): boolean {
  const w = windowRequest(st);
  return w !== null && w.options.some((o) => pattern.test(String(o.action.stratagem_id ?? '')));
}

export function codexScenarios(): CodexScenarios {
  if (cache !== null) return cache;
  const { source, states } = recordedStates(G28);
  const human = humanContext(source);
  const at = (i: number): State => cloneValue(states[i]) as State;
  const phaseOf = (i: number): number => Number(states[i].meta?.phase);
  const apOf = (i: number): number => Number(states[i].meta?.active_player);
  const mk = (id: string, title: string, step: number, st: State, viewer: number): Scenario => ({ id, title, step, viewer, selectedUnitId: null, state: st, log: [] });
  /** The Command phase states whose next step is the move to Movement: END_COMMAND for a human seat. */
  const endCommand = (player: number, pattern: RegExp): [number, State] | null => {
    for (let i = 0; i + 1 < states.length; i++) {
      if (phaseOf(i) !== Phase.COMMAND || apOf(i) !== player || source.steps[i + 1]?.kind !== 'phase') continue;
      const st = at(i);
      if (dispatch(human, st, { type: 'END_COMMAND', player }).success && offered(st, pattern)) return [i, st];
    }
    return null;
  };
  const list: Scenario[] = [];
  {
    const i = states.findIndex((s, k) => phaseOf(k) === Phase.COMMAND && apOf(k) === 1 && pendingRequests(human, s).some((r) => r.dialog === 'SW11eDoctrinesBox'));
    if (i < 0) throw new Error('g28: no Space Wolves Command phase with the COMBAT DOCTRINES offers');
    list.push(mk('sw_doctrines', 'Space Wolves — Combat Doctrines (Command phase)', i, at(i), 1));
  }
  {
    const f = endCommand(1, /^sw11e_ab_high_king_of_fenris$/);
    if (f === null) throw new Error('g28: no Movement phase_start window with HIGH KING OF FENRIS');
    list.push(mk('sw_high_king', 'Space Wolves — High King of Fenris (Movement phase start)', f[0], f[1], 1));
  }
  {
    // UNLEASH THE LIONS (Lions of the Emperor, Z4): the recorded state before P2's USE_UNLEASH_THE_LIONS.
    const i = source.steps.findIndex((s) => s.kind === 'action' && s.action?.type === 'USE_UNLEASH_THE_LIONS');
    if (i < 1) throw new Error('g28: no recorded USE_UNLEASH_THE_LIONS');
    const st = at(i - 1);
    if (!pendingRequests(human, st).some((r) => r.dialog === 'UnleashTheLions')) throw new Error('g28: no UNLEASH THE LIONS prompt before its recorded use');
    list.push(mk('cus_unleash', 'Adeptus Custodes — Unleash the Lions (Command phase)', i - 1, st, 2));
  }
  {
    const f = endCommand(2, /^cus11e_katah_/);
    if (f === null) throw new Error("g28: no command_phase_main window with a ka'tah card");
    list.push(mk('cus_conservai', "Adeptus Custodes — Martial Ka'tah (Command phase)", f[0], f[1], 2));
  }
  {
    // g28 was recorded from Deployment on (Formations already confirmed): its initial state, back in
    // Declare Battle Formations with neither side confirmed, is that step as Godot had it.
    const st = cloneValue(source.initialState) as State;
    st.meta.phase = Phase.FORMATIONS;
    st.meta.active_player = 1;
    st.meta.formations_p1_confirmed = false;
    st.meta.formations_p2_confirmed = false;
    if (!formationsRequest(human, st, 1)?.options.some((o) => o.action.type === 'SW11E_SPLIT_UNIT')) throw new Error('g28: no SPLIT UNIT rows in Formations');
    list.push(mk('sw_formations', 'Space Wolves — Split Unit (Formations)', 0, st, 1));
  }
  /** The first recorded P2 action matching `type` whose dispatch (human seat) opens a window with a `card` offer. */
  const reopened = (id: string, title: string, type: RegExp, card: RegExp, pool: ReadonlyMap<number, State>): void => {
    for (const [k, base] of pool) {
      const a = source.steps[k + 1]?.action;
      if (source.steps[k + 1]?.kind !== 'action' || a === undefined || Number(a.player) !== 2 || !type.test(String(a.type))) continue;
      const st = cloneValue(base) as State;
      if (!dispatch(human, st, a).success || !offered(st, card)) continue;
      list.push({ ...mk(id, title, k, st, 2), selectedUnitId: String(a.actor_unit_id ?? a.unit_id ?? '') || null });
      return;
    }
    throw new Error(`g28: no ${id} window`);
  };
  const recordedPool = new Map<number, State>(states.map((st, k) => [k, st] as [number, State]));
  reopened('cus_calistus', "Adeptus Custodes — CALISTUS ka'tah (unit selected to move)", /^BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)$/, /^cus11e_katah_calistus$/, recordedPool);
  reopened('cus_salvus', "Adeptus Custodes — SALVUS ka'tah (unit selected to shoot)", /^SHOOT$/, /^cus11e_katah_salvus$/, recordedPool);
  const fight = new Map<number, State>();
  replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (s, step) => fight.set(step.step, cloneValue(s) as State) });
  reopened('cus_rendax', "Adeptus Custodes — RENDAX ka'tah (unit selected to fight)", /^SELECT_FIGHTER$/, /^cus11e_katah_rendax$/, new Map([...fight].sort((x, y) => x[0] - y[0])));
  {
    const charge = new Map<number, State>();
    replaySegments(source, Phase.CHARGE, { assistUnportedEntry: true, atHashPoint: (s, step) => charge.set(step.step, cloneValue(s) as State) });
    let found: [number, State] | null = null;
    for (const [k, base] of [...charge].sort((x, y) => x[0] - y[0])) {
      const st = cloneValue(base) as State;
      const f = st.factions?.['1'];
      if (!Array.isArray(f?.detachments)) continue;
      f.detachments.push('Champions of Fenris'); // ARMY-LIST EDIT (see the header)
      const hi = pendingRequests(human, st).find((r) => r.dialog === 'HeroicInterventionDialog' && r.player === 1);
      if (hi?.options.some((o) => / \(0 CP\)$/.test(o.label))) {
        found = [k, st];
        break;
      }
    }
    if (found === null) throw new Error('g28: no Space Wolves Heroic Intervention offer with a Countercharge discount');
    list.push(mk('sw_hi_countercharge', 'Space Wolves — Heroic Intervention with Countercharge (Champions of Fenris)', found[0], found[1], 1));
  }
  cache = { source, human, scenarios: list };
  return cache;
}
