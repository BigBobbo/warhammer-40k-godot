// Split a V8 .cpuprofile (node --cpu-prof, e.g. of scripts/profile-ai.ts) by package, plus the
// top self-time functions and who pays for the copying (structuredClone / cloneValue / diffValues / GC):
//   node packages/whatif/scripts/cpuprofile-split.ts FILE.cpuprofile [--top 30]
import { readFileSync } from 'node:fs';

interface Frame { functionName: string; url: string; lineNumber: number }
interface Node { id: number; callFrame: Frame; children?: number[] }
interface Profile { nodes: Node[]; samples: number[]; timeDeltas: number[] }

const file = process.argv[2];
if (!file) throw new Error('usage: cpuprofile-split.ts FILE.cpuprofile [--top N]');
const ti = process.argv.indexOf('--top');
const TOP = ti > 0 ? Number(process.argv[ti + 1]) : 30;
const p = JSON.parse(readFileSync(file, 'utf8')) as Profile;
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const where = (f: Frame): string => `${f.url.replace(/.*packages\//, '')}:${f.functionName}:${f.lineNumber + 1}`;
const pkgOf = (f: Frame): string => {
  const m = f.url.match(/packages\/(\w+)\//);
  if (m) return m[1];
  if (f.functionName === '(garbage collector)') return 'gc';
  if (f.functionName === 'structuredClone') return 'structuredClone';
  return 'node/other';
};

let total = 0;
const pkg: Record<string, number> = {};
const self: Record<string, number> = {};
const copy: Record<string, number> = {};
const COPY = /^(structuredClone|cloneValue|diffValues|\(garbage collector\))$/;
p.samples.forEach((s, i) => {
  const d = p.timeDeltas[i] ?? 0;
  total += d;
  const f = (byId.get(s) as Node).callFrame;
  pkg[pkgOf(f)] = (pkg[pkgOf(f)] ?? 0) + d;
  self[where(f)] = (self[where(f)] ?? 0) + d;
  if (COPY.test(f.functionName)) {
    // the nearest package frame that is not itself a copy helper
    let id: number | undefined = s;
    while (id !== undefined && (COPY.test((byId.get(id) as Node).callFrame.functionName) || !(byId.get(id) as Node).callFrame.url.includes('packages/'))) id = parent.get(id);
    const k = id === undefined ? '(no package frame)' : where((byId.get(id) as Node).callFrame);
    copy[k] = (copy[k] ?? 0) + d;
  }
});
const pct = (v: number): string => `${((100 * v) / total).toFixed(1).padStart(5)}%`;
const top = (o: Record<string, number>, n: number): [string, number][] => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
console.log(`total ${(total / 1e6).toFixed(1)} s`);
console.log('--- self time by package');
for (const [k, v] of top(pkg, 12)) console.log(pct(v), k);
console.log('--- top self-time functions');
for (const [k, v] of top(self, TOP)) console.log(pct(v), k);
console.log(`--- copying (structuredClone / cloneValue / diffValues / GC): ${pct(Object.values(copy).reduce((a, b) => a + b, 0)).trim()} by caller`);
for (const [k, v] of top(copy, 20)) console.log(pct(v), k);
