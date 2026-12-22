// node inclcallers.mjs <file.cpuprofile> <fn> [up=4] : inclusive time of <fn>, by the chain of its callers (up levels).
import { readFileSync } from 'node:fs';
const [file, fname, upArg] = process.argv.slice(2); const UP = Number(upArg ?? 4);
const p = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
let total = 0; const by = new Map();
p.samples.forEach((id, i) => {
  const t = p.timeDeltas[i] ?? 0; total += t;
  const chain = []; for (let c = id; c !== undefined; c = parent.get(c)) chain.push(byId.get(c));
  const k = chain.findLastIndex((n) => n.callFrame.functionName === fname); if (k < 0) return; // outermost occurrence
  const key = chain.slice(k + 1, k + 1 + UP).map((n) => `${n.callFrame.functionName || '(anon)'}${UP <= 2 ? ' ' + n.callFrame.url.replace(/^.*packages\//, '') + ':' + (n.callFrame.lineNumber + 1) : ''}`).reverse().join(' › ');
  by.set(key, (by.get(key) ?? 0) + t);
});
const all = [...by.values()].reduce((a, b) => a + b, 0);
console.log(`${fname} inclusive ${((100 * all) / total).toFixed(1)}%`);
for (const [k, t] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(((100 * t) / total).toFixed(2).padStart(6) + '%', k);
