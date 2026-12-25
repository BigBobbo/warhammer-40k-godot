// The Space Marines / Space Wolves Game Log lines (Godot Common.game_log ->
// GameEventLog.add_player_entry) go through core gameLog: a {type: 'game_log',
// player, text} event in the dispatch result with Godot's text, while the
// module's debug logger line stays byte-identical.
//
//   SMCodexAMovement._log (AGGRESSIVE DISEMBARKATION, SMCodexAMovement.gd:186):
//     the real Movement phase (DISEMBARK_UNIT -> USE_WINDOW_STRATAGEM), after use_stratagem's "Used X" line.
//   SWCodexMovement._log (IMPETUOSITY, SWCodexMovement.gd:98): the module call
//     inside a pipeline run (withGameLogSink, as dispatch does) and outside one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withGameLogSink } from '../src/core/game-log.ts';
import { Tx } from '../src/core/tx.ts';
import { getPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { loadFactionStratagems } from '../src/stratagems/index.ts';
import { CSV_IMPETUOSITY, swCodexMovement } from '../src/codex/space_wolves/codex-movement.ts';
import * as SWA from '../src/codex/space_wolves/abilities-core.ts';
import * as SWD from '../src/codex/space_wolves/detachments.ts';
import * as SMDB from '../src/codex/space_marines/detachments-b.ts';
import { onBattleRoundStart } from '../src/codex/astartes/doctrines.ts';
import { hasBattleShockImmunity } from '../src/phases/command/queries.ts';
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
  // StratagemManager.use_stratagem's own add_player_entry ("Used X (N CP) on Y", StratagemManager.gd:1449-1474) comes
  // first, then the codex module's _log line (exactly one).
  const uses = gameLogs(r.events).filter((e) => String(e.text).startsWith('Used '));
  assert.deepEqual(uses, [{ type: 'game_log', player: 1, text: `Used ${String(ag?.name)} (1 CP) on Intercessor Squad` }]);
  assert.deepEqual(gameLogs(r.events), [...uses, { type: 'game_log', player: 1, text }]);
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

// ---------------------------------------------------------------------------
// Each Godot add_player_entry site writes the Game Log ONCE (no duplicate
// game_log events when two ports both wire a site), with Godot's player and
// text, and the module's debug lines exactly as listed.
// ---------------------------------------------------------------------------

/** Run `fn` inside a pipeline run; the game_log events and the logger lines it wrote. */
function captured(lines: string[], state: Obj, fn: () => unknown): { events: Obj[]; lines: string[]; ret: unknown } {
  const before = lines.length;
  const tx = new Tx(state);
  const ret = withGameLogSink(tx, fn);
  return { events: gameLogs(tx.events), lines: lines.slice(before), ret };
}

function swWorld(): { ctx: ReturnType<typeof phaseCtx>; S: Obj; logger: ReturnType<typeof recordingLogger> } {
  const logger = recordingLogger();
  const ctx = phaseCtx({
    logger,
    // CommandPhase queries for the Howlmaw battle-shock roll (as sw11e-detachments-enhancements.test.ts).
    services: { CommandPhase: { _has_battle_shock_immunity: hasBattleShockImmunity, _get_effective_leadership: (st: Obj, id: string) => Number(st.units[id]?.meta?.stats?.leadership ?? 7) } } as never,
  });
  const S = loadFixture('sw11e_s2_wolves_active');
  S.factions['1'].detachment = 'Saga of the Great Wolf';
  S.factions['1'].detachments = ['Saga of the Great Wolf', 'Champions of Fenris'];
  S.meta.active_player = 1;
  S.meta.battle_round = 2;
  return { ctx, S, logger };
}

const nameOf = (S: Obj, uid: string): string => String(S.units[uid]?.meta?.name ?? uid);

test('one game_log per site: SW Ancient Tactician, Countercharge, Grimnar\'s Mark, Howlmaw', () => {
  const { ctx, S, logger } = swWorld();
  const env = { ctx, state: S };
  // SWAbilities11e.record_cp_discount (:855-859): log_info("SWAbilities11e: " + msg) + _event_log(player, msg).
  const LOGAN = 'U_LOGAN_GRIMNAR_A';
  const at = captured(logger.lines, S, () => SWA.recordCpDiscount(env as never, 1, LOGAN, 'SMOKESCREEN'));
  const atText = `Ancient Tactician: SMOKESCREEN on ${nameOf(S, LOGAN)} is -1 CP (once per turn)`;
  assert.deepEqual(at.events, [{ type: 'game_log', player: 1, text: atText }]);
  assert.deepEqual(at.lines, [`SWAbilities11e: ${atText}`, atText]);
  // SWDetachments11e.record_cp_discount (:149-156): _log(...) + Common.game_log(owner, ...).
  const ARJAC = 'U_ARJAC_ROCKFIST_A';
  const cc = captured(logger.lines, S, () => SWD.recordCpDiscount(env as never, { discount: 1, source: 'Countercharge (The Great Wolf Watches)', head_id: ARJAC }));
  const ccText = `Countercharge (The Great Wolf Watches): Heroic Intervention on ${nameOf(S, ARJAC)} costs 1CP less`;
  assert.deepEqual(cc.events, [{ type: 'game_log', player: Number(S.units[ARJAC].owner), text: ccText }]);
  assert.deepEqual(cc.lines, [`[SWDetachments11e] Countercharge: HEROIC INTERVENTION on ${nameOf(S, ARJAC)} is -1CP (once this battle round)`, `[SWDetachments11e] ${ccText}`]);
  // SWEnhancements11e.record_stratagem_override (:307-315): _log(...) + Common.game_log(bearer owner, ...).
  const gm = captured(logger.lines, S, () => SWD.recordStratagemOverride(env as never, { applies: true, bearer_id: ARJAC, flag: SWD.F_GRIMNARS_MARK_ROUND, source: "Grimnar's Mark" }));
  const gmText = `Grimnar's Mark (${nameOf(S, ARJAC)}): stratagem -1CP, regardless of other uses this phase`;
  assert.deepEqual(gm.events, [{ type: 'game_log', player: Number(S.units[ARJAC].owner), text: gmText }]);
  assert.deepEqual(gm.lines, ["[SWEnhancements11e] Grimnar's Mark: stratagem use at -1CP that does not prevent other uses this phase", `[SWEnhancements11e] ${gmText}`]);
  // SWEnhancements11e._use_howlmaw (:369-400): _log(line) + Common.game_log(player, line).
  S.meta.phase = 10;
  const hm = captured(logger.lines, S, () => SWD.useRuleOffer(env as never, 1, SWD.RULE_HOWLMAW, 'U_WOLF_PRIEST_A', { secondary_id: 'U_MEGANOBZ_A', window_id: 'fight_phase_start' }));
  const r = hm.ret as Obj;
  assert.ok(r.success, JSON.stringify(r));
  assert.deepEqual(hm.events, [{ type: 'game_log', player: 1, text: String(r.message) }]);
  assert.deepEqual(hm.lines.filter((l) => l.includes(String(r.message))), [`[SWEnhancements11e] ${r.message}`, `[GameEventLog P1] ${r.message}`]);
});

test('one game_log per site: SM Laurels of Vigilance discount, Transhuman Strategist', () => {
  const logger = recordingLogger();
  const ctx = phaseCtx({ logger });
  const S = loadFixture('sm11e_m3a_active');
  const env = { ctx, state: S };
  const uid = 'U_INTERCESSOR_SQUAD_A';
  // SMDetachmentsB.record_cp_discount (:521-530): _log(msg) + Common.game_log(p, msg).
  const lv = captured(logger.lines, S, () => SMDB.recordCpDiscount(env as never, { player: 1, source: 'Laurels of Vigilance', target: uid }));
  const lvText = `Laurels of Vigilance: the stratagem on ${nameOf(S, uid)} costs 1CP less (once this battle round)`;
  assert.deepEqual(lv.events, [{ type: 'game_log', player: 1, text: lvText }]);
  assert.deepEqual(lv.lines, [`[SMDetachmentsB] ${lvText}`, `[GameEventLog P1] ${lvText}`]);
  // SWArmyRules11e.on_battle_round_start (:455-471): the WARLORD with Transhuman Strategist, +1CP, one entry.
  const meta = S.units[uid].meta;
  meta.is_warlord = true;
  meta.abilities = [...(meta.abilities ?? []), { name: 'Transhuman Strategist' }];
  const ts = captured(logger.lines, S, () => onBattleRoundStart(env as never, 3));
  assert.ok((ts.ret as unknown[]).length > 0, 'the +1CP diffs');
  assert.deepEqual(ts.events, [{ type: 'game_log', player: 1, text: `Transhuman Strategist (${nameOf(S, uid)}, Warlord): +1CP` }]);
});
