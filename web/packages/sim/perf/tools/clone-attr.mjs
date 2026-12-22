// node clone-attr.mjs <file.cpuprofile> : structuredClone + cloneValue time by caller (outermost clone frame's
// non-clone parent), all callers >= 0.1% of total, plus inclusive % of named engine functions.
import { readFileSync } from 'node:fs';
const [file, ...names] = process.argv.slice(2);
const p = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const dt = new Map();
for (let i = 0; i < p.samples.length; i++) dt.set(p.samples[i], (dt.get(p.samples[i]) ?? 0) + (p.timeDeltas[i] ?? 0));
const isLoader = (id) => { for (let c = id; c !== undefined; c = parent.get(c)) { const u = byId.get(c).callFrame.url; if (u.startsWith('node:internal/modules') || u.startsWith('wasm://') || u.includes('amaro')) return true; } return false; };
let total = 0;
const live = [];
for (const [id, t] of dt) { if (isLoader(id)) continue; total += t; live.push([id, t]); }
const fn = (id) => byId.get(id).callFrame;
const isClone = (cf) => cf.functionName === 'structuredClone' || cf.functionName === 'cloneValue' || (cf.functionName === '' && cf.url.includes('js_transferable'));
const loc = (cf) => `${cf.functionName || '(anon)'} ${cf.url.replace(/^.*packages\//, '').replace(/^file:\/\//, '')}:${cf.lineNumber + 1}`;
const byCaller = new Map();
let cloneTotal = 0;
const kindTotal = { structuredClone: 0, cloneValue: 0 };
for (const [id, t] of live) {
  // outermost clone frame on this sample's stack
  let outer = null;
  for (let c = id; c !== undefined; c = parent.get(c)) if (isClone(fn(c))) outer = c;
  if (outer === null) continue;
  cloneTotal += t;
  const kind = fn(outer).functionName === 'cloneValue' ? 'cloneValue' : 'structuredClone';
  kindTotal[kind] += t;
  let caller = parent.get(outer);
  while (caller !== undefined && isClone(fn(caller))) caller = parent.get(caller);
  const k = `${kind} <- ${caller === undefined ? '(root)' : loc(fn(caller))}`;
  byCaller.set(k, (byCaller.get(k) ?? 0) + t);
}
const pct = (t) => ((100 * t) / total).toFixed(2);
console.log(`total ${(total / 1e6).toFixed(2)} s (module loading excluded); clone family ${pct(cloneTotal)}% (structuredClone ${pct(kindTotal.structuredClone)}%, cloneValue ${pct(kindTotal.cloneValue)}%)`);
console.log('\n| % of total (self+children) | clone <- caller |\n|---|---|');
let shown = 0;
for (const [k, t] of [...byCaller].sort((a, b) => b[1] - a[1])) {
  if ((100 * t) / total < 0.1) continue;
  shown += t;
  console.log(`| ${pct(t)} | ${k} |`);
}
console.log(`| ${pct(cloneTotal - shown)} | (callers below 0.1% each) |`);
if (names.length) {
  console.log('\n| inclusive % | function |\n|---|---|');
  for (const name of names) {
    const [fname, urlPart] = name.split('@');
    let t = 0;
    for (const [id, dtv] of live) {
      for (let c = id; c !== undefined; c = parent.get(c)) {
        const cf = fn(c);
        if (cf.functionName === fname && (!urlPart || cf.url.includes(urlPart))) { t += dtv; break; }
      }
    }
    console.log(`| ${pct(t)} | ${name} |`);
  }
}
