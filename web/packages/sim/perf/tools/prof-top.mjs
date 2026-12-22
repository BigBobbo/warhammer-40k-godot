// node prof-top.mjs <file.cpuprofile> [N] : top-N self time and inclusive time, by function, with owner.
import { readFileSync } from 'node:fs';
const [file, nArg] = process.argv.slice(2);
const N = Number(nArg ?? 25);
const p = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
// Drop module loading / TS stripping (start-up, not per-game cost): samples under the ESM loader or in wasm.
const isLoader = (id) => { for (let c = id; c !== undefined; c = parent.get(c)) { const u = byId.get(c).callFrame.url; if (u.startsWith('node:internal/modules') || u.startsWith('wasm://') || u.includes('amaro')) return true; } return false; };
const loaderMemo = new Map();
const dt = new Map();
let dropped = 0;
for (let i = 0; i < p.samples.length; i++) {
  const id = p.samples[i];
  let l = loaderMemo.get(id); if (l === undefined) { l = isLoader(id); loaderMemo.set(id, l); }
  if (l) { dropped += p.timeDeltas[i] ?? 0; continue; }
  dt.set(id, (dt.get(id) ?? 0) + (p.timeDeltas[i] ?? 0));
}
const total = [...dt.values()].reduce((a, b) => a + b, 0);

const OWNERS = [
  [/packages\/engine\/src\/phases\/shooting\/|packages\/engine\/src\/attack\/|packages\/engine\/src\/preview\//, 'Y4 shooting'],
  [/packages\/engine\/src\/phases\/movement\//, 'Y3 movement'],
  [/packages\/engine\/src\/phases\/fight\//, 'Y6 fight'],
  [/packages\/engine\/src\/phases\/charge\//, 'Y5 charge'],
  [/packages\/engine\/src\/phases\/command\//, 'Y2 command'],
  [/packages\/engine\/src\/(missions|phases\/scoring)\//, 'Y1 missions/scoring'],
  [/packages\/engine\/src\/phases\/setup\//, 'setup (Y0/C1)'],
  [/packages\/engine\/src\/codex\/orks\//, 'Z1 orks'],
  [/packages\/engine\/src\/codex\/custodes\//, 'Z4 custodes'],
  [/packages\/engine\/src\/codex\/space_wolves\//, 'Z3b space wolves'],
  [/packages\/engine\/src\/codex\/(space_marines|astartes)\//, 'Z5 space marines'],
  [/packages\/engine\/src\/codex\//, 'codex common (Z*)'],
  [/packages\/engine\/src\/(rules|geometry|terrain)\//, 'engine rules/geometry (shared; C1)'],
  [/packages\/engine\/src\/(weapons|data|damage|effects|stratagems|abilities)\//, 'engine data/weapons/damage (shared; C1)'],
  [/packages\/engine\/src\/(core|engine|state|replay)\//, 'engine core (C1)'],
  [/packages\/engine\//, 'engine other'],
  [/packages\/ai\/src\/phases\/shooting|packages\/ai\/src\/eval\/(shoot|ranged|target)/, 'AI1 shooting'],
  [/packages\/ai\/src\/phases\/(charge|fight)/, 'AI2 charge/fight'],
  [/packages\/ai\/src\/phases\/movement|packages\/ai\/src\/movement/, 'AI3 movement'],
  [/packages\/ai\/src\/(driver|reactive)\//, 'AI4 driver'],
  [/packages\/ai\//, 'AI other (AI1-4)'],
  [/packages\/sim\//, 'SIM'],
  [/packages\/whatif\//, 'SIM (whatif)'],
];
const owner = (url, fn) => {
  if (!url) return fn === '(garbage collector)' ? 'V8 GC' : fn.startsWith('(') ? 'V8' : 'V8 builtin';
  if (url.startsWith('node:')) return 'Node';
  for (const [re, o] of OWNERS) if (re.test(url)) return o;
  return 'other';
};
const keyOf = (n) => `${n.callFrame.functionName || '(anonymous)'}|${n.callFrame.url}|${n.callFrame.lineNumber + 1}`;
const self = new Map();
const incl = new Map();
for (const [id, t] of dt) {
  const n = byId.get(id);
  const k = keyOf(n);
  self.set(k, (self.get(k) ?? 0) + t);
  const seen = new Set();
  for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
    const kk = keyOf(byId.get(cur));
    if (seen.has(kk)) continue;
    seen.add(kk);
    incl.set(kk, (incl.get(kk) ?? 0) + t);
  }
}
const fmt = (k) => {
  const [fn, url, line] = k.split('|');
  const short = url ? url.replace(/^.*\/packages\//, '').replace(/^file:\/\//, '') : '';
  return { fn, where: short ? `${short}:${line}` : '', owner: owner(url, fn) };
};
const pct = (t) => ((100 * t) / total).toFixed(1);
console.log(`total sampled ${(total / 1e6).toFixed(2)} s (excluding ${(dropped / 1e6).toFixed(2)} s of module loading / TS stripping)`);
console.log(`\n| # | self % | incl % | function | where | owner |\n|---|---|---|---|---|---|`);
[...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, N).forEach(([k, t], i) => {
  const f = fmt(k);
  console.log(`| ${i + 1} | ${pct(t)} | ${pct(incl.get(k))} | ${f.fn} | ${f.where} | ${f.owner} |`);
});
const byOwner = new Map();
for (const [k, t] of self) { const o = fmt(k).owner; byOwner.set(o, (byOwner.get(o) ?? 0) + t); }
console.log(`\n| owner | self % |\n|---|---|`);
for (const [o, t] of [...byOwner.entries()].sort((a, b) => b[1] - a[1])) console.log(`| ${o} | ${pct(t)} |`);
console.log(`\nTop inclusive (non-root, excluding the driver/sim loop frames above 60%):\n| incl % | function | where | owner |\n|---|---|---|---|`);
[...incl.entries()].filter(([k]) => !k.startsWith('(root)')).sort((a, b) => b[1] - a[1]).filter(([, t]) => t / total < 0.6).slice(0, 15).forEach(([k, t]) => {
  const f = fmt(k);
  console.log(`| ${pct(t)} | ${f.fn} | ${f.where} | ${f.owner} |`);
});
