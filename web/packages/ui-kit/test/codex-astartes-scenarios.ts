// Codex: Space Marines prompt scenarios (session Z5), as test/codex-scenarios.ts
// does for g28:
//   - the recorded Space Marines (P1) vs Space Wolves (P2) game g25 (R1,
//     engine/test/fixtures/replay-astartes): the recording's own state at a
//     phase change, then that phase's END_* offer dispatched in the ENGINE for
//     HUMAN seats (no AI window decider), so the window the AI answered in
//     Godot stays open for the player:
//       sm_strategic_acumen  END_COMMAND -> command_phase_main: STRATEGIC ACUMEN,
//                            a variant-only ability card (one button per doctrine)
//       sm_teleport_homer    a phase_start window with TELEPORT HOMER: a plain use
//                            whose secondary pick is an objective
//       sm_force_dome        a phase_start window with FORCE DOME (plain use)
//   - the Godot test fixture sm11e_m4c_formations (40k/tests/saves): Declare
//     Battle Formations with THUNDERHAWK INSERTION / CEREBREX LOGIC ENGINE rows:
//       sm_formations
// Scenarios are FOUND by what the engine offers, not pinned to step numbers.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { loadSave, Phase, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { formationsRequest } from '../src/forms.ts';
import { phaseActions } from '../src/phase-bar.ts';
import { windowRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';
import type { Scenario } from './scenarios.ts';

export const G25 = fileURLToPath(new URL('../../engine/test/fixtures/replay-astartes/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.json.gz', import.meta.url));
export const FORMATIONS_FIXTURE = 'sm11e_m4c_formations';

export interface AstartesScenarios {
  source: ReplaySource;
  /** The engine with both seats human (no window decider): what a player is asked. */
  human: EngineContext;
  scenarios: Scenario[];
}

let cache: AstartesScenarios | null = null;

/** A Godot test save (40k/tests/saves/<name>.w40ksave) in the engine's canonical (sanitized) form. */
export function loadGodotSave(name: string): State {
  const bytes = readFileSync(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url));
  const r = loadSave(bytes, { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`save ${name}: ${JSON.stringify(r)}`);
  return sanitizeForJson(r.state) as State;
}

/** The engine context the demo builds for a state alone (demo/main.ts), both seats human. */
export function humanContextFor(state: State): EngineContext {
  return engineContextFor({ initialState: state } as never, { windowDecider: null, seats: { isAi: () => false, networked: false } });
}

function smOffered(st: State, sid: RegExp): boolean {
  const w = windowRequest(st);
  return w !== null && w.options.some((o) => sid.test(String(o.action.stratagem_id ?? '')));
}

export function astartesScenarios(): AstartesScenarios {
  if (cache !== null) return cache;
  const source = loadSource(G25);
  const human = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const states: State[] = [];
  const state = cloneValue(source.initialState) as State;
  for (const s of source.steps) {
    for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
    if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
    states.push(cloneValue(state) as State);
  }
  const mk = (id: string, title: string, step: number, st: State, viewer: number): Scenario => ({ id, title, step, viewer, selectedUnitId: null, state: st, log: [] });
  /** The first recorded phase change whose END_* offer, dispatched for a human, opens a window with `sid`. */
  const atPhaseEnd = (sid: RegExp): [number, State] | null => {
    for (let i = 0; i + 1 < states.length; i++) {
      if (source.steps[i + 1]?.kind !== 'phase') continue;
      const st = cloneValue(states[i]) as State;
      const end = phaseActions(human, st).find((a) => String(a.type ?? '').startsWith('END_'));
      if (end === undefined) continue;
      if (dispatch(human, st as never, end as never).success && smOffered(st, sid)) return [i, st];
    }
    return null;
  };
  const list: Scenario[] = [];
  for (const [id, title, sid] of [
    ['sm_strategic_acumen', 'Space Marines — Strategic Acumen (Command phase)', /^sm11e_ab_a_strategic_acumen$/],
    ['sm_teleport_homer', 'Space Marines — Teleport Homer (phase start)', /^sm11e_ab_[ab]_teleport_homer$/],
    ['sm_force_dome', 'Space Marines — Force Dome (phase start)', /^sm11e_ab_b_force_dome$/],
  ] as const) {
    const f = atPhaseEnd(sid);
    if (f === null) throw new Error(`g25: no window with ${String(sid)}`);
    const viewer = Number((f[1].phase_state?.base?._window_pending as { player?: number } | undefined)?.player ?? 1);
    list.push(mk(id, title, f[0], f[1], viewer));
  }
  {
    const st = loadGodotSave(FORMATIONS_FIXTURE);
    if (Number(st.meta?.phase) !== Phase.FORMATIONS) throw new Error(`${FORMATIONS_FIXTURE}: not in Declare Battle Formations`);
    const player = Number(st.meta?.active_player ?? 1);
    if (!formationsRequest(humanContextFor(st), st, player)?.options.some((o) => o.action.type === 'SM11E_FORMATION_GRANT')) throw new Error(`${FORMATIONS_FIXTURE}: no SM11E_FORMATION_GRANT rows`);
    list.push(mk('sm_formations', 'Space Marines — Thunderhawk Insertion / Cerebrex (Formations)', 0, st, player));
  }
  cache = { source, human, scenarios: list };
  return cache;
}
