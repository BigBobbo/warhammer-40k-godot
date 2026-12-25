// One Game Log, two views (coordinator, 2026-12-23): the board's #game-log (flows.gameLogLines) and the HUD's Log tab
// (ui-kit gameLogLines / logEntryFromDispatch) both read the engine's one builder, core gameLogLinesOf, as Godot has
// one GameEventLog. A cf_g01 step lists the same lines in both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameLogLineText } from '@w40k/engine/core';
import { gameLogLines as uiGameLogLines, logEntryFromDispatch } from '@w40k/ui-kit';
import { gameLogLines } from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { B, engineTables } from './support/cf-g01.ts';

test("cf_g01 charge step: the board's #game-log lines and the HUD Log tab's lines are the same", () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' });
  const U = 'U_CUSTODIAN_GUARD_C';
  let seen = 0;
  for (const a of [
    { type: 'DECLARE_CHARGE', actor_unit_id: U, payload: { target_unit_ids: ['U_WAZDAKKA_GUTSMEK_A'] } },
    { type: 'CHARGE_ROLL', actor_unit_id: U },
    { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: U },
  ]) {
    const before = structuredClone(s.state);
    const r = s.dispatch(a);
    assert.ok(r.success, `${a.type}: ${String(r.error ?? '')}`);
    const events = s.lastEvents as Dict[];
    const board = gameLogLines(events).map((l) => l.text);
    assert.deepEqual(board, uiGameLogLines(events), `${a.type}: both views list the same lines`);
    // the HUD's Log-tab entry for the step carries each of them (after the stratagem line, if any)
    const entry = logEntryFromDispatch(1, s.state as never, { success: true, phase: Number(s.state.meta?.phase ?? 0), action: a as never, events }, a as never, { ctx: s.ctx, before: before as never });
    for (const l of board) assert.ok(entry!.text.includes(l), `${a.type}: the Log tab shows "${l}"`);
    seen += board.length;
  }
  assert.ok(seen >= 2, `the charge step wrote its Game Log lines (${seen})`);
  // a combat line (add_combat_*) is listed by both, as written
  const combat = [{ type: 'game_log', player: 1, text: 'X shoots' }, { type: 'game_log_entry', entry: 'combat_result', text: '  Result: No models destroyed' }];
  assert.deepEqual(gameLogLines(combat).map((l) => l.text), uiGameLogLines(combat));
  assert.deepEqual(gameLogLines(combat).map(gameLogLineText), ['P1: X shoots', '  Result: No models destroyed']);
});
