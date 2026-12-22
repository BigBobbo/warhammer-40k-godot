// CommandPhase._on_phase_enter (CommandPhase.gd:57-227) as a system step:
// every write is a diff applied through the transition's Tx in Godot's order
// (Godot applied most of them in place or through PhaseManager, outside any
// action; port-inventory §2.7 row 1). The start-of-Command steps that change
// the game run once per player turn (meta.command_start_resolved, ISS
// "re-entry"): CP gain, round resets, turn-start snapshots, the secondary draw.
//
// Codex sites (Phase 3 bodies; neutral with nothing registered):
//   on_battle_round_start  OrkArmyRules11e Da Boss / CustodesKatah AQUILA
//                          COMMANDER / SWArmyRules11e TRANSHUMAN STRATEGIST
//   FactionAbilityManager.on_command_phase_start (src/abilities/faction.ts:
//                          detect abilities + detachment, Ork War Cry expiry,
//                          keyword grants)
//   on_command_phase_start CustodesKatah readied step / CustodesDetachments /
//                          SWArmyRules11e / SWDetachments11e
//   creeping_dread_units   (battle-shock identification, battle-shock.ts)

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { onCommandPhaseStart as famOnCommandPhaseStart } from '../../abilities/faction.ts';
import { onBattleRoundStart, onTurnStart } from '../../stratagems/effects.ts';
import { checkAllObjectives } from '../../missions/control.ts';
import { resetRoundKills, snapshotAliveUnits } from '../../missions/kills.ts';
import { FLAG_PSYCHIC_VEIL } from '../../effects/vocabulary.ts';
import { dictOf, get, gdStr } from '../../missions/util.ts';
import { currentPlayer } from '../base.ts';
import { identifyUnitsNeedingTests } from './battle-shock.ts';
import { withInteractionResponses } from './interactions.ts';
import { L, setL } from './local.ts';
import { commandMissionsOf } from './missions-port.ts';
import { battleRoundOf, COMMAND_START_RESOLVED_KEY, commandStartKey, firstTurnPlayer, flagOn } from './queries.ts';

const ENTER = 'phase_enter' as const;

/** CommandPhase._generate_command_points: BOTH players +1 CP (Issue #382). */
function generateCommandPoints(ctx: EngineContext, state: State, tx: Tx, activePlayer: number): void {
  const changes = [1, 2].map((p) => {
    const cp = get(dictOf(get(dictOf(get(state, 'players', {})), String(p), {})), 'cp', 0);
    return { op: 'set' as const, path: `players.${p}.cp`, value: Number(cp) + 1 };
  });
  tx.apply(ENTER, changes);
  ctx.logger.info(`CommandPhase: Generated CP — both players +1 (active P${activePlayer})`);
}

/** GameState.reset_bonus_cp_tracking (an in-place write in Godot). */
function resetBonusCpTracking(state: State, tx: Tx): void {
  const players = dictOf(get(state, 'players', {}));
  const changes = ['1', '2'].filter((p) => Object.prototype.hasOwnProperty.call(players, p)).map((p) => ({ op: 'set' as const, path: `players.${p}.bonus_cp_gained_this_round`, value: 0 }));
  tx.apply(ENTER, changes);
}

