// node subinc.mjs <dir> <fn> : inclusive % of every frame below <fn> (each counted once per sample).
import { readFileSync, readdirSync } from 'node:fs';
const [dir, fn] = process.argv.slice(2);
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
let total = 0; const inc = new Map(); const sh = (f) => `${f.functionName || '(anon)'} ${f.url.replace(/^.*packages\//, '')}:${f.lineNumber + 1}`;
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] ?? 0; const ch = []; let load = false; for (let c = id; c !== undefined; c = parent.get(c)) { const f = byId.get(c).callFrame; if (f.url.startsWith('node:internal/modules') || f.url.includes('amaro')) load = true; ch.push(f); }
  if (load) return; total += t; ch.reverse(); const k = ch.findIndex((f) => f.functionName === fn); if (k < 0) return; const seen = new Set();
  for (const f of ch.slice(k + 1)) { const s = sh(f); if (seen.has(s)) continue; seen.add(s); inc.set(s, (inc.get(s) ?? 0) + t); } });
for (const [k, t] of [...inc].sort((a, b) => b[1] - a[1]).filter(([k]) => !/pipeline|loop\.ts|movement-plugin|windows\/handler/.test(k)).slice(0, 26)) console.log(`${((100 * t) / total).toFixed(2).padStart(6)}%  ${k}`);
