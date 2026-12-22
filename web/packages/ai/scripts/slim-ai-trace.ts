// Slim a Godot AI decision trace (40k/tools/parity/export_ai_decision_trace.gd)
// into a committed fixture: keep the decide rows of the given phases and every
// window / reactive row (other decide rows are dropped: their phases' AI is
// another session's slice and they carry no snapshot), then gzip.
//
//   node scripts/slim-ai-trace.ts --phases=8 [--windows=phase] IN.trace.json OUT.json.gz
// --windows=phase keeps only the window / reactive rows opened in those phases
// (game_phase) or at movement_phase_end (FIRE OVERWATCH), for the large codex
// games whose other windows (move / fight / charge ka'tah, rule choices) are
// other phases' slices.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
let phases = [8];
let windowsByPhase = false;
const files: string[] = [];
for (const a of args) {
  if (a.startsWith('--phases=')) phases = a.slice(9).split(',').map(Number);
  else if (a === '--windows=phase') windowsByPhase = true;
  else files.push(a);
}
if (files.length !== 2) throw new Error('usage: slim-ai-trace.ts [--phases=8] IN.trace.json OUT.json.gz');
const t = JSON.parse(readFileSync(files[0], 'utf8'));
type Row = { kind: string; game_phase: number; args: { phase?: number; window_id?: string } };
const keep = (r: Row): boolean => {
  if (r.kind === 'decide') return phases.includes(Number(r.args.phase));
  if (!windowsByPhase) return true;
  return phases.includes(Number(r.game_phase)) || r.args.window_id === 'movement_phase_end';
};
const rows = (t.rows as Row[]).filter(keep);
const out = { ...t, rows, slim: { phases, windows_by_phase: windowsByPhase, rows_in: t.rows.length, rows_kept: rows.length, tool: 'web/packages/ai/scripts/slim-ai-trace.ts' } };
writeFileSync(files[1], gzipSync(JSON.stringify(out), { level: 9 }));
console.log(`${files[1]}: ${rows.length}/${t.rows.length} rows`);
