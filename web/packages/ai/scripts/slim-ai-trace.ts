// Slim a Godot AI decision trace (40k/tools/parity/export_ai_decision_trace.gd)
// into a committed fixture: keep the decide rows of the given phases and every
// window / reactive row (other decide rows are dropped: their phases' AI is
// another session's slice and they carry no snapshot), then gzip.
//
//   node scripts/slim-ai-trace.ts --phases=8 IN.trace.json OUT.json.gz
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
let phases = [8];
const files: string[] = [];
for (const a of args) {
  if (a.startsWith('--phases=')) phases = a.slice(9).split(',').map(Number);
  else files.push(a);
}
if (files.length !== 2) throw new Error('usage: slim-ai-trace.ts [--phases=8] IN.trace.json OUT.json.gz');
const t = JSON.parse(readFileSync(files[0], 'utf8'));
const rows = (t.rows as { kind: string; args: { phase?: number } }[]).filter((r) => r.kind !== 'decide' || phases.includes(Number(r.args.phase)));
const out = { ...t, rows, slim: { phases, rows_in: t.rows.length, rows_kept: rows.length, tool: 'web/packages/ai/scripts/slim-ai-trace.ts' } };
writeFileSync(files[1], gzipSync(JSON.stringify(out), { level: 9 }));
console.log(`${files[1]}: ${rows.length}/${t.rows.length} rows`);
