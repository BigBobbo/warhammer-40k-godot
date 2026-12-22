// Diagnostic: for movement decisions whose type matches but the full action does
// not, list the differing leaf paths (nested), aggregated.
//   node packages/ai/scripts/movement-diff.ts [--recorded-assignments] [--show=N] [FILE...]
import { readdirSync } from 'node:fs';
import { REPLAY_DIR } from '../test/support/setup-oracle.ts';
import { runMovementOracle, readBundleAny } from '../test/support/movement-oracle.ts';
import { cloneValue } from '@w40k/engine/core';

const args = process.argv.slice(2);
const show = Number((args.find((a) => a.startsWith('--show=')) ?? '--show=0').slice(7));
let files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) files = readdirSync(REPLAY_DIR).filter((f) => f.startsWith('cf_') && f.endsWith('.json.gz')).sort();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const agg = new Map<string, number>();
function leaves(a: unknown, b: unknown, path: string, out: string[]): void {
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ks = new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)]);
    for (const k of ks) leaves((a as Obj)[k], (b as Obj)[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ts ${JSON.stringify(a)?.slice(0, 160)} vs godot ${JSON.stringify(b)?.slice(0, 160)}`);
}
let shown = 0;
for (const f of files) {
  const b = readBundleAny(f);
  const r = runMovementOracle(f, undefined, { recordedAssignments: args.includes('--recorded-assignments'), keepDecisions: true });
  for (const c of r.checks) {
    if (!c.typeOk || c.fullOk || c.decision === undefined) continue;
    const rec = cloneValue(b.actions[c.index].action) as Obj;
    const mine = JSON.parse(JSON.stringify(c.decision)) as Obj;
    for (const k of ['timestamp', '_replay_diffs', 'player', '_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']) {
      delete rec[k];
      delete mine[k];
    }
    const out: string[] = [];
    leaves(mine, rec, '', out);
    const keys = new Set(out.map((o) => o.split(':')[0].replace(/m\d+/, 'm#')));
    for (const k of keys) agg.set(k, (agg.get(k) ?? 0) + 1);
    if (shown < show) {
      console.log(`${f} #${c.index} ${c.type} ${c.unit}`);
      for (const o of out.slice(0, 12)) console.log(`   ${o}`);
      shown++;
    }
  }
}
for (const [k, n] of [...agg].sort((x, y) => y[1] - x[1]).slice(0, 40)) console.log(`${n}\t${k}`);
