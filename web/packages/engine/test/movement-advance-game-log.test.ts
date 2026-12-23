// MovementPhase._process_begin_advance / USE_COMMAND_REROLL (free): the Game Log lines (GameEventLog.add_player_entry,
// MovementPhase.gd:1592-1605 and :1647). Texts follow Godot's format strings; the ERE WE GO form matches a line from a
// Godot scenario run's debug log ("advances: rolled [2] +2 ('ERE WE GO) = 4 — total move = 10").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { mctx } from '../src/phases/movement/context.ts';
import { resolveAdvanceRoll } from '../src/phases/movement/advance.ts';
import { FLAG_ERE_WE_GO } from '../src/codex/orks/stratagems/movement.ts';

type Dict = { [k: string]: any };
const FIXTURE = new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url);
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });

function load(): Dict {
  const r = loadSave(readFileSync(FIXTURE), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = r.state as unknown as Dict;
  s.meta.phase = 7;
  return s;
}

function advance(s: Dict, uid: string, roll: number): Dict[] {
  const tx = new Tx(s);
  withGameLogSink(tx, () => { resolveAdvanceRoll(mctx(ctx, s as never, tx), uid, roll); });
  return (tx.events as Dict[]).filter((e) => e.type === 'game_log');
}

test('advance roll: P<owner> "<name> advances: rolled [N] — total move = ..."', () => {
  const s = load();
  const u = s.units.U_KOMMANDOS_A;
  const name = String(u.meta.name);
  const m = Math.trunc(Number(u.meta.stats.move));
  const ev = advance(s, 'U_KOMMANDOS_A', 4);
  assert.deepEqual(ev.map((e) => [e.player, e.text]), [[Number(u.owner), `${name} advances: rolled [4] — total move = ${m + 4}" (M ${m}" + 4")`]]);
});

test("'ERE WE GO: the die as rolled, then the +2 and the total", () => {
  const s = load();
  const u = s.units.U_KOMMANDOS_A;
  u.flags = { ...(u.flags ?? {}), [FLAG_ERE_WE_GO]: 2 };
  const name = String(u.meta.name);
  const m = Math.trunc(Number(u.meta.stats.move));
  const ev = advance(s, 'U_KOMMANDOS_A', 3);
  assert.deepEqual(ev.map((e) => e.text), [`${name} advances: rolled [3] +2 ('ERE WE GO) = 5 — total move = ${m + 5}" (M ${m}" + 5")`]);
});
