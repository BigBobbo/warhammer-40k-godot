// node incfn.mjs <dir> fn1 fn2 ... : inclusive % of each function name (outermost occurrence, module loading kept out).
import { readFileSync, readdirSync } from 'node:fs';
const [dir, ...fns] = process.argv.slice(2);
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
let total = 0; const inc = new Map(fns.map((f) => [f, 0]));
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] ?? 0; const names = new Set(); let load = false;
  for (let c = id; c !== undefined; c = parent.get(c)) { const f = byId.get(c).callFrame; if (f.url.startsWith('node:internal/modules') || f.url.includes('amaro') || f.url.startsWith('wasm://')) load = true; names.add(f.functionName); }
  if (load) return; total += t; for (const f of fns) if (names.has(f)) inc.set(f, inc.get(f) + t); });
for (const [f, t] of inc) console.log(`${((100 * t) / total).toFixed(1).padStart(5)}%  ${f}`);
