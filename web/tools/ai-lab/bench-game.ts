// CLI: one AI-vs-AI benchmark game, the Node drop-in for
//   godot --headless --path 40k -- --ai-benchmark --bench-fixture=... --bench-seed=... --bench-out=...
// Same flags (bench.ts parseBenchArgs), same files (result + game record under the
// Godot user-data dir, AI_LAB_USERDATA overrides), same exit codes
// (completed 0, stalled / error 2, timeout 3), same "[AIBench]" stdout lines.
//   node web/tools/ai-lab/bench-game.ts --bench-fixture=<name|bundle:path> --bench-seed=N --bench-out=test_results/bench/x.json [...]
//   --verbose: also stream the engine / AI debug log to stderr.
import { parseBenchArgs, playBenchGame, writeBenchGame } from './bench.ts';

const argv = process.argv.slice(2);
const args = parseBenchArgs(argv);
const verbose = argv.includes('--verbose');
for (const s of args.ignored) console.log(`[AIBench] NOTE: ${s} ignored — not used by the Node runner`);
const game = playBenchGame(args, { log: (l) => console.log(l), engineLog: verbose ? (l) => console.error(l) : undefined });
const { resultPath, recordPath } = writeBenchGame(args, game);
console.log(`[AIBench] RECORD ${recordPath} decisions=${(game.record.decisions as unknown[]).length} dropped=${game.record.decision_batches_dropped} vp_events=${(game.record.vp_events as unknown[]).length} actions=${(game.record.action_log as unknown[]).length}`);
console.log(`[AIBench] written: ${resultPath}`);
process.exitCode = game.exitCode;
