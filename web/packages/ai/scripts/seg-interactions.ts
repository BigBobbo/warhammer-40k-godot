// The AI's when-drawn secondary interactions against Godot on recorded games
// (test/support/interaction-oracle.ts): segment replay with the AI installed.
//   node scripts/seg-interactions.ts [--no-ai] [--phases=COMMAND,SCOUT] [-v] FILE...
import { parsePhase } from '@w40k/engine/replay';
import { runInteractionOracle } from '../test/support/interaction-oracle.ts';

const args = process.argv.slice(2);
const phases = (args.find((a) => a.startsWith('--phases='))?.slice(9) ?? 'COMMAND,SCOUT').split(',').map(parsePhase);
const r = runInteractionOracle(args.filter((a) => !a.startsWith('-')), phases, !args.includes('--no-ai'));
if (args.includes('-v')) for (const l of r.notExact) console.log(l.slice(0, 400));
for (const d of r.disagree) console.log(`DIFFERS ${d}`);
console.log(JSON.stringify({ segments: r.segments, exact: r.exact, stopped: r.stopped, ai_interaction_stops: r.aiInteractionStops, ai_answers: r.answers, agree_with_godot: r.agree, disagree: r.disagree.length }));
