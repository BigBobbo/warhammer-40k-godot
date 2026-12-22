// Bench: FIRE OVERWATCH offer targets (the movement_phase_end window's offers,
// StratagemManager.get_fire_overwatch_offer_targets_11e) on Godot's own state
// at every Movement phase end of the replay corpus, for the player who is not
// moving. Prints the time and a fingerprint of every result (a change must not
// alter it).
//   node scripts/bench-overwatch-offers.ts [--reps 3] [--dump FILE]
import { readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { fireOverwatchOfferTargets11e } from '../src/stratagems/core/overwatch.ts';
import { Phase } from '../src/state/schema.ts';

const arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const reps = Number(arg('reps', '3'));
const dump = arg('dump', '');
const DIR = fileURLToPath(new URL('../test/fixtures/replay/', import.meta.url));
type O = { [k: string]: any };
const cases: Array<{ label: string; ctx: ReturnType<typeof engineContextFor>; state: O; player: number }> = [];
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json.gz')).sort()) {
  const src = toReplaySource(readReplayFile(join(DIR, f)) as O, basename(f));
  if (!src.hasRecordedDiffs) continue;
  const ctx = engineContextFor(src, {});
  const g = cloneValue(src.initialState) as O;
  for (let i = 0; i < src.steps.length; i++) {
    const st = src.steps[i];
    // Godot's state just before the step that left MOVEMENT (the phase step into SHOOTING).
    if (st.kind === 'phase' && Number(g.meta?.phase) === Phase.MOVEMENT && st.phase === Phase.SHOOTING) {
      const active = Number(g.meta.active_player);
      cases.push({ label: `${f}#${i}`, ctx, state: cloneValue(g), player: active === 1 ? 2 : 1 });
    }
    for (const b of st.batches ?? []) applyChanges(g, b.changes);
  }
}
const results: string[] = [];
let best = Infinity;
for (let r = 0; r < reps; r++) {
  const t0 = performance.now();
  const out: string[] = [];
  for (const c of cases) out.push(c.label + ' ' + JSON.stringify(fireOverwatchOfferTargets11e(c.ctx, c.state, c.player)));
  best = Math.min(best, performance.now() - t0);
  if (r === 0) results.push(...out);
}
const fp = createHash('sha256').update(results.join('\n')).digest('hex').slice(0, 16);
console.log(`${cases.length} movement ends, best of ${reps}: ${best.toFixed(0)} ms, fingerprint ${fp}, ${results.filter((l) => !l.endsWith(' []')).length} with offers`);
if (dump) writeFileSync(dump, results.join('\n') + '\n');
