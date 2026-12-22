// Demo roots: the synthetic mini game (the real 40k scenario needs the
// browser-safe engine context (C1) and the AI driver (AI4) in the browser).
import { Phase } from '@w40k/engine/state';
import type { Scenario } from '@w40k/sim';
import { miniState } from '@w40k/sim/testing/mini';
import { recordGame, recordedSource, stateSource } from '../src/sources.ts';
import type { RootSource } from '../src/sources.ts';

export function demoSources(scenario: Scenario): RootSource[] {
  const game = recordGame(scenario, miniState(), 7, { '1': 'greedy', '2': 'random' }, { startPhase: true });
  return [
    stateSource('mini-r1', 'Mini game · round 1, player 1 movement', miniState({ start: 'movement' })),
    recordedSource('mini-rec', 'Mini game · recorded game (seed 7, greedy vs random)', scenario, game, new Set([Phase.MOVEMENT, Phase.SHOOTING])),
  ];
}
