// The 1 CP swap of a secondary card (SECONDARY-SWAP). Warhammer Event Companion, Select Secondary Missions: "(Once per
// battle) At the end of your Command phase, you can spend 1CP to discard one of your active Secondary Mission cards and
// draw one new Secondary Mission card." (read 2026-12-31).

import type { EngineContext, State } from '../../core/registry.ts';
import { godotDefect } from '../../engine/defects.ts';
import { secondarySwapRound } from '../../missions/secondary/index.ts';
import { dictOf, get } from '../../missions/util.ts';
import { currentPlayer } from '../base.ts';
import { L } from './local.ts';
import { commandMissionsOf } from './missions-port.ts';
import { battleRoundOf } from './queries.ts';

/** Why this player may not swap a card now ('' = they may). `testsDone`: as if the battle-shock tests were taken. */
export function secondarySwapRefusal(ctx: EngineContext, state: State, player: number, testsDone = false): string {
  const missions = commandMissionsOf(ctx);
  if (!missions.is_initialized(ctx, state, player)) return 'Secondary missions not initialized';
  if (missions.is_fixed_mode(ctx, state, player)) return 'Fixed Missions cannot be swapped';
  const round = secondarySwapRound(state, player);
  if (round > 0) return `You already swapped a secondary card in round ${round}: it can be done once per battle`;
  if (missions.get_active_missions(ctx, state, player).length === 0) return 'You have no active secondary card to swap';
  if (missions.get_deck_size(ctx, state, player) === 0) return 'Deck is empty — cannot draw a replacement';
  const cp = Number(get(dictOf(get(dictOf(get(state, 'players', {})), String(player), {})), 'cp', 0));
  if (cp < 1) return `Not enough CP (need 1, have ${cp})`;
  if (!testsDone && L(state)._units_needing_test.some((u) => !L(state)._units_tested.includes(u))) return 'Take your battle-shock tests first: a secondary card is swapped at the end of your Command phase';
  return '';
}

/** The active player swapped a card in this Command phase, so the phase is at its end. */
export function secondarySwapped(ctx: EngineContext, state: State): boolean {
  // GODOT DEFECT SECONDARY-SWAP: the swap does not wait for the end of the phase
  return !godotDefect(ctx, 'SECONDARY-SWAP') && secondarySwapRound(state, currentPlayer(state)) === battleRoundOf(state);
}
