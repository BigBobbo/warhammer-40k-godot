// node buckets.mjs <cpuprofile dir> : exclusive partitions of the samples (module loading dropped).
//  A) by entry: availableActions(phase) > AI decide(decision type) > windows > phase transition(phase) > process(phase) > sim/runner > GC/other
//  B) by leaf (self) category.
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2];
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const short = (u) => u.replace(/^.*\/packages\//, '');
const PH = /engine\/src\/phases\/([a-z_]+)\//;
const A = new Map(), B = new Map(), AB = new Map(); let total = 0;
const add = (m, k, t) => m.set(k, (m.get(k) ?? 0) + t);
const memo = new Map();
function classify(id) {
  if (memo.has(id)) return memo.get(id);
  const chain = []; for (let c = id; c !== undefined; c = parent.get(c)) chain.push(byId.get(c).callFrame);
  chain.reverse(); // root..leaf
  const leaf = chain[chain.length - 1];
  if (chain.some((f) => f.url.startsWith('node:internal/modules') || f.url.startsWith('wasm://') || f.url.includes('amaro'))) { memo.set(id, null); return null; }
  let a = null;
  const av = chain.findIndex((f) => /^(availableActions|chargeAvailableActions|fightAvailableActionsFor|commandAvailableActions|scoringAvailableActions)$/.test(f.functionName) && f.url.includes('/engine/src/'));
  const dec = chain.findIndex((f) => f.url.includes('/ai/src/') && f.functionName === 'decide' && /ai\/src\/decide\.ts/.test(f.url));
  if (av >= 0) a = `availableActions: ${(PH.exec(chain[av].url) ?? [, '?'])[1]}`;
  else if (dec >= 0) {
    const sub = chain.slice(dec + 1).find((f) => f.url.includes('/ai/src/') && !/ai\/src\/(decide|gd|context)\.ts/.test(f.url));
    a = `AI decide: ${sub ? short(sub.url).replace(/^ai\/src\//, '').replace(/\.ts$/, '') : '(decide.ts)'}`;
  } else if (chain.some((f) => f.url.includes('/ai/src/'))) {
    const w = chain.find((f) => f.url.includes('/ai/src/')); const inner = [...chain].reverse().find((f) => f.url.includes('/ai/src/'));
    const viaDispatch = chain.findIndex((f) => /core\/pipeline\.ts/.test(f.url)) > chain.findIndex((f) => f.url.includes('/ai/src/'));
    a = viaDispatch ? null : `AI other: ${short(inner.url).replace(/^ai\/src\//, '')}`;
  }
  if (a === null) {
    const wq = chain.findIndex((f) => /engine\/src\/engine\/windows\/(queue|offers|open)/.test(f.url) || /openStratagemWindows|processWindowQueue/.test(f.functionName));
    const pm = chain.findIndex((f) => /core\/phase-machine\.ts/.test(f.url) && /completePhase|startPhase|enterPhase|exitPhase|advance/.test(f.functionName));
    const pr = chain.findIndex((f) => PH.test(f.url));
    if (wq >= 0 && (pr < 0 || wq < pr)) a = 'engine: stratagem windows (open/process queue)';
    else if (pm >= 0 && (pr < 0 || pm < pr)) { const ph = chain.slice(pm).find((f) => PH.test(f.url)); a = `engine: phase transition (${ph ? PH.exec(ph.url)[1] : 'core'})`; }
    else if (pr >= 0) a = `engine: process ${PH.exec(chain[pr].url)[1]}`;
    else if (chain.some((f) => f.url.includes('/engine/src/'))) { const e = chain.find((f) => f.url.includes('/engine/src/')); a = `engine other: ${short(e.url).split('/').slice(0, 3).join('/')}`; }
    else if (chain.some((f) => f.url.includes('/sim/src/') || f.url.includes('/whatif/'))) a = 'sim runner / harness';
    else if (leaf.functionName === '(garbage collector)') a = 'GC (unattributed)';
    else a = `other: ${leaf.functionName}`;
  }
  // B: leaf category
  const u = leaf.url, fn = leaf.functionName;
  let b;
  if (fn === '(garbage collector)') b = 'GC';
  else if (/structuredClone|js_transferable/.test(fn + u) || (/core\/diff\.ts/.test(u) && /clone/i.test(fn)) || /^(dupJson|cloneValue|deepCopy|deepClone|copyDict)$/.test(fn)) b = 'clone family';
  else if (/json-text-equal|jsonEqual|eqNorm|deepEqual/.test(u + fn) || fn === 'stringify' || fn === 'parse') b = 'JSON / equality';
  else if (/rules\/engagement|isUnitEngaged|erSet|erModel/.test(u + fn)) b = 'engagement scans';
  else if (/rules\/visibility|geometry\/los/.test(u)) b = 'visibility / LOS';
  else if (/engine\/src\/geometry\/|rules\/state-geometry|movement\/geometry/.test(u)) b = 'geometry kernels';
  else if (/engine\/src\/codex\//.test(u)) b = 'codex helpers';
  else if (/rules\/attached|army-detachments|effects\/variant|data\/loadout|weapons\/catalog|data\/army/.test(u)) b = 'per-query lookups (attached, detachments, effects, weapons)';
  else if (/compat\/format|gdFormat|debug|log/i.test(u + fn)) b = 'formatting / logging';
  else if (u.includes('/ai/src/')) b = 'AI own code';
  else if (u.includes('/engine/src/')) b = 'engine other self';
  else if (u.includes('/sim/src/')) b = 'sim runner';
  else if (u.startsWith('node:') || u === '') b = `runtime: ${fn || '(native)'}`.replace(/runtime: \((program|idle)\)/, 'runtime: ($1)');
  else b = 'other';
  const r = { a, b }; memo.set(id, r); return r;
}
const FOCUS = process.env.FOCUS; const F = new Map(), FI = new Map();
p.samples.forEach((id, i) => { const t = p.timeDeltas[i] ?? 0; const c = classify(id); if (!c) return; total += t; add(A, c.a, t); add(B, c.b, t); add(AB, `${c.a.split(':')[0]} | ${c.b}`, t);
  if (FOCUS && c.a.startsWith(FOCUS)) { const n = byId.get(id).callFrame; add(F, `${n.functionName || '(anon)'} ${short(n.url)}:${n.lineNumber + 1}`, t);
    const seen = new Set(); for (let x = parent.get(id); x !== undefined; x = parent.get(x)) { const f = byId.get(x).callFrame; const k = `${f.functionName || '(anon)'} ${short(f.url)}:${f.lineNumber + 1}`; if (seen.has(k)) continue; seen.add(k); add(FI, k, t); } } });
const pc = (t) => `${((100 * t) / total).toFixed(1)}%`;
if (FOCUS) { const tf = [...F.values()].reduce((a, b) => a + b, 0); console.log(`FOCUS ${FOCUS}: ${pc(tf)}`); console.log('self:'); for (const [k, t] of [...F].sort((x, y) => y[1] - x[1]).slice(0, 25)) console.log(`  ${pc(t)} ${k}`); console.log('inclusive (callers within bucket):'); for (const [k, t] of [...FI].sort((x, y) => y[1] - x[1]).filter(([k]) => !/run\.ts|pipeline\.ts|windows\/handler|loop\.ts|playout|runPlayout|exit|bench/.test(k)).slice(0, 30)) console.log(`  ${pc(t)} ${k}`); process.exit(0); }
const show = (title, m, n = 40) => { console.log(`\n### ${title}\n\n| bucket | share |\n|---|---|`); for (const [k, t] of [...m].sort((x, y) => y[1] - x[1]).slice(0, n)) if (t / total >= 0.002) console.log(`| ${k} | ${pc(t)} |`); };
console.log(`total ${(total / 1e6).toFixed(2)} s sampled (module loading excluded)`);
show('A. by entry (exclusive)', A); show('B. by self category (exclusive)', B); show('A×B (top)', AB, 30);
