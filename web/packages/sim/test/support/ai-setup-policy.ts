// TEMPORARY (until AI4's driver lands): the setup-phase AI as a sim Policy,
// assembled from the ported @w40k/ai pieces the same way
// packages/ai/test/support/setup-oracle.ts drives them (decide() + the
// failed-deployment fallback chain). Replace with policyFromDriver(<AI4
// driver>) when it exists. Phases the AI has not ported throw
// AiNotPortedError, which ends the play-out with stop "error".
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { deploymentAvailableActions, deploymentPhase, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { fromBundle } from '@w40k/engine/replay';
import { createAiContext } from '@w40k/ai/context';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { decide } from '@w40k/ai/decide';
import { handleFailedDeployment } from '@w40k/ai/driver/deploy-fallback';
import type { Submit } from '@w40k/ai/driver/deploy-fallback';
import type { AbilityEffectsTable } from '@w40k/ai/eval/abilities';
import type { Policy } from '../../src/policy.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const at = (pkgSpecifier: string, rel: string): string => fileURLToPath(new URL(rel, import.meta.resolve(pkgSpecifier)));

let cached: { data: AiData; effects: AbilityEffectsTable } | null = null;
function aiTables(): { data: AiData; effects: AbilityEffectsTable } {
  cached ??= {
    // @w40k/ai/data -> packages/ai/src/data.ts; @w40k/engine/data -> packages/engine/src/data/index.ts
    data: aiDataFrom(JSON.parse(readFileSync(at('@w40k/ai/data', './data/generated/ai-data.json'), 'utf8'))),
    effects: JSON.parse(readFileSync(at('@w40k/engine/data', './generated/abilities-tables.json'), 'utf8')).ABILITY_EFFECTS,
  };
  return cached;
}

/** The initial state of a committed Godot replay bundle (engine test fixtures). */
export function bundleInitialState(file: string): State {
  const path = at('@w40k/engine/core', `../../test/fixtures/replay/${file}`);
  const b = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(path))));
  return fromBundle(b, file).initialState;
}

function available(ctx: EngineContext, state: State, phase: number): Obj[] {
  switch (phase) {
    case Phase.FORMATIONS: return formationsAvailableActions(ctx, state);
    case Phase.ROLL_OFF: return rollOffAvailableActions(state);
    case Phase.DEPLOYMENT: return deploymentAvailableActions(state);
    case Phase.FIRST_TURN_ROLLOFF: return firstTurnAvailableActions(state).map((a) => ({ ...a, player: Number(state.meta.active_player) }));
    // FIGHT / SCORING: the registered handler's get_available_actions (the AI fight / scoring
    // deciders need them to propose END_FIGHT / END_SCORING). COMMAND - CHARGE keep [] : with
    // their actions the AI Command decider reaches SecondaryMissionManager.is_initialized
    // (NOT-PORTED, AI side) and the Movement / Shooting / Charge deciders make a play-out
    // run for minutes.
    case Phase.FIGHT:
    case Phase.SCORING: {
      const h = ctx.registry.get(phase) as { availableActions?: (c: EngineContext, s: State) => Obj[] } | undefined;
      return h?.availableActions ? h.availableActions(ctx, state) : [];
    }
    default: return [];
  }
}

/** One seat's setup AI for one play-out. */
export function aiSetupPolicy(aiSeed: number): Policy {
  const { data, effects } = aiTables();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, aiSeed);
  return {
    id: 'ai-setup',
    decide(view) {
      const { ctx, state, player } = view;
      const phase = Number(state.meta.phase);
      // 11e Rapid Ingress (end of the opponent's Movement phase): the named player's pause is answered
      // first (declined: this policy places no reinforcements). The driver may ask either seat
      // (@w40k/sim decidingPlayer asks the named one), so the decline is sent for the named player.
      const mv = (state.phase_state?.movement ?? {}) as Obj;
      if (phase === Phase.MOVEMENT && mv._awaiting_rapid_ingress === true) return { type: 'DECLINE_RAPID_INGRESS', player: Number(mv._rapid_ingress_player) } as Action;
      const c = createAiContext({ mem, data, abilityEffects: effects, engine: ctx, state });
      const failed = mem.driver.failedDeployUnitIds;
      const acts = available(ctx, state, phase).filter((a) => !(['DEPLOY_UNIT', 'PLACE_IN_RESERVES'].includes(a.type) && failed.includes(a.unit_id)));
      const decision = decide(c, phase, structuredClone(state), acts, player) as Obj;
      decision.player = '_ai_player_override' in decision ? Number(decision._ai_player_override) : player;
      mem.driver.currentPhaseActions += 1;
      if (phase !== Phase.DEPLOYMENT || decision.type !== 'DEPLOY_UNIT') return decision as Action;
      const submit: Submit = (a) => {
        const v = deploymentPhase.validate(ctx, state, a as Action);
        return v.valid ? { success: true } : { success: false, error: (v.errors ?? []).join('; ') };
      };
      if (submit(decision).success) return decision as Action;
      return (handleFailedDeployment(c, structuredClone(state), player, decision, submit).accepted as Action | null) ?? null;
    },
  };
}
