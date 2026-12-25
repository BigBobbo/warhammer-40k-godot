// Writes demo/public/states.json (served by Vite, fetched at run time so the
// typecheck never needs it): the cf_g01 scenarios of test/scenarios.ts
// (engine states at recorded hash points + their game log), for the Vite demo
// and the e2e screenshots. `npm run demo:states -w @w40k/ui-kit`.
// Then the codex prompt scenarios of test/codex-scenarios.ts (g28, Space Wolves vs
// Adeptus Custodes; `game: 'g28'`) and Sweeping Advance (g68) for scripts/e2e-codex.ts, and the Space Marines ones of
// test/codex-astartes-scenarios.ts (g25 + the sm11e_m4c_formations save) for scripts/e2e-astartes.ts.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { scenarios } from '../test/scenarios.ts';
import { bastionScenario, codexScenarios, phaseEndScenario, sweepingAdvanceScenario } from '../test/codex-scenarios.ts';
import { recordedPoints } from '../test/fixture.ts';
import { G28, recordedStates } from '../test/codex-scenarios.ts';
import { astartesScenarios } from '../test/codex-astartes-scenarios.ts';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { Phase, parseGodotJson } from '@w40k/engine/state';
import { pendingRequests } from '../src/prompt.ts';
import { phaseActions } from '../src/phase-bar.ts';
import { loadSource } from '../test/fixture.ts';
import { ScenarioRun, SCENARIO_FIXTURES_DIR } from '@w40k/engine/testing/scenarios';

