// GODOT DEFECT Y6-17: FightPhase._resolve_deadly_demise_if_applicable writes its lines (the roll included) only to the
// debug log, so Godot's player never sees the Deadly Demise roll. Fixed profile: the same lines go to the Game Log
// (core gameLog -> game_log events), credited to the destroyed unit's owner; the game state is the same either way.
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
      assert.match(x.lines[0]?.text ?? '', /^Deadly Demise .+ triggered for .+!$/, `${key} seed ${seed}: ${JSON.stringify(x.lines)}`);
      const owner = Number((input.units as O).U_TANK.owner);
      assert.ok(x.lines.every((l) => l.player === owner), 'credited to the destroyed unit\'s owner');
      if (x.lines.some((l) => /roll of \d+ — did not trigger \(needed 6\)$/.test(l.text))) rolled++;
      if (x.lines.some((l) => /mortal wound\(s\) dealt to \d+ unit\(s\)$/.test(l.text))) triggered++;
    }
  }
  assert.ok(rolled > 0 && triggered > 0, `both outcomes shown (not triggered ${rolled}, triggered ${triggered})`);
});
