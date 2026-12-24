// FightPhase's Game Log lines (src/phases/fight/combat-log.ts): _emit_verbose_melee_combat_log and its helpers, the
// staged weapon header and the Result line, as game_log_entry events. Expected texts follow Godot's format strings;
// these shapes are lines Godot wrote in scenario runs (the debug log's "GameEventLog: <text>"):
//   "P1: Custodian Guard → Boyz with Guardian spear – Melee (weapon 1/1)"
//   "  To Wound: needed 3+ — rolled [5, 2, 3, 1, 1, 5, 1, 5, 6, 1] — 5/10 wounded"
//   "  Total wounds caused: 9" / "  Result: 9 models destroyed" / "  Result: No models destroyed"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { emitVerboseMeleeCombatLog, meleeCasualtiesResult, meleeHeader, meleeHitDetail, meleeSaveBlocksDetail, meleeWoundDetail } from '../src/phases/fight/combat-log.ts';

type Dict = { [k: string]: any };
const ctx = { logger: { info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined } } as never;

function run(fn: () => void): Array<[string, string]> {
  const tx = new Tx({});
  withGameLogSink(tx, fn);
  return (tx.events as Dict[]).filter((e) => e.type === 'game_log_entry').map((e) => [e.entry, e.text]);
}

test('staged weapon: header, hit and wound details (Godot :1759, :6175, :6205)', () => {
  assert.deepEqual(run(() => {
    meleeHeader(ctx, 'P1: Custodian Guard → Boyz with Guardian spear – Melee (weapon 1/1)');
    meleeHitDetail(ctx, { context: 'hit_roll_melee', threshold: '2+', rolls_raw: [5, 2, 1, 6], successes: 3, critical_hits: 1, lethal_hits_weapon: true, rerolls: [{ original: 1, rerolled_to: 4 }] });
    meleeWoundDetail(ctx, { context: 'wound_roll_melee', threshold: '3+', rolls_raw: [5, 2, 3, 1, 1, 5, 1, 5, 6, 1], successes: 9, lethal_hits_auto_wounds: 4, wounds_from_rolls: 5, wound_modifier_net: -1, anti_keyword_active: true, critical_wound_threshold: 4 });
  }), [
    ['combat_header', 'P1: Custodian Guard → Boyz with Guardian spear – Melee (weapon 1/1)'],
    ['combat_detail', '  To Hit: needed 2+ — rolled [5, 2, 1, 6] — 3/4 hit'],
    ['combat_detail', '    Re-rolls: 1→4'],
    ['combat_detail', '    Criticals: 1 critical hit(s) | Lethal Hits (crits auto-wound)'],
    ['combat_detail', '  Lethal Hits: 4 auto-wound(s)'],
    ['combat_detail', '  To Wound: needed 3+ — rolled [5, 2, 3, 1, 1, 5, 1, 5, 6, 1] — 5/10 wounded'],
    ['combat_detail', '    Wound modifier: -1'],
    ['combat_detail', '    Anti-keyword: critical wounds on 4+'],
    ['combat_detail', '  Total wounds caused: 9'],
  ]);
});

test('saves, FNP and the Result line (Godot :6247, :6273, :1931-1944)', () => {
  assert.deepEqual(run(() => {
    meleeSaveBlocksDetail(ctx, [
      { context: 'save_roll_melee', target_unit_name: 'Boyz', weapon_name: 'Guardian spear – Melee', threshold: '5+', ap: -2, rolls_raw: [1, 6], successes: 1, failed: 1 },
      { context: 'save', target_unit_name: 'Kill Rig', weapon_name: 'Dreadspear – Melee', threshold: '4+', using_invuln: true, rolls_raw: [], successes: 0, failed: 0 },
      { context: 'feel_no_pain', target_unit_name: 'Kill Rig', threshold: '5+', rolls_raw: [6, 6, 5, 3], wounds_prevented: 3, total_wounds: 4 },
      { context: 'damage_modifier' },
    ]);
    meleeCasualtiesResult(ctx, 9);
    meleeCasualtiesResult(ctx, 1);
    meleeCasualtiesResult(ctx, 0);
  }), [
    ['combat_detail', '  Boyz Saves vs Guardian spear – Melee: Armour Save 5+ (AP -2) — rolled [1, 6] — 1 passed, 1 failed'],
    ['combat_detail', '  Kill Rig Saves vs Dreadspear – Melee: Invulnerable Save 4+ — rolled [] — 0 passed, 0 failed'],
    ['combat_detail', '  Kill Rig Feel No Pain 5+: rolled [6, 6, 5, 3] — 3/4 prevented'],
    ['combat_result', '  Result: 9 models destroyed'],
    ['combat_result', '  Result: 1 model destroyed'],
    ['combat_result', '  Result: No models destroyed'],
  ]);
});

test('_emit_verbose_melee_combat_log: weapon line, auto hits, the context filter, then the Result', () => {
  assert.deepEqual(run(() => emitVerboseMeleeCombatLog(ctx, [
    { context: 'resolution_start' },
    { context: 'to_hit', weapon_name: 'Big choppa', threshold: '3+', rolls_raw: [3, 4], successes: 2, variable_attacks: true, attacks_notation: 'D3' },
    { context: 'auto_hit', successes: 3 },
    { context: 'hit_roll_melee', threshold: '3+', rolls_raw: [6], successes: 1 },
    { context: 'wound_roll', threshold: '4+', rolls_raw: [], successes: 0 },
  ], [{ context: 'save_roll', target_unit_name: 'Boyz', weapon_name: 'Big choppa', threshold: '6+', ap: 0, rolls_raw: [2], successes: 0, failed: 1 }], 1)).map((x) => x[1]), [
    '  Weapon: Big choppa — D3 → 2 attacks',
    '  To Hit: needed 3+ — rolled [3, 4] — 2/2 hit',
    '  To Hit: Auto-hit — 3 hits',
    '  Total wounds caused: 0',
    '  Boyz Saves vs Big choppa: Armour Save 6+ (AP 0) — rolled [2] — 0 passed, 1 failed',
    '  Result: 1 model destroyed',
  ]);
});
