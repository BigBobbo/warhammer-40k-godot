// Movement AI trace against Godot, for chasing a divergence to its first log line.
//
//   node packages/ai/scripts/movement-trace.ts dump BUNDLE ROUND PLAYER OUT.json
//       writes the inputs of every recorded movement decision of that turn (the
//       state decide() saw, the available actions) plus the command-phase state
//       the awareness was built from, and OUT.ts.log: the TS AI's log for them.
//   godot --headless --path 40k -s tools/parity/trace_ai_movement.gd -- --in=OUT.json > OUT.godot.log
//       Godot's AIDecisionMaker on the same inputs, same order (statics carried
//       over), printing the same "=== DECISION n" markers.
//   diff the two logs (lines starting with "AIDecisionMaker:" / "=== ").
//
// The TS run is the movement oracle's own walk (test/support/movement-oracle.ts),
// so memory evolves exactly as in the oracle.
import { writeFileSync } from 'node:fs';
import { cloneValue } from '@w40k/engine/core';
import { movementAvailableActions, runMovementOracle } from '../test/support/movement-oracle.ts';

const [cmd, file, roundS, playerS, out] = process.argv.slice(2);
if (cmd !== 'dump' || !out) {
  console.error('usage: movement-trace.ts dump BUNDLE ROUND PLAYER OUT.json');
  process.exit(2);
}
const round = Number(roundS);
const player = Number(playerS);
const decisions: unknown[] = [];
const lines: string[] = [];
let commandState: unknown = null;
let archetype: unknown = null;
let on = false;
runMovementOracle(file, undefined, {
  rounds: [round],
  onCommandAwareness: (st, r, p) => {
    if (r === round && p === player) commandState = cloneValue(st);
  },
  beforeDecide: (c, index, p) => {
    on = p === player;
    if (!on) return;
    lines.push(`=== DECISION ${index}`);
    if (archetype === null) archetype = Object.fromEntries([...c.mem.persist.armyArchetypeCache].map(([k, v]) => [String(k), cloneValue(v)]));
    decisions.push({ index, player: p, state: cloneValue(c.gameState.state), available: movementAvailableActions(c.engine, c.gameState.state as never) });
  },
  log: (s) => {
    if (on) lines.push(s);
  },
});
writeFileSync(out, JSON.stringify({ bundle: file, round, player, command_state: commandState, army_archetype: archetype, decisions }));
writeFileSync(out.replace(/\.json$/, '') + '.ts.log', lines.join('\n') + '\n');
console.log(`${decisions.length} decisions dumped; command state ${commandState === null ? 'none' : 'yes'}`);
