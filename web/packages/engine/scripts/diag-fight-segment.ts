// Diagnostic: replay one phase segment and, at the first hash point that
// differs, print the paths where the engine state and Godot's rebuilt state
// differ (both hash views). Usage:
//   node scripts/diag-fight-segment.ts PHASE BUNDLE [segmentIndex] [--all]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { replaySegments, parsePhase, formatSegment } from '../src/replay/segments.ts';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import type { ReplayStep } from '../src/replay/source.ts';
import { segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
const EXT = process.argv.includes('--ext');

const [phaseArg, file, segArg] = process.argv.slice(2).filter((a) => a !== '--ext');
const phase = parsePhase(phaseArg);
const src = toReplaySource(parseGodotJson(gunzipSync(readFileSync(file)).toString('utf8')) as any, file.split('/').pop()!);
const wantSeg = segArg !== undefined && segArg !== '--all' ? Number(segArg) : -1;

const godotAt = new Map<number, any>();
{
  const g = cloneValue(src.initialState);
  for (let k = 0; k < src.steps.length; k++) {
    const s = src.steps[k] as ReplayStep;
    for (const b of s.batches ?? []) applyStateChanges(g, b.changes);
    if (s.residual && s.residual.length) applyStrictOps(g, s.residual);
    godotAt.set(k, null);
    (godotAt as any).last = g;
    godotAt.set(k, JSON.parse(JSON.stringify(sanitizeForJson(g))));
  }
}
function diff(a: any, b: any, path: string, out: string[]): void {
  if (out.length > 60) return;
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    for (let i = 0; i < a.length; i++) diff(a[i], b[i], `${path}.${i}`, out);
    return;
  }
  out.push(`${path}: engine=${JSON.stringify(a)?.slice(0, 200)} godot=${JSON.stringify(b)?.slice(0, 200)}`);
}
let reported = false;
// same options as test/replay-fight-segments.test.ts (UI loadout stamping, default segment context)
const optsFor = () => {
  const o = { checkExtendedHash: EXT, ctxFor: segmentContext, atHashPoint: (_s: any, _st: any) => {} };
  return { o, beforeAction: (s: any) => { applyTokenLoadoutStamping(s); } };
};
const o1 = optsFor();
const reps = replaySegments(src, phase, {
  ...o1.o,
  beforeAction: o1.beforeAction,
  atHashPoint: (s, exp) => {
    o1.o.atHashPoint!(s, exp);
    if (reported) return;
    const g = godotAt.get(exp.step);
    const e = JSON.parse(JSON.stringify(sanitizeForJson(s)));
    const out: string[] = [];
    for (const k of ['units', 'players', 'factions', 'meta', 'board', 'mission_manager', 'secondary_missions', 'stratagem_manager', 'faction_ability_manager', 'unit_ability_manager']) diff(e[k], g[k], k, out);
    const filtered = out.filter((l) => !l.startsWith('meta.created_at') && !l.startsWith('meta.game_id') && !l.startsWith('meta.version'));
    if (filtered.length > 0 && (wantSeg < 0 || true)) {
      (globalThis as any).__last = { step: exp.step, kind: exp.kind, type: exp.action?.type, diffs: filtered };
    }
  },
});
for (const r of reps) {
  if (wantSeg >= 0 && r.segment !== wantSeg) continue;
  console.log(formatSegment(r));
}
const target = reps.find((r) => (wantSeg < 0 ? r.status === 'stopped' : r.segment === wantSeg));
if (target) {
  // re-run that one segment alone to capture its first divergence
  let first: any = null;
  const o2 = optsFor();
  replaySegments(src, phase, {
    ...o2.o,
    beforeAction: o2.beforeAction,
    atHashPoint: (s, exp) => {
      o2.o.atHashPoint!(s, exp);
      if (first) return;
      if (exp.step < target.entry.enterStep || (target.exitStep !== null && exp.step > target.exitStep)) return;
      const g = godotAt.get(exp.step);
      const e = JSON.parse(JSON.stringify(sanitizeForJson(s)));
      const out: string[] = [];
      for (const k of EXT ? ['units', 'players', 'factions', 'meta', 'board', 'mission_manager', 'secondary_missions', 'stratagem_manager', 'faction_ability_manager', 'unit_ability_manager'] : ['units', 'players', 'factions', 'meta']) diff(e[k], g[k], k, out);
      const f = out.filter((l) => !/^meta\.(created_at|game_id|version)/.test(l) && !l.startsWith('mission_manager.objective_contested_state'));
      if (f.length > 0) first = { step: exp.step, kind: exp.kind, type: exp.action?.type, diffs: f };
    },
  });
  console.log(JSON.stringify(first, null, 1));
}