// A loosely typed Godot dict (the golden's JSON).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = any;
const dir = fileURLToPath(new URL('../demo/public/', import.meta.url));
mkdirSync(dir, { recursive: true });
const { scenarios: list } = scenarios();
const out = [
  ...list.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log })),
  // Declare Battle Formations (forms.ts formationsRequest): R1's g70 recorded start (Orks Blitz Brigade, 3 Battlewagons, P1 first).
  ((): { id: string; title: string; step: number; viewer: number; selectedUnitId: null; state: unknown; log: unknown[]; game: string } => {
    const src = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz', import.meta.url)));
    return { id: 'formations', title: 'Declare Battle Formations — Orks Blitz Brigade (g70)', step: 0, viewer: 1, selectedUnitId: null, state: src.initialState, log: [], game: 'g70' };
  })(),
  // Burden of Trust guards (missions.ts GuardDialog): the first recorded cf_g01 state whose first prompt it is.
  ((): { id: string; title: string; step: number; viewer: number; selectedUnitId: null; state: unknown; log: unknown[] } => {
    const { source, points } = recordedPoints();
    const ctx = engineContextFor(source);
    const p = points.find((x) => pendingRequests(ctx, x.state)[0]?.dialog === 'GuardDialog');
    if (p === undefined) throw new Error('cf_g01: no recorded state with the Burden of Trust guard prompt first');
    return { id: 'guards', title: 'Command — Burden of Trust guards', step: p.step, viewer: Number(p.state.meta.active_player), selectedUnitId: null, state: p.state, log: p.log };
  })(),
  // The recording's final state (meta.game_ended): the game-over dialog (game-over.ts, e2e-panels).
  ((): { id: string; title: string; step: number; viewer: number; selectedUnitId: null; state: unknown; log: unknown[] } => {
    const { points } = recordedPoints();
    const last = points[points.length - 1];
    return { id: 'game_over', title: 'Game over — cf_g01 final state', step: last.step, viewer: 1, selectedUnitId: null, state: last.state, log: [] };
  })(),
  // Mathhammer (mathhammer.ts): g28's recorded state before the first SHOOT — attacker selected, its target in `target`.
  ((): Record<string, unknown> => {
    const { source, states } = recordedStates(G28);
    const i = source.steps.findIndex((s) => s.kind === 'action' && s.action?.type === 'SHOOT' && Array.isArray((s.action as unknown as { payload?: { assignments?: unknown } }).payload?.assignments));
    const a = source.steps[i].action as unknown as { actor_unit_id: string; player: number; payload: { assignments: Array<{ target_unit_id: string }> } };
    return { id: 'mathhammer', title: 'Mathhammer — g28 first shot', step: i - 1, viewer: a.player, selectedUnitId: a.actor_unit_id, target: a.payload.assignments[0].target_unit_id, state: states[i - 1], log: [], game: 'g28' };
  })(),
  ...codexScenarios().scenarios.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g28' })),
  // Space Marines (Z5): g25 windows and the sm11e_m4c_formations save, for scripts/e2e-astartes.ts.
  ...astartesScenarios().scenarios.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: s.id === 'sm_formations' ? 'sm11e_m4c_formations' : 'g25' })),
  // The Custodes phase_end window (g68): END_SHOOTING held for a human seat on SUPERHUMAN FOCUS.
  ((): Record<string, unknown> => {
    const s = phaseEndScenario().scenario;
    return { id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g68' };
  })(),
  // IMPENETRABLE BASTION (g68 + Emperor's Chosen): END_MOVEMENT held on the faction_ac_* card with its objective picks.
  ((): Record<string, unknown> => {
    const s = bastionScenario().scenario;
    return { id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g68' };
  })(),
  // Sweeping Advance (Custodes vs Orks, R1's g68): the engine's FIGHT state at the offer point.
  ((): Record<string, unknown> => {
    const s = sweepingAdvanceScenario().scenario;
    return { id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g68' };
  })(),
  // A reload during the Waaagh! free advance re-roll (g03, human seat): the state right after BEGIN_ADVANCE paused
  // (phase_state.movement._awaiting_reroll_decision), as a client gets it back from the room; the prompt comes from the state.
  ((): Record<string, unknown> => {
    const source = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url)));
    const hum = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const caps = new Map<number, unknown>();
    replaySegments(source, Phase.MOVEMENT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st)) });
    for (const [k, s0] of [...caps].sort((x, y) => x[0] - y[0])) {
      const a = source.steps[k + 1]?.action;
      if (a?.type !== 'BEGIN_ADVANCE') continue;
      const st = cloneValue(s0) as { phase_state: { movement: { _reroll_pending_data?: { free_ability?: string } } }; meta: { active_player: number } };
      if (!dispatch(hum, st as never, a).success || st.phase_state.movement._reroll_pending_data?.free_ability !== 'Waaagh!') continue;
      return { id: 'advance_reroll', title: 'Movement — reload during the Waaagh! free advance re-roll (g03)', step: k + 1, viewer: Number(st.meta.active_player), selectedUnitId: String(a.actor_unit_id), state: st, log: [], game: 'g03' };
    }
    throw new Error('g03: no BEGIN_ADVANCE paused on the Waaagh! free re-roll');
  })(),
  // READIED BRAWLERS (Orks 11e): Godot's own MovementPhase pause on ork11e_orks_active (Z1's golden, human case): the
  // board before the follow-up, the Movement members the engine enters with, Godot's pause members on top.
  ((): Record<string, unknown> => {
    const g = parseGodotJson(gunzipSync(readFileSync(fileURLToPath(new URL('../../engine/test/fixtures/godot-readied-brawlers.json.gz', import.meta.url)))).toString('utf8')) as { cases: Array<Record<string, Rec>> };
    const c = g.cases.find((x) => x.kind === 'human')!;
    const s = cloneValue(c.state) as Rec;
    s.meta.phase = Phase.MOVEMENT;
    const hum = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const entered = cloneValue(s) as Rec;
    startPhase(hum, entered as never);
    s.phase_state = { base: { _window_followup_pending: c.members._window_followup_pending }, movement: { ...entered.phase_state.movement, _ork11e_assault_disembark: cloneValue(c.members._ork11e_assault_disembark) } };
    return { id: 'readied_brawlers', title: 'Movement — READIED BRAWLERS assault disembark (Godot pause, ork11e_orks_active)', step: 0, viewer: Number(c.player), selectedUnitId: null, state: s, log: [], game: 'ork11e_orks_active' };
  })(),
  // Z4-2: Godot's AI shoots at a human Custodes defender (g68 step 167); the defender's seat gets only the state
  // (hot-seat handoff) — the reactive StratagemDialog with IN AURAMITE CLAD comes from the pending decision.
  ((): Record<string, unknown> => {
    const g68 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz', import.meta.url)));
    const k = 167;
    const a = g68.steps[k].action!;
    const def = Number(a.player) === 1 ? 2 : 1;
    const g = cloneValue(g68.initialState) as Rec;
    for (let i = 0; i < k; i++) {
      for (const b of g68.steps[i].batches ?? []) applyStateChanges(g, b.changes);
      if (g68.steps[i].residual?.length) applyStrictOps(g, g68.steps[i].residual!);
    }
    const ctx = engineContextFor(g68, { seats: { isAi: (p: number) => p !== def, networked: false }, seeds: new SeedSource({ testModeSeed: g68.rng?.testModeSeed, counter: g68.steps[k - 1].rngCounterAfter ?? 0 }) });
    if (!dispatch(ctx, g, a).success || g.phase_state?.shooting?.awaiting_reactive_stratagem !== true) throw new Error('g68 step 167: no reactive pause');
    return { id: 'reactive_custodes', title: "Shooting — the Custodes defender's reactive stratagem after a hot-seat handoff (g68)", step: k, viewer: def, selectedUnitId: null, state: g, log: [], game: 'g68' };
  })(),
  // Rapid Ingress (g25): P1 ends its Movement phase; MovementPhase waits on Player 2 (human) — the RapidIngressDialog
  // on P2's seat comes from the pending state (Z1's hot-seat deadlock).
  ((): Record<string, unknown> => {
    const g25 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.json.gz', import.meta.url)));
    const k = g25.steps.findIndex((st) => st.action?.type === 'USE_RAPID_INGRESS');
    const reacting = Number(g25.steps[k].action!.player);
    const s = cloneValue(g25.initialState) as Rec;
    for (let i = 0; i < k - 1; i++) {
      for (const b of g25.steps[i].batches ?? []) applyStateChanges(s, b.changes);
      if (g25.steps[i].residual?.length) applyStrictOps(s, g25.steps[i].residual!);
    }
    const hum = engineContextFor(g25, { windowDecider: null, seats: { isAi: (p: number) => p !== reacting, networked: false } });
    if (!dispatch(hum, s, g25.steps[k - 1].action!).success || s.phase_state?.movement?._awaiting_rapid_ingress !== true) throw new Error('g25: no Rapid Ingress pause');
    return { id: 'rapid_ingress', title: "Movement — the opponent's Rapid Ingress at the end of P1's Movement phase (g25)", step: k - 1, viewer: reacting, selectedUnitId: null, state: s, log: [], game: 'g25' };
  })(),
  // Z4-12: a cf_g01 fight with human seats — FightPhase waits on the DEFENDER's melee saves; their seat gets the
  // Roll saves prompt from the state (hot-seat handoff).
  ((): Record<string, unknown> => {
    const source = loadSource();
    const hum = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const caps = new Map<number, Rec>();
    replaySegments(source, Phase.FIGHT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st)) });
    const fight = hum.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof hum, st: Rec): Rec[] };
    for (let k = 1; k < source.steps.length; k++) {
      const rec = source.steps[k].action;
      if (rec?.type !== 'ROLL_DICE' || !caps.has(k - 1)) continue;
      const s = cloneValue(caps.get(k - 1)) as Rec;
      if (!dispatch(hum, s, rec).success) continue;
      for (let g = 0; g < 10 && s.phase_state.fight.awaiting_melee_saves !== true; g++) {
        const next = fight.availableActions(hum, s).find((a) => ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].includes(String(a.type)));
        if (next === undefined || !dispatch(hum, s, { ...next, player: Number(next.player ?? rec.player) } as never).success) break;
      }
      if (s.phase_state.fight.awaiting_melee_saves !== true) continue;
      const target = String(s.phase_state.fight.pending_melee_save_data[0].target_unit_id);
      return { id: 'melee_saves', title: "Fight — the defender's melee saves after a hot-seat handoff (cf_g01)", step: k, viewer: Number(s.units[target].owner), selectedUnitId: null, state: s, log: [] };
    }
    throw new Error('cf_g01: no melee saves pause');
  })(),
  // The Stratagem panel's Use (Main._on_stratagem_panel_use_requested): Godot scenario ork11e_dread_power run through
  // the engine scenario harness to its StratagemPanelButton click (Dread Mob, P1's Movement phase).
  (() => {
    const all = JSON.parse(readFileSync(`${SCENARIO_FIXTURES_DIR}converted.json`, 'utf8')) as Array<{ id: string; options: object; steps: unknown[] }>;
    const c = all.find((x) => x.id === 'ork11e_dread_power')!;
    const run = new ScenarioRun({ id: c.id, ...c.options, steps: [] } as never, null);
    // The scenario's steps up to its Stratagem panel (the first s_panel_* step: the panel is this page's
    // to drive). The harness now converts the scenario whole (the panel steps included), so stop there
    // instead of running every step: s_panel_use needs the ui-kit panel model injected (run-all does that).
    for (const st of c.steps as Array<{ act?: unknown }>) {
      if (String(st.act ?? '').startsWith('s_panel_')) break;
      if (run.step(st as never).status !== 'pass') throw new Error('ork11e_dread_power: prefix step failed');
    }
    const s = run.state as Rec;
    return { id: 's_panel', title: 'Movement — DREAD POWER from the Stratagem panel (Godot scenario ork11e_dread_power)', step: 0, viewer: Number(s.meta.active_player), selectedUnitId: null, state: s, log: [], game: 'ork11e_dread_power' };
  })(),
  // Online Fight (Y6 / Z3 online stall): cf_g01's first Fight state where the engine offers the NON-active player's
  // END_PILE_IN / END_CONSOLIDATION; networked seats — the phase bar's End belongs to that player's screen only.
  ((): Record<string, unknown> => {
    const source = loadSource();
    const net = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: true } });
    let found: Rec | null = null;
    let endPlayer = 0;
    replaySegments(source, Phase.FIGHT, {
      assistUnportedEntry: true,
      atHashPoint: (st) => {
        if (found !== null) return;
        const end = phaseActions(net, st as never).find((a) => /^END_(PILE_IN|CONSOLIDATION)$/.test(String(a.type)) && Number(a.player) !== Number(st.meta.active_player));
        if (end !== undefined) {
          found = cloneValue(st);
          endPlayer = Number(end.player);
        }
      },
    });
    if (found === null) throw new Error('cf_g01: no Fight state with the other player\'s END_PILE_IN');
    return { id: 'online_pile_in', title: "Fight online — the other player's pile-in half (cf_g01, networked seats)", step: 0, viewer: endPlayer, selectedUnitId: null, state: found, log: [], networked: true };
  })(),
  // TANK SHOCK (g39, human seats): the Charge phase waits on the TankShockDialog; using it raises Godot's
  // TankShockResultDialog from the phase's tank_shock_result signal (Z2 sweep row 50).
  ((): Record<string, unknown> => {
    const g39 = loadSource(fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g39_ovw_priority_assets_vs_reconnaissance_3_4039.json.gz', import.meta.url)));
    const hum = engineContextFor(g39, { windowDecider: null, seats: { isAi: () => false, networked: false } });
    const caps = new Map<number, Rec>();
    replaySegments(g39, Phase.CHARGE, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st)) });
    const k = g39.steps.findIndex((st, i) => st.action?.type === 'USE_TANK_SHOCK' && caps.has(i - 1));
    const s = caps.get(k - 1)!;
    if (!pendingRequests(hum, s as never).some((r) => r.dialog === 'TankShockDialog')) throw new Error('g39: no Tank Shock prompt');
    return { id: 'tank_shock', title: 'Charge — TANK SHOCK and its result card (g39)', step: k - 1, viewer: Number(g39.steps[k].action!.player ?? s.meta.active_player), selectedUnitId: null, state: s, log: [], game: 'g39' };
  })(),
];
writeFileSync(`${dir}states.json`, JSON.stringify(out));
process.stdout.write(`wrote ${out.length} scenarios to ${dir}states.json\n`);
