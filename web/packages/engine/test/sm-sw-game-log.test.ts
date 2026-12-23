// The Space Marines / Space Wolves Game Log lines (Godot Common.game_log ->
// GameEventLog.add_player_entry) go through core gameLog: a {type: 'game_log',
// player, text} event in the dispatch result with Godot's text, while the
// module's debug logger line stays byte-identical.
//
//   SMCodexAMovement._log (AGGRESSIVE DISEMBARKATION, SMCodexAMovement.gd:186):
//     the real Movement phase (DISEMBARK_UNIT -> USE_WINDOW_STRATAGEM).
//   SWCodexMovement._log (IMPETUOSITY, SWCodexMovement.gd:98): the module call
//     inside a pipeline run (withGameLogSink, as dispatch does) and outside one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withGameLogSink } from '../src/core/game-log.ts';
import { Tx } from '../src/core/tx.ts';
import { getPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { loadFactionStratagems } from '../src/stratagems/index.ts';
import { CSV_IMPETUOSITY, swCodexMovement } from '../src/codex/space_wolves/codex-movement.ts';
import { act, enterPhase, loadFixture, phaseCtx, recordingLogger } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const DETS_A = ['Gladius Task Force', 'Ironstorm Spearhead', 'Stormlance Task Force', 'Gauntlet Task Force', 'Phobos Shadow Force', 'Tacticus Attack Force', 'Phobos Shock Force'];

function gameLogs(events: unknown[]): Obj[] {
  return (events as Obj[]).filter((e) => e.type === 'game_log');
}

test('AGGRESSIVE DISEMBARKATION (SMCodexAMovement._log): a game_log event with Godot\'s text, the SMCodexAMovement logger line unchanged', () => {
  const logger = recordingLogger();
  const ctx = phaseCtx({ logger });
  const S = loadFixture('sm11e_m3a_active');
  S.factions['1'].detachment = DETS_A[0];
  S.factions['1'].detachments = [...DETS_A];
  S.stratagem_manager.player_faction_stratagems['1'] = loadFactionStratagems(ctx, S, 1).map((s) => String(s.id));
  S.board.terrain_features = [];
  enterPhase(ctx, S, 6);
  enterPhase(ctx, S, 7);
  for (let n = 0; n < 8; n++) {
    const w = getPendingStratagemWindow(S) as Obj | null;
    if (!w || Object.keys(w).length === 0) break;
    act(ctx, S, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id) });
  }
  const d = act(ctx, S, { type: 'DISEMBARK_UNIT', actor_unit_id: 'U_INTERCESSOR_SQUAD_A', player: 1 });
  assert.ok(d.success);
  const ag = loadFactionStratagems(ctx, S, 1).find((s) => s.csv_id === 'aggressive-disembarkation-gauntlet-task-force');
  const r = act(ctx, S, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_move', stratagem_id: String(ag?.id), target_unit_id: 'U_INTERCESSOR_SQUAD_A' });
  assert.ok(r.success, String(r.error ?? ''));
  const text = "AGGRESSIVE DISEMBARKATION: Intercessor Squad's models can be set up within (not wholly within) the set-up distance of its TRANSPORT";
  assert.deepEqual(gameLogs(r.events), [{ type: 'game_log', player: 1, text }]);
  assert.equal(logger.lines.filter((l) => l === `SMCodexAMovement: ${text}`).length, 1, 'the module logger line, as before');
  assert.ok(!logger.lines.some((l) => l.startsWith('[GameEventLog')), 'no second logger line for a _log site');
  assert.ok(!('game_log' in S), 'not state');
});

test('SWCodexMovement._log: the event inside a pipeline run, nothing outside one', () => {
  const logger = recordingLogger();
  const ctx = phaseCtx({ logger });
  const S = loadFixture('sm11e_m3a_active');
  const env = { ctx, state: S };
  const uid = 'U_INTERCESSOR_SQUAD_A';
  const strat = { csv_id: CSV_IMPETUOSITY, name: 'IMPETUOSITY' };
  const tx = new Tx(S);
  withGameLogSink(tx, () => swCodexMovement.apply!(env as never, strat, uid, {}));
  const label = String(S.units[uid].meta.name);
  const text = `IMPETUOSITY: ${label} can make a surge move of up to D6"`;
  assert.deepEqual(gameLogs(tx.events), [{ type: 'game_log', player: Number(S.units[uid].owner), text }]);
  assert.equal(logger.lines.filter((l) => l === `SWCodexMovement: ${text}`).length, 1);
  // Outside a run: the logger line only.
  const before = logger.lines.length;
  swCodexMovement.apply!(env as never, strat, uid, {});
  assert.equal(logger.lines.length, before + 1, 'the logger line only');
});
