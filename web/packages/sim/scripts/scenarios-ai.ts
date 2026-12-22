// Run the engine's needs_ai scenarios (live AI seats) with AI4's driver and
// print / pin the outcomes.
//   node scripts/scenarios-ai.ts [--write-expected]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCENARIO_FIXTURES_DIR, runConverted } from '@w40k/engine/testing/scenarios';
import type { ConvertedScenario, RunResult } from '@w40k/engine/testing/scenarios';
import { aiSeats } from '../test/support/scenarios-ai.ts';

type Entry = { outcome: string; at: number | null; cause: string };
const FILE = fileURLToPath(new URL('../test/fixtures/scenarios-ai-expected.json', import.meta.url));
const converted = JSON.parse(readFileSync(SCENARIO_FIXTURES_DIR + 'converted.json', 'utf8')) as ConvertedScenario[];
const results: RunResult[] = converted.filter((c) => c.status === 'needs_ai').map((c) => runConverted(c, 'unported', aiSeats(Number(c.options.rng_seed ?? 0))));
for (const r of results) console.log(r.outcome.padEnd(11), r.id.padEnd(42), `ph${r.phase}`, r.failedAt !== undefined ? `@${r.failedAt} ${r.failedAct}` : '', r.error ? `| ${r.error.slice(0, 160)}` : '');
const n = (o: string) => results.filter((r) => r.outcome === o).length;
console.log(`${results.length}: pass ${n('pass')}, fail ${n('fail')}, blocked ${n('blocked')}, unsupported ${n('unsupported')}, error ${n('error')}`);

function autoCause(r: RunResult): string {
  if (r.outcome === 'blocked' && /2\.10/.test(r.blockedBy ?? '')) return 'Y1 (2.10): MissionManager 11e primary half not ported (UnportedRuleError at Command-phase entry)';
  if (r.outcome === 'blocked' && /^NOT-PORTED/.test(r.error ?? '')) return `the AI plays on into a phase the AI driver cannot act in yet (${r.blockedBy})`;
  if (r.outcome === 'blocked') return `blocked: ${r.error}`;
  if (r.outcome === 'unsupported' && /^engine: no handler for phase/.test(r.error ?? '')) return `the scenario moves on to a phase with no engine handler in this tree (${r.error}): Y4 SHOOTING / Y6 FIGHT / scoring`;
  if (r.outcome === 'unsupported') return `harness: the snippet reaches a Godot member / call with no engine binding (${r.error})`;
  return `UNTRIAGED: ${r.error}`;
}

if (process.argv.includes('--write-expected')) {
  let old: Record<string, Entry> = {};
  try { old = JSON.parse(readFileSync(FILE, 'utf8')); } catch { /* first write */ }
  const next: Record<string, Entry> = {};
  for (const r of results) {
    if (r.outcome === 'pass') continue;
    const at = r.failedAt ?? null;
    const p = old[r.id];
    next[r.id] = { outcome: r.outcome, at, cause: p && p.outcome === r.outcome && p.at === at && !p.cause.startsWith('UNTRIAGED') ? p.cause : autoCause(r) };
  }
  writeFileSync(FILE, JSON.stringify(next, null, 1) + '\n');
  console.log(`wrote ${Object.keys(next).length} entries`);
}
