// node subtree.mjs <dir> <fn> [depth] : inclusive % of <fn>'s callees by path below it (depth levels), and top self inside.
import { readFileSync, readdirSync } from 'node:fs';
const [dir, fn, dArg] = process.argv.slice(2); const D = Number(dArg ?? 2);
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
let total = 0; const paths = new Map(), self = new Map(); const sh = (f) => `${f.functionName || '(anon)'} ${f.url.replace(/^.*packages\//, '')}:${f.lineNumber + 1}`;
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] ?? 0; const ch = []; let load = false; for (let c = id; c !== undefined; c = parent.get(c)) { const f = byId.get(c).callFrame; if (f.url.startsWith('node:internal/modules') || f.url.includes('amaro')) load = true; ch.push(f); }
  if (load) return; total += t; ch.reverse(); const k = ch.findIndex((f) => f.functionName === fn); if (k < 0) return;
  const key = ch.slice(k + 1, k + 1 + D).map(sh).join(' › ') || '(self)'; paths.set(key, (paths.get(key) ?? 0) + t); const s = sh(ch[ch.length - 1]); self.set(s, (self.get(s) ?? 0) + t); });
const pc = (t) => `${((100 * t) / total).toFixed(2)}%`.padStart(7);
console.log('paths:'); for (const [k, t] of [...paths].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(pc(t), k);
console.log('self:'); for (const [k, t] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(pc(t), k);
