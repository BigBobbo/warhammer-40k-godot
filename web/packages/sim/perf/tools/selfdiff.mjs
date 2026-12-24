// node selfdiff.mjs <dirA> <dirB> : absolute self ms per function (module loading dropped), B - A, top growth and drop.
import { readFileSync, readdirSync } from 'node:fs';
const load = (dir) => { const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
  const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const m = new Map(); const memo = new Map(); let tot = 0;
  p.samples.forEach((id, i) => { const t = (p.timeDeltas[i] ?? 0) / 1000; let L = memo.get(id); if (L === undefined) { L = false; for (let c = id; c !== undefined; c = parent.get(c)) { const u = byId.get(c).callFrame.url; if (u.startsWith('node:internal/modules') || u.includes('amaro') || u.startsWith('wasm://')) { L = true; break; } } memo.set(id, L); }
    if (L) return; tot += t; const f = byId.get(id).callFrame; const k = `${f.functionName || '(anon)'} ${f.url.replace(/^.*packages\//, '')}`; m.set(k, (m.get(k) ?? 0) + t); });
  return { m, tot }; };
const [a, b] = [load(process.argv[2]), load(process.argv[3])];
console.log(`total ${a.tot.toFixed(0)} ms -> ${b.tot.toFixed(0)} ms (${(100 * (b.tot / a.tot - 1)).toFixed(1)}%)`);
const keys = new Set([...a.m.keys(), ...b.m.keys()]); const d = [...keys].map((k) => [k, (b.m.get(k) ?? 0) - (a.m.get(k) ?? 0), a.m.get(k) ?? 0, b.m.get(k) ?? 0]);
d.sort((x, y) => y[1] - x[1]); console.log('grew:'); for (const [k, x, p, q] of d.slice(0, 15)) console.log(`  +${x.toFixed(0).padStart(5)} ms  ${p.toFixed(0)} -> ${q.toFixed(0)}  ${k}`);
console.log('dropped:'); for (const [k, x, p, q] of d.slice(-15).reverse()) console.log(`  ${x.toFixed(0).padStart(6)} ms  ${p.toFixed(0)} -> ${q.toFixed(0)}  ${k}`);
