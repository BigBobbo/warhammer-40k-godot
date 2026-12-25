// node incurl.mjs <dir> name@urlpart ... : inclusive % of frames matching name and url substring (outermost).
import { readFileSync, readdirSync } from 'node:fs';
const [dir, ...specs] = process.argv.slice(2);
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const S = specs.map((s) => { const [n, u] = s.split('@'); return { s, n, u }; }); const inc = new Map(S.map((x) => [x.s, 0])); let total = 0;
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] ?? 0; const fr = []; let load = false;
  for (let c = id; c !== undefined; c = parent.get(c)) { const f = byId.get(c).callFrame; if (f.url.startsWith('node:internal/modules') || f.url.includes('amaro')) load = true; fr.push(f); }
  if (load) return; total += t; for (const x of S) if (fr.some((f) => f.functionName === x.n && f.url.includes(x.u))) inc.set(x.s, inc.get(x.s) + t); });
for (const [k, t] of inc) console.log(`${((100 * t) / total).toFixed(2).padStart(6)}%  ${k}`);
