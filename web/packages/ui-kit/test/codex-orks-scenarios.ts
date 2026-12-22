// Ork codex prompt scenarios (session Z1) on the recorded Adeptus Custodes (P1)
// vs Orks (P2, Kult of Speed) game g03 (engine/test/fixtures/replay): the
// recording's own state at a step (codex-scenarios.ts recordedStates), then,
// where a decision only opens on a transition, the recorded action dispatched in
// the ENGINE for a HUMAN seat (no AI decider), so the player is asked:
//   ork_waaagh          P2 Command phase: the WAAAGH! block (CALL DA WAAAGH!)
//   ork_throat_slittas  P2 selects (SELECT_SHOOTER) the unit of a recorded SHOOT with enemies within 9": the Throat
//                       Slittas confirmation. ARMY-LIST EDIT (labelled): that unit's datasheet gains
//                       the Kommandos' Throat Slittas ability — no recorded Ork list has Kommandos.
//   ork_banner          P2 Command phase: the PLANT DA WAAAGH! BANNER block. ARMY-LIST EDIT
//                       (labelled): a deployed Ork unit gains Plant the Waaagh! Banner (the 10e Nob
//                       with Waaagh! Banner; no recorded list, and no 11e datasheet, carries it).
//   ork_dakkastorm      P2's recorded SHOOT -> unit_selected_to_shoot: the Kult of Speed DAKKASTORM card
//                       (an Ork card without a secondary pick: the core renders it). No recorded game
//                       reaches an Ork card WITH a secondary pick (MOB MENTALITY, GROT SHIELDS, ROAR OF
//                       MORK, FLYIN' HEADBUTT: every recorded Ork list is Kult of Speed, and with Green
//                       Tide / Runt Swarm / Flyboyz swapped in no recorded transition opens their windows);
//                       those cards go through the shared secondaryOptions (codex/index.ts).
// Scenarios are FOUND by what the engine offers, not pinned to step numbers.

import { cloneValue, dispatch } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/core';
import { replaySegments } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { fileURLToPath } from 'node:url';
import { orks } from '@w40k/engine/codex';
import { pendingRequests, windowRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { humanContext, recordedStates } from './codex-scenarios.ts';
import type { Scenario } from './scenarios.ts';

export const G03 = fileURLToPath(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url));

export interface OrkScenarios {
  source: ReplaySource;
  human: EngineContext;
  scenarios: Scenario[];
}

let cache: OrkScenarios | null = null;

const ORK = 2;

/** An ARMY-LIST EDIT: the unit's datasheet gains an ability (meta.abilities). */
function grantAbility(state: State, uid: string, name: string): void {
  const meta = state.units[uid].meta;
  meta.abilities = [...(Array.isArray(meta.abilities) ? meta.abilities : []), { name, type: 'Datasheet', description: `${name} (scenario edit)` }];
}

export function orkScenarios(): OrkScenarios {
  if (cache !== null) return cache;
  const { source, states } = recordedStates(G03);
  const human = humanContext(source);
  const at = (i: number): State => cloneValue(states[i]) as State;
  const phaseOf = (i: number): number => Number(states[i].meta?.phase);
  const apOf = (i: number): number => Number(states[i].meta?.active_player);
  const mk = (id: string, title: string, step: number, st: State, selectedUnitId: string | null = null): Scenario => ({ id, title, step, viewer: ORK, selectedUnitId, state: st, log: [] });
  const list: Scenario[] = [];

  const waaagh = states.findIndex((s, k) => phaseOf(k) === Phase.COMMAND && apOf(k) === ORK && pendingRequests(human, s).some((r) => r.dialog === 'OrkWaaaghBox'));
  if (waaagh < 0) throw new Error('g03: no Ork Command phase offering CALL_WAAAGH');
  list.push(mk('ork_waaagh', 'Orks — WAAAGH! (Command phase)', waaagh, at(waaagh)));

  {
    // The shooting phase's members (throat_slittas_pending_unit, …) are phase-local, not in Godot's state:
    // these are the ENGINE's states at the recorded hash points (SHOOTING segment replay), as codex-scenarios.ts
    // does for the fight sequencer.
    const shooting = new Map<number, State>();
    replaySegments(source, Phase.SHOOTING, { assistUnportedEntry: true, atHashPoint: (s, step) => shooting.set(step.step, cloneValue(s) as State) });
    let found: Scenario | null = null;
    for (const [k, base] of [...shooting].sort((x, y) => x[0] - y[0])) {
      const a = source.steps[k + 1]?.action;
      if (found !== null || source.steps[k + 1]?.kind !== 'action' || a?.type !== 'SHOOT' || Number(base.meta?.active_player) !== ORK) continue;
      const uid = String(a.actor_unit_id ?? '');
      if (orks.orkShootingPhase.throatSlittasTargets(base, uid).length === 0) continue;
      const st = cloneValue(base) as State;
      grantAbility(st, uid, 'Throat Slittas'); // ARMY-LIST EDIT (see the header)
      // Godot's AI sends SHOOT directly; a player first selects the shooter (ShootingController -> SELECT_SHOOTER).
      if (!dispatch(human, st, { type: 'SELECT_SHOOTER', actor_unit_id: uid, player: ORK }).success) continue;
      if (pendingRequests(human, st).some((r) => r.dialog === 'OrkThroatSlittasDialog')) found = mk('ork_throat_slittas', 'Orks — Throat Slittas (unit selected to shoot)', k, st, uid);
    }
    if (found === null) throw new Error('g03: no Ork shooter with enemies within 9"');
    list.push(found);
  }

  {
    const st = at(waaagh);
    const uid = Object.keys(st.units).find((id) => Number(st.units[id].owner) === ORK && Number(st.units[id].status) === UnitStatus.DEPLOYED);
    if (uid === undefined) throw new Error('g03: no deployed Ork unit for the banner');
    grantAbility(st, uid, 'Plant the Waaagh! Banner'); // ARMY-LIST EDIT (see the header)
    if (!pendingRequests(human, st).some((r) => r.dialog === 'OrkPlantBannerBox')) throw new Error('g03: the banner edit raised no PLANT DA WAAAGH! BANNER block');
    list.push(mk('ork_banner', 'Orks — Plant da Waaagh! Banner (Command phase)', waaagh, st));
  }

  {
    // A recorded SHOOT by P2 dispatched for a human seat: the unit_selected_to_shoot window with the
    // Kult of Speed DAKKASTORM card (an Ork card without a secondary pick: the core's card stays).
    let found: Scenario | null = null;
    for (let k = 0; k + 1 < states.length && found === null; k++) {
      const a = source.steps[k + 1]?.action;
      if (source.steps[k + 1]?.kind !== 'action' || a?.type !== 'SHOOT' || apOf(k) !== ORK) continue;
      const st = at(k);
      if (!dispatch(human, st, a).success) continue;
      if (windowRequest(st)?.options.some((o) => o.action.stratagem_id === 'faction_ork_kult_of_speed_dakkastorm')) found = mk('ork_dakkastorm', 'Orks — DAKKASTORM (Kult of Speed, unit selected to shoot)', k, st, String(a.actor_unit_id ?? '') || null);
    }
    if (found === null) throw new Error('g03: no unit_selected_to_shoot window with DAKKASTORM');
    list.push(found);
  }

  cache = { source, human, scenarios: list };
  return cache;
}
