// Phase 7: one AI-vs-AI match on Node for the AI loops (ai_fix_loop.sh / ai_improve_loop.sh),
// the replacement for "launch godot --test-mode --ai-vs-ai, wait, grep the debug log".
//
// Plays one benchmark game with web/tools/ai-lab's runner (the TS port of AIBenchmarkRunner:
// same --bench-* flags, same result + game record files), keeps the engine / AI debug log in a
// file, and prints the loop's structured line, computed from the final state (not grepped):
//
//   GAME: winner=<P1|P2|DRAW> p1_vp=<n> p2_vp=<n> kills=<n> p1_secondaries=<n> p2_secondaries=<n>
//
//   kills           units destroyed in the game, both sides (no model of the unit alive at the end)
//   pN_secondaries  secondary missions scored by player N (the result's secondary_events,
//                   kind 'scored' with VP > 0); their VP are in the [loop_match] line
//
// Usage (repo root):
//   node tools/ai_lab/loop_match.ts --bench-fixture=mirror_custodes_2000_postdeploy --bench-seed=7001 \
//       [--log=/tmp/ai_match.log] [any other --bench-* flag]
// Defaults: --bench-out=test_results/bench/loop_<seed>.json (user-data dir, AI_LAB_USERDATA
// overrides), --log=/tmp/ai_match_<seed>.log. Exit code = the runner's (0 completed, 2 stalled /
// error, 3 timeout).
import { writeFileSync } from 'node:fs';
import { parseBenchArgs, playBenchGame, writeBenchGame } from '../../web/tools/ai-lab/bench.ts';

type Dict = { [k: string]: any };

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const seedArg = opt('bench-seed') ?? '1';
const benchArgv = argv.filter((a) => !a.startsWith('--log='));
if (!benchArgv.includes('--ai-benchmark')) benchArgv.unshift('--ai-benchmark');
if (opt('bench-out') === undefined) benchArgv.push(`--bench-out=test_results/bench/loop_${seedArg}.json`);
const logPath = opt('log') ?? `/tmp/ai_match_${seedArg}.log`;

const lines: string[] = [];
const args = parseBenchArgs(benchArgv);
const t0 = Date.now();
const game = playBenchGame(args, { log: (l) => console.log(l), engineLog: (l) => lines.push(l) });
const { resultPath, recordPath } = writeBenchGame(args, game);

const r = game.result;
const vp = (r.vp ?? {}) as Dict;
const winner = r.winner === 1 ? 'P1' : r.winner === 2 ? 'P2' : 'DRAW';
const final = game.state as Dict | null;
let kills = 0;
const killsBy: Dict = { '1': 0, '2': 0 };
if (final !== null) {
  for (const u of Object.values<Dict>(final.units ?? {})) {
    const models = (u.models ?? []) as Dict[];
    if (models.length === 0 || models.some((m) => m.alive !== false)) continue;
    kills += 1;
    killsBy[String(u.owner)] = (killsBy[String(u.owner)] ?? 0) + 1;
  }
}
const scored: Dict = { '1': 0, '2': 0 };
for (const e of (r.secondary_events ?? []) as Dict[]) if (e.kind === 'scored' && Number(e.vp ?? 0) > 0) scored[String(e.player)] = (scored[String(e.player)] ?? 0) + 1;
console.log(`[loop_match] status=${r.status} note=${JSON.stringify(r.note ?? '')} rounds=${r.battle_round} actions=${r.actions_taken} wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`[loop_match] VP P1 ${vp.player1?.total ?? 0} (primary ${vp.player1?.primary ?? 0}, secondary ${vp.player1?.secondary ?? 0}), P2 ${vp.player2?.total ?? 0} (primary ${vp.player2?.primary ?? 0}, secondary ${vp.player2?.secondary ?? 0})`);
console.log(`[loop_match] units destroyed: P1 lost ${killsBy['1']}, P2 lost ${killsBy['2']}`);
console.log(`[loop_match] result ${resultPath}`);
console.log(`[loop_match] record ${recordPath}`);
console.log(`[loop_match] debug log (engine + AIPlayer lines) ${logPath}`);
const gameLine = `GAME: winner=${winner} p1_vp=${vp.player1?.total ?? 0} p2_vp=${vp.player2?.total ?? 0} kills=${kills} p1_secondaries=${scored['1']} p2_secondaries=${scored['2']}`;
console.log(gameLine);
// The log ends with the structured line too, so a loop can find kills without the session's stdout.
writeFileSync(logPath, lines.join('\n') + '\n' + gameLine + '\n');
process.exitCode = game.exitCode;
