// The setup-phase AI (and the Command-phase decider) as a sim Policy,
// assembled from the ported @w40k/ai pieces the same way
// packages/ai/test/support/setup-oracle.ts drives them (decide() + the
// failed-deployment fallback chain), with AI4's engine ports and available
// actions. Whole games are AI4's AiDriver (driver mode); this policy stops
// with an error at MOVEMENT. Anything the AI has not ported throws
// AiNotPortedError / UnportedRuleError, which ends the play-out with stop "error".
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { Phase, PHASE_NAMES } from '@w40k/engine/state';
import { deploymentAvailableActions, deploymentPhase, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { installAi } from '@w40k/ai/driver/install';
import { createAiContext } from '@w40k/ai/context';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { decide } from '@w40k/ai/decide';
import { handleFailedDeployment } from '@w40k/ai/driver/deploy-fallback';
import { availableActions } from '@w40k/ai/driver/available';
import { enginePorts } from '@w40k/ai/ports/engine';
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

/**
 * AIPlayer's in-action answers on a play-out's context (AI4 installAi): the window
 * decider, the in-action decider and the Command phase's when-drawn secondary
 * responder (an AI seat's Beacon / A Tempting Target / Marked for Death card).
 */
export function withAiSeats(ctx: EngineContext, aiSeed: number): EngineContext {
  const { data, effects } = aiTables();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, aiSeed);
  return installAi(ctx, { mem, data, abilityEffects: effects, loadout: nodeLoadoutContext() });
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
    // Battle phases: PhaseManager.get_available_actions as AI4's driver answers it (NotPortedError where no phase provides one).
    default: return availableActions(ctx, state) as Obj[];
  }
}

const DRIVER_PHASES: ReadonlySet<number> = new Set([Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT, Phase.SCORING]);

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
      // Scope: the setup phases and COMMAND (decide() on the phase's real available actions).
      // From MOVEMENT on a decision is more than one action (the driver stages model moves,
      // confirms, answers windows): that is AI4's AiDriver (driver mode), not this policy.
      if (DRIVER_PHASES.has(phase)) throw new Error(`ai-setup policy: ${PHASE_NAMES[phase] ?? phase} needs the AI driver (driver mode)`);
      // The engine-backed rules / secondaries ports, as AI4's driver builds its AiContext.
      const c = createAiContext({ mem, data, abilityEffects: effects, engine: ctx, state, ports: enginePorts(ctx, state, nodeLoadoutContext()) });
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
