// ShootingPhase._emit_verbose_combat_log (src/phases/shooting/combat-log.ts): the Game Log lines a shooting resolution
// writes (GameEventLog.add_combat_detail / add_combat_result) as game_log_entry events. Expected texts are lines Godot
// wrote in its scenario runs (the debug log's "GameEventLog: <text>"), from ork11e_grot_shields and
// ork11e_enh_ai_dreadherder (run_scenarios.sh, 2026-12-23).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink, gameLogEntry } from '../src/core/game-log.ts';
import { emitVerboseCombatLog, formatDiceRolls } from '../src/phases/shooting/combat-log.ts';

type Dict = { [k: string]: any };
const lines: string[] = [];
const ctx = { logger: { info: (m: unknown) => { lines.push(typeof m === 'function' ? String((m as () => unknown)()) : String(m)); }, debug: () => undefined, warn: () => undefined, error: () => undefined } } as never;

function run(fn: () => void): Dict[] {
  const tx = new Tx({});
  withGameLogSink(tx, fn);
  return (tx.events as Dict[]).filter((e) => e.type === 'game_log_entry');
}

test('formatDiceRolls: GameEventLog._format_dice_rolls', () => {
  assert.equal(formatDiceRolls([]), '[]');
  assert.equal(formatDiceRolls([1, 3, 3]), '[1, 3, 3]');
});

test("GROT SHIELDS, saves and the result line: Godot's own text", () => {
  const ev = run(() => emitVerboseCombatLog(ctx, {} as never, [
    { context: 'resolution_start' },
    { context: 'grot_shields', message: 'GROT SHIELDS: 4 hit(s) intercepted by Gretchin Alpha — 4 mortal wound(s), 4 model(s) slain' },
  ], [
    { context: 'save_roll', target_unit_name: 'Custodian Guard Sodality', weapon_name: 'Kustom mega-blasta', threshold: '4+', ap: -2, using_invuln: false, rolls_raw: [4], successes: 1, failed: 0 },
  ], 0, 'shooting_saves'));
  assert.deepEqual(ev.map((e) => [e.entry, e.text]), [
    ['combat_result', '  GROT SHIELDS: 4 hit(s) intercepted by Gretchin Alpha — 4 mortal wound(s), 4 model(s) slain'],
    ['combat_detail', '  Custodian Guard Sodality Saves vs Kustom mega-blasta: Armour Save 4+ (AP -2) — rolled [4] — 1 passed, 0 failed'],
    ['combat_result', '  Result: No models destroyed (1/1 saves passed)'],
  ]);
  // Godot ork11e_enh_ai_dreadherder: an invulnerable save and a casualty.
  const ev2 = run(() => emitVerboseCombatLog(ctx, {} as never, [], [
    { context: 'save', target_unit_name: 'Custodian Guard Sodality', weapon_name: 'Big shoota', threshold: '3+', ap: -1, rolls_raw: [4], successes: 1, failed: 0 },
    { context: 'save', target_unit_name: 'Custodian Guard Sodality', weapon_name: 'Kustom mega-blasta', threshold: '4+', using_invuln: true, rolls_raw: [1, 3, 3], successes: 0, failed: 3 },
  ], 1, 'shooting_saves'));
  assert.deepEqual(ev2.map((e) => e.text), [
    '  Custodian Guard Sodality Saves vs Big shoota: Armour Save 3+ (AP -1) — rolled [4] — 1 passed, 0 failed',
    '  Custodian Guard Sodality Saves vs Kustom mega-blasta: Invulnerable Save 4+ — rolled [1, 3, 3] — 0 passed, 3 failed',
    '  Result: 1 model destroyed (1/4 saves passed)',
  ]);
});

test('hit / wound detail lines; no result line before the saves; the logger line is GameEventLog._add_entry\'s', () => {
  lines.length = 0;
  const ev = run(() => emitVerboseCombatLog(ctx, {} as never, [
    { context: 'to_hit', weapon_name: 'Big shoota', threshold: '5+', rolls_raw: [5, 2, 6], rolls_modified: [5, 2, 6], successes: 2, critical_hits: 1, sustained_hits_weapon: true, sustained_bonus_hits: 1, rerolls: [{ original: 1, rerolled_to: 5 }] },
    { context: 'to_wound', threshold: '4+', rolls_raw: [4, 1, 6], successes: 2, wound_modifier_net: -1 },
  ], [], 0, 'sequential_hits'));
  assert.deepEqual(ev.map((e) => e.text), [
    '  Weapon: Big shoota — 3 attacks',
    '  To Hit: needed 5+ — rolled [5, 2, 6] — 2/3 hit',
    '    Re-rolls: 1→5',
    '    Criticals: 1 critical hit(s) | Sustained Hits: +1 bonus hit(s)',
    '  To Wound: needed 4+ — rolled [4, 1, 6] — 2/3 wounded',
    '    Wound modifier: -1',
    '  Total wounds caused: 2',
  ]);
  assert.equal(lines[0], 'GameEventLog:   Weapon: Big shoota — 3 attacks');
  // Outside a pipeline run only the logger line is written.
  const tx = new Tx({});
  gameLogEntry(ctx, 'combat_result', '  x');
  assert.equal((tx.events as Dict[]).length, 0);
});