/** CommandPhase._on_phase_enter. */
export function commandOnEnter(ctx: EngineContext, state: State, tx: Tx): void {
  const env = { ctx, state, tx };
  const missions = commandMissionsOf(ctx);
  const player = currentPlayer(state);
  const round = battleRoundOf(state);
  ctx.logger.info(`CommandPhase: Entering command phase for player ${player}`);
  ctx.logger.info(`CommandPhase: Battle round ${round}`);

  const startKey = commandStartKey(round, player);
  const resolved = gdStr(get(dictOf(state.meta), COMMAND_START_RESOLVED_KEY, '')) === startKey;
  if (resolved) ctx.logger.info(`CommandPhase: start-of-Command steps for ${startKey} already resolved (restored save / re-entry) — not re-applying CP gain, battle-shock clear, turn-start snapshots or the secondary draw`);

  // Psychic Veil flags of the previous turn (one apply per flag, as Godot).
  const units = dictOf(get(state, 'units', {}));
  for (const uid of Object.keys(units)) {
    const u = dictOf(units[uid]);
    if (get(u, 'owner', 0) != player) continue;
    if (flagOn(u, 'psychic_veil_used_this_turn')) tx.apply(ENTER, [{ op: 'remove', path: `units.${uid}.flags.psychic_veil_used_this_turn` }]);
    if (flagOn(u, FLAG_PSYCHIC_VEIL)) tx.apply(ENTER, [{ op: 'remove', path: `units.${uid}.flags.${FLAG_PSYCHIC_VEIL}` }]);
  }

  // Step 0a: per-round resets at the start of the battle round (the first-turn player's Command phase).
  if (player === firstTurnPlayer(state) && !resolved) {
    tx.apply(ENTER, resetRoundKills());
    resetBonusCpTracking(state, tx);
    onBattleRoundStart(ctx, state, tx, round, ENTER);
    ctx.codex.concatApplied('on_battle_round_start', env, (d) => tx.apply(ENTER, d), round);
  }

  // Step 0b: both secondary decks on the first Command phase entry.
  for (const p of [1, 2]) {
    if (!missions.is_initialized(ctx, state, p)) {
      missions.setup_tactical_deck(ctx, state, tx, p);
      ctx.logger.info(`CommandPhase: Secondary mission deck initialized for Player ${p} (tactical mode)`);
    }
  }

  // Step 1: CP. Step 2 (clear battle-shocked) is 10e only: at 11e the flags persist into the step.
  if (!resolved) generateCommandPoints(ctx, state, tx, player);
  if (!resolved) ctx.logger.info('CommandPhase: edition 11 — battle-shocked flags persist into the battle-shock step (recovery via test)');

  // Step 3.
  identifyUnitsNeedingTests(ctx, state, tx);

  // Step 4: start-of-turn objective snapshot, BEFORE check_all_objectives.
  if (missions.is_initialized(ctx, state, player) && !resolved) missions.on_turn_start(ctx, state, tx, player);

  // Step 5: objectives, alive snapshot, 11e primary turn start.
  const check = checkAllObjectives(state, ctx, { phaseEnd: true });
  tx.apply(ENTER, check.changes);
  for (const e of check.events) tx.emit(e);
  tx.apply(ENTER, snapshotAliveUnits(state));
  if (!resolved) missions.on_turn_start_11e(ctx, state, tx, player);

  // Step 6: draw secondary cards (tactical mode).
  setL(tx, '_newly_drawn_missions', []);
  if (missions.is_initialized(ctx, state, player) && !missions.is_fixed_mode(ctx, state, player) && !resolved) {
    const drawn = withInteractionResponses(ctx, state, tx, player, () => missions.draw_missions_to_hand(ctx, state, tx, player));
    if (drawn.length > 0) {
      setL(tx, '_newly_drawn_missions', structuredClone(drawn));
      ctx.logger.info(`CommandPhase: Player ${player} drew ${drawn.length} secondary mission card(s)`);
      for (const card of drawn) {
        ctx.logger.info(`  - ${gdStr(get(card, 'name', ''))}`);
        tx.emit({ type: 'secondary_mission', player, change: 'drawn', missionId: gdStr(get(card, 'id', '')) });
      }
    }
  }

  if (!resolved) tx.apply(ENTER, [{ op: 'set', path: `meta.${COMMAND_START_RESOLVED_KEY}`, value: startKey }]);

  // Faction abilities, then the codex Command-phase starts.
  famOnCommandPhaseStart(ctx, state, tx, player);
  ctx.codex.concatApplied('on_command_phase_start', env, (d) => tx.apply(ENTER, d), player);

  // P3-106: turn-scoped stratagem effects end.
  onTurnStart(ctx, state, tx, player, ENTER);

  const n = L(state)._units_needing_test.length;
  ctx.logger.info(n === 0 ? 'CommandPhase: No units need battle-shock tests' : `CommandPhase: ${n} unit(s) need battle-shock tests`);
  setL(tx, '_bss_window_opened', false);
  setL(tx, '_bss_deferred_action', {});
}
