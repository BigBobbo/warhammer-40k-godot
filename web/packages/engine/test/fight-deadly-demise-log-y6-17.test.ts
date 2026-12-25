// GODOT DEFECT Y6-17: FightPhase._resolve_deadly_demise_if_applicable writes its lines (the roll included) only to the
// debug log, so Godot's player never sees the Deadly Demise roll. Fixed profile: one line per roll goes to the Game Log
// (core gameLog -> game_log events) in a player's wording ("<unit> destroyed — Deadly Demise D6: rolled 2, needed 6, no
// effect"), credited to the destroyed unit's owner; the debug-log text and the game state are the same either way.
// Boards: the allocation goldens' Deadly Demise inputs (as phase-deadly-demise.test.ts), in the Fight phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { BASE_DEFAULT, FIGHT_DEFAULT } from '../src/phases/state.generated.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { FightRt } from '../src/phases/fight/runtime.ts';
import { SPEC } from '../src/phases/fight/index.ts';
import { resolveDeadlyDemiseIfApplicable } from '../src/phases/fight/kill.ts';
import { AD } from './support/allocation-goldens.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- golden JSON

function run(input: O, seed: number, fixed: boolean): { lines: Array<{ player: number; text: string }>; units: unknown } {
  const s = cloneValue(input) as O;
  s.meta = { phase: 10, active_player: 2, battle_round: 1, turn_number: 1 };
  s.phase_state = { base: cloneValue(BASE_DEFAULT), fight: cloneValue(FIGHT_DEFAULT) };
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: seed, counter: 0 }), ...(fixed ? { settings: { godotDefects: godotDefectsWithout('Y6-17') } } : {}) });
  const tx = new Tx(s);
  withGameLogSink(tx, () => {
    const rt = new FightRt(ctx, s, tx, SPEC);
    resolveDeadlyDemiseIfApplicable(rt, 'U_TANK');
    rt.flush();
  });
  const lines = (tx.events as O[]).filter((e) => e.type === 'game_log').map((e) => ({ player: Number(e.player), text: String(e.text) }));
  return { lines, units: cloneValue(s.units) };
}

test('Y6-17: the Deadly Demise roll reaches the Game Log only in the fixed profile; the state is the same', () => {
  const boards = new Map<string, O>();
  for (const c of AD.deadly_demise as O[]) if (!boards.has(`${c.variant}/${c.dd}`)) boards.set(`${c.variant}/${c.dd}`, c.input);
  let rolled = 0;
  let triggered = 0;
  for (const [key, input] of boards) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const f = run(input, seed, false);
      const x = run(input, seed, true);
      assert.deepEqual(f.lines, [], `${key} seed ${seed}: faithful writes nothing to the Game Log`);
      assert.deepEqual(x.units, f.units, `${key} seed ${seed}: same state in both profiles`);
      assert.match(x.lines[0]?.text ?? '', /^.+ destroyed — Deadly Demise \S+: rolled \d(, needed 6, no effect| — \d+ mortal wounds? to \d+ units? within 6"|, no effect)$/, `${key} seed ${seed}: ${JSON.stringify(x.lines)}`);
      assert.ok(!x.lines.some((l) => / triggered for |roll of \d+ — did not trigger|mortal wound\(s\) dealt/.test(l.text)), `${key} seed ${seed}: no debug-log wording in the Game Log`);
      const owner = Number((input.units as O).U_TANK.owner);
      assert.ok(x.lines.every((l) => l.player === owner), 'credited to the destroyed unit\'s owner');
      if (x.lines.some((l) => /: rolled [1-5], needed 6, no effect$/.test(l.text))) rolled++;
      if (x.lines.some((l) => /: rolled 6 — \d+ mortal wounds? to \d+ units? within 6"$/.test(l.text))) triggered++;
    }
  }
  assert.ok(rolled > 0 && triggered > 0, `both outcomes shown (not triggered ${rolled}, triggered ${triggered})`);
});

test('Y6-17: the kill scan\'s Deadly Demise (a unit destroyed by an attack) reaches the Game Log only in the fixed profile', async () => {
  const { fightGame } = await import('./support/fight-harness.ts');
  const { selectToFight } = await import('../src/rules/fight-sequencer.ts');
  const { processConfirmAndResolveAttacks } = await import('../src/phases/fight/flow.ts');
  const units = (): O => ({
    U_FIGHTER: {
      id: 'U_FIGHTER', owner: 1, flags: { charged_this_turn: true },
      meta: { name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 }, weapons: [{ name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '20', weapon_skill: '2', strength: '12', ap: '-4', damage: '3', special_rules: '' }] },
      models: [0, 1].map((i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 })),
    },
    U_TANK: {
      id: 'U_TANK', owner: 2, flags: {},
      meta: { name: 'Wagon', keywords: ['VEHICLE'], abilities: [{ name: 'Deadly Demise D6' }], stats: { toughness: 4, save: 6, wounds: 3 } },
      models: [{ id: 'mt0', position: { x: 40, y: 0 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 1 }],
    },
  });
  const out: Array<{ lines: string[]; players: number[]; tankAlive: boolean }> = [];
  for (const fixed of [false, true]) {
    const g = fightGame(units(), { activePlayer: 1, battleRound: 2, cp: [0, 0], autoAllocateWounds: true, ai: [1, 2] });
    if (fixed) (g.ctx.settings as O).godotDefects = godotDefectsWithout('Y6-17');
    g.live((rt) => {
      rt.L.active_fighter_id = 'U_FIGHTER';
      if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
      rt.L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_TANK', weapon: 'test_choppa_melee', models: ['0', '1'] }];
    });
    assert.ok(g.live((rt) => processConfirmAndResolveAttacks(rt)).success);
    assert.ok(g.exec({ type: 'ROLL_DICE', player: 1 }).success);
    const gl = ((g.last?.events ?? []) as O[]).filter((e) => e.type === 'game_log' && /Deadly Demise/.test(String(e.text)));
    out.push({ lines: gl.map((e) => String(e.text)), players: gl.map((e) => Number(e.player)), tankAlive: (g.state.units as O).U_TANK.models[0].alive !== false });
  }
  assert.equal(out[0].tankAlive, false, 'the attack destroys the Wagon');
  assert.deepEqual(out[0].lines, [], 'faithful: nothing in the Game Log');
  assert.equal(out[1].lines.length, 1, `one Game Log line per roll: ${JSON.stringify(out[1].lines)}`);
  assert.match(out[1].lines[0] ?? '', /^Wagon destroyed — Deadly Demise D6: rolled (\d, needed 6, no effect|6 — \d+ mortal wounds? to \d+ units? within 6"|6, no effect)$/, JSON.stringify(out[1].lines));
  assert.ok(out[1].players.every((p) => p === 2), 'credited to the Wagon\'s owner');
});
